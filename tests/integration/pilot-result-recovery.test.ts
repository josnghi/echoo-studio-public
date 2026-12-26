import { unavailableTimelineSources } from '../../packages/persistence/src/film-eligibility';
import { editorFixtureDigest, editorFixtureProbe } from '../helpers/editor';
import { expect, it, vi } from 'vitest';
import {
  commandFixture,
  editorNow,
  coreDocument,
  setupOperations,
} from '../helpers/editor-commands';
import { ResultRecoveryApplication } from '../../packages/application/src/result-recovery';
import { EchooApplication } from '../../packages/application/src/index';
import { FLOW } from '../fixtures/m09c/materials';

it('recovers original delivery into the same generated take without another Create, preserving the observation and prompt', async () => {
  const h = await commandFixture();
  try {
    const project = h.project.projectId,
      now = editorNow;
    const settings = {
      mediaType: 'video',
      model: 'Omni 1.2 Flash',
      aspectRatio: '9:16',
      resolution: '720p',
      duration: '8s',
      batchCount: 1,
    };
    h.run(
      "INSERT INTO workflow_definitions VALUES('recovery_workflow',?,1,'hash','{}','{}',?)",
      project,
      now,
    );
    h.run(
      `INSERT INTO jobs(id,project_id,workflow_id,state,input_hash,input_snapshot_json,cost_estimate_json,fake_scenario,created_at,updated_at,execution_class,origin)
      VALUES('recovery_job',?,'recovery_workflow','manual_review','hash','{}','{}','success',?,?,'live_google_flow','studio')`,
      project,
      now,
      now,
    );
    h.run(
      "INSERT INTO runs(id,job_id,attempt_number,state) VALUES('recovery_run','recovery_job',1,'manual_review')",
    );
    h.run(
      "INSERT INTO node_runs(id,run_id,node_id,state) VALUES('recovery_node','recovery_run','generate','manual_review')",
    );
    h.run(
      "INSERT INTO action_attempts(id,node_run_id,attempt_number,idempotency_key,state,created_at) VALUES('recovery_attempt','recovery_node',1,'recovery_key','manual_review',?)",
      now,
    );
    h.run(
      `INSERT INTO generation_intents(job_id,contract_version,intent_digest,prompt,media_type,model,aspect_ratio,resolution,duration,batch_count,references_json,output_delivery,authorized_credit_budget,created_at)
      VALUES('recovery_job',1,?,'Original saved prompt','video','Omni 1.2 Flash','9:16','720p','8s',1,'[]','provider_original',24,?)`,
      'a'.repeat(64),
      now,
    );
    h.run(
      `INSERT INTO provider_executions(id,job_id,idempotency_key,requested_settings_json,applied_settings_json,applied_references_json,authorized_credit_budget,quoted_credits,reserved_credits,state,created_at,updated_at)
      VALUES('recovery_execution','recovery_job','recovery_key',?,?,'[]',24,24,24,'uncertain',?,?)`,
      JSON.stringify(settings),
      JSON.stringify(settings),
      now,
      now,
    );
    h.run(
      "INSERT INTO provider_candidates VALUES('recovery_candidate','recovery_job','recovery_execution',1,'uncertain',NULL,0,?,?,?)",
      now,
      JSON.stringify({ providerResultObserved: true, providerResultIdentity: 'fe_id_original' }),
      now,
    );
    h.run(
      "INSERT INTO studio_live_job_provider_projects VALUES('recovery_job',?,'google_flow','project','https://flow.google.com/project/project',1,?)",
      project,
      now,
    );
    h.run(
      "INSERT INTO studio_generation_targets(job_id,target_kind,project_id,content_id,scene_order,character_id,created_at,shot_id) VALUES('recovery_job','content_result',?,?,1,NULL,?,NULL)",
      project,
      h.content.id,
      now,
    );
    const key =
      'flow.compose.result:outcome=completed:cohort=bound:expected=1:usable=1:failed=0:slots=1:attribution=attributed:corroborated=1:download_unavailable:variant_count=0';
    h.run(
      "INSERT INTO job_events VALUES('recovery_job',1,'browser_operation_failed','running',NULL,'corr',?,?)",
      JSON.stringify({ elementKey: key }),
      now,
    );
    const download = vi.fn(async () => [
      {
        ordinal: 1,
        providerResultId: 'fe_id_original',
        bytes: new Uint8Array([1]),
        mimeType: 'video/mp4' as const,
        canonicalMediaUrl: null,
      },
    ]);
    const service = new ResultRecoveryApplication({
      repository: h.store,
      download,
      store: async () => ({
        assetId: 'recovery_asset',
        sha256: editorFixtureDigest,
        sizeBytes: 1,
        mimeType: 'video/mp4',
        internalRelativePath: 'recovery.mp4',
        createdAt: now,
      }),
    });
    const target = h.store.resultRecoveryTarget('recovery_job');
    expect(target.candidates).toEqual([{ ordinal: 1, providerResultId: 'fe_id_original' }]);
    const result = await service.recover('recovery_job', 'corr_recover');
    expect(result.state).toBe('succeeded');
    expect(result.assetIds).toEqual(['recovery_asset']);
    expect(download).toHaveBeenCalledOnce();
    expect(h.db.prepare('SELECT count(*) AS n FROM provider_executions').get()?.n).toBe(1);
    expect(h.db.prepare('SELECT count(*) AS n FROM jobs').get()?.n).toBe(1);
    expect(
      h.db
        .prepare(
          "SELECT disposition,provider_result_id FROM provider_candidates WHERE job_id='recovery_job'",
        )
        .get(),
    ).toEqual({ disposition: 'uncertain', provider_result_id: null });
    expect(h.store.listProviderCandidates('recovery_job')[0]).toMatchObject({
      disposition: 'completed',
    });
    expect(() =>
      h.run("UPDATE provider_candidates SET disposition='completed' WHERE id='recovery_candidate'"),
    ).toThrow('PROVIDER_CANDIDATES_APPEND_ONLY');
    expect(h.store.editorLibrary(h.content.id).scenes[0]?.shots[0]?.takes).toEqual(
      expect.arrayContaining([expect.objectContaining({ assetId: 'recovery_asset' })]),
    );
    const app = new EchooApplication(h.store, undefined, {
      liveProviderSupported: false,
      billableActionsSupported: false,
      networkProvidersEnabled: false,
      billableActionsEnabled: false,
      providerCapabilities: [FLOW],
    });
    expect(
      await app.studioAiQcTakeFacts({ contentId: h.content.id, assetId: 'recovery_asset' }),
    ).toMatchObject({
      jobId: 'recovery_job',
      savedPrompt: 'Original saved prompt',
      takeOrigin: 'generated',
    });
    expect(h.store.listProviderExecutions('recovery_job')[0]).toMatchObject({
      quotedCredits: 24,
      reservedCredits: 24,
      actualChargedCredits: null,
    });
    expect(h.store.completeResultRecovery(target, [], 'corr_repeat').assetIds).toEqual([
      'recovery_asset',
    ]);
    // Same bytes may also have been imported manually before recovery; this is not quarantine.
    expect(
      h.store
        .editorLibrary(h.content.id)
        .importedSources?.some((source) => source.sha256 === editorFixtureDigest),
    ).toBe(true);
    h.store.editorCreate(
      {
        ...h.base,
        commandId: 'recovered_source',
        id: 'recovered_source',
        kind: 'generatedSource',
        workspaceId: 'workspace',
        ownerId: 'owner',
        assetId: 'recovery_asset',
        sha256: editorFixtureDigest,
        probe: editorFixtureProbe(),
      },
      'corr',
    );
    h.store.editorCreate(
      {
        ...h.base,
        commandId: 'recovered_segment',
        id: 'recovered_segment',
        kind: 'segment',
        ownerId: 'owner',
        sourceId: 'recovered_source',
        probeProfileDigest: editorFixtureDigest,
        sha256: editorFixtureDigest,
        inPTS: '0',
        outPTS: '300',
        timebase: { num: 1, den: 30 },
        streams: [0],
      },
      'corr',
    );
    const document = coreDocument(1);
    document.clips[0]!.segmentId = 'recovered_segment';
    h.command(setupOperations(document));
    const pins = [
      { timelineId: 'timeline', timelineRevision: h.head().revision, refId: 'scene_recovered' },
    ];
    expect(unavailableTimelineSources(h.db, pins)).toEqual([]);
    h.reopen();
    expect(h.store.listProviderCandidates('recovery_job')[0]?.disposition).toBe('completed');
  } finally {
    h.close();
  }
});

