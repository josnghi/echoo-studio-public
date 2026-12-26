import {
  ADAPTER_DEFINITE_FAILURE,
  ADAPTER_UNCERTAIN,
  type GenerationAspectRatio,
  type GenerationDuration,
  generationDurations,
} from '../../../packages/contracts/src/index';
import {
  emptyPostCreateNetworkEvidence,
  type PostCreateNetworkEvidence,
} from './post-create-network-evidence';
import type {
  GoogleFlowLifecycleTransition,
  GoogleFlowProviderLifecycle,
} from './google-flow-reconciliation';

export const GOOGLE_FLOW_ZERO_COST_SMOKE_FLAG = 'ECHOO_LIVE_ZERO_COST_SMOKE';

export const GOOGLE_FLOW_ALLOWED_SETTING_LABELS = [
  'Image',
  'Video',
  'Frames',
  'Ingredients',
  '9:16',
  '16:9',
  '4:3',
  '1:1',
  '3:4',
  '360p',
  '720p',
  ...generationDurations,
  'x1',
  'x2',
  'x3',
  'x4',
] as const;

/** Exact inner-text forms machine-observed on the 2026-09-02 Flow settings surface. */
export const GOOGLE_FLOW_OBSERVED_SETTING_VISIBLE_NAMES: Partial<
  Record<(typeof GOOGLE_FLOW_ALLOWED_SETTING_LABELS)[number], readonly string[]>
> = {
  Image: ['image Image'],
  Video: ['videocam Video'],
  // 2026-09-27 job_4003d9e687ee…, compose_settings_video_mode_selected and
  // compose_settings_final_m05_*: accessible `chrome_extensionIngredients` has this innerText.
  Ingredients: ['chrome_extension Ingredients'],
  '9:16': ['crop_9_16 9:16'],
  '16:9': ['crop_16_9 16:9'],
  '4:3': ['crop_landscape 4:3'],
  '1:1': ['crop_square 1:1'],
  '3:4': ['crop_portrait 3:4'],
  '360p': ['360p info'],
};

/**
 * The icon ligature Flow puts in front of an aspect-ratio control, per ratio (M06-1f §7).
 *
 * The settings chip spells a ratio with that ligature and no digits — `crop_16_9`, not `16:9` — so
 * anything building the expected chip text has to know which ligature goes with which ratio. It
 * used to be a two-branch conditional that answered `crop_9_16` for one ratio and `crop_16_9` for
 * everything else, which was true while the contract allowed exactly two and silently wrong the
 * moment it allowed five: a `1:1` image would have been compared against `crop_16_9` and refused
 * after the settings were already applied.
 *
 * So it is derived from the observed names above rather than written out again. A ratio the capture
 * never recorded yields `undefined`, and the caller refuses rather than guessing a ligature.
 */
export function flowAspectRatioChipToken(aspect: string): string | undefined {
  const [observed] =
    GOOGLE_FLOW_OBSERVED_SETTING_VISIBLE_NAMES[
      aspect as (typeof GOOGLE_FLOW_ALLOWED_SETTING_LABELS)[number]
    ] ?? [];
  const [token] = normalizeFlowVisibleName(observed ?? '').split(' ');
  return token && token !== aspect ? token : undefined;
}

/**
 * FLOW-MODEL-CATALOG-02: the image model menu as the Product Owner observed it on 2026-10-14.
 * `Nano Banana 2` is no longer offered and is never accepted. `Nano Banana 2 Lite` and
 * `Nano Banana 2.1` are different models, and neither ever stands in for the other.
 */
export const GOOGLE_FLOW_AUTHORIZED_IMAGE_MODELS = [
  'Nano Banana 2.1',
  'Nano Banana Pro',
  'Nano Banana 2 Lite',
] as const;

/**
 * Exact icon-prefixed model-option forms. `🍌 Nano Banana Pro` was machine-observed on 2026-09-02;
 * the other two were read from the Product Owner's screenshots of the model menu on 2026-10-14.
 */
export const GOOGLE_FLOW_OBSERVED_IMAGE_MODEL_VISIBLE_NAMES: Record<
  (typeof GOOGLE_FLOW_AUTHORIZED_IMAGE_MODELS)[number],
  readonly string[]
> = {
  'Nano Banana 2.1': ['🍌 Nano Banana 2.1'],
  'Nano Banana Pro': ['🍌 Nano Banana Pro'],
  'Nano Banana 2 Lite': ['🍌 Nano Banana 2 Lite'],
};

