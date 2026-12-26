import { mkdtemp, readdir, rm, utimes, writeFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, expect, it } from 'vitest';
import { PreviewStripCache } from '../../packages/adapters/src/preview-strip-cache';
const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
const key = (c: string) => `${c.repeat(64)}-${'d'.repeat(64)}-8`;
const meta = { tileWidth: 68, tileHeight: 120, tiles: [{ frameIndex: 0, pts: '0' }] };
it('publishes complete pairs under the runtime root and refuses names and incomplete pairs', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'echoo-strip-'));
  roots.push(root);
  const runtime = path.join(root, 'runtime'),
    cache = new PreviewStripCache(runtime);
  await cache.write(key('a'), meta, new Uint8Array([255, 216, 255, 217]));
  expect(await cache.read(key('a'))).toEqual(meta);
  expect(Array.from((await cache.image(key('a') + '.jpg'))!)).toEqual([255, 216, 255, 217]);
  for (const name of ['../a.jpg', key('a') + '.jpg/..', key('a') + '.JPG', '%2e%2e', 'x.jpg'])
    expect(await cache.image(name)).toBeNull();
  expect(await readdir(root)).toEqual(['runtime']);
  const directory = path.join(runtime, 'media-cache', 'strip-v1');
  expect((await readdir(directory)).sort()).toEqual([key('a') + '.jpg', key('a') + '.json']);
  await writeFile(path.join(directory, key('b') + '.jpg'), new Uint8Array([1]));
  expect(await cache.read(key('b'))).toBeNull();
  await writeFile(path.join(directory, key('a') + '.json'), '{"tiles":[]}');
  expect(await cache.read(key('a'))).toBeNull();
  await expect(cache.write('../x', meta, new Uint8Array([1]))).rejects.toThrow(
    'PREVIEW_STRIP_INVALID',
  );
});
it('evicts the oldest image and sidecar when the cache reaches its cap', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'echoo-strip-'));
  roots.push(root);
  const cache = new PreviewStripCache(root, 6);
  await cache.write(key('a'), meta, new Uint8Array(4));
  await utimes(
    path.join(root, 'media-cache', 'strip-v1', key('a') + '.jpg'),
    new Date(0),
    new Date(0),
  );
  await cache.write(key('b'), meta, new Uint8Array(4));
  expect(await cache.read(key('a'))).toBeNull();
  expect(await cache.read(key('b'))).toEqual(meta);
  expect(
    await readFile(path.join(root, 'media-cache', 'strip-v1', key('b') + '.json'), 'utf8'),
  ).toBe(JSON.stringify(meta));
});

it('serializes concurrent publications so eviction cannot race another writer', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'echoo-strip-'));
  roots.push(root);
  const cache = new PreviewStripCache(root, 6);
  await Promise.all([
    cache.write(key('a'), meta, new Uint8Array(4)),
    cache.write(key('b'), meta, new Uint8Array(4)),
  ]);
  expect(await cache.read(key('a'))).toBeNull();
  expect(await cache.read(key('b'))).toEqual(meta);
  expect((await readdir(path.join(root, 'media-cache', 'strip-v1'))).sort()).toEqual([
    key('b') + '.jpg',
    key('b') + '.json',
  ]);
});
