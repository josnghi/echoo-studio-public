import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  SUPPLIER_CLI_ERROR_CODES,
  SUPPLIER_CLI_LIMITS,
  SupplierCliError,
  type SupplierCliErrorCode,
  type SupplierCliEvent,
  type SupplierCliRequest,
} from '../../packages/contracts/src/supplier-cli';
import { AGY_MAX_PROMPT_BYTES, agyDialect } from '../../packages/adapters/src/supplier-cli/agy';
import type {
  SupplierProcessRequest,
  SupplierProcessResult,
} from '../../packages/adapters/src/supplier-cli/process';
import {
  createSupplierCli,
  createSupplierRedactor,
  defaultSupplierScratchRoot,
  validateSupplierRequest,
  WINDOWS_COMMAND_LINE_LIMIT,
  worstCaseCommandLineLength,
  type SupplierCliConfig,
} from '../../packages/adapters/src/supplier-cli/runner';
import { exited, scriptedRunner, spyFiles } from '../helpers/supplier-cli';

const observedCodes = new Set<SupplierCliErrorCode>();
let sandbox: string, executable: string, scratchRoot: string, contextRoot: string;

beforeEach(async () => {
  sandbox = await mkdtemp(path.join(os.tmpdir(), 'ws-sup-unit-'));
  executable = path.join(sandbox, 'bin', 'agy.exe');
  scratchRoot = path.join(sandbox, 'scratch');
  contextRoot = path.join(sandbox, 'context-root');
  await mkdir(path.dirname(executable), { recursive: true });
  await mkdir(scratchRoot);
  await mkdir(path.join(contextRoot, 'notes'), { recursive: true });
  await writeFile(executable, 'fake executable bytes');
  await writeFile(path.join(contextRoot, 'brief.txt'), 'brief');
  await writeFile(path.join(contextRoot, 'notes', 'scene.md'), '# scene');
});
afterEach(async () => {
  await rm(sandbox, { recursive: true, force: true });
});
afterAll(() => {
  // Contract coverage: every error code the contract declares is produced by some test here.
  expect([...observedCodes].sort()).toEqual([...SUPPLIER_CLI_ERROR_CODES].sort());
});

const isVersion = (r: SupplierProcessRequest) => r.args.includes('--version');
const version = (r: SupplierProcessRequest) => exited(r, ['1.4.10']);
const neverSpawn = (): SupplierProcessResult => {
  throw new Error('unexpected spawn');
};

function adapter(
  script: (r: SupplierProcessRequest) => SupplierProcessResult | Promise<SupplierProcessResult>,
  config: Partial<SupplierCliConfig> = {},
) {
  const scripted = scriptedRunner((r) => (isVersion(r) ? version(r) : script(r)));
  let clock = 0;
  const cli = createSupplierCli({
    dialect: agyDialect,
    executablePath: executable,
    contextRoot,
    scratchRoot,
    processRunner: scripted.runner,
    now: () => new Date('2026-10-30T00:00:00.000Z'),
    monotonicMs: () => (clock += 125),
    ...config,
  });
  return { cli, requests: scripted.requests };
}

const req = (overrides: Partial<SupplierCliRequest> = {}): SupplierCliRequest => ({
  requestId: 'req-1',
  prompt: 'Say hello',
  context: {},
  responseFormat: 'text',
  timeoutMs: 30_000,
  ...overrides,
});

async function rejection(promise: Promise<unknown>): Promise<SupplierCliError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(SupplierCliError);
    observedCodes.add((error as SupplierCliError).code);
    return error as SupplierCliError;
  }
  throw new Error('expected a SupplierCliError');
}
const record = <T extends { error: SupplierCliErrorCode | null }>(result: T): T => {
  if (result.error) observedCodes.add(result.error);
  return result;
};

/** agy 1.4.11 records (WS-SUP-D9). */
const ok = (response: string, fields: Record<string, unknown> = {}) => ({
  event: 'result',
  result: { conversation_id: 's-1', num_turns: 1, response, status: 'SUCCESS', ...fields },
});
const deltaRecord = (text: string) => ({
  event: 'step_update',
  step_update: { state: 'ACTIVE', step_index: 1, step_type: 'agent_response', text_delta: text },
});

