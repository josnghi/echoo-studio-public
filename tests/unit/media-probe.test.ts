import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { editorProbeSchema, type EditorProbe } from '../../packages/contracts/src/studio-editor';
import { editorSha256 } from '../../packages/domain/src/editor-canonical';
import { validateEditorRange } from '../../packages/domain/src/editor';
import {
  MEDIA_PROBE_PROFILE,
  MEDIA_PROBE_PROFILE_DIGEST,
  failedProbeOutcome,
  parseFfprobeDocument,
} from '../../packages/domain/src/media-probe';

/**
 * Recorded ffprobe JSON (tests/fixtures/media-probe/*.json) from synthetic lavfi media generated
 * with the user-installed build, with the profile's exact `-show_entries`. No media is committed.
 * Expectations are derived from the generation parameters, not from the parser: 2 s at 30/1 fps
 * in a 1/15360 timebase is 60 frames of 512 ticks (end 30720); `-g 15` puts keyframes every 7680
 * ticks; 2 s of 48 kHz audio is 96000 samples.
 */
const identity = { profileDigest: 'a'.repeat(64), toolDigest: 'c'.repeat(64) };
type Json = Record<string, unknown> & {
  streams: Array<Record<string, unknown>>;
  frames: Array<Record<string, unknown>>;
  format: Record<string, unknown>;
};
const recorded = (name: string): Json =>
  JSON.parse(
    readFileSync(path.join(__dirname, '..', 'fixtures', 'media-probe', `${name}.json`), 'utf8'),
  ) as Json;
const supported = (json: unknown): EditorProbe => {
  const outcome = parseFfprobeDocument(json, identity);
  if (outcome.status !== 'supported') throw new Error(`unsupported: ${outcome.reason}`);
  return outcome.probe;
};
const reasonOf = (json: unknown) => {
  const outcome = parseFfprobeDocument(json, identity);
  return outcome.status === 'unsupported' ? outcome.reason : null;
};
const ticks = (count: number, step: number, from = 0) =>
  Array.from({ length: count }, (_, i) => String(from + i * step));

describe('M07 2a ffprobe parser — supported timestamp profile', () => {
  it('turns recorded CFR 30/1 + AAC JSON into an exact probe document', () => {
    const probe = supported(recorded('cfr'));
    expect(probe).toMatchObject({
      evidence: 'ffprobe',
      status: 'supported',
      profileDigest: identity.profileDigest,
      toolDigest: identity.toolDigest,
      containerDuration: '2000000',
      containerTimebase: { num: 1, den: 1_000_000 },
    });
    expect(probe.unsupportedReason).toBeUndefined();
    expect(probe.streams).toEqual([
      {
        index: 0,
        kind: 'video',
        originPTS: '0',
        timebase: { num: 1, den: 15360 },
        endPTS: '30720',
        framePTS: ticks(60, 512),
        keyframePTS: ['0', '7680', '15360', '23040'],
        indexRef: null,
        durationEvidence: 'probe_verified',
        fps: { num: 30, den: 1 },
        codec: 'h264',
        width: 320,
        height: 240,
        sampleRate: null,
        channels: null,
      },
      {
        index: 1,
        kind: 'audio',
        originPTS: '0',
        timebase: { num: 1, den: 48000 },
        endPTS: '96000',
        framePTS: [],
        keyframePTS: [],
        indexRef: null,
        durationEvidence: 'probe_verified',
        fps: null,
        codec: 'aac',
        width: null,
        height: null,
        sampleRate: 48000,
        channels: 1,
      },
    ]);
    // The result digest is the canonical document without itself, and the document re-parses.
    const { resultDigest, ...body } = probe;
    expect(resultDigest).toBe(editorSha256(body));
    expect(editorProbeSchema.parse(probe)).toEqual(probe);
    // Same input, same bytes: the probe is deterministic.
    expect(supported(recorded('cfr'))).toEqual(probe);
  });

  it('normalizes a non-zero origin (MP4 without an edit list) into originPTS', () => {
    const probe = supported(recorded('nonzero'));
    const [video, audio] = probe.streams;
    // B-frame delay: the first presented frame is at 1024 ticks; frame indexes start at 0.
    expect(video).toMatchObject({ originPTS: '1024', endPTS: '30720' });
    expect(video?.framePTS).toEqual(ticks(60, 512));
    expect(audio).toMatchObject({ originPTS: '0', durationEvidence: 'probe_verified' });
    expect(probe.containerDuration).toBe('2066667');
  });

  it('normalizes a negative origin exactly, keeping the original PTS', () => {
    // The CFR recording shifted 0.5 s earlier in every timestamp: video by 7680 ticks, audio by
    // 24000 samples, container start -0.500000. Relative frame indexes and spans are unchanged.
    const json = recorded('cfr');
    for (const s of json.streams) s.start_pts = s.codec_type === 'video' ? -7680 : -24000;
    for (const f of json.frames) f.pts = Number(f.pts) - (f.media_type === 'video' ? 7680 : 24000);
    json.format.start_time = '-0.500000';
    const probe = supported(json);
    const reference = supported(recorded('cfr'));
    expect(probe.streams.map((s) => s.originPTS)).toEqual(['-7680', '-24000']);
    expect(probe.streams.map((s) => [s.endPTS, s.framePTS, s.keyframePTS])).toEqual(
      reference.streams.map((s) => [s.endPTS, s.framePTS, s.keyframePTS]),
    );
    expect(probe.resultDigest).not.toBe(reference.resultDigest);
    // Range authoring is relative to the origin: [0, 30720) of the video is exact.
    expect(() =>
      validateEditorRange(
        { inPTS: '0', outPTS: '30720', timebase: { num: 1, den: 15360 }, streams: [0] },
        probe,
      ),
    ).not.toThrow();
  });

  it('records an MP4 negative start (edit list) as the presented timeline from 0', () => {
    // `-output_ts_offset -0.5` in MP4 writes an edit list; the demuxer presents 45 frames from 0.
    const probe = supported(recorded('neg'));
    expect(probe.streams.map((s) => [s.originPTS, s.endPTS])).toEqual([
      ['0', '23040'],
      ['0', '72000'],
    ]);
    expect(probe.streams[0]?.framePTS).toEqual(ticks(45, 512));
    expect(probe.containerDuration).toBe('1500000');
  });
});

