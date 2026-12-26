import { verifyChromeVisibility } from '../../apps/browser-worker/src/chrome-visibility';
import type { CdpLease } from '../../apps/browser-worker/src/cdp-broker';

/** Explicit positive CDP fixture for tests of later Flow/lease guards. No socket exists here. */
export async function syntheticChromeVisibility(): Promise<void> {
  await verifyChromeVisibility({
    newBrowserCDPSession: async () => ({
      send: async (method: string) => {
        if (method === 'Browser.getVersion')
          return { product: 'Chrome/140.0.0.0', userAgent: 'Chrome' };
        if (method === 'Target.getTargets')
          return { targetInfos: [{ type: 'page', targetId: 'fixture' }] };
        if (method === 'Browser.getWindowForTarget')
          return { windowId: 1, bounds: { windowState: 'normal', width: 800, height: 600 } };
        throw new Error('UNEXPECTED_METADATA_METHOD');
      },
      detach: async () => undefined,
    }),
  } as unknown as CdpLease['browser']);
}

export function syntheticChromeConnection(): CdpLease['browser'] {
  return {
    on: () => undefined,
    isConnected: () => true,
    close: async () => undefined,
  } as unknown as CdpLease['browser'];
}
