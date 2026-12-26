import type { PreviewAudioExtraction } from './preview-audio';
import type { EditorProbe, EditorProbeUnsupportedReason } from './studio-editor';

/**
 * M07 2a media tooling and media delivery contract (design §6, §8). Browser-principal only: none of
 * these types is an MCP payload, and none carries a filesystem path.
 */
export const MEDIA_TOOLING_NOT_CONFIGURED = 'MEDIA_TOOLING_NOT_CONFIGURED';
export const MEDIA_TOOLING_MISSING = 'MEDIA_TOOLING_MISSING';
export const MEDIA_TOOLING_UNSUPPORTED = 'MEDIA_TOOLING_UNSUPPORTED';
export const MEDIA_TOOLING_CHANGED = 'MEDIA_TOOLING_CHANGED';
export const MEDIA_RANGE_UNSATISFIABLE = 'MEDIA_RANGE_UNSATISFIABLE';
export const MEDIA_RANGE_INVALID = 'MEDIA_RANGE_INVALID';
/** A tool failure (timeout, kill, unreadable output): an observation, never a persisted probe. */
export const MEDIA_PROBE_FAILED = 'MEDIA_PROBE_FAILED';
/** The asset row exists but its bytes are missing or no longer match the stored digest. */
export const MEDIA_ASSET_UNAVAILABLE = 'MEDIA_ASSET_UNAVAILABLE';

export type MediaToolingState = 'not_configured' | 'missing' | 'unsupported_build' | 'ready';
export type MediaToolingReason =
  | 'not_configured'
  | 'directory_missing'
  | 'ffmpeg_missing'
  | 'ffprobe_missing'
  | 'not_regular_file'
  | 'not_windows_executable'
  | 'architecture_mismatch'
  | 'version_unrecognized'
  | 'pair_mismatch'
  | 'capability_missing'
  | 'tool_timeout'
  | 'tool_failed'
  | 'identity_changed';

export type MediaToolIdentity = {
  sha256: string;
  /** The token after "ffmpeg version" / "ffprobe version" on the first `-version` line. */
  version: string;
  /** From the PE header machine field, read without executing the file. */
  architecture: 'x64' | 'arm64' | 'x86';
};

/** Derived from the build configuration line only; Echoo does not ship or relicense the build. */
export type MediaToolingLicence = 'lgpl' | 'lgpl_v3' | 'gpl' | 'gpl_v3' | 'nonfree';

export type MediaToolingIdentity = {
  ffmpeg: MediaToolIdentity;
  ffprobe: MediaToolIdentity;
  buildConfiguration: string;
  licence: MediaToolingLicence;
  /** Recorded for later slices (render/QC); not required in 2a. */
  encoders: string[];
  filters: string[];
  /** sha256 of both executable digests and the version: the probe document's `toolDigest`. */
  toolDigest: string;
};

export type MediaToolingReadiness = {
  identityVerification?: 'metadata' | 'full_hash_fallback';
  state: MediaToolingState;
  reason: MediaToolingReason | null;
  checkedAt: string | null;
  identity: MediaToolingIdentity | null;
  /** Bounded, path-redacted tool output for troubleshooting. */
  diagnostic: string | null;
};

/** What the settings screen shows. Short hashes only; the directory itself is in settings. */
export type MediaToolingView = {
  identityVerification?: 'metadata' | 'full_hash_fallback';
  contractVersion: 1;
  state: MediaToolingState;
  reason: MediaToolingReason | null;
  checkedAt: string | null;
  ffmpegVersion: string | null;
  ffprobeVersion: string | null;
  ffmpegShortHash: string | null;
  ffprobeShortHash: string | null;
  architecture: MediaToolIdentity['architecture'] | null;
  licence: MediaToolingLicence | null;
  encoderCount: number | null;
  filterCount: number | null;
  diagnostic: string | null;
};

export type MediaSourceStreamView = {
  index: number;
  kind: 'video' | 'audio';
  codec: string | null;
  timebase: { num: number; den: number };
  fps: { num: number; den: number } | null;
  width: number | null;
  height: number | null;
  sampleRate: number | null;
  channels: number | null;
  /** Null whenever the probe is unsupported: unknown bounds are never shown as numbers. */
  originPTS: string | null;
  endPTS: string | null;
  frameCount: number | null;
  keyframeCount: number | null;
  /** End-exclusive verified span in microseconds, exact when the timebase divides evenly. */
  durationMicroseconds: string | null;
};

export type MediaSourceInfoView = {
  contractVersion: 1;
  assetId: string;
  mimeType: string;
  tooling: MediaToolingView;
  probe: null | {
    status: 'supported' | 'unsupported';
    reason: EditorProbeUnsupportedReason | null;
    profileDigest: string | null;
    resultDigest: string | null;
    toolDigest: string | null;
    containerDurationMicroseconds: string | null;
    streams: MediaSourceStreamView[];
  };
};

export type MediaProbeRun = {
  status: 'supported' | 'unsupported';
  reason: EditorProbeUnsupportedReason | null;
  probe: EditorProbe | null;
};

/**
 * The adapter port. The directory comes from settings and the media path from the asset store;
 * neither is ever accepted from a transport caller.
 */
export interface MediaToolingPort {
  extractPreviewAudio?(input: PreviewAudioExtraction): Promise<Uint8Array>;
  check(directory: string): Promise<MediaToolingReadiness>;
  /** The last check for this directory, or null when it was never checked in this process. */
  cached(directory: string): MediaToolingReadiness | null;
  /**
   * Full verification by default. Internal non-final checks may reuse the verified identity
   * session, retaining pre/post-spawn probes and full-hash checkpoints. A change is refused with
   * MEDIA_TOOLING_CHANGED and leaves readiness not ready until `check` runs again.
   */
  verify(directory: string, full?: boolean): Promise<MediaToolingIdentity>;
  /** Calls `verify` first, then runs the fixed ffprobe profile on the contained file. */
  probe(directory: string, absoluteMediaPath: string): Promise<MediaProbeRun>;
  measureAudioLoudness?(
    directory: string,
    absoluteMediaPath: string,
  ): Promise<import('./studio-render').AudioLoudness>;
  /** Fixed frame-index extraction; bytes leave the private per-run directory only on success. */
  renderPreviewStrip?(
    directory: string,
    absoluteMediaPath: string,
    frameIndices: readonly number[],
  ): Promise<Uint8Array>;
}

export class MediaToolingError extends Error {
  public constructor(public readonly code: string) {
    super(code);
    this.name = 'MediaToolingError';
  }
}
