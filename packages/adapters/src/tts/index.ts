export type TtsRequest = {
  text: string;
  voiceId: string;
  language: string;
};
export interface TtsSupplier {
  synthesize(input: TtsRequest): Promise<Uint8Array>;
}
export type TtsConfig = { enabled: boolean };
export const DEFAULT_TTS_CONFIG: Readonly<TtsConfig> = Object.freeze({ enabled: false });

export class TtsSupplierReviewRequired extends Error {
  readonly code = 'TTS_SUPPLIER_REVIEW_REQUIRED';

  constructor(enabled: boolean) {
    super(
      enabled
        ? 'TTS supplier review and Product Owner approval are required before connecting a real supplier.'
        : 'TTS is disabled. A TTS supplier data-boundary review and Product Owner approval are required.',
    );
    this.name = 'TtsSupplierReviewRequired';
  }
}

/** Production entry point. Supplier transport is unavailable until the separate review. */
export class RealTtsSupplier implements TtsSupplier {
  constructor(private readonly config: Readonly<TtsConfig> = DEFAULT_TTS_CONFIG) {}

  synthesize(_input: TtsRequest): Promise<Uint8Array> {
    return Promise.reject(new TtsSupplierReviewRequired(this.config.enabled));
  }
}
