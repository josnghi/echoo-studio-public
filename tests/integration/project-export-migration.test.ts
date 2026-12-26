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

const migrations = path.resolve('packages', 'persistence', 'migrations');

describe('migration 030 project export corrections', () => {
  const cleanups: string[] = [];
  afterEach(() => {
    for (const root of cleanups.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  it('preserves every 029 export row and initializes destination identity from settings revision', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'echoo-export-030-'));
    cleanups.push(root);
    const through029 = path.join(root, 'migrations');
    mkdirSync(through029);
    for (const name of readdirSync(migrations)) {
      if (Number(name.slice(0, 3)) <= 29)
        copyFileSync(path.join(migrations, name), path.join(through029, name));
    }
    const databasePath = path.join(root, 'historical.sqlite');
    new SqliteStore(databasePath, undefined, { migrationsDirectory: through029 }).close();
    const historical = new DatabaseSync(databasePath);
    historical.exec(`
      INSERT INTO projects VALUES ('project_030', 1, 'Migration fixture', 't', 't');
      INSERT INTO workflow_definitions VALUES ('workflow_030', 'project_030', 1, 'hash', '{}', '{}', 't');
      INSERT INTO jobs (
        id, project_id, workflow_id, state, version, input_hash, input_snapshot_json,
        cost_estimate_json, fake_scenario, cancel_requested, progress, safe_error_json,
        created_at, updated_at
      ) VALUES ('job_030', 'project_030', 'workflow_030', 'succeeded', 0, 'hash', '{}', '{}',
                'success', 0, 100, NULL, 't', 't');
      INSERT INTO runs VALUES ('run_030', 'job_030', 1, NULL, 'succeeded', 't', 't');
      INSERT INTO node_runs VALUES ('node_030', 'run_030', 'generate', 'succeeded', 't', 't');
      INSERT INTO action_attempts (
        id, node_run_id, attempt_number, idempotency_key, state, side_effect_state,
        safe_error_json, created_at, finished_at
      ) VALUES ('attempt_030', 'node_030', 1, 'key_030', 'succeeded', 'completed', NULL, 't', 't');
      INSERT INTO assets (
        id, project_id, sha256, mime_type, size_bytes, origin, internal_relative_path,
        job_id, run_id, node_run_id, action_attempt_id, created_at, metadata_json
      ) VALUES ('asset_030', 'project_030', '${'a'.repeat(64)}', 'image/png', 1,
                'synthetic_fake', 'aa/file.png', 'job_030', 'run_030', 'node_030',
                'attempt_030', 't', '{}');
      INSERT INTO studio_project_storage (
        project_id, media_output_folder, auto_export_generated_media, revision, created_at, updated_at
      ) VALUES ('project_030', 'D:\\Output', 1, 7, 't', 't');
      INSERT INTO studio_media_exports (
        id, project_id, job_id, asset_id, target_kind, scene_order, generation_ordinal,
        shot_ordinal, candidate_ordinal, media_type, project_storage_revision,
        destination_folder, relative_path, expected_sha256, expected_size_bytes,
        status, safe_error_code, attempt_count, exported_at, created_at, updated_at
      ) VALUES ('export_030', 'project_030', 'job_030', 'asset_030', 'content_result', 99, 999,
                NULL, 99, 'image', 7, 'D:\\Output', 'Images\\old.png', '${'a'.repeat(64)}', 1,
                'failed', 'folder_unavailable', 3, NULL, 't', 't');
    `);
    historical.close();

    const upgraded = new SqliteStore(databasePath, undefined, { migrationsDirectory: migrations });
    expect(upgraded.migrationVersions()).toEqual(currentMigrationVersions);
    upgraded.close();
    const inspection = new DatabaseSync(databasePath);
    expect(
      inspection.prepare('SELECT * FROM studio_media_exports WHERE id = ?').get('export_030'),
    ).toMatchObject({
      id: 'export_030',
      project_storage_revision: 7,
      relative_path: 'Images\\old.png',
      attempt_count: 3,
    });
    expect(
      inspection
        .prepare(
          'SELECT revision, destination_revision FROM studio_project_storage WHERE project_id = ?',
        )
        .get('project_030'),
    ).toEqual({ revision: 7, destination_revision: 7 });
    expect(inspection.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    expect(
      inspection
        .prepare(
          "SELECT name FROM sqlite_schema WHERE type = 'index' AND name LIKE 'idx_studio_media_exports_%' ORDER BY name",
        )
        .all(),
    ).toHaveLength(2);
    inspection.close();
  });
});
