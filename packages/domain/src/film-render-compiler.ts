import {
  FILM_SUBTITLE_COMPILER_VERSION,
  SUBTITLE_RENDER_FILENAME,
  subtitlesForRender,
  writeSrt,
} from './subtitle-document';
import { StudioRenderError } from '../../contracts/src/studio-render';
import { EditorError } from '../../contracts/src/studio-editor';
import type { FilmRenderSpecV1 } from '../../contracts/src/editor-render';
import type {
  RenderConcatEntry,
  RenderConcatList,
  RenderFilePlan,
} from '../../contracts/src/studio-render';
import {
  compileRenderGraphPlan,
  LOCAL_RENDER_COMPILER_VERSION,
  emitRenderGraph,
  loudnessAnalysisArguments,
  type RenderAudioPlan,
} from './local-render-compiler';
import { FILM_FINISHING_COMPILER_VERSION } from './audio-finishing';
import { FILM_LOUDNESS_COMPILER_VERSION, usesFilmLoudnessPostLimiter } from './render-loudness';
import { filmTransitionGraph } from './audio-film-transitions';
import { editorTime, renderFrameSample } from './editor';

/** Final pass has constant Scene input count: list video + list bed + at most one list per key
 * route. Film source count is independently capped at 512, never proportional to Scene refs. */
