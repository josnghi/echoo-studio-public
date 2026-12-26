import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  createRenderRunner,
  createSpawnRunner,
  mediaSpawnOptions,
} from '../../packages/adapters/src/media-tooling';

describe('M07 streaming render process runner', () => {
  it('parses a large progress stream, bounds diagnostics and substitutes only fixed file placeholders', async () => {
    await mkdir(path.resolve('tmp'), { recursive: true });
    const cwd = await mkdtemp(path.resolve('tmp/render-runner-'));
    try {
      let last = 0,
        count = 0,
        seen: readonly string[] = [];
      const runner = createRenderRunner({
        spawnImpl: (_executable, args, options) => {
          seen = args;
          expect(options).toEqual(mediaSpawnOptions(cwd));
          return spawn(
            process.execPath,
            [
              '-e',
              "for(let i=0;i<40000;i++)process.stdout.write('frame='+i+'\\nprogress=continue\\n');process.stderr.write('C:/private/media.mp4 '.repeat(10000));",
            ],
            options,
          );
        },
      });
      const result = await runner({
        directory: 'D:\\configured',
        arguments: ['-i', 'file:input:0', '-progress', 'pipe:1', 'file:output'],
        inputs: ['D:\\private\\in.mp4'],
        output: path.join(cwd, 'output.mp4'),
        cwd,
        timeoutMs: 30000,
        signal: new AbortController().signal,
        progress: (frame) => {
          last = frame;
          count++;
        },
      });
      expect(result).toMatchObject({ kind: 'exited', exitCode: 0 });
      expect('stdout' in result).toBe(false);
      expect(count).toBe(40000);
      expect(last).toBe(39999);
      expect(result.diagnostic.length).toBeLessThanOrEqual(1025);
      expect(result.diagnostic).not.toContain('C:/private');
      expect(seen).toEqual([
        '-i',
        'file:D:\\private\\in.mp4',
        '-progress',
        'pipe:1',
        `file:${path.join(cwd, 'output.mp4')}`,
      ]);
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });
  for (const cause of ['cancel', 'timeout'] as const)
    it(`kills on ${cause} and never buffers progress`, async () => {
      await mkdir(path.resolve('tmp'), { recursive: true });
      const cwd = await mkdtemp(path.resolve('tmp/render-runner-'));
      try {
        const controller = new AbortController();
        let fire: () => void = () => undefined,
          kills = 0;
        const runner = createRenderRunner({
          setTimer: (_ms, callback) => {
            fire = callback;
            return () => undefined;
          },
          killTree: (child) => {
            kills++;
            child.kill('SIGKILL');
          },
          spawnImpl: (_e, _args, options) =>
            spawn(
              process.execPath,
              ['-e', "process.stdout.write('frame=1\\n');setInterval(()=>{},1000)"],
              options,
            ),
        });
        const result = await runner({
          directory: 'D:\\configured',
          arguments: [],
          inputs: [],
          output: path.join(cwd, 'out.mp4'),
          cwd,
          timeoutMs: 1000,
          signal: controller.signal,
          progress: () => {
            if (cause === 'cancel') controller.abort();
            else fire();
          },
        });
        expect(result.kind).toBe(cause === 'cancel' ? 'cancelled' : 'timeout');
        expect(kills).toBe(1);
      } finally {
        await rm(cwd, { recursive: true, force: true });
      }
    });
  it('cancels before either runner spawns and cancels a validation probe in flight', async () => {
    const controller = new AbortController();
    controller.abort();
    let spawned = 0;
    const render = createRenderRunner({
      spawnImpl: () => {
        spawned++;
        throw new Error('must not spawn');
      },
    });
    expect(
      (
        await render({
          directory: 'D:\\none',
          arguments: [],
          inputs: [],
          output: 'none',
          cwd: process.cwd(),
          timeoutMs: 1,
          signal: controller.signal,
          progress: () => undefined,
        })
      ).kind,
    ).toBe('cancelled');
    const probe = createSpawnRunner({
      spawnImpl: () => {
        spawned++;
        throw new Error('must not spawn');
      },
    });
    expect(
      (
        await probe({
          executable: 'none',
          args: [],
          cwd: process.cwd(),
          timeoutMs: 1,
          maxOutputBytes: 100,
          signal: controller.signal,
        })
      ).kind,
    ).toBe('cancelled');
    expect(spawned).toBe(0);
    const live = new AbortController();
    let kills = 0;
    const runner = createSpawnRunner({
      spawnImpl: (_e, _a, options) => {
        const child = spawn(
          process.execPath,
          ['-e', "process.stdout.write('ready');setInterval(()=>{},1000)"],
          options,
        );
        child.stdout?.once('data', () => live.abort());
        return child;
      },
      killTree: (child) => {
        kills++;
        child.kill('SIGKILL');
      },
    });
    const result = await runner({
      executable: 'node',
      args: [],
      cwd: process.cwd(),
      timeoutMs: 30000,
      maxOutputBytes: 10000,
      signal: live.signal,
    });
    expect(result.kind).toBe('cancelled');
    expect(kills).toBe(1);
  });
});
