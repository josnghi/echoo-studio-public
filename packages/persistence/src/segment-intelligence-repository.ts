import type { ShotRepairContext } from '../../contracts/src/studio-segment-intelligence';
import { resolveEditorOwnerShot } from '../../domain/src/editor-owner-shot';
import type { StudioEditorRepository } from './studio-editor';
import { qcEvidenceArtifactV1Schema } from '../../contracts/src/cinematic-qc';
import type { SegmentShotInputV1 } from '../../contracts/src/segment-intelligence';
import {
  validateQCAnalysisIdentity,
  validateQCPass0Report,
  buildPass0QCFeedbackEnvelope,
} from '../../domain/src/cinematic-qc';
import { validateQCFeedbackEnvelope } from '../../domain/src/production-boundary';
import { canonicalEditorJson, editorSha256 } from '../../domain/src/editor-canonical';
import { shotInputFromLibraryView, type SourceQCBundle } from '../../domain/src/segment-candidates';
import {
  SegmentIntelligenceServiceError,
  timelineDocumentV1Schema,
  type EditProposalV1,
  type EditorProposalSourceBinding,
  type EditorLibraryShotView,
  editorProbeSchema,
} from '../../contracts/src/studio-editor';
import { validateEditProposal } from '../../domain/src/editor-proposals';
import { editorialPlan } from '../../domain/src/editorial-planning';
import type { EditorialPlanResult } from '../../contracts/src/studio-segment-intelligence';
import type { StudioContentView, KocScriptView, StudioShotView } from '../../contracts/src/index';
import type {
  SegmentIntelligenceEvaluation,
  SegmentIntelligencePins,
  SegmentIntelligenceRead,
} from '../../contracts/src/studio-segment-intelligence';
import { planRepairBrief, validateDirectorRepairBrief } from '../../domain/src/director-decision';
import { buildEditorialPlan, validateEditorialPlan } from '../../domain/src/editorial-plan';
import { validateTakeComparison } from '../../domain/src/take-comparison';

type Database = ConstructorParameters<typeof StudioEditorRepository>[0];
type Row = Record<string, unknown>;
type Barrier = (phase: 'after_proposal_before_evaluation' | 'before_commit') => void;
const refuse = (code: string, detail: string): never => {
  throw new SegmentIntelligenceServiceError(code, detail);
};
const stale = (detail: string): never => refuse('SEGMENT_INTELLIGENCE_INPUT_STALE', detail);
const object = (value: unknown): Row =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Row) : {};

/** The store holds BEGIN IMMEDIATE on this exact connection for every call. No nested transactions. */
export class StudioSegmentIntelligenceRepository {
  public constructor(
    private readonly db: Database,
    private readonly editor: StudioEditorRepository,
    private readonly host: {
      getContent(id: string): StudioContentView | null;
      getScript(id: string): KocScriptView | null;
      getShot(id: string): StudioShotView | null;
    },
    private readonly now: () => string,
    private readonly barrier?: Barrier,
  ) {}

