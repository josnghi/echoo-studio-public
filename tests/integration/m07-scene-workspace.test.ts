import { afterEach, expect, it } from 'vitest';
import {
  sceneFixture,
  sceneAssembly,
  sceneHead,
  sceneDocument,
  scenePin,
  sceneEdit,
  sceneReservation,
} from '../helpers/scene-editor';
import { commandFixture, setupOperations } from '../helpers/editor-commands';
import { emptyEditorDocument } from '../helpers/editor';

const closes: Array<() => void> = [];
afterEach(() =>
  closes
    .splice(0)
    .reverse()
    .forEach((close) => close()),
);
async function fixture() {
  const f = await sceneFixture();
  closes.push(() => f.h.close());
  return f;
}
it('derives every initialization state from durable reads; two tabs use one candidate and receipts replay', async () => {
  const { sceneCreationState, sceneInitializationIds } =
    await import('../../apps/studio-web/src/scene-model.js');
  const h = await commandFixture();
  closes.push(() => h.close());
  const view = () => h.store.editorLibrary(h.content.id).scenes[0]!;
  expect(sceneCreationState(view()).kind).toBe('noOwner');
  const owner = {
    ...h.base,
    kind: 'owner' as const,
    commandId: 'sc_owner',
    id: 'sc_owner',
    workspaceId: 'workspace',
    contentId: h.content.id,
    scope: 'scene' as const,
    sceneOrder: 1,
    shotId: null,
  };
  const steps = async (input: Parameters<typeof h.store.editorCreate>[0], kind: string) => {
    const receipt = h.store.editorCreate(input, 'scene');
    const bytes = h.snapshot();
    h.reopen();
    expect(sceneCreationState(view()).kind).toBe(kind);
    expect(h.store.editorCreate(input, 'scene')).toEqual(receipt);
    expect(h.snapshot()).toEqual(bytes);
  };
  await steps(owner, 'noAssembly');
  const ids = await sceneInitializationIds('sc_owner', 1);
  expect(await sceneInitializationIds('sc_owner', 1)).toEqual(ids);
  const assembly = {
    ...h.base,
    kind: 'assembly' as const,
    commandId: 'sc_assembly',
    id: ids.assemblyId,
    ownerId: 'sc_owner',
    expectedOwnerRevision: view().owner!.revision,
    title: 'Cảnh 1 · Bản dựng 1',
  };
  await steps(assembly, 'noTimeline');
  const before = h.snapshot();
  expect(() => h.store.editorCreate({ ...assembly, commandId: 'tab2' }, 'scene')).toThrow();
  expect(h.snapshot()).toEqual(before);
  await steps(
    {
      ...h.base,
      kind: 'timeline',
      commandId: 'sc_timeline',
      id: ids.timelineId,
      assemblyId: ids.assemblyId,
      expectedAssemblyRevision: 1,
      document: emptyEditorDocument(),
    },
    'empty',
  );
  const content = {
    schemaVersion: 1 as const,
    commandId: 'sc_content',
    actorKind: 'fixture' as const,
    timelineId: ids.timelineId,
    expectedTimelineRevision: 1,
    expectedHistoryCursorId: null,
    operations: [sceneReservation('user_chosen', '0', '90')],
  };
  const result = h.store.editorCommand(content, 'scene');
  const bytes = h.snapshot();
  h.reopen();
  expect(sceneCreationState(view()).kind).toBe('filled');
  expect(h.store.editorCommand(content, 'scene')).toEqual(result);
  expect(h.snapshot()).toEqual(bytes);
  expect(() => h.store.editorCommand({ ...content, commandId: 'content_tab2' }, 'scene')).toThrow();
  expect(h.snapshot()).toEqual(bytes);
  const activate = {
    schemaVersion: 1 as const,
    actorKind: 'fixture' as const,
    commandId: 'activate',
    kind: 'setActiveAssembly' as const,
    ownerId: 'sc_owner',
    expectedOwnerRevision: view().owner!.revision,
    assemblyId: ids.assemblyId,
    expectedAssemblyRevision: 1,
  };
  const activeReceipt = h.store.editorRootCommand(activate, 'scene');
  const activeBytes = h.snapshot();
  h.reopen();
  expect(sceneCreationState(view()).kind).toBe('done');
  expect(h.store.editorRootCommand(activate, 'scene')).toEqual(activeReceipt);
  expect(h.snapshot()).toEqual(activeBytes);
  expect(view().assemblies.filter((a) => a.blocks.length || a.reservations.length)).toHaveLength(1);
});
for (const placeholder of [false, true])
  it(`creates explicit finished shots in script order; unfinished ${placeholder ? 'placeholder' : 'skipped'} (S1/S2)`, async () => {
    const { sceneDialogDefaults, sceneContentBatch, sceneContext } =
      await import('../../apps/studio-web/src/scene-model.js');
    const { h, shots } = await fixture();
    await h.app.studioShotSave({
      contentId: h.content.id,
      sceneOrder: 1,
      fields: {
        visualDescription: 'Unfinished',
        durationSeconds: 3,
        camera: '',
        dialogue: '',
        voiceOver: '',
        onScreenText: '',
        storyboardPrompt: '',
        generationNotes: '',
      },
    });
    const parent = sceneAssembly(h, 'scene_owner', 'candidate');
    const lib = h.store.editorLibrary(h.content.id),
      scene = lib.scenes[0]!;
    const choices = sceneDialogDefaults(scene, { num: 30, den: 1 });
    expect(choices.map((c) => c.kind)).toEqual(['shot', 'shot', 'shot', 'skip']);
    if (placeholder)
      Object.assign(choices[3]!, {
        kind: 'placeholder',
        confirmed: true,
        markerId: 'choice_marker',
      });
    const children = Object.fromEntries(shots.map((id) => [id, sceneDocument(h, id)]));
    const batch = sceneContentBatch(
      sceneContext(sceneHead(h, parent), lib),
      scene,
      choices,
      children,
    );
    h.store.editorCommand(
      {
        schemaVersion: 1,
        commandId: 'chosen_content',
        actorKind: 'person',
        timelineId: parent,
        ...batch,
      },
      'scene',
    );
    const document = sceneDocument(h, parent),
      result = h.store
        .editorLibrary(h.content.id)
        .scenes[0]!.assemblies.find((a) => a.timelineId === parent)!;
    expect(result.blocks).toHaveLength(3);
    expect(result.reservations).toHaveLength(placeholder ? 1 : 0);
    expect(result.blocks.map((g) => g.pin.assemblyId)).toEqual(
      shots.map((id) => scenePin(h, id).assemblyId),
    );
    expect(document.clips.every((c) => c.segmentId.length > 0)).toBe(true);
    if (placeholder)
      expect(result.reservations[0]).toMatchObject({ frame: '270', endFrame: '360' });
    expect(() =>
      sceneContentBatch(
        sceneContext(sceneHead(h, parent), h.store.editorLibrary(h.content.id)),
        scene,
        choices,
        children,
      ),
    ).toThrow('đã có nội dung');
  });
