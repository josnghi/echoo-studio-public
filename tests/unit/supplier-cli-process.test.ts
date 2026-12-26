import type { ChildProcess } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import {
  createSupplierProcessRunner,
  supplierSpawnOptions,
  type SupplierProcessRequest,
} from '../../packages/adapters/src/supplier-cli/process';
import { fakeSpawn } from '../helpers/supplier-cli';

function manualTimers() {
  const timers: { ms: number; fire: () => void; cancelled: boolean }[] = [];
  const setTimer = (ms: number, callback: () => void) => {
    const timer = { ms, fire: callback, cancelled: false };
    timers.push(timer);
    return () => {
      timer.cancelled = true;
    };
  };
  return { timers, setTimer };
}

function request(overrides: Partial<SupplierProcessRequest> = {}) {
  const lines: string[] = [];
  const base: SupplierProcessRequest = {
    executable: 'C:\\Tools\\agy.exe',
    args: ['--print', '--output-format', 'stream-json'],
    cwd: 'C:\\Temp\\run\\workspace',
    environmentKeys: ['ECHOO_WS_SUP_ALLOWED'],
    tempDirectory: 'C:\\Temp\\run\\tmp',
    stdin: 'the prompt\n',
    timeoutMs: 5_000,
    maxStdoutBytes: 1024,
    maxLineBytes: 256,
    stderrBytes: 16,
    onLine: (line) => lines.push(line),
    ...overrides,
  };
  return { base, lines };
}

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

