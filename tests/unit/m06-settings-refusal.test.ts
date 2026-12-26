import { describe, expect, it } from 'vitest';
import {
  compareFlowSettingsSignature,
  describeFlowSettingsReadback,
  describeFlowSettingsRefusal,
  firstSignatureDifference,
  GOOGLE_FLOW_SETTINGS_REFUSAL_REASONS,
  GOOGLE_FLOW_SETTINGS_STEPS,
  settingsInteractionCause,
} from '../../apps/browser-worker/src/google-flow-settings-refusal';
import { expectedFlowSettingsSignatures } from '../../apps/browser-worker/src/attached-chrome-session';
import { normalizeFlowVisibleName } from '../../apps/browser-worker/src/google-flow-zero-cost-smoke';

/**
 * M06-1i §1 and §2. The settings step's refusal vocabulary, and the diagnostic that makes two
 * identically rendered signatures legible.
 *
 * On 2026-09-16 a refusal printed `"🍌 Nano Banana 2 crop_9_16 x1"` as both the accepted form and
 * the observed one. Read from the durable record, the two were byte-for-byte equal: the readback had
 * matched, and a model sub-step had refused, and the message reported the readback anyway. These
 * tests hold both halves — a mismatch that renders identically is reported by code point, and the
 * comparison itself is not widened to make it go away.
 */
describe('settings signature comparison', () => {
  const rendered = '🍌 Nano Banana 2 crop_9_16 x1';
  const variationSelector = String.fromCodePoint(0xfe0f);
  const withVariationSelector = `🍌${variationSelector} Nano Banana 2 crop_9_16 x1`;

  it('reports the first differing index and both code points for identically rendered strings', () => {
    expect(firstSignatureDifference(rendered, withVariationSelector)).toEqual({
      index: 1,
      expected: 'U+0020',
      observed: 'U+FE0F',
    });
    const readback = compareFlowSettingsSignature([rendered], withVariationSelector);
    expect(readback.matched).toBe(false);
    expect(describeFlowSettingsReadback(readback)).toContain('index 1: U+0020 vs U+FE0F');
  });

  it('reports `end` where one side runs out first, and nothing for equal strings', () => {
    expect(firstSignatureDifference('x1', 'x1 ')).toEqual({
      index: 2,
      expected: 'end',
      observed: 'U+0020',
    });
    // Positive control: equal strings have no difference to report.
    expect(firstSignatureDifference(rendered, rendered)).toBeUndefined();
  });

  it('passes both sides through the same normalization', () => {
    // A no-break space on the source side and an ordinary one on the DOM side fold to one form
    // under NFKC; so does a tab inside the chip. Neither side is normalized differently.
    const noBreakSpace = String.fromCodePoint(0xa0);
    const accepted = [`🍌 Nano Banana 2${noBreakSpace}crop_9_16 x1`];
    const readback = compareFlowSettingsSignature(accepted, '🍌 Nano Banana 2 crop_9_16\tx1');
    expect(readback).toMatchObject({ matched: true, differences: [], observed: rendered });
    expect(readback.expected).toEqual([rendered]);
    // Every accepted form the adapter builds is already a fixed point of that normalization.
    for (const settings of [
      {
        mediaType: 'image',
        model: 'Nano Banana 2',
        aspectRatio: '9:16',
        batchCount: 1,
      } as const,
      {
        mediaType: 'video',
        model: 'Omni 1.2 Flash',
        aspectRatio: '16:9',
        resolution: '720p',
        duration: '8s',
        batchCount: 2,
      } as const,
    ]) {
      for (const signature of expectedFlowSettingsSignatures(settings)) {
        expect(normalizeFlowVisibleName(signature)).toBe(signature);
      }
    }
  });

  it('is not widened: a variation selector and a different batch both still refuse', () => {
    // NFKC does not remove U+FE0F, and the comparison must not be relaxed until it does.
    expect(compareFlowSettingsSignature([rendered], withVariationSelector).matched).toBe(false);
    const batch = compareFlowSettingsSignature([rendered], '🍌 Nano Banana 2 crop_9_16 x2');
    expect(batch.matched).toBe(false);
    expect(batch.differences).toEqual([{ index: 27, expected: 'U+0031', observed: 'U+0032' }]);
    // A prefix is not a match either: `Nano Banana 2 Lite` begins with `Nano Banana 2`.
    expect(
      compareFlowSettingsSignature([rendered], '🍌 Nano Banana 2 Lite crop_9_16 x1').matched,
    ).toBe(false);
  });
});