export function compileFilmRender(
  spec: FilmRenderSpecV1,
  partInputs: Readonly<Record<string, number>>,
  sourceInputs: Readonly<Record<string, number>>,
) {
  const subtitleVersion = spec.compilerVersion === FILM_SUBTITLE_COMPILER_VERSION;
  const loudnessVersion = usesFilmLoudnessPostLimiter(spec.compilerVersion);
  const finishing =
    loudnessVersion || subtitleVersion || spec.compilerVersion === FILM_FINISHING_COMPILER_VERSION;
  if (
    !finishing &&
    spec.compilerVersion !== 'm07_local_render_2' &&
    spec.compilerVersion !== 'm07_local_render_3' &&
    spec.compilerVersion !== LOCAL_RENDER_COMPILER_VERSION
  )
    throw new StudioRenderError('render_spec_invalid');
  if (
    spec.specKind !== 'film' ||
    spec.ownerScope !== 'film' ||
    !['muxed', 'audio_bed'].includes(spec.outputRole) ||
    spec.renderRange.startFrame !== '0' ||
    spec.renderRange.endFrame !== spec.output.frameCount
  )
    throw new EditorError('EDITOR_DOCUMENT_INVALID');
  const o = spec.output,
    total = editorTime(o.frameCount),
    fps = o.fpsNum / o.fpsDen;
  if (
    total <= 0n ||
    spec.audioSpan.endSample !== renderFrameSample(String(total), o.sampleRate, o.fpsNum, o.fpsDen)
  )
    throw new EditorError('EDITOR_RANGE_INVALID');
  let at = 0n;
  for (const span of spec.spans) {
    if (editorTime(span.startFrame) !== at || editorTime(span.endFrame) <= at)
      throw new EditorError('EDITOR_RANGE_INVALID');
    at = editorTime(span.endFrame);
  }
  if (at !== total) throw new EditorError('EDITOR_RANGE_INVALID');
  const rate = { num: o.fpsNum, den: o.fpsDen };
  const subtitles =
    (subtitleVersion || (loudnessVersion && spec.subtitles)) && spec.outputRole === 'muxed'
      ? subtitlesForRender(
          spec.subtitles,
          { filmTimelineId: spec.timelineId, filmRevision: spec.timelineRevision },
          rate,
          o.frameCount,
        )
      : undefined;
  if (subtitleVersion && !subtitles) throw new StudioRenderError('render_spec_invalid');
  const burnIn = subtitles?.burnIn && subtitles.cues.length;
  const sceneSpans = spec.spans.filter((s) => s.kind === 'scene'),
    videoInput = spec.outputRole === 'muxed' && sceneSpans.length > 0;
  const gaps = spec.spans.filter((s) => s.kind === 'gap'),
    copyVideo =
      videoInput && gaps.length === 0 && !(finishing && spec.filmJoins?.length) && !burnIn;
  const routes = spec.ducking.filter((r) => r.enabled && r.sceneDialogueRefIds?.length),
    bedInput = videoInput ? 1 : 0,
    keyStart = bedInput + 1,
    sourceStart = keyStart + routes.length;
  const input = (part: number, role: 'video_only' | 'audio_bed' | 'dialogue_key') => {
    const identity = spec.parts[part],
      index = identity && partInputs[identity.digest];
    if (identity?.role !== role || index === undefined || !Number.isSafeInteger(index) || index < 0)
      throw new EditorError('EDITOR_SOURCE_UNAVAILABLE');
    return index;
  };
  const samples = (start: string, end: string) =>
    String(
      BigInt(renderFrameSample(end, 48000, o.fpsNum, o.fpsDen)) -
        BigInt(renderFrameSample(start, 48000, o.fpsNum, o.fpsDen)),
    );
  const bed: RenderConcatList = {
    name: 'film-bed.ffconcat',
    entries: spec.spans.map((span): RenderConcatEntry =>
      span.kind === 'scene'
        ? { inputIndex: input(span.bedPart, 'audio_bed') }
        : { silenceSamples: samples(span.startFrame, span.endFrame) },
    ),
  };
  const lists: RenderConcatList[] = [];
  if (videoInput) {
    const us = (frame: string) =>
      (editorTime(frame) * 1000000n * BigInt(o.fpsDen)) / BigInt(o.fpsNum);
    lists.push({
      name: 'film-video.ffconcat',
      entries: sceneSpans.map((span, i) => ({
        inputIndex: input(span.videoPart, 'video_only'),
        durationUs: String(
          us(sceneSpans[i + 1]?.startFrame ?? spec.output.frameCount) - us(span.startFrame),
        ),
      })),
    });
  }
  lists.push(bed);
  const keyInputs: Record<string, number> = {};
  for (const [i, route] of routes.entries()) {
    keyInputs[route.id] = keyStart + i;
    const refs = new Set(route.sceneDialogueRefIds);
    lists.push({
      name: `film-key-${String(i)}.ffconcat`,
      entries: spec.spans.map((span): RenderConcatEntry =>
        span.kind === 'scene' && refs.has(span.refId) && span.dialogueKeyPart !== undefined
          ? { inputIndex: input(span.dialogueKeyPart, 'dialogue_key') }
          : { silenceSamples: samples(span.startFrame, span.endFrame) },
      ),
    });
  }
  const assetIds = [...new Set(spec.sources.map((s) => s.assetId))].sort(),
    sourceIndex = Object.fromEntries(assetIds.map((asset, i) => [asset, sourceStart + i]));
  for (const asset of assetIds)
    if (sourceInputs[asset] === undefined)
      throw new EditorError('EDITOR_SOURCE_UNAVAILABLE', [asset]);
  const plan: RenderAudioPlan = {
    tracks: spec.tracks.map(({ clips: _clips, ...track }) => {
      void _clips;
      return track;
    }),
    clips: spec.tracks.flatMap((t) => t.clips),
    compositionGroups: [],
    transitions: [],
    ducking: spec.ducking,
  };
  const filmAudioInputs = {
    bedInput,
    dialogueKeyInputs: finishing && spec.suppressSceneAudio ? {} : keyInputs,
    ...(finishing ? { suppressSceneAudio: !!spec.suppressSceneAudio } : {}),
  };
  const audio = compileRenderGraphPlan(spec, sourceIndex, plan, filmAudioInputs).graph;
  const analysis =
    finishing && spec.outputRole === 'muxed'
      ? compileRenderGraphPlan(spec, sourceIndex, plan, { ...filmAudioInputs, measureTracks: true })
      : null;
  let filterGraph = emitRenderGraph(audio),
    videoMap = '0:v:0';
  if (spec.outputRole === 'muxed' && !copyVideo) {
    const duration = Number(total) / fps,
      geometry = `${String(o.width)}x${String(o.height)}`;
    let graph = `color=c=black:s=${geometry}:r=${String(o.fpsNum)}/${String(o.fpsDen)}:d=${String(duration)}[filmblack]`,
      label = 'filmblack';
    if (videoInput) {
      const lead = Number(sceneSpans[0]?.startFrame ?? '0') / fps;
      graph += `;[0:v]setpts=PTS-STARTPTS+${String(lead)}/TB[filmsequence];[filmblack][filmsequence]overlay=eof_action=pass:repeatlast=0:shortest=0:format=auto[filmjoined]`;
      label = 'filmjoined';
      for (const [i, gap] of gaps.entries()) {
        const next = `filmgap${String(i)}`;
        graph += `;[${label}]drawbox=color=black:t=fill:enable='gte(n,${gap.startFrame})*lt(n,${gap.endFrame})'[${next}]`;
        label = next;
      }
    }
    graph += `;[${label}]trim=end_frame=${o.frameCount},setpts=PTS-STARTPTS,format=yuv420p[filmvideo]`;
    filterGraph += `;${graph}`;
    videoMap = '[filmvideo]';
    const joins = finishing ? filmTransitionGraph(spec) : '';
    if (joins) {
      filterGraph += `;${joins}`;
      videoMap = '[filmfinishedvideo]';
    }
    if (burnIn) {
      filterGraph += `;${videoMap}subtitles=filename=${SUBTITLE_RENDER_FILENAME}:charenc=UTF-8:fontsdir=film-subtitle-fonts:force_style='FontName=Arial'[filmsubtitled]`;
      videoMap = '[filmsubtitled]';
    }
  }
  const audioOutput = audio.outputs.audio;
  if (!audioOutput) throw new EditorError('EDITOR_DOCUMENT_INVALID');
  const args = [
    '-hide_banner',
    '-nostdin',
    '-v',
    'error',
    '-y',
    ...((finishing && spec.filmJoins?.length) || burnIn ? ['-filter_complex_threads', '1'] : []),
    ...lists.flatMap((list) => [
      '-protocol_whitelist',
      'file',
      '-f',
      'concat',
      '-safe',
      '0',
      '-i',
      `file:plan:${list.name}`,
    ]),
    ...assetIds.flatMap((asset) => [
      '-protocol_whitelist',
      'file',
      '-i',
      `file:input:${String(sourceInputs[asset])}`,
    ]),
    '-/filter_complex',
    'file:plan:film-filters.txt',
    '-map',
    `[${audioOutput}]`,
    ...(spec.outputRole === 'muxed'
      ? [
          '-map',
          videoMap,
          '-frames:v',
          o.frameCount,
          '-c:v',
          copyVideo ? 'copy' : o.videoEncoder,
          ...(copyVideo
            ? []
            : [
                '-preset',
                requiredOption('preset'),
                '-crf',
                requiredOption('crf'),
                '-g',
                requiredOption('g'),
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
              ]),
        ]
      : ['-vn']),
    '-c:a',
    spec.outputRole === 'muxed' ? 'aac' : 'pcm_f32le',
    // The default AAC rate can restore peaks above the limiter on dense transients.
    ...(spec.outputRole === 'muxed' && spec.compilerVersion === FILM_LOUDNESS_COMPILER_VERSION
      ? ['-b:a', '320k']
      : []),
    '-ar',
    '48000',
    '-ac',
    '2',
    '-map_metadata',
    '-1',
    '-map_chapters',
    '-1',
    ...(spec.outputRole === 'muxed' ? ['-movflags', '+faststart', '-f', 'mp4'] : ['-f', 'wav']),
    '-progress',
    'pipe:1',
    '-nostats',
    'file:output',
  ];
  function requiredOption(key: string) {
    const value = o.encoderOptions.find((option) => option.key === key)?.value;
    if (!value || !/^[a-zA-Z0-9_]+$/u.test(value)) throw new EditorError('EDITOR_DOCUMENT_INVALID');
    return value;
  }
  const filePlan: RenderFilePlan = {
    lists,
    filterGraph,
    ...(burnIn && subtitles ? { subtitleSrt: writeSrt(subtitles, rate) } : {}),
  };
  return {
    arguments: args,
    ...(o.normalizeLoudness && spec.outputRole === 'muxed'
      ? {
          loudnessAnalysis: {
            arguments: loudnessAnalysisArguments(
              [...args.slice(0, args.indexOf('-/filter_complex')), '-filter_complex'],
              analysis?.graph ?? audio,
            ),
            ...(analysis ? { trackIds: analysis.meterTrackIds } : {}),
          },
        }
      : {}),
    mimeType: spec.outputRole === 'muxed' ? ('video/mp4' as const) : ('audio/wav' as const),
    filePlan,
    copyVideo,
    inputCount: lists.length + assetIds.length,
  };
}
