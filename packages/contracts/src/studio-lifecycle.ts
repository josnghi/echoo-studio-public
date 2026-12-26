/** One presentation projection; this does not change the durable state machine. */
export type StudioJobStatus =
  | 'queued'
  | 'preparing'
  | 'generating'
  | 'receiving'
  | 'attention'
  | 'completed'
  | 'partial'
  | 'refused'
  | 'failed'
  | 'unknown'
  | 'cancelled';

export function projectStudioJob(input: {
  state: string;
  terminal?: boolean;
  checkpointPhase?: string | null;
  step?: string | null;
  requestedOutputCount?: number;
  candidates?: readonly { disposition: string; usable: boolean }[];
}): { status: StudioJobStatus; moving: boolean } {
  const candidates = input.candidates ?? [];
  const result = (status: StudioJobStatus, moving = false) => ({ status, moving });
  // The core's terminal flag is the authoritative answer for an in-flight Studio read. Some older
  // projections used presentation state names such as `completed` before the durable job row had
  // settled, so state alone cannot decide that the job stopped moving. Human-waiting states are
  // the exception: they are deliberately not active execution even if an older reader omitted or
  // misreported the terminal flag.
  if (['awaiting_approval', 'waiting_for_user'].includes(input.state)) return result('attention');
  if (input.terminal === false) return result('preparing', true);
  if (
    ['unknown', 'uncertain', 'reconciling', 'manual_review'].includes(input.state) ||
    candidates.some((candidate) => ['unknown', 'uncertain'].includes(candidate.disposition))
  )
    return result('unknown');
  switch (input.state) {
    case 'queued':
      return result('queued', true);
    case 'interrupted':
      return result('preparing', true);
    case 'running':
      if (['downloading', 'recording_result', 'candidates_settled'].includes(input.step ?? ''))
        return result('receiving', true);
      if (
        input.checkpointPhase === 'external_side_effect_started' ||
        input.step === 'waiting_provider'
      )
        return result('generating', true);
      return result('preparing', true);
    case 'completed':
    case 'succeeded': {
      const usable = candidates.filter((candidate) => candidate.usable).length;
      if (input.candidates && usable === 0)
        return result(
          candidates.length > 0 &&
            candidates.every((candidate) => candidate.disposition === 'rejected_provider')
            ? 'refused'
            : 'failed',
        );
      return result(
        input.candidates && usable < (input.requestedOutputCount ?? candidates.length)
          ? 'partial'
          : 'completed',
      );
    }
    case 'failed':
      return result(
        candidates.length > 0 &&
          candidates.every((candidate) => candidate.disposition === 'rejected_provider')
          ? 'refused'
          : 'failed',
      );
    case 'cancelled':
      return result('cancelled');
    default:
      return result('unknown');
  }
}

export const studioJobLabels: Record<StudioJobStatus, { vi: string; en: string }> = {
  queued: { vi: 'Đang chờ', en: 'Queued' },
  preparing: { vi: 'Đang chuẩn bị', en: 'Preparing' },
  generating: { vi: 'Đang tạo', en: 'Generating' },
  receiving: { vi: 'Đang nhận kết quả', en: 'Receiving results' },
  attention: { vi: 'Cần xử lý', en: 'Needs attention' },
  completed: { vi: 'Hoàn tất', en: 'Completed' },
  partial: { vi: 'Hoàn tất một phần', en: 'Partially completed' },
  refused: { vi: 'Nhà cung cấp từ chối', en: 'Provider refused' },
  failed: { vi: 'Không thành công', en: 'Unsuccessful' },
  unknown: { vi: 'Chưa rõ kết quả — kiểm tra trong Flow', en: 'Outcome unknown — check Flow' },
  cancelled: { vi: 'Đã huỷ', en: 'Cancelled' },
};

/**
 * Which filter a job answers to (M06-1j2 §4). One mapping, read by every surface that filters jobs.
 *
 * `problem` is every job that did not end in a confirmed result: refused, technically failed, and
 * unknown. An unknown job is filed there so a person looking for trouble finds it; its own status
 * still reads *Chưa xác định* and is never relabelled as a failure.
 */
export type StudioJobBucket = 'running' | 'attention' | 'completed' | 'problem' | 'cancelled';

