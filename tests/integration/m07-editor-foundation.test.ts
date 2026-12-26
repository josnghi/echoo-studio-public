import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir, release } from 'node:os';
import path from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { performance } from 'node:perf_hooks';
import { afterEach, describe, expect, it } from 'vitest';
import { EchooApplication } from '../../packages/application/src/index';
import type { EditorCreate, EditorImportFixture } from '../../packages/contracts/src/studio-editor';
import { SqliteStore, type SqliteStoreOptions } from '../../packages/persistence/src/index';
import { editorCanonical, editorHash } from '../../packages/persistence/src/studio-editor';
import { validateTimelineDocument } from '../../packages/domain/src/editor';
import {
  editorFixtureDigest as digest,
  editorFixtureProbe,
  emptyEditorDocument,
  multitrackEditorDocument,
} from '../helpers/editor';
import { FakeClock } from '../helpers/runtime';
import { temporaryStudio, rawLoopbackRequest } from '../helpers/studio';

// Current-head checks follow the shipped SQL files; historical prefix checks stay fixed.
const currentMigrationVersions = readdirSync(
  path.resolve(__dirname, '../../packages/persistence/migrations'),
)
  .filter((name) => /^\d{3}_.+\.sql$/u.test(name))
  .map((name) => Number(name.slice(0, 3)))
  .sort((a, b) => a - b);

