import {
  importDirectorQcShot,
  p8Probe,
  p8Document,
  recutP8,
  type QcShotVariant,
} from '../helpers/director-qc-shot';
import { readdirSync, readFileSync, mkdirSync, copyFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  TechnicalQcRequestService,
  type TechnicalQcDataPort,
} from '../../packages/application/src/technical-qc-request-service';
import {
  StudioSegmentIntelligenceService,
  segmentIntelligenceEvaluateSchema,
  type SegmentIntelligenceEvaluation,
  type SegmentIntelligencePins,
} from '../../packages/application/src/studio-segment-intelligence-service';
import { WorkflowRunService } from '../../packages/application/src/workflow-runtime-service';
import { StudioQCEvaluationService } from '../../packages/application/src/qc-evaluation-service';
import { EchooApplication } from '../../packages/application/src/index';
import { StudioQCRepository } from '../../packages/persistence/src/qc-repository';
import { SqliteStore, type SqliteStoreOptions } from '../../packages/persistence/src/index';
import {
  commandFixture,
  coreDocument,
  setupOperations,
  seedEditorTake,
  editorNow,
} from '../helpers/editor-commands';
import { editorFixtureProbe, editorFixtureDigest } from '../helpers/editor';
import { workflowProbeResult } from '../helpers/workflow-runtime-crash-worker';
import { FakeClock } from '../helpers/runtime';
import { temporaryStudio, rawLoopbackRequest } from '../helpers/studio';
import type { QCProbeRequest, QCProbeResult } from '../../packages/contracts/src/cinematic-qc';
import type { EditProposalV1 } from '../../packages/contracts/src/studio-editor';
import { editorSha256, canonicalEditorJson } from '../../packages/domain/src/editor-canonical';
import { computeQCAnalysisIdentityDigest } from '../../packages/domain/src/cinematic-qc';
import {
  computeBriefDigest,
  validateDirectorRepairBrief,
} from '../../packages/domain/src/director-decision';
import { OMNI_DURATIONS } from '../fixtures/m09d/builders';
import { migrationOwnershipViolations } from '../helpers/migration-ownership';
import { MCP_TOOL_SPECS } from '../../packages/mcp-contracts/src/index';
import {
  loopbackOperations,
  mutationOperations,
} from '../../packages/loopback-transport/src/contracts/index';
import { browserMutationOperations } from '../../packages/loopback-transport/src/contracts/browser';
const cleanup: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
  vi.restoreAllMocks();
});
async function fixture(
  seconds = 8,
  takeSeconds = 10,
  defect = true,
  options: SqliteStoreOptions = {},
  variant: QcShotVariant = 'non_primary',
  realShape = false,
) {
  const initial = await commandFixture(options);
  cleanup.push(() => initial.close());
  const content = await initial.app.studioWorkspaceContentsCreate({
    projectId: initial.project.projectId,
    contentDate: '2026-10-16',
    title: 'QC fresh content',
    format: { kind: 'video', aspect: '9:16', duration: '8s', resolution: '720p' },
  });
  const h = { ...initial, content };
  const shot = await importDirectorQcShot(h, seconds, variant);
  const assetId = seedEditorTake(h, 'qc', shot.shotId);
  h.store.editorCreate(
    {
      ...h.base,
      commandId: 'qc_owner',
      id: 'qc_owner',
      kind: 'owner',
      workspaceId: 'workspace',
      contentId: h.content.id,
      scope: 'shot',
      sceneOrder: 1,
      shotId: shot.shotId,
    },
    'qc',
  );
  const probe = realShape ? p8Probe() : editorFixtureProbe();
  if (!realShape)
    Object.assign(probe.streams[0]!, {
      width: 1080,
      height: 1920,
      fps: { num: 30, den: 1 },
      endPTS: String(takeSeconds * 30),
      framePTS: Array.from({ length: takeSeconds * 30 }, (_, i) => String(i)),
    });
  if (!realShape) {
    probe.containerDuration = String(takeSeconds * 30);
    probe.containerTimebase = { num: 1, den: 30 };
  }
  (realShape
    ? h.store.editorRegisterProbedSource.bind(h.store)
    : h.store.editorCreate.bind(h.store))(
    {
      ...h.base,
      commandId: 'qc_source',
      id: 'qc_source',
      kind: 'generatedSource',
      workspaceId: 'workspace',
      ownerId: 'qc_owner',
      assetId,
      sha256: editorFixtureDigest,
      probe,
    },
    'qc',
  );
  h.store.editorCreate(
    {
      ...h.base,
      commandId: 'qc_segment',
      id: 'qc_segment',
      kind: 'segment',
      ownerId: 'qc_owner',
      sourceId: 'qc_source',
      sha256: editorFixtureDigest,
      probeProfileDigest: probe.profileDigest,
      inPTS: '0',
      outPTS: realShape ? '675000' : String(takeSeconds * 30),
      timebase: { num: 1, den: realShape ? 90000 : 30 },
      streams: realShape ? [0, 1] : [0],
    },
    'qc',
  );
  h.store.editorCreate(
    {
      ...h.base,
      commandId: 'qc_assembly',
      id: 'qc_assembly',
      kind: 'assembly',
      ownerId: 'qc_owner',
      expectedOwnerRevision: 1,
      title: 'QC',
    },
    'qc',
  );
  const doc = coreDocument(1);
  doc.clips[0]!.segmentId = 'qc_segment';
  doc.clips[0]!.sourceOutPTS = String(seconds * 30);
  doc.clips[0]!.durationFrames = String(seconds * 30);
  if (realShape) p8Document(doc);
  h.store.editorCreate(
    {
      ...h.base,
      commandId: 'qc_timeline',
      id: 'qc_timeline',
      kind: 'timeline',
      assemblyId: 'qc_assembly',
      expectedAssemblyRevision: 1,
      document: { ...doc, tracks: [], clips: [] },
    },
    'qc',
  );
  h.store.editorCommand(
    {
      schemaVersion: 1,
      commandId: 'qc_insert',
      actorKind: 'person',
      timelineId: 'qc_timeline',
      expectedTimelineRevision: 1,
      expectedHistoryCursorId: null,
      operations: setupOperations(doc),
    },
    'qc',
  );
  const clock = new FakeClock(new Date(editorNow));
  const port = h.store.workflowRepository({ verifyEvidenceArtifact: () => true });
  const probes = vi.fn(async (p: QCProbeRequest) => {
    const r = workflowProbeResult(p);
    if (realShape) r.cropBox = { x: 0, y: 0, width: 360, height: 640 };
    if (!defect) r.findings = [];
    return r;
  });
  const runtime = new WorkflowRunService(
    port,
    {
      resolveProbe: async (item) => ({
        directory: 'synthetic',
        absoluteMediaPath: 'synthetic',
        managedRoot: 'synthetic',
        asset: item.asset,
        clipRange: item.clipRange,
        config: item.config,
        expectedToolDigest: probe.toolDigest,
        expectedWidth: realShape ? 360 : 1080,
        expectedHeight: realShape ? 640 : 1920,
        hasVideo: true,
        hasAudio: realShape,
        sourceProbe: h.store.workflowSourceProbe(item.identity),
      }),
    },
    { probe: probes },
    clock,
  );
  h.app.configureTechnicalQc(runtime);
  const data: TechnicalQcDataPort = {
    editorRead: h.store.editorRead.bind(h.store),
    editorLibrary: h.store.editorLibrary.bind(h.store),
    getContent: h.store.getStudioContent.bind(h.store),
    getScript: h.store.getKocScript.bind(h.store),
    getShot: h.store.getStudioShot.bind(h.store),
    getAsset: h.store.getAsset.bind(h.store),
    directorSourceRead: h.app.directorSourceRead.bind(h.app),
    readTechnicalQcResults: h.store.readTechnicalQcResults.bind(h.store),
  };
  const service = new TechnicalQcRequestService(data, runtime);
  const input = {
    contentId: h.content.id,
    assemblyId: 'qc_assembly',
    segmentId: 'qc_segment',
    clientRequestId: 'qc_request',
  };
  const head = () => h.store.editorRead({ kind: 'timeline', id: 'qc_timeline' })!;
  const execute = async () => {
    for (let i = 0; i < 2; i++) {
      const claim = port.claim('qc_worker');
      if (claim) await runtime.execute(claim, new AbortController().signal);
    }
  };
  return { h, shot, probe, port, runtime, probes, data, service, input, head, execute };
}