describe('WS-SUP supplier runner: readiness and identity', () => {
  it('is not configured without an absolute executable path', async () => {
    for (const executablePath of ['', 'agy.exe', 'bin\\agy.exe']) {
      const { cli, requests } = adapter(neverSpawn, { executablePath });
      expect((await cli.check()).state).toBe('not_configured');
      expect((await rejection(cli.run(req()))).code).toBe('supplier_not_configured');
      expect(requests).toHaveLength(0);
    }
  });

  it('is unavailable when the file is missing, not a file, or reports no version', async () => {
    const missing = adapter(neverSpawn, { executablePath: path.join(sandbox, 'none.exe') });
    expect(await missing.cli.check()).toMatchObject({
      state: 'unavailable',
      diagnostics: ['executable_missing'],
    });
    expect((await rejection(missing.cli.run(req()))).code).toBe('supplier_unavailable');

    await mkdir(path.join(sandbox, 'dir.exe'));
    const directory = adapter(neverSpawn, { executablePath: path.join(sandbox, 'dir.exe') });
    expect(await directory.cli.check()).toMatchObject({
      state: 'unavailable',
      diagnostics: ['not_regular_file'],
    });

    const usage = createSupplierCli({
      dialect: agyDialect,
      executablePath: executable,
      scratchRoot,
      processRunner: scriptedRunner((r) => exited(r, [], 2, `Usage of ${executable}:`)).runner,
    });
    const readiness = await usage.check();
    expect(readiness.state).toBe('unavailable');
    expect(readiness.diagnostics[0]).toBe('version_failed: exited 2');
    expect(readiness.diagnostics.join('\n')).not.toContain(sandbox);

    const garbled = createSupplierCli({
      dialect: agyDialect,
      executablePath: executable,
      scratchRoot,
      processRunner: scriptedRunner((r) => exited(r, ['agy version unknown'])).runner,
    });
    expect(await garbled.check()).toMatchObject({
      state: 'unavailable',
      diagnostics: ['version_unrecognized'],
    });
  });

  it('pins the SHA-256 at check, reports capabilities, and runs --version in a private directory', async () => {
    const { cli, requests } = adapter(neverSpawn);
    const readiness = await cli.check();
    expect(readiness).toMatchObject({
      state: 'ready',
      checkedAt: '2026-10-30T00:00:00.000Z',
      identity: { version: '1.4.10' },
      capabilities: {
        supplierId: 'agy',
        version: '1.4.10',
        streaming: 'verified',
        maxPromptBytes: AGY_MAX_PROMPT_BYTES,
      },
    });
    expect(readiness.identity?.sha256).toMatch(/^[0-9a-f]{64}$/u);
    expect(requests[0]?.args).toEqual(['--version']);
    expect(requests[0]?.cwd.startsWith(scratchRoot)).toBe(true);
    expect(await readdir(scratchRoot)).toEqual([]);
  });

  it('defaults the scratch root to the long-form temp directory; an explicit root is used as given (WS-CLI-02-KI19)', async () => {
    const longTemp = realpathSync.native(os.tmpdir());
    expect(defaultSupplierScratchRoot()).toBe(longTemp);
    const scripted = scriptedRunner(version);
    const byDefault = createSupplierCli({
      dialect: agyDialect,
      executablePath: executable,
      processRunner: scripted.runner,
    });
    expect((await byDefault.check()).state).toBe('ready');
    // The child's cwd is <run directory>\workspace.
    const runDirectory = path.dirname(scripted.requests[0]?.cwd ?? '');
    expect(path.dirname(runDirectory)).toBe(longTemp);
    expect(path.basename(runDirectory)).toMatch(/^echoo-supplier-/u);
    expect(existsSync(runDirectory)).toBe(false);

    // An explicit root is used exactly as given. It sits under the raw os.tmpdir(), so where TEMP
    // has a short name (as on the PO's machine) this also shows it is not resolved.
    const { cli, requests } = adapter(neverSpawn);
    await cli.check();
    expect(scratchRoot.startsWith(os.tmpdir())).toBe(true);
    expect(path.dirname(path.dirname(requests[0]?.cwd ?? ''))).toBe(scratchRoot);
  });

  it('refuses a binary that differs from the configured digest', async () => {
    const { cli, requests } = adapter(neverSpawn, { expectedSha256: 'a'.repeat(64) });
    expect((await cli.check()).state).toBe('identity_changed');
    expect((await rejection(cli.run(req()))).code).toBe('supplier_identity_changed');
    expect(requests).toHaveLength(0);
  });

  it('hashes the executable once before and once after every run', async () => {
    const spy = spyFiles();
    const { cli } = adapter((r) => exited(r, [ok('hi')]), { files: spy.files });
    await cli.check();
    const before = spy.touched.filter((t) => t.op === 'sha256').length;
    expect((await cli.run(req())).status).toBe('completed');
    expect((await cli.run(req())).status).toBe('completed');
    expect(spy.touched.filter((t) => t.op === 'sha256').length - before).toBe(4);
  });

  it('re-verifies a binary that changed between runs, announces it, and continues (default)', async () => {
    const { cli, requests } = adapter((r) => exited(r, [ok('hi')]));
    const first = await cli.check();
    await writeFile(executable, 'updated executable bytes');
    const events: SupplierCliEvent[] = [];
    const result = await cli.run(req(), { onEvent: (e) => events.push(e) });
    expect(result).toMatchObject({ status: 'completed', error: null, text: 'hi' });
    expect(events.slice(0, 2)).toEqual([
      { kind: 'progress', stage: 'verifying' },
      { kind: 'notice', label: 'identity_reverified:1.4.10' },
    ]);
    // The version command ran again for the new binary, and the new identity is recorded.
    expect(requests.filter(isVersion)).toHaveLength(2);
    const now = await cli.check();
    expect(now.state).toBe('ready');
    expect(now.identity?.sha256).not.toBe(first.identity?.sha256);
    // Negative control: an unchanged binary is not re-verified.
    await cli.run(req(), { onEvent: (e) => events.push(e) });
    expect(requests.filter(isVersion)).toHaveLength(3);
    expect(
      events.filter((e) => e.kind === 'notice' && e.label.startsWith('identity_')),
    ).toHaveLength(1);
  });

  it('refuses a changed binary that no longer passes the version check', async () => {
    let versionCalls = 0;
    const scripted = scriptedRunner((r) =>
      isVersion(r)
        ? ++versionCalls === 1
          ? version(r)
          : exited(r, [], 2, 'Usage of agy.exe:')
        : exited(r, [ok('hi')]),
    );
    const cli = createSupplierCli({
      dialect: agyDialect,
      executablePath: executable,
      scratchRoot,
      processRunner: scripted.runner,
    });
    expect((await cli.check()).state).toBe('ready');
    await writeFile(executable, 'broken executable bytes');
    const error = await rejection(cli.run(req()));
    expect(error.code).toBe('supplier_unavailable');
    expect(error.diagnostics.slice(0, 2)).toEqual([
      'identity_reverify_failed',
      'version_failed: exited 2',
    ]);
    expect(scripted.requests.filter((r) => !isVersion(r))).toHaveLength(0);
  });

  it('strict mode accepts only the configured digest and refuses any change', async () => {
    const digest = createHash('sha256').update(readFileSync(executable)).digest('hex');
    const { cli, requests } = adapter((r) => exited(r, [ok('hi')]), {
      expectedSha256: digest.toUpperCase(),
    });
    expect((await cli.run(req())).status).toBe('completed');
    await writeFile(executable, 'updated executable bytes');
    expect((await rejection(cli.run(req()))).code).toBe('supplier_identity_changed');
    expect((await cli.check()).state).toBe('identity_changed');
    expect((await rejection(cli.run(req()))).code).toBe('supplier_identity_changed');
    expect(requests.filter((r) => !isVersion(r))).toHaveLength(1);
  });

  it('marks a run whose binary changed while it ran as identity_changed and withholds its output', async () => {
    let swap = true;
    const { cli } = adapter(async (r) => {
      if (swap) await writeFile(executable, `self-updated ${String(Date.now())}`);
      swap = false;
      return exited(r, [ok('tainted answer')]);
    });
    const tainted = record(await cli.run(req()));
    expect(tainted).toMatchObject({
      status: 'failed',
      error: 'supplier_identity_changed',
      exitCode: 0,
      diagnostics: ['identity_changed_during_run', 'outcome_before_identity_check: exited'],
    });
    expect(tainted).not.toHaveProperty('text');
    expect(tainted).not.toHaveProperty('sessionId');
    // Default mode: the next run re-verifies the updated binary and proceeds.
    const events: SupplierCliEvent[] = [];
    expect((await cli.run(req(), { onEvent: (e) => events.push(e) })).status).toBe('completed');
    expect(events).toContainEqual({ kind: 'notice', label: 'identity_reverified:1.4.10' });
  });

  it('marks timed-out and vanished-binary runs as identity_changed too', async () => {
    const timedOut = record(
      await adapter(async () => {
        await writeFile(executable, 'updated during a hang');
        return { kind: 'timeout', stderr: '', stdoutBytes: 0 };
      }).cli.run(req()),
    );
    expect(timedOut).toMatchObject({
      status: 'failed',
      error: 'supplier_identity_changed',
      diagnostics: ['identity_changed_during_run', 'outcome_before_identity_check: timeout'],
    });

    const vanished = record(
      await adapter(async (r) => {
        await rm(executable);
        return exited(r, [ok('x')]);
      }).cli.run(req()),
    );
    expect(vanished).toMatchObject({
      error: 'supplier_identity_changed',
      diagnostics: ['identity_unreadable_after_run', 'outcome_before_identity_check: exited'],
    });
  });
});

