import type {
  EditorLibraryAssemblyView,
  EditorLibrarySegmentView,
  EditorLibraryShotView,
  EditorLibraryTakeView,
  EditorLibraryImportedSourceView,
  EditorProbe,
  TimelineDocumentV1,
} from '../../../packages/loopback-transport/src/contracts/index';

/**
 * M07 2b-i pure rules for Chọn footage. Exact ranges are decimal tick strings and BigInt arithmetic;
 * a JavaScript number is used only to move the browser's preview player, which is approximate.
 */
export type Rational = { num: number; den: number };

/** The verified frame list of a supported source; null when bounds are not verified. */
export type FrameList = {
  /** Frame start PTS relative to the stream origin, ascending. */
  frames: string[];
  originSeconds?: number;
  endPTS: string;
  timebase: Rational;
  fps: Rational | null;
  streams: number[];
  /** The largest valid Out index: every selected stream must still cover that boundary. */
  maxOut: number;
};

export function frameList(probe: EditorProbe | undefined): FrameList | null {
  if (probe?.status !== 'supported') return null;
  const video = probe.streams.find((s) => s.kind === 'video');
  if (
    video?.endPTS == null ||
    video.durationEvidence === 'unknown' ||
    video.framePTS.length === 0 ||
    probe.streams.some((s) => s.endPTS === null || s.durationEvidence === 'unknown')
  )
    return null;
  const boundaries = [...video.framePTS, video.endPTS];
  // A boundary is a valid Out only when every stream (audio included) still covers it exactly.
  const covered = (pts: string) =>
    probe.streams.every(
      (s) =>
        BigInt(pts) * BigInt(video.timebase.num) * BigInt(s.timebase.den) <=
        BigInt(s.endPTS as string) * BigInt(s.timebase.num) * BigInt(video.timebase.den),
    );
  let maxOut = boundaries.length - 1;
  while (maxOut > 1 && !covered(boundaries[maxOut] as string)) maxOut -= 1;
  return {
    frames: video.framePTS,
    originSeconds: previewSeconds(video.originPTS ?? '0', video.timebase),
    endPTS: video.endPTS,
    timebase: video.timebase,
    fps: video.fps ?? null,
    streams: probe.streams.map((s) => s.index),
    maxOut,
  };
}

/** The boundary PTS at an index: a frame start, or the end for index = frame count. */
export function boundaryPTS(list: FrameList, index: number): string {
  return index >= list.frames.length ? list.endPTS : (list.frames[index] as string);
}

/** Approximate seconds for the preview player only. */
export function previewSeconds(pts: string, timebase: Rational): number {
  return (Number(pts) * timebase.num) / timebase.den;
}

/** A normalized verified frame maps to one display time everywhere; seek at its midpoint. */
export function frameDisplayTime(
  list: Pick<FrameList, 'frames' | 'endPTS' | 'timebase'>,
  index: number,
  seek = false,
): number {
  const at = Math.max(0, Math.min(list.frames.length, index));
  const start = previewSeconds(
    at === list.frames.length ? list.endPTS : (list.frames[at] ?? list.endPTS),
    list.timebase,
  );
  const end =
    at >= list.frames.length
      ? start
      : previewSeconds(
          at + 1 === list.frames.length ? list.endPTS : (list.frames[at + 1] ?? list.endPTS),
          list.timebase,
        );
  return seek ? (start + end) / 2 : start;
}

/** The frame showing at a player time: the last frame starting at or before it. */
export function snapFrameIndex(list: FrameList, seconds: number): number {
  const ticks = (seconds * list.timebase.den) / list.timebase.num;
  let low = 0,
    high = list.frames.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (Number(list.frames[middle]) <= ticks + 1e-6) low = middle;
    else high = middle - 1;
  }
  return low;
}

