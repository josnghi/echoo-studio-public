import { EDITOR_LIMITS, type EditorOperation, type TimelineDocumentV1 } from './studio-editor';
import type { EditorLibraryImportedSourceView } from './editor-import';

type Document = Pick<TimelineDocumentV1, 'tracks' | 'clips' | 'output'>;
export type ImportAudioRole = 'music' | 'dialogue' | 'sfx';
export const FILM_BGM_REPEAT_LIMIT = EDITOR_LIMITS.operations - 2;
export function planImportedAudio(input: {
  document: Document;
  source: EditorLibraryImportedSourceView;
  segmentId: string;
  segmentRevision: number;
  role: ImportAudioRole;
  startFrame: bigint;
  timelineEnd: bigint;
  film: boolean;
  forceNew?: boolean;
  bedFrames?: bigint;
  id: (kind: string) => string;
}) {
  const { document: d, source, role } = input;
  const audio = source.probe.streams.find((s) => s.kind === 'audio');
  if (
    source.mediaKind !== 'audio' ||
    source.archivedAt ||
    source.probeStatus !== 'supported' ||
    !audio?.endPTS
  )
    throw Object.assign(new Error('Nguồn âm thanh không dùng được'), {
      code: 'EDITOR_SOURCE_UNAVAILABLE',
    });
  const numerator = BigInt(audio.endPTS) * BigInt(audio.timebase.num) * BigInt(d.output.fps.num),
    denominator = BigInt(audio.timebase.den) * BigInt(d.output.fps.den);
  const bed = input.bedFrames;
  const framesPerSourcePTS = BigInt(audio.timebase.num) * BigInt(d.output.fps.num);
  const duration =
    bed === undefined ? (numerator + denominator - 1n) / denominator : numerator / denominator;
  if (
    bed !== undefined &&
    (!input.film || role !== 'music' || bed <= 0n || bed > input.timelineEnd)
  )
    throw Object.assign(new Error('Chưa có nội dung Phim để đặt nhạc nền'), {
      code: 'EDITOR_RANGE_INVALID',
    });
  if (duration <= 0n)
    throw Object.assign(new Error('Độ dài nguồn không hợp lệ'), { code: 'EDITOR_RANGE_INVALID' });
  const start =
      bed !== undefined || input.startFrame < 0n
        ? 0n
        : input.startFrame > input.timelineEnd
          ? input.timelineEnd
          : input.startFrame,
    end = start + duration;
  const tracks = d.tracks.filter((t) => !t.archived),
    operations: EditorOperation[] = [];
  let track =
    input.forceNew || bed !== undefined
      ? undefined
      : [...tracks]
          .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
          .find((t) => {
            if (t.kind !== 'audio' || t.locked || t.compositionGroupId !== null) return false;
            const clips = d.clips.filter((c) => !c.archived && c.trackId === t.id);
            if (t.audioRole !== role && (!clips.length || clips.some((c) => c.audioRole !== role)))
              return false;
            return !clips.some(
              (c) =>
                BigInt(c.startFrame) < end &&
                BigInt(c.startFrame) + BigInt(c.durationFrames) > start,
            );
          });
  const newTrack = !track;
  if (!track) {
    if (tracks.length >= (input.film ? 16 : 32))
      throw Object.assign(new Error('Đã hết chỗ cho track âm thanh'), {
        code: 'EDITOR_DOCUMENT_LIMIT',
      });
    track = {
      id: input.id('import_track'),
      revision: 1,
      archived: false,
      kind: 'audio',
      order: Math.max(-1, ...d.tracks.map((t) => t.order)) + 1,
      enabled: true,
      locked: false,
      compositionGroupId: null,
      gainDb: 0,
      muted: false,
      fades: { in: null, out: null },
      opacityFades: { in: null, out: null },
      audioRole: role,
    };
    operations.push({ kind: 'addTrack', track });
  }
  const iterations = bed === undefined ? 1n : (bed + duration - 1n) / duration;
  if (bed !== undefined && iterations > BigInt(FILM_BGM_REPEAT_LIMIT))
    throw Object.assign(new Error('Tệp nhạc quá ngắn để lặp hết Phim'), {
      code: 'EDITOR_BGM_REPEAT_LIMIT',
    });
  for (let i = 0n; i < iterations; i++) {
    const remaining = bed === undefined ? duration : bed - i * duration;
    const length = remaining < duration ? remaining : duration;
    const sourceOut =
      bed === undefined ? audio.endPTS : String((length * denominator) / framesPerSourcePTS);
    const halfSecond = BigInt(Math.round(d.output.fps.num / (2 * d.output.fps.den)));
    const fadeLength = halfSecond < length / 2n ? halfSecond : length / 2n;
    const fade =
      bed !== undefined && fadeLength
        ? { unit: 'frames' as const, curve: 'linear' as const, length: String(fadeLength) }
        : null;
    operations.push({
      kind: 'insert',
      mode: 'overwrite',
      rippleTrackIds: [],
      overwriteClipIds: [],
      clip: {
        id: input.id('import_clip'),
        revision: 1,
        archived: false,
        trackId: track.id,
        segmentId: input.segmentId,
        segmentRevision: input.segmentRevision,
        sourceInPTS: '0',
        sourceOutPTS: sourceOut,
        startFrame: String(start + i * duration),
        durationFrames: String(length),
        streams: [audio.index],
        lanes: ['audio'],
        linkedGroupId: null,
        splitFromClipId: null,
        compositionGroupId: null,
        enabled: true,
        locked: false,
        speed: { num: 1, den: 1 },
        gainDb: 0,
        muted: false,
        fades: { in: i === 0n ? fade : null, out: i === iterations - 1n ? fade : null },
        opacityFades: { in: null, out: null },
        audioRole: role,
        fit: { mode: 'contain', crop: { x: 0, y: 0, width: 1, height: 1 }, background: '#000000' },
        origin: null,
      },
    });
  }
  return {
    operations,
    newTrack,
    startFrame: start.toString(),
    durationFrames: duration.toString(),
    trackId: track.id,
    usedTracks: tracks.length + (newTrack ? 1 : 0),
  };
}
