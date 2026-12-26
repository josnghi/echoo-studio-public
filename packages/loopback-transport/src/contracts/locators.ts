/**
 * The Studio may import from `loopback-transport/src/contracts` and `browser-client` only, so the
 * locator rungs, refusal codes, and fingerprint builder reach the browser through this file.
 *
 * It re-exports the dependency-free `contracts/src/locators` module rather than the `contracts`
 * barrel or `./index`, for the same reason as `./preflight`, `./revisions`, `./execution`, and
 * `./idempotency`.
 */
export * from '../../../contracts/src/locators';