/** Exact seconds with three decimals, truncated, from ticks: "3.000". No floating point. */
export function exactSeconds(ticks: bigint | string, timebase: Rational): string {
  const milliseconds = (BigInt(ticks) * BigInt(timebase.num) * 1000n) / BigInt(timebase.den);
  const whole = milliseconds / 1000n,
    fraction = (milliseconds % 1000n).toString().padStart(3, '0');
  return `${whole.toString()}.${fraction}`;
}

/** The server's frame mapping (`editorFrame`): the first output frame at or after the PTS. */
export function outputFrame(pts: string, timebase: Rational, fps: Rational): bigint {
  const n = BigInt(pts) * BigInt(timebase.num) * BigInt(fps.num);
  const d = BigInt(timebase.den) * BigInt(fps.den);
  return (n + d - 1n) / d;
}

export function segmentFrames(
  segment: Pick<EditorLibrarySegmentView, 'inPTS' | 'outPTS' | 'timebase'>,
  fps: Rational,
): bigint {
  return (
    outputFrame(segment.outPTS, segment.timebase, fps) -
    outputFrame(segment.inPTS, segment.timebase, fps)
  );
}

/** Source frames in a half-open range, counted in the verified frame list. */
export function sourceFrameCount(list: FrameList, inPTS: string, outPTS: string): number {
  const start = BigInt(inPTS),
    end = BigInt(outPTS);
  return list.frames.filter((pts) => BigInt(pts) >= start && BigInt(pts) < end).length;
}

/** Microseconds of a half-open tick range, truncated. */
function microseconds(ticks: bigint, timebase: Rational): bigint {
  return (ticks * BigInt(timebase.num) * 1_000_000n) / BigInt(timebase.den);
}

export type CoverageRange = { digest: string; timebase: Rational; inPTS: string; outPTS: string };

/**
 * The non-overlapping union of ranges, per media digest and timebase first (design §4.3): a range
 * repeated, overlapping, or on an equal-byte duplicate asset never inflates the supply.
 */
export function unionMicroseconds(ranges: readonly CoverageRange[]): bigint {
  const groups = new Map<string, { timebase: Rational; spans: Array<[bigint, bigint]> }>();
  for (const range of ranges) {
    const key = `${range.digest}:${String(range.timebase.num)}/${String(range.timebase.den)}`;
    const group = groups.get(key) ?? { timebase: range.timebase, spans: [] };
    group.spans.push([BigInt(range.inPTS), BigInt(range.outPTS)]);
    groups.set(key, group);
  }
  let total = 0n;
  for (const group of groups.values()) {
    const spans = group.spans.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    let current: [bigint, bigint] | null = null;
    let ticks = 0n;
    for (const span of spans) {
      if (current && span[0] <= current[1]) {
        if (span[1] > current[1]) current[1] = span[1];
        continue;
      }
      if (current) ticks += current[1] - current[0];
      current = [span[0], span[1]];
    }
    if (current) ticks += current[1] - current[0];
    total += microseconds(ticks, group.timebase);
  }
  return total;
}

export function formatMicrosecondsShort(value: bigint): string {
  const milliseconds = value / 1000n;
  return `${(milliseconds / 1000n).toString()}.${(milliseconds % 1000n).toString().padStart(3, '0')}`;
}

/** The probe a take's editor source uses: the newest ffprobe document, else a trusted fixture. */
export function takeProbe(take: Pick<EditorLibraryTakeView, 'source'>) {
  const probes = take.source?.probes ?? [];
  return (
    [...probes].reverse().find((p) => p.evidence === 'ffprobe') ??
    [...probes].reverse().find((p) => p.evidence === 'trusted_fixture') ??
    null
  );
}

export function footageFps(
  shot: EditorLibraryShotView,
  imports: readonly EditorLibraryImportedSourceView[],
  assetId: string | null,
): Rational | null {
  const take = shot.takes.find((t) => t.assetId === assetId);
  const video = take
    ? takeProbe(take)?.video
    : imports
        .find(
          (s) => s.importedAssetId === assetId && !s.archivedAt && s.probe.status === 'supported',
        )
        ?.probe.streams.find((s) => s.kind === 'video');
  return video?.fps ?? null;
}