export const GOOGLE_FLOW_AUTHORIZED_VIDEO_MODELS = ['Omni 1.2 Flash', 'Veo 3.1 - Lite'] as const;
/** Retired names remain recognized for exact drift read-back, never for selection. */
export const GOOGLE_FLOW_OBSERVED_VIDEO_MODEL_VISIBLE_NAMES = {
  'Omni 1.2 Flash': ['volume_up Omni 1.2 Flash'],
  'Omni 1.1 Flash': ['volume_up Omni 1.1 Flash', 'volume_up Omni 1.1 Flash Leaving Dec 5'],
  // MACHINE-OBSERVED 2026-09-27 in the model menu (job_671338a6…, job_5b40c2c1…). It replaced
  // `volume_up Veo 3.1 - Lite [Lower Priority]`, which is no longer offered and is never accepted.
  'Veo 3.1 - Lite': ['volume_up Veo 3.1 - Lite'],
} as const satisfies Record<string, readonly string[]>;
export const GOOGLE_FLOW_RECOGNIZED_VIDEO_MODELS = Object.keys(
  GOOGLE_FLOW_OBSERVED_VIDEO_MODEL_VISIBLE_NAMES,
) as (keyof typeof GOOGLE_FLOW_OBSERVED_VIDEO_MODEL_VISIBLE_NAMES)[];

/* ------------------------------------------------------------------------------------------------
 * How Flow renders a model name, in one place (M06-1e §1).
 *
 * The provider does not render a model name bare. It decorates it: an icon ligature or an emoji in
 * front — `volume_up Omni 1.2 Flash`, `🍌 Nano Banana 2` — and, on the trigger button only, an
 * `arrow_drop_down` ligature behind. Which decorations appear depends on which control you are
 * reading, and every reader of a rendered model name has to know that.
 *
 * There used to be three readers and two answers. `resolveAuthorizedImageModel` knew about the
 * emoji, `expectedFlowSettingsSignatures` carried its own copy of it, and `verifySmokeModel` knew
 * only about the trailing ligature — so it stripped `arrow_drop_down` from
 * `🍌 Nano Banana 2arrow_drop_down`, compared `🍌 Nano Banana 2` against `Nano Banana 2`, and
 * refused every image generation the product has ever attempted. M06-1c corrected the settings-chip
 * reader and left this one, because they were two implementations of one idea.
 *
 * So the idea is stated once, here, and everything that reads or builds a rendered model name uses
 * it. A second `.replace()` in a second method is how this comes back a third time.
 * ---------------------------------------------------------------------------------------------- */

/** The ligature Flow appends to the model **trigger** button, and to nothing else. */
export const GOOGLE_FLOW_MODEL_TRIGGER_LIGATURE = 'arrow_drop_down';

/**
 * Every rendered form that denotes this model, bare and decorated.
 *
 * Derived from the machine-observed tables above rather than from a literal written out again, so a
 * model whose observed decoration changes is corrected in one place. The bare name is included
 * because the video trigger was observed to render it undecorated.
 */
export function flowModelVisibleNames(model: string): readonly string[] {
  const observed =
    GOOGLE_FLOW_OBSERVED_IMAGE_MODEL_VISIBLE_NAMES[
      model as (typeof GOOGLE_FLOW_AUTHORIZED_IMAGE_MODELS)[number]
    ] ??
    GOOGLE_FLOW_OBSERVED_VIDEO_MODEL_VISIBLE_NAMES[
      model as keyof typeof GOOGLE_FLOW_OBSERVED_VIDEO_MODEL_VISIBLE_NAMES
    ] ??
    [];
  return [...new Set([model, ...observed].map(normalizeFlowVisibleName))];
}

/**
 * Whether a control Flow rendered names exactly this model.
 *
 * Exact after the trailing trigger ligature is removed, never a prefix or substring match. That is
 * the whole difficulty: `🍌 Nano Banana 2 Lite` starts with `🍌 Nano Banana 2`, and a comparison
 * loose enough to accept the decoration would also accept a different, unauthorised model — which
 * is precisely the misattribution the readback exists to prevent.
 */
export function flowControlNameDenotesModel(rendered: string, model: string): boolean {
  const normalized = normalizeFlowVisibleName(
    normalizeFlowVisibleName(rendered).replace(
      new RegExp(`${GOOGLE_FLOW_MODEL_TRIGGER_LIGATURE}$`, 'u'),
      '',
    ),
  );
  return flowModelVisibleNames(model).includes(normalized);
}

/**
 * The decorated form Flow puts in the settings chip for an image model.
 *
 * The chip carries the icon but not the trigger ligature, so it is the longest observed form. A
 * model with no observed decoration falls back to its bare name rather than inventing one.
 */
export function flowChipModelName(model: string): string {
  const names = flowModelVisibleNames(model);
  return names.length > 1 ? (names[1] ?? model) : (names[0] ?? model);
}

export const GOOGLE_FLOW_IMAGE_SMOKE_PROMPT =
  'A small green pyramid centered on warm gray paper, soft studio light, no text.';
export const GOOGLE_FLOW_IMAGE_PRO_SMOKE_PROMPT =
  'A matte purple cylinder centered on pale beige paper, soft studio light, no text.';
export const GOOGLE_FLOW_VIDEO_SMOKE_PROMPT =
  'A small orange cube turns slowly on a light gray surface, static camera, no text.';

