import type {
  RenderOutputPreset,
  RenderTimelineRevision,
  RenderToolchainDescriptor,
  RenderSpecV1,
} from '../../packages/contracts/src/editor-render';
import { editorFixtureDigest as digest } from './editor';
import { coreDocument } from './editor-commands';
import { canonicalEditorJson, editorSha256 } from '../../packages/domain/src/editor-canonical';
import type { buildRenderSpec } from '../../packages/domain/src/editor-render';

export const toolchainFixture: RenderToolchainDescriptor = {
  compilerVersion: 'm07_fixture_1',
  ffmpegVersion: 'fixture_7_1',
  ffprobeVersion: 'fixture_7_1',
  binaryDigests: { ffmpeg: digest, ffprobe: digest },
  buildConfiguration: ['fixture_only'],
  encoderImplementation: 'fixture_x264_v1',
  platformProfile: 'windows_x64_fixture',
};
export const outputFixture: RenderOutputPreset = {
  presetId: 'vertical',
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
  encoderOptions: [{ key: 'crf', value: '18' }],
  metadataPolicy: 'strip',
};
export function renderFixture(): RenderTimelineRevision {
  return {
    workspaceId: 'workspace',
    projectId: 'project',
    contentId: 'content',
    ownerId: 'owner',
    ownerKind: 'shot',
    assemblyId: 'assembly',
    assemblyRevision: 1,
    timelineId: 'timeline',
    timelineRevision: 2,
    document: coreDocument(1),
    pinnedChildren: [],
    sourcePins: [
      {
        clipId: 'clip_0',
        segmentId: 'segment_video',
        segmentRevision: 1,
        sourceId: 'source_video',
        sourceKind: 'imported_media',
        assetId: 'asset_video',
        sha256: digest,
        length: '100',
        probeDigest: 'b'.repeat(64),
        sourceTimebase: { num: 1, den: 30 },
        streams: [{ index: 0, kind: 'video', originPTS: '-30', timebase: { num: 1, den: 30 } }],
        available: true,
      },
    ],
  };
}
/** A separately authored expected fixture: no call to the compiler, no extraction of its output. */
export function expectedSimpleSpec(): RenderSpecV1 {
  const s = renderFixture(),
    c = coreDocument(1).clips[0]!;
  const p = s.sourcePins[0]!;
  const graph = {
    tracks: coreDocument(1).tracks.map((t) => ({ ...t, clips: t.id === c.trackId ? [c] : [] })),
    links: [],
    compositionBuses: [],
    ducking: [],
    transitions: [],
    sources: [
      {
        clipId: 'clip_0',
        segmentId: 'segment_video',
        segmentRevision: 1,
        sourceId: 'source_video',
        sourceKind: 'imported_media' as const,
        assetId: 'asset_video',
        sha256: digest,
        length: '100',
        probeDigest: 'b'.repeat(64),
        sourceTimebase: { num: 1, den: 30 },
        streams: p.streams,
        sourceRange: { inPTS: '0', outPTS: '90' },
        destinationRange: { startFrame: '0', durationFrames: '90' },
        frameMappingPolicy: 'first_frame_at_or_after' as const,
        lineageOrigin: null,
      },
    ],
  };
  const { fps: _fps, ...output } = outputFixture;
  void _fps;
  const { compilerVersion, ...toolchain } = toolchainFixture;
  return {
    schemaVersion: 1,
    workspaceId: 'workspace',
    projectId: 'project',
    contentId: 'content',
    ownerId: 'owner',
    // D2–D4: only these keys and audioSpan change the old canonical fixture.
    ownerScope: 'shot',
    rootOwnerKind: 'content',
    outputRole: 'muxed',
    assemblyId: 'assembly',
    assemblyRevision: 1,
    timelineId: 'timeline',
    timelineRevision: 2,
    compilerVersion,
    timelineDocumentDigest: editorSha256(graph),
    output: { ...output, fpsNum: 30, fpsDen: 1, frameCount: '90' },
    ...graph,
    toolchain,
    renderRange: { startFrame: '0', endFrame: '90' },
    audioSpan: { startSample: '0', endSample: '144000' },
    qcProfileDigest: digest,
  };
}
/** Test-only mutation boundary. Production source is never rewritten by mutation checks. */
export async function renderBuilderForTest(): Promise<typeof buildRenderSpec> {
  const module = await import('../../packages/domain/src/editor-render.js');
  const original = module.buildRenderSpec;
  if (process.env.ECHOO_RENDER_MUTATION === 'commandId')
    return (s, t, p, q) => {
      const built = original(s, t, p, q);
      const spec = { ...built.spec, commandId: s.authoringContext?.commandId ?? 'none' };
      return {
        spec,
        canonicalBytes: new TextEncoder().encode(canonicalEditorJson(spec)),
        digest: editorSha256(spec),
      };
    };
  if (process.env.ECHOO_RENDER_MUTATION === 'audioRole')
    return (s, t, p, q) => {
      const built = original(s, t, p, q);
      const spec = JSON.parse(JSON.stringify(built.spec)) as RenderSpecV1;
      for (const track of spec.tracks) {
        Reflect.deleteProperty(track, 'audioRole');
        for (const clip of track.clips) Reflect.deleteProperty(clip, 'audioRole');
      }
      return {
        spec,
        canonicalBytes: new TextEncoder().encode(canonicalEditorJson(spec)),
        digest: editorSha256(spec),
      };
    };
  return original;
}
