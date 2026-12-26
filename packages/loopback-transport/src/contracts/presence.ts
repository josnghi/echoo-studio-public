/**
 * The Studio reaches the presence vocabulary and the reconciliation rules through this file, for
 * the same reason `./approvals` and `./preflight` exist: the `contracts` barrel and `./index` both
 * evaluate Zod schemas, including `discoverySchema` and its service-token field, and pulling either
 * into the browser bundle trips the build's bundle-boundary check.
 */
export * from '../../../contracts/src/presence';
