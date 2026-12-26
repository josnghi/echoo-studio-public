import path from 'node:path';
import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { test, expect } from '@playwright/test';
import type { CdpConnectionPort } from '../../apps/browser-worker/src/cdp-broker';
import { LabCdpConnectionBroker as CdpConnectionBroker } from '../helpers/chrome-broker';
import { lazyLiveProviderSession } from '../../apps/browser-worker/src/composition';
import { LiveLaunchGate } from '../../apps/browser-worker/src/launch-gate';
import { SurfaceEvidenceStore } from '../../apps/browser-worker/src/surface-evidence';
import { liveLaunchStaggerFor } from '../../apps/control-plane/src/runtime';
import { startBrowserLab, flowResultIdFor, concurrencyMedia } from '../helpers/browser-lab';
import { liveEngineTestKit } from '../helpers/live-engine';
const kit = liveEngineTestKit();
const { harness, liveJob, liveWorkerFor, promoteLiveSubmitLocator } = kit;
test.afterEach(() => kit.cleanup());
test.setTimeout(60000);

const STAGGER = 500;

function barrier() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

test('two_jobs_open_tabs_spaced_by_stagger', async () => {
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
      liveLaunchStaggerMs: STAGGER,
      expectedRevision: current.revision,
    },
    'corr_limits',
  );
  promoteLiveSubmitLocator(h.store);
  // The same submission ordering as concurrency-lanes: one Flow project, so the two submissions
  // must not share an attribution window. A submits and holds; B submits and completes; A finishes.
  const aSubmitted = barrier();
  const releaseA = barrier();
  const releaseB = barrier();
  const lab = await startBrowserLab({
    flowSubmission: async (prompt) => {
      if (prompt.includes('Stagger A')) {
        aSubmitted.release();
        await releaseA.promise;
      } else await releaseB.promise;
      return 1;
    },
  });
  lab.serveVariant('flow_compose_settings');
  const port = 40000 + Math.floor(Math.random() * 20000);
  const chrome = await chromium.launch({ args: [`--remote-debugging-port=${String(port)}`] });
  const endpoint = `http://127.0.0.1:${String(port)}`;
  const broker = new CdpConnectionBroker(endpoint, h.store);
  // The test's own lease on the broker's one shared connection, held for the whole test so the
  // connection is warm when the jobs arrive (KI-218: a cold connect slower than the stagger is not
  // covered). Every job tab opens on it, so its context sees each page as it is created.
  const observer = await broker.acquire(endpoint);
  const context = observer.browser.contexts()[0]!;
  await context.route('**/*', (route) =>
    new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort(),
  );
  const pageCreatedAt: number[] = [];
  context.on('page', () => pageCreatedAt.push(performance.now()));
  // Test-only instrumentation of the session's port: records the instant each job calls
  // `newPage()` on the shared connection, and changes nothing else about the lease.
  const newPageCalledAt: number[] = [];
  const bound = <T extends object>(target: T, key: PropertyKey): unknown => {
    const value: unknown = Reflect.get(target, key);
    return typeof value === 'function'
      ? (value as (...args: unknown[]) => unknown).bind(target)
      : value;
  };
  const instrumented: CdpConnectionPort = {
    acquire: async (requested) => {
      const lease = await broker.acquire(requested);
      const browser = new Proxy(lease.browser, {
        get: (target, key) =>
          key === 'contexts'
            ? () =>
                target.contexts().map(
                  (owned) =>
                    new Proxy(owned, {
                      get: (inner, innerKey) =>
                        innerKey === 'newPage'
                          ? () => {
                              newPageCalledAt.push(performance.now());
                              return inner.newPage();
                            }
                          : bound(inner, innerKey),
                    }),
                )
            : bound(target, key),
      });
      return { browser, release: () => lease.release() };
    },
  };
  // The injected clock: the real monotonic clock, recording the instant each caller passes.
  const passes: number[] = [];
  const gate = new LiveLaunchGate(
    liveLaunchStaggerFor(() => h.store),
    {
      now: () => performance.now(),
      sleep: (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
    },
  );
  const lines: string[] = [];
  const session = lazyLiveProviderSession(
    `${lab.origin}/project/12345678-1234-4234-8234-123456789abc`,
    port,
    new SurfaceEvidenceStore(h.root, {
      clock: h.clock,
      pollScheduler: { wait: async () => undefined },
      writeLine: (line) => lines.push(line),
    }),
    {
      cdpBroker: instrumented,
      launchGate: {
        run: (open) =>
          gate.run(() => {
            passes.push(performance.now());
            return open();
          }),
      },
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
        if (input.prompt.includes('Stagger B') && transition.state === 'processing')
          releaseB.release();
      },
      beforeConsequentialAction: async (...args) => {
        if (input.prompt.includes('Stagger B')) await aSubmitted.promise;
        return input.beforeConsequentialAction(...args);
      },
    }).finally(() => {
      if (input.prompt.includes('Stagger B')) releaseA.release();
    });
  try {
    const a = await liveJob(h, 'Stagger A', {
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
    const b = await liveJob(h, 'Stagger B', {
      authorizedCreditBudget: 10,
      settings: a.approval.intent.settings,
    });
    // Both lanes claim at once; only the gate stands between them and their tabs.
    const outcomes = await Promise.all([
      liveWorkerFor(h, session, undefined, broker).processOne(),
      liveWorkerFor(h, session, undefined, broker).processOne(),
    ]);
    expect(outcomes).toEqual([true, true]);

    expect(passes).toHaveLength(2);
    expect(newPageCalledAt).toHaveLength(2);
    expect(pageCreatedAt).toHaveLength(2);
    const gap = (times: number[]) => times[1]! - times[0]!;
    console.log(
      `launch-stagger: gate pass gap ${gap(passes).toFixed(1)} ms; job newPage() call gap ${gap(newPageCalledAt).toFixed(1)} ms; ` +
        `page-ready gap ${gap(pageCreatedAt).toFixed(1)} ms; pass→newPage() ${(newPageCalledAt[0]! - passes[0]!).toFixed(1)} / ${(newPageCalledAt[1]! - passes[1]!).toFixed(1)} ms (stagger ${String(STAGGER)} ms)`,
    );
    // The injected clock: the second job's tab-opening call passed the gate at least the
    // configured interval after the first one's.
    expect(gap(passes)).toBeGreaterThanOrEqual(STAGGER);
    // With the shared connection warm, each pass is followed at once by that job's own
    // `newPage()`: the gate sits immediately before the tab opens.
    for (const index of [0, 1]) {
      expect(newPageCalledAt[index]!).toBeGreaterThanOrEqual(passes[index]!);
      expect(newPageCalledAt[index]! - passes[index]!).toBeLessThan(50);
    }
    expect(gap(newPageCalledAt)).toBeGreaterThan(STAGGER - 50);

    for (const j of [a, b]) {
      expect(h.store.getJob(j.job.id)?.state, JSON.stringify(h.store.getJob(j.job.id)?.error)).toBe(
        'succeeded',
      );
      const results = h.store.listProviderResults(j.job.id);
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
      }
      const labels = lines
        .filter((line) => path.basename(line).split('--')[1] === j.job.id)
        .map((line) => path.basename(line).split('--')[2]);
      expect(labels).toContain('compose_download_settled');
      expect(labels.filter((label) => label === 'compose_submitted')).toHaveLength(1);
      expect(h.store.getLiveCreditExposure(j.job.id)?.heldAmount).toBe(0);
    }
    expect(lab.submissions.map((submission) => submission.prompt)).toEqual([
      a.approval.intent.prompt,
      b.approval.intent.prompt,
    ]);
    expect(session.launches).toBe(2);
    expect(gate.inFlight).toBe(0);
  } finally {
    aSubmitted.release();
    releaseA.release();
    releaseB.release();
    await chrome.close();
    await observer.release();
    await lab.close();
  }
});
