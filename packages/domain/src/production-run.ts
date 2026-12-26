import {
  deepQcMaxWindowsSchema,
  deepQcSpanSchema,
  deepQcWindowSchema,
  productionCreditsSchema,
  productionJobConfigSchema,
  type DeepQcResult,
  type DeepQcSpan,
  type DeepQcWindow,
  type ProductionDecision,
  type ProductionItem,
  type ProductionItemState,
  type ProductionJobConfig,
  type ProductionRun,
  type ProductionRunState,
} from '../../contracts/src/production-run';
import type { PresenceStateView } from '../../contracts/src/presence';
import { editorDigest } from '../../contracts/src/studio-editor';
import { canonicalEditorJson, editorSha256 } from './editor-canonical';

export function configDigest(config: unknown): string {
  return editorSha256(productionJobConfigSchema.parse(config));
}

type ApprovalSnapshot = {
  config: ProductionJobConfig;
  configDigest: string;
  approvedMax: number;
};
type ApprovalDifference = keyof ProductionJobConfig | 'quote' | 'configDigest' | 'readback';

export function matchPreparedToApproval(
  prepared: { config: unknown; quote: unknown; readbackMatches: boolean },
  approval: ApprovalSnapshot,
): { decision: 'submit' } | { decision: 'needs_reapproval'; changedFields: ApprovalDifference[] } {
  const candidate = productionJobConfigSchema.safeParse(prepared.config);
  const approved = productionJobConfigSchema.safeParse(approval.config);
  const configKeys = Object.keys(productionJobConfigSchema.shape) as (keyof ProductionJobConfig)[];
  const changedFields: ApprovalDifference[] = [];
  if (candidate.success && approved.success) {
    changedFields.push(
      ...configKeys.filter(
        (key) =>
          canonicalEditorJson(candidate.data[key]) !== canonicalEditorJson(approved.data[key]),
      ),
    );
  } else if (!candidate.success) {
    changedFields.push(
      ...configKeys.filter((key) => candidate.error.issues.some((issue) => issue.path[0] === key)),
    );
    // Reject an invalid object even when the issue cannot be attributed to a material field.
    if (!changedFields.length) changedFields.push('configDigest');
  }
  if (
    (!approved.success || editorSha256(approved.data) !== approval.configDigest) &&
    !changedFields.includes('configDigest')
  ) {
    changedFields.push('configDigest');
  }
  const quote = productionCreditsSchema.safeParse(prepared.quote);
  if (
    !quote.success ||
    !productionCreditsSchema.safeParse(approval.approvedMax).success ||
    quote.data > approval.approvedMax
  ) {
    changedFields.push('quote');
  }
  if (prepared.readbackMatches !== true) changedFields.push('readback');
  return changedFields.length
    ? { decision: 'needs_reapproval', changedFields }
    : { decision: 'submit' };
}

export type ProductionReleaseEvidence = {
  jobId: string;
  kind:
    | 'cancel_before_create'
    | 'create_never_attempted'
    | 'create_fenced'
    | 'provider_no_charge'
    | 'po_reconciliation_no_charge'
    | 'provider_refused'
    | 'missing_output';
};
/** Projection of the live execution and its attributed charge, keyed by the production job ID. */
export type ProductionSpendJob = {
  id: string;
  create: 'not_attempted' | 'submitted' | 'uncertain';
  approvedMax: number;
  confirmedDebit?: number;
  releaseEvidence?: ProductionReleaseEvidence;
};
/** Projection of live_credit_exposures after resolving its engine job ID to the production job. */
export type ProductionExposure = {
  jobId: string;
  approvedAmount: number;
  disposition: 'held' | 'unresolved' | 'released';
};

export function canRelease(job: ProductionSpendJob, evidence?: ProductionReleaseEvidence): boolean {
  if (!evidence || evidence.jobId !== job.id || (job.confirmedDebit ?? 0) > 0) return false;
  switch (evidence.kind) {
    case 'cancel_before_create':
    case 'create_never_attempted':
    case 'create_fenced':
      return job.create === 'not_attempted';
    case 'provider_no_charge':
    case 'po_reconciliation_no_charge':
      return true;
    case 'provider_refused':
    case 'missing_output':
      return false;
  }
}

export function headroom(
  ceiling: number,
  jobs: readonly ProductionSpendJob[],
  exposures: readonly ProductionExposure[],
): number {
  const byJob = new Map(exposures.map((exposure) => [exposure.jobId, exposure]));
  let reserved = 0;
  let consumed = 0;
  for (const job of jobs) {
    const exposure = byJob.get(job.id);
    if (job.create === 'not_attempted') {
      if (exposure && exposure.disposition !== 'released') reserved += exposure.approvedAmount;
    } else if (exposure?.disposition !== 'released' || !canRelease(job, job.releaseEvidence)) {
      consumed +=
        job.confirmedDebit && job.confirmedDebit > 0 ? job.confirmedDebit : job.approvedMax;
    }
  }
  return ceiling - reserved - consumed;
}