describe('WS-SUP supplier runner: results', () => {
  it('completes a text run with streamed events, session, timing and a removed run directory', async () => {
    let workspaceSeen = '';
    const { cli, requests } = adapter((r) => {
      workspaceSeen = r.cwd;
      expect(existsSync(r.cwd)).toBe(true);
      expect(r.tempDirectory.startsWith(path.dirname(r.cwd))).toBe(true);
      return exited(r, [
        { conversation_id: 's-1', event: 'init', init: { tools: [] } },
        deltaRecord('Hi'),
        ok('Hi there'),
      ]);
    });
    const events: SupplierCliEvent[] = [];
    const result = await cli.run(req(), { onEvent: (e) => events.push(e) });
    expect(result).toEqual({
      requestId: 'req-1',
      supplierId: 'agy',
      status: 'completed',
      error: null,
      text: 'Hi there',
      sessionId: 's-1',
      exitCode: 0,
      startedAt: '2026-10-30T00:00:00.000Z',
      durationMs: 125,
      diagnostics: [],
      eventCount: 6,
      droppedEvents: 0,
    });
    expect(events).toEqual([
      { kind: 'progress', stage: 'verifying' },
      { kind: 'progress', stage: 'spawned' },
      { kind: 'notice', label: 'init' },
      { kind: 'text_delta', text: 'Hi', truncated: false },
      { kind: 'notice', label: 'result:SUCCESS' },
      { kind: 'progress', stage: 'exited' },
    ]);
    const run = requests.find((r) => !isVersion(r))!;
    expect(run.args).toEqual(
      agyDialect.buildArgs({
        prompt: 'Say hello',
        responseFormat: 'text',
        jsonSchemaPath: null,
        sessionId: null,
      }),
    );
    expect(run.args[0]).toBe('--print=Say hello');
    // Argument transport: stdin is closed empty.
    expect(run.stdin).toBe('');
    expect(run.environmentKeys).toEqual(agyDialect.environmentKeys);
    expect(existsSync(workspaceSeen)).toBe(false);
    expect(await readdir(scratchRoot)).toEqual([]);
  });

  it('returns JSON parsed from the response text, with the schema in a run file', async () => {
    const schema = { type: 'object', properties: { ok: { type: 'boolean' } } };
    const { cli, requests } = adapter((r) => {
      const at = r.args.indexOf('--json-schema');
      const schemaPath = r.args[at + 1]!;
      expect(path.dirname(schemaPath)).toBe(path.dirname(r.cwd));
      expect(JSON.parse(readFileSync(schemaPath, 'utf8'))).toEqual(schema);
      return exited(r, [ok('{"ok":true}')]);
    });
    const structured = await cli.run(
      req({ responseFormat: 'json', jsonSchema: schema, sessionId: 'conv-7' }),
    );
    expect(structured).toMatchObject({ status: 'completed', json: { ok: true } });
    expect(requests.at(-1)?.args.slice(-2)).toEqual(['--conversation', 'conv-7']);

    const fromText = adapter((r) => exited(r, [ok('{"n":1}')]));
    expect(await fromText.cli.run(req({ responseFormat: 'json' }))).toMatchObject({
      status: 'completed',
      json: { n: 1 },
      text: '{"n":1}',
    });

    const notJson = adapter((r) => exited(r, [ok('not json')]));
    const invalid = record(await notJson.cli.run(req({ responseFormat: 'json' })));
    expect(invalid).toMatchObject({
      status: 'failed',
      error: 'supplier_output_invalid',
      diagnostics: ['output: json_unparseable', 'stream: not json'],
    });
    expect(invalid).not.toHaveProperty('text');
    expect(invalid).not.toHaveProperty('json');
  });

  it.each([
    ['fenced', '```json\n{"ok":true}\n```'],
    ['final_line', 'Checking the supplied evidence.\n{"ok":true}'],
  ] as const)(
    'accepts %s JSON only from a verified successful agy result',
    async (jsonTextMode, text) => {
      const request = req({ responseFormat: 'json', jsonTextMode });
      const success = adapter((r) => exited(r, [ok(text)]));
      expect(await success.cli.run(request)).toMatchObject({
        status: 'completed',
        json: { ok: true },
      });
      const failure = adapter((r) =>
        exited(r, [
          { event: 'step_update', step_update: { step_type: 'agent_response', text_delta: text } },
        ]),
      );
      const result = await failure.cli.run(request);
      expect(result).toMatchObject({ status: 'failed', error: 'supplier_output_invalid' });
      expect(result).not.toHaveProperty('text');
      expect(result).not.toHaveProperty('json');
    },
  );

  it('fails closed with a key-only shape summary when output is not the dialect shape', async () => {
    const { cli } = adapter((r) => exited(r, [{ answer: 'private words' }]));
    const result = record(await cli.run(req()));
    expect(result).toMatchObject({
      status: 'failed',
      error: 'supplier_output_invalid',
      exitCode: 0,
      diagnostics: ['output: untyped_record', 'shape: event=? keys=[answer]'],
    });
    expect(JSON.stringify(result)).not.toContain('private words');
  });

  it('maps exits, error results and login failures', async () => {
    const failed = record(await adapter((r) => exited(r, [], 3, 'boom')).cli.run(req()));
    expect(failed).toMatchObject({
      status: 'failed',
      error: 'supplier_failed',
      exitCode: 3,
      diagnostics: ['output: no_result_record', 'stderr: boom'],
    });

    const errorResult = record(
      await adapter((r) => exited(r, [ok('model overloaded', { status: 'ERROR' })])).cli.run(req()),
    );
    expect(errorResult).toMatchObject({ status: 'failed', error: 'supplier_failed', exitCode: 0 });

    const authStderr = record(
      await adapter((r) => exited(r, [], 1, 'Error: not logged in')).cli.run(req()),
    );
    expect(authStderr).toMatchObject({ status: 'failed', error: 'supplier_auth_required' });

    const authResult = record(
      await adapter((r) =>
        exited(r, [ok('', { status: 'ERROR', error: 'Authentication required' })], 1),
      ).cli.run(req()),
    );
    expect(authResult.error).toBe('supplier_auth_required');
  });

  it('maps timeout, cancel, output overrun and spawn failure', async () => {
    const cases: [SupplierProcessResult['kind'], string, SupplierCliErrorCode][] = [
      ['timeout', 'timeout', 'supplier_timeout'],
      ['cancelled', 'cancelled', 'supplier_cancelled'],
      ['output_limit', 'failed', 'supplier_output_limit'],
      ['spawn_failed', 'failed', 'supplier_unavailable'],
      ['stderr_stop', 'failed', 'supplier_auth_required'],
    ];
    for (const [kind, status, error] of cases) {
      const result = record(
        await adapter(
          () => ({ kind, stderr: '', stdoutBytes: 0 }) as SupplierProcessResult,
        ).cli.run(req()),
      );
      expect(result, kind).toMatchObject({ status, error, exitCode: null });
      expect(result).not.toHaveProperty('text');
    }
  });

  it('passes the caller signal to the process runner', async () => {
    const controller = new AbortController();
    const { cli, requests } = adapter((r) => {
      expect(r.signal).toBe(controller.signal);
      return { kind: 'cancelled', stderr: '', stdoutBytes: 0 };
    });
    controller.abort();
    expect((await cli.run(req(), { signal: controller.signal })).status).toBe('cancelled');
    expect(requests.filter((r) => !isVersion(r))).toHaveLength(1);
  });
});

