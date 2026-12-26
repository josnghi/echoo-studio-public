import { createHash } from 'node:crypto';
import { FakeCancelled, FakeWorkerCrash } from '../../../packages/adapters/src/index';
import type { DeterministicFakeAdapter } from '../../../packages/adapters/src/index';
import type { ManagedAssetStore } from '../../../packages/asset-store/src/index';
import type { SafeError } from '../../../packages/domain/src/index';
import {
  ATTEMPT_FENCED,
  IDEMPOTENT_REQUEST_NOT_REPLAYABLE,
} from '../../../packages/contracts/src/index';
import { correlationId } from '../../../packages/observability/src/index';
import {
  PersistenceError,
  type LeaseClaim,
  type SqliteStore,
} from '../../../packages/persistence/src/index';
import { canonicalJson } from '../../../packages/workflow/src/index';

export type WorkerOptions = {
  owner?: string;
  leaseMilliseconds?: number;
  pollMilliseconds?: number;
};

function isStaleLease(error: unknown): boolean {
  return error instanceof PersistenceError && error.code === 'STALE_LEASE';
}

/**
 * The attempt this worker is reporting on was classified by the control plane while the worker was
 * still running it — a missed deadline, most likely. Its outcome is already durable, so there is
 * nothing left to report and nothing to retry: unlike a stale lease, this is not an ownership blip
 * that a later write could win.
 */
function isFenced(error: unknown): boolean {
  return error instanceof PersistenceError && error.code === ATTEMPT_FENCED;
}

export class FakeWorker {
  private readonly owner: string;
  private readonly leaseMilliseconds: number;

  public constructor(
    private readonly store: SqliteStore,
    private readonly assets: ManagedAssetStore,
    private readonly adapter: DeterministicFakeAdapter,
    options: WorkerOptions = {},
  ) {
    this.owner = options.owner ?? 'fake-worker-1';
    this.leaseMilliseconds = options.leaseMilliseconds ?? 250;
  }

  public async processOne(): Promise<boolean> {
    const operationCorrelationId = correlationId();
    this.store.recoverExpired(operationCorrelationId);
    // The control plane detects expiry, not the attempt itself. Running the sweep here rather than
    // inside the executing worker is what makes a hung attempt detectable at all: a timer owned by
    // the hung code never fires, and this poll keeps running regardless of what any attempt is
    // doing. Both sweeps are idempotent, so a poll that finds nothing costs one query.
    this.store.enforceDeadlines(operationCorrelationId);
    // The third control-plane sweep, on the same terms as the two above (KI-106). An approval that
    // outlives its own expiry date is a request the inbox still shows as answerable, and nothing
    // else in the system moves it: expiry is not a human decision, so no route exposes it.
    this.store.expireOverdueApprovals(operationCorrelationId);
    const claim = this.store.claimNext(this.owner, this.leaseMilliseconds, operationCorrelationId);
    if (!claim) return false;
    try {
      await this.executeClaim(claim, operationCorrelationId);
    } catch (error) {
      if (error instanceof FakeWorkerCrash) return true;
      if (isStaleLease(error) || isFenced(error)) return true;
      if (error instanceof FakeCancelled) {
        try {
          // The worker reports that it observed the flag and stopped. It does not decide what that
          // means: whether this is a clean cancellation or an ambiguous one depends on whether an
          // external effect had already started, which is a durable fact the store owns.
          this.store.classifyAndApplyCancellation(claim, operationCorrelationId);
        } catch (transitionError) {
          if (!isStaleLease(transitionError) && !isFenced(transitionError)) throw transitionError;
        }
        return true;
      }
      const safe: SafeError = {
        code: 'FAKE_WORKER_ERROR',
        category: 'worker',
        message: 'Deterministic fake worker failed',
        retryable: false,
      };
      try {
        this.store.transitionWithLease(claim, 'failed', operationCorrelationId, safe);
      } catch (transitionError) {
        if (!isStaleLease(transitionError) && !isFenced(transitionError)) throw transitionError;
      }
    }
    return true;
  }