describe('M07 2a ffprobe parser — everything else is unsupported, never approximated', () => {
  it('refuses recorded VFR and keeps no timing', () => {
    const outcome = parseFfprobeDocument(recorded('vfr'), identity);
    expect(outcome.status).toBe('unsupported');
    if (outcome.status !== 'unsupported') return;
    expect(outcome.reason).toBe('vfr');
    expect(outcome.probe).toMatchObject({ status: 'unsupported', unsupportedReason: 'vfr' });
    for (const s of outcome.probe?.streams ?? []) {
      expect(s).toMatchObject({
        originPTS: null,
        endPTS: null,
        framePTS: [],
        keyframePTS: [],
        durationEvidence: 'unknown',
      });
    }
    // Unknown is never authored: range creation from it is refused with the typed code.
    expect(() =>
      validateEditorRange(
        { inPTS: '0', outPTS: '512', timebase: { num: 1, den: 15360 }, streams: [0] },
        outcome.probe!,
      ),
    ).toThrowError('EDITOR_PROBE_UNSUPPORTED_TIMING');
  });

  it('detects VFR from frame deltas even when the declared rates agree', () => {
    const json = recorded('cfr');
    const video = json.frames.filter((f) => f.media_type === 'video');
    video[10]!.pts = Number(video[10]!.pts) + 256;
    expect(reasonOf(json)).toBe('vfr');
  });

  it('refuses contradictory container and stream spans', () => {
    const longer = recorded('cfr');
    longer.format.duration = '3.000000';
    expect(reasonOf(longer)).toBe('contradictory_spans');
    const stream = recorded('cfr');
    stream.streams[0]!.duration_ts = 30720 + 1024;
    expect(reasonOf(stream)).toBe('contradictory_spans');
    const start = recorded('cfr');
    start.streams[1]!.start_pts = 4096;
    expect(reasonOf(start)).toBe('contradictory_spans');
    // Within one frame is the same span (container rounding), not a contradiction.
    const rounding = recorded('cfr');
    rounding.format.duration = '2.000001';
    expect(reasonOf(rounding)).toBeNull();
  });

  it('refuses more than 10,000 video frames', () => {
    const count = MEDIA_PROBE_PROFILE.videoFrameCap + 1;
    const json = {
      streams: [
        {
          index: 0,
          codec_type: 'video',
          codec_name: 'h264',
          time_base: '1/30',
          r_frame_rate: '30/1',
          avg_frame_rate: '30/1',
          start_pts: 0,
          duration_ts: count,
        },
      ],
      frames: Array.from({ length: count }, (_, i) => ({
        media_type: 'video',
        stream_index: 0,
        pts: i,
        duration: 1,
        key_frame: i === 0 ? 1 : 0,
      })),
      format: { start_time: '0.000000', duration: String(count / 30) },
    };
    expect(reasonOf(json)).toBe('too_many_frames');
    // The positive control at exactly the cap is supported.
    json.frames.pop();
    json.streams[0]!.duration_ts = count - 1;
    json.format.duration = '333.333333';
    expect(reasonOf(json)).toBeNull();
  });

  it('names every other refusal with its typed reason', () => {
    const irregular = recorded('cfr');
    const frames = irregular.frames.filter((f) => f.media_type === 'video');
    [frames[3]!.pts, frames[4]!.pts] = [frames[4]!.pts, frames[3]!.pts];
    expect(reasonOf(irregular)).toBe('irregular_pts');

    const missingPts = recorded('cfr');
    delete missingPts.frames.find((f) => f.media_type === 'video')!.pts;
    expect(reasonOf(missingPts)).toBe('irregular_pts');

    const audioGap = recorded('cfr');
    const audio = audioGap.frames.filter((f) => f.media_type === 'audio');
    audio[5]!.pts = Number(audio[5]!.pts) + 1;
    expect(reasonOf(audioGap)).toBe('irregular_pts');

    const audioBase = recorded('cfr');
    audioBase.streams[1]!.time_base = '1/90000';
    expect(reasonOf(audioBase)).toBe('audio_timebase');

    const noRate = recorded('cfr');
    noRate.streams[0]!.avg_frame_rate = '0/0';
    expect(reasonOf(noRate)).toBe('unknown_codec_timing');

    const fractional = recorded('cfr');
    fractional.streams[0]!.time_base = '1/1000';
    expect(reasonOf(fractional)).toBe('irregular_pts');

    const data = recorded('cfr');
    data.streams.push({ index: 2, codec_type: 'data', time_base: '1/1000' });
    expect(reasonOf(data)).toBe('unknown_stream');

    const noDuration = recorded('cfr');
    delete noDuration.format.duration;
    expect(reasonOf(noDuration)).toBe('missing_duration');

    const noFrames = recorded('cfr');
    noFrames.frames = noFrames.frames.filter((f) => f.media_type !== 'audio');
    expect(reasonOf(noFrames)).toBe('missing_duration');

    // Nothing identifiable: no document at all, never an empty "passed" probe.
    expect(parseFfprobeDocument({ streams: [] }, identity)).toEqual({
      status: 'unsupported',
      reason: 'missing_duration',
      probe: null,
    });
    expect(failedProbeOutcome('probe_timeout')).toEqual({
      status: 'unsupported',
      reason: 'probe_timeout',
      probe: null,
    });
  });
});

