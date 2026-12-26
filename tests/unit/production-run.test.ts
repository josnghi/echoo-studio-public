import { describe, expect, it } from 'vitest';
import {
  flowVideoQuote,
  isAllowedVideoEstimate,
} from '../../packages/contracts/src/flow-video-quote';
import {
  productionJobConfigSchema,
  productionRunSchema,
  type ProductionDecision,
  type ProductionJobConfig,
} from '../../packages/contracts/src/production-run';
import {
  approvalValid,
  canItemTransition,
  canRelease,
  canReserveBatch,
  canRunTransition,
  configDigest,
  deepQcCoverage,
  headroom,
  matchPreparedToApproval,
  planDeepQcWindows,
  qcAutoRunAllowed,
  type ProductionExposure,
  type ProductionSpendJob,
} from '../../packages/domain/src/production-run';

it('estimates Flow video credits by model, mode, duration, resolution and quantity', () => {
  const omni = {
    model: 'Omni 1.2 Flash',
    resolution: '720p',
    duration: '6s',
    videoMode: 'Frames' as const,
    batchCount: 2,
  };
  const quote = flowVideoQuote(omni, 85)!;
  expect(quote).toMatchObject({
    minimum: 36,
    maximum: 85,
    source: expect.stringContaining('Profile Flow'),
  });
  expect(flowVideoQuote({ ...omni, resolution: '360p' }, 0)).toMatchObject({
    minimum: 12,
    maximum: 12,
  });
  expect(flowVideoQuote({ ...omni, duration: '12s' }, 85)).toBeNull();
  expect(flowVideoQuote({ ...omni, duration: '12s', videoMode: 'Ingredients' }, 85)).toMatchObject({
    minimum: 120,
    maximum: 120,
  });
  expect(flowVideoQuote({ ...omni, model: 'Veo 3.1 - Lite', duration: '4s' }, 85)).toMatchObject({
    minimum: 10,
    maximum: 85,
  });
  expect(flowVideoQuote({ ...omni, model: 'Unknown' }, 85)).toBeNull();
  expect(
    [NaN, 0, 35, 36, 37, 85, 86].map((amount) => isAllowedVideoEstimate(quote, amount)),
  ).toEqual([false, false, false, true, true, true, false]);
});

const digest = 'a'.repeat(64);
const config: ProductionJobConfig = {
  projectId: 'project',
  contentId: 'content',
  shotId: 'shot',
  shotContentRevision: 3,
  scriptRevision: 2,
  promptDigest: digest,
  provider: 'google-flow',
  model: 'omni-1.2-flash',
  mode: 'ingredients',
  referenceIdentityDigests: [digest, 'b'.repeat(64)],
  durationSeconds: 8,
  resolution: '720p',
  aspectRatio: '9:16',
  quantity: 1,
};
const approved = { config, configDigest: configDigest(config), approvedMax: 24 };
const prepare = (change: Partial<ProductionJobConfig> = {}, quote = 24) => ({
  config: { ...config, ...change },
  quote,
  readbackMatches: true,
});