  private async executeClaim(claim: LeaseClaim, operationCorrelationId: string): Promise<void> {
    // The ledger is consulted **before** the adapter, never after. This is the only place that
    // decides whether external work may happen, so a retry that reaches here after the work was
    // already done, or while it may still be in progress, stops here rather than doing it again.
    const request = this.store.beginExternalRequest(
      claim,
      // The job's compiled snapshot is immutable, so its input hash is the digest of exactly the
      // payload this request sends. It is passed separately from the key on purpose: key and digest
      // are two independent identities, and comparing them separately is what makes "same request,
      // different payload" detectable at all.
      claim.inputHash,
      operationCorrelationId,
    );

    if (request.decision === 'blocked') {
      // An external effect may be in progress or may already exist. Nothing here can prove
      // otherwise, so this goes to a person rather than to the adapter.
      this.store.transitionWithLease(claim, 'uncertain', operationCorrelationId, {
        code: IDEMPOTENT_REQUEST_NOT_REPLAYABLE,
        category: 'uncertain_side_effect',
        message: 'This request may already have produced an external effect',
        retryable: false,
      });
      this.store.transitionWithLease(claim, 'reconciling', operationCorrelationId);
      this.store.transitionWithLease(claim, 'manual_review', operationCorrelationId, {
        code: IDEMPOTENT_REQUEST_NOT_REPLAYABLE,
        category: 'uncertain_side_effect',
        message: 'A request that may already have run requires manual review',
        retryable: false,
      });
      return;
    }

    if (request.decision === 'replay') {
      // The external work is already done and recorded. Re-running the adapter here is exactly the
      // duplicate charge this whole mechanism exists to prevent, so the recorded outcome is
      // returned and the adapter is never touched.
      this.store.updateProgress(claim, 100, operationCorrelationId);
      this.store.transitionWithLease(claim, 'succeeded', operationCorrelationId);
      return;
    }

    const result = await this.adapter.execute(
      claim,
      (progress) => {
        this.store.heartbeat(claim.jobId, claim.owner, claim.epoch, this.leaseMilliseconds);
        this.store.updateProgress(claim, progress, operationCorrelationId);
        this.store.checkpointWithLease(claim, 'progress', { progress });
      },
      () => this.store.isCancellationRequested(claim.jobId),
    );
    if (this.store.isCancellationRequested(claim.jobId)) throw new FakeCancelled();
    if (result.kind === 'retryable_failure') {
      // The adapter states what it observed and the store decides what that means for the ledger
      // (KI-108). This worker never names a ledger state, so it cannot turn an unobserved failure
      // into a re-executable one by writing the wrong word.
      this.store.completeExternalRequest(claim, result.outcome, null, operationCorrelationId);
      this.store.scheduleRetry(claim, operationCorrelationId, {
        code: result.code,
        category: 'worker',
        message: 'Injected retryable failure before fake side effect',
        retryable: true,
      });
      return;
    }
    if (result.kind === 'non_retryable_failure') {
      this.store.completeExternalRequest(claim, result.outcome, null, operationCorrelationId);
      this.store.transitionWithLease(claim, 'failed', operationCorrelationId, {
        code: result.code,
        category: 'worker',
        message: 'Injected non-retryable fake failure',
        retryable: false,
      });
      return;
    }
    if (result.kind === 'timeout') {
      this.store.completeExternalRequest(claim, result.outcome, null, operationCorrelationId);
      this.store.transitionWithLease(claim, 'failed', operationCorrelationId, {
        code: result.code,
        category: 'timeout',
        message: 'Deterministic fake action timed out',
        retryable: false,
      });
      return;
    }
    if (result.kind === 'uncertain') {
      // Sealed permanently. This row is the only evidence the effect might exist, so no later
      // attempt may run this request and no sweep may remove it.
      this.store.completeExternalRequest(claim, result.outcome, null, operationCorrelationId);
      this.store.checkpointWithLease(claim, 'external_side_effect_started', {
        providerOperationId: null,
      });
      this.store.transitionWithLease(claim, 'uncertain', operationCorrelationId, {
        code: 'FAKE_UNCERTAIN',
        category: 'uncertain_side_effect',
        message: 'Fake side effect outcome is intentionally ambiguous',
        retryable: false,
      });
      this.store.transitionWithLease(claim, 'reconciling', operationCorrelationId);
      this.store.transitionWithLease(claim, 'manual_review', operationCorrelationId, {
        code: 'FAKE_RECONCILIATION_INCONCLUSIVE',
        category: 'uncertain_side_effect',
        message: 'Deterministic reconciliation requires manual review',
        retryable: false,
      });
      return;
    }
    const seen = new Set<string>();
    let lastAssetId: string | null = null;
    for (const callback of result.callbacks) {
      const callbackHash = createHash('sha256')
        .update(canonicalJson(callback), 'utf8')
        .digest('hex');
      if (seen.has(callbackHash)) {
        this.store.checkpointWithLease(claim, 'duplicate_callback_ignored', { callbackHash });
        continue;
      }
      seen.add(callbackHash);
      this.store.checkpointWithLease(claim, 'before_asset_write', { callbackHash });
      const stored = await this.assets.putSyntheticJson(callback, new Date().toISOString());
      lastAssetId = this.store.registerAsset(claim, stored, {
        adapter: 'echoo.fake.v1',
        inputHash: claim.inputHash,
      }).id;
      // A cancellation observed from here on cannot be honoured cleanly: an artifact already
      // exists for this attempt. Stopping is still correct — the remaining callbacks are not
      // written — but the store classifies the stop, and it will not call this `cancelled`.
      if (this.store.isCancellationRequested(claim.jobId)) throw new FakeCancelled();
    }
    this.store.completeExternalRequest(claim, result.outcome, lastAssetId, operationCorrelationId);
    this.store.updateProgress(claim, 100, operationCorrelationId);
    this.store.transitionWithLease(claim, 'succeeded', operationCorrelationId);
  }
}

