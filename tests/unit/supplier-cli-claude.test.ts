import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SUPPLIER_CLI_LIMITS } from '../../packages/contracts/src/supplier-cli';
import {
  CLAUDE_BASE_ARGS,
  CLAUDE_ENVIRONMENT_KEYS,
  CLAUDE_RUN_SETTINGS,
  CLAUDE_STREAM_SCHEMA_STATUS,
  claudeDialect,
} from '../../packages/adapters/src/supplier-cli/claude';
import { createSupplierCli } from '../../packages/adapters/src/supplier-cli/runner';
import { exited, scriptedRunner } from '../helpers/supplier-cli';

const feed = (lines: readonly (string | object)[]) => {
  const parser = claudeDialect.createParser();
  const events = lines.flatMap((line) =>
    parser.line(typeof line === 'string' ? line : JSON.stringify(line)),
  );
  return { events, outcome: parser.finish() };
};

const SESSION = '5f0c1d2e-3b4a-4c5d-8e9f-0a1b2c3d4e5f';
const init = {
  type: 'system',
  subtype: 'init',
  cwd: 'C:\\secret\\run',
  session_id: SESSION,
  tools: ['Read', 'Glob', 'Grep'],
  mcp_servers: [],
  permissionMode: 'default',
};
const delta = (text: string, parent: string | null = null) => ({
  type: 'stream_event',
  event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
  session_id: SESSION,
  parent_tool_use_id: parent,
});
const done = (fields: Record<string, unknown> = {}) => ({
  type: 'result',
  subtype: 'success',
  is_error: false,
  result: 'OK',
  session_id: SESSION,
  ...fields,
});

/** Flags that skip or bypass permissions, widen access, or load user customizations. */
const FORBIDDEN = [
  '--dangerously-skip-permissions',
  '--allow-dangerously-skip-permissions',
  '--permission-mode',
  'bypassPermissions',
  'acceptEdits',
  'auto',
  '--add-dir',
  '--continue',
  '-c',
  '--bare',
  '--chrome',
  '--mcp-config',
  '--plugin-dir',
  '--plugin-url',
  '--setting-sources',
  '--allowedTools',
  'Bash',
  'Edit',
  'Write',
  'WebFetch',
  'default',
];

