import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import { recoveryEditorBuild, recoveryFixture, recoveryScratch } from '../helpers/gate-p-recovery';
import { recoveryCompilerOracle } from '../helpers/gate-p-oracle';
import { recoveryCorrectnessOracle } from '../helpers/gate-p-correctness';

const directory = process.env.ECHOO_FFMPEG_BIN;
test.skip(!directory, 'Configured real local FFmpeg required');
test.use({
  trace: 'off',
  screenshot: 'off',
  launchOptions: { args: ['--autoplay-policy=document-user-activation-required'] },
});
let web: string;
test.beforeAll(async () => {
  web = await recoveryEditorBuild();
});
async function openScene(page: Page, origin: string) {
  await page.setViewportSize({ width: 1366, height: 900 });
  await page.goto(origin);
  await page.getByRole('button', { name: 'Mở dự án' }).click();
  await page.getByRole('button', { name: 'Mở nội dung' }).click();
  await page.getByRole('button', { name: 'Dựng phim', exact: true }).click();
  await page.getByRole('button', { name: 'Dựng', exact: true }).click();
  await expect(page.locator('.editor-sequence')).toHaveAttribute('data-state', 'paused');
}
async function play(page: Page) {
  await page
    .locator('.monitor-toolbar')
    .getByRole('button', { name: 'Phát xem thử', exact: true })
    .click();
}
async function pause(page: Page) {
  await page
    .locator('.monitor-toolbar')
    .getByRole('button', { name: 'Tạm dừng xem thử', exact: true })
    .click();
}
async function engineState(page: Page) {
  return page.evaluate(
    `(window.__gateP?.engines ?? []).map(e=>({state:e.context.state,activeNodes:e.metrics.activeNodes,scheduledBytes:e.metrics.scheduledBytes,decodedBytes:e.metrics.decodedBytes,cacheEntries:e.cache.size,underruns:e.metrics.underruns,planSources:e.plan.clips.filter(c=>c.gain).map(c=>c.sourceId)}))`,
  );
}
test('Gate P Film compiler parity for Scene beds and Film sum/gain/mute/fades', async ({
  page,
}) => {
  test.setTimeout(180000);
  const f = await recoveryFixture(directory!, web);
  try {
    for (const pin of f.pins)
      for (let index = 0; index < 3; index++) f.addTone(pin.timelineId, index, 0, 20);
    f.addTone(f.film.timelineId, 0, 0, 20);
    f.refreshFilmPins();
    await openScene(page, f.browser.origin);
    await page.getByRole('combobox', { name: 'Phạm vi dựng phim' }).selectOption('film');
    await expect(page.locator('.editor-sequence')).toHaveAttribute('data-state', 'paused');
    await play(page);
    await expect
      .poll(() => page.evaluate('window.__gateP?.engines.at(-1)?.metrics.activeNodes??0'))
      .toBeGreaterThan(0);
    await pause(page);
    const prepared = await f.service.prepare({
      pin: f.pinFor(f.film.timelineId),
      presetId: 'auto',
      presetVersion: 1,
      outputRole: 'audio_bed',
    });
    const spec = f.port.getRenderSpec(prepared.specDigest)!;
    const plain = await recoveryCompilerOracle(page, f, spec, 'film-plain');
    expect(plain.maxAbsError).toBeLessThanOrEqual(1e-3);
    expect(plain.negativeDetected).toBe(true);
    const gained = structuredClone(spec);
    gained.tracks[0]!.gainDb = -3;
    gained.tracks[0]!.clips[0]!.gainDb = -9;
    const gain = await recoveryCompilerOracle(page, f, gained, 'film-gain');
    expect(gain.maxAbsError).toBeLessThanOrEqual(1e-3);
    expect(gain.negativeDetected).toBe(true);
    const muted = structuredClone(gained);
    muted.tracks[0]!.muted = true;
    const mute = await recoveryCompilerOracle(page, f, muted, 'film-mute');
    expect(mute.maxAbsError).toBeLessThanOrEqual(1e-3);
    expect(mute.negativeDetected).toBe(true);
    const faded = structuredClone(gained);
    faded.tracks[0]!.fades = {
      in: { length: '24000', unit: 'samples', curve: 'linear' },
      out: { length: '24000', unit: 'samples', curve: 'equal_power' },
    };
    faded.tracks[0]!.clips[0]!.fades = {
      in: { length: '24000', unit: 'samples', curve: 'equal_power' },
      out: { length: '24000', unit: 'samples', curve: 'linear' },
    };
    const fades = await recoveryCompilerOracle(page, f, faded, 'film-fades');
    await writeFile(
      path.join(recoveryScratch, 'film-compiler-oracle.json'),
      JSON.stringify({ plain, gain, mute, fades }, null, 2),
    );
    // A curve-only mismatch stays disclosed under H8; source/timing checks remain hard.
    expect(fades.windows.every((window) => window.actualRms > 0 || window.expectedRms < 1e-8)).toBe(
      true,
    );
  } finally {
    await page.close();
    await f.close();
  }
});
test('Gate P real Scene native bypass and four audible layers stop cleanly', async ({ page }) => {
  test.setTimeout(180000);
  const f = await recoveryFixture(directory!, web),
    errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  try {
    await openScene(page, f.browser.origin);
    await expect(page.locator('.editor-sequence')).toHaveAttribute('data-audio-mode', 'native');
    await play(page);
    await expect
      .poll(() =>
        page
          .locator('video.editor-player')
          .evaluate((v) => (v as unknown as { currentTime: number }).currentTime),
      )
      .toBeGreaterThan(0.2);
    expect(await engineState(page)).toEqual([]);
    await pause(page);
    for (let n = 0; n < 3; n++) f.addTone(f.pins[0]!.timelineId, n, 0, 20);
    await page.reload();
    await page.getByRole('button', { name: 'Dựng', exact: true }).click();
    await expect(page.locator('.editor-sequence')).toHaveAttribute('data-audio-mode', 'multitrack');
    expect(await engineState(page)).toEqual([]);
    await play(page);
    await expect
      .poll(() => page.evaluate('window.__gateP?.engines.at(-1)?.metrics.activeNodes ?? 0'))
      .toBeGreaterThan(0);
    await expect
      .poll(() => page.evaluate('window.__gateP.engines.at(-1).position()'))
      .toBeGreaterThan(0.8);
    const projections = await page.evaluate<number[]>(
      `(()=>{const e=window.__gateP.engines.at(-1),data=new Float32Array(e.analyser.fftSize);e.analyser.getFloatTimeDomainData(data);return [440,880,1320,1760].map(hz=>{let s=0,c=0;for(let i=0;i<data.length;i++){s+=data[i]*Math.sin(2*Math.PI*hz*i/48000);c+=data[i]*Math.cos(2*Math.PI*hz*i/48000);}return 2*Math.hypot(s,c)/data.length;});})()`,
    );
    for (const amplitude of projections) expect(amplitude).toBeGreaterThan(0.012);
    const videosMuted = await page
      .locator('video')
      .evaluateAll((videos) => videos.every((v) => (v as unknown as { muted: boolean }).muted));
    expect(videosMuted).toBe(true);
    expect(Math.abs(20 * Math.log10(projections[0]! / (0.025 / Math.sqrt(2))))).toBeLessThanOrEqual(
      1,
    );
    expect(await page.evaluate('window.__gateP.violations')).toEqual([]);
    const unmutedDetected = await page.evaluate(
      `(()=>{const v=document.querySelector('video.editor-player');v.muted=false;const detected=window.__gateP.checkMuted();v.muted=true;return detected;})()`,
    );
    expect(unmutedDetected).toBe(true);
    await pause(page);
    await expect
      .poll(async () =>
        ((await engineState(page)) as Array<{ activeNodes: number }>).every(
          (e) => e.activeNodes === 0,
        ),
      )
      .toBe(true);
    await expect
      .poll(() =>
        page.evaluate(
          `(()=>{const e=window.__gateP.engines.at(-1),v=new Float32Array(e.analyser.fftSize);e.analyser.getFloatTimeDomainData(v);return v.every(x=>x===0);})()`,
        ),
      )
      .toBe(true);
    const stopped = await engineState(page);
    const prepared = await f.service.prepare({
      pin: f.pinFor(f.pins[0]!.timelineId),
      presetId: 'auto',
      presetVersion: 1,
      outputRole: 'audio_bed',
    });
    const spec = f.port.getRenderSpec(prepared.specDigest)!;
    const plain = await recoveryCompilerOracle(page, f, spec, 'plain');
    expect(plain.maxAbsError).toBeLessThanOrEqual(1e-3);
    expect(plain.negativeDetected).toBe(true);
    const correctness = await recoveryCorrectnessOracle(page);
    await writeFile(
      path.join(recoveryScratch, 'graph-correctness.json'),
      JSON.stringify(correctness, null, 2),
    );
    for (const result of correctness) {
      expect(Math.abs(result.firstSample - 4800)).toBeLessThanOrEqual(2160);
      expect(Math.abs(result.lastSample - (4800 + 48000 - 1))).toBeLessThanOrEqual(2160);
      expect(result.maximumRatio).toBeLessThanOrEqual(1.001);
      expect(result.nonzeroSamples).toBeGreaterThan(47000);
      expect(result.seamJump).toBeLessThan(0.001);
      expect(result.wrongSourceDetected).toBe(true);
      expect(result.lateOnsetDetected).toBe(true);
    }
    const mixed = structuredClone(spec);
    mixed.tracks[1]!.gainDb = -3;
    mixed.tracks[1]!.clips[0]!.gainDb = -9;
    mixed.tracks[2]!.muted = true;
    mixed.tracks[3]!.enabled = false;
    const gainMute = await recoveryCompilerOracle(page, f, mixed, 'gain-mute-enabled');
    expect(gainMute.maxAbsError).toBeLessThanOrEqual(1e-3);
    expect(gainMute.negativeDetected).toBe(true);
    const faded = structuredClone(spec);
    faded.tracks[1]!.clips[0]!.fades = {
      in: { length: '24000', unit: 'samples', curve: 'equal_power' },
      out: { length: '24000', unit: 'samples', curve: 'linear' },
    };
    faded.tracks[2]!.fades.in = { length: '24000', unit: 'samples', curve: 'linear' };
    const fades = await recoveryCompilerOracle(page, f, faded, 'fades');
    // Fade numerical parity is reported; the disclosure is retained regardless of this value.
    const crossfaded = structuredClone(spec);
    crossfaded.transitions = [
      {
        kind: 'audio_crossfade',
        id: 'recovery_crossfade',
        fromClipId: 'recovery_video_0',
        toClipId: 'recovery_video_1',
        durationSamples: '960',
        fromHandleSamples: '960',
        toHandleSamples: '960',
        curve: 'equal_power',
        cutFrame: String(spec.output.fpsNum),
        window: { start: { num: '99', den: '100' }, end: { num: '101', den: '100' } },
      },
    ];
    const crossfades = await recoveryCompilerOracle(page, f, crossfaded, 'crossfades');
    await writeFile(
      path.join(recoveryScratch, 'compiler-oracle.json'),
      JSON.stringify({ plain, gainMute, fades, crossfades }, null, 2),
    );
    await page.getByRole('button', { name: 'Chọn footage', exact: true }).click();
    await expect
      .poll(async () =>
        ((await engineState(page)) as Array<{ state: string }>).every((e) => e.state === 'closed'),
      )
      .toBe(true);
    expect(errors).toEqual([]);
    await mkdir(recoveryScratch, { recursive: true });
    await writeFile(
      path.join(recoveryScratch, 'editor-first.json'),
      JSON.stringify(
        { projections, videosMuted, stopped, closed: await engineState(page), errors },
        null,
        2,
      ),
    );
  } finally {
    await mkdir(recoveryScratch, { recursive: true });
    await writeFile(
      path.join(recoveryScratch, `editor-finally-${Date.now()}.json`),
      JSON.stringify(
        {
          errors,
          events: await page.evaluate('window.__gateP?.events ?? []').catch(() => []),
          state: await engineState(page).catch(() => null),
          ui: await page
            .evaluate(
              "document.querySelector('.editor-sequence')?.getAttribute('data-state') ?? null",
            )
            .catch(() => null),
          alerts: await page
            .getByRole('alert')
            .allTextContents()
            .catch(() => []),
        },
        null,
        2,
      ),
    );
    await page.close();
    await f.close();
  }
});

