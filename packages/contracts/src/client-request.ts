/**
 * Client request identity: the identity of one *intention*, in front of the ledger (KI-107).
 *
 * This module imports nothing, for the same reason as `./idempotency`, `./preflight`, `./approvals`,
 * `./revisions`, `./execution`, and `./locators`: the Studio mints these ids at run time and must
 * reach the rules for them without dragging Zod — and through the transport barrel,
 * `discoverySchema` and its service-token field — into the browser bundle.
 *
 * ## Two layers, not one key doing both jobs
 *
 * ```text
 * clientRequestId        -> at most one job
 * jobId + operationScope -> at most one external request   (M03C, unchanged)
 * ```
 *
 * M03C closed idempotency *between attempts inside one job*. The layer in front of it was still
 * missing: two separate enqueues of the same intention — a double-click, a network retransmit, a
 * resend after a timeout, a client reconnecting and re-POSTing — produce two `jobId`s, therefore
 * two keys, therefore two provider calls and two charges. Nothing below notices, because at the
 * level the ledger looks these genuinely are two different jobs.
 *
 * ## Why this is not derived from the payload
 *
 * A payload hash would be the obvious shortcut and it is wrong in both directions. It would forbid
 * a user from deliberately creating two identical jobs — a legitimate thing to want — and it would
 * make "same identity, different payload" unrepresentable, so the rule guarding that state could
 * never be tested. The pre-M03C key `fake:${inputHash}` was exactly this mistake, and removing it
 * was right.
 *
 * The id is therefore random and client-generated. It is stable across resends because the *client*
 * holds it across resends, not because anything about the content makes it reproducible. That is
 * what makes a deliberate second job a new id and a retransmit the same one.
 */

/**
 * `creq_` followed by 32 lowercase hex characters.
 *
 * Deliberately its own shape rather than a bare UUID: an id with this prefix is recognizable in a
 * durable row and in a log line as a client request identity and nothing else.
 */
export const CLIENT_REQUEST_ID_PATTERN = /^creq_[0-9a-f]{32}$/u;

export function isClientRequestId(value: unknown): value is string {
  return typeof value === 'string' && CLIENT_REQUEST_ID_PATTERN.test(value);
}

/**
 * Mints a fresh client request identity.
 *
 * `globalThis.crypto.randomUUID` is present in both Node 22 and every browser this Studio runs in,
 * which is what lets this module stay import-free and lets the browser and the control plane share
 * one implementation rather than two that can drift.
 *
 * Callers must mint one per *intention* and hold it across retries of that intention — see
 * {@link CLIENT_REQUEST_DIGEST_MISMATCH} for what happens when an id outlives the content it was
 * minted for.
 */
export function newClientRequestId(): string {
  return `creq_${globalThis.crypto.randomUUID().replaceAll('-', '')}`;
}

/**
 * The operations a client request identity can name. A durable row stores which one it was, so an
 * id reused across two different job-creation paths is a mismatch rather than a silent replay of
 * whichever came first.
 */
export const clientRequestOperations = [
  'fakeJobsEnqueue',
  'kocScriptsEnqueue',
  // M04A. The live enqueue is a job-creation path like the other two and carries the same identity
  // for the same reason, and the reason matters more here: without it, a double-click on the live
  // button is two live jobs, two approvals spent, and two charges.
  'liveJobsEnqueue',
] as const;
export type ClientRequestOperation = (typeof clientRequestOperations)[number];

/**
 * The same client request identity arrived describing different work.
 *
 * A hard, stable refusal rather than a silent choice, and the same shape as
 * `IDEMPOTENCY_DIGEST_MISMATCH` one layer below. Both silent options are worse than failing:
 * returning the first job answers a question nobody asked, and creating a second job under the same
 * identity is the duplicate this layer exists to prevent.
 *
 * Unlike the ledger's version of this refusal, this one is genuinely reachable: a client can hold an
 * id across an edit. That is precisely why it must fail loudly instead of guessing which of the two
 * payloads the person meant.
 */
export const CLIENT_REQUEST_DIGEST_MISMATCH = 'CLIENT_REQUEST_DIGEST_MISMATCH';
