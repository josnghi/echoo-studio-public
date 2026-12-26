import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import {
  normalizeProjectOutputFolder,
  openRecordedProjectExportFile,
  openRecordedProjectExportFolder,
  ProjectExportSupervisor,
  ProjectMediaExporter,
} from '../../apps/control-plane/src/project-export';
import { ManagedAssetStore } from '../../packages/asset-store/src/index';
import { MCP_TOOL_SPECS } from '../../packages/mcp-contracts/src/index';
import {
  studioMediaExportRelativePath,
  type StudioMediaExportRecord,
} from '../../packages/persistence/src/index';
import { kocFixture } from '../../packages/testkit/src/index';
import { temporaryRuntime } from '../helpers/runtime';

const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4]);
const MP4 = Buffer.from([0, 0, 0, 20, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);

describe('PROJECT-STORAGE-01 durable project export', () => {
  const cleanups: Array<() => void | Promise<void>> = [];
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0)) await cleanup();
  });

  async function seededExport(
    options: {
      configured?: boolean;
      candidateMatrix?: boolean;
      projectExportFaultForTesting?: (
        phase: 'capture' | 'reconcile' | 'backfill',
        assetId: string,
      ) => void;
      beforeProviderResultAttachment?: (databasePath: string) => void;
      projectExportEligibilityQueryForTesting?: (filter: {
        projectId?: string;
        assetId?: string;
        providerResultId?: string;
      }) => void;
      targetKind?: 'library' | 'content_result';
      sceneOrder?: number | null;
      candidateOrdinal?: number;
      assetMimeOverride?: string;
      priorGenerationCount?: number;
    } = {},
  ): Promise<{
    holder: ReturnType<typeof temporaryRuntime>;
    exporter: ProjectMediaExporter;
    folder: string;
    projectId: string;
    jobId: string;
    record: StudioMediaExportRecord;
  }> {
    const holder = temporaryRuntime({
      ...(options.projectExportFaultForTesting || options.projectExportEligibilityQueryForTesting
        ? {
            persistenceForTesting: {
              ...(options.projectExportFaultForTesting
                ? { projectExportFaultForTesting: options.projectExportFaultForTesting }
                : {}),
              ...(options.projectExportEligibilityQueryForTesting
                ? {
                    projectExportEligibilityQueryForTesting:
                      options.projectExportEligibilityQueryForTesting,
                  }
                : {}),
            },
          }
        : {}),
    });
    cleanups.push(holder.cleanup);
    const project = await holder.runtime.application.projectsCreate('Export fixture');
    const job = await holder.runtime.application.fakeJobsEnqueue(kocFixture(project.id));
    const claim = holder.runtime.store.claimNext('export-test', 60_000, 'corr_claim');
    if (!claim) throw new Error('fixture claim missing');
    const folder = path.join(holder.root, 'delivery');
    if (options.configured !== false) {
      mkdirSync(folder);
      holder.runtime.store.setStudioProjectStorage({
        projectId: project.id,
        mediaOutputFolder: folder,
        autoExportGeneratedMedia: true,
        expectedRevision: 1,
      });
    }
    const assets = new ManagedAssetStore(path.join(holder.root, 'assets'));
    const stored = await assets.putMediaBytes(PNG, 'image/png', '2026-09-22T00:00:00.000Z');
    holder.runtime.store.registerAsset(claim, stored, {
      candidateOrdinal: options.candidateOrdinal ?? 1,
      variant: 'original',
    });
    const matrix = options.candidateMatrix
      ? {
          video: await assets.putMediaBytes(MP4, 'video/mp4', '2026-09-22T00:00:00.000Z'),
          preview: await assets.putMediaBytes(PNG, 'image/png', '2026-09-22T00:00:01.000Z'),
          synthetic: await assets.putSyntheticJson(
            { privateFixtureValue: 'not-exportable' },
            '2026-09-22T00:00:02.000Z',
          ),
        }
      : null;
    if (matrix) {
      holder.runtime.store.registerAsset(claim, matrix.video, {
        candidateOrdinal: 2,
        variant: 'original',
      });
      holder.runtime.store.registerAsset(claim, matrix.preview, {
        candidateOrdinal: 3,
        variant: 'preview',
      });
      holder.runtime.store.registerAsset(claim, matrix.synthetic, {
        candidateOrdinal: 4,
        variant: 'original',
      });
    }
    const database = new DatabaseSync(holder.databasePath);
    database
      .prepare(
        `INSERT INTO studio_generation_targets (
           job_id, target_kind, project_id, content_id, scene_order, character_id, created_at
         ) VALUES (?, ?, ?, ?, ?, NULL, ?)`,
      )
      .run(
        job.id,
        options.targetKind ?? 'library',
        project.id,
        null,
        options.sceneOrder ?? null,
        '2026-09-22T00:00:00.000Z',
      );
    if (options.priorGenerationCount) {
      const columns = (
        database.prepare("SELECT name FROM pragma_table_info('jobs')").all() as Array<{
          name: string;
        }>
      ).map((column) => column.name);
      const quoted = (name: string) => `"${name.replaceAll('"', '""')}"`;
      const projection = columns.map((column) => {
        if (column === 'id') return '?';
        if (column === 'created_at' || column === 'updated_at') return "'2000-01-01T00:00:00.000Z'";
        return quoted(column);
      });
      const clone = database.prepare(
        `INSERT INTO jobs (${columns.map(quoted).join(', ')})
         SELECT ${projection.join(', ')} FROM jobs WHERE id = ?`,
      );
      const target = database.prepare(
        `INSERT INTO studio_generation_targets (
           job_id, target_kind, project_id, content_id, scene_order, character_id, created_at
         ) VALUES (?, 'library', ?, NULL, NULL, NULL, '2000-01-01T00:00:00.000Z')`,
      );
      for (let index = 0; index < options.priorGenerationCount; index += 1) {
        const priorJobId = `job_prior_${String(index).padStart(4, '0')}`;
        clone.run(priorJobId, job.id);
        target.run(priorJobId, project.id);
      }
    }
    database
      .prepare(
        `INSERT INTO provider_executions (
           id, job_id, idempotency_key, requested_settings_json, applied_settings_json,
           applied_references_json, authorized_credit_budget, quoted_credits, reserved_credits,
           actual_charged_credits, state, created_at, updated_at
         ) VALUES ('execution_export', ?, 'export-key', '{}', '{}', '[]', 0, 0, 0, NULL,
                   'completed', ?, ?)`,
      )
      .run(job.id, '2026-09-22T00:00:00.000Z', '2026-09-22T00:00:00.000Z');
    database
      .prepare(
        `INSERT INTO provider_results (
           id, job_id, provider_execution_id, provider_result_id, output_index,
           canonical_media_url, asset_id, variant, source_provider_result_id, created_at, updated_at
         ) VALUES ('result_export', ?, 'execution_export', 'provider-result', 1,
                   NULL, NULL, 'original', NULL, ?, ?)`,
      )
      .run(job.id, '2026-09-22T00:00:00.000Z', '2026-09-22T00:00:00.000Z');
    if (matrix) {
      const insertResult = database.prepare(
        `INSERT INTO provider_results (
           id, job_id, provider_execution_id, provider_result_id, output_index,
           canonical_media_url, asset_id, variant, source_provider_result_id, created_at, updated_at
         ) VALUES (?, ?, 'execution_export', ?, ?, ?, NULL, ?, NULL, ?, ?)`,
      );
      insertResult.run(
        'result_export_video',
        job.id,
        'provider-file-CON-evil.mp4',
        2,
        'https://provider.invalid/private/provider-name.mp4',
        'original',
        '2026-09-22T00:00:00.000Z',
        '2026-09-22T00:00:00.000Z',
      );
      insertResult.run(
        'result_export_preview',
        job.id,
        'provider-preview',
        3,
        null,
        'preview',
        '2026-09-22T00:00:01.000Z',
        '2026-09-22T00:00:01.000Z',
      );
      insertResult.run(
        'result_export_json',
        job.id,
        'provider-json',
        4,
        null,
        'original',
        '2026-09-22T00:00:02.000Z',
        '2026-09-22T00:00:02.000Z',
      );
    }
    if (options.assetMimeOverride) {
      database
        .prepare('UPDATE assets SET mime_type = ? WHERE id = ?')
        .run(options.assetMimeOverride, stored.assetId);
    }
    database.close();
    options.beforeProviderResultAttachment?.(holder.databasePath);
    holder.runtime.store.attachProviderResultAsset(claim, 'result_export', stored.assetId, null);
    if (matrix) {
      holder.runtime.store.attachProviderResultAsset(
        claim,
        'result_export_video',
        matrix.video.assetId,
        null,
      );
      holder.runtime.store.attachProviderResultAsset(
        claim,
        'result_export_preview',
        matrix.preview.assetId,
        null,
      );
      holder.runtime.store.attachProviderResultAsset(
        claim,
        'result_export_json',
        matrix.synthetic.assetId,
        null,
      );
    }
    holder.runtime.store.transitionWithLease(claim, 'succeeded', 'corr_succeeded');
    const record = holder.runtime.store.listStudioMediaExports(project.id)[0];
    if (!record) throw new Error('export record missing');
    return {
      holder,
      exporter: new ProjectMediaExporter(holder.runtime.store, assets),
      folder,
      projectId: project.id,
      jobId: job.id,
      record,
    };
  }

  it('creates one record at durable capture and keeps job success independent of export failure', async () => {
    const fixture = await seededExport();
    expect(fixture.holder.runtime.store.listStudioMediaExports(fixture.projectId)).toHaveLength(1);
    rmSync(fixture.folder, { recursive: true, force: true });
    await fixture.exporter.processNext();
    expect(fixture.holder.runtime.store.getStudioMediaExport(fixture.record.id)).toMatchObject({
      status: 'failed',
      safeErrorCode: 'folder_unavailable',
    });
    expect(fixture.holder.runtime.store.getJob(fixture.jobId)?.state).toBe('succeeded');
  });

  it('uses minimum-width ordinals and records capture naming failures without changing job success', async () => {
    const wide = await seededExport({ candidateOrdinal: 100 });
    expect(wide.record.relativePath).toBe('Images\\library_001-candidate100.png');
    expect(wide.holder.runtime.store.getJob(wide.jobId)?.state).toBe('succeeded');

    const thousandth = await seededExport({ priorGenerationCount: 999 });
    expect(thousandth.record.relativePath).toBe('Images\\library_1000-candidate01.png');
    expect(thousandth.holder.runtime.store.getJob(thousandth.jobId)?.state).toBe('succeeded');

    const sceneHundred = await seededExport({ targetKind: 'content_result', sceneOrder: 100 });
    expect(sceneHundred.record.relativePath).toBe('Images\\scene100-frame_001-candidate01.png');
    expect(sceneHundred.holder.runtime.store.getJob(sceneHundred.jobId)?.state).toBe('succeeded');

    const missingScene = await seededExport({ targetKind: 'content_result', sceneOrder: null });
    expect(missingScene.record).toMatchObject({
      status: 'failed',
      safeErrorCode: 'export_name_unavailable',
      relativePath: null,
    });
    expect(missingScene.holder.runtime.store.getJob(missingScene.jobId)?.state).toBe('succeeded');

    const unsupported = await seededExport({ assetMimeOverride: 'image/avif' });
    expect(unsupported.record).toMatchObject({
      status: 'failed',
      safeErrorCode: 'export_media_type_unsupported',
      relativePath: null,
    });
    expect(unsupported.holder.runtime.store.getJob(unsupported.jobId)?.state).toBe('succeeded');

    const invalidOrdinal = await seededExport({ candidateOrdinal: 0 });
    expect(invalidOrdinal.record).toMatchObject({
      status: 'failed',
      safeErrorCode: 'export_name_unavailable',
      candidateOrdinal: 1,
      relativePath: null,
    });
    expect(invalidOrdinal.holder.runtime.store.getJob(invalidOrdinal.jobId)?.state).toBe(
      'succeeded',
    );
  });

  it('captures every original image/video candidate and excludes previews and synthetic JSON', async () => {
    const fixture = await seededExport({ candidateMatrix: true });
    const records = fixture.holder.runtime.store.listStudioMediaExports(fixture.projectId);
    expect(records).toHaveLength(2);
    expect(records.map((record) => [record.mediaType, record.candidateOrdinal])).toEqual([
      ['image', 1],
      ['video', 2],
    ]);
    expect(records.map((record) => record.relativePath)).toEqual([
      'Images\\library_001-candidate01.png',
      'Videos\\library_001-candidate02.mp4',
    ]);
    expect(JSON.stringify(records)).not.toMatch(
      /provider-name|provider-file|privateFixtureValue/iu,
    );
  });

  it('keeps configured and exported paths out of events, audits, and the unchanged MCP surface', async () => {
    const fixture = await seededExport();
    await fixture.exporter.processNext();
    const database = new DatabaseSync(fixture.holder.databasePath, { readOnly: true });
    const auditPayloads = database
      .prepare('SELECT safe_payload_json FROM audit_events ORDER BY rowid')
      .all() as Array<{ safe_payload_json: string }>;
    database.close();
    expect(JSON.stringify(fixture.holder.runtime.store.eventPayloads(fixture.jobId))).not.toContain(
      fixture.folder,
    );
    expect(JSON.stringify(auditPayloads)).not.toContain(fixture.folder);
    expect(MCP_TOOL_SPECS).toHaveLength(11);
    expect(JSON.stringify(MCP_TOOL_SPECS)).not.toMatch(
      /mediaOutputFolder|destinationFolder|projectStorage|mediaExport/iu,
    );
  });

  it('settles restart/crash files by hash, allocates deterministic conflicts, and never overwrites', async () => {
    const fixture = await seededExport();
    await fixture.exporter.processNext();
    const exported = fixture.holder.runtime.store.getStudioMediaExport(fixture.record.id);
    expect(exported?.status).toBe('exported');
    const firstPath = path.join(fixture.folder, exported?.relativePath ?? 'missing');
    expect(readFileSync(firstPath)).toEqual(PNG);

    const database = new DatabaseSync(fixture.holder.databasePath);
    database
      .prepare(
        "UPDATE studio_media_exports SET status = 'exporting', exported_at = NULL WHERE id = ?",
      )
      .run(fixture.record.id);
    database.close();
    fixture.exporter.recover();
    await fixture.exporter.processNext();
    expect(readdirSync(path.dirname(firstPath))).toHaveLength(1);

    writeFileSync(firstPath, 'external-content', 'utf8');
    const retryDatabase = new DatabaseSync(fixture.holder.databasePath);
    retryDatabase
      .prepare(
        "UPDATE studio_media_exports SET status = 'pending', exported_at = NULL WHERE id = ?",
      )
      .run(fixture.record.id);
    retryDatabase.close();
    await fixture.exporter.processNext();
    const conflicted = fixture.holder.runtime.store.getStudioMediaExport(fixture.record.id);
    expect(conflicted?.relativePath).toMatch(/-conflict01\.png$/u);
    expect(readFileSync(firstPath, 'utf8')).toBe('external-content');
    expect(readFileSync(path.join(fixture.folder, conflicted?.relativePath ?? 'missing'))).toEqual(
      PNG,
    );
  });

  it('reconciles a missing record, excludes invalidated acquisition, and snapshots folder revisions', async () => {
    const fixture = await seededExport();
    const firstDestination = fixture.record.destinationFolder;
    const database = new DatabaseSync(fixture.holder.databasePath);
    database.prepare('DELETE FROM studio_media_exports WHERE id = ?').run(fixture.record.id);
    database.close();
    expect(fixture.holder.runtime.store.reconcileStudioMediaExports()).toBe(1);
    const recovered = fixture.holder.runtime.store.listStudioMediaExports(fixture.projectId)[0];
    expect(recovered?.destinationFolder).toBe(firstDestination);
    const oldSnapshot = { ...recovered };

    const secondFolder = path.join(fixture.holder.root, 'delivery-two');
    mkdirSync(secondFolder);
    const changed = fixture.holder.runtime.store.setStudioProjectStorage({
      projectId: fixture.projectId,
      mediaOutputFolder: secondFolder,
      autoExportGeneratedMedia: true,
      expectedRevision: 2,
    });
    expect(fixture.holder.runtime.store.listStudioMediaExports(fixture.projectId)[0]).toMatchObject(
      {
        destinationFolder: firstDestination,
        projectStorageRevision: 2,
      },
    );
    expect(existsSync(secondFolder)).toBe(true);
    expect(readdirSync(secondFolder)).toHaveLength(0);
    expect(changed.destinationRevision).toBe(3);
    expect(
      fixture.holder.runtime.store.previewExistingStudioMediaExports(fixture.projectId),
    ).toMatchObject({ willQueue: 1 });
    expect(
      fixture.holder.runtime.store.exportExistingStudioMedia({
        projectId: fixture.projectId,
        expectedRevision: changed.revision,
      }),
    ).toEqual({ queued: 1, failed: 0, skipped: 0 });
    expect(fixture.holder.runtime.store.getStudioMediaExport(recovered?.id ?? '')).toEqual(
      oldSnapshot,
    );
  });

  it('never recreates an export for a quarantined acquisition', async () => {
    const fixture = await seededExport();
    fixture.holder.runtime.store.recordAcquisitionCorrection({
      jobId: fixture.jobId,
      assetId: fixture.record.assetId,
      providerResultId: 'result_export',
      reason: 'ACQUIRED_MEDIA_INTENT_MISMATCH',
      evidence: { observedWidth: 1, expectedWidth: 2 },
      recordedBy: 'product_owner_test',
      correlationId: 'corr_invalidate',
    });
    expect(fixture.holder.runtime.store.getStudioMediaExport(fixture.record.id)).toMatchObject({
      status: 'failed',
      safeErrorCode: 'acquisition_invalidated',
    });
    const database = new DatabaseSync(fixture.holder.databasePath);
    database.prepare('DELETE FROM studio_media_exports WHERE id = ?').run(fixture.record.id);
    database.close();
    expect(fixture.holder.runtime.store.reconcileStudioMediaExports()).toBe(0);
    expect(fixture.holder.runtime.store.listStudioMediaExports(fixture.projectId)).toHaveLength(0);
  });

  it('records not_configured without copying and accepts no client-supplied open path', async () => {
    const fixture = await seededExport({ configured: false });
    expect(fixture.record).toMatchObject({ status: 'failed', safeErrorCode: 'not_configured' });
    await expect(
      openRecordedProjectExportFile(fixture.holder.runtime.store, 'C:\\client-supplied-path.png'),
    ).rejects.toMatchObject({ code: 'export_not_openable' });
  });

  it('creates immutable destination history when a folder is configured after capture', async () => {
    const fixture = await seededExport({ configured: false });
    const beforeDatabase = new DatabaseSync(fixture.holder.databasePath, { readOnly: true });
    const oldRow = beforeDatabase
      .prepare('SELECT * FROM studio_media_exports WHERE id = ?')
      .get(fixture.record.id);
    beforeDatabase.close();
    mkdirSync(fixture.folder);
    const storage = fixture.holder.runtime.store.setStudioProjectStorage({
      projectId: fixture.projectId,
      mediaOutputFolder: fixture.folder,
      autoExportGeneratedMedia: false,
      expectedRevision: 1,
    });
    expect(storage).toMatchObject({ revision: 2, destinationRevision: 2 });
    const retried = fixture.holder.runtime.store.retryStudioMediaExport(fixture.record.id);
    expect(retried).toMatchObject({ status: 'pending', projectStorageRevision: 2 });
    expect(retried?.id).not.toBe(fixture.record.id);
    await fixture.exporter.processNext();
    expect(fixture.holder.runtime.store.getStudioMediaExport(retried?.id ?? '')).toMatchObject({
      status: 'exported',
    });
    const readback = new DatabaseSync(fixture.holder.databasePath, { readOnly: true });
    expect(
      readback.prepare('SELECT * FROM studio_media_exports WHERE id = ?').get(fixture.record.id),
    ).toEqual(oldRow);
    readback.close();
  });

  it('keeps destination identity stable for policy, case, and trailing-separator-only saves', async () => {
    const fixture = await seededExport();
    await fixture.exporter.processNext();
    const before = fixture.holder.runtime.store.getStudioProjectStorage(fixture.projectId);
    const disabled = fixture.holder.runtime.store.setStudioProjectStorage({
      projectId: fixture.projectId,
      mediaOutputFolder: fixture.folder,
      autoExportGeneratedMedia: false,
      expectedRevision: before?.revision ?? 0,
    });
    const enabled = fixture.holder.runtime.store.setStudioProjectStorage({
      projectId: fixture.projectId,
      mediaOutputFolder: fixture.folder.toLowerCase(),
      autoExportGeneratedMedia: true,
      expectedRevision: disabled.revision,
    });
    const oneTrailingSeparator = fixture.holder.runtime.store.setStudioProjectStorage({
      projectId: fixture.projectId,
      mediaOutputFolder: `${fixture.folder.toLowerCase()}\\`,
      autoExportGeneratedMedia: true,
      expectedRevision: enabled.revision,
    });
    const twoTrailingSeparators = fixture.holder.runtime.store.setStudioProjectStorage({
      projectId: fixture.projectId,
      mediaOutputFolder: `${fixture.folder}\\\\`,
      autoExportGeneratedMedia: true,
      expectedRevision: oneTrailingSeparator.revision,
    });
    expect(twoTrailingSeparators.destinationRevision).toBe(before?.destinationRevision);
    expect(
      fixture.holder.runtime.store.previewExistingStudioMediaExports(fixture.projectId),
    ).toMatchObject({ alreadyExportedAtCurrentRevision: 1, willQueue: 0 });
    expect(
      fixture.holder.runtime.store.exportExistingStudioMedia({
        projectId: fixture.projectId,
        expectedRevision: twoTrailingSeparators.revision,
      }),
    ).toEqual({ queued: 0, failed: 0, skipped: 1 });
    expect(fixture.holder.runtime.store.listStudioMediaExports(fixture.projectId)).toHaveLength(1);

    const changedDestination = fixture.holder.runtime.store.setStudioProjectStorage({
      projectId: fixture.projectId,
      mediaOutputFolder: 'D:\\Y',
      autoExportGeneratedMedia: true,
      expectedRevision: twoTrailingSeparators.revision,
    });
    expect(changedDestination.destinationRevision).toBe((before?.destinationRevision ?? 0) + 1);
  });

  it('reuses an existing current-revision record when retry starts from old history', async () => {
    const fixture = await seededExport({ configured: false });
    mkdirSync(fixture.folder);
    const storage = fixture.holder.runtime.store.setStudioProjectStorage({
      projectId: fixture.projectId,
      mediaOutputFolder: fixture.folder,
      autoExportGeneratedMedia: true,
      expectedRevision: 1,
    });
    expect(
      fixture.holder.runtime.store.exportExistingStudioMedia({
        projectId: fixture.projectId,
        expectedRevision: storage.revision,
      }),
    ).toEqual({ queued: 1, failed: 0, skipped: 0 });
    const current = fixture.holder.runtime.store
      .listStudioMediaExports(fixture.projectId)
      .find((record) => record.projectStorageRevision === storage.destinationRevision);
    expect(fixture.holder.runtime.store.retryStudioMediaExport(fixture.record.id)?.id).toBe(
      current?.id,
    );
    expect(fixture.holder.runtime.store.listStudioMediaExports(fixture.projectId)).toHaveLength(2);
  });

  it('uses the same filtered eligibility query for capture, retry, and exact asset lookup', async () => {
    const observedFilters: Array<{
      projectId?: string;
      assetId?: string;
      providerResultId?: string;
    }> = [];
    const fixture = await seededExport({
      candidateMatrix: true,
      projectExportEligibilityQueryForTesting(filter) {
        observedFilters.push(filter);
      },
    });
    expect(observedFilters).toContainEqual({
      assetId: fixture.record.assetId,
      providerResultId: 'result_export',
    });

    const database = new DatabaseSync(fixture.holder.databasePath);
    const videoAsset = database
      .prepare("SELECT asset_id FROM provider_results WHERE id = 'result_export_video'")
      .get() as { asset_id: string };
    database
      .prepare(
        `INSERT INTO assets (
           id, project_id, sha256, mime_type, size_bytes, origin, internal_relative_path,
           job_id, run_id, node_run_id, action_attempt_id, created_at, metadata_json
         )
         SELECT 'asset_imported', project_id, ?, 'image/png', 1, 'imported', 'imports\\fixture.png',
                job_id, run_id, node_run_id, action_attempt_id, created_at, '{}'
           FROM assets WHERE id = ?`,
      )
      .run('f'.repeat(64), fixture.record.assetId);
    database.close();
    fixture.holder.runtime.store.recordAcquisitionCorrection({
      jobId: fixture.jobId,
      assetId: videoAsset.asset_id,
      providerResultId: 'result_export_video',
      reason: 'ACQUIRED_MEDIA_INTENT_MISMATCH',
      evidence: { expected: 'usable', observed: 'quarantined' },
      recordedBy: 'product_owner_test',
      correlationId: 'corr_filtered_eligibility',
    });

    const secondProject = await fixture.holder.runtime.application.projectsCreate('Second project');
    fixture.holder.runtime.store.setStudioProjectStorage({
      projectId: secondProject.id,
      mediaOutputFolder: fixture.folder,
      autoExportGeneratedMedia: true,
      expectedRevision: 1,
    });
    const secondJob = await fixture.holder.runtime.application.fakeJobsEnqueue({
      ...kocFixture(secondProject.id),
      workflowId: 'workflow_second_export',
    });
    const secondClaim = fixture.holder.runtime.store.claimNext(
      'export-filter-test',
      60_000,
      'corr_second_claim',
    );
    if (!secondClaim) throw new Error('second fixture claim missing');
    const assets = new ManagedAssetStore(path.join(fixture.holder.root, 'assets'));
    const secondAsset = await assets.putMediaBytes(PNG, 'image/png', '2026-09-22T00:00:04.000Z');
    fixture.holder.runtime.store.registerAsset(secondClaim, secondAsset, {
      candidateOrdinal: 1,
      variant: 'original',
    });
    const secondDatabase = new DatabaseSync(fixture.holder.databasePath);
    secondDatabase.exec(`
      INSERT INTO studio_generation_targets (
        job_id, target_kind, project_id, content_id, scene_order, character_id, created_at
      ) VALUES ('${secondJob.id}', 'library', '${secondProject.id}', NULL, NULL, NULL,
                '2026-09-22T00:00:04.000Z');
      INSERT INTO provider_executions (
        id, job_id, idempotency_key, requested_settings_json, applied_settings_json,
        applied_references_json, authorized_credit_budget, quoted_credits, reserved_credits,
        actual_charged_credits, state, created_at, updated_at
      ) VALUES ('execution_second', '${secondJob.id}', 'second-export-key', '{}', '{}', '[]',
                0, 0, 0, NULL, 'completed', '2026-09-22T00:00:04.000Z',
                '2026-09-22T00:00:04.000Z');
      INSERT INTO provider_results (
        id, job_id, provider_execution_id, provider_result_id, output_index,
        canonical_media_url, asset_id, variant, source_provider_result_id, created_at, updated_at
      ) VALUES ('result_second', '${secondJob.id}', 'execution_second', 'provider-second', 1,
                NULL, NULL, 'original', NULL, '2026-09-22T00:00:04.000Z',
                '2026-09-22T00:00:04.000Z');
    `);
    secondDatabase.close();
    fixture.holder.runtime.store.attachProviderResultAsset(
      secondClaim,
      'result_second',
      secondAsset.assetId,
      null,
    );
    fixture.holder.runtime.store.transitionWithLease(secondClaim, 'succeeded', 'corr_second_done');

    const store = fixture.holder.runtime.store;
    const unfiltered = store.studioExportSourceIdsForTesting();
    expect(store.studioExportSourceIdsForTesting({ assetId: fixture.record.assetId })).toEqual(
      unfiltered.filter((source) => source.assetId === fixture.record.assetId),
    );
    expect(store.studioExportSourceIdsForTesting({ assetId: videoAsset.asset_id })).toEqual([]);
    expect(store.studioExportSourceIdsForTesting({ assetId: 'asset_imported' })).toEqual([]);
    expect(new Set(unfiltered.map((source) => source.projectId))).toEqual(
      new Set([fixture.projectId, secondProject.id]),
    );

    const filteredPlan = store.studioExportEligibilityQueryPlanForTesting({
      assetId: fixture.record.assetId,
      providerResultId: 'result_export',
    });
    expect(filteredPlan.join('\n')).toMatch(/SEARCH result USING (?:COVERING )?INDEX/u);
    expect(filteredPlan.join('\n')).toMatch(/SEARCH asset USING (?:COVERING )?INDEX/u);
    expect(filteredPlan.join('\n')).toMatch(/SEARCH target USING (?:COVERING )?INDEX/u);
    expect(filteredPlan.join('\n')).not.toMatch(/SCAN (?:TABLE )?(?:result|asset|target)\b/u);

    observedFilters.splice(0);
    expect(store.retryStudioMediaExport(fixture.record.id)).toMatchObject({
      id: fixture.record.id,
    });
    expect(observedFilters).toEqual([{ assetId: fixture.record.assetId }]);
  });

  it('previews and idempotently backfills existing eligible media only', async () => {
    const fixture = await seededExport({ configured: false, candidateMatrix: true });
    mkdirSync(fixture.folder);
    const storage = fixture.holder.runtime.store.setStudioProjectStorage({
      projectId: fixture.projectId,
      mediaOutputFolder: fixture.folder,
      autoExportGeneratedMedia: true,
      expectedRevision: 1,
    });
    expect(
      fixture.holder.runtime.store.previewExistingStudioMediaExports(fixture.projectId),
    ).toMatchObject({ eligible: 2, willQueue: 2 });
    expect(
      fixture.holder.runtime.store.exportExistingStudioMedia({
        projectId: fixture.projectId,
        expectedRevision: storage.revision,
      }),
    ).toEqual({ queued: 2, failed: 0, skipped: 0 });
    await fixture.exporter.processNext();
    await fixture.exporter.processNext();
    expect(
      fixture.holder.runtime.store.exportExistingStudioMedia({
        projectId: fixture.projectId,
        expectedRevision: storage.revision,
      }),
    ).toEqual({ queued: 0, failed: 0, skipped: 2 });
  });

  it('shares a fail-closed retryability policy across retry and backfill', async () => {
    const fixture = await seededExport();
    const database = new DatabaseSync(fixture.holder.databasePath);
    database
      .prepare(
        "UPDATE studio_media_exports SET status = 'failed', safe_error_code = 'export_media_type_unsupported' WHERE id = ?",
      )
      .run(fixture.record.id);
    database.close();
    expect(() => fixture.holder.runtime.store.retryStudioMediaExport(fixture.record.id)).toThrow(
      expect.objectContaining({ code: 'export_not_retryable' }),
    );
    expect(
      fixture.holder.runtime.store.previewExistingStudioMediaExports(fixture.projectId),
    ).toMatchObject({ nonRetryableAtCurrentRevision: 1, willQueue: 0 });
    expect(
      fixture.holder.runtime.store.exportExistingStudioMedia({
        projectId: fixture.projectId,
        expectedRevision: 2,
      }),
    ).toEqual({ queued: 0, failed: 0, skipped: 1 });
  });

  it('retries current transient failures in place and refuses exported, unconfigured, or quarantined media', async () => {
    const transient = await seededExport();
    rmSync(transient.folder, { recursive: true, force: true });
    await transient.exporter.processNext();
    mkdirSync(transient.folder);
    expect(
      transient.holder.runtime.store.retryStudioMediaExport(transient.record.id),
    ).toMatchObject({
      id: transient.record.id,
      status: 'pending',
    });
    await transient.exporter.processNext();
    expect(() =>
      transient.holder.runtime.store.retryStudioMediaExport(transient.record.id),
    ).toThrow(expect.objectContaining({ code: 'export_already_exported' }));

    const unconfigured = await seededExport({ configured: false });
    expect(() =>
      unconfigured.holder.runtime.store.retryStudioMediaExport(unconfigured.record.id),
    ).toThrow(expect.objectContaining({ code: 'not_configured' }));

    const quarantined = await seededExport();
    quarantined.holder.runtime.store.recordAcquisitionCorrection({
      jobId: quarantined.jobId,
      assetId: quarantined.record.assetId,
      providerResultId: 'result_export',
      reason: 'ACQUIRED_MEDIA_INTENT_MISMATCH',
      evidence: { expected: 'usable', observed: 'invalid' },
      recordedBy: 'product_owner_test',
      correlationId: 'corr_retry_quarantine',
    });
    expect(() =>
      quarantined.holder.runtime.store.retryStudioMediaExport(quarantined.record.id),
    ).toThrow(expect.objectContaining({ code: 'export_not_eligible' }));
  });

  it('isolates a mixed backfill item so valid candidates around it still export', async () => {
    const fixture = await seededExport({
      configured: false,
      candidateMatrix: true,
      projectExportFaultForTesting(phase, assetId) {
        if (phase === 'backfill' && assetId === 'asset_backfill_c') {
          throw new Error('one unexpected backfill item fault');
        }
      },
    });
    const database = new DatabaseSync(fixture.holder.databasePath);
    database.exec(`
      INSERT INTO assets (
        id, project_id, sha256, mime_type, size_bytes, origin, internal_relative_path,
        job_id, run_id, node_run_id, action_attempt_id, created_at, metadata_json
      )
      SELECT 'asset_backfill_c', project_id, sha256, 'image/png', size_bytes, origin,
             internal_relative_path, job_id, run_id, node_run_id, action_attempt_id,
             '2026-09-22T00:00:03.000Z', '{"candidateOrdinal":3,"variant":"original"}'
        FROM assets WHERE id = (SELECT asset_id FROM provider_results WHERE id = 'result_export');
      INSERT INTO provider_results (
        id, job_id, provider_execution_id, provider_result_id, output_index,
        canonical_media_url, asset_id, variant, source_provider_result_id, created_at, updated_at
      ) VALUES ('result_backfill_c', '${fixture.jobId}', 'execution_export', 'provider-backfill-c',
                5, NULL, 'asset_backfill_c', 'original', NULL,
                '2026-09-22T00:00:03.000Z', '2026-09-22T00:00:03.000Z');
    `);
    database.close();
    mkdirSync(fixture.folder);
    const storage = fixture.holder.runtime.store.setStudioProjectStorage({
      projectId: fixture.projectId,
      mediaOutputFolder: fixture.folder,
      autoExportGeneratedMedia: true,
      expectedRevision: 1,
    });
    expect(
      fixture.holder.runtime.store.exportExistingStudioMedia({
        projectId: fixture.projectId,
        expectedRevision: storage.revision,
      }),
    ).toEqual({ queued: 2, failed: 1, skipped: 0 });
    await fixture.exporter.processNext();
    await fixture.exporter.processNext();
    const current = fixture.holder.runtime.store
      .listStudioMediaExports(fixture.projectId)
      .filter((record) => record.projectStorageRevision === storage.destinationRevision);
    expect(current.filter((record) => record.status === 'exported')).toHaveLength(2);
    expect(
      current.filter((record) => record.safeErrorCode === 'export_capture_failed'),
    ).toHaveLength(1);
  });

  it('contains an injected export-layer capture fault without rolling back attachment or success', async () => {
    const fixture = await seededExport({
      projectExportFaultForTesting(phase) {
        if (phase === 'capture') throw new Error('injected export-only fault');
      },
    });
    expect(fixture.record).toMatchObject({
      status: 'failed',
      safeErrorCode: 'export_capture_failed',
    });
    expect(fixture.holder.runtime.store.getJob(fixture.jobId)?.state).toBe('succeeded');
    const database = new DatabaseSync(fixture.holder.databasePath, { readOnly: true });
    expect(
      database.prepare('SELECT asset_id FROM provider_results WHERE id = ?').get('result_export'),
    ).toEqual({ asset_id: fixture.record.assetId });
    database.close();
  });

  it('fails closed for real-shaped corrupt and unknown SQLite errors at capture and startup reconciliation', async () => {
    const corrupt = Object.assign(new Error('database disk image is malformed'), {
      code: 'ERR_SQLITE_ERROR',
      errcode: 11,
      errstr: 'database disk image is malformed',
    });
    await expect(
      seededExport({
        projectExportFaultForTesting(phase) {
          if (phase === 'capture') throw corrupt;
        },
      }),
    ).rejects.toBe(corrupt);

    const fixture = await seededExport({
      projectExportFaultForTesting(phase) {
        if (phase === 'reconcile') throw corrupt;
      },
    });
    const database = new DatabaseSync(fixture.holder.databasePath);
    database.prepare('DELETE FROM studio_media_exports').run();
    database.close();
    const supervisor = new ProjectExportSupervisor(fixture.exporter);
    expect(() => supervisor.start()).toThrow(corrupt);

    const mismatch = Object.assign(new Error('datatype mismatch'), {
      code: 'ERR_SQLITE_ERROR',
      errcode: 20,
      errstr: 'datatype mismatch',
    });
    await expect(
      seededExport({
        projectExportFaultForTesting(phase) {
          if (phase === 'capture') throw mismatch;
        },
      }),
    ).rejects.toBe(mismatch);
  });

  it('fails closed for a real read-only SQLite error raised inside the export savepoint', async () => {
    let readOnly: DatabaseSync | undefined;
    try {
      await expect(
        seededExport({
          beforeProviderResultAttachment(databasePath) {
            readOnly = new DatabaseSync(databasePath, { readOnly: true });
          },
          projectExportFaultForTesting(phase) {
            if (phase === 'capture') {
              readOnly?.prepare("UPDATE projects SET name = name WHERE id = 'missing'").run();
            }
          },
        }),
      ).rejects.toMatchObject({ code: 'ERR_SQLITE_ERROR', errcode: 8 });
    } finally {
      readOnly?.close();
    }
  });

  it('contains a real SQLite constraint raised by the studio_media_exports insert', async () => {
    const fixture = await seededExport({ configured: false });
    mkdirSync(fixture.folder);
    const storage = fixture.holder.runtime.store.setStudioProjectStorage({
      projectId: fixture.projectId,
      mediaOutputFolder: fixture.folder,
      autoExportGeneratedMedia: true,
      expectedRevision: 1,
    });
    const database = new DatabaseSync(fixture.holder.databasePath);
    database.exec(`
      CREATE TRIGGER test_export_constraint
      BEFORE INSERT ON studio_media_exports
      BEGIN
        SELECT RAISE(ABORT, 'test export constraint');
      END;
    `);
    try {
      expect(fixture.holder.runtime.store.retryStudioMediaExport(fixture.record.id)).toBeNull();
      expect(fixture.holder.runtime.store.getJob(fixture.jobId)?.state).toBe('succeeded');
    } finally {
      database.exec('DROP TRIGGER test_export_constraint');
      database.close();
    }
    expect(fixture.holder.runtime.store.reconcileStudioMediaExports()).toBe(1);
    expect(
      fixture.holder.runtime.store
        .listStudioMediaExports(fixture.projectId)
        .some((record) => record.projectStorageRevision === storage.destinationRevision),
    ).toBe(true);
  });

  it('reconciles candidates row by row when one export item fails', async () => {
    let failedAsset: string | undefined;
    const fixture = await seededExport({
      candidateMatrix: true,
      projectExportFaultForTesting(phase, assetId) {
        if (phase === 'reconcile' && failedAsset === undefined) {
          failedAsset = assetId;
          throw new Error('one bad historical row');
        }
      },
    });
    const database = new DatabaseSync(fixture.holder.databasePath);
    database.prepare('DELETE FROM studio_media_exports').run();
    database.close();
    expect(fixture.holder.runtime.store.reconcileStudioMediaExports()).toBe(2);
    const records = fixture.holder.runtime.store.listStudioMediaExports(fixture.projectId);
    expect(records).toHaveLength(2);
    expect(records.find((record) => record.assetId === failedAsset)).toMatchObject({
      status: 'failed',
      safeErrorCode: 'export_capture_failed',
    });
    expect(records.some((record) => record.status === 'pending')).toBe(true);
  });

  it('treats Explorer spawn as success, types spawn failure, and never launches on mismatch', async () => {
    const fixture = await seededExport();
    await fixture.exporter.processNext();
    const argumentsSeen: string[][] = [];
    await openRecordedProjectExportFolder(
      fixture.holder.runtime.store,
      fixture.record.id,
      async (arguments_) => {
        argumentsSeen.push([...arguments_]);
        // Models Explorer spawning successfully and later exiting 1; exit status is not observed.
      },
    );
    expect(argumentsSeen[0]?.[0]).toBe('/select,');
    await expect(
      openRecordedProjectExportFile(fixture.holder.runtime.store, fixture.record.id, async () => {
        throw new Error('spawn error');
      }),
    ).rejects.toMatchObject({ code: 'explorer_launch_failed' });
    const exported = fixture.holder.runtime.store.getStudioMediaExport(fixture.record.id);
    writeFileSync(path.join(fixture.folder, exported?.relativePath ?? 'missing'), 'tampered');
    let launched = false;
    await expect(
      openRecordedProjectExportFile(fixture.holder.runtime.store, fixture.record.id, async () => {
        launched = true;
      }),
    ).rejects.toMatchObject({ code: 'export_mismatch' });
    expect(launched).toBe(false);
  });

  it('enforces typed filenames, ranges, path grammar, and reparse refusal', async () => {
    expect(
      studioMediaExportRelativePath({
        targetKind: 'content_result',
        sceneOrder: 1,
        generationOrdinal: 3,
        shotOrdinal: null,
        candidateOrdinal: 1,
        mimeType: 'image/png',
      }),
    ).toBe('Images\\scene01-frame_003-candidate01.png');
    expect(
      studioMediaExportRelativePath({
        targetKind: 'content_result',
        sceneOrder: 1,
        generationOrdinal: 18,
        shotOrdinal: 2,
        candidateOrdinal: 1,
        mimeType: 'video/mp4',
      }),
    ).toBe('Videos\\scene01-video_018-shot02-candidate01.mp4');
    expect(
      studioMediaExportRelativePath({
        targetKind: 'character_look',
        sceneOrder: null,
        generationOrdinal: 1,
        shotOrdinal: null,
        candidateOrdinal: 2,
        mimeType: 'image/jpeg',
      }),
    ).toBe('Images\\character-look_001-candidate02.jpg');
    expect(
      studioMediaExportRelativePath({
        targetKind: 'library',
        sceneOrder: null,
        generationOrdinal: 1000,
        shotOrdinal: null,
        candidateOrdinal: 100,
        mimeType: 'image/png',
      }),
    ).toBe('Images\\library_1000-candidate100.png');
    expect(
      studioMediaExportRelativePath({
        targetKind: 'content_result',
        sceneOrder: 100,
        generationOrdinal: 1,
        shotOrdinal: null,
        candidateOrdinal: 1,
        mimeType: 'image/png',
      }),
    ).toBe('Images\\scene100-frame_001-candidate01.png');
    expect(normalizeProjectOutputFolder('Z:\\mapped-drive\\delivery')).toBe(
      'Z:\\mapped-drive\\delivery',
    );
    expect(normalizeProjectOutputFolder('D:\\')).toBe('D:\\');
    expect(normalizeProjectOutputFolder('D:\\X\\')).toBe('D:\\X');
    expect(normalizeProjectOutputFolder('D:\\X\\\\')).toBe('D:\\X');
    expect(normalizeProjectOutputFolder('D:\\a\\\\b\\')).toBe('D:\\a\\b');
    for (const unsafe of [
      'relative\\folder',
      'C:drive-relative',
      'C:\\safe\\..\\escape',
      'C:\\safe\\CON',
      'C:\\safe\\trailing. ',
      '\\\\server\\share',
      '//server/share',
      '\\\\?\\C:\\safe',
      '\\\\.\\C:\\safe',
      '\\??\\C:\\safe',
      `C:\\safe\\control${String.fromCharCode(1)}`,
    ]) {
      expect(() => normalizeProjectOutputFolder(unsafe)).toThrow();
    }

    const fixture = await seededExport();
    const real = path.join(fixture.holder.root, 'real-delivery');
    const junction = path.join(fixture.holder.root, 'junction-delivery');
    mkdirSync(real);
    symlinkSync(real, junction, 'junction');
    fixture.holder.runtime.store.setStudioProjectStorage({
      projectId: fixture.projectId,
      mediaOutputFolder: junction,
      autoExportGeneratedMedia: true,
      expectedRevision: 2,
    });
    const database = new DatabaseSync(fixture.holder.databasePath);
    database
      .prepare(
        "UPDATE studio_media_exports SET destination_folder = ?, status = 'pending' WHERE id = ?",
      )
      .run(junction, fixture.record.id);
    database.close();
    await fixture.exporter.processNext();
    expect(fixture.holder.runtime.store.getStudioMediaExport(fixture.record.id)).toMatchObject({
      status: 'failed',
      safeErrorCode: 'reparse_escape',
    });
  });
});

describe('M06-2d legacy filename compatibility', () => {
  it('legacy and implicit names are byte-identical', () => {
    expect(
      studioMediaExportRelativePath({
        targetKind: 'content_result',
        sceneOrder: 1,
        generationOrdinal: 3,
        shotOrdinal: null,
        candidateOrdinal: 1,
        mimeType: 'video/mp4',
      }),
    ).toBe('Videos\\scene01-video_003-candidate01.mp4');
    expect(
      studioMediaExportRelativePath({
        targetKind: 'storyboard',
        sceneOrder: 1,
        generationOrdinal: 3,
        shotOrdinal: null,
        candidateOrdinal: 1,
        mimeType: 'image/png',
      }),
    ).toBe('Images\\scene01-frame_003-candidate01.png');
    expect(
      studioMediaExportRelativePath({
        targetKind: 'content_result',
        sceneOrder: 1,
        generationOrdinal: 3,
        shotOrdinal: 2,
        candidateOrdinal: 1,
        mimeType: 'video/mp4',
      }),
    ).toBe('Videos\\scene01-video_003-shot02-candidate01.mp4');
  });
});
