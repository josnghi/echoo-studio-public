import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { EchooApplication } from '../../packages/application/src/index';
import { ManagedAssetStore } from '../../packages/asset-store/src/index';
import {
  ACTION_ATTEMPT_DEADLINE_MILLISECONDS,
  classifyCancellation,
  ADAPTER_DEFINITE_FAILURE,
  ADAPTER_DEFINITE_SUCCESS,
  ADAPTER_UNCERTAIN,
  canReexecuteRequest,
  REQUEST_FAILED,
  REQUEST_IN_FLIGHT,
  REQUEST_SUCCEEDED,
  REQUEST_UNCERTAIN,
} from '../../packages/contracts/src/index';
import { SqliteStore } from '../../packages/persistence/src/index';
import { kocFixture } from '../../packages/testkit/src/index';
import type { CandidateObservation } from '../../packages/contracts/src/index';
import { LOCATOR_MAX_CANDIDATES } from '../../packages/contracts/src/index';
import { BrowserWorker } from '../../apps/browser-worker/src/worker';
import { resolveTarget } from '../../apps/browser-worker/src/resolution';
import type { DomProbe, LocatorPlan } from '../../apps/browser-worker/src/resolution';
import type {
  BrowserOperationOutcome,
  BrowserSession,
} from '../../apps/browser-worker/src/session';
import { startBrowserLab, type BrowserLab } from '../helpers/browser-lab';
import { FakeClock } from '../helpers/runtime';

const LEASE_MILLISECONDS = ACTION_ATTEMPT_DEADLINE_MILLISECONDS * 4;

/** What the registry says the submit control is. Shared by the plan and by the probe below. */
const expectedSubmit = {
  role: 'button',
  accessibleName: 'Submit',
  stableAttributes: { 'data-echoo-action': 'submit', type: 'submit' },
  nearbyLabels: ['Prompt'],
  ancestorSignature: ['html', 'body', 'form'],
  interactionType: 'click',
};

const submitObservation = (elementKey: string): CandidateObservation => ({
  elementKey,
  ...expectedSubmit,
});

/**
 * M03D. The browser-worker foundation, exercised against the local fixture lab.
 *
 * These tests use a scripted session rather than a real browser. That is deliberate and it is the
 * division of labour with `tests/e2e/browser-worker.e2e.spec.ts`, which drives the actual Chromium
 * against the actual fixture and proves egress isolation. What is under test *here* is that the
 * durable machinery — lease, ledger, checkpoints, deadline, cancellation — behaves correctly when
 * the external thing is out of process, and that behaviour is decided by the ordering of durable
 * writes rather than by which browser performs the click. Driving Chromium for each of these would
 * make them slower and no stronger, and would put a browser launch inside `test:integration`, which
 * has never needed one.
 *
 * The scripted session honours the same contract the real one does: it calls `onSurfaceReady` after
 * the surface loads and `beforeConsequentialAction` immediately before the operation the fixture
 * records, and it refuses to proceed if either rejects.
 */
