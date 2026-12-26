import type { SupplierCliEvent } from '../../../contracts/src/supplier-cli';
import {
  SAFE_IDENTIFIER,
  type SupplierCliDialect,
  type SupplierCliParsedOutcome,
  type SupplierCliStreamParser,
} from './dialect';

/**
 * Antigravity CLI (`agy`) dialect. Phase 0 (`claude/reports/WS_SUP_CLI_FOUNDATION.md`) established the
 * flags from help text only; the smoke runs of 2026-10-30 established `--print=<prompt>` (WS-SUP-D8)
 * and the stream-json envelope parsed below (WS-SUP-D9). Anything else fails closed as
 * `supplier_output_invalid` with a key-only shape summary, never by scraping text.
 */
export const AGY_SUPPLIER_ID = 'agy';
/** Observed in the agy 1.4.11 smoke run (WS-SUP-D9); error results are still unobserved. */
export const AGY_STREAM_SCHEMA_STATUS = 'observed' as const;

/**
 * Windows paths agy's own login and configuration are expected to need (Phase 0 U6/U7). PATH,
 * proxy and API-key variables are deliberately absent.
 */
export const AGY_ENVIRONMENT_KEYS = [
  'SystemRoot',
  'windir',
  'SystemDrive',
  'USERPROFILE',
  'HOMEDRIVE',
  'HOMEPATH',
  'APPDATA',
  'LOCALAPPDATA',
] as const;

/**
 * Fixed flags of every agy run, after the prompt. `--dangerously-skip-permissions` is never passed.
 * `--print` is a value flag (smoke test 2026-10-30: a bare `--print` took the next flag as its prompt
 * and exited 2), so the prompt is attached to it as one argument; agy does not read a text prompt
 * from stdin (WS-SUP-KI2, WS-SUP-D8).
 */
export const AGY_BASE_ARGS = [
  '--output-format',
  'stream-json',
  '--disable-slash-commands',
  '--sandbox',
] as const;

/**
 * Composed-prompt cap for `--print=<prompt>` (WS-SUP-D8). CreateProcessW accepts at most 32,767
 * UTF-16 code units of command line. A UTF-8 byte count bounds the UTF-16 length from above, and
 * libuv's quoting at worst doubles an argument (every `"` becomes `\"`) plus two quotes, so 14,000
 * bytes stays under 28,020 units for the prompt argument and leaves over 4,700 for the executable
 * path, the fixed flags, the schema path and a session id. Larger context belongs in context files.
 */
export const AGY_MAX_PROMPT_BYTES = 14_000;

/**
 * The first stderr line of agy 1.4.11's interactive login (smoke run 7): "Authentication required.
 * Please visit the URL to log in:". Anchored at the line start so a warning that merely mentions
 * authentication does not stop a run.
 */
const AUTH_REQUIRED_LINE = /^\s*Authentication required\b/iu;

const AUTH_FAILURE =
  /\b(?:not (?:logged|signed) in|(?:log|sign)[ -]?in (?:is )?required|please (?:log|sign)[ -]?in|unauthenticated|authentication (?:is )?required|authentication failed|login (?:has )?expired|re-?authenticate)\b/iu;

type JsonRecord = Record<string, unknown>;
const isRecord = (value: unknown): value is JsonRecord =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const label = (value: unknown) =>
  typeof value === 'string' ? value.replace(/[^A-Za-z0-9_.:-]/gu, '').slice(0, 64) : '';

/** Live 2026-11-14: schema mode can concatenate a visible draft and the schema-final object
 * in result.response. Accept only a whole NDJSON sequence; prose/fences still remain unparsed.
 * Echoo's caller validates the final value against its own schema and identity rules. */
function finalStructuredResponse(text: string | null): unknown {
  if (text === null) return undefined;
  const lines = text
    .trim()
    .split(/\r?\n/u)
    .filter((line) => line.trim() !== '');
  if (lines.length < 2) return undefined;
  try {
    let final: unknown;
    for (const line of lines) final = JSON.parse(line) as unknown;
    return final;
  } catch {
    return undefined;
  }
}

function sessionOf(...records: unknown[]): string | null {
  for (const record of records) {
    const value = isRecord(record) ? record.conversation_id : undefined;
    if (typeof value === 'string' && SAFE_IDENTIFIER.test(value)) return value;
  }
  return null;
}

/** Key names only: the envelope and, when present, its payload. */
function shapeOf(record: unknown): string {
  if (!isRecord(record)) return Array.isArray(record) ? 'array' : typeof record;
  const keys = (value: JsonRecord) =>
    Object.keys(value).map(label).filter(Boolean).sort().slice(0, 16).join(',');
  const event = label(record.event);
  const payload = event ? record[event] : undefined;
  return `event=${event || '?'} keys=[${keys(record)}]${
    isRecord(payload) ? ` payload=[${keys(payload)}]` : ''
  }`;
}

