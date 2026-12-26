import {
  aiQcCriteria,
  type AiQcResult,
  type AiQcTakeFacts,
  type AiQcFrame,
  type AiQcJob,
} from '../../packages/contracts/src/studio-ai-qc';
export const qcFrames: AiQcFrame[] = Array.from({ length: 6 }, (_, i) => ({
  file: `f${String(i + 1)}.png`,
  seconds: i,
  timecode: `00:0${String(i)}.000`,
  sha256: 'a'.repeat(64),
  bytes: 20,
}));
export const qcFacts: AiQcTakeFacts = {
  projectId: 'project',
  contentId: 'content',
  shotId: 'shot',
  sceneOrder: 1,
  assetId: 'take',
  jobId: 'job',
  model: 'Omni 1.2 Flash',
  savedPrompt: 'Tiểu Hoa walks along the beach.',
  maxPromptChars: 4000,
  promptSource: null,
  pass0: { ebur128: { integratedLufs: -14 } },
  context: {
    schemaVersion: 1,
    source: { sceneOrder: 1, scriptRevision: 1, shotRevision: 1 },
    fixed: {
      action: 'Walk along beach',
      dialogue: '',
      voiceOver: '',
      onScreenText: '',
      duration: '8s',
      aspectRatio: '9:16',
      subjects: [{ label: 'Tiểu Hoa', traits: '' }],
      references: [{ label: 'Tiểu Hoa', role: 'character', note: '' }],
    },
    direction: { camera: '', audioNotes: '', generationNotes: '', director: {} },
    continuity: { previous: null, next: null },
    creativeFreedom: [],
  },
};
export function qcResult(): AiQcResult {
  return {
    verdict: 'Đạt',
    score: 10,
    findings: [],
    revisedPrompt: qcFacts.savedPrompt,
    criteria: Object.fromEntries(
      aiQcCriteria.map((key) => [
        key,
        { status: 'insufficient_evidence', reason: 'Sparse frames', frameFiles: [] },
      ]),
    ) as unknown as AiQcResult['criteria'],
  };
}
export function qcJob(overrides: Partial<AiQcJob> = {}): AiQcJob {
  return {
    id: 'aiqc_' + '1'.repeat(32),
    input: {
      contentId: 'content',
      assetId: 'take',
      preset: 'film',
      frameCount: 6,
      fullSkills: false,
    },
    state: 'completed',
    startedAt: new Date().toISOString(),
    durationMs: 20,
    takeDigest: 'b'.repeat(64),
    facts: qcFacts,
    frames: qcFrames,
    contextFiles: [],
    rawText: '',
    result: qcResult(),
    missingFiles: [],
    message: null,
    supplier: null,
    timings: { evidenceMs: 2, contextStagingMs: 1, startupMs: 2, processingMs: 10, totalMs: 20 },
    ...overrides,
  };
}
