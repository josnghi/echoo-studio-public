import type { EditorOperation, FilmDocumentV1 } from './studio-editor';
/** Operation envelope builder shared by the UI and application. Film operations close the lane. */
export function removeFilmBlock(
  item: FilmDocumentV1['refs'][number] | FilmDocumentV1['markers'][number],
): EditorOperation[] {
  return 'refId' in item
    ? [{ kind: 'removeSceneRef', refId: item.refId }]
    : [{ kind: 'archiveMarker', markerId: item.id, expectedItemRevision: item.revision }];
}
