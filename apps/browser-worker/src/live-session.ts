/**
 * The narrow surface the **live** worker is allowed to ask a browser for (M04A).
 *
 * Deliberately the same shape as `./session`, and deliberately a separate type. Same shape because
 * D-074's rule has not changed: every method names a step of an interaction the adapter already
 * knows how to perform, and there is no "find an element" and no "run this script", because a port
 * that could express those is a port through which an agent could later be substituted for
 * deterministic code (D-057).
 *
 * Separate type because the two describe different worlds. The fixture session drives a page this
 * repository wrote, offline, for free. This one drives a page Google wrote, online, and spends the
 * user's money doing it. Collapsing them into one port with a provider parameter would put a fake
 * run and a paid run on one code path and make the difference a value on it — which is exactly the
 * shape D-087 forbids at the job level, and it would be no better here.
 */

import type { PreparedImageIdentity } from '../../../packages/contracts/src/generation-preparation';
import type {
  AdapterOutcome,
  AppliedGenerationReference,
  BatchOutcome,
  CandidateDisposition,
  GenerationReferenceIntent,
  GenerationSettings,
  ProviderAssetInventoryView,
} from '../../../packages/contracts/src/index';
import type { FlowProjectContextRefusalReason } from './flow-project-identity';
import type {
  FlowSettingsReadback,
  GoogleFlowSettingsRefusal,
} from './google-flow-settings-refusal';
import type { DomProbe, ResolutionEvidence } from './resolution';

/**
 * What the live session observed, in the typed vocabulary (KI-108).
 *
 * `outcome` is a required field on every variant and is not derivable from `kind`, for exactly the
 * reason `./session` gives: only the session knows which side of the submit click it stopped on.
 *
 * **The success boundary is the point of this union.** Three things a naive adapter would conflate:
 *
 *  - the provider *accepted* the request — the click landed and a generation exists;
 *  - the provider exposes an in-progress tile whose identity may still be transient;
 *  - a completed media-bearing tile has one provider-owned identity stable over consecutive reads.
 *
 * Only the third is M04 `definite_success`, and only it produces `kind: 'result'`. Managed media
 * capture is deliberately M05: M04 may not open the provider's media context menu or call an
 * internal endpoint. A run that reached either of the first two and no further is `uncertain`, and
 * `accepted` lets the durable record distinguish that residue from a pre-submit refusal.
 */
