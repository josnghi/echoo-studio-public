import { z } from 'zod';
import {
  editorDigest,
  editorId,
  editorInteger,
  editorRevision,
  editorRational,
  editorTicks,
  editorSignedTicks,
  editorAssemblyPinSchema,
  timelineDocumentV1Schema,
  type FilmDocumentV1,
  type SubtitleDocument,
} from './studio-editor';

const renderVersion = z.string().regex(/^[A-Za-z0-9_.+-]{1,256}$/u);
export const renderToolchainSchema = z
  .object({
    compilerVersion: editorId,
    ffmpegVersion: renderVersion,
    ffprobeVersion: renderVersion,
    binaryDigests: z.object({ ffmpeg: editorDigest, ffprobe: editorDigest }).strict(),
    buildConfiguration: z.array(editorId).max(64),
    encoderImplementation: editorId,
    platformProfile: editorId,
  })
  .strict();
export type RenderToolchainDescriptor = z.infer<typeof renderToolchainSchema>;
export const renderOutputRoleSchema = z.enum(['muxed', 'video_only', 'audio_bed', 'dialogue_key']);
export type RenderOutputRole = z.infer<typeof renderOutputRoleSchema>;
export const renderRangeSchema = z
  .object({ startFrame: editorTicks, endFrame: editorTicks })
  .strict();
export const renderPreflightRequestSchema = z
  .object({
    pin: editorAssemblyPinSchema,
    outputRole: renderOutputRoleSchema.optional(),
    renderRange: renderRangeSchema.optional(),
  })
  .strict();
export const renderPrepareRequestSchema = z
  .object({
    pin: editorAssemblyPinSchema,
    presetId: z.enum([
      'auto',
      'delivery_vertical_9x16',
      'delivery_landscape_16x9',
      'delivery_square_1x1',
      'tiktok_vertical_9x16',
    ]),
    presetVersion: z.literal(1),
    normalizeLoudness: z.boolean().optional(),
    outputRole: renderOutputRoleSchema,
    renderRange: renderRangeSchema.optional(),
  })
  .strict();
