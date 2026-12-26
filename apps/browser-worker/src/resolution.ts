import {
  buildStructuralFingerprint,
  decideRung,
  LOCATOR_AMBIGUOUS,
  LOCATOR_NO_CANDIDATES,
  matchesObservedLocatorIdentity,
  satisfiesRequiredPresentAttributes,
  type CandidateObservation,
  type LocatorRung,
  type LocatorRefusalReason,
  type PageFingerprintInput,
} from '../../../packages/contracts/src/index';

/**
 * The bounded resolution ladder of SYSTEM_ARCHITECTURE §23.1.
 *
 * This file contains no browser API and no database access. It receives the immutable plan the
 * control plane produced, asks a {@link DomProbe} what the page contains for each rung in turn, and
 * returns structured evidence. That shape is what keeps the two constraints true at once: the
 * browser worker never opens SQLite, and the whole of "which element was chosen and were we
 * entitled to choose it" is decidable without launching a browser.
 *
 * **No model is consulted.** Every decision is `decideRung`, a pure function in `contracts`.
 */

/** One rung of the plan the control plane handed over. Immutable and bounded by construction. */
export type PlanRung = {
  rung: LocatorRung;
  /** A selector for `exact`; a canonical descriptor for the rest. */
  value: string;
  fingerprint: string;
};

export type LocatorPlan = {
  provider: string;
  surface: string;
  targetKey: string;
  version: number;
  rungs: PlanRung[];
  /** What the registry says the target is, used to score what the page actually contains. */
  expected: Omit<PageFingerprintInput, 'provider' | 'surface' | 'locatorVersion'>;
};

/**
 * What the browser side can be asked. Two questions, both bounded, neither of them open-ended.
 *
 * There is deliberately no "search the page for something like this". A probe answers about a
 * stated selector or a stated rung, and the number of candidates it may return is capped by the
 * caller. §23.2 forbids searching indefinitely, and a port that could express an unbounded search
 * would make that a matter of discipline rather than of structure.
 */
export type DomProbe = {
  /** Candidates matching an exact selector. Zero, one, or — if the page changed — several. */
  probeExact(selector: string, limit: number): Promise<CandidateObservation[]>;
  /** Candidates matching a rung's semantic or fingerprint descriptor. */
  probeDescriptor(
    rung: LocatorRung,
    descriptor: string,
    limit: number,
  ): Promise<CandidateObservation[]>;
};

function hasRequiredDescendantText(
  expected: LocatorPlan['expected'],
  candidate: CandidateObservation,
): boolean {
  const required = expected.requiredDescendantText?.normalize('NFKC').replace(/\s+/gu, ' ').trim();
  if (!required) return true;
  return (candidate.descendantTexts ?? []).some(
    (text) => text.normalize('NFKC').replace(/\s+/gu, ' ').trim() === required,
  );
}

export type ResolutionEvidence =
  | {
      resolved: true;
      rung: LocatorRung;
      elementKey: string;
      confidence: number;
      /** True when a rung below the first resolved: a step down, which must be recorded. */
      usedFallback: boolean;
      version: number;
    }
  | {
      resolved: false;
      /** The last rung tried, so a stop record says where the ladder ran out. */
      rung: LocatorRung;
      reason: LocatorRefusalReason;
      bestConfidence: number;
      version: number;
    };

/**
 * Walks the ladder and stops at the first rung that resolves.
 *
 * Stopping early is the point rather than an optimisation: a ladder that always ran every rung
 * would be gathering opinions to compare, and comparing them would mean deciding between them,
 * which is exactly the guessing §23.2 forbids. The strongest available evidence decides, and the
 * weaker rungs are never consulted because they were never needed.
 *
 * When no rung resolves, this returns a refusal and the caller does nothing to the page. There is
 * no fifth attempt: agent-assisted repair is a separate authorized process that proposes
 * candidates (§23.3), and below that a person.
 */
