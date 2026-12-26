import { editorSha256 } from './editor-canonical';
import type { VideoTransitionParameters } from './editor-video-transitions';
import { resolveVideoTransitionPreset } from './editor-video-transitions';
export { resolveVideoTransitionPreset, VIDEO_TRANSITION_PRESETS } from './editor-video-transitions';
import { StudioRenderError } from '../../contracts/src/studio-render';
import { EditorError, editorId, type TimelineDocumentV1 } from '../../contracts/src/studio-editor';
import type { RenderOutputPreset, RenderSpecV1 } from '../../contracts/src/editor-render';
import { editorTime, renderFrameSample, validateTimelineDocument } from './editor';
import { usesFilmLoudnessPostLimiter } from './render-loudness';
export function videoTransitionVerificationDigest(input: {
  presetId: string;
  presetVersion: number;
  parameters: VideoTransitionParameters;
}): string {
  return editorSha256({
    schema: 'm07_video_transition_v1',
    presetId: input.presetId,
    presetVersion: input.presetVersion,
    parameters: input.parameters,
  });
}
export const TIKTOK_RENDER_PRESET: RenderOutputPreset = {
  presetId: 'tiktok_vertical_9x16',
  presetVersion: 1,
  width: 1080,
  height: 1920,
  fps: { num: 30, den: 1 },
  pixelFormat: 'yuv420p',
  colorSpace: 'bt709',
  transfer: 'bt709',
  colorRange: 'limited',
  fitPolicy: 'contain',
  background: '#000000',
  audioPolicy: 'trim_pad_to_video',
  sampleRate: 48000,
  channels: 2,
  container: 'mp4',
  videoEncoder: 'libx264',
  audioEncoder: 'aac',
  encoderOptions: [
    { key: 'crf', value: '18' },
    { key: 'preset', value: 'medium' },
    { key: 'g', value: '60' },
  ],
  metadataPolicy: 'strip',
};
export const LOCAL_RENDER_COMPILER_VERSION = 'm07_local_render_4';
export const RENDER_POLICY = { timeoutMs: 3600000, leaseMs: 30000, heartbeatMs: 5000 } as const;
type Doc = TimelineDocumentV1;
type Clip = Doc['clips'][number];
type Track = Doc['tracks'][number];
type Fades = Clip['fades'];
export type RenderFilter =
  | 'color'
  | 'anullsrc'
  | 'setpts'
  | 'trim'
  | 'fps'
  | 'scale'
  | 'crop'
  | 'pad'
  | 'setsar'
  | 'format'
  | 'fade'
  | 'geq'
  | 'overlay'
  | 'xfade'
  | 'asetpts'
  | 'atrim'
  | 'aresample'
  | 'aformat'
  | 'volume'
  | 'afade'
  | 'adelay'
  | 'amix'
  | 'apad'
  | 'sidechaincompress'
  | 'amerge'
  | 'aeval'
  | 'alimiter'
  | `astats@filmtrack${number}`
  | 'loudnorm'
  | 'null'
  | 'anull';
/** Keys are graph inputs, independent of which signals are eventually sent to a mix output (H-e). */
export type RenderFilterNode = {
  label: string;
  media: 'video' | 'audio';
  filter: RenderFilter;
  options: string;
  inputs: string[];
};
export type RenderGraph = {
  nodes: RenderFilterNode[];
  outputs: {
    video: string | null;
    audio: string | null;
  };
};
export type CompiledLocalRender = {
  loudnessAnalysis?: { arguments: string[] };
  graph: RenderGraph;
  arguments: string[];
  inputIndices: number[];
  mimeType: 'video/mp4' | 'audio/wav';
};
function invalid(): never {
  throw new EditorError('EDITOR_MIX_INVALID');
}
function required<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) invalid();
  return value;
}
const number = (n: number) => {
  if (!Number.isFinite(n) || Math.abs(n) > Number.MAX_SAFE_INTEGER)
    throw new EditorError('EDITOR_TIME_OVERFLOW');
  return String(n);
};
const seconds = (n: bigint, rate: number) => number(Number(n) / rate);
export type RenderAudioPlan = Pick<
  Doc,
  'tracks' | 'clips' | 'compositionGroups' | 'transitions' | 'ducking'
