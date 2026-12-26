/**
 * Client-request idempotency: the identity of a logical external request (KI-077).
 *
 * This module imports nothing, for the same reason as `./preflight`, `./approvals`, `./revisions`,
 * and `./execution`: anything reachable from the Studio must not pull Zod — and through the
 * transport barrel, `discoverySchema` and its service-token field — into the browser bundle. Key
 * derivation is pure string composition and needs no dependency to stay that way.
 */

/**
 * The key identifying one logical external request, stable across every attempt at it.
 *
 * Derived from durable identity only: the job and which request within that job. It deliberately
 * does **not** include `attemptNumber` — that is the whole defect — and it is not random, because a
 * key a retry cannot reproduce is not an idempotency key at all.
 *
 * It also deliberately does **not** include the request payload or its digest. Folding the digest
 * in would mean a changed payload produced a different key and quietly became a second request,
 * which is the silent duplicate this mechanism exists to prevent. Worse, it would make the "same
 * key, different payload" invariant unrepresentable: the state could never occur, so the rule
 * guarding it could never be tested. Key and digest are two independent identities and are compared
 * separately — see {@link IDEMPOTENCY_DIGEST_MISMATCH}.
 */
export function deriveIdempotencyKey(input: { jobId: string; scope: string }): string {
  return `req:${input.jobId}:${input.scope}`;
}

/** States a ledger row can occupy. Each is a real state, not a "not yet written" placeholder. */
export const REQUEST_IN_FLIGHT = 'in_flight';
export const REQUEST_SUCCEEDED = 'succeeded';
export const REQUEST_FAILED = 'failed';
export const REQUEST_UNCERTAIN = 'uncertain';

export const requestLedgerStates = [
  REQUEST_IN_FLIGHT,
  REQUEST_SUCCEEDED,
  REQUEST_FAILED,
  REQUEST_UNCERTAIN,
] as const;

export type RequestLedgerState = (typeof requestLedgerStates)[number];

/**
 * The ledger states from which executing the request again is provably safe.
 *
 * An allowlist, for the reason D-069 gives: a state nobody anticipated must fail closed into the
 * human path rather than into a second external call.
 *
 * `failed` is here and `uncertain` is not, and the difference is the whole point. `failed` means the
 * external call reached a **definite** negative outcome, so nothing happened that a rerun would
 * repeat. `uncertain` means nobody can say — and anything that cannot be proven definite is
 * recorded as `uncertain` precisely so it lands outside this list.
 */
export const REEXECUTABLE_REQUEST_STATES = [REQUEST_FAILED] as const;

export function canReexecuteRequest(state: string): boolean {
  return (REEXECUTABLE_REQUEST_STATES as readonly string[]).includes(state);
}

/**
 * A ledger row that may already have produced an external effect must never be swept, expired, or
 * tidied away. It is the only evidence that the effect might exist, and deleting it converts "we do
 * not know whether the user was charged" into "there is no record of a charge" — which reads like
 * safety and is the opposite of it. Only a person may close one.
 */
export function isRetainedForever(state: string): boolean {
  return state === REQUEST_UNCERTAIN;
}

/**
 * The same logical request arrived with a different compiled payload.
 *
 * A hard, stable refusal rather than a silent choice. Both silent options are worse than failing:
 * returning the first request's result answers a question nobody asked, and executing the new
 * payload under the existing key creates the duplicate external work the ledger exists to prevent.
 * In a healthy system this is unreachable — a job's compiled snapshot is immutable — so reaching it
 * means something upstream is corrupt, and that is worth stopping for.
 */
export const IDEMPOTENCY_DIGEST_MISMATCH = 'IDEMPOTENCY_DIGEST_MISMATCH';

/**
 * The request cannot be executed because its ledger row is not in a re-executable state — it is
 * `in_flight` or `uncertain`, so an external effect may already exist or may be in progress.
 */
export const IDEMPOTENT_REQUEST_NOT_REPLAYABLE = 'IDEMPOTENT_REQUEST_NOT_REPLAYABLE';

/* ------------------------------------------------------------------------------------------------
 * The adapter outcome vocabulary and the one mapping into a ledger state (KI-108).
 * ---------------------------------------------------------------------------------------------- */

/**
 * The adapter observed the external effect happen. Evidence exists that it did.
 */
export const ADAPTER_DEFINITE_SUCCESS = 'definite_success';

/**
 * The adapter observed a **definite** negative: evidence exists that the side effect did *not*
 * happen. A refusal the provider stated, a validation the surface rejected, a request that never
 * left. This is the only classification that permits running the request again.
 */
export const ADAPTER_DEFINITE_FAILURE = 'definite_failure';

/**
 * The adapter did not observe the outcome. A transport timeout, a dropped connection, a malformed
 * response, an ambiguous status code, a page that stopped answering after the submit. Nobody can
 * say whether the effect happened, so nobody may run it again.
 */
export const ADAPTER_UNCERTAIN = 'uncertain';

export const adapterOutcomes = [
  ADAPTER_DEFINITE_SUCCESS,
  ADAPTER_DEFINITE_FAILURE,
  ADAPTER_UNCERTAIN,
] as const;

/**
 * What an adapter is allowed to say about what it saw.
 *
 * Deliberately **not** a ledger state. Before this existed, `completeExternalRequest` took the state
 * from its caller, and `failed` was one keystroke away from being the obvious thing to write for a
 * dropped connection — after which the ledger would cheerfully resend a request that may already
 * have been billed. D-073 stated the rule and nothing enforced it.
 *
 * An adapter now cannot express an unclassified failure at all: it says what it observed, and this
 * module owns what that means. That is the difference between a rule an author must remember and a
 * rule the type system applies.
 */
export type AdapterOutcome = (typeof adapterOutcomes)[number];

/**
 * The allowlist. A `Map` rather than an object literal so no inherited key can be looked up, and
 * exhaustive over {@link AdapterOutcome} by its type.
 */
const LEDGER_STATE_BY_ADAPTER_OUTCOME: ReadonlyMap<AdapterOutcome, RequestLedgerState> = new Map([
  [ADAPTER_DEFINITE_SUCCESS, REQUEST_SUCCEEDED],
  [ADAPTER_DEFINITE_FAILURE, REQUEST_FAILED],
  [ADAPTER_UNCERTAIN, REQUEST_UNCERTAIN],
] as const);

/**
 * The single **total** function from what an adapter observed to what the ledger records.
 *
 * It takes `unknown` on purpose. The type system stops a well-typed caller from inventing a state,
 * but the value that reaches here at run time may have come from an adapter written against an
 * older vocabulary, or from a boundary that erased the type. An allowlist with a fail-closed default
 * is the same shape as {@link REEXECUTABLE_REQUEST_STATES} and for the same reason (D-069): a value
 * nobody anticipated must land in the human path rather than in a second external call.
 *
 * Inverting this into a denylist — "anything that is not `uncertain` is `failed`" — is the mistake
 * it exists to prevent, and a negative control proves the difference.
 */
export function ledgerStateForAdapterOutcome(outcome: unknown): RequestLedgerState {
  return LEDGER_STATE_BY_ADAPTER_OUTCOME.get(outcome as AdapterOutcome) ?? REQUEST_UNCERTAIN;
}
