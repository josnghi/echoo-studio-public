import {
  LIVE_BOOTSTRAP_FIXTURE_KEY,
  LIVE_PROVIDER,
  LIVE_SURFACE,
  LIVE_TARGET_SUBMIT,
} from '../../../packages/contracts/src/index';
import type { SqliteStore } from '../../../packages/persistence/src/index';
import {
  googleFlowIconSubmitCandidate,
  googleFlowStartSubmitCandidate,
  googleFlowSubmitCandidate,
} from './google-flow-surface';

/**
 * Seeds the Google Flow locator **candidate**, and stops there (M04A, D-079, D-090).
 *
 * ## Why this is not called on start-up
 *
 * It is deliberately not wired into `createRuntime`. Shipping code does not quietly write locator
 * rows into a user's database; an operator runs the readiness pass and this is one step of it. That
 * also means a candidate exists because somebody went looking at the real surface, which is the
 * only circumstance in which the regression evidence needed to promote it can exist at all.
 *
 * ## What it deliberately cannot do
 *
 * It cannot promote. `recordLocatorCandidate` writes `is_last_known_good = 0` and there is no code
 * path anywhere that sets that column except `promoteLocator`, which demands a positive and a
 * negative regression run bound to the version being promoted — and derives their verdicts from
 * what was *observed*, never from what a caller claims (D-079). A partial unique index makes two
 * trusted rows impossible even if that code were wrong.
 *
 * So the state this leaves behind is: a described surface, nothing trusted, and a live worker that
 * refuses to click. Reaching a promoted locator requires the readiness pass to run the ladder
 * against the real page and record what it selected and what it refused. That is the bridge from a
 * hypothesis to production discipline, and M04A does not shortcut it just because Google Flow is
 * the first provider.
 */
export function seedGoogleFlowLocatorCandidate(store: SqliteStore, version: number): void {
  const rungs =
    version >= 21
      ? googleFlowStartSubmitCandidate(version)
      : version >= 20
        ? googleFlowIconSubmitCandidate(version)
        : googleFlowSubmitCandidate(version);
  for (const rung of rungs) {
    store.recordLocatorCandidate({
      provider: LIVE_PROVIDER,
      surface: LIVE_SURFACE,
      targetKey: LIVE_TARGET_SUBMIT,
      rung: rung.rung,
      value: rung.value,
      fingerprint: rung.fingerprint,
      version,
    });
  }
}

/** Seeds M04M's new descendant-icon identity without altering any v19 registry row. */
export function seedGoogleFlowIconLocatorCandidate(store: SqliteStore, version: number): void {
  for (const rung of googleFlowIconSubmitCandidate(version)) {
    store.recordLocatorCandidate({
      provider: LIVE_PROVIDER,
      surface: LIVE_SURFACE,
      targetKey: LIVE_TARGET_SUBMIT,
      rung: rung.rung,
      value: rung.value,
      fingerprint: rung.fingerprint,
      version,
    });
  }
}

/**
 * The next candidate version for the live submit control.
 *
 * Versions are per target and monotonic (migration `011`), so a readiness pass run twice produces
 * two candidates rather than colliding with itself — and the second one is judged on its own
 * evidence, exactly as a locator revision after a provider redesign would be.
 */
export function nextGoogleFlowCandidateVersion(store: SqliteStore): number {
  return store.nextLocatorVersion(LIVE_PROVIDER, LIVE_SURFACE, LIVE_TARGET_SUBMIT);
}

/**
 * The fixture key every bootstrap candidate is recorded against, re-exported so a readiness pass
 * and a test name the same value. A row carrying it states plainly that it was authored rather than
 * observed.
 */
export { LIVE_BOOTSTRAP_FIXTURE_KEY };
