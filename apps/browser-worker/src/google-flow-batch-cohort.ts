/**
 * Attribution by the provider's **own** grouping of one generation's outputs.
 *
 * ## What changed, and why it is not a patch to the old rule
 *
 * Until now a generation's outputs were found by set difference over media identities: read the
 * grid before the click, read it after, and whatever is new is ours. That is sound only while the
 * identities on both sides mean the same thing, and two paid x2 runs proved they need not — each
 * recorded one genuine output and one 720x1280 file from an earlier free run, the same file both
 * times.
 *
 * MACHINE-OBSERVED, 2026-09-05, three read-only attachments to the authorized project: the result
 * grid is not a flat list of tiles. Every generation renders its own container, and that container
 * holds exactly the outputs of that generation:
 *
 * ```
 * cdk-virtual-scroll-viewport.tiles-container
 * └── div.virtual-scroll-container
 *     └── div.batch-container.virtual-item-container      ← one generation
 *         ├── div.batch-tiles-section
 *         │   └── div.tile-row
 *         │       ├── flow-grid-tile-container            ← candidate 1
 *         │       └── flow-grid-tile-container            ← candidate 2
 *         └── flow-batch-info
 *             ├── div.batch-toolbar
 *             └── div.below-toolbar
 *                 ├── flow-expandable-prompt
 *                 ├── div.ingredients-list
 *                 └── div.metadata  (two rows; the second states model and settings)
 * ```
 *
 * Census of one settled grid: seven batch containers over nine rendered tiles — five holding one
 * tile and two holding two, matching the x1 and x2 generations the durable record says were run.
 * `docs`' previous statement that "nothing groups the outputs of one generation" described the
 * `tile-row`, which is pure layout; the batch container above it is not.
 *
 * A cohort is therefore a **request-scoped** grouping the provider owns, which is one of the three
 * bases D-118 named for multi-output attribution, and the only one this surface actually offers.
 *
 * ## Why the cohort is an element rather than an id
 *
 * A batch container carries no id attribute — no `data-*`, nothing but Angular's own scoping
 * markers. So the cohort is identified as *the container that did not exist in this page before
 * Echoo clicked Create*, held as a live reference to that DOM node.
 *
 * That has a property no string identity has: **it cannot survive a reload**. A reload replaces the
 * page's JavaScript context, so the reference dies with it. The attribution window is bounded by
 * the page session as a matter of physics rather than of discipline, and identities observed before
 * and after a reload are never compared because after a reload there is nothing left to compare.
 */

import {
  aggregateBatchOutcome,
  CANDIDATE_COMPLETED,
  CANDIDATE_PROVIDER_FAILED,
  CANDIDATE_REJECTED_PROVIDER,
  CANDIDATE_UNCERTAIN,
  type BatchOutcome,
  type CandidateDisposition,
} from '../../../packages/contracts/src/index';
import {
  isGeneratingProviderResultTile,
  isSettledProviderResultTile,
} from './google-flow-reconciliation';

/**
 * What the provider's copy says about a slot that produced no media.
 *
 * A **classification**, never the text: the regular expressions run inside the page and only the
 * name of the shape that matched comes back, because provider copy may quote a person's prompt.
 */
export const GOOGLE_FLOW_FAILURE_COPY_SHAPES = ['provider_failure', 'policy_refusal'] as const;
export type GoogleFlowFailureCopyShape = (typeof GOOGLE_FLOW_FAILURE_COPY_SHAPES)[number];

/**
 * A content or safety refusal. Checked first, because it is the more specific of the two and the
 * one that must never be retried: the next attempt reaches the same answer and spends credits to do
 * it. The Product Owner's own observation is that a highly photorealistic human reference makes one
 * more likely; that stays an observation, and Echoo surfaces the refusal for a person to act on
 * rather than inferring a model change from it.
 */
export const GOOGLE_FLOW_POLICY_REFUSAL_COPY_SHAPE =
  '(?:policy|guidelines|not allowed|blocked|violat|unsafe|content restriction)';

