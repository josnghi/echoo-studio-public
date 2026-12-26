/**
 * The global Job Center's contracts (M06-1k).
 *
 * This module holds only what the **global** surface adds: the shape of the read that feeds it, and
 * the retry rules. Everything about what a job *is* — its status, its bucket, its scene-local
 * ordinal, its counts, which actions it offers — comes from `studio-lifecycle.ts` and is shared with
 * Kết quả and Hoạt động unchanged. If the Job Center ever computed one of those differently, that
 * would be a bug rather than a variant (M06-1k §1).
 */

import type { GenerationIntent } from './live-execution';
import type {
  StudioGenerationExecutionView,
  StudioGenerationResultView,
  StudioShotView,
} from './studio';
import type { StudioJobStatus } from './studio-lifecycle';

/* ------------------------------------------------------------------------------------------------
 * The read that feeds the surface (§3).
 * ---------------------------------------------------------------------------------------------- */

export type StudioJobCenterEntryView = {
  generation: StudioGenerationResultView;
  /**
   * Where this job belongs. Any of these may be null and the job still appears (§3.1): a job with a
   * project but no content or scene is filed under that project as untargeted, and a job that cannot
   * be assigned to a project at all is filed under `Chưa phân loại`. The stranded jobs are exactly
   * the population this surface exists to show, so none is filtered out for want of metadata.
   */
  projectId: string | null;
  contentId: string | null;
  sceneOrder: number | null;
};

export type StudioJobCenterView = {
  contractVersion: 1;
  projects: { projectId: string; projectName: string }[];
  contents: { contentId: string; projectId: string; contentTitle: string }[];
  /** Scene descriptions, so a group header reads the same words the local surfaces use. */
  sceneLabels: { contentId: string; sceneOrder: number; sceneLabel: string }[];
  /** Every durable generation job this account holds, up to the read's bound. None is dropped. */
  entries: StudioJobCenterEntryView[];
  /**
   * Whether the read was bounded away from the whole set.
   *
   * Reported rather than implied: a surface that silently showed the newest N jobs and called itself
   * global would be the same untruth as a filter row that offers four of five buckets.
   */
  truncated: boolean;
  totalJobCount: number;
};

/**
 * How many jobs one Job Center read returns.
 *
 * Generous rather than unbounded. The Product Owner's database holds 69 jobs after six rounds of
 * live work, so this is far above any real account today, and a bound that is never reached is still
 * a bound the surface reports honestly when it is.
 */
export const STUDIO_JOB_CENTER_JOB_LIMIT = 500;

/* ------------------------------------------------------------------------------------------------
 * Retry (§5).
 *
 * A retry is a **new job**, linked to its predecessor by `retry_of_job_id`. The predecessor is never
 * mutated: both rows are true at once, and the history reads "#4 refused, #5 succeeded". Every gate
 * still runs server-side. What the one click removes is the second asking of a question the person
 * already answered on the same screen — never a gate.
 * ---------------------------------------------------------------------------------------------- */

/**
 * Why a retry lands in *Cần xử lý* instead of running.
 *
 * Each is a condition under which the clone is no longer the request the card described, so running
 * it anyway would mean the person confirmed A and the system ran B — which is worse than three
 * clicks.
 */
export const studioRetryDegradeReasons = [
  /** The predecessor did not end in a technical failure or a provider refusal. */
  'not_retryable',
  /** The predecessor carries no durable generation intent, so there is nothing to clone. */
  'intent_missing',
  /** The snapshot the card displayed is no longer the current one (§5 item 2a). */
  'snapshot_moved',
  /** Script revision, profile revision or references moved since — a different intent. */
  'content_moved',
  /** The authorized ceiling no longer covers this request. */
  'budget_exceeded',
  /** The shared provider generation gate refused the current request. */
  'provider_gate_refused',
  /** Presence is required by policy and no session is open, so one code is asked for first. */
  'presence_required',
  /** The predecessor never submitted and its unspent authorization could not be released (§5.1). */
  'authorization_unreleased',
  /** M06-2a. The shot the job resolves to was edited since the job was created (A02 §2). */
  'shot_changed',
  /** M06-2a. The shot the job resolves to is archived; restore it to retry (A02 §2, §3). */
  'shot_archived',
] as const;
export type StudioRetryDegradeReason = (typeof studioRetryDegradeReasons)[number];

/** Whether the shot a predecessor resolves to still holds what the predecessor was built from. */
export type StudioRetryShotState = 'unchanged' | 'changed' | 'archived';

