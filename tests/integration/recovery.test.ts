import { afterEach, describe, expect, it } from 'vitest';
import { DeterministicFakeAdapter } from '../../packages/adapters/src/index';
import { ManagedAssetStore } from '../../packages/asset-store/src/index';
import { correlationId } from '../../packages/observability/src/index';
import {
  MAX_TOTAL_ATTEMPTS,
  PersistenceError,
  SqliteStore,
  type LeaseClaim,
} from '../../packages/persistence/src/index';
import { kocFixture } from '../../packages/testkit/src/index';
import { FakeWorker } from '../../apps/worker/src/worker';
import { FakeClock, temporaryRuntime } from '../helpers/runtime';

function expectStale(operation: () => unknown): void {
  try {
    operation();
    throw new Error('Expected stale lease rejection');
  } catch (error) {
    expect(error).toBeInstanceOf(PersistenceError);
    expect((error as PersistenceError).code).toBe('STALE_LEASE');
  }
}

describe('durable bounded crash recovery', () => {
  const cleanups: Array<() => void | Promise<void>> = [];

  afterEach(async () => {
    for (const cleanup of cleanups.splice(0)) await cleanup();
  });

  it('reconstructs from the database, creates attempts 2 and 3, then fails without attempt 4', async () => {
    const clock = new FakeClock();
    const holder = temporaryRuntime({ clock, leaseMilliseconds: 50 });
    const project = await holder.runtime.application.projectsCreate(
      'Durable recovery reconstruction',
    );
    const job = await holder.runtime.application.fakeJobsEnqueue(
      kocFixture(project.id, 'crash_interruption'),
    );

    await holder.runtime.worker.processOne();
    clock.advance(51);
    await holder.runtime.close();

    const store = new SqliteStore(holder.databasePath, clock);
    const assets = new ManagedAssetStore(`${holder.root}/assets`);
    const worker = new FakeWorker(
      store,
      assets,
      new DeterministicFakeAdapter({ stepDelayMilliseconds: 0 }),
      {
        owner: 'reconstructed-worker',
        leaseMilliseconds: 50,
      },
    );
    cleanups.push(async () => {
      store.close();
      await holder.cleanup();
    });

    expect(store.recoverExpired('corr_recovery_2')).toBe(1);
    let recovered = store.getJob(job.id);
    expect(recovered).toMatchObject({ state: 'queued' });
    expect(recovered?.runIds).toHaveLength(2);
    expect(store.getRun(recovered!.runIds[1]!)).toMatchObject({
      attemptNumber: 2,
      retryOfRunId: recovered!.runIds[0],
    });
    expect(
      store.attemptHistory(job.id).filter((attempt) => attempt.runState === 'queued'),
    ).toHaveLength(1);

    await worker.processOne();
    clock.advance(51);
    expect(store.recoverExpired('corr_recovery_3')).toBe(1);
    recovered = store.getJob(job.id);
    expect(recovered?.runIds).toHaveLength(MAX_TOTAL_ATTEMPTS);
    expect(store.getRun(recovered!.runIds[2]!)).toMatchObject({
      attemptNumber: 3,
      retryOfRunId: recovered!.runIds[1],
    });
    expect(
      store.attemptHistory(job.id).filter((attempt) => attempt.runState === 'queued'),
    ).toHaveLength(1);

    await worker.processOne();
    clock.advance(51);
    expect(store.recoverExpired('corr_recovery_exhausted')).toBe(1);
    const exhausted = store.getJob(job.id);
    expect(exhausted).toMatchObject({
      state: 'failed',
      error: { code: 'RECOVERY_ATTEMPTS_EXHAUSTED', retryable: false },
    });
    expect(exhausted?.runIds).toHaveLength(MAX_TOTAL_ATTEMPTS);
    expect(store.tableCounts()).toMatchObject({
      runs: MAX_TOTAL_ATTEMPTS,
      node_runs: MAX_TOTAL_ATTEMPTS,
      action_attempts: MAX_TOTAL_ATTEMPTS,
    });
    const history = store.attemptHistory(job.id);
    expect(history.map((attempt) => attempt.attemptNumber)).toEqual([1, 2, 3]);
    expect(new Set(history.map((attempt) => attempt.runId)).size).toBe(3);
    expect(new Set(history.map((attempt) => attempt.nodeRunId)).size).toBe(3);
    expect(new Set(history.map((attempt) => attempt.actionAttemptId)).size).toBe(3);
    expect(new Set(history.map((attempt) => attempt.idempotencyKey)).size).toBe(1);
    expect(store.events(job.id).map((event) => event.eventType)).toEqual(
      expect.arrayContaining([
        'worker_lease_expired',
        'recovery_attempt_created',
        'recovery_attempts_exhausted',
      ]),
    );
    expect(store.claimNext('attempt-4-must-not-exist', 50, correlationId())).toBeNull();
  });

  it('routes an ambiguous expired checkpoint to uncertain without creating a retry', async () => {
    const clock = new FakeClock();
    const holder = temporaryRuntime({ clock, leaseMilliseconds: 50 });
    cleanups.push(holder.cleanup);
    const project = await holder.runtime.application.projectsCreate('Ambiguous recovery');
    const job = await holder.runtime.application.fakeJobsEnqueue(kocFixture(project.id));
    const claim = holder.runtime.store.claimNext('ambiguous-worker', 50, correlationId());
    expect(claim).not.toBeNull();
    holder.runtime.store.checkpointWithLease(claim!, 'external_side_effect_started', {});
    clock.advance(51);

    expect(holder.runtime.store.recoverExpired('corr_ambiguous')).toBe(1);
    expect(await holder.runtime.application.jobsGetStatus(job.id)).toMatchObject({
      state: 'uncertain',
      error: { code: 'RECOVERY_CHECKPOINT_AMBIGUOUS', retryable: false },
      runIds: [job.runIds[0]],
    });
  });

  it('applies the same three-attempt cap to safe retryable failures', async () => {
    const holder = temporaryRuntime();
    cleanups.push(holder.cleanup);
    const project = await holder.runtime.application.projectsCreate('Retry cap');
    const job = await holder.runtime.application.fakeJobsEnqueue(kocFixture(project.id));
    const retryable = {
      code: 'TEST_RETRYABLE',
      category: 'worker' as const,
      message: 'Safe injected pre-side-effect failure',
      retryable: true,
    };

    for (let attempt = 1; attempt <= MAX_TOTAL_ATTEMPTS; attempt += 1) {
      const claim = holder.runtime.store.claimNext(
        `retry-worker-${attempt}`,
        1000,
        `corr_retry_${attempt}`,
      );
      expect(claim?.attemptNumber).toBe(attempt);
      holder.runtime.store.scheduleRetry(claim!, `corr_retry_${attempt}`, retryable);
      if (attempt === 1) {
        expect(holder.runtime.store.events(job.id).map((event) => event.eventType)).toEqual([
          'job_queued',
          'job_started',
          'attempt_failed',
          'job_requeued',
        ]);
      }
    }

    expect(await holder.runtime.application.jobsGetStatus(job.id)).toMatchObject({
      state: 'failed',
      error: { code: 'RETRY_ATTEMPTS_EXHAUSTED', retryable: false },
      runIds: [expect.any(String), expect.any(String), expect.any(String)],
    });
    const eventTypes = holder.runtime.store.events(job.id).map((event) => event.eventType);
    expect(eventTypes).toEqual([
      'job_queued',
      'job_started',
      'attempt_failed',
      'job_requeued',
      'job_started',
      'attempt_failed',
      'job_requeued',
      'job_started',
      'attempt_failed',
      'retry_attempts_exhausted',
    ]);
    expect(eventTypes).not.toContain('retry_scheduled');
    expect(holder.runtime.store.claimNext('retry-attempt-4', 1000, correlationId())).toBeNull();
  });

  it('fences every stale mutation after a newer recovery attempt owns the job', async () => {
    const clock = new FakeClock();
    const holder = temporaryRuntime({ clock, leaseMilliseconds: 50 });
    cleanups.push(holder.cleanup);
    const project = await holder.runtime.application.projectsCreate('Stale attempt fencing');
    const job = await holder.runtime.application.fakeJobsEnqueue(kocFixture(project.id));
    const stale = holder.runtime.store.claimNext('old-worker', 50, correlationId());
    expect(stale).not.toBeNull();
    clock.advance(51);
    expect(holder.runtime.store.recoverExpired('corr_stale_recovery')).toBe(1);
    const current = holder.runtime.store.claimNext('new-worker', 50, correlationId());
    expect(current).toMatchObject({ attemptNumber: 2, epoch: 2 });

    const assertStaleClaim = (operation: (claim: LeaseClaim) => unknown): void => {
      expectStale(() => operation(stale!));
    };
    assertStaleClaim((claim) =>
      holder.runtime.store.heartbeat(claim.jobId, claim.owner, claim.epoch, 50),
    );
    assertStaleClaim((claim) =>
      holder.runtime.store.updateProgress(claim, 75, 'corr_stale_update'),
    );
    assertStaleClaim((claim) =>
      holder.runtime.store.checkpointWithLease(claim, 'stale_checkpoint', {}),
    );
    assertStaleClaim((claim) =>
      holder.runtime.store.transitionWithLease(claim, 'failed', 'corr_stale_transition'),
    );
    assertStaleClaim((claim) =>
      holder.runtime.store.registerAsset(
        claim,
        {
          assetId: 'asset_stale_attempt',
          sha256: '0'.repeat(64),
          mimeType: 'application/json',
          sizeBytes: 2,
          internalRelativePath: '00/asset_stale_attempt.json',
          createdAt: '2026-08-21T00:00:00.000Z',
        },
        {},
      ),
    );
    expect(await holder.runtime.application.jobsGetStatus(job.id)).toMatchObject({
      state: 'running',
    });
    expect(holder.runtime.store.tableCounts().assets).toBe(0);
  });
});