/**
 * An ordinary provider failure. MACHINE-OBSERVED and PRODUCT-OWNER-OBSERVED, 2026-09-05: one tile
 * of an x2 batch rendered a card reading that audio generation had failed and that the account had
 * not been charged for it, while the sibling completed normally (KI-130).
 *
 * The expression runs inside the page and only the name of the shape that matched comes back. It is
 * corroboration, not the discriminator: a slot that has stopped generating and has produced no
 * media has failed whatever its copy says, and copy that matches nothing recognisable leaves the
 * slot `uncertain` rather than assuming which kind of failure it was.
 */
export const GOOGLE_FLOW_PROVIDER_FAILURE_COPY_SHAPE =
  '(?:generation failed|failed to generate|have not been charged|something went wrong|try again)';

/** One candidate slot of one cohort, as one observation reads it. */
export type GoogleFlowCandidateObservation = {
  /** Position inside the provider's own batch, 1-based. Never a position in the whole grid. */
  ordinal: number;
  classTokens: string[];
  /** Whether this slot actually renders a media element. Never inferred from having an identity. */
  hasMedia: boolean;
  /** The canonical provider identity of this slot's media, when it has settled media. */
  providerResultId: string | null;
  providerMediaId?: string;
  mediaKind: 'image' | 'video' | 'unknown';
  /** The provider's own live progress value for this slot, 0-100, while it is generating. */
  loadingPercent: number | null;
  failureCopy: GoogleFlowFailureCopyShape | null;
};

export type GoogleFlowCohortRead =
  /** The bound container is no longer in the document. The page session ended; nothing is read. */
  { kind: 'detached' } | { kind: 'read'; candidates: GoogleFlowCandidateObservation[] };

/**
 * The progress value the provider renders on a generating tile.
 *
 * MACHINE-OBSERVED: a processing tile carries `loading-percentage` and a placeholder does not, so
 * the presence of this element is itself the "the provider has started work" signal, and its value
 * is how far along it is. Returns `null` for anything that is not a plain percentage, because a
 * progress bar that lies is worse than one that is absent.
 */
export function parseGoogleFlowLoadingPercentage(raw: string | null | undefined): number | null {
  if (typeof raw !== 'string') return null;
  const match = /(\d{1,3})\s*%/u.exec(raw.replace(/[\t\n\f\r ]+/gu, ' '));
  if (!match?.[1]) return null;
  const value = Number.parseInt(match[1], 10);
  return Number.isInteger(value) && value >= 0 && value <= 100 ? value : null;
}

/**
 * Progress that only ever moves forward.
 *
 * The provider is free to re-render a lower number — a second tile of the same batch reports its
 * own progress, and the element can disappear and come back. A person reading "creating scene 3 of
 * 8" must never watch it go backwards, so the durable value is the maximum seen.
 */
export function monotonicProgress(previous: number | null, observed: number | null): number | null {
  if (observed === null) return previous;
  if (previous === null) return observed;
  return Math.max(previous, observed);
}

/**
 * What one candidate slot currently is.
 *
 * Fail-closed in both directions, and the closed direction is different at each end:
 *
 * - a slot that still carries the provider's generating markup is `pending`, whatever else it has;
 * - a slot with settled media is `completed`;
 * - a slot that has stopped generating and has no media has **failed**, and which kind of failure it
 *   is comes from the provider's own copy: a policy refusal will refuse identically next time and is
 *   never retried, while an ordinary failure may be. A slot that has stopped generating, has no
 *   media, and says nothing recognisable is `uncertain` — not "probably failed", because that
 *   distinction is the one that decides whether money may be spent again.
 */
