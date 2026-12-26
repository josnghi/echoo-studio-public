import type {
  FilmDocumentV1,
  SubtitleCue,
  SubtitleReconform,
  TimelineDocumentV1,
} from '../../contracts/src/studio-editor';
import { filmPictureWindows, filmSpans, type FilmSceneResolver } from './editor-film';
import { editorFrame, editorTime } from './editor';

type Clip = TimelineDocumentV1['clips'][number];
type Timebase = { num: number; den: number };
type SourceRange = { key: string; start: bigint; end: bigint; sourceStart: bigint };

/** Use the same visible Shot windows as Film preview. Preserve the source offset through trims. */
export function subtitleSourceRanges(
  doc: FilmDocumentV1,
  resolve: FilmSceneResolver,
  timebase: (clip: Clip) => Timebase,
  matchUniqueScenes = false,
): SourceRange[] {
  const timelineCounts = new Map<string, number>();
  for (const ref of doc.refs) {
    const key = ref.pin.timelineId;
    timelineCounts.set(key, (timelineCounts.get(key) ?? 0) + 1);
  }
  const ranges: SourceRange[] = [];
  const add = (range: SourceRange) => {
    const previous = ranges.at(-1);
    if (
      previous?.key === range.key &&
      previous.end === range.start &&
      previous.sourceStart + previous.end - previous.start === range.sourceStart
    )
      previous.end = range.end;
    else ranges.push(range);
  };
  for (const span of filmSpans(doc, resolve)) {
    const start = editorTime(span.startFrame),
      end = editorTime(span.endFrame);
    if (!span.pin) {
      add({ key: JSON.stringify([span.kind, span.id]), start, end, sourceStart: 0n });
      continue;
    }
    const sceneId =
      matchUniqueScenes && timelineCounts.get(span.pin.timelineId) === 1
        ? span.pin.timelineId
        : span.id;
    const scene = resolve(span.pin);
    const clips = new Map(scene.clips.map((clip) => [clip.id, clip]));
    const clipKeys = new Map<string, { key: string; sourceInFrame: bigint }>();
    for (const window of filmPictureWindows(scene, end - start)) {
      const clip = window.clip;
      if (!clip) {
        add({
          key: JSON.stringify([sceneId, null]),
          start: start + window.start,
          end: start + window.end,
          sourceStart: window.start,
        });
        continue;
      }
      let identity = clipKeys.get(clip.id);
      if (!identity) {
        let root = clip;
        const visited = new Set([clip.id]);
        while (root.splitFromClipId && !visited.has(root.splitFromClipId)) {
          const parent = clips.get(root.splitFromClipId);
          if (!parent) break;
          root = parent;
          visited.add(root.id);
        }
        identity = {
          key: JSON.stringify([
            sceneId,
            clip.compositionGroupId,
            root.origin?.timelineId,
            root.origin?.clipId,
            root.origin ? null : (root.splitFromClipId ?? root.id),
            clip.segmentId,
          ]),
          sourceInFrame: editorFrame(clip.sourceInPTS, timebase(clip), doc.output.fps),
        };
        clipKeys.set(clip.id, identity);
      }
      add({
        key: identity.key,
        start: start + window.start,
        end: start + window.end,
        sourceStart: identity.sourceInFrame + window.start - editorTime(clip.startFrame),
      });
    }
  }
  return ranges;
}

export function reconformSubtitles(
  cues: SubtitleCue[],
  before: SourceRange[],
  after: SourceRange[],
): SubtitleReconform {
  const candidates = new Map<string, SourceRange[]>();
  for (const range of after) {
    const ranges = candidates.get(range.key);
    if (ranges) ranges.push(range);
    else candidates.set(range.key, [range]);
  }
  const result: SubtitleReconform = { cues: [], dropped: [] };
  const originals = new Map(cues.map((cue) => [cue.id, cue]));
  for (const cue of cues) {
    const start = editorTime(cue.startFrame),
      end = editorTime(cue.endFrame);
    let mappedStart: bigint | undefined;
    let mappedEnd: bigint | undefined;
    let reason: SubtitleReconform['dropped'][number]['reason'] = 'source_removed';
    let covered = 0n;
    for (const range of before) {
      if (range.start >= end) break;
      if (range.end <= start) continue;
      const from = range.start > start ? range.start : start;
      const to = range.end < end ? range.end : end;
      const sourceFrom = range.sourceStart + from - range.start;
      const sourceTo = sourceFrom + to - from;
      const matches = (candidates.get(range.key) ?? []).filter(
        (next) =>
          next.sourceStart <= sourceFrom && next.sourceStart + next.end - next.start >= sourceTo,
      );
      const next = matches[0];
      if (matches.length !== 1 || !next) {
        reason = matches.length > 1 ? 'ambiguous' : 'source_removed';
        break;
      }
      const destination = next.start + sourceFrom - next.sourceStart;
      if (mappedEnd !== undefined && mappedEnd !== destination) {
        reason = 'discontinuous';
        break;
      }
      mappedStart ??= destination;
      mappedEnd = destination + to - from;
      covered += to - from;
    }
    if (mappedStart !== undefined && mappedEnd !== undefined && covered === end - start)
      result.cues.push({ ...cue, startFrame: String(mappedStart), endFrame: String(mappedEnd) });
    else result.dropped.push({ cue, reason });
  }
  result.cues.sort((a, b) =>
    editorTime(a.startFrame) < editorTime(b.startFrame)
      ? -1
      : editorTime(a.startFrame) > editorTime(b.startFrame)
        ? 1
        : a.id.localeCompare(b.id),
  );
  const overlaps = new Set<string>();
  for (let i = 0; i < result.cues.length; i++) {
    const a = result.cues[i]!;
    for (let j = i + 1; j < result.cues.length; j++) {
      const b = result.cues[j]!;
      if (editorTime(b.startFrame) >= editorTime(a.endFrame)) break;
      overlaps.add(a.id);
      overlaps.add(b.id);
    }
  }
  result.cues = result.cues.filter((cue) => {
    if (!overlaps.has(cue.id)) return true;
    result.dropped.push({ cue: originals.get(cue.id)!, reason: 'overlap' });
    return false;
  });
  return result;
}
