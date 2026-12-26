import { z } from 'zod';
import { editorDigest, editorId, editorRevision, editorTicks } from './studio-editor';

export const WORKFLOW_STEP_OUTCOMES = [
  'completed',
  'failed',
  'insufficient',
  'needs_review',
  'blocked',
  'cancelled',
] as const;
export type WorkflowStepOutcome = (typeof WORKFLOW_STEP_OUTCOMES)[number];
export const workflowStepOutcomeSchema = z.enum(WORKFLOW_STEP_OUTCOMES);
export const WORKFLOW_M07_KINDS = [
  'technical_analysis',
  'technical_trim_proposal',
  'apply_proposal',
  'build_shot_assembly',
  'build_scene_assembly',
  'local_render',
] as const;
export type WorkflowM07Kind = (typeof WORKFLOW_M07_KINDS)[number];
export const workflowManifestReasonSchema = z.enum([
  'SCHEMA_INVALID',
  'UNKNOWN_KIND_VERSION',
  'UNRESOLVED_SELECTOR',
  'CYCLE',
  'DUPLICATE_STEP_ID',
  'SLOT_INCOMPATIBLE',
  'SCOPE_INCOMPATIBLE',
  'CARDINALITY_INCOMPATIBLE',
  'PROFILE_MISSING',
  'UNBOUNDED',
  'FORBIDDEN_VALUE',
  'INPUT_REVISION_MISSING',
  'INPUT_REFERENCE_INVALID',
  'DIGEST_MISMATCH',
  'POLICY_INCOMPATIBLE',
  'DEPENDENCY_OUTCOME_UNDEFINED',
]);
export type WorkflowManifestReason = z.infer<typeof workflowManifestReasonSchema>;
export class WorkflowManifestError extends Error {
  public readonly code = 'WORKFLOW_MANIFEST_INVALID';
  public constructor(
    public readonly reasons: Array<{ reason: WorkflowManifestReason; ids: string[] }>,
  ) {
    super(`WORKFLOW_MANIFEST_INVALID: ${reasons.map((r) => r.reason).join(', ')}`);
    this.name = 'WorkflowManifestError';
  }
}
const profile = z.object({ id: editorId, version: editorRevision, digest: editorDigest }).strict();
const scope = z.enum(['take', 'shot', 'scene', 'film']);
const slotType = z.enum(['source', 'segment', 'assembly', 'analysis', 'proposal', 'render']);
const cardinality = z.enum(['one', 'many']);
const slot = { type: slotType, scope, cardinality };
const reference = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('snapshot'),
      collection: z.enum(['sources', 'segments', 'assemblies']),
      ids: z.array(editorId).min(1).max(512),
    })
    .strict(),
  z.object({ kind: z.literal('step'), stepId: editorId, slotId: editorId }).strict(),
]);
const failurePolicy = z.enum(['stop_item', 'continue_independent']);
const dependency = z
  .object({ stepId: editorId, acceptedOutcomes: z.array(workflowStepOutcomeSchema).min(1).max(6) })
  .strict();
