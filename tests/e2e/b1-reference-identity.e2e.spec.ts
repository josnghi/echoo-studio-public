import path from 'node:path';
import { createHash } from 'node:crypto';
import { chromium, expect, test, type Page } from '@playwright/test';
import type { GoogleFlowResultInventory } from '../../apps/browser-worker/src/google-flow-reconciliation';
import {
  AttachedChromeSession,
  providerMediaIdentity,
} from '../../apps/browser-worker/src/attached-chrome-session';
import { resolveTarget } from '../../apps/browser-worker/src/resolution';
import { GOOGLE_FLOW_EXPECTED_SUBMIT } from '../../apps/browser-worker/src/google-flow-surface';
import {
  LIVE_PROVIDER,
  LIVE_SURFACE,
  LIVE_TARGET_SUBMIT,
} from '../../packages/contracts/src/index';
import { LabCdpConnectionBroker } from '../helpers/chrome-broker';
import { startBrowserLab, BROWSER_LAB_PROJECT_ID } from '../helpers/browser-lab';
import { liveEngineTestKit } from '../helpers/live-engine';

const kit = liveEngineTestKit();
test.afterEach(() => kit.cleanup());

for (const shape of ['image', 'video', 'untyped', 'ambiguous', 'changed'] as const) {
  test(`D canonical reference ${shape}: typed identity remains bound before Create`, async () => {
    process.env.PLAYWRIGHT_BROWSERS_PATH ??= path.resolve('.playwright-browsers');
    const h = kit.harness();
    const version = kit.promoteLiveSubmitLocator(h.store);
    const lab = await startBrowserLab({
      canonicalReferenceGrid: shape === 'changed' ? 'image' : shape,
    });
    lab.serveVariant('flow_compose_settings_empty_library');
    const port = 40000 + Math.floor(Math.random() * 20000);
    const chrome = await chromium.launch({ args: [`--remote-debugging-port=${String(port)}`] });
    const endpoint = `http://127.0.0.1:${String(port)}`;
    const broker = new LabCdpConnectionBroker(endpoint, h.store);
    const observer = await broker.acquire(endpoint);
    const context = observer.browser.contexts()[0];
    if (!context) throw new Error('Missing lab context');
    await context.route('**/*', (route) =>
      new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort(),
    );
    const ownedPage = context.waitForEvent('page');
    const projectUrl = `${lab.origin}/project/${BROWSER_LAB_PROJECT_ID}`;
    const session = new AttachedChromeSession(projectUrl, port, undefined, { cdpBroker: broker });
    const bytes = Buffer.from('89504e470d0a1a0a', 'hex');
    const steps: string[] = [];
    let atLastGate = false;
    try {
      const outcome = await session
        .runGeneration({
          providerProject: { id: BROWSER_LAB_PROJECT_ID, url: projectUrl },
          prompt: 'Synthetic typed reference',
          settings: {
            mediaType: 'video',
            model: 'Veo 3.1 - Lite',
            aspectRatio: '16:9',
            resolution: '720p',
            duration: '8s',
            batchCount: 2,
          },
          references: [
            {
              intent: {
                kind: 'local_managed_asset',
                referenceId: 'synthetic_reference',
                referenceRevision: 1,
                sha256: createHash('sha256').update(bytes).digest('hex'),
                mediaType: 'image',
                role: 'reference',
              },
              file: { name: 'reference.png', mimeType: 'image/png', buffer: bytes },
            },
          ],
          onSurfaceReady: async () => undefined,
          resolveSubmit: (probe) =>
            resolveTarget(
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
            ),
          onReferenceAttachProgress: async (step) => {
            steps.push(`${step.step}:${step.providerResultId ?? ''}`);
          },
          beforeConsequentialAction: async () => {
            if (shape === 'changed') {
              const page = await ownedPage;
              const replacement = lab.origin + '/image/replaced-identity';
              await page
                .locator('flow-grid-tile-container img')
                .evaluateAll(
                  (elements: Array<{ setAttribute(name: string, value: string): void }>, url) => {
                    for (const image of elements) image.setAttribute('src', url);
                  },
                  replacement,
                );
              // The replacement is itself canonical, settled and typed. Refuse the changed binding,
              // not an unreadable URL or a missing image.
              const reader = session as unknown as {
                readResultInventory(page: Page): Promise<GoogleFlowResultInventory>;
              };
              const changed = await reader.readResultInventory(page);
              expect(changed).toMatchObject({
                readComplete: true,
                readDiagnostics: { uncanonicalisableCount: 0, ambiguousIdentityCount: 0 },
              });
              expect(changed.items).toEqual([
                expect.objectContaining({
                  providerResultId: providerMediaIdentity(replacement),
                  settled: true,
                  providerTypedImage: true,
                }),
              ]);
            }
          },
          onConsequentialActionStarting: async () => {
            atLastGate = true;
            throw new Error('D_STOP_BEFORE_CREATE');
          },
          onProviderLifecycle: async () => undefined,
          onReconciliationObservation: async () => undefined,
        })
        .catch((error: unknown) => {
          if (
            shape === 'image' &&
            error instanceof Error &&
            error.message === 'D_STOP_BEFORE_CREATE'
          )
            return null;
          throw error;
        });
      if (shape === 'image') {
        expect(atLastGate).toBe(true);
        expect(outcome).toBeNull();
      } else {
        expect(atLastGate).toBe(false);
        expect(outcome).toMatchObject({ kind: 'surface_changed', accepted: false });
        expect(
          outcome && 'missingElementKey' in outcome ? outcome.missingElementKey : '',
        ).toContain('baseline_unstable:identity_not_canonicalisable');
      }
      const expected = providerMediaIdentity(`${lab.origin}/image/opaque-reference`);
      expect(steps.includes(`grid_identity_settled:${expected}`)).toBe(
        shape === 'image' || shape === 'changed',
      );
      expect(lab.events.filter((event) => event === 'upload_received')).toHaveLength(1);
      expect(lab.submissions).toHaveLength(0);
    } finally {
      await observer.release();
      await chrome.close();
      await lab.close();
    }
  });
}
