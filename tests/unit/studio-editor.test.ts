import { describe, expect, it } from 'vitest';
import { EDITOR_LIMITS } from '../../packages/contracts/src/studio-editor';
import {
  assertEditorCreationFeatures,
  checkedEditorTime,
  convertEditorTicks,
  editorTime,
  SQLITE_MAX,
  validateEditorProbe,
  validateEditorRange,
  validateTimelineDocument,
} from '../../packages/domain/src/editor';
import {
  editorFixtureProbe,
  emptyEditorDocument,
  multitrackEditorDocument,
} from '../helpers/editor';

describe('editor exact time and frozen multitrack contracts', () => {
  it('preserves signed origins and full SQLite integer precision without rounding', () => {
    expect(editorTime('-9223372036854775808', true)).toBe(-SQLITE_MAX - 1n);
    expect(editorTime(SQLITE_MAX.toString())).toBe(SQLITE_MAX);
    expect(() => editorTime('9223372036854775808')).toThrowError('EDITOR_TIME_OVERFLOW');
    expect(() => editorTime('-1')).toThrowError('EDITOR_RANGE_INVALID');
    expect(() => editorTime('1.5')).toThrowError('EDITOR_RANGE_INVALID');
    expect(() => checkedEditorTime(SQLITE_MAX + 1n)).toThrowError('EDITOR_TIME_OVERFLOW');
    expect(convertEditorTicks('30000', { num: 1, den: 30000 }, { num: 1, den: 30 })).toBe('30');
    expect(() => convertEditorTicks('1', { num: 1, den: 30000 }, { num: 1, den: 30 })).toThrowError(
      'EDITOR_RANGE_INVALID',
    );
    expect(() =>
      convertEditorTicks(SQLITE_MAX.toString(), { num: 2, den: 1 }, { num: 1, den: 1 }),
    ).toThrowError('EDITOR_TIME_OVERFLOW');
  });
  it('requires verified source boundaries and selected streams', () => {
    const p = editorFixtureProbe();
    const mixed = editorFixtureProbe();
    mixed.streams.push({
      ...editorFixtureProbe('audio').streams[0]!,
      index: 1,
      originPTS: '-48000',
    });
    expect(() =>
      validateEditorRange(
        { inPTS: '1', outPTS: '90', timebase: { num: 1, den: 30 }, streams: [0, 1] },
        mixed,
      ),
    ).not.toThrow();
    expect(() =>
      validateEditorRange(
        { inPTS: '1', outPTS: '90', timebase: { num: 1, den: 30 }, streams: [0] },
        p,
      ),
    ).not.toThrow();
    for (const change of [
      { outPTS: '301' },
      { outPTS: '1' },
      { streams: [1] },
      { timebase: { num: 1, den: 29 } },
    ])
      expect(() =>
        validateEditorRange(
          { inPTS: '1', outPTS: '90', timebase: { num: 1, den: 30 }, streams: [0], ...change },
          p,
        ),
      ).toThrowError(change.streams ? 'EDITOR_SOURCE_UNAVAILABLE' : 'EDITOR_RANGE_INVALID');
    p.streams[0]!.framePTS = ['0', '2'];
    expect(() =>
      validateEditorRange(
        { inPTS: '1', outPTS: '2', timebase: { num: 1, den: 30 }, streams: [0] },
        p,
      ),
    ).toThrowError('EDITOR_RANGE_INVALID');
    p.streams[0]!.originPTS = '-9223372036854775809';
    expect(() => validateEditorProbe(p)).toThrowError('EDITOR_TIME_OVERFLOW');
  });
  it('round-trips multitrack video, audio-only, links, roles, mixes, ducking and typed transitions exactly', () => {
    const d = multitrackEditorDocument();
    expect(validateTimelineDocument(JSON.parse(JSON.stringify(d)))).toEqual(d);
    expect(() =>
      assertEditorCreationFeatures(validateTimelineDocument(emptyEditorDocument())),
    ).not.toThrow();
    expect(() => assertEditorCreationFeatures(d)).toThrowError('EDITOR_FEATURE_UNSUPPORTED');
    d.clips[0]!.speed = { num: 2, den: 1 };
    expect(validateTimelineDocument(d).clips[0]!.speed).toEqual({ num: 2, den: 1 });
    expect(() => assertEditorCreationFeatures(d)).toThrowError('EDITOR_FEATURE_UNSUPPORTED');
  });
  it('refuses malformed and overflowing documents, invalid references and mix routes', () => {
    expect(() => validateTimelineDocument({ ...emptyEditorDocument(), extra: true })).toThrowError(
      'EDITOR_DOCUMENT_INVALID',
    );
    const mutations: Array<[(d: ReturnType<typeof multitrackEditorDocument>) => void, string]> = [
      [
        (d) => {
          d.clips[0]!.trackId = 'missing';
        },
        'EDITOR_DOCUMENT_INVALID',
      ],
      [
        (d) => {
          d.clips[0]!.startFrame = SQLITE_MAX.toString();
        },
        'EDITOR_TIME_OVERFLOW',
      ],
      [
        (d) => {
          d.clips[0]!.gainDb = 1;
        },
        'EDITOR_NO_AUDIO',
      ],
      [
        (d) => {
          d.clips[0]!.fit.crop.x = 0.5;
        },
        'EDITOR_GEOMETRY_INVALID',
      ],
      [
        (d) => {
          d.clips[2]!.fades.in = { length: '144001', unit: 'samples', curve: 'linear' };
        },
        'EDITOR_FADE_INVALID',
      ],
      [
        (d) => {
          d.ducking[0]!.dialogueSources[0]!.id = 'track_3';
        },
        'EDITOR_MIX_INVALID',
      ],
      [
        (d) => {
          d.linkedGroups[0]!.clipIds.push('absent');
        },
        'EDITOR_DOCUMENT_INVALID',
      ],
      [
        (d) => {
          d.transitions[0]!.toClipId = 'absent';
        },
        'EDITOR_DOCUMENT_INVALID',
      ],
      [
        (d) => {
          const t = d.transitions[0]!;
          if (t.kind === 'video') t.fromHandleFrames = '0';
        },
        'EDITOR_HANDLE_TOO_SHORT',
      ],
    ];
    for (const [mutate, code] of mutations) {
      const d = multitrackEditorDocument();
      mutate(d);
      expect(() => validateTimelineDocument(d)).toThrowError(code);
    }
    const d = multitrackEditorDocument();
    d.clips = Array.from({ length: EDITOR_LIMITS.clips + 1 }, () => d.clips[0]!);
    expect(() => validateTimelineDocument(d)).toThrowError('EDITOR_DOCUMENT_LIMIT');
    expect(() =>
      validateTimelineDocument({ large: 'x'.repeat(EDITOR_LIMITS.documentBytes) }),
    ).toThrowError('EDITOR_DOCUMENT_LIMIT');
  });
});
