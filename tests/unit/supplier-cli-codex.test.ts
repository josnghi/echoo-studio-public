import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SUPPLIER_CLI_LIMITS } from '../../packages/contracts/src/supplier-cli';
import {
  CODEX_COMMON_ARGS,
  CODEX_ENVIRONMENT_KEYS,
  CODEX_STREAM_SCHEMA_STATUS,
  codexDialect,
} from '../../packages/adapters/src/supplier-cli/codex';
import { createSupplierCli } from '../../packages/adapters/src/supplier-cli/runner';
import { exited, scriptedRunner } from '../helpers/supplier-cli';

const feed = (lines: readonly (string | object)[]) => {
  const parser = codexDialect.createParser();
  const events = lines.flatMap((line) =>
    parser.line(typeof line === 'string' ? line : JSON.stringify(line)),
  );
  return { events, outcome: parser.finish() };
};

const THREAD = '0199a213-81c0-7800-8aa1-bbab2a035a53';
const started = { type: 'thread.started', thread_id: THREAD };
const turn = { type: 'turn.started' };
const completed = { type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 1 } };
const message = (text: unknown) => ({
  type: 'item.completed',
  item: { id: 'item_1', type: 'agent_message', text },
});
const reasoning = {
  type: 'item.completed',
  item: { id: 'item_0', type: 'reasoning', text: 'hmm' },
};

/** Flags that skip approvals, bypass the sandbox, widen access or reach the network. */
const FORBIDDEN = [
  '--dangerously-bypass-approvals-and-sandbox',
  '--dangerously-bypass-hook-trust',
  '--approve-for-me',
  '--full-auto',
  '--yolo',
  '-a',
  '--ask-for-approval',
  '--search',
  '--add-dir',
  'workspace-write',
  'danger-full-access',
  '--last',
  '--ephemeral',
];

