/** Browser-facing contracts and pure helpers for production, QC, and Film finishing. */
export type { AiCutJob, AiCutShotKey } from '../../../contracts/src/ai-cut';
export { FILM_BGM_REPEAT_LIMIT } from '../../../contracts/src/editor-import-audio';
export { flowVideoQuote, isAllowedVideoEstimate } from '../../../contracts/src/flow-video-quote';
export type { PresenceStateView } from '../../../contracts/src/presence';
export { productionWorkspaceBoardSchema } from '../../../contracts/src/production-board';
export type { ProductionWorkspaceBoard } from '../../../contracts/src/production-board';
export { productionRunSchema } from '../../../contracts/src/production-run';
export type {
  ProductionBoardView,
  ProductionRunState,
} from '../../../contracts/src/production-run';
export type { PromptSource } from '../../../contracts/src/prompt-source';
export { providerDurationValues } from '../../../contracts/src/studio';
export type {
  StudioContentView,
  StudioDraftConfiguration,
  StudioDraftKey,
  StudioGenerationDraft,
} from '../../../contracts/src/studio';
export { AI_QC_DEFAULT_FRAME_COUNT } from '../../../contracts/src/studio-ai-qc';
export type {
  AiQcKey,
  AiQcPreset,
  AiQcShotContext,
  AiQcView,
  StudioAiQcClient,
} from '../../../contracts/src/studio-ai-qc';
export {
  EDITOR_LIMITS,
  SUBTITLE_CUE_LIMIT,
  SUBTITLE_LINE_LENGTH,
  SUBTITLE_MINIMUM_MS,
  subtitleHasBurnInBraces,
} from '../../../contracts/src/studio-editor';
export type { EditorLibraryView } from '../../../contracts/src/studio-editor';
export type { SceneGenerationPlan } from '../../../contracts/src/studio-generation-plan';
export {
  PROMPT_BATCH_SHOT_ID,
  promptAssistInputSignature,
} from '../../../contracts/src/studio-prompt-assist';
export type {
  PromptAssistPreset,
  PromptAssistSettings,
  PromptBatchShot,
  PromptRepairRequest,
  StudioPromptAssistClient,
  StudioPromptAssistJob,
  StudioPromptAssistRequest,
} from '../../../contracts/src/studio-prompt-assist';
export {
  planVoiceRecording,
  voiceLineMatches,
  voiceLinesForScene,
} from '../../../domain/src/audio-voice-lines';
export type { VoiceLine } from '../../../domain/src/audio-voice-lines';
export { FILM_TRUE_PEAK_CEILING_DBTP } from '../../../domain/src/render-loudness';
export { aiQcRepairDraft } from '../../../domain/src/studio-ai-qc';