type Fixture = Awaited<ReturnType<typeof fixture>>;
const si = (f: Fixture) =>
  new StudioSegmentIntelligenceService(
    f.data,
    {
      evaluateSegmentIntelligence: f.h.store.evaluateSegmentIntelligence.bind(f.h.store),
      readSegmentIntelligence: f.h.store.readSegmentIntelligence.bind(f.h.store),
    },
    () => OMNI_DURATIONS,
  );
const readInput = (f: Fixture) => ({
  contentId: f.input.contentId,
  assemblyId: f.input.assemblyId,
  segmentId: f.input.segmentId,
});
const evaluate = async (f: Fixture, clientRequestId = 'si_first') =>
  (await si(f).evaluate({ ...f.input, clientRequestId })).evaluation!;
const proposal = (e: SegmentIntelligenceEvaluation): EditProposalV1 => {
  expect(e.decision.m07.kind).toBe('proposal');
  if (e.decision.m07.kind !== 'proposal') throw Error('expected_proposal');
  return e.decision.m07.proposal;
};
function secondTake(f: Fixture) {
  const assetId = seedEditorTake(f.h, 'si_second', f.shot.shotId);
  (f.probe.evidence === 'ffprobe'
    ? f.h.store.editorRegisterProbedSource.bind(f.h.store)
    : f.h.store.editorCreate.bind(f.h.store))(
    {
      ...f.h.base,
      kind: 'generatedSource',
      id: 'si_source2',
      commandId: 'si_source2',
      workspaceId: 'workspace',
      ownerId: 'qc_owner',
      assetId,
      sha256: editorFixtureDigest,
      probe: f.probe,
    },
    'si',
  );
  f.h.store.editorCreate(
    {
      ...f.h.base,
      kind: 'segment',
      id: 'si_segment2',
      commandId: 'si_segment2',
      ownerId: 'qc_owner',
      sourceId: 'si_source2',
      sha256: editorFixtureDigest,
      probeProfileDigest: f.probe.profileDigest,
      inPTS: '0',
      outPTS: f.probe.evidence === 'ffprobe' ? '720000' : '300',
      timebase: { num: 1, den: f.probe.evidence === 'ffprobe' ? 90000 : 30 },
      streams: f.probe.evidence === 'ffprobe' ? [0, 1] : [0],
    },
    'si',
  );
}
let publication = 0;
async function publish(
  f: Fixture,
  sourceId = 'qc_source',
  defectEnd = 15,
  kind: 'black_segment' | 'freeze_segment' = 'black_segment',
) {
  const item = (await f.service.build({ ...f.input, clientRequestId: 'qc_pins' })).executionInput
    .items[0]!;
  const source = f.h.store.editorRead({ kind: 'source', id: sourceId })!;
  const binding = source.data.binding as { asset_id: string };
  const storedProbe = (source.data.probes as Array<{ resultDigest: string }>)[0]!;
  const identityBody = {
    ...item.identity,
    identityId: 'si_qci_' + sourceId,
    sourceId,
    assetId: binding.asset_id,
    probeDigest: storedProbe.resultDigest,
  };
  const identity = {
    ...identityBody,
    identityDigest: computeQCAnalysisIdentityDigest(identityBody),
  };
  const asset = { ...item.asset, assetId: binding.asset_id, probeDigest: storedProbe.resultDigest };
  const repository = new StudioQCRepository(f.h.db, { verifyEvidenceArtifact: () => true });
  repository.invalidateBySource(sourceId);
  const service = new StudioQCEvaluationService({
    repository,
    probes: {
      probe: async (p: QCProbeRequest): Promise<QCProbeResult> => {
        const result = workflowProbeResult(p);
        if (f.probe.evidence === 'ffprobe') {
          result.cropBox = { x: 0, y: 0, width: 360, height: 640 };
          result.ebur128 = {
            integratedLufs: -16,
            loudnessRangeLu: 2,
            truePeakDbtp: -3,
            samplePeakDb: -4,
          };
        }
        result.findings = defectEnd
          ? [
              {
                ...result.findings[0]!,
                kind,
                detector: kind === 'freeze_segment' ? 'freezedetect' : 'blackdetect',
                outPTS: String(defectEnd),
              },
            ]
          : [];
        return result;
      },
    },
  });
  return service.evaluatePass0({
    identity,
    intent: item.intent,
    workerId: 'si_qc_worker',
    leaseEpoch: 1,
    now: new Date(Date.parse(editorNow) + ++publication * 1000).toISOString(),
    probe: {
      directory: 'synthetic',
      absoluteMediaPath: 'synthetic',
      managedRoot: 'synthetic',
      asset,
      clipRange: { ...item.clipRange, sourceId },
      config: item.config,
      expectedToolDigest: item.identity.toolDigest,
      expectedWidth: f.probe.streams[0]!.width ?? 1080,
      expectedHeight: f.probe.streams[0]!.height ?? 1920,
      hasVideo: true,
      hasAudio: f.probe.streams.some((s) => s.kind === 'audio'),
      sourceProbe: f.h.store.workflowSourceProbe(identity),
    },
  });
}
async function alternatives(options: SqliteStoreOptions = {}) {
  const f = await fixture(8, 10, true, options);
  secondTake(f);
  await publish(f);
  await publish(f, 'si_source2', 0);
  return f;
}
const review = (f: Fixture, p: EditProposalV1, kind: 'applyProposal' | 'rejectProposal') => {
  const base = {
    schemaVersion: 1 as const,
    commandId: 'si_' + kind,
    actorKind: 'person' as const,
    proposalId: p.proposalId,
    proposalDigest: p.proposalDigest,
    expectedReviewRevision: 1,
  };
  return f.h.store.editorRootCommand(
    kind === 'applyProposal'
      ? {
          ...base,
          kind,
          expectedTimelineRevision: f.head().revision,
          applyPolicy: {
            id: 'si_person_review',
            version: 1,
            digest: editorSha256('si_person_review'),
            mode: 'review_each',
          },
        }
      : { ...base, kind },
    'si',
  );
};

