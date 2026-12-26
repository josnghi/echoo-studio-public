import type { Page } from '@playwright/test';

export async function recoveryAudioState(page: Page) {
  return page.evaluate<
    Array<{
      state: string;
      activeNodes: number;
      scheduledBytes: number;
      decodedBytes: number;
      peakDecodedBytes: number;
      cacheEntries: number;
      underruns: number;
      evictions: number;
      aborts: number;
      rms: number;
    }>
  >(
    `(window.__gateP?.engines??[]).map(e=>{const data=new Float32Array(e.analyser.fftSize);e.analyser.getFloatTimeDomainData(data);return {state:e.context.state,activeNodes:e.metrics.activeNodes,scheduledBytes:e.metrics.scheduledBytes,decodedBytes:e.metrics.decodedBytes,peakDecodedBytes:e.metrics.peakDecodedBytes,cacheEntries:e.cache.size,underruns:e.metrics.underruns,evictions:e.metrics.evictions,aborts:e.metrics.aborts,rms:Math.sqrt(data.reduce((s,n)=>s+n*n,0)/data.length)};})`,
  );
}
export async function recoveryTones(page: Page) {
  return page.evaluate<number[]>(
    `(()=>{const e=window.__gateP.engines.at(-1),v=new Float32Array(8192);e.analyser.fftSize=8192;e.analyser.getFloatTimeDomainData(v);return [440,880,1320,1760].map(f=>{let a=0,b=0;for(let i=0;i<v.length;i++){a+=v[i]*Math.sin(2*Math.PI*f*i/48000);b+=v[i]*Math.cos(2*Math.PI*f*i/48000);}return 2*Math.hypot(a,b)/v.length;});})()`,
  );
}
/** Capture transport position and samples in one browser task, avoiding RPC-time sampling drift. */
export async function recoveryToneProbe(page: Page, target: number) {
  return page.evaluate<{ position: number; tones: number[] }>(`new Promise((resolve,reject)=>{
    const began=performance.now();
    const sample=()=>{
      const e=window.__gateP?.engines.at(-1),position=e?.isPlaying()?e.position():0;
      if(position>=${target}){
        e.analyser.fftSize=8192;const v=new Float32Array(8192);e.analyser.getFloatTimeDomainData(v);
        const tones=[440,880,1320,1760].map(f=>{let a=0,b=0;for(let i=0;i<v.length;i++){a+=v[i]*Math.sin(2*Math.PI*f*i/48000);b+=v[i]*Math.cos(2*Math.PI*f*i/48000);}return 2*Math.hypot(a,b)/v.length;});
        resolve({position,tones});return;
      }
      if(performance.now()-began>10000){reject(Error('Range probe did not reach its planned sample window'));return;}
      requestAnimationFrame(sample);
    };requestAnimationFrame(sample);
  })`);
}
export async function recoverySeek(page: Page, seconds: number, film = false, fps = 30) {
  if (film) {
    await page.evaluate(
      `(()=>{const input=document.querySelector('input[aria-label="Vị trí Phim (khung)"]');const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;setter.call(input,${JSON.stringify(String(Math.round(seconds * fps)))});input.dispatchEvent(new Event('input',{bubbles:true}));input.dispatchEvent(new Event('change',{bubbles:true}));})()`,
    );
    return;
  }
  const ruler = page.getByRole('slider', { name: 'Vị trí bản dựng', exact: true });
  await ruler.press('Home');
  for (let i = 0; i < Math.floor(seconds); i++) await ruler.press('Shift+ArrowRight');
  for (let i = 0; i < Math.round((seconds - Math.floor(seconds)) * fps); i++)
    await ruler.press('ArrowRight');
}
export async function installRecoverySyncObserver(page: Page, fps: number) {
  await page.evaluate(`(()=>{
    const p=window.__gateP;p.traceEvents=false;
    if(p.sync)p.sync.stopped=true;
    const probe=p.sync={audio:{},video:{},pixelVideo:{},memory:[],frameErrors:[],frameObservations:[],pageStart:performance.now()},samples=new Float32Array(4096);
    const frameFailure=(coded,expected,blue)=>coded<0||coded>63||Math.abs(blue-80)>12||Math.abs((((coded-expected+96)%64)-32)*1000/${fps})>45;
    probe.frameControls={valid:!frameFailure(30,30,80),lateDetected:frameFailure(30+Math.ceil(0.08*${fps}),30,80),wrongSourceDetected:frameFailure(30,30,120)};
    for(const video of document.querySelectorAll('.editor-sequence video')){
      const canvas=document.createElement('canvas');canvas.width=canvas.height=8;const ctx=canvas.getContext('2d',{willReadFrequently:true});
      const frame=(now,m)=>{
        const engine=p.engines.at(-1);
        if(engine?.isPlaying()&&engine.metrics.firstSampleContextTime>0&&m.mediaTime<24.001&&!video.hidden){
          const position=engine.position(),global=m.mediaTime+24*Math.round((position-m.mediaTime)/24),cut=Math.floor(global+0.0001);
          ctx.drawImage(video,0,0,8,8);const rgb=ctx.getImageData(3,3,1,1).data;
          const coded=Math.round((rgb[0]-16)/30)+8*Math.round((rgb[1]-16)/30),expected=Math.round(m.mediaTime*${fps})%64;
          // The PO's one correction: decode the visible frame code, rather than deciding the
          // cut from mediaTime. Metadata only unwraps the repeating 64-frame code's epoch.
          const delta=((coded-expected+96)%64)-32,deltaMs=delta*1000/${fps};
          const decodedFrame=Math.round(m.mediaTime*${fps})+delta,decodedTime=decodedFrame/${fps};
          const pixelGlobal=decodedTime+24*Math.round((position-decodedTime)/24),pixelCut=Math.floor(pixelGlobal+0.0001);
          const raw={global,mediaTime:m.mediaTime,callbackMs:now,presentationMs:m.expectedDisplayTime,submittedMs:m.presentationTime,coded,decodedFrame,decodedTime,pixelGlobal};
          if(coded!==expected)probe.frameObservations.push({coded,expected,mediaTime:m.mediaTime,global,deltaMs,callbackMs:now,expectedDisplayMs:m.expectedDisplayTime});
          if(coded<0||coded>63||Math.abs(rgb[2]-80)>12)probe.frameErrors.push({coded,expected,mediaTime:m.mediaTime,deltaMs,blue:rgb[2]});
          if(cut>0&&!probe.video[cut])probe.video[cut]=raw;
          if(pixelCut>0&&!probe.pixelVideo[pixelCut])probe.pixelVideo[pixelCut]=raw;
        }
        if(!probe.stopped)video.requestVideoFrameCallback(frame);
      };video.requestVideoFrameCallback(frame);
    }
    let lastMemory=-Infinity;
    const poll=()=>{
      const e=p.engines.at(-1);
      if(e?.isPlaying()&&e.context.state==='running'){
        e.analyser.fftSize=4096;const at=e.context.currentTime,stamp=e.context.getOutputTimestamp();e.analyser.getFloatTimeDomainData(samples);
        let sum=0;
        for(let i=0;i<samples.length;i++){
          sum+=samples[i];if(i>=1200)sum-=samples[i-1200];
          if(i>=1199&&sum/1200>0.002){
            const sampleTime=at-(samples.length-i)/48000,cut=Math.round(sampleTime-e.anchor);
            // One click per second: nearest-second association keeps an 80 ms injected delay
            // measurable. It never changes the click time or the 45 ms acceptance bound.
            if(cut>0&&!probe.audio[cut]&&stamp.performanceTime>0)
              probe.audio[cut]={contextTime:sampleTime,outputMs:stamp.performanceTime+(sampleTime-stamp.contextTime)*1000,stampContextTime:stamp.contextTime,stampPerformanceTime:stamp.performanceTime};
          }
        }
        if(performance.now()-lastMemory>=1000){lastMemory=performance.now();probe.memory.push({position:e.position(),decodedBytes:e.metrics.decodedBytes,peakDecodedBytes:e.metrics.peakDecodedBytes,scheduledBytes:e.metrics.scheduledBytes,activeNodes:e.metrics.activeNodes,evictions:e.metrics.evictions,aborts:e.metrics.aborts,underruns:e.metrics.underruns});}
      }
      if(!probe.stopped)requestAnimationFrame(poll);
    };requestAnimationFrame(poll);
  })()`);
}
export async function recoverySyncEvidence(page: Page, cuts: number[]) {
  return page.evaluate<{
    rows: Array<{
      cut: number;
      audioMs: number | null;
      videoMs: number | null;
      errorMs: number | null;
      oldVideoMs: number | null;
      oldErrorMs: number | null;
      pixelSubmittedMs: number | null;
      pixelSubmittedErrorMs: number | null;
      pixel: unknown;
      oldMetadata: unknown;
      audio: unknown;
    }>;
    memory: Array<{
      position: number;
      decodedBytes: number;
      peakDecodedBytes: number;
      evictions: number;
      underruns: number;
    }>;
    frameErrors: unknown[];
    frameObservations: unknown[];
    frameControls: { valid: boolean; lateDetected: boolean; wrongSourceDetected: boolean };
  }>(
    `(()=>{const s=window.__gateP.sync;return {rows:${JSON.stringify(cuts)}.map(cut=>({cut,audioMs:s.audio[cut]?.outputMs??null,videoMs:s.pixelVideo[cut]?.presentationMs??null,errorMs:s.audio[cut]&&s.pixelVideo[cut]?s.pixelVideo[cut].presentationMs-s.audio[cut].outputMs:null,oldVideoMs:s.video[cut]?.presentationMs??null,oldErrorMs:s.audio[cut]&&s.video[cut]?s.video[cut].presentationMs-s.audio[cut].outputMs:null,pixelSubmittedMs:s.pixelVideo[cut]?.submittedMs??null,pixelSubmittedErrorMs:s.audio[cut]&&s.pixelVideo[cut]?s.pixelVideo[cut].submittedMs-s.audio[cut].outputMs:null,pixel:s.pixelVideo[cut]??null,oldMetadata:s.video[cut]??null,audio:s.audio[cut]??null})),memory:s.memory,frameErrors:s.frameErrors,frameObservations:s.frameObservations,frameControls:s.frameControls};})()`,
  );
}

/** Closed contexts cannot refresh analyser history. Verify live ownership and retained video nodes. */
export async function recoveryUnmountState(page: Page) {
  return page.evaluate<{
    contextStates: string[];
    liveContexts: number;
    videos: Array<{ paused: boolean; muted: boolean; connected: boolean }>;
  }>(
    `(()=>{const r=window.__gatePRegistry;return {contextStates:r.contexts.map(c=>c.state),liveContexts:r.contexts.filter(c=>c.state!=='closed').length,videos:[...r.videos].map(v=>({paused:v.paused,muted:v.muted,connected:v.isConnected}))};})()`,
  );
}
