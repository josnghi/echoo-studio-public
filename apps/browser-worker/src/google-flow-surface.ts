/**
 * Google Flow surface facts with provenance kept explicit.
 *
 * `GOOGLE_FLOW_PROMPT_CONTROL` is the structural binding observed at 10:03 on 2026-08-28;
 * `GOOGLE_FLOW_SETTINGS_CONTROL` is the dynamic-name structure observed across Video and Image
 * modes. The submit description is the unpromoted candidate observed in the armed 2026-09-01
 * capture. Nothing in this file promotes either candidate or makes it trusted:
 * `promoteLocator` requires a positive and a negative regression bound to the version being
 * promoted, and there is no code path anywhere that sets `is_last_known_good` without going through
 * it (D-079).
 *
 * ## Why the bootstrap is candidates only
 *
 * M03E's promotion rule exists so that a process which can *propose* locators can never make one
 * live. The tempting bootstrap shortcut was to write a plausible submit selector and mark it
 * last-known-good because "it is the first provider". That is precisely the exemption the rule was
 * written to refuse, so the consequential submit candidate remains unverified.
 *
 * What ships instead is a candidate whose durable row states its own provenance
 * (`LIVE_BOOTSTRAP_FIXTURE_KEY` — `bootstrap_unverified`), and a live worker that refuses to act
 * when no promoted locator exists. Promotion happens later, from observations gathered against the
 * real surface by the non-consequential readiness pass, judged by `judgeRegressionRun` from what
 * was actually selected rather than from anything a caller asserts.
 *
 * So the default state of a freshly enabled live slice is: enabled, and unable to click anything.
 * That is the correct default for a mechanism that spends money.
 */

import {
  buildStructuralFingerprint,
  LIVE_PROVIDER,
  LIVE_SURFACE,
  LIVE_TARGET_PROMPT,
  LIVE_TARGET_RESULT,
  LIVE_TARGET_SUBMIT,
  type LocatorRung,
  type PageFingerprintInput,
} from '../../../packages/contracts/src/index';
import type {
  ExactSurfaceControlDescriptor,
  SurfaceSettingsControlDescriptor,
} from './surface-evidence';

/**
 * What the registry is told the submit control is — the description resolution is judged *against*.
 *
 * It is supplied by configuration rather than read from the page, for the reason M03D gives:
 * deriving the expectation from the page would be scoring a page against itself. Every field is one
 * that survives a redesign of the presentation while the control keeps doing the same job (D-078).
 */
export const GOOGLE_FLOW_EXPECTED_SUBMIT: Omit<
  PageFingerprintInput,
  'provider' | 'surface' | 'locatorVersion'
> = {
  role: 'button',
  accessibleName: 'arrow_forwardCreate',
  stableAttributes: {},
  requiredPresentAttributes: ['aria-disabled'],
  nearbyLabels: [],
  ancestorSignature: [],
  interactionType: 'click',
};

/** M04M's independently versioned, locale-resilient identity from current live descendant evidence. */
export const GOOGLE_FLOW_EXPECTED_ICON_SUBMIT: Omit<
  PageFingerprintInput,
  'provider' | 'surface' | 'locatorVersion'
> = {
  role: 'button',
  accessibleName: '',
  stableAttributes: {},
  requiredPresentAttributes: ['aria-disabled'],
  requiredDescendantText: 'arrow_forward',
  nearbyLabels: [],
  ancestorSignature: [],
  interactionType: 'click',
};

/** The exact submit identity machine-observed on the 2026-09-03 prompt-box redesign. */
export const GOOGLE_FLOW_EXPECTED_START_SUBMIT: Omit<
  PageFingerprintInput,
  'provider' | 'surface' | 'locatorVersion'
> = {
  role: 'button',
  accessibleName: 'Start generation',
  stableAttributes: { type: 'submit' },
  nearbyLabels: [],
  ancestorSignature: [],
  interactionType: 'click',
};

export function googleFlowExpectedSubmitForVersion(
  version: number,
): Omit<PageFingerprintInput, 'provider' | 'surface' | 'locatorVersion'> {
  return version >= 21
    ? GOOGLE_FLOW_EXPECTED_START_SUBMIT
    : version >= 20
      ? GOOGLE_FLOW_EXPECTED_ICON_SUBMIT
      : GOOGLE_FLOW_EXPECTED_SUBMIT;
}