>;
export type FilmAudioInputs = {
  bedInput: number;
  dialogueKeyInputs: Readonly<Record<string, number>>;
  suppressSceneAudio?: boolean;
  measureTracks?: boolean;
};
/** Shared DSP graph builder. A Film supplies an audio plan, never a TimelineDocumentV1. */
export function compileRenderGraphPlan(
  spec: RenderSpecV1,
  inputIndex: Readonly<Record<string, number>>,
  d: RenderAudioPlan,
  film?: FilmAudioInputs,
) {
  const o = spec.output,
    start = editorTime(spec.renderRange.startFrame),
    end = editorTime(spec.renderRange.endFrame);
  // Validate every label-bearing ID even when its node is disabled/pruned. IDs never become labels.
  for (const v of [...d.tracks, ...d.clips, ...d.compositionGroups, ...d.ducking])
    editorId.parse(v.id);
  const groupMap = new Map(d.compositionGroups.map((g) => [g.id, g]));
  const visited = new Set<string>();
  function visitGroup(id: string, ancestry: Set<string>) {
    if (ancestry.has(id)) invalid();
    if (visited.has(id)) return;
    const g = groupMap.get(id);
    if (!g) invalid();
    for (const [, child] of g.mapping.groups ?? []) visitGroup(child, new Set([...ancestry, id]));
    visited.add(id);
  }
  for (const g of groupMap.keys()) visitGroup(g, new Set());
  const nodes: RenderFilterNode[] = [];
  const node = (media: 'video' | 'audio', filter: RenderFilter, inputs: string[], options = '') => {
    const label = `n${String(nodes.length)}`;
    nodes.push({ label, media, filter, options, inputs });
    return label;
  };
  const a = (f: RenderFilter, ins: string[], opts = '') => node('audio', f, ins, opts);
  const v = (f: RenderFilter, ins: string[], opts = '') => node('video', f, ins, opts);
  const frameSamples = (frame: string) =>
    BigInt(renderFrameSample(frame, o.sampleRate, o.fpsNum, o.fpsDen));
  const sampleEnd = frameSamples(String(end));
  const extent = film
    ? end
    : d.clips.reduce((max, c) => {
        const e = editorTime(c.startFrame) + editorTime(c.durationFrames);
        return e > max ? e : max;
      }, 0n);
  const trackSpan = frameSamples(String(extent));
  const mix = (labels: string[]) =>
    labels.length === 1
      ? required(labels[0])
      : labels.length
        ? a(
            'amix',
            labels,
            `inputs=${String(labels.length)}:duration=longest:normalize=0:dropout_transition=0`,
          )
        : a(
            'anullsrc',
            [],
            `r=${String(o.sampleRate)}:cl=stereo:d=${seconds(sampleEnd, o.sampleRate)}`,
          );
  const gain = (label: string, x: Clip | Track) =>
    a(
      'volume',
      [label],
      x.muted || !x.enabled || x.archived ? '0' : `${number(x.gainDb)}dB:precision=float`,
    );
  function fadeAudio(label: string, fades: Fades, length: bigint) {
    let result = label;
    for (const edge of ['in', 'out'] as const) {
      const f = fades[edge];
      if (!f) continue;
      const n = f.unit === 'frames' ? frameSamples(f.length) : editorTime(f.length);
      if (!n) continue;
      if (n > length) throw new EditorError('EDITOR_RANGE_INVALID');
      result = a(
        'afade',
        [result],
        `t=${edge}:ss=${edge === 'in' ? '0' : String(length - n)}:ns=${String(n)}:curve=${f.curve === 'equal_power' ? 'qsin' : 'tri'}`,
      );
    }
    return result;
  }
  function fadeVideo(label: string, fades: Fades, length: bigint, global = false) {
    let result = label;
    for (const edge of ['in', 'out'] as const) {
      const f = fades[edge];
      if (!f) continue;
      const n =
        f.unit === 'frames'
          ? editorTime(f.length)
          : (editorTime(f.length) * BigInt(o.fpsNum)) / BigInt(o.sampleRate * o.fpsDen);
      if (!n) continue;
      if (n > length) throw new EditorError('EDITOR_RANGE_INVALID');
      const startSeconds = number((Number(edge === 'in' ? 0n : length - n) * o.fpsDen) / o.fpsNum);
      const durationSeconds = number((Number(n) * o.fpsDen) / o.fpsNum);
      if (f.curve === 'equal_power') {
        const fraction =
          edge === 'in'
            ? `(T-${startSeconds})/${durationSeconds}`
            : `1-(T-${startSeconds})/${durationSeconds}`;
        result = v(
          'geq',
          [result],
          `r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='alpha(X,Y)*sin(PI/2*min(1,max(0,${fraction})))'`,
        );
      } else
        result = v(
          'fade',
          [result],
          global
            ? `t=${edge}:st=${startSeconds}:d=${durationSeconds}:alpha=1`
            : `t=${edge}:s=${edge === 'in' ? '0' : String(length - n)}:n=${String(n)}:alpha=1`,
        );
    }
    return result;
  }
  let background = v(
    'color',
    [],
    `c=${o.background.replace('#', '0x')}:s=${String(o.width)}x${String(o.height)}:r=${String(o.fpsNum)}/${String(o.fpsDen)}:d=${number((Number(end) * o.fpsDen) / o.fpsNum)}`,
  );
  const audible = new Map<string, string>();
  const trackClips = new Map<string, Clip[]>();
  const inputs = new Set<number>();
  const videoTransitions = d.transitions.filter((tr) => tr.kind === 'video');
  const videoDone = new Set<string>();
  const allClips = spec.tracks.flatMap((t) => t.clips);
  function transitionChain(member: Clip) {
    let head = member;
    const seen = new Set<string>();
    while (true) {
      if (seen.has(head.id)) throw new EditorError('EDITOR_DOCUMENT_INVALID');
      seen.add(head.id);
      const incoming = videoTransitions.find((tr) => tr.toClipId === head.id);
      if (!incoming) break;
      head = required(allClips.find((c) => c.id === incoming.fromClipId));
    }
    const chain: Clip[] = [head];
    while (true) {
      const next = videoTransitions.find((tr) => tr.fromClipId === required(chain.at(-1)).id);
      if (!next) break;
      if (chain.some((c) => c.id === next.toClipId))
        throw new EditorError('EDITOR_DOCUMENT_INVALID');
      chain.push(required(allClips.find((c) => c.id === next.toClipId)));
    }
    let acc = '',
      cum = 0n;
    for (const c of chain) {
      const track = required(spec.tracks.find((t) => t.id === c.trackId));
      if (!track.enabled || track.archived || !c.enabled || c.archived)
        throw new EditorError('EDITOR_FEATURE_UNSUPPORTED', [c.id]);
      const pin = required(spec.sources.find((p) => p.clipId === c.id));
      const idx = inputIndex[pin.assetId];
      if (idx === undefined || !Number.isSafeInteger(idx) || idx < 0 || idx > 511)
        throw new EditorError('EDITOR_SOURCE_UNAVAILABLE', [c.id]);
      inputs.add(idx);
      const stream = required(pin.streams.find((s) => s.kind === 'video'));
      const incoming = videoTransitions.find((tr) => tr.toClipId === c.id),
        outgoing = videoTransitions.find((tr) => tr.fromClipId === c.id);
      const pre = incoming ? editorTime(incoming.durationFrames) / 2n : 0n;
      const outDur = outgoing ? editorTime(outgoing.durationFrames) : 0n,
        post = outDur - outDur / 2n;
      const n = editorTime(c.durationFrames),
        extended = pre + n + post;
      const time = (frames: bigint) => (Number(frames) * o.fpsDen) / o.fpsNum;
      const sourceIn =
        (Number(editorTime(c.sourceInPTS)) * pin.sourceTimebase.num) / pin.sourceTimebase.den -
        time(pre);
      const sourceOut =
        (Number(editorTime(c.sourceOutPTS)) * pin.sourceTimebase.num) / pin.sourceTimebase.den +
        time(post);
      if (sourceIn < 0) throw new EditorError('EDITOR_HANDLE_TOO_SHORT');
      let label = v('setpts', [`${String(idx)}:${String(stream.index)}`], 'PTS-STARTPTS');
      label = v('trim', [label], `start=${number(sourceIn)}:end=${number(sourceOut)}`);
      label = v('setpts', [label], 'PTS-STARTPTS');
      label = v('fps', [label], `fps=${String(o.fpsNum)}/${String(o.fpsDen)}:round=up`);
      label = v('trim', [label], `start_frame=0:end_frame=${String(extended)}`);
      label = v('setpts', [label], 'PTS-STARTPTS');
      if (c.fit.mode === 'crop') {
        const crop = c.fit.crop;
        label = v(
          'crop',
          [label],
          `w=iw*${number(crop.width)}:h=ih*${number(crop.height)}:x=iw*${number(crop.x)}:y=ih*${number(crop.y)}`,
        );
      }
      label = v(
        'scale',
        [label],
        `${String(o.width)}:${String(o.height)}:force_original_aspect_ratio=${c.fit.mode === 'crop' ? 'increase' : 'decrease'}:force_divisible_by=2`,
      );
      label =
        c.fit.mode === 'crop'
          ? v('crop', [label], `${String(o.width)}:${String(o.height)}`)
          : v(
              'pad',
              [label],
              `${String(o.width)}:${String(o.height)}:(ow-iw)/2:(oh-ih)/2:${c.fit.background.replace('#', '0x')}`,
            );
      label = v('setsar', [label], '1');
      label = v('format', [label], 'rgba');
      label = fadeVideo(label, c.opacityFades, extended);
      if (incoming) {
        const preset = resolveVideoTransitionPreset(
          incoming.presetId,
          incoming.presetVersion,
          incoming.parameters,
        );
        if (!preset) throw new EditorError('EDITOR_FEATURE_UNSUPPORTED', [incoming.id]);
        acc = v(
          'xfade',
          [acc, label],
          `transition=${preset.ffmpegTransition}:duration=${number(time(editorTime(incoming.durationFrames)))}:offset=${number(time(cum - pre))}`,
        );
        acc = v('format', [acc], 'rgba');
      } else acc = label;
      cum += n;
      videoDone.add(c.id);
    }
    acc = v(
      'setpts',
      [acc],
      `PTS+${number((Number(editorTime(head.startFrame)) * o.fpsDen) / o.fpsNum)}/TB`,
    );
    if (chain.every((c) => c.trackId === head.trackId))
      acc = fadeVideo(
        acc,
        required(spec.tracks.find((t) => t.id === head.trackId)).opacityFades,
        extent,
        true,
      );
    background = v(
      'overlay',
      [background, acc],
      'eof_action=pass:repeatlast=0:shortest=0:format=auto',
    );
  }
  for (const t of [...spec.tracks].sort(
    (a, b) => a.order - b.order || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  )) {
    for (const c of t.clips) {
      if (c.archived) continue;
      const pin = spec.sources.find((s) => s.clipId === c.id);
      const idx = pin && inputIndex[pin.assetId];
      if (
        !pin ||
        idx === undefined ||
        !Number.isSafeInteger(idx) ||
        idx < 0 ||
        idx > (film ? 1023 : 511)
      )
        throw new EditorError('EDITOR_SOURCE_UNAVAILABLE', [c.id]);
      if (c.speed.num !== c.speed.den) throw new EditorError('EDITOR_FEATURE_UNSUPPORTED');
      inputs.add(idx);
      const origin = editorTime(c.startFrame),
        duration = editorTime(c.durationFrames);
      const inSeconds =
        (Number(editorTime(c.sourceInPTS)) * pin.sourceTimebase.num) / pin.sourceTimebase.den;
      const outSeconds =
        (Number(editorTime(c.sourceOutPTS)) * pin.sourceTimebase.num) / pin.sourceTimebase.den;
      for (const stream of pin.streams) {
        const input = `${String(idx)}:${String(stream.index)}`;
        if (
          stream.kind === 'video' &&
          c.lanes.includes('video') &&
          t.enabled &&
          c.enabled &&
          !t.archived
        ) {
          if (videoTransitions.some((tr) => tr.fromClipId === c.id || tr.toClipId === c.id)) {
            if (!videoDone.has(c.id)) transitionChain(c);
          } else {
            let label = v('setpts', [input], 'PTS-STARTPTS');
            label = v('trim', [label], `start=${number(inSeconds)}:end=${number(outSeconds)}`);
            label = v('setpts', [label], 'PTS-STARTPTS');
            label = v('fps', [label], `fps=${String(o.fpsNum)}/${String(o.fpsDen)}:round=up`);
            if (c.fit.mode === 'crop') {
              const crop = c.fit.crop;
              label = v(
                'crop',
                [label],
                `w=iw*${number(crop.width)}:h=ih*${number(crop.height)}:x=iw*${number(crop.x)}:y=ih*${number(crop.y)}`,
              );
            }
            label = v(
              'scale',
              [label],
              `${String(o.width)}:${String(o.height)}:force_original_aspect_ratio=${c.fit.mode === 'crop' ? 'increase' : 'decrease'}:force_divisible_by=2`,
            );
            label =
              c.fit.mode === 'crop'
                ? v('crop', [label], `${String(o.width)}:${String(o.height)}`)
                : v(
                    'pad',
                    [label],
                    `${String(o.width)}:${String(o.height)}:(ow-iw)/2:(oh-ih)/2:${c.fit.background.replace('#', '0x')}`,
                  );
            label = v('setsar', [label], '1');
            label = v('format', [label], 'rgba');
            label = fadeVideo(label, c.opacityFades, duration);
            label = v(
              'setpts',
              [label],
              `PTS+${number((Number(origin) * o.fpsDen) / o.fpsNum)}/TB`,
            );
            label = fadeVideo(label, t.opacityFades, extent, true);
            background = v(
              'overlay',
              [background, label],
              'eof_action=pass:repeatlast=0:shortest=0:format=auto',
            );
          }
        }
        if (
          stream.kind === 'audio' &&
          c.lanes.includes('audio') &&
          (spec.outputRole !== 'dialogue_key' ||
            c.audioRole === 'dialogue' ||
            t.audioRole === 'dialogue')
        ) {
          let sampleIn =
            (editorTime(c.sourceInPTS) * BigInt(pin.sourceTimebase.num) * BigInt(o.sampleRate)) /
            BigInt(pin.sourceTimebase.den);
          let sampleOut =
            (editorTime(c.sourceOutPTS) * BigInt(pin.sourceTimebase.num) * BigInt(o.sampleRate)) /
            BigInt(pin.sourceTimebase.den);
          let dest = frameSamples(c.startFrame),
            length = frameSamples(String(origin + duration)) - dest;
          const before = d.transitions.find(
            (tr) => tr.kind === 'audio_crossfade' && tr.toClipId === c.id,
          );
          const after = d.transitions.find(
            (tr) => tr.kind === 'audio_crossfade' && tr.fromClipId === c.id,
          );
          const pre =
            before?.kind === 'audio_crossfade' ? editorTime(before.durationSamples) / 2n : 0n;
          const post =
            after?.kind === 'audio_crossfade'
              ? editorTime(after.durationSamples) - editorTime(after.durationSamples) / 2n
              : 0n;
          if (sampleIn < pre || dest < pre) throw new EditorError('EDITOR_HANDLE_TOO_SHORT');
          sampleIn -= pre;
          sampleOut += post;
          dest -= pre;
          length += pre + post;
          // G1.5b: decode from stream start; trim only after decoder priming and resampling.
          let label = a('asetpts', [input], 'PTS-STARTPTS');
          label = a('aresample', [label], String(o.sampleRate));
          label = a('aformat', [label], 'sample_fmts=flt:channel_layouts=stereo');
          label = a(
            'atrim',
            [label],
            `start_sample=${String(sampleIn)}:end_sample=${String(sampleOut)}`,
          );
          label = a('asetpts', [label], 'N/SR/TB');
          label = a('apad', [label], `whole_len=${String(length)}`);
          label = a('atrim', [label], `end_sample=${String(length)}`);
          label = gain(label, c);
          label = fadeAudio(label, c.fades, length);
          if (before?.kind === 'audio_crossfade')
            label = a(
              'afade',
              [label],
              `t=in:ss=0:ns=${before.durationSamples}:curve=${before.curve === 'equal_power' ? 'qsin' : 'tri'}`,
            );
          if (after?.kind === 'audio_crossfade')
            label = a(
              'afade',
              [label],
              `t=out:ss=${String(length - editorTime(after.durationSamples))}:ns=${after.durationSamples}:curve=${after.curve === 'equal_power' ? 'qsin' : 'tri'}`,
            );
          label = a('adelay', [label], `${String(dest)}S:all=1`);
          label = a('apad', [label], `whole_len=${String(sampleEnd)}`);
          label = a('atrim', [label], `end_sample=${String(sampleEnd)}`);
          label = gain(label, t);
          label = fadeAudio(label, t.fades, trackSpan);
          const prior = audible.get(c.id);
          audible.set(c.id, prior ? mix([prior, label]) : label);
          trackClips.set(t.id, [...(trackClips.get(t.id) ?? []), c]);
        }
      }
    }
  }
  const endpoint = (e: { kind: 'clip' | 'track'; id: string }) =>
    e.kind === 'clip'
      ? [audible.get(e.id)].filter((s): s is string => !!s)
      : [...new Set((trackClips.get(e.id) ?? []).map((c) => required(audible.get(c.id))))];
  const processed = new Map(audible);
  if (spec.outputRole !== 'dialogue_key')
    for (const route of d.ducking.filter((r) => r.enabled)) {
      const keys = [
        ...route.dialogueSources.flatMap(endpoint),
        ...(film?.dialogueKeyInputs[route.id] === undefined
          ? []
          : [`${String(film.dialogueKeyInputs[route.id])}:0`]),
      ];
      const key = mix(keys);
      const p = route.profile;
      for (const c of d.clips.filter((c) =>
        route.destinations.some((e) => e.id === (e.kind === 'clip' ? c.id : c.trackId)),
      )) {
        const dry = processed.get(c.id);
        if (!dry) continue;
        let wet = a(
          'sidechaincompress',
          [dry, key],
          `threshold=${number(10 ** (p.thresholdDb / 20))}:ratio=${number(p.ratio)}:attack=${number(Math.max(0.01, p.attackMs))}:release=${number(Math.max(0.01, p.releaseMs))}:knee=1:link=maximum:detection=peak:level_sc=1:makeup=1`,
        );
        // Bound attenuation without adding dry audio to the compressed mix. The stereo pairs
        // carry dry and wet separately; key input remains detector-only.
        const pairs = a('amerge', [dry, wet], 'inputs=2');
        const floor = number(10 ** (-p.rangeDb / 20));
        wet = a(
          'aeval',
          [pairs],
          `exprs='if(gt(abs(val(0))*${floor},abs(val(2))),val(0)*${floor},val(2))|if(gt(abs(val(1))*${floor},abs(val(3))),val(1)*${floor},val(3))':channel_layout=stereo`,
        );
        processed.set(c.id, wet);
      }
    }
  const trackAudio = new Map<string, string>();
  const meterTrackIds: string[] = [];
  for (const t of d.tracks) {
    const labels = [
      ...new Set((trackClips.get(t.id) ?? []).map((c) => required(processed.get(c.id)))),
    ];
    if (film?.measureTracks && !t.archived) {
      const meter = `astats@filmtrack${meterTrackIds.length}` as const;
      meterTrackIds.push(t.id);
      trackAudio.set(
        t.id,
        a(
          meter,
          [o.audioPolicy === 'silent' ? mix([]) : mix(labels)],
          'measure_perchannel=none:measure_overall=Peak_level',
        ),
      );
    } else if (labels.length) trackAudio.set(t.id, mix(labels));
  }
  // Isolated track buses remain independent through their DSP; composition buses only sum the
  // mapped children. A child group may occur in one parent, never feedback into itself.
  const parent = new Map<string, string>();
  for (const g of d.compositionGroups)
    for (const [, child] of g.mapping.groups ?? []) {
      if (parent.has(child)) invalid();
      parent.set(child, g.id);
    }
  const groupedTracks = new Set<string>();
  function groupBus(id: string): string {
    const g = required(groupMap.get(id));
    const nestedTracks = new Set(
      (g.mapping.groups ?? []).flatMap(([, child]) =>
        required(groupMap.get(child)).mapping.tracks.map(([, t]) => t),
      ),
    );
    const labels = g.mapping.tracks
      .filter(([, t]) => !nestedTracks.has(t))
      .flatMap(([, t]) => {
        const label = trackAudio.get(t);
        if (!label) return [];
        if (groupedTracks.has(t)) invalid();
        groupedTracks.add(t);
        return [label];
      });
    return mix([...labels, ...(g.mapping.groups ?? []).map(([, child]) => groupBus(child))]);
  }
  const groupLabels = d.compositionGroups
    .filter((g) => !parent.has(g.id))
    .map((g) => groupBus(g.id));
  let audio = mix([
    ...(film && !film.suppressSceneAudio
      ? [a('asetpts', [`${String(film.bedInput)}:0`], 'N/SR/TB')]
      : []),
    ...groupLabels,
    ...[...trackAudio].filter(([t]) => !groupedTracks.has(t)).map(([, l]) => l),
  ]);
  if (o.audioPolicy === 'silent') audio = mix([]);
  const limitNormalizedFilm =
    film && usesFilmLoudnessPostLimiter(spec.compilerVersion) && o.normalizeLoudness;
  if (spec.outputRole === 'muxed' && !limitNormalizedFilm)
    audio = a('alimiter', [audio], 'limit=0.95:attack=5:release=50:level=0:latency=1');
  audio = a('apad', [audio], `whole_len=${String(sampleEnd)}`);
  audio = a(
    'atrim',
    [audio],
    `start_sample=${spec.audioSpan.startSample}:end_sample=${spec.audioSpan.endSample}`,
  );
  audio = a('asetpts', [audio], 'N/SR/TB');
  if (spec.outputRole === 'muxed' && o.normalizeLoudness) {
    audio = a('loudnorm', [audio], LOUDNESS_FILTER);
    if (limitNormalizedFilm) {
      // Limit the oversampled signal after normalization. Leave headroom for 48 kHz and AAC.
      audio = a('aresample', [audio], '192000');
      audio = a('alimiter', [audio], 'limit=0.75:attack=5:release=50:level=0:latency=1');
    }
    audio = a('aresample', [audio], '48000');
    const samples = String(BigInt(spec.audioSpan.endSample) - BigInt(spec.audioSpan.startSample));
    audio = a('apad', [audio], `whole_len=${samples}`);
    audio = a('atrim', [audio], `end_sample=${samples}`);
    audio = a('asetpts', [audio], 'N/SR/TB');
  }
  background = v('trim', [background], `start_frame=${String(start)}:end_frame=${String(end)}`);
  background = v('setpts', [background], 'PTS-STARTPTS');
  background = v('format', [background], 'yuv420p');
  const outputs = {
    video:
      film || spec.outputRole === 'audio_bed' || spec.outputRole === 'dialogue_key'
        ? null
        : background,
    audio: spec.outputRole === 'video_only' ? null : audio,
  };
  const graph = { nodes, outputs };
  const inputIndices = [...inputs].sort((a, b) => a - b);
  if (!film && inputIndices.some((idx, i) => idx !== i))
    throw new EditorError('EDITOR_SOURCE_UNAVAILABLE');
  return { graph, inputIndices, meterTrackIds };
}

