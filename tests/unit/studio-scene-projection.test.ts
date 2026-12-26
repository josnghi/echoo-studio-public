import { describe, expect, it } from 'vitest';
import {
  filterSceneJobs,
  projectSceneJobs,
  studioAttentionResolution,
  studioJobBucket,
  type StudioJobStatus,
  type StudioProjectableJob,
} from '../../packages/contracts/src/studio-lifecycle';

/**
 * M06-1j2 §1. The one Content → Scene → Job projection both local surfaces read, and the one the
 * Job Center will wrap. These are its rules, without a component in sight.
 */
const job = (
  jobId: string,
  createdAt: string,
  state: string,
  extra: Partial<StudioProjectableJob> = {},
): StudioProjectableJob => ({ jobId, createdAt, state, terminal: state !== 'running', ...extra });

const minute = (value: number) => new Date(Date.UTC(2026, 8, 17, 15, value)).toISOString();

describe('the scene-local ordinal', () => {
  it('numbers every durable job of a scene by creation time, then id, whatever the input order', () => {
    const [scene] = projectSceneJobs([
      {
        sceneOrder: 1,
        sceneLabel: 'Một',
        generations: [
          job('job_c', minute(45), 'succeeded'),
          job('job_failed', minute(45), 'failed'),
          job('job_waiting', minute(10), 'waiting_for_user'),
          job('job_refused', minute(20), 'failed', {
            candidates: [{ disposition: 'rejected_provider', usable: false }],
          }),
          job('job_cancelled', minute(30), 'cancelled'),
        ],
      },
    ]);
    // Failed, refused, cancelled and waiting jobs all take their place; equal times fall to the id.
    expect(scene!.jobs.map((node) => [node.ordinal, node.job.jobId, node.status])).toEqual([
      [1, 'job_waiting', 'attention'],
      [2, 'job_refused', 'refused'],
      [3, 'job_cancelled', 'cancelled'],
      [4, 'job_c', 'completed'],
      [5, 'job_failed', 'failed'],
    ]);
  });

  /**
   * M06-2c1 (design §1.7.1–§1.7.2). On an explicit scene `#k` counts the jobs resolved to the same
   * shot. Jobs created before the conversion resolve to the primary, so they keep their numbers and
   * the primary continues after them. The jobs of an implicit scene carry no shot and are numbered as
   * the scene always numbered them.
   */
  it('#k is local to the shot; pre-conversion jobs keep their numbers', () => {
    const [explicit, implicit] = projectSceneJobs([
      {
        sceneOrder: 1,
        sceneLabel: 'Một',
        generations: [
          job('job_legacy_1', minute(1), 'succeeded', { shotId: 'shot_primary' }),
          job('job_legacy_2', minute(2), 'succeeded', { shotId: 'shot_primary' }),
          job('job_second_1', minute(3), 'succeeded', { shotId: 'shot_second' }),
          job('job_primary_3', minute(4), 'succeeded', { shotId: 'shot_primary' }),
          job('job_second_2', minute(5), 'failed', { shotId: 'shot_second' }),
        ],
      },
      {
        sceneOrder: 2,
        sceneLabel: 'Hai',
        generations: [job('job_b', minute(0), 'succeeded'), job('job_c', minute(9), 'failed')],
      },
    ]);
    expect(explicit!.jobs.map((node) => [node.job.jobId, node.ordinal])).toEqual([
      ['job_legacy_1', 1],
      ['job_legacy_2', 2],
      ['job_second_1', 1],
      ['job_primary_3', 3],
      ['job_second_2', 2],
    ]);
    expect(implicit!.jobs.map((node) => [node.job.jobId, node.ordinal])).toEqual([
      ['job_b', 1],
      ['job_c', 2],
    ]);
  });

  it('keeps each scene’s numbering its own', () => {
    const tree = projectSceneJobs([
      { sceneOrder: 1, sceneLabel: 'Một', generations: [job('job_a', minute(1), 'succeeded')] },
      { sceneOrder: 2, sceneLabel: 'Hai', generations: [job('job_b', minute(0), 'succeeded')] },
    ]);
    expect(tree.map((scene) => scene.jobs.map((node) => node.ordinal))).toEqual([[1], [1]]);
  });

  it('never renumbers when a filter removes jobs, and recounts from what it keeps', () => {
    const tree = projectSceneJobs([
      {
        sceneOrder: 1,
        sceneLabel: 'Một',
        generations: [
          job('job_1', minute(1), 'succeeded', {
            candidates: [
              { disposition: 'completed', usable: true },
              { disposition: 'completed', usable: true },
            ],
          }),
          job('job_2', minute(2), 'failed'),
          job('job_3', minute(3), 'running', { terminal: false }),
        ],
      },
      { sceneOrder: 2, sceneLabel: 'Hai', generations: [job('job_4', minute(4), 'failed')] },
      { sceneOrder: 3, sceneLabel: 'Ba', generations: [] },
    ]);
    expect(tree[0]!.counts).toEqual({
      running: 1,
      attention: 0,
      completed: 1,
      problem: 1,
      cancelled: 0,
    });
    expect(tree[0]!.usableCount).toBe(2);

    const problems = filterSceneJobs(tree, (node) => node.bucket === 'problem', {
      keepEmptyScenes: false,
    });
    // Still grouped by scene, in scene order, with the ordinals the full list gave them.
    expect(
      problems.map((scene) => [scene.sceneOrder, scene.jobs.map((node) => node.ordinal)]),
    ).toEqual([
      [1, [2]],
      [2, [1]],
    ]);
    expect(problems[0]!.counts.problem).toBe(1);
    expect(problems[0]!.counts.completed).toBe(0);
    expect(problems[0]!.usableCount).toBe(0);

    // Positive control: keeping everything keeps the empty scene too, when asked to.
    expect(
      filterSceneJobs(tree, () => true, { keepEmptyScenes: true }).map(
        (scene) => scene.jobs.length,
      ),
    ).toEqual([3, 1, 0]);
    expect(
      filterSceneJobs(tree, () => true, { keepEmptyScenes: false }).map(
        (scene) => scene.sceneOrder,
      ),
    ).toEqual([1, 2]);
  });
});

