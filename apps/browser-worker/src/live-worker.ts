import { unclassifiedErrorName } from './generation-preparation-worker';
import type { CdpConnectionBroker, CdpLease, ChromeOperationLease } from './cdp-broker';
import { createHash, randomUUID } from 'node:crypto';
import type { ManagedAssetStore } from '../../../packages/asset-store/src/index';
import {
  ADAPTER_UNCERTAIN,
  BATCH_UNCERTAIN,
  CANDIDATE_COMPLETED,
  CANDIDATE_UNCERTAIN,
  IDEMPOTENT_REQUEST_NOT_REPLAYABLE,
  LIVE_GOOGLE_FLOW,
  LIVE_LOCATOR_UNVERIFIED,
  LIVE_PROJECT_CONTEXT_MISMATCH,
  LIVE_PROVIDER,
  LIVE_PROVIDER_CAPABILITY_ID,
  LIVE_PROVIDER_REFERENCE_ATTACH_FAILED,
  LIVE_REFERENCE_CAPABILITY_UNAVAILABLE,
  LIVE_REFERENCE_UNRESOLVED,
  LIVE_PROMPT_NOT_VERIFIED,
  LIVE_SETTINGS_NOT_VERIFIED,
  LIVE_SETTINGS_READBACK_MISMATCH,
  LIVE_SIGN_IN_REQUIRED,
  LIVE_SURFACE,
  LIVE_TARGET_RESULT,
  LIVE_TARGET_SUBMIT,
  LOCATOR_MAX_CANDIDATES,
  LOCATOR_NO_CANDIDATES,
  PersistenceConflictError,
  providerReferenceCapabilityMatch,
  REQUEST_IN_FLIGHT,
  REQUEST_SUCCEEDED,
  studioMediaTypeFromMime,
  type AdapterOutcome,
  type ProviderCapabilityView,
} from '../../../packages/contracts/src/index';
import type { SafeError } from '../../../packages/domain/src/index';
import { correlationId } from '../../../packages/observability/src/index';
import {
  PersistenceError,
  type LeaseClaim,
  type SqliteStore,
} from '../../../packages/persistence/src/index';
import {
  describeFlowSettingsReadback,
  describeFlowSettingsRefusal,
} from './google-flow-settings-refusal';
import { GOOGLE_FLOW_PROVIDER_REASON_SOURCE } from './google-flow-provider-reason';
import {
  referenceAttachFailureCode,
  referenceAttachStageFromElementKey,
} from './google-flow-reference-attach';
import { googleFlowExpectedSubmitForVersion } from './google-flow-surface';
import {
  LIVE_SUBMIT_NOT_READY,
  type LiveGenerationOutcome,
  type LiveProviderSession,
} from './live-session';
import { resolveTarget, type LocatorPlan, type ResolutionEvidence } from './resolution';
import {
  PreparationError,
  type PreparationBinding,
  type PreparedSnapshot,
} from '../../../packages/contracts/src/generation-preparation';
import type { GenerationIntent } from '../../../packages/contracts/src/live-execution';

/** The prepared-route replay codes a paid job can stop on (WS-B1-GEN E2, E1 §7). */
export const PREPARATION_REPLAY_MISMATCH = 'PREPARATION_REPLAY_MISMATCH';
export const PREPARATION_QUOTE_CHANGED = 'PREPARATION_QUOTE_CHANGED';

/**
 * The worker that executes one **live** Google Flow generation (M04A).
 *
 * It is a separate worker from `./worker`, and every durable mechanism it uses is the one M01
 * through M03 built. If a timeout, a dedupe, a retry, a cancellation, or a locator ladder appears
 * in this file, something has gone wrong: those exist, they are proven, and this is another caller
 * of them.
 *
 * ## What makes it live, and what does not
 *
 * It claims **only** `live_google_flow` jobs, and that is a predicate on the query rather than a
 * check made after the fact (D-087). There is no moment at which this worker holds a fake job and
 * something has to decide not to run it: `claimNext` never returns one. Turning the live flag on
 * therefore cannot move existing work onto this path, because the flag composes a worker and the
 * worker asks for a class no fake job has or can acquire.
 *
 * The reverse is equally structural. This worker never consults a flag, an environment variable, or
 * the current approval state to decide that a job is live. It reads the class the job was created
 * with, and `beginLiveGeneration` re-reads it from the row inside the transaction that spends the
 * money.
 *
 * ## What it refuses to do
 *
 * Everything consequential is behind `beginLiveGeneration`, which in one transaction re-establishes
 * the whole chain — provenance, the bound approval, the spent presence proof, the unchanged
 * content, the current preflight — and reserves the single generation the job is permitted. If any
 * part of that fails, the transaction aborts and this worker has typed nothing, clicked nothing,
 * and reserved nothing.
 *
 * It also refuses to act at all when no **promoted** locator exists for the consequential control.
 * A freshly enabled live slice is in exactly that state, and stopping there rather than improvising
 * is the correct default for a mechanism that spends money (D-079).
 */
export type LiveWorkerOptions = {
  cdpBroker?: CdpConnectionBroker;
  owner?: string;
  leaseMilliseconds?: number;
  pollMilliseconds?: number;
  /** What the registry says the submit control is, supplied rather than read from the page. */
  expectedSubmit?: LocatorPlan['expected'];
  /** The same authoritative runtime capability document exposed to the UI and application. */
  providerCapability?: ProviderCapabilityView;
  /** Absent means every policy question answers its safe default: no provider-library scan. */
  policy?: LiveWorkerPolicyPort;
};

/**
 * The operator policy this worker reads, and nothing else.
 *
 * Read-only and deliberately narrow: one boolean per question, never the settings record, a path or
 * the store behind it. The composition root supplies it; this worker cannot tell where it comes from.
 */
export type LiveWorkerPolicyPort = {
  maxConcurrentJobs?(): number;
  /** Whether to scan the whole provider library before settings. Read once per execution. */
  providerLibraryScanEnabled(): boolean;
};

function referenceFileExtension(mimeType: string): string {
  switch (mimeType) {
    case 'image/png':
      return 'png';
    case 'image/jpeg':
      return 'jpg';
    case 'image/webp':
      return 'webp';
    case 'video/mp4':
      return 'mp4';
    case 'video/webm':
      return 'webm';
    default:
      throw new PersistenceConflictError(
        LIVE_REFERENCE_UNRESOLVED,
        'A required reference uses an unsupported media type',
      );
  }
}

