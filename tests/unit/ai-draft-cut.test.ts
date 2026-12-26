import { describe, expect, it } from 'vitest';
import {
  planAiDraft,
  qcFindingRange,
  type DraftTake,
  type DraftShot,
} from '../../packages/domain/src/ai-draft-cut';
const take = (assetId: string, overrides: Partial<DraftTake> = {}): DraftTake => ({
  assetId,
  createdAt: '2026-11-17',
  duration: 8,
  human: null,
  ai: null,
  pass0: false,
  edges: [],
  clear: [],
  ...overrides,
});
const shot = (takes: DraftTake[], overrides: Partial<DraftShot> = {}): DraftShot => ({
  sceneOrder: 1,
  key: 'one',
  targetSeconds: 8,
  completed: false,
  takes,
  ...overrides,
});
describe('deterministic AI draft', () => {
  it('prioritizes human pass, AI pass, Pass 0 clean, then newest; excludes every reject', () => {
    const takes = [
      take('new', { createdAt: '2026-11-18' }),
      take('clean', { pass0: true }),
      take('ai', { ai: 'Đạt' }),
      take('human', { human: 'Đạt' }),
      take('reject', { human: 'Loại', ai: 'Đạt' }),
    ];
    for (const expected of ['human', 'ai', 'clean', 'new']) {
      expect(planAiDraft([shot(takes)])[0]?.assetId).toBe(expected);
      takes.splice(
        takes.findIndex((t) => t.assetId === expected),
        1,
      );
    }
    expect(planAiDraft([shot(takes)])[0]?.status).toBe('missing');
    expect(planAiDraft([shot([take('ai reject', { ai: 'Loại', human: 'Đạt' })])])[0]?.status).toBe(
      'missing',
    );
  });
  it('trims head freeze and tail black, caps editorial duration and records every cut', () => {
    const result = planAiDraft([
      shot(
        [
          take('a', {
            edges: [
              { start: 0, end: 0.42, reason: 'đứng hình' },
              { start: 7, end: 8, reason: 'đen' },
            ],
          }),
        ],
        { targetSeconds: 5 },
      ),
    ])[0]!;
    expect(result).toMatchObject({ status: 'cut', inSeconds: 0.42, outSeconds: 5.42 });
    expect(result.reasons.join(' ')).toContain('bỏ 0–0.42 s: đứng hình');
    expect(result.reasons.join(' ')).toContain('thời lượng biên tập');
  });
  it('subtracts overlapping QC clear ranges and selects the longest contiguous clean window', () => {
    const result = planAiDraft([
      shot([
        take('a', {
          clear: [
            { start: 2, end: 3, reason: 'text (AI QC)' },
            { start: 2.5, end: 4, reason: 'sign (AI QC)' },
          ],
        }),
      ]),
    ])[0];
    expect(result).toMatchObject({ status: 'cut', inSeconds: 4, outSeconds: 8 });
  });
  it('requires manual selection under two seconds, and accepts exactly two', () => {
    expect(planAiDraft([shot([take('a', { duration: 1.9 })])])[0]).toMatchObject({
      status: 'manual',
      reasons: expect.arrayContaining(['cần chọn tay: cửa sổ sạch dưới 2 s']),
    });
    expect(planAiDraft([shot([take('a', { duration: 2 })])])[0]?.status).toBe('cut');
  });
  it('preserves a completed Shot even with no usable takes', () => {
    expect(planAiDraft([shot([], { completed: true })])[0]).toMatchObject({
      status: 'completed',
      assetId: null,
    });
  });
  it('uses explicit QC ranges and conservatively bounds sampled point evidence', () => {
    expect(qcFindingRange('00:05.250–00:07.900', 6, [1, 3, 6, 7], 8)).toEqual({
      start: 5.25,
      end: 7.9,
    });
    expect(qcFindingRange('00:03.000', 3, [1, 3, 6], 8)).toEqual({ start: 2, end: 4.5 });
  });
});
