import { afterEach, describe, expect, it, vi } from 'vitest';
import * as composition from '../../packages/domain/src/editor-composition';
import { assertOnlyEngineACleanup, legacyDeletion } from '../helpers/engine-a-expected';
import {
  sceneFixture,
  sceneDocument,
  sceneEdit,
  sceneMove,
  scenePin,
  sceneReservation,
  sceneAssembly,
  sceneInsertion,
} from '../helpers/scene-editor';

const cleanups: Array<() => void> = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const close of cleanups.splice(0).reverse()) close();
});
async function fixture(count = 3) {
  const f = await sceneFixture(count);
  cleanups.push(() => f.h.close());
  return {
    ...f,
    view: () =>
      f.h.store
        .editorLibrary(f.h.content.id)
        .scenes[0]!.assemblies.find((a) => a.assemblyId === 'scene')!,
  };
}
describe('M07 Scene library output (A)', () => {
  it('reads a P10 scene, active pointer and archived siblings in ordinal order without writes', async () => {
    const { h, view } = await fixture();
    const spare = sceneAssembly(h, 'scene_owner', 'spare');
    h.root({
      kind: 'archiveAssembly',
      assemblyId: 'spare',
      expectedAssemblyRevision: 1,
      expectedTimelineRevision: 1,
    });
    h.root({
      kind: 'setActiveAssembly',
      ownerId: 'scene_owner',
      expectedOwnerRevision: h.store.editorRead({ kind: 'owner', id: 'scene_owner' })!.revision,
      assemblyId: 'scene',
      expectedAssemblyRevision: 1,
    });
    const before = h.snapshot(),
      a = h.store.editorLibrary(h.content.id),
      bytes = JSON.stringify(a);
    expect(a.scenes[0]!.assemblies.map((s) => [s.assemblyId, s.archived, s.isActive])).toEqual([
      ['scene', false, true],
      ['spare', true, false],
    ]);
    expect(
      view().blocks.map((b) => [b.startFrame, b.endFrame, b.childExtentFrames, b.localEditIds]),
    ).toEqual([
      ['0', '90', '90', []],
      ['90', '180', '90', []],
      ['180', '270', '90', []],
    ]);
    expect(view().blocks.every((b) => b.shotKey !== null)).toBe(true);
    expect(view().reservations).toEqual([]);
    expect(a.filmOwner).toBeNull();
    h.reopen();
    expect(JSON.stringify(h.store.editorLibrary(h.content.id))).toBe(bytes);
    expect(h.snapshot()).toEqual(before);
    expect(spare).toBe('spare_timeline');
  });
  it('reports reordered positions with no local edits; a later shot revision is not a local edit', async () => {
    const { h, parent, shots, view } = await fixture();
    const old = view().blocks,
      d = sceneDocument(h, parent);
    sceneEdit(h, parent, 'reorder', [
      sceneMove(d, [
        {
          ids: d.clips.filter((c) => c.compositionGroupId === old[0]!.groupId).map((c) => c.id),
          delta: 90n,
        },
        {
          ids: d.clips.filter((c) => c.compositionGroupId === old[1]!.groupId).map((c) => c.id),
          delta: -90n,
        },
      ]),
    ]);
    const c = sceneDocument(h, shots[0]!).clips[0]!;
    sceneEdit(h, shots[0]!, 'shot_new', [
      { kind: 'setFit', clipId: c.id, fit: { ...c.fit, background: '#123456' } },
    ]);
    const before = h.snapshot(),
      result = view();
    expect(result.blocks.map((b) => [b.startFrame, b.endFrame, b.localEditIds])).toEqual([
      ['90', '180', []],
      ['0', '90', []],
      ['180', '270', []],
    ]);
    expect(result.blocks.map((b) => b.pin)).toEqual(old.map((b) => b.pin));
    expect(h.snapshot()).toEqual(before);
  });
  it('reports the trimmed effective range and local ids against the insertion baseline', async () => {
    const { h, parent, view } = await fixture();
    const block = view().blocks[1]!,
      clip = sceneDocument(h, parent).clips.find(
        (c) => c.compositionGroupId === block.groupId && c.lanes.includes('video'),
      )!;
    sceneEdit(h, parent, 'trim', [
      {
        kind: 'trim',
        clipId: clip.id,
        edge: 'out',
        sourceInPTS: clip.sourceInPTS,
        sourceOutPTS: '60',
        rippleTrackIds: [],
      },
    ]);
    const before = h.snapshot(),
      b = view().blocks.find((b) => b.groupId === block.groupId)!;
    expect([b.startFrame, b.endFrame, b.childExtentFrames]).toEqual(['90', '150', '90']);
    expect(b.localEditIds).toContain(clip.id);
    expect(b.pin).toEqual(block.pin);
    expect(h.snapshot()).toEqual(before);
  });
  it('hides a group after deleting all its clips, and exposes only scene-level reservations', async () => {
    const { h, parent, view } = await fixture();
    const old = view().blocks[1]!,
      oldDocument = sceneDocument(h, parent),
      oldTrackIds = oldDocument.tracks
        .filter((t) => t.compositionGroupId === old.groupId)
        .map((t) => t.id),
      ids = oldDocument.clips.filter((c) => c.compositionGroupId === old.groupId).map((c) => c.id),
      reservation = sceneReservation('placeholder', '90', '180');
    sceneEdit(h, parent, 'remove', [
      { kind: 'delete', clipIds: ids, linkedClipIds: ids },
      reservation,
    ]);
    const legacy = legacyDeletion(oldDocument, {
      kind: 'delete',
      clipIds: ids,
      linkedClipIds: ids,
    });
    if (reservation.kind !== 'addMarker') throw new Error('Expected reservation fixture');
    legacy.markers.push(structuredClone(reservation.marker));
    assertOnlyEngineACleanup(legacy, sceneDocument(h, parent));
    const before = h.snapshot();
    expect(view().blocks).toHaveLength(2);
    expect(view().blocks.some((b) => b.groupId === old.groupId)).toBe(false);
    // ENGINE-A: R1 approved — was group retained
    expect(sceneDocument(h, parent).compositionGroups.some((g) => g.id === old.groupId)).toBe(
      false,
    );
    expect(sceneDocument(h, parent).tracks.some((t) => oldTrackIds.includes(t.id))).toBe(false);
    expect(view().reservations).toEqual([
      {
        markerId: 'placeholder',
        revision: 1,
        frame: '90',
        endFrame: '180',
        label: 'Giữ chỗ · placeholder',
      },
    ]);
    expect(h.snapshot()).toEqual(before);
  });
  it('keeps the immutable pin when its shot assembly is archived later', async () => {
    const { h, shots, view } = await fixture();
    const old = view().blocks[1]!;
    const ownerId = String(
      h.store.editorRead({ kind: 'assembly', id: old.pin.assemblyId })!.data.owner_id,
    );
    sceneAssembly(h, ownerId, 'replacement');
    h.root({
      kind: 'setActiveAssembly',
      ownerId,
      expectedOwnerRevision: h.store.editorRead({ kind: 'owner', id: ownerId })!.revision,
      assemblyId: 'replacement',
      expectedAssemblyRevision: 1,
    });
    h.root({
      kind: 'archiveAssembly',
      assemblyId: old.pin.assemblyId,
      expectedAssemblyRevision: old.pin.assemblyRevision,
      expectedTimelineRevision: scenePin(h, shots[1]!).timelineRevision,
    });
    const before = h.snapshot(),
      b = view().blocks[1]!;
    expect(b.pinnedAssemblyArchived).toBe(true);
    expect(b.pin).toEqual(old.pin);
    expect(b.localEditIds).toEqual([]);
    expect(h.snapshot()).toEqual(before);
  });
  it('A20 pre-F3 fixture reports true positions without repairing stale offsets', async () => {
    const { h, parent, view } = await fixture();
    const old = view().blocks[0]!,
      d = sceneDocument(h, parent);
    const legacy = vi
      .spyOn(composition, 'synchronizeCompositionOffsets')
      .mockImplementation(() => undefined);
    sceneEdit(h, parent, 'legacy_move', [
      sceneMove(d, [
        {
          ids: d.clips.filter((c) => c.compositionGroupId === old.groupId).map((c) => c.id),
          delta: 300n,
        },
      ]),
    ]);
    legacy.mockRestore();
    expect(sceneDocument(h, parent).compositionGroups[0]!.offsetFrames).toBe('0');
    h.reopen();
    const before = h.snapshot(),
      b = view().blocks[0]!;
    expect([b.startFrame, b.endFrame, b.localEditIds]).toEqual(['300', '390', []]);
    expect(h.snapshot()).toEqual(before);
  });
  it('derives only top-level blocks and keeps child reservations inside their block', async () => {
    const { h, parent, shots, view } = await fixture(1);
    const nested = sceneAssembly(h, 'scene_owner', 'nested');
    sceneEdit(h, shots[0]!, 'child_reservation', [sceneReservation('own', '90', '120')]);
    sceneEdit(h, nested, 'nest', [sceneInsertion(h, nested, shots[0]!, '0')]);
    // Put that same scene assembly in another parent to exercise the nested read path.
    const outer = sceneAssembly(h, 'scene_owner', 'outer');
    sceneEdit(h, outer, 'outer_insert', [sceneInsertion(h, outer, nested, '0')]);
    const before = h.snapshot(),
      all = h.store.editorLibrary(h.content.id),
      a = all.scenes[0]!.assemblies.find((a) => a.assemblyId === 'outer')!;
    expect(a.blocks).toHaveLength(1);
    expect(a.blocks[0]).toMatchObject({
      shotKey: null,
      startFrame: '0',
      endFrame: '120',
      childExtentFrames: '120',
      localEditIds: [],
    });
    expect(a.reservations).toEqual([]);
    expect(sceneDocument(h, outer).compositionGroups).toHaveLength(2);
    expect(h.snapshot()).toEqual(before);
    expect(view().blocks).toHaveLength(1);
    expect(parent).toBe('scene_timeline');
  });
});