const stepBase = {
  stepId: editorId,
  kindVersion: z.literal(1),
  scope,
  dependsOnStepIds: z.array(editorId).max(128),
  dependencyOutcomes: z.array(dependency).max(128),
  failurePolicy,
  inputBindings: z
    .array(z.object({ inputId: editorId, ...slot, from: reference }).strict())
    .min(1)
    .max(512),
  outputSlots: z
    .array(z.object({ slotId: editorId, ...slot }).strict())
    .min(1)
    .max(32),
};
const range = z.object({ inPTS: editorTicks, outPTS: editorTicks }).strict();
export const workflowStepSchema = z.discriminatedUnion('kind', [
  z
    .object({
      ...stepBase,
      kind: z.literal('technical_analysis'),
      parameters: z
        .object({ profileDigest: editorDigest, toolDigest: editorDigest, range: range.optional() })
        .strict(),
    })
    .strict(),
  z
    .object({
      ...stepBase,
      kind: z.literal('technical_trim_proposal'),
      parameters: z.object({ profileDigest: editorDigest }).strict(),
    })
    .strict(),
  z
    .object({
      ...stepBase,
      kind: z.literal('apply_proposal'),
      parameters: z.object({ applyPolicyDigest: editorDigest }).strict(),
    })
    .strict(),
  z
    .object({
      ...stepBase,
      kind: z.literal('build_shot_assembly'),
      parameters: z.object({ orderDigest: editorDigest }).strict(),
    })
    .strict(),
  z
    .object({
      ...stepBase,
      kind: z.literal('build_scene_assembly'),
      parameters: z
        .object({ orderDigest: editorDigest, gapPolicy: z.enum(['refuse', 'named_gaps']) })
        .strict(),
    })
    .strict(),
  z
    .object({
      ...stepBase,
      kind: z.literal('local_render'),
      parameters: z.object({ toolchainDigest: editorDigest }).strict(),
    })
    .strict(),
]);
export const workflowManifestV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    manifestId: editorId,
    definitionId: editorId,
    definitionVersion: editorRevision,
    manifestDigest: editorDigest,
    workspaceId: editorId,
    projectId: editorId,
    contentId: editorId,
    scope: z
      .object({
        kind: z.enum(['takes', 'shots', 'scene', 'film']),
        orderedOwnerIds: z.array(editorId).min(1).max(512),
        orderedSourceIds: z.array(editorId).max(512),
      })
      .strict(),
    inputSnapshot: z
      .object({
        contentRevision: editorRevision,
        scriptRevision: editorRevision,
        shotChoiceRevisions: z
          .array(z.object({ ownerId: editorId, revision: editorRevision }).strict())
          .max(512),
        shotSpecs: z
          .array(
            z
              .object({
                ownerId: editorId,
                shotSpecRevision: editorRevision,
                scriptRevision: editorRevision,
                snapshot: z
                  .object({
                    durationSeconds: editorRevision.max(86400),
                    visualDescription: z.string().max(8192),
                    dialogue: z.string().max(8192),
                  })
                  .strict(),
                snapshotDigest: editorDigest,
              })
              .strict(),
          )
          .max(512),
        sources: z
          .array(
            z
              .object({
                sourceId: editorId,
                sourceKind: z.enum(['generated_take', 'imported_media']),
                assetId: editorId,
                sha256: editorDigest,
                probeDigest: editorDigest,
              })
              .strict(),
          )
          .max(512),
        segments: z
          .array(
            z
              .object({ segmentId: editorId, revision: editorRevision, digest: editorDigest })
              .strict(),
          )
          .max(512),
        assemblies: z
          .array(
            z
              .object({
                assemblyId: editorId,
                revision: editorRevision,
                timelineId: editorId,
                timelineRevision: editorRevision,
                documentDigest: editorDigest,
              })
              .strict(),
          )
          .max(512),
        orderDigest: editorDigest,
      })
      .strict(),
    profiles: z
      .object({
        technicalAnalysis: profile,
        trim: profile,
        output: profile,
        qc: profile,
        transitionRegistry: profile,
      })
      .strict(),
    steps: z.array(workflowStepSchema).min(1).max(128),
    applyPolicy: z
      .object({
        ...profile.shape,
        mode: z.enum(['review_each', 'apply_valid_technical']),
        allowedProducerKinds: z.array(z.literal('technical')).min(1).max(1),
        allowedOperationKinds: z
          .array(
            z.enum(['trim', 'delete', 'rippleDelete', 'replaceTake', 'insert', 'setMix', 'setFit']),
          )
          .min(1)
          .max(7),
        onUncertain: z.literal('needs_review'),
        onInsufficient: z.enum(['stop_item', 'incomplete_draft']),
      })
      .strict(),
    draftPolicy: z
      .object({ mode: z.literal('new_draft'), promote: z.literal('explicit_user_only') })
      .strict(),
    executionPolicy: z
      .object({
        maxLocalConcurrency: editorRevision.max(16),
        cancellationMode: z.literal('checkpoint_and_stop'),
        failurePolicy,
        allowIncompleteScene: z.boolean(),
        resourceProfileVersion: editorRevision,
      })
      .strict(),
    requestedBy: editorId,
    createdAt: z.iso.datetime(),
  })
  .strict();
export type WorkflowManifestV1 = z.infer<typeof workflowManifestV1Schema>;
export type WorkflowManifestStep = z.infer<typeof workflowStepSchema>;
// The schema freezes the contract only. No workflow runtime is registered by this module.
