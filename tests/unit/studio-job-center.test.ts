import { describe, expect, it } from 'vitest';
import {
  canonicalStudioRetrySnapshot,
  emptyStudioSceneJobCounts,
  evaluateStudioRetry,
  filterJobCenter,
  projectJobCenter,
  projectSceneJobs,
  projectStudioJob,
  studioJobActions,
  studioJobBuckets,
  studioJobBucket,
  studioJobBucketsAreComplete,
  studioJobDuration,
  studioJobFilters,
  studioJobLabels,
  studioRetryDegradeReasons,
  studioRetryShotState,
  STUDIO_UNTARGETED_CONTENT_ID,
  STUDIO_UNTARGETED_SCENE_ORDER,
  type StudioJobStatus,
  type StudioProjectableJob,
  type StudioRetryFacts,
} from '../../packages/contracts/src/index';

/* ------------------------------------------------------------------------------------------------
 * One table of jobs, used by every assertion below.
 *
 * The parity test (M06-1k §1) depends on this being **one** table: the local surfaces and the Job
 * Center must be shown the same jobs, or "they agree" would be a statement about two populations.
 * ---------------------------------------------------------------------------------------------- */

const at = (minutes: number) => new Date(Date.UTC(2026, 8, 18, 2, minutes, 0)).toISOString();

type Job = StudioProjectableJob & { failure?: { code: string } | null };

const job = (jobId: string, createdMinute: number, fields: Partial<Job> = {}): Job => ({
  jobId,
  createdAt: at(createdMinute),
  state: 'succeeded',
  terminal: true,
  candidates: [{ disposition: 'completed', usable: true }],
  requestedOutputCount: 1,
  ...fields,
});

/** Two contents that both have a Cảnh 1, which is why the hierarchy must carry Content (§3.1). */
const a1Scene1 = [
  job('job_a1s1_1', 1),
  job('job_a1s1_2', 4, {
    state: 'failed',
    candidates: [{ disposition: 'rejected_provider', usable: false }],
    failure: { code: 'LIVE_BATCH_ALL_CANDIDATES_FAILED' },
  }),
];
const a1Scene2 = [
  job('job_a1s2_3', 3, { state: 'waiting_for_user', terminal: false, candidates: [] }),
];
const a2Scene1 = [job('job_a2s1_1', 2, { state: 'running', terminal: false, candidates: [] })];
/** A job with a project and no content or scene: a character look, or an older live job. */
const untargeted = [
  job('job_untargeted', 5, {
    state: 'failed',
    candidates: [{ disposition: 'provider_failed', usable: false }],
  }),
];
/** A job that cannot be assigned to a project at all. */
const stranded = [job('job_stranded', 6, { state: 'cancelled', candidates: [] })];

const tree = () =>
  projectJobCenter({
    projects: [
      { projectId: 'project_a', projectName: 'KOC AI' },
      { projectId: 'project_b', projectName: 'Empty' },
    ],
    contents: [
      { contentId: 'content_a1', projectId: 'project_a', contentTitle: 'Debut' },
      { contentId: 'content_a2', projectId: 'project_a', contentTitle: 'Đi dạo' },
    ],
    sceneLabels: [
      { contentId: 'content_a1', sceneOrder: 1, sceneLabel: 'Mở đầu' },
      { contentId: 'content_a1', sceneOrder: 2, sceneLabel: 'Cao trào' },
      { contentId: 'content_a2', sceneOrder: 1, sceneLabel: 'Ra phố' },
    ],
    jobs: [
      ...a1Scene1.map((entry) => place(entry, 'project_a', 'content_a1', 1)),
      ...a1Scene2.map((entry) => place(entry, 'project_a', 'content_a1', 2)),
      ...a2Scene1.map((entry) => place(entry, 'project_a', 'content_a2', 1)),
      ...untargeted.map((entry) => place(entry, 'project_a', null, null)),
      ...stranded.map((entry) => place(entry, null, null, null)),
    ],
  });

