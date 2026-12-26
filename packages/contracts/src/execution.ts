/**
 * Durable execution deadlines, checkpoint-phase classification, and attempt fencing (KI-076).
 *
 * This module imports nothing, for the same reason as `./preflight`, `./approvals`, and
 * `./revisions`: the Studio reaches these names through
 * `loopback-transport/src/contracts/execution`, and any import here would pull Zod — and through
 * the transport barrel, `discoverySchema` and its service-token field — into the browser bundle.
 */

/**
 * How long an action attempt may run before the control plane classifies it as expired.
 *
 * Named here rather than scattered as a literal, and deliberately generous: this is a *deadline*,
 * the outer bound past which the control plane stops believing the worker, not a latency target.
 * Deterministic fake work finishes in milliseconds, so nothing in the current runtime approaches
 * it; a real provider call is the case it exists for. Tests move the injectable clock past it
 * rather than waiting.
 *
 * The lease duration is a different quantity and must not be confused with it. A lease says "this
 * worker still owns the job", is renewed by heartbeat, and is measured in the hundreds of
 * milliseconds. A deadline says "this attempt has taken too long to be believed", is never
 * renewed, and belongs to the control plane.
 */
export const ACTION_ATTEMPT_DEADLINE_MILLISECONDS = 120_000;

/**
 * The same deadline for an attempt whose execution class reaches a real provider (M04A).
 *
 * A separate **value**, not a separate mechanism. Everything about deadlines stays exactly as
 * M03B built it: the control plane owns it, it is stamped when the attempt is claimed, it is never
 * renewed, and {@link classifyDeadlineExpiry} decides what running out of it means. The only thing
 * that differs is how long "too long to be believed" is, and that has to differ because the two
 * numbers describe different physical facts. Deterministic fake work finishes in milliseconds; a
 * Google Flow text-to-video generation is minutes of provider-side work that no amount of correct
 * engineering makes faster.
 *
 * Twenty minutes. Long enough that an ordinary generation is not classified as ambiguous while it
 * is simply still running — which would send every live run to a person and make the classification
 * meaningless — and short enough that a genuinely wedged live attempt is noticed the same day.
 *
 * It is deliberately not a per-worker option. A worker that supplied its own deadline would be
 * timing itself, and the case a deadline exists for is a worker that has stopped working.
 */
export const LIVE_ACTION_ATTEMPT_DEADLINE_MILLISECONDS = 20 * 60 * 1000;

/**
 * Every classifier in this file is an **allowlist of phases that are provably safe**, never a
 * denylist of phases known to be dangerous.
 *
 * The direction is the whole safety property. A denylist answers "is this one of the bad phases I
 * already know about?", so a phase nobody anticipated — including one a later provider adapter
 * introduces, say `provider_submit_pending` — gets the clean answer by default, silently and with
 * nothing raising an alarm. An allowlist answers "can I prove this is safe?", so the same unknown
 * phase gets the cautious answer and someone has to think about it before it becomes safe.
 *
 * Getting this backwards costs nothing while every action is a free fake and costs the user money
 * the moment M04 connects a real provider, which is exactly when a new phase is most likely to
 * appear.
 */

/**
 * The checkpoint phases from which a requeue is provably safe.
 *
 * An attempt that got no further than these cannot have started an external call, so re-running it
 * cannot repeat a side effect.
 */
export const SAFE_TO_REQUEUE_CHECKPOINT_PHASES = ['prepared', 'before_external'] as const;

/**
 * The checkpoint phases at which a **cooperative** cancellation can be reported as clean.
 *
 * Wider than {@link SAFE_TO_REQUEUE_CHECKPOINT_PHASES} by exactly one phase, `progress`, and the
 * difference is the point of cooperative cancellation rather than an inconsistency. See
 * {@link classifyCancellation}.
 *
 * `duplicate_callback_ignored` is deliberately **absent** even though it looks harmless. The worker
 * only ever writes it from inside the callback loop, after at least one `before_asset_write`, so it
 * can be the last checkpoint while an artifact already exists.
 */
export const CLEANLY_CANCELLABLE_CHECKPOINT_PHASES = [
  'prepared',
  'before_external',
  'progress',
] as const;

export type DeadlineOutcome = 'requeue' | 'uncertain';

/**
 * What the loss of a trustworthy worker means for an attempt, given its last checkpoint.
 *
 * This is the **single** safety classification, shared by every recovery path. Lease expiry and
 * deadline expiry are different triggers — one is "this worker stopped renewing ownership", the
 * other is "this attempt has taken too long to be believed" — but they ask the same question of the
 * same evidence: could an external side effect already have happened? Two answers to that question
 * would mean the safe behaviour depended on which timer happened to be shorter (KI-103).
 *
 * `progress` is deliberately **not** safe. A `progress` checkpoint proves only where the worker
 * *was* when it last wrote, not where it is now, and both triggers fire precisely when the worker
 * has stopped reporting. It may have entered an external call in the interval. This is the boundary
 * that protects the user's money once M04 connects a real provider, so it resolves toward the
 * expensive-to-be-wrong side.
 */
export function classifyDeadlineExpiry(phase: string | null): DeadlineOutcome {
  return (SAFE_TO_REQUEUE_CHECKPOINT_PHASES as readonly string[]).includes(phase ?? '')
    ? 'requeue'
    : 'uncertain';
}

export type CancellationOutcome = 'cancelled' | 'uncertain';

/**
 * What an observed cancellation means, given the attempt's last checkpoint.
 *
 * Deliberately admits one phase more than {@link classifyDeadlineExpiry}, and the extra phase is
 * the whole point of cooperative cancellation. A cancellation is observed by a **live** worker at a
 * checkpoint it chose to stop at, so the worker is a trustworthy witness that it has not reached
 * outside; `progress` is therefore provable here and not provable there. Expiry fires when there is
 * no trustworthy witness at all. Same phases, different evidence, different answer.
 *
 * Once an external call has started the witness stops mattering: the effect may already exist and
 * nobody can prove otherwise, so cancellation lands in `uncertain` rather than reporting a clean
 * `cancelled` that would be a lie the durable record then carries forever.
 */
export function classifyCancellation(phase: string | null): CancellationOutcome {
  return (CLEANLY_CANCELLABLE_CHECKPOINT_PHASES as readonly string[]).includes(phase ?? '')
    ? 'cancelled'
    : 'uncertain';
}

/**
 * Refusal of a write for an attempt the control plane has already classified.
 *
 * Distinct from `STALE_LEASE` on purpose. A stale lease means "someone else owns this job now" and
 * is a normal, retryable ownership handover. This means "the attempt you are reporting on is dead
 * and its outcome is already recorded" — a different fact, needing a different response, and one a
 * worker must never mistake for an ownership blip it can retry through.
 */
export const ATTEMPT_FENCED = 'ATTEMPT_FENCED';

/** Fence states an action attempt can be in. `open` is a state, not a "not yet" sentinel. */
export const ATTEMPT_FENCE_OPEN = 'open';
export const ATTEMPT_FENCE_DEADLINE_EXCEEDED = 'deadline_exceeded';
