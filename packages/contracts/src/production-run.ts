import { z } from 'zod';
import { editorDigest, editorId, editorRevision } from './studio-editor';
import { promptAssistPresetSchema } from './studio-prompt-assist';

export const productionRunStateSchema = z.enum([
  'draft',
  'planning',
  'plan_review',
  'preproduction',
  'awaiting_batch_approval',
  'producing',
  'awaiting_review',
  'editing',
  'awaiting_edit_apply',
  'finishing',
  'final_review',
  'exporting',
  'completed',
  'completed_with_omissions',
  'paused',
  'cancelled',
  'failed',
]);
export const productionItemStateSchema = z.enum([
  'planned',
  'prompt_ready',
  'job_specified',
  'approved',
  'queued',
  'preparing',
  'submitted',
  'generating',
  'acquired',
  'provider_refused',
  'uncertain',
  'qc_pending',
  'qc_held',
  'qc_running',
  'awaiting_verdict',
  'accepted',
  'rejected',
  'repair_drafting',
  'retake_specified',
  'selected',
  'in_film',
  'omitted_by_decision',
]);
export const productionJobStateSchema = z.enum([
  'specified',
  'approved',
  'queued',
  'preparing',
  'needs_reapproval',
  'submitting',
  'submitted',
  'generating',
  'acquired',
  'provider_refused',
  'uncertain',
  'cancelled',
]);
export const productionEvaluationModeSchema = z.enum(['normal', 'holdout']);
export const productionActorSchema = z.enum(['person', 'system']);
export const productionCreditsSchema = z.int().nonnegative();
const sortableOrdinal = z.int().positive();
const timestamp = z.iso.datetime();
const label = z.string().refine((value) => value.trim().length > 0, 'Expected non-empty text');
const ids = z.array(editorId);

export const productionRunSchema = z
  .object({
    id: editorId,
    projectId: editorId,
    contentId: editorId,
    preset: promptAssistPresetSchema,
    creditCeiling: productionCreditsSchema,
    approvalValidityHours: z.int().min(1).max(72).default(24),
    evaluationMode: productionEvaluationModeSchema,
    state: productionRunStateSchema,
    revision: editorRevision,
  })
  .strict();

export const productionItemSchema = z
  .object({
    id: editorId,
    runId: editorId,
    shotId: editorId,
    ordinal: sortableOrdinal,
    state: productionItemStateSchema,
    scriptRevision: editorRevision,
    shotContentRevision: editorRevision,
    promptDraftRevision: editorRevision.nullable(),
    acceptedTakeId: editorId.nullable(),
    revision: editorRevision,
  })
  .strict();

export const productionJobConfigSchema = z
  .object({
    projectId: editorId,
    contentId: editorId,
    shotId: editorId,
    shotContentRevision: editorRevision,
    scriptRevision: editorRevision,
    promptDigest: editorDigest,
    provider: label,
    model: label,
    mode: label,
    referenceIdentityDigests: z.array(editorDigest),
    durationSeconds: z.number().positive(),
    resolution: label,
    aspectRatio: label,
    quantity: sortableOrdinal,
  })
  .strict();

export const productionJobSchema = z
  .object({
    id: editorId,
    itemId: editorId,
    kind: z.enum(['first', 'retake']),
    promptDraftRevision: editorRevision,
    configDigest: editorDigest,
    config: productionJobConfigSchema,
    estQuote: productionCreditsSchema,
    approvedMax: productionCreditsSchema.nullable(),
    approvalRequestId: editorId.nullable(),
    preparationId: editorId.nullable(),
    liveJobId: editorId.nullable(),
    parentTakeId: editorId.nullable(),
    parentJobId: editorId.nullable(),
    repairJobId: editorId.nullable(),
    findingIds: ids,
    qcRunIds: ids,
    clientRequestId: editorId,
    state: productionJobStateSchema,
  })
  .strict();

export const productionDecisionKindSchema = z.enum([
  'plan_approved',
  'batch_approved',
  'verdict_ref',
  'omission',
  'retake_approved',
  'edit_applied',
  'final_review',
  'credit_reconciliation',
]);
export const productionDecisionSchema = z
  .object({
    id: editorId,
    runId: editorId,
    itemId: editorId.nullable(),
    kind: productionDecisionKindSchema,
    actor: productionActorSchema,
    reason: label,
    refs: ids,
    createdAt: timestamp,
  })
  .strict();

export const productionCreditClassSchema = z.enum([
  'quoted',
  'approved_max',
  'submitted',
  'confirmed_debit',
  'probable_debit',
  'uncertain',
  'released_evidence',
]);
export const productionCreditEvidenceSchema = z
  .object({
    id: editorId,
    jobId: editorId,
    class: productionCreditClassSchema,
    evidenceKind: label,
    amount: productionCreditsSchema.nullable(),
    observedAt: timestamp,
    evidenceDigest: editorDigest,
  })
  .strict();

export const outboundCategories = [
  'brief_text',
  'shot_facts',
  'prompts',
  'qc_findings',
  'reference_images',
  'take_frames',
  'skills',
  'ledgers',
] as const;
export const outboundDispatchManifestSchema = z
  .object({
    supplier: z.literal('agy'),
    step: z.enum(['brief', 'prompts', 'quick_qc', 'deep_qc', 'repair', 'ai_cut']),
    categories: z.array(z.enum(outboundCategories)).min(1),
    counts: z.partialRecord(z.enum(outboundCategories), z.int().nonnegative()),
    bytes: z.int().nonnegative(),
    contextRoot: label,
    policyVersion: z.literal(1),
  })
  .strict();

