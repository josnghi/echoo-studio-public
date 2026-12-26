/**
 * WS-CLI-02 mock Codex CLI. Spawned by the real process runner as
 * `node --import tsx mock-codex-cli.ts [--pid-file <path>] -- <dialect args>`.
 * It models what `codex --help` / `codex exec --help` / `codex exec resume --help` of 0.149.1 state:
 * clap-style parsing where each subcommand accepts only its own flags (`exec resume` has no
 * `--sandbox` or `--cd`; unknown flags exit 2), the prompt `-` read from stdin, and the upstream
 * `codex exec --json` JSONL events. The mode is the first stdin line, `mock:<mode>`, so stdin
 * delivery is under test. It never reads anything outside its own working directory and the schema
 * file it is given.
 */
import { spawn } from 'node:child_process';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const argv = process.argv.slice(2);
const separator = argv.indexOf('--');
const own = separator >= 0 ? argv.slice(0, separator) : [];
const dialectArgs = separator >= 0 ? argv.slice(separator + 1) : argv;
const pidFileIndex = own.indexOf('--pid-file');
const pidFile = pidFileIndex >= 0 ? own[pidFileIndex + 1] : undefined;

const THREAD = '0199a213-81c0-7800-8aa1-bbab2a035a53';
const out = (record: unknown) => process.stdout.write(`${JSON.stringify(record)}\n`);
const usage = { input_tokens: 24, cached_input_tokens: 0, output_tokens: 3 };
let itemIndex = 0;
const item = (type: string, fields: Record<string, unknown>) => {
  const id = `item_${String(itemIndex++)}`;
  out({ type: 'item.started', item: { id, type, ...fields, status: 'in_progress' } });
  out({ type: 'item.completed', item: { id, type, ...fields, status: 'completed' } });
};
const message = (text: string) =>
  out({
    type: 'item.completed',
    item: { id: `item_${String(itemIndex++)}`, type: 'agent_message', text },
  });

