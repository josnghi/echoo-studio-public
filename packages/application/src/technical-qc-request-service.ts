import { linkedGroupAlignment } from '../../domain/src/editor-linked-group';
import { z } from 'zod';
import { resolveEditorOwnerShot } from '../../domain/src/editor-owner-shot';
import type {
  AssetView,
  StudioContentView,
  StudioShotView,
  KocScriptView,
} from '../../contracts/src/index';
import {
  editorId,
  editorProbeSchema,
  editorProposalSourceBindingSchema,
  timelineDocumentV1Schema,
  type EditorRead,
  type EditorRecord,
  type EditorLibraryView,
  type EditorProposalSourceBinding,
} from '../../contracts/src/studio-editor';
import type { QCPass0ReportV1 } from '../../contracts/src/cinematic-qc';
import {
  WorkflowRuntimeError,
  type WorkflowRunStartV1,
  type WorkflowRunView,
} from '../../contracts/src/workflow-runtime';
import type { WorkflowManifestV1 } from '../../contracts/src/workflow-manifest';
import {
  computeQCAnalysisIdentityDigest,
  computeQCProfileDigest,
} from '../../domain/src/cinematic-qc';
import { editorSha256 } from '../../domain/src/editor-canonical';
import { toShotIntentSnapshotRef } from '../../domain/src/director-sidecar';
import { workflowManifestDigest } from '../../domain/src/workflow-manifest';
import { shotIntentSnapshotDigest } from '../../domain/src/production-boundary';
import type { DirectorSourceReadResult } from './director-source-service';

export const technicalQcStartSchema = z
  .object({
    contentId: editorId,
    assemblyId: editorId,
    segmentId: editorId,
    clientRequestId: editorId,
  })
  .strict();
export const technicalQcReadSchema = z
  .object({
    contentId: editorId,
    assemblyId: editorId,
    segmentId: editorId,
    runId: editorId.optional(),
  })
  .strict();
export type TechnicalQcStoredResult = {
  runId: string;
  itemId: string;
  runState: string;
  itemState: string;
  stepState: string | null;
  segmentId: string | null;
  segmentRevision: number | null;
  assetSha256: string;
  assemblyId: string | null;
  clipRange: QCPass0ReportV1['coverage']['clipRange'];
  result:
    | null
    | { state: 'report_corrupt'; attemptId: string }
    | {
        state: 'published';
        attemptId: string;
        attemptState: string;
        reportDigest: string;
        outcome: QCPass0ReportV1['technicalOutcome'];
        coverage: Pick<QCPass0ReportV1['coverage'], 'coverageComplete' | 'clipRange'>;
        findings: Array<
          Pick<
            QCPass0ReportV1['findings'][number],
            'kind' | 'severity' | 'inPTS' | 'outPTS' | 'timebase'
          >
        >;
      };
};
export interface TechnicalQcReadPort {
  readTechnicalQcResults(
    input: { runId: string } | { ownerId: string; sourceId: string; limit?: number },
  ): TechnicalQcStoredResult[];
}
export type TechnicalQcView = {
  contractVersion: 1;
  run: WorkflowRunView | null;
  results: TechnicalQcStoredResult[];
  conformState: 'CONFORM_NOT_AVAILABLE' | null;
};
export interface TechnicalQcDataPort extends TechnicalQcReadPort {
  editorRead(input: EditorRead): EditorRecord | null;
  editorLibrary(contentId: string): EditorLibraryView;
  getContent(id: string): StudioContentView | null;
  getScript(id: string): KocScriptView | null;
  getShot(id: string): StudioShotView | null;
  getAsset(id: string): AssetView | null;
  directorSourceRead(contentId: string): Promise<DirectorSourceReadResult>;
}
export type TechnicalQcRuntimePort = {
  start(input: unknown): Promise<WorkflowRunView>;
  get(runId: string): WorkflowRunView;
};
export class TechnicalQcError extends WorkflowRuntimeError {
  public constructor(
    code: string,
    public readonly detail: string,
  ) {
    super(code);
    this.message = code + ': ' + detail;
  }
}
function binding(link: string): never {
  throw new TechnicalQcError('TECHNICAL_QC_BINDING_UNAVAILABLE', link);
}
function intentUnavailable(state: string): never {
  throw new TechnicalQcError('TECHNICAL_QC_INTENT_UNAVAILABLE', state);
}
const object = (v: unknown): Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const text = (v: unknown, link: string) =>
  typeof v === 'string' && v.length > 0 ? v : binding(link);
