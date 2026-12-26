import {
  EditorError,
  SUBTITLE_MINIMUM_MS,
  subtitleDocumentSchema,
  subtitleHasBurnInBraces,
  type SubtitleDocument,
  type SubtitleDocumentRef,
} from '../../contracts/src/studio-editor';
import { editorTime } from './editor';

export const FILM_SUBTITLE_COMPILER_VERSION = 'm07_local_render_6';
export const SUBTITLE_RENDER_FILENAME = 'film-subtitles.srt';

type Rate = { num: number; den: number };
export function subtitleIsCurrent(doc: SubtitleDocument, ref: SubtitleDocumentRef) {
  return doc.ref.filmTimelineId === ref.filmTimelineId && doc.ref.filmRevision === ref.filmRevision;
}

export function validateSubtitles(raw: SubtitleDocument, fps: Rate, extent: string) {
  const parsed = subtitleDocumentSchema.safeParse(raw);
  if (!parsed.success) throw new EditorError('EDITOR_SUBTITLE_INVALID');
  const doc = parsed.data;
  const ids = new Set<string>();
  doc.cues.sort((a, b) => {
    const left = editorTime(a.startFrame),
      right = editorTime(b.startFrame);
    return left === right ? a.id.localeCompare(b.id) : left < right ? -1 : 1;
  });
  let end = 0n;
  const limit = editorTime(extent);
  for (const cue of doc.cues) {
    if (doc.burnIn && subtitleHasBurnInBraces(cue.text))
      throw new EditorError('EDITOR_SUBTITLE_BURN_IN_BRACES', [cue.id]);
    const start = editorTime(cue.startFrame),
      nextEnd = editorTime(cue.endFrame);
    if (
      ids.has(cue.id) ||
      start < end ||
      nextEnd > limit ||
      (nextEnd - start) * 1000n * BigInt(fps.den) < BigInt(SUBTITLE_MINIMUM_MS) * BigInt(fps.num)
    )
      throw new EditorError('EDITOR_SUBTITLE_INVALID', [cue.id]);
    end = nextEnd;
    ids.add(cue.id);
  }
  return doc;
}

export function subtitlesForRender(
  doc: SubtitleDocument | undefined,
  ref: SubtitleDocumentRef,
  fps: Rate,
  extent: string,
) {
  if (!doc) return undefined;
  if (!subtitleIsCurrent(doc, ref))
    throw new EditorError('EDITOR_SUBTITLE_NEEDS_RECONFORM', [ref.filmTimelineId]);
  return validateSubtitles(doc, fps, extent);
}

export function writeSrt(doc: SubtitleDocument, fps: Rate): string {
  const timestamp = (frame: string) => {
    const value =
      (editorTime(frame) * BigInt(fps.den) * 1000n + BigInt(fps.num) / 2n) / BigInt(fps.num);
    const pad = (n: bigint, size = 2) => String(n).padStart(size, '0');
    return `${pad(value / 3600000n)}:${pad((value / 60000n) % 60n)}:${pad((value / 1000n) % 60n)},${pad(value % 1000n, 3)}`;
  };
  return doc.cues
    .map(
      (cue, i) =>
        `${i + 1}\r\n${timestamp(cue.startFrame)} --> ${timestamp(cue.endFrame)}\r\n${cue.text.replaceAll('\n', '\r\n')}\r\n\r\n`,
    )
    .join('');
}
