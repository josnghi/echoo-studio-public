import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { PassThrough } from 'node:stream';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { StudioAiCutService } from '../../packages/application/src/ai-cut';
import { applyAiCut } from '../../packages/application/src/ai-cut-editor';
import {
  AiDraftCutService,
  type DraftEvidencePort,
} from '../../packages/application/src/ai-draft-cut';
import { FileAiCutStorage } from '../../packages/adapters/src/ai-cut-storage';
import { AI_CUT_SKILLS } from '../../packages/adapters/src/ai-cut';
import { createStudioAiCut } from '../../apps/control-plane/src/ai-cut';
import { createRuntime } from '../../apps/control-plane/src/runtime';
import { createStudioAiQc } from '../../apps/control-plane/src/studio-ai-qc';
import type { SupplierCliPort } from '../../packages/contracts/src/supplier-cli';
import type { PromptAssistSettings } from '../../packages/contracts/src/studio-prompt-assist';
import type { AiQcRunMetrics } from '../../packages/application/src/studio-ai-qc';
import type { AiCutJob } from '../../packages/contracts/src/ai-cut';
import type { FilmDocumentV1 } from '../../packages/contracts/src/studio-editor';
import { commandFixture, seedEditorTake, type CommandFixture } from '../helpers/editor-commands';
import { editorFixtureProbe, editorFixtureDigest, emptyEditorDocument } from '../helpers/editor';
import { cutEvidence } from '../helpers/ai-cut';
let h: CommandFixture | undefined,
  root: string | undefined,
  service: StudioAiCutService | undefined;
