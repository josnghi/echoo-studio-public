import { describe, expect, it, vi } from 'vitest';
import { StudioMediaService } from '../../packages/application/src/media-tooling';
import { previewStripPlan, PreviewStrips } from '../../packages/application/src/preview-strips';
import { FakeMediaTooling } from '../helpers/media-tooling';
import type { PreviewStripMetadata } from '../../packages/contracts/src/preview-strip';

function fixture(stored = true) {
  const tooling = new FakeMediaTooling();
  const render = vi.fn(async () => new Uint8Array([255, 216, 255, 217]));
  const port = Object.assign(tooling, { renderPreviewStrip: render });
  const metadata = new Map<string, PreviewStripMetadata>();
  const queue = new PreviewStrips({
    read: async (k) => metadata.get(k) ?? null,
    write: async (k, value) => {
      metadata.set(k, value);
    },
    image: async () => null,
  });
  let directory: string | null = 'D:\\Tools\\ffmpeg\\bin';
  let digest = 'a'.repeat(64);
  const asset = {
    sha256: 'a'.repeat(64),
    mimeType: 'video/mp4',
    projectId: 'project_1',
    internalRelativePath: 'take.mp4',
  };
  const close = vi.fn(async () => undefined);
  const files = {
    openManagedAsset: vi.fn(async () => ({
      size: 4,
      modifiedMs: 0,
      stream: () => {
        throw new Error('not used');
      },
      sha256: async () => digest,
      close,
    })),
    managedAssetPath: async () => 'D:\\Assets\\take.mp4',
  };
  const service = new StudioMediaService(
    { ffmpegBinDirectory: () => directory },
    port,
    { getAssetStorage: (id) => (id === 'asset_1' ? asset : null) },
    files,
    stored
      ? {
          editorGeneratedSourceForAsset: () => ({
            sourceId: 'source_1',
            sha256: asset.sha256,
            probes: [tooling.next().probe!],
          }),
          editorRead: () => ({
            id: 'source_1',
            kind: 'source',
            revision: 1,
            archived: false,
            data: { probes: [tooling.next().probe!] },
          }),
        }
      : {},
    queue,
  );
  return {
    service,
    tooling,
    render,
    metadata,
    files,
    close,
    setDirectory: (v: string | null) => {
      directory = v;
    },
    changeBytes: () => {
      digest = 'b'.repeat(64);
    },
  };
}
describe('preview-strip service', () => {
  it('answers pending then ready for verified sources without durable writes', async () => {
    const f = fixture();
    const first = await f.service.previewStrip({ assetId: 'asset_1' });
    expect(first.status).toBe('pending');
    await vi.waitFor(() => expect(f.metadata.size).toBe(1));
    const hit = await f.service.previewStrip({ assetId: 'asset_1' });
    expect(hit.status).toBe('ready');
    expect(hit.imagePath).toMatch(/^\/__echoo\/ui\/preview-strips\/[0-9a-f-]+-8\.jpg$/u);
    expect(f.render).toHaveBeenCalledTimes(1);
    expect(f.render.mock.calls[0]).toHaveLength(3);
    expect(f.close).toHaveBeenCalled();
    expect(JSON.stringify(hit)).not.toContain('D:');
  });
  it('refuses unready, unsupported, changed bytes and invalid input with no extraction', async () => {
    const absent = fixture();
    absent.setDirectory(null);
    expect(await absent.service.previewStrip({ assetId: 'asset_1' })).toMatchObject({
      status: 'unavailable',
      reason: 'tooling_not_ready',
    });
    const unsupported = fixture();
    unsupported.tooling.next = () => unsupported.tooling.recorded('vfr');
    expect(await unsupported.service.previewStrip({ assetId: 'asset_1' })).toMatchObject({
      status: 'unavailable',
      reason: 'unsupported_source',
    });
    const changed = fixture();
    changed.changeBytes();
    expect((await changed.service.previewStrip({ assetId: 'asset_1' })).status).toBe('pending');
    await vi.waitFor(() => expect(changed.close).toHaveBeenCalled());
    await vi.waitFor(async () =>
      expect(await changed.service.previewStrip({ assetId: 'asset_1' })).toMatchObject({
        status: 'unavailable',
        reason: 'failed',
      }),
    );
    for (const f of [absent, unsupported, changed]) expect(f.render).not.toHaveBeenCalled();
    await expect(
      changed.service.previewStrip({ assetId: 'asset_1', path: 'D:\\x' }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });
});

it('PO M1: no verification, source hashing or spawning on a hit or three pending polls', async () => {
  const f = fixture(true);
  let done!: () => void;
  f.render.mockImplementation(
    () =>
      new Promise((resolve) => {
        done = () => resolve(new Uint8Array([255, 216, 255, 217]));
      }),
  );
  expect((await f.service.previewStrip({ assetId: 'asset_1' })).status).toBe('pending');
  await vi.waitFor(() => expect(f.render).toHaveBeenCalledTimes(1));
  const calls = f.tooling.calls.length,
    reads = f.files.openManagedAsset.mock.calls.length;
  for (let i = 0; i < 3; i++)
    expect((await f.service.previewStrip({ assetId: 'asset_1' })).status).toBe('pending');
  expect(f.tooling.calls).toHaveLength(calls);
  expect(f.files.openManagedAsset).toHaveBeenCalledTimes(reads);
  done();
  await vi.waitFor(() => expect(f.metadata.size).toBe(1));
  for (let i = 0; i < 20; i++)
    expect((await f.service.previewStrip({ assetId: 'asset_1' })).status).toBe('ready');
  expect(f.tooling.calls).toHaveLength(calls);
  expect(f.files.openManagedAsset).toHaveBeenCalledTimes(reads);
});

it('serves an existing disk hit after restart without checking an uncached tool identity', async () => {
  const f = fixture();
  const p = f.tooling.recorded('cfr').probe!;
  const plan = previewStripPlan(p)!;
  f.metadata.set('a'.repeat(64) + '-' + p.profileDigest + '-' + String(plan.tiles.length), plan);
  expect((await f.service.previewStrip({ assetId: 'asset_1' })).status).toBe('ready');
  expect(f.tooling.calls).toEqual([]);
  expect(f.files.openManagedAsset).not.toHaveBeenCalled();
  expect(f.render).not.toHaveBeenCalled();
});

it('requires normal registration before keying a new source and does not transiently probe it', async () => {
  const f = fixture(false);
  expect(await f.service.previewStrip({ assetId: 'asset_1' })).toMatchObject({
    status: 'unavailable',
    reason: 'unsupported_source',
  });
  expect(f.tooling.calls).toEqual([]);
  expect(f.files.openManagedAsset).not.toHaveBeenCalled();
});
