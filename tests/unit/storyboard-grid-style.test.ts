import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
it('storyboard density is responsive and frames use contain without cropping', () => {
  const css = readFileSync('apps/studio-web/src/styles.css', 'utf8');
  expect(/\.board-frame > img \{[^}]+\}/u.exec(css)?.[0]).toContain('object-fit: contain');
  expect(css).toContain('grid-template-columns: minmax(0, 1fr)');
  for (const columns of [2, 3, 4, 5, 6])
    expect(css).toContain('repeat(' + String(columns) + ', minmax(0, 1fr))');
  expect(css).toContain('.board-size-control > button:focus-visible');
});
