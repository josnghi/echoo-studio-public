import { copyFileSync, mkdirSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';
import { SqliteStore } from '../../packages/persistence/src/index';
import { commandFixture } from '../helpers/editor-commands';

it('upgrades 047 to 048 once and preserves existing project data and migration history', async () => {
  const h = await commandFixture();
  try {
    const prefix = path.join(h.dir, 'through047');
    mkdirSync(prefix);
    const root = path.resolve('packages/persistence/migrations');
    for (const file of readdirSync(root).filter(
      (file) => /^\d{3}_.+\.sql$/u.test(file) && Number(file.slice(0, 3)) <= 47,
    ))
      copyFileSync(path.join(root, file), path.join(prefix, file));
    const file = path.join(h.dir, 'old.sqlite');
    const old = new SqliteStore(file, undefined, { migrationsDirectory: prefix });
    const project = old.createProject('Preserved project', 'migration_fixture');
    old.close();
    const db = new DatabaseSync(file);
    const before = db.prepare('SELECT * FROM schema_migrations ORDER BY version').all();
    const upgraded = new SqliteStore(file);
    expect(upgraded.getProject(project.id)?.name).toBe('Preserved project');
    expect(upgraded.migrationVersions().filter((version) => version === 48)).toEqual([48]);
    upgraded.close();
    expect(
      db.prepare('SELECT * FROM schema_migrations WHERE version <=47 ORDER BY version').all(),
    ).toEqual(before);
    const applied = db.prepare('SELECT * FROM schema_migrations WHERE version=48').all();
    new SqliteStore(file).close();
    expect(db.prepare('SELECT * FROM schema_migrations WHERE version=48').all()).toEqual(applied);
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    db.close();
  } finally {
    h.close();
  }
});
