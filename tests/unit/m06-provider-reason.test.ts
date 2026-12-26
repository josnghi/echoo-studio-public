import { describe, expect, it } from 'vitest';
import {
  PROVIDER_REASON_MAX_LENGTH,
  providerReasonFromFragments,
  sharesPromptRun,
} from '../../apps/browser-worker/src/google-flow-provider-reason';

/**
 * M06-1i §6. The provider's own reason, kept verbatim — and never a quotation of the prompt.
 */
describe('provider refusal reason', () => {
  const policy =
    'This prompt might violate our policies about generating prominent people. Please try a different prompt or send feedback.';
  const noCharge = 'You have not been charged for this generation.';
  const prompt = 'Tiểu Hoa đi dạo trên bãi biển Vũng Tàu lúc hoàng hôn, mặc váy trắng';

  it('keeps the provider sentences verbatim, in order, without duplicates', () => {
    expect(providerReasonFromFragments([policy, noCharge, policy], prompt)).toBe(
      `${policy} ${noCharge}`,
    );
    // Whitespace the DOM added is not the provider's; the words and their order are.
    expect(providerReasonFromFragments([`  ${policy}\n`], prompt)).toBe(policy);
  });

  it('withholds a message that may quote the prompt, whole', () => {
    const quoting = `${policy} Prompt: ${prompt}`;
    expect(sharesPromptRun(quoting, prompt)).toBe(true);
    expect(providerReasonFromFragments([quoting, noCharge], prompt)).toBeNull();
    // A shorter run is caught too, whatever its case.
    expect(
      providerReasonFromFragments([`${policy} "BÃI BIỂN VŨNG TÀU LÚC HOÀNG"`], prompt),
    ).toBeNull();
    // Positive control: the provider's own sentences share no run with this prompt.
    expect(sharesPromptRun(`${policy} ${noCharge}`, prompt)).toBe(false);
  });

  it('withholds a very short prompt that appears whole', () => {
    expect(providerReasonFromFragments([`${policy} cat`], 'cat')).toBeNull();
    expect(providerReasonFromFragments([policy], 'cat')).toBe(policy);
  });

  it('keeps nothing rather than a cut message', () => {
    expect(providerReasonFromFragments([], prompt)).toBeNull();
    expect(providerReasonFromFragments(['   '], prompt)).toBeNull();
    expect(
      providerReasonFromFragments(['x'.repeat(PROVIDER_REASON_MAX_LENGTH + 1)], prompt),
    ).toBeNull();
    expect(
      providerReasonFromFragments(['x'.repeat(PROVIDER_REASON_MAX_LENGTH)], prompt),
    ).toHaveLength(PROVIDER_REASON_MAX_LENGTH);
  });
});