describe('M07 2a probe contract', () => {
  it('pins the profile identity to the exact entry list', () => {
    expect(MEDIA_PROBE_PROFILE_DIGEST).toBe(editorSha256(MEDIA_PROBE_PROFILE));
    expect(MEDIA_PROBE_PROFILE.entries).toContain(
      'frame=media_type,stream_index,pts,duration,key_frame',
    );
  });

  it('never mixes fixture and ffprobe evidence, and requires a reason when unsupported', () => {
    const probe = supported(recorded('cfr'));
    const mixed = structuredClone(probe);
    mixed.streams[0]!.durationEvidence = 'fixture_verified';
    expect(editorProbeSchema.safeParse(mixed).success).toBe(false);
    const silent = structuredClone(probe);
    silent.status = 'unsupported';
    expect(editorProbeSchema.safeParse(silent).success).toBe(false);
    const invented = structuredClone(probe);
    invented.streams[0]!.endPTS = null;
    expect(editorProbeSchema.safeParse(invented).success).toBe(false);
  });
});

describe('M07 managed audio normalization identity', () => {
  const audioOnly = () => {
    const raw = recorded('cfr');
    raw.streams = raw.streams.filter((s) => s.codec_type === 'audio');
    raw.frames = raw.frames.filter((f) => f.media_type === 'audio');
    return raw;
  };
  it('uses decoded PCM zero origin only when container start is absent, retaining the observed duration', () => {
    const raw = audioOnly();
    raw.streams[0]!.codec_name = 'pcm_s16le';
    delete raw.format.start_time;
    const p = supported(raw);
    expect(p.profileDigest).not.toBe(identity.profileDigest);
    expect(p.streams[0]).toMatchObject({
      originPTS: '0',
      endPTS: '96000',
      timebase: { num: 1, den: 48000 },
      durationEvidence: 'probe_verified',
    });
    expect(p.containerDuration).toBe('2000000');
    raw.format.duration = '20.000000';
    expect(reasonOf(raw)).toBe('contradictory_spans');
  });
  it('rescales MP3 decoder ticks into exact samples and retains strict gap/metadata checks', () => {
    const raw = audioOnly(),
      s = raw.streams[0]!;
    s.codec_name = 'mp3';
    s.time_base = '1/14112000';
    s.start_pts = Number(s.start_pts) * 294;
    s.duration_ts = Number(s.duration_ts) * 294;
    for (const frame of raw.frames) {
      frame.pts = Number(frame.pts) * 294;
      frame.duration = Number(frame.duration) * 294;
    }
    const p = supported(raw);
    expect(p.profileDigest).not.toBe(identity.profileDigest);
    expect(p.streams[0]).toMatchObject({ endPTS: '96000', timebase: { num: 1, den: 48000 } });
    const broken = structuredClone(raw);
    broken.frames[1]!.pts = Number(broken.frames[1]!.pts) + 294;
    expect(reasonOf(broken)).toBe('irregular_pts');
    const fractional = structuredClone(raw);
    fractional.frames[1]!.duration = Number(fractional.frames[1]!.duration) + 1;
    expect(reasonOf(fractional)).toBe('audio_timebase');
    s.duration_ts = Number(s.duration_ts) + 294 * 10000;
    expect(reasonOf(raw)).toBe('contradictory_spans');
  });
});
