import { EditorError, type TimelineDocumentV1 } from './studio-editor';
// Construction arithmetic only. Inputs are validated by the command boundary and the engine.
function editorFrame(
  pts: string,
  timebase: { num: number; den: number },
  fps: { num: number; den: number },
) {
  const n = BigInt(pts) * BigInt(timebase.num) * BigInt(fps.num),
    d = BigInt(timebase.den) * BigInt(fps.den);
  return (n + d - 1n) / d;
}
type Clip = TimelineDocumentV1['clips'][number];
export const shotCutMix = {
  gainDb: 0,
  muted: false,
  fades: { in: null, out: null },
  opacityFades: { in: null, out: null },
  audioRole: 'source' as const,
};
export function shotCutTrack(
  id: string,
  kind: 'video' | 'audio',
  order: number,
): TimelineDocumentV1['tracks'][number] {
  return {
    id,
    kind,
    order,
    revision: 1,
    archived: false,
    enabled: true,
    locked: false,
    compositionGroupId: null,
    ...structuredClone(shotCutMix),
  };
}
/** The one builder used by initial shot creation and every later insertion. */
export function shotCutClips(input: {
  segmentId: string;
  segmentRevision: number;
  inPTS: string;
  outPTS: string;
  timebase: { num: number; den: number };
  streams: Array<{ index: number; kind: 'video' | 'audio' }>;
  fps: { num: number; den: number };
  startFrame: string;
  videoTrackId: string;
  audioTrackId: string;
  ids: { video: string; audio: string; link: string };
}): Clip[] {
  const video = input.streams.filter((s) => s.kind === 'video').map((s) => s.index);
  const audio = input.streams.filter((s) => s.kind === 'audio').map((s) => s.index);
  const duration =
    editorFrame(input.outPTS, input.timebase, input.fps) -
    editorFrame(input.inPTS, input.timebase, input.fps);
  if (!video.length) throw new EditorError('EDITOR_SOURCE_UNAVAILABLE', [input.segmentId]);
  if (duration <= 0n) throw new EditorError('EDITOR_RANGE_INVALID', [input.segmentId]);
  const base = {
    revision: 1,
    archived: false,
    segmentId: input.segmentId,
    segmentRevision: input.segmentRevision,
    sourceInPTS: input.inPTS,
    sourceOutPTS: input.outPTS,
    startFrame: input.startFrame,
    durationFrames: duration.toString(),
    linkedGroupId: audio.length ? input.ids.link : null,
    splitFromClipId: null,
    compositionGroupId: null,
    enabled: true,
    locked: false,
    speed: { num: 1, den: 1 },
    ...structuredClone(shotCutMix),
    fit: {
      mode: 'contain' as const,
      crop: { x: 0, y: 0, width: 1, height: 1 },
      background: '#000000',
    },
    origin: null,
  };
  return [
    { ...base, id: input.ids.video, trackId: input.videoTrackId, streams: video, lanes: ['video'] },
    ...(audio.length
      ? [
          {
            ...structuredClone(base),
            id: input.ids.audio,
            trackId: input.audioTrackId,
            streams: audio,
            lanes: ['audio'] as Clip['lanes'],
          },
        ]
      : []),
  ];
}

/** A butt-joined video sequence, moving every linked lane exactly once in a single move set. */
export function reorderShotCut(document: TimelineDocumentV1, videoClipIds: string[]) {
  const video = document.clips.filter((c) => !c.archived && c.lanes.includes('video'));
  if (
    videoClipIds.length !== video.length ||
    new Set(videoClipIds).size !== video.length ||
    video.some((c) => !videoClipIds.includes(c.id))
  )
    throw new EditorError('EDITOR_ORDER_INVALID');
  let frame = 0n;
  const moves: Array<{ clipId: string; trackId: string; startFrame: string }> = [];
  for (const id of videoClipIds) {
    const clip = video.find((c) => c.id === id);
    if (!clip) throw new EditorError('EDITOR_NOT_FOUND', [id]);
    const linked = document.clips.filter(
      (c) =>
        !c.archived &&
        (c.id === id || (clip.linkedGroupId !== null && c.linkedGroupId === clip.linkedGroupId)),
    );
    const delta = frame - BigInt(clip.startFrame);
    for (const c of linked)
      moves.push({
        clipId: c.id,
        trackId: c.trackId,
        startFrame: (BigInt(c.startFrame) + delta).toString(),
      });
    frame += BigInt(clip.durationFrames);
  }
  return {
    kind: 'move' as const,
    moves,
    linkedClipIds: moves.map((m) => m.clipId),
    rippleTrackIds: [],
    rippleFromFrame: '0',
    rippleDeltaFrames: '0',
  };
}
