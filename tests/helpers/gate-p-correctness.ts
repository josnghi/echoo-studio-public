import type { Page } from '@playwright/test';

/** Independent source samples, positions and levels; no acceptance alignment or rescaling. */
export async function recoveryCorrectnessOracle(page: Page) {
  return page.evaluate<
    Array<{
      kind: string;
      firstSample: number;
      lastSample: number;
      maximumRatio: number;
      nonzeroSamples: number;
      seamJump: number;
      wrongSourceDetected: boolean;
      lateOnsetDetected: boolean;
    }>
  >(`(async()=>{
    const rate=48000,chunk=480000,start=4800,length=48000,sourceStart=470400,count=start+length+4800,p=window.__gateP;
    const signal=(sample)=>0.02*Math.sin(2*Math.PI*440*sample/rate),keys=(sample)=>0.04;
    const sourceBuffers=new Map();
    for(const source of ['signal','wrong','key'])for(let index=0;index<2;index++){
      const c=new OfflineAudioContext(2,1,rate),buffer=c.createBuffer(2,chunk,rate);
      for(let channel=0;channel<2;channel++){const values=buffer.getChannelData(channel);for(let i=0;i<chunk;i++)values[i]=source==='signal'?signal(index*chunk+i):source==='wrong'?4*signal(index*chunk+i):keys(index*chunk+i);}
      sourceBuffers.set(source+':'+index+':'+chunk,buffer);
    }
    const base={id:'audible',trackId:'music',sourceId:'signal',sourceStart,sourceEnd:sourceStart+length,start,length,gain:0.5,envelopes:[]};
    const output=[];
    for(const kind of ['plain','fade','crossfade','duck']){
      const clip={...base,envelopes:kind==='fade'||kind==='crossfade'?[{start,length:2400,edge:'in',curve:kind==='fade'?'tri':'qsin'},{start:start+length-2400,length:2400,edge:'out',curve:kind==='fade'?'qsin':'tri'}]:[]};
      const key={...base,id:'key',trackId:'dialogue',sourceId:'key',sourceStart:0,sourceEnd:length,gain:1,envelopes:[]};
      const plan={contentItemId:'synthetic-correctness',durationSamples:count,chunkSamples:chunk,nativeEligible:false,disclosures:[],clips:kind==='duck'?[clip,key]:[clip],ducking:kind==='duck'?[{keys:['key'],destinations:['audible'],attackMs:1,releaseMs:20,thresholdDb:-40,rangeDb:12,ratio:4}]:[]};
      const render=async(candidate)=>{const c=new OfflineAudioContext(2,count,rate),m=c.createGain();m.connect(c.destination);p.renderWindow(c,candidate,sourceBuffers,0,count,0,m);return (await c.startRendering()).getChannelData(0);};
      const values=await render(plan);
      const isolated=Float32Array.from(values,(value,i)=>value-(kind==='duck'&&i>=start&&i<start+length?0.04:0));
      const inspect=(samples)=>{
        let first=-1,last=-1,maximumRatio=0,nonzero=0;
        for(let i=0;i<samples.length;i++){
          if(Math.abs(samples[i])>1e-7){if(first<0)first=i;last=i;nonzero++;}
          if(i>=start&&i<start+length){const planned=Math.abs(signal(sourceStart+i-start)*0.5);if(planned>1e-5)maximumRatio=Math.max(maximumRatio,Math.abs(samples[i])/planned);}
          else if(Math.abs(samples[i])>1e-7)maximumRatio=Infinity;
        }
        return {first,last,maximumRatio,nonzero};
      };
      const result=inspect(isolated),seam=start+chunk-sourceStart;
      const wrong=await render({...plan,clips:plan.clips.map(c=>c.id==='audible'?{...c,sourceId:'wrong'}:c)});
      const wrongIsolated=Float32Array.from(wrong,(value,i)=>value-(kind==='duck'&&i>=start&&i<start+length?0.04:0));
      const late=await render({...plan,clips:plan.clips.map(c=>c.id==='audible'?{...c,start:c.start+3840}:c)});
      const lateIsolated=Float32Array.from(late,(value,i)=>value-(kind==='duck'&&i>=start&&i<start+length?0.04:0));
      const wrongResult=inspect(wrongIsolated),lateResult=inspect(lateIsolated);
      output.push({kind,firstSample:result.first,lastSample:result.last,maximumRatio:result.maximumRatio,nonzeroSamples:result.nonzero,seamJump:Math.abs(isolated[seam]-isolated[seam-1]),wrongSourceDetected:wrongResult.maximumRatio>1.001,lateOnsetDetected:Math.abs(lateResult.first-start)>0.045*rate});
    }
    return output;
  })()`);
}