/**
 * The shot condition of a Retry (Amendment A02 §2), from facts alone.
 *
 * `resolved` is the shot the predecessor resolves to now (`resolvedShot`, by `shot_id` or by the
 * primary flag), or null when the scene is still implicit; `storedShotContentRevision` is what the
 * predecessor's target recorded at creation.
 *
 * | stored | scene now     | condition                                            |
 * | set    | —             | equals the resolved shot's current `contentRevision` |
 * | null   | still implicit| the existing rule only — nothing here                |
 * | null   | now explicit  | the resolved primary has `contentRevision = 1`       |
 *
 * The third row is a legacy job after conversion. Materialization copied the implicit shot's
 * sources into the primary at content revision 1, so revision 1 means "the values this job was
 * built from"; anything higher means the person edited the shot, and the old prompt is not reused.
 * `revision` is deliberately not read: a reorder moves it and is not a content change.
 */
export function studioRetryShotState(input: {
  resolved: Pick<StudioShotView, 'archived' | 'contentRevision' | 'isPrimary' | 'revision'> | null;
  storedShotContentRevision: number | null;
}): StudioRetryShotState {
  const { resolved, storedShotContentRevision } = input;
  if (resolved === null) return storedShotContentRevision === null ? 'unchanged' : 'changed';
  if (resolved.archived) return 'archived';
  if (storedShotContentRevision !== null)
    return storedShotContentRevision === resolved.contentRevision ? 'unchanged' : 'changed';
  return resolved.isPrimary && resolved.contentRevision === 1 ? 'unchanged' : 'changed';
}

export type StudioRetryFacts = {
  /** The predecessor's projected status and movement, from the one projection. Never re-derived. */
  status: StudioJobStatus;
  moving: boolean;
  hasIntent: boolean;
  /** Whether the snapshot the card displayed still equals the one computed now. */
  snapshotMatches: boolean;
  /**
   * M06-2a. The shot condition ({@link studioRetryShotState}). Optional only so a fact set from before
   * shots reads as `unchanged`; the plan always supplies it. It is checked before `contentUnchanged`
   * so the reason names the shot rather than the script.
   */
  shot?: StudioRetryShotState;
  contentUnchanged: boolean;
  withinBudget: boolean;
  providerRefusal: string | null;
  presenceSatisfied: boolean;
  /**
   * Whether the predecessor's spend authorization is settled: either it submitted, so the
   * authorization was genuinely spent, or it never submitted and the unspent authorization can be
   * released through the existing route. Never satisfied by weakening the reservation.
   */
  authorizationSettled: boolean;
};

/**
 * Whether a retry may run, decided from facts alone.
 *
 * Pure and separate from the store, for the same reason `evaluateLiveAuthorizationRelease` is: every
 * fact can be varied one at a time, so each degrade condition has its own negative control rather
 * than only the combinations durable rows happen to allow.
 *
 * The order is deliberate. Structure first — a job that is not retryable at all, or that has no
 * intent to clone, is an absence rather than a degrade. Then the displayed snapshot, because a
 * snapshot that moved makes every later fact a statement about a different request than the one on
 * the screen.
 */
export function evaluateStudioRetry(
  facts: StudioRetryFacts,
): { eligible: true } | { eligible: false; reason: StudioRetryDegradeReason } {
  const refuse = (reason: StudioRetryDegradeReason) => ({ eligible: false as const, reason });
  if (facts.moving || (facts.status !== 'failed' && facts.status !== 'refused'))
    return refuse('not_retryable');
  if (!facts.hasIntent) return refuse('intent_missing');
  if (!facts.snapshotMatches) return refuse('snapshot_moved');
  if (facts.shot === 'archived') return refuse('shot_archived');
  if (facts.shot === 'changed') return refuse('shot_changed');
  if (!facts.contentUnchanged) return refuse('content_moved');
  if (!facts.withinBudget) return refuse('budget_exceeded');
  if (facts.providerRefusal !== null) return refuse('provider_gate_refused');
  if (!facts.presenceSatisfied) return refuse('presence_required');
  if (!facts.authorizationSettled) return refuse('authorization_unreleased');
  return { eligible: true };
}

