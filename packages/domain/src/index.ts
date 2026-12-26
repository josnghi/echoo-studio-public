export const CONTRACT_VERSION = 1 as const;

export type JobState =
  | 'queued'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'cancelled'
  | 'interrupted'
  | 'uncertain'
  | 'reconciling'
  | 'manual_review'
  | 'awaiting_approval'
  | 'waiting_for_user';

export type CostEstimate = {
  kind: 'free' | 'provider_credit' | 'currency' | 'unknown';
  amount?: number;
  unit?: string;
  confidence: 'exact' | 'estimated' | 'unknown';
  maximum?: { amount: number; unit: string };
  estimatedAt: string;
  source: string;
};

export type SafeError = {
  code: string;
  category:
    | 'validation'
    | 'timeout'
    | 'cancelled'
    | 'worker'
    | 'lease'
    | 'uncertain_side_effect'
    | 'not_found'
    | 'conflict'
    | 'internal';
  message: string;
  /** Descriptive metadata only; never an instruction or permission to retry. */
  retryable: boolean;
};

export type Project = {
  contractVersion: 1;
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
};
export type WorkflowDefinition = {
  contractVersion: 1;
  id: string;
  projectId: string;
  inputHash: string;
  immutableSnapshot: unknown;
  createdAt: string;
};
export type Job = {
  contractVersion: 1;
  id: string;
  projectId: string;
  workflowId: string;
  state: JobState;
  version: number;
  inputHash: string;
  immutableInputSnapshot: unknown;
  estimate: CostEstimate;
};
export type Run = {
  contractVersion: 1;
  id: string;
  jobId: string;
  attemptNumber: number;
  retryOfRunId: string | null;
  state: JobState;
};
export type NodeRun = {
  contractVersion: 1;
  id: string;
  runId: string;
  nodeId: string;
  state: JobState;
};
export type ActionAttempt = {
  contractVersion: 1;
  id: string;
  nodeRunId: string;
  attemptNumber: number;
  idempotencyKey: string;
  state: JobState;
  sideEffectState: 'not_started' | 'started' | 'completed' | 'uncertain';
};
export type JobEvent = {
  contractVersion: 1;
  jobId: string;
  sequence: number;
  eventType: string;
  state: JobState | null;
  correlationId: string;
  createdAt: string;
};
export type WorkerLease = {
  contractVersion: 1;
  jobId: string;
  owner: string;
  epoch: number;
  acquiredAt: string;
  heartbeatAt: string;
  expiresAt: string;
};
export type Checkpoint = {
  contractVersion: 1;
  id: string;
  jobId: string;
  runId: string;
  nodeRunId: string;
  actionAttemptId: string;
  leaseEpoch: number | null;
  phase: string;
  data: Record<string, unknown>;
  createdAt: string;
};
export type RetryLineage = {
  contractVersion: 1;
  jobId: string;
  runId: string;
  retryOfRunId: string | null;
  attemptNumber: number;
  idempotencyKey: string;
};
export type Asset = {
  contractVersion: 1;
  id: string;
  sha256: string;
  mimeType: string;
  sizeBytes: number;
  origin: string;
  createdAt: string;
};
export type ArtifactLink = {
  contractVersion: 1;
  id: string;
  assetId: string;
  jobId: string;
  runId: string;
  nodeRunId: string;
  actionAttemptId: string;
  relation: 'input' | 'output' | 'derived_from';
};
export type ConsequentialActionPreparation = {
  contractVersion: 1;
  preparationId: string;
  state: 'awaiting_approval';
  immutableRequestHash: string;
  estimate: CostEstimate;
  approvalCreated: false;
  submissionPerformed: false;
};

const transitions: Readonly<Record<JobState, readonly JobState[]>> = {
  queued: ['running', 'cancelled', 'awaiting_approval', 'waiting_for_user'],
  running: ['succeeded', 'failed', 'cancelled', 'interrupted', 'uncertain', 'waiting_for_user'],
  succeeded: [],
  failed: [],
  cancelled: [],
  interrupted: ['queued', 'failed', 'uncertain', 'manual_review'],
  uncertain: ['reconciling', 'manual_review'],
  reconciling: ['succeeded', 'failed', 'manual_review'],
  manual_review: [],
  awaiting_approval: ['queued', 'cancelled'],
  waiting_for_user: ['queued', 'cancelled', 'manual_review'],
};

export class DomainError extends Error {
  public constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'DomainError';
  }
}

export function assertJobTransition(from: JobState, to: JobState): void {
  if (!transitions[from].includes(to)) {
    throw new DomainError('INVALID_JOB_TRANSITION', `Invalid job transition: ${from} -> ${to}`);
  }
}

export function isTerminalState(state: JobState): boolean {
  return transitions[state].length === 0;
}

export const freeEstimate = (timestamp: string): CostEstimate => ({
  kind: 'free',
  amount: 0,
  unit: 'fake_operation',
  confidence: 'exact',
  maximum: { amount: 0, unit: 'fake_operation' },
  estimatedAt: timestamp,
  source: 'echoo.fake.v1',
});

/**
 * What one live provider generation is estimated to cost, in provider credits.
 *
 * A separate factory from {@link freeEstimate} rather than a parameter on it, because the two say
 * genuinely different things and the difference is the one a person is being asked to approve.
 * `kind` is `provider_credit` and `confidence` is `estimated`: Echoo computes this from its own
 * capability registry, not from anything the provider told it, and claiming `exact` would be an
 * overclaim about a number nobody has confirmed.
 *
 * `maximum` equals `amount` because the slice admits exactly one generation. When a later milestone
 * admits more than one, the ceiling stops being the estimate and this is where that shows.
 */
export const providerCreditEstimate = (credits: number, timestamp: string): CostEstimate => ({
  kind: 'provider_credit',
  amount: credits,
  unit: 'provider_credit',
  confidence: 'estimated',
  maximum: { amount: credits, unit: 'provider_credit' },
  estimatedAt: timestamp,
  source: 'echoo.preflight.v1',
});
