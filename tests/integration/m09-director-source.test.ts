import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { EchooApplication } from '../../packages/application/src/index';
import { directorIntake } from '../../packages/application/src/director-intake-service';
import { ManagedAssetStore } from '../../packages/asset-store/src/index';
import {
  MAX_SCRIPT_IMPORT_TEXT_BYTES,
  type StudioContentView,
} from '../../packages/contracts/src/studio';
import { SqliteStore } from '../../packages/persistence/src/index';
import { DirectorSourceRepository } from '../../packages/persistence/src/director-source-repository';
import { loopbackOperations } from '../../packages/loopback-transport/src/contracts/index';
import { MCP_TOOL_SPECS } from '../../packages/mcp-contracts/src/index';
import { migrationOwners, migrationOwnershipViolations } from '../helpers/migration-ownership';
import { FakeClock } from '../helpers/runtime';

const migrations = path.resolve('packages/persistence/migrations');
const names = readdirSync(migrations)
  .filter((n) => /^\d{3}_.+\.sql$/u.test(n))
  .sort();
const hash = (text: string | Buffer) => createHash('sha256').update(text).digest('hex');
const template = JSON.parse(readFileSync('docs/ECHOO_SCRIPT_V2.template.json', 'utf8')) as {
  content: { title: string };
  scenes: Array<{
    director?: unknown;
    shots: Array<{ director?: unknown; visual_description: string }>;
  }>;
};
/** The Director preview test 9b DIRECTED fixture, with the same two director annotations. */
function source(label?: string) {
  const value = structuredClone(template);
  value.scenes[0]!.director = { location: 'Đường ven biển', intent_flags: ['location_flexible'] };
  value.scenes[0]!.shots[1]!.director = {
    shot_size: 'medium_close_up',
    camera_movement: 'tracking',
  };
  if (label) value.content.title = label;
  return JSON.stringify(value);
}
const fields = (visualDescription: string) => ({
  visualDescription,
  durationSeconds: 8,
  camera: '',
  dialogue: '',
  voiceOver: '',
  onScreenText: '',
  storyboardPrompt: '',
  generationNotes: '',
});
type Audit = {
  revision: number;
  strategy: 'replace' | 'append';
  sourceDigest: string;
  shotSpecs: Array<{
    shotId: string;
    sceneOrder: number;
    sourceSceneOrder: number;
    shotOrder: number;
    shotSpecId: string;
  }>;
};

