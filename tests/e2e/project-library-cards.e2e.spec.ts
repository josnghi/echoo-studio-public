import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from '@playwright/test';

// Owned offline layout fixture mirrors the card DOM covered by App.test.tsx, using product CSS.
// Intrinsic width/height and native controls must never influence the grid tracks.
for (const size of ['S', 'M', 'L'] as const) {
  test(
    'project library media stays uniform at desktop and narrow widths at ' + size,
    async ({ page }) => {
      await page.route('**/*', (route) => route.abort());
      const css = readFileSync(path.resolve('apps/studio-web/src/styles.css'), 'utf8');
      const image =
        'data:image/svg+xml,' +
        encodeURIComponent(
          '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300"></svg>',
        );
      const dimensions = [
        [300, 300],
        [1080, 1920],
        [1920, 1080],
        [1080, 1080],
      ];
      const cards = dimensions.map(([width, height], index) => {
        const media =
          index === 0
            ? createElement('img', { src: image, alt: 'Image' })
            : createElement('video', {
                width,
                height,
                controls: true,
                preload: 'none',
                'aria-label': 'Video ' + String(index),
              });
        return (
          '<article class="library-asset">' +
          renderToStaticMarkup(
            createElement('div', { className: 'library-media-preview' }, media),
          ) +
          '<div><strong>' +
          'Long-filename-'.repeat(30) +
          '</strong><small>' +
          'Metadata'.repeat(60) +
          '</small></div></article>'
        );
      });
      await page.setContent(
        '<style>' +
          css +
          '</style><main style="padding:16px"><section class="project-library library-size-' +
          size +
          '"><div class="library-grid">' +
          cards.join('') +
          '</div></section></main>',
      );
      for (const width of [1440, 1280, 900, 600, 375, 320]) {
        await page.setViewportSize({ width, height: 900 });
        const measurements = () =>
          page.locator('.library-media-preview').evaluateAll((nodes) =>
            nodes.map((node) => {
              const box = (
                node as unknown as { getBoundingClientRect(): { width: number; height: number } }
              ).getBoundingClientRect();
              return { width: box.width, height: box.height };
            }),
          );
        const before = await measurements();
        const columns =
          width >= 1440
            ? { S: 8, M: 6, L: 4 }
            : width >= 1280
              ? { S: 7, M: 5, L: 3 }
              : width >= 900
                ? { S: 6, M: 4, L: 3 }
                : width >= 600
                  ? { S: 2, M: 2, L: 2 }
                  : { S: 1, M: 1, L: 1 };
        await expect(page.locator('.library-grid')).toHaveCSS(
          'grid-template-columns',
          new RegExp('^' + '[0-9.]+px ?'.repeat(columns[size]) + '$'),
        );
        await expect(page.locator('.library-asset strong').first()).toHaveCSS(
          'white-space',
          'normal',
        );
        await expect(page.locator('.library-asset strong').first()).toHaveCSS(
          'overflow-wrap',
          'anywhere',
        );
        await expect(page.locator('.library-asset strong').first()).toHaveCSS(
          'text-overflow',
          'clip',
        );
        for (const frame of before) {
          expect(Math.abs(frame.width - before[0]!.width)).toBeLessThan(1);
          expect(Math.abs(frame.width - frame.height)).toBeLessThan(1);
        }
        expect(
          await page.evaluate(() => {
            const surface = globalThis as unknown as {
              document: { documentElement: { scrollWidth: number } };
              innerWidth: number;
            };
            return surface.document.documentElement.scrollWidth <= surface.innerWidth;
          }),
        ).toBe(true);
        for (const video of await page.locator('video').all()) {
          await video.dispatchEvent('play');
          await video.evaluate((node) => {
            const player = node as unknown as { controls: boolean };
            player.controls = false;
            player.controls = true;
          });
        }
        expect(await measurements()).toEqual(before);
        const styles = await page
          .locator('.library-media-preview > video')
          .first()
          .evaluate((node) => {
            const style = (
              globalThis as unknown as {
                getComputedStyle(element: unknown): { objectFit: string; display: string };
              }
            ).getComputedStyle(node);
            return { objectFit: style.objectFit, display: style.display };
          });
        expect(styles).toEqual({ objectFit: 'contain', display: 'block' });
      }
    },
  );
}
