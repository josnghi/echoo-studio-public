import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { LabCdpConnectionBroker as CdpConnectionBroker } from '../helpers/chrome-broker';
import { SqliteStore } from '../../packages/persistence/src/index';
import { startBrowserLab, FIXTURE_MEDIA_BYTES } from '../helpers/browser-lab';

function barrier() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

test('probe_attach_detach_during_download_does_not_cancel', async () => {
  process.env.PLAYWRIGHT_BROWSERS_PATH ??= path.resolve('.playwright-browsers');
  const { chromium } = await import('@playwright/test');
  const entered = barrier();
  const finish = barrier();
  const lab = await startBrowserLab({
    downloadBodyBarrier: async () => {
      entered.release();
      await finish.promise;
    },
  });
  const root = mkdtempSync(path.join(os.tmpdir(), 'echoo-download-'));
  const store = new SqliteStore(path.join(root, 'synthetic.sqlite'));
  const port = 40000 + Math.floor(Math.random() * 20000);
  const chrome = await chromium.launch({ args: [`--remote-debugging-port=${port}`] });
  const endpoint = `http://127.0.0.1:${port}`;
  const broker = new CdpConnectionBroker(endpoint, store);
  const lane = await broker.acquire(endpoint);
  try {
    const context = lane.browser.contexts()[0]!;
    await context.route('**/*', (route) =>
      new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort(),
    );
    const page = await context.newPage();
    await page.setContent(`<a href="${lab.origin}/media.mp4?download=1" download>Download</a>`);
    const pending = page.waitForEvent('download');
    await page.getByText('Download', { exact: true }).click();
    await entered.promise;
    const download = await pending;
    let consumed = false;
    const bytes = (async () => {
      const stream = await download.createReadStream();
      const parts: Buffer[] = [];
      for await (const part of stream) parts.push(Buffer.from(part as Uint8Array));
      consumed = true;
      return Buffer.concat(parts);
    })();
    const probe = await broker.acquire(endpoint);
    const probePage = await probe.browser.contexts()[0]!.newPage();
    await probePage.goto(lab.origin);
    await probePage.close();
    await probe.release();
    expect(consumed).toBe(false);
    expect(lane.browser.isConnected()).toBe(true);
    finish.release();
    expect(await bytes).toEqual(FIXTURE_MEDIA_BYTES);
    expect(await download.failure()).toBeNull();
    await page.close();
  } finally {
    finish.release();
    await lane.release();
    await chrome.close();
    await lab.close();
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});
