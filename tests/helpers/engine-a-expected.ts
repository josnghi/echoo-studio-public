import { expect, vi } from 'vitest';
import type {
  EditorOperation,
  TimelineDocumentV1 as Doc,
} from '../../packages/contracts/src/studio-editor';
import { canonicalEditorJson } from '../../packages/domain/src/editor-canonical';
import * as composition from '../../packages/domain/src/editor-composition';
import { simulateEditorCommands } from '../../packages/domain/src/editor-commands';

export function simulateComparisonBatch(
  before: Doc,
  ops: EditorOperation[],
  children: Record<string, Doc>,
): Doc {
  return simulateEditorCommands(
    before,
    ops,
    (c) => ({ num: 1, den: c.lanes.includes('video') ? 30 : 48000 }),
    (id) => id,
    undefined,
    (d, op) => {
      if (op.kind !== 'insertAssemblyRevision') throw new Error('Insert fixture required');
      return composition.flattenAssembly(
        d,
        children[op.child.timelineId]!,
        op,
        (kind, id) => `compare_${kind}_${id}`,
      ).document;
    },
  ).document;
}

/** Stable fixture ids let the test compare complete documents across an R5 permutation. */
export function compareCompositionBatch(
  before: Doc,
  operations: EditorOperation[],
  children: Record<string, Doc>,
  legacyOperations = operations,
): Doc {
  const simulate = (ops: EditorOperation[]) => simulateComparisonBatch(before, ops, children);
  const actual = simulate(operations);
  const spy = vi
    .spyOn(composition, 'cleanupComposition')
    .mockImplementation(composition.pruneCompositionMappings);
  let legacy: Doc;
  try {
    legacy = simulate(legacyOperations);
  } finally {
    spy.mockRestore();
  }
  assertOnlyEngineACleanup(legacy, actual);
  return actual;
}

/** Independent R1 oracle. Only deletes empty composition buses/groups and their map entries. */
export function expectedEngineACleanup(input: Doc): Doc {
  const d = structuredClone(input);
  const active = (id: string, visited = new Set<string>()): boolean => {
    if (visited.has(id)) return false;
    visited.add(id);
    const g = d.compositionGroups.find((g) => g.id === id)!;
    return (
      d.clips.some(
        (c) =>
          !c.archived &&
          (c.compositionGroupId === id || g.mapping.clips.some(([, v]) => v === c.id)),
      ) ||
      d.markers.some(
        (m) => !m.archived && m.reservesTime && g.mapping.markers?.some(([, v]) => v === m.id),
      ) ||
      (g.mapping.groups ?? []).some(([, child]) => active(child, visited))
    );
  };
  const keep = d.tracks.filter(
    (t) =>
      t.compositionGroupId === null ||
      t.locked ||
      d.clips.some((c) => c.trackId === t.id) ||
      active(t.compositionGroupId) ||
      d.ducking.some((r) =>
        [...r.dialogueSources, ...r.destinations].some((e) => e.kind === 'track' && e.id === t.id),
      ) ||
      d.transitions.some((r) =>
        d.clips.some((c) => c.trackId === t.id && [r.fromClipId, r.toClipId].includes(c.id)),
      ),
  );
  const removed = new Set(d.tracks.filter((t) => !keep.includes(t)).map((t) => t.id));
  d.tracks = keep;
  for (const g of d.compositionGroups)
    g.mapping.tracks = g.mapping.tracks.filter(([, id]) => !removed.has(id));
  const empty = new Set(
    d.compositionGroups
      .filter(
        (g) =>
          !active(g.id) &&
          !d.tracks.some(
            (t) => t.compositionGroupId === g.id || g.mapping.tracks.some(([, id]) => id === t.id),
          ),
      )
      .map((g) => g.id),
  );
  d.compositionGroups = d.compositionGroups.filter((g) => !empty.has(g.id));
  for (const g of d.compositionGroups)
    if (g.mapping.groups) g.mapping.groups = g.mapping.groups.filter(([, id]) => !empty.has(id));
  return d;
}

/** Pre-ENGINE-A delete/rippleDelete document, independently derived from the old input. */
export function legacyDeletion(before: Doc, operation: EditorOperation): Doc {
  if (operation.kind !== 'delete' && operation.kind !== 'rippleDelete')
    throw new Error('Deletion fixture required');
  const d = structuredClone(before),
    removed = new Set(operation.clipIds ?? []);
  d.clips = d.clips.filter((c) => !removed.has(c.id));
  d.linkedGroups = d.linkedGroups.filter((g) => !g.clipIds.some((id) => removed.has(id)));
  for (const g of d.compositionGroups) {
    g.mapping.clips = g.mapping.clips.filter(([, id]) => !removed.has(id));
    g.mapping.links = g.mapping.links.filter(([, id]) => d.linkedGroups.some((v) => v.id === id));
  }
  if (operation.kind === 'rippleDelete') {
    const delta = BigInt(operation.startFrame) - BigInt(operation.endFrame),
      moved = new Set<string>();
    for (const c of d.clips)
      if (
        !c.archived &&
        operation.trackIds.includes(c.trackId) &&
        BigInt(c.startFrame) >= BigInt(operation.endFrame)
      ) {
        c.startFrame = String(BigInt(c.startFrame) + delta);
        c.revision++;
        moved.add(c.id);
      }
    for (const m of d.markers)
      if ((operation.reservedMarkerIds ?? []).includes(m.id)) {
        m.frame = String(BigInt(m.frame) + delta);
        m.endFrame = String(BigInt(m.endFrame!) + delta);
        m.revision++;
      }
    for (const g of d.compositionGroups) {
      const own = before.clips.filter((c) => g.mapping.clips.some(([, id]) => id === c.id));
      if (own.length && own.every((c) => moved.has(c.id)))
        g.offsetFrames = String(BigInt(g.offsetFrames) + delta);
    }
  }
  return d;
}

export function assertOnlyEngineACleanup(oldExpected: Doc, actual: Doc): Doc {
  const expected = expectedEngineACleanup(oldExpected);
  expect(canonicalEditorJson(actual)).toBe(canonicalEditorJson(expected));
  return expected;
}
