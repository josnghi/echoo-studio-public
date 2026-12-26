import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { recoveryEditorBuild } from '../helpers/gate-p-recovery';
import { gateMixFixture, mixScratch } from '../helpers/gate-m-fixture';
import { gateMixOracle } from '../helpers/gate-m-oracle';
import { auditV10 } from '../helpers/v10-audit';
import { previewAudioPlan } from '../../packages/domain/src/preview-audio-plan';
import { isFilmRenderSpec } from '../../packages/contracts/src/editor-render';

const directory = process.env.ECHOO_FFMPEG_BIN;
test.skip(!directory, 'Real local FFmpeg is required');
test.use({ trace: 'off', screenshot: 'off', actionTimeout: 15000 });
let web: string;
test.beforeAll(async () => {
  web = await recoveryEditorBuild();
  await mkdir(mixScratch, { recursive: true });
});
async function play(page: Page) {
  await page
    .locator('.monitor-toolbar')
    .getByRole('button', { name: 'Phát xem thử', exact: true })
    .click();
  await expect
    .poll(() => page.evaluate('window.__gateP?.engines.at(-1)?.isPlaying() ?? false'))
    .toBe(true);
}
async function pause(page: Page) {
  const button = page
    .locator('.monitor-toolbar')
    .getByRole('button', { name: 'Tạm dừng xem thử', exact: true });
  if (await button.count()) await button.click();
}
async function lifecycle(page: Page, label: string) {
  await play(page);
  await expect
    .poll(() => page.evaluate('window.__gateP.engines.at(-1).position()'))
    .toBeGreaterThan(0.3);
  await pause(page);
  await page
    .locator('.monitor-toolbar')
    .getByRole('button', { name: 'khung ▶', exact: true })
    .click();
  await play(page);
  await expect
    .poll(() =>
      page.evaluate(
        '(()=>{const e=window.__gateP.engines.at(-1),v=new Float32Array(e.analyser.fftSize);e.analyser.getFloatTimeDomainData(v);return Math.sqrt(v.reduce((s,n)=>s+n*n,0)/v.length);})()',
      ),
    )
    .toBeGreaterThan(1e-4);
  const playingState = await page.evaluate<{ engines: number; videos: number }>(
    "({engines:window.__gateP.engines.filter(e=>e.context.state!=='closed').length,videos:[...document.querySelectorAll('video')].filter(v=>!v.paused&&!v.ended).length})",
  );
  expect(playingState.engines).toBeLessThanOrEqual(1);
  expect(playingState.videos).toBeLessThanOrEqual(1);
  await pause(page);
  const state = await page.evaluate<{
    activePreviewEngines: number;
    playingVideoElements: number;
    createdContexts: number;
    closedContexts: number;
    violations: string[];
  }>(
    `(()=>{const p=window.__gateP,contexts=window.__gatePRegistry.contexts;return {activePreviewEngines:p.engines.filter(e=>e.context.state!=='closed').length,playingVideoElements:[...document.querySelectorAll('video')].filter(v=>!v.paused&&!v.ended).length,createdContexts:contexts.length,closedContexts:contexts.filter(c=>c.state==='closed').length,violations:p.violations};})()`,
  );
  await writeFile(
    path.join(mixScratch, `lifecycle-${label}.json`),
    JSON.stringify({ ...state, playingState, seekVerified: true }, null, 2),
  );
  expect(state.activePreviewEngines).toBeLessThanOrEqual(1);
  expect(state.playingVideoElements).toBeLessThanOrEqual(1);
  expect(state.closedContexts).toBeGreaterThanOrEqual(state.createdContexts - 1);
  expect(state.violations).toEqual([]);
}
async function layout(page: Page, mode: string) {
  for (const size of [
    { width: 1366, height: 768 },
    { width: 1835, height: 831 },
  ]) {
    await page.setViewportSize(size);
    for (const tab of ['Thuộc tính', 'Âm thanh']) {
      await page.getByRole('tab', { name: tab, exact: true }).click();
      await page.evaluate(
        "new Promise(resolve => requestAnimationFrame(() => { document.activeElement?.blur(); document.querySelectorAll('.footage-inspector-panel,.scene-inspector,.film-inspector,.clip-inspector').forEach(el=>el.scrollTop=0); requestAnimationFrame(resolve); }))",
      );
      const targets = await page.evaluate(
        "[...document.querySelectorAll('.range-handle,.overlay-add,.take-row-icons button,.trim-row button,.clip-trim-row button,.cut-block[data-focused=true] .cut-trim')].map(el=>{const b=el.getBoundingClientRect();return {className:el.className,label:el.getAttribute('aria-label'),x:b.x,y:b.y,width:b.width,height:b.height,hit:document.elementFromPoint(b.x+b.width/2,b.y+b.height/2)?.outerHTML.slice(0,180)};})",
      );
      const audit = await auditV10(page);
      const overflow = await page.locator('[role="tabpanel"]').evaluate((el) => {
        const node = el as unknown as { scrollWidth: number; clientWidth: number };
        return node.scrollWidth > node.clientWidth;
      });
      await writeFile(
        path.join(
          mixScratch,
          `layout-${mode}-${size.width}-${tab === 'Âm thanh' ? 'audio' : 'properties'}.json`,
        ),
        JSON.stringify({ audit, overflow, targets }, null, 2),
      );
      await page.screenshot({
        path: path.join(
          mixScratch,
          `layout-${mode}-${size.width}-${tab === 'Âm thanh' ? 'audio' : 'properties'}.png`,
        ),
      });
      expect(audit.issues).toEqual([]);
      expect(overflow).toBe(false);
    }
  }
}

