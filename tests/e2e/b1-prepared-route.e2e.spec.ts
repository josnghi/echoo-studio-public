import path from 'node:path';
import { createHash } from 'node:crypto';
import { chromium, expect, test } from '@playwright/test';
import {
  AttachedChromeSession,
  canonicalizeProviderMediaUrl,
  providerMediaIdentity,
} from '../../apps/browser-worker/src/attached-chrome-session';
import { resolveTarget } from '../../apps/browser-worker/src/resolution';
import { GOOGLE_FLOW_EXPECTED_SUBMIT } from '../../apps/browser-worker/src/google-flow-surface';
import {
  LIVE_PROVIDER,
  LIVE_SURFACE,
  LIVE_TARGET_SUBMIT,
} from '../../packages/contracts/src/index';
import type { PreparedImageIdentity } from '../../packages/contracts/src/generation-preparation';
import { LabCdpConnectionBroker } from '../helpers/chrome-broker';
import { startBrowserLab, BROWSER_LAB_PROJECT_ID } from '../helpers/browser-lab';
import { liveEngineTestKit } from '../helpers/live-engine';

const kit = liveEngineTestKit();
test.afterEach(() => kit.cleanup());

const STOP = 'E2_STOP_BEFORE_SUBMIT_AUTHORIZATION';
const SHA = createHash('sha256').update('synthetic managed image').digest('hex');

type Case = {
  grid: 'image' | 'video' | 'untyped';
  identity: 'receipt' | 'other';
  expectAttached: boolean;
};

/**
 * WS-B1-GEN E2, offline lab: the paid fresh-tab route selects the receipt's already-existing typed
 * IMAGE in the picker, never uploads, and stops at the existing pre-submit gate with the evidence
 * the worker compares (chip identity, settings signature). Wrong type or identity refuses by name.
 */
for (const shape of [
  { grid: 'image', identity: 'receipt', expectAttached: true },
  { grid: 'video', identity: 'receipt', expectAttached: false },
  { grid: 'untyped', identity: 'receipt', expectAttached: false },
  { grid: 'image', identity: 'other', expectAttached: false },
] satisfies Case[]) {
  test(`E2 prepared selection ${shape.grid}/${shape.identity}: no upload, no submit`, async () => {
    process.env.PLAYWRIGHT_BROWSERS_PATH ??= path.resolve('.playwright-browsers');
    const h = kit.harness();
    const version = kit.promoteLiveSubmitLocator(h.store);
    const lab = await startBrowserLab({ preparedReferenceGrid: shape.grid });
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
    const projectUrl = `${lab.origin}/project/${BROWSER_LAB_PROJECT_ID}`;
    const session = new AttachedChromeSession(projectUrl, port, undefined, { cdpBroker: broker });
    const canonical = canonicalizeProviderMediaUrl(
      `${lab.origin}/image/${shape.identity === 'receipt' ? 'prepared-reference' : 'some-other-image'}`,
    );
    if (!canonical) throw new Error('lab media URL is not canonicalisable');
    const identity: PreparedImageIdentity = {
      kind: 'canonical_hash',
      value: providerMediaIdentity(canonical).slice('flow_media_sha256_'.length),
    };
    let evidence:
      | { applied: unknown[]; identities: readonly string[] | undefined; signature: unknown }
      | undefined;
    try {
      const outcome = await session
        .runGeneration({
          providerProject: { id: BROWSER_LAB_PROJECT_ID, url: projectUrl },
          prompt: 'Synthetic prepared reference',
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
                sha256: SHA,
                mediaType: 'image',
                role: 'reference',
              },
              prepared: { identity },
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
          beforeConsequentialAction: async (gate) => {
            evidence = {
              applied: gate?.appliedReferences ?? [],
              identities: gate?.referenceIdentities,
              signature: gate?.settingsSignature,
            };
            throw new Error(STOP);
          },
          onConsequentialActionStarting: async () => {
            throw new Error('the consequential boundary must never be reached here');
          },
          onProviderLifecycle: async () => undefined,
          onReconciliationObservation: async () => undefined,
        })
        .catch((error: unknown) => {
          if (error instanceof Error && error.message === STOP) return null;
          throw error;
        });
      if (shape.expectAttached) {
        expect(outcome).toBeNull();
        expect(evidence?.applied).toEqual([
          expect.objectContaining({ providerAttachmentId: `prepared_sha256_${SHA}` }),
        ]);
        expect(evidence?.identities).toHaveLength(1);
        expect(typeof evidence?.signature).toBe('string');
      } else {
        expect(evidence).toBeUndefined();
        expect(outcome).toMatchObject({ kind: 'surface_changed', accepted: false });
      }
      // Never an upload and never a submit, whichever way it ended.
      expect(lab.events.filter((event) => event === 'upload_received')).toHaveLength(0);
      expect(lab.submissions).toHaveLength(0);
    } finally {
      await observer.release();
      await chrome.close();
      await lab.close();
    }
  });
}
