import path from 'node:path';
import { appendFile, writeFile } from 'node:fs/promises';
import { test, expect, type Page } from '@playwright/test';
import { recoveryEditorBuild, recoveryFixture, recoveryScratch } from '../helpers/gate-p-recovery';
import {
  recoveryAudioState,
  recoveryToneProbe,
  recoverySeek,
  installRecoverySyncObserver,
  recoverySyncEvidence,
  recoveryUnmountState,
} from '../helpers/gate-p-observer';

const directory = process.env.ECHOO_FFMPEG_BIN;
test.skip(!directory, 'Configured local real FFmpeg is required');
test.use({
  trace: 'off',
  screenshot: 'off',
  launchOptions: { args: ['--autoplay-policy=document-user-activation-required'] },
});
let web: string;
test.beforeAll(async () => {
  web = await recoveryEditorBuild();
});
async function open(page: Page, origin: string) {
  await page.setViewportSize({ width: 1366, height: 900 });
  await page.goto(origin);
  await page.getByRole('button', { name: 'Mở dự án' }).click();
  await page.getByRole('button', { name: 'Mở nội dung' }).click();
  await page.getByRole('button', { name: 'Dựng phim', exact: true }).click();
  await page.getByRole('button', { name: 'Dựng', exact: true }).click();
  await expect(page.locator('.editor-sequence')).toHaveAttribute('data-state', 'paused');
}
const play = (page: Page) =>
  page
    .locator('.monitor-toolbar')
    .getByRole('button', { name: 'Phát xem thử', exact: true })
    .click();
const pause = (page: Page) =>
  page
    .locator('.monitor-toolbar')
    .getByRole('button', { name: 'Tạm dừng xem thử', exact: true })
    .click();
async function stopped(page: Page, closed = false) {
  await expect
    .poll(async () =>
      (await recoveryAudioState(page)).every(
        (e) => e.activeNodes === 0 && e.scheduledBytes === 0 && (!closed || e.state === 'closed'),
      ),
    )
    .toBe(true);
  if (closed)
    await expect
      .poll(async () => {
        const registry = await recoveryUnmountState(page);
        return (
          registry.liveContexts === 0 &&
          registry.contextStates.every((state) => state === 'closed') &&
          registry.videos.every((video) => video.paused && video.muted)
        );
      })
      .toBe(true);
}
async function audibleAt(page: Page, seconds: number, film = false) {
  await recoverySeek(page, seconds, film);
  const measurement = recoveryToneProbe(page, seconds + 0.25);
  void measurement.catch(() => undefined);
  await play(page);
  const { position: measuredPosition, tones } = await measurement;
  expect(measuredPosition).toBeLessThan(seconds + 0.45);
  console.log(
    JSON.stringify({ gate: 'range-probe', requestedSeconds: seconds, measuredPosition, tones }),
  );
  await pause(page);
  await stopped(page);
  return tones;
}
function assertTone(tones: number[], present: number[]) {
  tones.forEach((amplitude, index) => {
    if (present.includes(index)) {
      const expected = index === 0 ? 0.025 / Math.sqrt(2) : 0.02;
      expect(Math.abs(20 * Math.log10(amplitude / expected))).toBeLessThanOrEqual(1);
    } else expect(amplitude).toBeLessThan(0.001);
  });
}

/** PO Option1 changes only H5's acceptance classification; the measurement oracle is frozen. */
function h5Tiers(rows: Array<{ cut: number; errorMs: number | null }>, expectedCuts: number) {
  const missingCuts = rows
    .filter((row) => row.errorMs === null || !Number.isFinite(row.errorMs))
    .map((row) => row.cut);
  const complete = rows.length === expectedCuts && missingCuts.length === 0;
  const targetMisses = rows.flatMap((row) =>
    row.errorMs !== null && Math.abs(row.errorMs) > 45
      ? [{ cut: row.cut, signedOffsetMs: row.errorMs }]
      : [],
  );
  if (!complete)
    return {
      complete,
      missingCuts,
      medianAbsoluteMs: null,
      worstAudioLeadingMs: null,
      worstAudioLaggingMs: null,
      hardPass: false,
      targetMet: false,
      targetMisses,
    };
  const values = rows.map((row) => row.errorMs!),
    absolute = values.map(Math.abs).sort((a, b) => a - b);
  const middle = Math.floor(absolute.length / 2),
    medianAbsoluteMs =
      absolute.length % 2 ? absolute[middle]! : (absolute[middle - 1]! + absolute[middle]!) / 2;
  const worstAudioLeadingMs = Math.max(0, ...values),
    worstAudioLaggingMs = Math.min(0, ...values);
  return {
    complete,
    missingCuts,
    medianAbsoluteMs,
    worstAudioLeadingMs,
    worstAudioLaggingMs,
    hardPass: medianAbsoluteMs <= 45 && worstAudioLeadingMs <= 90 && worstAudioLaggingMs >= -45,
    targetMet: targetMisses.length === 0,
    targetMisses,
  };
}

