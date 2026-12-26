import type { ProductionRunService } from '../production-run-service';

type Phase = 'reconcile' | 'generation' | 'quality' | 'assembly';
export type ProductionWork = <Value>(
  runId: string,
  phase: Phase,
  advance: () => Value | Promise<Value>,
) => Promise<{ value: Value } | null>;

export const productionWork: ProductionWork = async (_runId, _phase, advance) => ({
  value: await advance(),
});

const transient = new Set([
  'PRODUCTION_STALE_REVISION',
  'PRODUCTION_LEASE_BUSY',
  'PREPARATION_UNAVAILABLE',
]);
const reviewThreshold = 5;
const backoff = (count: number) => Math.min(30_000, 1_000 * 2 ** Math.min(count, 5));

function safeCode(error: unknown): string {
  const code = error && typeof error === 'object' && 'code' in error ? error.code : null;
  return typeof code === 'string' && /^[A-Z][A-Z0-9_]{1,95}$/u.test(code) ? code : 'INTERNAL_ERROR';
}

type SupervisedProduction = Pick<
  ProductionRunService,
  'available' | 'advanceGeneration' | 'advanceQuality'
> & {
  advanceAssembly?(work: ProductionWork): Promise<void>;
  reviewDispatcherFault?(runId: string, code: string, count: number): void;
};

export function startProductionSupervisor(service: SupervisedProduction): () => Promise<void> {
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  let cycle: Promise<void> | undefined;
  let pollFailures = 0;
  const failures = new Map<string, { count: number; nextAt: number }>();
  const work: ProductionWork = async (runId, phase, advance) => {
    const key = runId + '/' + phase;
    const previous = failures.get(key);
    if (stopped || (previous && previous.nextAt > Date.now())) return null;
    try {
      const value = await advance();
      failures.delete(key);
      return { value };
    } catch (error) {
      const code = safeCode(error);
      if (transient.has(code)) return null;
      const count = (previous?.count ?? 0) + 1;
      const delay = backoff(count);
      failures.set(key, { count, nextAt: Date.now() + delay });
      process.stderr.write(
        `Production ${phase} run=${runId} code=${code} count=${count} retryMs=${delay}\n`,
      );
      if (count >= reviewThreshold && service.reviewDispatcherFault) {
        try {
          service.reviewDispatcherFault(runId, code, count);
          failures.delete(key);
        } catch (failure) {
          const reviewCode = safeCode(failure);
          if (!transient.has(reviewCode))
            process.stderr.write(`Production review run=${runId} code=${reviewCode}\n`);
        }
      }
      return null;
    }
  };
  const tick = async () => {
    try {
      await service.advanceGeneration(work);
      await service.advanceQuality(work);
      await service.advanceAssembly?.(work);
      pollFailures = 0;
    } catch (error) {
      const code = safeCode(error);
      if (!transient.has(code)) {
        pollFailures++;
        process.stderr.write(`Production poll code=${code} count=${pollFailures}\n`);
      }
    } finally {
      if (!stopped) timer = setTimeout(poll, backoff(pollFailures)).unref();
    }
  };
  const poll = () => {
    cycle = tick();
  };
  if (service.available()) timer = setTimeout(poll, 1_000).unref();
  return async () => {
    stopped = true;
    clearTimeout(timer);
    await cycle;
  };
}
