import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { RenderExporter, RenderExportTestCrash } from '../../apps/control-plane/src/render-export';
import { renderFixture } from '../helpers/studio-render';

describe('M07 G4 durable render export', () => {
  async function fixture(configured = true) {
    const f = await renderFixture(),
      folder = path.join(f.h.dir, 'delivery');
    await mkdir(folder);
    if (configured)
      f.h.store.setStudioProjectStorage({
        projectId: f.h.project.projectId,
        mediaOutputFolder: folder,
        autoExportGeneratedMedia: false,
        expectedRevision: 1,
      });
    const job = await f.submit();
    await f.supervisor().processNext();
    const complete = f.service.get({ id: job.id }),
      record = f.port.getRenderExport(complete.exports[0]!.id)!;
    const exporter = new RenderExporter(f.port, f.service, f.assets);
    return { ...f, folder, job, complete, record, exporter };
  }
  it('failed export retries twice with frozen name/hash, one file and no new render', async () => {
    const f = await fixture(false);
    try {
      f.h.db
        .prepare('UPDATE studio_workspace_content_items SET title=? WHERE id=?')
        .run('Renamed later', f.h.content.id);
      f.h.store.setStudioProjectStorage({
        projectId: f.h.project.projectId,
        mediaOutputFolder: f.folder,
        autoExportGeneratedMedia: false,
        expectedRevision: 1,
      });
      const retry = f.service.exportRetry({ id: f.record.id });
      f.service.exportRetry({ id: f.record.id });
      await f.exporter.processNext();
      const row = f.port.getRenderExport(retry.id)!;
      expect(row).toMatchObject({ state: 'exported', relativePath: f.job.exportName });
      expect(
        createHash('sha256')
          .update(await readFile(path.join(f.folder, row.relativePath)))
          .digest('hex'),
      ).toBe(f.record.expectedSha256);
      expect(await readdir(path.dirname(path.join(f.folder, row.relativePath)))).toHaveLength(1);
      expect(f.tools.renderCalls).toBe(1);
      expect(f.h.db.prepare('SELECT COUNT(*) n FROM studio_render_attempts').get()).toEqual({
        n: 1,
      });
      expect(f.h.db.prepare('SELECT COUNT(*) n FROM studio_render_specs').get()).toEqual({ n: 1 });
      expect(f.service.get({ id: f.job.id }).state).toBe('completed');
    } finally {
      f.h.close();
    }
  });
  it('folder failure stays completed; a changed destination creates a new revision row with same bytes', async () => {
    const f = await fixture();
    try {
      // Promotion captured this revision; changing the settings cannot retarget that row.
      const other = path.join(f.h.dir, 'other');
      await mkdir(other);
      f.h.store.setStudioProjectStorage({
        projectId: f.h.project.projectId,
        mediaOutputFolder: other,
        autoExportGeneratedMedia: false,
        expectedRevision: 2,
      });
      const retry = f.service.exportRetry({ id: f.record.id });
      expect(retry.id).not.toBe(f.record.id);
      expect(f.port.getRenderExport(retry.id)).toMatchObject({
        destinationFolder: other,
        expectedSha256: f.record.expectedSha256,
        relativePath: f.record.relativePath,
      });
      await f.exporter.processNext();
      await f.exporter.processNext();
      expect(f.port.getRenderExport(retry.id)?.state).toBe('exported');
      expect(f.port.getRenderExport(f.record.id)?.destinationFolder).toBe(f.folder);
      expect(f.tools.renderCalls).toBe(1);
      expect(f.h.db.prepare('SELECT COUNT(*) n FROM studio_render_attempts').get()).toEqual({
        n: 1,
      });
    } finally {
      f.h.close();
    }
  });
  it('crash mid-copy leaves only owned temporary, recovery removes it then retry publishes', async () => {
    const f = await fixture();
    try {
      const crash = new RenderExporter(f.port, f.service, f.assets, {
        copiedChunk: async () => {
          throw new RenderExportTestCrash();
        },
      });
      await expect(crash.processNext()).rejects.toBeInstanceOf(RenderExportTestCrash);
      const parent = path.dirname(path.join(f.folder, f.record.relativePath));
      expect(await readdir(parent)).toEqual([`.echoo-partial-${f.record.id}`]);
      expect(f.port.getRenderExport(f.record.id)?.state).toBe('copying');
      await f.exporter.recover();
      expect(await readdir(parent)).toEqual([]);
      await f.exporter.processNext();
      expect(await readdir(parent)).toEqual([path.basename(f.record.relativePath)]);
      expect(f.port.getRenderExport(f.record.id)?.state).toBe('exported');
      expect(f.tools.renderCalls).toBe(1);
    } finally {
      f.h.close();
    }
  });
  it.each([true, false])(
    'existing final matching=%s is reused or gets conflict01 without overwrite',
    async (matching) => {
      const f = await fixture();
      try {
        const final = path.join(f.folder, f.record.relativePath);
        await mkdir(path.dirname(final), { recursive: true });
        const bytes = matching
          ? await f.assets.readManagedAssetBytes(f.record.internalRelativePath)
          : Buffer.from('other owner');
        await writeFile(final, bytes);
        await f.exporter.processNext();
        expect(await readFile(final)).toEqual(Buffer.from(bytes));
        const record = f.port.getRenderExport(f.record.id)!;
        expect(record.state).toBe('exported');
        if (matching) expect(record.relativePath).toBe(f.record.relativePath);
        else expect(record.relativePath).toMatch(/-conflict01\.mp4$/u);
        expect(f.service.get({ id: f.job.id }).exports[0]?.fileName).toBe(
          path.basename(record.relativePath),
        );
        const opened: string[][] = [];
        await new RenderExporter(f.port, f.service, f.assets, {
          launcher: async (args) => {
            opened.push([...args]);
          },
        }).open(record.id, false);
        expect(opened).toEqual([[path.join(f.folder, record.relativePath)]]);
      } finally {
        f.h.close();
      }
    },
  );
  it('opens only recorded, verified exports and refuses tampered bytes', async () => {
    const f = await fixture();
    const calls: readonly string[][] = [];
    const launcher = async (args: readonly string[]) => {
      (calls as string[][]).push([...args]);
    };
    try {
      const exporter = new RenderExporter(f.port, f.service, f.assets, { launcher });
      await expect(exporter.open(f.record.id, false)).rejects.toMatchObject({
        code: 'export_not_openable',
      });
      await exporter.processNext();
      await exporter.open(f.record.id, false);
      await exporter.open(f.record.id, true);
      expect(calls).toEqual([
        [path.join(f.folder, f.record.relativePath)],
        ['/select,', path.join(f.folder, f.record.relativePath)],
      ]);
      await writeFile(path.join(f.folder, f.record.relativePath), 'tampered');
      await expect(exporter.open(f.record.id, false)).rejects.toMatchObject({
        code: 'export_mismatch',
      });
      expect(calls).toHaveLength(2);
      await expect(exporter.open('rexport_../../escape', false)).rejects.toMatchObject({
        code: 'export_not_openable',
      });
    } finally {
      f.h.close();
    }
  });
  it('source invalidated after promotion cannot be exported or opened', async () => {
    const f = await fixture();
    try {
      f.h.db
        .prepare(
          "UPDATE studio_imported_assets SET archived_at='now',revision=revision+1 WHERE id=?",
        )
        .run('render_input');
      await f.exporter.processNext();
      expect(f.port.getRenderExport(f.record.id)?.state).toBe('failed');
      expect(f.service.get({ id: f.job.id }).state).toBe('completed');
      expect(await readdir(f.folder)).toEqual([]);
    } finally {
      f.h.close();
    }
  });
});
