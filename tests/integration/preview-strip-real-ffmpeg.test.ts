import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import {
  createSpawnRunner,
  FfmpegToolchain,
  nodeMediaToolingFiles,
  redactDiagnostic,
} from '../../packages/adapters/src/media-tooling';
import { PreviewStripCache } from '../../packages/adapters/src/preview-strip-cache';
import { previewStripPlan, PreviewStrips } from '../../packages/application/src/preview-strips';
import { StudioMediaService } from '../../packages/application/src/media-tooling';

const directory = process.env.ECHOO_FFMPEG_DIR;
function jpegSize(bytes: Buffer) {
  let offset = 2;
  while (offset + 9 < bytes.length) {
    const marker = bytes[offset + 1];
    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2)
      return { width: bytes.readUInt16BE(offset + 7), height: bytes.readUInt16BE(offset + 5) };
    offset += 2 + bytes.readUInt16BE(offset + 2);
  }
  throw new Error('JPEG_SIZE_MISSING');
}
it.skipIf(!directory)(
  'renders and caches a real strip for a synthetic ten-second portrait source',
  async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'echoo-real-strip-'));
    try {
      const media = path.join(root, 'source.mp4');
      const generated = spawnSync(
        path.join(directory!, 'ffmpeg.exe'),
        [
          '-hide_banner',
          '-nostdin',
          '-v',
          'error',
          '-f',
          'lavfi',
          '-i',
          'testsrc2=size=1080x1920:rate=30',
          '-t',
          '10',
          '-an',
          '-c:v',
          'libx264',
          '-preset',
          'ultrafast',
          '-pix_fmt',
          'yuv420p',
          media,
        ],
        { shell: false, windowsHide: true, timeout: 120_000 },
      );
      expect(generated.status).toBe(0);
      const runner = createSpawnRunner();
      let spawnCount = 0;
      const toolchain = new FfmpegToolchain({
        runner: async (request) => {
          spawnCount++;
          const result = await runner(request);
          if (request.args.includes('-vf') && (result.kind !== 'exited' || result.exitCode !== 0))
            console.info(
              'STRIP_DIAGNOSTIC',
              JSON.stringify({
                kind: result.kind,
                diagnostic: redactDiagnostic(result.stderr.toString('utf8'), [root, directory!]),
              }),
            );
          return result;
        },
        files: nodeMediaToolingFiles(path.join(root, 'work')),
        now: () => new Date(),
      });
      expect((await toolchain.check(directory!)).state).toBe('ready');
      const digest = createHash('sha256').update(readFileSync(media)).digest('hex');
      const cache = new PreviewStripCache(path.join(root, 'runtime'));
      let complete!: () => void;
      let fail!: (error: unknown) => void;
      const completed = new Promise<void>((resolve, reject) => {
        complete = resolve;
        fail = reject;
      });
      const extract = toolchain.renderPreviewStrip.bind(toolchain);
      toolchain.renderPreviewStrip = async (...args) => {
        try {
          return await extract(...args);
        } catch (error) {
          fail(error);
          throw error;
        }
      };
      const queue = new PreviewStrips({
        read: (key) => cache.read(key),
        image: (name) => cache.image(name),
        write: async (key, metadata, bytes) => {
          await cache.write(key, metadata, bytes);
          complete();
        },
      });
      const registered = await toolchain.probe(directory!, media);
      expect(registered.probe).toBeDefined();
      const sourceId = 'test_source';
      const service = new StudioMediaService(
        { ffmpegBinDirectory: () => directory! },
        toolchain,
        {
          getAssetStorage: () => ({
            projectId: 'test_project',
            sha256: digest,
            mimeType: 'video/mp4',
            internalRelativePath: 'source.mp4',
          }),
        },
        {
          managedAssetPath: async () => media,
          openManagedAsset: async () => ({
            size: statSync(media).size,
            modifiedMs: statSync(media).mtimeMs,
            sha256: async () => createHash('sha256').update(readFileSync(media)).digest('hex'),
            close: async () => undefined,
            stream: () => {
              throw new Error('unused');
            },
          }),
        },
        {
          editorGeneratedSourceForAsset: () => ({
            sourceId,
            sha256: digest,
            probes: [registered.probe!],
          }),
          editorRead: () => ({
            id: sourceId,
            kind: 'source',
            revision: 1,
            archived: false,
            data: { probes: [registered.probe!] },
          }),
        },
        queue,
      );
      const start = performance.now();
      const pending = await service.previewStrip({ assetId: 'test_asset' });
      expect(pending.status).toBe('pending');
      await completed;
      // Cache publication finishes just before the queue clears its pending token.
      await vi.waitFor(async () =>
        expect((await service.previewStrip({ assetId: 'test_asset' })).status).toBe('ready'),
      );
      const coldMs = performance.now() - start;
      const spawnsAfterCold = spawnCount;
      const cacheStart = performance.now();
      const ready = await service.previewStrip({ assetId: 'test_asset' });
      const cachedMs = performance.now() - cacheStart;
      const samples: number[] = [];
      for (let i = 0; i < 20; i++) {
        const start = performance.now();
        expect((await service.previewStrip({ assetId: 'test_asset' })).status).toBe('ready');
        samples.push(performance.now() - start);
      }
      samples.sort((a, b) => a - b);
      const medianCachedMs = (samples[9]! + samples[10]!) / 2;
      expect(medianCachedMs).toBeLessThan(50);
      expect(spawnCount).toBe(spawnsAfterCold);
      expect(ready.status).toBe('ready');
      expect(ready.tiles).toHaveLength(20);
      const bytes = Buffer.from((await cache.image(ready.imagePath!.split('/').at(-1)!))!);
      expect(jpegSize(bytes)).toEqual({ width: ready.tileWidth * 20, height: 120 });
      const timing = {
        coldMs,
        cachedMs,
        medianCachedMs,
        cachedSpawns: spawnCount - spawnsAfterCold,
        stripKB: bytes.byteLength / 1024,
        tiles: ready.tiles.length,
        image: jpegSize(bytes),
      };
      console.info('PREVIEW_STRIP_TIMING', JSON.stringify(timing));
      writeFileSync(path.resolve('m07-preview-real.log'), JSON.stringify(timing));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
  180_000,
);

