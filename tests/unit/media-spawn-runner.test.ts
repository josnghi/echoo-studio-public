import type { ChildProcess, SpawnOptions } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createSpawnRunner,
  mediaSpawnOptions,
  MEDIA_TOOL_LIMITS,
} from '../../packages/adapters/src/media-tooling';

/**
 * The production runner against a real child process. `node` stands in for ffprobe: the rules
 * under test (no shell, hidden window, minimal environment, timeout and output-cap kills) belong to
 * the runner, not to the executable. Timeouts fire through an injected timer: no sleeps.
 */
const cleanup: string[] = [];
afterEach(() => {
  for (const dir of cleanup.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function workDirectory() {
  const dir = mkdtempSync(path.join(tmpdir(), 'echoo-media-runner-'));
  cleanup.push(dir);
  return dir;
}
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe('M07 2a spawn runner', () => {
  it('spawns with shell:false, a hidden window, a private cwd and a minimal environment', async () => {
    const cwd = workDirectory();
    const seen: Array<{ executable: string; args: readonly string[]; options: SpawnOptions }> = [];
    const runner = createSpawnRunner({
      spawnImpl: (executable, args, options) => {
        seen.push({ executable, args, options });
        return spawn(executable, [...args], options);
      },
    });
    process.env.ECHOO_MEDIA_RUNNER_MARKER = 'parent-only';
    const result = await runner({
      executable: process.execPath,
      args: [
        '-e',
        'process.stdout.write(JSON.stringify({keys:Object.keys(process.env).sort(),temp:process.env.TEMP,cwd:process.cwd()}))',
      ],
      cwd,
      timeoutMs: 60_000,
      maxOutputBytes: 1_000_000,
    }).finally(() => delete process.env.ECHOO_MEDIA_RUNNER_MARKER);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.options).toEqual(mediaSpawnOptions(cwd));
    expect(seen[0]?.options).toMatchObject({
      shell: false,
      windowsHide: true,
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    expect(Object.keys(seen[0]?.options.env ?? {}).sort()).toEqual(
      ['SystemRoot', 'TEMP', 'TMP', 'windir'].filter(
        (k) => seen[0]?.options.env?.[k] !== undefined,
      ),
    );
    expect(result.kind).toBe('exited');
    if (result.kind !== 'exited') return;
    expect(result.exitCode).toBe(0);
    // Echoo passes only the allowlist above. On Windows libuv itself re-adds a fixed set of system
    // variables (PATH, USERPROFILE, …) to every child; an arbitrary parent variable never leaks.
    const seenByChild = JSON.parse(result.stdout.toString('utf8')) as {
      keys: string[];
      temp: string;
      cwd: string;
    };
    expect(seenByChild.keys).not.toContain('ECHOO_MEDIA_RUNNER_MARKER');
    expect(seenByChild.keys.some((k) => /^(npm_|VITEST|NODE_OPTIONS)/iu.test(k))).toBe(false);
    expect(path.resolve(seenByChild.temp)).toBe(path.resolve(cwd));
    expect(path.resolve(seenByChild.cwd).toLowerCase()).toBe(path.resolve(cwd).toLowerCase());
  });

  it('kills the process tree on timeout and reports timeout', async () => {
    const cwd = workDirectory();
    let fire: (() => void) | undefined;
    const cancel = vi.fn();
    let child: ChildProcess | undefined;
    const runner = createSpawnRunner({
      setTimer: (_milliseconds, callback) => {
        fire = callback;
        return cancel;
      },
      spawnImpl: (executable, args, options) => {
        child = spawn(executable, [...args], options);
        return child;
      },
    });
    const pending = runner({
      executable: process.execPath,
      args: ['-e', "process.stdout.write('started'); setInterval(() => {}, 1000)"],
      cwd,
      timeoutMs: 5,
      maxOutputBytes: 1_000_000,
    });
    await vi.waitFor(() => expect(child?.pid).toBeTypeOf('number'));
    await new Promise<void>((resolve) => child?.stdout?.once('data', () => resolve()));
    fire?.();
    const result = await pending;
    expect(result.kind).toBe('timeout');
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(alive(child!.pid!)).toBe(false);
  });

  it('kills the process when output exceeds the cap and reports output_limit', async () => {
    const cwd = workDirectory();
    let child: ChildProcess | undefined;
    const runner = createSpawnRunner({
      spawnImpl: (executable, args, options) => {
        child = spawn(executable, [...args], options);
        return child;
      },
    });
    const result = await runner({
      executable: process.execPath,
      args: ['-e', "for (;;) process.stdout.write('x'.repeat(65536))"],
      cwd,
      timeoutMs: 60_000,
      maxOutputBytes: 100_000,
    });
    expect(result.kind).toBe('output_limit');
    expect(alive(child!.pid!)).toBe(false);
  });

  it('preserves the M07 8 KiB diagnostic truncation without a QC stderr cap', async () => {
    const result = await createSpawnRunner()({
      executable: process.execPath,
      args: ['-e', "process.stderr.write('x'.repeat(12 * 1024))"],
      cwd: workDirectory(),
      timeoutMs: 60_000,
      maxOutputBytes: 64 * 1024,
    });
    expect(result.kind).toBe('exited');
    expect(result).toMatchObject({ kind: 'exited', exitCode: 0 });
    expect(result.stderr.byteLength).toBe(MEDIA_TOOL_LIMITS.stderrBytes);
  });

  it('counts UTF-8 bytes, kills on QC stderr overrun and ignores all subsequent chunks', async () => {
    const child = Object.assign(new EventEmitter(), {
      stdout: new PassThrough(),
      stderr: new PassThrough(),
    });
    const killTree = vi.fn();
    const runner = createSpawnRunner({
      spawnImpl: () => child as unknown as ChildProcess,
      killTree,
      setTimer: () => () => undefined,
    });
    const pending = runner({
      executable: process.execPath,
      args: [],
      cwd: workDirectory(),
      timeoutMs: 60_000,
      maxOutputBytes: 64 * 1024,
      maxStderrBytes: 1024,
    });
    child.stderr.emit('data', Buffer.from('é'.repeat(256)));
    // 300 UTF-16 characters but 600 bytes: the combined byte count exceeds 1024.
    child.stderr.emit('data', Buffer.from('é'.repeat(300)));
    expect(killTree).toHaveBeenCalledExactlyOnceWith(child);
    child.stderr.emit('data', Buffer.from('late stderr'));
    child.stdout.emit('data', Buffer.alloc(100_000));
    child.emit('close', null);
    const result = await pending;
    expect(result.kind).toBe('output_limit');
    expect(result.stderr).toEqual(Buffer.from('é'.repeat(256)));
    expect(killTree).toHaveBeenCalledTimes(1);
  });

  it('reports a missing executable as spawn_failed rather than searching PATH', async () => {
    const runner = createSpawnRunner();
    const result = await runner({
      executable: path.join(workDirectory(), 'ffprobe.exe'),
      args: ['-version'],
      cwd: workDirectory(),
      timeoutMs: 60_000,
      maxOutputBytes: 1_000,
    });
    expect(result.kind).toBe('spawn_failed');
  });
});
