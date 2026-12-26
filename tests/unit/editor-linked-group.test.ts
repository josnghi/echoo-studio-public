import { describe, expect, it } from 'vitest';
import { linkedGroupAlignment } from '../../packages/domain/src/editor-linked-group';
import { p9LinkedDocument, p9Timebase } from '../helpers/p9-linked-av';

describe('P9 exact linked-group alignment', () => {
  it('aligns 90 kHz picture and 48 kHz original audio in rational real time', () => {
    const doc = p9LinkedDocument(),
      before = structuredClone(doc);
    expect(linkedGroupAlignment(doc, 'clip_0', p9Timebase)).toEqual({
      state: 'aligned',
      members: doc.clips,
    });
    expect(doc).toEqual(before);
  });
  it.each(['sourceInPTS', 'sourceOutPTS', 'startFrame', 'durationFrames'] as const)(
    'rejects one tick/frame drift in %s',
    (field) => {
      const doc = p9LinkedDocument();
      doc.clips[1]![field] = String(BigInt(doc.clips[1]![field]) + 1n);
      expect(linkedGroupAlignment(doc, 'clip_0', p9Timebase).state).toBe('diverged');
    },
  );
  it('does not mistake equal raw mixed-clock PTS for equal time', () => {
    const doc = p9LinkedDocument();
    doc.clips[1]!.sourceOutPTS = doc.clips[0]!.sourceOutPTS;
    expect(linkedGroupAlignment(doc, 'clip_0', p9Timebase).state).toBe('diverged');
  });
  it.each(['missing', 'duplicate', 'dangling', 'clock'] as const)(
    'refuses unresolved %s metadata',
    (mode) => {
      const doc = p9LinkedDocument();
      if (mode === 'missing') doc.clips.pop();
      if (mode === 'duplicate') doc.linkedGroups.push(structuredClone(doc.linkedGroups[0]!));
      if (mode === 'dangling') doc.linkedGroups[0]!.clipIds.pop();
      expect(
        linkedGroupAlignment(doc, 'clip_0', (c) => (mode === 'clock' ? undefined : p9Timebase(c)))
          .state,
      ).toBe('unresolved');
    },
  );
  it.each(['segment', 'revision', 'speed', 'composition'] as const)(
    'refuses divergent %s metadata',
    (mode) => {
      const doc = p9LinkedDocument(),
        audio = doc.clips[1]!;
      if (mode === 'segment') audio.segmentId = 'other';
      if (mode === 'revision') audio.segmentRevision++;
      if (mode === 'speed') audio.speed.num = 2;
      if (mode === 'composition') audio.compositionGroupId = 'composed';
      expect(linkedGroupAlignment(doc, 'clip_0', p9Timebase).state).toBe('diverged');
    },
  );
  it('keeps unlinked clips single', () => {
    const doc = p9LinkedDocument();
    doc.linkedGroups = [];
    doc.clips[0]!.linkedGroupId = null;
    expect(linkedGroupAlignment(doc, 'clip_0', p9Timebase)).toEqual({ state: 'single' });
  });
});
