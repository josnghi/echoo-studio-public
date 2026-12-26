import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { DeterministicFakeAdapter } from '../../packages/adapters/src/index';
import type { FakeExecutionResult } from '../../packages/adapters/src/index';
import { EchooApplication } from '../../packages/application/src/index';
import { ManagedAssetStore } from '../../packages/asset-store/src/index';
import {
  ACTION_ATTEMPT_DEADLINE_MILLISECONDS,
  ADAPTER_DEFINITE_FAILURE,
  ADAPTER_DEFINITE_SUCCESS,
  ADAPTER_UNCERTAIN,
  deriveIdempotencyKey,
  IDEMPOTENCY_DIGEST_MISMATCH,
  IDEMPOTENT_REQUEST_NOT_REPLAYABLE,
  REQUEST_FAILED,
  REQUEST_IN_FLIGHT,
  REQUEST_SUCCEEDED,
  PersistenceConflictError,
  REQUEST_UNCERTAIN,
} from '../../packages/contracts/src/index';
import { SqliteStore } from '../../packages/persistence/src/index';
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

const LEASE_MILLISECONDS = ACTION_ATTEMPT_DEADLINE_MILLISECONDS * 4;

/** Counts adapter invocations, so "the adapter was never called" is an assertion and not a hope. */
class CountingAdapter extends DeterministicFakeAdapter {
  public calls = 0;
  public override async execute(
    ...args: Parameters<DeterministicFakeAdapter['execute']>
  ): Promise<FakeExecutionResult> {
    this.calls += 1;
    return super.execute(...args);
  }
}

/**
 * M03C. Client-request idempotency (KI-077).
 *
 * `action_attempts.idempotency_key` existed from migration 001 and nothing ever consulted it. It
 * was a string recorded beside the work, not a ledger, and it was derived from content, so two
 * enqueues of the same workflow collided on one key across two different jobs. With a fake adapter
 * that is invisible; with a real provider a legitimate retry submits the same request twice and the
 * user pays twice for one video.
 *
 * The invariants these tests pin:
 *
 *   * the key belongs to the work, not the attempt, and never depends on `attemptNumber`;
 *   * key and digest are two independent identities, so "same request, different payload" is a
 *     representable state and a hard refusal rather than a silent choice;
 *   * the ledger row and the pre-external checkpoint commit together or not at all;
 *   * a row that may already have produced an effect is a wall, and is never swept away.
 */
