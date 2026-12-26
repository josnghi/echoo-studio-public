import { describe, expect, it } from 'vitest';
import { simulateEditorCommands } from '../../packages/domain/src/editor-commands';
import { p9LinkedDocument, p9Timebase } from '../helpers/p9-linked-av';
import type { EditorOperation } from '../../packages/contracts/src/studio-editor';

const replace: EditorOperation = {
  kind: 'replaceTake',
  clipId: 'clip_0',
  segmentId: 'take_new',
  segmentRevision: 1,
  sourceInPTS: '90000',
  preservePositionAndDuration: true,
};
const allocate = (id: string) => id;
function simulate(doc = p9LinkedDocument(), audio = true, endSeconds = 10) {
  return simulateEditorCommands(doc, [replace], p9Timebase, allocate, (member) => ({
    inPTS: '0',
    outPTS: String(p9Timebase(member).den * endSeconds),
    timebase: p9Timebase(member),
    streams: audio ? [0, 1] : [0],
  })).document;
}
describe('P9 group-atomic replaceTake', () => {
  it('validates the audio partner transition handles before changing either member', () => {
    const doc = p9LinkedDocument(),
      audio = doc.clips[1]!;
    doc.clips.push({
      ...structuredClone(audio),
      id: 'following_audio',
      linkedGroupId: null,
      startFrame: '192',
    });
    doc.transitions.push({
      id: 'audio_join',
      kind: 'audio_crossfade',
      fromClipId: audio.id,
      toClipId: 'following_audio',
      durationSamples: '4800',
      fromHandleSamples: '4800',
      toHandleSamples: '4800',
      curve: 'equal_power',
    });
    const before = structuredClone(doc);
    expect(() =>
      simulateEditorCommands(doc, [replace], p9Timebase, allocate, (member) => ({
        inPTS: '0',
        outPTS: String(p9Timebase(member).den * (member.id === audio.id ? 9 : 10)),
        timebase: p9Timebase(member),
        streams: [0, 1],
      })),
    ).toThrowError(expect.objectContaining({ code: 'EDITOR_REPLACEMENT_TOO_SHORT' }));
    expect(doc).toEqual(before);
  });
  it('honors an audio partner track lock', () => {
    const doc = p9LinkedDocument();
    doc.tracks.find((t) => t.id === 'track_2')!.locked = true;
    const before = structuredClone(doc);
    expect(() => simulate(doc)).toThrowError(
      expect.objectContaining({ code: 'EDITOR_TRACK_LOCKED' }),
    );
    expect(doc).toEqual(before);
  });
  it('refuses an unresolved linked group by name', () => {
    const doc = p9LinkedDocument();
    doc.linkedGroups = [];
    expect(() => simulate(doc)).toThrowError(
      expect.objectContaining({ code: 'EDITOR_LINKED_GROUP_DIVERGED' }),
    );
  });
  it('moves both native-clock members to the same real-time span and preserves group metadata', () => {
    const before = p9LinkedDocument(),
      after = simulate(before);
    expect(
      after.clips.map((c) => [
        c.segmentId,
        c.sourceInPTS,
        c.sourceOutPTS,
        c.startFrame,
        c.durationFrames,
      ]),
    ).toEqual([
      ['take_new', '90000', '810000', '0', '192'],
      ['take_new', '48000', '432000', '0', '192'],
    ]);
    expect(after.linkedGroups).toEqual(before.linkedGroups);
    expect(before).toEqual(p9LinkedDocument());
  });
  it('refuses a replacement missing original audio without mutating the document', () => {
    const doc = p9LinkedDocument(),
      before = structuredClone(doc);
    expect(() => simulate(doc, false)).toThrowError(
      expect.objectContaining({ code: 'EDITOR_SOURCE_UNAVAILABLE' }),
    );
    expect(doc).toEqual(before);
  });
  it('refuses one-tick drift with the distinct linked refusal and no mutation', () => {
    const doc = p9LinkedDocument();
    doc.clips[1]!.sourceInPTS = '1';
    const before = structuredClone(doc);
    expect(() => simulate(doc)).toThrowError(
      expect.objectContaining({ code: 'EDITOR_LINKED_GROUP_DIVERGED' }),
    );
    expect(doc).toEqual(before);
  });
  it('retains unlinked baseline replacement behavior', () => {
    const doc = p9LinkedDocument();
    doc.clips = [doc.clips[0]!];
    doc.clips[0]!.linkedGroupId = null;
    doc.linkedGroups = [];
    const expected = structuredClone(doc);
    Object.assign(expected.clips[0]!, {
      segmentId: 'take_new',
      sourceInPTS: '90000',
      sourceOutPTS: '810000',
      revision: 2,
    });
    expect(simulate(doc)).toEqual(expected);
  });
  it('keeps group trim aligned across native clocks', () => {
    const doc = p9LinkedDocument();
    const after = simulateEditorCommands(
      doc,
      [
        {
          kind: 'trim',
          clipId: 'clip_0',
          edge: 'in',
          sourceInPTS: '45000',
          sourceOutPTS: '720000',
          rippleTrackIds: [],
        },
      ],
      p9Timebase,
      allocate,
    ).document;
    expect(after.clips.map((c) => [c.sourceInPTS, c.startFrame, c.durationFrames])).toEqual([
      ['45000', '12', '180'],
      ['24000', '12', '180'],
    ]);
  });
});
