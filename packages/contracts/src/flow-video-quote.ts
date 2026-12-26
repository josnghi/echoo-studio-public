import {
  OMNI_1_2_DURATION_RANGE,
  providerDurationValues,
  type GenerationVideoMode,
} from './studio';

export const MAX_PRODUCTION_ESTIMATE = 100_000;

const omniSource = 'Profile Flow · Omni 1.2 Discovery (07/11/2026)';
const veoSource = 'Profile Flow · Veo 3.1 Lite Discovery (07/11/2026)';

type VideoQuoteSelection = {
  model: string;
  resolution: string;
  duration: string;
  videoMode?: GenerationVideoMode | undefined;
  batchCount: number;
};

/** Offline estimates from the observed capability profile. Prepare still reads the exact quote. */
export function flowVideoQuote(settings: VideoQuoteSelection, creditCeiling: number) {
  const { model, resolution, duration, videoMode = 'Frames', batchCount } = settings;
  if (!Number.isInteger(batchCount) || batchCount < 1 || batchCount > 4) return null;

  let perTake: number;
  let source: string;
  if (model === 'Omni 1.2 Flash' && (resolution === '360p' || resolution === '720p')) {
    if (
      !providerDurationValues(
        { durations: [], durationRange: OMNI_1_2_DURATION_RANGE },
        videoMode,
      ).includes(duration)
    )
      return null;
    const seconds = Number.parseInt(duration, 10);
    if (seconds > 10) {
      // Only the 15s end of this tier was quoted in OMNI_1_2_DISCOVERY_RESULT.md and
      // FLOW_CAPABILITY_PROFILE.md §7. Use its budget for an 11–14s request as well.
      perTake = resolution === '720p' ? 60 : 20;
      source = omniSource + ' · mức 15 giây';
    } else {
      // OMNI_1_2_DISCOVERY.md records 360p 8s ×2 = 16 and 720p 6s ×2 = 36,
      // with 720p 10s ×1 = 30. The 3s reads in both modes agree with those rates.
      perTake = seconds * (resolution === '720p' ? 3 : 1);
      source = omniSource;
    }
  } else if (
    model === 'Veo 3.1 - Lite' &&
    resolution === '720p' &&
    ['4s', '6s', '8s'].includes(duration)
  ) {
    // D-184 and the 4s/8s discovery samples in Frames and Ingredients quote 5 per take.
    perTake = 5;
    source = veoSource;
  } else {
    return null;
  }
  const minimum = perTake * batchCount;
  // Show the profile amount even on a run whose budget cannot currently cover it.
  const maximum = Math.max(minimum, Math.min(creditCeiling, MAX_PRODUCTION_ESTIMATE));
  return { minimum, maximum, source };
}

export function isAllowedVideoEstimate(
  quote: NonNullable<ReturnType<typeof flowVideoQuote>>,
  amount: number,
) {
  return Number.isInteger(amount) && amount >= quote.minimum && amount <= quote.maximum;
}
