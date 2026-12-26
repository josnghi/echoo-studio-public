import {
  useGeneratedFilmFixture,
  addFilmOnlyClip,
  legacyFilmGuardOracle,
  filmGuardCode,
} from '../helpers/film-guard-oracle';
import { writeFile, readFile } from 'node:fs/promises';
import { describe, it, expect, vi } from 'vitest';
import { filmRenderFixture } from '../helpers/film-render';
import type { FilmRenderSpecV1 } from '../../packages/contracts/src/editor-render';

describe('M07 Film two-phase promotion adversaries', () => {
  for (const phase of ['beforePromotion', 'betweenFilmPromotionPhases'] as const)
    for (const change of [
      'scene_archive',
      'source_archive',
      'film_source_archive',
      'film_source_bytes',
      'take_quarantine',
      'part_bytes',
      'lease_stale',
      'cancel',
      'part_row_missing',
      'spec_row_mismatch',
      'part_spec_mismatch',
      'part_asset_mismatch',
    ] as const) {
      it(`${phase}: ${change} cannot complete, add lineage or export the Film`, async () => {
        const f = await filmRenderFixture();
        try {
          const take = change === 'take_quarantine' ? await useGeneratedFilmFixture(f) : null;
          const filmSource = change.startsWith('film_source') ? await addFilmOnlyClip(f) : null;
          let oracleCode: string | null = null;
          const job = await f.submit(),
            spec = f.port.getRenderSpec(job.specDigest) as FilmRenderSpecV1,
            parts = f.supervisor();
          await parts.processNext();
          await parts.processNext();
          expect(() => f.service.assertSources(spec)).not.toThrow();
          await legacyFilmGuardOracle(f, spec);
          const part = f.port.renderPartAsset(spec.parts[0]!.digest, spec.parts[0]!.role)!,
            file = await f.assets.managedAssetPath(part.internalRelativePath);
          const final = f.supervisor({
            barrierForTesting: async (at, claim) => {
              if (at !== phase || claim.jobId !== job.id) return;
              if (change === 'scene_archive')
                f.h.db
                  .prepare(
                    'UPDATE studio_assemblies SET archived_at=?,revision=revision+1 WHERE id=?',
                  )
                  .run('2026-10-25T00:00:00.000Z', 'film_render_scene_assembly');
              if (change === 'source_archive')
                f.h.db
                  .prepare(
                    'UPDATE studio_imported_assets SET archived_at=?,revision=revision+1 WHERE id=?',
                  )
                  .run('2026-10-25T00:00:00.000Z', 'render_input');
              if (change === 'film_source_archive')
                f.h.db
                  .prepare(
                    'UPDATE studio_imported_assets SET archived_at=?,revision=revision+1 WHERE id=?',
                  )
                  .run('2026-10-25T00:00:00.000Z', 'film_only_asset');
              if (change === 'film_source_bytes')
                await writeFile(filmSource!, Buffer.from('changed Film-only bytes'));
              if (change === 'take_quarantine')
                f.h.db
                  .prepare(
                    "INSERT INTO acquisition_corrections VALUES ('film_guard_correction','job_film_guard',?,NULL,'acquisition_invalidated','fixture','{}','fixture',?)",
                  )
                  .run(take, '2026-10-25T00:00:00.000Z');
              if (change === 'part_bytes')
                await writeFile(
                  file,
                  Buffer.concat([await readFile(file), Buffer.from('out-of-band change')]),
                );
              if (change === 'lease_stale') f.clock.advance(600000);
              if (change === 'cancel') {
                const current = f.port.getRenderJob(job.id)!;
                f.service.cancel({ id: job.id, expectedRevision: current.revision });
              }
              if (change === 'part_row_missing') {
                f.h.db.exec('DROP TRIGGER studio_film_parts_no_delete');
                f.h.db
                  .prepare(
                    'DELETE FROM studio_film_render_spec_parts WHERE film_spec_digest=? AND ordinal=0',
                  )
                  .run(job.specDigest);
              }
              if (change === 'part_asset_mismatch') {
                f.h.db.exec('DROP TRIGGER studio_derived_assets_immutable_update');
                f.h.db
                  .prepare('UPDATE studio_derived_assets SET sha256=? WHERE id=?')
                  .run('b'.repeat(64), part.assetId);
              }
              if (change === 'part_spec_mismatch') {
                f.h.db.exec('DROP TRIGGER studio_render_specs_immutable_update');
                f.h.db
                  .prepare(
                    "UPDATE studio_render_specs SET spec_json=json_set(spec_json,'$.output.background','#010101') WHERE spec_digest=?",
                  )
                  .run(spec.parts[0]!.digest);
              }
              if (change === 'spec_row_mismatch') {
                f.h.db.exec('DROP TRIGGER studio_render_specs_immutable_update');
                f.h.db
                  .prepare(
                    "UPDATE studio_render_specs SET spec_json=json_set(spec_json,'$.output.background','#010101') WHERE spec_digest=?",
                  )
                  .run(job.specDigest);
              }
              try {
                await legacyFilmGuardOracle(f, spec, claim);
                oracleCode = 'accepted';
              } catch (error) {
                oracleCode = filmGuardCode(error);
              }
            },
          });
          await final.processNext();
          // Corruption cases can also make the public job read refuse; inspect durable state directly.
          const stored = f.h.db
            .prepare('SELECT state,safe_error_code FROM studio_render_jobs WHERE id=?')
            .get(job.id)!;
          expect(stored.state).not.toBe('completed');
          const expected = {
            part_spec_mismatch: 'render_spec_invalid',
            part_asset_mismatch: 'render_part_failed',
            take_quarantine: 'render_source_unavailable',
            scene_archive: 'film_ref_archived',
            source_archive: 'render_source_unavailable',
            film_source_archive: 'render_source_unavailable',
            film_source_bytes: 'render_source_unavailable',
            part_bytes: 'render_part_failed',
            part_row_missing: 'render_spec_invalid',
            spec_row_mismatch: 'render_spec_invalid',
          };
          if (change in expected) {
            expect(stored.safe_error_code).toBe(expected[change as keyof typeof expected]);
            expect(oracleCode).toBe(expected[change as keyof typeof expected]);
          }
          if (change === 'lease_stale') expect(oracleCode).toBe('render_lease_lost');
          if (change === 'cancel') expect(oracleCode).toBe('render_cancelled');
          if (change === 'cancel') expect(stored.state).toBe('cancelled');
          expect(
            f.h.db
              .prepare('SELECT id FROM studio_derived_assets WHERE render_job_id=?')
              .all(job.id),
          ).toEqual([]);
          expect(
            f.h.db
              .prepare(
                'SELECT s.* FROM studio_derived_asset_sources s JOIN studio_derived_assets d ON d.id=s.derived_asset_id WHERE d.render_job_id=?',
              )
              .all(job.id),
          ).toEqual([]);
          expect(
            f.h.db
              .prepare(
                'SELECT e.* FROM studio_render_exports e JOIN studio_derived_assets d ON d.id=e.asset_id WHERE d.render_job_id=?',
              )
              .all(job.id),
          ).toEqual([]);
        } finally {
          f.h.close();
        }
      });
    }
  it('does no file hashing or spec rebuilding after phase 1 and no filesystem access in phase 2', async () => {
    const f = await filmRenderFixture();
    try {
      const job = await f.submit(),
        worker = f.supervisor();
      await worker.processNext();
      await worker.processNext();
      const open = f.assets.openManagedAsset.bind(f.assets),
        promote = f.port.promoteRender.bind(f.port);
      let phase2 = false;
      f.port.promoteRender = (...args) => {
        phase2 = true;
        try {
          return promote(...args);
        } finally {
          phase2 = false;
        }
      };
      const final = f.supervisor({
        barrierForTesting: (phase) => {
          if (phase !== 'betweenFilmPromotionPhases') return;
          vi.spyOn(f.editor, 'buildFilmRenderSpec').mockImplementation(async () => {
            throw Error('Forbidden full rebuild');
          });
          vi.spyOn(f.editor, 'buildRenderSpec').mockImplementation(() => {
            throw Error('Forbidden Scene rebuild');
          });
          vi.spyOn(f.assets, 'openManagedAsset').mockImplementation(async (path) => {
            if (phase2) throw Error('Forbidden filesystem access under write lock');
            const handle = await open(path);
            handle.sha256 = async () => {
              throw Error('Forbidden rehash after phase 1');
            };
            return handle;
          });
        },
      });
      await final.processNext();
      expect(f.port.getRenderJob(job.id)!.state).toBe('completed');
    } finally {
      vi.restoreAllMocks();
      f.h.close();
    }
  });
});