describe('WS-SUP supplier runner: requests, context and bounds', () => {
  it('rejects invalid requests before any process starts', async () => {
    const bad: [string, Partial<SupplierCliRequest>][] = [
      ['request_id_invalid', { requestId: '-x' }],
      ['prompt_empty', { prompt: '   ' }],
      ['timeout_out_of_range', { timeoutMs: 10 }],
      ['timeout_out_of_range', { timeoutMs: 1.5e9 }],
      ['response_format_invalid', { responseFormat: 'xml' as never }],
      ['json_schema_requires_json', { jsonSchema: {} }],
      ['json_schema_invalid', { responseFormat: 'json', jsonSchema: [] as never }],
      ['json_schema_too_large', { responseFormat: 'json', jsonSchema: { d: 'x'.repeat(70_000) } }],
      ['session_id_invalid', { sessionId: '--continue' }],
      ['context_file_not_relative', { context: { files: ['C:\\Windows\\win.ini'] } }],
      ['context_file_not_relative', { context: { files: ['/etc/passwd'] } }],
      ['context_file_not_relative', { context: { files: ['brief.txt:stream'] } }],
      ['context_file_unsafe', { context: { files: ['../outside.txt'] } }],
      ['context_file_unsafe', { context: { files: ['notes//scene.md'] } }],
      ['context_file_duplicate', { context: { files: ['brief.txt', 'BRIEF.txt'] } }],
      [
        'context_file_count',
        { context: { files: Array.from({ length: 33 }, (_, i) => `f${String(i)}.txt`) } },
      ],
      ['prompt_too_large', { prompt: 'p'.repeat(AGY_MAX_PROMPT_BYTES + 1) }],
      // Multi-byte text is measured in UTF-8 bytes, not characters.
      ['prompt_too_large', { prompt: 'é'.repeat(AGY_MAX_PROMPT_BYTES / 2 + 1) }],
      ['prompt_too_large', { prompt: 'p', context: { text: 'c'.repeat(AGY_MAX_PROMPT_BYTES) } }],
      ['prompt_contains_nul', { prompt: 'a\0b' }],
    ];
    const { cli, requests } = adapter((r) => exited(r, [ok('x')]));
    for (const [reason, overrides] of bad) {
      const error = await rejection(cli.run(req(overrides)));
      expect(error.code, reason).toBe('supplier_request_invalid');
      expect(error.diagnostics, reason).toEqual([reason]);
    }
    expect(requests).toHaveLength(0);
    expect(() =>
      validateSupplierRequest(req({ context: { files: ['notes/scene.md'] } })),
    ).not.toThrow();
  });

  it('refuses context files without a root, missing, or not regular files, and cleans up', async () => {
    const noRoot = createSupplierCli({
      dialect: agyDialect,
      executablePath: executable,
      scratchRoot,
      processRunner: scriptedRunner(version).runner,
    });
    expect(
      (await rejection(noRoot.run(req({ context: { files: ['brief.txt'] } })))).diagnostics,
    ).toEqual(['context_root_not_configured']);

    const { cli, requests } = adapter((r) => exited(r, [ok('x')]));
    expect(
      (await rejection(cli.run(req({ context: { files: ['absent.txt'] } })))).diagnostics,
    ).toEqual(['context_file_missing']);
    expect((await rejection(cli.run(req({ context: { files: ['notes'] } })))).diagnostics).toEqual([
      'context_file_not_regular',
    ]);
    expect(requests.filter((r) => !isVersion(r))).toHaveLength(0);
    expect(await readdir(scratchRoot)).toEqual([]);
  });

  it('stages context into the private workspace and touches no other file (filesystem spy)', async () => {
    const spy = spyFiles();
    let staged: string[] = [];
    const { cli } = adapter(
      (r) => {
        staged = [
          readFileSync(path.join(r.cwd, 'context', 'brief.txt'), 'utf8'),
          readFileSync(path.join(r.cwd, 'context', 'notes', 'scene.md'), 'utf8'),
        ];
        return exited(r, [ok('done')]);
      },
      { files: spy.files },
    );
    const result = await cli.run(
      req({ context: { text: 'Inline brief', files: ['brief.txt', 'notes\\scene.md'] } }),
    );
    expect(result.status).toBe('completed');
    expect(staged).toEqual(['brief', '# scene']);
    // Both spellings of each root: os.tmpdir() may be an 8.3 short path that realpath expands.
    const allowed = [executable, scratchRoot, contextRoot]
      .flatMap((p) => [p, realpathSync.native(p)])
      .map((p) => p.toLowerCase());
    const outside = spy.touched.filter(
      ({ target }) => !allowed.some((root) => target.toLowerCase().startsWith(root)),
    );
    expect(outside).toEqual([]);
    // Context is only ever read (realpath/lstat/copy source); writes stay inside the run directory.
    for (const { op, target } of spy.touched.filter((t) =>
      /mkdir|writeFile|destination|remove/u.test(t.op),
    ))
      expect(target.toLowerCase().startsWith(scratchRoot.toLowerCase()), op).toBe(true);
    expect(
      spy.touched.filter((t) => t.op === 'copyFile:source').map((t) => path.basename(t.target)),
    ).toEqual(['brief.txt', 'scene.md']);
    expect(await readdir(scratchRoot)).toEqual([]);
  });

  it('composes inline context and staged file names into the one --print argument', async () => {
    const { cli, requests } = adapter((r) => exited(r, [ok('x')]));
    await cli.run(req({ context: { text: 'Inline brief', files: ['notes/scene.md'] } }));
    const composed =
      'Say hello\n\n--- Context ---\nInline brief\n\n--- Context files (relative to the working directory) ---\ncontext/notes/scene.md';
    expect(requests.at(-1)?.args[0]).toBe(`--print=${composed}`);
    expect(requests.at(-1)?.args.filter((a) => a.includes('Say hello'))).toHaveLength(1);
    expect(requests.at(-1)?.stdin).toBe('');
  });

  it('still feeds stdin for a dialect that declares stdin transport', async () => {
    const { cli, requests } = adapter((r) => exited(r, [ok('x')]), {
      dialect: { ...agyDialect, promptTransport: 'stdin', buildArgs: () => ['--print'] },
    });
    await cli.run(req());
    expect(requests.at(-1)?.stdin).toBe('Say hello\n');
    expect(requests.at(-1)?.args).toEqual(['--print']);
  });

  it('keeps the agy prompt cap inside the Windows command-line limit, with a refusing backstop', async () => {
    // The documented worst case: 14,000 bytes of `"`, a MAX_PATH executable and schema path, and a
    // maximum-length session id still fit (WS-SUP-D8).
    const worst = worstCaseCommandLineLength(
      `C:\\${'x'.repeat(256)}`,
      agyDialect.buildArgs({
        prompt: '"'.repeat(AGY_MAX_PROMPT_BYTES),
        responseFormat: 'json',
        jsonSchemaPath: `C:\\${'s'.repeat(256)}`,
        sessionId: `s${'1'.repeat(127)}`,
      }),
    );
    expect(worst).toBeLessThan(WINDOWS_COMMAND_LINE_LIMIT);
    // Negative control: a dialect that over-promises is stopped before any process starts.
    const { cli, requests } = adapter((r) => exited(r, [ok('x')]), {
      dialect: { ...agyDialect, maxPromptBytes: 100_000 },
    });
    const error = await rejection(cli.run(req({ prompt: 'p'.repeat(20_000) })));
    expect(error.diagnostics).toEqual(['command_line_too_long']);
    expect(requests.filter((r) => !isVersion(r))).toHaveLength(0);
    expect(await readdir(scratchRoot)).toEqual([]);
  });

  it('bounds events, truncates long deltas, redacts paths and survives a throwing listener', async () => {
    const many = Array.from({ length: SUPPLIER_CLI_LIMITS.maxEvents + 50 }, () => ({
      event: 'ping',
      ping: {},
    }));
    const { cli } = adapter((r) =>
      exited(r, [deltaRecord(`at ${contextRoot}\\x ${'word '.repeat(600)}`), ...many, ok('fine')]),
    );
    const events: SupplierCliEvent[] = [];
    const result = await cli.run(req(), {
      onEvent: (event) => {
        events.push(event);
        throw new Error('listener fault');
      },
    });
    expect(result.status).toBe('completed');
    expect(result.eventCount).toBe(SUPPLIER_CLI_LIMITS.maxEvents);
    // verifying + spawned + delta + pings + result notice + exited, minus the cap.
    expect(result.droppedEvents).toBe(55);
    expect(result.diagnostics).toEqual(['events_dropped: 55']);
    const delta = events.find((e) => e.kind === 'text_delta');
    expect(delta).toMatchObject({ kind: 'text_delta', truncated: true });
    expect(delta?.kind === 'text_delta' && delta.text.length).toBe(
      SUPPLIER_CLI_LIMITS.maxEventCharacters,
    );
    expect(JSON.stringify(events)).not.toContain(contextRoot);
  });

  it('redacts paths and token-like strings in bounded diagnostics', async () => {
    // The tail is kept, so the sensitive part sits at the end where it survives clipping.
    const stderr = `${'early noise '.repeat(200)}\ncannot open ${scratchRoot}\\echoo-supplier-1\\workspace\\x and C:\\Users\\someone\\a.txt key=${'Z'.repeat(64)}`;
    const result = record(await adapter((r) => exited(r, [], 2, stderr)).cli.run(req()));
    expect(result.error).toBe('supplier_failed');
    const text = result.diagnostics.join('\n');
    expect(text).toContain('cannot open <path>');
    expect(text).toContain('<redacted>');
    expect(text).not.toContain(sandbox);
    expect(text).not.toContain('someone');
    expect(text).not.toContain('Z'.repeat(64));
    for (const line of result.diagnostics)
      expect(line.length).toBeLessThanOrEqual(SUPPLIER_CLI_LIMITS.diagnosticCharacters);

    const redact = createSupplierRedactor(['/home/me/run']);
    expect(redact('see /home/me/run/a and D:\\x\\y.txt and \\\\server\\share\\f')).toBe(
      'see <path> and <path> and <path>',
    );
    // URLs are removed whole, query string included, before path rules can split them.
    expect(redact('visit https://a.test/auth?state=x1&client_id=y2 now')).toBe('visit <url> now');
    // Negative control: ordinary words and short ids survive.
    expect(redact('session s-1 failed after 3 tries')).toBe('session s-1 failed after 3 tries');
  });
});

