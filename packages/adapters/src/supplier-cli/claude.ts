import { SUPPLIER_CLI_LIMITS, type SupplierCliEvent } from '../../../contracts/src/supplier-cli';
import {
  SAFE_IDENTIFIER,
  type SupplierCliDialect,
  type SupplierCliParsedOutcome,
  type SupplierCliStreamParser,
} from './dialect';

/**
 * Claude Code CLI (`claude -p`) dialect, WS-CLI-02. Phase 1 (`claude/reports/WS_CLI_02.md`, Claude
 * Code 2.1.314) established the flags from help text only; smoke run 2 (2026-10-31) observed the
 * stream-json records parsed below (WS-CLI-02-D13). Anything else fails closed as
 * `supplier_output_invalid` with a key-only shape summary, never by scraping text.
 */
export const CLAUDE_SUPPLIER_ID = 'claude';
/** Observed on 2.1.314 in smoke runs 1 and 2 (WS-CLI-02-D13), error results included. */
export const CLAUDE_STREAM_SCHEMA_STATUS = 'observed' as const;

/**
 * Windows paths Claude Code's own login and configuration are expected to need. Deliberately absent:
 * `ANTHROPIC_API_KEY` and every other `ANTHROPIC_*` variable (a key or base URL would move the run off
 * the operator's subscription login), and every `CLAUDE*` variable — when Echoo itself runs inside
 * Claude Code, the parent carries that session's ids, entrypoint and messaging token, which must not
 * reach the child (WS-CLI-02-D9). PATH is absent too, but libuv copies it in (WS-SUP-KI3).
 */
export const CLAUDE_ENVIRONMENT_KEYS = [
  'SystemRoot',
  'windir',
  'SystemDrive',
  'USERPROFILE',
  'HOMEDRIVE',
  'HOMEPATH',
  'APPDATA',
  'LOCALAPPDATA',
] as const;

/** The only built-in tools an Echoo run has: read-only file tools, confined by `--restricted`. */
export const CLAUDE_TOOLS = 'Read,Glob,Grep';

/**
 * Per-run settings (`--settings` still applies under `--restricted`): no self-update from an Echoo
 * run (CL-U8). WS-SUP-D10 identity hashing remains the guard.
 */
export const CLAUDE_RUN_SETTINGS = '{"env":{"DISABLE_AUTOUPDATER":"1"}}';

/**
 * Flags of every run (WS-CLI-02-D8). Never passed: `--dangerously-skip-permissions`,
 * `--allow-dangerously-skip-permissions`, any `--permission-mode` (in particular
 * `bypassPermissions`, which `--restricted` refuses anyway), `--add-dir`, `--continue`, `--bare`
 * (API-key auth only), `--chrome`, `--mcp-config`, `--plugin-dir`/`--plugin-url`.
 * - `--restricted`: no code-running tools or WebFetch, user/project/local settings ignored (so no
 *   settings hooks or permission rules), file tools confined to the working directory;
 * - `--safe-mode`: no CLAUDE.md, skills, plugins, hooks, MCP servers, custom commands or agents;
 * - `--strict-mcp-config` without `--mcp-config`: no MCP server from any configuration;
 * - `--tools Read,Glob,Grep`: the built-in tool set is exactly the read-only file tools;
 * - `--permission-prompts none`: anything that would prompt is denied, never waited for.
 */
export const CLAUDE_BASE_ARGS = [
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
  CLAUDE_TOOLS,
  '--permission-prompts',
  'none',
  '--disable-slash-commands',
  '--no-chrome',
  '--settings',
  CLAUDE_RUN_SETTINGS,
] as const;

const AUTH_FAILURE =
  /(?:\bnot (?:logged|signed) in\b|\bplease run \/login\b|\binvalid api key\b|\boauth token (?:has )?expired\b|\bauthentication_error\b|\bunauthenticated\b|\bauthentication (?:is )?required\b|\bauthentication failed\b|\bplease (?:log|sign)[ -]?in\b|\bre-?authenticate\b)/iu;

type JsonRecord = Record<string, unknown>;
const isRecord = (value: unknown): value is JsonRecord =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const label = (value: unknown) =>
  typeof value === 'string' ? value.replace(/[^A-Za-z0-9_.:-]/gu, '').slice(0, 64) : '';

/** Key names only: the record, its subtype and, for a stream event, the inner event type. */
function shapeOf(record: unknown): string {
  if (!isRecord(record)) return Array.isArray(record) ? 'array' : typeof record;
  const keys = (value: JsonRecord) =>
    Object.keys(value).map(label).filter(Boolean).sort().slice(0, 16).join(',');
  const inner = isRecord(record.event) ? ` event=${label(record.event.type) || '?'}` : '';
  return `type=${label(record.type) || '?'}${
    typeof record.subtype === 'string' ? `:${label(record.subtype)}` : ''
  } keys=[${keys(record)}]${inner}`;
}

/**
 * Published `claude -p --output-format stream-json --verbose` records, one per line, keyed by `type`:
 * - `system` (`subtype: init` carries `session_id`, `tools`, `permissionMode`, `mcp_servers`);
 * - `stream_event` { event } with `--include-partial-messages`: a `content_block_delta` whose
 *   `delta` is `text_delta` is a token delta of the top-level answer (`parent_tool_use_id` empty);
 * - `assistant` / `user` { message: { content[] } }: whole messages and tool results;
 * - `result` { subtype, is_error, result, session_id, structured_output? }: the final record.
 * Tool inputs, tool results and message bodies never reach an event; only type labels and tool names
 * do. Anything without a string `type` fails closed.
 */
