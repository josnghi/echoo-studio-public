/**
 * The Studio may import from `loopback-transport/src/contracts` and `browser-client` only, so the
 * request-ledger states and refusal codes reach the browser through this file.
 *
 * It re-exports the dependency-free `contracts/src/idempotency` module rather than the `contracts`
 * barrel or `./index`, for the same reason as `./preflight`, `./revisions`, and `./execution`.
 */
export * from '../../../contracts/src/idempotency';