describe('settings refusal vocabulary', () => {
  it('names and describes the Ingredients surface refusals', () => {
    expect(GOOGLE_FLOW_SETTINGS_STEPS).toContain('reference_mode');
    for (const reason of [
      'reference_mode_unresolved',
      'reference_mode_not_verified',
      'reference_mode_interaction_failed',
    ] as const) {
      expect(GOOGLE_FLOW_SETTINGS_REFUSAL_REASONS).toContain(reason);
      expect(
        describeFlowSettingsRefusal({
          reason,
          step: 'reference_mode',
          expected: ['chrome_extension Ingredients'],
          observed: null,
          differences: [],
        }),
      ).toContain(`flow.compose.settings:${reason}`);
    }
  });
  it('names the sub-step in every reason', () => {
    const prefixes = new Set<string>([...GOOGLE_FLOW_SETTINGS_STEPS, 'model']);
    for (const reason of GOOGLE_FLOW_SETTINGS_REFUSAL_REASONS) {
      const named = [...prefixes].some((step) => reason.startsWith(`${step}_`));
      expect(named, reason).toBe(true);
      // A reason becomes part of a file name and a durable key: nothing that needs escaping.
      expect(reason).toMatch(/^[a-z_]+$/u);
    }
    expect(new Set(GOOGLE_FLOW_SETTINGS_REFUSAL_REASONS).size).toBe(
      GOOGLE_FLOW_SETTINGS_REFUSAL_REASONS.length,
    );
  });

  it('describes a refusal by key first, bounded under the audit limit', () => {
    const description = describeFlowSettingsRefusal({
      reason: 'batch_unresolved',
      step: 'batch',
      expected: ['x3'],
      observed: 'x1 | x2 | x4',
      differences: [{ index: 1, expected: 'U+0033', observed: 'U+0031' }],
    });
    expect(description).toBe(
      'flow.compose.settings:batch_unresolved: expected "x3"; observed "x1 | x2 | x4";' +
        ' first difference index 1: U+0033 vs U+0031',
    );
    const long = describeFlowSettingsRefusal({
      reason: 'model_option_not_found',
      step: 'model_option',
      expected: ['x'.repeat(400), 'y'.repeat(400)],
      observed: 'z'.repeat(400),
      differences: [],
    });
    expect(long.startsWith('flow.compose.settings:model_option_not_found:')).toBe(true);
    expect(long.length).toBeLessThanOrEqual(512);
  });

  it('says nothing it did not compare', () => {
    expect(
      describeFlowSettingsRefusal({
        reason: 'open_interaction_failed',
        step: 'open',
        expected: [],
        observed: null,
        differences: [],
      }),
    ).toBe('flow.compose.settings:open_interaction_failed');
  });

  it('carries only the adapter’s own interaction messages, never a browser error text', () => {
    expect(settingsInteractionCause(new Error('settings_open_not_observed'))).toBe(
      'settings_open_not_observed',
    );
    // Negative control: a Playwright-shaped message can embed page text and never passes through.
    expect(
      settingsInteractionCause(
        new Error('locator.click: Timeout 30000ms exceeded <div>secret</div>'),
      ),
    ).toBeNull();
    expect(settingsInteractionCause('settings_open_not_observed')).toBeNull();
  });
});
