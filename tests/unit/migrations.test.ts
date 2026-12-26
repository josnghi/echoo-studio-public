import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { PersistenceError, SqliteStore } from '../../packages/persistence/src/index';

describe('ordered SQLite migration runner', () => {
  const roots: string[] = [];
  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  function fixture(files: Record<string, string>) {
    const root = mkdtempSync(path.join(tmpdir(), 'echoo-migrations-'));
    roots.push(root);
    const migrationsDirectory = path.join(root, 'migrations');
    const databasePath = path.join(root, 'fixture.sqlite');
    writeFileSync(path.join(root, '.keep'), '', 'utf8');
    mkdirSync(migrationsDirectory);
    for (const [name, sql] of Object.entries(files)) {
      writeFileSync(path.join(migrationsDirectory, name), sql, 'utf8');
    }
    return { root, migrationsDirectory, databasePath };
  }

  it('sorts numeric versions and applies every unapplied migration once', () => {
    const holder = fixture({
      '002_second.sql': 'CREATE TABLE second_marker (id INTEGER PRIMARY KEY);',
      '001_first.sql': 'CREATE TABLE first_marker (id INTEGER PRIMARY KEY);',
      '003_third.sql': 'CREATE TABLE third_marker (id INTEGER PRIMARY KEY);',
    });
    const store = new SqliteStore(holder.databasePath, undefined, {
      migrationsDirectory: holder.migrationsDirectory,
    });
    expect(store.migrationVersions()).toEqual([1, 2, 3]);
    store.close();
    const reopened = new SqliteStore(holder.databasePath, undefined, {
      migrationsDirectory: holder.migrationsDirectory,
    });
    expect(reopened.migrationVersions()).toEqual([1, 2, 3]);
    reopened.close();
  });

  it.each([
    [{ '001_first.sql': '', '001_duplicate.sql': '' }, 'MIGRATION_VERSION_DUPLICATE'],
    [{ '001_first.sql': '', '003_gap.sql': '' }, 'MIGRATION_VERSION_GAP'],
    [{ 'bad.sql': '' }, 'MIGRATION_NAME_INVALID'],
    [{ '01_short.sql': '' }, 'MIGRATION_VERSION_INVALID'],
  ] as const)('rejects invalid migration sources', (files, expectedCode) => {
    const holder = fixture(files);
    try {
      new SqliteStore(holder.databasePath, undefined, {
        migrationsDirectory: holder.migrationsDirectory,
      });
      throw new Error('Expected migration source rejection');
    } catch (error) {
      expect(error).toBeInstanceOf(PersistenceError);
      expect((error as PersistenceError).code).toBe(expectedCode);
    }
  });

  it('rolls back a failed migration before recording its version', () => {
    const holder = fixture({
      '001_first.sql': 'CREATE TABLE first_marker (id INTEGER PRIMARY KEY);',
    });
    const first = new SqliteStore(holder.databasePath, undefined, {
      migrationsDirectory: holder.migrationsDirectory,
    });
    first.close();
    writeFileSync(
      path.join(holder.migrationsDirectory, '002_broken.sql'),
      'CREATE TABLE must_rollback (id INTEGER); THIS IS NOT SQL;',
      'utf8',
    );
    expect(
      () =>
        new SqliteStore(holder.databasePath, undefined, {
          migrationsDirectory: holder.migrationsDirectory,
        }),
    ).toThrow();
    const inspection = new DatabaseSync(holder.databasePath);
    const migration = inspection
      .prepare('SELECT version FROM schema_migrations ORDER BY version')
      .all() as Array<{ version: number }>;
    const table = inspection
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'must_rollback'")
      .get();
    expect(migration.map((row) => row.version)).toEqual([1]);
    expect(table).toBeUndefined();
    inspection.close();
  });

  it('rejects an applied migration whose source disappears', () => {
    const holder = fixture({
      '001_first.sql': 'CREATE TABLE first_marker (id INTEGER PRIMARY KEY);',
      '002_second.sql': 'CREATE TABLE second_marker (id INTEGER PRIMARY KEY);',
    });
    const store = new SqliteStore(holder.databasePath, undefined, {
      migrationsDirectory: holder.migrationsDirectory,
    });
    store.close();
    unlinkSync(path.join(holder.migrationsDirectory, '002_second.sql'));
    expect(
      () =>
        new SqliteStore(holder.databasePath, undefined, {
          migrationsDirectory: holder.migrationsDirectory,
        }),
    ).toThrow(expect.objectContaining({ code: 'MIGRATION_SOURCE_MISSING' }));
  });

  it('rejects a source name that conflicts with applied migration history', () => {
    const holder = fixture({
      '001_first.sql': 'CREATE TABLE first_marker (id INTEGER PRIMARY KEY);',
    });
    const store = new SqliteStore(holder.databasePath, undefined, {
      migrationsDirectory: holder.migrationsDirectory,
    });
    store.close();
    unlinkSync(path.join(holder.migrationsDirectory, '001_first.sql'));
    writeFileSync(
      path.join(holder.migrationsDirectory, '001_replaced.sql'),
      'CREATE TABLE replacement_marker (id INTEGER PRIMARY KEY);',
      'utf8',
    );
    expect(
      () =>
        new SqliteStore(holder.databasePath, undefined, {
          migrationsDirectory: holder.migrationsDirectory,
        }),
    ).toThrow(expect.objectContaining({ code: 'MIGRATION_STATE_CONFLICT' }));
  });
});
