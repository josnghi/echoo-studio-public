import { afterEach, describe, expect, it } from 'vitest';
import { liveEngineTestKit } from '../helpers/live-engine';
import { preparationFixture } from '../helpers/b1-preparation';
import {
  PreparationError,
  PREPARATION_READY_TTL_MS,
  type PreparedSnapshot,
} from '../../packages/contracts/src/generation-preparation';
import { newClientRequestId, preparedSnapshotSchema } from '../../packages/contracts/src/index';
import { reconstructPreparedSnapshot } from '../../apps/browser-worker/src/generation-preparation-worker';

const kit = liveEngineTestKit();
afterEach(() => kit.cleanup());

describe('E2 explicit zero-Create preparation and exact replay — offline', () => {
  it('persists a queued immutable request, configures once, reads twice and closes/releases before ready', async () => {
    const f = await preparationFixture(kit);
    const queued = await f.application.studioGenerationPreparationRequest(f.request);
    expect(queued.state).toBe('queued');
    expect(f.events).toEqual([]);
    const completed = await f.worker.run(queued.id);
    expect(completed.state).toBe('ready');
    expect(f.events.filter((x) => x === 'configure')).toHaveLength(1);
    expect(f.events.filter((x) => x === 'read')).toHaveLength(2);
    expect(f.events.indexOf('attach')).toBeLessThan(f.events.indexOf('configure'));
    expect(f.events.slice(-2)).toEqual(['close', 'release']);
    const snapshot = completed.snapshot as PreparedSnapshot;
    expect(Date.parse(snapshot.expiresAt) - Date.parse(snapshot.observed.secondReadAt)).toBe(
      PREPARATION_READY_TTL_MS,
    );
    expect(snapshot.account.billingAccountVerified).toBe(false);
    const view = await f.application.studioGenerationPreparationGet({ id: queued.id });
    expect(view.eligibility).toBe('eligible');
    expect(view.review?.exactQuote).toBe(20);
    const serialized = JSON.stringify(view);
    for (const key of [
      'claim_owner',
      'ownedTabNonce',
      'account',
      'cookie',
      'receipt',
      'reconciliation',
    ])
      expect(serialized).not.toContain(`"${key}"`);
    expect(f.h.store.listJobs()).toHaveLength(0);
  });

  it('same client ID after source edit returns the old, ineligible resource without another preparation', async () => {
    const f = await preparationFixture(kit),
      row = await f.application.studioGenerationPreparationRequest(f.request);
    await f.h.application.studioGenerationDraftSave({
      contentId: f.content.id,
      sceneOrder: 1,
      targetKind: 'content_result',
      expectedRevision: f.draftRow.revision,
      configuration: { ...f.draftRow.configuration, budget: 99 },
    });
    const replay = await f.application.studioGenerationPreparationRequest(f.request);
    expect(replay.id).toBe(row.id);
    expect(replay.eligibility).toBe('invalidated');
    expect(f.schedule).toHaveBeenCalledTimes(1);
    await expect(
      f.application.studioGenerationPreparationRequest({
        ...f.request,
        expectedIntentDigest: 'c'.repeat(64),
      }),
    ).rejects.toMatchObject({ code: 'CLIENT_REQUEST_CONFLICT' });
  });

  it.each([
    'prompt',
    'model',
    'resolution',
    'quantity',
    'duration',
    'identity',
    'type',
    'chip',
    'quote',
  ] as const)('%s mismatch refuses with no ready snapshot or reconfiguration', async (field) => {
    const f = await preparationFixture(kit);
    f.hooks.read = (_sample, value) => {
      if (field === 'prompt') value.observed.promptDigest = 'c'.repeat(64);
      if (field === 'model') Object.assign(value.observed, { model: 'Veo 3.1 - Lite' });
      if (field === 'resolution') value.observed.resolution = '360p';
      if (field === 'quantity') Object.assign(value.observed, { batchCount: 2 });
      if (field === 'duration') value.observed.durationSeconds = 10;
      if (field === 'identity')
        value.references[0].gridIdentity = { kind: 'canonical_hash', value: 'c'.repeat(64) };
      if (field === 'type') Object.assign(value.references[0], { providerTypedImage: false });
      if (field === 'chip') value.references[0].chipFingerprint = 'unverified';
      if (field === 'quote') value.quote.amount = 101;
      return value;
    };
    const queued = await f.application.studioGenerationPreparationRequest(f.request),
      row = await f.worker.run(queued.id);
    expect(row.state).toBe('refused');
    expect(row.snapshot).toBeNull();
    expect(row.refusalCode).toBe(
      field === 'duration'
        ? 'PREPARATION_DURATION_DERIVED_MISMATCH'
        : field === 'quote'
          ? 'PREPARATION_BUDGET_EXCEEDED'
          : ['identity', 'type', 'chip'].includes(field)
            ? 'PREPARATION_REFERENCE_MISMATCH'
            : 'PREPARATION_READBACK_MISMATCH',
    );
    expect(f.events.filter((x) => x === 'configure')).toHaveLength(1);
    expect(f.h.store.listJobs()).toHaveLength(0);
  });

  it('second independent read drift refuses rather than configuring a second time', async () => {
    const f = await preparationFixture(kit);
    f.hooks.read = (sample, value) => {
      if (sample === 1) value.quote.amount = 19;
      return value;
    };
    const queued = await f.application.studioGenerationPreparationRequest(f.request),
      row = await f.worker.run(queued.id);
    expect(row.refusalCode).toBe('PREPARATION_READBACK_MISMATCH');
    expect(row.snapshot).toBeNull();
    expect(f.events.filter((x) => x === 'configure')).toHaveLength(1);
  });

  it('cleanup without durable release acknowledgement never publishes ready and holds the admission barrier', async () => {
    const f = await preparationFixture(kit);
    f.hooks.releaseConfirmed = false;
    const queued = await f.application.studioGenerationPreparationRequest(f.request),
      row = await f.worker.run(queued.id);
    expect(row).toMatchObject({
      state: 'running',
      refusalCode: 'PREPARATION_CLEANUP_UNCONFIRMED',
      snapshot: null,
    });
    expect(
      (await f.application.studioGenerationPreparationGet({ id: row.id })).eligibility,
    ).not.toBe('eligible');
  });

  it.each(['wrong-project', 'wrong-origin', 'headless'] as const)(
    '%s refuses without attaching',
    async (mismatch) => {
      const f = await preparationFixture(kit);
      if (mismatch === 'wrong-project')
        f.hooks.url = f.hooks.url.replace(
          '12345678-1234-4234-8234-123456789abc',
          'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        );
      if (mismatch === 'wrong-origin')
        f.hooks.url = f.hooks.url.replace('labs.google', 'example.invalid');
      if (mismatch === 'headless') f.hooks.headless = true;
      const queued = await f.application.studioGenerationPreparationRequest(f.request),
        row = await f.worker.run(queued.id);
      expect(row.refusalCode).toBe(
        mismatch === 'headless' ? 'CHROME_NOT_ECHOO_OWNED' : 'PREPARATION_PROJECT_MISMATCH',
      );
      expect(f.events).not.toContain('attach');
      if (mismatch === 'headless') expect(row.startedAt).toBeNull();
    },
  );

  it('expiry is absolute at equality; repeated Get does not write or extend it', async () => {
    const f = await preparationFixture(kit),
      queued = await f.application.studioGenerationPreparationRequest(f.request);
    const row = await f.worker.run(queued.id),
      binding = { id: row.id, digest: row.snapshotDigest! };
    f.clock.advance(PREPARATION_READY_TTL_MS - 1);
    expect(f.application.assertBinding(binding)).toBeTruthy();
    const revision = f.repository.require(row.id).revision;
    f.clock.advance(1);
    expect(() => f.application.assertBinding(binding)).toThrow('PREPARATION_EXPIRED');
    expect((await f.application.studioGenerationPreparationGet({ id: row.id })).eligibility).toBe(
      'expired',
    );
    expect(f.repository.require(row.id).revision).toBe(revision);
    expect(f.repository.require(row.id).expiresAt).toBe(row.expiresAt);
  });

  it('cancellation during observation prevents ready and closes only this stage', async () => {
    const f = await preparationFixture(kit),
      queued = await f.application.studioGenerationPreparationRequest(f.request);
    f.hooks.read = (sample, value) => {
      if (sample === 0) {
        const row = f.repository.require(queued.id);
        f.repository.cancel(row.id, row.revision);
      }
      return value;
    };
    const row = await f.worker.run(queued.id);
    expect(row.state).toBe('cancelled');
    expect(row.snapshot).toBeNull();
    expect(f.events.filter((x) => x === 'close')).toHaveLength(1);
  });

  it('fresh-tab reconstruction permits a new epoch but matches all frozen values before any paid boundary', async () => {
    const f = await preparationFixture(kit),
      queued = await f.application.studioGenerationPreparationRequest(f.request);
    const row = await f.worker.run(queued.id),
      snapshot = row.snapshot as PreparedSnapshot,
      frozen = f.application.assertCurrent(row);
    const second = await f.factory.open(frozen);
    expect(second.chrome.epoch).toBeGreaterThan(snapshot.preparationStage.chrome.epoch);
    await reconstructPreparedSnapshot(snapshot, frozen, second.port, () => {
      f.application.assertBinding({ id: row.id, digest: row.snapshotDigest! });
      f.repository.assertFence(second.chrome);
    });
    await second.port.closeOwnedTab();
    await second.release();
    expect(f.h.store.listJobs()).toHaveLength(0);
  });

  it.each([19, 21])(
    'a replay quote of %i refuses even when within the approved ceiling',
    async (amount) => {
      const f = await preparationFixture(kit),
        queued = await f.application.studioGenerationPreparationRequest(f.request);
      const row = await f.worker.run(queued.id),
        snapshot = row.snapshot as PreparedSnapshot,
        frozen = f.application.assertCurrent(row);
      f.hooks.read = (_sample, value) => {
        value.quote.amount = amount;
        return value;
      };
      const second = await f.factory.open(frozen);
      await expect(
        reconstructPreparedSnapshot(snapshot, frozen, second.port, () =>
          f.application.assertBinding({ id: row.id, digest: row.snapshotDigest! }),
        ),
      ).rejects.toMatchObject({ code: 'PREPARATION_QUOTE_CHANGED' });
      await second.port.closeOwnedTab();
      await second.release();
      expect(f.h.store.listJobs()).toHaveLength(0);
    },
  );

  it('a forged billing-account claim never passes a strict snapshot schema', async () => {
    const f = await preparationFixture(kit),
      queued = await f.application.studioGenerationPreparationRequest(f.request);
    const row = await f.worker.run(queued.id),
      snapshot = structuredClone(row.snapshot) as PreparedSnapshot;
    Object.assign(snapshot.account, { billingAccountVerified: true });
    const result = preparedSnapshotSchema.safeParse(snapshot);
    expect(result.success).toBe(false);
    if (!result.success)
      expect(result.error.issues[0]?.path).toEqual(['account', 'billingAccountVerified']);
  });
});

describe('Production mode: Prepare uploads the one managed image when Flow has none', () => {
  it('uploads once, records a usable receipt, attaches it and reaches ready', async () => {
    const f = await preparationFixture(kit, { seedReceipt: false });
    const queued = await f.application.studioGenerationPreparationRequest(f.request);
    const row = await f.worker.run(queued.id);
    expect(row.state).toBe('ready');
    expect(f.events.filter((x) => x === 'upload')).toHaveLength(1);
    expect(f.events.indexOf('upload')).toBeLessThan(f.events.indexOf('attach'));
    const snapshot = row.snapshot as PreparedSnapshot;
    const receipt = f.repository.findUpload(
      f.workspace.projectId,
      snapshot.providerProjectId,
      f.reference.assetSha256,
    );
    expect(receipt?.state).toBe('ready');
    expect(snapshot.references[0].receipt.receiptId).toBe(receipt?.id);
    expect((await f.application.studioGenerationPreparationGet({ id: row.id })).eligibility).toBe(
      'eligible',
    );
    // A second Prepare reuses the receipt and does not upload again.
    const again = await f.application.studioGenerationPreparationRequest({
      ...f.request,
      clientRequestId: newClientRequestId(),
    });
    f.events.length = 0;
    await f.worker.run(again.id);
    expect(f.events).not.toContain('upload');
  });

  it('an upload that proves no image refuses, and the next Prepare may upload again', async () => {
    const f = await preparationFixture(kit, { seedReceipt: false });
    const real = f.hooks.upload;
    f.hooks.upload = (bytes) => ({ ...real(bytes), image: null });
    const first = await f.worker.run(
      (await f.application.studioGenerationPreparationRequest(f.request)).id,
    );
    expect(first).toMatchObject({
      state: 'refused',
      refusalCode: 'PREPARATION_REFERENCE_PROVENANCE_REQUIRED',
    });
    f.hooks.upload = real;
    const second = await f.worker.run(
      (
        await f.application.studioGenerationPreparationRequest({
          ...f.request,
          clientRequestId: newClientRequestId(),
        })
      ).id,
    );
    expect(second.state).toBe('ready');
    expect(f.events.filter((x) => x === 'upload')).toHaveLength(2);
  });

  it('a stored receipt whose image left the grid window is retired and uploaded again in the same run', async () => {
    const f = await preparationFixture(kit);
    const factory = f.factory;
    const original = factory.open.bind(factory);
    let attachCalls = 0;
    factory.open = async (frozen) => {
      const stage = await original(frozen);
      const attach = stage.port.attachVerifiedExistingImage;
      stage.port.attachVerifiedExistingImage = async (receipt) => {
        attachCalls += 1;
        // Live 2026-11-13: newer results pushed the stored image out of the rendered grid window.
        if (attachCalls === 1) throw new PreparationError('PREPARATION_REFERENCE_IMAGE_MISSING');
        await attach(receipt);
      };
      return stage;
    };
    f.events.length = 0;
    const row = await f.worker.run(
      (await f.application.studioGenerationPreparationRequest(f.request)).id,
    );
    expect(row.state).toBe('ready');
    expect(attachCalls).toBe(2);
    expect(f.events.filter((x) => x === 'upload')).toHaveLength(1);
  });

  it('an image missing right after its own upload refuses instead of uploading again', async () => {
    const f = await preparationFixture(kit, { seedReceipt: false });
    const original = f.factory.open.bind(f.factory);
    f.factory.open = async (frozen) => {
      const stage = await original(frozen);
      stage.port.attachVerifiedExistingImage = async () => {
        throw new PreparationError('PREPARATION_REFERENCE_IMAGE_MISSING');
      };
      return stage;
    };
    f.events.length = 0;
    const row = await f.worker.run(
      (await f.application.studioGenerationPreparationRequest(f.request)).id,
    );
    expect(row.refusalCode).toBe('PREPARATION_REFERENCE_IMAGE_MISSING');
    expect(f.events.filter((x) => x === 'upload')).toHaveLength(1);
  });

  it("a derived-length refusal carries Flow's length to the view", async () => {
    const f = await preparationFixture(kit);
    const original = f.factory.open.bind(f.factory);
    f.factory.open = async (frozen) => {
      const stage = await original(frozen);
      stage.port.configureSavedIntentOnce = async () => {
        throw new PreparationError('PREPARATION_DURATION_DERIVED_MISMATCH@10s');
      };
      return stage;
    };
    const row = await f.worker.run(
      (await f.application.studioGenerationPreparationRequest(f.request)).id,
    );
    expect(row.state).toBe('refused');
    expect((await f.application.studioGenerationPreparationGet({ id: row.id })).refusal).toEqual({
      code: 'PREPARATION_DURATION_DERIVED_MISMATCH',
      observedDuration: '10s',
    });
  });
});
