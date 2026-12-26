import { randomUUID } from 'node:crypto';
import type { Browser } from '@playwright/test';
import { verifyChromeVisibility } from './chrome-visibility';
import type {
  ChromeOwnership,
  ChromeOwnershipPort,
} from '../../../packages/contracts/src/chrome-ownership';

// Process identity, shared by every runtime and diagnostic composition in this process.
export const chromeOwnerProcess = `chrome-${String(process.pid)}-${randomUUID()}`;

export type CdpLease = { browser: Browser; release(): Promise<void> };
export type CdpConnectionPort = { acquire(endpoint: string): Promise<CdpLease> };
export type ChromeOperationLease = { ownership: ChromeOwnership; release(): Promise<void> };
export type ChromeReleaseAuthority = ChromeOwnershipPort & {
  releaseChromeOwnershipConfirmed?(ownership: ChromeOwnership): boolean;
  /** System switch (046): when true the headed/visible-window guard is skipped. */
  allowHeadlessChrome?(): boolean;
};
export type PreparationChromeReservation = {
  browser: Browser;
  ownership: ChromeOwnership;
  releaseAcknowledged(): Promise<boolean>;
};
/** How long other Chrome users yield to a waiting Prepare. */
export const PREPARATION_PRIORITY_MS = 15_000;
export type BrokerScheduler = { every(callback: () => void, milliseconds: number): () => void };
const scheduler: BrokerScheduler = {
  every(callback, milliseconds) {
    const timer = setInterval(callback, milliseconds);
    timer.unref();
    return () => clearInterval(timer);
  },
};

/** One infrastructure owner, one connection, independent pages and session state. */
export class CdpConnectionBroker implements CdpConnectionPort {
  private ownership: ChromeOwnership | undefined;
  private connection: Promise<Browser> | undefined;
  private browser: Browser | undefined;
  private references = 0;
  private disconnected = false;
  private fenced = false;
  private closing = false;
  private stopHeartbeat: (() => void) | undefined;
  private preparationExclusive = false;
  /** While a Prepare waits, other retains yield so it is not starved by the paid poller. */
  private preparationWaitingUntil = 0;
  private preparationReserving = false;
  private acknowledgedRelease: ChromeOwnership | undefined;

  public constructor(
    public readonly endpoint: string,
    private readonly authority: ChromeReleaseAuthority,
    public readonly owner = chromeOwnerProcess,
    private readonly leaseMilliseconds = 30_000,
    private readonly heartbeatScheduler = scheduler,
    private readonly connect: (endpoint: string) => Promise<Browser> = async (endpoint) => {
      const { chromium } = await import('@playwright/test');
      return chromium.connectOverCDP(endpoint);
    },
    private readonly inspectBrowser: (browser: Browser) => Promise<void> = verifyChromeVisibility,
  ) {}

  /** Retain infrastructure authority without connecting; verify Chrome before DB claim. */
  public retain(forPreparation = false): ChromeOperationLease | null {
    if (this.fenced || this.closing || this.disconnected || this.preparationExclusive) return null;
    // While a Prepare is connecting, only that Prepare may join: on a loaded machine the CDP connect
    // outlasts the 1-second paid poll, which joined every time and starved the Prepare (live
    // 2026-11-13). Before it connects, the waiting window keeps the poll away.
    if (this.preparationReserving ? !forPreparation : Date.now() < this.preparationWaitingUntil)
      return null;
    if (this.ownership) {
      try {
        this.authority.assertChromeOwnership(this.ownership);
      } catch {
        this.fence();
        return null;
      }
    } else {
      const ownership = this.authority.acquireChromeOwnership(
        this.endpoint,
        this.owner,
        this.leaseMilliseconds,
      );
      if (!ownership) return null;
      this.ownership = ownership;
      this.stopHeartbeat = this.heartbeatScheduler.every(
        () => {
          try {
            this.heartbeat();
          } catch {
            /* fence() closes admission; jobs retain their own facts. */
          }
        },
        Math.max(1, Math.floor(this.leaseMilliseconds / 3)),
      );
    }
    this.references++;
    const ownership = this.ownership;
    let released = false;
    return {
      ownership,
      release: async () => {
        if (released) return;
        released = true;
        this.references--;
        if (this.references === 0) await this.disconnect();
      },
    };
  }

  public heartbeat(): void {
    if (!this.ownership || this.fenced) throw new Error('CHROME_OWNER_FENCED');
    try {
      this.authority.heartbeatChromeOwnership(this.ownership, this.leaseMilliseconds);
    } catch (error) {
      this.fence();
      throw error;
    }
  }

