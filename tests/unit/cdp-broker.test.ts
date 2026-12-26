import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import type { CdpLease } from '../../apps/browser-worker/src/cdp-broker';
type Browser = CdpLease['browser'];
import { afterEach, expect, it, vi } from 'vitest';
import {
  CdpConnectionBroker,
  type BrokerScheduler,
} from '../../apps/browser-worker/src/cdp-broker';
import { registerChromeBroker } from '../../apps/browser-worker/src/chrome-composition';
import { SqliteStore } from '../../packages/persistence/src/index';
import { FakeClock } from '../helpers/runtime';
import { syntheticChromeVisibility } from '../helpers/chrome-visibility';

const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const close of cleanup.reverse()) close();
  cleanup.length = 0;
});
function setup() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'echoo-cdp-'));
  const clock = new FakeClock();
  const database = path.join(root, 'synthetic.sqlite');
  const first = new SqliteStore(database, clock);
  const second = new SqliteStore(database, clock);
  cleanup.push(() => {
    second.close();
    first.close();
    rmSync(root, { recursive: true, force: true });
  });
  const callbacks = new Set<() => void>();
  const scheduler: BrokerScheduler = {
    every(fn) {
      callbacks.add(fn);
      return () => callbacks.delete(fn);
    },
  };
  const browsers: Array<
    EventEmitter & { close: ReturnType<typeof vi.fn>; isConnected(): boolean }
  > = [];
  const connect = vi.fn(async () => {
    let connected = true;
    const browser = Object.assign(new EventEmitter(), {
      close: vi.fn(async () => {
        connected = false;
        browser.emit('disconnected');
      }),
      isConnected: () => connected,
    });
    browsers.push(browser);
    return browser as unknown as Browser;
  });
  const endpoint = 'http://127.0.0.1:9222';
  const a = new CdpConnectionBroker(
    endpoint,
    first,
    'process-A',
    100,
    scheduler,
    connect,
    syntheticChromeVisibility,
  );
  const b = new CdpConnectionBroker(
    endpoint,
    second,
    'process-B',
    100,
    scheduler,
    connect,
    syntheticChromeVisibility,
  );
  return { first, second, clock, callbacks, browsers, connect, endpoint, a, b, database };
}

it('broker_disconnects_only_after_last_lease', async () => {
  const h = setup();
  const [a, b] = await Promise.all([h.a.acquire(h.endpoint), h.a.acquire(h.endpoint)]);
  expect(h.connect).toHaveBeenCalledOnce();
  expect(a.browser).toBe(b.browser);
  await a.release();
  await a.release();
  expect(h.browsers[0]!.close).not.toHaveBeenCalled();
  h.a.heartbeat();
  await b.release();
  expect(h.browsers[0]!.close).toHaveBeenCalledOnce();
  expect(h.callbacks.size).toBe(0);
});

it('foreign_process_probe_cannot_attach_while_chrome_owned', async () => {
  const h = setup();
  const lane = h.a.retain()!;
  const connected = await h.a.acquire(h.endpoint);
  await expect(h.b.acquire(h.endpoint)).rejects.toThrow('CHROME_OWNER_BUSY');
  expect(h.connect).toHaveBeenCalledOnce();
  await connected.release();
  await lane.release();
  const transferred = await h.b.acquire(h.endpoint);
  expect(h.connect).toHaveBeenCalledTimes(2);
  await transferred.release();
});

it('probe_owner_prevents_live_cross_process_attach_race', async () => {
  const h = setup();
  const probe = await h.b.acquire(h.endpoint);
  expect(h.a.retain()).toBeNull();
  expect(h.connect).toHaveBeenCalledOnce();
  await probe.release();
  const live = h.a.retain()!;
  expect(live.ownership.epoch).toBe(2);
  const connection = await h.a.acquire(h.endpoint);
  await connection.release();
  await live.release();
});

it('owner_process_death_allows_fenced_reacquisition / fenced_old_owner_cannot_reconnect_after_transfer', async () => {
  const h = setup();
  const old = await h.a.acquire(h.endpoint);
  h.clock.advance(101);
  const next = await h.b.acquire(h.endpoint);
  expect(h.connect).toHaveBeenCalledTimes(2);
  await expect(h.a.acquire(h.endpoint)).rejects.toThrow('CHROME_OWNER_FENCED');
  expect(h.connect).toHaveBeenCalledTimes(2);
  expect(() => h.a.heartbeat()).toThrow('CHROME_OWNER_FENCED');
  await old.release();
  const sameOwner = h.b.retain()!;
  expect(sameOwner.ownership.epoch).toBe(2);
  await sameOwner.release();
  await next.release();
  const recovered = await h.a.acquire(h.endpoint);
  const recoveredOwner = h.a.retain()!;
  expect(recoveredOwner.ownership.epoch).toBe(3);
  await recoveredOwner.release();
  await recovered.release();
});

