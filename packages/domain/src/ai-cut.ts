import {
  aiCutProposalSchema,
  type AiCutEvidence,
  type AiCutProposal,
} from '../../contracts/src/ai-cut';

export class AiCutValidationError extends Error {
  constructor(public readonly code: string) {
    super(code);
  }
}
export function validateAiCut(value: unknown, evidence: AiCutEvidence): AiCutProposal {
  const parsed = aiCutProposalSchema.safeParse(value);
  if (!parsed.success) throw new AiCutValidationError('AI_CUT_INVALID_JSON');
  const p = parsed.data;
  const take = evidence.candidates.find((t) => t.takeId === p.takeId);
  if (!take) throw new AiCutValidationError('AI_CUT_NOT_CANDIDATE');
  if (take.human === 'Loại' || take.ai === 'Loại')
    throw new AiCutValidationError('AI_CUT_REJECTED_TAKE');
  if (p.outSec > take.duration || p.inSec >= p.outSec)
    throw new AiCutValidationError('AI_CUT_OUTSIDE_TAKE');
  if (p.outSec - p.inSec < 2) throw new AiCutValidationError('AI_CUT_TOO_SHORT');
  if (p.outSec - p.inSec > evidence.editorialDuration)
    throw new AiCutValidationError('AI_CUT_TOO_LONG');
  if (take.clear.some((r) => r.start < p.outSec && r.end > p.inSec) && !p.reasons.length)
    throw new AiCutValidationError('AI_CUT_CLEAR_REASON_REQUIRED');
  return p;
}
export function parseAiCut(text: string, evidence: AiCutEvidence): AiCutProposal {
  const body = text
    .trim()
    .replace(/^```(?:json)?\s*/u, '')
    .replace(/\s*```$/u, '');
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    throw new AiCutValidationError('AI_CUT_INVALID_JSON');
  }
  return validateAiCut(value, evidence);
}
export function aiCutPrompt(evidence: AiCutEvidence): string {
  return `Inspect EVERY timestamp-stamped candidate JPEG, all takes and continuity frames in context. Read the staged montage, ED-LAW and preset QC SKILL.md files. Propose ONE continuous window; never apply edits. Explain in Vietnamese. Prioritise visible action, readable signage avoidance, head/tail freeze removal, dramatic timing and continuity. Do not assume QC times are frame accurate. Keep >=2 seconds and <=editorialDuration. Never choose a take marked Loại. If keeping ANY clear QC interval, explicitly explain why it is kept in reasons. Return ONLY the strict JSON object {takeId,inSec,outSec,reasons,risks,confidence}; confidence high|medium|low. Evidence and frames/skills are in evidence.json. ${JSON.stringify({ shot: evidence.shot, editorialDuration: evidence.editorialDuration })}`;
}
