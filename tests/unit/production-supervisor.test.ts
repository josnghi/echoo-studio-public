import { expect, it, vi } from 'vitest';
import {
  startProductionSupervisor,
  type ProductionWork,
} from '../../apps/control-plane/src/production/supervisor';

it('backs off one failing run and requests review without delaying a different run', async () => {
  vi.useFakeTimers({ now: 0 });
  const diagnostics = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  const attempts: number[] = [];
  const healthy = vi.fn();
  let reviewed = false;
  const review = vi.fn(() => {
    reviewed = true;
  });
  const stop = startProductionSupervisor({
    available: () => true,
    async advanceGeneration(work: ProductionWork) {
      if (!reviewed)
        await work('faulty-run', 'generation', () => {
          attempts.push(Date.now());
          throw Object.assign(new Error('raw provider payload'), { code: 'SQLITE_CORRUPT' });
        });
      await work('healthy-run', 'generation', healthy);
    },
    advanceQuality: async () => undefined,
    reviewDispatcherFault: review,
  });
  try {
    await vi.advanceTimersByTimeAsync(30_999);
    expect(attempts).toEqual([1_000, 3_000, 7_000, 15_000]);
    expect(review).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(10_001);
    expect(attempts).toEqual([1_000, 3_000, 7_000, 15_000, 31_000]);
    expect(healthy).toHaveBeenCalledTimes(41);
    expect(review).toHaveBeenCalledExactlyOnceWith('faulty-run', 'SQLITE_CORRUPT', 5);
    expect(
      diagnostics.mock.calls.every(
        ([line]) =>
          String(line).includes('run=faulty-run code=SQLITE_CORRUPT') &&
          !String(line).includes('raw provider payload'),
      ),
    ).toBe(true);
  } finally {
    await stop();
    diagnostics.mockRestore();
    vi.useRealTimers();
  }
});