const productionEventPayload = z.object({
  id: editorId,
  runId: editorId,
  actor: z.enum(['person', 'system', 'supplier']),
  cause: label,
  inputDigests: z.array(editorDigest),
  outboundManifest: outboundDispatchManifestSchema.optional(),
  createdAt: timestamp,
});
export const productionEventSchema = z.discriminatedUnion('target', [
  productionEventPayload
    .extend({
      target: z.literal('run'),
      itemId: z.null(),
      jobId: z.null(),
      from: productionRunStateSchema.nullable(),
      to: productionRunStateSchema,
    })
    .strict(),
  productionEventPayload
    .extend({
      target: z.literal('item'),
      itemId: editorId,
      jobId: z.null(),
      from: productionItemStateSchema.nullable(),
      to: productionItemStateSchema,
    })
    .strict(),
  productionEventPayload
    .extend({
      target: z.literal('job'),
      itemId: editorId,
      jobId: editorId,
      from: productionJobStateSchema.nullable(),
      to: productionJobStateSchema,
    })
    .strict(),
]);

export const productionQcFrameSchema = z
  .object({ file: z.string(), timecode: z.string() })
  .strict();

export const productionBoardViewSchema = z
  .object({
    run: productionRunSchema,
    items: z.array(productionItemSchema),
    jobs: z.array(productionJobSchema),
    decisions: z.array(productionDecisionSchema),
    quality: z
      .array(
        z
          .object({
            itemId: editorId,
            takeId: editorId,
            workflowRunId: editorId,
            kind: z.enum(['ai_qc_quick', 'ai_qc_deep']),
            verdict: z
              .enum(['consistent', 'defect_possible', 'defect_clear', 'insufficient_evidence'])
              .optional(),
            failure: editorId.optional(),
            frames: z.array(productionQcFrameSchema).max(10).optional(),
            findingFrame: productionQcFrameSchema.optional(),
            coverage: z.lazy(() => deepQcResultSchema).optional(),
            finding: z.string().trim().min(1).max(400).optional(),
            latencyMs: z.int().nonnegative().optional(),
            stagedBytes: z.int().nonnegative().optional(),
          })
          .strict()
          .refine(({ verdict, failure }) => Boolean(verdict) !== Boolean(failure)),
      )
      .optional(),
    referenceWarnings: z
      .array(
        z.object({ jobId: editorId, code: z.literal('reference_verification_pending') }).strict(),
      )
      .optional(),
    credits: z
      .object({
        reserved: productionCreditsSchema,
        consumed: productionCreditsSchema,
        headroom: z.int(),
        evidence: z.array(productionCreditEvidenceSchema),
      })
      .strict(),
  })
  .strict();

export const deepQcSpanSchema = z
  .object({
    startSeconds: z.number().nonnegative(),
    endSeconds: z.number().positive(),
  })
  .strict()
  .refine((span) => span.endSeconds > span.startSeconds, 'A span must have positive length');
export const deepQcMaxWindowsSchema = z.int().min(1).max(6);
export const deepQcRequestSchema = z
  .object({
    takeId: editorId,
    requiredSpans: z
      .array(
        z
          .object({
            range: deepQcSpanSchema,
            reason: z.enum(['quick_finding', 'shot_risk', 'pass0_signal', 'ai_cut_note']),
            refs: ids,
          })
          .strict(),
      )
      .min(1),
    maxWindows: deepQcMaxWindowsSchema.default(4),
  })
  .strict();
export const deepQcWindowSchema = z
  .object({
    range: deepQcSpanSchema,
    verdict: z.enum(['defect_clear', 'defect_possible', 'consistent', 'insufficient']),
  })
  .strict();
export const deepQcResultSchema = z
  .object({
    windows: z.array(deepQcWindowSchema).max(6),
    inspectedRanges: z.array(deepQcSpanSchema),
    coverageGaps: z.array(deepQcSpanSchema),
    sufficient: z.boolean(),
    verdict: z.enum(['defect_clear', 'defect_possible', 'consistent', 'insufficient_evidence']),
  })
  .strict();

export {
  subtitleDocumentRefSchema,
  subtitleStateSchema,
  type SubtitleDocumentRef,
  type SubtitleState,
} from './studio-editor';

export type ProductionRun = z.infer<typeof productionRunSchema>;
export type ProductionRunState = z.infer<typeof productionRunStateSchema>;
export type ProductionItem = z.infer<typeof productionItemSchema>;
export type ProductionItemState = z.infer<typeof productionItemStateSchema>;
export type ProductionJob = z.infer<typeof productionJobSchema>;
export type ProductionJobConfig = z.infer<typeof productionJobConfigSchema>;
export type ProductionDecision = z.infer<typeof productionDecisionSchema>;
export type ProductionCreditEvidence = z.infer<typeof productionCreditEvidenceSchema>;
export type ProductionEvent = z.infer<typeof productionEventSchema>;
export type ProductionBoardView = z.infer<typeof productionBoardViewSchema>;
export type OutboundDispatchManifest = z.infer<typeof outboundDispatchManifestSchema>;
export type DeepQcSpan = z.infer<typeof deepQcSpanSchema>;
export type DeepQcRequest = z.infer<typeof deepQcRequestSchema>;
export type DeepQcWindow = z.infer<typeof deepQcWindowSchema>;
export type DeepQcResult = z.infer<typeof deepQcResultSchema>;