test('Gate P matrix real Scene/Film layers, ranges, muted states and editor lifecycle', async ({
  page,
}) => {
  test.setTimeout(240000);
  const f = await recoveryFixture(directory!, web, 30, 24, 48, { distinctScenes: true }),
    errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const evidence: Record<string, unknown> = {};
  try {
    expect(f.h.store.editorLibrary(f.h.content.id).scenes).toHaveLength(2);
    for (const pin of f.pins) {
      f.addTone(pin.timelineId, 0, 0, 4);
      f.addTone(pin.timelineId, 1, 1, 3);
      f.addTone(pin.timelineId, 2, 2, 2);
      f.addTone(pin.timelineId, 0, 0, 6, { muted: true });
      f.addTone(pin.timelineId, 1, 0, 6, { trackMuted: true });
      f.addTone(pin.timelineId, 2, 0, 6, { trackEnabled: false });
      f.addTone(pin.timelineId, 2, 0, 6, { enabled: false });
    }
    f.refreshFilmPins();
    const other = f.createFilm('Recovery Film B');
    await open(page, f.browser.origin);
    const scene = [];
    for (const [seconds, present] of [
      [0.5, [0, 1]],
      [1.5, [0, 1, 2]],
      [2.5, [0, 1, 2, 3]],
      [5.5, [0]],
    ] as const) {
      const tones = await audibleAt(page, seconds);
      assertTone(tones, [...present]);
      scene.push({ seconds, tones });
    }
    evidence.scene = scene;
    const ruler = page.getByRole('slider', { name: 'Vị trí bản dựng', exact: true }),
      began = performance.now();
    for (let n = 0; n < 10; n++) await ruler.press('ArrowLeft');
    evidence.tenSeekMs = performance.now() - began;
    expect(evidence.tenSeekMs as number).toBeLessThanOrEqual(2000);
    await stopped(page);
    await play(page);
    await expect
      .poll(() => page.evaluate<number>('window.__gateP.engines.at(-1).metrics.activeNodes'))
      .toBeGreaterThan(0);
    await page.evaluate(
      "Object.defineProperty(document,'visibilityState',{configurable:true,value:'hidden'});document.dispatchEvent(new Event('visibilitychange'));",
    );
    await stopped(page);
    await page.evaluate(
      "Object.defineProperty(document,'visibilityState',{configurable:true,value:'visible'});document.dispatchEvent(new Event('visibilitychange'));",
    );
    await stopped(page);
    await play(page);
    await page.getByRole('combobox', { name: 'Phạm vi dựng phim' }).selectOption('2');
    await stopped(page, true);
    await expect(page.locator('.editor-sequence')).toHaveAttribute('data-state', 'paused');
    assertTone(await audibleAt(page, 2.5), [0, 1, 2, 3]);
    await play(page);
    await page.getByRole('button', { name: 'Chọn footage', exact: true }).click();
    await stopped(page, true);
    evidence.afterShot = await recoveryAudioState(page);
    evidence.unmountRegistry = await recoveryUnmountState(page);
    evidence.unmountControls = await page.evaluate(
      `(()=>{const r=window.__gatePRegistry,fake={state:'running'};r.contexts.push(fake);const staleDetected=r.contexts.some(c=>c.state!=='closed');r.contexts.pop();const v=[...r.videos][0];v.muted=false;const unmutedDetected=[...r.videos].some(v=>!v.muted);v.muted=true;return {staleDetected,unmutedDetected};})()`,
    );
    expect(evidence.unmountControls).toEqual({ staleDetected: true, unmutedDetected: true });
    await page.getByRole('button', { name: 'Dựng', exact: true }).click();
    await page.getByRole('combobox', { name: 'Phạm vi dựng phim' }).selectOption('film');
    await expect(page.locator('.film-workspace')).toBeVisible();
    await page.getByRole('tab', { name: 'Bản dựng', exact: true }).click();
    await page
      .getByRole('combobox', { name: 'Bản Phim', exact: true })
      .selectOption(f.film.assemblyId);
    await expect(page.getByRole('combobox', { name: 'Bản Phim', exact: true })).toHaveValue(
      f.film.assemblyId,
    );
    await expect(page.locator('.editor-sequence')).toHaveAttribute('data-state', 'paused');
    const film = [];
    for (const [seconds, present] of [
      [2.5, [0, 1, 2, 3]],
      [5.5, [0]],
      [26.5, [0, 1, 2, 3]],
      [29.5, [0]],
    ] as const) {
      const tones = await audibleAt(page, seconds, true);
      assertTone(tones, [...present]);
      film.push({ seconds, tones });
    }
    evidence.film = film;
    await play(page);
    await page.getByRole('tab', { name: 'Bản dựng', exact: true }).click();
    expect(
      await page.getByRole('combobox', { name: 'Bản Phim', exact: true }).inputValue(),
    ).not.toBe(other.assemblyId);
    await page
      .getByRole('combobox', { name: 'Bản Phim', exact: true })
      .selectOption(other.assemblyId);
    await stopped(page, true);
    await expect(page.locator('.editor-sequence')).toHaveAttribute('data-state', 'paused');
    await recoverySeek(page, 46, true);
    await play(page);
    await expect(page.locator('.editor-sequence')).toHaveAttribute('data-state', 'finished');
    await stopped(page);
    await recoverySeek(page, 0, true);
    await play(page);
    await expect
      .poll(() => page.evaluate<number>('window.__gateP.engines.at(-1).metrics.activeNodes'))
      .toBeGreaterThan(0);
    await pause(page);
    await page.route('**/preview-audio-chunks?*', (route) =>
      route.fulfill({
        status: 409,
        contentType: 'application/json',
        body: '{"error":{"code":"PREVIEW_AUDIO_UNAVAILABLE"}}',
      }),
    );
    await recoverySeek(page, 20, true);
    await play(page);
    await expect(
      page.getByRole('alert').filter({ hasText: 'Không phát được bản trộn âm thanh' }),
    ).toBeVisible();
    await stopped(page, true);
    expect(
      await page
        .locator('video')
        .evaluateAll((videos) => videos.every((v) => (v as unknown as { muted: boolean }).muted)),
    ).toBe(true);
    evidence.runtimeFailure = await recoveryAudioState(page);
    expect(errors).toEqual([]);
    evidence.errors = errors;
    await writeFile(
      path.join(recoveryScratch, 'layers-lifecycle.json'),
      JSON.stringify(evidence, null, 2),
    );
  } finally {
    if (!page.isClosed()) evidence.finalStates = await recoveryAudioState(page);
    await writeFile(
      path.join(recoveryScratch, `layers-lifecycle-${Date.now()}.json`),
      JSON.stringify(evidence, null, 2),
    );
    await page.close();
    await f.close();
  }
});

