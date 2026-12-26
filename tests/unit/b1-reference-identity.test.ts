import { describe, expect, it } from 'vitest';
import {
  providerPickerGridIdentity,
  providerPickerIdentityObservation,
} from '../../apps/browser-worker/src/attached-chrome-session';
import {
  reconcileGoogleFlowPrecreateInventory,
  type GoogleFlowResultInventory,
} from '../../apps/browser-worker/src/google-flow-reconciliation';

const picker = providerPickerIdentityObservation(
  'https://flow-content.google/asb/opaque-reference',
  null,
);
const id = picker.canonicalProviderIdentity;
const grid = (): GoogleFlowResultInventory => ({
  pageSessionOrdinal: 0,
  items: [
    {
      providerResultId: id,
      imageReady: true,
      videoReady: false,
      settled: true,
      providerTypedImage: true,
    },
  ],
  rejectedCount: 0,
  generatingCount: 0,
  readComplete: true,
  inventoryCoverage: 'full',
  readDiagnostics: {
    observedRelevantCount: 1,
    uncanonicalisableCount: 0,
    ambiguousIdentityCount: 0,
    unsettledRelevantCount: 0,
  },
});

describe('D canonical IMAGE bridge', () => {
  it('requires positive authoritative settled typed IMAGE proof, while preserving UUID paths', () => {
    expect(providerPickerGridIdentity(picker)).toBeNull();
    expect(providerPickerGridIdentity(picker, 'image', grid())).toBe(id);
    const uuid = '12345678-1234-4234-8234-123456789abc';
    const existing = providerPickerIdentityObservation(
      `https://flow-content.google/image/${uuid}`,
      null,
    );
    expect(providerPickerGridIdentity(existing)).toBe(`flow_media_id_${uuid}`);
    expect(providerPickerGridIdentity(existing, 'video')).toBe(existing.canonicalProviderIdentity);
  });

  it.each([
    'video',
    'untyped',
    'duplicate',
    'unsettled',
    'incomplete',
    'no-diagnostics',
    'invalid',
    'wrong-identity',
  ])('%s never supplies a bridge', (shape) => {
    const observed = grid();
    const item = observed.items[0];
    if (!item) throw new Error('Synthetic item absent');
    if (shape === 'video') {
      delete item.providerTypedImage;
      item.imageReady = false;
      item.videoReady = true;
    }
    if (shape === 'untyped') delete item.providerTypedImage;
    if (shape === 'duplicate') observed.items.push({ ...item });
    if (shape === 'unsettled') item.settled = false;
    if (shape === 'incomplete') observed.readComplete = false;
    if (shape === 'no-diagnostics') delete observed.readDiagnostics;
    if (shape === 'invalid' && observed.readDiagnostics)
      observed.readDiagnostics.ambiguousIdentityCount = 1;
    if (shape === 'wrong-identity') item.providerResultId = `flow_media_sha256_${'f'.repeat(64)}`;
    expect(providerPickerGridIdentity(picker, 'image', observed)).toBeNull();
  });

  it.each(['same', 'changed', 'retyped', 'untyped'])(
    'pre-Create read-back %s preserves or refuses the exact bridged reference',
    async (shape) => {
      const initial = grid();
      const reference = initial.items[0];
      if (!reference) throw new Error('Synthetic reference absent');
      const current = grid();
      const item = current.items[0];
      if (!item) throw new Error('Synthetic read absent');
      if (shape === 'changed') item.providerResultId = `flow_media_sha256_${'f'.repeat(64)}`;
      if (shape === 'retyped') {
        delete item.providerTypedImage;
        item.videoReady = true;
      }
      if (shape === 'untyped') delete item.providerTypedImage;
      const result = await reconcileGoogleFlowPrecreateInventory(
        {
          read: async () => current,
          wait: async () => {
            throw new Error('No retry of a changed reference');
          },
        },
        {
          initialInventory: initial,
          accountedReferenceItems: [{ ...reference, canonicalImageReference: true }],
          maximumReads: 2,
        },
      );
      expect(result).toMatchObject(
        shape === 'same'
          ? { kind: 'reconciled', reads: 1 }
          : {
              kind: 'refused',
              reason: 'identity_not_canonicalisable',
              reads: 1,
              absorbed: 0,
            },
      );
    },
  );
});
