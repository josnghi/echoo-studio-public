/**
 * The Studio may import from `loopback-transport/src/contracts` and `browser-client` only, so the
 * preflight registry and fingerprint reach the browser through this file.
 *
 * It re-exports the dependency-free `contracts/src/preflight` module rather than the `contracts`
 * barrel or `./index`. Both of those evaluate Zod schemas — including `discoverySchema` and its
 * `serviceToken` field — and pulling either into the browser bundle trips the build's bundle
 * boundary check. Importing runtime values from `./index` is therefore a build failure, not a style
 * preference.
 */
export * from '../../../contracts/src/preflight';
