/**
 * A batch generation is **candidate generation**, and every candidate has its own disposition.
 *
 * Zod-free and dependency-free, for the reason the sibling live-execution module gives: importing
 * the contracts barrel would pull `discoverySchema` and its service-token field into the browser
 * bundle. Everything here is a pure function over integers and a closed vocabulary, so it is
 * exercised by the durable layer, the worker, the application layer and the UI without any of them
 * having to agree about anything else.
 *
 * ## Why this exists
 *
 * Echoo previously modelled a batch as one thing that either worked or did not. The Product Owner
 * has run Flow by hand for months, and that is not the shape of the surface: an x2 returning one
 * good output and one failure is ordinary, Flow refunds the failed one, and an x4 requested to
 * choose among candidates is a first-class use case. A model that can only say "the job failed"
 * throws away an output somebody can use, and a model that can only say "the job succeeded" is how
 * two paid runs came to report success while holding a file that belonged to neither.
 */

/** What the provider did with one candidate slot of one batch. */
export const CANDIDATE_COMPLETED = 'completed';
/** A definite negative stated by the provider: this output attempt did not produce media. */
export const CANDIDATE_PROVIDER_FAILED = 'provider_failed';
/** A content or safety refusal. It will refuse identically next time, so it is never retried. */
export const CANDIDATE_REJECTED_PROVIDER = 'rejected_provider';
/** Nobody observed what happened. Money may have been spent on an unknown outcome. */
export const CANDIDATE_UNCERTAIN = 'uncertain';

export const candidateDispositions = [
  CANDIDATE_COMPLETED,
  CANDIDATE_PROVIDER_FAILED,
  CANDIDATE_REJECTED_PROVIDER,
  CANDIDATE_UNCERTAIN,
] as const;
export type CandidateDisposition = (typeof candidateDispositions)[number];

export function isCandidateDisposition(value: string): value is CandidateDisposition {
  return (candidateDispositions as readonly string[]).includes(value);
}

export const BATCH_COMPLETED = 'completed';
export const BATCH_PARTIAL_SUCCESS = 'partial_success';
export const BATCH_FAILED = 'failed';
export const BATCH_UNCERTAIN = 'uncertain';

export const batchOutcomes = [
  BATCH_COMPLETED,
  BATCH_PARTIAL_SUCCESS,
  BATCH_FAILED,
  BATCH_UNCERTAIN,
] as const;
export type BatchOutcome = (typeof batchOutcomes)[number];

/**
 * The job-level outcome of one batch, from its candidates' dispositions.
 *
 * | candidates                              | job                |
 * | --------------------------------------- | ------------------ |
 * | all completed                           | `completed`        |
 * | some completed, some explicitly failed  | `partial_success`  |
 * | none completed, failures explicit       | `failed`           |
 * | anything unobserved or unaccounted for  | `uncertain`        |
 *
 * Two boundaries are inside this function rather than beside it, because they are the ones a later
 * caller would erode:
 *
 * - **Fewer usable outputs than requested is terminal, not a failure.** One usable output has real
 *   value and a failed sibling never fails the whole job.
 * - **A candidate nobody accounted for is `uncertain`, never "probably failed".** A slot with no
 *   disposition is exactly the case where money may have bought an outcome nobody saw, and the
 *   difference between that and an explicit provider failure is the difference between a job that
 *   may be retried and one that may not.
 */
export function aggregateBatchOutcome(input: {
  requestedCandidateCount: number;
  dispositions: readonly CandidateDisposition[];
}): BatchOutcome {
  const { requestedCandidateCount, dispositions } = input;
  if (!Number.isInteger(requestedCandidateCount) || requestedCandidateCount < 1) {
    return BATCH_UNCERTAIN;
  }
  // More outputs than the job asked for is somebody else's generation in the same grid, and fewer
  // dispositions than slots is a slot nobody read. Both are ambiguous, and ambiguous refuses.
  if (dispositions.length !== requestedCandidateCount) return BATCH_UNCERTAIN;
  if (dispositions.some((disposition) => disposition === CANDIDATE_UNCERTAIN)) {
    return BATCH_UNCERTAIN;
  }
  const completed = dispositions.filter(
    (disposition) => disposition === CANDIDATE_COMPLETED,
  ).length;
  if (completed === dispositions.length) return BATCH_COMPLETED;
  if (completed > 0) return BATCH_PARTIAL_SUCCESS;
  return BATCH_FAILED;
}

/** How many candidates of this batch a person can actually use. */
export function usableCandidateCount(dispositions: readonly CandidateDisposition[]): number {
  return dispositions.filter((disposition) => disposition === CANDIDATE_COMPLETED).length;
}

/** The durable record of one candidate slot of one provider execution. */
export type ProviderCandidateView = {
  contractVersion: 1;
  id: string;
  jobId: string;
  providerExecutionId: string;
  candidateOrdinal: number;
  disposition: CandidateDisposition;
  /** The `provider_results` row this candidate produced, or `null` when it produced none. */
  providerResultId: string | null;
  pageSessionOrdinal: number;
  observedAt: string;
  evidence: Record<string, unknown>;
  createdAt: string;
};

export const ACQUISITION_INVALIDATED = 'acquisition_invalidated';

export const ACQUIRED_MEDIA_INTENT_MISMATCH = 'ACQUIRED_MEDIA_INTENT_MISMATCH';
export const ACQUIRED_MEDIA_CONTENT_DUPLICATE = 'ACQUIRED_MEDIA_CONTENT_DUPLICATE';

export const acquisitionCorrectionReasons = [
  ACQUIRED_MEDIA_INTENT_MISMATCH,
  ACQUIRED_MEDIA_CONTENT_DUPLICATE,
] as const;
export type AcquisitionCorrectionReason = (typeof acquisitionCorrectionReasons)[number];

/**
 * An acquisition that is now known to be wrong, recorded by appending rather than by repair.
 *
 * The asset, the result, the job and the bytes stay exactly as they are — they are the evidence.
 * What changes is that the asset is no longer reachable as one of the job's usable outputs.
 */
export type AcquisitionCorrectionView = {
  contractVersion: 1;
  id: string;
  jobId: string;
  assetId: string;
  providerResultId: string | null;
  correction: typeof ACQUISITION_INVALIDATED;
  reason: AcquisitionCorrectionReason;
  evidence: Record<string, unknown>;
  recordedBy: string;
  recordedAt: string;
};
