import {
  EDITOR_PROBE_FRAME_CAP,
  editorProbeSchema,
  type EditorProbe,
  type EditorProbeUnsupportedReason,
} from '../../contracts/src/studio-editor';
import { editorSha256, normalizedRational } from './editor-canonical';

/**
 * M07 2a "minimal reliable ffprobe" profile (design §4.2, §6). Pure: it turns recorded ffprobe JSON
 * into a probe document and never runs a process. The profile is identity: the entry list below is
 * exactly what the adapter asks ffprobe for, so changing either changes the profile digest.
 */
export const MEDIA_PROBE_PROFILE = {
  id: 'echoo.ffprobe.minimal',
  version: 1,
  entries:
    'format=start_time,duration:stream=index,codec_type,codec_name,time_base,start_pts,duration_ts,r_frame_rate,avg_frame_rate,sample_rate,channels,width,height:frame=media_type,stream_index,pts,duration,key_frame',
  videoFrameCap: EDITOR_PROBE_FRAME_CAP,
  audioFrameCap: 200000,
  rules: 'cfr-constant-timebase-monotonic-presentation-v1',
} as const;
export const MEDIA_PROBE_PROFILE_DIGEST = editorSha256(MEDIA_PROBE_PROFILE);
/** Import-only audio normalization has its own identity; the established AV profile is unchanged. */
export const MEDIA_IMPORT_AUDIO_RULES =
  'standalone-pcm-decoded-zero-origin-and-mp3-exact-sample-rescale-v1';
/** Microseconds: ffprobe prints container times with six decimals. */
export const MEDIA_PROBE_CONTAINER_TIMEBASE = { num: 1, den: 1_000_000 } as const;

export type MediaProbeOutcome =
  | { status: 'supported'; probe: EditorProbe }
  | {
      status: 'unsupported';
      reason: EditorProbeUnsupportedReason;
      /** Null when nothing identifiable was observed (no audio/video stream, tool failure). */
      probe: EditorProbe | null;
    };

class Unsupported extends Error {
  public constructor(public readonly reason: EditorProbeUnsupportedReason) {
    super(reason);
  }
}
const refuse = (reason: EditorProbeUnsupportedReason): never => {
  throw new Unsupported(reason);
};

type Rational = { num: number; den: number };
/** Exact non-negative fraction on BigInt; no floating point anywhere in a span decision. */
type Fraction = { n: bigint; d: bigint };
const fraction = (n: bigint, d: bigint): Fraction => (d < 0n ? { n: -n, d: -d } : { n, d });
const ticksToSeconds = (ticks: bigint, tb: Rational) =>
  fraction(ticks * BigInt(tb.num), BigInt(tb.den));
const sub = (a: Fraction, b: Fraction) => fraction(a.n * b.d - b.n * a.d, a.d * b.d);
const abs = (a: Fraction) => fraction(a.n < 0n ? -a.n : a.n, a.d);
const lessOrEqual = (a: Fraction, b: Fraction) => a.n * b.d <= b.n * a.d;
const max = (a: Fraction, b: Fraction) => (lessOrEqual(a, b) ? b : a);
const min = (a: Fraction, b: Fraction) => (lessOrEqual(a, b) ? a : b);
const add = (a: Fraction, b: Fraction) => fraction(a.n * b.d + b.n * a.d, a.d * b.d);

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}
function rational(value: unknown): Rational | null {
  if (typeof value !== 'string') return null;
  const match = /^([0-9]{1,15})\/([0-9]{1,15})$/u.exec(value);
  if (!match) return null;
  const num = Number(match[1]),
    den = Number(match[2]);
  return num > 0 && den > 0 ? normalizedRational({ num, den }) : null;
}
function safeInteger(value: unknown): bigint | null {
  return typeof value === 'number' && Number.isSafeInteger(value) ? BigInt(value) : null;
}
function optionalInteger(value: unknown): number | null {
  const parsed = typeof value === 'string' && /^[0-9]{1,9}$/u.test(value) ? Number(value) : value;
  return typeof parsed === 'number' && Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}
/** "-0.513000" → -513000 µs, exactly. More than six decimals is refused, not rounded. */
function microseconds(value: unknown): bigint | null {
  if (typeof value !== 'string') return null;
  const match = /^(-?)([0-9]{1,12})(?:\.([0-9]{1,6}))?$/u.exec(value);
  if (!match) return null;
  const whole = BigInt(match[2] ?? '0') * 1_000_000n + BigInt((match[3] ?? '').padEnd(6, '0'));
  return match[1] === '-' ? -whole : whole;
}
const sameRational = (a: Rational, b: Rational) => a.num * b.den === b.num * a.den;

