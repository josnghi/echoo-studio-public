/** Actual killed process, temporary synthetic store, no browser/network/provider. */
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { LiveExecutionApplication, type RuntimeTruth } from '../../packages/application/src/index';
import { SqliteStore } from '../../packages/persistence/src/index';
import { ManagedAssetStore } from '../../packages/asset-store/src/index';
import { LIVE_ACTION_ATTEMPT_DEADLINE_MILLISECONDS } from '../../packages/contracts/src/index';
import { LiveGoogleFlowWorker } from '../../apps/browser-worker/src/live-worker';
import { injectedChromeBroker } from './live-ownership';
import { killMatrixSession, type KillMatrixPhase } from './live-kill-session';

async function main() {
  const [root, instant, selectedPhase] = process.argv.slice(2);
  if (!root || !instant || !selectedPhase) throw new Error('MATRIX_ARGUMENTS_MISSING');
  const input = JSON.parse(readFileSync(path.join(root, 'enqueue-input.json'), 'utf8')) as {
    request: unknown;
    runtimeTruth: RuntimeTruth;
  };
  const clock = { now: () => new Date(instant) };
  const store = new SqliteStore(path.join(root, 'echoo.sqlite'), clock);
  const live = new LiveExecutionApplication(store, input.runtimeTruth);
  // Deliberately withhold the enqueue response from the caller until the kill barrier.
  const job = await live.liveJobsEnqueue(input.request, { origin: 'studio' });
  const pause = async (phase: KillMatrixPhase) => {
    if (phase !== selectedPhase) return;
    process.send?.({ type: 'barrier', phase, jobId: job.id });
    await new Promise<void>(() => undefined);
  };
  const assets = new ManagedAssetStore(path.join(root, 'assets'));
  const put = assets.putMediaBytes.bind(assets);
  assets.putMediaBytes = async (...args) => {
    const stored = await put(...args);
    // Bytes landed, but no durable asset/result link exists yet.
    await pause('during_acquisition');
    return stored;
  };
  try {
    const providerCapability = input.runtimeTruth.providerCapabilities?.[0];
    if (!providerCapability) throw new Error('MATRIX_CAPABILITY_MISSING');
    const worker = new LiveGoogleFlowWorker(
      store,
      assets,
      killMatrixSession(path.join(root, 'fake-submissions.txt'), pause),
      {
        owner: 'matrix-worker',
        leaseMilliseconds: LIVE_ACTION_ATTEMPT_DEADLINE_MILLISECONDS * 4,
        cdpBroker: injectedChromeBroker(store, 'matrix-worker'),
        providerCapability,
      },
    );
    await worker.processOne();
    await pause('completed');
    process.send?.({ type: 'unexpected_finish', state: store.getJob(job.id)?.state });
  } finally {
    store.close();
    process.disconnect?.();
  }
}
void main().catch(() => {
  process.send?.({ type: 'failed' });
  process.exitCode = 1;
  process.disconnect?.();
});
