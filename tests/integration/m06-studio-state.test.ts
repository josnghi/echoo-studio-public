import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { createRuntime } from '../../apps/control-plane/src/runtime';
import {
  ECHOO_PLAN_V1_TEMPLATE,
  MAX_PROJECT_LIBRARY_VIDEO_IMPORT_BYTES,
  STUDIO_CONTENT_TITLE_CONFLICT,
  STUDIO_PLAN_REPLACE_HAS_HISTORY,
} from '../../packages/contracts/src/index';
import { SqliteStore } from '../../packages/persistence/src/index';
import { EchooApplication } from '../../packages/application/src/index';
import { ManagedAssetStore } from '../../packages/asset-store/src/index';
import { kocFixture } from '../../packages/testkit/src/index';

// Current-head checks follow the shipped SQL files; historical prefix checks stay fixed.
const currentMigrationVersions = readdirSync(
  path.resolve(__dirname, '../../packages/persistence/migrations'),
)
  .filter((name) => /^\d{3}_.+\.sql$/u.test(name))
  .map((name) => Number(name.slice(0, 3)))
  .sort((a, b) => a - b);

const profileFields = {
  profileName: 'M06 channel',
  platform: 'TikTok',
  language: 'vi',
  aspectRatio: '9:16',
  speakingVoice: 'Warm and direct',
  targetAudience: 'Young professionals',
  channelTopics: ['travel'],
  tone: 'Warm',
  callToAction: 'Follow',
  brandRules: ['Be specific'],
  prohibitedClaims: ['Guaranteed result'],
};

