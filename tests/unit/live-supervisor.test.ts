import { expect, it, vi } from 'vitest';
import { LiveWorkerSupervisor } from '../../apps/browser-worker/src/live-supervisor';
import { ManualLiveScheduler } from '../helpers/manual-live-scheduler';

it('isolates rejection, drains siblings on stop and stops admission before waiting', async () => {
  const scheduler = new ManualLiveScheduler();
  let finish!: (value: boolean) => void;
  const sibling = new Promise<boolean>((resolve) => {
    finish = resolve;
  });
  const error = vi.fn();
  const startNext = vi
    .fn<() => Promise<boolean> | null>()
    .mockReturnValueOnce(Promise.reject(new Error('lane A')))
    .mockReturnValueOnce(sibling)
    .mockReturnValue(null);
  const supervisor = new LiveWorkerSupervisor(
    { startNext, concurrencyLimit: () => 2 },
    100,
    scheduler,
    error,
  );
  supervisor.start();
  await scheduler.tick();
  expect(startNext).toHaveBeenCalledTimes(2);
  let stopped = false;
  const stop = supervisor.stop().then(() => {
    stopped = true;
  });
  await Promise.resolve();
  expect(stopped).toBe(false);
  expect(scheduler.size).toBe(0);
  finish(true);
  await stop;
  expect(error).toHaveBeenCalledOnce();
  expect(startNext).toHaveBeenCalledTimes(2);
});

it('exposes a missing Chrome issue until a poll connects again', async () => {
  const scheduler = new ManualLiveScheduler();
  const startNext = vi
    .fn<() => Promise<boolean> | null>()
    .mockReturnValueOnce(Promise.reject(new Error('connect ECONNREFUSED 127.0.0.1:9223')))
    .mockReturnValueOnce(Promise.resolve(false))
    .mockReturnValue(null);
  const supervisor = new LiveWorkerSupervisor(
    { startNext, concurrencyLimit: () => 1 },
    100,
    scheduler,
    vi.fn(),
  );
  supervisor.start();
  await scheduler.tick();
  await Promise.resolve();
  await Promise.resolve();
  expect(supervisor.lastIssue).toBe('chrome_unavailable');
  await scheduler.tick();
  await Promise.resolve();
  await Promise.resolve();
  expect(supervisor.lastIssue).toBeNull();
  await supervisor.stop();
});
