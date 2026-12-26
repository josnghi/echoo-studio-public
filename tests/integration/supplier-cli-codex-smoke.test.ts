import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { describe, expect, it } from 'vitest';
import type {
  SupplierCliEvent,
  SupplierCliResult,
} from '../../packages/contracts/src/supplier-cli';
import { codexDialect } from '../../packages/adapters/src/supplier-cli/codex';
import type { SupplierCliDialect } from '../../packages/adapters/src/supplier-cli/dialect';
import { createSupplierCli } from '../../packages/adapters/src/supplier-cli/runner';
import { describeShape } from '../helpers/supplier-cli';

/**
 * WS-CLI-02 real Codex smoke test, run only by the Product Owner (4 tiny prompts in total):
 *   $env:ECHOO_CODEX_PATH = 'C:\...\codex-win32-x64\vendor\x86_64-pc-windows-msvc\bin\codex.exe'
 *   $env:ECHOO_CODEX_SMOKE = '1'
 *   npx vitest run tests/integration/supplier-cli-codex-smoke.test.ts --disableConsoleIntercept
 * Without `--disableConsoleIntercept` vitest drops the observation logs of passing tests (run 1).
 * It answers C-U1 … C-U6 (`claude/reports/WS_CLI_02.md`). The printed observation holds statuses,
 * event labels, value-free record shapes (key names, value types, enum-like labels), timings and a
 * 40-character answer preview — never the environment, a path, a thread id or credential material.
 */
const executablePath = process.env.ECHOO_CODEX_PATH ?? '';
const enabled = process.env.ECHOO_CODEX_SMOKE === '1' && executablePath !== '';

/** The Codex dialect with a value-free record-shape probe in front of its parser. */
function probed(shapes: Map<string, number>): SupplierCliDialect {
  return {
    ...codexDialect,
    createParser: () => {
      const inner = codexDialect.createParser();
      return {
        line: (line) => {
          let shape: string;
          try {
            shape = describeShape(JSON.parse(line) as unknown);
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

describe.runIf(enabled)('WS-CLI-02 Codex real smoke (PO opt-in)', () => {
  /** One readiness-checked adapter in its own scratch root, cleaned up afterwards. */
  async function withCli(
    title: string,
    body: (cli: ReturnType<typeof createSupplierCli>, labels: string[]) => Promise<void>,
  ): Promise<void> {
    const scratchRoot = await mkdtemp(path.join(os.tmpdir(), 'ws-cli-02-smoke-'));
    const shapes = new Map<string, number>();
    const labels: string[] = [];
    try {
      const cli = createSupplierCli({ dialect: probed(shapes), executablePath, scratchRoot });
      const start = performance.now();
      const readiness = await cli.check();
      console.log(`WS-CLI-02 codex ${title} readiness`, {
        state: readiness.state,
        version: readiness.identity?.version,
        checkMs: Math.round(performance.now() - start),
        diagnostics: readiness.diagnostics,
      });
      expect(readiness.state).toBe('ready');
      await body(cli, labels);
    } finally {
      console.log(
        `WS-CLI-02 codex ${title} notices: ${[...new Set(labels)].slice(0, 24).join(', ')}\n` +
          `WS-CLI-02 codex ${title} stdout shapes (value-free):\n` +
          [...shapes].map(([shape, count]) => `  ${String(count)}× ${shape}`).join('\n'),
      );
      await rm(scratchRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  }
  const onEvent = (labels: string[]) => (event: SupplierCliEvent) => {
    if (event.kind === 'notice') labels.push(event.label);
    if (event.kind === 'text_delta') labels.push('<text_delta>');
  };

  it('prompt 1: answers a trivial text prompt (C-U1, C-U4, C-U5, C-U6)', async () => {
    await withCli('text', async (cli, labels) => {
      const result = await cli.run(
        {
          requestId: 'ws-cli-02-codex-text',
          prompt: 'Reply with exactly the single word OK and nothing else. Do not run any command.',
          context: {},
          responseFormat: 'text',
          timeoutMs: 180_000,
        },
        { onEvent: onEvent(labels) },
      );
      console.log('WS-CLI-02 codex text', summary(result));
      expect(result.status).toBe('completed');
      expect(result.text?.trim().length).toBeGreaterThan(0);
    });
  }, 300_000);

  it('prompt 2: returns --output-schema JSON (C-U2)', async () => {
    await withCli('json', async (cli, labels) => {
      const result = await cli.run(
        {
          requestId: 'ws-cli-02-codex-json',
          prompt: 'Return an object whose "ok" field is true. Do not run any command.',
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
      console.log('WS-CLI-02 codex json', summary(result));
      expect(result.status).toBe('completed');
      expect(result.json).toEqual({ ok: true });
    });
  }, 300_000);

  it('prompts 3 and 4: resumes a thread by id across fresh run workspaces (C-U3)', async () => {
    await withCli('session', async (cli, labels) => {
      const first = await cli.run(
        {
          requestId: 'ws-cli-02-codex-session-1',
          prompt: 'Remember the code word PELICAN. Reply with exactly OK. Do not run any command.',
          context: {},
          responseFormat: 'text',
          timeoutMs: 180_000,
        },
        { onEvent: onEvent(labels) },
      );
      console.log('WS-CLI-02 codex session first', summary(first));
      expect(first.status).toBe('completed');
      expect(first.sessionId).toBeDefined();
      const second = await cli.run(
        {
          requestId: 'ws-cli-02-codex-session-2',
          prompt:
            'What code word did I ask you to remember? Reply with the word only. Do not run any command.',
          context: {},
          responseFormat: 'text',
          timeoutMs: 180_000,
          ...(first.sessionId ? { sessionId: first.sessionId } : {}),
        },
        { onEvent: onEvent(labels) },
      );
      console.log('WS-CLI-02 codex session second', {
        ...summary(second),
        sameThread: second.sessionId === first.sessionId,
      });
      expect(second.status).toBe('completed');
      expect(second.text?.toUpperCase()).toContain('PELICAN');
    });
  }, 400_000);
});

describe.runIf(!enabled)('WS-CLI-02 Codex real smoke (PO opt-in)', () => {
  it('is skipped unless ECHOO_CODEX_PATH and ECHOO_CODEX_SMOKE=1 are set', () => {
    expect(enabled).toBe(false);
  });
});
