import { describe, expect, it } from 'vitest';
import {
  evaluateLiveAuthorizationRelease,
  liveAuthorizationReleaseRefusalCodes,
  LIVE_RELEASE_MANAGED_ASSET_PRESENT,
  LIVE_RELEASE_OUTCOME_UNCERTAIN,
  LIVE_RELEASE_PROVIDER_EXECUTION_PRESENT,
  LIVE_RELEASE_PROVIDER_RESULT_PRESENT,
  LIVE_RELEASE_STARTS_NOTHING,
  LIVE_RELEASE_SUBMIT_LIFECYCLE_PRESENT,
  type LiveAuthorizationReleaseEvidence,
} from '../../packages/contracts/src/index';

/**
 * The release rule, exercised one fact at a time.
 *
 * The durable path is proved in `tests/integration/live-slice.test.ts`, where the evidence is
 * gathered from real rows. That test can only build the combinations real rows allow — a completed
 * job has a result *and* an asset, and there is no product path that produces one without the
 * other. This file is where each fact gets its own isolated negative control, with the all-zero
 * positive control beside it, so a refusal proves the rule rather than proving that some other fact
 * happened to be present too.
 */
describe('the live authorization release rule', () => {
  /** The exact durable shape of `job_280d838ac25c497fb1c204faa8637440`: nothing left the browser. */
  const provenClean: LiveAuthorizationReleaseEvidence = {
    jobId: 'job_280d838ac25c497fb1c204faa8637440',
    providerExecutionCount: 0,
    providerResultCount: 0,
    managedAssetCount: 0,
    persistedQuoteCount: 0,
    submitLifecycleCount: 0,
    uncertainSignalCount: 0,
  };

  it('releases only when every durable fact says the provider was never reached', () => {
    expect(evaluateLiveAuthorizationRelease(provenClean)).toEqual({ releasable: true });
  });

  it.each([
    [
      'a provider execution',
      { providerExecutionCount: 1 },
      LIVE_RELEASE_PROVIDER_EXECUTION_PRESENT,
    ],
    // `provider_executions.quoted_credits` is `NOT NULL`, so a persisted quote is the same durable
    // row as a provider execution. Varying it alone still refuses, under the same code, and the
    // report says plainly that these are one fact rather than two independent checks.
    [
      'a persisted provider quote',
      { persistedQuoteCount: 1 },
      LIVE_RELEASE_PROVIDER_EXECUTION_PRESENT,
    ],
    ['a provider result', { providerResultCount: 1 }, LIVE_RELEASE_PROVIDER_RESULT_PRESENT],
    ['a managed asset', { managedAssetCount: 1 }, LIVE_RELEASE_MANAGED_ASSET_PRESENT],
    [
      'a persisted submit lifecycle',
      { submitLifecycleCount: 1 },
      LIVE_RELEASE_SUBMIT_LIFECYCLE_PRESENT,
    ],
    ['an uncertain outcome', { uncertainSignalCount: 1 }, LIVE_RELEASE_OUTCOME_UNCERTAIN],
  ] as const)('refuses on %s, and on that alone', (_label, overrides, expectedCode) => {
    expect(evaluateLiveAuthorizationRelease({ ...provenClean, ...overrides })).toEqual({
      releasable: false,
      code: expectedCode,
    });
    // The positive control beside every negative one: the same call with the fact removed succeeds,
    // so the refusal proves the rule fired rather than proving the function refuses everything.
    expect(evaluateLiveAuthorizationRelease(provenClean)).toEqual({ releasable: true });
  });

  /**
   * `uncertain` is not a count of something that happened; it is the record saying nobody observed
   * the outcome. It therefore outranks every other fact, including the ones that look reassuring.
   */
  it('never releases an uncertain job even when every other count is zero', () => {
    expect(evaluateLiveAuthorizationRelease({ ...provenClean, uncertainSignalCount: 1 })).toEqual({
      releasable: false,
      code: LIVE_RELEASE_OUTCOME_UNCERTAIN,
    });
  });

  it('keeps the refusal set closed', () => {
    expect([...liveAuthorizationReleaseRefusalCodes].sort()).toEqual(
      [
        'LIVE_RELEASE_ALREADY_RELEASED',
        'LIVE_RELEASE_EVIDENCE_UNREADABLE',
        'LIVE_RELEASE_MANAGED_ASSET_PRESENT',
        'LIVE_RELEASE_NOT_RELEASABLE_JOB',
        'LIVE_RELEASE_OUTCOME_UNCERTAIN',
        'LIVE_RELEASE_PROVIDER_EXECUTION_PRESENT',
        'LIVE_RELEASE_PROVIDER_RESULT_PRESENT',
        'LIVE_RELEASE_SUBMIT_LIFECYCLE_PRESENT',
      ].sort(),
    );
  });

  /**
   * The named mutation check, at the level where the rule is written.
   *
   * `evaluateLiveAuthorizationRelease` returns a verdict and nothing else: no job, no settings, no
   * provider, no callback. There is no value it could return through which a caller could start
   * work, which is the structural half of "release starts nothing". The behavioural half — that no
   * provider submission follows a release — is asserted in the integration suite by counting
   * submissions after a release.
   */
  it('is a decision and not an action', () => {
    const verdict = evaluateLiveAuthorizationRelease(provenClean);
    expect(Object.keys(verdict)).toEqual(['releasable']);
    expect(LIVE_RELEASE_STARTS_NOTHING).toBe(true);
  });
});