class ClaudeStreamParser implements SupplierCliStreamParser {
  private result: Extract<SupplierCliParsedOutcome, { kind: 'result' }> | null = null;
  private sessionId: string | null = null;
  private invalid: string | null = null;
  private readonly shapes = new Set<string>();

  public line(line: string): readonly SupplierCliEvent[] {
    if (!line.trim()) return [];
    let record: unknown;
    try {
      record = JSON.parse(line) as unknown;
    } catch {
      this.invalid ??= 'non_json_line';
      return [];
    }
    if (this.shapes.size < 4) this.shapes.add(shapeOf(record));
    if (!isRecord(record) || typeof record.type !== 'string' || !record.type) {
      this.invalid ??= 'untyped_record';
      return [];
    }
    if (typeof record.session_id === 'string' && SAFE_IDENTIFIER.test(record.session_id))
      this.sessionId = record.session_id;
    const type = record.type;
    switch (type) {
      case 'system':
        return [{ kind: 'notice', label: `system:${label(record.subtype) || '?'}` }];
      case 'stream_event': {
        const event = record.event;
        if (!isRecord(event)) {
          this.invalid ??= 'stream_event_missing';
          return [];
        }
        const delta = event.delta;
        if (
          !record.parent_tool_use_id &&
          event.type === 'content_block_delta' &&
          isRecord(delta) &&
          delta.type === 'text_delta' &&
          typeof delta.text === 'string' &&
          delta.text
        )
          return [{ kind: 'text_delta', text: delta.text, truncated: false }];
        // message_start, content_block_start/stop, other deltas: nothing the caller needs.
        return [];
      }
      case 'assistant':
      case 'user': {
        const message = record.message;
        if (!isRecord(message)) {
          this.invalid ??= 'message_missing';
          return [];
        }
        const tools = Array.isArray(message.content)
          ? message.content
              .filter((part): part is JsonRecord => isRecord(part) && part.type === 'tool_use')
              .map((part) => ({
                kind: 'notice' as const,
                label: `tool_use:${label(part.name) || '?'}`,
              }))
          : [];
        return [{ kind: 'notice', label: type }, ...tools];
      }
      case 'result': {
        const subtype = typeof record.subtype === 'string' ? record.subtype : '';
        const isError = record.is_error === true || subtype !== 'success';
        const text = typeof record.result === 'string' ? record.result : null;
        const errors = Array.isArray(record.errors)
          ? record.errors.filter((e): e is string => typeof e === 'string').slice(0, 4)
          : [];
        this.result = {
          kind: 'result',
          isError,
          text,
          structured: 'structured_output' in record ? record.structured_output : undefined,
          sessionId: this.sessionId,
          errorMessage: isError
            ? [label(subtype), text ?? '', ...errors].filter(Boolean).join('\n')
            : null,
        };
        return [{ kind: 'notice', label: `result:${label(subtype) || '?'}` }];
      }
      default:
        return [{ kind: 'notice', label: label(type) }];
    }
  }

  public finish(): SupplierCliParsedOutcome {
    const shape = [...this.shapes];
    if (this.invalid) return { kind: 'invalid', reason: this.invalid, shape };
    if (!this.result) return { kind: 'invalid', reason: 'no_result_record', shape };
    if (!this.result.isError && this.result.text === null && this.result.structured === undefined)
      return { kind: 'invalid', reason: 'result_without_output', shape };
    return { ...this.result, sessionId: this.result.sessionId ?? this.sessionId };
  }
}

export const claudeDialect: SupplierCliDialect = {
  supplierId: CLAUDE_SUPPLIER_ID,
  environmentKeys: CLAUDE_ENVIRONMENT_KEYS,
  versionArgs: ['--version'],
  parseVersion: (stdout) => {
    const match = /^\s*v?(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)\s+\(Claude Code\)\s*$/u.exec(
      stdout,
    );
    return match?.[1] ?? null;
  },
  // Verified against 2.1.314 by smoke runs 2 and 3 (WS-CLI-02-D13): streamed token deltas,
  // `--json-schema` output, `--resume` across fresh workspaces, and a staged context file read while
  // a file outside the workspace was refused. File context needs a long-form `scratchRoot`
  // (WS-CLI-02-KI19).
  capabilities: (version) => ({
    supplierId: CLAUDE_SUPPLIER_ID,
    version,
    streaming: 'verified',
    json: 'verified',
    sessions: 'verified',
    fileContext: 'verified',
    maxPromptBytes: SUPPLIER_CLI_LIMITS.maxPromptBytes,
  }),
  promptTransport: 'stdin',
  // On stdin, so no command-line bound applies; the contract's own cap is the limit.
  maxPromptBytes: SUPPLIER_CLI_LIMITS.maxPromptBytes,
  // `--json-schema` takes the schema inline (help example), so it rides on the command line; the
  // runner refuses a schema whose worst-case quoting would overflow it (`command_line_too_long`).
  buildArgs: ({ jsonSchema, sessionId }) => [
    ...CLAUDE_BASE_ARGS,
    ...(jsonSchema ? ['--json-schema', JSON.stringify(jsonSchema)] : []),
    ...(sessionId ? ['--resume', sessionId] : []),
  ],
  createParser: () => new ClaudeStreamParser(),
  isAuthFailure: (text) => AUTH_FAILURE.test(text),
};