export function studioJobBucket(status: StudioJobStatus): StudioJobBucket {
  switch (status) {
    case 'queued':
    case 'preparing':
    case 'generating':
    case 'receiving':
      return 'running';
    case 'attention':
      return 'attention';
    case 'completed':
    case 'partial':
      return 'completed';
    case 'cancelled':
      return 'cancelled';
    default:
      return 'problem';
  }
}

/** The fields the Scene → Job projection reads from a job. Any durable job view can supply them. */
export type StudioProjectableJob = {
  jobId: string;
  createdAt: string;
  state: string;
  terminal?: boolean;
  checkpointPhase?: string | null;
  step?: string | null;
  requestedOutputCount?: number;
  candidates?: readonly { disposition: string; usable: boolean }[];
  /**
   * The shot the job resolves to (M06-2c1), as the store resolved it. Absent on an implicit scene,
   * where the ordinal is the scene's as it always was.
   */
  shotId?: string;
};

export type StudioSceneJobNode<J extends StudioProjectableJob> = {
  job: J;
  /**
   * The job's place among **all** durable jobs of its scene, ordered by creation time and then id
   * (M06-1j2 §1.2). Assigned before any filtering, so filtering or collapsing never renumbers.
   *
   * On an explicit scene (M06-2c1, design §1.7.1) the place is among the jobs that resolve to the
   * **same shot** — `#k` is local to the shot. Jobs created before the scene's conversion carry
   * the primary's id, so they keep the numbers they had (design §1.7.2 corollary).
   */
  ordinal: number;
  status: StudioJobStatus;
  moving: boolean;
  bucket: StudioJobBucket;
  usableCount: number;
};

export type StudioSceneJobCounts = Record<StudioJobBucket, number>;

export type StudioSceneNode<J extends StudioProjectableJob> = {
  sceneOrder: number;
  sceneLabel: string;
  /** Ordinal order, oldest first. A surface may present them newest first; it never reorders them. */
  jobs: StudioSceneJobNode<J>[];
  /** Counted from `jobs`, so a collapsed header can never disagree with what expanding it shows. */
  counts: StudioSceneJobCounts;
  usableCount: number;
};

const compareJobCreation = (a: StudioProjectableJob, b: StudioProjectableJob) =>
  a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.jobId < b.jobId ? -1 : 1;

function summariseScene<J extends StudioProjectableJob>(
  scene: { sceneOrder: number; sceneLabel: string },
  jobs: StudioSceneJobNode<J>[],
): StudioSceneNode<J> {
  const counts: StudioSceneJobCounts = {
    running: 0,
    attention: 0,
    completed: 0,
    problem: 0,
    cancelled: 0,
  };
  for (const node of jobs) counts[node.bucket] += 1;
  return {
    sceneOrder: scene.sceneOrder,
    sceneLabel: scene.sceneLabel,
    jobs,
    counts,
    usableCount: jobs.reduce((total, node) => total + node.usableCount, 0),
  };
}

/**
 * The one Content → Scene → Job projection (M06-1j2 §1).
 *
 * Kết quả and Hoạt động both read it, and the global Job Center wraps Project and Content around the
 * same nodes. Status is {@link projectStudioJob}; nothing here re-derives it.
 */
export function projectSceneJobs<J extends StudioProjectableJob>(
  scenes: readonly { sceneOrder: number; sceneLabel: string; generations: readonly J[] }[],
): StudioSceneNode<J>[] {
  return scenes.map((scene) => {
    // One counter per resolved shot; an implicit scene's jobs carry none and share one counter.
    const counters = new Map<string, number>();
    return summariseScene(
      scene,
      [...scene.generations].sort(compareJobCreation).map((job) => {
        const projected = projectStudioJob(job);
        const ordinal = (counters.get(job.shotId ?? '') ?? 0) + 1;
        counters.set(job.shotId ?? '', ordinal);
        return {
          job,
          ordinal,
          status: projected.status,
          moving: projected.moving,
          bucket: studioJobBucket(projected.status),
          usableCount: (job.candidates ?? []).filter((candidate) => candidate.usable).length,
        };
      }),
    );
  });
}

