import { afterEach, expect, it } from 'vitest';
import { AiDraftCutService } from '../../packages/application/src/ai-draft-cut';
import type { FilmDocumentV1 } from '../../packages/contracts/src/studio-editor';
import {
  commandFixture,
  seedEditorTake,
  coreDocument,
  setupOperations,
  type CommandFixture,
} from '../helpers/editor-commands';
import { editorFixtureDigest, editorFixtureProbe, emptyEditorDocument } from '../helpers/editor';
let h: CommandFixture | undefined;
afterEach(() => h?.close());
it('builds a 3-Shot content into two gapless Scenes, preserves existing Films and undoes the whole group', async () => {
  h = await commandFixture({}, 3);
  for (const [key, sceneOrder] of [
    ['a', 1],
    ['b', 2],
  ] as const) {
    const ownerId = sceneOrder === 1 ? 'owner' : 'owner2';
    if (sceneOrder === 2)
      h.store.editorCreate(
        {
          ...h.base,
          kind: 'owner',
          commandId: ownerId,
          id: ownerId,
          workspaceId: 'workspace',
          contentId: h.content.id,
          scope: 'shot',
          sceneOrder,
          shotId: null,
        },
        'test',
      );
    seedEditorTake(h, key);
    if (sceneOrder === 2)
      h.run('UPDATE studio_generation_targets SET scene_order=2 WHERE job_id=?', `job_${key}`);
    h.store.editorCreate(
      {
        ...h.base,
        kind: 'generatedSource',
        commandId: `register_${key}`,
        id: `source_${key}`,
        workspaceId: 'workspace',
        ownerId,
        assetId: `take_${key}`,
        sha256: editorFixtureDigest,
        probe: editorFixtureProbe('video'),
      },
      'test',
    );
  }
  // An older Scene still exists for the Shot with no take. The new draft must exclude it.
  h.store.editorCreate(
    {
      ...h.base,
      kind: 'owner',
      id: 'old_scene_owner',
      commandId: 'old_scene_owner',
      workspaceId: 'workspace',
      contentId: h.content.id,
      scope: 'scene',
      sceneOrder: 3,
      shotId: null,
    },
    'test',
  );
  h.store.editorCreate(
    {
      ...h.base,
      kind: 'assembly',
      id: 'old_scene',
      commandId: 'old_scene',
      ownerId: 'old_scene_owner',
      expectedOwnerRevision: 1,
      title: 'Previous Scene',
    },
    'test',
  );
  h.store.editorCreate(
    {
      ...h.base,
      kind: 'timeline',
      id: 'old_scene_timeline',
      commandId: 'old_scene_timeline',
      assemblyId: 'old_scene',
      expectedAssemblyRevision: 1,
      document: emptyEditorDocument(),
    },
    'test',
  );
  h.store.editorCommand(
    {
      schemaVersion: 1,
      actorKind: 'fixture',
      commandId: 'fill_old_scene',
      timelineId: 'old_scene_timeline',
      expectedTimelineRevision: 1,
      expectedHistoryCursorId: null,
      operations: setupOperations(coreDocument(1)),
    },
    'test',
  );
  h.root({
    kind: 'setActiveAssembly',
    ownerId: 'old_scene_owner',
    expectedOwnerRevision: 1,
    assemblyId: 'old_scene',
    expectedAssemblyRevision: 1,
  });
  const oldFilm = h.store.editorRootCommand(
    {
      schemaVersion: 1,
      actorKind: 'fixture',
      kind: 'createFilmFromScenes',
      commandId: 'oldfilm',
      workspaceId: 'workspace',
      contentId: h.content.id,
      output: emptyEditorDocument().output,
      title: 'Phim 2 r3',
    },
    'test',
  ).filmAssembly!;
  const oldDocument = h.store.editorRead({ kind: 'timeline', id: oldFilm.timelineId });
  const visibleBefore = h.store
    .editorLibrary(h.content.id)
    .scenes.map((s) => s.owner?.activeAssemblyId ?? null);
  const service = new AiDraftCutService(h.store, {
    take: async (_id, take) => ({
      assetId: take.assetId,
      sha256: take.sha256,
      createdAt: take.jobCreatedAt,
      sourceId: take.source!.sourceId,
      probe: editorFixtureProbe('video'),
      duration: 10,
      human: null,
      ai: null,
      pass0: true,
      edges: take.assetId === 'take_a' ? [{ start: 0, end: 1, reason: 'đứng hình' }] : [],
      clear: [],
    }),
  });
  h.app.configureAiDraftCut(service);
  const request = {
    schemaVersion: 1,
    actorKind: 'person',
    kind: 'createAiDraft',
    commandId: 'draft1',
    contentId: h.content.id,
    output: emptyEditorDocument().output,
  };
  const result = await h.app.studioEditorRootCommand(request);
  expect(result.draftCut?.title).toBe('Nháp AI 1');
  expect(result.draftCut?.shots.map((s) => s.status)).toEqual(['cut', 'cut', 'missing']);
  const film = h.store.editorRead({ kind: 'timeline', id: result.filmAssembly!.timelineId })!.data
    .document as FilmDocumentV1;
  expect(film.refs).toHaveLength(2);
  expect(film.refs.map((r) => r.startFrame)).toEqual(['0', '240']);
  expect(film.markers.filter((m) => !m.archived)).toHaveLength(0);
  expect(
    h.store.editorLibrary(h.content.id).filmAssemblies?.find((a) => a.assemblyId === result.id)
      ?.durationFrames,
  ).toBe('480');
  expect(await h.app.studioEditorRootCommand(request)).toEqual(result);
  expect(h.store.editorRead({ kind: 'timeline', id: oldFilm.timelineId })).toEqual(oldDocument);
  await h.app.studioEditorRootCommand({
    schemaVersion: 1,
    actorKind: 'person',
    kind: 'undoAiDraft',
    commandId: 'undo1',
    draftCommandId: result.commandId,
  });
  const after = h.store.editorLibrary(h.content.id);
  expect(after.scenes.map((s) => s.owner?.activeAssemblyId ?? null)).toEqual(visibleBefore);
  expect(after.filmAssemblies?.filter((a) => !a.archived).map((a) => a.assemblyId)).toEqual([
    oldFilm.assemblyId,
  ]);
  expect(
    after.scenes
      .flatMap((s) => s.shots.flatMap((sh) => sh.assemblies))
      .filter((a) => !a.archived)
      .map((a) => a.assemblyId),
  ).toEqual(['assembly']);
  expect(h.store.editorRead({ kind: 'timeline', id: oldFilm.timelineId })).toEqual(oldDocument);

  const next = await h.app.studioEditorRootCommand({ ...request, commandId: 'draft2' });
  expect(next.filmAssembly?.assemblyId).not.toBe(result.filmAssembly?.assemblyId);
  expect(next.draftCut?.shots.map((shot) => shot.status)).toEqual(['cut', 'cut', 'missing']);
});
it('reuses a completed Shot without probing or creating a new Shot cut; Undo preserves it', async () => {
  h = await commandFixture({}, 3);
  const completed = h.root({
    kind: 'createShotAssemblyFromSegments',
    ownerId: 'owner',
    expectedOwnerRevision: 1,
    title: 'Human completed',
    output: emptyEditorDocument().output,
    segments: [{ segmentId: 'segment_video', segmentRevision: 1 }],
  }).shotAssembly!;
  h.root({
    kind: 'setActiveAssembly',
    ownerId: 'owner',
    expectedOwnerRevision: 1,
    assemblyId: completed.assemblyId,
    expectedAssemblyRevision: 1,
  });
  const original = h.store.editorRead({ kind: 'timeline', id: completed.timelineId });
  const before = h.store.editorLibrary(h.content.id).scenes[0]!.shots[0]!.assemblies.length;
  const service = new AiDraftCutService(h.store, {
    take: async () => {
      throw new Error('completed Shot must not be probed');
    },
  });
  const result = await service.create(
    {
      schemaVersion: 1,
      actorKind: 'person',
      kind: 'createAiDraft',
      commandId: 'keep_complete',
      contentId: h.content.id,
      output: emptyEditorDocument().output,
    },
    'test',
  );
  expect(result.draftCut?.shots[0]?.status).toBe('completed');
  expect(h.store.editorLibrary(h.content.id).scenes[0]!.shots[0]!.assemblies).toHaveLength(before);
  h.store.editorRootCommand(
    {
      schemaVersion: 1,
      actorKind: 'person',
      commandId: 'undo_complete',
      kind: 'undoAiDraft',
      draftCommandId: result.commandId,
    },
    'test',
  );
  expect(h.store.editorRead({ kind: 'timeline', id: completed.timelineId })).toEqual(original);
  expect(h.store.editorLibrary(h.content.id).scenes[0]!.shots[0]!.owner?.activeAssemblyId).toBe(
    completed.assemblyId,
  );
});
it('lists missing Shots without creating an empty Film when none can be assembled', async () => {
  h = await commandFixture({}, 3);
  const before = h.snapshot();
  const service = new AiDraftCutService(h.store, {
    take: async () => {
      throw new Error('no take');
    },
  });
  const result = await service.create(
    {
      schemaVersion: 1,
      actorKind: 'person',
      kind: 'createAiDraft',
      commandId: 'missing',
      contentId: h.content.id,
      output: emptyEditorDocument().output,
    },
    'test',
  );
  expect(result.draftCut?.shots.map((s) => s.status)).toEqual(['missing', 'missing', 'missing']);
  expect(result.filmAssembly).toBeUndefined();
  expect(h.snapshot()).toEqual(before);
});
