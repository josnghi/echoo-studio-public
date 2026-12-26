import { z } from 'zod';
import { promptAssistPresetSchema, type PromptSkillVersion } from './studio-prompt-assist';
import type { AiQcJob, AiQcTakeFacts, AiQcFrame } from './studio-ai-qc';
import type { DraftShotSummary } from './ai-draft-cut';
import type { EditorCommandResult } from './studio-editor';
import type { SupplierCliIdentity } from './supplier-cli';

export const aiCutShotSchema = z
  .object({ sceneOrder: z.number().int().positive(), key: z.string().min(1).max(200) })
  .strict();
export type AiCutShotKey = z.infer<typeof aiCutShotSchema>;
export const aiCutRequestSchema = z
  .object({
    contentId: z.string().min(1).max(200),
    preset: promptAssistPresetSchema,
    shots: z.array(aiCutShotSchema).min(1).max(256),
    filmAssemblyId: z.string().min(1).max(200).nullable().default(null),
  })
  .strict();
export type AiCutRequest = z.infer<typeof aiCutRequestSchema>;
export const aiCutProposalSchema = z
  .object({
    takeId: z.string().min(1).max(200),
    inSec: z.number().finite().nonnegative(),
    outSec: z.number().finite().positive(),
    reasons: z.array(z.string().trim().min(1).max(2000)).max(32),
    risks: z.array(z.string().trim().min(1).max(2000)).max(32),
    confidence: z.enum(['high', 'medium', 'low']),
  })
  .strict();
export type AiCutProposal = z.infer<typeof aiCutProposalSchema>;
export const AI_CUT_JSON_SCHEMA = z.toJSONSchema(aiCutProposalSchema);
export type AiCutCandidate = {
  takeId: string;
  digest: string;
  duration: number;
  human: 'Đạt' | 'Loại' | null;
  ai: 'Đạt' | 'Cần sửa' | 'Loại' | null;
  clear: { start: number; end: number; reason: string }[];
  edges: { start: number; end: number; reason: string }[];
  facts: AiQcTakeFacts;
  findings: unknown[];
};
export type AiCutEvidence = {
  shot: AiCutShotKey;
  editorialDuration: number;
  candidates: AiCutCandidate[];
  continuity: { role: 'previous' | 'next'; takeId: string; digest: string; seconds: number }[];
  continuityOmissions?: {
    role: 'previous' | 'next';
    reason: 'no_chosen_window' | 'segment_unavailable' | 'take_unavailable' | 'frame_unavailable';
  }[];
  partA: DraftShotSummary | null;
};
export type AiCutJob = {
  id: string;
  contentId: string;
  preset: AiCutRequest['preset'];
  shot: AiCutShotKey;
  filmAssemblyId: string | null;
  state: 'queued' | 'running' | 'paused' | 'completed' | 'failed' | 'cancelled';
  review: 'pending' | 'applied' | 'rejected' | 'undone';
  startedAt: string;
  evidenceHash: string | null;
  evidence: AiCutEvidence | null;
  frames: (AiQcFrame & { takeId: string; role: 'candidate' | 'previous' | 'next' })[];
  skills: PromptSkillVersion[];
  model: string | null;
  supplierIdentity?: SupplierCliIdentity;
  proposal: AiCutProposal | null;
  message: string | null;
  timings: AiQcJob['timings'];
  application: EditorCommandResult | null;
};
export interface StudioAiCutClient {
  studioAiCutRequest?(input: AiCutRequest): Promise<AiCutJob[]>;
  studioAiCutList?(input: { contentId: string }): Promise<AiCutJob[]>;
  studioAiCutCancel?(input: { id: string }): Promise<AiCutJob>;
  studioAiCutResume?(input: { id: string }): Promise<AiCutJob>;
  studioAiCutReview?(input: { id: string; action: 'apply' | 'reject' | 'undo' }): Promise<AiCutJob>;
}