/** One rung of the bootstrap candidate. Shaped exactly like a registry row, because it becomes one. */
export type BootstrapRung = { rung: LocatorRung; value: string; fingerprint: string };

/**
 * The candidate rungs for the consequential control, strongest first (D-077).
 *
 * The `exact` rung is a selector; the `semantic` and `bounded_fallback` rungs are canonical
 * descriptors the ladder scores; the `fingerprint` rung is the structural description with the
 * accessible name omitted, which is what lets it survive the single most common provider edit.
 *
 * These values are machine-observed but remain a **candidate**. Observation is not promotion; the
 * version-bound positive and negative controls required by D-079 still have to pass separately.
 */
export function googleFlowSubmitCandidate(version: number): BootstrapRung[] {
  return submitCandidateForExpected(version, GOOGLE_FLOW_EXPECTED_SUBMIT);
}

/** New v20+ candidate; v19 continues to mean the original accessible-name identity. */
export function googleFlowIconSubmitCandidate(version: number): BootstrapRung[] {
  return submitCandidateForExpected(version, GOOGLE_FLOW_EXPECTED_ICON_SUBMIT);
}

/** v21+ candidate for the source-owned accessible name plus native submit type. */
export function googleFlowStartSubmitCandidate(version: number): BootstrapRung[] {
  return submitCandidateForExpected(version, GOOGLE_FLOW_EXPECTED_START_SUBMIT);
}

function submitCandidateForExpected(
  version: number,
  expected: Omit<PageFingerprintInput, 'provider' | 'surface' | 'locatorVersion'>,
): BootstrapRung[] {
  const descriptor = JSON.stringify({
    role: expected.role,
    accessibleName: expected.accessibleName,
    requiredPresentAttributes: expected.requiredPresentAttributes,
    ...(expected.requiredDescendantText
      ? { requiredDescendantText: expected.requiredDescendantText }
      : {}),
    interactionType: expected.interactionType,
  });
  return [
    {
      rung: 'exact',
      value: expected.requiredDescendantText
        ? 'button[aria-disabled]:has-text("arrow_forward"), [role="button"][aria-disabled]:has-text("arrow_forward")'
        : expected.stableAttributes.type === 'submit'
          ? 'button[type="submit"]'
          : 'button[aria-disabled], [role="button"][aria-disabled]',
      fingerprint: '',
    },
    { rung: 'semantic', value: descriptor, fingerprint: '' },
    {
      rung: 'fingerprint',
      value: buildStructuralFingerprint({
        provider: LIVE_PROVIDER,
        surface: LIVE_SURFACE,
        role: expected.role,
        stableAttributes: expected.stableAttributes,
        nearbyLabels: expected.nearbyLabels,
        ancestorSignature: expected.ancestorSignature,
        interactionType: expected.interactionType,
        ...(expected.requiredPresentAttributes
          ? { requiredPresentAttributes: expected.requiredPresentAttributes }
          : {}),
        ...(expected.requiredDescendantText
          ? { requiredDescendantText: expected.requiredDescendantText }
          : {}),
      }),
      fingerprint: '',
    },
    { rung: 'bounded_fallback', value: descriptor, fingerprint: `bootstrap:v${String(version)}` },
  ];
}

/**
 * The non-consequential parts of the surface, as short bounded selector lists.
 *
 * These do **not** go through the resolution ladder, and that is a deliberate asymmetry rather than
 * an oversight. The ladder exists to decide whether it is safe to touch the control that spends
 * money; §23.2's cost calculus — refusing a correct element costs a paused action, accepting a
 * wrong one costs an action against the wrong control — only applies to that control. Filling a
 * field that is not there, or failing to find a result marker, produces no side effect at all, so
 * the honest answer for these is a small list and an explicit failure when none of it matches.
 *
 * Each list is short and fixed. There is no wildcard, no "any textarea on the page", and nothing
 * that grows with the page.
 */
