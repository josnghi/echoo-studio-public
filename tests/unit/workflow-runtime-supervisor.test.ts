import { describe, it, expect, vi } from 'vitest';
import { WorkflowRuntimeSupervisor } from '../../packages/application/src/workflow-runtime-supervisor';
import type {
  WorkflowRuntimePort,
  WorkflowScheduler,
  WorkflowClaim,
} from '../../packages/contracts/src/workflow-runtime';
function harness() {
  let now = 0,
    serial = 0;
  const queue = new Map<number, { at: number; fn: () => void }>();
  const scheduler: WorkflowScheduler = {
    schedule: (fn, ms) => {
      const id = ++serial;
      queue.set(id, { at: now + ms, fn });
      return id;
    },
    cancel: (id) => {
      queue.delete(id as number);
    },
  };
  const repo = {
    recover: vi.fn(),
    claim: vi.fn(() => null as WorkflowClaim | null),
    heartbeat: vi.fn(),
  } as unknown as WorkflowRuntimePort;
  const execute = vi
      .fn<(c: WorkflowClaim, s: AbortSignal) => Promise<void>>()
      .mockResolvedValue(undefined),
    stopAdmission = vi.fn();
  const supervisor = new WorkflowRuntimeSupervisor(repo, { execute, stopAdmission }, scheduler);
  const advance = async (ms = 0) => {
    now += ms;
    for (const [id, t] of [...queue])
      if (t.at <= now) {
        queue.delete(id);
        t.fn();
      }
    for (let n = 0; n < 8; n++) await Promise.resolve();
  };
  return { repo, execute, supervisor, stopAdmission, queue, advance };
}
describe('local workflow supervisor', () => {
  it('runs one claim at a time, heartbeats independently, and aborts/awaits the child before stop returns', async () => {
    const h = harness();
    let finish!: () => void;
    let childSignal: AbortSignal | undefined;
    vi.mocked(h.repo.claim).mockReturnValueOnce({ stepId: 'step' } as WorkflowClaim);
    h.execute.mockImplementation(async (_c, s) => {
      childSignal = s;
      await new Promise<void>((r) => (finish = r));
    });
    h.supervisor.start();
    await h.advance();
    expect(h.execute).toHaveBeenCalledTimes(1);
    await h.advance(5000);
    expect(h.repo.heartbeat).toHaveBeenCalledTimes(1);
    expect(h.repo.claim).toHaveBeenCalledTimes(1);
    let stopped = false;
    const stopping = h.supervisor.stop().then(() => {
      stopped = true;
    });
    expect(childSignal!.aborted).toBe(true);
    await Promise.resolve();
    expect(stopped).toBe(false);
    finish();
    await stopping;
    expect(stopped).toBe(true);
    expect(h.stopAdmission).toHaveBeenCalledOnce();
    expect(h.queue.size).toBe(0);
  });
  it('aborts on a fenced heartbeat and never overlaps another dispatch', async () => {
    const h = harness();
    let finish!: () => void;
    let signal: AbortSignal | undefined;
    vi.mocked(h.repo.claim).mockReturnValueOnce({ stepId: 'step' } as WorkflowClaim);
    vi.mocked(h.repo.heartbeat).mockImplementation(() => {
      throw Error('fenced');
    });
    h.execute.mockImplementation(async (_c, s) => {
      signal = s;
      await new Promise<void>((r) => (finish = r));
    });
    h.supervisor.start();
    await h.advance();
    await h.advance(5000);
    expect(signal!.aborted).toBe(true);
    expect(h.repo.claim).toHaveBeenCalledTimes(1);
    finish();
    await h.supervisor.stop();
  });
  it('persists no phantom business attempt when polling fails, with bounded scheduler backoff', async () => {
    const h = harness();
    vi.mocked(h.repo.recover).mockImplementation(() => {
      throw Error('busy');
    });
    h.supervisor.start();
    await h.advance();
    expect(h.repo.claim).not.toHaveBeenCalled();
    expect([...h.queue.values()][0]!.at).toBe(250);
    await h.advance(250);
    expect([...h.queue.values()][0]!.at).toBe(750);
    for (let n = 0; n < 10; n++) await h.advance(10000);
    expect(h.queue.size).toBe(1);
    await h.supervisor.stop();
  });
  it('stops polling without claiming queued work and start is idempotent', async () => {
    const h = harness();
    h.supervisor.start();
    h.supervisor.start();
    expect(h.queue.size).toBe(1);
    await h.supervisor.stop();
    await h.advance(10000);
    expect(h.repo.claim).not.toHaveBeenCalled();
    expect(h.queue.size).toBe(0);
  });
});