describe('production run contracts and approval', () => {
  it('defaults approval validity to 24 hours and constrains it to 1–72', () => {
    const run = {
      id: 'run',
      projectId: 'project',
      contentId: 'content',
      preset: 'koc',
      creditCeiling: 50,
      evaluationMode: 'holdout',
      state: 'paused',
      revision: 1,
    };
    expect(productionRunSchema.parse(run).approvalValidityHours).toBe(24);
    expect(productionRunSchema.safeParse({ ...run, approvalValidityHours: 1 }).success).toBe(true);
    expect(productionRunSchema.safeParse({ ...run, approvalValidityHours: 72 }).success).toBe(true);
    expect(productionRunSchema.safeParse({ ...run, approvalValidityHours: 73 }).success).toBe(
      false,
    );
  });

  it('canonicalizes object-key order while preserving reference order and exact field values', () => {
    const reordered = Object.fromEntries(Object.entries(config).reverse());
    expect(configDigest(reordered)).toBe(approved.configDigest);
    expect(configDigest({ ...config, model: ' ' + config.model })).not.toBe(approved.configDigest);
    expect(
      configDigest({
        ...config,
        referenceIdentityDigests: [...config.referenceIdentityDigests].reverse(),
      }),
    ).not.toBe(approved.configDigest);
    expect(configDigest(config)).toMatch(/^[0-9a-f]{64}$/);
  });

  it.each([undefined, 'derived', '8', 0, Infinity, NaN])(
    'refuses an invalid duration (%s)',
    (durationSeconds) => {
      const unready = { ...config, durationSeconds };
      expect(productionJobConfigSchema.safeParse(unready).success).toBe(false);
      expect(() => configDigest(unready)).toThrow();
      expect(matchPreparedToApproval({ ...prepare(), config: unready }, approved)).toEqual({
        decision: 'needs_reapproval',
        changedFields: ['durationSeconds'],
      });
    },
  );

  it('allows only the signed configuration at or below the maximum', () => {
    expect(matchPreparedToApproval(prepare(), approved)).toEqual({ decision: 'submit' });
    expect(matchPreparedToApproval(prepare({}, 23), approved)).toEqual({ decision: 'submit' });
    expect(matchPreparedToApproval(prepare({}, 25), approved)).toEqual({
      decision: 'needs_reapproval',
      changedFields: ['quote'],
    });
    expect(
      matchPreparedToApproval(
        prepare({ referenceIdentityDigests: [digest, 'c'.repeat(64)] }),
        approved,
      ),
    ).toEqual({
      decision: 'needs_reapproval',
      changedFields: ['referenceIdentityDigests'],
    });
    expect(
      matchPreparedToApproval(
        { ...prepare({ model: 'new', quantity: 2 }, 25), readbackMatches: false },
        approved,
      ),
    ).toEqual({
      decision: 'needs_reapproval',
      changedFields: ['model', 'quantity', 'quote', 'readback'],
    });
    expect(matchPreparedToApproval(prepare(), { ...approved, configDigest: digest })).toEqual({
      decision: 'needs_reapproval',
      changedFields: ['configDigest'],
    });
  });

  it('expires at the deadline and respects invalidation, cancellation, and the current presence lock', () => {
    const expiresAt = '2026-12-02T00:00:00.000Z';
    const now = new Date('2026-12-01T00:00:00.000Z');
    const approval = { expiresAt, invalidated: false, cancelled: false };
    const unlocked = { policy: { presenceRequired: true }, session: { expiresAt } };
    const locked = { ...unlocked, session: null };
    expect(approvalValid(approval, now, unlocked)).toBe(true);
    expect(approvalValid(approval, new Date(expiresAt), unlocked)).toBe(false);
    expect(approvalValid({ ...approval, invalidated: true }, now, unlocked)).toBe(false);
    expect(approvalValid({ ...approval, cancelled: true }, now, unlocked)).toBe(false);
    expect(approvalValid(approval, now, locked)).toBe(false);
    expect(
      approvalValid(approval, now, { ...unlocked, session: { expiresAt: now.toISOString() } }),
    ).toBe(false);
    expect(
      approvalValid(approval, now, { policy: { presenceRequired: false }, session: null }),
    ).toBe(true);
  });
});

const spendJob = (
  id: string,
  create: ProductionSpendJob['create'] = 'not_attempted',
): ProductionSpendJob => ({ id, create, approvedMax: 24 });
const exposure = (
  jobId: string,
  disposition: ProductionExposure['disposition'] = 'held',
): ProductionExposure => ({ jobId, disposition, approvedAmount: 24 });

