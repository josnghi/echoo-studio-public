import { mkdir, writeFile, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { test, expect } from '@playwright/test';
import { previewAudioFixture } from '../helpers/preview-audio';
import type { PreviewAudioPlan } from '../../packages/contracts/src/preview-audio';
const directory = process.env.ECHOO_FFMPEG_BIN;
test.skip(!directory, 'Local real FFmpeg required');
test.use({
  trace: 'off',
  screenshot: 'off',
  launchOptions: { args: ['--autoplay-policy=document-user-activation-required'] },
});
type Metric = {
  contextStateBeforePlay: string;
  contextTimeBeforePlay: number;
  t_transportToFirstSampleMs: number;
  t_audibleRmsOnsetMs: number;
  t_prepareStartupMs: number;
  t_resumeMs: number;
  t_postReadyToFirstSampleMs: number;
  t_engineColdTransportMs: number;
  firstSampleContextTime: number;
  contextTimeAtSchedule: number;
  phases: Array<{ t_httpTransferMs: number; t_decodeMs: number; t_queueWaitMs: number }>;
  [key: string]: unknown;
};
type State = {
  failures: string[];
  metrics: {
    scheduledBytes: number;
    minimumScheduledBytes: number;
    peakDecodedBytes: number;
    firstSampleContextTime: number;
    firstContinuationRequestContextTime: number | null;
  };
  ownedBytes: number;
  cacheEntries: number;
};
const stage = process.env.ECHOO_PASS7_STAGE ?? 'recovery';
const web = path.resolve('tmp/gate-p-recovery/pass7-' + stage + '-web');
test.beforeAll(async () => {
  const started = performance.now();
  await mkdir(web, { recursive: true });
  const entry = path.resolve('tmp/gate-p-recovery/pass7-entry.ts');
  await writeFile(
    entry,
    "export {BrowserControlPlaneClient} from '../../packages/loopback-transport/src/browser-client/index';\nexport {PreviewAudioEngine,buildPreviewAudioWindow,previewChunkKey} from '../../apps/studio-web/src/preview-audio-graph';\n",
  );
  const { build } = await import('vite');
  await build({
    configFile: false,
    logLevel: 'error',
    build: {
      lib: { entry, formats: ['es'], fileName: () => 'preview-audio.js' },
      outDir: web,
      emptyOutDir: false,
      minify: false,
    },
  });
  await writeFile(
    path.resolve(`tmp/gate-p-recovery/pass7-${stage}-bundle.json`),
    JSON.stringify(
      {
        stage,
        buildCount: 1,
        milliseconds: performance.now() - started,
        scope:
          'Suite setup only; excluded from every media-preparation and browser latency interval',
      },
      null,
      2,
    ),
  );
});
const failures: unknown[] = [];
test.afterAll(async () => {
  if (stage === 'diagnostic')
    expect(failures, 'Stage1 requires both cohorts; no repeat').toEqual([]);
});
for (const regime of (stage === 'diagnostic' ? ['A', 'B'] : ['A', 'B', 'C']) as Array<
  'A' | 'B' | 'C'
>)
  for (const sourceCount of stage === 'diagnostic' ? [4] : [1, 2, 4])
    for (let run = 1; run <= (sourceCount === 4 ? 10 : 5); run++)
      test(`Pass7 ${stage} ${regime} sources${sourceCount} run${run}`, async ({ page }) => {
        test.setTimeout(240000);
        // PO recovery cohort: alternate viewports before setup, 30 observations at each size.
        const viewport =
          stage === 'recovery'
            ? ((sourceCount === 2 ? 5 : 0) + run) % 2 === 1
              ? { width: 1366, height: 768 }
              : { width: 1835, height: 831 }
            : page.viewportSize();
        if (stage === 'recovery' && viewport) await page.setViewportSize(viewport);
        const f = await previewAudioFixture(directory!, web),
          errors: string[] = [];
        page.on('pageerror', (e) => errors.push(e.message));
        const cdp = await page.context().newCDPSession(page),
          nodes = new Map<string, string>(),
          edges = new Set<string>();
        cdp.on('WebAudio.audioNodeCreated', ({ node }) => nodes.set(node.nodeId, node.nodeType));
        cdp.on('WebAudio.nodesConnected', (e) => edges.add(e.sourceId + '>' + e.destinationId));
        cdp.on('WebAudio.nodesDisconnected', (e) =>
          edges.delete(e.sourceId + '>' + e.destinationId),
        );
        await cdp.send('WebAudio.enable');
        try {
          const plan: PreviewAudioPlan = {
            contentItemId: f.h.content.id,
            durationSamples: 15 * 48000,
            nativeEligible: false,
            ducking: [],
            disclosures: [],
            clips: f.sources.slice(0, sourceCount).map((sourceId, i) => ({
              id: `clip_${i}`,
              trackId: `track_${i}`,
              sourceId,
              start: 0,
              length: 15 * 48000,
              sourceStart: 350400,
              sourceEnd: 960000,
              gain: i === 0 ? 1 : 0.5,
              envelopes: [],
            })),
          };
          const script = `import {BrowserControlPlaneClient,PreviewAudioEngine} from '/preview-audio.js';
   const client=new BrowserControlPlaneClient();await client.initialize();
   const failures=[],engine=new PreviewAudioEngine(client,${JSON.stringify(plan)},e=>failures.push(e.message));
   const state=()=>({failures:[...failures],metrics:{...engine.metrics},ownedBytes:[...engine.nodes.values()].reduce((a,b)=>a+b,0),cacheEntries:engine.cache.size});
   const measure=async(seconds=0)=>{
    const contextStateBeforePlay=engine.context.state,contextTimeBeforePlay=engine.context.currentTime,at=performance.now(),phaseStart=engine.metrics.phases.length;
    let onset=null,clock=null,valid=null,stamp=null;const samples=new Float32Array(engine.analyser.fftSize);
    const observations=new Promise((resolve,reject)=>{const poll=()=>{
      const now=performance.now(),ct=engine.context.currentTime,out=engine.context.getOutputTimestamp();
      if(failures.length){reject(Error(failures.join(',')));return;}
      if(clock===null && ct>contextTimeBeforePlay)clock=now-at;
      if(valid===null && out.contextTime>contextTimeBeforePlay && out.performanceTime>0)valid=now-at;
      engine.analyser.getFloatTimeDomainData(samples);const rms=Math.sqrt(samples.reduce((s,n)=>s+n*n,0)/samples.length);
      if(onset===null && rms>1e-5)onset=now;
      if(onset!==null && clock!==null && valid!==null && out.contextTime>=engine.metrics.firstSampleContextTime && now-out.performanceTime<100){stamp=out;resolve();}else requestAnimationFrame(poll);
    };requestAnimationFrame(poll);});
    await engine.play(seconds);
    const positionProof=seconds===2.5?[...engine.nodes.keys()].map((node,i)=>{const clip=engine.plan.clips[i],source=clip.sourceStart+Math.round(seconds*48000),buffer=engine.cache.get(clip.sourceId+":"+Math.floor(source/480000)+":480000"),actual=Array.from(node.buffer.getChannelData(0).slice(0,64)),expected=buffer?Array.from(buffer.getChannelData(0).slice(source%480000,source%480000+64)):[];return {timelineSeconds:seconds,sourceSample:source,actual,expected};}):null;
    await observations;
    const transport=stamp.performanceTime+(engine.metrics.firstSampleContextTime-stamp.contextTime)*1000-at,prepare=engine.metrics.t_prepareStartupMs,resume=engine.metrics.t_resumeMs;
    return {positionProof,t_postReadyToFirstSampleMs:transport-Math.max(resume,prepare),t_engineColdTransportMs:transport-Math.max(0,resume-prepare),contextStateBeforePlay,contextTimeBeforePlay,t_resumeMs:engine.metrics.t_resumeMs,contextTimeAtResume:engine.metrics.contextTimeAtResume,t_prepareStartupMs:engine.metrics.t_prepareStartupMs,contextTimeAtSchedule:engine.metrics.contextTimeAtSchedule,firstSampleContextTime:engine.metrics.firstSampleContextTime,t_firstClockAdvanceMs:clock,t_audibleRmsOnsetMs:onset-at,t_firstValidOutputTimestampMs:valid,t_calibrationWaitMs:performance.now()-onset,outputStamp:stamp,baseLatency:engine.context.baseLatency,outputLatency:engine.context.outputLatency ?? null,t_transportToFirstSampleMs:stamp.performanceTime+(engine.metrics.firstSampleContextTime-stamp.contextTime)*1000-at,phases:engine.metrics.phases.slice(phaseStart)};
   };
   window.proof={engine,state,failures,measure,ready:true,done:false,initialized:false};
   document.querySelector('#initialize').onclick=()=>{void engine.context.resume().then(()=>{window.proof.initialized=true;});};
   document.querySelector('#play').onclick=()=>{void measure().then(cold=>{window.proof.cold=cold;window.proof.done=true;}).catch(e=>{failures.push(e.message);window.proof.done=true;});};
  `;
          await writeFile(path.join(web, 'harness.js'), script);
          await writeFile(
            path.join(web, 'index.html'),
            '<!doctype html><title>Gate P separated regimes</title><button id="initialize">Initialize context only</button><button id="play">Play</button><script type="module" src="/harness.js"></script>',
          );
          await page.goto(f.origin);
          await expect.poll(() => page.evaluate('!!window.proof?.ready')).toBe(true);
          const initial = await page.evaluate<{ state: string; time: number }>(
            '({state:window.proof.engine.context.state,time:window.proof.engine.context.currentTime})',
          );
          expect(initial).toEqual({ state: 'suspended', time: 0 });
          if (regime !== 'A') {
            await page.locator('#initialize').click();
            await expect
              .poll(() => page.evaluate('window.proof.engine.context.currentTime'))
              .toBeGreaterThan(0);
          }
          const before = {
            hashes: { ...f.assets.verificationMetrics },
            extractions: f.cache.metrics.extractions,
            cachedFiles: (
              await readdir(f.cache.rootDir).catch((e: NodeJS.ErrnoException) => {
                if (e.code === 'ENOENT') return [];
                throw e;
              })
            ).filter((n) => n.endsWith('.wav')).length,
            browser: await page.evaluate<State>('window.proof.state()'),
          };
          expect(before.hashes).toEqual({ hashes: 0, bytesHashed: 0 });
          expect(before.cachedFiles).toBe(0);
          expect(before.browser.cacheEntries).toBe(0);
          expect(before.extractions).toBe(0);
          const cpuBefore = process.cpuUsage();
          await page.locator('#play').click();
          await expect.poll(() => page.evaluate('window.proof.done')).toBe(true);
          const cold = await page.evaluate<Metric>('window.proof.cold');
          expect(cold).toBeTruthy();
          const mainNodeCpuAtOnset = process.cpuUsage(cpuBefore);
          const coldStartup = {
            verifications: [...f.audio.metrics.verifications],
            phases: [...f.cache.metrics.phases],
            hashes: { ...f.assets.verificationMetrics },
          };
          await expect
            .poll(async () => {
              const health = await page.evaluate<State>('window.proof.state()');
              expect(health.failures).toEqual([]);
              expect(errors).toEqual([]);
              return page.evaluate<number>(
                'window.proof.engine.context.currentTime-window.proof.engine.metrics.firstSampleContextTime',
              );
            })
            .toBeGreaterThanOrEqual(4.25);
          const coldState = await page.evaluate<State>('window.proof.state()');
          let warm: Metric | null = null,
            warmState: State | null = null,
            warmServer: unknown = null;
          if (regime === 'C') {
            // Warm the requested non-zero position explicitly; it is C setup, never an A/B run.
            await page.evaluate('window.proof.engine.prepare(2.5*48000,24000,undefined,48000)');
            f.audio.metrics.verifications.length = 0;
            f.cache.metrics.phases.length = 0;
            const extractBefore = f.cache.metrics.extractions;
            warm = await page.evaluate<Metric>(
              `(async()=>{const p=window.proof;p.engine.pause();await new Promise(resolve=>{const poll=()=>{const v=new Float32Array(p.engine.analyser.fftSize);p.engine.analyser.getFloatTimeDomainData(v);if(v.every(n=>n===0))resolve();else requestAnimationFrame(poll);};requestAnimationFrame(poll);});return p.measure(2.5);})()`,
            );
            const verificationsAtOnset = f.audio.metrics.verifications.length,
              extractionsAtOnset = f.cache.metrics.extractions - extractBefore;
            await expect
              .poll(() =>
                page.evaluate(
                  'window.proof.engine.context.currentTime-window.proof.engine.metrics.firstSampleContextTime',
                ),
              )
              .toBeGreaterThanOrEqual(4.25);
            warmState = await page.evaluate<State>('window.proof.state()');
            warmServer = {
              verificationsAtOnset,
              extractionsAtOnset,
              verifications: f.audio.metrics.verifications,
              phases: f.cache.metrics.phases,
            };
          }
          const destination = [...nodes].find(([, kind]) => kind === 'AudioDestination')?.[0],
            connected = () =>
              !!destination && [...edges].some((e) => e.endsWith('>' + destination));
          expect(connected()).toBe(true);
          await page.evaluate(
            'window.proof.engine.master.disconnect(window.proof.engine.context.destination)',
          );
          await expect.poll(connected).toBe(false);
          expect(() => expect(connected()).toBe(true)).toThrow();
          await page.evaluate(
            'window.proof.engine.master.connect(window.proof.engine.context.destination)',
          );
          await expect.poll(connected).toBe(true);
          await page.evaluate('window.proof.engine.pause()');
          const paused = await page.evaluate<State>('window.proof.state()');
          await page.evaluate('window.proof.engine.close()');
          const closed = await page.evaluate<State>('window.proof.state()');
          const evidence = {
            regime,
            sourceCount,
            run,
            stage,
            viewport,
            mainNodeCpuAtOnset,
            cpuScope: 'Main Node/control-plane process only, not Chromium/FFmpeg child CPU',
            metricLabels: {
              t_engineColdTransportMs: 'Engine cold transport chuẩn hóa (normalized engine metric)',
              t_transportToFirstSampleMs: 'Transport end-to-end thực tế (actual user latency)',
            },
            intervalProvenance:
              'Derived sub-intervals within the same execution workflow, not independent experiments',
            t_prewarmMs: 0,
            initial,
            before,
            cold,
            coldStartup,
            coldState,
            warm,
            warmState,
            warmServer,
            paused,
            closed,
            errors,
            destinationNegativeControl: true,
            cache: { ...f.cache.metrics, phases: undefined },
          };
          await writeFile(
            path.resolve(
              `tmp/gate-p-recovery/pass7-${stage}-${regime}-${sourceCount}-run${run}.json`,
            ),
            JSON.stringify(evidence, null, 2),
          );
          expect(cold.contextStateBeforePlay).toBe(regime === 'A' ? 'suspended' : 'running');
          if (regime === 'A') expect(cold.contextTimeBeforePlay).toBe(0);
          else expect(cold.contextTimeBeforePlay).toBeGreaterThan(0);
          expect(coldStartup.hashes.hashes).toBe(sourceCount);
          expect(
            (cold.firstSampleContextTime - cold.contextTimeAtSchedule) * 1000,
          ).toBeLessThanOrEqual(10);
          expect(errors).toEqual([]);
          for (const state of [coldState, warmState, paused, closed].filter(Boolean) as State[]) {
            expect(state.failures).toEqual([]);
            expect(state.metrics.scheduledBytes).toBeGreaterThanOrEqual(0);
            expect(state.metrics.minimumScheduledBytes).toBe(0);
            expect(state.metrics.scheduledBytes).toBe(state.ownedBytes);
            expect(state.metrics.peakDecodedBytes).toBeLessThanOrEqual(128 * 1024 * 1024);
          }
          expect(paused.metrics.scheduledBytes).toBe(0);
          expect(closed.metrics.scheduledBytes).toBe(0);
          if (warm) {
            const proof = warm.positionProof as Array<{
              timelineSeconds: number;
              sourceSample: number;
              actual: number[];
              expected: number[];
            }>;
            expect(proof).toHaveLength(sourceCount);
            for (const row of proof) {
              expect(row.timelineSeconds).toBe(2.5);
              expect(row.sourceSample).toBe(470400);
              expect(row.actual).toHaveLength(64);
              expect(row.actual.some((n) => n !== 0)).toBe(true);
              expect(row.actual).toEqual(row.expected);
            }
            expect((warmServer as { verificationsAtOnset: number }).verificationsAtOnset).toBe(0);
            expect((warmServer as { extractionsAtOnset: number }).extractionsAtOnset).toBe(0);
          }
          // Each prescribed cohort is evaluated once after retaining every observation.
          if (run === (sourceCount === 4 ? 10 : 5)) await acceptCohort(regime, sourceCount);
        } catch (error) {
          await writeFile(
            path.resolve(
              `tmp/gate-p-recovery/pass7-${stage}-hard-or-cohort-${regime}-${sourceCount}-run${run}.json`,
            ),
            JSON.stringify(
              {
                regime,
                sourceCount,
                run,
                error: String(error),
                errors,
                browser: await page
                  .evaluate(
                    'window.proof ? ({state:window.proof.state(),cold:window.proof.cold ?? null,done:window.proof.done}) : null',
                  )
                  .catch(() => null),
                cache: f.cache.metrics,
                verifications: f.audio.metrics.verifications,
              },
              null,
              2,
            ),
          );
          throw error;
        } finally {
          await cdp.detach();
          await f.close();
        }
      });
async function acceptCohort(regime: 'A' | 'B' | 'C', n: number) {
  const quantile = (values: number[], q: number) => {
    const a = [...values].sort((a, b) => a - b),
      p = (a.length - 1) * q,
      i = Math.floor(p);
    return a[i]! + (a[Math.ceil(p)]! - a[i]!) * (p - i);
  };
  const raw: Array<{ cold: Metric; warm: Metric; coldStartup: unknown }> = [];
  for (let run = 1; run <= (n === 4 ? 10 : 5); run++)
    raw.push(
      JSON.parse(
        await readFile(
          path.resolve(`tmp/gate-p-recovery/pass7-${stage}-${regime}-${n}-run${run}.json`),
          'utf8',
        ),
      ),
    );
  const values: Metric[] = raw.map((r) => (regime === 'C' ? r.warm : r.cold));
  const metrics = Object.fromEntries(
    [
      't_prepareStartupMs',
      't_resumeMs',
      't_postReadyToFirstSampleMs',
      't_engineColdTransportMs',
      't_transportToFirstSampleMs',
      't_audibleRmsOnsetMs',
    ].map((key) => {
      const v = values.map((r) => Number(r[key]));
      return [key, { median: quantile(v, 0.5), p95: quantile(v, 0.95), worst: Math.max(...v) }];
    }),
  );
  await writeFile(
    path.resolve(`tmp/gate-p-recovery/pass7-${stage}-cohort-${regime}-${n}.json`),
    JSON.stringify(
      {
        regime,
        sourceCount: n,
        raw,
        metrics,
        metricLabels: {
          t_engineColdTransportMs: 'Engine cold transport chuẩn hóa (normalized engine metric)',
          t_transportToFirstSampleMs: 'Transport end-to-end thực tế (actual user latency)',
        },
        intervalProvenance: 'Derived intervals within the same run, not independent experiments',
      },
      null,
      2,
    ),
  );
  const limits: Record<string, { median?: number; p95?: number }> =
    regime === 'A'
      ? {
          t_postReadyToFirstSampleMs: { median: 65, p95: 70 },
          t_engineColdTransportMs: { median: 300 },
          t_transportToFirstSampleMs: { median: 350 },
          t_audibleRmsOnsetMs: { median: 325 },
        }
      : regime === 'B'
        ? {
            t_transportToFirstSampleMs: { median: 300 },
            t_audibleRmsOnsetMs: { median: 300 },
          }
        : {
            t_transportToFirstSampleMs: { median: 250, p95: 250 },
            t_audibleRmsOnsetMs: { median: 250, p95: 250 },
          };
  const violations: unknown[] = [];
  const slowRuns = values.flatMap((value, index) =>
    value.t_transportToFirstSampleMs > 500
      ? [
          {
            run: index + 1,
            rawMs: value.t_transportToFirstSampleMs,
            phases: raw[index]!.coldStartup,
            browserPhases: value.phases,
            resumeMs: value.t_resumeMs,
            postReadyMs: value.t_postReadyToFirstSampleMs,
          },
        ]
      : [],
  );
  if (regime !== 'C') {
    const maximumSlowRuns = n === 4 ? 2 : 1;
    if (slowRuns.length > maximumSlowRuns)
      violations.push({ metric: 'slowRuns', observed: slowRuns.length, limit: maximumSlowRuns });
    values.forEach((value, index) => {
      if (value.t_transportToFirstSampleMs > 1000)
        violations.push({
          metric: 'worstRawTransport',
          run: index + 1,
          observed: value.t_transportToFirstSampleMs,
          limit: 1000,
        });
    });
  }
  for (const [key, bounds] of Object.entries(limits))
    for (const [stat, limit] of Object.entries(bounds)) {
      const observed = metrics[key]![stat as 'median' | 'p95'];
      if (observed > limit) violations.push({ key, stat, observed, limit });
    }
  await writeFile(
    path.resolve(`tmp/gate-p-recovery/pass7-${stage}-decision-${regime}-${n}.json`),
    JSON.stringify(
      {
        regime,
        sourceCount: n,
        samples: values.length,
        quantileMethod: 'linear interpolation at (N-1)*q',
        violations,
        slowRuns,
      },
      null,
      2,
    ),
  );
  // Recovery UX targets are telemetry, never a replacement for H1–H12 or a STOP.
  failures.push(...violations);
}
