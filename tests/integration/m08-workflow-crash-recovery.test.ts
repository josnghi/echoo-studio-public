import { fork, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import { afterEach, describe, it, expect } from 'vitest';
import { SqliteStore } from '../../packages/persistence/src/index';
import { workflowFixture } from '../helpers/workflow-runtime-crash-worker';
import type { WorkflowRunView } from '../../packages/contracts/src/workflow-runtime';
type Message = { phase: string; result?: unknown; code?: string };
const children: ChildProcess[] = [];
const closers: Array<() => void> = [];
afterEach(async () => {
  for (const c of children.splice(0)) {
    if (c.exitCode === null && c.signalCode === null) {
      const exit = new Promise<void>((r) => c.once('exit', () => r()));
      c.kill('SIGKILL');
      await exit;
    }
  }
  for (const close of closers.splice(0).reverse()) close();
});
async function fixture() {
  const f = await workflowFixture();
  closers.push(() => f.close());
  return f;
}
async function driver() {
  const c = fork(
    path.resolve('tests/helpers/workflow-runtime-crash-worker.ts'),
    ['--workflow-crash'],
    { execArgv: ['--import', 'tsx'], stdio: ['ignore', 'ignore', 'pipe', 'ipc'] },
  );
  children.push(c);
  const buffered: Message[] = [],
    pending = new Map<string, (m: Message) => void>();
  let stderr = '';
  c.stderr?.on('data', (b: Buffer) => {
    stderr += b.toString();
  });
  c.on('message', (raw: unknown) => {
    const m = raw as Message;
    const resolve = pending.get(m.phase);
    if (resolve) {
      pending.delete(m.phase);
      resolve(m);
    } else buffered.push(m);
  });
  const exit = new Promise<void>((resolve, reject) => {
    c.once('exit', (code, signal) => {
      if (code !== 0 && !signal) reject(Error('crash worker failed: ' + stderr));
      else resolve();
    });
    c.once('error', reject);
  });
  const wait = (phase: string) => {
    const index = buffered.findIndex((m) => m.phase === phase);
    if (index >= 0) return Promise.resolve(buffered.splice(index, 1)[0]!);
    return new Promise<Message>((r) => pending.set(phase, r));
  };
  await wait('ready');
  return {
    c,
    wait,
    exit,
    async kill() {
      c.kill('SIGKILL');
      await exit;
    },
  };
}
describe('041 real child process crash and reopen', () => {
  it('starts identical intentions across two IPC-released connections exactly once', async () => {
    const f = await fixture(),
      a = await driver(),
      b = await driver(),
      message = {
        database: f.h.dbFile,
        request: f.request,
        mode: 'start',
        now: f.clock.now().toISOString(),
      };
    a.c.send(message);
    b.c.send(message);
    const [ar, br] = await Promise.all([a.wait('committed'), b.wait('committed')]);
    await Promise.all([a.exit, b.exit]);
    expect((ar.result as WorkflowRunView).runId).toBe((br.result as WorkflowRunView).runId);
    expect(f.h.db.prepare('SELECT count(*) n FROM studio_workflow_runs').get()!.n).toBe(1);
    expect(f.h.db.prepare('SELECT count(*) n FROM studio_workflow_steps').get()!.n).toBe(2);
  }, 30000);
  it('claims from two IPC-released connections with one durable winner', async () => {
    const f = await fixture();
    f.repo.start(f.request);
    const a = await driver(),
      b = await driver(),
      message = {
        database: f.h.dbFile,
        request: f.request,
        mode: 'claim',
        now: f.clock.now().toISOString(),
      };
    a.c.send(message);
    b.c.send(message);
    const results = await Promise.all([a.wait('committed'), b.wait('committed')]);
    await Promise.all([a.exit, b.exit]);
    expect(results.filter((m) => m.result !== null)).toHaveLength(1);
    expect(
      f.h.db
        .prepare("SELECT count(*) n FROM studio_workflow_attempts WHERE fence_state='open'")
        .get()!.n,
    ).toBe(1);
  }, 30000);
  for (const phase of ['qc_bound', 'before_output'])
    it(
      'recovers a killed QC worker at ' + phase + ' from its bound durable child',
      async () => {
        const f = await fixture(),
          run = f.repo.start(f.request),
          d = await driver();
        d.c.send({
          database: f.h.dbFile,
          request: f.request,
          mode: phase,
          now: f.clock.now().toISOString(),
        });
        await d.wait(phase);
        await d.kill();
        expect(f.h.db.prepare('SELECT count(*) n FROM studio_workflow_outputs').get()!.n).toBe(0);
        expect(
          f.h.db
            .prepare(
              'SELECT count(*) n FROM studio_workflow_checkpoints WHERE qc_attempt_id IS NOT NULL',
            )
            .get()!.n,
        ).toBe(1);
        const reopened = new SqliteStore(f.h.dbFile, f.clock);
        closers.push(() => reopened.close());
        const repo = reopened.workflowRepository({ verifyEvidenceArtifact: () => true });
        repo.recover();
        expect(repo.claim('too_early')).toBeNull();
        f.clock.advance(30000);
        repo.recover();
        f.clock.advance(250);
        const c = f.repo.claim('recovery')!;
        await f.service.execute(c, new AbortController().signal);
        expect(f.repo.get(run.runId).outputs).toHaveLength(1);
        expect(f.calls).toBe(phase === 'before_output' ? 0 : 1);
        expect(f.h.db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
      },
      30000,
    );
  for (const phase of ['after_proposal_insert', 'after_receipt', 'before_commit'])
    it(
      'rolls back a killed proposal transaction at ' + phase,
      async () => {
        const f = await fixture(),
          run = f.repo.start(f.request);
        await f.service.execute(f.repo.claim('parent')!, new AbortController().signal);
        const receipts = f.h.db.prepare('SELECT count(*) n FROM studio_edit_receipts').get()!.n;
        const d = await driver();
        d.c.send({
          database: f.h.dbFile,
          request: f.request,
          mode: phase,
          now: f.clock.now().toISOString(),
        });
        await d.wait(phase);
        await d.kill();
        expect(f.h.db.prepare('SELECT count(*) n FROM studio_edit_proposals').get()!.n).toBe(0);
        expect(f.h.db.prepare('SELECT count(*) n FROM studio_edit_receipts').get()!.n).toBe(
          receipts,
        );
        f.clock.advance(30000);
        f.repo.recover();
        f.clock.advance(250);
        await f.service.execute(f.repo.claim('recovery')!, new AbortController().signal);
        expect(f.repo.get(run.runId).state).toBe('completed');
        expect(f.h.db.prepare('SELECT count(*) n FROM studio_edit_proposals').get()!.n).toBe(1);
      },
      30000,
    );
  it('replays a committed proposal after caller response loss without a second proposal or attempt', async () => {
    const f = await fixture(),
      r = f.repo.start(f.request);
    await f.service.execute(f.repo.claim('parent')!, new AbortController().signal);
    const d = await driver();
    d.c.send({
      database: f.h.dbFile,
      request: f.request,
      mode: 'drop_reply',
      now: f.clock.now().toISOString(),
    });
    await d.wait('after_commit');
    await d.kill();
    const attempts = f.h.db.prepare('SELECT count(*) n FROM studio_workflow_attempts').get()!.n;
    expect(f.repo.start(f.request).state).toBe('completed');
    expect(f.repo.claim('replay')).toBeNull();
    expect(f.h.db.prepare('SELECT count(*) n FROM studio_edit_proposals').get()!.n).toBe(1);
    expect(f.h.db.prepare('SELECT count(*) n FROM studio_workflow_attempts').get()!.n).toBe(
      attempts,
    );
    expect(f.repo.get(r.runId).outputs).toHaveLength(2);
  }, 30000);
  it('classifies a contradictory output checkpoint as uncertain/review and never retries it', async () => {
    const f = await fixture(),
      r = f.repo.start(f.request),
      c = f.repo.claim('worker')!;
    f.repo.checkpoint(c, 'output_committed');
    f.clock.advance(30000);
    f.repo.recover();
    f.clock.advance(100000);
    expect(f.repo.claim('never')).toBeNull();
    expect(f.repo.get(r.runId).state).toBe('needs_review');
    expect(f.h.db.prepare('SELECT state FROM studio_workflow_attempts').get()!.state).toBe(
      'uncertain',
    );
  });
});