/** Call from the approval transaction against its current revision and exposure snapshot. */
export function canReserveBatch(
  run: Pick<ProductionRun, 'creditCeiling' | 'revision'>,
  expectedRevision: number,
  jobs: readonly ProductionSpendJob[],
  exposures: readonly ProductionExposure[],
  requestedMaxima: readonly number[],
): boolean {
  return (
    run.revision === expectedRevision &&
    requestedMaxima.length > 0 &&
    requestedMaxima.every((amount) => productionCreditsSchema.safeParse(amount).success) &&
    requestedMaxima.reduce((sum, amount) => sum + amount, 0) <=
      headroom(run.creditCeiling, jobs, exposures)
  );
}

export function approvalValid(
  approval: { expiresAt: string; invalidated: boolean; cancelled: boolean },
  now: Date,
  presence: {
    policy: Pick<PresenceStateView['policy'], 'presenceRequired'>;
    session: Pick<NonNullable<PresenceStateView['session']>, 'expiresAt'> | null;
  },
): boolean {
  const nowMs = now.getTime();
  return (
    !approval.invalidated &&
    !approval.cancelled &&
    Date.parse(approval.expiresAt) > nowMs &&
    (!presence.policy.presenceRequired ||
      (presence.session !== null && Date.parse(presence.session.expiresAt) > nowMs))
  );
}

const minimumWindowOverlap = 0.25;

export function planDeepQcWindows(
  requiredSpan: DeepQcSpan,
  windowSeconds: number,
  maxWindows = 4,
): DeepQcSpan[] {
  const span = deepQcSpanSchema.parse(requiredSpan);
  deepQcMaxWindowsSchema.parse(maxWindows);
  if (!Number.isFinite(windowSeconds) || windowSeconds <= minimumWindowOverlap) {
    throw new RangeError('Deep QC windows must be longer than 0.25 s');
  }
  const windows: DeepQcSpan[] = [];
  let start = span.startSeconds;
  for (let index = 0; index < maxWindows; index++) {
    const end = Math.min(start + windowSeconds, span.endSeconds);
    // Move the final window back when it would otherwise contain a short tail.
    const windowStart =
      end === span.endSeconds ? Math.max(span.startSeconds, end - windowSeconds) : start;
    windows.push({ startSeconds: windowStart, endSeconds: end });
    if (end === span.endSeconds) break;
    start = end - minimumWindowOverlap;
  }
  return windows;
}

export function deepQcCoverage(
  requiredSpan: DeepQcSpan,
  windows: readonly DeepQcWindow[],
  maxWindows = 4,
): DeepQcResult {
  const span = deepQcSpanSchema.parse(requiredSpan);
  const inspected = windows
    .slice(0, deepQcMaxWindowsSchema.parse(maxWindows))
    .map((window) => deepQcWindowSchema.parse(window))
    .filter(
      ({ range }) => range.endSeconds > span.startSeconds && range.startSeconds < span.endSeconds,
    )
    .sort(
      (left, right) =>
        left.range.startSeconds - right.range.startSeconds ||
        right.range.endSeconds - left.range.endSeconds,
    );
  const merged: DeepQcSpan[] = [];
  let validOverlap = true;
  for (const { range, verdict } of inspected) {
    if (verdict === 'insufficient') continue;
    const previous = merged.at(-1);
    if (!previous || range.startSeconds > previous.endSeconds) {
      merged.push({ ...range });
    } else if (range.endSeconds > previous.endSeconds) {
      validOverlap &&= range.startSeconds <= previous.endSeconds - minimumWindowOverlap;
      previous.endSeconds = range.endSeconds;
    }
  }
  const inspectedRanges = merged.map((range) => ({
    startSeconds: Math.max(range.startSeconds, span.startSeconds),
    endSeconds: Math.min(range.endSeconds, span.endSeconds),
  }));
  let cursor = span.startSeconds;
  const coverageGaps: DeepQcSpan[] = [];
  for (const range of inspectedRanges) {
    if (range.startSeconds > cursor)
      coverageGaps.push({ startSeconds: cursor, endSeconds: range.startSeconds });
    cursor = range.endSeconds;
  }
  if (cursor < span.endSeconds)
    coverageGaps.push({ startSeconds: cursor, endSeconds: span.endSeconds });
  const sufficient = validOverlap && coverageGaps.length === 0;
  let verdict: DeepQcResult['verdict'] = sufficient ? 'consistent' : 'insufficient_evidence';
  if (inspected.some((window) => window.verdict === 'defect_clear')) verdict = 'defect_clear';
  else if (inspected.some((window) => window.verdict === 'defect_possible'))
    verdict = 'defect_possible';
  return { windows: inspected, inspectedRanges, coverageGaps, sufficient, verdict };
}

