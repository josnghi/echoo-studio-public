import { importDirectorQcShot, type QcShotVariant } from '../helpers/director-qc-shot';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  EchooApplication,
  HumanDecisionApplication,
  LiveExecutionApplication,
} from '../../packages/application/src/index';
import { ManagedAssetStore } from '../../packages/asset-store/src/index';
import { SqliteStore, type SqliteStoreOptions } from '../../packages/persistence/src/index';
import {
  TechnicalQcRequestService,
  type TechnicalQcDataPort,
} from '../../packages/application/src/technical-qc-request-service';
import { StudioSegmentIntelligenceService } from '../../packages/application/src/studio-segment-intelligence-service';
import { WorkflowRunService } from '../../packages/application/src/workflow-runtime-service';
import { StudioQCEvaluationService } from '../../packages/application/src/qc-evaluation-service';
import { StudioQCRepository } from '../../packages/persistence/src/qc-repository';
import {
  commandFixture,
  coreDocument,
  setupOperations,
  seedEditorTake,
  editorNow,
} from '../helpers/editor-commands';
import { editorFixtureProbe, editorFixtureDigest } from '../helpers/editor';
import { workflowProbeResult } from '../helpers/workflow-runtime-crash-worker';
import { FakeClock, RecordingPresenceChannel } from '../helpers/runtime';
import type { QCProbeRequest, QCProbeResult } from '../../packages/contracts/src/cinematic-qc';
import type { GenerationIntent } from '../../packages/contracts/src/index';
import { FLOW } from '../fixtures/m09c/materials';
import { OMNI_DURATIONS } from '../fixtures/m09d/builders';
import { editorSha256 } from '../../packages/domain/src/editor-canonical';
import {
  computeQCAnalysisIdentityDigest,
  buildPass0QCFeedbackEnvelope,
} from '../../packages/domain/src/cinematic-qc';
import {
  validateQCRepairActionRef,
  qcRepairActionRefDigest,
} from '../../packages/domain/src/production-boundary';
import { PROMPT_REPAIR_DEFECT_CONSTRAINTS } from '../../packages/contracts/src/prompt-package';
import { MCP_TOOL_SPECS } from '../../packages/mcp-contracts/src/index';
const cleanup: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
  vi.restoreAllMocks();
});
async function fixture(
  seconds = 7,
  takeSeconds = 10,
  defect = true,
  options: SqliteStoreOptions = {},
  variant: QcShotVariant = 'non_primary',
) {
  const initial = await commandFixture(options);
  cleanup.push(() => initial.close());
  const truth = {
    liveProviderSupported: true,
    billableActionsSupported: true,
    networkProvidersEnabled: true,
    billableActionsEnabled: true,
    providerCapabilities: [structuredClone(FLOW)],
  };
  const app = new EchooApplication(
    initial.store,
    new ManagedAssetStore(path.join(initial.dir, 'assets')),
    truth,
  );
  const content = await app.studioWorkspaceContentsCreate({
    projectId: initial.project.projectId,
    contentDate: '2026-10-16',
    title: 'QC fresh content',
    format: { kind: 'video', aspect: '9:16', duration: '8s', resolution: '720p' },
  });
  const h = { ...initial, app, content };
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
  const probe = editorFixtureProbe();
  Object.assign(probe.streams[0]!, {
    width: 1080,
    height: 1920,
    fps: { num: 30, den: 1 },
    endPTS: String(takeSeconds * 30),
    framePTS: Array.from({ length: takeSeconds * 30 }, (_, i) => String(i)),
  });
  probe.containerDuration = String(takeSeconds * 30);
  probe.containerTimebase = { num: 1, den: 30 };
  h.store.editorCreate(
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
      outPTS: String(takeSeconds * 30),
      timebase: { num: 1, den: 30 },
      streams: [0],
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
        expectedWidth: 1080,
        expectedHeight: 1920,
        hasVideo: true,
        hasAudio: false,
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
  return { h, shot, probe, port, runtime, probes, data, service, input, head, execute, truth };
}

type Fixture = Awaited<ReturnType<typeof fixture>>;
describe('P7 primary brief binding', () => {
  it.each(['primary_two', 'primary_single', 'non_primary'] as const)(
    'resolves the active regeneration brief for %s',
    async (variant) => {
      const f = await fixture(7, 10, true, {}, variant);
      await publish(f, 'qc_source', 150);
      await si(f).evaluate(f.input);
      const before = f.h.snapshot();
      expect(
        f.h.store.readStudioShotRepairContext({ contentId: f.h.content.id, shotId: f.shot.shotId }),
      ).toMatchObject({ status: 'fresh' });
      const view = await f.h.app.studioDirectorShotProposal({
        contentId: f.h.content.id,
        shotId: f.shot.shotId,
        target,
      });
      expect(view.regenerationBrief?.state).toBe('active');
      expect(f.h.snapshot()).toEqual(before);
    },
  );
});
const si = (f: Fixture) =>
  new StudioSegmentIntelligenceService(
    f.data,
    {
      evaluateSegmentIntelligence: f.h.store.evaluateSegmentIntelligence.bind(f.h.store),
      readSegmentIntelligence: f.h.store.readSegmentIntelligence.bind(f.h.store),
    },
    () => OMNI_DURATIONS,
  );
const evaluate = async (f: Fixture, clientRequestId = 'first') =>
  (await si(f).evaluate({ ...f.input, clientRequestId })).evaluation!;
const target = {
  providerId: 'google_flow',
  model: 'Omni 1.2 Flash',
  targetKind: 'shot_video' as const,
  aspectRatio: '9:16',
  generationDuration: '6s',
};
const proposal = async (f: Fixture) =>
  (
    await f.h.app.studioDirectorShotProposal({
      contentId: f.h.content.id,
      shotId: f.shot.shotId,
      target,
    })
  ).regenerationBrief!;
function secondTake(f: Fixture) {
  const assetId = seedEditorTake(f.h, 'si_second', f.shot.shotId);
  f.h.store.editorCreate(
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
      outPTS: '300',
      timebase: { num: 1, den: 30 },
      streams: [0],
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
  patch = false,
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
  if (patch) {
    const body = {
      schemaVersion: 1 as const,
      actionId: 'i6_patch',
      tier: 3 as const,
      actionKind: 'prompt_constraint_patch' as const,
      executionBoundary: 'm09_repair_brief_only' as const,
      mappedEditorOperationKind: null,
      requiresHumanApproval: true,
      requiresPostRepairReQC: true as const,
      targetDefects: ['black_segment'],
      faultRangeTicks: null,
    };
    const action = validateQCRepairActionRef({
      ...body,
      actionDigest: qcRepairActionRefDigest(body),
    });
    const complete = repository.completePass0Attempt.bind(repository);
    vi.spyOn(repository, 'completePass0Attempt').mockImplementation((input) =>
      complete({
        ...input,
        envelope: buildPass0QCFeedbackEnvelope(
          identity,
          input.report,
          [action],
          input.envelope.createdAt,
          input.envelope.evaluatedAsset,
        ),
      }),
    );
  }
  const service = new StudioQCEvaluationService({
    repository,
    probes: {
      probe: async (p: QCProbeRequest): Promise<QCProbeResult> => {
        const result = workflowProbeResult(p);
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
  const evaluated = await service.evaluatePass0({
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
      expectedWidth: 1080,
      expectedHeight: 1920,
      hasVideo: true,
      hasAudio: false,
      sourceProbe: f.h.store.workflowSourceProbe(identity),
    },
  });
  return { ...evaluated, identity, asset };
}

async function liveSetup(f: Fixture) {
  const { h, truth } = f;
  h.store.setProjectProviderLink(
    {
      projectId: h.project.projectId,
      providerId: 'google_flow',
      providerProjectId: '12345678-1234-4234-8234-123456789abc',
      providerProjectName: 'I6 offline',
      providerProjectUrl:
        'https://labs.google/fx/tools/flow/project/12345678-1234-4234-8234-123456789abc',
      expectedRevision: null,
    },
    'i6',
  );
  const profile = await h.app.kocProfilesCreate({
    projectId: h.project.projectId,
    profileName: 'I6',
    platform: 'TikTok',
    language: 'vi',
    aspectRatio: '9:16',
    speakingVoice: '',
    targetAudience: 'Adults',
    channelTopics: ['test'],
    tone: 'Clear',
    callToAction: '',
    brandRules: [],
    prohibitedClaims: [],
  });
  const prior = h.store.getKocScript(h.content.scriptId)!;
  const script = (await h.app.kocScriptsUpdate({
    scriptId: prior.id,
    expectedRevision: prior.revision,
    profileId: profile.id,
    title: prior.title,
    brief: prior.brief,
    burnSubtitles: false,
    scenes: prior.scenes,
    referenceIds: [],
  }))!;
  const presence = new RecordingPresenceChannel(),
    clock = new FakeClock(new Date(editorNow));
  const decisions = new HumanDecisionApplication(h.store, clock, presence),
    live = new LiveExecutionApplication(h.store, truth);
  const intent: GenerationIntent = {
    prompt: 'I6 offline intent',
    settings: {
      mediaType: 'video',
      model: 'Omni 1.2 Flash',
      aspectRatio: '9:16',
      resolution: '720p',
      duration: '8s',
      batchCount: 1,
    },
    references: [],
    outputDelivery: 'provider_original',
    authorizedCreditBudget: 40,
  };
  const approve = async () => {
    const report = await h.app.preflightRun(script.id);
    expect(report.verdict).toBe('ready');
    const request = await h.app.approvalsPrepare({
      scriptId: script.id,
      kind: 'live_google_flow',
      generationIntent: intent,
      summary: {
        scriptRevision: report.scriptRevision,
        profileRevision: report.profileRevision,
        sceneCount: script.scenes.length,
        referenceCount: 0,
        capabilityCount: report.requiredCapabilities.length,
        estimatedCredits: report.estimatedCredits,
        preflightVerdict: report.verdict,
        preflightReportId: report.id,
      },
    });
    const challenge = await decisions.presenceChallengeCreate({
      purpose: 'approval_decision',
      subjectId: request.id,
      subjectRevision: request.revision,
      decision: 'approve',
    });
    await decisions.approvalsDecide({
      requestId: request.id,
      expectedRevision: request.revision,
      decision: 'approve',
      note: '',
      presence: { proofId: challenge.proofId, code: presence.codeFor(challenge.proofId) },
    });
    return request;
  };
  const approval = await approve();
  const payload = {
    scriptId: script.id,
    approvalRequestId: approval.id,
    clientRequestId: 'creq_' + editorSha256(approval.id).slice(0, 32),
    intent,
    studioTarget: {
      kind: 'content_result' as const,
      projectId: h.project.projectId,
      contentId: h.content.id,
      sceneOrder: 1,
      shotId: f.shot.shotId,
    },
  };
  return { live, decisions, payload, script, profile, approve };
}
const liveCount = (f: Fixture) =>
  Number(
    f.h.db.prepare("SELECT count(*) AS n FROM jobs WHERE execution_class='live_google_flow'").get()!
      .n,
  );
function moveTimeline(f: Fixture) {
  const h = f.head(),
    doc = h.data.document as ReturnType<typeof coreDocument>;
  f.h.store.editorCommand(
    {
      schemaVersion: 1,
      commandId: 'i6_fit',
      actorKind: 'person',
      timelineId: h.id,
      expectedTimelineRevision: h.revision,
      expectedHistoryCursorId: h.data.history_cursor_id as string,
      operations: [
        {
          kind: 'setFit',
          clipId: doc.clips[0]!.id,
          fit: { mode: 'crop', crop: { x: 0, y: 0, width: 1, height: 1 }, background: '#000000' },
        },
      ],
    },
    'i6',
  );
}

describe('I6 committed enqueue authority (G1, B2)', () => {
  it('T1a/b: first enqueue creates once; replay survives script/profile loss, edits, references, provider policy and terminal jobs', async () => {
    const f = await fixture(),
      s = await liveSetup(f),
      { store } = f.h;
    const job = await s.live.liveJobsEnqueue(s.payload, { origin: 'studio' });
    expect(liveCount(f)).toBe(1);
    f.truth.networkProvidersEnabled = false;
    f.truth.billableActionsEnabled = false;
    const missing = vi.spyOn(store, 'getKocScript').mockReturnValue(null);
    expect(await s.live.liveJobsEnqueue(s.payload, { origin: 'studio' })).toEqual(job);
    expect(missing).not.toHaveBeenCalled();
    missing.mockRestore();
    const profile = vi.spyOn(store, 'getKocProfile').mockReturnValue(null);
    expect(await s.live.liveJobsEnqueue(s.payload, { origin: 'studio' })).toEqual(job);
    expect(profile).not.toHaveBeenCalled();
    profile.mockRestore();
    f.h.run('UPDATE koc_scripts SET revision=revision+1 WHERE id=?', s.script.id);
    const refs = vi.spyOn(store, 'getKocReference').mockReturnValue(null);
    for (const state of ['completed', 'failed', 'uncertain']) {
      f.h.run('UPDATE jobs SET state=? WHERE id=?', state, job.id);
      expect(await s.live.liveJobsEnqueue(s.payload, { origin: 'studio' })).toMatchObject({
        id: job.id,
        state,
      });
    }
    expect(refs).not.toHaveBeenCalled();
    expect(liveCount(f)).toBe(1);
  });
  it('T1a: a pre-commit transport failure replays one already-approved payload without another decision', async () => {
    const f = await fixture(),
      s = await liveSetup(f);
    const first = vi.spyOn(s.live, 'liveJobsEnqueue').mockRejectedValueOnce(new Error('offline'));
    await expect(s.live.liveJobsEnqueue(s.payload, { origin: 'studio' })).rejects.toThrow(
      'offline',
    );
    expect(liveCount(f)).toBe(0);
    expect(await s.live.liveJobsEnqueue(s.payload, { origin: 'studio' })).toHaveProperty('id');
    expect(first).toHaveBeenCalledTimes(2);
    expect(liveCount(f)).toBe(1);
    expect(
      f.h.db
        .prepare("SELECT count(*) AS n FROM approval_decisions WHERE to_state='approved'")
        .get()!.n,
    ).toBe(1);
  });
  it('G1/G4a: different intent, target, retry, script or approval returns only DIGEST_MISMATCH; non-Studio origin refused', async () => {
    const f = await fixture(),
      s = await liveSetup(f);
    await s.live.liveJobsEnqueue(s.payload, { origin: 'studio' });
    for (const changed of [
      { intent: { ...s.payload.intent, prompt: 'edited' } },
      { studioTarget: { ...s.payload.studioTarget, sceneOrder: 2 } },
      { retry: { ofJobId: 'job_other', snapshotDigest: 'a'.repeat(64) } },
      { scriptId: 'script_other' },
      { approvalRequestId: 'approval_other' },
    ])
      await expect(
        s.live.liveJobsEnqueue({ ...s.payload, ...changed }, { origin: 'studio' }),
      ).rejects.toMatchObject({ code: 'CLIENT_REQUEST_DIGEST_MISMATCH' });
    await expect(s.live.liveJobsEnqueue(s.payload, { origin: 'mcp' })).rejects.toMatchObject({
      code: 'LIVE_ORIGIN_FORBIDDEN',
    });
    expect(liveCount(f)).toBe(1);
  });
  it('G1 missing durable job/auth fails closed; missing optional helper keeps the original path', async () => {
    const f = await fixture(),
      s = await liveSetup(f);
    const job = await s.live.liveJobsEnqueue(s.payload, { origin: 'studio' });
    const auth = vi.spyOn(f.h.store, 'getLiveJobAuthorization').mockReturnValue(null);
    await expect(s.live.liveJobsEnqueue(s.payload, { origin: 'studio' })).rejects.toMatchObject({
      code: 'CLIENT_REQUEST_DIGEST_MISMATCH',
    });
    auth.mockRestore();
    const get = vi.spyOn(f.h.store, 'getJob').mockReturnValue(null);
    await expect(s.live.liveJobsEnqueue(s.payload, { origin: 'studio' })).rejects.toMatchObject({
      code: 'CLIENT_REQUEST_DIGEST_MISMATCH',
    });
    get.mockRestore();
    expect(f.h.store.getJob(job.id)).not.toBeNull();
    const second = await s.approve();
    const lookup = f.h.store.findCommittedClientRequest;
    Object.defineProperty(f.h.store, 'findCommittedClientRequest', {
      value: undefined,
      configurable: true,
    });
    expect(
      await s.live.liveJobsEnqueue(
        { ...s.payload, approvalRequestId: second.id, clientRequestId: 'creq_' + 'b'.repeat(32) },
        { origin: 'studio' },
      ),
    ).toHaveProperty('id');
    Object.defineProperty(f.h.store, 'findCommittedClientRequest', {
      value: lookup,
      configurable: true,
    });
    expect(liveCount(f)).toBe(2);
  });
  it('T1d-scale: a real retry child outside 50 newer jobs blocks predecessor across queued/uncertain/completed/failed states', async () => {
    const f = await fixture(),
      s = await liveSetup(f);
    const parent = await s.live.liveJobsEnqueue(s.payload, { origin: 'studio' });
    f.h.run("UPDATE jobs SET state='failed' WHERE id=?", parent.id);
    const plan = (await f.h.app.studioJobRetryPlan(parent.id))!;
    expect(plan.eligible).toBe(true);
    await s.live.liveAuthorizationRelease({ jobId: parent.id }, { origin: 'studio' });
    const approval = await s.approve();
    const child = await s.live.liveJobsEnqueue(
      {
        ...s.payload,
        approvalRequestId: approval.id,
        clientRequestId: 'creq_' + 'c'.repeat(32),
        retry: { ofJobId: parent.id, snapshotDigest: plan.snapshotDigest },
      },
      { origin: 'studio' },
    );
    for (let i = 0; i < 51; i++)
      f.h.run(
        "INSERT INTO jobs(id,project_id,workflow_id,state,input_hash,input_snapshot_json,cost_estimate_json,fake_scenario,created_at,updated_at) SELECT ?,project_id,workflow_id,'queued',input_hash,input_snapshot_json,cost_estimate_json,fake_scenario,'2026-11-06T00:00:00.000Z','2026-11-06T00:00:00.000Z' FROM jobs WHERE id=?",
        'newer_' + i,
        parent.id,
      );
    expect(f.h.store.listJobs()).toHaveLength(50);
    expect(f.h.store.listJobs().some((j) => j.id === child.id)).toBe(false);
    for (const state of ['queued', 'uncertain', 'completed', 'failed']) {
      f.h.run('UPDATE jobs SET state=? WHERE id=?', state, child.id);
      expect(await f.h.app.studioJobRetryPlan(parent.id)).toMatchObject({
        eligible: false,
        degrade: 'not_retryable',
      });
    }
    const helper = f.h.store.hasRetryChild;
    Object.defineProperty(f.h.store, 'hasRetryChild', { value: undefined, configurable: true });
    expect(await f.h.app.studioJobRetryPlan(parent.id)).not.toBeNull();
    Object.defineProperty(f.h.store, 'hasRetryChild', { value: helper, configurable: true });
  });
});

describe('I6 latest 043 evaluation -> Director brief', () => {
  it('T2a/c: technical trim produces deterministic 8s package without repair constraints; unavailable selected duration is refused; reads write nothing', async () => {
    const f = await fixture();
    await publish(f, 'qc_source', 299);
    const e = await evaluate(f);
    expect(e.brief?.route).toBe('new_generation_rule12');
    const before = f.h.snapshot();
    const view = await proposal(f);
    expect(view).toMatchObject({
      state: 'active',
      domainRoute: 'new_generation_rule12',
      route: 'REGENERATE_SAME_PROMPT',
      proposedProviderDuration: '8s',
      mappedDefects: [],
      repairPrompt: { state: 'ready', origin: 'deterministic' },
    });
    expect(JSON.stringify(view)).not.toContain(PROMPT_REPAIR_DEFECT_CONSTRAINTS.black_segment.text);
    expect(f.h.snapshot()).toEqual(before);
    for (const c of f.truth.providerCapabilities[0]!.capabilities)
      if (c.models.includes(target.model)) c.durations = ['4s'];
    expect(await proposal(f)).toMatchObject({
      state: 'active',
      proposedProviderDuration: null,
      repairPrompt: { state: 'refused', reasons: ['GENERATION_DURATION_UNAVAILABLE'] },
    });
  });
  it('T2b: real persisted prompt patch uses official M09C constraints, domain route and safe metadata (B1)', async () => {
    const f = await fixture();
    const character = await f.h.app.studioCharactersCreate({
      projectId: f.h.project.projectId,
      name: 'I6 private reference',
      invariantTraits: 'Synthetic',
      mimeType: 'image/png',
      bytesBase64: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).toString('base64'),
    });
    const ref = f.h.store.getKocReference(character.canonicalReferenceId)!;
    await f.h.app.kocReferencesUpdate({
      referenceId: ref.id,
      expectedRevision: ref.revision,
      profileId: ref.profileId,
      label: ref.label,
      kind: ref.kind,
      notes: 'PRIVATE_I6_REPAIR_NOTE',
      orchestratorVisibility: 'private',
    });
    await publish(f, 'qc_source', 299, 'black_segment', true);
    const row = f.h.db.prepare('SELECT envelope_json FROM studio_qc_feedback_envelopes').get()!;
    expect(String(row.envelope_json)).toContain('prompt_constraint_patch');
    await evaluate(f);
    const view = await proposal(f);
    expect(view).toMatchObject({
      state: 'active',
      domainRoute: 'm09c_prompt',
      route: 'REGENERATE_REVISED_PROMPT',
      mappedDefects: ['black_segment'],
      repairPrompt: { state: 'ready', origin: 'repair' },
    });
    if (view.repairPrompt.state !== 'ready') throw Error('missing repair');
    expect(JSON.stringify(view)).not.toContain('PRIVATE_I6_REPAIR_NOTE');
    expect(view.repairPrompt.renderedText).toContain(
      PROMPT_REPAIR_DEFECT_CONSTRAINTS.black_segment.text,
    );
    expect(view.repairPrompt.parentPackageDigest).toMatch(/^[a-f0-9]{64}$/u);
    expect(view.repairPrompt.repairDeltaDigest).toMatch(/^[a-f0-9]{64}$/u);
  });
  it('T2d/T3b: stale before reevaluation; reused brief belongs to origin A while latest C remains active; digest/origin corruption closes handoff', async () => {
    const f = await fixture();
    await publish(f, 'qc_source', 299);
    const first = await evaluate(f, 'A');
    moveTimeline(f);
    expect(await proposal(f)).toMatchObject({
      state: 'stale',
      repairPrompt: { state: 'not_applicable', reasons: ['REPAIR_BRIEF_STALE'] },
    });
    const latest = await evaluate(f, 'C');
    expect(latest.brief).toEqual(first.brief);
    const row = f.h.db.prepare('SELECT * FROM studio_director_repair_briefs').get()!;
    expect(row.evaluation_id).toBe(first.evaluationId);
    expect(await proposal(f)).toMatchObject({
      state: 'active',
      evaluationId: latest.evaluationId,
      briefId: row.id,
    });
    f.h.run('UPDATE studio_director_repair_briefs SET brief_digest=?', 'b'.repeat(64));
    expect(await proposal(f)).toMatchObject({
      state: 'corrupt',
      repairPrompt: { state: 'not_applicable', reasons: ['REPAIR_BRIEF_CORRUPT'] },
    });
  });
  it('T3a: latest clean-take evaluation resolves historical brief while preserving 1/2 quota', async () => {
    const f = await fixture();
    await publish(f, 'qc_source', 299);
    await evaluate(f, 'first');
    expect(await proposal(f)).toMatchObject({
      state: 'active',
      directorBriefQuota: { used: 1, limit: 2 },
    });
    secondTake(f);
    await publish(f, 'si_source2', 0);
    const last = await evaluate(f, 'clean');
    expect(last.decision.chosen).not.toBeNull();
    expect(await proposal(f)).toMatchObject({
      state: 'resolved',
      evaluationId: last.evaluationId,
      briefId: null,
      directorBriefQuota: { used: 1, limit: 2 },
      repairPrompt: {
        state: 'not_applicable',
        reasons: ['FOOTAGE_SATISFIED_BY_LATEST_EVALUATION'],
      },
    });
  });
  it('T4: 2/2 quota stops Director briefs while manual draft/approval/enqueue remains available', async () => {
    const f = await fixture();
    await publish(f, 'qc_source', 299);
    await evaluate(f, 'one');
    await publish(f, 'qc_source', 298, 'freeze_segment');
    await evaluate(f, 'two');
    await publish(f, 'qc_source', 297);
    const e = await evaluate(f, 'three');
    expect(e.brief?.stopReason).toBe('ATTEMPTS_EXHAUSTED');
    expect(await proposal(f)).toMatchObject({
      state: 'exhausted',
      stopReason: 'ATTEMPTS_EXHAUSTED',
      directorBriefQuota: { used: 2, limit: 2 },
    });
    await f.h.app.studioGenerationDraftSave({
      contentId: f.h.content.id,
      sceneOrder: 1,
      targetKind: 'content_result',
      shotId: f.shot.shotId,
      expectedRevision: 0,
      configuration: {
        providerId: 'google_flow',
        model: target.model,
        aspect: '9:16',
        resolution: '720p',
        duration: '8s',
        batchCount: 1,
        budget: 40,
        promptOverride: 'Person chooses',
        pickedReferenceKeys: [],
        detachedKeys: [],
      },
    });
    const s = await liveSetup(f);
    expect(await s.live.liveJobsEnqueue(s.payload, { origin: 'studio' })).toHaveProperty('id');
    expect(liveCount(f)).toBe(1);
  });
  it('keeps 044 registered to Omni under the active 049 head and frozen MCP v1', async () => {
    const f = await fixture();
    // WS-B1-GEN E2 advanced the head to 045; 044 keeps its exact name and MCP stays 11/v1.
    expect(f.h.db.prepare('SELECT max(version) AS v FROM schema_migrations').get()!.v).toBe(49);
    expect(
      f.h.db.prepare('SELECT name FROM schema_migrations WHERE version = 45').get()!.name,
    ).toBe('045_generation_preparations');
    expect(
      f.h.db.prepare('SELECT name FROM schema_migrations WHERE version = 44').get()!.name,
    ).toBe('044_generation_video_mode');
    expect(MCP_TOOL_SPECS).toHaveLength(11);
    const reopened = new SqliteStore(f.h.dbFile);
    reopened.close();
  });
});