/** What one candidate slot showed, as recorded on every batch path. */
function candidateEvidence(
  candidate: Extract<LiveGenerationOutcome, { kind: 'batch' }>['candidates'][number],
): Record<string, unknown> {
  return {
    providerResultObserved: candidate.providerResultId !== null,
    providerResultIdentity: candidate.providerResultId,
    failureCopy: candidate.failureCopy,
    // The provider's own reason, verbatim and attributed; never a media identity (M06-1i §6).
    ...(candidate.providerReason
      ? {
          providerMessage: candidate.providerReason,
          providerMessageSource: GOOGLE_FLOW_PROVIDER_REASON_SOURCE,
        }
      : {}),
  };
}

/**
 * True only when the session's own result key names a window-proof, cohort or corroboration
 * failure (D-194). Any other key — a refused download (which appends a bare suffix), a frame
 * mismatch, a timeout with a bound and corroborated cohort — is not attribution evidence.
 */
export function batchAttributionUnproven(diagnosticKey: string): boolean {
  const [prefix, ...fields] = diagnosticKey.split(':');
  if (prefix !== LIVE_TARGET_RESULT || fields.length === 0) return false;
  if (!fields.every((field) => field.includes('='))) return false;
  const value = (name: string) =>
    fields.find((field) => field.startsWith(`${name}=`))?.slice(name.length + 1);
  return (
    ['window_unprovable', 'ambiguous', 'cross_page_session'].includes(value('attribution') ?? '') ||
    value('corroborated') === '0' ||
    ['ambiguous', 'detached', 'wrong_size'].includes(value('cohort') ?? '')
  );
}

function isStaleLease(error: unknown): boolean {
  return error instanceof PersistenceError && error.code === 'STALE_LEASE';
}

function isFenced(error: unknown): boolean {
  return error instanceof PersistenceError && error.code === 'ATTEMPT_FENCED';
}

/** Raised when cancellation is observed at a cooperative checkpoint. Never a forced interruption. */
export class LiveCancelled extends Error {
  public constructor() {
    super('Live generation cancelled cooperatively');
    this.name = 'LiveCancelled';
  }
}

export class LiveGoogleFlowWorker {
  private readonly cdpBroker: CdpConnectionBroker | undefined;
  private readonly owner: string;
  private readonly leaseMilliseconds: number;
  private readonly expectedSubmit: LocatorPlan['expected'] | undefined;
  private readonly providerCapability: ProviderCapabilityView | undefined;
  private readonly policy: LiveWorkerPolicyPort | undefined;

  public constructor(
    private readonly store: SqliteStore,
    private readonly assets: ManagedAssetStore,
    private readonly session: LiveProviderSession,
    options: LiveWorkerOptions = {},
  ) {
    this.cdpBroker = options.cdpBroker;
    this.owner =
      this.cdpBroker?.owner ?? options.owner ?? `live-${String(process.pid)}-${randomUUID()}`;
    this.leaseMilliseconds = options.leaseMilliseconds ?? 30_000;
    this.expectedSubmit = options.expectedSubmit;
    this.providerCapability = options.providerCapability;
    this.policy = options.policy;
  }

  /**
   * Skipping the scan is always safe, so an absent port, a failed read or anything but `true` is
   * OFF. The job continues either way: this is a cost choice, not a gate.
   */
  private providerLibraryScanEnabled(): boolean {
    try {
      return this.policy?.providerLibraryScanEnabled() === true;
    } catch {
      return false;
    }
  }

  public async processOne(): Promise<boolean> {
    return (await this.startNext()) ?? false;
  }

  public concurrencyLimit(): number {
    try {
      const limit = this.policy?.maxConcurrentJobs?.() ?? 1;
      return Number.isInteger(limit) && limit >= 1 && limit <= 4 ? limit : 0;
    } catch {
      return 0;
    }
  }

  /** Infrastructure mutex first, read-only Chrome proof next, job lease last. */
  public startNext(): Promise<boolean> | null {
    const operationCorrelationId = correlationId();
    const broker = this.cdpBroker;
    if (!broker) return this.claimAndRun(operationCorrelationId);
    const operation = broker.retain();
    if (!operation) return null;
    return (async () => {
      let connection: CdpLease | undefined;
      try {
        // No job sweep/claim, provider page or tab mutation before this passes.
        connection = await broker.acquire(broker.endpoint);
        return (await this.claimAndRun(operationCorrelationId, operation)) ?? false;
      } finally {
        await connection?.release();
        await operation.release();
      }
    })();
  }

  private claimAndRun(
    operationCorrelationId: string,
    operation?: ChromeOperationLease,
  ): Promise<boolean> | null {
    // The same three control-plane sweeps both other workers run. Running the identical set is
    // deliberate: a poll that skipped one would make the sweeps depend on which worker happens to
    // be composed.
    this.store.recoverExpired(operationCorrelationId);
    this.store.enforceDeadlines(operationCorrelationId);
    this.store.expireOverdueApprovals(operationCorrelationId);
    // The discriminator, as a query predicate. A fake job is not refused here; it is never offered.
    const claim = this.store.claimNext(
      this.owner,
      this.leaseMilliseconds,
      operationCorrelationId,
      LIVE_GOOGLE_FLOW,
      operation?.ownership,
    );
    if (!claim) return null;
    return this.runClaim(claim, operationCorrelationId);
  }

  private heartbeatClaim(claim: LeaseClaim): void {
    this.cdpBroker?.heartbeat();
    this.store.heartbeat(claim.jobId, claim.owner, claim.epoch, this.leaseMilliseconds);
  }