it('combines flags by priority, derives gaps and confirms duration suggestions explicitly', async () => {
  const { sceneBlockFlags, sceneLane, finishedShot, sceneDialogDefaults } =
    await import('../../apps/studio-web/src/scene-model.js');
  const { h } = await fixture();
  const library = h.store.editorLibrary(h.content.id),
    scene = library.scenes[0]!,
    block = scene.assemblies[0]!.blocks[0]!;
  const shot = scene.shots[0]!,
    assembly = shot.assemblies[0]!;
  assembly.timelineRevision = block.pin.timelineRevision + 2;
  shot.owner!.activeAssemblyId = 'different';
  expect(
    sceneBlockFlags(
      { ...block, shotKey: null, localEditIds: ['clip'], pinnedAssemblyArchived: true },
      library,
    ).map((f) => f.kind),
  ).toEqual(['missing', 'edited', 'newer', 'otherActive', 'archived']);
  const lane = sceneLane({
    ...scene.assemblies[0]!,
    blocks: [{ ...block, startFrame: '30', endFrame: '60' }],
  });
  expect(lane.map((i) => i.kind)).toEqual(['gap', 'block']);
  shot.owner = null;
  shot.targetSeconds = null;
  expect(finishedShot(shot)).toBeNull();
  expect(sceneDialogDefaults(scene, { num: 30, den: 1 })[0]).toMatchObject({
    kind: 'skip',
    frames: '90',
    confirmed: false,
  });
  assembly.archived = true;
  shot.owner = { ownerId: 'owner', revision: 1, activeAssemblyId: assembly.assemblyId };
  expect(finishedShot(shot)).toBeNull();
});
it('keeps pinned source ranges, order and durations after child edits, reload and archive (S14/S15)', async () => {
  const { scenePreviewItems, sceneBlockFlags, updateSceneBlock } =
    await import('../../apps/studio-web/src/scene-model.js');
  const { h, parent, shots } = await fixture();
  const library = () => h.store.editorLibrary(h.content.id),
    view = () => library().scenes[0]!.assemblies[0]!;
  const ranges = {
    'segment_video:1': {
      assetId: 'asset_old',
      inPTS: '0',
      outPTS: '300',
      timebase: { num: 1, den: 30 },
    },
    's1_segment_0:1': {
      assetId: 'asset_same',
      inPTS: '0',
      outPTS: '300',
      timebase: { num: 1, den: 30 },
    },
    's2_segment_0:1': {
      assetId: 'asset_different',
      inPTS: '0',
      outPTS: '300',
      timebase: { num: 1, den: 30 },
    },
  };
  const before = scenePreviewItems(sceneDocument(h, parent), view(), ranges);
  expect(before.map((i) => [i.assetId, i.start, i.end])).toEqual([
    ['asset_old', 0, 3],
    ['asset_same', 0, 3],
    ['asset_different', 0, 3],
  ]);
  sceneEdit(h, shots[0]!, 'new_child', [
    {
      kind: 'trim',
      clipId: 's0_c0',
      edge: 'out',
      sourceInPTS: '0',
      sourceOutPTS: '120',
      rippleTrackIds: [],
    },
  ]);
  h.reopen();
  expect(scenePreviewItems(sceneDocument(h, parent), view(), ranges)).toEqual(before);
  expect(sceneBlockFlags(view().blocks[0]!, library()).map((f) => f.kind)).toEqual(['newer']);
  const batch = updateSceneBlock(sceneHead(h, parent), library(), view().blocks[0]!.groupId);
  h.store.editorCommand(
    {
      schemaVersion: 1,
      actorKind: 'person',
      commandId: 'update_pin',
      timelineId: parent,
      ...batch,
    },
    'scene',
  );
  expect(scenePreviewItems(sceneDocument(h, parent), view(), ranges)[0]!.end).toBe(4);
  sceneAssembly(h, 'owner', 'active_alternative');
  h.root({
    kind: 'setActiveAssembly',
    ownerId: 'owner',
    expectedOwnerRevision: h.store.editorRead({ kind: 'owner', id: 'owner' })!.revision,
    assemblyId: 'active_alternative',
    expectedAssemblyRevision: 1,
  });
  h.root({
    kind: 'archiveAssembly',
    assemblyId: 'assembly',
    expectedAssemblyRevision: 1,
    expectedTimelineRevision: sceneHead(h, shots[0]!).revision,
  });
  const pinned = scenePreviewItems(sceneDocument(h, parent), view(), ranges);
  expect(pinned[0]!.end).toBe(4);
  const archivedBlock = view().blocks.find((b) => b.pin.assemblyId === 'assembly')!;
  expect(sceneBlockFlags(archivedBlock, library()).some((f) => f.kind === 'archived')).toBe(true);
});