describe('M09 I5 segment intelligence wiring', () => {
  it('P8 revision-2 primary linked AV evaluates and creates a pending linked replacement', async () => {
    const f = await fixture(8, 8, true, {}, 'primary_single', true);
    recutP8(f.h)();
    secondTake(f);
    await publish(f);
    await publish(f, 'si_source2', 0);
    const head = f.head();
    const result = await evaluate(f);
    expect(result.decision.outcome).toBe('TECHNICAL_PREFERENCE_REVIEW');
    expect(result.decision.m07.kind).toBe('proposal');
    if (result.decision.m07.kind === 'proposal')
      expect(result.decision.m07.proposal.operations).toContainEqual(
        expect.objectContaining({ kind: 'replaceTake', segmentId: 'si_segment2' }),
      );
    expect(result.proposalReviewState).toBe('pending');
    expect(f.head()).toEqual(head);
  });
  it('P7 refuses a mismatched primary-shot evaluation pin and stored read with zero writes', async () => {
    const f = await fixture(8, 10, true, {}, 'primary_two');
    secondTake(f);
    await publish(f);
    await publish(f, 'si_source2', 0);
    const e = await evaluate(f);
    const other = f.h.store.listStudioShots(f.h.content.id, 1).find((s) => !s.isPrimary)!;
    const forged = new StudioSegmentIntelligenceService(f.data, {
      evaluateSegmentIntelligence: (pins) =>
        f.h.store.evaluateSegmentIntelligence({ ...pins, shotId: other.shotId }),
      readSegmentIntelligence: () => null,
    });
    const before = f.h.snapshot();
    await expect(
      forged.evaluate({ ...f.input, clientRequestId: 'wrong_shot' }),
    ).rejects.toMatchObject({ code: 'SEGMENT_INTELLIGENCE_INPUT_STALE', detail: 'target_pins' });
    expect(f.h.snapshot()).toEqual(before);
    f.h.run(
      'UPDATE studio_segment_intelligence_evaluations SET shot_id=? WHERE id=?',
      other.shotId,
      e.evaluationId,
    );
    const tampered = f.h.snapshot();
    expect(() => si(f).read(readInput(f))).toThrow(
      expect.objectContaining({ code: 'SEGMENT_INTELLIGENCE_INPUT_STALE', detail: 'shot_binding' }),
    );
    expect(f.h.snapshot()).toEqual(tampered);
  });
  it.each(['primary_two', 'primary_single', 'non_primary'] as const)(
    'P7 publishes and reads a pending proposal for %s',
    async (variant) => {
      const f = await fixture(8, 10, true, {}, variant);
      secondTake(f);
      await publish(f);
      await publish(f, 'si_source2', 0);
      const e = await evaluate(f);
      expect(proposal(e).proposalId).toBeTruthy();
      expect(e.proposalReviewState).toBe('pending');
      const before = f.h.snapshot();
      expect(si(f).read(readInput(f)).evaluation?.evaluationId).toBe(e.evaluationId);
      expect(f.h.snapshot()).toEqual(before);
    },
  );
  it('accepts the inherited 64-brief history bound and refuses 65 with no writes', async () => {
    const f = await fixture();
    await publish(f, 'qc_source', 299);
    const e = await evaluate(f, 'history_seed'),
      b = e.brief!;
    const originalId = String(
      f.h.db.prepare('SELECT id FROM studio_director_repair_briefs').get()!.id,
    );
    const insert = (n: number) => {
      const key = editorSha256(['synthetic_history', n]);
      const body = {
        ...b,
        briefId: 'sib_' + key.slice(0, 40),
        idempotencyKey: key,
        route: 'human_review' as const,
        generation: null,
        stopReason: 'ATTEMPTS_EXHAUSTED' as const,
        attempt: { ...b.attempt, ordinal: null, priorRegenerationBriefs: 1 },
      };
      const brief = validateDirectorRepairBrief({ ...body, briefDigest: computeBriefDigest(body) });
      f.h.run(
        `INSERT INTO studio_director_repair_briefs SELECT ?,evaluation_id,workspace_id,content_id,owner_id,shot_id,assembly_id,timeline_id,timeline_revision,intent_snapshot_digest,comparison_digest,profile_digest,?,?, 'ESCALATE_HUMAN',0,0,regeneration_brief_limit,'["ATTEMPTS_EXHAUSTED"]',?,created_at FROM studio_director_repair_briefs WHERE id=?`,
        'drb_' + key,
        brief.briefDigest,
        key,
        canonicalEditorJson(brief),
        originalId,
      );
    };
    for (let n = 1; n < 64; n++) insert(n);
    expect((await evaluate(f, 'history_64')).directorBriefQuota).toEqual({ used: 1, limit: 2 });
    insert(64);
    const before = f.h.snapshot();
    await expect(evaluate(f, 'history_65')).rejects.toMatchObject({
      code: 'SEGMENT_INTELLIGENCE_HISTORY_LIMIT',
    });
    expect(f.h.snapshot()).toEqual(before);
  });
  it('refuses a stored brief digest collision without adding an evaluation or consuming quota', async () => {
    const f = await fixture();
    await publish(f, 'qc_source', 299);
    await evaluate(f, 'brief_seed');
    f.h.run('UPDATE studio_director_repair_briefs SET brief_digest=?', 'b'.repeat(64));
    const before = f.h.snapshot();
    await expect(evaluate(f, 'brief_collision')).rejects.toMatchObject({
      code: 'SEGMENT_INTELLIGENCE_BRIEF_COLLISION',
    });
    expect(f.h.snapshot()).toEqual(before);
  });
  it('upgrades a populated 042 database exactly once, preserves its rows, and rejects unknown migration ownership', async () => {
    const priorDir = path.resolve('tmp/os-temp/si_042_' + crypto.randomUUID());
    mkdirSync(priorDir, { recursive: true });
    cleanup.push(() => {
      if (!priorDir.startsWith(path.resolve('tmp/os-temp') + path.sep))
        throw Error('unsafe_test_cleanup');
      rmSync(priorDir, { recursive: true, force: true });
    });
    const migrations = readdirSync('packages/persistence/migrations')
      .filter((n) => n.endsWith('.sql'))
      .sort();
    for (const name of migrations.filter((n) => Number(n.slice(0, 3)) <= 42))
      copyFileSync(path.join('packages/persistence/migrations', name), path.join(priorDir, name));
    const h = await commandFixture({ migrationsDirectory: priorDir });
    cleanup.push(() => h.close());
    const before = h.snapshot();
    const upgraded = new SqliteStore(h.dbFile);
    upgraded.close();
    const reopened = new SqliteStore(h.dbFile);
    reopened.close();
    for (const [name, rows] of Object.entries(before))
      if (name !== 'schema_migrations') expect(h.snapshot()[name]).toBe(rows);
    expect(
      h.db.prepare('SELECT count(*) AS n FROM schema_migrations WHERE version=43').get()!.n,
    ).toBe(1);
    expect(
      h.db.prepare('SELECT count(*) AS n FROM studio_segment_intelligence_evaluations').get()!.n,
    ).toBe(0);
    expect(migrationOwnershipViolations(migrations, [])).toEqual([]);
    expect(migrationOwnershipViolations([...migrations, '044_hypothetical.sql'], [])).toEqual([
      '044_hypothetical.sql',
    ]);
  });
  it('refuses client history, fixture opt-ins, and forged pins at the strict request boundary', () => {
    const input = {
      contentId: 'content',
      assemblyId: 'assembly',
      segmentId: 'segment',
      clientRequestId: 'request',
    };
    expect(segmentIntelligenceEvaluateSchema.safeParse(input).success).toBe(true);
    for (const key of [
      'history',
      'allowFixtureProvenance',
      'profile',
      'qc',
      'intent',
      'sourceBindings',
    ]) {
      const parsed = segmentIntelligenceEvaluateSchema.safeParse({ ...input, [key]: [] });
      expect(parsed.success).toBe(false);
      if (!parsed.success)
        expect(parsed.error.issues[0]).toMatchObject({ code: 'unrecognized_keys', keys: [key] });
    }
    expect(MCP_TOOL_SPECS).toHaveLength(11);
    expect(readFileSync('packages/mcp-contracts/src/index.ts', 'utf8')).toMatch(
      /contractVersion: 1;/u,
    );
  });
  it('guards the evaluate route with Origin and CSRF before dispatch and keeps read outside the mutation sets', async () => {
    expect(loopbackOperations.filter((op) => op.startsWith('studioSegmentIntelligence'))).toEqual([
      'studioSegmentIntelligenceEvaluate',
      'studioSegmentIntelligenceRead',
    ]);
    expect(mutationOperations.has('studioSegmentIntelligenceEvaluate')).toBe(true);
    expect(browserMutationOperations.has('studioSegmentIntelligenceEvaluate')).toBe(true);
    expect(mutationOperations.has('studioSegmentIntelligenceRead')).toBe(false);
    expect(browserMutationOperations.has('studioSegmentIntelligenceRead')).toBe(false);
    const evaluation = vi
      .spyOn(EchooApplication.prototype, 'studioSegmentIntelligenceEvaluate')
      .mockResolvedValue({ contractVersion: 1, evaluation: null });
    const read = vi
      .spyOn(EchooApplication.prototype, 'studioSegmentIntelligenceRead')
      .mockResolvedValue({ contractVersion: 1, evaluation: null });
    const holder = await temporaryStudio();
    cleanup.push(holder.cleanup);
    const session = await rawLoopbackRequest(holder.server, { path: '/__echoo/ui/session' });
    const cookie = session.headers['set-cookie']?.[0]?.split(';', 1)[0] ?? '';
    const csrf = (JSON.parse(session.body) as { csrfToken: string }).csrfToken;
    const origin = 'http://127.0.0.1:' + String(holder.server.port);
    const body = JSON.stringify({
      contractVersion: 1,
      requestId: 'si_http',
      input: {
        contentId: 'content',
        assemblyId: 'assembly',
        segmentId: 'segment',
        clientRequestId: 'request',
      },
    });
    for (const [headers, code] of [
      [{ Cookie: cookie, 'X-Echoo-CSRF': csrf }, 'ORIGIN_REJECTED'],
      [{ Cookie: cookie, Origin: origin }, 'CSRF_REJECTED'],
      [{ Cookie: cookie, Origin: 'http://invalid.test', 'X-Echoo-CSRF': csrf }, 'ORIGIN_REJECTED'],
    ] as const) {
      const r = await rawLoopbackRequest(holder.server, {
        path: '/__echoo/api/v1/studioSegmentIntelligenceEvaluate',
        method: 'POST',
        headers,
        body,
      });
      expect(r.status).toBe(403);
      expect(JSON.parse(r.body)).toMatchObject({ error: { code } });
    }
    expect(evaluation).not.toHaveBeenCalled();
    const accepted = await rawLoopbackRequest(holder.server, {
      path: '/__echoo/api/v1/studioSegmentIntelligenceEvaluate',
      method: 'POST',
      headers: { Cookie: cookie, Origin: origin, 'X-Echoo-CSRF': csrf },
      body,
    });
    expect(accepted.status).toBe(200);
    expect(evaluation).toHaveBeenCalledOnce();
    const viewed = await rawLoopbackRequest(holder.server, {
      path: '/__echoo/api/v1/studioSegmentIntelligenceRead',
      method: 'POST',
      headers: { Cookie: cookie },
      body: JSON.stringify({
        contractVersion: 1,
        requestId: 'si_read',
        input: { contentId: 'content', assemblyId: 'assembly', segmentId: 'segment' },
      }),
    });
    expect(viewed.status).toBe(200);
    expect(read).toHaveBeenCalledOnce();
  });
  it('rechecks all target and source pins after the async read, with zero writes on drift', async () => {
    const f = await alternatives();
    let pins!: SegmentIntelligencePins;
    await new StudioSegmentIntelligenceService(f.data, {
      evaluateSegmentIntelligence: (p) => {
        pins = p;
        return {} as SegmentIntelligenceEvaluation;
      },
      readSegmentIntelligence: () => null,
    }).evaluate(f.input);
    for (const bad of [
      { ...pins, contentRevision: pins.contentRevision + 1 },
      { ...pins, scriptRevision: pins.scriptRevision + 1 },
      { ...pins, shotSpecRevision: pins.shotSpecRevision + 1 },
      { ...pins, shotViewDigest: '0'.repeat(64) },
      {
        ...pins,
        item: { ...pins.item, target: { ...pins.item.target!, documentDigest: '0'.repeat(64) } },
      },
      {
        ...pins,
        item: {
          ...pins.item,
          sourceBindings: pins.item.sourceBindings.map((b) => ({ ...b, sha256: '0'.repeat(64) })),
        },
      },
    ]) {
      const before = f.h.snapshot();
      expect(() => f.h.store.evaluateSegmentIntelligence(bad)).toThrowError(
        expect.objectContaining({ code: 'SEGMENT_INTELLIGENCE_INPUT_STALE' }),
      );
      expect(f.h.snapshot()).toEqual(before);
    }
    expect(f.h.store.evaluateSegmentIntelligence(pins).proposalReviewState).toBe('pending');
  });
  it('skips a corrupt published QC bundle without invalidating it, then reads the stored evaluation without writes', async () => {
    const f = await alternatives();
    const trigger = String(
      f.h.db
        .prepare("SELECT sql FROM sqlite_master WHERE name='studio_qc_reports_no_update'")
        .get()!.sql,
    );
    f.h.db.exec('DROP TRIGGER studio_qc_reports_no_update');
    f.h.run(
      "UPDATE studio_qc_pass0_reports SET report_json='{}' WHERE identity_id=(SELECT id FROM studio_qc_analysis_identities WHERE source_id='qc_source')",
    );
    f.h.db.exec(trigger);
    const cache = f.h.db
      .prepare("SELECT cache_state FROM studio_qc_analysis_identities WHERE source_id='qc_source'")
      .get();
    const e = await evaluate(f);
    expect(e.corruptBundleCount).toBe(1);
    expect(
      f.h.db
        .prepare(
          "SELECT cache_state FROM studio_qc_analysis_identities WHERE source_id='qc_source'",
        )
        .get(),
    ).toEqual(cache);
    const before = f.h.snapshot();
    expect(si(f).read(readInput(f)).evaluation?.evaluationId).toBe(e.evaluationId);
    expect(f.h.snapshot()).toEqual(before);
    expect(() => si(f).read({ ...readInput(f), contentId: 'foreign' })).toThrowError(
      expect.objectContaining({ code: 'SEGMENT_INTELLIGENCE_INPUT_STALE' }),
    );
    expect(f.h.snapshot()).toEqual(before);
  });
  it('preserves a modified proposal and its person-authored replacement on reevaluation', async () => {
    const f = await alternatives(),
      p = proposal(await evaluate(f));
    f.h.store.editorRootCommand(
      {
        schemaVersion: 1,
        commandId: 'si_modify',
        actorKind: 'person',
        kind: 'modifyProposal',
        proposalId: p.proposalId,
        proposalDigest: p.proposalDigest,
        expectedReviewRevision: 1,
        newProposalId: 'si_modified',
        operations: p.operations,
        reasons: ['person_modified'],
      },
      'si',
    );
    const before = f.h.snapshot();
    expect((await evaluate(f, 'after_modify')).proposalReviewState).toBe('modified');
    for (const table of [
      'studio_edit_proposals',
      'studio_proposal_reviews',
      'studio_edit_receipts',
      'audit_events',
    ])
      expect(f.h.snapshot()[table]).toBe(before[table]);
  });
  it('Pass 0 produces a technical-only pending replaceTake without touching the timeline; same request replays with zero writes', async () => {
    const f = await alternatives(),
      before = f.head();
    const e = (
      await f.h.app.studioSegmentIntelligenceEvaluate({
        ...f.input,
        clientRequestId: 'app_evaluate',
      })
    ).evaluation!;
    expect(e.decision.outcome).toBe('TECHNICAL_PREFERENCE_REVIEW');
    expect(e.candidates.length).toBeGreaterThan(0);
    for (const candidate of e.candidates)
      expect(Object.values(candidate.axes)).toEqual([
        'UNCERTAIN',
        'UNCERTAIN',
        'UNCERTAIN',
        'UNCERTAIN',
      ]);
    expect(e.proposalReviewState).toBe('pending');
    const p = proposal(e);
    expect(p.producer).toEqual({
      kind: 'm09d_segment_intelligence',
      name: 'take_selection',
      version: 1,
    });
    expect(p.operations).toContainEqual(
      expect.objectContaining({ kind: 'replaceTake', segmentId: 'si_segment2' }),
    );
    expect(
      p.assessments.some(
        (a) =>
          a.verdict === 'UNCERTAIN' &&
          a.basis === 'technical' &&
          canonicalEditorJson(a.reasons) === canonicalEditorJson(['pass0_signal_only']),
      ),
    ).toBe(true);
    expect(f.head()).toEqual(before);
    const snapshot = f.h.snapshot();
    expect(
      (
        await f.h.app.studioSegmentIntelligenceEvaluate({
          ...f.input,
          clientRequestId: 'app_evaluate',
        })
      ).evaluation,
    ).toMatchObject({ evaluationId: e.evaluationId, replayed: true });
    expect(f.h.snapshot()).toEqual(snapshot);
  });
  it.each(['after_proposal_before_evaluation', 'before_commit'] as const)(
    'rolls the entire database back when the %s barrier throws',
    async (phase) => {
      let armed = false,
        sawProposal = false;
      const f: Fixture = await alternatives({
        segmentIntelligenceBarrierForTesting: (point) => {
          if (armed && point === phase) {
            sawProposal = (
              (f.h.store.editorRead({ kind: 'proposals', id: 'qc_timeline' })?.data.proposals ??
                []) as Array<{ state: string }>
            ).some((p) => p.state === 'pending');
            throw Error('si_barrier');
          }
        },
      });
      // The editor reader shares the writer's connection and observes the pending proposal.
      armed = true;
      const before = f.h.snapshot();
      await expect(evaluate(f)).rejects.toThrow('si_barrier');
      expect(f.h.snapshot()).toEqual(before);
      expect(sawProposal).toBe(true);
      armed = false;
      expect((await evaluate(f)).proposalReviewState).toBe('pending');
    },
  );
  it('binds replay to fresh QC evidence on an unchanged timeline', async () => {
    const f = await alternatives(),
      first = await evaluate(f),
      head = f.head();
    await publish(f, 'si_source2', 1);
    expect(f.head()).toEqual(head);
    const before = f.h.snapshot();
    await expect(evaluate(f)).rejects.toMatchObject({
      code: 'SEGMENT_INTELLIGENCE_REQUEST_CONFLICT',
    });
    expect(f.h.snapshot()).toEqual(before);
    const next = await evaluate(f, 'after_qc');
    expect(next.qcEvidenceDigest).not.toBe(first.qcEvidenceDigest);
    expect(next.comparison.comparisonDigest).not.toBe(first.comparison.comparisonDigest);
    expect(next.decision.decisionId).not.toBe(first.decision.decisionId);
    expect(proposal(next).proposalId).not.toBe(proposal(first).proposalId);
  });
  it('preserves rejection across a new request and a later wall clock, instead of creating another pending proposal', async () => {
    const f = await alternatives(),
      first = await evaluate(f),
      p = proposal(first);
    review(f, p, 'rejectProposal');
    const before = f.h.snapshot();
    const opened = new SqliteStore(
      f.h.dbFile,
      new FakeClock(new Date('2026-11-05T10:00:00.000Z')),
      { editorFixturesForTesting: true },
    );
    cleanup.push(() => opened.close());
    const app = new EchooApplication(opened);
    const again = (
      await app.studioSegmentIntelligenceEvaluate({ ...f.input, clientRequestId: 'after_reject' })
    ).evaluation!;
    expect(proposal(again).proposalId).toBe(p.proposalId);
    expect(again.proposalReviewState).toBe('rejected');
    const after = f.h.snapshot();
    for (const table of [
      'studio_edit_proposals',
      'studio_proposal_reviews',
      'studio_edit_receipts',
      'audit_events',
      'studio_director_repair_briefs',
    ])
      expect(after[table]).toBe(before[table]);
    const snapshot = f.h.snapshot();
    expect(
      (await app.studioSegmentIntelligenceRead(readInput(f))).evaluation?.proposalReviewState,
    ).toBe('rejected');
    expect(f.h.snapshot()).toEqual(snapshot);
  });
  it.each([
    'digest',
    'document_json',
    'producer_kind',
    'producer_name',
    'producer_version',
    'basis',
    'content_id',
    'assembly_revision',
    'timeline_revision',
    'document_digest',
    'profile_digest',
    'workflow_run_id',
    'created_at',
  ] as const)('refuses an existing proposal collision in %s with zero writes', async (column) => {
    const f = await alternatives(),
      p = proposal(await evaluate(f));
    const integer = ['producer_version', 'assembly_revision', 'timeline_revision'].includes(column);
    const value = integer
      ? 77
      : column === 'digest' || column.endsWith('digest')
        ? 'b'.repeat(64)
        : column === 'document_json'
          ? '{"schemaVersion":1,"injected":true}'
          : column === 'basis'
            ? 'semantic'
            : column === 'created_at'
              ? '2026-11-05T00:00:00.000Z'
              : 'collision';
    f.h.db.exec('PRAGMA foreign_keys=OFF'); // adversarial fixture corruption only, never a product path
    const trigger = String(
      f.h.db
        .prepare("SELECT sql FROM sqlite_master WHERE name='studio_edit_proposals_no_update'")
        .get()!.sql,
    );
    f.h.db.exec('DROP TRIGGER studio_edit_proposals_no_update');
    f.h.run(`UPDATE studio_edit_proposals SET ${column}=? WHERE id=?`, value, p.proposalId);
    f.h.db.exec(trigger);
    f.h.db.exec('PRAGMA foreign_keys=ON');
    const before = f.h.snapshot();
    await expect(evaluate(f, 'collision_request')).rejects.toMatchObject({
      code: 'SEGMENT_INTELLIGENCE_PROPOSAL_COLLISION',
    });
    expect(f.h.snapshot()).toEqual(before);
  });
  it('applies through M07 once, reports applied and already_satisfied, and Undo restores Take 1', async () => {
    const f = await alternatives(),
      e = await evaluate(f),
      p = proposal(e),
      before = f.head();
    const count = Number(
      f.h.db
        .prepare("SELECT count(*) AS n FROM studio_edit_history WHERE timeline_id='qc_timeline'")
        .get()!.n,
    );
    review(f, p, 'applyProposal');
    const after = f.head();
    expect(after.revision).toBe(before.revision + 1);
    expect(
      (after.data.document as { clips: Array<{ segmentId: string }> }).clips[0]?.segmentId,
    ).toBe('si_segment2');
    expect(
      Number(
        f.h.db
          .prepare("SELECT count(*) AS n FROM studio_edit_history WHERE timeline_id='qc_timeline'")
          .get()!.n,
      ),
    ).toBe(count + 1);
    expect(si(f).read(readInput(f)).evaluation?.proposalReviewState).toBe('applied');
    const satisfied = (
      await si(f).evaluate({ ...f.input, segmentId: 'si_segment2', clientRequestId: 'after_apply' })
    ).evaluation!;
    expect(satisfied.m07).toEqual({ kind: 'already_satisfied' });
    expect(satisfied.decision.m07).toEqual({ kind: 'none', reasons: ['already_selected'] });
    f.h.store.editorCommand(
      {
        schemaVersion: 1,
        commandId: 'si_undo',
        actorKind: 'person',
        timelineId: 'qc_timeline',
        expectedTimelineRevision: after.revision,
        expectedHistoryCursorId: after.data.history_cursor_id as string,
        operations: [{ kind: 'undo' }],
      },
      'si',
    );
    expect(f.head().data.document).toEqual(before.data.document);
  });
  it('reads a stale pending proposal without writes and M07 refuses its Apply', async () => {
    const f = await alternatives(),
      p = proposal(await evaluate(f)),
      head = f.head();
    const clipId = (head.data.document as { clips: Array<{ id: string }> }).clips[0]!.id;
    f.h.store.editorCommand(
      {
        schemaVersion: 1,
        commandId: 'si_other_edit',
        actorKind: 'person',
        timelineId: head.id,
        expectedTimelineRevision: head.revision,
        expectedHistoryCursorId: head.data.history_cursor_id as string,
        operations: [
          {
            kind: 'trim',
            clipId,
            edge: 'out',
            sourceInPTS: '0',
            sourceOutPTS: '239',
            rippleTrackIds: [],
          },
        ],
      },
      'si',
    );
    const before = f.h.snapshot();
    expect(si(f).read(readInput(f)).evaluation?.proposalReviewState).toBe('stale');
    expect(f.h.snapshot()).toEqual(before);
    expect(() => review(f, p, 'applyProposal')).toThrowError(
      expect.objectContaining({ code: 'EDITOR_PROPOSAL_STALE' }),
    );
    expect(f.h.snapshot()).toEqual(before);
  });
  it('serializes two final-slot competitors across store connections; only one consumes slot 2', async () => {
    const f = await fixture();
    await publish(f, 'qc_source', 299);
    const first = await evaluate(f, 'brief_1');
    expect(first.brief?.attempt.ordinal).toBe(1);
    expect(first.repairBrief?.route).toBe('REGENERATE_SAME_PROMPT');
    await publish(f, 'qc_source', 298, 'freeze_segment');
    let pins!: SegmentIntelligencePins;
    await new StudioSegmentIntelligenceService(
      f.data,
      {
        evaluateSegmentIntelligence: (p) => {
          pins = p;
          return first;
        },
        readSegmentIntelligence: () => null,
      },
      () => OMNI_DURATIONS,
    ).evaluate({ ...f.input, clientRequestId: 'req_2' });
    const other = new SqliteStore(f.h.dbFile, new FakeClock(new Date(editorNow)), {
      editorFixturesForTesting: true,
    });
    cleanup.push(() => other.close());
    const second = f.h.store.evaluateSegmentIntelligence(pins);
    expect(second.brief?.attempt.ordinal).toBe(2);
    await publish(f, 'qc_source', 297);
    const third = other.evaluateSegmentIntelligence({ ...pins, clientRequestId: 'req_3' });
    expect(third.repairBrief).toEqual({
      route: 'ESCALATE_HUMAN',
      escalationReasons: ['ATTEMPTS_EXHAUSTED'],
    });
    expect(third.brief?.generation).toBeNull();
    expect(third.directorBriefQuota).toEqual({ used: 2, limit: 2 });
    expect(
      Number(
        f.h.db
          .prepare(
            'SELECT count(*) AS n FROM studio_director_repair_briefs WHERE is_regeneration_brief=1',
          )
          .get()!.n,
      ),
    ).toBe(2);
    const before = f.h.snapshot();
    expect(other.evaluateSegmentIntelligence({ ...pins, clientRequestId: 'req_3' }).replayed).toBe(
      true,
    );
    expect(f.h.snapshot()).toEqual(before);
  });
  it('links a brief replay across a changed timeline without resetting quota or rebinding its original decision', async () => {
    const f = await fixture();
    await publish(f, 'qc_source', 299);
    const first = await evaluate(f, 'before_move');
    const h = f.head(),
      clipId = (h.data.document as { clips: Array<{ id: string }> }).clips[0]!.id;
    f.h.store.editorCommand(
      {
        schemaVersion: 1,
        commandId: 'si_fit',
        actorKind: 'person',
        timelineId: h.id,
        expectedTimelineRevision: h.revision,
        expectedHistoryCursorId: h.data.history_cursor_id as string,
        operations: [
          {
            kind: 'setFit',
            clipId,
            fit: { mode: 'crop', crop: { x: 0, y: 0, width: 1, height: 1 }, background: '#000000' },
          },
        ],
      },
      'si',
    );
    const next = await evaluate(f, 'after_move');
    expect(next.decision.decisionId).not.toBe(first.decision.decisionId);
    expect(next.brief).toEqual(first.brief);
    expect(next.plan.repairBrief).toBeNull();
    expect(next.directorBriefQuota).toEqual({ used: 1, limit: 2 });
  });
});