/**
 * Selects job nodes inside the hierarchy (M06-1j2 §1.6). It never flattens it and never renumbers:
 * ordinals are carried over untouched, and counts are recomputed from what is kept.
 */
export function filterSceneJobs<J extends StudioProjectableJob>(
  scenes: readonly StudioSceneNode<J>[],
  keep: (node: StudioSceneJobNode<J>) => boolean,
  options: { keepEmptyScenes: boolean },
): StudioSceneNode<J>[] {
  return scenes
    .map((scene) => summariseScene(scene, scene.jobs.filter(keep)))
    .filter((scene) => options.keepEmptyScenes || scene.jobs.length > 0);
}

/** What a waiting job's card offers (M06-1j2 §4, lifecycle model §4). */
export type StudioAttentionAction =
  'review_again' | 'repair_reference' | 'new_generation' | 'check_provider' | 'open_scene';

/**
 * The reason-specific resolution for a job waiting for a person.
 *
 * `resumable` is `false` for every cause, by type: the waiting job is immutable (D-151). Each action
 * is a navigation to the surface where a person can act; if they then generate, the normal flow
 * creates a new job with a new approval. Nothing here approves, rebinds or resumes the old job.
 */
export function studioAttentionResolution(code: string | null | undefined): {
  action: StudioAttentionAction;
  resumable: false;
} {
  const actions: Record<string, StudioAttentionAction> = {
    LIVE_AUTHORIZATION_STALE: 'review_again',
    LIVE_REFERENCE_UNRESOLVED: 'repair_reference',
    // The source is fine; the provider step failed. Pointing the person at the reference
    // configuration would send them to fix something that is not broken.
    LIVE_PROVIDER_REFERENCE_ATTACH_FAILED: 'check_provider',
    LIVE_SPEND_CAP_EXCEEDED: 'new_generation',
    LIVE_SURFACE_CHANGED: 'check_provider',
  };
  return { action: actions[code ?? ''] ?? 'open_scene', resumable: false };
}

/* ------------------------------------------------------------------------------------------------
 * One source for the bucket list (M06-1k §7 F3).
 *
 * `StudioJobBucket` had five members while the Hoạt động filter row offered four, so six of the
 * Product Owner's thirty-eight jobs were reachable through no chip at all — and a global surface
 * inheriting that list would have hidden cancelled jobs across every project at once. The list is
 * now a value rather than a second hand-written literal beside the type, every surface derives its
 * chips from it, and `studioJobBucketsAreComplete` fails if a member is ever added without one.
 * ---------------------------------------------------------------------------------------------- */

export const studioJobBuckets = [
  'running',
  'attention',
  'completed',
  'problem',
  'cancelled',
] as const satisfies readonly StudioJobBucket[];

/** `all` plus every bucket, in the order a filter row shows them. Never a shorter hand-written list. */
export const studioJobFilters = ['all', ...studioJobBuckets] as const;
export type StudioJobFilter = (typeof studioJobFilters)[number];

/**
 * Whether the bucket list still covers every status the projection can produce.
 *
 * Exercised by a test rather than trusted: adding a `StudioJobStatus` member routes it through
 * {@link studioJobBucket}, and adding a `StudioJobBucket` member without listing it above leaves a
 * population of jobs with no chip — which is exactly the defect this replaces.
 */
export function studioJobBucketsAreComplete(statuses: readonly StudioJobStatus[]): boolean {
  const covered = new Set<StudioJobBucket>(studioJobBuckets);
  return statuses.every((status) => covered.has(studioJobBucket(status)));
}

/** An empty count for every bucket, built from the one list rather than a second literal. */
export function emptyStudioSceneJobCounts(): StudioSceneJobCounts {
  return Object.fromEntries(
    studioJobBuckets.map((bucket) => [bucket, 0]),
  ) as unknown as StudioSceneJobCounts;
}

/* ------------------------------------------------------------------------------------------------
 * The shared action model (M06-1k §6.0).
 *
 * A job's action eligibility is a property of the job, not of the screen it is viewed on. Hoạt động
 * and the Job Center both call {@link studioJobActions}; neither decides for itself. A surface that
 * cannot host an action renders fewer actions from this same eligibility, never a different one.
 * ---------------------------------------------------------------------------------------------- */