it('S6: head/tail trim respect shorter linked audio; an audio-only edge cannot be trimmed as video', async () => {
  const model = await import('../../apps/studio-web/src/scene-model.js');
  const { h, shots } = await fixture();
  const child = sceneAssembly(h, 'owner', 'unequal'),
    document = structuredClone(sceneDocument(h, shots[0]!));
  const audio = document.clips.find((c) => c.lanes.includes('audio'))!;
  audio.durationFrames = '60';
  audio.sourceOutPTS = '96000';
  sceneEdit(h, child, 'unequal_setup', setupOperations(document));
  h.root({
    kind: 'setActiveAssembly',
    ownerId: 'owner',
    expectedOwnerRevision: h.store.editorRead({ kind: 'owner', id: 'owner' })!.revision,
    assemblyId: 'unequal',
    expectedAssemblyRevision: 1,
  });
  const parent = sceneAssembly(h, 'scene_owner', 'unequal_scene');
  const lib = () => h.store.editorLibrary(h.content.id),
    ctx = () => model.sceneContext(sceneHead(h, parent), lib());
  const shot = lib().scenes[0]!.shots[0]!;
  sceneEdit(
    h,
    parent,
    'unequal_insert',
    model.insertSceneShot(ctx(), shot, 0, sceneDocument(h, child)).operations,
  );
  const id = ctx().assembly.blocks[0]!.groupId;
  const childBytes = structuredClone(sceneDocument(h, child));
  const ranges = {
    'segment_video:1': { inPTS: '0', outPTS: '300', timebase: { num: 1, den: 30 } },
    'segment_audio:1': { inPTS: '0', outPTS: '480000', timebase: { num: 1, den: 48000 } },
  };
  expect(model.sceneTrimLimits(ctx(), id, 'out', ranges)!.min).toBe(-59n);
  sceneEdit(
    h,
    parent,
    'tail_minus_second',
    model.trimSceneEdge(ctx(), id, 'out', -30n, ranges).operations,
  );
  sceneEdit(
    h,
    parent,
    'head_half_second',
    model.trimSceneEdge(ctx(), id, 'in', 15n, ranges).operations,
  );
  expect(sceneDocument(h, parent).clips.map((c) => [c.startFrame, c.durationFrames])).toEqual([
    ['0', '45'],
    ['0', '15'],
  ]);
  expect(ctx().assembly.blocks[0]!.localEditIds.length).toBeGreaterThan(0);
  expect(sceneDocument(h, child)).toEqual(childBytes);
  const longer = sceneAssembly(h, 'owner', 'audio_edge');
  const longerDocument = structuredClone(document);
  longerDocument.clips[1]!.durationFrames = '120';
  longerDocument.clips[1]!.sourceOutPTS = '192000';
  sceneEdit(h, longer, 'audio_edge_setup', setupOperations(longerDocument));
  h.root({
    kind: 'setActiveAssembly',
    ownerId: 'owner',
    expectedOwnerRevision: h.store.editorRead({ kind: 'owner', id: 'owner' })!.revision,
    assemblyId: 'audio_edge',
    expectedAssemblyRevision: 1,
  });
  const newShot = lib().scenes[0]!.shots[0]!;
  sceneEdit(
    h,
    parent,
    'audio_edge_insert',
    model.insertSceneShot(ctx(), newShot, 1, sceneDocument(h, longer)).operations,
  );
  const edge = ctx().assembly.blocks.find((b) => b.pin.assemblyId === 'audio_edge')!;
  expect(model.sceneTrimEdge(ctx(), edge.groupId, 'out')).toBeFalsy();
  expect(model.sceneTrimLimits(ctx(), edge.groupId, 'out', ranges)).toBeNull();
});

