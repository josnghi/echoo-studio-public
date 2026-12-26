import { z } from 'zod';
import { editorDigest, editorId, editorRevision, editorTicks } from './studio-editor';

export const PRODUCTION_BOUNDARY_REASONS = [
  'SCHEMA_INVALID',
  'UNKNOWN_SCHEMA_VERSION',
  'SCOPE_INCOMPATIBLE',
  'POLICY_INCOMPATIBLE',
  'FORBIDDEN_VALUE',
  'UNRESOLVED_SELECTOR',
  'UNBOUNDED',
  'DIGEST_MISMATCH',
  'RANGE_INVALID',
] as const;
export type ProductionBoundaryReason = (typeof PRODUCTION_BOUNDARY_REASONS)[number];
export class ProductionBoundaryError extends Error {
  public readonly code = 'PRODUCTION_BOUNDARY_INVALID';
  public constructor(
    public readonly reasons: Array<{ reason: ProductionBoundaryReason; ids: string[] }>,
  ) {
    super(`PRODUCTION_BOUNDARY_INVALID: ${reasons.map((r) => r.reason).join(', ')}`);
    this.name = 'ProductionBoundaryError';
  }
}

// Closed v1 enums (fps, aspectRatio, mimeType, actionKind, mappedEditorOperationKind)
// are the verified schemaVersion: 1 surface (D-219 / WorkflowManifestV1), not permanent
// studio/provider capability ceilings. Future versions/capabilities fail closed with
// UNKNOWN_SCHEMA_VERSION / POLICY_INCOMPATIBLE; never silently coerce them into v1.
const defect = z.string().regex(/^[a-z0-9_]{2,64}$/u);
const policyIssue = { code: 'custom', params: { reason: 'POLICY_INCOMPATIBLE' } } as const;
export const productionScopeRefV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    workspaceId: editorId,
    projectId: editorId,
    contentId: editorId,
    scopeKind: z.enum(['take', 'shot', 'scene', 'film']),
    sceneOrder: editorRevision.max(2000).nullable(),
    shotId: editorId.nullable(),
    takeAssetId: editorId.nullable(),
    assemblyId: editorId.nullable(),
    contentRevision: editorRevision,
    scriptRevision: editorRevision,
  })
  .strict()
  .superRefine((v, ctx) => {
    const valid =
      v.scopeKind === 'film'
        ? v.sceneOrder === null &&
          v.shotId === null &&
          v.takeAssetId === null &&
          v.assemblyId !== null
        : v.sceneOrder !== null &&
          (v.scopeKind === 'scene'
            ? v.shotId === null && v.takeAssetId === null
            : v.shotId !== null &&
              (v.scopeKind === 'take' ? v.takeAssetId !== null : v.takeAssetId === null));
    if (!valid) ctx.addIssue({ code: 'custom', params: { reason: 'SCOPE_INCOMPATIBLE' } });
  });
export type ProductionScopeRefV1 = z.infer<typeof productionScopeRefV1Schema>;

export const shotIntentSnapshotRefV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    scope: productionScopeRefV1Schema,
    shotSpecId: editorId,
    shotSpecRevision: editorRevision,
    targetDurationTicks: editorTicks,
    aspectRatio: z.enum(['9:16', '16:9', '1:1']),
    fps: z.union([z.literal(24), z.literal(25), z.literal(30), z.literal(50), z.literal(60)]),
    audioConstraint: z.enum([
      'silent_visual_only',
      'ambient_bed_allowed',
      'synchronized_dialogue',
      'voiceover_driven',
    ]),
    intentFlags: z.array(defect).max(32),
    intentDigest: editorDigest,
  })
  .strict()
  .superRefine((v, ctx) => {
    if (!['shot', 'take'].includes(v.scope.scopeKind))
      ctx.addIssue({ code: 'custom', path: ['scope'], params: { reason: 'SCOPE_INCOMPATIBLE' } });
    if (v.targetDurationTicks === '0')
      ctx.addIssue({
        code: 'custom',
        path: ['targetDurationTicks'],
        params: { reason: 'RANGE_INVALID' },
      });
  });
