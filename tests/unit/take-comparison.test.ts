import { describe, expect, it } from 'vitest';
import type {
  CriteriaVectorV1,
  SegmentIntelligenceError,
} from '../../packages/contracts/src/segment-intelligence';
import {
  buildSegmentCandidates,
  buildSelectionProfile,
} from '../../packages/domain/src/segment-candidates';
import {
  compareCriteria,
  compareTakes,
  selectionOutcome,
  validateTakeComparison,
} from '../../packages/domain/src/take-comparison';
import { makeIntent, makeObservation, makeQC, makeShot, makeTake } from '../fixtures/m09d/builders';
import { scenario } from '../fixtures/m09d/scenario';

type S = ReturnType<typeof scenario>;
function compare(s: S, extra: Partial<Parameters<typeof buildSegmentCandidates>[0]> = {}) {
  const input = {
    intent: s.intent,
    shot: s.shot,
    profile: s.profile,
    qc: s.qc,
    materialRisks: s.materialRisks,
    ...extra,
  };
  return compareTakes({
    intent: input.intent,
    shot: input.shot,
    profile: input.profile,
    result: buildSegmentCandidates(input),
  });
}
const order = (s: S, comparison: ReturnType<typeof compareTakes>) =>
  comparison.ranking.map((r) => {
    const c = comparison.candidates.find((x) => x.candidateId === r.candidateId)!;
    return [s.A, s.B, s.C].find((t) => t.assetId === c.assetId)?.assetId ?? c.assetId;
  });

describe('ranking C1–C7 (acceptance 9, PO Q-D3)', () => {
  it('scenario §9.1: A, C, B by clean margin; B carries two risks and no handle', () => {
    const s = scenario();
    const comparison = compare(s);
    expect(order(s, comparison)).toEqual(['ast_a', 'ast_c', 'ast_b']);
    expect(comparison.ranking.map((r) => [r.eligible, r.criteria.C4, r.criteria.C5])).toEqual([
      [true, 0, '30'],
      [true, 0, '24'],
      [true, 2, '0'],
    ]);
    expect(comparison.required).toEqual({
      microseconds: '6000000',
      frames: '144',
      fps: { num: 24, den: 1 },
      handleFrames: '0',
    });
    // No numeric score anywhere: the vector is the ranking.
    expect(Object.keys(comparison.ranking[0]!.criteria)).toEqual([
      'C1',
      'C2',
      'C3',
      'C4',
      'C5',
      'C6',
      'C7',
    ]);
  });
  it('the person’s current choice (C6) stays below clean margin (C5)', () => {
    const s = scenario();
    s.shot.choiceAssetId = s.C.assetId;
    const comparison = compare(s);
    expect(order(s, comparison)[0]).toBe('ast_a');
    expect(comparison.ranking.find((r) => r.criteria.C6)!.criteria.C5).toBe('24');
  });
  it('C6 decides between equal margins; C7 (job time, ordinal, id) decides the rest', () => {
    const intent = makeIntent({ seconds: 6 });
    const profile = buildSelectionProfile();
    const x = makeTake({ name: 'x', seconds: 7, createdAt: '2026-11-01T09:00:00.000Z' });
    const y = makeTake({ name: 'y', seconds: 7, createdAt: '2026-11-01T10:00:00.000Z' });
    const qc = [makeQC(x, intent), makeQC(y, intent)];
    const run = (choice: string | null) => {
      const shot = makeShot([x, y], [], { choice });
      const c = compareTakes({
        intent,
        shot,
        profile,
        result: buildSegmentCandidates({ intent, shot, profile, qc }),
      });
      return c.ranking.map(
        (r) => c.candidates.find((k) => k.candidateId === r.candidateId)!.assetId,
      );
    };
    expect(run(null)).toEqual(['ast_x', 'ast_y']);
    expect(run('ast_y')).toEqual(['ast_y', 'ast_x']);
  });
  it('C3 (supported axes) ranks above risks and margin; C2 (contradiction) makes a candidate ineligible', () => {
    const s = scenario();
    const supported = compare(s, {
      observations: [
        makeObservation(s.C, s.intent, { from: 0, to: 7, axis: 'action', verdict: 'SUPPORTED' }),
      ],
    });
    expect(order(s, supported)).toEqual(['ast_c', 'ast_a', 'ast_b']);
    const contradicted = compare(s, {
      observations: [
        makeObservation(s.A, s.intent, { from: 1, to: 2, axis: 'action', verdict: 'CONTRADICTED' }),
      ],
    });
    expect(order(s, contradicted)).toEqual(['ast_c', 'ast_b', 'ast_a']);
    const a = contradicted.ranking.at(-1)!;
    expect([a.eligible, a.criteria.C2, a.reasons]).toEqual([false, 1, ['axis_contradicted']]);
  });
  it('handle frames enter eligibility and margin', () => {
    const s = scenario({ profile: buildSelectionProfile({ handleFrames: 12 }) });
    const comparison = compare(s);
    expect(comparison.ranking.map((r) => [r.eligible, r.criteria.C5, r.reasons])).toEqual([
      [true, '18', []],
      [true, '12', []],
      [false, '-12', ['too_short']],
    ]);
  });
  it('compareCriteria is a total order over the documented keys', () => {
    const base: CriteriaVectorV1 = {
      C1: true,
      C2: 0,
      C3: 0,
      C4: 0,
      C5: '0',
      C6: false,
      C7: { jobCreatedAt: '2026-11-01T09:00:00.000Z', candidateOrdinal: 0, candidateId: 'sgc_a' },
    };
    const worse: Array<Partial<CriteriaVectorV1>> = [
      { C1: false },
      { C2: 1 },
      { C3: -1 },
      { C4: 1 },
      { C5: '-1' },
      { C7: { ...base.C7, jobCreatedAt: '2026-11-01T10:00:00.000Z' } },
      { C7: { ...base.C7, candidateOrdinal: 1 } },
      { C7: { ...base.C7, candidateId: 'sgc_b' } },
    ];
    for (const w of worse) expect(compareCriteria(base, { ...base, ...w })).toBeLessThan(0);
    expect(compareCriteria({ ...base, C6: true }, base)).toBeLessThan(0);
    expect(compareCriteria(base, { ...base })).toBe(0);
  });
});

