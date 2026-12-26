import type { ManagedAssetStore } from '../../../packages/asset-store/src/index';
import {
  ADAPTER_UNCERTAIN,
  IDEMPOTENT_REQUEST_NOT_REPLAYABLE,
  LOCATOR_MAX_CANDIDATES,
  LOCATOR_NO_CANDIDATES,
} from '../../../packages/contracts/src/index';
import type { AdapterOutcome } from '../../../packages/contracts/src/index';
import type { SafeError } from '../../../packages/domain/src/index';
import { correlationId } from '../../../packages/observability/src/index';
import {
  PersistenceError,
  type LeaseClaim,
  type SqliteStore,
} from '../../../packages/persistence/src/index';
import { resolveTarget, type LocatorPlan, type ResolutionEvidence } from './resolution';
import type { BrowserSession } from './session';

/**
 * Which provider surface and interaction target this worker drives.
 *
 * A configuration value, not a durable identity: it names the thing the adapter knows how to do,
 * and the registry is looked up by it. There is deliberately no URL here — that is a resource
 * binding (§23.2) and belongs to the session.
 */
export const FIXTURE_PROVIDER = 'echoo.fixture';
export const FIXTURE_SURFACE = 'compose';
export const FIXTURE_SUBMIT_TARGET = 'compose.submit';

/**
 * A worker that executes one action attempt by driving a browser against an out-of-process surface.
 *
 * This is the first time "external" in this system means something other than a local file write,
 * and the point of the task is that **none of the durable machinery changes**. The lease, the
 * deadline, cooperative cancellation, the request ledger, and the checkpoint phases are the ones
 * M01 through M03C built; this worker is another caller of them, not a second implementation. If a
 * timeout, a dedupe, or a cancellation mechanism appears in this file, something has gone wrong.
 *
 * It is also deterministic code, not an agent (D-057). It knows the interaction it performs; it
 * never asks a model where to click. Nothing here reaches a model, and the boundary test asserts it.
 *
 * It is not a second owner of SQLite: it holds a `SqliteStore` the control plane opened, exactly as
 * the fake worker does, and opens nothing itself.
 */
export type BrowserWorkerOptions = {
  owner?: string;
  leaseMilliseconds?: number;
  pollMilliseconds?: number;
  /**
   * What the registry says the submit control is. Supplied by the composition rather than read from
   * the page, because it is the description resolution is *judged against* — deriving it from the
   * page would be scoring a page against itself.
   */
  expectedSubmit?: LocatorPlan['expected'];
};

function isStaleLease(error: unknown): boolean {
  return error instanceof PersistenceError && error.code === 'STALE_LEASE';
}

function isFenced(error: unknown): boolean {
  return error instanceof PersistenceError && error.code === 'ATTEMPT_FENCED';
}

/** Raised when cancellation is observed at a cooperative checkpoint. Never a forced interruption. */
export class BrowserCancelled extends Error {
  public constructor() {
    super('Browser work cancelled cooperatively');
    this.name = 'BrowserCancelled';
  }
}

export class BrowserWorker {
  private readonly owner: string;
  private readonly leaseMilliseconds: number;
  private readonly expectedSubmit: LocatorPlan['expected'];

  public constructor(
    private readonly store: SqliteStore,
    private readonly assets: ManagedAssetStore,
    private readonly session: BrowserSession,
    options: BrowserWorkerOptions = {},
  ) {
    this.owner = options.owner ?? 'browser-worker-1';
    this.leaseMilliseconds = options.leaseMilliseconds ?? 30_000;
    this.expectedSubmit = options.expectedSubmit ?? {
      role: 'button',
      accessibleName: 'Submit',
      stableAttributes: { 'data-echoo-action': 'submit', type: 'submit' },
      nearbyLabels: ['Prompt'],
      ancestorSignature: ['html', 'body', 'form'],
      interactionType: 'click',
    };
  }

  public async processOne(): Promise<boolean> {
    const operationCorrelationId = correlationId();
    // The same three control-plane sweeps the fake worker runs. A browser worker that hangs is
    // exactly the case M03B was built for, and it is detected from here rather than by anything
    // inside the hung execution. Running the identical set in both workers is deliberate: a poll
    // that skipped one would make the sweeps depend on which worker happens to be composed.
    this.store.recoverExpired(operationCorrelationId);
    this.store.enforceDeadlines(operationCorrelationId);
    this.store.expireOverdueApprovals(operationCorrelationId);
    const claim = this.store.claimNext(this.owner, this.leaseMilliseconds, operationCorrelationId);
    if (!claim) return false;
    try {
      await this.executeClaim(claim, operationCorrelationId);
    } catch (error) {
      if (isStaleLease(error) || isFenced(error)) return true;
      if (error instanceof BrowserCancelled) {
        try {
          // The worker reports that it stopped; the store decides what stopping meant, from the
          // last checkpoint. A stop after the consequential action is not a clean cancellation.
          this.store.classifyAndApplyCancellation(claim, operationCorrelationId);
        } catch (cancellationError) {
          if (!isStaleLease(cancellationError) && !isFenced(cancellationError)) {
            throw cancellationError;
          }
        }
        return true;
      }
      this.failSafely(claim, operationCorrelationId);
    }
    return true;
  }

