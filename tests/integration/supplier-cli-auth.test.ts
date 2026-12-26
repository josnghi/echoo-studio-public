import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type {
  SupplierCliEvent,
  SupplierCliRequest,
} from '../../packages/contracts/src/supplier-cli';
import { createSupplierProcessRunner } from '../../packages/adapters/src/supplier-cli/process';
import { createSupplierCli } from '../../packages/adapters/src/supplier-cli/runner';
import { mockAgyDialect } from '../helpers/supplier-cli';

/**
 * WS-SUP-D11 against real processes: the mock CLI prints agy's observed login prompt and then waits
 * indefinitely, as agy does while a browser sign-in is pending (smoke run 7, WS-SUP-KI16).
 */
let sandbox: string, scratchRoot: string;
beforeEach(async () => {
  sandbox = await mkdtemp(path.join(os.tmpdir(), 'ws-sup-auth-'));
  scratchRoot = path.join(sandbox, 'scratch');
  await mkdir(scratchRoot);
});
afterEach(async () => {
  await rm(sandbox, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

/** Counts real spawns of the supplier (version checks included) through the production runner. */
function countedCli(pidFile?: string) {
  const inner = createSupplierProcessRunner();
  const spawns: string[] = [];
  const cli = createSupplierCli({
    dialect: mockAgyDialect(pidFile),
    executablePath: process.execPath,
    scratchRoot,
    processRunner: (request) => {
      spawns.push(request.args.includes('--version') ? 'version' : 'run');
      return inner(request);
    },
  });
  return { cli, spawns };
}
const req = (mode: string): SupplierCliRequest => ({
  requestId: `req-${mode}`,
  prompt: `mock:${mode}\nSay hello`,
  context: {},
  // Long enough that only fail-fast can end the waiting mock inside the test timeout.
  timeoutMs: 120_000,
  responseFormat: 'text',
});

describe('WS-SUP auth fail-fast and circuit breaker (mock CLI)', () => {
  it('kills a CLI waiting for a browser login as soon as it prints the prompt', async () => {
    const pidFile = path.join(sandbox, 'mock.pid');
    const { cli } = countedCli(pidFile);
    const events: SupplierCliEvent[] = [];
    const result = await cli.run(req('auth-wait'), { onEvent: (e) => events.push(e) });
    expect(result).toMatchObject({
      status: 'failed',
      error: 'supplier_auth_required',
      exitCode: null,
    });
    expect(result.diagnostics[0]).toBe('auth_required_fail_fast');
    // agy itself would wait 60 s; the adapter's own timeout here is 120 s.
    expect(result.durationMs).toBeLessThan(15_000);
    const text = result.diagnostics.join('\n');
    expect(text).toContain('Authentication required');
    for (const leaked of ['https://', 'state=', 's3cr3t-state']) expect(text).not.toContain(leaked);
    // The killed process is gone, and the run directory was removed.
    expect(() => process.kill(Number(readFileSync(pidFile, 'utf8')), 0)).toThrow();
    expect(await readdir(scratchRoot)).toEqual([]);
    expect(events.at(-1)).toEqual({ kind: 'progress', stage: 'exited' });
  }, 30_000);

  it('spawns nothing while the circuit is open, reports it, and runs again after a reset', async () => {
    const { cli, spawns } = countedCli();
    expect((await cli.run(req('auth-wait'))).error).toBe('supplier_auth_required');
    expect(spawns).toEqual(['version', 'run']);

    for (const mode of ['stream', 'auth-wait', 'stream']) {
      await expect(cli.run(req(mode))).rejects.toMatchObject({
        code: 'supplier_auth_required',
        diagnostics: ['auth_circuit_open'],
      });
    }
    expect(spawns).toEqual(['version', 'run']);
    const readiness = await cli.check();
    expect(readiness).toMatchObject({ state: 'auth_required', diagnostics: ['auth_circuit_open'] });
    // `check` verifies the executable (a version spawn) but never runs a prompt.
    expect(spawns).toEqual(['version', 'run', 'version']);

    cli.resetAuthState();
    expect((await cli.check()).state).toBe('ready');
    expect(await cli.run(req('stream'))).toMatchObject({ status: 'completed', text: 'Hello' });
    expect(spawns.filter((s) => s === 'run')).toHaveLength(2);
  }, 30_000);
});