  private assertTransaction() {
    if (!this.db.isTransaction) stale('transaction');
  }
  private row(sql: string, ...args: string[]): Row | undefined {
    return this.db.prepare(sql).get(...args);
  }
  private quota(ownerId: string, intentDigest: string, limit: number) {
    const count = this.db
      .prepare(
        'SELECT count(*) AS n FROM studio_director_repair_briefs WHERE owner_id=? AND intent_snapshot_digest=? AND is_regeneration_brief=1',
      )
      .get(ownerId, intentDigest);
    return { used: Number(count?.n ?? 0), limit };
  }
  private comparisonInput(
    view: EditorLibraryShotView,
    probes: Record<string, string>,
  ): SegmentShotInputV1 {
    const input = shotInputFromLibraryView(view, probes);
    // The legacy input calls its source pool `takes`. Imports enter only this in-memory pool,
    // from eligible shot-owned segments; they never enter library takes or generation history.
    for (const segment of view.segments.filter((s) => !s.archived)) {
      if (input.takes.some((t) => t.sourceId === segment.sourceId)) continue;
      const binding = this.editor.proposalSourceBinding(segment.segmentId, segment.revision);
      if (binding.sourceKind !== 'imported_media') continue;
      const source =
        this.editor.read({ kind: 'source', id: binding.sourceId }) ?? stale('import_source');
      const probe = editorProbeSchema
        .array()
        .parse(source.data.probes)
        .find((p) => p.resultDigest === binding.probeDigest && p.status === 'supported');
      const video = probe?.streams.find((s) => s.kind === 'video');
      if (!video?.endPTS) continue;
      input.takes.push({
        assetId: binding.assetId,
        sourceId: binding.sourceId,
        sha256: binding.sha256,
        available: true,
        probeDigest: binding.probeDigest,
        jobCreatedAt: String(source.data.created_at),
        candidateOrdinal: 1,
        video: { endPTS: video.endPTS, timebase: video.timebase },
      });
    }
    return input;
  }
  private projection(result: EditorialPlanResult) {
    const original = result.decision.m07;
    const m07: SegmentIntelligenceEvaluation['m07'] =
      original.kind === 'none' &&
      original.reasons.length === 1 &&
      original.reasons[0] === 'already_selected'
        ? { kind: 'already_satisfied' }
        : original;
    const b = result.brief;
    const repairBrief: SegmentIntelligenceEvaluation['repairBrief'] =
      b === null
        ? null
        : {
            route:
              b.generation !== null
                ? 'REGENERATE_SAME_PROMPT'
                : b.route === 'm07_select_trim' || b.route === 'm07_alternate_take'
                  ? 'TRIM_OR_SEGMENT_REPAIR'
                  : 'ESCALATE_HUMAN',
            escalationReasons: b.stopReason ? [b.stopReason] : [],
          };
    const editorialAction: SegmentIntelligenceEvaluation['editorialAction'] =
      m07.kind === 'proposal'
        ? 'APPLY_PROPOSAL_AFTER_REVIEW'
        : m07.kind === 'already_satisfied'
          ? 'KEEP_CURRENT_CLIP'
          : m07.kind === 'person_action' && m07.action === 'create_segment'
            ? 'CREATE_SEGMENT_THEN_PROPOSE'
            : b?.generation
              ? 'REQUEST_REGENERATION'
              : 'MANUAL_EDITORIAL_DECISION';
    return { m07, repairBrief, editorialAction };
  }
  private reviewState(
    proposalId: string | null,
  ): SegmentIntelligenceEvaluation['proposalReviewState'] {
    if (proposalId === null) return null;
    const p = this.row(
      `SELECT p.*,r.state FROM studio_edit_proposals p
      LEFT JOIN studio_proposal_reviews r ON r.proposal_id=p.id WHERE p.id=?`,
      proposalId,
    );
    if (!p || !['pending', 'applied', 'rejected', 'modified'].includes(String(p.state)))
      return refuse('SEGMENT_INTELLIGENCE_PROPOSAL_COLLISION', proposalId);
    if (p.state !== 'pending') return p.state as 'applied' | 'rejected' | 'modified';
    const timeline = this.editor.read({ kind: 'timeline', id: String(p.timeline_id) });
    const assembly = this.editor.read({ kind: 'assembly', id: String(p.assembly_id) });
    return timeline &&
      assembly &&
      timeline.revision === p.timeline_revision &&
      assembly.revision === p.assembly_revision &&
      editorSha256(timeline.data.document) === p.document_digest
      ? 'pending'
      : 'stale';
  }
  private view(r: Row, replayed: boolean): SegmentIntelligenceEvaluation {
    try {
      const stored = object(JSON.parse(String(r.editorial_plan_json)) as unknown);
      const plan = validateEditorialPlan(stored.plan),
        comparison = validateTakeComparison(stored.comparison);
      if (
        stored.schemaVersion !== 1 ||
        plan.planDigest !== r.editorial_plan_digest ||
        plan.decision.decisionDigest !== r.decision_digest ||
        canonicalEditorJson(plan.decision) !== r.decision_json ||
        comparison.comparisonDigest !== plan.comparisonDigest ||
        typeof stored.shotInputDigest !== 'string' ||
        !/^[a-f0-9]{64}$/u.test(stored.shotInputDigest) ||
        typeof stored.qcEvidenceDigest !== 'string' ||
        !/^[a-f0-9]{64}$/u.test(stored.qcEvidenceDigest) ||
        !Number.isSafeInteger(stored.corruptBundleCount) ||
        Number(stored.corruptBundleCount) < 0 ||
        ![1, 2].includes(Number(stored.regenerationBriefLimit))
      )
        throw Error('evaluation_mismatch');
      const result = {
        candidates: comparison.candidates,
        comparison,
        decision: plan.decision,
        brief: stored.brief ? validateDirectorRepairBrief(stored.brief) : null,
        plan,
      };
      if (r.proposal_id !== null && typeof r.proposal_id !== 'string')
        throw Error('proposal_reference');
      if (result.decision.m07.kind === 'proposal') {
        const expected = result.decision.m07.proposal;
        const actual = this.row(
          'SELECT p.*,r.state FROM studio_edit_proposals p LEFT JOIN studio_proposal_reviews r ON r.proposal_id=p.id WHERE p.id=?',
          expected.proposalId,
        );
        if (
          !actual ||
          r.proposal_id !== expected.proposalId ||
          r.proposal_digest !== expected.proposalDigest
        )
          return refuse('SEGMENT_INTELLIGENCE_PROPOSAL_COLLISION', expected.proposalId);
        this.verifyProposal(expected, actual);
      }
      return {
        ...result,
        ...this.projection(result),
        evaluationId: String(r.id),
        replayed,
        requestDigest: String(r.request_digest),
        shotInputDigest: stored.shotInputDigest,
        qcEvidenceDigest: stored.qcEvidenceDigest,
        corruptBundleCount: Number(stored.corruptBundleCount),
        proposalReviewState: this.reviewState(r.proposal_id),
        directorBriefQuota: this.quota(
          String(r.owner_id),
          String(r.intent_snapshot_digest),
          Number(stored.regenerationBriefLimit),
        ),
      };
    } catch (error) {
      if (error instanceof SegmentIntelligenceServiceError) throw error;
      return refuse('SEGMENT_INTELLIGENCE_EVALUATION_CORRUPT', String(r.id));
    }
  }
  public read(input: SegmentIntelligenceRead): SegmentIntelligenceEvaluation | null {
    this.assertTransaction();
    const scope = this.row(
      `SELECT a.id FROM studio_assemblies a JOIN studio_edit_content_owners o ON o.owner_id=a.owner_id WHERE a.id=? AND o.content_id=?`,
      input.assemblyId,
      input.contentId,
    );
    if (!scope) stale('read_scope');
    const r = this.db
      .prepare(
        `SELECT * FROM studio_segment_intelligence_evaluations WHERE content_id=? AND assembly_id=? AND segment_id=? ${input.evaluationId ? 'AND id=?' : ''} ORDER BY created_at DESC,rowid DESC LIMIT 1`,
      )
      .get(
        input.contentId,
        input.assemblyId,
        input.segmentId,
        ...(input.evaluationId ? [input.evaluationId] : []),
      );
    if (!r) return null;
    const owner = this.editor.read({ kind: 'owner', id: String(r.owner_id) });
    const shot = this.host.getShot(String(r.shot_id));
    if (
      !owner ||
      !shot ||
      resolveEditorOwnerShot(object(owner.data.binding), [shot]).state !== 'bound'
    )
      stale('shot_binding');
    return this.view(r, false);
  }
  /** Latest evaluation alone governs the handoff; this transaction performs no writes. */
  public readShotRepairContext(input: { contentId: string; shotId: string }): ShotRepairContext {
    this.assertTransaction();
    const r = this.row(
      'SELECT * FROM studio_segment_intelligence_evaluations WHERE content_id=? AND shot_id=? ORDER BY created_at DESC,rowid DESC LIMIT 1',
      input.contentId,
      input.shotId,
    );
    if (!r) return null;
    const corrupt = (): ShotRepairContext => ({ status: 'corrupt', evaluationId: String(r.id) });
    try {
      const stored = object(JSON.parse(String(r.editorial_plan_json)));
      const plan = validateEditorialPlan(stored.plan),
        comparison = validateTakeComparison(stored.comparison);
      const brief = stored.brief ? validateDirectorRepairBrief(stored.brief) : null;
      if (
        stored.schemaVersion !== 1 ||
        plan.planDigest !== r.editorial_plan_digest ||
        plan.decision.decisionDigest !== r.decision_digest ||
        canonicalEditorJson(plan.decision) !== r.decision_json ||
        comparison.comparisonDigest !== plan.comparisonDigest ||
        plan.intentSnapshotDigest !== r.intent_snapshot_digest ||
        plan.decision.intentSnapshotDigest !== r.intent_snapshot_digest ||
        typeof stored.shotInputDigest !== 'string' ||
        !/^[a-f0-9]{64}$/u.test(stored.shotInputDigest) ||
        typeof stored.qcEvidenceDigest !== 'string' ||
        !/^[a-f0-9]{64}$/u.test(stored.qcEvidenceDigest) ||
        !Number.isSafeInteger(stored.corruptBundleCount) ||
        Number(stored.corruptBundleCount) < 0 ||
        ![1, 2].includes(Number(stored.regenerationBriefLimit))
      )
        return corrupt();
      let bRow: Row | undefined;
      if (r.repair_brief_id !== null) {
        bRow = this.row(
          'SELECT * FROM studio_director_repair_briefs WHERE id=?',
          String(r.repair_brief_id),
        );
        if (
          !bRow ||
          !brief ||
          r.repair_brief_digest !== brief.briefDigest ||
          bRow.brief_digest !== brief.briefDigest ||
          bRow.brief_json !== canonicalEditorJson(brief) ||
          bRow.idempotency_key !== brief.idempotencyKey ||
          brief.intentSnapshotDigest !== r.intent_snapshot_digest ||
          ['owner_id', 'content_id', 'shot_id', 'intent_snapshot_digest'].some(
            (k) => bRow![k] !== r[k],
          )
        )
          return corrupt();
        const origin = this.row(
          'SELECT * FROM studio_segment_intelligence_evaluations WHERE id=?',
          String(bRow.evaluation_id),
        );
        if (
          !origin ||
          ['owner_id', 'content_id', 'shot_id', 'intent_snapshot_digest'].some(
            (k) => origin[k] !== r[k],
          ) ||
          String(origin.created_at) > String(r.created_at)
        )
          return corrupt();
      } else if (brief !== null || r.repair_brief_digest !== null) return corrupt();
      const directorBriefQuota = this.quota(
        String(r.owner_id),
        String(r.intent_snapshot_digest),
        Number(stored.regenerationBriefLimit),
      );
      const resolved =
        brief === null || brief.route === 'm07_select_trim' || brief.route === 'm07_alternate_take';
      if (resolved && directorBriefQuota.used === 0) return null;
      let fresh = false;
      let pins: Exclude<
        ShotRepairContext,
        null | { status: 'corrupt'; evaluationId: string }
      >['pins'] = null;
      let bundles: SourceQCBundle[] = [];
      try {
        const content = this.host.getContent(input.contentId);
        const script = content && this.host.getScript(content.scriptId),
          shot = this.host.getShot(input.shotId);
        const owner = this.editor.read({ kind: 'owner', id: String(r.owner_id) }),
          assembly = this.editor.read({ kind: 'assembly', id: String(r.assembly_id) });
        const timeline = this.editor.read({ kind: 'timeline', id: String(r.timeline_id) }),
          segment = this.editor.read({ kind: 'segment', id: String(r.segment_id) });
        if (content && script && shot && owner && assembly && timeline && segment) {
          const document = timelineDocumentV1Schema.parse(timeline.data.document);
          const fps = document.output.fps.num / document.output.fps.den;
          const aspect =
            document.output.width * 16 === document.output.height * 9
              ? '9:16'
              : document.output.width * 9 === document.output.height * 16
                ? '16:9'
                : document.output.width === document.output.height
                  ? '1:1'
                  : null;
          if (aspect && [24, 25, 30, 50, 60].includes(fps))
            pins = {
              scope: {
                schemaVersion: 1,
                workspaceId: String(owner.data.workspace_id),
                projectId: content.projectId,
                contentId: content.id,
                scopeKind: 'shot',
                sceneOrder: shot.sceneOrder,
                shotId: shot.shotId,
                takeAssetId: null,
                assemblyId: assembly.id,
                contentRevision: content.revision,
                scriptRevision: script.revision,
              },
              fps: fps as 24 | 25 | 30 | 50 | 60,
              aspectRatio: aspect,
              shotSceneOrder: shot.sceneOrder,
              shotContentRevision: shot.contentRevision,
            };
          const binding = object(owner.data.binding);
          const view = this.editor
            .library(content.id)
            .scenes.flatMap((s) => s.shots)
            .find((s) => s.owner?.ownerId === owner.id);
          if (view) {
            const probes: Record<string, string> = {};
            for (const take of view.takes) {
              if (!take.available || !take.source) continue;
              const chosen =
                [...take.source.probes].reverse().find((x) => x.evidence === 'ffprobe') ??
                [...take.source.probes].reverse().find((x) => x.evidence === 'trusted_fixture');
              const row = this.db
                .prepare(
                  'SELECT document_json FROM studio_media_probes WHERE source_id=? ORDER BY created_at DESC,probe_profile_digest',
                )
                .all(take.source.sourceId)
                .map((x) => object(JSON.parse(String(x.document_json))))
                .find((x) => x.profileDigest === chosen?.profileDigest);
              if (row && typeof row.resultDigest === 'string')
                probes[take.source.sourceId] = row.resultDigest;
            }
            const shotInput = this.comparisonInput(view, probes);
            const published = readPublishedShotQcBundles(
              this.db,
              shotInput,
              String(r.intent_snapshot_digest),
            );
            bundles = published.bundles;
            const qcDigest = editorSha256(
              bundles
                .map((b) => ({
                  sourceId: b.identity.sourceId,
                  identityDigest: b.identity.identityDigest,
                  reportDigest: b.report.reportDigest,
                  envelopeDigest: b.envelope.envelopeDigest,
                  evidenceDigests: b.evidence.map((e) => editorSha256(e)).sort(),
                }))
                .sort((a, b) => (a.sourceId < b.sourceId ? -1 : a.sourceId > b.sourceId ? 1 : 0)),
            );
            fresh =
              Boolean(pins) &&
              !shot.archived &&
              shot.contentId === content.id &&
              owner.data.archived_at === null &&
              assembly.data.archived_at === null &&
              timeline.data.archived_at === null &&
              segment.data.archived_at === null &&
              binding.scope === 'shot' &&
              binding.content_id === content.id &&
              resolveEditorOwnerShot(binding, [shot]).state === 'bound' &&
              binding.scene_order === shot.sceneOrder &&
              assembly.data.owner_id === owner.id &&
              timeline.data.assembly_id === assembly.id &&
              segment.data.owner_id === owner.id &&
              assembly.revision === r.assembly_revision &&
              timeline.revision === r.timeline_revision &&
              segment.revision === r.segment_revision &&
              document.clips.some(
                (c) =>
                  !c.archived &&
                  c.id === r.clip_id &&
                  c.segmentId === segment.id &&
                  c.segmentRevision === segment.revision,
              ) &&
              editorSha256(shotInput) === stored.shotInputDigest &&
              qcDigest === stored.qcEvidenceDigest &&
              published.corruptBundleCount === stored.corruptBundleCount;
          }
        }
      } catch {
        fresh = false;
      }
      return {
        status: fresh ? (resolved ? 'resolved' : 'fresh') : 'stale',
        evaluationId: String(r.id),
        briefId: resolved ? null : String(r.repair_brief_id),
        brief: resolved ? null : brief,
        storedRoute: resolved ? 'TRIM_OR_SEGMENT_REPAIR' : String(bRow?.route),
        directorBriefQuota,
        intentSnapshotDigest: String(r.intent_snapshot_digest),
        pins,
        envelopes: resolved ? [] : bundles.map((b) => b.envelope),
      };
    } catch {
      return corrupt();
    }
  }
  private verifyProposal(computed: EditProposalV1, row: Row): EditProposalV1 {
    const { proposalDigest: _digest, ...body } = computed;
    void _digest;
    const expectedBody = { ...body, createdAt: String(row.created_at) };
    const expected = validateEditProposal(
      { ...expectedBody, proposalDigest: editorSha256(expectedBody) },
      editorSha256,
    );
    const pins: Row = {
      digest: expected.proposalDigest,
      document_json: canonicalEditorJson(expected),
      producer_kind: 'm09d_segment_intelligence',
      producer_name: 'take_selection',
      producer_version: 1,
      basis: 'technical',
      content_id: expected.contentId,
      assembly_id: expected.assemblyId,
      assembly_revision: expected.targetAssemblyRevision,
      timeline_id: expected.timelineId,
      timeline_revision: expected.targetTimelineRevision,
      document_digest: expected.targetDocumentDigest,
      profile_id: expected.profileId,
      profile_version: expected.profileVersion,
      profile_digest: expected.profileDigest,
      workflow_run_id: null,
      workflow_item_id: null,
    };
    if (
      Object.entries(pins).some(([k, v]) => row[k] !== v) ||
      !['pending', 'applied', 'rejected', 'modified'].includes(String(row.state))
    )
      refuse('SEGMENT_INTELLIGENCE_PROPOSAL_COLLISION', computed.proposalId);
    return expected;
  }
  public evaluate(p: SegmentIntelligencePins): SegmentIntelligenceEvaluation {
    this.assertTransaction();
    const { item, profile } = p,
      intent = item.intent;
    const target = item.target ?? stale('target'),
      clipId = item.clipId ?? stale('clip');
    const content = this.host.getContent(p.contentId) ?? stale('content');
    const script = this.host.getScript(content.scriptId) ?? stale('script');
    const shot = this.host.getShot(p.shotId) ?? stale('shot');
    if (
      content.revision !== p.contentRevision ||
      script.revision !== p.scriptRevision ||
      shot.contentId !== content.id ||
      shot.archived ||
      shot.contentRevision !== p.shotSpecRevision ||
      intent.shotSpecId !== p.shotSpecId ||
      intent.shotSpecRevision !== p.shotSpecRevision ||
      intent.scope.contentRevision !== content.revision ||
      intent.scope.scriptRevision !== script.revision
    )
      stale('director_pins');
    const assembly = this.editor.read({ kind: 'assembly', id: p.assemblyId }) ?? stale('assembly');
    const owner = this.editor.read({ kind: 'owner', id: item.ownerId }) ?? stale('owner');
    const ownerBinding = object(owner.data.binding);
    const timeline =
      this.editor.read({ kind: 'timeline', id: target.timelineId }) ?? stale('timeline');
    const segment = this.editor.read({ kind: 'segment', id: p.segmentId }) ?? stale('segment');
    const document = timelineDocumentV1Schema.parse(timeline.data.document);
    const clip = document.clips.find((c) => c.id === clipId && !c.archived) ?? stale('clip');
    if (
      assembly.data.archived_at !== null ||
      owner.data.archived_at !== null ||
      assembly.data.owner_id !== owner.id ||
      ownerBinding.content_id !== content.id ||
      resolveEditorOwnerShot(ownerBinding, [shot]).state !== 'bound' ||
      ownerBinding.scope !== 'shot' ||
      ownerBinding.scene_order !== shot.sceneOrder ||
      timeline.data.archived_at !== null ||
      timeline.data.assembly_id !== assembly.id ||
      assembly.revision !== target.assemblyRevision ||
      timeline.revision !== target.timelineRevision ||
      intent.scope.workspaceId !== owner.data.workspace_id ||
      intent.scope.projectId !== content.projectId ||
      intent.scope.contentId !== content.id ||
      intent.scope.assemblyId !== assembly.id ||
      intent.scope.sceneOrder !== shot.sceneOrder ||
      intent.scope.scopeKind !== 'shot' ||
      target.contentId !== content.id ||
      target.assemblyId !== assembly.id ||
      editorSha256(document) !== target.documentDigest ||
      segment.data.archived_at !== null ||
      segment.data.owner_id !== owner.id ||
      clip.segmentId !== segment.id ||
      clip.segmentRevision !== segment.revision ||
      object(segment.data.snapshot).source_id !== item.sourceId
    )
      stale('target_pins');
    const library = this.editor.library(content.id);
    const view =
      library.scenes.flatMap((s) => s.shots).find((s) => s.owner?.ownerId === owner.id) ??
      stale('library');
    if (editorSha256(view) !== p.shotViewDigest) stale('shot_library');
    const sourceBindings: EditorProposalSourceBinding[] = [];
    for (const s of view.segments.filter((s) => !s.archived)) {
      try {
        sourceBindings.push(this.editor.proposalSourceBinding(s.segmentId, s.revision));
      } catch {
        stale('source_binding');
      }
    }
    for (const binding of item.sourceBindings) {
      const actual = sourceBindings.find(
        (b) => b.segmentId === binding.segmentId && b.segmentRevision === binding.segmentRevision,
      );
      if (canonicalEditorJson(actual ?? null) !== canonicalEditorJson(binding))
        stale('source_binding');
    }
    const probes: Record<string, string> = {};
    for (const take of view.takes) {
      if (!take.available || !take.source) continue;
      const probeRow = this.db
        .prepare(
          `SELECT document_json FROM studio_media_probes WHERE source_id=? ORDER BY created_at DESC,probe_profile_digest`,
        )
        .all(take.source.sourceId);
      // Match the library's selected probe, then verify the digest from its durable document.
      const chosen =
        [...take.source.probes].reverse().find((x) => x.evidence === 'ffprobe') ??
        [...take.source.probes].reverse().find((x) => x.evidence === 'trusted_fixture');
      const found = probeRow
        .map((r) => object(JSON.parse(String(r.document_json)) as unknown))
        .find((r) => r.profileDigest === chosen?.profileDigest);
      if (found && typeof found.resultDigest === 'string')
        probes[take.source.sourceId] = found.resultDigest;
    }
    const shotInput = this.comparisonInput(view, probes),
      shotInputDigest = editorSha256(shotInput);
    const { bundles, corruptBundleCount } = readPublishedShotQcBundles(
      this.db,
      shotInput,
      intent.intentDigest,
    );
    const qcEvidenceDigest = editorSha256(
      bundles
        .map((b) => ({
          sourceId: b.identity.sourceId,
          identityDigest: b.identity.identityDigest,
          reportDigest: b.report.reportDigest,
          envelopeDigest: b.envelope.envelopeDigest,
          evidenceDigests: b.evidence.map((e) => editorSha256(e)).sort(),
        }))
        .sort((a, b) => (a.sourceId < b.sourceId ? -1 : a.sourceId > b.sourceId ? 1 : 0)),
    );
    const requestDigest = editorSha256({
      contentId: content.id,
      assemblyId: assembly.id,
      assemblyRevision: assembly.revision,
      timelineId: timeline.id,
      timelineRevision: timeline.revision,
      documentDigest: target.documentDigest,
      clipId,
      segmentId: segment.id,
      segmentRevision: segment.revision,
      intentSnapshotDigest: intent.intentDigest,
      profileDigest: profile.profileDigest,
      shotInputDigest,
      qcEvidenceDigest,
    });
    const prior = this.row(
      'SELECT * FROM studio_segment_intelligence_evaluations WHERE owner_id=? AND client_request_id=?',
      owner.id,
      p.clientRequestId,
    );
    if (prior) {
      if (prior.request_digest !== requestDigest)
        refuse('SEGMENT_INTELLIGENCE_REQUEST_CONFLICT', 'client_request_id');
      return this.view(prior, true);
    }
    const historyRows = this.db
      .prepare(
        'SELECT brief_json FROM studio_director_repair_briefs WHERE owner_id=? AND intent_snapshot_digest=? ORDER BY created_at ASC,attempt_ordinal ASC,id ASC',
      )
      .all(owner.id, intent.intentDigest);
    if (historyRows.length > 64) refuse('SEGMENT_INTELLIGENCE_HISTORY_LIMIT', owner.id);
    const history = historyRows.map((r) =>
      validateDirectorRepairBrief(JSON.parse(String(r.brief_json)) as unknown),
    );
    const existingEvaluation = this.row(
      'SELECT created_at FROM studio_segment_intelligence_evaluations WHERE owner_id=? AND request_digest=? ORDER BY rowid LIMIT 1',
      owner.id,
      requestDigest,
    );
    const now = this.now(),
      createdAt = existingEvaluation ? String(existingEvaluation.created_at) : now;
    const requestId =
      'sir_' +
      editorSha256([
        owner.id,
        assembly.id,
        assembly.revision,
        timeline.id,
        timeline.revision,
        target.documentDigest,
        clipId,
        intent.intentDigest,
        profile.profileDigest,
        shotInputDigest,
        qcEvidenceDigest,
      ]).slice(0, 40);
    const base = {
      intent,
      shot: shotInput,
      profile,
      qc: bundles,
      semanticEnvelopes: [],
      observations: [],
      placement: { anchors: [], beats: [] },
      audioObservations: [],
      graftDonors: [],
      target: {
        clipId,
        request: {
          requestId,
          targetSnapshot: { ...target, document },
          sourceBindings,
          profileDigest: profile.profileDigest,
          findingsRefs: [],
          cancellation: { cancelled: false },
        },
      },
      createdAt,
    };
    let result = editorialPlan(base);
    // Eligible footage needs only a proposal. Brief quotas concern missing/defective footage.
    if (!result.decision.chosen) {
      const brief = planRepairBrief({
        ...base,
        comparison: result.comparison,
        decision: result.decision,
        envelopes: bundles.map((b) => b.envelope),
        history,
        routeDurations: p.routeDurations,
      });
      // A brief replay can belong to an earlier timeline target. Preserve it as history;
      // never claim that the current domain plan validated a brief for another decision.
      const plan =
        brief.decisionDigest === result.decision.decisionDigest
          ? buildEditorialPlan({
              ...base,
              comparison: result.comparison,
              decision: result.decision,
              brief,
            })
          : result.plan;
      result = { ...result, brief, plan };
    }
    let proposalId: string | null = null,
      proposalDigest: string | null = null;
    if (result.decision.m07.kind === 'proposal') {
      let proposal = result.decision.m07.proposal;
      const existing = this.row(
        `SELECT p.*,r.state,r.revision AS review_revision FROM studio_edit_proposals p LEFT JOIN studio_proposal_reviews r ON r.proposal_id=p.id WHERE p.id=?`,
        proposal.proposalId,
      );
      if (existing) {
        this.verifyProposal(proposal, existing);
        // Recompute timestamp-bearing domain outputs at the original proposal time.
        result = editorialPlan({ ...base, createdAt: String(existing.created_at) });
        if (result.decision.m07.kind !== 'proposal')
          return refuse('SEGMENT_INTELLIGENCE_PROPOSAL_COLLISION', proposal.proposalId);
        proposal = this.verifyProposal(result.decision.m07.proposal, existing);
      } else
        this.editor.createSegmentIntelligenceProposalInTransaction(
          {
            commandId: 'sipc_' + editorSha256([owner.id, p.clientRequestId]).slice(0, 40),
            proposal,
            createdAt: now,
          },
          'si_' + requestId,
        );
      proposalId = proposal.proposalId;
      proposalDigest = proposal.proposalDigest;
    }
    this.barrier?.('after_proposal_before_evaluation');
    const projected = this.projection(result),
      evaluationId = 'sie_' + editorSha256([owner.id, p.clientRequestId]);
    const brief = result.brief;
    const oldBrief = brief
      ? this.row(
          'SELECT * FROM studio_director_repair_briefs WHERE owner_id=? AND intent_snapshot_digest=? AND idempotency_key=?',
          owner.id,
          intent.intentDigest,
          brief.idempotencyKey,
        )
      : undefined;
    if (
      brief &&
      oldBrief &&
      (oldBrief.brief_digest !== brief.briefDigest ||
        oldBrief.brief_json !== canonicalEditorJson(brief))
    )
      refuse('SEGMENT_INTELLIGENCE_BRIEF_COLLISION', String(oldBrief.id));
    const briefId = brief
      ? oldBrief
        ? String(oldBrief.id)
        : 'drb_' + editorSha256([owner.id, intent.intentDigest, brief.idempotencyKey])
      : null;
    const evaluation: Row = {
      id: evaluationId,
      workspace_id: intent.scope.workspaceId,
      content_id: content.id,
      owner_id: owner.id,
      shot_id: shot.shotId,
      assembly_id: assembly.id,
      assembly_revision: assembly.revision,
      timeline_id: timeline.id,
      timeline_revision: timeline.revision,
      clip_id: clipId,
      segment_id: segment.id,
      segment_revision: segment.revision,
      intent_snapshot_digest: intent.intentDigest,
      profile_id: profile.profileId,
      profile_version: profile.profileVersion,
      profile_digest: profile.profileDigest,
      client_request_id: p.clientRequestId,
      request_digest: requestDigest,
      decision_id: result.decision.decisionId,
      decision_digest: result.decision.decisionDigest,
      decision_outcome: result.decision.outcome,
      m07_action_kind: projected.m07.kind,
      proposal_id: proposalId,
      proposal_digest: proposalDigest,
      repair_brief_id: briefId,
      repair_brief_digest: brief?.briefDigest ?? null,
      editorial_plan_id: result.plan.planId,
      editorial_plan_digest: result.plan.planDigest,
      editorial_action: projected.editorialAction,
      decision_json: canonicalEditorJson(result.decision),
      editorial_plan_json: canonicalEditorJson({
        schemaVersion: 1,
        plan: result.plan,
        brief: result.brief,
        comparison: result.comparison,
        shotInputDigest,
        qcEvidenceDigest,
        corruptBundleCount,
        regenerationBriefLimit: profile.regenerationBriefLimit,
      }),
      created_at: now,
    };
    const columns = Object.keys(evaluation);
    this.db
      .prepare(
        `INSERT INTO studio_segment_intelligence_evaluations (${columns.join(',')}) VALUES (${columns.map(() => '?').join(',')})`,
      )
      .run(...columns.map((k) => evaluation[k] as string | number | null));
    if (brief && !oldBrief) {
      const q = this.quota(owner.id, intent.intentDigest, profile.regenerationBriefLimit);
      if (brief.generation !== null && q.used >= q.limit)
        refuse('SEGMENT_INTELLIGENCE_QUOTA_CONFLICT', owner.id);
      this.db
        .prepare(
          `INSERT INTO studio_director_repair_briefs VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        )
        .run(
          briefId,
          evaluationId,
          intent.scope.workspaceId,
          content.id,
          owner.id,
          shot.shotId,
          assembly.id,
          timeline.id,
          timeline.revision,
          intent.intentDigest,
          result.comparison.comparisonDigest,
          profile.profileDigest,
          brief.briefDigest,
          brief.idempotencyKey,
          projected.repairBrief?.route ?? 'ESCALATE_HUMAN',
          brief.generation !== null ? 1 : 0,
          brief.attempt.ordinal ?? 0,
          brief.attempt.regenerationBriefLimit,
          canonicalEditorJson(projected.repairBrief?.escalationReasons ?? []),
          canonicalEditorJson(brief),
          now,
        );
    }
    this.barrier?.('before_commit');
    return this.view(evaluation, false);
  }
}

/** Published Pass 0 metadata only. Never revalidates files, invalidates cache, or opens a transaction. */
export function readPublishedShotQcBundles(
  db: Database,
  shot: SegmentShotInputV1,
  intentDigest: string,
) {
  const bundles: SourceQCBundle[] = [];
  let corruptBundleCount = 0;
  const rows = db
    .prepare(
      `SELECT i.*,a.id AS attempt_id,a.evidence_manifest_json,
    r.report_json,r.report_digest,e.envelope_json,e.envelope_digest
    FROM studio_qc_analysis_identities i
    JOIN studio_qc_analysis_attempts a ON a.id=i.latest_valid_attempt_id AND a.identity_id=i.id AND a.state='completed'
    LEFT JOIN studio_qc_pass0_reports r ON r.attempt_id=a.id AND r.identity_id=i.id
    LEFT JOIN studio_qc_feedback_envelopes e ON e.attempt_id=a.id AND e.identity_id=i.id
    WHERE i.cache_state='valid' AND i.intent_snapshot_digest=? ORDER BY i.source_id,i.identity_digest`,
    )
    .all(intentDigest);
  for (const r of rows) {
    const take = shot.takes.find((t) => t.available && t.sourceId === r.source_id);
    if (!take) continue;
    try {
      const identity = validateQCAnalysisIdentity({
        identityId: r.id,
        workspaceId: r.workspace_id,
        sourceId: r.source_id,
        assetId: r.asset_id,
        assetSha256: r.asset_sha256,
        probeDigest: r.probe_digest,
        scope: JSON.parse(String(r.scope_json)) as unknown,
        intentSnapshotDigest: r.intent_snapshot_digest,
        evaluationScope: r.evaluation_scope,
        profileId: r.profile_id,
        profileVersion: r.profile_version,
        profileDigest: r.profile_digest,
        toolDigest: r.tool_digest,
        identityDigest: r.identity_digest,
      });
      const report = validateQCPass0Report(JSON.parse(String(r.report_json)) as unknown);
      const envelope = validateQCFeedbackEnvelope(JSON.parse(String(r.envelope_json)) as unknown);
      const evidence = qcEvidenceArtifactV1Schema
        .array()
        .min(1)
        .max(512)
        .parse(JSON.parse(String(r.evidence_manifest_json)) as unknown);
      const expected = buildPass0QCFeedbackEnvelope(
        identity,
        report,
        envelope.recommendedActions,
        envelope.createdAt,
        envelope.evaluatedAsset,
      );
      if (
        identity.assetId !== take.assetId ||
        identity.assetSha256 !== take.sha256 ||
        identity.probeDigest !== take.probeDigest ||
        report.attemptId !== r.attempt_id ||
        report.reportDigest !== r.report_digest ||
        envelope.envelopeDigest !== r.envelope_digest ||
        envelope.evaluatorProvenance.evaluatorKind !== 'ffmpeg_signal_v1' ||
        envelope.highestCompletedPass !== 0 ||
        canonicalEditorJson(expected) !== canonicalEditorJson(envelope)
      )
        throw Error('invalid_bundle');
      bundles.push({ identity, report, envelope, evidence });
    } catch {
      corruptBundleCount++;
    }
  }
  return { bundles, corruptBundleCount };
}