const now = '2026-10-16T00:00:00.000Z';
const common = (kind: EditorCreate['kind'], id: string) => ({
  schemaVersion: 1 as const,
  commandId: `create_${id}`,
  id,
  expectedRevision: 0 as const,
  actorKind: 'person' as const,
  kind,
});
describe('M07 slice 1a-i data foundation', () => {
  const cleanups: Array<() => void | Promise<void>> = [];
  afterEach(async () => {
    for (const close of cleanups.splice(0).reverse()) await close();
  });
  function directory() {
    const root = mkdtempSync(path.join(tmpdir(), 'echoo-m07-'));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    return root;
  }
  function harness(
    options: SqliteStoreOptions = {},
    dbFile = path.join(directory(), 'editor.sqlite'),
  ) {
    const store = new SqliteStore(dbFile, new FakeClock(), options);
    let closed = false;
    const close = () => {
      if (!closed) {
        closed = true;
        store.close();
      }
    };
    cleanups.push(close);
    const app = new EchooApplication(store);
    const db = new DatabaseSync(dbFile);
    db.exec('PRAGMA foreign_keys=ON');
    cleanups.push(() => db.close());
    const run = (sql: string, ...values: SQLInputValue[]) => db.prepare(sql).run(...values);
    return { store, app, db, dbFile, close, run };
  }
  type H = ReturnType<typeof harness>;
  function snapshot(h: H) {
    return Object.fromEntries(
      (
        h.db
          .prepare(
            "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
          )
          .all() as { name: string }[]
      ).map(({ name }) => {
        const st = h.db.prepare(`SELECT * FROM ${name}`);
        st.setReadBigInts(true);
        return [
          name,
          JSON.stringify(st.all(), (_, v: unknown) => (typeof v === 'bigint' ? v.toString() : v)),
        ];
      }),
    );
  }
  async function seed(h: H) {
    const p = await h.app.studioWorkspacesCreate({
      name: 'Synthetic editor',
      description: '',
      providerLink: null,
    });
    const c = await h.app.studioWorkspaceContentsCreate({
      projectId: p.projectId,
      contentDate: '2026-10-16',
      title: 'Fixture',
      format: { kind: 'video', aspect: '9:16', duration: '8s', resolution: '720p' },
    });
    const script = h.store.getKocScript(c.scriptId)!;
    await h.app.studioScriptImport({
      mode: 'commit',
      contentId: c.id,
      strategy: 'replace',
      expectedScriptRevision: script.revision,
      acceptedCharacterIdsBySceneOrder: {},
      sourceText: JSON.stringify({
        schema_version: 'echoo-script-v1',
        content: { title: 'Fixture', summary: '', media_type: 'video' },
        scenes: [{ order: 1, duration_sec: 8, visual_description: 'Synthetic source' }],
      }),
    });
    h.store.editorCreate(
      { ...common('workspace', 'workspace'), kind: 'workspace', projectId: p.projectId },
      'corr',
    );
    h.store.editorCreate(
      {
        ...common('owner', 'owner'),
        kind: 'owner',
        workspaceId: 'workspace',
        contentId: c.id,
        scope: 'shot',
        sceneOrder: 1,
        shotId: null,
      },
      'corr',
    );
    return { projectId: p.projectId, contentId: c.id };
  }
  function importFixture(h: H, contentId: string, kind: 'audio' | 'video' = 'audio') {
    const input: EditorImportFixture = {
      schemaVersion: 1,
      commandId: `import_${kind}`,
      id: `source_${kind}`,
      expectedRevision: 0,
      actorKind: 'fixture',
      kind: 'importFixture',
      workspaceId: 'workspace',
      contentId,
      importedAssetId: `imported_${kind}`,
      sha256: digest,
      mediaKind: kind,
      mimeType: kind === 'audio' ? 'audio/wav' : 'video/mp4',
      sizeBytes: 100,
      originalBasename: `fixture.${kind === 'audio' ? 'wav' : 'mp4'}`,
      provenance: { origin: 'synthetic_fixture', fixtureId: `fixture_${kind}` },
      probe: editorFixtureProbe(kind),
    };
    return { input, result: h.store.editorImportFixture(input, 'corr') };
  }
  function segment(h: H, kind: 'audio' | 'video' = 'audio') {
    const input: EditorCreate = {
      ...common('segment', `segment_${kind}`),
      kind: 'segment',
      ownerId: 'owner',
      sourceId: `source_${kind}`,
      probeProfileDigest: digest,
      sha256: digest,
      inPTS: '0',
      outPTS: kind === 'audio' ? '144000' : '90',
      timebase: { num: 1, den: kind === 'audio' ? 48000 : 30 },
      streams: [0],
    };
    return { input, result: h.store.editorCreate(input, 'corr') };
  }
  function timeline(h: H, id = 'timeline') {
    const assembly: EditorCreate = {
      ...common('assembly', `assembly_${id}`),
      kind: 'assembly',
      ownerId: 'owner',
      expectedOwnerRevision: 1,
      title: 'Synthetic cut',
    };
    h.store.editorCreate(assembly, 'corr');
    const input: EditorCreate = {
      ...common('timeline', id),
      kind: 'timeline',
      assemblyId: assembly.id,
      expectedAssemblyRevision: 1,
      document: emptyEditorDocument(),
    };
    return { input, result: h.store.editorCreate(input, 'corr') };
  }
  function generated(h: H, projectId: string, contentId: string, shotId: string | null = null) {
    h.run(
      "INSERT INTO workflow_definitions(id,project_id,contract_version,input_hash,snapshot_json,plan_json,created_at) VALUES ('workflow',?,1,'hash','{}','{}',?)",
      projectId,
      now,
    );
    h.run(
      "INSERT INTO jobs(id,project_id,workflow_id,state,input_hash,input_snapshot_json,cost_estimate_json,fake_scenario,created_at,updated_at) VALUES ('job',?,'workflow','partially_succeeded','hash','{}','{}','success',?,?)",
      projectId,
      now,
      now,
    );
    h.run("INSERT INTO runs(id,job_id,attempt_number,state) VALUES ('run','job',1,'succeeded')");
    h.run(
      "INSERT INTO node_runs(id,run_id,node_id,state) VALUES ('node','run','generate','succeeded')",
    );
    h.run(
      "INSERT INTO action_attempts(id,node_run_id,attempt_number,idempotency_key,state,created_at) VALUES ('attempt','node',1,'key','succeeded',?)",
      now,
    );
    h.run(
      "INSERT INTO assets(id,project_id,sha256,mime_type,size_bytes,origin,internal_relative_path,job_id,run_id,node_run_id,action_attempt_id,created_at,metadata_json) VALUES ('asset',?,?,'video/mp4',100,'synthetic_fake','fixture.mp4','job','run','node','attempt',?,'{}')",
      projectId,
      digest,
      now,
    );
    h.run(
      "INSERT INTO provider_executions(id,job_id,idempotency_key,requested_settings_json,applied_settings_json,applied_references_json,authorized_credit_budget,quoted_credits,reserved_credits,state,created_at,updated_at) VALUES ('execution','job','key','{}','{}','[]',0,0,0,'completed',?,?)",
      now,
      now,
    );
    h.run(
      "INSERT INTO provider_results(id,job_id,provider_execution_id,provider_result_id,output_index,asset_id,variant,created_at,updated_at) VALUES ('result','job','execution','provider_result',1,'asset','original',?,?)",
      now,
      now,
    );
    h.run(
      "INSERT INTO provider_candidates VALUES ('candidate','job','execution',1,'completed','result',0,?,'{}',?)",
      now,
      now,
    );
    h.run(
      "INSERT INTO provider_candidates VALUES ('missing','job','execution',2,'provider_failed',NULL,0,?,'{}',?)",
      now,
      now,
    );
    h.run(
      "INSERT INTO studio_generation_targets(job_id,target_kind,project_id,content_id,scene_order,character_id,created_at,shot_id) VALUES ('job','content_result',?,?,1,NULL,?,?)",
      projectId,
      contentId,
      now,
      shotId,
    );
    return {
      ...common('generatedSource', 'source_video'),
      kind: 'generatedSource' as const,
      workspaceId: 'workspace',
      ownerId: 'owner',
      assetId: 'asset',
      sha256: digest,
      probe: editorFixtureProbe(),
    };
  }
  function noWrite(h: H, fn: () => unknown, code: string) {
    const before = snapshot(h);
    expect(fn).toThrowError(code);
    expect(snapshot(h)).toEqual(before);
  }
  function fixtureRevision(h: H, revision = 2) {
    const d = validateTimelineDocument(multitrackEditorDocument());
    h.db.exec('BEGIN IMMEDIATE');
    try {
      h.run(
        'INSERT INTO studio_timeline_revisions VALUES (?,?,?,?,?,?,?)',
        'timeline',
        revision,
        'assembly_timeline',
        1,
        editorCanonical(d),
        editorHash(d),
        now,
      );
      for (const c of d.clips)
        h.run(
          'INSERT INTO studio_timeline_revision_sources VALUES (?,?,?,?,?,?,?,?)',
          'timeline',
          revision,
          c.id,
          c.segmentId,
          1,
          c.segmentId === 'segment_video' ? 'source_video' : 'source_audio',
          c.segmentId === 'segment_video' ? 'generated_take' : 'imported_media',
          digest,
        );
      h.run(
        "INSERT INTO studio_edit_receipts VALUES (?,?, 'edit','edit','timeline','fixture','timeline',1,?,?,?)",
        `edit_${revision}`,
        digest,
        revision,
        '{}',
        now,
      );
      h.run(
        "INSERT INTO studio_edit_history VALUES (?,'timeline',NULL,'branch',1,?,?,?)",
        `history_${revision}`,
        revision,
        `edit_${revision}`,
        now,
      );
      h.run(
        "INSERT INTO studio_assembly_revision_origins VALUES ('timeline',?,'composition','assembly_child',1,'child',1,?)",
        revision,
        editorCanonical({ clips: [], tracks: [], links: [], transitions: [] }),
      );
      h.db.exec('COMMIT');
    } catch (e) {
      h.db.exec('ROLLBACK');
      throw e;
    }
    return d;
  }
  async function completeFixture() {
    const h = harness({ editorFixturesForTesting: true });
    const ids = await seed(h);
    const src = generated(h, ids.projectId, ids.contentId);
    h.store.editorCreate(src, 'corr');
    importFixture(h, ids.contentId);
    segment(h, 'video');
    segment(h);
    timeline(h);
    timeline(h, 'child');
    h.run("INSERT INTO studio_take_choices VALUES ('owner','asset',1,NULL,?,?)", now, now);
    fixtureRevision(h);
    return h;
  }

  it('upgrades prefix 034 once, preserves every old row/hash, and reopens', async () => {
    const root = directory(),
      prefix = path.join(root, 'prefix');
    mkdirSync(prefix);
    const dir = path.resolve('packages/persistence/migrations');
    const names = readdirSync(dir).filter((n) => Number(n.slice(0, 3)) <= 34);
    for (const n of names) copyFileSync(path.join(dir, n), path.join(prefix, n));
    const hashes = names.map((n) =>
      createHash('sha256')
        .update(readFileSync(path.join(dir, n)))
        .digest('hex'),
    );
    const file = path.join(root, 'upgrade.sqlite');
    const old = harness({ migrationsDirectory: prefix }, file);
    await seedLegacy(old);
    const before = snapshot(old);
    old.close();
    old.db.close();
    cleanups.pop();
    const next = harness({}, file);
    const after = snapshot(next);
    for (const [table, rows] of Object.entries(before))
      if (table !== 'schema_migrations') expect(after[table], table).toBe(rows);
    expect(next.store.migrationVersions()).toEqual(currentMigrationVersions);
    const migratedRows = next.db.prepare(
      'SELECT * FROM schema_migrations WHERE version<=34 ORDER BY version',
    );
    migratedRows.setReadBigInts(true);
    expect(
      JSON.stringify(migratedRows.all(), (_, v: unknown) =>
        typeof v === 'bigint' ? v.toString() : v,
      ),
    ).toBe(before.schema_migrations!);
    expect(
      names.map((n) =>
        createHash('sha256')
          .update(readFileSync(path.join(dir, n)))
          .digest('hex'),
      ),
    ).toEqual(hashes);
    next.close();
    next.db.close();
    cleanups.pop();
    const reopened = harness({}, file);
    expect(reopened.store.migrationVersions()).toEqual(currentMigrationVersions);
    expect(
      reopened.db.prepare('SELECT count(*) n FROM schema_migrations WHERE version=35').get()!.n,
    ).toBe(1);
  });
  async function seedLegacy(h: H) {
    const p = h.store.createProject('Existing project', 'corr');
    expect(p.id).toBeTruthy();
  }

  it('creates canonical owners across primary materialization, reorder and archive', async () => {
    const h = harness();
    const ids = await seed(h);
    const before = h.store.editorRead({ kind: 'owner', id: 'owner' });
    const fields = {
      visualDescription: 'Second shot',
      durationSeconds: 8,
      camera: '',
      dialogue: '',
      voiceOver: '',
      onScreenText: '',
      storyboardPrompt: '',
      generationNotes: '',
    };
    const added = await h.app.studioShotSave({ contentId: ids.contentId, sceneOrder: 1, fields });
    const primary = added.shots.find((s) => s.isPrimary)!;
    noWrite(
      h,
      () =>
        h.store.editorCreate(
          {
            ...common('owner', 'duplicate'),
            kind: 'owner',
            workspaceId: 'workspace',
            contentId: ids.contentId,
            scope: 'shot',
            sceneOrder: 1,
            shotId: primary.shotId,
          },
          'corr',
        ),
      'EDITOR_REVISION_CONFLICT',
    );
    await h.app.studioShotReorder({
      contentId: ids.contentId,
      sceneOrder: 1,
      shotIds: added.shots.map((s) => s.shotId).reverse(),
    });
    const current = h.store.getStudioShot(primary.shotId)!;
    await h.app.studioShotRemove({
      contentId: ids.contentId,
      sceneOrder: 1,
      shotId: primary.shotId,
      expectedRevision: current.revision,
    });
    expect(h.store.editorRead({ kind: 'owner', id: 'owner' })).toEqual(before);
    const row = h.db
      .prepare('SELECT canonical_discriminator,stored_shot_id FROM studio_edit_content_owners')
      .get();
    expect(row).toMatchObject({ canonical_discriminator: 'legacy_primary', stored_shot_id: null });
  });

  it('registers only usable original assets from partial batches; refuses another shot without writes', async () => {
    const h = harness({ editorFixturesForTesting: true });
    const ids = await seed(h);
    const src = generated(h, ids.projectId, ids.contentId);
    const r = h.store.editorCreate(src, 'corr');
    expect(h.store.editorCreate(src, 'corr')).toEqual(r);
    expect(h.store.editorRead({ kind: 'source', id: src.id })?.data.binding).toMatchObject({
      asset_id: 'asset',
      result_id: 'result',
    });
    noWrite(
      h,
      () =>
        h.store.editorCreate(
          { ...src, id: 'missing_source', commandId: 'missing_source', assetId: 'no_asset' },
          'corr',
        ),
      'EDITOR_SOURCE_UNAVAILABLE',
    );
    const added = await h.app.studioShotSave({
      contentId: ids.contentId,
      sceneOrder: 1,
      fields: {
        visualDescription: 'Other shot',
        durationSeconds: 8,
        camera: '',
        dialogue: '',
        voiceOver: '',
        onScreenText: '',
        storyboardPrompt: '',
        generationNotes: '',
      },
    });
    h.store.editorCreate(
      {
        ...common('owner', 'other'),
        kind: 'owner',
        workspaceId: 'workspace',
        contentId: ids.contentId,
        scope: 'shot',
        sceneOrder: 1,
        shotId: added.shotId,
      },
      'corr',
    );
    noWrite(
      h,
      () =>
        h.store.editorCreate(
          { ...src, commandId: 'wrong_shot', id: 'wrong_shot', ownerId: 'other' },
          'corr',
        ),
      'EDITOR_TAKE_NOT_FROM_SHOT',
    );
  });

  it('keeps audio import provenance, exact segment ticks, receipts and no byte copies', async () => {
    const h = harness({ editorFixturesForTesting: true });
    const ids = await seed(h);
    const imported = importFixture(h, ids.contentId);
    expect(h.store.editorImportFixture(imported.input, 'corr')).toEqual(imported.result);
    const source = h.store.editorRead({ kind: 'source', id: 'source_audio' })!;
    expect(JSON.stringify(source)).not.toContain('internal_relative_path');
    expect(source.data.binding).toMatchObject({
      media_kind: 'audio',
      provenance_json: editorCanonical(imported.input.provenance),
    });
    const s = segment(h);
    const read = h.store.editorRead({ kind: 'segment', id: 'segment_audio' })!;
    expect(read.data.snapshot).toMatchObject({
      in_pts: '0',
      out_pts: '144000',
      timebase_num: 1,
      timebase_den: 48000,
    });
    expect(h.store.editorCreate(s.input, 'corr')).toEqual(s.result);
    for (const [input, code] of [
      [{ ...s.input, outPTS: '480001' }, 'EDITOR_COMMAND_ID_REUSED'],
      [{ ...s.input, id: 'bounds', commandId: 'bounds', outPTS: '480001' }, 'EDITOR_RANGE_INVALID'],
      [
        { ...s.input, id: 'overflow', commandId: 'overflow', outPTS: '9223372036854775808' },
        'EDITOR_TIME_OVERFLOW',
      ],
    ] as const)
      noWrite(h, () => h.store.editorCreate(input, 'corr'), code);
    expect(h.db.prepare('SELECT count(*) n FROM assets').get()!.n).toBe(0);
    expect(h.db.prepare('SELECT count(*) n FROM studio_imported_assets').get()!.n).toBe(1);
    const prod = harness();
    expect(() => prod.store.editorImportFixture(imported.input, 'corr')).toThrowError(
      'EDITOR_FEATURE_UNSUPPORTED',
    );
  });

  it('recovers creation receipts at injected before/after commit barriers without duplicates', async () => {
    let fault: 'beforeCommit' | 'afterCommit' | null = null;
    const h = harness({
      editorBarrierForTesting: (point) => {
        if (point === fault) {
          fault = null;
          throw new Error('injected_crash');
        }
      },
    });
    const p = h.store.createProject('Crash fixture', 'corr');
    const input: EditorCreate = {
      ...common('workspace', 'crash'),
      kind: 'workspace',
      projectId: p.id,
    };
    fault = 'beforeCommit';
    noWrite(h, () => h.store.editorCreate(input, 'corr'), 'injected_crash');
    fault = 'afterCommit';
    expect(() => h.store.editorCreate(input, 'corr')).toThrowError('injected_crash');
    h.close();
    const reopened = harness({}, h.dbFile);
    const r = reopened.store.editorCreate(input, 'corr');
    expect(r.id).toBe('crash');
    expect(reopened.db.prepare('SELECT count(*) n FROM studio_edit_workspaces').get()!.n).toBe(1);
    noWrite(
      reopened,
      () => reopened.store.editorCreate({ ...input, actorKind: 'fixture' }, 'corr'),
      'EDITOR_COMMAND_ID_REUSED',
    );
  });

  it('persists segment ticks above Number.MAX_SAFE_INTEGER without losing a bit', async () => {
    const h = harness({ editorFixturesForTesting: true });
    const ids = await seed(h);
    const imported = importFixture(h, ids.contentId);
    const input = {
      ...imported.input,
      id: 'source_big',
      commandId: 'import_big',
      importedAssetId: 'imported_big',
      probe: editorFixtureProbe('audio'),
    };
    input.probe.streams[0]!.endPTS = '9223372036854775807';
    input.probe.containerDuration = '9223372036854775807';
    h.store.editorImportFixture(input, 'corr');
    h.store.editorCreate(
      {
        ...common('segment', 'segment_big'),
        kind: 'segment',
        ownerId: 'owner',
        sourceId: 'source_big',
        probeProfileDigest: digest,
        sha256: digest,
        inPTS: '9007199254740993',
        outPTS: '9007199254740994',
        timebase: { num: 1, den: 48000 },
        streams: [0],
      },
      'corr',
    );
    expect(h.store.editorRead({ kind: 'segment', id: 'segment_big' })?.data.snapshot).toMatchObject(
      { in_pts: '9007199254740993', out_pts: '9007199254740994' },
    );
  });

  it('replays every root receipt before current-head checks and refuses changed payloads', async () => {
    const h = harness({ editorFixturesForTesting: true });
    const ids = await seed(h);
    const source = generated(h, ids.projectId, ids.contentId);
    h.store.editorCreate(source, 'corr');
    const seg = segment(h, 'video');
    const t = timeline(h);
    const requests: EditorCreate[] = [
      { ...common('workspace', 'workspace'), kind: 'workspace', projectId: ids.projectId },
      {
        ...common('owner', 'owner'),
        kind: 'owner',
        workspaceId: 'workspace',
        contentId: ids.contentId,
        scope: 'shot',
        sceneOrder: 1,
        shotId: null,
      },
      source,
      seg.input,
      {
        ...common('assembly', 'assembly_timeline'),
        kind: 'assembly',
        ownerId: 'owner',
        expectedOwnerRevision: 1,
        title: 'Synthetic cut',
      },
      t.input,
    ];
    h.run("UPDATE studio_edit_owners SET revision=2,updated_at=? WHERE id='owner'", now);
    h.run("UPDATE studio_assemblies SET revision=2,updated_at=? WHERE id='assembly_timeline'", now);
    for (const input of requests) {
      const before = snapshot(h);
      const receipt = h.store.editorRead({ kind: 'receipt', id: input.commandId })!;
      expect(h.store.editorCreate(input, 'corr')).toEqual(
        JSON.parse(String(receipt.data.response_json)),
      );
      expect(snapshot(h)).toEqual(before);
      noWrite(
        h,
        () => h.store.editorCreate({ ...input, actorKind: 'fixture' }, 'corr'),
        'EDITOR_COMMAND_ID_REUSED',
      );
    }
  });

  it('round-trips immutable snapshots and measures 48 clips over four tracks with explicit limits', async () => {
    const h = await completeFixture();
    const expected = multitrackEditorDocument();
    const read = h.store.editorRead({ kind: 'timeline', id: 'timeline', revision: 2 });
    expect(read?.data.document).toEqual(expected);
    const times: number[] = [];
    for (let i = 3; i < 13; i++) {
      const t = performance.now();
      fixtureRevision(h, i);
      times.push(performance.now() - t);
    }
    console.info(
      'M07_SNAPSHOT_SCALE',
      JSON.stringify({
        os: release(),
        node: process.version,
        clips: 48,
        tracks: 4,
        snapshots: 11,
        bytes: Buffer.byteLength(editorCanonical(expected)),
        writes: times.length,
        minMs: Math.min(...times),
        maxMs: Math.max(...times),
        meanMs: times.reduce((a, b) => a + b, 0) / times.length,
        limits: {
          bytes: 1048576,
          tracks: 32,
          clips: 512,
          markers: 256,
          operations: 64,
          routes: 64,
        },
      }),
    );
    noWrite(
      h,
      () =>
        h.store.editorCreate(
          {
            ...common('timeline', 'invalid'),
            kind: 'timeline',
            assemblyId: 'assembly_timeline',
            expectedAssemblyRevision: 1,
            document: { ...emptyEditorDocument(), schemaVersion: 2 } as never,
          },
          'corr',
        ),
      'EDITOR_DOCUMENT_INVALID',
    );
    const assembly: EditorCreate = {
      ...common('assembly', 'new_assembly'),
      kind: 'assembly',
      ownerId: 'owner',
      expectedOwnerRevision: 1,
      title: 'Empty',
    };
    h.store.editorCreate(assembly, 'corr');
    noWrite(
      h,
      () =>
        h.store.editorCreate(
          {
            ...common('timeline', 'unsupported'),
            kind: 'timeline',
            assemblyId: 'new_assembly',
            expectedAssemblyRevision: 1,
            document: expected,
          },
          'corr',
        ),
      'EDITOR_FEATURE_UNSUPPORTED',
    );
    expect(
      h.store.editorCreate(
        {
          ...common('timeline', 'empty'),
          kind: 'timeline',
          assemblyId: 'new_assembly',
          expectedAssemblyRevision: 1,
          document: emptyEditorDocument(),
        },
        'corr',
      ).revision,
    ).toBe(1);
  });

  it('guards every immutable row with UPDATE/DELETE triggers (mutation target)', async () => {
    const h = await completeFixture();
    // Opt-in destructive mutation affects this temporary fixture connection only, never production.
    if (process.env.ECHOO_EDITOR_IMMUTABILITY_MUTATION === '1')
      h.db.exec('DROP TRIGGER studio_timeline_revisions_no_update');
    const tables = [
      'studio_edit_project_workspaces',
      'studio_edit_content_owners',
      'studio_editor_sources',
      'studio_editor_generated_sources',
      'studio_editor_imported_sources',
      'studio_import_content_bindings',
      'studio_import_receipts',
      'studio_media_probes',
      'studio_segment_revisions',
      'studio_timeline_revisions',
      'studio_timeline_revision_sources',
      'studio_assembly_revision_origins',
      'studio_edit_receipts',
      'studio_edit_history',
    ];
    for (const table of tables) {
      expect(h.db.prepare(`SELECT count(*) n FROM ${table}`).get()!.n).toBeGreaterThan(0);
      const col = String(
        h.db.prepare(`SELECT name FROM pragma_table_info('${table}') ORDER BY cid LIMIT 1`).get()!
          .name,
      );
      noWrite(h, () => h.db.exec(`UPDATE ${table} SET ${col}=${col}`), 'EDITOR_IMMUTABLE');
      noWrite(h, () => h.db.exec(`DELETE FROM ${table}`), 'EDITOR_IMMUTABLE');
    }
  });

  it('covers all 23 tables: real PK/UNIQUE, FK, kind/shape/integer checks and deferred source binding', async () => {
    const h = await completeFixture();
    const sql = readFileSync('packages/persistence/migrations/035_studio_editor_core.sql', 'utf8');
    const tables = [...sql.matchAll(/CREATE TABLE (\w+)/gu)].map((m) => m[1]!);
    expect(tables).toHaveLength(23);
    // Reserved 1a-ii root operations need durable receipts without inventing a timeline.
    h.run(
      "INSERT INTO studio_edit_receipts VALUES ('choice_receipt',?,'root','takeChoice','owner','fixture',NULL,0,1,'{}',?)",
      digest,
      now,
    );
    h.run(
      "INSERT INTO studio_edit_receipts VALUES ('segment_receipt',?,'root','segment','segment_audio','fixture',NULL,1,2,'{}',?)",
      digest,
      now,
    );
    noWrite(
      h,
      () =>
        h.run(
          "INSERT INTO studio_edit_receipts VALUES ('invalid_root',?,'root','takeChoice','owner','fixture',NULL,NULL,1,'{}',?)",
          digest,
          now,
        ),
      'CHECK constraint failed',
    );
    noWrite(
      h,
      () =>
        h.run(
          "INSERT INTO studio_edit_workspaces VALUES ('unbound_workspace','project','unbound_workspace',1,NULL,?,?)",
          now,
          now,
        ),
      'FOREIGN KEY constraint failed',
    );
    noWrite(
      h,
      () =>
        h.run(
          "INSERT INTO studio_edit_owners VALUES ('unbound_owner','workspace','content','unbound_owner',NULL,1,NULL,?,?)",
          now,
          now,
        ),
      'FOREIGN KEY constraint failed',
    );
    for (const table of [
      'studio_edit_workspaces',
      'studio_edit_owners',
      'studio_imported_assets',
      'studio_take_choices',
      'studio_segments',
      'studio_assemblies',
      'studio_timelines',
    ]) {
      noWrite(
        h,
        () => h.db.exec(`UPDATE ${table} SET revision=revision`),
        'EDITOR_REVISION_CONFLICT',
      );
      noWrite(h, () => h.db.exec(`DELETE FROM ${table}`), 'EDITOR_IMMUTABLE');
    }
    for (const table of tables) {
      const row = h.db.prepare(`SELECT * FROM ${table} LIMIT 1`).get()!;
      expect(row, table).toBeTruthy();
      const cols = Object.keys(row);
      noWrite(
        h,
        () =>
          h.run(
            `INSERT INTO ${table} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`,
            ...(Object.values(row) as SQLInputValue[]),
          ),
        'UNIQUE constraint failed',
      );
    }
    // A valid source binding is present above; missing and wrong-kind bindings must fail at COMMIT.
    for (const kind of ['generated_take', 'imported_media'])
      noWrite(
        h,
        () => {
          h.db.exec('BEGIN IMMEDIATE');
          try {
            h.run(
              'INSERT INTO studio_editor_sources VALUES (?,?,?, ?,?,?,?,?)',
              `unbound_${kind}`,
              'workspace',
              kind,
              digest,
              'video',
              kind === 'generated_take' ? `unbound_${kind}` : null,
              kind === 'imported_media' ? `unbound_${kind}` : null,
              now,
            );
            h.db.exec('COMMIT');
          } catch (e) {
            h.db.exec('ROLLBACK');
            throw e;
          }
        },
        'FOREIGN KEY constraint failed',
      );
    noWrite(
      h,
      () =>
        h.run(
          "INSERT INTO studio_editor_sources VALUES ('wrong','workspace','generated_take',?,'video',NULL,'wrong',?)",
          digest,
          now,
        ),
      'CHECK constraint failed',
    );
    const checks: Array<[string, SQLInputValue[]]> = [
      [
        "INSERT INTO studio_edit_workspaces VALUES ('bad','unregistered',NULL,1,NULL,?,?)",
        [now, now],
      ],
      ["INSERT INTO studio_edit_workspaces VALUES ('bad','project','bad',0,NULL,?,?)", [now, now]],
      ["INSERT INTO studio_edit_project_workspaces VALUES ('missing','project','missing')", []],
      [
        "INSERT INTO studio_edit_content_owners VALUES ('missing','content',?,'film',1,NULL,'film')",
        ['content'],
      ],
      ["INSERT INTO studio_take_choices VALUES ('missing','asset',0,NULL,?,?)", [now, now]],
      ["INSERT INTO studio_segments VALUES ('bad','missing',1,NULL,?,?)", [now, now]],
      ["INSERT INTO studio_assemblies VALUES ('bad','owner','',1,1,NULL,?,?)", [now, now]],
      ["INSERT INTO studio_timelines VALUES ('bad','missing',0,NULL,NULL,?,?)", [now, now]],
      [
        "INSERT INTO studio_timeline_revisions VALUES ('timeline',99,'assembly_timeline',1,'{}',?,?)",
        [digest, now],
      ],
      [
        "INSERT INTO studio_segment_revisions VALUES ('segment_audio',2,'source_audio',?,?,0,0,1,48000,'[0]',?)",
        [digest, digest, now],
      ],
      [
        "INSERT INTO studio_segment_revisions VALUES ('segment_audio',2,'source_audio',?,?,0.5,1,1,48000,'[0]',?)",
        [digest, digest, now],
      ],
      [
        "INSERT INTO studio_media_probes VALUES ('source_audio','bad',?,?,?,'supported','trusted_fixture','{}',?)",
        [digest, digest, digest, now],
      ],
      [
        "INSERT INTO studio_import_receipts VALUES ('missing',?,'missing','missing','{}',?)",
        [digest, now],
      ],
      [
        "INSERT INTO studio_timeline_revision_sources VALUES ('timeline',2,'bad','segment_audio',99,'source_audio','imported_media',?)",
        [digest],
      ],
      [
        "INSERT INTO studio_assembly_revision_origins VALUES ('timeline',2,'bad','assembly_child',99,'child',99,'{}')",
        [],
      ],
      [
        "INSERT INTO studio_edit_history VALUES ('bad','timeline',NULL,'branch',2,1,'edit_2',?)",
        [now],
      ],
    ];
    const expectedCodes = [
      'FOREIGN KEY constraint failed',
      'CHECK constraint failed',
      'FOREIGN KEY constraint failed',
      'EDITOR_SCOPE_MISMATCH',
      'EDITOR_TAKE_NOT_FROM_SHOT',
      'FOREIGN KEY constraint failed',
      'CHECK constraint failed',
      'CHECK constraint failed',
      'CHECK constraint failed',
      'CHECK constraint failed',
      'cannot store REAL value',
      'CHECK constraint failed',
      'FOREIGN KEY constraint failed',
      'FOREIGN KEY constraint failed',
      'FOREIGN KEY constraint failed',
      'CHECK constraint failed',
    ];
    for (const [index, [statement, args]] of checks.entries()) {
      const before = snapshot(h);
      expect(() => h.run(statement, ...args)).toThrowError(expectedCodes[index]!);
      expect(snapshot(h)).toEqual(before);
    }
  });

  it('guards editor creation on loopback Origin/CSRF and exposes no import fixture endpoint', async () => {
    const holder = await temporaryStudio();
    cleanups.push(holder.cleanup);
    const session = await rawLoopbackRequest(holder.server, { path: '/__echoo/ui/session' });
    const cookie = session.headers['set-cookie']![0]!.split(';', 1)[0]!;
    const csrf = (JSON.parse(session.body) as { csrfToken: string }).csrfToken;
    const headers = {
      Cookie: cookie,
      Origin: `http://127.0.0.1:${holder.server.port}`,
      'X-Echoo-CSRF': csrf,
    };
    const request = (op: string, input: unknown, auth: Record<string, string> = headers) =>
      rawLoopbackRequest(holder.server, {
        path: `/__echoo/api/v1/${op}`,
        method: 'POST',
        headers: auth,
        body: JSON.stringify({ contractVersion: 1, requestId: 'corr_editor', input }),
      });
    const project = JSON.parse(
      (await request('projectsCreate', { name: 'Editor HTTP fixture' })).body,
    ) as { data: { id: string } };
    const input = {
      ...common('workspace', 'http_workspace'),
      kind: 'workspace',
      projectId: project.data.id,
    };
    for (const auth of [
      { Cookie: cookie },
      { ...headers, Origin: 'http://evil.example' },
      { ...headers, 'X-Echoo-CSRF': 'wrong' },
    ]) {
      const response = await request('studioEditorCreate', input, auth);
      expect(response.status).toBe(403);
    }
    expect(
      (await request('studioEditorRead', { kind: 'workspace', id: 'http_workspace' })).body,
    ).toContain('"data":null');
    const ok = await request('studioEditorCreate', input);
    expect(ok.status).toBe(200);
    expect((await request('studioEditorCreate', input)).body).toBe(ok.body);
    expect(
      (await request('studioEditorRead', { kind: 'workspace', id: 'http_workspace' })).body,
    ).toContain('http_workspace');
    expect((await request('editorImportFixture', {})).status).toBe(404);
  });
});
