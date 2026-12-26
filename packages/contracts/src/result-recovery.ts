import type { JobView } from './index';
import type { GenerationIntentView, LiveProviderProjectBinding } from './live-execution';

export type ResultRecoveryTarget = {
  jobId: string;
  providerExecutionId: string;
  project: LiveProviderProjectBinding;
  intent: GenerationIntentView;
  candidates: Array<{ ordinal: number; providerResultId: string | null }>;
};
export type RecoveredProviderOutput = {
  ordinal: number;
  providerResultId: string;
  bytes: Uint8Array;
  mimeType: 'video/mp4' | 'video/webm' | 'image/png' | 'image/jpeg' | 'image/webp';
  canonicalMediaUrl: string | null;
};
export type RecoveryStoredAsset = {
  assetId: string;
  sha256: string;
  mimeType: string;
  sizeBytes: number;
  internalRelativePath: string;
  createdAt: string;
};
export type StoredRecoveredOutput = Omit<RecoveredProviderOutput, 'bytes'> & {
  asset: RecoveryStoredAsset;
};
export interface ResultRecoveryPort {
  resultRecoveryTarget(jobId: string): ResultRecoveryTarget;
  completeResultRecovery(
    target: ResultRecoveryTarget,
    outputs: StoredRecoveredOutput[],
    correlationId: string,
  ): JobView;
}