export function qcAutoRunAllowed(
  take: {
    id: string;
    fileSha256: string;
    holdout: boolean;
    evaluationMode: ProductionRun['evaluationMode'];
  },
  corpus: readonly { takeId: string; fileSha256: string; annotationSha: string | null }[],
): boolean {
  return (
    (!take.holdout && take.evaluationMode === 'normal') ||
    corpus.some(
      (entry) =>
        entry.takeId === take.id &&
        entry.fileSha256 === take.fileSha256 &&
        editorDigest.safeParse(entry.fileSha256).success &&
        editorDigest.safeParse(entry.annotationSha).success,
    )
  );
}

export const productionRunTransitions: Record<ProductionRunState, readonly ProductionRunState[]> = {
  draft: ['planning'],
  planning: ['plan_review'],
  plan_review: ['planning', 'preproduction'],
  preproduction: ['awaiting_batch_approval', 'producing'],
  awaiting_batch_approval: ['preproduction', 'producing'],
  producing: ['awaiting_review', 'editing'],
  awaiting_review: ['producing', 'editing'],
  editing: ['awaiting_edit_apply', 'finishing'],
  awaiting_edit_apply: ['editing', 'finishing'],
  finishing: ['final_review'],
  final_review: ['finishing', 'exporting'],
  exporting: ['completed', 'completed_with_omissions'],
  completed: [],
  completed_with_omissions: [],
  paused: [],
  cancelled: [],
  failed: [],
};

export const productionItemTransitions: Record<
  ProductionItemState,
  readonly ProductionItemState[]
> = {
  planned: ['prompt_ready', 'acquired'],
  prompt_ready: ['job_specified', 'acquired'],
  job_specified: ['approved', 'prompt_ready'],
  approved: ['queued', 'job_specified', 'prompt_ready'],
  queued: ['preparing', 'job_specified', 'prompt_ready'],
  preparing: ['submitted', 'uncertain', 'provider_refused', 'job_specified', 'prompt_ready'],
  submitted: ['generating', 'acquired', 'provider_refused', 'uncertain'],
  generating: ['acquired', 'provider_refused', 'uncertain'],
  acquired: ['qc_pending', 'qc_held', 'qc_running'],
  provider_refused: ['job_specified', 'uncertain'],
  uncertain: ['generating', 'acquired', 'provider_refused', 'job_specified'],
  qc_pending: ['qc_held', 'qc_running'],
  qc_held: ['qc_pending', 'qc_running'],
  qc_running: ['awaiting_verdict'],
  awaiting_verdict: ['accepted', 'rejected'],
  accepted: ['selected', 'rejected'],
  rejected: ['repair_drafting', 'accepted'],
  repair_drafting: ['retake_specified'],
  retake_specified: ['approved', 'prompt_ready'],
  selected: ['in_film', 'accepted', 'rejected'],
  in_film: [],
  omitted_by_decision: [],
};

type OmissionItem = Pick<ProductionItem, 'id' | 'runId'>;
function hasOmission(item: OmissionItem, decisions: readonly ProductionDecision[]): boolean {
  return decisions.some(
    (decision) =>
      decision.runId === item.runId &&
      decision.itemId === item.id &&
      decision.kind === 'omission' &&
      decision.actor === 'person' &&
      !!decision.reason.trim(),
  );
}

export function canRunTransition(
  from: ProductionRunState,
  to: ProductionRunState,
  context: {
    resumeState?: ProductionRunState;
    usingPinnedScript?: boolean;
    items?: readonly Pick<ProductionItem, 'id' | 'runId' | 'state'>[];
    decisions?: readonly ProductionDecision[];
  } = {},
): boolean {
  const next = productionRunTransitions[from];
  if (!next.length && from !== 'paused') return false;
  if (to === 'cancelled' || to === 'failed') return true;
  if (from === 'paused')
    return context.resumeState === to && productionRunTransitions[to].length > 0;
  if (to === 'paused') return true;
  if (to === 'preproduction' && (from === 'draft' || from === 'planning'))
    return context.usingPinnedScript === true;
  if (to === 'editing' && (from === 'preproduction' || from === 'awaiting_batch_approval')) {
    const items = context.items ?? [];
    return (
      items.length > 0 &&
      items.every(({ state }) => state === 'accepted' || state === 'omitted_by_decision')
    );
  }
  if (!next.includes(to)) return false;
  if (to === 'completed' || to === 'completed_with_omissions') {
    const items = context.items ?? [];
    const missing = items.filter((item) => item.state !== 'in_film');
    if (to === 'completed') return items.length > 0 && missing.length === 0;
    return (
      missing.length > 0 &&
      missing.every(
        (item) =>
          item.state === 'omitted_by_decision' && hasOmission(item, context.decisions ?? []),
      )
    );
  }
  return true;
}

export function canItemTransition(
  item: Pick<ProductionItem, 'id' | 'runId' | 'state'>,
  to: ProductionItemState,
  decisions: readonly ProductionDecision[] = [],
): boolean {
  if (to === 'omitted_by_decision') {
    return productionItemTransitions[item.state].length > 0 && hasOmission(item, decisions);
  }
  return productionItemTransitions[item.state].includes(to);
}
