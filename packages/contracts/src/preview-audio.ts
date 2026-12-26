/** Regenerable browser preview data. Never a render job or a managed derived asset. */
export const PREVIEW_AUDIO_SAMPLES = 480000;
export const PREVIEW_AUDIO_RATE = 48000;
export type PreviewAudioSource = {
  assetId: string;
  sha256: string;
  sizeBytes: number;
  internalRelativePath: string;
};
export interface PreviewAudioSourcePort {
  editorPreviewAudioSource(contentId: string, sourceId: string): PreviewAudioSource | null;
}
export interface PreviewAudioCachePort {
  get(
    key: string,
    signal: AbortSignal,
    extract: (signal: AbortSignal) => Promise<Uint8Array>,
  ): Promise<Uint8Array>;
}
export type PreviewAudioExtraction = {
  directory: string;
  absoluteMediaPath: string;
  managedRoot: string;
  chunkIndex: number;
  chunkDurationSec?: 1 | 10;
  signal: AbortSignal;
};
export type PreviewAudioEnvelope = {
  start: number;
  length: number;
  edge: 'in' | 'out';
  curve: 'tri' | 'qsin';
};
export type PreviewAudioClip = {
  streamIndex?: number;
  id: string;
  trackId: string;
  sourceId: string;
  sourceStart: number;
  sourceEnd: number;
  start: number;
  length: number;
  gain: number;
  envelopes: PreviewAudioEnvelope[];
};
export type PreviewAudioDuck = {
  keys: string[];
  destinations: string[];
  thresholdDb: number;
  ratio: number;
  attackMs: number;
  releaseMs: number;
  rangeDb: number;
};
export type PreviewAudioPlan = {
  chunkSamples?: number;
  contentItemId: string;
  durationSamples: number;
  nativeEligible: boolean;
  clips: PreviewAudioClip[];
  ducking: PreviewAudioDuck[];
  disclosures: string[];
};
