import type { AiCutEvidence } from '../../packages/contracts/src/ai-cut';
import { qcFacts } from './ai-qc';
export const cutEvidence = (): AiCutEvidence => ({
  shot: { sceneOrder: 1, key: 'legacy_primary' },
  editorialDuration: 6,
  partA: null,
  continuity: [],
  candidates: [
    {
      takeId: 'take_a',
      digest: 'a'.repeat(64),
      duration: 8,
      human: null,
      ai: 'Đạt',
      edges: [],
      clear: [{ start: 4.5, end: 6, reason: 'biển chữ' }],
      facts: qcFacts,
      findings: [],
    },
  ],
});
