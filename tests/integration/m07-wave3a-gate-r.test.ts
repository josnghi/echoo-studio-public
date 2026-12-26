import { readFile, writeFile, unlink } from 'node:fs/promises';
import { describe, expect, it, vi } from 'vitest';
import { filmRenderFixture } from '../helpers/film-render';
import { useGeneratedFilmFixture } from '../helpers/film-guard-oracle';
import { EchooApplication } from '../../packages/application/src/index';
import type { FilmRenderSpecV1 } from '../../packages/contracts/src/editor-render';
import { compileFilmRender } from '../../packages/domain/src/film-render-compiler';
import { compileLocalRender } from '../../packages/domain/src/local-render-compiler';

describe('Wave 3A Gate R durable reliability', () => {
  for (const state of ['failed', 'cancelled'] as const)
    it('new Film requeues a shared ' + state + ' part atomically without an asset', async () => {
      const f = await filmRenderFixture();
      try {
        await f.submit();
        const claim = f.port.claimRender('fixture', 30000)!;
        f.port.finishRender(claim, state, state === 'failed' ? 'render_process_failed' : null);
        const old = f.port.getRenderJob(claim.jobId)!;
        expect(old.purpose).toBe('part');
        const other = f.createFilm('Other Film');
        await f.submit(other);
        const part = f.port.getRenderJob(claim.jobId)!;
        expect(part.state).toBe('queued');
        expect(part.revision).toBe(old.revision + 1);
        expect(part.cancelRequested).toBe(false);
        expect(
          f.h.db
            .prepare(
              "SELECT COUNT(*) n FROM studio_render_events WHERE render_job_id=? AND kind='retry'",
            )
            .get(part.id)?.n,
        ).toBe(1);
        const worker = f.supervisor();
        for (let n = 0; n < 4; n++) await worker.processNext();
        expect(f.port.getRenderJob(part.id)?.state).toBe('completed');
      } finally {
        f.h.close();
      }
    });
  it('submission keeps a failed part unchanged when a completed final-purpose Scene render already provides that exact part', async () => {
    const f = await filmRenderFixture();
    try {
      const film = await f.submit();
      const spec = f.port.getRenderSpec(film.specDigest) as FilmRenderSpecV1;
      const claim = f.port.claimRender('fixture', 30000)!;
      f.port.finishRender(claim, 'failed', 'render_process_failed');
      const finalScene = await f.service.submit({ specDigest: spec.parts[0]!.digest });
      const worker = f.supervisor();
      await worker.processNext();
      await worker.processNext();
      expect(f.port.getRenderJob(finalScene.id)?.state).toBe('completed');
      expect(f.port.renderPartAsset(spec.parts[0]!.digest, spec.parts[0]!.role)?.renderJobId).toBe(
        finalScene.id,
      );
      const before = f.port.getRenderJob(claim.jobId);
      await f.submit(f.createFilm('Using completed Scene part'));
      expect(f.port.getRenderJob(claim.jobId)).toEqual(before);
    } finally {
      f.h.close();
    }
  });
  it('submission never resets a shared leased part or its fence', async () => {
    const f = await filmRenderFixture();
    try {
      await f.submit();
      const claim = f.port.claimRender('fixture', 30000)!;
      const before = f.port.getRenderJob(claim.jobId)!;
      const lease = f.h.db
        .prepare('SELECT * FROM studio_render_leases WHERE render_job_id=?')
        .get(claim.jobId);
      await f.submit(f.createFilm('Other Film'));
      expect(f.port.getRenderJob(claim.jobId)).toEqual(before);
      expect(
        f.h.db.prepare('SELECT * FROM studio_render_leases WHERE render_job_id=?').get(claim.jobId),
      ).toEqual(lease);
    } finally {
      f.h.close();
    }
  });
  for (const mode of ['corrupt', 'missing'] as const)
    it(
      'completed part ' +
        mode +
        ' fails closed; repeated/concurrent retry preserves assets and Film lineage',
      async () => {
        const f = await filmRenderFixture();
        try {
          const original = await f.submit(),
            worker = f.supervisor();
          for (let n = 0; n < 3; n++) await worker.processNext();
          const spec = f.port.getRenderSpec(original.specDigest) as FilmRenderSpecV1;
          const part = f.port.renderPartAsset(spec.parts[0]!.digest, spec.parts[0]!.role)!;
          const file = await f.assets.managedAssetPath(part.internalRelativePath),
            bytes = await readFile(file);
          const assets = f.h.db.prepare('SELECT * FROM studio_derived_assets ORDER BY id').all();
          const lineage = f.h.db
            .prepare('SELECT * FROM studio_derived_asset_sources ORDER BY derived_asset_id,use_id')
            .all();
          const exports = f.h.db.prepare('SELECT * FROM studio_render_exports ORDER BY id').all();
          if (mode === 'corrupt') await writeFile(file, Buffer.from('corrupt part'));
          else await unlink(file);
          await expect(f.service.filmInputs(spec)).rejects.toMatchObject({
            code: 'render_part_integrity_failed',
          });
          const next = await f.submit(f.createFilm('Film after corruption'));
          await worker.processNext();
          const failed = f.port.getRenderJob(next.id)!;
          expect(failed.state).toBe('failed');
          expect(failed.safeErrorCode).toBe('render_part_integrity_failed');
          const retries = await Promise.allSettled(
            [0, 1].map(() =>
              Promise.resolve().then(() => f.port.retryRender(failed.id, failed.revision)),
            ),
          );
          expect(retries.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
          expect(retries.find((r) => r.status === 'rejected')).toMatchObject({
            reason: { code: 'render_revision_conflict' },
          });
          await worker.processNext();
          expect(f.port.getRenderJob(next.id)?.safeErrorCode).toBe('render_part_integrity_failed');
          expect(f.h.db.prepare('SELECT * FROM studio_derived_assets ORDER BY id').all()).toEqual(
            assets,
          );
          expect(
            f.h.db
              .prepare(
                'SELECT * FROM studio_derived_asset_sources ORDER BY derived_asset_id,use_id',
              )
              .all(),
          ).toEqual(lineage);
          expect(f.h.db.prepare('SELECT * FROM studio_render_exports ORDER BY id').all()).toEqual(
            exports,
          );
          expect(f.port.getRenderJob(part.renderJobId)?.state).toBe('completed');
          expect(() =>
            f.h.db
              .prepare(
                "INSERT INTO studio_derived_assets SELECT 'duplicate_asset',render_job_id,spec_digest,workspace_id,owner_id,project_id,content_id,output_role,mime_type,sha256,size_bytes,internal_relative_path,created_at FROM studio_derived_assets WHERE id=?",
              )
              .run(part.assetId),
          ).toThrow(/UNIQUE constraint failed/);
          expect(() =>
            f.h.db.prepare('DELETE FROM studio_derived_assets WHERE id=?').run(part.assetId),
          ).toThrow('immutable derived asset');
          // Supported recovery: restore the original immutable bytes, then explicitly retry the Film.
          await writeFile(file, bytes);
          const current = f.port.getRenderJob(next.id)!;
          f.port.retryRender(next.id, current.revision);
          await worker.processNext();
          expect(f.port.getRenderJob(next.id)?.state).toBe('completed');
          expect(f.port.renderPartAsset(part.specDigest, part.outputRole)).toEqual(part);
        } finally {
          f.h.close();
        }
      },
    );
  it('completed Film open uses no part handles/hashes but checks final bytes and eligibility', async () => {
    const f = await filmRenderFixture();
    try {
      const job = await f.submit(),
        worker = f.supervisor();
      for (let n = 0; n < 3; n++) await worker.processNext();
      const complete = f.port.getRenderJob(job.id)!,
        app = new EchooApplication(f.h.store, f.assets, undefined, f.assets);
      app.configureRender(f.service);
      const spec = f.port.getRenderSpec(job.specDigest) as FilmRenderSpecV1;
      const paths = new Set(
        spec.parts.map((p) => f.port.renderPartAsset(p.digest, p.role)!.internalRelativePath),
      );
      const open = f.assets.openManagedAsset.bind(f.assets);
      let partReads = 0;
      vi.spyOn(f.assets, 'openManagedAsset').mockImplementation(async (relative) => {
        if (paths.has(relative)) partReads++;
        return open(relative);
      });
      const first = await app.studioManagedAssetOpen(complete.assetId!);
      expect(first.status).toBe('ok');
      if (first.status === 'ok') await first.delivery.close();
      expect(partReads).toBe(0);
      const output = f.h.store.getDerivedManagedAssetStorage(complete.assetId!)!;
      await writeFile(
        await f.assets.managedAssetPath(output.internalRelativePath),
        Buffer.from('changed final output'),
      );
      expect(await app.studioManagedAssetOpen(complete.assetId!)).toEqual({
        status: 'unavailable',
      });
      expect(partReads).toBe(0);
    } finally {
      vi.restoreAllMocks();
      f.h.close();
    }
  });
  for (const change of [
    'archive',
    'source_archive',
    'take_quarantine',
    'part_asset',
    'part_spec',
    'cancel',
    'lease',
  ] as const)
    it('transaction catches ' + change + ' after the last phase-1 file check', async () => {
      const f = await filmRenderFixture();
      try {
        const take = change === 'take_quarantine' ? await useGeneratedFilmFixture(f) : null;
        const job = await f.submit(),
          parts = f.supervisor();
        await parts.processNext();
        await parts.processNext();
        let hook = 0,
          rejectedCode: string | null = null;
        const promote = f.port.promoteRender.bind(f.port);
        vi.spyOn(f.port, 'promoteRender').mockImplementation((...args) => {
          try {
            return promote(...args);
          } catch (error) {
            rejectedCode =
              error && typeof error === 'object' && 'code' in error
                ? String(error.code)
                : 'unexpected_error';
            throw error;
          }
        });
        const worker = f.supervisor({
          barrierForTesting: (phase, claim) => {
            if (phase !== 'beforeFilmPromotionTransaction') return;
            hook++;
            if (change === 'archive')
              f.h.db
                .prepare(
                  'UPDATE studio_assemblies SET archived_at=?,revision=revision+1 WHERE id=?',
                )
                .run('2026-10-26T00:00:00Z', 'film_render_scene_assembly');
            if (change === 'source_archive')
              f.h.db
                .prepare(
                  'UPDATE studio_imported_assets SET archived_at=?,revision=revision+1 WHERE id=?',
                )
                .run('2026-10-26T00:00:00Z', 'render_input');
            if (change === 'take_quarantine')
              f.h.db
                .prepare(
                  "INSERT INTO acquisition_corrections VALUES ('late_correction','job_film_guard',?,NULL,'acquisition_invalidated','fixture','{}','fixture',?)",
                )
                .run(take, '2026-10-26T00:00:00Z');
            if (change === 'part_asset' || change === 'part_spec') {
              const spec = f.port.getRenderSpec(job.specDigest) as FilmRenderSpecV1;
              const part = f.port.renderPartAsset(spec.parts[0]!.digest, spec.parts[0]!.role)!;
              if (change === 'part_asset') {
                f.h.db.exec('DROP TRIGGER studio_derived_assets_immutable_update');
                f.h.db
                  .prepare('UPDATE studio_derived_assets SET sha256=? WHERE id=?')
                  .run('c'.repeat(64), part.assetId);
              } else {
                f.h.db.exec('DROP TRIGGER studio_render_specs_immutable_update');
                f.h.db
                  .prepare(
                    "UPDATE studio_render_specs SET spec_json=json_set(spec_json,'$.output.background','#010101') WHERE spec_digest=?",
                  )
                  .run(part.specDigest);
              }
            }
            if (change === 'cancel') {
              const current = f.port.getRenderJob(job.id)!;
              f.port.cancelRender(job.id, current.revision);
            }
            if (change === 'lease') f.clock.advance(600000);
            const open = vi.spyOn(f.assets, 'openManagedAsset');
            open.mockRejectedValue(new Error('File I/O forbidden after phase 1'));
            expect(claim.jobId).toBe(job.id);
          },
        });
        await worker.processNext();
        expect(hook).toBe(1);
        expect(rejectedCode).toBe(
          {
            archive: 'film_ref_archived',
            source_archive: 'render_source_unavailable',
            take_quarantine: 'render_source_unavailable',
            part_asset: 'render_part_failed',
            part_spec: 'render_spec_invalid',
            cancel: 'render_cancelled',
            lease: 'render_lease_lost',
          }[change],
        );
        expect(
          f.h.db.prepare('SELECT state FROM studio_render_jobs WHERE id=?').get(job.id)?.state,
        ).not.toBe('completed');
        expect(
          f.h.db.prepare('SELECT id FROM studio_derived_assets WHERE render_job_id=?').all(job.id),
        ).toEqual([]);
      } finally {
        vi.restoreAllMocks();
        f.h.close();
      }
    });
  it('unknown local and Film compiler identities refuse while pinned v2 still compiles', async () => {
    const f = await filmRenderFixture();
    try {
      const job = await f.submit(),
        spec = f.port.getRenderSpec(job.specDigest) as FilmRenderSpecV1;
      expect(() =>
        compileFilmRender({ ...spec, compilerVersion: 'future_unknown' }, {}, {}),
      ).toThrowError(expect.objectContaining({ code: 'render_spec_invalid' }));
      const part = f.port.getRenderSpec(spec.parts[0]!.digest)!;
      expect(() =>
        compileLocalRender(
          { ...part, compilerVersion: 'future_unknown' },
          f.service.inputIndex(part),
        ),
      ).toThrowError(expect.objectContaining({ code: 'render_spec_invalid' }));
      expect(() => compileLocalRender(part, f.service.inputIndex(part))).not.toThrow();
    } finally {
      f.h.close();
    }
  });
});