describe('outcomes', () => {
  it('Layer 1 on Pass 0 evidence reaches only TECHNICAL_PREFERENCE_REVIEW', () => {
    const s = scenario();
    expect(selectionOutcome(compare(s), s.profile).outcome).toBe('TECHNICAL_PREFERENCE_REVIEW');
  });
  it('SEMANTICALLY_SUPPORTED_REVIEW only when every required axis is SUPPORTED', () => {
    const s = scenario();
    const all = (['action', 'continuity', 'camera', 'motion'] as const).map((axis) =>
      makeObservation(s.A, s.intent, { from: 0, to: 7.25, axis, verdict: 'SUPPORTED' }),
    );
    expect(selectionOutcome(compare(s, { observations: all }), s.profile).outcome).toBe(
      'SEMANTICALLY_SUPPORTED_REVIEW',
    );
    expect(selectionOutcome(compare(s, { observations: all.slice(0, 3) }), s.profile).outcome).toBe(
      'TECHNICAL_PREFERENCE_REVIEW',
    );
    const actionOnly = scenario({ profile: buildSelectionProfile({ requiredAxes: ['action'] }) });
    expect(
      selectionOutcome(compare(actionOnly, { observations: all.slice(0, 1) }), actionOnly.profile)
        .outcome,
    ).toBe('SEMANTICALLY_SUPPORTED_REVIEW');
  });
  it('INSUFFICIENT_FOOTAGE when nothing is eligible; NO_DECISION when there is nothing at all', () => {
    const s = scenario({ seconds: 8 });
    expect(selectionOutcome(compare(s), s.profile)).toEqual({
      outcome: 'INSUFFICIENT_FOOTAGE',
      winner: null,
    });
    const empty = scenario();
    empty.shot.takes = [];
    expect(selectionOutcome(compare(empty, { qc: [] }), empty.profile)).toEqual({
      outcome: 'NO_DECISION',
      winner: null,
    });
  });
});

describe('determinism and validation (acceptance 2)', () => {
  it('same inputs ⇒ same digest; a profile change changes it; a tampered comparison is refused', () => {
    const s = scenario();
    const one = compare(s);
    expect(compare(s).comparisonDigest).toBe(one.comparisonDigest);
    const other = compare(scenario({ profile: buildSelectionProfile({ handleFrames: 1 }) }));
    expect(other.comparisonDigest).not.toBe(one.comparisonDigest);
    const tampered = { ...one, ranking: [...one.ranking].reverse() };
    let code = '';
    try {
      validateTakeComparison(tampered);
    } catch (error) {
      code = (error as SegmentIntelligenceError).code;
    }
    expect(code).toBe('DIGEST_MISMATCH');
  });
});
