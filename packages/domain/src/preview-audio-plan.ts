import type { RenderSpecV1 } from '../../contracts/src/editor-render';
import { isFilmRenderSpec } from '../../contracts/src/editor-render';
import type {
  PreviewAudioClip,
  PreviewAudioPlan,
  PreviewAudioEnvelope,
} from '../../contracts/src/preview-audio';
import type { TimelineDocumentV1 } from '../../contracts/src/studio-editor';
import { EditorError } from '../../contracts/src/studio-editor';
import { editorSha256 } from './editor-canonical';

export function previewAudioPlan(
  spec: RenderSpecV1,
  parts: RenderSpecV1[] = [],
  soloTrackIds: readonly string[] = [],
): PreviewAudioPlan {
  const solo = new Set(soloTrackIds);
  const byDigest = new Map(parts.map((p) => [editorSha256(p), p]));
  const clips: PreviewAudioClip[] = [],
    ducking: PreviewAudioPlan['ducking'] = [];
  let nativeEligible = true;
  const frame = (s: RenderSpecV1, v: string) =>
    Number((BigInt(v) * 48000n * BigInt(s.output.fpsDen)) / BigInt(s.output.fpsNum));
  const add = (s: RenderSpecV1, prefix: string, offset: number) => {
    const trackLength = isFilmRenderSpec(s)
      ? frame(s, s.renderRange.endFrame)
      : Math.max(
          0,
          ...s.tracks.flatMap((t) =>
            t.clips.map((c) => frame(s, String(BigInt(c.startFrame) + BigInt(c.durationFrames)))),
          ),
        );
    const local: PreviewAudioClip[] = [];
    const fades = (
      f: TimelineDocumentV1['clips'][number]['fades'],
      start: number,
      length: number,
    ) => {
      const out: PreviewAudioEnvelope[] = [];
      for (const edge of ['in', 'out'] as const) {
        const fade = f[edge];
        if (!fade) continue;
        const n = fade.unit === 'samples' ? Number(fade.length) : frame(s, fade.length);
        if (n)
          out.push({
            start: offset + start + (edge === 'out' ? length - n : 0),
            length: n,
            edge,
            curve: fade.curve === 'equal_power' ? 'qsin' : 'tri',
          });
      }
      return out;
    };
    for (const track of s.tracks)
      for (const c of track.clips) {
        if (
          c.archived ||
          !c.lanes.includes('audio') ||
          (isFilmRenderSpec(s) && solo.size && !solo.has(track.id))
        )
          continue;
        const source = s.sources.find((p) => p.clipId === c.id);
        if (!source?.streams.some((p) => p.kind === 'audio')) continue;
        if (source.streams.filter((p) => p.kind === 'audio').length !== 1)
          throw new EditorError('EDITOR_FEATURE_UNSUPPORTED');
        const start = frame(s, c.startFrame),
          end = frame(s, String(BigInt(c.startFrame) + BigInt(c.durationFrames)));
        const before = s.transitions.find(
          (t) => t.kind === 'audio_crossfade' && t.toClipId === c.id,
        );
        const after = s.transitions.find(
          (t) => t.kind === 'audio_crossfade' && t.fromClipId === c.id,
        );
        const pre =
          before?.kind === 'audio_crossfade' ? Math.floor(Number(before.durationSamples) / 2) : 0;
        const post =
          after?.kind === 'audio_crossfade'
            ? Number(after.durationSamples) - Math.floor(Number(after.durationSamples) / 2)
            : 0;
        const length = end - start + pre + post,
          dest = start - pre;
        const sourceSample = (v: string) =>
          Number(
            (BigInt(v) * BigInt(source.sourceTimebase.num) * 48000n) /
              BigInt(source.sourceTimebase.den),
          );
        const envelopes = [...fades(c.fades, dest, length), ...fades(track.fades, 0, trackLength)];
        if (before?.kind === 'audio_crossfade')
          envelopes.push({
            start: offset + dest,
            length: Number(before.durationSamples),
            edge: 'in',
            curve: before.curve === 'equal_power' ? 'qsin' : 'tri',
          });
        if (after?.kind === 'audio_crossfade')
          envelopes.push({
            start: offset + dest + length - Number(after.durationSamples),
            length: Number(after.durationSamples),
            edge: 'out',
            curve: after.curve === 'equal_power' ? 'qsin' : 'tri',
          });
        const enabled = c.enabled && track.enabled && !track.archived && !c.muted && !track.muted;
        const audio: PreviewAudioClip = {
          streamIndex: source.streams.find((stream) => stream.kind === 'audio')?.index ?? 0,
          id: prefix + c.id,
          trackId: prefix + c.trackId,
          sourceId: source.sourceId,
          sourceStart: sourceSample(c.sourceInPTS) - pre,
          sourceEnd: sourceSample(c.sourceOutPTS) + post,
          start: offset + dest,
          length,
          gain:
            enabled && s.output.audioPolicy !== 'silent'
              ? 10 ** ((c.gainDb + track.gainDb) / 20)
              : 0,
          envelopes,
        };
        local.push(audio);
        clips.push(audio);
        nativeEligible &&=
          c.lanes.includes('video') && enabled && audio.gain === 1 && !envelopes.length;
      }
    for (const route of s.ducking.filter((r) => r.enabled)) {
      nativeEligible = false;
      const endpoint = (points: typeof route.dialogueSources) =>
        local
          .filter((c) =>
            points.some((p) => prefix + p.id === (p.kind === 'clip' ? c.id : c.trackId)),
          )
          .map((c) => c.id);
      ducking.push({
        ...route.profile,
        keys: endpoint(route.dialogueSources),
        destinations: endpoint(route.destinations),
      });
    }
    return local;
  };
  if (isFilmRenderSpec(spec)) {
    nativeEligible = false;
    const film = spec;
    const sceneKeys = new Map<string, string[]>();
    for (const span of film.spans)
      if (span.kind === 'scene' && !solo.size) {
        const identity = film.parts[span.bedPart];
        const part = identity && byDigest.get(identity.digest);
        if (!part) throw new EditorError('EDITOR_SOURCE_UNAVAILABLE');
        const added = add(part, span.refId + ':', frame(film, span.startFrame));
        sceneKeys.set(
          span.refId,
          added
            .filter((c) => {
              const clip = part.tracks
                .flatMap((t) => t.clips)
                .find((p) => span.refId + ':' + p.id === c.id);
              const track = part.tracks.find((t) => span.refId + ':' + t.id === c.trackId);
              return clip?.audioRole === 'dialogue' || track?.audioRole === 'dialogue';
            })
            .map((c) => c.id),
        );
      }
    const firstRoute = ducking.length;
    add(film, 'film:', 0);
    film.ducking
      .filter((r) => r.enabled)
      .forEach((route, i) => {
        ducking[firstRoute + i]?.keys.push(
          ...(route.sceneDialogueRefIds ?? []).flatMap((id) => sceneKeys.get(id) ?? []),
        );
      });
  } else add(spec, '', 0);
  if (
    clips.some((c) => ![c.sourceStart, c.sourceEnd, c.start, c.length].every(Number.isSafeInteger))
  )
    throw new EditorError('EDITOR_TIME_OVERFLOW');
  return {
    contentItemId: spec.contentId,
    durationSamples: frame(spec, spec.output.frameCount),
    clips,
    ducking,
    nativeEligible,
    disclosures: [
      ...(solo.size ? ['Solo chỉ áp dụng khi xem thử.'] : []),
      ...(ducking.length ? ['Ducking: xem thử xấp xỉ · bản Xuất chính xác theo FFmpeg'] : []),
    ],
  };
}
