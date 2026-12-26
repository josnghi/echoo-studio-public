import { expect, it } from 'vitest';
import {
  FILM_BGM_REPEAT_LIMIT,
  planImportedAudio,
} from '../../packages/contracts/src/editor-import-audio';
import type { EditorLibraryImportedSourceView } from '../../packages/contracts/src/editor-import';
import { emptyEditorDocument } from '../helpers/editor';

it('places the complete music bed at 62 repeats and refuses the next repeat without truncation', () => {
  const document = emptyEditorDocument();
  document.output.fps = { num: 30, den: 1 };
  const source = {
    mediaKind: 'audio',
    archivedAt: null,
    probeStatus: 'supported',
    probe: {
      streams: [{ kind: 'audio', index: 0, endPTS: '48000', timebase: { num: 1, den: 48000 } }],
    },
  } as EditorLibraryImportedSourceView;
  const plan = (frames: bigint) => {
    let next = 0;
    return planImportedAudio({
      document,
      source,
      segmentId: 'segment',
      segmentRevision: 1,
      role: 'music',
      startFrame: 0n,
      timelineEnd: frames,
      bedFrames: frames,
      film: true,
      id: () => `item_${++next}`,
    });
  };
  expect(FILM_BGM_REPEAT_LIMIT).toBe(62);
  const placed = plan(1855n).operations.filter((op) => op.kind === 'insert');
  expect(placed).toHaveLength(62);
  expect(placed.at(-1)?.clip).toMatchObject({ startFrame: '1830', durationFrames: '25' });
  expect(() => plan(1861n)).toThrow(expect.objectContaining({ code: 'EDITOR_BGM_REPEAT_LIMIT' }));
});