describe('filter buckets', () => {
  it.each<[StudioJobStatus, string]>([
    ['queued', 'running'],
    ['preparing', 'running'],
    ['generating', 'running'],
    ['receiving', 'running'],
    ['attention', 'attention'],
    ['completed', 'completed'],
    ['partial', 'completed'],
    ['refused', 'problem'],
    ['failed', 'problem'],
    ['unknown', 'problem'],
    ['cancelled', 'cancelled'],
  ])('%s is filed under %s', (status, bucket) => {
    expect(studioJobBucket(status)).toBe(bucket);
  });

  it('never counts a job waiting for a person as running', () => {
    const [scene] = projectSceneJobs([
      {
        sceneOrder: 1,
        sceneLabel: 'Một',
        generations: [job('job_wait', minute(0), 'waiting_for_user', { terminal: false })],
      },
    ]);
    expect(scene!.jobs[0]).toMatchObject({
      status: 'attention',
      moving: false,
      bucket: 'attention',
    });
    expect(scene!.counts.running).toBe(0);
  });
});

describe('waiting-job resolution', () => {
  it.each([
    ['LIVE_AUTHORIZATION_STALE', 'review_again'],
    ['LIVE_REFERENCE_UNRESOLVED', 'repair_reference'],
    // The source is valid and the provider step failed: never the reference configuration.
    ['LIVE_PROVIDER_REFERENCE_ATTACH_FAILED', 'check_provider'],
    ['LIVE_SPEND_CAP_EXCEEDED', 'new_generation'],
    ['LIVE_SURFACE_CHANGED', 'check_provider'],
    ['SOMETHING_ELSE', 'open_scene'],
    [null, 'open_scene'],
  ])('%s → %s, and never resumes the job', (code, action) => {
    expect(studioAttentionResolution(code)).toEqual({ action, resumable: false });
  });
});
