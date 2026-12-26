/**
 * The narrow surface the browser worker is allowed to ask a browser for.
 *
 * Deliberately tiny and deliberately *not* a browser API. Every method names a step of the
 * interaction the adapter already knows how to perform; nothing here lets a caller "find an
 * element" or "run this script", because a port that could do those things would be a port through
 * which an agent could later be substituted for the deterministic code (D-057).
 *
 * The worker in this directory depends on this type only. Playwright appears in exactly one file
 * behind it, which is what makes the narrow ESLint zone meaningful rather than decorative.
 */

import type { AdapterOutcome } from '../../../packages/contracts/src/index';
import type { DomProbe, ResolutionEvidence } from './resolution';

/**
 * Every outcome carries `outcome`: what the session **observed**, in the typed vocabulary (KI-108).
 *
 * It is a required field on every variant, and it is not derivable from `kind`. `surface_changed` is
 * the case that makes this necessary: the same kind means "the prompt field was missing" — nothing
 * was typed, nothing was clicked, a definite negative — and "the result never appeared after the
 * submit", where the consequential action already happened and nobody saw what it did. Only the
 * session knows which side of the click it is on, so only the session may say.
 */
export type BrowserOperationOutcome =
  | { kind: 'result'; outcome: AdapterOutcome; resultId: string }
  | { kind: 'rejected'; outcome: AdapterOutcome; errorCode: string }
  /**
   * The page did not contain what the adapter knows how to interact with. Distinct from `rejected`
   * on purpose: one means the provider said no, the other means the provider changed. Collapsing
   * them would leave nobody able to tell a broken adapter from a working one talking to a service
   * that is down.
   */
  | { kind: 'surface_changed'; outcome: AdapterOutcome; missingElementKey: string }
  /**
   * The resolution ladder refused. Distinct from `surface_changed`, which means a target the
   * adapter knows about was simply absent: this means candidates existed and none of them could be
   * identified confidently enough to touch. The action stops and a person decides (§23.2).
   */
  | { kind: 'unresolved'; outcome: AdapterOutcome; evidence: ResolutionEvidence };

/**
 * A single browser interaction, from a fresh context to a discarded one.
 *
 * `beforeConsequentialAction` is not a convenience hook. It is the durable safety boundary: the
 * implementation must await it immediately before the first operation capable of causing the
 * consequential action, and must not proceed if it rejects. Placing the checkpoint after the click
 * would make `external_side_effect_started` a description of the past, and every M03B and M03C
 * classification that reads it would be reasoning from a record written too late.
 */
export type BrowserSession = {
  runComposition(input: {
    prompt: string;
    beforeConsequentialAction: () => Promise<void>;
    onSurfaceReady: () => Promise<void>;
    /**
     * Locates the consequential control by walking the ladder against this page.
     *
     * The session supplies the probe and nothing else: it does not choose the element, does not
     * score candidates, and cannot proceed without evidence. The decision belongs to
     * `resolveTarget`, a pure function over a plan the control plane produced, which is what keeps
     * the browser side unable to talk itself into clicking something (§23.1).
     */
    resolveSubmit: (probe: DomProbe) => Promise<ResolutionEvidence>;
  }): Promise<BrowserOperationOutcome>;
};

/** How many times a browser was actually started. Lets a test assert a replay drove nothing. */
export type CountingBrowserSession = BrowserSession & { launches: number };