export function classifyCandidateObservation(
  observation: GoogleFlowCandidateObservation,
): CandidateDisposition | 'pending' {
  if (isGeneratingProviderResultTile(observation.classTokens)) return 'pending';
  const settled = isSettledProviderResultTile({
    classTokens: observation.classTokens,
    hasMedia: observation.hasMedia,
  });
  // Media **and** an identity. A tile that renders media Echoo cannot name is not a result it can
  // attribute, and a tile that carries an identity but no media has not produced anything yet.
  if (settled && observation.providerResultId !== null) return CANDIDATE_COMPLETED;
  if (observation.failureCopy === 'policy_refusal') return CANDIDATE_REJECTED_PROVIDER;
  if (observation.failureCopy === 'provider_failure') return CANDIDATE_PROVIDER_FAILED;
  return CANDIDATE_UNCERTAIN;
}

export type GoogleFlowCandidateRecord = {
  ordinal: number;
  disposition: CandidateDisposition;
  providerResultId: string | null;
  providerMediaId?: string;
  failureCopy: GoogleFlowFailureCopyShape | null;
  /** Which page session this disposition was read in. Zero is the session that clicked Create. */
  pageSessionOrdinal: number;
};

export type GoogleFlowBatchReconciliationResult = {
  outcome: BatchOutcome;
  /** `bound` when a cohort was identified; every other value is a refusal with a name. */
  cohort: 'bound' | 'not_observed' | 'ambiguous' | 'detached' | 'wrong_size';
  candidates: GoogleFlowCandidateRecord[];
  usableCount: number;
  failedCount: number;
  /** The provider's own progress for this generation, monotonic, 0-100. */
  progressPercent: number | null;
  acknowledgementMilliseconds: number | null;
  processingMilliseconds: number | null;
  elapsedMilliseconds: number;
  /** How many times the terminal candidate set changed before it held still. Evidence. */
  rereadCount: number;
  observedCandidateCount: number;
  /** Always `0`. Recorded so the durable row states the invariant rather than implying it. */
  pageSessionOrdinal: 0;
};

/**
 * The port the batch reconciler is allowed to use.
 *
 * There is **no reload**, and that absence is the mechanism rather than an omission. Reload was how
 * M04 read a surface that did not update itself; this surface renders a live `loading-percentage`,
 * so it does update itself, and a reload inside the window would do two harmful things at once —
 * end the page session that owns the cohort, and destroy the failure state of any candidate that
 * failed, which is exactly why the failed siblings of both paid runs were invisible.
 *
 * There is likewise no click, no keyboard, no navigation and no callback through which one could be
 * requested, so no reconciliation path can reach a Create.
 */
export type GoogleFlowBatchReconciliationPort = {
  /**
   * Attempts to bind the cohort: the one batch container that is new in this page session.
   *
   * `pending` while nothing new has appeared yet, `ambiguous` when more than one container is new —
   * which means another generation is in this grid and which of them is ours is not decidable.
   */
  bindCohort(): Promise<'pending' | 'bound' | 'ambiguous'>;
  readCohort(): Promise<GoogleFlowCohortRead>;
  wait(milliseconds: number): Promise<void>;
  now(): number;
  onObservation?(): Promise<void>;
  onProgress?(progress: {
    percent: number | null;
    completed: number;
    failed: number;
    pending: number;
  }): Promise<void>;
  onTransition?(transition: {
    state: 'submitted' | 'processing' | 'completed';
    elapsedMilliseconds: number;
  }): Promise<void>;
};

export type GoogleFlowBatchReconciliationOptions = {
  requestedCandidateCount: number;
  acknowledgementTimeoutMilliseconds: number;
  pollIntervalMilliseconds: number;
  maximumDurationMilliseconds: number;
  /**
   * Stop watching once every slot is at 100% with no failure but some slot still renders as
   * generating for this long. Headless Chrome left a finished tile animating for the whole 18-minute
   * bound (live 2026-11-13) while a fresh tab showed the video; the caller then decides from the
   * independent inventory read. Absent: watch until the bound, as before.
   */
  stalledAtFullProgressMilliseconds?: number;
};

const TERMINAL_AGREEING_READS = 2;

/**
 * Reconciles one already-clicked batch inside one page session.
 *
 * Submission is outside this function and outside its port. The loop binds the cohort, then watches
 * every candidate slot in it until each has a terminal disposition, and reports what it saw. It
 * never decides to submit anything, never reloads, and never compares an identity read in this page
 * session against one read in another, because it has no way to reach another.
 */