describe('client-request idempotency ledger', () => {
  const cleanups: Array<() => void> = [];
  afterEach(() => {
    for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  });

  function temporaryRoot(): string {
    const root = mkdtempSync(path.join(tmpdir(), 'echoo-idempotency-'));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    return root;
  }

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

  async function claimed(clock: FakeClock, scenario: Parameters<typeof kocFixture>[1] = 'success') {
    const h = harness(clock);
    const project = await h.application.projectsCreate('Idempotency project');
    const job = await h.application.fakeJobsEnqueue(kocFixture(project.id, scenario));
    const claim = h.store.claimNext('idempotency-worker', LEASE_MILLISECONDS, 'corr_claim');
    if (!claim) throw new Error('the seeded job must be claimable');
    return { ...h, project, job, claim };
  }

  function workerFor(store: SqliteStore, root: string) {
    const adapter = new CountingAdapter({ stepDelayMilliseconds: 0 });
    return {
      adapter,
      worker: new FakeWorker(store, new ManagedAssetStore(path.join(root, 'assets')), adapter, {
        owner: 'idempotency-worker',
        leaseMilliseconds: LEASE_MILLISECONDS,
      }),
    };
  }

  function expectGaplessEvents(store: SqliteStore, jobId: string): void {
    const ordered = store
      .listJobEvents(jobId, { limit: 200 })
      .map((event) => event.sequence)
      .sort((left, right) => left - right);
    expect(ordered).toEqual(Array.from({ length: ordered.length }, (_, index) => index + 1));
  }

  // ---------------------------------------------------------------- AC 1

  it('applies migration 010 in place exactly once and preserves existing rows', async () => {
    const clock = new FakeClock();
    const { store } = harness(clock);
    expect(store.migrationVersions()).toEqual(currentMigrationVersions);

    const root = temporaryRoot();
    const databasePath = path.join(root, 'legacy.sqlite');
    const upTo009 = path.join(root, 'migrations-001-009');
    mkdirSync(upTo009);
    for (const name of readdirSync(canonicalMigrations).filter(
      (file) => Number(file.slice(0, 3)) <= 9,
    )) {
      copyFileSync(path.join(canonicalMigrations, name), path.join(upTo009, name));
    }

    const legacy = new SqliteStore(databasePath, clock, { migrationsDirectory: upTo009 });
    expect(legacy.migrationVersions()).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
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
    expect(upgraded.migrationVersions().filter((version) => version === 10)).toHaveLength(1);
    expect(upgraded.getProject(project.id)?.name).toBe('Pre-existing project');
    expect(upgraded.getJob(job.jobId)?.state, 'rows written before the upgrade must survive').toBe(
      'queued',
    );
    // A job enqueued before the ledger existed has no ledger row invented for it.
    expect(upgraded.requestLedgerForTesting(job.jobId)).toEqual([]);
    upgraded.close();

    const reopened = new SqliteStore(databasePath, clock, {
      migrationsDirectory: canonicalMigrations,
    });
    cleanups.push(() => reopened.close());
    expect(reopened.migrationVersions(), 'migration 010 must not reapply').toEqual(
      currentMigrationVersions,
    );
    expect(reopened.getProject(project.id)?.name).toBe('Pre-existing project');
  });

  // ---------------------------------------------------------------- AC 2

  /**
   * **The most important criterion.** The key must identify the work, not the try.
   *
   * If the derivation ever grew an `attemptNumber` term, the whole mechanism would invert: every
   * retry would look like new work and the ledger would wave it straight through to the provider.
   */
  it('derives the same key for every attempt at the same work', async () => {
    const clock = new FakeClock();
    const { root, store, job } = await claimed(clock, 'crash_interruption');
    const { worker } = workerFor(store, root);

    // Attempt 1 crashes before touching anything; recovery creates attempt 2, then attempt 3.
    for (let pass = 0; pass < 2; pass += 1) {
      await worker.processOne();
      clock.advance(LEASE_MILLISECONDS + 1);
      store.recoverExpired(`corr_recover_${String(pass)}`);
    }

    const attempts = store.attemptHistory(job.id);
    expect(attempts.length, 'the job must have produced more than one attempt').toBeGreaterThan(1);
    expect(attempts.map((attempt) => attempt.attemptNumber)).toEqual([1, 2, 3]);
    expect(
      new Set(attempts.map((attempt) => attempt.idempotencyKey)).size,
      'every attempt at one logical request carries one key',
    ).toBe(1);

    // And that key is the one the derivation produces from durable identity alone — no attempt
    // number anywhere in it.
    const scope = kocFixture(job.projectId).graph.nodes.at(-1)?.id ?? '';
    const expected = deriveIdempotencyKey({ jobId: job.id, scope });
    expect(attempts[0]?.idempotencyKey).toBe(expected);
    expect(expected).not.toMatch(/[123]$/u);
    for (const attempt of attempts) expect(attempt.idempotencyKey).toBe(expected);
  });

  /**
   * The derivation is a pure function of durable identity. Called twice with the same inputs it
   * gives the same answer, and it is content-independent **by design**: folding the payload in
   * would make a changed payload silently become a second request, which is the duplicate the
   * ledger exists to prevent. Content identity lives in the digest instead — see the digest
   * mismatch test below, which is the sharp version of this control.
   */
  it('depends on job and scope only, and different work yields different keys', async () => {
    const clock = new FakeClock();
    const { application } = harness(clock);
    const project = await application.projectsCreate('Key derivation project');
    const first = await application.fakeJobsEnqueue(kocFixture(project.id));
    const second = await application.fakeJobsEnqueue({
      ...kocFixture(project.id),
      workflowId: 'workflow_second',
      name: 'A different compiled workflow',
    });

    expect(deriveIdempotencyKey({ jobId: 'job_a', scope: 'node_x' })).toBe(
      deriveIdempotencyKey({ jobId: 'job_a', scope: 'node_x' }),
    );
    expect(deriveIdempotencyKey({ jobId: 'job_a', scope: 'node_x' })).not.toBe(
      deriveIdempotencyKey({ jobId: 'job_b', scope: 'node_x' }),
    );
    expect(deriveIdempotencyKey({ jobId: 'job_a', scope: 'node_x' })).not.toBe(
      deriveIdempotencyKey({ jobId: 'job_a', scope: 'node_y' }),
    );

    // Two separate enqueues are two separate units of work and must never share a key. The old
    // content-derived key gave both of these the same `fake:${inputHash}`.
    const keyOf = (jobId: string) =>
      clock && deriveIdempotencyKey({ jobId, scope: 'fake_artifact_node' });
    expect(keyOf(first.id)).not.toBe(keyOf(second.id));
  });

  // ---------------------------------------------------------------- AC 3

  /**
   * The ledger row and the pre-external checkpoint are one durable fact. Recording the request
   * after the external call would not be a ledger at all: the window it exists to close is exactly
   * the one where the call happened and nothing durable knows it.
   *
   * The fault is injected at the database, with a trigger that aborts any insert into the ledger —
   * a real write failure rather than a stubbed method.
   */
  it('makes no external call and leaves no checkpoint when the ledger write fails', async () => {
    const clock = new FakeClock();
    const { root, store, job, claim } = await claimed(clock);
    const { adapter, worker } = workerFor(store, root);
    const checkpointsBefore = store.checkpointPhases(job.id).length;

    const saboteur = new DatabaseSync(store.databasePathForTesting());
    saboteur.exec(
      `CREATE TRIGGER refuse_ledger BEFORE INSERT ON request_ledger
         BEGIN SELECT RAISE(ABORT, 'injected ledger failure'); END`,
    );

    expect(() => store.beginExternalRequest(claim, claim.inputHash, 'corr_fail')).toThrow();
    expect(adapter.calls, 'the adapter must not run when the request cannot be recorded').toBe(0);
    expect(
      store.checkpointPhases(job.id).length,
      'the checkpoint must roll back with the ledger write',
    ).toBe(checkpointsBefore);
    expect(store.requestLedgerForTesting(job.id)).toEqual([]);

    // Positive control: with the fault removed, the same call commits both.
    saboteur.exec('DROP TRIGGER refuse_ledger');
    saboteur.close();
    expect(store.beginExternalRequest(claim, claim.inputHash, 'corr_ok').decision).toBe('execute');
    expect(store.checkpointPhases(job.id).length).toBe(checkpointsBefore + 1);
    expect(store.checkpointPhases(job.id).at(-1)).toBe('before_external');
    expect(store.requestLedgerForTesting(job.id)).toHaveLength(1);

    await worker.processOne();
    expectGaplessEvents(store, job.id);
  });

  // ---------------------------------------------------------------- AC 4

  it('replays a recorded result without calling the adapter a second time', async () => {
    const clock = new FakeClock();
    const { root, store, job, claim } = await claimed(clock);
    const { adapter } = workerFor(store, root);

    // First execution, driven through the same sequence the worker drives: consult the ledger,
    // run the adapter, record what it produced.
    expect(store.beginExternalRequest(claim, claim.inputHash, 'corr_first').decision).toBe(
      'execute',
    );
    await adapter.execute(
      claim,
      () => undefined,
      () => false,
    );
    expect(adapter.calls, 'the first execution runs the adapter exactly once').toBe(1);
    store.completeExternalRequest(claim, ADAPTER_DEFINITE_SUCCESS, 'asset_recorded', 'corr_settle');

    const ledger = store.requestLedgerForTesting(job.id);
    expect(ledger).toHaveLength(1);
    expect(ledger[0]?.state).toBe(REQUEST_SUCCEEDED);
    expect(ledger[0]?.resultRef, 'a settled request records what it produced').toBe(
      'asset_recorded',
    );

    // The same logical request arrives again. It must be answered from the ledger.
    const decision = store.beginExternalRequest(claim, claim.inputHash, 'corr_replay');
    expect(decision.decision).toBe('replay');
    expect(decision.decision === 'replay' && decision.resultRef).toBe('asset_recorded');
    expect(adapter.calls, 'a replay must never reach the adapter').toBe(1);

    // And the ledger still holds exactly one row for the request: a replay records nothing new.
    expect(store.requestLedgerForTesting(job.id)).toEqual(ledger);
    expectGaplessEvents(store, job.id);
  });

  /**
   * The replay decision through the real worker rather than the store API: a replacement attempt
   * exists, the logical request does not change, and the adapter must stay untouched.
   */
  it('completes a replacement attempt from the ledger without running the adapter', async () => {
    const clock = new FakeClock();
    const { root, store, job, claim } = await claimed(clock);
    store.beginExternalRequest(claim, claim.inputHash, 'corr_seed');
    store.completeExternalRequest(claim, ADAPTER_DEFINITE_SUCCESS, 'asset_recorded', 'corr_settle');

    store.scheduleRetry(claim, 'corr_retry', {
      code: 'FAKE_RETRYABLE',
      category: 'worker',
      message: 'Injected retryable failure before fake side effect',
      retryable: true,
    });
    expect(store.getJob(job.id)?.state).toBe('queued');
    expect(store.attemptHistory(job.id)).toHaveLength(2);

    const { adapter, worker } = workerFor(store, root);
    await worker.processOne();

    expect(store.getJob(job.id)?.state).toBe('succeeded');
    expect(adapter.calls, 'the replacement attempt must be answered from the ledger').toBe(0);
    expect(store.requestLedgerForTesting(job.id)[0]?.state).toBe(REQUEST_SUCCEEDED);
    expectGaplessEvents(store, job.id);
  });

  /** The ordinary end-to-end path: one run, one adapter call, one settled ledger row. */
  it('records and settles the request across a normal worker run', async () => {
    const clock = new FakeClock();
    const h = harness(clock);
    const project = await h.application.projectsCreate('Normal run project');
    const job = await h.application.fakeJobsEnqueue(kocFixture(project.id));
    const { adapter, worker } = workerFor(h.store, h.root);

    await worker.processOne();

    expect(h.store.getJob(job.id)?.state).toBe('succeeded');
    expect(adapter.calls).toBe(1);
    const ledger = h.store.requestLedgerForTesting(job.id);
    expect(ledger).toHaveLength(1);
    expect(ledger[0]?.state).toBe(REQUEST_SUCCEEDED);
    expect(ledger[0]?.requestDigest).toBe(h.store.getJob(job.id)?.inputHash);
    expectGaplessEvents(h.store, job.id);
  });

  // ---------------------------------------------------------------- AC 5

  /**
   * Same key, different payload. The key identifies the logical request and the digest identifies
   * what is being sent for it, so this state is representable — which is the point of keeping them
   * independent. Both silent options are worse than failing: returning the first result answers a
   * question nobody asked, and executing the new payload under the existing key creates the
   * duplicate the ledger exists to prevent.
   */
  it('refuses a mismatched request digest and leaves the ledger row untouched', async () => {
    const clock = new FakeClock();
    const { root, store, job, claim } = await claimed(clock);
    const { adapter } = workerFor(store, root);

    expect(store.beginExternalRequest(claim, claim.inputHash, 'corr_first').decision).toBe(
      'execute',
    );
    const before = store.requestLedgerForTesting(job.id);
    const checkpointsBefore = store.checkpointPhases(job.id).length;

    try {
      store.beginExternalRequest(claim, 'a-different-compiled-payload', 'corr_mismatch');
      throw new Error('a mismatched digest must be refused');
    } catch (error) {
      expect(error).toBeInstanceOf(PersistenceConflictError);
      expect((error as PersistenceConflictError).code).toBe(IDEMPOTENCY_DIGEST_MISMATCH);
    }

    expect(adapter.calls, 'a refused request must not execute').toBe(0);
    expect(store.requestLedgerForTesting(job.id), 'the ledger row must be unchanged').toEqual(
      before,
    );
    expect(
      store.checkpointPhases(job.id).length,
      'the refusal rolls back its own checkpoint too',
    ).toBe(checkpointsBefore);

    // Positive control: the same key with the digest it was recorded under is accepted.
    expect(store.beginExternalRequest(claim, claim.inputHash, 'corr_same').decision).toBe(
      'blocked',
    );
    expectGaplessEvents(store, job.id);
  });

  // ---------------------------------------------------------------- AC 6

  /**
   * `in_flight` and `uncertain` are walls.
   *
   * These are exercised through the real decision point rather than an end-to-end retry, because
   * the two mechanisms compose so that the wall is not reachable that way: a safe recovery releases
   * the request before a replacement attempt runs, and an unsafe one seals the row *and* creates no
   * replacement attempt. Not being able to walk into the wall by accident is the desired property;
   * the wall still has to exist for the paths a later milestone will add.
   */
  it.each([
    [REQUEST_IN_FLIGHT, undefined, 'blocked'],
    [REQUEST_UNCERTAIN, ADAPTER_UNCERTAIN, 'blocked'],
    [REQUEST_FAILED, ADAPTER_DEFINITE_FAILURE, 'execute'],
    [REQUEST_SUCCEEDED, ADAPTER_DEFINITE_SUCCESS, 'replay'],
  ] as const)('answers %s with %s', async (state, observed, expected) => {
    const clock = new FakeClock();
    const { store, job, claim } = await claimed(clock);
    expect(store.beginExternalRequest(claim, claim.inputHash, 'corr_seed').decision).toBe(
      'execute',
    );
    if (observed !== undefined) {
      store.completeExternalRequest(
        claim,
        observed,
        observed === ADAPTER_DEFINITE_SUCCESS ? 'asset_recorded' : null,
        'corr_settle',
      );
    }
    expect(store.requestLedgerForTesting(job.id)[0]?.state).toBe(state);

    const decision = store.beginExternalRequest(claim, claim.inputHash, 'corr_decide');
    expect(decision.decision).toBe(expected);
    if (decision.decision === 'blocked') expect(decision.state).toBe(state);
    expectGaplessEvents(store, job.id);
  });

  /** The blocked decision routes the job to a person, never back to the adapter. */
  it('sends a blocked request to manual review instead of the adapter', async () => {
    const clock = new FakeClock();
    const { root, store, job, claim } = await claimed(clock);
    store.beginExternalRequest(claim, claim.inputHash, 'corr_seed');
    store.completeExternalRequest(claim, ADAPTER_UNCERTAIN, null, 'corr_seal');

    // A replacement attempt is created for the same job, which is the situation the wall exists
    // for: the attempt is new, the logical request is not. `scheduleRetry` does not touch a sealed
    // row, so the seal is still standing when the replacement runs.
    store.scheduleRetry(claim, 'corr_retry', {
      code: 'FAKE_RETRYABLE',
      category: 'worker',
      message: 'Injected retryable failure before fake side effect',
      retryable: true,
    });
    expect(store.getJob(job.id)?.state).toBe('queued');

    const { adapter, worker } = workerFor(store, root);
    await worker.processOne();

    expect(store.getJob(job.id)?.state).toBe('manual_review');
    expect(store.getJob(job.id)?.error?.code).toBe(IDEMPOTENT_REQUEST_NOT_REPLAYABLE);
    expect(adapter.calls, 'a sealed request must never reach the adapter').toBe(0);
    expect(store.requestLedgerForTesting(job.id)[0]?.state).toBe(REQUEST_UNCERTAIN);
    expectGaplessEvents(store, job.id);
  });

  // ---------------------------------------------------------------- AC 7

  it('keeps the ledger across a restart and still deduplicates afterwards', async () => {
    const clock = new FakeClock();
    const first = await claimed(clock);
    first.store.beginExternalRequest(first.claim, first.claim.inputHash, 'corr_seed');
    first.store.completeExternalRequest(
      first.claim,
      ADAPTER_DEFINITE_SUCCESS,
      'asset_x',
      'corr_settle',
    );
    const recorded = first.store.requestLedgerForTesting(first.job.id);
    const databasePath = path.join(first.root, 'echoo.sqlite');
    first.close();

    const reopened = new SqliteStore(databasePath, clock);
    cleanups.push(() => reopened.close());
    expect(
      reopened.requestLedgerForTesting(first.job.id),
      'the ledger must be read back from the database, not remembered',
    ).toEqual(recorded);

    const decision = reopened.beginExternalRequest(
      first.claim,
      first.claim.inputHash,
      'corr_after_restart',
    );
    expect(decision.decision).toBe('replay');
    expect(decision.decision === 'replay' && decision.resultRef).toBe('asset_x');
  });

  // ---------------------------------------------------------------- AC 8

  /**
   * An `uncertain` row is the only evidence a side effect may exist. Deleting it converts "we do
   * not know whether the user was charged" into "there is no record of a charge", which reads like
   * safety and is its opposite.
   */
  it('never lets a sweep remove an uncertain ledger row', async () => {
    const clock = new FakeClock();
    const { store, job, claim } = await claimed(clock);
    store.beginExternalRequest(claim, claim.inputHash, 'corr_seed');
    store.checkpointWithLease(claim, 'progress', { progress: 35 });

    clock.advance(ACTION_ATTEMPT_DEADLINE_MILLISECONDS + 1);
    expect(store.enforceDeadlines('corr_seal')).toBe(1);
    const sealed = store.requestLedgerForTesting(job.id);
    expect(sealed).toHaveLength(1);
    expect(sealed[0]?.state, 'an unsafe recovery seals the request').toBe(REQUEST_UNCERTAIN);

    for (const pass of [1, 2, 3]) {
      clock.advance(ACTION_ATTEMPT_DEADLINE_MILLISECONDS + 1);
      store.enforceDeadlines(`corr_sweep_${String(pass)}`);
      store.recoverExpired(`corr_lease_sweep_${String(pass)}`);
    }
    expect(
      store.requestLedgerForTesting(job.id),
      'no sweep may remove or alter an uncertain row',
    ).toEqual(sealed);
    expectGaplessEvents(store, job.id);
  });

  /**
   * Positive control for the sweep: a request a safe recovery proved never went outside **is**
   * released, so the replacement attempt can run it. Without this the test above would pass just as
   * well if nothing were ever released.
   */
  it('releases an in-flight request when recovery proves nothing went outside', async () => {
    const clock = new FakeClock();
    const { store, job, claim } = await claimed(clock);
    store.beginExternalRequest(claim, claim.inputHash, 'corr_seed');
    expect(store.requestLedgerForTesting(job.id)[0]?.state).toBe(REQUEST_IN_FLIGHT);

    // Last checkpoint is `before_external`, which proves the external call never started.
    clock.advance(ACTION_ATTEMPT_DEADLINE_MILLISECONDS + 1);
    expect(store.enforceDeadlines('corr_release')).toBe(1);

    expect(store.getJob(job.id)?.state).toBe('queued');
    expect(
      store.requestLedgerForTesting(job.id),
      'a released request leaves no row blocking the replacement attempt',
    ).toEqual([]);

    const next = store.claimNext('replacement', LEASE_MILLISECONDS, 'corr_reclaim');
    expect(next).not.toBeNull();
    expect(store.beginExternalRequest(next!, next!.inputHash, 'corr_run').decision).toBe('execute');
    expectGaplessEvents(store, job.id);
  });
});
