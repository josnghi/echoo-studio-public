import type { StudioBrowserClient } from '../../../packages/loopback-transport/src/browser-client/index';

type Job = {
  key: string;
  assetId: string;
  run: () => Promise<unknown>;
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
};
export class MediaWorkCancelled extends Error {}
/** One scheduler for registration and strip work. Started jobs settle; stale queued work is free. */
export class MediaQueue {
  private queued: Job[] = [];
  private pending = new Map<string, Promise<unknown>>();
  private visible = new Map<string, number>();
  private checked: string[] = [];
  private monitor: string | null = null;
  private running = 0;
  public peak = 0;
  public started: string[] = [];
  private priority(id: string) {
    if (id === this.monitor) return 0;
    const at = this.checked.indexOf(id);
    return at >= 0 ? at + 1 : this.visible.has(id) ? 10000 : Infinity;
  }
  public rows(monitor: string | null, checked: string[]) {
    this.monitor = monitor;
    this.checked = checked;
    this.cancelStale();
    this.pump();
  }
  public watch(id: string) {
    this.visible.set(id, (this.visible.get(id) ?? 0) + 1);
    this.pump();
    return () => {
      const count = (this.visible.get(id) ?? 1) - 1;
      if (count) this.visible.set(id, count);
      else this.visible.delete(id);
      this.cancelStale();
    };
  }
  private cancelStale() {
    this.queued = this.queued.filter((job) => {
      if (this.priority(job.assetId) !== Infinity) return true;
      job.reject(new MediaWorkCancelled());
      return false;
    });
  }
  public cancelQueued() {
    for (const job of this.queued.splice(0)) job.reject(new MediaWorkCancelled());
  }
  public request<T>(key: string, assetId: string, run: () => Promise<T>): Promise<T> {
    const existing = this.pending.get(key);
    if (existing) return existing as Promise<T>;
    const promise = new Promise<unknown>((resolve, reject) => {
      this.queued.push({ key, assetId, run, resolve, reject });
    }).finally(() => {
      this.pending.delete(key);
    });
    this.pending.set(key, promise);
    // Batch render/effect registrations before choosing the next highest priority job.
    queueMicrotask(() => this.pump());
    return promise as Promise<T>;
  }
  private pump() {
    this.queued.sort((a, b) => this.priority(a.assetId) - this.priority(b.assetId));
    while (this.running < 2 && this.queued.length) {
      const next = this.queued[0];
      if (!next) break;
      if (this.priority(next.assetId) === Infinity) break;
      this.queued.shift();
      this.running++;
      this.peak = Math.max(this.peak, this.running);
      this.started.push(next.key);
      void Promise.resolve()
        .then(next.run)
        .then(next.resolve, next.reject)
        .finally(() => {
          this.running--;
          this.pump();
        });
    }
  }
}
const queues = new WeakMap<StudioBrowserClient, MediaQueue>();
export function mediaQueue(client: StudioBrowserClient) {
  let queue = queues.get(client);
  if (!queue) {
    queue = new MediaQueue();
    queues.set(client, queue);
  }
  return queue;
}
export function shareMediaQueue(proxy: StudioBrowserClient, original: StudioBrowserClient) {
  queues.set(proxy, mediaQueue(original));
}