export async function reconcileGoogleFlowBatch(
  port: GoogleFlowBatchReconciliationPort,
  options: GoogleFlowBatchReconciliationOptions,
): Promise<GoogleFlowBatchReconciliationResult> {
  const { requestedCandidateCount } = options;
  if (
    !Number.isInteger(requestedCandidateCount) ||
    requestedCandidateCount < 1 ||
    requestedCandidateCount > 4 ||
    options.acknowledgementTimeoutMilliseconds <= 0 ||
    options.pollIntervalMilliseconds <= 0 ||
    options.maximumDurationMilliseconds <= options.acknowledgementTimeoutMilliseconds
  ) {
    throw new Error('GOOGLE_FLOW_BATCH_RECONCILIATION_OPTIONS_INVALID');
  }

  const startedAt = port.now();
  let acknowledgementMilliseconds: number | null = null;
  let processingMilliseconds: number | null = null;
  let progressPercent: number | null = null;
  let rereadCount = 0;
  let observedCandidateCount = 0;
  let bound = false;
  const emitted = new Set<string>();

  const transition = async (state: 'submitted' | 'processing' | 'completed'): Promise<void> => {
    if (emitted.has(state)) return;
    emitted.add(state);
    await port.onTransition?.({
      state,
      elapsedMilliseconds: Math.max(0, port.now() - startedAt),
    });
  };

  const finish = async (
    cohort: GoogleFlowBatchReconciliationResult['cohort'],
    candidates: GoogleFlowCandidateRecord[],
  ): Promise<GoogleFlowBatchReconciliationResult> => {
    const outcome = aggregateBatchOutcome({
      requestedCandidateCount,
      dispositions: candidates.map((candidate) => candidate.disposition),
    });
    if (outcome === 'completed' || outcome === 'partial_success') await transition('completed');
    return {
      outcome: cohort === 'bound' ? outcome : 'uncertain',
      cohort,
      candidates,
      usableCount: candidates.filter((entry) => entry.disposition === CANDIDATE_COMPLETED).length,
      failedCount: candidates.filter(
        (entry) =>
          entry.disposition === CANDIDATE_PROVIDER_FAILED ||
          entry.disposition === CANDIDATE_REJECTED_PROVIDER,
      ).length,
      progressPercent,
      acknowledgementMilliseconds,
      processingMilliseconds,
      elapsedMilliseconds: Math.max(0, port.now() - startedAt),
      rereadCount,
      observedCandidateCount,
      pageSessionOrdinal: 0,
    };
  };

  await transition('submitted');

  // Phase A — bind the cohort. A generation that never renders a container of its own is a
  // generation this code cannot attribute, and saying so is the whole point.
  while (port.now() - startedAt < options.acknowledgementTimeoutMilliseconds) {
    let binding: 'pending' | 'bound' | 'ambiguous';
    try {
      binding = await port.bindCohort();
    } catch {
      return finish('not_observed', []);
    }
    await port.onObservation?.();
    if (binding === 'ambiguous') return finish('ambiguous', []);
    if (binding === 'bound') {
      bound = true;
      acknowledgementMilliseconds = Math.max(0, port.now() - startedAt);
      break;
    }
    await port.wait(options.pollIntervalMilliseconds);
  }
  if (!bound) return finish('not_observed', []);

  // Phase B — watch the cohort's own slots, in this page session, until each is terminal.
  let terminalSignature: string | undefined;
  let agreeingReads = 0;
  // What each slot was last seen to be, whether or not the cohort as a whole was terminal. A run
  // that exhausts its bound with one slot still generating must still record that the other slot
  // failed — that observation is real, it was made in this page session, and it is exactly the
  // evidence a reload would have destroyed.
  const latest = new Map<number, GoogleFlowCandidateRecord>();
  let stalledSince: number | undefined;
  while (port.now() - startedAt < options.maximumDurationMilliseconds) {
    let read: GoogleFlowCohortRead;
    try {
      read = await port.readCohort();
    } catch {
      return finish('detached', []);
    }
    await port.onObservation?.();
    if (read.kind === 'detached') return finish('detached', []);

    observedCandidateCount = read.candidates.length;
    if (read.candidates.length > requestedCandidateCount) {
      // More outputs in this cohort than the job asked for. Not decidable, and never guessed.
      return finish('wrong_size', []);
    }

    const classified = read.candidates.map((candidate) => ({
      candidate,
      disposition: classifyCandidateObservation(candidate),
    }));
    for (const entry of classified) {
      progressPercent = monotonicProgress(progressPercent, entry.candidate.loadingPercent);
    }
    const pending = classified.filter((entry) => entry.disposition === 'pending').length;
    const completed = classified.filter(
      (entry) => entry.disposition === CANDIDATE_COMPLETED,
    ).length;
    const failed = classified.length - pending - completed;
    if (pending > 0 || progressPercent !== null) {
      processingMilliseconds ??= Math.max(0, port.now() - startedAt);
      await transition('processing');
    }
    await port.onProgress?.({ percent: progressPercent, completed, failed, pending });

    const records: GoogleFlowCandidateRecord[] = classified
      .filter((entry) => entry.disposition !== 'pending')
      .map((entry) => ({
        ordinal: entry.candidate.ordinal,
        disposition: entry.disposition as CandidateDisposition,
        providerResultId: entry.candidate.providerResultId,
        ...(entry.candidate.providerMediaId
          ? { providerMediaId: entry.candidate.providerMediaId }
          : {}),
        failureCopy: entry.candidate.failureCopy,
        pageSessionOrdinal: 0 as const,
      }));
    for (const record of records) latest.set(record.ordinal, record);

    if (pending === 0 && classified.length === requestedCandidateCount) {
      const signature = JSON.stringify(
        records.map((record) => [record.ordinal, record.disposition, record.providerResultId]),
      );
      if (terminalSignature === signature) {
        agreeingReads += 1;
        if (agreeingReads >= TERMINAL_AGREEING_READS - 1) return finish('bound', records);
      } else {
        // A terminal set that differs from the previous one is a surface that has not finished
        // changing, not a contradiction. Keep watching inside the same bound (D-118).
        if (terminalSignature !== undefined) rereadCount += 1;
        terminalSignature = signature;
        agreeingReads = 0;
      }
    } else {
      terminalSignature = undefined;
      agreeingReads = 0;
    }
    if (
      options.stalledAtFullProgressMilliseconds !== undefined &&
      progressPercent === 100 &&
      failed === 0 &&
      pending > 0 &&
      classified.length === requestedCandidateCount
    ) {
      stalledSince ??= port.now();
      if (port.now() - stalledSince >= options.stalledAtFullProgressMilliseconds) break;
    } else {
      stalledSince = undefined;
    }
    await port.wait(options.pollIntervalMilliseconds);
  }

  // The bound expired. Every slot that reached a terminal disposition in this page session keeps
  // it — that is the observation a reload would have erased — and every slot that did not is
  // `uncertain`, which is the one disposition that never retries and never becomes an asset.
  //
  // A `completed` slot is the one exception, and it is downgraded: a completion carries an identity,
  // and an identity is only an identity once two consecutive reads agreed on it. Reaching the bound
  // means that never happened, so what the last read called a completed output is a value the tile
  // may still be about to stop having (D-118). A failure carries no identity and keeps its meaning.
  const timedOut: GoogleFlowCandidateRecord[] = Array.from(
    { length: requestedCandidateCount },
    (_unused, index) => {
      const observed = latest.get(index + 1);
      if (!observed || observed.disposition === CANDIDATE_COMPLETED) {
        return {
          ordinal: index + 1,
          disposition: CANDIDATE_UNCERTAIN,
          providerResultId: null,
          failureCopy: observed?.failureCopy ?? null,
          pageSessionOrdinal: 0,
        };
      }
      return observed;
    },
  );
  return finish('bound', timedOut);
}