/**
 * Observed agy 1.4.11 stream-json envelope (smoke run 3, 2026-10-30): one record per line,
 * `{ event, [event]: payload }`, with `conversation_id` on the envelope (`init`) or in the payload.
 * - `init`: { cwd, permission_mode, tools[] }
 * - `step_update`: { conversation_id, step_index, step_type (user_input | agent_response | …),
 *   state (ACTIVE | DONE | …), text_delta?, duration_seconds?, usage? }
 * - `result`: { conversation_id, duration_seconds, num_turns, response, status (SUCCESS | …), usage }
 * Anything else fails closed. Error-result fields beyond `status` have not been observed yet.
 */
class AgyStreamParser implements SupplierCliStreamParser {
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
    if (!isRecord(record) || typeof record.event !== 'string' || !record.event) {
      this.invalid ??= 'untyped_record';
      return [];
    }
    const event = record.event;
    const payload = record[event];
    if (!isRecord(payload)) {
      this.invalid ??= 'payload_missing';
      return [];
    }
    this.sessionId = sessionOf(record, payload) ?? this.sessionId;
    switch (event) {
      case 'init':
        return [{ kind: 'notice', label: 'init' }];
      case 'step_update': {
        const stepType = label(payload.step_type) || '?';
        const state = label(payload.state) || '?';
        if (
          stepType === 'agent_response' &&
          typeof payload.text_delta === 'string' &&
          payload.text_delta
        )
          return [{ kind: 'text_delta', text: payload.text_delta, truncated: false }];
        return [{ kind: 'notice', label: `step:${stepType}:${state}` }];
      }
      case 'result': {
        const status = typeof payload.status === 'string' ? payload.status : '';
        const isError = status !== 'SUCCESS';
        const text = typeof payload.response === 'string' ? payload.response : null;
        const error = typeof payload.error === 'string' ? payload.error : '';
        this.result = {
          kind: 'result',
          isError,
          text,
          structured: finalStructuredResponse(text),
          sessionId: this.sessionId,
          errorMessage: isError
            ? [label(status), error, text ?? ''].filter(Boolean).join('\n')
            : null,
        };
        return [{ kind: 'notice', label: `result:${label(status) || '?'}` }];
      }
      default:
        return [{ kind: 'notice', label: label(event) }];
    }
  }

  public finish(): SupplierCliParsedOutcome {
    const shape = [...this.shapes];
    if (this.invalid) return { kind: 'invalid', reason: this.invalid, shape };
    if (!this.result) return { kind: 'invalid', reason: 'no_result_record', shape };
    if (!this.result.isError && this.result.text === null)
      return { kind: 'invalid', reason: 'result_without_output', shape };
    return { ...this.result, sessionId: this.result.sessionId ?? this.sessionId };
  }
}

export const agyDialect: SupplierCliDialect = {
  supplierId: AGY_SUPPLIER_ID,
  environmentKeys: AGY_ENVIRONMENT_KEYS,
  versionArgs: ['--version'],
  parseVersion: (stdout) => {
    const match = /^\s*v?(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)\s*$/u.exec(stdout);
    return match?.[1] ?? null;
  },
  // Verified against agy 1.4.11 by the PO-authorized smoke run of 2026-10-30 (WS-SUP-D9): streamed
  // deltas, `--json-schema` JSON in `response`, and `--conversation` resume across fresh workspaces.
  // Context files reaching agy through the workspace (Phase 0 U7) has not been exercised yet.
  capabilities: (version) => ({
    supplierId: AGY_SUPPLIER_ID,
    version,
    streaming: 'verified',
    json: 'verified',
    sessions: 'verified',
    fileContext: 'documented',
    maxPromptBytes: AGY_MAX_PROMPT_BYTES,
  }),
  promptTransport: 'argument',
  maxPromptBytes: AGY_MAX_PROMPT_BYTES,
  buildArgs: ({ prompt, jsonSchemaPath, sessionId }) => [
    `--print=${prompt}`,
    ...AGY_BASE_ARGS,
    ...(jsonSchemaPath ? ['--json-schema', jsonSchemaPath] : []),
    ...(sessionId ? ['--conversation', sessionId] : []),
  ],
  createParser: () => new AgyStreamParser(),
  isAuthFailure: (text) => AUTH_FAILURE.test(text),
  isAuthRequiredLine: (line) => AUTH_REQUIRED_LINE.test(line),
};
