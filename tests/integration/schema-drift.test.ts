import { readdirSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { SqliteStore } from '../../packages/persistence/src/index';

// Current-head checks follow the shipped SQL files; historical prefix checks stay fixed.
const currentMigrationVersions = readdirSync(
  path.resolve(__dirname, '../../packages/persistence/migrations'),
)
  .filter((name) => /^\d{3}_.+\.sql$/u.test(name))
  .map((name) => Number(name.slice(0, 3)))
  .sort((a, b) => a - b);

const repositoryRoot = path.resolve(__dirname, '..', '..');
const canonicalMigrations = path.join(repositoryRoot, 'packages', 'persistence', 'migrations');
const driftFixture = path.join(
  repositoryRoot,
  'tests',
  'fixtures',
  'schema-drift',
  'product-owner-v22.sql',
);

/**
 * M06-1d. The failure that 434 passing tests could not see.
 *
 * **Do not replace any of this with a database built from today's migration files.** That is exactly
 * what `m06-studio-state.test.ts` already does, it passes, and it is why nobody noticed that the
 * Product Owner's Studio would not start. A database built from today's files has today's
 * `media_operations`, so migration 016's trigger is valid in it and migration 023's rename succeeds.
 * The only thing that can fail the way reality failed is a database whose earlier migrations were
 * applied from an **older revision of those same files**, which is what the fixture here is.
 *
 * The fixture is a dumped schema rather than a git revision because no git revision can produce it:
 * the edit predates the file's first commit. See the fixture's own header.
 */
describe('a database whose earlier migrations were applied from older sources', () => {
  const cleanups: Array<() => void> = [];
  afterEach(() => {
    for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  });

  function temporaryRoot(): string {
    const root = mkdtempSync(path.join(tmpdir(), 'echoo-drift-'));
    // Tolerant because Windows can hold a WAL handle briefly after close; a temporary directory that
    // outlives the run is untidy, and failing the test for it would be a false negative.
    cleanups.push(() => {
      try {
        rmSync(root, { recursive: true, force: true });
      } catch {
        /* the operating system still had the file; the directory is temporary either way */
      }
    });
    return root;
  }

  /** The Product Owner's measured schema, optionally with the rows his database actually held. */
  function driftedDatabase(rows = true): string {
    const file = path.join(temporaryRoot(), 'echoo-studio.sqlite');
    const database = new DatabaseSync(file);
    database.exec(readFileSync(driftFixture, 'utf8'));
    if (rows) {
      database.exec(
        `INSERT INTO projects (id, contract_version, name, created_at, updated_at)
         VALUES ('project_po', 1, 'Xưởng Tiểu Hoa', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
      );
    }
    database.close();
    return file;
  }

  function schemaOf(file: string, name: string): string {
    const database = new DatabaseSync(file);
    const row = database.prepare('SELECT sql FROM sqlite_master WHERE name = ?').get(name) as
      { sql: string } | undefined;
    database.close();
    return row?.sql ?? '';
  }

  it('reproduces the failure: migration 023 cannot rename against the drifted schema', () => {
    // The negative control for the whole task. Applied directly, with no repair in front of it,
    // migration 023 fails on this database with SQLite's own sentence naming the trigger.
    const file = driftedDatabase();
    const database = new DatabaseSync(file);
    let refusal = '';
    try {
      database.exec(
        readFileSync(
          path.join(canonicalMigrations, '023_generation_intent_media_shape.sql'),
          'utf8',
        ),
      );
    } catch (error) {
      refusal = error instanceof Error ? error.message : String(error);
    }
    database.close();
    expect(refusal).toContain('media_operations_provider_execution_match_insert');
    expect(refusal).toContain('no such column: NEW.provider_execution_id');
  });

  it('opens that database, repairs it, and reaches head with its rows intact', () => {
    const file = driftedDatabase();
    expect(schemaOf(file, 'media_operations')).not.toContain('provider_execution_id');

    const store = new SqliteStore(file);
    expect(store.migrationVersions()).toEqual(currentMigrationVersions);
    expect(store.listProjects().map((project) => project.name)).toEqual(['Xưởng Tiểu Hoa']);
    store.close();

    // All three measured differences are gone, not only the one that blocked. `artifact_links`
    // becomes the quoted spelling because that is what today's migration 015 leaves behind when it
    // renames `assets`; the drifted database had the unquoted one.
    expect(schemaOf(file, 'media_operations')).toContain('provider_execution_id');
    expect(schemaOf(file, 'assets')).not.toContain('UNIQUE (action_attempt_id, sha256)');
    expect(schemaOf(file, 'artifact_links')).toContain('REFERENCES "assets"(id)');
  });

  it('applies migration 023 to the repaired database, rename and all', () => {
    // Paired directly with the reproduction above: the same migration, the same database, with the
    // repair in front of it. This is the control §2c asks for, stated as the thing that failed.
    const file = driftedDatabase(false);
    new SqliteStore(file).close();
    const database = new DatabaseSync(file);
    const applied = database
      .prepare('SELECT name FROM schema_migrations WHERE version IN (23, 24, 25) ORDER BY version')
      .all() as Array<{ name: string }>;
    const intents = (
      database.prepare("SELECT sql FROM sqlite_master WHERE name = 'generation_intents'").get() as {
        sql: string;
      }
    ).sql;
    database.close();
    expect(applied.map((row) => row.name)).toEqual([
      '023_generation_intent_media_shape',
      '024_presence_sessions_and_policy',
      '025_storyboard_frame_choice',
    ]);
    // The rebuild 023 performs, observed on the object it rebuilt.
    expect(intents).toContain("media_type = 'image' AND resolution IS NULL AND duration IS NULL");
  });

  it('ends with exactly the schema a database built from the same sources has', () => {
    const repaired = driftedDatabase(false);
    new SqliteStore(repaired).close();
    const fresh = path.join(temporaryRoot(), 'echoo-studio.sqlite');
    new SqliteStore(fresh).close();

    const objects = (file: string): Array<[string, string | null]> => {
      const database = new DatabaseSync(file);
      const rows = database
        .prepare("SELECT name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY name")
        .all() as Array<{ name: string; sql: string | null }>;
      database.close();
      return rows.map((row) => [row.name, row.sql]);
    };
    // Object by object, statement text included, which is what makes this a claim about constraints
    // and defaults rather than only about columns.
    expect(objects(repaired)).toEqual(objects(fresh));
  });

  it('records what it repaired, and repairs nothing on the second open', () => {
    const file = driftedDatabase();
    new SqliteStore(file).close();
    const database = new DatabaseSync(file);
    const first = database
      .prepare('SELECT object_type, object_name, action FROM schema_reconciliations ORDER BY id')
      .all() as Array<{ object_type: string; object_name: string; action: string }>;
    database.close();
    expect(first.map((row) => row.object_name).sort()).toEqual([
      'artifact_links',
      'assets',
      'media_operations',
    ]);
    expect(new Set(first.map((row) => row.action))).toEqual(new Set(['rebuilt']));

    new SqliteStore(file).close();
    const reopened = new DatabaseSync(file);
    const second = (
      reopened.prepare('SELECT COUNT(*) AS total FROM schema_reconciliations').get() as {
        total: number;
      }
    ).total;
    reopened.close();
    expect(second, 'a repaired database must not be repaired again').toBe(first.length);
  });

  it('is a no-op on a correct database, which records no reconciliation at all', () => {
    // The positive control beside the repair: a database built from today's files differs in
    // nothing, so nothing is written and nothing is touched.
    const file = path.join(temporaryRoot(), 'echoo-studio.sqlite');
    new SqliteStore(file).close();
    new SqliteStore(file).close();
    const database = new DatabaseSync(file);
    const reconciliations = (
      database.prepare('SELECT COUNT(*) AS total FROM schema_reconciliations').get() as {
        total: number;
      }
    ).total;
    const hashed = (
      database
        .prepare('SELECT COUNT(*) AS total FROM schema_migrations WHERE content_sha256 IS NOT NULL')
        .get() as { total: number }
    ).total;
    database.close();
    expect(reconciliations).toBe(0);
    expect(hashed, 'every migration this runner applied records what it applied').toBe(
      currentMigrationVersions.length,
    );
  });

  it('refuses rather than rebuilding a table that holds rows it cannot carry', () => {
    // `media_operations` is empty in practice. "Expected empty" is not "verified empty", and the
    // repair must not be the thing that makes the assumption true.
    const file = driftedDatabase(false);
    const database = new DatabaseSync(file);
    // Two things have to be worked around to construct this state, and both are worth stating.
    // Foreign keys are off because the point of the row is its existence, not its lineage. And the
    // very trigger that blocks migration 023 also makes the drifted table unwritable — its WHEN
    // clause names a column the table does not have — so it is dropped for the insert and put back
    // afterwards. That is a fact about the drifted database worth recording: `media_operations`
    // there is not merely empty, it cannot be filled.
    database.exec('PRAGMA foreign_keys = OFF');
    const triggers = database
      .prepare(
        "SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'media_operations'",
      )
      .all() as Array<{ name: string; sql: string }>;
    for (const item of triggers) database.exec(`DROP TRIGGER "${item.name}"`);
    database.exec(
      `INSERT INTO media_operations (id, source_generation_job_id, source_provider_result_id,
                                     source_asset_id, operation, authorized_credit_budget,
                                     result_asset_id, created_at)
       VALUES ('mo_r', 'job_r', 'pr_r', 'asset_r', 'upscale', 0, NULL, '2026-01-01T00:00:00.000Z')`,
    );
    for (const item of triggers) database.exec(item.sql);
    database.close();

    expect(() => new SqliteStore(file)).toThrow(/media_operations.*1 row/su);
    // Nothing was destroyed on the way to refusing.
    const after = new DatabaseSync(file);
    expect(
      (after.prepare('SELECT COUNT(*) AS total FROM media_operations').get() as { total: number })
        .total,
    ).toBe(1);
    after.close();
  });

  it('refuses to start when an applied migration no longer matches its source, and names it', () => {
    const file = path.join(temporaryRoot(), 'echoo-studio.sqlite');
    new SqliteStore(file).close();
    const database = new DatabaseSync(file);
    database
      .prepare('UPDATE schema_migrations SET content_sha256 = ? WHERE version = ?')
      .run('0'.repeat(64), 18);
    database.close();
    expect(() => new SqliteStore(file)).toThrow(/018_batch_candidates/u);
  });

  it('names an unknown applied migration as unknown rather than backfilling a hash for it', () => {
    // Two rules in one: a missing hash is never written from today's file, because that would record
    // a claim about what was applied that nobody can support; and where a refusal happens, the
    // unknown ones are named as unknown beside the changed one.
    const file = driftedDatabase(false);
    new SqliteStore(file).close();
    const database = new DatabaseSync(file);
    const backfilled = (
      database
        .prepare('SELECT COUNT(*) AS total FROM schema_migrations WHERE content_sha256 IS NOT NULL')
        .get() as { total: number }
    ).total;
    database.close();
    // Only 023 through the current head were applied by this runner; 001-022 stay unknown for ever.
    expect(backfilled).toBe(currentMigrationVersions.filter((version) => version > 22).length);
  });

  it('names the offending trigger when the schema cannot be re-parsed at all', () => {
    // The backstop for 2c, independent of the repair: if a schema still cannot survive a rename,
    // the refusal carries SQLite's own sentence naming the trigger instead of surfacing as a
    // mid-migration rollback that explains nothing.
    const file = path.join(temporaryRoot(), 'echoo-studio.sqlite');
    new SqliteStore(file).close();
    const database = new DatabaseSync(file);
    database.exec(`
      CREATE TABLE echoo_probe_target (id TEXT PRIMARY KEY);
      CREATE TRIGGER echoo_probe_broken BEFORE INSERT ON echoo_probe_target
      WHEN NEW.column_that_does_not_exist IS NOT NULL
      BEGIN SELECT RAISE(ABORT, 'never'); END;
    `);
    // Make one migration pending again so the probe has a reason to run.
    // The newest migration, whichever it is: the probe only runs when something is pending.
    database
      .prepare(
        'DELETE FROM schema_migrations WHERE version = (SELECT MAX(version) FROM schema_migrations)',
      )
      .run();
    database.close();
    expect(() => new SqliteStore(file)).toThrow(/echoo_probe_broken/u);
  });

  it('has no trigger whose WHEN clause survives CREATE TRIGGER unvalidated and is wrong', () => {
    // The audit §2c asks for, kept as a test rather than as a note. Ten triggers in this project
    // reference NEW. or OLD. inside a WHEN clause, which SQLite does not validate until it re-parses
    // the schema. Building the whole schema and then forcing a re-parse validates all of them at
    // once, so a new one that names a column that does not exist fails here rather than on somebody's
    // machine months later.
    const file = path.join(temporaryRoot(), 'echoo-studio.sqlite');
    new SqliteStore(file).close();
    const database = new DatabaseSync(file);
    expect(() => {
      database.exec('CREATE TABLE echoo_reparse_probe (id INTEGER PRIMARY KEY)');
      database.exec('ALTER TABLE echoo_reparse_probe RENAME TO echoo_reparse_probe_renamed');
    }).not.toThrow();
    database.close();
  });

  it('keeps the fixture faithful to the drift it claims to reproduce', () => {
    // A fixture that quietly stopped differing would make every test above pass for the wrong
    // reason. This is the positive control for the fixture itself.
    const fixture = readFileSync(driftFixture, 'utf8');
    expect(fixture).toContain('UNIQUE (action_attempt_id, sha256)');
    expect(fixture).toContain('REFERENCES "assets"(id)');
    const mediaOperations =
      /CREATE TABLE media_operations \([\s\S]*?\n\);/u.exec(fixture)?.[0] ?? '';
    expect(mediaOperations).not.toBe('');
    expect(mediaOperations).not.toContain('provider_execution_id');
  });
});

describe('a migration file edited after a database applied it', () => {
  const cleanups: Array<() => void> = [];
  afterEach(() => {
    for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  });

  it('is detected by content, not by name, and the name check still works on its own', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'echoo-edited-'));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    const migrations = path.join(root, 'migrations');
    const file = path.join(root, 'echoo-studio.sqlite');
    // A one-migration source tree, so the edit under test is unambiguous.
    mkdirSync(migrations, { recursive: true });
    writeFileSync(
      path.join(migrations, '001_initial.sql'),
      'CREATE TABLE only_table (id TEXT PRIMARY KEY);\n',
      'utf8',
    );
    new SqliteStore(file, undefined, { migrationsDirectory: migrations }).close();

    // The same name, different content. The old runner compared only the name and saw nothing.
    writeFileSync(
      path.join(migrations, '001_initial.sql'),
      'CREATE TABLE only_table (id TEXT PRIMARY KEY, extra TEXT);\n',
      'utf8',
    );
    expect(() => new SqliteStore(file, undefined, { migrationsDirectory: migrations })).toThrow(
      /001_initial/u,
    );

    // The positive control: restore the exact bytes and it opens again.
    writeFileSync(
      path.join(migrations, '001_initial.sql'),
      'CREATE TABLE only_table (id TEXT PRIMARY KEY);\n',
      'utf8',
    );
    const reopened = new SqliteStore(file, undefined, { migrationsDirectory: migrations });
    expect(reopened.migrationVersions()).toEqual([1]);
    reopened.close();
  });
});
