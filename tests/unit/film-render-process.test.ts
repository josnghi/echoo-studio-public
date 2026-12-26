import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import {
  createRenderRunner,
  materializeRenderFilePlan,
  type SpawnRunnerOptions,
} from '../../packages/adapters/src/media-tooling';
import type { RenderProcessRequest } from '../../packages/contracts/src/studio-render';

describe('M07 Film adapter clocks and safe metrics', () => {
  for (const audio of [false, true])
    it(
      'out_time microseconds advance only explicitly audio-only requests: ' + String(audio),
      async () => {
        const root = path.resolve('tmp');
        await mkdir(root, { recursive: true });
        const cwd = await mkdtemp(path.join(root, 'film-progress-'));
        try {
          const frames: number[] = [],
            metrics: Array<Parameters<NonNullable<SpawnRunnerOptions['onRenderMetrics']>>[0]> = [];
          const runner = createRenderRunner({
            onRenderMetrics: (m) => metrics.push(m),
            spawnImpl: (_e, _a, options) =>
              spawn(
                process.execPath,
                [
                  '-e',
                  "process.stdout.write('frame=2\\nout_time_ms=1000000\\nout_time_us=1250000\\nout_time_us=-1\\nout_time_us=bad\\n');process.stderr.write('D:/private/source.wav '.repeat(1000));setTimeout(()=>process.stderr.write('bench: maxrss=12345KiB\\n'+'encoder statistics '.repeat(1000)),20)",
                ],
                options,
              ),
          });
          const result = await runner({
            directory: 'D:/configured',
            arguments: ['-i', 'file:input:0', 'file:output'],
            inputs: ['D:/private/source.wav'],
            output: path.join(cwd, 'out.wav'),
            cwd,
            timeoutMs: 30000,
            signal: new AbortController().signal,
            progress: (n) => frames.push(n),
            ...(audio ? { audioProgressFps: { num: 24, den: 1 } } : {}),
          });
          expect(result.kind).toBe('exited');
          expect(frames).toEqual(audio ? [2, 24, 30] : [2]);
          expect(metrics).toHaveLength(1);
          expect(metrics[0]).toMatchObject({
            inputCount: 1,
            peakRssBytes: 12345 * 1024,
            kind: 'exited',
            exitCode: 0,
          });
          expect(metrics[0]!.wallMs).toBeGreaterThan(0);
          expect(JSON.stringify(metrics)).not.toContain('private');
          expect(result.diagnostic).not.toContain('D:/private');
          expect(result.diagnostic.length).toBeLessThanOrEqual(1025);
        } finally {
          expect(path.dirname(cwd)).toBe(root);
          if (path.dirname(cwd) === root) await rm(cwd, { recursive: true, force: true });
        }
      },
    );
  it('refuses a manifest name or input index outside the verified plan', async () => {
    const root = path.resolve('tmp');
    await mkdir(root, { recursive: true });
    const cwd = await mkdtemp(path.join(root, 'film-manifest-'));
    try {
      const base: RenderProcessRequest = {
        directory: 'D:/configured',
        arguments: [],
        inputs: [],
        output: path.join(cwd, 'out.wav'),
        cwd,
        timeoutMs: 30000,
        signal: new AbortController().signal,
        progress: () => undefined,
        filePlan: {
          filterGraph: 'anull',
          lists: [{ name: '../escape.ffconcat', entries: [{ inputIndex: 0 }] }],
        },
      };
      await expect(materializeRenderFilePlan(base)).rejects.toMatchObject({
        code: 'render_attempt_invalid',
      });
      base.filePlan!.lists[0]!.name = 'film-bed.ffconcat';
      await expect(materializeRenderFilePlan(base)).rejects.toMatchObject({
        code: 'render_source_unavailable',
      });
    } finally {
      expect(path.dirname(cwd)).toBe(root);
      if (path.dirname(cwd) === root) await rm(cwd, { recursive: true, force: true });
    }
  });
});
