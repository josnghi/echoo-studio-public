import { describe, expect, it } from 'vitest';
import {
  classifyLiveExposure,
  LiveExecutionAccountingService,
} from '../../packages/application/src/live-exposure';
import type { LiveExposureFacts } from '../../packages/contracts/src/live-exposure';

const before: LiveExposureFacts = {
  identityValid: true,
  ledger: 'in_flight',
  execution: 'prepared',
  phases: ['before_external'],
  allAttemptsNotStarted: true,
  neverClaimed: false,
  jobState: 'running',
  lastEndEvent: null,
  expectedCount: 1,
  candidates: [],
  resultCount: 0,
  assetCount: 0,
  reconciliation: 'none',
};
const success: LiveExposureFacts = {
  ...before,
  ledger: 'succeeded',
  execution: 'completed',
  phases: ['before_external', 'external_side_effect_started', 'provider_completed'],
  candidates: [{ ordinal: 1, disposition: 'completed', pageSessionOrdinal: 0, resultOwned: true }],
  resultCount: 1,
  assetCount: 1,
};
const failure: LiveExposureFacts = {
  ...success,
  ledger: 'failed',
  execution: 'rejected',
  resultCount: 0,
  assetCount: 0,
  phases: ['before_external', 'external_side_effect_started'],
  candidates: [
    { ordinal: 1, disposition: 'provider_failed', pageSessionOrdinal: 0, resultOwned: false },
  ],
};
const cases: Array<[string, LiveExposureFacts, string]> = [
  ['P refusal', { ...before, jobState: 'failed', lastEndEvent: 'job_failed' }, 'release'],
  [
    'P waiting',
    { ...before, jobState: 'waiting_for_user', lastEndEvent: 'job_waiting_for_user' },
    'release',
  ],
  [
    'P cancellation',
    { ...before, jobState: 'cancelled', lastEndEvent: 'job_cancelled' },
    'release',
  ],
  [
    'P no claim',
    {
      ...before,
      phases: [],
      neverClaimed: true,
      jobState: 'cancelled',
      lastEndEvent: 'job_cancelled',
    },
    'release',
  ],
  ['S without receipt', success, 'release'],
  [
    'S terminal partial batch',
    {
      ...success,
      expectedCount: 2,
      candidates: [...success.candidates, { ...failure.candidates[0]!, ordinal: 2 }],
    },
    'release',
  ],
  ['F all failed', failure, 'release'],
  [
    'F rejected provider',
    { ...failure, candidates: [{ ...failure.candidates[0]!, disposition: 'rejected_provider' }] },
    'release',
  ],
  [
    'N authorized no effect',
    {
      ...before,
      ledger: 'failed',
      execution: 'uncertain',
      phases: ['external_side_effect_started'],
      reconciliation: 'effect_did_not_occur',
    },
    'release',
  ],
  ['quote accepted', before, 'hold'],
  [
    'processing',
    {
      ...before,
      execution: 'submitted',
      phases: ['external_side_effect_started', 'provider_processing'],
    },
    'hold',
  ],
  [
    'uncertain',
    { ...before, ledger: 'uncertain', execution: 'uncertain', jobState: 'uncertain' },
    'hold',
  ],
  ['reconciling', { ...before, ledger: 'uncertain', jobState: 'reconciling' }, 'hold'],
  ['unleased manual review', { ...before, ledger: 'uncertain', jobState: 'manual_review' }, 'hold'],
  [
    'cancel after submit',
    {
      ...before,
      jobState: 'cancelled',
      lastEndEvent: 'job_cancelled',
      phases: ['external_side_effect_started'],
    },
    'hold',
  ],
  [
    'failed after marker',
    {
      ...before,
      jobState: 'failed',
      lastEndEvent: 'job_failed',
      phases: ['external_side_effect_started', 'progress'],
    },
    'hold',
  ],
  [
    'pre-submit crash',
    { ...before, jobState: 'queued', lastEndEvent: 'recovery_attempt_created' },
    'hold',
  ],
  [
    'expiry exhausted',
    { ...before, jobState: 'failed', lastEndEvent: 'deadline_attempts_exhausted' },
    'hold',
  ],
  [
    'missing checkpoint history',
    { ...before, phases: [], jobState: 'failed', lastEndEvent: 'job_failed' },
    'hold',
  ],
  [
    'effect occurred alone',
    { ...before, ledger: 'succeeded', execution: 'uncertain', reconciliation: 'effect_occurred' },
    'hold',
  ],
  ['missing final candidate', { ...success, expectedCount: 2 }, 'hold'],
  [
    'uncertain slot',
    { ...success, candidates: [{ ...success.candidates[0]!, disposition: 'uncertain' }] },
    'hold',
  ],
  [
    'duplicate slot',
    { ...success, expectedCount: 2, candidates: [...success.candidates, ...success.candidates] },
    'hold',
  ],
  [
    'wrong ordinal',
    { ...success, candidates: [{ ...success.candidates[0]!, ordinal: 2 }] },
    'hold',
  ],
  [
    'reload era',
    { ...success, candidates: [{ ...success.candidates[0]!, pageSessionOrdinal: 1 }] },
    'hold',
  ],
  ['pre-candidate era', { ...success, candidates: [] }, 'hold'],
  ['pre-phase era', { ...success, phases: ['before_external'] }, 'hold'],
  [
    'missing owned result',
    { ...success, candidates: [{ ...success.candidates[0]!, resultOwned: false }] },
    'hold',
  ],
  ['provider completed phase alone', { ...before, phases: ['provider_completed'] }, 'hold'],
  ['bounded intermediate write', { ...success, ledger: 'in_flight' }, 'hold'],
  ['wrong ownership', { ...success, identityValid: false }, 'invalid'],
  ['invalid proof', { ...before, reconciliation: 'invalid' }, 'invalid'],
  [
    'N contradicts result',
    { ...success, ledger: 'failed', reconciliation: 'effect_did_not_occur' },
    'invalid',
  ],
  ['failed ledger completed execution', { ...success, ledger: 'failed' }, 'invalid'],
  [
    'succeeded ledger rejected execution without coverage',
    { ...failure, ledger: 'succeeded', candidates: [] },
    'invalid',
  ],
  [
    'succeeded ledger rejected execution with a result',
    { ...failure, ledger: 'succeeded', resultCount: 1 },
    'invalid',
  ],
  [
    'succeeded ledger rejected execution before the submit marker',
    { ...failure, ledger: 'succeeded', phases: ['before_external'] },
    'invalid',
  ],
  // CONCURRENCY-01A §2.3: the worker's own all-candidates-failed batch (8 jobs in the Product
  // Owner's history). The provider accepted the request, then failed every candidate.
  [
    'F provider-rejected batch',
    {
      ...failure,
      ledger: 'succeeded',
      jobState: 'failed',
      lastEndEvent: 'job_failed',
      allAttemptsNotStarted: true,
      expectedCount: 2,
      phases: [
        'prepared',
        'before_external',
        'progress',
        'external_side_effect_started',
        'provider_processing',
      ],
      candidates: [1, 2].map((ordinal) => ({
        ordinal,
        disposition: 'rejected_provider',
        pageSessionOrdinal: 0,
        resultOwned: false,
      })),
    },
    'release',
  ],
];

