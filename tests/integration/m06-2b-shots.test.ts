import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { EchooApplication } from '../../packages/application/src/index';
import { ManagedAssetStore } from '../../packages/asset-store/src/index';
import {
  KOC_SCRIPT_REVISION_CONFLICT,
  STUDIO_SHOT_TARGET_CONFLICT,
  type ProviderCapabilityView,
  type StudioDraftConfiguration,
} from '../../packages/contracts/src/index';
import { SqliteStore } from '../../packages/persistence/src/index';
import { FakeClock } from '../helpers/runtime';

/**
 * M06-2b — scene shots, the UI slice: the store side (design §1.8 "M06-2b", Amendment A02).
 *
 * Drafts and frames now have a shot. Every assertion here is about which row a shot's draft or frame
 * lives in and which shot reads it back — by the shot's id, through the one resolver — so the tests
 * read the database where "which row" is the claim.
 */

const FLOW: ProviderCapabilityView = {
  contractVersion: 1,
  id: 'google_flow',
  displayName: 'Google Flow',
  kind: 'browser_rpa',
  supported: true,
  capabilities: [
    {
      mediaType: 'video',
      aspectRatios: ['9:16'],
      durations: ['4s', '8s'],
      resolutions: ['720p'],
      models: ['Veo 3.1 - Lite'],
      batchCounts: [1],
      spendsMoney: true,
    },
  ],
  costModel: { kind: 'subscription_credit', unit: 'credit', billable: true },
  readiness: { state: 'unknown', reason: 'not_checked', checkedAt: null },
};

const shotFields = (visualDescription: string, overrides: Record<string, unknown> = {}) => ({
  visualDescription,
  durationSeconds: 8,
  camera: '',
  dialogue: '',
  voiceOver: '',
  onScreenText: '',
  storyboardPrompt: '',
  generationNotes: '',
  ...overrides,
});

const configuration = (model: string): StudioDraftConfiguration => ({
  providerId: 'google_flow',
  model,
  aspect: '9:16',
  resolution: '720p',
  duration: '8s',
  batchCount: 1,
  budget: 40,
  promptOverride: null,
  pickedReferenceKeys: [],
  detachedKeys: [],
});

