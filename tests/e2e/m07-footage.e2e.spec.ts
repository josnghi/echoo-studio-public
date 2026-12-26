import { auditV10 } from '../helpers/v10-audit';
import { fork } from 'node:child_process';
import { SyntheticFootageTooling } from '../helpers/m07-footage-tooling';
import { observePlayback, playbackSamples } from '../helpers/playback-observer';
import type {
  EditorLibraryView,
  EditorProbe,
  EditorRecord,
  TimelineDocumentV1,
} from '../../packages/contracts/src/studio-editor';
import { createHash, randomBytes } from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
  readFileSync,
  readdirSync,
  statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { expect, test, type Page, type Locator } from '@playwright/test';
import type { Request } from '@playwright/test';
import { startStudio } from '../../apps/control-plane/src/studio';
import { SqliteStore } from '../../packages/persistence/src/index';
import type { RunningLoopbackServer } from '../../packages/loopback-transport/src/server/index';
import { FakeMediaTooling } from '../helpers/media-tooling';
import { FakeClock } from '../helpers/runtime';
import { rawLoopbackRequest } from '../helpers/studio';
import { FakeRenderTools } from '../helpers/studio-render';
import { seedFilmClockScenes } from '../helpers/film-clock-e2e';
import {
  installFilmClockObserver,
  filmClockSamples,
  seekFilmFrame,
  type FilmClockSample,
} from '../helpers/film-clock-browser';

/**
 * M07 2b-i offline E2E: real React UI + loopback HTTP + SQLite. Takes are synthetic bytes with
 * recorded ffprobe documents (the fake paired-binary adapter); no process, provider or network.
 */
const scriptText = JSON.stringify({
  schema_version: 'echoo-script-v1',
  content: { title: 'Chuyến đi biển', summary: '', media_type: 'video' },
  scenes: [{ order: 1, title: 'Bãi biển', duration_sec: 8, visual_description: 'Sóng biển' }],
});