describe('cumulative headroom', () => {
  it('refuses a second batch when its combined maximum exceeds remaining headroom', () => {
    const run = { creditCeiling: 50, revision: 1 };
    expect(canReserveBatch(run, 1, [], [], [24, 24])).toBe(true);
    expect(
      canReserveBatch(
        { ...run, revision: 2 },
        2,
        [spendJob('a'), spendJob('b')],
        [exposure('a'), exposure('b')],
        [3, 4],
      ),
    ).toBe(false);
  });

  it('lets only one contender reserve the last headroom after a revision compare-and-set', () => {
    const run = { creditCeiling: 24, revision: 1 };
    const contenders = ['a', 'b'].map((id) => ({ id, expectedRevision: run.revision }));
    const jobs: ProductionSpendJob[] = [];
    const exposures: ProductionExposure[] = [];
    const accepted = contenders.filter(({ id, expectedRevision }) => {
      if (!canReserveBatch(run, expectedRevision, jobs, exposures, [24])) return false;
      run.revision++;
      jobs.push(spendJob(id));
      exposures.push(exposure(id));
      return true;
    });
    expect(accepted).toEqual([contenders[0]]);
    expect(headroom(run.creditCeiling, jobs, exposures)).toBe(0);
  });

  it('keeps successful spend consumed after exposure release, so A and B fit but C does not', () => {
    const a = spendJob('a', 'submitted');
    expect(headroom(50, [a], [exposure('a')])).toBe(26);
    const settled = [exposure('a', 'released')];
    expect(headroom(50, [a], settled)).toBe(26);
    const run = { creditCeiling: 50, revision: 2 };
    expect(canReserveBatch(run, 2, [a], settled, [24])).toBe(true);
    expect(
      canReserveBatch(
        { ...run, revision: 3 },
        3,
        [a, spendJob('b')],
        [...settled, exposure('b')],
        [24],
      ),
    ).toBe(false);
    expect(headroom(50, [{ ...a, confirmedDebit: 19 }], settled)).toBe(31);
  });

  it('counts uncertainty at the maximum until a positive attributed reconciliation and exposure release', () => {
    const job = spendJob('uncertain', 'uncertain');
    expect(headroom(50, [job], [exposure(job.id, 'unresolved')])).toBe(26);
    expect(headroom(50, [job], [exposure(job.id, 'released')])).toBe(26);
    const reconciled = {
      ...job,
      releaseEvidence: { jobId: job.id, kind: 'po_reconciliation_no_charge' as const },
    };
    expect(headroom(50, [reconciled], [exposure(job.id, 'unresolved')])).toBe(26);
    expect(headroom(50, [reconciled], [exposure(job.id, 'released')])).toBe(50);
  });

  it('returns a cancelled pre-Create hold when the authoritative exposure is released', () => {
    const job = spendJob('cancelled');
    const evidence = { jobId: job.id, kind: 'cancel_before_create' as const };
    expect(canRelease(job, evidence)).toBe(true);
    expect(headroom(50, [job], [exposure(job.id)])).toBe(26);
    expect(headroom(50, [job], [exposure(job.id, 'released')])).toBe(50);
    expect(canRelease({ ...job, create: 'uncertain' }, evidence)).toBe(false);
  });

  it('requires positive evidence for the same job and preserves actual attributable spend', () => {
    const job = spendJob('a', 'uncertain');
    for (const kind of ['provider_refused', 'missing_output'] as const) {
      const releaseEvidence = { jobId: job.id, kind };
      expect(canRelease(job, releaseEvidence)).toBe(false);
      expect(headroom(50, [{ ...job, releaseEvidence }], [exposure(job.id, 'unresolved')])).toBe(
        26,
      );
    }
    for (const kind of ['provider_no_charge', 'po_reconciliation_no_charge'] as const) {
      const evidence = { jobId: job.id, kind };
      expect(canRelease(job, evidence)).toBe(true);
      expect(canRelease(job, { ...evidence, jobId: 'other' })).toBe(false);
      expect(canRelease({ ...job, confirmedDebit: 19 }, evidence)).toBe(false);
    }
    expect(canRelease(job)).toBe(false);
    for (const create of ['submitted', 'uncertain'] as const) {
      for (const kind of ['create_fenced', 'create_never_attempted'] as const) {
        expect(canRelease({ ...job, create }, { jobId: job.id, kind })).toBe(false);
      }
    }
    for (const kind of ['create_fenced', 'create_never_attempted'] as const) {
      expect(canRelease({ ...job, create: 'not_attempted' }, { jobId: job.id, kind })).toBe(true);
    }
  });
});

