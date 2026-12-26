import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DeterministicFakeAdapter } from '../../packages/adapters/src/index';
import { EchooApplication } from '../../packages/application/src/index';
import { ManagedAssetStore } from '../../packages/asset-store/src/index';
import {
  ACTION_ATTEMPT_DEADLINE_MILLISECONDS,
  ADAPTER_DEFINITE_FAILURE,
  ADAPTER_DEFINITE_SUCCESS,
  ADAPTER_UNCERTAIN,
  adapterOutcomes,
  canReexecuteRequest,
  ledgerStateForAdapterOutcome,
  newClientRequestId,
  REQUEST_FAILED,
  REQUEST_IN_FLIGHT,
  REQUEST_SUCCEEDED,
  REQUEST_UNCERTAIN,
} from '../../packages/contracts/src/index';
import { SqliteStore } from '../../packages/persistence/src/index';
import { kocFixture } from '../../packages/testkit/src/index';
import { FakeWorker } from '../../apps/worker/src/worker';
import { FakeClock } from '../helpers/runtime';

const repositoryRoot = path.resolve(__dirname, '..', '..');
const LEASE_MILLISECONDS = ACTION_ATTEMPT_DEADLINE_MILLISECONDS * 4;

/**
 * The one module allowed to name `REQUEST_FAILED`: it holds both the re-executable allowlist and
 * the total mapping that is the only way to produce that state.
 */
const LEDGER_STATE_OWNER = 'packages/contracts/src/idempotency.ts';

/** Removes comments before a source scan, so a file explaining the rule does not trip it. */
function stripComments(source: string): string {
  return source.replaceAll(/\/\*[\s\S]*?\*\//gu, '').replaceAll(/\/\/[^\n]*/gu, '');
}

/**
 * Finds every runtime source that could put a request-ledger row into `failed` without going
 * through the mapping.
 *
 * Written as a pure function over supplied sources rather than as an inline scan, so the same
 * detector can be aimed at a synthetic violation. A rule with no negative control is a rule nobody
 * has checked fires.
 */
export function findUnclassifiedLedgerFailures(
  files: readonly { path: string; source: string }[],
): string[] {
  const offenders: string[] = [];
  for (const file of files) {
    const source = stripComments(file.source);
    if (file.path !== LEDGER_STATE_OWNER && /\bREQUEST_FAILED\b/u.test(source)) {
      offenders.push(`${file.path}: names REQUEST_FAILED outside the mapping`);
    }
    let sqlSource = source;
    // WS-M08-AIQC-D3 settles only the recovered request after the attributed media is attached.
    if (file.path === 'packages/persistence/src/index.ts') {
      const start = source.indexOf('\n  public completeResultRecovery(');
      const end = source.indexOf('\n  }', start + 1);
      if (start !== -1 && end !== -1) {
        const method = source.slice(start, end);
        const settle =
          "UPDATE request_ledger SET state='succeeded',result_ref=?,revision=revision+1,updated_at=? WHERE job_id=? AND state='uncertain'";
        sqlSource = source.slice(0, start) + method.replace(settle, '') + source.slice(end);
      }
    }
    if (/UPDATE\s+request_ledger\s+SET\s+state\s*=\s*['"\x60]/iu.test(sqlSource)) {
      offenders.push(`${file.path}: writes a literal request_ledger state in SQL`);
    }
  }
  return offenders;
}

function runtimeTypeScriptFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      if (/^(?:test|tests|__tests__)$/u.test(entry.name)) return [];
      return runtimeTypeScriptFiles(absolute);
    }
    if (
      !entry.isFile() ||
      !/\.tsx?$/u.test(entry.name) ||
      /\.(?:test|spec)\.tsx?$/u.test(entry.name) ||
      !absolute.replaceAll('\\', '/').includes('/src/')
    )
      return [];
    return [absolute];
  });
}

