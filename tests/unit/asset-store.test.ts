import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ManagedAssetStore } from '../../packages/asset-store/src/index';

describe('managed asset store', () => {
  const roots: string[] = [];
  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  it('hashes synthetic artifacts and contains paths under the managed root', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'echoo-assets-'));
    roots.push(root);
    const store = new ManagedAssetStore(root);
    const asset = await store.putSyntheticJson({ deterministic: true }, '2026-08-21T00:00:00.000Z');
    expect(asset.sha256).toMatch(/^[a-f0-9]{64}$/u);
    expect(existsSync(store.resolveInternal(asset.internalRelativePath))).toBe(true);
    expect(() => store.resolveInternal('../outside.json')).toThrow(/Unsafe|escapes/u);
    expect(() => store.resolveInternal(path.resolve(root, 'absolute.json'))).toThrow(/Unsafe/u);
  });

  it('rejects an escaping intended path before creating an outside directory or file', async () => {
    const container = mkdtempSync(path.join(tmpdir(), 'echoo-assets-containment-'));
    roots.push(container);
    const managedRoot = path.join(container, 'managed');
    const escapedRoot = path.join(container, 'escaped');
    const store = new ManagedAssetStore(managedRoot, {
      relativePathFactory: () => path.join('..', 'escaped', 'artifact.json'),
    });

    await expect(
      store.putSyntheticJson({ deterministic: true }, '2026-08-21T00:00:00.000Z'),
    ).rejects.toThrow(/Unsafe|escapes/u);
    expect(existsSync(escapedRoot)).toBe(false);
  });

  it.each([
    ['video/mp4', Buffer.from([0, 0, 0, 20, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d])],
    ['video/webm', Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81])],
  ] as const)('accepts magic-verified external %s bytes', async (mimeType, bytes) => {
    const root = mkdtempSync(path.join(tmpdir(), 'echoo-external-video-'));
    roots.push(root);
    const stored = await new ManagedAssetStore(root).putExternalMediaBytes(
      bytes,
      mimeType,
      '2026-09-21T00:00:00.000Z',
    );

    expect(stored).toMatchObject({ mimeType, sizeBytes: bytes.byteLength });
    expect(stored.sha256).toMatch(/^[a-f0-9]{64}$/u);
    expect(existsSync(path.join(root, stored.internalRelativePath))).toBe(true);
  });

  it('refuses unsupported video declarations and MIME/signature mismatches', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'echoo-external-video-refusal-'));
    roots.push(root);
    const store = new ManagedAssetStore(root);
    const mp4 = Buffer.from([0, 0, 0, 20, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);

    await expect(
      store.putExternalMediaBytes(mp4, 'video/quicktime', '2026-09-21T00:00:00.000Z'),
    ).rejects.toThrow(/declaration does not match/u);
    await expect(
      store.putExternalMediaBytes(mp4, 'video/webm', '2026-09-21T00:00:00.000Z'),
    ).rejects.toThrow(/declaration does not match/u);
  });
});
