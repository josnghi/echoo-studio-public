import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Page } from '@playwright/test';
import type { RenderSpecV1 } from '../../packages/contracts/src/editor-render';
import { isFilmRenderSpec } from '../../packages/contracts/src/editor-render';
import { compileLocalRender } from '../../packages/domain/src/local-render-compiler';
import { compileFilmRender } from '../../packages/domain/src/film-render-compiler';
import { materializeRenderFilePlan } from '../../packages/adapters/src/media-tooling';
import { previewAudioPlan } from '../../packages/domain/src/preview-audio-plan';
import { mixScratch, type gateMixFixture } from './gate-m-fixture';

/** Real FFmpeg is the independent sample oracle. No alignment, rescaling, or JS expected DSP. */
export async function gateMixOracle(
  page: Page,
  f: Awaited<ReturnType<typeof gateMixFixture>>,
  spec: RenderSpecV1,
  label: string,
) {
  await mkdir(mixScratch, { recursive: true });
  const sources = async (s: RenderSpecV1) =>
    Promise.all(
      [...new Set(s.sources.map((v) => v.assetId))].sort().map(async (assetId) => {
        const source = s.sources.find((v) => v.assetId === assetId)!;
        const stored = f.h.store.editorPreviewAudioSource(f.h.content.id, source.sourceId)!;
        return { assetId, file: await f.assets.managedAssetPath(stored.internalRelativePath) };
      }),
    );
  const localOutput = async (s: RenderSpecV1, name: string) => {
    const inputs = await sources(s),
      compiled = compileLocalRender(s, Object.fromEntries(inputs.map((v, i) => [v.assetId, i])));
    const out = f.harness.file(`${name}.wav`);
    await f.harness.run(
      'ffmpeg',
      compiled.arguments.map((arg) =>
        arg === 'file:output'
          ? `file:${out}`
          : /^file:input:\d+$/u.test(arg)
            ? `file:${inputs[Number(arg.split(':').at(-1))]!.file}`
            : arg,
      ),
    );
    return out;
  };
  const parts = isFilmRenderSpec(spec)
    ? spec.parts.map((p) => f.port.getRenderSpec(p.digest)!)
    : [];
  let out: string;
  if (isFilmRenderSpec(spec)) {
    const inputs = await sources(spec),
      partFiles: string[] = [];
    for (const [i, p] of spec.parts.entries())
      partFiles.push(
        p.role === 'video_only' ? '' : await localOutput(parts[i]!, `${label}-part-${i}`),
      );
    const compiled = compileFilmRender(
      spec,
      Object.fromEntries(spec.parts.map((p, i) => [p.digest, i])),
      Object.fromEntries(inputs.map((v, i) => [v.assetId, partFiles.length + i])),
    );
    const fallback = partFiles.find(Boolean)!;
    const allInputs = [...partFiles.map((v) => v || fallback), ...inputs.map((v) => v.file)];
    out = f.harness.file(`${label}.wav`);
    const cwd = f.harness.file(`${label}-plan`);
    await mkdir(cwd);
    await materializeRenderFilePlan({
      directory: f.harness.directory,
      inputs: allInputs,
      trustedRoots: [f.assets.managedAssetRoot(), f.harness.work],
      arguments: compiled.arguments,
      output: out,
      cwd,
      timeoutMs: 180000,
      signal: new AbortController().signal,
      progress: () => undefined,
      filePlan: compiled.filePlan,
    });
    await f.harness.run(
      'ffmpeg',
      compiled.arguments.map((arg) =>
        arg === 'file:output'
          ? `file:${out}`
          : arg.startsWith('file:plan:')
            ? `file:${path.join(cwd, arg.slice(10))}`
            : /^file:input:\d+$/u.test(arg)
              ? `file:${allInputs[Number(arg.split(':').at(-1))]!}`
              : arg,
      ),
    );
  } else out = await localOutput(spec, label);
  const metadata = await f.harness.run('ffprobe', [
    '-v',
    'error',
    '-show_streams',
    '-show_format',
    '-of',
    'json',
    `file:${out}`,
  ]);
  await writeFile(path.join(mixScratch, `${label}-ffprobe.json`), metadata.stdout);
  const pcmFile = await f.harness.pcm(out, `${label}.f32`),
    pcm = await readFile(pcmFile);
  await copyFile(out, path.join(mixScratch, `${label}.wav`));
  await copyFile(pcmFile, path.join(mixScratch, `${label}.f32`));
  const plan = previewAudioPlan(spec, parts);
  await writeFile(path.join(mixScratch, `${label}-plan.json`), JSON.stringify(plan, null, 2));
  await page.evaluate(
    `(async()=>{const p=window.__gateP,e=p.engines.at(-1);e.pause();p.mixBuffers=await e.prepare(0,e.plan.durationSamples);p.mixDetectors=[];})()`,
  );
  const windows = [];
  for (let start = 0; start < pcm.length / 8; start += 48000) {
    const count = Math.min(48000, pcm.length / 8 - start),
      expected = [0, 1].map((channel) =>
        Array.from({ length: count }, (_, i) => pcm.readFloatLE((start + i) * 8 + channel * 4)),
      );
    const metrics = await page.evaluate<{
      maxError: number;
      rms: number;
      expectedRms: number;
      tones: number[];
      expectedTones: number[];
    }>(`(async()=>{
      const p=window.__gateP,plan=${JSON.stringify(plan)},expected=${JSON.stringify(expected)},start=${start},count=${count};
      const c=new OfflineAudioContext(2,count,48000),m=c.createGain();m.connect(c.destination);p.renderWindow(c,plan,p.mixBuffers,start,count,0,m,p.mixDetectors);const output=await c.startRendering(),values=output.getChannelData(0);let maxError=0;
      for(let channel=0;channel<2;channel++)for(let i=0;i<count;i++)maxError=Math.max(maxError,Math.abs(output.getChannelData(channel)[i]-expected[channel][i]));
      const tones=(data)=>[440,880,1320,1760].map(hz=>{let s=0,c=0;for(let i=0;i<count;i++){s+=data[i]*Math.sin(2*Math.PI*hz*i/48000);c+=data[i]*Math.cos(2*Math.PI*hz*i/48000);}return 2*Math.hypot(s,c)/count;});
      return {maxError,rms:Math.sqrt(values.reduce((s,n)=>s+n*n,0)/count),expectedRms:Math.sqrt(expected[0].reduce((s,n)=>s+n*n,0)/count),tones:tones(values),expectedTones:tones(expected[0])};
    })()`);
    windows.push({ start, ...metrics });
  }
  await page.evaluate('delete window.__gateP.mixBuffers;delete window.__gateP.mixDetectors');
  const result = {
    label,
    decodedSamples: pcm.length / 8,
    maxError: Math.max(...windows.map((w) => w.maxError)),
    windows,
    disclosures: plan.disclosures,
  };
  await writeFile(path.join(mixScratch, `${label}-oracle.json`), JSON.stringify(result, null, 2));
  return result;
}
