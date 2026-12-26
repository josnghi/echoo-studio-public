/**
 * WS-CLI-02 mock Claude Code CLI. Spawned by the real process runner as
 * `node --import tsx mock-claude-cli.ts [--pid-file <path>] -- <dialect args>`.
 * It models what `claude --help` of 2.1.314 states, commander-style: only the listed options
 * (unknown ones exit 1), variadic `--tools`, `--resume [value]` with an optional value, and the
 * print-mode stream-json records. Modelled, not observed: stream-json in print mode needs
 * `--verbose`, and with no prompt argument the prompt is read from stdin. The mode is the first
 * stdin line, `mock:<mode>`. It never reads anything outside its own working directory.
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

const SESSION = '5f0c1d2e-3b4a-4c5d-8e9f-0a1b2c3d4e5f';
const out = (record: unknown) => process.stdout.write(`${JSON.stringify(record)}\n`);

/** Options from `claude --help` 2.1.314: value-taking, variadic and switches (subset in use). */
const VALUE = new Set([
  '--input-format',
  '--output-format',
  '--permission-prompts',
  '--permission-mode',
  '--settings',
  '--json-schema',
  '--session-id',
  '--model',
  '--setting-sources',
  '--effort',
  '--system-prompt',
  '--append-system-prompt',
  '--agent',
]);
const VARIADIC = new Set([
  '--tools',
  '--allowedTools',
  '--allowed-tools',
  '--disallowedTools',
  '--disallowed-tools',
  '--add-dir',
  '--mcp-config',
]);
const OPTIONAL_VALUE = new Set(['-r', '--resume', '-d', '--debug']);
const SWITCH = new Set([
  '-p',
  '--print',
  '--verbose',
  '--include-partial-messages',
  '--restricted',
  '--safe-mode',
  '--strict-mcp-config',
  '--disable-slash-commands',
  '--no-chrome',
  '--chrome',
  '--bare',
  '--no-session-persistence',
  '--fork-session',
  '--dangerously-skip-permissions',
  '--allow-dangerously-skip-permissions',
  '-c',
  '--continue',
]);
const CHOICES: Record<string, readonly string[]> = {
  '--input-format': ['text', 'stream-json'],
  '--output-format': ['text', 'json', 'stream-json'],
  '--permission-prompts': ['host', 'none'],
  '--permission-mode': ['acceptEdits', 'auto', 'bypassPermissions', 'manual', 'dontAsk', 'plan'],
};

function commanderError(message: string): never {
  process.stderr.write(`error: ${message}\n`);
  process.exit(1);
}

type Parsed = { options: Map<string, string[]>; positionals: string[] };

function parse(args: readonly string[]): Parsed {
  const options = new Map<string, string[]>();
  const positionals: string[] = [];
  for (let index = 0; index < args.length; index++) {
    const arg = args[index] ?? '';
    if (!arg.startsWith('-') || arg === '-') {
      positionals.push(arg);
      continue;
    }
    if (SWITCH.has(arg)) options.set(arg, []);
    else if (VALUE.has(arg)) {
      const value = args[++index];
      if (value === undefined) commanderError(`option '${arg} <value>' argument missing`);
      const choices = CHOICES[arg];
      if (choices && !choices.includes(value))
        commanderError(`option '${arg}' argument '${value}' is invalid.`);
      options.set(arg, [value]);
    } else if (VARIADIC.has(arg)) {
      const values: string[] = [];
      while (index + 1 < args.length && !(args[index + 1] ?? '').startsWith('-'))
        values.push(args[++index] ?? '');
      if (!values.length) commanderError(`option '${arg} <values...>' argument missing`);
      options.set(arg, values);
    } else if (OPTIONAL_VALUE.has(arg)) {
      const next = args[index + 1];
      options.set(arg, next !== undefined && !next.startsWith('-') ? [args[++index] ?? ''] : []);
    } else commanderError(`unknown option '${arg}'`);
  }
  return { options, positionals };
}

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

const hang = () => setInterval(() => undefined, 60_000);