describe('WS-CLI-02 Codex dialect', () => {
  it('runs `exec` read-only with the prompt on stdin and never skips approvals', () => {
    const args = codexDialect.buildArgs({
      prompt: 'ignored: the prompt goes to stdin',
      responseFormat: 'text',
      jsonSchemaPath: null,
      sessionId: null,
    });
    expect(args).toEqual(['exec', '--sandbox', 'read-only', ...CODEX_COMMON_ARGS, '-']);
    expect(args.join(' ')).not.toContain('ignored');
    for (const flag of FORBIDDEN) expect(args, flag).not.toContain(flag);
    expect(CODEX_COMMON_ARGS).toEqual([
      '--json',
      '--skip-git-repo-check',
      '--ignore-user-config',
      '--ignore-rules',
      '--config',
      'sandbox_mode="read-only"',
      '--config',
      'check_for_update_on_startup=false',
    ]);
    expect(codexDialect.promptTransport).toBe('stdin');
    expect(codexDialect.maxPromptBytes).toBe(SUPPLIER_CLI_LIMITS.maxPromptBytes);
    expect(codexDialect.isAuthRequiredLine).toBeUndefined();
    expect(CODEX_STREAM_SCHEMA_STATUS).toBe('observed');
  });

  it('resumes with `exec resume <id> -`, where --sandbox does not exist, keeping read-only by config', () => {
    const args = codexDialect.buildArgs({
      prompt: 'p',
      responseFormat: 'json',
      jsonSchemaPath: 'C:\\run\\schema.json',
      sessionId: THREAD,
    });
    expect(args).toEqual([
      'exec',
      'resume',
      ...CODEX_COMMON_ARGS,
      '--output-schema',
      'C:\\run\\schema.json',
      THREAD,
      '-',
    ]);
    expect(args).not.toContain('--sandbox');
    expect(args).toContain('sandbox_mode="read-only"');
    for (const flag of FORBIDDEN) expect(args, flag).not.toContain(flag);
  });

  it('passes no PATH, proxy or API-key variable to the child', () => {
    for (const key of ['PATH', 'Path', 'OPENAI_API_KEY', 'CODEX_API_KEY', 'HTTPS_PROXY'])
      expect(CODEX_ENVIRONMENT_KEYS as readonly string[], key).not.toContain(key);
    expect(CODEX_ENVIRONMENT_KEYS).toContain('USERPROFILE');
    expect(CODEX_ENVIRONMENT_KEYS).toContain('CODEX_HOME');
  });

  it('parses only the `codex-cli <version>` line', () => {
    expect(codexDialect.parseVersion('codex-cli 0.149.1\n')).toBe('0.149.1');
    expect(codexDialect.parseVersion('codex-cli 0.150.0-alpha.2')).toBe('0.150.0-alpha.2');
    expect(codexDialect.parseVersion('codex 1.0.0')).toBe('1.0.0');
    expect(codexDialect.parseVersion('0.149.1')).toBeNull();
    expect(codexDialect.parseVersion('Codex CLI\n\nUsage: codex [OPTIONS]')).toBeNull();
    expect(codexDialect.parseVersion('')).toBeNull();
  });

  it('reports what the 0.149.1 smoke run verified, and file context as documented only', () => {
    expect(codexDialect.capabilities('0.149.1')).toEqual({
      supplierId: 'codex',
      version: '0.149.1',
      streaming: 'verified',
      json: 'verified',
      sessions: 'verified',
      fileContext: 'documented',
      maxPromptBytes: SUPPLIER_CLI_LIMITS.maxPromptBytes,
    });
  });

  it('returns the last agent message with the thread id and labels everything else', () => {
    const { events, outcome } = feed([
      started,
      turn,
      { type: 'item.started', item: { id: 'item_0', type: 'command_execution', command: 'C:\\x' } },
      reasoning,
      message('First'),
      '',
      message('Final'),
      completed,
    ]);
    expect(events).toEqual([
      { kind: 'notice', label: 'thread.started' },
      { kind: 'notice', label: 'turn.started' },
      // The command line never reaches an event; only the item type does.
      { kind: 'notice', label: 'item.started:command_execution' },
      { kind: 'notice', label: 'item.completed:reasoning' },
      { kind: 'text_delta', text: 'First', truncated: false },
      { kind: 'text_delta', text: 'Final', truncated: false },
      { kind: 'notice', label: 'turn.completed' },
    ]);
    expect(outcome).toEqual({
      kind: 'result',
      isError: false,
      text: 'Final',
      structured: undefined,
      sessionId: THREAD,
      errorMessage: null,
    });
  });

  it('maps turn.failed, or an error without a completed turn, to an error result', () => {
    expect(
      feed([started, turn, { type: 'turn.failed', error: { message: 'quota exceeded' } }]).outcome,
    ).toEqual({
      kind: 'result',
      isError: true,
      text: null,
      structured: undefined,
      sessionId: THREAD,
      errorMessage: 'quota exceeded',
    });
    expect(
      feed([started, { type: 'error', message: 'stream disconnected' }]).outcome,
    ).toMatchObject({ isError: true, errorMessage: 'stream disconnected' });
    expect(feed([started, { type: 'turn.failed' }]).outcome).toMatchObject({
      isError: true,
      errorMessage: 'turn.failed',
    });
    // A retried stream error inside a completed turn does not fail the run.
    expect(
      feed([started, { type: 'error', message: 'retrying' }, message('ok'), completed]).outcome,
    ).toMatchObject({ isError: false, text: 'ok' });
  });

  it('fails closed on anything it does not recognize, reporting key names only', () => {
    expect(feed(['Hello there, plain text']).outcome).toEqual({
      kind: 'invalid',
      reason: 'non_json_line',
      shape: [],
    });
    // agy's envelope is not Codex's.
    expect(feed([{ event: 'result', result: { response: 'secret value' } }]).outcome).toEqual({
      kind: 'invalid',
      reason: 'untyped_record',
      shape: ['type=? keys=[event,result]'],
    });
    expect(feed([started, { type: 'item.completed', text: 'secret' }]).outcome).toMatchObject({
      reason: 'item_missing',
    });
    expect(feed([started, message(42), completed]).outcome).toMatchObject({
      reason: 'agent_message_without_text',
      shape: [
        `type=thread.started keys=[thread_id,type]`,
        'type=item.completed keys=[item,type] item=agent_message:[id,text,type]',
        'type=turn.completed keys=[type,usage]',
      ],
    });
    expect(feed([started, turn, message('ok')]).outcome).toMatchObject({
      reason: 'no_turn_completed',
    });
    expect(feed([started, turn, reasoning, completed]).outcome).toMatchObject({
      reason: 'result_without_output',
    });
    expect(feed(['[1,2]']).outcome).toMatchObject({ reason: 'untyped_record', shape: ['array'] });
    // A later valid record never repairs an earlier invalid line.
    expect(feed(['oops', started, message('ok'), completed]).outcome).toMatchObject({
      kind: 'invalid',
    });
  });

  it('ignores thread ids that could be read as flags or paths', () => {
    for (const thread_id of ['--last', '..\\..\\x', 'a b', 42])
      expect(
        feed([{ type: 'thread.started', thread_id }, message('x'), completed]).outcome,
      ).toMatchObject({ sessionId: null });
  });

  it('recognizes clear login failures only', () => {
    for (const text of [
      'Error: Not logged in. Run `codex login` to sign in.',
      'unexpected status 401 Unauthorized: token could not be validated',
      'Your access token could not be refreshed. Please log in again.',
      'refresh token was revoked',
      'Authentication required',
    ])
      expect(codexDialect.isAuthFailure(text), text).toBe(true);
    for (const text of [
      'stream error: model overloaded',
      'the author signed the login form',
      'rate limited: 429 Too Many Requests',
      'codex login status',
      '',
    ])
      expect(codexDialect.isAuthFailure(text), text).toBe(false);
  });
});

