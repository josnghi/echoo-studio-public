import { z } from 'zod';
import { productionQcFrameSchema } from './production-run';
import { aiCutProposalSchema } from './ai-cut';
import {
  editorId,
  editorDigest,
  editorRevision,
  editorTicks,
  editorRational,
  timelineDocumentV1Schema,
  editorProposalSourceBindingSchema,
  type EditProposalV1,
} from './studio-editor';
import {
  qcAnalysisIdentityV1Schema,
  qcTechnicalProbeConfigV1Schema,
  qcTemporalRangeV1Schema,
  type QCRepositoryPort,
  type QCProbeRequest,
  type QCEvaluation,
} from './cinematic-qc';
import { shotIntentSnapshotRefV1Schema, productionAssetRefV1Schema } from './production-boundary';
import { workflowManifestV1Schema, type WorkflowStepOutcome } from './workflow-manifest';
import { deepQcResultSchema, deepQcSpanSchema } from './production-run';
import { promptAssistPresetSchema } from './studio-prompt-assist';
export class WorkflowRuntimeError extends Error {
  public constructor(public readonly code: string) {
    super(code);
    this.name = 'WorkflowRuntimeError';
  }
}
export const WORKFLOW_RUNTIME_PROFILE = Object.freeze({
  version: 1,
  items: 64,
  steps: 128,
  queuedRuns: 16,
  jsonBytes: 1048576,
  checkpointBytes: 4096,
  checkpoints: 64,
  attempts: 3,
  qcMs: 300000,
  proposalMs: 30000,
  runMs: 1800000,
  leaseMs: 30000,
  heartbeatMs: 5000,
});
export const WORKFLOW_LOCAL_KINDS = ['technical_analysis', 'technical_trim_proposal'] as const;
export const WORKFLOW_PHASES = [
  'prepared',
  'before_local_work',
  'qc_attempt_bound',
  'local_result_verified',
  'before_proposal_commit',
  'output_committed',
  'cancelled',
  'recovery_classified',
] as const;
export type WorkflowPhase = (typeof WORKFLOW_PHASES)[number];
const target = z
  .object({
    contentId: editorId,
    assemblyId: editorId,
    assemblyRevision: editorRevision,
    timelineId: editorId,
    timelineRevision: editorRevision,
    documentDigest: z.string().regex(/^[a-f0-9]{64}$/u),
    document: timelineDocumentV1Schema,
  })
  .strict();
export const workflowItemInputSchema = z
  .object({
    itemId: editorId,
    ownerId: editorId,
    sourceId: editorId,
    stepIds: z.array(editorId).min(1).max(2),
    identity: qcAnalysisIdentityV1Schema,
    intent: shotIntentSnapshotRefV1Schema,
    asset: productionAssetRefV1Schema,
    clipRange: qcTemporalRangeV1Schema,
    config: qcTechnicalProbeConfigV1Schema,
    target: target.optional(),
    sourceBindings: z.array(editorProposalSourceBindingSchema).max(512),
    clipId: editorId.optional(),
    segmentTimebase: editorRational.optional(),
    requiredDuration: z.object({ frames: editorTicks, fps: editorRational }).strict().optional(),
  })
  .strict();
export const workflowRunStartV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    clientRequestId: editorId,
    manifest: workflowManifestV1Schema,
    executionInput: z
      .object({
        schemaVersion: z.literal(1),
        items: z.array(workflowItemInputSchema).min(1).max(64),
      })
      .strict(),
  })
  .strict();
export type WorkflowRunStartV1 = z.infer<typeof workflowRunStartV1Schema>;
export type WorkflowItemInput = z.infer<typeof workflowItemInputSchema>;
export type WorkflowClaim = {
  runId: string;
  itemId: string;
  stepId: string;
  attemptId: string;
  owner: string;
  epoch: number;
  ordinal: number;
  operationKey: string;
  trimProfile: { id: string; version: number; digest: string };
  kind: (typeof WORKFLOW_LOCAL_KINDS)[number];
  deadlineAt: string;
  createdAt: string;
  input: WorkflowItemInput;
};
export const WORKFLOW_AI_QC_DEADLINES = {
  ai_qc_quick: 600_000,
  ai_qc_deep: 900_000,
  ai_cut_proposal: 600_000,
} as const;
export const workflowAiQcInputSchema = z
  .object({
    schemaVersion: z.literal(1),
    productionRunId: editorId,
    itemId: editorId,
    kind: z.enum(['ai_qc_quick', 'ai_qc_deep']),
    workspaceId: editorId,
    ownerId: editorId,
    sourceId: editorId,
    projectId: editorId,
    contentId: editorId,
    shotId: editorId,
    sceneOrder: z.int().positive(),
    assetId: editorId,
    fileSha256: editorDigest,
    holdout: z.boolean(),
    seal: z
      .object({ takeId: editorId, fileSha256: editorDigest, annotationSha: editorDigest })
      .strict()
      .nullable(),
    preset: promptAssistPresetSchema,
    frameCount: z.int().min(4).max(10).default(6),
    riskTagged: z.boolean(),
    span: deepQcSpanSchema,
    retryId: editorId.optional(),
  })
  .strict();
export type WorkflowAiQcInput = z.infer<typeof workflowAiQcInputSchema>;
export const workflowAiCutInputSchema = workflowAiQcInputSchema
  .omit({ frameCount: true, riskTagged: true, retryId: true })
  .extend({
    kind: z.literal('ai_cut_proposal'),
    filmAssemblyId: editorId,
    filmTimelineId: editorId,
    filmRevision: z.int().positive(),
    shotKey: z.string().min(1).max(200),
  });
