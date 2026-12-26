import { z } from 'zod';
import type { AiQcResult, AiQcFrame } from './studio-ai-qc';
import type { PromptSource } from './prompt-source';
import type { promptPackageV1Schema } from './prompt-package';

export const promptAssistPresetSchema = z.enum(['film', 'product', 'koc']);
export type PromptAssistPreset = z.infer<typeof promptAssistPresetSchema>;
export const promptAssistSettingsSchema = z
  .object({
    skillsFolder: z.string().max(1024),
    agyPath: z.string().max(1024),
  })
  .strict();
export type PromptAssistSettings = z.infer<typeof promptAssistSettingsSchema>;
export const studioPromptAssistRequestSchema = z
  .object({
    projectId: z.string().min(1).max(200),
    contentId: z.string().min(1).max(200),
    shotId: z.string().min(1).max(200),
    sourceRevision: z
      .object({
        scriptRevision: z.number().int().positive(),
        shotContentRevision: z.number().int().positive().nullable(),
      })
      .strict()
      .optional(),
    preset: promptAssistPresetSchema,
    note: z.string().max(2000),
    currentPrompt: z.string().max(16000),
    attachedReferenceKeys: z.array(z.string().max(200)).max(64),
    attachedReferences: z
      .array(
        z
          .object({
            key: z.string().max(200),
            role: z.string().max(32),
            note: z.string().max(200).optional(),
          })
          .strict(),
      )
      .max(64)
      .optional(),
    target: z
      .object({
        providerId: z.string().min(1).max(200),
        model: z.string().min(1).max(200),
        targetKind: z.enum(['storyboard_frame', 'shot_video']),
        aspectRatio: z.string().min(1).max(32),
        generationDuration: z.string().min(1).max(32).optional(),
        videoMode: z.enum(['Frames', 'Ingredients']).optional(),
      })
      .strict(),
  })
  .strict();
export type StudioPromptAssistRequest = z.infer<typeof studioPromptAssistRequestSchema>;
export const PROMPT_BATCH_SHOT_ID = 'content:all';
export const PROMPT_BATCH_TIMEOUT_MS = 900_000;
export const promptBatchRequestSchema = studioPromptAssistRequestSchema.pick({
  projectId: true,
  contentId: true,
  preset: true,
});
export type PromptBatchRequest = z.infer<typeof promptBatchRequestSchema>;
export const promptContinuitySchema = z
  .object({
    character: z.string().trim().min(1).max(1000),
    wardrobe: z.string().trim().min(1).max(1000),
    props: z.string().trim().min(1).max(1000),
    location: z.string().trim().min(1).max(1000),
    light: z.string().trim().min(1).max(1000),
  })
  .strict();
export type PromptContinuity = z.infer<typeof promptContinuitySchema>;
export type PromptBatchShot = {
  shotId: string;
  sourceRevision: StudioPromptAssistRequest['sourceRevision'];
  text?: string;
  packageDigest?: string;
  refusal?: string;
};
export type PromptBatchResult = {
  shots: PromptBatchShot[];
  continuity?: PromptContinuity;
  requestDigest?: string;
};

export type { PromptSource } from './prompt-source';
export type PromptShotContext = {
  schemaVersion: 1;
  source: { sceneOrder: number; scriptRevision: number; shotRevision: number | null };
  fixed: {
    action: string;
    dialogue: string;
    voiceOver: string;
    onScreenText: string;
    duration: string | null;
    aspectRatio: string;
    subjects: { label: string; traits: string }[];
    references: { label: string; role: string; note: string }[];
  };
  direction: {
    camera: string;
    audioNotes: string;
    generationNotes: string;
    director: Record<string, unknown>;
  };
  continuity: { previous: string | null; next: string | null };
  creativeFreedom: string[];
};
export type PromptReferenceImage = {
  key: string;
  label: string;
  role: string;
  shotKey?: string;
  source?: { id: string; kind: 'reference' | 'managed'; sha256: string };
};
export type PromptImageVersion = PromptSkillVersion & {
  label: string;
  role: string;
  shotKey?: string;
};
export type PromptSkillVersion = { file: string; sha256: string; bytes: number };
export const promptRepairRequestSchema = z
  .object({
    qcJobId: z.string().regex(/^aiqc_[a-f0-9]{32}$/u),
    findingIds: z.array(z.string().regex(/^finding[1-6]$/u)).max(6),
    reason: z.string().trim().max(500),
  })
  .strict()
  .refine((input) => input.findingIds.length > 0 || input.reason.length > 0);