export type ShotCoverage = {
  targetMicroseconds: bigint | null;
  selectedMicroseconds: bigint;
  selectedCount: number;
  verifiedMicroseconds: bigint;
  verifiedTakes: number;
  uncheckedTakes: number;
  shortMicroseconds: bigint | null;
};

/**
 * Coverage line for one shot (2b-i). "Đã chọn" is what the cut will contain (repeats count, they go
 * into the cut); "Nguồn đã xác minh" is the union of probe-verified decodable spans of the takes.
 * No technical analysis exists yet, so nothing here says a range is usable.
 */
export function shotCoverage(
  shot: Pick<EditorLibraryShotView, 'targetSeconds' | 'takes'>,
  selected: readonly EditorLibrarySegmentView[],
): ShotCoverage {
  const verified: CoverageRange[] = [];
  let verifiedTakes = 0,
    uncheckedTakes = 0;
  for (const take of shot.takes) {
    if (!take.available) continue;
    const probe = takeProbe(take);
    if (probe?.video) {
      verifiedTakes += 1;
      verified.push({
        digest: take.sha256,
        timebase: probe.video.timebase,
        inPTS: '0',
        outPTS: probe.video.endPTS,
      });
    } else if (!probe) uncheckedTakes += 1;
  }
  const verifiedMicroseconds = unionMicroseconds(verified);
  // Summed in ticks per timebase and converted once, so the total never loses a truncated tick.
  const byTimebase = new Map<string, { timebase: Rational; ticks: bigint }>();
  for (const s of selected) {
    const key = `${String(s.timebase.num)}/${String(s.timebase.den)}`;
    const group = byTimebase.get(key) ?? { timebase: s.timebase, ticks: 0n };
    group.ticks += BigInt(s.outPTS) - BigInt(s.inPTS);
    byTimebase.set(key, group);
  }
  const selectedMicroseconds = [...byTimebase.values()].reduce(
    (total, group) => total + microseconds(group.ticks, group.timebase),
    0n,
  );
  const targetMicroseconds =
    shot.targetSeconds === null ? null : BigInt(shot.targetSeconds) * 1_000_000n;
  return {
    targetMicroseconds,
    selectedMicroseconds,
    selectedCount: selected.length,
    verifiedMicroseconds,
    verifiedTakes,
    uncheckedTakes,
    shortMicroseconds:
      targetMicroseconds !== null && verifiedMicroseconds < targetMicroseconds
        ? targetMicroseconds - verifiedMicroseconds
        : null,
  };
}

/** The output profile a new shot cut uses: the content's aspect, the source's own frame rate. */
export function shotCutOutput(
  aspect: string | undefined,
  fps: Rational | null,
): TimelineDocumentV1['output'] {
  const [width, height] =
    aspect === '16:9' ? [1920, 1080] : aspect === '1:1' ? [1080, 1080] : [1080, 1920];
  return {
    presetId: `content_${aspect === '16:9' ? 'landscape' : aspect === '1:1' ? 'square' : 'vertical'}`,
    presetVersion: 1,
    fps: fps ?? { num: 30, den: 1 },
    width,
    height,
    sampleRate: 48000,
    quantization: 'first_frame_at_or_after',
    fitPolicy: 'contain',
  };
}

export function assemblySeconds(assembly: EditorLibraryAssemblyView): string {
  if (!assembly.fps) return '0.000';
  return exactSeconds(BigInt(assembly.durationFrames), {
    num: assembly.fps.den,
    den: assembly.fps.num,
  });
}

/** A new opaque command or entity id; the server's receipt is the only reconciliation. */
export function newEditorId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replaceAll('-', '')}`;
}
