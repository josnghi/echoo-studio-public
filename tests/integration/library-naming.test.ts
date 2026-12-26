import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createRuntime } from '../../apps/control-plane/src/runtime';
import { kocFixture } from '../../packages/testkit/src/index';

describe('LIBRARY-NAMING-01', () => {
  let root: string;
  let runtime: ReturnType<typeof createRuntime>;
  let db: DatabaseSync;
  let projectId: string;
  let contentId: string;
  let shotId: string;
  beforeEach(async () => {
    root = mkdtempSync(path.join(tmpdir(), 'echoo-library-naming-'));
    runtime = createRuntime({
      stateRoot: path.join(root, 'state'),
      assetRoot: path.join(root, 'assets'),
    });
    db = new DatabaseSync(path.join(root, 'state', 'echoo-studio.sqlite'));
    const project = await runtime.application.studioWorkspacesCreate({
      name: 'Naming',
      description: '',
      providerLink: null,
    });
    projectId = project.projectId;
    const content = await runtime.application.studioWorkspaceContentsCreate({
      projectId,
      contentDate: '2026-10-15',
      title: 'Naming scene',
      format: { kind: 'video', aspect: '9:16', duration: '8s', resolution: '720p' },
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
      referenceIds: [],
      scenes: [
        { order: 1, description: 'Scene one', durationSeconds: 8 },
        { order: 2, description: 'Implicit scene', durationSeconds: 8 },
      ],
    });
    await runtime.application.studioShotSave({
      contentId,
      sceneOrder: 1,
      fields: {
        visualDescription: 'Second shot',
        durationSeconds: 8,
        camera: '',
        dialogue: '',
        voiceOver: '',
        onScreenText: '',
        storyboardPrompt: '',
        generationNotes: '',
      },
    });
    shotId = runtime.store
      .listStudioShots(contentId, 1)
      .find((shot) => shot.shotOrder === 2)!.shotId;
  });
  afterEach(async () => {
    db.close();
    await runtime.close();
    rmSync(root, { recursive: true, force: true });
  });

  function seedGenerated(
    assetId: string,
    position: number,
    options: {
      mime?: string;
      shot?: boolean;
      target?: string;
      characterId?: string;
      sceneOrder?: number;
      candidate?: number;
    } = {},
  ) {
    const workflow = { ...kocFixture(projectId), workflowId: 'workflow_' + assetId };
    const enqueued = runtime.store.enqueue(
      {
        workflowId: workflow.workflowId,
        orderedNodeIds: ['node_artifact'],
        inputHash: assetId,
        snapshot: workflow,
      },
      {
        kind: 'free',
        confidence: 'exact',
        estimatedAt: '2026-10-15T00:00:00.000Z',
        source: 'fixture',
      },
      'corr',
    );
    if (enqueued.outcome !== 'created') throw Error('Expected new fake fixture');
    const jobId = enqueued.ids.jobId;
    db.prepare('UPDATE jobs SET created_at = ? WHERE id = ?').run(
      '2026-10-15T00:00:' + String(position).padStart(2, '0') + '.000Z',
      jobId,
    );
    db.prepare(
      'INSERT INTO studio_generation_targets (job_id,target_kind,project_id,content_id,scene_order,character_id,shot_id,created_at) VALUES (?,?,?,?,?,?,?,?)',
    ).run(
      jobId,
      options.target ?? 'content_result',
      projectId,
      options.target ? null : contentId,
      options.target ? null : (options.sceneOrder ?? 1),
      options.characterId ?? null,
      options.shot === false || options.target ? null : shotId,
      '2026-10-15T00:00:00.000Z',
    );
    const run = db.prepare('SELECT id FROM runs WHERE job_id = ?').get(jobId) as { id: string };
    const node = db.prepare('SELECT id FROM node_runs WHERE run_id = ? LIMIT 1').get(run.id) as {
      id: string;
    };
    const attemptId = 'attempt_' + assetId;
    db.prepare(
      "INSERT INTO action_attempts (id,node_run_id,attempt_number,idempotency_key,state,created_at) VALUES (?,?,1,?,'succeeded','2026-10-15T00:00:00.000Z')",
    ).run(attemptId, node.id, assetId);
    db.prepare(
      "INSERT INTO assets (id,project_id,sha256,mime_type,size_bytes,origin,internal_relative_path,job_id,run_id,node_run_id,action_attempt_id,created_at,metadata_json) VALUES (?,?,?,?,7,'live_provider',?,?,?,?,?,'2026-10-15T00:00:00.000Z',?)",
    ).run(
      assetId,
      projectId,
      assetId.padEnd(64, '0'),
      options.mime ?? 'image/png',
      'media/' + assetId,
      jobId,
      run.id,
      node.id,
      attemptId,
      JSON.stringify({ candidateOrdinal: options.candidate ?? 1 }),
    );
    runtime.store.captureStudioGeneratedAsset(jobId, assetId, 'google_flow', 'Nano Banana 2', {
      soleUsableCandidate: false,
    });
    return jobId;
  }
  const items = () => runtime.store.listStudioProjectLibrary(projectId);
  const labelOf = (id: string) => items().find((item) => item.assetId === id)!.label;

  it('a new generated image in an explicit shot is named canh01-shot02-anh03-pa1', () => {
    seedGenerated('asset_one', 1);
    seedGenerated('asset_two', 2);
    seedGenerated('asset_three', 3);
    expect(labelOf('asset_three')).toBe('canh01-shot02-anh03-pa1');
    // Names are recorded once, so a reorder cannot silently rename an existing item.
    db.prepare('UPDATE studio_shots SET shot_order = 3 WHERE shot_id = ?').run(shotId);
    expect(labelOf('asset_three')).toBe('canh01-shot02-anh03-pa1');
    runtime.store.captureStudioGeneratedAsset(
      items()[0]!.generatedFor ? runtime.store.jobsOf(shotId)[0]! : '',
      'asset_one',
      'google_flow',
      'Nano Banana 2',
      { soleUsableCandidate: false },
    );
    expect(labelOf('asset_one')).toBe('canh01-shot02-anh01-pa1');
  });
  it('names videos, implicit scenes and other generations with ASCII context', () => {
    seedGenerated('asset_video', 1, { mime: 'video/mp4' });
    expect(labelOf('asset_video')).toBe('canh01-shot02-video01-pa1');
    seedGenerated('asset_implicit', 2, { shot: false, sceneOrder: 2, candidate: 2 });
    expect(labelOf('asset_implicit')).toBe('canh02-anh01-pa2');
    seedGenerated('asset_noscene', 3, { target: 'library' });
    expect(labelOf('asset_noscene')).toBe('nano-banana-2-20261015-oscene');
  });
  it('a character look uses an ASCII character slug and ordinal', async () => {
    const character = await runtime.application.studioCharactersCreate({
      projectId,
      name: 'Tiểu Hoa',
      invariantTraits: 'Tóc đen dài',
      mimeType: 'image/png',
      bytesBase64: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0]).toString('base64'),
    });
    seedGenerated('asset_look', 1, { target: 'character_look', characterId: character.id });
    expect(labelOf('asset_look')).toBe('nhanvat-tieu-hoa-01');
  });
  it('names are unique within a project with -2 suffixes; an upload keeps its basename', async () => {
    const upload = (n: number) =>
      runtime.application.studioProjectLibraryUpload({
        projectId,
        label: 'images',
        kind: 'product',
        mimeType: 'image/png',
        bytesBase64: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, n]).toString('base64'),
      });
    expect((await upload(1)).label).toBe('images');
    expect((await upload(2)).label).toBe('images-2');
    expect((await upload(3)).label).toBe('images-3');
    const original = items().find((item) => item.label === 'images')!;
    await runtime.application.studioProjectLibraryRename({
      projectId,
      assetId: original.assetId,
      label: 'Customized',
    });
    expect((await upload(4)).label).toBe('images');
  });
  it('rename updates only the label; asset, URL, provenance, exports and slots are unchanged', async () => {
    const jobId = seedGenerated('asset_rename', 1);
    db.prepare(
      "INSERT INTO studio_shot_generation_drafts (shot_id,target_kind,configuration_json,created_at,updated_at) VALUES (?,'content_result',?,'2026-10-15','2026-10-15')",
    ).run(shotId, JSON.stringify({ referenceSlots: [{ role: 'product', key: 'asset_rename' }] }));
    db.prepare(
      "INSERT INTO studio_media_exports (id,project_id,job_id,asset_id,target_kind,scene_order,generation_ordinal,shot_ordinal,candidate_ordinal,media_type,project_storage_revision,destination_folder,relative_path,expected_sha256,expected_size_bytes,status,created_at,updated_at) VALUES ('export',?,?,?,'content_result',1,1,2,1,'image',1,NULL,'original-name.png',?,7,'exported','2026-10-15','2026-10-15')",
    ).run(projectId, jobId, 'asset_rename', 'a'.repeat(64));
    const before = items()[0]!;
    const tables = [
      'assets',
      'studio_generation_targets',
      'studio_shots',
      'studio_media_exports',
      'studio_generation_drafts',
      'studio_shot_generation_drafts',
    ];
    const snapshot = () => tables.map((table) => db.prepare('SELECT * FROM ' + table).all());
    const durableBefore = snapshot();
    const result = await runtime.application.studioProjectLibraryRename({
      projectId,
      assetId: before.assetId,
      label: '  Đạo cụ mới  ',
    });
    expect(result.label).toBe('Đạo cụ mới');
    expect(items()[0]).toEqual({ ...before, label: 'Đạo cụ mới' });
    expect(snapshot()).toEqual(durableBefore);
    expect(db.prepare('SELECT * FROM studio_shot_generation_drafts').all()).toHaveLength(1);
    expect(db.prepare('SELECT * FROM studio_media_exports').all()).toHaveLength(1);
    const audit = db
      .prepare(
        "SELECT safe_payload_json FROM audit_events WHERE operation = 'studio_library_item_renamed'",
      )
      .get() as { safe_payload_json: string };
    expect(JSON.parse(audit.safe_payload_json)).toEqual({
      projectId,
      oldLabel: before.label,
      newLabel: 'Đạo cụ mới',
    });
    await runtime.close();
    runtime = createRuntime({
      stateRoot: path.join(root, 'state'),
      assetRoot: path.join(root, 'assets'),
    });
    expect(labelOf(before.assetId)).toBe('Đạo cụ mới');
    expect(
      (await runtime.application.studioProjectLibraryLink({ projectId, assetId: before.assetId }))
        .label,
    ).toBe('Đạo cụ mới');
  });
  it('rename refuses duplicates, empty and forbidden characters', async () => {
    seedGenerated('asset_a', 1);
    seedGenerated('asset_b', 2);
    const rename = (assetId: string, label: string) =>
      runtime.application.studioProjectLibraryRename({ projectId, assetId, label });
    await rename('asset_a', 'Đạo cụ');
    await expect(rename('asset_b', 'dao CU')).rejects.toMatchObject({
      code: 'STUDIO_LIBRARY_NAME_CONFLICT',
      message: 'Tên này đã có trong thư viện',
    });
    expect(labelOf('asset_b')).toBe('canh01-shot02-anh02-pa1');
    for (const label of [
      '',
      '  ',
      'x'.repeat(121),
      ...Array.from('/\\:*?"<>|', (c) => 'bad' + c + 'name'),
    ])
      await expect(rename('asset_b', label)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(
      runtime.application.studioProjectLibraryRename({
        projectId: 'wrong_project',
        assetId: 'asset_b',
        label: 'Valid',
      }),
    ).rejects.toMatchObject({ code: 'STUDIO_LIBRARY_ITEM_NOT_FOUND' });
    expect((await rename('asset_b', 'Valid')).label).toBe('Valid');
  });
  it('Đặt tên tự động renames only generic labels after confirmation', async () => {
    seedGenerated('asset_old', 1);
    seedGenerated('asset_custom', 2);
    seedGenerated('asset_dup', 3);
    db.prepare(
      "UPDATE studio_project_library_items SET label = 'Generated · Nano Banana 2' WHERE asset_id = 'asset_old'",
    ).run();
    await runtime.application.studioProjectLibraryRename({
      projectId,
      assetId: 'asset_custom',
      label: 'Generated · Custom',
    });
    await runtime.application.studioProjectLibraryRename({
      projectId,
      assetId: 'asset_dup',
      label: 'canh01-shot02-anh01-pa1',
    });
    expect(
      await runtime.application.studioProjectLibraryAutoName({ projectId, confirm: false }),
    ).toEqual({ count: 1 });
    expect(labelOf('asset_old')).toBe('Generated · Nano Banana 2');
    await runtime.application.studioProjectLibraryAutoName({ projectId, confirm: true });
    expect(labelOf('asset_old')).toBe('canh01-shot02-anh01-pa1-2');
    expect(labelOf('asset_custom')).toBe('Generated · Custom');
    expect(
      await runtime.application.studioProjectLibraryAutoName({ projectId, confirm: false }),
    ).toEqual({ count: 0 });
  });
});