function run(parsed: Parsed, stdin: string): void {
  const mode = /^mock:([a-z-]+)/u.exec(stdin)?.[1] ?? 'stream';
  const resumed = parsed.options.get('--resume')?.[0];
  const session = resumed ?? SESSION;
  const init = () =>
    out({
      type: 'system',
      subtype: 'init',
      cwd: process.cwd(),
      session_id: session,
      tools: (parsed.options.get('--tools')?.[0] ?? '').split(',').filter(Boolean),
      mcp_servers: [],
      model: 'claude-mock',
      permissionMode: 'default',
      slash_commands: [],
    });
  const delta = (text: string, parent: string | null = null) =>
    out({
      type: 'stream_event',
      event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
      session_id: session,
      parent_tool_use_id: parent,
    });
  const assistant = (content: unknown[]) =>
    out({
      type: 'assistant',
      message: { role: 'assistant', content },
      session_id: session,
      parent_tool_use_id: null,
    });
  const result = (fields: Record<string, unknown>) =>
    out({
      type: 'result',
      subtype: 'success',
      is_error: false,
      duration_ms: 1500,
      num_turns: 1,
      session_id: session,
      total_cost_usd: 0,
      usage: { input_tokens: 10, output_tokens: 2 },
      ...fields,
    });
  const answer = (parts: readonly string[], extra: Record<string, unknown> = {}) => {
    init();
    out({
      type: 'stream_event',
      event: { type: 'message_start', message: {} },
      session_id: session,
      parent_tool_use_id: null,
    });
    for (const part of parts) delta(part);
    assistant([{ type: 'text', text: parts.join('') }]);
    result({ result: parts.join(''), ...extra });
  };
  switch (mode) {
    case 'stream':
      answer(['Hel', 'lo']);
      return;
    case 'json':
      answer(['{"ok":true,"n":2}'], { structured_output: { ok: true, n: 2 } });
      return;
    case 'json-text':
      answer(['{"ok":true}']);
      return;
    case 'echo': {
      const schema = parsed.options.get('--json-schema')?.[0];
      const settings = parsed.options.get('--settings')?.[0];
      answer([
        JSON.stringify({
          args: dialectArgs,
          positionals: parsed.positionals,
          stdin,
          resume: resumed ?? null,
          schema: schema === undefined ? null : (JSON.parse(schema) as unknown),
          settings: settings === undefined ? null : (JSON.parse(settings) as unknown),
          cwdName: path.basename(process.cwd()),
          envKeys: Object.keys(process.env).sort(),
          context: listContext(path.join(process.cwd(), 'context')),
        }),
      ]);
      return;
    }
    case 'tool':
      init();
      assistant([
        {
          type: 'tool_use',
          id: 'toolu_1',
          name: 'Read',
          input: { file_path: 'C:\\secret\\x.txt' },
        },
      ]);
      out({
        type: 'user',
        message: {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'secret file body' }],
        },
        session_id: session,
        parent_tool_use_id: null,
      });
      delta('subagent text', 'toolu_1');
      delta('Read it');
      result({ result: 'Read it' });
      return;
    case 'plain':
      process.stdout.write('Hello there, this is plain text.\n');
      return;
    case 'no-result':
      init();
      delta('Hel');
      return;
    case 'unknown-shape':
      out({ event: 'result', result: { response: 'Hello' } });
      return;
    case 'error-result':
      init();
      result({
        subtype: 'error_during_execution',
        is_error: true,
        result: undefined,
        errors: ['overloaded'],
      });
      process.exitCode = 1;
      return;
    case 'auth':
      // Modelled, not observed: a logged-out print run ends in an error result naming /login.
      init();
      result({ is_error: true, result: 'Not logged in · Please run /login' });
      process.exitCode = 1;
      return;
    case 'hang': {
      // The grandchild shares stdout, so the run only settles once the whole tree is gone.
      const grandchild = spawn(process.execPath, ['-e', 'setInterval(() => {}, 60000)'], {
        stdio: ['ignore', 'inherit', 'ignore'],
        windowsHide: true,
      });
      if (pidFile) writeFileSync(pidFile, String(grandchild.pid));
      init();
      hang();
      return;
    }
    default:
      process.stderr.write('unknown mock mode\n');
      process.exitCode = 64;
  }
}

if (dialectArgs.includes('--version') || dialectArgs.includes('-v'))
  process.stdout.write('2.1.314 (Claude Code)\n');
else {
  const parsed = parse(dialectArgs);
  if (!parsed.options.has('--print') && !parsed.options.has('-p'))
    commanderError('mock models print mode only; interactive mode needs a terminal');
  if (
    parsed.options.get('--output-format')?.[0] === 'stream-json' &&
    !parsed.options.has('--verbose')
  )
    commanderError('When using --print, --output-format=stream-json requires --verbose');
  if (
    parsed.options.has('--restricted') &&
    parsed.options.get('--permission-mode')?.[0] === 'bypassPermissions'
  )
    commanderError('--restricted refuses bypassPermissions');
  if (parsed.positionals.length) {
    process.stderr.write('mock: the prompt must arrive on stdin\n');
    process.exitCode = 2;
  } else {
    const chunks: Buffer[] = [];
    process.stdin.on('data', (chunk: Buffer) => chunks.push(chunk));
    process.stdin.once('end', () => {
      const stdin = Buffer.concat(chunks).toString('utf8');
      if (!stdin.trim())
        commanderError(
          'Input must be provided either through stdin or as a prompt argument when using --print',
        );
      run(parsed, stdin);
    });
  }
}
