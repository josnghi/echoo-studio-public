import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test, expect } from '@playwright/test';
import { previewAudioFixture } from '../helpers/preview-audio';
import type { PreviewAudioPlan } from '../../packages/contracts/src/preview-audio';

const directory = process.env.ECHOO_FFMPEG_BIN;
test.skip(!directory, 'Real local FFmpeg is required');
test.use({ trace: 'off', screenshot: 'off' });
for (const candidate of ['H'] as const)
  test(`P-A2 fade ${candidate}: unchanged four-second fades and initial/continuation seams`, async ({
    page,
  }) => {
    test.setTimeout(240000);
    const web = path.resolve('tmp/gate-p-recovery/preview-audio-web');
    await mkdir(web, { recursive: true });
    const { build } = await import('vite');
    const entry = path.resolve('tmp/gate-p-recovery/preview-audio-entry.ts');
    await writeFile(
      entry,
      "export { BrowserControlPlaneClient } from '../../packages/loopback-transport/src/browser-client/index';\nexport { PreviewAudioEngine,buildPreviewAudioWindow,previewChunkKey } from '../../apps/studio-web/src/preview-audio-graph';\n",
    );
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
      path.join(web, 'index.html'),
      '<!doctype html><title>Preview audio destination proof</title><button id="play">Play</button>',
    );
    const f = await previewAudioFixture(directory!, web);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const cdp = await page.context().newCDPSession(page);
    const nodes = new Map<string, string>(),
      edges = new Set<string>();
    cdp.on('WebAudio.audioNodeCreated', ({ node }) => nodes.set(node.nodeId, node.nodeType));
    cdp.on('WebAudio.nodesConnected', (event) =>
      edges.add(event.sourceId + '>' + event.destinationId),
    );
    cdp.on('WebAudio.nodesDisconnected', (event) =>
      edges.delete(event.sourceId + '>' + event.destinationId),
    );
    await cdp.send('WebAudio.enable');
    try {
      await page.goto(f.origin);
      let plan: PreviewAudioPlan = {
        contentItemId: f.h.content.id,
        durationSamples: 15 * 48000,
        nativeEligible: false,
        ducking: [],
        disclosures: [],
        clips: f.sources.map((sourceId, i) => ({
          id: `clip_${String(i)}`,
          trackId: `track_${String(i)}`,
          sourceId,
          start: 0,
          length: 15 * 48000,
          sourceStart: Math.round(7.3 * 48000),
          sourceEnd: 20 * 48000,
          gain: i === 0 ? 1 : 0.5,
          envelopes: [{ start: 0, length: 4 * 48000, edge: 'in', curve: i % 2 ? 'tri' : 'qsin' }],
        })),
      };
      const proxyKey = null;
      await page.evaluate(`(async()=>{ const plan = ${JSON.stringify(plan)}; const proxyKey=${JSON.stringify(proxyKey)};
      const module=await import('/preview-audio.js');
      const client=new module.BrowserControlPlaneClient();await client.initialize();
      const failures=[];
      const transport=proxyKey?{fetchPreviewAudioChunk: input=>client.fetchPreviewAudioMix({contentItemId:input.contentItemId,planKey:proxyKey,chunkIndex:input.chunkIndex,signal:input.signal})}:client;
      const engine=new module.PreviewAudioEngine(transport,plan,(error)=>failures.push(error.message));
      Object.assign(window,{proof:{module,engine,plan,failures,measures:[]}});
      document.querySelector('#play').addEventListener('click',()=>{
        const at=performance.now();
        void engine.play(0).then(()=>{
          const monitor=()=>{
            const pcm=new Float32Array(engine.analyser.fftSize);engine.analyser.getFloatTimeDomainData(pcm);
            const rms=Math.sqrt(pcm.reduce((sum,n)=>sum+n*n,0)/pcm.length);
            if(rms>1e-5)window.proof.measures.push(performance.now()-at);
            else requestAnimationFrame(monitor);
          };requestAnimationFrame(monitor);
        });
      },{once:true});
    })()`);
      await page.locator('#play').click();
      await expect.poll(() => page.evaluate('window.proof.measures.length')).toBe(1);
      const cold = await page.evaluate<number>('window.proof.measures[0]');
      await expect
        .poll(() =>
          page.evaluate(
            'window.proof.engine.context.currentTime-window.proof.engine.metrics.firstSampleContextTime',
          ),
        )
        .toBeGreaterThanOrEqual(4.25);
      const destination = [...nodes].find(([, kind]) => kind === 'AudioDestination')?.[0];
      expect(destination, 'CDP observes the real destination').toBeTruthy();
      const connected = () => [...edges].some((edge) => edge.endsWith('>' + destination));
      expect(connected()).toBe(true);
      const warm = await page.evaluate<number>(`(async()=>{
      const {engine}= window.proof;
      engine.pause();const at=performance.now();await engine.play(0);
      await new Promise(resolve=>{const poll=()=>{const values=new Float32Array(engine.analyser.fftSize);engine.analyser.getFloatTimeDomainData(values);if(values.some((v)=>Math.abs(v)>1e-5))resolve();else requestAnimationFrame(poll);};requestAnimationFrame(poll);});
      return performance.now()-at;
    })()`);
      // A scheduled internal analyser remains active after removing the actual destination edge.
      await page.evaluate(
        'window.proof.engine.master.disconnect(window.proof.engine.context.destination)',
      );
      await expect.poll(connected).toBe(false);
      const internalRms = await page.evaluate<number>(
        `(()=>{const e=window.proof.engine,v=new Float32Array(e.analyser.fftSize);e.analyser.getFloatTimeDomainData(v);return Math.sqrt(v.reduce((s,n)=>s+n*n,0)/v.length);})()`,
      );
      expect(internalRms).toBeGreaterThan(0);
      const destinationAssertion = () => {
        expect(connected() && internalRms > 1e-5).toBe(true);
      };
      expect(destinationAssertion).toThrow();
      await page.evaluate(
        'window.proof.engine.master.connect(window.proof.engine.context.destination)',
      );
      await expect.poll(connected).toBe(true);
      const offline = await page.evaluate<{
        maxError: number;
        seamError: number;
        silentPeak: number;
        frames: number;
        metrics: { peakDecodedBytes: number };
      }>(`(async()=>{
      const {module,engine,plan}=window.proof;engine.pause();
      const chunk=plan.chunkSamples ?? 480000;
      const count=360000,buffers=await engine.prepare(0,count),startup=await engine.prepare(0,12000,undefined,48000);
      const render=async(disconnected)=>{
        const context=new OfflineAudioContext(2,count,48000),master=context.createGain();
        if(!disconnected)master.connect(context.destination);
        module.buildPreviewAudioWindow(context,plan,startup,0,12000,0,master);
module.buildPreviewAudioWindow(context,plan,buffers,12000,count-12000,12000/48000,master);
        return context.startRendering();
      };
      const audible=await render(false),silent=await render(true);
      const values=audible.getChannelData(0),zero=silent.getChannelData(0);
      let maxError=0,seamError=0;
      const seam=129600;
      for(let i=0;i<count;i++){
        let expected=0;
        for(const clip of plan.clips){const source=clip.sourceStart+i;if(source>=clip.sourceEnd)continue;
          const buffer=buffers.get(module.previewChunkKey(clip.sourceId,Math.floor(source/chunk),chunk));
          let gain=clip.gain;for(const fade of clip.envelopes){let f=Math.max(0,Math.min(1,(i-fade.start)/fade.length));if(fade.edge==='out')f=1-f;gain*=fade.curve==='qsin'?Math.sin(f*Math.PI/2):f;}
          expected+=buffer.getChannelData(0)[source%chunk]*gain;}
        maxError=Math.max(maxError,Math.abs(values[i]-expected));
        if(i===seam || i===12000){const delta=values[i]-values[i-1];let expectedPrevious=0;
          for(const clip of plan.clips){const source=clip.sourceStart+i-1,buffer=buffers.get(module.previewChunkKey(clip.sourceId,Math.floor(source/chunk),chunk));let gain=clip.gain;for(const fade of clip.envelopes){const f=Math.max(0,Math.min(1,(i-1-fade.start)/fade.length));gain*=fade.curve==='qsin'?Math.sin(f*Math.PI/2):f;}expectedPrevious+=buffer.getChannelData(0)[source%chunk]*gain;}
          seamError=Math.max(seamError,Math.abs(delta-(expected-expectedPrevious)));}
      }
      return {maxError,seamError,silentPeak:Math.max(...zero.subarray(0,5000)),frames:values.length,metrics:engine.metrics};
    })()`);
      const failures = await page.evaluate<string[]>('window.proof.failures');
      const evidence = {
        failures,
        candidate,
        fixture: 'unchanged 4-second fade; onset reported separately; prototype reference only',
        t_fadeFixtureRmsOnsetMs: cold,
        unflushedWarmObservationMs: warm,
        destinationNegativeControl: true,
        offline,
        errors,
        cache: f.cache.metrics,
      };
      await mkdir(path.resolve('tmp/gate-p-recovery'), { recursive: true });
      await writeFile(
        path.resolve(`tmp/gate-p-recovery/pass4-fade-${candidate}.json`),
        JSON.stringify(evidence, null, 2),
      );
      expect(offline.maxError).toBeLessThanOrEqual(1e-4);
      expect(offline.seamError).toBeLessThanOrEqual(1e-4);
      expect(offline.silentPeak).toBe(0);

      expect(errors).toEqual([]);
      expect(failures).toEqual([]);
      expect(offline.metrics.peakDecodedBytes).toBeLessThanOrEqual(128 * 1024 * 1024);
      await page.evaluate('window.proof.engine.close()');
    } finally {
      const state = await page
        .evaluate(
          'window.proof ? {failures:window.proof.failures,measures:window.proof.measures,metrics:window.proof.engine.metrics,state:window.proof.engine.context.state}:null',
        )
        .catch(() => null);
      await writeFile(
        path.resolve(`tmp/gate-p-recovery/pass4-fade-${candidate}-state.json`),
        JSON.stringify(
          { errors, state, nodes: [...nodes.values()], edgeCount: edges.size },
          null,
          2,
        ),
      );
      await cdp.detach();
      await f.close();
    }
  });
