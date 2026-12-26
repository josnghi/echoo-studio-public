import { cutRange } from './footage-model';
import { describe, expect, it } from 'vitest';
import type {
  EditorLibraryShotView,
  EditorProbe,
} from '../../../packages/loopback-transport/src/contracts/index';
import {
  boundaryPTS,
  exactSeconds,
  frameList,
  outputFrame,
  shotCoverage,
  snapFrameIndex,
  unionMicroseconds,
} from './editor-model';

const digest = (c: string) => c.repeat(64);
function probe(audioEnd?: string): EditorProbe {
  return {
    profileDigest: digest('p'),
    resultDigest: digest('r'),
    toolDigest: digest('t'),
    evidence: 'ffprobe',
    status: 'supported',
    containerDuration: '200000',
    streams: [
      {
        index: 0,
        kind: 'video',
        originPTS: '0',
        timebase: { num: 1, den: 15360 },
        endPTS: '3072',
        framePTS: ['0', '512', '1024', '1536', '2048', '2560'],
        keyframePTS: ['0'],
        indexRef: null,
        durationEvidence: 'probe_verified',
        fps: { num: 30, den: 1 },
      },
      ...(audioEnd
        ? [
            {
              index: 1,
              kind: 'audio' as const,
              originPTS: '0',
              timebase: { num: 1, den: 48000 },
              endPTS: audioEnd,
              framePTS: [],
              keyframePTS: [],
              indexRef: null,
              durationEvidence: 'probe_verified' as const,
            },
          ]
        : []),
    ],
  };
}

describe('M07 2b-i Chọn footage rules', () => {
  it('reads boundaries from the verified frame list, never from rounded seconds', () => {
    const list = frameList(probe())!;
    expect(list.maxOut).toBe(6);
    expect([0, 3, 6].map((i) => boundaryPTS(list, i))).toEqual(['0', '1536', '3072']);
    // The player's approximate time maps to the frame showing at that time.
    expect(snapFrameIndex(list, 0.0999)).toBe(2);
    expect(snapFrameIndex(list, 0.1)).toBe(3);
    expect(snapFrameIndex(list, 9)).toBe(5);
    expect(exactSeconds('1536', list.timebase)).toBe('0.100');
    expect(outputFrame('1536', list.timebase, { num: 30, den: 1 })).toBe(3n);
    expect(frameList({ ...probe(), status: 'unsupported', unsupportedReason: 'vfr' })).toBeNull();
  });

  it('never offers an Out boundary that a shorter audio stream does not cover', () => {
    // Audio ends at 0.15 s: video boundary 0.2 s (index 6) and 0.1667 s (index 5) are refused.
    const list = frameList(probe('7200'))!;
    expect(list.streams).toEqual([0, 1]);
    expect(list.maxOut).toBe(4);
    expect(boundaryPTS(list, list.maxOut)).toBe('2048');
  });

  it('unions ranges per media digest: overlaps, repeats and equal-byte assets count once', () => {
    const tb = { num: 1, den: 30 };
    expect(
      unionMicroseconds([
        { digest: digest('a'), timebase: tb, inPTS: '0', outPTS: '90' },
        { digest: digest('a'), timebase: tb, inPTS: '60', outPTS: '120' },
        { digest: digest('a'), timebase: tb, inPTS: '60', outPTS: '120' },
        { digest: digest('a'), timebase: tb, inPTS: '200', outPTS: '230' },
        { digest: digest('b'), timebase: tb, inPTS: '0', outPTS: '30' },
      ]),
    ).toBe(6_000_000n);
  });

  it('labels coverage without any technical-usability claim and keeps unknown separate', () => {
    const verified = (key: string, sha: string) => ({
      assetId: key,
      sha256: sha,
      mimeType: 'video/mp4',
      jobId: key,
      jobCreatedAt: '',
      candidateOrdinal: 1,
      available: true,
      unavailableReason: null,
      source: {
        sourceId: key,
        probes: [
          {
            profileDigest: digest('p'),
            evidence: 'ffprobe' as const,
            status: 'supported' as const,
            unsupportedReason: null,
            video: {
              endPTS: '76800',
              timebase: { num: 1, den: 15360 },
              frameCount: 150,
              fps: { num: 30, den: 1 },
            },
          },
        ],
      },
    });
    const coverage = shotCoverage(
      {
        targetSeconds: 8,
        takes: [
          verified('a', digest('a')),
          verified('a_copy', digest('a')),
          { ...verified('unchecked', digest('c')), source: null },
        ],
      },
      [],
    );
    expect(coverage).toMatchObject({
      verifiedMicroseconds: 5_000_000n,
      verifiedTakes: 2,
      uncheckedTakes: 1,
      shortMicroseconds: 3_000_000n,
    });
  });
  it('uses the pinned revision source, timebase and clip range without substituting the head', () => {
    const shot: EditorLibraryShotView = {
      key: 'shot',
      shotId: null,
      shotOrder: 1,
      isPrimary: true,
      archived: false,
      targetSeconds: 8,
      owner: null,
      choice: null,
      takes: [],
      assemblies: [],
      segments: [
        {
          segmentId: 'segment',
          revision: 2,
          archived: false,
          sourceId: 'new_source',
          assetId: 'new_asset',
          probeProfileDigest: digest('p'),
          sha256: digest('a'),
          inPTS: '15360',
          outPTS: '30720',
          timebase: { num: 1, den: 15360 },
          streams: [0],
          createdAt: '',
          updatedAt: '',
        },
      ],
    };
    const pin = { segmentId: 'segment', segmentRevision: 1, sourceInPTS: '10', sourceOutPTS: '20' };
    expect(cutRange(shot, pin)).toBeNull();
    expect(
      cutRange(shot, pin, {
        'segment:1': {
          assetId: 'old_asset',
          inPTS: '0',
          outPTS: '90',
          timebase: { num: 1, den: 30 },
        },
      }),
    ).toMatchObject({
      assetId: 'old_asset',
      inPTS: '10',
      outPTS: '20',
      timebase: { num: 1, den: 30 },
      seconds: 1 / 3,
    });
    expect(
      cutRange(shot, {
        segmentId: 'segment',
        segmentRevision: 2,
        sourceInPTS: '16384',
        sourceOutPTS: '17408',
      }),
    ).toMatchObject({ assetId: 'new_asset', inPTS: '16384', outPTS: '17408' });
  });
});
