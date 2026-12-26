import { SUBTITLE_RENDER_FILENAME } from '../../domain/src/subtitle-document';
import {
  VIDEO_TRANSITION_PRESETS,
  resolveVideoTransitionPreset,
} from '../../domain/src/editor-video-transitions';
import type {
  LocalRenderToolPort,
  TransitionVerificationResult,
} from '../../contracts/src/studio-render';
import { RENDER_POLICY } from '../../domain/src/local-render-compiler';
import type { PreviewAudioExtraction } from '../../contracts/src/preview-audio';
import { aiQcFrameTimes } from '../../domain/src/studio-ai-qc';
/**
 * M07 2a — the one documented process boundary for the user-installed ffmpeg/ffprobe pair
 * (design §8). This module is the only place in the product that spawns those executables, and the
 * only file the `node:child_process` lint exception names for them.
 *
 * Rules, each with a test:
 * - the pair comes only from the configured directory: no PATH lookup, download, install or
 *   substitution;
 * - `spawn` with `shell: false`, `windowsHide: true`, a fixed argument array, a minimal environment
 *   and a private working directory created per run and removed afterwards (stdout-only preview
 *   extraction instead uses the verified canonical source directory without writing files);
 * - every run has a timeout and an output cap; overrunning either kills the process tree;
 * - diagnostics are bounded and have paths redacted;
 * - a full SHA-256 session pins both binaries; every process has identity probes before and
 *   after exit, with TTL/spawn checkpoints and full hashing when metadata is unavailable;
 *   changed identity refuses the attempt. This narrows, but does not eliminate, TOCTOU.
 *
 * A child process is a failure boundary, not a sandbox: malicious media remains a parser risk.
 */
import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import {
  lstat,
  mkdir,
  mkdtemp,
  open,
  rm,
  readFile,
  realpath,
  writeFile,
  copyFile,
  statfs,
  stat,
} from 'node:fs/promises';
import { trustedMediaPath, rejectMediaReparsePath } from './media-file-boundary';
import path from 'node:path';
import {
  MEDIA_TOOLING_CHANGED,
  MEDIA_TOOLING_MISSING,
  MEDIA_TOOLING_UNSUPPORTED,
  MediaToolingError,
  type MediaProbeRun,
  type MediaToolIdentity,
  type MediaToolingIdentity,
  type MediaToolingLicence,
  type MediaToolingPort,
  type MediaToolingReadiness,
  type MediaToolingReason,
  type MediaToolingState,
} from '../../contracts/src/media-tooling';
import { editorSha256 } from '../../domain/src/editor-canonical';
import { readAudioLoudness, readFilmTrackPeaks } from '../../domain/src/audio-metering';
import { measuredLoudnessFilter } from '../../domain/src/render-loudness';
import type {
  RenderProcessRequest,
  RenderProcessResult,
  RenderOutputInspection,
} from '../../contracts/src/studio-render';
import {
  MEDIA_PROBE_PROFILE,
  MEDIA_PROBE_PROFILE_DIGEST,
  failedProbeOutcome,
  parseFfprobeDocument,
  type MediaProbeOutcome,
} from '../../domain/src/media-probe';

export const FFMPEG_EXECUTABLE = 'ffmpeg.exe';
export const FFPROBE_EXECUTABLE = 'ffprobe.exe';

/** Fixed argument arrays. Only the media path is substituted, as one `file:` argument. */
export const MEDIA_TOOL_ARGUMENTS = {
  version: ['-hide_banner', '-version'],
  encoders: ['-hide_banner', '-encoders'],
  filters: ['-hide_banner', '-filters'],
  /** An end-to-end capability check on a generated source: no file, no network. */
  capability: [
    '-hide_banner',
    '-v',
    'error',
    '-of',
    'json',
    '-f',
    'lavfi',
    '-i',
    'testsrc=duration=0.2:size=16x16:rate=10',
    '-show_entries',
    MEDIA_PROBE_PROFILE.entries,
  ],
} as const;

export function ffprobeProbeArguments(absoluteMediaPath: string): string[] {
  return [
    '-hide_banner',
    '-v',
    'error',
    '-protocol_whitelist',
    'file',
    '-of',
    'json',
    '-show_entries',
    MEDIA_PROBE_PROFILE.entries,
    '-i',
    `file:${absoluteMediaPath}`,
  ];
}

export const MEDIA_TOOL_LIMITS = {
  identityTimeoutMs: 15_000,
  identityOutputBytes: 4 * 1024 * 1024,
  probeTimeoutMs: 120_000,
  probeOutputBytes: 64 * 1024 * 1024,
  stderrBytes: 8 * 1024,
  // Bounded single-run Pass-0 telemetry, not arbitrary-length streaming: larger filter
  // stderr fails closed with output_limit (QC_PROBE_FAILED).
  qcStderrBytes: 16 * 1024 * 1024,
  diagnosticCharacters: 1024,
} as const;

export type MediaProcessRequest = {
  executable: string;
  args: readonly string[];
  cwd: string;
  timeoutMs: number;
  maxOutputBytes: number;
  maxStderrBytes?: number;
  signal?: AbortSignal;
};
export type MediaProcessResult =
  | { kind: 'exited'; exitCode: number | null; stdout: Buffer; stderr: Buffer }
  | { kind: 'timeout'; stderr: Buffer }
  | { kind: 'output_limit'; stderr: Buffer }
  | { kind: 'cancelled'; stderr: Buffer }
  | { kind: 'spawn_failed'; stderr: Buffer };
export type MediaProcessRunner = (request: MediaProcessRequest) => Promise<MediaProcessResult>;

/** The exact options every media-tool spawn uses. Exported so tests can assert them. */
export function mediaSpawnOptions(cwd: string): SpawnOptions {
  const environment: NodeJS.ProcessEnv = {};
  // Windows needs SystemRoot to load system DLLs; no other parent variable is copied here. libuv
  // still adds its required set (PATH, USERNAME, USERDOMAIN, …) to the child on Windows (KI-249).
  for (const key of ['SystemRoot', 'windir'])
    if (process.env[key] !== undefined) environment[key] = process.env[key];
  environment.TEMP = cwd;
  environment.TMP = cwd;
  return {
    cwd,
    env: environment,
    shell: false,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  };
}

type SpawnImpl = (
  executable: string,
  args: readonly string[],
  options: SpawnOptions,
) => ChildProcess;
const mediaNativeSpawn: SpawnImpl = (e, a, o) => spawn(e, [...a], o);