const place = (
  entry: Job,
  projectId: string | null,
  contentId: string | null,
  sceneOrder: number | null,
) => ({ job: entry, projectId, contentId, sceneOrder });

describe('the Job Center wraps the shared projection (M06-1k §1, §3)', () => {
  it('groups Project → Content → Scene → Job and keeps two Cảnh 1 distinct', () => {
    const grouped = tree();
    const projectA = grouped.projects.find((project) => project.projectId === 'project_a');
    expect(projectA?.projectName).toBe('KOC AI');
    // A project with no jobs is not a group. The tree is built from the jobs, not from the catalogue.
    expect(grouped.projects.map((project) => project.projectId)).toEqual(['project_a']);
    const a1 = projectA?.contents.find((content) => content.contentId === 'content_a1');
    const a2 = projectA?.contents.find((content) => content.contentId === 'content_a2');
    expect(a1?.contentTitle).toBe('Debut');
    expect(a2?.contentTitle).toBe('Đi dạo');
    // Both contents have a scene 1, and the two are separate nodes with separate jobs.
    expect(
      a1?.scenes.find((scene) => scene.sceneOrder === 1)?.jobs.map((node) => node.job.jobId),
    ).toEqual(['job_a1s1_1', 'job_a1s1_2']);
    expect(
      a2?.scenes.find((scene) => scene.sceneOrder === 1)?.jobs.map((node) => node.job.jobId),
    ).toEqual(['job_a2s1_1']);
    // The scene label comes from the content it belongs to, so two Cảnh 1 read differently.
    expect(a1?.scenes.find((scene) => scene.sceneOrder === 1)?.sceneLabel).toBe('Mở đầu');
    expect(a2?.scenes.find((scene) => scene.sceneOrder === 1)?.sceneLabel).toBe('Ra phố');
  });

  it('loses no job: an untargeted one keeps its project, an unassignable one is Chưa phân loại', () => {
    const grouped = tree();
    const projectA = grouped.projects[0];
    const untargetedContent = projectA?.contents.find(
      (content) => content.contentId === STUDIO_UNTARGETED_CONTENT_ID,
    );
    expect(untargetedContent?.scenes.map((scene) => [scene.sceneOrder, scene.jobs.length])).toEqual(
      [[STUDIO_UNTARGETED_SCENE_ORDER, 1]],
    );
    expect(grouped.unassigned.flatMap((scene) => scene.jobs.map((node) => node.job.jobId))).toEqual(
      ['job_stranded'],
    );
    // Every job in the table appears exactly once, somewhere.
    const seen = [
      ...grouped.projects.flatMap((project) =>
        project.contents.flatMap((content) =>
          content.scenes.flatMap((scene) => scene.jobs.map((node) => node.job.jobId)),
        ),
      ),
      ...grouped.unassigned.flatMap((scene) => scene.jobs.map((node) => node.job.jobId)),
    ];
    expect(seen.sort()).toEqual(
      [...a1Scene1, ...a1Scene2, ...a2Scene1, ...untargeted, ...stranded]
        .map((entry) => entry.jobId)
        .sort(),
    );
  });

  it('counts each level from its own subtree, so a collapsed header cannot disagree', () => {
    const grouped = tree();
    const projectA = grouped.projects[0]!;
    const fromScenes = emptyStudioSceneJobCounts();
    for (const content of projectA.contents)
      for (const scene of content.scenes)
        for (const bucket of studioJobBuckets) fromScenes[bucket] += scene.counts[bucket];
    expect(projectA.counts).toEqual(fromScenes);
    expect(grouped.counts.attention).toBe(1);
    expect(grouped.counts.cancelled).toBe(1);
  });

  /**
   * §1 and §9. The one assertion this whole round exists to make.
   *
   * The same jobs are run through the local projection and through the global one, and every derived
   * value is compared. If the Job Center ever computed a status, a bucket, an ordinal or an action
   * eligibility differently, this fails — which is the definition of the bug §1 forbids.
   */
  it('shows the status, bucket, ordinal and action eligibility the local surfaces show', () => {
    const local = projectSceneJobs([
      { sceneOrder: 1, sceneLabel: 'Mở đầu', generations: a1Scene1 },
      { sceneOrder: 2, sceneLabel: 'Cao trào', generations: a1Scene2 },
    ]);
    const global = tree().projects[0]!.contents.find(
      (content) => content.contentId === 'content_a1',
    )!.scenes;
    expect(global.map((scene) => scene.sceneOrder)).toEqual(local.map((scene) => scene.sceneOrder));
    for (const [index, scene] of local.entries()) {
      const globalScene = global[index]!;
      expect(globalScene.counts).toEqual(scene.counts);
      for (const [jobIndex, node] of scene.jobs.entries()) {
        const globalNode = globalScene.jobs[jobIndex]!;
        expect(globalNode.job.jobId).toBe(node.job.jobId);
        expect(globalNode.status).toBe(node.status);
        expect(globalNode.bucket).toBe(node.bucket);
        expect(globalNode.ordinal).toBe(node.ordinal);
        expect(globalNode.moving).toBe(node.moving);
        const facts = { hasSceneTarget: true };
        expect(studioJobActions(globalNode, facts)).toEqual(studioJobActions(node, facts));
      }
    }
  });

  it('filters inside the hierarchy without flattening it or renumbering', () => {
    const grouped = tree();
    const problems = filterJobCenter(grouped, (node) => node.bucket === 'problem');
    // Only the problem jobs survive, each still under its own project, content and scene.
    expect(
      problems.projects.flatMap((project) =>
        project.contents.flatMap((content) =>
          content.scenes.flatMap((scene) => scene.jobs.map((node) => node.job.jobId)),
        ),
      ),
    ).toEqual(['job_a1s1_2', 'job_untargeted']);
    // `job_a1s1_2` is the second job of its scene and keeps `#2` after filtering removed the first.
    const kept = problems.projects[0]!.contents[0]!.scenes[0]!.jobs[0]!;
    expect(kept.ordinal).toBe(2);
    expect(problems.counts.problem).toBe(2);
    // An empty group disappears rather than rendering as an empty shell.
    expect(filterJobCenter(grouped, () => false).projects).toEqual([]);
  });
});

