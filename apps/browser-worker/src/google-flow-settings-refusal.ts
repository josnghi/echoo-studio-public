/**
 * How the Google Flow settings step says why it refused (M06-1i §1, §2).
 *
 * Pure and browser-free, so the session that produces a refusal and the worker that turns it into a
 * durable failure share one vocabulary and one way of describing it, and a test reads both without a
 * browser. Nothing here decides whether a setting matched; it only reports what was compared.
 */

import { normalizeFlowVisibleName } from './google-flow-zero-cost-smoke';

/** The outcome of comparing the composer's settings chip against the requested settings. */
export type FlowSettingsReadback = {
  matched: boolean;
  /** Every normalized chip text that would satisfy this request. */
  expected: readonly string[];
  /** What the chip actually read, normalized the same way. */
  observed: string;
  /** Where each accepted form first differs from what was read; empty when the readback matched. */
  differences: readonly FlowSignatureDifference[];
};

/**
 * Where one accepted signature first parts from the observed one, in code points (M06-1i §2).
 *
 * A refusal once printed `"🍌 Nano Banana 2 crop_9_16 x1"` twice and said they differed. Rendered
 * text cannot show a non-breaking space, a variation selector or a joiner, so the diagnosis is the
 * index and the two code points — `end` where one side ran out first.
 */
export type FlowSignatureDifference = {
  index: number;
  expected: string;
  observed: string;
};

function codePointLabel(value: string | undefined): string {
  if (value === undefined) return 'end';
  return `U+${(value.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')}`;
}

/** The first code point at which two strings differ, or `undefined` when they are equal. */
export function firstSignatureDifference(
  expected: string,
  observed: string,
): FlowSignatureDifference | undefined {
  const left = Array.from(expected);
  const right = Array.from(observed);
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    if (left[index] !== right[index]) {
      return {
        index,
        expected: codePointLabel(left[index]),
        observed: codePointLabel(right[index]),
      };
    }
  }
  return undefined;
}

/**
 * Compares a settings chip against every accepted form, with **one** normalization on both sides.
 *
 * The accepted forms are built from source constants and the observed one is read from the DOM, and
 * they used to be normalized differently: the observed chip as a whole, the accepted forms only
 * part by part. The comparison itself is exact and stays exact (M06-1i §2) — what this adds is that
 * both sides pass through `normalizeFlowVisibleName` here, in one place, and that a refusal says
 * where they part.
 */
export function compareFlowSettingsSignature(
  accepted: readonly string[],
  rawObserved: string,
): FlowSettingsReadback {
  const expected = accepted.map(normalizeFlowVisibleName);
  const observed = normalizeFlowVisibleName(rawObserved);
  const matched = expected.includes(observed);
  return {
    matched,
    expected,
    observed,
    differences: matched
      ? []
      : expected.flatMap((candidate) => {
          const difference = firstSignatureDifference(candidate, observed);
          return difference ? [difference] : [];
        }),
  };
}

/** The readback as one line a durable failure can carry: both signatures and where they part. */
export function describeFlowSettingsReadback(
  readback: Pick<FlowSettingsReadback, 'expected' | 'observed' | 'differences'>,
): string {
  const requested = readback.expected.map((value) => `"${value}"`).join(' or ');
  const parts = readback.differences.map(
    (difference) =>
      `index ${String(difference.index)}: ${difference.expected} vs ${difference.observed}`,
  );
  return (
    `Requested ${requested}; the composer read "${readback.observed}"` +
    (parts.length > 0 ? `; first difference ${parts.join(' / ')}` : '')
  );
}

/* ------------------------------------------------------------------------------------------------
 * The settings step's refusal vocabulary (M06-1i §1).
 *
 * The step was the last one on the consequential path that could fail and leave nothing: its only
 * capture was written after verification passed. Twice on 2026-09-16 the evidence directory stopped
 * at `compose_settings_image_models_open`. Every reason below names the sub-step it stopped at, and
 * every one is written as `compose_settings_refused_<reason>` before the refusal returns.
 * ---------------------------------------------------------------------------------------------- */

/** The sub-steps of the settings step, in the order they run. */
export const GOOGLE_FLOW_SETTINGS_STEPS = [
  'open',
  'mode',
  'model_menu',
  'model_option',
  'model_verify',
  'reference_mode',
  'aspect',
  'resolution',
  'duration',
  'batch',
  'reference_count',
  'reference_identity',
  'final',
  'readback',
] as const;
export type GoogleFlowSettingsStep = (typeof GOOGLE_FLOW_SETTINGS_STEPS)[number];

export const GOOGLE_FLOW_SETTINGS_REFUSAL_REASONS = [
  'open_panel_unresolved',
  'mode_unresolved',
  'model_trigger_unresolved',
  'model_option_not_authorized',
  'model_option_not_found',
  'model_option_ambiguous',
  'model_consequential_name_refused',
  'model_locator_lost',
  'model_verify_trigger_unresolved',
  'model_selection_not_verified',
  'reference_mode_unresolved',
  'reference_mode_not_verified',
  'aspect_unresolved',
  'resolution_unresolved',
  'duration_unresolved',
  'batch_unresolved',
  'final_panel_unresolved',
  'readback_mismatch',
  'model_changed_by_provider',
  'duration_derived_mismatch',
  'duration_not_verified',
  'reference_count_mismatch',
  'reference_identity_changed',
  'readback_quote_changed',
  ...GOOGLE_FLOW_SETTINGS_STEPS.map((step) => `${step}_interaction_failed` as const),
] as const;
export type GoogleFlowSettingsRefusalReason = (typeof GOOGLE_FLOW_SETTINGS_REFUSAL_REASONS)[number];

/**
 * What the settings step compared when it refused. The provider's own control names and Echoo's own
 * request — never a prompt, never Product Owner content.
 */
export type GoogleFlowSettingsRefusal = {
  reason: GoogleFlowSettingsRefusalReason;
  step: GoogleFlowSettingsStep;
  /** Every rendered form that would have satisfied the step; empty where nothing was compared. */
  expected: readonly string[];
  /** What the step read instead, or `null` where it read nothing. */
  observed: string | null;
  /** Where each expected form first parts from `observed`. */
  differences: readonly FlowSignatureDifference[];
};

/** Source-owned error messages an interaction may throw; anything else is reported as unknown. */
const SETTINGS_INTERACTION_CAUSES = new Set([
  'settings_control_unresolved',
  'settings_open_not_observed',
  'settings_close_not_observed',
]);

export function settingsInteractionCause(error: unknown): string | null {
  return error instanceof Error && SETTINGS_INTERACTION_CAUSES.has(error.message)
    ? error.message
    : null;
}

/** One line a durable failure can carry; bounded, because the audit boundary truncates at 512. */
export function describeFlowSettingsRefusal(refusal: GoogleFlowSettingsRefusal): string {
  const expected =
    refusal.expected.length === 0
      ? ''
      : ` expected ${refusal.expected
          .slice(0, 4)
          .map((value) => `"${value}"`)
          .join(' or ')};`;
  const observed = refusal.observed === null ? '' : ` observed "${refusal.observed}"`;
  const differences = refusal.differences
    .slice(0, 2)
    .map(
      (difference) =>
        `index ${String(difference.index)}: ${difference.expected} vs ${difference.observed}`,
    );
  return (
    `flow.compose.settings:${refusal.reason}:${expected}${observed}` +
    (differences.length > 0 ? `; first difference ${differences.join(' / ')}` : '')
  )
    .replace(/:$/u, '')
    .slice(0, 480);
}
