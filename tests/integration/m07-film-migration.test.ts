import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it } from 'vitest';
import { filmEditorFixture } from '../helpers/film-editor';
import { emptyEditorDocument } from '../helpers/editor';

// Current-head checks follow the shipped SQL files; historical prefix checks stay fixed.
const currentMigrationVersions = readdirSync(
  path.resolve(__dirname, '../../packages/persistence/migrations'),
)
  .filter((name) => /^\d{3}_.+\.sql$/u.test(name))
  .map((name) => Number(name.slice(0, 3)))
  .sort((a, b) => a - b);

it('upgrades populated 038 including a legacy flat Film to 039 exactly once without rewriting rows', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'echoo-film-upgrade-')),
    prefix = path.join(dir, '038');
  mkdirSync(prefix);
  for (const file of readdirSync('packages/persistence/migrations').filter(
    (f) => Number(f.slice(0, 3)) <= 38,
  ))
    copyFileSync(path.resolve('packages/persistence/migrations', file), path.join(prefix, file));
  const f = await filmEditorFixture({ migrationsDirectory: prefix });
  try {
    const p = f.scene('before');
    f.activate(p);
    f.h.store.editorCreate(
      {
        ...f.h.base,
        kind: 'owner',
        id: 'legacy_film_owner',
        commandId: 'legacy_film_owner',
        workspaceId: 'workspace',
        contentId: f.h.content.id,
        scope: 'film',
        sceneOrder: null,
        shotId: null,
      },
      'corr',
    );
    f.h.store.editorCreate(
      {
        ...f.h.base,
        kind: 'assembly',
        id: 'legacy_film',
        commandId: 'legacy_film',
        ownerId: 'legacy_film_owner',
        expectedOwnerRevision: 1,
        title: 'Legacy',
      },
      'corr',
    );
    f.h.store.editorCreate(
      {
        ...f.h.base,
        kind: 'timeline',
        id: 'legacy_timeline',
        commandId: 'legacy_timeline',
        assemblyId: 'legacy_film',
        expectedAssemblyRevision: 1,
        document: emptyEditorDocument(),
      },
      'corr',
    );
    const before = f.h.db
      .prepare('SELECT * FROM studio_timeline_revisions ORDER BY timeline_id,revision')
      .all();
    expect(f.h.store.migrationVersions().at(-1)).toBe(38);
    f.h.reopen({ migrationsDirectory: path.resolve('packages/persistence/migrations') });
    expect(f.h.store.migrationVersions().at(-1)).toBe(currentMigrationVersions.at(-1));
    expect(
      f.h.db.prepare('SELECT * FROM studio_timeline_revisions ORDER BY timeline_id,revision').all(),
    ).toEqual(before);
    expect(
      f.h.store.editorRead({ kind: 'timeline', id: 'legacy_timeline' })!.data.document,
    ).toEqual(emptyEditorDocument());
    expect(f.h.store.editorLibrary(f.h.content.id).filmAssemblies).toEqual([
      expect.objectContaining({ assemblyId: 'legacy_film', legacyFlat: true }),
    ]);
    const film = f.create();
    expect(f.doc(film.timelineId).refs[0]!.pin).toEqual(p);
    f.invariant(film.timelineId);
    f.h.reopen({ migrationsDirectory: path.resolve('packages/persistence/migrations') });
    expect(f.h.store.migrationVersions().filter((v) => v === 39)).toEqual([39]);
    expect(f.h.db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  } finally {
    f.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
