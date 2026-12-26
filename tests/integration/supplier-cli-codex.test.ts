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
  CODEX_COMMON_ARGS,
  CODEX_ENVIRONMENT_KEYS,
  codexDialect,
} from '../../packages/adapters/src/supplier-cli/codex';
import type { SupplierCliDialect } from '../../packages/adapters/src/supplier-cli/dialect';
import { createSupplierProcessRunner } from '../../packages/adapters/src/supplier-cli/process';
import { createSupplierCli } from '../../packages/adapters/src/supplier-cli/runner';
import { mockCodexDialect } from '../helpers/supplier-cli/codex';

/**
 * WS-CLI-02: the unchanged Codex argument arrays against a mock that parses them the way clap does
 * for `codex exec` / `codex exec resume` 0.149.1, through the real WS-SUP process boundary (stdin
 * prompt, environment allowlist, private run directory, tree kill).
 */
let sandbox: string, scratchRoot: string, contextRoot: string;
beforeEach(async () => {
  sandbox = await mkdtemp(path.join(os.tmpdir(), 'ws-cli-02-codex-'));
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
    dialect: options.dialect ?? mockCodexDialect(options.pidFile),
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
  resume: string | null;
  stdin: string;
  schema: unknown;
  schemaInRunDirectory: boolean | null;
  cwdName: string;
  envKeys: string[];
  context: string[];
};

describe('WS-CLI-02 Codex dialect (mock Codex CLI, real processes)', () => {
  it('checks `codex-cli <version>` through the real process', async () => {
    const readiness = await cli().check();
    expect(readiness).toMatchObject({
      state: 'ready',
      identity: { version: '0.149.1' },
      capabilities: { supplierId: 'codex', sessions: 'verified' },
    });
    expect(await readdir(scratchRoot)).toEqual([]);
  }, 30_000);

  it('runs a text prompt end to end with the thread id and removes the run directory', async () => {
    const events: SupplierCliEvent[] = [];
    const result = await cli().run(req('stream'), { onEvent: (e) => events.push(e) });
    expect(result).toMatchObject({
      status: 'completed',
      error: null,
      text: 'Hello',
      sessionId: '0199a213-81c0-7800-8aa1-bbab2a035a53',
      exitCode: 0,
    });
    expect(
      events.filter((e) => e.kind === 'notice').map((e) => e.kind === 'notice' && e.label),
    ).toEqual(['thread.started', 'turn.started', 'item.completed:reasoning', 'turn.completed']);
    expect(await readdir(scratchRoot)).toEqual([]);
  }, 30_000);

  it('returns the last of several agent messages', async () => {
    expect(await cli().run(req('two-messages'))).toMatchObject({ text: 'Final answer' });
  }, 30_000);

  it('delivers the prompt on stdin byte-exact, with the fixed args, allowlisted env and staged context', async () => {
    process.env.ECHOO_WS_CLI_02_WITHHELD = 'must-not-leak';
    process.env.OPENAI_API_KEY ??= 'sk-must-not-reach-codex';
    const setKey = process.env.OPENAI_API_KEY === 'sk-must-not-reach-codex';
    const prompt = [
      'mock:echo',
      'He said "hi" C:\\dir\\ trailing\\',
      '--sandbox danger-full-access --dangerously-bypass-approvals-and-sandbox',
      '%PATH% & | ^ < > `y` $z',
      'ünïcödé, 日本語, 🎬',
    ].join('\n');
    try {
      const result = await cli().run(
        req('echo', { prompt, context: { text: 'inline', files: ['brief.txt'] } }),
      );
      expect(result.status).toBe('completed');
      const seen = JSON.parse(result.text ?? '{}') as Echo;
      expect(seen.args).toEqual(['exec', '--sandbox', 'read-only', ...CODEX_COMMON_ARGS, '-']);
      expect(seen.stdin).toBe(
        `${prompt}\n\n--- Context ---\ninline\n\n--- Context files (relative to the working directory) ---\ncontext/brief.txt\n`,
      );
      expect(seen.cwdName).toBe('workspace');
      expect(seen.context).toEqual(['brief.txt']);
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
        [...CODEX_ENVIRONMENT_KEYS, 'TEMP', 'TMP', ...libuvRequired].map((k) => k.toUpperCase()),
      );
      expect(seen.envKeys.filter((k) => !allowed.has(k.toUpperCase()))).toEqual([]);
      expect(seen.envKeys).not.toContain('ECHOO_WS_CLI_02_WITHHELD');
      expect(seen.envKeys).not.toContain('OPENAI_API_KEY');
    } finally {
      delete process.env.ECHOO_WS_CLI_02_WITHHELD;
      if (setKey) delete process.env.OPENAI_API_KEY;
    }
    expect(await readdir(scratchRoot)).toEqual([]);
  }, 30_000);

  it('passes the schema as a run-directory file and parses the JSON message', async () => {
    const schema = { type: 'object', properties: { ok: { type: 'boolean' } } };
    const withSchema = await cli().run(
      req('echo', { prompt: 'mock:echo', responseFormat: 'json', jsonSchema: schema }),
    );
    expect(withSchema.status).toBe('completed');
    const seen = withSchema.json as Echo;
    expect(seen.schema).toEqual(schema);
    expect(seen.schemaInRunDirectory).toBe(true);
    const json = await cli().run(
      req('json', { responseFormat: 'json', jsonSchema: { type: 'object' } }),
    );
    expect(json).toMatchObject({ status: 'completed', json: { ok: true, n: 2 } });
  }, 30_000);

  it('resumes with `exec resume <id> -`, which a clap parser accepts without --sandbox', async () => {
    const result = await cli().run(
      req('echo', { sessionId: '0199a213-81c0-7800-8aa1-000000000042' }),
    );
    expect(result).toMatchObject({
      status: 'completed',
      sessionId: '0199a213-81c0-7800-8aa1-000000000042',
    });
    const seen = JSON.parse(result.text ?? '{}') as Echo;
    expect(seen.resume).toBe('0199a213-81c0-7800-8aa1-000000000042');
    expect(seen.args).toEqual([
      'exec',
      'resume',
      ...CODEX_COMMON_ARGS,
      '0199a213-81c0-7800-8aa1-000000000042',
      '-',
    ]);
  }, 30_000);

  it('fails as clap does if --sandbox is passed to `exec resume` (negative control)', async () => {
    const naive: SupplierCliDialect = {
      ...codexDialect,
      buildArgs: (input) => {
        const args = codexDialect.buildArgs(input);
        return input.sessionId
          ? ['exec', 'resume', '--sandbox', 'read-only', ...args.slice(2)]
          : args;
      },
    };
    const result = await cli({ dialect: mockCodexDialect(undefined, naive) }).run(
      req('stream', { sessionId: 'abc' }),
    );
    expect(result).toMatchObject({ status: 'failed', error: 'supplier_failed', exitCode: 2 });
    expect(result.diagnostics.join('\n')).toContain("unexpected argument '--sandbox' found");
  }, 30_000);

  it.each([
    ['plain', 'supplier_output_invalid', 'output: non_json_line'],
    ['no-turn', 'supplier_output_invalid', 'output: no_turn_completed'],
    ['unknown-shape', 'supplier_output_invalid', 'output: untyped_record'],
    ['turn-failed', 'supplier_failed', null],
    ['auth', 'supplier_auth_required', null],
    ['auth-event', 'supplier_auth_required', null],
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

  it('labels tool items without exposing their command or output', async () => {
    const labels: string[] = [];
    const result = await cli().run(req('command'), {
      onEvent: (e) => {
        if (e.kind === 'notice') labels.push(e.label);
      },
    });
    expect(result).toMatchObject({ status: 'completed', text: 'Read it' });
    expect(labels).toContain('item.started:command_execution');
    expect(labels.join(' ')).not.toContain('Get-Content');
  }, 30_000);

  it.runIf(process.platform === 'win32')(
    'times out a hung run and kills the whole process tree, grandchild included',
    async () => {
      const pidFile = path.join(sandbox, 'grandchild.pid');
      const timers: Timer[] = [];
      const result = await cli({ pidFile, timers }).run(req('hang'), {
        onEvent: (event) => {
          // Barrier: the mock has spawned its grandchild and recorded its pid.
          if (event.kind === 'notice' && event.label === 'thread.started') timers[0]?.fire();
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
