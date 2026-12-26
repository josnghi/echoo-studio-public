import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test, chromium } from '@playwright/test';
import { LabCdpConnectionBroker as CdpConnectionBroker } from '../helpers/chrome-broker';
import { AttachedChromeSession } from '../../apps/browser-worker/src/attached-chrome-session';
import { SqliteStore } from '../../packages/persistence/src/index';
import { startBrowserLab } from '../helpers/browser-lab';

test('probe_result_survives_lease_release_error_without_hiding_operation_errors', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'echoo-cleanup-'));
  const store = new SqliteStore(path.join(root, 'synthetic.sqlite'));
  const lab = await startBrowserLab();
  lab.serveVariant('flow_compose_settings');
  const port = 40000 + Math.floor(Math.random() * 20000);
  const chrome = await chromium.launch({ args: [`--remote-debugging-port=${String(port)}`] });
  const endpoint = `http://127.0.0.1:${String(port)}`;
  const broker = new CdpConnectionBroker(endpoint, store);
  const observer = await broker.acquire(endpoint);
  let releases = 0;
  try {
    // This probe expects a descendant icon, whereas the generic settings fixture uses plain text.
    await observer.browser.contexts()[0]!.addInitScript({
      content: `document.addEventListener('DOMContentLoaded', () => {
        const submit = document.getElementById('submit');
        if (submit) submit.innerHTML = '<span>arrow_forward</span>Create';
      });`,
    });
    await observer.browser
      .contexts()[0]!
      .route('**/*', (route) =>
        new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort(),
      );
    const url = `${lab.origin}/project/12345678-1234-4234-8234-123456789abc`;
    const control = new AttachedChromeSession(url, port, undefined, { cdpBroker: broker });
    const expected = await control.observeSubmitIconReadOnly();
    const session = new AttachedChromeSession(url, port, undefined, {
      cdpBroker: {
        acquire: async (resource) => {
          const lease = await broker.acquire(resource);
          return {
            browser: lease.browser,
            release: async () => {
              await lease.release();
              releases++;
              throw new Error('synthetic release failure');
            },
          };
        },
      },
    });
    expect(await session.observeSubmitIconReadOnly()).toEqual(expected);
    expect(expected.unique).toBe(true);
    expect(releases).toBe(1);
    // Browser-operation failure remains visible even when its final cleanup also throws.
    lab.serveVariant('flow_prompt_absent');
    const broken = new AttachedChromeSession(url, port, undefined, {
      surfaceReadyTimeoutMilliseconds: 0,
      cdpBroker: {
        acquire: async (resource) => {
          const lease = await broker.acquire(resource);
          return {
            browser: lease.browser,
            release: async () => {
              await lease.release();
              throw new Error('synthetic release failure');
            },
          };
        },
      },
    });
    await expect(broken.observeSubmitIconReadOnly()).rejects.toThrow(
      'ZERO_COST_SMOKE_PROMPT_NOT_FOUND',
    );
  } finally {
    await observer.release();
    await chrome.close();
    await lab.close();
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});
