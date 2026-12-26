/** Typed non-secret settings stored in the singleton `system_settings` row. */
export type SystemSettingsRecord = {
  maxConcurrentJobs: number;
  maxInFlightCredits: number;
  /** Minimum spacing, in milliseconds, between live generations opening their tab (D-193). */
  liveLaunchStaggerMs: number;
  providerLibraryReconEnabled: boolean;
  /** 046: drive a headless/windowless Chrome on the configured port (off = headed/visible guard). */
  allowHeadlessChrome: boolean;
  defaultMediaOutputParent: string | null;
  /** M07 2a (037): user-installed ffmpeg/ffprobe directory; null is deliberately unconfigured. */
  ffmpegBinDirectory: string | null;
  revision: number;
  updatedAt: string | null;
};

/** Browser-principal view composed with the existing, separately protected presence policy. */
export type SystemSettingsView = Omit<
  SystemSettingsRecord,
  'updatedAt' | 'ffmpegBinDirectory' | 'allowHeadlessChrome'
> & {
  /** Always present from the control plane since 037; optional only for older view fixtures. */
  ffmpegBinDirectory?: string | null;
  /** Always present from the control plane since 046; optional only for older view fixtures. */
  allowHeadlessChrome?: boolean | undefined;
  presence: {
    required: boolean;
    sessionTtlSeconds: number;
    revision: number;
  };
};

/**
 * The FFmpeg section's own typed complete write. It shares the singleton row and its revision with
 * {@link SystemSettingsSetInput}; neither write touches the other's columns.
 */
export type SystemSettingsMediaToolingSetInput = {
  ffmpegBinDirectory: string | null;
  expectedRevision: number;
};

export type SystemSettingsSetInput = {
  maxConcurrentJobs: number;
  maxInFlightCredits: number;
  liveLaunchStaggerMs: number;
  providerLibraryReconEnabled: boolean;
  /** Absent keeps the stored value. */
  allowHeadlessChrome?: boolean | undefined;
  defaultMediaOutputParent: string | null;
  expectedRevision: number;
};

export const SYSTEM_SETTINGS_REVISION_CONFLICT = 'SYSTEM_SETTINGS_REVISION_CONFLICT';