describe('Deep QC coverage and holdouts', () => {
  it('covers 3.5 s with four overlapping windows and reports the gap with only two', () => {
    const span = { startSeconds: 0.5, endSeconds: 4 };
    const planned = planDeepQcWindows(span, 1.25);
    expect(planned).toEqual([
      { startSeconds: 0.5, endSeconds: 1.75 },
      { startSeconds: 1.5, endSeconds: 2.75 },
      { startSeconds: 2.5, endSeconds: 3.75 },
      { startSeconds: 2.75, endSeconds: 4 },
    ]);
    expect(planDeepQcWindows({ startSeconds: 0.5, endSeconds: 3.5 }, 1.25)).toEqual([
      { startSeconds: 0.5, endSeconds: 1.75 },
      { startSeconds: 1.5, endSeconds: 2.75 },
      { startSeconds: 2.25, endSeconds: 3.5 },
    ]);
    const windows = planned.map((range) => ({ range, verdict: 'consistent' as const }));
    expect(deepQcCoverage(span, windows)).toMatchObject({
      inspectedRanges: [span],
      coverageGaps: [],
      sufficient: true,
      verdict: 'consistent',
    });
    expect(deepQcCoverage(span, windows, 2)).toMatchObject({
      inspectedRanges: [{ startSeconds: 0.5, endSeconds: 2.75 }],
      coverageGaps: [{ startSeconds: 2.75, endSeconds: 4 }],
      sufficient: false,
      verdict: 'insufficient_evidence',
    });
    expect(() => planDeepQcWindows(span, 1.25, 7)).toThrow();
    expect(() => planDeepQcWindows(span, 0.25)).toThrow();
  });

  it('reports unusable evidence, overlap shortfalls, and the strongest covered verdict', () => {
    const span = { startSeconds: 0, endSeconds: 2 };
    const early = {
      range: { startSeconds: 0, endSeconds: 1.25 },
      verdict: 'defect_possible' as const,
    };
    const late = { range: { startSeconds: 1, endSeconds: 2 }, verdict: 'defect_clear' as const };
    expect(deepQcCoverage(span, [late, early])).toMatchObject({
      sufficient: true,
      verdict: 'defect_clear',
    });
    expect(deepQcCoverage(span, [early, { ...late, verdict: 'insufficient' }])).toMatchObject({
      sufficient: false,
      coverageGaps: [{ startSeconds: 1.25, endSeconds: 2 }],
      verdict: 'defect_possible',
    });
    expect(
      deepQcCoverage(span, [early, { ...late, range: { ...late.range, startSeconds: 1.1 } }]),
    ).toMatchObject({ sufficient: false, verdict: 'defect_clear' });
    expect(
      deepQcCoverage(span, [{ ...late, range: { startSeconds: 2, endSeconds: 3 } }]),
    ).toMatchObject({
      sufficient: false,
      verdict: 'insufficient_evidence',
    });
  });

  it('blocks both per-take and run holdouts until this exact take has a sealed annotation', () => {
    const fileSha256 = 'b'.repeat(64);
    const take = { id: 'take', fileSha256, holdout: true, evaluationMode: 'normal' as const };
    const seal = { takeId: 'take', fileSha256, annotationSha: digest };
    expect(qcAutoRunAllowed(take, [{ ...seal, annotationSha: null }])).toBe(false);
    expect(qcAutoRunAllowed(take, [{ ...seal, takeId: 'other' }])).toBe(false);
    expect(qcAutoRunAllowed(take, [{ ...seal, annotationSha: 'unsealed' }])).toBe(false);
    expect(qcAutoRunAllowed({ ...take, fileSha256: 'c'.repeat(64) }, [seal])).toBe(false);
    expect(qcAutoRunAllowed(take, [seal])).toBe(true);
    expect(qcAutoRunAllowed({ ...take, holdout: false, evaluationMode: 'holdout' }, [])).toBe(
      false,
    );
    expect(qcAutoRunAllowed({ ...take, holdout: false }, [])).toBe(true);
  });
});

