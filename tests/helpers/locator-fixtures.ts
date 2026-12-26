import { buildStructuralFingerprint } from '../../packages/contracts/src/index';
import type { SqliteStore } from '../../packages/persistence/src/index';

export const FIXTURE_PROVIDER = 'echoo.fixture';
export const FIXTURE_SURFACE = 'compose';
export const FIXTURE_SUBMIT_TARGET = 'compose.submit';

/** The structural fingerprint the registry holds for the fixture's submit control. */
export const submitStructuralFingerprint = buildStructuralFingerprint({
  provider: FIXTURE_PROVIDER,
  surface: FIXTURE_SURFACE,
  role: 'button',
  stableAttributes: { type: 'submit' },
  nearbyLabels: ['Prompt'],
  ancestorSignature: ['html', 'body', 'form'],
  interactionType: 'click',
});

/**
 * Records and promotes version 1 of the fixture's submit locator.
 *
 * Every test that drives the browser needs this, because since M03E the worker refuses to act
 * without a trusted locator. It goes through regression evidence and `promoteLocator` rather than
 * writing `is_last_known_good` directly — not out of thoroughness, but because no such path exists
 * (D-079), and a helper that could shortcut it would be evidence the shortcut existed.
 */
export function promoteFixtureSubmitLocator(store: SqliteStore, version = 1): void {
  for (const [rung, value] of [
    ['exact', '[data-echoo-action="submit"]'],
    ['semantic', JSON.stringify({ role: 'button', name: 'Submit' })],
    ['fingerprint', submitStructuralFingerprint],
  ] as const) {
    store.recordLocatorCandidate({
      provider: FIXTURE_PROVIDER,
      surface: FIXTURE_SURFACE,
      targetKey: FIXTURE_SUBMIT_TARGET,
      rung,
      value,
      fingerprint: submitStructuralFingerprint,
      version,
    });
  }
  store.recordLocatorRegression({
    provider: FIXTURE_PROVIDER,
    surface: FIXTURE_SURFACE,
    targetKey: FIXTURE_SUBMIT_TARGET,
    candidateVersion: version,
    fixtureKey: 'original',
    controlKind: 'positive',
    intendedElementKey: FIXTURE_SUBMIT_TARGET,
    selectedElementKey: FIXTURE_SUBMIT_TARGET,
  });
  store.recordLocatorRegression({
    provider: FIXTURE_PROVIDER,
    surface: FIXTURE_SURFACE,
    targetKey: FIXTURE_SUBMIT_TARGET,
    candidateVersion: version,
    fixtureKey: 'ambiguous',
    controlKind: 'negative',
    intendedElementKey: FIXTURE_SUBMIT_TARGET,
    selectedElementKey: null,
  });
  store.promoteLocator({
    provider: FIXTURE_PROVIDER,
    surface: FIXTURE_SURFACE,
    targetKey: FIXTURE_SUBMIT_TARGET,
    version,
    correlationId: 'corr_promote_fixture',
  });
}