it.skipIf(!directory)(
  'matches every real strip tile to its decoded frame index for zero and nonzero PTS',
  async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'echoo-frame-code-'));
    try {
      const toolchain = new FfmpegToolchain({
        runner: createSpawnRunner(),
        files: nodeMediaToolingFiles(path.join(root, 'work')),
        now: () => new Date(),
      });
      expect((await toolchain.check(directory!)).state).toBe('ready');
      for (const variant of ['zero', 'offset']) {
        const media = path.resolve('tests/fixtures/m07-footage/frame-' + variant + '.mp4');
        const run = await toolchain.probe(directory!, media);
        expect(run.status).toBe('supported');
        const plan = previewStripPlan(run.probe!)!;
        const bytes = await toolchain.renderPreviewStrip(
          directory!,
          media,
          plan.tiles.map((t) => t.frameIndex),
        );
        const jpeg = path.join(root, variant + '.jpg');
        writeFileSync(jpeg, bytes);
        const decoded = spawnSync(
          path.join(directory!, 'ffmpeg.exe'),
          [
            '-hide_banner',
            '-nostdin',
            '-v',
            'error',
            '-i',
            jpeg,
            '-f',
            'rawvideo',
            '-pix_fmt',
            'rgb24',
            'pipe:1',
          ],
          { shell: false, windowsHide: true, maxBuffer: 10_000_000 },
        );
        expect(decoded.status).toBe(0);
        plan.tiles.forEach((tile, i) => {
          const at =
            (Math.floor(plan.tileHeight / 2) * plan.tileWidth * plan.tiles.length +
              i * plan.tileWidth +
              Math.floor(plan.tileWidth / 2)) *
            3;
          const frame =
            Math.round((decoded.stdout[at]! - 16) / 30) +
            8 * Math.round((decoded.stdout[at + 1]! - 16) / 30);
          expect(frame).toBe(tile.frameIndex);
        });
        const origin = run.probe!.streams.find((s) => s.kind === 'video')!.originPTS;
        expect(Number(origin) > 0).toBe(variant === 'offset');
        console.info(
          'FRAME_IDENTITY',
          JSON.stringify({
            variant,
            origin,
            tiles: plan.tiles.length,
            firstPTS: plan.tiles[0]!.pts,
          }),
        );
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
  180_000,
);
