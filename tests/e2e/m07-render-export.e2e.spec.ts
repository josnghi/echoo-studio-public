import path from 'node:path';
import { mkdir, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { test, expect } from '@playwright/test';
import { renderBrowserFixture } from '../helpers/render-browser';
import { renderBarrier } from '../helpers/studio-render';

test('offline Xuất: pinned muxed progress, failed delivery retry and recorded open at laptop width', async ({
  page,
}) => {
  const f = await renderBrowserFixture(path.resolve('dist-web'));
  const entered = renderBarrier(),
    release = renderBarrier();
  let work: Promise<boolean> | undefined;
  try {
    page.on('response', async (response) => {
      if (response.status() >= 400 && response.url().includes('/__echoo/')) {
        const body = await response.json().catch(() => ({}));
        console.log(
          'M07_RENDER_HTTP_ERROR',
          JSON.stringify({
            route: new URL(response.url()).pathname,
            status: response.status(),
            code: (body as { error?: { code?: string } }).error?.code,
          }),
        );
      }
    });
    f.tools.onRender = async (request) => {
      request.progress(30);
      entered.resolve();
      await release.promise;
    };
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(f.origin);
    await page.getByRole('button', { name: 'Mở dự án' }).click();
    await page.getByRole('button', { name: 'Mở nội dung' }).click();
    await page.getByRole('button', { name: 'Dựng phim', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Xuất', exact: true })).not.toHaveAttribute(
      'aria-disabled',
      'true',
    );
    await page.getByRole('button', { name: 'Xuất', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Xuất bản dựng' })).toBeVisible();
    await page.getByRole('button', { name: 'Kết xuất', exact: true }).click();
    const exportView = page.getByRole('region', { name: 'Xuất bản dựng', exact: true });
    await expect(exportView.getByText('Đang chờ', { exact: true })).toBeVisible();
    work = f.supervisor().processNext();
    await entered.promise;
    await expect(page.getByRole('progressbar')).toHaveAttribute('value', '30');
    release.resolve();
    await work;
    await expect(exportView.getByText('Xuất tệp lỗi', { exact: true })).toBeVisible();
    const folder = path.join(f.h.dir, 'delivery');
    await mkdir(folder);
    f.h.store.setStudioProjectStorage({
      projectId: f.h.project.projectId,
      mediaOutputFolder: folder,
      autoExportGeneratedMedia: false,
      expectedRevision: 1,
    });
    await page.getByRole('button', { name: 'Thử xuất lại' }).click();
    await expect
      .poll(() => f.service.list({ ownerId: 'owner' })[0]?.exports[0]?.state)
      .toBe('pending');
    await f.exporter.processNext();
    await expect(exportView.getByText('Hoàn tất', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Mở tệp', exact: true }).click();
    await expect.poll(() => f.launched.length).toBe(1);
    await page.getByRole('button', { name: 'Mở thư mục', exact: true }).click();
    await expect.poll(() => f.launched.length).toBe(2);
    const complete = f.service.list({ ownerId: 'owner' })[0]!,
      exported = f.port.getRenderExport(complete.exports[0]!.id)!;
    expect(
      createHash('sha256')
        .update(await readFile(path.join(folder, exported.relativePath)))
        .digest('hex'),
    ).toBe(exported.expectedSha256);
    expect(f.tools.renderCalls).toBe(1);
    expect(f.h.db.prepare('SELECT COUNT(*) n FROM studio_render_attempts').get()).toEqual({ n: 1 });
    expect(
      await page.locator('.render-export').evaluate((element) => {
        const size = element as unknown as { scrollWidth: number; clientWidth: number };
        return size.scrollWidth <= size.clientWidth;
      }),
    ).toBe(true);
    const evidence = path.resolve('claude/reports/assets/M07_RENDER_EXPORT');
    await mkdir(evidence, { recursive: true });
    await page
      .locator('.render-export')
      .screenshot({ path: path.join(evidence, '1280-export.png') });
    console.log(
      'M07_RENDER_E2E',
      JSON.stringify({
        viewport: 1280,
        renderCalls: 1,
        opens: f.launched.length,
        hashVerified: true,
      }),
    );
  } finally {
    release.resolve();
    await work;
    await page.close();
    await f.close();
  }
});
