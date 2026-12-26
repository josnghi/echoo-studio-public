import { describe, expect, it } from 'vitest';
import {
  generationAspectRatios,
  type ApprovalSummary,
  type GenerationAspectRatio,
} from '../../packages/contracts/src/index';
import { expectedFlowSettingsSignatures } from '../../apps/browser-worker/src/attached-chrome-session';
import { flowAspectRatioChipToken } from '../../apps/browser-worker/src/google-flow-zero-cost-smoke';

/**
 * M06-1f §7. The frame shape is a property of the provider and the media type, not a constant.
 *
 * The Studio offered `9:16`, `16:9` and `1:1` from a literal list while the contract accepted only
 * the first two, so one of the three options a person could see could not be sent at all — and
 * meanwhile Flow's image composer was offering five ratios and its video composer two. A single
 * hardcoded list was wrong in both directions at once.
 */
describe('M06-1f §7 frame shapes come from the capability', () => {
  it('keeps the approval summary and the contract naming the same ratios', () => {
    // `./approvals` imports nothing by design, so it spells the ratios out rather than importing
    // them. This is the check that stops the two copies drifting — a type-level one, because the
    // approval side is a type and has no runtime list to compare.
    type SummaryRatio = NonNullable<ApprovalSummary['requestedAspectRatio']>;
    type Agree = [GenerationAspectRatio] extends [SummaryRatio]
      ? [SummaryRatio] extends [GenerationAspectRatio]
        ? true
        : false
      : false;
    const agree: Agree = true;
    expect(agree).toBe(true);
  });

  it('spells every contract ratio the way the provider renders it, and refuses one it never saw', () => {
    // The chip says `crop_16_9`, never `16:9`, so every ratio the contract allows needs the ligature
    // the provider puts in front of it. A conditional over two ratios answered `crop_16_9` for
    // everything it did not recognise, which would have compared a `1:1` image against the wrong
    // chip **after** the settings were already applied.
    for (const aspect of generationAspectRatios) {
      expect(flowAspectRatioChipToken(aspect), aspect).toMatch(/^crop_/u);
    }
    expect(new Set(generationAspectRatios.map(flowAspectRatioChipToken)).size).toBe(
      generationAspectRatios.length,
    );
    expect(flowAspectRatioChipToken('21:9')).toBeUndefined();
  });

  it('builds the image settings signature for a ratio the old two-branch rule could not', () => {
    expect(
      expectedFlowSettingsSignatures({
        mediaType: 'image',
        model: 'Nano Banana 2.1',
        aspectRatio: '1:1',
        batchCount: 2,
      }),
    ).toEqual(['🍌 Nano Banana 2.1crop_squarex2', '🍌 Nano Banana 2.1 crop_square x2']);
  });
});
