import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { TimelineDocumentV1 as Doc } from '../../packages/contracts/src/studio-editor';
import {
  flattenAssembly,
  compositionPin,
  compositionItems as reexported,
} from '../../packages/domain/src/editor-composition';
import { compositionItems } from '../../packages/domain/src/editor';
import { allocation, av, empty, placement } from '../helpers/track-h1';

// Verbatim old web ownership predicate; retained independently as the equivalence oracle.
function oldOwnItems(document: Doc, id: string) {
  const group = document.compositionGroups.find((g) => g.id === id)!;
  const groups = new Set([id, ...(group.mapping.groups ?? []).map(([, id]) => id)]);
  const clips = new Set(group.mapping.clips.map(([, id]) => id));
  const tracks = new Set(group.mapping.tracks.map(([, id]) => id));
  const markers = new Set((group.mapping.markers ?? []).map(([, id]) => id));
  return {
    clips: document.clips.filter(
      (c) =>
        !c.archived &&
        (clips.has(c.id) ||
          tracks.has(c.trackId) ||
          (c.compositionGroupId !== null && groups.has(c.compositionGroupId))),
    ),
    markers: document.markers.filter((m) => !m.archived && markers.has(m.id)),
  };
}
it('moves compositionItems verbatim and preserves its existing export identity', () => {
  const original = readFileSync('tests/helpers/engine-a-composition-items.before.txt', 'utf8');
  const source = readFileSync('packages/domain/src/editor.ts', 'utf8');
  expect(source.slice(source.indexOf('export function compositionItems(')).trim()).toBe(
    original.trim(),
  );
  expect(reexported).toBe(compositionItems);
});
describe('R7 old/new web ownItems equivalence, including current track ownership', () => {
  it.each(['Scene', 'nested Film', 'placeholder', 'foreign clip on group track'])(
    '%s clip and marker sets are identical',
    async (kind) => {
      const api = await import('../../apps/studio-web/src/scene-model.js');
      const child = av();
      if (kind === 'placeholder')
        child.markers.push({
          id: 'hold',
          revision: 1,
          archived: false,
          reservesTime: true,
          category: 'edit',
          label: 'own placeholder',
          frame: '90',
          endFrame: '120',
        });
      let d = flattenAssembly(
        empty(),
        child,
        placement(empty(), child, 'shot', 0),
        allocation('scene'),
      ).document;
      if (kind === 'nested Film')
        d = flattenAssembly(
          empty(),
          d,
          placement(empty(), d, 'scene', 0),
          allocation('film'),
        ).document;
      const g = d.compositionGroups.at(-1)!;
      if (kind === 'foreign clip on group track')
        d.clips.push({
          ...d.clips[0]!,
          id: 'foreign',
          startFrame: '1000',
          linkedGroupId: null,
          compositionGroupId: null,
          origin: null,
        });
      const own = oldOwnItems(d, g.id);
      const block = { groupId: g.id, pin: compositionPin(g), startFrame: '0', endFrame: '120' };
      const ctx = {
        document: d,
        head: { revision: 1, data: { history_cursor_id: null } },
        assembly: { blocks: [block], reservations: [] },
        items: [{ id: g.id, kind: 'block', start: 0n, end: 120n }],
      } as unknown as Parameters<typeof api.removeSceneBlock>[0];
      const ops = api.removeSceneBlock(ctx, g.id).operations;
      expect(ops.find((op) => op.kind === 'delete')!.clipIds).toEqual(own.clips.map((c) => c.id));
      expect(ops.filter((op) => op.kind === 'archiveMarker').map((op) => op.markerId)).toEqual(
        own.markers.filter((m) => m.reservesTime).map((m) => m.id),
      );
      if (kind === 'foreign clip on group track')
        expect(own.clips.map((c) => c.id)).toContain('foreign');
      if (kind === 'nested Film') expect(own.clips).toHaveLength(2);
      if (kind === 'placeholder') expect(own.markers).toHaveLength(1);
    },
  );
});
