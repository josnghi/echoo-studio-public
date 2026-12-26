import {
  EditorError,
  type EditorOperation,
  type TimelineDocumentV1,
} from '../../contracts/src/studio-editor';
import { compositionItems } from './editor-composition';
import { checkedEditorTime, editorTime, timelineExtent } from './editor';
import { shiftReservedMarkers } from './editor-reservations';

type Document = TimelineDocumentV1;
type Scope = NonNullable<Extract<EditorOperation, { kind: 'updateFromShot' }>['ripple']>;

/** D-213: replace the whole own layout; only foreign intersections obstruct scoped tracks.
 * The caller removes the old composition and inserts the new pin in the same simulation/transaction. */
export function rippleCompositionUpdate(
  document: Document,
  group: Document['compositionGroups'][number],
  offset: string,
  newExtent: bigint,
  scope: Scope,
): Document {
  const d = structuredClone(document);
  const items = compositionItems(d, group);
  const own = (items.clips as Document['clips']).filter((c) => !c.archived);
  const ownReservations = (items.markers as Document['markers']).filter(
    (m) => !m.archived && m.reservesTime,
  );
  const start = editorTime(offset);
  const finish = timelineExtent({
    ...d,
    clips: own,
    markers: items.markers as Document['markers'],
  });
  const delta = newExtent - (finish - start);
  const ownIds = new Set(own.map((c) => c.id));
  const later = d.clips.filter(
    (c) => !c.archived && !ownIds.has(c.id) && editorTime(c.startFrame) >= finish,
  );
  const affected = [...own, ...later];
  const fail = (): never => {
    throw new EditorError('EDITOR_RIPPLE_SCOPE_REQUIRED');
  };
  if (
    (!own.length && !ownReservations.length) ||
    new Set(scope.rippleTrackIds).size !== scope.rippleTrackIds.length ||
    affected.some((c) => !scope.rippleTrackIds.includes(c.trackId))
  )
    fail();
  const end = (c: Document['clips'][number]) =>
    editorTime(c.startFrame) + editorTime(c.durationFrames);
  for (const id of scope.rippleTrackIds) {
    const track = d.tracks.find((t) => t.id === id && !t.archived);
    if (!track) throw new EditorError('EDITOR_RIPPLE_SCOPE_REQUIRED');
    if (track.locked) throw new EditorError('EDITOR_TRACK_LOCKED');
    const intersections = d.clips.filter(
      (c) => !c.archived && c.trackId === id && editorTime(c.startFrame) < finish && end(c) > start,
    );
    if (intersections.some((c) => !ownIds.has(c.id))) fail();
  }
  const affectedIds = new Set(affected.map((c) => c.id));
  if (
    new Set(scope.linkedClipIds).size !== scope.linkedClipIds.length ||
    scope.linkedClipIds.length !== affectedIds.size ||
    scope.linkedClipIds.some((id) => !affectedIds.has(id))
  )
    fail();
  for (const c of affected) {
    if (c.locked) throw new EditorError('EDITOR_TRACK_LOCKED');
    if (
      c.linkedGroupId &&
      d.linkedGroups
        .find((g) => g.id === c.linkedGroupId)
        ?.clipIds.some((id) => !affectedIds.has(id))
    )
      fail();
  }
  shiftReservedMarkers(
    d,
    finish,
    delta,
    scope.reservedMarkerIds,
    start,
    new Set(ownReservations.map((m) => m.id)),
  );
  for (const c of later) {
    c.startFrame = checkedEditorTime(editorTime(c.startFrame) + delta).toString();
    c.revision++;
  }
  return d;
}
