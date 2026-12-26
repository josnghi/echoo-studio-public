import path from 'node:path';
import { mkdir } from 'node:fs/promises';
import { test, expect, type Page } from '@playwright/test';
import { filmRenderBrowserFixture } from '../helpers/film-render-browser';
import { renderBarrier } from '../helpers/studio-render';
type Fixture = Awaited<ReturnType<typeof filmRenderBrowserFixture>>;
async function openFilmExport(page: Page, f: Fixture, advance = false) {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(f.origin);
  await page.getByRole('button', { name: 'Mở dự án' }).click();
  await page.getByRole('button', { name: 'Mở nội dung' }).click();
  await page.getByRole('button', { name: 'Dựng phim', exact: true }).click();
  await page.getByRole('button', { name: 'Dựng', exact: true }).click();
  await page.getByRole('combobox', { name: 'Phạm vi dựng phim' }).selectOption('film');
  await page.getByRole('tab', { name: 'Bản dựng', exact: true }).click();
  await page
    .getByRole('combobox', { name: 'Bản Phim', exact: true })
    .selectOption(f.selected.assemblyId);
  await expect(page.locator('.film-scene')).toHaveCount(1);
  if (advance)
    f.edit(f.selected.timelineId, [
      {
        kind: 'addMarker',
        marker: {
          id: 'later_head',
          revision: 1,
          archived: false,
          frame: '0',
          endFrame: null,
          label: 'Later head',
          category: 'review',
        },
      },
    ]);
  await page.getByRole('button', { name: 'Xuất', exact: true }).click();
  const view = page.getByRole('region', { name: 'Xuất Phim', exact: true });
  await expect(view.getByRole('button', { name: 'Kết xuất', exact: true })).not.toHaveAttribute(
    'aria-disabled',
    'true',
  );
  return view;
}
test('FILM export: selected immutable version, parts/mux progress, recorded opens and exact derived audition', async ({
  page,
}) => {
  const f = await filmRenderBrowserFixture(path.resolve('dist-web')),
    partEnter = renderBarrier(),
    partRelease = renderBarrier(),
    finalEnter = renderBarrier(),
    finalRelease = renderBarrier();
  let work: Promise<boolean> | undefined;
  try {
    const view = await openFilmExport(page, f, true);
    f.tools.onRender = async (request) => {
      if (f.tools.requests.length === 1) {
        request.progress(30);
        partEnter.resolve();
        await partRelease.promise;
      }
      if (request.arguments.includes('aac')) {
        request.progress(1);
        finalEnter.resolve();
        await finalRelease.promise;
      }
    };
    await view.getByRole('button', { name: 'Kết xuất', exact: true }).click();
    const ownerId = String(
      f.h.store.editorRead({ kind: 'assembly', id: f.film.assemblyId })!.data.owner_id,
    );
    await expect.poll(() => f.service.list({ ownerId }).length).toBe(1);
    const queued = f.service.list({ ownerId })[0]!;
    expect(queued.assemblyId).toBe(f.selected.assemblyId);
    expect(queued.timelineRevision).toBe(3);
    expect(f.h.store.editorRead({ kind: 'timeline', id: f.selected.timelineId })!.revision).toBe(4);
    work = f.supervisor().processNext();
    await partEnter.promise;
    await expect(view.getByText('Đang dựng phần 1/2', { exact: true })).toBeVisible();
    partRelease.resolve();
    await work;
    await expect(view.getByText('Đang dựng phần 2/2', { exact: true })).toBeVisible();
    await f.supervisor().processNext();
    work = f.supervisor().processNext();
    await finalEnter.promise;
    await expect(view.getByText('Ghép và trộn tiếng', { exact: true })).toBeVisible();
    finalRelease.resolve();
    await work;
    const folder = path.join(f.h.dir, 'film-delivery');
    await mkdir(folder);
    f.h.store.setStudioProjectStorage({
      projectId: f.h.project.projectId,
      mediaOutputFolder: folder,
      autoExportGeneratedMedia: false,
      expectedRevision: 1,
    });
    await view.getByRole('button', { name: 'Thử xuất lại' }).click();
    await expect.poll(() => f.service.list({ ownerId })[0]?.exports[0]?.state).toBe('pending');
    await f.exporter.processNext();
    await expect(view.getByText('Hoàn tất', { exact: true })).toBeVisible();
    await view.getByRole('button', { name: 'Mở tệp', exact: true }).click();
    await expect.poll(() => f.launched.length).toBe(1);
    await view.getByRole('button', { name: 'Mở thư mục', exact: true }).click();
    await expect.poll(() => f.launched.length).toBe(2);
    const completed = f.service.list({ ownerId })[0]!;
    await view.getByRole('button', { name: 'Xem bản kết xuất', exact: true }).click();
    const video = view.getByLabel('Bản kết xuất hoàn chỉnh');
    await expect(video).toHaveAttribute('src', new RegExp(String(completed.assetId) + '$'));
    await video.evaluate(async (element) => {
      await (element as unknown as { play: () => Promise<void> }).play();
    });
    await expect
      .poll(() =>
        video.evaluate((element) => (element as unknown as { currentTime: number }).currentTime),
      )
      .toBeGreaterThan(0.1);
    await video.evaluate((element) => (element as unknown as { pause: () => void }).pause());
    await view.getByRole('button', { name: 'Kết xuất', exact: true }).click();
    await expect.poll(() => f.service.list({ ownerId }).length).toBe(1);
    expect(f.tools.requests).toHaveLength(3);
    const evidence = path.resolve('claude/reports/assets/M07_FILM_EXPORT');
    await mkdir(evidence, { recursive: true });
    await view.screenshot({ path: path.join(evidence, '1280-film-export.png') });
    expect(
      await view.evaluate((el) => {
        const size = el as unknown as { scrollWidth: number; clientWidth: number };
        return size.scrollWidth <= size.clientWidth;
      }),
    ).toBe(true);
    await page.getByRole('button', { name: 'Dựng', exact: true }).click();
    await page.getByRole('tab', { name: 'Bản dựng', exact: true }).click();
    await expect(page.getByRole('combobox', { name: 'Bản Phim', exact: true })).toHaveValue(
      f.selected.assemblyId,
    );
  } finally {
    partRelease.resolve();
    finalRelease.resolve();
    await work;
    await page.close();
    await f.close();
  }
});
test('FILM export: cancel a running part and explicitly retry only unfinished work', async ({
  page,
}) => {
  const f = await filmRenderBrowserFixture(path.resolve('dist-web')),
    entered = renderBarrier(),
    release = renderBarrier();
  let work: Promise<boolean> | undefined;
  try {
    const view = await openFilmExport(page, f);
    f.tools.onRender = async (request) => {
      if (f.tools.requests.length === 1) {
        request.progress(30);
        entered.resolve();
        await release.promise;
      }
    };
    await view.getByRole('button', { name: 'Kết xuất', exact: true }).click();
    const ownerId = String(
      f.h.store.editorRead({ kind: 'assembly', id: f.film.assemblyId })!.data.owner_id,
    );
    await expect.poll(() => f.service.list({ ownerId }).length).toBe(1);
    work = f.supervisor().processNext();
    await entered.promise;
    await view.getByRole('button', { name: 'Hủy', exact: true }).click();
    await expect(view.getByText('Đã hủy', { exact: true })).toBeVisible();
    release.resolve();
    await work;
    expect(f.service.list({ ownerId })[0]!.assetId).toBeNull();
    await view.getByRole('button', { name: 'Thử kết xuất lại' }).click();
    await expect.poll(() => f.service.list({ ownerId })[0]?.state).toBe('queued');
    for (let i = 0; i < 3; i++) expect(await f.supervisor().processNext()).toBe(true);
    await expect(view.getByRole('button', { name: 'Xem bản kết xuất', exact: true })).toBeVisible();
    expect(f.tools.requests).toHaveLength(4);
    expect(f.service.list({ ownerId })[0]!.state).toBe('completed');
  } finally {
    release.resolve();
    await work;
    await page.close();
    await f.close();
  }
});
