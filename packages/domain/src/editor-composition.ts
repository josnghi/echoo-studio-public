import { cleanupAudioReferences } from './editor-audio-cleanup';
import {
  EditorError,
  timelineDocumentV1Schema,
  type EditorAssemblyPin,
  type TimelineDocumentV1,
} from '../../contracts/src/studio-editor';
import {
  checkedEditorTime,
  editorTime,
  validateTimelineDocument,
  compositionItems,
} from './editor';
export { compositionItems } from './editor';
import { canonicalEditorJson } from './editor-canonical';

type Document = TimelineDocumentV1;
type Group = Document['compositionGroups'][number];
type Items = Record<string, Array<{ id: string } & Record<string, unknown>>>;

/** Compare against the immutable insertion baseline, including membership and non-time fields.
 * Legacy snapshots may retain baseline group offsets after a move; only that metadata is tolerated. */
export function compositionTranslation(
  baseline: Items | undefined,
  current: Items,
  groupId: string,
): { offset: string; conflicts: string[] } {
  if (!baseline) return { offset: '0', conflicts: [groupId] };
  const first = current.clips?.[0] ?? current.markers?.[0];
  const kind = current.clips?.length ? 'clips' : 'markers';
  const original = baseline[kind]?.find((v) => v.id === first?.id);
  const coordinate = kind === 'clips' ? 'startFrame' : 'frame';
  const delta =
    first && original
      ? editorTime(String(first[coordinate])) - editorTime(String(original[coordinate]))
      : 0n;
  const conflicts = new Set<string>();
  for (const kind of new Set([...Object.keys(baseline), ...Object.keys(current)])) {
    const a = new Map((baseline[kind] ?? []).map((v) => [v.id, v]));
    const b = new Map((current[kind] ?? []).map((v) => [v.id, v]));
    for (const id of new Set([...a.keys(), ...b.keys()])) {
      const old = a.get(id),
        value = b.get(id);
      if (!old || !value) {
        conflicts.add(id);
        continue;
      }
      const normalized = { ...value };
      const fields =
        kind === 'clips' ? ['startFrame'] : kind === 'markers' ? ['frame', 'endFrame'] : [];
      for (const field of fields) {
        if (old[field] === null && value[field] === null) continue;
        if (
          value[field] !== null &&
          old[field] !== null &&
          editorTime(value[field] as string) - editorTime(old[field] as string) === delta
        )
          normalized[field] = old[field];
        else conflicts.add(id);
      }
      // Revision-only command bookkeeping is immaterial after a common shift, including zero.
      if (
        ['clips', 'markers', 'tracks'].includes(kind) &&
        fields.every((f) => normalized[f] === old[f])
      )
        normalized.revision = old.revision;
      if (
        kind === 'groups' &&
        (value.offsetFrames === old.offsetFrames ||
          editorTime(String(value.offsetFrames)) - editorTime(String(old.offsetFrames)) === delta)
      )
        normalized.offsetFrames = old.offsetFrames;
      if (canonicalEditorJson(old) !== canonicalEditorJson(normalized)) conflicts.add(id);
    }
  }
  const g = baseline.groups?.find((g) => g.id === groupId);
  return {
    offset: checkedEditorTime(
      editorTime((g?.offsetFrames as string | undefined) ?? '0') + delta,
    ).toString(),
    conflicts: [...conflicts].sort(),
  };
}

