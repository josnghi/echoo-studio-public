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
  CLAUDE_BASE_ARGS,
  CLAUDE_ENVIRONMENT_KEYS,
  claudeDialect,
} from '../../packages/adapters/src/supplier-cli/claude';
import type { SupplierCliDialect } from '../../packages/adapters/src/supplier-cli/dialect';
import { createSupplierProcessRunner } from '../../packages/adapters/src/supplier-cli/process';
import { createSupplierCli } from '../../packages/adapters/src/supplier-cli/runner';
import { mockClaudeDialect } from '../helpers/supplier-cli/claude';

/**
 * WS-CLI-02: the unchanged Claude Code argument array against a mock that parses it the way
 * commander does for `claude` 2.1.314, through the real WS-SUP process boundary (stdin prompt,
 * environment allowlist, private run directory, tree kill).
 */
let sandbox: string, scratchRoot: string, contextRoot: string;
beforeEach(async () => {
  sandbox = await mkdtemp(path.join(os.tmpdir(), 'ws-cli-02-claude-'));
  scratchRoot = path.join(sandbox, 'scratch');
  contextRoot = path.join(sandbox, 'context-root');
  await mkdir(scratchRoot);
  await mkdir(contextRoot);
  await writeFile(path.join(contextRoot, 'brief.txt'), 'brief');
});
afterEach(async () => {
  await rm(sandbox, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

type Timer = { fire: () => void };
function cli(
  options: { pidFile?: string; timers?: Timer[]; dialect?: SupplierCliDialect } = {},
): SupplierCliPort {
  return createSupplierCli({
    dialect: options.dialect ?? mockClaudeDialect(options.pidFile),
    executablePath: process.execPath,
    contextRoot,
    scratchRoot,
    // The run timeout is fired by the test (a barrier, not a sleep); kill grace stays real.
    processRunner: createSupplierProcessRunner({
      setTimer: (ms, callback) => {
        if (options.timers && ms === 60_000) {
          options.timers.push({ fire: callback });
          return () => undefined;
        }
        const handle = setTimeout(callback, ms);
        return () => clearTimeout(handle);
      },
    }),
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

type Echo = {
  args: string[];
  positionals: string[];
  stdin: string;
  resume: string | null;
  schema: unknown;
  settings: unknown;
  cwdName: string;
  envKeys: string[];
  context: string[];
};

describe('WS-CLI-02 Claude Code dialect (mock Claude CLI, real processes)', () => {
  it('checks `<version> (Claude Code)` through the real process', async () => {
    const readiness = await cli().check();
    expect(readiness).toMatchObject({
      state: 'ready',
      identity: { version: '2.1.314' },
      capabilities: { supplierId: 'claude', sessions: 'verified' },
    });
    expect(await readdir(scratchRoot)).toEqual([]);
  }, 30_000);

  it('streams a text run end to end with the session id and removes the run directory', async () => {
    const events: SupplierCliEvent[] = [];
    const result = await cli().run(req('stream'), { onEvent: (e) => events.push(e) });
    expect(result).toMatchObject({
      status: 'completed',
      error: null,
      text: 'Hello',
      sessionId: '5f0c1d2e-3b4a-4c5d-8e9f-0a1b2c3d4e5f',
      exitCode: 0,
    });
    expect(
      events.filter((e) => e.kind === 'text_delta').map((e) => e.kind === 'text_delta' && e.text),
    ).toEqual(['Hel', 'lo']);
    expect(await readdir(scratchRoot)).toEqual([]);
  }, 30_000);

  it('delivers the prompt on stdin byte-exact and withholds every CLAUDE* and ANTHROPIC* variable', async () => {
    const planted = [
      'ANTHROPIC_API_KEY',
      'CLAUDECODE',
      'CLAUDE_CODE_SESSION_ID',
      'CLAUDE_CONFIG_DIR',
    ];
    const previous = new Map(planted.map((key) => [key, process.env[key]]));
    for (const key of planted) process.env[key] ??= `must-not-leak-${key}`;
    const prompt = [
      'mock:echo',
      'He said "hi" C:\\dir\\ trailing\\',
      '--dangerously-skip-permissions --permission-mode bypassPermissions',
      '%PATH% & | ^ < > `y` $z',
      'ünïcödé, 日本語, 🎬',
    ].join('\n');
    try {
      const result = await cli().run(
        req('echo', { prompt, context: { text: 'inline', files: ['brief.txt'] } }),
      );
      expect(result.status).toBe('completed');
      const seen = JSON.parse(result.text ?? '{}') as Echo;
      expect(seen.args).toEqual([...CLAUDE_BASE_ARGS]);
      expect(seen.positionals).toEqual([]);
      expect(seen.settings).toEqual({ env: { DISABLE_AUTOUPDATER: '1' } });
      expect(seen.stdin).toBe(
        `${prompt}\n\n--- Context ---\ninline\n\n--- Context files (relative to the working directory) ---\ncontext/brief.txt\n`,
      );
      expect(seen.cwdName).toBe('workspace');
      expect(seen.context).toEqual(['brief.txt']);
      // The parent (this test, possibly inside a Claude Code session) has CLAUDE* variables.
      expect(seen.envKeys.filter((k) => /^(?:ANTHROPIC|CLAUDE)/iu.test(k))).toEqual([]);
      // WS-SUP-KI3: libuv re-adds its "required" variables on Windows; pinned exactly.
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
        [...CLAUDE_ENVIRONMENT_KEYS, 'TEMP', 'TMP', ...libuvRequired].map((k) => k.toUpperCase()),
      );
      expect(seen.envKeys.filter((k) => !allowed.has(k.toUpperCase()))).toEqual([]);
    } finally {
      for (const [key, value] of previous)
        if (value === undefined) Reflect.deleteProperty(process.env, key);
        else process.env[key] = value;
    }
    expect(await readdir(scratchRoot)).toEqual([]);
  }, 30_000);

  it('passes the schema inline and returns structured_output as json', async () => {
    const schema = { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'] };
    const echo = await cli().run(
      req('echo', { prompt: 'mock:echo', responseFormat: 'json', jsonSchema: schema }),
    );
    expect(echo.status).toBe('completed');
    expect((echo.json as Echo).schema).toEqual(schema);
    expect((echo.json as Echo).args.slice(-2)).toEqual(['--json-schema', JSON.stringify(schema)]);
    expect(
      await cli().run(req('json', { responseFormat: 'json', jsonSchema: { type: 'object' } })),
    ).toMatchObject({ status: 'completed', json: { ok: true, n: 2 } });
    expect(await cli().run(req('json-text', { responseFormat: 'json' }))).toMatchObject({
      status: 'completed',
      json: { ok: true },
    });
  }, 30_000);

  it('resumes with `--resume <id>`', async () => {
    const id = '5f0c1d2e-3b4a-4c5d-8e9f-000000000042';
    const result = await cli().run(req('echo', { sessionId: id }));
    expect(result).toMatchObject({ status: 'completed', sessionId: id });
    const seen = JSON.parse(result.text ?? '{}') as Echo;
    expect(seen.resume).toBe(id);
    expect(seen.args).toEqual([...CLAUDE_BASE_ARGS, '--resume', id]);
  }, 30_000);

  it('fails as the CLI would without --verbose for stream-json (negative control)', async () => {
    const quiet: SupplierCliDialect = {
      ...claudeDialect,
      buildArgs: (input) => claudeDialect.buildArgs(input).filter((a) => a !== '--verbose'),
    };
    const result = await cli({ dialect: mockClaudeDialect(undefined, quiet) }).run(req('stream'));
    expect(result).toMatchObject({ status: 'failed', error: 'supplier_failed', exitCode: 1 });
    expect(result.diagnostics.join('\n')).toContain('requires --verbose');
  }, 30_000);

  it.each([
    ['plain', 'supplier_output_invalid', 'output: non_json_line'],
    ['no-result', 'supplier_output_invalid', 'output: no_result_record'],
    ['unknown-shape', 'supplier_output_invalid', 'output: untyped_record'],
    ['error-result', 'supplier_failed', null],
    ['auth', 'supplier_auth_required', null],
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

  it('labels tool use by name and never streams subagent text, tool input or tool output', async () => {
    const events: SupplierCliEvent[] = [];
    const result = await cli().run(req('tool'), { onEvent: (e) => events.push(e) });
    expect(result).toMatchObject({ status: 'completed', text: 'Read it' });
    const labels = events.flatMap((e) => (e.kind === 'notice' ? [e.label] : []));
    expect(labels).toContain('tool_use:Read');
    const deltas = events.flatMap((e) => (e.kind === 'text_delta' ? [e.text] : []));
    expect(deltas).toEqual(['Read it']);
    const all = JSON.stringify(events);
    for (const leaked of ['secret', 'subagent text']) expect(all).not.toContain(leaked);
  }, 30_000);

  it.runIf(process.platform === 'win32')(
    'times out a hung run and kills the whole process tree, grandchild included',
    async () => {
      const pidFile = path.join(sandbox, 'grandchild.pid');
      const timers: Timer[] = [];
      const result = await cli({ pidFile, timers }).run(req('hang'), {
        onEvent: (event) => {
          // Barrier: the mock has spawned its grandchild and recorded its pid.
          if (event.kind === 'notice' && event.label === 'system:init') timers[0]?.fire();
        },
      });
      expect(result).toMatchObject({
        status: 'timeout',
        error: 'supplier_timeout',
        exitCode: null,
      });
      const pid = Number(readFileSync(pidFile, 'utf8'));
      expect(pid).toBeGreaterThan(0);
      expect(() => process.kill(pid, 0)).toThrow();
      expect(existsSync(scratchRoot) && (await readdir(scratchRoot))).toEqual([]);
    },
    30_000,
  );
});