/**
 * §5 item 6 and §9. A retry is simply the next durable job of its scene.
 *
 * The ordinal is derived from creation order over **all** durable jobs of the scene, so adding one
 * cannot renumber the others — and the predecessor keeps the number it has been showing since it ran.
 */
describe('a retry takes the next scene-local ordinal and renumbers nothing', () => {
  it('leaves every existing ordinal where it was', () => {
    const before = projectSceneJobs([
      { sceneOrder: 1, sceneLabel: 'Mở đầu', generations: a1Scene1 },
    ])[0]!;
    expect(before.jobs.map((node) => [node.job.jobId, node.ordinal])).toEqual([
      ['job_a1s1_1', 1],
      ['job_a1s1_2', 2],
    ]);
    const retry = job('job_a1s1_r', 9, { state: 'succeeded' });
    const after = projectSceneJobs([
      { sceneOrder: 1, sceneLabel: 'Mở đầu', generations: [...a1Scene1, retry] },
    ])[0]!;
    expect(after.jobs.map((node) => [node.job.jobId, node.ordinal])).toEqual([
      ['job_a1s1_1', 1],
      ['job_a1s1_2', 2],
      ['job_a1s1_r', 3],
    ]);
    // The Job Center says the same, because it is the same function.
    const global = projectJobCenter({
      projects: [{ projectId: 'project_a', projectName: 'KOC AI' }],
      contents: [{ contentId: 'content_a1', projectId: 'project_a', contentTitle: 'Debut' }],
      jobs: [...a1Scene1, retry].map((entry) => place(entry, 'project_a', 'content_a1', 1)),
    });
    expect(
      global.projects[0]!.contents[0]!.scenes[0]!.jobs.map((node) => [
        node.job.jobId,
        node.ordinal,
      ]),
    ).toEqual(after.jobs.map((node) => [node.job.jobId, node.ordinal]));
  });
});

