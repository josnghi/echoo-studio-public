import { SUPPLIER_CLI_LIMITS, type SupplierCliEvent } from '../../../contracts/src/supplier-cli';
import {
  SAFE_IDENTIFIER,
  type SupplierCliDialect,
  type SupplierCliParsedOutcome,
  type SupplierCliStreamParser,
} from './dialect';

/**
 * Codex CLI (`codex exec`) dialect, WS-CLI-02. Phase 1 (`claude/reports/WS_CLI_02.md`, Codex CLI
 * 0.149.1) established the flags from help text only. The JSONL event set parsed below is the
 * upstream `codex exec --json` one; the PO-authorized smoke run of 2026-10-30 parsed text, schema
 * JSON and a resumed thread with it (WS-CLI-02-D7). Anything else fails closed as
 * `supplier_output_invalid` with a key-only shape summary, never by scraping text.
 */
export const CODEX_SUPPLIER_ID = 'codex';
/**
 * Parsed successfully in the 0.149.1 smoke run (WS-CLI-02-D7); error events are still unobserved
 * and value-free record shapes were not captured.
 */
export const CODEX_STREAM_SCHEMA_STATUS = 'observed' as const;

/**
 * Windows paths Codex's own login and configuration are expected to need. `CODEX_HOME` is passed
 * only when the operator set it (the auth location, per `--ignore-user-config` help). Proxy and
 * API-key variables (`OPENAI_API_KEY`, `CODEX_API_KEY`) are deliberately absent: a key in the
 * environment would move the run off the operator's subscription login. PATH is absent too, but on
 * Windows libuv copies it into the child anyway (WS-SUP-KI3, WS-CLI-02-KI7).
 */
export const CODEX_ENVIRONMENT_KEYS = [
  'SystemRoot',
  'windir',
  'SystemDrive',
  'USERPROFILE',
  'HOMEDRIVE',
  'HOMEPATH',
  'APPDATA',
  'LOCALAPPDATA',
  'CODEX_HOME',
] as const;

/**
 * Flags of every run, new or resumed, before the session id and the stdin marker. `exec` has no
 * approval flag (`-a` is top-level only) and the bypass flags (`--dangerously-bypass-approvals-and-
 * sandbox`, `--dangerously-bypass-hook-trust`, `--approve-for-me`), `--search`, `--add-dir` and
 * `--ephemeral` are never passed (WS-CLI-02-D2).
 * - `--json`: JSONL events on stdout.
 * - `--skip-git-repo-check`: the private run workspace is not a Git repository.
 * - `--ignore-user-config`: no user MCP servers, profiles, hooks or model settings; auth still
 *   comes from `CODEX_HOME`.
 * - `--ignore-rules`: no user or project execpolicy rules that could pre-approve commands.
 * - `sandbox_mode="read-only"`: `exec resume` has no `--sandbox` flag, so the policy is set as a
 *   config override on both forms; `exec` also gets the help-documented `--sandbox read-only`.
 * - `check_for_update_on_startup=false`: no update check from an Echoo run (C-U6).
 */
export const CODEX_COMMON_ARGS = [
  '--json',
  '--skip-git-repo-check',
  '--ignore-user-config',
  '--ignore-rules',
  '--config',
  'sandbox_mode="read-only"',
  '--config',
  'check_for_update_on_startup=false',
] as const;

/** `codex exec` reads the prompt from stdin when the prompt argument is `-`. */
export const CODEX_STDIN_PROMPT = '-';

