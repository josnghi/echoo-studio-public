import { z } from 'zod';
import {
  promptAssistPresetSchema,
  type PromptShotContext,
  type PromptAssistPreset,
  type PromptSkillVersion,
} from './studio-prompt-assist';
import type { PromptSource } from './prompt-source';

export const AI_QC_TIMEOUT_MS = 600_000;
// Speed-fix measurements: V3 (4 compact JPEGs) is the fastest completed variant.
export const AI_QC_DEFAULT_FRAME_COUNT = 4;
export const aiQcKeySchema = z
  .object({ contentId: z.string().min(1).max(200), assetId: z.string().min(1).max(200) })
  .strict();
export const aiQcShotContextSchema = z
  .object({
    sceneOrder: z.number().int().positive(),
    shotId: z.string().min(1).max(200),
  })
  .strict();
export type AiQcShotContext = z.infer<typeof aiQcShotContextSchema>;
export type AiQcSourceKey = AiQcKey & { shot?: AiQcShotContext | undefined };
export const aiQcRequestSchema = aiQcKeySchema
  .extend({
    shot: aiQcShotContextSchema.optional(),
    preset: promptAssistPresetSchema,
    frameCount: z.number().int().min(4).max(10).default(AI_QC_DEFAULT_FRAME_COUNT),
    fullSkills: z.boolean().default(false),
  })
  .strict();
export type AiQcKey = z.infer<typeof aiQcKeySchema>;
export type AiQcRequest = z.infer<typeof aiQcRequestSchema>;
export const aiQcCriteria = [
  'identity',
  'anatomy_hands',
  'physics_motion',
  'camera',
  'lighting_colour',
  'text_artifact',
  'prompt_adherence',
  'product_fidelity',
  'performance_emotion',
  'continuity',
] as const;
export const aiQcCriterionSchema = z.enum(aiQcCriteria);
// Old PNG evaluations remain readable; new evidence is JPEG without upscaling.
export const aiQcFrameNameSchema = z
  .string()
  .regex(/^(?:f(?:[1-9]|10)\.(?:jpg|png)|window-[1-6]-(?:grid|start|end)\.jpg)$/u);
export const aiQcFindingSchema = z
  .object({
    id: z.string().regex(/^finding[1-6]$/u),
    criterion: aiQcCriterionSchema,
    certainty: z.enum(['clear', 'possible']),
    severity: z.enum(['minor', 'major', 'critical']),
    frameFile: aiQcFrameNameSchema,
    relatedFrames: z.array(aiQcFrameNameSchema).max(9).default([]),
    timecode: z.string().min(1).max(32),
    observed: z.string().min(1).max(1000),
    whyItMatters: z.string().min(1).max(600),
    suggestedFix: z.string().min(1).max(500),
  })
  .strict();
const criterionResult = z
  .object({
    status: z.enum(['ok', 'defect', 'insufficient_evidence']),
    reason: z.string().min(1).max(600),
    frameFiles: z.array(aiQcFrameNameSchema).max(10),
  })
  .strict();
export const aiQcResultSchema = z
  .object({
    verdict: z.enum(['Đạt', 'Cần sửa', 'Loại']),
    score: z.number().min(0).max(10),
    criteria: z
      .object(
        Object.fromEntries(aiQcCriteria.map((key) => [key, criterionResult])) as Record<
          (typeof aiQcCriteria)[number],
          typeof criterionResult
        >,
      )
      .strict(),
    findings: z.array(aiQcFindingSchema).max(6),
    revisedPrompt: z.string().max(16000),
  })
  .strict();
export type AiQcResult = z.infer<typeof aiQcResultSchema>;
export const AI_QC_JSON_SCHEMA = z.toJSONSchema(aiQcResultSchema);
export type AiQcFrame = {
  file: string;
  seconds: number;
  timecode: string;
  sha256: string;
  bytes: number;
};
export type AiQcTemporalWindow = {
  startSeconds: number;
  endSeconds: number;
  grid: string;
  start: string;
  end: string;
  samples: number[];
};
export type AiQcTakeFacts = {
  projectId: string;
  contentId: string;
  shotId: string;
  sceneOrder: number;
  assetId: string;
  jobId: string | null;
  model: string | null;
  savedPrompt: string;
  maxPromptChars: number;
  context: PromptShotContext;
  promptSource: PromptSource | null;
  /** Optional only for evaluations saved before imported-footage QC existed. */
  takeOrigin?: 'generated' | 'imported';
  pass0: unknown;
};
export type AiQcDecision = {
  id: string;
  takeDigest: string;
  evaluationId: string;
  verdict: 'Đạt' | 'Loại';
  decidedAt: string;
};
export type AiQcJob = {
  id: string;
  input: AiQcRequest;
  state: 'running' | 'completed' | 'failed' | 'cancelled';
  startedAt: string;
  durationMs: number;
  message: string | null;
  takeDigest: string | null;
  facts: AiQcTakeFacts | null;
  frames: AiQcFrame[];
  contextFiles: PromptSkillVersion[];
  rawText: string;
  result: AiQcResult | null;
  missingFiles: string[];
  timings: {
    evidenceMs: number;
    contextStagingMs: number;
    startupMs: number | null;
    processingMs: number | null;
    totalMs: number;
    stagingStartedAt?: string | null;
    stagingFinishedAt?: string | null;
    agyStartedAt?: string | null;
    firstEventAt?: string | null;
    resultAt?: string | null;
  };
  supplier: { status: string; error: string | null; diagnostics: string[] } | null;
};
export type AiQcView = { job: AiQcJob | null; historyCount: number; decision: AiQcDecision | null };
export interface StudioAiQcClient {
  studioAiQcRequest?(input: AiQcRequest): Promise<AiQcView>;
  studioAiQcLatest?(input: AiQcKey): Promise<AiQcView>;
  studioAiQcGet?(input: { id: string }): Promise<AiQcView>;
  studioAiQcCancel?(input: { id: string }): Promise<AiQcView>;
  studioAiQcDecide?(input: { id: string; verdict: 'Đạt' | 'Loại' }): Promise<AiQcView>;
  studioAiQcFrameUrl?(id: string, file: string): string;
}
export type AiQcPreset = PromptAssistPreset;
