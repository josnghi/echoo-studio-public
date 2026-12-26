import { expect, it } from 'vitest';
import { briefQcRisks, productionQcSpan } from '../../apps/control-plane/src/production/qc-risk';

it('uses structured risk timing before legacy notes, and an empty array explicitly clears risk', () => {
  const [shot] = briefQcRisks({
    scenes: [
      {
        order: 1,
        shots: [
          {
            order: 2,
            duration_sec: 8,
            qc_risks: [{ kind: 'door', span: { start_sec: 0.5, end_sec: 3.5 } }],
          },
        ],
      },
    ],
  });
  expect(shot).toMatchObject({ sceneOrder: 1, shotOrder: 2 });
  expect(productionQcSpan(shot?.risks, '[qc-risk 5-7]', 8)).toEqual({
    riskTagged: true,
    span: { startSeconds: 0.5, endSeconds: 3.5 },
  });
  expect(productionQcSpan([], '[qc-risk 5-7]', 8).riskTagged).toBe(false);
  expect(productionQcSpan(undefined, '[qc-risk 5-7]', 8)).toEqual({
    riskTagged: true,
    span: { startSeconds: 5, endSeconds: 7 },
  });
});

it('rejects structured risk timing outside the take or with reversed bounds', () => {
  for (const span of [
    { start_sec: 1, end_sec: 9 },
    { start_sec: 4, end_sec: 3 },
  ]) {
    expect(() =>
      briefQcRisks({
        scenes: [
          { order: 1, shots: [{ order: 1, duration_sec: 8, qc_risks: [{ kind: 'door', span }] }] },
        ],
      }),
    ).toThrow();
  }
});
