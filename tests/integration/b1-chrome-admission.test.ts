import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CdpConnectionBroker, type CdpLease } from '../../apps/browser-worker/src/cdp-broker';
import { verifyChromeVisibility } from '../../apps/browser-worker/src/chrome-visibility';
import { liveEngineTestKit } from '../helpers/live-engine';
import { killMatrixSession } from '../helpers/live-kill-session';

const kit = liveEngineTestKit();
afterEach(() => {
  vi.useRealTimers();
  kit.cleanup();
});

function browserFixture(shape: 'visible' | 'headless' | 'none' | 'minimized' | 'unreadable') {
  let connected = true;
  const send = vi.fn(async (method: string) => {
    if (shape === 'unreadable') throw new Error('synthetic unavailable metadata');
    if (method === 'Browser.getVersion')
      return {
        product: 'Chrome/140.0.0.0',
        userAgent: shape === 'headless' ? 'HeadlessChrome' : 'Chrome',
      };
    if (method === 'Target.getTargets')
      return {
        targetInfos: shape === 'none' ? [] : [{ targetId: 'fake-target', type: 'page' }],
      };
    if (method === 'Browser.getWindowForTarget')
      return {
        windowId: 1,
        bounds: {
          windowState: shape === 'minimized' ? 'minimized' : 'normal',
          width: 800,
          height: 600,
        },
      };
    throw new Error('UNEXPECTED_CDP_METHOD');
  });
  const detach = vi.fn(async () => undefined);
  const contexts = vi.fn(() => {
    throw new Error('No tab API may run during admission');
  });
  const browser = {
    on: vi.fn(),
    isConnected: () => connected,
    close: vi.fn(async () => {
      connected = false;
    }),
    contexts,
    newBrowserCDPSession: vi.fn(async () => ({ send, detach })),
  } as unknown as CdpLease['browser'];
  return { browser, send, detach, contexts };
}

describe('C-a default metadata guard before WorkerLease / any tab', () => {
  it.each(['headless', 'none', 'unreadable'] as const)(
    '%s refuses without any job mutation, claim, session or tab access',
    async (shape) => {
      const h = kit.harness();
      const j = await kit.liveJob(h, 'Guard refusal', { authorizedCreditBudget: 10 });
      const original = h.store.getJob(j.job.id);
      const events = h.store.listJobEvents(j.job.id);
      const claim = vi.spyOn(h.store, 'claimNext');
      const recover = vi.spyOn(h.store, 'recoverExpired');
      const deadlines = vi.spyOn(h.store, 'enforceDeadlines');
      const approvals = vi.spyOn(h.store, 'expireOverdueApprovals');
      const resource = browserFixture(shape);
      const broker = new CdpConnectionBroker(
        'http://127.0.0.1:49223',
        h.store,
        'guard-worker',
        30_000,
        { every: () => () => undefined },
        async () => resource.browser,
      );
      const session = killMatrixSession(path.join(h.root, 'fake-submissions.txt'));
      await expect(
        kit.liveWorkerFor(h, session, undefined, broker).processOne(),
      ).rejects.toMatchObject({ code: 'CHROME_NOT_ECHOO_OWNED' });
      expect(claim).not.toHaveBeenCalled();
      expect(recover).not.toHaveBeenCalled();
      expect(deadlines).not.toHaveBeenCalled();
      expect(approvals).not.toHaveBeenCalled();
      expect(h.store.getJob(j.job.id)).toEqual(original);
      expect(h.store.listJobEvents(j.job.id)).toEqual(events);
      expect(h.store.lease(j.job.id)).toBeNull();
      expect(h.store.getProviderExecution(j.job.id)).toBeNull();
      expect(session.launches).toBe(0);
      expect(resource.contexts).not.toHaveBeenCalled();
      expect(
        resource.send.mock.calls
          .map(([method]) => method)
          .every((method) =>
            ['Browser.getVersion', 'Target.getTargets', 'Browser.getWindowForTarget'].includes(
              method,
            ),
          ),
      ).toBe(true);
      expect(resource.detach).toHaveBeenCalledOnce();
    },
  );

  it.each(['visible', 'minimized'] as const)(
    'a %s headed Chrome passes the default guard, then the same approved fake job completes once',
    async (shape) => {
      const h = kit.harness();
      kit.promoteLiveSubmitLocator(h.store);
      const j = await kit.liveJob(h, 'Visible Chrome', { authorizedCreditBudget: 10 });
      const resource = browserFixture(shape);
      const claim = vi.spyOn(h.store, 'claimNext');
      const broker = new CdpConnectionBroker(
        'http://127.0.0.1:49223',
        h.store,
        'guard-worker',
        30_000,
        { every: () => () => undefined },
        async () => resource.browser,
      );
      const session = killMatrixSession(path.join(h.root, 'fake-submissions.txt'));
      expect(await kit.liveWorkerFor(h, session, undefined, broker).processOne()).toBe(true);
      const claimedAt = claim.mock.invocationCallOrder[0];
      if (claimedAt === undefined) throw new Error('Visible Chrome must reach claim');
      expect(resource.send.mock.invocationCallOrder[0]).toBeLessThan(claimedAt);
      expect(h.store.getJob(j.job.id)?.state).toBe('succeeded');
      expect(h.store.listProviderResults(j.job.id)).toHaveLength(1);
      expect(session.launches).toBe(1);
      expect(resource.contexts).not.toHaveBeenCalled();
    },
  );

  it('a stalled metadata command refuses within its bound, without any page API', async () => {
    vi.useFakeTimers();
    const resource = browserFixture('visible');
    resource.send.mockImplementation(() => new Promise<never>(() => undefined));
    const checked = expect(verifyChromeVisibility(resource.browser)).rejects.toMatchObject({
      code: 'CHROME_NOT_ECHOO_OWNED',
      reason: 'metadata_unavailable',
    });
    await vi.advanceTimersByTimeAsync(3001);
    await checked;
    expect(resource.contexts).not.toHaveBeenCalled();
  });
});

