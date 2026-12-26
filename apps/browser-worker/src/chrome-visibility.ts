import type { CdpLease } from './cdp-broker';

type Browser = CdpLease['browser'];

export class ChromeVisibilityError extends Error {
  public readonly code = 'CHROME_NOT_ECHOO_OWNED';
  public constructor(
    public readonly reason:
      'headless' | 'not_chrome' | 'no_visible_window' | 'metadata_unavailable',
  ) {
    super(`CHROME_NOT_ECHOO_OWNED:${reason}`);
    this.name = 'ChromeVisibilityError';
  }
}

/** Read-only browser metadata. The configured port is the PO's ownership declaration,
 * not an attestation of the profile directory or of an account. No page API is used. */
export async function verifyChromeVisibility(browser: Browser): Promise<void> {
  const deadline = Date.now() + 3000;
  const bounded = <T>(operation: () => Promise<T>): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new ChromeVisibilityError('metadata_unavailable')),
        Math.max(0, deadline - Date.now()),
      );
      void operation().then(
        (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        () => {
          clearTimeout(timer);
          reject(new ChromeVisibilityError('metadata_unavailable'));
        },
      );
    });
  const session = await bounded(() => browser.newBrowserCDPSession());
  try {
    const version = await bounded(() => session.send('Browser.getVersion'));
    if (/headless/iu.test(version.product) || /headless/iu.test(version.userAgent))
      throw new ChromeVisibilityError('headless');
    if (!/^Chrome\/[\d.]+$/u.test(version.product)) throw new ChromeVisibilityError('not_chrome');
    const { targetInfos } = await bounded(() => session.send('Target.getTargets'));
    // Project only IDs/types. Never read URLs, titles, account content, cookies or command lines.
    const pages = targetInfos.filter((target) => target.type === 'page').slice(0, 64);
    for (const target of pages) {
      const window = await bounded(() =>
        session.send('Browser.getWindowForTarget', { targetId: target.targetId }),
      );
      const bounds = window.bounds;
      if (
        Number.isInteger(window.windowId) &&
        // A window minimized to the taskbar is still the operator's real, headed Chrome
        // (production mode, PO 2026-11-12); only headless or windowless Chrome is refused.
        ['normal', 'maximized', 'fullscreen', 'minimized'].includes(bounds.windowState ?? '') &&
        typeof bounds.width === 'number' &&
        bounds.width > 0 &&
        typeof bounds.height === 'number' &&
        bounds.height > 0
      )
        return;
    }
    throw new ChromeVisibilityError('no_visible_window');
  } catch (error) {
    if (error instanceof ChromeVisibilityError) throw error;
    throw new ChromeVisibilityError('metadata_unavailable');
  } finally {
    await bounded(() => session.detach()).catch(() => undefined);
  }
}