export type ShotIntentSnapshotRefV1 = z.infer<typeof shotIntentSnapshotRefV1Schema>;

export const productionAssetRefV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    assetId: editorId,
    sha256: editorDigest,
    assetRole: z.enum([
      'character_canonical',
      'character_look',
      'prop_reference',
      'location_reference',
      'style_reference',
      'start_keyframe',
      'end_keyframe',
      'generated_take',
      'imported_media',
      'derived_render',
    ]),
    mimeType: z.enum([
      'image/png',
      'image/jpeg',
      'image/webp',
      'video/mp4',
      'video/webm',
      'audio/wav',
      'audio/mpeg',
      'audio/mp4',
    ]),
    // Managed and derived assets are not bounded by the browser upload staging cap.
    sizeBytes: editorRevision,
    probeDigest: editorDigest.nullable(),
  })
  .strict()
  .superRefine((v, ctx) => {
    const mediaRole = ['generated_take', 'imported_media', 'derived_render'].includes(v.assetRole);
    if (
      (!mediaRole && !v.mimeType.startsWith('image/')) ||
      (mediaRole && !v.mimeType.startsWith('image/') && v.probeDigest === null)
    )
      ctx.addIssue(policyIssue);
  });
export type ProductionAssetRefV1 = z.infer<typeof productionAssetRefV1Schema>;

export const M07_WORKFLOW_ALLOWED_OPERATION_KINDS = [
  'trim',
  'delete',
  'rippleDelete',
  'replaceTake',
  'insert',
  'setMix',
  'setFit',
] as const;
export const M07_EXECUTABLE_REPAIR_ACTIONS = [
  'deterministic_trim',
  'audio_bed_rebalance',
  'framing_fit_adjust',
  'alternate_take_swap',
] as const;
export const M09_BRIEF_ONLY_REPAIR_ACTIONS = [
  'prompt_constraint_patch',
  'keyframe_reanchor',
  'controlled_regeneration',
  'script_beat_split',
] as const;
export const QC_REPAIR_ACTION_KINDS = [
  ...M07_EXECUTABLE_REPAIR_ACTIONS,
  ...M09_BRIEF_ONLY_REPAIR_ACTIONS,
] as const;
export const qcRepairActionRefV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    actionId: editorId,
    tier: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
    actionKind: z.enum(QC_REPAIR_ACTION_KINDS),
    executionBoundary: z.enum(['m07_editor_proposal', 'm09_repair_brief_only']),
    mappedEditorOperationKind: z.enum(M07_WORKFLOW_ALLOWED_OPERATION_KINDS).nullable(),
    requiresHumanApproval: z.boolean(),
    requiresPostRepairReQC: z.literal(true),
    targetDefects: z.array(defect).min(1).max(16),
    faultRangeTicks: z.object({ inPTS: editorTicks, outPTS: editorTicks }).strict().nullable(),
    actionDigest: editorDigest,
  })
  .strict()
  .superRefine((v, ctx) => {
    const mappings: Record<(typeof M07_EXECUTABLE_REPAIR_ACTIONS)[number], readonly string[]> = {
      deterministic_trim: ['trim', 'delete', 'rippleDelete'],
      audio_bed_rebalance: ['setMix'],
      framing_fit_adjust: ['setFit'],
      alternate_take_swap: ['replaceTake'],
    };
    const brief = (M09_BRIEF_ONLY_REPAIR_ACTIONS as readonly string[]).includes(v.actionKind);
    const valid = brief
      ? v.executionBoundary === 'm09_repair_brief_only' && v.mappedEditorOperationKind === null
      : v.executionBoundary === 'm07_editor_proposal' &&
        v.tier <= 2 &&
        (v.actionKind !== 'alternate_take_swap' || v.tier === 2) &&
        v.mappedEditorOperationKind !== null &&
        mappings[v.actionKind as keyof typeof mappings].includes(v.mappedEditorOperationKind);
    if (
      !valid ||
      ((v.tier >= 3 || ['controlled_regeneration', 'script_beat_split'].includes(v.actionKind)) &&
        !v.requiresHumanApproval)
    )
      ctx.addIssue(policyIssue);
    if (
      v.faultRangeTicks &&
      editorTicks.safeParse(v.faultRangeTicks.outPTS).success &&
      editorTicks.safeParse(v.faultRangeTicks.inPTS).success &&
      BigInt(v.faultRangeTicks.outPTS) <= BigInt(v.faultRangeTicks.inPTS)
    )
      ctx.addIssue({
        code: 'custom',
        path: ['faultRangeTicks'],
        params: { reason: 'RANGE_INVALID' },
      });
  });
