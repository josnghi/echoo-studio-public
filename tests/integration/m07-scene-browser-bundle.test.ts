import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { builtinModules } from 'node:module';
import { expect, it } from 'vitest';

it('bundles all Scene builders for the browser without external, Node or private runtime code', async () => {
  const { build } = await import('vite');
  const root = path.resolve(tmpdir()),
    dir = mkdtempSync(path.join(root, 'echoo-scene-bundle-'));
  const resolved = path.resolve(dir);
  if (
    !resolved.startsWith(root + path.sep) ||
    !path.basename(resolved).startsWith('echoo-scene-bundle-')
  )
    throw new Error('Unexpected bundle cleanup directory');
  let checked = 0;
  try {
    await build({
      configFile: false,
      publicDir: false,
      logLevel: 'silent',
      build: {
        outDir: dir,
        emptyOutDir: true,
        lib: {
          entry: path.resolve('apps/studio-web/src/scene-model.ts'),
          formats: ['es'],
          fileName: 'scene-model',
        },
      },
      plugins: [
        {
          name: 'scene-browser-proof',
          generateBundle(_options, bundle) {
            for (const chunk of Object.values(bundle))
              if (chunk.type === 'chunk') {
                checked++;
                expect(chunk.imports).toEqual([]);
                expect(chunk.dynamicImports).toEqual([]);
                for (const id of Object.keys(chunk.modules)) {
                  expect(id.startsWith('node:')).toBe(false);
                  expect(builtinModules.includes(id)).toBe(false);
                }
                for (const term of [
                  'node:',
                  '__vite-browser-external',
                  'serviceToken',
                  'StdioServerTransport',
                  'control-plane.discovery.json',
                ])
                  expect(chunk.code).not.toContain(term);
              }
          },
        },
      ],
    });
    expect(checked).toBeGreaterThan(0);
  } finally {
    rmSync(resolved, { recursive: true, force: true });
  }
});
