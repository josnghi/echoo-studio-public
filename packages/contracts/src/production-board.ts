import { z } from 'zod';
import {
  productionBoardViewSchema,
  productionCreditClassSchema,
  productionDecisionSchema,
  productionRunStateSchema,
} from './production-run';
import { editorDigest, editorId, editorRevision } from './studio-editor';
import { aiCutProposalSchema } from './ai-cut';

export const productionDraftSchema = z
  .object({
    commandId: editorId,
    assemblyId: editorId,
    timelineId: editorId,
    timelineRevision: editorRevision,
    title: z.string().min(1),
  })
  .strict();

export const productionFinishingSchema = z
  .object({
    timelineRevision: editorRevision,
    audioPlanApplied: z.boolean(),
    subtitleState: z.enum(['none', 'current', 'needs_reconform']),
  })
  .strict();

const productionBriefJobSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('running'), id: z.uuid(), startedAt: z.iso.datetime() }).strict(),
  z
    .object({
      status: z.enum(['failed', 'timeout', 'cancelled']),
      code: z.string(),
      importerError: z.string().nullable(),
    })
    .strict(),
]);

export type ProductionBriefJob = z.infer<typeof productionBriefJobSchema>;

const productionBriefPreviewSchema = z.object({
  briefRevision: editorRevision,
  scriptRevision: editorRevision,
  scriptDigest: z.string().regex(/^[a-f0-9]{64}$/u),
  preview: z.object({
    title: z.string(),
    summary: z.string(),
    scenes: z.array(
      z.object({
        sceneOrder: z.int().positive(),
        title: z.string(),
        shots: z
          .array(
            z.object({
              shotOrder: z.int().positive(),
              visualDescription: z.string(),
              durationSeconds: z.number().positive(),
            }),
          )
          .optional(),
      }),
    ),
  }),
});

export const productionWorkspaceBoardSchema = productionBoardViewSchema
  .extend({
    scriptRevision: editorRevision.nullable(),
    canUseExistingScript: z.boolean().optional(),
    briefJob: productionBriefJobSchema.optional(),
    briefPreview: productionBriefPreviewSchema.optional(),
    promptJob: z.object({ id: z.uuid(), startedAt: z.iso.datetime() }).strict().optional(),
    promptBatch: z
      .object({
        id: editorId,
        shots: z.array(z.object({ itemId: editorId, text: z.string().nullable() }).strict()),
      })
      .strict()
      .optional(),
    liveAvailable: z.boolean().optional(),
    qualityPending: z.array(editorId).optional(),
    availableTakes: z
      .array(
        z
          .object({
            id: editorId,
            sha256: editorDigest,
            label: z.string(),
            durationMs: z.number().positive().nullable().optional(),
            durationEstimated: z.boolean().optional(),
            hasPreview: z.boolean().optional(),
            shotId: editorId.nullable().optional(),
          })
          .strict(),
      )
      .optional(),
    shots: z.array(
      z
        .object({
          itemId: editorId,
          shotId: editorId.optional(),
          shotOrder: z.int().positive(),
          sceneOrder: z.int().positive(),
          description: z.string(),
          durationSeconds: z.number().positive(),
          takeId: editorId.nullable(),
        })
        .strict(),
    ),
    approvals: z.array(
      z
        .object({
          jobId: editorId,
          expiresAt: z.iso.datetime(),
          hold: z
            .object({
              amount: z.int().nonnegative(),
              disposition: z.enum(['held', 'unresolved', 'released']),
            })
            .strict()
            .nullable(),
        })
        .strict(),
    ),
    draft: productionDraftSchema.nullable(),
    finishing: productionFinishingSchema.optional(),
    pauseFailure: z.object({ code: z.string(), count: z.int().positive() }).strict().nullable(),
    cutProposals: z.array(
      z
        .object({
          itemId: editorId,
          workflowRunId: editorId,
          state: z.string(),
          filmRevision: editorRevision,
          applicable: z.boolean(),
          proposal: aiCutProposalSchema.nullable(),
        })
        .strict(),
    ),
    cutUndoCommand: editorId.nullable(),
    report: z
      .object({
        runId: editorId,
        stageTimes: z.array(
          z.object({ state: productionRunStateSchema, elapsedMs: z.int().nonnegative() }).strict(),
        ),
        creditByClass: z.array(
          z
            .object({
              kind: productionCreditClassSchema,
              jobs: z.int().positive(),
              amount: z.int().nonnegative().nullable(),
            })
            .strict(),
        ),
        quality: productionBoardViewSchema.shape.quality.unwrap(),
        verdicts: z.array(productionDecisionSchema),
        repairs: z.array(
          z
            .object({
              jobId: editorId,
              itemId: editorId,
              repairId: editorId,
              parentTakeId: editorId.nullable(),
            })
            .strict(),
        ),
        omissions: z.array(productionDecisionSchema),
        decisions: z.array(productionDecisionSchema),
      })
      .strict(),
  })
  .strict();

export type ProductionWorkspaceBoard = z.infer<typeof productionWorkspaceBoardSchema>;
export type ProductionDraft = z.infer<typeof productionDraftSchema>;
