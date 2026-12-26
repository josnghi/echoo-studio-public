import { mkdir, writeFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { test, expect } from '@playwright/test';
import { gateMixFixture } from '../helpers/gate-m-fixture';
import { recoveryEditorBuild } from '../helpers/gate-p-recovery';
import { LocalRenderSupervisor } from '../../apps/control-plane/src/local-render';
import type { TimelineDocumentV1 } from '../../packages/contracts/src/studio-editor';

const directory = process.env.ECHOO_FFMPEG_BIN;
test.skip(!directory, 'Real local FFmpeg is required');
test.use({ trace: 'off', screenshot: 'off', actionTimeout: 15000 });
test('Gate T Shot and cross-Shot Scene authoring, honest cut seek, real Scene and pinned Film MP4', async ({
  page,
}) => {
  test.setTimeout(600000);
  const web = await recoveryEditorBuild(),
    f = await gateMixFixture(directory!, web),
    errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  try {
    const delivery = path.join(f.h.dir, 'gate-t-delivery');
    await mkdir(delivery, { recursive: true });
    f.h.store.setStudioProjectStorage({
      projectId: f.h.project.projectId,
      mediaOutputFolder: delivery,
      autoExportGeneratedMedia: false,
      expectedRevision: f.h.store.getStudioProjectStorage(f.h.project.projectId)!.revision,
    });
    f.trimHandles();
    await page.goto(f.browser.origin);
    await page.getByRole('button', { name: 'Mở dự án' }).click();
    await page.getByRole('button', { name: 'Mở nội dung' }).click();
    await page.getByRole('button', { name: 'Dựng phim', exact: true }).click();
    await page.getByRole('tab', { name: 'Chuyển cảnh', exact: true }).click();
    await expect(page.getByTestId('shot-video-transition-pair-0')).toBeVisible();
    await page.getByTestId('shot-video-transition-duration-0').fill('999');
    await expect(page.getByTestId('shot-video-transition-apply-0')).toBeDisabled();
    await expect(page.getByText('Thời lượng vượt phần dư nguồn (handle) khả dụng.')).toBeVisible();
    await page.getByRole('button', { name: /Dùng thời lượng tối đa khả dụng/ }).click();
    await page.getByTestId('shot-video-transition-duration-0').fill('6');
    await page.getByTestId('shot-video-transition-preset-0').selectOption('wipe');
    await page.getByTestId('shot-video-transition-direction-0').selectOption('left');
    await page.getByTestId('shot-video-transition-apply-0').click();
    await expect
      .poll(() => f.shotDoc().transitions.filter((t) => t.kind === 'video').length)
      .toBe(1);
    // Changing the preset updates the existing video identity, without replacing audio transitions.
    await page.getByTestId('shot-video-transition-preset-0').selectOption('fade');
    await page.getByTestId('shot-video-transition-apply-0').click();
    await expect
      .poll(() => f.shotDoc().transitions.find((t) => t.kind === 'video')?.presetId)
      .toBe('fade');
    const assetCount = () =>
      Number(f.h.db.prepare('SELECT COUNT(*) n FROM studio_derived_assets').get()!.n);
    const before = assetCount();
    await page.getByTestId('shot-video-transition-seek-0').click();
    await expect(page.getByTestId('shot-video-transition-seek-0')).toHaveText('Xem điểm cắt');
    await expect(page.getByTestId('shot-video-transition-preview-0')).toContainText(
      'Hiệu ứng chuyển cảnh hình chỉ được kết xuất đầy đủ trong bản Xuất MP4.',
    );
    expect(assetCount()).toBe(before);
    await page.reload();
    await page.getByRole('button', { name: 'Chọn footage', exact: true }).click();
    await page.getByRole('tab', { name: 'Chuyển cảnh', exact: true }).click();
    await expect(page.getByTestId('shot-video-transition-remove-0')).toBeVisible();
    await expect(page.getByTestId('shot-video-transition-preset-0')).toHaveValue('fade');
    f.pinShot();
    await page.getByRole('tab', { name: 'Âm thanh', exact: true }).click();
    await page.getByRole('button', { name: 'Mở Dựng Cảnh →', exact: true }).click();
    await page.getByRole('tab', { name: 'Chuyển cảnh', exact: true }).click();
    await expect(page.getByTestId('scene-video-transition-pair-1')).toBeVisible();
    await page.getByTestId('scene-video-transition-duration-1').fill('6');
    await page.getByTestId('scene-video-transition-apply-1').click();
    await expect
      .poll(() => f.sceneDoc().transitions.filter((t) => t.kind === 'video').length)
      .toBe(3);
    await page.getByRole('button', { name: 'Lưu crossfade âm thanh', exact: true }).first().click();
    await expect
      .poll(() => f.sceneDoc().transitions.filter((t) => t.kind === 'audio_crossfade').length)
      .toBe(1);
    const sceneBefore = assetCount();
    await page.getByTestId('scene-video-transition-seek-0').click();
    expect(assetCount()).toBe(sceneBefore);
    await page
      .locator('.monitor-toolbar')
      .getByRole('button', { name: 'Phát xem thử', exact: true })
      .click();
    await expect
      .poll(() => page.evaluate('window.__gateP?.engines.at(-1)?.isPlaying() ?? false'))
      .toBe(true);
    await page
      .locator('.monitor-toolbar')
      .getByRole('button', { name: 'Tạm dừng xem thử', exact: true })
      .click();
    await page.getByRole('button', { name: /Khác bản xuất/ }).click();
    await expect(
      page
        .getByRole('alertdialog')
        .getByText('Chuyển cảnh hình chỉ xem đầy đủ ở bản kết xuất', { exact: true }),
    ).toBeVisible();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Đóng', exact: true }).click();
    const supervisor = new LocalRenderSupervisor(
      f.port,
      f.service,
      f.harness.tooling,
      f.assets,
      f.workRoot,
      { clock: f.clock, scheduler: f.scheduler },
    );
    const exportCurrent = async (timelineId: string, frames: number, label: string) => {
      await page.getByRole('button', { name: 'Xuất', exact: true }).click();
      const choice = page.getByRole('combobox', { name: 'Bản dựng cần xuất', exact: true });
      await choice.selectOption(f.pinFor(timelineId).assemblyId);
      await expect(choice).toHaveValue(f.pinFor(timelineId).assemblyId);
      await expect(page.getByRole('button', { name: 'Kết xuất', exact: true })).not.toHaveAttribute(
        'aria-disabled',
        'true',
      );
      await page.getByRole('button', { name: 'Kết xuất', exact: true }).click();
      const ownerId = String(
        f.h.store.editorRead({ kind: 'assembly', id: f.pinFor(timelineId).assemblyId })!.data
          .owner_id,
      );
      await expect
        .poll(async () => ({
          count: f.service.list({ ownerId }).length,
          codes: await page.locator('.render-export [role="alert"] code').allTextContents(),
        }))
        .toMatchObject({ count: 1, codes: [] });
      const job = f.service.list({ ownerId })[0]!;
      expect(job.timelineRevision).toBe(f.pinFor(timelineId).timelineRevision);
      for (let i = 0; i < 8 && f.service.get({ id: job.id }).state !== 'completed'; i++)
        expect(await supervisor.processNext()).toBe(true);
      expect(f.service.get({ id: job.id }).state).toBe('completed');
      const done = f.service.get({ id: job.id }),
        row = f.h.db
          .prepare('SELECT internal_relative_path FROM studio_derived_assets WHERE id=?')
          .get(done.assetId)!;
      const file = await f.assets.managedAssetPath(String(row.internal_relative_path));
      expect(
        (await f.harness.probe(file)).streams.find((s) => s.codec_type === 'video')!.nb_read_frames,
      ).toBe(String(frames));
      const rgb = await f.harness.rgb(file, [117, 120, 123], `${label}-cut.rgb`);
      await writeFile(
        path.resolve(`tmp/gate-t/e2e-${label}-diagnostic.json`),
        JSON.stringify(
          {
            rgb,
            expectedPin: f.pinFor(timelineId),
            job,
            spec: f.port.getRenderSpec(job.specDigest),
          },
          null,
          2,
        ),
      );
      // At the cross-Shot cut, fade progress is 1/2. Source frames are 180 and 30.
      for (const [i, value] of [166, 151, 80].entries())
        expect(Math.abs(rgb[1]![i]! - value)).toBeLessThanOrEqual(12);
      await mkdir('tmp/gate-t', { recursive: true });
      await writeFile(
        path.resolve(`tmp/gate-t/e2e-${label}.json`),
        JSON.stringify({ frames, rgb, state: done.state }, null, 2),
      );
      expect(await f.browser.exporter.processNext()).toBe(true);
      const exported = f.service.get({ id: job.id }).exports[0]!;
      expect(exported.state).toBe('exported');
      const deliveryRow = f.port.getRenderExport(exported.id)!;
      expect((await stat(path.join(delivery, deliveryRow.relativePath))).size).toBeGreaterThan(0);
      await page.getByRole('button', { name: 'Dựng', exact: true }).click();
      return rgb;
    };
    const nominal = f
      .sceneDoc()
      .clips.reduce((m, c) => Math.max(m, Number(c.startFrame) + Number(c.durationFrames)), 0);
    const sceneRgb = await exportCurrent(f.sceneId, nominal, 'scene');
    f.refreshFilmPins();
    const filmPreflight = await f.service.preflight({ pin: f.pinFor(f.film.timelineId) });
    await writeFile('tmp/gate-t/film-preflight.json', JSON.stringify(filmPreflight, null, 2));
    expect(filmPreflight.ready, JSON.stringify(filmPreflight.blockers)).toBe(true);
    await page.reload();
    await page.getByRole('button', { name: 'Dựng', exact: true }).click();
    await page.getByRole('combobox', { name: 'Phạm vi dựng phim' }).selectOption('film');
    await page.getByRole('tab', { name: 'Chuyển cảnh', exact: true }).click();
    await expect(
      page.getByText(/Chuyển cảnh xuyên Cảnh không thuộc M07 \(D-217 P6\)/),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'Mở Cảnh 1 →', exact: true })).toBeVisible();
    const filmRgb = await exportCurrent(f.film.timelineId, 480, 'film');
    for (let i = 0; i < 3; i++)
      expect(Math.abs(filmRgb[1]![i]! - sceneRgb[1]![i]!)).toBeLessThanOrEqual(6);
    const stored = f.h.db.prepare('SELECT result_json FROM studio_transition_verifications').all();
    expect(stored.length).toBeGreaterThan(0);
    expect(
      stored.every(
        (r) => (JSON.parse(String(r.result_json)) as { verified?: boolean }).verified === true,
      ),
    ).toBe(true);
    const final = f.h.store.editorRead({ kind: 'timeline', id: f.sceneId })!.data
      .document as TimelineDocumentV1;
    expect(final.transitions.filter((t) => t.kind === 'audio_crossfade')).toHaveLength(1);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
    await f.close();
  }
});
