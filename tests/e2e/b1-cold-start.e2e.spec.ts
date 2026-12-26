import path from 'node:path';
import { chromium, expect, test } from '@playwright/test';
import { AttachedChromeSession } from '../../apps/browser-worker/src/attached-chrome-session';
import { resolveTarget, type DomProbe } from '../../apps/browser-worker/src/resolution';
import { GOOGLE_FLOW_EXPECTED_SUBMIT } from '../../apps/browser-worker/src/google-flow-surface';
import {
  LIVE_PROVIDER,
  LIVE_SURFACE,
  LIVE_TARGET_SUBMIT,
} from '../../packages/contracts/src/index';
import { LabCdpConnectionBroker } from '../helpers/chrome-broker';
import { BROWSER_LAB_PROJECT_ID, startBrowserLab } from '../helpers/browser-lab';
import { liveEngineTestKit } from '../helpers/live-engine';

const kit = liveEngineTestKit();
test.afterEach(() => kit.cleanup());

for (const shape of ['once', 'persistent', 'wrong-project'] as const) {
  test(`C cold composer ${shape}: at most one fresh owned navigation, no unsafe action`, async () => {
    process.env.PLAYWRIGHT_BROWSERS_PATH ??= path.resolve('.playwright-browsers');
    const h = kit.harness();
    const version = kit.promoteLiveSubmitLocator(h.store);
    const lab = await startBrowserLab({
      coldComposer: shape === 'persistent' ? 'persistent' : 'once',
    });
    lab.serveVariant('flow_compose_settings');
    const port = 40000 + Math.floor(Math.random() * 20000);
    const chrome = await chromium.launch({ args: [`--remote-debugging-port=${String(port)}`] });
    const endpoint = `http://127.0.0.1:${String(port)}`;
    const broker = new LabCdpConnectionBroker(endpoint, h.store);
    const observer = await broker.acquire(endpoint);
    const context = observer.browser.contexts()[0];
    if (!context) throw new Error('Lab context absent');
    await context.route('**/*', (route) =>
      new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort(),
    );
    await context.addInitScript(() => {
      const document = (
        globalThis as unknown as {
          document: { addEventListener(name: string, handler: () => void): void };
        }
      ).document;
      document.addEventListener('input', () => {
        void fetch('/lab-event', { method: 'POST', body: 'input_observed' });
      });
    });
    const operator = await context.newPage();
    await operator.goto(`${lab.origin}/compose?operator=1`);
    const operatorUrl = operator.url();
    const operatorContent = await operator.content();
    const projectUrl = `${lab.origin}/project/${BROWSER_LAB_PROJECT_ID}`;
    if (shape === 'wrong-project') {
      await context.route(projectUrl, (route) =>
        route.fulfill({
          status: 302,
          headers: { location: `${lab.origin}/project/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee` },
        }),
      );
    }
    let resolved = 0;
    let gate = 0;
    const session = new AttachedChromeSession(projectUrl, port, undefined, {
      cdpBroker: broker,
      surfaceReadyTimeoutMilliseconds: 400,
    });
    const resolveSubmit = async (probe: DomProbe) => {
      resolved++;
      return resolveTarget(
        {
          provider: LIVE_PROVIDER,
          surface: LIVE_SURFACE,
          targetKey: LIVE_TARGET_SUBMIT,
          version,
          rungs: h.store.locatorCandidateRungs(
            LIVE_PROVIDER,
            LIVE_SURFACE,
            LIVE_TARGET_SUBMIT,
            version,
          ),
          expected: GOOGLE_FLOW_EXPECTED_SUBMIT,
        },
        probe,
        8,
      );
    };
    try {
      const running = session.runGeneration({
        providerProject: { id: BROWSER_LAB_PROJECT_ID, url: projectUrl },
        prompt: 'Synthetic cold start control',
        settings: {
          mediaType: 'video',
          model: 'Veo 3.1 - Lite',
          aspectRatio: '16:9',
          resolution: '720p',
          duration: '8s',
          batchCount: 2,
        },
        references: [],
        onSurfaceReady: async () => undefined,
        resolveSubmit,
        beforeConsequentialAction: async () => {
          gate++;
          throw new Error('LAB_STOP_BEFORE_CREATE');
        },
        onConsequentialActionStarting: async () => {
          throw new Error('CREATE_MUST_NOT_RUN');
        },
        onProviderLifecycle: async () => undefined,
        onReconciliationObservation: async () => undefined,
      });
      if (shape === 'once') {
        await expect(running).rejects.toThrow('LAB_STOP_BEFORE_CREATE');
        expect(gate).toBe(1);
        expect(resolved).toBeGreaterThan(0);
        expect(lab.events).toContain('input_observed');
      } else {
        await expect(running).resolves.toMatchObject(
          shape === 'persistent'
            ? {
                kind: 'surface_changed',
                accepted: false,
                missingElementKey: 'flow.compose.settings:open_interaction_failed',
                settingsRefusal: { reason: 'open_interaction_failed', step: 'open' },
              }
            : { kind: 'project_context_mismatch', reason: 'different_project' },
        );
        expect(gate).toBe(0);
        expect(resolved).toBe(0);
        expect(lab.events).not.toContain('input_observed');
        expect(lab.events).not.toContain('settings_clicked');
      }
      expect(lab.events.filter((event) => event === 'cold_project_load')).toHaveLength(
        shape === 'wrong-project' ? 1 : 2,
      );
      expect(lab.submissions).toHaveLength(0);
      expect(lab.events).not.toContain('upload_received');
      expect(operator.url()).toBe(operatorUrl);
      expect(await operator.content()).toBe(operatorContent);
      expect(operator.isClosed()).toBe(false);
    } finally {
      await observer.release();
      await chrome.close();
      await lab.close();
    }
  });
}
