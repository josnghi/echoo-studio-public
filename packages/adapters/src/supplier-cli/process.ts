/**
 * WS-SUP — the one process boundary for AI command-line suppliers, with the same discipline as
 * `media-tooling.ts`. It is the only supplier-cli file the `node:child_process` lint exception names.
 *
 * Rules, each with a test:
 * - `spawn` with `shell: false`, `windowsHide: true` and a fixed argument array; the prompt arrives on
 *   stdin, never on the command line;
 * - the environment is an explicit allowlist chosen by the dialect plus TEMP/TMP pointing into the
 *   private run directory; nothing else is inherited and the environment is never logged;
 * - stdout is consumed as a line stream under a total byte cap and a per-line cap; stderr keeps only
 *   a bounded tail;
 * - timeout, cancel and output overrun kill the whole process tree; a tree that still holds the pipes
 *   after a grace period is abandoned rather than awaited forever.
 */
import { execFileSync, spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import path from 'node:path';

/** PO-requested one-time discovery; generation still runs only the saved executable path. */
export function detectAgyPath(): string {
  try {
    return (
      execFileSync('where.exe', ['agy'], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 5000,
      })
        .trim()
        .split(/\r?\n/u)[0] ?? ''
    );
  } catch {
    return '';
  }
}

export type SupplierProcessRequest = {
  executable: string;
  args: readonly string[];
  cwd: string;
  /** Parent environment keys the child may see (copied only when set). */
  environmentKeys: readonly string[];
  /** Directory the child's TEMP/TMP point to. */
  tempDirectory: string;
  stdin: string;
  timeoutMs: number;
  maxStdoutBytes: number;
  maxLineBytes: number;
  stderrBytes: number;
  signal?: AbortSignal;
  /** One complete stdout line, without its line terminator. */
  onLine: (line: string) => void;
  onSpawn?: () => void;
  /**
   * Scans each complete stderr line (bounded by `stderrBytes`) as it arrives; returning true kills
   * the tree at once and settles as `stderr_stop` (WS-SUP-D11: agy's login prompt).
   */
  stopOnStderrLine?: (line: string) => boolean;
};

export type SupplierProcessStop = 'timeout' | 'output_limit' | 'cancelled' | 'stderr_stop';
export type SupplierProcessResult =
  | { kind: 'exited'; exitCode: number | null; stderr: string; stdoutBytes: number }
  | { kind: SupplierProcessStop; stderr: string; stdoutBytes: number }
  | { kind: 'spawn_failed'; stderr: string; stdoutBytes: number };
export type SupplierProcessRunner = (
  request: SupplierProcessRequest,
) => Promise<SupplierProcessResult>;

/** The exact options every supplier spawn uses. Exported so tests can assert them. */
export function supplierSpawnOptions(
  cwd: string,
  environmentKeys: readonly string[],
  tempDirectory: string,
): SpawnOptions {
  const environment: NodeJS.ProcessEnv = {};
  for (const key of environmentKeys)
    if (process.env[key] !== undefined) environment[key] = process.env[key];
  environment.TEMP = tempDirectory;
  environment.TMP = tempDirectory;
  return {
    cwd,
    env: environment,
    shell: false,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  };
}

type SpawnImpl = (
  executable: string,
  args: readonly string[],
  options: SpawnOptions,
) => ChildProcess;
const supplierNativeSpawn: SpawnImpl = (e, a, o) => spawn(e, [...a], o);

export type SupplierRunnerOptions = {
  spawnImpl?: SpawnImpl;
  /** Injected timer so tests trigger a timeout without sleeping. Returns a cancel function. */
  setTimer?: (milliseconds: number, callback: () => void) => () => void;
  /** Kills the whole tree; the default uses taskkill on Windows and SIGKILL elsewhere. */
  killTree?: (child: ChildProcess) => void;
  /** How long a killed tree may keep its pipes open before the run is settled without it. */
  killGraceMs?: number;
};

function defaultKillTree(child: ChildProcess): void {
  if (child.pid !== undefined && process.platform === 'win32') {
    const systemRoot = process.env.SystemRoot ?? 'C:\\Windows';
    const killer = spawn(
      path.win32.join(systemRoot, 'System32', 'taskkill.exe'),
      ['/PID', String(child.pid), '/T', '/F'],
      { shell: false, windowsHide: true, stdio: 'ignore' },
    );
    killer.once('error', () => child.kill('SIGKILL'));
    return;
  }
  child.kill('SIGKILL');
}

const NEWLINE = 0x0a;
const CARRIAGE_RETURN = 0x0d;