const integer = (v: unknown, link: string) =>
  typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : binding(link);
const ticks = (v: unknown, link: string) =>
  typeof v === 'string' && /^-?[0-9]+$/u.test(v) ? v : binding(link);
const config = {
  blackdetect: { minDurationSec: 0.1, pictureBlackRatioTh: 0.98, pixelBlackTh: 0.1 },
  freezedetect: { noiseToleranceDb: -60, minDurationSec: 0.5 },
  silencedetect: { noiseFloorDb: -50, minDurationSec: 0.5 },
  cropdetect: { limit: 0.1, round: 2, resetCount: 0 },
  ebur128: { targetIntegratedLufs: -16, truePeakCeilingDb: -1, maxLoudnessRangeLu: 12 },
};

/** Only durable reads and the bounded local runtime are supplied, never the application facade. */
export class TechnicalQcRequestService {
  public constructor(
    private readonly data: TechnicalQcDataPort,
    private readonly runtime: TechnicalQcRuntimePort,
  ) {}
  private record(kind: EditorRead['kind'], id: string) {
    return this.data.editorRead({ kind, id }) ?? binding(kind);
  }
  /** Imports are content-bound assets, never generated takes or shot choices. */
  private sourceAsset(
    source: EditorRecord,
    owner: EditorRecord,
    library: EditorLibraryView,
  ): {
    id: string;
    sha256: string;
    sizeBytes: number;
    mimeType: 'video/mp4' | 'video/webm';
  } {
    const b = object(source.data.binding);
    if (source.data.kind === 'generated_take') {
      if (b.owner_id !== owner.id) binding('take_owner');
      const asset = this.data.getAsset(text(b.asset_id, 'take_asset')) ?? binding('take_asset');
      if (
        asset.sha256 !== source.data.sha256 ||
        asset.sizeBytes !== b.size_bytes ||
        asset.mimeType !== 'video/mp4'
      )
        binding('take_asset_digest');
      return {
        id: asset.id,
        sha256: asset.sha256,
        sizeBytes: asset.sizeBytes,
        mimeType: 'video/mp4',
      };
    }
    if (source.data.kind !== 'imported_media') binding('proposal_source');
    const imported = library.importedSources?.find((s) => s.sourceId === source.id);
    if (imported?.archivedAt !== null) binding('import_unavailable');
    if (
      imported.importedAssetId !== b.asset_id ||
      imported.sha256 !== source.data.sha256 ||
      imported.sha256 !== b.sha256 ||
      imported.sizeBytes !== b.size_bytes ||
      imported.mimeType !== b.mime_type ||
      imported.mediaKind !== 'video' ||
      !imported.hasVideo
    )
      binding('import_asset_digest');
    const mimeType = imported.mimeType;
    if (mimeType !== 'video/mp4' && mimeType !== 'video/webm') binding('import_asset_mime');
    return {
      id: imported.importedAssetId,
      sha256: imported.sha256,
      sizeBytes: imported.sizeBytes,
      mimeType,
    };
  }
  private context(input: z.infer<typeof technicalQcReadSchema>) {
    const content = this.data.getContent(input.contentId) ?? binding('content');
    const library = this.data.editorLibrary(content.id);
    const assembly = this.record('assembly', input.assemblyId);
    if (assembly.data.archived_at !== null) binding('assembly_archived');
    const owner = this.record('owner', text(assembly.data.owner_id, 'assembly_owner'));
    const ownerBinding = object(owner.data.binding);
    if (
      owner.data.archived_at !== null ||
      ownerBinding.content_id !== content.id ||
      ownerBinding.scope !== 'shot'
    )
      binding('shot_owner');
    const matching = library.scenes
      .flatMap((s) => s.shots)
      .filter((s) => s.owner?.ownerId === owner.id)
      .flatMap((s) => s.assemblies)
      .filter((a) => a.assemblyId === assembly.id);
    if (matching.length !== 1 || !matching[0]?.timelineId) binding('assembly_timeline');
    const timeline = this.record('timeline', matching[0].timelineId);
    if (timeline.data.assembly_id !== assembly.id || timeline.data.archived_at !== null)
      binding('timeline');
    const parsed = timelineDocumentV1Schema.safeParse(timeline.data.document);
    if (!parsed.success) binding('timeline_document');
    const document = parsed.data;
    const snapshot = object(timeline.data.snapshot);
    if (
      snapshot.document_digest !== editorSha256(document) ||
      snapshot.assembly_revision !== assembly.revision
    )
      binding('timeline_digest');
    const segmentClips = document.clips.filter(
      (c) => !c.archived && c.segmentId === input.segmentId,
    );
    const clips = segmentClips.filter((c) =>
      document.tracks.some((t) => !t.archived && t.id === c.trackId && t.kind === 'video'),
    );
    if (clips.length !== 1) binding(clips.length ? 'clip_ambiguous' : 'segment_clip');
    const clip = clips[0] ?? binding('segment_clip');
    const segment = this.record('segment', input.segmentId);
    if (
      segment.data.owner_id !== owner.id ||
      segment.data.archived_at !== null ||
      segment.revision !== clip.segmentRevision
    )
      binding('segment_revision');
    const range = object(segment.data.snapshot);
    const source = this.record('source', text(range.source_id, 'segment_source'));
    const sourceBinding = object(source.data.binding);
    const asset = this.sourceAsset(source, owner, library);
    const sha = text(source.data.sha256, 'source_digest');
    if (range.asset_digest !== sha) binding('segment_asset_digest');
    const pins = Array.isArray(timeline.data.sourcePins)
      ? timeline.data.sourcePins.map(object)
      : [];
    const pin = pins.filter((p) => p.clip_id === clip.id);
    if (
      pin.length !== 1 ||
      pin[0]?.source_id !== source.id ||
      pin[0]?.asset_digest !== sha ||
      pin[0]?.segment_revision !== segment.revision ||
      pin[0]?.segment_id !== segment.id
    )
      binding('timeline_source_pin');
    const timebase = {
      num: integer(range.timebase_num, 'segment_timebase'),
      den: integer(range.timebase_den, 'segment_timebase'),
    };
    const alignment = linkedGroupAlignment(document, clip.id, () => timebase);
    if (alignment.state === 'diverged' || alignment.state === 'unresolved')
      binding('clip_linked_group');
    for (const audio of segmentClips.filter((c) => c.id !== clip.id)) {
      if (
        !document.tracks.some((t) => !t.archived && t.id === audio.trackId && t.kind === 'audio') ||
        alignment.state !== 'aligned' ||
        !alignment.members.some((member) => member.id === audio.id)
      )
        binding('clip_linked_group');
    }
    if (
      BigInt(clip.sourceInPTS) < BigInt(ticks(range.in_pts, 'segment_range')) ||
      BigInt(clip.sourceOutPTS) > BigInt(ticks(range.out_pts, 'segment_range'))
    )
      binding('clip_range');
    const probes = z.array(editorProbeSchema).safeParse(source.data.probes);
    if (!probes.success) binding('source_probe');
    const selected = probes.data.filter(
      (p) => p.profileDigest === range.probe_profile_digest && p.status === 'supported',
    );
    if (selected.length !== 1) binding('source_probe_ambiguous');
    const probe = selected[0] ?? binding('source_probe_ambiguous');
    if (
      source.data.kind === 'imported_media' &&
      library.importedSources?.find((s) => s.sourceId === source.id)?.probe.resultDigest !==
        probe.resultDigest
    )
      binding('source_probe');
    const video = probe.streams.filter((s) => s.kind === 'video');
    if (video.length !== 1 || !video[0]?.endPTS) binding('video_range');
    return {
      content,
      library,
      assembly,
      owner,
      ownerBinding,
      timeline,
      document,
      snapshot,
      clip,
      segment,
      range,
      source,
      sourceBinding,
      sha,
      timebase,
      probe,
      video: video[0],
      asset,
    };
  }
  public async build(value: unknown): Promise<WorkflowRunStartV1> {
    const parsed = technicalQcStartSchema.safeParse(value);
    if (!parsed.success) throw new TechnicalQcError('TECHNICAL_QC_INPUT_INVALID', 'input');
    const input = parsed.data,
      c = this.context(input),
      d = this.data;
    const script = d.getScript(c.content.scriptId) ?? binding('script');
    const source = await d.directorSourceRead(c.content.id);
    const scene = c.library.scenes.find((s) => s.sceneOrder === c.ownerBinding.scene_order);
    const shots = (scene?.shots ?? []).flatMap((s) => {
      const shot = s.shotId ? d.getShot(s.shotId) : null;
      return shot ? [shot] : [];
    });
    const resolved = resolveEditorOwnerShot(c.ownerBinding, shots);
    if (resolved.state !== 'bound') {
      // V1 has no durable explicit ShotSpec row. Its scene-only script is the implicit spec.
      // Missing rows from an explicit Director batch must remain binding failures.
      const implicitSpec = source.batches.some(
        (b) =>
          b.state === 'ready' &&
          b.sidecar?.scenes.some(
            (s) =>
              s.sceneOrder + (b.sceneOrderOffset ?? 0) === scene?.sceneOrder &&
              s.shots.some((spec) => spec.implicit),
          ),
      );
      if (
        resolved.state === 'missing' &&
        scene &&
        scene.shots.every((s) => s.shotId === null) &&
        (implicitSpec || source.state === 'source_absent')
      )
        intentUnavailable('implicit');
      binding('studioShotId');
    }
    const shot = resolved.shot;
    const batches = source.batches.filter((b) => b.specs.some((s) => s.shotId === shot.shotId));
    if (batches.length > 1) binding('director_batch_ambiguous');
    if (batches.length === 0)
      intentUnavailable(source.state !== 'ready' ? source.state : 'unbound');
    const batch = batches[0] ?? binding('director_batch');
    if (batch.state !== 'ready' || !batch.sidecar) intentUnavailable(batch.state);
    const bindings = batch.specs.filter((s) => s.shotId === shot.shotId);
    if (bindings.length !== 1) binding('director_batch');
    const bound = bindings[0] ?? binding('director_batch');
    if (bound.shotState !== 'current') intentUnavailable(bound.shotState);
    const specs = batch.sidecar.scenes
      .flatMap((s) => s.shots)
      .filter((s) => s.shotSpecId === bound.shotSpecId);
    if (specs.length !== 1) binding('shotSpecId');
    const spec = specs[0] ?? binding('shotSpecId');
    if (spec.implicit) intentUnavailable('implicit');
    if (
      batch.sceneOrderOffset === null ||
      spec.sceneOrder + batch.sceneOrderOffset !== shot.sceneOrder ||
      shot.sceneOrder !== c.ownerBinding.scene_order
    )
      binding('director_scene_binding');
    const fps = c.document.output.fps.num / c.document.output.fps.den;
    const aspect =
      c.document.output.width * 16 === c.document.output.height * 9
        ? '9:16'
        : c.document.output.width * 9 === c.document.output.height * 16
          ? '16:9'
          : c.document.output.width === c.document.output.height
            ? '1:1'
            : null;
    if (!aspect || ![24, 25, 30, 50, 60].includes(fps)) binding('output_profile');
    // Build from the unchanged source-local spec, then scope it through its verified stored batch offset.
    const sourceIntent = toShotIntentSnapshotRef(
      spec,
      {
        schemaVersion: 1,
        workspaceId: text(c.owner.data.workspace_id, 'workspace'),
        projectId: c.content.projectId,
        contentId: c.content.id,
        scopeKind: 'shot',
        sceneOrder: spec.sceneOrder,
        shotId: shot.shotId,
        takeAssetId: null,
        assemblyId: c.assembly.id,
        contentRevision: c.content.revision,
        scriptRevision: script.revision,
      },
      { aspectRatio: aspect, fps: fps as 24 | 25 | 30 | 50 | 60 },
    );
    const intentBody = {
      ...sourceIntent,
      scope: { ...sourceIntent.scope, sceneOrder: shot.sceneOrder },
      shotSpecRevision: shot.contentRevision,
    };
    const intent = { ...intentBody, intentDigest: shotIntentSnapshotDigest(intentBody) };
    const requiredDuration = { frames: c.clip.durationFrames, fps: c.document.output.fps };
    if (
      BigInt(requiredDuration.frames) * 1000000n * BigInt(requiredDuration.fps.den) !==
      BigInt(intent.targetDurationTicks) * BigInt(requiredDuration.fps.num)
    )
      throw new TechnicalQcError('TECHNICAL_QC_DURATION_MISMATCH', 'timeline_slot');
    const sourceBindings: EditorProposalSourceBinding[] = [];
    for (const clip of c.document.clips.filter((x) => !x.archived)) {
      if (
        sourceBindings.some(
          (b) => b.segmentId === clip.segmentId && b.segmentRevision === clip.segmentRevision,
        )
      )
        continue;
      const segment = this.record('segment', clip.segmentId),
        r = object(segment.data.snapshot);
      if (
        segment.revision !== clip.segmentRevision ||
        segment.data.owner_id !== c.owner.id ||
        segment.data.archived_at !== null
      )
        binding('segment_revision');
      const src = this.record('source', text(r.source_id, 'segment_source')),
        b = object(src.data.binding);
      const asset = this.sourceAsset(src, c.owner, c.library);
      const ps = z
        .array(editorProbeSchema)
        .parse(src.data.probes)
        .filter((p) => p.profileDigest === r.probe_profile_digest && p.status === 'supported');
      if (
        ps.length !== 1 ||
        r.asset_digest !== src.data.sha256 ||
        (src.data.kind === 'imported_media' &&
          c.library.importedSources?.find((s) => s.sourceId === src.id)?.probe.resultDigest !==
            ps[0]?.resultDigest)
      )
        binding('proposal_source');
      sourceBindings.push(
        editorProposalSourceBindingSchema.parse({
          sourceId: src.id,
          sourceKind: src.data.kind,
          assetId: asset.id,
          sha256: src.data.sha256,
          probeDigest: (ps[0] ?? binding('proposal_source')).resultDigest,
          scopeBindingDigest: editorSha256([
            c.owner.data.workspace_id,
            c.content.id,
            'shot',
            c.ownerBinding.scene_order,
            c.ownerBinding.canonical_discriminator,
          ]),
          ...(src.data.kind === 'generated_take'
            ? {
                generatedShotBinding: {
                  shotOwnerId: b.owner_id,
                  shotSpecRevision: shot.contentRevision,
                },
              }
            : {}),
          segmentId: segment.id,
          segmentRevision: segment.revision,
        }),
      );
    }
    const profileDigest = computeQCProfileDigest(config),
      profile = { id: 'technical_pass0_v1', version: 1, digest: profileDigest };
    const clipRange = {
      sourceId: c.source.id,
      inPTS: '0',
      outPTS: text(c.video.endPTS, 'video_range'),
      timebase: c.video.timebase,
    };
    const identityBody = {
      identityId:
        'tqc_' +
        editorSha256([
          c.source.id,
          intent.intentDigest,
          profileDigest,
          c.probe.resultDigest,
          clipRange,
        ]),
      workspaceId: sourceIntent.scope.workspaceId,
      sourceId: c.source.id,
      assetId: c.asset.id,
      assetSha256: c.sha,
      probeDigest: c.probe.resultDigest,
      scope: intent.scope,
      intentSnapshotDigest: intent.intentDigest,
      evaluationScope: 'shot_clip' as const,
      profileId: profile.id,
      profileVersion: 1,
      profileDigest,
      toolDigest: c.probe.toolDigest,
    };
    const scope = {
      kind: 'shots' as const,
      orderedOwnerIds: [c.owner.id],
      orderedSourceIds: [c.source.id],
    };
    const shotSnapshot = {
      durationSeconds: shot.durationSeconds,
      visualDescription: shot.visualDescription,
      dialogue: shot.dialogue,
    };
    const sourceInput = {
      inputId: 'source',
      type: 'source' as const,
      scope: 'shot' as const,
      cardinality: 'one' as const,
      from: { kind: 'snapshot' as const, collection: 'sources' as const, ids: [c.source.id] },
    };
    const manifest: WorkflowManifestV1 = {
      schemaVersion: 1,
      manifestId: 'tqc_' + editorSha256(input.clientRequestId),
      definitionId: 'technical_qc_review',
      definitionVersion: 1,
      manifestDigest: profileDigest,
      workspaceId: identityBody.workspaceId,
      projectId: c.content.projectId,
      contentId: c.content.id,
      scope,
      inputSnapshot: {
        contentRevision: c.content.revision,
        scriptRevision: script.revision,
        shotChoiceRevisions: [],
        shotSpecs: [
          {
            ownerId: c.owner.id,
            shotSpecRevision: shot.contentRevision,
            scriptRevision: script.revision,
            snapshot: shotSnapshot,
            snapshotDigest: editorSha256(shotSnapshot),
          },
        ],
        sources: [
          {
            sourceId: c.source.id,
            sourceKind: c.source.data.kind as EditorProposalSourceBinding['sourceKind'],
            assetId: c.asset.id,
            sha256: c.sha,
            probeDigest: c.probe.resultDigest,
          },
        ],
        segments: sourceBindings.map((b) => ({
          segmentId: text(b.segmentId, 'proposal_segment'),
          revision: integer(b.segmentRevision, 'proposal_segment_revision'),
          digest: editorSha256(b),
        })),
        assemblies: [
          {
            assemblyId: c.assembly.id,
            revision: c.assembly.revision,
            timelineId: c.timeline.id,
            timelineRevision: c.timeline.revision,
            documentDigest: editorSha256(c.document),
          },
        ],
        orderDigest: editorSha256({
          orderedOwnerIds: scope.orderedOwnerIds,
          orderedSourceIds: scope.orderedSourceIds,
        }),
      },
      profiles: {
        technicalAnalysis: profile,
        trim: profile,
        output: {
          id: c.document.output.presetId,
          version: c.document.output.presetVersion,
          digest: editorSha256(c.document.output),
        },
        qc: profile,
        transitionRegistry: {
          id: 'unused_transition_registry',
          version: 1,
          digest: editorSha256([]),
        },
      },
      steps: [
        {
          stepId: 'analyze',
          kind: 'technical_analysis',
          kindVersion: 1,
          scope: 'shot',
          dependsOnStepIds: [],
          dependencyOutcomes: [],
          failurePolicy: 'continue_independent',
          inputBindings: [sourceInput],
          outputSlots: [
            { slotId: 'analysis', type: 'analysis', scope: 'shot', cardinality: 'one' },
          ],
          parameters: {
            profileDigest,
            toolDigest: c.probe.toolDigest,
            range: { inPTS: clipRange.inPTS, outPTS: clipRange.outPTS },
          },
        },
        {
          stepId: 'propose',
          kind: 'technical_trim_proposal',
          kindVersion: 1,
          scope: 'shot',
          dependsOnStepIds: ['analyze'],
          dependencyOutcomes: [{ stepId: 'analyze', acceptedOutcomes: ['completed'] }],
          failurePolicy: 'continue_independent',
          inputBindings: [
            sourceInput,
            {
              inputId: 'findings',
              type: 'analysis',
              scope: 'shot',
              cardinality: 'one',
              from: { kind: 'step', stepId: 'analyze', slotId: 'analysis' },
            },
            {
              inputId: 'target',
              type: 'assembly',
              scope: 'shot',
              cardinality: 'one',
              from: { kind: 'snapshot', collection: 'assemblies', ids: [c.assembly.id] },
            },
          ],
          outputSlots: [
            { slotId: 'proposal', type: 'proposal', scope: 'shot', cardinality: 'one' },
          ],
          parameters: { profileDigest },
        },
      ],
      applyPolicy: {
        id: 'person_review',
        version: 1,
        digest: editorSha256({ mode: 'review_each', version: 1 }),
        mode: 'review_each',
        allowedProducerKinds: ['technical'],
        allowedOperationKinds: ['trim'],
        onUncertain: 'needs_review',
        onInsufficient: 'stop_item',
      },
      draftPolicy: { mode: 'new_draft', promote: 'explicit_user_only' },
      executionPolicy: {
        maxLocalConcurrency: 1,
        cancellationMode: 'checkpoint_and_stop',
        failurePolicy: 'continue_independent',
        allowIncompleteScene: false,
        resourceProfileVersion: 1,
      },
      requestedBy: 'studio_person',
      createdAt: text(c.snapshot.created_at, 'timeline_timestamp'),
    };
    manifest.manifestDigest = workflowManifestDigest(manifest);
    return {
      schemaVersion: 1,
      clientRequestId: input.clientRequestId,
      manifest,
      executionInput: {
        schemaVersion: 1,
        items: [
          {
            itemId: 'selected_segment',
            ownerId: c.owner.id,
            sourceId: c.source.id,
            stepIds: ['analyze', 'propose'],
            identity: {
              ...identityBody,
              identityDigest: computeQCAnalysisIdentityDigest(identityBody),
            },
            intent,
            asset: {
              schemaVersion: 1,
              assetId: c.asset.id,
              sha256: c.sha,
              assetRole:
                c.source.data.kind === 'imported_media' ? 'imported_media' : 'generated_take',
              mimeType: c.asset.mimeType,
              sizeBytes: c.asset.sizeBytes,
              probeDigest: c.probe.resultDigest,
            },
            clipRange,
            config,
            target: {
              contentId: c.content.id,
              assemblyId: c.assembly.id,
              assemblyRevision: c.assembly.revision,
              timelineId: c.timeline.id,
              timelineRevision: c.timeline.revision,
              documentDigest: editorSha256(c.document),
              document: c.document,
            },
            sourceBindings,
            clipId: c.clip.id,
            segmentTimebase: c.timebase,
            requiredDuration,
          },
        ],
      },
    };
  }
  public async start(value: unknown) {
    return this.runtime.start(await this.build(value));
  }
  public read(value: unknown): TechnicalQcView {
    const parsed = technicalQcReadSchema.safeParse(value);
    if (!parsed.success) throw new TechnicalQcError('TECHNICAL_QC_INPUT_INVALID', 'input');
    const c = this.context(parsed.data);
    const results = this.data
      .readTechnicalQcResults(
        parsed.data.runId
          ? { runId: parsed.data.runId }
          : { ownerId: c.owner.id, sourceId: c.source.id, limit: 10 },
      )
      .filter(
        (r) =>
          r.assemblyId === c.assembly.id &&
          r.segmentId === c.segment.id &&
          r.segmentRevision === c.segment.revision &&
          r.assetSha256 === c.sha,
      );
    const runId = parsed.data.runId ?? results[0]?.runId;
    if (parsed.data.runId && !results.length) binding('run_segment');
    const run = runId ? this.runtime.get(runId) : null;
    return {
      contractVersion: 1,
      run,
      results,
      conformState:
        run &&
        !['queued', 'running'].includes(run.state) &&
        !run.outputs.some((o) => o.kind === 'editor_proposal')
          ? 'CONFORM_NOT_AVAILABLE'
          : null,
    };
  }
}
