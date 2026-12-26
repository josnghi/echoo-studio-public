import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DeterministicFakeAdapter } from '../../packages/adapters/src/index';
import { EchooApplication } from '../../packages/application/src/index';
import { ManagedAssetStore } from '../../packages/asset-store/src/index';
import {
  ACTION_ATTEMPT_DEADLINE_MILLISECONDS,
  ATTEMPT_FENCE_DEADLINE_EXCEEDED,
  ATTEMPT_FENCE_OPEN,
  ATTEMPT_FENCED,
  classifyCancellation,
  classifyDeadlineExpiry,
} from '../../packages/contracts/src/index';
import {
  MAX_TOTAL_ATTEMPTS,
  PersistenceError,
  SqliteStore,
} from '../../packages/persistence/src/index';
import { kocFixture } from '../../packages/testkit/src/index';
import { FakeWorker } from '../../apps/worker/src/worker';
import { seedLegacyJob } from '../helpers/legacy-jobs';
import { FakeClock } from '../helpers/runtime';

// Current-head checks follow the shipped SQL files; historical prefix checks stay fixed.
const currentMigrationVersions = readdirSync(
  path.resolve(__dirname, '../../packages/persistence/migrations'),
)
  .filter((name) => /^\d{3}_.+\.sql$/u.test(name))
  .map((name) => Number(name.slice(0, 3)))
  .sort((a, b) => a - b);

const repositoryRoot = path.resolve(__dirname, '..', '..');
const canonicalMigrations = path.join(repositoryRoot, 'packages', 'persistence', 'migrations');

/**
 * Deliberately far longer than the deadline, so the deadline is unambiguously what fires.
 *
 * This is **not** here to dodge a disagreement between the two sweeps: since KI-103 closed they
 * reach the same verdict for every phase. It is here because they are still different triggers and
 * are deliberately distinguishable in the durable record — lease expiry writes
 * `worker_lease_expired` and `RECOVERY_*` codes, deadline expiry writes `attempt_deadline_exceeded`
 * and `DEADLINE_*` codes. These tests assert the deadline path, so the lease must outlive it or
 * they would be asserting the other one.
 *
 * The KI-103 tests below invert this and use a lease shorter than the deadline, in the production
 * ratio, precisely so the lease sweep is what decides.
 */
const LEASE_MILLISECONDS = ACTION_ATTEMPT_DEADLINE_MILLISECONDS * 4;
const PAST_DEADLINE = ACTION_ATTEMPT_DEADLINE_MILLISECONDS + 1;

/**
 * M03B. Durable execution deadlines and cooperative cancellation (KI-076).
 *
 * Until now nothing stopped work when a wall-clock deadline passed. The runtime could classify a
 * deterministic timeout *result*, but a worker that simply hung held its lease and blocked the
 * queue while the control plane believed it had already given up.
 *
 * The invariants these tests pin, in order of how expensive they are to get wrong:
 *
 *   * expiry is a **classification**, never an outcome — what happens comes entirely from the
 *     checkpoint phase, and `progress` is not safe to rerun;
 *   * the deadline is durable and owned by the control plane, so it survives a restart and does not
 *     depend on a timer inside the code that hung;
 *   * a classified attempt is fenced, so a late worker can never revive it or overwrite its
 *     recorded outcome;
 *   * cancellation is cooperative, and after an external effect has started it is `uncertain`
 *     rather than a clean `cancelled` that would be a lie.
 *
 * Every test drives the injectable clock. Nothing here sleeps.
 */