it('S12: reserved scene render-spec refuses until explicit placeholder replacement', async () => {
  const model = await import('../../apps/studio-web/src/scene-model.js');
  const { StudioEditorService } = await import('../../packages/application/src/studio-editor.js');
  const { toolchainFixture, outputFixture } = await import('../helpers/editor-render.js');
  const { h, parent } = await fixture();
  sceneEdit(h, parent, 'reserve_render', [sceneReservation('render_hold', '270', '360')]);
  const service = new StudioEditorService(h.store),
    build = () =>
      service.buildRenderSpec(scenePin(h, parent), toolchainFixture, outputFixture, 'a'.repeat(64));
  expect(build).toThrow('EDITOR_DRAFT_INCOMPLETE');
  const lib = h.store.editorLibrary(h.content.id),
    shot = lib.scenes[0]!.shots[0]!;
  sceneEdit(
    h,
    parent,
    'replace_render_hold',
    model.replaceScenePlaceholder(
      model.sceneContext(sceneHead(h, parent), lib),
      'render_hold',
      shot,
      sceneDocument(h, 'timeline'),
    ).operations,
  );
  expect(build().spec.ownerScope).toBe('scene');
});

it('S13: 26 narrow single-video blocks fit the unchanged 32-track limit', async () => {
  const { h, shots } = await fixture();
  const child = sceneAssembly(h, 'owner', 'one_frame'),
    d = structuredClone(sceneDocument(h, shots[0]!));
  d.tracks = d.tracks.slice(0, 1);
  d.clips = d.clips.slice(0, 1);
  d.linkedGroups = [];
  d.clips[0]!.linkedGroupId = null;
  d.clips[0]!.durationFrames = '1';
  d.clips[0]!.sourceOutPTS = '1';
  sceneEdit(h, child, 'single_frame', setupOperations(d));
  const parent = sceneAssembly(h, 'scene_owner', 'narrow');
  const { sceneInsertion } = await import('../helpers/scene-editor.js');
  for (let i = 0; i < 26; i++)
    sceneEdit(h, parent, `narrow_${i}`, [sceneInsertion(h, parent, child, String(i))]);
  const view = h.store
    .editorLibrary(h.content.id)
    .scenes[0]!.assemblies.find((a) => a.timelineId === parent)!;
  expect(view.blocks).toHaveLength(26);
  expect(sceneDocument(h, parent).tracks).toHaveLength(26);
  expect(view.blocks.every((b) => BigInt(b.endFrame) - BigInt(b.startFrame) === 1n)).toBe(true);
});