export type QCRepairActionRefV1 = z.infer<typeof qcRepairActionRefV1Schema>;

export const qcFeedbackEnvelopeV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    envelopeId: editorId,
    scope: productionScopeRefV1Schema,
    evaluatedAsset: productionAssetRefV1Schema,
    intentSnapshotDigest: editorDigest,
    technicalOutcome: z.enum([
      'TECHNICAL_PASS',
      'TECHNICAL_WARN',
      'TECHNICAL_FAIL',
      'INSUFFICIENT_EVIDENCE',
    ]),
    cinematicVerdict: z.enum([
      'CINEMATIC_PASS',
      'UNVERIFIED_TECHNICAL_ONLY',
      'SOFT_WARN',
      'REPAIRABLE_FAIL',
      'HARD_FAIL',
      'INSUFFICIENT_EVIDENCE',
      'UNCERTAIN',
    ]),
    releaseEligible: z.boolean(),
    // Reports never certify Gate 2 or authorize execution; external gates remain mandatory.
    grantsCapabilityCertification: z.literal(false),
    authorizesAutoPromotionOrRepair: z.literal(false),
    highestCompletedPass: z.union([
      z.literal(0),
      z.literal(1),
      z.literal(2),
      z.literal(3),
      z.literal(4),
    ]),
    evaluationScope: z.enum(['shot_clip', 'scene_cut_window']),
    defectCodes: z.array(defect).max(32),
    recommendedActions: z.array(qcRepairActionRefV1Schema).max(16),
    evaluatorProvenance: z
      .object({
        evaluatorKind: z.enum([
          'ffmpeg_signal_v1',
          'heuristic_v1',
          'multimodal_vlm_v1',
          'human_override_v1',
        ]),
        toolDigest: editorDigest,
        independentFromGenerator: z.boolean(),
        humanDecisionRef: z
          .object({
            decisionId: editorId,
            decidedBy: editorId,
            decidedAt: z.iso.datetime(),
            revision: editorRevision,
            decisionDigest: editorDigest,
          })
          .strict()
          .nullable(),
      })
      .strict(),
    createdAt: z.iso.datetime(),
    envelopeDigest: editorDigest,
  })
  .strict()
  .superRefine((v, ctx) => {
    const p = v.evaluatorProvenance;
    if ((p.evaluatorKind === 'human_override_v1') !== (p.humanDecisionRef !== null))
      ctx.addIssue(policyIssue);
    if (
      v.cinematicVerdict === 'CINEMATIC_PASS' &&
      (v.technicalOutcome !== 'TECHNICAL_PASS' ||
        v.defectCodes.length !== 0 ||
        v.highestCompletedPass !== 4 ||
        v.recommendedActions.length !== 0 ||
        !(
          (p.evaluatorKind === 'human_override_v1' && p.humanDecisionRef !== null) ||
          (p.evaluatorKind === 'multimodal_vlm_v1' && p.independentFromGenerator)
        ))
    )
      ctx.addIssue(policyIssue);
    if (
      v.releaseEligible &&
      (v.technicalOutcome !== 'TECHNICAL_PASS' || v.cinematicVerdict !== 'CINEMATIC_PASS')
    )
      ctx.addIssue(policyIssue);
  });
export type QCFeedbackEnvelopeV1 = z.infer<typeof qcFeedbackEnvelopeV1Schema>;