export type GoogleFlowSmokeConfiguration = {
  id: string;
  mode: 'Image' | 'Video';
  model:
    | (typeof GOOGLE_FLOW_AUTHORIZED_IMAGE_MODELS)[number]
    | (typeof GOOGLE_FLOW_AUTHORIZED_VIDEO_MODELS)[number];
  aspect: GenerationAspectRatio;
  batch: 'x1' | 'x2' | 'x3' | 'x4';
  resolution?: '360p' | '720p';
  duration?: GenerationDuration;
  /** Omitted historical configurations keep the Ingredients route. */
  videoMode?: 'Frames' | 'Ingredients';
  prompt: string;
  /**
   * Rehearse the reference path too, by attaching an asset the operator's library already holds.
   *
   * A rehearsal that does not mirror the consequential path proves nothing about that path, and the
   * paid path enumerates the provider library, attaches a reference through the provider's own
   * `Add to prompt` control, and refuses unless the composer carries exactly as many ingredient
   * chips as the intent named. Skipping that here rehearsed a different surface state than the one
   * a paid run meets. Reuse rather than upload: uploading on every rehearsal filled the operator's
   * library with identical copies of one file (KI-126, D-117).
   */
  referenceMode?: 'reuse_existing_library_asset';
};

export const GOOGLE_FLOW_ZERO_COST_SMOKE_CONFIGURATIONS: readonly GoogleFlowSmokeConfiguration[] = [
  {
    // FLOW-MODEL-CATALOG-02: `Nano Banana 2` is no longer offered; this row follows its menu
    // position to `Nano Banana 2.1`. It is zero-cost only while the quote reads 0 credits.
    id: 'm06_image_nano_banana_2_1_r1',
    mode: 'Image',
    model: 'Nano Banana 2.1',
    aspect: '9:16',
    batch: 'x1',
    prompt: GOOGLE_FLOW_IMAGE_SMOKE_PROMPT,
  },
  {
    id: 'm04final_image_nano_banana_pro_r1',
    mode: 'Image',
    model: 'Nano Banana Pro',
    aspect: '16:9',
    batch: 'x1',
    prompt: GOOGLE_FLOW_IMAGE_PRO_SMOKE_PROMPT,
  },
  {
    // FLOW-MODEL-CATALOG-01: the free Lite model this row was written for no longer exists. Its
    // renamed successor quotes credits, so this row now stops at `credit_quote_nonzero` and the
    // video zero-cost rehearsal is unavailable until Flow offers a free video model again.
    id: 'm06_video_veo_3_1_lite_r1',
    mode: 'Video',
    model: 'Veo 3.1 - Lite',
    aspect: '9:16',
    resolution: '720p',
    duration: '8s',
    batch: 'x1',
    prompt: GOOGLE_FLOW_VIDEO_SMOKE_PROMPT,
  },
] as const;

export type VisibleOption = { key: string; visibleName: string };

export type OptionResolution =
  | { resolved: true; option: VisibleOption }
  | {
      resolved: false;
      reason:
        | 'option_not_authorized'
        | 'option_not_found'
        | 'option_ambiguous'
        | 'consequential_name_refused';
    };

const CONSEQUENTIAL_CONTROL_NAME = /(?:generate|create|submit|send)/iu;
const ORDINARY_WHITESPACE = /[\t\n\f\r ]+/gu;

export function normalizeFlowVisibleName(value: string): string {
  return value.normalize('NFKC').replace(ORDINARY_WHITESPACE, ' ').trim();
}

export function isConsequentialFlowControlName(value: string): boolean {
  return CONSEQUENTIAL_CONTROL_NAME.test(normalizeFlowVisibleName(value));
}

export function resolveExactAllowedSetting(
  options: readonly VisibleOption[],
  intended: string,
): OptionResolution {
  if (!(GOOGLE_FLOW_ALLOWED_SETTING_LABELS as readonly string[]).includes(intended)) {
    return { resolved: false, reason: 'option_not_authorized' };
  }
  if (isConsequentialFlowControlName(intended)) {
    return { resolved: false, reason: 'consequential_name_refused' };
  }
  const normalized = normalizeFlowVisibleName(intended);
  const acceptedNames = new Set([
    normalized,
    ...(
      GOOGLE_FLOW_OBSERVED_SETTING_VISIBLE_NAMES[
        intended as (typeof GOOGLE_FLOW_ALLOWED_SETTING_LABELS)[number]
      ] ?? []
    ).map(normalizeFlowVisibleName),
  ]);
  const matches = options.filter((option) =>
    acceptedNames.has(normalizeFlowVisibleName(option.visibleName)),
  );
  if (matches.some((option) => isConsequentialFlowControlName(option.visibleName))) {
    return { resolved: false, reason: 'consequential_name_refused' };
  }
  if (matches.length === 0) return { resolved: false, reason: 'option_not_found' };
  if (matches.length !== 1) return { resolved: false, reason: 'option_ambiguous' };
  const [option] = matches;
  return option ? { resolved: true, option } : { resolved: false, reason: 'option_not_found' };
}

