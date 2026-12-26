import type {
  EditorLibraryShotView,
  EditorLibrarySegmentView,
} from '../../../packages/loopback-transport/src/contracts/index';
import { previewSeconds, takeProbe } from './editor-model';
export type CutEntry = { segmentId: string; segmentRevision: number };
export function sameSourceRange(a: EditorLibrarySegmentView, b: EditorLibrarySegmentView) {
  return (
    a.sourceId === b.sourceId &&
    a.sha256 === b.sha256 &&
    a.probeProfileDigest === b.probeProfileDigest &&
    a.inPTS === b.inPTS &&
    a.outPTS === b.outPTS &&
    a.timebase.num === b.timebase.num &&
    a.timebase.den === b.timebase.den &&
    a.streams.join(',') === b.streams.join(',')
  );
}
export type CutRange = CutEntry & {
  inPTS: string;
  outPTS: string;
  timebase: { num: number; den: number };
  assetId: string;
  seconds: number;
};
export function takeSegments(shot: EditorLibraryShotView, assetId: string) {
  return shot.segments.filter((s) => s.assetId === assetId && !s.archived);
}
export type HistoricalRanges = Record<
  string,
  { assetId: string; inPTS: string; outPTS: string; timebase: { num: number; den: number } }
>;
export function cutRange(
  shot: EditorLibraryShotView,
  entry: CutEntry & { sourceInPTS?: string; sourceOutPTS?: string },
  history: HistoricalRanges = {},
): CutRange | null {
  const s = shot.segments.find((s) => s.segmentId === entry.segmentId && !s.archived);
  if (!s?.assetId) return null;
  const range =
    s.revision === entry.segmentRevision
      ? s
      : history[entry.segmentId + ':' + String(entry.segmentRevision)];
  if (!range?.assetId) return null;
  const inPTS = entry.sourceInPTS ?? range.inPTS,
    outPTS = entry.sourceOutPTS ?? range.outPTS;
  return {
    ...entry,
    inPTS,
    outPTS,
    timebase: range.timebase,
    assetId: range.assetId,
    seconds: previewSeconds(String(BigInt(outPTS) - BigInt(inPTS)), range.timebase),
  };
}
export function fpsIssue(shot: EditorLibraryShotView, entries: CutEntry[]) {
  const rates = entries.map((e) => {
    const s = shot.segments.find((s) => s.segmentId === e.segmentId);
    const take = shot.takes.find((t) => t.assetId === s?.assetId);
    return take ? takeProbe(take)?.video?.fps : null;
  });
  const first = rates[0];
  const mixed = rates.some((r) => r && first && r.num * first.den !== first.num * r.den);
  return {
    mixed,
    missing: rates.some((r) => !r),
    rates: [...new Set(rates.flatMap((r) => (r ? [r.num / r.den] : [])))].join(' / '),
  };
}
/** Greedy interval lanes retain a separate click target for overlapping ranges. */
export function rangeLanes(segments: EditorLibrarySegmentView[]) {
  const ends: bigint[] = [];
  return segments
    .map((s, index) => ({ s, index }))
    .sort((a, b) => (BigInt(a.s.inPTS) < BigInt(b.s.inPTS) ? -1 : 1))
    .map(({ s, index }) => {
      let lane = ends.findIndex((end) => end <= BigInt(s.inPTS));
      if (lane < 0) lane = ends.length;
      ends[lane] = BigInt(s.outPTS);
      return { segment: s, number: index + 1, lane };
    });
}