it('KI-231: replaces the original pinned own-reservation block when its newer shot fills that range', async () => {
  const model = await import('../../apps/studio-web/src/scene-model.js');
  const { h, parent, shots } = await fixture();
  const library = () => h.store.editorLibrary(h.content.id),
    ctx = () => model.sceneContext(sceneHead(h, parent), library());
  sceneEdit(h, shots[0]!, 'own_reservation', [sceneReservation('own_hold', '90', '120')]);
  sceneEdit(
    h,
    parent,
    'pin_own_reservation',
    model.updateSceneBlock(sceneHead(h, parent), library(), ctx().assembly.blocks[0]!.groupId)
      .operations,
  );
  const block = ctx().assembly.blocks.find((b) => b.pin.assemblyId === 'assembly')!;
  expect(block.endFrame).toBe('120');
  expect(model.finishedShot(library().scenes[0]!.shots[0]!)).not.toBeNull();
  expect(model.sceneTrimEdge(ctx(), block.groupId, 'out')).toBeFalsy();
  sceneEdit(h, shots[0]!, 'fill_child_reservation', [
    { kind: 'archiveMarker', markerId: 'own_hold', expectedItemRevision: 1 },
    {
      kind: 'trim',
      clipId: 's0_c0',
      edge: 'out',
      sourceInPTS: '0',
      sourceOutPTS: '120',
      rippleTrackIds: [],
    },
  ]);
  const b = model.replaceSceneBlock(
    ctx(),
    block.groupId,
    scenePin(h, shots[0]!),
    sceneDocument(h, shots[0]!),
  );
  h.store.editorCommand(
    {
      schemaVersion: 1,
      actorKind: 'person',
      commandId: 'replace_own_reservation',
      timelineId: parent,
      ...b,
    },
    'scene',
  );
  expect(ctx().assembly.blocks.some((b) => b.groupId === block.groupId)).toBe(false);
  expect(ctx().assembly.blocks.find((b) => b.startFrame === '0')!.pin).toEqual(
    scenePin(h, shots[0]!),
  );
});
