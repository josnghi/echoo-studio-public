import type { LiveGoogleFlowWorker } from './live-worker';
import type { PollScheduler } from '../../worker/src/worker';

/** Dispatch bookkeeping only; SQLite owns admission and each invocation owns its run state. */
export class LiveWorkerSupervisor {
  private active = false;
  public lastIssue: 'chrome_unavailable' | 'chrome_not_owned' | null = null;
  private timer: unknown;
  private readonly lanes = new Set<Promise<void>>();

  public constructor(
    private readonly worker: Pick<LiveGoogleFlowWorker, 'startNext' | 'concurrencyLimit'>,
    private readonly pollMilliseconds = 1000,
    private readonly scheduler: PollScheduler = {
      schedule: (delay, callback) =>
        setTimeout(() => {
          void callback();
        }, delay),
      cancel: (timer) => clearTimeout(timer as NodeJS.Timeout),
    },
    private readonly reportError: (error?: unknown) => void = (error) => {
      const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : '';
      process.stderr.write(
        code === 'CHROME_NOT_ECHOO_OWNED'
          ? 'CHROME_NOT_ECHOO_OWNED: use the dedicated visible Studio Chrome on the configured port. No job or tab was touched.\n'
          : 'Live worker poll failed safely.\n',
      );
    },
  ) {}

  public start(): void {
    if (!this.active) {
      this.active = true;
      this.schedule(0);
    }
  }

  public async stop(): Promise<void> {
    this.active = false;
    if (this.timer !== undefined) this.scheduler.cancel(this.timer);
    this.timer = undefined;
    await Promise.allSettled([...this.lanes]);
  }

  private schedule(delay: number): void {
    if (!this.active || this.timer !== undefined) return;
    this.timer = this.scheduler.schedule(delay, async () => {
      this.timer = undefined;
      try {
        this.dispatch();
      } catch (error) {
        this.reportError(error);
      } finally {
        if (this.active) this.schedule(this.pollMilliseconds);
      }
    });
  }

  private dispatch(): void {
    const limit = this.worker.concurrencyLimit();
    while (this.active && this.lanes.size < limit) {
      const work = this.worker.startNext();
      if (!work) break;
      const lane = work
        .then(
          () => {
            this.lastIssue = null;
          },
          (error: unknown) => {
            const code =
              error && typeof error === 'object' && 'code' in error ? String(error.code) : '';
            this.lastIssue =
              code === 'CHROME_NOT_ECHOO_OWNED'
                ? 'chrome_not_owned'
                : /ECONNREFUSED|LIVE_ATTACH_UNREACHABLE|CHROME_CONNECTION_LOST/iu.test(
                      code + ' ' + (error instanceof Error ? error.message : ''),
                    )
                  ? 'chrome_unavailable'
                  : null;
            this.reportError(error);
          },
        )
        .finally(() => {
          this.lanes.delete(lane);
        });
      this.lanes.add(lane);
    }
  }
}
