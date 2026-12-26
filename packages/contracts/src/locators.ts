/**
 * The locator registry, the page fingerprint, and the bounded resolution ladder
 * (SYSTEM_ARCHITECTURE §23.1 and §23.2).
 *
 * This module imports nothing, for the same reason as `./preflight`, `./approvals`, `./revisions`,
 * `./execution`, and `./idempotency`. It matters more here than usual: every scoring and
 * tie-breaking decision lives in this file as a pure function, so the whole of "which element did we
 * choose, and were we entitled to choose it" is decidable without a browser, a database, or a clock.
 *
 * **Nothing here consults a model.** D-057 reserves AI for uncertainty and exceptional recovery; a
 * ladder that asked a model which element looked right would be the normal interaction loop asking,
 * which is precisely what that decision forbids. The functions below are total and deterministic.
 */

// ---------------------------------------------------------------- the ladder

/**
 * The escalation order from §23.1, as data.
 *
 * Each rung is strictly weaker evidence than the one above it, and that ordering is the whole
 * design: `exact` is a value someone verified against this surface, `semantic` is a description of
 * what the element *is*, `fingerprint` is a description of where it sits and what surrounds it, and
 * `bounded_fallback` is a short list of alternates someone wrote down in advance. Trying them in
 * this order means the strongest available evidence decides, and a weaker rung is only ever reached
 * because every stronger one failed — which is what makes reaching one worth recording.
 *
 * Beyond the last rung there is no fifth attempt inside this system: agent-assisted repair is a
 * separate authorized process that proposes candidates (§23.3), and below that a person.
 */
export const LOCATOR_RUNGS = ['exact', 'semantic', 'fingerprint', 'bounded_fallback'] as const;
export type LocatorRung = (typeof LOCATOR_RUNGS)[number];

/**
 * How confident resolution must be before an element may be interacted with.
 *
 * Set high on purpose. This is not a relevance score where a near miss is a reasonable answer — it
 * decides whether to click something on a page that may be about to spend the user's money. The
 * cost of refusing a correct element is a paused action a person resolves; the cost of accepting a
 * wrong one is an action taken against the wrong control, discovered afterwards.
 */
export const LOCATOR_CONFIDENCE_THRESHOLD = 0.9;

/**
 * How far clear of the runner-up the best candidate must be.
 *
 * A threshold alone does not make resolution safe. Two candidates can both score above it, and
 * picking the higher one would make the decision turn on a hair's difference — or, if they tie
 * exactly, on whichever the DOM happened to list first. Document order is not evidence about which
 * button charges the user, so a near-tie is refused rather than broken.
 */
export const LOCATOR_AMBIGUITY_MARGIN = 0.15;

/** The most candidates any rung may consider. Bounded search, never an open-ended one (§23.2). */
export const LOCATOR_MAX_CANDIDATES = 8;

// ---------------------------------------------------------------- canonicalization

/**
 * Text normalization applied to every string that enters a fingerprint.
 *
 * Unicode-normalized, whitespace-collapsed, trimmed, and lowercased. The first three remove
 * differences no human would call a difference — a non-breaking space, a line break introduced by
 * reformatting, trailing padding. Lowercasing is the deliberate one: sentence-case and title-case
 * revisions of the same label are among the most common cosmetic edits a provider makes, and a
 * fingerprint that changed for them would report drift on every copy tweak until nobody read the
 * reports.
 */
export function canonicalText(value: string): string {
  return value.normalize('NFC').replaceAll(/\s+/gu, ' ').trim().toLowerCase();
}

/**
 * The attribute names a fingerprint is allowed to see.
 *
 * An allowlist, for the reason D-069 gives: an attribute nobody anticipated must be ignored rather
 * than silently folded in. Everything here is something an author writes on purpose and keeps.
 * Deliberately absent: `id` and `class`, which build tools regenerate on every deploy; `href`,
 * `src`, and `action`, which carry resource identities including the fixture's own ephemeral port
 * (§23.2 — resource bindings are not identity); `style`; and every `data-*` attribute that is not
 * one of the stable hooks below, since a framework's `data-reactid` is noise wearing the same shape.
 */
export const FINGERPRINT_STABLE_ATTRIBUTES = [
  'aria-label',
  'aria-labelledby',
  'data-echoo-action',
  'data-echoo-field',
  'data-echoo-form',
  'data-testid',
  'name',
  'role',
  'type',
] as const;

/** Attribute names whose presence, but deliberately not value, may be part of target identity. */
export const FINGERPRINT_PRESENT_ATTRIBUTES = ['aria-disabled'] as const;