describe('Production mode: system switch for a headless Chrome', () => {
  it('a headless Chrome is admitted only while the system switch is on', async () => {
    const h = kit.harness();
    kit.promoteLiveSubmitLocator(h.store);
    const j = await kit.liveJob(h, 'Headless allowed', { authorizedCreditBudget: 10 });
    const current = h.store.getSystemSettings();
    h.store.setSystemSettings(
      {
        providerLibraryReconEnabled: current.providerLibraryReconEnabled,
        maxConcurrentJobs: current.maxConcurrentJobs,
        maxInFlightCredits: current.maxInFlightCredits,
        liveLaunchStaggerMs: current.liveLaunchStaggerMs,
        defaultMediaOutputParent: current.defaultMediaOutputParent,
        allowHeadlessChrome: true,
        expectedRevision: current.revision,
      },
      'corr_headless_on',
    );
    expect(h.store.getSystemSettings().allowHeadlessChrome).toBe(true);
    const resource = browserFixture('headless');
    const broker = new CdpConnectionBroker(
      'http://127.0.0.1:49223',
      h.store,
      'guard-worker',
      30_000,
      { every: () => () => undefined },
      async () => resource.browser,
    );
    const session = killMatrixSession(path.join(h.root, 'fake-submissions.txt'));
    expect(await kit.liveWorkerFor(h, session, undefined, broker).processOne()).toBe(true);
    expect(h.store.getJob(j.job.id)?.state).toBe('succeeded');
    // A complete write without the switch keeps it as stored.
    const after = h.store.getSystemSettings();
    h.store.setSystemSettings(
      {
        providerLibraryReconEnabled: after.providerLibraryReconEnabled,
        maxConcurrentJobs: after.maxConcurrentJobs,
        maxInFlightCredits: after.maxInFlightCredits,
        liveLaunchStaggerMs: after.liveLaunchStaggerMs,
        defaultMediaOutputParent: after.defaultMediaOutputParent,
        expectedRevision: after.revision,
      },
      'corr_headless_kept',
    );
    expect(h.store.getSystemSettings().allowHeadlessChrome).toBe(true);
  });
});
