import { describe, expect, it } from 'vitest';
import {
  filmDocumentV1Schema,
  timelineDocumentV1Schema,
  type FilmDocumentV1,
  type EditorAssemblyPin,
} from '../../packages/contracts/src/studio-editor';
import {
  applyFilmOperations,
  validateFilmDocument,
  filmSpans,
  filmPreviewDifferences,
  filmPreviewItems,
} from '../../packages/domain/src/editor-film';
import { renderFrameSample } from '../../packages/domain/src/editor';
import { emptyEditorDocument } from '../helpers/editor';
import { coreDocument } from '../helpers/editor-commands';

const p = (id = 'scene', revision = 1): EditorAssemblyPin => ({
  assemblyId: `a_${id}`,
  assemblyRevision: 1,
  timelineId: id,
  timelineRevision: revision,
});
const empty = (): FilmDocumentV1 => ({
  schemaVersion: 1,
  documentKind: 'film',
  output: emptyEditorDocument().output,
  refs: [],
  tracks: [],
  clips: [],
  linkedGroups: [],
  markers: [],
  ducking: [],
});
const scene = (frames = '30', fps = 30) => {
  const d = coreDocument(1);
  d.output.fps = { num: fps, den: 1 };
  d.clips[0]!.durationFrames = frames;
  d.clips[0]!.sourceOutPTS = frames;
  return d;
};
const apply = (
  d: FilmDocumentV1,
  ops: Parameters<typeof applyFilmOperations>[1],
  resolve: Parameters<typeof applyFilmOperations>[2] = () => scene(),
) =>
  applyFilmOperations(
    d,
    ops,
    resolve,
    () => ({ num: 1, den: 48000 }),
    (id, i, s) => `${id}_${i}_${s}`,
  );