  private referenceCount(): number {
    return this.references;
  }

  /** Same broker/epoch. Metadata is verified before admission; no tab is created here. */
  public async reservePreparation(): Promise<PreparationChromeReservation | null> {
    // Ask the paid poller to yield for a moment (production mode: a waiting Prepare got starved by
    // the 1-second poll that retains Chrome on every pass). Bounded so a dead Prepare never blocks.
    this.preparationWaitingUntil = Date.now() + PREPARATION_PRIORITY_MS;
    if (this.references !== 0 || this.preparationExclusive) return null;
    this.preparationReserving = true;
    let lease: CdpLease;
    try {
      lease = await this.acquire(this.endpoint, true);
    } finally {
      this.preparationReserving = false;
    }
    this.preparationWaitingUntil = 0;
    // Read again after the await: another retain may have joined while CDP connected.
    if (this.referenceCount() !== 1 || !this.ownership) {
      await lease.release();
      return null;
    }
    this.preparationExclusive = true;
    const ownership = this.ownership;
    let released = false;
    return {
      browser: lease.browser,
      ownership,
      releaseAcknowledged: async () => {
        if (!released) {
          released = true;
          await lease.release();
        }
        return (
          this.acknowledgedRelease?.resourceId === ownership.resourceId &&
          this.acknowledgedRelease.owner === ownership.owner &&
          this.acknowledgedRelease.epoch === ownership.epoch
        );
      },
    };
  }

  public async acquire(endpoint: string, forPreparation = false): Promise<CdpLease> {
    if (endpoint !== this.endpoint) throw new Error('CHROME_RESOURCE_MISMATCH');
    const operation = this.retain(forPreparation);
    if (!operation)
      throw new Error(
        this.fenced || this.closing || this.disconnected
          ? 'CHROME_OWNER_FENCED'
          : 'CHROME_OWNER_BUSY',
      );
    try {
      // Checked on every acquisition, including cached-connection users.
      this.authority.assertChromeOwnership(operation.ownership);
      this.connection ??= this.connect(endpoint).then((browser) => {
        this.browser = browser;
        browser.on('disconnected', () => {
          if (this.browser === browser) this.disconnected = true;
        });
        return browser;
      });
      const browser = await this.connection;
      // A connect can span expiry/transfer; it never grants renewed authority implicitly.
      this.authority.assertChromeOwnership(operation.ownership);
      if (this.fenced || this.disconnected || !browser.isConnected())
        throw new Error('CHROME_CONNECTION_LOST');
      if (!this.authority.allowHeadlessChrome?.()) await this.inspectBrowser(browser);
      // Metadata inspection can span expiry/fencing too; a positive observation grants no authority.
      this.authority.assertChromeOwnership(operation.ownership);
      if (this.fenced || this.disconnected || !browser.isConnected())
        throw new Error('CHROME_CONNECTION_LOST');
      return { browser, release: () => operation.release() };
    } catch (error) {
      await operation.release();
      throw error;
    }
  }

  private fence(): void {
    this.fenced = true;
    this.stopHeartbeat?.();
    this.stopHeartbeat = undefined;
    // Abandon only this connection. Do not interpret or settle any job here.
    void this.browser?.close().catch(() => undefined);
  }

  private async disconnect(): Promise<void> {
    this.closing = true;
    const ownership = this.ownership;
    this.stopHeartbeat?.();
    this.stopHeartbeat = undefined;
    try {
      if (this.connection) {
        const browser = await this.connection.catch(() => undefined);
        await browser?.close().catch(() => undefined);
      }
    } finally {
      try {
        if (ownership) {
          if (this.preparationExclusive && this.authority.releaseChromeOwnershipConfirmed) {
            if (this.authority.releaseChromeOwnershipConfirmed(ownership))
              this.acknowledgedRelease = ownership;
          } else this.authority.releaseChromeOwnership(ownership);
        }
      } catch {
        // Best-effort cleanup only. The durable lease expires through normal recovery.
      }
      this.ownership = undefined;
      this.connection = undefined;
      this.browser = undefined;
      this.disconnected = false;
      // Only after every reference from this epoch has drained. A later retain must acquire
      // authoritative ownership again; it cannot resurrect the old token/epoch locally.
      this.fenced = false;
      this.closing = false;
      this.preparationExclusive = false;
    }
  }
}