export type StudioJobAction = 'retry' | 'edit' | 'cancel' | 'attention' | 'details';

export type StudioJobActionFacts = {
  /** Whether the job names a content item and a scene, so a deep link has somewhere to go. */
  hasSceneTarget: boolean;
  /**
   * The core's own answer for a waiting job, computed where the durable rows are. `undefined` for
   * every job the question does not apply to; `false` withholds the discard, never invents one.
   */
  canDiscard?: boolean;
};

export type StudioJobActionSet = {
  actions: StudioJobAction[];
  /** The one action the card leads with. Never `retry` on a refusal, and never on a moving job. */
  primary: StudioJobAction;
  /** Present only for a waiting job, and always a navigation that resumes nothing (D-151). */
  attention: { action: StudioAttentionAction; resumable: false } | null;
};

/**
 * Which actions a projected job offers, and which one leads.
 *
 * The rules, each with its reason:
 *
 *  - **Retry only for `failed` and `refused`.** A retry is a new job that spends again, so it is
 *    offered only where the previous generation demonstrably ended without producing anything and
 *    the record says what happened. `unknown` is excluded by construction — the outcome was never
 *    established, and retrying it is the double spend class F of the lifecycle model forbids. A
 *    `cancelled` job was deliberately discarded; the person starts a new generation rather than
 *    re-running what they threw away.
 *  - **Retry never while the job is still moving.** A moving job offers Cancel.
 *  - **Edit is a deep link** and therefore safe wherever a scene target exists, whatever the status.
 *  - **Cancel only while non-terminal**, because a terminal job has nothing left to stop.
 *  - **A refusal leads with `edit`.** A policy refusal answers the identical intent identically, so
 *    the useful next step is changing the intent. Retry of the byte-identical request stays in the
 *    list, labelled as what it is.
 */
export function studioJobActions(
  node: {
    status: StudioJobStatus;
    moving: boolean;
    job: { failure?: { code: string } | null };
  },
  facts: StudioJobActionFacts,
): StudioJobActionSet {
  const waiting = node.status === 'attention';
  const terminal = !node.moving && !waiting;
  const retryable = terminal && (node.status === 'failed' || node.status === 'refused');
  const cancellable = node.moving || waiting;
  const actions: StudioJobAction[] = [];
  if (retryable) actions.push('retry');
  if (waiting) actions.push('attention');
  if (facts.hasSceneTarget) actions.push('edit');
  if (cancellable && (!waiting || facts.canDiscard !== false)) actions.push('cancel');
  actions.push('details');
  const primary: StudioJobAction = waiting
    ? 'attention'
    : node.status === 'refused' && facts.hasSceneTarget
      ? 'edit'
      : retryable
        ? 'retry'
        : cancellable
          ? 'cancel'
          : 'details';
  return {
    actions,
    primary,
    attention: waiting ? studioAttentionResolution(node.job.failure?.code) : null,
  };
}

/* ------------------------------------------------------------------------------------------------
 * How long a job took (M06-1k §7 F1).
 *
 * `updatedAt − createdAt` is the age of the job row, not how long anything ran: a job created on
 * 09/09 and discarded on 18/09 rendered `12230m30s`. A duration is shown only when it can be
 * attributed to execution, and it is never derived from `now()`.
 *
 * One job is not one run. `runs` is keyed `UNIQUE(job_id, attempt_number)` and a replacement attempt
 * can be created before the consequential boundary, up to `MAX_TOTAL_ATTEMPTS`, so neither the first
 * run nor the last one is the job's duration. The definition chosen is **total active execution
 * time**: the sum of each run's own `finishedAt − startedAt`. When a run has started and not
 * finished, the total is not established and the answer is `null` — the surface then shows no
 * duration rather than a number that means something else.
 * ---------------------------------------------------------------------------------------------- */

export type StudioJobRunTiming = { startedAt: string | null; finishedAt: string | null };

export type StudioJobDuration = {
  /** Total active execution time in milliseconds, or `null` when it is not established. */
  milliseconds: number | null;
  /** How many durable attempts this job had. `1` for every job that never needed a replacement. */
  attemptCount: number;
  /** True when no attempt ever started, so there is nothing to time rather than nothing to show. */
  neverStarted: boolean;
};

