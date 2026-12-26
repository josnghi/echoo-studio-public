/**
 * WS-SUP — the provider-neutral supplier CLI runner. It owns everything that does not depend on which
 * CLI runs: configured-path-only executables, SHA-256 identity hashed before and after every run
 * (an updated binary is re-verified automatically; an optional strict pin refuses any change),
 * before every spawn, request validation, a private run directory per run (removed afterwards),
 * context staging from one configured root, bounded and path-redacted events and diagnostics, and the
 * mapping from process outcome to `SupplierCliResult`. CLI specifics live in a `SupplierCliDialect`.
 *
 * Filesystem access goes through `SupplierCliFiles` so a test can prove the adapter touches only the
 * executable (to hash it), its own run directory, and the caller's context files. The child CLI may
 * read its own configuration and login as it normally does; Echoo's code never opens those files.
 */
import { createHash } from 'node:crypto';
import { constants, createReadStream, realpathSync } from 'node:fs';
import { copyFile, lstat, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import {
  SUPPLIER_CLI_LIMITS,
  SupplierCliError,
  type SupplierCliErrorCode,
  type SupplierCliEvent,
  type SupplierCliIdentity,
  type SupplierCliPort,
  type SupplierCliReadiness,
  type SupplierCliRequest,
  type SupplierCliResult,
  type SupplierCliRunOptions,
  type SupplierCliStatus,
} from '../../../contracts/src/supplier-cli';
import { SAFE_IDENTIFIER, type SupplierCliDialect, type SupplierCliParsedOutcome } from './dialect';
import {
  createSupplierProcessRunner,
  type SupplierProcessResult,
  type SupplierProcessRunner,
} from './process';

export type SupplierCliFiles = {
  lstat(target: string): Promise<{ isFile(): boolean; size: number }>;
  realpath(target: string): Promise<string>;
  sha256(target: string): Promise<string>;
  /** Creates a fresh private directory under `root` and returns its path. */
  makeRunDirectory(root: string): Promise<string>;
  mkdir(target: string): Promise<void>;
  /** Exclusive create: never overwrites. */
  writeFile(target: string, data: string): Promise<void>;
  /** Exclusive copy: never overwrites. */
  copyFile(source: string, destination: string): Promise<void>;
  remove(target: string): Promise<void>;
};

export const nodeSupplierCliFiles: SupplierCliFiles = {
  lstat: (target) => lstat(target),
  realpath: (target) => realpath(target),
  sha256: (target) =>
    new Promise((resolve, reject) => {
      const hash = createHash('sha256');
      createReadStream(target)
        .on('data', (chunk) => hash.update(chunk))
        .once('error', reject)
        .once('end', () => resolve(hash.digest('hex')));
    }),
  makeRunDirectory: (root) => mkdtemp(path.join(root, 'echoo-supplier-')),
  mkdir: async (target) => {
    await mkdir(target, { recursive: true });
  },
  writeFile: (target, data) => writeFile(target, data, { encoding: 'utf8', flag: 'wx' }),
  copyFile: (source, destination) => copyFile(source, destination, constants.COPYFILE_EXCL),
  remove: (target) => rm(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }),
};

export type SupplierCliConfig = {
  dialect: SupplierCliDialect;
  /** The PO-configured absolute executable path. Never resolved through PATH. */
  executablePath: string;
  /**
   * Strict mode (off by default, WS-SUP-D10): only this digest is accepted, and any other binary is
   * refused. Without it, a binary whose hash changed between runs is re-verified with the version
   * command and used.
   */
  expectedSha256?: string;
  /** The only directory context files may come from. */
  contextRoot?: string;
  /**
   * Parent of the per-run private directories, used as given. Defaults to the long-form path of the
   * OS temp directory ({@link defaultSupplierScratchRoot}).
   */
  scratchRoot?: string;
  files?: SupplierCliFiles;
  processRunner?: SupplierProcessRunner;
  now?: () => Date;
  monotonicMs?: () => number;
  versionTimeoutMs?: number;
  /** Dense cut evidence requires more individual JPEGs than prompt drafting. */
  maxContextFiles?: number;
};

const L = SUPPLIER_CLI_LIMITS;

/**
 * The default scratch root: `os.tmpdir()` resolved to its long form. On Windows `TEMP` can carry an
 * 8.3 short name (`C:\Users\FIRSTN~1\…`), and Claude Code refuses to read paths that contain one
 * (WS-CLI-02-KI19), so no run workspace is created under a short-name path by default.
 */
