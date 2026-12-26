import {
  importDirectorQcShot,
  p8Probe,
  p8Document,
  recutP8,
  type QcShotVariant,
} from '../helpers/director-qc-shot';
import { StudioSegmentIntelligenceService } from '../../packages/application/src/studio-segment-intelligence-service';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  TechnicalQcRequestService,
  type TechnicalQcDataPort,
} from '../../packages/application/src/technical-qc-request-service';
import { WorkflowRunService } from '../../packages/application/src/workflow-runtime-service';
import { editorSha256 } from '../../packages/domain/src/editor-canonical';
import { computeShotSpecDigest } from '../../packages/domain/src/director-sidecar';
import { workflowManifestDigest } from '../../packages/domain/src/workflow-manifest';
import { validateWorkflowRunStart } from '../../packages/domain/src/workflow-runtime';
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
import type { QCProbeRequest } from '../../packages/contracts/src/cinematic-qc';
import type {
  TimelineDocumentV1,
  EditProposalV1,
} from '../../packages/contracts/src/studio-editor';
import { EchooApplication } from '../../packages/application/src/index';
import { temporaryStudio, rawLoopbackRequest } from '../helpers/studio';
import {
  loopbackOperations,
  mutationOperations,
} from '../../packages/loopback-transport/src/contracts/index';
import { MCP_TOOL_SPECS } from '../../packages/mcp-contracts/src/index';
import { migrationOwnershipViolations } from '../helpers/migration-ownership';
import { addMigration049Candidate, copyMigration048Prefix } from '../helpers/migration-049';