/**
 * The canonical form of what the Retry card displayed (§5 item 2a).
 *
 * Everything about the **request** that can move between the card rendering and the click, in one
 * string: the intent the clone will carry, the content it was approved over, and the ceiling it may
 * spend. The click sends back the digest of this string and `liveJobsEnqueue` recomputes it from
 * current durable state, so a retry either runs the request the person saw or refuses and says the
 * snapshot moved. It never quietly runs a different one.
 *
 * Deliberately **not** included: provider readiness and policy. Those are gates rather than parts of
 * the request; the same provider gate is evaluated for this plan and again at live enqueue with
 * current server facts. They degrade a retry through {@link evaluateStudioRetry} instead.
 * Also excluded: anything the person did not see on the card.
 *
 * Every component is readable from the durable store alone, which is what lets the surface that
 * renders the card and the service that creates the job — two principals behind two routes — compute
 * the same value from the same rows rather than from each other.
 */
export function canonicalStudioRetrySnapshot(input: {
  jobId: string;
  intentDigest: string;
  scriptId: string;
  scriptRevision: number;
  profileId: string;
  profileRevision: number;
  referenceFingerprint: string;
  authorizedCreditBudget: number;
  /**
   * M06-2a. The shot the predecessor resolves to, when its scene is explicit (A02 §2). Absent for an
   * implicit scene and for a job with no scene, so their snapshot — and its digest — is exactly the
   * string it was before shots existed.
   */
  shot?: { shotId: string; contentRevision: number; archived: boolean };
}): string {
  return [
    `job=${input.jobId}`,
    `intent=${input.intentDigest}`,
    `script=${input.scriptId}@${String(input.scriptRevision)}`,
    `profile=${input.profileId}@${String(input.profileRevision)}`,
    `references=${input.referenceFingerprint}`,
    `budget=${String(input.authorizedCreditBudget)}`,
    ...(input.shot
      ? [
          `shot=${input.shot.shotId}@${String(input.shot.contentRevision)}${
            input.shot.archived ? ':archived' : ''
          }`,
        ]
      : []),
  ].join('\n');
}

/** What the Retry card shows, which is what the first-run confirmation card shows. */
export type StudioRetryDisplayView = {
  /** The final text the provider received, character for character. Never the scene it came from. */
  prompt: string;
  settings: StudioGenerationExecutionView;
  /** Every reference the clone will carry, in the order the provider will receive them. */
  references: { label: string; kind: string }[];
  /**
   * The ceiling this generation may spend, in credits.
   *
   * There is no pre-submission provider quote in this build: `studioGenerationPreflight` returns
   * `quote: { state: 'not_requested', reason: 'provider_quote_is_read_by_the_guarded_execution_path' }`
   * and the real quote is read inside the guarded execution path and persisted at submit time. So the
   * ceiling here is the authorized credit budget the intent carries — exactly what the first-run
   * confirmation card shows under *Ngân sách*, and the reason the two cards agree.
   */
  authorizedCreditBudget: number;
};

export type StudioRetryReleaseView = {
  /** Whether the predecessor's authorization is unspent, so it must be released before a new job. */
  required: boolean;
  /** Whether the existing release route's own guard would permit it. */
  permitted: boolean;
  /** The refusal code that guard returns, when it refuses. */
  refusalCode: string | null;
};

export type StudioRetryPlanView = {
  contractVersion: 1;
  /** The predecessor. Nothing in this flow mutates it. */
  jobId: string;
  projectId: string;
  scriptId: string;
  /** The approval summary needs it and no preflight report carries it; read from the script. */
  sceneCount: number;
  target: {
    contentId: string;
    sceneOrder: number;
    kind: 'storyboard' | 'content_result';
    /**
     * M06-2c1. The predecessor's **stored** shot reference, verbatim: present only when its target
     * named a shot. A retry carries it unchanged, so the new job lands on the same `shot_id` — never
     * on whichever shot now sits at the old position, and never on the primary by default.
     */
    shotId?: string;
  } | null;
  /** The digest of {@link canonicalStudioRetrySnapshot}. The click carries it back. */
  snapshotDigest: string;
  eligible: boolean;
  /** Null when eligible; otherwise why this retry lands in Cần xử lý instead of running. */
  degrade: StudioRetryDegradeReason | null;
  /** Exact shared provider-gate refusal; null when that gate passes. */
  providerRefusal: string | null;
  display: StudioRetryDisplayView | null;
  /** The cloned intent, ready to be approved and enqueued. Null when there is nothing to clone. */
  intent: GenerationIntent | null;
  release: StudioRetryReleaseView;
};

/** The snapshot the click carried was not the current one, so nothing was created. */
export const STUDIO_RETRY_SNAPSHOT_MOVED = 'STUDIO_RETRY_SNAPSHOT_MOVED';
/** The named predecessor does not exist, or does not belong to this project. */
export const STUDIO_RETRY_PREDECESSOR_INVALID = 'STUDIO_RETRY_PREDECESSOR_INVALID';