test('Gate M real Shot → Scene → Film mix, crossfade, pinned dialogue ducking, lifecycle and V10', async ({
  page,
}) => {
  test.setTimeout(600000);
  const f = await gateMixFixture(directory!, web),
    errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const prepare = async (timelineId: string) => {
    const prepared = await f.service.prepare({
      pin: f.pinFor(timelineId),
      presetId: 'auto',
      presetVersion: 1,
      outputRole: 'audio_bed',
    });
    return f.port.getRenderSpec(prepared.specDigest)!;
  };
  try {
    // Actual untrimmed source bounds: both domain/persistence and UI must refuse.
    expect(() =>
      f.edit(f.shot.timelineId, [{ kind: 'setTransition', transition: f.transition() }]),
    ).toThrowError(expect.objectContaining({ code: 'EDITOR_HANDLE_TOO_SHORT' }));
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(f.browser.origin);
    await page.getByRole('button', { name: 'Mở dự án' }).click();
    await page.getByRole('button', { name: 'Mở nội dung' }).click();
    await page.getByRole('button', { name: 'Dựng phim', exact: true }).click();
    await expect(page.locator('.cut-block')).toHaveCount(2);
    await page.locator('.cut-block').nth(1).getByRole('button').first().click();
    await expect(page.getByRole('button', { name: 'Lưu crossfade âm thanh' })).toBeDisabled();
    f.trimHandles();
    await page.reload();
    await page.getByRole('button', { name: 'Chọn footage', exact: true }).click();
    await expect(page.locator('.cut-block')).toHaveCount(2);
    for (let i = 0; i < 2; i++) {
      await page.locator('.cut-block').nth(i).getByRole('button').first().click();
      await page.getByLabel('Gain (dB)', { exact: true }).fill('-6');
      await page.getByLabel('Fade vào (khung)', { exact: true }).fill('3');
      await page.getByLabel('Fade ra (khung)', { exact: true }).fill('3');
      await page.getByLabel('Đường cong ra', { exact: true }).selectOption('equal_power');
      await page.getByLabel('Vai trò âm thanh', { exact: true }).selectOption('dialogue');
      await page.getByRole('button', { name: 'Lưu âm thanh', exact: true }).click();
      await expect.poll(() => f.audio()[i]!.gainDb).toBe(-6);
    }
    await expect(page.getByRole('button', { name: 'Lưu crossfade âm thanh' })).toBeEnabled();
    await page.getByRole('button', { name: 'Lưu crossfade âm thanh' }).click();
    await expect.poll(() => f.shotDoc().transitions.length).toBe(1);
    await expect(page.getByRole('button', { name: 'Gỡ crossfade âm thanh' })).toBeVisible();
    expect(
      f
        .shotDoc()
        .clips.filter((c) => c.lanes.includes('video'))
        .every((c) => c.gainDb === 0),
    ).toBe(true);
    await layout(page, 'shot');
    expect(await page.getByLabel('Gain (dB)', { exact: true }).count()).toBe(0);
    // Track M is the Shot audio tab's only mix edit; prove real output silence/unmute.
    await page.getByRole('button', { name: 'Tắt tiếng track', exact: true }).click();
    await expect.poll(() => f.shotDoc().tracks.find((t) => t.kind === 'audio')!.muted).toBe(true);
    await page.getByRole('button', { name: 'Xem thử bản dựng', exact: true }).click();
    await expect(page.locator('.editor-sequence')).toHaveAttribute('data-audio-mode', 'multitrack');
    await play(page);
    await expect
      .poll(() =>
        page.evaluate(
          `(()=>{const e=window.__gateP.engines.at(-1),v=new Float32Array(e.analyser.fftSize);e.analyser.getFloatTimeDomainData(v);return Math.max(...v.map(Math.abs));})()`,
        ),
      )
      .toBeLessThan(1e-7);
    await pause(page);
    const shotMuted = await gateMixOracle(page, f, await prepare(f.shot.timelineId), 'shot-muted');
    expect(shotMuted.windows.every((w) => w.expectedRms === 0 && w.rms === 0)).toBe(true);
    await page.getByRole('button', { name: 'Bật tiếng track', exact: true }).click();
    await expect.poll(() => f.shotDoc().tracks.find((t) => t.kind === 'audio')!.muted).toBe(false);
    await page.getByRole('button', { name: 'Xem thử bản dựng', exact: true }).click();
    await lifecycle(page, 'shot');
    const shot = await gateMixOracle(page, f, await prepare(f.shot.timelineId), 'shot-mix');
    expect(shot.maxError).toBeLessThanOrEqual(1e-3);
    expect(shot.windows.some((w) => w.expectedRms > 0.005 && w.rms > 0.005)).toBe(true);
    // Pin the edited Shot twice; never multiply the inherited clip gain again.
    f.pinShot();
    const music = f.addTone(f.sceneId, 0, 0, 8);
    const sceneMusic = f.sceneDoc().clips.find((c) => c.id === music)!;
    f.edit(f.sceneId, [
      {
        kind: 'setAudioRole',
        target: { kind: 'track', id: sceneMusic.trackId },
        audioRole: 'music',
      },
    ]);
    const boundary = f
      .sceneDoc()
      .clips.filter((c) => c.lanes.includes('audio'))
      .sort((a, b) => Number(a.startFrame) - Number(b.startFrame));
    const a = boundary.find(
        (c) =>
          c.compositionGroupId !== null && BigInt(c.startFrame) + BigInt(c.durationFrames) === 120n,
      )!,
      b = boundary.find((c) => c.compositionGroupId !== null && c.startFrame === '120')!;
    await page.getByRole('button', { name: 'Dựng', exact: true }).click();
    await page.getByRole('tab', { name: 'Âm thanh', exact: true }).click();
    const sceneBoundary = page
      .locator('.audio-crossfades fieldset')
      .filter({ hasText: 'Ranh giới âm thanh' })
      .first();
    await sceneBoundary.getByLabel('Độ dài crossfade (mẫu)', { exact: true }).fill('4801');
    await sceneBoundary.getByLabel('Đường cong crossfade', { exact: true }).selectOption('linear');
    await sceneBoundary
      .getByRole('button', { name: 'Lưu crossfade âm thanh', exact: true })
      .click();
    await expect
      .poll(
        () =>
          f.sceneDoc().transitions.find((t) => t.fromClipId === a.id && t.toClipId === b.id)?.kind,
      )
      .toBe('audio_crossfade');
    const musicSection = page.locator('.audio-mixer > section:has(> .audio-mix-controls)').last();
    await musicSection
      .locator(':scope > fieldset')
      .getByLabel('Gain (dB)', { exact: true })
      .fill('-3');
    await musicSection
      .locator(':scope > fieldset')
      .getByLabel('Fade vào (khung)', { exact: true })
      .fill('6');
    await musicSection
      .locator(':scope > fieldset')
      .getByRole('button', { name: 'Lưu âm thanh', exact: true })
      .click();
    await expect
      .poll(() => f.sceneDoc().tracks.find((t) => t.id === sceneMusic.trackId)!.gainDb)
      .toBe(-3);
    await musicSection.locator('details > summary').click();
    const sceneClipControls = musicSection.locator('details .audio-mix-controls');
    await sceneClipControls.getByLabel('Gain (dB)', { exact: true }).fill('-3');
    await sceneClipControls.getByLabel('Fade ra (khung)', { exact: true }).fill('6');
    await sceneClipControls.getByRole('button', { name: 'Lưu âm thanh', exact: true }).click();
    await expect.poll(() => f.sceneDoc().clips.find((c) => c.id === music)!.gainDb).toBe(-3);
    await page.getByRole('button', { name: 'Thêm ducking', exact: true }).click();
    await page
      .getByRole('group', { name: 'Nguồn thoại', exact: true })
      .getByRole('checkbox')
      .first()
      .check();
    await page
      .getByRole('group', { name: 'Nhạc được giảm', exact: true })
      .getByRole('checkbox')
      .first()
      .check();
    await page.getByLabel('Ngưỡng (dB)', { exact: true }).fill('-60');
    await page.getByRole('button', { name: 'Lưu ducking', exact: true }).click();
    await expect.poll(() => f.sceneDoc().ducking.length).toBe(1);
    await lifecycle(page, 'scene');
    await page.getByRole('button', { name: /Khác bản xuất/ }).click();
    await expect(
      page
        .getByRole('alertdialog')
        .getByText(/Ducking: xem thử xấp xỉ/)
        .first(),
    ).toBeVisible();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Đóng', exact: true }).click();
    const sceneSpec = await prepare(f.sceneId),
      scenePlan = previewAudioPlan(sceneSpec);
    for (const c of f
      .sceneDoc()
      .clips.filter((c) => c.compositionGroupId !== null && c.lanes.includes('audio')))
      expect(scenePlan.clips.find((v) => v.id === c.id)!.gain).toBeCloseTo(10 ** (-6 / 20), 8);
    const scene = await gateMixOracle(page, f, sceneSpec, 'scene-duck');
    expect(scene.maxError).toBeLessThan(0.015);
    expect(scene.disclosures.length).toBeGreaterThan(0);
    expect(
      Math.abs(scene.windows[1]!.expectedTones[0]! - shot.windows[1]!.expectedTones[0]!),
    ).toBeLessThan(1e-4);
    expect(scene.windows[1]!.expectedTones[1]!).toBeLessThan(
      scene.windows[6]!.expectedTones[1]! * 0.5,
    );
    expect(scene.windows[1]!.tones[1]!).toBeLessThan(scene.windows[6]!.tones[1]! * 0.5);
    await layout(page, 'scene');
    await page
      .locator('.editor-audio-row')
      .last()
      .getByRole('button', { name: 'Tắt tiếng track', exact: true })
      .click();
    await expect
      .poll(() => f.sceneDoc().tracks.find((t) => t.id === sceneMusic.trackId)!.muted)
      .toBe(true);
    await play(page);
    await pause(page);
    const sceneMuted = await gateMixOracle(page, f, await prepare(f.sceneId), 'scene-music-muted');
    expect(sceneMuted.windows.every((w) => w.expectedTones[1]! < 1e-4 && w.tones[1]! < 1e-4)).toBe(
      true,
    );
    await page
      .locator('.editor-audio-row')
      .last()
      .getByRole('button', { name: 'Bật tiếng track', exact: true })
      .click();
    await expect
      .poll(() => f.sceneDoc().tracks.find((t) => t.id === sceneMusic.trackId)!.muted)
      .toBe(false);
    // Film music uses a distinct frequency; pinned Scene dialogue is detector-only.
    f.refreshFilmPins();
    const filmMusic = f.addTone(f.film.timelineId, 2, 0, 16);
    expect(f.filmDoc().clips.find((c) => c.id === filmMusic)!.audioRole).toBe('sfx');
    await page.getByRole('combobox', { name: 'Phạm vi dựng phim' }).selectOption('film');
    await page.getByRole('tab', { name: 'Âm thanh', exact: true }).click();
    const filmTrack = page.locator('.audio-mixer > section').first().locator(':scope > fieldset');
    await filmTrack.getByLabel('Vai trò âm thanh', { exact: true }).selectOption('music');
    await filmTrack.getByLabel('Gain (dB)', { exact: true }).fill('-3');
    await filmTrack.getByLabel('Fade ra (khung)', { exact: true }).fill('6');
    await filmTrack.getByRole('button', { name: 'Lưu âm thanh', exact: true }).click();
    await expect.poll(() => f.filmDoc().tracks[0]!.gainDb).toBe(-3);
    const filmSection = page.locator('.audio-mixer > section:has(> .audio-mix-controls)').first();
    await filmSection.locator('details > summary').click();
    const filmClipControls = filmSection.locator('details .audio-mix-controls');
    await filmClipControls.getByLabel('Vai trò âm thanh', { exact: true }).selectOption('music');
    await filmClipControls.getByLabel('Gain (dB)', { exact: true }).fill('-3');
    await filmClipControls.getByLabel('Fade vào (khung)', { exact: true }).fill('6');
    await filmClipControls.getByRole('button', { name: 'Lưu âm thanh', exact: true }).click();
    await expect.poll(() => f.filmDoc().clips[0]!.gainDb).toBe(-3);
    await page.getByRole('button', { name: 'Thêm ducking', exact: true }).click();
    await page
      .getByRole('group', { name: 'Nhạc được giảm', exact: true })
      .getByRole('checkbox')
      .first()
      .check();
    await page
      .getByRole('group', { name: 'Thoại từ Cảnh đã ghim', exact: true })
      .getByRole('checkbox')
      .first()
      .check();
    await page.getByLabel('Ngưỡng (dB)', { exact: true }).fill('-60');
    await page.getByRole('button', { name: 'Lưu ducking', exact: true }).click();
    await expect.poll(() => f.filmDoc().ducking[0]?.sceneDialogueRefIds?.length).toBe(1);
    await lifecycle(page, 'film');
    const filmSpec = await prepare(f.film.timelineId);
    expect(isFilmRenderSpec(filmSpec)).toBe(true);
    const film = await gateMixOracle(page, f, filmSpec, 'film-scene-duck');
    expect(film.maxError).toBeLessThan(0.02);
    expect(
      Math.abs(film.windows[1]!.expectedTones[0]! - scene.windows[1]!.expectedTones[0]!),
    ).toBeLessThan(1e-4);
    // Real 1760 Hz Film music attenuation with pinned Scene trigger, then no trigger in Scene 2.
    const wet = film.windows[2]!,
      dry = film.windows[12]!;
    expect(wet.expectedTones[3]!).toBeLessThan(dry.expectedTones[3]! * 0.5);
    expect(wet.tones[3]!).toBeLessThan(dry.tones[3]! * 0.5);
    expect(Math.abs(20 * Math.log10(wet.tones[3]! / wet.expectedTones[3]!))).toBeLessThan(1);
    await layout(page, 'film');
    // Exercise timeline M and return through all modes after edits, checking closed contexts.
    await page
      .locator('.editor-audio-lanes')
      .getByRole('button', { name: 'Tắt tiếng track', exact: true })
      .click();
    await expect.poll(() => f.filmDoc().tracks[0]!.muted).toBe(true);
    await play(page);
    await pause(page);
    const filmMuted = await gateMixOracle(
      page,
      f,
      await prepare(f.film.timelineId),
      'film-music-muted',
    );
    expect(filmMuted.windows.every((w) => w.expectedTones[3]! < 1e-4 && w.tones[3]! < 1e-4)).toBe(
      true,
    );
    await page
      .locator('.editor-audio-lanes')
      .getByRole('button', { name: 'Bật tiếng track', exact: true })
      .click();
    await expect.poll(() => f.filmDoc().tracks[0]!.muted).toBe(false);
    await page.getByRole('combobox', { name: 'Phạm vi dựng phim' }).selectOption('1');
    await lifecycle(page, 'scene-return');
    await page.getByRole('button', { name: 'Chọn footage', exact: true }).click();
    await page.getByRole('button', { name: 'Xem thử bản dựng', exact: true }).click();
    await lifecycle(page, 'shot-return');
    expect(errors).toEqual([]);
  } finally {
    await writeFile(path.join(mixScratch, 'page-errors.json'), JSON.stringify(errors, null, 2));
    await f.saveEvidence();
    await page.close();
    await f.close();
  }
});
