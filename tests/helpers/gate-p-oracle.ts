import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Page } from '@playwright/test';
import type { RenderSpecV1 } from '../../packages/contracts/src/editor-render';
import { compileLocalRender } from '../../packages/domain/src/local-render-compiler';
import { compileFilmRender } from '../../packages/domain/src/film-render-compiler';
import { isFilmRenderSpec } from '../../packages/contracts/src/editor-render';
import { materializeRenderFilePlan } from '../../packages/adapters/src/media-tooling';
import { previewAudioPlan } from '../../packages/domain/src/preview-audio-plan';
import { recoveryScratch, type recoveryFixture } from './gate-p-recovery';
import { diagnosePreviewSamples } from './preview-sample-diagnostic';

/** The independent expected samples come from the shipped compiler and real FFmpeg, not JS DSP. */
export async function recoveryCompilerOracle(
  page: Page,
  f: Awaited<ReturnType<typeof recoveryFixture>>,
  spec: RenderSpecV1,
  label: string,
) {
  const sources = async (local: RenderSpecV1) => {
    const ids = [...new Set(local.sources.map((source) => source.assetId))].sort();
    return Promise.all(
      ids.map(async (assetId) => {
        const source = local.sources.find((candidate) => candidate.assetId === assetId)!;
        const stored = f.h.store.editorPreviewAudioSource(f.h.content.id, source.sourceId)!;
        return { assetId, file: await f.assets.managedAssetPath(stored.internalRelativePath) };
      }),
    );
  };
  const localOutput = async (local: RenderSpecV1, name: string) => {
    const inputs = await sources(local),
      compiled = compileLocalRender(
        local,
        Object.fromEntries(inputs.map((source, index) => [source.assetId, index])),
      );
    const out = f.harness.file(`oracle-${name}.wav`);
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
    ? spec.parts.map((part) => f.port.getRenderSpec(part.digest)!)
    : [];
  let out: string;
  if (isFilmRenderSpec(spec)) {
    const inputs = await sources(spec),
      partFiles: string[] = [];
    for (const [index, part] of spec.parts.entries()) {
      // audio_bed never consumes video-only parts. Keep their index slots explicit.
      partFiles.push(
        part.role === 'video_only'
          ? f.harness.file(`oracle-unused-video-${index}`)
          : await localOutput(parts[index]!, `${label}-part-${index}`),
      );
    }
    const compiled = compileFilmRender(
      spec,
      Object.fromEntries(spec.parts.map((part, index) => [part.digest, index])),
      Object.fromEntries(inputs.map((source, index) => [source.assetId, partFiles.length + index])),
    );
    out = f.harness.file(`oracle-${label}.wav`);
    const allInputs = [...partFiles, ...inputs.map((source) => source.file)];
    // The production materializer validates every supplied file, including unused slots.
    const fallback = partFiles.find((_, index) => spec.parts[index]!.role !== 'video_only')!;
    for (const [index, part] of spec.parts.entries())
      if (part.role === 'video_only') allInputs[index] = fallback;
    const planRoot = f.harness.file(`oracle-${label}-plan`);
    await mkdir(planRoot);
    await materializeRenderFilePlan({
      directory: f.harness.directory,
      inputs: allInputs,
      trustedRoots: [f.assets.managedAssetRoot(), f.harness.work],
      arguments: compiled.arguments,
      output: out,
      cwd: planRoot,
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
            ? `file:${path.join(planRoot, arg.slice('file:plan:'.length))}`
            : /^file:input:\d+$/u.test(arg)
              ? `file:${allInputs[Number(arg.split(':').at(-1))]!}`
              : arg,
      ),
    );
  } else out = await localOutput(spec, label);
  const pcm = await readFile(await f.harness.pcm(out, `oracle-${label}.f32`));
  const plan = previewAudioPlan(spec, parts);
  await page.evaluate(
    `(async()=>{const p=window.__gateP,e=p.engines.at(-1);e.pause();p.oracleBuffers=await e.prepare(0,e.plan.durationSamples);})()`,
  );
  const windows: Array<{
    start: number;
    maxAbsError: number;
    silentNegativeError: number;
    actualRms: number;
    expectedRms: number;
    lagDiagnostic?: ReturnType<typeof diagnosePreviewSamples>;
  }> = [];
  for (const seconds of [
    0,
    0.24,
    0.49,
    0.98,
    1,
    1.98,
    9.98,
    10,
    19.98,
    20,
    23.8,
    ...(isFilmRenderSpec(spec) ? [23.98, 24, 25.98, 26, 43.98, 44, 47.8] : []),
  ]) {
    const start = Math.round(seconds * 48000),
      count = Math.min(4800, pcm.length / 8 - start);
    const expected = [0, 1].map((channel) =>
      Array.from({ length: count }, (_, index) =>
        pcm.readFloatLE((start + index) * 8 + channel * 4),
      ),
    );
    const result = await page.evaluate<{
      maxAbsError: number;
      silentNegativeError: number;
      actualRms: number;
      expectedRms: number;
      diagnosticSamples?: number[];
    }>(`(async()=>{
      const p=window.__gateP,plan=${JSON.stringify(plan)},expected=${JSON.stringify(expected)},count=${count},start=${start};
      const render=async(connected)=>{const c=new OfflineAudioContext(2,count,48000),m=c.createGain();if(connected)m.connect(c.destination);p.renderWindow(c,plan,p.oracleBuffers,start,count,0,m);return c.startRendering();};
      const actual=await render(true),silent=await render(false);let maxAbsError=0,silentNegativeError=0;
      for(let channel=0;channel<2;channel++)for(let i=0;i<count;i++){maxAbsError=Math.max(maxAbsError,Math.abs(actual.getChannelData(channel)[i]-expected[channel][i]));silentNegativeError=Math.max(silentNegativeError,Math.abs(silent.getChannelData(channel)[i]-expected[channel][i]));}
      const actualRms=Math.sqrt(actual.getChannelData(0).reduce((sum,n)=>sum+n*n,0)/count),expectedRms=Math.sqrt(expected[0].reduce((sum,n)=>sum+n*n,0)/count);
      return {maxAbsError,silentNegativeError,actualRms,expectedRms,diagnosticSamples:start===0?Array.from(actual.getChannelData(0)):undefined};
    })()`);
    const { diagnosticSamples, ...metrics } = result;
    windows.push({
      start,
      ...metrics,
      ...(diagnosticSamples
        ? { lagDiagnostic: diagnosePreviewSamples(diagnosticSamples, expected[0]!) }
        : {}),
    });
  }
  await page.evaluate('delete window.__gateP.oracleBuffers');
  const result = {
    label,
    windows,
    maxAbsError: Math.max(...windows.map((window) => window.maxAbsError)),
    negativeDetected: windows.some((window) => window.silentNegativeError > 0.005),
  };
  await writeFile(
    path.join(recoveryScratch, `compiler-oracle-${label}-${Date.now()}.json`),
    JSON.stringify(result, null, 2),
  );
  return result;
}