describe('every bucket has a filter chip (M06-1k §7 F3)', () => {
  it('covers every status the projection can produce', () => {
    const statuses = Object.keys(studioJobLabels) as StudioJobStatus[];
    expect(studioJobBucketsAreComplete(statuses)).toBe(true);
    // Negative control: the check is not vacuous. A bucket list missing a member fails it.
    const covered = new Set<string>(studioJobBuckets.filter((bucket) => bucket !== 'cancelled'));
    expect(statuses.every((status) => covered.has(studioJobBucket(status)))).toBe(false);
  });

  it('offers one chip per bucket, plus all', () => {
    expect(studioJobFilters).toEqual(['all', ...studioJobBuckets]);
    // The exact defect this replaces: the filter row offered four of five, so cancelled jobs were
    // reachable through no chip at all.
    expect(studioJobFilters).toContain('cancelled');
    expect(studioJobFilters).toHaveLength(studioJobBuckets.length + 1);
  });

  it('gives every bucket a slot in a fresh count record', () => {
    expect(Object.keys(emptyStudioSceneJobCounts()).sort()).toEqual([...studioJobBuckets].sort());
  });
});

describe('a duration is attributable to execution or it is not shown (M06-1k §7 F1)', () => {
  const run = (attemptNumber: number, startedAt: string | null, finishedAt: string | null) => ({
    attemptNumber,
    startedAt,
    finishedAt,
  });

  it('sums the active execution time of every attempt and says how many there were', () => {
    expect(studioJobDuration([run(1, at(0), at(2))])).toEqual({
      milliseconds: 120_000,
      attemptCount: 1,
      neverStarted: false,
    });
    // One job is not one run: neither the first nor the last is the answer, the total is.
    expect(studioJobDuration([run(1, at(0), at(2)), run(2, at(10), at(13))])).toEqual({
      milliseconds: 300_000,
      attemptCount: 2,
      neverStarted: false,
    });
  });

  it('shows nothing for a job whose attempt started and never finished', () => {
    // The six jobs the Product Owner discarded on 18/09 are exactly this shape: a run that reached
    // `waiting_for_user` and was never given a `finished_at`, on a job whose row was written eight
    // days after it was created. Row age is not a duration, so there is none.
    expect(studioJobDuration([run(1, at(0), null)]).milliseconds).toBeNull();
    expect(studioJobDuration([run(1, at(0), at(2)), run(2, at(10), null)]).milliseconds).toBeNull();
  });

  it('says a job never started rather than printing zero', () => {
    expect(studioJobDuration([run(1, null, null)])).toEqual({
      milliseconds: null,
      attemptCount: 1,
      neverStarted: true,
    });
    expect(studioJobDuration([])).toEqual({
      milliseconds: null,
      attemptCount: 0,
      neverStarted: true,
    });
  });

  it('refuses timestamps that cannot be a duration rather than producing a negative one', () => {
    expect(studioJobDuration([run(1, at(5), at(0))]).milliseconds).toBeNull();
    expect(studioJobDuration([run(1, 'not-a-time', at(0))]).milliseconds).toBeNull();
  });
});