export function resolveAuthorizedImageModel(
  options: readonly VisibleOption[],
  intended: string,
): OptionResolution {
  if (!(GOOGLE_FLOW_AUTHORIZED_IMAGE_MODELS as readonly string[]).includes(intended)) {
    return { resolved: false, reason: 'option_not_authorized' };
  }
  // The same definition the trigger readback and the chip signature use (M06-1e §1).
  const matches = options.filter((option) =>
    flowControlNameDenotesModel(option.visibleName, intended),
  );
  if (matches.length === 0) return { resolved: false, reason: 'option_not_found' };
  if (matches.length !== 1) return { resolved: false, reason: 'option_ambiguous' };
  const [option] = matches;
  return option ? { resolved: true, option } : { resolved: false, reason: 'option_not_found' };
}

export function resolveAuthorizedVideoModel(
  options: readonly VisibleOption[],
  intended = 'Veo 3.1 - Lite',
): OptionResolution {
  if (!(GOOGLE_FLOW_AUTHORIZED_VIDEO_MODELS as readonly string[]).includes(intended)) {
    return { resolved: false, reason: 'option_not_authorized' };
  }
  // The same definition the trigger readback and the chip signature use (M06-1e §1).
  const matches = options.filter((option) =>
    flowControlNameDenotesModel(option.visibleName, intended),
  );
  if (matches.length === 0) return { resolved: false, reason: 'option_not_found' };
  if (matches.length !== 1) return { resolved: false, reason: 'option_ambiguous' };
  const [option] = matches;
  return option ? { resolved: true, option } : { resolved: false, reason: 'option_not_found' };
}

/**
 * Some current Flow models expose a fixed resolution in the settings trigger but no selectable
 * resolution option. Accept only an exact middle segment, never a substring or inferred default.
 */
export function googleFlowSettingsSignatureHasFixedSetting(
  signature: string,
  intended: '720p',
): boolean {
  const segments = normalizeFlowVisibleName(signature)
    .split('·')
    .map((segment) => normalizeFlowVisibleName(segment));
  return segments[0] === 'Video' && segments.includes(intended);
}

export type CreditQuoteResult =
  | { accepted: true; credits: number; normalizedLine: string }
  | {
      accepted: false;
      reason:
        | 'credit_quote_missing'
        | 'credit_quote_malformed'
        | 'credit_quote_ambiguous'
        | 'credit_quote_conflicting'
        | 'credit_quote_nonzero';
      credits?: number;
    };

export type ZeroCreditQuoteResult =
  | { accepted: true; credits: 0; normalizedLine: string }
  | Exclude<CreditQuoteResult, { accepted: true }>;

const CREDIT_PREFIX = 'Generating will use';
const CREDIT_LINE = /^Generating will use ([0-9]{1,6}) credits$/u;

/** Parses only the provider's exact bounded integer contract; it never infers cost from settings. */
export function parseCurrentGoogleFlowCreditQuote(lines: readonly string[]): ZeroCreditQuoteResult {
  const parsed = parseGoogleFlowCreditQuote(lines);
  if (!parsed.accepted) return parsed;
  if (parsed.credits === 0) return { ...parsed, credits: 0 };
  return { accepted: false, reason: 'credit_quote_nonzero', credits: parsed.credits };
}

/** Exact quote parser for an explicitly budgeted action; unlike the M04 helper, non-zero is data. */
export function parseGoogleFlowCreditQuote(lines: readonly string[]): CreditQuoteResult {
  const candidates = lines
    .map(normalizeFlowVisibleName)
    .filter((line) => line.startsWith(CREDIT_PREFIX));
  if (candidates.length === 0) return { accepted: false, reason: 'credit_quote_missing' };
  const parsed = candidates.map((line) => ({ line, match: CREDIT_LINE.exec(line) }));
  if (parsed.some((candidate) => candidate.match === null)) {
    return { accepted: false, reason: 'credit_quote_malformed' };
  }
  const credits: number[] = [];
  for (const candidate of parsed) {
    const value = candidate.match?.[1];
    if (value === undefined) return { accepted: false, reason: 'credit_quote_malformed' };
    credits.push(Number(value));
  }
  if (credits.length > 1) {
    return {
      accepted: false,
      reason: new Set(credits).size > 1 ? 'credit_quote_conflicting' : 'credit_quote_ambiguous',
    };
  }
  const [value] = credits;
  const [normalizedLine] = candidates;
  if (value === undefined || normalizedLine === undefined) {
    return { accepted: false, reason: 'credit_quote_missing' };
  }
  return { accepted: true, credits: value, normalizedLine };
}

export type GoogleFlowSmokeAcceptance = {
  outcome: 'provider_output_observed' | 'definite_failure' | 'uncertain';
  providerLifecycle: 'completed' | 'rejected' | 'uncertain';
  providerResultId?: string;
  /** Every identity this row attributed. An x2 row owns two, and neither of them is "the first". */
  providerResultIds?: string[];
  immediateAcknowledgement: boolean;
  generationIdAppeared: boolean;
  mediaIdAppeared: boolean;
  mediaTileAppeared: boolean;
  elapsedMilliseconds: number;
  acknowledgementMilliseconds: number | null;
  processingMilliseconds: number | null;
  reloadCount: number;
  inventoryBeforeCount: number;
  inventoryAfterCount: number;
  newResultCount: number;
  attributionAmbiguous: boolean;
  lifecycleTransitions: GoogleFlowLifecycleTransition[];
  network: PostCreateNetworkEvidence;
};