describe('definite_terminal_predicate_closed_matrix / exposure_release_matrix_rows_1_to_7', () => {
  it.each(cases)('%s', (_name, facts, expected) => {
    expect(classifyLiveExposure(facts).kind).toBe(expected);
  });
  it('same-job reuse is incremental zero even below the lowered ceiling', () => {
    const policy = new LiveExecutionAccountingService();
    const holds = [{ jobId: 'job_A', amount: 40 }];
    expect(policy.reserve(0, holds, 'job_A', 100, true)).toBeNull();
    // Advisory (D-191): over the ceiling is a warning naming who holds what, never a refusal.
    expect(policy.reserve(0, holds, 'job_B', 0, false, ['job_X'])).toEqual({
      held: 40,
      requested: 0,
      ceiling: 0,
      contributingJobIds: ['job_A'],
      needsReviewJobIds: ['job_X'],
    });
    expect(policy.reserve(40, holds, 'job_B', 0, false)).toBeNull();
    expect(policy.reserve(0, [], 'job_B', 1, false)).toMatchObject({ held: 0, requested: 1 });
  });

  it('names the failed identity clause or contradiction branch as a fixed code', () => {
    expect(
      classifyLiveExposure({ ...success, identityValid: false, identityFailure: 'intent_missing' }),
    ).toEqual({ kind: 'invalid', reason: 'intent_missing' });
    expect(classifyLiveExposure({ ...success, identityValid: false })).toEqual({
      kind: 'invalid',
      reason: 'identity_invalid',
    });
    expect(classifyLiveExposure({ ...before, reconciliation: 'invalid' })).toEqual({
      kind: 'invalid',
      reason: 'reconciliation_invalid',
    });
    expect(classifyLiveExposure({ ...success, ledger: 'failed' })).toEqual({
      kind: 'invalid',
      reason: 'failed_ledger_with_output',
    });
    expect(classifyLiveExposure({ ...failure, ledger: 'succeeded', candidates: [] })).toEqual({
      kind: 'invalid',
      reason: 'succeeded_ledger_rejected_execution',
    });
    expect(
      classifyLiveExposure({
        ...failure,
        candidates: [
          { ordinal: 1, disposition: 'completed', pageSessionOrdinal: 0, resultOwned: true },
        ],
      }),
    ).toEqual({ kind: 'invalid', reason: 'failed_ledger_with_output' });
    expect(
      classifyLiveExposure({
        ...success,
        ledger: 'uncertain',
        execution: 'rejected',
      }),
    ).toEqual({ kind: 'invalid', reason: 'rejected_execution_with_completed_candidate' });
    expect(
      classifyLiveExposure({
        ...success,
        ledger: 'failed',
        reconciliation: 'effect_did_not_occur',
      }),
    ).toEqual({ kind: 'invalid', reason: 'no_effect_contradicted' });
  });
});