const AUTH_FAILURE =
  /(?:\bnot (?:logged|signed) in\b|\b(?:log|sign)[ -]?in (?:again|is required|required)\b|\bplease (?:log|sign)[ -]?in\b|\brun `?codex login\b|\bunauthenticated\b|\b401 unauthorized\b|\bauthentication (?:is )?required\b|\bauthentication failed\b|\b(?:access|refresh) token (?:could not be refreshed|has expired|expired|was revoked|is invalid)\b|\bre-?authenticate\b)/iu;

type JsonRecord = Record<string, unknown>;
const isRecord = (value: unknown): value is JsonRecord =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const label = (value: unknown) =>
  typeof value === 'string' ? value.replace(/[^A-Za-z0-9_.:-]/gu, '').slice(0, 64) : '';

/** Key names only: the event and, when present, its item. */
function shapeOf(record: unknown): string {
  if (!isRecord(record)) return Array.isArray(record) ? 'array' : typeof record;
  const keys = (value: JsonRecord) =>
    Object.keys(value).map(label).filter(Boolean).sort().slice(0, 16).join(',');
  const item = record.item;
  return `type=${label(record.type) || '?'} keys=[${keys(record)}]${
    isRecord(item) ? ` item=${label(item.type) || '?'}:[${keys(item)}]` : ''
  }`;
}

const messageOf = (value: unknown): string =>
  typeof value === 'string'
    ? value
    : isRecord(value) && typeof value.message === 'string'
      ? value.message
      : '';

/**
 * Upstream `codex exec --json` events, one per line, keyed by `type`:
 * - `thread.started` { thread_id } — the id `exec resume` takes;
 * - `turn.started`, `turn.completed` { usage }, `turn.failed` { error: { message } };
 * - `item.started` / `item.updated` / `item.completed` { item: { id, type, … } }, where an
 *   `agent_message` item carries the answer in `text` (complete, not as deltas);
 * - `error` { message } — a stream-level error.
 * The answer is the last completed `agent_message`. Anything without a string `type` fails closed.
 */
class CodexStreamParser implements SupplierCliStreamParser {
  private sessionId: string | null = null;
  private lastMessage: string | null = null;
  private turnCompleted = false;
  private turnFailed: string | null = null;
  private readonly errors: string[] = [];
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
    const type = record.type;
    switch (type) {
      case 'thread.started':
        if (typeof record.thread_id === 'string' && SAFE_IDENTIFIER.test(record.thread_id))
          this.sessionId = record.thread_id;
        return [{ kind: 'notice', label: type }];
      case 'turn.completed':
        this.turnCompleted = true;
        return [{ kind: 'notice', label: type }];
      case 'turn.failed':
        this.turnFailed = messageOf(record.error);
        return [{ kind: 'notice', label: type }];
      case 'error':
        if (this.errors.length < 4) this.errors.push(messageOf(record.message ?? record.error));
        return [{ kind: 'notice', label: type }];
      case 'item.started':
      case 'item.updated':
      case 'item.completed': {
        const item = record.item;
        if (!isRecord(item) || typeof item.type !== 'string') {
          this.invalid ??= 'item_missing';
          return [];
        }
        if (type === 'item.completed' && item.type === 'agent_message') {
          if (typeof item.text !== 'string') {
            this.invalid ??= 'agent_message_without_text';
            return [];
          }
          this.lastMessage = item.text;
          return item.text ? [{ kind: 'text_delta', text: item.text, truncated: false }] : [];
        }
        return [{ kind: 'notice', label: `${type}:${label(item.type) || '?'}` }];
      }
      default:
        return [{ kind: 'notice', label: label(type) }];
    }
  }

  public finish(): SupplierCliParsedOutcome {
    const shape = [...this.shapes];
    if (this.invalid) return { kind: 'invalid', reason: this.invalid, shape };
    const failure =
      this.turnFailed !== null || (!this.turnCompleted && this.errors.length > 0)
        ? [this.turnFailed ?? '', ...this.errors].filter(Boolean).join('\n') || 'turn.failed'
        : null;
    if (failure !== null)
      return {
        kind: 'result',
        isError: true,
        text: this.lastMessage,
        structured: undefined,
        sessionId: this.sessionId,
        errorMessage: failure,
      };
    if (!this.turnCompleted) return { kind: 'invalid', reason: 'no_turn_completed', shape };
    if (this.lastMessage === null)
      return { kind: 'invalid', reason: 'result_without_output', shape };
    return {
      kind: 'result',
      isError: false,
      text: this.lastMessage,
      // Codex reports no separate structured value; `--output-schema` JSON is the message text.
      structured: undefined,
      sessionId: this.sessionId,
      errorMessage: null,
    };
  }
}

export const codexDialect: SupplierCliDialect = {
  supplierId: CODEX_SUPPLIER_ID,
  environmentKeys: CODEX_ENVIRONMENT_KEYS,
  versionArgs: ['--version'],
  parseVersion: (stdout) => {
    const match = /^\s*codex(?:-cli)?\s+v?(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)\s*$/u.exec(stdout);
    return match?.[1] ?? null;
  },
  // Verified against 0.149.1 by the PO-authorized smoke run of 2026-10-30 (WS-CLI-02-D7): JSONL
  // events, `--output-schema` JSON in the last message, and `exec resume` across fresh workspaces.
  // Context files reaching Codex through the workspace (C-U7) has not been exercised yet.
  capabilities: (version) => ({
    supplierId: CODEX_SUPPLIER_ID,
    version,
    streaming: 'verified',
    json: 'verified',
    sessions: 'verified',
    fileContext: 'documented',
    maxPromptBytes: SUPPLIER_CLI_LIMITS.maxPromptBytes,
  }),
  promptTransport: 'stdin',
  // On stdin, so no command-line bound applies; the contract's own cap is the limit.
  maxPromptBytes: SUPPLIER_CLI_LIMITS.maxPromptBytes,
  buildArgs: ({ jsonSchemaPath, sessionId }) => [
    'exec',
    ...(sessionId ? ['resume'] : ['--sandbox', 'read-only']),
    ...CODEX_COMMON_ARGS,
    ...(jsonSchemaPath ? ['--output-schema', jsonSchemaPath] : []),
    ...(sessionId ? [sessionId] : []),
    CODEX_STDIN_PROMPT,
  ],
  createParser: () => new CodexStreamParser(),
  isAuthFailure: (text) => AUTH_FAILURE.test(text),
};
