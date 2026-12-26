/**
 * Spaces the moment each live generation opens its Chrome tab (LAUNCH-STAGGER-01, D-193).
 *
 * The gate sits immediately before the provider session is built, which is immediately before the
 * tab opens. Claim time is not tab time: a job's preparation (references, authorization) takes a
 * variable amount of work, so spacing claims would not space tabs. Only the Chrome-owner process
 * runs live work (D-190), so one gate per process is the whole mechanism.
 *
 * - Callers pass one at a time through one promise chain, so two simultaneous calls can never both
 *   decide the delay has passed. Only the caller at the head sleeps.
 * - Idle means nothing else is in flight: an isolated job passes at once, whatever `lastPassAt` was.
 * - The stagger is read fresh at every decision. An increase while a caller waits is honored after
 *   the wait; a decrease may let a caller pass later than strictly needed, which is safe.
 * - After a caller passes, its generation runs untouched. The gate adds no retry, no cancellation
 *   path and no delay to anything after the tab opens.
 */

export type LaunchGateTime = {
  now(): number;
  sleep(milliseconds: number): Promise<void>;
};

const systemTime: LaunchGateTime = {
  now: () => performance.now(),
  sleep: (milliseconds) =>
    new Promise((resolve) => {
      setTimeout(resolve, milliseconds);
    }),
};

/** What a session needs from the gate: run the tab-opening call when its turn comes. */
export type LaunchGatePort = {
  run<T>(open: () => Promise<T>): Promise<T>;
};

export class LiveLaunchGate implements LaunchGatePort {
  private queue: Promise<void> = Promise.resolve();
  private lastPassAt: number | undefined;
  private running = 0;

  public constructor(
    private readonly staggerMilliseconds: () => number,
    private readonly time: LaunchGateTime = systemTime,
  ) {}

  /** Generations that have passed the gate and not yet settled. */
  public get inFlight(): number {
    return this.running;
  }

  /** Waits for this caller's turn, then runs `open` at once and counts it in flight until it settles. */
  public async run<T>(open: () => Promise<T>): Promise<T> {
    await this.pass();
    try {
      return await open();
    } finally {
      this.running -= 1;
    }
  }

  private pass(): Promise<void> {
    const turn = this.queue.then(() => this.waitForTurn());
    // A failed turn (the setting could not be read) must not stall the callers behind it.
    this.queue = turn.catch(() => undefined);
    return turn;
  }

  private async waitForTurn(): Promise<void> {
    while (this.running > 0 && this.lastPassAt !== undefined) {
      const remaining = this.lastPassAt + this.staggerMilliseconds() - this.time.now();
      if (!(remaining > 0)) break;
      await this.time.sleep(remaining);
    }
    this.lastPassAt = this.time.now();
    this.running += 1;
  }
}
