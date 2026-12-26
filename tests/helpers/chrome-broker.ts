import path from 'node:path';
import { test } from '@playwright/test';
import { SqliteStore } from '../../packages/persistence/src/index';
import { registerChromeBroker } from '../../apps/browser-worker/src/chrome-composition';
import { chromeDebugEndpoint } from '../../packages/contracts/src/index';
import {
  AttachedChromeSession,
  type AttachedChromeSessionOptions,
} from '../../apps/browser-worker/src/attached-chrome-session';
import type { SurfaceEvidenceRecorder } from '../../apps/browser-worker/src/surface-evidence';
import { CdpConnectionBroker } from '../../apps/browser-worker/src/cdp-broker';
import { syntheticChromeVisibility } from './chrome-visibility';

/** Flow lab runs in test-owned headless Chromium; headed metadata is an explicit fake
 * precondition for these later-stage tests. Production registration never uses this class. */
export class LabCdpConnectionBroker extends CdpConnectionBroker {
  public constructor(...args: ConstructorParameters<typeof CdpConnectionBroker>) {
    super(args[0], args[1], args[2], args[3], args[4], args[5], syntheticChromeVisibility);
  }
}

const registrations = new Map<
  string,
  { store: SqliteStore; registration: ReturnType<typeof registerChromeBroker> }
>();
test.afterEach(() => {
  for (const { store, registration } of registrations.values()) {
    registration.unregister();
    store.close();
  }
  registrations.clear();
});

/** Called only inside an explicitly enabled live test, never during discovery. */
export function ownedChromeOptions(stateRoot: string, port: number): AttachedChromeSessionOptions {
  return brokerOptions(path.join(path.resolve(stateRoot), 'echoo-studio.sqlite'), port);
}

function brokerOptions(database: string, port: number, lab = false): AttachedChromeSessionOptions {
  const endpoint = chromeDebugEndpoint(port);
  const key = `${lab ? 'lab' : 'live'}|${database}|${endpoint}`;
  let entry = registrations.get(key);
  if (!entry) {
    const store = new SqliteStore(database);
    const registration = lab
      ? { broker: new LabCdpConnectionBroker(endpoint, store), unregister: () => undefined }
      : registerChromeBroker(endpoint, database, store);
    entry = { store, registration };
    registrations.set(key, entry);
  }
  return { cdpBroker: entry.registration.broker };
}

/** Offline lab only: a synthetic database, never the operator's state root. */
export class LabAttachedChromeSession extends AttachedChromeSession {
  public constructor(
    url: string,
    port: number,
    evidence?: SurfaceEvidenceRecorder,
    options: AttachedChromeSessionOptions = {},
  ) {
    super(url, port, evidence, { ...brokerOptions(':memory:', port, true), ...options });
  }
}