export const workflowAiInputSchema = z.discriminatedUnion('kind', [
  workflowAiQcInputSchema,
  workflowAiCutInputSchema,
]);
export type WorkflowAiCutInput = z.infer<typeof workflowAiCutInputSchema>;
export type WorkflowAiInput = z.infer<typeof workflowAiInputSchema>;
export type WorkflowAiClaim = Omit<WorkflowClaim, 'kind' | 'input' | 'trimProfile'> & {
  kind: WorkflowAiQcInput['kind'];
  input: WorkflowAiQcInput;
};
export type WorkflowAiCutClaim = Omit<WorkflowAiClaim, 'kind' | 'input'> & {
  kind: 'ai_cut_proposal';
  input: WorkflowAiCutInput;
};
export type WorkflowExecutionClaim = WorkflowClaim | WorkflowAiClaim | WorkflowAiCutClaim;
export function isWorkflowAiClaim(
  claim: WorkflowExecutionClaim,
): claim is WorkflowAiClaim | WorkflowAiCutClaim {
  return (
    claim.kind === 'ai_qc_quick' || claim.kind === 'ai_qc_deep' || claim.kind === 'ai_cut_proposal'
  );
}
export const workflowAiQcResultSchema = z
  .object({
    verdict: z.enum(['consistent', 'defect_possible', 'defect_clear', 'insufficient_evidence']),
    coverage: deepQcResultSchema.optional(),
    finding: z.string().trim().min(1).max(400).optional(),
    findingAtSeconds: z.number().nonnegative().optional(),
    frames: z.array(productionQcFrameSchema).max(10).optional(),
    findingFrame: productionQcFrameSchema.optional(),
    escalate: z.boolean(),
    latencyMs: z.int().nonnegative(),
    stagedBytes: z.int().nonnegative(),
  })
  .strict();
export type WorkflowAiQcResult = z.infer<typeof workflowAiQcResultSchema>;
export const workflowAiCutResultSchema = z
  .object({
    proposal: aiCutProposalSchema,
    latencyMs: z.int().nonnegative(),
    stagedBytes: z.int().nonnegative(),
  })
  .strict();
export type WorkflowAiCutResult = z.infer<typeof workflowAiCutResultSchema>;
export const workflowOutputSchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('ai_cut'),
      outcome: z.literal('completed'),
      digest: editorDigest,
      result: workflowAiCutResultSchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal('ai_qc'),
      outcome: z.enum(['completed', 'insufficient']),
      digest: editorDigest,
      result: workflowAiQcResultSchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal('qc_pass0'),
      outcome: z.enum([
        'completed',
        'failed',
        'insufficient',
        'needs_review',
        'blocked',
        'cancelled',
      ]),
      qcAttemptId: editorId,
      digest: editorDigest,
    })
    .strict(),
  z
    .object({
      kind: z.literal('editor_proposal'),
      outcome: z.literal('completed'),
      proposalId: editorId,
      receiptId: editorId,
      digest: editorDigest,
    })
    .strict(),
  z
    .object({
      kind: z.literal('outcome'),
      outcome: z.enum(['failed', 'insufficient', 'needs_review', 'blocked', 'cancelled']),
      reason: editorId,
      digest: editorDigest,
    })
    .strict(),
]);
export type WorkflowOutput = z.infer<typeof workflowOutputSchema>;
export type WorkflowRunView = {
  runId: string;
  state: string;
  cancelRequested: boolean;
  revision: number;
  items: Array<{ itemId: string; state: string }>;
  steps: Array<{
    stepId: string;
    itemId: string;
    state: string;
    attemptCount: number;
    reason: string | null;
  }>;
  outputs: WorkflowOutput[];
};
export interface WorkflowClock {
  now(): Date;
}
export interface WorkflowScheduler {
  schedule(callback: () => void, delayMs: number): unknown;
  cancel(handle: unknown): void;
}
export interface WorkflowRuntimePort {
  replayStart(request: WorkflowRunStartV1): WorkflowRunView | null;
  start(request: WorkflowRunStartV1): WorkflowRunView;
  get(runId: string): WorkflowRunView;
  cancel(runId: string): WorkflowRunView;
  claim(owner: string): WorkflowClaim | null;
  claimWork?(owner: string): WorkflowExecutionClaim | null;
  startAi?(input: WorkflowAiInput): WorkflowRunView;
  publishAi?(claim: WorkflowAiClaim, result: WorkflowAiQcResult): void;
  publishAiCut?(claim: WorkflowAiCutClaim, result: WorkflowAiCutResult): void;
  heartbeat(claim: WorkflowExecutionClaim): void;
  checkpoint(claim: WorkflowExecutionClaim, phase: WorkflowPhase): void;
  recover(): void;
  fail(claim: WorkflowExecutionClaim, reason: string, retryable?: boolean): void;
  publishQC(claim: WorkflowClaim, evaluation: QCEvaluation): void;
  publishProposal(claim: WorkflowClaim, proposal: EditProposalV1): void;
  publishOutcome(claim: WorkflowClaim, outcome: WorkflowStepOutcome, reason: string): void;
  qcFor(claim: WorkflowClaim): QCRepositoryPort;
  recoverQC(claim: WorkflowClaim): QCEvaluation | null;
  analysisFor(claim: WorkflowClaim): QCEvaluation;
  verifyPins(claim: WorkflowExecutionClaim): void;
}
export interface WorkflowLocalHostPort {
  /** Trusted managed paths/tool directory never enter snapshots, status or checkpoints. */
  resolveProbe(item: WorkflowItemInput, signal?: AbortSignal): Promise<QCProbeRequest>;
  releaseProbe?(item: WorkflowItemInput): void;
}
