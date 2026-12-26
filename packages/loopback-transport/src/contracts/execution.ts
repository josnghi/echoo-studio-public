/**
 * The Studio may import from `loopback-transport/src/contracts` and `browser-client` only, so the
 * execution deadline and fencing names reach the browser through this file.
 *
 * It re-exports the dependency-free `contracts/src/execution` module rather than the `contracts`
 * barrel or `./index`, for the same reason as `./preflight` and `./revisions`: both of those
 * evaluate Zod schemas, including `discoverySchema` and its `serviceToken` field, and pulling
 * either into the browser bundle trips the build's bundle boundary check.
 */
export * from '../../../contracts/src/execution';