export function studioJobDuration(runs: readonly StudioJobRunTiming[]): StudioJobDuration {
  const attemptCount = runs.length;
  const started = runs.filter(
    (run): run is { startedAt: string; finishedAt: string | null } => run.startedAt !== null,
  );
  if (started.length === 0) return { milliseconds: null, attemptCount, neverStarted: true };
  let total = 0;
  for (const run of started) {
    if (run.finishedAt === null) return { milliseconds: null, attemptCount, neverStarted: false };
    const from = Date.parse(run.startedAt);
    const to = Date.parse(run.finishedAt);
    if (Number.isNaN(from) || Number.isNaN(to) || to < from)
      return { milliseconds: null, attemptCount, neverStarted: false };
    total += to - from;
  }
  return { milliseconds: total, attemptCount, neverStarted: false };
}

/* ------------------------------------------------------------------------------------------------
 * The global Job Center hierarchy (M06-1k §1, §3.1).
 *
 * The local surfaces answer *for each scene, what happened?* This answers *across everything I have,
 * what needs me?* — and it is the same projection with Project and Content wrapped around it. Status,
 * bucket, ordinal, counts and action eligibility all come from the functions above; nothing here
 * re-derives any of them. If this ever disagreed with Hoạt động, that would be a bug, not a variant.
 * ---------------------------------------------------------------------------------------------- */

export type StudioJobCenterScene<J extends StudioProjectableJob> = StudioSceneNode<J>;

export type StudioJobCenterContent<J extends StudioProjectableJob> = {
  contentId: string;
  contentTitle: string;
  scenes: StudioJobCenterScene<J>[];
  counts: StudioSceneJobCounts;
};

export type StudioJobCenterProject<J extends StudioProjectableJob> = {
  projectId: string;
  projectName: string;
  contents: StudioJobCenterContent<J>[];
  counts: StudioSceneJobCounts;
};

export type StudioJobCenterTree<J extends StudioProjectableJob> = {
  projects: StudioJobCenterProject<J>[];
  /**
   * Jobs that cannot be assigned to a project at all (§3.1). Rendered as its own top-level group.
   *
   * A job that falls out of every grouping rule is the one most likely to be the problem, so it is
   * the easiest to find rather than the hardest. Its scenes carry `sceneOrder: 0`.
   */
  unassigned: StudioJobCenterScene<J>[];
  counts: StudioSceneJobCounts;
};

/**
 * The scene a job is filed under when its grouping metadata is incomplete.
 *
 * `0` is not a scene order any script can produce — scene orders start at 1 and the draft table
 * constrains `scene_order >= 1` — so it cannot collide with a real scene, and an untargeted job is
 * visibly untargeted rather than silently filed under Cảnh 1.
 */
export const STUDIO_UNTARGETED_SCENE_ORDER = 0;

/** The content a job is filed under when it has a project but names no content item. */
export const STUDIO_UNTARGETED_CONTENT_ID = '';

function sumCounts(groups: readonly { counts: StudioSceneJobCounts }[]): StudioSceneJobCounts {
  const total = emptyStudioSceneJobCounts();
  for (const group of groups)
    for (const bucket of studioJobBuckets) total[bucket] += group.counts[bucket];
  return total;
}

/**
 * Groups durable jobs `Project → Content → Scene → Job`, losing none.
 *
 * Every job in `jobs` appears exactly once. A job with a project but no content or scene lands in
 * that project's untargeted content; a job with no project at all lands in {@link
 * StudioJobCenterTree.unassigned}. The scene level is built by {@link projectSceneJobs}, so the
 * ordinal a job carries here is the ordinal it carries in Kết quả and Hoạt động — derived from all
 * durable jobs of its scene, before any filtering.
 */
