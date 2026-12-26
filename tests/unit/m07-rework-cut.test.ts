import { describe, expect, it } from 'vitest';
import { duplicateAssemblyDocument } from '../../packages/domain/src/editor-duplicate';
import {
  reorderShotCut,
  shotCutClips,
  shotCutTrack,
} from '../../packages/contracts/src/editor-shot-cut';
import { simulateEditorCommands } from '../../packages/domain/src/editor-commands';
import { emptyEditorDocument, multitrackEditorDocument } from '../helpers/editor';
describe('faithful duplicate identity remap', () => {
  it('deep-compares every field modulo internal IDs, retaining external pins and profiles', () => {
    const source = multitrackEditorDocument(8);
    source.clips[0]!.fit = {
      mode: 'crop',
      crop: { x: 0.1, y: 0.2, width: 0.8, height: 0.6 },
      background: '#203040',
    };
    source.clips[2]!.gainDb = -7;
    source.clips[1]!.locked = true;
    source.tracks[1]!.enabled = false;
    source.clips[4]!.splitFromClipId = 'retired_video';
    source.compositionGroups[0]!.mapping.clips = [['child_clip', 'clip_0']];
    source.compositionGroups[0]!.mapping.tracks = [['child_track', 'track_0']];
    source.clips[0]!.compositionGroupId = 'composition';
    source.tracks[0]!.compositionGroupId = 'composition';
    const before = structuredClone(source),
      inverse = new Map<string, string>();
    const copy = duplicateAssemblyDocument(source, (kind, id) => {
      const next = kind + '__' + id;
      inverse.set(next, id);
      return next;
    });
    const restore = (v: unknown): unknown =>
      typeof v === 'string'
        ? (inverse.get(v) ?? v)
        : Array.isArray(v)
          ? v.map(restore)
          : v && typeof v === 'object'
            ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, restore(x)]))
            : v;
    expect(copy).not.toEqual(source);
    expect(restore(copy)).toEqual(source);
    expect(source).toEqual(before);
    expect(copy.clips[0]).toMatchObject({ segmentId: 'segment_video', segmentRevision: 1 });
    expect(copy.compositionGroups[0]).toMatchObject({
      childAssemblyId: 'assembly_child',
      childTimelineRevision: 1,
      mapping: { clips: [['child_clip', 'clips__clip_0']] },
    });
  });
  it('throws on an unmapped internal reference, rather than leaving a dangling old ID', () => {
    const d = multitrackEditorDocument(8);
    d.ducking[0]!.destinations[0]!.id = 'missing_track';
    expect(() => duplicateAssemblyDocument(d, (_kind, id) => 'new_' + id)).toThrowError(
      expect.objectContaining({
        code: 'EDITOR_TRACK_MAP_INVALID',
        affectedIds: ['tracks', 'missing_track'],
      }),
    );
  });
});
describe('shared shot layout and reorder', () => {
  it('builds linked AV and silent clips, then atomically butt-joins every linked lane', () => {
    const d = emptyEditorDocument();
    d.tracks = [shotCutTrack('v', 'video', 0), shotCutTrack('a', 'audio', 1)];
    for (let i = 0; i < 3; i++)
      d.clips.push(
        ...shotCutClips({
          segmentId: 'segment_video',
          segmentRevision: 2,
          inPTS: '30',
          outPTS: '120',
          timebase: { num: 1, den: 30 },
          fps: d.output.fps,
          startFrame: String(i * 90),
          videoTrackId: 'v',
          audioTrackId: 'a',
          streams: [
            { index: 0, kind: 'video' },
            ...(i === 1 ? [] : [{ index: 1, kind: 'audio' as const }]),
          ],
          ids: { video: 'v' + i, audio: 'a' + i, link: 'link' + i },
        }),
      );
    d.linkedGroups = [0, 2].map((i) => ({ id: 'link' + i, clipIds: ['v' + i, 'a' + i] }));
    const op = reorderShotCut(d, ['v2', 'v1', 'v0']);
    const next = simulateEditorCommands(
      d,
      [op],
      () => ({ num: 1, den: 30 }),
      () => {
        throw Error('no allocation');
      },
    ).document;
    expect(next.clips.find((c) => c.id === 'v2')?.startFrame).toBe('0');
    expect(next.clips.find((c) => c.id === 'a2')?.startFrame).toBe('0');
    expect(next.clips.find((c) => c.id === 'v1')?.startFrame).toBe('90');
    expect(next.clips.find((c) => c.id === 'v0')?.startFrame).toBe('180');
    expect(next.clips.find((c) => c.id === 'a0')?.startFrame).toBe('180');
    expect(
      next.clips.every(
        (c) => c.segmentRevision === 2 && c.sourceInPTS === '30' && c.sourceOutPTS === '120',
      ),
    ).toBe(true);
    expect(() => reorderShotCut(d, ['v0', 'v0', 'v1'])).toThrowError(
      expect.objectContaining({ code: 'EDITOR_ORDER_INVALID' }),
    );
    expect(() => reorderShotCut(d, ['v0'])).toThrowError(
      expect.objectContaining({ code: 'EDITOR_ORDER_INVALID' }),
    );
  });
});