describe('WS-M09-I2 durable Director sources', () => {
  const cleanups: Array<() => void> = [];
  afterEach(() => {
    for (const close of cleanups.splice(0).reverse()) close();
  });

  function harness(options: { root?: string; migrationsDirectory?: string } = {}) {
    const root = options.root ?? mkdtempSync(path.join(tmpdir(), 'echoo-m09-i2-'));
    if (!options.root) cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    const databasePath = path.join(root, 'state.sqlite');
    const store = new SqliteStore(
      databasePath,
      new FakeClock(),
      options.migrationsDirectory
        ? {
            migrationsDirectory: options.migrationsDirectory,
          }
        : {},
    );
    let closed = false;
    const close = () => {
      if (!closed) {
        closed = true;
        store.close();
      }
    };
    cleanups.push(close);
    const application = new EchooApplication(
      store,
      new ManagedAssetStore(path.join(root, 'assets')),
    );
    return { root, databasePath, store, application, close };
  }
  type Harness = ReturnType<typeof harness>;
  function database<T>(h: Harness, run: (db: DatabaseSync) => T) {
    const db = new DatabaseSync(h.databasePath);
    try {
      db.exec('PRAGMA foreign_keys=ON');
      return run(db);
    } finally {
      db.close();
    }
  }
  function snapshot(h: Harness) {
    return database(h, (db) =>
      Object.fromEntries(
        (
          db
            .prepare(
              "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
            )
            .all() as Array<{ name: string }>
        ).map(({ name }) => [
          name,
          hash(
            JSON.stringify(
              db
                .prepare(`SELECT * FROM "${name}"`)
                .all()
                .map((row) => JSON.stringify(row))
                .sort(),
            ),
          ),
        ]),
      ),
    );
  }
  async function seed(h: Harness) {
    const workspace = await h.application.studioWorkspacesCreate({
      name: 'Director I2',
      description: '',
      providerLink: null,
    });
    return h.application.studioWorkspaceContentsCreate({
      projectId: workspace.projectId,
      contentDate: '2026-11-04',
      title: 'Durable source',
      format: { kind: 'video', aspect: '9:16', duration: '8s', resolution: '720p' },
    });
  }
  async function commit(
    h: Harness,
    content: StudioContentView,
    sourceText = source(),
    strategy: 'replace' | 'append' = 'replace',
  ) {
    return h.application.studioScriptImport({
      mode: 'commit',
      contentId: content.id,
      sourceText,
      strategy,
      expectedScriptRevision: h.store.getKocScript(content.scriptId)!.revision,
      acceptedCharacterIdsBySceneOrder: {},
    });
  }
  async function legacy(
    h: Harness,
    content: StudioContentView,
    strategy: 'replace' | 'append' = 'replace',
  ) {
    const preview = await h.application.studioScriptImport({
      mode: 'preview',
      contentId: content.id,
      sourceText: source(),
    });
    return h.store.importStudioScript(
      {
        contentId: content.id,
        scriptId: content.scriptId,
        strategy,
        expectedScriptRevision: h.store.getKocScript(content.scriptId)!.revision,
        title: preview.preview.title,
        summary: preview.preview.summary,
        scenes: preview.preview.scenes,
        acceptedCharacterIdsBySceneOrder: {},
      },
      'legacy-without-source',
    );
  }
  const audits = (h: Harness, content: StudioContentView): Audit[] =>
    database(h, (db) =>
      (
        db
          .prepare(
            "SELECT safe_payload_json FROM audit_events WHERE subject_id=? AND operation='studio_script_import_shot_specs' ORDER BY rowid",
          )
          .all(content.id) as Array<{ safe_payload_json: string }>
      ).map((row) => JSON.parse(row.safe_payload_json) as Audit),
    );

  it('042 is additive on fresh/041 databases, preserves old rows and 001–041 bytes, and survives reopen', async () => {
    const oldNames = names.filter((name) => Number(name.slice(0, 3)) <= 41);
    const beforeHashes = oldNames.map((name) => hash(readFileSync(path.join(migrations, name))));
    const fresh = harness();
    expect(fresh.store.migrationVersions()).toEqual(names.map((name) => Number(name.slice(0, 3))));
    database(fresh, (db) =>
      expect(
        db
          .prepare("SELECT strict FROM pragma_table_list WHERE name='studio_director_sources'")
          .get()!.strict,
      ).toBe(1),
    );
    const oldDir = path.join(fresh.root, 'through041');
    mkdirSync(oldDir);
    for (const name of oldNames) copyFileSync(path.join(migrations, name), path.join(oldDir, name));
    const oldRoot = path.join(fresh.root, 'old');
    mkdirSync(oldRoot);
    const old = harness({ root: oldRoot, migrationsDirectory: oldDir });
    const content = await seed(old);
    await legacy(old, content);
    expect(old.store.migrationVersions().at(-1)).toBe(41);
    const before = snapshot(old);
    old.close();
    const upgraded = harness({ root: oldRoot });
    const after = snapshot(upgraded);
    for (const [table, digest] of Object.entries(before))
      if (table !== 'schema_migrations') expect(after[table], table).toBe(digest);
    expect(await upgraded.application.directorSourceRead(content.id)).toMatchObject({
      state: 'source_absent',
    });
    upgraded.close();
    const reopened = harness({ root: oldRoot });
    expect(reopened.store.migrationVersions()).toEqual(
      names.map((name) => Number(name.slice(0, 3))),
    );
    database(reopened, (db) => {
      expect(db.prepare('SELECT count(*) n FROM schema_migrations WHERE version=42').get()!.n).toBe(
        1,
      );
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    });
    expect(oldNames.map((name) => hash(readFileSync(path.join(migrations, name))))).toEqual(
      beforeHashes,
    );
  });

  it('enforces STRICT/CHECK/UNIQUE constraints and repository preflight with valid counterparts', async () => {
    const h = harness();
    const content = await seed(h);
    await commit(h, content);
    database(h, (db) => {
      const row = db.prepare('SELECT * FROM studio_director_sources').get()!;
      const columns = Object.keys(row);
      const insert = (overrides: Record<string, SQLInputValue>) =>
        db
          .prepare(
            `INSERT INTO studio_director_sources (${columns.join(',')}) VALUES (${columns.map(() => '?').join(',')})`,
          )
          .run(...columns.map((key) => overrides[key] ?? (row[key] as SQLInputValue)));
      const checks: Array<[Record<string, SQLInputValue>, RegExp]> = [
        [{ source_digest: 'g'.repeat(64) }, /source_digest/u],
        [{ source_digest: 'a'.repeat(63) }, /source_digest/u],
        [{ strategy: 'merge' }, /strategy/u],
        [{ scene_order_offset: -1 }, /scene_order_offset/u],
        [{ scene_order_offset: 101 }, /scene_order_offset/u],
        [{ strategy: 'replace', scene_order_offset: 1 }, /strategy/u],
        [{ script_revision: 1 }, /script_revision/u],
        [{ source_text: '' }, /source_text/u],
        [{ source_text: 'x'.repeat(MAX_SCRIPT_IMPORT_TEXT_BYTES + 1) }, /source_text/u],
        [{ byte_length: Number(row.byte_length) + 1 }, /byte_length/u],
        [{ byte_length: 'not-integer' }, /cannot store TEXT value in INTEGER column/u],
        [{ created_at: 'yesterday' }, /created_at/u],
      ];
      for (const [overrides, error] of checks) {
        db.exec('SAVEPOINT constraint_control');
        try {
          expect(() => insert({ script_revision: 100, ...overrides })).toThrow(error);
          expect(() => insert({ script_revision: 100 })).not.toThrow();
        } finally {
          db.exec('ROLLBACK TO constraint_control; RELEASE constraint_control');
        }
      }
      expect(() => insert({})).toThrow(
        /UNIQUE constraint failed: studio_director_sources.content_id, studio_director_sources.script_revision/u,
      );
      const repo = new DirectorSourceRepository(db);
      const stored = h.store.readDirectorSourceBatches(content.id).sources[0]!;
      expect(() => repo.insert(stored)).toThrow(
        expect.objectContaining({ code: 'STUDIO_SCRIPT_IMPORT_INVALID' }),
      );
      expect(() =>
        repo.insert({ ...stored, script_revision: 100, byte_length: stored.byte_length + 1 }),
      ).toThrow(expect.objectContaining({ code: 'STUDIO_SCRIPT_IMPORT_INVALID' }));
      const text = 'é'.repeat(MAX_SCRIPT_IMPORT_TEXT_BYTES / 2);
      expect(() =>
        repo.insert({
          ...stored,
          script_revision: 100,
          strategy: 'append',
          scene_order_offset: 100,
          source_text: text,
          source_digest: hash(text),
          byte_length: MAX_SCRIPT_IMPORT_TEXT_BYTES,
        }),
      ).not.toThrow();
    });
  });

  it('writes exact verified bytes beside the audit, legacy writes none, and spoof/refused/failed imports roll back', async () => {
    const h = harness();
    const content = await seed(h);
    const text = '\uFEFF```json\n' + source() + '\n```';
    const preview = await h.application.studioScriptImport({
      mode: 'preview',
      contentId: content.id,
      sourceText: text,
    });
    const importFields = {
      contentId: content.id,
      scriptId: content.scriptId,
      expectedScriptRevision: h.store.getKocScript(content.scriptId)!.revision,
      strategy: 'replace' as const,
      sourceText: text,
      title: preview.preview.title,
      summary: preview.preview.summary,
      scenes: preview.preview.scenes,
      acceptedCharacterIdsBySceneOrder: {},
    };
    const before = snapshot(h);
    const spoof = text.replace('Toàn cảnh con đường', 'Sai cảnh con đường');
    expect(() =>
      h.store.importStudioScript({ ...importFields, sourceText: spoof }, 'spoof'),
    ).toThrow(expect.objectContaining({ code: 'STUDIO_SCRIPT_IMPORT_INVALID' }));
    expect(snapshot(h)).toEqual(before);
    database(h, (db) =>
      db.exec(
        "CREATE TRIGGER source_write_failure BEFORE INSERT ON studio_director_sources BEGIN SELECT RAISE(ABORT,'TEST_SOURCE_WRITE_FAILED'); END",
      ),
    );
    expect(() => h.store.importStudioScript(importFields, 'failure-after-audit')).toThrow(
      'TEST_SOURCE_WRITE_FAILED',
    );
    expect(snapshot(h)).toEqual(before);
    database(h, (db) => db.exec('DROP TRIGGER source_write_failure'));
    await commit(h, content, text);
    const saved = h.store.readDirectorSourceBatches(content.id).sources;
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({
      content_id: content.id,
      script_id: content.scriptId,
      script_revision: importFields.expectedScriptRevision + 1,
      source_text: text,
      byte_length: Buffer.byteLength(text, 'utf8'),
      source_digest: hash(text),
      scene_order_offset: 0,
    });
    expect(audits(h, content)[0]!.sourceDigest).toBe(hash(saved[0]!.source_text));
    const imported = snapshot(h);
    await expect(
      h.application.studioScriptImport({
        mode: 'commit',
        contentId: content.id,
        sourceText: text,
        expectedScriptRevision: 1,
        strategy: 'replace',
        acceptedCharacterIdsBySceneOrder: {},
      }),
    ).rejects.toMatchObject({ code: 'KOC_SCRIPT_REVISION_CONFLICT' });
    expect(snapshot(h)).toEqual(imported);
    await legacy(h, content, 'append');
    expect(h.store.readDirectorSourceBatches(content.id).sources).toHaveLength(1);
    expect(audits(h, content)).toHaveLength(1);
    const partial = await h.application.directorSourceRead(content.id);
    expect(partial.state).toBe('source_absent');
    expect(partial.batches.map((batch) => batch.state)).toEqual(['ready', 'source_absent']);
  });

  it('reads replace/append/append as independent effective batches, then supersedes them with replace and reopens', async () => {
    const h = harness();
    const content = await seed(h);
    const texts = [source(), source('Append 1'), source('Append 2')];
    for (const [i, text] of texts.entries())
      await commit(h, content, text, i === 0 ? 'replace' : 'append');
    const before = snapshot(h);
    const result = await h.application.directorSourceRead(content.id);
    expect(result.state).toBe('ready');
    expect(result.batches).toHaveLength(3);
    expect(result.batches.map((b) => b.sceneOrderOffset)).toEqual([0, 2, 4]);
    expect(result.batches.map((b) => b.sourceDigest)).toEqual(texts.map(hash));
    expect(result.unboundShotIds).toEqual([]);
    for (const [i, batch] of result.batches.entries()) {
      const intake = directorIntake(texts[i]!, {
        characters: [],
        providers: [],
        existingSceneCount: i * 2,
      });
      expect(batch.sidecar).toEqual(intake.sidecar);
      expect(batch.specs.map((s) => s.shotSpecId)).toEqual(
        intake.sidecar.scenes.flatMap((s) => s.shots.map((shot) => shot.shotSpecId)),
      );
      expect(batch.specs.every((s) => s.shotState === 'current')).toBe(true);
      expect(
        audits(h, content)[i]!.shotSpecs.every((s) => s.sceneOrder === s.sourceSceneOrder + i * 2),
      ).toBe(true);
    }
    expect(snapshot(h)).toEqual(before); // Internal read does not even add an audit event.
    const final = await commit(h, content, source('New replace'));
    const replaced = await h.application.directorSourceRead(content.id);
    expect(replaced).toMatchObject({ state: 'ready', unboundShotIds: [] });
    expect(replaced.batches.map((b) => b.scriptRevision)).toEqual([final.scriptRevision]);
    expect(h.store.readDirectorSourceBatches(content.id).sources).toHaveLength(4);
    h.close();
    const reopened = harness({ root: h.root });
    expect(await reopened.application.directorSourceRead(content.id)).toEqual(replaced);
  });

  it('stales only the edited/moved/archived shots; metadata without revision stays current; manual additions are unbound', async () => {
    const h = harness();
    const content = await seed(h);
    await commit(h, content);
    await commit(h, content, source('Append'), 'append');
    const binding = audits(h, content);
    const edited = binding[0]!.shotSpecs[0]!;
    await h.application.studioShotSave({
      contentId: content.id,
      sceneOrder: edited.sceneOrder,
      shotId: edited.shotId,
      expectedRevision: 1,
      fields: fields('Person edited this shot'),
    });
    let result = await h.application.directorSourceRead(content.id);
    expect(result.state).toBe('ready');
    expect(result.batches[0]!.specs.map((s) => s.shotState)).toEqual([
      'edited',
      'current',
      'current',
      'current',
    ]);
    expect(result.batches[1]!.specs.every((s) => s.shotState === 'current')).toBe(true);
    const moved = binding[0]!.shotSpecs.filter((s) => s.sceneOrder === 2);
    await h.application.studioShotReorder({
      contentId: content.id,
      sceneOrder: 2,
      shotIds: moved.map((s) => s.shotId).reverse(),
    });
    // M06 archives a primary; a history-less secondary is physically deleted instead.
    const archived = binding[1]!.shotSpecs[0]!;
    await h.application.studioShotRemove({
      contentId: content.id,
      sceneOrder: archived.sceneOrder,
      shotId: archived.shotId,
      expectedRevision: 1,
    });
    const metadata = binding[1]!.shotSpecs[2]!;
    database(h, (db) =>
      db
        .prepare("UPDATE studio_shots SET duration_compatibility='unsupported' WHERE shot_id=?")
        .run(metadata.shotId),
    );
    const added = await h.application.studioShotSave({
      contentId: content.id,
      sceneOrder: 4,
      fields: fields('Added by hand'),
    });
    result = await h.application.directorSourceRead(content.id);
    expect(result.state).toBe('ready');
    const state = new Map(
      result.batches.flatMap((b) => b.specs.map((s) => [s.shotId, s.shotState] as const)),
    );
    expect(state.get(edited.shotId)).toBe('edited');
    for (const entry of moved) expect(state.get(entry.shotId)).toBe('moved');
    expect(state.get(archived.shotId)).toBe('archived');
    expect(state.get(metadata.shotId)).toBe('current');
    expect(result.unboundShotIds).toEqual([added.shotId]);
    expect(result.batches.flatMap((b) => b.specs)).toHaveLength(8);
  });

  it('reports absent per effective batch, never skips a missing batch, and ignores superseded absent batches', async () => {
    const h = harness();
    const content = await seed(h);
    expect((await h.application.directorSourceRead(content.id)).state).toBe('source_absent');
    await commit(h, content);
    await commit(h, content, source('Append 1'), 'append');
    const absentRevision = audits(h, content)[1]!.revision;
    database(h, (db) =>
      db
        .prepare('DELETE FROM studio_director_sources WHERE content_id=? AND script_revision=?')
        .run(content.id, absentRevision),
    );
    await commit(h, content, source('Append 2'), 'append');
    const result = await h.application.directorSourceRead(content.id);
    expect(result.state).toBe('source_absent');
    expect(result.batches.map((b) => [b.scriptRevision, b.state])).toEqual([
      [audits(h, content)[0]!.revision, 'ready'],
      [absentRevision, 'source_absent'],
      [audits(h, content)[2]!.revision, 'ready'],
    ]);
    expect(result.unboundShotIds).toEqual([]);
    await commit(h, content, source('Replacement'));
    expect(
      (await h.application.directorSourceRead(content.id)).batches.map((b) => b.state),
    ).toEqual(['ready']);
  });

  it.each(['bytes', 'audit-digest'] as const)(
    'reports source_corrupt for %s tampering, with a ready sibling batch',
    async (kind) => {
      const h = harness();
      const content = await seed(h);
      await commit(h, content);
      await commit(h, content, source('Append'), 'append');
      const rev = audits(h, content)[0]!.revision;
      database(h, (db) => {
        if (kind === 'bytes')
          db.prepare(
            'UPDATE studio_director_sources SET source_text=replace(source_text,?,?) WHERE content_id=? AND script_revision=?',
          ).run('Hoa', 'Hob', content.id, rev); // Same UTF-8 length, CHECK still satisfied.
        else
          db.prepare(
            "UPDATE audit_events SET safe_payload_json=json_set(safe_payload_json,'$.sourceDigest',?) WHERE subject_id=? AND operation='studio_script_import_shot_specs' AND json_extract(safe_payload_json,'$.revision')=?",
          ).run('a'.repeat(64), content.id, rev);
      });
      const result = await h.application.directorSourceRead(content.id);
      expect(result.state).toBe('source_corrupt');
      expect(result.batches.map((b) => b.state)).toEqual(['source_corrupt', 'ready']);
      expect(result.batches[0]!.scriptRevision).toBe(rev);
    },
  );

  it.each([
    'missing',
    'extra',
    'duplicate-shot',
    'spec-id',
    'target-scene',
    'source-scene',
    'shot-order',
    'missing-shot',
    'offset',
  ] as const)(
    'reports binding_inconsistent for %s, with an unchanged ready sibling batch',
    async (kind) => {
      const h = harness();
      const content = await seed(h);
      await commit(h, content);
      await commit(h, content, source('Append'), 'append');
      const audit = audits(h, content)[1]!;
      database(h, (db) => {
        if (kind === 'missing-shot') {
          db.prepare('DELETE FROM studio_shots WHERE shot_id=?').run(audit.shotSpecs[1]!.shotId);
          return;
        }
        if (kind === 'offset') {
          db.prepare(
            'UPDATE studio_director_sources SET scene_order_offset=1 WHERE content_id=? AND script_revision=?',
          ).run(content.id, audit.revision);
          return;
        }
        if (kind === 'missing') audit.shotSpecs.pop();
        if (kind === 'extra') audit.shotSpecs.push({ ...audit.shotSpecs[0]! });
        if (kind === 'duplicate-shot') audit.shotSpecs[1]!.shotId = audit.shotSpecs[0]!.shotId;
        if (kind === 'spec-id') audit.shotSpecs[0]!.shotSpecId = 'shs_wrong';
        if (kind === 'target-scene') audit.shotSpecs[0]!.sceneOrder++;
        if (kind === 'source-scene') audit.shotSpecs[0]!.sourceSceneOrder++;
        if (kind === 'shot-order') audit.shotSpecs[0]!.shotOrder++;
        db.prepare(
          "UPDATE audit_events SET safe_payload_json=? WHERE subject_id=? AND operation='studio_script_import_shot_specs' AND json_extract(safe_payload_json,'$.revision')=?",
        ).run(JSON.stringify(audit), content.id, audit.revision);
      });
      const result = await h.application.directorSourceRead(content.id);
      expect(result.state).toBe('binding_inconsistent');
      expect(result.batches.map((b) => b.state)).toEqual(['ready', 'binding_inconsistent']);
      expect(result.batches[1]!.scriptRevision).toBe(audit.revision);
    },
  );

  it('preserves the preview 9b source digest/spec identities, even when source bytes repeat in an append', async () => {
    const h = harness();
    const content = await seed(h);
    const text = source();
    const preview = await h.application.studioDirectorPreview({
      contentId: content.id,
      sourceText: text,
    });
    expect(preview.director.state).toBe('ready');
    if (preview.director.state !== 'ready') throw Error(preview.director.state);
    await commit(h, content, text);
    await commit(h, content, text, 'append');
    const result = await h.application.directorSourceRead(content.id);
    expect(result.state).toBe('ready');
    for (const batch of result.batches) {
      expect(batch.sidecar!.sourceDigest).toBe(preview.director.sourceDigest);
      expect(batch.specs.map((s) => s.shotSpecId)).toEqual(
        preview.director.shots.filter((s) => !s.implicit).map((s) => s.shotSpecId),
      );
    }
    expect(new Set(result.batches.flatMap((b) => b.specs.map((s) => s.shotId))).size).toBe(8);
    await expect(h.application.directorSourceRead('missing-content')).rejects.toMatchObject({
      code: 'STUDIO_CONTENT_NOT_FOUND',
    });
  });

  it('lists every shipped migration, fails unknown 043 controls, and adds no loopback/MCP surface', () => {
    expect(migrationOwners['041_studio_workflow_runs.sql']).toBe('M08');
    expect(migrationOwners['042_studio_director_sources.sql']).toBe('M09-I2');
    for (const stream of ['M09C', 'M09D', 'M09D-S2']) {
      expect(migrationOwnershipViolations(names, [stream])).toEqual([]);
      expect(migrationOwnershipViolations([...names, '043_unlisted.sql'], [stream])).toEqual([
        '043_unlisted.sql',
      ]);
      expect(migrationOwnershipViolations(['042_studio_director_sources.sql'], ['M09-I2'])).toEqual(
        ['042_studio_director_sources.sql'],
      );
    }
    expect(Object.keys(migrationOwners).sort()).toEqual(names);
    expect(loopbackOperations.some((name) => /directorSource/iu.test(name))).toBe(false);
    expect(MCP_TOOL_SPECS).toHaveLength(11);
    expect(MCP_TOOL_SPECS.some((tool) => /director/iu.test(tool.name))).toBe(false);
  });
});
