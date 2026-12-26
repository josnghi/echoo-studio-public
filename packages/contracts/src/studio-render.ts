import { z } from 'zod';
import type { RenderSpecV1 } from './editor-render';
import type { MediaToolingPort, MediaToolingReason } from './media-tooling';

export const renderBlockerSchema = z
  .object({
    code: z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,79}$/u),
    severity: z.enum(['error', 'warning']),
    actual: z.string().max(512).optional(),
    required: z.string().max(512).optional(),
    ids: z
      .array(z.string().regex(/^[A-Za-z0-9_-]{1,128}$/u))
      .max(512)
      .optional(),
  })
  .strict();
export type RenderBlocker = z.infer<typeof renderBlockerSchema>;
export type RenderPreflight = {
  ready: boolean;
  preset: {
    id: string;
    width: number;
    height: number;
    fps: { num: number; den: number };
    sampleRate: number;
  } | null;
  timeline: {
    width: number;
    height: number;
    fps: { num: number; den: number };
    sampleRate: number;
    durationFrames: string;
    fitPolicy: 'contain' | 'crop';
  } | null;
  destination: { configured: boolean; folder: string | null };
  blockers: RenderBlocker[];
  estimatedDiskBytes?: string;
};
export class StudioRenderError extends Error {
  public readonly affectedIds: string[];
  constructor(
    public readonly code: string,
    public readonly details: RenderBlocker[] = [],
  ) {
    super(code);
    this.name = 'StudioRenderError';
    this.affectedIds = details.flatMap((b) => b.ids ?? [b.code]);
  }
}
export type RenderReadiness = {
  ready: boolean;
  reason: MediaToolingReason | 'render_encoder_missing' | 'render_not_supported' | null;
};
export type RenderPreparedView = {
  specDigest: string;
  ownerId: string;
  timelineRevision: number;
  outputRole: RenderSpecV1['outputRole'];
  frameCount: string;
};
/** Separate browser-principal surface; never service/MCP operations. */
export interface RenderBrowserServices {
  preflight(input: unknown): Promise<RenderPreflight>;
  readiness(input: unknown): Promise<RenderReadiness>;
  prepare(input: unknown): Promise<RenderPreparedView>;
  submit(input: unknown): Promise<RenderJobView>;
  get(input: unknown): Promise<RenderJobView>;
  list(input: unknown, signal?: AbortSignal): Promise<RenderJobView[]>;
  cancel(input: unknown): Promise<RenderJobView>;
  retry(input: unknown): Promise<RenderJobView>;
  exportRetry(input: unknown): Promise<RenderExportView>;
  openFile(input: unknown): Promise<{ opened: boolean }>;
  openFolder(input: unknown): Promise<{ opened: boolean }>;
}
export const renderBrowserOperations = [
  'preflight',
  'readiness',
  'prepare',
  'submit',
  'get',
  'list',
  'cancel',
  'retry',
  'exportRetry',
  'openFile',
  'openFolder',
] as const;
export type RenderState =
  'queued' | 'rendering' | 'validating' | 'completed' | 'cancelled' | 'failed';
export type RenderExportView = {
  id: string;
  /** Basenames of the published files; destination folders stay in the repository. */
  fileName?: string;
  subtitleFileName?: string;
  state: 'pending' | 'copying' | 'exported' | 'failed';
  safeErrorCode: string | null;
  revision: number;
};
export const audioLoudnessSchema = z
  .object({
    integratedLufs: z.number().finite().nullable(),
    truePeakDbtp: z.number().finite().nullable(),
  })
  .strict();
export type AudioLoudness = z.infer<typeof audioLoudnessSchema>;
export const filmAudioReceiptSchema = z
  .object({
    finalLoudness: audioLoudnessSchema,
    tracks: z
      .array(
        z
          .object({
            trackId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/u),
            peakDbfs: z.number().finite().nullable(),
          })
          .strict(),
      )
      .max(16),
  })
  .strict();
export type FilmAudioReceipt = z.infer<typeof filmAudioReceiptSchema>;

