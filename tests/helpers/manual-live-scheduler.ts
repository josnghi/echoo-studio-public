import type { PollScheduler } from '../../apps/worker/src/worker';

export class ManualLiveScheduler implements PollScheduler {
  private readonly pending = new Map<object, () => Promise<void>>();
  public schedule(_delay: number, callback: () => Promise<void>): object {
    const handle = {};
    this.pending.set(handle, callback);
    return handle;
  }
  public cancel(handle: unknown): void {
    this.pending.delete(handle as object);
  }
  public async tick(): Promise<void> {
    const next = this.pending.entries().next().value;
    if (!next) throw new Error('No scheduled live poll');
    this.pending.delete(next[0]);
    await next[1]();
  }
  public get size(): number {
    return this.pending.size;
  }
}
