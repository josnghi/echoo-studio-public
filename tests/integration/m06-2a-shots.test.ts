import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { EchooApplication } from '../../packages/application/src/index';
import { ManagedAssetStore } from '../../packages/asset-store/src/index';
import {
  STUDIO_SCRIPT_REPLACE_HAS_HISTORY,
  STUDIO_SHOT_LAST_ACTIVE,
  type ProviderCapabilityView,
  type StudioContentView,
  type StudioShotView,
} from '../../packages/contracts/src/index';
import { SqliteStore } from '../../packages/persistence/src/index';
import { FakeClock } from '../helpers/runtime';

// Current-head checks follow the shipped SQL files; historical prefix checks stay fixed.
const currentMigrationVersions = readdirSync(
  path.resolve(__dirname, '../../packages/persistence/migrations'),
)
  .filter((name) => /^\d{3}_.+\.sql$/u.test(name))
  .map((name) => Number(name.slice(0, 3)))
  .sort((a, b) => a - b);

/**
 * M06-2a — scene shots, the data slice (design §1.8, Amendment A02).
 *
 * Every claim here is about rows: which rows a write touches, which it leaves exactly as they were,
 * and which record belongs to which shot. So the assertions read the database, and "nothing else was
 * written" is a per-table hash of every row before and after rather than a spot check.
 */

const canonical = path.resolve('packages/persistence/migrations');

const FLOW: ProviderCapabilityView = {
  contractVersion: 1,
  id: 'google_flow',
  displayName: 'Google Flow',
  kind: 'browser_rpa',
  supported: true,
  capabilities: [
    {
      mediaType: 'video',
      aspectRatios: ['9:16'],
      durations: ['4s', '8s'],
      resolutions: ['720p'],
      models: ['Veo 3.1 - Lite'],
      batchCounts: [1],
      spendsMoney: true,
    },
  ],
  costModel: { kind: 'subscription_credit', unit: 'credit', billable: true },
  readiness: { state: 'unknown', reason: 'not_checked', checkedAt: null },
};

const shotFields = (visualDescription: string, overrides: Record<string, unknown> = {}) => ({
  visualDescription,
  durationSeconds: 8,
  camera: '',
  dialogue: '',
  voiceOver: '',
  onScreenText: '',
  storyboardPrompt: '',
  generationNotes: '',
  ...overrides,
});

