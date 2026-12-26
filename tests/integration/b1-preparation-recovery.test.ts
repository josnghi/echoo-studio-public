import { afterEach, describe, expect, it } from 'vitest';
import { liveEngineTestKit } from '../helpers/live-engine';
import { preparationFixture } from '../helpers/b1-preparation';
import type { PreparedSnapshot } from '../../packages/contracts/src/generation-preparation';
import { GenerationPreparationApplication } from '../../packages/application/src/generation-preparation-service';
import { GenerationPreparationSupervisor } from '../../apps/browser-worker/src/generation-preparation-supervisor';
import { GenerationPreparationWorker } from '../../apps/browser-worker/src/generation-preparation-worker';
import { generationPreparationViewSchema } from '../../packages/contracts/src/index';

const kit = liveEngineTestKit();
afterEach(() => kit.cleanup());

describe('E2 preparation recovery, clocks, snapshot coherence and cancel — offline', () => {
  it('a dead runtime keeps its running row behind a live D-247 fence, then is interrupted', async () => {
    const f = await preparationFixture(kit);
    const queued = await f.application.studioGenerationPreparationRequest(f.request);
    const token = f.h.store.acquireChromeOwnership('chrome_synthetic', 'owner_dead', 30_000)!;
    const running = f.repository.claim(queued.id, f.repository.require(queued.id).revision, token);
    expect(running.state).toBe('running');
    // The running row is the paid admission barrier.
    expect(f.h.store.preparationAdmissionHeld()).toBe(true);
    const first = f.repository.recoverRuntime('runtime_after_restart');
    expect(first).toEqual({ recovered: [], heldByActiveFence: [queued.id] });
    expect(f.repository.require(queued.id).state).toBe('running');
    f.clock.advance(30_001);
    const second = f.repository.recoverRuntime('runtime_after_restart');
    expect(second.recovered).toEqual([queued.id]);
    expect(f.repository.require(queued.id)).toMatchObject({
      state: 'invalidated',
      refusalCode: 'PREPARATION_INTERRUPTED',
    });
    expect(f.h.store.preparationAdmissionHeld()).toBe(false);
  });

  it('queued and ready rows of another runtime are invalidated; the snapshot stays as evidence', async () => {
    const f = await preparationFixture(kit);
    const ready = await f.worker.run(
      (await f.application.studioGenerationPreparationRequest(f.request)).id,
    );
    const snapshot = ready.snapshot;
    const result = f.repository.recoverRuntime('runtime_after_restart');
    expect(result.recovered).toContain(ready.id);
    const after = f.repository.require(ready.id);
    expect(after).toMatchObject({
      state: 'invalidated',
      refusalCode: 'PREPARATION_RUNTIME_CHANGED',
    });
    expect(after.snapshot).toEqual(snapshot);
    expect(after.snapshotDigest).toBe(ready.snapshotDigest);
  });

  it('supervisor recovery repeats while a fence holds and stops once resolved', async () => {
    const f = await preparationFixture(kit);
    const queued = await f.application.studioGenerationPreparationRequest(f.request);
    const token = f.h.store.acquireChromeOwnership('chrome_synthetic', 'owner_dead', 30_000)!;
    f.repository.claim(queued.id, f.repository.require(queued.id).revision, token);
    const timers: Array<() => void> = [];
    const supervisor = new GenerationPreparationSupervisor(
      f.worker,
      { after: (callback) => (timers.push(callback), () => undefined) },
      () => f.repository.recoverRuntime('runtime_after_restart'),
    );
    supervisor.recoverNow();
    expect(timers).toHaveLength(1);
    f.clock.advance(30_001);
    timers.shift()!();
    expect(timers).toHaveLength(0);
    expect(f.repository.require(queued.id).state).toBe('invalidated');
    await supervisor.stop();
  });

  it('an unexpected worker failure is reported once and never replayed', async () => {
    const f = await preparationFixture(kit);
    const queued = await f.application.studioGenerationPreparationRequest(f.request);
    const failures: string[] = [];
    const timers: Array<() => void> = [];
    const worker = { run: async () => Promise.reject(new Error('SYNTHETIC_INTERNAL')) };
    const supervisor = new GenerationPreparationSupervisor(
      worker as never,
      { after: (callback) => (timers.push(callback), () => undefined) },
      undefined,
      (id, error) => failures.push(`${id}:${(error as Error).message}`),
    );
    supervisor.request(queued.id);
    timers.shift()!();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(failures).toEqual([`${queued.id}:SYNTHETIC_INTERNAL`]);
    expect(timers).toHaveLength(0);
    await supervisor.stop();
  });

  it('a wall-clock rollback refuses the binding instead of extending validity', async () => {
    const f = await preparationFixture(kit);
    const row = await f.worker.run(
      (await f.application.studioGenerationPreparationRequest(f.request)).id,
    );
    const binding = { id: row.id, digest: row.snapshotDigest! };
    expect(f.application.assertBinding(binding)).toBeTruthy();
    f.clock.advance(-60_000);
    expect(() => f.application.assertBinding(binding)).toThrow('PREPARATION_CLOCK_INVALID');
  });

  it('a fresh runtime reading an earlier clock than the durable row refuses', async () => {
    const f = await preparationFixture(kit);
    const row = await f.worker.run(
      (await f.application.studioGenerationPreparationRequest(f.request)).id,
    );
    const early = new GenerationPreparationApplication(
      f.h.store,
      f.repository,
      () => f.h.runtimeTruth.providerCapabilities,
      'runtime_preparation',
      () => new Date(Date.parse(row.updatedAt) - 1).toISOString(),
      async () => new Uint8Array(),
    );
    expect(() => early.assertBinding({ id: row.id, digest: row.snapshotDigest! })).toThrow(
      'PREPARATION_CLOCK_INVALID',
    );
  });

  it.each([
    ['ceiling', (s: PreparedSnapshot) => void (s.quote.authorizedCeiling = 99)],
    ['target', (s: PreparedSnapshot) => void (s.target.draftRevision += 1)],
    ['provider project', (s: PreparedSnapshot) => void (s.providerLinkRevision += 1)],
    [
      'receipt',
      (s: PreparedSnapshot) => void (s.references[0].receipt.evidenceDigest = 'c'.repeat(64)),
    ],
    ['observed model', (s: PreparedSnapshot) => void (s.observed.resolution = '360p')],
    [
      'stage project',
      (s: PreparedSnapshot) => void (s.preparationStage.projectIdFromOwnedUrl = 'other'),
    ],
    [
      'validity window',
      (s: PreparedSnapshot) =>
        void (s.expiresAt = new Date(Date.parse(s.expiresAt) + 1).toISOString()),
    ],
  ])('a stored snapshot disagreeing on %s is not a valid binding', async (_name, tamper) => {
    const f = await preparationFixture(kit);
    const queued = await f.application.studioGenerationPreparationRequest(f.request);
    // Run up to the release, then publish a snapshot that no longer matches the frozen input.
    let captured: PreparedSnapshot | undefined;
    const repository = Object.create(f.repository) as typeof f.repository;
    repository.publish = (id, revision, snapshot) => {
      captured = structuredClone(snapshot as PreparedSnapshot);
      tamper(captured);
      return f.repository.publish(id, revision, captured);
    };
    const worker = new GenerationPreparationWorker(
      repository,
      f.application,
      f.factory,
      () => f.clock.now().toISOString(),
      () => f.clock.now().getTime(),
    );
    const row = await worker.run(queued.id);
    // Shape-valid, so storage accepts it; only the semantic binding check can catch it.
    expect(row.state).toBe('ready');
    expect(captured).toBeDefined();
    expect(() => f.application.assertBinding({ id: row.id, digest: row.snapshotDigest! })).toThrow(
      /PREPARATION_BINDING_INVALID/u,
    );
    expect((await f.application.studioGenerationPreparationGet({ id: row.id })).eligibility).toBe(
      'invalidated',
    );
  });

  it('cancel: queued → cancelled once; terminal rows return unchanged without a write', async () => {
    const f = await preparationFixture(kit);
    const queued = await f.application.studioGenerationPreparationRequest(f.request);
    const cancelled = await f.application.studioGenerationPreparationCancel({
      id: queued.id,
      expectedRevision: queued.revision,
    });
    expect(cancelled).toMatchObject({
      state: 'cancelled',
      refusal: { code: 'PREPARATION_CANCELLED' },
    });
    const again = await f.application.studioGenerationPreparationCancel({
      id: queued.id,
      expectedRevision: 1,
    });
    expect(again.revision).toBe(cancelled.revision);
    // A refused row is terminal too: cancelling it neither throws a driver error nor writes.
    const f2 = await preparationFixture(kit);
    f2.hooks.url = f2.hooks.url.replace('labs.google', 'example.invalid');
    const refused = await f2.worker.run(
      (await f2.application.studioGenerationPreparationRequest(f2.request)).id,
    );
    expect(refused.state).toBe('refused');
    const view = await f2.application.studioGenerationPreparationCancel({
      id: refused.id,
      expectedRevision: refused.revision,
    });
    expect(view.state).toBe('refused');
    expect(f2.repository.require(refused.id).revision).toBe(refused.revision);
  });

  it('a stale cancel revision on a live row conflicts; unknown ids use the not-found code', async () => {
    const f = await preparationFixture(kit);
    const queued = await f.application.studioGenerationPreparationRequest(f.request);
    await expect(
      f.application.studioGenerationPreparationCancel({ id: queued.id, expectedRevision: 9 }),
    ).rejects.toMatchObject({ code: 'PREPARATION_REVISION_CONFLICT' });
    await expect(
      f.application.studioGenerationPreparationGet({ id: 'prep_unknown_row' }),
    ).rejects.toMatchObject({ code: 'PREPARATION_NOT_FOUND' });
  });

  it('the view never shows a refusal code outside the approved vocabulary', async () => {
    const f = await preparationFixture(kit);
    const row = await f.worker.run(
      (await f.application.studioGenerationPreparationRequest(f.request)).id,
    );
    f.repository.recoverRuntime('runtime_other');
    const view = await f.application.studioGenerationPreparationGet({ id: row.id });
    expect(view.refusal?.code).toBe('PREPARATION_RUNTIME_CHANGED');
    expect(generationPreparationViewSchema.safeParse(view).success).toBe(true);
  });
});
