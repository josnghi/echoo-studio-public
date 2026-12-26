import {
  EditorError,
  type EditorLibrarySceneView,
  type EditorOperation,
  type FilmDocumentV1,
  type FilmSpan,
  type TimelineDocumentV1,
} from '../../contracts/src/studio-editor';
import type { StudioSceneCreativeDetailView } from '../../contracts/src/studio';
import type { EditorLibraryImportedSourceView } from '../../contracts/src/editor-import';
import { planImportedAudio } from '../../contracts/src/editor-import-audio';

export type VoiceLineLink = NonNullable<TimelineDocumentV1['clips'][number]['voiceLine']>;
export type VoiceLine = VoiceLineLink & {
  sceneOrder: number;
  shotOrder: number;
  text: string;
  range: { startFrame: string; endFrame: string } | null;
};

export function voiceLinesForScene(
  span: FilmSpan,
  scene: StudioSceneCreativeDetailView,
  library: EditorLibrarySceneView | undefined,
  pinned: TimelineDocumentV1 | undefined,
): VoiceLine[] {
  const placements = new Map<string, { startFrame: string; endFrame: string }>();
  const start = BigInt(span.startFrame);
  const end = BigInt(span.endFrame);
  if (pinned) {
    const activeVideo = new Set(
      pinned.tracks
        .filter((track) => !track.archived && track.enabled && track.kind === 'video')
        .map((track) => track.id),
    );
    const byAssembly = new Map(
      library?.shots.flatMap((shot) =>
        shot.assemblies.map((assembly) => [assembly.assemblyId, shot] as const),
      ),
    );
    for (const group of pinned.compositionGroups) {
      const shot = byAssembly.get(group.childAssemblyId);
      if (!shot) continue;
      const mapped = new Set(group.mapping.clips.map(([, clipId]) => clipId));
      const clips = pinned.clips.filter(
        (clip) =>
          (mapped.has(clip.id) || clip.compositionGroupId === group.id) &&
          !clip.archived &&
          clip.enabled &&
          clip.lanes.includes('video') &&
          activeVideo.has(clip.trackId),
      );
      if (!clips.length) continue;
      let from = end;
      let to = start;
      for (const clip of clips) {
        const at = start + BigInt(clip.startFrame);
        const out = at + BigInt(clip.durationFrames);
        if (at < from) from = at;
        if (out > to) to = out > end ? end : out;
      }
      const key = shot.shotId ?? shot.key;
      const previous = placements.get(key);
      if (to > from && (!previous || from < BigInt(previous.startFrame)))
        placements.set(key, { startFrame: String(from), endFrame: String(to) });
    }
  }
  const shots = scene.shots?.filter((shot) => !shot.archived) ?? [
    {
      shotId: 'legacy_primary',
      shotOrder: 1,
      dialogue: scene.dialogue,
      voiceOver: scene.voiceOver,
    },
  ];
  return shots.flatMap((shot) => {
    const range =
      placements.get(shot.shotId) ??
      (pinned && pinned.compositionGroups.length === 0 && shots.length === 1
        ? { startFrame: span.startFrame, endFrame: span.endFrame }
        : null);
    return (
      [
        ['dialogue', shot.dialogue],
        ['voice_over', shot.voiceOver],
      ] as const
    )
      .filter(([, text]) => text.trim().length > 0)
      .map(([kind, text]) => ({
        refId: span.id,
        shotKey: shot.shotId,
        kind,
        text: text.trim(),
        range,
        sceneOrder: scene.sceneOrder,
        shotOrder: shot.shotOrder ?? 1,
      }));
  });
}

export function voiceLineMatches(a: VoiceLineLink | undefined, b: VoiceLineLink) {
  return !!a && a.refId === b.refId && a.shotKey === b.shotKey && a.kind === b.kind;
}

export function planVoiceRecording(input: {
  document: FilmDocumentV1;
  line: VoiceLine;
  source: EditorLibraryImportedSourceView;
  segmentId: string;
  segmentRevision: number;
  timelineEnd: string;
  id: (kind: string) => string;
}) {
  const { document, line, source } = input;
  if (!line.range) throw new EditorError('EDITOR_RANGE_INVALID');
  const start = BigInt(line.range.startFrame),
    end = BigInt(line.range.endFrame);
  if (start >= end || end > BigInt(input.timelineEnd))
    throw new EditorError('EDITOR_RANGE_INVALID');
  const audio = source.probe.streams.find((stream) => stream.kind === 'audio');
  if (!audio?.endPTS) throw new EditorError('EDITOR_SOURCE_UNAVAILABLE');
  const fps = document.output.fps;
  const shotOutPTS =
    ((end - start) * BigInt(fps.den) * BigInt(audio.timebase.den)) /
    (BigInt(fps.num) * BigInt(audio.timebase.num));
  const trimmed = shotOutPTS < BigInt(audio.endPTS);
  const bounded = trimmed
    ? {
        ...source,
        probe: {
          ...source.probe,
          streams: source.probe.streams.map((stream) =>
            stream === audio ? { ...audio, endPTS: String(shotOutPTS) } : stream,
          ),
        },
      }
    : source;
  const previous = document.clips
    .filter(
      (clip) =>
        !clip.archived && clip.audioRole === 'dialogue' && voiceLineMatches(clip.voiceLine, line),
    )
    .map((clip) => clip.id);
  const plan = planImportedAudio({
    ...input,
    document: { ...document, clips: document.clips.filter((clip) => !previous.includes(clip.id)) },
    source: bounded,
    role: 'dialogue',
    startFrame: start,
    timelineEnd: BigInt(input.timelineEnd),
    film: true,
  });
  const voiceLine = { refId: line.refId, shotKey: line.shotKey, kind: line.kind };
  const operations: EditorOperation[] = [
    ...(previous.length
      ? [{ kind: 'delete' as const, clipIds: previous, linkedClipIds: previous }]
      : []),
    ...plan.operations.map((op) =>
      op.kind === 'insert' ? { ...op, clip: { ...op.clip, voiceLine } } : op,
    ),
  ];
  return { operations, trimmed, trackId: plan.trackId };
}
