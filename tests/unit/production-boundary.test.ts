import { describe, expect, it } from 'vitest';
import {
  ProductionBoundaryError,
  M07_WORKFLOW_ALLOWED_OPERATION_KINDS,
  type ProductionBoundaryReason,
  type ProductionScopeRefV1,
  type ProductionAssetRefV1,
  type ShotIntentSnapshotRefV1,
  type QCRepairActionRefV1,
  type QCFeedbackEnvelopeV1,
} from '../../packages/contracts/src/production-boundary';
import { workflowManifestV1Schema } from '../../packages/contracts/src/workflow-manifest';
import {
  productionScopeRefDigest,
  productionAssetRefDigest,
  shotIntentSnapshotDigest,
  qcRepairActionRefDigest,
  qcFeedbackEnvelopeDigest,
  validateProductionScopeRef,
  validateProductionAssetRef,
  validateShotIntentSnapshotRef,
  validateQCRepairActionRef,
  validateQCFeedbackEnvelope,
} from '../../packages/domain/src/production-boundary';

const digest = 'a'.repeat(64);
const date = '2026-10-31T00:00:00.000Z';
function scope(kind: ProductionScopeRefV1['scopeKind'] = 'take'): ProductionScopeRefV1 {
  return {
    schemaVersion: 1,
    workspaceId: 'workspace_1',
    projectId: 'project_1',
    contentId: 'content_1',
    scopeKind: kind,
    sceneOrder: kind === 'film' ? null : 1,
    shotId: ['shot', 'take'].includes(kind) ? 'shot_1' : null,
    takeAssetId: kind === 'take' ? 'asset_1' : null,
    assemblyId: kind === 'film' ? 'assembly_1' : null,
    contentRevision: 1,
    scriptRevision: 1,
  };
}
function asset(): ProductionAssetRefV1 {
  return {
    schemaVersion: 1,
    assetId: 'asset_1',
    sha256: digest,
    assetRole: 'generated_take',
    mimeType: 'video/mp4',
    sizeBytes: 4_294_967_296,
    probeDigest: digest,
  };
}
function intent(): ShotIntentSnapshotRefV1 {
  const body = {
    schemaVersion: 1 as const,
    scope: scope(),
    shotSpecId: 'spec_1',
    shotSpecRevision: 1,
    targetDurationTicks: '1000',
    aspectRatio: '16:9' as const,
    fps: 24 as const,
    audioConstraint: 'ambient_bed_allowed' as const,
    intentFlags: ['slow_pan'],
  };
  return { ...body, intentDigest: shotIntentSnapshotDigest(body) };
}
function action(patch: Partial<QCRepairActionRefV1> = {}): QCRepairActionRefV1 {
  const body = {
    schemaVersion: 1 as const,
    actionId: 'action_1',
    tier: 1 as const,
    actionKind: 'deterministic_trim' as const,
    executionBoundary: 'm07_editor_proposal' as const,
    mappedEditorOperationKind: 'trim' as const,
    requiresHumanApproval: false,
    requiresPostRepairReQC: true as const,
    targetDefects: ['black_frames'],
    faultRangeTicks: { inPTS: '0', outPTS: '20' },
    ...patch,
  };
  return { ...body, actionDigest: qcRepairActionRefDigest(body) };
}
function envelope(patch: Partial<QCFeedbackEnvelopeV1> = {}): QCFeedbackEnvelopeV1 {
  const body = {
    schemaVersion: 1 as const,
    envelopeId: 'report_1',
    scope: scope(),
    evaluatedAsset: asset(),
    intentSnapshotDigest: intent().intentDigest,
    technicalOutcome: 'TECHNICAL_FAIL' as const,
    cinematicVerdict: 'UNVERIFIED_TECHNICAL_ONLY' as const,
    releaseEligible: false,
    grantsCapabilityCertification: false as const,
    authorizesAutoPromotionOrRepair: false as const,
    highestCompletedPass: 0 as const,
    evaluationScope: 'shot_clip' as const,
    defectCodes: ['black_frames'],
    recommendedActions: [action()],
    evaluatorProvenance: {
      evaluatorKind: 'ffmpeg_signal_v1' as const,
      toolDigest: digest,
      independentFromGenerator: false,
      humanDecisionRef: null,
    },
    createdAt: date,
    ...patch,
  };
  return { ...body, envelopeDigest: qcFeedbackEnvelopeDigest(body) };
}
const humanDecision = {
  decisionId: 'decision_1',
  decidedBy: 'operator_1',
  decidedAt: date,
  revision: 1,
  decisionDigest: digest,
};
function pass(kind: 'human_override_v1' | 'multimodal_vlm_v1' = 'multimodal_vlm_v1') {
  return envelope({
    technicalOutcome: 'TECHNICAL_PASS',
    cinematicVerdict: 'CINEMATIC_PASS',
    highestCompletedPass: 4,
    defectCodes: [],
    recommendedActions: [],
    releaseEligible: true,
    evaluatorProvenance: {
      evaluatorKind: kind,
      toolDigest: digest,
      independentFromGenerator: true,
      humanDecisionRef: kind === 'human_override_v1' ? humanDecision : null,
    },
  });
}
function refused(
  validate: (v: unknown) => unknown,
  value: unknown,
  reason: ProductionBoundaryReason,
) {
  try {
    validate(value);
    throw new Error('Expected boundary refusal');
  } catch (error) {
    expect(error).toBeInstanceOf(ProductionBoundaryError);
    const e = error as ProductionBoundaryError;
    expect(e.code).toBe('PRODUCTION_BOUNDARY_INVALID');
    expect(e.reasons.map((r) => r.reason)).toContain(reason);
  }
}
function reordered(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(reordered);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value)
        .reverse()
        .map(([k, v]) => [k, reordered(v)]),
    );
  return value;
}