/** The production runner: hidden, shell-free, stdin-fed, bounded and killed as a tree. */
export function createSupplierProcessRunner(
  options: SupplierRunnerOptions = {},
): SupplierProcessRunner {
  const spawnImpl = options.spawnImpl ?? supplierNativeSpawn;
  const setTimer =
    options.setTimer ??
    ((milliseconds: number, callback: () => void) => {
      const handle = setTimeout(callback, milliseconds);
      return () => clearTimeout(handle);
    });
  const killTree = options.killTree ?? defaultKillTree;
  const killGraceMs = options.killGraceMs ?? 5_000;
  return (request) =>
    new Promise<SupplierProcessResult>((resolve) => {
      if (request.signal?.aborted) {
        resolve({ kind: 'cancelled', stderr: '', stdoutBytes: 0 });
        return;
      }
      let child: ChildProcess;
      try {
        child = spawnImpl(
          request.executable,
          request.args,
          supplierSpawnOptions(request.cwd, request.environmentKeys, request.tempDirectory),
        );
      } catch {
        resolve({ kind: 'spawn_failed', stderr: '', stdoutBytes: 0 });
        return;
      }
      let pending = Buffer.alloc(0),
        stdoutBytes = 0,
        stderrTail = Buffer.alloc(0),
        stderrPending = Buffer.alloc(0),
        settled = false,
        stopped: SupplierProcessStop | null = null,
        cancelGrace: (() => void) | null = null;
      const stderrText = () => stderrTail.toString('utf8');
      const emit = (line: Buffer) => {
        const end = line.at(-1) === CARRIAGE_RETURN ? line.length - 1 : line.length;
        try {
          request.onLine(line.subarray(0, end).toString('utf8'));
        } catch {
          // A consumer fault must not leave the child running unobserved.
        }
      };
      const finish = (result: SupplierProcessResult) => {
        if (settled) return;
        settled = true;
        cancelTimer();
        cancelGrace?.();
        request.signal?.removeEventListener('abort', abort);
        resolve(result);
      };
      const stop = (reason: SupplierProcessStop) => {
        if (stopped || settled) return;
        stopped = reason;
        killTree(child);
        cancelGrace = setTimer(killGraceMs, () => {
          child.stdout?.destroy();
          child.stderr?.destroy();
          finish({ kind: reason, stderr: stderrText(), stdoutBytes });
        });
      };
      const cancelTimer = setTimer(request.timeoutMs, () => stop('timeout'));
      const abort = () => stop('cancelled');
      request.signal?.addEventListener('abort', abort, { once: true });

      child.stdout?.on('data', (chunk: Buffer) => {
        if (stopped) return;
        stdoutBytes += chunk.byteLength;
        if (stdoutBytes > request.maxStdoutBytes) return stop('output_limit');
        let buffer = pending.length ? Buffer.concat([pending, chunk]) : chunk;
        for (let index = buffer.indexOf(NEWLINE); index >= 0; index = buffer.indexOf(NEWLINE)) {
          emit(buffer.subarray(0, index));
          buffer = buffer.subarray(index + 1);
        }
        if (buffer.length > request.maxLineBytes) return stop('output_limit');
        pending = Buffer.from(buffer);
      });
      const scanStderr = (line: Buffer) => {
        const end = line.at(-1) === CARRIAGE_RETURN ? line.length - 1 : line.length;
        let matched = false;
        try {
          matched = request.stopOnStderrLine?.(line.subarray(0, end).toString('utf8')) === true;
        } catch {
          // A scanner fault never stops or hides the run.
        }
        if (matched) stop('stderr_stop');
      };
      child.stderr?.on('data', (chunk: Buffer) => {
        const joined = Buffer.concat([stderrTail, chunk]);
        stderrTail = joined.subarray(Math.max(0, joined.length - request.stderrBytes));
        if (!request.stopOnStderrLine || stopped) return;
        let buffer = Buffer.concat([stderrPending, chunk]);
        for (let index = buffer.indexOf(NEWLINE); index >= 0; index = buffer.indexOf(NEWLINE)) {
          scanStderr(buffer.subarray(0, index));
          buffer = buffer.subarray(index + 1);
          if (stopped) return;
        }
        // An endless stderr line is scanned once at the cap, then dropped.
        if (buffer.length > request.stderrBytes) {
          scanStderr(buffer.subarray(0, request.stderrBytes));
          buffer = Buffer.alloc(0);
        }
        stderrPending = Buffer.from(buffer);
      });
      // The child may exit before reading stdin; a broken pipe is not a run failure.
      child.stdin?.on('error', () => undefined);
      child.once('spawn', () => request.onSpawn?.());
      child.once('error', () => {
        if (!stopped) finish({ kind: 'spawn_failed', stderr: stderrText(), stdoutBytes });
      });
      child.once('close', (exitCode) => {
        if (!stopped && pending.length) emit(pending);
        finish(
          stopped
            ? { kind: stopped, stderr: stderrText(), stdoutBytes }
            : { kind: 'exited', exitCode, stderr: stderrText(), stdoutBytes },
        );
      });
      child.stdin?.end(request.stdin, 'utf8');
      if (request.signal?.aborted) abort();
    });
}