describe('WS-CLI-02 Codex dialect through the runner (scripted process)', () => {
  let scratchRoot: string;
  beforeEach(async () => {
    scratchRoot = await mkdtemp(path.join(os.tmpdir(), 'ws-cli-02-unit-'));
  });
  afterEach(async () => {
    await rm(scratchRoot, { recursive: true, force: true });
  });

  const cliWith = (script: Parameters<typeof scriptedRunner>[0]) => {
    const scripted = scriptedRunner((request) =>
      request.args.includes('--version') ? exited(request, ['codex-cli 0.149.1']) : script(request),
    );
    const cli = createSupplierCli({
      dialect: codexDialect,
      executablePath: process.execPath,
      scratchRoot,
      processRunner: scripted.runner,
    });
    return { cli, requests: scripted.requests };
  };

  it('sends the composed prompt on stdin and returns parsed JSON with the thread id', async () => {
    const { cli, requests } = cliWith((request) =>
      exited(request, [started, turn, message('{"ok":true}'), completed]),
    );
    const result = await cli.run({
      requestId: 'r1',
      prompt: 'Return {"ok":true}',
      context: { text: 'inline' },
      responseFormat: 'json',
      jsonSchema: { type: 'object' },
      timeoutMs: 60_000,
    });
    expect(result).toMatchObject({
      status: 'completed',
      error: null,
      json: { ok: true },
      text: '{"ok":true}',
      sessionId: THREAD,
    });
    const run = requests.find((r) => !r.args.includes('--version'));
    expect(run?.stdin).toBe('Return {"ok":true}\n\n--- Context ---\ninline\n');
    expect(run?.args.at(-1)).toBe('-');
    expect(run?.args).toContain('--output-schema');
    expect(run?.environmentKeys).toBe(CODEX_ENVIRONMENT_KEYS);
  });

  it('maps a failed turn to supplier_failed and a login failure to supplier_auth_required', async () => {
    const failing = cliWith((request) =>
      exited(request, [started, { type: 'turn.failed', error: { message: 'overloaded' } }], 1),
    );
    const request = {
      requestId: 'r2',
      prompt: 'hi',
      context: {},
      responseFormat: 'text' as const,
      timeoutMs: 60_000,
    };
    expect(await failing.cli.run(request)).toMatchObject({
      status: 'failed',
      error: 'supplier_failed',
      exitCode: 1,
    });

    const loggedOut = cliWith((request) =>
      exited(request, [], 1, 'Error: Not logged in. Run `codex login` to sign in.\n'),
    );
    expect(await loggedOut.cli.run(request)).toMatchObject({
      status: 'failed',
      error: 'supplier_auth_required',
    });
    // WS-SUP-D11's circuit applies to every dialect: no further spawn until reset.
    await expect(loggedOut.cli.run(request)).rejects.toMatchObject({
      code: 'supplier_auth_required',
    });
  });
});