describe('shared production boundary v1', () => {
  it.each(['take', 'shot', 'scene', 'film'] as const)(
    'accepts honest report and scope %s',
    (kind) => {
      const s = scope(kind);
      expect(validateProductionScopeRef(s)).toEqual(s);
      const report = envelope({
        scope: s,
        evaluationScope: kind === 'scene' || kind === 'film' ? 'scene_cut_window' : 'shot_clip',
      });
      expect(validateQCFeedbackEnvelope(report)).toEqual(report);
    },
  );
  it('accepts intent, multi-gigabyte managed media, and image references', () => {
    expect(validateShotIntentSnapshotRef(intent())).toEqual(intent());
    const shot = { ...intent(), scope: scope('shot') };
    shot.intentDigest = shotIntentSnapshotDigest(shot);
    expect(validateShotIntentSnapshotRef(shot)).toEqual(shot);
    expect(validateProductionAssetRef(asset()).sizeBytes).toBe(4_294_967_296);
    expect(
      validateProductionAssetRef({
        ...asset(),
        assetRole: 'start_keyframe',
        mimeType: 'image/png',
        probeDigest: null,
      }).probeDigest,
    ).toBeNull();
    refused(validateProductionAssetRef, { ...asset(), probeDigest: null }, 'POLICY_INCOMPATIBLE');
    refused(
      validateProductionAssetRef,
      { ...asset(), assetRole: 'start_keyframe' },
      'POLICY_INCOMPATIBLE',
    );
  });
  it.each(['human_override_v1', 'multimodal_vlm_v1'] as const)(
    'accepts report-level PASS from %s without granting authority',
    (kind) => {
      expect(validateQCFeedbackEnvelope(pass(kind))).toEqual(pass(kind));
      expect(pass(kind).grantsCapabilityCertification).toBe(false);
      expect(pass(kind).authorizesAutoPromotionOrRepair).toBe(false);
    },
  );
  it('keeps mappings aligned with the existing workflow contract', () => {
    expect(M07_WORKFLOW_ALLOWED_OPERATION_KINDS).toEqual(
      workflowManifestV1Schema.shape.applyPolicy.shape.allowedOperationKinds.element.options,
    );
  });
  it.each([
    ['deterministic_trim', 'trim', 1],
    ['deterministic_trim', 'delete', 2],
    ['deterministic_trim', 'rippleDelete', 1],
    ['audio_bed_rebalance', 'setMix', 1],
    ['framing_fit_adjust', 'setFit', 2],
    ['alternate_take_swap', 'replaceTake', 2],
  ] as const)(
    'accepts executable %s mapped to %s tier %s',
    (actionKind, mappedEditorOperationKind, tier) => {
      const a = action({ actionKind, mappedEditorOperationKind, tier });
      expect(validateQCRepairActionRef(a)).toEqual(a);
    },
  );
  it.each([
    'prompt_constraint_patch',
    'keyframe_reanchor',
    'controlled_regeneration',
    'script_beat_split',
  ] as const)('keeps %s brief-only', (actionKind) => {
    const a = action({
      actionKind,
      executionBoundary: 'm09_repair_brief_only',
      mappedEditorOperationKind: null,
      tier: 3,
      requiresHumanApproval: true,
    });
    expect(validateQCRepairActionRef(a)).toEqual(a);
    refused(
      validateQCRepairActionRef,
      { ...a, executionBoundary: 'm07_editor_proposal' },
      'POLICY_INCOMPATIBLE',
    );
    refused(
      validateQCRepairActionRef,
      { ...a, mappedEditorOperationKind: 'trim' },
      'POLICY_INCOMPATIBLE',
    );
    refused(
      validateQCRepairActionRef,
      { ...a, requiresHumanApproval: false },
      'POLICY_INCOMPATIBLE',
    );
  });
  it('requires approval for both higher tiers and consequential low-tier briefs', () => {
    for (const tier of [3, 4] as const) {
      const a = action({
        actionKind: 'prompt_constraint_patch',
        executionBoundary: 'm09_repair_brief_only',
        mappedEditorOperationKind: null,
        tier,
        requiresHumanApproval: true,
      });
      expect(validateQCRepairActionRef(a)).toEqual(a);
      refused(
        validateQCRepairActionRef,
        { ...a, requiresHumanApproval: false },
        'POLICY_INCOMPATIBLE',
      );
      refused(
        validateQCRepairActionRef,
        { ...a, requiresPostRepairReQC: false },
        'POLICY_INCOMPATIBLE',
      );
    }
    for (const actionKind of ['controlled_regeneration', 'script_beat_split'] as const) {
      const a = action({
        actionKind,
        executionBoundary: 'm09_repair_brief_only',
        mappedEditorOperationKind: null,
        tier: 1,
        requiresHumanApproval: true,
      });
      expect(validateQCRepairActionRef(a)).toEqual(a);
      refused(
        validateQCRepairActionRef,
        { ...a, requiresHumanApproval: false },
        'POLICY_INCOMPATIBLE',
      );
    }
  });
  it('hashes all five envelopes canonically and detects field mutations', () => {
    const cases = [
      [scope(), productionScopeRefDigest],
      [asset(), productionAssetRefDigest],
      [intent(), shotIntentSnapshotDigest],
      [action(), qcRepairActionRefDigest],
      [envelope(), qcFeedbackEnvelopeDigest],
    ] as const;
    for (const [v, hash] of cases) {
      const compute = hash as (v: unknown) => string;
      expect(compute(reordered(v))).toBe(compute(v));
      for (const [key, original] of Object.entries(v)) {
        if (['intentDigest', 'actionDigest', 'envelopeDigest'].includes(key)) continue;
        const changed = {
          ...v,
          [key]:
            typeof original === 'string'
              ? `${original}_changed`
              : original === null
                ? 'changed'
                : null,
        };
        // Nested actions are validated before an outer hash can be produced.
        if (key === 'recommendedActions') expect(() => compute(changed)).toThrow();
        else expect(compute(changed)).not.toBe(compute(v));
      }
    }
    refused(validateShotIntentSnapshotRef, { ...intent(), shotSpecRevision: 2 }, 'DIGEST_MISMATCH');
    refused(validateQCRepairActionRef, { ...action(), actionId: 'action_2' }, 'DIGEST_MISMATCH');
    refused(
      validateQCFeedbackEnvelope,
      { ...envelope(), envelopeId: 'report_2' },
      'DIGEST_MISMATCH',
    );
    const nested = envelope();
    nested.recommendedActions[0]!.actionId = 'tampered';
    refused(validateQCFeedbackEnvelope, nested, 'DIGEST_MISMATCH');
    refused(qcFeedbackEnvelopeDigest as (v: unknown) => unknown, nested, 'DIGEST_MISMATCH');
  });
  it.each(['ffmpeg_signal_v1', 'heuristic_v1'] as const)(
    'refuses technical %s cinematic self-certification',
    (evaluatorKind) => {
      const p = pass();
      refused(
        validateQCFeedbackEnvelope,
        { ...p, evaluatorProvenance: { ...p.evaluatorProvenance, evaluatorKind } },
        'POLICY_INCOMPATIBLE',
      );
    },
  );
  it('enforces evaluator provenance and every PASS precondition', () => {
    const p = pass();
    refused(
      validateQCFeedbackEnvelope,
      { ...p, evaluatorProvenance: { ...p.evaluatorProvenance, independentFromGenerator: false } },
      'POLICY_INCOMPATIBLE',
    );
    const h = pass('human_override_v1');
    refused(
      validateQCFeedbackEnvelope,
      { ...h, evaluatorProvenance: { ...h.evaluatorProvenance, humanDecisionRef: null } },
      'POLICY_INCOMPATIBLE',
    );
    for (const evaluatorKind of ['ffmpeg_signal_v1', 'multimodal_vlm_v1'])
      refused(
        validateQCFeedbackEnvelope,
        {
          ...envelope(),
          evaluatorProvenance: {
            ...p.evaluatorProvenance,
            evaluatorKind,
            humanDecisionRef: humanDecision,
          },
        },
        'POLICY_INCOMPATIBLE',
      );
    for (const patch of [
      { technicalOutcome: 'TECHNICAL_WARN' },
      { defectCodes: ['continuity'] },
      { highestCompletedPass: 3 },
      { recommendedActions: [action()] },
    ])
      refused(validateQCFeedbackEnvelope, { ...p, ...patch }, 'POLICY_INCOMPATIBLE');
    for (const patch of [
      { grantsCapabilityCertification: true },
      { authorizesAutoPromotionOrRepair: true },
    ])
      refused(validateQCFeedbackEnvelope, { ...p, ...patch }, 'POLICY_INCOMPATIBLE');
  });
  it.each(['UNVERIFIED_TECHNICAL_ONLY', 'UNCERTAIN'] as const)(
    'fails closed for %s and technical failure',
    (cinematicVerdict) => {
      const r = envelope({ cinematicVerdict });
      expect(validateQCFeedbackEnvelope(r)).toEqual(r);
      refused(validateQCFeedbackEnvelope, { ...r, releaseEligible: true }, 'POLICY_INCOMPATIBLE');
      const technicalPass = envelope({ cinematicVerdict, technicalOutcome: 'TECHNICAL_PASS' });
      expect(validateQCFeedbackEnvelope(technicalPass)).toEqual(technicalPass);
      refused(
        validateQCFeedbackEnvelope,
        { ...technicalPass, releaseEligible: true },
        'POLICY_INCOMPATIBLE',
      );
    },
  );
  it('refuses incompatible or incomplete scope and zero duration', () => {
    for (const patch of [{ sceneOrder: 1 }, { assemblyId: null }])
      refused(validateProductionScopeRef, { ...scope('film'), ...patch }, 'SCOPE_INCOMPATIBLE');
    const missingAssembly: Record<string, unknown> = { ...scope('film') };
    delete missingAssembly.assemblyId;
    refused(validateProductionScopeRef, missingAssembly, 'SCOPE_INCOMPATIBLE');
    for (const key of ['shotId', 'takeAssetId']) {
      refused(validateProductionScopeRef, { ...scope(), [key]: null }, 'SCOPE_INCOMPATIBLE');
      const missing = Object.fromEntries(
        Object.entries(scope()).filter(([field]) => field !== key),
      );
      refused(validateProductionScopeRef, missing, 'SCOPE_INCOMPATIBLE');
    }
    refused(
      validateShotIntentSnapshotRef,
      { ...intent(), scope: scope('scene') },
      'SCOPE_INCOMPATIBLE',
    );
    refused(
      validateShotIntentSnapshotRef,
      { ...intent(), targetDurationTicks: '0' },
      'RANGE_INVALID',
    );
  });
  it('refuses unsupported versions/capabilities, bad mappings, approvals and ranges', () => {
    for (const validate of [
      validateProductionScopeRef,
      validateProductionAssetRef,
      validateShotIntentSnapshotRef,
      validateQCRepairActionRef,
      validateQCFeedbackEnvelope,
    ])
      refused(validate, { schemaVersion: 2 }, 'UNKNOWN_SCHEMA_VERSION');
    refused(
      validateQCFeedbackEnvelope,
      { ...envelope(), scope: { ...scope(), schemaVersion: 2 } },
      'UNKNOWN_SCHEMA_VERSION',
    );
    for (const patch of [
      { actionKind: 'prompt_Constraint_patch' },
      { mappedEditorOperationKind: 'setTransition' },
      { mappedEditorOperationKind: 'boundary_crossfade' },
      { mappedEditorOperationKind: 'setMix' },
      { tier: 3 },
      { tier: 4 },
      { requiresPostRepairReQC: false },
    ])
      refused(validateQCRepairActionRef, { ...action(), ...patch }, 'POLICY_INCOMPATIBLE');
    refused(
      validateQCRepairActionRef,
      action({
        actionKind: 'alternate_take_swap',
        mappedEditorOperationKind: 'replaceTake',
        tier: 1,
      }),
      'POLICY_INCOMPATIBLE',
    );
    for (const outPTS of ['0', '5'])
      refused(
        validateQCRepairActionRef,
        { ...action(), faultRangeTicks: { inPTS: '5', outPTS } },
        'RANGE_INVALID',
      );
    for (const patch of [{ fps: 120 }, { aspectRatio: '4:3' }])
      refused(validateShotIntentSnapshotRef, { ...intent(), ...patch }, 'POLICY_INCOMPATIBLE');
    refused(
      validateProductionAssetRef,
      { ...asset(), mimeType: 'video/av1' },
      'POLICY_INCOMPATIBLE',
    );
  });
  it('rejects paths, URLs, code, selectors, unknown fields and malformed ticks', () => {
    for (const value of [
      'D:\\Application\\foo.mp4',
      '/tmp/foo.mp4',
      'file://foo',
      'https://example.com',
      'eval(foo)',
      'x=>x',
      '`code`',
    ])
      refused(validateProductionScopeRef, { ...scope(), projectId: value }, 'FORBIDDEN_VALUE');
    refused(validateProductionScopeRef, { ...scope(), projectId: 'latest' }, 'UNRESOLVED_SELECTOR');
    refused(validateProductionScopeRef, { ...scope(), extra: 1 }, 'SCHEMA_INVALID');
    refused(
      validateShotIntentSnapshotRef,
      { ...intent(), targetDurationTicks: 'oops' },
      'SCHEMA_INVALID',
    );
    refused(
      validateQCRepairActionRef,
      { ...action(), faultRangeTicks: { inPTS: 'oops', outPTS: '2' } },
      'SCHEMA_INVALID',
    );
  });
  it('bounds recursive input, non-finite values, cycles and UTF-8 serialized bytes', () => {
    for (const value of [Infinity, -Infinity, NaN])
      refused(validateProductionAssetRef, { ...asset(), sizeBytes: value }, 'UNBOUNDED');
    refused(validateProductionScopeRef, Array(10_001).fill(null), 'UNBOUNDED');
    let deep: unknown = null;
    for (let i = 0; i < 34; i++) deep = [deep];
    refused(validateProductionScopeRef, deep, 'UNBOUNDED');
    const cycle: unknown[] = [];
    cycle.push(cycle);
    refused(validateProductionScopeRef, cycle, 'UNBOUNDED');
    refused(validateProductionScopeRef, { ...scope(), extra: 'é'.repeat(33_000) }, 'UNBOUNDED');
  });
});
