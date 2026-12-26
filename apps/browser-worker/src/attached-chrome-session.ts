import type { CdpConnectionPort, CdpLease } from './cdp-broker';
import type {
  PreparationComposerPort,
  PreparationRead,
  SourceImageObservation,
} from './generation-preparation-worker';
import {
  PreparationError,
  DURATION_MISMATCH_SEPARATOR,
  canonicalPreparationJson,
  type FrozenPreparationRequest,
  type PreparedImageIdentity,
  type PreparedReferenceProof,
  type VerifiedReferenceReceipt,
} from '../../../packages/contracts/src/generation-preparation';
import {
  flowLengthMatches,
  setFlowSliderLength,
  type FlowLengthObservation,
} from './google-flow-duration';
// `@playwright/test` rather than `playwright`, for the reason `./playwright-session` gives: it is
// the package this repository declares, and the bare `playwright` package is only present as its
// transitive dependency.
import {
  type Browser,
  type BrowserContext,
  type Download,
  type ElementHandle,
  type Locator,
  type Page,
  type Request,
  type Response,
} from '@playwright/test';
import { createHash } from 'node:crypto';
import {
  ADAPTER_DEFINITE_FAILURE,
  ADAPTER_DEFINITE_SUCCESS,
  ADAPTER_UNCERTAIN,
  chromeDebugEndpoint,
  LIVE_ATTACH_INSTRUCTION,
  LIVE_ATTACH_NO_CONTEXT,
  LIVE_ATTACH_UNREACHABLE,
  LIVE_PROVIDER,
  LIVE_SIGN_IN_REQUIRED,
  LIVE_SURFACE,
  type AppliedGenerationReference,
  type CandidateObservation,
  type GenerationSettings,
  type LocatorRung,
  CANDIDATE_COMPLETED,
} from '../../../packages/contracts/src/index';
import {
  GOOGLE_FLOW_IMAGE_RECONCILIATION_MAXIMUM_MILLISECONDS,
  GOOGLE_FLOW_RECONCILIATION_POLL_INTERVAL_MILLISECONDS,
  GOOGLE_FLOW_SETTINGS_CONTROL,
  GOOGLE_FLOW_SUBMISSION_ACKNOWLEDGEMENT_TIMEOUT_MILLISECONDS,
  GOOGLE_FLOW_SURFACE,
  GOOGLE_FLOW_VIDEO_RECONCILIATION_MAXIMUM_MILLISECONDS,
  googleFlowIconSubmitCandidate,
} from './google-flow-surface';
import { captureArmedComposerEvidence } from './composer-evidence';
import {
  evaluateFlowProjectContext,
  flowProjectContextDiagnostic,
  flowProjectIdsFromHrefs,
  parseFlowProjectId,
  type FlowProjectContextEvaluation,
} from './flow-project-identity';
import {
  GOOGLE_FLOW_ZERO_COST_SMOKE_CONFIGURATIONS,
  GOOGLE_FLOW_ZERO_COST_SMOKE_FLAG,
  GOOGLE_FLOW_RECOGNIZED_VIDEO_MODELS,
  GOOGLE_FLOW_AUTHORIZED_IMAGE_MODELS,
  isConsequentialFlowControlName,
  flowChipModelName,
  flowAspectRatioChipToken,
  flowControlNameDenotesModel,
  flowModelVisibleNames,
  type GOOGLE_FLOW_ALLOWED_SETTING_LABELS,
  GOOGLE_FLOW_OBSERVED_SETTING_VISIBLE_NAMES,
  normalizeFlowVisibleName,
  resolveAuthorizedImageModel,
  resolveAuthorizedVideoModel,
  resolveExactAllowedSetting,
  googleFlowSettingsSignatureHasFixedSetting,
  parseGoogleFlowCreditQuote,
  runGoogleFlowZeroCostSmoke,
  type GoogleFlowSmokeAcceptance,
  type GoogleFlowSmokeConfiguration,
  type GoogleFlowSmokeResult,
  type GoogleFlowPromptClearEvidence,
  type GoogleFlowPromptVerificationEvidence,
  type VisibleOption,
} from './google-flow-zero-cost-smoke';
import { providerReasonFromFragments } from './google-flow-provider-reason';
import {
  compareFlowSettingsSignature,
  firstSignatureDifference,
  settingsInteractionCause,
  type FlowSettingsReadback,
  type GoogleFlowSettingsRefusal,
  type GoogleFlowSettingsRefusalReason,
  type GoogleFlowSettingsStep,
} from './google-flow-settings-refusal';
import type { DomProbe, ResolutionEvidence } from './resolution';
import type { LiveGenerationOutcome, LiveProviderSession } from './live-session';
import {
  captureSettingsEvidence,
  createAtomicSurfaceEvidenceProbe,
  descriptorProbeAgreesWithElements,
  matchesExactSurfaceControlDescriptor,
  matchesSettingsControlDescriptor,
  observeInteractiveElement,
  sanitizeCapturedString,
  SURFACE_SETTINGS_CONTROL_CANDIDATE_LIMIT,
  type InteractiveSnapshotRequest,
  type RawInteractiveElementObservation,
  type SurfaceEvidenceContext,
  type SurfaceEvidenceProbe,
  type SurfaceEvidenceRecorder,
  type SurfaceEvidenceElementObservation,
  type SurfaceDescriptorProbeEvaluation,
  type ExactSurfaceControlDescriptor,
  type SurfaceSettingsCapturePort,
  type SurfaceSettingsControlDescriptor,
} from './surface-evidence';
import { ZeroCostSmokeJournal } from './zero-cost-smoke-journal';
import {
  PostCreateNetworkRecorder,
  emptyPostCreateNetworkEvidence,
  type PostCreateNetworkEvidence,
} from './post-create-network-evidence';
import {
  attributeGoogleFlowInventory,
  googleFlowInventoryReadIsValid,
  GOOGLE_FLOW_GENERATING_TILE_CLASS_TOKENS,
  isGoogleFlowProviderResultId,
  reconcileGoogleFlowPrecreateInventory,
  resultInventoryIdentitiesAgree,
  type GoogleFlowLifecycleTransition,
  type GoogleFlowPrecreateRefusalReason,
  type GoogleFlowResultInventoryItem,
  isGeneratingProviderResultTile,
  isSettledProviderResultTile,
  type GoogleFlowResultInventory,
} from './google-flow-reconciliation';
import {
  GOOGLE_FLOW_POLICY_REFUSAL_COPY_SHAPE,
  GOOGLE_FLOW_PROVIDER_FAILURE_COPY_SHAPE,
  parseGoogleFlowLoadingPercentage,
  reconcileGoogleFlowBatch,
  type GoogleFlowCandidateObservation,
  type GoogleFlowCohortRead,
  type GoogleFlowFailureCopyShape,
} from './google-flow-batch-cohort';
import type { GoogleFlowReferenceAttachStage } from './google-flow-reference-attach';

/**
 * What one non-consequential readiness pass observed on the authorized project.
 *
 * Counts, booleans, and provider-owned control names. Deliberately no page text, no library labels,
 * and no composer content: library labels may carry a person's prompt, and this record exists to be
 * written into the durable surface map.
 */
export type GoogleFlowProjectReadinessObservation = {
  authorizedProjectId: string | null;
  settledProjectContext: FlowProjectContextEvaluation | null;
  hydratedProjectContext: FlowProjectContextEvaluation | null;
  pageProjectIds: string[];
  composerResolved: boolean;
  settingsSurfaceOpened: boolean;
  settingsControlNames: string[];
  creditQuoteLinePresent: boolean;
  referencePickerOpened: boolean;
  providerAssetCount: number;
  providerImageAssetCount: number;
  /** Canonical provider identities, so a required reference can be shown reachable before it is used. */
  providerAssetIds: string[];
  resultTileCount: number;
  /**
   * Whether the result grid reports the same identities twice, across a hover that provokes the
   * transient inline video element.
   *
   * This is the property attribution depends on: before/after set difference is only meaningful if
   * a tile keeps one identity while nothing about it changes. It is measured here, for free, because
   * measuring it on a paid run means measuring it after the money is gone.
   */
  resultIdentityStability: { first: number; second: number; added: number; removed: number } | null;
  downloadAffordancePresent: boolean;
  /** Named failure from the production tile lookup or original acquisition path. */
  downloadLookupReason: string | null;
  downloadVariantNames: string[];
  forbiddenNeighbourNames: string[];
  /**
   * The result of acquiring one **already existing** original through the production path.
   *
   * Free, and the point of doing it here rather than trusting the menu labels: acquisition is the
   * step that runs after the money is spent, so it is the one step that must never first be
   * exercised on a paid result. Nothing is persisted — the bytes are hashed and discarded.
   */
  acquiredExistingOriginal: {
    providerResultId: string;
    sizeBytes: number;
    mimeType: string;
    sha256: string;
    deliveryVariantLabel: string | null;
  } | null;
  signInRequired: boolean;
};

/**
 * What a read-only attribution diagnostic observed about media that already exists.
 *
 * Facts and counts only, and no field through which anything could be acted on.
 */
export type GoogleFlowAttributionObservation = {
  projectContext: FlowProjectContextEvaluation | null;
  gridTileCount: number;
  gridIdentityCount: number;
  results: Array<{
    providerResultId: string;
    matchingTiles: number;
    videoReady: boolean;
    originalDownloadResolves: boolean;
    deliveryVariantNames: string[];
  }>;
};

/**
 * Where a reference attachment stopped.
 *
 * A closed vocabulary of steps, not free text: it travels into the durable diagnostic, so it carries
 * only names this repository owns.
 */
/** Where the attachment step is, while it is still going (M06-1f §6). */
export type GoogleFlowReferenceAttachStepName =
  | 'composer_ready'
  | 'opening_picker'
  | 'choosing_source'
  | 'supplying_bytes'
  | 'resolving_picker_identity'
  | 'confirming_chip'
  | 'synchronizing_grid_identity'
  | 'grid_identity_appeared'
  | 'grid_identity_settled';

export type GoogleFlowReferenceAttachStep = {
  /** Which reference of the intent, 1-based. `0` before any has started. */
  ordinal: number;
  of: number;
  step: GoogleFlowReferenceAttachStepName;
  /**
   * The bound this adapter is enforcing for this sub-step, in milliseconds (M06-1g §3).
   *
   * It travels with the observation rather than being looked up by whoever renders it. The Studio
   * shows elapsed against remaining so a wait that is progressing looks different from one that is
   * stuck, and the only honest source for "how long this may take" is the run that is taking it —
   * a constant re-stated in the browser would be a second copy free to drift from the adapter's.
   */
  deadlineMilliseconds: number;
  /** Safe canonical grid identity, present only after the picker UUID has bridged to the grid. */
  providerResultId?: string;
};

export type { GoogleFlowReferenceAttachStage } from './google-flow-reference-attach';

/**
 * What the ingredient picker's own surface shows (REFERENCE-UPLOAD-EMPTY-LIBRARY-01). An empty
 * library is a valid open state; a half-drawn frame is `unknown`, never empty.
 */
type GoogleFlowPickerState = 'closed' | 'open_empty' | 'open_populated' | 'unknown';

/**
 * One reading of the picker: the state and the counts that produced it. The counts travel with a
 * `picker_state_unknown` refusal so the next one says which assumption failed, and they always come
 * from the same reading as the state — never a second read of a live surface.
 */
type GoogleFlowPickerProbe = {
  state: GoogleFlowPickerState;
  /** How many of the picker's three controls were visible (0–3). */
  markers: number;
  /** Visible options, counted up to the rendered-window bound. */
  options: number;
  /** Whether the empty-library line was visible inside the picker. */
  emptyLine: boolean;
};

/** Counts only, in the closed `key=value` style of `:observed=`: never provider text. */
function pickerProbeDiagnostic(probe: GoogleFlowPickerProbe): string {
  return `markers=${String(probe.markers)}:options=${String(probe.options)}:emptyLine=${
    probe.emptyLine ? '1' : '0'
  }`;
}

function isIngredientPickerOpen(
  state: GoogleFlowPickerState,
): state is Extract<GoogleFlowPickerState, 'open_empty' | 'open_populated'> {
  return state === 'open_empty' || state === 'open_populated';
}

/**
 * What one zero-cost rehearsal of the pre-submit sequence measured.
 *
 * Counts, booleans, timings, and the provider's own settings signature. No page text and no field
 * through which anything could be acted on.
 */
export type GoogleFlowRehearsalObservation = {
  projectContext: FlowProjectContextEvaluation | null;
  settingsApplied: boolean;
  settingsSignature: string | null;
  referenceAttached: boolean;
  referenceAttachStage: GoogleFlowReferenceAttachStage | null;
  referenceAttachCount: number | null;
  quotedCredits: number | null;
  samples: Array<{
    elapsedMilliseconds: number;
    identities: number;
    added: number;
    agrees: boolean;
  }>;
  /** When the first new identity appeared after the reference was attached. */
  firstArrivalMilliseconds: number | null;
  /** When consecutive reads began agreeing and kept agreeing to the end of the window. */
  settledMilliseconds: number | null;
  /** Whether the exact pre-click baseline predicate succeeds right now. */
  baselineAgrees: boolean;
};

/** Safe identity facts observed from one picker option. No URL or query material can fit here. */
export type GoogleFlowPickerIdentityObservation = {
  originClass: 'flow-content.google' | 'flow.google.com' | 'lh3.googleusercontent.com' | 'other';
  redactedPathShape: '/image/<media-id>' | '/asb/<opaque>' | '/video/<opaque>' | 'other';
  pathMediaId: string | null;
  pickerDataMediaId: string | null;
  canonicalProviderIdentity: string;
};

type ReferencePreparationObservation = {
  ordinal: number;
  sample: number;
  model: string | null;
  mode: 'Frames' | 'Ingredients' | null;
  length: string;
  referenceCount: number | null;
};

export type GoogleFlowReferenceSettlementTiming = {
  ordinal: number;
  bytesSuppliedMilliseconds: number | null;
  pickerIdentityResolvedMilliseconds: number | null;
  chipConfirmedMilliseconds: number | null;
  gridIdentityAppearedMilliseconds: number | null;
  gridIdentitySettledMilliseconds: number | null;
  genericGridDeltaMilliseconds: number | null;
  picker: GoogleFlowPickerIdentityObservation | null;
  gridDataMediaId: string | null;
  gridProviderIdentity: string | null;
  gridDomIndex: number | null;
  gridTileCountAtAppearance: number | null;
};

/** One zero-submit batch used only to measure reference settlement. */
export type GoogleFlowReferenceSettlementObservation = {
  startedAt: string;
  finishedAt: string;
  projectContext: FlowProjectContextEvaluation | null;
  settingsApplied: boolean;
  providerAssetCountBefore: number | null;
  providerAssetCountAfter: number | null;
  gridTileCountBefore: number | null;
  gridTileCountAfter: number | null;
  inventoryCap: 256;
  referenceAttachStage: GoogleFlowReferenceAttachStage | null;
  referenceAttachCount: number | null;
  sampleCount: number;
  references: GoogleFlowReferenceSettlementTiming[];
};

/** One fresh, zero-reference page observed from surface readiness without any provider action. */
export type GoogleFlowIdleGridObservation = {
  startedAt: string;
  finishedAt: string;
  projectContext: FlowProjectContextEvaluation | null;
  samples: Array<{
    elapsedMilliseconds: number;
    tileCount: number;
    identityCount: number;
    agreesWithPrevious: boolean;
  }>;
  lastChangeMilliseconds: number | null;
};

export type AttachedChromeSessionOptions = {
  cdpBroker?: CdpConnectionPort;
  captureSettingsEvidence?: boolean;
  armComposerEvidence?: boolean;
  /** Test-only shortening of the bounded hydration wait; production keeps the observed 90s bound. */
  surfaceReadyTimeoutMilliseconds?: number;
  /** Test-only shortening of the upload-ingest wait; production keeps the 120s bound. */
  uploadVisibleTimeoutMilliseconds?: number;
  /** One injectable clock for Phase-2 baseline/click timestamps and their elapsed difference. */
  nowMilliseconds?: () => number;
};

/** Exact provider-owned empty-editor text machine-observed on the 2026-09-03 ProseMirror surface. */
export const GOOGLE_FLOW_PROSEMIRROR_PLACEHOLDER = 'What do you want to create?';

/**
 * The provider's own container for one generation's outputs.
 *
 * MACHINE-OBSERVED, 2026-09-05: `div.batch-container.virtual-item-container` sits between the
 * virtual scroll container and the `div.tile-row` that lays its tiles out, and holds exactly the
 * `flow-grid-tile-container` elements of one generation together with a `flow-batch-info` stating
 * that generation's prompt, ingredient chips and settings.
 */
export const GOOGLE_FLOW_BATCH_COHORT_SELECTOR = 'div.batch-container';

/**
 * How long the provider is given to finish rewriting the URL after navigation.
 *
 * A settle window, not a hydration wait. The observed rewrite from `labs.google/fx/tools/flow` to
 * `flow.google.com` happens as part of loading the project, long before the composer exists, so
 * this bound is small on purpose: if the tab has not named the authorized project within it, it is
 * on some other page and waiting longer only turns a refusal into a hang.
 */
export const GOOGLE_FLOW_PROJECT_SETTLE_TIMEOUT_MILLISECONDS = 20_000;

/** Observation cadence while the provider redirect settles. Never a retry cadence. */
export const GOOGLE_FLOW_PROJECT_SETTLE_POLL_MILLISECONDS = 250;

/** How long a rehearsal watches the result grid. Wide enough to show arrival *and* quiescence. */
const GOOGLE_FLOW_REHEARSAL_WINDOW_MILLISECONDS = 60_000;

/** Sampling cadence during a rehearsal. */
const GOOGLE_FLOW_REHEARSAL_SAMPLE_MILLISECONDS = 2_000;

/**
 * Maximum production-inventory reads while canonical pre-Create transitions are still active.
 *
 * This bounds churn and guarantees termination. It is not an agreeing-read count and proves no
 * elapsed quiet window; one complete valid clean pass succeeds immediately.
 */
const GOOGLE_FLOW_PRECREATE_RECONCILIATION_MAX_READS = 8;
/** Bounds one DOM inventory read; reaching it is explicitly an incomplete rendered-tile window. */
const GOOGLE_FLOW_RESULT_RENDERED_TILE_READ_LIMIT = 512;

/**
 * A render turn between active reconciliation transitions.
 *
 * Chosen from the measured sub-150 ms production-read cost and the provider's rendered-grid
 * mechanics. It is polling cadence only, never a duration guarantee.
 */
const GOOGLE_FLOW_PRECREATE_RECONCILIATION_POLL_MILLISECONDS = 250;

/** Consecutive agreeing picker frames required before an identity set may be compared. */
const GOOGLE_FLOW_PICKER_STABILITY_ATTEMPTS = 8;

/** How long a freshly reopened picker is given to finish drawing between stability samples. */
const GOOGLE_FLOW_PICKER_FRAME_SETTLE_MILLISECONDS = 1_000;

/** How long one selected reference is given to become exactly one ingredient chip. */
const GOOGLE_FLOW_ATTACHMENT_TIMEOUT_MILLISECONDS = 30_000;

/**
 * How long a control is given to report the expansion it was just asked for.
 *
 * Named rather than repeated inline because the Studio now shows a person how long a step may wait
 * (M06-1g §3), and the number it shows has to be the number the adapter enforces. It was already
 * this value; naming it is what makes the two the same fact rather than two copies of it.
 */
const GOOGLE_FLOW_EXPANDED_STATE_TIMEOUT_MILLISECONDS = 2_000;

/** How long the provider is given to ask for a file after `Upload media` is clicked. */
const GOOGLE_FLOW_FILE_CHOOSER_TIMEOUT_MILLISECONDS = 5_000;

/**
 * How long one click on the ingredient trigger may wait for the trigger to become actionable.
 *
 * An uncovered trigger is actionable at once. A covered one must refuse in seconds: under
 * Playwright's 30s default, three silent retries against the open picker overlay became a 95s hang
 * (REFERENCE-UPLOAD-EMPTY-LIBRARY-01).
 */
const GOOGLE_FLOW_PICKER_TRIGGER_CLICK_TIMEOUT_MILLISECONDS = 2_000;

/** How long the picker's own surface is given to finish drawing, close, or open when asked. */
const GOOGLE_FLOW_PICKER_STATE_TIMEOUT_MILLISECONDS = 5_000;

/** Observation cadence while a picker state is awaited. Never a retry cadence. */
const GOOGLE_FLOW_PICKER_STATE_POLL_MILLISECONDS = 100;

/**
 * The most one reopen-at-top can take: settle the current state, close, click, and open. Exported
 * so a test bounds the reopen by the constants that enforce it rather than by a guessed number.
 */
export const GOOGLE_FLOW_PICKER_REOPEN_BOUND_MILLISECONDS =
  3 * GOOGLE_FLOW_PICKER_STATE_TIMEOUT_MILLISECONDS +
  GOOGLE_FLOW_PICKER_TRIGGER_CLICK_TIMEOUT_MILLISECONDS;

/**
 * The provider's own empty-library line, as the Product Owner saw it in a new Flow project:
 * `No assets found.` (`claude/reviews/REFERENCE_UPLOAD_EMPTY_LIBRARY_FINDING.md`, corrected by
 * REFERENCE-UPLOAD-EMPTY-LIBRARY-01A). Anchored: the whole line, whitespace normalized, with the
 * trailing period optional and nothing else admitted. Matched only inside the picker's own surface.
 */
const GOOGLE_FLOW_PICKER_EMPTY_STATE_TEXT = /^No assets found\.?$/u;

/** How long an uploaded reference is given to appear as its own picker option. */
const GOOGLE_FLOW_UPLOAD_VISIBLE_TIMEOUT_MILLISECONDS = 120_000;

/**
 * How long one reference is given to go from picker to confirmed chip (M06-1f §6).
 *
 * Deliberately the **sum** of the bounds inside it — 120s for the provider to ingest an uploaded
 * file and render it as its own option, 30s to find `Add to prompt`, 30s for the chip to appear —
 * so it never fires before one of them does. That relationship is the point: a refusal should name
 * the sub-step that actually failed, and this outer bound exists only to catch a sub-step that has
 * no bound of its own. A run that legitimately needs longer than this has a provider problem, not a
 * timing problem.
 */
const GOOGLE_FLOW_REFERENCE_ATTACH_TIMEOUT_MILLISECONDS =
  GOOGLE_FLOW_UPLOAD_VISIBLE_TIMEOUT_MILLISECONDS + 2 * GOOGLE_FLOW_ATTACHMENT_TIMEOUT_MILLISECONDS;

/**
 * What each sub-step is actually allowed to take.
 *
 * Derived from the bounds already enforced above, never new numbers. Two sub-steps have a bound of
 * their own — the provider ingesting an uploaded file, and one selection becoming one chip — and
 * they are the two long waits. The rest are covered by the per-reference outer bound, which is the
 * only deadline that spans them, and saying so is more honest than inventing a tighter one.
 */
const GOOGLE_FLOW_REFERENCE_STEP_TIMEOUT_MILLISECONDS: Record<
  GoogleFlowReferenceAttachStepName,
  number
> = {
  composer_ready: GOOGLE_FLOW_REFERENCE_ATTACH_TIMEOUT_MILLISECONDS,
  opening_picker: GOOGLE_FLOW_EXPANDED_STATE_TIMEOUT_MILLISECONDS,
  choosing_source: GOOGLE_FLOW_REFERENCE_ATTACH_TIMEOUT_MILLISECONDS,
  // Supplying bytes also includes opening the chooser. The per-reference outer bound is the only
  // honest bound over that whole interval; the provider-ingest bound starts once bytes are supplied.
  supplying_bytes: GOOGLE_FLOW_REFERENCE_ATTACH_TIMEOUT_MILLISECONDS,
  resolving_picker_identity: GOOGLE_FLOW_UPLOAD_VISIBLE_TIMEOUT_MILLISECONDS,
  confirming_chip: GOOGLE_FLOW_ATTACHMENT_TIMEOUT_MILLISECONDS,
  synchronizing_grid_identity: GOOGLE_FLOW_UPLOAD_VISIBLE_TIMEOUT_MILLISECONDS,
  grid_identity_appeared: GOOGLE_FLOW_UPLOAD_VISIBLE_TIMEOUT_MILLISECONDS,
  grid_identity_settled: GOOGLE_FLOW_UPLOAD_VISIBLE_TIMEOUT_MILLISECONDS,
};

/** Observation cadence while an uploaded reference is being ingested. Never a retry cadence. */
const GOOGLE_FLOW_UPLOAD_POLL_MILLISECONDS = 1_000;

/** Bounded scroll rounds over the virtualized ingredient picker. Never an unbounded search. */
const GOOGLE_FLOW_PICKER_MAX_ROUNDS = 40;

/** Rendered options examined per round. The provider renders a window, not the whole library. */
const GOOGLE_FLOW_PICKER_MAX_RENDERED_OPTIONS = 200;

/** Consecutive rounds yielding no new identity before the picker is treated as exhausted. */
const GOOGLE_FLOW_PICKER_IDLE_ROUNDS = 3;

/** How long the next window is given to render after the list is advanced. */
const GOOGLE_FLOW_PICKER_SETTLE_MILLISECONDS = 200;

/** Bounded read of the page's own project-bearing links. Corroboration, never identity on its own. */
const GOOGLE_FLOW_PROJECT_EVIDENCE_LINK_LIMIT = 64;

const FORBIDDEN_MEDIA_ACTION =
  /(?:publish\s+to\s+youtube|share|(?:[0-9]+[kp]?\s+)?upscaled|trash|delete)/iu;

/**
 * The provider's visible control names carry an icon ligature as a leading text token.
 *
 * MACHINE-OBSERVED across the current surface: `upload Upload media`, `add_2 Add to prompt`,
 * `download Download`, `close Clear prompt`, `dashboard All`. The record already states that these
 * icon-prefixed labels are dynamic presentation while the label itself is the provider-owned name,
 * so an exact-name allowlist has to compare the label, not the decoration.
 *
 * Exactly one leading token is removed, it must be a lowercase ligature-shaped word, and the caller
 * still requires the remainder to equal an allowlisted name and still applies the consequential-name
 * guard to the full undecorated string first. This admits `add_2 Add to prompt` as `Add to prompt`;
 * it does not admit `Publish to YouTube`, and it does not turn the allowlist into a substring match.
 */
function withoutLeadingIconToken(visibleName: string): string {
  // The separator is optional because it depends on how the text was read: `innerText` puts the
  // ligature on its own line and normalizes to `add_2 Add to prompt`, while `textContent`
  // concatenates to `add_2Add to prompt`. Both are the same control.
  const match = /^[a-z][a-z0-9_]{0,31} ?(?=[A-Z])/u.exec(visibleName);
  return match ? visibleName.slice(match[0].length) : visibleName;
}

export function isForbiddenGoogleFlowMediaAction(name: string): boolean {
  return FORBIDDEN_MEDIA_ACTION.test(normalizeFlowVisibleName(name));
}

/**
 * The provider's own original-delivery entry, and only it.
 *
 * MACHINE-OBSERVED, 2026-09-04: the Download submenu of a **360p** generation offers
 * `270p Animated GIF`, `720p Original size`, `1080p Upscaled`, and `4K Upscaled · 50 credits`. There
 * is no `360p Original size`. The provider labels this entry with the size it *stored*, which is not
 * the resolution that was requested and not a value Echoo can predict — so keying the allowlist to
 * the requested resolution, as this function previously did, could never match a 360p job. That is
 * how the first successful paid generation failed at acquisition, after the money was already spent.
 *
 * The correct identity is the entry's role, not its number: exactly one visible menu entry names
 * `Original size`, and every upscale is excluded first by {@link isForbiddenGoogleFlowMediaAction}.
 * That is stricter than it looks — `270p Animated GIF` is a different delivery and does not match,
 * `1080p Upscaled` and `4K Upscaled · 50 credits` are refused before they are considered, and the
 * caller still requires the match to be unique before it clicks anything.
 */
const GOOGLE_FLOW_ORIGINAL_DOWNLOAD = /^(?:download\s+)?(?:[0-9]+[a-z]*\s+)?original size$/iu;
const GOOGLE_FLOW_ORIGINAL_DOWNLOAD_WAIT_MILLISECONDS = 110_000;

export function isAllowedGoogleFlowOriginalDownload(name: string): boolean {
  const normalized = normalizeFlowVisibleName(name);
  if (isForbiddenGoogleFlowMediaAction(normalized)) return false;
  return GOOGLE_FLOW_ORIGINAL_DOWNLOAD.test(normalized);
}

/**
 * Whether the provider's own submit control says it will act.
 *
 * MACHINE-OBSERVED, 2026-09-05: the current control is `button[type="submit"]` with
 * `aria-label="Start generation"` and an `arrow_forward` descendant, and it carries **no**
 * `aria-disabled` attribute in either state — it is natively `disabled` while the composer is empty
 * and carries no disabled marking once a prompt is present. Locator versions below 21 described a
 * control that did emit `aria-disabled`, and that reading is preserved for them rather than
 * rewritten.
 *
 * Exported and shared so the consequential path and the zero-cost rehearsal cannot drift apart: a
 * rehearsal that reads readiness differently from the run it rehearses proves nothing about it, and
 * this exact divergence made a free rehearsal refuse a surface the paid path would have submitted
 * on. It is fail-closed in both branches — an unreadable control is not ready.
 */
export async function googleFlowSubmitReady(submit: Locator, version: number): Promise<boolean> {
  if (version >= 21) return submit.isEnabled().catch(() => false);
  return (await submit.getAttribute('aria-disabled').catch(() => null)) === 'false';
}

/**
 * Signed query parameters are transport ephemera and never provider-result identity — and neither
 * is the rendition suffix an `/asb/` path carries after `=`.
 *
 * ## The rendition suffix, and what it cost to learn
 *
 * MACHINE-OBSERVED, 2026-09-05, over one complete zero-cost x2 video generation: **one tile** was
 * seen under two URLs whose `/asb/` object tokens were byte-identical and whose suffixes were not —
 * `…ZG7TCGEg` as the poster `img`, and `…ZG7TCGEg=mm,22,15` as the inline `video[src]` that appears
 * when a completed video tile plays its preview. A census of every tile media URL in that capture
 * found three suffix forms over one token space: none (8), `=s512-rw` (29), `=mm,22,15` (1).
 *
 * The previous canonicalisation stripped only `=s<size>`, so the same tile held two identities
 * depending on which element happened to be rendered at that instant. A paid x2 run then attributed
 * one genuine new result **and one pre-existing tile that had merely started playing**, because the
 * playing form was absent from a baseline taken while that tile was showing its poster. The job
 * recorded two results and two managed assets, and one of the two videos was not its output.
 *
 * D-109 answered the same hazard by preferring the poster, on the evidence that a completed video
 * tile "renders a poster `img` at all times". That is not true while the tile is playing: the poster
 * is *replaced*. Preferring one element cannot fix an identity that differs per element, so the
 * suffix is removed instead and every rendition of one object canonicalises to one identity.
 *
 * The `/asb/` token is the object; everything after `=` is a request for a rendition of it.
 */
export function canonicalizeProviderMediaUrl(raw: string): string | null {
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    const asbAt = url.pathname.indexOf('/asb/');
    if (
      asbAt >= 0 &&
      (url.hostname === 'flow.google.com' || url.hostname === 'lh3.googleusercontent.com')
    ) {
      // Anchored to the last path segment so a `=` earlier in the path could never truncate the
      // token, and applied to every suffix form rather than to the two that have been seen.
      const providerPath = url.pathname.slice(asbAt).replace(/=[^/=]*$/u, '');
      return `https://flow.google.com${providerPath}`;
    }
    for (const key of [...url.searchParams.keys()]) {
      if (/^(?:x-goog-|signature$|sig$|token$|expires?$|key-pair-id$)/iu.test(key)) {
        url.searchParams.delete(key);
      }
    }
    url.hash = '';
    url.searchParams.sort();
    return url.toString();
  } catch {
    return null;
  }
}

/**
 * The opaque media token of a canonical provider URL: its last **path** segment, never the whole
 * URL. An uploaded reference is served as `flow-content.google/image/<uuid>?KeyName=...` — the
 * durable form — and taking the last segment of the raw string swept the query string in with it.
 * Bounded and conservative: only an opaque provider token, and long enough to be one asset's.
 */
function providerMediaToken(canonicalMediaUrl: string): string | undefined {
  let token: string | undefined;
  try {
    token = new URL(canonicalMediaUrl).pathname
      .split('/')
      .filter((part) => part.length > 0)
      .at(-1);
  } catch {
    return undefined;
  }
  if (!token || token.length < 16 || !/^[A-Za-z0-9_.~-]+$/u.test(token)) return undefined;
  return token;
}

/** Stable provider-side identity derived only after volatile URL material has been removed. */
export function providerMediaIdentity(canonicalMediaUrl: string): string {
  return `flow_media_sha256_${createHash('sha256').update(canonicalMediaUrl).digest('hex')}`;
}

/**
 * The duration refusal, carrying Flow's own derived length when it was read (`CODE@10s`) so the
 * Studio can offer it as a one-click choice instead of a dead end (production mode).
 */
function durationMismatchCode(observed: string | null | undefined): string {
  const seconds = observed ? /^(\d+)(?:s| Sec)$/u.exec(observed.trim())?.[1] : undefined;
  return seconds
    ? `PREPARATION_DURATION_DERIVED_MISMATCH${DURATION_MISMATCH_SEPARATOR}${seconds}s`
    : 'PREPARATION_DURATION_DERIVED_MISMATCH';
}

/** The image type of managed bytes, from their signature; null for anything else. */
export function sniffImageMimeType(
  bytes: Uint8Array,
): 'image/png' | 'image/jpeg' | 'image/webp' | null {
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47)
    return 'image/png';
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (
    String.fromCharCode(...bytes.slice(0, 4)) === 'RIFF' &&
    String.fromCharCode(...bytes.slice(8, 12)) === 'WEBP'
  )
    return 'image/webp';
  return null;
}

/**
 * Tiles not yet settled. In headless Chrome a video tile that is only loading its media reports the
 * same state as one that is generating (live 2026-11-13: 9 of 11, all counted as generating), so the
 * two cannot be told apart here; the caller bounds the wait instead.
 */
export function loadingResultTileCount(inventory: GoogleFlowResultInventory): number {
  return Math.max(
    inventory.generatingCount,
    inventory.readDiagnostics?.unsettledRelevantCount ??
      inventory.items.filter((item) => !item.settled).length,
  );
}

/** The grid/result key a prepared receipt identity names, in its exact original namespace. */
export function preparedIdentityKey(identity: PreparedImageIdentity): string {
  return identity.kind === 'canonical_hash'
    ? `flow_media_sha256_${identity.value}`
    : `flow_media_id_${identity.value.toLowerCase()}`;
}

/**
 * The single picker entry for a receipt identity, or null. A canonical hash must be the entry key
 * itself; a provider UUID must be the entry's own `/image/<uuid>` path id or `data-media-id`.
 * Exactly one entry, seen exactly once, or nothing — never a label, thumbnail or filename match.
 */
export function preparedPickerEntry(
  entries: ReadonlyMap<
    string,
    {
      mediaKind: string;
      canonicalMediaUrl: string;
      occurrences: number;
      providerMediaId?: string | null;
    }
  >,
  identity: PreparedImageIdentity,
  bridgedKey: string | null = null,
): string | null {
  const matches = [...entries].filter(([key, value]) =>
    identity.kind === 'canonical_hash'
      ? key === preparedIdentityKey(identity)
      : key === bridgedKey ||
        preparedIdentityMatches(
          providerPickerIdentityObservation(value.canonicalMediaUrl, value.providerMediaId ?? null),
          identity,
        ),
  );
  const [match] = matches;
  return matches.length === 1 && match?.[1].occurrences === 1 ? match[0] : null;
}

/** Whether a resolved picker option is the receipt's identity, not merely a similar image. */
export function preparedIdentityMatches(
  observed: GoogleFlowPickerIdentityObservation,
  identity: PreparedImageIdentity,
  bridgedKey: string | null = null,
): boolean {
  if (identity.kind === 'canonical_hash')
    return observed.canonicalProviderIdentity === preparedIdentityKey(identity);
  // Live 2026-11-13: the picker shows only session `/asb/` URLs; the grid tile carrying the UUID
  // renders the same URL in the same tab, which is the bridge.
  if (bridgedKey !== null && observed.canonicalProviderIdentity === bridgedKey) return true;
  // Flow renders the UUID in the image path or only as `data-media-id` (observed live 2026-11-13);
  // either names this image, and two different UUIDs never do.
  const uuid = identity.value.toLowerCase();
  const path = observed.pathMediaId;
  const data = observed.pickerDataMediaId;
  return (path === uuid || data === uuid) && (path === null || data === null || path === data);
}

/**
 * The identity of one settled tile, strongest evidence first.
 *
 * MACHINE-OBSERVED, 2026-09-05: an image tile renders `img[data-media-id="<uuid>"]`, and that value
 * held identically across a ninety-second window, across hover, and across a full page reload — 29
 * of 29 tiles, twice. A **video** tile renders no such attribute anywhere in its subtree, and nor
 * does its context menu, so the canonicalised poster URL remains the only identity available there.
 *
 * Both are locators rather than durable names (D-118); what they have to do is survive one
 * acquisition, and the settled-tile rule is what makes even the weaker of them do that.
 */
export function providerResultIdentity(input: {
  providerMediaId?: string | null;
  canonicalMediaUrl?: string | null;
}): string | null {
  if (input.providerMediaId && /^[0-9a-f-]{36}$/iu.test(input.providerMediaId)) {
    return `flow_media_id_${input.providerMediaId.toLowerCase()}`;
  }
  return input.canonicalMediaUrl ? providerMediaIdentity(input.canonicalMediaUrl) : null;
}

/**
 * Reduce a picker locator to the identity facts KI-194 may persist.
 *
 * The input may contain a signed query and therefore must remain transient. The output deliberately
 * has no URL-shaped field: only an allow-listed origin class, a redacted path shape, UUIDs, and the
 * existing SHA-256 provider identity cross the observation boundary.
 */
export function providerPickerIdentityObservation(
  canonicalMediaUrl: string,
  providerMediaId: string | null,
): GoogleFlowPickerIdentityObservation {
  let originClass: GoogleFlowPickerIdentityObservation['originClass'] = 'other';
  let redactedPathShape: GoogleFlowPickerIdentityObservation['redactedPathShape'] = 'other';
  let pathMediaId: string | null = null;
  try {
    const url = new URL(canonicalMediaUrl);
    if (
      url.hostname === 'flow-content.google' ||
      url.hostname === 'flow.google.com' ||
      url.hostname === 'lh3.googleusercontent.com'
    ) {
      originClass = url.hostname;
    }
    const match =
      /(?:^|\/)image\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:\/|$)/iu.exec(
        url.pathname,
      );
    if (match?.[1]) {
      pathMediaId = match[1].toLowerCase();
      redactedPathShape = '/image/<media-id>';
    } else if (/^\/asb\/[^/]+/u.test(url.pathname)) {
      redactedPathShape = '/asb/<opaque>';
    } else if (/^\/video\/[^/]+/u.test(url.pathname)) {
      redactedPathShape = '/video/<opaque>';
    }
  } catch {
    // The canonical identity below is still the existing fail-closed observation for this locator.
  }
  const safePickerDataMediaId =
    providerMediaId &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(providerMediaId)
      ? providerMediaId.toLowerCase()
      : null;
  return {
    originClass,
    redactedPathShape,
    pathMediaId,
    pickerDataMediaId: safePickerDataMediaId,
    canonicalProviderIdentity: providerMediaIdentity(canonicalMediaUrl),
  };
}

/**
 * The canonical grid identity bridged from picker facts, or no identity at all.
 *
 * Images retain the UUID bridge observed by KI-194. VIDEO-REF-01 additionally measured one
 * uploaded MP4 end to end: Flow rendered the picker as `flow-content.google/image/<uuid>`, but
 * rendered the video grid tile without `data-media-id`; the picker URL's canonical SHA-256 identity
 * and grid identity were exactly equal. That URL-shaped identity is therefore admitted only for a
 * video reference with that exact observed origin and redacted path shape. Every other video shape
 * remains unbridgeable and is refused before Create.
 */
export function providerPickerGridIdentity(
  observation: GoogleFlowPickerIdentityObservation,
  mediaType: GenerationSettings['mediaType'] = 'image',
  grid?: GoogleFlowResultInventory,
): string | null {
  if (
    mediaType === 'video' &&
    observation.originClass === 'flow-content.google' &&
    observation.redactedPathShape === '/image/<media-id>' &&
    observation.pathMediaId !== null &&
    /^flow_media_sha256_[0-9a-f]{64}$/u.test(observation.canonicalProviderIdentity)
  ) {
    return observation.canonicalProviderIdentity;
  }
  const providerMediaId = observation.pathMediaId ?? observation.pickerDataMediaId;
  if (providerMediaId) return providerResultIdentity({ providerMediaId });
  // No UUID is synthesized. Only a complete authoritative read can prove this new IMAGE bridge.
  if (
    mediaType !== 'image' ||
    !grid?.readComplete ||
    !grid.readDiagnostics ||
    !googleFlowInventoryReadIsValid(grid) ||
    !/^flow_media_sha256_[0-9a-f]{64}$/u.test(observation.canonicalProviderIdentity)
  )
    return null;
  const matches = grid.items.filter(
    (item) => item.providerResultId === observation.canonicalProviderIdentity,
  );
  const [item] = matches;
  return matches.length === 1 &&
    item?.settled &&
    item.providerTypedImage === true &&
    item.imageReady &&
    !item.videoReady
    ? item.providerResultId
    : null;
}

type ProviderMediaObservation = {
  label: string | null;
  mediaKind: 'image' | 'video' | 'unknown';
  providerTypedImage: boolean;
  rawMediaUrl: string | null;
  /** Every class token in the tile subtree; the generating-state evidence. */
  classTokens: string[];
  /** The provider's own media UUID when the tile renders one. */
  providerMediaId: string | null;
  /** Legacy tile identity, when a fixture or older surface exposes it on the tile itself. */
  providerTileId: string | null;
};

/**
 * One tile's identity-bearing media and what kind of result it is.
 *
 * ## Why the poster image is preferred over the video element
 *
 * MACHINE-OBSERVED, 2026-09-04: a completed video tile renders a poster `img` at all times and an
 * inline `video[src]` only transiently — it appears when the tile plays or is hovered and is absent
 * again afterwards. Measured directly over a reconciliation-length window, a grid of twenty-five
 * tiles reported one identity added and one removed in a single ten-second interval, with no tile
 * created or deleted: the same tile, seen twice under two different identities, because the source
 * of its canonical URL had changed underneath it.
 *
 * That is not a cosmetic detail. It made the before/after set difference report a pre-existing tile
 * as a brand-new result, which is how one paid generation was attributed to the wrong tile and
 * another was refused as ambiguous. Identity must therefore come from the element that is always
 * there, and the poster is that element.
 *
 * ## Why the kind comes from the provider's own elements
 *
 * `flow-video-tile` and `flow-image-tile` are the provider's own custom elements and say what a
 * result *is*. Sniffing which media element happens to exist says only what it is doing right now,
 * which is exactly the transient state this function must stop consulting.
 */
function readProviderMediaElements(
  elements: ProbeElement[],
  limit?: number,
): ProviderMediaObservation[] {
  return elements.slice(0, limit ?? elements.length).map((element) => {
    const video = element.querySelector('video[src], video source[src]');
    const image = element.querySelector('img[src]');
    const rawMediaUrl =
      image?.getAttribute('src') ??
      element.querySelector('video[poster]')?.getAttribute('poster') ??
      video?.getAttribute('src') ??
      null;
    const normalizedText = (element.textContent ?? '').replace(/[\t\n\f\r ]+/gu, ' ').trim();
    const hasVideoTile = element.querySelector('flow-video-tile') !== null;
    const hasImageTile = element.querySelector('flow-image-tile') !== null;
    const classTokens = new Set<string>();
    for (const node of [element, ...Array.from(element.querySelectorAll('*'))]) {
      for (const token of (node.getAttribute('class') ?? '').split(/\s+/u)) {
        if (token.length > 0) classTokens.add(token);
      }
    }
    return {
      classTokens: Array.from(classTokens),
      providerTypedImage: hasImageTile && !hasVideoTile,
      providerMediaId:
        element.querySelector('[data-media-id]')?.getAttribute('data-media-id') ?? null,
      providerTileId:
        element.getAttribute('data-tile-id') ??
        element.querySelector('[data-tile-id]')?.getAttribute('data-tile-id') ??
        null,
      label: element.getAttribute('aria-label') ?? normalizedText,
      // The provider's own elements first, then its own trailing kind label, and only then the
      // media elements — which say what the tile is doing, not what it is.
      mediaKind: hasVideoTile
        ? 'video'
        : hasImageTile
          ? 'image'
          : /(?:^| )Video$/u.test(normalizedText)
            ? 'video'
            : /(?:^| )Image$/u.test(normalizedText)
              ? 'image'
              : video
                ? 'video'
                : image
                  ? 'image'
                  : 'unknown',
      rawMediaUrl,
    };
  });
}

async function observeProviderMedia(candidate: Locator): Promise<ProviderMediaObservation> {
  const [observation] = await candidate.evaluateAll(readProviderMediaElements);
  if (!observation) throw new Error('FLOW_RESULT_TILE_DISAPPEARED_DURING_READ');
  return observation;
}

async function downloadBytes(download: Download): Promise<Uint8Array> {
  const stream = await download.createReadStream();
  if (!stream) throw new Error('FLOW_DOWNLOAD_STREAM_UNAVAILABLE');
  const chunks: Uint8Array[] = [];
  for await (const chunk of stream as AsyncIterable<Uint8Array>) chunks.push(chunk);
  return Buffer.concat(chunks);
}

/**
 * The coded dimensions of an ISO-BMFF track, read from the file rather than from the page.
 *
 * Returns the largest track box's width and height, both stored as 16.16 fixed point in the final
 * eight bytes of a `tkhd` box. `null` when no track states usable dimensions — which is a refusal,
 * not a pass.
 */
export function mp4CodedDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  const buffer = Buffer.from(bytes);
  let best: { width: number; height: number } | null = null;
  let at = 0;
  for (;;) {
    const found = buffer.indexOf('tkhd', at, 'ascii');
    if (found < 4) break;
    const boxStart = found - 4;
    const size = buffer.readUInt32BE(boxStart);
    const end = boxStart + size;
    if (size > 20 && end <= buffer.length) {
      const width = Math.round(buffer.readUInt32BE(end - 8) / 65_536);
      const height = Math.round(buffer.readUInt32BE(end - 4) / 65_536);
      if (width > 0 && height > 0 && (!best || width * height > best.width * best.height)) {
        best = { width, height };
      }
    }
    at = found + 4;
  }
  return best;
}

/** The exact frame the approved settings describe. Machine-observed against real acquired files. */
export function expectedGoogleFlowDimensions(settings: {
  resolution: string;
  aspectRatio: string;
}): { width: number; height: number } | null {
  const shortEdge = settings.resolution === '360p' ? 360 : settings.resolution === '720p' ? 720 : 0;
  if (shortEdge === 0) return null;
  const longEdge = Math.round((shortEdge * 16) / 9);
  if (settings.aspectRatio === '9:16') return { width: shortEdge, height: longEdge };
  if (settings.aspectRatio === '16:9') return { width: longEdge, height: shortEdge };
  return null;
}

/**
 * Whether acquired bytes can be an output of the generation that was approved.
 *
 * ## Why this exists
 *
 * Two paid x2 runs each recorded two provider results and two managed assets, and in **both** one
 * of the two files was a 720×1280 video produced by an earlier zero-cost run — the same file both
 * times, by SHA-256 — while the approved settings were 360p 9:16. Attribution had matched a
 * pre-existing tile whose provider URL had changed, and nothing downstream asked the obvious
 * question: a 360p job cannot output a 720p frame.
 *
 * So the bytes are checked against the intent that authorised them, after the download and before
 * the asset exists. It is the last place a wrong file can still be refused, and it is the only check
 * in the chain that does not depend on the provider's presentation at all.
 *
 * Fail-closed: unreadable dimensions, or settings this cannot express, are a refusal.
 */
export function acquiredMediaMatchesIntent(
  bytes: Uint8Array,
  settings: { resolution: string; aspectRatio: string },
): boolean {
  const expected = expectedGoogleFlowDimensions(settings);
  const observed = mp4CodedDimensions(bytes);
  if (!expected || !observed) return false;
  return observed.width === expected.width && observed.height === expected.height;
}

function downloadedVideoMimeType(bytes: Uint8Array): 'video/mp4' | 'video/webm' | null {
  const buffer = Buffer.from(bytes);
  if (buffer.length >= 12 && buffer.subarray(4, 8).toString('ascii') === 'ftyp') return 'video/mp4';
  if (
    buffer.length >= 4 &&
    buffer[0] === 0x1a &&
    buffer[1] === 0x45 &&
    buffer[2] === 0xdf &&
    buffer[3] === 0xa3
  )
    return 'video/webm';
  return null;
}

function downloadedProviderMimeType(
  bytes: Uint8Array,
): 'image/png' | 'image/jpeg' | 'image/webp' | 'video/mp4' | 'video/webm' | null {
  const video = downloadedVideoMimeType(bytes);
  if (video) return video;
  const buffer = Buffer.from(bytes);
  if (
    buffer.length >= 8 &&
    buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  )
    return 'image/png';
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff)
    return 'image/jpeg';
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  )
    return 'image/webp';
  return null;
}

/**
 * The composer configuration for one generation, derived from the request rather than assumed.
 *
 * `mode` comes from `settings.mediaType`, and the video-only fields exist only on the video branch
 * of the settings union — so an image configuration cannot carry a resolution or a duration, and a
 * video one cannot omit them (M06-1c §1c). The earlier version hardcoded `mode: 'Video'`, which
 * asked Flow for an image model while the composer was in Video mode, where that model does not
 * exist.
 */
export function productionSmokeConfiguration(
  id: string,
  prompt: string,
  settings: GenerationSettings,
): GoogleFlowSmokeConfiguration {
  return {
    id,
    mode: settings.mediaType === 'image' ? 'Image' : 'Video',
    model: settings.model as GoogleFlowSmokeConfiguration['model'],
    aspect: settings.aspectRatio,
    ...(settings.mediaType === 'video'
      ? {
          resolution: settings.resolution,
          duration: settings.duration,
          ...(settings.videoMode === undefined ? {} : { videoMode: settings.videoMode }),
        }
      : {}),
    batch: `x${String(settings.batchCount)}` as GoogleFlowSmokeConfiguration['batch'],
    prompt,
  };
}

/**
 * What a settings capture is filed under, derived from the request (M06-1e §2).
 *
 * It used to be derived from the configuration **id**, with the two image labels keyed to the M04
 * smoke ids `m04final_image_nano_banana_2_r1` and `m04final_image_nano_banana_pro_r1`. A production
 * run carries `m05_<hash>`, so every production image generation fell through both image branches
 * and filed its evidence as `compose_settings_video_veo_3_1_lower_priority` — the name of a video
 * model it never used. The next person diagnosing an image failure would have opened that file and
 * been misled, which defeats the purpose of the directory.
 *
 * The media type and the model are what the capture is *about*, so they are what names it. Exported
 * and pure so a test reads the label without a browser.
 */
export function modelEvidenceLabel(configuration: GoogleFlowSmokeConfiguration): string {
  const media = configuration.mode === 'Image' ? 'image' : 'video';
  const model = configuration.model
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '_')
    .replace(/^_+|_+$/gu, '');
  return `compose_settings_${media}_${model}`;
}

/** Every rendered form a settings option may take for this label, as the resolver accepts them. */
function acceptedSettingNames(intended: string): readonly string[] {
  return [
    intended,
    ...(GOOGLE_FLOW_OBSERVED_SETTING_VISIBLE_NAMES[
      intended as (typeof GOOGLE_FLOW_ALLOWED_SETTING_LABELS)[number]
    ] ?? []),
  ];
}

/** Provider control names joined for a refusal, sanitized and bounded. */
function boundedNames(names: readonly string[]): string {
  return names
    .slice(0, 12)
    .map((name) => sanitizeCapturedString(normalizeFlowVisibleName(name)))
    .join(' | ')
    .slice(0, 240);
}

/**
 * Every settings-chip text Flow may render for this exact request, per media type.
 *
 * Shape-aware rather than relaxed. M04 recorded the two chip shapes machine-observed on the live
 * surface: Video is `Video · <resolution> · <duration> <aspect> x<batch>`, and Image is
 * `<model><aspect>x<batch>` behind the provider's fruit glyph, with **no** resolution and **no**
 * duration because the Image composer exposes neither control. The earlier check tested the video
 * shape against every request, so an image could never match it — and the answer is not a substring
 * match. Requested-vs-applied readback is the guard that caught real misattribution in M05, and
 * loosening it to let images through would trade a proven guard for a convenience (M06-1c §1b).
 *
 * Both spacings of the image chip are accepted because the provider was observed to render the
 * accessible name with and without the separating spaces; that is one control rendered two ways,
 * not two different configurations.
 *
 * Exported and pure so it is tested without a browser.
 */
export function expectedFlowSettingsSignatures(settings: GenerationSettings): readonly string[] {
  // Derived from the observed control names, never a conditional over two ratios. The contract now
  // allows five, and a ratio whose ligature was never captured yields no signature at all — so the
  // readback refuses rather than comparing against a guessed one (M06-1f §7).
  const aspectToken = flowAspectRatioChipToken(settings.aspectRatio);
  if (aspectToken === undefined) return [];
  const batch = `x${String(settings.batchCount)}`;
  if (settings.mediaType === 'image') {
    // The decorated form comes from the one definition of how Flow renders a model name, rather
    // than from a second copy of the glyph written out here (M06-1e §1).
    const decorated = flowChipModelName(settings.model);
    return [`${decorated}${aspectToken}${batch}`, `${decorated} ${aspectToken} ${batch}`];
  }
  return [
    `Video \u00B7 ${settings.resolution} \u00B7 ${settings.duration} ${aspectToken} ${batch}`,
  ];
}

/** Why the prompt step refused, as it appears in `flow.compose.prompt:<reason>` (M06-1h §6). */
export type GoogleFlowPromptRefusalReason =
  'clear_not_verified' | 'type_not_verified' | 'type_not_stable' | 'changed_before_submit';

/**
 * The six numbers the prompt verifier computes, carried on a refusal instead of thrown away.
 *
 * Counts and booleans only — never the prompt, which is the person's words. They are enough to tell
 * the causes apart: observed greater than expected is extra text inside the editor, observed less
 * than expected is lost structure, equal and not matching is different characters, and zero is text
 * that never arrived.
 */
export type GoogleFlowPromptVerificationFields = {
  observedCharacterCount: number;
  expectedCharacterCount: number;
  exactVisibleTextMatch: boolean;
  nonEmpty: boolean;
  placeholderSupported: boolean;
  placeholderPresent: boolean;
};

export function promptVerificationFields(
  evidence: GoogleFlowPromptVerificationFields,
): GoogleFlowPromptVerificationFields {
  return {
    observedCharacterCount: evidence.observedCharacterCount,
    expectedCharacterCount: evidence.expectedCharacterCount,
    exactVisibleTextMatch: evidence.exactVisibleTextMatch,
    nonEmpty: evidence.nonEmpty,
    placeholderSupported: evidence.placeholderSupported,
    placeholderPresent: evidence.placeholderPresent,
  };
}

/**
 * The elements an editor uses to hold one line of a prompt (M06-1h §6).
 *
 * The HTML block elements a contenteditable produces or a rich-text editor renders a paragraph as.
 * Named here, from what an editor's own structure is made of, rather than from whatever Flow happens
 * to render today: `p` is what the composer and Chromium both use, and the rest are the other blocks
 * an editor may emit for a line. None of them is a provider class or an editor internal.
 */
export const GOOGLE_FLOW_EDITOR_BLOCK_SELECTOR =
  'p, div, li, h1, h2, h3, h4, h5, h6, blockquote, pre';

/** Browser-level Slate observation used by the M04M diagnostic and its offline fixture tests. */
export async function observeSlatePrompt(
  prompt: Locator,
  expected: string,
  placeholderSupportedBefore: boolean,
): Promise<GoogleFlowPromptVerificationEvidence> {
  return prompt.evaluate(
    (element: ProbeElement, input) => {
      const normalize = (value: string): string =>
        value
          .normalize('NFKC')
          .replace(/[\t\n\f\r ]+/gu, ' ')
          .trim();
      const clone = element.cloneNode(true);
      for (const placeholder of Array.from(clone.querySelectorAll('[data-slate-placeholder]'))) {
        placeholder.remove();
      }
      // A line boundary is structure, not text (M06-1h §6). An editor renders a typed newline as a
      // new block — Chromium splits the paragraph, and the composer's own `<p>` is a block — or as a
      // `<br>`, and `textContent` joins both with nothing between them. So a two-line prompt read
      // back one character short and never matched: measured 63 expected against 62 observed, and
      // on 2026-09-15 every refused run had exactly one newline while every successful one, with two
      // chips attached, had none. The boundary is restored from the editor's own block structure
      // before normalising, which then treats it as the whitespace it always was on the expected
      // side. The characters themselves are still compared exactly.
      for (const lineBreak of Array.from(clone.querySelectorAll('br'))) {
        lineBreak.replaceWith('\n');
      }
      for (const block of Array.from(clone.querySelectorAll(input.blockSelector))) {
        block.before('\n');
        block.after('\n');
      }
      const rawObserved = normalize(clone.textContent ?? '');
      const proseMirrorPlaceholder =
        (element.getAttribute('class') ?? '').split(/\s+/u).includes('ProseMirror') &&
        rawObserved === normalize(input.providerPlaceholder);
      const observed = proseMirrorPlaceholder ? '' : rawObserved;
      const normalizedExpected = normalize(input.expected);
      const placeholderPresent =
        element.querySelector('[data-slate-placeholder]') !== null || proseMirrorPlaceholder;
      const placeholderSupported = input.placeholderSupportedBefore || placeholderPresent;
      const exactVisibleTextMatch = observed === normalizedExpected;
      const nonEmpty = observed.length > 0;
      return {
        slateEditor: element.getAttribute('data-slate-editor') === 'true',
        placeholderSupported,
        placeholderPresent,
        expectedCharacterCount: normalizedExpected.length,
        observedCharacterCount: observed.length,
        exactVisibleTextMatch,
        nonEmpty,
        verified:
          exactVisibleTextMatch &&
          observed.length === normalizedExpected.length &&
          nonEmpty &&
          (!placeholderSupported || !placeholderPresent),
      };
    },
    {
      expected,
      placeholderSupportedBefore,
      providerPlaceholder: GOOGLE_FLOW_PROSEMIRROR_PLACEHOLDER,
      // Passed in rather than closed over: this function runs in the page, where module scope does
      // not exist.
      blockSelector: GOOGLE_FLOW_EDITOR_BLOCK_SELECTOR,
    },
  );
}

/** Resolves the one machine-observed provider-native Clear Prompt control. */
export async function locateNativeClearPromptControl(page: Page): Promise<Locator | undefined> {
  const candidates = page.locator('button, [role="button"]');
  const total = Math.min(await candidates.count(), 128);
  const matches: Locator[] = [];
  for (let index = 0; index < total; index += 1) {
    const candidate = candidates.nth(index);
    if (!(await candidate.isVisible())) continue;
    const visibleName = normalizeFlowVisibleName((await candidate.innerText()).trim());
    if (visibleName !== 'closeClear prompt') continue;
    const descendants = candidate.locator('*');
    const descendantTotal = Math.min(await descendants.count(), 16);
    let closeTokens = 0;
    for (let position = 0; position < descendantTotal; position += 1) {
      if (
        normalizeFlowVisibleName((await descendants.nth(position).innerText()).trim()) === 'close'
      ) {
        closeTokens += 1;
      }
    }
    if (closeTokens === 1) matches.push(candidate);
  }
  const [match] = matches;
  return matches.length === 1 ? match : undefined;
}

/** Uses the provider-native clear action at most once, then verifies exact browser-visible empty. */
export async function clearSlatePrompt(
  page: Page,
  prompt: Locator,
): Promise<GoogleFlowPromptClearEvidence> {
  const before = await observeSlatePrompt(prompt, '', false);
  let nativeClearControlObserved = false;
  let nativeClearClicks = 0;
  if (before.observedCharacterCount > 0) {
    const clear = await locateNativeClearPromptControl(page);
    if (!clear) {
      return {
        slateEditor: before.slateEditor,
        placeholderSupported: before.placeholderSupported,
        placeholderPresentBefore: before.placeholderPresent,
        placeholderPresentAfter: before.placeholderPresent,
        observedCharacterCount: before.observedCharacterCount,
        nativeClearControlObserved: false,
        nativeClearClicks: 0,
        verified: false,
      };
    }
    nativeClearControlObserved = true;
    nativeClearClicks = 1;
    await clear.click();
    const deadline = Date.now() + 2_000;
    while (Date.now() < deadline) {
      const current = await observeSlatePrompt(prompt, '', before.placeholderPresent);
      if (current.observedCharacterCount === 0) break;
      await page.waitForTimeout(25);
    }
  }
  const after = await observeSlatePrompt(prompt, '', before.placeholderPresent);
  const placeholderSupported = before.placeholderPresent || after.placeholderPresent;
  return {
    slateEditor: after.slateEditor,
    placeholderSupported,
    placeholderPresentBefore: before.placeholderPresent,
    placeholderPresentAfter: after.placeholderPresent,
    observedCharacterCount: after.observedCharacterCount,
    nativeClearControlObserved,
    nativeClearClicks,
    verified:
      after.exactVisibleTextMatch &&
      after.observedCharacterCount === 0 &&
      (!placeholderSupported || after.placeholderPresent),
  };
}

/** Types exactly once through the browser keyboard and then verifies browser-visible Slate text. */
export async function typeSlatePromptOnce(
  page: Page,
  prompt: Locator,
  value: string,
  placeholderSupported: boolean,
): Promise<GoogleFlowPromptVerificationEvidence> {
  await prompt.focus();
  await page.keyboard.insertText(value);
  return observeSlatePrompt(prompt, value, placeholderSupported);
}

export type GoogleFlowAccountSettingsObservation = {
  opened: boolean;
  stoppedForUnexpectedConsequentialControl: boolean;
  returnSilentVideos: string | null;
  clearPromptOnSubmit: string | null;
  observedControls: string[];
};

/** One acquired original: what it was, how large, and the hash of the exact bytes read. */
export type GoogleFlowSmokeAcquisition = {
  configurationId: string;
  providerResultId: string;
  acquired: boolean;
  byteLength: number;
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp' | 'video/mp4' | 'video/webm' | null;
  sha256: string | null;
  deliveryVariantLabel: string | null;
  failureReason?: string;
};

export type GoogleFlowZeroCostSmokeRun = {
  accountSettings: GoogleFlowAccountSettingsObservation;
  results: GoogleFlowSmokeResult[];
  acquisitions: GoogleFlowSmokeAcquisition[];
};

export type GoogleFlowSubmitIconObservation = {
  candidateCount: number;
  arrowForwardCandidateCount: number;
  exactPrefilterCandidateCount: number;
  exactDescendantText: 'arrow_forward';
  unique: boolean;
};

/**
 * Upper bound for provider hydration before the smoke reports a pre-side-effect refusal.
 *
 * Finalization row C observed a safe 30-second hydration miss after the read-only locator pass had
 * succeeded. Ninety seconds preserves a bounded refusal while allowing that measured cold-tab
 * behavior; it does not alter either reconciliation duration or the side-effect boundary.
 */
const GOOGLE_FLOW_SMOKE_SURFACE_READY_TIMEOUT_MILLISECONDS = 90_000;

/**
 * The slice of a DOM element this file reads, declared locally for the reason
 * `./playwright-session` gives: the repository compiles against Node's type library and not the
 * DOM's, so the one function that runs inside the browser states exactly which members it uses.
 */
type ProbeElement = {
  getAttribute(name: string): string | null;
  cloneNode(deep?: boolean): ProbeElement;
  remove(): void;
  /** Used on a detached clone only, to restore the line boundaries `textContent` drops (§6). */
  replaceWith(text: string): void;
  before(text: string): void;
  after(text: string): void;
  closest(selector: string): ProbeElement | null;
  querySelector(selector: string): ProbeElement | null;
  querySelectorAll(selector: string): ArrayLike<ProbeElement>;
  readonly parentElement: ProbeElement | null;
  readonly children: ArrayLike<ProbeElement>;
  readonly tagName: string;
  readonly textContent: string | null;
  /** Whether this node is still in the document. A detached cohort ended with its page session. */
  readonly isConnected: boolean;
  /** Narrow enough to count a provider custom element without reaching for the whole DOM API. */
  readonly ownerDocument: { querySelectorAll(selector: string): ArrayLike<ProbeElement> };
};

/**
 * The message fragments each failed tile of one cohort renders, by slot (M06-1i §6).
 *
 * Only the smallest elements whose own text matches the provider's refusal or failure shape — the
 * sentence, not the tile — and never a control. Controls, icons and the `Failed` heading match
 * neither shape. What comes back is still checked against the prompt before anything keeps it
 * (`providerReasonFromFragments`). Serialized into the page, so it is self-contained.
 */
export function observeProviderReasonFragments(
  element: ProbeElement,
  input: { policyShape: string; failureShape: string },
): Record<number, string[]> {
  const matches = (value: string): boolean =>
    new RegExp(input.policyShape, 'iu').test(value) ||
    new RegExp(input.failureShape, 'iu').test(value);
  const normalize = (value: string): string => value.replace(/[\t\n\f\r ]+/gu, ' ').trim();
  const isControl = (node: ProbeElement): boolean =>
    node.closest('button, [role="button"], a[href], [role="menuitem"]') !== null;
  const byOrdinal: Record<number, string[]> = {};
  const tiles = Array.from(element.querySelectorAll('flow-grid-tile-container')).slice(0, 8);
  tiles.forEach((tile, index) => {
    const fragments: string[] = [];
    for (const node of Array.from(tile.querySelectorAll('*')).slice(0, 256)) {
      if (isControl(node)) continue;
      const text = normalize(node.textContent ?? '');
      if (text.length === 0 || text.length > 512 || !matches(text)) continue;
      const smaller = Array.from(node.children).some((child) =>
        matches(normalize(child.textContent ?? '')),
      );
      if (!smaller) fragments.push(text);
    }
    byOrdinal[index + 1] = fragments.slice(0, 4);
  });
  return byOrdinal;
}

/**
 * Attachment evidence belongs to the composer that owns the prompt, not to the whole result page.
 *
 * MACHINE-OBSERVED, 2026-09-06: current Flow also renders `flow-ingredient-chip` beneath historical
 * batch cards. A document-wide count therefore made an empty composer look non-empty and refused a
 * live job before provider execution. The nearest `flow-base-prompt-box` is the provider-owned
 * boundary that contains both the prompt and its ingredient bar; chips anywhere else are history,
 * not generation input.
 */
export function observeComposerAttachments(element: ProbeElement): {
  ingredientCount: number;
  mediaCount: number;
  mediaUrls: string[];
} {
  const scope = element.closest('flow-base-prompt-box') ?? element.parentElement ?? element;
  const media = Array.from(scope.querySelectorAll('img[src], video[src], video source[src]'));
  return {
    ingredientCount: scope.querySelectorAll('flow-ingredient-chip').length,
    mediaCount: media.length,
    mediaUrls: media.map((item) => item.getAttribute('src')).filter((value) => value !== null),
  };
}

/** Broad source-owned role pre-filter. The descriptor matcher remains the only authority. */
export function exactSurfaceControlSelector(descriptor: ExactSurfaceControlDescriptor): string {
  if (descriptor.requiredStableAttributes.class === 'prosemirror') {
    return '.ProseMirror[contenteditable="true"]';
  }
  if (descriptor.requiredStableAttributes.contenteditable === 'true') {
    return '[contenteditable="true"]';
  }
  return `[role="${escapeCssAttributeValue(descriptor.role)}"]`;
}

/**
 * The live prompt resolver: one structural query followed by canonical descriptor comparison.
 * It never queries a value-bearing control by accessible name and never selects by position.
 */
export async function locateExactSurfaceControl(
  page: Page,
  descriptor: ExactSurfaceControlDescriptor,
): Promise<Locator | undefined> {
  const result = await probeExactSurfaceControl(page, descriptor);
  return result.resolved;
}

export async function probeExactSurfaceControl(
  page: Page,
  descriptor: ExactSurfaceControlDescriptor,
): Promise<{ candidateCount: number; resolved?: Locator }> {
  const candidates = page.locator(exactSurfaceControlSelector(descriptor));
  const total = await candidates.count();
  if (total === 0) return { candidateCount: 0 };
  let match: Locator | undefined;
  let candidateCount = 0;
  for (let index = 0; index < total; index += 1) {
    const candidate = candidates.nth(index);
    const observation = (await candidate.evaluate(
      observeInteractiveElement,
    )) as unknown as RawInteractiveElementObservation;
    if (!matchesExactSurfaceControlDescriptor(observation, descriptor)) continue;
    candidateCount += 1;
    match = candidate;
  }
  return {
    candidateCount,
    ...(candidateCount === 1 && match ? { resolved: match } : {}),
  };
}

function settingsControlLocator(page: Page, descriptor: SurfaceSettingsControlDescriptor): Locator {
  const named =
    'accessibleName' in descriptor && descriptor.accessibleName !== undefined
      ? page.getByRole(descriptor.role, { name: descriptor.accessibleName, exact: true })
      : page.getByRole(descriptor.role);
  const stableAttributes = Object.entries(descriptor.requiredStableAttributes ?? {});
  const presentAttributes = descriptor.requiredPresentAttributes ?? [];
  if (stableAttributes.length === 0 && presentAttributes.length === 0) return named;
  const structuralSelector = [
    ...stableAttributes.map(([name, value]) => `[${name}="${escapeCssAttributeValue(value)}"]`),
    ...presentAttributes.map((name) => `[${name}]`),
  ].join('');
  return named.and(page.locator(structuralSelector));
}

export async function probeSettingsSurfaceControl(
  page: Page,
  descriptor: SurfaceSettingsControlDescriptor,
): Promise<{ candidateCount: number; resolved: boolean }> {
  const candidates = settingsControlLocator(page, descriptor);
  const total = await candidates.count();
  let candidateCount = 0;
  for (let index = 0; index < total; index += 1) {
    const candidate = candidates.nth(index);
    const observation = (await candidate.evaluate(
      observeInteractiveElement,
    )) as unknown as RawInteractiveElementObservation;
    if (matchesSettingsControlDescriptor(observation, descriptor)) candidateCount += 1;
  }
  return { candidateCount, resolved: candidateCount === 1 };
}

export async function locateSettingsSurfaceControl(
  page: Page,
  descriptor: SurfaceSettingsControlDescriptor,
): Promise<Locator | undefined> {
  const candidates = settingsControlLocator(page, descriptor);
  const total = await candidates.count();
  let match: Locator | undefined;
  let candidateCount = 0;
  for (let index = 0; index < total; index += 1) {
    const candidate = candidates.nth(index);
    const observation = (await candidate.evaluate(
      observeInteractiveElement,
    )) as unknown as RawInteractiveElementObservation;
    if (!matchesSettingsControlDescriptor(observation, descriptor)) continue;
    candidateCount += 1;
    match = candidate;
  }
  return candidateCount === 1 ? match : undefined;
}

/** The production settings locator used by both live capture and descriptor-contract E2E tests. */
export async function locateSettingsControlCandidates(
  page: Page,
  descriptor: SurfaceSettingsControlDescriptor,
): ReturnType<SurfaceSettingsCapturePort['locate']> {
  const locator = settingsControlLocator(page, descriptor);
  const total = await locator.count();
  const controls = [];
  for (
    let index = 0;
    index < Math.min(total, SURFACE_SETTINGS_CONTROL_CANDIDATE_LIMIT);
    index += 1
  ) {
    const candidate = locator.nth(index);
    const observation = (await candidate.evaluate(
      observeInteractiveElement,
    )) as unknown as RawInteractiveElementObservation;
    controls.push({
      role: observation.role,
      accessibleName: observation.accessibleName,
      stableAttributes: observation.stableAttributes,
      click: () => candidate.click(),
    });
  }
  return { controls, truncated: total > SURFACE_SETTINGS_CONTROL_CANDIDATE_LIMIT };
}

async function probeShippedGoogleFlowDescriptors(
  page: Page,
): Promise<SurfaceDescriptorProbeEvaluation[]> {
  const prompt = await probeExactSurfaceControl(page, GOOGLE_FLOW_SURFACE.promptControl);
  const settings = await probeSettingsSurfaceControl(page, GOOGLE_FLOW_SETTINGS_CONTROL);
  const promptObservation = {
    candidateCount: prompt.candidateCount,
    resolved: prompt.candidateCount === 1,
  };
  return [
    {
      descriptor: 'prompt_control',
      ...promptObservation,
      agreesWithElements: (elements: readonly SurfaceEvidenceElementObservation[]) =>
        descriptorProbeAgreesWithElements(promptObservation, elements, (element) =>
          matchesExactSurfaceControlDescriptor(element, GOOGLE_FLOW_SURFACE.promptControl),
        ),
    },
    {
      descriptor: 'settings_control',
      candidateCount: settings.candidateCount,
      resolved: settings.resolved,
      agreesWithElements: (elements: readonly SurfaceEvidenceElementObservation[]) =>
        descriptorProbeAgreesWithElements(settings, elements, (element) =>
          matchesSettingsControlDescriptor(element, GOOGLE_FLOW_SETTINGS_CONTROL),
        ),
    },
  ];
}

function escapeCssAttributeValue(value: string): string {
  return value.replaceAll('\\', '\\\\').replaceAll('"', '\\"');
}

/** Raised when the operator's browser cannot be reached or offers nowhere to open a tab. */
export class ChromeAttachError extends Error {
  public constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ChromeAttachError';
  }
}

/** Fixed, non-secret explanations for the broker's acquisition refusals. */
function chromeAttachErrorForAcquire(error: unknown): ChromeAttachError {
  const code =
    error instanceof Error
      ? 'code' in error && typeof error.code === 'string'
        ? error.code
        : error.message
      : '';
  if (code === 'CHROME_OWNER_BUSY') {
    return new ChromeAttachError(
      code,
      'Chrome is reserved by another Echoo process or its previous job leases have not drained. Wait for ownership to clear, then try again.',
    );
  }
  if (code === 'CHROME_NOT_ECHOO_OWNED') {
    return new ChromeAttachError(
      code,
      'Configured Chrome is not a verified headed, visible Studio Chrome; no tab was opened.',
    );
  }
  if (code === 'CHROME_OWNER_FENCED') {
    return new ChromeAttachError(
      code,
      'This Echoo process lost Chrome ownership or is waiting for its previous browser operations and job leases to drain. Try again after recovery.',
    );
  }
  return new ChromeAttachError(
    LIVE_ATTACH_UNREACHABLE,
    `No Chrome answered on the configured debug port. ${LIVE_ATTACH_INSTRUCTION}`,
  );
}

/**
 * The live provider session, driving **the operator's own Chrome** (M04B, D-093).
 *
 * ## Why this replaced launching a browser
 *
 * M04A's readiness pass ran against the real surface and failed correctly: Google refuses sign-in
 * inside a browser opened by automation, so the ladder saw a login wall and reported
 * `surface_changed`. Nothing was broken — the *approach* was wrong. "Echoo opens a browser and the
 * person signs in inside it" cannot work, because the sign-in is precisely the part that is blocked.
 *
 * So Echoo no longer opens a browser and no longer signs in. The operator runs their own Chrome and
 * signs in through Google's ordinary flow, exactly as on any other day. This connects to that
 * already-running session over a debug port **the operator enabled**, works in one tab it opened for
 * itself, closes that tab, and disconnects. The browser is theirs from beginning to end.
 *
 * The launching implementation was **deleted** rather than kept beside this one. Leaving it would
 * leave the capability D-093's first rule forbids sitting in the tree, one composition change away
 * from being reachable; a source scan now asserts that `chromium.launch` appears in the offline
 * fixture session and nowhere else.
 *
 * ## What this file may not do, and what enforces it
 *
 * - **It never starts or stops the browser.** `connectOverCDP` attaches to a running one. There is
 *   no launch call here, no path that falls back to launching, and no port probing: an endpoint the
 *   operator did not configure is a typed refusal made before this class is ever constructed.
 * - **It only ever touches the tab it opened.** `context.newPage()` returns the one `Page` this
 *   file holds, and there is no call anywhere that enumerates the others. `context.pages()` is the
 *   API that would list the operator's tabs, and the boundary scan asserts it is absent from the
 *   whole zone — along with `bringToFront`, which is how a tab that is not ours gets used.
 * - **It reads no credential.** No `cookies()`, no `storageState()`, no `localStorage`, no profile
 *   directory. The session is used by *being inside it*, not by taking it out. The scan asserts
 *   those APIs are absent rather than merely unused.
 * - **It impersonates nothing.** No user-agent override, no `navigator.webdriver` patch, no
 *   `addInitScript`, no stealth anything. Chrome presents itself exactly as it would if the person
 *   had clicked the same controls, because it *is* their Chrome. The scan asserts that too.
 *
 * ## Egress, stated accurately
 *
 * This session does **not** enforce an origin allowlist, and it cannot: this is the operator's own
 * browser, and blocking origins in it would break their web browsing. That is a real difference
 * from `./playwright-session`, whose whole claim is that nothing leaves the machine. What bounds
 * this session is narrower and worth naming precisely: exactly one tab, opened by Echoo; that tab
 * navigates only to the provider surface; and nothing is read from any other tab.
 */
export class AttachedChromeSession implements LiveProviderSession {
  /** How many times a browser was attached to. Never a launch count — nothing here launches. */
  public attachments = 0;
  private readonly smokeSettingsSignatures = new Map<string, string>();
  private readonly smokePlaceholderSupport = new Map<string, boolean>();
  private activeSmokeConfigurationId: string | undefined;
  /** The durable job the current generation belongs to; it names every evidence file (M06-1i §11). */
  private activeJobId: string | undefined;
  private activeNetworkCapture:
    | {
        recorder: PostCreateNetworkRecorder<Request>;
        startedAt: number;
        onRequest: (request: Request) => void;
        onResponse: (response: Response) => void;
      }
    | undefined;

  /**
   * The one project this session may ever drive, parsed from the configured URL exactly once.
   *
   * Parsed once rather than compared per navigation because the comparison must survive the
   * provider rewriting host and path. `null` means the configuration names no project at all, and
   * that is itself a refusal: M05 runs inside an already-created authorized project or it does not
   * run. Nothing here creates, chooses, or infers one.
   */
  private readonly authorizedProjectId: string | null;

  /**
   * How many times this session has reloaded the one tab it owns.
   *
   * Zero for the whole of a production generation: nothing on the consequential path reloads any
   * more. It is not removed, because the readiness and diagnostic passes still navigate, and every
   * inventory observation states which session it came from so that no comparison can silently span
   * two of them.
   */
  private pageSessionOrdinal = 0;

  public constructor(
    private readonly composeUrl: string,
    private readonly debugPort: number,
    private readonly surfaceEvidence?: SurfaceEvidenceRecorder,
    private readonly options: AttachedChromeSessionOptions = {},
  ) {
    this.authorizedProjectId = parseFlowProjectId(composeUrl);
  }

  /** The exact authorized project id, so a caller and a test can name what this session is bound to. */
  public get authorizedFlowProjectId(): string | null {
    return this.authorizedProjectId;
  }

  /** Narrow preparation capability. No runGeneration/submit/upload/Page escapes this closure. */
  public preparationComposer(
    browser: Browser,
    frozen: FrozenPreparationRequest,
  ): PreparationComposerPort {
    let page: Page | undefined, opening: Promise<Page> | undefined;
    let uploaded = false;
    let proof: PreparedReferenceProof | undefined,
      configured = false;
    const get = (): Promise<Page> =>
      (opening ??= (async () => {
        const context = browser.contexts()[0];
        if (!context) throw new PreparationError('CHROME_NOT_ECHOO_OWNED');
        page = await context.newPage();
        await this.navigateOwnedTab(page, 'fresh', this.composeUrl);
        const cold = await this.waitForColdComposer(
          page,
          this.composeUrl,
          frozen.providerProjectId,
          true,
        );
        if ('refusal' in cold)
          throw new PreparationError(
            cold.refusal.kind === 'sign_in_required'
              ? 'PREPARATION_SESSION_CHANGED'
              : 'PREPARATION_PROJECT_MISMATCH',
          );
        return page;
      })());
    const assertContext = async () => {
      const current = await get();
      const identity = await this.confirmHydratedProjectContext(current, frozen.providerProjectId);
      if (!identity.ok) throw new PreparationError('PREPARATION_PROJECT_MISMATCH');
    };
    return {
      ownedTabUrl: async () => (await get()).url(),
      assertAttendedSession: assertContext,
      proveEmptyComposer: async () => {
        const current = await get(),
          field = await this.exactPrompt(current);
        if (
          !field ||
          (await this.productionReferenceCount(current)) !== 0 ||
          (await field.innerText()).trim() !== ''
        )
          throw new PreparationError('PREPARATION_COMPOSER_NOT_EMPTY');
      },
      uploadImageOnce: async (bytes) => {
        if (uploaded || proof) throw new PreparationError('PREPARATION_REFERENCE_MISMATCH');
        uploaded = true;
        await assertContext();
        return this.uploadPreparedImage(
          await get(),
          frozen.intent.settings,
          bytes,
          frozen.providerProjectId,
        );
      },
      attachVerifiedExistingImage: async (receipt) => {
        if (
          proof ||
          canonicalPreparationJson(receipt.source) !== canonicalPreparationJson(frozen.source)
        )
          throw new PreparationError('PREPARATION_REFERENCE_MISMATCH');
        await assertContext();
        proof = await this.attachPreparedExistingReference(
          await get(),
          frozen.intent.settings,
          receipt,
        );
      },
      configureSavedIntentOnce: async (intent) => {
        if (
          configured ||
          !proof ||
          canonicalPreparationJson(intent) !== canonicalPreparationJson(frozen.intent)
        )
          throw new PreparationError('PREPARATION_INPUT_CHANGED');
        configured = true;
        const current = await get();
        const configuration = productionSmokeConfiguration(
          'prepared_generation',
          intent.prompt,
          intent.settings,
        );
        const result = await this.configureSmokeSurface(current, configuration);
        if (!result.configured)
          throw new PreparationError(
            result.refusal.reason === 'duration_derived_mismatch'
              ? durationMismatchCode(result.refusal.observed)
              : 'PREPARATION_READBACK_MISMATCH',
          );
        const typed = await this.typeSmokePrompt(current, intent.prompt);
        if (!typed.verified) throw new PreparationError('PREPARATION_READBACK_MISMATCH');
      },
      readExactTupleAndQuote: async () => {
        if (!configured || !proof) throw new PreparationError('PREPARATION_READBACK_MISMATCH');
        return this.readPreparedComposer(await get(), frozen, proof);
      },
      closeOwnedTab: async () => {
        if (page && !page.isClosed()) await page.close();
      },
    };
  }

  /**
   * Prepare's one upload (production mode, PO 2026-11-12): the managed image goes into Flow's
   * Ingredients library through the same picker upload the paid path uses, and the one new
   * picker item it produced is settled on the grid as a typed image. The picker is then closed
   * without attaching; attachment is the separate, receipt-driven step that follows.
   */
  /**
   * The picker key of the grid tile that carries this `data-media-id` in the current tab, or null.
   * Exactly one tile, with a canonical media URL; nothing else is read.
   */
  private async gridMediaKeyForUuid(page: Page, uuid: string): Promise<string | null> {
    const tiles = page.locator(`[data-media-id="${uuid.toLowerCase()}"]`);
    if ((await tiles.count().catch(() => 0)) !== 1) return null;
    const raw = await tiles
      .first()
      .evaluate(
        (element: {
          getAttribute(name: string): string | null;
          querySelector(selector: string): { getAttribute(name: string): string | null } | null;
        }) =>
          element.getAttribute('src') ?? element.querySelector('img')?.getAttribute('src') ?? '',
      )
      .catch(() => '');
    if (!raw) return null;
    let absolute: string;
    try {
      absolute = new URL(raw, page.url()).toString();
    } catch {
      return null;
    }
    const canonical = canonicalizeProviderMediaUrl(absolute);
    return canonical ? providerMediaIdentity(canonical) : null;
  }

  private async uploadPreparedImage(
    page: Page,
    settings: GenerationSettings,
    bytes: Uint8Array,
    providerProjectId: string,
  ): Promise<SourceImageObservation> {
    const sourceSha256 = createHash('sha256').update(bytes).digest('hex');
    const nothing = (reason: string): SourceImageObservation => ({
      sourceSha256,
      evidenceDigest: createHash('sha256').update(`prepared-upload:${reason}`).digest('hex'),
      image: null,
      failure: reason,
    });
    if (
      (await this.productionReferenceCount(page)) !== 0 ||
      !(await this.prepareReferenceComposer(page, settings))
    )
      throw new PreparationError('PREPARATION_COMPOSER_NOT_EMPTY');
    if (!(await this.openIngredientPicker(page))) return nothing('picker_not_opened');
    const picker = await this.waitForIngredientPickerState(page, isIngredientPickerOpen);
    if (!isIngredientPickerOpen(picker.state)) return nothing('picker_not_open');
    const mimeType = sniffImageMimeType(bytes);
    if (!mimeType) throw new PreparationError('PREPARATION_REFERENCE_MISMATCH');
    const resolved = await this.uploadReferenceFile(page, {
      name: `echoo-reference.${mimeType === 'image/png' ? 'png' : mimeType === 'image/webp' ? 'webp' : 'jpg'}`,
      mimeType,
      buffer: bytes,
    });
    await this.closeIngredientPicker(page).catch(() => undefined);
    if ('stage' in resolved) return nothing(resolved.stage);
    const deadline = this.nowMilliseconds() + GOOGLE_FLOW_UPLOAD_VISIBLE_TIMEOUT_MILLISECONDS;
    const gridId = providerPickerGridIdentity(resolved.pickerIdentity, 'image');
    const settle = (until: number) =>
      gridId
        ? this.settleReferenceGridIdentity(page, gridId, until, () => undefined)
        : this.settleCanonicalImageReference(page, resolved.pickerIdentity, until, () => undefined);
    let settled = await settle(Math.min(deadline, this.nowMilliseconds() + 45_000));
    if (typeof settled === 'string') {
      // A long-lived headless tab can keep showing the upload as pending while a fresh load shows
      // the finished image (live 2026-11-13). This is the Prepare's own tab and nothing is paid
      // yet, so reload it once and look again.
      await this.navigateOwnedTab(page, 'fresh', this.composeUrl);
      const cold = await this.waitForColdComposer(page, this.composeUrl, providerProjectId, true);
      if ('refusal' in cold) return nothing('reload_refused');
      settled = await settle(this.nowMilliseconds() + 45_000);
    }
    if (typeof settled === 'string') return nothing(settled);
    const id = settled.providerResultId;
    const identity: VerifiedReferenceReceipt['identity'] | null = id.startsWith('flow_media_id_')
      ? { kind: 'provider_uuid', value: id.slice('flow_media_id_'.length) }
      : /^flow_media_sha256_[0-9a-f]{64}$/u.test(id)
        ? { kind: 'canonical_hash', value: id.slice('flow_media_sha256_'.length) }
        : null;
    if (!identity) return nothing('identity_not_canonicalisable');
    return {
      sourceSha256,
      evidenceDigest: createHash('sha256')
        .update(canonicalPreparationJson({ kind: 'prepared-upload', providerResultId: id }))
        .digest('hex'),
      image: {
        identity,
        settled: settled.settled,
        providerTypedImage: settled.providerTypedImage === true,
        imageReady: settled.imageReady,
        videoReady: settled.videoReady,
      },
    };
  }

  private async attachPreparedExistingReference(
    page: Page,
    settings: GenerationSettings,
    receipt: VerifiedReferenceReceipt,
  ): Promise<PreparedReferenceProof> {
    if (
      (await this.productionReferenceCount(page)) !== 0 ||
      !(await this.prepareReferenceComposer(page, settings))
    )
      throw new PreparationError('PREPARATION_COMPOSER_NOT_EMPTY');
    const prompt = await this.exactPrompt(page);
    if (!prompt || 'stage' in (await this.reopenIngredientPickerAtTop(page)))
      throw new PreparationError('PREPARATION_REFERENCE_MISMATCH');
    const all = await this.scanIngredientPicker(page);
    if (!all.exhausted) throw new PreparationError('PREPARATION_REFERENCE_MISMATCH');
    const expected = preparedIdentityKey(receipt.identity);
    const bridged =
      receipt.identity.kind === 'provider_uuid'
        ? await this.gridMediaKeyForUuid(page, receipt.identity.value)
        : null;
    // No tile in the grid's rendered front window carries the receipt's UUID: the image is gone, or
    // newer results pushed it out of the window the paid run's attribution can see (live 2026-11-13).
    // Either way the caller uploads it again; the picker is closed first so that upload starts clean.
    if (receipt.identity.kind === 'provider_uuid' && bridged === null) {
      await this.closeIngredientPicker(page).catch(() => undefined);
      throw new PreparationError('PREPARATION_REFERENCE_IMAGE_MISSING');
    }
    const pickerKey = preparedPickerEntry(all.entries, receipt.identity, bridged);
    const entry = pickerKey ? all.entries.get(pickerKey) : undefined;
    if (!pickerKey || !entry) throw new PreparationError('PREPARATION_REFERENCE_MISMATCH');
    if ('stage' in (await this.reopenIngredientPickerAtTop(page)))
      throw new PreparationError('PREPARATION_REFERENCE_MISMATCH');
    const located = await this.scanIngredientPicker(page, { stopWhenFound: pickerKey });
    const option = this.pickerOptionByMediaToken(page, entry.canonicalMediaUrl);
    if (located.foundOccurrences !== 1 || !option || (await option.count()) !== 1)
      throw new PreparationError('PREPARATION_REFERENCE_MISMATCH');
    const observed = await observeProviderMedia(option);
    const picker = providerPickerIdentityObservation(
      entry.canonicalMediaUrl,
      observed.providerMediaId,
    );
    if (!preparedIdentityMatches(picker, receipt.identity, bridged))
      throw new PreparationError('PREPARATION_REFERENCE_MISMATCH');
    const before = await this.composerAttachmentSnapshot(prompt);
    if (before.ingredientCount !== 0) throw new PreparationError('PREPARATION_COMPOSER_NOT_EMPTY');
    const attached = await this.attachSelectedPickerOption(page, prompt, option, before);
    if (attached !== 'attached') throw new PreparationError('PREPARATION_REFERENCE_MISMATCH');
    // Live 2026-11-13: the chip's image renders a moment after attachment; read it once it has.
    const first = await this.settledReferenceIdentities(page, 1),
      second = await this.readProductionReferenceIdentities(page);
    const grid = await this.readResultInventory(page);
    const items = grid.items.filter((x) => x.providerResultId === expected);
    if (
      !googleFlowInventoryReadIsValid(grid) ||
      items.length !== 1 ||
      !items[0]?.settled ||
      items[0].providerTypedImage !== true ||
      !items[0].imageReady ||
      items[0].videoReady ||
      first?.length !== 1 ||
      second?.length !== 1 ||
      first[0] !== second[0]
    )
      throw new PreparationError('PREPARATION_REFERENCE_MISMATCH');
    const [chipFingerprint] = first;
    if (!chipFingerprint) throw new PreparationError('PREPARATION_REFERENCE_MISMATCH');
    return {
      ordinal: 0,
      receipt,
      mediaType: 'image',
      role: 'reference',
      pickerIdentity: receipt.identity,
      gridIdentity: receipt.identity,
      chipFingerprint,
      chipCorrelation: {
        kind: 'observed_selection_to_chip',
        evidenceDigest: createHash('sha256')
          .update(
            canonicalPreparationJson({
              picker: receipt.identity,
              grid: receipt.identity,
              chipFingerprint,
            }),
          )
          .digest('hex'),
        extractorVersion: 1,
      },
      providerTypedImage: true,
      imageReady: true,
      videoReady: false,
    };
  }

  private async readPreparedComposer(
    page: Page,
    frozen: FrozenPreparationRequest,
    proof: PreparedReferenceProof,
  ): Promise<PreparationRead> {
    const settings = frozen.intent.settings;
    if (
      settings.mediaType !== 'video' ||
      settings.model !== 'Omni 1.2 Flash' ||
      settings.videoMode !== 'Ingredients' ||
      settings.batchCount !== 1
    )
      throw new PreparationError('PREPARATION_SCOPE_UNSUPPORTED');
    const read = await this.verifyProductionSettings(page, settings, 1, [proof.chipFingerprint]);
    if (!read.matched)
      throw new PreparationError(
        read.refusal?.reason === 'duration_derived_mismatch'
          ? durationMismatchCode(read.refusal.observed)
          : 'PREPARATION_READBACK_MISMATCH',
      );
    const prompt = await this.verifySmokePrompt(page, frozen.intent.prompt);
    if (!prompt.verified) throw new PreparationError('PREPARATION_READBACK_MISMATCH');
    const expected = preparedIdentityKey(proof.gridIdentity);
    const grid = await this.readResultInventory(page),
      items = grid.items.filter((x) => x.providerResultId === expected);
    if (
      !googleFlowInventoryReadIsValid(grid) ||
      items.length !== 1 ||
      !items[0]?.settled ||
      items[0].providerTypedImage !== true ||
      !items[0].imageReady ||
      items[0].videoReady
    )
      throw new PreparationError('PREPARATION_REFERENCE_MISMATCH');
    await this.openSmokeSettings(page);
    let duration: Awaited<ReturnType<AttachedChromeSession['verifyProductionDuration']>>;
    let quote: ReturnType<typeof parseGoogleFlowCreditQuote>;
    try {
      duration = await this.verifyProductionDuration(
        page,
        productionSmokeConfiguration('prepared_duration', '', settings),
      );
      quote = parseGoogleFlowCreditQuote(await this.currentCreditLines(page));
    } finally {
      await this.closeSmokeSettings(page);
    }
    if (!duration.matched || !duration.observed)
      throw new PreparationError(durationMismatchCode(duration.observed));
    const parsed = /^(\d+)(?:s| Sec)$/u.exec(duration.observed);
    if (!parsed || !quote.accepted) throw new PreparationError('PREPARATION_QUOTE_UNAVAILABLE');
    const final = await this.verifyProductionSettings(page, settings, 1, [proof.chipFingerprint]);
    if (
      !final.matched ||
      final.observed !== read.observed ||
      !(await this.verifySmokePrompt(page, frozen.intent.prompt)).verified
    )
      throw new PreparationError('PREPARATION_READBACK_MISMATCH');
    return {
      observed: {
        mediaType: 'video',
        model: 'Omni 1.2 Flash',
        videoMode: 'Ingredients',
        aspectRatio: settings.aspectRatio as '9:16' | '16:9' | '1:1',
        resolution: settings.resolution,
        durationSeconds: Number(parsed[1]),
        batchCount: 1,
        referenceCount: 1,
        promptDigest: createHash('sha256').update(frozen.intent.prompt, 'utf8').digest('hex'),
        settingsSignatureDigest: createHash('sha256')
          .update(read.observed ?? '')
          .digest('hex'),
        orderedReferenceSignatureDigest: createHash('sha256')
          .update(JSON.stringify([proof.chipFingerprint]))
          .digest('hex'),
      },
      references: [proof],
      quote: {
        unit: 'credits',
        amount: quote.credits,
        authorizedCeiling: frozen.intent.authorizedCreditBudget,
      },
    };
  }

  /** One coherent/injectable clock for the final-baseline → Create-attempt measurement. */
  private nowMilliseconds(): number {
    return this.options.nowMilliseconds?.() ?? Date.now();
  }

  /**
   * The project ids the page states about itself.
   *
   * Read from the surface's own project-bearing hrefs, bounded, and never from text. This is
   * corroboration for the URL, not a substitute for it: an empty result is not a contradiction,
   * because absence from one capture is not proof of absence from the provider
   * (ENGINEERING_STANDARDS §13).
   */
  private async observePageProjectIds(page: Page): Promise<string[]> {
    const anchors = page.locator('a[href*="/project/"]');
    const count = Math.min(
      await anchors.count().catch(() => 0),
      GOOGLE_FLOW_PROJECT_EVIDENCE_LINK_LIMIT,
    );
    const hrefs: (string | null)[] = [];
    for (let index = 0; index < count; index += 1) {
      hrefs.push(
        await anchors
          .nth(index)
          .getAttribute('href')
          .catch(() => null),
      );
    }
    return flowProjectIdsFromHrefs(hrefs, page.url());
  }

  /**
   * Asserts, after navigation, that the owned tab settled inside the exact authorized project.
   *
   * Bounded polling on `page.url()` and nothing else, because the observed provider rewrite happens
   * during load. The moment the URL names the authorized project this returns; the moment the bound
   * is reached it returns the refusal it last observed. It never waits for a composer, so a page
   * that is not the authorized project is refused in seconds instead of presenting as a hang.
   */
  private async settleProjectContext(
    page: Page,
    authorizedProjectId: string | null = this.authorizedProjectId,
  ): Promise<FlowProjectContextEvaluation> {
    const evaluate = (): FlowProjectContextEvaluation =>
      evaluateFlowProjectContext({
        authorizedProjectId,
        currentUrl: page.url(),
      });
    if (!authorizedProjectId) return evaluate();
    const deadline = Date.now() + GOOGLE_FLOW_PROJECT_SETTLE_TIMEOUT_MILLISECONDS;
    let evaluation = evaluate();
    while (!evaluation.ok && Date.now() < deadline) {
      await page.waitForTimeout(GOOGLE_FLOW_PROJECT_SETTLE_POLL_MILLISECONDS);
      evaluation = evaluate();
    }
    return evaluation;
  }

  /**
   * The second assertion, made once the surface is hydrated (§2.2 of the M05 close prompt).
   *
   * The first assertion runs before the composer exists, so the page cannot yet state anything
   * about itself. This one re-reads the URL *and* the surface's own project references, so a
   * provider redirect that completed after the composer appeared is still refused before a single
   * consequential control is resolved.
   */
  private async confirmHydratedProjectContext(
    page: Page,
    authorizedProjectId: string | null = this.authorizedProjectId,
  ): Promise<FlowProjectContextEvaluation> {
    const deadline = Date.now() + GOOGLE_FLOW_PROJECT_SETTLE_TIMEOUT_MILLISECONDS;
    for (;;) {
      const pageProjectIds = await this.observePageProjectIds(page);
      const settled = Date.now() >= deadline;
      const evaluation = evaluateFlowProjectContext({
        authorizedProjectId,
        currentUrl: page.url(),
        pageProjectIds,
        pageEvidenceSettled: settled,
      });
      // Corroborated, or refused. The only reason to keep looking is an empty read before the
      // bound, which means the page has not finished saying what it is.
      if (!evaluation.ok || pageProjectIds.length > 0) return evaluation;
      await page.waitForTimeout(GOOGLE_FLOW_PROJECT_SETTLE_POLL_MILLISECONDS);
    }
  }

  private ingredientPickerTrigger(page: Page): Locator {
    return page
      .getByRole('button', { name: 'Add ingredients to the prompt box', exact: true })
      .and(page.locator('[aria-haspopup="true"][aria-expanded]'));
  }

  private async openIngredientPicker(page: Page): Promise<boolean> {
    const trigger = this.ingredientPickerTrigger(page);
    if ((await trigger.count()) !== 1) return false;
    if ((await trigger.getAttribute('aria-expanded')) === 'true') return true;
    await trigger.click();
    return this.waitForExpandedState(page, trigger, 'true');
  }

  private async closeIngredientPicker(page: Page): Promise<void> {
    const trigger = this.ingredientPickerTrigger(page);
    if ((await trigger.count()) !== 1) return;
    if ((await trigger.getAttribute('aria-expanded')) === 'false') return;
    await page.keyboard.press('Escape');
    if (!(await this.waitForExpandedState(page, trigger, 'false'))) {
      throw new Error('ingredient_picker_close_not_observed');
    }
  }

  private async exactVisibleButton(
    scope: Page | Locator,
    acceptedNames: readonly string[],
  ): Promise<Locator | undefined> {
    const accepted = new Set(acceptedNames.map(normalizeFlowVisibleName));
    const candidates = scope.locator('button');
    const matches: Locator[] = [];
    // The bound is a guard against an unbounded page, not a filter. With the ingredient picker open
    // over a populated result grid this surface renders well over a hundred buttons, and a cap of
    // 128 silently excluded the `Upload media` control that sits past them — a control the earlier
    // probe measured at index 83 when the grid was smaller.
    for (let index = 0; index < Math.min(await candidates.count(), 400); index += 1) {
      const candidate = candidates.nth(index);
      if (!(await candidate.isVisible())) continue;
      const visibleName = normalizeFlowVisibleName((await candidate.innerText()) ?? '');
      // The consequential-name guard is applied to the **whole** visible name, before any icon token
      // is stripped, so nothing can be admitted by removing part of what it says.
      if (isConsequentialFlowControlName(visibleName)) continue;
      if (accepted.has(visibleName) || accepted.has(withoutLeadingIconToken(visibleName))) {
        matches.push(candidate);
      }
    }
    return matches.length === 1 ? matches[0] : undefined;
  }

  /**
   * A bounded scroll-and-collect pass over the ingredient picker.
   *
   * ## Why scrolling, and why it is not a fallback
   *
   * MACHINE-OBSERVED, 2026-09-04: the picker is **virtualized**. One enumeration of the rendered
   * `role="option"` elements returned seven identities where the durable inventory, gathered by the
   * same code path on 2026-09-03, held twenty-three. Nothing about the assets changed; only how many
   * of them the provider had rendered at that moment. A single-pass read is therefore not "the
   * library" — it is a window onto it, and treating the window as the whole was why an exact,
   * durably-known reference could not be resolved.
   *
   * So the list is advanced deliberately, by scrolling the last rendered option into view, until it
   * stops yielding new identities. That is bounded on both axes and it stops early: a caller looking
   * for one exact identity returns the moment it is rendered, with the live locator, because a
   * locator for a virtualized row is only valid while that row exists.
   *
   * ## What it does not relax
   *
   * Uniqueness. `occurrences` is the largest number of *simultaneously rendered* options sharing one
   * canonical identity, which is the same ambiguity check the single-pass read made — a reference
   * that resolves to two options still refuses. Scrolling makes more of the library reachable; it
   * never makes an ambiguous match acceptable.
   */
  private async scanIngredientPicker(
    page: Page,
    options: { stopWhenFound?: string } = {},
  ): Promise<{
    entries: Map<
      string,
      {
        mediaKind: 'image' | 'video' | 'unknown';
        canonicalMediaUrl: string;
        occurrences: number;
        /** The option's own `data-media-id` UUID when it renders one (prepared-route lookup). */
        providerMediaId?: string | null;
      }
    >;
    found: Locator | undefined;
    foundOccurrences: number;
    rounds: number;
    exhausted: boolean;
  }> {
    const entries = new Map<
      string,
      {
        mediaKind: 'image' | 'video' | 'unknown';
        canonicalMediaUrl: string;
        occurrences: number;
        /** The option's own `data-media-id` UUID when it renders one (prepared-route lookup). */
        providerMediaId?: string | null;
      }
    >();
    const candidates = page.getByRole('option');
    let idleRounds = 0;
    let rounds = 0;
    for (; rounds < GOOGLE_FLOW_PICKER_MAX_ROUNDS; rounds += 1) {
      const sizeBefore = entries.size;
      const total = Math.min(await candidates.count(), GOOGLE_FLOW_PICKER_MAX_RENDERED_OPTIONS);
      const renderedThisRound = new Map<string, number>();
      let lastVisible: Locator | undefined;
      let target: Locator | undefined;
      for (let index = 0; index < total; index += 1) {
        const candidate = candidates.nth(index);
        if (!(await candidate.isVisible().catch(() => false))) continue;
        lastVisible = candidate;
        const observed = await observeProviderMedia(candidate);
        const canonicalMediaUrl = observed.rawMediaUrl
          ? canonicalizeProviderMediaUrl(observed.rawMediaUrl)
          : null;
        if (!canonicalMediaUrl) continue;
        const providerAssetId = providerMediaIdentity(canonicalMediaUrl);
        renderedThisRound.set(providerAssetId, (renderedThisRound.get(providerAssetId) ?? 0) + 1);
        const existing = entries.get(providerAssetId);
        entries.set(providerAssetId, {
          mediaKind: observed.mediaKind,
          canonicalMediaUrl,
          providerMediaId: observed.providerMediaId ?? existing?.providerMediaId ?? null,
          occurrences: Math.max(
            existing?.occurrences ?? 0,
            renderedThisRound.get(providerAssetId) ?? 1,
          ),
        });
        if (options.stopWhenFound === providerAssetId) target = candidate;
      }
      if (target && options.stopWhenFound !== undefined) {
        return {
          entries,
          found: target,
          foundOccurrences: renderedThisRound.get(options.stopWhenFound) ?? 0,
          rounds: rounds + 1,
          exhausted: false,
        };
      }
      idleRounds = entries.size === sizeBefore ? idleRounds + 1 : 0;
      if (idleRounds >= GOOGLE_FLOW_PICKER_IDLE_ROUNDS || !lastVisible) {
        // Exhausted without the requested identity: the caller refuses rather than substituting.
        return {
          entries,
          found: undefined,
          foundOccurrences: 0,
          rounds: rounds + 1,
          exhausted: true,
        };
      }
      // Advancing a virtualized list without knowing which element scrolls: bring the last rendered
      // row into view and let the provider render the next window.
      await lastVisible.scrollIntoViewIfNeeded().catch(() => undefined);
      await page.waitForTimeout(GOOGLE_FLOW_PICKER_SETTLE_MILLISECONDS);
    }
    return { entries, found: undefined, foundOccurrences: 0, rounds, exhausted: false };
  }

  private async providerAssetInventory(
    page: Page,
  ): Promise<Parameters<Parameters<LiveProviderSession['runGeneration']>[0]['onSurfaceReady']>[0]> {
    const openedPicker = await this.openIngredientPicker(page).catch(() => false);
    if (!openedPicker) return [];
    // The whole reachable library, not the first rendered window of it. The picker is virtualized,
    // so a single enumeration under-reports it — see `scanIngredientPicker`.
    const scan = await this.scanIngredientPicker(page);
    await this.closeIngredientPicker(page).catch(() => undefined);
    return [...scan.entries].map(([providerAssetId, entry]) => ({
      providerAssetId,
      mediaKind: entry.mediaKind,
      // Labels may contain the person's prompt. Canonical media identity, not content, is the
      // inventory key and the exact selection evidence used later.
      stableLabel: null,
      canonicalMediaUrl: entry.canonicalMediaUrl,
    }));
  }

  /**
   * Non-consequential M05 matrix observation in one attachment and one owned tab. This method has
   * no submit callback and no code path that resolves or clicks the consequential control.
   */
  public async observeSettingsQuotesReadOnly(
    cells: ReadonlyArray<{ id: string; settings: GenerationSettings }>,
  ): Promise<
    Array<{
      id: string;
      settings: GenerationSettings;
      applied: boolean;
      quotedCredits: number | null;
      refusalReason: string | null;
    }>
  > {
    this.attachments += 1;
    let browser: Browser;
    let connectionLease: CdpLease;
    try {
      connectionLease = await this.acquireConnection(chromeDebugEndpoint(this.debugPort));
      browser = connectionLease.browser;
    } catch (error) {
      throw chromeAttachErrorForAcquire(error);
    }
    const context: BrowserContext | undefined = browser.contexts()[0];
    if (!context) {
      await this.detach(connectionLease);
      throw new ChromeAttachError(
        LIVE_ATTACH_NO_CONTEXT,
        `Chrome is running but has no window to open a tab in. ${LIVE_ATTACH_INSTRUCTION}`,
      );
    }
    const page = await context.newPage().catch(async (error: unknown) => {
      await this.detach(connectionLease);
      throw error;
    });
    const results: Array<{
      id: string;
      settings: GenerationSettings;
      applied: boolean;
      quotedCredits: number | null;
      refusalReason: string | null;
    }> = [];
    try {
      await this.navigateOwnedTab(page, 'fresh');
      const projectContext = await this.settleProjectContext(page);
      if (!projectContext.ok) {
        throw new Error(
          `M05_QUOTE_MATRIX_PROJECT_CONTEXT:${flowProjectContextDiagnostic(projectContext)}`,
        );
      }
      if (await this.firstPresent(page, GOOGLE_FLOW_SURFACE.signInSelectors)) {
        throw new Error('M05_QUOTE_MATRIX_SIGN_IN_REQUIRED');
      }
      if (!(await this.waitForSmokePrompt(page)))
        throw new Error('M05_QUOTE_MATRIX_SURFACE_CHANGED');
      const promptConfigurationId = `m05_quote_prompt_${createHash('sha256')
        .update(cells.map((cell) => cell.id).join('|'))
        .digest('hex')
        .slice(0, 12)}`;
      this.activeSmokeConfigurationId = promptConfigurationId;
      const cleared = await this.clearSmokePrompt(page, promptConfigurationId);
      if (!cleared.verified) throw new Error('M05_QUOTE_MATRIX_PROMPT_CLEAR_UNVERIFIED');
      const diagnosticPrompt = 'M05 settings quote observation';
      const typed = await this.typeSmokePrompt(page, diagnosticPrompt);
      if (!typed.verified || !(await this.verifySmokePrompt(page, diagnosticPrompt)).verified) {
        throw new Error('M05_QUOTE_MATRIX_PROMPT_READBACK_MISMATCH');
      }
      for (const cell of cells) {
        const configuration = productionSmokeConfiguration(
          `m05_quote_${createHash('sha256').update(cell.id).digest('hex').slice(0, 12)}`,
          diagnosticPrompt,
          cell.settings,
        );
        this.activeSmokeConfigurationId = configuration.id;
        const configured = await this.configureSmokeSurface(page, configuration);
        if (
          !configured.configured ||
          !(await this.verifyProductionSettings(page, cell.settings)).matched
        ) {
          results.push({
            id: cell.id,
            settings: cell.settings,
            applied: false,
            quotedCredits: null,
            refusalReason: configured.configured
              ? 'settings_readback_mismatch'
              : configured.refusalReason,
          });
          continue;
        }
        await this.openSmokeSettings(page);
        const quote = parseGoogleFlowCreditQuote(await this.currentCreditLines(page));
        await this.closeSmokeSettings(page);
        results.push({
          id: cell.id,
          settings: cell.settings,
          applied: quote.accepted,
          quotedCredits: quote.accepted ? quote.credits : null,
          refusalReason: quote.accepted ? null : quote.reason,
        });
      }
      return results;
    } finally {
      const prompt = await this.exactPrompt(page).catch(() => undefined);
      if (prompt) await clearSlatePrompt(page, prompt).catch(() => undefined);
      await page.close().catch(() => undefined);
      await this.detach(connectionLease);
    }
  }

  /**
   * One non-consequential readiness pass over the authorized project, in one attachment.
   *
   * ## Why this exists as a method rather than a script
   *
   * ENGINEERING_STANDARDS §13: a surface whose DOM depends on interaction state is understood by
   * driving it, and the pattern that cost this project weeks was opening and closing a browser per
   * control. So this is **one** attachment, **one** Echoo-owned tab, and every check runs against
   * the same live page in order. It also drives the *production* helpers — the same project guard,
   * the same composer descriptor, the same settings panel resolution, the same picker trigger — so
   * what it confirms is what a paid run will use, not a parallel implementation of it.
   *
   * ## What it cannot do
   *
   * There is no submit resolution, no submit click, and no callback through which a caller could
   * request one. It never types into the composer, never uploads, never attaches a reference, and
   * never selects a settings option: every interaction is opening something and closing it again.
   * The one menu it opens on a result tile is filtered by the same forbidden-action predicate the
   * production download path uses, and it stops at reading the visible variant names.
   */
  public async observeProjectReadinessReadOnly(): Promise<GoogleFlowProjectReadinessObservation> {
    this.attachments += 1;
    let browser: Browser;
    let connectionLease: CdpLease;
    try {
      connectionLease = await this.acquireConnection(chromeDebugEndpoint(this.debugPort));
      browser = connectionLease.browser;
    } catch (error) {
      throw chromeAttachErrorForAcquire(error);
    }
    const context: BrowserContext | undefined = browser.contexts()[0];
    if (!context) {
      await this.detach(connectionLease);
      throw new ChromeAttachError(
        LIVE_ATTACH_NO_CONTEXT,
        `Chrome is running but has no window to open a tab in. ${LIVE_ATTACH_INSTRUCTION}`,
      );
    }
    const page = await context.newPage().catch(async (error: unknown) => {
      await this.detach(connectionLease);
      throw error;
    });
    const observation: GoogleFlowProjectReadinessObservation = {
      authorizedProjectId: this.authorizedProjectId,
      settledProjectContext: null,
      hydratedProjectContext: null,
      pageProjectIds: [],
      composerResolved: false,
      settingsSurfaceOpened: false,
      settingsControlNames: [],
      creditQuoteLinePresent: false,
      referencePickerOpened: false,
      providerAssetCount: 0,
      providerImageAssetCount: 0,
      providerAssetIds: [],
      resultTileCount: 0,
      resultIdentityStability: null,
      downloadAffordancePresent: false,
      downloadLookupReason: null,
      downloadVariantNames: [],
      forbiddenNeighbourNames: [],
      acquiredExistingOriginal: null,
      signInRequired: false,
    };
    try {
      await this.navigateOwnedTab(page, 'fresh');
      observation.settledProjectContext = await this.settleProjectContext(page);
      if (!observation.settledProjectContext.ok) return observation;

      if (await this.firstPresent(page, GOOGLE_FLOW_SURFACE.signInSelectors)) {
        observation.signInRequired = true;
        return observation;
      }
      observation.hydratedProjectContext = await this.confirmHydratedProjectContext(page);
      observation.pageProjectIds = await this.observePageProjectIds(page);
      if (!observation.hydratedProjectContext.ok) return observation;

      const cold = await this.waitForColdComposer(
        page,
        this.composeUrl,
        this.authorizedProjectId,
        true,
      );
      if ('refusal' in cold)
        throw new ChromeAttachError(
          cold.refusal.kind === 'sign_in_required'
            ? LIVE_SIGN_IN_REQUIRED
            : 'FLOW_COLD_START_REFUSED',
          'Flow readiness refused before any consequential action (' + cold.refusal.kind + ')',
        );
      observation.composerResolved = true;

      // The complete settings surface, opened and closed. Nothing is selected: a settings change is
      // observation on a diagnostic run and a requested state on a paid one, and this run is the
      // former, so it reads what is there rather than moving it.
      // Tolerated rather than fatal: a readiness pass reports what it found, and "the settings
      // surface did not open" is one of the things it exists to find out.
      observation.settingsSurfaceOpened = await this.openSmokeSettings(page)
        .then(() => true)
        .catch(() => false);
      const panel = await this.settingsPanel(page);
      if (panel) {
        const controls = panel.locator('[role="radio"], [role="button"], button');
        const total = Math.min(await controls.count(), 64);
        const names = new Set<string>();
        for (let index = 0; index < total; index += 1) {
          const candidate = controls.nth(index);
          if (!(await candidate.isVisible())) continue;
          const name = normalizeFlowVisibleName((await candidate.innerText()) ?? '');
          if (name.length > 0 && name.length <= 64) names.add(name);
        }
        observation.settingsControlNames = [...names];
      }
      observation.creditQuoteLinePresent = (await this.currentCreditLines(page)).length > 0;
      await this.closeSmokeSettings(page).catch(() => undefined);

      // The reference picker, opened and closed. `providerAssetInventory` is the production
      // discovery path and it closes the picker itself.
      const inventory = (await this.providerAssetInventory(page)) ?? [];
      observation.referencePickerOpened = inventory.length > 0;
      observation.providerAssetCount = inventory.length;
      observation.providerImageAssetCount = inventory.filter(
        (asset) => asset.mediaKind === 'image',
      ).length;
      observation.providerAssetIds = inventory.map((asset) => asset.providerAssetId);

      // The normal download affordance on one existing result, without acquiring anything. The
      // forbidden-action predicate is the same one the production path uses, and what it excludes is
      // recorded so the allowlist can be checked against the live menu rather than against memory.
      const inventoryBefore = await this.readResultInventory(page);
      observation.resultTileCount = inventoryBefore.items.length;

      // Provoke the transient state and read again. A hover is what makes a completed tile render
      // its inline `video[src]`, and that is precisely the moment identity used to change.
      const firstTile = page.locator('flow-grid-tile-container').first();
      await firstTile.scrollIntoViewIfNeeded().catch(() => undefined);
      await firstTile.hover().catch(() => undefined);
      await page.waitForTimeout(1_500);
      const inventoryAfter = await this.readResultInventory(page);
      const beforeIds = new Set(inventoryBefore.items.map((item) => item.providerResultId));
      const afterIds = new Set(inventoryAfter.items.map((item) => item.providerResultId));
      observation.resultIdentityStability = {
        first: beforeIds.size,
        second: afterIds.size,
        added: [...afterIds].filter((id) => !beforeIds.has(id)).length,
        removed: [...beforeIds].filter((id) => !afterIds.has(id)).length,
      };
      const firstCompleted =
        inventoryBefore.items.find((item) => item.videoReady) ?? inventoryBefore.items[0];
      if (firstCompleted) {
        // The production acquisition first, against media that already exists. Acquiring an original
        // is normal delivery and costs nothing; exercising it here is what stops the paid path
        // meeting this step for the first time with the money already gone.
        //
        // It runs *before* the read-only menu inspection deliberately. These menus are
        // overlay-backed, and an inspection that has opened one leaves the next scoped resolution
        // fighting a stale overlay — the exact hazard the observation record names.
        const acquired = await this.acquireProviderOriginal(page, firstCompleted.providerResultId);
        if (acquired.kind === 'acquired') {
          observation.downloadLookupReason = null;
          observation.downloadAffordancePresent = true;
          observation.acquiredExistingOriginal = {
            providerResultId: firstCompleted.providerResultId,
            sizeBytes: acquired.bytes.byteLength,
            mimeType: acquired.mimeType,
            sha256: createHash('sha256').update(acquired.bytes).digest('hex'),
            deliveryVariantLabel: acquired.deliveryVariantLabel,
          };
        } else {
          observation.downloadLookupReason = acquired.kind;
          // Only when acquisition failed is the menu inspected, and only to say why.
          const menu = await this.observeDownloadAffordanceReadOnly(
            page,
            firstCompleted.providerResultId,
          );
          observation.downloadAffordancePresent = menu.downloadPresent;
          observation.downloadVariantNames = menu.variantNames;
          observation.forbiddenNeighbourNames = menu.forbiddenNames;
        }
      }
      return observation;
    } finally {
      await page.close().catch(() => undefined);
      await this.detach(connectionLease);
    }
  }

  /**
   * Opens one result tile's own menu, records what it offers, and closes it again.
   *
   * Scoped to the exact identity rather than to a page-global first Download, for the reason the
   * observation record gives: these menus are overlay-backed, and a stale open overlay intercepts
   * another tile. Nothing here clicks a variant, so nothing is acquired and nothing is upscaled.
   */
  private async observeDownloadAffordanceReadOnly(
    page: Page,
    providerResultId: string,
  ): Promise<{ downloadPresent: boolean; variantNames: string[]; forbiddenNames: string[] }> {
    const empty = { downloadPresent: false, variantNames: [], forbiddenNames: [] };
    const located = await this.locateProviderResultTile(page, providerResultId);
    if (located.kind !== 'found') return empty;
    const tile = located.tile;
    await tile.scrollIntoViewIfNeeded().catch(() => undefined);
    await tile
      .locator('flow-video-tile')
      .first()
      .hover()
      .catch(() => undefined);
    const triggers = tile.locator('button');
    const triggerMatches: Locator[] = [];
    for (let index = 0; index < Math.min(await triggers.count(), 16); index += 1) {
      const candidate = triggers.nth(index);
      if (!(await candidate.isVisible())) continue;
      const name = normalizeFlowVisibleName(
        `${(await candidate.getAttribute('aria-label')) ?? ''} ${(await candidate.innerText()) ?? ''}`,
      );
      if (/more(?:_vert| options)?/iu.test(name)) triggerMatches.push(candidate);
    }
    if (triggerMatches.length !== 1) return empty;
    await triggerMatches[0]?.click();
    try {
      const items = page.locator('[role="menuitem"], [role="option"]');
      const downloads: Locator[] = [];
      const forbidden: string[] = [];
      for (let index = 0; index < Math.min(await items.count(), 32); index += 1) {
        const candidate = items.nth(index);
        if (!(await candidate.isVisible())) continue;
        const name = normalizeFlowVisibleName((await candidate.innerText()) ?? '');
        if (isForbiddenGoogleFlowMediaAction(name)) {
          forbidden.push(name);
          continue;
        }
        if (name === 'Download' || name === 'download Download') downloads.push(candidate);
      }
      if (downloads.length !== 1) return { ...empty, forbiddenNames: forbidden };
      // Opening the Download entry reveals the delivery variants. It is a submenu, not an action;
      // the production path proves that by having to fall through to the variant list at all.
      await downloads[0]?.click();
      const variants = page.locator('[role="menuitem"], [role="option"]');
      const variantNames: string[] = [];
      for (let index = 0; index < Math.min(await variants.count(), 32); index += 1) {
        const candidate = variants.nth(index);
        if (!(await candidate.isVisible())) continue;
        const name = normalizeFlowVisibleName((await candidate.innerText()) ?? '');
        if (name.length > 0) variantNames.push(name);
      }
      return {
        downloadPresent: true,
        variantNames,
        forbiddenNames: [
          ...forbidden,
          ...variantNames.filter((name) => isForbiddenGoogleFlowMediaAction(name)),
        ],
      };
    } finally {
      // Close the exact scoped menu before anything else touches the page.
      await page.keyboard.press('Escape').catch(() => undefined);
      await page.keyboard.press('Escape').catch(() => undefined);
    }
  }

  /**
   * A read-only answer to one question about media that already exists: under the corrected
   * poster-based tile identity and the corrected original-download allowlist, does a named provider
   * result resolve to exactly one tile, and would its original be acquirable?
   *
   * ## Why this exists and what it deliberately is not
   *
   * Two paid generations were spent before those corrections and left their jobs in `manual_review`
   * with zero assets. Whether Echoo may go and fetch that media is a decision for a person, and this
   * method exists so that decision can be made from evidence rather than from a guess.
   *
   * So it observes and stops. It takes provider result identities and returns facts about them. It
   * holds no store, transitions no job, spends no reservation, resolves no submit control, and has
   * no callback through which a caller could request any of those — the same argument that makes
   * {@link observeProjectReadinessReadOnly} safe, and asserted by a named mutation check.
   *
   * The one interaction it performs is opening a tile's own scoped menu and closing it again, which
   * is the same non-consequential read the readiness pass makes. It never clicks a delivery variant,
   * so nothing is downloaded and nothing is upscaled.
   */
  public async observeProviderResultAttributionReadOnly(
    providerResultIds: readonly string[],
  ): Promise<GoogleFlowAttributionObservation> {
    this.attachments += 1;
    let browser: Browser;
    let connectionLease: CdpLease;
    try {
      connectionLease = await this.acquireConnection(chromeDebugEndpoint(this.debugPort));
      browser = connectionLease.browser;
    } catch (error) {
      throw chromeAttachErrorForAcquire(error);
    }
    const context: BrowserContext | undefined = browser.contexts()[0];
    if (!context) {
      await this.detach(connectionLease);
      throw new ChromeAttachError(
        LIVE_ATTACH_NO_CONTEXT,
        `Chrome is running but has no window to open a tab in. ${LIVE_ATTACH_INSTRUCTION}`,
      );
    }
    const page = await context.newPage().catch(async (error: unknown) => {
      await this.detach(connectionLease);
      throw error;
    });
    const observed: GoogleFlowAttributionObservation = {
      projectContext: null,
      gridTileCount: 0,
      gridIdentityCount: 0,
      results: [],
    };
    try {
      await this.navigateOwnedTab(page, 'fresh');
      observed.projectContext = await this.settleProjectContext(page);
      if (!observed.projectContext.ok) return observed;
      if (!(await this.waitForSmokePrompt(page))) return observed;
      const inventory = await this.readResultInventory(page);
      observed.gridTileCount = await page.locator('flow-grid-tile-container').count();
      observed.gridIdentityCount = inventory.items.length;
      for (const providerResultId of providerResultIds) {
        const present = inventory.items.filter(
          (item) => item.providerResultId === providerResultId,
        );
        if (present.length !== 1) {
          observed.results.push({
            providerResultId,
            matchingTiles: present.length,
            videoReady: false,
            originalDownloadResolves: false,
            deliveryVariantNames: [],
          });
          continue;
        }
        const menu = await this.observeDownloadAffordanceReadOnly(page, providerResultId);
        const originals = menu.variantNames.filter((name) =>
          isAllowedGoogleFlowOriginalDownload(name),
        );
        observed.results.push({
          providerResultId,
          matchingTiles: 1,
          videoReady: present[0]?.videoReady === true,
          originalDownloadResolves: menu.downloadPresent && originals.length === 1,
          deliveryVariantNames: menu.variantNames,
        });
      }
      return observed;
    } finally {
      await page.close().catch(() => undefined);
      await this.detach(connectionLease);
    }
  }

  /**
   * The entire pre-submit sequence, driven for free, ending one step short of spending anything.
   *
   * ## Why this exists
   *
   * A batch-of-two run was lost to `expected=2 : new=3 : ambiguous=1`, and every fact behind that
   * failure was observable without clicking Create: upload a reference, watch the result grid, and
   * the late third identity is right there. It cost twelve credits to learn something a zero-cost
   * observation would have shown. ENGINEERING_STANDARDS §13 requires discovery to be done by driving
   * the live surface; it does not require discovery to be paid for.
   *
   * So this method does what a paid run does — project guard, settings applied and read back,
   * reference uploaded from Echoo's own bytes and verified attached, quote read — and then, instead
   * of submitting, watches the result grid long enough to answer the question the paid run needs
   * answered first: **has the grid stopped changing, and does a baseline agree with itself?**
   *
   * ## Why it cannot spend
   *
   * There is no submit resolution, no submit click, and no callback through which a caller could
   * request one. It takes a file, settings, and a diagnostic prompt, and returns measurements. The
   * absence is enforced by a named source scan, not by this comment.
   *
   * It leaves the composer as it found it: the prompt is cleared and the ingredient chip removed.
   * The uploaded copy stays in the operator's library, because Echoo never deletes provider media.
   */
  public async rehearseReferencedGenerationReadOnly(input: {
    file: { name: string; mimeType: string; buffer: Uint8Array };
    settings: GenerationSettings;
    prompt: string;
    observationWindowMilliseconds?: number;
    /**
     * Attach a reference that is **already** in the library instead of uploading a new copy.
     *
     * Rehearsing the click mechanics does not require a fresh upload, and uploading one every time
     * fills the operator's library with identical copies. So the two questions are separated: this
     * mode exercises selection and attachment against an asset that already exists, and a fresh
     * upload is used only when the thing under test is specifically the freshly-uploaded case.
     *
     * The asset is chosen by sorting the stable frame's identities and taking the lowest — a
     * deterministic choice for a diagnostic, never "the first visible one", and never a rule the
     * production path uses.
     */
    reuseExistingOption?: boolean;
  }): Promise<GoogleFlowRehearsalObservation> {
    this.attachments += 1;
    let browser: Browser;
    let connectionLease: CdpLease;
    try {
      connectionLease = await this.acquireConnection(chromeDebugEndpoint(this.debugPort));
      browser = connectionLease.browser;
    } catch (error) {
      throw chromeAttachErrorForAcquire(error);
    }
    const context: BrowserContext | undefined = browser.contexts()[0];
    if (!context) {
      await this.detach(connectionLease);
      throw new ChromeAttachError(
        LIVE_ATTACH_NO_CONTEXT,
        `Chrome is running but has no window to open a tab in. ${LIVE_ATTACH_INSTRUCTION}`,
      );
    }
    const page = await context.newPage().catch(async (error: unknown) => {
      await this.detach(connectionLease);
      throw error;
    });
    const observed: GoogleFlowRehearsalObservation = {
      projectContext: null,
      settingsApplied: false,
      settingsSignature: null,
      referenceAttached: false,
      referenceAttachStage: null,
      referenceAttachCount: null,
      quotedCredits: null,
      samples: [],
      firstArrivalMilliseconds: null,
      settledMilliseconds: null,
      baselineAgrees: false,
    };
    try {
      await this.navigateOwnedTab(page, 'fresh');
      observed.projectContext = await this.settleProjectContext(page);
      if (!observed.projectContext.ok) return observed;
      const hydrated = await this.confirmHydratedProjectContext(page);
      observed.projectContext = hydrated;
      if (!hydrated.ok) return observed;
      if (!(await this.waitForSmokePrompt(page))) return observed;

      const configuration = productionSmokeConfiguration(
        `m05_rehearsal_${createHash('sha256')
          .update(JSON.stringify(input.settings))
          .digest('hex')
          .slice(0, 12)}`,
        input.prompt,
        input.settings,
      );
      this.activeSmokeConfigurationId = configuration.id;
      await this.clearSmokePrompt(page, configuration.id);
      const configured = await this.configureSmokeSurface(page, configuration);
      observed.settingsApplied =
        configured.configured &&
        (await this.verifyProductionSettings(page, input.settings)).matched;
      observed.settingsSignature = await this.smokeSettingsSignature(page).catch(() => null);
      if (!observed.settingsApplied) return observed;

      // The paid path enumerates the whole provider library here, and that scan is what leaves the
      // virtualized picker scrolled. A rehearsal that skipped it would rehearse a different surface
      // state than the one a paid run meets — which is exactly how a defect survived three clean
      // rehearsals and appeared on the first paid attempt.
      await this.providerAssetInventory(page);

      let reusedProviderAssetId: string | undefined;
      if (input.reuseExistingOption === true) {
        const reopened = await this.reopenIngredientPickerAtTop(page);
        if ('stage' in reopened) {
          observed.referenceAttachStage = reopened.stage;
          return observed;
        }
        const frame = await this.stableIngredientPickerIdentities(page);
        reusedProviderAssetId = frame ? [...frame].sort()[0] : undefined;
        await this.closeIngredientPicker(page).catch(() => undefined);
        if (!reusedProviderAssetId) {
          observed.referenceAttachStage = 'picker_unstable';
          return observed;
        }
      }

      const attached = await this.attachGenerationReferences(page, [
        reusedProviderAssetId === undefined
          ? {
              intent: {
                kind: 'local_managed_asset',
                referenceId: 'rehearsal',
                referenceRevision: 1,
                sha256: createHash('sha256').update(input.file.buffer).digest('hex'),
                mediaType: input.file.mimeType.startsWith('video/') ? 'video' : 'image',
                role: 'reference',
              },
              file: input.file,
            }
          : {
              intent: {
                kind: 'provider_asset',
                providerAssetId: reusedProviderAssetId,
                mediaType: 'image',
                role: 'reference',
              },
            },
      ]);
      if ('stage' in attached) {
        observed.referenceAttachStage = attached.stage;
        observed.referenceAttachCount = attached.observedCount ?? null;
        return observed;
      }
      observed.referenceAttached = true;

      await this.typeSmokePrompt(page, input.prompt);
      await this.openSmokeSettings(page);
      const quote = parseGoogleFlowCreditQuote(await this.currentCreditLines(page));
      observed.quotedCredits = quote.accepted ? quote.credits : null;
      await this.closeSmokeSettings(page).catch(() => undefined);

      // The measurement this whole method exists for. The grid is sampled across a window wide
      // enough to cover the observed ~14-second arrival and to show that it has *stopped* arriving,
      // rather than merely paused.
      const window =
        input.observationWindowMilliseconds ?? GOOGLE_FLOW_REHEARSAL_WINDOW_MILLISECONDS;
      const startedAt = Date.now();
      let previous: GoogleFlowResultInventory | undefined;
      let agreeingSince: number | null = null;
      while (Date.now() - startedAt < window) {
        const current = await this.readResultInventory(page);
        const elapsed = Date.now() - startedAt;
        const earlier = previous;
        const agrees = earlier ? resultInventoryIdentitiesAgree(earlier, current) : false;
        const added = earlier
          ? current.items.filter(
              (item) =>
                !earlier.items.some((seen) => seen.providerResultId === item.providerResultId),
            ).length
          : 0;
        observed.samples.push({
          elapsedMilliseconds: elapsed,
          identities: current.items.length,
          added,
          agrees,
        });
        if (added > 0) observed.firstArrivalMilliseconds ??= elapsed;
        agreeingSince = agrees ? (agreeingSince ?? elapsed) : null;
        previous = current;
        await page.waitForTimeout(GOOGLE_FLOW_REHEARSAL_SAMPLE_MILLISECONDS);
      }
      observed.settledMilliseconds = agreeingSince;
      // Legacy observation field: Phase 2 no longer claims that repeated agreement establishes the
      // baseline. It now says whether one production read is complete, valid and has no unsettled
      // relevant item — the clean-pass condition the pre-Create reconciler applies.
      const finalInventory = await this.readResultInventory(page);
      observed.baselineAgrees =
        googleFlowInventoryReadIsValid(finalInventory) &&
        finalInventory.readComplete &&
        finalInventory.generatingCount === 0 &&
        (finalInventory.readDiagnostics?.unsettledRelevantCount ?? 0) === 0;
      return observed;
    } finally {
      // Leave the composer as it was found.
      await this.clearComposerAttachments(page).catch(() => undefined);
      const prompt = await this.exactPrompt(page).catch(() => undefined);
      if (prompt) await clearSlatePrompt(page, prompt).catch(() => undefined);
      await page.close().catch(() => undefined);
      await this.detach(connectionLease);
    }
  }

  /**
   * KI-194's zero-submit measurement path.
   *
   * It applies the production settings and attachment sequence, but has no submit resolver, no
   * consequential callback and no call to a submit control. The only additional reads are safe
   * identity/count/timing observations. Raw provider URLs remain transient inside the existing
   * picker reader and cannot enter the returned shape.
   */
  public async observeReferenceSettlementReadOnly(input: {
    files: ReadonlyArray<{ name: string; mimeType: string; buffer: Uint8Array }>;
    settings: GenerationSettings;
    observationWindowMilliseconds?: number;
    sampleMilliseconds?: number;
  }): Promise<GoogleFlowReferenceSettlementObservation> {
    this.attachments += 1;
    let browser: Browser;
    let connectionLease: CdpLease;
    try {
      connectionLease = await this.acquireConnection(chromeDebugEndpoint(this.debugPort));
      browser = connectionLease.browser;
    } catch (error) {
      throw chromeAttachErrorForAcquire(error);
    }
    const context: BrowserContext | undefined = browser.contexts()[0];
    if (!context) {
      await this.detach(connectionLease);
      throw new ChromeAttachError(
        LIVE_ATTACH_NO_CONTEXT,
        `Chrome is running but has no window to open a tab in. ${LIVE_ATTACH_INSTRUCTION}`,
      );
    }
    const page = await context.newPage().catch(async (error: unknown) => {
      await this.detach(connectionLease);
      throw error;
    });
    const startedAt = new Date();
    const startedMilliseconds = Date.now();
    const elapsed = (): number => Date.now() - startedMilliseconds;
    const references: GoogleFlowReferenceSettlementTiming[] = input.files.map((_, index) => ({
      ordinal: index + 1,
      bytesSuppliedMilliseconds: null,
      pickerIdentityResolvedMilliseconds: null,
      chipConfirmedMilliseconds: null,
      gridIdentityAppearedMilliseconds: null,
      gridIdentitySettledMilliseconds: null,
      genericGridDeltaMilliseconds: null,
      picker: null,
      gridDataMediaId: null,
      gridProviderIdentity: null,
      gridDomIndex: null,
      gridTileCountAtAppearance: null,
    }));
    const observed: GoogleFlowReferenceSettlementObservation = {
      startedAt: startedAt.toISOString(),
      finishedAt: startedAt.toISOString(),
      projectContext: null,
      settingsApplied: false,
      providerAssetCountBefore: null,
      providerAssetCountAfter: null,
      gridTileCountBefore: null,
      gridTileCountAfter: null,
      inventoryCap: 256,
      referenceAttachStage: null,
      referenceAttachCount: null,
      sampleCount: 0,
      references,
    };
    let monitoring = false;
    let attachmentFinished = false;
    let monitorPromise: Promise<void> | undefined;
    try {
      await this.navigateOwnedTab(page, 'fresh');
      observed.projectContext = await this.settleProjectContext(page);
      if (!observed.projectContext.ok) return observed;
      const hydrated = await this.confirmHydratedProjectContext(page);
      observed.projectContext = hydrated;
      if (!hydrated.ok) return observed;
      if (!(await this.waitForSmokePrompt(page))) return observed;

      const configuration = productionSmokeConfiguration(
        `ki194_observation_${createHash('sha256')
          .update(JSON.stringify(input.settings))
          .digest('hex')
          .slice(0, 12)}`,
        'KI-194 read-only observation',
        input.settings,
      );
      this.activeSmokeConfigurationId = configuration.id;
      await this.clearSmokePrompt(page, configuration.id);
      const configured = await this.configureSmokeSurface(page, configuration);
      observed.settingsApplied =
        configured.configured &&
        (await this.verifyProductionSettings(page, input.settings)).matched;
      if (!observed.settingsApplied) return observed;

      const providerAssetsBefore = await this.providerAssetInventory(page);
      observed.providerAssetCountBefore = providerAssetsBefore?.length ?? 0;
      const baselineInventory = await this.readResultInventory(page);
      const baselineIdentities = new Set(
        baselineInventory.items.map((item) => item.providerResultId),
      );
      const initialGrid = await this.readGridMediaIdObservation(page);
      observed.gridTileCountBefore = initialGrid.tileCount;
      const firstSeen = new Map<
        string,
        {
          appeared: number;
          settled: number | null;
          index: number;
          tileCount: number;
          providerIdentity: string;
        }
      >();
      for (const item of initialGrid.items) {
        firstSeen.set(item.mediaId, {
          appeared: elapsed(),
          settled: item.settled ? elapsed() : null,
          index: item.index,
          tileCount: initialGrid.tileCount,
          providerIdentity: item.providerIdentity,
        });
      }
      const firstSeenCanonical = new Map<string, { appeared: number; settled: number | null }>();
      const applyGridObservation = (reference: GoogleFlowReferenceSettlementTiming): void => {
        const mediaId = reference.picker?.pathMediaId ?? reference.picker?.pickerDataMediaId;
        const grid = mediaId ? firstSeen.get(mediaId) : undefined;
        if (grid) {
          reference.gridIdentityAppearedMilliseconds ??= grid.appeared;
          reference.gridIdentitySettledMilliseconds ??= grid.settled;
          reference.gridDataMediaId ??= mediaId ?? null;
          reference.gridProviderIdentity ??= grid.providerIdentity;
          reference.gridDomIndex ??= grid.index;
          reference.gridTileCountAtAppearance ??= grid.tileCount;
          return;
        }
        const canonicalIdentity = reference.picker?.canonicalProviderIdentity;
        const canonicalGrid = canonicalIdentity
          ? firstSeenCanonical.get(canonicalIdentity)
          : undefined;
        if (!canonicalGrid) return;
        reference.gridIdentityAppearedMilliseconds ??= canonicalGrid.appeared;
        reference.gridIdentitySettledMilliseconds ??= canonicalGrid.settled;
        reference.gridProviderIdentity ??= canonicalIdentity ?? null;
      };
      const observationWindow =
        input.observationWindowMilliseconds ?? GOOGLE_FLOW_UPLOAD_VISIBLE_TIMEOUT_MILLISECONDS;
      const sampleMilliseconds =
        input.sampleMilliseconds ?? GOOGLE_FLOW_REHEARSAL_SAMPLE_MILLISECONDS;
      monitoring = true;
      monitorPromise = (async () => {
        while (monitoring) {
          const now = elapsed();
          const inventory = await this.readResultInventory(page);
          const grid = await this.readGridMediaIdObservation(page);
          observed.sampleCount += 1;
          for (const item of grid.items) {
            const prior = firstSeen.get(item.mediaId);
            if (!prior) {
              firstSeen.set(item.mediaId, {
                appeared: now,
                settled: item.settled ? now : null,
                index: item.index,
                tileCount: grid.tileCount,
                providerIdentity: item.providerIdentity,
              });
            } else if (prior.settled === null && item.settled) {
              prior.settled = now;
            }
          }
          for (const item of inventory.items) {
            if (baselineIdentities.has(item.providerResultId)) continue;
            const prior = firstSeenCanonical.get(item.providerResultId);
            if (!prior) {
              firstSeenCanonical.set(item.providerResultId, {
                appeared: now,
                settled: item.settled ? now : null,
              });
            } else if (prior.settled === null && item.settled) {
              prior.settled = now;
            }
          }
          for (const reference of references) applyGridObservation(reference);
          const firstReference = references[0];
          if (
            firstReference?.bytesSuppliedMilliseconds !== null &&
            firstReference?.genericGridDeltaMilliseconds === null &&
            inventory.items.some((item) => !baselineIdentities.has(item.providerResultId))
          ) {
            firstReference.genericGridDeltaMilliseconds = now;
          }
          const supplied = references.filter(
            (reference) => reference.bytesSuppliedMilliseconds !== null,
          );
          const latestDeadline = supplied.reduce(
            (latest, reference) =>
              Math.max(latest, (reference.bytesSuppliedMilliseconds ?? 0) + observationWindow),
            observationWindow,
          );
          const allSettled =
            supplied.length === references.length &&
            supplied.every(
              (reference) =>
                reference.chipConfirmedMilliseconds !== null &&
                reference.gridIdentitySettledMilliseconds !== null,
            );
          if (attachmentFinished && (allSettled || now >= latestDeadline)) break;
          await page.waitForTimeout(sampleMilliseconds);
        }
      })();

      const attached = await this.attachGenerationReferences(
        page,
        input.files.map((file, index) => ({
          intent: {
            kind: 'local_managed_asset' as const,
            referenceId: `ki194_observation_${String(index + 1)}`,
            referenceRevision: 1,
            sha256: createHash('sha256').update(file.buffer).digest('hex'),
            mediaType: file.mimeType.startsWith('video/') ? ('video' as const) : ('image' as const),
            role: 'reference' as const,
          },
          file,
        })),
        undefined,
        {
          onBytesSupplied: (ordinal) => {
            const reference = references[ordinal - 1];
            if (reference) reference.bytesSuppliedMilliseconds = elapsed();
          },
          onPickerIdentityResolved: (ordinal, identity) => {
            const reference = references[ordinal - 1];
            if (!reference) return;
            reference.pickerIdentityResolvedMilliseconds = elapsed();
            reference.picker = identity;
            applyGridObservation(reference);
          },
          onChipConfirmed: (ordinal) => {
            const reference = references[ordinal - 1];
            if (reference) reference.chipConfirmedMilliseconds = elapsed();
          },
        },
      );
      attachmentFinished = true;
      if ('stage' in attached) {
        observed.referenceAttachStage = attached.stage;
        observed.referenceAttachCount = attached.observedCount ?? null;
      } else if ('applied' in attached) {
        observed.referenceAttachCount = attached.applied.length;
      }
      await monitorPromise;
      monitoring = false;
      const providerAssetsAfter = await this.providerAssetInventory(page);
      observed.providerAssetCountAfter = providerAssetsAfter?.length ?? 0;
      observed.gridTileCountAfter = (await this.readGridMediaIdObservation(page)).tileCount;
      return observed;
    } finally {
      attachmentFinished = true;
      monitoring = false;
      await monitorPromise?.catch(() => undefined);
      observed.finishedAt = new Date().toISOString();
      await this.clearComposerAttachments(page).catch(() => undefined);
      const prompt = await this.exactPrompt(page).catch(() => undefined);
      if (prompt) await clearSlatePrompt(page, prompt).catch(() => undefined);
      await page.close().catch(() => undefined);
      await this.detach(connectionLease);
    }
  }

  /** Observe a fresh owned tab without uploading, changing settings, or resolving Create. */
  public async observeIdleGridReadOnly(input: {
    observationWindowMilliseconds: number;
    sampleMilliseconds?: number;
  }): Promise<GoogleFlowIdleGridObservation> {
    this.attachments += 1;
    let browser: Browser;
    let connectionLease: CdpLease;
    try {
      connectionLease = await this.acquireConnection(chromeDebugEndpoint(this.debugPort));
      browser = connectionLease.browser;
    } catch (error) {
      throw chromeAttachErrorForAcquire(error);
    }
    const context: BrowserContext | undefined = browser.contexts()[0];
    if (!context) {
      await this.detach(connectionLease);
      throw new ChromeAttachError(
        LIVE_ATTACH_NO_CONTEXT,
        `Chrome is running but has no window to open a tab in. ${LIVE_ATTACH_INSTRUCTION}`,
      );
    }
    const page = await context.newPage().catch(async (error: unknown) => {
      await this.detach(connectionLease);
      throw error;
    });
    const startedAt = new Date();
    const observed: GoogleFlowIdleGridObservation = {
      startedAt: startedAt.toISOString(),
      finishedAt: startedAt.toISOString(),
      projectContext: null,
      samples: [],
      lastChangeMilliseconds: null,
    };
    try {
      await this.navigateOwnedTab(page, 'fresh');
      observed.projectContext = await this.settleProjectContext(page);
      if (!observed.projectContext.ok) return observed;
      const hydrated = await this.confirmHydratedProjectContext(page);
      observed.projectContext = hydrated;
      if (!hydrated.ok) return observed;
      if (!(await this.waitForSmokePrompt(page))) return observed;
      const readyAt = Date.now();
      let previous: GoogleFlowResultInventory | undefined;
      while (Date.now() - readyAt <= input.observationWindowMilliseconds) {
        const inventory = await this.readResultInventory(page);
        const elapsedMilliseconds = Date.now() - readyAt;
        const agreesWithPrevious = previous
          ? resultInventoryIdentitiesAgree(previous, inventory)
          : false;
        observed.samples.push({
          elapsedMilliseconds,
          tileCount: (await this.readGridMediaIdObservation(page)).tileCount,
          identityCount: inventory.items.length,
          agreesWithPrevious,
        });
        if (previous && !agreesWithPrevious) {
          observed.lastChangeMilliseconds = elapsedMilliseconds;
        }
        previous = inventory;
        await page.waitForTimeout(
          input.sampleMilliseconds ?? GOOGLE_FLOW_REHEARSAL_SAMPLE_MILLISECONDS,
        );
      }
      return observed;
    } finally {
      observed.finishedAt = new Date().toISOString();
      await page.close().catch(() => undefined);
      await this.detach(connectionLease);
    }
  }

  /** Removes any ingredient chip from the composer using the provider's own clear control. */
  private async clearComposerAttachments(page: Page): Promise<void> {
    const box = page.locator('flow-base-prompt-box');
    for (let attempt = 0; attempt < 8; attempt += 1) {
      if ((await page.locator('flow-ingredient-chip').count()) === 0) return;
      const buttons = box.locator('button');
      let cleared = false;
      for (let index = 0; index < Math.min(await buttons.count(), 32); index += 1) {
        const candidate = buttons.nth(index);
        if (!(await candidate.isVisible().catch(() => false))) continue;
        const name = normalizeFlowVisibleName((await candidate.innerText().catch(() => '')) ?? '');
        if (isConsequentialFlowControlName(name)) continue;
        // MACHINE-OBSERVED: the chip's own remove control renders as `cancel` with
        // `aria-label="Ingredient"`, distinct from the composer's `close Clear prompt`.
        const ariaLabel = normalizeFlowVisibleName(
          (await candidate.getAttribute('aria-label').catch(() => '')) ?? '',
        );
        if (
          /^close/iu.test(name) ||
          /clear/iu.test(name) ||
          /^cancel/iu.test(name) ||
          ariaLabel === 'Ingredient'
        ) {
          await candidate.click().catch(() => undefined);
          cleared = true;
          break;
        }
      }
      if (!cleared) return;
      await page.waitForTimeout(400);
    }
  }

  /** Re-open delivery for a completed, attributed result; never resolves or clicks Create. */
  public async recoverResult(target: ResultRecoveryTarget): Promise<RecoveredProviderOutput[]> {
    const lease = await this.acquireConnection(chromeDebugEndpoint(this.debugPort));
    const context = lease.browser.contexts()[0];
    if (!context) {
      await this.detach(lease);
      throw new Error('RESULT_RECOVERY_NO_CONTEXT');
    }
    const page = await context.newPage();
    this.activeJobId = target.jobId;
    try {
      await this.navigateOwnedTab(page, 'fresh', target.project.providerProjectUrl);
      const cold = await this.waitForColdComposer(
        page,
        target.project.providerProjectUrl,
        target.project.providerProjectId,
        true,
      );
      if ('refusal' in cold) throw new Error('RESULT_RECOVERY_PROJECT_UNAVAILABLE');
      const candidates = target.candidates.map((candidate) => ({ ...candidate }));
      if (candidates.some((candidate) => !candidate.providerResultId)) {
        // Older download-only failures retained attribution but not its media identities. Recover
        // only a unique complete batch with the immutable prompt; ambiguity remains manual review.
        const batches = page.locator('flow-batch-info');
        const matches: Locator[] = [];
        for (let i = 0; i < (await batches.count()); i++) {
          const batch = batches.nth(i);
          if (
            normalizeFlowVisibleName(await batch.innerText()).includes(
              normalizeFlowVisibleName(target.intent.prompt),
            )
          )
            matches.push(batch.locator('xpath=..'));
        }
        const batch = matches.length === 1 ? matches[0] : undefined;
        if (!batch) throw new Error('RESULT_RECOVERY_RESULT_NOT_FOUND_OR_AMBIGUOUS');
        const tiles = batch.locator('flow-grid-tile-container');
        if ((await tiles.count()) !== candidates.length)
          throw new Error('RESULT_RECOVERY_RESULT_NOT_FOUND_OR_AMBIGUOUS');
        for (const [i, candidate] of candidates.entries()) {
          const observed = await observeProviderMedia(tiles.nth(i));
          const identity = providerResultIdentity({
            providerMediaId: observed.providerMediaId,
            canonicalMediaUrl: observed.rawMediaUrl
              ? canonicalizeProviderMediaUrl(observed.rawMediaUrl)
              : null,
          });
          if (!identity || observed.mediaKind !== target.intent.settings.mediaType)
            throw new Error('RESULT_RECOVERY_RESULT_NOT_FOUND');
          candidate.providerResultId = identity;
        }
      }
      const outputs: RecoveredProviderOutput[] = [];
      for (const candidate of candidates) {
        const providerResultId = candidate.providerResultId;
        if (!providerResultId) throw new Error('RESULT_RECOVERY_RESULT_NOT_FOUND');
        const acquired = await this.acquireProviderOriginal(
          page,
          providerResultId,
          target.intent.settings.mediaType,
        );
        if (acquired.kind !== 'acquired')
          throw new Error(`RESULT_RECOVERY_${acquired.kind}:${acquired.reason ?? 'unavailable'}`);
        if (
          target.intent.settings.mediaType === 'video' &&
          !acquiredMediaMatchesIntent(acquired.bytes, target.intent.settings)
        )
          throw new Error('RESULT_RECOVERY_MEDIA_MISMATCH');
        outputs.push({
          ordinal: candidate.ordinal,
          providerResultId,
          bytes: acquired.bytes,
          mimeType: acquired.mimeType,
          canonicalMediaUrl: acquired.canonicalMediaUrl,
        });
      }
      return outputs;
    } finally {
      await page.close().catch(() => undefined);
      await this.detach(lease);
      this.activeJobId = undefined;
    }
  }

  public async runGeneration(
    input: Parameters<LiveProviderSession['runGeneration']>[0],
  ): Promise<LiveGenerationOutcome> {
    const authorizedProjectId = input.providerProject?.id ?? this.authorizedProjectId;
    const composeUrl = input.providerProject?.url ?? this.composeUrl;
    this.attachments += 1;
    const endpoint = chromeDebugEndpoint(this.debugPort);
    let browser: Browser;
    let connectionLease: CdpLease;
    try {
      connectionLease = await this.acquireConnection(endpoint);
      browser = connectionLease.browser;
    } catch (error) {
      // No fallback. Not a launch, not a retry on another port, not a probe — the operator is told
      // what to do and the job stops having touched nothing.
      throw chromeAttachErrorForAcquire(error);
    }

    // The operator's existing browsing context — the one carrying the session they signed into. It
    // is obtained as a handle, not enumerated: this asks "which context do I open a tab in", never
    // "what tabs are open".
    const context: BrowserContext | undefined = browser.contexts()[0];
    if (!context) {
      await this.detach(connectionLease);
      throw new ChromeAttachError(
        LIVE_ATTACH_NO_CONTEXT,
        `Chrome is running but has no window to open a tab in. ${LIVE_ATTACH_INSTRUCTION}`,
      );
    }

    // The one tab this session will ever touch. Every later reference is to this object; nothing
    // looks a tab up, and nothing iterates.
    const page: Page = await context.newPage().catch(async (error: unknown) => {
      await this.detach(connectionLease);
      throw error;
    });
    this.activeJobId = input.jobId;
    try {
      await this.navigateOwnedTab(page, 'fresh', composeUrl);

      const cold = await this.waitForColdComposer(
        page,
        composeUrl,
        authorizedProjectId,
        Boolean(input.settings),
      );
      if ('refusal' in cold) return cold.refusal;
      const field = cold.field;
      // Asserted a third time, now that the composer exists, so a redirect that completed during
      // hydration is still refused before the consequential control is resolved.
      const settledProjectContext = await this.confirmHydratedProjectContext(
        page,
        authorizedProjectId,
      );
      if (!settledProjectContext.ok) {
        return {
          kind: 'project_context_mismatch',
          outcome: ADAPTER_DEFINITE_FAILURE,
          reason: settledProjectContext.reason,
          observedProjectId: settledProjectContext.observedProjectId,
        };
      }
      // The whole-library scan is the caller's decision, asked once and only here. Skipping it never
      // skips the callback: the caller's heartbeat, progress, checkpoint and cancellation check run
      // at this point either way. Reference attachment does its own bounded picker observation.
      const scanProviderLibrary = input.shouldScanProviderLibrary?.() === true;
      await input.onSurfaceReady(
        scanProviderLibrary ? await this.providerAssetInventory(page) : [],
      );

      // Resolved **before** anything is typed, and the ordering is the point rather than a detail
      // (D-077). If the ladder cannot identify which control on this page spends money, the page is
      // not one anybody verified, and filling a field on it is already an interaction with
      // something unknown. Resolving first is what lets a refusal leave the page exactly as found.
      const probe = this.probeFor(page);
      const evidence = await input.resolveSubmit(probe.dom);
      if (!evidence.resolved) {
        await this.recordSurfaceEvidence(page, 'unresolved', true);
        return { kind: 'unresolved', outcome: ADAPTER_DEFINITE_FAILURE, evidence };
      }
      if (!probe.locatorFor(evidence.elementKey)) {
        await this.recordSurfaceEvidence(page, 'surface_changed', true);
        return {
          kind: 'surface_changed',
          outcome: ADAPTER_DEFINITE_FAILURE,
          missingElementKey: GOOGLE_FLOW_SURFACE.submitKey,
          accepted: false,
        };
      }
      const refusePrecreateBaseline = async (
        reason: GoogleFlowPrecreateRefusalReason,
        reconciliation: { reads: number; absorbed: number } = { reads: 0, absorbed: 0 },
      ): Promise<LiveGenerationOutcome> => {
        await input.onPrecreateReconciliationRefused?.({
          reconciliationReads: reconciliation.reads,
          reconciliationAbsorbed: reconciliation.absorbed,
          reconciliationReason: reason,
        });
        await this.captureLabeledSmokeEvidence(page, `compose_baseline_refused_${reason}`).catch(
          () => undefined,
        );
        return {
          kind: 'surface_changed',
          outcome: ADAPTER_DEFINITE_FAILURE,
          missingElementKey: `${GOOGLE_FLOW_SURFACE.resultKey}:baseline_unstable:${reason}`,
          accepted: false,
        };
      };
      let appliedReferences: AppliedGenerationReference[] = [];
      let accountedReferenceItems: GoogleFlowResultInventoryItem[] = [];
      let preRunInventory: GoogleFlowResultInventory | undefined;
      let quotedCredits = 0;
      let referenceIdentities: readonly string[] | undefined;
      let settingsSignature: string | null = null;
      if (input.settings) {
        const configuration = productionSmokeConfiguration(
          `m05_${createHash('sha256').update(JSON.stringify(input.settings)).digest('hex').slice(0, 12)}`,
          input.prompt,
          input.settings,
        );
        this.activeSmokeConfigurationId = configuration.id;
        // The prompt step writes evidence like attachment does (M06-1h §6). It was the step that
        // failed on 2026-09-15 and the step that wrote nothing: attachment's last capture, then a
        // bare `flow.compose.prompt` a tenth of a second later. A refusal now leaves the surface as
        // it stood and carries the six numbers the verifier computes, instead of discarding them.
        const refusePrompt = async (
          reason: GoogleFlowPromptRefusalReason,
          evidence: GoogleFlowPromptVerificationFields,
        ): Promise<LiveGenerationOutcome> => {
          await this.captureLabeledSmokeEvidence(page, `compose_prompt_refused_${reason}`).catch(
            () => undefined,
          );
          return {
            kind: 'surface_changed',
            outcome: ADAPTER_DEFINITE_FAILURE,
            missingElementKey: `${GOOGLE_FLOW_SURFACE.promptKey}:${reason}`,
            accepted: false,
            promptVerification: promptVerificationFields(evidence),
          };
        };
        const cleared = await this.clearSmokePrompt(page, configuration.id);
        if (!cleared.verified) {
          return await refusePrompt('clear_not_verified', {
            expectedCharacterCount: 0,
            observedCharacterCount: cleared.observedCharacterCount,
            exactVisibleTextMatch: cleared.observedCharacterCount === 0,
            nonEmpty: cleared.observedCharacterCount > 0,
            placeholderSupported: cleared.placeholderSupported,
            placeholderPresent: cleared.placeholderPresentAfter,
          });
        }
        await this.captureLabeledSmokeEvidence(page, 'compose_prompt_cleared');
        // The monotonic known set starts before the first upload. This is one canonical production
        // read, not a quiet-time claim; an incomplete read refuses before any reference is supplied.
        preRunInventory = await this.readBaselineResultInventory(page);
        if (!googleFlowInventoryReadIsValid(preRunInventory)) {
          return await refusePrecreateBaseline('identity_not_canonicalisable');
        }
        const attached = await this.attachProductionReferences(
          page,
          input.settings,
          input.references ?? [],
          async (step) => input.onReferenceAttachProgress?.(step),
        );
        if ('refused' in attached) return attached.refused;
        if ('stage' in attached) {
          // The refusal names the step it stopped at. A reference that will not attach is a
          // pre-consequential refusal either way, but "which step" is the difference between a
          // person knowing what to fix and another blind iteration against a paid surface.
          return {
            kind: 'surface_changed',
            outcome: ADAPTER_DEFINITE_FAILURE,
            missingElementKey: `flow.compose.reference:${attached.stage}${
              attached.observedCount === undefined
                ? ''
                : `:observed=${String(attached.observedCount)}`
            }${attached.diagnostic === undefined ? '' : `:${attached.diagnostic}`}`,
            accepted: false,
          };
        }
        if ('settlementReason' in attached) {
          return await refusePrecreateBaseline(attached.settlementReason);
        }
        appliedReferences = attached.applied;
        accountedReferenceItems = attached.accountedReferenceItems;
        referenceIdentities = attached.referenceIdentities;
        const configured = await this.configureSmokeSurface(page, configuration);
        if (!configured.configured) {
          return {
            kind: 'surface_changed',
            outcome: ADAPTER_DEFINITE_FAILURE,
            missingElementKey: `flow.compose.settings:${configured.refusal.reason}`,
            accepted: false,
            settingsRefusal: configured.refusal,
          };
        }
        const attachedSettingsRefusal = await this.productionSettingsRefusal(
          page,
          input.settings,
          appliedReferences.length,
          attached.referenceIdentities,
        );
        if (attachedSettingsRefusal) return attachedSettingsRefusal;
        // Typed after attachment, in the order every successful live run in this project used —
        // including both 2026-09-15 successes, which typed into a composer already holding two
        // chips. Attachment was not what broke verification; a newline was (§6).
        await input.onGenerationStep?.({ step: 'typing_prompt', deadlineMilliseconds: 30_000 });
        const typed = await this.typeSmokePrompt(page, input.prompt);
        if (!typed.verified) return await refusePrompt('type_not_verified', typed);
        const confirmed = await this.verifySmokePrompt(page, input.prompt);
        if (!confirmed.verified) return await refusePrompt('type_not_stable', confirmed);
        await this.captureLabeledSmokeEvidence(page, 'compose_prompt_typed');
        const quotedSettingsRefusal = await this.productionSettingsRefusal(
          page,
          input.settings,
          appliedReferences.length,
          attached.referenceIdentities,
          (observed) => {
            settingsSignature = observed;
          },
        );
        if (quotedSettingsRefusal) return quotedSettingsRefusal;
        await input.onGenerationStep?.({ step: 'reading_quote', deadlineMilliseconds: 30_000 });
        await this.openSmokeSettings(page);
        const quote = parseGoogleFlowCreditQuote(await this.currentCreditLines(page));
        await this.closeSmokeSettings(page);
        if (!quote.accepted) {
          await this.captureLabeledSmokeEvidence(page, 'compose_quote_refused_unreadable');
          return {
            kind: 'rejected',
            outcome: ADAPTER_DEFINITE_FAILURE,
            errorCode: 'LIVE_CREDIT_QUOTE_UNREADABLE',
          };
        }
        quotedCredits = quote.credits;
        await this.captureLabeledSmokeEvidence(page, 'compose_quote_read');
        // Read once more, last, before anything durable is asked to approve the spend. Reading the
        // quote opens and closes the settings popover over the composer, and that is the only thing
        // between typing and submit that touches the surface. What Flow receives must be exactly
        // what the person approved, character for character, at the moment it is sent.
        const reverified = await this.verifySmokePrompt(page, input.prompt);
        if (!reverified.verified) return await refusePrompt('changed_before_submit', reverified);
      } else {
        preRunInventory = await this.readBaselineResultInventory(page);
        if (!googleFlowInventoryReadIsValid(preRunInventory)) {
          return await refusePrecreateBaseline('identity_not_canonicalisable');
        }
        await field.fill(input.prompt);
      }

      // All durable gates finish first. Provider readiness is deliberately checked after them:
      // approval, cancellation, or preflight work may have taken long enough for the UI to change.
      try {
        await input.beforeConsequentialAction(
          input.settings
            ? {
                appliedSettings: input.settings,
                appliedReferences,
                quotedCredits,
                referenceIdentities: referenceIdentities ?? [],
                settingsSignature,
              }
            : undefined,
        );
      } catch (error) {
        await this.captureLabeledSmokeEvidence(page, 'compose_quote_refused_gate');
        throw error;
      }
      // Durable approval/presence/budget work may have yielded while Flow changed. Re-read twice
      // after those gates, then require the same already-budgeted quote. All settings/quote DOM
      // work still precedes the final attribution baseline; no observation follows that baseline.
      if (input.settings) {
        const finalSettingsRefusal = await this.productionSettingsRefusal(
          page,
          input.settings,
          appliedReferences.length,
          referenceIdentities,
        );
        if (finalSettingsRefusal) return finalSettingsRefusal;
        await this.openSmokeSettings(page);
        const finalQuote = parseGoogleFlowCreditQuote(await this.currentCreditLines(page));
        await this.closeSmokeSettings(page);
        if (!finalQuote.accepted) {
          return {
            kind: 'rejected',
            outcome: ADAPTER_DEFINITE_FAILURE,
            errorCode: 'LIVE_CREDIT_QUOTE_UNREADABLE',
          };
        }
        if (finalQuote.credits !== quotedCredits) {
          return {
            kind: 'surface_changed',
            outcome: ADAPTER_DEFINITE_FAILURE,
            missingElementKey: 'flow.compose.settings:readback_quote_changed',
            accepted: false,
            settingsRefusal: {
              reason: 'readback_quote_changed',
              step: 'readback',
              expected: [String(quotedCredits)],
              observed: String(finalQuote.credits),
              differences: [],
            },
          };
        }
      }
      const finalProbe = this.probeFor(page);
      const finalEvidence = await input.resolveSubmit(finalProbe.dom);
      if (!finalEvidence.resolved) {
        await this.captureLabeledSmokeEvidence(page, 'compose_submit_refused_unresolved');
        return { kind: 'unresolved', outcome: ADAPTER_DEFINITE_FAILURE, evidence: finalEvidence };
      }
      const currentSubmit = finalProbe.locatorFor(finalEvidence.elementKey);
      if (!currentSubmit) {
        await this.captureLabeledSmokeEvidence(page, 'compose_submit_refused_missing');
        return {
          kind: 'surface_changed',
          outcome: ADAPTER_DEFINITE_FAILURE,
          missingElementKey: GOOGLE_FLOW_SURFACE.submitKey,
          accepted: false,
        };
      }
      const submitReady = await googleFlowSubmitReady(currentSubmit, finalEvidence.version);
      if (!submitReady) {
        await this.captureLabeledSmokeEvidence(page, 'compose_submit_refused_not_ready');
        return { kind: 'control_not_ready', outcome: ADAPTER_DEFINITE_FAILURE };
      }
      // Every movable read/capture is before the final reconciliation read. Cohort handles remain
      // page-session objects and are captured immediately before it; no second independent DOM
      // baseline is taken afterwards.
      await this.captureLabeledSmokeEvidence(page, 'compose_baseline_stable');
      const cohortBaseline = await this.captureCohortBaseline(page);
      await input.onGenerationStep?.({
        step: 'reconciling_precreate_grid',
        // Success is a condition, not a duration. Zero means the surface shows elapsed time without
        // inventing a deadline; the separately named read bound is enforced below.
        deadlineMilliseconds: 0,
      });
      const precreate = await reconcileGoogleFlowPrecreateInventory(
        {
          read: () => this.readResultInventory(page),
          wait: () => page.waitForTimeout(GOOGLE_FLOW_PRECREATE_RECONCILIATION_POLL_MILLISECONDS),
        },
        {
          initialInventory: preRunInventory,
          accountedReferenceItems,
          maximumReads: GOOGLE_FLOW_PRECREATE_RECONCILIATION_MAX_READS,
        },
      );
      if (precreate.kind === 'refused') {
        return await refusePrecreateBaseline(precreate.reason, {
          reads: precreate.reads,
          absorbed: precreate.absorbed,
        });
      }
      const resultInventoryBefore = precreate.baseline;
      const finalBaselineMilliseconds = this.nowMilliseconds();
      const finalBaselineAt = new Date(finalBaselineMilliseconds).toISOString();
      try {
        await input.onConsequentialActionStarting();
      } catch (error) {
        await this.captureLabeledSmokeEvidence(page, 'compose_submit_refused_gate');
        throw error;
      }
      const createAttemptMilliseconds = this.nowMilliseconds();
      const createAttemptAt = new Date(createAttemptMilliseconds).toISOString();
      let clickFailed = false;
      try {
        await currentSubmit.click();
      } catch {
        clickFailed = true;
      }
      await input.onCreateAttemptMeasured?.({
        finalBaselineAt,
        createAttemptAt,
        toctouGapMilliseconds: Math.max(0, createAttemptMilliseconds - finalBaselineMilliseconds),
        reconciliationReads: precreate.reads,
        reconciliationAbsorbed: precreate.absorbed,
      });
      if (clickFailed) {
        await this.captureLabeledSmokeEvidence(page, 'compose_submit_refused_click_failed');
        return {
          kind: 'surface_changed',
          outcome: ADAPTER_UNCERTAIN,
          missingElementKey: GOOGLE_FLOW_SURFACE.submitKey,
          accepted: false,
        };
      }

      await this.captureLabeledSmokeEvidence(page, 'compose_submitted');
      await input.onGenerationStep?.({
        step: 'waiting_provider',
        deadlineMilliseconds: GOOGLE_FLOW_VIDEO_RECONCILIATION_MAXIMUM_MILLISECONDS,
      });
      const expectedCandidateCount = input.settings?.batchCount ?? 1;
      let cohort: ElementHandle | undefined;
      let classifierEvidence: NonNullable<SurfaceEvidenceContext['candidateClassifications']> = [];
      const reconciliation = await reconcileGoogleFlowBatch(
        {
          bindCohort: async () => {
            if (cohort) return 'bound';
            const bound = await this.bindGenerationCohort(
              page,
              cohortBaseline,
              expectedCandidateCount,
            );
            if (bound.status === 'bound' && bound.cohort) {
              cohort = bound.cohort;
              await this.captureLabeledSmokeEvidence(page, 'compose_cohort_bound');
            }
            return bound.status;
          },
          readCohort: async () => {
            if (!cohort) return { kind: 'detached' };
            const read = await this.readCohortCandidates(cohort);
            if (read.kind === 'read')
              classifierEvidence = read.candidates.map((candidate) => ({
                ordinal: candidate.ordinal,
                matchedClassTokens: candidate.classTokens.filter((token) =>
                  new Set<string>(GOOGLE_FLOW_GENERATING_TILE_CLASS_TOKENS).has(token),
                ),
                mediaPresent: candidate.hasMedia,
                identityResolved: candidate.providerResultId !== null,
                failureCopy: candidate.failureCopy,
              }));
            return read;
          },
          wait: (milliseconds: number) => page.waitForTimeout(milliseconds),
          now: () => Date.now(),
          onObservation: input.onReconciliationObservation,
          ...(input.onProviderProgress ? { onProgress: input.onProviderProgress } : {}),
          onTransition: async (transition) => {
            await input.onProviderLifecycle({
              state: transition.state,
              elapsedMilliseconds: transition.elapsedMilliseconds,
            });
          },
        },
        {
          requestedCandidateCount: expectedCandidateCount,
          acknowledgementTimeoutMilliseconds:
            GOOGLE_FLOW_SUBMISSION_ACKNOWLEDGEMENT_TIMEOUT_MILLISECONDS,
          pollIntervalMilliseconds: GOOGLE_FLOW_RECONCILIATION_POLL_INTERVAL_MILLISECONDS,
          maximumDurationMilliseconds: GOOGLE_FLOW_VIDEO_RECONCILIATION_MAXIMUM_MILLISECONDS,
          stalledAtFullProgressMilliseconds: 120_000,
        },
      );

      if (reconciliation.cohort !== 'bound')
        await this.captureLabeledSmokeEvidence(page, 'compose_cohort_refused_unbound');
      await this.surfaceEvidence?.record(
        {
          ...this.evidenceContext('compose_candidates_settled', 'unresolved'),
          candidateClassifications: classifierEvidence,
        },
        this.evidenceProbeFor(page),
      );
      let completedCandidates = reconciliation.candidates.filter(
        (candidate) =>
          candidate.disposition === CANDIDATE_COMPLETED && candidate.providerResultId !== null,
      );

      // Corroboration, in the same page session and by a mechanism that shares nothing with the
      // cohort: the identities the cohort calls completed must be exactly the identities that are
      // new in the whole grid. Two independent readings of one surface agreeing is what a paid run
      // is entitled to; one reading agreeing with itself is what produced the wrong files.
      const inventoryAfter = await this.readResultInventory(page);
      const cohortIds = completedCandidates
        .map((candidate) => candidate.providerResultId as string)
        .sort();
      const attribution = attributeGoogleFlowInventory(
        resultInventoryBefore,
        inventoryAfter,
        'video',
        expectedCandidateCount,
        { bound: reconciliation.cohort === 'bound', completedResultIds: cohortIds },
      );
      const attributedIds =
        attribution.kind === 'attributed'
          ? attribution.results.map((result) => result.providerResultId).sort()
          : [];
      const corroborated =
        cohortIds.length === 0 ||
        (attribution.kind === 'attributed' &&
          cohortIds.length === attributedIds.length &&
          cohortIds.every((identity, index) => identity === attributedIds[index]));
      // A bound cohort that never saw a finished tile finish (headless, live 2026-11-13), with no
      // failure anywhere, is settled by the independent inventory read alone when that read
      // front-attributes exactly the requested number of ready outputs and contains every identity
      // the cohort did see. Anything short of that stays uncertain.
      const seenIds = reconciliation.candidates.flatMap((candidate) =>
        candidate.providerResultId === null ? [] : [candidate.providerResultId],
      );
      const inventorySettled =
        reconciliation.outcome === 'uncertain' &&
        reconciliation.cohort === 'bound' &&
        reconciliation.failedCount === 0 &&
        reconciliation.observedCandidateCount === expectedCandidateCount &&
        reconciliation.candidates.every((candidate) => candidate.failureCopy === null) &&
        attribution.kind === 'attributed' &&
        attribution.results.length === expectedCandidateCount &&
        attribution.results.every((result) => result.mediaReady) &&
        seenIds.every((identity) => attributedIds.includes(identity));
      if (inventorySettled) {
        completedCandidates = attributedIds.map((providerResultId, index) => ({
          ordinal: index + 1,
          disposition: CANDIDATE_COMPLETED,
          providerResultId,
          failureCopy: null,
          pageSessionOrdinal: 0 as const,
        }));
      }

      // The provider's own reason for each failed candidate, read after attribution and in the same
      // page session, because a reload erases failure cards (M06-1i §6). A separate read: nothing
      // above consults it, and a failure to read it only leaves the reason absent.
      const anyFailed = reconciliation.candidates.some(
        (candidate) => candidate.failureCopy !== null,
      );
      const reasonFragments: Record<number, string[]> =
        cohort && anyFailed ? await this.readProviderReasonFragments(cohort).catch(() => ({})) : {};
      const candidateEvidence = reconciliation.candidates.map((candidate) => ({
        ordinal: candidate.ordinal,
        disposition: candidate.disposition,
        providerResultId: candidate.providerResultId,
        failureCopy: candidate.failureCopy,
        providerReason:
          candidate.failureCopy === null
            ? null
            : providerReasonFromFragments(reasonFragments[candidate.ordinal] ?? [], input.prompt),
        pageSessionOrdinal: candidate.pageSessionOrdinal,
      }));
      const refusalKey = [
        GOOGLE_FLOW_SURFACE.resultKey,
        `outcome=${reconciliation.outcome}`,
        `cohort=${reconciliation.cohort}`,
        `expected=${String(expectedCandidateCount)}`,
        `usable=${String(reconciliation.usableCount)}`,
        `failed=${String(reconciliation.failedCount)}`,
        `slots=${String(reconciliation.observedCandidateCount)}`,
        `attribution=${attribution.kind}`,
        `corroborated=${corroborated ? '1' : '0'}`,
        `rereads=${String(reconciliation.rereadCount)}`,
        `percent=${reconciliation.progressPercent === null ? 'none' : String(reconciliation.progressPercent)}`,
        `ms=${String(reconciliation.elapsedMilliseconds)}`,
      ].join(':');

      if (
        (reconciliation.outcome === 'uncertain' && !inventorySettled) ||
        !corroborated ||
        attribution.kind === 'window_unprovable'
      ) {
        await this.captureLabeledSmokeEvidence(
          page,
          !corroborated
            ? 'compose_attribution_refused_disagreement'
            : 'compose_attribution_refused_uncertain',
        );
        await this.recordSurfaceEvidence(page, 'surface_changed', false);
        return {
          kind: 'batch',
          outcome: ADAPTER_UNCERTAIN,
          batchOutcome: 'uncertain',
          candidates: candidateEvidence,
          outputs: [],
          diagnosticKey: refusalKey,
          accepted: reconciliation.acknowledgementMilliseconds !== null,
        };
      }

      await input.onGenerationStep?.({ step: 'downloading', deadlineMilliseconds: 120_000 });
      const outputs = [];
      const productionSettings = input.settings;
      if (productionSettings) {
        for (const candidate of completedCandidates) {
          const providerResultId = candidate.providerResultId as string;
          const acquired = await this.acquireProviderOriginal(
            page,
            providerResultId,
            productionSettings.mediaType,
          );
          if (acquired.kind !== 'acquired') {
            await this.captureLabeledSmokeEvidence(page, 'compose_download_refused_unavailable');
            return {
              kind: 'batch',
              outcome: ADAPTER_UNCERTAIN,
              batchOutcome: 'uncertain',
              candidates: candidateEvidence,
              outputs: [],
              diagnosticKey: `${refusalKey}:${acquired.kind}${acquired.reason ? ':' + acquired.reason : ''}`,
              accepted: true,
            };
          }
          if (
            productionSettings.mediaType === 'video' &&
            !acquiredMediaMatchesIntent(acquired.bytes, productionSettings)
          ) {
            // The file is not a frame this generation could have produced. Refuse before it becomes
            // a managed asset: an asset written here is what a person later believes is their video.
            await this.captureLabeledSmokeEvidence(page, 'compose_download_refused_media_mismatch');
            const observed = mp4CodedDimensions(acquired.bytes);
            const expected = expectedGoogleFlowDimensions(productionSettings);
            return {
              kind: 'batch',
              outcome: ADAPTER_UNCERTAIN,
              batchOutcome: 'uncertain',
              candidates: candidateEvidence,
              outputs: [],
              diagnosticKey: [
                'flow.compose.result_frame',
                `expected=${expected ? `${String(expected.width)}x${String(expected.height)}` : 'unknown'}`,
                `observed=${observed ? `${String(observed.width)}x${String(observed.height)}` : 'unreadable'}`,
              ].join(':'),
              accepted: true,
            };
          }
          outputs.push({
            candidateOrdinal: candidate.ordinal,
            providerResultId,
            bytes: acquired.bytes,
            mimeType: acquired.mimeType,
            canonicalMediaUrl: acquired.canonicalMediaUrl,
            deliveryVariantLabel: acquired.deliveryVariantLabel,
          });
        }
      }
      await this.captureLabeledSmokeEvidence(page, 'compose_download_settled');
      return {
        kind: 'batch',
        outcome: ADAPTER_DEFINITE_SUCCESS,
        batchOutcome: inventorySettled ? 'completed' : reconciliation.outcome,
        candidates: inventorySettled
          ? completedCandidates.map((candidate) => ({ ...candidate, providerReason: null }))
          : candidateEvidence,
        outputs,
        diagnosticKey: inventorySettled ? `${refusalKey}:settled=inventory` : refusalKey,
        accepted: true,
      };
    } finally {
      // Our tab, and only our tab. Then let go of the browser — which stays exactly as the operator
      // left it, with every other tab where it was.
      await page.close().catch(() => undefined);
      await this.detach(connectionLease);
      this.activeJobId = undefined;
    }
  }

  /**
   * The separately opted-in M04M provider diagnostic.
   *
   * It deliberately does not implement `LiveProviderSession`: Image mode remains outside the
   * public first-live-slice contract. The caller supplies a smoke-only append-only journal, while
   * submit identity still comes from the promoted production locator plan.
   */
  public async runZeroCostSmoke(input: {
    stateRoot: string;
    resolveSubmit: (probe: DomProbe) => Promise<ResolutionEvidence>;
    configurations?: readonly GoogleFlowSmokeConfiguration[];
    /**
     * Acquire, magic-byte verify and hash the originals of every attributed result.
     *
     * Only originals, only through the production download path, and only for results this run
     * attributed. Acquiring an original that already exists is normal delivery and costs nothing;
     * no upscale variant is reachable from here (D-110).
     */
    acquireAttributedOutputs?: boolean;
    /**
     * Read-only observation hooks for a reconnaissance session, both optional and both absent in
     * production. They are handed the page and may look at it; they return nothing the smoke path
     * consumes, so neither can change a setting, a quote, a click, or an attribution.
     */
    diagnostics?: {
      onPageReady?: (page: Page) => void | Promise<void>;
      onGridObservation?: (page: Page, phase: string) => Promise<void>;
      /**
       * How long to keep observing the grid after the last configuration finishes.
       *
       * Reconciliation stops the moment it can no longer attribute, which is the correct production
       * behaviour and the wrong reconnaissance behaviour: the lifecycle a session needs to see
       * continues after the refusal. This keeps the read-only observer running past it.
       */
      postRunObservationMilliseconds?: number;
      postRunSampleMilliseconds?: number;
    };
  }): Promise<GoogleFlowZeroCostSmokeRun> {
    if (process.env[GOOGLE_FLOW_ZERO_COST_SMOKE_FLAG] !== '1') {
      throw new Error('ZERO_COST_SMOKE_EXPLICIT_OPT_IN_REQUIRED');
    }
    this.attachments += 1;
    const endpoint = chromeDebugEndpoint(this.debugPort);
    let browser: Browser;
    let connectionLease: CdpLease;
    try {
      connectionLease = await this.acquireConnection(endpoint);
      browser = connectionLease.browser;
    } catch (error) {
      throw chromeAttachErrorForAcquire(error);
    }
    const context: BrowserContext | undefined = browser.contexts()[0];
    if (!context) {
      await this.detach(connectionLease);
      throw new ChromeAttachError(
        LIVE_ATTACH_NO_CONTEXT,
        `Chrome is running but has no window to open a tab in. ${LIVE_ATTACH_INSTRUCTION}`,
      );
    }
    const page = await context.newPage().catch(async (error: unknown) => {
      await this.detach(connectionLease);
      throw error;
    });
    const journal = new ZeroCostSmokeJournal(input.stateRoot);
    const acquisitions: GoogleFlowSmokeAcquisition[] = [];
    try {
      await input.diagnostics?.onPageReady?.(page);
      await this.navigateOwnedTab(page, 'fresh');
      const cold = await this.waitForColdComposer(
        page,
        this.composeUrl,
        this.authorizedProjectId,
        true,
      );
      if ('refusal' in cold)
        throw new Error('ZERO_COST_SMOKE_COLD_START_REFUSED:' + cold.refusal.kind);
      const accountSettings = await this.inspectAccountSettingsReadOnly(page);
      let inventoryBaseline: GoogleFlowResultInventory = {
        pageSessionOrdinal: 0,
        items: [],
        rejectedCount: 0,
        generatingCount: 0,
        readComplete: false,
        inventoryCoverage: 'window_or_unknown',
      };
      let cohortBaseline: ElementHandle[] = [];
      let acceptanceStartedAt = 0;
      let preparedSubmit: Locator | undefined;
      const results = await runGoogleFlowZeroCostSmoke(
        {
          prepareRequest: async (configuration) => journal.prepare(configuration),
          resetProviderState: async () => {
            await page.keyboard.press('Escape');
          },
          clearPrompt: async (configuration) => this.clearSmokePrompt(page, configuration.id),
          configure: async (configuration) => {
            this.activeSmokeConfigurationId = configuration.id;
            return this.configureSmokeSurface(page, configuration);
          },
          attachExistingReference: async () => {
            // The paid path enumerates the whole provider library here, and that scan is what
            // leaves the virtualized picker scrolled. A rehearsal that skipped it would rehearse a
            // different surface state than the one a paid run meets.
            await this.providerAssetInventory(page);
            const reopened = await this.reopenIngredientPickerAtTop(page);
            if ('stage' in reopened) {
              return { attached: false, stage: reopened.stage, chipCount: 0 };
            }
            const frame = await this.stableIngredientPickerIdentities(page);
            await this.closeIngredientPicker(page).catch(() => undefined);
            // The lowest identity in the stable frame: deterministic for a rehearsal, and never
            // "the first visible one". Nothing in the production path chooses a reference this way.
            const providerAssetId = frame ? [...frame].sort()[0] : undefined;
            if (!providerAssetId) {
              return { attached: false, stage: 'picker_unstable', chipCount: 0 };
            }
            const attached = await this.attachGenerationReferences(page, [
              {
                intent: {
                  kind: 'provider_asset',
                  providerAssetId,
                  mediaType: 'image',
                  role: 'reference',
                },
              },
            ]);
            const chipCount = await page.locator('flow-ingredient-chip').count();
            if ('stage' in attached) {
              return { attached: false, stage: attached.stage, chipCount };
            }
            if ('settlementReason' in attached) {
              return { attached: false, stage: 'selection_not_observed', chipCount };
            }
            return { attached: true, stage: null, chipCount };
          },
          typePrompt: async (configuration) => this.typeSmokePrompt(page, configuration.prompt),
          verifyPrompt: async (configuration) => this.verifySmokePrompt(page, configuration.prompt),
          readSubmitReadiness: async () => {
            const currentProbe = this.probeFor(page);
            const evidence = await input.resolveSubmit(currentProbe.dom);
            if (!evidence.resolved) return { resolved: false };
            const submit = currentProbe.locatorFor(evidence.elementKey);
            if (!submit) return { resolved: false };
            const ariaDisabled = await submit.getAttribute('aria-disabled');
            return {
              resolved: true,
              ready: await googleFlowSubmitReady(submit, evidence.version),
              descendantArrowForwardIconCount: await this.countArrowForwardDescendants(submit),
              ...(ariaDisabled === null ? {} : { ariaDisabled }),
            };
          },
          openCurrentSettings: async () => {
            const configurationId = this.activeSmokeConfigurationId;
            if (!configurationId) throw new Error('smoke_configuration_not_active');
            const expected = this.smokeSettingsSignatures.get(configurationId);
            if (!expected || (await this.smokeSettingsSignature(page)) !== expected) {
              throw new Error('settings_changed_before_current_quote');
            }
            await this.openSmokeSettings(page);
            if ((await this.smokeSettingsSignature(page)) !== expected) {
              throw new Error('settings_changed_when_reopened');
            }
          },
          readCurrentCreditLines: async () => this.currentCreditLines(page),
          closeCurrentSettings: async () => this.closeSmokeSettings(page),
          beforeConsequentialAction: async () => {
            if (process.env[GOOGLE_FLOW_ZERO_COST_SMOKE_FLAG] !== '1') {
              throw new Error('ZERO_COST_SMOKE_EXPLICIT_OPT_IN_REQUIRED');
            }
            const currentProbe = this.probeFor(page);
            const evidence = await input.resolveSubmit(currentProbe.dom);
            if (!evidence.resolved) throw new Error('ZERO_COST_SMOKE_SUBMIT_MOVED');
            const submit = currentProbe.locatorFor(evidence.elementKey);
            if (!submit || !(await googleFlowSubmitReady(submit, evidence.version))) {
              throw new Error('ZERO_COST_SMOKE_SUBMIT_NOT_READY');
            }
            // Diagnostics and cohort capture are deliberately outside the critical window. The
            // exact monotonic inventory produced by the final reconciliation is handed to
            // acceptance; no second DOM baseline read follows it.
            await input.diagnostics?.onGridObservation?.(page, 'before_create');
            cohortBaseline = await this.captureCohortBaseline(page);
            const initialInventory = await this.readResultInventory(page);
            const precreate = await reconcileGoogleFlowPrecreateInventory(
              {
                read: () => this.readResultInventory(page),
                wait: () =>
                  page.waitForTimeout(GOOGLE_FLOW_PRECREATE_RECONCILIATION_POLL_MILLISECONDS),
              },
              {
                initialInventory,
                maximumReads: GOOGLE_FLOW_PRECREATE_RECONCILIATION_MAX_READS,
              },
            );
            if (precreate.kind === 'refused') {
              throw new Error(`ZERO_COST_SMOKE_BASELINE_${precreate.reason.toUpperCase()}`);
            }
            inventoryBaseline = precreate.baseline;
            preparedSubmit = submit;
          },
          onConsequentialActionStarting: async (configuration) => {
            journal.markExternalSideEffectStarted(configuration);
          },
          clickCreate: async () => {
            if (!preparedSubmit) throw new Error('ZERO_COST_SMOKE_SUBMIT_NOT_PREPARED');
            acceptanceStartedAt = this.nowMilliseconds();
            this.startPostCreateNetworkCapture(page, acceptanceStartedAt);
            await preparedSubmit.click();
          },
          onCreateClicked: async (configuration) => journal.recordClick(configuration),
          observeAcceptance: async (configuration) =>
            this.observeSmokeAcceptance(
              page,
              inventoryBaseline,
              cohortBaseline,
              acceptanceStartedAt,
              configuration,
              (transition) => journal.recordLifecycle(configuration, transition),
              input.diagnostics?.onGridObservation,
            ),
          observePromptDisposition: async (configuration) => {
            const currentPrompt = await this.exactPrompt(page);
            if (!currentPrompt) return 'changed';
            const text = normalizeFlowVisibleName((await currentPrompt.textContent()) ?? '');
            if (text.length === 0) return 'cleared';
            return text === normalizeFlowVisibleName(configuration.prompt) ? 'retained' : 'changed';
          },
          recordOutcome: async (configuration, result) =>
            journal.recordOutcome(configuration, result),
        },
        input.configurations ?? GOOGLE_FLOW_ZERO_COST_SMOKE_CONFIGURATIONS,
      );
      // Acquiring an original that already exists costs nothing and uses the production download
      // path, so the rehearsal can prove the whole chain — attributed, downloaded, magic-byte
      // verified, hashed — without a paid generation standing behind it.
      if (input.acquireAttributedOutputs === true) {
        for (const row of results) {
          if (row.providerLifecycle !== 'completed') continue;
          for (const providerResultId of row.attributedResultIds ?? []) {
            const acquired = await this.acquireProviderOriginal(page, providerResultId);
            acquisitions.push({
              configurationId: row.configurationId,
              providerResultId,
              acquired: acquired.kind === 'acquired',
              byteLength: acquired.kind === 'acquired' ? acquired.bytes.byteLength : 0,
              mimeType: acquired.kind === 'acquired' ? acquired.mimeType : null,
              sha256:
                acquired.kind === 'acquired'
                  ? createHash('sha256').update(acquired.bytes).digest('hex')
                  : null,
              deliveryVariantLabel:
                acquired.kind === 'acquired' ? acquired.deliveryVariantLabel : null,
              ...(acquired.kind === 'acquired' ? {} : { failureReason: acquired.kind }),
            });
          }
        }
      }
      const observeFor = input.diagnostics?.postRunObservationMilliseconds ?? 0;
      const observer = input.diagnostics?.onGridObservation;
      if (observer && observeFor > 0) {
        const until = Date.now() + Math.min(observeFor, 20 * 60 * 1000);
        const every = Math.max(500, input.diagnostics?.postRunSampleMilliseconds ?? 3_000);
        while (Date.now() < until) {
          await observer(page, 'post_run');
          await page.waitForTimeout(every);
        }
      }
      return { accountSettings, results, acquisitions };
    } finally {
      this.stopPostCreateNetworkCapture(page);
      await page.close().catch(() => undefined);
      await this.detach(connectionLease);
    }
  }

  /** Read-only current-provider proof required before M04M may create the icon locator version. */
  public async observeSubmitIconReadOnly(): Promise<GoogleFlowSubmitIconObservation> {
    this.attachments += 1;
    let browser: Browser;
    let connectionLease: CdpLease;
    try {
      connectionLease = await this.acquireConnection(chromeDebugEndpoint(this.debugPort));
      browser = connectionLease.browser;
    } catch (error) {
      throw chromeAttachErrorForAcquire(error);
    }
    const context = browser.contexts()[0];
    if (!context) {
      await this.detach(connectionLease);
      throw new ChromeAttachError(LIVE_ATTACH_NO_CONTEXT, LIVE_ATTACH_INSTRUCTION);
    }
    const page = await context.newPage().catch(async (error: unknown) => {
      await this.detach(connectionLease);
      throw error;
    });
    try {
      await this.navigateOwnedTab(page, 'fresh');
      const probeProjectContext = await this.settleProjectContext(page);
      if (!probeProjectContext.ok) {
        throw new Error(
          `ZERO_COST_SMOKE_PROJECT_CONTEXT:${flowProjectContextDiagnostic(probeProjectContext)}`,
        );
      }
      if (!(await this.waitForSmokePrompt(page))) {
        throw new Error('ZERO_COST_SMOKE_PROMPT_NOT_FOUND');
      }
      const candidates = page.locator('button[aria-disabled], [role="button"][aria-disabled]');
      const candidateCount = Math.min(await candidates.count(), 128);
      let arrowForwardCandidateCount = 0;
      for (let index = 0; index < candidateCount; index += 1) {
        if ((await this.countArrowForwardDescendants(candidates.nth(index))) === 1) {
          arrowForwardCandidateCount += 1;
        }
      }
      const exactRung = googleFlowIconSubmitCandidate(20)[0];
      if (!exactRung) throw new Error('M04M_ICON_EXACT_RUNG_MISSING');
      const exactPrefilterCandidateCount = Math.min(await page.locator(exactRung.value).count(), 8);
      await this.captureLabeledSmokeEvidence(page, 'submit_icon_arrow_forward_read_only');
      return {
        candidateCount,
        arrowForwardCandidateCount,
        exactPrefilterCandidateCount,
        exactDescendantText: 'arrow_forward',
        unique: arrowForwardCandidateCount === 1,
      };
    } finally {
      await page.close().catch(() => undefined);
      await this.detach(connectionLease);
    }
  }

  private async observeSmokePrompt(
    prompt: Locator,
    expected: string,
    placeholderSupportedBefore: boolean,
  ): Promise<GoogleFlowPromptVerificationEvidence> {
    return observeSlatePrompt(prompt, expected, placeholderSupportedBefore);
  }

  /**
   * Reads the composer's own settings chip back and compares it against what was requested.
   *
   * Returns what it expected and what it read, not merely whether they agreed. A readback mismatch
   * is the failure that cost a whole session to diagnose, and "the surface changed" is not a
   * sentence anyone can act on; the two signatures are (M06-1c §2).
   */
  private async verifyProductionSettings(
    page: Page,
    settings: GenerationSettings,
    referenceCount = 0,
    referenceIdentities?: readonly string[],
  ): Promise<FlowSettingsReadback & { refusal?: GoogleFlowSettingsRefusal }> {
    const configuration = productionSmokeConfiguration('settings_readback', '', settings);
    let readback = compareFlowSettingsSignature(expectedFlowSettingsSignatures(settings), '');
    const refuse = (
      reason: GoogleFlowSettingsRefusalReason,
      expected: readonly string[],
      observed: string | null,
    ) => ({
      ...readback,
      matched: false,
      refusal: {
        reason,
        step: 'readback' as const,
        expected,
        observed,
        differences: reason === 'readback_mismatch' ? readback.differences : [],
      },
    });
    // Two complete independent reads. No setting is changed to make either read agree.
    try {
      for (let sample = 0; sample < 2; sample++) {
        await this.openSmokeSettings(page);
        try {
          const model = await this.readSmokeModel(page, configuration);
          if (!model.matched)
            return refuse(
              'model_changed_by_provider',
              flowModelVisibleNames(settings.model),
              model.trigger,
            );
          if (settings.mediaType === 'video') {
            const mode = settings.videoMode ?? 'Ingredients';
            const observedMode = await this.readVideoMode(page);
            if (observedMode !== mode)
              return refuse('reference_mode_not_verified', [mode], observedMode);
            const duration = await this.verifyProductionDuration(page, configuration);
            if (!duration.matched)
              return refuse(duration.reason, [settings.duration], duration.observed);
          }
        } finally {
          await this.closeSmokeSettings(page);
        }
        readback = compareFlowSettingsSignature(
          expectedFlowSettingsSignatures(settings),
          await this.smokeSettingsSignature(page),
        );
        if (!readback.matched)
          return refuse('readback_mismatch', readback.expected, readback.observed);
        const count = await this.productionReferenceCount(page);
        if (count !== referenceCount)
          return refuse(
            'reference_count_mismatch',
            [String(referenceCount)],
            count === null ? null : String(count),
          );
        if (referenceIdentities !== undefined) {
          const identities = await this.readProductionReferenceIdentities(page);
          if (
            identities?.length !== referenceIdentities.length ||
            identities.some((identity, index) => identity !== referenceIdentities[index])
          ) {
            return refuse('reference_identity_changed', [], null);
          }
        }
      }
    } catch {
      return refuse('readback_interaction_failed', [], null);
    }
    return readback;
  }

  private async productionReferenceCount(page: Page): Promise<number | null> {
    const prompt = await this.exactPrompt(page);
    if (!prompt) return null;
    const snapshot = await this.composerAttachmentSnapshot(prompt);
    const composer = prompt.locator('xpath=ancestor::flow-base-prompt-box[1]');
    if ((await composer.count()) !== 1) return null;
    const frameSlots = await composer
      .getByRole('button', { name: 'Image ingredient', exact: true })
      .count();
    return snapshot.ingredientCount + frameSlots;
  }

  private async attachProductionReferences(
    page: Page,
    settings: GenerationSettings,
    references: NonNullable<Parameters<LiveProviderSession['runGeneration']>[0]['references']>,
    onProgress?: Parameters<AttachedChromeSession['attachGenerationReferences']>[2],
    settingsConfigured = false,
  ): Promise<
    | (Awaited<ReturnType<AttachedChromeSession['attachGenerationReferences']>> & {
        referenceIdentities: string[];
        observations: ReferencePreparationObservation[];
      })
    | {
        refused: Extract<LiveGenerationOutcome, { kind: 'surface_changed' }>;
      }
  > {
    let refused: Extract<LiveGenerationOutcome, { kind: 'surface_changed' }> | null = null;
    const referenceIdentities: string[] = [];
    const observations: ReferencePreparationObservation[] = [];
    const pickerResolved = new Set<number>();
    try {
      if (references.length > 0 && !settingsConfigured) {
        const prepared = await this.prepareReferenceComposer(page, settings);
        if (!prepared)
          return { refused: this.referenceSettingsRefusal('reference_mode_unresolved') };
      }
      for (const reference of references) {
        if (
          'file' in reference &&
          createHash('sha256').update(reference.file.buffer).digest('hex') !==
            reference.intent.sha256
        )
          return { refused: this.referenceSettingsRefusal('reference_identity_changed') };
      }
      const attached = await this.attachGenerationReferences(
        page,
        references,
        onProgress,
        {
          onPickerIdentityResolved: async (ordinal, identity) => {
            const reference = references[ordinal - 1];
            if (
              !reference ||
              (reference.intent.kind === 'provider_asset' &&
                reference.intent.providerAssetId !== identity.canonicalProviderIdentity) ||
              ('prepared' in reference &&
                identity.pathMediaId !== null &&
                !preparedIdentityMatches(identity, reference.prepared.identity))
            ) {
              refused = this.referenceSettingsRefusal('reference_identity_changed');
              throw new Error('PRODUCTION_SETTINGS_REFUSED');
            }
            pickerResolved.add(ordinal);
          },
          onChipConfirmed: async (ordinal) => {
            let newIdentities: string[] | undefined;
            for (let sample = 1; sample <= 2; sample++) {
              const observation = await this.observeReferencePreparation(page, ordinal, sample);
              observations.push(observation);
              if (observation.referenceCount !== ordinal) {
                refused = this.referenceSettingsRefusal('reference_count_mismatch');
                throw new Error('PRODUCTION_SETTINGS_REFUSED');
              }
              // Live 2026-11-13: the chip image renders a moment after attachment.
              const identities = await this.settledReferenceIdentities(page, ordinal);
              if (
                !pickerResolved.has(ordinal) ||
                identities?.length !== ordinal ||
                referenceIdentities.some((identity, index) => identities[index] !== identity) ||
                (newIdentities &&
                  identities.some((identity, index) => newIdentities?.[index] !== identity))
              ) {
                refused = this.referenceSettingsRefusal('reference_identity_changed');
                throw new Error('PRODUCTION_SETTINGS_REFUSED');
              }
              newIdentities = identities;
            }
            referenceIdentities.splice(0, referenceIdentities.length, ...(newIdentities ?? []));
            if (settingsConfigured) {
              refused = await this.productionSettingsRefusal(
                page,
                settings,
                ordinal,
                referenceIdentities,
              );
              if (refused) throw new Error('PRODUCTION_SETTINGS_REFUSED');
            }
          },
        },
        true,
      );
      return { ...attached, referenceIdentities, observations };
    } catch (error) {
      if (refused) return { refused };
      throw error;
    }
  }

  private referenceSettingsRefusal(
    reason: 'reference_mode_unresolved' | 'reference_count_mismatch' | 'reference_identity_changed',
  ): Extract<LiveGenerationOutcome, { kind: 'surface_changed' }> {
    return {
      kind: 'surface_changed',
      outcome: ADAPTER_DEFINITE_FAILURE,
      accepted: false,
      missingElementKey: `flow.compose.settings:${reason}`,
      settingsRefusal: { reason, step: 'readback', expected: [], observed: null, differences: [] },
    };
  }

  /** Open the existing reference picker surface; this is not the approved configuration phase. */
  private async prepareReferenceComposer(
    page: Page,
    settings: GenerationSettings,
  ): Promise<boolean> {
    await this.openSmokeSettings(page);
    try {
      if (
        !(await this.selectExactSmokeSetting(
          page,
          settings.mediaType === 'video' ? 'Video' : 'Image',
        ))
      )
        return false;
      await this.openSmokeSettings(page);
      return settings.mediaType !== 'video' || (await this.selectVideoMode(page, 'Ingredients'));
    } finally {
      await this.closeSmokeSettings(page);
    }
  }

  /** Stable ordered chip fingerprints bind the verified picker choice to subsequent reads. */
  /** Chip identities once `count` chips have rendered media, within a short bound; else null. */
  private async settledReferenceIdentities(page: Page, count: number): Promise<string[] | null> {
    const deadline = this.nowMilliseconds() + 15_000;
    for (;;) {
      const identities = await this.readProductionReferenceIdentities(page);
      if (identities?.length === count) return identities;
      if (this.nowMilliseconds() >= deadline) return identities;
      await page.waitForTimeout(250);
    }
  }

  private async readProductionReferenceIdentities(page: Page): Promise<string[] | null> {
    const prompt = await this.exactPrompt(page);
    if (!prompt) return null;
    const chips = prompt
      .locator('xpath=ancestor::flow-base-prompt-box[1]')
      .locator('flow-ingredient-chip');
    const count = await chips.count();
    const identities: string[] = [];
    for (let index = 0; index < count; index++) {
      const urls = await chips
        .nth(index)
        .evaluate((element: ProbeElement) =>
          Array.from(
            element.querySelectorAll('img[src],video[poster],video[src],video source[src]'),
          ).flatMap((media) =>
            [media.getAttribute('src'), media.getAttribute('poster')].filter(
              (url): url is string => url !== null,
            ),
          ),
        );
      const canonical = urls.map(canonicalizeProviderMediaUrl);
      if (canonical.length === 0 || canonical.some((url) => url === null)) return null;
      identities.push(
        createHash('sha256')
          .update(JSON.stringify([...new Set(canonical)].sort()))
          .digest('hex'),
      );
    }
    return identities;
  }

  private async observeReferencePreparation(
    page: Page,
    ordinal: number,
    sample: number,
  ): Promise<ReferencePreparationObservation> {
    await this.openSmokeSettings(page);
    try {
      const trigger = await this.modelTrigger(page);
      const rawModel = trigger ? await trigger.innerText() : '';
      const model =
        [...GOOGLE_FLOW_RECOGNIZED_VIDEO_MODELS, ...GOOGLE_FLOW_AUTHORIZED_IMAGE_MODELS].find(
          (candidate) => flowControlNameDenotesModel(rawModel, candidate),
        ) ?? null;
      const mode = await this.readVideoMode(page);
      const panel = await this.settingsPanel(page);
      let length = 'unverified';
      if (panel) {
        const lines = (await panel.innerText()).split(/\n/u).map(normalizeFlowVisibleName);
        const derived = lines.filter((line) =>
          /^Length based on ingredient · \d{1,2}s$/u.test(line),
        );
        const slider = panel.locator('input[type=range]');
        if (derived.length === 1) length = `derived:${derived[0]?.split(' · ')[1] ?? 'unverified'}`;
        else if ((await slider.count()) === 1) {
          const values = await Promise.all([
            slider.getAttribute('min'),
            slider.getAttribute('max'),
            slider.getAttribute('step'),
            slider.inputValue(),
            slider.getAttribute('aria-valuetext'),
          ]);
          length = `range:${values.map((value) => (value && /^\d{1,2}$/u.test(value) ? value : 'unknown')).join(':')}`;
          const seconds = lines.filter((line) => /^\d{1,2} Sec$/u.test(line));
          length += `:${seconds.length === 1 ? (seconds[0] ?? 'unknown') : 'unknown'}`;
        } else {
          const options = await this.visibleSmokeOptions(page, panel);
          const selected: string[] = [];
          for (const option of options)
            if (
              /^\d{1,2}s$/u.test(option.visibleName) &&
              (await option.locator.getAttribute('aria-checked')) === 'true'
            )
              selected.push(option.visibleName);
          if (selected.length === 1) length = `option:${selected[0] ?? 'unknown'}`;
        }
      }
      const referenceCount = await this.productionReferenceCount(page);
      const observation = { ordinal, sample, model, mode, length, referenceCount };
      // These bounded source-owned values are also encoded in the persisted evidence label;
      // the settings panel is still open so its actual controls appear in the same capture.
      const label = `compose_ref_${String(ordinal)}_read_${String(sample)}_count_${referenceCount === null ? 'unknown' : String(referenceCount)}_model_${model ?? 'unknown'}_mode_${mode ?? 'unknown'}_length_${length}`;
      await this.captureLabeledSmokeEvidence(page, label.replace(/[^a-zA-Z0-9_]/gu, '_'));
      return observation;
    } finally {
      await this.closeSmokeSettings(page);
    }
  }

  private async productionSettingsRefusal(
    page: Page,
    settings: GenerationSettings,
    referenceCount: number,
    referenceIdentities?: readonly string[],
    onMatched?: (observed: string | null) => void,
  ): Promise<Extract<LiveGenerationOutcome, { kind: 'surface_changed' }> | null> {
    const readback = await this.verifyProductionSettings(
      page,
      settings,
      referenceCount,
      referenceIdentities,
    );
    if (readback.matched) {
      onMatched?.(readback.observed ?? null);
      return null;
    }
    const refusal = readback.refusal ?? {
      reason: 'readback_mismatch' as const,
      step: 'readback' as const,
      expected: readback.expected,
      observed: readback.observed,
      differences: readback.differences,
    };
    await this.captureLabeledSmokeEvidence(
      page,
      `compose_settings_refused_${refusal.reason}`,
    ).catch(() => undefined);
    return {
      kind: 'surface_changed',
      outcome: ADAPTER_DEFINITE_FAILURE,
      missingElementKey: `flow.compose.settings:${refusal.reason}`,
      accepted: false,
      // A chip-signature mismatch retains its codepoint diagnostic envelope. Other
      // verification steps keep their own refusal rather than reporting a chip mismatch.
      ...(refusal.reason === 'readback_mismatch'
        ? {
            readback: {
              expected: readback.expected,
              observed: readback.observed,
              differences: readback.differences,
            },
          }
        : { settingsRefusal: refusal }),
    };
  }

  private async verifyProductionDuration(
    page: Page,
    configuration: GoogleFlowSmokeConfiguration,
  ): Promise<{
    matched: boolean;
    reason: 'duration_derived_mismatch' | 'duration_not_verified';
    observed: string | null;
  }> {
    const panel = await this.settingsPanel(page);
    const unverified = { matched: false, reason: 'duration_not_verified' as const, observed: null };
    if (!panel || !configuration.duration) return unverified;
    const derived = (await panel.innerText())
      .split(/\n/u)
      .map(normalizeFlowVisibleName)
      .filter((line) => line.startsWith('Length based on ingredient'));
    const sliders = panel.locator('input[type=range]');
    if (derived.length > 0) {
      const duration =
        derived.length === 1
          ? /^Length based on ingredient · (\d+s)$/u.exec(derived[0] ?? '')?.[1]
          : undefined;
      const durationOptions = (await this.visibleSmokeOptions(page, panel)).filter((option) =>
        /^\d+s$/u.test(option.visibleName),
      );
      return {
        matched:
          (await sliders.count()) === 0 &&
          durationOptions.length === 0 &&
          duration === configuration.duration,
        reason: 'duration_derived_mismatch',
        observed: duration ?? null,
      };
    }
    if ((await sliders.count()) > 0) {
      const observed = await this.readLengthObservation(page, configuration);
      return {
        matched: flowLengthMatches(observed, {
          model: configuration.model,
          mode: configuration.videoMode ?? 'Ingredients',
          duration: configuration.duration,
        }),
        reason: 'duration_not_verified',
        observed: observed.visibleSeconds,
      };
    }
    const options = (await this.visibleSmokeOptions(page, panel)).filter((option) =>
      /^\d+s$/u.test(option.visibleName),
    );
    const selected: string[] = [];
    for (const option of options) {
      if (
        (await option.locator.getAttribute('aria-checked')) === 'true' ||
        (await option.locator.getAttribute('aria-selected')) === 'true' ||
        (await option.locator.getAttribute('aria-pressed')) === 'true'
      )
        selected.push(option.visibleName);
    }
    return {
      matched: selected.length === 1 && selected[0] === configuration.duration,
      reason: 'duration_not_verified',
      observed: selected.length === 1 ? (selected[0] ?? null) : null,
    };
  }

  private async composerAttachmentSnapshot(
    prompt: Locator,
  ): Promise<{ ingredientCount: number; mediaCount: number; providerIds: string[] }> {
    const observed = await prompt.evaluate(observeComposerAttachments);
    return {
      ingredientCount: observed.ingredientCount,
      mediaCount: observed.mediaCount,
      providerIds: observed.mediaUrls.flatMap((rawUrl) => {
        const canonical = canonicalizeProviderMediaUrl(rawUrl);
        return canonical ? [providerMediaIdentity(canonical)] : [];
      }),
    };
  }

  /**
   * Selects one exact picker option and attaches it to the composer.
   *
   * Shared by both reference kinds because attachment is one provider interaction regardless of how
   * the option got into the library. Selection is verified by the observed `asset-item-active`
   * class — `aria-selected` stays `false` on this surface and is not a valid assertion — and the
   * attachment itself by exactly one new `flow-ingredient-chip` in the same action. The chip's
   * thumbnail URL is deliberately not compared to the picker's: they were observed to differ, so
   * binding them would be pretending two URLs are one provider identity.
   */
  /**
   * A picker option locator bound to the asset's own media token rather than to a list index.
   *
   * This is a correctness fix, not a convenience. `scanIngredientPicker` returns `nth(index)`, and
   * Playwright re-resolves that index against the DOM at click time — but the picker is virtualized,
   * so between the scan and the click index N can be a different row. The failure that exposed it
   * was benign (no chip appeared), and the failure it could have caused is not: clicking a row that
   * is no longer the one identified would attach **the wrong reference**, which is exactly the
   * substitution this system refuses to make.
   *
   * So the option is re-found by a substring of its own canonical media URL immediately before it is
   * clicked, and the caller requires that to match exactly one visible option. An unusable token is a
   * refusal rather than a fallback to an index.
   */
  private pickerOptionByMediaToken(page: Page, canonicalMediaUrl: string): Locator | undefined {
    const token = providerMediaToken(canonicalMediaUrl);
    return token ? page.locator(`[role="option"]:has(img[src*="${token}"])`) : undefined;
  }

  /**
   * Whether the picker's preview pane — the smallest ancestor of `Add to prompt` that shows media
   * outside the options list — shows the media carrying `token`. The same token binding the option
   * was resolved with (`pickerOptionByMediaToken`); a pane that cannot be found, shows no media, or
   * shows another asset's is not this option's.
   */
  private async previewShowsMediaToken(addToPrompt: Locator, token: string): Promise<boolean> {
    return addToPrompt.evaluate((element: ProbeElement, mediaToken: string) => {
      for (let node = element.parentElement; node; node = node.parentElement) {
        if (node.tagName === 'BODY' || node.tagName === 'HTML') return false;
        const media = Array.from(
          node.querySelectorAll('img[src], video[poster], video[src], video source[src]'),
        ).filter((candidate) => candidate.closest('[role="option"]') === null);
        if (media.length === 0) continue;
        return media.some((candidate) =>
          ['src', 'poster'].some((name) =>
            (candidate.getAttribute(name) ?? '').includes(mediaToken),
          ),
        );
      }
      return false;
    }, token);
  }

  /**
   * Selects one exact picker option and attaches it with the provider's own `Add to prompt` control.
   *
   * ## Two paths exist; Path A is the contract
   *
   * PRODUCT-OWNER-OBSERVED with a screenshot, 2026-09-04, and it corrects an earlier claim in this
   * codebase that the confirmation step had been removed:
   *
   *  - **Path A** — click the asset, which previews it in the picker's right-hand pane, then press
   *    the large `Add to prompt` button in that pane.
   *  - **Path B** — click the asset, then click it again; it self-attaches and the picker closes.
   *
   * Path A is what is automated here. It is a selection followed by a named control, so it is
   * deterministic and it says what it did. Path B is a human shortcut rather than an automation
   * contract — relying on it is what produced a run that clicked repeatedly and attached twice.
   *
   * ## An only-item upload arrives already selected
   *
   * MACHINE-OBSERVED, `job_aeb1eefca2d5…`, 2026-09-26 (REFERENCE-UPLOAD-EMPTY-LIBRARY-01B): when the
   * upload is the only item in the library, Flow selects it itself — the preview pane and `Add to
   * prompt` are showing before anything is clicked. Clicking the option then is Path B's second
   * click: it self-attached, the picker closed, and the wait for `Add to prompt` refused a reference
   * that was in fact attached. So this method never clicks an option that is already selected: when
   * `Add to prompt` is visible **and** the preview shows this option's own media token, it presses
   * `Add to prompt` directly. Otherwise it activates the option exactly once.
   *
   * After that one activation exactly one outcome is accepted — `Add to prompt` appears and is
   * pressed once, or the provider self-attaches — and either way the evidence is exactly one new
   * ingredient chip. Nothing is clicked a second time, and more than one new chip refuses.
   *
   * The earlier conclusion that `Add to prompt` no longer existed was wrong, and wrong in a specific
   * way worth naming: the control was there and the **matcher** could not see it, because the
   * provider prefixes visible labels with an icon ligature (`add_2 Add to prompt`), exactly as it
   * did with `arrow_forwardCreate` in M04. Absence from a capture is not absence from the page
   * (ENGINEERING_STANDARDS §13); a control is never deleted from the model of the surface because a
   * selector failed to match it.
   */
  private async attachSelectedPickerOption(
    page: Page,
    prompt: Locator,
    option: Locator,
    before: { ingredientCount: number; mediaCount: number },
    beforeChipRead?: () => void | Promise<void>,
  ): Promise<GoogleFlowReferenceAttachStage | 'attached'> {
    // The option's own media token, read from the option exactly as it was resolved.
    const observed = await observeProviderMedia(option);
    const canonicalMediaUrl = observed.rawMediaUrl
      ? canonicalizeProviderMediaUrl(observed.rawMediaUrl)
      : null;
    const token = canonicalMediaUrl ? providerMediaToken(canonicalMediaUrl) : undefined;
    const shown = await this.exactVisibleButton(page, ['Add to prompt']);
    const preselected =
      shown !== undefined &&
      token !== undefined &&
      (await this.previewShowsMediaToken(shown, token));

    let addToPrompt: Locator | undefined = preselected ? shown : undefined;
    if (!preselected) {
      // The one activation. `option` was resolved from the one provider identity this reference
      // names, and nothing else is ever clicked — and it is never clicked twice.
      await option.click();
    }

    // Exactly one outcome after that activation: `Add to prompt` to press once, or the provider's own
    // self-attach. The preview pane renders after the selection, so both are waited for rather than
    // demanded in the same instant.
    const confirmDeadline = Date.now() + GOOGLE_FLOW_ATTACHMENT_TIMEOUT_MILLISECONDS;
    while (!addToPrompt && Date.now() < confirmDeadline) {
      await beforeChipRead?.();
      const current = await this.composerAttachmentSnapshot(prompt);
      if (current.ingredientCount === before.ingredientCount + 1) return 'attached';
      if (current.ingredientCount > before.ingredientCount + 1) return 'chip_count_mismatch';
      addToPrompt = await this.exactVisibleButton(page, ['Add to prompt']);
      if (addToPrompt) break;
      await page.waitForTimeout(500);
    }
    if (!addToPrompt) return 'add_to_prompt_missing';
    await addToPrompt.click();

    // Exactly one new ingredient chip. That is the provider's own statement that the reference is
    // attached. The chip's thumbnail is deliberately not required: it is decoration that loads on
    // its own schedule, and the identity guarantee comes from the option that was selected.
    const deadline = Date.now() + GOOGLE_FLOW_ATTACHMENT_TIMEOUT_MILLISECONDS;
    while (Date.now() < deadline) {
      await beforeChipRead?.();
      const current = await this.composerAttachmentSnapshot(prompt);
      if (current.ingredientCount === before.ingredientCount + 1) return 'attached';
      await page.waitForTimeout(250);
    }
    return 'chip_not_observed';
  }

  /**
   * Uploads one Echoo-managed reference file and returns the picker option the provider created
   * for it.
   *
   * MACHINE-OBSERVED, 2026-09-04, and it is the correction this method exists for: `Upload media`
   * puts the file in the **library**. It does not attach anything to the prompt. The previous
   * implementation waited thirty seconds for an ingredient chip that upload alone never produces,
   * and refused a job whose file had in fact been uploaded successfully.
   *
   * The uploaded object is then identified the same way every other provider result is: by
   * before/after set difference over the picker's own identities, refusing on none and refusing on
   * more than one. There is no "the newest option" and no matching by label — a label here is the
   * person's own filename, and identity by filename is exactly the substitution this system forbids.
   */
  /**
   * A picker enumeration that has stopped moving.
   *
   * The picker is virtualized, so one scroll-and-collect pass is a sample rather than a census: the
   * same library returned 7, 22, and 23 identities on consecutive passes depending on how patiently
   * it was scrolled. Diffing two samples is therefore not a set difference at all — the difference
   * contains whatever the first pass happened to miss, which is exactly how an upload that worked
   * was reported as ambiguous.
   *
   * So the same rule the result grid needed applies here: **stability before attribution**. Two
   * consecutive complete scans must agree on the identity set before that set is allowed to mean
   * anything. Disagreement is retried, and a picker that never settles is a refusal, not a guess.
   */
  private async stableIngredientPickerIdentities(page: Page): Promise<Set<string> | undefined> {
    let previous: Set<string> | undefined;
    let previousEmpty = false;
    for (let attempt = 0; attempt < GOOGLE_FLOW_PICKER_STABILITY_ATTEMPTS; attempt += 1) {
      const current = await this.renderedPickerIdentities(page);
      // An empty library is a frame, but only when the provider says so: two consecutive samples,
      // a settle interval apart, must both read `open_empty`. An empty set without that line is
      // still the half-drawn frame the rule below refuses (REFERENCE-UPLOAD-EMPTY-LIBRARY-01).
      const empty =
        current.size === 0 && (await this.readIngredientPickerState(page)).state === 'open_empty';
      if (empty && previousEmpty) return current;
      previousEmpty = empty;
      const settled = previous;
      // A frame with nothing in it is not a frame. Reopening the picker re-renders the virtual list
      // from the top, and for the first moment afterwards it is partially populated — two samples
      // taken 200ms apart agreed on a half-drawn frame, and the rows that arrived next then looked
      // like new identities. Measured directly: the frame is complete and identical at reopen+2s and
      // reopen+4s, so the samples are spaced a second apart.
      if (
        current.size > 0 &&
        settled?.size === current.size &&
        [...current].every((id) => settled.has(id))
      ) {
        return current;
      }
      previous = current;
      await page.waitForTimeout(GOOGLE_FLOW_PICKER_FRAME_SETTLE_MILLISECONDS);
    }
    return undefined;
  }

  /**
   * The identities the picker has **rendered right now**, without scrolling.
   *
   * MACHINE-OBSERVED, 2026-09-04, from an instrumented upload: the picker keeps a fixed window of
   * fifteen rendered options; an upload occupies a slot immediately, pushes one identity out of the
   * window, and acquires its own thumbnail — and therefore its identity — about fourteen seconds
   * later. The steady state afterwards is exactly one identity added and one removed.
   *
   * This is why the upload diff must **not** scroll. A scrolling scan is a census of a virtualized
   * list, and two censuses of the same library legitimately disagree about which slice they saw, so
   * their difference contains whatever the first pass happened to miss rather than what actually
   * arrived. Comparing one stable rendered frame with another is a real set difference.
   *
   * The window is a frame, never the discriminator: the identity is still what selects the asset,
   * and attachment is still verified by the one-chip delta. Nothing here picks "the newest".
   */
  private async renderedPickerIdentities(page: Page): Promise<Set<string>> {
    // The frame has to start from the same place every time, or two samples describe two different
    // slices of a virtualized list and their difference is meaningless. An earlier full-library scan
    // in the same session leaves the list scrolled, so it is returned to its first option first.
    // Only when there is a first option, and bounded: in an empty library there is none, and an
    // unbounded scroll waited Playwright's 30s default for it on every sample
    // (REFERENCE-UPLOAD-EMPTY-LIBRARY-01). A scroll that cannot happen leaves the frame as it is.
    const candidates = page.getByRole('option');
    if ((await candidates.count().catch(() => 0)) > 0) {
      await candidates
        .first()
        .scrollIntoViewIfNeeded({ timeout: GOOGLE_FLOW_PICKER_STATE_TIMEOUT_MILLISECONDS })
        .catch(() => undefined);
    }
    const total = Math.min(
      await candidates.count().catch(() => 0),
      GOOGLE_FLOW_PICKER_MAX_RENDERED_OPTIONS,
    );
    const identities = new Set<string>();
    for (let index = 0; index < total; index += 1) {
      const candidate = candidates.nth(index);
      if (!(await candidate.isVisible().catch(() => false))) continue;
      const observed = await observeProviderMedia(candidate);
      const canonicalMediaUrl = observed.rawMediaUrl
        ? canonicalizeProviderMediaUrl(observed.rawMediaUrl)
        : null;
      if (canonicalMediaUrl) identities.add(providerMediaIdentity(canonicalMediaUrl));
    }
    return identities;
  }

  /**
   * The first visible element a locator matches, looking at no more than `limit` of them.
   */
  private async firstVisible(locator: Locator, limit: number): Promise<Locator | undefined> {
    const total = Math.min(await locator.count(), limit);
    for (let index = 0; index < total; index += 1) {
      const candidate = locator.nth(index);
      if (await candidate.isVisible()) return candidate;
    }
    return undefined;
  }

  /**
   * The ingredient picker's own surface controls, MACHINE-OBSERVED in the picker-opened capture of an
   * empty new project (REFERENCE-UPLOAD-EMPTY-LIBRARY-01) and in M04: `Upload media`, `Search
   * assets`, and the category tabs. The upload names are the ones `uploadReferenceFile` already
   * accepts plus the observed `textContent` form, with the icon ligature fused to the label.
   */
  private ingredientPickerMarkers(page: Page): Locator[] {
    return [
      page
        .getByRole('button', { name: 'uploadUpload media', exact: true })
        .or(page.getByRole('button', { name: 'upload Upload media', exact: true }))
        .or(page.getByRole('button', { name: 'Upload media', exact: true })),
      page.getByRole('textbox', { name: 'Search assets', exact: true }),
      page
        .getByRole('tab', { name: 'dashboardAll', exact: true })
        .or(page.getByRole('tab', { name: 'imageImages', exact: true })),
    ];
  }

  /**
   * What the ingredient picker is showing right now, read from its own surface.
   *
   * Options are **not** the signal for "open": an empty library is an open picker with no options,
   * and treating it as closed left the picker open over its own trigger for 95 seconds. Nor is
   * `aria-expanded`, which was observed to disagree with the screen. Open means at least two of the
   * picker's own controls are visible; an open picker with no options is `open_empty` only when the
   * provider positively says the library is empty. Anything else — one control alone, or controls
   * with neither options nor that line — is a frame still drawing, and it is `unknown`, never empty.
   */
  private async readIngredientPickerState(page: Page): Promise<GoogleFlowPickerProbe> {
    const visibleMarkers: Locator[] = [];
    for (const marker of this.ingredientPickerMarkers(page)) {
      const visible = await this.firstVisible(marker, 8);
      if (visible) visibleMarkers.push(visible);
    }
    const markers = visibleMarkers.length;
    if (markers === 0) return { state: 'closed', markers, options: 0, emptyLine: false };
    const options = await this.countVisible(
      page.getByRole('option'),
      GOOGLE_FLOW_PICKER_MAX_RENDERED_OPTIONS,
    );
    const emptyLine = await this.pickerShowsEmptyState(page, visibleMarkers);
    const state: GoogleFlowPickerState =
      markers < 2
        ? 'unknown'
        : options > 0
          ? 'open_populated'
          : emptyLine
            ? 'open_empty'
            : 'unknown';
    return { state, markers, options, emptyLine };
  }

  /** How many elements a locator matches are visible, looking at no more than `limit` of them. */
  private async countVisible(locator: Locator, limit: number): Promise<number> {
    const total = Math.min(await locator.count(), limit);
    let visible = 0;
    for (let index = 0; index < total; index += 1) {
      if (await locator.nth(index).isVisible()) visible += 1;
    }
    return visible;
  }

  /**
   * Whether the provider's empty-library line is visible **inside** the picker: within the smallest
   * element containing every visible picker control, and never the document as a whole.
   */
  private async pickerShowsEmptyState(page: Page, markers: Locator[]): Promise<boolean> {
    const markerHandles = await Promise.all(markers.map((marker) => marker.elementHandle()));
    const lines = page.getByText(GOOGLE_FLOW_PICKER_EMPTY_STATE_TEXT, { exact: true });
    const total = Math.min(await lines.count(), 8);
    for (let index = 0; index < total; index += 1) {
      const line = lines.nth(index);
      if (!(await line.isVisible())) continue;
      const insidePicker = await line.evaluate((element: ProbeElement, handles: unknown[]) => {
        // Serialized element handles arrive as elements; the probe shape is all this reads.
        const controls = handles as ProbeElement[];
        const chain = (node: ProbeElement): ProbeElement[] => {
          const list: ProbeElement[] = [];
          for (let current: ProbeElement | null = node; current; current = current.parentElement) {
            list.push(current);
          }
          return list;
        };
        const [first, ...rest] = controls;
        if (!first) return false;
        let common = chain(first);
        for (const control of rest) {
          const ancestors = new Set(chain(control));
          common = common.filter((node) => ancestors.has(node));
        }
        const scope = common[0];
        // A scope as wide as the page is not the picker, so it cannot vouch for an empty library.
        if (!scope || scope.tagName === 'BODY' || scope.tagName === 'HTML') return false;
        return chain(element).includes(scope);
      }, markerHandles);
      if (insidePicker) return true;
    }
    return false;
  }

  /** Reads the picker until `accept` holds or the bound expires; returns the last reading either way. */
  private async waitForIngredientPickerState(
    page: Page,
    accept: (state: GoogleFlowPickerState) => boolean,
  ): Promise<GoogleFlowPickerProbe> {
    const deadline = Date.now() + GOOGLE_FLOW_PICKER_STATE_TIMEOUT_MILLISECONDS;
    for (;;) {
      const probe = await this.readIngredientPickerState(page);
      if (accept(probe.state) || Date.now() >= deadline) return probe;
      await page.waitForTimeout(GOOGLE_FLOW_PICKER_STATE_POLL_MILLISECONDS);
    }
  }

  /**
   * Reopens the ingredient picker so its virtualized list is rendered from the top again.
   *
   * Driven by {@link readIngredientPickerState}: an open picker — populated or empty — is closed with
   * Escape and verified closed; a closed one is opened with one bounded click and verified open.
   * Every wait is bounded by a named constant, a blocked click is a refusal rather than a silent
   * retry, and a surface that never says what it is refuses as `picker_state_unknown`.
   */
  private async reopenIngredientPickerAtTop(
    page: Page,
  ): Promise<
    | { state: Extract<GoogleFlowPickerState, 'open_empty' | 'open_populated'> }
    | { stage: GoogleFlowReferenceAttachStage; diagnostic?: string }
  > {
    const current = await this.waitForIngredientPickerState(page, (state) => state !== 'unknown');
    if (current.state === 'unknown') {
      return { stage: 'picker_state_unknown', diagnostic: pickerProbeDiagnostic(current) };
    }
    if (isIngredientPickerOpen(current.state)) {
      try {
        await page.keyboard.press('Escape');
      } catch {
        return { stage: 'picker_not_closed' };
      }
      const closed = await this.waitForIngredientPickerState(page, (state) => state === 'closed');
      if (closed.state !== 'closed') return { stage: 'picker_not_closed' };
    }
    const trigger = this.ingredientPickerTrigger(page);
    if ((await trigger.count()) !== 1) return { stage: 'picker_not_opened' };
    try {
      await trigger.click({ timeout: GOOGLE_FLOW_PICKER_TRIGGER_CLICK_TIMEOUT_MILLISECONDS });
    } catch {
      return { stage: 'picker_trigger_blocked' };
    }
    const opened = await this.waitForIngredientPickerState(page, isIngredientPickerOpen);
    if (isIngredientPickerOpen(opened.state)) return { state: opened.state };
    return opened.state === 'unknown'
      ? { stage: 'picker_state_unknown', diagnostic: pickerProbeDiagnostic(opened) }
      : { stage: 'picker_not_opened' };
  }

  private async uploadReferenceFile(
    page: Page,
    file: { name: string; mimeType: string; buffer: Uint8Array },
    onBytesSupplied?: () => void | Promise<void>,
  ): Promise<
    | { option: Locator; pickerIdentity: GoogleFlowPickerIdentityObservation }
    | { stage: GoogleFlowReferenceAttachStage; observedCount?: number; diagnostic?: string }
  > {
    // Reopen the picker before sampling, and this is the correction that made the paid path match
    // the rehearsal. `providerAssetInventory` can scroll the whole virtualized library earlier in
    // the run, so by the time attachment starts the list is rendered somewhere in its middle — and
    // `getByRole('option').first()` is then the first *rendered* row, not the list's first, so
    // scrolling it into view moves nothing. The baseline frame was therefore taken mid-list while
    // the post-upload frame showed the top, and two of the top's rows looked new.
    //
    // Closing and reopening the picker resets the virtual list, so one step handles both
    // preconditions this upload can meet: a list left mid-scroll by an earlier full-library scan (the
    // read-only rehearsal always scans first; a paid run does only when the scan is on), and a picker
    // never opened before this step, which is the paid run's default with the scan off.
    // An empty library is a valid starting point: the picker reads `open_empty`, the stable "before"
    // frame is the empty set, and the rule after the upload is unchanged — exactly one new identity.
    const reopened = await this.reopenIngredientPickerAtTop(page);
    if ('stage' in reopened) return reopened;
    const before = await this.stableIngredientPickerIdentities(page);
    if (!before) return { stage: 'picker_unstable' };
    const upload = await this.exactVisibleButton(page, ['upload Upload media', 'Upload media']);
    if (!upload) return { stage: 'upload_control_missing' };
    const chooserPromise = page
      .waitForEvent('filechooser', { timeout: GOOGLE_FLOW_FILE_CHOOSER_TIMEOUT_MILLISECONDS })
      .catch(() => undefined);
    await upload.click();
    const chooser = await chooserPromise;
    // No fallback. If the provider did not ask for a file, this run does not go looking for an
    // input element to set directly — that would be driving something nobody observed.
    if (!chooser) return { stage: 'file_chooser_absent' };
    await chooser.element().setInputFiles({
      name: file.name,
      mimeType: file.mimeType,
      buffer: Buffer.from(file.buffer),
    });

    const deadline =
      Date.now() +
      (this.options.uploadVisibleTimeoutMilliseconds ??
        GOOGLE_FLOW_UPLOAD_VISIBLE_TIMEOUT_MILLISECONDS);
    await onBytesSupplied?.();
    let lastStage: GoogleFlowReferenceAttachStage = 'uploaded_asset_not_observed';
    let lastCount: number | undefined;
    for (;;) {
      const current = await this.stableIngredientPickerIdentities(page);
      if (!current) {
        lastStage = 'picker_unstable';
      } else {
        const added = [...current].filter((id) => !before.has(id));
        if (added.length > 1) {
          // Genuinely more than one new identity: something else changed at the same moment and
          // there is no safe way to say which one is ours. Never pick. The count travels with the
          // refusal because "two" and "twelve" are different defects.
          return { stage: 'uploaded_asset_ambiguous', observedCount: added.length };
        }
        const [uploadedId] = added;
        if (uploadedId !== undefined) {
          const located = await this.scanIngredientPicker(page, { stopWhenFound: uploadedId });
          const canonicalMediaUrl = located.entries.get(uploadedId)?.canonicalMediaUrl;
          const bound = canonicalMediaUrl
            ? this.pickerOptionByMediaToken(page, canonicalMediaUrl)
            : undefined;
          const boundCount = bound ? await bound.count() : -1;
          if (boundCount === 1 && bound && canonicalMediaUrl) {
            const observed = await observeProviderMedia(bound);
            return {
              option: bound,
              pickerIdentity: providerPickerIdentityObservation(
                canonicalMediaUrl,
                observed.providerMediaId,
              ),
            };
          }
          // One identity rendered twice at once, or a token that cannot bind a locator. Both are
          // transient while the provider finishes ingesting, so wait inside the same bound rather
          // than refusing on a frame — and never fall back to a list index. The count travels with
          // the refusal: zero and two are different defects.
          lastStage = 'uploaded_asset_not_unique';
          lastCount = boundCount;
        }
      }
      if (Date.now() >= deadline) {
        return lastCount === undefined
          ? { stage: lastStage }
          : { stage: lastStage, observedCount: lastCount };
      }
      await page.waitForTimeout(GOOGLE_FLOW_UPLOAD_POLL_MILLISECONDS);
    }
  }

  /**
   * Waits for one picker UUID to become the same settled canonical identity in the production grid.
   *
   * The deadline is supplied by the caller so an upload's 120-second bound starts when the browser
   * accepted its bytes, not after the picker and chip have already consumed part of that time.
   */
  private async settleReferenceGridIdentity(
    page: Page,
    providerResultId: string,
    deadlineMilliseconds: number,
    onAppeared: () => void | Promise<void>,
  ): Promise<GoogleFlowResultInventoryItem | GoogleFlowPrecreateRefusalReason> {
    let appeared = false;
    for (;;) {
      const inventory = await this.readResultInventory(page);
      if (!googleFlowInventoryReadIsValid(inventory)) return 'identity_not_canonicalisable';
      const item = inventory.items.find(
        (candidate) => candidate.providerResultId === providerResultId,
      );
      if (item && !appeared) {
        appeared = true;
        await onAppeared();
      }
      if (item?.settled) return item;
      if (this.nowMilliseconds() >= deadlineMilliseconds) return 'reference_not_settled';
      await page.waitForTimeout(GOOGLE_FLOW_PRECREATE_RECONCILIATION_POLL_MILLISECONDS);
    }
  }

  /** New hash-only IMAGE path. UUID and the previously observed video path never enter here. */
  private async settleCanonicalImageReference(
    page: Page,
    picker: GoogleFlowPickerIdentityObservation,
    deadline: number,
    onAppeared: () => void | Promise<void>,
  ): Promise<GoogleFlowResultInventoryItem | GoogleFlowPrecreateRefusalReason> {
    let appeared = false;
    for (;;) {
      const grid = await this.readResultInventory(page);
      if (!grid.readComplete || !grid.readDiagnostics || !googleFlowInventoryReadIsValid(grid))
        return 'identity_not_canonicalisable';
      const matches = grid.items.filter(
        (item) => item.providerResultId === picker.canonicalProviderIdentity,
      );
      if (matches.length > 1) return 'identity_not_canonicalisable';
      const [item] = matches;
      if (item && !appeared) {
        appeared = true;
        await onAppeared();
      }
      const identity = providerPickerGridIdentity(picker, 'image', grid);
      if (identity && item) return { ...item, canonicalImageReference: true };
      if (item?.settled) return 'identity_not_canonicalisable';
      if (this.nowMilliseconds() >= deadline) return 'reference_not_settled';
      await page.waitForTimeout(GOOGLE_FLOW_PRECREATE_RECONCILIATION_POLL_MILLISECONDS);
    }
  }

  /**
   * Attaches every reference the intent named, and says out loud how far it got (M06-1f §6).
   *
   * ## Why this method is instrumented and the other four steps were not
   *
   * A video run sat for over two minutes and stopped. The evidence directory held four files —
   * mode opened, models opened, model selected, settings read back — and then nothing, ever. There
   * was no error file to read, and the reason there was none is that **this** is the only step on
   * the consequential path that wrote no evidence at all. A step that can wait and cannot be
   * observed is a defect in its own right, separately from whatever made it wait.
   *
   * So each sub-step now records a capture named after what it just did, in the same directory and
   * the same shape as the four that already worked, indexed by reference so a person reading the
   * directory can see which reference it stopped on and how far into it:
   *
   *   `compose_reference_composer_ready`
   *   `compose_reference_<n>_picker_opened`
   *   `compose_reference_<n>_bytes_supplied`             (uploads only)
   *   `compose_reference_<n>_picker_identity_resolved`
   *   `compose_reference_<n>_attached`
   *   `compose_reference_<n>_refused_<stage>`  (on any refusal)
   *
   * ## The deadline
   *
   * Every sub-step already had its own bound; what was missing was a bound on the step as a whole,
   * and a refusal that names which sub-step it died in. The outer deadline is deliberately the sum
   * of the inner ones, so it never fires first: a refusal always carries the specific stage, and the
   * outer bound exists only to catch a sub-step that has no bound of its own.
   */
  private async attachGenerationReferences(
    page: Page,
    references: NonNullable<Parameters<LiveProviderSession['runGeneration']>[0]['references']>,
    onProgress?: (step: GoogleFlowReferenceAttachStep) => void | Promise<void>,
    observation?: {
      onBytesSupplied?: (ordinal: number) => void | Promise<void>;
      onPickerIdentityResolved?: (
        ordinal: number,
        identity: GoogleFlowPickerIdentityObservation,
      ) => void | Promise<void>;
      beforeChipRead?: (ordinal: number) => void | Promise<void>;
      onChipConfirmed?: (ordinal: number) => void | Promise<void>;
    },
    settleReferencesOnGrid = false,
  ): Promise<
    | {
        applied: AppliedGenerationReference[];
        accountedReferenceItems: GoogleFlowResultInventoryItem[];
      }
    | { stage: GoogleFlowReferenceAttachStage; observedCount?: number; diagnostic?: string }
    | { settlementReason: GoogleFlowPrecreateRefusalReason; ordinal: number }
  > {
    // Every report carries the bound the adapter is enforcing for that sub-step, so the surface
    // never has to know one (M06-1g §3).
    const report = async (
      ordinal: number,
      of: number,
      step: GoogleFlowReferenceAttachStepName,
      providerResultId?: string,
    ): Promise<void> => {
      await onProgress?.({
        ordinal,
        of,
        step,
        deadlineMilliseconds: GOOGLE_FLOW_REFERENCE_STEP_TIMEOUT_MILLISECONDS[step],
        ...(providerResultId ? { providerResultId } : {}),
      });
    };
    const refuseSettlement = async (
      reason: GoogleFlowPrecreateRefusalReason,
      ordinal: number,
    ): Promise<{ settlementReason: GoogleFlowPrecreateRefusalReason; ordinal: number }> => {
      await this.captureLabeledSmokeEvidence(
        page,
        `compose_reference_${String(ordinal)}_refused_${reason}`,
      ).catch(() => undefined);
      return { settlementReason: reason, ordinal };
    };
    const refuse = async (
      stage: GoogleFlowReferenceAttachStage,
      ordinal: number,
      observedCount?: number,
      diagnostic?: string,
    ): Promise<{
      stage: GoogleFlowReferenceAttachStage;
      observedCount?: number;
      diagnostic?: string;
    }> => {
      // The surface as it stood at the moment it gave up, not merely a message. The next hang has to
      // be diagnosable from this directory alone.
      await this.captureLabeledSmokeEvidence(
        page,
        `compose_reference_${String(ordinal)}_refused_${stage}`,
      ).catch(() => undefined);
      return {
        stage,
        ...(observedCount === undefined ? {} : { observedCount }),
        ...(diagnostic === undefined ? {} : { diagnostic }),
      };
    };
    const prompt = await this.exactPrompt(page);
    if (!prompt) return refuse('composer_missing', 0);
    // The composer must start clean. A leftover chip would make the per-reference delta pass while
    // the finished composer carried more references than the approval named, and a run that
    // generates from two references when one was approved is not the run that was approved.
    const initial = await this.composerAttachmentSnapshot(prompt);
    if (initial.ingredientCount !== 0) return refuse('composer_not_empty', 0);
    if (references.length > 0) {
      await report(0, references.length, 'composer_ready');
      await this.captureLabeledSmokeEvidence(page, 'compose_reference_composer_ready');
    }
    const applied: AppliedGenerationReference[] = [];
    const accountedReferenceItems: GoogleFlowResultInventoryItem[] = [];
    for (const [index, reference] of references.entries()) {
      const ordinal = index + 1;
      const of = references.length;
      const deadline = Date.now() + GOOGLE_FLOW_REFERENCE_ATTACH_TIMEOUT_MILLISECONDS;
      let settlementDeadline =
        this.nowMilliseconds() + GOOGLE_FLOW_UPLOAD_VISIBLE_TIMEOUT_MILLISECONDS;
      const expired = (): boolean => Date.now() >= deadline;
      const before = await this.composerAttachmentSnapshot(prompt);
      await report(ordinal, of, 'opening_picker');
      if (!(await this.openIngredientPicker(page))) return refuse('picker_not_opened', ordinal);
      // `aria-expanded` said open; the picker's own surface has to agree before the capture below
      // may say so. An empty library reads `open_empty`, which is open.
      const picker = await this.waitForIngredientPickerState(page, isIngredientPickerOpen);
      if (!isIngredientPickerOpen(picker.state)) {
        return picker.state === 'unknown'
          ? refuse('picker_state_unknown', ordinal, undefined, pickerProbeDiagnostic(picker))
          : refuse('picker_not_opened', ordinal);
      }
      await this.captureLabeledSmokeEvidence(
        page,
        `compose_reference_${String(ordinal)}_picker_opened`,
      );
      if (expired()) return refuse('picker_not_opened', ordinal);

      // An Echoo-managed reference is uploaded from Echoo's own bytes and then attached like any
      // other library object; a provider reference is found by its exact durable identity. Both end
      // at the same verified attachment (D-112).
      await report(ordinal, of, 'file' in reference ? 'supplying_bytes' : 'choosing_source');
      const resolved =
        'file' in reference
          ? await this.uploadReferenceFile(page, reference.file, async () => {
              // This is the instant the browser accepted the bytes. It is deliberately inside the
              // upload method, before the provider-side picker identity has resolved.
              await report(ordinal, of, 'resolving_picker_identity');
              settlementDeadline =
                this.nowMilliseconds() + GOOGLE_FLOW_UPLOAD_VISIBLE_TIMEOUT_MILLISECONDS;
              await observation?.onBytesSupplied?.(ordinal);
              await this.captureLabeledSmokeEvidence(
                page,
                `compose_reference_${String(ordinal)}_bytes_supplied`,
              );
            })
          : await (async () => {
              // Scrolled until the exact identity is rendered, then acted on immediately: a locator
              // for a virtualized row is only valid while that row exists.
              let pickerKey: string;
              if ('prepared' in reference) {
                // The receipt's exact typed identity must resolve to exactly one picker entry in a
                // complete scan; a hash is never compared with managed bytes (E1 §4).
                const bridged =
                  reference.prepared.identity.kind === 'provider_uuid'
                    ? await this.gridMediaKeyForUuid(page, reference.prepared.identity.value)
                    : null;
                const all = await this.scanIngredientPicker(page);
                const match = all.exhausted
                  ? preparedPickerEntry(all.entries, reference.prepared.identity, bridged)
                  : null;
                if (!match || 'stage' in (await this.reopenIngredientPickerAtTop(page)))
                  return { stage: 'option_not_found' as const };
                pickerKey = match;
              } else pickerKey = reference.intent.providerAssetId;
              const scan = await this.scanIngredientPicker(page, { stopWhenFound: pickerKey });
              const canonicalMediaUrl = scan.entries.get(pickerKey)?.canonicalMediaUrl;
              const bound = canonicalMediaUrl
                ? this.pickerOptionByMediaToken(page, canonicalMediaUrl)
                : undefined;
              if (
                scan.foundOccurrences !== 1 ||
                !bound ||
                (await bound.count()) !== 1 ||
                !canonicalMediaUrl
              ) {
                return { stage: 'option_not_found' as const };
              }
              const observed = await observeProviderMedia(bound);
              return {
                option: bound,
                pickerIdentity: providerPickerIdentityObservation(
                  canonicalMediaUrl,
                  observed.providerMediaId,
                ),
              };
            })();
      if ('stage' in resolved) {
        await this.closeIngredientPicker(page).catch(() => undefined);
        return refuse(
          resolved.stage,
          ordinal,
          'observedCount' in resolved ? resolved.observedCount : undefined,
          'diagnostic' in resolved ? resolved.diagnostic : undefined,
        );
      }
      await observation?.onPickerIdentityResolved?.(ordinal, resolved.pickerIdentity);
      await this.captureLabeledSmokeEvidence(
        page,
        `compose_reference_${String(ordinal)}_picker_identity_resolved`,
      );
      if (expired()) return refuse('selection_not_observed', ordinal);
      await report(ordinal, of, 'confirming_chip');
      const attachment = await this.attachSelectedPickerOption(
        page,
        prompt,
        resolved.option,
        before,
        observation?.beforeChipRead ? () => observation.beforeChipRead?.(ordinal) : undefined,
      );
      if (attachment !== 'attached') {
        await this.closeIngredientPicker(page).catch(() => undefined);
        return refuse(attachment, ordinal);
      }
      await observation?.onChipConfirmed?.(ordinal);
      await this.captureLabeledSmokeEvidence(page, `compose_reference_${String(ordinal)}_attached`);
      if (settleReferencesOnGrid) {
        const providerResultId =
          'prepared' in reference
            ? preparedIdentityKey(reference.prepared.identity)
            : providerPickerGridIdentity(resolved.pickerIdentity, reference.intent.mediaType);
        const hashOnlyImage =
          !providerResultId &&
          reference.intent.mediaType === 'image' &&
          resolved.pickerIdentity.pathMediaId === null &&
          resolved.pickerIdentity.pickerDataMediaId === null;
        if (!providerResultId && !hashOnlyImage)
          return refuseSettlement('identity_not_canonicalisable', ordinal);
        const expectedIdentity =
          providerResultId ?? resolved.pickerIdentity.canonicalProviderIdentity;
        await report(ordinal, of, 'synchronizing_grid_identity');
        const onAppeared = () => report(ordinal, of, 'grid_identity_appeared', expectedIdentity);
        const settled = hashOnlyImage
          ? await this.settleCanonicalImageReference(
              page,
              resolved.pickerIdentity,
              settlementDeadline,
              onAppeared,
            )
          : await this.settleReferenceGridIdentity(
              page,
              expectedIdentity,
              settlementDeadline,
              onAppeared,
            );
        if (typeof settled === 'string') return refuseSettlement(settled, ordinal);
        // A prepared reference must settle as the receipt's own provider-typed IMAGE, exactly.
        if (
          'prepared' in reference &&
          (settled.providerResultId !== preparedIdentityKey(reference.prepared.identity) ||
            settled.providerTypedImage !== true ||
            !settled.imageReady ||
            settled.videoReady)
        )
          return refuseSettlement('identity_not_canonicalisable', ordinal);
        await report(ordinal, of, 'grid_identity_settled', settled.providerResultId);
        accountedReferenceItems.push(settled);
      }
      applied.push(
        'prepared' in reference
          ? {
              ...reference.intent,
              // The Echoo-owned managed identity the approval bound; the provider image is the
              // receipt-verified copy of exactly these bytes, selected, never uploaded here.
              providerAttachmentId: `prepared_sha256_${reference.intent.sha256}`,
            }
          : 'file' in reference
            ? {
                ...reference.intent,
                // The Echoo-owned identity, which is what the approval bound. The provider's own id
                // for the uploaded copy is a session locator and is deliberately not recorded as the
                // attachment identity (D-112).
                providerAttachmentId: `upload_sha256_${reference.intent.sha256}`,
              }
            : { ...reference.intent, providerAttachmentId: reference.intent.providerAssetId },
      );
    }
    // Exactly as many chips as the intent named — never "at least one". Screenshot evidence showed
    // two chips attached to the composer after a repeated-activation attempt, which would have
    // generated from a reference set nobody approved. This is the last gate before the quote.
    const finished = await this.composerAttachmentSnapshot(prompt);
    if (finished.ingredientCount !== references.length) {
      return refuse('chip_count_mismatch', references.length, finished.ingredientCount);
    }
    return { applied, accountedReferenceItems };
  }

  private async acquireProviderOriginal(
    page: Page,
    providerResultId: string,
    mediaType: GenerationSettings['mediaType'] = 'video',
  ): Promise<
    | {
        kind: 'acquired';
        bytes: Uint8Array;
        mimeType: 'image/png' | 'image/jpeg' | 'image/webp' | 'video/mp4' | 'video/webm';
        canonicalMediaUrl: string | null;
        /** The provider's own label for the delivery that produced these bytes. Observed, never assumed. */
        deliveryVariantLabel: string | null;
      }
    | {
        kind:
          | 'result_tile_not_rendered'
          | 'result_tile_not_found'
          | 'result_tile_ambiguous'
          | 'download_unavailable';
        reason?: string;
      }
  > {
    const unavailable = async (reason: string) => {
      await this.captureLabeledSmokeEvidence(
        page,
        'download_unavailable_' + reason.replaceAll('=', '_'),
      ).catch(() => undefined);
      await this.recordSurfaceEvidence(page, 'unresolved', false).catch(() => undefined);
      return { kind: 'download_unavailable' as const, reason };
    };
    let observedVariantLabel: string | null = null;
    const located = await this.locateProviderResultTile(page, providerResultId);
    if (located.kind !== 'found') return { kind: located.kind };
    const tile = located.tile;
    const observedMedia = await observeProviderMedia(tile);
    const rawMediaUrl = observedMedia.rawMediaUrl;
    await tile.scrollIntoViewIfNeeded().catch(() => undefined);
    await tile
      .locator(mediaType === 'image' ? 'flow-image-tile' : 'flow-video-tile')
      .first()
      .hover()
      .catch(() => undefined);
    const triggers = tile.locator('button');
    const triggerMatches: Locator[] = [];
    for (let index = 0; index < Math.min(await triggers.count(), 16); index += 1) {
      const candidate = triggers.nth(index);
      if (!(await candidate.isVisible())) continue;
      const name = normalizeFlowVisibleName(
        `${(await candidate.getAttribute('aria-label')) ?? ''} ${(await candidate.innerText()) ?? ''}`,
      );
      if (/more(?:_vert| options)?/iu.test(name)) triggerMatches.push(candidate);
    }
    if (triggerMatches.length !== 1)
      return unavailable(`trigger_count=${String(triggerMatches.length)}`);
    await triggerMatches[0]?.click();
    // Flow renders its menu asynchronously after the trigger click.
    await page
      .getByRole('menuitem')
      .filter({ hasText: /Download/u })
      .first()
      .waitFor({ state: 'visible', timeout: 5_000 })
      .catch(() => undefined);

    const menuItems = page.locator('[role="menuitem"], [role="option"]');
    const downloadMatches: Locator[] = [];
    for (let index = 0; index < Math.min(await menuItems.count(), 32); index += 1) {
      const candidate = menuItems.nth(index);
      if (!(await candidate.isVisible())) continue;
      const name = normalizeFlowVisibleName((await candidate.innerText()) ?? '');
      if (isForbiddenGoogleFlowMediaAction(name)) continue;
      if (name === 'Download' || name === 'download Download') downloadMatches.push(candidate);
    }
    if (downloadMatches.length !== 1)
      return unavailable(`menu_count=${String(downloadMatches.length)}`);
    const directDownload = page.waitForEvent('download', { timeout: 2_000 }).catch(() => null);
    await downloadMatches[0]?.click();
    let download = await directDownload;
    if (!download) {
      await page
        .getByRole('menuitem')
        .filter({ hasText: /Original/iu })
        .first()
        .waitFor({ state: 'visible', timeout: 5_000 })
        .catch(() => undefined);
      const variants = page.locator('[role="menuitem"], [role="option"]');
      const originals: Locator[] = [];
      for (let index = 0; index < Math.min(await variants.count(), 32); index += 1) {
        const candidate = variants.nth(index);
        if (!(await candidate.isVisible())) continue;
        const name = normalizeFlowVisibleName((await candidate.innerText()) ?? '');
        if (isForbiddenGoogleFlowMediaAction(name)) continue;
        if (isAllowedGoogleFlowOriginalDownload(name)) {
          originals.push(candidate);
          observedVariantLabel = name;
        }
      }
      if (originals.length !== 1) return unavailable(`variant_count=${String(originals.length)}`);
      // Flow prepares the original server-side before the download starts: ~18s for a 360p video
      // on 2026-11-13, past the old 30s bound on a loaded machine. Bounded inside the 120s step.
      const awaited = page
        .waitForEvent('download', { timeout: GOOGLE_FLOW_ORIGINAL_DOWNLOAD_WAIT_MILLISECONDS })
        .catch(() => null);
      await originals[0]?.click();
      download = await awaited;
      if (!download) return unavailable('event_timeout');
    }
    let bytes: Uint8Array;
    try {
      bytes = await downloadBytes(download);
    } catch {
      return unavailable('stream_unavailable');
    }
    const mimeType = downloadedProviderMimeType(bytes);
    if (!mimeType) return unavailable('mime_unknown');
    return {
      kind: 'acquired',
      bytes,
      mimeType,
      canonicalMediaUrl: rawMediaUrl ? canonicalizeProviderMediaUrl(rawMediaUrl) : null,
      deliveryVariantLabel: observedVariantLabel,
    };
  }

  private async locateProviderResultTile(
    page: Page,
    providerResultId: string,
  ): Promise<
    | { kind: 'found'; tile: Locator }
    | { kind: 'result_tile_not_rendered' | 'result_tile_not_found' | 'result_tile_ambiguous' }
  > {
    if (providerResultId.startsWith('fe_id_')) {
      const escaped = escapeCssAttributeValue(providerResultId);
      const legacy = page.locator(`[data-tile-id="${escaped}"]`);
      const count = await legacy.count();
      return count === 1
        ? { kind: 'found', tile: legacy }
        : { kind: count > 1 ? 'result_tile_ambiguous' : 'result_tile_not_found' };
    }
    const tiles = page.locator('flow-grid-tile-container');
    const renderedTileCount = await tiles.count();
    const readWindow = Math.min(renderedTileCount, GOOGLE_FLOW_RESULT_RENDERED_TILE_READ_LIMIT);
    const matches: Locator[] = [];
    const observations = await tiles.evaluateAll(
      readProviderMediaElements,
      GOOGLE_FLOW_RESULT_RENDERED_TILE_READ_LIMIT,
    );
    for (const [index, observed] of observations.entries()) {
      const canonical = observed.rawMediaUrl
        ? canonicalizeProviderMediaUrl(observed.rawMediaUrl)
        : null;
      const identity = providerResultIdentity({
        providerMediaId: observed.providerMediaId,
        canonicalMediaUrl: canonical,
      });
      if (identity === providerResultId) matches.push(tiles.nth(index));
    }
    if (matches.length === 1) return { kind: 'found', tile: matches[0] as Locator };
    if (matches.length > 1) return { kind: 'result_tile_ambiguous' };
    return {
      kind:
        renderedTileCount > readWindow ||
        observations.length < readWindow ||
        (await tiles.count()) !== renderedTileCount
          ? 'result_tile_not_rendered'
          : 'result_tile_not_found',
    };
  }

  private async clearSmokePrompt(
    page: Page,
    configurationId: GoogleFlowSmokeConfiguration['id'],
  ): Promise<GoogleFlowPromptClearEvidence> {
    const prompt = await this.exactPrompt(page);
    if (!prompt) throw new Error('ZERO_COST_SMOKE_PROMPT_NOT_FOUND');
    const evidence = await clearSlatePrompt(page, prompt);
    this.smokePlaceholderSupport.set(configurationId, evidence.placeholderSupported);
    return evidence;
  }

  private async typeSmokePrompt(
    page: Page,
    value: string,
  ): Promise<GoogleFlowPromptVerificationEvidence> {
    const prompt = await this.exactPrompt(page);
    if (!prompt) throw new Error('ZERO_COST_SMOKE_PROMPT_NOT_FOUND');
    const configurationId = this.activeSmokeConfigurationId;
    return typeSlatePromptOnce(
      page,
      prompt,
      value,
      configurationId ? (this.smokePlaceholderSupport.get(configurationId) ?? false) : false,
    );
  }

  private async verifySmokePrompt(
    page: Page,
    value: string,
  ): Promise<GoogleFlowPromptVerificationEvidence> {
    const prompt = await this.exactPrompt(page);
    if (!prompt) throw new Error('ZERO_COST_SMOKE_PROMPT_NOT_FOUND');
    const configurationId = this.activeSmokeConfigurationId;
    return this.observeSmokePrompt(
      prompt,
      value,
      configurationId ? (this.smokePlaceholderSupport.get(configurationId) ?? false) : false,
    );
  }

  private async countArrowForwardDescendants(submit: Locator): Promise<number> {
    const descendants = submit.locator('*');
    const total = Math.min(await descendants.count(), 32);
    let matches = 0;
    for (let index = 0; index < total; index += 1) {
      if (
        normalizeFlowVisibleName((await descendants.nth(index).textContent()) ?? '') ===
        'arrow_forward'
      ) {
        matches += 1;
      }
    }
    return matches;
  }

  private startPostCreateNetworkCapture(page: Page, startedAt: number): void {
    this.stopPostCreateNetworkCapture(page);
    const recorder = new PostCreateNetworkRecorder<Request>();
    const onRequest = (request: Request): void => {
      recorder.recordRequest(request, {
        url: request.url(),
        method: request.method(),
        relativeMilliseconds: Date.now() - startedAt,
      });
    };
    const onResponse = (response: Response): void => {
      recorder.recordResponse(response.request(), {
        status: response.status(),
        relativeMilliseconds: Date.now() - startedAt,
      });
    };
    page.on('request', onRequest);
    page.on('response', onResponse);
    this.activeNetworkCapture = { recorder, startedAt, onRequest, onResponse };
  }

  private stopPostCreateNetworkCapture(page: Page): PostCreateNetworkEvidence {
    const capture = this.activeNetworkCapture;
    if (!capture) return emptyPostCreateNetworkEvidence();
    page.off('request', capture.onRequest);
    page.off('response', capture.onResponse);
    this.activeNetworkCapture = undefined;
    return capture.recorder.snapshot();
  }

  private async configureSmokeSurface(
    page: Page,
    configuration: GoogleFlowSmokeConfiguration,
  ): Promise<
    {
      observedSettingControls: string[];
      observedModelOptions: string[];
    } & (
      | { configured: true; initialCreditLines: string[] }
      | {
          configured: false;
          refusalReason: GoogleFlowSettingsRefusalReason;
          refusal: GoogleFlowSettingsRefusal;
        }
    )
  > {
    const observedSettingControls = new Set<string>();
    const observedModelOptions = new Set<string>();
    const recordObserved = (target: Set<string>, value: string): void => {
      target.add(sanitizeCapturedString(value));
    };
    const media = configuration.mode === 'Image' ? 'image' : 'video';
    // Written before the refusal returns, with the panel still as the step left it (M06-1i §1). The
    // capture is diagnostic: a failure to write it never changes what the step returns.
    const refuse = async (
      step: GoogleFlowSettingsStep,
      reason: GoogleFlowSettingsRefusalReason,
      expected: readonly string[] = [],
      observed: string | null = null,
    ) => {
      await this.captureLabeledSmokeEvidence(page, `compose_settings_refused_${reason}`).catch(
        () => undefined,
      );
      const normalizedExpected = expected.map(normalizeFlowVisibleName);
      const refusal: GoogleFlowSettingsRefusal = {
        reason,
        step,
        expected: normalizedExpected,
        observed,
        differences:
          observed === null
            ? []
            : normalizedExpected.flatMap((candidate) => {
                const difference = firstSignatureDifference(candidate, observed);
                return difference ? [difference] : [];
              }),
      };
      return {
        configured: false as const,
        refusalReason: reason,
        refusal,
        observedSettingControls: [...observedSettingControls],
        observedModelOptions: [...observedModelOptions],
      };
    };
    const settingStep = (intended: string): 'aspect' | 'resolution' | 'duration' | 'batch' =>
      intended === configuration.batch
        ? 'batch'
        : intended === configuration.resolution
          ? 'resolution'
          : intended === configuration.duration
            ? 'duration'
            : 'aspect';
    let step: GoogleFlowSettingsStep = 'open';
    try {
      await this.openSmokeSettings(page);
      await this.captureLabeledSmokeEvidence(page, `compose_settings_${media}_open`);
      const initialPanel = await this.settingsPanel(page);
      if (!initialPanel) return await refuse(step, 'open_panel_unresolved');
      for (const option of await this.visibleSmokeOptions(page, initialPanel)) {
        recordObserved(observedSettingControls, option.visibleName);
      }

      step = 'mode';
      const mode = await this.selectExactSmokeSetting(page, configuration.mode);
      if (!mode) {
        return await refuse(
          step,
          'mode_unresolved',
          acceptedSettingNames(configuration.mode),
          await this.settingsPanelOptionNames(page),
        );
      }
      await this.openSmokeSettings(page);
      await this.captureLabeledSmokeEvidence(page, `compose_settings_${media}_mode_selected`);

      step = 'model_menu';
      const modelTrigger = await this.modelTrigger(page);
      if (!modelTrigger) return await refuse(step, 'model_trigger_unresolved');
      await modelTrigger.click();
      await this.captureLabeledSmokeEvidence(page, `compose_settings_${media}_models_open`);

      step = 'model_option';
      const modelOptions = await this.visibleSmokeModelOptions(page);
      for (const option of modelOptions) recordObserved(observedModelOptions, option.visibleName);
      const visibleModels = modelOptions.map(({ key, visibleName }) => ({ key, visibleName }));
      const selectedModel =
        configuration.mode === 'Image'
          ? resolveAuthorizedImageModel(visibleModels, configuration.model)
          : resolveAuthorizedVideoModel(visibleModels, configuration.model);
      if (!selectedModel.resolved) {
        return await refuse(
          step,
          selectedModel.reason === 'consequential_name_refused'
            ? 'model_consequential_name_refused'
            : `model_${selectedModel.reason}`,
          flowModelVisibleNames(configuration.model),
          boundedNames(visibleModels.map((option) => option.visibleName)),
        );
      }
      const modelLocator = modelOptions.find((option) => option.key === selectedModel.option.key);
      if (!modelLocator) return await refuse(step, 'model_locator_lost');
      await modelLocator.locator.click();

      step = 'model_verify';
      await this.openSmokeSettings(page);
      const verified = await this.readSmokeModel(page, configuration);
      if (verified.trigger === null) return await refuse(step, 'model_verify_trigger_unresolved');
      if (!verified.matched) {
        // What the trigger read, with its ligature, against every form that would have satisfied it.
        // Both recorded 2026-09-16 refusals stopped here and could not say what they had read.
        return await refuse(
          step,
          'model_selection_not_verified',
          flowModelVisibleNames(configuration.model),
          verified.trigger,
        );
      }
      await this.captureLabeledSmokeEvidence(page, modelEvidenceLabel(configuration));

      if (configuration.mode === 'Video') {
        step = 'reference_mode';
        if (!(await this.selectVideoMode(page, configuration.videoMode ?? 'Ingredients'))) {
          return await refuse(
            step,
            'reference_mode_unresolved',
            acceptedSettingNames(configuration.videoMode ?? 'Ingredients'),
            await this.settingsPanelOptionNames(page),
          );
        }
        await this.openSmokeSettings(page);
        await this.captureLabeledSmokeEvidence(
          page,
          'compose_settings_video_reference_mode_applied',
        );
      }

      for (const intended of [
        configuration.aspect,
        ...(configuration.resolution ? [configuration.resolution] : []),
        configuration.batch,
        ...(configuration.duration ? [configuration.duration] : []),
      ]) {
        step = settingStep(intended);
        if (!(await this.readSmokeModel(page, configuration)).matched) {
          return await refuse(
            'model_verify',
            'model_changed_by_provider',
            flowModelVisibleNames(configuration.model),
            (await this.readSmokeModel(page, configuration)).trigger,
          );
        }
        const durationState =
          step === 'duration'
            ? await this.verifyProductionDuration(page, configuration)
            : undefined;
        if (durationState?.reason === 'duration_derived_mismatch' && !durationState.matched) {
          return await refuse(
            'duration',
            'duration_derived_mismatch',
            [intended],
            durationState.observed,
          );
        }
        const selected =
          durationState?.reason === 'duration_derived_mismatch'
            ? durationState.matched
            : step === 'duration' && configuration.model === 'Omni 1.2 Flash'
              ? await this.selectSliderLength(page, configuration)
              : await this.selectExactSmokeSetting(page, intended);
        const verifiedFixedResolution =
          !selected &&
          intended === configuration.resolution &&
          intended === '720p' &&
          googleFlowSettingsSignatureHasFixedSetting(
            await this.smokeSettingsSignature(page),
            intended,
          );
        if (!selected && !verifiedFixedResolution) {
          return await refuse(
            step,
            `${step}_unresolved`,
            acceptedSettingNames(intended),
            await this.settingsPanelOptionNames(page),
          );
        }
        await this.openSmokeSettings(page);
        await this.captureLabeledSmokeEvidence(page, `compose_settings_${media}_${step}_applied`);
      }

      step = 'final';
      const finalPanel = await this.settingsPanel(page);
      if (!finalPanel) return await refuse(step, 'final_panel_unresolved');
      const finalOptions = await this.visibleSmokeOptions(page, finalPanel);
      for (const option of finalOptions)
        recordObserved(observedSettingControls, option.visibleName);
      if (
        configuration.mode === 'Video' &&
        (await this.readVideoMode(page)) !== (configuration.videoMode ?? 'Ingredients')
      ) {
        return await refuse(
          'reference_mode',
          'reference_mode_not_verified',
          acceptedSettingNames(configuration.videoMode ?? 'Ingredients'),
          await this.settingsPanelOptionNames(page),
        );
      }
      const finalModel = await this.readSmokeModel(page, configuration);
      if (!finalModel.matched) {
        return await refuse(
          'model_verify',
          'model_changed_by_provider',
          flowModelVisibleNames(configuration.model),
          finalModel.trigger,
        );
      }
      await this.captureLabeledSmokeEvidence(page, `compose_settings_final_${configuration.id}`);
      this.smokeSettingsSignatures.set(configuration.id, await this.smokeSettingsSignature(page));
      const initialCreditLines = await this.currentCreditLines(page);
      await this.closeSmokeSettings(page);
      if (
        configuration.mode === 'Video' &&
        (configuration.videoMode ?? 'Ingredients') === 'Ingredients' &&
        (await this.ingredientPickerTrigger(page).count()) !== 1
      ) {
        return await refuse('reference_mode', 'reference_mode_not_verified', [
          'one ingredient trigger',
        ]);
      }
      return {
        configured: true,
        initialCreditLines,
        observedSettingControls: [...observedSettingControls],
        observedModelOptions: [...observedModelOptions],
      };
    } catch (error) {
      // Playwright errors can embed DOM snippets and visible page text. Only source-owned refusal
      // codes may leave this adapter or reach the diagnostic journal — the sub-step that threw, and
      // the adapter's own message when it was one of ours.
      return await refuse(step, `${step}_interaction_failed`, [], settingsInteractionCause(error));
    } finally {
      await this.closeSmokeSettings(page).catch(() => undefined);
    }
  }

  /** The names of the options the open settings panel shows, bounded, for a refusal to carry. */
  private async settingsPanelOptionNames(page: Page): Promise<string | null> {
    const panel = await this.settingsPanel(page).catch(() => undefined);
    if (!panel) return null;
    const options = await this.visibleSmokeOptions(page, panel).catch(() => []);
    return boundedNames(options.map((option) => option.visibleName));
  }

  private async openSmokeSettings(page: Page): Promise<void> {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (await this.settingsPanel(page)) return;
      const control = await locateSettingsSurfaceControl(page, GOOGLE_FLOW_SETTINGS_CONTROL);
      if (!control) throw new Error('settings_control_unresolved');
      await control.click();
      if (await this.waitForSettingsPanel(page, true)) return;
    }
    throw new Error('settings_open_not_observed');
  }

  private async settingsPanel(page: Page): Promise<Locator | undefined> {
    const panels = page.locator('flow-prompt-box-settings');
    const visible: Locator[] = [];
    for (let index = 0; index < Math.min(await panels.count(), 4); index += 1) {
      const panel = panels.nth(index);
      if (await panel.isVisible()) visible.push(panel);
    }
    return visible.length === 1 ? visible[0] : undefined;
  }

  private async waitForSettingsPanel(page: Page, visible: boolean): Promise<boolean> {
    const deadline = Date.now() + 2_000;
    do {
      if (Boolean(await this.settingsPanel(page)) === visible) return true;
      await page.waitForTimeout(25);
    } while (Date.now() < deadline);
    return false;
  }

  private async smokeSettingsSignature(page: Page): Promise<string> {
    const control = await locateSettingsSurfaceControl(page, GOOGLE_FLOW_SETTINGS_CONTROL);
    if (!control) throw new Error('settings_control_unresolved');
    return normalizeFlowVisibleName((await control.innerText()).trim());
  }

  private async closeSmokeSettings(page: Page): Promise<void> {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (!(await this.settingsPanel(page))) return;
      await page.keyboard.press('Escape');
      if (await this.waitForSettingsPanel(page, false)) return;
    }
    throw new Error('settings_close_not_observed');
  }

  private async waitForExpandedState(
    page: Page,
    control: Locator,
    expected: 'true' | 'false',
  ): Promise<boolean> {
    const deadline = Date.now() + GOOGLE_FLOW_EXPANDED_STATE_TIMEOUT_MILLISECONDS;
    do {
      if ((await control.getAttribute('aria-expanded')) === expected) return true;
      await page.waitForTimeout(25);
    } while (Date.now() < deadline);
    return false;
  }

  private videoModeRadio(panel: Locator, mode: 'Frames' | 'Ingredients'): Locator {
    return panel.getByRole('radio', {
      name: mode === 'Frames' ? /^(?:\w+\s*)?Frames$/u : /^(?:chrome_extension\s*)?Ingredients$/u,
    });
  }

  private async readVideoMode(page: Page): Promise<'Frames' | 'Ingredients' | null> {
    const panel = await this.settingsPanel(page);
    if (!panel) return null;
    const frames = this.videoModeRadio(panel, 'Frames'),
      ingredients = this.videoModeRadio(panel, 'Ingredients');
    if ((await frames.count()) !== 1 || (await ingredients.count()) !== 1) return null;
    const f = await frames.getAttribute('aria-checked'),
      i = await ingredients.getAttribute('aria-checked');
    return f === 'true' && i === 'false'
      ? 'Frames'
      : i === 'true' && f === 'false'
        ? 'Ingredients'
        : null;
  }

  private async selectVideoMode(page: Page, mode: 'Frames' | 'Ingredients'): Promise<boolean> {
    const panel = await this.settingsPanel(page);
    if (!panel) return false;
    const radio = this.videoModeRadio(panel, mode);
    if ((await radio.count()) !== 1 || !(await radio.isVisible()) || (await radio.isDisabled()))
      return false;
    if ((await this.readVideoMode(page)) === mode) return true;
    await radio.click();
    const deadline = Date.now() + 2_000;
    do {
      if ((await this.readVideoMode(page)) === mode) return true;
      await page.waitForTimeout(25);
    } while (Date.now() < deadline);
    return false;
  }

  private async readLengthObservation(
    page: Page,
    configuration: GoogleFlowSmokeConfiguration,
  ): Promise<FlowLengthObservation> {
    // The model and exclusive selected mode are read before any Length value.
    const model = await this.readSmokeModel(page, configuration);
    const mode = await this.readVideoMode(page);
    const empty: FlowLengthObservation = {
      model: model.matched ? configuration.model : '',
      mode,
      modeVerified: mode !== null,
      inputType: null,
      min: null,
      max: null,
      step: null,
      value: null,
      valueText: null,
      visibleSeconds: null,
    };
    if (!model.matched || mode !== (configuration.videoMode ?? 'Ingredients')) return empty;
    const panel = await this.settingsPanel(page);
    const slider = panel?.locator('input[type=range]');
    if (!panel || !slider || (await slider.count()) !== 1 || !(await slider.isVisible()))
      return empty;
    const seconds = (await panel.innerText())
      .split(/\n/u)
      .map(normalizeFlowVisibleName)
      .filter((line) => /^\d+ Sec$/u.test(line));
    return {
      ...empty,
      inputType: await slider.getAttribute('type'),
      min: await slider.getAttribute('min'),
      max: await slider.getAttribute('max'),
      step: await slider.getAttribute('step'),
      value: await slider.inputValue(),
      valueText: await slider.getAttribute('aria-valuetext'),
      visibleSeconds: seconds.length === 1 ? (seconds[0] ?? null) : null,
    };
  }

  private async selectSliderLength(
    page: Page,
    configuration: GoogleFlowSmokeConfiguration,
  ): Promise<boolean> {
    if (!configuration.duration || !configuration.resolution) return false;
    const aspect = flowAspectRatioChipToken(configuration.aspect);
    if (!aspect) return false;
    return setFlowSliderLength(
      {
        read: () => this.readLengthObservation(page, configuration),
        press: async (key) => {
          const panel = await this.settingsPanel(page);
          if (!panel) throw new Error('settings_control_unresolved');
          const slider = panel.locator('input[type=range]');
          const before = await slider.inputValue();
          const expected = key === 'Home' ? '0' : String(Number(before) + 1);
          await slider.press(key);
          const deadline = Date.now() + 2_000;
          do {
            if (
              (await slider.inputValue()) === expected &&
              (await slider.getAttribute('aria-valuetext')) === expected
            )
              return;
            await page.waitForTimeout(25);
          } while (Date.now() < deadline);
          throw new Error('settings_control_unresolved');
        },
        readChip: async () => {
          await this.closeSmokeSettings(page);
          const chip = await this.smokeSettingsSignature(page);
          await this.openSmokeSettings(page);
          return chip;
        },
      },
      {
        model: configuration.model,
        mode: configuration.videoMode ?? 'Ingredients',
        duration: configuration.duration,
        chip: `Video · ${configuration.resolution} · ${configuration.duration} ${aspect} ${configuration.batch}`,
      },
    );
  }

  private async selectExactSmokeSetting(page: Page, intended: string): Promise<boolean> {
    const panel = await this.settingsPanel(page);
    if (!panel) return false;
    const options = await this.visibleSmokeOptions(page, panel);
    const resolved = resolveExactAllowedSetting(options, intended);
    if (!resolved.resolved) return false;
    const selected = options.find((option) => option.key === resolved.option.key);
    if (!selected || isConsequentialFlowControlName(selected.visibleName)) return false;
    const state =
      (await selected.locator.getAttribute('aria-checked')) ??
      (await selected.locator.getAttribute('aria-selected')) ??
      (await selected.locator.getAttribute('aria-pressed'));
    if (state === 'true') return true;
    await selected.locator.click();
    const deadline = Date.now() + 2_000;
    do {
      const currentPanel = await this.settingsPanel(page);
      if (!currentPanel) return false;
      const currentOptions = await this.visibleSmokeOptions(page, currentPanel);
      const current = resolveExactAllowedSetting(currentOptions, intended);
      if (current.resolved) {
        const locator = currentOptions.find((option) => option.key === current.option.key)?.locator;
        if (locator) {
          const currentState =
            (await locator.getAttribute('aria-checked')) ??
            (await locator.getAttribute('aria-selected')) ??
            (await locator.getAttribute('aria-pressed'));
          if (currentState === 'true') return true;
        }
      }
      await page.waitForTimeout(25);
    } while (Date.now() < deadline);
    return false;
  }

  /**
   * Reads the model trigger back and asks whether it names the model that was requested.
   *
   * The comparison is `flowControlNameDenotesModel`, which is the one definition of how Flow
   * decorates a model name — shared with the settings-chip signature and with both option resolvers
   * (M06-1e §1). This method used to strip the trailing ligature itself and compare against the bare
   * name, which is true of the video trigger and false of the image one: Flow renders
   * `🍌 Nano Banana 2arrow_drop_down`, so the comparison failed on every image generation the
   * product ever attempted and the session ended before it submitted anything.
   */
  private async readSmokeModel(
    page: Page,
    configuration: GoogleFlowSmokeConfiguration,
  ): Promise<{ trigger: string | null; matched: boolean }> {
    const trigger = await this.modelTrigger(page);
    if (!trigger) return { trigger: null, matched: false };
    // What was compared travels with the answer, so a refusal can say it (M06-1i §1). The
    // comparison itself is unchanged.
    const rendered = normalizeFlowVisibleName((await trigger.innerText()).trim());
    return {
      trigger: rendered,
      matched: flowControlNameDenotesModel(rendered, configuration.model),
    };
  }

  /** The exact `Model` label and its own labelled row are identity; DOM order is never consulted. */
  private async modelTrigger(page: Page): Promise<Locator | undefined> {
    const panel = await this.settingsPanel(page);
    if (!panel) return undefined;
    const candidates = panel
      .getByRole('button', { name: 'Select model family', exact: true })
      .and(panel.locator('[aria-haspopup="menu"][aria-expanded]'));
    return (await candidates.count()) === 1 ? candidates : undefined;
  }

  private async visibleSmokeOptions(
    page: Page,
    scope: Page | Locator = page,
  ): Promise<Array<VisibleOption & { locator: Locator }>> {
    const candidates = scope.locator(
      'button, [role="option"], [role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], [role="radio"], [role="switch"], [role="checkbox"], [role="tab"], [role="combobox"]',
    );
    const total = Math.min(await candidates.count(), 128);
    const options: Array<VisibleOption & { locator: Locator }> = [];
    for (let index = 0; index < total; index += 1) {
      const locator = candidates.nth(index);
      if (!(await locator.isVisible())) continue;
      const visibleName = normalizeFlowVisibleName((await locator.innerText()).trim());
      if (!visibleName) continue;
      options.push({ key: `visible_${String(index)}`, visibleName, locator });
    }
    return options;
  }

  /** Model identity is the observed option/menuitem node, never its nested duplicate button. */
  private async visibleSmokeModelOptions(
    page: Page,
  ): Promise<Array<VisibleOption & { locator: Locator }>> {
    const candidates = page.locator('[role="menuitem"], [role="option"]');
    const total = Math.min(await candidates.count(), 32);
    const options: Array<VisibleOption & { locator: Locator }> = [];
    for (let index = 0; index < total; index += 1) {
      const locator = candidates.nth(index);
      if (!(await locator.isVisible())) continue;
      const visibleName = normalizeFlowVisibleName((await locator.innerText()).trim());
      if (!visibleName || isConsequentialFlowControlName(visibleName)) continue;
      options.push({ key: `model_${String(index)}`, visibleName, locator });
    }
    return options;
  }

  private async currentCreditLines(page: Page): Promise<string[]> {
    const panel = await this.settingsPanel(page);
    if (!panel) return [];
    const candidates = panel.getByText(/Generating\s+will\s+use/iu);
    const total = Math.min(await candidates.count(), 8);
    const lines: string[] = [];
    for (let index = 0; index < total; index += 1) {
      const candidate = candidates.nth(index);
      if (await candidate.isVisible()) lines.push((await candidate.innerText()).trim());
    }
    return lines;
  }

  private async captureLabeledSmokeEvidence(page: Page, surface: string): Promise<void> {
    await this.surfaceEvidence?.record(
      this.evidenceContext(surface, 'unresolved'),
      this.evidenceProbeFor(page),
    );
  }

  /** Every capture this session writes is filed under the job that caused it, when one did. */
  private evidenceContext(
    surface: string,
    ladderOutcome: 'surface_changed' | 'unresolved',
  ): SurfaceEvidenceContext {
    return {
      provider: LIVE_PROVIDER,
      surface,
      ladderOutcome,
      ...(this.activeJobId === undefined ? {} : { jobId: this.activeJobId }),
    };
  }

  private async inspectAccountSettingsReadOnly(
    page: Page,
  ): Promise<GoogleFlowAccountSettingsObservation> {
    const empty: GoogleFlowAccountSettingsObservation = {
      opened: false,
      stoppedForUnexpectedConsequentialControl: false,
      returnSilentVideos: null,
      clearPromptOnSubmit: null,
      observedControls: [],
    };
    const trigger = page
      .getByRole('button', { name: 'settings_2 View Settings', exact: true })
      .and(page.locator('[aria-haspopup="menu"][aria-expanded]'));
    if ((await trigger.count()) !== 1) return empty;
    await trigger.click();
    try {
      if (!(await this.waitForExpandedState(page, trigger, 'true'))) return empty;
      await this.captureLabeledSmokeEvidence(page, 'account_settings_read_only');
      const menuCandidates = page.locator('[role="menu"]');
      const visibleMenus: Locator[] = [];
      const menuCount = Math.min(await menuCandidates.count(), 8);
      for (let index = 0; index < menuCount; index += 1) {
        const candidate = menuCandidates.nth(index);
        if (await candidate.isVisible()) visibleMenus.push(candidate);
      }
      const [menu] = visibleMenus;
      if (visibleMenus.length !== 1 || !menu) return { ...empty, opened: true };
      const controls = await this.visibleSmokeOptions(page, menu);
      const observedControls = controls.map((control) =>
        sanitizeCapturedString(control.visibleName),
      );
      const expected = new Set(['Return silent videos', 'Clear prompt on submit']);
      const unexpected = observedControls.some(
        (name) => !expected.has(name) && isConsequentialFlowControlName(name),
      );
      if (unexpected) {
        return {
          ...empty,
          opened: true,
          stoppedForUnexpectedConsequentialControl: true,
          observedControls,
        };
      }
      return {
        opened: true,
        stoppedForUnexpectedConsequentialControl: false,
        returnSilentVideos: await this.readOnlyControlState(menu, 'Return silent videos'),
        clearPromptOnSubmit: await this.readOnlyControlState(menu, 'Clear prompt on submit'),
        observedControls,
      };
    } finally {
      await page.keyboard.press('Escape');
    }
  }

  private async readOnlyControlState(scope: Page | Locator, name: string): Promise<string | null> {
    const roles = ['switch', 'checkbox', 'menuitemcheckbox'] as const;
    const matches: Locator[] = [];
    for (const role of roles) {
      const locator = scope.getByRole(role, { name, exact: true });
      const count = await locator.count();
      for (let index = 0; index < count; index += 1) matches.push(locator.nth(index));
    }
    if (matches.length !== 1) return null;
    const [control] = matches;
    if (!control) return null;
    const state =
      (await control.getAttribute('aria-checked')) ??
      (await control.getAttribute('aria-pressed')) ??
      (await control.getAttribute('checked')) ??
      'present_without_state';
    return ['true', 'false', 'mixed', 'present_without_state'].includes(state)
      ? state
      : 'unrecognized_state';
  }

  /** Only before typing, references, or any attribution baseline. Recovery owns no other tab. */
  private async waitForColdComposer(
    page: Page,
    url: string,
    projectId: string | null,
    needsSettings: boolean,
  ): Promise<{ field: Locator } | { refusal: LiveGenerationOutcome }> {
    const budget =
      this.options.surfaceReadyTimeoutMilliseconds ??
      GOOGLE_FLOW_SMOKE_SURFACE_READY_TIMEOUT_MILLISECONDS;
    for (let attempt = 0; attempt < 2; attempt++) {
      const project = await this.settleProjectContext(page, projectId);
      if (!project.ok)
        return {
          refusal: {
            kind: 'project_context_mismatch',
            outcome: ADAPTER_DEFINITE_FAILURE,
            reason: project.reason,
            observedProjectId: project.observedProjectId,
          },
        };
      if (await this.firstPresent(page, GOOGLE_FLOW_SURFACE.signInSelectors))
        return { refusal: { kind: 'sign_in_required', outcome: ADAPTER_DEFINITE_FAILURE } };
      const hydrated = await this.confirmHydratedProjectContext(page, projectId);
      if (!hydrated.ok)
        return {
          refusal: {
            kind: 'project_context_mismatch',
            outcome: ADAPTER_DEFINITE_FAILURE,
            reason: hydrated.reason,
            observedProjectId: hydrated.observedProjectId,
          },
        };
      const deadline = Date.now() + Math.max(1, Math.floor(budget / 2));
      let field: Locator | undefined;
      try {
        field = await this.waitForSmokePrompt(page, Math.max(1, deadline - Date.now()));
      } catch (error) {
        if (error instanceof ChromeAttachError && error.code === LIVE_SIGN_IN_REQUIRED)
          return { refusal: { kind: 'sign_in_required', outcome: ADAPTER_DEFINITE_FAILURE } };
        throw error;
      }
      let settingsReady = !needsSettings;
      if (field && needsSettings) {
        const settingsDeadline = Math.min(deadline, Date.now() + 3000);
        do {
          if (await locateSettingsSurfaceControl(page, GOOGLE_FLOW_SETTINGS_CONTROL)) {
            settingsReady = true;
            break;
          }
          await page.waitForTimeout(100);
        } while (Date.now() < settingsDeadline);
      }
      if (field && settingsReady) return { field };
      if (attempt === 0) {
        // Fresh page-session zero: no reference, prompt write, or inventory exists yet.
        await this.navigateOwnedTab(page, 'fresh', url);
        continue;
      }
      if (!field) {
        await this.recordSurfaceEvidence(page, 'surface_changed', true);
        return {
          refusal: {
            kind: 'surface_changed',
            outcome: ADAPTER_DEFINITE_FAILURE,
            missingElementKey: GOOGLE_FLOW_SURFACE.promptKey,
            accepted: false,
          },
        };
      }
      await this.captureLabeledSmokeEvidence(
        page,
        'compose_settings_refused_open_interaction_failed',
      );
      return {
        refusal: {
          kind: 'surface_changed',
          outcome: ADAPTER_DEFINITE_FAILURE,
          missingElementKey: 'flow.compose.settings:open_interaction_failed',
          accepted: false,
          settingsRefusal: {
            reason: 'open_interaction_failed',
            step: 'open',
            expected: [],
            observed: 'settings_control_unresolved',
            differences: [],
          },
        },
      };
    }
    throw new Error('COLD_COMPOSER_ATTEMPTS_EXHAUSTED');
  }

  private async waitForSmokePrompt(
    page: Page,
    timeoutMilliseconds?: number,
  ): Promise<Locator | undefined> {
    const deadline =
      Date.now() +
      (timeoutMilliseconds ??
        this.options.surfaceReadyTimeoutMilliseconds ??
        GOOGLE_FLOW_SMOKE_SURFACE_READY_TIMEOUT_MILLISECONDS);
    do {
      if (await this.firstPresent(page, GOOGLE_FLOW_SURFACE.signInSelectors)) {
        throw new ChromeAttachError(
          LIVE_SIGN_IN_REQUIRED,
          'The attached Chrome is not signed in to the Google Flow composition surface',
        );
      }
      const prompt = await this.exactPrompt(page);
      if (prompt) return prompt;
      await page.waitForTimeout(100);
    } while (Date.now() < deadline);
    return undefined;
  }

  /**
   * A live reference to every generation container the page is currently rendering.
   *
   * Taken immediately before the Create click, and never converted to a string. These handles point
   * at real DOM nodes in this page's JavaScript context, which is what makes the attribution window
   * bounded by the page session rather than merely intended to be: a reload replaces the context and
   * every handle dies with it, so there is no way to carry the baseline across one.
   */
  /**
   * The only door through which the one owned tab is navigated.
   *
   * It exists to make the page-session ordinal true rather than assumed. A `fresh` navigation opens
   * session zero; anything else advances the counter, and every inventory observation carries the
   * value, so a comparison that spans a navigation fails closed instead of quietly subtracting two
   * different vocabularies from each other.
   *
   * Nothing on the consequential path is anything but `fresh` today: the batch reconciler has no
   * reload and no navigation, which is the correction this milestone is about. The parameter is
   * here so that a future caller that wants one has to say so.
   */
  private async navigateOwnedTab(
    page: Page,
    kind: 'fresh' | 'reload',
    url: string = this.composeUrl,
  ): Promise<void> {
    this.pageSessionOrdinal = kind === 'fresh' ? 0 : this.pageSessionOrdinal + 1;
    await page.goto(url, { waitUntil: 'domcontentloaded' });
  }

  private async captureCohortBaseline(page: Page): Promise<ElementHandle[]> {
    return page.locator(GOOGLE_FLOW_BATCH_COHORT_SELECTOR).elementHandles();
  }

  /**
   * Binds the cohort: the one generation container that did not exist before Echoo clicked Create.
   *
   * MACHINE-OBSERVED, 2026-09-05: the grid is not a flat list of tiles. Every generation renders a
   * `div.batch-container` holding exactly its own outputs, and a census of one settled grid found
   * seven containers over nine rendered tiles — five holding one tile and two holding two, matching
   * the x1 and x2 generations the durable record says were run. That is a request-scoped cohort the
   * provider owns, which is what D-118 said multi-output attribution needs and what the previous
   * reading of this surface concluded did not exist.
   *
   * Three guards, and each of them refuses rather than choosing:
   *
   * - **exactly one** container is new. More than one means another generation is in this grid, and
   *   which of them is ours is not decidable.
   * - the new container holds **no more tiles than the job asked for**.
   * - the new container is **actually generating** when it is first seen. The grid is virtualised,
   *   so a pre-existing container can enter the rendered window and look new; a pre-existing one is
   *   settled, while a real cohort at bind time still carries the provider's own generating markup.
   */
  private async bindGenerationCohort(
    page: Page,
    baseline: readonly ElementHandle[],
    expectedCandidateCount: number,
  ): Promise<{ status: 'pending' | 'bound' | 'ambiguous'; cohort?: ElementHandle }> {
    const current = await page.locator(GOOGLE_FLOW_BATCH_COHORT_SELECTOR).elementHandles();
    // Node identity, decided in the page in one round trip. No id, no label, no ordering, and
    // nothing that a re-render could rewrite: either it is the same object or it is not.
    const addedIndexes = await page.evaluate(
      (input: { baseline: unknown[]; current: unknown[] }) =>
        input.current
          .map((element, index) => (input.baseline.includes(element) ? -1 : index))
          .filter((index) => index >= 0),
      { baseline: [...baseline], current },
    );
    if (addedIndexes.length === 0) return { status: 'pending' };
    if (addedIndexes.length > 1) return { status: 'ambiguous' };
    const cohort = current[addedIndexes[0] as number];
    if (!cohort) return { status: 'pending' };
    const shape = await cohort.evaluate(
      (element: ProbeElement, generatingTokens: string[]) => {
        const generating = new Set(generatingTokens);
        const tiles = Array.from(element.querySelectorAll('flow-grid-tile-container'));
        return {
          tileCount: tiles.length,
          generating: tiles.some((tile) =>
            [tile, ...Array.from(tile.querySelectorAll('*'))].some((node) =>
              (node.getAttribute('class') ?? '')
                .split(/\s+/u)
                .some((token) => token.length > 0 && generating.has(token)),
            ),
          ),
        };
      },
      [...GOOGLE_FLOW_GENERATING_TILE_CLASS_TOKENS],
    );
    if (shape.tileCount > expectedCandidateCount) return { status: 'ambiguous' };
    if (!shape.generating) return { status: 'pending' };
    return { status: 'bound', cohort };
  }

  /**
   * Reads the bound cohort's own candidate slots, in the provider's own order.
   *
   * The ordinal is the slot's position **inside this generation**, never a position in the grid, so
   * "output 2 of this job" survives anything the surrounding grid does. Provider copy is classified
   * inside the page and only the name of the matching shape comes back: a failure card can quote a
   * person's prompt, and this record must never carry one.
   */
  private async readCohortCandidates(cohort: ElementHandle): Promise<GoogleFlowCohortRead> {
    const raw = await cohort.evaluate(
      (element: ProbeElement, input: { policyShape: string; failureShape: string }) => {
        if (!element.isConnected) {
          return { detached: true, candidates: [] as Array<Record<string, unknown>> };
        }
        const normalize = (value: string): string => value.replace(/[\t\n\f\r ]+/gu, ' ').trim();
        const tiles = Array.from(element.querySelectorAll('flow-grid-tile-container')).slice(0, 8);
        return {
          detached: false,
          candidates: tiles.map((tile, index) => {
            const classTokens = new Set<string>();
            for (const node of [tile, ...Array.from(tile.querySelectorAll('*'))]) {
              for (const token of (node.getAttribute('class') ?? '').split(/\s+/u)) {
                if (token.length > 0) classTokens.add(token);
              }
            }
            const image = tile.querySelector('img[src]');
            const poster = tile.querySelector('video[poster]');
            const video = tile.querySelector('video[src], video source[src]');
            const text = normalize(tile.textContent ?? '');
            const percentage = tile.querySelector('[class*="loading-percentage"]');
            const hasVideoTile = tile.querySelector('flow-video-tile') !== null;
            const hasImageTile = tile.querySelector('flow-image-tile') !== null;
            return {
              ordinal: index + 1,
              classTokens: Array.from(classTokens),
              hasMedia: image !== null || poster !== null || video !== null,
              // The pre-redesign surface's own tile id, still the strongest identity where it
              // exists. The current live grid renders none, so this is normally null.
              providerTileId:
                tile.getAttribute('data-tile-id') ??
                tile.querySelector('[data-tile-id]')?.getAttribute('data-tile-id') ??
                null,
              providerMediaId:
                tile.querySelector('[data-media-id]')?.getAttribute('data-media-id') ?? null,
              rawMediaUrl:
                image?.getAttribute('src') ??
                poster?.getAttribute('poster') ??
                video?.getAttribute('src') ??
                null,
              mediaKind: hasVideoTile ? 'video' : hasImageTile ? 'image' : 'unknown',
              loadingPercentageText: percentage ? normalize(percentage.textContent ?? '') : null,
              failureCopy: new RegExp(input.policyShape, 'iu').test(text)
                ? 'policy_refusal'
                : new RegExp(input.failureShape, 'iu').test(text)
                  ? 'provider_failure'
                  : null,
            };
          }),
        };
      },
      {
        policyShape: GOOGLE_FLOW_POLICY_REFUSAL_COPY_SHAPE,
        failureShape: GOOGLE_FLOW_PROVIDER_FAILURE_COPY_SHAPE,
      },
    );
    if (raw.detached) return { kind: 'detached' };
    return {
      kind: 'read',
      candidates: raw.candidates.map((candidate): GoogleFlowCandidateObservation => {
        const providerMediaId = candidate.providerMediaId as string | null;
        const providerTileId = candidate.providerTileId as string | null;
        const rawMediaUrl = candidate.rawMediaUrl as string | null;
        const canonical = rawMediaUrl ? canonicalizeProviderMediaUrl(rawMediaUrl) : null;
        return {
          ordinal: candidate.ordinal as number,
          classTokens: candidate.classTokens as string[],
          hasMedia: candidate.hasMedia === true,
          providerResultId:
            providerTileId && isGoogleFlowProviderResultId(providerTileId)
              ? providerTileId
              : providerResultIdentity({ providerMediaId, canonicalMediaUrl: canonical }),
          ...(providerMediaId ? { providerMediaId } : {}),
          mediaKind: candidate.mediaKind as 'image' | 'video' | 'unknown',
          loadingPercent: parseGoogleFlowLoadingPercentage(
            candidate.loadingPercentageText as string | null,
          ),
          failureCopy: candidate.failureCopy as GoogleFlowFailureCopyShape | null,
        };
      }),
    };
  }

  /** Not part of attribution: it runs after it, in the same page session, and decides nothing. */
  private async readProviderReasonFragments(
    cohort: ElementHandle,
  ): Promise<Record<number, string[]>> {
    return cohort.evaluate(observeProviderReasonFragments, {
      policyShape: GOOGLE_FLOW_POLICY_REFUSAL_COPY_SHAPE,
      failureShape: GOOGLE_FLOW_PROVIDER_FAILURE_COPY_SHAPE,
    });
  }

  /**
   * Safe, uncapped grid facts for KI-194 only.
   *
   * This reader intentionally returns no URL, provider text, prompt, label, or attribute other than
   * the non-secret media UUID. Production attribution remains on `readResultInventory`; this is the
   * independent observation that reveals where a freshly uploaded image sits relative to its 256
   * tile cap.
   */
  private async readGridMediaIdObservation(page: Page): Promise<{
    tileCount: number;
    items: Array<{
      mediaId: string;
      providerIdentity: string;
      index: number;
      settled: boolean;
    }>;
  }> {
    const raw = await page
      .locator('flow-grid-tile-container')
      .evaluateAll((elements: ProbeElement[]) =>
        elements.map((element, index) => {
          const classTokens = new Set<string>();
          for (const node of [element, ...Array.from(element.querySelectorAll('*'))]) {
            for (const token of (node.getAttribute('class') ?? '').split(/\s+/u)) {
              if (token.length > 0) classTokens.add(token);
            }
          }
          return {
            index,
            mediaId:
              element.querySelector('[data-media-id]')?.getAttribute('data-media-id') ?? null,
            classTokens: Array.from(classTokens),
            hasMedia:
              element.querySelector('img[src], video[src], video source[src], video[poster]') !==
              null,
          };
        }),
      );
    const items = raw.flatMap((item) => {
      if (
        !item.mediaId ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(item.mediaId)
      ) {
        return [];
      }
      const mediaId = item.mediaId.toLowerCase();
      return [
        {
          mediaId,
          providerIdentity: providerResultIdentity({ providerMediaId: mediaId }) as string,
          index: item.index,
          settled: isSettledProviderResultTile({
            classTokens: item.classTokens,
            hasMedia: item.hasMedia,
          }),
        },
      ];
    });
    return { tileCount: raw.length, items };
  }

  /**
   * The pre-Create baseline, read once the grid's existing tiles have finished loading.
   *
   * An unsettled tile is dropped from the baseline, so a tile that is merely still loading its media
   * (slow in headless Chrome or on a loaded machine, observed live 2026-11-13: 9 of 11 tiles) would
   * reappear moments later as an unexplained addition and refuse the run. A tile that is really
   * generating stays unsettled for minutes; the bound keeps it from stalling the run.
   */
  private async readBaselineResultInventory(page: Page): Promise<GoogleFlowResultInventory> {
    const deadline = this.nowMilliseconds() + 30_000;
    for (;;) {
      const inventory = await this.readResultInventory(page);
      if (loadingResultTileCount(inventory) === 0 || this.nowMilliseconds() >= deadline) {
        return inventory;
      }
      await page.waitForTimeout(500);
    }
  }

  private async readResultInventory(page: Page): Promise<GoogleFlowResultInventory> {
    const domSnapshot = await page
      .locator('[data-tile-id], flow-grid-tile-container')
      .evaluateAll((elements: ProbeElement[]) => {
        let legacyIndex = 0;
        let currentIndex = 0;
        let overlapCount = 0;
        const entries = elements.map((element) => {
          const current = element.tagName.toLowerCase() === 'flow-grid-tile-container';
          const legacy = element.getAttribute('data-tile-id') !== null;
          if (current && legacy) overlapCount += 1;
          return current
            ? { kind: 'current' as const, index: currentIndex++ }
            : { kind: 'legacy' as const, index: legacyIndex++ };
        });
        return {
          entries,
          legacyCount: elements.filter((element) => element.getAttribute('data-tile-id') !== null)
            .length,
          renderedTileCount: elements.filter(
            (element) => element.tagName.toLowerCase() === 'flow-grid-tile-container',
          ).length,
          overlapCount,
        };
      });
    const legacyRead = await page.locator('[data-tile-id]').evaluateAll(
      (elements: ProbeElement[], limit: number) => ({
        count: elements.length,
        tiles: elements.slice(0, limit).map((element) => {
          const media = Array.from(
            element.querySelectorAll('img[src], video[src], video source[src]'),
          );
          return {
            providerResultId: element.getAttribute('data-tile-id') ?? '',
            imageReady: media.some(
              (candidate) => candidate.tagName === 'IMG' && candidate.getAttribute('src') !== null,
            ),
            videoReady: media.some(
              (candidate) =>
                (candidate.tagName === 'VIDEO' || candidate.tagName === 'SOURCE') &&
                candidate.getAttribute('src') !== null,
            ),
          };
        }),
      }),
      GOOGLE_FLOW_RESULT_RENDERED_TILE_READ_LIMIT,
    );
    const legacy = legacyRead.tiles;
    const items = new Map<string, GoogleFlowResultInventory['items'][number]>();
    const legacyOrderedIds: string[] = [];
    const currentOrderedIds: string[] = [];
    let observedRelevantCount = 0;
    let uncanonicalisableCount = 0;
    let ambiguousIdentityCount = 0;
    let unsettledRelevantCount = 0;
    for (const [index, item] of legacy.entries()) {
      const relevant = item.imageReady || item.videoReady;
      if (relevant) observedRelevantCount += 1;
      if (!isGoogleFlowProviderResultId(item.providerResultId)) {
        if (relevant) uncanonicalisableCount += 1;
        continue;
      }
      legacyOrderedIds[index] = item.providerResultId;
      const current = items.get(item.providerResultId);
      items.set(item.providerResultId, {
        providerResultId: item.providerResultId,
        imageReady: (current?.imageReady ?? false) || item.imageReady,
        videoReady: (current?.videoReady ?? false) || item.videoReady,
        settled: true,
      });
    }
    const tiles = page.locator('flow-grid-tile-container');
    const renderedTileCount = await tiles.count();
    const requestedCurrentReadWindow = Math.min(
      renderedTileCount,
      GOOGLE_FLOW_RESULT_RENDERED_TILE_READ_LIMIT,
    );
    const observedTiles = await tiles.evaluateAll(
      readProviderMediaElements,
      GOOGLE_FLOW_RESULT_RENDERED_TILE_READ_LIMIT,
    );
    let generatingCount = 0;
    const currentTileIdentities = new Set<string>();
    // The single-tile readers and this bulk pass share the same DOM inspection function.
    for (const [index, observed] of observedTiles.entries()) {
      // Counted before anything else, and counted even when the tile carries no media at all: a
      // placeholder is exactly the tile that has none, and it is the evidence that a generation is
      // in flight.
      const generating = isGeneratingProviderResultTile(observed.classTokens);
      const hasMedia = observed.rawMediaUrl !== null;
      const relevant = generating || hasMedia || observed.providerMediaId !== null;
      if (relevant) observedRelevantCount += 1;
      if (generating) generatingCount += 1;
      const canonical = observed.rawMediaUrl
        ? canonicalizeProviderMediaUrl(observed.rawMediaUrl)
        : null;
      const canonicalResultId = providerResultIdentity({
        providerMediaId: observed.providerMediaId,
        canonicalMediaUrl: canonical,
      });
      const settled = isSettledProviderResultTile({
        classTokens: observed.classTokens,
        hasMedia,
      });
      const providerResultId =
        canonicalResultId ??
        (settled && observed.providerTileId && isGoogleFlowProviderResultId(observed.providerTileId)
          ? observed.providerTileId
          : null);
      if (!providerResultId) {
        if (relevant) uncanonicalisableCount += 1;
        if (generating) unsettledRelevantCount += 1;
        continue;
      }
      if (currentTileIdentities.has(providerResultId)) ambiguousIdentityCount += 1;
      currentTileIdentities.add(providerResultId);
      if (settled) currentOrderedIds[index] = providerResultId;
      if (!settled) unsettledRelevantCount += 1;
      const current = items.get(providerResultId);
      items.set(providerResultId, {
        providerResultId,
        imageReady: (current?.imageReady ?? false) || observed.mediaKind === 'image',
        videoReady: (current?.videoReady ?? false) || observed.mediaKind === 'video',
        // A tile is reachable under one identity per read, so this OR merges the legacy and current
        // readers; it is not a way for an unsettled tile to become settled.
        settled: (current?.settled ?? false) || settled,
        ...(settled && observed.providerTypedImage ? { providerTypedImage: true as const } : {}),
        ...(observed.providerMediaId ? { providerMediaId: observed.providerMediaId } : {}),
      });
    }
    const orderedIds = domSnapshot.entries
      .map((slot) =>
        slot.kind === 'legacy' ? legacyOrderedIds[slot.index] : currentOrderedIds[slot.index],
      )
      .filter((id): id is string => id !== undefined);
    return {
      // Which page session this observation belongs to. Only a reload advances it, and a reload
      // makes this observation incomparable with every observation taken before it.
      pageSessionOrdinal: this.pageSessionOrdinal,
      // Presentation order is retained only as raw observation. Reconciliation and persistence
      // sort the new provider identities before assigning output #1..N, so DOM/latest-result order
      // can never become ownership evidence.
      items: [...items.values()],
      orderedIds,
      legacyTileCount: legacyRead.count,
      renderedTileCount,
      readWindow: legacy.length + observedTiles.length,
      readComplete:
        legacyRead.count < GOOGLE_FLOW_RESULT_RENDERED_TILE_READ_LIMIT &&
        renderedTileCount < GOOGLE_FLOW_RESULT_RENDERED_TILE_READ_LIMIT &&
        legacyRead.count === legacy.length &&
        renderedTileCount === requestedCurrentReadWindow &&
        observedTiles.length === requestedCurrentReadWindow &&
        domSnapshot.legacyCount === legacyRead.count &&
        domSnapshot.renderedTileCount === renderedTileCount &&
        domSnapshot.entries.length ===
          domSnapshot.legacyCount + domSnapshot.renderedTileCount - domSnapshot.overlapCount &&
        (await tiles.count()) === renderedTileCount &&
        (await page.locator('[data-tile-id]').count()) === legacyRead.count,
      // M04 §25/§26 observed virtualized result tiles leaving the DOM while a new batch entered.
      // This reader has no provider-authored total/range signal and never claims full coverage.
      inventoryCoverage: 'window_or_unknown',
      rejectedCount: await page.locator('[role="alert"], [data-error-code]').count(),
      generatingCount,
      readDiagnostics: {
        observedRelevantCount,
        uncanonicalisableCount,
        ambiguousIdentityCount,
        unsettledRelevantCount,
      },
    };
  }

  /**
   * The M04M zero-cost diagnostic's acceptance observation, on the same mechanism production uses.
   *
   * Deliberately the same reconciler rather than a simpler one beside it: a rehearsal that reads
   * acceptance differently from the run it rehearses is evidence about itself and nothing else
   * (ENGINEERING_STANDARDS §13.1). So this observes the same cohort, in the same page session, with
   * the same absence of a reload.
   */
  private async observeSmokeAcceptance(
    page: Page,
    baseline: GoogleFlowResultInventory,
    cohortBaseline: readonly ElementHandle[],
    startedAt: number,
    configuration: GoogleFlowSmokeConfiguration,
    onTransition: (transition: GoogleFlowLifecycleTransition) => void,
    onGridObservation?: (page: Page, phase: string) => Promise<void>,
  ): Promise<GoogleFlowSmokeAcceptance> {
    const requestedCandidateCount = Number(configuration.batch.slice(1));
    let cohort: ElementHandle | undefined;
    const lifecycleTransitions: GoogleFlowLifecycleTransition[] = [];
    const reconciliation = await reconcileGoogleFlowBatch(
      {
        bindCohort: async () => {
          if (cohort) return 'bound';
          const bound = await this.bindGenerationCohort(
            page,
            cohortBaseline,
            requestedCandidateCount,
          );
          if (bound.status === 'bound' && bound.cohort) cohort = bound.cohort;
          return bound.status;
        },
        readCohort: async () => (cohort ? this.readCohortCandidates(cohort) : { kind: 'detached' }),
        // A read-only diagnostic seam. It receives the page the reconciliation is already reading
        // and may only observe it; nothing it returns reaches the reconciliation, so it cannot
        // influence attribution, and production never supplies one.
        ...(onGridObservation
          ? { onObservation: async (): Promise<void> => onGridObservation(page, 'reconciling') }
          : {}),
        wait: (milliseconds: number) => page.waitForTimeout(milliseconds),
        now: () => Date.now(),
        onTransition: async (transition) => {
          const entry: GoogleFlowLifecycleTransition = {
            state: transition.state,
            elapsedMilliseconds: transition.elapsedMilliseconds,
          };
          lifecycleTransitions.push(entry);
          onTransition(entry);
        },
      },
      {
        requestedCandidateCount,
        acknowledgementTimeoutMilliseconds:
          GOOGLE_FLOW_SUBMISSION_ACKNOWLEDGEMENT_TIMEOUT_MILLISECONDS,
        pollIntervalMilliseconds: GOOGLE_FLOW_RECONCILIATION_POLL_INTERVAL_MILLISECONDS,
        maximumDurationMilliseconds:
          configuration.mode === 'Image'
            ? GOOGLE_FLOW_IMAGE_RECONCILIATION_MAXIMUM_MILLISECONDS
            : GOOGLE_FLOW_VIDEO_RECONCILIATION_MAXIMUM_MILLISECONDS,
      },
    );
    const providerResultIds = reconciliation.candidates
      .filter((candidate) => candidate.providerResultId !== null)
      .map((candidate) => candidate.providerResultId as string);
    const completed =
      reconciliation.outcome === 'completed' || reconciliation.outcome === 'partial_success';
    const providerLifecycle: GoogleFlowLifecycleTransition['state'] = completed
      ? 'completed'
      : reconciliation.outcome === 'failed'
        ? 'rejected'
        : 'uncertain';
    const inventoryAfter = await this.readResultInventory(page);
    const cohortIds = reconciliation.candidates
      .filter(
        (candidate) =>
          candidate.disposition === CANDIDATE_COMPLETED && candidate.providerResultId !== null,
      )
      .map((candidate) => candidate.providerResultId as string);
    const attribution = attributeGoogleFlowInventory(
      baseline,
      inventoryAfter,
      configuration.mode === 'Image' ? 'image' : 'video',
      requestedCandidateCount,
      { bound: reconciliation.cohort === 'bound', completedResultIds: cohortIds },
    );
    const windowUnprovable = attribution.kind === 'window_unprovable';
    return {
      outcome: windowUnprovable
        ? 'uncertain'
        : completed
          ? 'provider_output_observed'
          : reconciliation.outcome === 'failed'
            ? 'definite_failure'
            : 'uncertain',
      providerLifecycle,
      ...(!windowUnprovable && providerResultIds[0]
        ? { providerResultId: providerResultIds[0] }
        : {}),
      ...(!windowUnprovable && providerResultIds.length > 0 ? { providerResultIds } : {}),
      immediateAcknowledgement: reconciliation.acknowledgementMilliseconds !== null,
      generationIdAppeared: providerResultIds.length > 0,
      // True when the provider's own `data-media-id` supplied at least one identity, rather than
      // the canonicalised poster URL. MACHINE-OBSERVED: image tiles render it, video tiles do not.
      mediaIdAppeared: providerResultIds.some((identity) => identity.startsWith('flow_media_id_')),
      mediaTileAppeared: completed,
      elapsedMilliseconds: Math.max(reconciliation.elapsedMilliseconds, Date.now() - startedAt),
      acknowledgementMilliseconds: reconciliation.acknowledgementMilliseconds,
      processingMilliseconds: reconciliation.processingMilliseconds,
      // Structurally zero: the reconciliation port has no reload, so no row can ever report one.
      reloadCount: 0,
      inventoryBeforeCount: baseline.items.filter((item) => item.settled).length,
      inventoryAfterCount: inventoryAfter.items.filter((item) => item.settled).length,
      newResultCount: attribution.newResultCount,
      attributionAmbiguous:
        attribution.kind === 'ambiguous' ||
        attribution.kind === 'cross_page_session' ||
        attribution.kind === 'window_unprovable',
      lifecycleTransitions,
      network: this.stopPostCreateNetworkCapture(page),
    };
  }

  private async recordSurfaceEvidence(
    page: Page,
    ladderOutcome: 'surface_changed' | 'unresolved',
    beforeConsequentialAction: boolean,
  ): Promise<void> {
    const recorder = this.surfaceEvidence;
    if (!recorder) return;
    const probe = this.evidenceProbeFor(page);
    // Both helpers below replace `surface` with their own, so the job id is what they keep.
    const context = this.evidenceContext(LIVE_SURFACE, ladderOutcome);
    await recorder.record(context, probe);
    await captureSettingsEvidence({
      enabled: this.options.captureSettingsEvidence === true,
      descriptor: GOOGLE_FLOW_SETTINGS_CONTROL,
      context,
      recorder,
      port: {
        probe,
        locate: (descriptor) => locateSettingsControlCandidates(page, descriptor),
        pressEscape: () => page.keyboard.press('Escape'),
      },
    });
    await captureArmedComposerEvidence({
      enabled: this.options.armComposerEvidence === true && beforeConsequentialAction,
      context,
      recorder,
      port: {
        probe,
        locatePrompt: async () => {
          const prompt = await this.exactPrompt(page);
          return prompt ? { fill: (value: string) => prompt.fill(value) } : undefined;
        },
      },
    });
  }

  /** The observed prompt must be unique and match every stable attribute; there is no fallback. */
  private async exactPrompt(page: Page): Promise<Locator | undefined> {
    return locateExactSurfaceControl(page, GOOGLE_FLOW_SURFACE.promptControl);
  }

  private evidenceProbeFor(page: Page): SurfaceEvidenceProbe {
    return createAtomicSurfaceEvidenceProbe({
      pageUrl: () => page.url(),
      evaluateSnapshot: (request: InteractiveSnapshotRequest) =>
        page.evaluate(observeInteractiveElement, request),
      probeDescriptors: () => probeShippedGoogleFlowDescriptors(page),
    });
  }

  /** Acquire operation ownership; only the broker connects or disconnects Chrome. */
  private async acquireConnection(endpoint: string): Promise<CdpLease> {
    if (!this.options.cdpBroker) throw new Error('CHROME_BROKER_REQUIRED');
    return this.options.cdpBroker.acquire(endpoint);
  }

  /** Release after our page and downloads finish; other broker users keep their connection. */
  private async detach(lease: CdpLease): Promise<void> {
    await lease.release().catch(() => undefined);
  }

  /** The first selector in a short fixed list that matches, scoped to our tab and nothing else. */
  private async firstPresent(
    page: Page,
    selectors: readonly string[],
  ): Promise<Locator | undefined> {
    for (const selector of selectors) {
      const locator = page.locator(selector);
      if ((await locator.count()) >= 1) return locator.first();
    }
    return undefined;
  }

  /**
   * The bounded probe the ladder is given, plus the way back from a chosen key to an element.
   *
   * A real provider page has no attribute this adapter put there, so `elementKey` is **derived**: a
   * SHA-256 prefix over the allowlisted structural facts the observation already carries. That makes
   * it deterministic, stable across two probes of the same page, and opaque — no page text, no DOM
   * path, no browser or tab identity, nothing that could carry session content into a durable row.
   *
   * The map from key back to `Locator` lives for the length of one run and is never persisted. Every
   * locator in it is scoped to our own tab.
   */
  private probeFor(page: Page): {
    dom: DomProbe;
    locatorFor(elementKey: string): Locator | undefined;
  } {
    const located = new Map<string, Locator>();

    const observe = async (locator: Locator, limit: number): Promise<CandidateObservation[]> => {
      const total = Math.min(await locator.count(), limit);
      const observations: CandidateObservation[] = [];
      for (let index = 0; index < total; index += 1) {
        const candidate = locator.nth(index);
        const observed = await candidate.evaluate((element: ProbeElement) => {
          const attributes: Record<string, string> = {};
          for (const name of [
            'aria-label',
            'aria-labelledby',
            'aria-disabled',
            'data-testid',
            'name',
            'role',
            'type',
          ]) {
            const value = element.getAttribute(name);
            if (value !== null) attributes[name] = value;
          }
          const ancestors: string[] = [];
          for (let node = element.parentElement; node; node = node.parentElement) {
            ancestors.unshift(node.getAttribute('role') ?? node.tagName.toLowerCase());
          }
          const container = element.closest('form') ?? element.parentElement;
          const found = container?.querySelectorAll('label');
          const labels: string[] = [];
          for (let position = 0; position < (found?.length ?? 0); position += 1) {
            labels.push(found?.[position]?.textContent ?? '');
          }
          const descendantTexts = Array.from(element.querySelectorAll('*'))
            .slice(0, 16)
            .map((descendant) => (descendant.textContent ?? '').trim())
            .filter((text) => text.length > 0 && text.length <= 64);
          return {
            role:
              element.getAttribute('role') ??
              (element.tagName === 'BUTTON'
                ? 'button'
                : element.tagName === 'TEXTAREA' || element.tagName === 'INPUT'
                  ? 'textbox'
                  : element.tagName.toLowerCase()),
            accessibleName:
              element.getAttribute('aria-label') ?? (element.textContent ?? '').trim(),
            stableAttributes: attributes,
            nearbyLabels: labels,
            ancestorSignature: ancestors,
            interactionType: element.tagName === 'BUTTON' ? 'click' : 'fill',
            descendantTexts,
          };
        });
        const observation: CandidateObservation = { elementKey: derivedKey(observed), ...observed };
        // First writer wins, so two elements that describe identically resolve to one key — which
        // the ladder's ambiguity margin then refuses rather than picking by document order (D-079).
        if (!located.has(observation.elementKey)) located.set(observation.elementKey, candidate);
        observations.push(observation);
      }
      return observations;
    };

    return {
      dom: {
        probeExact: async (selector, limit) => observe(page.locator(selector), limit),
        probeDescriptor: async (_rung: LocatorRung, _descriptor, limit) =>
          // One bounded sweep of the interactive controls **in our tab**, scored by the pure
          // decider. The rung and descriptor deliberately do not narrow the query: narrowing by
          // them here would move part of the decision into this file, where it could not be tested
          // without a browser.
          observe(page.locator('button, input, select, textarea, a[href], [role]'), limit),
      },
      locatorFor: (elementKey: string) => located.get(elementKey),
    };
  }
}

/**
 * An opaque, deterministic name for one observed element.
 *
 * Derived from the allowlisted structural description and nothing else, then hashed — so it is
 * stable enough to look up within a run and carries none of the text it was derived from. Truncated
 * because this is an identifier inside one execution, not a security claim.
 */
function derivedKey(observed: Omit<CandidateObservation, 'elementKey'>): string {
  const canonical = JSON.stringify([
    observed.role,
    observed.accessibleName,
    Object.entries(observed.stableAttributes).sort(([left], [right]) => (left < right ? -1 : 1)),
    observed.nearbyLabels,
    observed.ancestorSignature,
    observed.interactionType,
    observed.descendantTexts ?? [],
  ]);
  return `el_${createHash('sha256').update(canonical, 'utf8').digest('hex').slice(0, 16)}`;
}
import type {
  RecoveredProviderOutput,
  ResultRecoveryTarget,
} from '../../../packages/contracts/src/result-recovery';
