import { describe, expect, it } from 'vitest';
import { LiveLaunchGate, type LaunchGateTime } from '../../apps/browser-worker/src/launch-gate';
import { LiveWorkerSupervisor } from '../../apps/browser-worker/src/live-supervisor';
import { ManualLiveScheduler } from '../helpers/manual-live-scheduler';

/** A manual clock whose sleeps resolve only when the test advances time. */
class ManualTime implements LaunchGateTime {
  public current = 0;
  public maxPending = 0;
  private readonly sleepers: Array<{ at: number; wake: () => void }> = [];

  public now(): number {
    return this.current;
  }

  public sleep(milliseconds: number): Promise<void> {
    return new Promise((wake) => {
      this.sleepers.push({ at: this.current + milliseconds, wake });
      this.maxPending = Math.max(this.maxPending, this.sleepers.length);
    });
  }

  public get pending(): number {
    return this.sleepers.length;
  }

  public async advance(milliseconds: number): Promise<void> {
    this.current += milliseconds;
    for (const sleeper of this.sleepers.filter((candidate) => candidate.at <= this.current)) {
      this.sleepers.splice(this.sleepers.indexOf(sleeper), 1);
      sleeper.wake();
    }
    await settle();
  }
}

async function settle(): Promise<void> {
  for (let round = 0; round < 10; round += 1)
    await new Promise<void>((resolve) => setImmediate(resolve));
}

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

/** A gate plus a log of the instant each caller's delegate was opened. */
function harness(stagger: { value: number }) {
  const time = new ManualTime();
  const gate = new LiveLaunchGate(() => stagger.value, time);
  const opened: Array<{ name: string; at: number }> = [];
  const launch = (name: string, finished = deferred()) => {
    const result = gate.run(async () => {
      opened.push({ name, at: time.now() });
      await finished.promise;
      return name;
    });
    return { result, finish: () => finished.resolve(), fail: finished.reject };
  };
  return { time, gate, opened, launch };
}

