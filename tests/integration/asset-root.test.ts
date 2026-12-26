import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createRuntime, DEFAULT_ASSET_DIRECTORY } from '../../apps/control-plane/src/runtime';
import { kocFixture } from '../../packages/testkit/src/index';

/**
 * `assets.internal_relative_path` is stored relative to the managed asset root, so the root's name
 * is a durable compatibility surface rather than an implementation detail. M02a briefly renamed it
 * from `m01-assets` to `m02a-assets`, which would have orphaned every asset row written by M01.
 *
 * The ordinary runtime helper always passes an explicit `assetRoot`, so it never exercised the
 * default and the rename went unnoticed. These tests deliberately use the default.
 */
describe('managed asset root compatibility', () => {
  const cleanups: Array<() => void> = [];
  afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
  });

  function temporaryStateRoot(): string {
    const root = mkdtempSync(path.join(tmpdir(), 'echoo-asset-root-'));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    return path.join(root, 'state');
  }

  const runtimeOptions = {
    adapter: { stepDelayMilliseconds: 1 },
    worker: { leaseMilliseconds: 1_000, pollMilliseconds: 5 },
  };

  it('keeps the M01 asset directory as the default', async () => {
    const stateRoot = temporaryStateRoot();
    const runtime = createRuntime({ stateRoot, ...runtimeOptions });
    try {
      expect(DEFAULT_ASSET_DIRECTORY).toBe('m01-assets');
      expect(existsSync(path.join(stateRoot, 'm01-assets'))).toBe(true);
      expect(
        existsSync(path.join(stateRoot, 'm02a-assets')),
        'a renamed asset root would orphan every M01 asset row',
      ).toBe(false);
    } finally {
      await runtime.close();
    }
  });

  it('resolves an asset written by an earlier runtime after reconstruction over the same state root', async () => {
    const stateRoot = temporaryStateRoot();

    const first = createRuntime({ stateRoot, ...runtimeOptions });
    const project = await first.application.projectsCreate('Asset root compatibility');
    const job = await first.application.fakeJobsEnqueue(kocFixture(project.id, 'success'));
    await first.worker.processOne();
    const completed = await first.application.jobsGetStatus(job.id);
    expect(completed).toMatchObject({ state: 'succeeded' });
    const assetId = completed?.assetIds[0];
    expect(assetId).toBeDefined();
    await first.close();

    const assetRoot = path.join(stateRoot, DEFAULT_ASSET_DIRECTORY);
    expect(
      readdirSync(assetRoot).length,
      'the synthetic artifact must live under the default root',
    ).toBeGreaterThan(0);

    const second = createRuntime({ stateRoot, ...runtimeOptions });
    try {
      const asset = await second.application.assetsGet(assetId!);
      expect(asset).toMatchObject({
        id: assetId,
        origin: 'synthetic_fake',
        mimeType: 'application/json',
      });
      expect(asset?.resourceUri).toBe(`echoo://assets/${assetId!}`);
      expect(JSON.stringify(asset)).not.toMatch(/internalRelativePath|[A-Z]:\\/u);
    } finally {
      await second.close();
    }
  });
});