describe('WS-CLI-02 Claude Code dialect', () => {
  it('runs print mode restricted, in safe mode, with read-only file tools and the prompt on stdin', () => {
    const args = claudeDialect.buildArgs({
      prompt: 'ignored: the prompt goes to stdin',
      responseFormat: 'text',
      jsonSchemaPath: null,
      sessionId: null,
    });
    expect(args).toEqual([...CLAUDE_BASE_ARGS]);
    expect(args).toEqual([
      '--print',
      '--input-format',
      'text',
      '--output-format',
      'stream-json',
      '--verbose',
      '--include-partial-messages',
      '--restricted',
      '--safe-mode',
      '--strict-mcp-config',
      '--tools',
      'Read,Glob,Grep',
      '--permission-prompts',
      'none',
      '--disable-slash-commands',
      '--no-chrome',
      '--settings',
      '{"env":{"DISABLE_AUTOUPDATER":"1"}}',
    ]);
    expect(args.join(' ')).not.toContain('ignored');
    for (const flag of FORBIDDEN) expect(args, flag).not.toContain(flag);
    expect(JSON.parse(CLAUDE_RUN_SETTINGS)).toEqual({ env: { DISABLE_AUTOUPDATER: '1' } });
    expect(claudeDialect.promptTransport).toBe('stdin');
    expect(claudeDialect.maxPromptBytes).toBe(SUPPLIER_CLI_LIMITS.maxPromptBytes);
    expect(claudeDialect.isAuthRequiredLine).toBeUndefined();
    expect(CLAUDE_STREAM_SCHEMA_STATUS).toBe('observed');
  });

  it('passes the schema inline (not the file path) and resumes by id', () => {
    const schema = { type: 'object', properties: { ok: { type: 'boolean' } } };
    const args = claudeDialect.buildArgs({
      prompt: 'p',
      responseFormat: 'json',
      jsonSchemaPath: 'C:\\run\\schema.json',
      jsonSchema: schema,
      sessionId: SESSION,
    });
    expect(args).toEqual([
      ...CLAUDE_BASE_ARGS,
      '--json-schema',
      JSON.stringify(schema),
      '--resume',
      SESSION,
    ]);
    expect(args).not.toContain('C:\\run\\schema.json');
    for (const flag of FORBIDDEN) expect(args, flag).not.toContain(flag);
    // A caller that only has the path (older runner input) gets no schema flag rather than a path.
    expect(
      claudeDialect.buildArgs({
        prompt: 'p',
        responseFormat: 'json',
        jsonSchemaPath: 'C:\\run\\schema.json',
        sessionId: null,
      }),
    ).toEqual([...CLAUDE_BASE_ARGS]);
  });

  it('passes no PATH, ANTHROPIC_* or CLAUDE* variable to the child', () => {
    for (const key of CLAUDE_ENVIRONMENT_KEYS) {
      expect(key).not.toMatch(/^(?:ANTHROPIC|CLAUDE)/iu);
      expect(key.toUpperCase()).not.toBe('PATH');
    }
    expect(CLAUDE_ENVIRONMENT_KEYS).toContain('USERPROFILE');
  });

  it('parses only the `<version> (Claude Code)` line', () => {
    expect(claudeDialect.parseVersion('2.1.314 (Claude Code)\n')).toBe('2.1.314');
    expect(claudeDialect.parseVersion('2.2.0-beta.1 (Claude Code)')).toBe('2.2.0-beta.1');
    expect(claudeDialect.parseVersion('2.1.314')).toBeNull();
    expect(claudeDialect.parseVersion('codex-cli 0.149.1')).toBeNull();
    expect(claudeDialect.parseVersion('Usage: claude [options]')).toBeNull();
    expect(claudeDialect.parseVersion('')).toBeNull();
  });

  it('reports the capabilities smoke runs 2 and 3 verified', () => {
    expect(claudeDialect.capabilities('2.1.314')).toEqual({
      supplierId: 'claude',
      version: '2.1.314',
      streaming: 'verified',
      json: 'verified',
      sessions: 'verified',
      fileContext: 'verified',
      maxPromptBytes: SUPPLIER_CLI_LIMITS.maxPromptBytes,
    });
  });

  it('streams top-level text deltas, labels tool use by name only, and returns the result', () => {
    const { events, outcome } = feed([
      init,
      { type: 'stream_event', event: { type: 'message_start', message: {} }, session_id: SESSION },
      {
        type: 'assistant',
        message: {
          content: [{ type: 'tool_use', name: 'Read', input: { file_path: 'C:\\secret\\x' } }],
        },
        session_id: SESSION,
      },
      {
        type: 'user',
        message: { content: [{ type: 'tool_result', content: 'secret body' }] },
        session_id: SESSION,
      },
      delta('subagent', 'toolu_1'),
      delta('O'),
      '',
      delta('K'),
      { type: 'assistant', message: { content: [{ type: 'text', text: 'OK' }] } },
      done(),
    ]);
    expect(events).toEqual([
      // The init payload (cwd, tools) never reaches an event.
      { kind: 'notice', label: 'system:init' },
      { kind: 'notice', label: 'assistant' },
      { kind: 'notice', label: 'tool_use:Read' },
      { kind: 'notice', label: 'user' },
      { kind: 'text_delta', text: 'O', truncated: false },
      { kind: 'text_delta', text: 'K', truncated: false },
      { kind: 'notice', label: 'assistant' },
      { kind: 'notice', label: 'result:success' },
    ]);
    expect(outcome).toEqual({
      kind: 'result',
      isError: false,
      text: 'OK',
      structured: undefined,
      sessionId: SESSION,
      errorMessage: null,
    });
  });

  it('returns structured_output as the structured value', () => {
    expect(
      feed([init, done({ result: '', structured_output: { ok: true } })]).outcome,
    ).toMatchObject({ isError: false, structured: { ok: true }, text: '' });
    expect(
      feed([init, done({ result: undefined, structured_output: { ok: true } })]).outcome,
    ).toMatchObject({ isError: false, structured: { ok: true }, text: null });
  });

  it('treats is_error or a non-success subtype as an error result', () => {
    expect(
      feed([
        init,
        done({
          subtype: 'error_during_execution',
          is_error: true,
          result: undefined,
          errors: ['overloaded', 7],
        }),
      ]).outcome,
    ).toEqual({
      kind: 'result',
      isError: true,
      text: null,
      structured: undefined,
      sessionId: SESSION,
      errorMessage: 'error_during_execution\noverloaded',
    });
    expect(
      feed([done({ is_error: true, result: 'Not logged in · Please run /login' })]).outcome,
    ).toMatchObject({
      isError: true,
      errorMessage: 'success\nNot logged in · Please run /login',
    });
    expect(feed([done({ subtype: 'error_max_turns', is_error: false })]).outcome).toMatchObject({
      isError: true,
    });
  });

  it('fails closed on anything it does not recognize, reporting key names only', () => {
    expect(feed(['Hello there, plain text']).outcome).toEqual({
      kind: 'invalid',
      reason: 'non_json_line',
      shape: [],
    });
    expect(feed([{ event: 'result', result: { response: 'secret value' } }]).outcome).toEqual({
      kind: 'invalid',
      reason: 'untyped_record',
      shape: ['type=? keys=[event,result]'],
    });
    expect(feed([init, { type: 'stream_event', session_id: SESSION }]).outcome).toMatchObject({
      reason: 'stream_event_missing',
    });
    expect(feed([init, { type: 'assistant', text: 'secret' }]).outcome).toMatchObject({
      reason: 'message_missing',
    });
    expect(feed([init, delta('Hel')]).outcome).toMatchObject({
      reason: 'no_result_record',
      shape: [
        'type=system:init keys=[cwd,mcp_servers,permissionMode,session_id,subtype,tools,type]',
        'type=stream_event keys=[event,parent_tool_use_id,session_id,type] event=content_block_delta',
      ],
    });
    expect(feed([done({ result: undefined })]).outcome).toMatchObject({
      reason: 'result_without_output',
    });
    expect(feed(['oops', init, done()]).outcome).toMatchObject({ kind: 'invalid' });
  });

  it('ignores session ids that could be read as flags or paths', () => {
    for (const session_id of ['--dangerously-skip-permissions', '..\\..\\x', 'a b', 42])
      expect(feed([done({ session_id })]).outcome).toMatchObject({ sessionId: null });
  });

  it('recognizes clear login failures only', () => {
    for (const text of [
      'Not logged in · Please run /login',
      'Invalid API key · Please run /login',
      'OAuth token has expired. Please obtain a new token or refresh your existing token.',
      'API Error: 401 {"type":"error","error":{"type":"authentication_error"}}',
      'Authentication required',
    ])
      expect(claudeDialect.isAuthFailure(text), text).toBe(true);
    for (const text of [
      'error_during_execution\noverloaded',
      'Credit balance is too low',
      'the author signed the login form',
      'rate limited',
      '',
    ])
      expect(claudeDialect.isAuthFailure(text), text).toBe(false);
  });
});

