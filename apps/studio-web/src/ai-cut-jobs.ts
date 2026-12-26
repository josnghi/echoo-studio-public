import { useSyncExternalStore } from 'react';
import type { AiCutJob } from '../../../packages/loopback-transport/src/contracts/studio-production';
import type { StudioBrowserClient } from '../../../packages/loopback-transport/src/browser-client/index';

export const aiCutActive = (job: AiCutJob) => job.state === 'queued' || job.state === 'running';

function mergeJobs(jobs: AiCutJob[], updates: AiCutJob[]) {
  const updatedIds = new Set(updates.map((job) => job.id));
  return [...updates, ...jobs.filter((job) => !updatedIds.has(job.id))].sort((a, b) =>
    b.startedAt.localeCompare(a.startedAt),
  );
}

class AiCutJobs {
  private snapshot: { jobs: AiCutJob[]; loadError: string | null } = { jobs: [], loadError: null };
  private listeners = new Set<() => void>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readUpdates: Map<string, AiCutJob> | undefined;

  constructor(
    private client: StudioBrowserClient,
    private contentId: string,
  ) {}

  getSnapshot = () => this.snapshot;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    if (this.listeners.size === 1) void this.read();
    return () => {
      this.listeners.delete(listener);
      if (!this.listeners.size) {
        clearTimeout(this.timer);
        this.timer = undefined;
      }
    };
  };

  update = (jobs: AiCutJob[]) => {
    // A list request started before a mutation may return the previous status.
    for (const job of jobs) this.readUpdates?.set(job.id, job);
    this.publish(mergeJobs(this.snapshot.jobs, jobs), this.snapshot.loadError);
  };

  private publish(jobs: AiCutJob[], loadError: string | null) {
    this.snapshot = { jobs, loadError };
    for (const listener of this.listeners) listener();
    this.schedule();
  }

  private schedule() {
    const shouldPoll = this.listeners.size && this.snapshot.jobs.some(aiCutActive);
    if (!shouldPoll) {
      clearTimeout(this.timer);
      this.timer = undefined;
    } else if (!this.timer && !this.readUpdates) {
      this.timer = setTimeout(() => {
        this.timer = undefined;
        void this.read();
      }, 2500);
    }
  }

  private async read() {
    if (!this.client.studioAiCutList || this.readUpdates) return;
    const updates = (this.readUpdates = new Map<string, AiCutJob>());
    try {
      const jobs = await this.client.studioAiCutList({ contentId: this.contentId });
      this.publish(mergeJobs(jobs, [...updates.values()]), null);
    } catch {
      this.publish(this.snapshot.jobs, 'Không tải được đề xuất điểm cắt');
    } finally {
      this.readUpdates = undefined;
      this.schedule();
    }
  }
}

const stores = new WeakMap<StudioBrowserClient, Map<string, AiCutJobs>>();

export function useAiCutJobs(client: StudioBrowserClient, contentId: string) {
  let contents = stores.get(client);
  if (!contents) stores.set(client, (contents = new Map<string, AiCutJobs>()));
  let store = contents.get(contentId);
  if (!store) contents.set(contentId, (store = new AiCutJobs(client, contentId)));
  return { ...useSyncExternalStore(store.subscribe, store.getSnapshot), update: store.update };
}