export function previewStripArguments(
  media: string,
  indices: readonly number[],
  output: string,
): string[] {
  if (
    !indices.length ||
    indices.length > 32 ||
    indices.some(
      (n, i) => !Number.isSafeInteger(n) || n < 0 || (i > 0 && n <= (indices[i - 1] ?? -1)),
    )
  )
    throw new MediaToolingError('PREVIEW_STRIP_INVALID');
  const select = indices.map((n) => `eq(n\\,${String(n)})`).join('+');
  return [
    '-hide_banner',
    '-nostdin',
    '-v',
    'error',
    '-protocol_whitelist',
    'file',
    '-i',
    `file:${media}`,
    '-an',
    '-sn',
    '-dn',
    '-vf',
    `select='${select}',scale=-2:120,tile=${String(indices.length)}x1`,
    '-frames:v',
    '1',
    '-fps_mode',
    'vfr',
    '-q:v',
    '5',
    output,
  ];
}
export type SpawnRunnerOptions = {
  spawnImpl?: SpawnImpl;
  /** Injected timer so tests trigger a timeout without sleeping. Returns a cancel function. */
  setTimer?: (milliseconds: number, callback: () => void) => () => void;
  /** Kills the whole tree; the default uses taskkill on Windows and SIGKILL elsewhere. */
  killTree?: (child: ChildProcess) => void;
  /** Numeric-only local instrumentation; stderr and paths never cross this callback. */
  onRenderMetrics?: (metrics: {
    wallMs: number;
    inputCount: number;
    argvChars: number;
    peakRssBytes: number | null;
    kind: RenderProcessResult['kind'];
    exitCode: number | null;
  }) => void;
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

/** The production runner: hidden, shell-free, bounded and killed as a tree on overrun. */
export function createSpawnRunner(options: SpawnRunnerOptions = {}): MediaProcessRunner {
  const spawnImpl: SpawnImpl = options.spawnImpl ?? mediaNativeSpawn;
  const setTimer =
    options.setTimer ??
    ((milliseconds: number, callback: () => void) => {
      const handle = setTimeout(callback, milliseconds);
      return () => clearTimeout(handle);
    });
  const killTree = options.killTree ?? defaultKillTree;
  return (request) =>
    new Promise<MediaProcessResult>((resolve) => {
      if (request.signal?.aborted) {
        resolve({ kind: 'cancelled', stderr: Buffer.alloc(0) });
        return;
      }
      let child: ChildProcess;
      try {
        child = spawnImpl(request.executable, request.args, mediaSpawnOptions(request.cwd));
      } catch {
        resolve({ kind: 'spawn_failed', stderr: Buffer.alloc(0) });
        return;
      }
      const stdout: Buffer[] = [];
      const stderr: Buffer[] = [];
      let total = 0,
        stderrKept = 0,
        settled = false,
        stopped: 'timeout' | 'output_limit' | 'cancelled' | null = null;
      const stderrBuffer = () => Buffer.concat(stderr);
      const stop = (reason: 'timeout' | 'output_limit' | 'cancelled') => {
        if (stopped || settled) return;
        stopped = reason;
        killTree(child);
      };
      const cancelTimer = setTimer(request.timeoutMs, () => stop('timeout'));
      const abort = () => stop('cancelled');
      request.signal?.addEventListener('abort', abort, { once: true });
      const finish = (result: MediaProcessResult) => {
        if (settled) return;
        settled = true;
        cancelTimer();
        request.signal?.removeEventListener('abort', abort);
        resolve(result);
      };
      child.stdout?.on('data', (chunk: Buffer) => {
        if (stopped !== null || settled) return;
        total += chunk.byteLength;
        if (total > request.maxOutputBytes) return stop('output_limit');
        if (!stopped) stdout.push(chunk);
      });
      child.stderr?.on('data', (chunk: Buffer) => {
        if (stopped !== null || settled) return;
        total += chunk.byteLength;
        if (total > request.maxOutputBytes) return stop('output_limit');
        if (request.maxStderrBytes !== undefined) {
          if (stderrKept + chunk.byteLength > request.maxStderrBytes) return stop('output_limit');
          stderr.push(chunk);
          stderrKept += chunk.byteLength;
          return;
        }
        const room = MEDIA_TOOL_LIMITS.stderrBytes - stderrKept;
        if (room > 0) {
          stderr.push(chunk.subarray(0, room));
          stderrKept += Math.min(room, chunk.byteLength);
        }
      });
      child.once('error', () => finish({ kind: 'spawn_failed', stderr: stderrBuffer() }));
      child.once('close', (exitCode) =>
        finish(
          stopped
            ? { kind: stopped, stderr: stderrBuffer() }
            : { kind: 'exited', exitCode, stdout: Buffer.concat(stdout), stderr: stderrBuffer() },
        ),
      );
      if (request.signal?.aborted) abort();
    });
}

/** Long-running output is a progress stream, never a whole stdout Buffer. */
export function createRenderRunner(options: SpawnRunnerOptions = {}) {
  const spawnImpl = options.spawnImpl ?? mediaNativeSpawn,
    killTree = options.killTree ?? defaultKillTree;
  return (request: RenderProcessRequest): Promise<RenderProcessResult> =>
    new Promise((resolve) => {
      const known = [request.directory, request.cwd, request.output, ...request.inputs],
        started = performance.now();
      let resolvedArgs: readonly string[] = [],
        benchmarkTail = '',
        benchmarkPeak: number | null = null;
      const done = (kind: RenderProcessResult['kind'], exitCode: number | null, stderr: string) => {
        if (options.onRenderMetrics && resolvedArgs.length) {
          const peak = /bench:\s*maxrss=(\d+)K?i?B/iu.exec(benchmarkTail);
          options.onRenderMetrics({
            wallMs: performance.now() - started,
            inputCount: resolvedArgs.filter((arg) => arg === '-i').length,
            argvChars: resolvedArgs.join(' ').length,
            peakRssBytes: benchmarkPeak ?? (peak ? Number(peak[1]) * 1024 : null),
            kind,
            exitCode,
          });
        }
        const analysis = request.loudnessAnalysis;
        const diagnostic = analysis
          ? stderr.slice(-MEDIA_TOOL_LIMITS.diagnosticCharacters)
          : stderr;
        const safeDiagnostic =
          analysis?.trackIds && kind === 'exited' && exitCode === 0
            ? [
                stderr.match(/\{[^{}]*"input_i"[^{}]*\}/gu)?.at(-1) ?? '',
                ...stderr.matchAll(
                  /\[astats@filmtrack\d+ @ (?:0x)?[0-9a-f]+\] Peak level dB: (?:-inf|-?\d+(?:\.\d+)?)/gu,
                ),
              ].join('\n')
            : redactDiagnostic(diagnostic, known);
        resolve({ kind, exitCode, diagnostic: safeDiagnostic });
      };
      if (request.signal.aborted) {
        done('cancelled', null, '');
        return;
      }
      let child: ChildProcess;
      const args = request.arguments.map((arg) => {
        if (arg === 'file:output') return `file:${request.output}`;
        const planned =
          /^file:plan:(film-(?:video|bed|key-\d{1,3})\.ffconcat|film-filters\.txt)$/u.exec(arg);
        if (planned?.[1]) {
          if (
            !request.filePlan ||
            (planned[1] !== 'film-filters.txt' &&
              !request.filePlan.lists.some((list) => list.name === planned[1]))
          )
            throw new MediaToolingError('render_source_unavailable');
          const file = path.join(request.cwd, planned[1]);
          return planned[1] === 'film-filters.txt' ? file : `file:${file}`;
        }
        const input = /^file:input:(\d+)$/u.exec(arg);
        if (input) {
          const file = request.inputs[Number(input[1])];
          if (!file) throw new MediaToolingError('render_source_unavailable');
          return `file:${file}`;
        }
        return arg;
      });
      resolvedArgs = args;
      try {
        child = spawnImpl(
          path.win32.join(request.directory, FFMPEG_EXECUTABLE),
          args,
          mediaSpawnOptions(request.cwd),
        );
      } catch {
        done('spawn_failed', null, '');
        return;
      }
      let stopped: RenderProcessResult['kind'] | null = null,
        stderr = '',
        line = '',
        settled = false;
      const stop = (kind: RenderProcessResult['kind']) => {
        if (settled || stopped) return;
        stopped = kind;
        killTree(child);
      };
      const abort = () => stop('cancelled');
      request.signal.addEventListener('abort', abort, { once: true });
      const cancelTimer = options.setTimer
        ? options.setTimer(request.timeoutMs, () => stop('timeout'))
        : (() => {
            const timer = setTimeout(() => stop('timeout'), request.timeoutMs);
            return () => clearTimeout(timer);
          })();
      child.stdout?.on('data', (chunk: Buffer) => {
        if (stopped || settled) return;
        line += chunk.toString('utf8');
        for (let end = line.indexOf('\n'); end >= 0; end = line.indexOf('\n')) {
          const entry = line.slice(0, end).trim();
          line = line.slice(end + 1);
          const frame = /^frame=(\d{1,15})$/u.exec(entry);
          if (frame) {
            const n = Number(frame[1]);
            if (Number.isSafeInteger(n))
              try {
                request.progress(n);
              } catch {
                stop('cancelled');
              }
          }
          const time = /^out_time_(?:us|ms)=(\d{1,18})$/u.exec(entry);
          // FFmpeg's historical out_time_ms field is microseconds too. Frame parsing above is
          // unchanged; only explicitly audio-only requests opt into the elapsed-sample clock.
          if (time && request.audioProgressFps) {
            const n = Math.floor(
              (Number(time[1]) * request.audioProgressFps.num) /
                (1000000 * request.audioProgressFps.den),
            );
            if (Number.isSafeInteger(n))
              try {
                request.progress(n);
              } catch {
                stop('cancelled');
              }
          }
        }
        if (line.length > 4096) stop('output_limit');
      });
      child.stderr?.on('data', (chunk: Buffer) => {
        if (options.onRenderMetrics) {
          const text = benchmarkTail + chunk.toString('utf8');
          const peak = /bench:\s*maxrss=(\d+)K?i?B/iu.exec(text);
          if (peak) benchmarkPeak = Number(peak[1]) * 1024;
          benchmarkTail = text.slice(-512);
        }
        // loudnorm prints its measurement JSON at EOF, after potentially verbose input metadata.
        if (request.loudnessAnalysis) {
          stderr = (stderr + chunk.toString('utf8')).slice(-MEDIA_TOOL_LIMITS.stderrBytes);
          return;
        }
        const room = MEDIA_TOOL_LIMITS.stderrBytes - stderr.length;
        if (room > 0) stderr += chunk.toString('utf8').slice(0, room);
      });
      const finish = (kind: RenderProcessResult['kind'], code: number | null) => {
        if (settled) return;
        settled = true;
        cancelTimer();
        request.signal.removeEventListener('abort', abort);
        done(kind, code, stderr);
      };
      child.once('error', () => finish('spawn_failed', null));
      child.once('close', (code) => finish(stopped ?? 'exited', code));
      if (request.signal.aborted) abort();
    });
}

/** Owned attempt-local manifests and RF64 zero PCM. No subprocess, source import or managed asset.
 * The only external list members are the already verified request.inputs; names are generated. */
export async function materializeRenderFilePlan(request: RenderProcessRequest) {
  await rejectMediaReparsePath(request.cwd);
  for (const file of request.inputs) await trustedMediaPath(file, request.trustedRoots ?? []);
  const plan = request.filePlan;
  if (!plan) return;
  const root = path.resolve(request.cwd),
    folder = await lstat(root);
  if (!folder.isDirectory() || folder.isSymbolicLink() || plan.filterGraph.length > 2097152)
    throw new MediaToolingError('render_attempt_invalid');
  const silence = new Map<string, string>();
  const remaining = await statfs(root, { bigint: true });
  let available = remaining.bavail * remaining.bsize;
  const writeSilence = async (samples: string) => {
    if (!/^[1-9][0-9]{0,18}$/u.test(samples))
      throw new MediaToolingError('render_source_unavailable');
    const old = silence.get(samples);
    if (old) return old;
    const count = BigInt(samples),
      bytes = count * 8n;
    if (bytes + 80n > available || bytes > 18446744073709551535n)
      throw new MediaToolingError('render_process_failed');
    available -= bytes + 80n;
    const name = `film-silence-${String(silence.size)}.wav`,
      file = path.join(root, name),
      header = Buffer.alloc(80);
    header.write('RF64', 0);
    header.writeUInt32LE(0xffffffff, 4);
    header.write('WAVEds64', 8);
    header.writeUInt32LE(28, 16);
    header.writeBigUInt64LE(bytes + 72n, 20);
    header.writeBigUInt64LE(bytes, 28);
    header.writeBigUInt64LE(count, 36);
    header.writeUInt32LE(0, 44);
    header.write('fmt ', 48);
    header.writeUInt32LE(16, 52);
    header.writeUInt16LE(3, 56);
    header.writeUInt16LE(2, 58);
    header.writeUInt32LE(48000, 60);
    header.writeUInt32LE(384000, 64);
    header.writeUInt16LE(8, 68);
    header.writeUInt16LE(32, 70);
    header.write('data', 72);
    header.writeUInt32LE(0xffffffff, 76);
    const handle = await open(file, 'wx'),
      zero = Buffer.alloc(65536);
    try {
      await handle.writeFile(header);
      let left = bytes;
      while (left > 0n) {
        if (request.signal.aborted) throw new MediaToolingError('render_cancelled');
        const chunk = Number(left > 65536n ? 65536n : left);
        await handle.writeFile(zero.subarray(0, chunk));
        left -= BigInt(chunk);
      }
    } finally {
      await handle.close();
    }
    silence.set(samples, name);
    return name;
  };
  const names = new Set<string>();
  for (const list of plan.lists) {
    if (
      !/^film-(?:video|bed|key-\d{1,3})\.ffconcat$/u.test(list.name) ||
      names.has(list.name) ||
      !list.entries.length
    )
      throw new MediaToolingError('render_attempt_invalid');
    names.add(list.name);
    const lines = ['ffconcat version 1.0'];
    for (const entry of list.entries) {
      if (request.signal.aborted) throw new MediaToolingError('render_cancelled');
      let file: string;
      if ('silenceSamples' in entry) file = await writeSilence(entry.silenceSamples);
      else {
        if (!Number.isSafeInteger(entry.inputIndex) || entry.inputIndex < 0)
          throw new MediaToolingError('render_source_unavailable');
        const verified = request.inputs[entry.inputIndex];
        if (!verified || !path.isAbsolute(verified))
          throw new MediaToolingError('render_source_unavailable');
        const canonical = await trustedMediaPath(verified, request.trustedRoots ?? []);
        file = `file:${canonical.replaceAll('\\', '/')}`;
      }
      if (/[\r\n\0']/u.test(file)) throw new MediaToolingError('render_input_path_unsupported');
      lines.push(`file '${file.replaceAll("'", "'\\''")}'`);
      if ('durationUs' in entry && entry.durationUs !== undefined) {
        if (!/^[1-9][0-9]{0,18}$/u.test(entry.durationUs))
          throw new MediaToolingError('render_source_unavailable');
        const us = BigInt(entry.durationUs);
        lines.push(`duration ${String(us / 1000000n)}.${String(us % 1000000n).padStart(6, '0')}`);
      }
    }
    await writeFile(path.join(root, list.name), lines.join('\n') + '\n', { flag: 'wx' });
  }
  if (plan.subtitleSrt !== undefined) {
    const fonts = path.join(root, 'film-subtitle-fonts');
    await mkdir(fonts);
    // The adapter supplies the local Arial file for libass on Windows; cue text and project paths
    // never become filter arguments.
    const configured = process.env.ECHOO_SUBTITLE_FONT_FILE;
    const font =
      configured ??
      (process.platform === 'win32'
        ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'Fonts', 'arial.ttf')
        : undefined);
    if (font) await copyFile(font, path.join(fonts, 'arial' + path.extname(font)));
    await writeFile(path.join(root, SUBTITLE_RENDER_FILENAME), plan.subtitleSrt, { flag: 'wx' });
  }
  await writeFile(path.join(root, 'film-filters.txt'), plan.filterGraph, { flag: 'wx' });
}

export type MediaFileStat = { kind: 'file' | 'directory' | 'other'; size: number };
export type BinaryFileIdentity = {
  canonicalPath: string;
  dev: bigint;
  ino: bigint;
  size: bigint;
  mtimeNs: bigint;
  ctimeNs: bigint;
};
const identityFields = ['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs'] as const;
const sameIdentity = (a: BinaryFileIdentity, b: BinaryFileIdentity) =>
  a.canonicalPath === b.canonicalPath && identityFields.every((key) => a[key] === b[key]);
const usableIdentity = (a: BinaryFileIdentity) =>
  identityFields.every((key) => typeof a[key] === 'bigint' && a[key] > 0n);
export const MAX_SESSION_AGE_MS = 10 * 60 * 1000;
export const MAX_FAST_PROBES_PER_FULL_HASH = 64;
type VerifiedToolchainSession = {
  directory: string;
  snapshots: BinaryFileIdentity[] | null;
  fastProbeEligible: boolean;
  lastFullHashAtMs: number;
  spawnsSinceFullHash: number;
  digests: { ffmpeg: string; ffprobe: string };
};
export type MediaToolingFiles = {
  binaryIdentity?(target: string, directory: string): Promise<BinaryFileIdentity>;
  /** lstat: a symbolic link is `other`, never followed. */
  stat(target: string): Promise<MediaFileStat | null>;
  sha256(target: string, onBytes?: (count: number) => void): Promise<string>;
  readHead(target: string, bytes: number): Promise<Buffer>;
  makeWorkDirectory(): Promise<string>;
  removeWorkDirectory(directory: string): Promise<void>;
};

export function nodeMediaToolingFiles(workRoot: string): MediaToolingFiles {
  return {
    async binaryIdentity(target, directory) {
      const canonicalPath = await trustedMediaPath(target, [directory]);
      const info = await stat(canonicalPath, { bigint: true });
      return {
        canonicalPath,
        dev: info.dev,
        ino: info.ino,
        size: info.size,
        mtimeNs: info.mtimeNs,
        ctimeNs: info.ctimeNs,
      };
    },
    async stat(target) {
      try {
        const info = await lstat(target);
        return {
          kind: info.isFile() ? 'file' : info.isDirectory() ? 'directory' : 'other',
          size: info.size,
        };
      } catch {
        return null;
      }
    },
    sha256: (target, onBytes) =>
      new Promise<string>((resolve, reject) => {
        const hash = createHash('sha256');
        createReadStream(target)
          .on('data', (chunk) => {
            hash.update(chunk);
            onBytes?.(chunk.length);
          })
          .once('error', reject)
          .once('end', () => resolve(hash.digest('hex')));
      }),
    async readHead(target, bytes) {
      const handle = await open(target, 'r');
      try {
        const buffer = Buffer.alloc(bytes);
        const { bytesRead } = await handle.read(buffer, 0, bytes, 0);
        return buffer.subarray(0, bytesRead);
      } finally {
        await handle.close();
      }
    },
    async makeWorkDirectory() {
      await mkdir(workRoot, { recursive: true });
      return mkdtemp(path.join(workRoot, 'run-'));
    },
    async removeWorkDirectory(directory) {
      await rm(directory, { recursive: true, force: true });
    },
  };
}

/** Machine type from the PE header, without executing anything. */
export function peArchitecture(head: Buffer): MediaToolIdentity['architecture'] | null {
  if (head.length < 0x40 || head.toString('latin1', 0, 2) !== 'MZ') return null;
  const offset = head.readUInt32LE(0x3c);
  if (offset + 6 > head.length || head.toString('latin1', offset, offset + 4) !== 'PE\0\0')
    return null;
  const machine = head.readUInt16LE(offset + 4);
  return machine === 0x8664
    ? 'x64'
    : machine === 0xaa64
      ? 'arm64'
      : machine === 0x14c
        ? 'x86'
        : null;
}

export function licenceFromConfiguration(configuration: string): MediaToolingLicence {
  const flags = new Set(configuration.split(/\s+/u));
  if (flags.has('--enable-nonfree')) return 'nonfree';
  const v3 = flags.has('--enable-version3');
  if (flags.has('--enable-gpl')) return v3 ? 'gpl_v3' : 'gpl';
  return v3 ? 'lgpl_v3' : 'lgpl';
}

/** Removes absolute paths and the known private locations; then bounds the length. */
export function redactDiagnostic(text: string, known: readonly string[]): string {
  let redacted = text;
  for (const value of known) if (value.length > 2) redacted = redacted.split(value).join('<path>');
  redacted = redacted
    .replace(/file:[^\s"']+/giu, '<path>')
    .replace(/\\\\[^\s"']+/gu, '<path>')
    .replace(/\b[A-Za-z]:[\\/][^\s"']*/gu, '<path>')
    .replace(/[^\S\n]+/gu, ' ')
    .trim();
  return redacted.length > MEDIA_TOOL_LIMITS.diagnosticCharacters
    ? `${redacted.slice(0, MEDIA_TOOL_LIMITS.diagnosticCharacters)}…`
    : redacted;
}

function listedNames(output: string): string[] {
  // `-encoders` / `-filters` rows: flags column, then the name. Header rows contain '='.
  const names = new Set<string>();
  for (const line of output.split(/\r?\n/u)) {
    const match = /^\s*[A-Z.|]{2,8}\s+([A-Za-z0-9_-]{1,64})\s/u.exec(line);
    if (match?.[1] && !line.includes('=')) names.add(match[1]);
    if (names.size >= 4096) break;
  }
  return [...names].sort();
}

type Verified = {
  directory: string;
  readiness: MediaToolingReadiness;
};

export type FfmpegToolchainOptions = {
  runner: MediaProcessRunner;
  files: MediaToolingFiles;
  now: () => Date;
  renderRunner?: ReturnType<typeof createRenderRunner>;
};

/** The paired-binary adapter behind {@link MediaToolingPort}. */
export class FfmpegToolchain implements MediaToolingPort {
  public async verifyTransitionPreset(
    input: Parameters<NonNullable<LocalRenderToolPort['verifyTransitionPreset']>>[0],
  ): Promise<TransitionVerificationResult> {
    const allowed = VIDEO_TRANSITION_PRESETS.flatMap((p) => {
      const directions =
        p.presetId === 'wipe' || p.presetId === 'slide'
          ? (['left', 'right', 'up', 'down'] as const)
          : [null];
      return directions.flatMap((direction) => {
        const preset = resolveVideoTransitionPreset(p.presetId, 1, { direction, softness: null });
        return preset ? [preset.ffmpegTransition] : [];
      });
    });
    if (!allowed.includes(input.ffmpegTransition))
      return {
        verified: false,
        frames: 0,
        startLuma: 0,
        midLuma: 0,
        endLuma: 0,
        diagnostic: 'unsupported_preset',
      };
    return this.withWorkDirectory(async (cwd) => {
      const source = (color: string, label: string) =>
        `color=c=${color}:s=64x64:r=24/1:d=0.166666666667,trim=start_frame=0:end_frame=4,setpts=PTS-STARTPTS,setsar=1,format=rgba[${label}]`;
      const graph = `${source('0x101010', 'v0')};${source('0xf0f0f0', 'v1')};[v0][v1]xfade=transition=${input.ffmpegTransition}:duration=0.083333333333:offset=0.083333333333,format=gray[out]`;
      const result = await this.verifiedRun(
        input.directory,
        () =>
          this.options.runner({
            executable: path.win32.join(input.directory, FFMPEG_EXECUTABLE),
            args: [
              '-nostdin',
              '-hide_banner',
              '-v',
              'error',
              '-filter_complex_threads',
              '1',
              '-filter_complex',
              graph,
              '-map',
              '[out]',
              '-frames:v',
              '6',
              '-f',
              'rawvideo',
              'pipe:1',
            ],
            cwd,
            timeoutMs: 15000,
            maxOutputBytes: 65536,
          }),
        input.binaryDigests,
      );
      const stdout = result.kind === 'exited' ? result.stdout : Buffer.alloc(0);
      const size = 64 * 64;
      const mean = (frame: number) => {
        const bytes = stdout.subarray(frame * size, (frame + 1) * size);
        return bytes.length === size ? bytes.reduce((sum, value) => sum + value, 0) / size : 0;
      };
      const startLuma = mean(0),
        endLuma = mean(5),
        midLuma = (mean(2) + mean(3)) / 2;
      const behavior =
        input.ffmpegTransition === 'fadeblack'
          ? mean(3) > startLuma && mean(3) < (startLuma + endLuma) / 2
          : input.ffmpegTransition === 'fadewhite'
            ? mean(3) > endLuma
            : mean(3) > startLuma && mean(3) < endLuma;
      const verified =
        result.kind === 'exited' &&
        result.exitCode === 0 &&
        stdout.byteLength === 6 * size &&
        startLuma < 40 &&
        endLuma > 200 &&
        behavior;
      return {
        verified,
        frames: Math.floor(stdout.byteLength / size),
        startLuma,
        midLuma,
        endLuma,
        ...(!verified
          ? {
              diagnostic:
                redactDiagnostic(result.stderr.toString('utf8'), [input.directory, cwd]) ||
                'transition_fixture_mismatch',
            }
          : {}),
      };
    });
  }
  public async extractPreviewAudio(input: PreviewAudioExtraction): Promise<Uint8Array> {
    const duration = input.chunkDurationSec ?? 10;
    if (
      ![1, 10].includes(duration) ||
      !Number.isInteger(input.chunkIndex) ||
      input.chunkIndex < 0 ||
      input.chunkIndex > 7200 / duration
    )
      throw new MediaToolingError('INVALID_INPUT');
    const samples = duration * 48000;
    // Match compiler G1.5b: decoder priming runs from stream start; only decoded samples trim.
    // Input seeking, including -ss 0, changes AAC priming/coordinates across independent chunks.
    const trim = input.chunkIndex * samples;
    const result = await this.verifiedRun(input.directory, async () => {
      // Resolve inside the identity-fenced callback, immediately before starting the process.
      const source = await trustedMediaPath(input.absoluteMediaPath, [input.managedRoot]);
      const cwd = path.dirname(source);
      await rejectMediaReparsePath(cwd);
      const canonicalCwd = await realpath(cwd),
        cwdStat = await lstat(canonicalCwd);
      const relative = path.relative(await realpath(input.managedRoot), canonicalCwd);
      if (
        cwdStat.isSymbolicLink() ||
        !cwdStat.isDirectory() ||
        relative === '..' ||
        relative.startsWith('..' + path.sep) ||
        path.isAbsolute(relative)
      )
        throw new MediaToolingError('render_source_unavailable');
      return this.options.runner({
        executable: path.win32.join(input.directory, FFMPEG_EXECUTABLE),
        args: [
          '-nostdin',
          '-hide_banner',
          '-v',
          'error',
          '-protocol_whitelist',
          'file',
          '-i',
          `file:${source}`,
          '-map',
          '0:a:0',
          '-vn',
          '-af',
          `asetpts=PTS-STARTPTS,aresample=48000,aformat=sample_fmts=flt:channel_layouts=stereo,atrim=start_sample=${String(trim)}:end_sample=${String(trim + samples)},asetpts=N/SR/TB,apad=whole_len=${String(samples)},atrim=end_sample=${String(samples)}`,
          '-ac',
          '2',
          '-ar',
          '48000',
          '-c:a',
          'pcm_s16le',
          '-f',
          'wav',
          'pipe:1',
        ],
        cwd: canonicalCwd,
        signal: input.signal,
        timeoutMs: 30000,
        maxOutputBytes: 1921000,
      });
    });
    if (result.kind !== 'exited' || result.exitCode !== 0)
      throw new MediaToolingError('PREVIEW_AUDIO_FAILED');
    return result.stdout;
  }
  private readonly checks = new Map<string, Verified>();
  private session: VerifiedToolchainSession | null = null;
  private identityTail: Promise<void> = Promise.resolve();
  public readonly identityMetrics = {
    fullHashCount: 0,
    fastProbeCount: 0,
    invalidationCount: 0,
    fallbackCount: 0,
    bytesHashed: 0,
  };

  public constructor(private readonly options: FfmpegToolchainOptions) {}
  public async render(request: RenderProcessRequest): Promise<RenderProcessResult> {
    await materializeRenderFilePlan(request);
    try {
      let trackPeaks: ReturnType<typeof readFilmTrackPeaks> | undefined;
      if (request.loudnessAnalysis) {
        const analysis = {
          ...request,
          arguments: request.loudnessAnalysis.arguments,
          progress: () => undefined,
        };
        const measured = await this.verifiedRun(
          request.directory,
          () => (this.options.renderRunner ?? createRenderRunner())(analysis),
          request.binaryDigests,
        );
        if (measured.kind !== 'exited' || measured.exitCode !== 0) return measured;
        // The measurement pass has no seed values and runs the dynamic filter. Keep the new
        // Film profile on that algorithm so short-program gating matches both passes.
        const filter = measuredLoudnessFilter(
          measured.diagnostic,
          request.loudnessAnalysis.trackIds ? 'dynamic' : 'auto',
        );
        if (request.loudnessAnalysis.trackIds)
          trackPeaks = readFilmTrackPeaks(measured.diagnostic, request.loudnessAnalysis.trackIds);
        const replace = (value: string) =>
          value.replaceAll('loudnorm=I=-14:TP=-1.5:LRA=11:print_format=json', `loudnorm=${filter}`);
        request = {
          ...request,
          arguments: request.arguments.map(replace),
          ...(request.filePlan
            ? {
                filePlan: {
                  ...request.filePlan,
                  filterGraph: replace(request.filePlan.filterGraph),
                },
              }
            : {}),
        };
        if (request.filePlan)
          await writeFile(
            path.join(request.cwd, 'film-filters.txt'),
            request.filePlan.filterGraph,
            'utf8',
          );
      }
      const rendered = await this.verifiedRun(
        request.directory,
        () => (this.options.renderRunner ?? createRenderRunner())(request),
        request.binaryDigests,
      );
      if (!trackPeaks || rendered.kind !== 'exited' || rendered.exitCode !== 0) return rendered;
      const finalLoudness = await this.measureAudioLoudness(
        request.directory,
        request.output,
        request.signal,
        request.binaryDigests,
      );
      return { ...rendered, audioReceipt: { tracks: trackPeaks, finalLoudness } };
    } catch (error) {
      if (error instanceof MediaToolingError && error.code === MEDIA_TOOLING_CHANGED)
        throw new MediaToolingError('render_toolchain_changed');
      throw error;
    }
  }
  public async measureAudioLoudness(
    directory: string,
    file: string,
    signal?: AbortSignal,
    binaryDigests?: { ffmpeg: string; ffprobe: string },
  ) {
    return this.withWorkDirectory(async (cwd) => {
      const result = await this.verifiedRun(
        directory,
        () =>
          this.options.runner({
            executable: path.win32.join(directory, FFMPEG_EXECUTABLE),
            args: [
              '-hide_banner',
              '-nostdin',
              '-nostats',
              '-v',
              'info',
              '-protocol_whitelist',
              'file',
              '-i',
              `file:${file}`,
              '-map',
              '0:a:0',
              '-vn',
              '-af',
              'loudnorm=I=-14:TP=-1.5:LRA=11:print_format=json',
              '-f',
              'null',
              '-',
            ],
            cwd,
            timeoutMs: RENDER_POLICY.timeoutMs,
            maxOutputBytes: MEDIA_TOOL_LIMITS.probeOutputBytes,
            ...(signal ? { signal } : {}),
          }),
        binaryDigests,
      );
      if (result.kind !== 'exited' || result.exitCode !== 0)
        throw new MediaToolingError('render_process_failed');
      return readAudioLoudness(result.stderr.toString('utf8'));
    });
  }
  public async inspectRender(
    directory: string,
    file: string,
    signal?: AbortSignal,
    binaryDigests?: { ffmpeg: string; ffprobe: string },
  ): Promise<RenderOutputInspection> {
    return this.withWorkDirectory(async (cwd) => {
      const run = async (extra: string[]) => {
        const result = await this.verifiedRun(
          directory,
          () =>
            this.options.runner({
              executable: path.win32.join(directory, FFPROBE_EXECUTABLE),
              args: [
                '-v',
                'error',
                '-protocol_whitelist',
                'file',
                ...extra,
                '-of',
                'json',
                '-i',
                `file:${file}`,
              ],
              cwd,
              timeoutMs: MEDIA_TOOL_LIMITS.probeTimeoutMs,
              maxOutputBytes: MEDIA_TOOL_LIMITS.probeOutputBytes,
              ...(signal ? { signal } : {}),
            }),
          binaryDigests,
        );
        if (result.kind === 'cancelled') throw new MediaToolingError('render_cancelled');
        if (result.kind !== 'exited' || result.exitCode !== 0)
          throw new MediaToolingError('render_qc_mismatch');
        return JSON.parse(result.stdout.toString('utf8')) as Record<string, unknown>;
      };
      const metadata = await run([
        '-count_frames',
        '-show_entries',
        'stream=codec_type,codec_name,width,height,pix_fmt,avg_frame_rate,nb_read_frames,sample_rate,channels,start_time,duration_ts,time_base',
      ]);
      const rows = Array.isArray(metadata.streams)
        ? (metadata.streams as Array<Record<string, unknown>>)
        : [];
      const streams = rows.map((s) => ({
        kind: String(s.codec_type),
        codec: String(s.codec_name),
        width: typeof s.width === 'number' ? s.width : null,
        height: typeof s.height === 'number' ? s.height : null,
        pixelFormat: typeof s.pix_fmt === 'string' ? s.pix_fmt : null,
        fps: typeof s.avg_frame_rate === 'string' ? s.avg_frame_rate : null,
        frames: typeof s.nb_read_frames === 'string' ? s.nb_read_frames : null,
        sampleRate: s.sample_rate === undefined ? null : Number(s.sample_rate),
        channels: typeof s.channels === 'number' ? s.channels : null,
        startTime: s.start_time === undefined ? null : Number(s.start_time),
        durationSamples:
          s.time_base === '1/48000' && typeof s.duration_ts === 'number' ? s.duration_ts : null,
      }));
      if (!streams.some((s) => s.kind === 'audio'))
        return { streams, decodedSamples: 0, firstAudioTime: null };
      const audio = await run([
        '-select_streams',
        'a:0',
        '-show_frames',
        '-show_entries',
        'frame=nb_samples,pts_time',
      ]);
      const frames = Array.isArray(audio.frames)
        ? (audio.frames as Array<Record<string, unknown>>)
        : [];
      const decodedSamples = frames.reduce(
        (n, f) => n + (typeof f.nb_samples === 'number' ? f.nb_samples : 0),
        0,
      );
      const first = frames[0]?.pts_time;
      return {
        streams,
        decodedSamples,
        firstAudioTime: typeof first === 'string' ? Number(first) : null,
      };
    });
  }

  public async renderPreviewStrip(
    directory: string,
    absoluteMediaPath: string,
    frameIndices: readonly number[],
  ): Promise<Uint8Array> {
    return this.withWorkDirectory(async (cwd) => {
      const output = path.join(cwd, 'strip.jpg');
      const result = await this.verifiedRun(directory, () =>
        this.options.runner({
          executable: path.win32.join(directory, FFMPEG_EXECUTABLE),
          args: previewStripArguments(absoluteMediaPath, frameIndices, output),
          cwd,
          timeoutMs: 30_000,
          maxOutputBytes: 1_000_000,
        }),
      );
      if (result.kind !== 'exited' || result.exitCode !== 0)
        throw new MediaToolingError('PREVIEW_STRIP_FAILED');
      const info = await lstat(output);
      if (!info.isFile() || info.size > 8_000_000)
        throw new MediaToolingError('PREVIEW_STRIP_FAILED');
      return readFile(output);
    });
  }

  /** Individual JPEG q85 evidence; never enlarge a source, long side at most 1024. */
  public async extractAiQcFrames(
    directory: string,
    media: string,
    outputDirectory: string,
    count: number,
    signal: AbortSignal,
    cut?: {
      times?: number[];
      dense?: boolean;
      still?: boolean;
      longSide?: 512;
      label?: boolean;
      clampLastFrame?: boolean;
    },
  ): Promise<number[]> {
    if (this.cached(directory)?.state !== 'ready') await this.check(directory);
    const run = (executable: string, args: string[]) =>
      this.verifiedRun(directory, () =>
        this.options.runner({
          executable: path.win32.join(directory, executable),
          args,
          cwd: outputDirectory,
          timeoutMs: 30_000,
          maxOutputBytes: 1_000_000,
          signal,
        }),
      );
    const info = cut?.still
      ? null
      : await run(FFPROBE_EXECUTABLE, [
          '-v',
          'error',
          '-select_streams',
          'v:0',
          '-show_entries',
          'stream=avg_frame_rate,duration:format=duration',
          '-of',
          'json',
          media,
        ]);
    if (info && (info.kind !== 'exited' || info.exitCode !== 0))
      throw new MediaToolingError('AI_QC_PROBE_FAILED');
    const data = (info ? JSON.parse(info.stdout.toString('utf8')) : {}) as {
      streams?: { avg_frame_rate?: string; duration?: string }[];
      format?: { duration?: string };
    };
    const video = data.streams?.[0];
    const [num, den] = (video?.avg_frame_rate ?? '').split('/').map(Number);
    const fps = (num ?? 0) / (den ?? 0);
    const duration = Number(video?.duration ?? data.format?.duration);
    let times =
      (cut?.still ? [0] : cut?.times) ??
      (cut?.dense
        ? Array.from({ length: Math.ceil(duration * 2) }, (_, i) => i / 2)
        : aiQcFrameTimes(duration, fps, count));
    if (cut?.clampLastFrame) {
      if (!(duration > 0) || !(fps > 0) || times.some((seconds) => seconds > duration))
        throw new MediaToolingError('AI_QC_PROBE_FAILED');
      times = times.map((seconds) => Math.min(seconds, Math.max(0, duration - 1 / fps)));
    }
    // Standard JPEG tables scaled to quality 85 (30%). FFmpeg folds qscale/8 into
    // custom matrices, so q:v 8 preserves the q85 AC tables in the JPEG DQT
    // (the MJPEG encoder reserves DC at 8, independently of its quality setting).
    // https://ffmpeg.org/doxygen/7.0/mpegvideo__enc_8c_source.html
    const q85 = (table: number[]) => table.map((n) => Math.floor((n * 30 + 50) / 100)).join(',');
    const luma = q85([
      16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16, 24, 40, 57, 69,
      56, 14, 17, 22, 29, 51, 87, 80, 62, 18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81, 104,
      113, 92, 49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99,
    ]);
    const chroma = q85([
      17,
      18,
      24,
      47,
      99,
      99,
      99,
      99,
      18,
      21,
      26,
      66,
      99,
      99,
      99,
      99,
      24,
      26,
      56,
      99,
      99,
      99,
      99,
      99,
      47,
      66,
      99,
      99,
      99,
      99,
      99,
      99,
      ...Array<number>(32).fill(99),
    ]);
    const labelled = cut?.label ?? Boolean(cut && !cut.still);
    const longSide = cut?.longSide ?? (labelled ? 640 : 1024);
    const scale = `scale=w='min(iw,${longSide})':h='min(ih,${longSide})':force_original_aspect_ratio=decrease:force_divisible_by=2`;
    for (const [index, seconds] of times.entries()) {
      if (signal.aborted) throw new MediaToolingError('AI_QC_CANCELLED');
      const result = await run(FFMPEG_EXECUTABLE, [
        '-n',
        '-v',
        'error',
        ...(cut?.still ? [] : ['-ss', String(seconds)]),
        '-i',
        media,
        '-frames:v',
        '1',
        '-vf',
        labelled
          ? `${scale},drawtext=fontfile='${(process.env.SystemRoot ?? 'C:\\Windows').replaceAll('\\', '/').replace(':', '\\:')}/Fonts/arial.ttf':text='${seconds.toFixed(3)} s':x=8:y=8:fontsize=18:fontcolor=white:box=1:boxcolor=black@0.8`
          : scale,
        '-c:v',
        'mjpeg',
        '-pix_fmt',
        'yuvj420p',
        '-q:v',
        '8',
        '-intra_matrix',
        luma,
        '-chroma_intra_matrix',
        chroma,
        path.join(outputDirectory, `f${String(index + 1)}.jpg`),
      ]);
      if (result.kind !== 'exited' || result.exitCode !== 0)
        throw new MediaToolingError('AI_QC_FRAME_FAILED');
    }
    return times;
  }

  public async tileAiQcFrames(directory: string, cwd: string, signal: AbortSignal): Promise<void> {
    const result = await this.verifiedRun(directory, () =>
      this.options.runner({
        executable: path.win32.join(directory, FFMPEG_EXECUTABLE),
        args: [
          '-n',
          '-v',
          'error',
          '-start_number',
          '1',
          '-i',
          'f%d.jpg',
          '-vf',
          'tile=3x3',
          '-frames:v',
          '1',
          '-q:v',
          '3',
          'grid.jpg',
        ],
        cwd,
        timeoutMs: 30_000,
        maxOutputBytes: 1_000_000,
        signal,
      }),
    );
    if (result.kind !== 'exited' || result.exitCode !== 0)
      throw new MediaToolingError('AI_QC_FRAME_FAILED');
  }

  public cached(directory: string): MediaToolingReadiness | null {
    const readiness = this.checks.get(directory)?.readiness;
    if (!readiness) return null;
    if (readiness.state !== 'ready' || this.session?.directory !== directory) return readiness;
    return {
      ...readiness,
      identityVerification: this.session.fastProbeEligible ? 'metadata' : 'full_hash_fallback',
    };
  }

  public async check(directory: string): Promise<MediaToolingReadiness> {
    const readiness = await this.inspect(directory);
    this.checks.set(directory, { directory, readiness });
    return readiness;
  }

  /** Render preflight captures only piped identity/capability output, without a scratch directory. */
  public async checkReadOnly(directory: string): Promise<MediaToolingReadiness> {
    const readiness = await this.inspect(directory, true);
    this.checks.set(directory, { directory, readiness });
    return readiness;
  }

  public async probe(directory: string, absoluteMediaPath: string): Promise<MediaProbeRun> {
    const identity = this.checks.get(directory)?.readiness.identity;
    if (!identity) throw new MediaToolingError(MEDIA_TOOLING_MISSING);
    const outcome = await this.withWorkDirectory(async (cwd) => {
      const result = await this.verifiedRun(directory, () =>
        this.options.runner({
          executable: path.win32.join(directory, FFPROBE_EXECUTABLE),
          args: ffprobeProbeArguments(absoluteMediaPath),
          cwd,
          timeoutMs: MEDIA_TOOL_LIMITS.probeTimeoutMs,
          maxOutputBytes: MEDIA_TOOL_LIMITS.probeOutputBytes,
        }),
      );
      if (result.kind === 'timeout') return failedProbeOutcome('probe_timeout');
      if (result.kind === 'output_limit') return failedProbeOutcome('probe_killed');
      if (result.kind !== 'exited' || result.exitCode !== 0)
        return failedProbeOutcome('probe_failed');
      let parsed: unknown;
      try {
        parsed = JSON.parse(result.stdout.toString('utf8'));
      } catch {
        return failedProbeOutcome('probe_failed');
      }
      return parseFfprobeDocument(parsed, {
        profileDigest: MEDIA_PROBE_PROFILE_DIGEST,
        toolDigest: identity.toolDigest,
      });
    });
    return runOf(outcome);
  }

  private async identityLock<T>(fn: () => Promise<T>): Promise<T> {
    const previous = this.identityTail;
    let release!: () => void;
    this.identityTail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      return await fn();
    } finally {
      release();
    }
  }
  public async verify(directory: string, full = true): Promise<MediaToolingIdentity> {
    return this.identityLock(async () => {
      const ready = this.checks.get(directory)?.readiness;
      if (ready?.state !== 'ready' || !ready.identity)
        throw new MediaToolingError(
          ready?.state === 'unsupported_build' ? MEDIA_TOOLING_UNSUPPORTED : MEDIA_TOOLING_MISSING,
        );
      await this.ensureIdentity(
        directory,
        {
          ffmpeg: ready.identity.ffmpeg.sha256,
          ffprobe: ready.identity.ffprobe.sha256,
        },
        full,
      );
      return ready.identity;
    });
  }
  private invalidate(directory: string, missing = false): never {
    this.session = null;
    this.identityMetrics.invalidationCount++;
    this.checks.set(directory, {
      directory,
      readiness: {
        state: missing ? 'missing' : 'unsupported_build',
        reason: 'identity_changed',
        checkedAt: this.options.now().toISOString(),
        identity: null,
        diagnostic: null,
      },
    });
    throw new MediaToolingError(MEDIA_TOOLING_CHANGED);
  }
  private async snapshots(directory: string) {
    const probe = this.options.files.binaryIdentity?.bind(this.options.files);
    if (!probe) return null;
    return Promise.all(
      [FFMPEG_EXECUTABLE, FFPROBE_EXECUTABLE].map((name) =>
        probe(path.win32.join(directory, name), directory),
      ),
    );
  }
  private async fastIdentity(directory: string) {
    this.identityMetrics.fastProbeCount++;
    const before = this.session?.snapshots;
    const after = await this.snapshots(directory);
    return (
      !!before &&
      !!after &&
      before.every((value, index) => {
        const actual = after[index];
        return !!actual && usableIdentity(actual) && sameIdentity(value, actual);
      })
    );
  }
  private async currentDigests(directory: string) {
    const files = this.options.files;
    try {
      const names = [
        path.win32.join(directory, FFMPEG_EXECUTABLE),
        path.win32.join(directory, FFPROBE_EXECUTABLE),
      ] as const;
      if (
        (await files.stat(names[0]))?.kind !== 'file' ||
        (await files.stat(names[1]))?.kind !== 'file'
      )
        return null;
      const before = await this.snapshots(directory);
      this.identityMetrics.fullHashCount++;
      const digests = [];
      for (const name of names) {
        let hashedBytes = 0;
        const size = (await files.stat(name))?.size ?? 0;
        digests.push(
          await files.sha256(name, (count) => {
            hashedBytes += count;
          }),
        );
        this.identityMetrics.bytesHashed += hashedBytes || size;
      }
      const after = await this.snapshots(directory);
      const eligible =
        !!before &&
        !!after &&
        before.every((value, index) => {
          const actual = after[index];
          return (
            !!actual &&
            usableIdentity(value) &&
            usableIdentity(actual) &&
            sameIdentity(value, actual)
          );
        });
      if (!eligible) this.identityMetrics.fallbackCount++;
      const [ffmpeg, ffprobe] = digests;
      if (!ffmpeg || !ffprobe) return null;
      this.session = {
        directory,
        snapshots: after,
        fastProbeEligible: eligible,
        digests: { ffmpeg, ffprobe },
        lastFullHashAtMs: this.options.now().getTime(),
        spawnsSinceFullHash: 0,
      };
      return { ffmpeg, ffprobe };
    } catch {
      return null;
    }
  }
  private async ensureIdentity(
    directory: string,
    expected: { ffmpeg: string; ffprobe: string },
    full: boolean,
  ) {
    const session = this.session;
    let refresh =
      full ||
      session?.directory !== directory ||
      !session.fastProbeEligible ||
      this.options.now().getTime() - session.lastFullHashAtMs > MAX_SESSION_AGE_MS ||
      session.spawnsSinceFullHash >= MAX_FAST_PROBES_PER_FULL_HASH;
    if (!refresh) {
      try {
        refresh = !(await this.fastIdentity(directory));
      } catch {
        refresh = true;
      }
      if (refresh) this.identityMetrics.invalidationCount++;
    }
    if (
      !refresh &&
      (session?.digests.ffmpeg !== expected.ffmpeg || session.digests.ffprobe !== expected.ffprobe)
    )
      this.invalidate(directory);
    if (refresh) {
      const actual = await this.currentDigests(directory);
      if (actual?.ffmpeg !== expected.ffmpeg || actual.ffprobe !== expected.ffprobe)
        this.invalidate(directory, !actual);
    }
  }
  private async verifiedRun<T>(
    directory: string,
    run: () => Promise<T>,
    pinned?: { ffmpeg: string; ffprobe: string },
  ): Promise<T> {
    const identity = this.checks.get(directory)?.readiness.identity;
    const expected =
      pinned ??
      (identity ? { ffmpeg: identity.ffmpeg.sha256, ffprobe: identity.ffprobe.sha256 } : null);
    if (!expected) throw new MediaToolingError(MEDIA_TOOLING_MISSING);
    await this.identityLock(async () => {
      await this.ensureIdentity(directory, expected, false);
      // PO C1: the checkpoint spawn is #1 of its new cycle; every spawn counts once.
      if (!this.session) this.invalidate(directory);
      this.session.spawnsSinceFullHash++;
    });
    try {
      return await run();
    } finally {
      await this.identityLock(async () => {
        if (
          this.session?.directory !== directory ||
          this.session.digests.ffmpeg !== expected.ffmpeg ||
          this.session.digests.ffprobe !== expected.ffprobe
        )
          this.invalidate(directory);
        if (this.session.fastProbeEligible) {
          let matches = false;
          try {
            matches = await this.fastIdentity(directory);
          } catch {
            /* refuse below */
          }
          if (!matches) this.invalidate(directory);
        } else {
          const actual = await this.currentDigests(directory);
          if (actual?.ffmpeg !== expected.ffmpeg || actual.ffprobe !== expected.ffprobe)
            this.invalidate(directory, !actual);
        }
      });
    }
  }

  private async withWorkDirectory<T>(run: (cwd: string) => Promise<T>): Promise<T> {
    const cwd = await this.options.files.makeWorkDirectory();
    try {
      return await run(cwd);
    } finally {
      await this.options.files.removeWorkDirectory(cwd).catch(() => undefined);
    }
  }

  private async inspect(directory: string, readOnly = false): Promise<MediaToolingReadiness> {
    const checkedAt = this.options.now().toISOString();
    const done = (
      state: MediaToolingState,
      reason: MediaToolingReason | null,
      identity: MediaToolingIdentity | null = null,
      diagnostic: string | null = null,
    ): MediaToolingReadiness => ({
      state,
      reason,
      checkedAt,
      identity,
      diagnostic,
      ...(state === 'ready'
        ? {
            identityVerification: this.session?.fastProbeEligible
              ? ('metadata' as const)
              : ('full_hash_fallback' as const),
          }
        : {}),
    });
    const files = this.options.files;
    if ((await files.stat(directory))?.kind !== 'directory')
      return done('missing', 'directory_missing');
    const ffmpeg = path.win32.join(directory, FFMPEG_EXECUTABLE);
    const ffprobe = path.win32.join(directory, FFPROBE_EXECUTABLE);
    for (const [target, missing] of [
      [ffmpeg, 'ffmpeg_missing'],
      [ffprobe, 'ffprobe_missing'],
    ] as const) {
      const stat = await files.stat(target);
      if (!stat) return done('missing', missing);
      if (stat.kind !== 'file') return done('missing', 'not_regular_file');
    }
    const architecture = async (target: string) => {
      const head = await files.readHead(target, 4096);
      return peArchitecture(head);
    };
    const ffmpegArchitecture = await architecture(ffmpeg);
    const ffprobeArchitecture = await architecture(ffprobe);
    if (!ffmpegArchitecture || !ffprobeArchitecture)
      return done('unsupported_build', 'not_windows_executable');
    if (ffmpegArchitecture !== ffprobeArchitecture)
      return done('unsupported_build', 'architecture_mismatch');
    const digests = await this.currentDigests(directory);
    if (!digests) return done('missing', 'identity_changed');
    const inspectCapabilities = async (cwd: string) => {
      const known = [directory, cwd];
      const run = (executable: string, args: readonly string[]) =>
        this.verifiedRun(
          directory,
          () =>
            this.options.runner({
              executable,
              args,
              cwd,
              timeoutMs: MEDIA_TOOL_LIMITS.identityTimeoutMs,
              maxOutputBytes: MEDIA_TOOL_LIMITS.identityOutputBytes,
            }),
          digests,
        );
      const failure = (result: MediaProcessResult) =>
        done(
          'unsupported_build',
          result.kind === 'timeout' ? 'tool_timeout' : 'tool_failed',
          null,
          redactDiagnostic(result.stderr.toString('utf8'), known) || null,
        );
      const version = async (executable: string, name: 'ffmpeg' | 'ffprobe') => {
        const result = await run(executable, MEDIA_TOOL_ARGUMENTS.version);
        if (result.kind !== 'exited' || result.exitCode !== 0) return { failure: failure(result) };
        const text = result.stdout.toString('utf8');
        const first = new RegExp(`^${name} version (\\S{1,64}) `, 'u').exec(text);
        const configuration = /^configuration:(.*)$/mu.exec(text)?.[1]?.trim() ?? null;
        if (!first?.[1] || configuration === null)
          return {
            failure: done(
              'unsupported_build',
              'version_unrecognized',
              null,
              redactDiagnostic(text.split(/\r?\n/u)[0] ?? '', known) || null,
            ),
          };
        return { version: first[1], configuration };
      };
      const ffmpegVersion = await version(ffmpeg, 'ffmpeg');
      if ('failure' in ffmpegVersion) return ffmpegVersion.failure;
      const ffprobeVersion = await version(ffprobe, 'ffprobe');
      if ('failure' in ffprobeVersion) return ffprobeVersion.failure;
      if (
        ffmpegVersion.version !== ffprobeVersion.version ||
        ffmpegVersion.configuration !== ffprobeVersion.configuration
      )
        return done('unsupported_build', 'pair_mismatch');
      const toolDigest = editorSha256({
        ffmpeg: digests.ffmpeg,
        ffprobe: digests.ffprobe,
        version: ffprobeVersion.version,
      });
      // Required 2a capability: ffprobe JSON with stream, format and frame entries, parsed by the
      // same profile the probe uses, on a generated source.
      const capability = await run(ffprobe, MEDIA_TOOL_ARGUMENTS.capability);
      if (capability.kind !== 'exited' || capability.exitCode !== 0) {
        if (capability.kind === 'timeout' || capability.kind === 'spawn_failed')
          return failure(capability);
        return done(
          'unsupported_build',
          'capability_missing',
          null,
          redactDiagnostic(capability.stderr.toString('utf8'), known) || null,
        );
      }
      if (!capabilityOutputValid(capability.stdout))
        return done('unsupported_build', 'capability_missing');
      const list = async (args: readonly string[]) => {
        const result = await run(ffmpeg, args);
        return result.kind === 'exited' && result.exitCode === 0
          ? listedNames(result.stdout.toString('utf8'))
          : [];
      };
      const identity: MediaToolingIdentity = {
        ffmpeg: {
          sha256: digests.ffmpeg,
          version: ffmpegVersion.version,
          architecture: ffmpegArchitecture,
        },
        ffprobe: {
          sha256: digests.ffprobe,
          version: ffprobeVersion.version,
          architecture: ffprobeArchitecture,
        },
        buildConfiguration: ffprobeVersion.configuration,
        licence: licenceFromConfiguration(ffprobeVersion.configuration),
        encoders: await list(MEDIA_TOOL_ARGUMENTS.encoders),
        filters: await list(MEDIA_TOOL_ARGUMENTS.filters),
        toolDigest,
      };
      return done('ready', null, identity);
    };
    return readOnly ? inspectCapabilities(directory) : this.withWorkDirectory(inspectCapabilities);
  }
}

/**
 * The generated 0.2 s, 10 fps source must come back as JSON with a format section, one video
 * stream with its timebase, and two frame entries carrying pts and key_frame. A generated source has
 * no container duration, so this checks the sections, not the duration rule.
 */
export function capabilityOutputValid(stdout: Buffer): boolean {
  try {
    const root = JSON.parse(stdout.toString('utf8')) as Record<string, unknown>;
    const streams = root.streams as Array<Record<string, unknown>> | undefined;
    const frames = root.frames as Array<Record<string, unknown>> | undefined;
    const format = root.format as Record<string, unknown> | undefined;
    return (
      Array.isArray(streams) &&
      streams.length === 1 &&
      streams[0]?.codec_type === 'video' &&
      streams[0].time_base === '1/10' &&
      streams[0].avg_frame_rate === '10/1' &&
      Array.isArray(frames) &&
      frames.length === 2 &&
      frames.every(
        (frame, i) =>
          frame.media_type === 'video' &&
          frame.stream_index === 0 &&
          frame.pts === i &&
          (frame.key_frame === 0 || frame.key_frame === 1),
      ) &&
      typeof format === 'object' &&
      typeof format.start_time === 'string'
    );
  } catch {
    return false;
  }
}

function runOf(outcome: MediaProbeOutcome): MediaProbeRun {
  return outcome.status === 'supported'
    ? { status: 'supported', reason: null, probe: outcome.probe }
    : { status: 'unsupported', reason: outcome.reason, probe: outcome.probe };
}