it('refuses recovery when there is no completed/attributed download evidence', async () => {
  const h = await commandFixture();
  try {
    expect(() => h.store.resultRecoveryTarget('missing')).toThrow('This job has no completed');
  } finally {
    h.close();
  }
});

it('uses an explicit Editor shot and its draft for imported footage, and refuses cross-content/project assets', async () => {
  const h = await commandFixture({}, 2);
  try {
    const app = new EchooApplication(h.store, undefined, {
      liveProviderSupported: false,
      billableActionsSupported: false,
      networkProvidersEnabled: false,
      billableActionsEnabled: false,
      providerCapabilities: [FLOW],
    });
    await app.studioGenerationDraftSave({
      contentId: h.content.id,
      sceneOrder: 2,
      targetKind: 'content_result',
      expectedRevision: 0,
      configuration: {
        providerId: 'google_flow',
        model: 'Omni 1.2 Flash',
        aspect: '9:16',
        resolution: '720p',
        duration: '8s',
        batchCount: 1,
        budget: 24,
        videoMode: 'Ingredients',
        promptOverride: 'Saved shot two draft',
        pickedReferenceKeys: [],
        detachedKeys: [],
      },
    });
    await expect(
      app.studioAiQcTakeFacts({ contentId: h.content.id, assetId: 'asset_video' }),
    ).rejects.toThrow('AI_QC_SHOT_CONTEXT_REQUIRED');
    const facts = await app.studioAiQcTakeFacts({
      contentId: h.content.id,
      assetId: 'asset_video',
      shot: { sceneOrder: 2, shotId: 'implicit:2' },
    });
    expect(facts).toMatchObject({
      sceneOrder: 2,
      shotId: 'implicit:2',
      jobId: null,
      takeOrigin: 'imported',
      savedPrompt: 'Saved shot two draft',
      model: 'Omni 1.2 Flash',
    });
    await expect(
      app.studioAiQcTakeFacts({
        contentId: h.content.id,
        assetId: 'asset_video',
        shot: { sceneOrder: 2, shotId: 'missing' },
      }),
    ).rejects.toThrow('AI_QC_SHOT_CONTEXT_REQUIRED');
    const other = await app.studioWorkspacesCreate({
      name: 'Other',
      description: '',
      providerLink: null,
    });
    const otherContent = await app.studioWorkspaceContentsCreate({
      projectId: other.projectId,
      title: 'Other',
      contentDate: '2026-11-16',
      format: { kind: 'video', aspect: '9:16', duration: '8s', resolution: '720p' },
    });
    await expect(
      app.studioAiQcTakeFacts({
        contentId: otherContent.id,
        assetId: 'asset_video',
        shot: { sceneOrder: 2, shotId: 'implicit:2' },
      }),
    ).rejects.toThrow('AI_QC_TAKE_MISSING');
  } finally {
    h.close();
  }
});
