import { describe, expect, it } from 'vitest';
import {
  providerAssetIdentityDurability,
  providerReferenceDurabilities,
} from '../../packages/contracts/src/index';

/**
 * D-112. Which provider-side identities a human authorisation may be bound to.
 *
 * The measurement behind this is not a hypothesis: Flow's `/asb/` thumbnail locators rotated between
 * 2026-09-03 and 2026-09-04, leaving 6 of 23 identities in common, and an approval bound to one of
 * them became unsatisfiable. The rule is therefore pointed fail-closed — a shape this function does
 * not recognise is `unknown`, never durable.
 */
describe('provider reference identity durability', () => {
  it('names the rotating Flow thumbnail locator a session locator, on either host', () => {
    expect(
      providerAssetIdentityDurability('https://flow.google.com/asb/AB-nOUZwDRmpMIefPSM19FTqy'),
    ).toBe('session_locator');
    expect(
      providerAssetIdentityDurability(
        'https://lh3.googleusercontent.com/asb/AB-nOUZXxtOWbH6a7Y4dwSsVWhBe',
      ),
    ).toBe('session_locator');
  });

  it('admits only the observed durable content-id shape', () => {
    expect(
      providerAssetIdentityDurability(
        'https://flow-content.google/image/259af48c-1182-4306-a198-52c515101ce5',
      ),
    ).toBe('stable_provider_id');
    // Same host, wrong shape: a durable answer is earned by an observed shape, not by a hostname.
    expect(providerAssetIdentityDurability('https://flow-content.google/image/not-a-uuid')).toBe(
      'unknown',
    );
    expect(providerAssetIdentityDurability('https://flow-content.google/thumb/259af48c')).toBe(
      'unknown',
    );
  });

  it('treats an absent, malformed, or unrecognised URL as unknown rather than durable', () => {
    expect(providerAssetIdentityDurability(null)).toBe('unknown');
    expect(providerAssetIdentityDurability(undefined)).toBe('unknown');
    expect(providerAssetIdentityDurability('not a url')).toBe('unknown');
    expect(providerAssetIdentityDurability('https://example.invalid/media/1.png')).toBe('unknown');
  });

  it('keeps the tier vocabulary closed, with the Echoo-owned identity strongest', () => {
    expect([...providerReferenceDurabilities]).toEqual([
      'echoo_managed_asset',
      'stable_provider_id',
      'session_locator',
      'unknown',
    ]);
  });
});
