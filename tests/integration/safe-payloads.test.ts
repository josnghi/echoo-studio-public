import { afterEach, describe, expect, it } from 'vitest';
import type { SafeError } from '../../packages/domain/src/index';
import { correlationId } from '../../packages/observability/src/index';
import { kocFixture } from '../../packages/testkit/src/index';
import { temporaryRuntime } from '../helpers/runtime';

describe('durable payload safety', () => {
  const cleanups: Array<() => Promise<void>> = [];
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0)) await cleanup();
  });

  it('strips unsafe fields without rolling back a valid transition', async () => {
    const holder = temporaryRuntime();
    cleanups.push(holder.cleanup);
    const project = await holder.runtime.application.projectsCreate('Safe payload transaction');
    const job = await holder.runtime.application.fakeJobsEnqueue(kocFixture(project.id));
    const claim = holder.runtime.store.claimNext('payload-worker', 1000, correlationId());
    expect(claim).not.toBeNull();
    const unsafeError = {
      code: 'SAFE_TEST_FAILURE',
      category: 'worker',
      message: 'x'.repeat(2_000),
      retryable: false,
      stack: 'C:\\private\\secret.ts',
      cause: { token: 'private-token' },
    } as unknown as SafeError;
    holder.runtime.store.transitionWithLease(claim!, 'failed', correlationId(), unsafeError);
    const persisted = await holder.runtime.application.jobsGetStatus(job.id);
    expect(persisted).toMatchObject({ state: 'failed', error: { code: 'SAFE_TEST_FAILURE' } });
    expect(persisted?.error?.message.length).toBeLessThanOrEqual(512);
    const payload = holder.runtime.store.eventPayloads(job.id).at(-1);
    expect(payload).toMatchObject({ error: { code: 'SAFE_TEST_FAILURE' } });
    expect(JSON.stringify({ persisted, payload })).not.toMatch(/stack|cause|private-token|C:\\/iu);
  });

  it('strips unsafe audit fields while committing the audit row', () => {
    const holder = temporaryRuntime();
    cleanups.push(holder.cleanup);
    holder.runtime.store.recordAudit('corr_safe_audit', 'future_unknown_audit', null, {
      credential: 'private',
      path: 'C:\\private',
      nested: { cookie: 'private' },
    });
    expect(holder.runtime.store.auditCount('future_unknown_audit')).toBe(1);
    expect(holder.runtime.store.auditPayloads('future_unknown_audit')).toEqual([
      { strippedFieldCount: expect.any(Number) },
    ]);
  });
});