type StreamFacts = {
  index: number;
  kind: 'video' | 'audio';
  timebase: Rational;
  fps: Rational | null;
  codec: string | null;
  width: number | null;
  height: number | null;
  sampleRate: number | null;
  channels: number | null;
  startPts: bigint | null;
  durationTs: bigint | null;
};
type Verified = {
  originPTS: bigint;
  endPTS: bigint;
  framePTS: bigint[];
  keyframePTS: bigint[];
  /** One frame (video) or the longest audio frame, in stream ticks: the span tolerance. */
  tolerance: bigint;
};

function videoTiming(facts: StreamFacts, frames: Record<string, unknown>[]): Verified {
  const fps = facts.fps ?? refuse('unknown_codec_timing');
  if (frames.length === 0) refuse('missing_duration');
  if (frames.length > MEDIA_PROBE_PROFILE.videoFrameCap) refuse('too_many_frames');
  // Ticks per frame must be an exact integer for a constant timebase/frame-rate pair.
  const numerator = BigInt(facts.timebase.den) * BigInt(fps.den);
  const denominator = BigInt(facts.timebase.num) * BigInt(fps.num);
  if (numerator % denominator !== 0n) refuse('irregular_pts');
  const step = numerator / denominator;
  const pts = frames.map((frame) => safeInteger(frame.pts) ?? refuse('irregular_pts'));
  // Presentation order must be strictly monotonic before a constant step is even asked about.
  for (let i = 1; i < pts.length; i++)
    if ((pts[i] as bigint) <= (pts[i - 1] as bigint)) refuse('irregular_pts');
  for (let i = 1; i < pts.length; i++)
    if ((pts[i] as bigint) - (pts[i - 1] as bigint) !== step) refuse('vfr');
  const origin = pts[0] as bigint;
  return {
    originPTS: origin,
    endPTS: (pts.at(-1) as bigint) - origin + step,
    framePTS: pts.map((p) => p - origin),
    keyframePTS: frames.flatMap((frame, i) =>
      frame.key_frame === 1 ? [(pts[i] as bigint) - origin] : [],
    ),
    tolerance: step,
  };
}

function audioTiming(facts: StreamFacts, frames: Record<string, unknown>[]): Verified {
  const rate = facts.sampleRate ?? refuse('unknown_codec_timing');
  if (rate <= 0 || !sameRational(facts.timebase, { num: 1, den: rate })) refuse('audio_timebase');
  if (frames.length === 0) refuse('missing_duration');
  if (frames.length > MEDIA_PROBE_PROFILE.audioFrameCap) refuse('too_many_frames');
  let longest = 0n;
  let previousEnd: bigint | null = null;
  let origin: bigint | null = null;
  for (const frame of frames) {
    const pts = safeInteger(frame.pts) ?? refuse('irregular_pts');
    const duration = safeInteger(frame.duration) ?? refuse('irregular_pts');
    if (duration <= 0n) refuse('irregular_pts');
    // Contiguous sample timeline: each frame starts exactly where the previous one ended.
    if (previousEnd !== null && pts !== previousEnd) refuse('irregular_pts');
    origin ??= pts;
    previousEnd = pts + duration;
    if (duration > longest) longest = duration;
  }
  const start = origin as bigint;
  return {
    originPTS: start,
    endPTS: (previousEnd as bigint) - start,
    framePTS: [],
    keyframePTS: [],
    tolerance: longest,
  };
}

function streamFacts(raw: Record<string, unknown>): StreamFacts | 'other' {
  const kind = raw.codec_type;
  if (kind !== 'video' && kind !== 'audio') return 'other';
  const index = optionalInteger(raw.index) ?? refuse('unknown_stream');
  const timebase = rational(raw.time_base) ?? refuse('unknown_codec_timing');
  let fps: Rational | null = null;
  if (kind === 'video') {
    const average = rational(raw.avg_frame_rate);
    const real = rational(raw.r_frame_rate);
    if (average && real && !sameRational(average, real)) refuse('vfr');
    fps = average && real ? average : null;
  }
  const codec =
    typeof raw.codec_name === 'string' && /^[a-z0-9_]{1,32}$/u.test(raw.codec_name)
      ? raw.codec_name
      : null;
  return {
    index,
    kind,
    timebase,
    fps,
    codec,
    width: kind === 'video' ? optionalInteger(raw.width) : null,
    height: kind === 'video' ? optionalInteger(raw.height) : null,
    sampleRate: kind === 'audio' ? optionalInteger(raw.sample_rate) : null,
    channels: kind === 'audio' ? optionalInteger(raw.channels) : null,
    startPts: safeInteger(raw.start_pts),
    durationTs: safeInteger(raw.duration_ts),
  };
}

