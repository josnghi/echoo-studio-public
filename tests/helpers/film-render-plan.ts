import type { FilmDocumentV1, EditorAssemblyPin } from '../../packages/contracts/src/studio-editor';
import type { RenderSpecV1 } from '../../packages/contracts/src/editor-render';
import { buildRenderSpec } from '../../packages/domain/src/editor-render';
import {
  buildFilmRenderSpec,
  type FilmRenderRoot,
  type FilmSceneParts,
} from '../../packages/domain/src/film-render';
import { editorSha256 } from '../../packages/domain/src/editor-canonical';
import { LOCAL_RENDER_COMPILER_VERSION } from '../../packages/domain/src/local-render-compiler';
import { emptyEditorDocument, multitrackEditorDocument, editorFixtureDigest } from './editor';
import { outputFixture, toolchainFixture, renderFixture } from './editor-render';

export function filmRenderPlanFixture(count = 3, fps = 30, keys = false) {
  const output = {
      ...outputFixture,
      fps: { num: fps, den: 1 },
      encoderOptions: [
        { key: 'crf', value: '18' },
        { key: 'preset', value: 'medium' },
        { key: 'g', value: String(2 * fps) },
      ],
    },
    toolchain = { ...toolchainFixture, compilerVersion: LOCAL_RENDER_COMPILER_VERSION };
  const scenes: FilmSceneParts[] = [],
    refs: FilmDocumentV1['refs'] = [];
  for (let i = 0; i < count; i++) {
    const scene = renderFixture(),
      id = `sc_${String(i)}`;
    scene.ownerKind = 'scene';
    scene.ownerId = `owner_${id}`;
    scene.assemblyId = `a_${id}`;
    scene.timelineId = `t_${id}`;
    scene.document.output.fps = { num: fps, den: 1 };
    scene.document.clips[0]!.durationFrames = String(fps);
    scene.document.clips[0]!.sourceOutPTS = String(fps);
    scene.sourcePins[0]!.sourceTimebase = { num: 1, den: fps };
    scene.sourcePins[0]!.streams = [
      { index: 0, kind: 'video', originPTS: '0', timebase: { num: 1, den: fps } },
    ];
    if (keys) {
      scene.document.tracks[0]!.audioRole = 'dialogue';
      scene.document.clips[0]!.audioRole = 'dialogue';
      scene.document.clips[0]!.streams = [0, 1];
      scene.document.clips[0]!.lanes = ['video', 'audio'];
      scene.sourcePins[0]!.streams.push({
        index: 1,
        kind: 'audio',
        originPTS: '0',
        timebase: { num: 1, den: 48000 },
      });
    }
    const pin: EditorAssemblyPin = {
      assemblyId: scene.assemblyId,
      assemblyRevision: scene.assemblyRevision,
      timelineId: scene.timelineId,
      timelineRevision: scene.timelineRevision,
    };
    const base = buildRenderSpec(scene, toolchain, output, editorFixtureDigest, {
      outputRole: 'video_only',
    }).spec;
    const parts = (
      ['video_only', 'audio_bed', ...(keys ? ['dialogue_key' as const] : [])] as const
    ).map((outputRole) => {
      const spec: RenderSpecV1 = { ...base, outputRole };
      return { spec, digest: editorSha256(spec) };
    });
    scenes.push({ pin, document: scene.document, parts });
    refs.push({ refId: `ref_${String(i)}`, pin, startFrame: String(i * fps) });
  }
  const empty = emptyEditorDocument();
  empty.output.fps = { num: fps, den: 1 };
  const document: FilmDocumentV1 = {
    schemaVersion: 1,
    documentKind: 'film',
    output: empty.output,
    refs,
    tracks: [],
    clips: [],
    linkedGroups: [],
    markers: [],
    ducking: [],
  };
  const root: FilmRenderRoot = {
    workspaceId: 'workspace',
    projectId: 'project',
    contentId: 'content',
    ownerId: 'film_owner',
    ownerKind: 'film',
    assemblyId: 'film_assembly',
    assemblyRevision: 1,
    timelineId: 'film_timeline',
    timelineRevision: 1,
    document,
    sourcePins: [],
  };
  const music = () => {
    const template = multitrackEditorDocument(3),
      track = { ...template.tracks[2]!, audioRole: 'music' as const },
      clip = {
        ...template.clips[2]!,
        id: 'film_music',
        audioRole: 'music' as const,
        startFrame: '0',
        durationFrames: String(count * fps),
        sourceOutPTS: String(count * 48000),
      };
    document.tracks.push(track);
    document.clips.push(clip);
    root.sourcePins.push({
      ...renderFixture().sourcePins[0]!,
      clipId: clip.id,
      segmentId: clip.segmentId,
      segmentRevision: clip.segmentRevision,
      sourceId: 'film_source',
      assetId: 'film_audio_asset',
      sourceTimebase: { num: 1, den: 48000 },
      streams: [{ index: 0, kind: 'audio', originPTS: '0', timebase: { num: 1, den: 48000 } }],
    });
    return { track, clip };
  };
  const build = (outputRole: 'muxed' | 'audio_bed' = 'muxed') =>
    buildFilmRenderSpec(root, scenes, toolchain, output, editorFixtureDigest, { outputRole });
  return { root, document, scenes, output, toolchain, music, build };
}
