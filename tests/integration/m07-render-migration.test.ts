import { copyFileSync, mkdirSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { SqliteStore } from '../../packages/persistence/src/index';
import { commandFixture, coreDocument, setupOperations } from '../helpers/editor-commands';
import { StudioEditorService } from '../../packages/application/src/studio-editor';
import { toolchainFixture, outputFixture } from '../helpers/editor-render';
import { editorFixtureDigest } from '../helpers/editor';

// Current-head checks follow the shipped SQL files; historical prefix checks stay fixed.
const currentMigrationVersions = readdirSync(
  path.resolve(__dirname, '../../packages/persistence/migrations'),
)
  .filter((name) => /^\d{3}_.+\.sql$/u.test(name))
  .map((name) => Number(name.slice(0, 3)))
  .sort((a, b) => a - b);

describe('M07 migration 038 integrity', () => {
  it('upgrades a real 037 database exactly once, preserving all rows and FK consistency', async () => {
    const h = await commandFixture();
    try {
      const oldMigrations = path.join(h.dir, 'migrations-037');
      mkdirSync(oldMigrations);
      const root = path.resolve('packages/persistence/migrations');
      for (const file of readdirSync(root).filter((f) => Number(f.slice(0, 3)) <= 37))
        copyFileSync(path.join(root, file), path.join(oldMigrations, file));
      const file = path.join(h.dir, 'old.sqlite');
      const old = new SqliteStore(file, undefined, { migrationsDirectory: oldMigrations });
      const project = old.createProject('preserved', 'migration_fixture');
      old.close();
      const next = new SqliteStore(file);
      expect(next.migrationVersions().at(-1)).toBe(currentMigrationVersions.at(-1));
      expect(next.getProject(project.id)?.name).toBe('preserved');
      next.close();
      const reopened = new SqliteStore(file);
      expect(reopened.migrationVersions().filter((v) => v === 38)).toEqual([38]);
      reopened.close();
      const db = new DatabaseSync(file);
      try {
        expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
        const tables = db
          .prepare(
            "SELECT name,strict FROM pragma_table_list WHERE name LIKE 'studio_render_%' OR name IN ('studio_derived_assets','studio_derived_asset_sources','studio_transition_verifications')",
          )
          .all();
        expect(tables).toHaveLength(10);
        expect(tables.every((t) => t.strict === 1)).toBe(true);
      } finally {
        db.close();
      }
    } finally {
      h.close();
    }
  });
  it('pins sources and rejects invalid enums, duplicate logical jobs, bad lineage and mutations', async () => {
    const h = await commandFixture();
    try {
      h.command(setupOperations(coreDocument(1)));
      const head = h.head(),
        snapshot = head.data.snapshot as Record<string, unknown>;
      const built = new StudioEditorService(h.store).buildRenderSpec(
        {
          assemblyId: 'assembly',
          assemblyRevision: Number(snapshot.assembly_revision),
          timelineId: 'timeline',
          timelineRevision: head.revision,
        },
        toolchainFixture,
        outputFixture,
        editorFixtureDigest,
      );
      const s = built.spec;
      const values = [
        built.digest,
        s.projectId,
        s.workspaceId,
        s.ownerId,
        s.contentId,
        s.assemblyId,
        s.assemblyRevision,
        s.timelineId,
        s.timelineRevision,
        'muxed',
        JSON.stringify(s),
        '2026-10-23',
      ];
      // Named columns avoid coupling the independent fixture to accidental SQL column order.
      const specInsert = h.db.prepare(
        'INSERT INTO studio_render_specs(spec_digest,project_id,workspace_id,owner_id,content_id,assembly_id,assembly_revision,timeline_id,timeline_revision,output_role,spec_json,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
      );
      expect(() => specInsert.run(...values.slice(0, 9), 'bad', ...values.slice(10))).toThrow(
        /CHECK/u,
      );
      specInsert.run(...values);
      expect(() =>
        h.run(
          'UPDATE studio_render_specs SET created_at=? WHERE spec_digest=?',
          'changed',
          built.digest,
        ),
      ).toThrow(/immutable render spec/u);
      const job = (id: string, purpose: string) =>
        h.run(
          "INSERT INTO studio_render_jobs(id,project_id,spec_digest,owner_id,purpose,export_name,state,revision,created_at,updated_at) VALUES (?,?,?,?,?,'fixture.mp4','queued',1,'now','now')",
          id,
          s.projectId,
          built.digest,
          s.ownerId,
          purpose,
        );
      expect(() => job('bad', 'invalid')).toThrow(/CHECK/u);
      job('job', 'final');
      expect(() => job('duplicate', 'final')).toThrow(/UNIQUE/u);
      job('part', 'part');
      job('preview', 'preview');
      const pin = s.sources[0]!;
      h.run(
        'INSERT INTO studio_render_spec_sources VALUES (?,?,?,?,?,?,?,?,?,?)',
        built.digest,
        pin.clipId,
        s.timelineId,
        s.timelineRevision,
        pin.segmentId,
        pin.segmentRevision,
        pin.sourceId,
        pin.sourceKind,
        pin.sha256,
        JSON.stringify(pin),
      );
      expect(() => h.run('DELETE FROM studio_render_spec_sources')).toThrow(
        /immutable render source/u,
      );
      const asset = (id: string, jobId: string, role: string) =>
        h.run(
          'INSERT INTO studio_derived_assets VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
          id,
          jobId,
          built.digest,
          s.workspaceId,
          s.ownerId,
          s.projectId,
          s.contentId,
          role,
          role === 'audio_bed' ? 'audio/wav' : 'video/mp4',
          editorFixtureDigest,
          100,
          'aa/file.mp4',
          'now',
        );
      expect(() => asset('invalid', 'job', 'unknown')).toThrow(/CHECK/u);
      asset('derived', 'job', 'muxed');
      expect(() => asset('duplicate', 'job', 'muxed')).toThrow(/UNIQUE/u);
      asset('part_asset', 'part', 'audio_bed');
      expect(() =>
        h.run(
          "INSERT INTO studio_derived_asset_sources VALUES ('derived','bad','derived_asset',NULL,NULL,NULL,NULL,NULL,'{}')",
        ),
      ).toThrow(/CHECK/u);
      h.run(
        "INSERT INTO studio_derived_asset_sources VALUES ('derived','part','derived_asset',NULL,NULL,'part_asset',NULL,NULL,'{}')",
      );
      expect(() =>
        h.run("UPDATE studio_derived_assets SET sha256=? WHERE id='derived'", 'b'.repeat(64)),
      ).toThrow(/immutable derived asset/u);
      h.run("INSERT INTO studio_render_events VALUES ('event','job',NULL,'queued','{}','now')");
      expect(() => h.run("DELETE FROM studio_render_events WHERE id='event'")).toThrow(
        /immutable render event/u,
      );
      expect(h.db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    } finally {
      h.close();
    }
  });
});