const h5Cases = [
  ...[24, 30].map((fps) => ({ fps, offsetMs: 0, role: 'zero-control', run: 0 })),
  ...[24, 30].flatMap((fps) =>
    [1, 2, 3].map((run) => ({ fps, offsetMs: 0, role: 'verification', run })),
  ),
  ...[24, 30].map((fps) => ({ fps, offsetMs: 80, role: 'offset-control', run: 0 })),
];
for (const { fps, offsetMs, role, run } of h5Cases)
  test(`Gate P frame-coded 20-cut sync at ${fps} fps — ${role} run${run} audio offset ${offsetMs}ms`, async ({
    page,
  }) => {
    test.setTimeout(180000);
    const f = await recoveryFixture(directory!, web, fps),
      errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    try {
      f.addTone(f.pins[0]!.timelineId, 0, 0, 20, { muted: true });
      await open(page, f.browser.origin);
      await page.evaluate(`globalThis.__gatePAudioOffsetSeconds=${offsetMs / 1000}`);
      await installRecoverySyncObserver(page, fps);
      await play(page);
      await expect
        .poll(
          () =>
            page.evaluate<number>(
              '(()=>{const e=window.__gateP?.engines.at(-1);return e?.isPlaying()?e.position():0})()',
            ),
          { timeout: 40000 },
        )
        .toBeGreaterThan(20.5);
      const evidence = await recoverySyncEvidence(
        page,
        Array.from({ length: 20 }, (_, i) => i + 1),
      );
      const tiers = h5Tiers(evidence.rows, 20);
      await writeFile(
        path.join(
          recoveryScratch,
          `sync-po-${process.env.ECHOO_GATE_P_H5_PHASE ?? 'controlled-revert'}-${fps}-${offsetMs}-${role}-run${run}-${Date.now()}.json`,
        ),
        JSON.stringify(
          {
            fps,
            offsetMs,
            role,
            run,
            signConvention:
              'video expectedDisplayTime minus audio output time; positive = audio leads video',
            h5Acceptance:
              'PO provisional HARD: median abs <=45ms; positive <=90ms; negative >=-45ms. TARGET abs <=45ms each cut.',
            tiers,
            methodology:
              'PO preregistered pixel-first callback expectedDisplayTime; original metadata-based detector retained side by side',
            zeroOffsetControl: offsetMs === 0 ? tiers.hardPass : null,
            audioOffsetDetected: offsetMs
              ? evidence.rows.some((row) => row.errorMs !== null && Math.abs(row.errorMs) > 45)
              : null,
            ...evidence,
            errors,
          },
          null,
          2,
        ),
      );
      expect(evidence.frameErrors).toEqual([]);
      expect(evidence.frameControls).toEqual({
        valid: true,
        lateDetected: true,
        wrongSourceDetected: true,
      });
      for (const row of evidence.rows) {
        expect(row.audioMs).not.toBeNull();
        expect(row.videoMs).not.toBeNull();
        expect(row.oldVideoMs).not.toBeNull();
      }
      if (offsetMs === 0) expect(tiers.hardPass).toBe(true);
      if (offsetMs) expect(evidence.rows.some((row) => Math.abs(row.errorMs ?? 0) > 45)).toBe(true);
      expect(() => {
        const invalid = { ...evidence.rows[0]!, errorMs: 80 };
        expect(Math.abs(invalid.errorMs)).toBeLessThanOrEqual(45);
      }).toThrow();
      await pause(page);
      await stopped(page);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
      await f.close();
    }
  });

