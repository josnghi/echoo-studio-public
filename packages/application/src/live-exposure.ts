import { PersistenceConflictError } from '../../contracts/src/index';
import type {
  LiveExposureCeilingWarning,
  LiveExposureDecision,
  LiveExposureFacts,
  LiveExposurePolicy,
} from '../../contracts/src/live-exposure';

/** One canonical P/S/F/N model, shared by active release and historical fallback. */
export function classifyLiveExposure(f: LiveExposureFacts): LiveExposureDecision {
  if (!f.identityValid) return { kind: 'invalid', reason: f.identityFailure ?? 'identity_invalid' };
  if (f.reconciliation === 'invalid') return { kind: 'invalid', reason: 'reconciliation_invalid' };
  const started = f.phases.some((p) =>
    ['external_side_effect_started', 'provider_processing', 'provider_completed'].includes(p),
  );
  const completed = f.candidates.filter((c) => c.disposition === 'completed');
  if (f.reconciliation === 'effect_did_not_occur') {
    if (
      f.ledger !== 'failed' ||
      f.execution === 'completed' ||
      completed.length ||
      f.resultCount ||
      f.assetCount
    )
      return { kind: 'invalid', reason: 'no_effect_contradicted' };
    return { kind: 'release', reason: 'reconciled_no_effect' };
  }
  const coverage =
    f.candidates.length === f.expectedCount &&
    f.expectedCount >= 1 &&
    new Set(f.candidates.map((c) => c.ordinal)).size === f.expectedCount &&
    f.candidates.every(
      (c) =>
        c.ordinal >= 1 &&
        c.ordinal <= f.expectedCount &&
        Number.isInteger(c.ordinal) &&
        c.pageSessionOrdinal === 0 &&
        ['completed', 'provider_failed', 'rejected_provider'].includes(c.disposition) &&
        (c.disposition !== 'completed' || c.resultOwned),
    );
  // The worker's own all-candidates-failed batch (CONCURRENCY-01A §2.3). The provider accepted the
  // request, so the ledger records the effect as `succeeded`; every candidate then failed at the
  // provider, so the execution is `rejected` and the job fails. That is a definite whole-request
  // terminal outcome, not a contradiction — but only with full candidate coverage after the submit
  // marker and with nothing produced. Any other succeeded-ledger/rejected-execution pair still is.
  const providerRejectedBatch =
    f.ledger === 'succeeded' &&
    f.execution === 'rejected' &&
    coverage &&
    f.phases.includes('external_side_effect_started') &&
    completed.length === 0 &&
    f.resultCount === 0 &&
    f.assetCount === 0;
  if (
    f.ledger === 'failed' &&
    (f.execution === 'completed' || completed.length > 0 || f.resultCount > 0 || f.assetCount > 0)
  )
    return { kind: 'invalid', reason: 'failed_ledger_with_output' };
  if (f.ledger === 'succeeded' && f.execution === 'rejected' && !providerRejectedBatch)
    return { kind: 'invalid', reason: 'succeeded_ledger_rejected_execution' };
  if (f.execution === 'rejected' && completed.length > 0)
    return { kind: 'invalid', reason: 'rejected_execution_with_completed_candidate' };
  if (coverage && f.phases.includes('external_side_effect_started')) {
    if (
      f.ledger === 'succeeded' &&
      f.execution === 'completed' &&
      f.phases.includes('provider_completed') &&
      completed.length > 0
    ) {
      return { kind: 'release', reason: 'terminal_success' };
    }
    if (
      (f.ledger === 'failed' || providerRejectedBatch) &&
      f.execution === 'rejected' &&
      completed.length === 0
    ) {
      return { kind: 'release', reason: 'terminal_failure' };
    }
  }
  const deliberateEnd =
    (f.jobState === 'failed' && f.lastEndEvent === 'job_failed') ||
    (f.jobState === 'waiting_for_user' && f.lastEndEvent === 'job_waiting_for_user') ||
    (f.jobState === 'cancelled' && f.lastEndEvent === 'job_cancelled');
  if (
    !started &&
    f.allAttemptsNotStarted &&
    f.resultCount === 0 &&
    f.assetCount === 0 &&
    f.candidates.length === 0 &&
    ['absent', 'prepared', 'rejected'].includes(f.execution) &&
    ['absent', 'in_flight', 'failed'].includes(f.ledger) &&
    f.reconciliation === 'none' &&
    deliberateEnd &&
    (f.neverClaimed || f.phases.includes('before_external'))
  ) {
    return {
      kind: 'release',
      reason: f.jobState === 'cancelled' ? 'pre_submit_cancelled' : 'pre_submit_refused',
    };
  }
  return { kind: 'hold' };
}

/** Called synchronously inside the authoritative persistence transaction, never by the worker. */
export class LiveExecutionAccountingService implements LiveExposurePolicy {
  public classify = classifyLiveExposure;

  /**
   * The aggregate ceiling is a warning threshold, never a refusal (D-191). Each job's own approved
   * budget and the downward-only reprice remain the money rules; this only says when the sum of
   * in-flight holds goes above what the person asked to be warned about.
   */
  public reserve(
    ceiling: number,
    holds: readonly { jobId: string; amount: number }[],
    jobId: string,
    requested: number,
    existing: boolean,
    needsReviewJobIds: readonly string[] = [],
  ): LiveExposureCeilingWarning | null {
    if (existing) return null;
    const held = holds.reduce((sum, h) => sum + h.amount, 0);
    if (held + requested <= ceiling) return null;
    return {
      held,
      requested,
      ceiling,
      contributingJobIds: holds
        .filter((h) => h.amount > 0 && h.jobId !== jobId)
        .map((h) => h.jobId),
      needsReviewJobIds: [...needsReviewJobIds],
    };
  }

  public reprice(held: number, quote: number): void {
    if (!Number.isSafeInteger(quote) || quote < 0 || quote > held) {
      throw new PersistenceConflictError(
        'LIVE_QUOTE_EXCEEDS_HELD_EXPOSURE',
        'The provider quote exceeds this job’s current held exposure; no increase is permitted',
      );
    }
  }
}
