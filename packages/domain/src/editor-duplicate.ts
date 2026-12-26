import { EditorError, type TimelineDocumentV1 } from '../../contracts/src/studio-editor';
import { validateEditorCoreDocument } from './editor-commands';

/** Internal identities are remapped; immutable source/child pins remain external identities. */
export function duplicateAssemblyDocument(
  source: TimelineDocumentV1,
  allocate: (kind: string, id: string) => string,
): TimelineDocumentV1 {
  const d = structuredClone(source);
  const items = {
    tracks: d.tracks,
    clips: d.clips,
    links: d.linkedGroups,
    transitions: d.transitions,
    markers: d.markers,
    ducking: d.ducking,
    groups: d.compositionGroups,
  };
  type Kind = keyof typeof items;
  const mapping = new Map<string, string>();
  for (const [kind, values] of Object.entries(items))
    for (const item of values) mapping.set(`${kind}:${item.id}`, allocate(kind, item.id));
  // Retired split identities are part of lineage even when no longer an item in the head.
  for (const c of d.clips)
    if (c.splitFromClipId && !mapping.has(`clips:${c.splitFromClipId}`))
      mapping.set(`clips:${c.splitFromClipId}`, allocate('clips', c.splitFromClipId));
  const ref = (kind: Kind, id: string): string => {
    const value = mapping.get(`${kind}:${id}`);
    if (!value) throw new EditorError('EDITOR_TRACK_MAP_INVALID', [kind, id]);
    return value;
  };
  const group = (id: string | null) => (id === null ? null : ref('groups', id));
  for (const c of d.clips) {
    c.id = ref('clips', c.id);
    c.trackId = ref('tracks', c.trackId);
    c.linkedGroupId = c.linkedGroupId === null ? null : ref('links', c.linkedGroupId);
    c.splitFromClipId = c.splitFromClipId === null ? null : ref('clips', c.splitFromClipId);
    c.compositionGroupId = group(c.compositionGroupId);
  }
  for (const t of d.tracks) {
    t.id = ref('tracks', t.id);
    t.compositionGroupId = group(t.compositionGroupId);
  }
  for (const g of d.linkedGroups) {
    g.id = ref('links', g.id);
    g.clipIds = g.clipIds.map((id) => ref('clips', id));
  }
  for (const t of d.transitions) {
    t.id = ref('transitions', t.id);
    t.fromClipId = ref('clips', t.fromClipId);
    t.toClipId = ref('clips', t.toClipId);
  }
  for (const m of d.markers) m.id = ref('markers', m.id);
  for (const r of d.ducking) {
    r.id = ref('ducking', r.id);
    for (const e of [...r.dialogueSources, ...r.destinations])
      e.id = ref(e.kind === 'clip' ? 'clips' : 'tracks', e.id);
  }
  for (const g of d.compositionGroups) {
    g.id = ref('groups', g.id);
    for (const [kind, pairs] of Object.entries(g.mapping))
      for (const pair of pairs ?? []) pair[1] = ref(kind as Kind, pair[1]);
  }
  return validateEditorCoreDocument(d);
}
