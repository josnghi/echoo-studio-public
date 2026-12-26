import type { JobView } from '../../../../packages/contracts/src/index';
import type { ProviderExecutionView } from '../../../../packages/contracts/src/live-execution';
import type { ProductionJob } from '../../../../packages/contracts/src/production-run';

const reapprovalCodes = new Set([
  'PRODUCTION_APPROVAL_UNAVAILABLE',
  'PREPARATION_ALREADY_BOUND',
  'PREPARATION_BINDING_INVALID',
  'PREPARATION_CANCELLED',
  'PREPARATION_EXPIRED',
  'PREPARATION_INPUT_CHANGED',
  'PREPARATION_QUOTE_CHANGED',
  'PREPARATION_REFERENCE_MISMATCH',
  'PREPARATION_REPLAY_MISMATCH',
  'PREPARATION_RUNTIME_CHANGED',
]);

/** Project the existing worker's durable facts without retrying or directly invoking Create. */
export function productionGenerationStatus(
  job: Pick<JobView, 'state' | 'error'>,
  execution: ProviderExecutionView | null,
  createStarted: boolean,
  hasStoredVideo: boolean,
): ProductionJob['state'] | null {
  if (job.state === 'awaiting_approval' || job.state === 'queued') return null;
  if (job.state === 'succeeded') return hasStoredVideo ? 'acquired' : 'uncertain';
  if (
    execution?.state === 'uncertain' ||
    ['uncertain', 'reconciling', 'manual_review'].includes(job.state)
  ) {
    return 'uncertain';
  }
  if (job.state === 'waiting_for_user' || job.state === 'failed' || job.state === 'cancelled') {
    if (
      !createStarted &&
      (job.state === 'cancelled' || (job.error && reapprovalCodes.has(job.error.code)))
    ) {
      return 'needs_reapproval';
    }
    return execution?.state === 'rejected' ? 'provider_refused' : 'uncertain';
  }
  if (execution?.state === 'submitted' || execution?.state === 'completed') return 'generating';
  return createStarted ? 'submitting' : 'preparing';
}