export function projectJobCenter<J extends StudioProjectableJob>(input: {
  projects: readonly { projectId: string; projectName: string }[];
  contents: readonly { contentId: string; projectId: string; contentTitle: string }[];
  sceneLabels?: readonly { contentId: string; sceneOrder: number; sceneLabel: string }[];
  jobs: readonly {
    job: J;
    projectId: string | null;
    contentId: string | null;
    sceneOrder: number | null;
  }[];
}): StudioJobCenterTree<J> {
  const sceneLabel = new Map(
    (input.sceneLabels ?? []).map((scene) => [
      `${scene.contentId}:${String(scene.sceneOrder)}`,
      scene.sceneLabel,
    ]),
  );
  const contentProject = new Map(
    input.contents.map((content) => [content.contentId, content.projectId]),
  );
  const contentTitle = new Map(
    input.contents.map((content) => [content.contentId, content.contentTitle]),
  );
  // `project → content → scene → jobs`, keyed by strings so an absent level is a key rather than a
  // branch. Insertion order is the order the caller supplied, which is already a stable ordering.
  const grouped = new Map<string, Map<string, Map<number, J[]>>>();
  const unassigned = new Map<number, J[]>();
  const push = (bucket: Map<number, J[]>, sceneOrder: number, job: J) => {
    const jobs = bucket.get(sceneOrder) ?? [];
    jobs.push(job);
    bucket.set(sceneOrder, jobs);
  };
  for (const entry of input.jobs) {
    // A job's project is its own, or the one its content belongs to; a content whose project is
    // unknown does not make the job unassigned when the job itself names a project.
    const projectId =
      entry.projectId ?? (entry.contentId ? (contentProject.get(entry.contentId) ?? null) : null);
    if (projectId === null) {
      push(unassigned, STUDIO_UNTARGETED_SCENE_ORDER, entry.job);
      continue;
    }
    const contents = grouped.get(projectId) ?? new Map<string, Map<number, J[]>>();
    grouped.set(projectId, contents);
    const contentId = entry.contentId ?? STUDIO_UNTARGETED_CONTENT_ID;
    const scenes = contents.get(contentId) ?? new Map<number, J[]>();
    contents.set(contentId, scenes);
    push(scenes, entry.sceneOrder ?? STUDIO_UNTARGETED_SCENE_ORDER, entry.job);
  }
  const buildScenes = (contentId: string, scenes: Map<number, J[]>): StudioJobCenterScene<J>[] =>
    projectSceneJobs(
      [...scenes.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([sceneOrder, generations]) => ({
          sceneOrder,
          sceneLabel: sceneLabel.get(`${contentId}:${String(sceneOrder)}`) ?? '',
          generations,
        })),
    );
  const projectName = new Map(
    input.projects.map((project) => [project.projectId, project.projectName]),
  );
  const projects = [...grouped.entries()].map(([projectId, contents]) => {
    const built = [...contents.entries()].map(([contentId, scenes]) => {
      const sceneNodes = buildScenes(contentId, scenes);
      return {
        contentId,
        contentTitle: contentTitle.get(contentId) ?? '',
        scenes: sceneNodes,
        counts: sumCounts(sceneNodes),
      };
    });
    return {
      projectId,
      projectName: projectName.get(projectId) ?? '',
      contents: built,
      counts: sumCounts(built),
    };
  });
  const unassignedScenes = buildScenes(STUDIO_UNTARGETED_CONTENT_ID, unassigned);
  return {
    projects,
    unassigned: unassignedScenes,
    counts: sumCounts([...projects, ...unassignedScenes]),
  };
}

/**
 * Selects job nodes inside the Job Center hierarchy, exactly as {@link filterSceneJobs} does inside
 * one content: ordinals are carried over untouched and counts are recomputed from what is kept.
 * Empty groups are dropped, so filtering narrows the tree without ever flattening or renumbering it.
 */
export function filterJobCenter<J extends StudioProjectableJob>(
  tree: StudioJobCenterTree<J>,
  keep: (node: StudioSceneJobNode<J>) => boolean,
): StudioJobCenterTree<J> {
  const projects = tree.projects
    .map((project) => {
      const contents = project.contents
        .map((content) => {
          const scenes = filterSceneJobs(content.scenes, keep, { keepEmptyScenes: false });
          return { ...content, scenes, counts: sumCounts(scenes) };
        })
        .filter((content) => content.scenes.length > 0);
      return { ...project, contents, counts: sumCounts(contents) };
    })
    .filter((project) => project.contents.length > 0);
  const unassigned = filterSceneJobs(tree.unassigned, keep, { keepEmptyScenes: false });
  return { projects, unassigned, counts: sumCounts([...projects, ...unassigned]) };
}
