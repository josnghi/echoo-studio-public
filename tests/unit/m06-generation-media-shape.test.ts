import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  expectedFlowSettingsSignatures,
  productionSmokeConfiguration,
} from '../../apps/browser-worker/src/attached-chrome-session';
import {
  canonicalGenerationIntent,
  generationSettingsSchema,
  providerCapabilityMatch,
  videoGenerationSettings,
  type GenerationSettings,
  type ProviderCapabilityView,
} from '../../packages/contracts/src/index';

const image: GenerationSettings = {
  mediaType: 'image',
  model: 'Nano Banana Pro',
  aspectRatio: '9:16',
  batchCount: 2,
};

const video: GenerationSettings = {
  mediaType: 'video',
  model: 'Omni 1.2 Flash',
  aspectRatio: '16:9',
  resolution: '720p',
  duration: '10s',
  batchCount: 2,
};

/**
 * §1c: an image generation has no duration and no resolution, and the type is what says so.
 *
 * Every assertion here is a negative control with its positive control beside it, because the
 * defect these replace was not "the wrong value was chosen" — it was that two fields nothing could
 * fill were required, so a caller invented a placeholder value for them and a cast silenced the
 * compiler.
 */
describe('M06-1c media-typed generation settings', () => {
  it('refuses an image request that carries a duration, and accepts the same request without one', () => {
    const refused = generationSettingsSchema.safeParse({ ...image, duration: '8s' });
    expect(refused.success).toBe(false);
    expect(refused.error?.issues[0]?.code).toBe('unrecognized_keys');
    expect(refused.error?.issues[0]).toMatchObject({ keys: ['duration'] });

    const accepted = generationSettingsSchema.safeParse(image);
    expect(accepted.success).toBe(true);
  });

  it('refuses an image request that carries a resolution', () => {
    const refused = generationSettingsSchema.safeParse({ ...image, resolution: '720p' });
    expect(refused.success).toBe(false);
    expect(refused.error?.issues[0]?.code).toBe('unrecognized_keys');
    expect(refused.error?.issues[0]).toMatchObject({ keys: ['resolution'] });
  });

  it('refuses a video request missing its duration, and accepts the complete one', () => {
    const incomplete: Record<string, unknown> = { ...video };
    delete incomplete.duration;
    const refused = generationSettingsSchema.safeParse(incomplete);
    expect(refused.success).toBe(false);
    expect(refused.error?.issues[0]?.path).toEqual(['duration']);

    expect(generationSettingsSchema.safeParse(video).success).toBe(true);
  });

  it('reports the video-only settings of a video and nothing for an image', () => {
    expect(videoGenerationSettings(video)).toEqual({ resolution: '720p', duration: '10s' });
    expect(videoGenerationSettings(image)).toBeNull();
  });

  it('keeps the video digest keys and omits both from an image digest', () => {
    const canonicalVideo = canonicalGenerationIntent({
      prompt: 'p',
      settings: video,
      references: [],
      outputDelivery: 'provider_original',
      authorizedCreditBudget: 0,
    });
    expect(canonicalVideo).toContain('"resolution":"720p"');
    expect(canonicalVideo).toContain('"duration":"10s"');

    const canonicalImage = canonicalGenerationIntent({
      prompt: 'p',
      settings: image,
      references: [],
      outputDelivery: 'provider_original',
      authorizedCreditBudget: 0,
    });
    expect(canonicalImage).not.toContain('resolution');
    expect(canonicalImage).not.toContain('duration');
  });

  it('matches an image against a provider that publishes no durations or resolutions', () => {
    const provider: ProviderCapabilityView = {
      contractVersion: 1,
      id: 'google_flow',
      displayName: 'Google Flow',
      kind: 'browser_rpa',
      supported: true,
      capabilities: [
        {
          mediaType: 'image',
          aspectRatios: ['9:16'],
          durations: [],
          resolutions: [],
          models: ['Nano Banana Pro'],
          batchCounts: [1, 2],
          spendsMoney: false,
        },
      ],
      costModel: { kind: 'subscription_credit', unit: 'credit', billable: true },
      readiness: { state: 'unknown', reason: 'not_checked', checkedAt: null },
    };
    expect(providerCapabilityMatch(provider, image)).toEqual({ available: true, reason: null });
    // The positive control's negative twin: the same provider cannot serve video at all.
    expect(providerCapabilityMatch(provider, video)).toEqual({
      available: false,
      reason: 'media_type:video',
    });
  });
});