describe('M06 durable Studio product state', () => {
  it('upgrades a migration-019 database once and preserves existing project rows', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'echoo-m06-migration-'));
    try {
      const canonical = path.resolve('packages/persistence/migrations');
      const oldMigrations = path.join(root, 'migrations-019');
      mkdirSync(oldMigrations);
      for (const name of readdirSync(canonical).filter((name) =>
        /^0(0[1-9]|1[0-9])_/u.test(name),
      )) {
        copyFileSync(path.join(canonical, name), path.join(oldMigrations, name));
      }
      const database = path.join(root, 'studio.sqlite');
      const legacy = new SqliteStore(database, undefined, { migrationsDirectory: oldMigrations });
      const project = legacy.createProject('Kept M05 project', 'corr_legacy');
      legacy.close();

      const upgraded = new SqliteStore(database, undefined, { migrationsDirectory: canonical });
      expect(upgraded.migrationVersions()).toEqual(currentMigrationVersions);
      expect(upgraded.getProject(project.id)?.name).toBe('Kept M05 project');
      expect(upgraded.getProjectProviderLink(project.id)).toBeNull();
      upgraded.close();

      const reopened = new SqliteStore(database, undefined, { migrationsDirectory: canonical });
      expect(reopened.migrationVersions()).toEqual(currentMigrationVersions);
      expect(reopened.getProject(project.id)?.name).toBe('Kept M05 project');
      reopened.close();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('adds retry lineage and draft storage without rewriting an existing job', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'echoo-m06-028-'));
    try {
      const canonical = path.resolve('packages/persistence/migrations');
      const migrations027 = path.join(root, 'migrations-027');
      mkdirSync(migrations027);
      for (const name of readdirSync(canonical).filter((name) => /^0(0\d|1\d|2[0-7])_/u.test(name)))
        copyFileSync(path.join(canonical, name), path.join(migrations027, name));
      const database = path.join(root, 'studio.sqlite');
      const legacy = new SqliteStore(database, undefined, { migrationsDirectory: migrations027 });
      const project = legacy.createProject('Immutable predecessor', 'corr_project');
      const workflow = kocFixture(project.id);
      const enqueued = legacy.enqueue(
        {
          workflowId: workflow.workflowId,
          orderedNodeIds: ['node_artifact'],
          inputHash: 'immutable_hash',
          snapshot: workflow,
        },
        { kind: 'free', confidence: 'exact', estimatedAt: project.createdAt, source: 'fixture' },
        'corr_job',
      );
      if (enqueued.outcome !== 'created') {
        throw new Error('Expected the immutable predecessor fixture to enqueue a new job.');
      }
      const predecessor = legacy.getJob(enqueued.ids.jobId)!;
      legacy.close();

      const upgraded = new SqliteStore(database, undefined, { migrationsDirectory: canonical });
      expect(upgraded.migrationVersions()).toEqual(currentMigrationVersions);
      expect(upgraded.getJob(predecessor.id)).toEqual(predecessor);
      expect(upgraded.tableColumnsForTesting('jobs')).toContain('retry_of_job_id');
      expect(upgraded.tableColumnsForTesting('studio_generation_drafts')).toContain(
        'configuration_json',
      );
      upgraded.close();

      const reopened = new SqliteStore(database, undefined, { migrationsDirectory: canonical });
      expect(reopened.migrationVersions().filter((version) => version === 28)).toHaveLength(1);
      reopened.close();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  /**
   * M06-1h §1 and §4. Migration 027 gives every existing scene its record and files existing
   * generated images in the library — and changes nothing that was already right.
   *
   * The database is built at version 26 by the migrations that shipped, then written the way an
   * earlier build left the Product Owner's: a content item made in the Studio's own editor whose
   * scenes have no record, and an imported one whose scenes do. Rows an older build could not have
   * written are removed with SQL rather than never created, so the starting state is exactly the one
   * that reached him, not an approximation of it.
   */
  it('backfills a record for every scene and every generated image, and leaves imported scenes alone', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'echoo-m06-027-'));
    try {
      const canonical = path.resolve('packages/persistence/migrations');
      const migrations026 = path.join(root, 'migrations-026');
      mkdirSync(migrations026);
      for (const name of readdirSync(canonical).filter((name) => /^0(0\d|1\d|2[0-6])_/u.test(name)))
        copyFileSync(path.join(canonical, name), path.join(migrations026, name));
      const database = path.join(root, 'studio.sqlite');
      const legacy = new SqliteStore(database, undefined, { migrationsDirectory: migrations026 });
      expect(Math.max(...legacy.migrationVersions())).toBe(26);
      const application = new EchooApplication(
        legacy,
        new ManagedAssetStore(path.join(root, 'assets')),
      );
      const workspace = await application.studioWorkspacesCreate({
        name: 'Tiểu Hoa',
        description: '',
        providerLink: null,
      });
      const studioBuilt = await application.studioWorkspaceContentsCreate({
        projectId: workspace.projectId,
        contentDate: '2026-09-15',
        title: 'Debut Tiểu Hoa',
        format: { kind: 'image', aspect: '9:16', duration: null, resolution: null },
      });
      const studioScript = await application.kocScriptsGet(studioBuilt.scriptId);
      if (!studioScript) throw new Error('script missing');
      const savedScript = await application.kocScriptsUpdate({
        scriptId: studioScript.id,
        expectedRevision: studioScript.revision,
        profileId: studioScript.profileId,
        title: studioScript.title,
        brief: '',
        burnSubtitles: false,
        scenes: [
          { order: 1, description: 'Tiểu Hoa bước ra.', durationSeconds: 8 },
          { order: 2, description: 'Tiểu Hoa cúi chào.', durationSeconds: 8 },
        ],
        referenceIds: [],
      });
      const imported = await application.studioWorkspaceContentsCreate({
        projectId: workspace.projectId,
        contentDate: '2026-09-16',
        title: 'Đi dạo',
        format: { kind: 'image', aspect: '9:16', duration: null, resolution: null },
      });
      await application.studioScriptImport({
        mode: 'commit',
        contentId: imported.id,
        sourceText: JSON.stringify({
          schema_version: 'echoo-script-v1',
          content: { title: 'Đi dạo', summary: 'Một cảnh', media_type: 'image' },
          scenes: [
            {
              order: 1,
              duration_sec: 8,
              visual_description: 'Tiểu Hoa đi dạo.',
              character_hints: [],
              reference_requirements: [],
              storyboard_prompt: 'Tiểu Hoa đi dạo trong công viên, khung dọc.',
            },
          ],
        }),
        strategy: 'replace',
        expectedScriptRevision: 1,
        acceptedCharacterIdsBySceneOrder: {},
      });
      legacy.close();

      // Reproduce what an earlier build left: the Studio-built scenes had no record, and a generated
      // look existed in the store without a library link. Foreign keys are off on this connection
      // because the generation that produced these assets is not what this test is about.
      const raw = new DatabaseSync(database);
      raw.exec('PRAGMA foreign_keys = OFF');
      raw
        .prepare('DELETE FROM studio_scene_creative_details WHERE content_id = ?')
        .run(studioBuilt.id);
      const importedBefore = raw
        .prepare(
          'SELECT * FROM studio_scene_creative_details WHERE content_id = ? ORDER BY scene_order',
        )
        .all(imported.id);
      let outputIndex = 0;
      const seedAsset = (id: string, jobId: string, mimeType: string) => {
        outputIndex += 1;
        raw
          .prepare(
            `INSERT INTO assets (id, project_id, sha256, mime_type, size_bytes, origin,
               internal_relative_path, job_id, run_id, node_run_id, action_attempt_id, created_at,
               metadata_json)
             VALUES (?, ?, ?, ?, 7, 'live_provider', ?, ?, 'run', 'node', 'attempt',
               '2026-09-15T08:57:00.000Z', '{}')`,
          )
          .run(
            id,
            workspace.projectId,
            id.padEnd(64, '0').slice(0, 64),
            mimeType,
            `media/${id}`,
            jobId,
          );
        raw
          .prepare(
            `INSERT INTO provider_results (id, job_id, provider_execution_id, provider_result_id,
               output_index, canonical_media_url, asset_id, variant, source_provider_result_id,
               created_at, updated_at)
             VALUES (?, ?, 'execution', ?, ?, NULL, ?, 'original', NULL, '2026-09-15T08:57:00.000Z',
               '2026-09-15T08:57:00.000Z')`,
          )
          .run(`result_${id}`, jobId, `fe_${id}`, outputIndex, id);
      };
      const seedJob = (jobId: string) => {
        raw
          .prepare(
            `INSERT INTO studio_generation_targets (job_id, target_kind, project_id, content_id,
               scene_order, character_id, created_at)
             VALUES (?, 'character_look', ?, NULL, NULL, 'character', '2026-09-15T08:56:00.000Z')`,
          )
          .run(jobId, workspace.projectId);
        raw
          .prepare(
            `INSERT INTO generation_intents (job_id, contract_version, intent_digest, prompt, media_type,
               model, aspect_ratio, resolution, duration, batch_count, references_json,
               output_delivery, authorized_credit_budget, created_at)
             VALUES (?, 1, 'digest', 'prompt', 'image', 'Nano Banana 2', '9:16', NULL, NULL, 1, '[]',
               'provider_original', 0, '2026-09-15T08:56:00.000Z')`,
          )
          .run(jobId);
        // The execution a provider result must belong to; the schema's own trigger checks it.
        raw
          .prepare(
            `INSERT INTO provider_executions (id, job_id, idempotency_key, requested_settings_json,
               applied_settings_json, applied_references_json, authorized_credit_budget,
               quoted_credits, reserved_credits, actual_charged_credits, state, created_at, updated_at)
             VALUES ('execution', ?, 'key', '{}', '{}', '[]', 0, 0, 0, NULL, 'completed',
               '2026-09-15T08:56:00.000Z', '2026-09-15T08:56:00.000Z')`,
          )
          .run(jobId);
      };
      seedJob('job_look');
      seedAsset('asset_look', 'job_look', 'image/jpeg');
      // Two the backfill must leave out: a quarantined image, and a video.
      seedAsset('asset_quarantined', 'job_look', 'image/jpeg');
      raw
        .prepare(
          `INSERT INTO acquisition_corrections (id, job_id, asset_id, provider_result_id, correction,
             reason, evidence_json, recorded_by, recorded_at)
           VALUES ('correction', 'job_look', 'asset_quarantined', NULL, 'acquisition_invalidated', 'test', '{}',
             'test', '2026-09-15T09:00:00.000Z')`,
        )
        .run();
      seedAsset('asset_video', 'job_look', 'video/mp4');
      raw.close();

      const upgraded = new SqliteStore(database, undefined, { migrationsDirectory: canonical });
      expect(Math.max(...upgraded.migrationVersions())).toBe(currentMigrationVersions.at(-1));
      upgraded.close();

      const after = new DatabaseSync(database);
      const rows = after
        .prepare(
          'SELECT * FROM studio_scene_creative_details WHERE content_id = ? ORDER BY scene_order',
        )
        .all(studioBuilt.id) as Array<Record<string, unknown>>;
      // Every scene of the Studio-built script has a record, stamped with the script's own time and
      // carrying nothing a person did not write.
      expect(rows.map((row) => row.scene_order)).toEqual([1, 2]);
      for (const row of rows)
        expect(row).toMatchObject({
          title: '',
          character_hints_json: '[]',
          storyboard_prompt: '',
          generation_notes: '',
          duration_compatibility: 'unknown',
          created_at: savedScript?.updatedAt,
          updated_at: savedScript?.updatedAt,
        });
      // The imported content item's records are exactly as they were: the backfill is a no-op there.
      expect(
        after
          .prepare(
            'SELECT * FROM studio_scene_creative_details WHERE content_id = ? ORDER BY scene_order',
          )
          .all(imported.id),
      ).toEqual(importedBefore);
      // The generated look is filed in the library, labelled from its intent; the quarantined image
      // and the video are not.
      expect(
        after
          .prepare(
            'SELECT asset_id, asset_origin, label, kind FROM studio_project_library_items WHERE project_id = ? AND asset_origin = ? ORDER BY asset_id',
          )
          .all(workspace.projectId, 'generated'),
      ).toEqual([
        {
          asset_id: 'asset_look',
          asset_origin: 'generated',
          label: 'Generated · Nano Banana 2',
          kind: 'generated',
        },
      ]);
      after.close();

      // And running the migrations again changes nothing: 027 is not re-applied, and the runtime
      // writer that replaced its purpose does not duplicate what it wrote.
      const reopened = new SqliteStore(database, undefined, { migrationsDirectory: canonical });
      expect(reopened.getStudioContent(studioBuilt.id)?.sceneDetails).toBeDefined();
      expect(Object.keys(reopened.getStudioContent(studioBuilt.id)?.sceneDetails ?? {})).toEqual([
        '1',
        '2',
      ]);
      reopened.close();
    } finally {
      try {
        rmSync(root, { recursive: true, force: true });
      } catch {
        /* Windows can hold a WAL handle briefly after close; the directory is temporary */
      }
    }
  });

  it('persists an empty-database workspace, two characters, content format, scenes, and character attachment', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'echoo-m06-1-workspace-'));
    const stateRoot = path.join(root, 'state');
    const assetRoot = path.join(root, 'assets');
    const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);
    const runtime = createRuntime({ stateRoot, assetRoot });
    let projectId: string;
    let contentId: string;
    let mainCharacterId: string;
    let mainAssetId: string;
    try {
      const project = await runtime.application.studioWorkspacesCreate({
        name: 'Xưởng sáng tạo Tiểu Hoa',
        description: 'Không gian sản xuất nội dung hằng ngày',
        providerLink: null,
      });
      projectId = project.projectId;
      expect(project).toMatchObject({
        projectName: 'Xưởng sáng tạo Tiểu Hoa',
        description: 'Không gian sản xuất nội dung hằng ngày',
        character: null,
        characters: [],
      });

      const main = await runtime.application.studioCharactersCreate({
        projectId,
        name: 'Tiểu Hoa',
        invariantTraits: 'Tóc đen dài, khuôn mặt trái xoan',
        mimeType: 'image/png',
        bytesBase64: png.toString('base64'),
      });
      mainCharacterId = main.id;
      expect(main.isMain).toBe(true);
      const second = await runtime.application.studioCharactersCreate({
        projectId,
        name: 'Minh An',
        invariantTraits: 'Tóc ngắn, kính tròn',
        mimeType: 'image/png',
        bytesBase64: Buffer.concat([png, Buffer.from([1])]).toString('base64'),
      });
      expect(second.isMain).toBe(false);

      const content = await runtime.application.studioWorkspaceContentsCreate({
        projectId,
        contentDate: '2026-09-08',
        title: 'Nhảy trước camera',
        format: { kind: 'video', aspect: '9:16', duration: '8s', resolution: '720p' },
      });
      contentId = content.id;
      const script = await runtime.application.kocScriptsGet(content.scriptId);
      expect(script).not.toBeNull();
      await runtime.application.kocScriptsUpdate({
        scriptId: content.scriptId,
        expectedRevision: script!.revision,
        profileId: script!.profileId,
        title: content.title,
        brief: 'Ba cảnh giới thiệu',
        burnSubtitles: false,
        scenes: [
          { order: 1, description: 'Tiểu Hoa bước vào khung hình', durationSeconds: 8 },
          { order: 2, description: 'Cận cảnh sản phẩm', durationSeconds: 8 },
          { order: 3, description: 'Kết thúc bằng nụ cười', durationSeconds: 8 },
        ],
        referenceIds: [],
      });
      await runtime.application.studioSceneCharactersSet({
        contentId,
        scenes: [
          { sceneOrder: 1, characterIds: [main.id] },
          { sceneOrder: 2, characterIds: [] },
          { sceneOrder: 3, characterIds: [] },
        ],
      });

      const [mainLibraryItem] = (
        await runtime.application.studioProjectLibraryList(projectId)
      ).filter((item) => item.referenceId === main.canonicalReferenceId);
      expect(mainLibraryItem).toBeDefined();
      mainAssetId = mainLibraryItem!.assetId;
      const secondProject = await runtime.application.studioWorkspacesCreate({
        name: 'Không gian thứ hai',
        description: '',
        providerLink: null,
      });
      const assetCountBeforeReuse = (
        await runtime.application.externalManagedAssetsList(undefined, 20)
      ).length;
      await runtime.application.studioProjectLibraryLink({
        projectId: secondProject.projectId,
        assetId: mainAssetId,
      });
      const reused = await runtime.application.studioProjectLibraryList(secondProject.projectId);
      expect(reused[0]).toMatchObject({ assetId: mainAssetId, sha256: mainLibraryItem!.sha256 });
      expect(await runtime.application.externalManagedAssetsList(undefined, 20)).toHaveLength(
        assetCountBeforeReuse,
      );
    } finally {
      await runtime.close();
    }

    const reopened = createRuntime({ stateRoot, assetRoot });
    try {
      const project = await reopened.application.studioProjectsGet(projectId);
      expect(project).toMatchObject({
        description: 'Không gian sản xuất nội dung hằng ngày',
        character: { id: mainCharacterId, isMain: true },
      });
      expect(project?.characters).toHaveLength(2);
      const content = await reopened.application.studioContentsGet(contentId);
      expect(content).toMatchObject({
        defaultFormat: { kind: 'video', aspect: '9:16', duration: '8s', resolution: '720p' },
        sceneCount: 3,
        sceneCharacterIds: { '1': [mainCharacterId] },
      });
      expect((await reopened.application.kocScriptsGet(content!.scriptId))?.scenes).toHaveLength(3);
      expect(
        (await reopened.application.studioProjectLibraryList(projectId)).some(
          (item) => item.assetId === mainAssetId,
        ),
      ).toBe(true);
    } finally {
      await reopened.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('persists a distinct character, canonical image, content, scenes, and result ownership across restart', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'echoo-m06-product-'));
    const stateRoot = path.join(root, 'state');
    const assetRoot = path.join(root, 'assets');
    const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);
    const runtime = createRuntime({ stateRoot, assetRoot });
    let projectId: string;
    let contentId: string;
    let jobId: string;
    try {
      const created = await runtime.application.studioProjectsCreate({
        name: 'Tiểu Hoa',
        targetFormat: '9:16',
        channel: { mode: 'new', profileName: 'Tiểu Hoa TikTok' },
        character: {
          mode: 'new',
          name: 'Tiểu Hoa',
          invariantTraits: 'Tóc đen dài, khuôn mặt trái xoan',
          mimeType: 'image/png',
          bytesBase64: png.toString('base64'),
        },
      });
      projectId = created.projectId;
      expect(created.character?.id).not.toBe(created.channel?.profileId);
      expect(created.character?.canonicalReferenceId).toBeTruthy();
      const content = await runtime.application.studioContentsCreate({
        projectId,
        contentDate: '2026-09-07',
        title: 'Nhảy trước camera',
        kind: 'video',
      });
      contentId = content.id;
      const script = await runtime.application.kocScriptsGet(content.scriptId);
      const updated = await runtime.application.kocScriptsUpdate({
        scriptId: content.scriptId,
        expectedRevision: script!.revision,
        profileId: script!.profileId,
        title: content.title,
        brief: 'Video hai cảnh',
        burnSubtitles: false,
        scenes: [
          { order: 1, description: 'Chào máy quay', durationSeconds: 8 },
          { order: 2, description: 'Giới thiệu sản phẩm', durationSeconds: 8 },
        ],
        referenceIds: [],
      });
      expect(updated?.scenes).toHaveLength(2);
      await runtime.application.preflightRun(content.scriptId);
      const job = await runtime.application.kocScriptsEnqueue(content.scriptId);
      jobId = job.id;
      await runtime.application.studioContentGenerationLink({
        contentId,
        jobId,
        sceneOrder: 1,
      });
      expect(await runtime.application.studioContentResults(contentId)).toMatchObject([
        // A job without a generation intent has no execution settings to show (M06-1j2 §1.3).
        { sceneOrder: 1, generations: [{ jobId, createdAt: job.createdAt, execution: null }] },
        { sceneOrder: 2, generations: [] },
      ]);
    } finally {
      await runtime.close();
    }

    const reopened = createRuntime({ stateRoot, assetRoot });
    try {
      const [project] = await reopened.application.studioProjectsList();
      const [content] = await reopened.application.studioContentsList(projectId);
      expect(project).toMatchObject({ projectId, projectName: 'Tiểu Hoa', contentCount: 1 });
      expect(content).toMatchObject({ id: contentId, sceneCount: 2 });
      const results = await reopened.application.studioContentResults(contentId);
      expect(results).toHaveLength(2);
      expect(results[0]).toMatchObject({ sceneOrder: 1, generations: [{ jobId }] });
      const character = await reopened.application.studioCharactersGet(
        project!.character!.id,
        projectId,
      );
      expect(character).toMatchObject({
        name: 'Tiểu Hoa',
        canonicalReferenceId: project!.character!.canonicalReferenceId,
      });
      expect(
        await reopened.application.studioReferenceImage(character!.canonicalReferenceId),
      ).toMatchObject({ mimeType: 'image/png' });
    } finally {
      await reopened.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('persists generation configuration drafts per scene and target without approval material', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'echoo-m06-drafts-'));
    const stateRoot = path.join(root, 'state');
    const runtime = createRuntime({ stateRoot });
    let contentId: string;
    const configuration = {
      providerId: 'google_flow',
      model: 'Nano Banana 2',
      aspect: '9:16',
      resolution: '',
      duration: '',
      batchCount: 1 as const,
      budget: 12,
      promptOverride: 'Bản nháp chưa phê duyệt',
      promptSource: {
        kind: 'ai_assist' as const,
        jobId: 'assist_' + 'a'.repeat(32),
        packageDigest: 'b'.repeat(64),
        selectedAt: '2026-11-15T00:00:00.000Z',
      },
      pickedReferenceKeys: ['reference_one'],
      detachedKeys: [],
    };
    try {
      const project = await runtime.application.studioWorkspacesCreate({
        name: 'Draft project',
        description: '',
        providerLink: null,
      });
      const content = await runtime.application.studioWorkspaceContentsCreate({
        projectId: project.projectId,
        contentDate: '2026-09-17',
        title: 'Draft content',
        format: { kind: 'image', aspect: '9:16', duration: null, resolution: null },
      });
      contentId = content.id;
      const script = await runtime.application.kocScriptsGet(content.scriptId);
      await runtime.application.kocScriptsUpdate({
        scriptId: content.scriptId,
        expectedRevision: script!.revision,
        profileId: script!.profileId,
        title: content.title,
        brief: '',
        burnSubtitles: false,
        scenes: [{ order: 1, description: 'Cảnh nháp', durationSeconds: 5 }],
        referenceIds: [],
      });
      const saved = await runtime.application.studioGenerationDraftSave({
        contentId,
        sceneOrder: 1,
        targetKind: 'content_result',
        expectedRevision: 0,
        configuration,
      });
      expect(saved).toMatchObject({ revision: 1, configuration });
      await runtime.application.studioGenerationDraftSave({
        contentId,
        sceneOrder: 1,
        targetKind: 'storyboard',
        expectedRevision: 0,
        configuration: { ...configuration, promptOverride: null },
      });
      await expect(
        runtime.application.studioGenerationDraftSave({
          contentId,
          sceneOrder: 1,
          targetKind: 'content_result',
          expectedRevision: 0,
          configuration,
        }),
      ).rejects.toMatchObject({ code: 'STUDIO_DRAFT_REVISION_CONFLICT' });
      expect(runtime.store.auditPayloads('studio_generation_draft_saved')).toEqual([
        { sceneOrder: 1, revision: 1 },
        { sceneOrder: 1, revision: 1 },
      ]);
    } finally {
      await runtime.close();
    }

    const reopened = createRuntime({ stateRoot });
    try {
      expect(
        await reopened.application.studioGenerationDraftGet({
          contentId,
          sceneOrder: 1,
          targetKind: 'content_result',
        }),
      ).toMatchObject({ revision: 1, configuration });
      expect(
        await reopened.application.studioGenerationDraftGet({
          contentId,
          sceneOrder: 1,
          targetKind: 'storyboard',
        }),
      ).toMatchObject({ revision: 1, configuration: { promptOverride: null } });
    } finally {
      await reopened.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('keeps project-provider linkage and its persisted mirror across a restart without live sync', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'echoo-m06-link-'));
    const stateRoot = path.join(root, 'state');
    const runtime = createRuntime({ stateRoot, liveExecution: { enabled: false } });
    try {
      const project = await runtime.application.projectsCreate('Linked project');
      runtime.store.upsertProviderAssetInventory([
        {
          providerAssetId: 'provider_asset_fixture',
          mediaKind: 'image',
          stableLabel: 'Persisted M05 reference',
          canonicalMediaUrl: null,
        },
      ]);
      const link = await runtime.application.studioProjectProviderLinkSet({
        projectId: project.id,
        providerId: 'google_flow',
        providerProjectId: 'flow_project_fixture',
        providerProjectName: 'KOC library',
        providerProjectUrl: 'https://labs.google/fx/tools/flow/project/fixture',
        expectedRevision: null,
      });
      expect(link.mirror).toMatchObject({
        provenance: 'persisted_provider_observation',
        sync: { available: false },
      });
      expect(link.mirror.items).toHaveLength(1);
      expect(runtime.live).toBeUndefined();
    } finally {
      await runtime.close();
    }

    const reopened = createRuntime({ stateRoot, liveExecution: { enabled: false } });
    try {
      const project = (await reopened.application.projectsList())[0];
      expect(project).toBeDefined();
      const detail = await reopened.application.studioProjectsGet(project!.id);
      expect(detail?.providerLink).toMatchObject({
        providerId: 'google_flow',
        providerProjectId: 'flow_project_fixture',
        mirror: { provenance: 'persisted_provider_observation' },
      });
      expect(reopened.live).toBeUndefined();
    } finally {
      await reopened.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('imports a magic-verified external image with SHA-256 provenance and a usable reference', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'echoo-m06-import-'));
    const stateRoot = path.join(root, 'state');
    const assetRoot = path.join(root, 'assets');
    const runtime = createRuntime({ stateRoot, assetRoot });
    const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);
    try {
      const project = await runtime.application.projectsCreate('External asset project');
      const profile = await runtime.application.kocProfilesCreate({
        projectId: project.id,
        ...profileFields,
      });
      const imported = await runtime.application.externalManagedAssetsImport({
        projectId: project.id,
        profileId: profile.id,
        label: 'ChatGPT portrait',
        kind: 'character',
        sourceName: 'ChatGPT',
        notes: '',
        mimeType: 'image/png',
        bytesBase64: png.toString('base64'),
      });
      expect(imported.asset).toMatchObject({
        source: 'external',
        sourceName: 'ChatGPT',
        sha256: createHash('sha256').update(png).digest('hex'),
        referenceId: imported.referenceId,
      });
      const reference = await runtime.application.kocReferencesGet(imported.referenceId);
      expect(reference).toMatchObject({
        projectId: project.id,
        profileId: profile.id,
        assetSha256: imported.asset.sha256,
      });

      await expect(
        runtime.application.externalManagedAssetsImport({
          projectId: project.id,
          profileId: profile.id,
          label: 'Invalid image',
          kind: 'character',
          sourceName: 'External test',
          notes: '',
          mimeType: 'image/png',
          bytesBase64: Buffer.from('not an image').toString('base64'),
        }),
      ).rejects.toMatchObject({ code: 'EXTERNAL_ASSET_MEDIA_INVALID' });
    } finally {
      await runtime.close();
    }

    const reopened = createRuntime({ stateRoot, assetRoot });
    try {
      const listed = await reopened.application.externalManagedAssetsList(undefined, 10);
      expect(listed).toHaveLength(1);
      expect(await reopened.application.kocReferencesGet(listed[0]!.referenceId)).not.toBeNull();
    } finally {
      await reopened.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('imports MP4 and WebM into the managed Project Library with authoritative media metadata', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'echoo-video-library-'));
    const runtime = createRuntime({
      stateRoot: path.join(root, 'state'),
      assetRoot: path.join(root, 'assets'),
    });
    const mp4 = Buffer.from([0, 0, 0, 20, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);
    const webm = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81]);
    const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);
    try {
      const workspace = await runtime.application.studioWorkspacesCreate({
        name: 'Video library',
        description: '',
        providerLink: null,
      });
      const upload = async (label: string, mimeType: string, bytes: Buffer) =>
        runtime.application.studioProjectLibraryUpload({
          projectId: workspace.projectId,
          label,
          kind: 'sample_video',
          mimeType,
          bytesBase64: bytes.toString('base64'),
        });

      const importedMp4 = await upload('Source MP4', 'video/mp4', mp4);
      const importedWebm = await upload('Source WebM', 'video/webm', webm);
      const importedImage = await upload('Existing PNG', 'image/png', png);

      expect(importedMp4).toMatchObject({
        projectId: workspace.projectId,
        mediaType: 'video',
        mimeType: 'video/mp4',
        sizeBytes: mp4.byteLength,
        sha256: createHash('sha256').update(mp4).digest('hex'),
        source: 'uploaded',
        provenance: { origin: 'uploaded' },
      });
      expect(importedWebm).toMatchObject({ mediaType: 'video', mimeType: 'video/webm' });
      expect(importedImage).toMatchObject({ mediaType: 'image', mimeType: 'image/png' });
      expect(await runtime.application.studioProjectLibraryList(workspace.projectId)).toHaveLength(
        3,
      );
      expect(
        runtime.store.getExternalManagedAssetStorageByAssetId(importedMp4.assetId),
      ).toMatchObject({
        projectId: workspace.projectId,
        mimeType: 'video/mp4',
        sha256: importedMp4.sha256,
      });
    } finally {
      await runtime.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('refuses unsupported, mismatched, and oversized Project Library video locally', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'echoo-video-library-refusal-'));
    const runtime = createRuntime({ stateRoot: path.join(root, 'state') });
    const mp4 = Buffer.from([0, 0, 0, 20, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);
    try {
      const workspace = await runtime.application.studioWorkspacesCreate({
        name: 'Video refusal',
        description: '',
        providerLink: null,
      });
      const request = (mimeType: string, bytes: Buffer) =>
        runtime.application.studioProjectLibraryUpload({
          projectId: workspace.projectId,
          label: 'Rejected source',
          kind: 'sample_video',
          mimeType,
          bytesBase64: bytes.toString('base64'),
        });

      await expect(request('video/quicktime', mp4)).rejects.toMatchObject({
        code: 'INVALID_INPUT',
      });
      await expect(request('video/webm', mp4)).rejects.toMatchObject({
        code: 'EXTERNAL_ASSET_MEDIA_INVALID',
      });
      const oversized = Buffer.alloc(MAX_PROJECT_LIBRARY_VIDEO_IMPORT_BYTES + 1);
      oversized.set(mp4);
      await expect(request('video/mp4', oversized)).rejects.toMatchObject({
        code: 'EXTERNAL_ASSET_MEDIA_INVALID',
      });
      expect(await runtime.application.studioProjectLibraryList(workspace.projectId)).toEqual([]);
    } finally {
      await runtime.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('reads Studio generation preflight from core policy without inventing a provider quote', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'echoo-m06-generation-preflight-'));
    const runtime = createRuntime({ stateRoot: path.join(root, 'state') });
    try {
      const workspace = await runtime.application.studioWorkspacesCreate({
        name: 'Preflight policy workspace',
        description: '',
        providerLink: {
          providerId: 'google_flow',
          value: 'https://labs.google/fx/tools/flow/project/flow_project_preflight',
        },
      });
      const preflight = await runtime.application.studioGenerationPreflight({
        projectId: workspace.projectId,
        providerId: 'google_flow',
        request: {
          mediaType: 'image',
          aspectRatio: '9:16',
          model: 'Nano Banana Pro',
          batchCount: 1,
        },
        authorizedBudget: 12,
      });
      expect(preflight).toEqual({
        contractVersion: 1,
        providerId: 'google_flow',
        request: {
          mediaType: 'image',
          aspectRatio: '9:16',
          model: 'Nano Banana Pro',
          batchCount: 1,
        },
        quote: {
          state: 'not_requested',
          reason: 'provider_quote_is_read_by_the_guarded_execution_path',
        },
        authorizedBudget: { amount: 12, unit: 'credit' },
        canSubmit: false,
        refusalReason: 'network_provider_policy_disabled',
      });
    } finally {
      await runtime.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('refuses a stored Veo 3.1 - Lite [Lower Priority] selection and never substitutes the renamed Lite', async () => {
    // FLOW-MODEL-CATALOG-01. A retired model name is unavailable, by the existing capability
    // refusal, and the request comes back exactly as it was sent: nothing maps it to its successor.
    const root = mkdtempSync(path.join(tmpdir(), 'echoo-flow-model-catalog-'));
    const runtime = createRuntime({ stateRoot: path.join(root, 'state') });
    try {
      const workspace = await runtime.application.studioWorkspacesCreate({
        name: 'Retired model workspace',
        description: '',
        providerLink: {
          providerId: 'google_flow',
          value: 'https://labs.google/fx/tools/flow/project/flow_project_retired_model',
        },
      });
      const request = (model: string) => ({
        mediaType: 'video' as const,
        aspectRatio: '9:16',
        duration: '8s',
        resolution: '720p',
        model,
        batchCount: 1,
      });
      const retired = await runtime.application.studioGenerationPreflight({
        projectId: workspace.projectId,
        providerId: 'google_flow',
        request: request('Veo 3.1 - Lite [Lower Priority]'),
        authorizedBudget: 12,
      });
      expect(retired.canSubmit).toBe(false);
      expect(retired.refusalReason).toBe('model:Veo 3.1 - Lite [Lower Priority]');
      expect(retired.request).toEqual(request('Veo 3.1 - Lite [Lower Priority]'));

      // The renamed model is offered, so its refusal here is the process policy, not the model.
      const renamed = await runtime.application.studioGenerationPreflight({
        projectId: workspace.projectId,
        providerId: 'google_flow',
        request: request('Veo 3.1 - Lite'),
        authorizedBudget: 12,
      });
      expect(renamed.refusalReason).not.toMatch(/^model:/u);
    } finally {
      await runtime.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('refuses a stored Nano Banana 2 selection and never substitutes 2.1 or 2 Lite', async () => {
    // FLOW-MODEL-CATALOG-02. The same rule for the image menu: the removed model is refused by the
    // existing capability match, and the request comes back exactly as it was sent.
    const root = mkdtempSync(path.join(tmpdir(), 'echoo-flow-model-catalog-02-'));
    const runtime = createRuntime({ stateRoot: path.join(root, 'state') });
    try {
      const workspace = await runtime.application.studioWorkspacesCreate({
        name: 'Removed image model workspace',
        description: '',
        providerLink: {
          providerId: 'google_flow',
          value: 'https://labs.google/fx/tools/flow/project/flow_project_removed_image_model',
        },
      });
      const request = (model: string) => ({
        mediaType: 'image' as const,
        aspectRatio: '9:16',
        model,
        batchCount: 1,
      });
      const preflight = (model: string) =>
        runtime.application.studioGenerationPreflight({
          projectId: workspace.projectId,
          providerId: 'google_flow',
          request: request(model),
          authorizedBudget: 12,
        });
      const removed = await preflight('Nano Banana 2');
      expect(removed.canSubmit).toBe(false);
      expect(removed.refusalReason).toBe('model:Nano Banana 2');
      expect(removed.request).toEqual(request('Nano Banana 2'));

      // Offered models: whatever refuses them here is the process policy, not the model.
      for (const model of ['Nano Banana 2.1', 'Nano Banana 2 Lite', 'Nano Banana Pro']) {
        const offered = await preflight(model);
        expect(offered.refusalReason, model).not.toMatch(/^model:/u);
        expect(offered.request, model).toEqual(request(model));
      }
    } finally {
      await runtime.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('refuses label-only library assets and character looks without managed media', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'echoo-m06-media-invariant-'));
    const runtime = createRuntime({ stateRoot: path.join(root, 'state') });
    try {
      const workspace = await runtime.application.studioWorkspacesCreate({
        name: 'Media invariant workspace',
        description: '',
        providerLink: null,
      });
      const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);
      const character = await runtime.application.studioCharactersCreate({
        projectId: workspace.projectId,
        name: 'Tiểu Hoa',
        invariantTraits: 'Tóc đen dài',
        mimeType: 'image/png',
        bytesBase64: png.toString('base64'),
      });
      await expect(
        runtime.application.studioProjectLibraryUpload({
          projectId: workspace.projectId,
          label: 'Chỉ có nhãn',
          kind: 'product',
          sourceName: 'fixture',
          mimeType: 'image/png',
        }),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
      await expect(
        runtime.application.studioCharacterLooksAdd({
          projectId: workspace.projectId,
          characterId: character.id,
          referenceId: 'missing_managed_reference',
        }),
      ).rejects.toBeDefined();
      expect(
        (await runtime.application.studioCharactersGet(character.id))?.lookReferenceIds,
      ).toEqual([]);
    } finally {
      await runtime.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('previews without writes, then durably imports scenes, suggestions, and reference needs', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'echoo-m06-script-import-'));
    const stateRoot = path.join(root, 'state');
    const assetRoot = path.join(root, 'assets');
    const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);
    const runtime = createRuntime({ stateRoot, assetRoot });
    let projectId: string;
    let contentId: string;
    try {
      const project = await runtime.application.studioWorkspacesCreate({
        name: 'Kịch bản nhập',
        description: '',
        providerLink: null,
      });
      projectId = project.projectId;
      const character = await runtime.application.studioCharactersCreate({
        projectId,
        name: 'Tiểu Hoa',
        invariantTraits: 'Tóc đen',
        mimeType: 'image/png',
        bytesBase64: png.toString('base64'),
      });
      const content = await runtime.application.studioWorkspaceContentsCreate({
        projectId,
        contentDate: '2026-09-09',
        title: 'Bản nháp',
        format: { kind: 'video', aspect: '9:16', duration: '8s', resolution: '720p' },
      });
      contentId = content.id;
      const sourceText = JSON.stringify({
        schema_version: 'echoo-script-v1',
        content: { title: 'Đi biển', summary: 'Hai cảnh', media_type: 'video' },
        scenes: [
          {
            order: 1,
            duration_sec: 24,
            visual_description: 'Tiểu Hoa đi gần biển',
            character_hints: ['tiểu hoa'],
            reference_requirements: [
              { type: 'product', label: 'Túi cói', description: 'Màu sáng' },
            ],
            storyboard_prompt: 'Tiểu Hoa bên bờ biển',
          },
        ],
      });
      const preview = await runtime.application.studioScriptImport({
        mode: 'preview',
        contentId,
        sourceText,
      });
      expect(preview).toMatchObject({ committed: false, scriptRevision: null });
      expect(preview.preview.scenes[0]).toMatchObject({
        durationSeconds: 24,
        characterSuggestions: [{ state: 'unique_match', characterId: character.id }],
      });
      expect((await runtime.application.kocScriptsGet(content.scriptId))?.scenes).toEqual([]);
      expect((await runtime.application.studioContentsGet(contentId))?.sceneDetails).toEqual({});

      const committed = await runtime.application.studioScriptImport({
        mode: 'commit',
        contentId,
        sourceText,
        strategy: 'replace',
        expectedScriptRevision: 1,
        acceptedCharacterIdsBySceneOrder: { '1': [character.id] },
      });
      expect(committed).toMatchObject({ committed: true, scriptRevision: 2 });
      expect((await runtime.application.kocScriptsGet(content.scriptId))?.scenes).toEqual([
        { order: 1, durationSeconds: 24, description: 'Tiểu Hoa đi gần biển' },
      ]);
    } finally {
      await runtime.close();
    }

    const reopened = createRuntime({ stateRoot, assetRoot });
    try {
      const content = await reopened.application.studioContentsGet(contentId);
      expect(content).toMatchObject({
        projectId,
        sceneCount: 1,
        sceneCharacterIds: { '1': [expect.stringMatching(/^studio_character_/u)] },
        sceneDetails: {
          '1': {
            storyboardPrompt: 'Tiểu Hoa bên bờ biển',
            durationCompatibility: expect.stringMatching(/^(unsupported|unknown)$/u),
            referenceRequirements: [
              { type: 'product', label: 'Túi cói', resolvedReferenceId: null },
            ],
          },
        },
      });
    } finally {
      await reopened.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  /**
   * M06-1g §4. The two values `chosen_by` may hold are enforced by the database.
   *
   * `025` declared the column `NOT NULL DEFAULT 'generation'` and left the vocabulary open, in a
   * schema that constrains closed vocabularies everywhere else. Both leniencies resolved an unknown
   * toward *the machine decided* — any string could be stored in a column whose whole purpose is to
   * distinguish two cases, and a writer that omitted the field recorded that the machine chose.
   *
   * The refusal is asserted at the database, not at a caller, which is the point: a store method
   * that forgot the rule would be refused too. Foreign keys are off on this bare connection, so the
   * only thing that can refuse these inserts is the `CHECK` itself.
   */
  it('refuses a chosen_by outside its two values, and takes no default for it', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'echoo-m06-chosen-by-'));
    const file = path.join(root, 'echoo-studio.sqlite');
    try {
      new SqliteStore(file).close();
      const database = new DatabaseSync(file);
      // Explicitly off, so a refusal below can only be the `CHECK`. Left on, a missing `content_id`
      // would refuse every insert here and the test would pass without the constraint existing —
      // which is exactly the kind of test this round is about.
      database.exec('PRAGMA foreign_keys = OFF');
      const insert = (columns: string, values: string) =>
        database.exec(
          `INSERT INTO studio_storyboard_frames (content_id, scene_order, asset_id, provider_id,
             model, created_at${columns})
           VALUES ('content', 1, 'asset', 'google_flow', 'Nano Banana 2', '2026-09-12'${values})`,
        );
      // A third value is refused rather than stored.
      expect(() => insert(', chosen_by, job_id', ", 'nobody', NULL")).toThrow();
      // And an insert that simply forgets the column is refused rather than recording that the
      // machine chose. This is the half `DEFAULT 'generation'` used to swallow.
      expect(() => insert('', '')).toThrow();
      // The positive control: both real values are accepted, so the constraint is a vocabulary and
      // not an accident that refuses everything.
      for (const [index, chosenBy] of ['generation', 'person'].entries()) {
        database.exec(
          `INSERT INTO studio_storyboard_frames (content_id, scene_order, asset_id, provider_id,
             model, created_at, chosen_by, job_id)
           VALUES ('content', ${String(index + 1)}, 'asset', 'google_flow', 'Nano Banana 2',
             '2026-09-12', '${chosenBy}', NULL)`,
        );
      }
      expect(
        (
          database.prepare('SELECT COUNT(*) AS total FROM studio_storyboard_frames').get() as {
            total: number;
          }
        ).total,
      ).toBe(2);
      database.close();
    } finally {
      // Tolerant for the same reason `schema-drift.test.ts` is: Windows can hold a WAL handle
      // briefly after close, and a leftover temporary directory must not fail an assertion that
      // already passed.
      try {
        rmSync(root, { recursive: true, force: true });
      } catch {
        /* the operating system still had the file; the directory is temporary either way */
      }
    }
  });

  /**
   * M06-1f §5. A declared reference requirement has to be answerable.
   *
   * M06-1c §7.4 made the requirement durable and nothing could ever resolve it: the column was
   * written `NULL` at import and never written again, so the video surface showed *chưa có tư liệu*
   * as a label a person could read and not act on, and the generation it gates could never become
   * possible. What is pinned here is that resolving it survives a restart, because a requirement
   * that forgot its answer on the next launch would be the same defect wearing a different hat.
   */
  it('resolves a declared reference requirement with a project reference, and remembers it', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'echoo-m06-requirement-'));
    const stateRoot = path.join(root, 'state');
    const assetRoot = path.join(root, 'assets');
    const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);
    const runtime = createRuntime({ stateRoot, assetRoot });
    let contentId: string;
    let referenceId: string;
    try {
      const project = await runtime.application.studioWorkspacesCreate({
        name: 'Yêu cầu tư liệu',
        description: '',
        providerLink: null,
      });
      const character = await runtime.application.studioCharactersCreate({
        projectId: project.projectId,
        name: 'Tiểu Hoa',
        invariantTraits: 'Tóc đen',
        mimeType: 'image/png',
        bytesBase64: png.toString('base64'),
      });
      referenceId = character.canonicalReferenceId;
      const content = await runtime.application.studioWorkspaceContentsCreate({
        projectId: project.projectId,
        contentDate: '2026-09-09',
        title: 'Bản nháp',
        format: { kind: 'video', aspect: '9:16', duration: '8s', resolution: '720p' },
      });
      contentId = content.id;
      await runtime.application.studioScriptImport({
        mode: 'commit',
        contentId,
        sourceText: JSON.stringify({
          schema_version: 'echoo-script-v1',
          content: { title: 'Đi biển', summary: 'Một cảnh', media_type: 'video' },
          scenes: [
            {
              order: 1,
              duration_sec: 8,
              visual_description: 'Tiểu Hoa đi gần biển',
              character_hints: [],
              reference_requirements: [
                { type: 'product', label: 'Trang phục đi biển', description: 'Váy xanh' },
              ],
              storyboard_prompt: 'Tiểu Hoa bên bờ biển',
            },
          ],
        }),
        strategy: 'replace',
        expectedScriptRevision: 1,
        acceptedCharacterIdsBySceneOrder: {},
      });
      expect(
        (await runtime.application.studioContentsGet(contentId))?.sceneDetails?.['1']
          ?.referenceRequirements,
      ).toEqual([
        expect.objectContaining({
          order: 1,
          label: 'Trang phục đi biển',
          resolvedReferenceId: null,
        }),
      ]);

      const resolved = await runtime.application.studioSceneReferenceRequirementResolve({
        contentId,
        sceneOrder: 1,
        requirementOrder: 1,
        referenceId,
      });
      expect(resolved.sceneDetails?.['1']?.referenceRequirements).toEqual([
        expect.objectContaining({ order: 1, resolvedReferenceId: referenceId }),
      ]);

      // A reference from another project is refused: resolving with it would attach that project's
      // asset to this project's paid generation.
      const other = await runtime.application.studioWorkspacesCreate({
        name: 'Dự án khác',
        description: '',
        providerLink: null,
      });
      const stranger = await runtime.application.studioCharactersCreate({
        projectId: other.projectId,
        name: 'Người lạ',
        invariantTraits: 'Tóc vàng',
        mimeType: 'image/png',
        bytesBase64: png.toString('base64'),
      });
      await expect(
        runtime.application.studioSceneReferenceRequirementResolve({
          contentId,
          sceneOrder: 1,
          requirementOrder: 1,
          referenceId: stranger.canonicalReferenceId,
        }),
      ).rejects.toThrow();
    } finally {
      await runtime.close();
    }

    const reopened = createRuntime({ stateRoot, assetRoot });
    try {
      expect(
        (await reopened.application.studioContentsGet(contentId))?.sceneDetails?.['1']
          ?.referenceRequirements,
      ).toEqual([expect.objectContaining({ order: 1, resolvedReferenceId: referenceId })]);
    } finally {
      await reopened.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  /**
   * M06-1c §8.2. Importing a whole plan through the application boundary.
   *
   * What is pinned here is the part a unit test cannot see: the preview writes nothing, the commit
   * writes everything in one transaction, and a refusal leaves the project exactly as it was.
   */
  it('previews a plan without writing, then creates every day in one import', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'echoo-m06-plan-'));
    const runtime = createRuntime({ stateRoot: path.join(root, 'state') });
    try {
      const workspace = await runtime.application.studioWorkspacesCreate({
        name: 'Plan workspace',
        description: '',
        providerLink: null,
      });
      const preview = await runtime.application.studioPlanImport({
        mode: 'preview',
        projectId: workspace.projectId,
        sourceText: ECHOO_PLAN_V1_TEMPLATE,
      });
      expect(preview.committed).toBe(false);
      expect(preview.preview.dayCount).toBe(3);
      expect(preview.preview.contentCount).toBe(3);
      expect(
        await runtime.application.studioContentsList(workspace.projectId),
        'a preview must write nothing',
      ).toEqual([]);

      const committed = await runtime.application.studioPlanImport({
        mode: 'commit',
        projectId: workspace.projectId,
        sourceText: ECHOO_PLAN_V1_TEMPLATE,
        strategy: 'append',
        acceptedCharacterIdsByContentKey: {},
      });
      expect(committed.committed).toBe(true);
      expect(committed.createdContentIds).toHaveLength(3);
      const contents = await runtime.application.studioContentsList(workspace.projectId);
      expect(contents).toHaveLength(3);
      expect(contents.map((content) => content.title).sort()).toEqual([
        'Bắt trend nhảy',
        'KOC debut',
        'Một buổi sáng ở Vũng Tàu',
      ]);
      // The scenes came with the content items, not as a second write a person has to notice.
      const scripts = await Promise.all(
        contents.map((content) => runtime.application.kocScriptsGet(content.scriptId)),
      );
      expect(scripts.map((script) => script?.scenes.length ?? 0).sort()).toEqual([1, 1, 2]);
    } finally {
      await runtime.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('writes nothing at all when one day of a plan is refused', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'echoo-m06-plan-atomic-'));
    const runtime = createRuntime({ stateRoot: path.join(root, 'state') });
    try {
      const workspace = await runtime.application.studioWorkspacesCreate({
        name: 'Atomic workspace',
        description: '',
        providerLink: null,
      });
      // The third day collides with a content item that already exists, so the whole import must
      // fail. A partial import would leave a person with two days of a three-day plan and no way to
      // tell which had landed.
      await runtime.application.studioWorkspaceContentsCreate({
        projectId: workspace.projectId,
        contentDate: '2026-09-12',
        title: 'Bắt trend nhảy',
        format: { kind: 'video', aspect: '9:16', duration: '8s', resolution: '720p' },
      });
      await expect(
        runtime.application.studioPlanImport({
          mode: 'commit',
          projectId: workspace.projectId,
          sourceText: ECHOO_PLAN_V1_TEMPLATE,
          strategy: 'append',
          acceptedCharacterIdsByContentKey: {},
        }),
      ).rejects.toMatchObject({ code: STUDIO_CONTENT_TITLE_CONFLICT });
      const contents = await runtime.application.studioContentsList(workspace.projectId);
      expect(contents, 'the refused import must leave only what was there before').toHaveLength(1);
    } finally {
      await runtime.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('refuses to replace content that has already been generated against', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'echoo-m06-plan-replace-'));
    const runtime = createRuntime({ stateRoot: path.join(root, 'state') });
    try {
      const workspace = await runtime.application.studioWorkspacesCreate({
        name: 'Replace workspace',
        description: '',
        providerLink: null,
      });
      const existing = await runtime.application.studioWorkspaceContentsCreate({
        projectId: workspace.projectId,
        contentDate: '2026-09-01',
        title: 'Nội dung đã tạo',
        format: { kind: 'video', aspect: '9:16', duration: '8s', resolution: '720p' },
      });
      const script = await runtime.application.kocScriptsGet(existing.scriptId);
      if (!script) throw new Error('the new content item has no script');
      await runtime.application.kocScriptsUpdate({
        scriptId: script.id,
        expectedRevision: script.revision,
        profileId: script.profileId,
        title: script.title,
        brief: script.brief,
        burnSubtitles: script.burnSubtitles,
        scenes: [{ order: 1, description: 'Cảnh đã tạo', durationSeconds: 8 }],
        referenceIds: [],
      });
      const job = await runtime.application.fakeJobsEnqueue(kocFixture(workspace.projectId));
      await runtime.application.studioContentGenerationLink({
        contentId: existing.id,
        jobId: job.id,
        sceneOrder: 1,
      });
      await expect(
        runtime.application.studioPlanImport({
          mode: 'commit',
          projectId: workspace.projectId,
          sourceText: ECHOO_PLAN_V1_TEMPLATE,
          strategy: 'replace',
          acceptedCharacterIdsByContentKey: {},
        }),
      ).rejects.toMatchObject({ code: STUDIO_PLAN_REPLACE_HAS_HISTORY });
      expect(await runtime.application.studioContentsList(workspace.projectId)).toHaveLength(1);

      // The positive control: append works on the same project, because it destroys nothing.
      const appended = await runtime.application.studioPlanImport({
        mode: 'commit',
        projectId: workspace.projectId,
        sourceText: ECHOO_PLAN_V1_TEMPLATE,
        strategy: 'append',
        acceptedCharacterIdsByContentKey: {},
      });
      expect(appended.createdContentIds).toHaveLength(3);
      expect(await runtime.application.studioContentsList(workspace.projectId)).toHaveLength(4);
    } finally {
      await runtime.close();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
