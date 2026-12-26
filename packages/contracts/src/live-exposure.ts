/**
 * Why one job's exposure facts cannot be classified, as a fixed code (CONCURRENCY-01A §2.1).
 *
 * The identity codes name the `identityValid` clause that failed; the contradiction codes name the
 * classifier branch. The last two are raised by the aggregate read, not by the classifier.
 */
export const liveExposureInvalidReasons = [
  'intent_missing',
  'authorization_missing',
  'multiple_provider_executions',
  'multiple_request_ledgers',
  'permit_authorization_mismatch',
  'ledger_identity_mismatch',
  'execution_identity_mismatch',
  'candidate_execution_mismatch',
  'exposure_identity_mismatch',
  'ledger_state_unknown',
  'execution_state_unknown',
  'identity_invalid',
  'reconciliation_invalid',
  'no_effect_contradicted',
  'failed_ledger_with_output',
  'succeeded_ledger_rejected_execution',
  'rejected_execution_with_completed_candidate',
  'exposure_amount_invalid',
  'exposure_facts_unreadable',
] as const;
export type LiveExposureInvalidReason = (typeof liveExposureInvalidReasons)[number];

/** Durable observations only. Neither a worker verdict nor a receipt authorizes release. */
export type LiveExposureFacts = {
  identityValid: boolean;
  /** The first `identityValid` clause that failed; absent or null when identity is valid. */
  identityFailure?: LiveExposureInvalidReason | null;
  ledger: 'absent' | 'in_flight' | 'uncertain' | 'succeeded' | 'failed';
  execution: 'absent' | 'prepared' | 'submitted' | 'uncertain' | 'completed' | 'rejected';
  phases: readonly string[];
  allAttemptsNotStarted: boolean;
  neverClaimed: boolean;
  jobState: string;
  lastEndEvent: string | null;
  expectedCount: number;
  candidates: readonly {
    ordinal: number;
    disposition: string;
    pageSessionOrdinal: number;
    resultOwned: boolean;
  }[];
  resultCount: number;
  assetCount: number;
  reconciliation: 'none' | 'effect_occurred' | 'effect_did_not_occur' | 'invalid';
};

export type LiveExposureDecision =
  | {
      kind: 'release';
      reason:
        | 'pre_submit_refused'
        | 'pre_submit_cancelled'
        | 'terminal_success'
        | 'terminal_failure'
        | 'reconciled_no_effect';
    }
  | { kind: 'hold' }
  | { kind: 'invalid'; reason: LiveExposureInvalidReason };

/** Another job whose facts are inconsistent: counted as held, never a reason to refuse this one. */
export type LiveExposureNeedsReview = { jobId: string; reason: LiveExposureInvalidReason };

/**
 * The aggregate in-flight ceiling is advisory (D-191). Exceeding it admits the job and says so.
 */
export type LiveExposureCeilingWarning = {
  held: number;
  requested: number;
  ceiling: number;
  contributingJobIds: string[];
  needsReviewJobIds: string[];
};

export type LiveExposurePolicy = {
  classify(facts: LiveExposureFacts): LiveExposureDecision;
  reserve(
    ceiling: number,
    holds: readonly { jobId: string; amount: number }[],
    jobId: string,
    requested: number,
    existing: boolean,
    needsReviewJobIds?: readonly string[],
  ): LiveExposureCeilingWarning | null;
  reprice(held: number, quote: number): void;
};

export type LiveCreditExposureView = {
  jobId: string;
  idempotencyKey: string;
  approvedAmount: number;
  acceptedQuote: number | null;
  heldAmount: number;
  disposition: 'held' | 'unresolved' | 'released';
  revision: number;
};
