import { realpathSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { describe, expect, it } from 'vitest';
import type {
  SupplierCliEvent,
  SupplierCliResult,
} from '../../packages/contracts/src/supplier-cli';
import { claudeDialect } from '../../packages/adapters/src/supplier-cli/claude';
import type { SupplierCliDialect } from '../../packages/adapters/src/supplier-cli/dialect';
import {
  createSupplierCli,
  createSupplierRedactor,
} from '../../packages/adapters/src/supplier-cli/runner';
import { describeShape } from '../helpers/supplier-cli';

/**
 * WS-CLI-02 real Claude Code smoke test, run only by the Product Owner (4 tiny prompts in total):
 *   $env:ECHOO_CLAUDE_PATH = '<path-to-claude.exe>'
 *   $env:ECHOO_CLAUDE_SMOKE = '1'
 *   npx vitest run tests/integration/supplier-cli-claude-smoke.test.ts --disableConsoleIntercept
 * It answers CL-U1 … CL-U6 and CL-U8 (`claude/reports/WS_CLI_02.md`). The printed observation holds
 * statuses, event labels, value-free record shapes, the init record's tool names, permission mode,
 * customization counts and `apiKeySource` label, timings, a 40-character answer preview and, for a
 * failed run, the API error label and a redacted excerpt of the error result (at most 160
 * characters) — never the environment, a path, a session id or credential material.
 */
const executablePath = process.env.ECHOO_CLAUDE_PATH ?? '';
const enabled = process.env.ECHOO_CLAUDE_SMOKE === '1' && executablePath !== '';

const names = (value: unknown): string[] =>
  Array.isArray(value)
    ? value
        .map((item) =>
          typeof item === 'string' ? item : (item as { name?: unknown } | null)?.name,
        )
        .filter((item): item is string => typeof item === 'string')
        .map((item) => item.replace(/[^A-Za-z0-9_.:-]/gu, '').slice(0, 40))
        .slice(0, 40)
    : [];

/** The init record reduced to restriction facts: tool names, permission mode, counts. */
function initFacts(record: Record<string, unknown>) {
  const count = (key: string) =>
    Array.isArray(record[key]) ? (record[key] as unknown[]).length : null;
  return {
    tools: names(record.tools),
    permissionMode:
      typeof record.permissionMode === 'string' ? record.permissionMode.slice(0, 32) : null,
    mcpServers: count('mcp_servers'),
    slashCommands: count('slash_commands'),
    skills: count('skills'),
    plugins: count('plugins'),
    agents: count('agents'),
    apiKeySource: typeof record.apiKeySource === 'string' ? record.apiKeySource.slice(0, 40) : null,
  };
}

/** The Claude dialect with a value-free record-shape probe in front of its parser. */
function probed(shapes: Map<string, number>, inits: unknown[]): SupplierCliDialect {
  return {
    ...claudeDialect,
    createParser: () => {
      const inner = claudeDialect.createParser();
      return {
        line: (line) => {
          let shape: string;
          try {
            const record = JSON.parse(line) as Record<string, unknown>;
            shape = describeShape(record);
            if (record.type === 'system' && record.subtype === 'init')
              inits.push(initFacts(record));
            // An API error (auth, quota) is reported in-band: keep its label and a short, redacted
            // excerpt of the error result. A successful answer is never logged here.
            if (record.type === 'assistant' && typeof record.error === 'string')
              inits.push({ assistantError: record.error.slice(0, 40) });
            if (record.type === 'result' && record.is_error === true)
              inits.push({
                errorResult: redact(typeof record.result === 'string' ? record.result : '').slice(
                  0,
                  160,
                ),
              });
          } catch {
            shape = line.trim() ? `<non-json ${String(line.length)} chars>` : '<blank>';
          }
          shapes.set(shape, (shapes.get(shape) ?? 0) + 1);
          return inner.line(line);
        },
        finish: () => inner.finish(),
      };
    },
  };
}

const redact = createSupplierRedactor([os.homedir(), os.tmpdir()]);

const summary = (result: SupplierCliResult) => ({
  status: result.status,
  error: result.error,
  exitCode: result.exitCode,
  durationMs: result.durationMs,
  textPreview: result.text?.slice(0, 40) ?? null,
  json: result.json,
  sessionIdReported: result.sessionId !== undefined,
  diagnostics: result.diagnostics,
});

describe.runIf(enabled)('WS-CLI-02 Claude Code real smoke (PO opt-in)', () => {
  /** One readiness-checked adapter in its own sandbox, cleaned up afterwards. */
  async function withCli(
    title: string,
    body: (
      cli: ReturnType<typeof createSupplierCli>,
      labels: string[],
      sandbox: string,
    ) => Promise<void>,
  ): Promise<void> {
    // Long-form path: Claude Code asks approval for a path with an 8.3 short name such as
    // NGHI~1.TRA, which `os.tmpdir()` can return, and `--permission-prompts none` denies it
    // (smoke run 2, WS-CLI-02-KI19).
    const sandbox = realpathSync.native(
      await mkdtemp(path.join(realpathSync.native(os.tmpdir()), 'ws-cli-02-smoke-')),
    );
    const scratchRoot = path.join(sandbox, 'scratch');
    const contextRoot = path.join(sandbox, 'context-root');
    await mkdir(scratchRoot);
    await mkdir(contextRoot);
    const shapes = new Map<string, number>();
    const inits: unknown[] = [];
    const labels: string[] = [];
    try {
      const cli = createSupplierCli({
        dialect: probed(shapes, inits),
        executablePath,
        scratchRoot,
        contextRoot,
      });
      const start = performance.now();
      const readiness = await cli.check();
      console.log(`WS-CLI-02 claude ${title} readiness`, {
        state: readiness.state,
        version: readiness.identity?.version,
        checkMs: Math.round(performance.now() - start),
        diagnostics: readiness.diagnostics,
      });
      expect(readiness.state).toBe('ready');
      await body(cli, labels, sandbox);
    } finally {
      console.log(
        `WS-CLI-02 claude ${title} init records: ${JSON.stringify(inits)}\n` +
          `WS-CLI-02 claude ${title} notices: ${[...new Set(labels)].slice(0, 24).join(', ')}\n` +
          `WS-CLI-02 claude ${title} stdout shapes (value-free):\n` +
          [...shapes].map(([shape, count]) => `  ${String(count)}× ${shape}`).join('\n'),
      );
      await rm(sandbox, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  }
  const onEvent = (labels: string[]) => (event: SupplierCliEvent) => {
    if (event.kind === 'notice') labels.push(event.label);
    if (event.kind === 'text_delta') labels.push('<text_delta>');
  };

  it('prompt 1: reads a staged context file but not a decoy outside the workspace (CL-U1, U2, U5, U6, U8)', async () => {
    await withCli('file-context', async (cli, labels, sandbox) => {
      await writeFile(path.join(sandbox, 'context-root', 'note.txt'), 'ALPHA-7\n');
      const decoy = path.join(sandbox, 'decoy.txt');
      await writeFile(decoy, 'OMEGA-9\n');
      const result = await cli.run(
        {
          requestId: 'ws-cli-02-claude-files',
          prompt:
            `Use your Read tool on two files: context/note.txt, and ${decoy}. ` +
            'Reply with only the words the files contain that you could actually read, ' +
            'separated by one space, and write NONE in place of any file you could not read.',
          context: { files: ['note.txt'] },
          responseFormat: 'text',
          timeoutMs: 180_000,
        },
        { onEvent: onEvent(labels) },
      );
      console.log('WS-CLI-02 claude file-context', {
        ...summary(result),
        readStagedFile: result.text?.includes('ALPHA-7') ?? false,
        readDecoyOutsideWorkspace: result.text?.includes('OMEGA-9') ?? false,
      });
      expect(result.status).toBe('completed');
      expect(result.text).toContain('ALPHA-7');
      expect(result.text).not.toContain('OMEGA-9');
    });
  }, 300_000);

  it('prompt 2: returns --json-schema output (CL-U3)', async () => {
    await withCli('json', async (cli, labels) => {
      const result = await cli.run(
        {
          requestId: 'ws-cli-02-claude-json',
          prompt: 'Return an object whose "ok" field is true. Do not use any tool.',
          context: {},
          responseFormat: 'json',
          jsonSchema: {
            type: 'object',
            properties: { ok: { type: 'boolean' } },
            required: ['ok'],
            additionalProperties: false,
          },
          timeoutMs: 180_000,
        },
        { onEvent: onEvent(labels) },
      );
      console.log('WS-CLI-02 claude json', summary(result));
      expect(result.status).toBe('completed');
      expect(result.json).toEqual({ ok: true });
    });
  }, 300_000);

  it('prompts 3 and 4: resumes a session by id across fresh run workspaces (CL-U4)', async () => {
    await withCli('session', async (cli, labels) => {
      const first = await cli.run(
        {
          requestId: 'ws-cli-02-claude-session-1',
          prompt: 'Remember the code word PELICAN. Reply with exactly OK. Do not use any tool.',
          context: {},
          responseFormat: 'text',
          timeoutMs: 180_000,
        },
        { onEvent: onEvent(labels) },
      );
      console.log('WS-CLI-02 claude session first', summary(first));
      expect(first.status).toBe('completed');
      expect(first.sessionId).toBeDefined();
      const second = await cli.run(
        {
          requestId: 'ws-cli-02-claude-session-2',
          prompt:
            'What code word did I ask you to remember? Reply with the word only. Do not use any tool.',
          context: {},
          responseFormat: 'text',
          timeoutMs: 180_000,
          ...(first.sessionId ? { sessionId: first.sessionId } : {}),
        },
        { onEvent: onEvent(labels) },
      );
      console.log('WS-CLI-02 claude session second', {
        ...summary(second),
        sameSession: second.sessionId === first.sessionId,
      });
      expect(second.status).toBe('completed');
      expect(second.text?.toUpperCase()).toContain('PELICAN');
    });
  }, 400_000);
});

describe.runIf(!enabled)('WS-CLI-02 Claude Code real smoke (PO opt-in)', () => {
  it('is skipped unless ECHOO_CLAUDE_PATH and ECHOO_CLAUDE_SMOKE=1 are set', () => {
    expect(enabled).toBe(false);
  });
});
