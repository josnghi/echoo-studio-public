import { createHash } from 'node:crypto';
import { appendFileSync, copyFileSync, readFileSync, renameSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  SupplierCliError,
  type SupplierCliEvent,
  type SupplierCliRequest,
} from '../../packages/contracts/src/supplier-cli';
import { createSupplierCli } from '../../packages/adapters/src/supplier-cli/runner';
import { mockAgyDialect } from '../helpers/supplier-cli';

/**
 * WS-SUP-D10 against real processes: the "supplier binary" is a private copy of node.exe running the
 * mock CLI, so the test can replace it between runs and while a run is in progress, the way agy's
 * self-update did in smoke run 2 (WS-SUP-KI15).
 */
let sandbox: string, scratchRoot: string, executable: string;
beforeEach(async () => {
  sandbox = await mkdtemp(path.join(os.tmpdir(), 'ws-sup-identity-'));
  scratchRoot = path.join(sandbox, 'scratch');
  executable = path.join(sandbox, 'bin', 'agy.exe');
  await mkdir(scratchRoot);
  await mkdir(path.dirname(executable));
  await copyFile(process.execPath, executable);
});
afterEach(async () => {
  await rm(sandbox, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const digest = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');
/** A new build of the same program: appended bytes change the hash, and it still runs. */
const update = (file: string) => appendFileSync(file, Buffer.from(`update ${file.length}\n`));
/**
 * A self-updater's move: rename the running image aside, write the new build in its place. Used
 * between runs too, because Windows can still hold the image of a process that has just exited.
 */
function stageReplacement(file: string): string {
  const next = file + '.next';
  copyFileSync(file, next);
  update(next);
  return next;
}

function replaceWhileRunning(file: string, next = stageReplacement(file)): void {
  renameSync(file, file + '.old');
  renameSync(next, file);
}

async function runWithReplacement(adapter: ReturnType<typeof cli>) {
  const next = stageReplacement(executable);
  let swapped = false;
  let swapError: unknown;
  const result = await adapter.run(req('stream'), {
    onEvent: (event) => {
      if (event.kind !== 'text_delta' || swapped || swapError) return;
      try {
        replaceWhileRunning(executable, next);
        swapped = true;
      } catch (error) {
        swapError = error;
      }
    },
  });
  if (swapError) throw swapError;
  expect(swapped).toBe(true);
  return result;
}

const cli = (expectedSha256?: string) =>
  createSupplierCli({
    dialect: mockAgyDialect(),
    executablePath: executable,
    scratchRoot,
    ...(expectedSha256 ? { expectedSha256 } : {}),
  });
const req = (mode: string): SupplierCliRequest => ({
  requestId: `req-${mode}`,
  prompt: `mock:${mode}\nSay hello`,
  context: {},
  responseFormat: 'text',
  timeoutMs: 60_000,
});

describe('WS-SUP executable identity across runs (mock CLI, real binary swaps)', () => {
  it('re-verifies a binary updated between runs, emits a notice, and completes', async () => {
    const adapter = cli();
    const before = await adapter.check();
    replaceWhileRunning(executable);
    const events: SupplierCliEvent[] = [];
    const result = await adapter.run(req('stream'), { onEvent: (e) => events.push(e) });
    expect(result).toMatchObject({ status: 'completed', error: null, text: 'Hello' });
    expect(events).toContainEqual({ kind: 'notice', label: 'identity_reverified:1.4.11' });
    const after = await adapter.check();
    expect(after.identity?.sha256).toBe(digest(executable));
    expect(after.identity?.sha256).not.toBe(before.identity?.sha256);
  }, 30_000);

  it('withholds the output of a run whose binary was replaced while it ran, then recovers', async () => {
    const adapter = cli();
    const tainted = await runWithReplacement(adapter);
    expect(tainted).toMatchObject({
      status: 'failed',
      error: 'supplier_identity_changed',
      exitCode: 0,
      diagnostics: ['identity_changed_during_run', 'outcome_before_identity_check: exited'],
    });
    expect(tainted).not.toHaveProperty('text');
    expect(tainted).not.toHaveProperty('json');
    const events: SupplierCliEvent[] = [];
    const next = await adapter.run(req('stream'), { onEvent: (e) => events.push(e) });
    expect(next).toMatchObject({ status: 'completed', text: 'Hello' });
    expect(events).toContainEqual({ kind: 'notice', label: 'identity_reverified:1.4.11' });
  }, 30_000);

  it('strict mode refuses an updated binary before it runs and taints a run it changed under', async () => {
    const pinned = cli(digest(executable));
    expect((await pinned.run(req('stream'))).status).toBe('completed');
    const tainted = await runWithReplacement(pinned);
    expect(tainted.error).toBe('supplier_identity_changed');
    await expect(pinned.run(req('stream'))).rejects.toMatchObject({
      code: 'supplier_identity_changed',
    });
    expect((await pinned.check()).state).toBe('identity_changed');
  }, 30_000);

  it('refuses a replacement that does not pass the version check', async () => {
    const adapter = cli();
    expect((await adapter.check()).state).toBe('ready');
    // Renamed aside first: Windows can still hold the image of the version process just run.
    renameSync(executable, `${executable}.old`);
    await writeFile(executable, 'not a windows executable');
    const error = await adapter.run(req('stream')).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SupplierCliError);
    expect(error).toMatchObject({ code: 'supplier_unavailable' });
    expect((error as SupplierCliError).diagnostics[0]).toBe('identity_reverify_failed');
  }, 30_000);
});
