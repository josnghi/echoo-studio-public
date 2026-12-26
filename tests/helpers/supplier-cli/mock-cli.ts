/**
 * WS-SUP mock supplier CLI. Spawned by the real process runner as
 * `node --import tsx mock-cli.ts [--pid-file <path>] -- <dialect args>`.
 * It models agy's observed behaviour (smoke runs 2026-10-30): `--print`/`-p`/`--prompt` take a
 * value, a bare flag that would swallow the next flag fails with exit 2, a text prompt on stdin is
 * not read, and output is agy 1.4.11's stream-json envelope `{ event, [event]: payload }`.
 * The mode is the first prompt line, `mock:<mode>`, so argument delivery is under test.
 * It never reads anything outside its own working directory.
 */
import { spawn } from 'node:child_process';
import { readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const argv = process.argv.slice(2);
const separator = argv.indexOf('--');
const own = separator >= 0 ? argv.slice(0, separator) : [];
const dialectArgs = separator >= 0 ? argv.slice(separator + 1) : argv;
const pidFileIndex = own.indexOf('--pid-file');
const pidFile = pidFileIndex >= 0 ? own[pidFileIndex + 1] : undefined;

const CONVERSATION = 'mock-conversation-1';
let lineEnd = '\n';
const out = (record: unknown) => process.stdout.write(`${JSON.stringify(record)}${lineEnd}`);
const usage = {
  cache_read_tokens: 0,
  input_tokens: 10,
  output_tokens: 2,
  thinking_tokens: 0,
  total_tokens: 12,
};
const init = () =>
  out({
    conversation_id: CONVERSATION,
    event: 'init',
    init: { cwd: process.cwd(), permission_mode: 'default', tools: ['read_file', 'list_dir'] },
  });
const step = (fields: Record<string, unknown>) =>
  out({ event: 'step_update', step_update: { conversation_id: CONVERSATION, ...fields } });
const result = (response: string, fields: Record<string, unknown> = {}) =>
  out({
    event: 'result',
    result: {
      conversation_id: CONVERSATION,
      duration_seconds: 1.5,
      num_turns: 1,
      response,
      status: 'SUCCESS',
      usage,
      ...fields,
    },
  });

/** The observed record sequence of one answered prompt. */
function answer(parts: readonly string[]): void {
  init();
  step({ state: 'DONE', step_index: 0, step_type: 'user_input' });
  parts.forEach((text, index) => {
    const last = index === parts.length - 1;
    step({
      state: last ? 'DONE' : 'ACTIVE',
      step_index: 1,
      step_type: 'agent_response',
      text_delta: text,
      ...(last ? { duration_seconds: 1.5, usage } : {}),
    });
  });
  result(parts.join(''));
}

const hang = () => setInterval(() => undefined, 60_000);

function listContext(directory: string, prefix = ''): string[] {
  let entries;
  try {
    entries = readdirSync(directory, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries.flatMap((entry) =>
    entry.isDirectory()
      ? listContext(path.join(directory, entry.name), `${prefix}${entry.name}/`)
      : [`${prefix}${entry.name}`],
  );
}

function writeHuge(remaining: number, line: string): void {
  while (remaining-- > 0) {
    if (!process.stdout.write(line)) {
      process.stdout.once('drain', () => writeHuge(remaining, line));
      return;
    }
  }
}

function run(prompt: string, stdin: string): void {
  const mode = /^mock:([a-z-]+)/u.exec(prompt)?.[1] ?? 'stream';
  switch (mode) {
    case 'version':
      process.stdout.write('1.4.11\n');
      return;
    case 'stream':
      answer(['Hel', 'lo']);
      return;
    case 'crlf':
      lineEnd = '\r\n';
      answer(['Hi']);
      return;
    case 'json':
      answer(['{"ok":true,', '"n":2}']);
      return;
    case 'echo':
      init();
      result(
        JSON.stringify({
          args: dialectArgs,
          prompt,
          stdin,
          cwdName: path.basename(process.cwd()),
          envKeys: Object.keys(process.env).sort(),
          context: listContext(path.join(process.cwd(), 'context')),
        }),
      );
      return;
    case 'plain':
      process.stdout.write('Hello there, this is plain text.\n');
      return;
    case 'invalid-json':
      process.stdout.write('{"event":"result","result":\n');
      return;
    case 'no-result':
      init();
      step({ state: 'DONE', step_index: 0, step_type: 'user_input' });
      return;
    case 'type-keyed':
      // The provisional shape refuted by smoke run 2: must fail closed.
      out({ type: 'result', subtype: 'success', result: 'Hello' });
      return;
    case 'exit':
      process.stderr.write('boom: internal failure\n');
      process.exitCode = 3;
      return;
    case 'auth':
      // Observed logged out (agy 1.4.11, 2026-10-30): a login URL on stderr, a 60 s wait (not
      // modelled), then an ERROR result on stdout and exit 1.
      process.stderr.write(
        'Authentication required. Please visit the URL to log in:\n' +
          '  https://accounts.example.test/o/oauth2/auth?client_id=abc&state=s3cr3t-state&scope=x\n\n' +
          'Waiting for authentication (timeout 60s)...\n' +
          'Or, paste the authorization code here and press Enter:\n' +
          'Error: authentication timed out.\n' +
          'error: authentication failed or timed out\n',
      );
      result('', {
        status: 'ERROR',
        error: 'authentication failed or timed out',
        finished_reason: 'ERROR',
      });
      process.exitCode = 1;
      return;
    case 'auth-wait':
      // agy logged out, before its own 60 s timeout: the login prompt, then an indefinite wait for
      // the browser sign-in. Without fail-fast this only ends at the adapter timeout.
      if (pidFile) writeFileSync(pidFile, String(process.pid));
      process.stderr.write(
        'Authentication required. Please visit the URL to log in:\n' +
          '  https://accounts.example.test/o/oauth2/auth?client_id=abc&state=s3cr3t-state\n\n' +
          'Waiting for authentication (timeout 60s)...\n',
      );
      hang();
      return;
    case 'auth-result':
      // Modelled, not yet observed: an error status with an explanatory field.
      init();
      result('', { status: 'ERROR', error: 'Authentication required' });
      process.exitCode = 1;
      return;
    case 'stderr-paths':
      process.stderr.write(
        `failed reading C:\\Users\\someone\\private\\notes.txt token ${'A'.repeat(48)}\n`,
      );
      process.exitCode = 2;
      return;
    case 'huge':
      writeHuge(
        400,
        `${JSON.stringify({ event: 'noise', noise: { pad: 'x'.repeat(64 * 1024) } })}\n`,
      );
      hang();
      return;
    case 'long-line':
      process.stdout.write('y'.repeat(5 * 1024 * 1024));
      hang();
      return;
    case 'hang': {
      // The grandchild shares stdout, so the run only settles once the whole tree is gone.
      const grandchild = spawn(process.execPath, ['-e', 'setInterval(() => {}, 60000)'], {
        stdio: ['ignore', 'inherit', 'ignore'],
        windowsHide: true,
      });
      if (pidFile) writeFileSync(pidFile, String(grandchild.pid));
      out({ event: 'mock_ready', mock_ready: {} });
      hang();
      return;
    }
    case 'slow':
      hang();
      return;
    default:
      process.stderr.write(`unknown mock mode\n`);
      process.exitCode = 64;
  }
}

const PRINT_FLAGS = ['-p', '--p', '-print', '--print', '-prompt', '--prompt'];

/** Go-style value flag: `--print=<v>`, or `--print <v>` where <v> is the next argument. */
function promptArgument(args: readonly string[]): { prompt: string } | { error: string } | null {
  for (const [index, arg] of args.entries()) {
    const eq = arg.indexOf('=');
    if (eq > 0 && PRINT_FLAGS.includes(arg.slice(0, eq))) return { prompt: arg.slice(eq + 1) };
    if (!PRINT_FLAGS.includes(arg)) continue;
    const value = args[index + 1];
    if (value === undefined) return { error: `flag needs an argument: ${arg}` };
    if (value.startsWith('-'))
      return {
        error: `${arg} took "${value}" as its prompt. Attach the prompt to the flag (${arg}='your prompt')`,
      };
    return { prompt: value };
  }
  return null;
}

function fail(message: string, code: number): void {
  process.stderr.write(`Error: ${message}\n`);
  process.exitCode = code;
}

if (dialectArgs.includes('--version')) run('mock:version', '');
else {
  const parsed = promptArgument(dialectArgs);
  if (!parsed) fail('print mode requires --print=<prompt>; interactive mode needs a terminal', 1);
  else if ('error' in parsed) fail(parsed.error, 2);
  else if (!parsed.prompt.trim()) fail('--print requires a non-empty prompt', 2);
  else if (parsed.prompt.startsWith('mock:echo')) {
    // Echo reports what arrived on stdin, so it waits for stdin to close; other modes ignore it.
    const chunks: Buffer[] = [];
    process.stdin.on('data', (chunk: Buffer) => chunks.push(chunk));
    process.stdin.once('end', () => run(parsed.prompt, Buffer.concat(chunks).toString('utf8')));
  } else run(parsed.prompt, '');
}