/** Keeps only allowlisted attributes, canonicalizes their values, and orders them by key. */
export function canonicalAttributes(attributes: Record<string, string>): Array<[string, string]> {
  return (FINGERPRINT_STABLE_ATTRIBUTES as readonly string[])
    .filter((name) => attributes[name] !== undefined)
    .map((name): [string, string] => [name, canonicalText(attributes[name] ?? '')])
    .sort((left, right) => (left[0] < right[0] ? -1 : 1));
}

/** Keeps only source-authorized presence constraints and orders them deterministically. */
export function canonicalPresentAttributes(attributes: readonly string[] = []): string[] {
  const allowed = new Set(FINGERPRINT_PRESENT_ATTRIBUTES as readonly string[]);
  return [...new Set(attributes.filter((name) => allowed.has(name)))].sort();
}

// ---------------------------------------------------------------- the fingerprint

/**
 * The structural description of one interaction target, from §23.2.
 *
 * Every field is something that survives a redesign of the *presentation* while the element keeps
 * doing the same job. A submit button that moves, changes colour, and gets reworded is still the
 * one control inside the composition form whose role is `button` and whose job is to submit — and
 * that is what these fields say. What is deliberately absent is everything that changes for reasons
 * unrelated to the element's job: generated ids and classes, positions, resource URLs, and anything
 * a session put on the page.
 */
export type PageFingerprintInput = {
  provider: string;
  surface: string;
  /** ARIA role, or the implicit role of the element. */
  role: string;
  /** The accessible name, as a screen reader would compute it. */
  accessibleName: string;
  /** Allowlisted attributes only; see {@link FINGERPRINT_STABLE_ATTRIBUTES}. */
  stableAttributes: Record<string, string>;
  /** Attributes that must exist, while their current value remains provider state rather than identity. */
  requiredPresentAttributes?: readonly string[];
  /** One exact normalized descendant text token required by a versioned locator identity. */
  requiredDescendantText?: string;
  /** Labels adjacent to the element. Order-insensitive: a redesign may reorder them. */
  nearbyLabels: string[];
  /** The chain of container roles this element sits inside, outermost first. */
  ancestorSignature: string[];
  /** What the adapter intends to do with it: `click`, `fill`, `read`. */
  interactionType: string;
  /** The registry version this fingerprint was captured for. */
  locatorVersion: number;
};

/**
 * A deterministic string for one interaction target. Same input, same output, on every machine.
 *
 * Built by canonicalizing every field and joining them in a fixed order, exactly as
 * `referenceFingerprint` does. `nearbyLabels` is sorted because their document order is a layout
 * decision, while `ancestorSignature` keeps its order because nesting depth is structural.
 */
export function buildPageFingerprint(input: PageFingerprintInput): string {
  const presentAttributes = canonicalPresentAttributes(input.requiredPresentAttributes);
  const parts = [
    `provider=${canonicalText(input.provider)}`,
    `surface=${canonicalText(input.surface)}`,
    `role=${canonicalText(input.role)}`,
    `name=${canonicalText(input.accessibleName)}`,
    `attrs=${canonicalAttributes(input.stableAttributes)
      .map(([key, value]) => `${key}:${value}`)
      .join(',')}`,
    ...(presentAttributes.length > 0 ? [`present=${presentAttributes.join(',')}`] : []),
    ...(input.requiredDescendantText
      ? [`descendant=${canonicalText(input.requiredDescendantText)}`]
      : []),
    `labels=${input.nearbyLabels.map(canonicalText).sort().join(',')}`,
    `ancestors=${input.ancestorSignature.map(canonicalText).join('>')}`,
    `interaction=${canonicalText(input.interactionType)}`,
    `version=${String(input.locatorVersion)}`,
  ];
  return `fp1:${parts.join('|')}`;
}

/**
 * The same description with the accessible name left out.
 *
 * This is what the `fingerprint` rung matches on, and the omission is the reason that rung exists
 * as something separate from `semantic` rather than as a longer version of it. The accessible name
 * is the single most edited thing on any provider surface — "Submit" becomes "Start generating" in
 * a copy review, and nothing about the control has changed. The semantic rung leans on that name
 * heavily and correctly; when the name moves, what is left is the element's *place and shape*: its
 * role, the stable attributes an author wrote, the container it sits in, the labels around it, and
 * what the adapter does with it. A fingerprint that also included the name would fail in exactly
 * the case it was added to survive.
 */
export function buildStructuralFingerprint(
  input: Omit<PageFingerprintInput, 'accessibleName' | 'locatorVersion'>,
): string {
  return buildPageFingerprint({
    ...input,
    accessibleName: '',
    locatorVersion: 0,
  }).replace(/^fp1:/u, 'sfp1:');
}

// ---------------------------------------------------------------- scoring