describe('WS-SUP supplier runner: auth fail-fast and circuit breaker (WS-SUP-D11)', () => {
  it('passes the dialect auth-line scanner to the process and maps a stop to auth_required', async () => {
    const { cli, requests } = adapter((r) => {
      expect(r.stopOnStderrLine?.('Authentication required. Please visit the URL to log in:')).toBe(
        true,
      );
      // Negative control: a warning that mentions authentication does not stop the run.
      expect(r.stopOnStderrLine?.('warning: Authentication required for MCP server x')).toBe(false);
      return {
        kind: 'stderr_stop',
        stderr:
          'Authentication required. Please visit the URL to log in:\n  https://a.test/x?state=s',
        stdoutBytes: 0,
      };
    });
    const result = record(await cli.run(req()));
    expect(result).toMatchObject({
      status: 'failed',
      error: 'supplier_auth_required',
      exitCode: null,
    });
    expect(result.diagnostics[0]).toBe('auth_required_fail_fast');
    expect(result.diagnostics.join('\n')).not.toContain('state=');
    expect(requests.filter((r) => !isVersion(r))).toHaveLength(1);
  });

  it('refuses every later run before spawning or hashing until resetAuthState, and readiness says so', async () => {
    let authFails = true;
    const spy = spyFiles();
    const { cli, requests } = adapter(
      (r) => (authFails ? exited(r, [], 1, 'Error: not logged in') : exited(r, [ok('back')])),
      { files: spy.files },
    );
    expect((await cli.run(req())).error).toBe('supplier_auth_required');
    const readiness = await cli.check();
    expect(readiness).toMatchObject({ state: 'auth_required', diagnostics: ['auth_circuit_open'] });
    // The executable itself is still verified and described.
    expect(readiness.identity?.version).toBe('1.4.10');
    expect(readiness.capabilities?.supplierId).toBe('agy');

    const runsBefore = requests.filter((r) => !isVersion(r)).length;
    const hashesBefore = spy.touched.filter((t) => t.op === 'sha256').length;
    for (let i = 0; i < 3; i++) {
      const error = await rejection(cli.run(req()));
      expect(error.code).toBe('supplier_auth_required');
      expect(error.diagnostics).toEqual(['auth_circuit_open']);
    }
    expect(requests.filter((r) => !isVersion(r))).toHaveLength(runsBefore);
    expect(spy.touched.filter((t) => t.op === 'sha256')).toHaveLength(hashesBefore);
    // Invalid requests are still reported as invalid, not hidden behind the circuit.
    expect((await rejection(cli.run(req({ prompt: ' ' })))).code).toBe('supplier_request_invalid');

    authFails = false;
    cli.resetAuthState();
    expect((await cli.check()).state).toBe('ready');
    expect(await cli.run(req())).toMatchObject({ status: 'completed', text: 'back' });
    expect(requests.filter((r) => !isVersion(r))).toHaveLength(runsBefore + 1);
  });

  it('opens the circuit only on auth_required, and per adapter instance', async () => {
    const failing = adapter((r) => exited(r, [], 3, 'boom'));
    expect((await failing.cli.run(req())).error).toBe('supplier_failed');
    expect((await failing.cli.check()).state).toBe('ready');
    expect((await failing.cli.run(req())).error).toBe('supplier_failed');

    const loggedOut = adapter((r) => exited(r, [], 1, 'Error: not logged in'));
    await loggedOut.cli.run(req());
    const other = adapter((r) => exited(r, [ok('fine')]));
    expect((await other.cli.run(req())).status).toBe('completed');
  });
});

