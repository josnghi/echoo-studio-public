import { afterEach, describe, expect, it } from 'vitest';
import { PersistenceError } from '../../packages/persistence/src/index';
import { kocFixture } from '../../packages/testkit/src/index';
import {
  FakeWorkerSupervisor,
  type PollScheduler,
  type SupervisorErrorReporter,
} from '../../apps/worker/src/worker';
import { FakeClock, temporaryRuntime } from '../helpers/runtime';

class ManualPollScheduler implements PollScheduler {
  private readonly queue: Array<{ handle: object; operation: () => Promise<void> }> = [];
  private readonly delays: number[] = [];

  public schedule(delayMilliseconds: number, operation: () => Promise<void>): object {
    const handle = {};
    this.delays.push(delayMilliseconds);
    this.queue.push({ handle, operation });
    return handle;
  }

  public cancel(handle: unknown): void {
    const index = this.queue.findIndex((item) => item.handle === handle);
    if (index >= 0) this.queue.splice(index, 1);
  }

  public get pendingCount(): number {
    return this.queue.length;
  }

  public get recordedDelays(): readonly number[] {
    return this.delays;
  }

  public async runNext(): Promise<void> {
    const next = this.queue.shift();
    if (!next) throw new Error('No scheduled poll is pending');
    await next.operation();
  }
}