describe('run and Shot transitions', () => {
  const item = { id: 'item', runId: 'run' };
  const inFilm = { ...item, state: 'in_film' as const };
  const omitted = { ...item, id: 'item_omitted', state: 'omitted_by_decision' as const };
  const decision: ProductionDecision = {
    id: 'decision',
    runId: 'run',
    itemId: omitted.id,
    kind: 'omission',
    actor: 'person',
    reason: 'No usable take',
    refs: [],
    createdAt: '2026-12-01T00:00:00.000Z',
  };

  it('keeps gates, pause and resume, and terminal states explicit', () => {
    expect(canRunTransition('planning', 'plan_review')).toBe(true);
    expect(canRunTransition('planning', 'preproduction')).toBe(false);
    expect(canRunTransition('draft', 'preproduction')).toBe(false);
    expect(canRunTransition('draft', 'preproduction', { usingPinnedScript: true })).toBe(true);
    expect(canRunTransition('awaiting_review', 'paused')).toBe(true);
    expect(canRunTransition('paused', 'awaiting_review', { resumeState: 'awaiting_review' })).toBe(
      true,
    );
    expect(canRunTransition('paused', 'producing', { resumeState: 'awaiting_review' })).toBe(false);
    expect(canRunTransition('paused', 'cancelled')).toBe(true);
    expect(canRunTransition('completed', 'paused')).toBe(false);
  });

  it('requires every item in Film for completion and a matching person decision for each omission', () => {
    expect(canRunTransition('exporting', 'completed', { items: [inFilm] })).toBe(true);
    expect(canRunTransition('exporting', 'completed', { items: [inFilm, omitted] })).toBe(false);
    expect(
      canRunTransition('exporting', 'completed_with_omissions', { items: [inFilm, omitted] }),
    ).toBe(false);
    expect(
      canRunTransition('exporting', 'completed_with_omissions', {
        items: [inFilm, omitted, { ...omitted, id: 'another_omitted' }],
        decisions: [decision],
      }),
    ).toBe(false);
    expect(
      canRunTransition('exporting', 'completed_with_omissions', {
        items: [inFilm, omitted],
        decisions: [decision],
      }),
    ).toBe(true);
  });

  it('supports stale prompt invalidation and held QC while refusing implicit or automated omission', () => {
    expect(canItemTransition({ ...item, state: 'approved' }, 'prompt_ready')).toBe(true);
    expect(canItemTransition({ ...item, state: 'submitted' }, 'prompt_ready')).toBe(false);
    expect(canItemTransition({ ...item, state: 'acquired' }, 'qc_held')).toBe(true);
    expect(canItemTransition({ ...item, state: 'qc_held' }, 'qc_running')).toBe(true);
    const rejected = { ...omitted, state: 'rejected' as const };
    expect(canItemTransition(rejected, 'repair_drafting')).toBe(true);
    expect(canItemTransition(rejected, 'omitted_by_decision')).toBe(false);
    expect(
      canItemTransition(rejected, 'omitted_by_decision', [{ ...decision, actor: 'system' }]),
    ).toBe(false);
    expect(canItemTransition(rejected, 'omitted_by_decision', [decision])).toBe(true);
    expect(canItemTransition(omitted, 'in_film')).toBe(false);
  });
});
