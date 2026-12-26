import { afterEach, expect, it } from 'vitest';
import type { EditorOperation } from '../../packages/contracts/src/studio-editor';
import { nextTrackOrder } from '../../packages/domain/src/editor';
import { sceneFixture, sceneDocument, sceneEdit, sceneInsertion } from '../helpers/scene-editor';

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const close of cleanups.splice(0)) close();
});
async function fixture() {
  const f = await sceneFixture(2);
  cleanups.push(() => f.h.close());
  return f;
}

it.each([true, false])(
  'ENGINE-A §2.3: sparse append preserves all surviving tracks, delete-first=%s',
  async (remove) => {
    const { h, parent, shots } = await fixture();
    const before = sceneDocument(h, parent),
      child = sceneDocument(h, shots[1]!);
    const oldGroup = before.compositionGroups.at(-1)!;
    const ids = before.clips.filter((c) => c.compositionGroupId === oldGroup.id).map((c) => c.id);
    const first = nextTrackOrder(before) + (remove ? 0 : 3);
    const operations: EditorOperation[] = remove
      ? [{ kind: 'delete', clipIds: ids, linkedClipIds: ids }]
      : [];
    const insert = sceneInsertion(h, parent, shots[1]!, '180');
    if (insert.kind !== 'insertAssemblyRevision') throw Error('Insert fixture required');
    insert.targetTracks = [...child.tracks]
      .sort((a, b) => a.order - b.order)
      .map((t, i) => ({ childTrackId: t.id, order: first + i }));
    sceneEdit(h, parent, 'sparse', [...operations, insert]);
    const after = sceneDocument(h, parent);
    const kept = before.tracks.filter((t) => !remove || t.compositionGroupId !== oldGroup.id);
    expect(first).toBeGreaterThan(Math.max(...kept.map((t) => t.order)) + 1);
    expect(JSON.stringify(after.tracks.filter((t) => kept.some((k) => k.id === t.id)))).toBe(
      JSON.stringify(kept),
    );
    expect(
      after.tracks.filter((t) => !before.tracks.some((b) => b.id === t.id)).map((t) => t.order),
    ).toEqual([first, first + 1]);
  },
);

it('ENGINE-A §2.3: insertion at an occupied order retains the old shift and revision behaviour', async () => {
  const { h, parent, shots } = await fixture();
  const before = sceneDocument(h, parent),
    child = sceneDocument(h, shots[0]!);
  const insert = sceneInsertion(h, parent, shots[0]!, '180');
  if (insert.kind !== 'insertAssemblyRevision') throw Error('Insert fixture required');
  insert.targetTracks = [...child.tracks]
    .sort((a, b) => a.order - b.order)
    .map((t, i) => ({ childTrackId: t.id, order: i + 1 }));
  sceneEdit(h, parent, 'shift', [insert]);
  const actual = sceneDocument(h, parent).tracks.filter((t) =>
    before.tracks.some((b) => b.id === t.id),
  );
  const expected = before.tracks.map((t) =>
    t.order >= 1 ? { ...t, order: t.order + 2, revision: t.revision + 1 } : t,
  );
  expect(JSON.stringify(actual)).toBe(JSON.stringify(expected));
});

it('ENGINE-A §2.3: non-consecutive child orders remain TRACK_MAP_INVALID with no writes', async () => {
  const { h, parent, shots } = await fixture();
  const child = sceneDocument(h, shots[0]!),
    before = h.snapshot();
  const insert = sceneInsertion(h, parent, shots[0]!, '180');
  if (insert.kind !== 'insertAssemblyRevision') throw Error('Insert fixture required');
  insert.targetTracks = [...child.tracks]
    .sort((a, b) => a.order - b.order)
    .map((t, i) => ({ childTrackId: t.id, order: 6 + i * 2 }));
  expect(() => sceneEdit(h, parent, 'invalid', [insert])).toThrowError(
    expect.objectContaining({ code: 'EDITOR_TRACK_MAP_INVALID' }),
  );
  expect(h.snapshot()).toEqual(before);
});
