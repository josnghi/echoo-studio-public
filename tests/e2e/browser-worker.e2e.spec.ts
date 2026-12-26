import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { expect, test } from '@playwright/test';
import { EchooApplication } from '../../packages/application/src/index';
import { ManagedAssetStore } from '../../packages/asset-store/src/index';
import { REQUEST_SUCCEEDED } from '../../packages/contracts/src/index';
import { SqliteStore } from '../../packages/persistence/src/index';
import { kocFixture } from '../../packages/testkit/src/index';
import { BrowserWorker } from '../../apps/browser-worker/src/worker';
import { lazyBrowserSession } from '../../apps/browser-worker/src/composition';
import { BROWSER_LAB_PROJECT_ID, startBrowserLab } from '../helpers/browser-lab';
import { promoteFixtureSubmitLocator } from '../helpers/locator-fixtures';

/**
 * M03D. The real browser, driven by the real worker, against the real fixture.
 *
 * The integration suite proves the durable machinery orders its writes correctly. This proves the
 * thing that suite deliberately does not: that a genuine Chromium, started by the production
 * session binding, reaches the fixture and reaches nothing else.
 *
 * ## The trap
 *
 * A second loopback server on its own ephemeral port. It is a legitimate origin in every respect —
 * same host, reachable, serving content — and differs from the fixture only in being somewhere
 * else. That is the point: "blocked from the internet" is easy to fake by checking the hostname is
 * `127.0.0.1`, and such a check would let this trap through. Egress isolation here means *the exact
 * fixture origin and nothing else*, and the trap is what makes that claim falsifiable without
 * depending on the public internet being reachable from wherever this runs.
 */
test.describe('offline browser worker', () => {
  test('drives the fixture, reaches nothing else, and settles the durable record', async () => {
    let trapRequests = 0;
    const trap = createServer((_request, response) => {
      trapRequests += 1;
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end('<!doctype html><title>trap</title><p>should never be reached</p>');
    });
    await new Promise<void>((resolve) => {
      trap.listen(0, '127.0.0.1', resolve);
    });
    const trapOrigin = `http://127.0.0.1:${String((trap.address() as AddressInfo).port)}`;

    // The compose page actively tries to reach the trap the moment it loads, by `fetch` and by an
    // image load. Without this the worker's own interaction never wants to go anywhere, so
    // deleting the blocker would break nothing here and the assertion below would be decoration.
    const lab = await startBrowserLab({ beaconOrigin: trapOrigin });

    const root = mkdtempSync(path.join(tmpdir(), 'echoo-browser-e2e-'));
    const store = new SqliteStore(path.join(root, 'echoo.sqlite'));
    try {
      // Since M03E the worker refuses to act without a verified locator, so the trusted one is
      // established the only way there is: regression evidence, then promotion.
      promoteFixtureSubmitLocator(store);
      const application = new EchooApplication(store);
      const project = await application.projectsCreate('Browser worker E2E');
      const job = await application.fakeJobsEnqueue(kocFixture(project.id));

      // M03G: driven through the composition the control plane uses, so the deferred import of
      // the browser library is exercised by a test that actually starts a browser. A lazy binding
      // nothing ever resolves would look fine until the first time someone enabled the worker.
      const session = lazyBrowserSession(lab.origin);
      const worker = new BrowserWorker(
        store,
        new ManagedAssetStore(path.join(root, 'assets')),
        session,
        { owner: 'browser-worker-e2e', leaseMilliseconds: 60_000 },
      );

      await worker.processOne();

      // The durable record: the whole point is that none of this changed because the outside
      // thing became real.
      expect(store.getJob(job.id)?.state).toBe('succeeded');
      expect(store.checkpointPhases(job.id)).toEqual([
        'prepared',
        'before_external',
        'before_external',
        'progress',
        'external_side_effect_started',
      ]);
      const ledger = store.requestLedgerForTesting(job.id);
      expect(ledger).toHaveLength(1);
      expect(ledger[0]?.state).toBe(REQUEST_SUCCEEDED);

      // A real browser really submitted to the fixture.
      expect(session.launches).toBe(1);
      expect(lab.submissions).toHaveLength(1);
      expect(lab.submissions[0]?.prompt).toBe(store.getJob(job.id)?.inputHash);

      // And reached nowhere else, though the page it loaded tried twice. The trap is a perfectly
      // good loopback origin that simply is not the fixture, and it saw nothing.
      expect(trapRequests, 'the trap origin must receive zero requests').toBe(0);
    } finally {
      store.close();
      await lab.close();
      await new Promise<void>((resolve) => {
        trap.close(() => {
          resolve();
        });
      });
      rmSync(root, { recursive: true, force: true });
    }
  });

  /**
   * The blocker, examined directly.
   *
   * The test above proves the worker's own interaction never wandered. This proves the control is
   * real rather than incidental: the same session configuration is pointed at a page that actively
   * tries to fetch the trap, and the fetch fails. The positive control immediately beside it —
   * the same fetch against the fixture origin — succeeds, so the failure is the blocker and not a
   * broken fixture or a browser that cannot reach loopback at all.
   */
  test('blocks every origin except the fixture, and permits the fixture', async ({ browser }) => {
    const lab = await startBrowserLab();
    let trapRequests = 0;
    const trap = createServer((_request, response) => {
      trapRequests += 1;
      response.writeHead(200, { 'content-type': 'text/plain' });
      response.end('reached');
    });
    await new Promise<void>((resolve) => {
      trap.listen(0, '127.0.0.1', resolve);
    });
    const trapOrigin = `http://127.0.0.1:${String((trap.address() as AddressInfo).port)}`;

    const context = await browser.newContext();
    try {
      // Exactly the rule the Playwright session installs.
      await context.route('**/*', async (route) => {
        const target = new URL(route.request().url());
        if (target.origin !== lab.origin) {
          await route.abort('blockedbyclient');
          return;
        }
        await route.continue();
      });

      const page = await context.newPage();
      await page.goto(`${lab.origin}/project/${BROWSER_LAB_PROJECT_ID}`, {
        waitUntil: 'domcontentloaded',
      });

      const reach = async (origin: string): Promise<string> =>
        page.evaluate(
          async (target: string) =>
            fetch(target, { method: 'GET' }).then(
              () => 'reached',
              () => 'blocked',
            ),
          origin,
        );

      // Negative: a legitimate loopback origin that is not the fixture.
      expect(await reach(trapOrigin), 'the trap origin must be unreachable').toBe('blocked');
      expect(trapRequests, 'and must have received nothing').toBe(0);

      // Positive control: the fixture itself is reachable, so the block above is the rule firing
      // and not the browser being unable to reach loopback at all.
      expect(await reach(`${lab.origin}/project/${BROWSER_LAB_PROJECT_ID}`)).toBe('reached');
      expect(lab.requestCount).toBeGreaterThan(1);

      // A public origin fails too. Asserted after the loopback pair so that a machine with no
      // internet cannot make this test look meaningful on its own.
      expect(await reach('https://example.com/'), 'public egress must be blocked').toBe('blocked');
    } finally {
      await context.close();
      await lab.close();
      await new Promise<void>((resolve) => {
        trap.close(() => {
          resolve();
        });
      });
    }
  });
});
