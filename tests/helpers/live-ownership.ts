import { CdpConnectionBroker } from '../../apps/browser-worker/src/cdp-broker';
import { LIVE_GOOGLE_FLOW, type ExecutionClass } from '../../packages/contracts/src/index';
import type { ChromeOwnership } from '../../packages/contracts/src/chrome-ownership';
import type { SqliteStore } from '../../packages/persistence/src/index';
import { syntheticChromeConnection, syntheticChromeVisibility } from './chrome-visibility';

const claims = new WeakMap<SqliteStore, Map<string, ChromeOwnership>>();
const brokers = new WeakMap<SqliteStore, Map<string, CdpConnectionBroker>>();

/** Explicit synthetic resources for engine fixtures; no network or CDP connection exists. */
export function claimLiveForTest(
  store: SqliteStore,
  owner: string,
  milliseconds: number,
  correlationId: string,
  executionClass: ExecutionClass = LIVE_GOOGLE_FLOW,
) {
  // Historical migration fixtures deliberately open pre-032 databases.
  if (!store.migrationVersions().includes(32))
    return store.claimNext(owner, milliseconds, correlationId, executionClass);
  let owners = claims.get(store);
  if (!owners) {
    owners = new Map();
    claims.set(store, owners);
  }
  let ownership = owners.get(owner);
  if (ownership) {
    try {
      store.assertChromeOwnership(ownership);
    } catch {
      ownership = undefined;
    }
  }
  if (!ownership) {
    ownership =
      store.acquireChromeOwnership(`synthetic-claim:${owner}`, owner, milliseconds) ?? undefined;
    if (!ownership) return null;
    owners.set(owner, ownership);
  }
  return store.claimNext(owner, milliseconds, correlationId, executionClass, ownership);
}

/** A scripted provider still needs durable infrastructure authority before it can claim. */
export function injectedChromeBroker(store: SqliteStore, owner = 'live-worker') {
  let owners = brokers.get(store);
  if (!owners) {
    owners = new Map();
    brokers.set(store, owners);
  }
  let broker = owners.get(owner);
  if (!broker) {
    broker = new CdpConnectionBroker(
      `synthetic-worker:${owner}`,
      store,
      owner,
      30000,
      { every: () => () => undefined },
      async () => syntheticChromeConnection(),
      syntheticChromeVisibility,
    );
    owners.set(owner, broker);
  }
  return broker;
}