describe('M06-2b scene shots: drafts and frames per shot', () => {
  const cleanups: Array<() => void> = [];
  afterEach(() => {
    for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  });

  function harness() {
    const root = mkdtempSync(path.join(tmpdir(), 'echoo-m06-2b-'));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    const databasePath = path.join(root, 'echoo.sqlite');
    const store = new SqliteStore(databasePath, new FakeClock());
    cleanups.push(() => store.close());
    const application = new EchooApplication(
      store,
      new ManagedAssetStore(path.join(root, 'assets')),
      {
        liveProviderSupported: false,
        billableActionsSupported: false,
        networkProvidersEnabled: false,
        billableActionsEnabled: false,
        providerCapabilities: [FLOW],
      },
    );
    return { databasePath, store, application };
  }
  type Harness = ReturnType<typeof harness>;

  function withDatabase<T>(databasePath: string, operation: (db: DatabaseSync) => T): T {
    const db = new DatabaseSync(databasePath);
    try {
      db.exec('PRAGMA foreign_keys = ON');
      return operation(db);
    } finally {
      db.close();
    }
  }

  async function studioContent(h: Harness, descriptions: string[] = ['Gốc']) {
    const workspace = await h.application.studioWorkspacesCreate({
      name: 'KOC Đi biển',
      description: '',
      providerLink: null,
    });
    const content = await h.application.studioWorkspaceContentsCreate({
      projectId: workspace.projectId,
      contentDate: '2026-10-14',
      title: 'Đi biển',
      format: { kind: 'video', aspect: '9:16', duration: '8s', resolution: '720p' },
    });
    const empty = h.store.getKocScript(content.scriptId);
    if (!empty) throw new Error('content script missing');
    await h.application.kocScriptsUpdate({
      scriptId: empty.id,
      expectedRevision: empty.revision,
      profileId: empty.profileId,
      title: empty.title,
      brief: '',
      burnSubtitles: false,
      scenes: descriptions.map((description, index) => ({
        order: index + 1,
        description,
        durationSeconds: 8,
      })),
      referenceIds: [],
    });
    return { workspace, content };
  }

  /** A job with a usable image result on `assetId`, and its Studio target. */
  function seedImageJob(
    h: Harness,
    fields: {
      projectId: string;
      contentId: string;
      jobId: string;
      assetIds: string[];
      shotId?: string | null;
      kind?: 'storyboard' | 'content_result';
      createdAt: string;
    },
  ): void {
    const { jobId, createdAt } = fields;
    withDatabase(h.databasePath, (db) => {
      db.prepare(
        `INSERT INTO workflow_definitions (id, project_id, contract_version, input_hash, snapshot_json, plan_json, created_at)
         VALUES (?, ?, 1, 'hash', '{}', '{}', ?)`,
      ).run(`workflow_${jobId}`, fields.projectId, createdAt);
      db.prepare(
        `INSERT INTO jobs (id, project_id, workflow_id, state, input_hash, input_snapshot_json,
           cost_estimate_json, fake_scenario, created_at, updated_at)
         VALUES (?, ?, ?, 'succeeded', 'hash', '{}', '{}', 'success', ?, ?)`,
      ).run(jobId, fields.projectId, `workflow_${jobId}`, createdAt, createdAt);
      db.prepare(
        `INSERT INTO runs (id, job_id, attempt_number, state) VALUES (?, ?, 1, 'succeeded')`,
      ).run(`run_${jobId}`, jobId);
      db.prepare(
        `INSERT INTO node_runs (id, run_id, node_id, state) VALUES (?, ?, 'generate', 'succeeded')`,
      ).run(`node_${jobId}`, `run_${jobId}`);
      db.prepare(
        `INSERT INTO action_attempts (id, node_run_id, attempt_number, idempotency_key, state, created_at)
         VALUES (?, ?, 1, ?, 'succeeded', ?)`,
      ).run(`attempt_${jobId}`, `node_${jobId}`, `key_${jobId}`, createdAt);
      db.prepare(
        `INSERT INTO provider_executions (id, job_id, idempotency_key, requested_settings_json,
           applied_settings_json, applied_references_json, authorized_credit_budget, quoted_credits,
           reserved_credits, actual_charged_credits, state, created_at, updated_at)
         VALUES (?, ?, ?, '{}', '{}', '[]', 0, 0, 0, 0, 'succeeded', ?, ?)`,
      ).run(`execution_${jobId}`, jobId, `key_${jobId}`, createdAt, createdAt);
      for (const [index, assetId] of fields.assetIds.entries()) {
        db.prepare(
          `INSERT INTO assets (id, project_id, sha256, mime_type, size_bytes, origin, internal_relative_path,
             job_id, run_id, node_run_id, action_attempt_id, created_at, metadata_json)
           VALUES (?, ?, ?, 'image/png', 1, 'synthetic_fake', ?, ?, ?, ?, ?, ?, '{}')`,
        ).run(
          assetId,
          fields.projectId,
          createHash('sha256').update(assetId).digest('hex'),
          `aa/${assetId}.png`,
          jobId,
          `run_${jobId}`,
          `node_${jobId}`,
          `attempt_${jobId}`,
          createdAt,
        );
        db.prepare(
          `INSERT INTO provider_results (id, job_id, provider_execution_id, provider_result_id,
             output_index, canonical_media_url, asset_id, variant, source_provider_result_id,
             created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, NULL, ?, 'original', NULL, ?, ?)`,
        ).run(
          `result_${assetId}`,
          jobId,
          `execution_${jobId}`,
          `provider_${assetId}`,
          index + 1,
          assetId,
          createdAt,
          createdAt,
        );
      }
      db.prepare(
        `INSERT INTO studio_generation_targets (job_id, target_kind, project_id, content_id,
           scene_order, character_id, created_at, shot_id)
         VALUES (?, ?, ?, ?, 1, NULL, ?, ?)`,
      ).run(
        jobId,
        fields.kind ?? 'storyboard',
        fields.projectId,
        fields.contentId,
        createdAt,
        fields.shotId ?? null,
      );
    });
  }

  /** Adds shots to the implicit scene 1, materializing its primary. */
  async function threeShots(h: Harness, contentId: string) {
    const two = await h.application.studioShotSave({
      contentId,
      sceneOrder: 1,
      fields: shotFields('Hai'),
    });
    const three = await h.application.studioShotSave({
      contentId,
      sceneOrder: 1,
      fields: shotFields('Ba'),
    });
    const primary = three.shots.find((shot) => shot.isPrimary)!;
    return { primary, second: two.shotId!, third: three.shotId! };
  }

  const draftKey = (contentId: string, shotId?: string) => ({
    contentId,
    sceneOrder: 1,
    targetKind: 'storyboard' as const,
    ...(shotId === undefined ? {} : { shotId }),
  });

  const sceneRows = (h: Harness, table: string) =>
    withDatabase(h.databasePath, (db) => db.prepare(`SELECT * FROM ${table}`).all());

  // ------------------------------------------------------------------------------------- drafts

  it('saved slots survive reload and never change another shot', async () => {
    const h = harness();
    const { content } = await studioContent(h);
    const { primary, second } = await threeShots(h, content.id);
    const primaryConfiguration = configuration('Nano Banana 2');
    await h.application.studioGenerationDraftSave({
      ...draftKey(content.id, primary.shotId),
      expectedRevision: 0,
      configuration: primaryConfiguration,
    });
    const slots = [
      { role: 'location' as const, key: 'reference_beach' },
      { role: 'other' as const, key: 'reference_prop', note: 'Giữ màu xanh' },
    ];
    await h.application.studioGenerationDraftSave({
      ...draftKey(content.id, second),
      expectedRevision: 0,
      configuration: { ...configuration('Nano Banana 2'), referenceSlots: slots },
    });
    // A separate connection reads the actual stored JSON, rather than the save response.
    const reopened = new SqliteStore(h.databasePath, new FakeClock());
    try {
      expect(
        reopened.getStudioGenerationDraft(draftKey(content.id, second))?.configuration
          .referenceSlots,
      ).toEqual(slots);
      expect(
        reopened.getStudioGenerationDraft(draftKey(content.id, primary.shotId))?.configuration,
      ).toEqual(primaryConfiguration);
    } finally {
      reopened.close();
    }
    await h.application.studioGenerationDraftSave({
      ...draftKey(content.id, second),
      expectedRevision: 1,
      configuration: { ...configuration('Nano Banana 2'), referenceSlots: [] },
    });
    expect(
      (await h.application.studioGenerationDraftGet(draftKey(content.id, second)))?.configuration
        .referenceSlots,
    ).toEqual([]);
    expect(
      (await h.application.studioGenerationDraftGet(draftKey(content.id, primary.shotId)))
        ?.configuration,
    ).not.toHaveProperty('referenceSlots');
  });

  it("a non-primary shot's draft is stored by shot id", async () => {
    const h = harness();
    const { content } = await studioContent(h);
    const { second } = await threeShots(h, content.id);
    const saved = await h.application.studioGenerationDraftSave({
      ...draftKey(content.id, second),
      expectedRevision: 0,
      configuration: configuration('Nano Banana 2'),
    });
    expect(saved).toMatchObject({ shotId: second, revision: 1 });
    // The sidecar row, keyed by the shot's id — and nothing on the scene's own draft table.
    expect(
      withDatabase(h.databasePath, (db) =>
        db
          .prepare('SELECT shot_id, target_kind, revision FROM studio_shot_generation_drafts')
          .all(),
      ),
    ).toEqual([{ shot_id: second, target_kind: 'storyboard', revision: 1 }]);
    expect(sceneRows(h, 'studio_generation_drafts')).toEqual([]);
    // Read back by the id; the scene key (the primary's) does not see it.
    expect(
      (await h.application.studioGenerationDraftGet(draftKey(content.id, second)))?.configuration
        .model,
    ).toBe('Nano Banana 2');
    expect(await h.application.studioGenerationDraftGet(draftKey(content.id))).toBeNull();
    // A second save moves the sidecar row's revision, under the same optimistic rule.
    await expect(
      h.application.studioGenerationDraftSave({
        ...draftKey(content.id, second),
        expectedRevision: 0,
        configuration: configuration('Imagen 4'),
      }),
    ).rejects.toMatchObject({ code: 'STUDIO_DRAFT_REVISION_CONFLICT' });
  });

  it("the primary's draft is the scene row", async () => {
    const h = harness();
    const { content } = await studioContent(h);
    const { primary } = await threeShots(h, content.id);
    await h.application.studioGenerationDraftSave({
      ...draftKey(content.id, primary.shotId),
      expectedRevision: 0,
      configuration: configuration('Nano Banana 2'),
    });
    // The primary's draft is written exactly where every draft before shots was: the scene row.
    expect(
      withDatabase(h.databasePath, (db) =>
        db
          .prepare('SELECT content_id, scene_order, target_kind FROM studio_generation_drafts')
          .all(),
      ),
    ).toEqual([{ content_id: content.id, scene_order: 1, target_kind: 'storyboard' }]);
    expect(sceneRows(h, 'studio_shot_generation_drafts')).toEqual([]);
    // Read with or without the primary's id, it is the same row.
    const withId = await h.application.studioGenerationDraftGet(
      draftKey(content.id, primary.shotId),
    );
    const withoutId = await h.application.studioGenerationDraftGet(draftKey(content.id));
    expect(withId?.revision).toBe(1);
    expect(withoutId).toMatchObject({ revision: 1, configuration: withId?.configuration });
    expect(withoutId).not.toHaveProperty('shotId');
  });

  it('a sidecar row for a primary shot is refused by the trigger', async () => {
    const h = harness();
    const { content } = await studioContent(h);
    const { primary } = await threeShots(h, content.id);
    withDatabase(h.databasePath, (db) => {
      expect(() =>
        db
          .prepare(
            `INSERT INTO studio_shot_generation_drafts (shot_id, target_kind, configuration_json,
               created_at, updated_at) VALUES (?, 'storyboard', '{}', 't', 't')`,
          )
          .run(primary.shotId),
      ).toThrow(/STUDIO_SHOT_PRIMARY_USES_SCENE_DRAFT/u);
      expect(() =>
        db
          .prepare(
            `INSERT INTO studio_shot_frames (shot_id, asset_id, provider_id, model, created_at,
               chosen_by) VALUES (?, 'asset_x', 'google_flow', 'm', 't', 'person')`,
          )
          .run(primary.shotId),
      ).toThrow(/STUDIO_SHOT_PRIMARY_USES_SCENE_FRAME/u);
    });
  });

  it("a draft key naming another scene's shot is refused by name", async () => {
    const h = harness();
    const { content } = await studioContent(h, ['Một', 'Hai']);
    const { second } = await threeShots(h, content.id);
    await expect(
      h.application.studioGenerationDraftGet({ ...draftKey(content.id, second), sceneOrder: 2 }),
    ).rejects.toMatchObject({ code: STUDIO_SHOT_TARGET_CONFLICT });
    await expect(
      h.application.studioGenerationDraftSave({
        ...draftKey(content.id, second),
        sceneOrder: 2,
        expectedRevision: 0,
        configuration: configuration('Nano Banana 2'),
      }),
    ).rejects.toMatchObject({ code: STUDIO_SHOT_TARGET_CONFLICT });
  });

  // ------------------------------------------------------------------------- identity under reorder

  it("a reorder in Kịch bản keeps each shot's draft and frame", async () => {
    const h = harness();
    const { workspace, content } = await studioContent(h);
    seedImageJob(h, {
      projectId: workspace.projectId,
      contentId: content.id,
      jobId: 'job_scene',
      assetIds: ['asset_scene'],
      createdAt: '2026-10-14T00:00:01.000Z',
    });
    // The legacy frame: written by a generation before the scene had shots.
    h.store.captureStudioGeneratedAsset('job_scene', 'asset_scene', 'google_flow', 'm', {
      soleUsableCandidate: true,
    });
    const { primary, second, third } = await threeShots(h, content.id);
    for (const [shotId, model] of [
      [second, 'Model of two'],
      [third, 'Model of three'],
    ] as const)
      await h.application.studioGenerationDraftSave({
        ...draftKey(content.id, shotId),
        expectedRevision: 0,
        configuration: configuration(model),
      });
    seedImageJob(h, {
      projectId: workspace.projectId,
      contentId: content.id,
      jobId: 'job_two',
      assetIds: ['asset_two'],
      shotId: second,
      createdAt: '2026-10-14T00:00:02.000Z',
    });
    await h.application.studioSceneFrameChoose({
      contentId: content.id,
      sceneOrder: 1,
      assetId: 'asset_two',
      shotId: second,
    });
    type Owned = { frame: string | null; draft: string | null };
    const owned = async () => {
      const shots = h.store.getStudioContent(content.id)?.sceneDetails?.['1']?.shots ?? [];
      return Object.fromEntries(
        await Promise.all(
          shots.map(async (shot): Promise<[string, Owned]> => [
            shot.shotId,
            {
              frame: shot.storyboardFrame?.assetId ?? null,
              draft:
                (await h.application.studioGenerationDraftGet(draftKey(content.id, shot.shotId)))
                  ?.configuration.model ?? null,
            },
          ]),
        ),
      );
    };
    const before = await owned();
    expect(before).toEqual({
      [primary.shotId]: { frame: 'asset_scene', draft: null },
      [second]: { frame: 'asset_two', draft: 'Model of two' },
      [third]: { frame: null, draft: 'Model of three' },
    });
    // Shot 3 to the top, the primary to the middle, Shot 2 to the bottom.
    const reordered = await h.application.studioShotReorder({
      contentId: content.id,
      sceneOrder: 1,
      shotIds: [third, primary.shotId, second],
    });
    expect(reordered.shots.filter((shot) => !shot.archived).map((shot) => shot.shotId)).toEqual([
      third,
      primary.shotId,
      second,
    ]);
    // Labels moved; every draft and frame stayed with its own shot.
    expect(await owned()).toEqual(before);
  });

  // ----------------------------------------------------------------------------------- frames

  it("a frame can only be chosen from that shot's own outputs", async () => {
    const h = harness();
    const { workspace, content } = await studioContent(h);
    const { primary, second } = await threeShots(h, content.id);
    // Shot 1 (the primary) produced two images; Shot 2 produced one.
    seedImageJob(h, {
      projectId: workspace.projectId,
      contentId: content.id,
      jobId: 'job_primary',
      assetIds: ['asset_primary_a', 'asset_primary_b'],
      createdAt: '2026-10-14T00:00:01.000Z',
    });
    seedImageJob(h, {
      projectId: workspace.projectId,
      contentId: content.id,
      jobId: 'job_second',
      assetIds: ['asset_second'],
      shotId: second,
      createdAt: '2026-10-14T00:00:02.000Z',
    });
    const before = sceneRows(h, 'studio_shot_frames');
    // Shot 1's output as Shot 2's frame: refused by name, nothing written.
    await expect(
      h.application.studioSceneFrameChoose({
        contentId: content.id,
        sceneOrder: 1,
        assetId: 'asset_primary_a',
        shotId: second,
      }),
    ).rejects.toThrow('Ảnh này không đến từ một lần tạo của shot này.');
    expect(sceneRows(h, 'studio_shot_frames')).toEqual(before);
    // …and the other way round: Shot 2's output never becomes the primary's frame, named or not.
    for (const shotId of [primary.shotId, undefined])
      await expect(
        h.application.studioSceneFrameChoose({
          contentId: content.id,
          sceneOrder: 1,
          assetId: 'asset_second',
          ...(shotId ? { shotId } : {}),
        }),
      ).rejects.toThrow('Ảnh này không đến từ một lần tạo của shot này.');
    expect(sceneRows(h, 'studio_storyboard_frames')).toEqual([]);
    // Each shot's own output is accepted, into its own home.
    await h.application.studioSceneFrameChoose({
      contentId: content.id,
      sceneOrder: 1,
      assetId: 'asset_second',
      shotId: second,
    });
    await h.application.studioSceneFrameChoose({
      contentId: content.id,
      sceneOrder: 1,
      assetId: 'asset_primary_b',
      shotId: primary.shotId,
    });
    expect(h.store.frameOf(second)).toMatchObject({ assetId: 'asset_second', chosenBy: 'person' });
    expect(h.store.frameOf(primary.shotId)).toMatchObject({
      assetId: 'asset_primary_b',
      chosenBy: 'person',
    });
    expect(
      withDatabase(h.databasePath, (db) =>
        db.prepare('SELECT content_id, scene_order, asset_id FROM studio_storyboard_frames').all(),
      ),
    ).toEqual([{ content_id: content.id, scene_order: 1, asset_id: 'asset_primary_b' }]);
  });

  it('the person-chosen frame is never replaced by a generation', async () => {
    const h = harness();
    const { workspace, content } = await studioContent(h);
    const { second } = await threeShots(h, content.id);
    seedImageJob(h, {
      projectId: workspace.projectId,
      contentId: content.id,
      jobId: 'job_first_try',
      assetIds: ['asset_first_try'],
      shotId: second,
      createdAt: '2026-10-14T00:00:01.000Z',
    });
    seedImageJob(h, {
      projectId: workspace.projectId,
      contentId: content.id,
      jobId: 'job_four',
      assetIds: ['asset_four_a', 'asset_four_b', 'asset_four_c', 'asset_four_d'],
      shotId: second,
      createdAt: '2026-10-14T00:00:02.000Z',
    });
    seedImageJob(h, {
      projectId: workspace.projectId,
      contentId: content.id,
      jobId: 'job_variation',
      assetIds: ['asset_variation'],
      shotId: second,
      createdAt: '2026-10-14T00:00:03.000Z',
    });
    // A generation with one usable image adopts it into Shot 2's own frame (the sidecar).
    h.store.captureStudioGeneratedAsset('job_first_try', 'asset_first_try', 'google_flow', 'm', {
      soleUsableCandidate: true,
    });
    expect(h.store.frameOf(second)).toMatchObject({
      assetId: 'asset_first_try',
      chosenBy: 'generation',
    });
    // The person looks at four and chooses the third.
    await h.application.studioSceneFrameChoose({
      contentId: content.id,
      sceneOrder: 1,
      assetId: 'asset_four_c',
      shotId: second,
    });
    // One more generation to try a variation returns a single image: it must not replace the choice.
    h.store.captureStudioGeneratedAsset('job_variation', 'asset_variation', 'google_flow', 'm', {
      soleUsableCandidate: true,
    });
    expect(h.store.frameOf(second)).toMatchObject({
      assetId: 'asset_four_c',
      chosenBy: 'person',
      jobId: 'job_four',
    });
    // A person may always choose again, including the variation.
    await h.application.studioSceneFrameChoose({
      contentId: content.id,
      sceneOrder: 1,
      assetId: 'asset_variation',
      shotId: second,
    });
    expect(h.store.frameOf(second)).toMatchObject({
      assetId: 'asset_variation',
      chosenBy: 'person',
    });
    // None of it touched the scene's own row, which is the primary's.
    expect(sceneRows(h, 'studio_storyboard_frames')).toEqual([]);
  });

  // ------------------------------------------------------------------------------ the read model

  it("adding a shot to a legacy scene keeps the scene's frame and draft on Shot 1 (read model)", async () => {
    const h = harness();
    const { workspace, content } = await studioContent(h);
    seedImageJob(h, {
      projectId: workspace.projectId,
      contentId: content.id,
      jobId: 'job_legacy',
      assetIds: ['asset_legacy'],
      createdAt: '2026-10-14T00:00:01.000Z',
    });
    h.store.captureStudioGeneratedAsset('job_legacy', 'asset_legacy', 'google_flow', 'm', {
      soleUsableCandidate: true,
    });
    await h.application.studioGenerationDraftSave({
      ...draftKey(content.id),
      expectedRevision: 0,
      configuration: configuration('Legacy model'),
    });
    const legacy = h.store.getStudioContent(content.id)?.sceneDetails?.['1'];
    expect(legacy).not.toHaveProperty('shots');
    const added = await h.application.studioShotSave({
      contentId: content.id,
      sceneOrder: 1,
      fields: shotFields('Shot 2'),
    });
    const shots = h.store.getStudioContent(content.id)?.sceneDetails?.['1']?.shots ?? [];
    expect(
      shots.map((shot) => [
        shot.shotOrder,
        shot.isPrimary,
        shot.storyboardFrame?.assetId ?? null,
        shot.hasHistory,
      ]),
    ).toEqual([
      [1, true, 'asset_legacy', true],
      [2, false, null, false],
    ]);
    expect(shots[0]?.storyboardFrame).toEqual(legacy?.storyboardFrame);
    expect(
      (await h.application.studioGenerationDraftGet(draftKey(content.id, shots[0]!.shotId)))
        ?.configuration.model,
    ).toBe('Legacy model');
    expect(
      await h.application.studioGenerationDraftGet(draftKey(content.id, added.shotId!)),
    ).toBeNull();
  });

  // --------------------------------------------------------------------------- the implicit shot

  it("an implicit shot save writes the scene's own sources and materializes nothing", async () => {
    const h = harness();
    const { content } = await studioContent(h, ['Một', 'Hai']);
    const script = h.store.getKocScript(content.scriptId)!;
    const saved = await h.application.studioImplicitShotSave({
      contentId: content.id,
      sceneOrder: 2,
      expectedScriptRevision: script.revision,
      fields: shotFields('Hai, đã sửa', {
        durationSeconds: 6,
        camera: 'Close-up',
        storyboardPrompt: 'Opening frame',
        generationNotes: 'Giữ khuôn mặt',
      }),
    });
    expect(saved).toEqual({
      contractVersion: 1,
      contentId: content.id,
      sceneOrder: 2,
      scriptRevision: script.revision + 1,
    });
    const after = h.store.getKocScript(content.scriptId)!;
    expect(after.scenes).toEqual([
      { order: 1, description: 'Một', durationSeconds: 8 },
      { order: 2, description: 'Hai, đã sửa', durationSeconds: 6 },
    ]);
    expect(h.store.getStudioContent(content.id)?.sceneDetails?.['2']).toMatchObject({
      camera: 'Close-up',
      storyboardPrompt: 'Opening frame',
      generationNotes: 'Giữ khuôn mặt',
    });
    expect(h.store.getStudioContent(content.id)?.sceneDetails?.['2']).not.toHaveProperty('shots');
    expect(sceneRows(h, 'studio_shots')).toEqual([]);
    // The script's revision is the expected revision: a stale save keeps nothing.
    await expect(
      h.application.studioImplicitShotSave({
        contentId: content.id,
        sceneOrder: 2,
        expectedScriptRevision: script.revision,
        fields: shotFields('Ghi đè'),
      }),
    ).rejects.toMatchObject({ code: KOC_SCRIPT_REVISION_CONFLICT });
  });

  it('an implicit shot save is refused once the scene is explicit', async () => {
    const h = harness();
    const { content } = await studioContent(h);
    await threeShots(h, content.id);
    const script = h.store.getKocScript(content.scriptId)!;
    await expect(
      h.application.studioImplicitShotSave({
        contentId: content.id,
        sceneOrder: 1,
        expectedScriptRevision: script.revision,
        fields: shotFields('Không được ghi'),
      }),
    ).rejects.toMatchObject({ code: STUDIO_SHOT_TARGET_CONFLICT });
    expect(h.store.getKocScript(content.scriptId)?.revision).toBe(script.revision);
  });
});