describe('one action model for both surfaces (M06-1k §6.0)', () => {
  const nodeFor = (entry: Job) => {
    const projected = projectStudioJob(entry);
    return { status: projected.status, moving: projected.moving, job: entry };
  };
  const actions = (entry: Job, hasSceneTarget = true) =>
    studioJobActions(nodeFor(entry), { hasSceneTarget });

  it('offers retry for a technical failure and leads with it', () => {
    const failed = job('job_failed', 0, {
      state: 'failed',
      candidates: [{ disposition: 'provider_failed', usable: false }],
    });
    expect(actions(failed).actions).toContain('retry');
    expect(actions(failed).primary).toBe('retry');
  });

  it('leads a provider refusal with the edit path, keeping retry available', () => {
    const refused = job('job_refused', 0, {
      state: 'failed',
      candidates: [{ disposition: 'rejected_provider', usable: false }],
    });
    expect(projectStudioJob(refused).status).toBe('refused');
    expect(actions(refused).primary).toBe('edit');
    expect(actions(refused).actions).toContain('retry');
  });

  it('never offers retry for an unestablished outcome', () => {
    // Class F of the lifecycle model. Retrying a job nobody observed the outcome of is the double
    // spend the whole reservation exists to prevent.
    const uncertain = job('job_uncertain', 0, { state: 'manual_review', candidates: [] });
    expect(projectStudioJob(uncertain).status).toBe('unknown');
    expect(actions(uncertain).actions).not.toContain('retry');
  });

  it('never offers retry for a cancelled or completed job', () => {
    expect(
      actions(job('job_cancelled', 0, { state: 'cancelled', candidates: [] })).actions,
    ).not.toContain('retry');
    expect(actions(job('job_done', 0)).actions).not.toContain('retry');
  });

  it('offers cancel and not retry while a job is still moving', () => {
    const running = job('job_running', 0, { state: 'running', terminal: false, candidates: [] });
    expect(actions(running).actions).toEqual(['edit', 'cancel', 'details']);
    expect(actions(running).primary).toBe('cancel');
  });

  it('gives a waiting job its reason-specific navigation, typed non-resumable', () => {
    const waiting = job('job_waiting', 0, {
      state: 'waiting_for_user',
      terminal: false,
      candidates: [],
      failure: { code: 'LIVE_AUTHORIZATION_STALE' },
    });
    const set = actions(waiting);
    expect(set.attention).toEqual({ action: 'review_again', resumable: false });
    expect(set.primary).toBe('attention');
    expect(set.actions).not.toContain('retry');
  });

  it('withholds discard from a waiting job the core says may not be discarded', () => {
    const waiting = job('job_waiting', 0, {
      state: 'waiting_for_user',
      terminal: false,
      candidates: [],
    });
    expect(
      studioJobActions(nodeFor(waiting), { hasSceneTarget: true, canDiscard: false }).actions,
    ).not.toContain('cancel');
    expect(
      studioJobActions(nodeFor(waiting), { hasSceneTarget: true, canDiscard: true }).actions,
    ).toContain('cancel');
  });

  it('omits edit where no scene target exists, and still offers the rest', () => {
    const failed = job('job_failed', 0, {
      state: 'failed',
      candidates: [{ disposition: 'provider_failed', usable: false }],
    });
    expect(actions(failed, false).actions).toEqual(['retry', 'details']);
    expect(actions(failed, false).primary).toBe('retry');
  });
});

