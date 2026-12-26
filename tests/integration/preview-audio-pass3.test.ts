import { createHash, randomUUID } from 'node:crypto';
import { mkdir, writeFile, readFile, readdir, stat, rename, utimes } from 'node:fs/promises';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { ManagedAssetStore } from '../../packages/asset-store/src/index';
import { PreviewAudioCache } from '../../packages/adapters/src/preview-audio-cache';
import { editorSha256 } from '../../packages/domain/src/editor-canonical';

describe('P-A2 shared D-206 verification and parallel publication', () => {
  it('hashes every cold byte, coalesces identical verification, shares across consumers and invalidates changed identity/digest', async () => {
    const root = path.resolve('tmp/gate-p-recovery/pass3-d206-' + randomUUID());
    await mkdir(root, { recursive: true });
    const store = new ManagedAssetStore(root),
      bytes = Buffer.alloc(2 * 1024 * 1024 + 123, 37),
      file = path.join(root, 'input.wav');
    await writeFile(file, bytes);
    const expected = createHash('sha256').update(bytes).digest('hex');
    expect(store.verificationMetrics.hashes).toBe(0);
    const first = await store.openManagedAsset('input.wav'),
      second = await store.openManagedAsset('input.wav');
    expect(first.absolutePath).toBe(file);
    expect(
      await Promise.all([first.verifySha256(expected), second.verifySha256(expected)]),
    ).toEqual([true, true]);
    expect(store.verificationMetrics).toEqual({ hashes: 1, bytesHashed: bytes.length });
    await first.close();
    await second.close();
    const next = await store.openManagedAsset('input.wav');
    expect(await next.verifySha256(expected)).toBe(true);
    expect(store.verificationMetrics.hashes).toBe(1);
    await next.close();
    const old = await stat(file),
      replacement = path.join(root, 'replacement.wav');
    const bad = Buffer.from(bytes);
    bad[bad.length - 1] = 99;
    await writeFile(replacement, bad);
    await utimes(replacement, old.atime, old.mtime);
    await rename(replacement, file);
    const changed = await store.openManagedAsset('input.wav');
    expect(await changed.verifySha256(expected)).toBe(false);
    expect(store.verificationMetrics.hashes).toBe(2);
    await changed.close();
    await writeFile(file, bytes);
    const restored = await store.openManagedAsset('input.wav');
    expect(await restored.verifySha256(expected)).toBe(true);
    await restored.close();
    const wrong = await store.openManagedAsset('input.wav');
    expect(await wrong.verifySha256('0'.repeat(64))).toBe(false);
    await wrong.close();
    const fresh = new ManagedAssetStore(root),
      restarted = await fresh.openManagedAsset('input.wav');
    expect(await restarted.verifySha256(expected)).toBe(true);
    expect(fresh.verificationMetrics.bytesHashed).toBe(bytes.length);
    await restarted.close();
  });
  it('keeps parallel cache reservations under the exact cap and leaves no temporary files', async () => {
    const cache = new PreviewAudioCache(
        path.resolve('tmp/gate-p-recovery/pass3-parallel-' + randomUUID()),
        400,
      ),
      signal = new AbortController().signal;
    const bytes = new Uint8Array(100);
    await Promise.all(
      Array.from({ length: 4 }, (_, i) => cache.get(editorSha256(i), signal, async () => bytes)),
    );
    expect(cache.metrics.diskBytes).toBe(400);
    expect(cache.metrics.peakActive).toBe(4);
    const files = await readdir(cache.rootDir);
    expect(files).toHaveLength(4);
    expect(files.some((n) => n.endsWith('.tmp'))).toBe(false);
    const totals = await Promise.all(
      files.map(async (f) => (await stat(path.join(cache.rootDir, f))).size),
    );
    expect(totals.reduce((a, b) => a + b, 0)).toBe(400);
    await cache.get(editorSha256(5), signal, async () => bytes);
    expect(cache.metrics.diskBytes).toBe(400);
    await expect(
      new PreviewAudioCache(path.resolve('tmp/gate-p-recovery/pass3-cap-' + randomUUID()), 99).get(
        editorSha256('oversize'),
        signal,
        async () => bytes,
      ),
    ).rejects.toMatchObject({ code: 'PREVIEW_AUDIO_CACHE_FULL' });
    expect((await readdir(cache.rootDir)).some((n) => n.endsWith('.tmp'))).toBe(false);
    expect((await readFile(path.join(cache.rootDir, editorSha256(5) + '.wav'))).length).toBe(100);
  });
});