describe('WS-CLI-02 Claude Code dialect through the runner (scripted process)', () => {
  let scratchRoot: string;
  beforeEach(async () => {
    scratchRoot = await mkdtemp(path.join(os.tmpdir(), 'ws-cli-02-unit-'));
  });
  afterEach(async () => {
    await rm(scratchRoot, { recursive: true, force: true });
  });

  const cliWith = (script: Parameters<typeof scriptedRunner>[0]) => {
    const scripted = scriptedRunner((request) =>
      request.args.includes('--version')
        ? exited(request, ['2.1.314 (Claude Code)'])
        : script(request),
    );
    const cli = createSupplierCli({
      dialect: claudeDialect,
      executablePath: process.execPath,
      scratchRoot,
      processRunner: scripted.runner,
    });
    return { cli, requests: scripted.requests };
  };
  const request = {
    requestId: 'r1',
    prompt: 'hi',
    context: {},
    responseFormat: 'text' as const,
    timeoutMs: 60_000,
  };

  it('sends the prompt on stdin, the schema inline, and prefers structured_output', async () => {
    const schema = { type: 'object', properties: { ok: { type: 'boolean' } } };
    const { cli, requests } = cliWith((r) =>
      exited(r, [init, done({ result: 'not json', structured_output: { ok: true } })]),
    );
    const result = await cli.run({
      ...request,
      prompt: 'Return ok',
      context: { text: 'inline' },
      responseFormat: 'json',
      jsonSchema: schema,
    });
    expect(result).toMatchObject({
      status: 'completed',
      json: { ok: true },
      text: 'not json',
      sessionId: SESSION,
    });
    const run = requests.find((r) => !r.args.includes('--version'));
    expect(run?.stdin).toBe('Return ok\n\n--- Context ---\ninline\n');
    expect(run?.args).toEqual([...CLAUDE_BASE_ARGS, '--json-schema', JSON.stringify(schema)]);
    expect(run?.environmentKeys).toBe(CLAUDE_ENVIRONMENT_KEYS);
  });

  it('refuses a schema that would overflow the Windows command line, before spawning', async () => {
    const { cli, requests } = cliWith((r) => exited(r, [init, done()]));
    const huge = { description: '"'.repeat(17_000) };
    await expect(
      cli.run({ ...request, responseFormat: 'json', jsonSchema: huge }),
    ).rejects.toMatchObject({
      code: 'supplier_request_invalid',
      diagnostics: ['command_line_too_long'],
    });
    expect(requests.filter((r) => !r.args.includes('--version'))).toEqual([]);
  });

  it('maps an error result to supplier_failed and a login failure to supplier_auth_required', async () => {
    const failing = cliWith((r) =>
      exited(
        r,
        [init, done({ subtype: 'error_during_execution', is_error: true, result: undefined })],
        1,
      ),
    );
    expect(await failing.cli.run(request)).toMatchObject({
      status: 'failed',
      error: 'supplier_failed',
      exitCode: 1,
    });
    const loggedOut = cliWith((r) =>
      exited(r, [init, done({ is_error: true, result: 'Not logged in · Please run /login' })], 1),
    );
    expect(await loggedOut.cli.run(request)).toMatchObject({
      status: 'failed',
      error: 'supplier_auth_required',
    });
    await expect(loggedOut.cli.run(request)).rejects.toMatchObject({
      code: 'supplier_auth_required',
    });
  });
});