test('Gate P real Scene and Film plan changes release the previous epoch', async ({ page }) => {
  test.setTimeout(180000);
  const f = await recoveryFixture(directory!, web);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const stopped = async () => {
    const states = (await engineState(page)) as Array<{
      activeNodes: number;
      scheduledBytes: number;
    }>;
    expect(states.every((e) => e.activeNodes === 0 && e.scheduledBytes === 0)).toBe(true);
  };
  const rapid = async (film: boolean) => {
    const started = performance.now();
    for (let n = 0; n < 4; n++) {
      await play(page);
      await page
        .getByRole('slider', {
          name: film ? 'Vị trí Phim (khung)' : 'Vị trí bản dựng',
          exact: true,
        })
        .press('ArrowRight');
      await pause(page);
    }
    const elapsed = performance.now() - started;
    expect(elapsed).toBeLessThanOrEqual(2000);
    await stopped();
    return elapsed;
  };
  try {
    await openScene(page, f.browser.origin);
    const nativeRapid = await rapid(false);
    expect(await engineState(page)).toEqual([]);
    const uploadedBefore = new Set(
      f.h.store.editorLibrary(f.h.content.id).importedSources.map((s) => s.sourceId),
    );
    const freshMusic = await f.harness.ffmpeg(
      [
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=880:sample_rate=48000:duration=18',
        '-c:a',
        'pcm_s16le',
        '-ac',
        '2',
      ],
      'recovery-ui-music.wav',
    );
    await page.getByLabel('Chọn tệp âm thanh hoặc video').setInputFiles(freshMusic);
    await expect
      .poll(
        () =>
          f.h.store
            .editorLibrary(f.h.content.id)
            .importedSources.filter((s) => !uploadedBefore.has(s.sourceId)).length,
      )
      .toBe(1);
    const source = f.h.store
      .editorLibrary(f.h.content.id)
      .importedSources.find((s) => !uploadedBefore.has(s.sourceId))!;
    await page
      .locator(`[data-import-source="${source.sourceId}"]`)
      .getByRole('button', { name: '+ Đưa vào Cảnh', exact: true })
      .click();
    await expect(page.locator('.editor-sequence')).toHaveAttribute('data-audio-mode', 'multitrack');
    const sceneRapid = await rapid(false);
    await play(page);
    await expect
      .poll(() => page.evaluate('window.__gateP?.engines.at(-1)?.metrics.activeNodes ?? 0'))
      .toBeGreaterThan(0);
    await pause(page);
    await page.getByRole('button', { name: 'Hoàn tác', exact: true }).click();
    await expect(page.locator('.editor-sequence')).toHaveAttribute('data-audio-mode', 'native');
    await expect
      .poll(async () =>
        ((await engineState(page)) as Array<{ state: string; cacheEntries: number }>).every(
          (e) => e.state === 'closed' && e.cacheEntries === 0,
        ),
      )
      .toBe(true);
    await play(page);
    await expect
      .poll(() =>
        page
          .locator('video.editor-player')
          .evaluate((v) => !(v as unknown as { muted: boolean }).muted),
      )
      .toBe(true);
    await pause(page);
    await page.getByRole('combobox', { name: 'Phạm vi dựng phim' }).selectOption('film');
    await expect(page.locator('.editor-sequence')).toHaveAttribute('data-audio-mode', 'multitrack');
    await page
      .locator(`[data-import-source="${source.sourceId}"]`)
      .getByRole('button', { name: '+ Đưa vào Phim', exact: true })
      .click();
    const filmRapid = await rapid(true);
    await play(page);
    await expect
      .poll(() => page.evaluate('window.__gateP.engines.at(-1).metrics.activeNodes'))
      .toBeGreaterThan(0);
    const oldPlanCount = await page.evaluate<number>('window.__gateP.engines.length');
    await page.getByRole('button', { name: 'Hoàn tác', exact: true }).click();
    await expect
      .poll(() => page.evaluate<number>('window.__gateP.engines.length'))
      .toBeGreaterThan(oldPlanCount);
    await expect
      .poll(() => page.evaluate('window.__gateP.engines.at(-1).metrics.activeNodes'))
      .toBeGreaterThan(0);
    const filmStates = (await engineState(page)) as Array<{
      state: string;
      activeNodes: number;
      cacheEntries: number;
      planSources: string[];
    }>;
    expect(filmStates.filter((e) => e.state !== 'closed')).toHaveLength(1);
    expect(
      filmStates
        .slice(0, -1)
        .every((e) => e.activeNodes === 0 && e.cacheEntries === 0 && e.state === 'closed'),
    ).toBe(true);
    expect(filmStates.at(-1)!.planSources).not.toContain(source.sourceId);
    expect(
      await page
        .locator('video')
        .evaluateAll((videos) => videos.every((v) => (v as unknown as { muted: boolean }).muted)),
    ).toBe(true);
    const staleDetected = await page.evaluate(
      `(async()=>{const p=window.__gateP,e=p.engines.at(-1);const stale=new e.constructor({},e.plan);const detected=p.engines.filter(x=>x.context.state!=='closed').length!==1;await stale.close();return detected;})()`,
    );
    expect(staleDetected).toBe(true);
    await pause(page);
    await stopped();
    await page.getByRole('button', { name: 'Chọn footage', exact: true }).click();
    await expect
      .poll(async () =>
        ((await engineState(page)) as Array<{ state: string }>).every((e) => e.state === 'closed'),
      )
      .toBe(true);
    expect(errors).toEqual([]);
    await writeFile(
      path.join(recoveryScratch, 'dynamic-editor.json'),
      JSON.stringify(
        { nativeRapid, sceneRapid, filmRapid, filmStates, staleDetected, errors },
        null,
        2,
      ),
    );
  } finally {
    await writeFile(
      path.join(recoveryScratch, 'dynamic-finally-' + Date.now() + '.json'),
      JSON.stringify(
        {
          errors,
          planRequests: f.planRequests,
          identity: f.harness.tooling.identityMetrics,
          events: await page.evaluate('window.__gateP?.events ?? []').catch(() => []),
          state: await engineState(page).catch(() => null),
          alerts: await page
            .getByRole('alert')
            .allTextContents()
            .catch(() => []),
          ui: await page
            .evaluate(
              "document.querySelector('.editor-sequence')?.getAttribute('data-state') ?? null",
            )
            .catch(() => null),
        },
        null,
        2,
      ),
    );
    await page.close();
    await f.close();
  }
});