it('retains only a filtered, bounded diagnostic preview on supplier failure', async () => {
  const raw =
    'Tiểu Hoa ' +
    'https://example.invalid/private-session user@example.com token=fixture-token ' +
    'ánh chiều '.repeat(300);
  const { cli } = adapter((request) =>
    exited(request, [
      deltaRecord(raw),
      ok(raw, { status: 'ERROR', error: 'schema output failed' }),
    ]),
  );
  const result = record(await cli.run(req()));
  expect(result).toMatchObject({ status: 'failed', error: 'supplier_failed' });
  expect(result).not.toHaveProperty('text');
  expect(result).not.toHaveProperty('json');
  const preview = result.diagnostics.find((line) => line.startsWith('stream:'));
  expect(preview).toContain('Tiểu Hoa');
  expect(preview).not.toContain('https://example.invalid/private-session');
  expect(preview).not.toContain('user@example.com');
  expect(preview).not.toContain('fixture-token');
  expect(preview!.length).toBeLessThanOrEqual(SUPPLIER_CLI_LIMITS.diagnosticCharacters);
  expect(result.diagnostics.join('\n')).toContain('schema output failed');
});

it('returns the final structured JSON while preserving both agy responses verbatim', async () => {
  const text =
    JSON.stringify({ positiveText: 'draft' }) + '\n' + JSON.stringify({ positiveText: 'Tiểu Hoa' });
  const { cli } = adapter((request) => exited(request, [ok(text)]));
  expect(await cli.run(req({ responseFormat: 'json' }))).toMatchObject({
    status: 'completed',
    error: null,
    text,
    json: { positiveText: 'Tiểu Hoa' },
  });
});

