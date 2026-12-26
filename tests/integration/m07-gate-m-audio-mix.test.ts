import { describe, expect, it } from 'vitest';
import { commandFixture, coreDocument, setupOperations } from '../helpers/editor-commands';
import type { TimelineDocumentV1 } from '../../packages/contracts/src/studio-editor';

describe('Gate M durable pinned source handles', () => {
  it('rejects missing post-source handles atomically even when endpoint clips are byte-equivalent', async () => {
    const f = await commandFixture();
    try {
      const d = coreDocument(4);
      d.clips = [
        { ...d.clips[2]!, sourceInPTS: '336000', sourceOutPTS: '480000' },
        {
          ...d.clips[2]!,
          id: 'next',
          sourceInPTS: '4800',
          sourceOutPTS: '148800',
          startFrame: '90',
        },
      ];
      f.command(setupOperations(d));
      const transition = {
        id: 'fade',
        kind: 'audio_crossfade' as const,
        fromClipId: 'clip_2',
        toClipId: 'next',
        durationSamples: '4801',
        fromHandleSamples: '4801',
        toHandleSamples: '4801',
        curve: 'linear' as const,
      };
      const before = f.snapshot();
      expect(() => f.command([{ kind: 'setTransition', transition }])).toThrowError(
        expect.objectContaining({ code: 'EDITOR_HANDLE_TOO_SHORT' }),
      );
      expect(f.snapshot()).toEqual(before);
      f.command([
        {
          kind: 'trim',
          clipId: 'clip_2',
          edge: 'out',
          sourceInPTS: '336000',
          sourceOutPTS: '475200',
          rippleTrackIds: ['track_2'],
        },
      ]);
      f.command([{ kind: 'setTransition', transition }]);
      const head = f.head();
      expect((head.data.document as TimelineDocumentV1).transitions).toEqual([transition]);
      f.command([{ kind: 'removeTransition', transitionId: transition.id }]);
      expect((f.head().data.document as TimelineDocumentV1).transitions).toEqual([]);
      f.command([{ kind: 'undo' }]);
      expect((f.head().data.document as TimelineDocumentV1).transitions).toEqual([transition]);
    } finally {
      f.close();
    }
  });
});
