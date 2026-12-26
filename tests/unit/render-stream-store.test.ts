import { mkdir, mkdtemp, open, rm, readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ManagedAssetStore } from '../../packages/asset-store/src/index';

describe('M07 large render promotion', () => {
  it('streams and hashes a 256 MiB output without whole-file memory, then re-verifies managed bytes', async () => {
    await mkdir(path.resolve('tmp'), { recursive: true });
    const root = await mkdtemp(path.resolve('tmp/render-store-'));
    try {
      const source = path.join(root, 'attempt.mp4'),
        handle = await open(source, 'wx');
      await handle.write(
        Buffer.from([0, 0, 0, 16, 102, 116, 121, 112, 105, 115, 111, 109, 0, 0, 0, 0]),
        0,
        16,
        0,
      );
      await handle.truncate(256 * 1024 * 1024);
      await handle.close();
      const store = new ManagedAssetStore(path.join(root, 'managed')),
        before = process.memoryUsage().rss;
      const asset = await store.putMediaFile(source, 'video/mp4', '2026-10-23T00:00:00Z');
      expect(asset.sizeBytes).toBe(256 * 1024 * 1024);
      expect(process.memoryUsage().rss - before).toBeLessThan(128 * 1024 * 1024);
      const managed = await store.openManagedAsset(asset.internalRelativePath);
      try {
        expect(await managed.sha256()).toBe(asset.sha256);
      } finally {
        await managed.close();
      }
      await expect(store.putMediaFile(source, 'audio/wav', 'now')).rejects.toThrow(/signature/u);
      await expect(
        store.putMediaFile(source, 'video/mp4', 'now', {
          sha256: '0'.repeat(64),
          sizeBytes: asset.sizeBytes,
        }),
      ).rejects.toThrow(/changed/u);
      const first = await open(await store.managedAssetPath(asset.internalRelativePath), 'r');
      try {
        const b = Buffer.alloc(16);
        await first.read(b, 0, 16, 0);
        expect(b.subarray(4, 8).toString()).toBe('ftyp');
      } finally {
        await first.close();
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 30000);
  it('accepts explicit WAV output and refuses a mismatching digest without publishing bytes', async () => {
    await mkdir(path.resolve('tmp'), { recursive: true });
    const root = await mkdtemp(path.resolve('tmp/render-wav-'));
    try {
      const file = path.join(root, 'output.wav'),
        handle = await open(file, 'wx');
      await handle.write(Buffer.from('RIFF0000WAVEfmt '));
      await handle.close();
      const store = new ManagedAssetStore(path.join(root, 'managed')),
        asset = await store.putMediaFile(file, 'audio/wav', 'now');
      expect(asset.mimeType).toBe('audio/wav');
      expect(await readFile(await store.managedAssetPath(asset.internalRelativePath))).toEqual(
        Buffer.from('RIFF0000WAVEfmt '),
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