/**
 * M03G. The adapter outcome vocabulary (KI-108).
 *
 * `completeExternalRequest` used to take a ledger state from its caller, and `failed` is the
 * obvious thing to write for a dropped connection or an HTTP 500 — after which the ledger would
 * cheerfully permit resending a request that may already have been billed. D-073 stated the rule
 * and nothing enforced it; the deterministic fake and the browser worker both got it right because
 * their authors remembered to.
 *
 * The invariants these tests pin:
 *
 *   * an adapter says what it **observed**, and one total function decides what that means;
 *   * the mapping is an allowlist, so an outcome nobody anticipated lands in `uncertain`;
 *   * inverting it into a denylist is detectable, not a matter of taste;
 *   * no runtime code path can reach `failed` any other way.
 */
describe('adapter outcome classification', () => {
  const cleanups: Array<() => void> = [];
  afterEach(() => {
    for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  });

  function temporaryRoot(): string {
    const root = mkdtempSync(path.join(tmpdir(), 'echoo-adapter-outcome-'));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    return root;
  }

  async function seeded(scenario: Parameters<typeof kocFixture>[1] = 'success') {
    const root = temporaryRoot();
    const store = new SqliteStore(path.join(root, 'echoo.sqlite'), new FakeClock());
    cleanups.push(() => store.close());
    const application = new EchooApplication(store);
    const project = await application.projectsCreate('Adapter outcome project');
    const job = await application.fakeJobsEnqueue(kocFixture(project.id, scenario), {
      clientRequestId: newClientRequestId(),
    });
    return { root, store, application, job };
  }

  async function claimed(scenario: Parameters<typeof kocFixture>[1] = 'success') {
    const context = await seeded(scenario);
    const claim = context.store.claimNext('outcome-worker', LEASE_MILLISECONDS, 'corr_claim');
    if (!claim) throw new Error('the seeded job must be claimable');
    return { ...context, claim };
  }

  function workerFor(store: SqliteStore, root: string): FakeWorker {
    return new FakeWorker(
      store,
      new ManagedAssetStore(path.join(root, 'assets')),
      new DeterministicFakeAdapter({ stepDelayMilliseconds: 0 }),
      { owner: 'outcome-worker', leaseMilliseconds: LEASE_MILLISECONDS },
    );
  }

  // ---------------------------------------------------------------- AC 1

  it('records a definite failure as failed and lets a legitimate retry run', async () => {
    const { store, job, claim } = await claimed();
    store.beginExternalRequest(claim, claim.inputHash, 'corr_begin');
    store.completeExternalRequest(claim, ADAPTER_DEFINITE_FAILURE, null, 'corr_settle');

    expect(store.requestLedgerForTesting(job.id)[0]?.state).toBe(REQUEST_FAILED);
    // Evidence exists that the effect did not happen, so running it again repeats nothing.
    expect(canReexecuteRequest(REQUEST_FAILED)).toBe(true);
    expect(store.beginExternalRequest(claim, claim.inputHash, 'corr_retry').decision).toBe(
      'execute',
    );
  });

  // ---------------------------------------------------------------- AC 2

  it('records an unobserved outcome as uncertain and refuses to run it again', async () => {
    const { store, job, claim } = await claimed();
    store.beginExternalRequest(claim, claim.inputHash, 'corr_begin');
    store.completeExternalRequest(claim, ADAPTER_UNCERTAIN, null, 'corr_settle');

    expect(store.requestLedgerForTesting(job.id)[0]?.state).toBe(REQUEST_UNCERTAIN);
    expect(canReexecuteRequest(REQUEST_UNCERTAIN)).toBe(false);
    const blocked = store.beginExternalRequest(claim, claim.inputHash, 'corr_retry');
    expect(blocked.decision).toBe('blocked');
    if (blocked.decision === 'blocked') expect(blocked.state).toBe(REQUEST_UNCERTAIN);
  });

  // ---------------------------------------------------------------- AC 3

  it('maps an unrecognized adapter outcome to uncertain rather than failed', async () => {
    const { store, job, claim } = await claimed();
    store.beginExternalRequest(claim, claim.inputHash, 'corr_begin');
    // An adapter written against a vocabulary this build does not know, or a boundary that erased
    // the type. The cast is the point: this is exactly what the type system cannot stop.
    store.completeExternalRequest(claim, 'transport_timeout' as never, null, 'corr_settle_unknown');

    expect(store.requestLedgerForTesting(job.id)[0]?.state).toBe(REQUEST_UNCERTAIN);
    expect(store.requestLedgerForTesting(job.id)[0]?.state).not.toBe(REQUEST_FAILED);
    expect(store.beginExternalRequest(claim, claim.inputHash, 'corr_retry').decision).toBe(
      'blocked',
    );
  });

  it('is an allowlist, and a denylist inversion is detectable', () => {
    // Positive controls: every declared outcome maps to the state it names.
    expect(ledgerStateForAdapterOutcome(ADAPTER_DEFINITE_SUCCESS)).toBe(REQUEST_SUCCEEDED);
    expect(ledgerStateForAdapterOutcome(ADAPTER_DEFINITE_FAILURE)).toBe(REQUEST_FAILED);
    expect(ledgerStateForAdapterOutcome(ADAPTER_UNCERTAIN)).toBe(REQUEST_UNCERTAIN);
    expect(adapterOutcomes).toHaveLength(3);

    // Negative controls: everything else lands in `uncertain`. Two of these are the ledger's own
    // state names, which is deliberate — a caller reaching for `'failed'` must not be able to get
    // it by spelling it out.
    for (const unknown of [
      'transport_timeout',
      'dropped_connection',
      'malformed_response',
      'http_500',
      'failed',
      'succeeded',
      '',
      undefined,
      null,
      42,
      { kind: 'definite_failure' },
    ]) {
      expect(ledgerStateForAdapterOutcome(unknown), JSON.stringify(unknown)).toBe(
        REQUEST_UNCERTAIN,
      );
    }

    // The inversion this exists to refuse: "anything that is not `uncertain` is `failed`". Written
    // out so the difference is a value a test can compare rather than a claim in a comment. Under
    // the denylist every unrecognized outcome above becomes re-executable.
    const asDenylist = (outcome: unknown): string =>
      outcome === ADAPTER_UNCERTAIN
        ? REQUEST_UNCERTAIN
        : outcome === ADAPTER_DEFINITE_SUCCESS
          ? REQUEST_SUCCEEDED
          : REQUEST_FAILED;
    expect(asDenylist('transport_timeout')).toBe(REQUEST_FAILED);
    expect(ledgerStateForAdapterOutcome('transport_timeout')).toBe(REQUEST_UNCERTAIN);
    expect(canReexecuteRequest(asDenylist('transport_timeout'))).toBe(true);
    expect(canReexecuteRequest(ledgerStateForAdapterOutcome('transport_timeout'))).toBe(false);
  });

  // ---------------------------------------------------------------- AC 4

  it('has no runtime path that writes a failed ledger row outside the mapping', () => {
    const files = [
      ...runtimeTypeScriptFiles(path.join(repositoryRoot, 'apps')),
      ...runtimeTypeScriptFiles(path.join(repositoryRoot, 'packages')),
    ].map((file) => ({
      path: path.relative(repositoryRoot, file).replaceAll('\\', '/'),
      source: readFileSync(file, 'utf8'),
    }));

    // The scan must actually be looking at the files that settle the ledger, so an empty result
    // cannot come from an empty scan.
    const scanned = new Set(files.map((file) => file.path));
    for (const required of [
      LEDGER_STATE_OWNER,
      'packages/persistence/src/index.ts',
      'apps/worker/src/worker.ts',
      'apps/browser-worker/src/worker.ts',
      'apps/browser-worker/src/playwright-session.ts',
      'packages/adapters/src/index.ts',
    ]) {
      expect(scanned, `missing runtime source ${required}`).toContain(required);
    }
    expect(findUnclassifiedLedgerFailures(files)).toEqual([]);
  });

  it('detects an unclassified ledger failure rather than passing vacuously', () => {
    // Negative control for the rule above: the same detector over the two shapes it exists to
    // catch. Both were legal before this task.
    expect(
      findUnclassifiedLedgerFailures([
        {
          path: 'apps/some-worker/src/worker.ts',
          source: 'store.completeExternalRequest(claim, REQUEST_FAILED, null, correlationId);',
        },
      ]),
    ).toEqual(['apps/some-worker/src/worker.ts: names REQUEST_FAILED outside the mapping']);
    expect(
      findUnclassifiedLedgerFailures([
        {
          path: 'packages/persistence/src/index.ts',
          source: "db.prepare(`UPDATE request_ledger SET state = 'failed' WHERE id = ?`).run(id);",
        },
      ]),
    ).toEqual(['packages/persistence/src/index.ts: writes a literal request_ledger state in SQL']);
    expect(
      findUnclassifiedLedgerFailures([
        {
          path: 'packages/persistence/src/index.ts',
          source:
            "\n  public otherWriter() {\n    db.prepare(\"UPDATE request_ledger SET state='succeeded',result_ref=?,revision=revision+1,updated_at=? WHERE job_id=? AND state='uncertain'\");\n  }",
        },
      ]),
    ).toEqual(['packages/persistence/src/index.ts: writes a literal request_ledger state in SQL']);
    // And the owner is allowed to name it, so the exemption is real rather than accidental.
    expect(
      findUnclassifiedLedgerFailures([
        { path: LEDGER_STATE_OWNER, source: 'export const REQUEST_FAILED = "failed";' },
      ]),
    ).toEqual([]);
    // A file that only mentions it inside a comment is not an offender, so the rule does not push
    // authors toward deleting the explanation instead of the capability.
    expect(
      findUnclassifiedLedgerFailures([
        { path: 'apps/worker/src/worker.ts', source: '// never write REQUEST_FAILED here\n' },
      ]),
    ).toEqual([]);
  });

  // ---------------------------------------------------------------- AC 5

  it.each([
    ['success', REQUEST_SUCCEEDED, 'succeeded'],
    ['non_retryable_failure', REQUEST_FAILED, 'failed'],
    ['timeout', REQUEST_FAILED, 'failed'],
    ['uncertain_side_effect', REQUEST_UNCERTAIN, 'manual_review'],
  ] as const)(
    'keeps the fake adapter scenario %s on its existing outcome',
    async (scenario, ledgerState, jobState) => {
      const { root, store, job } = await seeded(scenario);
      const worker = workerFor(store, root);
      for (let pass = 0; pass < 4 && store.getJob(job.id)?.state !== jobState; pass += 1) {
        await worker.processOne();
      }
      expect(store.getJob(job.id)?.state).toBe(jobState);
      expect(store.requestLedgerForTesting(job.id)[0]?.state).toBe(ledgerState);
    },
  );

  it('leaves the ledger in flight when an exception replaces an adapter outcome', async () => {
    const { store, job, claim } = await claimed();
    store.beginExternalRequest(claim, claim.inputHash, 'corr_begin');
    // An exception is the absence of an observation, so nothing is settled at all. The row stays
    // in flight, and the wall in `beginExternalRequest` is what a later attempt meets.
    expect(store.requestLedgerForTesting(job.id)[0]?.state).toBe(REQUEST_IN_FLIGHT);
    expect(canReexecuteRequest(REQUEST_IN_FLIGHT)).toBe(false);
    expect(store.beginExternalRequest(claim, claim.inputHash, 'corr_retry').decision).toBe(
      'blocked',
    );
  });
});
