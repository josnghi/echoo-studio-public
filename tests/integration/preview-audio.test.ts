import { mkdir, readFile, readdir, symlink, rmdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import { previewAudioFixture, previewWavPcm } from '../helpers/preview-audio';
import { rawLoopbackRequest } from '../helpers/studio';
import { PreviewAudioCache } from '../../packages/adapters/src/preview-audio-cache';
import { editorSha256 } from '../../packages/domain/src/editor-canonical';

const directory = process.env.ECHOO_FFMPEG_BIN;
describe.skipIf(!directory)('Gate P Candidate H production chunk service', () => {
  let f: Awaited<ReturnType<typeof previewAudioFixture>>;
  beforeAll(async () => {
    f = await previewAudioFixture(directory!);
  }, 180000);
  afterAll(async () => {
    await f?.close();
  });
  const chunk = (sourceId: string, index: number, signal = new AbortController().signal) =>
    f.audio.chunk({ contentItemId: f.h.content.id, sourceId, chunkIndex: index }, signal);
  it('stitches exact source samples at the 10-second seam and bounds concurrent extraction, dedupe and cache rows', async () => {
    const before = Number(f.h.db.prepare('SELECT COUNT(*) n FROM studio_derived_assets').get()!.n);
    const output = await Promise.all(
      f.sources.flatMap((source) => [chunk(source, 0), chunk(source, 0), chunk(source, 1)]),
    );
    expect(f.cache.metrics.peakActive).toBe(4);
    expect(f.cache.metrics.extractions).toBe(8);
    for (let i = 0; i < 4; i++)
      expect(Buffer.from(output[i * 3]!).equals(Buffer.from(output[i * 3 + 1]!))).toBe(true);
    const stored = f.h.store.editorPreviewAudioSource(f.h.content.id, f.sources[0]!)!;
    const file = await f.assets.managedAssetPath(stored.internalRelativePath);
    const reference = await readFile(
      await f.harness.ffmpeg(
        [
          '-i',
          `file:${file}`,
          '-vn',
          '-c:a',
          'pcm_s16le',
          '-ar',
          '48000',
          '-ac',
          '2',
          '-f',
          's16le',
        ],
        'preview-continuous.pcm',
      ),
    );
    const joined = Buffer.concat([previewWavPcm(output[0]!), previewWavPcm(output[2]!)]);
    expect(joined.length).toBe(20 * 48000 * 4);
    expect(joined.equals(reference)).toBe(true);
    expect(Number(f.h.db.prepare('SELECT COUNT(*) n FROM studio_derived_assets').get()!.n)).toBe(
      before,
    );
  }, 120000);
  it('matches one-second startup chunks to the same continuous source coordinates', async () => {
    const sourceId = f.sources[0]!,
      asset = f.h.store.editorPreviewAudioSource(f.h.content.id, sourceId)!;
    const file = await f.assets.managedAssetPath(asset.internalRelativePath);
    const reference = await readFile(
      await f.harness.ffmpeg(
        [
          '-i',
          'file:' + file,
          '-vn',
          '-c:a',
          'pcm_s16le',
          '-ar',
          '48000',
          '-ac',
          '2',
          '-f',
          's16le',
        ],
        'startup-reference.pcm',
      ),
    );
    for (const chunkIndex of [7, 8, 9, 10, 11]) {
      const bytes = await f.audio.chunk(
        { contentItemId: f.h.content.id, sourceId, chunkIndex, chunkDurationSec: 1 },
        new AbortController().signal,
      );
      expect(
        previewWavPcm(bytes).equals(
          reference.subarray(chunkIndex * 48000 * 4, (chunkIndex + 1) * 48000 * 4),
        ),
      ).toBe(true);
    }
    await expect(
      f.audio.chunk(
        { contentItemId: f.h.content.id, sourceId, chunkIndex: 7201, chunkDurationSec: 1 },
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  }, 30000);
  it('checks browser principal, Origin, bounds and current eligibility even on a warm cache', async () => {
    const headers = { Cookie: f.cookie, Origin: f.origin, 'X-Echoo-CSRF': f.csrf };
    const request = (url: string, extra: Record<string, string> = {}) =>
      rawLoopbackRequest(f.server, { path: url, headers: { ...headers, ...extra } });
    const url = f.url(f.sources[0]!, 0);
    expect((await request(url)).status).toBe(200);
    expect((await request(url, { Cookie: '' })).status).toBe(401);
    expect((await request(url, { Origin: 'http://evil.invalid' })).status).toBe(403);
    expect((await request(url, { 'X-Echoo-CSRF': '' })).status).toBe(403);
    for (const suffix of ['-1', '721', '1.5', '00', '999999', 'NaN'])
      expect((await request(url.replace('chunkIndex=0', `chunkIndex=${suffix}`))).status).toBe(400);
    expect((await request(url + '&chunkDurationSec=16')).status).toBe(400);
    expect((await request(url.replace(f.sources[0]!, 'nonexistent_source'))).status).toBe(404);
    const source = f.sources[1]!,
      asset = f.h.store.editorPreviewAudioSource(f.h.content.id, source)!;
    await chunk(source, 0);
    f.h.db
      .prepare(
        'UPDATE studio_imported_assets SET archived_at=?,revision=revision+1,updated_at=MAX(updated_at,?) WHERE id=?',
      )
      .run(f.clock.now().toISOString(), f.clock.now().toISOString(), asset.assetId);
    expect((await request(f.url(source, 0))).status).toBe(404);
    f.h.db
      .prepare(
        'UPDATE studio_imported_assets SET archived_at=NULL,revision=revision+1,updated_at=MAX(updated_at,?) WHERE id=?',
      )
      .run(f.clock.now().toISOString(), asset.assetId);
    expect((await request(f.url(source, 0))).status).toBe(200);
    expect((await request(url.replace(f.h.content.id, 'foreign_content'))).status).toBe(404);
  }, 30000);
  it('refuses a source junction and cache symlink, and preserves the disk cap by LRU eviction', async () => {
    const cache = new PreviewAudioCache(path.join(f.h.dir, 'small-cache'), 3840000);
    const bytes = await chunk(f.sources[0]!, 0),
      signal = new AbortController().signal;
    for (let i = 0; i < 3; i++) await cache.get(editorSha256(i), signal, async () => bytes);
    const names = await readdir(cache.rootDir);
    expect(names).toHaveLength(1);
    expect(cache.metrics.diskBytes).toBeLessThanOrEqual(3840000);
    const link = path.join(cache.rootDir, editorSha256(9) + '.wav');
    const outside = path.join(f.h.dir, 'outside');
    await mkdir(outside);
    await symlink(outside, link, 'junction');
    await expect(cache.get(editorSha256(9), signal, async () => bytes)).rejects.toMatchObject({
      code: 'render_source_unavailable',
    });
    await rmdir(link);
    const source = f.h.store.editorPreviewAudioSource(f.h.content.id, f.sources[2]!)!;
    const media = await f.assets.managedAssetPath(source.internalRelativePath);
    const parent = path.dirname(media),
      foreign = path.join(f.h.dir, 'foreign');
    await mkdir(foreign);
    await writeFile(path.join(foreign, 'outside.wav'), bytes);
    const junction = path.join(parent, 'junction');
    await symlink(foreign, junction, 'junction');
    await expect(
      f.harness.tooling.extractPreviewAudio({
        directory: directory!,
        absoluteMediaPath: path.join(junction, 'outside.wav'),
        managedRoot: f.assets.managedAssetRoot(),
        chunkIndex: 0,
        signal,
      }),
    ).rejects.toMatchObject({ code: 'render_source_unavailable' });
  }, 30000);
});

describe('P-A bounded cache queue controls', () => {
  for (const requested of [1, 2, 4, 7])
    it('caps ' + requested + ' requests at four and awaits publication', async () => {
      const root = path.resolve(
        'tmp/gate-p-recovery/cache-control-' + String(requested) + '-' + String(Date.now()),
      );
      const cache = new PreviewAudioCache(root, 100000),
        signal = new AbortController().signal;
      let active = 0,
        peak = 0;
      const gates: Array<() => void> = [];
      const jobs = Array.from({ length: requested }, (_, index) =>
        cache.get(editorSha256(index), signal, async () => {
          active++;
          peak = Math.max(peak, active);
          await new Promise<void>((resolve) => gates.push(resolve));
          active--;
          return new Uint8Array(100);
        }),
      );
      await expect.poll(() => gates.length).toBe(Math.min(requested, 4));
      expect(peak).toBe(Math.min(requested, 4));
      let released = 0;
      while (released < requested) {
        const release = gates[released];
        if (release) {
          release();
          released++;
        } else await new Promise<void>((resolve) => setImmediate(resolve));
      }
      await Promise.all(jobs);
      expect(cache.metrics.peakActive).toBe(Math.min(requested, 4));
      expect((await readdir(cache.rootDir)).filter((name) => name.endsWith('.tmp'))).toEqual([]);
      expect(cache.metrics.diskBytes).toBe(requested * 100);
      let calls = 0;
      await cache.get(editorSha256(0), signal, async () => {
        calls++;
        return new Uint8Array(100);
      });
      expect(calls).toBe(0);
    });
  it('aborts queued extraction and deduplicates listeners without cancelling a surviving reader', async () => {
    const cache = new PreviewAudioCache(
      path.resolve('tmp/gate-p-recovery/cache-abort-' + String(Date.now())),
    );
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let extractions = 0;
    const first = new AbortController(),
      second = new AbortController();
    const work = async (signal: AbortSignal) => {
      extractions++;
      await gate;
      signal.throwIfAborted();
      return new Uint8Array(100);
    };
    const a = cache.get(editorSha256('same'), first.signal, work).catch((e) => e as Error);
    const b = cache.get(editorSha256('same'), second.signal, work);
    await expect.poll(() => extractions).toBe(1);
    first.abort();
    release();
    expect(await a).toMatchObject({ code: 'PREVIEW_AUDIO_ABORTED' });
    expect((await b).length).toBe(100);
    expect(extractions).toBe(1);
    const holds: Array<() => void> = [];
    const all = Array.from({ length: 4 }, (_, i) =>
      cache.get(editorSha256(i), second.signal, async () => {
        await new Promise<void>((resolve) => holds.push(resolve));
        return new Uint8Array(100);
      }),
    );
    await expect.poll(() => holds.length).toBe(4);
    const queued = new AbortController();
    let called = false;
    const fifth = cache
      .get(editorSha256(5), queued.signal, async () => {
        called = true;
        return new Uint8Array(100);
      })
      .catch((e) => e as Error);
    await expect.poll(() => cache.metrics.queued).toBe(1);
    queued.abort();
    expect(await fifth).toMatchObject({ code: 'PREVIEW_AUDIO_ABORTED' });
    for (const done of holds) done();
    await Promise.all(all);
    expect(called).toBe(false);
  });
});
