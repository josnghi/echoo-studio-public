import { DatabaseSync } from 'node:sqlite';
import { TechnicalQcRequestService } from '../../packages/application/src/technical-qc-request-service';
import { editorSha256 } from '../../packages/domain/src/editor-canonical';
import { workflowManifestDigest } from '../../packages/domain/src/workflow-manifest';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRuntime } from '../../apps/control-plane/src/runtime';
import {
  commandFixture,
  coreDocument,
  seedEditorTake,
  setupOperations,
} from '../helpers/editor-commands';
import { importDirectorQcShot } from '../helpers/director-qc-shot';
import type {
  EditProposalV1,
  TimelineDocumentV1,
  EditorOperation,
  EditorProbe,
} from '../../packages/contracts/src/studio-editor';

const directory = process.env.ECHOO_FFMPEG_DIR ?? process.env.ECHOO_FFMPEG_BIN;
const cleanup: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const close of cleanup.splice(0).reverse()) await close();
});

// Seed only durable ownership in an isolated database; no fake workflow/probe is composed.
async function fixture(diverged = false) {
  const initial = await commandFixture();
  cleanup.push(() => initial.close());
  const content = await initial.app.studioWorkspaceContentsCreate({
    projectId: initial.project.projectId,
    contentDate: '2026-11-06',
    title: 'Real QC composition',
    format: { kind: 'video', aspect: '9:16', duration: '3s', resolution: '720p' },
  });
  const h = { ...initial, content };
  const shot = await importDirectorQcShot(h, 3, 'primary_single');
  const assetId = seedEditorTake(h, 'tooling', shot.shotId);
  const secondAsset = seedEditorTake(h, 'p9_second', shot.shotId);
  const assetRoot = path.join(h.dir, 'managed');
  mkdirSync(assetRoot);
  const assets = [
    { id: assetId, name: 'take.mp4', defect: true },
    { id: secondAsset, name: 'second.mp4', defect: false },
  ];
  const hashes: string[] = [];
  for (const item of assets) {
    const file = path.join(assetRoot, item.name);
    const generated = spawnSync(
      path.join(directory!, 'ffmpeg.exe'),
      [
        '-hide_banner',
        '-v',
        'error',
        '-y',
        '-f',
        'lavfi',
        '-i',
        'testsrc=size=360x640:rate=24',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=440:sample_rate=48000',
        '-t',
        '4',
        ...(item.defect ? ['-vf', "drawbox=color=black:t=fill:enable='lt(t,0.5)'"] : []),
        '-af',
        'volume=6dB',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-threads',
        '1',
        '-video_track_timescale',
        '90000',
        '-c:a',
        'aac',
        '-ac',
        '2',
        file,
      ],
      { shell: false, windowsHide: true, timeout: 30_000 },
    );
    expect(generated.error).toBeUndefined();
    expect(generated.status, generated.stderr?.toString()).toBe(0);
    const hash = createHash('sha256').update(readFileSync(file)).digest('hex');
    hashes.push(hash);
    h.run(
      'UPDATE assets SET sha256=?,size_bytes=?,internal_relative_path=? WHERE id=?',
      hash,
      statSync(file).size,
      item.name,
      item.id,
    );
  }
  const sha256 = hashes[0]!;
  h.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  const stateRoot = path.join(h.dir, 'runtime-state');
  mkdirSync(stateRoot);
  copyFileSync(h.dbFile, path.join(stateRoot, 'echoo-studio.sqlite'));
  const runtime = createRuntime({
    stateRoot,
    assetRoot,
    runtimeRoot: path.join(h.dir, 'private-runtime'),
  });
  cleanup.push(() => runtime.close());
  expect(runtime.live).toBeUndefined();
  expect(runtime.browserWorker).toBeUndefined();
  const store = runtime.store;
  const setDirectory = (value: string | null) =>
    store.setMediaToolingDirectory(
      {
        expectedRevision: store.getSystemSettings().revision,
        ffmpegBinDirectory: value,
      },
      'tooling-test',
    );
  setDirectory(directory!);
  const base = {
    schemaVersion: 1 as const,
    actorKind: 'person' as const,
    expectedRevision: 0 as const,
  };
  store.editorCreate(
    {
      ...base,
      kind: 'owner',
      id: 'qc_owner',
      commandId: 'qc_owner',
      workspaceId: 'workspace',
      contentId: h.content.id,
      scope: 'shot',
      sceneOrder: 1,
      shotId: shot.shotId,
    },
    'tooling-test',
  );
  await runtime.media.registerGeneratedSource(
    {
      ...base,
      id: 'qc_source',
      commandId: 'qc_source',
      workspaceId: 'workspace',
      ownerId: 'qc_owner',
      assetId,
    },
    'tooling-test',
  );
  const source = store.editorRead({ kind: 'source', id: 'qc_source' })!;
  const probe = (source.data.probes as EditorProbe[])[0]!;
  expect(probe.evidence).toBe('ffprobe');
  const video = probe.streams.find((s) => s.kind === 'video')!;
  expect(video.framePTS).toHaveLength(96);
  expect(video.timebase).toEqual({ num: 1, den: 90000 });
  expect(probe.streams.find((s) => s.kind === 'audio')?.timebase).toEqual({ num: 1, den: 48000 });
  store.editorCreate(
    {
      ...base,
      kind: 'segment',
      id: 'qc_segment',
      commandId: 'qc_segment',
      ownerId: 'qc_owner',
      sourceId: 'qc_source',
      sha256,
      probeProfileDigest: probe.profileDigest,
      inPTS: '0',
      outPTS: video.endPTS!,
      timebase: video.timebase,
      streams: [0, 1],
    },
    'tooling-test',
  );
  store.editorCreate(
    {
      ...base,
      kind: 'assembly',
      id: 'qc_assembly',
      commandId: 'qc_assembly',
      ownerId: 'qc_owner',
      expectedOwnerRevision: 1,
      title: 'Real composition QC',
    },
    'tooling-test',
  );
  const doc = coreDocument(1);
  doc.output.fps = { num: 24, den: 1 };
  Object.assign(doc.clips[0]!, {
    segmentId: 'qc_segment',
    sourceOutPTS: '270000',
    durationFrames: '72',
    linkedGroupId: 'p9_av',
  });
  doc.clips.push({
    ...structuredClone(doc.clips[0]!),
    id: 'p9_audio',
    trackId: 'track_2',
    lanes: ['audio'],
    streams: [1],
  });
  if (diverged) Object.assign(doc.clips[1]!, { sourceInPTS: '3750', sourceOutPTS: '273750' });
  doc.linkedGroups = [{ id: 'p9_av', clipIds: doc.clips.map((c) => c.id) }];
  await runtime.media.registerGeneratedSource(
    {
      ...base,
      id: 'p9_source2',
      commandId: 'p9_source2',
      workspaceId: 'workspace',
      ownerId: 'qc_owner',
      assetId: secondAsset,
    },
    'p9',
  );
  const secondProbe = (
    store.editorRead({ kind: 'source', id: 'p9_source2' })!.data.probes as EditorProbe[]
  )[0]!;
  store.editorCreate(
    {
      ...base,
      kind: 'segment',
      id: 'p9_segment2',
      commandId: 'p9_segment2',
      ownerId: 'qc_owner',
      sourceId: 'p9_source2',
      sha256: hashes[1]!,
      probeProfileDigest: secondProbe.profileDigest,
      inPTS: '0',
      outPTS: '360000',
      timebase: video.timebase,
      streams: [0, 1],
    },
    'p9',
  );
  store.editorCreate(
    {
      ...base,
      kind: 'timeline',
      id: 'qc_timeline',
      commandId: 'qc_timeline',
      assemblyId: 'qc_assembly',
      expectedAssemblyRevision: 1,
      document: { ...doc, tracks: [], clips: [], linkedGroups: [] },
    },
    'tooling-test',
  );
  store.editorCommand(
    {
      schemaVersion: 1,
      actorKind: 'person',
      commandId: 'qc_insert',
      timelineId: 'qc_timeline',
      expectedTimelineRevision: 1,
      expectedHistoryCursorId: null,
      operations: setupOperations(doc),
    },
    'tooling-test',
  );
  const input = {
    contentId: h.content.id,
    assemblyId: 'qc_assembly',
    segmentId: 'qc_segment',
    clientRequestId: 'real_qc',
  };
  const db = new DatabaseSync(path.join(stateRoot, 'echoo-studio.sqlite'));
  cleanup.push(() => db.close());
  const head = () => store.editorRead({ kind: 'timeline', id: 'qc_timeline' })!;
  const document = () => head().data.document as TimelineDocumentV1;
  let sequence = 0;
  const command = (operations: EditorOperation[], commandId = 'p9_edit_' + String(++sequence)) =>
    store.editorCommand(
      {
        schemaVersion: 1,
        actorKind: 'person',
        commandId,
        timelineId: 'qc_timeline',
        expectedTimelineRevision: head().revision,
        expectedHistoryCursorId: head().data.history_cursor_id as string | null,
        operations,
      },
      'p9',
    );
  const data = {
    editorRead: store.editorRead.bind(store),
    editorLibrary: store.editorLibrary.bind(store),
    getContent: store.getStudioContent.bind(store),
    getScript: store.getKocScript.bind(store),
    getShot: store.getStudioShot.bind(store),
    getAsset: store.getAsset.bind(store),
    directorSourceRead: runtime.application.directorSourceRead.bind(runtime.application),
    readTechnicalQcResults: store.readTechnicalQcResults.bind(store),
  };
  const builder = new TechnicalQcRequestService(data, runtime.workflow);
  const execute = async () => {
    const port = store.workflowRepository({ verifyEvidenceArtifact: () => false });
    for (let i = 0; i < 2; i++) {
      const claim = port.claim('p9_real');
      if (claim) await runtime.workflow.execute(claim, new AbortController().signal);
    }
  };
  const historyCount = () =>
    Number(
      db
        .prepare("SELECT count(*) n FROM studio_edit_history WHERE timeline_id='qc_timeline'")
        .get()!.n,
    );
  return { runtime, input, builder, execute, head, document, command, db, historyCount };
}