it('stages generated facts and records hashes of the exact supplied files even when the original skill changes', async () => {
  const before = '# scene';
  const facts = JSON.stringify({ dialogue: 'Đúng lời thoại. '.repeat(1000) });
  const { cli } = adapter(async (r) => {
    expect(readFileSync(path.join(r.cwd, 'context', 'echoo-shot-facts.json'), 'utf8')).toBe(facts);
    expect(readFileSync(path.join(r.cwd, 'context', 'notes', 'scene.md'), 'utf8')).toBe(before);
    await writeFile(path.join(contextRoot, 'notes', 'scene.md'), 'changed after staging');
    return exited(r, [ok('done')]);
  });
  const result = await cli.run(
    req({
      context: {
        files: ['notes/scene.md'],
        documents: [{ name: 'echoo-shot-facts.json', text: facts }],
      },
    }),
  );
  expect(result.status).toBe('completed');
  expect(result.contextFiles).toEqual([
    {
      file: 'notes/scene.md',
      sha256: createHash('sha256').update(before).digest('hex'),
      bytes: Buffer.byteLength(before),
    },
    {
      file: 'echoo-shot-facts.json',
      sha256: createHash('sha256').update(facts).digest('hex'),
      bytes: Buffer.byteLength(facts),
    },
  ]);
});