describe('durable execution deadlines and cooperative cancellation', () => {
  const cleanups: Array<() => void> = [];
  afterEach(() => {
    // LIFO: every store closes before the directory holding its file is removed, or Windows
    // reports EBUSY on the still-open SQLite handle.
    for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  });

  function temporaryRoot(): string {
    const root = mkdtempSync(path.join(tmpdir(), 'echoo-deadline-'));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    return root;
  }

  /**
   * Closes at most once. The restart tests close the store themselves to prove a fact survives the
   * process, and a second close from the cleanup would fail on an already-closed handle.
   */
  function closeOnce(store: SqliteStore): () => void {
    let closed = false;
    return () => {
      if (closed) return;
      closed = true;
      store.close();
    };
  }

  function harness(clock: FakeClock, root = temporaryRoot()) {
    const store = new SqliteStore(path.join(root, 'echoo.sqlite'), clock);
    const close = closeOnce(store);
    cleanups.push(close);
    return { root, store, close, application: new EchooApplication(store) };
  }

  /** Enqueues a fake job and claims it, so an attempt is running under a stamped deadline. */
  async function claimed(clock: FakeClock, root?: string) {
    const h = harness(clock, root);
    const project = await h.application.projectsCreate('Deadline project');
    const job = await h.application.fakeJobsEnqueue(kocFixture(project.id));
    const claim = h.store.claimNext('deadline-worker', LEASE_MILLISECONDS, 'corr_claim');
    if (!claim) throw new Error('the seeded job must be claimable');
    return { ...h, project, job, claim };
  }

  const sequences = (store: SqliteStore, jobId: string) =>
    store.listJobEvents(jobId, { limit: 100 }).map((event) => event.sequence);

  /**
   * The `job_events` sequence must be monotonic with no gaps, on every path. The list query returns
   * newest first, so the assertion sorts before comparing against 1..N.
   */
  function expectGaplessEvents(store: SqliteStore, jobId: string): number {
    const ordered = sequences(store, jobId).sort((left, right) => left - right);
    expect(ordered).toEqual(Array.from({ length: ordered.length }, (_, index) => index + 1));
    return ordered.length;
  }

  const queuedAttempts = (store: SqliteStore, jobId: string) =>
    store.attemptHistory(jobId).filter((attempt) => attempt.runState === 'queued');

  // ---------------------------------------------------------------- AC 1

  it('applies migration 009 in place exactly once and preserves existing rows', async () => {
    const clock = new FakeClock();
    const { store } = harness(clock);
    expect(store.migrationVersions()).toEqual(currentMigrationVersions);

    const root = temporaryRoot();
    const databasePath = path.join(root, 'legacy.sqlite');
    const upTo008 = path.join(root, 'migrations-001-008');
    mkdirSync(upTo008);
    for (const name of readdirSync(canonicalMigrations).filter(
      (file) => Number(file.slice(0, 3)) <= 8,
    )) {
      copyFileSync(path.join(canonicalMigrations, name), path.join(upTo008, name));
    }

    const legacy = new SqliteStore(databasePath, clock, { migrationsDirectory: upTo008 });
    expect(legacy.migrationVersions()).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    const legacyApplication = new EchooApplication(legacy);
    const project = await legacyApplication.projectsCreate('Pre-existing project');
    legacy.close();
    // Written in the shape the pre-`014` build produced, with no execution provenance at all.
    // Calling today's `enqueue` against an old schema would not be a simulation of an old build;
    // it would be the new build failing, which proves nothing about the upgrade.
    const job = seedLegacyJob(databasePath, { projectId: project.id });

    const upgraded = new SqliteStore(databasePath, clock, {
      migrationsDirectory: canonicalMigrations,
    });
    expect(upgraded.migrationVersions()).toEqual(currentMigrationVersions);
    expect(upgraded.migrationVersions().filter((version) => version === 9)).toHaveLength(1);
    expect(upgraded.getProject(project.id)?.name).toBe('Pre-existing project');
    expect(upgraded.getJob(job.jobId)?.state, 'rows written before the upgrade must survive').toBe(
      'queued',
    );

    // Clarification 3: no fabricated provenance. An attempt that predates the deadline regime never
    // had a deadline, and the migration does not invent one for it.
    const [historical] = upgraded.attemptFencingForTesting(job.jobId);
    expect(
      historical?.deadlineAt,
      'a historical attempt must not be given a made-up deadline',
    ).toBe(null);
    expect(historical?.fenceState).toBe(ATTEMPT_FENCE_OPEN);
    expect(historical?.fencedAt).toBe(null);

    // And it is therefore invisible to the sweep, rather than instantly expired by a backfill.
    clock.advance(PAST_DEADLINE);
    expect(upgraded.enforceDeadlines('corr_legacy_sweep')).toBe(0);
    expect(upgraded.getJob(job.jobId)?.state).toBe('queued');
    upgraded.close();

    const reopened = new SqliteStore(databasePath, clock, {
      migrationsDirectory: canonicalMigrations,
    });
    cleanups.push(() => reopened.close());
    expect(reopened.migrationVersions(), 'migration 009 must not reapply').toEqual(
      currentMigrationVersions,
    );
    expect(reopened.getProject(project.id)?.name).toBe('Pre-existing project');
  });

  // ---------------------------------------------------------------- AC 2

  /**
   * A deadline that only exists in RAM is not a deadline. This closes the store between stamping
   * and detecting, so nothing in memory can carry the fact across.
   */
  it('keeps the deadline across a restart and still detects expiry afterwards', async () => {
    const clock = new FakeClock();
    const first = await claimed(clock);
    const stamped = first.store.attemptFencingForTesting(first.job.id)[0]?.deadlineAt;
    expect(stamped, 'claiming an attempt must stamp a durable deadline').not.toBe(null);
    const databasePath = path.join(first.root, 'echoo.sqlite');
    first.close();

    const reopened = new SqliteStore(databasePath, clock);
    cleanups.push(() => reopened.close());
    expect(
      reopened.attemptFencingForTesting(first.job.id)[0]?.deadlineAt,
      'the deadline must be read back from the database, not remembered',
    ).toBe(stamped);

    clock.advance(PAST_DEADLINE);
    expect(reopened.enforceDeadlines('corr_restart')).toBe(1);
    expect(reopened.getJob(first.job.id)?.state).not.toBe('running');
    expectGaplessEvents(reopened, first.job.id);
  });

  // ---------------------------------------------------------------- AC 3 and AC 4

  /**
   * `prepared` and `before_external` are the two phases from which nothing external can have
   * happened, so a requeue is provably safe. `before_external` is written by `claimNext` itself;
   * `prepared` is written here through the same public checkpoint API an adapter would use.
   */
  it.each([['before_external'], ['prepared']] as const)(
    'requeues an attempt that expires at the %s checkpoint',
    async (phase) => {
      const clock = new FakeClock();
      const { store, job, claim } = await claimed(clock);
      if (phase === 'prepared') store.checkpointWithLease(claim, 'prepared', {});
      expect(classifyDeadlineExpiry(phase)).toBe('requeue');

      // Positive control: before the deadline passes, the sweep must do nothing at all.
      clock.advance(ACTION_ATTEMPT_DEADLINE_MILLISECONDS - 1);
      expect(store.enforceDeadlines('corr_early'), 'an unexpired attempt must not be swept').toBe(
        0,
      );
      expect(store.getJob(job.id)?.state).toBe('running');
      expect(store.attemptHistory(job.id)).toHaveLength(1);

      clock.advance(2);
      expect(store.enforceDeadlines('corr_expired')).toBe(1);

      const attempts = store.attemptHistory(job.id);
      expect(attempts, 'exactly one replacement attempt').toHaveLength(2);
      expect(attempts[1]?.attemptNumber, 'attempt_number advances by exactly one').toBe(
        (attempts[0]?.attemptNumber ?? 0) + 1,
      );
      expect(attempts[1]?.retryOfRunId).toBe(attempts[0]?.runId);
      expect(queuedAttempts(store, job.id), 'exactly one queued attempt').toHaveLength(1);
      expect(store.getJob(job.id)?.state).toBe('queued');
      expectGaplessEvents(store, job.id);

      // Clarification 4: the replacement must not inherit the deadline that just expired. It has
      // none until it starts, and starting stamps a fresh one.
      const fencing = store.attemptFencingForTesting(job.id);
      expect(fencing[0]?.fenceState).toBe(ATTEMPT_FENCE_DEADLINE_EXCEEDED);
      expect(fencing[1]?.fenceState).toBe(ATTEMPT_FENCE_OPEN);
      expect(fencing[1]?.deadlineAt, 'a replacement attempt starts with no deadline').toBe(null);

      const next = store.claimNext('deadline-worker', LEASE_MILLISECONDS, 'corr_reclaim');
      expect(next).not.toBeNull();
      const restamped = store.attemptFencingForTesting(job.id)[1]?.deadlineAt;
      expect(restamped).not.toBe(null);
      expect(
        new Date(restamped ?? 0).getTime(),
        'the fresh deadline is measured from when the replacement started',
      ).toBe(clock.now().getTime() + ACTION_ATTEMPT_DEADLINE_MILLISECONDS);
    },
  );

  // ---------------------------------------------------------------- AC 5

  /**
   * **The most important test in this task.**
   *
   * A `progress` checkpoint proves only where the worker *was* when it last wrote, not where it is
   * now — and a deadline fires precisely when the worker has stopped being a trustworthy reporter.
   * It may have entered an external call in the interval. Requeuing would then repeat a side effect
   * nobody can see, which once M04 connects a real provider means charging the user twice.
   *
   * So: `uncertain`, and no new attempt. Not "probably fine".
   */
  it('never requeues an attempt that expires at a progress checkpoint', async () => {
    const clock = new FakeClock();
    const { store, job, claim } = await claimed(clock);
    store.checkpointWithLease(claim, 'progress', { progress: 35 });
    expect(classifyDeadlineExpiry('progress')).toBe('uncertain');

    clock.advance(PAST_DEADLINE);
    expect(store.enforceDeadlines('corr_progress')).toBe(1);

    expect(store.getJob(job.id)?.state).toBe('uncertain');
    expect(store.getJob(job.id)?.error?.code).toBe('DEADLINE_CHECKPOINT_AMBIGUOUS');
    expect(
      store.attemptHistory(job.id),
      'no replacement attempt may be created for an ambiguous expiry',
    ).toHaveLength(1);
    expect(queuedAttempts(store, job.id)).toHaveLength(0);
    expect(store.attemptHistory(job.id)[0]?.actionState).toBe('uncertain');
    expectGaplessEvents(store, job.id);

    // Nothing can pick it up again: the only path onward is a human one.
    expect(store.claimNext('another-worker', LEASE_MILLISECONDS, 'corr_none')).toBeNull();
  });

  /**
   * The classification fails closed. A phase nobody anticipated — including one a later adapter
   * adds — must land in `uncertain` rather than in an automatic rerun, so the safe list has to be
   * an allowlist rather than a list of things to avoid.
   */
  it('treats an unknown checkpoint phase as ambiguous rather than safe', async () => {
    const clock = new FakeClock();
    const { store, job, claim } = await claimed(clock);
    store.checkpointWithLease(claim, 'a_phase_from_a_future_adapter', {});
    expect(classifyDeadlineExpiry('a_phase_from_a_future_adapter')).toBe('uncertain');

    clock.advance(PAST_DEADLINE);
    store.enforceDeadlines('corr_unknown');
    expect(store.getJob(job.id)?.state).toBe('uncertain');
    expect(store.attemptHistory(job.id)).toHaveLength(1);
  });

  // ---------------------------------------------------------------- AC 6

  it('stops at the attempt limit instead of requeueing forever', async () => {
    const clock = new FakeClock();
    const { store, job } = await claimed(clock);

    // Attempt 1 expires and requeues, attempt 2 expires and requeues, attempt 3 has nowhere to go.
    for (let attempt = 1; attempt < MAX_TOTAL_ATTEMPTS; attempt += 1) {
      clock.advance(PAST_DEADLINE);
      expect(store.enforceDeadlines(`corr_expire_${String(attempt)}`)).toBe(1);
      expect(store.getJob(job.id)?.state).toBe('queued');
      expect(store.claimNext('deadline-worker', LEASE_MILLISECONDS, 'corr_reclaim')).not.toBeNull();
    }

    clock.advance(PAST_DEADLINE);
    expect(store.enforceDeadlines('corr_expire_final')).toBe(1);
    expect(store.getJob(job.id)?.state).toBe('failed');
    expect(store.getJob(job.id)?.error?.code).toBe('DEADLINE_ATTEMPTS_EXHAUSTED');
    expect(store.attemptHistory(job.id)).toHaveLength(MAX_TOTAL_ATTEMPTS);
    expect(queuedAttempts(store, job.id)).toHaveLength(0);
    expectGaplessEvents(store, job.id);

    // A terminal job is never swept again, however long the clock runs on.
    clock.advance(PAST_DEADLINE);
    expect(store.enforceDeadlines('corr_after_terminal')).toBe(0);
    expect(store.attemptHistory(job.id)).toHaveLength(MAX_TOTAL_ATTEMPTS);
  });

  // ---------------------------------------------------------------- AC 7

  /**
   * Fencing. The worker was still running when the control plane classified its attempt, so
   * whatever it reports now arrives after the outcome was decided.
   *
   * The assertion that the code is `ATTEMPT_FENCED` and specifically **not** `STALE_LEASE` is the
   * point: the sweep expires the lease too, so a fence check placed after the lease check would
   * report a normal, retryable ownership handover for a fact that is neither.
   */
  it('refuses every late write from a fenced attempt with its own stable code', async () => {
    const clock = new FakeClock();
    const { store, job, claim } = await claimed(clock);
    store.checkpointWithLease(claim, 'progress', { progress: 35 });

    clock.advance(PAST_DEADLINE);
    store.enforceDeadlines('corr_fence');
    const classified = store.getJob(job.id);
    expect(classified?.state).toBe('uncertain');
    const eventCount = expectGaplessEvents(store, job.id);

    const lateWrites: Array<[string, () => unknown]> = [
      ['transitionWithLease', () => store.transitionWithLease(claim, 'succeeded', 'corr_late')],
      ['updateProgress', () => store.updateProgress(claim, 100, 'corr_late')],
      ['checkpointWithLease', () => store.checkpointWithLease(claim, 'progress', { progress: 99 })],
      [
        'scheduleRetry',
        () =>
          store.scheduleRetry(claim, 'corr_late', {
            code: 'X',
            category: 'worker',
            message: 'late',
            retryable: true,
          }),
      ],
      [
        'registerAsset',
        () =>
          store.registerAsset(
            claim,
            {
              assetId: 'asset_late',
              sha256: 'b'.repeat(64),
              mimeType: 'application/json',
              sizeBytes: 2,
              internalRelativePath: 'late.json',
              createdAt: clock.now().toISOString(),
            },
            {},
          ),
      ],
    ];

    for (const [label, write] of lateWrites) {
      try {
        write();
        throw new Error(`${label} must be refused after the attempt was fenced`);
      } catch (error) {
        expect(error, label).toBeInstanceOf(PersistenceError);
        expect((error as PersistenceError).code, label).toBe(ATTEMPT_FENCED);
      }
    }

    // The classification stands, unchanged, and nothing came back to life.
    expect(store.getJob(job.id)).toEqual(classified);
    expect(store.attemptHistory(job.id)).toHaveLength(1);
    expect(store.attemptHistory(job.id)[0]?.actionState).toBe('uncertain');
    expect(store.listAssets()).toHaveLength(0);
    expect(expectGaplessEvents(store, job.id), 'a refused write must emit no event at all').toBe(
      eventCount,
    );
  });

  /**
   * Positive control for the fence: the same worker, the same writes, inside the deadline. If this
   * did not pass, the refusals above would prove only that the write path is broken.
   */
  it('accepts a completion reported inside the deadline', async () => {
    const clock = new FakeClock();
    const { store, job, claim } = await claimed(clock);
    clock.advance(ACTION_ATTEMPT_DEADLINE_MILLISECONDS - 1);
    expect(store.enforceDeadlines('corr_in_time')).toBe(0);

    store.updateProgress(claim, 100, 'corr_ok');
    store.transitionWithLease(claim, 'succeeded', 'corr_ok');
    expect(store.getJob(job.id)?.state).toBe('succeeded');
    expect(store.attemptFencingForTesting(job.id)[0]?.fenceState).toBe(ATTEMPT_FENCE_OPEN);
    expectGaplessEvents(store, job.id);
  });

  // ---------------------------------------------------------------- AC 8 and AC 9

  it('cancels cleanly when no external effect has started', async () => {
    const clock = new FakeClock();
    const { store, job, claim } = await claimed(clock);
    store.checkpointWithLease(claim, 'progress', { progress: 35 });
    expect(classifyCancellation('progress')).toBe('cancelled');

    store.requestCancellation(job.id, 'corr_cancel');
    expect(store.isCancellationRequested(job.id)).toBe(true);
    expect(store.classifyAndApplyCancellation(claim, 'corr_cancel')).toBe('cancelled');

    expect(store.getJob(job.id)?.state).toBe('cancelled');
    expect(store.getJob(job.id)?.error?.code).toBe('CANCELLED');
    expectGaplessEvents(store, job.id);
  });

  /**
   * AC 9. Once an artifact may exist, "cancelled" would be a lie the durable record then carries
   * forever. The attempt stopped, which is correct, but what it stopped *after* is unknown — so it
   * takes the same route a genuinely ambiguous side effect takes.
   */
  it('classifies cancellation after an external effect has started as uncertain, never cancelled', async () => {
    const clock = new FakeClock();
    const { store, job, claim } = await claimed(clock);
    store.checkpointWithLease(claim, 'before_asset_write', { callbackHash: 'a'.repeat(64) });
    expect(classifyCancellation('before_asset_write')).toBe('uncertain');

    store.requestCancellation(job.id, 'corr_cancel_late');
    expect(store.classifyAndApplyCancellation(claim, 'corr_cancel_late')).toBe('uncertain');

    const finished = store.getJob(job.id);
    expect(finished?.state, 'an ambiguous cancellation must not report as cancelled').not.toBe(
      'cancelled',
    );
    expect(finished?.state).toBe('manual_review');
    expect(store.listJobEvents(job.id, { limit: 100 }).map((event) => event.eventType)).toContain(
      'job_uncertain',
    );
    expectGaplessEvents(store, job.id);
  });

  /**
   * Clarification 1. The cancellation request must outlive the process. A user who asks to cancel
   * and then restarts the Studio before any worker observed the flag has still cancelled.
   */
  it('keeps a cancellation request across a restart', async () => {
    const clock = new FakeClock();
    const first = await claimed(clock);
    first.store.requestCancellation(first.job.id, 'corr_durable_cancel');
    const databasePath = path.join(first.root, 'echoo.sqlite');
    first.close();

    const reopened = new SqliteStore(databasePath, clock);
    cleanups.push(() => reopened.close());
    expect(
      reopened.isCancellationRequested(first.job.id),
      'the request must be read back from the database, not remembered',
    ).toBe(true);
    expect(reopened.getJob(first.job.id)?.cancelRequested).toBe(true);
  });

  // ---------------------------------------------------------------- Clarification 2

  /**
   * The sweep must be safe to run on every poll, which means running it twice over the same expiry
   * has to be indistinguishable from running it once. The fence closing in the same transaction as
   * the classification is what makes that true.
   */
  it.each([
    ['before_external', 'queued', 2],
    ['progress', 'uncertain', 1],
  ] as const)(
    'is idempotent when the same %s expiry is swept repeatedly',
    async (phase, expectedState, expectedAttempts) => {
      const clock = new FakeClock();
      const { store, job, claim } = await claimed(clock);
      if (phase === 'progress') store.checkpointWithLease(claim, 'progress', { progress: 35 });

      clock.advance(PAST_DEADLINE);
      expect(store.enforceDeadlines('corr_sweep_1')).toBe(1);
      const afterFirst = store.getJob(job.id);
      const eventsAfterFirst = store.listJobEvents(job.id, { limit: 100 });
      expect(afterFirst?.state).toBe(expectedState);
      expect(store.attemptHistory(job.id)).toHaveLength(expectedAttempts);

      for (const pass of [2, 3, 4]) {
        clock.advance(PAST_DEADLINE);
        expect(store.enforceDeadlines(`corr_sweep_${String(pass)}`)).toBe(0);
      }

      expect(store.getJob(job.id), 'repeated sweeps must change nothing').toEqual(afterFirst);
      expect(
        store.attemptHistory(job.id),
        'no second replacement attempt may be created',
      ).toHaveLength(expectedAttempts);
      expect(
        store.listJobEvents(job.id, { limit: 100 }),
        'no duplicate terminal event may be emitted',
      ).toEqual(eventsAfterFirst);
      expectGaplessEvents(store, job.id);
    },
  );

  // ---------------------------------------------------------------- KI-103

  /**
   * KI-103. Lease expiry and deadline expiry are different triggers that must reach the same
   * verdict about possible side effects.
   *
   * The lease here is deliberately **shorter** than the deadline, in the production ratio: a lease
   * is hundreds of milliseconds and renewed by heartbeat, while the deadline is 120 seconds, so in
   * practice the lease is what expires first. That is precisely the path that used to requeue a
   * worker hung after it may have reached outside.
   */
  describe('one safety classification for every untrusted-worker recovery', () => {
    const SHORT_LEASE = 500;

    async function claimedWithShortLease(clock: FakeClock) {
      const h = harness(clock);
      const project = await h.application.projectsCreate('Lease recovery project');
      const job = await h.application.fakeJobsEnqueue(kocFixture(project.id));
      const claim = h.store.claimNext('lease-worker', SHORT_LEASE, 'corr_claim');
      if (!claim) throw new Error('the seeded job must be claimable');
      expect(
        SHORT_LEASE,
        'the lease must expire well before the deadline, as it does in production',
      ).toBeLessThan(ACTION_ATTEMPT_DEADLINE_MILLISECONDS);
      return { ...h, job, claim };
    }

    /** The case that proves the old defect is dead. */
    it('routes a lease expiry at a progress checkpoint to uncertain with no new attempt', async () => {
      const clock = new FakeClock();
      const { store, job, claim } = await claimedWithShortLease(clock);
      store.checkpointWithLease(claim, 'progress', { progress: 35 });

      clock.advance(SHORT_LEASE + 1);
      // The deadline has not passed, so this is unambiguously the lease sweep deciding.
      expect(store.enforceDeadlines('corr_not_the_deadline')).toBe(0);
      expect(store.recoverExpired('corr_lease')).toBe(1);

      expect(store.getJob(job.id)?.state).toBe('uncertain');
      expect(store.getJob(job.id)?.error?.code).toBe('RECOVERY_CHECKPOINT_AMBIGUOUS');
      expect(
        store.attemptHistory(job.id),
        'a lease expiry after progress must not create a replacement attempt',
      ).toHaveLength(1);
      expect(queuedAttempts(store, job.id)).toHaveLength(0);
      expect(store.claimNext('anyone', SHORT_LEASE, 'corr_none')).toBeNull();
      expectGaplessEvents(store, job.id);
    });

    /** Positive control: the safe phases still requeue on lease expiry exactly as before. */
    it.each([['before_external'], ['prepared']] as const)(
      'still requeues a lease expiry at the %s checkpoint',
      async (phase) => {
        const clock = new FakeClock();
        const { store, job, claim } = await claimedWithShortLease(clock);
        if (phase === 'prepared') store.checkpointWithLease(claim, 'prepared', {});

        clock.advance(SHORT_LEASE + 1);
        expect(store.recoverExpired('corr_lease_safe')).toBe(1);

        expect(store.getJob(job.id)?.state).toBe('queued');
        const attempts = store.attemptHistory(job.id);
        expect(attempts).toHaveLength(2);
        expect(attempts[1]?.attemptNumber).toBe((attempts[0]?.attemptNumber ?? 0) + 1);
        expect(attempts[1]?.retryOfRunId).toBe(attempts[0]?.runId);
        expect(queuedAttempts(store, job.id)).toHaveLength(1);
        expectGaplessEvents(store, job.id);
      },
    );

    it('fails closed on an unknown checkpoint phase when the lease expires', async () => {
      const clock = new FakeClock();
      const { store, job, claim } = await claimedWithShortLease(clock);
      store.checkpointWithLease(claim, 'provider_submit_pending', {});

      clock.advance(SHORT_LEASE + 1);
      expect(store.recoverExpired('corr_lease_unknown')).toBe(1);

      expect(store.getJob(job.id)?.state).toBe('uncertain');
      expect(store.attemptHistory(job.id)).toHaveLength(1);
    });

    /**
     * Both triggers, same phase, same verdict. Stated as one assertion so a future change that
     * reintroduces a second phase list has to fail here rather than only in one of the two suites.
     */
    it('reaches the same verdict for every phase whichever trigger fires', () => {
      for (const phase of [
        'prepared',
        'before_external',
        'progress',
        'before_asset_write',
        'external_side_effect_started',
        'duplicate_callback_ignored',
        'provider_submit_pending',
        null,
      ]) {
        expect(classifyDeadlineExpiry(phase), `phase ${String(phase)}`).toBe(
          phase === 'prepared' || phase === 'before_external' ? 'requeue' : 'uncertain',
        );
      }
    });
  });

  // ---------------------------------------------------------------- Cancellation fails closed

  describe('cancellation classification fails closed', () => {
    /**
     * The direction of the classifier, not the phases in it. A denylist would answer "is this one
     * of the bad phases I already know about?", so an M04 adapter adding `provider_submit_pending`
     * would get a clean `cancelled` — a tidy, wrong answer with nothing raising an alarm.
     */
    it('classifies an unknown phase as uncertain rather than cleanly cancelled', () => {
      for (const phase of ['provider_submit_pending', 'anything_a_later_adapter_adds', null]) {
        expect(classifyCancellation(phase), `phase ${String(phase)}`).toBe('uncertain');
      }
    });

    /**
     * Negative control for the direction: a denylist built from the phases that are *not* cleanly
     * cancellable today would pass every existing-phase case below and still answer `cancelled` for
     * the unknown one. Running both over the same inputs shows the allowlist is what rejects it.
     */
    it('shows a denylist would have answered cancelled for the same unknown phase', () => {
      const denylist = ['before_asset_write', 'external_side_effect_started'];
      const asDenylist = (phase: string | null) =>
        denylist.includes(phase ?? '') ? 'uncertain' : 'cancelled';

      expect(asDenylist('provider_submit_pending')).toBe('cancelled');
      expect(classifyCancellation('provider_submit_pending')).toBe('uncertain');

      // And the two agree on every phase that exists today except the one noted below, so the
      // difference really is confined to the default direction.
      for (const phase of ['prepared', 'before_external', 'progress']) {
        expect(asDenylist(phase), phase).toBe(classifyCancellation(phase));
      }
    });

    /**
     * Every phase the runtime actually writes today, pinned.
     *
     * One outcome genuinely changes, and it is a fix rather than a regression:
     * `duplicate_callback_ignored` is only ever written from inside the callback loop, after at
     * least one `before_asset_write`, so it can be the last checkpoint while an artifact already
     * exists. The old denylist called that a clean cancellation. It never was.
     */
    it.each([
      ['prepared', 'cancelled'],
      ['before_external', 'cancelled'],
      ['progress', 'cancelled'],
      ['before_asset_write', 'uncertain'],
      ['external_side_effect_started', 'uncertain'],
      ['duplicate_callback_ignored', 'uncertain'],
    ] as const)('classifies the existing phase %s as %s', (phase, expected) => {
      expect(classifyCancellation(phase)).toBe(expected);
    });

    /**
     * `progress` stays cleanly cancellable, and acceptance criterion 9 still holds, because the
     * worker writes `before_asset_write` before it touches the asset store. A live worker stopping
     * at a checkpoint it chose is a trustworthy witness; an expiry has no witness at all. The two
     * classifiers differ by exactly this one phase and nothing else.
     */
    it('differs from expiry by exactly the progress phase', () => {
      const phases = [
        'prepared',
        'before_external',
        'progress',
        'before_asset_write',
        'external_side_effect_started',
        'duplicate_callback_ignored',
        'provider_submit_pending',
      ];
      const disagreeing = phases.filter(
        (phase) =>
          (classifyDeadlineExpiry(phase) === 'requeue') !==
          (classifyCancellation(phase) === 'cancelled'),
      );
      expect(disagreeing).toEqual(['progress']);
    });
  });

  // ---------------------------------------------------------------- End to end

  /**
   * The whole mechanism through the real worker rather than direct store calls: the sweep runs
   * inside `processOne`, so a hung attempt is detected by the ordinary poll loop with nothing
   * timing itself.
   */
  it('detects and classifies a hung attempt from the ordinary worker poll', async () => {
    const clock = new FakeClock();
    const { root, store, job, claim } = await claimed(clock);
    store.checkpointWithLease(claim, 'progress', { progress: 35 });
    clock.advance(PAST_DEADLINE);

    const worker = new FakeWorker(
      store,
      new ManagedAssetStore(path.join(root, 'assets')),
      new DeterministicFakeAdapter({ stepDelayMilliseconds: 0 }),
      { owner: 'polling-worker', leaseMilliseconds: LEASE_MILLISECONDS },
    );
    await worker.processOne();

    expect(store.getJob(job.id)?.state).toBe('uncertain');
    expect(store.attemptHistory(job.id)).toHaveLength(1);
    expect(store.attemptFencingForTesting(job.id)[0]?.fenceState).toBe(
      ATTEMPT_FENCE_DEADLINE_EXCEEDED,
    );

    // The worker that was running the fenced attempt reports its result late and is refused rather
    // than crashing the poll loop.
    const late = () => store.transitionWithLease(claim, 'succeeded', 'corr_late');
    expect(late).toThrow(PersistenceError);
    expect(store.getJob(job.id)?.state).toBe('uncertain');
  });
});