describe('offline browser worker', () => {
  const cleanups: Array<() => void | Promise<void>> = [];
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  });

  function temporaryRoot(): string {
    const root = mkdtempSync(path.join(tmpdir(), 'echoo-browser-'));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    return root;
  }

  function harness(clock: FakeClock) {
    const root = temporaryRoot();
    const store = new SqliteStore(path.join(root, 'echoo.sqlite'), clock);
    cleanups.push(() => store.close());
    return { root, store, application: new EchooApplication(store) };
  }

  /**
   * A session that performs the same sequence the Playwright one does, against the real fixture
   * server over loopback. It records how many times it was "launched" so a replay can be shown to
   * have driven nothing.
   */
  function scriptedSession(
    lab: BrowserLab,
    outcome: (prompt: string) => BrowserOperationOutcome = (prompt) => ({
      kind: 'result',
      outcome: ADAPTER_DEFINITE_SUCCESS,
      resultId: `fixture_result_${prompt.slice(0, 8)}`,
    }),
  ): BrowserSession & { launches: number } {
    return {
      launches: 0,
      async runComposition(input) {
        this.launches += 1;
        // The surface is loaded. Observable to the fixture, nothing consequential yet.
        await fetch(`${lab.origin}/compose`);
        await input.onSurfaceReady();
        // The ladder runs before the consequential boundary, exactly as the real session does.
        const evidence = await input.resolveSubmit(resolvingProbe('compose.submit'));
        if (!evidence.resolved)
          return { kind: 'unresolved', outcome: ADAPTER_DEFINITE_FAILURE, evidence };
        // Committed before the operation the fixture records, never after.
        await input.beforeConsequentialAction();
        await fetch(`${lab.origin}/submit`, {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ prompt: input.prompt }).toString(),
        });
        return outcome(input.prompt);
      },
    };
  }

  /**
   * A probe that reports one candidate carrying the exact description the registry holds, so the
   * M03D tests keep exercising the durable machinery rather than the ladder. The ladder has its own
   * suite; here it must simply resolve so the rest of the path is reachable.
   */
  const resolvingProbe = (elementKey: string): DomProbe => ({
    probeExact: async () => [submitObservation(elementKey)],
    probeDescriptor: async () => [submitObservation(elementKey)],
  });

  function labPlan(): LocatorPlan {
    return {
      provider: 'echoo.fixture',
      surface: 'compose',
      targetKey: 'compose.submit',
      version: 1,
      rungs: [{ rung: 'exact', value: '[data-echoo-action="submit"]', fingerprint: '' }],
      expected: expectedSubmit,
    };
  }

  /**
   * Seeds and promotes a version-1 locator for the submit control.
   *
   * M03E made this a precondition rather than a convenience: without a promoted locator there is
   * no trusted way to find the control, and the worker refuses to act rather than guessing. These
   * M03D tests are about the durable machinery, so they establish the trusted locator the same way
   * a real deployment would — through regression evidence and promotion, never by writing
   * last-known-good directly, because no such path exists.
   */
  function promoteSubmitLocator(store: SqliteStore): void {
    store.recordLocatorCandidate({
      provider: 'echoo.fixture',
      surface: 'compose',
      targetKey: 'compose.submit',
      rung: 'exact',
      value: '[data-echoo-action="submit"]',
      fingerprint: 'fp-seed',
      version: 1,
    });
    store.recordLocatorRegression({
      provider: 'echoo.fixture',
      surface: 'compose',
      targetKey: 'compose.submit',
      candidateVersion: 1,
      fixtureKey: 'original',
      controlKind: 'positive',
      intendedElementKey: 'compose.submit',
      selectedElementKey: 'compose.submit',
    });
    store.recordLocatorRegression({
      provider: 'echoo.fixture',
      surface: 'compose',
      targetKey: 'compose.submit',
      candidateVersion: 1,
      fixtureKey: 'ambiguous',
      controlKind: 'negative',
      intendedElementKey: 'compose.submit',
      selectedElementKey: null,
    });
    store.promoteLocator({
      provider: 'echoo.fixture',
      surface: 'compose',
      targetKey: 'compose.submit',
      version: 1,
      correlationId: 'corr_promote',
    });
  }

  async function seeded(clock: FakeClock) {
    const lab = await startBrowserLab();
    cleanups.push(() => lab.close());
    const h = harness(clock);
    promoteSubmitLocator(h.store);
    const project = await h.application.projectsCreate('Browser worker project');
    const job = await h.application.fakeJobsEnqueue(kocFixture(project.id));
    return { ...h, lab, project, job };
  }

  function workerFor(store: SqliteStore, root: string, session: BrowserSession): BrowserWorker {
    return new BrowserWorker(store, new ManagedAssetStore(path.join(root, 'assets')), session, {
      owner: 'browser-worker',
      leaseMilliseconds: LEASE_MILLISECONDS,
    });
  }

  function expectGaplessEvents(store: SqliteStore, jobId: string): void {
    const ordered = store
      .listJobEvents(jobId, { limit: 200 })
      .map((event) => event.sequence)
      .sort((left, right) => left - right);
    expect(ordered).toEqual(Array.from({ length: ordered.length }, (_, index) => index + 1));
  }

  // ---------------------------------------------------------------- AC 1

  it('carries a job from claim to a terminal state through the fixture', async () => {
    const clock = new FakeClock();
    const { root, store, lab, job } = await seeded(clock);
    const session = scriptedSession(lab);
    await workerFor(store, root, session).processOne();

    expect(store.getJob(job.id)?.state).toBe('succeeded');
    expect(session.launches).toBe(1);
    expect(lab.submissions, 'the fixture actually received the submission').toHaveLength(1);

    // The checkpoint order is the claim of this task: the durable record of "about to go outside"
    // precedes anything the fixture observed, and the consequential boundary precedes the submit.
    const phases = store.checkpointPhases(job.id);
    expect(phases).toEqual([
      'prepared',
      'before_external',
      'before_external',
      'progress',
      'external_side_effect_started',
    ]);

    const ledger = store.requestLedgerForTesting(job.id);
    expect(ledger).toHaveLength(1);
    expect(ledger[0]?.state).toBe(REQUEST_SUCCEEDED);
    expect(ledger[0]?.resultRef, 'the settled request records the asset it produced').toMatch(
      /^asset_/u,
    );
    expect(store.listAssets()).toHaveLength(1);
    expectGaplessEvents(store, job.id);
  });

  /**
   * The ordering claim, isolated. If `external_side_effect_started` were written after the submit,
   * every M03B and M03C classification that reads the last checkpoint would be reasoning from a
   * record written too late — so this asserts the fixture had received nothing at the moment the
   * checkpoint was committed.
   */
  it('commits the consequential-action checkpoint before the fixture is touched by it', async () => {
    const clock = new FakeClock();
    const { root, store, lab, job } = await seeded(clock);
    let submissionsAtBoundary = -1;
    let phasesAtBoundary: string[] = [];

    const session: BrowserSession = {
      async runComposition(input) {
        await fetch(`${lab.origin}/compose`);
        await input.onSurfaceReady();
        await input.beforeConsequentialAction();
        // Read immediately after the checkpoint commits and before the submit is sent.
        submissionsAtBoundary = lab.submissions.length;
        phasesAtBoundary = store.checkpointPhases(job.id);
        await fetch(`${lab.origin}/submit`, {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ prompt: input.prompt }).toString(),
        });
        return {
          kind: 'result',
          outcome: ADAPTER_DEFINITE_SUCCESS,
          resultId: 'fixture_result_boundary',
        };
      },
    };
    await workerFor(store, root, session).processOne();

    expect(
      phasesAtBoundary.at(-1),
      'the checkpoint must already be durable when the boundary is crossed',
    ).toBe('external_side_effect_started');
    expect(
      submissionsAtBoundary,
      'the fixture must not have recorded anything when the checkpoint committed',
    ).toBe(0);
    expect(lab.submissions).toHaveLength(1);
  });

  // ---------------------------------------------------------------- AC 4

  it('classifies a browser worker hung past its deadline at progress as uncertain', async () => {
    const clock = new FakeClock();
    const { root, store, lab, job } = await seeded(clock);

    const session: BrowserSession = {
      async runComposition(input) {
        await fetch(`${lab.origin}/compose`);
        await input.onSurfaceReady();
        // Hangs here, at `progress`, exactly as a wedged browser would.
        clock.advance(ACTION_ATTEMPT_DEADLINE_MILLISECONDS + 1);
        expect(store.enforceDeadlines('corr_sweep')).toBe(1);
        throw new Error('the hung execution never returns a result');
      },
    };
    await workerFor(store, root, session).processOne();

    expect(store.getJob(job.id)?.state).toBe('uncertain');
    expect(store.getJob(job.id)?.error?.code).toBe('DEADLINE_CHECKPOINT_AMBIGUOUS');
    expect(
      store.attemptHistory(job.id),
      'an ambiguous expiry must create no replacement attempt',
    ).toHaveLength(1);
    expect(lab.submissions, 'nothing consequential was sent').toHaveLength(0);
    expectGaplessEvents(store, job.id);
  });

  /** Positive control: expiry at `before_external` is still provably safe and still requeues. */
  it('requeues a browser worker that expires before it touches the fixture', async () => {
    const clock = new FakeClock();
    const { store, lab, job } = await seeded(clock);
    const claim = store.claimNext('browser-worker', LEASE_MILLISECONDS, 'corr_claim');
    expect(claim).not.toBeNull();
    store.beginExternalRequest(claim!, claim!.inputHash, 'corr_begin');

    clock.advance(ACTION_ATTEMPT_DEADLINE_MILLISECONDS + 1);
    expect(store.enforceDeadlines('corr_sweep')).toBe(1);

    expect(store.getJob(job.id)?.state).toBe('queued');
    expect(store.attemptHistory(job.id)).toHaveLength(2);
    expect(lab.requestCount, 'the fixture was never touched at all').toBe(0);
    expectGaplessEvents(store, job.id);
  });

  // ---------------------------------------------------------------- AC 5

  it('cancels cleanly when the request arrives before the consequential action', async () => {
    const clock = new FakeClock();
    const { root, store, lab, job } = await seeded(clock);

    const session: BrowserSession = {
      async runComposition(input) {
        await fetch(`${lab.origin}/compose`);
        // The user cancels while the surface is loading, before anything consequential.
        store.requestCancellation(job.id, 'corr_cancel');
        await input.onSurfaceReady();
        throw new Error('unreachable: the observation point above must stop this');
      },
    };
    await workerFor(store, root, session).processOne();

    expect(classifyCancellation('progress')).toBe('cancelled');
    expect(store.getJob(job.id)?.state).toBe('cancelled');
    expect(lab.submissions).toHaveLength(0);
    expectGaplessEvents(store, job.id);
  });

  /**
   * AC 5, the half that matters. Once the consequential boundary is crossed the worker still stops
   * — cancellation is cooperative and it is honoured — but "cancelled" would be a claim nobody can
   * support, so the durable record says `uncertain` instead.
   */
  it('classifies cancellation after the consequential boundary as uncertain, never cancelled', async () => {
    const clock = new FakeClock();
    const { root, store, lab, job } = await seeded(clock);

    const session: BrowserSession = {
      async runComposition(input) {
        await fetch(`${lab.origin}/compose`);
        await input.onSurfaceReady();
        store.requestCancellation(job.id, 'corr_cancel_late');
        // The boundary checkpoint commits, then the observation inside it stops the run.
        await input.beforeConsequentialAction();
        throw new Error('unreachable: cancellation is observed at the boundary');
      },
    };
    await workerFor(store, root, session).processOne();

    expect(classifyCancellation('external_side_effect_started')).toBe('uncertain');
    expect(
      store.getJob(job.id)?.state,
      'this must not be reported as a clean cancellation',
    ).not.toBe('cancelled');
    expect(store.getJob(job.id)?.state).toBe('manual_review');
    expect(store.listJobEvents(job.id, { limit: 100 }).map((event) => event.eventType)).toContain(
      'job_uncertain',
    );
    expectGaplessEvents(store, job.id);
  });

  // ---------------------------------------------------------------- AC 6

  /**
   * A replacement attempt for work already done must consult the ledger and drive nothing.
   *
   * The first execution is driven directly rather than through `processOne`, and that is forced by
   * the composition rather than a shortcut: a worker run that reaches a settled request also
   * reaches a terminal job, and a terminal job has no lease and cannot produce a replacement
   * attempt. Driving the session and settling the ledger by hand — the same three calls
   * `executeClaim` makes, in the same order — leaves the claim live so a replacement attempt can
   * exist at all. The launch count spans both phases, so "exactly one" means exactly one for the
   * logical request.
   */
  it('answers a replacement attempt from the ledger without starting a browser again', async () => {
    const clock = new FakeClock();
    const { root, store, lab, job } = await seeded(clock);
    const session = scriptedSession(lab);
    const worker = workerFor(store, root, session);

    const claim = store.claimNext('browser-worker', LEASE_MILLISECONDS, 'corr_claim');
    expect(claim).not.toBeNull();
    expect(store.beginExternalRequest(claim!, claim!.inputHash, 'corr_begin').decision).toBe(
      'execute',
    );
    await session.runComposition({
      prompt: claim!.inputHash,
      resolveSubmit: async (probe) => resolveTarget(labPlan(), probe, LOCATOR_MAX_CANDIDATES),
      onSurfaceReady: async () => {
        store.checkpointWithLease(claim!, 'progress', { progress: 50 });
      },
      beforeConsequentialAction: async () => {
        store.checkpointWithLease(claim!, 'external_side_effect_started', {});
      },
    });
    store.completeExternalRequest(
      claim!,
      ADAPTER_DEFINITE_SUCCESS,
      'asset_recorded',
      'corr_settle',
    );
    expect(session.launches).toBe(1);
    expect(lab.submissions).toHaveLength(1);

    store.scheduleRetry(claim!, 'corr_retry', {
      code: 'BROWSER_RETRYABLE',
      category: 'worker',
      message: 'Injected retryable failure before the surface produced a result',
      retryable: true,
    });
    expect(store.getJob(job.id)?.state).toBe('queued');
    expect(store.attemptHistory(job.id)).toHaveLength(2);

    await worker.processOne();

    expect(store.getJob(job.id)?.state).toBe('succeeded');
    expect(session.launches, 'a replay must not start a browser a second time').toBe(1);
    expect(lab.submissions, 'and must not send a second submission').toHaveLength(1);
    expect(store.requestLedgerForTesting(job.id)[0]?.state).toBe(REQUEST_SUCCEEDED);
    expectGaplessEvents(store, job.id);
  });

  /**
   * The wall, reached through the browser worker: a request that may already have produced an
   * effect must send the job to a person rather than to the browser.
   */
  it('sends a sealed request to manual review without starting a browser', async () => {
    const clock = new FakeClock();
    const { root, store, lab, job } = await seeded(clock);
    const session = scriptedSession(lab);

    const claim = store.claimNext('browser-worker', LEASE_MILLISECONDS, 'corr_claim');
    store.beginExternalRequest(claim!, claim!.inputHash, 'corr_begin');
    store.completeExternalRequest(claim!, ADAPTER_UNCERTAIN, null, 'corr_seal');
    store.scheduleRetry(claim!, 'corr_retry', {
      code: 'BROWSER_RETRYABLE',
      category: 'worker',
      message: 'Injected retryable failure before the surface produced a result',
      retryable: true,
    });

    await workerFor(store, root, session).processOne();

    expect(store.getJob(job.id)?.state).toBe('manual_review');
    expect(session.launches, 'a sealed request must never start a browser').toBe(0);
    expect(lab.submissions).toHaveLength(0);
    expect(store.requestLedgerForTesting(job.id)[0]?.state).toBe(REQUEST_UNCERTAIN);
    expectGaplessEvents(store, job.id);
  });

  // ---------------------------------------------------------------- Safe diagnostics

  it.each([
    [
      'surface_changed',
      {
        kind: 'surface_changed',
        outcome: ADAPTER_DEFINITE_FAILURE,
        missingElementKey: 'compose.submit',
      },
      { failureKind: 'surface_changed', elementKey: 'compose.submit' },
      'BROWSER_SURFACE_CHANGED',
    ],
    [
      'rejected',
      { kind: 'rejected', outcome: ADAPTER_DEFINITE_FAILURE, errorCode: 'FIXTURE_REJECTED' },
      { failureKind: 'rejected', errorCode: 'FIXTURE_REJECTED' },
      'BROWSER_OPERATION_REJECTED',
    ],
  ] as Array<[string, BrowserOperationOutcome, Record<string, string>, string]>)(
    'records %s as filtered evidence and nothing more',
    async (_label, outcome, payload, code) => {
      const clock = new FakeClock();
      const { root, store, lab, job } = await seeded(clock);
      await workerFor(
        store,
        root,
        scriptedSession(lab, () => outcome),
      ).processOne();

      expect(store.getJob(job.id)?.state).toBe('failed');
      expect(store.getJob(job.id)?.error?.code).toBe(code);
      const diagnostic = store
        .listJobEvents(job.id, { limit: 100 })
        .find((event) => event.eventType === 'browser_operation_failed');
      expect(diagnostic?.payload).toEqual(payload);
      expectGaplessEvents(store, job.id);
    },
  );

  /**
   * M03G (KI-108). The same `kind`, on the other side of the click.
   *
   * A missing prompt field means nothing was typed and nothing was clicked — a definite negative,
   * asserted by the table above. A missing *result* means the submit already happened and neither a
   * result nor a refusal appeared, so nobody observed what it did. Before the vocabulary existed
   * both wrote `failed`, and the second one made a possibly-billed request re-executable.
   */
  it('treats a missing result after the submit as uncertain, not as a failure', async () => {
    const clock = new FakeClock();
    const { root, store, lab, job } = await seeded(clock);
    await workerFor(
      store,
      root,
      scriptedSession(lab, () => ({
        kind: 'surface_changed',
        outcome: ADAPTER_UNCERTAIN,
        missingElementKey: 'result.id',
      })),
    ).processOne();

    expect(store.requestLedgerForTesting(job.id)[0]?.state).toBe(REQUEST_UNCERTAIN);
    // And the job goes to a person rather than being retried, because the ledger row says nobody
    // knows what happened.
    expect(store.getJob(job.id)?.state).toBe('manual_review');
    expect(lab.submissions, 'the submit really did happen').toHaveLength(1);
    expectGaplessEvents(store, job.id);
  });

  /**
   * M03G (KI-108). An exception is the absence of an adapter outcome, so there is nothing to
   * classify and nothing is settled. The row stays `in_flight`, which is the fail-closed state:
   * the next attempt at this request meets the wall in `beginExternalRequest`.
   */
  it('leaves the ledger in flight when the session throws', async () => {
    const clock = new FakeClock();
    const { root, store, lab, job } = await seeded(clock);
    const throwing: BrowserSession = {
      async runComposition(input) {
        await fetch(`${lab.origin}/compose`);
        await input.onSurfaceReady();
        const evidence = await input.resolveSubmit(resolvingProbe('compose.submit'));
        if (!evidence.resolved) throw new Error('unreachable in this fixture');
        await input.beforeConsequentialAction();
        await fetch(`${lab.origin}/submit`, {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ prompt: input.prompt }).toString(),
        });
        throw new Error('the page went away after the submit');
      },
    };

    await workerFor(store, root, throwing).processOne();

    expect(store.getJob(job.id)?.state).toBe('failed');
    expect(store.requestLedgerForTesting(job.id)[0]?.state).toBe(REQUEST_IN_FLIGHT);
    // Negative control for what this replaces: `failed` is re-executable and `in_flight` is not,
    // so writing the former on an exception is exactly the duplicate KI-108 names.
    expect(canReexecuteRequest(REQUEST_IN_FLIGHT)).toBe(false);
    expect(canReexecuteRequest(REQUEST_FAILED)).toBe(true);
    expectGaplessEvents(store, job.id);
  });

  /**
   * The diagnostic is filtered by the closed observability allowlist, not by the caller being
   * careful. Anything the adapter tried to attach that is not a registered field is stripped before
   * it reaches a durable row — which is what keeps page text, screenshots, and raw paths out even
   * if a later adapter author tries to add them.
   */
  it('strips anything unregistered from a browser diagnostic', async () => {
    const clock = new FakeClock();
    const { store, job } = await seeded(clock);
    const claim = store.claimNext('browser-worker', LEASE_MILLISECONDS, 'corr_claim');
    store.recordBrowserDiagnostic(
      claim!,
      {
        failureKind: 'surface_changed',
        elementKey: 'compose.submit',
        ...({
          pageText: 'Welcome back, Nguyen — your session expires soon',
          screenshotPath: 'C:/Users/someone/screenshot.png',
          browserId: 'browser-9f3c',
        } as Record<string, string>),
      },
      'corr_diag',
    );
    const diagnostic = store
      .listJobEvents(job.id, { limit: 100 })
      .find((event) => event.eventType === 'browser_operation_failed');
    expect(diagnostic?.payload).toEqual({
      failureKind: 'surface_changed',
      elementKey: 'compose.submit',
    });
  });

  // ---------------------------------------------------------------- AC 9

  /**
   * Browser resource identity is not domain identity (§23.2). A browser id, tab id, or process id
   * is a binding to a thing that exists for one execution, and writing one into a durable row would
   * make a row that outlives it claim to be about something that no longer exists.
   */
  it('writes no browser, tab, or process identity into any durable row', async () => {
    const clock = new FakeClock();
    const { root, store, lab, job } = await seeded(clock);
    await workerFor(store, root, scriptedSession(lab)).processOne();

    const durable = JSON.stringify({
      job: store.getJob(job.id),
      events: store.listJobEvents(job.id, { limit: 200 }),
      runs: store.listRuns(job.id),
      assets: store.listAssets(),
      ledger: store.requestLedgerForTesting(job.id),
      attempts: store.attemptHistory(job.id),
      checkpoints: store.checkpointPhases(job.id),
      audits: store.auditPayloads('fake_jobs_enqueue'),
    });

    for (const shape of [
      /browserId/iu,
      /\btabId\b/iu,
      /\bpid\b/iu,
      /processId/iu,
      /contextId/iu,
      /userDataDir/iu,
      /\bstorageState\b/iu,
      // The fixture's own origin is a resource binding too: the port changes every run, so a row
      // recording it would be describing a thing that does not exist by the time anyone reads it.
      new RegExp(String(lab.port), 'u'),
    ]) {
      expect(durable, `durable rows must not contain ${String(shape)}`).not.toMatch(shape);
    }
  });
});