export type GoogleFlowPromptClearEvidence = {
  slateEditor: boolean;
  placeholderSupported: boolean;
  placeholderPresentBefore: boolean;
  placeholderPresentAfter: boolean;
  observedCharacterCount: number;
  nativeClearControlObserved: boolean;
  nativeClearClicks: number;
  verified: boolean;
};

export type GoogleFlowPromptVerificationEvidence = {
  slateEditor: boolean;
  placeholderSupported: boolean;
  placeholderPresent: boolean;
  expectedCharacterCount: number;
  observedCharacterCount: number;
  exactVisibleTextMatch: boolean;
  nonEmpty: boolean;
  verified: boolean;
};

export type GoogleFlowConfiguredSurface = {
  configured: boolean;
  refusalReason?: string;
  /** Diagnostic observation only. The action gate must ignore this and perform its own re-read. */
  initialCreditLines?: string[];
  observedSettingControls: string[];
  observedModelOptions: string[];
};

/** What the port observed while attaching the rehearsal's reference. Counts only, never content. */
export type GoogleFlowReferenceAttachEvidence = {
  attached: boolean;
  /** A closed vocabulary stage from the production attachment path, or `null` when it attached. */
  stage: string | null;
  /** Ingredient chips on the composer afterwards. Exactly one is required; "at least one" is not. */
  chipCount: number;
};

export type GoogleFlowSubmitReadiness = {
  resolved: boolean;
  /**
   * Whether the provider's own control says it will act, decided by the **same predicate the
   * consequential path uses** and supplied by the port rather than re-derived here.
   *
   * MACHINE-OBSERVED, 2026-09-05: the current submit control is a native `button[type="submit"]`
   * that carries no `aria-disabled` at all — it is `disabled` when the composer is empty and has no
   * disabled marking once a prompt is present. Production had already moved to the native/ARIA
   * enabled computation for locator versions >= 21; this rehearsal had not, so it refused at
   * `submit_not_ready_before_quote` on a surface the paid path would have submitted on.
   *
   * A rehearsal that is stricter than the consequential path proves nothing about that path, in the
   * same way a rehearsal that is laxer does not. Both now read readiness through one predicate.
   */
  ready?: boolean;
  ariaDisabled?: string;
  descendantArrowForwardIconCount?: number;
};

export type GoogleFlowZeroCostSmokePort = {
  prepareRequest(configuration: GoogleFlowSmokeConfiguration): Promise<void>;
  /** Only called for a configuration that asked for it; absent means the row rehearses no reference. */
  attachExistingReference?(
    configuration: GoogleFlowSmokeConfiguration,
  ): Promise<GoogleFlowReferenceAttachEvidence>;
  resetProviderState(configuration: GoogleFlowSmokeConfiguration): Promise<void>;
  clearPrompt(configuration: GoogleFlowSmokeConfiguration): Promise<GoogleFlowPromptClearEvidence>;
  configure(configuration: GoogleFlowSmokeConfiguration): Promise<GoogleFlowConfiguredSurface>;
  typePrompt(
    configuration: GoogleFlowSmokeConfiguration,
  ): Promise<GoogleFlowPromptVerificationEvidence>;
  verifyPrompt(
    configuration: GoogleFlowSmokeConfiguration,
  ): Promise<GoogleFlowPromptVerificationEvidence>;
  readSubmitReadiness(): Promise<GoogleFlowSubmitReadiness>;
  openCurrentSettings(): Promise<void>;
  readCurrentCreditLines(): Promise<string[]>;
  closeCurrentSettings(): Promise<void>;
  beforeConsequentialAction(
    configuration: GoogleFlowSmokeConfiguration,
    quote: { credits: 0; normalizedLine: string },
  ): Promise<void>;
  onConsequentialActionStarting(configuration: GoogleFlowSmokeConfiguration): Promise<void>;
  clickCreate(configuration: GoogleFlowSmokeConfiguration): Promise<void>;
  onCreateClicked(configuration: GoogleFlowSmokeConfiguration): Promise<void>;
  observeAcceptance(
    configuration: GoogleFlowSmokeConfiguration,
  ): Promise<GoogleFlowSmokeAcceptance>;
  observePromptDisposition(
    configuration: GoogleFlowSmokeConfiguration,
  ): Promise<'cleared' | 'retained' | 'changed'>;
  recordOutcome(
    configuration: GoogleFlowSmokeConfiguration,
    result: GoogleFlowSmokeResult,
  ): Promise<void>;
};