export function defaultSupplierScratchRoot(): string {
  return realpathSync.native(os.tmpdir());
}

/** Bounded, path-redacting text cleaner for events and diagnostics. */
export function createSupplierRedactor(knownPaths: readonly (string | undefined)[]) {
  const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  const patterns = [...new Set(knownPaths.filter((p): p is string => !!p && p.length > 2))]
    .flatMap((p) => [p, p.replaceAll('\\', '/')])
    .sort((a, b) => b.length - a.length)
    .map((p) => new RegExp(`${escape(p)}[^\\s"'<>|]*`, 'giu'));
  return (text: string): string => {
    let out = text;
    for (const pattern of patterns) out = out.replace(pattern, '<path>');
    return (
      out
        // URLs first: agy prints an OAuth login URL (with its state parameter) when logged out.
        .replace(/\b[A-Za-z][A-Za-z0-9+.-]*:\/\/[^\s"'<>]+/gu, '<url>')
        .replace(/[A-Za-z]:[\\/][^\s"'<>|]*/gu, '<path>')
        .replace(/\\\\[^\s"'<>|]+/gu, '<path>')
        .replace(/[A-Za-z0-9_\-+/=]{40,}/gu, '<redacted>')
        .replace(/(?![\n\t])\p{Cc}/gu, ' ')
    );
  };
}

/** Removes common credential fields and email addresses from supplier diagnostics. */
export function filterSupplierDiagnostic(text: string): string {
  return text
    .replace(/\bBearer\s+[^\s"'<>]+/giu, 'Bearer <redacted>')
    .replace(
      /\b(password|passphrase|api[_ -]?key|access[_ -]?token|refresh[_ -]?token|token|secret|cookie|authorization)(["']?\s*[:=]\s*)(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,;}\]]+)/giu,
      '$1$2<redacted>',
    )
    .replace(/\b[\w.%+-]+@[\w.-]+\.[A-Za-z]{2,}\b/gu, '<email>');
}

const clip = (text: string, limit: number) =>
  text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
const clipTail = (text: string, limit: number) =>
  text.length > limit ? `…${text.slice(text.length - limit + 1)}` : text;

const refuse = (reason: string): never => {
  throw new SupplierCliError('supplier_request_invalid', [reason]);
};

/** Relative, forward-slash form of a caller context path, or a refusal. */
function contextRelative(entry: unknown): string {
  if (typeof entry !== 'string' || !entry || entry.length > 260)
    return refuse('context_file_invalid');
  if (
    entry.includes('\0') ||
    entry.includes(':') ||
    path.isAbsolute(entry) ||
    /^[\\/]/u.test(entry)
  )
    return refuse('context_file_not_relative');
  const segments = entry.split(/[\\/]/u);
  if (segments.some((s) => s === '' || s === '.' || s === '..' || /[<>"|?*]/u.test(s)))
    return refuse('context_file_unsafe');
  return segments.join('/');
}

/** Pre-spawn request validation. Returns the normalized context file list. */
export function validateSupplierRequest(
  request: SupplierCliRequest,
  maxContextFiles: number = L.maxContextFiles,
): string[] {
  if (typeof request.requestId !== 'string' || !SAFE_IDENTIFIER.test(request.requestId))
    refuse('request_id_invalid');
  if (typeof request.prompt !== 'string' || !request.prompt.trim()) refuse('prompt_empty');
  if (
    !Number.isSafeInteger(request.timeoutMs) ||
    request.timeoutMs < L.minTimeoutMs ||
    request.timeoutMs > L.maxTimeoutMs
  )
    refuse('timeout_out_of_range');
  if (request.responseFormat !== 'text' && request.responseFormat !== 'json')
    refuse('response_format_invalid');
  if (
    request.jsonTextMode !== undefined &&
    (request.responseFormat !== 'json' || !['fenced', 'final_line'].includes(request.jsonTextMode))
  )
    refuse('json_text_mode_invalid');
  if (request.jsonSchema !== undefined) {
    if (request.responseFormat !== 'json') refuse('json_schema_requires_json');
    if (
      typeof request.jsonSchema !== 'object' ||
      request.jsonSchema === null ||
      Array.isArray(request.jsonSchema)
    )
      refuse('json_schema_invalid');
    if (Buffer.byteLength(JSON.stringify(request.jsonSchema), 'utf8') > L.maxJsonSchemaBytes)
      refuse('json_schema_too_large');
  }
  if (request.sessionId !== undefined && !SAFE_IDENTIFIER.test(request.sessionId))
    refuse('session_id_invalid');
  if (request.context.text !== undefined && typeof request.context.text !== 'string')
    refuse('context_text_invalid');
  const documents = request.context.documents ?? [];
  let documentBytes = 0;
  for (const document of documents) {
    contextRelative(document.name);
    if (typeof document.text !== 'string') refuse('context_text_invalid');
    const size = Buffer.byteLength(document.text, 'utf8');
    if (size > L.maxContextFileBytes) refuse('context_file_too_large');
    documentBytes += size;
  }
  if (documentBytes > L.maxContextTotalBytes) refuse('context_total_too_large');
  const files = [...(request.context.files ?? []), ...documents.map((d) => d.name)].map(
    contextRelative,
  );
  if (files.length > maxContextFiles) refuse('context_file_count');
  if (new Set(files.map((f) => f.toLowerCase())).size !== files.length)
    refuse('context_file_duplicate');
  return files;
}

/** CreateProcessW's lpCommandLine limit in UTF-16 code units, including the terminating NUL. */
export const WINDOWS_COMMAND_LINE_LIMIT = 32_767;

/**
 * Worst-case length of the Windows command line Node/libuv builds from an argument array: an
 * argument made only of `"` (or of backslashes before a closing quote) doubles under quoting, plus
 * its two surrounding quotes and one separating space.
 */
export function worstCaseCommandLineLength(executable: string, args: readonly string[]): number {
  return [executable, ...args].reduce((sum, arg) => sum + 2 * arg.length + 3, 0);
}

/** The neutral prompt: the prompt, inline context, and the staged file names. */
export function composeSupplierPrompt(
  prompt: string,
  contextText: string | undefined,
  stagedFiles: readonly string[],
): string {
  const parts = [prompt];
  if (contextText) parts.push(`--- Context ---\n${contextText}`);
  if (stagedFiles.length)
    parts.push(
      `--- Context files (relative to the working directory) ---\n${stagedFiles
        .map((f) => `context/${f}`)
        .join('\n')}`,
    );
  return parts.join('\n\n');
}

const within = (root: string, candidate: string) => {
  const relative = path.relative(root, candidate);
  return !!relative && !relative.startsWith('..') && !path.isAbsolute(relative);
};

export function createSupplierCli(config: SupplierCliConfig): SupplierCliPort {
  return new SupplierCli(config);
}

class SupplierCli implements SupplierCliPort {
  public readonly supplierId: string;
  private readonly files: SupplierCliFiles;
  private readonly runProcess: SupplierProcessRunner;
  private readonly now: () => Date;
  private readonly monotonicMs: () => number;
  private readonly scratchRoot: string;
  private readonly strictSha256: string | null;
  private identity: SupplierCliIdentity | null = null;
  /**
   * WS-SUP-D11 circuit breaker: set when a run ends in `supplier_auth_required`, cleared only by
   * `resetAuthState`. In memory per adapter instance; persisting it is the integration's job.
   */
  private authCircuitOpenedAt: string | null = null;
  private lastReadiness: SupplierCliReadiness | null = null;

  public constructor(private readonly config: SupplierCliConfig) {
    this.supplierId = config.dialect.supplierId;
    this.files = config.files ?? nodeSupplierCliFiles;
    this.runProcess = config.processRunner ?? createSupplierProcessRunner();
    this.now = config.now ?? (() => new Date());
    this.monotonicMs = config.monotonicMs ?? (() => performance.now());
    this.scratchRoot = config.scratchRoot ?? defaultSupplierScratchRoot();
    this.strictSha256 = config.expectedSha256?.toLowerCase() ?? null;
  }

  private redactor(extra: readonly string[] = []) {
    return createSupplierRedactor([
      ...extra,
      this.config.executablePath,
      path.dirname(this.config.executablePath || '.'),
      this.config.contextRoot,
      this.scratchRoot,
      os.tmpdir(),
      os.homedir(),
    ]);
  }

  public async check(): Promise<SupplierCliReadiness> {
    const readiness = await this.inspect(null);
    if (readiness.state !== 'ready' || !this.authCircuitOpenedAt) return readiness;
    // The executable is fine; the supplier's own login is known to be missing (WS-SUP-D11).
    this.lastReadiness = {
      ...readiness,
      state: 'auth_required',
      diagnostics: ['auth_circuit_open'],
    };
    return this.lastReadiness;
  }

  /** Closes the auth circuit after the operator has logged the supplier CLI back in. */
  public resetAuthState(): void {
    this.authCircuitOpenedAt = null;
  }

  /** Readiness from a fresh look at the executable; `knownSha256` skips a hash just taken. */
  private async inspect(knownSha256: string | null): Promise<SupplierCliReadiness> {
    const checkedAt = this.now().toISOString();
    const done = (
      state: SupplierCliReadiness['state'],
      diagnostics: readonly string[] = [],
    ): SupplierCliReadiness => {
      if (state !== 'ready') this.identity = null;
      const capabilities =
        state === 'ready' && this.identity
          ? this.config.dialect.capabilities(this.identity.version)
          : null;
      this.lastReadiness = {
        state,
        checkedAt,
        identity: state === 'ready' ? this.identity : null,
        capabilities,
        diagnostics: diagnostics.slice(0, L.diagnosticLines),
      };
      return this.lastReadiness;
    };
    const executable = this.config.executablePath;
    if (!executable || !path.isAbsolute(executable)) return done('not_configured');
    if (process.platform === 'win32' && path.extname(executable).toLowerCase() !== '.exe')
      return done('unavailable', ['not_windows_executable']);
    let stat: { isFile(): boolean };
    try {
      stat = await this.files.lstat(executable);
    } catch {
      return done('unavailable', ['executable_missing']);
    }
    if (!stat.isFile()) return done('unavailable', ['not_regular_file']);
    let sha256: string;
    try {
      sha256 = knownSha256 ?? (await this.files.sha256(executable));
    } catch {
      return done('unavailable', ['executable_unreadable']);
    }
    if (this.strictSha256 && sha256 !== this.strictSha256)
      return done('identity_changed', ['sha256_mismatch']);
    const lines: string[] = [];
    let result: SupplierProcessResult;
    const runDirectory = await this.files.makeRunDirectory(this.scratchRoot);
    try {
      result = await this.spawnIn(runDirectory, {
        args: this.config.dialect.versionArgs,
        stdin: '',
        timeoutMs: this.config.versionTimeoutMs ?? 15_000,
        maxStdoutBytes: 64 * 1024,
        onLine: (line) => lines.push(line),
      });
    } finally {
      await this.files.remove(runDirectory).catch(() => undefined);
    }
    if (result.kind !== 'exited' || result.exitCode !== 0) {
      const redact = this.redactor([runDirectory]);
      const stderr = result.stderr.trim();
      return done('unavailable', [
        `version_failed: ${result.kind}${result.kind === 'exited' ? ` ${String(result.exitCode)}` : ''}`,
        ...(stderr ? [`stderr: ${clipTail(redact(stderr), L.diagnosticCharacters - 8)}`] : []),
      ]);
    }
    const version = this.config.dialect.parseVersion(lines.join('\n'));
    if (!version) return done('unavailable', ['version_unrecognized']);
    this.identity = { sha256, version };
    return done('ready');
  }

  public async run(
    request: SupplierCliRequest,
    options: SupplierCliRunOptions = {},
  ): Promise<SupplierCliResult> {
    const stagedNames = validateSupplierRequest(request, this.config.maxContextFiles);
    const { dialect } = this.config;
    const prompt = composeSupplierPrompt(request.prompt, request.context.text, stagedNames);
    if (Buffer.byteLength(prompt, 'utf8') > Math.min(L.maxPromptBytes, dialect.maxPromptBytes))
      refuse('prompt_too_large');
    // A command line cannot carry NUL; refuse it here instead of reporting a spawn failure.
    if (dialect.promptTransport === 'argument' && prompt.includes('\0'))
      refuse('prompt_contains_nul');
    // WS-SUP-D11: after a login failure nothing is spawned (no new login window) until a reset.
    if (this.authCircuitOpenedAt)
      throw new SupplierCliError('supplier_auth_required', ['auth_circuit_open']);
    const stdin = dialect.promptTransport === 'stdin' ? `${prompt}\n` : '';
    if (request.context.files?.length && !this.config.contextRoot)
      refuse('context_root_not_configured');

    let streamPreview = '';
    let finalResponseText: string | null = null;
    let eventCount = 0,
      droppedEvents = 0;
    const redact = this.redactor();
    const deliver = (event: SupplierCliEvent) => {
      if (event.kind === 'text_delta' && streamPreview.length < 2_048)
        streamPreview += event.text.slice(0, 2_048 - streamPreview.length);
      if (eventCount >= L.maxEvents) {
        droppedEvents++;
        return;
      }
      eventCount++;
      const bounded: SupplierCliEvent =
        event.kind === 'text_delta'
          ? {
              kind: 'text_delta',
              text: clip(redact(event.text), L.maxEventCharacters),
              truncated: event.truncated || event.text.length > L.maxEventCharacters,
            }
          : event.kind === 'notice'
            ? { kind: 'notice', label: clip(redact(event.label), 64) }
            : event;
      try {
        options.onEvent?.(bounded);
      } catch {
        // A listener fault never changes the run.
      }
    };

    deliver({ kind: 'progress', stage: 'verifying' });
    const preRunSha256 = await this.verifyIdentity((label) => deliver({ kind: 'notice', label }));

    const startedAt = this.now().toISOString();
    const started = this.monotonicMs();
    const parser = this.config.dialect.createParser();
    const runDirectory = await this.files.makeRunDirectory(this.scratchRoot);
    let processResult: SupplierProcessResult;
    let contextFiles: NonNullable<SupplierCliResult['contextFiles']>;
    let cleanedUp = true;
    try {
      const workspace = path.join(runDirectory, 'workspace');
      await this.files.mkdir(workspace);
      contextFiles = await this.stageContext(
        workspace,
        (request.context.files ?? []).map(contextRelative),
        (request.context.documents ?? []).reduce(
          (sum, document) => sum + Buffer.byteLength(document.text, 'utf8'),
          0,
        ),
      );
      for (const document of request.context.documents ?? []) {
        const destination = path.join(
          workspace,
          'context',
          ...contextRelative(document.name).split('/'),
        );
        await this.files.mkdir(path.dirname(destination));
        await this.files.writeFile(destination, document.text);
        contextFiles = [
          ...contextFiles,
          {
            file: document.name,
            sha256: await this.files.sha256(destination),
            bytes: Buffer.byteLength(document.text, 'utf8'),
          },
        ];
      }
      let jsonSchemaPath: string | null = null;
      if (request.jsonSchema) {
        jsonSchemaPath = path.join(runDirectory, 'schema.json');
        await this.files.writeFile(jsonSchemaPath, JSON.stringify(request.jsonSchema));
      }
      const args = dialect.buildArgs({
        prompt,
        responseFormat: request.responseFormat,
        jsonSchemaPath,
        jsonSchema: request.jsonSchema ?? null,
        sessionId: request.sessionId ?? null,
      });
      // Backstop for long executable or schema paths: refuse rather than let the spawn fail.
      if (
        worstCaseCommandLineLength(this.config.executablePath, args) >= WINDOWS_COMMAND_LINE_LIMIT
      )
        refuse('command_line_too_long');
      processResult = await this.spawnIn(runDirectory, {
        args,
        stdin,
        timeoutMs: request.timeoutMs,
        maxStdoutBytes: L.maxStdoutBytes,
        onLine: (line) => {
          for (const event of parser.line(line)) deliver(event);
        },
        onSpawn: () => deliver({ kind: 'progress', stage: 'spawned' }),
        ...(dialect.isAuthRequiredLine
          ? { stopOnStderrLine: (line: string) => dialect.isAuthRequiredLine?.(line) === true }
          : {}),
        ...(options.signal ? { signal: options.signal } : {}),
      });
    } finally {
      await this.files.remove(runDirectory).catch(() => {
        cleanedUp = false;
      });
    }
    deliver({ kind: 'progress', stage: 'exited' });
    // WS-SUP-D10: the binary that answered must be the one verified before the run. A change during
    // the run (a self-update, KI15) taints the output; the next run re-verifies or, strict, refuses.
    const postRunSha256 = await this.files.sha256(this.config.executablePath).catch(() => null);

    const runRedact = this.redactor([runDirectory]);
    const redactDiagnostic = (text: string) => filterSupplierDiagnostic(runRedact(text));
    const diagnostics: string[] = [];
    const base = {
      requestId: request.requestId,
      supplierId: this.supplierId,
      ...(contextFiles.length ? { contextFiles } : {}),
      exitCode: processResult.kind === 'exited' ? processResult.exitCode : null,
      startedAt,
      durationMs: Math.max(0, Math.round(this.monotonicMs() - started)),
    };
    const finish = (
      status: SupplierCliStatus,
      error: SupplierCliErrorCode | null,
      output: { text?: string; json?: unknown; sessionId?: string } = {},
    ): SupplierCliResult => {
      const stderr = processResult.stderr.trim();
      if (stderr && status !== 'completed' && error !== 'supplier_identity_changed')
        diagnostics.push(
          `stderr: ${clipTail(redactDiagnostic(stderr), L.diagnosticCharacters - 8)}`,
        );
      if (
        status !== 'completed' &&
        error !== 'supplier_auth_required' &&
        error !== 'supplier_identity_changed'
      ) {
        const preview = finalResponseText || streamPreview;
        if (preview)
          diagnostics.push(
            `stream: ${clip(redactDiagnostic(preview), L.diagnosticCharacters - 8)}`,
          );
      }
      if (droppedEvents) diagnostics.push(`events_dropped: ${String(droppedEvents)}`);
      if (!cleanedUp) diagnostics.push('run_directory_cleanup_failed');
      if (error === 'supplier_auth_required') this.authCircuitOpenedAt ??= this.now().toISOString();
      return {
        ...base,
        status,
        error,
        ...(status === 'completed' ? output : {}),
        diagnostics: diagnostics
          .slice(0, L.diagnosticLines)
          .map((line) => clip(redactDiagnostic(line), L.diagnosticCharacters)),
        eventCount,
        droppedEvents,
      };
    };

    if (postRunSha256 !== preRunSha256) {
      diagnostics.push(
        postRunSha256 === null ? 'identity_unreadable_after_run' : 'identity_changed_during_run',
        `outcome_before_identity_check: ${processResult.kind}`,
      );
      return finish('failed', 'supplier_identity_changed');
    }
    switch (processResult.kind) {
      case 'spawn_failed':
        return finish('failed', 'supplier_unavailable');
      case 'timeout':
        return finish('timeout', 'supplier_timeout');
      case 'cancelled':
        return finish('cancelled', 'supplier_cancelled');
      case 'output_limit':
        return finish('failed', 'supplier_output_limit');
      case 'stderr_stop':
        // WS-SUP-D11: the CLI began an interactive login; its tree was killed at once.
        diagnostics.push('auth_required_fail_fast');
        return finish('failed', 'supplier_auth_required');
      case 'exited':
        break;
    }
    const outcome: SupplierCliParsedOutcome = parser.finish();
    if (outcome.kind === 'result') finalResponseText = outcome.text;
    const authText = [
      processResult.stderr,
      outcome.kind === 'result' ? (outcome.errorMessage ?? '') : '',
    ].join('\n');
    if (processResult.exitCode !== 0 || (outcome.kind === 'result' && outcome.isError)) {
      if (outcome.kind === 'invalid') diagnostics.push(`output: ${outcome.reason}`);
      const authFailure = this.config.dialect.isAuthFailure(authText);
      if (!authFailure && outcome.kind === 'result' && outcome.errorMessage)
        diagnostics.push(
          `supplier: ${clip(redactDiagnostic(outcome.errorMessage), L.diagnosticCharacters - 10)}`,
        );
      return finish('failed', authFailure ? 'supplier_auth_required' : 'supplier_failed');
    }
    if (outcome.kind === 'invalid') {
      diagnostics.push(`output: ${outcome.reason}`, ...outcome.shape.map((s) => `shape: ${s}`));
      return finish('failed', 'supplier_output_invalid');
    }
    const output: { text?: string; json?: unknown; sessionId?: string } = {};
    if (outcome.text !== null) output.text = outcome.text;
    if (outcome.sessionId) output.sessionId = outcome.sessionId;
    if (request.responseFormat === 'json') {
      if (outcome.structured !== undefined) output.json = outcome.structured;
      else {
        try {
          output.json = JSON.parse(outcome.text ?? '') as unknown;
        } catch {
          const text = outcome.text?.trim() ?? '';
          const wrapped =
            this.supplierId !== 'agy'
              ? undefined
              : request.jsonTextMode === 'fenced'
                ? /^\x60{3}(?:json)?[^\S\r\n]*\r?\n([\s\S]*?)\r?\n\x60{3}$/u.exec(text)?.[1]
                : request.jsonTextMode === 'final_line'
                  ? text.split(/\r?\n/u).at(-1)?.trim()
                  : undefined;
          try {
            if (!wrapped || !wrapped.trimStart().startsWith('{')) throw new Error();
            output.json = JSON.parse(wrapped) as unknown;
          } catch {
            diagnostics.push('output: json_unparseable');
            return finish('failed', 'supplier_output_invalid');
          }
        }
      }
    }
    return finish('completed', null, output);
  }

  /**
   * Hashes the executable before a spawn and returns that digest. Unchanged: proceed. Changed and
   * strict: refuse. Changed otherwise: re-verify it with the version command, record the new
   * identity, announce it with a notice and proceed (WS-SUP-D10).
   */
  private async verifyIdentity(notice: (label: string) => void): Promise<string> {
    const refusal = (readiness: SupplierCliReadiness): SupplierCliError =>
      new SupplierCliError(
        readiness.state === 'not_configured'
          ? 'supplier_not_configured'
          : readiness.state === 'identity_changed'
            ? 'supplier_identity_changed'
            : readiness.state === 'auth_required'
              ? 'supplier_auth_required'
              : 'supplier_unavailable',
        readiness.diagnostics,
      );
    if (!this.identity) {
      const readiness = await this.check();
      if (readiness.state !== 'ready' || !readiness.identity) throw refusal(readiness);
      // `check` hashed the executable just now.
      return readiness.identity.sha256;
    }
    let sha256: string;
    try {
      sha256 = await this.files.sha256(this.config.executablePath);
    } catch {
      this.identity = null;
      throw new SupplierCliError('supplier_unavailable', ['executable_unreadable']);
    }
    if (sha256 === this.identity.sha256) return sha256;
    const readiness = await this.inspect(sha256);
    if (readiness.state === 'identity_changed') throw refusal(readiness);
    if (readiness.state !== 'ready' || !readiness.identity)
      throw new SupplierCliError(
        'supplier_unavailable',
        ['identity_reverify_failed', ...readiness.diagnostics].slice(0, L.diagnosticLines),
      );
    notice(`identity_reverified:${readiness.identity.version}`);
    return sha256;
  }

  private async stageContext(
    workspace: string,
    names: readonly string[],
    generatedBytes = 0,
  ): Promise<NonNullable<SupplierCliResult['contextFiles']>> {
    const versions: { file: string; sha256: string; bytes: number }[] = [];
    if (!names.length) return versions;
    const contextRoot = this.config.contextRoot ?? refuse('context_root_not_configured');
    let root: string;
    try {
      root = await this.files.realpath(contextRoot);
    } catch {
      return refuse('context_root_missing');
    }
    let total = generatedBytes;
    for (const name of names) {
      let source: string;
      let stat: { isFile(): boolean; size: number };
      try {
        source = await this.files.realpath(path.join(root, ...name.split('/')));
        stat = await this.files.lstat(source);
      } catch {
        return refuse('context_file_missing');
      }
      if (!within(root, source)) refuse('context_file_outside_root');
      if (!stat.isFile()) refuse('context_file_not_regular');
      if (stat.size > L.maxContextFileBytes) refuse('context_file_too_large');
      total += stat.size;
      if (total > L.maxContextTotalBytes) refuse('context_total_too_large');
      const destination = path.join(workspace, 'context', ...name.split('/'));
      await this.files.mkdir(path.dirname(destination));
      await this.files.copyFile(source, destination);
      versions.push({
        file: name,
        sha256: await this.files.sha256(destination),
        bytes: (await this.files.lstat(destination)).size,
      });
    }
    return versions;
  }

  private async spawnIn(
    runDirectory: string,
    input: {
      args: readonly string[];
      stdin: string;
      timeoutMs: number;
      maxStdoutBytes: number;
      onLine: (line: string) => void;
      onSpawn?: () => void;
      signal?: AbortSignal;
      stopOnStderrLine?: (line: string) => boolean;
    },
  ): Promise<SupplierProcessResult> {
    const workspace = path.join(runDirectory, 'workspace');
    const temp = path.join(runDirectory, 'tmp');
    await this.files.mkdir(workspace);
    await this.files.mkdir(temp);
    return this.runProcess({
      executable: this.config.executablePath,
      environmentKeys: this.config.dialect.environmentKeys,
      cwd: workspace,
      tempDirectory: temp,
      maxLineBytes: L.maxLineBytes,
      stderrBytes: L.stderrBytes,
      ...input,
    });
  }
}