describe('M07 Film pure document/time/commands (4-i)', () => {
  it('preview tiles Scene time once even across existing overlapping video buses', () => {
    const d = empty(),
      child = coreDocument(2);
    d.refs = [{ refId: 'scene', pin: p(), startFrame: '0' }];
    const items = filmPreviewItems(
      d,
      () => child,
      (pin, c) => ({ assetId: `${pin.timelineId}_${c.id}`, startSeconds: 0 }),
    );
    expect(items.map((i) => i.clipId)).toEqual(['clip_1']);
    expect(items.reduce((n, i) => n + i.end - i.start, 0)).toBe(3);
    child.clips[1]!.startFrame = '30';
    child.clips[1]!.durationFrames = '30';
    child.clips[1]!.sourceOutPTS = '30';
    const partial = filmPreviewItems(
      d,
      () => child,
      (pin, c) => ({ assetId: `${pin.timelineId}_${c.id}`, startSeconds: 0 }),
    );
    expect(partial.map((i) => i.clipId)).toEqual(['clip_0', 'clip_1', 'clip_0']);
    expect(partial.reduce((n, i) => n + i.end - i.start, 0)).toBe(3);
  });
  it('keeps the existing strict timeline schema unchanged and refuses unknown Film fields', () => {
    expect(timelineDocumentV1Schema.safeParse(emptyEditorDocument()).success).toBe(true);
    expect(timelineDocumentV1Schema.safeParse(empty()).success).toBe(false);
    expect(filmDocumentV1Schema.safeParse(empty()).success).toBe(true);
    const result = filmDocumentV1Schema.safeParse({ ...empty(), transitions: [] });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.issues[0]!.code).toBe('unrecognized_keys');
  });
  it('accepts exactly 2,000 refs as a document and refuses 2,001 without reducing the cap', () => {
    const d = empty();
    d.refs = Array.from({ length: 2000 }, (_, i) => ({
      refId: `ref_${i}`,
      pin: p(String(i)),
      startFrame: String(i * 30),
    }));
    const started = performance.now();
    const valid = validateFilmDocument(d, () => scene());
    console.log(
      'FILM_DOCUMENT_CAP',
      JSON.stringify({
        refs: valid.refs.length,
        bytes: Buffer.byteLength(JSON.stringify(valid)),
        validationMs: performance.now() - started,
      }),
    );
    expect(valid.refs).toHaveLength(2000);
    d.refs.push({ refId: 'over', pin: p('over'), startFrame: '60000' });
    expect(() => validateFilmDocument(d, () => scene())).toThrow('EDITOR_DOCUMENT_LIMIT');
  });
  for (const fps of [24, 25, 30, 50, 60]) {
    it(`tiles 300 spans and exact additive sample boundaries at ${fps}/1`, () => {
      const d = empty();
      d.output.fps.num = fps;
      d.refs = Array.from({ length: 300 }, (_, i) => ({
        refId: `r${i}`,
        pin: p(String(i)),
        startFrame: String(i * fps),
      }));
      const resolve = () => scene(String(fps), fps);
      expect(validateFilmDocument(d, resolve).refs).toHaveLength(300);
      const spans = filmSpans(d, resolve);
      expect(spans).toHaveLength(300);
      for (const [i, s] of spans.entries()) {
        expect(s.startFrame).toBe(String(i * fps));
        expect(s.endFrame).toBe(String((i + 1) * fps));
        for (const n of [1, 7, fps])
          expect(
            BigInt(renderFrameSample(s.startFrame, 48000, fps, 1)) +
              BigInt(renderFrameSample(String(n), 48000, fps, 1)),
          ).toBe(BigInt(renderFrameSample(String(i * fps + n), 48000, fps, 1)));
      }
    });
    it(`rejects mismatching profile fields at ${fps}/1`, () => {
      const d = empty();
      d.output.fps.num = fps;
      d.refs = [{ refId: 'r', pin: p(), startFrame: '0' }];
      const good = scene('30', fps);
      expect(validateFilmDocument(d, () => good).refs).toHaveLength(1);
      for (const [key, value] of [
        ['width', 1920],
        ['height', 1080],
        ['sampleRate', 44100],
        ['fps', { num: fps + 1, den: 1 }],
        ['fitPolicy', 'crop'],
      ] as const) {
        try {
          validateFilmDocument(d, () => ({ ...good, output: { ...good.output, [key]: value } }));
          throw new Error('expected conflict');
        } catch (e) {
          expect(e).toMatchObject({ code: 'EDITOR_PROFILE_CONFLICT', affectedIds: [key] });
        }
      }
    });
  }
  it('refuses Film video tracks and clips, overlap, duplicate refs and unordered refs with specific codes', () => {
    const d = empty(),
      child = scene();
    expect(validateFilmDocument(d, () => child).refs).toEqual([]);
    expect(() => validateFilmDocument({ ...d, tracks: child.tracks }, () => child)).toThrow(
      'EDITOR_FEATURE_UNSUPPORTED',
    );
    const refs = [
      { refId: 'a', pin: p(), startFrame: '0' },
      { refId: 'b', pin: p(), startFrame: '15' },
    ];
    expect(() => validateFilmDocument({ ...d, refs }, () => child)).toThrow('EDITOR_OVERLAP');
    expect(() => validateFilmDocument({ ...d, refs: [refs[0]!, refs[0]!] }, () => child)).toThrow(
      'EDITOR_DOCUMENT_INVALID',
    );
    expect(() => validateFilmDocument({ ...d, refs: [refs[1]!, refs[0]!] }, () => child)).toThrow(
      'EDITOR_ORDER_INVALID',
    );
  });
  it('update pin ripples only Scene lane including placeholders, reports overlap changes, and never moves Film clips', () => {
    const d = empty(),
      audio = coreDocument(3);
    const track = audio.tracks.find((t) => t.kind === 'audio')!;
    const clip = audio.clips.find((c) => c.lanes.includes('audio') && !c.lanes.includes('video'))!;
    d.tracks = [track];
    d.clips = [{ ...clip, startFrame: '30', durationFrames: '30', sourceOutPTS: '48000' }];
    d.refs = [
      { refId: 'a', pin: p('a'), startFrame: '0' },
      { refId: 'b', pin: p('b'), startFrame: '30' },
    ];
    d.markers = [
      {
        id: 'hold',
        revision: 1,
        archived: false,
        frame: '60',
        endFrame: '90',
        category: 'edit',
        label: 'hold',
        reservesTime: true,
        provisional: true,
      },
    ];
    const resolver = (pin: EditorAssemblyPin) => scene(pin.timelineRevision === 2 ? '60' : '30');
    const result = apply(
      d,
      [{ kind: 'updateSceneRefPin', refId: 'a', oldPin: p('a'), newPin: p('a', 2) }],
      resolver,
    );
    expect(result.document.clips).toEqual(d.clips);
    expect(result.filmClipsMoved).toEqual([]);
    expect(result.overlapChanged).toEqual([clip.id]);
    expect(result.document.refs[1]!.startFrame).toBe('60');
    expect(result.document.markers[0]).toMatchObject({ frame: '90', endFrame: '120' });
    expect(() =>
      apply(
        d,
        [{ kind: 'updateSceneRefPin', refId: 'a', oldPin: p('a', 2), newPin: p('a') }],
        resolver,
      ),
    ).toThrow('EDITOR_COMPOSITION_CONFLICT');
    expect(() =>
      apply(
        d,
        [{ kind: 'updateSceneRefPin', refId: 'a', oldPin: p('a'), newPin: p('b') }],
        resolver,
      ),
    ).toThrow('EDITOR_COMPOSITION_CONFLICT');
  });
  it('allows Film music across a Scene placeholder and never includes it as an audible preview source', () => {
    const d = empty(),
      audio = coreDocument(3),
      track = audio.tracks.find((t) => t.kind === 'audio')!,
      clip = audio.clips.find((c) => c.lanes.includes('audio') && !c.lanes.includes('video'))!;
    d.tracks = [track];
    d.clips = [clip];
    d.markers = [
      {
        id: 'hold',
        revision: 1,
        archived: false,
        frame: '0',
        endFrame: '60',
        category: 'edit',
        label: 'hold',
        reservesTime: true,
        provisional: true,
      },
    ];
    expect(validateFilmDocument(d, () => scene()).clips).toHaveLength(1);
    expect(
      filmPreviewItems(
        d,
        () => scene(),
        () => ({ assetId: 'should_never_play', startSeconds: 0 }),
      ).every((i) => i.assetId === null),
    ).toBe(true);
    expect(filmPreviewDifferences(d, () => scene()).map((v) => v.kind)).toEqual(
      expect.arrayContaining(['film_audio', 'placeholders', 'limiter']),
    );
  });
});