/** Pure spec -> AST -> argv. No filesystem paths, user filters, subprocesses or I/O. */
export function compileLocalRender(
  spec: RenderSpecV1,
  inputIndex: Readonly<Record<string, number>>,
): CompiledLocalRender {
  if (
    spec.compilerVersion !== 'm07_local_render_1' &&
    spec.compilerVersion !== 'm07_local_render_2' &&
    spec.compilerVersion !== 'm07_local_render_3' &&
    spec.compilerVersion !== LOCAL_RENDER_COMPILER_VERSION
  )
    throw new StudioRenderError('render_spec_invalid');
  if (!spec.outputRole || !spec.audioSpan || !spec.ownerScope || spec.rootOwnerKind !== 'content')
    throw new EditorError('EDITOR_DOCUMENT_INVALID');
  const o = spec.output;
  // Stored v1 jobs retain their literal encoder behavior. New v2 specs snapshot all three
  // options in their immutable output, including the integer profile's two-second GOP.
  const encoderOption = (key: string, legacy: string) => {
    if (spec.compilerVersion === 'm07_local_render_1') return legacy;
    const entries = o.encoderOptions.filter((option) => option.key === key);
    const value = entries.length === 1 ? entries[0]?.value : undefined;
    if (
      !value ||
      (key === 'preset'
        ? ![
            'ultrafast',
            'superfast',
            'veryfast',
            'faster',
            'fast',
            'medium',
            'slow',
            'slower',
            'veryslow',
            'placebo',
          ].includes(value)
        : !/^[0-9]{1,6}$/u.test(value) ||
          Number(value) < (key === 'g' ? 1 : 0) ||
          Number(value) > (key === 'g' ? 100000 : 51))
    )
      throw new EditorError('EDITOR_DOCUMENT_INVALID');
    return value;
  };
  const start = editorTime(spec.renderRange.startFrame),
    end = editorTime(spec.renderRange.endFrame);
  if (start >= end || editorTime(o.frameCount) !== end - start)
    throw new EditorError('EDITOR_RANGE_INVALID');
  if (
    spec.audioSpan.startSample !==
      renderFrameSample(String(start), o.sampleRate, o.fpsNum, o.fpsDen) ||
    spec.audioSpan.endSample !== renderFrameSample(String(end), o.sampleRate, o.fpsNum, o.fpsDen)
  )
    throw new EditorError('EDITOR_RANGE_INVALID');
  const clips = spec.tracks.flatMap((t) => t.clips);
  const d = validateTimelineDocument({
    schemaVersion: 1,
    output: {
      presetId: o.presetId,
      presetVersion: o.presetVersion,
      width: o.width,
      height: o.height,
      fps: { num: o.fpsNum, den: o.fpsDen },
      sampleRate: o.sampleRate,
      quantization: 'first_frame_at_or_after',
      fitPolicy: o.fitPolicy,
    },
    tracks: spec.tracks.map(({ clips: _clips, ...t }) => {
      void _clips;
      return t;
    }),
    clips,
    markers: [],
    linkedGroups: spec.links,
    compositionGroups: spec.compositionBuses,
    transitions: spec.transitions.map(({ cutFrame: _cut, window: _window, ...t }) => {
      void _cut;
      void _window;
      return t;
    }),
    ducking: spec.ducking,
  });
  for (const tr of d.transitions)
    if (
      tr.kind === 'video' &&
      !resolveVideoTransitionPreset(tr.presetId, tr.presetVersion, tr.parameters)
    )
      throw new EditorError('EDITOR_FEATURE_UNSUPPORTED', [tr.id]);
  const { graph, inputIndices } = compileRenderGraphPlan(spec, inputIndex, d);
  const outputs = graph.outputs;
  const arguments_ = [
    '-hide_banner',
    '-nostdin',
    '-v',
    'error',
    '-y',
    '-protocol_whitelist',
    'file',
    ...inputIndices.flatMap((i, index) => [
      ...(index ? ['-protocol_whitelist', 'file'] : []),
      '-i',
      `file:input:${String(i)}`,
    ]),
    '-filter_complex',
    emitRenderGraph(graph),
    ...(outputs.video
      ? [
          '-map',
          `[${outputs.video}]`,
          '-frames:v',
          o.frameCount,
          '-c:v',
          'libx264',
          '-preset',
          encoderOption('preset', 'medium'),
          '-crf',
          encoderOption('crf', '18'),
          '-g',
          encoderOption('g', '60'),
          '-pix_fmt',
          'yuv420p',
          '-colorspace',
          'bt709',
          '-color_trc',
          'bt709',
          '-color_primaries',
          'bt709',
          '-color_range',
          'tv',
        ]
      : ['-vn']),
    ...(outputs.audio
      ? [
          '-map',
          `[${outputs.audio}]`,
          '-c:a',
          spec.outputRole === 'muxed' ? 'aac' : 'pcm_f32le',
          ...(spec.outputRole === 'muxed' ? ['-profile:a', 'aac_low'] : []),
          '-ar',
          '48000',
          '-ac',
          '2',
        ]
      : ['-an']),
    '-map_metadata',
    '-1',
    '-map_chapters',
    '-1',
    ...(outputs.video ? ['-movflags', '+faststart', '-f', 'mp4'] : ['-f', 'wav']),
    '-progress',
    'pipe:1',
    '-nostats',
    'file:output',
  ];
  return {
    graph,
    arguments: arguments_,
    ...(o.normalizeLoudness && spec.outputRole === 'muxed'
      ? {
          loudnessAnalysis: {
            arguments: loudnessAnalysisArguments(arguments_, {
              ...graph,
              outputs: { ...graph.outputs, video: null },
            }),
          },
        }
      : {}),
    inputIndices,
    mimeType: outputs.video ? 'video/mp4' : 'audio/wav',
  };
}
export const LOUDNESS_FILTER = 'I=-14:TP=-1.5:LRA=11:print_format=json';
/** First pass measures the exact final mix/range, without decoding or encoding a video output. */
export function loudnessAnalysisArguments(arguments_: string[], graph: RenderGraph): string[] {
  const index = arguments_.indexOf('-filter_complex');
  return [
    ...arguments_.slice(0, index).map((a, i, all) => (all[i - 1] === '-v' ? 'info' : a)),
    '-filter_complex',
    emitRenderGraph(graph),
    '-map',
    `[${String(graph.outputs.audio)}]`,
    '-vn',
    '-f',
    'null',
    '-',
  ];
}
/** Prune unused roles and introduce explicit fan-out. Every ffmpeg output pad is consumed once. */
export function emitRenderGraph(graph: RenderGraph): string {
  const byLabel = new Map(graph.nodes.map((n) => [n.label, n]));
  const live = new Set<string>();
  const visit = (id: string, ancestry: Set<string>) => {
    if (/^\d+:\d+$/u.test(id)) return;
    if (ancestry.has(id)) invalid();
    if (live.has(id)) return;
    const n = byLabel.get(id);
    if (!n) invalid();
    for (const input of n.inputs) visit(input, new Set([...ancestry, id]));
    live.add(id);
  };
  const finals = [graph.outputs.audio, graph.outputs.video].filter((s): s is string => !!s);
  finals.forEach((s) => visit(s, new Set()));
  const counts = new Map<string, number>();
  for (const n of graph.nodes.filter((n) => live.has(n.label)))
    for (const input of n.inputs) counts.set(input, (counts.get(input) ?? 0) + 1);
  for (const f of finals) counts.set(f, (counts.get(f) ?? 0) + 1);
  const uses = new Map<string, number>();
  const take = (id: string) => {
    if ((counts.get(id) ?? 0) <= 1) return `[${id}]`;
    const i = uses.get(id) ?? 0;
    uses.set(id, i + 1);
    return `[${id.replace(':', 's')}b${String(i)}]`;
  };
  const lines: string[] = [];
  const split = (id: string, media: string) => {
    const count = counts.get(id) ?? 0;
    if (count > 1)
      lines.push(
        `[${id}]${media === 'audio' ? 'asplit' : 'split'}=${String(count)}${Array.from({ length: count }, (_, i) => `[${id.replace(':', 's')}b${String(i)}]`).join('')}`,
      );
  };
  for (const [id] of counts)
    if (/^\d+:\d+$/u.test(id)) {
      const media = required(graph.nodes.find((n) => n.inputs.includes(id))).media;
      split(id, media);
    }
  for (const n of graph.nodes.filter((n) => live.has(n.label))) {
    lines.push(
      `${n.inputs.map(take).join('')}${n.filter}${n.options ? `=${n.options}` : ''}[${n.label}]`,
    );
    split(n.label, n.media);
  }
  // Final pads have no fan-out in a valid compiler graph.
  return lines.join(';');
}
