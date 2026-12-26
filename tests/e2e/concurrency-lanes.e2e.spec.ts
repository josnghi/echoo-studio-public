import path from 'node:path';
import { createHash } from 'node:crypto';
import { test, expect } from '@playwright/test';
import { LabCdpConnectionBroker as CdpConnectionBroker } from '../helpers/chrome-broker';
import { lazyLiveProviderSession } from '../../apps/browser-worker/src/composition';
import { LiveLaunchGate } from '../../apps/browser-worker/src/launch-gate';
import { SurfaceEvidenceStore } from '../../apps/browser-worker/src/surface-evidence';
import { startBrowserLab, flowResultIdFor, concurrencyMedia } from '../helpers/browser-lab';
import { liveEngineTestKit } from '../helpers/live-engine';
const kit = liveEngineTestKit();
const { harness, liveJob, liveWorkerFor, promoteLiveSubmitLocator } = kit;
test.afterEach(() => kit.cleanup());
test.setTimeout(60000);
function barrier() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}
function limits(h: ReturnType<typeof harness>, lanes: number, credits: number) {
  const current = h.store.getSystemSettings();
  h.store.setSystemSettings(
    {
      providerLibraryReconEnabled: current.providerLibraryReconEnabled,
      defaultMediaOutputParent: current.defaultMediaOutputParent,
      maxConcurrentJobs: lanes,
      maxInFlightCredits: credits,
      // Stagger 0 through a real launch gate: today's behavior, unchanged (D-193).
      liveLaunchStaggerMs: 0,
      expectedRevision: current.revision,
    },
    'corr_limits',
  );
}
for (const batchCount of [1, 4] as const) {
  test(`lab_reverse_completion_preserves_lineage / lab_batch_four_and_one_preserve_lineage A×${batchCount} B×1`, async () => {
    process.env.PLAYWRIGHT_BROWSERS_PATH ??= path.resolve('.playwright-browsers');
    const { chromium } = await import('@playwright/test');
    const h = harness();
    limits(h, 2, 20);
    promoteLiveSubmitLocator(h.store);
    const aSubmitted = barrier();
    const releaseA = barrier();
    const releaseB = barrier();
    const lab = await startBrowserLab({
      flowSubmission: async (prompt) => {
        if (prompt.includes('Lane A')) {
          aSubmitted.release();
          await releaseA.promise;
          return batchCount;
        }
        await releaseB.promise;
        return 1;
      },
    });
    lab.serveVariant('flow_compose_settings');
    const port = 40000 + Math.floor(Math.random() * 20000);
    const browser = await chromium.launch({ args: [`--remote-debugging-port=${String(port)}`] });
    const observer = await chromium.connectOverCDP(`http://127.0.0.1:${String(port)}`);
    await observer
      .contexts()[0]!
      .route('**/*', (route) =>
        new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort(),
      );
    const lines: string[] = [];
    const sessionErrors: string[] = [];
    const cdpBroker = new CdpConnectionBroker(`http://127.0.0.1:${String(port)}`, h.store);
    const session = lazyLiveProviderSession(
      `${lab.origin}/project/12345678-1234-4234-8234-123456789abc`,
      port,
      new SurfaceEvidenceStore(h.root, {
        clock: h.clock,
        pollScheduler: { wait: async () => undefined },
        writeLine: (line) => lines.push(line),
      }),
      {
        cdpBroker,
        launchGate: new LiveLaunchGate(() => h.store.getSystemSettings().liveLaunchStaggerMs),
      },
    );
    const run = session.runGeneration.bind(session);
    session.runGeneration = (input) =>
      run({
        ...input,
        onProviderLifecycle: async (transition) => {
          await input.onProviderLifecycle(transition);
          if (input.prompt.includes('Lane B') && transition.state === 'processing')
            releaseB.release();
        },
        providerProject: {
          id: input.providerProject!.id,
          url: `${lab.origin}/project/${input.providerProject!.id}`,
        },
      })
        .then((outcome) => {
          if (outcome.kind !== 'batch' || outcome.batchOutcome !== 'completed')
            sessionErrors.push(JSON.stringify(outcome));
          return outcome;
        })
        .catch((error: unknown) => {
          sessionErrors.push(String(error));
          throw error;
        });
    let running: Promise<boolean> | undefined;
    try {
      const a = await liveJob(h, 'Lane A', {
        authorizedCreditBudget: 10,
        settings: {
          mediaType: 'video',
          model: 'Veo 3.1 - Lite',
          aspectRatio: '16:9',
          resolution: '720p',
          duration: '8s',
          batchCount,
        },
      });
      running = liveWorkerFor(h, session, undefined, cdpBroker).processOne();
      await Promise.race([
        aSubmitted.promise,
        running.then(() => {
          throw new Error(
            `A ended before lab submit: ${JSON.stringify(h.store.getJob(a.job.id)?.error)}`,
          );
        }),
      ]);
      const b = await liveJob(h, 'Lane B', {
        authorizedCreditBudget: 10,
        settings: {
          ...a.approval.intent.settings,
          batchCount: 1,
        },
      });
      await liveWorkerFor(h, session, undefined, cdpBroker).processOne();
      expect(
        h.store.getJob(b.job.id)?.state,
        JSON.stringify({ error: h.store.getJob(b.job.id)?.error, sessionErrors }),
      ).toBe('succeeded');
      expect(h.store.getJob(a.job.id)?.state).toBe('running');
      releaseA.release();
      await running;
      expect(
        h.store.getJob(a.job.id)?.state,
        JSON.stringify({ error: h.store.getJob(a.job.id)?.error, sessionErrors }),
      ).toBe('succeeded');
      expect(lab.submissions.map((s) => s.prompt)).toEqual([
        a.approval.intent.prompt,
        b.approval.intent.prompt,
      ]);
      const resultsA = h.store.listProviderResults(a.job.id);
      const resultsB = h.store.listProviderResults(b.job.id);
      expect(resultsA).toHaveLength(batchCount);
      expect(resultsB).toHaveLength(1);
      expect(new Set([...resultsA, ...resultsB].map((r) => r.assetId)).size).toBe(batchCount + 1);
      for (const j of [a, b]) {
        const results = h.store.listProviderResults(j.job.id);
        const expectedIds = Array.from(
          { length: j.approval.intent.settings.batchCount },
          (_, index) => flowResultIdFor(`${j.approval.intent.prompt}_${String(index)}`),
        );
        expect(results.map((result) => result.providerResultId)).toEqual(expectedIds);
        for (const result of results) {
          const asset = h.store.getAsset(result.assetId!);
          expect(result.providerExecutionId).toBe(h.store.getProviderExecution(j.job.id)?.id);
          expect(asset).toMatchObject({
            jobId: j.job.id,
            projectId: j.project.id,
            sha256: createHash('sha256')
              .update(concurrencyMedia(result.providerResultId))
              .digest('hex'),
          });
        }
        const own = lines.filter((line) => path.basename(line).split('--')[1] === j.job.id);
        const labels = own.map((line) => path.basename(line).split('--')[2]);
        expect(labels).toContain('compose_download_settled');
        expect(labels.filter((label) => label === 'compose_submitted')).toHaveLength(1);
        expect(h.store.getLiveCreditExposure(j.job.id)?.heldAmount).toBe(0);
      }
      expect(new Set(lines).size).toBe(lines.length);
      expect(session.launches).toBe(2);
    } finally {
      releaseA.release();
      releaseB.release();
      await browser.close();
      await running?.catch(() => undefined);
      await observer.close();
      await lab.close();
    }
  });
}
for (const failure of ['tab', 'connection'] as const) {
  test(`tab_crash_is_lane_local / shared_cdp_disconnect_classifies_each_lane_independently: ${failure}`, async () => {
    process.env.PLAYWRIGHT_BROWSERS_PATH ??= path.resolve('.playwright-browsers');
    const { chromium } = await import('@playwright/test');
    const h = harness();
    limits(h, 2, 20);
    promoteLiveSubmitLocator(h.store);
    const submitted = barrier();
    const finishA = barrier();
    const beforeB = barrier();
    const resumeB = barrier();
    const finishB = barrier();
    const lab = await startBrowserLab({
      flowSubmission: async (prompt) => {
        if (prompt.includes('Crash A')) {
          submitted.release();
          await finishA.promise;
        } else await finishB.promise;
        return 1;
      },
    });
    lab.serveVariant('flow_compose_settings');
    const port = 40000 + Math.floor(Math.random() * 20000);
    const chrome = await chromium.launch({ args: [`--remote-debugging-port=${String(port)}`] });
    const endpoint = `http://127.0.0.1:${String(port)}`;
    const broker = new CdpConnectionBroker(endpoint, h.store);
    const observer = await broker.acquire(endpoint);
    await observer.browser
      .contexts()[0]!
      .route('**/*', (route) =>
        new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort(),
      );
    const session = lazyLiveProviderSession(
      `${lab.origin}/project/12345678-1234-4234-8234-123456789abc`,
      port,
      undefined,
      {
        cdpBroker: broker,
        launchGate: new LiveLaunchGate(() => h.store.getSystemSettings().liveLaunchStaggerMs),
      },
    );
    const run = session.runGeneration.bind(session);
    session.runGeneration = (input) =>
      run({
        ...input,
        providerProject: {
          id: input.providerProject!.id,
          url: `${lab.origin}/project/${input.providerProject!.id}`,
        },
        onProviderLifecycle: async (transition) => {
          await input.onProviderLifecycle(transition);
          if (input.prompt.includes('Sibling B') && transition.state === 'processing')
            finishB.release();
        },
        beforeConsequentialAction: async (...args) => {
          if (failure === 'connection' && input.prompt.includes('Sibling B')) {
            beforeB.release();
            await resumeB.promise;
          }
          return input.beforeConsequentialAction(...args);
        },
      });
    let runningA: Promise<boolean> | undefined;
    let runningB: Promise<boolean> | undefined;
    try {
      const a = await liveJob(h, 'Crash A', {
        authorizedCreditBudget: 10,
        settings: {
          mediaType: 'video',
          model: 'Veo 3.1 - Lite',
          aspectRatio: '16:9',
          resolution: '720p',
          duration: '8s',
          batchCount: 1,
        },
      });
      runningA = liveWorkerFor(h, session, undefined, broker).processOne();
      await Promise.race([
        submitted.promise,
        runningA.then(() => {
          throw new Error('A did not reach submit');
        }),
      ]);
      const aPage = observer.browser
        .contexts()[0]!
        .pages()
        .find((page) => page.url().startsWith(lab.origin))!;
      expect(aPage).toBeDefined();
      const b = await liveJob(h, 'Sibling B', {
        authorizedCreditBudget: 10,
        settings: a.approval.intent.settings,
      });
      runningB = liveWorkerFor(h, session, undefined, broker).processOne();
      if (failure === 'connection') {
        await Promise.race([
          beforeB.promise,
          runningB.then(() => {
            throw new Error('B did not reach pre-submit barrier');
          }),
        ]);
        expect(h.store.liveExposureFacts(b.job.id).phases).not.toContain(
          'external_side_effect_started',
        );
        // Test-owned transport fault; production sessions have no direct disconnect path.
        await observer.browser.close();
        resumeB.release();
      } else {
        await aPage.close();
        expect(observer.browser.isConnected()).toBe(true);
      }
      finishA.release();
      await Promise.all([runningA, runningB]);
      expect(h.store.getJob(a.job.id)?.state).toBe('manual_review');
      expect(h.store.getLiveCreditExposure(a.job.id)).toMatchObject({
        heldAmount: 6,
        disposition: 'unresolved',
      });
      expect(h.store.listProviderResults(a.job.id)).toHaveLength(0);
      expect(h.store.getJob(b.job.id)?.state).toBe(
        failure === 'connection' ? 'failed' : 'succeeded',
      );
      expect(
        h.store.getLiveCreditExposure(b.job.id)?.heldAmount,
        JSON.stringify(h.store.liveExposureFacts(b.job.id)),
      ).toBe(0);
      expect(h.store.listProviderResults(b.job.id)).toHaveLength(failure === 'connection' ? 0 : 1);
      expect(
        lab.submissions.filter((item) => item.prompt === a.approval.intent.prompt),
      ).toHaveLength(1);
      expect(
        lab.submissions.filter((item) => item.prompt === b.approval.intent.prompt),
      ).toHaveLength(failure === 'connection' ? 0 : 1);
    } finally {
      finishA.release();
      finishB.release();
      resumeB.release();
      await chrome.close();
      await Promise.allSettled([runningA, runningB]);
      await observer.release();
      await lab.close();
    }
  });
}