afterEach(async () => {
  await service?.close();
  h?.close();
  if (root) rmSync(root, { recursive: true, force: true });
});
async function fixture(
  value: unknown = {
    takeId: 'take_a',
    inSec: 1,
    outSec: 4,
    reasons: ['Bỏ đầu; kết thúc trước chữ'],
    risks: [],
    confidence: 'high',
  },
) {
  h = await commandFixture();
  seedEditorTake(h, 'a');
  const probe = editorFixtureProbe('video');
  h.store.editorCreate(
    {
      ...h.base,
      kind: 'generatedSource',
      commandId: 'register_a',
      id: 'source_a',
      workspaceId: 'workspace',
      ownerId: 'owner',
      assetId: 'take_a',
      sha256: editorFixtureDigest,
      probe,
    },
    'test',
  );
  const evidence: DraftEvidencePort = {
    take: async (_content, take) => ({
      assetId: take.assetId,
      sha256: take.sha256,
      createdAt: take.jobCreatedAt,
      sourceId: 'source_a',
      probe,
      duration: 10,
      human: null,
      ai: 'Đạt',
      pass0: true,
      edges: [],
      clear: [],
    }),
  };
  const draft = await new AiDraftCutService(h.store, evidence).create(
    {
      schemaVersion: 1,
      actorKind: 'person',
      kind: 'createAiDraft',
      commandId: 'draft',
      contentId: h.content.id,
      output: emptyEditorDocument().output,
    },
    'test',
  );
  const oldFilm = h.root({
    kind: 'createFilmFromScenes',
    workspaceId: 'workspace',
    contentId: h.content.id,
    title: 'Phim 2 r3',
    output: emptyEditorDocument().output,
  }).filmAssembly!;
  root = mkdtempSync(path.join(tmpdir(), 'echoo-aicut-'));
  const storage = new FileAiCutStorage(root);
  let calls = 0;
  const facts = cutEvidence();
  facts.editorialDuration = 8;
  facts.candidates[0]!.duration = 10;
  const port: SupplierCliPort = {
    supplierId: 'agy',
    check: async () => ({
      state: 'ready',
      identity: { sha256: 'a'.repeat(64), version: 'fixture' },
      checkedAt: new Date().toISOString(),
      capabilities: null,
      diagnostics: [],
    }),
    resetAuthState: () => undefined,
    run: async (request) => {
      calls++;
      return {
        requestId: request.requestId,
        supplierId: 'agy',
        status: 'completed',
        error: null,
        json: value,
        exitCode: 0,
        startedAt: new Date().toISOString(),
        durationMs: 1,
        diagnostics: [],
        eventCount: 1,
        droppedEvents: 0,
      };
    },
  };
  const options = {
    storage,
    settings: () => ({ skillsFolder: '', agyPath: '' }),
    evidence: async () => structuredClone(facts),
    prepare: async () => ({ evidence: structuredClone(facts), frames: [], skills: [], files: [] }),
    port: (_settings: PromptAssistSettings, _directory: string, metrics: AiQcRunMetrics) => {
      metrics.model = 'fixture-model';
      return port;
    },
    apply: (job: AiCutJob) => applyAiCut(h!.store, evidence, job, job.proposal!),
    undo: async (job: AiCutJob) => {
      h!.root({
        kind: 'undoAiDraft',
        commandId: 'undo_' + job.id,
        draftCommandId: job.application!.commandId,
      });
    },
    redact: (text: string) => text,
  };
  service = new StudioAiCutService(options);
  const request = {
    contentId: h.content.id,
    preset: 'film',
    shots: [{ sceneOrder: 1, key: 'legacy_primary' }],
    filmAssemblyId: draft.id,
  };
  return { draft, oldFilm, request, storage, options, facts, port, calls: () => calls };
}
it('collects Shot 1 candidate and continuity frames when the middle Shot uses a content import', async () => {
  h = await commandFixture({}, 3);
  seedEditorTake(h, 'a');
  const probe = editorFixtureProbe();
  h.store.editorCreate(
    {
      ...h.base,
      kind: 'owner',
      commandId: 'owner_middle',
      id: 'owner_middle',
      workspaceId: 'workspace',
      contentId: h.content.id,
      scope: 'shot',
      sceneOrder: 2,
      shotId: null,
    },
    'test',
  );
  h.store.editorCreate(
    {
      ...h.base,
      kind: 'segment',
      commandId: 'segment_middle',
      id: 'segment_middle',
      ownerId: 'owner_middle',
      sourceId: 'source_video',
      probeProfileDigest: probe.profileDigest,
      sha256: editorFixtureDigest,
      inPTS: '30',
      outPTS: '150',
      timebase: { num: 1, den: 30 },
      streams: [0],
    },
    'test',
  );
  const middle = h.root({
    kind: 'createShotAssemblyFromSegments',
    ownerId: 'owner_middle',
    expectedOwnerRevision: 1,
    title: 'Imported cut',
    output: emptyEditorDocument().output,
    segments: [{ segmentId: 'segment_middle', segmentRevision: 1 }],
  }).shotAssembly!;
  h.root({
    kind: 'setActiveAssembly',
    ownerId: 'owner_middle',
    expectedOwnerRevision: 1,
    assemblyId: middle.assemblyId,
    expectedAssemblyRevision: 1,
  });
  const library = h.store.editorLibrary(h.content.id);
  expect(library.scenes.map((scene) => scene.shots.length)).toEqual([1, 1, 1]);
  expect(library.scenes[1]!.shots[0]!.takes).toEqual([]);
  h.store.setMediaToolingDirectory(
    { expectedRevision: h.store.getSystemSettings().revision, ffmpegBinDirectory: h.dir },
    'test',
  );
  root = mkdtempSync(path.join(tmpdir(), 'echoo-aicut-import-'));
  const settings = () => ({ skillsFolder: path.join(root!, 'skills'), agyPath: '' });
  for (const skill of [AI_CUT_SKILLS.montage, AI_CUT_SKILLS.editor, AI_CUT_SKILLS.koc]) {
    const file = path.join(settings().skillsFolder, skill);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, 'fixture skill');
  }
  const base = createRuntime({ stateRoot: root });
  vi.spyOn(h.app, 'studioAiQcTakeFacts').mockResolvedValue(cutEvidence().candidates[0]!.facts);
  const runtime = {
    ...base,
    store: h.store,
    application: h.app,
    draftTakeEvidence: async () => ({
      assetId: 'take_a',
      sha256: editorFixtureDigest,
      createdAt: '2026-10-16T00:00:00.000Z',
      duration: 10,
      sourceId: null,
      probe,
      human: null,
      ai: null,
      pass0: true,
      edges: [],
      clear: [],
    }),
  };
  vi.spyOn(runtime.assets, 'openManagedAsset').mockImplementation(async (relative) => ({
    absolutePath: relative,
    size: 100,
    modifiedMs: 0,
    verifySha256: async () => true,
    sha256: async () => editorFixtureDigest,
    stream: () => new PassThrough(),
    close: async () => undefined,
  }));
  vi.spyOn(runtime.aiQcTools, 'extractAiQcFrames').mockImplementation(
    async (_ffmpeg, _file, directory, _count, _signal, options) => {
      const times = options?.times ?? [0];
      writeFileSync(path.join(directory, 'f1.jpg'), 'fixture frame');
      return times;
    },
  );
  const qc = createStudioAiQc(runtime, root, root, settings);
  service = createStudioAiCut(runtime, qc, root, settings);
  try {
    service.request({
      contentId: h.content.id,
      preset: 'koc',
      shots: [{ sceneOrder: 1, key: 'legacy_primary' }],
    });
    await service.idle();
    // No supplier executable is configured for this production-wiring fixture.
    const [result] = service.list({ contentId: h.content.id });
    expect(result?.message).toBe('AI_CUT_AGY_not_configured');
    expect(result?.evidence?.continuity).toEqual([
      { role: 'next', takeId: 'asset_video', digest: editorFixtureDigest, seconds: 1 },
    ]);
    expect(result?.frames.map(({ role, takeId, seconds }) => ({ role, takeId, seconds }))).toEqual([
      { role: 'candidate', takeId: 'take_a', seconds: 0 },
      { role: 'next', takeId: 'asset_video', seconds: 1 },
    ]);
    expect(result?.skills[2]?.file).toContain('koc-frame-qc');
  } finally {
    await service.close();
    await qc.close();
    await base.close();
  }
});