describe('M06-2a scene shots: data', () => {
  const cleanups: Array<() => void> = [];
  afterEach(() => {
    for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  });

  function temporaryRoot(): string {
    const root = mkdtempSync(path.join(tmpdir(), 'echoo-m06-2a-'));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    return root;
  }

  function harness(options: { root?: string; migrationsDirectory?: string } = {}) {
    const root = options.root ?? temporaryRoot();
    const databasePath = path.join(root, 'echoo.sqlite');
    const store = new SqliteStore(
      databasePath,
      new FakeClock(),
      options.migrationsDirectory ? { migrationsDirectory: options.migrationsDirectory } : {},
    );
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      store.close();
    };
    cleanups.push(close);
    const application = new EchooApplication(
      store,
      new ManagedAssetStore(path.join(root, 'assets')),
      {
        liveProviderSupported: false,
        billableActionsSupported: false,
        networkProvidersEnabled: false,
        billableActionsEnabled: false,
        providerCapabilities: [FLOW],
      },
    );
    return { root, databasePath, store, application, close };
  }
  type Harness = ReturnType<typeof harness>;

  function withDatabase<T>(databasePath: string, operation: (db: DatabaseSync) => T): T {
    const db = new DatabaseSync(databasePath);
    try {
      db.exec('PRAGMA foreign_keys = ON');
      return operation(db);
    } finally {
      db.close();
    }
  }

  function rowsOf(db: DatabaseSync, table: string, columns?: readonly string[]): string[] {
    const list = columns ? columns.map((column) => `"${column}"`).join(', ') : '*';
    return (db.prepare(`SELECT ${list} FROM "${table}"`).all() as unknown[])
      .map((row) => JSON.stringify(row))
      .sort();
  }

  /** Every table, every row: a hash per table, so "nothing else was written" is checkable. */
  function tableSnapshot(databasePath: string, except: readonly string[] = []) {
    return withDatabase(databasePath, (db) =>
      Object.fromEntries(
        (
          db
            .prepare(
              "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
            )
            .all() as Array<{ name: string }>
        )
          .map((row) => row.name)
          .filter((name) => !except.includes(name))
          .map((name) => [
            name,
            createHash('sha256')
              .update(JSON.stringify(rowsOf(db, name)))
              .digest('hex'),
          ]),
      ),
    );
  }

  async function studioContent(
    h: Harness,
    scenes: Array<{ description: string; durationSeconds: number }>,
    title = 'Đi biển',
  ) {
    const workspace = await h.application.studioWorkspacesCreate({
      name: `KOC ${title}`,
      description: '',
      providerLink: null,
    });
    const content = await h.application.studioWorkspaceContentsCreate({
      projectId: workspace.projectId,
      contentDate: '2026-10-14',
      title,
      format: { kind: 'video', aspect: '9:16', duration: '8s', resolution: '720p' },
    });
    const empty = await h.application.kocScriptsGet(content.scriptId);
    if (!empty) throw new Error('content script missing');
    const script = await h.application.kocScriptsUpdate({
      scriptId: empty.id,
      expectedRevision: empty.revision,
      profileId: empty.profileId,
      title: empty.title,
      brief: '',
      burnSubtitles: false,
      scenes: scenes.map((scene, index) => ({ order: index + 1, ...scene })),
      referenceIds: [],
    });
    if (!script) throw new Error('content script update missing');
    return { workspace, content, script };
  }

  /**
   * Commits an import at the script's current revision. The revision is read from the store rather
   * than through `kocScriptsGet`, which audits the read: a refusal test that snapshots every table
   * must not see the helper's own audit row.
   */
  async function importScript(
    h: Harness,
    content: StudioContentView,
    sourceText: string,
    strategy: 'replace' | 'append' = 'replace',
  ) {
    const script = h.store.getKocScript(content.scriptId);
    if (!script) throw new Error('content script missing');
    return h.application.studioScriptImport({
      mode: 'commit',
      contentId: content.id,
      sourceText,
      strategy,
      expectedScriptRevision: script.revision,
      acceptedCharacterIdsBySceneOrder: {},
    });
  }

  const shot = (order: number, overrides: Record<string, unknown> = {}) => ({
    order,
    duration_sec: 8,
    visual_description: `Shot ${String(order)} mô tả`,
    camera: `Camera ${String(order)}`,
    ...overrides,
  });
  const v2Scene = (
    order: number,
    shots: unknown[] = [shot(1), shot(2)],
    overrides: Record<string, unknown> = {},
  ) => ({
    order,
    title: `Cảnh ${String(order)}`,
    narrative: `Câu chuyện cảnh ${String(order)}`,
    character_hints: [],
    reference_requirements: [],
    shots,
    ...overrides,
  });
  const v2 = (scenes: unknown[], content: Record<string, unknown> = {}) =>
    JSON.stringify({
      schema_version: 'echoo-script-v2',
      content: { title: 'Đi biển v2', summary: 'Có shot', media_type: 'video', ...content },
      scenes,
    });
  const v1 = (scenes: unknown[] = [{ order: 1, duration_sec: 8, visual_description: 'Một' }]) =>
    JSON.stringify({
      schema_version: 'echoo-script-v1',
      content: { title: 'Đi biển v1', summary: 'Không shot', media_type: 'video' },
      scenes,
    });

  /** A raw job of the content's project, with a run, a node run and an attempt to hang an asset on. */
  function seedJob(h: Harness, projectId: string, jobId: string, createdAt: string): void {
    withDatabase(h.databasePath, (db) => {
      db.prepare(
        `INSERT INTO workflow_definitions (id, project_id, contract_version, input_hash, snapshot_json, plan_json, created_at)
         VALUES (?, ?, 1, 'hash', '{}', '{}', ?)`,
      ).run(`workflow_${jobId}`, projectId, createdAt);
      db.prepare(
        `INSERT INTO jobs (id, project_id, workflow_id, state, input_hash, input_snapshot_json,
           cost_estimate_json, fake_scenario, created_at, updated_at)
         VALUES (?, ?, ?, 'succeeded', 'hash', '{}', '{}', 'success', ?, ?)`,
      ).run(jobId, projectId, `workflow_${jobId}`, createdAt, createdAt);
      db.prepare(
        `INSERT INTO runs (id, job_id, attempt_number, state) VALUES (?, ?, 1, 'succeeded')`,
      ).run(`run_${jobId}`, jobId);
      db.prepare(
        `INSERT INTO node_runs (id, run_id, node_id, state) VALUES (?, ?, 'generate', 'succeeded')`,
      ).run(`node_${jobId}`, `run_${jobId}`);
      db.prepare(
        `INSERT INTO action_attempts (id, node_run_id, attempt_number, idempotency_key, state, created_at)
         VALUES (?, ?, 1, ?, 'succeeded', ?)`,
      ).run(`attempt_${jobId}`, `node_${jobId}`, `key_${jobId}`, createdAt);
    });
  }

  function seedTarget(
    h: Harness,
    fields: {
      jobId: string;
      projectId: string;
      contentId: string;
      sceneOrder: number;
      kind?: 'storyboard' | 'content_result';
      shotId?: string | null;
      createdAt: string;
    },
  ): void {
    withDatabase(h.databasePath, (db) =>
      db
        .prepare(
          `INSERT INTO studio_generation_targets (job_id, target_kind, project_id, content_id,
             scene_order, character_id, created_at, shot_id)
           VALUES (?, ?, ?, ?, ?, NULL, ?, ?)`,
        )
        .run(
          fields.jobId,
          fields.kind ?? 'content_result',
          fields.projectId,
          fields.contentId,
          fields.sceneOrder,
          fields.createdAt,
          fields.shotId ?? null,
        ),
    );
  }

  /** A storyboard frame on the scene's own row — the primary's frame, by the bijection. */
  function seedSceneFrame(h: Harness, projectId: string, contentId: string, jobId: string): string {
    const assetId = `asset_${jobId}`;
    withDatabase(h.databasePath, (db) => {
      db.prepare(
        `INSERT INTO assets (id, project_id, sha256, mime_type, size_bytes, origin, internal_relative_path,
           job_id, run_id, node_run_id, action_attempt_id, created_at, metadata_json)
         VALUES (?, ?, ?, 'image/png', 1, 'synthetic_fake', ?, ?, ?, ?, ?, '2026-10-14T00:00:00.000Z', '{}')`,
      ).run(
        assetId,
        projectId,
        createHash('sha256').update(assetId).digest('hex'),
        `aa/${assetId}.png`,
        jobId,
        `run_${jobId}`,
        `node_${jobId}`,
        `attempt_${jobId}`,
      );
      db.prepare(
        `INSERT INTO studio_storyboard_frames (content_id, scene_order, asset_id, provider_id, model,
           created_at, chosen_by, job_id)
         VALUES (?, 1, ?, 'google_flow', 'Nano Banana 2', '2026-10-14T00:00:00.000Z', 'person', ?)`,
      ).run(contentId, assetId, jobId);
    });
    return assetId;
  }

  async function saveDraft(h: Harness, contentId: string) {
    return h.application.studioGenerationDraftSave({
      contentId,
      sceneOrder: 1,
      targetKind: 'content_result',
      expectedRevision: 0,
      configuration: {
        providerId: 'google_flow',
        model: 'Veo 3.1 - Lite',
        aspect: '9:16',
        resolution: '720p',
        duration: '8s',
        batchCount: 1,
        budget: 40,
        promptOverride: null,
        pickedReferenceKeys: [],
        detachedKeys: [],
      },
    });
  }

  const shotsOf = (h: Harness, contentId: string, sceneOrder = 1): StudioShotView[] =>
    h.store.listStudioShots(contentId, sceneOrder);
  const active = (shots: StudioShotView[]) => shots.filter((item) => !item.archived);

  /** Adds a second shot to the implicit scene 1 of `contentId`, materializing the primary. */
  async function convert(h: Harness, contentId: string, description = 'Shot mới') {
    const written = await h.application.studioShotSave({
      contentId,
      sceneOrder: 1,
      fields: shotFields(description),
    });
    const primary = written.shots.find((item) => item.isPrimary);
    const added = written.shots.find((item) => item.shotId === written.shotId);
    if (!primary || !added) throw new Error('conversion did not produce a primary and a shot');
    return { written, primary, added };
  }

  // ------------------------------------------------------------------------------------ migration

  it('migration 034 adds shots and writes no existing row', async () => {
    const root = temporaryRoot();
    const through033 = path.join(root, 'migrations-033');
    mkdirSync(through033);
    for (const name of readdirSync(canonical).filter((name) => Number(name.slice(0, 3)) <= 33))
      copyFileSync(path.join(canonical, name), path.join(through033, name));
    const before = harness({ root, migrationsDirectory: through033 });
    expect(Math.max(...before.store.migrationVersions())).toBe(33);
    // A seeded 033 database: a Studio-built content, an imported one with details, characters and
    // requirements, a draft, a raw job with a scene link and a target, and a frame on that scene.
    const { workspace, content } = await studioContent(before, [
      { description: 'Tiểu Hoa bước ra.', durationSeconds: 8 },
      { description: 'Tiểu Hoa cúi chào.', durationSeconds: 8 },
    ]);
    const imported = await before.application.studioWorkspaceContentsCreate({
      projectId: workspace.projectId,
      contentDate: '2026-10-15',
      title: 'Đã nhập',
      format: { kind: 'image', aspect: '9:16', duration: null, resolution: null },
    });
    await importScript(
      before,
      imported,
      v1([
        {
          order: 1,
          duration_sec: 8,
          visual_description: 'Đi dạo',
          camera: 'Wide',
          reference_requirements: [{ type: 'product', label: 'Túi', description: 'Cói' }],
        },
      ]),
    );
    await saveDraft(before, content.id);
    seedJob(before, workspace.projectId, 'job_seed', '2026-10-14T00:00:01.000Z');
    await before.application.studioContentGenerationLink({
      contentId: content.id,
      jobId: 'job_seed',
      sceneOrder: 1,
    });
    withDatabase(before.databasePath, (db) =>
      db
        .prepare(
          `INSERT INTO studio_generation_targets (job_id, target_kind, project_id, content_id,
             scene_order, character_id, created_at)
           VALUES ('job_seed', 'content_result', ?, ?, 1, NULL, '2026-10-14T00:00:01.000Z')`,
        )
        .run(workspace.projectId, content.id),
    );
    seedSceneFrame(before, workspace.projectId, content.id, 'job_seed');
    before.close();

    const tables = withDatabase(before.databasePath, (db) =>
      (
        db
          .prepare(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
          )
          .all() as Array<{ name: string }>
      ).map((row) => row.name),
    );
    const columnsBefore = withDatabase(before.databasePath, (db) =>
      Object.fromEntries(
        tables.map((table) => [
          table,
          (db.prepare(`PRAGMA table_info("${table}")`).all() as Array<{ name: string }>).map(
            (column) => column.name,
          ),
        ]),
      ),
    );
    const rowsBefore = withDatabase(before.databasePath, (db) =>
      Object.fromEntries(tables.map((table) => [table, rowsOf(db, table, columnsBefore[table])])),
    );
    expect(rowsBefore.studio_generation_targets).toHaveLength(1);
    expect(rowsBefore.studio_storyboard_frames).toHaveLength(1);

    const after = harness({ root });
    expect(after.store.migrationVersions()).toEqual(currentMigrationVersions);
    after.close();
    withDatabase(after.databasePath, (db) => {
      for (const table of tables) {
        // Every pre-034 row, read through the columns it had, is exactly what it was. The only
        // table that gains rows is the migration ledger, which records 034 and every later additive migration.
        const rows = rowsOf(db, table, columnsBefore[table]);
        if (table === 'schema_migrations') {
          expect(rows.length, table).toBe(
            rowsBefore[table]!.length +
              currentMigrationVersions.filter((version) => version > 33).length,
          );
          expect(
            rows.filter((row) => rowsBefore[table]!.includes(row)),
            table,
          ).toEqual(rowsBefore[table]);
        } else expect(rows, table).toEqual(rowsBefore[table]);
      }
      // The new columns exist and hold NULL on every existing target: never backfilled.
      expect(
        db.prepare('SELECT shot_id, shot_content_revision FROM studio_generation_targets').all(),
      ).toEqual([{ shot_id: null, shot_content_revision: null }]);
      for (const table of ['studio_shots', 'studio_shot_frames', 'studio_shot_generation_drafts'])
        expect(
          (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n,
          table,
        ).toBe(0);
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    });
  });

  // ------------------------------------------------------------------------------- echoo-script-v2

  it('v2 import writes explicit scenes with shot 1 primary', async () => {
    const h = harness();
    const { content } = await studioContent(h, []);
    const result = await importScript(
      h,
      content,
      v2([
        v2Scene(1, [shot(2, { duration_sec: 6 }), shot(1)]),
        v2Scene(2, [shot(1, { camera: 'Close-up' })], { narrative: '' }),
      ]),
    );
    expect(result.committed).toBe(true);
    expect(result.preview.schemaVersion).toBe('echoo-script-v2');
    const view = h.store.getStudioContent(content.id);
    const first = view?.sceneDetails?.['1']?.shots;
    expect(first?.map((item) => [item.shotOrder, item.isPrimary, item.durationSeconds])).toEqual([
      [1, true, 8],
      [2, false, 6],
    ]);
    expect(first?.every((item) => item.revision === 1 && item.contentRevision === 1)).toBe(true);
    // D6: a v2 scene with one shot is still explicit.
    const second = view?.sceneDetails?.['2']?.shots;
    expect(second).toHaveLength(1);
    expect(second?.[0]).toMatchObject({ shotOrder: 1, isPrimary: true, camera: 'Close-up' });
    // The scene keeps the story; the M05 script gets the narrative, else shot 1's description, and
    // the derived duration. The six shot-level scene columns are dormant and written empty.
    const script = h.store.getKocScript(content.scriptId);
    expect(script?.scenes).toEqual([
      { order: 1, description: 'Câu chuyện cảnh 1', durationSeconds: 14 },
      { order: 2, description: 'Shot 1 mô tả', durationSeconds: 8 },
    ]);
    expect(view?.sceneDetails?.['1']).toMatchObject({ camera: '', storyboardPrompt: '' });
  });

  it('v2 preview truncates only the M05 compile column and says so', async () => {
    const h = harness();
    const { content } = await studioContent(h, []);
    const long = 'Đ'.repeat(600);
    const result = await importScript(h, content, v2([v2Scene(1, [shot(1)], { narrative: long })]));
    const scene = result.preview.scenes[0];
    expect(scene?.compileDescriptionTruncated).toBe(true);
    expect(scene?.narrative).toBe(long);
    expect(h.store.getKocScript(content.scriptId)?.scenes[0]?.description).toHaveLength(500);
  });

  const v2Refusals: Array<[string, string, RegExp]> = [
    [
      'duplicate shot order within a scene',
      v2([v2Scene(1), v2Scene(2, [shot(1), shot(1)])]),
      /^Cảnh 2: thứ tự shot bị trùng\.$/u,
    ],
    [
      'shot orders not contiguous from 1',
      v2([v2Scene(1), v2Scene(2, [shot(1), shot(3)])]),
      /^Cảnh 2: thứ tự shot phải liên tục từ 1\.$/u,
    ],
    ['shots: []', v2([v2Scene(1), v2Scene(2, [])]), /^Cảnh 2 chưa có shot nào\.$/u],
    [
      'shots missing',
      v2([v2Scene(1), { order: 2, title: 'Không shot', narrative: 'x' }]),
      /^Cảnh 2 chưa có shot nào\.$/u,
    ],
    [
      'shot with empty visual_description',
      v2([v2Scene(1), v2Scene(2, [shot(1), shot(2), shot(3, { visual_description: '' })])]),
      /^Cảnh 2 · Shot 3 thiếu: Mô tả hình ảnh$/u,
    ],
    [
      'shot with missing visual_description',
      v2([
        v2Scene(1),
        v2Scene(2, [shot(1), shot(2), { order: 3, duration_sec: 8, camera: 'Wide' }]),
      ]),
      /^Cảnh 2 · Shot 3 thiếu: Mô tả hình ảnh$/u,
    ],
    [
      'shot with missing duration_sec',
      v2([v2Scene(1), v2Scene(2, [shot(1), shot(2), { order: 3, visual_description: 'Ba' }])]),
      /^Cảnh 2 · Shot 3 thiếu: Thời lượng$/u,
    ],
    [
      'shot_id on a shot',
      v2([v2Scene(1), v2Scene(2, [shot(1, { shot_id: 'studio_shot_x' })])]),
      /^Trường không được phép: \$\.scenes\[1\]\.shots\[0\]\.shot_id\.$/u,
    ],
    [
      'scene_id on a scene',
      v2([v2Scene(1), v2Scene(2, undefined, { scene_id: 'x' })]),
      /^Trường không được phép: \$\.scenes\[1\]\.scene_id\.$/u,
    ],
    [
      'content_id on the content',
      v2([v2Scene(1)], { content_id: 'studio_content_x' }),
      /^Trường không được phép: \$\.content\.content_id\.$/u,
    ],
    [
      'a v1 forbidden id field inside a shot',
      v2([v2Scene(1), v2Scene(2, [shot(1, { asset_id: 'asset_x' })])]),
      /^Trường không được phép: \$\.scenes\[1\]\.shots\[0\]\.asset_id\.$/u,
    ],
    ...(
      [
        'visual_description',
        'duration_sec',
        'camera',
        'dialogue',
        'voice_over',
        'on_screen_text',
        'storyboard_prompt',
        'generation_notes',
      ] as const
    ).map(
      (key) =>
        [
          `a shot-level "${key}" on a v2 scene`,
          v2([v2Scene(1), v2Scene(2, undefined, { [key]: key === 'duration_sec' ? 8 : 'text' })]),
          new RegExp(`^Cảnh 2: "${key}" thuộc về shot trong echoo-script-v2\\.$`, 'u'),
        ] as [string, string, RegExp],
    ),
    [
      'more than 20 shots in a scene',
      v2([
        v2Scene(1),
        v2Scene(
          2,
          Array.from({ length: 23 }, (_, index) => shot(index + 1)),
        ),
      ]),
      /^Cảnh 2 có 23 shot; tối đa 20\.$/u,
    ],
    [
      'more than 400 shots in the document',
      v2(
        Array.from({ length: 21 }, (_, sceneIndex) =>
          v2Scene(
            sceneIndex + 1,
            Array.from({ length: 20 }, (_, index) => ({
              order: index + 1,
              duration_sec: 4,
              visual_description: 'x',
            })),
            { narrative: '' },
          ),
        ),
      ),
      /^Tài liệu có 420 shot; tối đa 400\.$/u,
    ],
    [
      'a schema_version that is neither v1 nor v2',
      JSON.stringify({ schema_version: 'echoo-script-v3', content: { title: 'x' }, scenes: [] }),
      /^schema_version "echoo-script-v3" không được hỗ trợ; bản này nhận "echoo-script-v1" hoặc "echoo-script-v2"\.$/u,
    ],
  ];

  it.each(v2Refusals)('refuses %s and writes nothing', async (_label, sourceText, message) => {
    const h = harness();
    const { content } = await studioContent(h, [{ description: 'Cảnh cũ', durationSeconds: 8 }]);
    const before = tableSnapshot(h.databasePath);
    await expect(importScript(h, content, sourceText)).rejects.toMatchObject({
      code: 'STUDIO_SCRIPT_IMPORT_INVALID',
      message: expect.stringMatching(message),
    });
    expect(tableSnapshot(h.databasePath)).toEqual(before);
  });

  it('imports a shot duration above every provider maximum, flagged and unchanged', async () => {
    const h = harness();
    const { content } = await studioContent(h, []);
    await importScript(h, content, v2([v2Scene(1, [shot(1, { duration_sec: 30 })])]));
    expect(shotsOf(h, content.id)[0]).toMatchObject({
      durationSeconds: 30,
      durationCompatibility: 'unsupported',
    });
  });

  it('keeps v1 meaning: shots and scene_id in a v1 document are unknown keys, not shots', async () => {
    const h = harness();
    const { content } = await studioContent(h, []);
    const result = await importScript(
      h,
      content,
      v1([
        {
          order: 1,
          duration_sec: 8,
          visual_description: 'Một',
          scene_id: 'legacy',
          shots: [{ order: 1 }],
        },
      ]),
    );
    expect(result.preview.schemaVersion).toBe('echoo-script-v1');
    expect(result.preview.unknownKeyCount).toBe(2);
    expect(result.preview.scenes[0]).not.toHaveProperty('shots');
    expect(shotsOf(h, content.id)).toEqual([]);
    expect(h.store.getStudioContent(content.id)?.sceneDetails?.['1']).not.toHaveProperty('shots');
  });

  // ------------------------------------------------------------------------------------- identity

  it('the shot identity cannot be updated', async () => {
    const h = harness();
    const { content } = await studioContent(h, [{ description: 'Gốc', durationSeconds: 8 }]);
    const { primary, added } = await convert(h, content.id);
    withDatabase(h.databasePath, (db) => {
      for (const [column, value] of [
        ['is_primary', 0],
        ['shot_id', 'studio_shot_other'],
        ['content_id', 'studio_content_other'],
        ['scene_order', 2],
      ] as const)
        expect(
          () =>
            db
              .prepare(`UPDATE studio_shots SET ${column} = ? WHERE shot_id = ?`)
              .run(value, primary.shotId),
          column,
        ).toThrow(/STUDIO_SHOT_IDENTITY_IMMUTABLE/u);
      expect(() =>
        db.prepare('UPDATE studio_shots SET is_primary = 1 WHERE shot_id = ?').run(added.shotId),
      ).toThrow(/STUDIO_SHOT_IDENTITY_IMMUTABLE/u);
    });
    expect(shotsOf(h, content.id).map((item) => [item.shotId, item.isPrimary])).toEqual([
      [primary.shotId, true],
      [added.shotId, false],
    ]);
  });

  it('a non-primary shot cannot exist without a primary', async () => {
    const h = harness();
    const { content } = await studioContent(h, [{ description: 'Gốc', durationSeconds: 8 }]);
    withDatabase(h.databasePath, (db) =>
      expect(() =>
        db
          .prepare(
            `INSERT INTO studio_shots (shot_id, content_id, scene_order, shot_order, is_primary,
               duration_seconds, visual_description, created_at, updated_at)
             VALUES ('studio_shot_orphan', ?, 1, 1, 0, 8, 'Mồ côi', 't', 't')`,
          )
          .run(content.id),
      ).toThrow(/STUDIO_SHOT_PRIMARY_REQUIRED/u),
    );
    expect(shotsOf(h, content.id)).toEqual([]);
  });

  it('two primaries are refused', async () => {
    const h = harness();
    const { content } = await studioContent(h, [{ description: 'Gốc', durationSeconds: 8 }]);
    await convert(h, content.id);
    withDatabase(h.databasePath, (db) =>
      expect(() =>
        db
          .prepare(
            `INSERT INTO studio_shots (shot_id, content_id, scene_order, shot_order, is_primary,
               duration_seconds, visual_description, created_at, updated_at)
             VALUES ('studio_shot_second', ?, 1, 3, 1, 8, 'Hai', 't', 't')`,
          )
          .run(content.id),
      ).toThrow(/UNIQUE constraint failed/u),
    );
    expect(shotsOf(h, content.id).filter((item) => item.isPrimary)).toHaveLength(1);
  });

  it('materialization inserts a missing scene detail row and writes nothing else', async () => {
    const h = harness();
    const { content } = await studioContent(h, [
      { description: 'Không bản ghi', durationSeconds: 6 },
    ]);
    // The state an earlier build could leave: a scene with no record (M06-1h §1, A02 §6).
    withDatabase(h.databasePath, (db) => {
      db.exec('PRAGMA foreign_keys = OFF');
      db.prepare('DELETE FROM studio_scene_creative_details WHERE content_id = ?').run(content.id);
    });
    const before = tableSnapshot(h.databasePath, [
      'studio_shots',
      'studio_scene_creative_details',
      'audit_events',
    ]);
    const { primary, added } = await convert(h, content.id, 'Shot hai');
    expect(
      tableSnapshot(h.databasePath, [
        'studio_shots',
        'studio_scene_creative_details',
        'audit_events',
      ]),
    ).toEqual(before);
    withDatabase(h.databasePath, (db) => {
      expect(
        db
          .prepare(
            `SELECT scene_order, title, camera, storyboard_prompt, duration_compatibility
               FROM studio_scene_creative_details WHERE content_id = ?`,
          )
          .all(content.id),
      ).toEqual([
        {
          scene_order: 1,
          title: '',
          camera: '',
          storyboard_prompt: '',
          duration_compatibility: 'unknown',
        },
      ]);
    });
    expect(primary).toMatchObject({
      shotOrder: 1,
      visualDescription: 'Không bản ghi',
      durationSeconds: 6,
      revision: 1,
      contentRevision: 1,
    });
    expect(added).toMatchObject({ shotOrder: 2, isPrimary: false, visualDescription: 'Shot hai' });
  });

  it('materialization copies the implicit shot from its sources and writes no existing row', async () => {
    const h = harness();
    const { content } = await studioContent(h, []);
    await importScript(
      h,
      content,
      v1([
        {
          order: 1,
          duration_sec: 8,
          visual_description: 'Tiểu Hoa đi dạo',
          camera: 'Wide',
          dialogue: 'Chào',
          voice_over: 'Biển',
          on_screen_text: 'Vũng Tàu',
          storyboard_prompt: 'Seaside, vertical',
          generation_notes: 'Giữ mặt',
        },
      ]),
    );
    const before = tableSnapshot(h.databasePath, ['studio_shots', 'audit_events']);
    const { primary } = await convert(h, content.id);
    expect(tableSnapshot(h.databasePath, ['studio_shots', 'audit_events'])).toEqual(before);
    expect(primary).toMatchObject({
      visualDescription: 'Tiểu Hoa đi dạo',
      durationSeconds: 8,
      camera: 'Wide',
      dialogue: 'Chào',
      voiceOver: 'Biển',
      onScreenText: 'Vũng Tàu',
      storyboardPrompt: 'Seaside, vertical',
      generationNotes: 'Giữ mặt',
      durationCompatibility: 'compatible',
      contentRevision: 1,
    });
  });

  it('a null shot reference resolves to the primary shot, including a link-only job', async () => {
    const h = harness();
    const { workspace, content } = await studioContent(h, [
      { description: 'Gốc', durationSeconds: 8 },
    ]);
    seedJob(h, workspace.projectId, 'job_targeted', '2026-10-14T00:00:01.000Z');
    seedTarget(h, {
      jobId: 'job_targeted',
      projectId: workspace.projectId,
      contentId: content.id,
      sceneOrder: 1,
      createdAt: '2026-10-14T00:00:01.000Z',
    });
    seedJob(h, workspace.projectId, 'job_link_only', '2026-10-14T00:00:02.000Z');
    await h.application.studioContentGenerationLink({
      contentId: content.id,
      jobId: 'job_link_only',
      sceneOrder: 1,
    });
    // Implicit: nothing resolves to a shot, and nothing is read from the shot table.
    expect(h.store.resolvedShot({ contentId: content.id, sceneOrder: 1, shotId: null })).toBeNull();
    expect(h.store.resolvedShotOfJob('job_link_only')?.shot).toBeNull();
    const { primary, added } = await convert(h, content.id);
    expect(h.store.resolveShotOwner(content.id, 1, null)).toEqual({
      kind: 'primary',
      shotId: primary.shotId,
    });
    expect(
      h.store.resolvedShot({ contentId: content.id, sceneOrder: 1, shotId: null })?.shotId,
    ).toBe(primary.shotId);
    expect(h.store.resolvedShotOfJob('job_targeted')?.shot?.shotId).toBe(primary.shotId);
    expect(h.store.resolvedShotOfJob('job_link_only')?.shot?.shotId).toBe(primary.shotId);
    expect(h.store.jobsOf(primary.shotId)).toEqual(['job_targeted', 'job_link_only']);
    expect(h.store.jobsOf(added.shotId)).toEqual([]);
    // A named shot must be the scene's own.
    expect(() => h.store.resolveShotOwner(content.id, 2, added.shotId)).toThrow(
      /không thuộc cảnh/u,
    );
  });

  it('a reorder changes labels only, never ownership', async () => {
    const h = harness();
    const { workspace, content } = await studioContent(h, [
      { description: 'Gốc', durationSeconds: 8 },
    ]);
    for (const [index, jobId] of ['job_one', 'job_two'].entries()) {
      const createdAt = `2026-10-14T00:00:0${String(index + 1)}.000Z`;
      seedJob(h, workspace.projectId, jobId, createdAt);
      seedTarget(h, {
        jobId,
        projectId: workspace.projectId,
        contentId: content.id,
        sceneOrder: 1,
        createdAt,
      });
    }
    const frame = seedSceneFrame(h, workspace.projectId, content.id, 'job_one');
    await saveDraft(h, content.id);
    const draft = h.store.getStudioGenerationDraft({
      contentId: content.id,
      sceneOrder: 1,
      targetKind: 'content_result',
    });
    expect(draft).not.toBeNull();
    const { primary } = await convert(h, content.id, 'Hai');
    await h.application.studioShotSave({
      contentId: content.id,
      sceneOrder: 1,
      fields: shotFields('Ba'),
    });
    const ownership = (shotId: string) => ({
      jobs: h.store.jobsOf(shotId),
      frame: h.store.frameOf(shotId)?.assetId ?? null,
      draft: h.store.draftOf(shotId, 'content_result'),
    });
    const owned = ownership(primary.shotId);
    expect(owned.jobs).toEqual(['job_one', 'job_two']);
    expect(owned.frame).toBe(frame);
    expect(owned.draft).toEqual(draft);
    const ordinals = (shotId: string) =>
      Object.fromEntries(h.store.jobsOf(shotId).map((jobId, index) => [jobId, index + 1]));
    const ordinalsBefore = ordinals(primary.shotId);
    const [first, second, third] = active(shotsOf(h, content.id));
    // Move the primary from position 1 to position 3.
    const reordered = await h.application.studioShotReorder({
      contentId: content.id,
      sceneOrder: 1,
      shotIds: [second!.shotId, third!.shotId, first!.shotId],
    });
    const moved = reordered.shots.find((item) => item.shotId === primary.shotId);
    expect(moved).toMatchObject({ shotOrder: 3, isPrimary: true });
    expect(ownership(primary.shotId)).toEqual(owned);
    expect(ordinals(primary.shotId)).toEqual(ordinalsBefore);
    // The shot now at position 1 owns nothing of the primary's.
    expect(h.store.jobsOf(second!.shotId)).toEqual([]);
    expect(h.store.frameOf(second!.shotId)).toBeNull();
    expect(h.store.resolvedShotOfJob('job_one')?.shot?.shotId).toBe(primary.shotId);
  });

  it('reorder, archive and restore do not change content_revision', async () => {
    const h = harness();
    const { content } = await studioContent(h, [{ description: 'Gốc', durationSeconds: 8 }]);
    const { primary, added } = await convert(h, content.id);
    const contentRevisions = () =>
      Object.fromEntries(shotsOf(h, content.id).map((item) => [item.shotId, item.contentRevision]));
    const start = contentRevisions();
    expect(Object.values(start)).toEqual([1, 1]);
    const reordered = await h.application.studioShotReorder({
      contentId: content.id,
      sceneOrder: 1,
      shotIds: [added.shotId, primary.shotId],
    });
    expect(contentRevisions()).toEqual(start);
    // The edit revision may move; that is what optimistic concurrency is for.
    const movedPrimary = reordered.shots.find((item) => item.shotId === primary.shotId);
    expect(movedPrimary?.revision).toBe(2);
    const archived = await h.application.studioShotRemove({
      contentId: content.id,
      sceneOrder: 1,
      shotId: primary.shotId,
      expectedRevision: movedPrimary!.revision,
    });
    expect(archived.outcome).toBe('archived');
    expect(contentRevisions()).toEqual(start);
    const archivedPrimary = archived.shots.find((item) => item.shotId === primary.shotId);
    await h.application.studioShotRestore({
      contentId: content.id,
      sceneOrder: 1,
      shotId: primary.shotId,
      expectedRevision: archivedPrimary!.revision,
    });
    expect(contentRevisions()).toEqual(start);
  });

  it('a content edit increments content_revision, and an edit that changes nothing does not', async () => {
    const h = harness();
    const { content } = await studioContent(h, [{ description: 'Gốc', durationSeconds: 8 }]);
    const { added } = await convert(h, content.id, 'Hai');
    const same = await h.application.studioShotSave({
      contentId: content.id,
      sceneOrder: 1,
      shotId: added.shotId,
      expectedRevision: added.revision,
      fields: shotFields('Hai'),
    });
    const unchanged = same.shots.find((item) => item.shotId === added.shotId);
    expect(unchanged).toMatchObject({ revision: 2, contentRevision: 1 });
    for (const [field, value] of [
      ['visualDescription', 'Hai, sửa'],
      ['durationSeconds', 4],
      ['camera', 'Wide'],
      ['dialogue', 'Chào'],
      ['voiceOver', 'Dẫn'],
      ['onScreenText', 'Chữ'],
      ['storyboardPrompt', 'Prompt'],
      ['generationNotes', 'Ghi chú'],
    ] as const) {
      const current = shotsOf(h, content.id).find((item) => item.shotId === added.shotId)!;
      const edited = await h.application.studioShotSave({
        contentId: content.id,
        sceneOrder: 1,
        shotId: added.shotId,
        expectedRevision: current.revision,
        fields: {
          ...shotFields(current.visualDescription),
          ...pickFields(current),
          [field]: value,
        },
      });
      expect(
        edited.shots.find((item) => item.shotId === added.shotId)?.contentRevision,
        field,
      ).toBe(current.contentRevision + 1);
    }
    // A stale revision is refused and writes nothing.
    await expect(
      h.application.studioShotSave({
        contentId: content.id,
        sceneOrder: 1,
        shotId: added.shotId,
        expectedRevision: 1,
        fields: shotFields('Ghi đè'),
      }),
    ).rejects.toMatchObject({ code: 'STUDIO_SHOT_REVISION_CONFLICT' });
  });

  function pickFields(item: StudioShotView) {
    return {
      visualDescription: item.visualDescription,
      durationSeconds: item.durationSeconds,
      camera: item.camera,
      dialogue: item.dialogue,
      voiceOver: item.voiceOver,
      onScreenText: item.onScreenText,
      storyboardPrompt: item.storyboardPrompt,
      generationNotes: item.generationNotes,
    };
  }

  // -------------------------------------------------------------------------------- remove rules

  it('a non-primary shot with no history is deleted, with its sidecar drafts', async () => {
    const h = harness();
    const { content } = await studioContent(h, [{ description: 'Gốc', durationSeconds: 8 }]);
    const { added } = await convert(h, content.id);
    withDatabase(h.databasePath, (db) =>
      db
        .prepare(
          `INSERT INTO studio_shot_generation_drafts (shot_id, target_kind, configuration_json,
             created_at, updated_at) VALUES (?, 'storyboard', '{}', 't', 't')`,
        )
        .run(added.shotId),
    );
    const removed = await h.application.studioShotRemove({
      contentId: content.id,
      sceneOrder: 1,
      shotId: added.shotId,
      expectedRevision: added.revision,
    });
    expect(removed.outcome).toBe('deleted');
    expect(h.store.getStudioShot(added.shotId)).toBeNull();
    withDatabase(h.databasePath, (db) =>
      expect(db.prepare('SELECT COUNT(*) AS n FROM studio_shot_generation_drafts').get()).toEqual({
        n: 0,
      }),
    );
  });

  it('delete of a shot with history archives it', async () => {
    const h = harness();
    const { workspace, content } = await studioContent(h, [
      { description: 'Gốc', durationSeconds: 8 },
    ]);
    const { primary, added } = await convert(h, content.id);
    await h.application.studioShotSave({
      contentId: content.id,
      sceneOrder: 1,
      fields: shotFields('Ba'),
    });
    seedJob(h, workspace.projectId, 'job_shot_two', '2026-10-14T00:00:05.000Z');
    seedTarget(h, {
      jobId: 'job_shot_two',
      projectId: workspace.projectId,
      contentId: content.id,
      sceneOrder: 1,
      shotId: added.shotId,
      createdAt: '2026-10-14T00:00:05.000Z',
    });
    const removed = await h.application.studioShotRemove({
      contentId: content.id,
      sceneOrder: 1,
      shotId: added.shotId,
      expectedRevision: added.revision,
    });
    expect(removed.outcome).toBe('archived');
    const archived = h.store.getStudioShot(added.shotId);
    expect(archived).toMatchObject({ archived: true, shotOrder: null });
    // The remaining active shots are renumbered — labels only — and history stays reachable.
    expect(active(removed.shots).map((item) => [item.shotOrder, item.isPrimary])).toEqual([
      [1, true],
      [2, false],
    ]);
    expect(h.store.jobsOf(added.shotId)).toEqual(['job_shot_two']);
    expect(h.store.jobsOf(primary.shotId)).toEqual([]);
  });

  it('a primary without history can be archived when another active shot remains', async () => {
    const h = harness();
    const { content } = await studioContent(h, [{ description: 'Gốc', durationSeconds: 8 }]);
    const { primary, added } = await convert(h, content.id);
    expect(h.store.studioShotHasHistory(primary.shotId)).toBe(false);
    const removed = await h.application.studioShotRemove({
      contentId: content.id,
      sceneOrder: 1,
      shotId: primary.shotId,
      expectedRevision: primary.revision,
    });
    expect(removed.outcome).toBe('archived');
    // The flag never moves: the remaining shot is position 1 and still not the primary.
    expect(removed.shots.map((item) => [item.shotId, item.shotOrder, item.isPrimary])).toEqual([
      [added.shotId, 1, false],
      [primary.shotId, null, true],
    ]);
  });

  it('the primary is never hard-deleted', async () => {
    const h = harness();
    const { content } = await studioContent(h, [{ description: 'Gốc', durationSeconds: 8 }]);
    const { primary } = await convert(h, content.id);
    const removed = await h.application.studioShotRemove({
      contentId: content.id,
      sceneOrder: 1,
      shotId: primary.shotId,
      expectedRevision: primary.revision,
    });
    expect(removed.outcome).toBe('archived');
    expect(h.store.getStudioShot(primary.shotId)).toMatchObject({
      isPrimary: true,
      archived: true,
    });
    // Not through the store either: a raw delete of a primary that the scene's records resolve to
    // is still the writer's business, so the writer is the only path, and it archives.
    expect(shotsOf(h, content.id)).toHaveLength(2);
  });

  it('the last active shot cannot be removed', async () => {
    const h = harness();
    const { content } = await studioContent(h, [{ description: 'Gốc', durationSeconds: 8 }]);
    const { primary, added } = await convert(h, content.id);
    await h.application.studioShotRemove({
      contentId: content.id,
      sceneOrder: 1,
      shotId: added.shotId,
      expectedRevision: added.revision,
    });
    const before = tableSnapshot(h.databasePath);
    const current = h.store.getStudioShot(primary.shotId)!;
    await expect(
      h.application.studioShotRemove({
        contentId: content.id,
        sceneOrder: 1,
        shotId: primary.shotId,
        expectedRevision: current.revision,
      }),
    ).rejects.toMatchObject({
      code: STUDIO_SHOT_LAST_ACTIVE,
      message: 'Cảnh phải còn ít nhất một shot.',
    });
    expect(tableSnapshot(h.databasePath)).toEqual(before);
  });

  // --------------------------------------------------------------------------------- replace rule

  it('replace refuses when a shot has history', async () => {
    const h = harness();
    const { workspace, content } = await studioContent(h, [
      { description: 'Gốc', durationSeconds: 8 },
    ]);
    const { added } = await convert(h, content.id);
    seedJob(h, workspace.projectId, 'job_history', '2026-10-14T00:00:05.000Z');
    seedTarget(h, {
      jobId: 'job_history',
      projectId: workspace.projectId,
      contentId: content.id,
      sceneOrder: 1,
      shotId: added.shotId,
      createdAt: '2026-10-14T00:00:05.000Z',
    });
    const before = tableSnapshot(h.databasePath);
    for (const source of [v1(), v2([v2Scene(1)])])
      await expect(importScript(h, content, source)).rejects.toMatchObject({
        code: STUDIO_SCRIPT_REPLACE_HAS_HISTORY,
        message: expect.stringMatching(/^1 shot đã có lịch sử tạo/u),
      });
    expect(tableSnapshot(h.databasePath)).toEqual(before);
  });

  it('replace removes history-less shots atomically', async () => {
    const h = harness();
    const { content } = await studioContent(h, []);
    await importScript(h, content, v2([v2Scene(1), v2Scene(2, [shot(1)])]));
    const oldShots = [...shotsOf(h, content.id, 1), ...shotsOf(h, content.id, 2)];
    withDatabase(h.databasePath, (db) =>
      db
        .prepare(
          `INSERT INTO studio_shot_generation_drafts (shot_id, target_kind, configuration_json,
             created_at, updated_at) VALUES (?, 'storyboard', '{}', 't', 't')`,
        )
        .run(oldShots.find((item) => !item.isPrimary)!.shotId),
    );
    await importScript(h, content, v2([v2Scene(1, [shot(1)])]));
    const after = shotsOf(h, content.id, 1);
    expect(after).toHaveLength(1);
    expect(oldShots.map((item) => h.store.getStudioShot(item.shotId))).toEqual(
      oldShots.map(() => null),
    );
    expect(shotsOf(h, content.id, 2)).toEqual([]);
    withDatabase(h.databasePath, (db) =>
      expect(db.prepare('SELECT COUNT(*) AS n FROM studio_shot_generation_drafts').get()).toEqual({
        n: 0,
      }),
    );
    // A v1 replace over the same content removes the shots too, and writes today's implicit scene.
    await importScript(h, content, v1());
    expect(shotsOf(h, content.id, 1)).toEqual([]);
    expect(h.store.getStudioContent(content.id)?.sceneDetails?.['1']).not.toHaveProperty('shots');
  });

  /**
   * F-1 (A02 §7), pinned and **not fixed**: a replace import on a content whose scene already has a
   * storyboard frame deletes the scene record the frame's foreign key points at, so the import fails
   * with SQLite's own constraint error rather than a named refusal. Nothing is written. Recorded as a
   * known issue; any change to this behaviour needs its own authorization.
   */
  it('F-1: a replace import on a content with a storyboard frame fails on the frame foreign key', async () => {
    const h = harness();
    const { workspace, content } = await studioContent(h, [
      { description: 'Có khung hình', durationSeconds: 8 },
    ]);
    seedJob(h, workspace.projectId, 'job_frame', '2026-10-14T00:00:01.000Z');
    seedSceneFrame(h, workspace.projectId, content.id, 'job_frame');
    const before = tableSnapshot(h.databasePath);
    await expect(importScript(h, content, v1())).rejects.toThrow(/FOREIGN KEY constraint failed/u);
    expect(tableSnapshot(h.databasePath)).toEqual(before);
  });
});
