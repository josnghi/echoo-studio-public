import type { GenerationPreparationWorker } from './generation-preparation-worker';

export interface PreparationPollScheduler {
  after(callback: () => void, milliseconds: number): () => void;
}
const scheduler: PreparationPollScheduler = {
  after(callback, milliseconds) {
    const timer = setTimeout(callback, milliseconds);
    timer.unref();
    return () => clearTimeout(timer);
  },
};

/** What recovery left behind: running rows of a dead runtime whose D-247 fence is still live. */
export type PreparationRecoveryPort = () => { heldByActiveFence: string[] };

export const PREPARATION_RECOVERY_RETRY_MS = 5_000;

/**
 * Only queued infrastructure admission is polled. A running provider attempt is never retried, and
 * an unexpected worker failure is reported, never swallowed or replayed (E1 §8).
 */
export class GenerationPreparationSupervisor {
  private readonly queued = new Set<string>();
  private active: Promise<void> | undefined;
  private scheduled: (() => void) | undefined;
  private recoveryTimer: (() => void) | undefined;
  private stopped = false;

  public constructor(
    private readonly worker: GenerationPreparationWorker,
    private readonly poll: PreparationPollScheduler = scheduler,
    private readonly recover?: PreparationRecoveryPort,
    private readonly onUnexpectedFailure: (id: string, error: unknown) => void = () => undefined,
  ) {}

  /**
   * Runs runtime recovery now and, while a dead runtime's live fence still holds a running row,
   * again until that fence expires. Paid admission stays blocked meanwhile, by design.
   */
  public recoverNow(): void {
    if (this.stopped || !this.recover) return;
    this.recoveryTimer?.();
    this.recoveryTimer = undefined;
    let held: string[];
    try {
      held = this.recover().heldByActiveFence;
    } catch (error) {
      this.onUnexpectedFailure('recovery', error);
      held = ['recovery_failed'];
    }
    if (held.length > 0 && !this.stopped)
      this.recoveryTimer = this.poll.after(() => {
        this.recoveryTimer = undefined;
        this.recoverNow();
      }, PREPARATION_RECOVERY_RETRY_MS);
  }

  public request(id: string): void {
    if (this.stopped) return;
    this.queued.add(id);
    this.schedule(0);
  }

  private schedule(delay: number): void {
    if (this.scheduled || this.active || this.stopped) return;
    this.scheduled = this.poll.after(() => {
      this.scheduled = undefined;
      this.active = this.pump().finally(() => {
        this.active = undefined;
        if (this.queued.size) this.schedule(500);
      });
    }, delay);
  }

  private async pump(): Promise<void> {
    for (const id of [...this.queued]) {
      if (this.stopped) return;
      try {
        const row = await this.worker.run(id);
        if (row.state !== 'queued') this.queued.delete(id);
      } catch (error) {
        // No automatic replay after an unknown internal failure; the row's own state stays the
        // durable truth and a person decides what happens next.
        this.queued.delete(id);
        this.onUnexpectedFailure(id, error);
      }
    }
  }

  public async stop(): Promise<void> {
    this.stopped = true;
    this.scheduled?.();
    this.scheduled = undefined;
    this.recoveryTimer?.();
    this.recoveryTimer = undefined;
    this.queued.clear();
    await this.active;
  }
}