function document(
  identity: { profileDigest: string; toolDigest: string },
  status: 'supported' | 'unsupported',
  reason: EditorProbeUnsupportedReason | undefined,
  containerDuration: bigint | null,
  streams: Array<{ facts: StreamFacts; timing: Verified | null }>,
): EditorProbe {
  const body = {
    profileDigest: identity.profileDigest,
    toolDigest: identity.toolDigest,
    evidence: 'ffprobe' as const,
    status,
    ...(reason ? { unsupportedReason: reason } : {}),
    containerDuration: containerDuration === null ? null : containerDuration.toString(),
    containerTimebase: { ...MEDIA_PROBE_CONTAINER_TIMEBASE },
    streams: streams.map(({ facts, timing }) => ({
      index: facts.index,
      kind: facts.kind,
      originPTS: timing ? timing.originPTS.toString() : null,
      timebase: facts.timebase,
      endPTS: timing ? timing.endPTS.toString() : null,
      framePTS: timing ? timing.framePTS.map(String) : [],
      keyframePTS: timing ? timing.keyframePTS.map(String) : [],
      indexRef: null,
      durationEvidence: timing ? ('probe_verified' as const) : ('unknown' as const),
      fps: facts.fps,
      codec: facts.codec,
      width: facts.width,
      height: facts.height,
      sampleRate: facts.sampleRate,
      channels: facts.channels,
    })),
  };
  // The result digest covers the whole normalized document except itself.
  return editorProbeSchema.parse({ ...body, resultDigest: editorSha256(body) });
}

/**
 * Parses ffprobe JSON (the {@link MEDIA_PROBE_PROFILE} entries) into a probe document. Anything
 * outside the supported timestamp profile is `unsupported` with a typed reason and no invented
 * timing. Stream order and frame order are ffprobe's output order (presentation order for frames).
 */
