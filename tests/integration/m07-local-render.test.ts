import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { LocalRenderTestCrash } from '../../apps/control-plane/src/local-render';
import { RENDER_POLICY } from '../../packages/domain/src/local-render-compiler';
import { renderFixture, renderBarrier } from '../helpers/studio-render';
import { StudioRenderService } from '../../packages/application/src/studio-render';
import { StudioEditorService } from '../../packages/application/src/studio-editor';
import { fakeToolIdentity } from '../helpers/media-tooling';
import { EchooApplication } from '../../packages/application/src/index';
import { emptyEditorDocument } from '../helpers/editor';
import { setupOperations, seedEditorTake } from '../helpers/editor-commands';
import type { EditorProbe } from '../../packages/contracts/src/studio-editor';
import { toolchainFixture } from '../helpers/editor-render';
import { TIKTOK_RENDER_PRESET } from '../../packages/domain/src/local-render-compiler';
import { editorSha256 } from '../../packages/domain/src/editor-canonical';

describe('M07 G3 durable local render', () => {
  it('submits the same immutable spec once, promotes one output with lineage and outbox atomically', async () => {
    const f = await renderFixture();
    try {
      const prepared = await f.service.prepare(f.request());
      const jobs = await Promise.all(
        Array.from({ length: 8 }, () => f.service.submit({ specDigest: prepared.specDigest })),
      );
      expect(new Set(jobs.map((j) => j.id)).size).toBe(1);
      const job = jobs[0]!;
      expect(job.state).toBe('queued');
      expect(await f.supervisor().processNext()).toBe(true);
      const complete = f.service.get({ id: job.id });
      expect(complete).toMatchObject({
        state: 'completed',
        progressFrame: 60,
        exports: [{ state: 'failed', safeErrorCode: 'not_configured' }],
      });
      expect(complete.assetId).toMatch(/^asset_/u);
      expect(f.h.db.prepare('SELECT COUNT(*) n FROM studio_derived_asset_sources').get()).toEqual({
        n: 1,
      });
      expect(f.h.db.prepare('SELECT COUNT(*) n FROM studio_render_attempts').get()).toEqual({
        n: 1,
      });
      expect((await f.service.submit({ specDigest: prepared.specDigest })).id).toBe(job.id);
      expect(f.tools.renderCalls).toBe(1);
      expect(await f.supervisor().processNext()).toBe(false);
    } finally {
      f.h.close();
    }
  });
  it('keeps Film structural specs valid but refuses Film prepare and submit without jobs', async () => {
    const f = await renderFixture();
    try {
      await f.service.prepare(f.request());
      const base = {
        schemaVersion: 1 as const,
        expectedRevision: 0 as const,
        actorKind: 'fixture' as const,
      };
      f.h.store.editorCreate(
        {
          ...base,
          commandId: 'film_owner',
          id: 'film_owner',
          kind: 'owner',
          workspaceId: 'workspace',
          contentId: f.h.content.id,
          scope: 'film',
          sceneOrder: null,
          shotId: null,
        },
        'test',
      );
      f.h.store.editorCreate(
        {
          ...base,
          commandId: 'film_assembly',
          id: 'film_assembly',
          kind: 'assembly',
          ownerId: 'film_owner',
          expectedOwnerRevision: 1,
          title: 'Film',
        },
        'test',
      );
      f.h.store.editorCreate(
        {
          ...base,
          commandId: 'film_timeline',
          id: 'film_timeline',
          kind: 'timeline',
          assemblyId: 'film_assembly',
          expectedAssemblyRevision: 1,
          document: emptyEditorDocument(),
        },
        'test',
      );
      const document = f.h.head().data.document as ReturnType<typeof emptyEditorDocument>;
      f.h.store.editorCommand(
        {
          schemaVersion: 1,
          commandId: 'film_setup',
          actorKind: 'fixture',
          timelineId: 'film_timeline',
          expectedTimelineRevision: 1,
          expectedHistoryCursorId: null,
          operations: setupOperations(document),
        },
        'test',
      );
      const head = f.h.store.editorRead({ kind: 'timeline', id: 'film_timeline' })!,
        snapshot = head.data.snapshot as Record<string, unknown>;
      const request = {
        ...f.request(),
        pin: {
          assemblyId: 'film_assembly',
          assemblyRevision: Number(snapshot.assembly_revision),
          timelineId: 'film_timeline',
          timelineRevision: head.revision,
        },
      };
      await expect(f.service.prepare(request)).rejects.toMatchObject({
        code: 'render_scope_unsupported',
      });
      const structural = new StudioEditorService(f.h.store).buildRenderSpec(
        request.pin,
        toolchainFixture,
        TIKTOK_RENDER_PRESET,
        editorSha256({ test: 1 }),
      );
      expect(structural.spec.ownerScope).toBe('film');
      f.port.prepareRender(
        structural.spec,
        new TextDecoder().decode(structural.canonicalBytes),
        structural.digest,
      );
      await expect(f.service.submit({ specDigest: structural.digest })).rejects.toMatchObject({
        code: 'render_scope_unsupported',
      });
      expect(f.h.db.prepare('SELECT COUNT(*) n FROM studio_render_jobs').get()).toEqual({ n: 0 });
    } finally {
      f.h.close();
    }
  });
  it('separates encoder readiness from probe readiness and refuses identity changes before render', async () => {
    const f = await renderFixture();
    try {
      f.tools.readinessFor = () => ({
        state: 'ready',
        reason: null,
        checkedAt: null,
        identity: { ...fakeToolIdentity, encoders: ['aac'] },
        diagnostic: null,
      });
      expect(await f.service.readiness()).toEqual({
        ready: false,
        reason: 'render_encoder_missing',
      });
      expect(f.tools.cached('D:\\configured-tools')?.state).toBe('ready');
      f.tools.readinessFor = () => ({
        state: 'ready',
        reason: null,
        checkedAt: null,
        identity: fakeToolIdentity,
        diagnostic: null,
      });
      await f.tools.check('D:\\configured-tools');
      const job = await f.submit();
      f.tools.changed = true;
      await f.supervisor().processNext();
      expect(f.service.get({ id: job.id })).toMatchObject({
        state: 'failed',
        safeErrorCode: 'render_toolchain_changed',
      });
      expect(f.tools.renderCalls).toBe(0);
      f.tools.changed = false;
      await f.tools.check('D:\\configured-tools');
      const failed = f.service.get({ id: job.id });
      f.service.retryLocal({ id: job.id, expectedRevision: failed.revision });
      await f.supervisor().processNext();
      expect(f.service.get({ id: job.id }).state).toBe('completed');
    } finally {
      f.h.close();
    }
  });
  it('deduplicates spec identity but changes it with toolchain and content edits', async () => {
    const f = await renderFixture();
    try {
      const first = await f.service.prepare(f.request());
      f.h.command([
        {
          kind: 'setMix',
          target: { kind: 'clip', id: 'clip_0' },
          mix: {
            gainDb: 0,
            muted: false,
            fades: { in: null, out: null },
            opacityFades: { in: { length: '10', unit: 'frames', curve: 'linear' }, out: null },
          },
        },
      ]);
      const second = await f.service.prepare(f.request());
      expect(second.specDigest).not.toBe(first.specDigest);
      f.tools.readinessFor = () => ({
        state: 'ready',
        reason: null,
        checkedAt: null,
        identity: {
          ...fakeToolIdentity,
          ffmpeg: { ...fakeToolIdentity.ffmpeg, sha256: '8'.repeat(64) },
        },
        diagnostic: null,
      });
      await f.tools.check('D:\\configured-tools');
      const third = await f.service.prepare(f.request());
      expect(third.specDigest).not.toBe(second.specDigest);
      expect(() => f.service.cancel({ id: 'missing', expectedRevision: 1 })).toThrowError(
        expect.objectContaining({ code: 'render_not_found' }),
      );
    } finally {
      f.h.close();
    }
  });
  it('never claims a second lane and fences stale completion after lease recovery', async () => {
    const f = await renderFixture();
    try {
      const job = await f.submit(),
        old = f.port.claimRender('first', RENDER_POLICY.leaseMs)!;
      expect(f.port.claimRender('second', RENDER_POLICY.leaseMs)).toBeNull();
      f.clock.advance(RENDER_POLICY.leaseMs + 1);
      expect(f.port.recoverRenders()).toBe(1);
      const current = f.port.claimRender('second', RENDER_POLICY.leaseMs)!;
      expect(current.epoch).toBe(old.epoch + 1);
      expect(() => f.port.renderValidating(old)).toThrowError(
        expect.objectContaining({ code: 'render_lease_lost' }),
      );
      expect(() =>
        f.port.promoteRender(
          old,
          {
            assetId: 'stale',
            sha256: 'a'.repeat(64),
            sizeBytes: 1,
            mimeType: 'video/mp4',
            internalRelativePath: 'stale.mp4',
            createdAt: 'now',
          },
          () => undefined,
        ),
      ).toThrowError(expect.objectContaining({ code: 'render_lease_lost' }));
      expect(f.service.get({ id: job.id }).state).toBe('rendering');
      f.clock.advance(RENDER_POLICY.leaseMs + 1);
      f.port.recoverRenders();
      expect(f.service.get({ id: job.id })).toMatchObject({
        state: 'failed',
        safeErrorCode: 'render_interrupted',
      });
      const failed = f.service.get({ id: job.id });
      expect(() =>
        f.service.retryLocal({ id: job.id, expectedRevision: failed.revision - 1 }),
      ).toThrowError(expect.objectContaining({ code: 'render_revision_conflict' }));
      expect(f.service.retryLocal({ id: job.id, expectedRevision: failed.revision }).state).toBe(
        'queued',
      );
    } finally {
      f.h.close();
    }
  });
  it('cancels a queued job before any attempt and refuses retry of a successful job', async () => {
    const f = await renderFixture();
    try {
      const job = await f.submit();
      f.service.cancel({ id: job.id, expectedRevision: job.revision });
      expect(await f.supervisor().processNext()).toBe(false);
      expect(f.tools.renderCalls).toBe(0);
      expect(f.h.db.prepare('SELECT COUNT(*) n FROM studio_render_attempts').get()).toEqual({
        n: 0,
      });
      const cancelled = f.service.get({ id: job.id });
      f.service.retryLocal({ id: job.id, expectedRevision: cancelled.revision });
      await f.supervisor().processNext();
      const done = f.service.get({ id: job.id });
      expect(() =>
        f.service.retryLocal({ id: job.id, expectedRevision: done.revision }),
      ).toThrowError(expect.objectContaining({ code: 'render_retry_not_allowed' }));
    } finally {
      f.h.close();
    }
  });
  for (const phase of ['beforeSpawn', 'afterValidation', 'beforePromotion'] as const)
    it(`cancellation at ${phase} never publishes a derived asset`, async () => {
      const f = await renderFixture();
      try {
        const job = await f.submit();
        await f
          .supervisor({
            barrierForTesting: (p) => {
              if (p === phase) {
                const j = f.service.get({ id: job.id });
                f.service.cancel({ id: job.id, expectedRevision: j.revision });
              }
            },
          })
          .processNext();
        expect(f.service.get({ id: job.id }).state).toBe('cancelled');
        expect(f.h.db.prepare('SELECT COUNT(*) n FROM studio_derived_assets').get()).toEqual({
          n: 0,
        });
        expect(f.h.db.prepare('SELECT COUNT(*) n FROM studio_render_exports').get()).toEqual({
          n: 0,
        });
        if (phase === 'beforeSpawn') expect(f.tools.renderCalls).toBe(0);
      } finally {
        f.h.close();
      }
    });
  for (const phase of ['render', 'validation'] as const)
    it(`aborts during ${phase} through the supervisor heartbeat`, async () => {
      const f = await renderFixture();
      try {
        const started = renderBarrier();
        const wait = async (signal?: AbortSignal) => {
          started.resolve();
          await new Promise<void>((resolve) =>
            signal?.addEventListener('abort', () => resolve(), { once: true }),
          );
        };
        if (phase === 'render') f.tools.onRender = (req) => wait(req.signal);
        else f.tools.onInspect = wait;
        const job = await f.submit(),
          running = f.supervisor().processNext();
        await started.promise;
        const live = f.service.get({ id: job.id });
        f.service.cancel({ id: job.id, expectedRevision: live.revision });
        f.scheduler.fire(RENDER_POLICY.heartbeatMs);
        await running;
        expect(f.service.get({ id: job.id }).state).toBe('cancelled');
        expect(f.h.db.prepare('SELECT COUNT(*) n FROM studio_derived_assets').get()).toEqual({
          n: 0,
        });
      } finally {
        f.h.close();
      }
    });
  it('refuses truncated output and unavailable sources before promotion', async () => {
    const f = await renderFixture();
    try {
      const job = await f.submit();
      f.tools.truncated = true;
      await f.supervisor().processNext();
      expect(f.service.get({ id: job.id })).toMatchObject({
        state: 'failed',
        safeErrorCode: 'render_qc_mismatch',
      });
      f.tools.truncated = false;
      let current = f.service.get({ id: job.id });
      f.service.retryLocal({ id: job.id, expectedRevision: current.revision });
      await f
        .supervisor({
          barrierForTesting: (phase) => {
            if (phase === 'beforePromotion')
              f.h.run(
                "UPDATE studio_imported_assets SET archived_at='now',revision=revision+1 WHERE id='render_input'",
              );
          },
        })
        .processNext();
      current = f.service.get({ id: job.id });
      expect(current.state).toBe('failed');
      expect(current.safeErrorCode).toBe('render_source_unavailable');
      expect(f.h.db.prepare('SELECT COUNT(*) n FROM studio_derived_assets').get()).toEqual({
        n: 0,
      });
    } finally {
      f.h.close();
    }
  });
  it('crash after blob write leaves no false completion and reuses the validated private output under a new fence', async () => {
    const f = await renderFixture();
    try {
      const job = await f.submit();
      await expect(
        f
          .supervisor({
            barrierForTesting: (phase) => {
              if (phase === 'afterBlob') throw new LocalRenderTestCrash('injected');
            },
          })
          .processNext(),
      ).rejects.toBeInstanceOf(LocalRenderTestCrash);
      expect(f.service.get({ id: job.id }).state).toBe('validating');
      expect(f.h.db.prepare('SELECT COUNT(*) n FROM studio_derived_assets').get()).toEqual({
        n: 0,
      });
      expect((await readdir(path.join(f.h.dir, 'assets', 'rendered'))).length).toBeGreaterThan(0);
      f.clock.advance(RENDER_POLICY.leaseMs + 1);
      await f.supervisor().processNext();
      expect(f.service.get({ id: job.id }).state).toBe('completed');
      expect(f.tools.renderCalls).toBe(1);
      expect(f.h.db.prepare('SELECT COUNT(*) n FROM studio_render_attempts').get()).toEqual({
        n: 2,
      });
      expect(f.h.db.prepare('SELECT COUNT(*) n FROM studio_derived_assets').get()).toEqual({
        n: 1,
      });
    } finally {
      f.h.close();
    }
  });
  it('a generated take quarantined after validation cannot promote or create an export', async () => {
    const f = await renderFixture();
    try {
      seedEditorTake(f.h, 'render_generated');
      const input = f.port.renderInput('render_source')!;
      f.h.run(
        "UPDATE assets SET sha256=?,size_bytes=?,internal_relative_path=? WHERE id='take_render_generated'",
        input.sha256,
        input.sizeBytes,
        input.internalRelativePath,
      );
      const probe = (
        f.h.store.editorRead({ kind: 'source', id: 'render_source' })!.data.probes as EditorProbe[]
      )[0]!;
      const base = {
        schemaVersion: 1 as const,
        expectedRevision: 0 as const,
        actorKind: 'fixture' as const,
      };
      f.h.store.editorCreate(
        {
          ...base,
          commandId: 'generated_source',
          id: 'generated_source',
          kind: 'generatedSource',
          workspaceId: 'workspace',
          ownerId: 'owner',
          assetId: 'take_render_generated',
          sha256: f.sha,
          probe,
        },
        'test',
      );
      f.h.store.editorCreate(
        {
          ...base,
          commandId: 'generated_segment',
          id: 'generated_segment',
          kind: 'segment',
          ownerId: 'owner',
          sourceId: 'generated_source',
          probeProfileDigest: probe.profileDigest,
          sha256: f.sha,
          inPTS: '0',
          outPTS: '60',
          timebase: { num: 1, den: 30 },
          streams: [0],
        },
        'test',
      );
      f.h.command([
        {
          kind: 'replaceTake',
          clipId: 'clip_0',
          segmentId: 'generated_segment',
          segmentRevision: 1,
          sourceInPTS: '0',
          preservePositionAndDuration: true,
        },
      ]);
      const job = await f.submit();
      await f
        .supervisor({
          barrierForTesting: (phase) => {
            if (phase === 'beforePromotion')
              f.h.run(
                "INSERT INTO acquisition_corrections VALUES ('render_fix','job_render_generated','take_render_generated',NULL,'acquisition_invalidated','fixture','{}','test',?)",
                f.editorNow,
              );
          },
        })
        .processNext();
      expect(f.service.get({ id: job.id })).toMatchObject({
        state: 'failed',
        safeErrorCode: 'render_source_unavailable',
      });
      expect(f.h.db.prepare('SELECT COUNT(*) n FROM studio_derived_assets').get()).toEqual({
        n: 0,
      });
      expect(f.h.db.prepare('SELECT COUNT(*) n FROM studio_render_exports').get()).toEqual({
        n: 0,
      });
      await expect(f.service.prepare(f.request())).rejects.toMatchObject({
        code: 'EDITOR_SOURCE_UNAVAILABLE',
      });
    } finally {
      f.h.close();
    }
  });
  it('serves a derived managed asset by id and rechecks source availability on each request', async () => {
    const f = await renderFixture();
    try {
      const job = await f.submit();
      await f.supervisor().processNext();
      const result = f.service.get({ id: job.id });
      const app = new EchooApplication(f.h.store, f.assets, undefined, f.assets);
      app.configureRender(f.service);
      const opened = await app.studioManagedAssetOpen(result.assetId!);
      expect(opened.status).toBe('ok');
      if (opened.status === 'ok') await opened.delivery.close();
      f.h.run(
        "UPDATE studio_imported_assets SET archived_at='now',revision=revision+1 WHERE id='render_input'",
      );
      expect(await app.studioManagedAssetOpen(result.assetId!)).toEqual({ status: 'unavailable' });
      expect(await app.studioManagedAssetOpen('unknown')).toEqual({ status: 'not_found' });
    } finally {
      f.h.close();
    }
  });
  it('uses the pinned document crop policy with the fixed delivery preset', async () => {
    const f = await renderFixture();
    try {
      const before = await f.service.prepare(f.request());
      expect(f.port.getRenderSpec(before.specDigest)?.output.fitPolicy).toBe('contain');
      const d = f.h.head().data.document as ReturnType<typeof emptyEditorDocument>;
      f.h.command([
        {
          kind: 'setOutputProfile',
          output: { ...d.output, fitPolicy: 'crop' },
          conversionPlan: [],
        },
      ]);
      const crop = await f.service.prepare(f.request());
      expect(f.port.getRenderSpec(crop.specDigest)?.output.fitPolicy).toBe('crop');
      expect(crop.specDigest).not.toBe(before.specDigest);
    } finally {
      f.h.close();
    }
  });
  it('readiness stays unconfigured without a persisted directory', async () => {
    const f = await renderFixture();
    try {
      const service = new StudioRenderService(
        f.port,
        new StudioEditorService(f.h.store),
        f.tools,
        () => null,
        f.assets,
      );
      expect(await service.readiness()).toEqual({ ready: false, reason: 'not_configured' });
      await expect(service.prepare(f.request())).rejects.toMatchObject({ code: 'not_configured' });
    } finally {
      f.h.close();
    }
  });
});