export type GoogleFlowSmokeResult = {
  configurationId: GoogleFlowSmokeConfiguration['id'];
  mode: GoogleFlowSmokeConfiguration['mode'];
  model: GoogleFlowSmokeConfiguration['model'];
  settings: string[];
  providerCredits: number | null;
  promptSlateEditor: boolean;
  promptClearVerified: boolean;
  nativeClearControlObserved: boolean;
  nativeClearClicks: number;
  promptTypingVerified: boolean;
  preSubmitPromptVerified: boolean;
  placeholderSupported: boolean;
  placeholderPresentBefore: boolean;
  placeholderPresentAfterClear: boolean;
  placeholderPresentAfterType: boolean;
  expectedCharacterCount: number;
  observedCharacterCount: number;
  exactVisibleTextMatch: boolean;
  clicked: boolean;
  submitArrowForwardIconObserved: boolean;
  submitAriaDisabledBeforeClick: string | null;
  immediateAcknowledgement: boolean;
  generationIdAppeared: boolean;
  mediaIdAppeared: boolean;
  mediaTileAppeared: boolean;
  acceptanceOutcome: 'provider_output_observed' | 'definite_failure' | 'uncertain' | 'refused';
  providerLifecycle: GoogleFlowProviderLifecycle | 'refused';
  providerResultId: string | null;
  attributedResultIds: string[];
  refusalReason?: string;
  elapsedMilliseconds: number;
  acknowledgementMilliseconds: number | null;
  processingMilliseconds: number | null;
  reloadCount: number;
  inventoryBeforeCount: number;
  inventoryAfterCount: number;
  newResultCount: number;
  attributionAmbiguous: boolean;
  lifecycleTransitions: GoogleFlowLifecycleTransition[];
  promptDisposition: 'cleared' | 'retained' | 'changed' | 'not_applicable';
  observedSettingControls: string[];
  observedModelOptions: string[];
  /** `null` when the row rehearses no reference; otherwise what the attachment actually observed. */
  reference: GoogleFlowReferenceAttachEvidence | null;
  network: PostCreateNetworkEvidence;
};

function configuredSettings(configuration: GoogleFlowSmokeConfiguration): string[] {
  return [
    configuration.mode,
    configuration.model,
    configuration.aspect,
    ...(configuration.resolution ? [configuration.resolution] : []),
    ...(configuration.duration ? [configuration.duration] : []),
    configuration.batch,
  ];
}

type PromptResultEvidence = Pick<
  GoogleFlowSmokeResult,
  | 'promptSlateEditor'
  | 'promptClearVerified'
  | 'nativeClearControlObserved'
  | 'nativeClearClicks'
  | 'promptTypingVerified'
  | 'preSubmitPromptVerified'
  | 'placeholderSupported'
  | 'placeholderPresentBefore'
  | 'placeholderPresentAfterClear'
  | 'placeholderPresentAfterType'
  | 'expectedCharacterCount'
  | 'observedCharacterCount'
  | 'exactVisibleTextMatch'
>;

function emptyPromptResultEvidence(
  configuration: GoogleFlowSmokeConfiguration,
): PromptResultEvidence {
  return {
    promptSlateEditor: false,
    promptClearVerified: false,
    nativeClearControlObserved: false,
    nativeClearClicks: 0,
    promptTypingVerified: false,
    preSubmitPromptVerified: false,
    placeholderSupported: false,
    placeholderPresentBefore: false,
    placeholderPresentAfterClear: false,
    placeholderPresentAfterType: false,
    expectedCharacterCount: normalizeFlowVisibleName(configuration.prompt).length,
    observedCharacterCount: 0,
    exactVisibleTextMatch: false,
  };
}

function refusedResult(
  configuration: GoogleFlowSmokeConfiguration,
  configured: GoogleFlowConfiguredSurface,
  reason: string,
  providerCredits: number | null = null,
  promptEvidence: PromptResultEvidence = emptyPromptResultEvidence(configuration),
  reference: GoogleFlowReferenceAttachEvidence | null = null,
): GoogleFlowSmokeResult {
  return {
    configurationId: configuration.id,
    mode: configuration.mode,
    model: configuration.model,
    settings: configuredSettings(configuration),
    providerCredits,
    ...promptEvidence,
    clicked: false,
    submitArrowForwardIconObserved: false,
    submitAriaDisabledBeforeClick: null,
    immediateAcknowledgement: false,
    generationIdAppeared: false,
    mediaIdAppeared: false,
    mediaTileAppeared: false,
    acceptanceOutcome: 'refused',
    providerLifecycle: 'refused',
    providerResultId: null,
    attributedResultIds: [],
    refusalReason: reason,
    elapsedMilliseconds: 0,
    acknowledgementMilliseconds: null,
    processingMilliseconds: null,
    reloadCount: 0,
    inventoryBeforeCount: 0,
    inventoryAfterCount: 0,
    newResultCount: 0,
    attributionAmbiguous: false,
    lifecycleTransitions: [],
    promptDisposition: 'not_applicable',
    observedSettingControls: configured.observedSettingControls,
    observedModelOptions: configured.observedModelOptions,
    reference: reference ?? null,
    network: emptyPostCreateNetworkEvidence(),
  };
}

/**
 * Runs the Product Owner's pre-authorized M04M diagnostic matrix. Each row is a distinct logical
 * request, so uncertainty never retries that row and does not suppress the other authorized rows.
 * Production workers retain their separate fail-closed sequence and never call this function.
 */