export function parseFfprobeDocument(
  output: unknown,
  identity: { profileDigest: string; toolDigest: string },
): MediaProbeOutcome {
  const normalized = standaloneAudio(output);
  return parseProbeDocument(
    normalized ?? output,
    normalized
      ? {
          ...identity,
          profileDigest: editorSha256({
            baseProfile: identity.profileDigest,
            rules: MEDIA_IMPORT_AUDIO_RULES,
          }),
        }
      : identity,
  );
}
/** No duration is inferred from a filename/header: only decoded, integral ffprobe samples. */
function standaloneAudio(output: unknown): unknown {
  const root = record(output),
    streams = Array.isArray(root?.streams) ? root.streams : [],
    raw = streams.length === 1 ? record(streams[0]) : null,
    format = record(root?.format);
  if (!root || !raw || !format || raw.codec_type !== 'audio') return null;
  const rate = optionalInteger(raw.sample_rate),
    tb = rational(raw.time_base),
    frames = Array.isArray(root.frames) ? root.frames.map(record) : [];
  if (
    !rate ||
    !tb ||
    !frames.length ||
    frames.some((f) => f?.media_type !== 'audio' || f.stream_index !== raw.index)
  )
    return null;
  if (
    typeof raw.codec_name === 'string' &&
    raw.codec_name.startsWith('pcm_') &&
    format.start_time === undefined &&
    sameRational(tb, { num: 1, den: rate }) &&
    safeInteger(frames[0]?.pts) === 0n
  ) {
    return { ...root, format: { ...format, start_time: '0.000000' } };
  }
  if (raw.codec_name !== 'mp3' || sameRational(tb, { num: 1, den: rate })) return null;
  const sample = (value: unknown) => {
    const ticks = safeInteger(value);
    if (ticks === null) return null;
    const numerator = ticks * BigInt(tb.num) * BigInt(rate),
      denominator = BigInt(tb.den);
    if (numerator % denominator !== 0n) return null;
    const result = numerator / denominator;
    return result >= 0n && result <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(result) : null;
  };
  const converted = frames.map((frame) => {
    const pts = sample(frame?.pts),
      duration = sample(frame?.duration);
    return pts === null || duration === null ? null : { ...frame, pts, duration };
  });
  if (converted.some((f) => !f)) return null;
  const start = raw.start_pts === undefined ? undefined : sample(raw.start_pts),
    duration = raw.duration_ts === undefined ? undefined : sample(raw.duration_ts);
  if (start === null || duration === null) return null;
  return {
    ...root,
    streams: [
      {
        ...raw,
        time_base: `1/${String(rate)}`,
        ...(start === undefined ? {} : { start_pts: start }),
        ...(duration === undefined ? {} : { duration_ts: duration }),
      },
    ],
    frames: converted,
  };
}
function parseProbeDocument(
  output: unknown,
  identity: { profileDigest: string; toolDigest: string },
): MediaProbeOutcome {
  const root = record(output);
  const rawStreams = Array.isArray(root?.streams) ? (root.streams as unknown[]) : [];
  const facts: StreamFacts[] = [];
  let reason: EditorProbeUnsupportedReason | undefined;
  for (const raw of rawStreams) {
    try {
      const parsed = streamFacts(record(raw) ?? refuse('unknown_stream'));
      if (parsed === 'other') reason ??= 'unknown_stream';
      else facts.push(parsed);
    } catch (error) {
      if (!(error instanceof Unsupported)) throw error;
      reason ??= error.reason;
      // Identity is still shown when timing is not; a stream without an index stays unlisted.
      const kind = record(raw)?.codec_type;
      const index = optionalInteger(record(raw)?.index);
      const timebase = rational(record(raw)?.time_base);
      if ((kind === 'video' || kind === 'audio') && index !== null && timebase !== null)
        facts.push({
          index,
          kind,
          timebase,
          fps: null,
          codec: null,
          width: null,
          height: null,
          sampleRate: null,
          channels: null,
          startPts: null,
          durationTs: null,
        });
    }
  }
  if (facts.length === 0)
    return { status: 'unsupported', reason: reason ?? 'missing_duration', probe: null };
  if (facts.length > 16 || new Set(facts.map((f) => f.index)).size !== facts.length)
    return { status: 'unsupported', reason: 'unknown_stream', probe: null };
  const format = record(root?.format);
  const containerStart = microseconds(format?.start_time);
  const containerDuration = microseconds(format?.duration);
  const unsupported = (why: EditorProbeUnsupportedReason): MediaProbeOutcome => ({
    status: 'unsupported',
    reason: why,
    probe: document(
      identity,
      'unsupported',
      why,
      containerDuration !== null && containerDuration >= 0n ? containerDuration : null,
      facts.map((f) => ({ facts: f, timing: null })),
    ),
  });
  if (reason) return unsupported(reason);
  try {
    const frames = (Array.isArray(root?.frames) ? (root.frames as unknown[]) : []).map(
      (frame) => record(frame) ?? refuse('irregular_pts'),
    );
    const timings = facts.map((f) => {
      const own = frames.filter((x) => x.stream_index === f.index && x.media_type === f.kind);
      const timing = f.kind === 'video' ? videoTiming(f, own) : audioTiming(f, own);
      // Stream metadata may differ from decoded frames by less than one frame, never more.
      const within = (value: bigint | null, expected: bigint) =>
        value === null ||
        (value > expected ? value - expected : expected - value) <= timing.tolerance;
      if (!within(f.startPts, timing.originPTS) || !within(f.durationTs, timing.endPTS))
        refuse('contradictory_spans');
      return { facts: f, timing };
    });
    if (containerStart === null || containerDuration === null || containerDuration <= 0n)
      refuse('missing_duration');
    const us = (value: bigint) => fraction(value, 1_000_000n);
    let first: Fraction | null = null,
      last: Fraction | null = null,
      tolerance = us(1n);
    for (const { facts: f, timing } of timings) {
      const start = ticksToSeconds(timing.originPTS, f.timebase);
      const end = ticksToSeconds(timing.originPTS + timing.endPTS, f.timebase);
      first = first ? min(first, start) : start;
      last = last ? max(last, end) : end;
      tolerance = max(tolerance, add(ticksToSeconds(timing.tolerance, f.timebase), us(1n)));
    }
    const containerEnd = us((containerStart as bigint) + (containerDuration as bigint));
    if (
      !lessOrEqual(abs(sub(first as Fraction, us(containerStart as bigint))), tolerance) ||
      !lessOrEqual(abs(sub(last as Fraction, containerEnd)), tolerance)
    )
      refuse('contradictory_spans');
    return {
      status: 'supported',
      probe: document(identity, 'supported', undefined, containerDuration, timings),
    };
  } catch (error) {
    if (error instanceof Unsupported) return unsupported(error.reason);
    throw error;
  }
}

/** A tool failure is an unsupported observation with no document, never an empty "passed" probe. */
export function failedProbeOutcome(
  reason: Extract<EditorProbeUnsupportedReason, 'probe_timeout' | 'probe_killed' | 'probe_failed'>,
): MediaProbeOutcome {
  return { status: 'unsupported', reason, probe: null };
}