describe('a retry degrades rather than running a different request (M06-1k §5)', () => {
  const eligible: StudioRetryFacts = {
    status: 'failed',
    moving: false,
    hasIntent: true,
    snapshotMatches: true,
    contentUnchanged: true,
    withinBudget: true,
    providerRefusal: null,
    presenceSatisfied: true,
    authorizationSettled: true,
  };

  it('runs when every fact holds', () => {
    expect(evaluateStudioRetry(eligible)).toEqual({ eligible: true });
    expect(evaluateStudioRetry({ ...eligible, status: 'refused' })).toEqual({ eligible: true });
  });

  /** Each condition isolated, so no refusal can be produced only by a combination (§1 standards). */
  it.each([
    ['not_retryable', { status: 'unknown' as const }],
    ['not_retryable', { status: 'completed' as const }],
    ['not_retryable', { status: 'cancelled' as const }],
    ['not_retryable', { moving: true }],
    ['intent_missing', { hasIntent: false }],
    ['snapshot_moved', { snapshotMatches: false }],
    ['content_moved', { contentUnchanged: false }],
    ['budget_exceeded', { withinBudget: false }],
    ['provider_gate_refused', { providerRefusal: 'provider_not_ready:unavailable' }],
    ['presence_required', { presenceSatisfied: false }],
    ['authorization_unreleased', { authorizationSettled: false }],
  ])('degrades with %s', (reason, change) => {
    expect(evaluateStudioRetry({ ...eligible, ...change })).toEqual({ eligible: false, reason });
  });

  it('names each reason exactly once and declares the set closed', () => {
    expect(new Set(studioRetryDegradeReasons).size).toBe(studioRetryDegradeReasons.length);
  });

  it('binds the confirmation to what the card displayed', () => {
    const base = {
      jobId: 'job_predecessor',
      intentDigest: 'digest_a',
      scriptId: 'script_1',
      scriptRevision: 3,
      profileId: 'profile_1',
      profileRevision: 2,
      referenceFingerprint: 'fingerprint_a',
      authorizedCreditBudget: 40,
    };
    const snapshot = canonicalStudioRetrySnapshot(base);
    expect(canonicalStudioRetrySnapshot({ ...base })).toBe(snapshot);
    // Every component moves the snapshot. A field that did not would be a field the binding does not
    // actually cover, which is how a person confirms A and the system runs B.
    for (const change of [
      { intentDigest: 'digest_b' },
      { scriptRevision: 4 },
      { profileRevision: 3 },
      { referenceFingerprint: 'fingerprint_b' },
      { authorizedCreditBudget: 41 },
      { jobId: 'job_other' },
      { scriptId: 'script_2' },
      { profileId: 'profile_2' },
    ])
      expect(canonicalStudioRetrySnapshot({ ...base, ...change })).not.toBe(snapshot);
  });

  it('M06-2a: names the shot before the script, and appends a shot line only for an explicit scene', () => {
    expect(evaluateStudioRetry({ ...eligible, shot: 'archived' })).toEqual({
      eligible: false,
      reason: 'shot_archived',
    });
    expect(evaluateStudioRetry({ ...eligible, shot: 'changed', contentUnchanged: false })).toEqual({
      eligible: false,
      reason: 'shot_changed',
    });
    expect(evaluateStudioRetry({ ...eligible, shot: 'unchanged' })).toEqual({ eligible: true });
    const base = {
      jobId: 'job_predecessor',
      intentDigest: 'digest_a',
      scriptId: 'script_1',
      scriptRevision: 3,
      profileId: 'profile_1',
      profileRevision: 2,
      referenceFingerprint: 'fingerprint_a',
      authorizedCreditBudget: 40,
    };
    const shot = { shotId: 'studio_shot_a', contentRevision: 1, archived: false };
    expect(canonicalStudioRetrySnapshot({ ...base, shot })).toBe(
      `${canonicalStudioRetrySnapshot(base)}\nshot=studio_shot_a@1`,
    );
    expect(
      canonicalStudioRetrySnapshot({ ...base, shot: { ...shot, contentRevision: 2 } }),
    ).not.toBe(canonicalStudioRetrySnapshot({ ...base, shot }));
  });

  it.each([
    ['still implicit', null, null, 'unchanged'],
    [
      'stored, unchanged',
      { archived: false, contentRevision: 3, isPrimary: false, revision: 9 },
      3,
      'unchanged',
    ],
    [
      'stored, edited',
      { archived: false, contentRevision: 4, isPrimary: false, revision: 9 },
      3,
      'changed',
    ],
    [
      'archived',
      { archived: true, contentRevision: 3, isPrimary: true, revision: 9 },
      3,
      'archived',
    ],
    [
      'legacy after conversion, unedited',
      { archived: false, contentRevision: 1, isPrimary: true, revision: 5 },
      null,
      'unchanged',
    ],
    [
      'legacy after conversion, edited',
      { archived: false, contentRevision: 2, isPrimary: true, revision: 5 },
      null,
      'changed',
    ],
  ] as const)('M06-2a shot condition: %s', (_label, resolved, stored, expected) => {
    expect(studioRetryShotState({ resolved, storedShotContentRevision: stored })).toBe(expected);
  });
});