  /**
   * An exception is the **absence** of an adapter outcome, so there is nothing to classify.
   *
   * The ledger row is therefore left `in_flight` rather than settled — the same thing the fake
   * worker's catch-all does. This used to write `failed`, which converted a fail-closed row into a
   * re-executable one on the strength of an exception nobody had looked at (KI-108). Leaving it
   * alone means the next attempt at this request hits the wall in `beginExternalRequest` and goes to
   * a person, which is the correct answer when nobody observed what happened.
   */
  private failSafely(claim: LeaseClaim, operationCorrelationId: string): void {
    try {
      this.store.transitionWithLease(claim, 'failed', operationCorrelationId, {
        code: 'BROWSER_WORKER_ERROR',
        category: 'worker',
        message: 'The browser worker failed before the surface produced a result',
        retryable: false,
      });
    } catch (transitionError) {
      if (!isStaleLease(transitionError) && !isFenced(transitionError)) throw transitionError;
    }
  }

  /**
   * Settles the request the session did not complete, and sends the job where its classification
   * says it must go.
   *
   * One place decides both, from one value. Before this, the ledger state and the job state were
   * written independently at each call site, so `uncertain` in the ledger beside `failed` on the
   * job was a two-line mistake away.
   */
  private settleUnsuccessful(
    claim: LeaseClaim,
    outcome: AdapterOutcome,
    operationCorrelationId: string,
    error: SafeError,
  ): void {
    this.store.completeExternalRequest(claim, outcome, null, operationCorrelationId);
    if (outcome !== ADAPTER_UNCERTAIN) {
      this.store.transitionWithLease(claim, 'failed', operationCorrelationId, error);
      return;
    }
    // Nobody observed the outcome, so no automatic path may run this again (D-073).
    this.store.transitionWithLease(claim, 'uncertain', operationCorrelationId, {
      ...error,
      category: 'uncertain_side_effect',
    });
    this.store.transitionWithLease(claim, 'reconciling', operationCorrelationId);
    this.store.transitionWithLease(claim, 'manual_review', operationCorrelationId, {
      ...error,
      category: 'uncertain_side_effect',
      message: 'The browser acted and the outcome was never observed; a person must reconcile it',
    });
  }

  /**
   * Writes the durable record of what the ladder did, and only when there is something to say.
   *
   * A first-rung resolution writes nothing: it is the expected case, and recording it would bury
   * the drift signal these rows exist to surface under one row per successful execution.
   */
  private recordResolution(
    claim: LeaseClaim,
    evidence: ResolutionEvidence,
    operationCorrelationId: string,
  ): void {
    const shared = {
      jobId: claim.jobId,
      provider: FIXTURE_PROVIDER,
      surface: FIXTURE_SURFACE,
      targetKey: FIXTURE_SUBMIT_TARGET,
      rung: evidence.rung,
      locatorVersion: evidence.version,
    };
    if (!evidence.resolved) {
      this.store.recordLocatorResolutionEvent({
        ...shared,
        eventKind: 'resolution_stopped',
        reason: evidence.reason,
        confidence: evidence.bestConfidence,
      });
      // Filtered evidence beside the resolution row: which rung ran out and why, never what the
      // page said. The observability allowlist strips anything else.
      this.store.recordBrowserDiagnostic(
        claim,
        { failureKind: 'resolution_stopped', elementKey: FIXTURE_SUBMIT_TARGET },
        operationCorrelationId,
      );
      return;
    }
    if (evidence.usedFallback) {
      this.store.recordLocatorResolutionEvent({
        ...shared,
        eventKind: 'fallback_used',
        confidence: evidence.confidence,
      });
    }
  }

