/**
 * The Studio may import from `loopback-transport/src/contracts` and `browser-client` only, so the
 * client-request identity rules reach the browser through this file.
 *
 * The Studio is the layer that *mints* these ids (KI-107), so this is not a convenience: without it
 * the browser and the control plane would each need their own notion of what a client request
 * identity looks like, and two implementations of an identity rule are two rules.
 *
 * It re-exports the dependency-free `contracts/src/client-request` module rather than the
 * `contracts` barrel or `./index`, for the same reason as `./idempotency`, `./preflight`,
 * `./revisions`, and `./execution`: both of those evaluate Zod schemas, including `discoverySchema`
 * and its `serviceToken` field, and pulling either into the browser bundle trips the build's bundle
 * boundary check.
 */
export * from '../../../contracts/src/client-request';