const cleanup: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
  vi.restoreAllMocks();
});
async function fixture(
  seconds = 8,
  takeSeconds = 10,
  defect = true,
  variant: QcShotVariant = 'non_primary',
  realShape = false,
  migrateTo049 = false,
) {
  const options = migrateTo049 ? create048MigrationOptions() : undefined;
  const initial = await commandFixture(options);
  cleanup.push(() => initial.close());
  if (options) {
    expect(initial.store.migrationVersions().at(-1)).toBe(48);
    addMigration049Candidate(options.migrationsDirectory);
    initial.reopen(options);
    expect(initial.store.migrationVersions().at(-1)).toBe(49);
  }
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
    if (realShape) {
      r.cropBox = { x: 0, y: 0, width: 360, height: 640 };
      r.ebur128 = { integratedLufs: -16, loudnessRangeLu: 2, truePeakDbtp: -3, samplePeakDb: -4 };
    }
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

function create048MigrationOptions() {
  const root = mkdtempSync(path.join(tmpdir(), 'echoo-qc-049-'));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const migrationsDirectory = path.join(root, 'migrations');
  copyMigration048Prefix(migrationsDirectory);
  return { migrationsDirectory };
}
describe('P8 revision-2 real-shape QC', () => {
  it('starts revision-2 exact 8s/24fps primary linked AV; analysis publishes and clean linked conform names the no-edge result', async () => {
    const f = await fixture(8, 8, false, 'primary_single', true);
    const readd = recutP8(f.h);
    const stale = f.h.snapshot();
    await expect(f.service.start(f.input)).rejects.toMatchObject({
      code: 'TECHNICAL_QC_BINDING_UNAVAILABLE',
      detail: 'segment_revision',
    });
    expect(f.h.snapshot()).toEqual(stale);
    readd();
    expect(f.head().revision).toBe(6);
    const request = await f.service.build(f.input);
    expect(request.executionInput.items[0]!.sourceBindings[0]!.segmentRevision).toBe(2);
    const run = await f.service.start(f.input);
    await f.execute();
    const view = f.service.read({
      contentId: f.input.contentId,
      assemblyId: f.input.assemblyId,
      segmentId: f.input.segmentId,
      runId: run.runId,
    });
    expect(view.run?.state).toBe('needs_review');
    expect(view.run?.steps).toContainEqual(
      expect.objectContaining({
        state: 'needs_review',
        reason: 'QC_NO_EDGE_DEFECT',
      }),
    );
    expect(view.results).toContainEqual(
      expect.objectContaining({
        result: expect.objectContaining({ state: 'published', outcome: 'TECHNICAL_PASS' }),
      }),
    );
    expect(view.conformState).toBe('CONFORM_NOT_AVAILABLE');
  });
});
describe('P7 owner shot resolution', () => {
  it('keeps a genuine v1 scene implicit and preserves its refusal state through both application routes without writing', async () => {
    const h = await commandFixture();
    cleanup.push(() => h.close());
    const assetId = seedEditorTake(h, 'p7_v1');
    const probe = editorFixtureProbe();
    h.store.editorCreate(
      {
        ...h.base,
        kind: 'generatedSource',
        id: 'p7_v1_source',
        commandId: 'p7_v1_source',
        workspaceId: 'workspace',
        ownerId: 'owner',
        assetId,
        sha256: editorFixtureDigest,
        probe,
      },
      'p7',
    );
    h.store.editorCreate(
      {
        ...h.base,
        kind: 'segment',
        id: 'p7_v1_segment',
        commandId: 'p7_v1_segment',
        ownerId: 'owner',
        sourceId: 'p7_v1_source',
        sha256: editorFixtureDigest,
        probeProfileDigest: probe.profileDigest,
        inPTS: '0',
        outPTS: '240',
        timebase: { num: 1, den: 30 },
        streams: [0],
      },
      'p7',
    );
    const document = coreDocument(1);
    document.clips[0]!.segmentId = 'p7_v1_segment';
    document.clips[0]!.sourceOutPTS = '240';
    document.clips[0]!.durationFrames = '240';
    h.command(setupOperations(document));
    h.app.configureTechnicalQc({ start: vi.fn(), get: vi.fn() });
    const input = {
      contentId: h.content.id,
      assemblyId: 'assembly',
      segmentId: 'p7_v1_segment',
      clientRequestId: 'p7_v1',
    };
    expect(h.store.listStudioShots(h.content.id, 1)).toEqual([]);
    const before = h.snapshot();
    for (const invoke of [
      h.app.studioTechnicalQcStart.bind(h.app),
      h.app.studioSegmentIntelligenceEvaluate.bind(h.app),
    ])
      await expect(invoke(input)).rejects.toMatchObject({
        code: 'TECHNICAL_QC_INTENT_UNAVAILABLE',
        message: 'TECHNICAL_QC_INTENT_UNAVAILABLE: implicit',
      });
    expect(h.snapshot()).toEqual(before);
  });
  it.each(['primary_two', 'non_primary'] as const)(
    'uses the shared rule for %s editor-only history',
    async (variant) => {
      const initial = await commandFixture();
      cleanup.push(() => initial.close());
      const content = await initial.app.studioWorkspaceContentsCreate({
        projectId: initial.project.projectId,
        contentDate: '2026-11-06',
        title: 'P7 history',
        format: { kind: 'video', aspect: '9:16', duration: '8s', resolution: '720p' },
      });
      const h = { ...initial, content },
        shot = await importDirectorQcShot(h, 8, variant);
      expect(h.store.studioShotHasHistory(shot.shotId)).toBe(false);
      h.store.editorCreate(
        {
          ...h.base,
          kind: 'owner',
          id: 'p7_history_owner',
          commandId: 'p7_history_owner',
          workspaceId: 'workspace',
          contentId: content.id,
          scope: 'shot',
          sceneOrder: 1,
          shotId: shot.shotId,
        },
        'p7',
      );
      const before = h.snapshot();
      expect(h.store.studioShotHasHistory(shot.shotId)).toBe(true);
      expect(h.snapshot()).toEqual(before);
    },
  );
  it.each(['primary_two', 'primary_single', 'non_primary'] as const)(
    'starts QC for %s with its exact Director spec',
    async (variant) => {
      const f = await fixture(8, 10, true, variant);
      const source = await f.data.directorSourceRead(f.input.contentId);
      const spec = source.batches.flatMap((b) => b.specs).find((s) => s.shotId === f.shot.shotId)!;
      const request = await f.service.build(f.input);
      expect(request.executionInput.items[0]!.intent).toMatchObject({
        shotSpecId: spec.shotSpecId,
        scope: { shotId: f.shot.shotId },
      });
      const owner = f.h.store.editorRead({ kind: 'owner', id: 'qc_owner' })!.data.binding as Record<
        string,
        unknown
      >;
      expect(owner.stored_shot_id).toBe(f.shot.isPrimary ? null : f.shot.shotId);
      expect((await f.service.start(f.input)).runId).toBeTruthy();
    },
  );
  it('refuses a legacy_primary binding whose explicit primary row is missing without writing', async () => {
    const f = await fixture(8, 10, true, 'primary_two');
    const before = f.h.snapshot();
    const service = new TechnicalQcRequestService(
      { ...f.data, getShot: (id) => (id === f.shot.shotId ? null : f.data.getShot(id)) },
      f.runtime,
    );
    await expect(service.start(f.input)).rejects.toMatchObject({
      code: 'TECHNICAL_QC_BINDING_UNAVAILABLE',
      detail: 'studioShotId',
    });
    expect(f.h.snapshot()).toEqual(before);
  });
});
describe('pilot linked AV binding', () => {
  it.each(['primary_two', 'primary_single', 'non_primary'] as const)(
    'binds the video in a consistent linked AV pair for %s, also for I5, and refuses a broken group',
    async (variant) => {
      const f = await fixture(8, 10, true, variant);
      const data = {
        ...f.data,
        editorRead: (input: Parameters<TechnicalQcDataPort['editorRead']>[0]) => {
          const r = structuredClone(f.data.editorRead(input));
          if (input.kind === 'timeline' && r) {
            const d = r.data.document as TimelineDocumentV1;
            d.tracks.push({ ...d.tracks[0]!, id: 'native_audio', kind: 'audio' });
            d.clips[0]!.linkedGroupId = 'av';
            d.clips.push({ ...d.clips[0]!, id: 'native_audio_clip', trackId: 'native_audio' });
            d.linkedGroups = [{ id: 'av', clipIds: ['clip_0', 'native_audio_clip'] }];
            (r.data.snapshot as Record<string, unknown>).document_digest = editorSha256(d);
          }
          return r;
        },
      };
      const request = await new TechnicalQcRequestService(data, f.runtime).build(f.input);
      expect(request.executionInput.items[0]?.clipId).toBe('clip_0');
      const evaluate = vi.fn(() => {
        throw Error('reached I5 persistence');
      });
      await expect(
        new StudioSegmentIntelligenceService(data, {
          evaluateSegmentIntelligence: evaluate,
          readSegmentIntelligence: () => null,
        }).evaluate(f.input),
      ).rejects.toThrow('reached I5 persistence');
      expect(evaluate).toHaveBeenCalledOnce();
      await expect(
        new TechnicalQcRequestService(
          {
            ...data,
            editorRead: (input) => {
              const r = data.editorRead(input);
              if (input.kind === 'timeline' && r) {
                const d = r.data.document as TimelineDocumentV1;
                d.clips[1]!.linkedGroupId = null;
                (r.data.snapshot as Record<string, unknown>).document_digest = editorSha256(d);
              }
              return r;
            },
          },
          f.runtime,
        ).build(f.input),
      ).rejects.toMatchObject({
        code: 'TECHNICAL_QC_BINDING_UNAVAILABLE',
        detail: 'clip_linked_group',
      });
    },
  );
});
/** A2: VS-01A-equivalent runtime fixture, separate from production builder duration admission. */
async function proposalFixture() {
  const f = await fixture(),
    request = await f.service.build(f.input),
    head = f.head();
  f.h.store.editorCommand(
    {
      schemaVersion: 1,
      commandId: 'qc_full_clip',
      actorKind: 'fixture',
      timelineId: head.id,
      expectedTimelineRevision: head.revision,
      expectedHistoryCursorId: head.data.history_cursor_id as string | null,
      operations: [
        {
          kind: 'trim',
          clipId: 'clip_0',
          edge: 'out',
          sourceInPTS: '0',
          sourceOutPTS: '300',
          rippleTrackIds: [],
        },
      ],
    },
    'qc',
  );
  const current = f.head(),
    document = current.data.document as TimelineDocumentV1,
    item = request.executionInput.items[0]!;
  item.target = {
    ...item.target!,
    timelineRevision: current.revision,
    documentDigest: editorSha256(document),
    document,
  };
  request.manifest.inputSnapshot.assemblies[0] = {
    ...request.manifest.inputSnapshot.assemblies[0]!,
    timelineRevision: current.revision,
    documentDigest: editorSha256(document),
  };
  request.manifest.manifestDigest = workflowManifestDigest(request.manifest);
  expect(item.requiredDuration!.frames).toBe('240');
  expect(document.clips[0]!.durationFrames).toBe('300');
  expect(validateWorkflowRunStart(request)).toEqual(request);
  await expect(f.service.build(f.input)).rejects.toMatchObject({
    code: 'TECHNICAL_QC_DURATION_MISMATCH',
  });
  return { ...f, request };
}
const review = (f: Fixture) => {
  const list = f.h.store.editorRead({ kind: 'proposals', id: 'qc_timeline' })!.data
    .proposals as Array<{ proposalId: string }>;
  return f.h.store.editorRead({ kind: 'proposal', id: list[0]!.proposalId })!.data
    .document as EditProposalV1;
};
const apply = (p: EditProposalV1) => ({
  schemaVersion: 1,
  commandId: 'qc_apply',
  actorKind: 'person',
  kind: 'applyProposal',
  proposalId: p.proposalId,
  proposalDigest: p.proposalDigest,
  expectedReviewRevision: 1,
  expectedTimelineRevision: p.targetTimelineRevision,
  applyPolicy: {
    id: 'person_review',
    version: 1,
    digest: editorFixtureDigest,
    mode: 'review_each',
  },
});

describe('M09 I4 technical QC and review', () => {
  it('adds exactly two operations and guards technical start with Origin and CSRF before dispatch', async () => {
    expect(loopbackOperations.filter((op) => op.startsWith('studioTechnicalQc'))).toEqual([
      'studioTechnicalQcStart',
      'studioTechnicalQcRead',
    ]);
    expect(mutationOperations.has('studioTechnicalQcStart')).toBe(true);
    expect(mutationOperations.has('studioTechnicalQcRead')).toBe(false);
    const start = vi.spyOn(EchooApplication.prototype, 'studioTechnicalQcStart').mockResolvedValue({
      runId: 'local',
      state: 'queued',
      revision: 1,
      cancelRequested: false,
      items: [],
      steps: [],
      outputs: [],
    });
    const read = vi
      .spyOn(EchooApplication.prototype, 'studioTechnicalQcRead')
      .mockResolvedValue({ contractVersion: 1, run: null, results: [], conformState: null });
    const holder = await temporaryStudio();
    cleanup.push(holder.cleanup);
    const session = await rawLoopbackRequest(holder.server, { path: '/__echoo/ui/session' });
    const cookie = session.headers['set-cookie']?.[0]?.split(';', 1)[0];
    const csrf = (JSON.parse(session.body) as { csrfToken: string }).csrfToken;
    const origin = 'http://127.0.0.1:' + String(holder.server.port);
    const body = JSON.stringify({
      contractVersion: 1,
      requestId: 'qc_http',
      input: {
        contentId: 'content',
        assemblyId: 'assembly',
        segmentId: 'segment',
        clientRequestId: 'request',
      },
    });
    for (const [headers, code] of [
      [{ Cookie: cookie ?? '', 'X-Echoo-CSRF': csrf }, 'ORIGIN_REJECTED'],
      [{ Cookie: cookie ?? '', Origin: origin }, 'CSRF_REJECTED'],
      [
        { Cookie: cookie ?? '', Origin: 'http://invalid.test', 'X-Echoo-CSRF': csrf },
        'ORIGIN_REJECTED',
      ],
    ] as const) {
      const r = await rawLoopbackRequest(holder.server, {
        path: '/__echoo/api/v1/studioTechnicalQcStart',
        method: 'POST',
        headers,
        body,
      });
      expect(r.status).toBe(403);
      expect(JSON.parse(r.body)).toMatchObject({ error: { code } });
    }
    expect(start).not.toHaveBeenCalled();
    const accepted = await rawLoopbackRequest(holder.server, {
      path: '/__echoo/api/v1/studioTechnicalQcStart',
      method: 'POST',
      headers: { Cookie: cookie ?? '', Origin: origin, 'X-Echoo-CSRF': csrf },
      body,
    });
    expect(accepted.status).toBe(200);
    expect(start).toHaveBeenCalledTimes(1);
    const result = await rawLoopbackRequest(holder.server, {
      path: '/__echoo/api/v1/studioTechnicalQcRead',
      method: 'POST',
      headers: { Cookie: cookie ?? '' },
      body: JSON.stringify({
        contractVersion: 1,
        requestId: 'qc_read_http',
        input: { contentId: 'content', assemblyId: 'assembly', segmentId: 'segment' },
      }),
    });
    expect(result.status).toBe(200);
    expect(read).toHaveBeenCalledTimes(1);
  });
  it('builds accepted durable pins, replays the same client request, publishes and explicitly applies with one existing undo entry', async () => {
    const f = await proposalFixture(),
      request = f.request;
    expect(validateWorkflowRunStart(request)).toEqual(request);
    expect(request.executionInput.items[0]!.sourceBindings).toEqual([
      f.h.store.editorProposalSourceBinding('qc_segment', 1),
    ]);
    const before = f.head(),
      history = f.h.db.prepare('SELECT count(*) n FROM studio_edit_history').get()!.n;
    const run = await f.runtime.start(request);
    expect(await f.runtime.start(request)).toEqual(run);
    await f.execute();
    expect(f.runtime.get(run.runId).state, JSON.stringify(f.runtime.get(run.runId))).toBe(
      'completed',
    );
    expect(f.head()).toEqual(before);
    expect(f.probes).toHaveBeenCalledTimes(1);
    const p = review(f);
    expect(
      f.h.store.editorRead({ kind: 'proposals', id: 'qc_timeline' })!.data.proposals,
    ).toContainEqual(
      expect.objectContaining({
        proposalId: p.proposalId,
        proposalDigest: p.proposalDigest,
        state: 'pending',
        reviewRevision: 1,
      }),
    );
    const r = await f.h.app.studioEditorRootCommand(apply(p));
    expect(f.head().revision).toBe(before.revision + 1);
    expect(f.h.store.editorRead({ kind: 'assembly', id: 'qc_assembly' })!.revision).toBe(1);
    expect(f.h.db.prepare('SELECT count(*) n FROM studio_edit_history').get()!.n).toBe(
      Number(history) + 1,
    );
    expect((f.head().data.document as TimelineDocumentV1).clips[0]!.sourceInPTS).toBe('15');
    await f.h.app.studioEditorCommand({
      schemaVersion: 1,
      commandId: 'qc_undo',
      actorKind: 'person',
      timelineId: 'qc_timeline',
      expectedTimelineRevision: r.revision,
      expectedHistoryCursorId: r.historyCursorId,
      operations: [{ kind: 'undo' }],
    });
    expect(f.head().data.document).toEqual(before.data.document);
  });
  it('rejects via the existing root command without changing timeline, revisions or history', async () => {
    const f = await proposalFixture();
    await f.runtime.start(f.request);
    await f.execute();
    const p = review(f),
      before = f.head();
    const history = f.h.snapshot().studio_edit_history;
    await f.h.app.studioEditorRootCommand({
      schemaVersion: 1,
      commandId: 'qc_reject',
      actorKind: 'person',
      kind: 'rejectProposal',
      proposalId: p.proposalId,
      proposalDigest: p.proposalDigest,
      expectedReviewRevision: 1,
    });
    expect(f.head()).toEqual(before);
    expect(f.h.snapshot().studio_edit_history).toEqual(history);
    expect(
      f.h.store.editorRead({ kind: 'proposals', id: 'qc_timeline' })!.data.proposals,
    ).toContainEqual(expect.objectContaining({ state: 'rejected', reviewRevision: 2 }));
  });
  it('refuses Apply with the existing stale error after a timeline move', async () => {
    const f = await proposalFixture();
    await f.runtime.start(f.request);
    await f.execute();
    const p = review(f);
    const head = f.head();
    await f.h.app.studioEditorCommand({
      schemaVersion: 1,
      commandId: 'move',
      actorKind: 'person',
      timelineId: head.id,
      expectedTimelineRevision: head.revision,
      expectedHistoryCursorId: head.data.history_cursor_id,
      operations: [
        {
          kind: 'move',
          moves: [{ clipId: 'clip_0', trackId: 'track_0', startFrame: '10' }],
          linkedClipIds: ['clip_0'],
          rippleTrackIds: [],
          rippleFromFrame: '0',
          rippleDeltaFrames: '0',
        },
      ],
    });
    const before = f.h.snapshot();
    await expect(f.h.app.studioEditorRootCommand(apply(p))).rejects.toMatchObject({
      code: 'EDITOR_PROPOSAL_STALE',
    });
    expect(f.h.snapshot()).toEqual(before);
  });
  it.each([
    { schema: 'default schema', migrateTo049: false },
    { schema: '048 → 049', migrateTo049: true },
  ])('starts through the production builder and publishes exact-clip INSUFFICIENT_FOOTAGE (A2, $schema)', async ({ migrateTo049 }) => {
    const f = await fixture(8, 10, true, 'non_primary', false, migrateTo049),
      before = f.head();
    const run = await f.h.app.studioTechnicalQcStart(f.input);
    expect(await f.h.app.studioTechnicalQcStart(f.input)).toEqual(run);
    await f.execute();
    const view = await f.h.app.studioTechnicalQcRead({
      contentId: f.input.contentId,
      assemblyId: f.input.assemblyId,
      segmentId: f.input.segmentId,
      runId: run.runId,
    });
    expect(view.run!.state).toBe('completed_with_issues');
    expect(view.run!.outputs).toContainEqual(
      expect.objectContaining({
        kind: 'outcome',
        outcome: 'insufficient',
        reason: 'INSUFFICIENT_FOOTAGE',
      }),
    );
    expect(view.run!.outputs.some((o) => o.kind === 'editor_proposal')).toBe(false);
    expect(view.conformState).toBe('CONFORM_NOT_AVAILABLE');
    expect(f.head()).toEqual(before);
  });
  it('reads published and corrupt reports by run and reload source without any table change (A1)', async () => {
    const f = await fixture(),
      run = await f.service.start(f.input);
    await f.execute();
    const before = f.h.snapshot();
    const byRun = f.h.store.readTechnicalQcResults({ runId: run.runId }),
      bySegment = f.h.store.readTechnicalQcResults({
        ownerId: 'qc_owner',
        sourceId: 'qc_source',
        limit: 99,
      });
    expect(bySegment).toEqual(byRun);
    expect(byRun[0]!.result).toMatchObject({
      state: 'published',
      outcome: 'TECHNICAL_FAIL',
      coverage: { coverageComplete: true },
      findings: [expect.objectContaining({ kind: 'black_segment', inPTS: '0', outPTS: '15' })],
    });
    expect(
      f.service.read({
        contentId: f.input.contentId,
        assemblyId: f.input.assemblyId,
        segmentId: f.input.segmentId,
      }),
    ).toBeDefined();
    expect(f.h.snapshot()).toEqual(before);
    f.h.db.exec('DROP TRIGGER studio_qc_reports_no_update');
    f.h.run("UPDATE studio_qc_pass0_reports SET report_json='{}'");
    const tampered = f.h.snapshot();
    expect(f.h.store.readTechnicalQcResults({ runId: run.runId })[0]!.result).toMatchObject({
      state: 'report_corrupt',
    });
    expect(
      f.h.store.readTechnicalQcResults({ ownerId: 'qc_owner', sourceId: 'qc_source' })[0]!.result,
    ).toMatchObject({ state: 'report_corrupt' });
    expect(f.h.snapshot()).toEqual(tampered);
  });
  it('preserves KI-280 seven-second intent on an eight-second clean take and records actual no-proposal outcome', async () => {
    const f = await fixture(7, 8, false),
      r = await f.service.build(f.input);
    expect(r.executionInput.items[0]!.intent.targetDurationTicks).toBe('7000000');
    expect(r.executionInput.items[0]!.requiredDuration!.frames).toBe('210');
    const run = await f.service.start(f.input);
    await f.execute();
    const view = f.service.read({
      contentId: f.input.contentId,
      assemblyId: f.input.assemblyId,
      segmentId: f.input.segmentId,
      runId: run.runId,
    });
    expect(view.results[0]!.result).toMatchObject({
      state: 'published',
      outcome: 'TECHNICAL_PASS',
    });
    expect(view.run!.outputs.some((o) => o.kind === 'editor_proposal')).toBe(false);
    expect(view.run!.outputs).toContainEqual(expect.objectContaining({ kind: 'outcome' }));
    expect(view.conformState).toBe('CONFORM_NOT_AVAILABLE');
    expect(f.head().revision).toBe(2);
  });
  it.each(['edited', 'moved', 'archived', 'implicit'] as const)(
    'refuses %s intent without writes',
    async (state) => {
      const f = await fixture(),
        source = await f.data.directorSourceRead(f.input.contentId);
      source.batches[0]!.specs.find((s) => s.shotId === f.shot.shotId)!.shotState = state;
      const before = f.h.snapshot(),
        service = new TechnicalQcRequestService(
          { ...f.data, directorSourceRead: async () => source },
          f.runtime,
        );
      await expect(service.start(f.input)).rejects.toMatchObject({
        code: 'TECHNICAL_QC_INTENT_UNAVAILABLE',
        detail: state,
      });
      expect(f.h.snapshot()).toEqual(before);
    },
  );
  it.each(['source_absent', 'source_corrupt', 'binding_inconsistent', 'unbound'] as const)(
    'refuses %s source or manual shot without writes',
    async (state) => {
      const f = await fixture(),
        source = await f.data.directorSourceRead(f.input.contentId);
      if (state === 'unbound') {
        source.batches = [];
        source.unboundShotIds = [f.shot.shotId];
      } else {
        source.state = state;
        source.batches[0]!.state = state;
      }
      const before = f.h.snapshot();
      await expect(
        new TechnicalQcRequestService(
          { ...f.data, directorSourceRead: async () => source },
          f.runtime,
        ).start(f.input),
      ).rejects.toMatchObject({ code: 'TECHNICAL_QC_INTENT_UNAVAILABLE', detail: state });
      expect(f.h.snapshot()).toEqual(before);
    },
  );
  it.each(['assembly', 'owner', 'timeline', 'segment', 'source'] as const)(
    'names a missing %s link and writes nothing',
    async (kind) => {
      const f = await fixture(),
        before = f.h.snapshot();
      const service = new TechnicalQcRequestService(
        { ...f.data, editorRead: (i) => (i.kind === kind ? null : f.data.editorRead(i)) },
        f.runtime,
      );
      await expect(service.start(f.input)).rejects.toMatchObject({
        code: 'TECHNICAL_QC_BINDING_UNAVAILABLE',
        detail: kind,
      });
      expect(f.h.snapshot()).toEqual(before);
    },
  );
  it.each([
    'timeline_digest',
    'timeline_source_pin',
    'segment_revision',
    'segment_timebase',
    'take_asset_digest',
    'clip_ambiguous',
  ] as const)('refuses an unpinned %s with a named link', async (link) => {
    const f = await fixture(),
      before = f.h.snapshot();
    const service = new TechnicalQcRequestService(
      {
        ...f.data,
        editorRead: (i) => {
          const r = structuredClone(f.data.editorRead(i));
          if (!r) return r;
          if (i.kind === 'timeline') {
            if (link === 'timeline_digest')
              (r.data.snapshot as Record<string, unknown>).document_digest = 'f'.repeat(64);
            if (link === 'timeline_source_pin') r.data.sourcePins = [];
            if (link === 'clip_ambiguous') {
              const d = r.data.document as TimelineDocumentV1;
              d.clips.push({ ...d.clips[0]!, id: 'ambiguous' });
              const digest = editorSha256(d);
              (r.data.snapshot as Record<string, unknown>).document_digest = digest;
            }
          }
          if (i.kind === 'segment' && link === 'segment_revision') r.revision++;
          if (i.kind === 'segment' && link === 'segment_timebase')
            (r.data.snapshot as Record<string, unknown>).timebase_num = null;
          if (i.kind === 'source' && link === 'take_asset_digest')
            (r.data.binding as Record<string, unknown>).size_bytes = 1;
          return r;
        },
      },
      f.runtime,
    );
    await expect(service.start(f.input)).rejects.toMatchObject({
      code: 'TECHNICAL_QC_BINDING_UNAVAILABLE',
      detail: link,
    });
    expect(f.h.snapshot()).toEqual(before);
  });
  it('refuses exact slot/intent disagreement without adjusting either or writing', async () => {
    const f = await fixture(),
      data = {
        ...f.data,
        getShot: (id: string) => {
          const shot = f.data.getShot(id);
          return shot ? { ...shot, durationSeconds: 7 } : null;
        },
      };
    const source = await f.data.directorSourceRead(f.input.contentId);
    const spec = source.batches[0]!.sidecar!.scenes[0]!.shots[1]!;
    spec.durationSeconds = 7;
    spec.shotSpecDigest = computeShotSpecDigest(spec);
    const before = f.h.snapshot();
    await expect(
      new TechnicalQcRequestService(
        { ...data, directorSourceRead: async () => source },
        f.runtime,
      ).start(f.input),
    ).rejects.toMatchObject({ code: 'TECHNICAL_QC_DURATION_MISMATCH' });
    expect(f.h.snapshot()).toEqual(before);
  });
  it('keeps local-only source and A1 reader boundaries with negative controls and no migration or MCP change', () => {
    const noWrite = (s: string) => /\b(?:INSERT|UPDATE|DELETE|invalidate)\b/iu.test(s);
    expect(noWrite(readFileSync('packages/persistence/src/qc-result-read.ts', 'utf8'))).toBe(false);
    expect(noWrite('UPDATE cache SET state=1')).toBe(true);
    const forbidden = (s: string) =>
      /\b(?:fetch|approvalsPrepare|approvalsDecide|liveJobsEnqueue|fakeJobsEnqueue|connect|BrowserSession)\b/u.test(
        s,
      );
    expect(
      forbidden(readFileSync('packages/application/src/technical-qc-request-service.ts', 'utf8')),
    ).toBe(false);
    expect(forbidden('liveJobsEnqueue()')).toBe(true);
    expect(MCP_TOOL_SPECS).toHaveLength(11);
    const migrations = readdirSync('packages/persistence/migrations').filter((s) =>
      s.endsWith('.sql'),
    );
    expect(migrationOwnershipViolations(migrations, ['M09-I4'])).toEqual([]);
  });
});
