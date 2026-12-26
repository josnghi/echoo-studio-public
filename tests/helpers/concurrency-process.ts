import { claimLiveForTest } from './live-ownership';
// Offline IPC barrier: independent process/SQLite connection, never a provider worker.
import { SqliteStore, type LeaseClaim } from '../../packages/persistence/src/index';
import { LiveExecutionAccountingService } from '../../packages/application/src/live-exposure';
import { LIVE_GOOGLE_FLOW } from '../../packages/contracts/src/index';
import { CdpConnectionBroker } from '../../apps/browser-worker/src/cdp-broker';
import type { CdpLease } from '../../apps/browser-worker/src/cdp-broker';
import { syntheticChromeVisibility } from './chrome-visibility';

const [database, instant, mode, serializedClaim] = process.argv.slice(2);
if (!database || !instant) throw new Error('Missing synthetic database or clock');
const store = new SqliteStore(database, { now: () => new Date(instant) });
store.configureLiveExposurePolicy(new LiveExecutionAccountingService());
process.send?.({ type: 'ready' });
process.once('message', () => {
  void run();
});
async function run() {
  try {
    if (mode === 'chrome_probe' || mode === 'chrome_live') {
      let connections = 0;
      const endpoint = 'http://127.0.0.1:49999';
      const broker = new CdpConnectionBroker(
        endpoint,
        store,
        `process_${String(process.pid)}`,
        60000,
        { every: () => () => undefined },
        async () => {
          connections++;
          return {
            on: () => undefined,
            isConnected: () => true,
            close: async () => undefined,
          } as unknown as CdpLease['browser'];
        },
        syntheticChromeVisibility,
      );
      const operation = broker.retain();
      let jobId: string | null = null;
      if (operation) {
        try {
          if (mode === 'chrome_live')
            jobId =
              store.claimNext(
                broker.owner,
                60000,
                'corr_process',
                LIVE_GOOGLE_FLOW,
                operation.ownership,
              )?.jobId ?? null;
          const lease = await broker.acquire(endpoint);
          await lease.release();
        } finally {
          await operation.release();
        }
      }
      process.send?.({ type: 'result', result: { connections, jobId } });
      return;
    }
    const claim = mode === 'reserve' ? (JSON.parse(serializedClaim!) as LeaseClaim) : null;
    const result = claim
      ? store.beginLiveGeneration(
          claim,
          store.getGenerationIntent(claim.jobId)!.intentDigest,
          `race_${String(process.pid)}`,
        )
      : claimLiveForTest(
          store,
          `race_${String(process.pid)}`,
          60000,
          `race_${String(process.pid)}`,
          LIVE_GOOGLE_FLOW,
        );
    process.send?.({ type: 'result', result });
  } catch (error) {
    process.send?.({
      type: 'result',
      error: { code: (error as { code?: string }).code, message: (error as Error).message },
    });
  } finally {
    store.close();
    process.disconnect();
  }
}