/**
 * What a probe of the live page reports about one candidate element.
 *
 * `elementKey` is the adapter's own stable name for what it found, never a browser handle, a tab
 * id, or a DOM path — those are resource bindings and never leave the browser side (§23.2).
 */
export type CandidateObservation = {
  elementKey: string;
  role: string;
  accessibleName: string;
  stableAttributes: Record<string, string>;
  nearbyLabels: string[];
  ancestorSignature: string[];
  interactionType: string;
  /** Bounded descendant text tokens observed by the adapter; never persisted as page content. */
  descendantTexts?: string[];
};

/** Hard identity constraints that are never converted into a partial-confidence score. */
export function satisfiesRequiredPresentAttributes(
  expected: Pick<PageFingerprintInput, 'requiredPresentAttributes'>,
  observed: Pick<CandidateObservation, 'stableAttributes'>,
): boolean {
  const requested = new Set(expected.requiredPresentAttributes ?? []);
  const allowed = canonicalPresentAttributes([...requested]);
  if (allowed.length !== requested.size) return false;
  return allowed.every((name) => observed.stableAttributes[name] !== undefined);
}

/** Exact observed identity used when a locator declares hard presence-constrained state. */
export function matchesObservedLocatorIdentity(
  expected: Omit<PageFingerprintInput, 'provider' | 'surface' | 'locatorVersion'>,
  observed: CandidateObservation,
): boolean {
  if (!satisfiesRequiredPresentAttributes(expected, observed)) return false;
  if (
    expected.requiredDescendantText &&
    !(observed.descendantTexts ?? []).some(
      (text) => canonicalText(text) === canonicalText(expected.requiredDescendantText ?? ''),
    )
  ) {
    return false;
  }
  if (canonicalText(expected.role) !== canonicalText(observed.role)) return false;
  if (expected.accessibleName || !expected.requiredDescendantText) {
    if (canonicalText(expected.accessibleName) !== canonicalText(observed.accessibleName))
      return false;
  }
  if (canonicalText(expected.interactionType) !== canonicalText(observed.interactionType))
    return false;
  const observedAttributes = new Map(canonicalAttributes(observed.stableAttributes));
  return canonicalAttributes(expected.stableAttributes).every(
    ([name, value]) => observedAttributes.get(name) === value,
  );
}

/**
 * How well an observed element matches what the registry says the target is.
 *
 * Weighted rather than counted: role and interaction type are near-disqualifying when wrong, since
 * an element with the wrong role is a different kind of control whatever else matches, while nearby
 * labels are the weakest signal because they belong to the layout rather than to the element. The
 * numbers are a deliberate ordering of evidence quality, not a tuned model — nothing here learns.
 */
export function scoreCandidate(
  expected: Omit<PageFingerprintInput, 'provider' | 'surface' | 'locatorVersion'>,
  observed: CandidateObservation,
): number {
  const weights = {
    role: 0.3,
    interactionType: 0.2,
    accessibleName: 0.25,
    stableAttributes: 0.15,
    ancestorSignature: 0.07,
    nearbyLabels: 0.03,
  };
  let score = 0;
  if (canonicalText(expected.role) === canonicalText(observed.role)) score += weights.role;
  if (canonicalText(expected.interactionType) === canonicalText(observed.interactionType)) {
    score += weights.interactionType;
  }
  if (canonicalText(expected.accessibleName) === canonicalText(observed.accessibleName)) {
    score += weights.accessibleName;
  }

  const expectedAttributes = canonicalAttributes(expected.stableAttributes);
  if (expectedAttributes.length > 0) {
    const observedAttributes = new Map(canonicalAttributes(observed.stableAttributes));
    const matched = expectedAttributes.filter(
      ([key, value]) => observedAttributes.get(key) === value,
    ).length;
    score += weights.stableAttributes * (matched / expectedAttributes.length);
  } else {
    score += weights.stableAttributes;
  }

  const expectedAncestors = expected.ancestorSignature.map(canonicalText).join('>');
  const observedAncestors = observed.ancestorSignature.map(canonicalText).join('>');
  if (expectedAncestors === observedAncestors) score += weights.ancestorSignature;

  const expectedLabels = new Set(expected.nearbyLabels.map(canonicalText));
  if (expectedLabels.size > 0) {
    const shared = observed.nearbyLabels
      .map(canonicalText)
      .filter((label) => expectedLabels.has(label)).length;
    score += weights.nearbyLabels * Math.min(1, shared / expectedLabels.size);
  } else {
    score += weights.nearbyLabels;
  }
  return Math.round(score * 1000) / 1000;
}

// ---------------------------------------------------------------- the ladder decision