describe('WS-SUP supplier process rules', () => {
  it('spawns without a shell, hidden, with an allowlisted environment and a private TEMP', () => {
    process.env.ECHOO_WS_SUP_ALLOWED = 'yes';
    process.env.ECHOO_WS_SUP_WITHHELD = 'secret-value';
    try {
      const options = supplierSpawnOptions(
        'C:\\run\\workspace',
        ['ECHOO_WS_SUP_ALLOWED', 'ECHOO_WS_SUP_MISSING'],
        'C:\\run\\tmp',
      );
      expect(options).toEqual({
        cwd: 'C:\\run\\workspace',
        env: { ECHOO_WS_SUP_ALLOWED: 'yes', TEMP: 'C:\\run\\tmp', TMP: 'C:\\run\\tmp' },
        shell: false,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      // Negative control: a parent variable outside the allowlist never reaches the child.
      expect(Object.keys(options.env ?? {})).not.toContain('ECHOO_WS_SUP_WITHHELD');
      expect(Object.keys(options.env ?? {})).not.toContain('PATH');
    } finally {
      delete process.env.ECHOO_WS_SUP_ALLOWED;
      delete process.env.ECHOO_WS_SUP_WITHHELD;
    }
  });

  it('passes the argument array unchanged, sends the prompt on stdin only, and splits lines', async () => {
    const { spawnImpl, calls } = fakeSpawn();
    const { timers, setTimer } = manualTimers();
    const runner = createSupplierProcessRunner({ spawnImpl, setTimer, killTree: () => undefined });
    const { base, lines } = request({ stdin: 'héllo prompt\n' });
    const pending = runner(base);
    const call = calls[0]!;
    expect(call.executable).toBe('C:\\Tools\\agy.exe');
    expect(call.args).toEqual(base.args);
    expect(call.args.join(' ')).not.toContain('héllo');
    expect(call.options.shell).toBe(false);
    expect(call.options.windowsHide).toBe(true);
    const euro = Buffer.from('€', 'utf8');
    call.child.stdout.write(Buffer.concat([Buffer.from('{"a":1}\r\n{"b":'), euro.subarray(0, 1)]));
    call.child.stdout.write(Buffer.concat([euro.subarray(1), Buffer.from('}\npartial')]));
    call.child.stderr.write('0123456789abcdefXYZ');
    await flush();
    call.child.close(0);
    const result = await pending;
    expect(call.child.stdinText).toBe('héllo prompt\n');
    expect(lines).toEqual(['{"a":1}', '{"b":€}', 'partial']);
    // stderr keeps only the bounded tail.
    expect(result).toEqual({
      kind: 'exited',
      exitCode: 0,
      stderr: '3456789abcdefXYZ',
      stdoutBytes: 26,
    });
    expect(timers[0]?.ms).toBe(5_000);
    expect(timers[0]?.cancelled).toBe(true);
  });

  it('kills the tree on timeout and reports timeout once the pipes close', async () => {
    const { spawnImpl, calls } = fakeSpawn();
    const { timers, setTimer } = manualTimers();
    const killed: ChildProcess[] = [];
    const runner = createSupplierProcessRunner({
      spawnImpl,
      setTimer,
      killTree: (c) => killed.push(c),
    });
    const pending = runner(request().base);
    timers[0]!.fire();
    expect(killed).toHaveLength(1);
    calls[0]!.child.close(null);
    expect((await pending).kind).toBe('timeout');
  });

  it('kills the tree on cancel, and refuses to spawn when already aborted', async () => {
    const { spawnImpl, calls } = fakeSpawn();
    const { setTimer } = manualTimers();
    let kills = 0;
    const runner = createSupplierProcessRunner({
      spawnImpl,
      setTimer,
      killTree: () => void kills++,
    });
    const controller = new AbortController();
    const pending = runner({ ...request().base, signal: controller.signal });
    controller.abort();
    expect(kills).toBe(1);
    calls[0]!.child.close(1);
    expect((await pending).kind).toBe('cancelled');

    const aborted = new AbortController();
    aborted.abort();
    expect((await runner({ ...request().base, signal: aborted.signal })).kind).toBe('cancelled');
    expect(calls).toHaveLength(1);
  });

  it('kills the tree when stdout exceeds the total cap or one line exceeds the line cap', async () => {
    for (const [chunk, label] of [
      ['{"x":1}\n'.repeat(200), 'total'],
      ['z'.repeat(300), 'line'],
    ] as const) {
      const { spawnImpl, calls } = fakeSpawn();
      const { setTimer } = manualTimers();
      let kills = 0;
      const runner = createSupplierProcessRunner({
        spawnImpl,
        setTimer,
        killTree: () => void kills++,
      });
      const pending = runner(request().base);
      calls[0]!.child.stdout.write(chunk);
      await flush();
      expect(kills, label).toBe(1);
      calls[0]!.child.close(null);
      expect((await pending).kind, label).toBe('output_limit');
    }
  });

  it('settles after the grace period when a killed tree never releases its pipes', async () => {
    const { spawnImpl } = fakeSpawn();
    const { timers, setTimer } = manualTimers();
    const runner = createSupplierProcessRunner({
      spawnImpl,
      setTimer,
      killTree: () => undefined,
      killGraceMs: 777,
    });
    const pending = runner(request().base);
    timers[0]!.fire();
    const grace = timers.find((t) => t.ms === 777);
    expect(grace).toBeDefined();
    grace!.fire();
    expect((await pending).kind).toBe('timeout');
  });

  it('survives a consumer that throws and reports a spawn failure', async () => {
    const { spawnImpl, calls } = fakeSpawn();
    const { setTimer } = manualTimers();
    const runner = createSupplierProcessRunner({ spawnImpl, setTimer, killTree: () => undefined });
    const pending = runner({
      ...request().base,
      onLine: () => {
        throw new Error('consumer fault');
      },
    });
    calls[0]!.child.stdout.write('{"a":1}\n');
    await flush();
    calls[0]!.child.close(0);
    expect((await pending).kind).toBe('exited');

    const failing = runner(request().base);
    calls[1]!.child.emit('error', new Error('ENOENT'));
    expect((await failing).kind).toBe('spawn_failed');

    const throwing = createSupplierProcessRunner({
      spawnImpl: () => {
        throw new Error('EINVAL');
      },
      setTimer,
    });
    expect((await throwing(request().base)).kind).toBe('spawn_failed');
  });

  it('kills the tree on the first matching stderr line and settles as stderr_stop', async () => {
    const { spawnImpl, calls } = fakeSpawn();
    const { setTimer } = manualTimers();
    const scanned: string[] = [];
    let kills = 0;
    const runner = createSupplierProcessRunner({
      spawnImpl,
      setTimer,
      killTree: () => void kills++,
    });
    const pending = runner({
      ...request({ stderrBytes: 256 }).base,
      stopOnStderrLine: (line) => {
        scanned.push(line);
        return line.startsWith('Authentication required');
      },
    });
    const child = calls[0]!.child;
    child.stderr.write('warning: something\r\nAuthentication req');
    await flush();
    // Negative control: a non-matching line and a partial line do not stop the run.
    expect(kills).toBe(0);
    child.stderr.write('uired. Please visit the URL to log in:\n  https://x.test\n');
    await flush();
    expect(kills).toBe(1);
    expect(scanned).toEqual([
      'warning: something',
      'Authentication required. Please visit the URL to log in:',
    ]);
    child.close(null);
    const result = await pending;
    expect(result.kind).toBe('stderr_stop');
    expect(result.stderr).toContain('Authentication required');
  });

  it('scans an endless stderr line once at the cap and tolerates a throwing scanner', async () => {
    const { spawnImpl, calls } = fakeSpawn();
    const { setTimer } = manualTimers();
    let kills = 0;
    const seen: number[] = [];
    const runner = createSupplierProcessRunner({
      spawnImpl,
      setTimer,
      killTree: () => void kills++,
    });
    const pending = runner({
      ...request({ stderrBytes: 16 }).base,
      stopOnStderrLine: (line) => {
        seen.push(line.length);
        throw new Error('scanner fault');
      },
    });
    calls[0]!.child.stderr.write('e'.repeat(40));
    await flush();
    calls[0]!.child.close(1);
    expect((await pending).kind).toBe('exited');
    expect(seen).toEqual([16]);
    expect(kills).toBe(0);
  });
});