export async function runGoogleFlowZeroCostSmoke(
  port: GoogleFlowZeroCostSmokePort,
  configurations: readonly GoogleFlowSmokeConfiguration[] = GOOGLE_FLOW_ZERO_COST_SMOKE_CONFIGURATIONS,
): Promise<GoogleFlowSmokeResult[]> {
  const results: GoogleFlowSmokeResult[] = [];
  const clicked = new Set<GoogleFlowSmokeConfiguration['id']>();
  for (const configuration of configurations) {
    await port.prepareRequest(configuration);
    const emptyConfigured: GoogleFlowConfiguredSurface = {
      configured: false,
      observedSettingControls: [],
      observedModelOptions: [],
    };
    let promptEvidence = emptyPromptResultEvidence(configuration);
    // `@` can open Flow's mention/asset picker. Refuse before Escape, focus, clear, or typing.
    if (configuration.prompt.includes('@')) {
      const result = refusedResult(
        configuration,
        emptyConfigured,
        'prompt_at_character_refused',
        null,
        promptEvidence,
      );
      await port.recordOutcome(configuration, result);
      results.push(result);
      continue;
    }
    await port.resetProviderState(configuration);
    const cleared = await port.clearPrompt(configuration);
    promptEvidence = {
      ...promptEvidence,
      promptSlateEditor: cleared.slateEditor,
      promptClearVerified: cleared.verified,
      nativeClearControlObserved: cleared.nativeClearControlObserved,
      nativeClearClicks: cleared.nativeClearClicks,
      placeholderSupported: cleared.placeholderSupported,
      placeholderPresentBefore: cleared.placeholderPresentBefore,
      placeholderPresentAfterClear: cleared.placeholderPresentAfter,
      observedCharacterCount: cleared.observedCharacterCount,
    };
    if (!cleared.verified) {
      const result = refusedResult(
        configuration,
        emptyConfigured,
        'prompt_clear_unverified',
        null,
        promptEvidence,
      );
      await port.recordOutcome(configuration, result);
      results.push(result);
      continue;
    }
    const configured = await port.configure(configuration);
    let reference: GoogleFlowReferenceAttachEvidence | null = null;
    if (!configured.configured) {
      const result = refusedResult(
        configuration,
        configured,
        configured.refusalReason ?? 'configuration_refused',
        null,
        promptEvidence,
      );
      await port.recordOutcome(configuration, result);
      results.push(result);
      continue;
    }

    if (configuration.referenceMode === 'reuse_existing_library_asset') {
      if (!port.attachExistingReference) {
        const result = refusedResult(
          configuration,
          configured,
          'reference_attachment_unavailable',
          null,
          promptEvidence,
        );
        await port.recordOutcome(configuration, result);
        results.push(result);
        continue;
      }
      reference = await port.attachExistingReference(configuration);
      // Exactly one chip, never "at least one": a run that attaches a reference set nobody named is
      // not the run that was rehearsed (D-115).
      if (!reference.attached || reference.chipCount !== 1) {
        const result = refusedResult(
          configuration,
          configured,
          `reference_not_attached:${reference.stage ?? 'unknown'}:chips=${String(reference.chipCount)}`,
          null,
          promptEvidence,
          reference,
        );
        await port.recordOutcome(configuration, result);
        results.push(result);
        continue;
      }
    }

    const initialQuote = parseCurrentGoogleFlowCreditQuote(configured.initialCreditLines ?? []);
    if (!initialQuote.accepted) {
      const result = refusedResult(
        configuration,
        configured,
        initialQuote.reason,
        initialQuote.credits ?? null,
        promptEvidence,
        reference,
      );
      await port.recordOutcome(configuration, result);
      results.push(result);
      continue;
    }

    const typed = await port.typePrompt(configuration);
    promptEvidence = {
      ...promptEvidence,
      promptSlateEditor: promptEvidence.promptSlateEditor && typed.slateEditor,
      promptTypingVerified: typed.verified,
      placeholderSupported: promptEvidence.placeholderSupported || typed.placeholderSupported,
      placeholderPresentAfterType: typed.placeholderPresent,
      expectedCharacterCount: typed.expectedCharacterCount,
      observedCharacterCount: typed.observedCharacterCount,
      exactVisibleTextMatch: typed.exactVisibleTextMatch,
    };
    if (!typed.verified) {
      const result = refusedResult(
        configuration,
        configured,
        'prompt_type_unverified',
        0,
        promptEvidence,
        reference,
      );
      await port.recordOutcome(configuration, result);
      results.push(result);
      continue;
    }
    const initialReadiness = await port.readSubmitReadiness();
    if (!initialReadiness.resolved || initialReadiness.ready !== true) {
      const result = refusedResult(
        configuration,
        configured,
        'submit_not_ready_before_quote',
        0,
        promptEvidence,
        reference,
      );
      await port.recordOutcome(configuration, result);
      results.push(result);
      continue;
    }

    await port.openCurrentSettings();
    const quote = parseCurrentGoogleFlowCreditQuote(await port.readCurrentCreditLines());
    await port.closeCurrentSettings();
    if (!quote.accepted) {
      const result = refusedResult(
        configuration,
        configured,
        quote.reason,
        quote.credits ?? null,
        promptEvidence,
        reference,
      );
      await port.recordOutcome(configuration, result);
      results.push(result);
      continue;
    }

    const preSubmitPrompt = await port.verifyPrompt(configuration);
    promptEvidence = {
      ...promptEvidence,
      promptSlateEditor: promptEvidence.promptSlateEditor && preSubmitPrompt.slateEditor,
      preSubmitPromptVerified: preSubmitPrompt.verified,
      placeholderSupported:
        promptEvidence.placeholderSupported || preSubmitPrompt.placeholderSupported,
      placeholderPresentAfterType: preSubmitPrompt.placeholderPresent,
      expectedCharacterCount: preSubmitPrompt.expectedCharacterCount,
      observedCharacterCount: preSubmitPrompt.observedCharacterCount,
      exactVisibleTextMatch: preSubmitPrompt.exactVisibleTextMatch,
    };
    if (!preSubmitPrompt.verified) {
      const result = refusedResult(
        configuration,
        configured,
        'prompt_pre_submit_unverified',
        0,
        promptEvidence,
        reference,
      );
      await port.recordOutcome(configuration, result);
      results.push(result);
      continue;
    }

    // No setting operation exists after this point. The current control is re-resolved and its raw
    // provider readiness is re-read immediately before the durable boundary.
    const finalReadiness = await port.readSubmitReadiness();
    if (!finalReadiness.resolved || finalReadiness.ready !== true) {
      const result = refusedResult(
        configuration,
        configured,
        'submit_not_ready_after_quote',
        0,
        promptEvidence,
        reference,
      );
      await port.recordOutcome(configuration, result);
      results.push(result);
      continue;
    }

    if (clicked.has(configuration.id)) throw new Error('ZERO_COST_SMOKE_CLICK_ALREADY_ISSUED');
    clicked.add(configuration.id);
    await port.beforeConsequentialAction(configuration, quote);
    await port.onConsequentialActionStarting(configuration);

    let acceptance: GoogleFlowSmokeAcceptance;
    try {
      await port.clickCreate(configuration);
      await port.onCreateClicked(configuration);
      acceptance = await port.observeAcceptance(configuration);
    } catch {
      acceptance = {
        outcome: 'uncertain',
        providerLifecycle: 'uncertain',
        immediateAcknowledgement: false,
        generationIdAppeared: false,
        mediaIdAppeared: false,
        mediaTileAppeared: false,
        elapsedMilliseconds: 0,
        acknowledgementMilliseconds: null,
        processingMilliseconds: null,
        reloadCount: 0,
        inventoryBeforeCount: 0,
        inventoryAfterCount: 0,
        newResultCount: 0,
        attributionAmbiguous: false,
        lifecycleTransitions: [],
        network: emptyPostCreateNetworkEvidence(),
      };
    }
    const promptDisposition = await port
      .observePromptDisposition(configuration)
      .catch(() => 'changed' as const);
    const result: GoogleFlowSmokeResult = {
      configurationId: configuration.id,
      mode: configuration.mode,
      model: configuration.model,
      settings: configuredSettings(configuration),
      providerCredits: 0,
      ...promptEvidence,
      clicked: true,
      submitArrowForwardIconObserved: finalReadiness.descendantArrowForwardIconCount === 1,
      // `null` now means the attribute is absent, which is this surface's normal ready state.
      submitAriaDisabledBeforeClick: finalReadiness.ariaDisabled ?? null,
      immediateAcknowledgement: acceptance.immediateAcknowledgement,
      generationIdAppeared: acceptance.generationIdAppeared,
      mediaIdAppeared: acceptance.mediaIdAppeared,
      mediaTileAppeared: acceptance.mediaTileAppeared,
      acceptanceOutcome: acceptance.outcome,
      providerLifecycle: acceptance.providerLifecycle,
      providerResultId: acceptance.providerResultId ?? null,
      attributedResultIds: acceptance.providerResultIds ?? [],
      elapsedMilliseconds: acceptance.elapsedMilliseconds,
      acknowledgementMilliseconds: acceptance.acknowledgementMilliseconds,
      processingMilliseconds: acceptance.processingMilliseconds,
      reloadCount: acceptance.reloadCount,
      inventoryBeforeCount: acceptance.inventoryBeforeCount,
      inventoryAfterCount: acceptance.inventoryAfterCount,
      newResultCount: acceptance.newResultCount,
      attributionAmbiguous: acceptance.attributionAmbiguous,
      lifecycleTransitions: acceptance.lifecycleTransitions,
      promptDisposition,
      observedSettingControls: configured.observedSettingControls,
      observedModelOptions: configured.observedModelOptions,
      reference,
      network: acceptance.network,
    };
    await port.recordOutcome(configuration, result);
    results.push(result);
  }
  return results;
}

/** Kept exported so tests pin the architecture vocabulary used for typed refusals. */
export const GOOGLE_FLOW_SMOKE_DEFINITE_FAILURE = ADAPTER_DEFINITE_FAILURE;
export const GOOGLE_FLOW_SMOKE_UNCERTAIN = ADAPTER_UNCERTAIN;