export type LiveGenerationOutcome =
  /**
   * The batch reached a terminal shape, and every candidate slot in it has a disposition.
   *
   * One variant rather than a success and a failure variant, because a batch is **candidate
   * generation**: an x2 returning one good output and one provider failure is an ordinary outcome
   * that the previous `result`-or-nothing shape had no way to express, and expressing it as a
   * failure threw away an output somebody can use. `batchOutcome` says how the job came out;
   * `candidates` says what happened to each slot, including the slots that produced nothing.
   */
  | {
      kind: 'batch';
      outcome: AdapterOutcome;
      batchOutcome: BatchOutcome;
      candidates: Array<{
        ordinal: number;
        disposition: CandidateDisposition;
        providerResultId: string | null;
        failureCopy: string | null;
        /**
         * The provider's own words for a failed candidate, verbatim, or null (M06-1i §6). Withheld
         * whole when it may quote the prompt.
         */
        providerReason?: string | null;
        /** Zero on every terminal disposition: it was read in the session that submitted. */
        pageSessionOrdinal: number;
      }>;
      outputs: Array<{
        candidateOrdinal: number;
        providerResultId: string;
        bytes: Uint8Array;
        mimeType: 'image/png' | 'image/jpeg' | 'image/webp' | 'video/mp4' | 'video/webm';
        canonicalMediaUrl: string | null;
      }>;
      /** Counts and classifications behind the outcome, for the durable diagnostic (D-114). */
      diagnosticKey: string;
      accepted: boolean;
    }
  /** The surface stated a refusal. An observation, therefore a definite negative. */
  | { kind: 'rejected'; outcome: AdapterOutcome; errorCode: string }
  /**
   * The page did not contain what the adapter knows how to drive. `accepted` distinguishes the two
   * genuinely different cases behind one kind: a missing prompt field before anything was typed is
   * a definite negative, and a result that never appeared after the submit is not.
   */
  | {
      kind: 'surface_changed';
      outcome: AdapterOutcome;
      missingElementKey: string;
      accepted: boolean;
      /**
       * What the adapter expected and what it read, when the refusal was a readback comparison.
       *
       * Present only where a comparison actually happened, so absence means "this failure was not a
       * mismatch" rather than "the values were not recorded". It carries Echoo's own requested
       * settings and the provider's own rendered settings chip — never a prompt, never Product
       * Owner content, never provider media — because a person told only that "the surface changed"
       * cannot act, and this is the difference between diagnosing the fault in seconds and losing a
       * session to it (M06-1c §2).
       */
      readback?: Pick<FlowSettingsReadback, 'expected' | 'observed' | 'differences'>;
      /**
       * Which settings sub-step refused and what it compared (M06-1i §1).
       *
       * Present only for a sub-step refusal. A readback mismatch carries `readback` instead, so the
       * two are never confused again: before this, a sub-step refusal was reported through the
       * readback's signatures even when they matched.
       */
      settingsRefusal?: GoogleFlowSettingsRefusal;
      /**
       * The prompt verifier's six numbers, when the refusal was the prompt step (M06-1h §6).
       *
       * Counts and booleans only. The call site used to compute these and throw them away, which is
       * why a refusal that recurred across two sittings could not say which of its causes it was.
       */
      promptVerification?: {
        observedCharacterCount: number;
        expectedCharacterCount: number;
        exactVisibleTextMatch: boolean;
        nonEmpty: boolean;
        placeholderSupported: boolean;
        placeholderPresent: boolean;
      };
    }
  /** The resolution ladder refused. Nothing typed, nothing clicked; the page is as it was found. */
  | { kind: 'unresolved'; outcome: AdapterOutcome; evidence: ResolutionEvidence }
  /**
   * The provider asked for a sign-in instead of showing the composition surface.
   *
   * Its own variant rather than a `surface_changed`, because it means something a person can fix in
   * the window Echoo already opened, and because collapsing it would hide the one failure mode this
   * slice most expects. A definite negative: the ladder had not run, nothing was typed, nothing was
   * clicked, and nothing was charged.
   */
  | { kind: 'sign_in_required'; outcome: AdapterOutcome }
  /** The current provider control is identified but does not explicitly report ready. */
  | { kind: 'control_not_ready'; outcome: AdapterOutcome }
  /**
   * The owned tab did not settle inside the exact authorized provider project.
   *
   * Its own variant, and that is the whole correction: before it existed, a redirect to a generic
   * Flow landing page or another project produced no refusal at all. It fell into the bounded
   * composer-hydration wait and presented as a hang, which is the one failure shape a durable
   * record cannot explain. A definite negative — the assertion runs immediately after navigation,
   * before the composer is resolved, before anything is typed, and long before anything is clicked.
   */
  | {
      kind: 'project_context_mismatch';
      outcome: AdapterOutcome;
      reason: FlowProjectContextRefusalReason;
      observedProjectId: string | null;
    };

/** Fixed internal refusal code for a provider control that is not currently safe to activate. */
export const LIVE_SUBMIT_NOT_READY = 'LIVE_SUBMIT_NOT_READY';

/**
 * One live generation, from a fresh browser context to a discarded one.
 *
 * `beforeConsequentialAction` runs all final gates. The session then resolves the current control
 * again and re-reads provider readiness. Only after that succeeds does
 * `onConsequentialActionStarting` durably mark the side-effect boundary immediately before click.
 * `onProviderLifecycle` durably mirrors provider submission, processing, and completion while the
 * owned tab remains alive. `onReconciliationObservation` renews ownership and checks cooperative
 * cancellation throughout a long provider operation.
 */
