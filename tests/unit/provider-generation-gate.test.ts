import { describe, expect, it } from 'vitest';
import {
  evaluateProviderGenerationGate,
  type GenerationCapabilityRequest,
  type ProviderCapabilityView,
} from '../../packages/contracts/src/index';

const provider: ProviderCapabilityView = {
  contractVersion: 1,
  id: 'google_flow',
  displayName: 'Google Flow',
  kind: 'browser_rpa',
  supported: true,
  capabilities: [
    {
      mediaType: 'image',
      models: ['Free image'],
      aspectRatios: ['9:16'],
      durations: [],
      resolutions: [],
      batchCounts: [1],
      spendsMoney: false,
    },
    {
      mediaType: 'video',
      models: ['Paid video'],
      aspectRatios: ['9:16'],
      durations: ['8s'],
      resolutions: ['720p'],
      batchCounts: [1],
      spendsMoney: true,
    },
  ],
  costModel: { kind: 'subscription_credit', unit: 'credit', billable: true },
  readiness: { state: 'unknown', reason: 'not_checked', checkedAt: null },
};

const image: GenerationCapabilityRequest = {
  mediaType: 'image',
  model: 'Free image',
  aspectRatio: '9:16',
  batchCount: 1,
};
const video: GenerationCapabilityRequest = {
  mediaType: 'video',
  model: 'Paid video',
  aspectRatio: '9:16',
  duration: '8s',
  resolution: '720p',
  batchCount: 1,
};
const ready = {
  provider,
  providerId: provider.id,
  request: image,
  projectLink: { providerId: provider.id },
  networkProvidersEnabled: true,
  billableActionsEnabled: true,
};

describe('the shared provider generation gate preserves first-run refusal order', () => {
  it.each([
    ['provider_not_configured', { provider: undefined }],
    [
      'media_type:video',
      { provider: { ...provider, capabilities: [provider.capabilities[0]!] }, request: video },
    ],
    ['aspect_ratio:16:9', { request: { ...image, aspectRatio: '16:9' } }],
    ['duration:6s', { request: { ...video, duration: '6s' } }],
    ['resolution:360p', { request: { ...video, resolution: '360p' } }],
    ['batch_count:2', { request: { ...image, batchCount: 2 } }],
    ['model:Retired image', { request: { ...image, model: 'Retired image' } }],
    ['provider_project_not_linked', { projectLink: null }],
    ['provider_project_not_linked', { projectLink: { providerId: 'other' } }],
    ['network_provider_policy_disabled', { networkProvidersEnabled: false }],
    ['billable_action_policy_disabled', { request: video, billableActionsEnabled: false }],
    [
      'provider_not_ready:account_unavailable',
      {
        provider: {
          ...provider,
          readiness: {
            state: 'not_ready' as const,
            reason: 'account_unavailable',
            checkedAt: '2026-09-28T00:00:00.000Z',
          },
        },
      },
    ],
    [null, {}],
    [null, { billableActionsEnabled: false }],
  ] satisfies Array<
    [string | null, Partial<Parameters<typeof evaluateProviderGenerationGate>[0]>]
  >)('returns %s for an isolated provider fact', (reason, change) => {
    expect(evaluateProviderGenerationGate({ ...ready, ...change })).toBe(reason);
  });

  it('passes production unknown readiness but refuses only explicit not_ready', () => {
    expect(evaluateProviderGenerationGate(ready)).toBeNull();
    expect(
      evaluateProviderGenerationGate({
        ...ready,
        provider: {
          ...provider,
          readiness: { state: 'ready', reason: null, checkedAt: '2026-09-28T00:00:00.000Z' },
        },
      }),
    ).toBeNull();
  });

  it('returns the earliest refusal when several facts fail', () => {
    expect(
      evaluateProviderGenerationGate({
        ...ready,
        provider: undefined,
        projectLink: null,
        networkProvidersEnabled: false,
      }),
    ).toBe('provider_not_configured');
    expect(
      evaluateProviderGenerationGate({
        ...ready,
        request: { ...image, model: 'Retired image' },
        projectLink: null,
        networkProvidersEnabled: false,
      }),
    ).toBe('model:Retired image');
  });
});