it.each(['verified', 'unavailable', 'changed again'] as const)(
  'handles a mid-run agy update with re-verification %s',
  async (outcome) => {
    const f = await fixture();
    await service!.close();
    const initial = await f.port.check();
    const updated = { sha256: 'b'.repeat(64), version: 'new-version' };
    const check = vi
      .fn(f.port.check)
      .mockResolvedValueOnce(initial)
      .mockResolvedValueOnce({
        ...initial,
        state: outcome === 'unavailable' ? 'unavailable' : 'ready',
        identity: outcome === 'unavailable' ? null : updated,
      });
    const completed = await f.port.run({ requestId: 'fixture' } as Parameters<
      typeof f.port.run
    >[0]);
    const changed = {
      ...completed,
      status: 'failed',
      error: 'supplier_identity_changed',
      diagnostics: ['identity_changed_during_run'],
    } as const;
    const run = vi.fn(f.port.run).mockResolvedValueOnce(changed);
    if (outcome === 'changed again') run.mockResolvedValueOnce(changed);
    const prepare = vi.fn(f.options.prepare);
    service = new StudioAiCutService({
      ...f.options,
      prepare,
      port: () => ({ ...f.port, run, check }),
    });
    const [job] = service.request(f.request);
    await service.idle();
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(check).toHaveBeenCalledTimes(2);
    expect(run).toHaveBeenCalledTimes(outcome === 'unavailable' ? 1 : 2);
    const saved = f.storage.all().find((j) => j.id === job!.id);
    if (outcome === 'verified') {
      expect(saved).toMatchObject({ state: 'completed', supplierIdentity: updated });
      expect(saved?.proposal?.outSec).toBeLessThan(4.5);
      expect(run.mock.calls[1]?.[0].context).toEqual(run.mock.calls[0]?.[0].context);
    } else {
      expect(saved).toMatchObject({
        state: 'failed',
        proposal: null,
        message: 'agy vừa tự cập nhật — bấm Tiếp tục',
      });
    }
  },
);
it('fake agy proposes only; Apply creates a new Shot/Scene and changes only draft Film; reload and Undo restore it', async () => {
  const f = await fixture(),
    store = h!.store;
  const before = h!.snapshot(),
    old = store.editorRead({ kind: 'timeline', id: f.oldFilm.timelineId }),
    filmId = f.draft.filmAssembly!.timelineId;
  const beforeFilm = store.editorRead({ kind: 'timeline', id: filmId })!.data.document;
  const [job] = service!.request(f.request);
  expect(service!.request(f.request)[0]!.id).toBe(job!.id);
  await service!.idle();
  expect(f.calls()).toBe(1);
  expect(h!.snapshot()).toEqual(before);
  const completed = service!.list({ contentId: h!.content.id })[0]!;
  expect(completed.proposal?.inSec).toBe(1);
  expect(completed.model).toBe('fixture-model');
  // Identical evidence after a fresh request reuses the existing result without another agy call.
  service!.request(f.request);
  await service!.idle();
  expect(f.calls()).toBe(1);
  const applied = await service!.review({ id: job!.id, action: 'apply' });
  expect(applied.review).toBe('applied');
  const after = store.editorRead({ kind: 'timeline', id: filmId })!.data.document as FilmDocumentV1;
  expect(after).not.toEqual(beforeFilm);
  expect(store.editorRead({ kind: 'timeline', id: f.oldFilm.timelineId })).toEqual(old);
  expect(
    store.editorLibrary(h!.content.id).scenes[0]!.shots[0]!.assemblies.filter((a) => !a.archived),
  ).toHaveLength(3);
  await service!.close();
  service = new StudioAiCutService(f.options);
  expect(service.list({ contentId: h!.content.id }).find((j) => j.id === job!.id)?.review).toBe(
    'applied',
  );
  await service.review({ id: job!.id, action: 'undo' });
  expect(store.editorRead({ kind: 'timeline', id: filmId })!.data.document).toEqual(beforeFilm);
  expect(store.editorRead({ kind: 'timeline', id: f.oldFilm.timelineId })).toEqual(old);
});
it('refuses invalid agy JSON without saving a proposal or changing editor state', async () => {
  const f = await fixture({
      takeId: 'not_candidate',
      inSec: 0,
      outSec: 3,
      reasons: [],
      risks: [],
      confidence: 'high',
    }),
    before = h!.snapshot();
  const [job] = service!.request(f.request);
  await service!.idle();
  const saved = f.storage.all().find((j) => j.id === job!.id)!;
  expect(saved.state).toBe('failed');
  expect(saved.message).toBe('AI_CUT_NOT_CANDIDATE');
  expect(saved.proposal).toBeNull();
  expect(h!.snapshot()).toEqual(before);
  await expect(service!.review({ id: job!.id, action: 'apply' })).rejects.toThrow(
    'AI_CUT_PROPOSAL_REQUIRED',
  );
  expect(h!.snapshot()).toEqual(before);
});
it('rechecks human Loại at Apply; Reject leaves all assemblies unchanged', async () => {
  const f = await fixture(),
    before = h!.snapshot();
  const [job] = service!.request(f.request);
  await service!.idle();
  f.facts.candidates[0]!.human = 'Loại';
  await expect(service!.review({ id: job!.id, action: 'apply' })).rejects.toThrow(
    'AI_CUT_REJECTED_TAKE',
  );
  await service!.review({ id: job!.id, action: 'reject' });
  expect(h!.snapshot()).toEqual(before);
});
it('recovers interrupted work as paused and resumes once; queued batch Shots run serially and cancel works', async () => {
  const f = await fixture();
  const [job] = service!.request(f.request);
  await service!.idle();
  await service!.close();
  job!.state = 'running';
  f.storage.save(job!);
  let active = 0,
    max = 0;
  service = new StudioAiCutService({
    ...f.options,
    prepare: async () => {
      active++;
      max = Math.max(max, active);
      await Promise.resolve();
      active--;
      return f.options.prepare();
    },
  });
  expect(service.list({ contentId: h!.content.id })[0]!.state).toBe('paused');
  service.resume({ id: job!.id });
  service.resume({ id: job!.id });
  await service.idle();
  expect(f.calls()).toBe(2);
  const batch = service.request({
    ...f.request,
    shots: [
      { sceneOrder: 1, key: 'other1' },
      { sceneOrder: 1, key: 'other2' },
    ],
  });
  service.cancel({ id: batch[1]!.id });
  await service.idle();
  expect(max).toBe(1);
  expect(service.list({ contentId: h!.content.id }).find((j) => j.id === batch[1]!.id)?.state).toBe(
    'cancelled',
  );
});
it('allows completed Shots and Undo restores their active assembly', async () => {
  const f = await fixture();
  const before = h!.store.editorLibrary(h!.content.id).scenes[0]!.shots[0]!;
  const original = before.assemblies.find((a) => a.title === 'Nháp AI · Shot')!;
  h!.root({
    kind: 'setActiveAssembly',
    ownerId: 'owner',
    expectedOwnerRevision: before.owner!.revision,
    assemblyId: original.assemblyId,
    expectedAssemblyRevision: original.revision,
  });
  const [job] = service!.request(f.request);
  await service!.idle();
  await service!.review({ id: job!.id, action: 'apply' });
  expect(
    h!.store.editorLibrary(h!.content.id).scenes[0]!.shots[0]!.owner!.activeAssemblyId,
  ).not.toBe(original.assemblyId);
  await service!.review({ id: job!.id, action: 'undo' });
  expect(h!.store.editorLibrary(h!.content.id).scenes[0]!.shots[0]!.owner!.activeAssemblyId).toBe(
    original.assemblyId,
  );
});
it('adds a Shot/Scene omitted from the deterministic draft, and Undo restores the draft', async () => {
  const f = await fixture(),
    timelineId = f.draft.filmAssembly!.timelineId;
  const head = h!.store.editorRead({ kind: 'timeline', id: timelineId })!;
  const document = head.data.document as FilmDocumentV1;
  h!.store.editorCommand(
    {
      schemaVersion: 1,
      actorKind: 'fixture',
      commandId: 'omit_scene',
      timelineId,
      expectedTimelineRevision: head.revision,
      expectedHistoryCursorId: head.data.history_cursor_id as string | null,
      operations: [{ kind: 'removeSceneRef', refId: document.refs[0]!.refId }],
    },
    'test',
  );
  const omitted = h!.store.editorRead({ kind: 'timeline', id: timelineId })!.data.document;
  const [job] = service!.request(f.request);
  await service!.idle();
  await service!.review({ id: job!.id, action: 'apply' });
  expect(
    (h!.store.editorRead({ kind: 'timeline', id: timelineId })!.data.document as FilmDocumentV1)
      .refs,
  ).toHaveLength(1);
  await service!.review({ id: job!.id, action: 'undo' });
  expect(h!.store.editorRead({ kind: 'timeline', id: timelineId })!.data.document).toEqual(omitted);
});
it('enforces the 600 s budget during evidence preparation and persists timeout for reload', async () => {
  const f = await fixture();
  await service!.close();
  let release: () => void = () => undefined;
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  vi.useFakeTimers();
  service = new StudioAiCutService({
    ...f.options,
    prepare: async () => {
      await waiting;
      return f.options.prepare();
    },
  });
  try {
    const [job] = service.request(f.request);
    await vi.advanceTimersByTimeAsync(360_001);
    expect(service.list({ contentId: h!.content.id })[0]!.state).toBe('running');
    await vi.advanceTimersByTimeAsync(239_999);
    expect(f.storage.all().find((j) => j.id === job!.id)).toMatchObject({
      state: 'failed',
      proposal: null,
      message: 'AI chọn điểm cắt quá 600 giây — Tiếp tục',
    });
    expect(f.calls()).toBe(0);
  } finally {
    release();
    await service.idle();
    vi.useRealTimers();
  }
});
it('creates a new draft when the proposal has no draft target and Undo removes only that draft', async () => {
  const f = await fixture();
  const before = h!.store
    .editorLibrary(h!.content.id)
    .filmAssemblies!.filter((a) => !a.archived)
    .map((a) => a.assemblyId);
  const [job] = service!.request({ ...f.request, filmAssemblyId: null });
  await service!.idle();
  const result = await service!.review({ id: job!.id, action: 'apply' });
  expect(result.application!.draftCut!.title).toBe('Nháp AI 2');
  expect(
    h!.store.editorLibrary(h!.content.id).filmAssemblies!.filter((a) => !a.archived),
  ).toHaveLength(before.length + 1);
  await service!.review({ id: job!.id, action: 'undo' });
  expect(
    h!.store
      .editorLibrary(h!.content.id)
      .filmAssemblies!.filter((a) => !a.archived)
      .map((a) => a.assemblyId),
  ).toEqual(before);
});