/**
 * Structural prompt binding observed in the 2026-09-03 live Flow redesign.
 *
 * The provider replaced Slate's `data-slate-editor` marker with the source-owned `ProseMirror`
 * class. The class is admitted as one exact token rather than treating arbitrary CSS classes as
 * stable evidence. Its visible placeholder is ordinary DOM text, which becomes the operator's own
 * prompt as soon as they type, so there remains no text fallback.
 */
export const GOOGLE_FLOW_PROMPT_CONTROL: ExactSurfaceControlDescriptor = {
  role: 'textbox',
  requiredStableAttributes: { class: 'prosemirror', contenteditable: 'true' },
};

/**
 * Provider-owned settings-name suffix observed in both the current Image composer and the earlier
 * Video composer. The prefix remains provider-controlled. The suffix is anchored, newline-free,
 * and bounded; future modes that drift from this observed shape fail closed.
 */
export const GOOGLE_FLOW_SETTINGS_ACCESSIBLE_NAME_PATTERN =
  /crop_[a-z0-9_]{1,32}x[1-9][0-9]{0,2}$/u;

/** Locates the settings control; it does not choose any desired generation setting. */
export const GOOGLE_FLOW_SETTINGS_CONTROL: SurfaceSettingsControlDescriptor = {
  role: 'button',
  accessibleName: 'Settings trigger',
};

export const GOOGLE_FLOW_SURFACE = {
  provider: LIVE_PROVIDER,
  surface: LIVE_SURFACE,
  /** Where the resolved prompt is typed. Exact observed binding; no fallback selector exists. */
  promptKey: LIVE_TARGET_PROMPT,
  promptControl: GOOGLE_FLOW_PROMPT_CONTROL,
  /** The consequential control. Resolved through the ladder, never from this list. */
  submitKey: LIVE_TARGET_SUBMIT,
  /** Provider-owned logical tile identity used for bounded before/after inventory attribution. */
  resultKey: LIVE_TARGET_RESULT,
  acceptedSelectors: ['[data-tile-id]'],
  /** The current observed provider identity. A processing value is not presumed durable. */
  resultIdAttributes: ['data-tile-id'],
  /** Media-bearing descendants that distinguish processing from completed video output. */
  mediaSelectors: ['video[src]', 'video > source[src]'],
  /** How the surface states a refusal. An observation, therefore a definite negative. */
  rejectionSelectors: ['[role="alert"]', '[data-error-code]'],
  /** How the surface asks for a sign-in rather than showing the composition form. */
  signInSelectors: ['form[action*="ServiceLogin"]', 'input[type="email"][name="identifier"]'],
} as const;

/**
 * How long the adapter waits for a person to complete an attended sign-in in the window Echoo
 * opened, before giving up without having touched anything.
 *
 * Bounded, and observable rather than timed: the wait ends the moment the composition surface
 * appears. This is the upper bound on how long that can take, not a sleep — nothing proceeds
 * because time passed.
 */
export const GOOGLE_FLOW_SIGN_IN_TIMEOUT_MILLISECONDS = 180_000;

/** Phase A: observe the current page without reload while provider acknowledgement can hydrate. */
export const GOOGLE_FLOW_SUBMISSION_ACKNOWLEDGEMENT_TIMEOUT_MILLISECONDS = 30_000;

/** One-second observation cadence; provider reload is intentionally much less frequent. */
export const GOOGLE_FLOW_RECONCILIATION_POLL_INTERVAL_MILLISECONDS = 1_000;

/** Read-only project reload cadence after Phase A. Never a submission or retry cadence. */
export const GOOGLE_FLOW_RECONCILIATION_RELOAD_INTERVAL_MILLISECONDS = 15_000;

/** Five-minute Image bound: over five times the slowest 53.9-second finalization observation. */
export const GOOGLE_FLOW_IMAGE_RECONCILIATION_MAXIMUM_MILLISECONDS = 5 * 60 * 1000;

/**
 * Eighteen-minute Video bound: below the twenty-minute durable attempt fence, leaving two minutes
 * for terminal writes. The measured Lower Priority smoke completed in 48.6 seconds; the wider bound
 * acknowledges that the provider explicitly advertises this queue as lower priority.
 */
export const GOOGLE_FLOW_VIDEO_RECONCILIATION_MAXIMUM_MILLISECONDS = 18 * 60 * 1000;
