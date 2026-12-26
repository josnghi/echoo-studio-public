import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
const css = readFileSync(path.resolve('apps/studio-web/src/styles.css'), 'utf8');
async function board(page: Page, surface: string, size: string) {
  await page.setContent(
    '<style>' +
      css +
      '</style><section class="' +
      surface +
      ' board-size-' +
      size +
      '"><div class="board-grid">' +
      Array.from(
        { length: 16 },
        () =>
          '<article class="board-card create-scene"><button class="board-card-target create-scene-row"><span class="board-frame" style="aspect-ratio: 9 / 16"><img src="data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%229%22 height=%2216%22/%3E"></span><span class="board-card-line"><span>01 · </span><span class="board-card-description">A very long description that must fit inside the smallest shot card without overflowing or overlapping the duration</span><span> · 8s</span></span><span class="board-card-status">Chưa sẵn sàng · A long reason that remains inside its card</span></button><label class="board-pick-target board-card-pick"><input class="board-pick" type="checkbox"></label></article>',
      ).join('') +
      '</div></section>',
  );
}
test('S, M and L produce the new column densities', async ({ page }) => {
  for (const surface of ['storyboard-board', 'production-board']) {
    for (const [width, counts] of [
      [1280, [7, 5, 3]],
      [1440, [8, 6, 4]],
      [900, [6, 4, 3]],
      [390, [1, 1, 1]],
    ] as const) {
      await page.setViewportSize({ width, height: 900 });
      for (const [index, size] of ['S', 'M', 'L'].entries()) {
        await board(page, surface, size);
        expect(
          await page.locator('.board-grid').evaluate(
            (element) =>
              (
                globalThis as unknown as {
                  getComputedStyle: (element: unknown) => {
                    gridTemplateColumns: string;
                    objectFit: string;
                    overflow: string;
                    textOverflow: string;
                    whiteSpace: string;
                  };
                }
              )
                .getComputedStyle(element)
                .gridTemplateColumns.split(' ').length,
          ),
        ).toBe(counts[index]);
        expect(
          await page
            .locator('.board-frame img')
            .first()
            .evaluate(
              (element) =>
                (
                  globalThis as unknown as {
                    getComputedStyle: (element: unknown) => {
                      gridTemplateColumns: string;
                      objectFit: string;
                      overflow: string;
                      textOverflow: string;
                      whiteSpace: string;
                    };
                  }
                ).getComputedStyle(element).objectFit,
            ),
        ).toBe('contain');
        expect(await page.locator('.board-pick-target').first().boundingBox()).toMatchObject({
          width: 44,
          height: 44,
        });
      }
    }
  }
});
test('long descriptions ellipsize on small cards', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  for (const surface of ['storyboard-board', 'production-board']) {
    await board(page, surface, 'S');
    const description = page.locator('.board-card-description').first();
    expect(
      await description.evaluate((element) => ({
        overflow: (
          globalThis as unknown as {
            getComputedStyle: (element: unknown) => {
              gridTemplateColumns: string;
              objectFit: string;
              overflow: string;
              textOverflow: string;
              whiteSpace: string;
            };
          }
        ).getComputedStyle(element).overflow,
        textOverflow: (
          globalThis as unknown as {
            getComputedStyle: (element: unknown) => {
              gridTemplateColumns: string;
              objectFit: string;
              overflow: string;
              textOverflow: string;
              whiteSpace: string;
            };
          }
        ).getComputedStyle(element).textOverflow,
        whiteSpace: (
          globalThis as unknown as {
            getComputedStyle: (element: unknown) => {
              gridTemplateColumns: string;
              objectFit: string;
              overflow: string;
              textOverflow: string;
              whiteSpace: string;
            };
          }
        ).getComputedStyle(element).whiteSpace,
        truncated:
          (element as unknown as { scrollWidth: number }).scrollWidth >
          (element as unknown as { clientWidth: number }).clientWidth,
      })),
    ).toEqual({
      overflow: 'hidden',
      textOverflow: 'ellipsis',
      whiteSpace: 'nowrap',
      truncated: true,
    });
    const card = await page.locator('.board-card').first().boundingBox();
    const line = await page.locator('.board-card-line').first().boundingBox();
    expect(line!.width).toBeLessThanOrEqual(card!.width);
  }
});