test('Gate P real-time 10-minute Scene and 60-minute Film memory/continuity', async ({ page }) => {
  test.setTimeout(1200000);
  const f = await recoveryFixture(directory!, web, 30, 602, 3600, {
      distinctScenes: true,
      audioSourceSeconds: 120,
      videoClipSeconds: 2,
      secondSceneSeconds: 598,
    }),
    errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const progressFile = path.join(recoveryScratch, `h7-progress-${Date.now()}.ndjson`);
  let lastProgress = -Infinity;
  const progress = async (
    stage: string,
    position: number,
    states: Awaited<ReturnType<typeof recoveryAudioState>>,
  ) => {
    if (performance.now() - lastProgress < 30000) return;
    lastProgress = performance.now();
    await appendFile(
      progressFile,
      JSON.stringify({
        stage,
        position,
        states: states.map((e) => ({
          state: e.state,
          activeNodes: e.activeNodes,
          scheduledBytes: e.scheduledBytes,
          decodedBytes: e.decodedBytes,
          peakDecodedBytes: e.peakDecodedBytes,
          underruns: e.underruns,
          evictions: e.evictions,
          aborts: e.aborts,
        })),
      }) + '\n',
    );
  };
  try {
    for (const [index, pin] of f.pins.entries())
      for (let at = 0; at < (index === 0 ? 602 : 598); at += 120)
        for (let tone = 0; tone < 3; tone++)
          f.addTone(pin.timelineId, tone, at, Math.min(120, (index === 0 ? 602 : 598) - at));
    f.refreshFilmPins();
    await open(page, f.browser.origin);
    await installRecoverySyncObserver(page, 30);
    await play(page);
    await expect
      .poll(
        async () => {
          const states = await recoveryAudioState(page);
          expect(errors).toEqual([]);
          expect(
            states.every((e) => e.underruns === 0 && e.peakDecodedBytes <= 128 * 1024 * 1024),
          ).toBe(true);
          expect(
            await page
              .getByRole('alert')
              .filter({ hasText: 'Không phát được bản trộn âm thanh' })
              .count(),
          ).toBe(0);
          const at = await page.evaluate<number>(
            '(()=>{const e=window.__gateP?.engines.at(-1);return e?.isPlaying()?e.position():0})()',
          );
          await progress('scene', at, states);
          return at;
        },
        { timeout: 650000, intervals: [1000] },
      )
      .toBeGreaterThan(600.25);
    const scene = await recoverySyncEvidence(page, [1, 20, 120, 240, 360, 480, 600]);
    await writeFile(
      path.join(recoveryScratch, 'long-scene.json'),
      JSON.stringify({ scene, states: await recoveryAudioState(page), errors }, null, 2),
    );
    const sceneTiers = h5Tiers(scene.rows, 7);
    await writeFile(
      path.join(recoveryScratch, `long-scene-h5-tiers-${Date.now()}.json`),
      JSON.stringify(sceneTiers, null, 2),
    );
    for (const row of scene.rows) {
      expect(row.audioMs).not.toBeNull();
      expect(row.videoMs).not.toBeNull();
    }
    expect(sceneTiers.hardPass).toBe(true);
    expect(scene.frameErrors).toEqual([]);
    expect(scene.frameControls).toEqual({
      valid: true,
      lateDetected: true,
      wrongSourceDetected: true,
    });
    expect(scene.memory.length).toBeGreaterThanOrEqual(590);
    expect(scene.memory.some((sample) => sample.evictions > 0)).toBe(true);
    const tail = scene.memory.filter((sample) => sample.position >= 240);
    expect(tail.at(-1)!.decodedBytes).toBeLessThanOrEqual(
      Math.max(...tail.slice(0, 60).map((sample) => sample.decodedBytes)) + 4 * 480000 * 8,
    );
    await pause(page);
    await stopped(page);
    await page.getByRole('combobox', { name: 'Phạm vi dựng phim' }).selectOption('film');
    await stopped(page, true);
    await expect(page.locator('.editor-sequence')).toHaveAttribute('data-state', 'paused');
    const seekStates = [];
    for (const at of [0, 180, 600, 900, 1200, 1800, 2400, 3000, 3590]) {
      await recoverySeek(page, at, true);
      await play(page);
      await expect
        .poll(() =>
          page.evaluate<number>(
            '(()=>{const e=window.__gateP?.engines.at(-1);return e?.isPlaying()?e.position():0})()',
          ),
        )
        .toBeGreaterThan(at + 0.25);
      seekStates.push({ at, states: await recoveryAudioState(page) });
      await pause(page);
      await stopped(page);
    }
    await recoverySeek(page, 0, true);
    await installRecoverySyncObserver(page, 30);
    await play(page);
    await expect
      .poll(
        async () => {
          const states = await recoveryAudioState(page);
          expect(
            states.every((e) => e.underruns === 0 && e.peakDecodedBytes <= 128 * 1024 * 1024),
          ).toBe(true);
          expect(errors).toEqual([]);
          const at = await page.evaluate<number>(
            '(()=>{const e=window.__gateP?.engines.at(-1);return e?.isPlaying()?e.position():0})()',
          );
          await progress('film', at, states);
          return at;
        },
        { timeout: 340000, intervals: [1000] },
      )
      .toBeGreaterThan(300.25);
    const film = await recoverySyncEvidence(page, [1, 120, 240, 300]);
    await pause(page);
    await stopped(page);
    await page.getByRole('button', { name: 'Chọn footage', exact: true }).click();
    await stopped(page, true);
    await writeFile(
      path.join(recoveryScratch, 'long-film.json'),
      JSON.stringify(
        { durationSeconds: 3600, seekStates, film, states: await recoveryAudioState(page), errors },
        null,
        2,
      ),
    );
    expect(film.memory.length).toBeGreaterThanOrEqual(290);
    expect(
      film.memory.every(
        (sample) => sample.peakDecodedBytes <= 128 * 1024 * 1024 && sample.underruns === 0,
      ),
    ).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
    await f.close();
  }
});
