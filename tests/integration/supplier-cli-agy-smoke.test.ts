import { readdirSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { describe, expect, it } from 'vitest';
import type { SupplierCliEvent } from '../../packages/contracts/src/supplier-cli';
import { agyDialect } from '../../packages/adapters/src/supplier-cli/agy';
import type { SupplierCliDialect } from '../../packages/adapters/src/supplier-cli/dialect';
import {
  createSupplierCli,
  nodeSupplierCliFiles,
  type SupplierCliFiles,
} from '../../packages/adapters/src/supplier-cli/runner';
import { describeShape } from '../helpers/supplier-cli';

/**
 * WS-SUP real smoke test, run only by the Product Owner:
 *   $env:ECHOO_AGY_PATH = 'C:\...\agy.exe'; $env:ECHOO_AGY_SMOKE = '1'
 *   npx vitest run tests/integration/supplier-cli-agy-smoke.test.ts
 * One trivial prompt through the real agy login. The printed observation contains statuses, event
 * labels, value-free record shapes (key names, value types, enum-like labels), timings and the names
 * of files left in the adapter's own run directory — never the environment, a path outside it,
 * response text beyond a 40-character preview, or credential material.
 */
const executablePath = process.env.ECHOO_AGY_PATH ?? '';
const enabled = process.env.ECHOO_AGY_SMOKE === '1' && executablePath !== '';

/** Names (not contents) up to two levels below a directory the adapter created. */
function leftovers(directory: string): string[] {
  const names: string[] = [];
  const walk = (current: string, prefix: string, depth: number) => {
    let entries;
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch (error) {
      names.push(`${prefix}<unreadable:${(error as NodeJS.ErrnoException).code ?? '?'}>`);
      return;
    }
    for (const entry of entries.slice(0, 20)) {
      names.push(`${prefix}${entry.name}${entry.isDirectory() ? '/' : ''}`);
      if (entry.isDirectory() && depth < 2)
        walk(path.join(current, entry.name), `${prefix}${entry.name}/`, depth + 1);
    }
  };
  walk(directory, '', 0);
  return names.slice(0, 40);
}

describe.runIf(enabled)('WS-SUP agy real smoke (PO opt-in)', () => {
  it('answers one trivial prompt through the real CLI', async () => {
    const scratchRoot = await mkdtemp(path.join(os.tmpdir(), 'ws-sup-smoke-'));
    const timings: { op: string; ms: number; error?: string }[] = [];
    const leftoverNames: string[] = [];
    const timed =
      <A extends unknown[], R>(op: string, fn: (...args: A) => Promise<R>) =>
      async (...args: A): Promise<R> => {
        const start = performance.now();
        try {
          const value = await fn(...args);
          timings.push({ op, ms: Math.round(performance.now() - start) });
          return value;
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code ?? 'error';
          timings.push({ op, ms: Math.round(performance.now() - start), error: code });
          if (op === 'remove' && typeof args[0] === 'string')
            leftoverNames.push(...leftovers(args[0]));
          throw error;
        }
      };
    const files: SupplierCliFiles = {
      ...nodeSupplierCliFiles,
      sha256: timed('sha256', nodeSupplierCliFiles.sha256),
      remove: timed('remove', nodeSupplierCliFiles.remove),
    };
    const shapes = new Map<string, number>();
    let lines = 0;
    const probe: SupplierCliDialect = {
      ...agyDialect,
      createParser: () => {
        const inner = agyDialect.createParser();
        return {
          line: (line) => {
            lines++;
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
    try {
      const cli = createSupplierCli({ dialect: probe, executablePath, scratchRoot, files });
      let start = performance.now();
      const readiness = await cli.check();
      const checkMs = Math.round(performance.now() - start);
      console.log('WS-SUP smoke readiness', {
        state: readiness.state,
        version: readiness.identity?.version,
        checkMs,
        diagnostics: readiness.diagnostics,
      });
      expect(readiness.state).toBe('ready');

      const labels: string[] = [];
      let deltas = 0;
      start = performance.now();
      const result = await cli.run(
        {
          requestId: 'ws-sup-smoke-1',
          prompt: 'Reply with exactly the single word OK and nothing else.',
          context: {},
          responseFormat: 'text',
          timeoutMs: 180_000,
        },
        {
          onEvent: (event: SupplierCliEvent) => {
            if (event.kind === 'notice') labels.push(event.label);
            if (event.kind === 'text_delta') deltas++;
          },
        },
      );
      const runMs = Math.round(performance.now() - start);
      console.log('WS-SUP smoke result', {
        status: result.status,
        error: result.error,
        exitCode: result.exitCode,
        durationMs: result.durationMs,
        runMs,
        textLength: result.text?.length ?? null,
        textPreview: result.text?.slice(0, 40) ?? null,
        sessionIdReported: result.sessionId !== undefined,
        textDeltas: deltas,
        noticeLabels: [...new Set(labels)].slice(0, 20),
        diagnostics: result.diagnostics,
      });
      console.log(
        `WS-SUP smoke stdout shapes (${String(lines)} lines, value-free):\n` +
          [...shapes].map(([shape, count]) => `  ${String(count)}× ${shape}`).join('\n'),
      );
      console.log('WS-SUP smoke timings', { timings, leftoverInRunDirectory: leftoverNames });
      expect(result.status).toBe('completed');
      expect(result.text?.trim().length).toBeGreaterThan(0);
    } finally {
      const start = performance.now();
      try {
        await rm(scratchRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
        console.log('WS-SUP smoke final cleanup', { ms: Math.round(performance.now() - start) });
      } catch (error) {
        console.log('WS-SUP smoke final cleanup failed', {
          code: (error as NodeJS.ErrnoException).code,
          ms: Math.round(performance.now() - start),
          leftover: leftovers(scratchRoot),
        });
      }
    }
  }, 300_000);

  /** One more readiness-checked adapter in its own scratch root, cleaned up afterwards. */
  async function withCli<T>(
    body: (cli: ReturnType<typeof createSupplierCli>) => Promise<T>,
  ): Promise<T> {
    const scratchRoot = await mkdtemp(path.join(os.tmpdir(), 'ws-sup-smoke-'));
    try {
      const cli = createSupplierCli({ dialect: agyDialect, executablePath, scratchRoot });
      expect((await cli.check()).state).toBe('ready');
      return await body(cli);
    } finally {
      await rm(scratchRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  }
  const summary = (result: Awaited<ReturnType<ReturnType<typeof createSupplierCli>['run']>>) => ({
    status: result.status,
    error: result.error,
    exitCode: result.exitCode,
    durationMs: result.durationMs,
    textPreview: result.text?.slice(0, 40) ?? null,
    json: result.json,
    sessionIdReported: result.sessionId !== undefined,
    diagnostics: result.diagnostics,
  });

  it('returns schema-constrained JSON (U2: where agy puts structured output)', async () => {
    await withCli(async (cli) => {
      const result = await cli.run({
        requestId: 'ws-sup-smoke-json',
        prompt: 'Return an object whose "ok" field is true.',
        context: {},
        responseFormat: 'json',
        jsonSchema: {
          type: 'object',
          properties: { ok: { type: 'boolean' } },
          required: ['ok'],
          additionalProperties: false,
        },
        timeoutMs: 180_000,
      });
      console.log('WS-SUP smoke json', summary(result));
      expect(result.status).toBe('completed');
      expect(result.json).toEqual({ ok: true });
    });
  }, 300_000);

  it('resumes a conversation by id across fresh run workspaces (U3, WS-SUP-KI8)', async () => {
    await withCli(async (cli) => {
      const first = await cli.run({
        requestId: 'ws-sup-smoke-session-1',
        prompt: 'Remember the code word PELICAN. Reply with exactly OK.',
        context: {},
        responseFormat: 'text',
        timeoutMs: 180_000,
      });
      console.log('WS-SUP smoke session first', summary(first));
      expect(first.status).toBe('completed');
      expect(first.sessionId).toBeDefined();
      const second = await cli.run({
        requestId: 'ws-sup-smoke-session-2',
        prompt: 'What code word did I ask you to remember? Reply with the word only.',
        context: {},
        responseFormat: 'text',
        timeoutMs: 180_000,
        ...(first.sessionId ? { sessionId: first.sessionId } : {}),
      });
      console.log('WS-SUP smoke session second', {
        ...summary(second),
        sameConversation: second.sessionId === first.sessionId,
      });
      expect(second.status).toBe('completed');
      expect(second.text?.toUpperCase()).toContain('PELICAN');
    });
  }, 300_000);
});

describe.runIf(!enabled)('WS-SUP agy real smoke (PO opt-in)', () => {
  it('is skipped unless ECHOO_AGY_PATH and ECHOO_AGY_SMOKE=1 are set', () => {
    expect(enabled).toBe(false);
  });
});
