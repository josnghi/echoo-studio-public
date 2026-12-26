import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  attributeGoogleFlowInventory,
  canAbsorbGoogleFlowPrecreateIdentity,
  classifyGoogleFlowPrecreateTransition,
  googleFlowInventoryReadIsValid,
  isGeneratingProviderResultTile,
  isGoogleFlowProviderResultId,
  isSettledProviderResultTile,
  reconcileGoogleFlowPrecreateInventory,
  resultInventoryIdentitiesAgree,
  type GoogleFlowResultInventory,
} from '../../apps/browser-worker/src/google-flow-reconciliation';
import {
  classifyCandidateObservation,
  monotonicProgress,
  parseGoogleFlowLoadingPercentage,
  reconcileGoogleFlowBatch,
  type GoogleFlowBatchReconciliationPort,
  type GoogleFlowCandidateObservation,
} from '../../apps/browser-worker/src/google-flow-batch-cohort';

const FIRST_ID = 'fe_id_11111111-1111-4111-8111-111111111111';
const SECOND_ID = 'fe_id_22222222-2222-4222-8222-222222222222';

function inventory(
  items: GoogleFlowResultInventory['items'] = [],
  rejectedCount = 0,
  generatingCount = 0,
  pageSessionOrdinal = 0,
): GoogleFlowResultInventory {
  // Synthetic full-coverage fixtures exercise the separate full-inventory branch. Production
  // reads always use window_or_unknown because Flow's result grid is virtualized.
  return {
    pageSessionOrdinal,
    items,
    rejectedCount,
    generatingCount,
    readComplete: true,
    inventoryCoverage: 'full',
  };
}

/** A settled tile by default: these cases are about attribution, not about the settled rule. */
function item(providerResultId: string, imageReady = false, videoReady = false, settled = true) {
  return { providerResultId, imageReady, videoReady, settled };
}

/** The provider's own markup for a slot at each phase, MACHINE-OBSERVED 2026-09-05. */
const PLACEHOLDER_TOKENS = ['container', 'perlin-container', 'perlin-layer', 'reuse-button'];
const PROCESSING_TOKENS = [...PLACEHOLDER_TOKENS, 'loading-percentage'];
const COMPLETED_TOKENS = ['container', 'thumbnail', 'hotbar-container'];

function slot(
  ordinal: number,
  phase: 'placeholder' | 'processing' | 'completed' | 'failed',
  identity: string | null = null,
  failureCopy: GoogleFlowCandidateObservation['failureCopy'] = null,
  loadingPercent: number | null = null,
): GoogleFlowCandidateObservation {
  return {
    ordinal,
    classTokens:
      phase === 'placeholder'
        ? PLACEHOLDER_TOKENS
        : phase === 'processing'
          ? PROCESSING_TOKENS
          : COMPLETED_TOKENS,
    hasMedia: phase === 'completed',
    providerResultId: phase === 'completed' ? identity : null,
    mediaKind: 'video',
    loadingPercent,
    failureCopy,
  };
}

type CohortScript = (now: number) => 'pending' | 'bound' | 'ambiguous';

function cohortPort(
  bind: CohortScript,
  read: (now: number) => GoogleFlowCandidateObservation[] | 'detached',
): GoogleFlowBatchReconciliationPort & { transitions: string[]; progress: Array<number | null> } {
  let now = 0;
  const port = {
    transitions: [] as string[],
    progress: [] as Array<number | null>,
    bindCohort: async () => bind(now),
    readCohort: async () => {
      const candidates = read(now);
      return candidates === 'detached'
        ? ({ kind: 'detached' } as const)
        : ({ kind: 'read', candidates } as const);
    },
    wait: async (milliseconds: number) => {
      now += milliseconds;
    },
    now: () => now,
    onProgress: async (progress: { percent: number | null }) => {
      port.progress.push(progress.percent);
    },
    onTransition: async (transition: { state: string }) => {
      port.transitions.push(transition.state);
    },
  };
  return port;
}

const batchTiming = {
  requestedCandidateCount: 1,
  acknowledgementTimeoutMilliseconds: 20,
  pollIntervalMilliseconds: 10,
  maximumDurationMilliseconds: 200,
};

