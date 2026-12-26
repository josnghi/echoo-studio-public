import { temporaryStudio, rawLoopbackRequest } from '../helpers/studio';
import { EchooApplication } from '../../packages/application/src/index';
import { FakeClock } from '../helpers/runtime';
import { DatabaseSync } from 'node:sqlite';
import { TechnicalQcRequestService } from '../../packages/application/src/technical-qc-request-service';
import { editorSha256 } from '../../packages/domain/src/editor-canonical';
import { workflowManifestDigest } from '../../packages/domain/src/workflow-manifest';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRuntime } from '../../apps/control-plane/src/runtime';
import { commandFixture, coreDocument, setupOperations } from '../helpers/editor-commands';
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
async function fixture(diverged = false, run7 = false) {
  const initial = await commandFixture();
  cleanup.push(() => initial.close());
  const content = await initial.app.studioWorkspaceContentsCreate({
    projectId: initial.project.projectId,
    contentDate: '2026-11-06',
    title: 'Real QC composition',
    format: { kind: 'video', aspect: '9:16', duration: '8s', resolution: '720p' },
  });
  const h = { ...initial, content };
  const shot = await importDirectorQcShot(h, 8, 'primary_single');

  const assetRoot = path.join(h.dir, 'managed');
  mkdirSync(assetRoot);
  const assets = [
    { name: 'defect.mp4', defect: true },
    { name: 'second.mp4', defect: false },
    { name: 'clean.mp4', defect: false },
  ];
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
        item.defect ? '9' : '8',
        ...(item.defect
          ? ['-vf', "drawbox=color=black:t=fill:enable='lt(t,0.5)'"]
          : item.name === 'clean.mp4'
            ? ['-vf', 'hue=h=20']
            : []),
        '-af',
        'volume=6dB',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-threads',
        '1',
        '-video_track_timescale',
        run7 ? '12288' : '90000',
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
  }
  h.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  const stateRoot = path.join(h.dir, 'runtime-state');
  mkdirSync(stateRoot);
  copyFileSync(h.dbFile, path.join(stateRoot, 'echoo-studio.sqlite'));
  const clock = new FakeClock(new Date('2026-11-07T00:00:00.000Z'));
  const runtime = createRuntime({
    clock,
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
  const db = new DatabaseSync(path.join(stateRoot, 'echoo-studio.sqlite'));
  cleanup.push(() => db.close());
  const protectedTables = db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
    .all()
    .map((r) => String(r.name))
    .filter((n) =>
      /job|approv|credit|candidate|provider|generat|attempt|brief|studio_shots/.test(n),
    );
  const protectedRows = () =>
    Object.fromEntries(
      protectedTables.map((n) => [n, db.prepare('SELECT * FROM "' + n + '" ORDER BY rowid').all()]),
    );
  const beforeImport = protectedRows();
  const imported = [];
  for (const item of assets) {
    clock.advance(1000);
    const bytes = readFileSync(path.join(assetRoot, item.name));
    imported.push(
      await runtime.imports.importMedia(
        {
          principal: 'local_browser',
          projectId: h.project.projectId,
          contentId: h.content.id,
          commandId: 'p1_' + item.name.replace('.', '_'),
          originalBasename: item.name,
          declaredMimeType: 'video/mp4',
        },
        (async function* () {
          yield bytes;
        })(),
      ),
    );
  }
  expect(protectedRows()).toEqual(beforeImport);
  const sourceId = imported[0]!.sourceId;
  const secondSourceId = imported[1]!.sourceId;
  const library = store.editorLibrary(h.content.id);
  expect(library.importedSources).toHaveLength(3);
  expect(new Set(library.importedSources.map((s) => s.sha256)).size).toBe(3);
  expect(library.scenes.flatMap((s) => s.shots).flatMap((s) => s.takes)).toEqual([]);
  const source = store.editorRead({ kind: 'source', id: sourceId })!;
  const probe = (source.data.probes as EditorProbe[])[0]!;
  expect(probe.evidence).toBe('ffprobe');
  const video = probe.streams.find((s) => s.kind === 'video')!;
  expect(video.framePTS).toHaveLength(216);
  expect(video.timebase).toEqual({ num: 1, den: run7 ? 12288 : 90000 });
  expect(probe.streams.find((s) => s.kind === 'audio')?.timebase).toEqual({ num: 1, den: 48000 });
  store.editorCreate(
    {
      ...base,
      kind: 'segment',
      id: 'qc_segment',
      commandId: 'qc_segment',
      ownerId: 'qc_owner',
      sourceId,
      sha256: String(source.data.sha256),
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
    sourceOutPTS: run7 ? '98304' : '720000',
    durationFrames: '192',
    linkedGroupId: 'p1_av',
  });
  doc.clips.push({
    ...structuredClone(doc.clips[0]!),
    id: 'p1_audio',
    trackId: 'track_2',
    lanes: ['audio'],
    streams: [1],
  });
  if (diverged) Object.assign(doc.clips[1]!, { sourceInPTS: '3750', sourceOutPTS: '723750' });
  doc.linkedGroups = [{ id: 'p1_av', clipIds: doc.clips.map((c) => c.id) }];
  const secondProbe = (
    store.editorRead({ kind: 'source', id: secondSourceId })!.data.probes as EditorProbe[]
  )[0]!;
  store.editorCreate(
    {
      ...base,
      kind: 'segment',
      id: 'p1_segment2',
      commandId: 'p1_segment2',
      ownerId: 'qc_owner',
      sourceId: secondSourceId,
      sha256: String(store.editorRead({ kind: 'source', id: secondSourceId })!.data.sha256),
      probeProfileDigest: secondProbe.profileDigest,
      inPTS: '0',
      outPTS: run7 ? '98304' : '720000',
      timebase: video.timebase,
      streams: [0, 1],
    },
    'p1',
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
  const head = () => store.editorRead({ kind: 'timeline', id: 'qc_timeline' })!;
  const document = () => head().data.document as TimelineDocumentV1;
  let sequence = 0;
  const command = (operations: EditorOperation[], commandId = 'p1_edit_' + String(++sequence)) =>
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
      'p1',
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
      const claim = port.claim('p1_real');
      if (claim) await runtime.workflow.execute(claim, new AbortController().signal);
    }
  };
  const historyCount = () =>
    Number(
      db
        .prepare("SELECT count(*) n FROM studio_edit_history WHERE timeline_id='qc_timeline'")
        .get()!.n,
    );
  return {
    projectId: h.project.projectId,
    runtime,
    data,
    input,
    builder,
    execute,
    head,
    document,
    command,
    db,
    historyCount,
    imported,
    protectedRows,
    beforeImport,
    assetRoot,
    stagingRoot: path.join(stateRoot, 'staging'),
  };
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
      id: 'p1_review',
      version: 1,
      digest: editorSha256('p1_review'),
      mode: 'review_each' as const,
    },
  };
}
async function trimProposal(f: Fixture) {
  const request = await f.builder.build(f.input);
  expect(request.executionInput.items[0]!.asset.assetRole).toBe('imported_media');
  expect(request.executionInput.items[0]!.sourceBindings).toEqual(
    expect.arrayContaining([expect.objectContaining({ sourceKind: 'imported_media' })]),
  );
  expect(
    request.executionInput.items[0]!.sourceBindings.every((b) => !b.generatedShotBinding),
  ).toBe(true);
  // Exercise M08's existing graph contract with real source handles. I4's exact-slot guard stays intact.
  f.command([
    {
      kind: 'trim',
      clipId: 'clip_0',
      edge: 'out',
      sourceInPTS: '0',
      sourceOutPTS: '810000',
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
  expect(
    proposal.sourceBindings.every(
      (b) => b.sourceKind === 'imported_media' && !b.generatedShotBinding,
    ),
  ).toBe(true);
  expect(proposal.operations).toContainEqual(
    expect.objectContaining({ kind: 'trim', edge: 'in', sourceInPTS: '45000' }),
  );
  return proposal;
}
async function prepareSelection(f: Fixture) {
  // Compare the two clean 8s imports. Keep the later imported source on the timeline;
  // the existing deterministic C7 tie-break prefers the earlier clean alternative.
  const source = f.runtime.store.editorRead({ kind: 'source', id: f.imported[2]!.sourceId })!;
  const p = (source.data.probes as EditorProbe[])[0]!;
  f.runtime.store.editorCreate(
    {
      schemaVersion: 1,
      actorKind: 'person',
      expectedRevision: 0,
      kind: 'segment',
      id: 'clean_segment',
      commandId: 'clean_segment',
      ownerId: 'qc_owner',
      sourceId: source.id,
      sha256: String(source.data.sha256),
      probeProfileDigest: p.profileDigest,
      inPTS: '0',
      outPTS: '720000',
      timebase: { num: 1, den: 90000 },
      streams: [0, 1],
    },
    'p1',
  );
  f.command([
    {
      kind: 'replaceTake',
      clipId: 'clip_0',
      segmentId: 'clean_segment',
      segmentRevision: 1,
      sourceInPTS: '0',
      preservePositionAndDuration: true,
    },
  ]);
  const first = await f.runtime.application.studioTechnicalQcStart({
    ...f.input,
    segmentId: 'clean_segment',
    clientRequestId: 'p1_first_clean_qc',
  });
  await f.execute();
  expect(f.runtime.workflow.get(first.runId).outputs).toContainEqual(
    expect.objectContaining({ kind: 'qc_pass0', outcome: 'completed' }),
  );
  f.command([
    {
      kind: 'replaceTake',
      clipId: 'clip_0',
      segmentId: 'p1_segment2',
      segmentRevision: 1,
      sourceInPTS: '0',
      preservePositionAndDuration: true,
    },
  ]);
  const second = await f.runtime.application.studioTechnicalQcStart({
    ...f.input,
    segmentId: 'p1_segment2',
    clientRequestId: 'p1_second_clean_qc',
  });
  await f.execute();
  expect(f.runtime.workflow.get(second.runId).outputs).toContainEqual(
    expect.objectContaining({ kind: 'qc_pass0', outcome: 'completed' }),
  );
  f.command([{ kind: 'undo' }]);
  const evaluated = await f.runtime.application.studioSegmentIntelligenceEvaluate({
    ...f.input,
    segmentId: 'clean_segment',
    clientRequestId: 'p1_selection',
  });
  const decision = evaluated.evaluation!.decision;
  expect(decision.m07.kind, JSON.stringify(decision)).toBe('proposal');
  if (decision.m07.kind !== 'proposal') throw Error('expected real selection proposal');
  expect(decision.m07.proposal.operations).toContainEqual(
    expect.objectContaining({ kind: 'replaceTake', segmentId: 'p1_segment2' }),
  );
  expect(
    f.db.prepare('SELECT is_simulated_fixture FROM studio_qc_analysis_attempts').all(),
  ).toEqual([{ is_simulated_fixture: 0 }, { is_simulated_fixture: 0 }]);
  return decision.m07.proposal;
}
describe.skipIf(!directory)(
  'P1 real FFmpeg imported footage through QC and proposal review',
  () => {
    it('import binds content without take/counter rows; invalid file stores nothing; archived import refuses by name', async () => {
      const f = await fixture();
      expect(f.protectedRows()).toEqual(f.beforeImport);
      const files = () => readdirSync(f.assetRoot, { recursive: true }).sort();
      const rows = () =>
        [
          'studio_imported_assets',
          'studio_editor_sources',
          'studio_import_content_bindings',
          'studio_import_receipts',
        ].map((t) => f.db.prepare('SELECT * FROM ' + t + ' ORDER BY rowid').all());
      const beforeFiles = files(),
        beforeRows = rows();
      await expect(
        f.runtime.imports.importMedia(
          {
            principal: 'local_browser',
            projectId: f.projectId,
            contentId: f.input.contentId,
            commandId: 'bad_import',
            originalBasename: 'invalid.mp4',
            declaredMimeType: 'video/mp4',
          },
          (async function* () {
            yield Buffer.from('not a video');
          })(),
        ),
      ).rejects.toMatchObject({ code: 'EDITOR_IMPORT_MIME_UNSUPPORTED' });
      expect(files()).toEqual(beforeFiles);
      expect(rows()).toEqual(beforeRows);
      expect(readdirSync(f.stagingRoot)).toEqual([]);
      const imported = f.imported[2]!;
      f.runtime.imports.archive({
        principal: 'local_browser',
        projectId: f.projectId,
        contentId: f.input.contentId,
        sourceId: imported.sourceId,
        commandId: 'archive_clean',
        expectedRevision: 1,
        restore: false,
      });
      const p = (
        f.runtime.store.editorRead({ kind: 'source', id: imported.sourceId })!.data
          .probes as EditorProbe[]
      )[0]!;
      const create = {
        schemaVersion: 1 as const,
        actorKind: 'person' as const,
        expectedRevision: 0 as const,
        kind: 'segment' as const,
        id: 'archived_segment',
        commandId: 'archived_segment',
        ownerId: 'qc_owner',
        sourceId: imported.sourceId,
        sha256: String(
          f.runtime.store.editorRead({ kind: 'source', id: imported.sourceId })!.data.sha256,
        ),
        probeProfileDigest: p.profileDigest,
        inPTS: '0',
        outPTS: '720000',
        timebase: { num: 1, den: 90000 },
        streams: [0, 1],
      };
      const before = f.head(),
        count = f.historyCount();
      expect(() => f.runtime.store.editorCreate(create, 'p1')).toThrowError(
        expect.objectContaining({ code: 'EDITOR_SOURCE_UNAVAILABLE' }),
      );
      f.runtime.imports.archive({
        principal: 'local_browser',
        projectId: f.projectId,
        contentId: f.input.contentId,
        sourceId: imported.sourceId,
        commandId: 'restore_clean',
        expectedRevision: 2,
        restore: true,
      });
      expect(f.runtime.store.editorCreate(create, 'p1').id).toBe('archived_segment');
      expect(f.head()).toEqual(before);
      expect(f.historyCount()).toBe(count);
      expect(f.protectedRows()).toEqual(f.beforeImport);
    }, 120_000);
    it('WS-P10 Run 7 real black head -> one slip -> exact linked slot, replay, Undo and stale refusal', async () => {
      const f = await fixture(false, true);
      const run = await f.runtime.application.studioTechnicalQcStart(f.input);
      await f.execute();
      expect(f.runtime.workflow.get(run.runId).outputs).toContainEqual(
        expect.objectContaining({ kind: 'qc_pass0', outcome: 'completed' }),
      );
      const beforeSelectionProtected = f.protectedRows();
      const evaluated = await f.runtime.application.studioSegmentIntelligenceEvaluate({
        ...f.input,
        clientRequestId: 'p10_run7_selection',
      });
      const decision = evaluated.evaluation!.decision;
      expect(decision.m07.kind, JSON.stringify(decision.m07)).toBe('proposal');
      if (decision.m07.kind !== 'proposal') throw Error('expected slip');
      const proposal = decision.m07.proposal;
      expect(proposal.operations).toEqual([
        {
          kind: 'replaceTake',
          clipId: 'clip_0',
          segmentId: 'qc_segment',
          segmentRevision: 1,
          sourceInPTS: '6144',
          preservePositionAndDuration: true,
        },
      ]);
      const before = editorSha256(f.document()),
        count = f.historyCount();
      const command = applyInput(f, proposal, 'p10_apply');
      const receipt = f.runtime.store.editorRootCommand(command, 'p10');
      const assembly = f.runtime.store
        .editorLibrary(f.input.contentId)
        .scenes.flatMap((s) => s.shots)
        .flatMap((s) => s.assemblies)
        .find((a) => a.assemblyId === 'qc_assembly')!;
      expect({
        clips: f
          .document()
          .clips.map((c) => [c.sourceInPTS, c.sourceOutPTS, c.startFrame, c.durationFrames]),
        timelineDurationFrames: assembly.durationFrames,
      }).toEqual({
        clips: [
          ['6144', '104448', '0', '192'],
          ['6144', '104448', '0', '192'],
        ],
        timelineDurationFrames: '192',
      });
      expect(f.runtime.store.editorRootCommand(command, 'p10')).toEqual(receipt);
      expect(f.historyCount()).toBe(count + 1);
      f.command([{ kind: 'undo' }]);
      expect(editorSha256(f.document())).toBe(before);
      const stale = await f.runtime.application.studioSegmentIntelligenceEvaluate({
        ...f.input,
        clientRequestId: 'p10_stale_selection',
      });
      if (stale.evaluation!.decision.m07.kind !== 'proposal')
        throw Error('expected stale proposal');
      const pending = stale.evaluation!.decision.m07.proposal;
      f.command([
        {
          kind: 'trim',
          clipId: 'clip_0',
          edge: 'out',
          sourceInPTS: '0',
          sourceOutPTS: '97792',
          rippleTrackIds: [],
        },
      ]);
      const head = structuredClone(f.head()),
        history = f.historyCount();
      const receipts = f.db.prepare('SELECT count(*) n FROM studio_edit_receipts').get();
      expect(() =>
        f.runtime.store.editorRootCommand(applyInput(f, pending, 'p10_stale'), 'p10'),
      ).toThrowError(expect.objectContaining({ code: 'EDITOR_PROPOSAL_STALE' }));
      expect(f.head()).toEqual(head);
      expect(f.historyCount()).toBe(history);
      expect(f.db.prepare('SELECT count(*) n FROM studio_edit_receipts').get()).toEqual(receipts);
      expect(f.protectedRows()).toEqual(beforeSelectionProtected);
    }, 120_000);
    it('I4 refuses absent content binding, archive, sha and probe mismatch without writes, beside valid imported admission', async () => {
      const f = await fixture();
      const library = f.runtime.store.editorLibrary(f.input.contentId);
      const databaseDigests = () =>
        f.db
          .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
          .all()
          .map((r) =>
            editorSha256(
              f.db.prepare('SELECT * FROM "' + String(r.name) + '" ORDER BY rowid').all(),
            ),
          );
      const before = databaseDigests();
      const spy = vi.spyOn(f.data, 'editorLibrary');
      const firstImport = (l: typeof library) => {
        const source = l.importedSources?.[0];
        if (!source) throw Error('expected imported fixture');
        return source;
      };
      const cases = [
        {
          mutate: (l: typeof library) => {
            l.importedSources = [];
          },
          code: 'TECHNICAL_QC_BINDING_UNAVAILABLE',
          detail: 'import_unavailable',
        },
        {
          mutate: (l: typeof library) => {
            firstImport(l).archivedAt = '2026-11-07T00:00:00.000Z';
          },
          code: 'TECHNICAL_QC_BINDING_UNAVAILABLE',
          detail: 'import_unavailable',
        },
        {
          mutate: (l: typeof library) => {
            firstImport(l).sha256 = 'f'.repeat(64);
          },
          code: 'TECHNICAL_QC_BINDING_UNAVAILABLE',
          detail: 'import_asset_digest',
        },
        {
          mutate: (l: typeof library) => {
            firstImport(l).mimeType = 'video/webm';
          },
          code: 'TECHNICAL_QC_BINDING_UNAVAILABLE',
          detail: 'import_asset_digest',
        },
        {
          mutate: (l: typeof library) => {
            firstImport(l).probe.resultDigest = 'f'.repeat(64);
          },
          code: 'TECHNICAL_QC_BINDING_UNAVAILABLE',
          detail: 'source_probe',
        },
      ];
      for (const c of cases) {
        const changed = structuredClone(library);
        c.mutate(changed);
        spy.mockReturnValue(changed);
        await expect(f.builder.build(f.input)).rejects.toMatchObject({
          code: c.code,
          ...(c.detail ? { detail: c.detail } : {}),
        });
      }
      spy.mockReturnValue(library);
      const valid = await f.builder.build(f.input);
      expect(valid.executionInput.items[0]!.asset.assetRole).toBe('imported_media');
      expect(
        valid.executionInput.items[0]!.sourceBindings.every(
          (b) => b.sourceKind === 'imported_media' && !b.generatedShotBinding,
        ),
      ).toBe(true);
      const holder = await temporaryStudio();
      cleanup.push(holder.cleanup);
      // Delegate through the real facade as well as the real builder: the facade owns
      // conversion of domain errors to ApplicationError for HTTP transport.
      const start = f.runtime.application.studioTechnicalQcStart.bind(f.runtime.application);
      const read = f.runtime.application.studioTechnicalQcRead.bind(f.runtime.application);
      vi.spyOn(EchooApplication.prototype, 'studioTechnicalQcStart').mockImplementation(start);
      vi.spyOn(EchooApplication.prototype, 'studioTechnicalQcRead').mockImplementation(read);
      const storeLibrary = vi.spyOn(f.runtime.store, 'editorLibrary').mockReturnValue(library);
      const session = await rawLoopbackRequest(holder.server, { path: '/__echoo/ui/session' });
      const cookie = session.headers['set-cookie']?.[0]?.split(';', 1)[0] ?? '';
      const csrf = (JSON.parse(session.body) as { csrfToken: string }).csrfToken;
      const headers = {
        Cookie: cookie,
        Origin: 'http://127.0.0.1:' + String(holder.server.port),
        'X-Echoo-CSRF': csrf,
      };
      const request = (operation: string) =>
        rawLoopbackRequest(holder.server, {
          path: '/__echoo/api/v1/' + operation,
          method: 'POST',
          headers,
          body: JSON.stringify({
            contractVersion: 1,
            requestId: 'p10_http',
            input:
              operation === 'studioTechnicalQcRead'
                ? {
                    contentId: f.input.contentId,
                    assemblyId: f.input.assemblyId,
                    segmentId: f.input.segmentId,
                  }
                : f.input,
          }),
        });
      expect((await request('studioTechnicalQcRead')).status).toBe(200);
      for (const state of ['missing', 'archived']) {
        const unavailable = structuredClone(library);
        if (state === 'missing') unavailable.importedSources = [];
        else firstImport(unavailable).archivedAt = '2026-11-07T00:00:00.000Z';
        spy.mockReturnValue(unavailable);
        storeLibrary.mockReturnValue(unavailable);
        for (const op of ['studioTechnicalQcStart', 'studioTechnicalQcRead']) {
          const response = await request(op);
          expect(response.status, state + '/' + op).toBe(400);
          expect(JSON.parse(response.body)).toMatchObject({
            error: { code: 'TECHNICAL_QC_BINDING_UNAVAILABLE' },
          });
        }
      }
      expect(databaseDigests()).toEqual(before);
    }, 120_000);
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
            segmentId: 'p1_segment2',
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
      const command = applyInput(f, proposal, 'p1_apply_trim');
      const result = f.runtime.store.editorRootCommand(command, 'p1');
      expect(
        f
          .document()
          .clips.map((c) => [c.sourceInPTS, c.sourceOutPTS, c.startFrame, c.durationFrames]),
      ).toEqual([
        ['45000', '810000', '0', '204'],
        ['45000', '810000', '0', '204'],
      ]);
      expect(
        f.runtime.store
          .editorLibrary(f.input.contentId)
          .scenes.flatMap((s) => s.shots)
          .flatMap((s) => s.assemblies)
          .find((a) => a.assemblyId === 'qc_assembly'),
      ).toMatchObject({ durationFrames: '204' });
      expect(f.document().linkedGroups).toEqual(before.linkedGroups);
      expect(f.historyCount()).toBe(count + 1);
      expect(f.runtime.store.editorRootCommand(command, 'p1')).toEqual(result);
      expect(f.historyCount()).toBe(count + 1);
      f.command([{ kind: 'undo' }]);
      expect(editorSha256(f.document())).toBe(beforeDigest);
    }, 120_000);
    it('I5 two real clean imports -> pending replace -> person Apply/replay -> both partners -> exact Undo', async () => {
      const f = await fixture(),
        proposal = await prepareSelection(f),
        before = structuredClone(f.document());
      const count = f.historyCount(),
        input = applyInput(f, proposal, 'p1_apply_selection');
      const result = f.runtime.store.editorRootCommand(input, 'p1');
      expect(f.document().clips.every((c) => c.segmentId === 'p1_segment2')).toBe(true);
      expect(
        f
          .document()
          .clips.map((c) => [c.sourceInPTS, c.sourceOutPTS, c.startFrame, c.durationFrames]),
      ).toEqual([
        ['0', '720000', '0', '192'],
        ['0', '720000', '0', '192'],
      ]);
      expect(f.historyCount()).toBe(count + 1);
      expect(f.runtime.store.editorRootCommand(input, 'p1')).toEqual(result);
      expect(f.historyCount()).toBe(count + 1);
      f.command([{ kind: 'undo' }]);
      expect(editorSha256(f.document())).toBe(editorSha256(before));
      const pending = async (clientRequestId: string) => {
        const e = await f.runtime.application.studioSegmentIntelligenceEvaluate({
          ...f.input,
          segmentId: 'clean_segment',
          clientRequestId,
        });
        if (e.evaluation?.decision.m07.kind !== 'proposal')
          throw Error('expected another pending imported replacement');
        return e.evaluation.decision.m07.proposal;
      };
      const rejected = await pending('p1_reject_replacement');
      const rejectedHead = f.head(),
        rejectedHistory = f.historyCount();
      f.runtime.store.editorRootCommand(
        {
          schemaVersion: 1,
          kind: 'rejectProposal',
          actorKind: 'person',
          commandId: 'p1_reject_replacement',
          proposalId: rejected.proposalId,
          proposalDigest: rejected.proposalDigest,
          expectedReviewRevision: 1,
        },
        'p1',
      );
      expect(f.head()).toEqual(rejectedHead);
      expect(f.historyCount()).toBe(rejectedHistory);
      const trim = {
        kind: 'trim' as const,
        clipId: 'clip_0',
        edge: 'out' as const,
        sourceInPTS: '0',
        sourceOutPTS: '716250',
        rippleTrackIds: [],
      };
      f.command([trim]);
      f.command([{ kind: 'undo' }]);
      const stale = await pending('p1_stale_replacement');
      f.command([trim]);
      const staleHead = f.head(),
        staleHistory = f.historyCount();
      const receipts = f.db.prepare('SELECT count(*) n FROM studio_edit_receipts').get();
      expect(() =>
        f.runtime.store.editorRootCommand(applyInput(f, stale, 'p1_stale_replacement'), 'p1'),
      ).toThrowError(expect.objectContaining({ code: 'EDITOR_PROPOSAL_STALE' }));
      expect(f.head()).toEqual(staleHead);
      expect(f.historyCount()).toBe(staleHistory);
      expect(f.db.prepare('SELECT count(*) n FROM studio_edit_receipts').get()).toEqual(receipts);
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
              sourceOutPTS: '806250',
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
              commandId: 'p1_reject',
              proposalId: proposal.proposalId,
              proposalDigest: proposal.proposalDigest,
              expectedReviewRevision: 1,
            },
            'p1',
          );
        else
          expect(() =>
            f.runtime.store.editorRootCommand(applyInput(f, proposal, 'p1_stale'), 'p1'),
          ).toThrowError(expect.objectContaining({ code: 'EDITOR_PROPOSAL_STALE' }));
        expect(f.head()).toEqual(before);
        expect(f.historyCount()).toBe(count);
      },
      120_000,
    );
  },
);
