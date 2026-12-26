import type {
  SupplierCliCapabilities,
  SupplierCliEvent,
} from '../../../contracts/src/supplier-cli';

/**
 * What one supplier CLI contributes to the provider-neutral runner: argument arrays, the environment
 * keys its own login needs, and the parser for its machine-readable output. Adding Codex, Claude or
 * Gemini CLIs means adding a dialect, never changing the runner or the contract.
 */
export type SupplierCliDialect = {
  supplierId: string;
  /** Parent environment keys passed to the child. Nothing else is inherited. */
  environmentKeys: readonly string[];
  versionArgs: readonly string[];
  /** The version token from `versionArgs` output, or null when it is not recognized. */
  parseVersion(stdout: string): string | null;
  capabilities(version: string): SupplierCliCapabilities;
  /**
   * How the composed prompt reaches the CLI. `argument` puts it in one array element (never
   * shell-quoted); stdin is then closed empty.
   */
  promptTransport: 'stdin' | 'argument';
  /** UTF-8 bytes of the composed prompt (prompt + inline context + file list) this CLI accepts. */
  maxPromptBytes: number;
  buildArgs(input: {
    /** The composed prompt; a dialect with `stdin` transport ignores it. */
    prompt: string;
    responseFormat: 'text' | 'json';
    /** Absolute path of the schema file inside the private run directory. */
    jsonSchemaPath: string | null;
    /**
     * WS-CLI-02 (additive): the same schema as a value, for a CLI that takes it inline rather than
     * as a file (Claude Code `--json-schema`). Null or absent when the request has none.
     */
    jsonSchema?: Readonly<Record<string, unknown>> | null;
    sessionId: string | null;
  }): readonly string[];
  createParser(): SupplierCliStreamParser;
  /** Conservative: true only for wording that clearly means the CLI's own login is missing. */
  isAuthFailure(text: string): boolean;
  /**
   * Optional fail-fast (WS-SUP-D11): true for the one stderr line with which the CLI starts an
   * interactive login. The runner then kills the process tree instead of waiting for the CLI.
   */
  isAuthRequiredLine?(line: string): boolean;
};

export type SupplierCliParsedOutcome =
  | {
      kind: 'result';
      isError: boolean;
      text: string | null;
      /** `undefined` when the CLI produced no structured value. */
      structured: unknown;
      sessionId: string | null;
      errorMessage: string | null;
    }
  /** `reason` and `shape` hold labels and key names only, never values. */
  | { kind: 'invalid'; reason: string; shape: readonly string[] };

export interface SupplierCliStreamParser {
  /** Consumes one stdout line and returns the events it produced (unbounded; the runner bounds). */
  line(line: string): readonly SupplierCliEvent[];
  finish(): SupplierCliParsedOutcome;
}

/** Session and request identifiers: never a flag, never a path. */
export const SAFE_IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