/** Called during command simulation, never on reads. Partially shifted groups retain their offset. */
export function synchronizeCompositionOffsets(before: Document, after: Document): void {
  for (const g of before.compositionGroups) {
    const target = after.compositionGroups.find((v) => v.id === g.id);
    if (!target) continue;
    const a = compositionItems(before, g),
      b = compositionItems(after, target);
    let delta: bigint | undefined;
    let complete = true;
    for (const [kind, fields] of [
      ['clips', ['startFrame']],
      ['markers', ['frame', 'endFrame']],
    ] as const) {
      const old = a[kind] as Array<{ id: string } & Record<string, unknown>>;
      const next = b[kind] as typeof old;
      if (old.length !== next.length) complete = false;
      for (const item of old) {
        const changed = next.find((v) => v.id === item.id);
        if (!changed) {
          complete = false;
          continue;
        }
        for (const field of fields) {
          if (item[field] === null && changed[field] === null) continue;
          if (item[field] === null || changed[field] === null) {
            complete = false;
            continue;
          }
          const shift = editorTime(changed[field] as string) - editorTime(item[field] as string);
          delta ??= shift;
          if (delta !== shift) complete = false;
        }
      }
    }
    if (complete && delta !== undefined && delta !== 0n)
      target.offsetFrames = checkedEditorTime(editorTime(g.offsetFrames) + delta).toString();
  }
}
export type CompositionPlacement = {
  child: EditorAssemblyPin;
  destinationFrame: string;
  targetTracks: Array<{ childTrackId: string; order: number }>;
};
export function compositionPin(g: Group): EditorAssemblyPin {
  return {
    assemblyId: g.childAssemblyId,
    assemblyRevision: g.childAssemblyRevision,
    timelineId: g.childTimelineId,
    timelineRevision: g.childTimelineRevision,
  };
}
/** Emptiness follows mapped/explicit ownership, including descendants, never track occupancy. */
export function compositionHasActiveItems(d: Document, g: Group): boolean {
  const groups = new Set<string>();
  const clips = new Set<string>();
  const markers = new Set<string>();
  const visit = (group: Group) => {
    if (groups.has(group.id)) return;
    groups.add(group.id);
    group.mapping.clips.forEach(([, id]) => clips.add(id));
    group.mapping.markers?.forEach(([, id]) => markers.add(id));
    for (const [, id] of group.mapping.groups ?? []) {
      const child = d.compositionGroups.find((v) => v.id === id);
      if (child) visit(child);
    }
  };
  visit(g);
  return (
    d.clips.some(
      (c) =>
        !c.archived &&
        (clips.has(c.id) || (c.compositionGroupId !== null && groups.has(c.compositionGroupId))),
    ) || d.markers.some((m) => !m.archived && m.reservesTime && markers.has(m.id))
  );
}

/** Retain retired split identities; origins keep their immutable insertion baseline. */
export function pruneCompositionMappings(d: Document): void {
  // Retain retired split identities exactly as the previous end-of-batch prune did.
  for (const g of d.compositionGroups) {
    g.mapping.clips = g.mapping.clips.filter(([source, id]) =>
      d.clips.some(
        (c) =>
          c.id === id ||
          c.splitFromClipId === id ||
          (c.origin?.assemblyId === g.childAssemblyId &&
            c.origin.timelineId === g.childTimelineId &&
            c.origin.clipId === source),
      ),
    );
    g.mapping.links = g.mapping.links.filter(([, id]) => d.linkedGroups.some((v) => v.id === id));
    g.mapping.transitions = g.mapping.transitions.filter(([, id]) =>
      d.transitions.some((v) => v.id === id),
    );
    if (g.mapping.ducking)
      g.mapping.ducking = g.mapping.ducking.filter(([, id]) => d.ducking.some((v) => v.id === id));
  }
}

