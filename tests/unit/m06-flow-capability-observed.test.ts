import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createRuntime } from '../../apps/control-plane/src/runtime';
import {
  GOOGLE_FLOW_AUTHORIZED_IMAGE_MODELS,
  GOOGLE_FLOW_AUTHORIZED_VIDEO_MODELS,
} from '../../apps/browser-worker/src/google-flow-zero-cost-smoke';

type ObservedLists = {
  aspectRatios: string[];
  durations: string[];
  resolutions: string[];
  batchCounts: number[];
};

const observed = JSON.parse(
  readFileSync(path.join(__dirname, '../fixtures/google-flow-observed-settings.json'), 'utf8'),
) as {
  image: ObservedLists & { models: string[] };
  video: { models: string[]; byModel: Record<string, ObservedLists> };
};

/**
 * M06-1i §5. Every list the Google Flow capability declares is held to a machine-observed capture.
 *
 * Two lists were found overstating the surface by reading a file (M06-1f §7's aspect ratios, and a
 * claimed image ×3 in M06-1i). The second turned out to be the reading that was wrong: every capture
 * and the Product Owner's own screenshot show `x3` in the image composer. So a list here is equal to
 * the observation, not merely inside it — a list narrower than the surface is also a mismatch.
 * Models are the one deliberate subset: the capability lists what the adapter is authorized to
 * drive, and every one of those must have been observed.
 */
describe('Google Flow capability against the observed settings surface', () => {
  const roots: string[] = [];
  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  async function flowCapabilities() {
    const root = mkdtempSync(path.join(tmpdir(), 'echoo-m06-capability-'));
    roots.push(root);
    const runtime = createRuntime({ stateRoot: root });
    const providers = await runtime.application.providerCapabilitiesList();
    await runtime.close();
    const flow = providers.find((provider) => provider.id === 'google_flow');
    if (!flow) throw new Error('google_flow capability missing');
    return flow.capabilities;
  }

  it('declares the image lists exactly as observed, including x3', async () => {
    const [image, ...others] = (await flowCapabilities()).filter((c) => c.mediaType === 'image');
    expect(others).toEqual([]);
    expect([...(image?.aspectRatios ?? [])].sort()).toEqual(
      [...observed.image.aspectRatios].sort(),
    );
    expect(image?.durations).toEqual(observed.image.durations);
    expect(image?.resolutions).toEqual(observed.image.resolutions);
    expect(image?.batchCounts).toEqual([1, 2, 3, 4]);
    expect(image?.batchCounts).toEqual(observed.image.batchCounts);
    for (const model of image?.models ?? []) expect(observed.image.models).toContain(model);
    expect([...(image?.models ?? [])].sort()).toEqual(
      [...GOOGLE_FLOW_AUTHORIZED_IMAGE_MODELS].sort(),
    );
  });

  it('declares each video model with exactly the lists observed for that model', async () => {
    const videos = (await flowCapabilities()).filter((c) => c.mediaType === 'video');
    const declared = videos.flatMap((capability) => capability.models);
    expect([...declared].sort()).toEqual([...GOOGLE_FLOW_AUTHORIZED_VIDEO_MODELS].sort());
    for (const capability of videos) {
      for (const model of capability.models) {
        expect(observed.video.models).toContain(model);
        const lists = observed.video.byModel[model];
        expect(lists, model).toBeDefined();
        expect([...capability.aspectRatios].sort(), model).toEqual(
          [...(lists?.aspectRatios ?? [])].sort(),
        );
        expect(capability.durations, model).toEqual(lists?.durations);
        expect(capability.resolutions, model).toEqual(lists?.resolutions);
        expect(capability.batchCounts, model).toEqual(lists?.batchCounts);
      }
    }
  });

  it('declares exactly the two authorized video models, all spending money', async () => {
    // FLOW-MODEL-CATALOG-01: the free "Veo 3.1 - Lite [Lower Priority]" is gone, and its renamed
    // successor quotes 5 credits per x1. A capability that still called it free would under-state
    // spend in the Studio and in the billable-policy check.
    const videos = (await flowCapabilities()).filter((c) => c.mediaType === 'video');
    expect(videos.flatMap((capability) => capability.models).sort()).toEqual([
      'Omni 1.2 Flash',
      'Veo 3.1 - Lite',
    ]);
    for (const capability of videos) {
      expect(capability.spendsMoney, capability.models.join(', ')).toBe(true);
    }
    expect(observed.video.models).not.toContain('Veo 3.1 - Lite [Lower Priority]');
  });

  it('lists Nano Banana 2.1 first, offers 2 Lite as its own model, drops 2, and spends nothing', async () => {
    // FLOW-MODEL-CATALOG-02. The order is the default: a new image draft starts on the first model.
    // `spendsMoney` is unchanged; the per-job quote check remains the authority on price.
    const [image] = (await flowCapabilities()).filter((c) => c.mediaType === 'image');
    expect(image?.models).toEqual(['Nano Banana 2.1', 'Nano Banana Pro', 'Nano Banana 2 Lite']);
    expect(image?.models).not.toContain('Nano Banana 2');
    expect(image?.spendsMoney).toBe(false);
    expect(observed.image.models).not.toContain('Nano Banana 2');
  });

  it('detects a list that differs from the observation in either direction', () => {
    // Negative control for the equality the tests above rely on: narrower and wider both fail.
    const narrower = [1, 2, 4];
    const wider = [1, 2, 3, 4, 5];
    expect(narrower).not.toEqual(observed.image.batchCounts);
    expect(wider).not.toEqual(observed.image.batchCounts);
    expect(observed.video.byModel['Omni 1.1 Flash']?.durations).not.toEqual(['4s', '6s', '8s']);
  });
});
