import { describe, expect, it } from 'vitest';
import { parseAiCut, validateAiCut } from '../../packages/domain/src/ai-cut';
import { cutEvidence as evidenceFixture } from '../helpers/ai-cut';
const proposal = {
  takeId: 'take_a',
  inSec: 0,
  outSec: 4,
  reasons: ['Kết thúc trước biển chữ'],
  risks: [],
  confidence: 'high',
};
describe('AI cut domain', () => {
  it('accepts a valid strict proposal and a real-style fenced JSON object', () => {
    expect(validateAiCut(proposal, evidenceFixture()).outSec).toBe(4);
    expect(parseAiCut('```json\n' + JSON.stringify(proposal) + '\n```', evidenceFixture())).toEqual(
      proposal,
    );
  });
  it.each([
    [{ takeId: 'outside' }, 'AI_CUT_NOT_CANDIDATE'],
    [{ outSec: 9 }, 'AI_CUT_OUTSIDE_TAKE'],
    [{ inSec: 1, outSec: 2.9 }, 'AI_CUT_TOO_SHORT'],
    [{ outSec: 6.5 }, 'AI_CUT_TOO_LONG'],
    [{ outSec: 5, reasons: [] }, 'AI_CUT_CLEAR_REASON_REQUIRED'],
    [{ inSec: 4, outSec: 3 }, 'AI_CUT_OUTSIDE_TAKE'],
    [{ extra: true }, 'AI_CUT_INVALID_JSON'],
  ])('refuses %j with %s', (change, code) => {
    expect(() => validateAiCut({ ...proposal, ...change }, evidenceFixture())).toThrow(code);
  });
  it.each(['human', 'ai'] as const)('refuses a Loại %s take', (key) => {
    const e = evidenceFixture();
    e.candidates[0]![key] = 'Loại';
    expect(() => validateAiCut(proposal, e)).toThrow('AI_CUT_REJECTED_TAKE');
  });
  it('accepts a reason for keeping a clear overlap', () => {
    expect(
      validateAiCut(
        {
          ...proposal,
          outSec: 5,
          reasons: ['Giữ nửa giây có chữ vì hành động kết thúc, người dựng cần kiểm tra'],
        },
        evidenceFixture(),
      ).outSec,
    ).toBe(5);
  });
});