type Harness = Awaited<ReturnType<typeof harness>>;
const fixtures = path.resolve('tests/fixtures/m07-footage');
const sceneEvidence = path.resolve(
  process.env.ECHOO_EDITOR_EVIDENCE_ROOT ?? 'claude/reports/assets',
  'M07_SCENE_UI',
);
const filmEvidence = path.resolve(
  process.env.ECHOO_EDITOR_EVIDENCE_ROOT ?? 'claude/reports/assets',
  'M07_FILM_UI',
);
async function harness(
  options: {
    ffmpeg?: boolean;
    probe?: 'cfr' | 'vfr';
    three?: boolean;
    frames?: boolean;
    four?: boolean;
    many?: boolean;
    process?: boolean;
    playback?: boolean;
    endAtTake?: boolean;
    long?: boolean;
    sceneShots?: number;
    render24?: boolean;
    filmClock?: 24 | 30;
  } = {},
) {
  const root = mkdtempSync(path.join(tmpdir(), 'echoo-m07-2b-e2e-'));
  const stateRoot = path.join(root, 'state');
  mkdirSync(stateRoot, { recursive: true });
  const dbFile = path.join(stateRoot, 'echoo-studio.sqlite');
  if (options.ffmpeg !== false) {
    const store = new SqliteStore(dbFile, new FakeClock(new Date('2026-10-18T00:00:00.000Z')));
    store.setMediaToolingDirectory(
      { ffmpegBinDirectory: 'D:\\Tools\\ffmpeg\\bin', expectedRevision: 1 },
      'corr_e2e',
    );
    store.close();
  }
  const tooling = options.three ? new SyntheticFootageTooling() : new FakeMediaTooling();
  const renderTools = new FakeRenderTools();
  const renderOpens: string[][] = [];
  if (options.probe === 'vfr') tooling.next = () => tooling.recorded('vfr');
  let childPid: number | undefined;
  const startProcess = async (port: number): Promise<RunningLoopbackServer> => {
    const child = fork(
      path.resolve('tests/helpers/m07-footage-server.ts'),
      [stateRoot, path.resolve('dist-web'), String(port)],
      { execArgv: ['--import', 'tsx'], stdio: ['ignore', 'ignore', 'pipe', 'ipc'] },
    );
    const ready = await new Promise<{ port: number; pid: number }>((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('Synthetic server readiness timeout')), 30000);
      child.once('message', (v) => {
        clearTimeout(timer);
        resolve(v as { port: number; pid: number });
      });
      child.once('error', reject);
      child.once('exit', (code) => reject(Error('Synthetic server exited ' + String(code))));
    });
    childPid = ready.pid;
    return {
      bindAddress: '127.0.0.1',
      port: ready.port,
      close: () =>
        new Promise<void>((resolve, reject) => {
          child.once('exit', (code) =>
            code === 0 ? resolve() : reject(Error('Synthetic close ' + String(code))),
          );
          child.send('close');
        }),
    } as RunningLoopbackServer;
  };
  let server: RunningLoopbackServer = options.process
    ? await startProcess(0)
    : await startStudio({
        stateRoot,
        webRoot: path.resolve(process.env.ECHOO_EDITOR_WEB_ROOT ?? 'dist-web'),
        port: 0,
        mediaToolingForTesting: tooling,
        ...(options.render24 || options.sceneShots !== undefined || options.filmClock !== undefined
          ? {
              renderToolingForTesting: renderTools,
            }
          : {}),
        ...(options.render24
          ? {
              renderExportLauncherForTesting: async (args: readonly string[]) => {
                renderOpens.push([...args]);
              },
            }
          : {}),
      });
  let cookie = '',
    csrf = '';
  const authenticate = async () => {
    const session = await rawLoopbackRequest(server, { path: '/__echoo/ui/session' });
    cookie = session.headers['set-cookie']![0]!.split(';', 1)[0]!;
    csrf = (JSON.parse(session.body) as { csrfToken: string }).csrfToken;
  };
  await authenticate();
  const api = async <T = Record<string, unknown>>(op: string, input: unknown): Promise<T> => {
    const response = await rawLoopbackRequest(server, {
      path: `/__echoo/api/v1/${op}`,
      method: 'POST',
      headers: {
        Cookie: cookie,
        Origin: `http://127.0.0.1:${String(server.port)}`,
        'X-Echoo-CSRF': csrf,
      },
      body: JSON.stringify({ contractVersion: 1, requestId: `corr_${op}`, input }),
    });
    const body = JSON.parse(response.body) as { ok: boolean; data: T; error?: unknown };
    if (!body.ok) throw new Error(`${op}: ${JSON.stringify(body.error)}`);
    return body.data;
  };
  const project = await api<{ projectId: string }>('studioWorkspacesCreate', {
    name: options.long ? 'Dự án ' + 'n'.repeat(54) : 'Xưởng dựng phim',
    description: '',
    providerLink: null,
  });
  const content = await api<{ id: string; scriptId: string }>('studioWorkspaceContentsCreate', {
    projectId: project.projectId,
    contentDate: '2026-10-18',
    title: options.long ? 'Nội dung ' + 'n'.repeat(51) : 'Chuyến đi biển',
    format: { kind: 'video', aspect: '9:16', duration: '8s', resolution: '720p' },
  });
  const script = await api<{ revision: number }>('kocScriptsGet', { scriptId: content.scriptId });
  await api('studioScriptImport', {
    mode: 'commit',
    contentId: content.id,
    strategy: 'replace',
    expectedScriptRevision: script.revision,
    acceptedCharacterIdsBySceneOrder: {},
    sourceText: options.filmClock
      ? JSON.stringify({
          ...JSON.parse(scriptText),
          scenes: [1, 2].map((order) => ({
            order,
            title: `Cảnh ${order}`,
            duration_sec: 1,
            visual_description: 'Synthetic clock',
          })),
        })
      : scriptText,
  });
  // Scene targets are chosen before synthetic jobs exist; immutable target rows are never retargeted.
  const sceneShotIds: string[] = [];
  for (let i = 1; i < (options.sceneShots ?? 0); i++) {
    const saved = await api<{
      shotId: string;
      shots: Array<{ shotId: string; isPrimary: boolean }>;
    }>('studioShotSave', {
      contentId: content.id,
      sceneOrder: 1,
      fields: {
        visualDescription: `Shot ${i + 1}`,
        durationSeconds: 3,
        camera: '',
        dialogue: '',
        voiceOver: '',
        onScreenText: '',
        storyboardPrompt: '',
        generationNotes: '',
      },
    });
    if (i === 1) sceneShotIds.push(saved.shots.find((s) => s.isPrimary)!.shotId);
    sceneShotIds.push(saved.shotId);
  }
  const db = new DatabaseSync(dbFile);
  db.exec('PRAGMA busy_timeout=5000');
  const run = (sql: string, ...args: SQLInputValue[]) => db.prepare(sql).run(...args);
  const assetRoot = path.join(stateRoot, 'm01-assets');
  /** Durable synthetic generation records and real bytes; nothing is generated. */
  const seedTake = (key: string, createdAt: string, shotId: string | null = null) => {
    const fixtureKey = options.filmClock
      ? `film-clock-${options.filmClock}-${key}`
      : options.render24
        ? 'delivery-24'
        : options.endAtTake
          ? 'playback-end'
          : options.many && key.startsWith('many_')
            ? options.playback
              ? 'playback-a'
              : 'a'
            : options.playback
              ? 'playback-' + key
              : options.frames
                ? 'frame-' + (key === 'a' ? 'zero' : 'offset')
                : key === 'd'
                  ? 'a'
                  : key;
    const bytes =
      options.three || options.filmClock
        ? readFileSync(path.join(fixtures, fixtureKey + '.mp4'))
        : randomBytes(4096);
    const sha = createHash('sha256').update(bytes).digest('hex');
    const relative = `e2e/take_${fixtureKey}.mp4`;
    mkdirSync(path.join(assetRoot, 'e2e'), { recursive: true });
    writeFileSync(path.join(assetRoot, relative), bytes);
    const p = project.projectId;
    run(
      "INSERT INTO workflow_definitions(id,project_id,contract_version,input_hash,snapshot_json,plan_json,created_at) VALUES (?,?,1,'hash','{}','{}',?)",
      `workflow_${key}`,
      p,
      createdAt,
    );
    run(
      "INSERT INTO jobs(id,project_id,workflow_id,state,input_hash,input_snapshot_json,cost_estimate_json,fake_scenario,created_at,updated_at) VALUES (?,?,?,'succeeded','hash','{}','{}','success',?,?)",
      `job_${key}`,
      p,
      `workflow_${key}`,
      createdAt,
      createdAt,
    );
    run(
      "INSERT INTO runs(id,job_id,attempt_number,state) VALUES (?,?,1,'succeeded')",
      `run_${key}`,
      `job_${key}`,
    );
    run(
      "INSERT INTO node_runs(id,run_id,node_id,state) VALUES (?,?,'generate','succeeded')",
      `node_${key}`,
      `run_${key}`,
    );
    run(
      "INSERT INTO action_attempts(id,node_run_id,attempt_number,idempotency_key,state,created_at) VALUES (?,?,1,?,'succeeded',?)",
      `attempt_${key}`,
      `node_${key}`,
      `idem_${key}`,
      createdAt,
    );
    run(
      "INSERT INTO assets(id,project_id,sha256,mime_type,size_bytes,origin,internal_relative_path,job_id,run_id,node_run_id,action_attempt_id,created_at,metadata_json) VALUES (?,?,?,'video/mp4',?,'synthetic_fake',?,?,?,?,?,?,'{}')",
      `take_${key}`,
      p,
      sha,
      bytes.length,
      relative,
      `job_${key}`,
      `run_${key}`,
      `node_${key}`,
      `attempt_${key}`,
      createdAt,
    );
    run(
      "INSERT INTO provider_executions(id,job_id,idempotency_key,requested_settings_json,applied_settings_json,applied_references_json,authorized_credit_budget,quoted_credits,reserved_credits,state,created_at,updated_at) VALUES (?,?,?,'{}','{}','[]',0,0,0,'completed',?,?)",
      `execution_${key}`,
      `job_${key}`,
      `idem_${key}`,
      createdAt,
      createdAt,
    );
    run(
      "INSERT INTO provider_results(id,job_id,provider_execution_id,provider_result_id,output_index,asset_id,variant,created_at,updated_at) VALUES (?,?,?,?,1,?,'original',?,?)",
      `result_${key}`,
      `job_${key}`,
      `execution_${key}`,
      `provider_${key}`,
      `take_${key}`,
      createdAt,
      createdAt,
    );
    run(
      "INSERT INTO provider_candidates VALUES (?,?,?,1,'completed',?,0,?,'{}',?)",
      `candidate_${key}`,
      `job_${key}`,
      `execution_${key}`,
      `result_${key}`,
      createdAt,
      createdAt,
    );
    run(
      "INSERT INTO studio_generation_targets(job_id,target_kind,project_id,content_id,scene_order,character_id,created_at,shot_id,shot_content_revision) VALUES (?,'content_result',?,?,?,NULL,?,?,?)",
      `job_${key}`,
      p,
      content.id,
      options.filmClock && key === 'b' ? 2 : 1,
      createdAt,
      shotId,
      shotId === null ? null : 1,
    );
  };
  seedTake('a', '2026-10-18T01:00:00.000Z', sceneShotIds[0]);
  seedTake('b', '2026-10-18T02:00:00.000Z', sceneShotIds[1]);
  if (options.three) seedTake('c', '2026-10-18T03:00:00.000Z', sceneShotIds[2]);
  if (options.four) seedTake('d', '2026-10-18T04:00:00.000Z');
  if (options.many)
    for (let i = 3; i < (options.sceneShots ?? 26); i++)
      seedTake(
        'many_' + String(i),
        `2026-10-18T04:${String(i).padStart(2, '0')}:00.000Z`,
        sceneShotIds[i],
      );
  const count = (sql: string) => (db.prepare(sql).get() as { n: number }).n;
  const filmClock = options.filmClock
    ? seedFilmClockScenes(stateRoot, content.id, project.projectId, options.filmClock)
    : null;
  return {
    root,
    filmClock,
    get server() {
      return server;
    },
    async restart() {
      const oldPid = childPid,
        port = server.port;
      await server.close();
      server = await startProcess(port);
      await authenticate();
      expect(childPid).not.toBe(oldPid);
    },
    tooling,
    renderTools,
    renderOpens,
    project,
    content,
    api,
    seedTake,
    sceneShotIds,
    local: async <T = Record<string, unknown>>(operation: string, input: unknown): Promise<T> => {
      const response = await rawLoopbackRequest(server, {
        path: `/__echoo/local/v1/media/${operation}`,
        method: 'POST',
        headers: {
          Cookie: cookie,
          Origin: `http://127.0.0.1:${String(server.port)}`,
          'X-Echoo-CSRF': csrf,
        },
        body: JSON.stringify(input),
      });
      const body = JSON.parse(response.body) as { ok: boolean; data: T; error?: unknown };
      if (!body.ok) throw new Error(`Synthetic media ${operation}: ${JSON.stringify(body.error)}`);
      return body.data;
    },
    db,
    count,
    stripPost: async (assetId: string) => {
      const started = performance.now();
      const result = await rawLoopbackRequest(server, {
        path: '/__echoo/local/v1/media/preview-strip',
        method: 'POST',
        headers: {
          Cookie: cookie,
          Origin: 'http://127.0.0.1:' + String(server.port),
          'X-Echoo-CSRF': csrf,
        },
        body: JSON.stringify({ assetId }),
      });
      return {
        status: result.status,
        body: JSON.parse(result.body) as { data: { status: string } },
        ms: performance.now() - started,
      };
    },
    async close() {
      db.close();
      await server.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

async function toggleLibraryPanel(page: Page) {
  const collapse = page.getByRole('button', { name: 'Thu gọn thư viện', exact: true });
  if (await collapse.isVisible()) await collapse.click();
  else {
    await page.getByRole('button', { name: 'Thêm thao tác', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Thư viện', exact: true }).click();
  }
}
async function editorNavigation(page: Page, label: string) {
  const inline = page.locator('.editor-toolbar').getByRole('button', { name: label, exact: true });
  if (await inline.isVisible()) return inline;
  const menuItem = page.getByRole('menuitem', { name: label, exact: true });
  if (await menuItem.isVisible()) return menuItem;
  await page.getByRole('button', { name: 'Thêm thao tác', exact: true }).click();
  return menuItem;
}
async function seekRuler(page: Page, seconds: number) {
  const ruler = page.getByRole('slider', { name: 'Vị trí bản dựng', exact: true });
  await ruler.press('Home');
  for (let i = 0; i < Math.floor(seconds); i++) await ruler.press('Shift+ArrowRight');
  for (let i = 0; i < Math.round((seconds % 1) * 30); i++) await ruler.press('ArrowRight');
}
async function cutZoom(page: Page, value: number) {
  let zoom = Number((await page.locator('.cut-zoom').innerText()).replace('×', ''));
  while (zoom !== value) {
    await page
      .getByRole('button', {
        name: zoom > value ? 'Thu nhỏ bản dựng' : 'Phóng to bản dựng thêm',
        exact: true,
      })
      .click();
    zoom += zoom > value ? -1 : 1;
  }
}
async function showLibrarySegments(page: Page) {
  const row = page
    .locator('.editor-tree-take')
    .filter({ has: page.locator('.take-segment-count') })
    .first();
  const chip = row.locator('.take-segment-count');
  if ((await chip.getAttribute('aria-expanded')) !== 'true') await chip.click();
}

async function openEditor(page: Page, h: Harness) {
  await page.goto(`http://127.0.0.1:${String(h.server.port)}/`);
  if (await page.locator('.editor-footage').isVisible()) return;
  if (await page.evaluate<boolean>(`!!sessionStorage.getItem('echoo.editor.route')`)) {
    await expect(page.locator('.editor-footage')).toBeVisible();
    return;
  }
  await page.getByRole('button', { name: 'Mở dự án' }).click();
  await page.getByRole('button', { name: 'Mở nội dung' }).click();
  await page.getByRole('button', { name: 'Dựng phim', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Chọn footage' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
}
const viewer = (page: Page, slot: 'A' | 'B') => {
  void slot;
  return page.getByRole('article', { name: 'Xem trước video', exact: true });
};
async function openTake(page: Page, _slot: 'A' | 'B', label: string) {
  await page.getByRole('button', { name: label, exact: true }).click();
  await expect(viewer(page, 'A').getByText(/^Khung \d+$/u)).toBeVisible();
  await expect(
    viewer(page, 'A').getByRole('button', { name: 'khung ▶', exact: true }),
  ).toBeEnabled();
}
async function menuAction(page: Page, name: string) {
  await page.getByRole('button', { name: 'Thao tác đoạn', exact: true }).click();
  return page.getByRole('menuitem', { name, exact: true });
}
async function markRange(page: Page, _slot: 'A' | 'B', from: number, frames: number) {
  await (await menuAction(page, 'Đoạn mới')).click();
  const v = viewer(page, 'A');
  const next = v.getByRole('button', { name: 'khung ▶' });
  for (let i = 0; i < from; i++) await next.click();
  await v.getByRole('button', { name: 'Đặt điểm vào', exact: true }).click();
  for (let i = 0; i < frames - 1; i++) await next.click();
  await v.getByRole('button', { name: 'Đặt điểm ra', exact: true }).click();
  await expect(
    page
      .locator('.inspector-range')
      .filter({ hasText: new RegExp('· ' + String(frames) + ' khung$', 'u') }),
  ).toBeVisible();
}
async function timed(page: Page, op: string, action: () => Promise<void>) {
  const started = Date.now();
  const response = page.waitForResponse((r) => r.url().endsWith(`/api/v1/${op}`));
  await action();
  await response;
  return Date.now() - started;
}

let current: Harness | undefined;

async function playbackCut(page: Page, same = false, endAtTake = false) {
  const h = (current = await harness({ three: true, playback: true, endAtTake }));
  await page.setViewportSize({ width: 1835, height: 831 });
  await openEditor(page, h);
  for (let i = 1; i <= 3; i++) await openTake(page, 'A', `#${i} · Phương án 1`);
  const shot = (await h.api<EditorLibraryView>('studioEditorLibrary', { contentId: h.content.id }))
    .scenes[0]!.shots[0]!;
  const segments = [];
  for (let i = 0; i < 3; i++) {
    const take = shot.takes[same ? 0 : i]!;
    const source = take.source!;
    const { data } = await h.api<{ data: { probes: EditorProbe[] } }>('studioEditorRead', {
      kind: 'source',
      id: source.sourceId,
    });
    const probe = data.probes[0]!;
    const video = probe.streams.find((s) => s.kind === 'video')!;
    const from = same ? i * 60 : 30;
    const id = `playback_segment_${i}`;
    await h.api('studioEditorCreate', {
      schemaVersion: 1,
      commandId: id,
      id,
      expectedRevision: 0,
      actorKind: 'person',
      kind: 'segment',
      ownerId: shot.owner!.ownerId,
      sourceId: source.sourceId,
      probeProfileDigest: probe.profileDigest,
      sha256: take.sha256,
      inPTS: video.framePTS[from],
      outPTS: endAtTake && i > 0 ? video.endPTS : video.framePTS[from + 90],
      timebase: video.timebase,
      streams: probe.streams.map((s) => s.index),
    });
    segments.push({ segmentId: id, segmentRevision: 1 });
  }
  await h.api('studioEditorRootCommand', {
    schemaVersion: 1,
    commandId: 'playback_cut',
    actorKind: 'person',
    kind: 'createShotAssemblyFromSegments',
    ownerId: shot.owner!.ownerId,
    expectedOwnerRevision: shot.owner!.revision,
    title: 'Playback AV / silent / AV',
    segments,
    output: {
      presetId: 'content_vertical',
      presetVersion: 1,
      fps: { num: 30, den: 1 },
      width: 1080,
      height: 1920,
      sampleRate: 48000,
      quantization: 'first_frame_at_or_after',
      fitPolicy: 'contain',
    },
  });
  await openEditor(page, h);
  await expect(page.locator('.cut-block')).toHaveCount(3);
  return h;
}

test('VISUAL P: non-zero origin middle and last clips reach take end and finish', async ({
  page,
}, info) => {
  test.setTimeout(60000);
  await playbackCut(page, false, true);
  await observePlayback(page);
  await page.getByRole('button', { name: 'Xem thử bản dựng', exact: true }).click();
  await expect(page.locator('.editor-sequence')).toHaveAttribute('data-state', 'finished', {
    timeout: 25000,
  });
  const samples = await playbackSamples(page);
  for (const clip of [0, 1, 2]) {
    const rows = samples.filter((s) => s.clip === clip && !s.paused);
    expect(rows.length).toBeGreaterThan(30);
    expect(rows.at(-1)!.time - rows[0]!.time).toBeGreaterThan(2.8);
  }
  await info.attach('non-zero-origin-playback', {
    body: JSON.stringify(samples),
    contentType: 'application/json',
  });
});

for (const trigger of ['Space resume', 'rejected first play', 'cut strip'] as const) {
  test(`PLAYBACK regression: ${trigger} crosses all three real AV/silent/AV clips`, async ({
    page,
  }, info) => {
    test.setTimeout(60000);
    await playbackCut(page);
    if (trigger !== 'cut strip')
      await page.evaluate(`(() => {
      const original = HTMLMediaElement.prototype.play;
      let rejected = false;
      HTMLMediaElement.prototype.play = function () {
        if (this.closest('.editor-sequence') && !rejected) {
          rejected = true;
          return Promise.reject(new DOMException('Synthetic first-play refusal', 'NotAllowedError'));
        }
        return original.call(this);
      };
    })()`);
    await page.getByRole('button', { name: 'Xem thử bản dựng', exact: true }).click();
    if (trigger !== 'cut strip') {
      await expect(page.getByRole('button', { name: 'Phát xem thử', exact: true })).toBeVisible();
      await page.getByRole('button', { name: 'Phát xem thử', exact: true }).focus();
      await page.keyboard.press('Space');
      await expect
        .poll(() =>
          page.evaluate<number>(
            `document.querySelector('.editor-sequence video:not([hidden])').currentTime`,
          ),
        )
        .toBeGreaterThan(1.3);
    }
    await expect(page.locator('.editor-sequence figcaption')).toContainText('3/3', {
      timeout: 14000,
    });
    await expect(
      page.getByRole('slider', { name: 'Vị trí bản dựng', exact: true }),
    ).toHaveAttribute('aria-valuenow', '9', { timeout: 6000 });
    await info.attach('finished-cut', {
      body: await page.locator('.editor-sequence').innerText(),
      contentType: 'text/plain',
    });
  });
}

test('PLAYBACK measured: AV silent AV, media-clock duration, audio isolation and switch gaps', async ({
  page,
}, info) => {
  test.setTimeout(60000);
  await playbackCut(page);
  await observePlayback(page);
  await page.getByRole('button', { name: 'Âm lượng', exact: true }).click();
  await page.getByRole('slider', { name: 'Âm lượng bản dựng', exact: true }).fill('0.5');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Xem thử bản dựng', exact: true }).click();
  await expect(page.locator('.editor-sequence')).toHaveAttribute('data-state', 'finished', {
    timeout: 16000,
  });
  const samples = await playbackSamples(page);
  await info.attach('decoded-playback-samples', {
    body: JSON.stringify(samples),
    contentType: 'application/json',
  });
  const ranges = [0, 1, 2].map((clip) => samples.filter((s) => s.clip === clip && !s.paused));
  const measurements = ranges.map((rows, clip) => {
    expect(rows.length).toBeGreaterThan(30);
    expect(rows[0]!.time).toBeGreaterThanOrEqual(1);
    expect(rows[0]!.time).toBeLessThan(1 + 1 / 30);
    expect(rows.at(-1)!.time).toBeGreaterThan(4 - 1 / 30);
    expect(rows.at(-1)!.time).toBeLessThanOrEqual(4 + 1 / 30);
    expect(Math.abs(rows.at(-1)!.time - rows[0]!.time - 3)).toBeLessThanOrEqual(1 / 30);
    expect(rows.every((s) => s.volume === 0.5 && s.idleSafe)).toBe(true);
    const middle = rows.filter((s) => s.time > 1.3 && s.time < 3.7);
    if (clip === 1) expect(Math.max(...middle.map((s) => s.rms))).toBeLessThan(0.0001);
    else {
      expect(Math.max(...middle.map((s) => s.rms))).toBeGreaterThan(0.01);
      expect(middle.every((s) => Math.abs(s.hz - (clip === 0 ? 440 : 880)) < 30)).toBe(true);
    }
    expect(rows.every((s, i) => i === 0 || s.time >= rows[i - 1]!.time)).toBe(true);
    return {
      clip: clip + 1,
      firstTime: rows[0]!.time,
      lastTime: rows.at(-1)!.time,
      mediaElapsed: rows.at(-1)!.time - rows[0]!.time,
      switchGapMs: clip ? rows[0]!.ms - ranges[clip - 1]!.at(-1)!.ms : 0,
    };
  });
  expect(samples.every((s, i) => i === 0 || s.cut >= samples[i - 1]!.cut)).toBe(true);
  const running = samples.filter((s) => !s.paused);
  const wallSeconds = (running.at(-1)!.ms - running[0]!.ms) / 1000;
  expect(Math.abs(wallSeconds - 9)).toBeLessThanOrEqual(3 / 30);
  expect(Math.abs(measurements.reduce((n, m) => n + m.mediaElapsed, 0) - 9)).toBeLessThanOrEqual(
    3 / 30,
  );
  const evidence = path.resolve(
    process.env.ECHOO_EDITOR_EVIDENCE_ROOT ?? 'claude/reports',
    'M07_SLICE_2B_I_PLAYBACK_FIX',
  );
  mkdirSync(evidence, { recursive: true });
  writeFileSync(
    path.join(evidence, 'playback-measurements.json'),
    JSON.stringify(
      {
        measurements,
        wallSeconds,
        audio: 'WebAudio RMS and dominant frequency of the actual media elements',
        samples,
      },
      null,
      2,
    ) + '\n',
  );
  await info.attach('measured-switch-gaps', {
    body: JSON.stringify(measurements),
    contentType: 'application/json',
  });
});

test('PLAYBACK controls: pause at boundary, Space resume, seek clip 3, finished and restart', async ({
  page,
}) => {
  test.setTimeout(60000);
  await playbackCut(page);
  await seekRuler(page, 2.9);
  await page.getByRole('button', { name: 'Xem thử bản dựng', exact: true }).click();
  await expect(page.locator('.editor-sequence')).toHaveAttribute('data-index', '1');
  const toggle = page.getByRole('button', { name: 'Tạm dừng xem thử', exact: true });
  await toggle.focus();
  await page.keyboard.press('Space');
  await expect(page.locator('.editor-sequence')).toHaveAttribute('data-state', 'paused');
  await page.keyboard.press('Space');
  await expect(page.locator('.editor-sequence')).toHaveAttribute('data-state', 'playing');
  await seekRuler(page, 7.5);
  await expect(page.locator('.editor-sequence')).toHaveAttribute('data-index', '2');
  await expect(page.locator('.editor-sequence')).toHaveAttribute('data-state', 'finished');
  await page.getByRole('button', { name: 'Phát xem thử', exact: true }).click();
  await expect(page.locator('.editor-sequence')).toHaveAttribute('data-index', '0');
  await expect
    .poll(() =>
      page.evaluate<number>(
        `document.querySelector('.editor-sequence video:not([hidden])').currentTime`,
      ),
    )
    .toBeGreaterThan(1.1);
  await page.evaluate(
    `window.previousPreview = document.querySelector('.editor-sequence video:not([hidden])')`,
  );
  await page.getByRole('button', { name: '#1 · Phương án 1', exact: true }).click();
  await expect(page.locator('.editor-sequence')).toHaveCount(0);
  expect(
    await page.evaluate<boolean>('window.previousPreview.paused && window.previousPreview.muted'),
  ).toBe(true);
});

test('PLAYBACK same take twice: keeps one element and plays distinct In Out ranges', async ({
  page,
}) => {
  test.setTimeout(60000);
  await playbackCut(page, true);
  await observePlayback(page);
  await page.getByRole('button', { name: 'Xem thử bản dựng', exact: true }).click();
  await expect(page.locator('.editor-sequence')).toHaveAttribute('data-state', 'finished', {
    timeout: 16000,
  });
  const samples = await playbackSamples(page);
  expect(new Set(samples.map((s) => s.slot)).size).toBe(1);
  for (const clip of [0, 1, 2]) {
    const rows = samples.filter((s) => s.clip === clip && !s.paused);
    expect(rows[0]!.time).toBeLessThan(clip * 2 + 1 / 30);
    expect(rows.at(-1)!.time).toBeGreaterThan(clip * 2 + 3 - 1 / 30);
  }
});

test('PLAYBACK reload: restores this editor directly without a false empty project state', async ({
  page,
}) => {
  await playbackCut(page);
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/api/v1/studioProjectsList', async (route) => {
    await gate;
    await route.continue();
  });
  const reload = page.reload();
  try {
    await expect(page.getByText('Đang tải dự án…', { exact: true })).toBeVisible();
    await expect(page.getByText(/Chưa có dự án/)).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Mở dự án', exact: true })).toHaveCount(0);
  } finally {
    release();
  }
  await reload;
  await expect(page.locator('.editor-footage')).toBeVisible();
  await expect(page.locator('.cut-block')).toHaveCount(3);
});
test('PLAYBACK save states: named segment dialog, stay discard save, cut edits are automatic', async ({
  page,
}) => {
  test.setTimeout(60000);
  const h = await playbackCut(page);
  const library = () =>
    h.api<EditorLibraryView>('studioEditorLibrary', { contentId: h.content.id });
  const before = (await library()).scenes[0]!.shots[0]!;
  const cutId = before.assemblies[0]!.timelineId;
  const pinned = await h.api('studioEditorRead', { kind: 'timeline', id: cutId });
  const revise = async () => {
    await openTake(page, 'A', '#1 · Phương án 1');
    await page.locator('.source-block[data-segment-id="playback_segment_0"]').click();
    await page.getByRole('button', { name: 'Ra +1 khung', exact: true }).click();
    await page.getByRole('button', { name: '#2 · Phương án 1', exact: true }).click();
    return page.getByRole('alertdialog', { name: /Đoạn .* chưa lưu/u });
  };
  let dialog = await revise();
  await expect(dialog).toContainText(
    'Đoạn 1 · Take 1 có thay đổi chưa lưu (điểm vào/ra). Bản dựng shot đã được lưu tự động.',
  );
  await expect(dialog.getByRole('button', { name: 'Đóng', exact: true })).toHaveCount(0);
  const box = (await dialog.boundingBox())!;
  expect(Math.abs(box.x + box.width / 2 - 1835 / 2)).toBeLessThan(2);
  expect(Math.abs(box.y + box.height / 2 - 831 / 2)).toBeLessThan(2);
  await page.screenshot({
    path: path.resolve(
      process.env.ECHOO_EDITOR_EVIDENCE_ROOT ?? 'claude/reports',
      'M07_SLICE_2B_I_PLAYBACK_FIX/segment-save-dialog.png',
    ),
  });
  await dialog.getByRole('button', { name: 'Ở lại', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Lưu thay đổi', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '#2 · Phương án 1', exact: true }).click();
  await page
    .getByRole('alertdialog')
    .getByRole('button', { name: 'Bỏ thay đổi', exact: true })
    .click();
  expect(
    (await library()).scenes[0]!.shots[0]!.segments.find(
      (s) => s.segmentId === 'playback_segment_0',
    )!.revision,
  ).toBe(1);
  expect(await h.api('studioEditorRead', { kind: 'timeline', id: cutId })).toEqual(pinned);
  dialog = await revise();
  await dialog.getByRole('button', { name: 'Lưu thay đổi', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(
    (await library()).scenes[0]!.shots[0]!.segments.find(
      (s) => s.segmentId === 'playback_segment_0',
    )!.revision,
  ).toBe(2);
  expect(await h.api('studioEditorRead', { kind: 'timeline', id: cutId })).toEqual(pinned);
  await page.locator('.cut-select').first().click();
  const trimmed = page.waitForResponse((r) => r.url().endsWith('/studioEditorCommand'));
  await page.getByRole('button', { name: 'Cắt Out −1 khung', exact: true }).click();
  await trimmed;
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  expect(await h.api('studioEditorRead', { kind: 'timeline', id: cutId })).not.toEqual(pinned);
});

test.afterEach(async () => {
  await current?.close();
  current = undefined;
});
test.beforeEach(async ({ page }) => {
  await page.route('**/*', async (route) => {
    if (new URL(route.request().url()).hostname !== '127.0.0.1')
      return route.abort('blockedbyclient');
    return route.continue();
  });
});

test('SHOT HANDOFF: explicit completion, Scene insertion and export preserve an old pin after a new promotion', async ({
  page,
}) => {
  test.setTimeout(120000);
  const h = (current = await harness({ three: true, render24: true }));
  const evidence = path.resolve(
    process.env.ECHOO_EDITOR_EVIDENCE_ROOT ?? 'claude/reports/assets',
    'M07_SHOT_HANDOFF_UX',
  );
  mkdirSync(evidence, { recursive: true });
  await page.setViewportSize({ width: 1366, height: 768 });
  await openEditor(page, h);
  await openTake(page, 'A', '#1 · Phương án 1');
  await markRange(page, 'A', 0, 48);
  await page.getByRole('button', { name: 'Lưu đoạn', exact: true }).click();
  await expect(page.locator('.source-block')).toHaveCount(1);
  await page.getByRole('button', { name: '＋ Thêm vào bản dựng', exact: true }).click();
  await expect(page.locator('.cut-block')).toHaveCount(1);
  const read = () => h.api<EditorLibraryView>('studioEditorLibrary', { contentId: h.content.id });
  expect((await read()).scenes[0]!.shots[0]!.owner!.activeAssemblyId).toBeNull();
  await page.screenshot({ path: path.join(evidence, '1366-draft.png') });
  // Navigation is deliberately available while this remains an unpromoted draft.
  await (await editorNavigation(page, 'Mở Dựng Cảnh →')).click();
  const row = page.locator('.scene-shot-card').first();
  await expect(row).toHaveAttribute('data-shot-status', 'draft_not_active');
  await expect(row.getByRole('button', { name: 'Hoàn tất Shot', exact: true })).toBeVisible();
  expect((await read()).scenes[0]!.shots[0]!.owner!.activeAssemblyId).toBeNull();
  await row.getByRole('button', { name: 'Mở Chọn footage' }).click();
  await page.getByRole('button', { name: 'Hoàn tất Shot & dùng bản này', exact: true }).click();
  await expect(await editorNavigation(page, 'Mở Dựng Cảnh →')).toBeVisible();
  await expect(page.getByText('Shot sẵn sàng dựng Cảnh', { exact: true })).toBeVisible();
  expect((await page.locator('.editor-toolbar').boundingBox())!.height).toBe(48);
  await page.screenshot({ path: path.join(evidence, '1366-ready.png') });
  await (await editorNavigation(page, 'Mở Dựng Cảnh →')).click();
  await expect(row).toHaveAttribute('data-shot-status', 'ready');
  await page.getByRole('button', { name: 'Tạo cảnh', exact: true }).click();
  const dialog = page.getByRole('alertdialog');
  await dialog.getByRole('button', { name: 'Tạo nội dung cảnh', exact: true }).click();
  await expect(page.locator('.scene-block')).toHaveCount(1);
  // The existing creation dialog requires content. Remove its initial block to exercise the
  // separate, explicit insertion action into an already-created Scene.
  await page.locator('.scene-block').click();
  await page.getByRole('button', { name: 'Gỡ khỏi cảnh', exact: true }).click();
  await expect(page.locator('.scene-block')).toHaveCount(0);
  await expect(row).toHaveAttribute('data-shot-status', 'ready');
  await row.getByRole('button', { name: 'Thêm vào cảnh', exact: true }).click();
  await expect(page.locator('.scene-block')).toHaveCount(1);
  await expect(row).toHaveAttribute('data-shot-status', 'in_scene');
  const before = await read();
  const scene = before.scenes[0]!;
  const pinned = scene.assemblies.find((a) => a.assemblyId === scene.owner!.activeAssemblyId)!;
  const pins = structuredClone(pinned.blocks.map((b) => b.pin));
  await page.getByRole('button', { name: 'Xuất', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Kết xuất', exact: true })).not.toHaveAttribute(
    'aria-disabled',
    'true',
  );
  await expect(page.getByRole('region', { name: 'Định dạng xuất', exact: true })).toContainText(
    '24 fps',
  );
  await page.screenshot({ path: path.join(evidence, '1366-export.png') });
  await page.getByRole('button', { name: 'Dựng', exact: true }).click();
  await row.getByRole('button', { name: 'Mở Chọn footage' }).click();
  await page.getByRole('button', { name: 'Thêm thao tác', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Nhân bản bản dựng', exact: true }).click();
  await expect(
    page.getByRole('button', { name: 'Hoàn tất Shot & dùng bản này', exact: true }),
  ).toBeVisible();
  await expect(page.getByText(/Bản đang chỉnh chưa phải bản đang dùng/u)).toBeVisible();
  const draft = (await read()).scenes[0]!.shots[0]!;
  expect(draft.owner!.activeAssemblyId).toBe(pins[0]!.assemblyId);
  await page.getByRole('button', { name: 'Hoàn tất Shot & dùng bản này', exact: true }).click();
  await (await editorNavigation(page, 'Mở Dựng Cảnh →')).click();
  await expect(row).toHaveAttribute('data-shot-status', 'newer_than_pin');
  await expect(row).toContainText('Có bản Shot mới hơn bản Cảnh đang dùng');
  await expect(row.getByRole('button', { name: 'Xem bản mới / so sánh' })).toBeVisible();
  const after = await read();
  const afterScene = after.scenes[0]!.assemblies.find((a) => a.assemblyId === pinned.assemblyId)!;
  expect(after.scenes[0]!.shots[0]!.owner!.activeAssemblyId).not.toBe(pins[0]!.assemblyId);
  expect(afterScene.blocks.map((b) => b.pin)).toEqual(pins);
  expect(afterScene.timelineRevision).toBe(pinned.timelineRevision);
  await page.screenshot({ path: path.join(evidence, '1366-newer-than-pin.png') });
});

test('UX FOUNDATION: real 24 fps footage to Shot, Scene, preflight, render, open and Film skeleton', async ({
  page,
}) => {
  test.setTimeout(120000);
  const h = (current = await harness({ three: true, render24: true }));
  const evidence = path.resolve(
    process.env.ECHOO_EDITOR_EVIDENCE_ROOT ?? 'claude/reports/assets',
    'M07_UX_FOUNDATION',
  );
  mkdirSync(evidence, { recursive: true });
  const folder = path.join(h.root, 'delivery');
  mkdirSync(folder);
  const storage = new SqliteStore(path.join(h.root, 'state', 'echoo-studio.sqlite'));
  try {
    storage.setStudioProjectStorage({
      projectId: h.project.projectId,
      mediaOutputFolder: folder,
      autoExportGeneratedMedia: false,
      expectedRevision: 1,
    });
  } finally {
    storage.close();
  }
  await page.setViewportSize({ width: 1366, height: 768 });
  await openEditor(page, h);
  await openTake(page, 'A', '#1 · Phương án 1');
  await markRange(page, 'A', 0, 48);
  await page.getByRole('button', { name: 'Lưu đoạn', exact: true }).click();
  await expect(page.locator('.source-block')).toHaveCount(1);
  await page.getByRole('button', { name: '＋ Thêm vào bản dựng', exact: true }).click();
  await expect(page.locator('.cut-block')).toHaveCount(1);
  let lib = await h.api<EditorLibraryView>('studioEditorLibrary', { contentId: h.content.id });
  if (!lib.scenes[0]!.shots[0]!.owner?.activeAssemblyId) {
    await page.getByRole('button', { name: 'Bản dựng đang chỉnh' }).click();
    await page.getByRole('button', { name: 'Đặt làm bản đang dùng', exact: true }).click();
  }
  await page.screenshot({ path: path.join(evidence, '1366-footage.png') });
  await page.getByRole('button', { name: 'Dựng', exact: true }).click();
  await page.getByRole('button', { name: 'Tạo cảnh', exact: true }).click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog.getByRole('checkbox', { name: 'Dùng bản dựng đã xong' })).toHaveCount(1);
  await dialog.getByRole('button', { name: 'Tạo nội dung cảnh', exact: true }).click();
  await expect(page.locator('.scene-block')).toHaveCount(1);
  await page.screenshot({ path: path.join(evidence, '1366-assemble.png') });
  for (const [name, file] of [
    ['Chuyển cảnh', 'transitions'],
    ['Âm thanh', 'audio'],
    ['Kiểm tra', 'check'],
    ['Bản dựng', 'versions'],
  ] as const) {
    await page.getByRole('tab', { name, exact: true }).click();
    if (name === 'Kiểm tra')
      await expect(page.locator('.render-timeline-profile')).toContainText('24/1 fps');
    else if (name === 'Bản dựng')
      await expect(page.getByRole('tabpanel')).toContainText('Bản chính đang dùng');
    else if (name === 'Âm thanh')
      await expect(
        page.getByRole('tabpanel').getByLabel('Gain (dB)', { exact: true }).first(),
      ).toBeVisible();
    else
      await expect(page.getByRole('tabpanel')).toContainText(
        'Chỉnh crossfade âm thanh tại Âm thanh',
      );
    await page.screenshot({ path: path.join(evidence, `1366-${file}.png`) });
  }
  await page.getByRole('button', { name: 'Xuất', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Kết xuất', exact: true })).not.toHaveAttribute(
    'aria-disabled',
    'true',
  );
  await expect(page.getByRole('region', { name: 'Định dạng xuất', exact: true })).toContainText(
    '24 fps',
  );
  for (const viewport of [
    { width: 1366, height: 768 },
    { width: 1440, height: 900 },
    { width: 1024, height: 768 },
    { width: 1280, height: 720 },
  ]) {
    await page.setViewportSize(viewport);
    expect(
      await page.locator('.render-export').evaluate((el) => {
        const size = el as unknown as { scrollWidth: number; clientWidth: number };
        return size.scrollWidth <= size.clientWidth;
      }),
    ).toBe(true);
    expect(
      await page.evaluate<boolean>('document.documentElement.scrollWidth <= window.innerWidth'),
    ).toBe(true);
    const dimensions = await page.evaluate<Array<{ width: number; height: number }>>(
      "Array.from(document.querySelectorAll('.render-export button'), b => { const r = b.getBoundingClientRect(); return { width: r.width, height: r.height }; })",
    );
    expect(dimensions.every((r) => r.width >= 24 && r.height >= 24)).toBe(true);
    await page.screenshot({ path: path.join(evidence, `${viewport.width}-export.png`) });
  }
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.getByRole('button', { name: 'Kết xuất', exact: true }).click();
  await expect(
    page.locator('.render-export-list').getByText('Hoàn tất', { exact: true }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Mở tệp', exact: true }).click();
  await expect.poll(() => h.renderOpens.length).toBe(1);
  expect(h.renderTools?.renderCalls).toBe(1);
  await page.screenshot({ path: path.join(evidence, '1366-completed.png') });
  const destination = new SqliteStore(path.join(h.root, 'state', 'echoo-studio.sqlite'));
  try {
    const stored = destination.getStudioProjectStorage(h.project.projectId)!;
    destination.setStudioProjectStorage({
      projectId: h.project.projectId,
      mediaOutputFolder: null,
      autoExportGeneratedMedia: false,
      expectedRevision: stored.revision,
    });
  } finally {
    destination.close();
  }
  await page.evaluate('window.dispatchEvent(new Event("focus"))');
  await expect(page.getByText(/Vẫn kết xuất được vào thư viện của Echoo/u)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Kết xuất', exact: true })).not.toHaveAttribute(
    'aria-disabled',
    'true',
  );
  await page.screenshot({ path: path.join(evidence, '1366-destination-warning.png') });
  // A newer placeholder is observed by automatic preflight after the actual Scene reload.
  lib = await h.api<EditorLibraryView>('studioEditorLibrary', { contentId: h.content.id });
  const active = lib.scenes[0]!.assemblies.find(
    (a) => a.assemblyId === lib.scenes[0]!.owner?.activeAssemblyId,
  )!;
  const head = await h.api<EditorRecord>('studioEditorRead', {
    kind: 'timeline',
    id: active.timelineId,
  });
  await h.api('studioEditorCommand', {
    schemaVersion: 1,
    commandId: 'ux_placeholder',
    actorKind: 'person',
    timelineId: head.id,
    expectedTimelineRevision: head.revision,
    expectedHistoryCursorId: head.data.history_cursor_id,
    operations: [
      {
        kind: 'addMarker',
        marker: {
          id: 'ux_reserved',
          revision: 1,
          archived: false,
          frame: '48',
          endFrame: '72',
          label: 'Giữ chỗ',
          category: 'edit',
          reservesTime: true,
        },
      },
    ],
  });
  await page.getByRole('button', { name: 'Dựng', exact: true }).click();
  await page.getByRole('button', { name: 'Thêm thao tác', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Đọc lại cảnh', exact: true }).click();
  await expect(page.locator('.scene-block')).toHaveCount(2);
  await page.getByRole('button', { name: 'Xuất', exact: true }).click();
  await expect(
    page
      .getByRole('region', { name: 'Kiểm tra trước khi xuất' })
      .getByRole('button', { name: 'Mở vị trí giữ chỗ', exact: true }),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Kết xuất', exact: true })).toHaveAttribute(
    'aria-disabled',
    'true',
  );
  await expect(page.getByText('Bản cũ', { exact: false })).toBeVisible();
  await page.screenshot({ path: path.join(evidence, '1366-placeholder-blocked.png') });
  await page.getByRole('combobox', { name: 'Phạm vi dựng phim' }).selectOption('film');
  await expect(page.getByRole('heading', { name: 'Xuất Phim' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Kết xuất', exact: true })).toHaveAttribute(
    'aria-disabled',
    'true',
  );
  await page.getByRole('button', { name: 'Dựng', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Phim', exact: true })).toContainText(
    'Tạo Phim từ các Cảnh đang dùng',
  );
  await page.screenshot({ path: path.join(evidence, '1366-film.png') });
  await page.getByRole('combobox', { name: 'Phạm vi dựng phim' }).selectOption('1');
  await page.getByRole('button', { name: 'Xuất', exact: true }).click();
  const settings = new SqliteStore(path.join(h.root, 'state', 'echoo-studio.sqlite'));
  try {
    settings.setMediaToolingDirectory(
      { ffmpegBinDirectory: null, expectedRevision: settings.getSystemSettings().revision },
      'ux_unconfigure',
    );
  } finally {
    settings.close();
  }
  await page.evaluate('window.dispatchEvent(new Event("focus"))');
  await expect(
    page.getByRole('button', { name: 'Mở Hệ thống → FFmpeg', exact: true }),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Kết xuất', exact: true })).toHaveAttribute(
    'aria-disabled',
    'true',
  );
  await page.screenshot({ path: path.join(evidence, '1366-ffmpeg-blocked.png') });
  await page.getByRole('button', { name: 'Mở Hệ thống → FFmpeg', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Cài đặt hệ thống', exact: true })).toBeVisible();
});

test('filmstrip editor: six dragged ranges, cut history, pinned revisions and responsive geometry', async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  const h = (current = await harness({ three: true }));
  await page.setViewportSize({ width: 1920, height: 1080 });
  await openEditor(page, h);
  await expect(page.locator('.take-timeline')).toHaveCount(3);
  await expect(page.locator('.filmstrip svg').first()).toBeVisible();
  const library = () =>
    h.api<EditorLibraryView>('studioEditorLibrary', { contentId: h.content.id });
  const writes: string[] = [];
  page.on('request', (r) => {
    if (/studioEditor(Create|Command|RootCommand)$/.test(r.url())) writes.push(r.url());
  });
  const times: number[] = [];
  async function selectSegment(id: string) {
    await page.locator('.source-block[data-segment-id="' + id + '"]').click();
  }
  let count = 0;
  async function drag(row: number, from: number, to: number, handle?: 'in' | 'out' | 'slip') {
    const rail = page.locator('.take-timeline').nth(row).locator('.take-rail');
    const box = (await rail.boundingBox())!;
    const target =
      handle === 'slip'
        ? page.getByTestId('range-selection')
        : handle
          ? page.locator('.range-handle.' + handle)
          : null;
    const begin = target ? (await target.boundingBox())! : null;
    const x = begin ? begin.x + begin.width / 2 : box.x + (box.width * from) / 12;
    const y = begin ? begin.y + (handle === 'slip' ? 10 : begin.height / 2) : box.y + 18;
    await page.mouse.move(x + (handle ? 0 : 0.5), y);
    await page.mouse.down();
    await page.mouse.move(
      handle === 'slip' ? x + (box.width * (to - from)) / 12 : box.x + (box.width * to) / 12,
      y,
      { steps: 5 },
    );
    await page.mouse.up();
  }
  for (const [take, from, to] of [
    [1, 0, 2],
    [1, 3, 5],
    [1, 5.5, 7],
    [2, 1, 4],
    [2, 5, 8],
    [3, 3, 8],
  ]) {
    await openTake(page, 'A', '#' + String(take) + ' · Phương án 1');
    await (await menuAction(page, 'Đoạn mới')).click();
    const before = writes.length;
    await drag(take! - 1, from!, to!);
    await expect(page.getByTestId('range-selection')).toBeVisible();
    expect(writes).toHaveLength(before);
    times.push(
      await timed(page, 'studioEditorCreate', () =>
        page.getByRole('button', { name: 'Lưu đoạn', exact: true }).click(),
      ),
    );
    await expect(page.locator('.source-block')).toHaveCount(++count);
  }
  let shot = (await library()).scenes[0]!.shots[0]!;
  expect(shot.segments).toHaveLength(6);
  const last = shot.segments[5]!;
  const oldLength = BigInt(last.outPTS) - BigInt(last.inPTS);
  const beforeTrim = writes.length;
  await drag(2, 3, 4, 'slip');
  expect(writes).toHaveLength(beforeTrim);
  await page.getByRole('button', { name: 'Lưu thay đổi', exact: true }).click();
  await expect
    .poll(async () => (await library()).scenes[0]!.shots[0]!.segments[5]!.revision)
    .toBe(2);
  shot = (await library()).scenes[0]!.shots[0]!;
  expect(BigInt(shot.segments[5]!.outPTS) - BigInt(shot.segments[5]!.inPTS)).toBe(oldLength);
  await drag(2, 0, 8, 'out');
  expect(writes).toHaveLength(beforeTrim + 1);
  await page.getByRole('button', { name: 'Lưu thay đổi', exact: true }).click();
  await expect
    .poll(async () => (await library()).scenes[0]!.shots[0]!.segments[5]!.revision)
    .toBe(3);
  await expect(page.getByRole('button', { name: 'Lưu thay đổi', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Hoàn tác', exact: true })).toBeEnabled();
  await page.locator('.source-block[aria-pressed="true"]').focus();
  await page.keyboard.press('Control+z');
  await expect
    .poll(async () => (await library()).scenes[0]!.shots[0]!.segments[5]!.revision)
    .toBe(4);
  expect((await library()).scenes[0]!.shots[0]!.segments[5]!.outPTS).toBe(shot.segments[5]!.outPTS);
  shot = (await library()).scenes[0]!.shots[0]!;
  const chosen = [shot.segments[0]!, shot.segments[2]!, shot.segments[3]!, shot.segments[5]!];
  const cutEditTimes: number[] = [];
  for (const s of chosen) {
    await selectSegment(s.segmentId);
    cutEditTimes.push(
      await timed(
        page,
        cutEditTimes.length ? 'studioEditorCommand' : 'studioEditorRootCommand',
        () => page.getByRole('button', { name: '＋ Thêm vào bản dựng', exact: true }).click(),
      ),
    );
    await expect(page.locator('.cut-block')).toHaveCount(chosen.indexOf(s) + 1);
  }
  const labels = () =>
    page
      .locator('.cut-select')
      .evaluateAll((els) =>
        els.map((e) =>
          (e as unknown as { getAttribute: (name: string) => string | null }).getAttribute(
            'aria-label',
          ),
        ),
      );
  const original = await labels();
  const blocks = page.locator('.cut-select');
  const first = (await blocks.nth(0).boundingBox())!,
    fourth = (await blocks.nth(3).boundingBox())!;
  await page.mouse.move(fourth.x + fourth.width / 2, fourth.y + 20);
  await page.mouse.down();
  await page.mouse.move(first.x + first.width / 2, first.y + 20, { steps: 8 });
  await page.mouse.up();
  await expect.poll(labels).not.toEqual(original);
  await page.keyboard.press('Control+z');
  await expect.poll(labels).toEqual(original);
  const beforePreview = writes.length;
  await page.getByRole('button', { name: 'Xem thử bản dựng', exact: true }).click();
  await expect(page.locator('.footage-preview video:not([hidden])')).toHaveCount(1);
  await expect(page.locator('.editor-sequence video:not([hidden])')).toHaveAttribute(
    'src',
    new RegExp(chosen[0]!.assetId! + '$'),
  );
  await page.getByRole('slider', { name: 'Vị trí bản dựng' }).press('End');
  await expect(page.locator('.editor-sequence video:not([hidden])')).toHaveAttribute(
    'src',
    new RegExp(chosen[3]!.assetId! + '$'),
  );
  expect(writes).toHaveLength(beforePreview);
  const savedTime = cutEditTimes[0]!; // First Add atomically creates the durable assembly.
  shot = (await library()).scenes[0]!.shots[0]!;
  const saved = shot.assemblies[0]!;
  expect(saved.clips.map((c) => c.segmentId)).toEqual(chosen.map((s) => s.segmentId));
  const shots = path.resolve('.cache/editor-fix-legacy-screenshots');
  mkdirSync(shots, { recursive: true });
  async function screenshot(name: string) {
    const player = page.locator('.footage-preview video:not([hidden])');
    await player.evaluate((v) => (v as unknown as { pause: () => void }).pause());
    await expect
      .poll(() =>
        player.evaluate((v) => {
          const media = v as unknown as { readyState: number; seeking: boolean };
          return media.readyState >= 2 && !media.seeking;
        }),
      )
      .toBe(true);
    const png = await page.screenshot({ path: path.join(shots, name + '.png') });
    expect(png.length).toBeLessThan(600 * 1024);
  }
  await screenshot('saved-cut');
  // Delete a range which has no pinned cut reference, then restore through the toast.
  const disposable = shot.segments[1]!;
  await selectSegment(disposable.segmentId);
  await page.getByRole('button', { name: 'Xóa', exact: true }).click();
  await page
    .getByRole('alertdialog')
    .getByRole('button', { name: 'Xóa đoạn', exact: true })
    .click();
  await expect(page.locator('.ui-toast').filter({ hasText: 'Đã xóa đoạn' })).toBeVisible();
  await screenshot('delete-toast');
  await page.getByRole('status').getByRole('button', { name: 'Hoàn tác', exact: true }).click();
  await expect(page.locator('.source-block')).toHaveCount(6);
  // A later head never replaces the historical saved-cut range.
  const pinned = saved.clips[0]!;
  await selectSegment(pinned.segmentId);
  await page.getByRole('button', { name: 'Ra +1 khung', exact: true }).click();
  await page.getByRole('button', { name: 'Lưu thay đổi', exact: true }).click();
  await expect
    .poll(async () => (await library()).scenes[0]!.shots[0]!.segments[0]!.revision)
    .toBe(2);
  await expect(page.getByText('dùng phiên bản cũ của đoạn').first()).toBeVisible();
  await expect(
    page
      .locator(
        '.pinned-range[data-in-pts="' +
          pinned.sourceInPTS +
          '"][data-out-pts="' +
          pinned.sourceOutPTS +
          '"]',
      )
      .first(),
  ).toBeVisible();
  await openEditor(page, h);
  await expect(page.getByRole('button', { name: 'Bản dựng đang chỉnh' })).toHaveAttribute(
    'title',
    saved.title,
  );
  await expect(page.locator('.cut-block')).toHaveCount(4);
  await expect(page.locator('.source-block')).toHaveCount(6);
  for (const s of [chosen[1]!, chosen[2]!]) {
    await selectSegment(s.segmentId);
    const count = await page.locator('.cut-block').count();
    await page.getByRole('button', { name: '＋ Thêm vào bản dựng', exact: true }).click();
    await expect(page.locator('.cut-block')).toHaveCount(count + 1);
  }
  await expect(page.locator('.cut-block')).toHaveCount(6);
  await selectSegment(chosen[2]!.segmentId);
  const measurements = [];
  for (const size of [
    { width: 1920, height: 1080 },
    { width: 1440, height: 900 },
    { width: 1280, height: 800 },
    { width: 1180, height: 820 },
  ]) {
    await page.setViewportSize(size);
    const geometry = await page.evaluate<{
      videoHeight: number;
      pageHeight: number;
      pageWidth: number;
      rows: Array<{ top: number; bottom: number }>;
      source: number;
    }>(
      "({videoHeight:document.querySelector('.footage-preview video').getBoundingClientRect().height,pageHeight:document.scrollingElement.scrollHeight,pageWidth:document.scrollingElement.scrollWidth,rows:[...document.querySelectorAll('.take-timeline')].map(el=>({top:el.getBoundingClientRect().top,bottom:el.getBoundingClientRect().bottom})),source:document.querySelector('.source-scroll').getBoundingClientRect().bottom})",
    );
    expect(geometry.videoHeight).toBeGreaterThanOrEqual(size.height >= 1000 ? 480 : 256);
    expect(geometry.pageHeight).toBeLessThanOrEqual(size.height);
    expect(geometry.pageWidth).toBeLessThanOrEqual(size.width);
    expect(geometry.rows).toHaveLength(3);
    for (const row of geometry.rows) expect(row.bottom).toBeLessThanOrEqual(geometry.source + 1);
    measurements.push({ ...size, ...geometry });
    if (size.width === 1920 || size.width === 1280)
      await screenshot('footage-' + String(size.width) + 'x' + String(size.height));
  }
  if (!(await page.locator('.footage-drawer').isVisible())) await toggleLibraryPanel(page);
  if (!(await page.locator('.footage-inspector-panel').isVisible()))
    await page.getByRole('button', { name: 'Thuộc tính', exact: true }).click();
  await expect(page.locator('.footage-drawer')).toBeVisible();
  await expect(page.locator('.footage-inspector-panel')).toBeVisible();
  await screenshot('tablet-drawers');
  const cacheFiles = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? cacheFiles(path.join(dir, e.name)) : [path.join(dir, e.name)],
    );
  const jpg = cacheFiles(h.root).filter((p) => p.endsWith('.jpg'));
  const cached = cacheFiles(h.root).filter((p) => p.includes(path.sep + 'strip-v1' + path.sep));
  const result = {
    saveRangeMs: times,
    buildShotCutMs: savedTime,
    measurements,
    stripsKB: jpg.map((p) => statSync(p).size / 1024),
    cacheKB: cached.reduce((n, p) => n + statSync(p).size / 1024, 0),
  };
  writeFileSync(path.resolve('m07-editor-e2e-metrics.log'), JSON.stringify(result, null, 2));
  await testInfo.attach('editor-metrics', {
    body: JSON.stringify(result),
    contentType: 'application/json',
  });
  for (const ms of [...times, savedTime]) expect(ms).toBeLessThan(300);
});

test('a dropped answer during Lưu đoạn replays the same command id and writes one segment', async ({
  page,
}) => {
  const h = (current = await harness());
  await openEditor(page, h);
  await openTake(page, 'A', '#1 · Phương án 1');
  await markRange(page, 'A', 3, 12);
  const bodies: string[] = [];
  page.on('request', (r) => {
    if (r.url().endsWith('/api/v1/studioEditorCreate')) bodies.push(r.postData() ?? '');
  });
  // The server commits; the browser never sees the answer.
  await page.route(
    '**/api/v1/studioEditorCreate',
    async (route) => {
      await route.fetch();
      await route.abort('connectionreset');
    },
    { times: 1 },
  );
  await page.getByRole('button', { name: 'Lưu đoạn' }).click();
  await expect(page.getByText(/Mất kết nối/u)).toBeVisible();
  expect(h.count('SELECT count(*) n FROM studio_segments')).toBe(1);
  await page.getByRole('button', { name: 'Gửi lại' }).click();
  await expect(page.getByText('Đã lưu', { exact: true })).toBeVisible();
  expect(h.count('SELECT count(*) n FROM studio_segments')).toBe(1);
  const ids = bodies.map(
    (b) => (JSON.parse(b) as { input: { commandId: string } }).input.commandId,
  );
  expect(ids).toHaveLength(2);
  expect(ids[1]).toBe(ids[0]);
  await expect(page.locator('.source-block')).toHaveCount(1);
});

test('a second tab choosing on the same shot gets a conflict and keeps its input', async ({
  page,
  context,
}) => {
  const h = (current = await harness());
  await openEditor(page, h);
  await openTake(page, 'A', '#1 · Phương án 1');
  const second = await context.newPage();
  await openEditor(second, h);
  await openTake(second, 'A', '#2 · Phương án 1');
  await markRange(second, 'A', 4, 6);
  await (await menuAction(page, 'Chọn take này')).click();
  await expect(await menuAction(page, 'Take đang dùng của shot')).toBeVisible();
  await page.keyboard.press('Escape');
  const writes = h.count('SELECT count(*) n FROM studio_edit_receipts');
  await (await menuAction(second, 'Chọn take này')).click();
  await expect(second.getByRole('alert')).toContainText('Dữ liệu đã thay đổi ở nơi khác');
  expect(h.count('SELECT count(*) n FROM studio_edit_receipts')).toBe(writes);
  await expect(second.getByRole('spinbutton', { name: 'Vào (s)', exact: true })).toHaveValue(
    '0.133',
  );
  await expect(second.getByText('s · khung 5', { exact: true })).toBeVisible();
  await expect(second.locator('.inspector-range').filter({ hasText: /· 6 khung$/u })).toBeVisible();
  await second.getByRole('alert').getByRole('button', { name: 'Tải lại' }).click();
  const chosenShot = (
    await h.api<EditorLibraryView>('studioEditorLibrary', { contentId: h.content.id })
  ).scenes[0]!.shots[0]!;
  expect(chosenShot.choice?.assetId).toBe(chosenShot.takes[0]!.assetId);
  await expect(await menuAction(second, 'Chọn take này')).toBeEnabled();
  await second.keyboard.press('Escape');
  await expect(second.getByRole('spinbutton', { name: 'Vào (s)', exact: true })).toHaveValue(
    '0.133',
  );
  await expect(second.getByText('s · khung 5', { exact: true })).toBeVisible();
  await second.close();
});

test('without FFmpeg, or on an unsupported source, there is no range authoring and an honest message', async ({
  page,
}) => {
  let h = (current = await harness({ ffmpeg: false }));
  await openEditor(page, h);
  await page.getByRole('button', { name: '#1 · Phương án 1', exact: true }).click();
  await expect(viewer(page, 'A').getByText(/FFmpeg chưa sẵn sàng/u)).toBeVisible();
  await expect(
    viewer(page, 'A').getByRole('button', { name: 'Mở Hệ thống → FFmpeg' }),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Lưu đoạn' })).toHaveCount(0);
  expect(h.count('SELECT count(*) n FROM studio_edit_receipts')).toBe(0);
  expect(h.tooling.calls).toEqual([]);
  await h.close();
  h = current = await harness({ probe: 'vfr' });
  await openEditor(page, h);
  await page.getByRole('button', { name: '#1 · Phương án 1', exact: true }).click();
  await expect(
    viewer(page, 'A').getByText(/Nguồn này chưa xác minh được thời gian từng khung hình/u),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Lưu đoạn' })).toHaveCount(0);
  await expect(viewer(page, 'A').getByRole('button', { name: 'Đặt điểm vào' })).toHaveAttribute(
    'aria-disabled',
    'true',
  );
  await viewer(page, 'A').getByRole('button', { name: 'Đặt điểm vào' }).focus();
  await page.keyboard.press('Enter');
  expect(h.count('SELECT count(*) n FROM studio_segments')).toBe(0);
});

test('service-created segments and a draft use the same source timeline and inspector', async ({
  page,
}) => {
  const h = (current = await harness());
  await page.setViewportSize({ width: 1280, height: 800 });
  await openEditor(page, h);
  await openTake(page, 'A', '#1 · Phương án 1');
  const library = () =>
    h.api<EditorLibraryView>('studioEditorLibrary', { contentId: h.content.id });
  const shot = (await library()).scenes[0]!.shots[0]!;
  const take = shot.takes[0]!;
  const source = take.source!;
  const record = await h.api<{ data: { probes: EditorProbe[] } }>('studioEditorRead', {
    kind: 'source',
    id: source.sourceId,
  });
  const probe = record.data.probes[0]!;
  await h.api('studioEditorCreate', {
    schemaVersion: 1,
    commandId: 'external_range',
    id: 'external_segment',
    expectedRevision: 0,
    actorKind: 'person',
    kind: 'segment',
    ownerId: shot.owner!.ownerId,
    sourceId: source.sourceId,
    probeProfileDigest: probe.profileDigest,
    sha256: take.sha256,
    inPTS: '0',
    outPTS: '5120',
    timebase: { num: 1, den: 15360 },
    streams: [0],
  });
  const content = h.db
    .prepare('SELECT revision,script_id FROM studio_workspace_content_items WHERE id=?')
    .get(h.content.id)!;
  const script = h.db
    .prepare('SELECT revision FROM koc_scripts WHERE id=?')
    .get(String(content.script_id))!;
  await h.api('studioEditorRootCommand', {
    schemaVersion: 1,
    commandId: 'external_draft',
    actorKind: 'person',
    kind: 'createDraftFromShotOrder',
    assemblyId: 'external_draft_assembly',
    timelineId: 'external_draft_timeline',
    expectedRevision: 0,
    title: 'Nháp tự động',
    ownerId: shot.owner!.ownerId,
    expectedOwnerRevision: shot.owner!.revision,
    contentRevision: Number(content.revision),
    scriptRevision: Number(script.revision),
    output: {
      presetId: 'content_vertical',
      presetVersion: 1,
      fps: { num: 30, den: 1 },
      width: 1080,
      height: 1920,
      sampleRate: 48000,
      quantization: 'first_frame_at_or_after',
      fitPolicy: 'contain',
    },
    allowIncomplete: true,
    shots: [
      {
        ownerId: shot.owner!.ownerId,
        ownerRevision: shot.owner!.revision,
        shotRevision: Number(script.revision),
        shotSpecRevision: Number(script.revision),
        scriptRevision: Number(script.revision),
        choiceRevision: 0,
        durationSeconds: 8,
        source: {
          sourceId: source.sourceId,
          assetId: take.assetId,
          sha256: take.sha256,
          probeProfileDigest: probe.profileDigest,
          probeDigest: probe.resultDigest,
        },
      },
    ],
  });
  await openEditor(page, h);
  await page.getByRole('button', { name: 'Bản dựng đang chỉnh' }).click();
  await expect(page.getByRole('button', { name: /Tự động \(nháp\)/u })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('tab', { name: 'Thuộc tính', exact: true }).click();
  const external = page.locator('.source-block[data-segment-id="external_segment"]');
  await expect(external).toBeVisible();
  await page.locator('.range-bracket[data-segment-id="external_segment"]').click();
  await expect(page.getByRole('button', { name: 'Lưu thay đổi', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Ra +1 khung', exact: true }).click();
  await page.getByRole('button', { name: 'Lưu thay đổi', exact: true }).click();
  await expect(page.getByText(/Đã lưu đoạn/u)).toBeVisible();
  expect(
    (await library()).scenes[0]!.shots[0]!.segments.find((s) => s.segmentId === 'external_segment')!
      .revision,
  ).toBe(2);
  await page.getByRole('button', { name: 'Bản dựng đang chỉnh' }).click();
  await page.getByRole('button', { name: /Chỉnh sửa:.*Tự động/u }).click();
  await expect(page.locator('.cut-block')).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Bản dựng đang chỉnh' })).toBeEnabled();
});

test('PO fix baseline: repeated empty-strip drag creates five segments without New', async ({
  page,
}) => {
  const h = (current = await harness({ three: true }));
  await page.setViewportSize({ width: 1835, height: 831 });
  await openEditor(page, h);
  await openTake(page, 'A', '#1 · Phương án 1');
  const sent: Array<{ kind: string }> = [];
  page.on('request', (r) => {
    if (/studioEditor(Create|RootCommand)$/.test(r.url()))
      sent.push((JSON.parse(r.postData()!) as { input: { kind: string } }).input);
  });
  const rail = page.locator('.take-timeline').first().locator('.take-rail');
  for (let i = 0; i < 5; i++) {
    const box = (await rail.boundingBox())!;
    await page.mouse.move(box.x + (box.width * (0.3 + i * 1.4)) / 12, box.y + 18);
    await page.mouse.down();
    await page.mouse.move(box.x + (box.width * (1 + i * 1.4)) / 12, box.y + 18, { steps: 4 });
    await page.mouse.up();
    await page.getByRole('button', { name: /^(Lưu đoạn|Lưu thay đổi)$/u }).click();
    await expect(page.locator('.source-block')).toHaveCount(i + 1);
  }
  expect(sent.filter((s) => s.kind === 'segment')).toHaveLength(5);
  expect(sent.filter((s) => s.kind === 'reviseSegment')).toHaveLength(0);
  const before = (
    await h.api<EditorLibraryView>('studioEditorLibrary', { contentId: h.content.id })
  ).scenes[0]!.shots[0]!.segments;
  expect(before.every((s) => s.revision === 1)).toBe(true);
  await page.locator('.source-block').first().click();
  const handle = (await page.locator('.range-handle.out').boundingBox())!,
    railBox = (await rail.boundingBox())!;
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(
    handle.x + handle.width / 2 + (railBox.width * 0.1) / 12,
    handle.y + handle.height / 2,
    { steps: 3 },
  );
  await page.mouse.up();
  await page.getByRole('button', { name: 'Lưu thay đổi', exact: true }).click();
  await expect
    .poll(
      async () =>
        (await h.api<EditorLibraryView>('studioEditorLibrary', { contentId: h.content.id }))
          .scenes[0]!.shots[0]!.segments[0]!.revision,
    )
    .toBe(2);
  const after = (await h.api<EditorLibraryView>('studioEditorLibrary', { contentId: h.content.id }))
    .scenes[0]!.shots[0]!.segments;
  expect(after.slice(1)).toEqual(before.slice(1));
  expect(sent.filter((s) => s.kind === 'reviseSegment')).toHaveLength(1);
});

test('PO fix baseline: wide-short layout, inspector and hit areas', async ({ page }) => {
  const h = (current = await harness({ three: true }));
  await page.setViewportSize({ width: 1440, height: 720 });
  await openEditor(page, h);
  await openTake(page, 'A', '#1 · Phương án 1');
  await markRange(page, 'A', 0, 30);
  await page.getByRole('button', { name: 'Lưu đoạn', exact: true }).click();
  await expect(page.locator('.source-block')).toHaveCount(1);
  const m = await page.evaluate(() => {
    const { document, innerHeight } = globalThis as unknown as {
      document: {
        querySelector: (s: string) => {
          getBoundingClientRect: () => {
            bottom: number;
            height: number;
            left: number;
            right: number;
          };
        };
        querySelectorAll: (s: string) => Array<{ getBoundingClientRect: () => { height: number } }>;
        documentElement: { scrollHeight: number };
      };
      innerHeight: number;
    };
    const b = (s: string) => document.querySelector(s).getBoundingClientRect();
    const cut = b('.cut-timeline'),
      mon = b('.footage-preview'),
      ins = b('.footage-inspector-panel');
    return {
      cutBottom: cut.bottom,
      monitor: mon.height,
      overlap: ins.left < mon.right,
      scroll: document.documentElement.scrollHeight > innerHeight,
      small: [
        ...document.querySelectorAll('.monitor-toolbar button,.picture-cut-timeline header button'),
      ].filter((e) => ![24, 28, 32, 36].includes(e.getBoundingClientRect().height)).length,
    };
  });
  console.info('PO_BASELINE_GEOMETRY', m);
  expect.soft(m.cutBottom).toBeLessThanOrEqual(720);
  expect.soft(m.monitor).toBeGreaterThanOrEqual(300);
  expect.soft(m.overlap).toBe(false);
  expect.soft(m.scroll).toBe(false);
  expect.soft(m.small).toBe(0);
});

for (const gesture of ['keys', 'buttons'] as const)
  test('PO fix baseline: I/O consecutive ranges ' + gesture, async ({ page }) => {
    const h = (current = await harness({ three: true }));
    await page.setViewportSize({ width: 1835, height: 831 });
    await openEditor(page, h);
    await openTake(page, 'A', '#1 · Phương án 1');
    const next = viewer(page, 'A').getByRole('button', { name: 'khung ▶' });
    for (let i = 0; i < 2; i++) {
      for (let n = 0; n < 8; n++) await next.click();
      if (gesture === 'keys') await page.keyboard.press('i');
      else await page.getByRole('button', { name: 'Đặt điểm vào', exact: true }).click();
      for (let n = 0; n < 12; n++) await next.click();
      if (gesture === 'keys') await page.keyboard.press('o');
      else await page.getByRole('button', { name: 'Đặt điểm ra', exact: true }).click();
      await page.getByRole('button', { name: /^(Lưu đoạn|Lưu thay đổi)$/u }).click();
      await expect(page.locator('.source-block')).toHaveCount(i + 1);
    }
  });

async function videoFrameCode(page: Page) {
  return await page.locator('.editor-player').evaluate((v: HTMLVideoElement) => {
    const { document } = globalThis as unknown as {
      document: {
        createElement: (s: string) => {
          width: number;
          height: number;
          getContext: (s: string) => {
            drawImage: (...a: unknown[]) => void;
            getImageData: (...a: number[]) => { data: number[] };
          };
        };
      };
    };
    const c = document.createElement('canvas');
    c.width = c.height = 1;
    c.getContext('2d').drawImage(v, 0, 0, 1, 1);
    const rgb = c.getContext('2d').getImageData(0, 0, 1, 1).data;
    return Math.round((rgb[0]! - 16) / 30) + 8 * Math.round((rgb[1]! - 16) / 30);
  });
}

for (const variant of ['zero', 'offset'])
  test('PO H1: filmstrip click matches decoded frame ' + variant, async ({ page }) => {
    const h = (current = await harness({ three: true, frames: true }));
    await page.setViewportSize({ width: 1920, height: 1080 });
    await openEditor(page, h);
    await openTake(page, 'A', variant === 'zero' ? '#1 · Phương án 1' : '#2 · Phương án 1');
    const row = page.locator('.take-timeline').nth(variant === 'zero' ? 0 : 1);
    await expect(row.locator('.filmstrip-cell')).toHaveCount(8);
    for (const i of [2, 5]) {
      const cell = row.locator('.filmstrip-cell').nth(i);
      const box = (await cell.boundingBox())!;
      await page.mouse.click(box.x + box.width * 0.75, box.y + 14);
      const tile = await cell.getAttribute('data-frame-index');
      await expect
        .poll(async () =>
          page
            .locator('.editor-player')
            .evaluate((v: HTMLVideoElement & { seeking: boolean }) => v.seeking),
        )
        .toBe(false);
      const red = await videoFrameCode(page);
      const expected = Number(tile ?? [0, 6, 17, 25, 34, 42, 51, 59][i]);
      expect.soft(red).toBe(expected);
      await expect
        .soft(viewer(page, 'A').getByText(new RegExp('^Khung ' + String(expected + 1) + '$')))
        .toBeVisible();
    }
    await page.keyboard.press('i');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('o');
    await page.getByRole('button', { name: 'Lưu đoạn', exact: true }).click();
    await expect.poll(() => videoFrameCode(page)).toBe(42);
    await expect(viewer(page, 'A').getByText(/^Khung 43$/u)).toBeVisible();
    await page.locator('.source-block[aria-pressed="true"]').focus();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await page.getByRole('button', { name: 'Xóa', exact: true }).click();
    await expect(page.locator('.source-block')).toHaveCount(1);
    await page
      .getByRole('alertdialog')
      .getByRole('button', { name: 'Xóa đoạn', exact: true })
      .click();
    await page.locator('.ui-toast').getByRole('button', { name: 'Hoàn tác', exact: true }).click();
    await expect.poll(() => videoFrameCode(page)).toBe(42);
    await expect(viewer(page, 'A').getByText(/^Khung 43$/u)).toBeVisible();
  });

test('PO matrix: every viewport and state keeps the cut, rows, monitor and controls usable', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const h = (current = await harness({ three: true, four: true }));
  const folder = path.resolve(
    process.env.ECHOO_EDITOR_BASELINE
      ? '.cache/editor-fix-baseline'
      : '.cache/editor-fix-legacy-matrix',
  );
  mkdirSync(folder, { recursive: true });
  await page.setViewportSize({ width: 1920, height: 1080 });
  await openEditor(page, h);
  await openTake(page, 'A', '#1 · Phương án 1');
  await page.getByRole('checkbox', { name: 'Hiện trên timeline #4 · Phương án 1' }).uncheck();
  const sizes = [
    [1920, 1080],
    [1835, 831],
    [1536, 864],
    [1440, 900],
    [1366, 768],
    [1280, 720],
    [1180, 820],
  ];
  const measurements: unknown[] = [];
  const saveMeasurements = () => {
    const rows = measurements as Array<Record<string, unknown>>;
    const keys = Object.keys(rows[0] ?? {});
    writeFileSync(
      path.join(folder, 'measurements.csv'),
      [keys.join(','), ...rows.map((row) => keys.map((key) => String(row[key])).join(','))].join(
        '\n',
      ) + '\n',
    );
  };
  async function capture(name: string) {
    await expect
      .poll(() =>
        page
          .locator('.footage-preview video')
          .evaluate(
            (v: { readyState: number; seeking: boolean }) => v.readyState >= 2 && !v.seeking,
          ),
      )
      .toBe(true);
    const bytes = await page.screenshot({ path: path.join(folder, name + '.png') });
    expect(bytes.length).toBeLessThan(600 * 1024);
  }
  async function measure(state: string) {
    for (const [width, height] of sizes) {
      await page.setViewportSize({ width: width!, height: height! });
      const drawer = page.locator('.footage-drawer');
      if (width! < 1280 && (await drawer.evaluate((e: { open: boolean }) => e.open)))
        await toggleLibraryPanel(page);
      if (width! >= 1280 && !(await drawer.evaluate((e: { open: boolean }) => e.open)))
        await toggleLibraryPanel(page);
      const m = await page.evaluate(() => {
        type Box = {
          top: number;
          bottom: number;
          left: number;
          right: number;
          height: number;
          width: number;
        };
        type El = {
          getBoundingClientRect: () => Box;
          scrollWidth: number;
          clientWidth: number;
          scrollHeight: number;
          clientHeight: number;
          scrollTop: number;
          querySelectorAll: (s: string) => El[];
        };
        const { document, innerHeight } = globalThis as unknown as {
          document: {
            querySelector: (s: string) => El;
            querySelectorAll: (s: string) => El[];
            documentElement: El;
          };
          innerHeight: number;
        };
        const box = (s: string) => document.querySelector(s).getBoundingClientRect();
        const mon = box('.footage-preview'),
          video = box('.editor-player'),
          cut = box('.cut-timeline'),
          ins = box('.footage-inspector-panel'),
          rows = box('.source-scroll');
        const children = Array.from(document.querySelectorAll('.filmstrip-row')).map((e) =>
          e.getBoundingClientRect(),
        );
        const rail = document.querySelector('.product-sidebar');
        const railItems = Array.from(
          rail.querySelectorAll(
            '.sidebar-toggle,.brand-lockup,.primary-nav > button,.sidebar-footer > details,.connection-chip',
          ),
        )
          .map((e) => e.getBoundingClientRect())
          .filter((b) => b.height > 0);
        const overlap = railItems.some((a, i) =>
          railItems.some((b, j) => j > i && a.top < b.bottom && b.top < a.bottom),
        );
        const targets = Array.from(
          document.querySelectorAll(
            '.monitor-toolbar button,.source-timeline-panel > header button,.picture-cut-timeline > header button,.picture-cut-timeline header input,.monitor-toolbar button',
          ),
        );
        return {
          monitor: mon.height,
          video: video.height,
          visibleRows: children.filter((b) => b.top >= rows.top && b.bottom <= rows.bottom).length,
          rowsHeight: rows.height,
          emptyBand: Math.max(0, rows.bottom - (children.at(-1)?.bottom ?? rows.top)),
          cutVisible: cut.bottom <= innerHeight && cut.top >= 0,
          scroll: document.documentElement.scrollHeight > innerHeight,
          inspectorOverlap: ins.left < mon.right - 1 && ins.right > mon.left,
          railOverflow: Array.from(rail.querySelectorAll('*')).filter(
            (e) => e.getBoundingClientRect().height > 0 && e.scrollWidth > e.clientWidth + 1,
          ).length,
          railOverlap: overlap,
          minHit: Math.min(
            ...targets.map((e) => e.getBoundingClientRect().height).filter((h) => h > 0),
          ),
        };
      });
      measurements.push({ width, height, state, ...m });
      saveMeasurements();
      expect.soft(m.monitor).toBeGreaterThanOrEqual(300);
      expect.soft(m.emptyBand).toBeLessThan(40);
      expect.soft(m.cutVisible).toBe(true);
      expect.soft(m.scroll).toBe(false);
      if (width! >= 1280) expect.soft(m.inspectorOverlap).toBe(false);
      expect.soft(m.railOverflow).toBe(0);
      expect.soft(m.railOverlap).toBe(false);
      expect.soft(m.minHit).toBeGreaterThanOrEqual(24);
      if (state === 'c' && [1920, 1835, 1366].includes(width!))
        await capture(String(width) + 'x' + String(height) + '-c');
      if (state === 'd' && width === 1280) await capture('1280x720-d');
      if (state === 'b' && width === 1180) await capture('1180x820-b');
    }
  }
  await capture('empty-cut');
  const normalMonitor = (await page.locator('.footage-preview').boundingBox())!.height;
  await page.getByRole('button', { name: 'Tập trung dựng' }).click();
  expect((await page.locator('.footage-preview').boundingBox())!.height).toBeGreaterThan(
    normalMonitor,
  );
  await page.keyboard.press('Escape');
  await expect(page.locator('.workspace-panels')).not.toHaveClass(/monitor-enlarged/u);
  await measure('a');
  await page.setViewportSize({ width: 1920, height: 1080 });
  if (!(await page.locator('.footage-drawer').evaluate((e: { open: boolean }) => e.open)))
    await toggleLibraryPanel(page);
  const ids: string[] = [];
  for (let i = 0; i < 6; i++) {
    const take = Math.floor(i / 2) + 1;
    await openTake(page, 'A', '#' + String(take) + ' · Phương án 1');
    const rail = page
      .locator('.take-timeline')
      .nth(take - 1)
      .locator('.take-rail');
    const b = (await rail.boundingBox())!;
    await page.mouse.move(b.x + (b.width * (i % 2 ? 4 : 1)) / 12, b.y + 18);
    await page.mouse.down();
    await page.mouse.move(b.x + (b.width * (i % 2 ? 6 : 2.5)) / 12, b.y + 18, { steps: 4 });
    await page.mouse.up();
    if (i === 0) await capture('new-range-state');
    await page.getByRole('button', { name: 'Lưu đoạn', exact: true }).click();
    await expect(page.locator('.source-block')).toHaveCount(i + 1);
    ids.push(
      (await page.locator('.source-block[aria-pressed="true"]').getAttribute('data-segment-id'))!,
    );
    if (i === 0) {
      await measure('b');
      await page.setViewportSize({ width: 1920, height: 1080 });
      if (!(await page.locator('.footage-drawer').evaluate((e: { open: boolean }) => e.open)))
        await toggleLibraryPanel(page);
    }
  }
  await measure('c');
  await page.setViewportSize({ width: 1920, height: 1080 });
  for (const id of ids) {
    await page.locator('.source-block[data-segment-id="' + id + '"]').dblclick();
  }
  await expect(page.locator('.cut-block')).toHaveCount(6);
  await measure('d');
  await page.setViewportSize({ width: 1920, height: 1080 });
  if (!(await page.locator('.footage-drawer').evaluate((e: { open: boolean }) => e.open)))
    await toggleLibraryPanel(page);
  await page.getByRole('checkbox', { name: 'Hiện trên timeline #4 · Phương án 1' }).check();
  await expect(page.locator('.filmstrip-row')).toHaveCount(4);
  await measure('e');
  await page.setViewportSize({ width: 1440, height: 720 });
  await page
    .locator('.source-scroll')
    .evaluate((e: { scrollTop: number; scrollHeight: number }) => {
      e.scrollTop = e.scrollHeight;
    });
  const last = (await page.locator('.filmstrip-row').last().boundingBox())!,
    scroll = (await page.locator('.source-scroll').boundingBox())!;
  expect(last.y + last.height).toBeLessThanOrEqual(scroll.y + scroll.height + 1);
  await capture('collapsed-rail');
  saveMeasurements();
  console.info('PO_MATRIX', JSON.stringify(measurements));
});

test('PO F1: button, double-click and source drag insert linked clips with feedback', async ({
  page,
}) => {
  const h = (current = await harness({ three: true }));
  await page.setViewportSize({ width: 1920, height: 1080 });
  await openEditor(page, h);
  await openTake(page, 'A', '#1 · Phương án 1');
  const ids: string[] = [];
  await cutZoom(page, 8);
  for (let i = 0; i < 3; i++) {
    if (i === 2) await cutZoom(page, 1);
    const box = (await page.locator('.take-timeline').first().locator('.take-rail').boundingBox())!;
    await page.mouse.move(box.x + (box.width * (0.3 + i * 2)) / 12, box.y + 18);
    await page.mouse.down();
    await page.mouse.move(box.x + (box.width * (1.2 + i * 2)) / 12, box.y + 18, { steps: 4 });
    await page.mouse.up();
    await page.getByRole('button', { name: 'Lưu đoạn', exact: true }).click();
    await expect(page.locator('.source-block')).toHaveCount(i + 1);
    ids.push(
      (await page.locator('.source-block[aria-pressed="true"]').getAttribute('data-segment-id'))!,
    );
    if (i === 0)
      await page.getByRole('button', { name: '＋ Thêm vào bản dựng', exact: true }).click();
    if (i === 1)
      await page.locator('.source-block[data-segment-id="' + String(ids[i]) + '"]').dblclick();
    if (i === 2)
      await page
        .locator('.segment-drag')
        .dragTo(page.locator('.cut-strip'), { targetPosition: { x: 5, y: 10 } });
    await expect(page.locator('.cut-block')).toHaveCount(i + 1);
    await expect(
      page.locator('.ui-toast').filter({ hasText: 'Đã thêm đoạn vào bản dựng' }),
    ).toBeVisible();
    await expect(page.locator('.cut-block[data-flash="true"]')).toHaveCount(1);
    const shown = (await page.locator('.cut-block[data-flash="true"]').boundingBox())!,
      viewport = (await page.locator('.cut-strip').boundingBox())!;
    expect(shown.x).toBeLessThan(viewport.x + viewport.width);
    expect(shown.x + shown.width).toBeGreaterThan(viewport.x);
    if (i === 1)
      expect(
        await page.locator('.cut-strip').evaluate((e: { scrollLeft: number }) => e.scrollLeft),
      ).toBeGreaterThan(0);
    await expect(
      page.locator('.source-block[data-segment-id="' + String(ids[i]) + '"]'),
    ).toContainText('trong bản dựng ×1');
  }
  expect(await page.locator('.cut-block').first().getAttribute('data-segment-id')).toBe(ids[2]);
  await page.locator('.cut-select').first().click();
  await expect(page.locator('.source-block[aria-pressed="true"]')).toHaveAttribute(
    'data-segment-id',
    ids[2]!,
  );
  await page.locator('.source-block').nth(1).click();
  await expect(page.locator('.cut-block[data-selected="true"]')).toHaveAttribute(
    'data-segment-id',
    ids[1]!,
  );
});

test('PO M1: cached browser POST median of twenty stays below 50 ms without tool work', async ({
  page,
}) => {
  const h = (current = await harness({ three: true }));
  await openEditor(page, h);
  await openTake(page, 'A', '#1 · Phương án 1');
  await expect(page.locator('.filmstrip svg')).toHaveCount(60);
  const before = h.tooling.calls.length;
  const samples: number[] = [];
  for (let i = 0; i < 20; i++) {
    const result = await h.stripPost('take_a');
    expect(result.status).toBe(200);
    expect(result.body.data.status).toBe('ready');
    samples.push(result.ms);
  }
  expect(h.tooling.calls).toHaveLength(before);
  samples.sort((a, b) => a - b);
  const median = (samples[9]! + samples[10]!) / 2;
  expect(median).toBeLessThan(50);
  console.info('CACHED_POST_MEDIAN', JSON.stringify({ samples, medianMs: median, toolCalls: 0 }));
  writeFileSync(
    path.resolve('.cache/editor-fix-post-timing.json'),
    JSON.stringify({ samples, medianMs: median, toolCalls: 0 }),
  );
});

test('PO Lx5: clear numbered overlays and a compact Take label', async ({ page }) => {
  const h = (current = await harness({ three: true }));
  await page.setViewportSize({ width: 1920, height: 1080 });
  await openEditor(page, h);
  await openTake(page, 'A', '#1 · Phương án 1');
  await markRange(page, 'A', 0, 15);
  await page.getByRole('button', { name: 'Lưu đoạn', exact: true }).click();
  await expect(page.locator('.source-block')).toHaveCount(1);
  await expect(page.locator('.source-block')).toHaveCSS('border-top-width', '5px');
  await expect(page.locator('.segment-number')).toHaveText('1');
  await expect(page.locator('.library-take-name').first()).toHaveText('Take 1');
  const header = page.locator('.take-timeline > header button').first();
  await expect(header).toHaveText('Take 1');
});

test('PO rail and hierarchy: icons, existing popovers, left alignment and full-width actions', async ({
  page,
}) => {
  const h = (current = await harness({ three: true }));
  await page.setViewportSize({ width: 1920, height: 1080 });
  await openEditor(page, h);
  const nav = await page
    .locator('.primary-nav > button')
    .evaluateAll((els) => els.map((e) => (e as unknown as { innerText: string }).innerText.trim()));
  expect.soft(nav).toEqual(['', '', '', '', '']);
  await expect(page.locator('.primary-nav > button svg')).toHaveCount(5);
  await expect.soft(page.locator('.inspector-howto p')).toHaveCount(3);
  await openTake(page, 'A', '#1 · Phương án 1');
  await markRange(page, 'A', 0, 15);
  await page.getByRole('button', { name: 'Lưu đoạn', exact: true }).click();
  await expect(page.locator('.source-block')).toHaveCount(1);
  const panel = page.locator('.segment-inspector');
  const box = (await panel.boundingBox())!,
    thumb = (await panel.locator('.preview-tile').boundingBox())!;
  expect.soft(thumb.x - box.x).toBeLessThan(20);
  const add = panel.getByRole('button', { name: /Thêm vào bản dựng/u });
  expect.soft((await add.boundingBox())!.width).toBeGreaterThanOrEqual(box.width - 28);
  await page.getByRole('button', { name: 'Ra +1 khung', exact: true }).click();
  const save = panel.getByRole('button', { name: 'Lưu thay đổi', exact: true });
  expect
    .soft((await panel.locator('.inspector-save').boundingBox())!.width)
    .toBeGreaterThanOrEqual(box.width - 28);
  expect
    .soft((await save.boundingBox())!.y)
    .toBe((await panel.getByRole('button', { name: 'Hủy', exact: true }).boundingBox())!.y);
  await expect.soft(panel.locator('.inspector-title strong')).toHaveText('Đoạn 1 · Take 1');
  await expect(panel.locator('.ui-chip[data-tone=dirty]')).toContainText('Chưa lưu');
  expect.soft(await page.locator('.rail-settings').count()).toBe(1);
  if (await page.locator('.rail-settings').count()) {
    await page.locator('.rail-settings summary').click();
    await expect(page.getByRole('button', { name: 'EN', exact: true })).toBeVisible();
    await page.locator('.rail-settings summary').click();
    await page.locator('.rail-presence summary').click();
    await expect(page.getByRole('button', { name: 'Mở khoá', exact: true })).toBeVisible();
  }
});

test('PO unavailable checked row remains visible with a full neutral strip and its reason', async ({
  page,
}) => {
  const h = (current = await harness({ three: true }));
  h.db
    .prepare(
      "INSERT INTO acquisition_corrections(id,job_id,asset_id,provider_result_id,correction,reason,evidence_json,recorded_by,recorded_at) VALUES ('fixture_q','job_c','take_c','result_c','acquisition_invalidated','fixture','{}','person','2026-10-18T04:00:00.000Z')",
    )
    .run();
  await page.setViewportSize({ width: 1440, height: 720 });
  await openEditor(page, h);
  const checkbox = page.getByRole('checkbox', { name: 'Hiện trên timeline #3 · Phương án 1' });
  await expect(checkbox).toBeEnabled();
  await checkbox.check();
  const row = page.locator('.filmstrip-row').last();
  await row.scrollIntoViewIfNeeded();
  await expect(row.locator('.filmstrip-neutral')).toBeVisible();
  await expect(row.locator('.filmstrip-neutral')).toContainText('quarantined');
  expect((await row.locator('.filmstrip').boundingBox())!.width).toBeGreaterThan(100);
});

async function hitTest(control: Locator) {
  await control.scrollIntoViewIfNeeded();
  const hit = await control.evaluate((value) => {
    const el = value as unknown as {
      getBoundingClientRect(): { left: number; top: number; width: number; height: number };
      contains(node: unknown): boolean;
      getAttribute(key: string): string | null;
      textContent: string | null;
    };
    const doc = (
      globalThis as unknown as { document: { elementFromPoint(x: number, y: number): unknown } }
    ).document;
    const r = el.getBoundingClientRect();
    const x = r.left + r.width / 2,
      y = r.top + r.height / 2;
    const top = doc.elementFromPoint(x, y);
    return {
      x,
      y,
      hit: top === el || (!!top && el.contains(top)),
      name:
        [el.getAttribute('aria-label'), el.textContent, el.getAttribute('role')].find(
          (value) => value !== null && value !== '',
        ) ?? null,
    };
  });
  expect(hit.hit, 'Covered control: ' + String(hit.name)).toBe(true);
  return hit;
}
async function realClick(control: Locator, effect: () => Promise<void>) {
  const { x, y } = await hitTest(control);
  await control.page().mouse.click(x, y);
  await effect();
}
async function sweepEditor(page: Page) {
  const controls = page
    .getByRole('button')
    .or(page.getByRole('menuitem'))
    .or(page.getByRole('tab'))
    .filter({ visible: true });
  for (let i = 0; i < (await controls.count()); i++) await hitTest(controls.nth(i));
}
test('REWORK A: real-pointer sweep, overlay add, context menu and 26-take queue', async ({
  page,
}) => {
  test.setTimeout(120000);
  const h = (current = await harness({ three: true, many: true }));
  await page.setViewportSize({ width: 1835, height: 831 });
  await page.addInitScript(
    (id) =>
      localStorage.setItem(
        'echoo.editor.checked.' + id,
        JSON.stringify({ '1:legacy_primary': ['take_a', 'take_b', 'take_c'] }),
      ),
    h.content.id,
  );
  let inflight = 0,
    peak = 0,
    requests = 0;
  const assets = new Set<string>();
  page.on('request', (r) => {
    if (/media\/(register-source|preview-strip)$/u.test(r.url())) {
      requests++;
      inflight++;
      peak = Math.max(peak, inflight);
      const body = r.postDataJSON() as { assetId?: string };
      if (body.assetId) assets.add(body.assetId);
    }
  });
  const finish = (r: Request) => {
    if (/media\/(register-source|preview-strip)$/u.test(r.url())) inflight--;
  };
  page.on('requestfinished', finish);
  page.on('requestfailed', finish);
  const queueStarted = performance.now();
  await openEditor(page, h);
  await expect(page.locator('.take-timeline')).toHaveCount(3);
  await expect(page.locator('.filmstrip svg').first()).toBeVisible();
  const firstReadyMs = performance.now() - queueStarted;
  const initialRequests = requests;
  const initialAssets = assets.size;
  expect(initialAssets).toBeLessThan(26);
  await sweepEditor(page);
  await realClick(page.getByRole('button', { name: '#1 · Phương án 1', exact: true }), async () => {
    await expect(viewer(page, 'A').getByText(/^Khung \d+$/u)).toBeVisible();
  });
  const rail = page.locator('.take-rail').first();
  const box = (await rail.boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.05, box.y + 18);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.2, box.y + 18, { steps: 8 });
  await page.mouse.up();
  await realClick(page.getByRole('button', { name: 'Lưu đoạn', exact: true }), async () => {
    await expect(page.locator('.source-block')).toHaveCount(1);
  });
  await sweepEditor(page);
  await realClick(
    page.getByRole('button', { name: 'Thêm đoạn đã chọn vào bản dựng' }),
    async () => {
      await expect(page.locator('.cut-block')).toHaveCount(1);
    },
  );
  const segment = page.locator('.source-block').first();
  const at = await hitTest(segment);
  await page.mouse.click(at.x, at.y, { button: 'right' });
  await expect(
    page.getByRole('menuitem', { name: 'Thêm vào bản dựng', exact: true }),
  ).toBeVisible();
  await sweepEditor(page);
  await realClick(
    page.getByRole('menuitem', { name: 'Thêm vào bản dựng', exact: true }),
    async () => {
      await expect(page.locator('.cut-block')).toHaveCount(2);
    },
  );
  await realClick(
    page.getByRole('button', { name: 'Thêm đoạn đã chọn vào bản dựng' }),
    async () => {
      await expect(page.locator('.cut-block')).toHaveCount(3);
    },
  );
  await sweepEditor(page);
  const touch = await page.context().newCDPSession(page);
  await touch.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
  const touchPoint = await hitTest(segment);
  await touch.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [{ x: touchPoint.x, y: touchPoint.y }],
  });
  await expect(
    page.getByRole('menuitem', { name: 'Thêm vào bản dựng', exact: true }),
  ).toBeVisible();
  await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect(
    page.getByRole('menuitem', { name: 'Thêm vào bản dựng', exact: true }),
  ).toBeVisible();
  await page.keyboard.press('Escape');
  await touch.detach();
  const pinnedDelete = page.getByRole('button', { name: 'Xóa', exact: true });
  await expect(pinnedDelete).toHaveAttribute('aria-disabled', 'true');
  await pinnedDelete.focus();
  await expect(page.getByRole('tooltip')).toContainText('đoạn');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  expect(
    (
      await h.api<EditorLibraryView>('studioEditorLibrary', { contentId: h.content.id })
    ).scenes[0]!.shots[0]!.segments.every((s) => !s.archived),
  ).toBe(true);
  await realClick(page.getByRole('button', { name: 'Xem thêm 20 take', exact: true }), async () => {
    await expect(page.locator('.editor-tree-take')).toHaveCount(26);
  });
  await sweepEditor(page);
  expect(peak).toBeLessThanOrEqual(2);
  // The sweep deliberately scrolls all 26 thumbnails into view afterwards.
  await page.evaluate(`(() => {
    globalThis.__reworkLatency = null;
    document.addEventListener('click', () => {
      const start = performance.now();
      const observer = new MutationObserver(() => {
        if (document.querySelectorAll('.take-timeline').length !== 2) return;
        globalThis.__reworkLatency = performance.now() - start;
        observer.disconnect();
      });
      observer.observe(document.querySelector('.editor-footage'), { childList: true, subtree: true });
    }, { once: true, capture: true });
  })()`);
  const before = performance.now();
  await realClick(
    page.getByRole('checkbox', { name: 'Hiện trên timeline #2 · Phương án 1' }),
    async () => {
      await expect(page.locator('.take-timeline')).toHaveCount(2);
    },
  );
  const checkboxLatency = await page.evaluate<number>('globalThis.__reworkLatency');
  expect(checkboxLatency).toBeLessThan(50);
  console.log(
    'REWORK_QUEUE',
    JSON.stringify({
      firstReadyMs,
      initialRequests,
      checkboxLatency,
      initialAssets,
      assetsAfterSweep: assets.size,
      peak,
      checkboxRoundtripMs: performance.now() - before,
    }),
  );
});

test('REWORK R1: real overlay click reaches Add instead of starting a range', async ({ page }) => {
  const h = (current = await harness({ three: true }));
  await page.setViewportSize({ width: 1835, height: 831 });
  await openEditor(page, h);
  await openTake(page, 'A', '#1 · Phương án 1');
  const box = (await page.locator('.take-rail').first().boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.1, box.y + 18);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.25, box.y + 18, { steps: 8 });
  await page.mouse.up();
  await realClick(page.getByRole('button', { name: 'Lưu đoạn', exact: true }), async () => {
    await expect(page.locator('.source-block')).toHaveCount(1);
  });
  await realClick(
    page.getByRole('button', { name: 'Thêm đoạn đã chọn vào bản dựng' }),
    async () => {
      await expect(page.locator('.cut-block')).toHaveCount(1);
    },
  );
});

test('REWORK B: continuous PO walkthrough, native tiles, durable history and faithful copy', async ({
  browser,
}) => {
  test.setTimeout(150_000);
  const h = (current = await harness({ three: true, many: true }));
  const evidence = path.resolve(
    process.env.ECHOO_EDITOR_EVIDENCE_ROOT ?? 'claude/reports',
    'M07_SLICE_2B_I_PLAYBACK_FIX',
  );
  mkdirSync(evidence, { recursive: true });
  const context = await browser.newContext({
    viewport: { width: 1835, height: 831 },
    recordVideo: { dir: path.join(h.root, 'video'), size: { width: 1835, height: 831 } },
  });
  const page = await context.newPage();
  try {
    await page.route('**/*', (route) =>
      new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort(),
    );
    await page.addInitScript(`if(!localStorage.getItem('echoo.editor.checked.'+${JSON.stringify(h.content.id)}))localStorage.setItem('echoo.editor.checked.'+${JSON.stringify(h.content.id)},JSON.stringify({'1:legacy_primary':[]}));
    document.addEventListener('DOMContentLoaded',()=>{
      const dot=document.createElement('div');dot.id='recording-cursor';Object.assign(dot.style,{position:'fixed',width:'12px',height:'12px',borderRadius:'50%',background:'#fa4',border:'2px solid #fff',zIndex:'99999',pointerEvents:'none'});document.body.append(dot);
      document.addEventListener('pointermove',e=>{dot.style.left=e.clientX+'px';dot.style.top=e.clientY+'px';});
      const caption=document.createElement('div');caption.id='walkthrough-caption';caption.textContent=sessionStorage.getItem('walkthrough-caption')||'';Object.assign(caption.style,{position:'fixed',top:'6px',left:'50%',transform:'translateX(-50%)',background:'#17212b',color:'white',padding:'8px 20px',zIndex:'99999',pointerEvents:'none',fontSize:'16px'});document.body.append(caption);
    });`);
    const started = Date.now(),
      timestamps: Array<{ step: number; seconds: number; action: string }> = [];
    // The PO explicitly requires dwell for this recording; this is presentation pacing, not a readiness wait.
    const dwell = () =>
      page.evaluate(
        `new Promise(resolve => { const end=performance.now()+1800; function frame(){if(performance.now()>=end)resolve();else requestAnimationFrame(frame)}requestAnimationFrame(frame)})`,
      );
    const stamp = async (step: number, action: string) => {
      if (timestamps.length) await dwell();
      timestamps.push({ step, seconds: (Date.now() - started) / 1000, action });
      await page.evaluate(
        `sessionStorage.setItem('walkthrough-caption', ${JSON.stringify(`${step}. ${action}`)})`,
      );
      await page.evaluate(
        `{const caption=document.getElementById('walkthrough-caption');if(caption)caption.textContent=sessionStorage.getItem('walkthrough-caption')}`,
      );
    };
    const library = () =>
      h.api<EditorLibraryView>('studioEditorLibrary', { contentId: h.content.id });
    const timeline = async () => {
      const a = (await library()).scenes[0]!.shots[0]!.assemblies;
      const id = await page.evaluate<string>(
        'localStorage.getItem(Object.keys(localStorage).find(k=>k.startsWith("echoo.editor.editing.")))',
      );
      const cut = a.find((a) => a.assemblyId === id) ?? a.at(-1)!;
      return h.api<{ revision: number; data: { document: unknown } }>('studioEditorRead', {
        kind: 'timeline',
        id: cut.timelineId,
      });
    };
    await openEditor(page, h);
    await stamp(1, 'Mở shot 26 take; tick 3');
    await sweepEditor(page);
    for (const label of ['#1 · Phương án 1', '#2 · Phương án 1', '#3 · Phương án 1'])
      await page
        .getByRole('checkbox', { name: 'Hiện trên timeline ' + label, exact: true })
        .check();
    await openTake(page, 'A', '#1 · Phương án 1');
    await stamp(2, 'Lưu ba đoạn bằng kéo');
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      const box = (await page.locator('.take-rail').first().boundingBox())!;
      await page.mouse.move(box.x + (box.width * (0.25 + i * 3)) / 12, box.y + 18);
      await page.mouse.down();
      await page.mouse.move(box.x + (box.width * (2 + i * 3)) / 12, box.y + 18, { steps: 8 });
      await page.mouse.up();
      await realClick(page.getByRole('button', { name: 'Lưu đoạn', exact: true }), async () => {
        await expect(page.locator('.source-block')).toHaveCount(i + 1);
      });
      ids.push(
        (await page.locator('.source-block[aria-pressed="true"]').getAttribute('data-segment-id'))!,
      );
      await dwell();
    }
    await sweepEditor(page);
    await stamp(3, 'Thêm bằng plus, double-click và kéo');
    await page
      .locator(`.source-block[data-segment-id="${ids[0]}"]`)
      .count()
      .then(async (n) => {
        if (n) await page.locator(`.source-block[data-segment-id="${ids[0]}"]`).click();
        else await page.locator(`.source-block[data-segment-id="${ids[0]}"]`).click();
      });
    await realClick(
      page.getByRole('button', { name: 'Thêm đoạn đã chọn vào bản dựng', exact: true }),
      async () => {
        await expect(page.locator('.cut-block')).toHaveCount(1);
      },
    );
    await dwell();
    await page.locator(`.source-block[data-segment-id="${ids[1]}"]`).dblclick();
    await expect(page.locator('.cut-block')).toHaveCount(2);
    await dwell();
    await page.locator(`.source-block[data-segment-id="${ids[2]}"]`).click();
    const grip = await hitTest(
        page.getByRole('button', { name: 'Kéo đoạn vào bản dựng', exact: true }),
      ),
      strip = (await page.locator('.cut-strip').boundingBox())!;
    await page.mouse.move(grip.x, grip.y);
    await page.mouse.down();
    await page.mouse.move(strip.x + strip.width - 20, strip.y + 28, { steps: 12 });
    await expect(page.locator('.cut-drag-ghost')).toBeVisible();
    await expect(page.locator('[data-insert-index]')).toBeVisible();
    await page.screenshot({ path: path.join(evidence, 'drag-ghost-gap.png') });
    await dwell();
    await page.mouse.up();
    await expect(page.locator('.cut-block')).toHaveCount(3);
    await sweepEditor(page);
    await stamp(4, 'Kéo đổi thứ tự và trim');
    const beforeOrder = await page.evaluate<string[]>(
      `[...document.querySelectorAll('.cut-block')].map(e=>e.getAttribute('data-segment-id'))`,
    );
    const last = (await page.locator('.cut-select').nth(2).boundingBox())!,
      first = (await page.locator('.cut-select').first().boundingBox())!;
    await page.mouse.move(last.x + last.width * 0.5, last.y + 12);
    await page.mouse.down();
    await page.mouse.move(first.x + 8, first.y + 12, { steps: 12 });
    await expect(page.locator('.cut-drag-ghost')).toBeVisible();
    await page.mouse.up();
    await expect
      .poll(() =>
        page.evaluate<string[]>(
          `[...document.querySelectorAll('.cut-block')].map(e=>e.getAttribute('data-segment-id'))`,
        ),
      )
      .not.toEqual(beforeOrder);
    await dwell();
    const oldOut = await page.locator('.cut-block').first().getAttribute('data-out-pts');
    const trim = (await page
      .getByRole('button', { name: 'Cắt out clip 1', exact: true })
      .boundingBox())!;
    await page.mouse.move(trim.x + trim.width / 2, trim.y + trim.height / 2);
    await page.mouse.down();
    await page.mouse.move(trim.x - 45, trim.y + trim.height / 2, { steps: 8 });
    await page.mouse.up();
    await expect
      .poll(() => page.locator('.cut-block').first().getAttribute('data-out-pts'))
      .not.toBe(oldOut);
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    await dwell();
    for (const size of [
      { width: 1920, height: 1080 },
      { width: 1835, height: 831 },
      { width: 1536, height: 864 },
      { width: 1440, height: 900 },
      { width: 1366, height: 768 },
      { width: 1280, height: 720 },
      { width: 1180, height: 820 },
    ]) {
      await page.setViewportSize(size);
      await dwell();
      await expect(page.locator('.cut-block')).toHaveCount(3);
      expect(
        await page.evaluate<number>('document.scrollingElement.scrollWidth'),
      ).toBeLessThanOrEqual(size.width);
      if ([1835, 1366, 1280].includes(size.width))
        await page.screenshot({
          path: path.join(evidence, `cut-${size.width}x${size.height}.png`),
        });
    }
    await page.setViewportSize({ width: 1835, height: 831 });
    const tiles = await page.evaluate<Array<{ tiles: number; width: number; height: number }>>(
      `[...document.querySelectorAll('.cut-block')].map(e=>({tiles:e.querySelectorAll('.cut-pictures > span').length,width:e.querySelector('.cut-pictures > span')?.getBoundingClientRect().width,height:e.querySelector('.cut-pictures > span')?.getBoundingClientRect().height}))`,
    );
    for (const tile of tiles) {
      expect(tile.tiles).toBeGreaterThanOrEqual(3);
      expect(tile.width / tile.height).toBeLessThanOrEqual(1.5);
    }
    await stamp(5, 'Delete clip rồi hoàn tác');
    await page.locator('.cut-select').nth(1).focus();
    await page.keyboard.press('Delete');
    await expect(page.locator('.cut-block')).toHaveCount(2);
    await dwell();
    await realClick(
      page.getByRole('status').getByRole('button', { name: 'Hoàn tác', exact: true }),
      async () => {
        await expect(page.locator('.cut-block')).toHaveCount(3);
      },
    );
    const intact = await timeline();
    await stamp(6, 'Reload giữ nguyên cut');
    await openEditor(page, h);
    await expect(page.locator('.cut-block')).toHaveCount(3);
    expect(await timeline()).toEqual(intact);
    await stamp(7, 'Nhân bản và sửa bản sao');
    const original = (await library()).scenes[0]!.shots[0]!.assemblies[0]!;
    const originalBefore = await h.api('studioEditorRead', {
      kind: 'timeline',
      id: original.timelineId,
    });
    await realClick(page.getByRole('button', { name: 'Thêm thao tác' }), async () => {
      await expect(
        page.getByRole('menuitem', { name: 'Nhân bản bản dựng', exact: true }),
      ).toBeVisible();
    });
    await dwell();
    await realClick(
      page.getByRole('menuitem', { name: 'Nhân bản bản dựng', exact: true }),
      async () => {
        await expect(page.getByRole('button', { name: 'Bản dựng đang chỉnh' })).toHaveAttribute(
          'title',
          /\(bản sao\)/u,
        );
      },
    );
    await dwell();
    await page.locator('.cut-select').nth(1).focus();
    await page.keyboard.press('Delete');
    await expect(page.locator('.cut-block')).toHaveCount(2);
    await stamp(8, 'Phát bản sao rồi bản gốc liên tục qua 3 clip');
    await realClick(
      page.getByRole('button', { name: 'Xem thử bản dựng', exact: true }),
      async () => {
        await expect(page.locator('.editor-sequence video:not([hidden])')).toBeVisible();
        await expect
          .poll(() =>
            page.evaluate<boolean>(
              `document.querySelector('.editor-sequence video:not([hidden])')?.paused===false`,
            ),
          )
          .toBe(true);
      },
    );
    await expect(page.locator('.editor-sequence')).toHaveAttribute('data-state', 'finished', {
      timeout: 15000,
    });
    await dwell();
    await page.getByRole('button', { name: 'Bản dựng đang chỉnh' }).click();
    await dwell();
    await page
      .getByRole('button', { name: new RegExp('^Chỉnh sửa: ' + original.title + ' ·') })
      .click();
    await expect(page.locator('.cut-block')).toHaveCount(3);
    await realClick(
      page.getByRole('button', { name: 'Xem thử bản dựng', exact: true }),
      async () => {
        await expect(page.locator('.editor-sequence video:not([hidden])')).toBeVisible();
        await expect
          .poll(() =>
            page.evaluate<boolean>(
              `document.querySelector('.editor-sequence video:not([hidden])')?.paused===false`,
            ),
          )
          .toBe(true);
      },
    );
    expect(await h.api('studioEditorRead', { kind: 'timeline', id: original.timelineId })).toEqual(
      originalBefore,
    );
    await expect(page.locator('.editor-sequence')).toHaveAttribute('data-state', 'finished', {
      timeout: 15000,
    });
    await stamp(9, 'Phát liên tục qua 3 clip hoàn tất; menu và thông báo đoạn ghim');
    const source = page.locator(`.source-block[data-segment-id="${ids[0]}"]`),
      point = await hitTest(source);
    await page.mouse.click(point.x, point.y, { button: 'right' });
    await expect(page.getByRole('menuitem', { name: /^Xóa/ })).toBeVisible();
    await sweepEditor(page);
    await page.screenshot({ path: path.join(evidence, 'context-menu.png') });
    await dwell();
    const pinnedDelete = page.getByRole('menuitem', { name: /^Xóa/ });
    await expect(pinnedDelete).toHaveAttribute('aria-disabled', 'true');
    await pinnedDelete.focus();
    await expect(page.locator('.ui-disabled-reason')).toContainText('Đoạn đang dùng');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    expect(
      (await library()).scenes[0]!.shots[0]!.segments.find((s) => s.segmentId === ids[0])!.archived,
    ).toBe(false);
    await page.screenshot({ path: path.join(evidence, 'pinned-notice.png') });
    await dwell();
    await page.keyboard.press('Escape');
    await stamp(10, '26 take; thêm hàng đang tải và tiếp tục trên take sẵn sàng');
    let releaseRows: () => void = () => undefined;
    const rowGate = new Promise<void>((resolve) => {
      releaseRows = resolve;
    });
    const heldAssets = (await library()).scenes[0]!.shots[0]!.takes.slice(3, 5).map(
      (t) => t.assetId,
    );
    await page.route('**/local/v1/media/preview-strip', async (route) => {
      if (heldAssets.includes((route.request().postDataJSON() as { assetId: string }).assetId))
        await rowGate;
      await route.continue();
    });
    try {
      await page
        .getByRole('checkbox', { name: 'Hiện trên timeline #2 · Phương án 1', exact: true })
        .uncheck();
      await page
        .getByRole('checkbox', { name: 'Hiện trên timeline #3 · Phương án 1', exact: true })
        .uncheck();
      await page
        .getByRole('checkbox', { name: 'Hiện trên timeline #4 · Phương án 1', exact: true })
        .check();
      await page
        .getByRole('checkbox', { name: 'Hiện trên timeline #5 · Phương án 1', exact: true })
        .check();
      await expect(
        page
          .getByRole('region', { name: '#4 · Phương án 1', exact: true })
          .locator('.filmstrip-neutral'),
      ).toBeVisible();
      await page.locator(`.source-block[data-segment-id="${ids[0]}"]`).click();
      await realClick(
        page.getByRole('button', { name: 'Thêm đoạn đã chọn vào bản dựng', exact: true }),
        async () => {
          await expect(page.locator('.cut-block')).toHaveCount(4);
        },
      );
    } finally {
      releaseRows();
    }
    await expect(
      page
        .getByRole('region', { name: '#4 · Phương án 1', exact: true })
        .locator('.filmstrip svg')
        .first(),
    ).toBeVisible();
    await dwell();
    writeFileSync(
      path.join(evidence, 'video-timestamps.json'),
      JSON.stringify(timestamps, null, 2) + '\n',
    );
    const video = page.video()!;
    await context.close();
    await video.saveAs(path.join(evidence, 'po-walkthrough.webm'));
    expect(statSync(path.join(evidence, 'po-walkthrough.webm')).size).toBeLessThan(
      25 * 1024 * 1024,
    );
  } finally {
    await context.close();
  }
});

test('REWORK B recovery: process restart, lost answer, second tab conflict and focused delete', async ({
  page,
  context,
}) => {
  test.setTimeout(100_000);
  const h = (current = await harness({ three: true, process: true }));
  await page.setViewportSize({ width: 1835, height: 831 });
  await openEditor(page, h);
  await openTake(page, 'A', '#1 · Phương án 1');
  await markRange(page, 'A', 0, 45);
  await page.getByRole('button', { name: 'Lưu đoạn', exact: true }).click();
  await expect(page.locator('.source-block')).toHaveCount(1);
  const add = page.getByRole('button', { name: 'Thêm đoạn đã chọn vào bản dựng', exact: true });
  await realClick(add, async () => {
    await expect(page.locator('.cut-block')).toHaveCount(1);
  });
  const ids: string[] = [];
  let lost = true;
  await page.route('**/api/v1/studioEditorCommand', async (route) => {
    ids.push((route.request().postDataJSON() as { input: { commandId: string } }).input.commandId);
    if (lost) {
      lost = false;
      await route.fetch();
      await route.abort('failed');
    } else await route.continue();
  });
  await add.click();
  await expect(page.getByRole('alert').filter({ hasText: 'chưa được áp dụng' })).toBeVisible();
  await expect(page.locator('.editor-save').filter({ hasText: 'Đã lưu' })).toHaveCount(0);
  await page.reload();
  await expect(page.locator('.editor-footage')).toBeVisible();
  await expect(page.locator('.cut-block')).toHaveCount(2);
  expect(new Set(ids).size).toBe(1);
  expect(ids.length).toBeGreaterThanOrEqual(2);
  await page.unroute('**/api/v1/studioEditorCommand');
  await openTake(page, 'A', '#1 · Phương án 1');
  await page.locator('.source-block').click();
  await realClick(add, async () => {
    await expect(page.locator('.cut-block')).toHaveCount(3);
  });
  const library = () =>
    h.api<EditorLibraryView>('studioEditorLibrary', { contentId: h.content.id });
  const cut = (await library()).scenes[0]!.shots[0]!.assemblies[0]!;
  const before = await h.api('studioEditorRead', { kind: 'timeline', id: cut.timelineId });
  await h.restart();
  await openEditor(page, h);
  await expect(page.locator('.cut-block')).toHaveCount(3);
  expect(await h.api('studioEditorRead', { kind: 'timeline', id: cut.timelineId })).toEqual(before);
  await page.locator('.cut-select').last().focus();
  await page.keyboard.press('Delete');
  await expect(page.locator('.cut-block')).toHaveCount(2);
  await openEditor(page, h);
  await realClick(page.getByRole('button', { name: 'Hoàn tác', exact: true }), async () => {
    await expect(page.locator('.cut-block')).toHaveCount(3);
  });
  await realClick(page.getByRole('button', { name: 'Làm lại', exact: true }), async () => {
    await expect(page.locator('.cut-block')).toHaveCount(2);
  });
  const tabB = await context.newPage();
  await openEditor(tabB, h);
  await tabB.locator('.cut-select').last().focus();
  await tabB.keyboard.press('Delete');
  await expect(tabB.locator('.cut-block')).toHaveCount(1);
  await page.locator('.cut-select').first().focus();
  await page.keyboard.press('Delete');
  const conflict = page.getByRole('alert').filter({ hasText: 'vừa đổi ở nơi khác' });
  await expect(conflict).toBeVisible();
  await expect(page.locator('.cut-block')).toHaveCount(1);
  await page.screenshot({
    path: path.resolve(
      process.env.ECHOO_EDITOR_EVIDENCE_ROOT ?? 'claude/reports',
      'M07_SLICE_2B_I_PLAYBACK_FIX/conflict-notice.png',
    ),
  });
  await expect(conflict.getByRole('button', { name: 'Thử lại' })).toBeEnabled();
  await realClick(conflict.getByRole('button', { name: 'Thử lại' }), async () => {
    await expect(page.locator('.cut-block')).toHaveCount(0);
  });
  const stable = await h.api('studioEditorRead', { kind: 'timeline', id: cut.timelineId });
  await page.locator('body').click({ position: { x: 2, y: 2 } });
  await page.keyboard.press('Delete');
  expect(await h.api('studioEditorRead', { kind: 'timeline', id: cut.timelineId })).toEqual(stable);
  await openTake(page, 'A', '#1 · Phương án 1');
  await page.locator('.source-block').click();
  await page.getByRole('button', { name: 'Xóa', exact: true }).click();
  await page
    .getByRole('alertdialog')
    .getByRole('button', { name: 'Xóa đoạn', exact: true })
    .click();
  await expect(page.locator('.source-block')).toHaveCount(0);
  await expect(page.locator('.ui-toast').filter({ hasText: 'Đã xóa đoạn' })).toBeVisible();
  await tabB.close();
});

test('REWORK B drag: library body cancels on Escape/outside; touch grip lifts before insertion', async ({
  page,
}) => {
  const h = (current = await harness({ three: true }));
  await page.setViewportSize({ width: 1835, height: 831 });
  await openEditor(page, h);
  await openTake(page, 'A', '#1 · Phương án 1');
  await markRange(page, 'A', 0, 60);
  await page.getByRole('button', { name: 'Lưu đoạn', exact: true }).click();
  await showLibrarySegments(page);
  await expect(page.locator('.library-segment')).toHaveCount(1);
  const body = await hitTest(page.locator('.library-segment')),
    strip = (await page.locator('.cut-strip').boundingBox())!,
    monitor = (await page.locator('.footage-preview').boundingBox())!;
  let cutWrites = 0;
  page.on('request', (request) => {
    if (/studioEditor(?:Root)?Command$/u.test(request.url())) cutWrites++;
  });
  await page.mouse.move(body.x, body.y);
  await page.mouse.down();
  await page.mouse.move(strip.x + 100, strip.y + 20, { steps: 10 });
  await expect(page.locator('.cut-drag-ghost')).toBeVisible();
  await expect(page.locator('[data-insert-index]')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect(page.locator('.cut-drag-ghost')).toHaveCount(0);
  await expect(page.locator('.cut-block')).toHaveCount(0);
  await page.mouse.move(body.x, body.y);
  await page.mouse.down();
  await page.mouse.move(monitor.x + 100, monitor.y + 50, { steps: 10 });
  await page.mouse.up();
  await page.evaluate(
    'new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))',
  );
  expect(cutWrites).toBe(0);
  await expect(page.locator('.cut-block')).toHaveCount(0);
  const touch = await page.context().newCDPSession(page);
  await touch.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
  const grip = await hitTest(
    page.getByRole('button', { name: 'Kéo đoạn vào bản dựng', exact: true }),
  );
  await touch.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [{ x: grip.x, y: grip.y }],
  });
  await expect(page.locator('.cut-drag-ghost')).toBeVisible();
  await touch.send('Input.dispatchTouchEvent', {
    type: 'touchMove',
    touchPoints: [{ x: strip.x + 100, y: strip.y + 20 }],
  });
  await expect(page.locator('[data-insert-index]')).toBeVisible();
  await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect(page.locator('.cut-block')).toHaveCount(1);
  await touch.detach();
});

test('REWORK loading: a ready take remains editable with two registrations held', async ({
  page,
}) => {
  test.setTimeout(60000);
  const h = (current = await harness({ three: true, many: true }));
  await page.setViewportSize({ width: 1835, height: 831 });
  await page.addInitScript(
    (id) =>
      localStorage.setItem(
        'echoo.editor.checked.' + id,
        JSON.stringify({ '1:legacy_primary': ['take_a', 'take_b', 'take_c'] }),
      ),
    h.content.id,
  );
  let release!: () => void,
    waiting = 0;
  const barrier = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/media/register-source', async (route) => {
    if ((route.request().postDataJSON() as { assetId: string }).assetId !== 'take_a') {
      waiting++;
      await barrier;
    }
    await route.continue();
  });
  try {
    await openEditor(page, h);
    await expect.poll(() => waiting).toBe(2);
    await openTake(page, 'A', '#1 · Phương án 1');
    const box = (await page.locator('.take-rail').first().boundingBox())!;
    await page.mouse.move(box.x + box.width * 0.1, box.y + 18);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.25, box.y + 18, { steps: 8 });
    await page.mouse.up();
    await realClick(page.getByRole('button', { name: 'Lưu đoạn', exact: true }), async () => {
      await expect(page.locator('.source-block')).toHaveCount(1);
    });
    await page.evaluate(`(() => {
      globalThis.__busyCheckboxLatency = null;
      document.addEventListener('click', () => {
        const start = performance.now();
        const observer = new MutationObserver(() => {
          if (document.querySelectorAll('.take-timeline').length !== 4) return;
          globalThis.__busyCheckboxLatency = performance.now() - start; observer.disconnect();
        });
        observer.observe(document.querySelector('.editor-footage'), { childList: true, subtree: true });
      }, { capture: true, once: true });
    })()`);
    await realClick(
      page.getByRole('checkbox', { name: 'Hiện trên timeline #4 · Phương án 1' }),
      async () => {
        await expect(page.locator('.take-timeline')).toHaveCount(4);
      },
    );
    const latency = await page.evaluate<number>('globalThis.__busyCheckboxLatency');
    expect(latency).toBeLessThan(50);
    expect(waiting).toBe(2);
    console.log('REWORK_BUSY_CHECKBOX', JSON.stringify({ latency, waiting }));
  } finally {
    release();
  }
});

async function visualScene(page: Page, long = false, clips?: number) {
  const h = (current = await harness({ three: true, many: true, playback: true, long }));
  await page.setViewportSize({ width: 1835, height: 831 });
  await page.addInitScript(
    (id) =>
      localStorage.setItem(
        'echoo.editor.checked.' + id,
        JSON.stringify({ '1:legacy_primary': ['take_a', 'take_b', 'take_c'] }),
      ),
    h.content.id,
  );
  await openEditor(page, h);
  for (let i = 1; i <= 3; i++) await openTake(page, 'A', `#${i} · Phương án 1`);
  const shot = (await h.api<EditorLibraryView>('studioEditorLibrary', { contentId: h.content.id }))
    .scenes[0]!.shots[0]!;
  const segments: Array<{ segmentId: string; segmentRevision: number }> = [];
  for (let take = 0; take < 3; take++) {
    const item = shot.takes[take]!;
    const { data } = await h.api<{ data: { probes: EditorProbe[] } }>('studioEditorRead', {
      kind: 'source',
      id: item.source!.sourceId,
    });
    const probe = data.probes[0]!,
      video = probe.streams.find((s) => s.kind === 'video')!;
    for (let part = 0; part < 2; part++) {
      const id = `visual_segment_${take}_${part}`;
      await h.api('studioEditorCreate', {
        schemaVersion: 1,
        commandId: id,
        id,
        expectedRevision: 0,
        actorKind: 'person',
        kind: 'segment',
        ownerId: shot.owner!.ownerId,
        sourceId: item.source!.sourceId,
        probeProfileDigest: probe.profileDigest,
        sha256: item.sha256,
        inPTS: video.framePTS[part * 120 + 30],
        outPTS: video.framePTS[part * 120 + 90],
        timebase: video.timebase,
        streams: probe.streams.map((s) => s.index),
      });
      segments.push({ segmentId: id, segmentRevision: 1 });
    }
  }
  await h.api('studioEditorRootCommand', {
    schemaVersion: 1,
    commandId: 'visual_cut',
    actorKind: 'person',
    kind: 'createShotAssemblyFromSegments',
    ownerId: shot.owner!.ownerId,
    expectedOwnerRevision: shot.owner!.revision,
    title: long
      ? 'Bản dựng ' + 'n'.repeat(71)
      : clips === 20
        ? 'Bản dựng thử nghiệm số 01'
        : 'Bản dựng shot 1',
    segments:
      long || clips
        ? Array.from({ length: clips ?? 20 }, (_, i) => segments[i % 6]!)
        : [segments[0], segments[3], segments[5], segments[1]],
    output: {
      presetId: 'content_vertical',
      presetVersion: 1,
      fps: { num: 30, den: 1 },
      width: 1080,
      height: 1920,
      sampleRate: 48000,
      quantization: 'first_frame_at_or_after',
      fitPolicy: 'contain',
    },
  });
  await openEditor(page, h);
  await expect(page.locator('.source-block')).toHaveCount(6);
  await expect(page.locator('.cut-block')).toHaveCount(clips ?? (long ? 20 : 4));
  // Confirm a real UI command before capturing the saved indicator; fixture creation uses the API.
  await page.locator('.cut-select').first().click();
  const originalIn = await page.locator('.cut-block').first().getAttribute('data-in-pts');
  await page.getByRole('button', { name: 'Cắt In +1 khung', exact: true }).click();
  await expect
    .poll(() => page.locator('.cut-block').first().getAttribute('data-in-pts'))
    .not.toBe(originalIn);
  await page.getByRole('button', { name: 'Cắt In −1 khung', exact: true }).click();
  await expect(page.locator('.cut-block').first()).toHaveAttribute('data-in-pts', originalIn!);
  await expect(page.locator('.editor-save')).toHaveAttribute('data-state', 'saved');
  return h;
}

const visualEvidence = path.resolve(
  process.env.ECHOO_EDITOR_EVIDENCE_ROOT ?? 'claude/reports/assets',
  'M07_VISUAL_V10',
);
test('VISUAL V10 scene: seven official states and viewport geometry', async ({ page }) => {
  test.setTimeout(120000);
  const fonts: string[] = [];
  page.on('request', (r) => {
    if (/\.woff2?(?:$|\?)/.test(r.url())) fonts.push(r.url());
  });
  await visualScene(page);
  mkdirSync(path.join(visualEvidence, 'actual'), { recursive: true });
  const capture = async (name: string) => {
    await page.mouse.move(0, 0);
    await page.evaluate('document.activeElement?.blur()');
    await expect(page.getByRole('tooltip')).toHaveCount(0);
    await page.evaluate('document.fonts.ready');
    await page.screenshot({ path: path.join(visualEvidence, 'actual', name + '.png') });
  };
  await page.locator('.source-block').last().click();
  await page.locator('.trim-row button').first().click();
  await capture('01_segment_1835x831');
  await page.getByRole('button', { name: 'Hủy', exact: true }).click();
  await page.locator('.cut-select').nth(1).click();
  await page.getByRole('button', { name: 'Tập trung dựng', exact: true }).click();
  await capture('02_focus_1835x831');
  await page.keyboard.press('Escape');
  await page.locator('.source-block').last().click();
  await page.locator('.trim-row button').first().click();
  await page.setViewportSize({ width: 1366, height: 768 });
  await capture('03_segment_1366x768');
  await page.locator('.source-block').first().click();
  await expect(page.getByRole('alertdialog')).toBeVisible();
  await capture('04_dialog_1366x768');
  await page.getByRole('button', { name: 'Ở lại', exact: true }).click();
  await page.getByRole('button', { name: 'Hủy', exact: true }).click();
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.locator('.cut-select').nth(2).click();
  await capture('05_clip_1280x720');
  await page.getByRole('button', { name: 'Tập trung dựng', exact: true }).click();
  await capture('06_focus_1280x720');
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 1835, height: 831 });
  await capture('07_clip_1835x831');
  expect(fonts.length).toBeGreaterThan(0);
  expect(fonts.every((url) => new URL(url).origin === new URL(page.url()).origin)).toBe(true);
  expect(
    await page.evaluate<boolean>(
      `document.fonts.check('13px "IBM Plex Sans"') && document.fonts.check('12px "IBM Plex Mono"')`,
    ),
  ).toBe(true);
  const table = [];
  for (const [width, height] of [
    [1835, 831],
    [1536, 864],
    [1366, 768],
    [1280, 720],
  ]) {
    await page.setViewportSize({ width: width!, height: height! });
    for (const focus of [false, true]) {
      if (focus) await page.getByRole('button', { name: 'Tập trung dựng', exact: true }).click();
      const result = await page.evaluate<
        Record<
          'rail' | 'top' | 'library' | 'inspector' | 'toolbar' | 'cut' | 'source',
          { x: number; y: number; width: number; height: number; display: string }
        > & { document: number[] }
      >(`(() => {
        const box = (q) => {
          const e = document.querySelector(q);
          const b = e.getBoundingClientRect();
          return {
            x: b.x,
            y: b.y,
            width: b.width,
            height: b.height,
            display: getComputedStyle(e).display,
          };
        };
        return {
          rail: box('.product-sidebar'),
          top: box('.editor-toolbar'),
          library: box('.footage-drawer'),
          inspector: box('.footage-inspector-panel'),
          toolbar: box('.monitor-toolbar'),
          cut: box('.cut-timeline'),
          source: box('.source-timeline-panel'),
          document: [
            document.documentElement.scrollWidth,
            document.documentElement.clientWidth,
            document.documentElement.scrollHeight,
            document.documentElement.clientHeight,
          ],
        };
      })()`);
      table.push({ width, height, focus, ...result });
      expect(result.rail.width).toBeCloseTo(52, 0);
      expect(result.top.height).toBeCloseTo(48, 0);
      expect(result.toolbar.height).toBeCloseTo(44, 0);
      expect(result.cut.height).toBeCloseTo(focus ? 184 : width! < 1440 ? 132 : 156, 0);
      if (focus) {
        expect(result.library.display).toBe('none');
        expect(result.inspector.display).toBe('none');
        expect(result.source.display).toBe('none');
      } else {
        expect(result.library.width).toBeCloseTo(width! < 1440 ? 236 : 272, 0);
        expect(result.inspector.width).toBeCloseTo(width! < 1440 ? 284 : 316, 0);
      }
      expect(result.document[0]).toBe(result.document[1]);
      expect(result.document[2]).toBe(result.document[3]);
      if (focus) await page.keyboard.press('Escape');
    }
  }
  writeFileSync(path.join(visualEvidence, 'geometry.json'), JSON.stringify(table) + '\n');
});

test('VISUAL V10 quality: typography, hit areas, light theme and focus keyboard', async ({
  page,
}) => {
  test.setTimeout(120000);
  await visualScene(page);
  const table = [];
  for (const [width, height] of [
    [1835, 831],
    [1536, 864],
    [1366, 768],
    [1280, 720],
  ]) {
    await page.setViewportSize({ width: width!, height: height! });
    for (const mode of ['source', 'clip', 'focus']) {
      if (mode === 'source') await page.locator('.source-block').last().click();
      if (mode === 'clip') await page.locator('.cut-select').nth(2).click();
      if (mode === 'focus')
        await page.getByRole('button', { name: 'Tập trung dựng', exact: true }).click();
      const result = await auditV10(page);
      table.push({ width, height, mode, ...result });
      writeFileSync(path.join(visualEvidence, 'quality.json'), JSON.stringify(table) + '\n');
      expect(result.issues).toEqual([]);
      expect(result.buttons).toBeGreaterThan(0);
      if (mode === 'focus') await page.keyboard.press('Escape');
    }
  }
  const tabControls = await page.evaluate<number>(
    `(()=>{const all=[...document.querySelectorAll('.editor-root button,.editor-root input,.editor-root summary,.editor-root [tabindex]')].filter(e=>{const b=e.getBoundingClientRect();return b.width>0&&b.height>0&&!e.disabled&&e.checkVisibility();});all.forEach((e,i)=>{if(e.tabIndex<0)throw Error('Unreachable '+e.outerHTML);e.dataset.v10Tab=String(i);});return all.length;})()`,
  );
  await page.locator('[data-v10-tab="0"]').focus();
  const reached = new Set<number>([0]);
  for (let n = 0; n < tabControls + 20; n++) {
    await page.keyboard.press('Tab');
    const at = await page.evaluate<number>(
      `Number(document.activeElement?.getAttribute('data-v10-tab') ?? -1)`,
    );
    if (at >= 0) reached.add(at);
    if (reached.size === tabControls) break;
  }
  const missing = await page.evaluate<Array<{ index: number; label: string }>>(
    `[...document.querySelectorAll('[data-v10-tab]')].filter(e=>!${JSON.stringify([...reached])}.includes(Number(e.dataset.v10Tab))).map(e=>({index:Number(e.dataset.v10Tab),label:e.getAttribute('aria-label')||e.textContent}))`,
  );
  expect(missing).toEqual([]);
  expect(reached.size).toBe(tabControls);
  await page.evaluate(`document.documentElement.dataset.theme='light'`);
  expect(
    await page.evaluate<string>(
      `getComputedStyle(document.querySelector('.editor-root')).backgroundColor`,
    ),
  ).toBe('rgb(18, 19, 22)');
  await page.locator('.source-block').first().focus();
  await page.keyboard.press('f');
  await expect(page.locator('.editor-footage')).toHaveClass(/monitor-enlarged/);
  await page.keyboard.press('Escape');
  await expect(page.locator('.editor-footage')).not.toHaveClass(/monitor-enlarged/);
  await page.locator('.source-block').first().click();
  const input = page.getByRole('spinbutton', { name: 'Vào (s)', exact: true });
  await input.focus();
  await page.keyboard.press('f');
  await expect(page.locator('.editor-footage')).not.toHaveClass(/monitor-enlarged/);
  await page.locator('.source-block').last().click();
  await page.locator('.trim-row button').first().click();
  await page.locator('.source-block').first().click();
  await expect(page.getByRole('alertdialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await page.getByRole('button', { name: 'Hủy', exact: true }).click();
  const disabled = page.getByRole('button', { name: 'Xuất', exact: true });
  await page.getByRole('button', { name: 'Dựng', exact: true }).focus();
  await page.keyboard.press('Tab');
  await expect(disabled).toBeFocused();
  await expect(disabled).toHaveAttribute('aria-disabled', 'true');
  await expect(page.getByRole('tooltip')).toContainText('chưa sẵn sàng');
  expect(
    await page.evaluate<string>(
      `getComputedStyle(document.querySelector('.editor-modes button:last-child')).boxShadow`,
    ),
  ).toContain('111, 217, 195');
  await page.keyboard.press('Enter');
  await expect(page.locator('.editor-footage')).toBeVisible();
  await page.locator('.cut-select').first().click();
  await page.keyboard.press('f');
  await page.getByRole('button', { name: 'Thêm thao tác' }).click();
  await expect(page.getByRole('menu')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect(page.locator('.editor-footage')).toHaveClass(/monitor-enlarged/);
  const oldOut = await page.locator('.cut-block').first().getAttribute('data-out-pts');
  const trim = (await page
    .getByRole('button', { name: 'Cắt out clip 1', exact: true })
    .boundingBox())!;
  await page.mouse.move(trim.x + trim.width / 2, trim.y + trim.height / 2);
  await page.mouse.down();
  await page.mouse.move(trim.x - 50, trim.y + trim.height / 2, { steps: 8 });
  await page.mouse.up();
  await expect
    .poll(() => page.locator('.cut-block').first().getAttribute('data-out-pts'))
    .not.toBe(oldOut);
  const beforeOrder = await page.evaluate<string[]>(
    `[...document.querySelectorAll('.cut-block')].map(e=>e.getAttribute('data-segment-id'))`,
  );
  const last = (await page.locator('.cut-select').last().boundingBox())!,
    first = (await page.locator('.cut-select').first().boundingBox())!;
  await page.mouse.move(last.x + last.width / 2, last.y + 12);
  await page.mouse.down();
  await page.mouse.move(first.x + 8, first.y + 12, { steps: 12 });
  await page.mouse.up();
  await expect
    .poll(() =>
      page.evaluate<string[]>(
        `[...document.querySelectorAll('.cut-block')].map(e=>e.getAttribute('data-segment-id'))`,
      ),
    )
    .not.toEqual(beforeOrder);
  await page.keyboard.press('Escape');
  await page.evaluate(
    `(()=>{const e=document.createElement('button');e.id='v10-negative';e.textContent='Invalid';e.style.cssText='font-size:17px;height:41px';document.querySelector('.editor-root').append(e);})()`,
  );
  const negative = await auditV10(page);
  expect(negative.issues.some((v) => v.includes('font-size 17'))).toBe(true);
  expect(negative.issues.some((v) => v.includes('button-height 41'))).toBe(true);
  await page.evaluate(`document.querySelector('#v10-negative').remove()`);
  await page.getByRole('button', { name: '← Nội dung', exact: true }).click();
  await expect(page.locator('.editor-root')).toHaveCount(0);
  expect(
    await page.evaluate<string>(
      `getComputedStyle(document.querySelector('.product-main')).getPropertyValue('--paper').trim()`,
    ),
  ).toBe('#f6f6f4');
  expect(
    await page.evaluate<string>(
      `getComputedStyle(document.querySelector('.product-main')).fontFamily`,
    ),
  ).not.toContain('IBM Plex');
});

test('VISUAL V10 long content: 20 clips, 26 takes, long cut and CAS banner', async ({
  page,
  context,
}) => {
  test.setTimeout(120000);
  const h = await visualScene(page, true);
  // Library contracts have no arbitrary take/shot name. Stress their presentation labels only.
  await page.evaluate(`(()=>{
    const name='Tên take '+ 'n'.repeat(51),shot='Tên shot '+ 'n'.repeat(51);
    const e=document.querySelector('.library-take-name');e.textContent=name;e.title=name;e.setAttribute('aria-label',name);
    const s=document.querySelector('.editor-tree-shot > details > summary');s.textContent=shot;s.title=shot;s.setAttribute('aria-label',shot);
    const row=document.querySelector('.filmstrip-row > header button span');row.textContent=name;row.title=name;
  })()`);
  const rows = [];
  for (const [width, height] of [
    [1835, 831],
    [1536, 864],
    [1366, 768],
    [1280, 720],
  ]) {
    await page.setViewportSize({ width: width!, height: height! });
    for (const focus of [false, true]) {
      if (focus) await page.getByRole('button', { name: 'Tập trung dựng', exact: true }).click();
      for (let i = 0; i < 20; i++) {
        await page.locator('.cut-select').nth(i).click();
        await expect(page.locator('.cut-block').nth(i)).toHaveAttribute('data-focused', 'true');
        for (const edge of ['in', 'out']) {
          const selector = JSON.stringify(
            '[aria-label="Cắt ' + edge + ' clip ' + String(i + 1) + '"]',
          );
          const hit = await page.evaluate<{ width: number; height: number; points: boolean }>(
            `(()=>{const el=document.querySelector(${selector}),b=el.getBoundingClientRect();return {width:b.width,height:b.height,points:[[0,0],[-9,-9],[9,9]].every(([dx,dy])=>{const target=document.elementFromPoint(b.x+b.width/2+dx,b.y+b.height/2+dy);return target===el||el.contains(target);})};})()`,
          );
          expect(hit.width).toBeGreaterThanOrEqual(24);
          expect(hit.height).toBeGreaterThanOrEqual(24);
          expect(hit.points).toBe(true);
        }
      }
      const result = await auditV10(page);
      rows.push({ width, height, focus, ...result });
      writeFileSync(path.join(visualEvidence, 'long-content.json'), JSON.stringify(rows) + '\n');
      expect(result.issues).toEqual([]);
      const next = await (await editorNavigation(page, 'Mở Dựng Cảnh →')).boundingBox();
      expect(next!.x + next!.width).toBeLessThanOrEqual(width!);
      if (await page.getByRole('menu').isVisible()) await page.keyboard.press('Escape');
      expect(
        await page.getByRole('button', { name: 'Bản dựng đang chỉnh' }).getAttribute('title'),
      ).toHaveLength(80);
      if (!focus) {
        const truncation = await page.evaluate<{
          ellipsis: string;
          clipped: boolean;
          title: string;
          aria: string;
        }>(
          `(()=>{const el=document.querySelector('.library-take-name');return {ellipsis:getComputedStyle(el).textOverflow,clipped:el.scrollWidth>el.clientWidth,title:el.getAttribute('title'),aria:el.getAttribute('aria-label')};})()`,
        );
        expect(truncation.ellipsis).toBe('ellipsis');
        expect(truncation.clipped).toBe(true);
        expect(truncation.title).toHaveLength(60);
        expect(truncation.aria).toBe(truncation.title);
        await expect(page.getByRole('button', { name: 'Bản dựng đang chỉnh' })).toHaveText('▤');
      }
      if (!focus && [1835, 1280].includes(width!))
        await page.screenshot({
          path: path.join(visualEvidence, 'actual', `long_${width}x${height}.png`),
        });
      if (focus) await page.keyboard.press('Escape');
    }
  }
  const tabB = await context.newPage();
  await openEditor(tabB, h);
  await tabB.locator('.cut-select').last().focus();
  await tabB.keyboard.press('Delete');
  await expect(tabB.locator('.cut-block')).toHaveCount(19);
  const stableLibrary = await h.api<EditorLibraryView>('studioEditorLibrary', {
    contentId: h.content.id,
  });
  const stableCut = stableLibrary.scenes[0]!.shots[0]!.assemblies[0]!;
  const stableTimeline = await h.api('studioEditorRead', {
    kind: 'timeline',
    id: stableCut.timelineId,
  });
  await page.locator('.cut-select').last().focus();
  await page.keyboard.press('Delete');
  const banner = page.locator('[data-conflict=true]');
  await expect(banner).toContainText('chưa được áp dụng');
  await expect(
    banner.getByRole('button', { name: 'Thử lại trên bản mới', exact: true }),
  ).toHaveAttribute('title', 'Áp dụng lại thao tác lên phiên bản mới nhất');
  await expect(banner).toContainText('không ghi đè');
  expect(
    await page.evaluate<boolean>(
      `(()=>{const b=document.querySelector('[data-conflict=true]').getBoundingClientRect(),c=document.querySelector('.cut-region').getBoundingClientRect(),text=document.querySelector('.cut-failure-text');return b.top>=c.top&&b.bottom<=c.bottom&&getComputedStyle(text).webkitLineClamp==='2'&&text.title===text.textContent})()`,
    ),
  ).toBe(true);
  await expect(page.locator('.cut-block')).toHaveCount(19);
  const library = await h.api<EditorLibraryView>('studioEditorLibrary', {
    contentId: h.content.id,
  });
  const cut = library.scenes[0]!.shots[0]!.assemblies[0]!;
  expect(cut.clips).toEqual(stableCut.clips);
  expect(await h.api('studioEditorRead', { kind: 'timeline', id: cut.timelineId })).toEqual(
    stableTimeline,
  );
  for (const [width, height] of [
    [1835, 831],
    [1536, 864],
    [1366, 768],
    [1280, 720],
  ]) {
    await page.setViewportSize({ width: width!, height: height! });
    expect((await auditV10(page, true)).issues).toEqual([]);
    if ([1835, 1280].includes(width!))
      await page.screenshot({
        path: path.join(visualEvidence, 'actual', `long_cas_${width}x${height}.png`),
      });
    await page.getByRole('button', { name: 'Tập trung dựng', exact: true }).click();
    expect((await auditV10(page, true)).issues).toEqual([]);
    await page.keyboard.press('Escape');
  }
  await banner.getByRole('button', { name: 'Tải bản mới nhất', exact: true }).click();
  await expect(banner).toHaveCount(0);
  await expect(page.locator('.cut-block')).toHaveCount(19);
  const longError = 'Không đọc được đoạn. '.padEnd(200, 'n');
  await page.route('**/api/v1/studioEditorRead', async (route) => {
    if (
      (route.request().postDataJSON() as { input: { kind: string } }).input.kind === 'source' &&
      !(await page.evaluate<boolean>('window.v10ReadRetry === true').catch(() => false))
    )
      await route.fulfill({
        status: 409,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: false,
          contractVersion: 1,
          requestId: (route.request().postDataJSON() as { requestId: string }).requestId,
          error: { code: 'EDITOR_SOURCE_UNAVAILABLE', message: longError, retryable: false },
        }),
      });
    else await route.continue();
  });
  await page.reload();
  await expect(page.locator('.take-read-error').first()).toContainText(longError);
  await page.evaluate(
    `document.addEventListener('click',event=>{if(event.target.closest('.take-read-error button'))window.v10ReadRetry=true;},{capture:true})`,
  );
  for (const [width, height] of [
    [1835, 831],
    [1536, 864],
    [1366, 768],
    [1280, 720],
  ]) {
    await page.setViewportSize({ width: width!, height: height! });
    expect((await auditV10(page)).issues).toEqual([]);
    if ([1835, 1280].includes(width!))
      await page.screenshot({
        path: path.join(visualEvidence, 'actual', `long_error_${width}x${height}.png`),
      });
    await page.getByRole('button', { name: 'Tập trung dựng', exact: true }).click();
    expect((await auditV10(page)).issues).toEqual([]);
    await expect(page.locator('.source-timeline-panel')).toBeHidden();
    await page.keyboard.press('Escape');
  }
  const failedRows = await page
    .locator('.take-timeline')
    .filter({ has: page.locator('.take-read-error') })
    .all();
  const failedLabels = await Promise.all(failedRows.map((row) => row.getAttribute('aria-label')));
  expect(failedLabels.length).toBeGreaterThan(0);
  // The existing retry refreshes the shared strip queue, including all visible failed rows.
  // Click once before that refresh can replace neighbouring error buttons.
  await page
    .getByRole('region', { name: failedLabels[0]!, exact: true })
    .getByRole('button', { name: 'Thử lại', exact: true })
    .click();
  for (const label of failedLabels)
    await expect(
      page.getByRole('region', { name: label!, exact: true }).locator('.take-read-error'),
    ).toHaveCount(0);
  expect(await page.evaluate<boolean>('window.v10ReadRetry')).toBe(true);
  await expect(page.locator('.take-read-error')).toHaveCount(0);
  await tabB.close();
});

const polishEvidence = path.resolve(
  process.env.ECHOO_EDITOR_EVIDENCE_ROOT ?? 'claude/reports/assets',
  'M07_FINAL_POLISH',
);
const waitFrames = (page: Page, ms: number) =>
  page.evaluate(
    `new Promise(resolve=>{const end=performance.now()+${ms};function tick(){if(performance.now()>=end)resolve();else requestAnimationFrame(tick)}requestAnimationFrame(tick)})`,
  );
async function cutViewport(page: Page) {
  return page.evaluate<{ left: number; width: number; total: number; x: number; time: number }>(
    `(()=>{const s=document.querySelector('.cut-strip'),p=document.querySelector('.cut-playhead').getBoundingClientRect(),b=s.getBoundingClientRect();return {left:s.scrollLeft,width:s.clientWidth,total:s.scrollWidth,x:p.x-b.x,time:Number(document.querySelector('.cut-ruler').getAttribute('aria-valuenow'))}})()`,
  );
}
async function caption(page: Page, text: string) {
  await page.evaluate(
    `(()=>{let el=document.getElementById('polish-caption');if(!el){el=document.createElement('div');el.id='polish-caption';Object.assign(el.style,{position:'fixed',top:'52px',left:'50%',transform:'translateX(-50%)',background:'#16181b',color:'#e7e8ea',padding:'8px 16px',zIndex:'99999',pointerEvents:'none',fontSize:'15px'});document.body.append(el);}el.textContent=${JSON.stringify(text)}})()`,
  );
  await waitFrames(page, 1800);
}

test('POLISH archive: collapsed takes, deleted rows, refusal, restore and reload; human walkthrough', async ({
  browser,
}) => {
  test.setTimeout(120000);
  mkdirSync(polishEvidence, { recursive: true });
  const context = await browser.newContext({
    recordVideo: {
      dir: path.join(polishEvidence, 'recording'),
      size: { width: 1835, height: 831 },
    },
  });
  const page = await context.newPage();
  try {
    const h = await visualScene(page, false, 5);
    const shot = (
      await h.api<EditorLibraryView>('studioEditorLibrary', { contentId: h.content.id })
    ).scenes[0]!.shots[0]!;
    const take = shot.takes[0]!;
    const { data } = await h.api<{ data: { probes: EditorProbe[] } }>('studioEditorRead', {
      kind: 'source',
      id: take.source!.sourceId,
    });
    const probe = data.probes[0]!,
      v = probe.streams.find((s) => s.kind === 'video')!;
    for (let i = 0; i < 2; i++)
      await h.api('studioEditorCreate', {
        schemaVersion: 1,
        commandId: 'polish_extra_' + String(i),
        id: 'polish_extra_' + String(i),
        expectedRevision: 0,
        actorKind: 'person',
        kind: 'segment',
        ownerId: shot.owner!.ownerId,
        sourceId: take.source!.sourceId,
        probeProfileDigest: probe.profileDigest,
        sha256: take.sha256,
        inPTS: v.framePTS[95 + i * 15],
        outPTS: v.framePTS[110 + i * 15],
        timebase: v.timebase,
        streams: probe.streams.map((s) => s.index),
      });
    await page.reload();
    await expect(page.locator('.source-block')).toHaveCount(8);
    for (let i = 0; i < 2; i++) {
      await page.locator('.source-block[data-segment-id="polish_extra_' + String(i) + '"]').click();
      await page.getByRole('button', { name: 'Xóa', exact: true }).click();
      await page
        .getByRole('alertdialog')
        .getByRole('button', { name: 'Xóa đoạn', exact: true })
        .click();
      await expect(page.locator('.source-block')).toHaveCount(7 - i);
    }
    const row = page.locator('.editor-tree-take').first(),
      chip = row.locator('.take-segment-count');
    await expect(chip).toHaveText('2 đoạn');
    await expect(chip).toHaveAttribute('aria-expanded', 'false');
    await expect(row.locator('.library-segment,.archived-take-ranges')).toHaveCount(0);
    await page.screenshot({ path: path.join(polishEvidence, 'library-collapsed.png') });
    await caption(page, '1. Take đóng mặc định; bấm chip để xem đoạn');
    await chip.click();
    await expect(row.locator('.library-segment')).toHaveCount(2);
    const group = row.locator('.archived-take-ranges');
    await expect(group.locator('summary')).toHaveText('Đoạn đã xóa (2)');
    await expect(group).not.toHaveAttribute('open');
    await page.screenshot({ path: path.join(polishEvidence, 'library-expanded.png') });
    await group.locator('summary').click();
    await expect(group.locator('.archived-block')).toHaveCount(2);
    const rows = await page.evaluate<
      Array<{ text: string; height: number; nowrap: string; title: string }>
    >(
      `[...document.querySelectorAll('.editor-tree-take:first-child .archived-take-ranges .archived-block')].map(el=>{const s=el.querySelector('span');return {text:s.textContent.trim(),height:el.getBoundingClientRect().height,nowrap:getComputedStyle(s).whiteSpace,title:s.title}})`,
    );
    for (const r of rows) {
      expect(r.height).toBeLessThanOrEqual(32);
      expect(r.text).not.toContain('Đoạn');
      expect(r.nowrap).toBe('nowrap');
      expect(r.title).toBe(r.text.trim());
    }
    await page.screenshot({ path: path.join(polishEvidence, 'library-deleted.png') });
    await chip.click();
    await chip.click();
    await expect(group).not.toHaveAttribute('open');
    await group.locator('summary').click();
    await caption(page, '2. Đoạn đã xóa: thời gian một dòng, có thể khôi phục');
    // A real transport refusal must leave the deleted row present and expose the existing error inline.
    await page.route('**/studioEditorRootCommand', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          contractVersion: 1,
          requestId: (route.request().postDataJSON() as { requestId: string }).requestId,
          ok: false,
          error: { code: 'EDITOR_REVISION_CONFLICT', retryable: false, message: 'synthetic' },
        }),
      }),
    );
    await group.getByRole('button', { name: 'Khôi phục', exact: true }).first().click();
    await expect(group.getByRole('alert')).toBeVisible();
    await expect(group.locator('.archived-block')).toHaveCount(2);
    await page.unroute('**/studioEditorRootCommand');
    await group.getByRole('button', { name: 'Khôi phục', exact: true }).first().click();
    await expect(chip).toHaveText('3 đoạn');
    await expect(group.locator('summary')).toHaveText('Đoạn đã xóa (1)');
    await expect(page.locator('.source-block')).toHaveCount(7);
    await caption(page, '3. Khôi phục thành công: 3 đoạn hoạt động, còn 1 đoạn đã xóa');
    await page.screenshot({ path: path.join(polishEvidence, 'library-restored.png') });
    await page.reload();
    await expect(chip).toHaveText('3 đoạn');
    await expect(row.locator('.library-segment')).toHaveCount(0);
    await chip.click();
    await expect(group.locator('summary')).toHaveText('Đoạn đã xóa (1)');
    await cutZoom(page, 3);
    await page.getByRole('button', { name: 'Xem thử bản dựng', exact: true }).click();
    await caption(page, '4. Phóng 3×, phát 5 clip: viewport theo playhead');
    await expect.poll(async () => (await cutViewport(page)).left).toBeGreaterThan(0);
    const strip = await page.locator('.cut-strip').boundingBox();
    await page.mouse.move(strip!.x + 100, strip!.y + 40);
    await page.mouse.wheel(80, 0);
    await expect(page.getByRole('button', { name: 'Theo playhead', exact: true })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    await expect(page.getByRole('button', { name: 'Theo playhead', exact: true })).toHaveAttribute(
      'data-variant',
      'ghost',
    );
    await caption(page, '5. Cuộn tay tạm tắt theo playhead');
    await page.getByRole('button', { name: 'Tạm dừng xem thử', exact: true }).click();
    await page.getByRole('button', { name: 'Phát xem thử', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Theo playhead', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await caption(page, '6. Play bật lại theo playhead');
    await expect(page.locator('.editor-sequence')).toHaveAttribute('data-state', 'finished', {
      timeout: 15000,
    });
  } finally {
    const video = page.video()!;
    await context.close();
    await video.saveAs(path.join(polishEvidence, 'po-walkthrough.webm'));
  }
});

test('POLISH follow: five clips, page turns, pause, override, seek, zoom anchor and viewport-only effects', async ({
  page,
}) => {
  test.setTimeout(90000);
  const h = await visualScene(page, false, 5);
  await cutZoom(page, 3);
  const before = await h.api<EditorLibraryView>('studioEditorLibrary', { contentId: h.content.id });
  const cut = before.scenes[0]!.shots[0]!.assemblies[0]!;
  const timeline = await h.api('studioEditorRead', { kind: 'timeline', id: cut.timelineId });
  await page.evaluate(
    `(()=>{const el=document.querySelector('.cut-strip'),original=el.scrollTo;window.polishScrollCalls=[];el.scrollTo=function(options){const v=document.querySelector('.editor-sequence video:not([hidden])'),before=v?.currentTime,selected=document.querySelector('.cut-block[data-focused=true]')?.dataset.cutIndex;const result=original.call(this,options);window.polishScrollCalls.push({before,after:v?.currentTime,selected,selectedAfter:document.querySelector('.cut-block[data-focused=true]')?.dataset.cutIndex,behavior:options.behavior});return result;}})()`,
  );
  await page.evaluate(
    `window.polishSamples=[];window.polishTimer=setInterval(()=>{const s=document.querySelector('.cut-strip'),p=document.querySelector('.cut-playhead').getBoundingClientRect(),b=s.getBoundingClientRect(),v=document.querySelector('.editor-sequence video:not([hidden])');window.polishSamples.push({left:s.scrollLeft,width:s.clientWidth,total:s.scrollWidth,x:p.x-b.x,time:v?.currentTime,source:document.querySelector('.source-scroll').scrollLeft,playing:document.querySelector('.editor-sequence')?.dataset.state})},100)`,
  );
  await page.getByRole('button', { name: 'Xem thử bản dựng', exact: true }).click();
  await expect(page.locator('.editor-sequence')).toHaveAttribute('data-state', 'finished', {
    timeout: 20000,
  });
  const samples = await page.evaluate<
    Array<{ left: number; width: number; total: number; x: number; time: number; playing: string }>
  >('clearInterval(window.polishTimer);window.polishSamples');
  const scrollCalls = await page.evaluate<
    Array<{
      before: number;
      after: number;
      selected: string;
      selectedAfter: string;
      behavior: string;
    }>
  >('window.polishScrollCalls');
  expect(scrollCalls.length).toBeGreaterThan(0);
  for (const call of scrollCalls) {
    expect(call.after).toBe(call.before);
    expect(call.selectedAfter).toBe(call.selected);
  }
  const sourceScrolls = await page.evaluate<number[]>('window.polishSamples.map(s=>s.source)');
  expect(new Set(sourceScrolls).size).toBe(1);
  const start = samples.findIndex((s) => s.left > 0);
  expect(start).toBeGreaterThan(0);
  const active = samples.slice(start).filter((s) => s.playing === 'playing');
  for (let i = 0; i < active.length; i++) {
    expect(active[i]!.x).toBeGreaterThanOrEqual(-1);
    expect(active[i]!.x).toBeLessThanOrEqual(active[i]!.width + 1);
    if (i) expect(active[i]!.left).toBeGreaterThanOrEqual(active[i - 1]!.left - 0.1);
  }
  const turns = samples.filter(
    (s, i) =>
      s.left > (samples[i - 1]?.left ?? 0) + 0.1 &&
      (i === 1 || Math.abs((samples[i - 1]?.left ?? 0) - (samples[i - 2]?.left ?? 0)) < 0.1),
  ).length;
  expect(turns).toBeLessThanOrEqual(Math.ceil(samples[0]!.total / (0.6 * samples[0]!.width)));
  mkdirSync(polishEvidence, { recursive: true });
  writeFileSync(
    path.join(polishEvidence, 'follow-samples.json'),
    JSON.stringify({ samples, turns }),
  );
  await page.getByRole('button', { name: 'Phát xem thử', exact: true }).click();
  await expect.poll(async () => (await cutViewport(page)).time).toBeGreaterThan(0.3);
  await page.getByRole('button', { name: 'Tạm dừng xem thử', exact: true }).click();
  const paused = (await cutViewport(page)).left;
  await waitFrames(page, 2000);
  expect((await cutViewport(page)).left).toBe(paused);
  await page.getByRole('button', { name: 'Phát xem thử', exact: true }).click();
  const strip = await page.locator('.cut-strip').boundingBox();
  await page.mouse.move(strip!.x + 100, strip!.y + 40);
  await page.mouse.wheel(120, 0);
  await expect(page.getByRole('button', { name: 'Theo playhead', exact: true })).toHaveAttribute(
    'aria-pressed',
    'false',
  );
  await waitFrames(page, 300);
  const overridden = (await cutViewport(page)).left;
  await waitFrames(page, 2000);
  expect((await cutViewport(page)).left).toBe(overridden);
  await page.getByRole('button', { name: 'Tạm dừng xem thử', exact: true }).click();
  await page.getByRole('button', { name: 'Phát xem thử', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Theo playhead', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await page.getByRole('button', { name: 'Tạm dừng xem thử', exact: true }).click();
  await seekRuler(page, 8);
  await expect
    .poll(async () => {
      const v = await cutViewport(page);
      return v.x >= 0 && v.x <= v.width;
    })
    .toBe(true);
  await page.evaluate(
    `new Promise(resolve=>{const el=document.querySelector('.cut-strip');let old=el.scrollLeft,stable=0;function tick(){stable=Math.abs(el.scrollLeft-old)<.1?stable+1:0;old=el.scrollLeft;if(stable>=6)resolve();else requestAnimationFrame(tick)}requestAnimationFrame(tick)})`,
  );
  const anchor = await cutViewport(page);
  await page.getByRole('button', { name: 'Phóng to bản dựng thêm', exact: true }).click();
  expect((await cutViewport(page)).x).toBeCloseTo(anchor.x, 0);
  const mediaBefore = await page.evaluate<number>(
    "document.querySelector('.editor-sequence video:not([hidden])').currentTime",
  );
  await page.getByRole('button', { name: 'Theo playhead', exact: true }).click();
  const ruler = page.getByRole('slider', { name: 'Vị trí bản dựng', exact: true });
  await ruler.press('End');
  await expect
    .poll(async () => {
      const v = await cutViewport(page);
      return v.x >= 0 && v.x <= v.width;
    })
    .toBe(true);
  // Scrolling alone must never seek paused media, change selection or write a revision.
  const selected = await page
    .locator('.cut-block[data-focused=true]')
    .getAttribute('data-cut-index');
  const mediaAt = await page.evaluate<number>(
    "document.querySelector('.editor-sequence video:not([hidden])').currentTime",
  );
  await page.mouse.move(strip!.x + 100, strip!.y + 40);
  await page.mouse.wheel(-180, 0);
  await waitFrames(page, 300);
  expect(
    await page.evaluate<number>(
      "document.querySelector('.editor-sequence video:not([hidden])').currentTime",
    ),
  ).toBe(mediaAt);
  expect(await page.locator('.cut-block[data-focused=true]').getAttribute('data-cut-index')).toBe(
    selected,
  );
  expect(await h.api('studioEditorRead', { kind: 'timeline', id: cut.timelineId })).toEqual(
    timeline,
  );
  expect(mediaBefore).toBeGreaterThanOrEqual(0);
  // Real ruler pointer drag from the visible viewport toward a hidden time pages once.
  const rulerBox = await ruler.boundingBox();
  await page.mouse.move(strip!.x + strip!.width - 15, rulerBox!.y + 8);
  await page.mouse.down();
  await page.mouse.move(strip!.x + strip!.width + 120, rulerBox!.y + 8, { steps: 4 });
  await page.mouse.up();
  await expect
    .poll(async () => {
      const v = await cutViewport(page);
      return v.x >= 0 && v.x <= v.width;
    })
    .toBe(true);
  await page.locator('.cut-select').first().click();
  const original = await page.locator('.cut-block').first().getAttribute('data-out-pts');
  const handle = await page
    .getByRole('button', { name: 'Cắt out clip 1', exact: true })
    .boundingBox();
  await page.mouse.move(handle!.x + handle!.width / 2, handle!.y + handle!.height / 2);
  await page.mouse.down();
  await page.mouse.move(handle!.x - 12, handle!.y + handle!.height / 2, { steps: 4 });
  await page.mouse.up();
  await expect
    .poll(() => page.locator('.cut-block').first().getAttribute('data-out-pts'))
    .not.toBe(original);
  await page.locator('.cut-select').first().focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('.cut-block').nth(1)).toHaveAttribute('data-focused', 'true');
});

test('POLISH geometry and layout: twenty clips, four viewports, ruler keyboard and V10 negative controls', async ({
  page,
}) => {
  test.setTimeout(120000);
  await visualScene(page, false, 20);
  await expect(page.getByRole('button', { name: 'Theo playhead', exact: true })).toHaveAttribute(
    'data-variant',
    'accent',
  );
  await expect(page.locator('.rail-settings > summary')).toHaveAttribute(
    'title',
    'Tuỳ chọn giao diện và ngôn ngữ',
  );
  await expect(page.locator('.rail-settings .lucide-sliders-horizontal')).toBeVisible();
  await expect(page.locator('.product-sidebar .lucide-settings')).toHaveCount(1);
  const results = [];
  for (const [width, height] of [
    [1835, 831],
    [1536, 864],
    [1366, 768],
    [1280, 720],
  ]) {
    await page.setViewportSize({ width: width!, height: height! });
    for (const focus of [false, true]) {
      if (focus) await page.getByRole('button', { name: 'Tập trung dựng', exact: true }).click();
      await page.getByRole('slider', { name: 'Vị trí bản dựng', exact: true }).press('Home');
      for (let second = 0; second < 40; second++) {
        if (second)
          await page
            .getByRole('slider', { name: 'Vị trí bản dựng', exact: true })
            .press('Shift+ArrowRight');
        const check = await page.evaluate<boolean>(
          `(()=>{const t=Number(document.querySelector('.cut-ruler').getAttribute('aria-valuenow')),boxes=[...document.querySelectorAll('.cut-block')];let start=0;const block=boxes.find((e,i)=>{const n=Number(e.dataset.seconds);const inside=t<start+n||i===boxes.length-1;start+=n;return inside;});const p=document.querySelector('.cut-playhead').getBoundingClientRect(),b=block.getBoundingClientRect();return p.x>=b.left-1&&p.x<=b.right+1})()`,
        );
        expect(check).toBe(true);
      }
      await page.locator('.cut-select').last().click();
      const header = await page.evaluate<boolean[]>(
        '[...document.querySelectorAll(".cut-name,.cut-stats")].map(e=>e.scrollWidth<=e.clientWidth)',
      );
      expect(header).toEqual([true, true]);
      const labels = await page.evaluate<Array<{ overlap: boolean; outside: boolean }>>(
        `[...document.querySelectorAll('.cut-source-badge')].map(e=>{const l=e.querySelector('.cut-label'),d=e.querySelector('.cut-duration'),b=e.getBoundingClientRect(),lb=l.getBoundingClientRect(),db=d.getBoundingClientRect();return {overlap:db.width>0&&lb.right>db.left+.1,outside:lb.left<b.left||lb.right>b.right+.1}})`,
      );
      expect(labels.every((l) => !l.overlap && !l.outside)).toBe(true);
      const inputs = await page.evaluate<Array<{ scroll: number; client: number }>>(
        '[...document.querySelectorAll(".footage-inspector-panel input[type=number]")].map(e=>({scroll:e.scrollWidth,client:e.clientWidth}))',
      );
      for (const i of inputs) expect(i.scroll).toBeLessThanOrEqual(i.client);
      if (!focus) {
        await page.locator('.source-block').first().click();
        const sourceFields = await page.evaluate<Array<{ scroll: number; client: number }>>(
          '[...document.querySelectorAll(".segment-inspector input[type=number]")].map(e=>({scroll:e.scrollWidth,client:e.clientWidth}))',
        );
        expect(sourceFields).toHaveLength(2);
        for (const field of sourceFields) expect(field.scroll).toBeLessThanOrEqual(field.client);
        await page.locator('.cut-select').last().click();
      }
      const newTargets = await page.evaluate<
        Array<{ width: number; height: number; hit: boolean }>
      >(
        `[...document.querySelectorAll('.cut-ruler,[aria-label="Theo playhead"],[aria-label="Âm lượng"]')].map(el=>{const b=el.getBoundingClientRect(),strip=el.closest('.cut-strip')?.getBoundingClientRect(),cx=strip?(Math.max(strip.left,b.left)+Math.min(strip.right,b.right))/2:b.x+b.width/2,points=[[0,0],[-9,-9],[9,9]].map(([dx,dy])=>{const hit=document.elementFromPoint(cx+dx,b.y+b.height/2+dy);return {inside:el===hit||el.contains(hit),cover:hit?.tagName+'.'+hit?.className,x:cx+dx,y:b.y+b.height/2+dy}});return {name:el.getAttribute('aria-label')||el.className,width:b.width,height:b.height,hit:points.every(p=>p.inside),points}})`,
      );
      expect(newTargets).toHaveLength(3);
      for (const target of newTargets) {
        expect(target.width).toBeGreaterThanOrEqual(24);
        expect(target.height).toBeGreaterThanOrEqual(24);
        expect(target.hit, JSON.stringify(target)).toBe(true);
      }
      const audit = await auditV10(page);
      expect(audit.issues).toEqual([]);
      results.push({ width, height, focus, labels, inputs, audit });
      if (width === 1280 && !focus)
        await page.screenshot({ path: path.join(polishEvidence, 'cut-header-1280.png') });
      const ruler = await page.locator('.cut-ruler').boundingBox();
      expect(ruler!.height).toBeGreaterThanOrEqual(24);
      if (width === 1280)
        await page.screenshot({
          path: path.join(polishEvidence, focus ? 'twenty-focus-1280.png' : 'twenty-1280.png'),
        });
      if (focus) await page.keyboard.press('Escape');
    }
  }
  writeFileSync(path.join(polishEvidence, 'layout.json'), JSON.stringify(results));
  // Positive V10 control above; inject an overlapping duration to prove sibling audit catches M1.
  const bad = await page.evaluate<boolean>(
    `(()=>{const el=document.querySelector('.cut-duration');el.style.position='absolute';el.style.left='20px';const l=el.parentElement.querySelector('.cut-label').getBoundingClientRect(),d=el.getBoundingClientRect();return l.right>d.left})()`,
  );
  expect(bad).toBe(true);
});

/** Scene fixtures use completed synthetic generation records; all edits below use the real HTTP engine. */
async function sceneSeed(page: Page, count = 3) {
  const h = (current = await harness({
    three: true,
    playback: true,
    many: count > 3,
    sceneShots: count,
  }));
  if (count > 3)
    await page.addInitScript(
      (id) =>
        localStorage.setItem(
          'echoo.editor.checked.' + id,
          JSON.stringify({ '1:legacy_primary': ['take_a'] }),
        ),
      h.content.id,
    );
  await page.setViewportSize({ width: 1835, height: 831 });
  await openEditor(page, h);
  await openTake(page, 'A', '#1 · Phương án 1');
  const library = () =>
    h.api<EditorLibraryView>('studioEditorLibrary', { contentId: h.content.id });
  let lib = await library();
  const output = {
    presetId: 'content_vertical',
    presetVersion: 1,
    fps: { num: 30, den: 1 },
    width: 1080,
    height: 1920,
    sampleRate: 48000,
    quantization: 'first_frame_at_or_after',
    fitPolicy: 'contain',
  };
  for (let i = 0; i < count; i++) {
    const key = ['a', 'b', 'c'][i] ?? `many_${i}`;
    let ownerId = lib.scenes[0]!.shots[0]!.owner!.ownerId;
    if (i) {
      ownerId = `scene_shot_owner_${i}`;
      await h.api('studioEditorCreate', {
        schemaVersion: 1,
        actorKind: 'person',
        kind: 'owner',
        commandId: ownerId,
        id: ownerId,
        expectedRevision: 0,
        workspaceId: lib.workspaceId,
        contentId: h.content.id,
        scope: 'shot',
        sceneOrder: 1,
        shotId: h.sceneShotIds[i],
      });
    }
    const source = i
      ? await h.local<{ sourceId: string }>('register-source', {
          schemaVersion: 1,
          actorKind: 'person',
          commandId: `scene_source_${i}`,
          id: `scene_source_${i}`,
          expectedRevision: 0,
          workspaceId: lib.workspaceId,
          ownerId,
          assetId: `take_${key}`,
        })
      : lib.scenes[0]!.shots[0]!.takes[0]!.source!;
    const { data } = await h.api<{ data: { probes: EditorProbe[] } }>('studioEditorRead', {
      kind: 'source',
      id: source.sourceId,
    });
    const probe = data.probes[0]!,
      video = probe.streams.find((s) => s.kind === 'video')!;
    const segmentId = `scene_segment_${i}`;
    const take = (await library()).scenes[0]!.shots.flatMap((s) => s.takes).find(
      (t) => t.assetId === `take_${key}`,
    )!;
    await h.api('studioEditorCreate', {
      schemaVersion: 1,
      actorKind: 'person',
      kind: 'segment',
      commandId: segmentId,
      id: segmentId,
      expectedRevision: 0,
      ownerId,
      sourceId: source.sourceId,
      probeProfileDigest: probe.profileDigest,
      sha256: take.sha256,
      inPTS: video.framePTS[30],
      outPTS: video.framePTS[180],
      timebase: video.timebase,
      streams: probe.streams.map((s) => s.index),
    });
    const owner = (await library()).scenes[0]!.shots.find(
      (s) => s.owner?.ownerId === ownerId,
    )!.owner!;
    await h.api('studioEditorRootCommand', {
      schemaVersion: 1,
      actorKind: 'person',
      kind: 'createShotAssemblyFromSegments',
      commandId: `scene_cut_${i}`,
      ownerId,
      expectedOwnerRevision: owner.revision,
      title:
        i === 1 || count > 3
          ? `Bản dựng Shot ${i + 1} · ${'Nhãn dài trong cảnh '.repeat(5)}`
          : `Bản dựng Shot ${i + 1}`,
      output,
      segments: [{ segmentId, segmentRevision: 1 }],
    });
    lib = await library();
    const shot = lib.scenes[0]!.shots.find((s) => s.owner?.ownerId === ownerId)!;
    const initial = await h.api<EditorRecord>('studioEditorRead', {
      kind: 'timeline',
      id: shot.assemblies[0]!.timelineId,
    });
    const first = (initial.data.document as TimelineDocumentV1).clips.find((c) =>
      c.lanes.includes('video'),
    )!;
    await h.api('studioEditorCommand', {
      schemaVersion: 1,
      actorKind: 'person',
      commandId: `scene_initial_trim_${i}`,
      timelineId: initial.id,
      expectedTimelineRevision: initial.revision,
      expectedHistoryCursorId: initial.data.history_cursor_id,
      operations: [
        {
          kind: 'trim',
          clipId: first.id,
          edge: 'out',
          sourceInPTS: first.sourceInPTS,
          sourceOutPTS: video.framePTS[120],
          rippleTrackIds: [],
        },
      ],
    });
    await h.api('studioEditorRootCommand', {
      schemaVersion: 1,
      actorKind: 'person',
      kind: 'setActiveAssembly',
      commandId: `scene_active_${i}`,
      ownerId,
      expectedOwnerRevision: shot.owner!.revision,
      assemblyId: shot.assemblies[0]!.assemblyId,
      expectedAssemblyRevision: shot.assemblies[0]!.revision,
    });
  }
  await h.api('studioShotSave', {
    contentId: h.content.id,
    sceneOrder: 1,
    fields: {
      visualDescription: 'Chưa xong',
      durationSeconds: 3,
      camera: '',
      dialogue: '',
      voiceOver: '',
      onScreenText: '',
      storyboardPrompt: '',
      generationNotes: '',
    },
  });
  await page.reload();
  await expect(page.locator('.editor-footage')).toBeVisible();
  await page.getByRole('button', { name: 'Dựng', exact: true }).click();
  return { h, library, output };
}
async function createScene(page: Page, placeholder = false) {
  await page.getByRole('button', { name: 'Tạo cảnh', exact: true }).click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog.getByRole('checkbox', { name: 'Dùng bản dựng đã xong' })).toHaveCount(3);
  if (placeholder)
    await dialog.getByRole('combobox', { name: 'Nội dung Shot 4' }).selectOption('placeholder');
  await dialog.getByRole('button', { name: 'Tạo nội dung cảnh', exact: true }).click();
  await expect(page.locator('.scene-block')).toHaveCount(placeholder ? 4 : 3);
  await expect(page.locator('.editor-save')).toHaveAttribute('data-state', 'saved');
}
async function sceneFramesReady(page: Page, h: Harness) {
  const lib = await h.api<EditorLibraryView>('studioEditorLibrary', { contentId: h.content.id });
  const assets = [
    ...new Set(
      lib.scenes[0]!.shots.flatMap(
        (s) =>
          s.assemblies
            .find((a) => a.assemblyId === s.owner?.activeAssemblyId)
            ?.clips.flatMap((c) => {
              const id = s.segments.find((s) => s.segmentId === c.segmentId)?.assetId;
              return id ? [id] : [];
            }) ?? [],
      ),
    ),
  ];
  // KI-230: wait for the deterministic server queue result, then trigger the supported refresh.
  await expect
    .poll(async () => {
      const states = await Promise.all(
        assets.map((assetId) => h.local<{ status: string }>('preview-strip', { assetId })),
      );
      return states.every((s) => s.status === 'ready');
    })
    .toBe(true);
  await page.evaluate('window.dispatchEvent(new Event("focus"))');
  await expect.poll(() => page.locator('.scene-pictures svg').count()).toBeGreaterThan(2);
}
async function sceneMouse(
  page: Page,
  source: Locator,
  target: Locator,
  edge: 'left' | 'right' = 'right',
  capture?: string,
) {
  const a = await source.boundingBox(),
    b = await target.boundingBox();
  expect(a).not.toBeNull();
  expect(b).not.toBeNull();
  await page.mouse.move(a!.x + a!.width / 2, a!.y + a!.height / 2);
  await page.mouse.down();
  await page.mouse.move(b!.x + (edge === 'left' ? 3 : b!.width - 3), b!.y + b!.height / 2, {
    steps: 20,
  });
  if (capture) {
    await expect(page.locator('.scene-ghost')).toBeVisible();
    await page.screenshot({ path: capture });
  }
  await page.mouse.up();
}
async function sceneShotEdit(
  h: Harness,
  library: () => Promise<EditorLibraryView>,
  key: string,
  frames = 120,
) {
  const lib = await library(),
    shot = lib.scenes[0]!.shots.find((s) => s.key === key)!,
    a = shot.assemblies.find((a) => a.assemblyId === shot.owner!.activeAssemblyId)!;
  const head = await h.api<{
    revision: number;
    data: {
      document: TimelineDocumentV1;
      history_cursor_id: string | null;
    };
  }>('studioEditorRead', { kind: 'timeline', id: a.timelineId });
  const clip = head.data.document.clips.find((c) => !c.archived && c.lanes.includes('video'))!;
  const segment = shot.segments.find((s) => s.segmentId === clip.segmentId)!;
  const end =
    BigInt(clip.sourceInPTS) +
    (BigInt(frames) * BigInt(segment.timebase.den)) / (30n * BigInt(segment.timebase.num));
  await h.api('studioEditorCommand', {
    schemaVersion: 1,
    actorKind: 'person',
    commandId: `scene_shot_edit_${frames}`,
    timelineId: a.timelineId,
    expectedTimelineRevision: head.revision,
    expectedHistoryCursorId: head.data.history_cursor_id,
    operations: [
      {
        kind: 'trim',
        clipId: clip.id,
        edge: 'out',
        sourceInPTS: clip.sourceInPTS,
        sourceOutPTS: end.toString(),
        rippleTrackIds: [],
      },
    ],
  });
}

test('SCENE: create, real-pointer reorder/drop/trim, update conflict, swap, placeholders and engine history', async ({
  page,
  browser,
}, info) => {
  test.setTimeout(180000);
  const { h, library, output } = await sceneSeed(page);
  mkdirSync(sceneEvidence, { recursive: true });
  // Record at human pace in a separate local synthetic context.
  const context = await browser.newContext({
    viewport: { width: 1835, height: 831 },
    recordVideo: { dir: path.join(h.root, 'scene-video'), size: { width: 1835, height: 831 } },
  });
  const film = await context.newPage();
  // Presentation pacing only; readiness still uses the unchanged observable assertions below.
  const holdDemo = () => film.waitForTimeout(1500);
  try {
    await openEditor(film, h);
    await film.getByRole('button', { name: 'Dựng', exact: true }).click();
    await film.setViewportSize({ width: 1366, height: 768 });
    await film.getByRole('button', { name: 'Tạo cảnh', exact: true }).click();
    await film.getByRole('combobox', { name: 'Nội dung Shot 4' }).selectOption('placeholder');
    await film.screenshot({ path: path.join(sceneEvidence, '04-create.png') });
    await holdDemo();
    await film.getByRole('button', { name: 'Tạo nội dung cảnh', exact: true }).click();
    await expect(film.locator('.scene-block')).toHaveCount(4);
    await sceneFramesReady(film, h);
    await holdDemo();
    await film.setViewportSize({ width: 1835, height: 831 });
    const view = () => library().then((l) => l.scenes[0]!.assemblies.find((a) => a.isActive)!);
    const original = (await view()).blocks[0]!;
    await sceneMouse(
      film,
      film.locator('.scene-block').first(),
      film.locator('.scene-block').nth(2),
      'right',
      path.join(sceneEvidence, '02-reorder.png'),
    );
    await expect
      .poll(
        async () => (await view()).blocks.find((b) => b.groupId === original.groupId)!.startFrame,
      )
      .toBe('180');
    await holdDemo();
    await sceneMouse(
      film,
      film.locator('.scene-shot-card').first().locator('strong'),
      film.locator('.scene-reservation'),
      'left',
    );
    await expect(film.locator('.scene-block')).toHaveCount(5);
    await film.setViewportSize({ width: 1366, height: 768 });
    const target = film.locator(`[data-scene-item="${original.groupId}"]`);
    await target.click();
    const trim = target.getByRole('button', { name: /Cắt cuối/u }),
      box = await trim.boundingBox();
    await film.mouse.move(box!.x + 12, box!.y + 14);
    await film.mouse.down();
    await film.mouse.move(box!.x - 32, box!.y + 14, { steps: 16 });
    await film.mouse.up();
    await expect
      .poll(
        async () =>
          (await view()).blocks.find((b) => b.groupId === original.groupId)!.localEditIds.length,
      )
      .toBeGreaterThan(0);
    await film.screenshot({ path: path.join(sceneEvidence, '05-trim.png') });
    await holdDemo();
    const pinnedBefore = await target.getAttribute('data-pin');
    const outBefore = await target
      .locator('[data-segment-pin]')
      .first()
      .getAttribute('data-source-out');
    // Edit in the footage step, then return. The API is the second editor for the exact pinned source.
    await film
      .locator('.scene-inspector')
      .getByRole('button', { name: 'Mở Chọn footage', exact: true })
      .click();
    await holdDemo();
    await sceneShotEdit(h, library, original.shotKey!);
    await film.setViewportSize({ width: 1835, height: 831 });
    await film.getByRole('button', { name: 'Dựng', exact: true }).click();
    await expect(film.getByText(/có bản mới trong cảnh này/u)).toBeVisible();
    await expect(film.locator(`[data-scene-item="${original.groupId}"]`)).toHaveAttribute(
      'data-pin',
      pinnedBefore!,
    );
    await expect(
      film.locator(`[data-scene-item="${original.groupId}"] [data-segment-pin]`).first(),
    ).toHaveAttribute('data-source-out', outBefore!);
    await film.screenshot({ path: path.join(sceneEvidence, '01-newer.png') });
    await holdDemo();
    await film.locator(`[data-scene-item="${original.groupId}"]`).click();
    await film.setViewportSize({ width: 1366, height: 768 });
    await film.getByRole('button', { name: 'Cập nhật', exact: true }).click();
    await expect(film.getByRole('alertdialog')).toContainText('Giữ bản hiện tại');
    await film.screenshot({ path: path.join(sceneEvidence, '06-conflict.png') });
    await holdDemo();
    await film.getByRole('button', { name: 'Thay toàn bộ khối', exact: true }).click();
    await expect
      .poll(async () => (await view()).blocks.some((b) => b.groupId === original.groupId))
      .toBe(false);
    await expect(film.locator('.scene-block.selected')).toHaveCount(1);
    await film.getByRole('button', { name: 'So sánh thay đổi', exact: true }).click();
    await expect(film.getByRole('alertdialog')).toContainText('So sánh metadata');
    await film.getByRole('alertdialog').getByRole('button', { name: 'Đóng' }).click();
    const lib = await library(),
      shot = lib.scenes[0]!.shots.find((s) => s.key === original.shotKey)!;
    await h.api('studioEditorRootCommand', {
      schemaVersion: 1,
      actorKind: 'person',
      commandId: 'scene_alternate',
      kind: 'createShotAssemblyFromSegments',
      ownerId: shot.owner!.ownerId,
      expectedOwnerRevision: shot.owner!.revision,
      title: 'Phương án khác',
      output,
      segments: [{ segmentId: shot.segments[0]!.segmentId, segmentRevision: 1 }],
    });
    await film.getByRole('button', { name: 'Thêm thao tác', exact: true }).click();
    await film.getByRole('menuitem', { name: 'Đọc lại cảnh', exact: true }).click();
    await expect(film.locator('.scene-block.selected')).toBeVisible();
    await film.setViewportSize({ width: 1280, height: 720 });
    await film.getByRole('button', { name: 'Đổi bản dựng…', exact: true }).click();
    await film.screenshot({ path: path.join(sceneEvidence, '07-swap.png') });
    await film
      .getByRole('button', { name: 'Xác nhận đổi sang Phương án khác', exact: true })
      .click();
    await expect(film.locator('.editor-save')).toHaveAttribute('data-state', 'saved');
    const afterSwap = await library(),
      alternate = afterSwap.scenes[0]!.shots.find(
        (s) => s.key === original.shotKey,
      )!.assemblies.find((a) => a.title === 'Phương án khác')!;
    const swapped = film.locator('.scene-block.selected'),
      swappedOut = await swapped
        .locator('[data-segment-pin]')
        .first()
        .getAttribute('data-source-out');
    await h.api('studioEditorRootCommand', {
      schemaVersion: 1,
      actorKind: 'person',
      commandId: 'archive_scene_pin',
      kind: 'archiveAssembly',
      assemblyId: alternate.assemblyId,
      expectedAssemblyRevision: alternate.revision,
      expectedTimelineRevision: alternate.timelineRevision,
    });
    await film.getByRole('button', { name: 'Thêm thao tác', exact: true }).click();
    await film.getByRole('menuitem', { name: 'Đọc lại cảnh', exact: true }).click();
    await expect(film.locator('.scene-inspector .archived')).toBeVisible();
    await expect(film.getByRole('button', { name: 'Cập nhật', exact: true })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    await expect(swapped.locator('[data-segment-pin]').first()).toHaveAttribute(
      'data-source-out',
      swappedOut!,
    );
    await film.getByRole('button', { name: 'Đổi bản dựng…', exact: true }).click();
    await film
      .getByRole('button', { name: 'Xác nhận đổi sang Bản dựng Shot 1', exact: true })
      .click();
    await expect(film.locator('.scene-inspector .archived')).toHaveCount(0);
    await film.locator('.scene-reservation').click();
    await film.getByRole('spinbutton', { name: 'Độ dài giữ chỗ', exact: true }).fill('60');
    await film.getByRole('button', { name: 'Lưu độ dài giữ chỗ', exact: true }).click();
    await expect
      .poll(
        async () =>
          Number((await view()).reservations[0]!.endFrame) -
          Number((await view()).reservations[0]!.frame),
      )
      .toBe(60);
    await film.screenshot({ path: path.join(sceneEvidence, '08-placeholder-inspector.png') });
    await film.getByRole('button', { name: 'Thay bằng Shot 2', exact: true }).click();
    await expect(film.locator('.scene-reservation')).toHaveCount(0);
    await film
      .locator('.editor-toolbar')
      .getByRole('button', { name: 'Hoàn tác', exact: true })
      .click();
    await expect(film.locator('.scene-reservation')).toHaveCount(1);
    await film.keyboard.press('Control+Shift+z');
    await expect(film.locator('.scene-reservation')).toHaveCount(0);
    await film.locator('.scene-block').first().click();
    await film.getByRole('button', { name: 'Gỡ khỏi cảnh', exact: true }).click();
    await expect(film.locator('.scene-block')).toHaveCount(4);
    await film.screenshot({ path: path.join(sceneEvidence, '09-lane.png') });
    await film.getByRole('button', { name: 'Phát xem thử', exact: true }).click();
    await expect(film.locator('.editor-sequence')).toHaveAttribute('data-state', 'playing');
    await holdDemo();
  } finally {
    await context.close();
  }
  await film.video()!.saveAs(path.join(sceneEvidence, 'scene-flow.webm'));
  await info.attach('scene-flow', {
    path: path.join(sceneEvidence, 'scene-flow.webm'),
    contentType: 'video/webm',
  });
});

test('SCENE: no-placeholder creation, four V10 viewports, CAS refusal and same-id pending replay after reload', async ({
  page,
  context,
}, info) => {
  test.setTimeout(120000);
  const { h, library } = await sceneSeed(page);
  await createScene(page);
  await sceneFramesReady(page, h);
  mkdirSync(sceneEvidence, { recursive: true });
  const audits = [];
  for (const [width, height] of [
    [1835, 831],
    [1536, 864],
    [1366, 768],
    [1280, 720],
  ]) {
    await page.setViewportSize({ width: width!, height: height! });
    const audit = await auditV10(page);
    audits.push({ width, height, audit });
    expect(audit.issues).toEqual([]);
    await page.screenshot({ path: path.join(sceneEvidence, `scene-${width}.png`) });
  }
  writeFileSync(path.join(sceneEvidence, 'layout.json'), JSON.stringify(audits, null, 2));
  const second = await context.newPage();
  await openEditor(second, h);
  await second.getByRole('button', { name: 'Dựng', exact: true }).click();
  await page.locator('.scene-block').first().click();
  await second.locator('.scene-block').first().click();
  await second.getByRole('button', { name: 'Chuyển phải', exact: true }).click();
  await expect(second.locator('.editor-save')).toHaveAttribute('data-state', 'saved');
  await page.getByRole('button', { name: 'Chuyển phải', exact: true }).click();
  await expect(page.locator('.editor-notice')).toContainText('Dữ liệu đã thay đổi');
  await page
    .locator('.editor-notice')
    .getByRole('button', { name: 'Tải lại', exact: true })
    .click();
  await expect(page.locator('.scene-workspace > .editor-notice')).toHaveCount(0);
  await expect(page.locator('.scene-block')).toHaveCount(3);
  const ids: string[] = [];
  let lost = true;
  await page.route('**/api/v1/studioEditorCommand', async (route) => {
    const body = route.request().postDataJSON() as { input: { commandId: string } };
    ids.push(body.input.commandId);
    if (lost) {
      lost = false;
      await route.fetch();
      await route.abort('connectionfailed');
    } else await route.continue();
  });
  await page.locator('.scene-block').first().click();
  await page.getByRole('button', { name: 'Chuyển phải', exact: true }).click();
  await expect(page.locator('.editor-save')).toHaveAttribute('data-state', 'offline');
  await page.reload();
  await expect(page.locator('.editor-footage')).toBeVisible();
  await expect(page.locator('.editor-save')).toHaveAttribute('data-state', 'saved');
  expect(ids.length).toBe(2);
  expect(ids[0]).toBe(ids[1]);
  expect((await library()).scenes[0]!.assemblies.filter((a) => a.blocks.length)).toHaveLength(1);
  await info.attach('pending-replay-command-ids', {
    body: JSON.stringify(ids),
    contentType: 'application/json',
  });
});

test('SCENE: interrupted create resumes from the persisted candidate without choosing content twice', async ({
  page,
}) => {
  test.setTimeout(90000);
  await sceneSeed(page);
  const ids: string[] = [];
  let lost = true;
  await page.route('**/api/v1/studioEditorCreate', async (route) => {
    const input = (route.request().postDataJSON() as { input: { kind: string; commandId: string } })
      .input;
    if (input.kind === 'assembly') {
      ids.push(input.commandId);
      if (lost) {
        lost = false;
        await route.fetch();
        await route.abort('connectionfailed');
        return;
      }
    }
    await route.continue();
  });
  await page.getByRole('button', { name: 'Tạo cảnh', exact: true }).click();
  await expect(page.locator('.editor-save')).toHaveAttribute('data-state', 'offline');
  await expect(page.locator('.ui-toast')).toHaveCount(0);
  await page.reload();
  await expect(page.locator('.editor-footage')).toBeVisible();
  await expect(page.locator('.editor-save')).toHaveAttribute('data-state', 'saved');
  await page.getByRole('button', { name: 'Dựng', exact: true }).click();
  await page.getByRole('button', { name: 'Tiếp tục tạo cảnh', exact: true }).click();
  await expect(page.getByRole('alertdialog')).toBeVisible();
  await expect(page.locator('.ui-toast')).toHaveCount(0);
  await page.getByRole('button', { name: 'Tạo nội dung cảnh', exact: true }).click();
  await expect(page.locator('.scene-block')).toHaveCount(3);
  expect(ids).toHaveLength(2);
  expect(ids[0]).toBe(ids[1]);
});

test('SCENE: one controller crosses media failure, gap, clips and placeholder; retry, close gap and explicit reservations', async ({
  page,
}, info) => {
  test.setTimeout(120000);
  const { h, library } = await sceneSeed(page);
  await createScene(page, true);
  const a = (await library()).scenes[0]!.assemblies.find((a) => a.isActive)!;
  const head = await h.api<{
    revision: number;
    data: { document: TimelineDocumentV1; history_cursor_id: string | null };
  }>('studioEditorRead', { kind: 'timeline', id: a.timelineId });
  const d = head.data.document,
    m = d.markers.find((m) => !m.archived && m.reservesTime)!;
  const moves = d.clips
    .filter((c) => !c.archived && BigInt(c.startFrame) >= 90n)
    .map((c) => ({
      clipId: c.id,
      trackId: c.trackId,
      startFrame: String(BigInt(c.startFrame) + 30n),
    }));
  await h.api('studioEditorCommand', {
    schemaVersion: 1,
    actorKind: 'person',
    commandId: 'scene_gap_fixture',
    timelineId: a.timelineId,
    expectedTimelineRevision: head.revision,
    expectedHistoryCursorId: head.data.history_cursor_id,
    operations: [
      {
        kind: 'move',
        moves,
        linkedClipIds: moves.map((c) => c.clipId),
        rippleTrackIds: [],
        rippleFromFrame: '0',
        rippleDeltaFrames: '0',
      },
      {
        kind: 'updateMarker',
        expectedItemRevision: m.revision,
        marker: {
          ...m,
          revision: m.revision + 1,
          frame: String(BigInt(m.frame) + 30n),
          endFrame: String(BigInt(m.endFrame!) + 30n),
        },
      },
    ],
  });
  await page.route('**/ui/assets/take_a', (route) => route.abort('failed'));
  await page.reload();
  await expect(page.locator('.editor-footage')).toBeVisible();
  await page.getByRole('button', { name: 'Dựng', exact: true }).click();
  await expect(page.locator('.scene-gap')).toHaveCount(1);
  await page.locator('.scene-block').first().click();
  await expect(page.locator('.scene-inspector')).toContainText('Không tải được nguồn');
  await page.evaluate(
    `(()=>{window.sceneSamples=[];window.sceneSampling=true;const sample=()=>{if(!window.sceneSampling)return;const f=document.querySelector('.editor-sequence'),r=document.querySelector('[aria-label="Vị trí bản dựng"]');if(f&&r){const videos=[...f.querySelectorAll('video')];window.sceneSamples.push({index:Number(f.dataset.index),time:Number(r.getAttribute('aria-valuenow')),slate:!!f.querySelector('.scene-slate'),silent:videos.every(v=>v.paused&&v.muted),paused:videos.map(v=>v.paused),muted:videos.map(v=>v.muted),hidden:videos.map(v=>v.hidden)});}requestAnimationFrame(sample)};sample()})()`,
  );
  await page.getByRole('button', { name: 'Phát xem thử', exact: true }).click();
  await expect(page.locator('.editor-sequence')).toHaveAttribute('data-index', '4', {
    timeout: 15000,
  });
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.screenshot({ path: path.join(sceneEvidence, '08-placeholder.png') });
  await expect(page.locator('.editor-sequence')).toHaveAttribute('data-state', 'finished', {
    timeout: 20000,
  });
  const samples = await page.evaluate<
    Array<{
      index: number;
      time: number;
      slate: boolean;
      silent: boolean;
      paused: boolean[];
      muted: boolean[];
      hidden: boolean[];
    }>
  >('window.sceneSampling=false;window.sceneSamples');
  await info.attach('scene-playback-slates', {
    body: JSON.stringify(samples),
    contentType: 'application/json',
  });
  writeFileSync(path.join(sceneEvidence, 'scene-playback-slates.json'), JSON.stringify(samples));
  expect([...new Set(samples.map((s) => s.index))]).toEqual([0, 1, 2, 3, 4]);
  expect(samples.filter((s) => s.slate).every((s) => s.silent)).toBe(true);
  expect(samples.every((s, i) => i === 0 || s.time >= samples[i - 1]!.time - 0.001)).toBe(true);
  await page.unroute('**/ui/assets/take_a');
  await page.getByRole('button', { name: 'Thử lại nguồn', exact: true }).click();
  await page.getByRole('button', { name: 'Phát xem thử', exact: true }).click();
  await expect(page.locator('.editor-sequence')).toHaveAttribute('data-state', 'playing');
  await expect(page.locator('.scene-slate')).toHaveCount(0);
  await page.locator('.scene-gap').click();
  await page.getByRole('button', { name: 'Đóng khoảng trống', exact: true }).click();
  await expect(page.locator('.scene-gap')).toHaveCount(0);
  await page.locator('.scene-reservation').click();
  await page.getByRole('button', { name: 'Gỡ giữ chỗ', exact: true }).click();
  await expect(page.locator('.scene-reservation')).toHaveCount(0);
  await page.getByRole('button', { name: 'Thêm giữ chỗ…', exact: true }).click();
  await page.getByRole('alertdialog').getByRole('spinbutton').fill('24');
  await page.getByRole('button', { name: 'Xác nhận giữ chỗ', exact: true }).click();
  await expect(page.locator('.scene-reservation')).toHaveCount(1);
});

test('SCENE: 26 narrow blocks retain 24px targets, proportional ruler and horizontal follow at four viewports', async ({
  page,
}) => {
  test.setTimeout(120000);
  const { h, library } = await sceneSeed(page);
  await page.getByRole('button', { name: 'Tạo cảnh', exact: true }).click();
  const checked = page.getByRole('checkbox', { name: 'Dùng bản dựng đã xong' });
  await checked.nth(0).uncheck();
  await checked.nth(2).uncheck();
  await page.getByRole('button', { name: 'Tạo nội dung cảnh', exact: true }).click();
  await expect(page.locator('.scene-block')).toHaveCount(1);
  const shot = (await library()).scenes[0]!.shots[1]!;
  await sceneShotEdit(h, library, shot.key, 1);
  await page.getByRole('button', { name: 'Thêm thao tác', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Đọc lại cảnh', exact: true }).click();
  await page.locator('.scene-block').click();
  await page.getByRole('button', { name: 'Cập nhật', exact: true }).click();
  await expect(page.locator('.scene-block')).toHaveAttribute('data-end-frame', '1');
  for (let i = 1; i < 26; i++) {
    await page
      .locator('.scene-shot-card')
      .nth(1)
      .getByRole('button', { name: 'Thêm vào cảnh', exact: true })
      .click();
    await expect(page.locator('.scene-block')).toHaveCount(i + 1);
  }
  for (const [width, height] of [
    [1835, 831],
    [1536, 864],
    [1366, 768],
    [1280, 720],
  ]) {
    await page.setViewportSize({ width: width!, height: height! });
    const widths = await page.evaluate<number[]>(
      "[...document.querySelectorAll('.scene-block')].map(e=>e.getBoundingClientRect().width)",
    );
    expect(widths.every((w) => w >= 24)).toBe(true);
    expect((await auditV10(page)).issues).toEqual([]);
    await page.screenshot({ path: path.join(sceneEvidence, `narrow-${width}.png`) });
  }
  await page.getByRole('slider', { name: 'Thu phóng cảnh', exact: true }).press('End');
  await page.locator('.scene-block').last().focus();
  await page.keyboard.press('Alt+ArrowLeft');
  await expect(page.locator('.editor-save')).toHaveAttribute('data-state', 'saved');
});

test('SCENE ENGINE-A: ten real-mouse replacements in a ten-shot Scene keep capacity and a packed lane', async ({
  page,
}, info) => {
  test.setTimeout(180000);
  mkdirSync(
    path.resolve(process.env.ECHOO_EDITOR_EVIDENCE_ROOT ?? 'claude/reports', 'M07_ENGINE_A'),
    { recursive: true },
  );
  const { h, library, output } = await sceneSeed(page, 10);
  await page.getByRole('button', { name: 'Tạo cảnh', exact: true }).click();
  await expect(page.getByRole('checkbox', { name: 'Dùng bản dựng đã xong' })).toHaveCount(10);
  await page.getByRole('button', { name: 'Tạo nội dung cảnh', exact: true }).click();
  await expect(page.locator('.scene-block')).toHaveCount(10);
  await expect(page.locator('.editor-save')).toHaveAttribute('data-state', 'saved');
  const view = () => library().then((l) => l.scenes[0]!.assemblies.find((a) => a.isActive)!);
  const initial = await view(),
    shot = (await library()).scenes[0]!.shots.find((s) => s.key === initial.blocks[0]!.shotKey)!,
    original = shot.assemblies.find((a) => a.assemblyId === shot.owner!.activeAssemblyId)!;
  await h.api('studioEditorRootCommand', {
    schemaVersion: 1,
    actorKind: 'person',
    commandId: 'engine_a_alternate',
    kind: 'createShotAssemblyFromSegments',
    ownerId: shot.owner!.ownerId,
    expectedOwnerRevision: shot.owner!.revision,
    title: 'ENGINE-A alternate',
    output,
    segments: [{ segmentId: shot.segments[0]!.segmentId, segmentRevision: 1 }],
  });
  await page.getByRole('button', { name: 'Thêm thao tác', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Đọc lại cảnh', exact: true }).click();
  const doc = () =>
    h
      .api<EditorRecord>('studioEditorRead', { kind: 'timeline', id: initial.timelineId })
      .then((v) => v.data.document as TimelineDocumentV1);
  const before = await doc(),
    neighbours = initial.blocks.slice(1).map((b) => [b.groupId, b.pin]);
  console.log(
    'ENGINE_A_UI_COUNTS',
    JSON.stringify({
      tracks: before.tracks.length,
      groups: before.compositionGroups.length,
      replacements: 10,
    }),
  );
  for (let i = 0; i < 10; i++) {
    const revision = (await view()).timelineRevision!;
    await page.locator('.scene-block').first().click();
    await page.getByRole('button', { name: 'Đổi bản dựng…', exact: true }).click();
    const option = page.getByRole('button', {
      name: `Xác nhận đổi sang ${i % 2 ? original.title : 'ENGINE-A alternate'}`,
      exact: true,
    });
    await expect(option).toBeVisible();
    await expect(option).toBeEnabled();
    const dialog = page.getByRole('alertdialog', { name: 'Đổi bản dựng…', exact: true });
    if (i === 1) {
      const audits = [];
      for (const [width, height] of [
        [1835, 831],
        [1536, 864],
        [1366, 768],
        [1280, 720],
      ]) {
        await page.setViewportSize({ width: width!, height: height! });
        await option.scrollIntoViewIfNeeded();
        await expect(option).toBeInViewport();
        const bounds = await page.evaluate<boolean[]>(`(() => {
          const el = document.querySelector('[role="alertdialog"]');
          const box = el.getBoundingClientRect();
          return [...el.querySelectorAll('button')].map((button) => {
            const b = button.getBoundingClientRect();
            return (
              b.left >= box.left &&
              b.right <= box.right &&
              b.top >= box.top &&
              b.bottom <= box.bottom &&
              button.scrollWidth <= button.clientWidth &&
              button.scrollHeight <= button.clientHeight
            );
          });
        })()`);
        expect(bounds.every(Boolean)).toBe(true);
        if (width === 1835) {
          const oldStyle = await page.evaluate<string | null>(
            `(() => {const button=document.querySelector('.scene-swap-dialog button');const old=button.getAttribute('style');button.style.pointerEvents='none';return old;})()`,
          );
          const negative = await auditV10(page);
          expect(negative.issues.some((issue) => issue.startsWith('hit modal-button'))).toBe(true);
          await page.evaluate(
            `(() => {const button=document.querySelector('.scene-swap-dialog button');const old=${JSON.stringify(oldStyle)};if(old===null)button.removeAttribute('style');else button.setAttribute('style',old);})()`,
          );
        }
        const audit = await auditV10(page);
        expect(audit.issues).toEqual([]);
        audits.push({ width, height, bounds, audit });
      }
      writeFileSync(
        path.resolve(
          process.env.ECHOO_EDITOR_EVIDENCE_ROOT ?? 'claude/reports',
          'M07_ENGINE_A/swap-dialog-viewports.json',
        ),
        JSON.stringify(audits, null, 2) + '\n',
      );
    }
    await option.scrollIntoViewIfNeeded();
    await expect(option).toBeInViewport();
    // ENGINE-A: §2.1 — was raw click at an unstable long-label button centre
    await option.click();
    await expect(dialog).toBeHidden();
    try {
      await expect.poll(async () => (await view()).timelineRevision).toBe(revision + 1);
    } catch (error) {
      await info.attach('replacement-revision-failure', {
        body: await page.screenshot(),
        contentType: 'image/png',
      });
      throw error;
    }
    await expect(page.locator('.editor-save')).toHaveAttribute('data-state', 'saved');
    await expect(page.locator('.scene-block')).toHaveCount(10);
    const d = await doc(),
      blocks = [...(await view()).blocks].sort(
        (a, b) => Number(a.startFrame) - Number(b.startFrame),
      );
    expect(d.tracks).toHaveLength(before.tracks.length);
    expect(d.compositionGroups).toHaveLength(10);
    expect(blocks[0]!.startFrame).toBe('0');
    for (let j = 1; j < blocks.length; j++)
      expect(blocks[j]!.startFrame).toBe(blocks[j - 1]!.endFrame);
    expect(blocks.slice(1).map((b) => [b.groupId, b.pin])).toEqual(neighbours);
    expect(blocks.flatMap((b) => b.localEditIds)).toEqual([]);
  }
  await page.screenshot({
    path: path.resolve(
      process.env.ECHOO_EDITOR_EVIDENCE_ROOT ?? 'claude/reports',
      'M07_ENGINE_A/lane-after-10-replaces.png',
    ),
  });
});

test('SCENE: 16 long-label shots, drag auto-scroll and Esc, seek/follow override and a negative V10 target control', async ({
  page,
}) => {
  test.setTimeout(180000);
  const { h, library } = await sceneSeed(page, 16);
  await page.getByRole('button', { name: 'Tạo cảnh', exact: true }).click();
  await expect(page.getByRole('checkbox', { name: 'Dùng bản dựng đã xong' })).toHaveCount(16);
  await page.getByRole('button', { name: 'Tạo nội dung cảnh', exact: true }).click();
  await expect(page.locator('.scene-block')).toHaveCount(16);
  await sceneFramesReady(page, h);
  for (const [width, height] of [
    [1835, 831],
    [1536, 864],
    [1366, 768],
    [1280, 720],
  ]) {
    await page.setViewportSize({ width: width!, height: height! });
    expect((await auditV10(page)).issues).toEqual([]);
    await page.screenshot({ path: path.join(sceneEvidence, `sixteen-${width}.png`) });
    if (width === 1280) await page.screenshot({ path: path.join(sceneEvidence, '09-lane.png') });
  }
  const before = (await library()).scenes[0]!.assemblies.find((a) => a.isActive)!.timelineRevision;
  const block = await page.locator('.scene-block').first().boundingBox(),
    strip = await page.locator('.scene-lane .cut-strip').boundingBox();
  await page.mouse.move(block!.x + block!.width / 2, block!.y + 40);
  await page.mouse.down();
  await page.mouse.move(strip!.x + strip!.width - 8, block!.y + 40, { steps: 16 });
  await expect
    .poll(() =>
      page.evaluate<number>("document.querySelector('.scene-lane .cut-strip').scrollLeft"),
    )
    .toBeGreaterThan(100);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect(page.locator('.scene-ghost')).toHaveCount(0);
  expect((await library()).scenes[0]!.assemblies.find((a) => a.isActive)!.timelineRevision).toBe(
    before,
  );
  const position = page.getByRole('slider', { name: 'Vị trí bản dựng', exact: true });
  await position.press('End');
  await expect
    .poll(() =>
      page.evaluate<number>("document.querySelector('.scene-lane .cut-strip').scrollLeft"),
    )
    .toBeGreaterThan(0);
  await position.press('Home');
  await page.getByRole('button', { name: 'Phát xem thử', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Theo con trỏ', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await page.locator('.scene-lane .cut-strip').hover();
  await page.mouse.wheel(120, 0);
  await expect(page.getByRole('button', { name: 'Theo con trỏ', exact: true })).toHaveAttribute(
    'aria-pressed',
    'false',
  );
  await page.getByRole('button', { name: 'Tạm dừng xem thử', exact: true }).click();
  await position.press('Home');
  await expect
    .poll(() =>
      page.evaluate<number>("document.querySelector('.scene-lane .cut-strip').scrollLeft"),
    )
    .toBe(0);
  const old = await page.locator('.scene-block').first().getAttribute('style');
  await page.evaluate(
    "(()=>{const e=document.querySelector('.scene-block');e.style.setProperty('min-width','12px','important');e.style.width='12px'})()",
  );
  expect((await auditV10(page)).issues.some((issue) => issue.startsWith('small-target'))).toBe(
    true,
  );
  await page.evaluate(
    `document.querySelector('.scene-block').setAttribute('style',${JSON.stringify(old)})`,
  );
});

async function openFilmClock(page: Page, h: Harness) {
  await page.setViewportSize({ width: 1366, height: 900 });
  await openEditor(page, h);
  await page.getByRole('button', { name: 'Dựng', exact: true }).click();
  await page.getByRole('combobox', { name: 'Phạm vi dựng phim' }).selectOption('film');
  await page.getByRole('button', { name: 'Tạo Phim từ các Cảnh đang dùng', exact: true }).click();
  await expect(page.locator('.film-scene')).toHaveCount(2);
}
async function assertFilmSeek(
  page: Page,
  frame: number,
  fps: number,
  index: number,
  sourceFrame: number,
) {
  const at = await seekFilmFrame(page, frame);
  const expected = (index % 2 ? 32 : 0) + sourceFrame;
  // Fixed W6 settle deadline; no retry beyond 250 ms can turn an incorrect seek into a pass.
  const sample = await page.evaluate<FilmClockSample>(
    `(async () => {
      const {at, expected, frame, index} = ${JSON.stringify({ at, expected, frame, index })};
      const state = window.filmClockObserver;
      while (performance.now() - at <= 250) {
        const s = state.samples.at(-1);
        if (
          s &&
          s.at >= at &&
          !s.seeking &&
          s.index === index &&
          s.clock === frame &&
          s.code === expected &&
          s.error <= 12
        )
          return s;
        await new Promise((resolve) => setTimeout(resolve, 4));
      }
      return state.samples.at(-1);
    })()`,
  );
  if (!sample || sample.at - at > 250 || sample.code !== expected || sample.clock !== frame) {
    mkdirSync(path.resolve('tmp'), { recursive: true });
    writeFileSync(
      path.resolve(`tmp/wave2-seek-failure-${fps}-${frame}.json`),
      JSON.stringify(
        { frame, expected, at, sample, samples: (await filmClockSamples(page)).slice(-100) },
        null,
        2,
      ),
    );
  }
  expect(sample, 'decoded frame sample after seek').toBeDefined();
  expect(sample.at).toBeGreaterThanOrEqual(at);
  expect(sample.at - at).toBeLessThanOrEqual(250);
  expect(sample.seeking).toBe(false);
  expect(sample.index).toBe(index);
  expect(sample.clock).toBe(frame);
  expect(sample.error).toBeLessThanOrEqual(12);
  expect(sample.code).toBe(expected);
  expect(sample.silentOthers).toBe(true);
  expect(Math.abs(sample.source * fps - sourceFrame)).toBeLessThan(0.01);
  return { frame, settleMs: sample.at - at, code: sample.code };
}

test('FILM 4-i explicit pin update, reorder, undo and old-pin frame at the boundary', async ({
  page,
}) => {
  const h = await harness({ filmClock: 30 });
  try {
    await openFilmClock(page, h);
    await installFilmClockObserver(page, 30);
    await assertFilmSeek(page, 15, 30, 1, 0);
    const lib = () => h.api<EditorLibraryView>('studioEditorLibrary', { contentId: h.content.id });
    const film = (await lib()).filmAssemblies!.at(-1)!;
    const before = await h.api<EditorRecord>('studioEditorRead', {
      kind: 'film',
      id: film.timelineId,
    });
    const scene = await h.api<EditorRecord>('studioEditorRead', {
      kind: 'timeline',
      id: 'clock_b_timeline',
    });
    const doc = scene.data.document as TimelineDocumentV1,
      clip = doc.clips[0]!;
    await h.api('studioEditorCommand', {
      schemaVersion: 1,
      actorKind: 'person',
      commandId: 'clock_scene_new_pin',
      timelineId: scene.id,
      expectedTimelineRevision: scene.revision,
      expectedHistoryCursorId: scene.data.history_cursor_id,
      operations: [
        {
          kind: 'replaceTake',
          clipId: clip.id,
          segmentId: clip.segmentId,
          segmentRevision: clip.segmentRevision,
          sourceInPTS: String(BigInt(clip.sourceOutPTS) / 15n),
          preservePositionAndDuration: true,
        },
      ],
    });
    const unchanged = await h.api<EditorRecord>('studioEditorRead', {
      kind: 'film',
      id: film.timelineId,
    });
    expect(unchanged.revision).toBe(before.revision);
    expect(unchanged.data.document).toEqual(before.data.document);
    await page.getByRole('button', { name: 'Thêm thao tác', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Đọc lại Phim', exact: true }).click();
    await page.locator('.film-select').nth(1).click();
    await page.getByRole('button', { name: 'Dùng bản Cảnh mới', exact: true }).click();
    await expect(page.getByRole('alertdialog', { name: 'Dùng bản Cảnh mới' })).toContainText(
      'r2 → r3',
    );
    await page.getByRole('button', { name: 'Xác nhận dùng bản Cảnh', exact: true }).click();
    await expect(page.getByRole('alertdialog', { name: 'Dùng bản Cảnh mới' })).toBeHidden();
    await assertFilmSeek(page, 15, 30, 1, 1);
    await page.getByRole('button', { name: 'Hoàn tác', exact: true }).click();
    await expect
      .poll(
        async () =>
          (await h.api<EditorRecord>('studioEditorRead', { kind: 'film', id: film.timelineId }))
            .revision,
      )
      .toBe(3);
    await expect(page.getByText('Đang lưu Phim…', { exact: true })).toBeHidden();
    await assertFilmSeek(page, 15, 30, 1, 0);
    await page.locator('.film-select').first().press('Alt+ArrowRight');
    await expect
      .poll(async () =>
        JSON.stringify(
          (await h.api<EditorRecord>('studioEditorRead', { kind: 'film', id: film.timelineId }))
            .data.document,
        ),
      )
      .not.toBe(JSON.stringify(before.data.document));
    await page.getByRole('button', { name: 'Hoàn tác', exact: true }).click();
    await expect
      .poll(
        async () =>
          (await h.api<EditorRecord>('studioEditorRead', { kind: 'film', id: film.timelineId }))
            .data.document,
      )
      .toEqual(before.data.document);
    mkdirSync(filmEvidence, { recursive: true });
    await page.screenshot({ path: path.join(filmEvidence, '1366-film-pins.png') });
  } finally {
    await h.close();
  }
});

for (const fps of [24, 30] as const)
  test(`FILM W6 ${fps} fps exact seeks and 20 Scene crossings`, async ({ page }) => {
    test.setTimeout(90000);
    const h = await harness({ filmClock: fps });
    try {
      await openFilmClock(page, h);
      const lib = await h.api<EditorLibraryView>('studioEditorLibrary', {
          contentId: h.content.id,
        }),
        film = lib.filmAssemblies!.at(-1)!;
      const head = await h.api<EditorRecord>('studioEditorRead', {
        kind: 'film',
        id: film.timelineId,
      });
      await h.api('studioEditorCommand', {
        schemaVersion: 1,
        actorKind: 'person',
        commandId: `clock_many_${fps}`,
        timelineId: head.id,
        expectedTimelineRevision: head.revision,
        expectedHistoryCursorId: head.data.history_cursor_id,
        operations: Array.from({ length: 19 }, (_, i) => ({
          kind: 'insertSceneRef',
          refId: `clock_ref_${i + 2}`,
          pin: h.filmClock!.pins[(i + 2) % 2],
          startFrame: String(((i + 2) * fps) / 2),
        })),
      });
      await page.getByRole('button', { name: 'Thêm thao tác', exact: true }).click();
      await page.getByRole('menuitem', { name: 'Đọc lại Phim', exact: true }).click();
      await expect(page.locator('.film-scene')).toHaveCount(21);
      await installFilmClockObserver(page, fps);
      const seeks = [];
      for (const frame of [
        0,
        1,
        fps / 2 - 1,
        fps / 2,
        fps / 2 + 1,
        fps - 1,
        fps,
        10 * fps,
        10 * fps + 1,
      ])
        seeks.push(
          await assertFilmSeek(page, frame, fps, Math.floor(frame / (fps / 2)), frame % (fps / 2)),
        );
      await seekFilmFrame(page, 0);
      await assertFilmSeek(page, 1, fps, 0, 1);
      await assertFilmSeek(page, 0, fps, 0, 0);
      await page.evaluate(`(() => {
        const p=window.__gateP;if(!p)return;p.audioFailures??=[];
        const observe=e=>{if(e.__clockObserved)return;e.__clockObserved=true;const original=e.failure;e.failure=error=>{p.audioFailures.push(error?.message?.startsWith('PREVIEW_AUDIO_')?error.message:'preview_audio_failure');original(error);};};
        p.engines.forEach(observe);const push=p.engines.push.bind(p.engines);p.engines.push=(...engines)=>{engines.forEach(observe);return push(...engines);};
      })()`);
      const start = (await filmClockSamples(page)).at(-1)!.at;
      await page.getByRole('button', { name: 'Phát xem thử', exact: true }).click();
      await expect(page.locator('.film-workspace .editor-sequence')).toHaveAttribute(
        'data-state',
        'finished',
        { timeout: 25000 },
      );
      const samples = (await filmClockSamples(page)).filter((s) => s.at > start),
        holds = [];
      for (let i = 1; i <= 20; i++) {
        const first = samples.findIndex(
          (s) => s.index === i && s.code === (i % 2 ? 32 : 0) && s.error <= 12,
        );
        expect(first, `Scene ${i} first frame`).toBeGreaterThanOrEqual(0);
        const next = samples[first]!,
          previous = samples
            .slice(0, first)
            .reverse()
            .find((s) => s.index === i - 1 && !s.paused);
        expect(previous).toBeDefined();
        holds.push(Math.max(0, next.at - previous!.at - (0.5 - previous!.source) * 1000));
      }
      // The clock must agree with the resolved half-second spans beyond the one-frame allowance.
      for (const s of samples) {
        expect(s.silentOthers).toBe(true);
        expect(s.error).toBeLessThanOrEqual(12);
        expect(s.clock).toBeGreaterThanOrEqual((s.index * fps) / 2 - 1);
        expect(s.clock).toBeLessThanOrEqual(((s.index + 1) * fps) / 2 + 1);
        if (!s.seeking && s.state === 'playing') expect(Math.floor(s.code / 32)).toBe(s.index % 2);
      }
      // Boundary interaction: pause, seek across the cut, play and pause again, then exact seek.
      await assertFilmSeek(page, fps / 2 - 1, fps, 0, fps / 2 - 1);
      await page.getByRole('button', { name: 'Phát xem thử', exact: true }).click();
      await expect(page.locator('.film-workspace .editor-sequence')).toHaveAttribute(
        'data-index',
        '1',
      );
      await page.getByRole('button', { name: 'Tạm dừng xem thử', exact: true }).click();
      await assertFilmSeek(page, fps / 2, fps, 1, 0);
      const sorted = [...holds].sort((a, b) => a - b),
        p95 = sorted[Math.ceil(sorted.length * 0.95) - 1]!;
      mkdirSync(filmEvidence, { recursive: true });
      writeFileSync(
        path.join(filmEvidence, `w6-${fps}.json`),
        JSON.stringify(
          {
            fps,
            crossings: holds.length,
            settleTargetMs: 250,
            boundaryTargetMs: 1000 / fps,
            p95HoldMs: p95,
            maxHoldMs: Math.max(...holds),
            watch: holds.some((ms) => ms > 1000 / fps),
            holds,
            seeks,
            samples,
          },
          null,
          2,
        ) + '\n',
      );
    } finally {
      const audio = await page
        .evaluate(
          `(() => {const p=window.__gateP;if(!p)return null;return {failures:p.audioFailures??[],engines:p.engines.map(e=>({state:e.context.state,metrics:e.metrics,playing:e.isPlaying()})),events:p.events?.slice(-100)};})()`,
        )
        .catch(() => null);
      mkdirSync(filmEvidence, { recursive: true });
      writeFileSync(
        path.join(filmEvidence, `w6-${String(fps)}-audio-diagnostics.json`),
        JSON.stringify(audio, null, 2),
      );
      await h.close();
    }
  });

// Wave 3A Rev 3: real browser geometry and navigation-only ownership controls.
test('WAVE3A Gate U: five tabs and single toolbar in Shot Scene Film at both required viewports', async ({
  page,
}) => {
  test.setTimeout(120000);
  const { library } = await sceneSeed(page);
  await createScene(page);
  const before = await library();
  const observations = [];
  for (const size of [
    { width: 1366, height: 768 },
    { width: 1835, height: 831 },
  ]) {
    await page.setViewportSize(size);
    for (const scope of ['scene', 'film', 'shot']) {
      if (scope === 'scene') {
        await page.getByRole('button', { name: 'Dựng', exact: true }).click();
        await page.getByRole('combobox', { name: 'Phạm vi dựng phim' }).selectOption('1');
        await expect(page.locator('.scene-workspace:not(.film-workspace)')).toBeVisible();
        await expect(page.locator('.scene-lane')).toBeVisible();
        await expect(page.locator('.scene-block')).toHaveCount(3);
      } else if (scope === 'film') {
        await page.getByRole('combobox', { name: 'Phạm vi dựng phim' }).selectOption('film');
        if ((await page.locator('.film-scene').count()) === 0)
          await page
            .getByRole('button', { name: 'Tạo Phim từ các Cảnh đang dùng', exact: true })
            .click();
        await expect(page.locator('.film-workspace')).toBeVisible();
        await expect(page.locator('.scene-lane')).toBeVisible();
        await expect(page.locator('.film-scene')).toHaveCount(1);
      } else {
        await page.getByRole('button', { name: 'Chọn footage', exact: true }).click();
        await expect(page.locator('.editor-footage')).toBeVisible();
        await expect(page.locator('.scene-workspace')).toHaveCount(0);
        await expect(page.locator('.cut-timeline')).toBeVisible();
        await expect(page.locator('.cut-block')).toHaveCount(1);
      }
      await expect(page.getByRole('tab')).toHaveCount(5);
      expect(
        await page.evaluate<string[]>(
          `[...document.querySelectorAll('[role="tab"]')].map(t => t.getAttribute('aria-label'))`,
        ),
      ).toEqual(['Thuộc tính', 'Âm thanh', 'Chuyển cảnh', 'Bản dựng', 'Kiểm tra']);
      await expect(page.locator('.scene-header')).toHaveCount(0);
      const audit = await auditV10(page);
      const toolbar = await page.evaluate<{ tbScroll: number; tbClient: number; commits: number }>(
        `(()=>{const el=document.querySelector('.editor-toolbar');return {tbScroll:el.scrollWidth,tbClient:el.clientWidth,commits:el.querySelectorAll('button.btn-commit').length};})()`,
      );
      observations.push({ size, scope, audit, toolbar });
      expect(audit.issues).toEqual([]);
      expect(toolbar.tbScroll).toBe(toolbar.tbClient);
      expect(toolbar.commits).toBeLessThanOrEqual(1);
    }
  }
  const after = await library();
  expect(
    after.scenes.map((s) => ({ owner: s.owner, pins: s.assemblies.map((a) => a.blocks) })),
  ).toEqual(
    before.scenes.map((s) => ({ owner: s.owner, pins: s.assemblies.map((a) => a.blocks) })),
  );
  mkdirSync(path.resolve('tmp/wave3a-rev3'), { recursive: true });
  writeFileSync(
    path.resolve('tmp/wave3a-rev3/gate-u-v10.json'),
    JSON.stringify(observations, null, 2),
  );
});