/** The upstream record sequence of one answered prompt. */
function answer(thread: string, texts: readonly string[]): void {
  out({ type: 'thread.started', thread_id: thread });
  out({ type: 'turn.started' });
  out({
    type: 'item.completed',
    item: { id: `item_${String(itemIndex++)}`, type: 'reasoning', text: '**Thinking**' },
  });
  for (const text of texts) message(text);
  out({ type: 'turn.completed', usage });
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

type Parsed = {
  resume: string | null;
  prompt: string | null;
  schema: string | null;
  flags: string[];
};

function run(parsed: Parsed, stdin: string): void {
  const prompt = stdin;
  const mode = /^mock:([a-z-]+)/u.exec(prompt)?.[1] ?? 'stream';
  const thread = parsed.resume ?? THREAD;
  switch (mode) {
    case 'stream':
      answer(thread, ['Hello']);
      return;
    case 'two-messages':
      answer(thread, ['First draft', 'Final answer']);
      return;
    case 'json':
      answer(thread, ['{"ok":true,"n":2}']);
      return;
    case 'echo': {
      let schema: unknown = null;
      if (parsed.schema) schema = JSON.parse(readFileSync(parsed.schema, 'utf8')) as unknown;
      answer(thread, [
        JSON.stringify({
          args: dialectArgs,
          resume: parsed.resume,
          stdin,
          schema,
          schemaInRunDirectory: parsed.schema
            ? path.dirname(parsed.schema) === path.dirname(process.cwd())
            : null,
          cwdName: path.basename(process.cwd()),
          envKeys: Object.keys(process.env).sort(),
          context: listContext(path.join(process.cwd(), 'context')),
        }),
      ]);
      return;
    }
    case 'command':
      out({ type: 'thread.started', thread_id: thread });
      out({ type: 'turn.started' });
      item('command_execution', {
        command: 'Get-Content context\\brief.txt',
        aggregated_output: 'brief',
        exit_code: 0,
      });
      message('Read it');
      out({ type: 'turn.completed', usage });
      return;
    case 'plain':
      process.stdout.write('Hello there, this is plain text.\n');
      return;
    case 'no-turn':
      out({ type: 'thread.started', thread_id: thread });
      out({ type: 'turn.started' });
      return;
    case 'unknown-shape':
      out({ event: 'result', result: { response: 'Hello' } });
      return;
    case 'turn-failed':
      out({ type: 'thread.started', thread_id: thread });
      out({ type: 'turn.started' });
      out({ type: 'error', message: 'stream error: model overloaded' });
      out({ type: 'turn.failed', error: { message: 'stream error: model overloaded' } });
      process.exitCode = 1;
      return;
    case 'auth':
      // Modelled, not observed: a logged-out exec reporting on stderr and exiting non-zero.
      process.stderr.write('Error: Not logged in. Run `codex login` to sign in.\n');
      process.exitCode = 1;
      return;
    case 'auth-event':
      // Modelled, not observed: the failure reported as JSONL events.
      out({ type: 'thread.started', thread_id: thread });
      out({ type: 'turn.started' });
      out({
        type: 'turn.failed',
        error: { message: 'unexpected status 401 Unauthorized: token could not be validated' },
      });
      process.exitCode = 1;
      return;
    case 'hang': {
      // The grandchild shares stdout, so the run only settles once the whole tree is gone.
      const grandchild = spawn(process.execPath, ['-e', 'setInterval(() => {}, 60000)'], {
        stdio: ['ignore', 'inherit', 'ignore'],
        windowsHide: true,
      });
      if (pidFile) writeFileSync(pidFile, String(grandchild.pid));
      out({ type: 'thread.started', thread_id: thread });
      hang();
      return;
    }
    default:
      process.stderr.write('unknown mock mode\n');
      process.exitCode = 64;
  }
}

/** Flags each subcommand accepts (from 0.149.1 help), and whether they take a value. */
const COMMON_VALUE = [
  '-c',
  '--config',
  '--enable',
  '--disable',
  '-m',
  '--model',
  '-i',
  '--image',
  '--output-schema',
  '-o',
  '--output-last-message',
  '--thread-source',
  '--local-provider',
];
const COMMON_SWITCH = [
  '--strict-config',
  '--skip-git-repo-check',
  '--ephemeral',
  '--ignore-user-config',
  '--ignore-rules',
  '--json',
  '--oss',
  '--dangerously-bypass-approvals-and-sandbox',
  '--dangerously-bypass-hook-trust',
];
const EXEC_ONLY_VALUE = [
  '-s',
  '--sandbox',
  '-C',
  '--cd',
  '--add-dir',
  '-p',
  '--profile',
  '--color',
];
const EXEC_ONLY_SWITCH = ['--approve-for-me'];
const RESUME_ONLY_SWITCH = ['--last', '--all'];

function clapError(message: string): never {
  process.stderr.write(`error: ${message}\n\nFor more information, try '--help'.\n`);
  process.exit(2);
}

function parse(args: readonly string[]): Parsed {
  if (args[0] !== 'exec') clapError('mock supports only `exec`; interactive mode needs a terminal');
  let rest = args.slice(1);
  const resume = rest[0] === 'resume';
  if (resume) rest = rest.slice(1);
  const valueFlags = resume ? COMMON_VALUE : [...COMMON_VALUE, ...EXEC_ONLY_VALUE];
  const switchFlags = resume
    ? [...COMMON_SWITCH, ...RESUME_ONLY_SWITCH]
    : [...COMMON_SWITCH, ...EXEC_ONLY_SWITCH];
  const positionals: string[] = [];
  const flags: string[] = [];
  let schema: string | null = null;
  for (let index = 0; index < rest.length; index++) {
    const arg = rest[index] ?? '';
    if (arg === '-' || !arg.startsWith('-')) {
      positionals.push(arg);
      continue;
    }
    const name = arg.includes('=') ? arg.slice(0, arg.indexOf('=')) : arg;
    if (switchFlags.includes(name)) {
      flags.push(name);
      continue;
    }
    if (!valueFlags.includes(name)) clapError(`unexpected argument '${name}' found`);
    const value = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : rest[++index];
    if (value === undefined) clapError(`a value is required for '${name}' but none was supplied`);
    if (name === '-s' || name === '--sandbox') {
      if (!['read-only', 'workspace-write', 'danger-full-access'].includes(value))
        clapError(`invalid value '${value}' for '--sandbox <SANDBOX_MODE>'`);
    }
    if (name === '--output-schema') schema = value;
    flags.push(`${name}=${value}`);
  }
  const max = resume ? 2 : 1;
  if (positionals.length > max) clapError(`unexpected argument '${positionals[max] ?? ''}' found`);
  return {
    resume: resume ? (positionals.length === 2 ? (positionals[0] ?? null) : null) : null,
    prompt: positionals.at(-1) ?? null,
    schema,
    flags,
  };
}

if (dialectArgs.includes('--version')) process.stdout.write('codex-cli 0.149.1\n');
else {
  const parsed = parse(dialectArgs);
  if (parsed.prompt !== '-') {
    process.stderr.write('mock: the prompt must arrive on stdin (`-`)\n');
    process.exitCode = 2;
  } else {
    const chunks: Buffer[] = [];
    process.stdin.on('data', (chunk: Buffer) => chunks.push(chunk));
    process.stdin.once('end', () => {
      const stdin = Buffer.concat(chunks).toString('utf8');
      if (!stdin.trim()) {
        process.stderr.write('No prompt provided via stdin.\n');
        process.exitCode = 1;
        return;
      }
      run(parsed, stdin);
    });
  }
}