export const LOCATOR_BELOW_THRESHOLD = 'LOCATOR_BELOW_THRESHOLD';
export const LOCATOR_AMBIGUOUS = 'LOCATOR_AMBIGUOUS';
export const LOCATOR_NO_CANDIDATES = 'LOCATOR_NO_CANDIDATES';

export type LocatorRefusalReason =
  typeof LOCATOR_BELOW_THRESHOLD | typeof LOCATOR_AMBIGUOUS | typeof LOCATOR_NO_CANDIDATES;

export type RungOutcome =
  | { resolved: true; elementKey: string; confidence: number }
  | { resolved: false; reason: LocatorRefusalReason; bestConfidence: number };

/**
 * Decides one rung from what the page reported. Pure, total, and independent of document order.
 *
 * The order-independence is enforced rather than hoped for: candidates are sorted by score and then
 * by `elementKey`, so the input array's order cannot influence the result, and a near-tie is
 * refused before any winner is named. Both halves are needed — sorting alone would still let the
 * tie-break fall to a key comparison, which is no more meaningful than document order.
 */
export function decideRung(
  expected: Omit<PageFingerprintInput, 'provider' | 'surface' | 'locatorVersion'>,
  candidates: CandidateObservation[],
  options: { threshold?: number; margin?: number } = {},
): RungOutcome {
  const threshold = options.threshold ?? LOCATOR_CONFIDENCE_THRESHOLD;
  const margin = options.margin ?? LOCATOR_AMBIGUITY_MARGIN;
  if (candidates.length === 0) {
    return { resolved: false, reason: LOCATOR_NO_CANDIDATES, bestConfidence: 0 };
  }
  const bounded = candidates.slice(0, LOCATOR_MAX_CANDIDATES);
  const scored = bounded
    .map((candidate) => ({ candidate, score: scoreCandidate(expected, candidate) }))
    .sort((left, right) =>
      right.score === left.score
        ? left.candidate.elementKey < right.candidate.elementKey
          ? -1
          : 1
        : right.score - left.score,
    );
  const [best, runnerUp] = scored;
  if (!best) return { resolved: false, reason: LOCATOR_NO_CANDIDATES, bestConfidence: 0 };
  if (best.score < threshold) {
    return { resolved: false, reason: LOCATOR_BELOW_THRESHOLD, bestConfidence: best.score };
  }
  if (runnerUp && best.score - runnerUp.score < margin) {
    return { resolved: false, reason: LOCATOR_AMBIGUOUS, bestConfidence: best.score };
  }
  return { resolved: true, elementKey: best.candidate.elementKey, confidence: best.score };
}

// ---------------------------------------------------------------- promotion

/**
 * A candidate version becomes last-known-good only with both controls passing (§23.3).
 *
 * The positive control proves it selects what it was meant to select. The negative control proves it
 * *refuses* a plausible wrong target — and that is the half that matters, because a locator loose
 * enough to match anything passes every positive control ever written. Requiring both is what makes
 * this structure safe to point a future repair process at: that process can record candidates and
 * run regressions, and still cannot make one live, because the evidence it would need is produced by
 * observing fixtures rather than by asserting success.
 */
export const LOCATOR_PROMOTION_UNVERIFIED = 'LOCATOR_PROMOTION_UNVERIFIED';

export const LOCATOR_CONTROL_POSITIVE = 'positive';
export const LOCATOR_CONTROL_NEGATIVE = 'negative';

/** What a regression run observed. Derived from observation, never supplied by a caller. */
export const LOCATOR_REGRESSION_SELECTED_INTENDED = 'selected_intended';
export const LOCATOR_REGRESSION_REJECTED_WRONG = 'rejected_wrong';
export const LOCATOR_REGRESSION_FAILED = 'failed';

/**
 * Turns an observation into a verdict.
 *
 * The caller reports which element the resolution actually chose, or `null` for a refusal. It does
 * not report whether that was correct — this does, by comparing against the target the fixture
 * declares. A `passed: true` from a caller would be the caller marking its own homework, which is
 * exactly the shape a future repair process must not be able to use.
 */
export function judgeRegressionRun(input: {
  controlKind: string;
  intendedElementKey: string;
  selectedElementKey: string | null;
}): string {
  if (input.controlKind === LOCATOR_CONTROL_POSITIVE) {
    return input.selectedElementKey === input.intendedElementKey
      ? LOCATOR_REGRESSION_SELECTED_INTENDED
      : LOCATOR_REGRESSION_FAILED;
  }
  // A negative control passes only by refusing outright. Selecting "something else" is still a
  // selection, and a locator that picks a wrong element is worse than one that picks nothing.
  return input.selectedElementKey === null
    ? LOCATOR_REGRESSION_REJECTED_WRONG
    : LOCATOR_REGRESSION_FAILED;
}