export interface PollScheduler {
  schedule(delayMilliseconds: number, operation: () => Promise<void>): unknown;
  cancel(handle: unknown): void;
}

class TimeoutPollScheduler implements PollScheduler {
  public schedule(delayMilliseconds: number, operation: () => Promise<void>): NodeJS.Timeout {
    const timer = setTimeout(() => {
      void operation().catch(() => {
        // The supervisor operation reports internally; this is a final rejection guard.
      });
    }, delayMilliseconds);
    timer.unref();
    return timer;
  }

  public cancel(handle: unknown): void {
    clearTimeout(handle as NodeJS.Timeout);
  }
}

export type SupervisorErrorReporter = (error: SafeError) => void;

function defaultErrorReporter(error: SafeError): void {
  process.stderr.write(`Echoo Studio worker supervisor: ${error.code}: ${error.message}\n`);
}

function classifySupervisorError(error: unknown): SafeError {
  if (isStaleLease(error)) {
    return {
      code: 'STALE_LEASE',
      category: 'lease',
      message: 'Worker ownership was lost; durable recovery will continue',
      retryable: true,
    };
  }
  return {
    code: 'WORKER_POLL_FAILED',
    category: 'worker',
    message: 'Worker polling failed safely and will retry',
    retryable: true,
  };
}

export class FakeWorkerSupervisor {
  private active = false;
  private timer: unknown;
  private currentTick: Promise<void> | undefined;
  private consecutiveErrors = 0;

  public constructor(
    private readonly worker: Pick<FakeWorker, 'processOne'>,
    private readonly pollMilliseconds = 25,
    private readonly scheduler: PollScheduler = new TimeoutPollScheduler(),
    private readonly reportError: SupervisorErrorReporter = defaultErrorReporter,
    private readonly maximumErrorDelayMilliseconds = 2000,
  ) {}

  public start(): void {
    if (this.active) return;
    this.active = true;
    this.schedule(0);
  }

  public async stop(): Promise<void> {
    this.active = false;
    if (this.timer !== undefined) this.scheduler.cancel(this.timer);
    this.timer = undefined;
    await this.currentTick;
  }

  private schedule(delay: number): void {
    if (!this.active || this.timer !== undefined) return;
    this.timer = this.scheduler.schedule(delay, async () => {
      this.timer = undefined;
      const tick = this.tick();
      this.currentTick = tick;
      try {
        await tick;
      } finally {
        if (this.currentTick === tick) this.currentTick = undefined;
      }
    });
  }

  private async tick(): Promise<void> {
    if (!this.active) return;
    let nextDelay = this.pollMilliseconds;
    try {
      await this.worker.processOne();
      this.consecutiveErrors = 0;
    } catch (error) {
      this.consecutiveErrors = Math.min(this.consecutiveErrors + 1, 31);
      nextDelay = this.errorDelay();
      try {
        this.reportError(classifySupervisorError(error));
      } catch {
        // Reporting is deliberately isolated so it cannot terminate supervision.
      }
    } finally {
      if (this.active) {
        try {
          this.schedule(nextDelay);
        } catch {
          this.active = false;
          try {
            this.reportError({
              code: 'WORKER_POLL_SCHEDULE_FAILED',
              category: 'worker',
              message: 'Worker polling could not be scheduled safely',
              retryable: false,
            });
          } catch {
            // Reporting remains isolated from the scheduled operation.
          }
        }
      }
    }
  }

  private errorDelay(): number {
    const maximum = Math.max(this.pollMilliseconds, this.maximumErrorDelayMilliseconds);
    const exponent = Math.max(0, Math.min(this.consecutiveErrors - 1, 30));
    return Math.min(maximum, this.pollMilliseconds * 2 ** exponent);
  }
}