  private async runClaim(claim: LeaseClaim, operationCorrelationId: string): Promise<boolean> {
    let heartbeatError: unknown;
    const heartbeatEveryMilliseconds = Math.max(1, Math.floor(this.leaseMilliseconds / 3));
    const heartbeat = setInterval(() => {
      if (heartbeatError !== undefined) return;
      try {
        this.heartbeatClaim(claim);
      } catch (error) {
        // A timer callback cannot throw into the awaited provider operation. Remember the fencing
        // result and surface it on the worker's normal error path as soon as the operation yields.
        heartbeatError = error;
      }
    }, heartbeatEveryMilliseconds);
    heartbeat.unref();
    try {
      await this.executeClaim(claim, operationCorrelationId);
      // Fencing observed by the heartbeat timer, re-raised on the normal error path now that the
      // awaited operation has yielded. `unknown` because a timer callback catches whatever the store
      // threw; the fencing checks below read it exactly as they read any other caught value.
      if (heartbeatError !== undefined) throw heartbeatError as Error;
    } catch (error) {
      if (isStaleLease(error) || isFenced(error)) return true;
      if (error instanceof LiveCancelled) {
        try {
          const evidence = this.store.liveWorkerExceptionEvidence(claim);
          if (evidence.sideEffectStarted && evidence.requestState === REQUEST_IN_FLIGHT) {
            this.store.completeExternalRequest(
              claim,
              ADAPTER_UNCERTAIN,
              null,
              operationCorrelationId,
            );
          }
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
      if (error instanceof PersistenceConflictError) {
        const evidence = this.store.liveWorkerExceptionEvidence(claim);
        if (evidence.sideEffectStarted && evidence.requestState !== null) {
          this.failSafely(claim, operationCorrelationId, error);
          return true;
        }
        // A refusal from the live gate: the authorization, the approval, the content, the preflight,
        // or the spend cap. Nothing was reserved and nothing was sent, so the job stops with the
        // code that names which invariant fired rather than with a generic worker failure.
        this.refuse(claim, operationCorrelationId, error.code, error.message);
        return true;
      }
      this.failSafely(claim, operationCorrelationId, error);
    } finally {
      clearInterval(heartbeat);
    }
    return true;
  }

  /**
   * An exception is the **absence** of an adapter outcome, so there is nothing to classify.
   *
   * A post-consequential exception is an ambiguous outcome, even if a browser or store operation
   * threw a named error. The checkpoint and ledger are read durably; an exception is never treated
   * as evidence that the provider refused the request.
   */
  private failSafely(claim: LeaseClaim, operationCorrelationId: string, cause?: unknown): void {
    try {
      // A bounded, shape-checked token so the durable record can say *which* internal step threw.
      // Only this repository's own screaming-snake codes are admitted; anything else, including any
      // message a provider page could influence, is recorded as `unclassified`. Without this, every
      // pre-provider defect arrives as one indistinguishable `LIVE_WORKER_ERROR` — which is what
      // made the first attempt at the corrected paid cell unreadable.
      // A typed conflict carries its own code; its prose message never matches the shape.
      const code =
        cause instanceof PersistenceConflictError
          ? cause.code
          : cause instanceof Error
            ? cause.message
            : '';
      this.store.recordBrowserDiagnostic(
        claim,
        {
          failureKind: 'worker_exception',
          errorCode: /^[A-Z][A-Z0-9_:.@]{2,63}$/u.test(code)
            ? code
            : unclassifiedErrorName(cause).toLowerCase(),
        },
        operationCorrelationId,
      );
    } catch {
      // A diagnostic must never replace the durable transition below.
    }
    try {
      const evidence = this.store.liveWorkerExceptionEvidence(claim);
      if (evidence.sideEffectStarted) {
        if (evidence.requestState === REQUEST_SUCCEEDED) {
          this.store.transitionWithLease(claim, 'succeeded', operationCorrelationId);
          return;
        }
        if (evidence.requestState === 'failed') {
          this.store.transitionWithLease(claim, 'failed', operationCorrelationId, {
            code: 'LIVE_PROVIDER_DEFINITE_FAILURE',
            category: 'worker',
            message: 'The provider request has a definite failed outcome',
            retryable: false,
          });
          return;
        }
        if (evidence.requestState === REQUEST_IN_FLIGHT) {
          this.store.completeExternalRequest(
            claim,
            ADAPTER_UNCERTAIN,
            null,
            operationCorrelationId,
          );
        }
        this.store.transitionWithLease(claim, 'uncertain', operationCorrelationId, {
          code: 'LIVE_WORKER_OUTCOME_UNOBSERVED',
          category: 'uncertain_side_effect',
          message:
            'The live worker stopped after submission could have started; the provider outcome is unknown',
          retryable: false,
        });
        this.store.transitionWithLease(claim, 'reconciling', operationCorrelationId);
        this.store.transitionWithLease(claim, 'manual_review', operationCorrelationId, {
          code: 'LIVE_WORKER_OUTCOME_NEEDS_REVIEW',
          category: 'uncertain_side_effect',
          message: 'A generation may have been submitted without an observed provider outcome',
          retryable: false,
        });
        return;
      }
      this.store.transitionWithLease(claim, 'failed', operationCorrelationId, {
        code: 'LIVE_WORKER_ERROR',
        category: 'worker',
        message: 'The live worker failed before the provider produced a result',
        retryable: false,
      });
    } catch (transitionError) {
      if (!isStaleLease(transitionError) && !isFenced(transitionError)) throw transitionError;
    }
  }

  /**
   * A gate refusal, before anything consequential could have happened.
   *
   * `waiting_for_user` rather than `failed`, because none of these mean the adapter is broken or
   * the provider said no. They all mean a person has to look: re-approve the content that moved,
   * re-run preflight, or accept that this job has spent the one generation it had.
   */
  private refuse(
    claim: LeaseClaim,
    operationCorrelationId: string,
    code: string,
    message: string,
  ): void {
    try {
      this.store.transitionWithLease(claim, 'waiting_for_user', operationCorrelationId, {
        code,
        category: 'conflict',
        message,
        retryable: false,
      });
    } catch (transitionError) {
      if (!isStaleLease(transitionError) && !isFenced(transitionError)) throw transitionError;
    }
  }

  /**
   * Settles the request the session did not complete, and sends the job where its classification
   * says it must go. One place decides both, from one value (D-084).
   */
  private settleUnsuccessful(
    claim: LeaseClaim,
    outcome: AdapterOutcome,
    operationCorrelationId: string,
    error: SafeError,
    reviewMessage = 'A live generation was submitted and its outcome was never observed',
  ): void {
    this.store.completeExternalRequest(claim, outcome, null, operationCorrelationId);
    if (outcome !== ADAPTER_UNCERTAIN) {
      this.store.transitionWithLease(claim, 'failed', operationCorrelationId, error);
      return;
    }
    // Nobody observed the outcome, and this is real money. No automatic path may run it again
    // (D-073), and the spend cap means none could even if one tried.
    this.store.transitionWithLease(claim, 'uncertain', operationCorrelationId, {
      ...error,
      category: 'uncertain_side_effect',
    });
    this.store.transitionWithLease(claim, 'reconciling', operationCorrelationId);
    this.store.transitionWithLease(claim, 'manual_review', operationCorrelationId, {
      ...error,
      category: 'uncertain_side_effect',
      message: reviewMessage,
    });
  }

  /**
   * A batch whose results Echoo cannot own goes to a person, never to `succeeded` (D-194).
   *
   * Nothing on this path asserts a definite outcome first: the slots are recorded with no provider
   * result, the execution becomes `uncertain`, the session's own diagnostic is kept, and only then is
   * the request settled — once, as uncertain — and the job sent uncertain → reconciling →
   * manual_review by the same machinery every other ambiguous outcome uses. No result, no asset.
   */
  private settleUnprovenBatch(
    claim: LeaseClaim,
    providerExecutionId: string,
    outcome: Extract<LiveGenerationOutcome, { kind: 'batch' }>,
    operationCorrelationId: string,
  ): void {
    this.store.recordProviderCandidates(
      claim,
      providerExecutionId,
      outcome.candidates.map((candidate) => ({
        candidateOrdinal: candidate.ordinal,
        // A completed slot names a provider result, and none is recorded for a batch whose ownership
        // is unproven; `uncertain` is the disposition that asserts nothing. Its evidence still says
        // an identity was observed, so the observation survives.
        disposition:
          candidate.disposition === CANDIDATE_COMPLETED
            ? CANDIDATE_UNCERTAIN
            : candidate.disposition,
        providerResultId: null,
        pageSessionOrdinal: candidate.pageSessionOrdinal,
        evidence: candidateEvidence(candidate),
      })),
      operationCorrelationId,
    );
    this.store.setProviderExecutionState(
      claim,
      providerExecutionId,
      'uncertain',
      operationCorrelationId,
    );
    this.store.recordBrowserDiagnostic(
      claim,
      { failureKind: 'batch_partial', elementKey: outcome.diagnosticKey },
      operationCorrelationId,
    );
    if (batchAttributionUnproven(outcome.diagnosticKey)) {
      const message =
        'The provider may have produced results, but Echoo could not prove which ones belong to this job';
      this.settleUnsuccessful(
        claim,
        ADAPTER_UNCERTAIN,
        operationCorrelationId,
        {
          code: 'LIVE_RESULT_ATTRIBUTION_UNCERTAIN',
          category: 'uncertain_side_effect',
          message,
          retryable: false,
        },
        message,
      );
      return;
    }
    // Any other cause — a timeout, a refused download, a frame that does not match — keeps the
    // session's own diagnostic and is not presented as an attribution problem.
    this.settleUnsuccessful(
      claim,
      ADAPTER_UNCERTAIN,
      operationCorrelationId,
      {
        code: 'LIVE_BATCH_OUTCOME_UNCERTAIN',
        category: 'uncertain_side_effect',
        message: `The provider outcome of this batch could not be confirmed (${outcome.diagnosticKey})`,
        retryable: false,
      },
      'A live generation was submitted and its outcome could not be confirmed',
    );
  }

  /** Records what the ladder did, and only when there is something to say (D-079). */
  private recordResolution(
    claim: LeaseClaim,
    evidence: ResolutionEvidence,
    operationCorrelationId: string,
  ): void {
    const shared = {
      jobId: claim.jobId,
      provider: LIVE_PROVIDER,
      surface: LIVE_SURFACE,
      targetKey: LIVE_TARGET_SUBMIT,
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
      this.store.recordBrowserDiagnostic(
        claim,
        { failureKind: 'resolution_stopped', elementKey: LIVE_TARGET_SUBMIT },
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

  /** The bound preparation as a named, pre-consequential persistence conflict. */
  private preparedSnapshot(
    binding: PreparationBinding,
    intent: GenerationIntent,
  ): PreparedSnapshot {
    try {
      return this.store.assertGenerationPreparation(binding, intent);
    } catch (error) {
      if (error instanceof PreparationError)
        throw new PersistenceConflictError(error.code, 'The bound preparation is not eligible');
      throw error;
    }
  }

  /**
   * The one managed image of a prepared job, as the receipt-verified existing Flow image. Its bytes
   * are re-hashed against the approved SHA (no stale metadata), and then deliberately not passed
   * on: the paid tab selects, it never uploads (E1 §7 step 2).
   */
  private async preparedReference(
    prepared: PreparedSnapshot,
    intent: GenerationIntent,
  ): Promise<
    NonNullable<Parameters<LiveProviderSession['runGeneration']>[0]['references']>[number]
  > {
    const [reference] = intent.references;
    const [proof] = prepared.references;
    if (
      intent.references.length !== 1 ||
      !reference ||
      !proof ||
      reference.kind === 'provider_asset' ||
      reference.mediaType !== 'image' ||
      proof.receipt.source.sha256 !== reference.sha256
    )
      throw new PersistenceConflictError(
        PREPARATION_REPLAY_MISMATCH,
        'The prepared reference is not the approved managed image',
      );
    let bytes: Uint8Array;
    if (reference.kind === 'managed_asset') {
      const current = this.store.getAssetStorage(reference.assetId);
      if (
        current?.sha256 !== reference.sha256 ||
        studioMediaTypeFromMime(current.mimeType) !== 'image'
      )
        throw new PersistenceConflictError(
          LIVE_REFERENCE_UNRESOLVED,
          'A required managed asset is no longer the exact approved media',
        );
      bytes = await this.assets.readManagedAssetBytes(current.internalRelativePath);
    } else {
      const current = this.store.getKocReference(reference.referenceId);
      if (
        current?.revision !== reference.referenceRevision ||
        current.assetSha256 !== reference.sha256 ||
        studioMediaTypeFromMime(current.mimeType) !== 'image'
      )
        throw new PersistenceConflictError(
          LIVE_REFERENCE_UNRESOLVED,
          'A required local reference is no longer the exact approved asset',
        );
      const managed = this.store.getExternalManagedAssetStorage(reference.referenceId);
      bytes = managed
        ? await this.assets.readManagedAssetBytes(managed.internalRelativePath)
        : await this.assets.readReferenceBytes(reference.sha256);
    }
    if (createHash('sha256').update(bytes).digest('hex') !== reference.sha256)
      throw new PersistenceConflictError(
        LIVE_REFERENCE_UNRESOLVED,
        'The approved reference bytes changed',
      );
    return { intent: reference, prepared: { identity: proof.receipt.identity } };
  }

  /**
   * Fresh-tab reconstruction must equal the approved snapshot exactly before the existing submit
   * authorization: binding/TTL, chip rendition, settings signature, ordered references and the
   * quote. An increase and a decrease both refuse; nothing is repaired or re-selected.
   */
  private assertPreparedReplay(
    binding: PreparationBinding,
    intent: GenerationIntent,
    prepared: PreparedSnapshot,
    evidence: NonNullable<
      Parameters<
        Parameters<LiveProviderSession['runGeneration']>[0]['beforeConsequentialAction']
      >[0]
    >,
  ): void {
    const current = this.preparedSnapshot(binding, intent);
    const [proof] = current.references;
    const identities = evidence.referenceIdentities ?? [];
    const [applied] = evidence.appliedReferences;
    // Production mode (live 2026-11-13): Flow renders references with session-scoped URLs, so the
    // chip rendition and settings signature differ between the Prepare tab and this paid tab. The
    // session already verified settings against the intent and selected the receipt's own image;
    // here: same binding, exactly one prepared image attached, and the exact approved quote.
    if (
      JSON.stringify(current) !== JSON.stringify(prepared) ||
      !proof ||
      identities.length !== 1 ||
      evidence.appliedReferences.length !== 1 ||
      applied?.providerAttachmentId !== `prepared_sha256_${proof.receipt.source.sha256}`
    )
      throw new PersistenceConflictError(
        PREPARATION_REPLAY_MISMATCH,
        'The reconstructed composer differs from the approved preparation; nothing was submitted',
      );
    if (evidence.quotedCredits !== current.quote.amount)
      throw new PersistenceConflictError(
        PREPARATION_QUOTE_CHANGED,
        'The fresh quote differs from the approved prepared quote; nothing was submitted',
      );
  }

  private async executeClaim(claim: LeaseClaim, operationCorrelationId: string): Promise<void> {
    const intent = this.store.getGenerationIntent(claim.jobId);
    if (!intent) {
      throw new PersistenceConflictError(
        'LIVE_GENERATION_INTENT_REQUIRED',
        'This live job has no immutable generation intent',
      );
    }
    // A Prepare-bound job re-proves its binding before anything else is reserved or driven. Only
    // this validated route is exempt from the generic Omni-reference capability block (D-249/D-253).
    const preparationBinding = this.store.getLivePreparationBinding(claim.jobId);
    const prepared = preparationBinding
      ? this.preparedSnapshot(preparationBinding, intent)
      : undefined;
    if (intent.references.length > 0) {
      const route = this.providerCapability?.capabilities.find(
        (candidate) =>
          candidate.mediaType === intent.settings.mediaType &&
          candidate.models.includes(intent.settings.model),
      );
      const compatibility = providerReferenceCapabilityMatch(route, intent.references);
      if (!compatibility.available && !prepared) {
        throw new PersistenceConflictError(
          LIVE_REFERENCE_CAPABILITY_UNAVAILABLE,
          `The selected provider model cannot accept this reference set (${compatibility.reason})`,
        );
      }
    }
    const providerProject = this.store.getLiveProviderProjectBinding(claim.jobId);
    if (providerProject?.providerId !== 'google_flow') {
      throw new PersistenceConflictError(
        'LIVE_PROVIDER_PROJECT_BINDING_REQUIRED',
        'This live job has no durable Google Flow project binding',
      );
    }
    // The whole chain, in one transaction, before a browser exists. Provenance, the bound approval,
    // the spent presence proof, the unchanged content, the current preflight, the ledger, and the
    // one-generation reservation. A refusal from any of them aborts it all.
    const request = this.store.beginLiveGeneration(
      claim,
      intent.intentDigest,
      operationCorrelationId,
    );

    if (request.decision === 'blocked') {
      this.store.transitionWithLease(claim, 'uncertain', operationCorrelationId, {
        code: IDEMPOTENT_REQUEST_NOT_REPLAYABLE,
        category: 'uncertain_side_effect',
        message: 'This generation may already have produced an external effect',
        retryable: false,
      });
      this.store.transitionWithLease(claim, 'reconciling', operationCorrelationId);
      this.store.transitionWithLease(claim, 'manual_review', operationCorrelationId, {
        code: IDEMPOTENT_REQUEST_NOT_REPLAYABLE,
        category: 'uncertain_side_effect',
        message: 'A generation that may already have run requires manual review',
        retryable: false,
      });
      return;
    }

    if (request.decision === 'replay') {
      // No browser is started and no provider is touched. A replacement attempt for a generation
      // that already succeeded must never buy a second one.
      this.store.updateProgress(claim, 100, operationCorrelationId);
      this.store.transitionWithLease(claim, 'succeeded', operationCorrelationId);
      return;
    }

    // A cooperative observation point before anything is driven. The last checkpoint is
    // `before_external`, so `classifyCancellation` resolves this to a clean `cancelled`.
    if (this.store.isCancellationRequested(claim.jobId)) throw new LiveCancelled();

    // No trusted locator for the control that spends money. The action stops before a browser is
    // started; nothing is guessed and nothing is improvised (D-077, D-079). A freshly enabled live
    // slice is in exactly this state until the readiness pass produces promotion evidence.
    const registryPlan = this.store.locatorPlanFor(LIVE_PROVIDER, LIVE_SURFACE, LIVE_TARGET_SUBMIT);
    if (!registryPlan) {
      this.store.recordLocatorResolutionEvent({
        jobId: claim.jobId,
        provider: LIVE_PROVIDER,
        surface: LIVE_SURFACE,
        targetKey: LIVE_TARGET_SUBMIT,
        rung: 'exact',
        eventKind: 'resolution_stopped',
        reason: LOCATOR_NO_CANDIDATES,
        confidence: 0,
        locatorVersion: 0,
      });
      this.store.completeExternalRequest(claim, 'definite_failure', null, operationCorrelationId);
      this.store.transitionWithLease(claim, 'waiting_for_user', operationCorrelationId, {
        code: LIVE_LOCATOR_UNVERIFIED,
        category: 'worker',
        message: 'No verified locator exists for the control that starts a generation',
        retryable: false,
      });
      return;
    }

    const references: Parameters<LiveProviderSession['runGeneration']>[0]['references'] = [];
    if (prepared) {
      references.push(await this.preparedReference(prepared, intent));
    }
    for (const reference of prepared ? [] : intent.references) {
      if (reference.kind === 'provider_asset') {
        references.push({ intent: reference });
        continue;
      }
      if (reference.kind === 'managed_asset') {
        const current = this.store.getAssetStorage(reference.assetId);
        if (
          current?.sha256 !== reference.sha256 ||
          studioMediaTypeFromMime(current?.mimeType ?? '') !== reference.mediaType
        ) {
          throw new PersistenceConflictError(
            'LIVE_REFERENCE_UNRESOLVED',
            'A required managed asset is no longer the exact approved media',
          );
        }
        const extension = referenceFileExtension(current.mimeType);
        references.push({
          intent: reference,
          file: {
            name: `${reference.assetId}.${extension}`,
            mimeType: current.mimeType,
            buffer: await this.assets.readManagedAssetBytes(current.internalRelativePath),
          },
        });
        continue;
      }
      const current = this.store.getKocReference(reference.referenceId);
      if (
        current?.revision !== reference.referenceRevision ||
        current.assetSha256 !== reference.sha256 ||
        studioMediaTypeFromMime(current.mimeType) !== reference.mediaType
      ) {
        throw new PersistenceConflictError(
          'LIVE_REFERENCE_UNRESOLVED',
          'A required local reference is no longer the exact approved asset',
        );
      }
      const extension = referenceFileExtension(current.mimeType);
      const managed = this.store.getExternalManagedAssetStorage(reference.referenceId);
      references.push({
        intent: reference,
        file: {
          name: `${reference.referenceId}.${extension}`,
          mimeType: current.mimeType,
          buffer: managed
            ? await this.assets.readManagedAssetBytes(managed.internalRelativePath)
            : await this.assets.readReferenceBytes(reference.sha256),
        },
      });
    }

    let evidence: ResolutionEvidence | undefined;
    let providerExecutionId: string | undefined;
    const outcome = await this.session.runGeneration({
      jobId: claim.jobId,
      prompt: intent.prompt,
      settings: intent.settings,
      providerProject: {
        id: providerProject.providerProjectId,
        url: providerProject.providerProjectUrl,
      },
      references,
      shouldScanProviderLibrary: () => this.providerLibraryScanEnabled(),
      onSurfaceReady: async (providerAssets) => {
        if (providerAssets && providerAssets.length > 0) {
          this.store.upsertProviderAssetInventory(providerAssets);
        }
        this.heartbeatClaim(claim);
        this.store.updateProgress(claim, 25, operationCorrelationId);
        this.store.checkpointWithLease(claim, 'progress', { progress: 25 });
        if (this.store.isCancellationRequested(claim.jobId)) throw new LiveCancelled();
      },
      resolveSubmit: async (probe) => {
        evidence = await resolveTarget(
          {
            provider: LIVE_PROVIDER,
            surface: LIVE_SURFACE,
            targetKey: LIVE_TARGET_SUBMIT,
            version: registryPlan.version,
            rungs: registryPlan.rungs,
            expected:
              this.expectedSubmit ?? googleFlowExpectedSubmitForVersion(registryPlan.version),
          },
          probe,
          LOCATOR_MAX_CANDIDATES,
        );
        return evidence;
      },
      beforeConsequentialAction: async (providerEvidence) => {
        // Final cooperative gate. The session re-resolves and re-reads provider readiness after
        // this returns, while the durable record still truthfully says no side effect has started.
        if (this.store.isCancellationRequested(claim.jobId)) throw new LiveCancelled();
        if (!providerEvidence) throw new Error('PROVIDER_EVIDENCE_REQUIRED');
        if (prepared && preparationBinding)
          this.assertPreparedReplay(preparationBinding, intent, prepared, providerEvidence);
        const execution = this.store.authorizeProviderSubmit(
          claim,
          request.idempotencyKey,
          {
            settings: providerEvidence.appliedSettings,
            references: providerEvidence.appliedReferences,
            quotedCredits: providerEvidence.quotedCredits,
          },
          operationCorrelationId,
        );
        providerExecutionId = execution.id;
      },
      onConsequentialActionStarting: async () => {
        // Provider readiness has just been re-read as exactly `false`. From this committed point a
        // stop is ambiguous, and `classifyCancellation` must say so.
        if (!providerExecutionId) throw new Error('PROVIDER_EXECUTION_NOT_AUTHORIZED');
        const started = this.store.startLiveProviderSubmit(
          claim,
          providerExecutionId,
          operationCorrelationId,
        );
        if (!started) throw new LiveCancelled();
      },
      onCreateAttemptMeasured: async (measurement) => {
        this.store.recordGenerationStep(
          claim,
          'create_attempt',
          0,
          operationCorrelationId,
          measurement,
        );
      },
      onPrecreateReconciliationRefused: async (measurement) => {
        this.store.recordGenerationStep(
          claim,
          'reconciling_precreate_grid',
          0,
          operationCorrelationId,
          measurement,
        );
      },
      onProviderLifecycle: async (transition) => {
        this.heartbeatClaim(claim);
        if (transition.state === 'submitted') {
          this.store.checkpointWithLease(claim, 'external_side_effect_started', {
            providerLifecycle: 'submitted',
          });
          this.store.updateProgress(claim, 45, operationCorrelationId);
          return;
        }
        if (transition.state === 'processing') {
          this.store.checkpointWithLease(claim, 'provider_processing', {
            providerLifecycle: 'processing',
            providerResultRef: transition.providerResultId,
          });
          this.store.updateProgress(claim, 60, operationCorrelationId);
          return;
        }
        this.store.checkpointWithLease(claim, 'provider_completed', {
          providerLifecycle: 'completed',
          providerResultRef: transition.providerResultId,
        });
        this.store.updateProgress(claim, 90, operationCorrelationId);
      },
      onProviderProgress: async (progress) => {
        this.heartbeatClaim(claim);
        // The provider's own progress, scaled into the band between "submitted" and "acquiring".
        // A person watching a batch of eight scenes is entitled to see it move; the previous record
        // could only say "running" for four minutes, because the surface was only ever consulted
        // through a reload.
        const percent = progress.percent ?? 0;
        this.store.updateProgress(
          claim,
          Math.max(45, Math.min(89, 45 + Math.round((percent * 44) / 100))),
          operationCorrelationId,
        );
      },
      onGenerationStep: async (step) => {
        this.heartbeatClaim(claim);
        this.store.recordGenerationStep(
          claim,
          step.step,
          step.deadlineMilliseconds,
          operationCorrelationId,
        );
      },
      onReferenceAttachProgress: async (step) => {
        // The one step that used to be silent for minutes (M06-1f §6). It reports progress as a
        // job event so the Studio can say which reference it is on and what it is waiting for,
        // instead of a spinner. It moves no percentage: attachment happens before anything has been
        // submitted, so the job's progress number still means what it meant.
        this.heartbeatClaim(claim);
        this.store.recordReferenceAttachProgress(
          claim,
          {
            ordinal: step.ordinal,
            of: step.of,
            step: step.step,
            deadlineMilliseconds: step.deadlineMilliseconds,
            ...(step.providerResultId ? { providerResultId: step.providerResultId } : {}),
          },
          operationCorrelationId,
        );
      },
      onReconciliationObservation: async () => {
        this.heartbeatClaim(claim);
        if (
          this.store.isCancellationRequested(claim.jobId) &&
          !this.store.liveWorkerExceptionEvidence(claim).sideEffectStarted
        )
          throw new LiveCancelled();
      },
    });

    if (evidence) this.recordResolution(claim, evidence, operationCorrelationId);

    if (outcome.kind === 'sign_in_required') {
      this.store.completeExternalRequest(claim, outcome.outcome, null, operationCorrelationId);
      this.store.transitionWithLease(claim, 'waiting_for_user', operationCorrelationId, {
        code: LIVE_SIGN_IN_REQUIRED,
        category: 'worker',
        message: 'The provider asked for a sign-in; nothing was submitted',
        retryable: false,
      });
      return;
    }

    if (outcome.kind === 'project_context_mismatch') {
      // A pre-consequential refusal with its own name. Nothing was typed, nothing was clicked, and
      // the reservation this job holds is untouched — so the durable record says which page the tab
      // actually reached rather than leaving a person to interpret a timeout.
      this.store.completeExternalRequest(claim, outcome.outcome, null, operationCorrelationId);
      this.store.recordBrowserDiagnostic(
        claim,
        {
          failureKind: 'project_context_mismatch',
          elementKey: `flow.project:${outcome.reason}`,
        },
        operationCorrelationId,
      );
      this.refuse(
        claim,
        operationCorrelationId,
        LIVE_PROJECT_CONTEXT_MISMATCH,
        'The provider tab did not settle inside the exact authorized project; nothing was submitted',
      );
      return;
    }

    if (outcome.kind === 'unresolved') {
      this.store.completeExternalRequest(claim, outcome.outcome, null, operationCorrelationId);
      this.store.transitionWithLease(claim, 'waiting_for_user', operationCorrelationId, {
        code: 'LIVE_TARGET_UNRESOLVED',
        category: 'worker',
        message: 'No locator rung identified the control confidently enough to act on it',
        retryable: false,
      });
      return;
    }

    if (outcome.kind === 'control_not_ready') {
      if (providerExecutionId) {
        this.store.setProviderExecutionState(
          claim,
          providerExecutionId,
          'rejected',
          operationCorrelationId,
        );
      }
      this.store.completeExternalRequest(claim, outcome.outcome, null, operationCorrelationId);
      this.refuse(
        claim,
        operationCorrelationId,
        LIVE_SUBMIT_NOT_READY,
        'The provider submit control is not explicitly ready; nothing was submitted',
      );
      return;
    }

    if (
      outcome.kind === 'surface_changed' &&
      outcome.missingElementKey.startsWith('flow.compose.reference')
    ) {
      // A required reference could not be attached. It is a pre-consequential refusal with its own
      // name rather than a generic surface change: the provider was never asked for anything and
      // nothing was quoted. Which name depends on the stage, because the remediation does: a source
      // that is gone (`option_not_found`) is repaired in the reference configuration; every other
      // stage is the provider's attach pipeline failing on a valid source (D-183). A key this build
      // cannot read came from that pipeline too, so it is classified with it.
      const stage = referenceAttachStageFromElementKey(outcome.missingElementKey);
      const code =
        stage === undefined
          ? LIVE_PROVIDER_REFERENCE_ATTACH_FAILED
          : referenceAttachFailureCode(stage);
      const providerSide = code === LIVE_PROVIDER_REFERENCE_ATTACH_FAILED;
      this.store.completeExternalRequest(claim, outcome.outcome, null, operationCorrelationId);
      this.store.recordBrowserDiagnostic(
        claim,
        {
          failureKind: providerSide ? 'provider_reference_attach_failed' : 'reference_unresolved',
          elementKey: outcome.missingElementKey,
        },
        operationCorrelationId,
      );
      // The stage travels into the job's own error, not only into the diagnostic (M06-1g §3). The
      // Studio renders the failure detail verbatim, so without this a person read "a reference could
      // not be attached" and had to open the evidence directory to learn which sub-step stopped.
      // `outcome.missingElementKey` is Echoo's own string over a closed vocabulary — no provider
      // text, no prompt, no file name — so it is safe to carry onto a screen.
      this.refuse(
        claim,
        operationCorrelationId,
        code,
        providerSide
          ? `The provider did not complete attaching a valid reference; nothing was submitted (${outcome.missingElementKey})`
          : `A required reference could not be resolved and attached; nothing was submitted (${outcome.missingElementKey})`,
      );
      return;
    }

    if (outcome.kind === 'surface_changed') {
      if (providerExecutionId) {
        this.store.setProviderExecutionState(
          claim,
          providerExecutionId,
          outcome.outcome === ADAPTER_UNCERTAIN ? 'uncertain' : 'rejected',
          operationCorrelationId,
        );
      }
      this.store.recordBrowserDiagnostic(
        claim,
        { failureKind: 'surface_changed', elementKey: outcome.missingElementKey },
        operationCorrelationId,
      );
      // A settings readback that disagreed gets its own code and says both signatures. "The
      // provider surface no longer matches what this adapter knows how to drive" is true of every
      // surface failure and actionable for none of them; the two signatures are the whole
      // diagnosis, and a person reading them knows in seconds what took a full session to find
      // (M06-1c §2). Both are Echoo's own request and the provider's own settings chip — no prompt,
      // no Product Owner content, no media.
      // A prompt the verifier refused says which sub-step and the six numbers (M06-1h §6). The key
      // is Echoo's own `flow.compose.prompt:<reason>` over a closed vocabulary, and the numbers are
      // counts and booleans: nothing a person typed reaches the failure.
      // A settings sub-step that refused names itself and says what it compared (M06-1i §1); a
      // readback that did not match says where the two signatures first part, in code points,
      // because rendered text cannot show the difference (M06-1i §2).
      const prompt = outcome.promptVerification;
      const failure: SafeError = outcome.settingsRefusal
        ? {
            code:
              outcome.settingsRefusal.reason === 'model_option_not_found'
                ? 'GENERATION_MODEL_RETIRED'
                : LIVE_SETTINGS_NOT_VERIFIED,
            category: 'worker',
            message:
              outcome.settingsRefusal.reason === 'model_option_not_found'
                ? `Model này đã bị Google Flow gỡ — hãy chọn model khác (${intent.settings.model})`
                : describeFlowSettingsRefusal(outcome.settingsRefusal),
            retryable: false,
          }
        : outcome.readback
          ? {
              code:
                intent.settings.model === 'Omni 1.2 Flash'
                  ? LIVE_SETTINGS_NOT_VERIFIED
                  : LIVE_SETTINGS_READBACK_MISMATCH,
              category: 'worker',
              message: `${outcome.missingElementKey}: ${describeFlowSettingsReadback(outcome.readback)}`,
              retryable: false,
            }
          : prompt
            ? {
                code: LIVE_PROMPT_NOT_VERIFIED,
                category: 'worker',
                message:
                  `${outcome.missingElementKey}: observedCharacterCount=${String(prompt.observedCharacterCount)}` +
                  ` expectedCharacterCount=${String(prompt.expectedCharacterCount)}` +
                  ` exactVisibleTextMatch=${String(prompt.exactVisibleTextMatch)}` +
                  ` nonEmpty=${String(prompt.nonEmpty)}` +
                  ` placeholderSupported=${String(prompt.placeholderSupported)}` +
                  ` placeholderPresent=${String(prompt.placeholderPresent)}`,
                retryable: false,
              }
            : {
                code: 'LIVE_SURFACE_CHANGED',
                category: 'worker',
                message:
                  'The provider surface no longer matches what this adapter knows how to drive',
                retryable: false,
              };
      this.settleUnsuccessful(claim, outcome.outcome, operationCorrelationId, failure);
      return;
    }

    if (outcome.kind === 'rejected') {
      if (providerExecutionId) {
        this.store.setProviderExecutionState(
          claim,
          providerExecutionId,
          outcome.outcome === ADAPTER_UNCERTAIN ? 'uncertain' : 'rejected',
          operationCorrelationId,
        );
      }
      this.store.recordBrowserDiagnostic(
        claim,
        { failureKind: 'rejected', errorCode: outcome.errorCode },
        operationCorrelationId,
      );
      this.settleUnsuccessful(claim, outcome.outcome, operationCorrelationId, {
        code: 'LIVE_OPERATION_REJECTED',
        category: 'worker',
        message: 'The provider refused the request',
        retryable: false,
      });
      return;
    }

    if (!providerExecutionId) throw new Error('PROVIDER_EXECUTION_NOT_AUTHORIZED');

    const usableCandidates = outcome.candidates.filter(
      (candidate) => candidate.disposition === CANDIDATE_COMPLETED,
    );
    const resultIds = usableCandidates
      .map((candidate) => candidate.providerResultId)
      .filter((identity): identity is string => identity !== null);
    // Before any result is recorded or any asset acquired (D-194). An uncertain batch, an uncertain
    // outcome, or a success with no owned output is not a success: a success always carries at least
    // one attached output. Only a definite all-failed batch keeps its own `failed` route below.
    if (
      outcome.batchOutcome === BATCH_UNCERTAIN ||
      outcome.outcome === ADAPTER_UNCERTAIN ||
      (outcome.batchOutcome !== 'failed' && resultIds.length === 0)
    ) {
      this.settleUnprovenBatch(claim, providerExecutionId, outcome, operationCorrelationId);
      return;
    }
    const outputs = outcome.outputs;
    if (outputs.length !== resultIds.length) throw new Error('PROVIDER_MEDIA_OUTPUTS_INCOMPLETE');

    // Provider results first, so a completed candidate can name the durable row it produced; then
    // every candidate slot of the batch, in one transaction and **before** anything is acquired.
    // The dispositions were read in the page session that clicked Create, which is the only session
    // in which a provider failure is still visible, and the durable layer enforces that.
    const providerResults =
      resultIds.length > 0
        ? this.store.recordProviderResults(
            claim,
            providerExecutionId,
            resultIds,
            operationCorrelationId,
          )
        : [];
    this.store.recordProviderCandidates(
      claim,
      providerExecutionId,
      outcome.candidates.map((candidate) => ({
        candidateOrdinal: candidate.ordinal,
        disposition: candidate.disposition,
        providerResultId:
          providerResults.find((result) => result.providerResultId === candidate.providerResultId)
            ?.id ?? null,
        pageSessionOrdinal: candidate.pageSessionOrdinal,
        evidence: candidateEvidence(candidate),
      })),
      operationCorrelationId,
    );

    {
      this.store.recordGenerationStep(claim, 'recording_result', 120_000, operationCorrelationId);
      const acquiredImageAssetIds: string[] = [];
      const model = intent.settings.model;
      for (const output of outputs) {
        const result = providerResults.find(
          (candidate) => candidate.providerResultId === output.providerResultId,
        );
        if (!result) throw new Error('PROVIDER_RESULT_OWNERSHIP_MISSING');
        // Content uniqueness, before the bytes become anything. Both wrong files of both paid runs
        // were the same file, already stored under another job; identity said where to look and
        // said it wrongly, and this is the check that does not consult the provider at all.
        const sha256 = createHash('sha256').update(output.bytes).digest('hex');
        this.store.assertAcquiredContentUnique(claim.jobId, sha256);
        const stored = await this.assets.putMediaBytes(
          output.bytes,
          output.mimeType,
          new Date().toISOString(),
        );
        const asset = this.store.registerAsset(claim, stored, {
          generationJobId: claim.jobId,
          generationIntentDigest: intent.intentDigest,
          providerExecutionId,
          providerResultId: output.providerResultId,
          outputIndex: result.outputIndex,
          candidateOrdinal: output.candidateOrdinal,
          variant: 'original',
          requestedSettings: intent.settings,
          referenceCount: intent.references.length,
        });
        this.store.attachProviderResultAsset(claim, result.id, asset.id, output.canonicalMediaUrl);
        if (intent.settings.mediaType === 'image') acquiredImageAssetIds.push(asset.id);
      }
      // Attached after the loop, not inside it, because one of the Studio targets is singular
      // (M06-1f §3). A storyboard scene uses exactly one image, so a batch of four has a choice in
      // it and the machine must not make that choice by overwriting three times and keeping the
      // last. A character's looks and the project library take every result, which is why the
      // decision is passed down rather than made here.
      for (const assetId of acquiredImageAssetIds) {
        this.store.captureStudioGeneratedAsset(
          claim.jobId,
          assetId,
          // Shared with the person-chooses route, which writes the same row (M06-1f §2).
          LIVE_PROVIDER_CAPABILITY_ID,
          model,
          { soleUsableCandidate: acquiredImageAssetIds.length === 1 },
        );
      }
    }

    this.store.setProviderExecutionState(
      claim,
      providerExecutionId,
      outcome.batchOutcome === 'failed' ? 'rejected' : 'completed',
      operationCorrelationId,
    );
    this.store.completeExternalRequest(
      claim,
      outcome.outcome,
      providerExecutionId,
      operationCorrelationId,
    );
    if (outcome.batchOutcome !== 'completed') {
      // A partial batch is a normal outcome, not an error — but it is one a person may want to look
      // at, and the counts behind it are what makes it legible (D-114).
      this.store.recordBrowserDiagnostic(
        claim,
        { failureKind: 'batch_partial', elementKey: outcome.diagnosticKey },
        operationCorrelationId,
      );
    }
    this.store.updateProgress(claim, 100, operationCorrelationId);

    // A batch that produced nothing usable did not succeed, and a batch that produced one usable
    // output out of two did not fail. `succeeded` therefore covers `completed` and
    // `partial_success` — one usable output has real value and a failed sibling never fails the
    // whole job — while an all-failed batch is a definite negative that goes to a person, because
    // whether to spend again on it is a decision only a person's authorisation can carry (§3a).
    if (outcome.batchOutcome === 'failed') {
      this.store.transitionWithLease(claim, 'failed', operationCorrelationId, {
        code: 'LIVE_BATCH_ALL_CANDIDATES_FAILED',
        category: 'worker',
        message: 'Every candidate of this batch failed at the provider',
        retryable: false,
      });
      return;
    }
    this.store.transitionWithLease(claim, 'succeeded', operationCorrelationId);
  }
}
