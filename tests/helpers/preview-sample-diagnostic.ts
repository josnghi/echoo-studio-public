/** Diagnostic lag only. Never shifts, rescales or replaces either unaligned gate signal. */
export function diagnosePreviewSamples(
  actual: ArrayLike<number>,
  expected: ArrayLike<number>,
  radius = 2048,
) {
  const count = Math.min(actual.length, expected.length);
  let maxAbsError = 0,
    unequal = 0,
    firstMismatch = -1,
    aEnergy = 0,
    eEnergy = 0;
  for (let i = 0; i < count; i++) {
    const a = actual[i]!,
      e = expected[i]!,
      error = Math.abs(a - e);
    maxAbsError = Math.max(maxAbsError, error);
    aEnergy += a * a;
    eEnergy += e * e;
    if (error > 0) {
      unequal++;
      if (firstMismatch < 0) firstMismatch = i;
    }
  }
  let bestLag = 0,
    bestMeanSquaredError = Infinity;
  // Fixed common interior prevents a small overlap from winning. Lag sign: actual[i] vs ref[i+lag].
  const left = Math.min(radius, Math.floor(count / 4)),
    right = count - left;
  const bound = Math.min(radius, left);
  for (let lag = -bound; lag <= bound; lag++) {
    let error = 0;
    for (let i = left; i < right; i++) {
      const difference = actual[i]! - expected[i + lag]!;
      error += difference * difference;
    }
    const mean = error / Math.max(1, right - left);
    if (
      mean < bestMeanSquaredError ||
      (mean === bestMeanSquaredError && Math.abs(lag) < Math.abs(bestLag))
    ) {
      bestMeanSquaredError = mean;
      bestLag = lag;
    }
  }
  return {
    count,
    maxAbsError,
    unequal,
    firstMismatch,
    actualRms: Math.sqrt(aEnergy / count),
    expectedRms: Math.sqrt(eEnergy / count),
    diagnosticBestLagSamples: bestLag,
    diagnosticBestLagMs: bestLag / 48,
    diagnosticResidualRms: Math.sqrt(bestMeanSquaredError),
    acceptanceUses: 'original unshifted samples only',
  };
}
