/**
 * WS-SUP — the provider-neutral contract for running an AI command-line tool as a supervised
 * subprocess (`docs/tasks/WS-SUP.md`, "Integration contract"). Adapter-internal until integration
 * is approved: not exported from the contracts or adapters index, not an MCP payload, and used by no
 * app. Nothing here carries a credential; diagnostics and events are bounded and path-redacted.
 */

export const SUPPLIER_CLI_ERROR_CODES = [
  /** No executable path (or a non-absolute one) was configured. */
  'supplier_not_configured',
  /**
   * The executable's SHA-256 changed during a run (its output is not returned), or, in strict mode,
   * differs from the configured digest (WS-SUP-D10).
   */
  'supplier_identity_changed',
  /** The executable is missing, not a file, cannot start, or does not report a version. */
  'supplier_unavailable',
  /**
   * The CLI reported, or began an interactive login because, its own login is missing or expired.
   * Opens the adapter's auth circuit: later runs are refused (`auth_circuit_open`) until
   * `resetAuthState` (WS-SUP-D11).
   */
  'supplier_auth_required',
  /** Output did not match the dialect's machine-readable shape (never scraped as a fallback). */
  'supplier_output_invalid',
  'supplier_timeout',
  'supplier_cancelled',
  /** stdout exceeded the byte cap; the process tree was killed. */
  'supplier_output_limit',
  /** Any other failed run (non-zero exit, error result). */
  'supplier_failed',
  /** WS-SUP-D1: the request itself was rejected before any process started. */
  'supplier_request_invalid',
] as const;
export type SupplierCliErrorCode = (typeof SUPPLIER_CLI_ERROR_CODES)[number];

/**
 * How much is known about a capability: `verified` was observed at runtime, `documented` is stated
 * by the CLI's own help but not yet observed, `unsupported` is absent.
 */
export type SupplierCliSupport = 'verified' | 'documented' | 'unsupported';

export type SupplierCliCapabilities = {
  supplierId: string;
  version: string;
  streaming: SupplierCliSupport;
  json: SupplierCliSupport;
  sessions: SupplierCliSupport;
  /** Files reach the CLI by being staged in its private run workspace. */
  fileContext: SupplierCliSupport;
  /** Prompt plus inline context text, UTF-8 bytes, sent on stdin. */
  maxPromptBytes: number;
};

export type SupplierCliRequest = {
  /** Caller-chosen correlation id, echoed in the result. */
  requestId: string;
  prompt: string;
  context: {
    text?: string;
    /** Relative paths under the adapter's configured context root; staged into the workspace. */
    files?: readonly string[];
    /** Generated shot facts staged with the same context files, avoiding CLI argument limits. */
    documents?: readonly { name: string; text: string }[];
  };
  responseFormat: 'text' | 'json';
  /** Optional JSON envelope supported for successful, verified agy result records. */
  jsonTextMode?: 'fenced' | 'final_line';
  /** Only with `responseFormat: 'json'`. */
  jsonSchema?: Readonly<Record<string, unknown>>;
  /** Resume a session the CLI reported earlier. */
  sessionId?: string;
  timeoutMs: number;
};

export type SupplierCliEvent =
  /** Emitted by the adapter itself as the run advances. */
  | { kind: 'progress'; stage: 'verifying' | 'spawned' | 'exited' }
  | { kind: 'text_delta'; text: string; truncated: boolean }
  /** A tool or status line from the CLI, reduced to its type labels. */
  | { kind: 'notice'; label: string };

export type SupplierCliStatus = 'completed' | 'failed' | 'timeout' | 'cancelled';

export type SupplierCliResult = {
  contextFiles?: readonly { file: string; sha256: string; bytes: number }[];
  requestId: string;
  supplierId: string;
  status: SupplierCliStatus;
  /** Null exactly when `status` is `completed`. */
  error: SupplierCliErrorCode | null;
  /** Output fields are present only for completed requests. */
  text?: string;
  json?: unknown;
  sessionId?: string;
  /** Null when the process was killed or never exited normally. */
  exitCode: number | null;
  startedAt: string;
  durationMs: number;
  /** At most `SUPPLIER_CLI_LIMITS.diagnosticLines` entries, each bounded and path-redacted. */
  diagnostics: readonly string[];
  eventCount: number;
  droppedEvents: number;
};

export type SupplierCliIdentity = { sha256: string; version: string };

export type SupplierCliReadiness = {
  /**
   * `auth_required`: the executable verified, but a previous run found the supplier's own login
   * missing; the auth circuit is open until `resetAuthState` (WS-SUP-D11).
   */
  state: 'not_configured' | 'unavailable' | 'identity_changed' | 'auth_required' | 'ready';
  checkedAt: string;
  identity: SupplierCliIdentity | null;
  capabilities: SupplierCliCapabilities | null;
  diagnostics: readonly string[];
};

export type SupplierCliRunOptions = {
  signal?: AbortSignal;
  onEvent?: (event: SupplierCliEvent) => void;
};

/**
 * The adapter port. `check` records the executable identity; `run` hashes the executable before and
 * after every spawn, re-verifying a binary that changed between runs (strict mode refuses instead).
 * Pre-spawn refusals reject with `SupplierCliError`; every started run resolves a result.
 */
export interface SupplierCliPort {
  readonly supplierId: string;
  check(): Promise<SupplierCliReadiness>;
  /** Closes the auth circuit once the operator has logged the supplier CLI back in. */
  resetAuthState(): void;
  run(request: SupplierCliRequest, options?: SupplierCliRunOptions): Promise<SupplierCliResult>;
}

export const SUPPLIER_CLI_LIMITS = {
  minTimeoutMs: 1_000,
  maxTimeoutMs: 30 * 60_000,
  maxPromptBytes: 1024 * 1024,
  maxContextFiles: 32,
  maxContextFileBytes: 8 * 1024 * 1024,
  maxContextTotalBytes: 32 * 1024 * 1024,
  maxJsonSchemaBytes: 64 * 1024,
  maxStdoutBytes: 16 * 1024 * 1024,
  maxLineBytes: 4 * 1024 * 1024,
  maxEvents: 2_000,
  maxEventCharacters: 2_048,
  stderrBytes: 8 * 1024,
  diagnosticLines: 8,
  diagnosticCharacters: 512,
} as const;

export class SupplierCliError extends Error {
  public constructor(
    public readonly code: SupplierCliErrorCode,
    public readonly diagnostics: readonly string[] = [],
  ) {
    super(code);
    this.name = 'SupplierCliError';
  }
}