export type RenderPrepareRequest = z.infer<typeof renderPrepareRequestSchema>;
export type RenderWindow = {
  outputRole?: RenderOutputRole;
  renderRange?: z.infer<typeof renderRangeSchema>;
};
export const renderOutputPresetSchema = z
  .object({
    presetId: editorId,
    presetVersion: editorRevision,
    width: editorRevision.max(16384),
    height: editorRevision.max(16384),
    fps: editorRational,
    pixelFormat: editorId,
    colorSpace: editorId,
    transfer: editorId,
    colorRange: editorId,
    fitPolicy: z.enum(['contain', 'crop']),
    background: z.string().regex(/^#[0-9a-fA-F]{6}$/u),
    audioPolicy: z.enum(['trim_pad_to_video', 'silent']),
    sampleRate: editorRevision.max(384000),
    channels: editorRevision.max(8),
    container: editorId,
    videoEncoder: editorId,
    audioEncoder: editorId,
    encoderOptions: z.array(z.object({ key: editorId, value: editorId }).strict()).max(64),
    metadataPolicy: z.literal('strip'),
    /** Absent on historical profiles: preserve their exact encoder/filter behavior. */
    normalizeLoudness: z.boolean().optional(),
  })
  .strict();
export type RenderOutputPreset = z.infer<typeof renderOutputPresetSchema>;
export const renderSourcePinSchema = z
  .object({
    clipId: editorId,
    segmentId: editorId,
    segmentRevision: editorRevision,
    sourceId: editorId,
    sourceKind: z.enum(['generated_take', 'imported_media']),
    assetId: editorId,
    sha256: editorDigest,
    length: editorTicks,
    probeDigest: editorDigest,
    sourceTimebase: editorRational,
    streams: z
      .array(
        z
          .object({
            index: editorInteger,
            kind: z.enum(['video', 'audio']),
            originPTS: editorSignedTicks,
            timebase: editorRational,
          })
          .strict(),
      )
      .min(1)
      .max(16),
    available: z.boolean(),
  })
  .strict();
export type RenderSourcePin = z.infer<typeof renderSourcePinSchema>;
export const renderTimelineSnapshotSchema = editorAssemblyPinSchema
  .extend({
    workspaceId: editorId,
    projectId: editorId,
    contentId: editorId,
    ownerId: editorId,
    ownerKind: z.enum(['shot', 'scene', 'film']),
    document: timelineDocumentV1Schema,
    sourcePins: z.array(renderSourcePinSchema).max(512),
  })
  .strict();
export type RenderTimelineSnapshot = z.infer<typeof renderTimelineSnapshotSchema>;
/** A finite bundle of exact revisions. There is deliberately no head selector or I/O callback. */
export type RenderTimelineRevision = RenderTimelineSnapshot & {
  pinnedChildren: RenderTimelineSnapshot[];
  authoringContext?: { commandId: string; actor: string; label: string };
};
export type RenderSpecV1 = {
  schemaVersion: 1;
  workspaceId: string;
  ownerId: string;
  ownerScope: 'shot' | 'scene' | 'film';
  rootOwnerKind: 'content';
  outputRole: RenderOutputRole;
  projectId: string;
  contentId: string;
  assemblyId: string;
  assemblyRevision: number;
  timelineId: string;
  timelineRevision: number;
  timelineDocumentDigest: string;
  compilerVersion: string;
  output: Omit<RenderOutputPreset, 'fps'> & { fpsNum: number; fpsDen: number; frameCount: string };
  tracks: Array<
    z.infer<typeof timelineDocumentV1Schema>['tracks'][number] & {
      clips: z.infer<typeof timelineDocumentV1Schema>['clips'];
    }
  >;
  links: z.infer<typeof timelineDocumentV1Schema>['linkedGroups'];
  compositionBuses: z.infer<typeof timelineDocumentV1Schema>['compositionGroups'];
  ducking: z.infer<typeof timelineDocumentV1Schema>['ducking'];
  transitions: Array<
    z.infer<typeof timelineDocumentV1Schema>['transitions'][number] & {
      cutFrame: string;
      window: { start: { num: string; den: string }; end: { num: string; den: string } };
    }
  >;
  sources: Array<
    Omit<RenderSourcePin, 'available'> & {
      sourceRange: { inPTS: string; outPTS: string };
      destinationRange: { startFrame: string; durationFrames: string };
      frameMappingPolicy: 'first_frame_at_or_after';
      lineageOrigin: z.infer<typeof timelineDocumentV1Schema>['clips'][number]['origin'];
    }
  >;
  toolchain: Omit<RenderToolchainDescriptor, 'compilerVersion'>;
  renderRange: { startFrame: string; endFrame: string };
  audioSpan: { startSample: string; endSample: string };
  qcProfileDigest: string;
};

export type FilmRenderPart = { digest: string; role: 'video_only' | 'audio_bed' | 'dialogue_key' };
export type FilmRenderSpan =
  | {
      kind: 'scene';
      refId: string;
      startFrame: string;
      endFrame: string;
      videoPart: number;
      bedPart: number;
      dialogueKeyPart?: number;
    }
  | { kind: 'gap'; startFrame: string; endFrame: string };
/** Scene graphs stay in their normal immutable specs; a Film carries only ordered part identities. */
export type FilmRenderSpecV1 = Omit<RenderSpecV1, 'ownerScope' | 'outputRole' | 'ducking'> & {
  specKind: 'film';
  ownerScope: 'film';
  outputRole: 'muxed' | 'audio_bed';
  spans: FilmRenderSpan[];
  parts: FilmRenderPart[];
  ducking: FilmDocumentV1['ducking'];
  filmJoins?: Array<{
    fromRefId: string;
    toRefId: string;
    startFrame: string;
    cutFrame: string;
    endFrame: string;
    preset: 'cut' | 'dissolve' | 'fadeblack';
  }>;
  suppressSceneAudio?: boolean;
  subtitles?: SubtitleDocument;
};
export type LocalRenderSpec = RenderSpecV1 | FilmRenderSpecV1;
export const isFilmRenderSpec = (spec: LocalRenderSpec): spec is FilmRenderSpecV1 =>
  'specKind' in spec && spec.specKind === 'film';
