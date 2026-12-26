import { describe, expect, it } from 'vitest';
import {
  AGY_BASE_ARGS,
  AGY_ENVIRONMENT_KEYS,
  AGY_MAX_PROMPT_BYTES,
  AGY_STREAM_SCHEMA_STATUS,
  agyDialect,
} from '../../packages/adapters/src/supplier-cli/agy';
import { describeShape } from '../helpers/supplier-cli';

const feed = (lines: readonly (string | object)[]) => {
  const parser = agyDialect.createParser();
  const events = lines.flatMap((line) =>
    parser.line(typeof line === 'string' ? line : JSON.stringify(line)),
  );
  return { events, outcome: parser.finish() };
};

describe('WS-SUP agy dialect', () => {
  it('attaches the prompt to --print as one argument and never skips permissions', () => {
    expect(
      agyDialect.buildArgs({
        prompt: 'Say "hi"\n--sandbox',
        responseFormat: 'text',
        jsonSchemaPath: null,
        sessionId: null,
      }),
    ).toEqual(['--print=Say "hi"\n--sandbox', ...AGY_BASE_ARGS]);
    expect(
      agyDialect.buildArgs({
        prompt: 'p',
        responseFormat: 'json',
        jsonSchemaPath: 'C:\\run\\schema.json',
        sessionId: 'conv-1',
      }),
    ).toEqual([
      '--print=p',
      ...AGY_BASE_ARGS,
      '--json-schema',
      'C:\\run\\schema.json',
      '--conversation',
      'conv-1',
    ]);
    // WS-SUP-KI2: a bare `--print` takes the next argument as its prompt (agy exit 2).
    expect(AGY_BASE_ARGS).not.toContain('--print');
    expect(AGY_BASE_ARGS).not.toContain('--input-format');
    expect(agyDialect.promptTransport).toBe('argument');
    expect(agyDialect.maxPromptBytes).toBe(AGY_MAX_PROMPT_BYTES);
    expect(agyDialect.capabilities('1.4.10').maxPromptBytes).toBe(AGY_MAX_PROMPT_BYTES);
    expect(AGY_BASE_ARGS).not.toContain('--dangerously-skip-permissions');
    expect(AGY_BASE_ARGS).not.toContain('--continue');
    expect(AGY_ENVIRONMENT_KEYS).not.toContain('PATH');
    expect(AGY_STREAM_SCHEMA_STATUS).toBe('observed');
  });

  it('parses only a bare version token', () => {
    expect(agyDialect.parseVersion('1.4.10\n')).toBe('1.4.10');
    expect(agyDialect.parseVersion('v2.0.0-beta.1')).toBe('2.0.0-beta.1');
    expect(agyDialect.parseVersion('Usage of agy.exe:')).toBeNull();
    expect(agyDialect.parseVersion('')).toBeNull();
  });

  // Record shapes below are agy 1.4.11's, observed in smoke run 3 (WS-SUP-D9).
  const conversation = 'c0ffee-42';
  const init = {
    conversation_id: conversation,
    event: 'init',
    init: { cwd: 'C:\\secret\\run', permission_mode: 'default', tools: ['read_file'] },
  };
  const step = (fields: Record<string, unknown>) => ({
    event: 'step_update',
    step_update: { conversation_id: conversation, ...fields },
  });
  const done = (response: string, fields: Record<string, unknown> = {}) => ({
    event: 'result',
    result: {
      conversation_id: conversation,
      duration_seconds: 2.5,
      num_turns: 1,
      response,
      status: 'SUCCESS',
      usage: { total_tokens: 12 },
      ...fields,
    },
  });

  it('streams agent_response deltas, labels other steps, and returns the result with its conversation', () => {
    const { events, outcome } = feed([
      init,
      step({ state: 'DONE', step_index: 0, step_type: 'user_input' }),
      step({ state: 'ACTIVE', step_index: 1, step_type: 'agent_response', text_delta: 'O' }),
      step({ state: 'DONE', step_index: 1, step_type: 'agent_response', text_delta: 'K' }),
      step({ state: 'ACTIVE', step_index: 2, step_type: 'tool call: C:\\secret' }),
      '',
      done('OK'),
    ]);
    expect(events).toEqual([
      // The init payload (cwd, tools) never reaches an event.
      { kind: 'notice', label: 'init' },
      { kind: 'notice', label: 'step:user_input:DONE' },
      { kind: 'text_delta', text: 'O', truncated: false },
      { kind: 'text_delta', text: 'K', truncated: false },
      // Labels keep only identifier characters: values never leak through a label.
      { kind: 'notice', label: 'step:toolcall:C:secret:ACTIVE' },
      { kind: 'notice', label: 'result:SUCCESS' },
    ]);
    expect(outcome).toEqual({
      kind: 'result',
      isError: false,
      text: 'OK',
      structured: undefined,
      sessionId: conversation,
      errorMessage: null,
    });
  });

  it('takes the conversation id from the envelope or the payload', () => {
    expect(feed([done('x')]).outcome).toMatchObject({ sessionId: conversation });
    expect(
      feed([{ ...init, conversation_id: 'from-init' }, done('x', { conversation_id: undefined })])
        .outcome,
    ).toMatchObject({ sessionId: 'from-init' });
  });

  it('treats any status other than SUCCESS as an error result', () => {
    expect(feed([init, done('', { status: 'ERROR', error: 'quota exceeded' })]).outcome).toEqual({
      kind: 'result',
      isError: true,
      text: '',
      structured: undefined,
      sessionId: conversation,
      errorMessage: 'ERROR\nquota exceeded',
    });
    expect(feed([done('partial', { status: undefined })]).outcome).toMatchObject({
      isError: true,
      errorMessage: 'partial',
    });
  });

  it('fails closed on anything it does not recognize, reporting key names only', () => {
    expect(feed(['Hello there, plain text']).outcome).toEqual({
      kind: 'invalid',
      reason: 'non_json_line',
      shape: [],
    });
    expect(feed(['{"event":"result",']).outcome).toMatchObject({ reason: 'non_json_line' });
    // The provisional type-keyed shape refuted by smoke run 2.
    expect(feed([{ type: 'result', result: 'secret value' }]).outcome).toEqual({
      kind: 'invalid',
      reason: 'untyped_record',
      shape: ['event=? keys=[result,type]'],
    });
    expect(feed([{ event: 'result', response: 'secret value' }]).outcome).toEqual({
      kind: 'invalid',
      reason: 'payload_missing',
      shape: ['event=result keys=[event,response]'],
    });
    expect(feed(['[1,2]']).outcome).toMatchObject({ reason: 'untyped_record', shape: ['array'] });
    expect(feed([init, step({ step_type: 'user_input', state: 'DONE' })]).outcome).toMatchObject({
      reason: 'no_result_record',
      shape: [
        'event=init keys=[conversation_id,event,init] payload=[cwd,permission_mode,tools]',
        'event=step_update keys=[event,step_update] payload=[conversation_id,state,step_type]',
      ],
    });
    expect(feed([done('', { response: undefined })]).outcome).toMatchObject({
      reason: 'result_without_output',
    });
    // A later valid result never repairs an earlier invalid line.
    expect(feed(['oops', done('ok')]).outcome).toMatchObject({ kind: 'invalid' });
  });

  it('ignores conversation ids that could be read as flags or paths', () => {
    expect(
      feed([done('x', { conversation_id: '--dangerously-skip-permissions' })]).outcome,
    ).toMatchObject({ sessionId: null });
    expect(feed([done('x', { conversation_id: '..\\..\\x' })]).outcome).toMatchObject({
      sessionId: null,
    });
  });

  it('recognizes only the line that starts the agy interactive login (fail-fast trigger)', () => {
    const isLine = (line: string) => agyDialect.isAuthRequiredLine?.(line) === true;
    expect(isLine('Authentication required. Please visit the URL to log in:')).toBe(true);
    expect(isLine('  authentication required.')).toBe(true);
    for (const line of [
      'warning: Authentication required for MCP server x',
      'Waiting for authentication (timeout 60s)...',
      'error: authentication failed or timed out',
      '',
    ])
      expect(isLine(line), line).toBe(false);
  });

  it('recognizes clear login failures only', () => {
    for (const text of [
      'Error: not logged in',
      'Please sign in to continue',
      'Authentication required',
      'login expired, run agy to re-authenticate',
      'UNAUTHENTICATED',
    ])
      expect(agyDialect.isAuthFailure(text), text).toBe(true);
    for (const text of [
      'boom: internal failure',
      'the author signed the login form',
      'rate limited',
      '',
    ])
      expect(agyDialect.isAuthFailure(text), text).toBe(false);
  });

  it('describes smoke-test records by key names and types only (value-free probe)', () => {
    const record = {
      event: 'step_update',
      conversation_id: 'c0nv-SECRET-42',
      step_update: {
        type: 'text',
        text: 'OK this answer must not leak',
        status: 'free text with spaces',
        tokens: 17,
        parts: [
          { kind: 'delta', value: 'leak-me' },
          { kind: 'delta', value: 'again' },
        ],
        done: false,
        extra: null,
      },
    };
    const shape = describeShape(record);
    expect(shape).toBe(
      '{conversation_id:string,event="step_update",step_update:{done:boolean,extra:null,parts:[2: {kind="delta",value:string}],status:string,text:string,tokens:number,type="text"}}',
    );
    // Negative control: no free text, id, number or nested value reaches the description.
    for (const leaked of ['SECRET', 'must not leak', 'leak-me', 'again', '17', 'spaces'])
      expect(shape).not.toContain(leaked);
  });
});

it('uses the schema-final value when agy concatenates draft and final JSON', () => {
  const draft = { schemaVersion: 1, positiveText: 'Bản nháp', additionalAvoid: [], rationale: '' };
  const final = { ...draft, positiveText: 'Tiểu Hoa đi dạo' };
  const text = JSON.stringify(draft) + '\n' + JSON.stringify(final) + '\n';
  expect(
    feed([{ event: 'result', result: { status: 'SUCCESS', response: text } }]).outcome,
  ).toMatchObject({ kind: 'result', text, structured: final });
});
it.each(['prose\n{}', '{}\nnot json', '\x60\x60\x60json\n{}\n\x60\x60\x60'])(
  'leaves non-JSON framing unparsed: %s',
  (text) => {
    expect(
      feed([{ event: 'result', result: { status: 'SUCCESS', response: text } }]).outcome,
    ).toMatchObject({ kind: 'result', text, structured: undefined });
  },
);