/** Command-local cleanup only. Does not touch pins, origins, or surviving track values. */
export function cleanupComposition(d: Document): void {
  pruneCompositionMappings(d);
  const protectedTracks = new Set(
    d.ducking.flatMap((r) =>
      [...r.dialogueSources, ...r.destinations].filter((e) => e.kind === 'track').map((e) => e.id),
    ),
  );
  for (const tr of d.transitions)
    for (const c of d.clips)
      if (c.id === tr.fromClipId || c.id === tr.toClipId) protectedTracks.add(c.trackId);
  const activeGroups = new Set(
    d.compositionGroups.filter((g) => compositionHasActiveItems(d, g)).map((g) => g.id),
  );
  const removedTracks = new Set(
    d.tracks
      .filter(
        (t) =>
          t.compositionGroupId !== null &&
          !activeGroups.has(t.compositionGroupId) &&
          !t.locked &&
          !protectedTracks.has(t.id) &&
          !d.clips.some((c) => c.trackId === t.id),
      )
      .map((t) => t.id),
  );
  d.tracks = d.tracks.filter((t) => !removedTracks.has(t.id));
  for (const g of d.compositionGroups)
    g.mapping.tracks = g.mapping.tracks.filter(([, id]) => !removedTracks.has(id));
  // Leaves first; ancestors with active descendants or surviving buses stay intact.
  let changed = true;
  while (changed) {
    changed = false;
    for (const g of [...d.compositionGroups]) {
      if (
        compositionHasActiveItems(d, g) ||
        d.tracks.some(
          (t) => t.compositionGroupId === g.id || g.mapping.tracks.some(([, id]) => id === t.id),
        ) ||
        d.compositionGroups.some(
          (v) => v.id !== g.id && g.mapping.groups?.some(([, id]) => id === v.id),
        )
      )
        continue;
      d.compositionGroups = d.compositionGroups.filter((v) => v.id !== g.id);
      for (const v of d.compositionGroups)
        if (v.mapping.groups) v.mapping.groups = v.mapping.groups.filter(([, id]) => id !== g.id);
      changed = true;
    }
  }
}
/** No persistence/media access. Every child object is copied before its references are remapped. */
export function flattenAssembly(
  parent: Document,
  rawChild: unknown,
  placement: CompositionPlacement,
  allocate: (kind: string, id: string) => string,
  preserveParentOrders = false,
): { document: Document; groupId: string } {
  const raw = rawChild as Document;
  for (const c of raw.clips ?? [])
    if (c.speed?.num !== 1 || c.speed.den !== 1)
      throw new EditorError('EDITOR_COMPOSITION_UNSUPPORTED_ELEMENT', ['clip', c.id]);
  let child: Document;
  try {
    child = validateTimelineDocument(rawChild);
  } catch (error) {
    if (!(error instanceof EditorError)) throw error;
    if (error.code === 'EDITOR_TRACK_MAP_INVALID') throw error;
    // Reference failures are distinguished from unknown document elements.
    for (const c of raw.clips ?? []) {
      if (!(raw.tracks ?? []).some((t) => t.id === c.trackId))
        throw new EditorError('EDITOR_TRACK_MAP_INVALID', ['track', c.trackId]);
      if (
        c.linkedGroupId &&
        !(raw.linkedGroups ?? []).some((g) => g.id === c.linkedGroupId && g.clipIds.includes(c.id))
      )
        throw new EditorError('EDITOR_TRACK_MAP_INVALID', ['link', c.linkedGroupId]);
    }
    for (const t of raw.transitions ?? [])
      if (![t.fromClipId, t.toClipId].every((id) => raw.clips.some((c) => c.id === id)))
        throw new EditorError('EDITOR_TRACK_MAP_INVALID', ['transition', t.id]);
    for (const r of raw.ducking ?? [])
      for (const e of [...r.dialogueSources, ...r.destinations])
        if (!(e.kind === 'clip' ? raw.clips : raw.tracks).some((v) => v.id === e.id))
          throw new EditorError('EDITOR_TRACK_MAP_INVALID', ['bus', e.id]);
    const known = new Set([
      'schemaVersion',
      'output',
      'tracks',
      'clips',
      'linkedGroups',
      'markers',
      'ducking',
      'transitions',
      'compositionGroups',
    ]);
    const parsed = timelineDocumentV1Schema.safeParse(rawChild);
    if (!parsed.success) {
      const path = parsed.error.issues[0]?.path ?? [];
      if (typeof path[0] === 'string' && typeof path[1] === 'number') {
        const items = (raw as unknown as Record<string, Array<{ id: string }>>)[path[0]];
        throw new EditorError('EDITOR_COMPOSITION_UNSUPPORTED_ELEMENT', [
          path[0],
          items?.[path[1]]?.id ?? placement.child.timelineId,
        ]);
      }
    }
    const type = Object.keys(raw).find((k) => !known.has(k)) ?? 'document';
    const elementId = (raw as unknown as Record<string, { id?: string }>)[type]?.id;
    throw new EditorError('EDITOR_COMPOSITION_UNSUPPORTED_ELEMENT', [
      type,
      typeof elementId === 'string' ? elementId : placement.child.timelineId,
    ]);
  }
  if (JSON.stringify(child.output) !== JSON.stringify(parent.output)) {
    // Structural key order is immaterial; dimensions/timing/preset must be identical.
    if (
      Object.keys(child.output).some((k) => {
        const key = k as keyof Document['output'];
        return key === 'fps'
          ? BigInt(child.output.fps.num) * BigInt(parent.output.fps.den) !==
              BigInt(parent.output.fps.num) * BigInt(child.output.fps.den)
          : child.output[key] !== parent.output[key];
      })
    )
      throw new EditorError('EDITOR_TRACK_MAP_INVALID', [placement.child.timelineId]);
  }
  const d = structuredClone(parent),
    groupId = allocate('composition', placement.child.timelineId);
  const mapping = {
    clips: [
      ...new Set(
        child.clips.flatMap((v) =>
          v.splitFromClipId === null ? [v.id] : [v.id, v.splitFromClipId],
        ),
      ),
    ].map((id): [string, string] => [id, allocate('clip', id)]),
    tracks: child.tracks.map((v): [string, string] => [v.id, allocate('track', v.id)]),
    links: child.linkedGroups.map((v): [string, string] => [v.id, allocate('link', v.id)]),
    transitions: child.transitions.map((v): [string, string] => [
      v.id,
      allocate('transition', v.id),
    ]),
    markers: child.markers.map((v): [string, string] => [v.id, allocate('marker', v.id)]),
    ducking: child.ducking.map((v): [string, string] => [v.id, allocate('ducking', v.id)]),
    groups: child.compositionGroups.map((v): [string, string] => [v.id, allocate('group', v.id)]),
  };
  const ref = (kind: keyof typeof mapping, id: string): string => {
    const value = mapping[kind].find(([old]) => old === id)?.[1];
    if (!value) throw new EditorError('EDITOR_TRACK_MAP_INVALID', [kind, id]);
    return value;
  };
  const group = (id: string | null) => (id === null ? groupId : ref('groups', id));
  const ordered = [...child.tracks].sort((a, b) => a.order - b.order);
  if (
    placement.targetTracks.length !== ordered.length ||
    new Set(placement.targetTracks.map((t) => t.childTrackId)).size !== ordered.length
  )
    throw new EditorError('EDITOR_TRACK_MAP_INVALID');
  const orderOf = (id: string): number => {
    const target = placement.targetTracks.find((v) => v.childTrackId === id);
    if (!target) throw new EditorError('EDITOR_TRACK_MAP_INVALID', [id]);
    return target.order;
  };
  const orders = ordered.map((t) => orderOf(t.id));
  if (
    orders.some((n, i) => i > 0 && n <= (orders[i - 1] ?? -1)) ||
    (preserveParentOrders
      ? orders.some((n) => d.tracks.some((t) => t.order === n))
      : orders.some((n, i) => n !== (orders[0] ?? 0) + i))
  )
    throw new EditorError('EDITOR_TRACK_MAP_INVALID');
  const first = orders[0] ?? d.tracks.length;
  // A delete-first batch may retire the previous tail after the client chose append orders.
  // Sparse append keeps those explicit orders and never shifts a surviving parent track.
  if (!preserveParentOrders)
    for (const t of d.tracks)
      if (t.order >= first) {
        t.order += child.tracks.length;
        t.revision++;
      }
  const offset = editorTime(placement.destinationFrame);
  const shift = (s: string) => checkedEditorTime(editorTime(s) + offset).toString();
  d.tracks.push(
    ...child.tracks.map((t) => ({
      ...structuredClone(t),
      id: ref('tracks', t.id),
      order: orderOf(t.id),
      compositionGroupId: group(t.compositionGroupId),
    })),
  );
  d.clips.push(
    ...child.clips.map((c) => ({
      ...structuredClone(c),
      id: ref('clips', c.id),
      trackId: ref('tracks', c.trackId),
      startFrame: shift(c.startFrame),
      linkedGroupId: c.linkedGroupId === null ? null : ref('links', c.linkedGroupId),
      splitFromClipId: c.splitFromClipId === null ? null : ref('clips', c.splitFromClipId),
      compositionGroupId: group(c.compositionGroupId),
      origin: { ...placement.child, clipId: c.id },
    })),
  );
  d.linkedGroups.push(
    ...child.linkedGroups.map((g) => ({
      ...structuredClone(g),
      id: ref('links', g.id),
      clipIds: g.clipIds.map((id) => ref('clips', id)),
    })),
  );
  d.transitions.push(
    ...child.transitions.map((t) => ({
      ...structuredClone(t),
      id: ref('transitions', t.id),
      fromClipId: ref('clips', t.fromClipId),
      toClipId: ref('clips', t.toClipId),
    })),
  );
  d.markers.push(
    ...child.markers.map((m) => ({
      ...structuredClone(m),
      id: ref('markers', m.id),
      frame: shift(m.frame),
      endFrame: m.endFrame === null ? null : shift(m.endFrame),
    })),
  );
  d.ducking.push(
    ...child.ducking.map((r) => ({
      ...structuredClone(r),
      id: ref('ducking', r.id),
      dialogueSources: r.dialogueSources.map((e) => ({
        ...e,
        id: ref(e.kind === 'clip' ? 'clips' : 'tracks', e.id),
      })),
      destinations: r.destinations.map((e) => ({
        ...e,
        id: ref(e.kind === 'clip' ? 'clips' : 'tracks', e.id),
      })),
    })),
  );
  d.compositionGroups.push(
    ...child.compositionGroups.map((g) => ({
      ...structuredClone(g),
      id: ref('groups', g.id),
      offsetFrames: shift(g.offsetFrames),
      mapping: Object.fromEntries(
        Object.entries(g.mapping).flatMap(([k, pairs]) =>
          pairs ? [[k, pairs.map(([a, b]) => [a, ref(k as keyof typeof mapping, b)])]] : [],
        ),
      ) as Group['mapping'],
    })),
  );
  d.compositionGroups.push({
    id: groupId,
    offsetFrames: placement.destinationFrame,
    childAssemblyId: placement.child.assemblyId,
    childAssemblyRevision: placement.child.assemblyRevision,
    childTimelineId: placement.child.timelineId,
    childTimelineRevision: placement.child.timelineRevision,
    mapping,
  });
  return { document: validateTimelineDocument(d), groupId };
}

export function removeComposition(d: Document, g: Group): Document {
  const result = structuredClone(d);
  const items = compositionItems(d, g);
  for (const [key, kind] of [
    ['clips', 'clips'],
    ['tracks', 'tracks'],
    ['linkedGroups', 'links'],
    ['transitions', 'transitions'],
    ['markers', 'markers'],
    ['ducking', 'ducking'],
    ['compositionGroups', 'groups'],
  ] as const) {
    const ids = new Set((items[kind] as Array<{ id: string }>).map((v) => v.id));
    (result[key] as Array<{ id: string }>) = result[key].filter((v) => !ids.has(v.id));
  }
  cleanupAudioReferences(result);
  pruneCompositionMappings(result);
  return result;
}