describe('LiveLaunchGate (LAUNCH-STAGGER-01, D-193)', () => {
  it('stagger_spaces_consecutive_launches', async () => {
    const { time, opened, launch } = harness({ value: 500 });
    const a = launch('A');
    const b = launch('B');
    const c = launch('C');
    await settle();
    expect(opened).toEqual([{ name: 'A', at: 0 }]);
    await time.advance(499);
    expect(opened.map((entry) => entry.name)).toEqual(['A']);
    await time.advance(1);
    expect(opened.map((entry) => entry.name)).toEqual(['A', 'B']);
    await time.advance(499);
    expect(opened.map((entry) => entry.name)).toEqual(['A', 'B']);
    await time.advance(1);
    expect(opened).toEqual([
      { name: 'A', at: 0 },
      { name: 'B', at: 500 },
      { name: 'C', at: 1000 },
    ]);
    for (const job of [a, b, c]) job.finish();
    expect(await Promise.all([a.result, b.result, c.result])).toEqual(['A', 'B', 'C']);
  });

  it('concurrent_calls_do_not_bypass_stagger', async () => {
    const { time, opened, launch } = harness({ value: 500 });
    const running = launch('running');
    await settle();
    await time.advance(100);
    const first = launch('first');
    const second = launch('second');
    await settle();
    expect(opened.map((entry) => entry.name)).toEqual(['running']);
    await time.advance(400);
    // Exactly one of the two simultaneous callers passes when the window expires.
    expect(opened.map((entry) => entry.name)).toEqual(['running', 'first']);
    await time.advance(499);
    expect(opened.map((entry) => entry.name)).toEqual(['running', 'first']);
    await time.advance(1);
    expect(opened.map((entry) => entry.name)).toEqual(['running', 'first', 'second']);
    for (const job of [running, first, second]) job.finish();
    await Promise.all([running.result, first.result, second.result]);
  });

  it('stagger_wait_has_single_pending_wakeup', async () => {
    const { time, opened, launch } = harness({ value: 500 });
    const jobs = ['A', 'B', 'C', 'D', 'E'].map((name) => launch(name));
    await settle();
    expect(time.pending).toBe(1);
    for (let step = 0; step < 4; step += 1) {
      expect(time.pending).toBeLessThanOrEqual(1);
      await time.advance(500);
    }
    expect(opened.map((entry) => entry.at)).toEqual([0, 500, 1000, 1500, 2000]);
    expect(time.maxPending).toBe(1);
    expect(time.pending).toBe(0);
    for (const job of jobs) job.finish();
    await Promise.all(jobs.map((job) => job.result));
  });

  it('single_job_starts_immediately_after_idle', async () => {
    const { time, gate, opened, launch } = harness({ value: 500 });
    const a = launch('A');
    await settle();
    a.finish();
    await a.result;
    expect(gate.inFlight).toBe(0);
    await time.advance(10);
    const b = launch('B');
    await settle();
    expect(opened).toEqual([
      { name: 'A', at: 0 },
      { name: 'B', at: 10 },
    ]);
    expect(time.maxPending).toBe(0);

    // The in-flight case: B is still running, so a second arrival waits for the window.
    await time.advance(10);
    const c = launch('C');
    await settle();
    expect(opened.map((entry) => entry.name)).toEqual(['A', 'B']);
    await time.advance(489);
    expect(opened.map((entry) => entry.name)).toEqual(['A', 'B']);
    await time.advance(1);
    expect(opened.at(-1)).toEqual({ name: 'C', at: 510 });
    b.finish();
    c.finish();
    await Promise.all([b.result, c.result]);
  });

  it('stagger_zero_starts_together', async () => {
    const { time, opened, launch } = harness({ value: 0 });
    const jobs = ['A', 'B', 'C'].map((name) => launch(name));
    await settle();
    expect(opened).toEqual([
      { name: 'A', at: 0 },
      { name: 'B', at: 0 },
      { name: 'C', at: 0 },
    ]);
    expect(time.maxPending).toBe(0);
    for (const job of jobs) job.finish();
    await Promise.all(jobs.map((job) => job.result));
  });

  it('stagger_increase_while_waiting_does_not_pass_early', async () => {
    const stagger = { value: 500 };
    const { time, opened, launch } = harness(stagger);
    const a = launch('A');
    const b = launch('B');
    await settle();
    stagger.value = 2000;
    await time.advance(500);
    // The sleep for the old value ended; the re-check sees the new value and waits the rest.
    expect(opened.map((entry) => entry.name)).toEqual(['A']);
    expect(time.pending).toBe(1);
    await time.advance(1499);
    expect(opened.map((entry) => entry.name)).toEqual(['A']);
    await time.advance(1);
    expect(opened).toEqual([
      { name: 'A', at: 0 },
      { name: 'B', at: 2000 },
    ]);
    a.finish();
    b.finish();
    await Promise.all([a.result, b.result]);
  });

  it('stagger_decrease_while_waiting_passes_late_but_safe', async () => {
    const stagger = { value: 2000 };
    const { time, opened, launch } = harness(stagger);
    const a = launch('A');
    const b = launch('B');
    await settle();
    stagger.value = 100;
    await time.advance(100);
    // No settings event wakes the sleeper: B passes when its original wait ends, never earlier
    // than the new spacing.
    expect(opened.map((entry) => entry.name)).toEqual(['A']);
    await time.advance(1900);
    expect(opened).toEqual([
      { name: 'A', at: 0 },
      { name: 'B', at: 2000 },
    ]);
    a.finish();
    b.finish();
    await Promise.all([a.result, b.result]);
  });

  it('gate_releases_in_flight_on_throw', async () => {
    const { time, gate, opened, launch } = harness({ value: 500 });
    const a = launch('A');
    await settle();
    expect(gate.inFlight).toBe(1);
    a.fail(new Error('tab failed'));
    await expect(a.result).rejects.toThrow('tab failed');
    expect(gate.inFlight).toBe(0);
    // Released, so the next job is idle and passes at once.
    await time.advance(1);
    const b = launch('B');
    await settle();
    expect(opened.at(-1)).toEqual({ name: 'B', at: 1 });
    b.finish();
    await b.result;
    expect(gate.inFlight).toBe(0);
  });

  it('gate_never_delays_after_open', async () => {
    const { time, gate } = harness({ value: 500 });
    const first = deferred<string>();
    const held = gate.run(() => first.promise);
    await settle();
    let opens = 0;
    const second = deferred<string>();
    const waiting = gate.run(() => {
      opens += 1;
      return second.promise;
    });
    await time.advance(500);
    expect(opens).toBe(1);
    // After the pass, the delegate's own result comes straight through: no sleep, no wrapper.
    const sleepsBefore = time.maxPending;
    second.resolve('second');
    expect(await waiting).toBe('second');
    expect(time.pending).toBe(0);
    expect(time.maxPending).toBe(sleepsBefore);
    first.resolve('first');
    expect(await held).toBe('first');
    expect(opens).toBe(1);
  });

  it('stop_does_not_claim_new_work_while_gate_waits', async () => {
    const { time, opened, launch } = harness({ value: 500 });
    const scheduler = new ManualLiveScheduler();
    const lanes: Array<ReturnType<typeof launch>> = [];
    let claims = 0;
    const supervisor = new LiveWorkerSupervisor(
      {
        startNext: () => {
          claims += 1;
          const lane = launch(`job-${String(claims)}`);
          lanes.push(lane);
          return lane.result.then(() => true);
        },
        concurrencyLimit: () => 2,
      },
      100,
      scheduler,
      () => undefined,
    );
    supervisor.start();
    await scheduler.tick();
    await settle();
    expect(claims).toBe(2);
    expect(opened.map((entry) => entry.name)).toEqual(['job-1']);

    let stopped = false;
    const stop = supervisor.stop().then(() => {
      stopped = true;
    });
    await settle();
    expect(stopped).toBe(false);
    expect(scheduler.size).toBe(0);

    // The claimed job waiting at the gate continues like any running lane; nothing is abandoned.
    await time.advance(500);
    expect(opened.map((entry) => entry.name)).toEqual(['job-1', 'job-2']);
    for (const lane of lanes) lane.finish();
    await stop;
    expect(stopped).toBe(true);
    expect(claims).toBe(2);
    expect(scheduler.size).toBe(0);
  });
});
