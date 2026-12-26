import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { correlationId } from '../../packages/observability/src/index';
import { PersistenceError, SqliteStore } from '../../packages/persistence/src/index';
import {
  PersistenceConflictError,
  SYSTEM_SETTINGS_REVISION_CONFLICT,
} from '../../packages/contracts/src/index';
import { kocFixture } from '../../packages/testkit/src/index';
import { FakeClock, temporaryRuntime } from '../helpers/runtime';

// Current-head checks follow the shipped SQL files; historical prefix checks stay fixed.
const currentMigrationVersions = readdirSync(
  path.resolve(__dirname, '../../packages/persistence/migrations'),
)
  .filter((name) => /^\d{3}_.+\.sql$/u.test(name))
  .map((name) => Number(name.slice(0, 3)))
  .sort((a, b) => a - b);

describe('SQLite migrations, events, and worker leases', () => {
  const cleanups: Array<() => void | Promise<void>> = [];
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0)) await cleanup();
  });

  it('applies the initial migration and persists all enqueue identities', async () => {
    const holder = temporaryRuntime();
    cleanups.push(holder.cleanup);
    const project = await holder.runtime.application.projectsCreate('Persistence fixture');
    const job = await holder.runtime.application.fakeJobsEnqueue(kocFixture(project.id));
    expect(holder.runtime.store.migrationVersions()).toEqual(currentMigrationVersions);
    expect(holder.runtime.store.tableCounts()).toMatchObject({
      workflow_definitions: 1,
      jobs: 1,
      runs: 1,
      node_runs: 1,
      action_attempts: 1,
      job_events: 1,
      checkpoints: 1,
    });
    expect(job.state).toBe('queued');
    expect(job.estimate).toMatchObject({ kind: 'free', amount: 0, confidence: 'exact' });
  });

  it('atomically claims once, heartbeats, increments lease epoch, and rejects stale epochs', async () => {
    const clock = new FakeClock();
    const holder = temporaryRuntime({ clock, leaseMilliseconds: 100 });
    cleanups.push(holder.cleanup);
    const project = await holder.runtime.application.projectsCreate('Lease fixture');
    const job = await holder.runtime.application.fakeJobsEnqueue(kocFixture(project.id));
    const databasePath = path.join(holder.root, 'state', 'echoo-studio.sqlite');
    const competing = new SqliteStore(databasePath, clock);
    cleanups.unshift(() => competing.close());

    const first = holder.runtime.store.claimNext('owner-a', 100, correlationId());
    expect(first).not.toBeNull();
    expect(competing.claimNext('owner-b', 100, correlationId())).toBeNull();
    if (!first) return;
    holder.runtime.store.updateProgress(first, 60, correlationId());
    holder.runtime.store.updateProgress(first, 45, correlationId());
    expect(holder.runtime.store.getJob(job.id)?.progress).toBe(60);
    expect(
      holder.runtime.store
        .events(job.id)
        .filter((event) => event.eventType === 'job_progress')
        .map((event) => event.progress),
    ).toEqual([60, 60]);
    clock.advance(50);
    holder.runtime.store.heartbeat(job.id, first.owner, first.epoch, 100);
    expect(holder.runtime.store.lease(job.id)).toMatchObject({ owner: 'owner-a', epoch: 1 });
    clock.advance(101);
    try {
      holder.runtime.store.heartbeat(job.id, first.owner, first.epoch, 100);
      throw new Error('Expected stale heartbeat rejection');
    } catch (error) {
      expect(error).toBeInstanceOf(PersistenceError);
      expect((error as PersistenceError).code).toBe('STALE_LEASE');
    }
    expect(competing.recoverExpired(correlationId())).toBe(1);
    const second = competing.claimNext('owner-b', 100, correlationId());
    expect(second).toMatchObject({ owner: 'owner-b', epoch: 2 });
    try {
      holder.runtime.store.updateProgress(first, 50, correlationId());
      throw new Error('Expected stale progress rejection');
    } catch (error) {
      expect(error).toBeInstanceOf(PersistenceError);
      expect((error as PersistenceError).code).toBe('STALE_LEASE');
    }
  });

  it('maintains a gap-free monotonic per-job event sequence', async () => {
    const holder = temporaryRuntime();
    cleanups.push(holder.cleanup);
    const project = await holder.runtime.application.projectsCreate('Events fixture');
    const job = await holder.runtime.application.fakeJobsEnqueue(kocFixture(project.id));
    await holder.runtime.worker.processOne();
    const events = holder.runtime.store.events(job.id);
    expect(events.map((event) => event.sequence)).toEqual(
      Array.from({ length: events.length }, (_, index) => index + 1),
    );
    expect(events.at(-1)).toMatchObject({ eventType: 'job_succeeded', state: 'succeeded' });
  });

  it('uses the documented system-settings default and writes one path-free optimistic audit', () => {
    const holder = temporaryRuntime();
    cleanups.push(holder.cleanup);
    expect(holder.runtime.store.getSystemSettings()).toEqual({
      providerLibraryReconEnabled: false,
      maxConcurrentJobs: 1,
      maxInFlightCredits: 100000,
      liveLaunchStaggerMs: 500,
      allowHeadlessChrome: false,
      defaultMediaOutputParent: null,
      ffmpegBinDirectory: null,
      revision: 1,
      updatedAt: null,
    });
    for (const invalid of [
      { providerLibraryReconEnabled: true, expectedRevision: 1 },
      {
        providerLibraryReconEnabled: 1,
        defaultMediaOutputParent: null,
        expectedRevision: 1,
      },
    ]) {
      expect(() =>
        holder.runtime.store.setSystemSettings(invalid as never, correlationId()),
      ).toThrowError(expect.objectContaining({ code: 'INVALID_INPUT' }));
    }

    const written = holder.runtime.store.setSystemSettings(
      {
        providerLibraryReconEnabled: true,
        maxConcurrentJobs: 1,
        maxInFlightCredits: 100000,
        liveLaunchStaggerMs: 500,
        defaultMediaOutputParent: 'D:\\Media',
        expectedRevision: 1,
      },
      correlationId(),
    );
    expect(written).toMatchObject({
      providerLibraryReconEnabled: true,
      maxConcurrentJobs: 1,
      maxInFlightCredits: 100000,
      liveLaunchStaggerMs: 500,
      defaultMediaOutputParent: 'D:\\Media',
      revision: 2,
    });
    expect(holder.runtime.store.auditCount('system_settings_set')).toBe(1);
    expect(holder.runtime.store.auditPayloads('system_settings_set')).toEqual([
      { revision: 2, changedFieldCount: 2 },
    ]);
    const auditInspection = new DatabaseSync(holder.databasePath);
    expect(
      auditInspection
        .prepare("SELECT subject_id FROM audit_events WHERE operation = 'system_settings_set'")
        .get(),
    ).toEqual({ subject_id: 'system_settings' });
    auditInspection.close();
    expect(JSON.stringify(holder.runtime.store.auditPayloads('system_settings_set'))).not.toContain(
      'Media',
    );

    expect(() =>
      holder.runtime.store.setSystemSettings(
        {
          providerLibraryReconEnabled: false,
          maxConcurrentJobs: 1,
          maxInFlightCredits: 100000,
          liveLaunchStaggerMs: 500,
          defaultMediaOutputParent: null,
          expectedRevision: 1,
        },
        correlationId(),
      ),
    ).toThrowError(
      expect.objectContaining({
        name: PersistenceConflictError.name,
        code: SYSTEM_SETTINGS_REVISION_CONFLICT,
      }),
    );
    expect(holder.runtime.store.getSystemSettings()).toMatchObject({
      providerLibraryReconEnabled: true,
      maxConcurrentJobs: 1,
      maxInFlightCredits: 100000,
      liveLaunchStaggerMs: 500,
      defaultMediaOutputParent: 'D:\\Media',
      revision: 2,
    });
    expect(holder.runtime.store.auditCount('system_settings_set')).toBe(1);
  });

  it('persists both concurrency limits across database connections', () => {
    const holder = temporaryRuntime();
    cleanups.push(holder.cleanup);
    holder.runtime.store.setSystemSettings(
      {
        providerLibraryReconEnabled: false,
        maxConcurrentJobs: 3,
        maxInFlightCredits: 240000,
        liveLaunchStaggerMs: 500,
        defaultMediaOutputParent: null,
        expectedRevision: 1,
      },
      correlationId(),
    );
    const reopened = new SqliteStore(holder.databasePath);
    try {
      expect(reopened.getSystemSettings()).toMatchObject({
        maxConcurrentJobs: 3,
        maxInFlightCredits: 240000,
        liveLaunchStaggerMs: 500,
        revision: 2,
      });
    } finally {
      reopened.close();
    }
  });
  it('validates the launch delay range, stores integer milliseconds and survives a reopen', () => {
    const holder = temporaryRuntime();
    cleanups.push(holder.cleanup);
    const store = holder.runtime.store;
    const complete = (liveLaunchStaggerMs: number, expectedRevision: number) => ({
      providerLibraryReconEnabled: false,
      maxConcurrentJobs: 1,
      maxInFlightCredits: 100000,
      liveLaunchStaggerMs,
      defaultMediaOutputParent: null,
      expectedRevision,
    });
    for (const invalid of [-1, 10001, 0.5, 499.9, '500', null]) {
      expect(() =>
        store.setSystemSettings(complete(invalid as number, 1), correlationId()),
      ).toThrowError(expect.objectContaining({ code: 'INVALID_INPUT' }));
    }
    expect(store.getSystemSettings()).toMatchObject({ liveLaunchStaggerMs: 500, revision: 1 });
    expect(store.setSystemSettings(complete(0, 1), correlationId())).toMatchObject({
      liveLaunchStaggerMs: 0,
      revision: 2,
    });
    expect(store.auditPayloads('system_settings_set').at(-1)).toEqual({
      revision: 2,
      changedFieldCount: 1,
    });
    store.setSystemSettings(complete(10000, 2), correlationId());
    const reopened = new SqliteStore(holder.databasePath);
    try {
      expect(reopened.getSystemSettings()).toMatchObject({
        liveLaunchStaggerMs: 10000,
        revision: 3,
      });
    } finally {
      reopened.close();
    }
    const raw = new DatabaseSync(holder.databasePath);
    try {
      for (const bad of ['10001', '-1', '0.5', "'half'"])
        expect(() =>
          raw
            .prepare(`UPDATE system_settings SET live_launch_stagger_ms = ${bad} WHERE id = 1`)
            .run(),
        ).toThrow(/CHECK constraint failed/u);
      expect(
        raw.prepare('SELECT typeof(live_launch_stagger_ms) AS kind FROM system_settings').get(),
      ).toEqual({ kind: 'integer' });
    } finally {
      raw.close();
    }
  });

  it('defaults the launch delay to 500 ms after migration 033 on a pre-033 database', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'echoo-launch-stagger-'));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    const canonical = path.resolve('packages/persistence/migrations');
    const old = path.join(root, 'migrations-032');
    mkdirSync(old);
    for (const name of readdirSync(canonical).filter((name) => Number(name.slice(0, 3)) <= 32))
      copyFileSync(path.join(canonical, name), path.join(old, name));
    const database = path.join(root, 'studio.sqlite');
    const legacy = new SqliteStore(database, undefined, { migrationsDirectory: old });
    expect(Math.max(...legacy.migrationVersions())).toBe(32);
    legacy.close();
    // The row a pre-033 build wrote: every column it knew, and no stagger.
    const raw = new DatabaseSync(database);
    raw
      .prepare(
        `INSERT INTO system_settings (
           id, provider_library_recon_enabled, default_media_output_parent,
           max_concurrent_jobs, max_in_flight_credits, revision, created_at, updated_at
         ) VALUES (1, 1, NULL, 3, 240000, 2, '2026-10-12T00:00:00.000Z', '2026-10-12T00:00:00.000Z')`,
      )
      .run();
    raw.close();

    const upgraded = new SqliteStore(database, undefined, { migrationsDirectory: canonical });
    try {
      expect(upgraded.migrationVersions().at(-1)).toBe(currentMigrationVersions.at(-1));
      expect(upgraded.getSystemSettings()).toMatchObject({
        providerLibraryReconEnabled: true,
        maxConcurrentJobs: 3,
        maxInFlightCredits: 240000,
        liveLaunchStaggerMs: 500,
        revision: 2,
      });
    } finally {
      upgraded.close();
    }
  });
});
