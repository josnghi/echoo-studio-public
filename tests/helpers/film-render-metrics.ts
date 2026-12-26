import { open, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect } from 'vitest';
import { EchooApplication } from '../../packages/application/src/index';
import { StudioRenderService } from '../../packages/application/src/studio-render';
import {
  observeFilmWork,
  filmAsyncPhase,
  type FilmWorkMark,
} from '../../packages/application/src/film-work';
import { LocalRenderSupervisor } from '../../apps/control-plane/src/local-render';
import type { FilmRenderSpecV1 } from '../../packages/contracts/src/editor-render';
import { FilmRenderProbe } from './film-render-probe';
import type { realFilmFixture } from './film-render-real';
type Fixture = Awaited<ReturnType<typeof realFilmFixture>>;

function phaseTimes(marks: FilmWorkMark[]) {
  const active = new Map<number, FilmWorkMark>(),
    times: Record<string, number> = {};
  for (const mark of marks) {
    if (mark.kind === 'enter') active.set(mark.id, mark);
    if (mark.kind === 'exit') {
      const first = active.get(mark.id);
      if (first) {
        times[mark.label] = (times[mark.label] ?? 0) + mark.at - first.at;
        active.delete(mark.id);
      }
    }
  }
  return times;
}
export async function measureRealFilm300(f: Fixture, directory: string, fixtureMs: number) {
  const service = new StudioRenderService(
      f.port,
      f.editor,
      f.harness.tooling,
      () => directory,
      f.assets,
    ),
    supervisor = new LocalRenderSupervisor(
      f.port,
      service,
      f.harness.tooling,
      f.assets,
      f.workRoot,
      { clock: f.clock, scheduler: f.scheduler },
    );
  const initialIdentityMetrics = { ...f.harness.tooling.identityMetrics },
    cpuStarted = process.cpuUsage();
  const started = performance.now(),
    stages: Record<string, number> = {},
    processes: Array<{
      job: number;
      wallMs: number;
      inputs: number;
      argvChars: number;
      peakRssBytes: number | null;
      encode: boolean;
    }> = [],
    jobs: Array<{
      ordinal: number;
      wallMs: number;
      encodeMs: number;
      nonEncodeMs: number;
      phases: Record<string, number>;
    }> = [];
  let currentJob = -1,
    encoderWall = 0,
    finalInputs = 0,
    finalArgvChars = 0;
  f.harness.benchmarkRenders = true;
  f.harness.renderProcessObserver = (metrics) => {
    encoderWall += metrics.wallMs;
    if (currentJob === 600) {
      finalInputs = metrics.inputCount;
      finalArgvChars = metrics.argvChars;
    }
    processes.push({
      job: currentJob,
      wallMs: metrics.wallMs,
      inputs: metrics.inputCount,
      argvChars: metrics.argvChars,
      peakRssBytes: metrics.peakRssBytes,
      encode: true,
    });
  };
  const verify = f.harness.tooling.verify.bind(f.harness.tooling);
  f.harness.tooling.verify = (directory, full) =>
    filmAsyncPhase('render.binaryHash', () => verify(directory, full));
  const timed = async <T>(name: string, operation: () => Promise<T>) => {
    const start = performance.now();
    try {
      return await operation();
    } finally {
      stages[name] = performance.now() - start;
    }
  };
  const request = f.request(),
    preflight = await timed('preflight', () =>
      service.preflight({ pin: request.pin, outputRole: 'muxed' }),
    );
  expect(preflight.ready).toBe(true);
  const prepared = await timed('prepare', () => service.prepare(request)),
    job = await timed('submit', () => service.submit({ specDigest: prepared.specDigest })),
    spec = f.port.getRenderSpec(prepared.specDigest) as FilmRenderSpecV1;
  for (let i = 0; i < 601; i++) {
    currentJob = i;
    encoderWall = 0;
    const marks: FilmWorkMark[] = [],
      start = performance.now();
    expect(
      await observeFilmWork(
        (mark) => marks.push(mark),
        () => supervisor.processNext(),
      ),
    ).toBe(true);
    if (i === 0)
      expect(
        processes.find((p) => p.encode)?.peakRssBytes,
        'FFmpeg benchmark peak RSS',
      ).toBeGreaterThan(0);
    const wallMs = performance.now() - start;
    jobs.push({
      ordinal: i,
      wallMs,
      encodeMs: encoderWall,
      nonEncodeMs: Math.max(0, wallMs - encoderWall),
      phases: phaseTimes(marks),
    });
    if (i % 10 === 0 || !processes.at(-1)?.peakRssBytes)
      await writeFile(
        path.resolve('tmp/wave2-real-film-300-progress.json'),
        JSON.stringify(
          {
            jobsProcessed: i + 1,
            wallMs: performance.now() - started,
            lastJob: jobs.at(-1),
            stages,
            jobs,
            processes,
          },
          null,
          2,
        ),
      );
    expect(
      processes.at(-1)?.peakRssBytes,
      `native FFmpeg process ${String(i)} RSS`,
    ).toBeGreaterThan(0);
  }
  const completed = f.port.getRenderJob(job.id)!;
  expect(completed.state).toBe('completed');
  const encodeProcesses = processes.filter((p) => p.encode);
  expect(encodeProcesses).toHaveLength(601);
  expect(finalInputs).toBe(2);
  expect(finalArgvChars).toBeLessThanOrEqual(8000);
  const average = (values: number[]) => values.reduce((sum, n) => sum + n, 0) / values.length;
  const first10 = average(jobs.slice(0, 10).map((j) => j.nonEncodeMs)),
    last10 = average(jobs.slice(590, 600).map((j) => j.nonEncodeMs));
  expect(last10).toBeLessThanOrEqual(first10 * 1.5);
  const stored = f.h.db
      .prepare('SELECT internal_relative_path FROM studio_derived_assets WHERE id=?')
      .get(completed.assetId)!,
    file = await f.assets.managedAssetPath(String(stored.internal_relative_path)),
    inspection = await f.harness.tooling.inspectRender(directory, file);
  expect(inspection.streams.find((s) => s.kind === 'video')!.frames).toBe('9000');
  expect(inspection.decodedSamples).toBe(14400000);
  expect(Math.abs(inspection.firstAudioTime!)).toBeLessThanOrEqual(0.001);
  const rgb = await new FilmRenderProbe(f.harness).rgbAll(file, 'product-300-all.rgb');
  expect(rgb).toHaveLength(9000);
  let rgbError = 0;
  for (let n = 0; n < 9000; n++) {
    const local = n % 30,
      variant = Math.floor(n / 30) % 3,
      color = [16 + 30 * (local % 8), 16 + 30 * Math.floor(local / 8), 80 + 40 * variant];
    for (let c = 0; c < 3; c++) rgbError = Math.max(rgbError, Math.abs(rgb[n]![c]! - color[c]!));
  }
  expect(rgbError).toBeLessThanOrEqual(12);
  const referenceBeds: Buffer[] = [],
    bedHashes: string[] = [];
  for (const span of spec.spans) {
    if (span.kind !== 'scene') continue;
    const part = spec.parts[span.bedPart]!,
      asset = f.port.renderPartAsset(part.digest, 'audio_bed')!;
    if (referenceBeds.length < 3) {
      const file = await f.assets.managedAssetPath(asset.internalRelativePath);
      referenceBeds.push(
        await readFile(await f.harness.pcm(file, `scale-bed-${referenceBeds.length}.pcm`)),
      );
      bedHashes.push(asset.sha256);
    } else expect(asset.sha256).toBe(bedHashes[(Number(span.startFrame) / 30) % 3]);
  }
  const pcm = await f.harness.pcm(file, 'product-300-final.pcm'),
    output = await open(pcm, 'r'),
    lags: number[] = [];
  try {
    for (let scene = 1; scene < 300; scene++) {
      const center = scene * 48000,
        half = 960,
        maxLag = 48,
        window = Buffer.alloc((2 * half + 2 * maxLag) * 8);
      await output.read(window, 0, window.length, (center - half - maxLag) * 8);
      let best = -Infinity,
        bestLag = 0;
      for (let lag = -maxLag; lag <= maxLag; lag++) {
        let dot = 0,
          energy = 0,
          refEnergy = 0;
        for (let n = -half; n < half; n++) {
          const source = n < 0 ? referenceBeds[(scene - 1) % 3]! : referenceBeds[scene % 3]!,
            sample = n < 0 ? 48000 + n : n,
            ref = source.readFloatLE(sample * 8),
            actual = window.readFloatLE((n + half + maxLag + lag) * 8);
          dot += ref * actual;
          energy += actual * actual;
          refEnergy += ref * ref;
        }
        const correlation = dot / Math.sqrt(energy * refEnergy);
        if (correlation > best) {
          best = correlation;
          bestLag = lag;
        }
      }
      lags.push(bestLag);
      expect(Math.abs(bestLag)).toBeLessThanOrEqual(48);
    }
  } finally {
    await output.close();
  }
  expect(Math.abs(lags.at(-1)! - lags[0]!)).toBeLessThanOrEqual(48);
  const lineage = f.h.db
    .prepare('SELECT source_kind FROM studio_derived_asset_sources WHERE derived_asset_id=?')
    .all(completed.assetId);
  expect(lineage).toHaveLength(600);
  expect(lineage.every((r) => r.source_kind === 'derived_asset')).toBe(true);
  const d9Ms = jobs.slice(0, 600).reduce((sum, j) => sum + (j.phases['render.binaryHash'] ?? 0), 0),
    nonEncodeMs = jobs.slice(0, 600).reduce((sum, j) => sum + j.nonEncodeMs, 0);
  const app = new EchooApplication(f.h.store, f.assets, undefined, f.assets);
  app.configureRender(service);
  const partPaths = new Set(
    spec.parts.map((part) => f.port.renderPartAsset(part.digest, part.role)!.internalRelativePath),
  );
  const originalOpen = f.assets.openManagedAsset.bind(f.assets);
  let partFileReadsOnOpen = 0;
  f.assets.openManagedAsset = async (relative) => {
    if (partPaths.has(relative)) partFileReadsOnOpen++;
    return originalOpen(relative);
  };
  const openStarted = performance.now();
  try {
    const result = await app.studioManagedAssetOpen(completed.assetId!);
    expect(result.status).toBe('ok');
    if (result.status === 'ok') await result.delivery.close();
    expect(partFileReadsOnOpen).toBe(0);
  } finally {
    f.assets.openManagedAsset = originalOpen;
  }
  const completedFilmOpenMs = performance.now() - openStarted;
  const identityMetrics = Object.fromEntries(
    Object.entries(f.harness.tooling.identityMetrics).map(([key, value]) => [
      key,
      value - initialIdentityMetrics[key as keyof typeof initialIdentityMetrics],
    ]),
  );
  const report = {
    complete: true,
    identityMetrics,
    processCpuMicroseconds: process.cpuUsage(cpuStarted),
    completedFilmOpenMs,
    partFileReadsOnOpen,
    distinctScenePins: 300,
    sourceVariants: 3,
    fixtureMs,
    stages,
    jobs,
    processes,
    first10NonEncodeMs: first10,
    last10NonEncodeMs: last10,
    overheadRatio: last10 / first10,
    d9Ms,
    d9ShareOfNonEncode: d9Ms / nonEncodeMs,
    finalInputs,
    finalArgvChars,
    frames: 9000,
    samples: 14400000,
    rgbError,
    joinLags: lags,
    firstAudioTime: inspection.firstAudioTime,
    lineageRows: lineage.length,
    wallMs: performance.now() - started,
  };
  await writeFile(
    path.resolve('tmp/wave2-real-film-300-progress.json'),
    JSON.stringify({ ...report, complete: false, productCompleted: true }, null, 2),
  );
  expect(encodeProcesses.every((p) => p.peakRssBytes !== null && p.peakRssBytes > 0)).toBe(true);
  await writeFile(
    path.resolve('tmp/wave2-real-film-300-progress.json'),
    JSON.stringify(report, null, 2),
  );
  await writeFile(path.resolve('tmp/wave3a-rev3/a3-real300.json'), JSON.stringify(report, null, 2));
  return report;
}
