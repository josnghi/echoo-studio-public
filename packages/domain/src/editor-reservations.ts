import { EditorError, type TimelineDocumentV1 } from '../../contracts/src/studio-editor';
import { activeReservedRanges, checkedEditorTime, editorTime } from './editor';

/** Explicit reservation scope shared by update ripple and rippleDelete. Never discovers scope
 * on behalf of the client. Existing ripple commands without a marker scope must refuse. */
export function shiftReservedMarkers(
  d: TimelineDocumentV1,
  from: bigint,
  delta: bigint,
  ids: string[] = [],
  intervalStart = from,
  excludedIds: ReadonlySet<string> = new Set(),
): void {
  // Whole-group update replaces its own reservations instead of shifting them.
  const reserved = activeReservedRanges(d).filter((m) => !excludedIds.has(m.id));
  const later = reserved.filter((m) => editorTime(m.frame) >= from);
  if (
    new Set(ids).size !== ids.length ||
    later.length !== ids.length ||
    ids.some((id) => !later.some((m) => m.id === id)) ||
    reserved.some((m) => editorTime(m.frame) < from && editorTime(m.endFrame) > intervalStart)
  )
    throw new EditorError('EDITOR_RIPPLE_SCOPE_REQUIRED');
  for (const m of later) {
    m.frame = checkedEditorTime(editorTime(m.frame) + delta).toString();
    m.endFrame = checkedEditorTime(editorTime(m.endFrame) + delta).toString();
    m.revision++;
  }
}
