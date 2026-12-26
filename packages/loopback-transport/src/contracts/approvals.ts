/**
 * The Studio reaches the approval state list and the decidability rule through this file, for the
 * same reason `./preflight` exists: the `contracts` barrel and `./index` both evaluate Zod schemas,
 * including `discoverySchema` and its service-token field, and pulling either into the browser
 * bundle trips the build's bundle-boundary check.
 */
export * from '../../../contracts/src/approvals';