it.each(['same-process', 'successor-process'])(
  'fenced_broker_reacquires_new_epoch_only_after_drain: %s stale release',
  async (successor) => {
    const h = setup();
    const operation = h.a.retain()!;
    const e1 = operation.ownership;
    const old = await h.a.acquire(h.endpoint);
    h.clock.advance(101);
    expect(() => h.a.heartbeat()).toThrowError(
      expect.objectContaining({ code: 'CHROME_OWNER_FENCED' }),
    );
    expect(h.a.retain()).toBeNull();
    await old.release();
    expect(h.a.retain()).toBeNull(); // outer E1 reference is still alive
    await operation.release();
    const nextBroker = successor === 'same-process' ? h.a : h.b;
    const next = nextBroker.retain()!;
    const connection = await nextBroker.acquire(h.endpoint);
    expect(next.ownership.epoch).toBe(e1.epoch + 1);
    const db = new DatabaseSync(h.database);
    try {
      const before = db.prepare('SELECT * FROM chrome_attachment_owners').get();
      // A delayed E1 cleanup, even with the same process token, is fenced by its exact epoch.
      h.first.releaseChromeOwnership(e1);
      await operation.release();
      expect(db.prepare('SELECT * FROM chrome_attachment_owners').get()).toEqual(before);
      h.second.assertChromeOwnership(next.ownership);
      h.browsers[0]!.emit('disconnected'); // a late E1 connection event cannot invalidate E2
      const probe = await nextBroker.acquire(h.endpoint);
      await probe.release();
    } finally {
      db.close();
    }
    await connection.release();
    await next.release();
  },
);

it('ownership_release_failure_preserves_operation_result_and_expires_normally', async () => {
  const h = setup();
  const release = vi.spyOn(h.first, 'releaseChromeOwnership').mockImplementation(() => {
    throw new Error('synthetic cleanup write failure');
  });
  const probe = await h.a.acquire(h.endpoint);
  const result = await (async () => {
    try {
      return { ready: true };
    } finally {
      await probe.release();
    }
  })();
  expect(result).toEqual({ ready: true });
  expect(release).toHaveBeenCalledOnce();
  expect(h.a.retain()).toBeNull(); // durable row is still leased, no silent takeover
  release.mockRestore();
  h.clock.advance(101);
  const recovered = h.a.retain()!;
  expect(recovered.ownership.epoch).toBe(2);
  await recovered.release();
});

it('unexpected disconnect refuses new attachment until affected operations drain', async () => {
  const h = setup();
  const one = await h.a.acquire(h.endpoint);
  const two = await h.a.acquire(h.endpoint);
  h.browsers[0]!.emit('disconnected');
  await expect(h.a.acquire(h.endpoint)).rejects.toThrow('CHROME_OWNER_FENCED');
  expect(h.connect).toHaveBeenCalledOnce();
  await one.release();
  await two.release();
  const next = await h.a.acquire(h.endpoint);
  expect(h.connect).toHaveBeenCalledTimes(2);
  await next.release();
});

it('multiple runtimes share the process broker and refuse a second authoritative database', async () => {
  const h = setup();
  const first = registerChromeBroker(h.endpoint, h.database, h.first);
  const second = registerChromeBroker(h.endpoint, h.database, h.second);
  try {
    expect(first.broker).toBe(second.broker);
    expect(() => registerChromeBroker(h.endpoint, 'different.sqlite', h.first)).toThrow(
      'CHROME_AUTHORITY_DATABASE_MISMATCH',
    );
    const lease = first.broker.retain()!;
    first.unregister();
    second.broker.heartbeat();
    await lease.release();
  } finally {
    first.unregister();
    second.unregister();
  }
});

it('a waiting Prepare makes the paid poller yield, then reserves Chrome on its next try', async () => {
  const h = setup();
  const poll = h.a.retain()!;
  // Chrome busy: the first try only asks others to yield.
  expect(await h.a.reservePreparation()).toBeNull();
  expect(h.a.retain()).toBeNull();
  await poll.release();
  const reservation = await h.a.reservePreparation();
  expect(reservation).not.toBeNull();
  expect(h.a.retain()).toBeNull();
  await reservation!.releaseAcknowledged();
  expect(h.a.retain()).not.toBeNull();
});

it('the paid poller cannot join while a Prepare is still connecting (slow CDP, live 2026-11-13)', async () => {
  const h = setup();
  let finishConnect!: () => void;
  const slow = new Promise<void>((resolve) => {
    finishConnect = resolve;
  });
  const original = h.connect.getMockImplementation()!;
  h.connect.mockImplementationOnce(async (...args: unknown[]) => {
    await slow;
    return (original as (...a: unknown[]) => Promise<Browser>)(...args);
  });
  const reserving = h.a.reservePreparation();
  // The 1-second paid poll fires while the Prepare's CDP connect is still in flight.
  expect(h.a.retain()).toBeNull();
  finishConnect();
  const reservation = await reserving;
  expect(reservation).not.toBeNull();
  await reservation!.releaseAcknowledged();
});