export type RenderJobView = {
  id: string;
  projectId: string;
  ownerId: string;
  specDigest: string;
  ordinal: number;
  state: RenderState;
  revision: number;
  cancelRequested: boolean;
  progressFrame: number;
  frameCount: string;
  timelineRevision: number;
  /** Film history identifies the exact selected version as well as its revision. */
  assemblyId?: string;
  timelineId?: string;
  outputRole: RenderSpecV1['outputRole'];
  exportName: string;
  safeErrorCode: string | null;
  assetId: string | null;
  exports: RenderExportView[];
  audioReceipt?: FilmAudioReceipt;
  createdAt: string;
  updatedAt: string;
  purpose?: 'part' | 'preview';
  partProgress?: {
    completedFrames: number;
    totalFrames: number;
    completedParts: number;
    totalParts: number;
  };
};
export type RenderStoredAsset = {
  assetId: string;
  sha256: string;
  mimeType: string;
  sizeBytes: number;
  internalRelativePath: string;
  createdAt: string;
};
export type RenderClaim = { jobId: string; attemptId: string; owner: string; epoch: number };
export type RenderInput = {
  assetId: string;
  sha256: string;
  sizeBytes: number;
  mimeType: string;
  internalRelativePath: string;
};
export type RenderPartAsset = RenderInput & {
  specDigest: string;
  outputRole: 'video_only' | 'audio_bed' | 'dialogue_key';
  renderJobId: string;
};
export type RenderExportRecord = RenderExportView & {
  renderJobId: string;
  assetId: string;
  projectId: string;
  destinationRevision: number;
  destinationFolder: string | null;
  relativePath: string;
  expectedSha256: string;
  expectedSizeBytes: number;
  internalRelativePath: string;
};
export type TransitionVerificationLookup = {
  presetId: string;
  presetVersion: number;
  parametersJson: string;
  fixtureSuite: string;
  compilerDigest: string;
  configurationDigest: string;
  toolchainDigest: string;
};
export type TransitionVerificationRecord = TransitionVerificationLookup & {
  id: string;
  resultJson: string;
  previewAssetId: string | null;
  createdAt: string;
};
export type TransitionVerificationResult = {
  verified: boolean;
  frames: number;
  startLuma: number;
  midLuma: number;
  endLuma: number;
  diagnostic?: string;
};
/** Private control-plane port. Stored paths never appear in browser/MCP views. */
export interface StudioRenderPersistencePort {
  getTransitionVerification?(
    lookup: TransitionVerificationLookup,
  ): { id: string; verified: boolean; resultJson: string } | null;
  recordTransitionVerification?(record: TransitionVerificationRecord): void;
  prepareRender(
    spec: RenderSpecV1,
    canonical: string,
    digest: string,
    parts?: RenderSpecV1[],
    partBytes?: readonly { digest: string; canonical: string; identity?: object }[],
    filmIdentity?: object,
  ): void;
  getRenderSpec(digest: string): RenderSpecV1 | null;
  submitRender(digest: string, guard: () => void): RenderJobView;
  getRenderJob(id: string): RenderJobView | null;
  listRenderJobs(ownerId: string): RenderJobView[];
  findRenderJob(digest: string, purpose?: 'final' | 'part' | 'preview'): RenderJobView | null;
  renderPartAsset(digest: string, role: RenderPartAsset['outputRole']): RenderPartAsset | null;
  assertFilmRenderEligible?(digest: string): void;
  assertFilmPartsCompleted?(digest: string): void;
  cancelRender(id: string, revision: number): RenderJobView;
  retryRender(id: string, revision: number): RenderJobView;
  renderInput(sourceId: string): RenderInput | null;
  claimRender(owner: string, leaseMs: number): RenderClaim | null;
  heartbeatRender(claim: RenderClaim, leaseMs: number, frame?: number): boolean;
  renderCancelled(claim: RenderClaim): boolean;
  renderValidating(claim: RenderClaim): void;
  renderManifest(claim: RenderClaim, manifest: unknown): void;
  renderRecoveryManifest(claim: RenderClaim): {
    attemptId: string;
    file: 'output.mp4' | 'output.wav';
    sha256: string;
    sizeBytes: number;
    specDigest: string;
    audioReceipt?: FilmAudioReceipt | undefined;
  } | null;
  promoteRender(
    claim: RenderClaim,
    asset: RenderStoredAsset,
    guard: () => void,
    parts?: RenderPartAsset[],
    specDigest?: string,
  ): void;
  finishRender(claim: RenderClaim, state: 'failed' | 'cancelled', code: string | null): void;
  recoverRenders(): number;
  claimRenderExport(): RenderExportRecord | null;
  getRenderExport(id: string): RenderExportRecord | null;
  finishRenderExport(id: string, relativePath: string | null, code: string | null): void;
  retryRenderExport(id: string): RenderExportView;
  recoverRenderExports(): RenderExportRecord[];
  resetRenderExport(id: string): void;
}
export type RenderOutputInspection = {
  streams: Array<{
    kind: string;
    codec: string;
    width: number | null;
    height: number | null;
    pixelFormat: string | null;
    fps: string | null;
    frames: string | null;
    sampleRate: number | null;
    channels: number | null;
    startTime: number | null;
    durationSamples: number | null;
  }>;
  decodedSamples: number;
  firstAudioTime: number | null;
};
export type RenderConcatEntry =
  { inputIndex: number; durationUs?: string } | { silenceSamples: string };