export type LiveProviderSession = {
  recoverResult?(target: ResultRecoveryTarget): Promise<RecoveredProviderOutput[]>;
  runGeneration(input: {
    /**
     * The durable job this generation belongs to. It names the evidence files and does nothing else
     * (M06-1i §11); optional only because rehearsals and fixtures have no job.
     */
    jobId?: string;
    prompt: string;
    settings?: GenerationSettings;
    /** Durable per-job identity; never inferred from whichever Flow project is already open. */
    providerProject?: { id: string; url: string };
    references?: Array<
      | {
          intent: Extract<
            GenerationReferenceIntent,
            { kind: 'local_managed_asset' | 'managed_asset' }
          >;
          file: { name: string; mimeType: string; buffer: Uint8Array };
        }
      | { intent: Extract<GenerationReferenceIntent, { kind: 'provider_asset' }> }
      | {
          /**
           * WS-B1-GEN E2 prepared route only: the managed image is selected as the already
           * verified existing Flow image named by the server-held F1 receipt. No bytes travel and
           * nothing is uploaded; an absent, duplicated or retyped image refuses.
           */
          intent: Extract<
            GenerationReferenceIntent,
            { kind: 'local_managed_asset' | 'managed_asset' }
          >;
          prepared: { identity: PreparedImageIdentity };
        }
    >;
    /**
     * Whether this execution scans the whole provider library before settings. Asked exactly once,
     * immediately before that decision. Absent, or anything other than `true`, means no scan;
     * `onSurfaceReady` is then called with an empty list at the same point.
     */
    shouldScanProviderLibrary?: () => boolean;
    /** The composition surface is loaded and a person is signed in. Nothing consequential yet. */
    onSurfaceReady: (
      providerAssets?: Array<
        Pick<
          ProviderAssetInventoryView,
          'providerAssetId' | 'mediaKind' | 'stableLabel' | 'canonicalMediaUrl'
        >
      >,
    ) => Promise<void>;
    resolveSubmit: (probe: DomProbe) => Promise<ResolutionEvidence>;
    beforeConsequentialAction: (evidence?: {
      appliedSettings: GenerationSettings;
      appliedReferences: AppliedGenerationReference[];
      quotedCredits: number;
      /** Chip identities read twice after attachment; compared by the prepared route only. */
      referenceIdentities?: readonly string[];
      /** The exact settings read-back signature behind the quote; prepared route only. */
      settingsSignature?: string | null;
    }) => Promise<void>;
    onConsequentialActionStarting: () => Promise<void>;
    /** Persisted after the click attempt; measured immediately around the bounded critical path. */
    onCreateAttemptMeasured?: (measurement: {
      finalBaselineAt: string;
      createAttemptAt: string;
      toctouGapMilliseconds: number;
      reconciliationReads: number;
      reconciliationAbsorbed: number;
    }) => Promise<void>;
    /** Failure-only durable measurement; no Create attempt follows it. */
    onPrecreateReconciliationRefused?: (measurement: {
      reconciliationReads: number;
      reconciliationAbsorbed: number;
      reconciliationReason: string;
    }) => Promise<void>;
    onProviderLifecycle: (transition: {
      state: 'submitted' | 'processing' | 'completed';
      providerResultId?: string;
      elapsedMilliseconds: number;
    }) => Promise<void>;
    /**
     * The provider's own progress for this generation, as it renders it.
     *
     * MACHINE-OBSERVED: a processing tile carries a live `loading-percentage`. A page that renders a
     * moving percentage is a page that updates itself, which is why reload-as-read is no longer the
     * mechanism — and it means a person can be shown real progress rather than a spinner.
     */
    onProviderProgress?: (progress: {
      percent: number | null;
      completed: number;
      failed: number;
      pending: number;
    }) => Promise<void>;
    /**
     * Where reference attachment has got to, while it is still going (M06-1f §6).
     *
     * The step between verified settings and the submit click can take minutes for a large upload,
     * and before this it reported nothing at all — so a person watching the Studio saw a spinner and
     * an evidence directory that stopped four files earlier. Optional because a session that
     * attaches nothing has nothing to report.
     */
    onGenerationStep?: (step: {
      step:
        | 'typing_prompt'
        | 'reading_quote'
        | 'establishing_baseline'
        | 'reconciling_precreate_grid'
        | 'create_attempt'
        | 'waiting_provider'
        | 'downloading';
      deadlineMilliseconds: number;
    }) => Promise<void>;
    onReferenceAttachProgress?: (step: {
      ordinal: number;
      of: number;
      step: string;
      /** The bound the session is enforcing for this sub-step, so the Studio never guesses one. */
      deadlineMilliseconds: number;
      providerResultId?: string;
    }) => Promise<void>;
    onReconciliationObservation: () => Promise<void>;
  }): Promise<LiveGenerationOutcome>;
};

/** How many live sessions were actually started. Lets a test assert a fake job started none. */
export type CountingLiveProviderSession = LiveProviderSession & { launches: number };
import type {
  RecoveredProviderOutput,
  ResultRecoveryTarget,
} from '../../../packages/contracts/src/result-recovery';
