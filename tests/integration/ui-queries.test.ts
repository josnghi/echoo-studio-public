import { afterEach, describe, expect, it } from 'vitest';
import { kocFixture } from '../../packages/testkit/src/index';
import { FakeClock, temporaryRuntime } from '../helpers/runtime';

describe('bounded UI queries through ControlPlaneServices', () => {
  const cleanups: Array<() => Promise<void>> = [];
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0)) await cleanup();
  });

  it('lists recent jobs deterministically with a project filter and bounded limit', async () => {
    const holder = temporaryRuntime({ clock: new FakeClock() });
    cleanups.push(holder.cleanup);
    const firstProject = await holder.runtime.application.projectsCreate('First project');
    const secondProject = await holder.runtime.application.projectsCreate('Second project');
    const workflows = [
      kocFixture(firstProject.id),
      kocFixture(firstProject.id),
      kocFixture(secondProject.id),
    ];
    workflows.forEach((workflow, index) => (workflow.workflowId = `workflow_ui_${index + 1}`));
    const jobs = [
      await holder.runtime.application.fakeJobsEnqueue(workflows[0]),
      await holder.runtime.application.fakeJobsEnqueue(workflows[1]),
      await holder.runtime.application.fakeJobsEnqueue(workflows[2]),
    ];
    const recent = await holder.runtime.application.jobsList({ limit: 2 });
    expect(recent).toHaveLength(2);
    expect(recent.map((job) => job.id)).toEqual(
      jobs
        .map((job) => job.id)
        .sort()
        .reverse()
        .slice(0, 2),
    );
    const filtered = await holder.runtime.application.jobsList({
      projectId: firstProject.id,
      limit: 50,
    });
    expect(filtered).toHaveLength(2);
    expect(filtered.every((job) => job.projectId === firstProject.id)).toBe(true);
    await expect(holder.runtime.application.jobsList({ limit: 101 })).rejects.toThrow();
  });

  it('returns the most recent events chronologically and runs in attempt order', async () => {
    const holder = temporaryRuntime();
    cleanups.push(holder.cleanup);
    const project = await holder.runtime.application.projectsCreate('Timeline project');
    const job = await holder.runtime.application.fakeJobsEnqueue(
      kocFixture(project.id, 'retryable_failure'),
    );
    await holder.runtime.worker.processOne();
    await holder.runtime.worker.processOne();
    const events = await holder.runtime.application.jobEvents(job.id, { limit: 3 });
    expect(events).toHaveLength(3);
    expect(events.map((event) => event.sequence)).toEqual(
      [...events.map((event) => event.sequence)].sort((left, right) => left - right),
    );
    expect(events.at(-1)?.eventType).toBe('job_succeeded');
    expect(JSON.stringify(events)).not.toMatch(/safe_payload_json|internal_relative_path/iu);
    const runs = await holder.runtime.application.runsList(job.id, { limit: 50 });
    expect(runs.map((run) => run.attemptNumber)).toEqual([1, 2]);
    expect(runs[1]?.retryOfRunId).toBe(runs[0]?.id);
  });
});