describe('fake worker supervisor', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    for (const cleanup of cleanups.splice(0)) await cleanup();
  });

  it('starts, polls a real worker to success, and stops without further claims', async () => {
    const holder = temporaryRuntime();
    cleanups.push(holder.cleanup);
    const project = await holder.runtime.application.projectsCreate('Supervisor lifecycle');
    const first = await holder.runtime.application.fakeJobsEnqueue(kocFixture(project.id));
    const scheduler = new ManualPollScheduler();
    const supervisor = new FakeWorkerSupervisor(holder.runtime.worker, 5, scheduler);

    supervisor.start();
    expect(scheduler.pendingCount).toBe(1);
    await scheduler.runNext();
    expect((await holder.runtime.application.jobsGetStatus(first.id))?.state).toBe('succeeded');
    expect(scheduler.pendingCount).toBe(1);

    await supervisor.stop();
    expect(scheduler.pendingCount).toBe(0);
    const afterStop = await holder.runtime.application.fakeJobsEnqueue(kocFixture(project.id));
    expect((await holder.runtime.application.jobsGetStatus(afterStop.id))?.state).toBe('queued');
  });

  it('continues after one rejected poll and does not emit an unhandled rejection', async () => {
    const holder = temporaryRuntime();
    cleanups.push(holder.cleanup);
    const project = await holder.runtime.application.projectsCreate('Supervisor rejection');
    const job = await holder.runtime.application.fakeJobsEnqueue(kocFixture(project.id));
    let calls = 0;
    const worker = {
      processOne: async (): Promise<boolean> => {
        calls += 1;
        if (calls === 1) throw new Error('private payload must not escape');
        return holder.runtime.worker.processOne();
      },
    };
    const scheduler = new ManualPollScheduler();
    const reported: Parameters<SupervisorErrorReporter>[0][] = [];
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);
    try {
      const supervisor = new FakeWorkerSupervisor(worker, 5, scheduler, (error) => {
        reported.push(error);
      });
      supervisor.start();
      await scheduler.runNext();
      expect(reported).toEqual([
        expect.objectContaining({ code: 'WORKER_POLL_FAILED', retryable: true }),
      ]);
      expect(JSON.stringify(reported)).not.toContain('private payload');
      await scheduler.runNext();
      expect((await holder.runtime.application.jobsGetStatus(job.id))?.state).toBe('succeeded');
      await supervisor.stop();
      await Promise.resolve();
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('backs off consecutive errors to a cap and resets after a successful poll', async () => {
    let calls = 0;
    const worker = {
      processOne: async (): Promise<boolean> => {
        calls += 1;
        if (calls <= 4) throw new Error(`private repeated payload ${calls}`);
        return false;
      },
    };
    const scheduler = new ManualPollScheduler();
    const reported: Parameters<SupervisorErrorReporter>[0][] = [];
    const supervisor = new FakeWorkerSupervisor(
      worker,
      5,
      scheduler,
      (error) => reported.push(error),
      20,
    );

    supervisor.start();
    expect(scheduler.recordedDelays).toEqual([0]);
    await scheduler.runNext();
    expect(scheduler.recordedDelays).toEqual([0, 5]);
    await scheduler.runNext();
    expect(scheduler.recordedDelays).toEqual([0, 5, 10]);
    await scheduler.runNext();
    expect(scheduler.recordedDelays).toEqual([0, 5, 10, 20]);
    await scheduler.runNext();
    expect(scheduler.recordedDelays).toEqual([0, 5, 10, 20, 20]);
    await scheduler.runNext();
    expect(scheduler.recordedDelays).toEqual([0, 5, 10, 20, 20, 5]);
    expect(reported).toHaveLength(4);
    expect(JSON.stringify(reported)).not.toContain('private repeated payload');

    await supervisor.stop();
    expect(scheduler.pendingCount).toBe(0);
    expect(scheduler.recordedDelays).toEqual([0, 5, 10, 20, 20, 5]);
  });

  it('never overlaps ticks and does not schedule another poll after stop', async () => {
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    let concurrent = 0;
    let maximumConcurrent = 0;
    const worker = {
      processOne: async (): Promise<boolean> => {
        concurrent += 1;
        maximumConcurrent = Math.max(maximumConcurrent, concurrent);
        entered();
        await blocked;
        concurrent -= 1;
        return false;
      },
    };
    const scheduler = new ManualPollScheduler();
    const supervisor = new FakeWorkerSupervisor(worker, 5, scheduler);
    supervisor.start();
    const tick = scheduler.runNext();
    await started;
    supervisor.start();
    expect(scheduler.pendingCount).toBe(0);
    const stopping = supervisor.stop();
    release();
    await tick;
    await stopping;
    expect(maximumConcurrent).toBe(1);
    expect(scheduler.pendingCount).toBe(0);
  });

  /**
   * KI-103. Ownership is lost at a `progress` checkpoint, with the lease expiring long before any
   * deadline — the production-shaped case, since a lease is hundreds of milliseconds with heartbeat
   * renewal while the deadline is 120 seconds.
   *
   * This used to requeue and run to `succeeded`. It must not: a `progress` checkpoint proves only
   * where the worker was when it last wrote, and the worker has since stopped reporting, so it may
   * have reached outside in the interval. The supervisor still has to survive it and keep polling —
   * that part of this test's original subject is unchanged.
   */
  it('routes a stale-lease loss at a progress checkpoint to uncertain without a retry', async () => {
    const clock = new FakeClock();
    let expired = false;
    let expireLease = (): void => {
      throw new Error('Stale-lease test was not initialized');
    };
    const holder = temporaryRuntime({
      clock,
      leaseMilliseconds: 50,
      afterProgressForTesting: (progress) => {
        if (progress !== 10 || expired) return;
        expired = true;
        expireLease();
      },
    });
    expireLease = () => {
      clock.advance(51);
      expect(holder.runtime.store.recoverExpired('corr_supervisor_stale')).toBe(1);
    };
    cleanups.push(holder.cleanup);
    const project = await holder.runtime.application.projectsCreate('Supervisor stale lease');
    const job = await holder.runtime.application.fakeJobsEnqueue(kocFixture(project.id));
    const scheduler = new ManualPollScheduler();
    const reported: Parameters<SupervisorErrorReporter>[0][] = [];
    const supervisor = new FakeWorkerSupervisor(holder.runtime.worker, 5, scheduler, (error) => {
      reported.push(error);
    });

    supervisor.start();
    await scheduler.runNext();
    expect(await holder.runtime.application.jobsGetStatus(job.id)).toMatchObject({
      state: 'uncertain',
      error: { code: 'RECOVERY_CHECKPOINT_AMBIGUOUS', retryable: false },
      runIds: [expect.any(String)],
    });
    expect(
      holder.runtime.store.attemptHistory(job.id),
      'an ambiguous ownership loss must create no replacement attempt',
    ).toHaveLength(1);

    // The supervisor keeps polling and finds nothing to claim, rather than reporting an error or
    // stopping. That was this test's original subject and it still holds.
    await scheduler.runNext();
    expect((await holder.runtime.application.jobsGetStatus(job.id))?.state).toBe('uncertain');
    expect(reported).toEqual([]);
    await supervisor.stop();
  });

  it('drives crash recovery to bounded exhaustion without killing polling', async () => {
    const clock = new FakeClock();
    const holder = temporaryRuntime({ clock, leaseMilliseconds: 50 });
    cleanups.push(holder.cleanup);
    const project = await holder.runtime.application.projectsCreate('Supervisor crash recovery');
    const job = await holder.runtime.application.fakeJobsEnqueue(
      kocFixture(project.id, 'crash_interruption'),
    );
    const scheduler = new ManualPollScheduler();
    const supervisor = new FakeWorkerSupervisor(holder.runtime.worker, 5, scheduler);
    supervisor.start();

    await scheduler.runNext();
    clock.advance(51);
    await scheduler.runNext();
    clock.advance(51);
    await scheduler.runNext();
    clock.advance(51);
    await scheduler.runNext();

    expect(await holder.runtime.application.jobsGetStatus(job.id)).toMatchObject({
      state: 'failed',
      error: { code: 'RECOVERY_ATTEMPTS_EXHAUSTED' },
      runIds: [expect.any(String), expect.any(String), expect.any(String)],
    });
    await supervisor.stop();
  });

  it('classifies an escaping stale-lease error without exposing raw data', async () => {
    const scheduler = new ManualPollScheduler();
    const reported: Parameters<SupervisorErrorReporter>[0][] = [];
    const supervisor = new FakeWorkerSupervisor(
      {
        processOne: async () => {
          throw new PersistenceError('STALE_LEASE', 'private lease payload');
        },
      },
      5,
      scheduler,
      (error) => reported.push(error),
    );
    supervisor.start();
    await scheduler.runNext();
    expect(reported).toEqual([expect.objectContaining({ code: 'STALE_LEASE', category: 'lease' })]);
    expect(JSON.stringify(reported)).not.toContain('private lease payload');
    await supervisor.stop();
  });
});