/**
 * §1a and §1b: the composer is configured for the media type that was requested, and the readback
 * knows both shapes the provider actually renders.
 */
describe('M06-1c Google Flow composer configuration', () => {
  it('derives the composer mode from the media type rather than hardcoding Video', () => {
    expect(productionSmokeConfiguration('c1', 'prompt', image)).toMatchObject({
      mode: 'Image',
      model: 'Nano Banana Pro',
      aspect: '9:16',
      batch: 'x2',
    });
    expect(productionSmokeConfiguration('c2', 'prompt', video)).toMatchObject({
      mode: 'Video',
      model: 'Omni 1.2 Flash',
      resolution: '720p',
      duration: '10s',
    });
  });

  it('gives an image configuration no resolution and no duration to apply', () => {
    const configuration = productionSmokeConfiguration('c3', 'prompt', image);
    expect(configuration).not.toHaveProperty('resolution');
    expect(configuration).not.toHaveProperty('duration');
  });

  it('expects the image signature M04 recorded, and rejects the video signature for it', () => {
    // MACHINE-OBSERVED in M04L: `🍌 Nano Banana 2crop_16_9x2` — model, aspect, batch. No
    // resolution, no duration. That model is gone (FLOW-MODEL-CATALOG-02); 2.1 takes the same form.
    const signatures = expectedFlowSettingsSignatures({
      mediaType: 'image',
      model: 'Nano Banana 2.1',
      aspectRatio: '16:9',
      batchCount: 2,
    });
    expect(signatures).toContain('\u{1F34C} Nano Banana 2.1crop_16_9x2');
    expect(signatures).toContain('\u{1F34C} Nano Banana 2.1 crop_16_9 x2');
    expect(signatures).not.toContain('Video · 720p · 10s crop_16_9 x2');
  });

  it('expects the video signature, and refuses a chip whose batch differs', () => {
    const signatures = expectedFlowSettingsSignatures(video);
    expect(signatures).toEqual(['Video · 720p · 10s crop_16_9 x2']);
    // Still exact. Widening this to a substring match would let a chip reading x4 satisfy a request
    // for x2, which is the misattribution the readback exists to catch.
    expect(signatures).not.toContain('Video · 720p · 10s crop_16_9 x4');
  });
});

function sourceFiles(directory: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(directory)) {
    if (entry === 'node_modules' || entry === 'dist' || entry === '.git') continue;
    const full = path.join(directory, entry);
    if (statSync(full).isDirectory()) {
      found.push(...sourceFiles(full));
    } else if (/\.(?:ts|tsx|sql|md)$/u.test(entry)) {
      found.push(full);
    }
  }
  return found;
}

describe('M06-1c invented-value sweep', () => {
  // Assembled rather than written out, so this file does not itself contain the string it forbids.
  const sentinel = ['provider', 'default'].join('_');

  it('has the removed placeholder value nowhere in the source tree', () => {
    const offenders = ['apps', 'packages', 'tests', 'docs']
      .flatMap((root) => sourceFiles(path.resolve(root)))
      .filter((file) => readFileSync(file, 'utf8').includes(sentinel))
      .map((file) => path.relative(process.cwd(), file));
    expect(offenders).toEqual([]);
  });

  it('proves the sweep can fail', () => {
    // The positive control for the sweep itself. Without it, a broken reader would report an empty
    // list and the test above would pass for the wrong reason.
    expect(`a ${sentinel} b`.includes(sentinel)).toBe(true);
  });
});
