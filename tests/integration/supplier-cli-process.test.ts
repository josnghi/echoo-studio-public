import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type {
  SupplierCliEvent,
  SupplierCliPort,
  SupplierCliRequest,
} from '../../packages/contracts/src/supplier-cli';
import {
  AGY_BASE_ARGS,
  AGY_ENVIRONMENT_KEYS,
  AGY_MAX_PROMPT_BYTES,
  agyDialect,
} from '../../packages/adapters/src/supplier-cli/agy';
import type { SupplierCliDialect } from '../../packages/adapters/src/supplier-cli/dialect';
import { createSupplierProcessRunner } from '../../packages/adapters/src/supplier-cli/process';
import { createSupplierCli } from '../../packages/adapters/src/supplier-cli/runner';
import { mockAgyDialect } from '../helpers/supplier-cli';

/**
 * WS-SUP process boundary against a real child: node running the mock CLI with the unchanged agy
 * argument array, stdin prompt, environment allowlist, private run directory and tree kill.
 */
let sandbox: string, scratchRoot: string, contextRoot: string;
beforeEach(async () => {
  sandbox = await mkdtemp(path.join(os.tmpdir(), 'ws-sup-int-'));
  scratchRoot = path.join(sandbox, 'scratch');
  contextRoot = path.join(sandbox, 'context-root');
  await mkdir(scratchRoot);
  await mkdir(contextRoot);
  await writeFile(path.join(contextRoot, 'brief.txt'), 'brief');
});
afterEach(async () => {
  await rm(sandbox, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

type Timer = { ms: number; fire: () => void };
function cli(options: { pidFile?: string; timers?: Timer[] } = {}): SupplierCliPort {
  const realTimer = (ms: number, callback: () => void) => {
    const handle = setTimeout(callback, ms);
    return () => clearTimeout(handle);
  };
  return createSupplierCli({
    dialect: mockAgyDialect(options.pidFile),
    executablePath: process.execPath,
    contextRoot,
    scratchRoot,
    // The run timeout is fired by the test (a barrier, not a sleep); kill grace stays real.
    processRunner: createSupplierProcessRunner(
      options.timers
        ? {
            setTimer: (ms, callback) => {
              if (ms === 60_000) {
                options.timers?.push({ ms, fire: callback });
                return () => undefined;
              }
              return realTimer(ms, callback);
            },
          }
        : {},
    ),
  });
}

const req = (mode: string, overrides: Partial<SupplierCliRequest> = {}): SupplierCliRequest => ({
  requestId: `req-${mode}`,
  prompt: `mock:${mode}\nSay hello`,
  context: {},
  responseFormat: 'text',
  timeoutMs: 60_000,
  ...overrides,
});

describe('WS-SUP supplier CLI process boundary (mock CLI)', () => {
  it('checks the version through the real process and pins node as the identity', async () => {
    const readiness = await cli().check();
    expect(readiness).toMatchObject({ state: 'ready', identity: { version: '1.4.11' } });
    expect(await readdir(scratchRoot)).toEqual([]);
  });

  it('streams a text run end to end and removes the run directory', async () => {
    const events: SupplierCliEvent[] = [];
    const result = await cli().run(req('stream'), { onEvent: (e) => events.push(e) });
    expect(result).toMatchObject({
      status: 'completed',
      error: null,
      text: 'Hello',
      sessionId: 'mock-conversation-1',
      exitCode: 0,
    });
    expect(
      events.filter((e) => e.kind === 'text_delta').map((e) => e.kind === 'text_delta' && e.text),
    ).toEqual(['Hel', 'lo']);
    expect(events[0]).toEqual({ kind: 'progress', stage: 'verifying' });
    expect(events.at(-1)).toEqual({ kind: 'progress', stage: 'exited' });
    expect(await readdir(scratchRoot)).toEqual([]);
  }, 30_000);

  it('delivers the prompt as --print=<prompt>, the fixed args, the allowlisted env and staged context', async () => {
    process.env.ECHOO_WS_SUP_WITHHELD = 'must-not-leak';
    try {
      const result = await cli().run(
        req('echo', { context: { text: 'inline', files: ['brief.txt'] }, sessionId: 'conv-3' }),
      );
      expect(result.status).toBe('completed');
      const seen = JSON.parse(result.text ?? '{}') as {
        args: string[];
        prompt: string;
        stdin: string;
        cwdName: string;
        envKeys: string[];
        context: string[];
      };
      const composed =
        'mock:echo\nSay hello\n\n--- Context ---\ninline\n\n--- Context files (relative to the working directory) ---\ncontext/brief.txt';
      expect(seen.args).toEqual([
        `--print=${composed}`,
        ...AGY_BASE_ARGS,
        '--conversation',
        'conv-3',
      ]);
      expect(seen.prompt).toBe(composed);
      expect(seen.stdin).toBe('');
      expect(seen.cwdName).toBe('workspace');
      expect(seen.context).toEqual(['brief.txt']);
      // WS-SUP-KI3: on Windows libuv re-adds its "required" variables from the parent when the
      // passed environment omits them. Pinned exactly here so any widening is a test failure.
      const libuvRequired =
        process.platform === 'win32'
          ? [
              'HOMEDRIVE',
              'HOMEPATH',
              'LOGONSERVER',
              'PATH',
              'SYSTEMDRIVE',
              'SYSTEMROOT',
              'TEMP',
              'USERDOMAIN',
              'USERNAME',
              'USERPROFILE',
              'WINDIR',
            ]
          : [];
      const allowed = new Set<string>(
        [...AGY_ENVIRONMENT_KEYS, 'TEMP', 'TMP', ...libuvRequired].map((k) => k.toUpperCase()),
      );
      expect(seen.envKeys.filter((k) => !allowed.has(k.toUpperCase()))).toEqual([]);
      // Negative control: an arbitrary parent variable never reaches the child.
      expect(seen.envKeys).not.toContain('ECHOO_WS_SUP_WITHHELD');
    } finally {
      delete process.env.ECHOO_WS_SUP_WITHHELD;
    }
    expect(await readdir(scratchRoot)).toEqual([]);
  }, 30_000);

  it('parses JSON from the streamed response and passes the schema as a run file', async () => {
    const result = await cli().run(
      req('json', { responseFormat: 'json', jsonSchema: { type: 'object' } }),
    );
    expect(result).toMatchObject({ status: 'completed', json: { ok: true, n: 2 } });
    expect(result.text).toBe('{"ok":true,"n":2}');
  }, 30_000);

  it('passes quotes, backslashes, shell metacharacters and Unicode through --print byte-exact', async () => {
    const prompt = [
      'mock:echo',
      'He said "hi" and \\"escaped\\" C:\\dir\\ trailing\\',
      '--sandbox --dangerously-skip-permissions',
      '%PATH% & | ^ < > !x! `y` $z',
      '\ttab, ünïcödé, 日本語, 🎬',
      'ends with backslashes \\\\',
    ].join('\n');
    const result = await cli().run(req('echo', { prompt }));
    const seen = JSON.parse(result.text ?? '{}') as { prompt: string; args: string[] };
    expect(seen.prompt).toBe(prompt);
    // The flag-like line stayed inside the prompt argument; no extra argument appeared.
    expect(seen.args).toEqual([`--print=${prompt}`, ...AGY_BASE_ARGS]);
  }, 30_000);

  it('spawns a prompt at the agy cap made only of quotes (worst-case Windows quoting)', async () => {
    const head = 'mock:echo\n';
    const prompt = head + '"'.repeat(AGY_MAX_PROMPT_BYTES - head.length);
    expect(Buffer.byteLength(prompt)).toBe(AGY_MAX_PROMPT_BYTES);
    const result = await cli().run(req('echo', { prompt }));
    expect(result.status).toBe('completed');
    expect((JSON.parse(result.text ?? '{}') as { prompt: string }).prompt).toBe(prompt);
  }, 30_000);

  it('reproduces the smoke failure when --print is passed bare before another flag', async () => {
    const bare: SupplierCliDialect = {
      ...agyDialect,
      buildArgs: (input) => ['--print', ...agyDialect.buildArgs(input).slice(1)],
    };
    const result = await createSupplierCli({
      dialect: mockAgyDialect(undefined, bare),
      executablePath: process.execPath,
      scratchRoot,
    }).run(req('stream'));
    expect(result).toMatchObject({ status: 'failed', error: 'supplier_failed', exitCode: 2 });
    expect(result.diagnostics.join('\n')).toContain('--print took "--output-format" as its prompt');
  }, 30_000);

  it('accepts CRLF stream lines', async () => {
    expect(await cli().run(req('crlf'))).toMatchObject({ status: 'completed', text: 'Hi' });
  }, 30_000);

  it.each([
    ['plain', 'supplier_output_invalid', 'output: non_json_line'],
    ['invalid-json', 'supplier_output_invalid', 'output: non_json_line'],
    ['no-result', 'supplier_output_invalid', 'output: no_result_record'],
    ['type-keyed', 'supplier_output_invalid', 'output: untyped_record'],
    ['exit', 'supplier_failed', 'stderr: boom: internal failure'],
    ['auth', 'supplier_auth_required', null],
    ['auth-result', 'supplier_auth_required', null],
  ] as const)(
    'maps mock mode %s to %s without scraping',
    async (mode, error, diagnostic) => {
      const result = await cli().run(req(mode));
      expect(result).toMatchObject({ status: 'failed', error });
      expect(result).not.toHaveProperty('text');
      if (diagnostic) expect(result.diagnostics).toContain(diagnostic);
    },
    30_000,
  );

  it('maps the observed logged-out output to auth_required and never echoes the login URL', async () => {
    const result = await cli().run(req('auth'));
    expect(result).toMatchObject({
      status: 'failed',
      error: 'supplier_auth_required',
    });
    // Fail-fast (WS-SUP-D11) races this mock's own exit: killed (null) or exited 1, same error.
    expect([1, null]).toContain(result.exitCode);
    const text = result.diagnostics.join('\n');
    expect(text).toContain('Authentication required. Please visit the URL to log in:');
    expect(text).toContain('<url>');
    for (const leaked of [
      'https://',
      'accounts.example.test',
      'state=',
      's3cr3t-state',
      'client_id',
    ])
      expect(text).not.toContain(leaked);
    expect(result).not.toHaveProperty('sessionId');
  }, 30_000);

  it('redacts paths and tokens from real stderr', async () => {
    const result = await cli().run(req('stderr-paths'));
    expect(result.error).toBe('supplier_failed');
    expect(result.diagnostics).toEqual([
      'output: no_result_record',
      'stderr: failed reading <path> token <redacted>',
    ]);
  }, 30_000);

  it('caps huge output and an endless line by killing the process', async () => {
    for (const mode of ['huge', 'long-line']) {
      const result = await cli().run(req(mode));
      expect(result, mode).toMatchObject({
        status: 'failed',
        error: 'supplier_output_limit',
        exitCode: null,
      });
    }
    expect(await readdir(scratchRoot)).toEqual([]);
  }, 60_000);

  it('cancels a slow run once it has spawned', async () => {
    const controller = new AbortController();
    const result = await cli().run(req('slow'), {
      signal: controller.signal,
      onEvent: (event) => {
        if (event.kind === 'progress' && event.stage === 'spawned') controller.abort();
      },
    });
    expect(result).toMatchObject({
      status: 'cancelled',
      error: 'supplier_cancelled',
      exitCode: null,
    });
    expect(await readdir(scratchRoot)).toEqual([]);
  }, 30_000);

  it.runIf(process.platform === 'win32')(
    'times out a hung run and kills the whole process tree, grandchild included',
    async () => {
      const pidFile = path.join(sandbox, 'grandchild.pid');
      const timers: Timer[] = [];
      const result = await cli({ pidFile, timers }).run(req('hang'), {
        onEvent: (event) => {
          // Barrier: the mock has spawned its grandchild and recorded its pid.
          if (event.kind === 'notice' && event.label === 'mock_ready') timers[0]?.fire();
        },
      });
      expect(result).toMatchObject({
        status: 'timeout',
        error: 'supplier_timeout',
        exitCode: null,
      });
      expect(result.diagnostics).not.toContain('run_directory_cleanup_failed');
      const pid = Number(readFileSync(pidFile, 'utf8'));
      expect(pid).toBeGreaterThan(0);
      // The grandchild shared stdout, so `close` (and this result) only came after it was gone.
      expect(() => process.kill(pid, 0)).toThrow();
      expect(existsSync(scratchRoot) && (await readdir(scratchRoot))).toEqual([]);
    },
    30_000,
  );
});
