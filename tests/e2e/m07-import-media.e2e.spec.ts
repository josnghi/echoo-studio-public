import path from 'node:path';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { test, expect, type Page } from '@playwright/test';
import { realFilmFixture } from '../helpers/film-render-real';
import { renderBrowserForFixture } from '../helpers/render-browser';
import { EditorImportFiles } from '../../packages/asset-store/src/editor-import';
import { EditorImportService } from '../../packages/application/src/editor-import';
import { StudioRenderService } from '../../packages/application/src/studio-render';
import { LocalRenderSupervisor } from '../../apps/control-plane/src/local-render';
import { auditV10 } from '../helpers/v10-audit';
import type {
  FilmDocumentV1,
  TimelineDocumentV1,
} from '../../packages/contracts/src/studio-editor';

const directory = process.env.ECHOO_FFMPEG_BIN ?? process.env.ECHOO_FFMPEG_DIR;
test.skip(!directory, 'Configured local FFmpeg is required for real import/export.');
async function openEditor(page: Page, origin: string) {
  await page.goto(origin);
  await page.getByRole('button', { name: 'Mở dự án' }).click();
  await page.getByRole('button', { name: 'Mở nội dung' }).click();
  await page.getByRole('button', { name: 'Dựng phim', exact: true }).click();
}
test('WAVE3A Gate I: audio/video upload, honest preview, reload and real Scene/Film export', async ({
  page,
}) => {
  test.setTimeout(240000);
  const f = await realFilmFixture(directory!, 30, 2),
    g = f.harness;
  const imports = new EditorImportService(
    f.h.store.editorImports(),
    new EditorImportFiles(path.join(f.h.dir, 'staging'), f.assets.managedAssetRoot(), (p) =>
      f.h.store.editorImports().referenced(p),
    ),
    g.tooling,
    () => directory!,
  );
  const service = new StudioRenderService(
    f.port,
    f.editor,
    g.tooling,
    () => directory!,
    f.assets,
    (projectId) => f.h.store.getStudioProjectStorage(projectId)?.mediaOutputFolder ?? null,
  );
  const browser = await renderBrowserForFixture(
    { ...f, service },
    path.resolve('dist-web'),
    true,
    imports,
  );
  const evidence: Array<Record<string, unknown>> = [];
  try {
    const folder = path.join(f.h.dir, 'import-delivery');
    await mkdir(folder);
    f.h.store.setStudioProjectStorage({
      projectId: f.h.project.projectId,
      mediaOutputFolder: folder,
      autoExportGeneratedMedia: false,
      expectedRevision: 1,
    });
    const music = await g.ffmpeg(
      [
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=880:sample_rate=48000:duration=0.4',
        '-c:a',
        'pcm_s16le',
        '-ac',
        '2',
      ],
      'e2e-music.wav',
    );
    const voice = await g.ffmpeg(
      [
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=1320:sample_rate=48000:duration=0.4',
        '-c:a',
        'pcm_s16le',
        '-ac',
        '2',
      ],
      'e2e-voice.wav',
    );
    const picture = await g.ffmpeg(
      [
        '-f',
        'lavfi',
        '-i',
        'color=blue:s=320x180:r=30:d=0.4',
        '-c:v',
        'libx264',
        '-preset',
        'ultrafast',
        '-an',
      ],
      'e2e-library-video.mp4',
    );
    await page.setViewportSize({ width: 1366, height: 768 });
    await openEditor(page, browser.origin);
    await expect(page.getByLabel('Chọn tệp âm thanh hoặc video')).toHaveCount(0);
    await page.getByRole('button', { name: 'Dựng', exact: true }).click();
    const upload = page.getByLabel('Chọn tệp âm thanh hoặc video');
    await upload.setInputFiles(picture);
    const videoSource = () =>
      f.h.store
        .editorLibrary(f.h.content.id)
        .importedSources.find((s) => s.originalBasename === 'e2e-library-video.mp4');
    await expect.poll(() => Boolean(videoSource())).toBe(true);
    const videoRow = page.locator(`[data-import-source="${videoSource()!.sourceId}"]`);
    await expect(videoRow.getByText('Đã lưu trong thư viện', { exact: true })).toBeVisible();
    await expect(videoRow.getByRole('button', { name: /Đưa vào/u })).toHaveCount(0);
    await upload.setInputFiles(music);
    const musicSource = () =>
      f.h.store
        .editorLibrary(f.h.content.id)
        .importedSources.find((s) => s.originalBasename === 'e2e-music.wav');
    await expect.poll(() => Boolean(musicSource())).toBe(true);
    const musicRow = page.locator(`[data-import-source="${musicSource()!.sourceId}"]`);
    await musicRow.getByRole('button', { name: '+ Đưa vào Cảnh', exact: true }).click();
    await expect.poll(() => musicSource()!.isPinnedInTimelines).toBe(true);
    await expect(musicRow.getByRole('button', { name: 'Lưu trữ', exact: true })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    const sceneId = f.pins[0]!.timelineId,
      sceneDoc = () =>
        f.h.store.editorRead({ kind: 'timeline', id: sceneId })!.data
          .document as TimelineDocumentV1;
    const sceneBefore = structuredClone(sceneDoc());
    await page
      .locator('.monitor-toolbar')
      .getByRole('button', { name: /Khác bản xuất/u })
      .click();
    const dialog = page.getByRole('alertdialog', { name: 'Khác bản xuất' });
    await expect(dialog).toContainText('e2e-music.wav');
    await expect(dialog).toContainText('Chỉ nghe một nguồn');
    await page.keyboard.press('Escape');
    await expect(page.getByText('Xem thử nghe đủ âm thanh', { exact: true })).toHaveCount(0);
    await expect(page.locator('audio')).toHaveCount(0);
    for (const size of [
      { width: 1366, height: 768 },
      { width: 1835, height: 831 },
    ]) {
      await page.setViewportSize(size);
      const audit = await auditV10(page);
      expect(audit.issues).toEqual([]);
      evidence.push({ scope: 'scene', size, audit });
    }
    await page.reload();
    await expect(page.locator('.editor-root')).toBeVisible();
    await page.getByRole('button', { name: 'Dựng', exact: true }).click();
    await expect(page.locator(`[data-import-source="${musicSource()!.sourceId}"]`)).toBeVisible();
    expect(sceneDoc()).toEqual(sceneBefore);
    const exportCurrent = async (ownerId: string, label: string, frequency: number) => {
      await page.getByRole('button', { name: 'Xuất', exact: true }).click();
      await expect(page.locator('.render-export')).toBeVisible();
      await page.getByRole('button', { name: 'Kết xuất', exact: true }).click();
      await expect.poll(() => service.list({ ownerId }).length).toBe(1);
      const job = service.list({ ownerId })[0]!,
        supervisor = new LocalRenderSupervisor(
          f.port,
          service,
          g.tooling,
          f.assets,
          path.join(f.h.dir, 'import-render'),
          { clock: f.clock, scheduler: f.scheduler },
        );
      for (let n = 0; n < 12; n++) {
        if (service.get({ id: job.id }).state === 'completed') break;
        expect(await supervisor.processNext()).toBe(true);
      }
      expect(service.get({ id: job.id }).state).toBe('completed');
      expect(await browser.exporter.processNext()).toBe(true);
      const exported = service.get({ id: job.id }).exports[0]!;
      expect(exported.state).toBe('exported');
      const record = f.port.getRenderExport(exported.id)!,
        file = path.join(folder, record.relativePath),
        probe = await g.probe(file);
      expect(probe.streams.some((s) => s.codec_type === 'audio')).toBe(true);
      const decoded = await readFile(await g.pcm(file, `e2e-${label}.f32`));
      let sum = 0,
        dot = 0;
      const count = decoded.length / 8;
      for (let i = 0; i < count; i++) {
        const v = decoded.readFloatLE(i * 8);
        sum += v * v;
        dot += v * Math.sin((2 * Math.PI * frequency * i) / 48000);
      }
      const rms = Math.sqrt(sum / count),
        amplitude = (2 * Math.abs(dot)) / count;
      expect(rms).toBeGreaterThan(0.01);
      expect(amplitude).toBeGreaterThan(0.005);
      evidence.push({ scope: label, exportState: exported.state, rms, frequency, amplitude });
    };
    await exportCurrent('film_render_scene_owner', 'scene', 880);
    await page.getByRole('button', { name: 'Dựng', exact: true }).click();
    await page.getByRole('combobox', { name: 'Phạm vi dựng phim' }).selectOption('film');
    await page.getByLabel('Chọn tệp âm thanh hoặc video').setInputFiles(voice);
    const voiceSource = () =>
      f.h.store
        .editorLibrary(f.h.content.id)
        .importedSources.find((s) => s.originalBasename === 'e2e-voice.wav');
    await expect.poll(() => Boolean(voiceSource())).toBe(true);
    const voiceRow = page.locator(`[data-import-source="${voiceSource()!.sourceId}"]`);
    await voiceRow.getByRole('combobox').selectOption('dialogue');
    await voiceRow.getByRole('button', { name: '+ Đưa vào Phim', exact: true }).click();
    await expect.poll(() => voiceSource()!.isPinnedInTimelines).toBe(true);
    const filmDoc = f.h.store.editorRead({ kind: 'timeline', id: f.film.timelineId })!.data
      .document as FilmDocumentV1;
    expect(filmDoc.refs.map((r) => r.pin)).toEqual(f.pins);
    expect(filmDoc.clips.some((c) => c.audioRole === 'dialogue')).toBe(true);
    for (const size of [
      { width: 1366, height: 768 },
      { width: 1835, height: 831 },
    ]) {
      await page.setViewportSize(size);
      const audit = await auditV10(page);
      expect(audit.issues).toEqual([]);
      evidence.push({ scope: 'film', size, audit });
    }
    await exportCurrent(f.h.store.editorLibrary(f.h.content.id).filmOwner!.ownerId, 'film', 1320);
    await mkdir(path.resolve('tmp/wave3a-rev3'), { recursive: true });
    await writeFile(
      path.resolve('tmp/wave3a-rev3/import-e2e.json'),
      JSON.stringify(evidence, null, 2),
    );
  } finally {
    await browser.server.close();
    await f.close();
  }
});
