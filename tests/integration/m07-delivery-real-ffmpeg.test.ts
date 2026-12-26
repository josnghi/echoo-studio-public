import { copyFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  FfmpegToolchain,
  createSpawnRunner,
  nodeMediaToolingFiles,
} from '../../packages/adapters/src/media-tooling';
import { StudioRenderService } from '../../packages/application/src/studio-render';
import { StudioEditorService } from '../../packages/application/src/studio-editor';
import { LocalRenderSupervisor } from '../../apps/control-plane/src/local-render';
import { renderFixture } from '../helpers/studio-render';
import { profileTimeline } from '../helpers/render-profile';
import type { TimelineDocumentV1 } from '../../packages/contracts/src/studio-editor';

const directory = process.env.ECHOO_FFMPEG_DIR;
describe.skipIf(!directory)('D-219 gated integer delivery with the configured FFmpeg pair', () => {
  for (const [fps, scope] of [
    [24, 'shot'],
    [24, 'scene'],
    [25, 'shot'],
  ] as const)
    it(`${scope} at ${fps} fps preserves exact frames, sample spans, A/V alignment and passes QC`, async () => {
      const f = await renderFixture({ fps });
      try {
        let scratchWrites = 0;
        const files = nodeMediaToolingFiles(path.join(f.h.dir, 'tooling'));
        const tools = new FfmpegToolchain({
          runner: createSpawnRunner(),
          files: {
            ...files,
            makeWorkDirectory: async () => {
              scratchWrites++;
              return files.makeWorkDirectory();
            },
          },
          now: () => f.clock.now(),
        });
        const service = new StudioRenderService(
          f.port,
          new StudioEditorService(f.h.store),
          tools,
          () => directory!,
          f.assets,
        );
        const request =
          scope === 'shot'
            ? f.request()
            : profileTimeline(f, (f.h.head().data.document as TimelineDocumentV1).output, 'scene');
        const rows = f.h.snapshot(),
          listing = await readdir(f.h.dir, { recursive: true });
        expect(await service.preflight({ pin: request.pin })).toMatchObject({
          ready: true,
          timeline: { fps: { num: fps, den: 1 } },
        });
        expect(scratchWrites).toBe(0);
        expect(f.h.snapshot()).toEqual(rows);
        expect(await readdir(f.h.dir, { recursive: true })).toEqual(listing);
        const prepared = await service.prepare(request),
          spec = service.spec(prepared.specDigest);
        expect(spec.audioSpan).toEqual({ startSample: '0', endSample: '96000' });
        expect(Number(spec.audioSpan.endSample) / Number(spec.output.frameCount)).toBe(
          fps === 24 ? 2000 : 1920,
        );
        const job = await service.submit({ specDigest: prepared.specDigest });
        const supervisor = new LocalRenderSupervisor(
          f.port,
          service,
          tools,
          f.assets,
          path.join(f.h.dir, 'runtime', 'render-work'),
          { clock: f.clock, scheduler: f.scheduler },
        );
        await supervisor.processNext();
        const complete = service.get({ id: job.id });
        expect(complete).toMatchObject({ state: 'completed', safeErrorCode: null });
        const asset = f.h.store.getDerivedManagedAssetStorage(complete.assetId!)!;
        const file = await f.assets.managedAssetPath(asset.internalRelativePath);
        const inspection = await tools.inspectRender(directory!, file);
        expect(inspection.decodedSamples).toBe(96000);
        expect(inspection.streams.find((s) => s.kind === 'video')).toMatchObject({
          frames: String(fps * 2),
          fps: `${fps}/1`,
          width: 1080,
          height: 1920,
        });
        expect(
          Math.abs(
            inspection.firstAudioTime! -
              inspection.streams.find((s) => s.kind === 'video')!.startTime!,
          ),
        ).toBeLessThanOrEqual(0.001);
        if (fps === 24 && scope === 'shot' && process.env.ECHOO_WRITE_DELIVERY_RECORDING === '1') {
          await copyFile(file, path.resolve('tests/fixtures/m07-footage/render-output-24.mp4'));
          await writeFile(
            path.resolve('tests/fixtures/m07-footage/render-output-24.inspection.json'),
            JSON.stringify(inspection, null, 2) + '\n',
          );
        }
        console.info(
          'D219_REAL',
          JSON.stringify({
            fps,
            scope,
            frames: fps * 2,
            samples: inspection.decodedSamples,
            alignment: inspection.firstAudioTime,
            scratchWritesBeforePreflight: 0,
          }),
        );
      } finally {
        f.h.close();
      }
    }, 120000);
});