export async function resolveTarget(
  plan: LocatorPlan,
  probe: DomProbe,
  limit: number,
): Promise<ResolutionEvidence> {
  let lastRung: LocatorRung = plan.rungs[0]?.rung ?? 'exact';
  let bestConfidence = 0;
  let lastReason: LocatorRefusalReason = LOCATOR_NO_CANDIDATES;

  for (const [index, planRung] of plan.rungs.entries()) {
    lastRung = planRung.rung;
    const candidates =
      planRung.rung === 'exact'
        ? await probe.probeExact(planRung.value, limit)
        : await probe.probeDescriptor(planRung.rung, planRung.value, limit);
    const hasHardObservedIdentity =
      (plan.expected.requiredPresentAttributes?.length ?? 0) > 0 ||
      Object.keys(plan.expected.stableAttributes).length > 0;
    const eligibleCandidates = candidates.filter((candidate) =>
      planRung.rung === 'exact' && hasHardObservedIdentity
        ? matchesObservedLocatorIdentity(plan.expected, candidate)
        : satisfiesRequiredPresentAttributes(plan.expected, candidate) &&
          hasRequiredDescendantText(plan.expected, candidate),
    );

    // The exact rung is the one case where a selector matching exactly one element is itself the
    // evidence: someone verified that selector against this surface and promoted it. If it matches
    // several, the page has changed underneath it and it is no longer exact — so it is scored like
    // everything else rather than trusted.
    const onlyCandidate = eligibleCandidates.length === 1 ? eligibleCandidates[0] : undefined;
    if (planRung.rung === 'exact' && onlyCandidate) {
      return {
        resolved: true,
        rung: 'exact',
        elementKey: onlyCandidate.elementKey,
        confidence: 1,
        usedFallback: false,
        version: plan.version,
      };
    }

    // The fingerprint rung matches structurally and exactly: a candidate either has the recorded
    // shape or it does not, so there is nothing to score and nothing to be nearly right about.
    // Several matches is a refusal for the same reason a near-tie is — the fingerprint failed to
    // identify one element, and picking among equals would be picking by document order.
    if (planRung.rung === 'fingerprint') {
      const matches = eligibleCandidates.filter(
        (candidate) =>
          buildStructuralFingerprint({
            provider: plan.provider,
            surface: plan.surface,
            role: candidate.role,
            stableAttributes: candidate.stableAttributes,
            nearbyLabels: candidate.nearbyLabels,
            ancestorSignature: candidate.ancestorSignature,
            interactionType: candidate.interactionType,
            ...(plan.expected.requiredPresentAttributes
              ? { requiredPresentAttributes: plan.expected.requiredPresentAttributes }
              : {}),
            ...(plan.expected.requiredDescendantText
              ? { requiredDescendantText: plan.expected.requiredDescendantText }
              : {}),
          }) === planRung.value,
      );
      const onlyMatch = matches.length === 1 ? matches[0] : undefined;
      if (onlyMatch) {
        return {
          resolved: true,
          rung: 'fingerprint',
          elementKey: onlyMatch.elementKey,
          confidence: 1,
          usedFallback: index > 0,
          version: plan.version,
        };
      }
      if (matches.length > 1) lastReason = LOCATOR_AMBIGUOUS;
      else if (bestConfidence === 0) lastReason = LOCATOR_NO_CANDIDATES;
      continue;
    }

    const outcome = decideRung(plan.expected, eligibleCandidates);
    if (outcome.resolved) {
      return {
        resolved: true,
        rung: planRung.rung,
        elementKey: outcome.elementKey,
        confidence: outcome.confidence,
        usedFallback: index > 0,
        version: plan.version,
      };
    }
    // The reported reason follows the *best* confidence any rung reached, not the last rung tried.
    // A run where the semantic rung got close and the fingerprint rung then found nothing should
    // say "nothing was confident enough", because that is the useful signal for someone reading
    // these rows to spot interface drift; "no candidates" would describe only the final rung and
    // throw away the fact that the page still contains something recognisable.
    if (outcome.bestConfidence >= bestConfidence) {
      bestConfidence = outcome.bestConfidence;
      lastReason = outcome.reason;
    }
  }

  return {
    resolved: false,
    rung: lastRung,
    reason: lastReason,
    bestConfidence,
    version: plan.version,
  };
}