type Fixture = Awaited<ReturnType<typeof fixture>>;
function applyInput(f: Fixture, proposal: EditProposalV1, commandId: string) {
  return {
    schemaVersion: 1 as const,
    kind: 'applyProposal' as const,
    actorKind: 'person' as const,
    commandId,
    proposalId: proposal.proposalId,
    proposalDigest: proposal.proposalDigest,
    expectedReviewRevision: 1,
    expectedTimelineRevision: f.head().revision,
    applyPolicy: {
      id: 'p9_review',
      version: 1,
      digest: editorSha256('p9_review'),
      mode: 'review_each' as const,
    },
  };
}
async function trimProposal(f: Fixture) {
  const request = await f.builder.build(f.input);
  // Exercise M08's existing graph contract with real source handles. I4's exact-slot guard stays intact.
  f.command([
    {
      kind: 'trim',
      clipId: 'clip_0',
      edge: 'out',
      sourceInPTS: '0',
      sourceOutPTS: '360000',
      rippleTrackIds: [],
    },
  ]);
  const target = request.executionInput.items[0]!.target!;
  Object.assign(target, {
    document: f.document(),
    documentDigest: editorSha256(f.document()),
    timelineRevision: f.head().revision,
    assemblyRevision: f.runtime.store.editorRead({ kind: 'assembly', id: 'qc_assembly' })!.revision,
  });
  Object.assign(request.manifest.inputSnapshot.assemblies[0]!, {
    revision: target.assemblyRevision,
    timelineRevision: target.timelineRevision,
    documentDigest: target.documentDigest,
  });
  request.manifest.manifestDigest = workflowManifestDigest(request.manifest);
  const before = structuredClone(f.document());
  const run = await f.runtime.workflow.start(request);
  await f.execute();
  const view = f.runtime.workflow.get(run.runId);
  expect(view.state, JSON.stringify(view)).toBe('completed');
  const output = view.outputs.find((o) => o.kind === 'editor_proposal');
  expect(output?.kind).toBe('editor_proposal');
  if (output?.kind !== 'editor_proposal') throw Error('expected real trim proposal');
  const proposal = f.runtime.store.editorRead({ kind: 'proposal', id: output.proposalId })!.data
    .document as EditProposalV1;
  expect(f.document()).toEqual(before);
  expect(
    f.db.prepare('SELECT is_simulated_fixture FROM studio_qc_analysis_attempts').all(),
  ).toEqual([{ is_simulated_fixture: 0 }]);
  expect(proposal.operations).toContainEqual(
    expect.objectContaining({ kind: 'trim', edge: 'in', sourceInPTS: '45000' }),
  );
  return proposal;
}
async function prepareSelection(f: Fixture) {
  // Publish real Pass 0 on the defective take; restore the original exact 3-second I4 slot.
  await trimProposal(f);
  f.command([{ kind: 'undo' }]);
  f.command([
    {
      kind: 'replaceTake',
      clipId: 'clip_0',
      segmentId: 'p9_segment2',
      segmentRevision: 1,
      sourceInPTS: '0',
      preservePositionAndDuration: true,
    },
  ]);
  const run = await f.runtime.application.studioTechnicalQcStart({
    ...f.input,
    segmentId: 'p9_segment2',
    clientRequestId: 'p9_clean_qc',
  });
  await f.execute();
  expect(f.runtime.workflow.get(run.runId).outputs).toContainEqual(
    expect.objectContaining({ kind: 'qc_pass0', outcome: 'completed' }),
  );
  f.command([{ kind: 'undo' }]);
  const evaluated = await f.runtime.application.studioSegmentIntelligenceEvaluate({
    ...f.input,
    clientRequestId: 'p9_selection',
  });
  const decision = evaluated.evaluation!.decision;
  expect(decision.m07.kind, JSON.stringify(decision)).toBe('proposal');
  if (decision.m07.kind !== 'proposal') throw Error('expected real selection proposal');
  expect(decision.m07.proposal.operations).toContainEqual(
    expect.objectContaining({ kind: 'replaceTake', segmentId: 'p9_segment2' }),
  );
  expect(
    f.db.prepare('SELECT is_simulated_fixture FROM studio_qc_analysis_attempts').all(),
  ).toEqual([{ is_simulated_fixture: 0 }, { is_simulated_fixture: 0 }]);
  return decision.m07.proposal;
}
describe.skipIf(!directory)('P9 real FFmpeg primary-shot linked AV editorial', () => {
  it('a persisted diverged group refuses manual replacement and I4 admission without writes', async () => {
    const f = await fixture(true),
      before = structuredClone(f.head()),
      count = f.historyCount();
    const receipts = () => f.db.prepare('SELECT count(*) n FROM studio_edit_receipts').get()!.n;
    const receiptCount = receipts();
    expect(() =>
      f.command([
        {
          kind: 'replaceTake',
          clipId: 'clip_0',
          segmentId: 'p9_segment2',
          segmentRevision: 1,
          sourceInPTS: '0',
          preservePositionAndDuration: true,
        },
      ]),
    ).toThrowError(expect.objectContaining({ code: 'EDITOR_LINKED_GROUP_DIVERGED' }));
    await expect(f.runtime.application.studioTechnicalQcStart(f.input)).rejects.toMatchObject({
      code: 'TECHNICAL_QC_BINDING_UNAVAILABLE',
      message: 'TECHNICAL_QC_BINDING_UNAVAILABLE: clip_linked_group',
    });
    expect(f.head()).toEqual(before);
    expect(f.historyCount()).toBe(count);
    expect(receipts()).toBe(receiptCount);
  }, 120_000);
  it('real defect -> pending linked trim -> person Apply/replay -> both tracks -> exact Undo', async () => {
    const f = await fixture(),
      proposal = await trimProposal(f),
      before = structuredClone(f.document());
    const beforeDigest = editorSha256(before),
      count = f.historyCount();
    const command = applyInput(f, proposal, 'p9_apply_trim');
    const result = f.runtime.store.editorRootCommand(command, 'p9');
    expect(
      f
        .document()
        .clips.map((c) => [c.sourceInPTS, c.sourceOutPTS, c.startFrame, c.durationFrames]),
    ).toEqual([
      ['45000', '360000', '0', '84'],
      ['45000', '360000', '0', '84'],
    ]);
    expect(
      f.runtime.store
        .editorLibrary(f.input.contentId)
        .scenes.flatMap((s) => s.shots)
        .flatMap((s) => s.assemblies)
        .find((a) => a.assemblyId === 'qc_assembly'),
    ).toMatchObject({ durationFrames: '84' });
    expect(f.document().linkedGroups).toEqual(before.linkedGroups);
    expect(f.historyCount()).toBe(count + 1);
    expect(f.runtime.store.editorRootCommand(command, 'p9')).toEqual(result);
    expect(f.historyCount()).toBe(count + 1);
    f.command([{ kind: 'undo' }]);
    expect(editorSha256(f.document())).toBe(beforeDigest);
  }, 120_000);
  it('I5 two real takes -> pending replace -> person Apply/replay -> both partners -> exact Undo', async () => {
    const f = await fixture(),
      proposal = await prepareSelection(f),
      before = structuredClone(f.document());
    const count = f.historyCount(),
      input = applyInput(f, proposal, 'p9_apply_selection');
    const result = f.runtime.store.editorRootCommand(input, 'p9');
    expect(f.document().clips.every((c) => c.segmentId === 'p9_segment2')).toBe(true);
    expect(
      f
        .document()
        .clips.map((c) => [c.sourceInPTS, c.sourceOutPTS, c.startFrame, c.durationFrames]),
    ).toEqual([
      ['0', '270000', '0', '72'],
      ['0', '270000', '0', '72'],
    ]);
    expect(f.historyCount()).toBe(count + 1);
    expect(f.runtime.store.editorRootCommand(input, 'p9')).toEqual(result);
    expect(f.historyCount()).toBe(count + 1);
    f.command([{ kind: 'undo' }]);
    expect(editorSha256(f.document())).toBe(editorSha256(before));
  }, 120_000);
  it.each(['reject', 'stale'] as const)(
    'real pending trim %s never changes the timeline',
    async (action) => {
      const f = await fixture(),
        proposal = await trimProposal(f);
      if (action === 'stale')
        f.command([
          {
            kind: 'trim',
            clipId: 'clip_0',
            edge: 'out',
            sourceInPTS: '0',
            sourceOutPTS: '356250',
            rippleTrackIds: [],
          },
        ]);
      const before = structuredClone(f.head()),
        count = f.historyCount();
      if (action === 'reject')
        f.runtime.store.editorRootCommand(
          {
            schemaVersion: 1,
            kind: 'rejectProposal',
            actorKind: 'person',
            commandId: 'p9_reject',
            proposalId: proposal.proposalId,
            proposalDigest: proposal.proposalDigest,
            expectedReviewRevision: 1,
          },
          'p9',
        );
      else
        expect(() =>
          f.runtime.store.editorRootCommand(applyInput(f, proposal, 'p9_stale'), 'p9'),
        ).toThrowError(expect.objectContaining({ code: 'EDITOR_PROPOSAL_STALE' }));
      expect(f.head()).toEqual(before);
      expect(f.historyCount()).toBe(count);
    },
    120_000,
  );
});
