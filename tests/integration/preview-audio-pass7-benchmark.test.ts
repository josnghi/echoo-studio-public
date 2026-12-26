import { readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { previewAudioFixture, previewWavPcm } from '../helpers/preview-audio';
import { PreviewAudio } from '../../packages/application/src/preview-audio';
import { PreviewAudioCache } from '../../packages/adapters/src/preview-audio-cache';
import { ManagedAssetStore } from '../../packages/asset-store/src/index';
import type {
  FfmpegToolchainOptions,
  MediaProcessRequest,
} from '../../packages/adapters/src/media-tooling';

const directory = process.env.ECHOO_FFMPEG_BIN,
  variant = process.env.ECHOO_PASS7_VARIANT;
describe.skipIf(!directory || !['before', 'after-auto', 'after'].includes(variant ?? ''))(
  'Pass7 standalone extraction comparison (not E2E acceptance)',
  () => {
    it('records all five four-source cold-cache runs against continuous PCM without discarding any sample', async () => {
      const f = await previewAudioFixture(directory!);
      try {
        const references: Buffer[] = [];
        for (let i = 0; i < 4; i++) {
          const source = f.h.store.editorPreviewAudioSource(f.h.content.id, f.sources[i]!)!;
          const file = await f.assets.managedAssetPath(source.internalRelativePath);
          references.push(
            await readFile(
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
                'pass7-continuous-' + i + '.pcm',
              ),
            ),
          );
        }
        const options = (f.harness.tooling as unknown as { options: FfmpegToolchainOptions })
          .options;
        const make = vi.spyOn(options.files, 'makeWorkDirectory'),
          remove = vi.spyOn(options.files, 'removeWorkDirectory');
        const original = options.runner;
        let active = 0,
          peak = 0;
        const processes: Array<{ milliseconds: number; threads: string | null }> = [];
        // Keep the runner observer separate from the measured application/cache wall intervals.
        options.runner = async (request: MediaProcessRequest) => {
          const preview = request.args.at(-1) === 'pipe:1',
            started = performance.now();
          if (preview && variant === 'after-auto') {
            const index = request.args.indexOf('-threads');
            request = {
              ...request,
              args: request.args.filter((_, i) => i !== index && i !== index + 1),
            };
          }
          if (preview) {
            active++;
            peak = Math.max(peak, active);
          }
          try {
            return await original(request);
          } finally {
            if (preview) {
              active--;
              const index = request.args.indexOf('-threads');
              processes.push({
                milliseconds: performance.now() - started,
                threads: index < 0 ? null : (request.args[index + 1] ?? null),
              });
            }
          }
        };
        const root = f.assets.managedAssetRoot(),
          beforeFiles = await readdir(root, { recursive: true });
        const runs = [];
        for (let run = 1; run <= 5; run++) {
          peak = 0;
          processes.length = 0;
          make.mockClear();
          remove.mockClear();
          const assets = new ManagedAssetStore(root),
            cache = new PreviewAudioCache(path.join(f.h.dir, 'pass7-' + variant + '-' + run));
          const audio = new PreviewAudio(
            f.h.store,
            assets,
            f.harness.tooling,
            () => directory!,
            cache,
          );
          expect(assets.verificationMetrics).toEqual({ hashes: 0, bytesHashed: 0 });
          const cpu = process.cpuUsage(),
            at = performance.now();
          const output = await Promise.all(
            f.sources.map((sourceId) =>
              audio.chunk(
                { contentItemId: f.h.content.id, sourceId, chunkIndex: 7, chunkDurationSec: 1 },
                new AbortController().signal,
              ),
            ),
          );
          const milliseconds = performance.now() - at,
            cpuUsage = process.cpuUsage(cpu);
          const pcmMatches = output.map((bytes, i) =>
            previewWavPcm(bytes).equals(references[i]!.subarray(7 * 48000 * 4, 8 * 48000 * 4)),
          );
          runs.push({
            run,
            milliseconds,
            mainNodeCpuMicroseconds: cpuUsage,
            peakProcesses: peak,
            processes: [...processes],
            cache: { ...cache.metrics, phases: [...cache.metrics.phases] },
            verifications: [...audio.metrics.verifications],
            hashes: { ...assets.verificationMetrics },
            pcmMatches,
            makeWorkDirectoryCalls: make.mock.calls.length,
            removeWorkDirectoryCalls: remove.mock.calls.length,
          });
          expect(pcmMatches).toEqual([true, true, true, true]);
          expect(output.map((b) => previewWavPcm(b).length)).toEqual([
            192000, 192000, 192000, 192000,
          ]);
          expect(assets.verificationMetrics.hashes).toBe(4);
          expect(peak).toBe(4);
          expect(make).toHaveBeenCalledTimes(variant === 'before' ? 4 : 0);
          expect(remove).toHaveBeenCalledTimes(variant === 'before' ? 4 : 0);
          expect((await readdir(cache.rootDir)).filter((n) => n.endsWith('.tmp'))).toEqual([]);
          expect(await readdir(root, { recursive: true })).toEqual(beforeFiles);
        }
        await writeFile(
          path.resolve('tmp/gate-p-recovery/pass7-extraction-' + variant + '.json'),
          JSON.stringify(
            {
              variant,
              scope:
                'Standalone server-side comparison; not a Regime A/B/C browser observation; mainNodeCpu excludes child FFmpeg CPU',
              runs,
            },
            null,
            2,
          ),
        );
        options.runner = original;
      } finally {
        vi.restoreAllMocks();
        await f.close();
      }
    }, 180000);
  },
);