export type RenderConcatList = { name: string; entries: RenderConcatEntry[] };
export type RenderFilePlan = {
  lists: RenderConcatList[];
  filterGraph: string;
  subtitleSrt?: string;
};
export type RenderProcessRequest = {
  loudnessAnalysis?: { arguments: string[]; trackIds?: string[] };
  directory: string;
  arguments: readonly string[];
  inputs: readonly string[];
  output: string;
  cwd: string;
  timeoutMs: number;
  signal: AbortSignal;
  progress: (frame: number) => void;
  filePlan?: RenderFilePlan;
  audioProgressFps?: { num: number; den: number };
  /** Private roots supplied only by the asset-store and supervisor boundaries. */
  trustedRoots?: readonly string[];
  binaryDigests?: { ffmpeg: string; ffprobe: string };
};
export type RenderProcessResult = {
  kind: 'exited' | 'cancelled' | 'timeout' | 'spawn_failed' | 'output_limit';
  exitCode: number | null;
  diagnostic: string;
  audioReceipt?: FilmAudioReceipt;
};
export interface LocalRenderToolPort extends Pick<MediaToolingPort, 'check' | 'cached' | 'verify'> {
  verifyTransitionPreset?(input: {
    directory: string;
    ffmpegTransition: string;
    binaryDigests?: { ffmpeg: string; ffprobe: string };
  }): Promise<TransitionVerificationResult>;
  checkReadOnly(directory: string): ReturnType<MediaToolingPort['check']>;
  render(request: RenderProcessRequest): Promise<RenderProcessResult>;
  inspectRender(
    directory: string,
    file: string,
    signal?: AbortSignal,
    binaryDigests?: { ffmpeg: string; ffprobe: string },
  ): Promise<RenderOutputInspection>;
}

export const VIDEO_TRANSITION_PREVIEW_DISCLOSURE = 'Chuyển cảnh hình chỉ xem đầy đủ ở bản kết xuất';
export type VideoTransitionParameters = {
  direction: 'left' | 'right' | 'up' | 'down' | null;
  softness: number | null;
};
export const VIDEO_TRANSITION_PRESETS = [
  { presetId: 'fade', label: 'Hòa mờ (Fade)' },
  { presetId: 'dissolve', label: 'Hòa tan (Dissolve)' },
  { presetId: 'fadeblack', label: 'Mờ qua đen (Dip to Black)' },
  { presetId: 'fadewhite', label: 'Mờ qua trắng (Dip to White)' },
  { presetId: 'wipe', label: 'Gạt cảnh (Wipe)' },
  { presetId: 'slide', label: 'Trượt cảnh (Slide)' },
] as const;
export function resolveVideoTransitionPreset(
  presetId: string,
  presetVersion: number,
  parameters: VideoTransitionParameters,
): { ffmpegTransition: string; label: string } | null {
  const preset = VIDEO_TRANSITION_PRESETS.find((p) => p.presetId === presetId);
  if (!preset || presetVersion !== 1 || parameters?.softness !== null) return null;
  const directional = presetId === 'wipe' || presetId === 'slide';
  if (
    directional
      ? !['left', 'right', 'up', 'down'].includes(parameters.direction ?? '')
      : parameters.direction !== null
  )
    return null;
  return {
    ffmpegTransition: presetId + (directional ? (parameters.direction ?? '') : ''),
    label: preset.label,
  };
}
/** Fixed canonical key order, shared by browser WebCrypto and the server digest helper. */
export function videoTransitionVerificationJson(input: {
  presetId: string;
  presetVersion: number;
  parameters: VideoTransitionParameters;
}): string {
  return JSON.stringify({
    parameters: { direction: input.parameters.direction, softness: input.parameters.softness },
    presetId: input.presetId,
    presetVersion: input.presetVersion,
    schema: 'm07_video_transition_v1',
  });
}
