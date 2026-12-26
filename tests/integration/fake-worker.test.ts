import { afterEach, describe, expect, it } from 'vitest';
import type { FakeScenario } from '../../packages/contracts/src/index';
import { kocFixture } from '../../packages/testkit/src/index';
import { FakeClock, temporaryRuntime } from '../helpers/runtime';

describe('deterministic fake worker scenarios', () => {
  const cleanups: Array<() => Promise<void>> = [];
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0)) await cleanup();
  });

  const enqueue = (
    scenario: FakeScenario,
    options: Parameters<typeof temporaryRuntime>[0] = {},
  ) => {
    const holder = temporaryRuntime(options);
    cleanups.push(holder.cleanup);
    return Promise.all([
      Promise.resolve(holder),
      holder.runtime.application.projectsCreate(`Scenario ${scenario}`),
    ]).then(async ([runtimeHolder, project]) => ({
      holder: runtimeHolder,
      project,
      job: await runtimeHolder.runtime.application.fakeJobsEnqueue(
        kocFixture(project.id, scenario),
      ),
    }));
  };

  it('succeeds with deterministic progress, lineage, hashing, and one safe asset reference', async () => {
    const { holder, job } = await enqueue('success');
    await holder.runtime.worker.processOne();
    const completed = await holder.runtime.application.jobsGetStatus(job.id);
    expect(completed).toMatchObject({ state: 'succeeded', progress: 100 });
    expect(completed?.assetIds).toHaveLength(1);
    const asset = await holder.runtime.application.assetsGet(completed!.assetIds[0]!);
    expect(asset).toMatchObject({
      origin: 'synthetic_fake',
      jobId: job.id,
      mimeType: 'application/json',
    });
    expect(asset?.resourceUri).toBe(`echoo://assets/${asset?.id}`);
    expect(JSON.stringify(asset)).not.toMatch(/internalRelativePath|[A-Z]:\\|\/tmp\//u);
    expect(holder.runtime.store.checkpointPhases(job.id)).toEqual(
      expect.arrayContaining(['prepared', 'before_external', 'progress', 'before_asset_write']),
    );
  });

  it('cancels cooperatively at a fake action boundary', async () => {
    let releaseProgress!: () => void;
    const progressReleased = new Promise<void>((resolve) => {
      releaseProgress = resolve;
    });
    let signalProgress!: () => void;
    const progressReached = new Promise<void>((resolve) => {
      signalProgress = resolve;
    });
    const { holder, job } = await enqueue('success', {
      afterProgressForTesting: async (progress) => {
        if (progress !== 10) return;
        signalProgress();
        await progressReleased;
      },
    });
    const work = holder.runtime.worker.processOne();
    await progressReached;
    await holder.runtime.application.fakeJobsCancel(job.id);
    releaseProgress();
    await work;
    expect(await holder.runtime.application.jobsGetStatus(job.id)).toMatchObject({
      state: 'cancelled',
      cancelRequested: true,
      error: { code: 'CANCELLED', category: 'cancelled', retryable: false },
    });
  });

  it.each([
    ['timeout', 'FAKE_TIMEOUT'],
    ['non_retryable_failure', 'FAKE_NON_RETRYABLE'],
  ] as const)('handles %s without unsafe retry', async (scenario, errorCode) => {
    const { holder, job } = await enqueue(scenario);
    await holder.runtime.worker.processOne();
    expect(await holder.runtime.application.jobsGetStatus(job.id)).toMatchObject({
      state: 'failed',
      error: { code: errorCode, retryable: false },
    });
  });

  it('retries only a safe pre-side-effect failure and records retry lineage', async () => {
    const { holder, job } = await enqueue('retryable_failure');
    await holder.runtime.worker.processOne();
    expect(await holder.runtime.application.jobsGetStatus(job.id)).toMatchObject({
      state: 'queued',
      runIds: expect.any(Array),
    });
    await holder.runtime.worker.processOne();
    const completed = await holder.runtime.application.jobsGetStatus(job.id);
    expect(completed).toMatchObject({ state: 'succeeded' });
    expect(completed?.runIds).toHaveLength(2);
    const retryRun = await holder.runtime.application.runsGetStatus(completed!.runIds[1]!);
    expect(retryRun).toMatchObject({ attemptNumber: 2, retryOfRunId: completed!.runIds[0] });
  });

  it('deduplicates repeated callbacks and never duplicates completed fake submission', async () => {
    const { holder, job } = await enqueue('duplicate_callback');
    await holder.runtime.worker.processOne();
    await holder.runtime.worker.processOne();
    expect((await holder.runtime.application.jobsGetStatus(job.id))?.assetIds).toHaveLength(1);
    expect(holder.runtime.store.checkpointPhases(job.id)).toContain('duplicate_callback_ignored');
    expect(holder.runtime.store.tableCounts().assets).toBe(1);
  });

  it('treats separate enqueue calls as separate jobs rather than cross-enqueue deduplication', async () => {
    const holder = temporaryRuntime();
    cleanups.push(holder.cleanup);
    const project = await holder.runtime.application.projectsCreate('Separate enqueue fixture');
    const workflow = kocFixture(project.id);
    const first = await holder.runtime.application.fakeJobsEnqueue(workflow);
    const second = await holder.runtime.application.fakeJobsEnqueue(structuredClone(workflow));
    expect(second.id).not.toBe(first.id);
    await holder.runtime.worker.processOne();
    await holder.runtime.worker.processOne();
    expect(await holder.runtime.application.jobsGetStatus(first.id)).toMatchObject({
      state: 'succeeded',
      assetIds: [expect.any(String)],
    });
    expect(await holder.runtime.application.jobsGetStatus(second.id)).toMatchObject({
      state: 'succeeded',
      assetIds: [expect.any(String)],
    });
    expect(holder.runtime.store.tableCounts().assets).toBe(2);
  });

  it('recovers a safe crash checkpoint with a new run and newer lease epoch', async () => {
    const clock = new FakeClock();
    const { holder, job } = await enqueue('crash_interruption', {
      clock,
      leaseMilliseconds: 50,
    });
    await holder.runtime.worker.processOne();
    expect((await holder.runtime.application.jobsGetStatus(job.id))?.state).toBe('running');
    expect(holder.runtime.store.lease(job.id)?.epoch).toBe(1);
    clock.advance(51);
    expect(holder.runtime.store.recoverExpired('corr_recovery')).toBe(1);
    expect((await holder.runtime.application.jobsGetStatus(job.id))?.state).toBe('queued');
    const second = holder.runtime.store.claimNext('replacement-worker', 50, 'corr_recovery');
    expect(second).toMatchObject({ epoch: 2, attemptNumber: 2 });
    expect(second?.runId).not.toBe(job.runIds[0]);
    expect(await holder.runtime.application.runsGetStatus(second!.runId)).toMatchObject({
      retryOfRunId: job.runIds[0],
      attemptNumber: 2,
    });
  });

  it('reconciles an uncertain side effect to manual_review without retrying', async () => {
    const { holder, job } = await enqueue('uncertain_side_effect');
    await holder.runtime.worker.processOne();
    expect(await holder.runtime.application.jobsGetStatus(job.id)).toMatchObject({
      state: 'manual_review',
      assetIds: [],
    });
    expect(holder.runtime.store.events(job.id).map((event) => event.state)).toEqual(
      expect.arrayContaining(['uncertain', 'reconciling', 'manual_review']),
    );
    expect(await holder.runtime.worker.processOne()).toBe(false);
  });
});