describe('Google Flow provider-owned inventory attribution', () => {
  const id = (seed: string) => `flow_media_sha256_${seed.repeat(64).slice(0, 64)}`;
  const windowed = (...seeds: string[]): GoogleFlowResultInventory => ({
    pageSessionOrdinal: 0,
    items: seeds.map((seed) => item(id(seed), false, true)),
    orderedIds: seeds.map(id),
    rejectedCount: 0,
    generatingCount: 0,
    renderedTileCount: seeds.length + 1,
    legacyTileCount: 0,
    readWindow: seeds.length,
    readComplete: false,
    inventoryCoverage: 'window_or_unknown',
  });
  const renderedWindow = (...seeds: string[]): GoogleFlowResultInventory => ({
    ...windowed(...seeds),
    renderedTileCount: seeds.length,
    readWindow: seeds.length,
    readComplete: true,
  });

  it('A: refuses an old tile surfacing in a fully read virtualized window', () => {
    const before = renderedWindow('a', 'b', 'c', 'd');
    const current = renderedWindow('e', 'b', 'c', 'd');
    expect(before).toMatchObject({ readComplete: true, inventoryCoverage: 'window_or_unknown' });
    expect(attributeGoogleFlowInventory(before, current, 'video')).toEqual({
      kind: 'window_unprovable',
      newResultCount: 1,
    });
  });

  it('B/C: proves one or two front insertions over fully read unknown windows', () => {
    const before = renderedWindow('a', 'b', 'c', 'd', 'e');
    expect(
      attributeGoogleFlowInventory(before, renderedWindow('f', 'a', 'b', 'c', 'd'), 'video'),
    ).toMatchObject({ kind: 'attributed', newResultCount: 1 });
    expect(
      attributeGoogleFlowInventory(before, renderedWindow('f', '0', 'a', 'b', 'c'), 'video', 2),
    ).toMatchObject({ kind: 'attributed', newResultCount: 2 });
  });

  it('D/E/F: short unknown baselines never attribute on a partial anchor alone', () => {
    for (const [before, after] of [
      [renderedWindow(), renderedWindow('c')],
      [renderedWindow('a'), renderedWindow('c', 'a')],
      [renderedWindow('a', 'b'), renderedWindow('c', 'a', 'b')],
    ] as const) {
      expect(attributeGoogleFlowInventory(before, after, 'video')).toEqual({
        kind: 'window_unprovable',
        newResultCount: 1,
      });
    }
  });

  it('G: synthetic positive full coverage permits an empty baseline', () => {
    expect(
      attributeGoogleFlowInventory(inventory(), inventory([item(id('c'), false, true)]), 'video'),
    ).toMatchObject({ kind: 'attributed', newResultCount: 1 });
  });

  it('does not use full-coverage semantics when either DOM read is incomplete', () => {
    const before = { ...windowed('a', 'b', 'c', 'd'), inventoryCoverage: 'full' as const };
    const after = { ...windowed('e', 'b', 'c', 'd'), inventoryCoverage: 'full' as const };
    expect(attributeGoogleFlowInventory(before, after, 'video')).toEqual({
      kind: 'window_unprovable',
      newResultCount: 1,
    });
  });

  it('H/I: a bound matching cohort proves a short baseline, and an unbound one cannot', () => {
    for (const [before, after] of [
      [renderedWindow(), renderedWindow('c')],
      [renderedWindow('a'), renderedWindow('c', 'a')],
    ] as const) {
      expect(
        attributeGoogleFlowInventory(before, after, 'video', 1, {
          bound: true,
          completedResultIds: [id('c')],
        }),
      ).toMatchObject({ kind: 'attributed', newResultCount: 1 });
      expect(
        attributeGoogleFlowInventory(before, after, 'video', 1, {
          bound: false,
          completedResultIds: [id('c')],
        }),
      ).toEqual({ kind: 'window_unprovable', newResultCount: 1 });
    }
  });

  it('J/K: a bound cohort with another identity cannot own the front block', () => {
    for (const [before, after] of [
      [renderedWindow('a', 'b'), renderedWindow('c', 'a', 'b')],
      [renderedWindow(), renderedWindow('e')],
    ] as const) {
      expect(
        attributeGoogleFlowInventory(before, after, 'video', 1, {
          bound: true,
          completedResultIds: [id('f')],
        }),
      ).toEqual({ kind: 'window_unprovable', newResultCount: 1 });
    }
  });

  it('attributes one or two front insertions over a window and sorts ownership by identity', () => {
    const before = windowed('a', 'b', 'c', 'd', 'e');
    expect(
      attributeGoogleFlowInventory(before, windowed('f', 'a', 'b', 'c', 'd'), 'video'),
    ).toEqual({
      kind: 'attributed',
      newResultCount: 1,
      results: [{ providerResultId: id('f'), mediaReady: true }],
    });
    expect(
      attributeGoogleFlowInventory(before, windowed('f', '0', 'a', 'b', 'c'), 'video', 2),
    ).toEqual({
      kind: 'attributed',
      newResultCount: 2,
      results: [
        { providerResultId: id('0'), mediaReady: true },
        { providerResultId: id('f'), mediaReady: true },
      ],
    });
  });

  it('refuses an old tile surfacing from beyond the baseline window', () => {
    const before = windowed('a', 'b', 'c', 'd', 'e');
    expect(
      attributeGoogleFlowInventory(before, windowed('a', 'b', 'c', 'f', 'e'), 'video'),
    ).toEqual({
      kind: 'window_unprovable',
      newResultCount: 1,
    });
    // The same identity is accepted only when it is a front insertion with the anchor intact.
    expect(
      attributeGoogleFlowInventory(before, windowed('f', 'a', 'b', 'c', 'd'), 'video'),
    ).toMatchObject({
      kind: 'attributed',
    });
  });

  it('requires one contiguous added block at index zero', () => {
    const before = windowed('a', 'b', 'c', 'd', 'e');
    expect(
      attributeGoogleFlowInventory(before, windowed('a', 'f', 'b', 'c', 'd'), 'video'),
    ).toEqual({
      kind: 'window_unprovable',
      newResultCount: 1,
    });
    expect(
      attributeGoogleFlowInventory(before, windowed('f', 'a', '0', 'b', 'c'), 'video', 2),
    ).toEqual({ kind: 'window_unprovable', newResultCount: 2 });
  });

  it('refuses a front block when the baseline leading anchor is reordered or missing', () => {
    const before = windowed('a', 'b', 'c', 'd', 'e');
    expect(
      attributeGoogleFlowInventory(before, windowed('f', 'b', 'a', 'c', 'd'), 'video'),
    ).toEqual({
      kind: 'window_unprovable',
      newResultCount: 1,
    });
    expect(
      attributeGoogleFlowInventory(before, windowed('f', 'a', 'c', 'd', 'e'), 'video'),
    ).toEqual({
      kind: 'window_unprovable',
      newResultCount: 1,
    });
  });

  it('does not absorb a tile entering the pre-Create window without front continuity', () => {
    const before = windowed('a', 'b', 'c', 'd', 'e');
    const current = windowed('a', 'b', 'c', 'f', 'e');
    const transition = classifyGoogleFlowPrecreateTransition(
      before,
      current,
      new Set(before.items.map((entry) => entry.providerResultId)),
    );
    expect(transition).toMatchObject({ valid: false, windowUnprovable: true, additions: [] });
    const accepted = classifyGoogleFlowPrecreateTransition(
      before,
      windowed('f', 'a', 'b', 'c', 'd'),
      new Set(before.items.map((entry) => entry.providerResultId)),
    );
    expect(accepted).toMatchObject({ valid: true, additions: [{ providerResultId: id('f') }] });
  });

  it('routes an unprovable pre-Create window through the existing definite refusal', async () => {
    const initialInventory = windowed('a', 'b', 'c', 'd', 'e');
    const result = await reconcileGoogleFlowPrecreateInventory(
      {
        read: async () => windowed('a', 'b', 'c', 'f', 'e'),
        wait: async () => undefined,
      },
      { initialInventory, maximumReads: 2 },
    );
    expect(result).toMatchObject({
      kind: 'refused',
      reason: 'identity_not_canonicalisable',
      reads: 1,
      absorbed: 0,
      transitions: [{ valid: false, windowUnprovable: true, additions: [] }],
    });
  });

  it('does not call two matching incomplete windows stable, while a fully read window can agree', () => {
    expect(resultInventoryIdentitiesAgree(windowed('a', 'b'), windowed('a', 'b'))).toBe(false);
    const complete = { ...windowed('a', 'b'), readComplete: true };
    expect(resultInventoryIdentitiesAgree(complete, complete)).toBe(true);
    expect(resultInventoryIdentitiesAgree(renderedWindow('a', 'b'), renderedWindow('b', 'a'))).toBe(
      false,
    );
  });

  it('L: stable short windows and a settled owned reference reach the pre-Create boundary', async () => {
    for (const seeds of [[], ['a'], ['a', 'b']]) {
      const initialInventory = renderedWindow(...seeds);
      const result = await reconcileGoogleFlowPrecreateInventory(
        { read: async () => renderedWindow(...seeds), wait: async () => undefined },
        { initialInventory, maximumReads: 2 },
      );
      expect(result).toMatchObject({ kind: 'reconciled', reads: 1, absorbed: 0 });
    }
    const referenceId = id('f');
    const owned = await reconcileGoogleFlowPrecreateInventory(
      { read: async () => renderedWindow('f'), wait: async () => undefined },
      {
        initialInventory: renderedWindow(),
        accountedReferenceItems: [item(referenceId, true, false)],
        maximumReads: 2,
      },
    );
    expect(owned).toMatchObject({
      kind: 'reconciled',
      reads: 1,
      absorbed: 0,
      baseline: { orderedIds: [referenceId] },
    });
  });

  it('L counterparts: an unexplained appearance, removal, or reorder refuses pre-Create', async () => {
    for (const [before, after] of [
      [renderedWindow(), renderedWindow('f')],
      [renderedWindow('a'), renderedWindow()],
      [renderedWindow('a', 'b'), renderedWindow('b', 'a')],
    ] as const) {
      const result = await reconcileGoogleFlowPrecreateInventory(
        { read: async () => after, wait: async () => undefined },
        { initialInventory: before, maximumReads: 2 },
      );
      expect(result).toMatchObject({
        kind: 'refused',
        reason: 'identity_not_canonicalisable',
        reads: 1,
        transitions: [{ valid: false, windowUnprovable: true }],
      });
    }
  });

  it('accepts both legacy Flow ids and canonical-media ids while rejecting arbitrary labels', () => {
    expect(isGoogleFlowProviderResultId(FIRST_ID)).toBe(true);
    expect(isGoogleFlowProviderResultId(`flow_media_sha256_${'a'.repeat(64)}`)).toBe(true);
    expect(isGoogleFlowProviderResultId('latest-tile')).toBe(false);
  });

  it('attributes exactly one new stable id and coalesces duplicate DOM nodes', () => {
    const before = inventory([item(FIRST_ID, true, false)]);
    const after = inventory([
      item(FIRST_ID, true, false),
      item(SECOND_ID, false, false),
      item(SECOND_ID, false, true),
    ]);
    expect(attributeGoogleFlowInventory(before, after, 'video')).toEqual({
      kind: 'attributed',
      newResultCount: 1,
      results: [{ providerResultId: SECOND_ID, mediaReady: true }],
    });
  });

  it('refuses pick-first attribution when two new ids appear', () => {
    expect(
      attributeGoogleFlowInventory(
        inventory(),
        inventory([item(FIRST_ID, true), item(SECOND_ID, true)]),
        'image',
      ),
    ).toEqual({ kind: 'ambiguous', newResultCount: 2 });
  });

  it('attributes every result in an x2 request without collapsing ownership', () => {
    expect(
      attributeGoogleFlowInventory(
        inventory(),
        inventory([item(FIRST_ID, false, true), item(SECOND_ID, false, true)]),
        'video',
        2,
      ),
    ).toEqual({
      kind: 'attributed',
      newResultCount: 2,
      results: [
        { providerResultId: FIRST_ID, mediaReady: true },
        { providerResultId: SECOND_ID, mediaReady: true },
      ],
    });
  });

  it('assigns N-result order from durable identity rather than changing grid order', () => {
    expect(
      attributeGoogleFlowInventory(
        inventory(),
        inventory([item(SECOND_ID, false, true), item(FIRST_ID, false, true)]),
        'video',
        2,
      ),
    ).toMatchObject({
      kind: 'attributed',
      results: [
        { providerResultId: FIRST_ID, mediaReady: true },
        { providerResultId: SECOND_ID, mediaReady: true },
      ],
    });
  });
});

