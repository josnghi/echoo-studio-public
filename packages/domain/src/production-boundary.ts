import {
  ProductionBoundaryError,
  PRODUCTION_BOUNDARY_REASONS,
  productionScopeRefV1Schema,
  shotIntentSnapshotRefV1Schema,
  productionAssetRefV1Schema,
  qcRepairActionRefV1Schema,
  qcFeedbackEnvelopeV1Schema,
  type ProductionBoundaryReason,
  type ProductionScopeRefV1,
  type ShotIntentSnapshotRefV1,
  type ProductionAssetRefV1,
  type QCRepairActionRefV1,
  type QCFeedbackEnvelopeV1,
} from '../../contracts/src/production-boundary';
import { canonicalEditorJson, editorSha256 } from './editor-canonical';

export const productionScopeRefDigest = (value: ProductionScopeRefV1): string =>
  editorSha256(value);
export function shotIntentSnapshotDigest(
  value: Omit<ShotIntentSnapshotRefV1, 'intentDigest'> | ShotIntentSnapshotRefV1,
): string {
  return editorSha256(withoutDigest(value, 'intentDigest'));
}
export const productionAssetRefDigest = (value: ProductionAssetRefV1): string =>
  editorSha256(value);
export function qcRepairActionRefDigest(
  value: Omit<QCRepairActionRefV1, 'actionDigest'> | QCRepairActionRefV1,
): string {
  return editorSha256(withoutDigest(value, 'actionDigest'));
}
export function qcFeedbackEnvelopeDigest(
  value: Omit<QCFeedbackEnvelopeV1, 'envelopeDigest'> | QCFeedbackEnvelopeV1,
): string {
  // A producer cannot re-sign an outer report to hide a tampered nested action.
  for (const action of value.recommendedActions) validateQCRepairActionRef(action);
  return editorSha256(withoutDigest(value, 'envelopeDigest'));
}
function withoutDigest(value: object, key: string) {
  return Object.fromEntries(Object.entries(value).filter(([k]) => k !== key));
}

/** Data inspection only: no selectors, expressions, filesystem or provider ports. */
function inspect(value: unknown) {
  const reasons: ProductionBoundaryError['reasons'] = [];
  const refuse = (reason: ProductionBoundaryReason, key = '') =>
    reasons.push({ reason, ids: key ? [key] : [] });
  let nodes = 0;
  const scan = (v: unknown, key = '', depth = 0): void => {
    if (++nodes > 10_000 || depth > 32) {
      throw new ProductionBoundaryError([{ reason: 'UNBOUNDED', ids: [] }]);
    }
    if (typeof v === 'string') {
      if (/^latest$/iu.test(v)) refuse('UNRESOLVED_SELECTOR', key);
      // MIME types are the sole slash-bearing data tokens; all other strings follow
      // WorkflowManifest's path/URL/code refusal. Unknown MIME capabilities fail policy.
      const mimeToken = key === 'mimeType' && /^(?:image|video|audio)\/[a-z0-9.+-]+$/u.test(v);
      if (
        !mimeToken &&
        /[\\/]|:\/\/|^[A-Za-z]:|[{};`]|=>|\b(?:eval|function|import|require)\s*\(/u.test(v)
      )
        refuse('FORBIDDEN_VALUE', key);
    } else if (typeof v === 'number' && !Number.isFinite(v)) refuse('UNBOUNDED', key);
    else if (Array.isArray(v)) {
      for (const item of v) scan(item, key, depth + 1);
    } else if (v && typeof v === 'object') {
      for (const [k, item] of Object.entries(v)) {
        if (/^(?:path|url|code|script|selector)$/iu.test(k))
          refuse(/^selector$/iu.test(k) ? 'UNRESOLVED_SELECTOR' : 'FORBIDDEN_VALUE', k);
        if (k === 'schemaVersion' && item !== 1) refuse('UNKNOWN_SCHEMA_VERSION', k);
        scan(item, k, depth + 1);
      }
    }
  };
  scan(value);
  if (reasons.length) throw new ProductionBoundaryError(reasons);
  try {
    if (new TextEncoder().encode(canonicalEditorJson(value)).byteLength > 65_536)
      refuse('UNBOUNDED');
  } catch {
    refuse('SCHEMA_INVALID');
  }
  if (reasons.length) throw new ProductionBoundaryError(reasons);
}

type BoundarySchema<T> = {
  safeParse(value: unknown):
    | { success: true; data: T }
    | {
        success: false;
        error: {
          issues: Array<{
            code: string;
            path: PropertyKey[];
            params?: Record<string, unknown> | undefined;
          }>;
        };
      };
};
function parse<T>(schema: BoundarySchema<T>, value: unknown): T {
  inspect(value);
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new ProductionBoundaryError(
      parsed.error.issues.map((issue) => {
        const key = String(issue.path.at(-1) ?? '');
        const explicit = issue.params?.reason as ProductionBoundaryReason | undefined;
        const reason: ProductionBoundaryReason =
          explicit && PRODUCTION_BOUNDARY_REASONS.includes(explicit)
            ? explicit
            : key === 'schemaVersion'
              ? 'UNKNOWN_SCHEMA_VERSION'
              : ['scopeKind', 'sceneOrder', 'shotId', 'takeAssetId', 'assemblyId'].includes(key)
                ? 'SCOPE_INCOMPATIBLE'
                : [
                      'fps',
                      'aspectRatio',
                      'mimeType',
                      'actionKind',
                      'mappedEditorOperationKind',
                      'executionBoundary',
                      'requiresHumanApproval',
                      'requiresPostRepairReQC',
                      'grantsCapabilityCertification',
                      'authorizesAutoPromotionOrRepair',
                    ].includes(key)
                  ? 'POLICY_INCOMPATIBLE'
                  : 'SCHEMA_INVALID';
        return { reason, ids: [issue.path.map(String).join('_')] };
      }),
    );
  }
  // Detached JSON, with no references to caller-owned mutable inputs.
  return JSON.parse(canonicalEditorJson(parsed.data)) as T;
}
function verifyDigest(expected: string, actual: string) {
  if (expected !== actual)
    throw new ProductionBoundaryError([{ reason: 'DIGEST_MISMATCH', ids: [] }]);
}

export function validateProductionScopeRef(value: unknown): ProductionScopeRefV1 {
  return parse(productionScopeRefV1Schema, value);
}
export function validateShotIntentSnapshotRef(value: unknown): ShotIntentSnapshotRefV1 {
  const v = parse(shotIntentSnapshotRefV1Schema, value);
  verifyDigest(v.intentDigest, shotIntentSnapshotDigest(v));
  return v;
}
export function validateProductionAssetRef(value: unknown): ProductionAssetRefV1 {
  // sha256 identifies asset bytes, not this metadata; no embedded metadata digest exists.
  return parse(productionAssetRefV1Schema, value);
}
export function validateQCRepairActionRef(value: unknown): QCRepairActionRefV1 {
  const v = parse(qcRepairActionRefV1Schema, value);
  verifyDigest(v.actionDigest, qcRepairActionRefDigest(v));
  return v;
}
export function validateQCFeedbackEnvelope(value: unknown): QCFeedbackEnvelopeV1 {
  const v = parse(qcFeedbackEnvelopeV1Schema, value);
  verifyDigest(v.envelopeDigest, qcFeedbackEnvelopeDigest(v));
  return v;
}
