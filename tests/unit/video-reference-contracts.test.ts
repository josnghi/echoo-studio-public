import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createRuntime } from '../../apps/control-plane/src/runtime';
import {
  generationIntentSchema,
  providerReferenceInputLimit,
  providerReferenceCapabilityMatch,
} from '../../packages/contracts/src/index';

describe('video reference contracts', () => {
  const roots: string[] = [];
  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  it('requires an immutable media type and reference role', () => {
    const base = {
      prompt: 'Use this source clip.',
      settings: {
        mediaType: 'video',
        model: 'Omni 1.2 Flash',
        aspectRatio: '9:16',
        duration: '8s',
        resolution: '720p',
        batchCount: 1,
      },
      references: [
        {
          kind: 'managed_asset',
          assetId: 'asset_source_video',
          sha256: 'a'.repeat(64),
          mediaType: 'video',
          role: 'reference',
        },
      ],
    };

    expect(generationIntentSchema.safeParse(base).success).toBe(true);
    expect(
      generationIntentSchema.safeParse({
        ...base,
        references: [{ ...base.references[0], mediaType: undefined }],
      }).success,
    ).toBe(false);
    expect(
      generationIntentSchema.safeParse({
        ...base,
        references: [{ ...base.references[0], role: undefined }],
      }).success,
    ).toBe(false);
  });

  it('uses central per-media Ingredient quotas for every currently registered Flow route', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'echoo-video-capability-'));
    roots.push(root);
    const runtime = createRuntime({ stateRoot: root });
    try {
      const provider = (await runtime.application.providerCapabilitiesList()).find(
        (candidate) => candidate.id === 'google_flow',
      );
      const omni = provider?.capabilities.find(
        (candidate) =>
          candidate.mediaType === 'video' && candidate.models.includes('Omni 1.1 Flash'),
      );
      const veo = provider?.capabilities.find(
        (candidate) =>
          candidate.mediaType === 'video' && candidate.models.includes('Veo 3.1 - Lite'),
      );
      const nano = provider?.capabilities.find(
        (candidate) =>
          candidate.mediaType === 'image' && candidate.models.includes('Nano Banana 2.1'),
      );
      const references = (mediaType: 'image' | 'video', count: number) =>
        Array.from({ length: count }, () => ({ mediaType, role: 'reference' as const }));
      const imageReferences = (count: number) => references('image', count);
      const videoReferences = (count: number) => references('video', count);

      // Former five-image + video combinations have no retired route, at every boundary.
      expect(omni).toBeUndefined();
      expect(providerReferenceInputLimit(omni)).toBeNull();
      for (const refs of [
        videoReferences(1),
        [...imageReferences(1), ...videoReferences(1)],
        [...imageReferences(5), ...videoReferences(1)],
        imageReferences(5),
        [...imageReferences(6), ...videoReferences(1)],
        [...imageReferences(5), ...videoReferences(2)],
      ]) {
        expect(providerReferenceCapabilityMatch(omni, refs)).toEqual({
          available: false,
          reason: 'model_route:unknown',
        });
      }

      expect(veo?.referenceMediaInputs).toEqual([
        { mediaType: 'image', role: 'reference', maxCount: 3 },
      ]);
      expect(providerReferenceInputLimit(veo)).toBe(3);
      expect(providerReferenceCapabilityMatch(veo, imageReferences(3))).toEqual({
        available: true,
        reason: null,
      });
      expect(providerReferenceCapabilityMatch(veo, imageReferences(4))).toEqual({
        available: false,
        reason: 'reference_media_count:image:4',
      });
      expect(providerReferenceCapabilityMatch(veo, videoReferences(1))).toEqual({
        available: false,
        reason: 'reference_media_type:video',
      });

      expect(nano?.referenceMediaInputs).toEqual([
        { mediaType: 'image', role: 'reference', maxCount: 10 },
      ]);
      expect(providerReferenceInputLimit(nano)).toBe(10);
      expect(providerReferenceCapabilityMatch(nano, imageReferences(10))).toEqual({
        available: true,
        reason: null,
      });
      expect(providerReferenceCapabilityMatch(nano, imageReferences(11))).toEqual({
        available: false,
        reason: 'reference_media_count:image:11',
      });
      expect(providerReferenceCapabilityMatch(nano, videoReferences(1))).toEqual({
        available: false,
        reason: 'reference_media_type:video',
      });
    } finally {
      await runtime.close();
    }
  });
});
