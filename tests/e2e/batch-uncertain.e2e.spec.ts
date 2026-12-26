import path from 'node:path';
import { createHash } from 'node:crypto';
import { test, expect } from '@playwright/test';
import { LabCdpConnectionBroker as CdpConnectionBroker } from '../helpers/chrome-broker';
import { lazyLiveProviderSession } from '../../apps/browser-worker/src/composition';
import { startBrowserLab, flowResultIdFor, concurrencyMedia } from '../helpers/browser-lab';
import { liveEngineTestKit } from '../helpers/live-engine';
const kit = liveEngineTestKit();
const { harness, liveJob, liveWorkerFor, promoteLiveSubmitLocator } = kit;
test.afterEach(() => kit.cleanup());
test.setTimeout(90000);

/**
 * BATCH-UNCERTAIN-01 (D-194): the case LAUNCH-STAGGER-01 first hit offline. Two jobs in one Flow
 * project submit at overlapping times, with no ordering between them, so neither attribution window
 * can exclude the other's result. Each job must end either `succeeded` with its own correct output
 * or `manual_review` with none — never `succeeded` with nothing attached, never cross-attributed.
 */
test('overlapping_submits_never_succeed_without_owned_output', async () => {
  process.env.PLAYWRIGHT_BROWSERS_PATH ??= path.resolve('.playwright-browsers');
  const { chromium } = await import('@playwright/test');
  const h = harness();
  const current = h.store.getSystemSettings();
  h.store.setSystemSettings(
    {
      providerLibraryReconEnabled: current.providerLibraryReconEnabled,
      defaultMediaOutputParent: current.defaultMediaOutputParent,
      maxConcurrentJobs: 2,
      maxInFlightCredits: 20,
      liveLaunchStaggerMs: 0,
      expectedRevision: current.revision,
    },
    'corr_limits',
  );
  promoteLiveSubmitLocator(h.store);
  // Both submissions are held until both have arrived, so their windows overlap by construction.
  let arrived = 0;
  let bothArrived!: () => void;
  const overlap = new Promise<void>((resolve) => {
    bothArrived = resolve;
  });
  const lab = await startBrowserLab({
    flowSubmission: async () => {
      arrived += 1;
      if (arrived === 2) bothArrived();
      await overlap;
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
    { cdpBroker: broker },
  );
  const run = session.runGeneration.bind(session);
  session.runGeneration = (input) =>
    run({
      ...input,
      providerProject: {
        id: input.providerProject!.id,
        url: `${lab.origin}/project/${input.providerProject!.id}`,
      },
    });
  try {
    const a = await liveJob(h, 'Overlap A', {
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
    const b = await liveJob(h, 'Overlap B', {
      authorizedCreditBudget: 10,
      settings: a.approval.intent.settings,
    });
    expect(
      await Promise.all([
        liveWorkerFor(h, session, undefined, broker).processOne(),
        liveWorkerFor(h, session, undefined, broker).processOne(),
      ]),
    ).toEqual([true, true]);
    expect(arrived).toBe(2);

    const outcomes: string[] = [];
    const ownedAssets = new Set<string>();
    for (const j of [a, b]) {
      const job = h.store.getJob(j.job.id)!;
      const results = h.store.listProviderResults(j.job.id);
      outcomes.push(`${j.approval.intent.prompt}: ${job.state} ${job.error?.code ?? ''}`.trim());
      expect(['succeeded', 'manual_review']).toContain(job.state);
      if (job.state === 'succeeded') {
        // A success always carries its own output, and only its own.
        expect(job.assetIds.length).toBeGreaterThan(0);
        expect(results.map((result) => result.providerResultId)).toEqual([
          flowResultIdFor(`${j.approval.intent.prompt}_0`),
        ]);
        for (const result of results) {
          expect(result.providerExecutionId).toBe(h.store.getProviderExecution(j.job.id)?.id);
          expect(h.store.getAsset(result.assetId!)).toMatchObject({
            jobId: j.job.id,
            projectId: j.project.id,
            sha256: createHash('sha256')
              .update(concurrencyMedia(result.providerResultId))
              .digest('hex'),
          });
          ownedAssets.add(result.assetId!);
        }
      } else {
        // Manual review owns nothing and keeps its hold.
        expect(job.assetIds).toEqual([]);
        expect(results).toEqual([]);
        expect(h.store.getProviderExecution(j.job.id)?.state).toBe('uncertain');
        expect(h.store.getLiveCreditExposure(j.job.id)?.disposition).not.toBe('released');
      }
    }
    // Never cross-attributed: no asset is claimed by both jobs.
    expect(ownedAssets.size).toBe(
      [a, b].reduce((sum, j) => sum + h.store.listProviderResults(j.job.id).length, 0),
    );
    expect(lab.submissions).toHaveLength(2);
    console.log(`batch-uncertain overlap: ${outcomes.join(' | ')}`);
  } finally {
    bothArrived();
    await chrome.close();
    await observer.release();
    await lab.close();
  }
});
