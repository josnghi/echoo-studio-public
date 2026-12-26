import { describe, expect, it } from 'vitest';
import { diagnosePreviewSamples } from '../helpers/preview-sample-diagnostic';

describe('Gate P lag measurement is diagnostic only', () => {
  it('measures a known delay while retaining the failing unshifted comparison and original arrays', () => {
    const expected = Array.from({ length: 8192 }, (_, i) => ((i * 48271) % 65521) / 65521 - 0.5);
    const actual = expected.map((_, i) => (i < 96 ? 0 : expected[i - 96]!));
    const before = [actual.slice(), expected.slice()];
    const diagnostic = diagnosePreviewSamples(actual, expected, 256);
    expect(diagnostic.diagnosticBestLagSamples).toBe(-96);
    expect(diagnostic.diagnosticResidualRms).toBe(0);
    expect(diagnostic.maxAbsError).toBeGreaterThan(0.001);
    expect([actual, expected]).toEqual(before);
    const aligned = diagnosePreviewSamples(expected, expected, 256);
    expect(aligned.maxAbsError).toBe(0);
    expect(aligned.diagnosticBestLagSamples).toBe(0);
  });
});