describe('Google Flow batch cohort reconciliation', () => {
  it('stops early when a slot stays generating at 100% with no failure (headless, live 2026-11-13)', async () => {
    const port = cohortPort(
      () => 'bound',
      () => [slot(1, 'processing', null, null, 100), slot(2, 'completed', FIRST_ID)],
    );
    const result = await reconcileGoogleFlowBatch(port, {
      ...batchTiming,
      requestedCandidateCount: 2,
      maximumDurationMilliseconds: 10_000,
      stalledAtFullProgressMilliseconds: 100,
    });
    expect(result.outcome).toBe('uncertain');
    expect(result.cohort).toBe('bound');
    expect(result.failedCount).toBe(0);
    expect(result.elapsedMilliseconds).toBeLessThan(500);
  });

  it('keeps watching a stalled-looking batch while progress is below 100%', async () => {
    const port = cohortPort(
      () => 'bound',
      (now) =>
        now < 300
          ? [slot(1, 'processing', null, null, 90), slot(2, 'completed', FIRST_ID)]
          : [slot(1, 'completed', `${FIRST_ID}x`), slot(2, 'completed', FIRST_ID)],
    );
    const result = await reconcileGoogleFlowBatch(port, {
      ...batchTiming,
      requestedCandidateCount: 2,
      maximumDurationMilliseconds: 10_000,
      stalledAtFullProgressMilliseconds: 100,
    });
    expect(result.outcome).toBe('completed');
  });

  it('binds the cohort, reports the provider percentage, and completes without any reload', async () => {
    const port = cohortPort(
      (now) => (now < 10 ? 'pending' : 'bound'),
      (now) =>
        now < 30
          ? [slot(1, 'processing', null, null, now < 20 ? 12 : 64)]
          : [slot(1, 'completed', FIRST_ID)],
    );
    const result = await reconcileGoogleFlowBatch(port, batchTiming);
    expect(result).toMatchObject({
      outcome: 'completed',
      cohort: 'bound',
      usableCount: 1,
      failedCount: 0,
      pageSessionOrdinal: 0,
      progressPercent: 64,
    });
    expect(result.candidates).toEqual([
      {
        ordinal: 1,
        disposition: 'completed',
        providerResultId: FIRST_ID,
        failureCopy: null,
        pageSessionOrdinal: 0,
      },
    ]);
    expect(port.transitions).toEqual(['submitted', 'processing', 'completed']);
  });

  it('refuses to bind when two containers are new, and never picks one of them', async () => {
    const port = cohortPort(
      () => 'ambiguous',
      () => [],
    );
    const result = await reconcileGoogleFlowBatch(port, batchTiming);
    expect(result).toMatchObject({ outcome: 'uncertain', cohort: 'ambiguous', usableCount: 0 });
    expect(result.candidates).toEqual([]);
  });

  it('ends uncertain when no cohort ever appears', async () => {
    const port = cohortPort(
      () => 'pending',
      () => [],
    );
    const result = await reconcileGoogleFlowBatch(port, batchTiming);
    expect(result).toMatchObject({ outcome: 'uncertain', cohort: 'not_observed' });
  });

  /**
   * The page-session invariant, made physical. A reload replaces the page's JavaScript context, so
   * the live reference to the bound cohort dies with it — and the reconciler reports that as a
   * refusal rather than reading whatever the new page happens to render in the same place.
   */
  it('refuses the moment its cohort is detached, and attributes nothing across it', async () => {
    const port = cohortPort(
      () => 'bound',
      (now) => (now < 30 ? [slot(1, 'processing')] : 'detached'),
    );
    const result = await reconcileGoogleFlowBatch(port, batchTiming);
    expect(result).toMatchObject({ outcome: 'uncertain', cohort: 'detached' });
    expect(result.candidates).toEqual([]);
  });

  it('refuses a cohort holding more outputs than the job asked for', async () => {
    const port = cohortPort(
      () => 'bound',
      () => [slot(1, 'completed', FIRST_ID), slot(2, 'completed', SECOND_ID)],
    );
    const result = await reconcileGoogleFlowBatch(port, batchTiming);
    expect(result).toMatchObject({ outcome: 'uncertain', cohort: 'wrong_size' });
  });

  it('does not complete an x2 batch while one of its two slots is still generating', async () => {
    const port = cohortPort(
      () => 'bound',
      (now) =>
        now < 60
          ? [slot(1, 'completed', FIRST_ID), slot(2, 'processing', null, null, 40)]
          : [slot(1, 'completed', FIRST_ID), slot(2, 'completed', SECOND_ID)],
    );
    const result = await reconcileGoogleFlowBatch(port, {
      ...batchTiming,
      requestedCandidateCount: 2,
    });
    expect(result).toMatchObject({ outcome: 'completed', usableCount: 2 });
    expect(result.candidates.map((candidate) => candidate.providerResultId)).toEqual([
      FIRST_ID,
      SECOND_ID,
    ]);
  });

  /**
   * §3, and the case both paid runs could not express. One output, one explicit provider failure —
   * an ordinary outcome the Product Owner sees by hand, and one that must terminate as a partial
   * success with the failure recorded rather than as a job that succeeded twice.
   */
  it('terminates a 1-of-2 batch as partial success with the failure captured in-session', async () => {
    const port = cohortPort(
      () => 'bound',
      (now) =>
        now < 40
          ? [slot(1, 'processing', null, null, 30), slot(2, 'processing', null, null, 30)]
          : [slot(1, 'completed', FIRST_ID), slot(2, 'failed', null, 'provider_failure')],
    );
    const result = await reconcileGoogleFlowBatch(port, {
      ...batchTiming,
      requestedCandidateCount: 2,
    });
    expect(result).toMatchObject({
      outcome: 'partial_success',
      usableCount: 1,
      failedCount: 1,
    });
    expect(result.candidates).toEqual([
      {
        ordinal: 1,
        disposition: 'completed',
        providerResultId: FIRST_ID,
        failureCopy: null,
        pageSessionOrdinal: 0,
      },
      {
        ordinal: 2,
        disposition: 'provider_failed',
        providerResultId: null,
        failureCopy: 'provider_failure',
        pageSessionOrdinal: 0,
      },
    ]);
  });

  it('terminates an all-failed batch as failed, with every disposition explicit', async () => {
    const port = cohortPort(
      () => 'bound',
      () => [
        slot(1, 'failed', null, 'provider_failure'),
        slot(2, 'failed', null, 'policy_refusal'),
      ],
    );
    const result = await reconcileGoogleFlowBatch(port, {
      ...batchTiming,
      requestedCandidateCount: 2,
    });
    expect(result).toMatchObject({ outcome: 'failed', usableCount: 0, failedCount: 2 });
    expect(result.candidates.map((candidate) => candidate.disposition)).toEqual([
      'provider_failed',
      'rejected_provider',
    ]);
  });

  /**
   * The one case a reload would have erased. The window expires with slot 2 still generating, and
   * slot 1's explicit failure — observed in the submitting page session — survives into the durable
   * record while slot 2 stays `uncertain` and can therefore never be retried.
   */
  it('keeps an in-session failure when the bound expires with another slot still generating', async () => {
    const port = cohortPort(
      () => 'bound',
      () => [slot(1, 'failed', null, 'provider_failure'), slot(2, 'processing', null, null, 55)],
    );
    const result = await reconcileGoogleFlowBatch(port, {
      ...batchTiming,
      requestedCandidateCount: 2,
    });
    expect(result).toMatchObject({ outcome: 'uncertain', progressPercent: 55 });
    expect(result.candidates).toEqual([
      {
        ordinal: 1,
        disposition: 'provider_failed',
        providerResultId: null,
        failureCopy: 'provider_failure',
        pageSessionOrdinal: 0,
      },
      {
        ordinal: 2,
        disposition: 'uncertain',
        providerResultId: null,
        failureCopy: null,
        pageSessionOrdinal: 0,
      },
    ]);
  });

  /**
   * MACHINE-OBSERVED, 2026-09-05: on a zero-cost x2 generation the first settled read gave one
   * identity and the following 120 reads gave another. A rule that attributed from a single read
   * would take the value the tile is about to stop having (D-118), so an identity has to hold still
   * across two consecutive reads, and the count of re-reads is reported rather than hidden.
   */
  it('waits through one identity change and attributes the identity that then holds', async () => {
    let reads = 0;
    const port = cohortPort(
      () => 'bound',
      () => {
        reads += 1;
        return [slot(1, 'completed', reads === 1 ? FIRST_ID : SECOND_ID)];
      },
    );
    const result = await reconcileGoogleFlowBatch(port, batchTiming);
    expect(result).toMatchObject({ outcome: 'completed', rereadCount: 1 });
    expect(result.candidates[0]?.providerResultId).toBe(SECOND_ID);
  });

  it('refuses an identity that alternates on every read, and downgrades it to uncertain', async () => {
    let reads = 0;
    const port = cohortPort(
      () => 'bound',
      () => {
        reads += 1;
        return [slot(1, 'completed', reads % 2 === 1 ? FIRST_ID : SECOND_ID)];
      },
    );
    const result = await reconcileGoogleFlowBatch(port, batchTiming);
    expect(result).toMatchObject({ outcome: 'uncertain' });
    expect(result.candidates).toEqual([
      {
        ordinal: 1,
        disposition: 'uncertain',
        providerResultId: null,
        failureCopy: null,
        pageSessionOrdinal: 0,
      },
    ]);
  });

  it('fails closed as uncertain when a cohort read throws after submission', async () => {
    const port = cohortPort(
      () => 'bound',
      () => {
        throw new Error('surface disappeared');
      },
    );
    await expect(reconcileGoogleFlowBatch(port, batchTiming)).resolves.toMatchObject({
      outcome: 'uncertain',
      cohort: 'detached',
    });
  });

  it('reports the provider percentage monotonically and never lets it go backwards', () => {
    expect(parseGoogleFlowLoadingPercentage(' 42 % ')).toBe(42);
    expect(parseGoogleFlowLoadingPercentage('101%')).toBeNull();
    expect(parseGoogleFlowLoadingPercentage('almost there')).toBeNull();
    expect(monotonicProgress(70, 12)).toBe(70);
    expect(monotonicProgress(70, null)).toBe(70);
    expect(monotonicProgress(null, 12)).toBe(12);
  });

  it('classifies a slot from the provider markup, and refuses to guess an unlabelled failure', () => {
    expect(classifyCandidateObservation(slot(1, 'processing'))).toBe('pending');
    expect(classifyCandidateObservation(slot(1, 'completed', FIRST_ID))).toBe('completed');
    expect(classifyCandidateObservation(slot(1, 'failed', null, 'provider_failure'))).toBe(
      'provider_failed',
    );
    expect(classifyCandidateObservation(slot(1, 'failed', null, 'policy_refusal'))).toBe(
      'rejected_provider',
    );
    // Stopped generating, produced nothing, and said nothing recognisable. Never "probably failed".
    expect(classifyCandidateObservation(slot(1, 'failed'))).toBe('uncertain');
  });

  it('has no Create capability, and no reload, inside reconciliation (mutation-sensitive)', () => {
    const source = readFileSync(
      path.resolve(__dirname, '../../apps/browser-worker/src/google-flow-batch-cohort.ts'),
      'utf8',
    ).replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gmu, '');
    const forbidden =
      /\b(?:clickCreate|submit|press|fill|type|reload|goto|navigate)\s*\(|\.click\s*\(/u;
    expect(source).not.toMatch(forbidden);
    expect(`${source}\nawait port.clickCreate();`).toMatch(forbidden);
    expect(`${source}\nawait port.reload();`).toMatch(forbidden);
  });

  /**
   * The negative control the whole milestone turns on: the consequential path contains no reload at
   * all, so no identity read before one can be compared with an identity read after one.
   */
  it('never reloads the owned tab on the consequential path (mutation-sensitive)', () => {
    const source = readFileSync(
      path.resolve(__dirname, '../../apps/browser-worker/src/attached-chrome-session.ts'),
      'utf8',
    ).replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gmu, '');
    expect(source).not.toMatch(/\.reload\s*\(/u);
    expect(`${source}\nawait page.reload();`).toMatch(/\.reload\s*\(/u);
  });
});

/**
 * The settled-object rule, MACHINE-OBSERVED on 2026-09-05 across one complete zero-cost x2 video
 * generation. The class-token sets below are the ones the provider actually rendered at each phase.
 */
describe('a settled provider result tile', () => {
  const PLACEHOLDER = [
    'container',
    'perlin-container',
    'perlin-layer',
    'perlin-layer-1',
    'reuse-button',
    'always-show-tile-details',
  ];
  const PROCESSING = [...PLACEHOLDER, 'loading-percentage'];
  const SETTLING = [...PLACEHOLDER, 'thumbnail', 'fading-out', 'backdrop-unblur-overlay'];
  const COMPLETED = [
    'container',
    'thumbnail',
    'resolution-badge',
    'hover-overlay-has-progress-bar',
    'project-tile-hover-footer',
  ];

  it('refuses a placeholder, a processing tile, and a tile still fading out of the placeholder', () => {
    expect(isSettledProviderResultTile({ classTokens: PLACEHOLDER, hasMedia: false })).toBe(false);
    expect(isSettledProviderResultTile({ classTokens: PROCESSING, hasMedia: false })).toBe(false);
    // The one that matters: this tile *has* a poster, and it is not the poster it keeps.
    expect(isSettledProviderResultTile({ classTokens: SETTLING, hasMedia: true })).toBe(false);
  });

  it('accepts a completed tile, and only when it actually carries media', () => {
    expect(isSettledProviderResultTile({ classTokens: COMPLETED, hasMedia: true })).toBe(true);
    expect(isSettledProviderResultTile({ classTokens: COMPLETED, hasMedia: false })).toBe(false);
  });

  it('counts exactly the phases the provider marks as generating', () => {
    expect(isGeneratingProviderResultTile(PLACEHOLDER)).toBe(true);
    expect(isGeneratingProviderResultTile(PROCESSING)).toBe(true);
    expect(isGeneratingProviderResultTile(SETTLING)).toBe(true);
    expect(isGeneratingProviderResultTile(COMPLETED)).toBe(false);
  });

  it('keeps an unsettled tile out of both the baseline and the attribution', () => {
    const generating = {
      ...inventory(),
      items: [
        {
          providerResultId: `flow_media_sha256_${'a'.repeat(64)}`,
          imageReady: false,
          videoReady: true,
          settled: false,
        },
      ],
      generatingCount: 1,
    };
    const empty = inventory();
    // A baseline still holding a generating tile agrees with an empty one: the tile is not yet a
    // member of the population either side of the comparison describes.
    expect(resultInventoryIdentitiesAgree(empty, generating)).toBe(true);
    expect(attributeGoogleFlowInventory(empty, generating, 'video')).toEqual({
      kind: 'none',
      newResultCount: 0,
    });
  });
});

describe('canonical pre-Create reconciliation', () => {
  // Real provider identity shapes: the agreement predicate compares the same population attribution
  // does, so a placeholder string would make every case pass vacuously.
  const id = (seed: string) => `flow_media_sha256_${seed.repeat(64).slice(0, 64)}`;
  const inventory = (...ids: string[]) => ({
    pageSessionOrdinal: 0,
    items: ids.map((seed) => ({
      providerResultId: id(seed),
      imageReady: false,
      videoReady: true,
      settled: true,
    })),
    rejectedCount: 0,
    generatingCount: 0,
    readComplete: true,
    inventoryCoverage: 'full' as const,
  });

  it('agrees only when the same identities are present, regardless of order', () => {
    expect(resultInventoryIdentitiesAgree(inventory('a', 'b'), inventory('b', 'a'))).toBe(true);
    expect(resultInventoryIdentitiesAgree(inventory(), inventory())).toBe(true);
  });

  it('disagrees when an identity arrives, leaves, or is swapped for another', () => {
    expect(resultInventoryIdentitiesAgree(inventory('a'), inventory('a', 'b'))).toBe(false);
    expect(resultInventoryIdentitiesAgree(inventory('a', 'b'), inventory('a'))).toBe(false);
    // The count is preserved and the set is not: length alone would pass this and must not.
    expect(resultInventoryIdentitiesAgree(inventory('a', 'b'), inventory('a', 'c'))).toBe(false);
  });

  it('absorbs only when each of the five independently necessary conditions holds', () => {
    const allowed = {
      createAttempted: false,
      inventoryReadValid: true,
      identityCanonicalisable: true,
      identitySettled: true,
      consequentialSubmissionStarted: false,
    };
    expect(canAbsorbGoogleFlowPrecreateIdentity(allowed)).toBe(true);
    for (const key of Object.keys(allowed) as Array<keyof typeof allowed>) {
      expect(
        canAbsorbGoogleFlowPrecreateIdentity({
          ...allowed,
          [key]: !allowed[key],
        }),
        key,
      ).toBe(false);
    }
  });

  it('makes an observed but uncanonicalisable relevant item invalidate the read', () => {
    const invalid = {
      ...inventory('a'),
      readDiagnostics: {
        observedRelevantCount: 2,
        uncanonicalisableCount: 1,
        ambiguousIdentityCount: 0,
        unsettledRelevantCount: 0,
      },
    };
    expect(googleFlowInventoryReadIsValid(invalid)).toBe(false);
    expect(
      classifyGoogleFlowPrecreateTransition(inventory('a'), invalid, new Set([id('a')])),
    ).toMatchObject({
      valid: false,
    });
  });

  it('succeeds on one complete valid clean pass rather than elapsed quiet time', async () => {
    let waits = 0;
    const initial = inventory('a');
    const result = await reconcileGoogleFlowPrecreateInventory(
      {
        read: async () => inventory('a'),
        wait: async () => {
          waits += 1;
        },
      },
      { initialInventory: initial, maximumReads: 8 },
    );
    expect(result).toMatchObject({ kind: 'reconciled', reads: 1, absorbed: 0 });
    expect(waits).toBe(0);
  });

  it('keeps known identities monotonic across removal and post-Create reappearance', async () => {
    const reads = [inventory('b'), inventory('b')];
    const result = await reconcileGoogleFlowPrecreateInventory(
      {
        read: async () => reads.shift() ?? inventory('b'),
        wait: async () => undefined,
      },
      { initialInventory: inventory('a', 'b'), maximumReads: 8 },
    );
    expect(result.kind).toBe('reconciled');
    if (result.kind !== 'reconciled') return;
    expect(result.baseline.items.map((entry) => entry.providerResultId)).toEqual([
      id('a'),
      id('b'),
    ]);
    expect(
      attributeGoogleFlowInventory(result.baseline, inventory('a', 'b', 'c'), 'video'),
    ).toEqual({
      kind: 'attributed',
      newResultCount: 1,
      results: [{ providerResultId: id('c'), mediaReady: true }],
    });
  });

  it('absorbs replacement-shaped canonical churn and requires a subsequent clean pass', async () => {
    const reads = [inventory('b'), inventory('b')];
    const result = await reconcileGoogleFlowPrecreateInventory(
      {
        read: async () => reads.shift() ?? inventory('b'),
        wait: async () => undefined,
      },
      { initialInventory: inventory('a'), maximumReads: 8 },
    );
    expect(result).toMatchObject({ kind: 'reconciled', reads: 2, absorbed: 1 });
    if (result.kind === 'reconciled') {
      expect(result.transitions[0]).toMatchObject({
        additions: [{ providerResultId: id('b') }],
        removals: [id('a')],
        replacementShapedChurn: true,
      });
    }
  });

  it('fails closed when active churn exhausts the separately named read bound', async () => {
    let read = 0;
    const result = await reconcileGoogleFlowPrecreateInventory(
      {
        read: async () => inventory(read++ % 2 === 0 ? 'b' : 'a'),
        wait: async () => undefined,
      },
      { initialInventory: inventory('a'), maximumReads: 3 },
    );
    expect(result).toMatchObject({
      kind: 'refused',
      reason: 'reconciliation_bound_exhausted',
      reads: 3,
    });
  });

  it('retires the fixed quiet-time baseline and names the max-read bound without repurposing it', () => {
    const source = readFileSync('apps/browser-worker/src/attached-chrome-session.ts', 'utf8');
    expect(source).toContain('const GOOGLE_FLOW_PRECREATE_RECONCILIATION_MAX_READS = 8;');
    expect(source).not.toContain('GOOGLE_FLOW_RESULT_BASELINE_AGREEING_READS');
    expect(source).not.toContain('GOOGLE_FLOW_RESULT_BASELINE_SETTLE_MILLISECONDS');
  });
});

/**
 * The page-session invariant, at the two places a set difference is actually taken.
 *
 * Two paid x2 runs each recorded one genuine output and one 720x1280 file an earlier free run had
 * made — the same file both times. The generalised rule the Product Owner drew from that is that
 * identities observed before a reload and after a reload are never comparable, and that no code path
 * may treat them as if they were. These are the controls for it.
 */
describe('the page-session invariant', () => {
  const identity = (seed: string) => `flow_media_sha256_${seed.repeat(64).slice(0, 64)}`;
  const session = (ordinal: number, ...ids: string[]): GoogleFlowResultInventory => ({
    pageSessionOrdinal: ordinal,
    items: ids.map((seed) => ({
      providerResultId: identity(seed),
      imageReady: false,
      videoReady: true,
      settled: true,
    })),
    rejectedCount: 0,
    generatingCount: 0,
    readComplete: true,
    inventoryCoverage: 'full',
  });

  it('refuses to attribute across a reload, and attributes the same difference inside one session', () => {
    // Negative control: identical observations, different sessions. Nothing is attributed.
    expect(attributeGoogleFlowInventory(session(0, 'a'), session(1, 'a', 'b'), 'video', 1)).toEqual(
      {
        kind: 'cross_page_session',
        newResultCount: 0,
      },
    );
    // Positive control beside it: the same difference inside one session attributes normally, so
    // the refusal above is the session rule firing rather than a broken comparison.
    expect(attributeGoogleFlowInventory(session(0, 'a'), session(0, 'a', 'b'), 'video', 1)).toEqual(
      {
        kind: 'attributed',
        newResultCount: 1,
        results: [{ providerResultId: identity('b'), mediaReady: true }],
      },
    );
  });

  it('never reports two observations from different sessions as agreeing', () => {
    expect(resultInventoryIdentitiesAgree(session(0, 'a'), session(1, 'a'))).toBe(false);
    expect(resultInventoryIdentitiesAgree(session(0, 'a'), session(0, 'a'))).toBe(true);
  });
});