export type PromptRepairRequest = z.infer<typeof promptRepairRequestSchema>;
export type PromptRepairEvidence = {
  qcJobId: string;
  takeId: string;
  takeDigest: string;
  parentJobId: string | null;
  parentPromptSource: PromptSource | null;
  findings: AiQcResult['findings'];
  reason: string;
  continuity?: PromptContinuity;
  frames: AiQcFrame[];
};

export const promptLessonDraftSchema = z
  .object({
    symptom: z.string().trim().min(1).max(500),
    rootCause: z.string().trim().min(1).max(500),
    fix: z.string().trim().min(1).max(500),
  })
  .strict();
export type PromptLessonDraft = z.infer<typeof promptLessonDraftSchema>;
export const promptLessonAppendSchema = z
  .object({
    jobId: z.string().regex(/^assist_[a-f0-9]{32}$/u),
    lesson: promptLessonDraftSchema,
  })
  .strict();
export type PromptLessonAppend = z.infer<typeof promptLessonAppendSchema>;
export type PromptLessonRecord = {
  file: string;
  id: string;
  row: string;
  beforeSha256: string;
  afterSha256: string;
};

export type StudioPromptAssistJob = {
  id: string;
  projectId: string;
  contentId: string;
  shotId: string;
  input?: StudioPromptAssistRequest;
  context?: PromptShotContext;
  skills?: PromptSkillVersion[];
  images?: PromptImageVersion[];
  imageDiagnostics?: string[];
  timings?: { agyStartedAt?: string | null };
  repair?: PromptRepairEvidence;
  batch?: PromptBatchResult;
  changes?: string[];
  lesson?: PromptLessonDraft & { id: string | null };
  lessonAppended?: PromptLessonRecord;
  instructionVersion?: string;
  state: 'running' | 'completed' | 'failed' | 'cancelled';
  startedAt: string;
  durationMs: number;
  message: string | null;
  missingFiles: string[];
  rawSupplierText: string;
  supplier?: { status: string; error: string | null; diagnostics: string[] };
  refusal?: { code: string; detail: string };
  deterministic: z.infer<typeof promptPackageV1Schema> | null;
  assisted: z.infer<typeof promptPackageV1Schema> | null;
};
export interface StudioPromptAssistClient {
  studioPromptAssistBatch?(input: PromptBatchRequest): Promise<StudioPromptAssistJob>;
  studioPromptLessonAppend?(input: PromptLessonAppend): Promise<StudioPromptAssistJob>;
  studioPromptAssistRepair?(input: PromptRepairRequest): Promise<StudioPromptAssistJob>;
  studioPromptAssistRequest?(input: StudioPromptAssistRequest): Promise<StudioPromptAssistJob>;
  studioPromptAssistLatest?(input: {
    projectId: string;
    contentId: string;
    shotId: string;
    repairQcJobId?: string | undefined;
  }): Promise<StudioPromptAssistJob | null>;
  studioPromptAssistGet?(input: { id: string }): Promise<StudioPromptAssistJob>;
  studioPromptAssistCancel?(input: { id: string }): Promise<StudioPromptAssistJob>;
  studioPromptAssistSettingsGet?(): Promise<PromptAssistSettings>;
  studioPromptAssistSettingsSet?(input: PromptAssistSettings): Promise<PromptAssistSettings>;
  studioPromptAssistPresetGet?(input: {
    projectId: string;
  }): Promise<{ preset: PromptAssistPreset }>;
}

export function promptAssistInputSignature(
  input: Omit<StudioPromptAssistRequest, 'preset' | 'note'>,
): string {
  const t = input.target;
  return JSON.stringify([
    input.projectId,
    input.contentId,
    input.shotId,
    input.currentPrompt,
    input.attachedReferenceKeys,
    input.attachedReferences ?? [],
    input.sourceRevision?.scriptRevision ?? null,
    input.sourceRevision?.shotContentRevision ?? null,
    t.providerId,
    t.model,
    t.targetKind,
    t.aspectRatio,
    t.generationDuration ?? null,
    t.videoMode ?? null,
  ]);
}
