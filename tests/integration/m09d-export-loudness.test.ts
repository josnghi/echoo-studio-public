import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import {
  FfmpegToolchain,
  createSpawnRunner,
  createRenderRunner,
  nodeMediaToolingFiles,
} from '../../packages/adapters/src/media-tooling';
import { compileLocalRender } from '../../packages/domain/src/local-render-compiler';
import { audioDocument, inputMap, localSpec } from '../helpers/local-render';
import type { RenderProcessRequest } from '../../packages/contracts/src/studio-render';
import { realFilmFixture } from '../helpers/film-render-real';
import { StudioRenderService } from '../../packages/application/src/studio-render';
import { LocalRenderSupervisor } from '../../apps/control-plane/src/local-render';

const directory = process.env.ECHOO_FFMPEG_DIR;
it.skipIf(!directory)(
  'two-pass final mix reaches -14 LUFS, <= -1 dBTP; off remains byte-identical to legacy',
  async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'echoo-loudness-'));
    const ffmpeg = path.join(directory!, 'ffmpeg.exe');
    try {
      const input = path.join(root, 'quiet.wav');
      execFileSync(ffmpeg, [
        '-v',
        'error',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=440:sample_rate=48000:duration=8',
        '-af',
        'volume=0.25',
        '-ac',
        '2',
        input,
      ]);
      const document = audioDocument();
      document.tracks = [document.tracks[0]!];
      document.clips = [document.clips[0]!];
      Object.assign(document.clips[0]!, {
        streams: [0],
        durationFrames: '240',
        sourceOutPTS: '384000',
      });
      const spec = localSpec(document).spec;
      spec.output.encoderOptions = [
        { key: 'crf', value: '18' },
        { key: 'preset', value: 'medium' },
        { key: 'g', value: '60' },
      ];
      spec.output.width = 160;
      spec.output.height = 90;
      const calls: RenderProcessRequest[] = [],
        runner = createRenderRunner();
      const tools = new FfmpegToolchain({
        runner: createSpawnRunner(),
        files: nodeMediaToolingFiles(path.join(root, 'scratch')),
        now: () => new Date(),
        renderRunner: (request) => {
          calls.push(request);
          return runner(request);
        },
      });
      const ready = await tools.check(directory!);
      expect(ready.state).toBe('ready');
      const render = async (enabled: boolean | undefined, name: string) => {
        const next = structuredClone(spec);
        next.compilerVersion = enabled === undefined ? 'm07_local_render_3' : 'm07_local_render_4';
        if (enabled !== undefined) next.output.normalizeLoudness = enabled;
        const plan = compileLocalRender(next, inputMap(next));
        const output = path.join(root, name);
        const result = await tools.render({
          directory: directory!,
          arguments: plan.arguments,
          inputs: [input],
          output,
          cwd: root,
          timeoutMs: 60_000,
          signal: new AbortController().signal,
          progress: () => undefined,
          trustedRoots: [root],
          ...(plan.loudnessAnalysis ? { loudnessAnalysis: plan.loudnessAnalysis } : {}),
        });
        expect(result, result.diagnostic).toMatchObject({ kind: 'exited', exitCode: 0 });
        return output;
      };
      const output = await render(true, 'normalized.mp4');
      expect(calls).toHaveLength(2);
      expect(calls[1]!.arguments.join(' ')).toContain('measured_I=');
      const measured = spawnSync(
        ffmpeg,
        [
          '-hide_banner',
          '-i',
          output,
          '-af',
          'loudnorm=I=-14:TP=-1.5:LRA=11:print_format=json',
          '-vn',
          '-f',
          'null',
          '-',
        ],
        { encoding: 'utf8', windowsHide: true },
      );
      expect(measured.status).toBe(0);
      const telemetry = JSON.parse(
        measured.stderr.match(/\{[^{}]*"input_i"[^{}]*\}/gu)!.at(-1)!,
      ) as { input_i: string; input_tp: string };
      expect(Number(telemetry.input_i)).toBeGreaterThanOrEqual(-15);
      expect(Number(telemetry.input_i)).toBeLessThanOrEqual(-13);
      expect(Number(telemetry.input_tp)).toBeLessThanOrEqual(-1);
      console.info(
        'M09D loudness measured',
        telemetry.input_i,
        'LUFS;',
        telemetry.input_tp,
        'dBTP',
      );
      const legacy = await render(undefined, 'legacy.mp4'),
        disabled = await render(false, 'off.mp4');
      expect(readFileSync(disabled)).toEqual(readFileSync(legacy));
      expect(calls).toHaveLength(4);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
  120_000,
);
it.skipIf(!directory)(
  'normalizes the staged Film final mix and snapshots the setting, leaving Scene stems raw',
  async () => {
    const f = await realFilmFixture(directory!, 30, 2);
    try {
      let telemetry = '';
      const run = createRenderRunner();
      const tools = new FfmpegToolchain({
        runner: createSpawnRunner(),
        files: nodeMediaToolingFiles(path.join(f.h.dir, 'loudness-tooling')),
        now: () => new Date(),
        renderRunner: async (request) => {
          const result = await run({
            ...request,
            arguments: request.arguments.map((v, i, all) =>
              request.loudnessAnalysis && all[i - 1] === '-v' ? 'info' : v,
            ),
          });
          if (request.loudnessAnalysis)
            telemetry +=
              request.arguments.at(-1) === '-'
                ? result.diagnostic
                : result.diagnostic +
                  (/loudnorm=[^;[]+/u.exec(
                    request.filePlan?.filterGraph ?? request.arguments.join(' '),
                  )?.[0] ?? '');
          return result;
        },
      });
      await tools.check(directory!);
      const service = new StudioRenderService(f.port, f.editor, tools, () => directory!, f.assets);
      const supervisor = new LocalRenderSupervisor(f.port, service, tools, f.assets, f.workRoot, {
        clock: f.clock,
        scheduler: f.scheduler,
      });
      const prepared = await service.prepare(f.request());
      const spec = service.spec(prepared.specDigest);
      expect(spec.output.normalizeLoudness).toBe(true);
      expect(spec.compilerVersion).toBe('m07_local_render_8');
      const off = await service.prepare({ ...f.request(), normalizeLoudness: false });
      expect(service.spec(off.specDigest).output.normalizeLoudness).toBe(false);
      expect(off.specDigest).not.toBe(prepared.specDigest);
      const job = await service.submit({ specDigest: prepared.specDigest });
      for (let i = 0; i < 5; i++) expect(await supervisor.processNext()).toBe(true);
      const completed = service.get({ id: job.id });
      expect(completed.state, telemetry + (completed.safeErrorCode ?? '')).toBe('completed');
      const stored = f.h.store.getDerivedManagedAssetStorage(completed.assetId!)!;
      const file = await f.assets.managedAssetPath(stored.internalRelativePath);
      const result = spawnSync(
        path.join(directory!, 'ffmpeg.exe'),
        [
          '-hide_banner',
          '-i',
          file,
          '-af',
          'loudnorm=I=-14:TP=-1.5:LRA=11:print_format=json',
          '-vn',
          '-f',
          'null',
          '-',
        ],
        { encoding: 'utf8', windowsHide: true },
      );
      expect(result.status).toBe(0);
      const measured = JSON.parse(result.stderr.match(/\{[^{}]*"input_i"[^{}]*\}/gu)!.at(-1)!) as {
        input_i: string;
        input_tp: string;
      };
      expect(Number(measured.input_i), telemetry).toBeGreaterThanOrEqual(-15);
      expect(Number(measured.input_i), telemetry).toBeLessThanOrEqual(-13);
      expect(Number(measured.input_tp)).toBeLessThanOrEqual(-1);
      console.info(
        'M09D staged Film measured',
        measured.input_i,
        'LUFS;',
        measured.input_tp,
        'dBTP',
      );
    } finally {
      await f.close();
    }
  },
  120_000,
);
