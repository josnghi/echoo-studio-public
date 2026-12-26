import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { describe, it, expect, vi } from 'vitest';
import { observeFilmWork, type FilmWorkMark } from '../../packages/application/src/film-work';
import { filmRenderFixture } from '../helpers/film-render';
import { addFilmOnlyClip } from '../helpers/film-guard-oracle';
import { EchooApplication } from '../../packages/application/src/index';
import type { FilmRenderSpecV1 } from '../../packages/contracts/src/editor-render';
import { RenderExporter } from '../../apps/control-plane/src/render-export';
async function fixture(music = false) {
  const f = await filmRenderFixture();
  if (music) await addFilmOnlyClip(f);
  const job = await f.submit(),
    worker = f.supervisor();
  for (let i = 0; i < 3; i++) expect(await worker.processNext()).toBe(true);
  const completed = f.port.getRenderJob(job.id)!;
  expect(completed.state).toBe('completed');
  const app = new EchooApplication(f.h.store, f.assets, undefined, f.assets);
  app.configureRender(f.service);
  const spec = f.port.getRenderSpec(job.specDigest) as FilmRenderSpecV1,
    part = f.port.renderPartAsset(spec.parts[0]!.digest, 'video_only')!;
  return { ...f, app, completed, spec, part };
}
describe('M07 Film derived mux delivery and recorded export open', () => {
  it('the actual application editor facade keeps the paged Film read port', async () => {
    const f = await fixture();
    try {
      const spy = vi.spyOn(f.h.store, 'editorReadFilmPaged'),
        marks: FilmWorkMark[] = [];
      const record = await observeFilmWork(
        (mark) => marks.push(mark),
        () => f.app.studioEditorRead({ kind: 'film', id: f.film.timelineId }),
      );
      expect(record?.id).toBe(f.film.timelineId);
      expect(spy).toHaveBeenCalled();
      expect(marks.some((mark) => mark.label === 'film.readModel.page[0]')).toBe(true);
      expect(marks.some((mark) => mark.kind === 'yield')).toBe(true);
    } finally {
      vi.restoreAllMocks();
      f.h.close();
    }
  });

  it('serves the exact promoted mux by opaque asset id', async () => {
    const f = await fixture();
    try {
      const opened = await f.app.studioManagedAssetOpen(f.completed.assetId!);
      expect(opened.status).toBe('ok');
      if (opened.status === 'ok') {
        try {
          let size = 0;
          for await (const chunk of opened.delivery.stream(0, opened.delivery.size - 1)) {
            const bytes: unknown = chunk;
            if (!Buffer.isBuffer(bytes)) throw Error('Expected bounded media bytes');
            size += bytes.byteLength;
          }
          expect(size).toBe(opened.delivery.size);
          expect(opened.delivery.mimeType).toBe('video/mp4');
        } finally {
          await opened.delivery.close();
        }
      }
    } finally {
      f.h.close();
    }
  });
  for (const change of [
    'part_bytes',
    'film_clip_bytes',
    'scene_archive',
    'missing_part_row',
  ] as const)
    it(
      'refuses Film output after ' + change + ' even while the final asset still exists',
      async () => {
        const f = await fixture(change === 'film_clip_bytes');
        try {
          const first = await f.app.studioManagedAssetOpen(f.completed.assetId!);
          expect(first.status).toBe('ok');
          if (first.status === 'ok') await first.delivery.close();
          if (change === 'part_bytes') {
            const file = await f.assets.managedAssetPath(f.part.internalRelativePath);
            await writeFile(file, Buffer.concat([await readFile(file), Buffer.from('changed')]));
          }
          if (change === 'film_clip_bytes') {
            const stored = f.port.renderInput(f.spec.sources[0]!.sourceId)!;
            await writeFile(
              await f.assets.managedAssetPath(stored.internalRelativePath),
              Buffer.from('changed Film source'),
            );
          }
          if (change === 'scene_archive')
            f.h.db
              .prepare('UPDATE studio_assemblies SET archived_at=?,revision=revision+1 WHERE id=?')
              .run('2026-10-25T00:00:00.000Z', 'film_render_scene_assembly');
          if (change === 'missing_part_row') {
            f.h.db.exec('DROP TRIGGER studio_film_parts_no_delete');
            f.h.db
              .prepare(
                'DELETE FROM studio_film_render_spec_parts WHERE film_spec_digest=? AND ordinal=0',
              )
              .run(f.completed.specDigest);
          }
          // Cause A: completed Film bytes + eligibility are independent of intermediate bytes.
          const opened = await f.app.studioManagedAssetOpen(f.completed.assetId!);
          expect(opened.status).toBe(
            change === 'part_bytes' || change === 'film_clip_bytes' ? 'ok' : 'unavailable',
          );
          if (opened.status === 'ok') await opened.delivery.close();
        } finally {
          f.h.close();
        }
      },
    );
  it('recorded open checks Film dependencies before invoking the existing launcher', async () => {
    const f = await fixture();
    try {
      const folder = path.join(f.h.dir, 'film-output');
      await mkdir(folder);
      f.h.store.setStudioProjectStorage({
        projectId: f.h.project.projectId,
        mediaOutputFolder: folder,
        autoExportGeneratedMedia: false,
        expectedRevision: 1,
      });
      const old = f.completed.exports[0]!,
        queued = f.service.exportRetry({ id: old.id }),
        launched: string[][] = [];
      const exporter = new RenderExporter(f.port, f.service, f.assets, {
        launcher: async (args) => {
          launched.push([...args]);
        },
      });
      expect(await exporter.processNext()).toBe(true);
      await exporter.open(queued.id, false);
      expect(launched).toHaveLength(1);
      await writeFile(
        await f.assets.managedAssetPath(f.part.internalRelativePath),
        Buffer.from('changed part'),
      );
      // Cause A: damaged intermediates do not invalidate an intact recorded Film export.
      await exporter.open(queued.id, true);
      expect(launched).toHaveLength(2);
      f.h.db
        .prepare('UPDATE studio_assemblies SET archived_at=?,revision=revision+1 WHERE id=?')
        .run('2026-10-26T00:00:00.000Z', 'film_render_scene_assembly');
      await expect(exporter.open(queued.id, true)).rejects.toMatchObject({
        code: 'film_ref_archived',
      });
      expect(launched).toHaveLength(2);
    } finally {
      f.h.close();
    }
  });
});
