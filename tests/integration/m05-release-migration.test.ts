import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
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
const ALL_VERSIONS = [
  1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27,
  28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39,
];

/**
 * Migration `017` — the release ceiling — against a database that already exists at `016`.
 *
 * ENGINEERING_STANDARDS §6 asks every migration to prove three things about an existing database:
 * it upgrades in place, exactly once, keeping its rows, and does not re-apply on reopen. `017` is
 * the one migration in M05 that **rewrites an existing constraint** rather than only adding tables,
 * so the third property matters more than usual: it drops migration `014`'s two unique indexes and
 * replaces them with epoch-scoped ones. If it re-applied, the `DROP INDEX` would fail and the
 * database would be unopenable.
 */
describe('migration 017: releasing a live authorization', () => {
  const cleanups: Array<() => void> = [];
  afterEach(() => {
    for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  });

  function temporaryRoot(): string {
    const root = mkdtempSync(path.join(tmpdir(), 'echoo-m05-release-'));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    return root;
  }

  /** A migrations directory holding everything up to and including `016`, and nothing after. */
  function migrationsThrough016(root: string): string {
    const directory = path.join(root, 'migrations-through-016');
    mkdirSync(directory);
    for (const name of readdirSync(canonicalMigrations)) {
      const version = Number(name.slice(0, 3));
      if (Number.isInteger(version) && version <= 16) {
        copyFileSync(path.join(canonicalMigrations, name), path.join(directory, name));
      }
    }
    return directory;
  }

  it('upgrades a migration-016 database in place exactly once and preserves its rows', () => {
    const root = temporaryRoot();
    const databasePath = path.join(root, 'legacy.sqlite');

    const legacy = new SqliteStore(databasePath, undefined, {
      migrationsDirectory: migrationsThrough016(root),
    });
    expect(legacy.migrationVersions()).toEqual(ALL_VERSIONS.slice(0, 16));
    const project = legacy.createProject('Pre-release project', 'corr_legacy');
    legacy.close();

    const upgraded = new SqliteStore(databasePath, undefined, {
      migrationsDirectory: canonicalMigrations,
    });
    expect(upgraded.migrationVersions()).toEqual(currentMigrationVersions);
    expect(
      upgraded.getProject(project.id),
      'rows written before the upgrade must survive it',
    ).toEqual(project);
    expect(upgraded.migrationVersions().filter((version) => version === 17)).toHaveLength(1);
    upgraded.close();

    const reopened = new SqliteStore(databasePath, undefined, {
      migrationsDirectory: canonicalMigrations,
    });
    cleanups.push(() => reopened.close());
    expect(reopened.migrationVersions(), 'reopening must not re-run the index rewrite').toEqual(
      currentMigrationVersions,
    );
    expect(reopened.getProject(project.id)).toEqual(project);
  });

  /**
   * Every authorization that existed before this migration is epoch `0`, and that is a true
   * statement rather than a sentinel: no release existed, so none of them can be anything else.
   */
  it('backfills existing authorizations to epoch 0 and keeps 014 rows intact', () => {
    const root = temporaryRoot();
    const databasePath = path.join(root, 'legacy.sqlite');
    const legacy = new SqliteStore(databasePath, undefined, {
      migrationsDirectory: migrationsThrough016(root),
    });
    legacy.close();

    const inspection = new DatabaseSync(databasePath);
    inspection.exec('PRAGMA foreign_keys = OFF');
    inspection.exec(
      `INSERT INTO live_job_authorizations (
         job_id, script_id, script_revision, profile_id, profile_revision, reference_fingerprint,
         scene_count, burn_subtitles, preflight_report_id, approval_request_id, approval_revision,
         approval_snapshot_digest, presence_proof_id, created_at
       ) VALUES ('job_legacy', 's', 1, 'p', 1, 'f', 1, 0, 'r', 'a', 1, 'd', 'proof', '2026-01-01T00:00:00.000Z')`,
    );
    inspection.close();

    const upgraded = new SqliteStore(databasePath, undefined, {
      migrationsDirectory: canonicalMigrations,
    });
    cleanups.push(() => upgraded.close());
    const reader = new DatabaseSync(databasePath, { readOnly: true });
    const row = reader
      .prepare('SELECT authorization_epoch AS epoch FROM live_job_authorizations WHERE job_id = ?')
      .get('job_legacy') as { epoch: number } | undefined;
    expect(row?.epoch).toBe(0);
    reader.close();
  });

  /**
   * With no release row the ceiling is byte-identical to migration `014`'s.
   *
   * The negative control that matters most: the epoch mechanism must not have loosened anything on
   * its own. A second authorization for the same approval, at the same epoch, is still refused by
   * the database — not by a caller that remembered to check.
   */
  it('still refuses a second authorization for the same approval at epoch 0', () => {
    const root = temporaryRoot();
    const store = new SqliteStore(path.join(root, 'echoo.sqlite'), undefined, {
      migrationsDirectory: canonicalMigrations,
    });
    cleanups.push(() => store.close());
    const databasePath = path.join(root, 'echoo.sqlite');
    store.close();
    cleanups.pop();

    const database = new DatabaseSync(databasePath);
    cleanups.push(() => database.close());
    // A direct database probe of the ceiling itself. Foreign keys are off so the probe does not
    // have to fabricate a whole job, script, profile, approval, and proof to reach the constraint
    // under test — the unique indexes and the epoch trigger are what this asserts.
    database.exec('PRAGMA foreign_keys = OFF');
    const insert = (jobId: string, epoch: number) =>
      database.exec(
        `INSERT INTO live_job_authorizations (
           job_id, script_id, script_revision, profile_id, profile_revision, reference_fingerprint,
           scene_count, burn_subtitles, preflight_report_id, approval_request_id, approval_revision,
           approval_snapshot_digest, presence_proof_id, created_at, authorization_epoch
         ) VALUES ('${jobId}', 's', 1, 'p', 1, 'f', 1, 0, 'r', 'approval_one', 1, 'd', 'proof_one',
                   '2026-01-01T00:00:00.000Z', ${String(epoch)})`,
      );

    insert('job_one', 0);
    expect(() => insert('job_two', 0)).toThrow(/UNIQUE/u);
    // And an epoch nobody released is refused by its own named trigger, not by the unique index.
    expect(() => insert('job_three', 1)).toThrow(/LIVE_AUTHORIZATION_EPOCH_UNRELEASED/u);
  });

  /** The release row itself is append-only, exactly like the authorization it releases. */
  it('refuses to update or delete a release row', () => {
    const root = temporaryRoot();
    const databasePath = path.join(root, 'echoo.sqlite');
    const store = new SqliteStore(databasePath, undefined, {
      migrationsDirectory: canonicalMigrations,
    });
    store.close();

    const database = new DatabaseSync(databasePath);
    cleanups.push(() => database.close());
    database.exec('PRAGMA foreign_keys = OFF');
    database.exec(
      `INSERT INTO live_job_authorizations (
         job_id, script_id, script_revision, profile_id, profile_revision, reference_fingerprint,
         scene_count, burn_subtitles, preflight_report_id, approval_request_id, approval_revision,
         approval_snapshot_digest, presence_proof_id, created_at, authorization_epoch
       ) VALUES ('job_released', 's', 1, 'p', 1, 'f', 1, 0, 'r', 'approval_one', 1, 'd', 'proof_one',
                 '2026-01-01T00:00:00.000Z', 0)`,
    );
    database.exec(
      `INSERT INTO live_authorization_releases (
         id, released_job_id, approval_request_id, presence_proof_id, release_epoch, evidence_json,
         released_by, released_at
       ) VALUES ('release_one', 'job_released', 'approval_one', 'proof_one', 1, '{}', 'studio',
                 '2026-01-01T00:00:01.000Z')`,
    );

    expect(() =>
      database.exec(
        "UPDATE live_authorization_releases SET release_epoch = 2 WHERE id = 'release_one'",
      ),
    ).toThrow(/LIVE_AUTHORIZATION_RELEASES_APPEND_ONLY/u);
    expect(() =>
      database.exec("DELETE FROM live_authorization_releases WHERE id = 'release_one'"),
    ).toThrow(/LIVE_AUTHORIZATION_RELEASES_APPEND_ONLY/u);

    // A release must describe a real authorization at the epoch below it, so a release row cannot be
    // conjured for an approval nothing ever bound.
    expect(() =>
      database.exec(
        `INSERT INTO live_authorization_releases (
           id, released_job_id, approval_request_id, presence_proof_id, release_epoch, evidence_json,
           released_by, released_at
         ) VALUES ('release_two', 'job_released', 'approval_other', 'proof_other', 1, '{}', 'studio',
                   '2026-01-01T00:00:02.000Z')`,
      ),
    ).toThrow(/LIVE_RELEASE_AUTHORIZATION_MISMATCH/u);

    // Positive control: the epoch the first release opened is now admissible.
    database.exec(
      `INSERT INTO live_job_authorizations (
         job_id, script_id, script_revision, profile_id, profile_revision, reference_fingerprint,
         scene_count, burn_subtitles, preflight_report_id, approval_request_id, approval_revision,
         approval_snapshot_digest, presence_proof_id, created_at, authorization_epoch
       ) VALUES ('job_replacement', 's', 1, 'p', 1, 'f', 1, 0, 'r', 'approval_one', 1, 'd',
                 'proof_one', '2026-01-01T00:00:03.000Z', 1)`,
    );
    const total = database
      .prepare('SELECT COUNT(*) AS total FROM live_job_authorizations')
      .get() as { total: number };
    expect(total.total).toBe(2);
  });
});