  private async executeClaim(claim: LeaseClaim, operationCorrelationId: string): Promise<void> {
    // The ledger is consulted before the browser is started, never after. `beginExternalRequest`
    // writes the `before_external` checkpoint in the same transaction as the ledger row, so the
    // durable record that an external call is imminent exists before anything the fixture server
    // could observe — which is what makes the phase honest here rather than merely present.
    const request = this.store.beginExternalRequest(claim, claim.inputHash, operationCorrelationId);

    if (request.decision === 'blocked') {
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
      // The browser is never started. This is the whole point of M03C reaching this worker: a
      // replacement attempt for work already done must not drive the surface a second time.
      this.store.updateProgress(claim, 100, operationCorrelationId);
      this.store.transitionWithLease(claim, 'succeeded', operationCorrelationId);
      return;
    }

    // A cooperative observation point before anything is driven. The last checkpoint is
    // `before_external`, so `classifyCancellation` resolves this to a clean `cancelled`.
    if (this.store.isCancellationRequested(claim.jobId)) throw new BrowserCancelled();

    // The plan is produced by the control plane and handed over whole. The browser side never
    // queries the registry mid-resolution: a resolution that could go back for more options would
    // not be bounded, and boundedness is what §23.2 requires.
    const registryPlan = this.store.locatorPlanFor(
      FIXTURE_PROVIDER,
      FIXTURE_SURFACE,
      FIXTURE_SUBMIT_TARGET,
    );
    let evidence: ResolutionEvidence | undefined;

    const outcome = await this.session.runComposition({
      prompt: claim.inputHash,
      resolveSubmit: async (probe) => {
        if (!registryPlan) {
          // No trusted locator exists for this target at all. Nothing is guessed; the action stops
          // exactly as it does when every rung misses.
          evidence = {
            resolved: false,
            rung: 'exact',
            reason: LOCATOR_NO_CANDIDATES,
            bestConfidence: 0,
            version: 0,
          };
          return evidence;
        }
        evidence = await resolveTarget(
          {
            provider: FIXTURE_PROVIDER,
            surface: FIXTURE_SURFACE,
            targetKey: FIXTURE_SUBMIT_TARGET,
            version: registryPlan.version,
            rungs: registryPlan.rungs,
            expected: this.expectedSubmit,
          },
          probe,
          LOCATOR_MAX_CANDIDATES,
        );
        return evidence;
      },
      onSurfaceReady: async () => {
        // The surface loaded. Observable to the fixture, but nothing consequential has happened.
        this.store.heartbeat(claim.jobId, claim.owner, claim.epoch, this.leaseMilliseconds);
        this.store.updateProgress(claim, 50, operationCorrelationId);
        this.store.checkpointWithLease(claim, 'progress', { progress: 50 });
        if (this.store.isCancellationRequested(claim.jobId)) throw new BrowserCancelled();
      },
      beforeConsequentialAction: async () => {
        // Committed immediately before the submit that the fixture records. After this point a
        // stop is ambiguous, and `classifyCancellation` says so.
        this.store.checkpointWithLease(claim, 'external_side_effect_started', {});
        if (this.store.isCancellationRequested(claim.jobId)) throw new BrowserCancelled();
      },
    });

    // Every step down the ladder and every stop is recorded before the outcome is acted on. A
    // fallback that works silently is a system degrading where nobody is looking (§23.1).
    if (evidence) this.recordResolution(claim, evidence, operationCorrelationId);

    if (outcome.kind === 'unresolved') {
      // Nothing was clicked, filled, or submitted. `waiting_for_user` rather than `failed`, because
      // the adapter is not broken and the provider did not refuse — a person has to look at a page
      // that no longer matches what was verified.
      this.store.completeExternalRequest(claim, outcome.outcome, null, operationCorrelationId);
      this.store.transitionWithLease(claim, 'waiting_for_user', operationCorrelationId, {
        code: 'BROWSER_TARGET_UNRESOLVED',
        category: 'worker',
        message: 'No locator rung identified the target confidently enough to act on it',
        retryable: false,
      });
      return;
    }

    if (outcome.kind === 'surface_changed') {
      // Safe diagnostics. `missingElementKey` is a key this adapter owns, not page content: it
      // names which interaction target went missing without recording anything the page said.
      this.store.recordBrowserDiagnostic(
        claim,
        { failureKind: 'surface_changed', elementKey: outcome.missingElementKey },
        operationCorrelationId,
      );
      this.settleUnsuccessful(claim, outcome.outcome, operationCorrelationId, {
        code: 'BROWSER_SURFACE_CHANGED',
        category: 'worker',
        message: 'The external surface no longer matches what this adapter knows how to drive',
        retryable: false,
      });
      return;
    }

    if (outcome.kind === 'rejected') {
      this.store.recordBrowserDiagnostic(
        claim,
        { failureKind: 'rejected', errorCode: outcome.errorCode },
        operationCorrelationId,
      );
      this.settleUnsuccessful(claim, outcome.outcome, operationCorrelationId, {
        code: 'BROWSER_OPERATION_REJECTED',
        category: 'worker',
        message: 'The external surface rejected the request',
        retryable: false,
      });
      return;
    }

    const stored = await this.assets.putSyntheticJson(
      { contractVersion: 1, kind: 'echoo.browser.fixture.result', resultId: outcome.resultId },
      new Date().toISOString(),
    );
    const asset = this.store.registerAsset(claim, stored, {
      adapter: 'echoo.browser.fixture.v1',
      inputHash: claim.inputHash,
    });
    this.store.completeExternalRequest(claim, outcome.outcome, asset.id, operationCorrelationId);
    this.store.updateProgress(claim, 100, operationCorrelationId);
    this.store.transitionWithLease(claim, 'succeeded', operationCorrelationId);
  }
}
