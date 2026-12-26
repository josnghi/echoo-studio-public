import { createHash, randomUUID } from 'node:crypto';
import { qcResult } from '../helpers/ai-qc';
import { ManagedAssetStore } from '../../packages/asset-store/src';
import {
  FfmpegToolchain,
  createSpawnRunner,
  nodeMediaToolingFiles,
} from '../../packages/adapters/src/media-tooling';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, it, vi } from 'vitest';
import { ProductionRunService } from '../../apps/control-plane/src/production-run-service';
import { productionWorkspaceBoardSchema } from '../../packages/contracts/src/production-board';
import {
  createProductionAssembly,
  type ProductionAssemblyPort,
} from '../../apps/control-plane/src/production/assembly';
import { productionCutExecutor } from '../../apps/control-plane/src/production/cut-proposal';
import { preparationFixture } from '../helpers/b1-preparation';
import { liveEngineTestKit } from '../helpers/live-engine';
import { claimLiveForTest } from '../helpers/live-ownership';
import { addMigration049Candidate, copyMigration048Prefix } from '../helpers/migration-049';
import { normalizePromptLineBreaks } from '../../packages/domain/src/prompt-line-breaks';
import { StudioPromptAssistService } from '../../packages/application/src/studio-prompt-assist';
import { generationIntentHash } from '../../packages/application/src/generation-preparation-service';
import {
  DEFAULT_SKILLS_FOLDER,
  FilePromptAssistStorage,
  PRESET_PRODUCER_SKILLS,
  PROMPT_SKILL_FILES,
} from '../../packages/adapters/src/supplier-cli/prompt-assist-storage';
import { detectAgyPath } from '../../packages/adapters/src/supplier-cli/process';
import { replayFixture } from '../fixtures/m09c/replay-port';
import { WorkflowRunService } from '../../packages/application/src/workflow-runtime-service';
import { editorFixtureProbe } from '../helpers/editor';
import { BrowserControlPlaneClient } from '../../packages/loopback-transport/src/browser-client';
import { startLoopbackServer } from '../../packages/loopback-transport/src/server';
import { rawLoopbackRequest } from '../helpers/studio';
import type { ProductionRun } from '../../packages/contracts/src/production-run';
import type { EditorOperation, FilmDocumentV1 } from '../../packages/contracts/src/studio-editor';
import { flowVideoQuote } from '../../packages/contracts/src/flow-video-quote';
import type { GenerationIntent } from '../../packages/contracts/src/live-execution';
import { ProductionBriefJobStore } from '../../apps/control-plane/src/production/brief-job';
import { productionQualityExecutor } from '../../apps/control-plane/src/production/quality';
import { LiveExecutionApplication } from '../../packages/application/src/index';
import { SqliteStore } from '../../packages/persistence/src/index';
import {
  SupplierCliError,
  type SupplierCliPort,
  type SupplierCliResult,
} from '../../packages/contracts/src/supplier-cli';
import type { CountingLiveProviderSession } from '../../apps/browser-worker/src/live-session';
import {
  ADAPTER_DEFINITE_FAILURE,
  ADAPTER_DEFINITE_SUCCESS,
} from '../../packages/contracts/src/index';

const kit = liveEngineTestKit();
const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  kit.cleanup();
});

function profileEstimate(intent: GenerationIntent, ceiling: number) {
  if (intent.settings.mediaType !== 'video') throw new Error('Expected a video fixture');
  return flowVideoQuote(intent.settings, ceiling)!.minimum;
}

async function fixture(
  ceiling: number,
  sceneCount = 2,
  evaluationMode: 'normal' | 'holdout' = 'normal',
  useBrowser = false,
  specifyCount = sceneCount,
) {
  const root = mkdtempSync(path.join(tmpdir(), 'echoo-production-approval-'));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const migrationsDirectory = path.join(root, 'migrations');
  copyMigration048Prefix(migrationsDirectory);
  addMigration049Candidate(migrationsDirectory);
  const f = await preparationFixture(kit, { persistence: { migrationsDirectory }, sceneCount });
  const intent = { ...f.intent, prompt: normalizePromptLineBreaks(f.intent.prompt).trim() };
  f.read.observed.promptDigest = createHash('sha256').update(intent.prompt).digest('hex');
  const engine = { ...f.h, preparations: f.application };
  f.h.application.configurePreparations(f.application);
  const policy = f.h.store.getPresencePolicy();
  f.h.store.setPresencePolicy(
    {
      presenceRequired: false,
      sessionTtlSeconds: policy.sessionTtlSeconds,
      expectedRevision: policy.revision,
    },
    'fixture',
  );
  await f.h.application.preflightRun(f.script.id);
  const service = engine.store.connectProductionCoordinator(
    (storage) => new ProductionRunService(storage, engine),
  );
  const draft = service.create({
    contentId: f.content.id,
    preset: 'film',
    creditCeiling: ceiling,
    approvalValidityHours: 1,
    evaluationMode,
  });
  const planning = service.transition(draft.id, draft.revision, 'planning');
  const review = service.transition(draft.id, planning.revision, 'plan_review');
  service.dispatch('production/record-decision', {
    runId: draft.id,
    expectedRevision: review.revision,
    kind: 'plan_approved',
    reason: 'Fixture',
  });
  const db = new DatabaseSync(path.join(f.h.root, 'echoo.sqlite'));
  cleanups.push(() => db.close());
  const board = service.board(draft.id);
  for (const item of board.items) {
    const shot = engine.store.getStudioShot(item.shotId)!;
    const saved = await engine.application.studioGenerationDraftSave({
      contentId: f.content.id,
      sceneOrder: shot.sceneOrder,
      shotId: shot.shotId,
      targetKind: 'content_result',
      expectedRevision: shot.sceneOrder === 1 ? f.draft.revision : 0,
      configuration: { ...f.draft.configuration, promptOverride: intent.prompt },
    });
    db.prepare(
      "UPDATE production_items SET state='prompt_ready',prompt_draft_revision=?,revision=revision+1 WHERE id=?",
    ).run(saved.revision, item.id);
  }
  const browser = useBrowser ? await productionBrowser(f.h, service) : undefined;
  const specification = {
    runId: draft.id,
    expectedRevision: board.run.revision,
    jobs: board.items.slice(0, specifyCount).map((item) => ({
      itemId: item.id,
      intent,
      estQuote: profileEstimate(intent, ceiling),
    })),
  };
  if (browser) {
    const valid = specification.jobs[0]!;
    for (const [estQuote, code] of [
      [undefined, 'PRODUCTION_INVALID_INPUT'],
      [0, 'PRODUCTION_INVALID_INPUT'],
      [valid.estQuote - 1, 'PRODUCTION_QUOTE_OUT_OF_RANGE'],
      [ceiling + 1, 'PRODUCTION_QUOTE_OUT_OF_RANGE'],
    ] as const) {
      await expect(
        browser.productionAction('production/record-decision', {
          kind: 'specify_jobs',
          ...specification,
          jobs: [{ ...valid, estQuote }],
        }),
      ).rejects.toMatchObject({ code });
    }
    expect(service.board(draft.id).jobs).toEqual([]);
  }
  const prepared = browser
    ? ((await browser.productionAction('production/record-decision', {
        kind: 'specify_jobs',
        ...specification,
      })) as ProductionRun)
    : service.specifyJobs(specification);
  const jobs = service
    .board(draft.id)
    .jobs.map((job) => ({ id: job.id, configDigest: job.configDigest, approvedMax: 100, intent }));
  return {
    ...f,
    service,
    migrationsDirectory,
    browser,
    intent,
    jobs,
    db,
    input: { runId: draft.id, expectedRevision: prepared.revision, jobs },
  };
}

async function productionBrowser(
  h: Awaited<ReturnType<typeof preparationFixture>>['h'],
  service: ProductionRunService,
) {
  const server = await startLoopbackServer({
    stateRoot: path.join(h.root, 'production-browser-state'),
    webRoot: h.root,
    port: 0,
    runtimeAcl: { establishAndVerify: () => undefined },
    initialize: () => ({
      services: h.application,
      decisions: h.decisions,
      production: service.dispatch.bind(service),
      close: async () => {},
    }),
  });
  cleanups.push(() => server.close());
  let cookie = '';
  const client = new BrowserControlPlaneClient({
    fetchImplementation: async (url, init) => {
      const headers = new Headers(init?.headers);
      headers.set('Origin', `http://127.0.0.1:${server.port}`);
      if (cookie) headers.set('Cookie', cookie);
      const reply = await rawLoopbackRequest(server, {
        path: String(url),
        method: init?.method ?? 'GET',
        headers: Object.fromEntries(headers.entries()),
        ...(typeof init?.body === 'string' ? { body: init.body } : {}),
      });
      cookie = reply.headers['set-cookie']?.[0]?.split(';', 1)[0] ?? cookie;
      return new Response(reply.body, { status: reply.status });
    },
  });
  await client.initialize();
  return client;
}

function seedBriefPreset(root: string, preset: 'film' | 'koc') {
  const paths = [
    PRESET_PRODUCER_SKILLS[preset],
    ...PROMPT_SKILL_FILES[preset].filter((file) => file.endsWith('ledger.md')),
  ];
  for (const file of paths) {
    const destination = path.join(root, file);
    mkdirSync(path.dirname(destination), { recursive: true });
    writeFileSync(destination, 'Fixture preset skill or lesson');
  }
}

function counts(db: DatabaseSync) {
  return [
    'approval_requests',
    'production_job_approvals',
    'human_presence_proofs',
    'jobs',
    'live_credit_exposures',
  ].map((table) => Number(db.prepare(`SELECT COUNT(*) AS total FROM ${table}`).get()?.total));
}

it('uses an existing pinned script from draft through Studio client and route', async () => {
  const f = await fixture(150, 1);
  const browser = await productionBrowser(f.h, f.service);
  const run = (await browser.productionAction('production/create', {
    contentId: f.content.id,
    preset: 'koc',
    creditCeiling: 0,
  })) as ProductionRun;
  const read = async () =>
    productionWorkspaceBoardSchema.parse(
      await browser.productionAction('production/board', { contentId: f.content.id }),
    );
  const before = await read();
  expect(before.run).toMatchObject({ id: run.id, state: 'draft' });
  expect(before.canUseExistingScript).toBe(true);
  const initialScript = f.h.store.getKocScript(f.content.scriptId);
  expect(
    await browser.productionAction('production/record-decision', {
      kind: 'plan_approved',
      runId: run.id,
      expectedRevision: run.revision,
      reason: 'Dùng kịch bản hiện có',
    }),
  ).toMatchObject({ id: run.id, state: 'preproduction' });
  const after = await read();
  expect(after.items).toEqual(before.items);
  expect(after.canUseExistingScript).toBe(false);
  expect(after.decisions).toContainEqual(
    expect.objectContaining({
      kind: 'plan_approved',
      actor: 'person',
      refs: [f.content.scriptId],
    }),
  );
  expect(f.h.store.getKocScript(f.content.scriptId)).toEqual(initialScript);
  expect(after.jobs).toEqual([]);

  const stale = (await browser.productionAction('production/create', {
    contentId: f.content.id,
    preset: 'koc',
    creditCeiling: 0,
  })) as ProductionRun;
  f.db
    .prepare('UPDATE studio_shots SET content_revision=content_revision+1 WHERE shot_id=?')
    .run(after.items[0]!.shotId);
  expect((await read()).canUseExistingScript).toBe(false);
  await expect(
    browser.productionAction('production/record-decision', {
      kind: 'plan_approved',
      runId: stale.id,
      expectedRevision: stale.revision,
      reason: 'Use existing',
    }),
  ).rejects.toMatchObject({ code: 'PRODUCTION_PINNED_SCRIPT_UNAVAILABLE' });
});

it('specifies jobs and approves the exact batch through Studio client and route', async () => {
  const f = await fixture(150, 1, 'normal', true);
  expect(f.service.board(f.input.runId).jobs[0]).toMatchObject({
    state: 'specified',
    estQuote: profileEstimate(f.intent, 150),
  });
  const result = await f.browser!.productionAction('production/record-decision', {
    kind: 'approve_batch',
    ...f.input,
  });
  expect(result).toMatchObject({ state: 'producing' });
  expect(f.service.board(f.input.runId).jobs[0]?.state).toBe('approved');
});

it('records the system pause fault in the board and resumes through the existing action', async () => {
  const f = await fixture(150, 1);
  const run = f.service.approveBatch(f.input);
  f.service.reviewDispatcherFault(run.id, 'SQLITE_CORRUPT', 5);
  const halted = productionWorkspaceBoardSchema.parse(
    f.service.dispatch('production/board', { contentId: run.contentId }),
  );
  expect(halted.run.state).toBe('paused');
  expect(halted.pauseFailure).toEqual({ code: 'SQLITE_CORRUPT', count: 5 });
  expect(
    f.db
      .prepare(
        `SELECT run_id AS runId, actor, cause FROM production_events
    WHERE run_id=? AND to_state='paused' AND from_state IS NOT to_state`,
      )
      .get(run.id),
  ).toEqual({ runId: run.id, actor: 'system', cause: 'dispatcher_failure/SQLITE_CORRUPT/5' });
  await f.service.advanceGeneration();
  expect(f.schedule).not.toHaveBeenCalled();
  f.service.dispatch('production/resume', { runId: run.id, expectedRevision: halted.run.revision });
  const resumed = productionWorkspaceBoardSchema.parse(
    f.service.dispatch('production/board', { contentId: run.contentId }),
  );
  expect(resumed.run.state).toBe('producing');
  expect(resumed.pauseFailure).toBeNull();
  await f.service.advanceGeneration();
  expect(f.schedule).toHaveBeenCalledTimes(1);
});

it('reports the active content run and completes an explicit all-omitted run only after both decisions', async () => {
  const f = await fixture(150, 1);
  const run = f.service.approveBatch(f.input);
  const [item] = f.service.board(run.id).items;
  const draft = vi.fn(async (): Promise<never> => {
    throw new Error('A film cannot be built without an accepted take');
  });
  f.service.configureAssembly({ draft });
  await f.service.advanceAssembly();
  expect(draft).not.toHaveBeenCalled();
  expect(f.service.get(run.id).state).toBe('producing');
  f.service.dispatch('production/omit-item', {
    runId: run.id,
    expectedRevision: run.revision,
    itemId: item!.id,
    reason: 'Shot bỏ theo quyết định sản xuất',
  });
  f.clock.advance(2_500);
  await f.service.advanceAssembly();
  const board = productionWorkspaceBoardSchema.parse(
    f.service.dispatch('production/board', { contentId: run.contentId }),
  );
  expect(board.run.state).toBe('awaiting_edit_apply');
  expect(board).toMatchObject({
    draft: null,
    approvals: [{ expiresAt: expect.any(String), hold: { amount: 0, disposition: 'released' } }],
    report: {
      omissions: [{ itemId: item!.id }],
      stageTimes: expect.arrayContaining([{ state: 'producing', elapsedMs: 2_500 }]),
    },
  });
  const act = (kind: string, extras = {}) =>
    f.service.dispatch('production/record-decision', {
      runId: run.id,
      expectedRevision: f.service.get(run.id).revision,
      kind,
      reason: 'Đã xem',
      ...extras,
    });
  expect(() => act('complete_run')).toThrow('PRODUCTION_EXPORT_REQUIRED');
  expect(() => act('use_draft', { assemblyId: 'other-film', timelineRevision: 1 })).toThrow(
    'PRODUCTION_DRAFT_CHANGED',
  );
  expect(act('use_draft', { assemblyId: null, timelineRevision: null })).toMatchObject({
    state: 'finishing',
  });
  act('request_final_review');
  act('final_review');
  expect(act('complete_run')).toMatchObject({ state: 'completed_with_omissions' });
  expect(draft).not.toHaveBeenCalled();
});

it('builds one M09D draft, applies two 041 proposals in one Undo, and requires Film export', async () => {
  const f = await fixture(250, 2);
  kit.promoteLiveSubmitLocator(f.h.store);
  const run = f.service.approveBatch(f.input);
  for (const [index, suffix] of ['a', 'b'].entries()) {
    await f.service.advanceGeneration();
    await f.worker.run(f.schedule.mock.calls[index]![0] as string);
    await f.service.advanceGeneration();
    await kit
      .liveWorkerFor(
        f.h,
        generationSession('success', `fe_id_12345678-1234-4234-8234-123456789ab${suffix}`),
      )
      .processOne();
    await f.service.advanceGeneration();
  }
  const board = f.service.board(run.id);
  const takeIds = board.jobs.map((job) => f.h.store.getJob(job.liveJobId!)!.assetIds[0]!);
  const act = (kind: string, extras = {}) =>
    f.service.dispatch('production/record-decision', {
      runId: run.id,
      expectedRevision: f.service.get(run.id).revision,
      kind,
      reason: 'Đã xem',
      ...extras,
    });
  for (const [index, item] of board.items.entries()) {
    const id = takeIds[index]!;
    const pending = await f.service.admitQc(
      run.id,
      f.service.get(run.id).revision,
      item.id,
      { id, holdout: false },
      [],
    );
    f.service.recordQcUnavailable(run.id, pending.run.revision, item.id, 'failed');
    act('verdict_ref', { itemId: item.id, takeId: id, verdict: 'Đạt' });
  }
  const evidence: Parameters<typeof createProductionAssembly>[1] = {
    take: async (_contentId, take) => {
      expect(takeIds).toContain(take.assetId);
      const probe = editorFixtureProbe();
      probe.evidence = 'ffprobe';
      for (const stream of probe.streams) stream.durationEvidence = 'probe_verified';
      return {
        assetId: take.assetId,
        sha256: take.sha256,
        createdAt: take.jobCreatedAt,
        duration: 10,
        sourceId: f.h.store.editorGeneratedSourceForAsset(take.assetId)?.sourceId ?? null,
        probe,
        human: null,
        ai: null,
        pass0: false,
        edges: [],
        clear: [],
      };
    },
  };
  f.service.configureAssembly(createProductionAssembly(f.h.store, evidence));
  await f.service.advanceAssembly();
  await f.service.advanceAssembly();
  const draft = productionWorkspaceBoardSchema.parse(
    f.service.dispatch('production/board', { contentId: run.contentId }),
  );
  expect(draft.draft).toMatchObject({ title: 'Nháp sản xuất 1' });
  expect(draft.items.map(({ state, acceptedTakeId }) => ({ state, acceptedTakeId }))).toEqual(
    takeIds.map((acceptedTakeId) => ({ state: 'selected', acceptedTakeId })),
  );
  expect(f.h.store.editorLibrary(run.contentId).filmAssemblies).toHaveLength(1);
  const repo = f.h.store.workflowRepository({ verifyEvidenceArtifact: () => true });
  const unused = async (): Promise<never> => {
    throw new Error('Technical QC should not run');
  };
  const workflow = new WorkflowRunService(
    repo,
    { resolveProbe: unused },
    { probe: unused },
    f.clock,
  );
  f.clock.advance(Date.now() - f.clock.now().getTime());
  const sample = replayFixture('valid-agy');
  const cutSupplier = vi.fn<SupplierCliPort['run']>(async (request) => {
    const row = f.db
      .prepare(
        `SELECT outbound_manifest_json AS manifest FROM production_events
      WHERE run_id=? AND cause='agy_dispatch' ORDER BY rowid DESC LIMIT 1`,
      )
      .get(run.id);
    expect(JSON.parse(String(row?.manifest))).toMatchObject({
      step: 'ai_cut',
      categories: ['take_frames'],
      counts: { take_frames: 6 },
      bytes: 42,
    });
    expect(request.context.files).toHaveLength(6);
    expect(request.context.documents).toBeUndefined();
    for (const takeId of takeIds) expect(request.prompt).not.toContain(takeId);
    return {
      ...sample.result,
      requestId: request.requestId,
      json: {
        inSec: 1,
        outSec: 6,
        reasons: ['Giữ chuyển động'],
        risks: [],
        confidence: 'high',
      },
    };
  });
  const store = f.h.store;
  workflow.configureAiCut(
    productionCutExecutor(
      {
        assets: f.h.assets,
        workflow,
        application: f.h.application,
        draftTakeEvidence: (take) => evidence.take(run.contentId, take),
        store: {
          getSystemSettings: () => ({
            ...store.getSystemSettings(),
            ffmpegBinDirectory: 'fixture-tools',
          }),
          getAssetStorage: store.getAssetStorage.bind(store),
          editorLibrary: store.editorLibrary.bind(store),
        },
        aiQcTools: {
          extractAiQcFrames: async (_tools, _media, directory, count, _signal, options) => {
            await Promise.all(
              Array.from({ length: count }, (_, index) =>
                writeFile(path.join(directory, `f${index + 1}.jpg`), 'fixture'),
              ),
            );
            return options?.times ?? [];
          },
        },
      },
      f.h.root,
      () => ({ agyPath: 'fixture-agy', skillsFolder: f.h.root }),
      f.service,
      () => ({
        supplierId: 'agy',
        check: async () => sample.readiness,
        resetAuthState: () => {},
        run: cutSupplier,
      }),
    ),
  );
  f.service.configureQuality({
    workflow,
    media: {
      registerGeneratedSource: async (input) => {
        const { assetId: takeId } = input as { assetId: string };
        const source = f.h.store.editorGeneratedSourceForAsset(takeId)!;
        return {
          schemaVersion: 1,
          sourceId: source.sourceId,
          probeProfileDigest: source.probes[0]!.profileDigest,
          status: 'supported',
          created: 'none',
        };
      },
    },
  });
  await f.service.dispatch('production/record-decision', {
    runId: run.id,
    expectedRevision: draft.run.revision,
    kind: 'request_ai_cut',
    itemIds: board.items.map(({ id }) => id),
  });
  for (const _item of board.items) {
    const claim = repo.claimWork('cut-worker')!;
    expect(claim.kind).toBe('ai_cut_proposal');
    expect(Date.parse(claim.deadlineAt) - f.clock.now().getTime()).toBe(600_000);
    await workflow.execute(claim, new AbortController().signal);
    expect(
      f.db
        .prepare('SELECT slot_id, result_kind FROM studio_workflow_outputs WHERE step_id=?')
        .get(claim.stepId),
    ).toEqual({ slot_id: 'proposal', result_kind: 'ai_cut' });
  }
  const withProposal = productionWorkspaceBoardSchema.parse(
    f.service.dispatch('production/board', { contentId: run.contentId }),
  );
  expect(withProposal.cutProposals.map(({ proposal }) => proposal?.takeId).sort()).toEqual(
    [...takeIds].sort(),
  );
  expect(withProposal.draft?.timelineRevision).toBe(draft.draft?.timelineRevision);
  const original = store.editorRead({ kind: 'timeline', id: draft.draft!.timelineId })!.data
    .document;
  const apply = {
    workflowRunIds: withProposal.cutProposals.map(({ workflowRunId }) => workflowRunId),
    expectedTimelineRevision: withProposal.draft!.timelineRevision,
  };
  const edit = (kind: 'apply_ai_cuts' | 'undo_ai_cuts', extras: object) =>
    f.service.dispatch('production/record-decision', {
      runId: run.id,
      expectedRevision: f.service.get(run.id).revision,
      kind,
      ...extras,
    });
  await expect(
    edit('apply_ai_cuts', {
      ...apply,
      expectedTimelineRevision: apply.expectedTimelineRevision + 1,
    }),
  ).rejects.toThrow('PRODUCTION_DRAFT_CHANGED');
  await edit('apply_ai_cuts', apply);
  const applied = productionWorkspaceBoardSchema.parse(
    f.service.dispatch('production/board', { contentId: run.contentId }),
  );
  expect(applied.cutUndoCommand).toEqual(expect.any(String));
  expect(applied.draft?.timelineRevision).toBe(apply.expectedTimelineRevision + 1);
  expect(applied.cutProposals.every(({ applicable }) => !applicable)).toBe(true);
  expect(
    f.db
      .prepare(
        `SELECT COUNT(*) AS total FROM studio_edit_receipts
    WHERE json_extract(response_json,'$.kind')='applyAiCut'`,
      )
      .get(),
  ).toEqual({ total: 1 });
  expect(
    store.editorRead({ kind: 'timeline', id: draft.draft!.timelineId })!.data.document,
  ).not.toEqual(original);
  edit('undo_ai_cuts', { commandId: applied.cutUndoCommand });
  expect(
    store.editorRead({ kind: 'timeline', id: draft.draft!.timelineId })!.data.document,
  ).toEqual(original);
  const undone = productionWorkspaceBoardSchema.parse(
    f.service.dispatch('production/board', { contentId: run.contentId }),
  );
  expect(undone.draft?.timelineRevision).toBe(apply.expectedTimelineRevision + 2);
  expect(
    undone.cutProposals
      .filter(({ applicable }) => applicable)
      .map(({ workflowRunId }) => workflowRunId),
  ).toEqual(apply.workflowRunIds);
  const editFilm = (commandId: string, operation: EditorOperation) => {
    const head = store.editorRead({ kind: 'timeline', id: undone.draft!.timelineId })!;
    return store.editorCommand(
      {
        schemaVersion: 1,
        actorKind: 'fixture',
        commandId,
        timelineId: head.id,
        expectedTimelineRevision: head.revision,
        expectedHistoryCursorId: head.data.history_cursor_id as string | null,
        operations: [operation],
      },
      commandId,
    );
  };
  const changed = editFilm('remove_take_after_undo', {
    kind: 'removeSceneRef',
    refId: (original as FilmDocumentV1).refs[0]!.refId,
  });
  const changedBoard = f.service.dispatch('production/board', {
    contentId: run.contentId,
  }) as typeof undone;
  expect(changedBoard.cutProposals.filter(({ applicable }) => applicable)).toHaveLength(1);
  await expect(
    edit('apply_ai_cuts', { ...apply, expectedTimelineRevision: changed.revision }),
  ).rejects.toThrow('PRODUCTION_DRAFT_CHANGED');
  const restored = editFilm('restore_take_after_undo', {
    kind: 'restoreRevision',
    revision: undone.draft!.timelineRevision,
  });
  await edit('apply_ai_cuts', { ...apply, expectedTimelineRevision: restored.revision });
  const reapplied = productionWorkspaceBoardSchema.parse(
    f.service.dispatch('production/board', { contentId: run.contentId }),
  );
  expect(reapplied.draft?.timelineRevision).toBe(restored.revision + 1);
  expect(reapplied.cutUndoCommand).not.toBe(applied.cutUndoCommand);
  expect(repo.claimWork('test_after_reapply')).toBeNull();
  edit('undo_ai_cuts', { commandId: reapplied.cutUndoCommand });
  const film = productionWorkspaceBoardSchema.parse(
    f.service.dispatch('production/board', { contentId: run.contentId }),
  ).draft!;
  act('use_draft', { assemblyId: film.assemblyId, timelineRevision: film.timelineRevision });
  expect(f.service.board(run.id).items[0]?.state).toBe('in_film');
  act('request_final_review');
  act('final_review');
  expect(() => act('complete_run')).toThrow('PRODUCTION_EXPORT_REQUIRED');
  expect(f.service.get(run.id).state).toBe('exporting');
  const pins = f.db
    .prepare(
      `SELECT a.owner_id AS ownerId,o.workspace_id AS workspaceId,
    t.assembly_revision AS assemblyRevision FROM studio_assemblies a JOIN studio_edit_owners o ON o.id=a.owner_id
    JOIN studio_timeline_revisions t ON t.assembly_id=a.id WHERE a.id=? AND t.timeline_id=? AND t.revision=?`,
    )
    .get(film.assemblyId, film.timelineId, film.timelineRevision)!;
  const digest = 'a'.repeat(64);
  const now = f.clock.now().toISOString();
  f.db
    .prepare(
      `INSERT INTO studio_render_specs
    VALUES (?,?,?,?,?,?,?,?,?,'muxed','{}',?)`,
    )
    .run(
      digest,
      run.projectId,
      String(pins.workspaceId),
      String(pins.ownerId),
      run.contentId,
      film.assemblyId,
      Number(pins.assemblyRevision),
      film.timelineId,
      film.timelineRevision,
      now,
    );
  f.db
    .prepare(
      `INSERT INTO studio_render_jobs
    (id,project_id,spec_digest,owner_id,purpose,export_name,state,revision,created_at,updated_at)
    VALUES ('fixture-render',?,?,?,'final','production.mp4','completed',1,?,?)`,
    )
    .run(run.projectId, digest, String(pins.ownerId), now, now);
  f.db
    .prepare(
      `INSERT INTO studio_derived_assets
    VALUES ('fixture-film','fixture-render',?,?,?,?,?,'muxed','video/mp4',?,1,'fixture-film.mp4',?)`,
    )
    .run(
      digest,
      String(pins.workspaceId),
      String(pins.ownerId),
      run.projectId,
      run.contentId,
      digest,
      now,
    );
  f.db
    .prepare(
      `INSERT INTO studio_render_exports
    (id,asset_id,destination_revision,relative_path,expected_sha256,expected_size_bytes,state,revision,created_at,updated_at)
    VALUES ('fixture-export','fixture-film',1,'production.mp4',?,1,'exported',1,?,?)`,
    )
    .run(digest, now, now);
  expect(act('complete_run')).toMatchObject({ state: 'completed' });
});

function generationSession(
  mode: 'success' | 'refusal' | 'uncertain' | 'missing output' | 'mismatch',
  resultId: string,
): CountingLiveProviderSession {
  return {
    launches: 0,
    async runGeneration(input) {
      this.launches++;
      await input.onSurfaceReady([]);
      await input.beforeConsequentialAction({
        appliedSettings: input.settings!,
        appliedReferences: (input.references ?? []).map((reference) => ({
          ...reference.intent,
          providerAttachmentId:
            'prepared' in reference
              ? `prepared_sha256_${reference.intent.sha256}`
              : 'fixture_attachment',
        })),
        quotedCredits: mode === 'mismatch' ? 19 : 20,
        referenceIdentities: ['fixture_chip'],
        settingsSignature: 'synthetic settings',
      });
      if (mode === 'refusal')
        return { kind: 'control_not_ready', outcome: ADAPTER_DEFINITE_FAILURE };
      await input.onConsequentialActionStarting();
      if (mode === 'uncertain') throw new Error('Fixture session lost after Create');
      await input.onProviderLifecycle({ state: 'submitted', elapsedMilliseconds: 0 });
      await input.onProviderLifecycle({
        state: 'completed',
        providerResultId: resultId,
        elapsedMilliseconds: 10,
      });
      return {
        kind: 'batch',
        outcome: ADAPTER_DEFINITE_SUCCESS,
        batchOutcome: 'completed',
        accepted: true,
        candidates: [
          {
            ordinal: 1,
            disposition: 'completed',
            providerResultId: resultId,
            failureCopy: null,
            pageSessionOrdinal: 0,
          },
        ],
        outputs:
          mode === 'missing output'
            ? []
            : [
                {
                  candidateOrdinal: 1,
                  providerResultId: resultId,
                  bytes: Buffer.concat([
                    Buffer.from([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]),
                    Buffer.from(resultId),
                  ]),
                  mimeType: 'video/mp4',
                  canonicalMediaUrl: `https://provider.invalid/media/${resultId}`,
                },
              ],
        diagnosticKey: 'flow.compose.result:outcome=completed',
      };
    },
  };
}

it('dispatches two production jobs via the existing worker and counts both acquired takes against the run ceiling', async () => {
  const f = await fixture(250);
  kit.promoteLiveSubmitLocator(f.h.store);
  const run = f.service.approveBatch(f.input);
  await f.service.advanceGeneration();
  for (const index of [0, 1]) {
    const scheduled = f.schedule.mock.calls[index]![0] as string;
    expect((await f.worker.run(scheduled)).state).toBe('ready');
    await f.service.advanceGeneration();
    await f.service.advanceGeneration();
    expect(f.schedule).toHaveBeenCalledTimes(index + 1);
    const session = generationSession(
      'success',
      `fe_id_12345678-1234-4234-8234-123456789ab${index}`,
    );
    expect(await kit.liveWorkerFor(f.h, session).processOne()).toBe(true);
    await f.service.advanceGeneration();
    expect(f.service.board(run.id).items[index]?.state).toBe('qc_pending');
  }
  const board = f.service.board(run.id);
  expect(board.jobs.map(({ state }) => state)).toEqual(['acquired', 'acquired']);
  expect(board.credits).toMatchObject({ reserved: 0, consumed: 200, headroom: 50 });
  expect(board.credits.evidence.filter((entry) => entry.class === 'submitted')).toHaveLength(2);
  expect(board.credits.evidence.filter((entry) => entry.class === 'confirmed_debit')).toEqual([]);
  const item = board.items[0]!;
  const assetId = f.h.store.getJob(board.jobs[0]!.liveJobId!)!.assetIds[0]!;
  const take = { id: assetId, holdout: true };
  const seal = {
    takeId: assetId,
    annotationSha: 'a'.repeat(64),
    fileSha256: f.h.store.getAssetStorage(assetId)!.sha256,
  };
  const wrongFile = await f.service.admitQc(run.id, board.run.revision, item.id, take, [
    { ...seal, fileSha256: 'f'.repeat(64) },
  ]);
  expect(wrongFile.allowed).toBe(false);
  expect(f.service.board(run.id).items[0]?.state).toBe('qc_held');
  expect(
    f.db
      .prepare(
        "SELECT COUNT(*) AS total FROM production_events WHERE run_id=? AND cause='agy_dispatch'",
      )
      .get(run.id),
  ).toEqual({ total: 0 });
  const sealed = await f.service.admitQc(run.id, wrongFile.run.revision, item.id, take, [seal]);
  expect(sealed.allowed).toBe(true);
  expect(f.service.board(run.id).items[0]?.state).toBe('qc_running');
});

it('attaches a same-content take without a job or hold and refuses a foreign, changed or second take', async () => {
  const f = await fixture(250, 1);
  kit.promoteLiveSubmitLocator(f.h.store);
  const original = f.service.approveBatch(f.input);
  await f.service.advanceGeneration();
  await f.worker.run(f.schedule.mock.calls[0]![0] as string);
  await f.service.advanceGeneration();
  await kit
    .liveWorkerFor(f.h, generationSession('success', 'fe_id_12345678-1234-4234-8234-123456789acf'))
    .processOne();
  await f.service.advanceGeneration();
  const acquired = f.service.board(original.id).jobs[0]!;
  const takeId = f.h.store.getJob(acquired.liveJobId!)!.assetIds[0]!;
  const fileSha256 = f.h.store.getAssetStorage(takeId)!.sha256;
  const foreign = await f.h.application.studioWorkspaceContentsCreate({
    projectId: f.workspace.projectId,
    contentDate: '2026-12-01',
    title: 'Foreign take target',
    format: { kind: 'video', aspect: '9:16', duration: '8s', resolution: '720p' },
  });
  await f.h.application.studioScriptImport({
    mode: 'commit',
    contentId: foreign.id,
    strategy: 'replace',
    expectedScriptRevision: f.h.store.getKocScript(foreign.scriptId)!.revision,
    acceptedCharacterIdsBySceneOrder: {},
    sourceText: JSON.stringify({
      schema_version: 'echoo-script-v1',
      content: { title: 'Foreign', media_type: 'video' },
      scenes: [{ order: 1, duration_sec: 8, visual_description: 'Other shot' }],
    }),
  });
  const preproduction = (contentId: string) => {
    const draft = f.service.create({
      contentId,
      preset: 'film',
      creditCeiling: 0,
      evaluationMode: 'holdout',
    });
    const planning = f.service.transition(draft.id, draft.revision, 'planning');
    const review = f.service.transition(draft.id, planning.revision, 'plan_review');
    return f.service.dispatch('production/record-decision', {
      kind: 'plan_approved',
      runId: draft.id,
      expectedRevision: review.revision,
      reason: 'Fixture',
    }) as ProductionRun;
  };
  const source = preproduction(original.contentId);
  const elsewhere = preproduction(foreign.id);
  const request = (run: ProductionRun, hash: string) => ({
    kind: 'attach_take',
    runId: run.id,
    expectedRevision: run.revision,
    itemId: f.service.board(run.id).items[0]!.id,
    takeId,
    fileSha256: hash,
  });
  const browser = await productionBrowser(f.h, f.service);
  const takePicker = productionWorkspaceBoardSchema.parse(
    await browser.productionAction('production/board', { contentId: source.contentId }),
  );
  const settings = f.input.jobs[0]!.intent.settings;
  if (settings.mediaType !== 'video') throw Error('Expected a video fixture');
  expect(takePicker.availableTakes).toContainEqual(
    expect.objectContaining({
      id: takeId,
      durationMs: Number.parseInt(settings.duration, 10) * 1_000,
      durationEstimated: true,
    }),
  );
  const attach = (run: ProductionRun, hash: string) =>
    browser.productionAction(
      'production/record-decision',
      request(run, hash),
    ) as Promise<ProductionRun>;
  const previously = counts(f.db);
  await expect(attach(elsewhere, fileSha256)).rejects.toMatchObject({
    code: 'PRODUCTION_QC_TAKE_CHANGED',
  });
  const wrongHash = (fileSha256[0] === '0' ? '1' : '0') + fileSha256.slice(1);
  await expect(attach(source, wrongHash)).rejects.toMatchObject({
    code: 'PRODUCTION_QC_TAKE_CHANGED',
  });
  const attached = await attach(source, fileSha256);
  await expect(attach(attached, fileSha256)).rejects.toMatchObject({
    code: 'PRODUCTION_TAKE_ALREADY_ASSIGNED',
  });
  const board = f.service.board(source.id);
  expect(board.jobs).toEqual([]);
  expect(counts(f.db)).toEqual(previously);
  expect(board.credits).toMatchObject({ reserved: 0, consumed: 0, headroom: 0 });
  expect(board.decisions).toContainEqual(
    expect.objectContaining({ actor: 'person', refs: ['existing_take', takeId, fileSha256] }),
  );
  expect(board.items[0]?.state).toBe('qc_pending');
  expect(
    f.db
      .prepare(
        "SELECT actor,to_state FROM production_events WHERE run_id=? AND cause='existing_take_attached'",
      )
      .get(source.id),
  ).toEqual({ actor: 'person', to_state: 'acquired' });
  const itemId = board.items[0]!.id;
  const held = await f.service.admitQc(
    source.id,
    attached.revision,
    itemId,
    { id: takeId, holdout: true },
    [],
  );
  expect(held.allowed).toBe(false);
  const admitted = await f.service.admitQc(
    source.id,
    held.run.revision,
    itemId,
    { id: takeId, holdout: true },
    [{ takeId, fileSha256, annotationSha: 'a'.repeat(64) }],
  );
  expect(admitted.allowed).toBe(true);
  expect(f.service.board(source.id).items[0]?.state).toBe('qc_running');
});

it.each(['reused only', 'mixed'] as const)(
  'enters editing with %s takes once every verdict is recorded',
  async (source) => {
    const f = await fixture(250, 2, 'normal', false, 1);
    kit.promoteLiveSubmitLocator(f.h.store);
    const generated = f.service.approveBatch(f.input);
    await f.service.advanceGeneration();
    await f.worker.run(f.schedule.mock.calls[0]![0] as string);
    await f.service.advanceGeneration();
    await kit
      .liveWorkerFor(
        f.h,
        generationSession('success', 'fe_id_12345678-1234-4234-8234-123456789acd'),
      )
      .processOne();
    await f.service.advanceGeneration();
    const original = f.service.board(generated.id);
    const takeId = f.h.store.getJob(original.jobs[0]!.liveJobId!)!.assetIds[0]!;
    const fileSha256 = f.h.store.getAssetStorage(takeId)!.sha256;

    let run = original.run;
    const mixed = source === 'mixed';
    if (!mixed) {
      const draft = f.service.create({
        contentId: run.contentId,
        preset: 'film',
        creditCeiling: 0,
      });
      run = f.service.dispatch('production/record-decision', {
        kind: 'plan_approved',
        runId: draft.id,
        expectedRevision: draft.revision,
        reason: 'Existing script',
      }) as ProductionRun;
    }
    const items = f.service.board(run.id).items;
    run = (await f.service.dispatch('production/record-decision', {
      kind: 'attach_take',
      runId: run.id,
      expectedRevision: run.revision,
      itemId: items[mixed ? 1 : 0]!.id,
      takeId,
      fileSha256,
    })) as ProductionRun;
    if (!mixed) {
      run = f.service.dispatch('production/omit-item', {
        runId: run.id,
        expectedRevision: run.revision,
        itemId: items[1]!.id,
        reason: 'Omit shot',
      }) as ProductionRun;
    }
    for (const item of mixed ? items : items.slice(0, 1)) {
      const admitted = await f.service.admitQc(
        run.id,
        run.revision,
        item.id,
        { id: takeId, holdout: false },
        [],
      );
      run = f.service.recordQcUnavailable(run.id, admitted.run.revision, item.id, 'failed');
      run = f.service.dispatch('production/record-decision', {
        kind: 'verdict_ref',
        runId: run.id,
        expectedRevision: run.revision,
        itemId: item.id,
        takeId,
        verdict: 'Đạt',
        reason: 'Visual review',
      }) as ProductionRun;
    }
    expect(run.state).toBe(mixed ? 'producing' : 'preproduction');
    const stopAfterTransition = new Error('Stop after inspecting draft input');
    const draft = vi.fn(
      async ({ run: passed, takes }: Parameters<ProductionAssemblyPort['draft']>[0]) => {
        expect(passed.state).toBe('editing');
        expect(takes).toHaveLength(mixed ? 2 : 1);
        throw stopAfterTransition;
      },
    );
    f.service.configureAssembly({ draft });
    await expect(
      f.service.advanceAssembly(async (id, _phase, advance) =>
        id === run.id ? { value: await advance() } : null,
      ),
    ).rejects.toBe(stopAfterTransition);
    expect(draft).toHaveBeenCalledTimes(1);
    expect(f.service.get(run.id).state).toBe('editing');
  },
);

const shot2TakeId = 'iasset_22b20c5fb962f3294832f7bf4597f5ab';
const shot2Digest = 'b2ca2f848f794e38090cf2cc88d41a44c1ae1e3bba39880a5fdc592d705b468a';
const shot2Span = { startSeconds: 0.5, endSeconds: 3.5 };

async function runLiveQc(source: string, kind: 'ai_qc_quick' | 'ai_qc_deep', pilot = false) {
  const ffmpeg = process.env.ECHOO_FFMPEG_DIR;
  const agyPath = process.env.ECHOO_AGY_PATH ?? detectAgyPath();
  if (!path.isAbsolute(source) || !ffmpeg || !path.isAbsolute(ffmpeg) || !agyPath)
    throw new Error('Expected a take, FFmpeg directory and agy executable');
  const f = await fixture(0, 1);
  const run = f.service.get(f.input.runId);
  const [item] = f.service.board(run.id).items;
  const store = f.h.store;
  const shot = store.getStudioShot(item!.shotId)!;
  const root = f.h.root;
  const diagnostics = process.env.ECHOO_QC_DIAGNOSTIC_DIR ?? path.join(root, 'qc-diagnostics');
  const id = 'live-' + kind + '-' + randomUUID();
  const timeoutMs = kind === 'ai_qc_quick' ? 600_000 : 900_000;
  const span = pilot ? shot2Span : { startSeconds: 0, endSeconds: 4 };
  const relative = path.basename(source);
  const assets = new ManagedAssetStore(path.dirname(source));
  const sha256 = createHash('sha256')
    .update(await readFile(source))
    .digest('hex');
  if (pilot) expect(sha256).toBe(shot2Digest);
  const asset = {
    projectId: run.projectId,
    mimeType: 'video/mp4',
    internalRelativePath: relative,
    sha256,
    sizeBytes: (await stat(source)).size,
  };
  const execute = productionQualityExecutor(
    {
      assets,
      aiQcTools: new FfmpegToolchain({
        runner: createSpawnRunner(),
        files: nodeMediaToolingFiles(root),
        now: () => new Date(),
      }),
      workflow: { verifyAiDispatch: () => {} },
      store: {
        getSystemSettings: () => ({ ...store.getSystemSettings(), ffmpegBinDirectory: ffmpeg }),
        getAssetStorage: () => (pilot ? null : asset),
        getImportedManagedAssetStorage: () =>
          pilot ? { ...asset, importedAssetId: shot2TakeId, contentId: run.contentId } : null,
      },
    },
    root,
    () => ({ agyPath, skillsFolder: DEFAULT_SKILLS_FOLDER }),
    f.service,
    undefined,
    diagnostics,
  );
  const result = await execute(
    {
      runId: id,
      itemId: item!.id,
      stepId: id,
      attemptId: id,
      owner: 'test',
      ordinal: 1,
      epoch: 1,
      operationKey: id,
      kind,
      deadlineAt: new Date(Date.now() + timeoutMs).toISOString(),
      createdAt: new Date().toISOString(),
      input: {
        schemaVersion: 1,
        productionRunId: run.id,
        itemId: item!.id,
        projectId: run.projectId,
        contentId: run.contentId,
        kind,
        shotId: shot.shotId,
        sceneOrder: shot.sceneOrder,
        workspaceId: id,
        ownerId: id,
        sourceId: id,
        assetId: pilot ? shot2TakeId : id,
        fileSha256: sha256,
        holdout: false,
        seal: null,
        preset: 'koc',
        frameCount: 6,
        riskTagged: pilot,
        span,
      },
    },
    AbortSignal.timeout(timeoutMs),
  ).catch(async (error: unknown) => {
    const { outputPreview: _omitted, ...record } = JSON.parse(
      await readFile(path.join(diagnostics, id + '.json'), 'utf8'),
    );
    console.info('L15_QC_LIVE_FAILURE', JSON.stringify(record));
    throw error;
  });
  const record = JSON.parse(await readFile(path.join(diagnostics, id + '.json'), 'utf8'));
  console.info(
    'L15_QC_LIVE',
    JSON.stringify({
      kind,
      verdict: result.verdict,
      coverage: result.coverage,
      findingFrame: result.findingFrame,
      latencyMs: result.latencyMs,
      stagedBytes: result.stagedBytes,
      supplierContextBytes: record.supplierContextBytes,
      evidenceMs: record.evidenceMs,
      timings: record.timings,
    }),
  );
  expect(record).toMatchObject({
    status: 'completed',
    exitCode: 0,
    timedOut: false,
    parseError: null,
  });
  expect(Buffer.byteLength(record.outputPreview)).toBeLessThanOrEqual(2_048);
  return result;
}

it.runIf(process.env.ECHOO_LIVE_AGY === '1' && Boolean(process.env.ECHOO_QC_TAKE_PATH))(
  'live agy Quick QC uses the shared manual schema on an existing take',
  async () => {
    const result = await runLiveQc(process.env.ECHOO_QC_TAKE_PATH!, 'ai_qc_quick');
    expect(result.frames).toHaveLength(6);
    expect(result.latencyMs).toBeLessThanOrEqual(600_000);
  },
  650_000,
);

it.runIf(process.env.ECHOO_LIVE_AGY === '1' && Boolean(process.env.ECHOO_SHOT2_TAKE_PATH))(
  'live agy pilot shot 2 Quick finishes within its budget',
  async () => {
    const result = await runLiveQc(process.env.ECHOO_SHOT2_TAKE_PATH!, 'ai_qc_quick', true);
    expect(result.frames).toHaveLength(6);
    expect(result.latencyMs).toBeLessThanOrEqual(600_000);
  },
  650_000,
);

it.runIf(process.env.ECHOO_LIVE_AGY === '1' && Boolean(process.env.ECHOO_SHOT2_TAKE_PATH))(
  'live agy pilot shot 2 Deep detects a fault with sufficient coverage',
  async () => {
    const result = await runLiveQc(process.env.ECHOO_SHOT2_TAKE_PATH!, 'ai_qc_deep', true);
    expect(['defect_clear', 'defect_possible']).toContain(result.verdict);
    expect(result.coverage).toMatchObject({
      sufficient: true,
      inspectedRanges: [shot2Span],
      coverageGaps: [],
    });
    expect(
      result.coverage?.windows.some(
        ({ range, verdict }) =>
          verdict.startsWith('defect_') &&
          range.startSeconds < shot2Span.endSeconds &&
          range.endSeconds > shot2Span.startSeconds,
      ),
    ).toBe(true);
  },
  950_000,
);

it.each(['unlisted grid', 'partial review'])('holds and reviews a take (%s)', async (scenario) => {
  const partial = scenario === 'partial review';
  const findingWindow = partial ? 'window-2' : 'window-1';
  const quickFrame = partial
    ? { file: 'f2.jpg', timecode: '00:01.000' }
    : { file: 'f1.jpg', timecode: '00:00.000' };
  const deepFrame = {
    file: `${findingWindow}-grid.jpg`,
    timecode: partial ? '00:01.306' : '00:00.556',
  };
  const f = await fixture(250, 1, 'holdout');
  const { store } = f.h;
  kit.promoteLiveSubmitLocator(store);
  const run = f.service.approveBatch(f.input);
  await f.service.advanceGeneration();
  await f.worker.run(f.schedule.mock.calls[0]![0] as string);
  await f.service.advanceGeneration();
  await kit
    .liveWorkerFor(f.h, generationSession('success', 'fe_id_12345678-1234-4234-8234-123456789abd'))
    .processOne();
  await f.service.advanceGeneration();
  const repo = store.workflowRepository({ verifyEvidenceArtifact: () => true });
  const unused = async (): Promise<never> => {
    throw new Error('Technical QC should not run');
  };
  const workflow = new WorkflowRunService(
    repo,
    { resolveProbe: unused },
    { probe: unused },
    f.clock,
  );
  f.clock.advance(Date.now() - f.clock.now().getTime());
  const sample = replayFixture('valid-agy');
  const qcSupplier: SupplierCliPort = {
    supplierId: 'agy',
    check: async () => sample.readiness,
    resetAuthState: () => {},
    run: vi.fn<SupplierCliPort['run']>(async (request) => {
      const deep = request.context.files?.[0]?.startsWith('window-');
      const manifest = f.db
        .prepare(
          "SELECT outbound_manifest_json AS manifest FROM production_events WHERE run_id=? AND cause='agy_dispatch' ORDER BY rowid DESC LIMIT 1",
        )
        .get(run.id);
      expect(JSON.parse(String(manifest?.manifest))).toMatchObject({
        step: deep ? 'deep_qc' : 'quick_qc',
        categories: ['take_frames'],
      });
      const finding = 'The door flickers';
      const frame = deep ? deepFrame : quickFrame;
      const base = qcResult();
      const result = {
        ...base,
        revisedPrompt: '',
        criteria: deep
          ? {
              ...base.criteria,
              continuity: { ...base.criteria.continuity, frameFiles: [] },
            }
          : base.criteria,
        findings: [
          {
            id: 'finding1',
            criterion: 'physics_motion',
            certainty: deep ? 'clear' : 'possible',
            severity: 'minor',
            frameFile: frame.file,
            relatedFrames: deep ? [`${findingWindow}-end.jpg`] : [],
            timecode: frame.timecode,
            observed: finding,
            whyItMatters: finding,
            suggestedFix: 'Inspect the opening again.',
          },
        ],
      };
      if (deep) {
        expect(request.prompt).toContain('@context/window-1-grid.jpg');
        expect(request.prompt).toContain('criteria.continuity.frameFiles');
        expect(request.jsonTextMode).toBe('fenced');
        expect(request.jsonSchema).toMatchObject({
          required: expect.arrayContaining(['criteria', 'findings']),
        });
        const evidence = JSON.parse(request.context.documents![0]!.text) as {
          windows: Array<{
            samples: number[];
            grid: string;
            startSeconds: number;
            endSeconds: number;
          }>;
        };
        expect(evidence.windows[0]).toMatchObject({
          grid: 'window-1-grid.jpg',
          startSeconds: 0,
          endSeconds: partial ? 1.25 : 1,
        });
        expect(evidence.windows).toHaveLength(partial ? 2 : 1);
        const samples = evidence.windows[0]!.samples;
        expect(samples).toHaveLength(partial ? 9 : 8);
        expect(samples[1]! - samples[0]!).toBeCloseTo(1 / 7.2, 6);
        return {
          ...sample.result,
          requestId: request.requestId,
          json: result,
          status: 'completed',
          error: null,
          text: '```json\n' + JSON.stringify(result) + '\n```',
        };
      }
      return { ...sample.result, requestId: request.requestId, json: result };
    }),
  };
  const evaluate = vi.fn(
    productionQualityExecutor(
      {
        assets: f.h.assets,
        workflow,
        store: {
          getSystemSettings: () => ({
            ...store.getSystemSettings(),
            ffmpegBinDirectory: 'fixture-tools',
          }),
          getAssetStorage: store.getAssetStorage.bind(store),
          getImportedManagedAssetStorage: store.getImportedManagedAssetStorage.bind(store),
        },
        aiQcTools: {
          extractAiQcFrames: async (_tools, _media, directory, count, _signal, options) => {
            await Promise.all(
              Array.from({ length: count }, (_, index) =>
                writeFile(path.join(directory, `f${index + 1}.jpg`), 'fixture'),
              ),
            );
            return options?.times ?? Array.from({ length: count }, (_, index) => index);
          },
          tileAiQcFrames: async (_tools, directory) =>
            writeFile(path.join(directory, 'grid.jpg'), 'fixture'),
        },
      },
      f.h.root,
      () => ({ agyPath: 'fixture-agy', skillsFolder: f.h.root }),
      f.service,
      () => qcSupplier,
      path.join(f.h.root, 'qc-diagnostics'),
    ),
  );
  workflow.configureAiQc(evaluate);
  f.service.configureQuality({
    workflow,
    media: {
      registerGeneratedSource: async (raw) => {
        const input = raw as Parameters<typeof store.editorRegisterProbedSource>[0];
        const asset = store.getAssetStorage(input.assetId)!;
        const probe = editorFixtureProbe();
        probe.evidence = 'ffprobe';
        for (const stream of probe.streams) stream.durationEvidence = 'probe_verified';
        store.editorRegisterProbedSource(
          { ...input, kind: 'generatedSource', sha256: asset.sha256, probe },
          'fixture-production-qc',
        );
        return {
          schemaVersion: 1,
          sourceId: input.id,
          probeProfileDigest: probe.profileDigest,
          status: 'supported',
          created: 'source',
        };
      },
    },
  });
  await f.service.advanceQuality();
  const held = f.service.board(run.id);
  const item = held.items[0]!;
  const takeId = store.getJob(held.jobs[0]!.liveJobId!)!.assetIds[0]!;
  const seal = {
    runId: run.id,
    expectedRevision: held.run.revision,
    kind: 'seal_take',
    itemId: item.id,
    takeId,
    fileSha256: store.getAssetStorage(takeId)!.sha256,
    annotationSha: 'b'.repeat(64),
  };
  expect(item.state).toBe('qc_held');
  expect(() =>
    f.service.dispatch('production/record-decision', { ...seal, fileSha256: 'c'.repeat(64) }),
  ).toThrow('PRODUCTION_QC_TAKE_CHANGED');
  await f.service.advanceQuality();
  expect(repo.claimWork('fixture-worker')).toBeNull();
  expect(evaluate).not.toHaveBeenCalled();
  expect(qcSupplier.run).not.toHaveBeenCalled();
  f.service.dispatch('production/record-decision', seal);
  for (const kind of ['ai_qc_quick', 'ai_qc_deep']) {
    await f.service.advanceQuality();
    const claim = repo.claimWork('fixture-worker')!;
    expect(claim.kind).toBe(kind);
    await workflow.execute(claim, new AbortController().signal);
  }
  await f.service.advanceQuality();
  const advised = f.service.board(run.id);
  expect(advised.items[0]).toMatchObject({ state: 'awaiting_verdict', acceptedTakeId: null });
  expect(advised.quality).toContainEqual(
    expect.objectContaining({
      kind: 'ai_qc_quick',
      frames: expect.arrayContaining([{ file: 'f1.jpg', timecode: '00:00.000' }]),
    }),
  );
  expect(advised.quality).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        kind: 'ai_qc_quick',
        verdict: 'defect_possible',
        finding: 'The door flickers',
        findingFrame: quickFrame,
        stagedBytes: expect.any(Number),
      }),
      expect.objectContaining({
        kind: 'ai_qc_deep',
        verdict: 'defect_clear',
        finding: 'The door flickers',
        findingFrame: deepFrame,
        coverage: expect.objectContaining({
          sufficient: !partial,
          inspectedRanges: partial
            ? [{ startSeconds: 0.75, endSeconds: 2 }]
            : [{ startSeconds: 0, endSeconds: 1 }],
          coverageGaps: partial ? [{ startSeconds: 0, endSeconds: 0.75 }] : [],
          windows: partial
            ? [
                { range: { startSeconds: 0, endSeconds: 1.25 }, verdict: 'insufficient' },
                { range: { startSeconds: 0.75, endSeconds: 2 }, verdict: 'defect_clear' },
              ]
            : [{ range: { startSeconds: 0, endSeconds: 1 }, verdict: 'defect_clear' }],
        }),
      }),
    ]),
  );
  const verdict = {
    runId: run.id,
    expectedRevision: advised.run.revision,
    kind: 'verdict_ref',
    itemId: item.id,
    takeId,
    verdict: 'Loại',
    reason: 'Door moves between frames',
  };
  expect(() =>
    f.service.dispatch('production/record-decision', { ...verdict, takeId: 'different-take' }),
  ).toThrow('PRODUCTION_TRANSITION_REFUSED');
  f.service.dispatch('production/record-decision', verdict);
  const rejected = f.service.board(run.id);
  expect(rejected.items[0]?.state).toBe('rejected');
  const supplier: SupplierCliPort = {
    supplierId: 'agy',
    check: async () => sample.readiness,
    resetAuthState: () => {},
    run: async (request) => {
      const manifest = f.db
        .prepare(
          "SELECT outbound_manifest_json FROM production_events WHERE run_id=? AND cause='agy_dispatch' ORDER BY rowid DESC LIMIT 1",
        )
        .get(run.id);
      expect(JSON.parse(String(manifest?.outbound_manifest_json))).toMatchObject({
        step: 'repair',
        categories: ['prompts', 'qc_findings'],
      });
      expect(request.prompt).toContain('The door flickers');
      const facts = JSON.parse(request.prompt.split('Facts:\n')[1]!.split('\nRepair')[0]!) as {
        requiredLabels: string[];
      };
      return {
        ...sample.result,
        requestId: request.requestId,
        json: {
          ...(sample.result.json as object),
          changes: ['Giữ cửa mở trong cảnh'],
          positiveText: `Cửa mở suốt cảnh. ${facts.requiredLabels.join(', ')}.`,
          lesson: { symptom: 'Cửa giật', rootCause: 'Chuyển động chưa liền', fix: 'Giữ cửa mở' },
        },
      };
    },
  };
  const assistStorage = new FilePromptAssistStorage(
    path.join(f.h.root, 'fixture-assist'),
    () => 'fixture-agy',
  );
  const assist = new StudioPromptAssistService(
    assistStorage,
    (input) => f.h.application.studioPromptAssistContext(input),
    () => supplier,
  );
  f.service.configurePlanning(f.h.root, assist, () => supplier);
  const repair = await f.service.draftRepair({
    runId: run.id,
    expectedRevision: rejected.run.revision,
    kind: 'draft_repair',
    itemId: item.id,
    takeId,
    reason: verdict.reason,
    workflowRunId: advised.quality!.find(({ kind }) => kind === 'ai_qc_deep')!.workflowRunId,
  });
  const retakeIntent = { ...f.intent, prompt: repair.prompt };
  const updated = f.service.specifyRetake({
    runId: run.id,
    expectedRevision: repair.run.revision,
    kind: 'specify_retake',
    repairId: repair.repairId,
    intent: retakeIntent,
    estQuote: profileEstimate(retakeIntent, run.creditCeiling),
  });
  const retake = f.service.board(run.id).jobs.find(({ kind }) => kind === 'retake')!;
  expect(retake).toMatchObject({
    state: 'specified',
    approvalRequestId: null,
    liveJobId: null,
    parentTakeId: takeId,
  });
  await f.service.advanceGeneration();
  expect(f.schedule).toHaveBeenCalledTimes(1);
  f.service.approveBatch({
    runId: run.id,
    expectedRevision: updated.revision,
    jobs: [
      { id: retake.id, configDigest: retake.configDigest, approvedMax: 100, intent: retakeIntent },
    ],
  });
  expect(
    f.service.board(run.id).jobs.find(({ kind }) => kind === 'retake')?.approvalRequestId,
  ).not.toBe(held.jobs[0]?.approvalRequestId);
});

it('recovers a process crash after the durable Create boundary without attempting a second Create', async () => {
  const f = await fixture(150, 1);
  const run = f.service.approveBatch(f.input);
  await f.service.advanceGeneration();
  await f.worker.run(f.schedule.mock.calls[0]![0] as string);
  await f.service.advanceGeneration();
  const store = f.h.store;
  const claim = claimLiveForTest(store, 'fixture-crashed-worker', 30_000, 'fixture')!;
  const { intentDigest, settings, references } = store.getGenerationIntent(claim.jobId)!;
  const reservation = store.beginLiveGeneration(claim, intentDigest, 'fixture');
  if (reservation.decision !== 'execute') throw new Error('Expected the first worker permit');
  const execution = store.authorizeProviderSubmit(
    claim,
    reservation.idempotencyKey,
    {
      settings,
      references: references.map((reference) => ({
        ...reference,
        providerAttachmentId:
          'sha256' in reference ? `prepared_sha256_${reference.sha256}` : 'fixture_provider_asset',
      })),
      quotedCredits: 20,
    },
    'fixture',
  );
  store.startLiveProviderSubmit(claim, execution.id, 'fixture');
  f.clock.advance(30_001);
  const reopened = new SqliteStore(path.join(f.h.root, 'echoo.sqlite'), f.clock, {
    migrationsDirectory: f.migrationsDirectory,
  });
  cleanups.push(() => reopened.close());
  new LiveExecutionApplication(reopened, f.h.runtimeTruth);
  expect(reopened.recoverExpired('fixture-restart')).toBe(1);
  await f.service.advanceGeneration();
  expect(f.service.board(run.id).jobs[0]?.state).toBe('uncertain');
  expect(reopened.getLiveCreditExposure(claim.jobId)).toMatchObject({
    disposition: 'unresolved',
    heldAmount: 100,
  });
  expect(claimLiveForTest(reopened, 'fixture-new-worker', 30_000, 'fixture')).toBeNull();
  expect(() =>
    store.completeExternalRequest(claim, ADAPTER_DEFINITE_SUCCESS, null, 'fixture'),
  ).toThrow(expect.objectContaining({ code: 'STALE_LEASE' }));
});

it.each(['refusal', 'uncertain', 'missing output', 'mismatch'] as const)(
  'reconciles %s through the production dispatcher without duplicate worker execution',
  async (mode) => {
    const f = await fixture(150, 1);
    kit.promoteLiveSubmitLocator(f.h.store);
    const run = f.service.approveBatch(f.input);
    await f.service.advanceGeneration();
    const prepared = await f.worker.run(f.schedule.mock.calls[0]![0] as string);
    expect(prepared.state).toBe('ready');
    await f.service.advanceGeneration();
    const session = generationSession(mode, 'fe_id_12345678-1234-4234-8234-123456789abc');
    const worker = kit.liveWorkerFor(f.h, session);
    expect(await worker.processOne()).toBe(true);
    await f.service.advanceGeneration();
    await f.service.advanceGeneration();
    expect(await worker.processOne()).toBe(false);
    expect(session.launches).toBe(1);
    const board = f.service.board(run.id);
    const refused = mode === 'refusal' ? 'provider_refused' : 'uncertain';
    expect(board.jobs[0]?.state).toBe(mode === 'mismatch' ? 'needs_reapproval' : refused);
    expect(board.credits).toMatchObject({ consumed: mode === 'mismatch' ? 0 : 100, reserved: 0 });
    expect(board.items[0]?.state).toBe(mode === 'mismatch' ? 'job_specified' : refused);
    expect(f.h.store.getLiveCreditExposure(board.jobs[0]!.liveJobId!)).toMatchObject(
      mode === 'mismatch'
        ? { disposition: 'released', heldAmount: 0 }
        : { disposition: 'unresolved', heldAmount: 100 },
    );
    if (mode === 'missing output') {
      expect(() =>
        f.service.dispatch('production/record-decision', {
          runId: run.id,
          expectedRevision: board.run.revision,
          kind: 'credit_reconciliation',
          jobId: board.jobs[0]!.id,
          outcome: 'missing_output',
          reason: 'No media visible',
        }),
      ).toThrow('PRODUCTION_INVALID_INPUT');
      f.service.dispatch('production/record-decision', {
        runId: run.id,
        expectedRevision: board.run.revision,
        kind: 'credit_reconciliation',
        jobId: board.jobs[0]!.id,
        outcome: 'no_charge',
        reason: 'PO matched account receipt to this job',
      });
      expect(f.h.store.getLiveCreditExposure(board.jobs[0]!.liveJobId!)).toMatchObject({
        disposition: 'released',
        heldAmount: 0,
      });
      expect(f.service.board(run.id).credits).toMatchObject({ consumed: 0, headroom: 150 });
    }
  },
);

it('refuses excess batch headroom and unknown duration without any approval, proof, engine job or hold', async () => {
  const f = await fixture(150);
  const before = counts(f.db);
  expect(() => f.service.approveBatch(f.input)).toThrow('PRODUCTION_CEILING_EXCEEDED');
  expect(() =>
    f.service.approveBatch({
      ...f.input,
      jobs: [
        {
          ...f.jobs[0],
          intent: { ...f.intent, settings: { ...f.intent.settings, duration: 'derived' } },
        },
      ],
    }),
  ).toThrow('PRODUCTION_INVALID_INPUT');
  expect(counts(f.db)).toEqual(before);
  expect(f.service.get(f.input.runId).revision).toBe(f.input.expectedRevision);
});

it('rolls back the first exact approval and hold when the second selection is stale', async () => {
  const f = await fixture(250);
  const before = counts(f.db);
  expect(() =>
    f.service.approveBatch({
      ...f.input,
      jobs: [f.jobs[0], { ...f.jobs[1], configDigest: 'f'.repeat(64) }],
    }),
  ).toThrow('PRODUCTION_JOB_SNAPSHOT_CHANGED');
  expect(counts(f.db)).toEqual(before);
  expect(f.service.board(f.input.runId).jobs.map(({ state }) => state)).toEqual([
    'specified',
    'specified',
  ]);
  const approved = f.service.approveBatch(f.input);
  expect(approved.state).toBe('producing');
  expect(counts(f.db).map((value, index) => value - before[index]!)).toEqual([2, 2, 2, 2, 2]);
  expect(() => f.service.approveBatch(f.input)).toThrow('PRODUCTION_STALE_REVISION');
  expect(f.service.board(approved.id).credits).toMatchObject({
    headroom: 50,
    reserved: 200,
    consumed: 0,
  });
});

it('warns about unadvertised Prepare references and refuses an advertised incompatible route before approval', async () => {
  const f = await fixture(150, 1);
  expect(f.service.board(f.input.runId).referenceWarnings).toEqual([
    {
      jobId: f.jobs[0]!.id,
      code: 'reference_verification_pending',
    },
  ]);
  const route = f.h.runtimeTruth.providerCapabilities[0]!.capabilities.find((capability) =>
    capability.models.includes('Omni 1.2 Flash'),
  )!;
  route.referenceMediaInputs = [{ mediaType: 'video', role: 'reference', maxCount: 1 }];
  const before = counts(f.db);
  expect(() => f.service.approveBatch(f.input)).toThrow(
    'PRODUCTION_REFERENCE_CAPABILITY_UNAVAILABLE',
  );
  expect(counts(f.db)).toEqual(before);
  expect(f.service.board(f.input.runId).run.revision).toBe(f.input.expectedRevision);
});

it('reuses the original exposure when the worker claims a matched Prepare with a quote below the approved maximum', async () => {
  const f = await fixture(150, 1);
  const approved = f.service.approveBatch(f.input);
  const [job] = f.service.board(approved.id).jobs;
  const engineJobId = job!.liveJobId!;
  const before = f.h.store.getLiveCreditExposure(engineJobId);
  expect(before).toMatchObject({
    approvedAmount: 100,
    heldAmount: 100,
    disposition: 'held',
    revision: 1,
  });
  expect(claimLiveForTest(f.h.store, 'fixture-live', 120_000, 'test')).toBeNull();
  await expect(
    f.h.live.liveJobsEnqueue(
      {
        scriptId: f.script.id,
        approvalRequestId: job!.approvalRequestId,
        clientRequestId: job!.clientRequestId,
        intent: f.intent,
      },
      { origin: 'studio' },
    ),
  ).rejects.toMatchObject({ code: 'LIVE_APPROVAL_REQUIRED' });
  const preparation = await f.service.requestPrepare(approved.id, approved.revision, job!.id);
  const ready = await f.worker.run(preparation.id);
  expect(ready.state).toBe('ready');
  const finished = f.service.finishPrepare(approved.id, approved.revision, job!.id, {
    id: ready.id,
    digest: ready.snapshotDigest!,
  });
  expect(finished.outcome).toBe('queued');
  const claim = claimLiveForTest(f.h.store, 'fixture-live', 120_000, 'test')!;
  expect(claim.jobId).toBe(engineJobId);
  const intent = f.h.store.getGenerationIntent(engineJobId)!;
  f.h.store.beginLiveGeneration(claim, intent.intentDigest, 'test');
  expect(f.h.store.getLiveCreditExposure(engineJobId)).toEqual(before);
  expect(f.db.prepare('SELECT COUNT(*) AS total FROM live_credit_exposures').get()).toEqual({
    total: 1,
  });
  expect(
    f.db
      .prepare("SELECT COUNT(*) AS total FROM live_credit_exposure_events WHERE reason='reserved'")
      .get(),
  ).toEqual({ total: 1 });
  expect(f.service.board(approved.id).credits).toMatchObject({
    headroom: 50,
    reserved: 100,
    consumed: 0,
  });
});

it.each(['expiry', 'readback mismatch'])(
  'routes %s to reapproval and releases only the unused hold',
  async (condition) => {
    const f = await fixture(150, 1);
    const approved = f.service.approveBatch(f.input);
    const [job] = f.service.board(approved.id).jobs;
    const preparation = await f.service.requestPrepare(approved.id, approved.revision, job!.id);
    const ready = await f.worker.run(preparation.id);
    expect(ready.state).toBe('ready');
    if (condition === 'expiry') f.clock.advance(3_600_000);
    else
      f.h.store.configurePreparationValidation(() => {
        if (!ready.snapshot || !('observed' in ready.snapshot))
          throw new Error('Missing fixture snapshot');
        return { ...ready.snapshot, observed: { ...ready.snapshot.observed, durationSeconds: 9 } };
      });
    const result = f.service.finishPrepare(approved.id, approved.revision, job!.id, {
      id: ready.id,
      digest: ready.snapshotDigest!,
    });
    expect(result.outcome).toBe('needs_reapproval');
    expect(f.service.board(approved.id).jobs[0]?.state).toBe('needs_reapproval');
    expect(f.h.store.getJob(job!.liveJobId!)?.state).toBe('cancelled');
    expect(f.h.store.getLiveCreditExposure(job!.liveJobId!)).toMatchObject({
      disposition: 'released',
      heldAmount: 0,
    });
    expect(claimLiveForTest(f.h.store, 'fixture-live', 120_000, 'test')).toBeNull();
  },
);

it('releases an expired dormant batch hold during production recovery', async () => {
  const f = await fixture(150, 1);
  const approved = f.service.approveBatch(f.input);
  const liveId = f.service.board(approved.id).jobs[0]!.liveJobId!;
  f.clock.advance(3_600_000);
  f.service.recover();
  expect(f.service.board(approved.id).jobs[0]?.state).toBe('needs_reapproval');
  expect(f.h.store.getLiveCreditExposure(liveId)).toMatchObject({
    disposition: 'released',
    heldAmount: 0,
  });
});

it('releases a dormant expired hold on board read without Prepare or restart', async () => {
  const f = await fixture(150, 1);
  const approved = f.service.approveBatch(f.input);
  const liveId = f.service.board(approved.id).jobs[0]!.liveJobId!;
  f.clock.advance(3_599_999);
  expect(f.service.board(approved.id)).toMatchObject({
    run: { revision: approved.revision },
    credits: { reserved: 100 },
  });
  f.clock.advance(1);
  const expired = f.service.board(approved.id);
  expect(expired).toMatchObject({
    run: { revision: approved.revision + 1 },
    credits: { reserved: 0, headroom: 150 },
  });
  expect(expired.jobs[0]?.state).toBe('needs_reapproval');
  expect(f.h.store.getLiveCreditExposure(liveId)?.disposition).toBe('released');
  expect(f.service.board(approved.id).run.revision).toBe(expired.run.revision);
  expect(f.schedule).not.toHaveBeenCalled();
});

it('marks the job for reapproval if the saved draft moves before Prepare can start', async () => {
  const f = await fixture(150, 1);
  const approved = f.service.approveBatch(f.input);
  const board = f.service.board(approved.id);
  const item = board.items[0]!,
    job = board.jobs[0]!;
  const draft = f.h.store.getStudioGenerationDraft({
    contentId: f.content.id,
    sceneOrder: 1,
    targetKind: 'content_result',
  })!;
  await f.h.application.studioGenerationDraftSave({
    contentId: f.content.id,
    sceneOrder: 1,
    targetKind: 'content_result',
    expectedRevision: draft.revision,
    configuration: { ...draft.configuration, promptOverride: 'A different prompt.' },
  });
  await expect(
    f.service.requestPrepare(approved.id, approved.revision, job.id),
  ).rejects.toMatchObject({ code: 'PREPARATION_INPUT_CHANGED' });
  expect(f.service.board(approved.id).items.find(({ id }) => id === item.id)?.state).toBe(
    'job_specified',
  );
  expect(f.service.board(approved.id).jobs[0]?.state).toBe('needs_reapproval');
  expect(f.h.store.getLiveCreditExposure(job.liveJobId!)).toMatchObject({
    disposition: 'released',
    heldAmount: 0,
  });
  expect(f.schedule).not.toHaveBeenCalled();
});

it('keeps the ordinary Prepare-bound approval on exact quote equality with 049 active', async () => {
  const f = await fixture(150, 1);
  const queued = await f.application.studioGenerationPreparationRequest({
    ...f.request,
    expectedIntentDigest: generationIntentHash(f.intent),
    target: {
      ...f.request.target,
      draftRevision: f.service.board(f.input.runId).items[0]!.promptDraftRevision!,
      shot: {
        kind: 'explicit',
        shotId: f.service.board(f.input.runId).items[0]!.shotId,
        contentRevision: 1,
      },
    },
  });
  const ready = await f.worker.run(queued.id);
  expect(ready.state).toBe('ready');
  const report = f.h.store.getLatestPreflightReport(f.script.id)!;
  const input = (estimatedCredits: number) => ({
    scriptId: f.script.id,
    kind: 'live_google_flow',
    generationIntent: f.intent,
    preparation: { id: ready.id, digest: ready.snapshotDigest },
    summary: {
      scriptRevision: f.script.revision,
      profileRevision: report.profileRevision,
      sceneCount: 1,
      referenceCount: 1,
      capabilityCount: report.requiredCapabilities.length,
      estimatedCredits,
      preflightVerdict: report.verdict,
      preflightReportId: report.id,
    },
  });
  for (const differentQuote of [19, 21]) {
    await expect(f.h.application.approvalsPrepare(input(differentQuote))).rejects.toMatchObject({
      code: 'PREPARATION_BINDING_INVALID',
    });
  }
  const exact = await f.h.application.approvalsPrepare(input(20));
  expect(exact.summary.preparation?.exactQuote).toBe(20);
  expect(f.h.store.hasProductionApproval(exact.id)).toBe(false);
});

async function briefFixture() {
  const f = await fixture(0, 1);
  const content = await f.h.application.studioWorkspaceContentsCreate({
    projectId: f.workspace.projectId,
    contentDate: '2026-12-01',
    title: 'Brief diagnostics fixture',
    format: { kind: 'video', aspect: '9:16', duration: '8s', resolution: '720p' },
  });
  const run = f.service.create({ contentId: content.id, preset: 'koc', creditCeiling: 0 });
  const root = path.join(f.h.root, 'brief-test');
  const skillsFolder = path.join(root, 'skills');
  const filmFolder = path.join(skillsFolder, '03_Cinematic_3D_Film_And_Series_Storytelling');
  for (const skill of ['creative-director', 'production-router']) {
    const directory = path.join(filmFolder, skill);
    mkdirSync(directory, { recursive: true });
    writeFileSync(path.join(directory, 'SKILL.md'), 'Fixture skill');
  }
  seedBriefPreset(skillsFolder, 'koc');
  const storage = new FilePromptAssistStorage(path.join(root, 'assist'), () => 'fixture-agy');
  storage.setSettings({ skillsFolder, agyPath: 'fixture-agy' });
  const sample = replayFixture('valid-agy');
  const configure = (execute?: SupplierCliPort['run']) => {
    const port: SupplierCliPort = {
      supplierId: 'agy',
      check: async () => sample.readiness,
      resetAuthState() {},
      run:
        execute ??
        (async () => {
          throw new Error('Unexpected fixture supplier');
        }),
    };
    const assist = new StudioPromptAssistService(
      storage,
      (input) => f.h.application.studioPromptAssistContext(input),
      () => port,
    );
    f.service.configurePlanning(root, assist, execute ? () => port : undefined);
  };
  return {
    ...f,
    content,
    run,
    root,
    storage,
    sample,
    configure,
    input: {
      runId: run.id,
      expectedRevision: run.revision,
      brief: 'Một clip dọc 8 giây về mở một cánh cửa.',
    },
    board: () =>
      productionWorkspaceBoardSchema.parse(
        f.service.dispatch('production/board', { contentId: content.id }),
      ),
    record: () =>
      new ProductionBriefJobStore(path.join(root, 'production-brief-jobs')).read(run.id, 1)!,
  };
}

it.each([
  {
    caseName: 'supplier refusal',
    code: 'PRODUCTION_SCRIPT_SUPPLIER_FAILED',
    status: 'failed',
    result: null,
  },
  {
    caseName: 'timeout',
    code: 'PRODUCTION_SCRIPT_SUPPLIER_FAILED',
    status: 'timeout',
    result: { status: 'timeout', error: 'supplier_timeout', exitCode: null },
  },
  {
    caseName: 'non-JSON',
    code: 'PRODUCTION_SCRIPT_NOT_JSON',
    status: 'failed',
    result: {
      status: 'failed',
      error: 'supplier_output_invalid',
      diagnostics: ['output: json_unparseable'],
      exitCode: 0,
    },
  },
  {
    caseName: 'schema error',
    code: 'PRODUCTION_SCRIPT_SCHEMA_INVALID',
    status: 'failed',
    result: {
      status: 'completed',
      error: null,
      exitCode: 0,
      json: { schema_version: 'echoo-script-v2', content: {}, scenes: [] },
    },
  },
] as const)(
  'records Brief $caseName and exposes only its safe reason on the board',
  async ({ code, status, result }) => {
    const f = await briefFixture();
    f.configure(async (request) => {
      if (!result) throw new SupplierCliError('supplier_unavailable');
      return {
        ...f.sample.result,
        ...result,
        requestId: request.requestId,
        diagnostics: [
          ...('diagnostics' in result ? result.diagnostics : []),
          'stream: password="short-secret" contact=test@example.org ' + 'á'.repeat(256),
        ],
        text: result.status === 'completed' ? 'á'.repeat(2048) : 'untrusted output field',
      } satisfies SupplierCliResult;
    });
    await expect(f.service.draftBrief(f.input)).rejects.toMatchObject(
      code === 'PRODUCTION_SCRIPT_SCHEMA_INVALID'
        ? { code, message: 'JSON không hợp lệ tại content.title.' }
        : { code },
    );
    const record = f.record();
    expect(record).toMatchObject({
      code,
      status,
      exitCode: result?.exitCode ?? null,
      timeoutMs: 600_000,
      importerError:
        code === 'PRODUCTION_SCRIPT_SCHEMA_INVALID' ? 'JSON không hợp lệ tại content.title.' : null,
    });
    if (result) {
      if (result.status !== 'completed') expect(record.outputPreview).toContain('<redacted>');
      expect(record.outputPreview).not.toMatch(
        /short-secret|test@example\.org|untrusted output field/u,
      );
      expect(Buffer.byteLength(record.outputPreview)).toBeLessThanOrEqual(2_048);
    }
    expect(f.board().briefJob).toEqual({ status, code, importerError: record.importerError });
  },
);

it('cancels only the active Brief job and passes the abort signal to agy', async () => {
  const f = await briefFixture();
  const jobId = '219dd8fe-7c9f-4413-85bd-40cc746c7222';
  let markStarted!: () => void;
  const started = new Promise<void>((resolve) => {
    markStarted = resolve;
  });
  f.configure(
    (request, options) =>
      new Promise((resolve) => {
        options!.signal!.addEventListener(
          'abort',
          () =>
            resolve({
              ...f.sample.result,
              status: 'cancelled',
              error: 'supplier_cancelled',
              exitCode: null,
              requestId: request.requestId,
            }),
          { once: true },
        );
        markStarted();
      }),
  );
  const drafting = f.service.draftBrief({ ...f.input, jobId });
  const rejection = expect(drafting).rejects.toMatchObject({ code: 'PRODUCTION_SCRIPT_CANCELLED' });
  await started;
  expect(f.board().briefJob).toMatchObject({ status: 'running', id: jobId });
  const cancel = (id: string) =>
    f.service.dispatch('production/record-decision', {
      kind: 'cancel_brief',
      runId: f.run.id,
      jobId: id,
    });
  expect(cancel('50ea8441-556d-4eda-8ff8-2ffc89eb8031')).toEqual({ cancelled: false });
  expect(cancel(jobId)).toEqual({ cancelled: true });
  await rejection;
  expect(f.record()).toMatchObject({ status: 'cancelled', code: 'PRODUCTION_SCRIPT_CANCELLED' });
  expect(f.board().run.state).toBe('planning');
});

it.runIf(process.env.ECHOO_LIVE_AGY === '1')(
  'live agy returns an importable Script v2 Brief preview',
  async () => {
    const f = await briefFixture();
    f.storage.setSettings({
      agyPath: process.env.ECHOO_AGY_PATH ?? detectAgyPath(),
      skillsFolder: process.env.ECHOO_SKILLS_FOLDER ?? DEFAULT_SKILLS_FOLDER,
    });
    f.configure();
    const result = await f.service.draftBrief(f.input);
    expect(result.preview.schemaVersion).toBe('echoo-script-v2');
    expect(result.preview.scenes[0]?.shots?.length).toBeGreaterThan(0);
    expect(result.run.state).toBe('plan_review');
    expect(f.record()).toMatchObject({ status: 'completed', code: null, exitCode: 0 });
  },
  650_000,
);

it('previews Script v2 before operator save, then drafts and saves M09C prompts by revision', async () => {
  const f = await fixture(150, 1);
  const content = await f.h.application.studioWorkspaceContentsCreate({
    projectId: f.workspace.projectId,
    contentDate: '2026-12-01',
    title: 'Brief fixture',
    format: { kind: 'video', aspect: '9:16', duration: '8s', resolution: '720p' },
  });
  const run = f.service.create({ contentId: content.id, preset: 'film', creditCeiling: 150 });
  const runtimeRoot = path.join(f.h.root, 'production-fixture');
  const skillsRoot = path.join(runtimeRoot, 'fixture-skills');
  const filmFolder = '03_Cinematic_3D_Film_And_Series_Storytelling';
  for (const skill of ['creative-director', 'production-router']) {
    const dir = path.join(skillsRoot, filmFolder, skill);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'SKILL.md'), 'Fixture skill');
  }
  seedBriefPreset(skillsRoot, 'film');
  const storage = new FilePromptAssistStorage(
    path.join(runtimeRoot, 'assist'),
    () => 'fixture-agy',
  );
  storage.setSettings({ skillsFolder: skillsRoot, agyPath: 'fixture-agy' });
  const sample = replayFixture('valid-agy');
  const proposedScript = {
    schema_version: 'echoo-script-v2',
    content: { title: 'The doorway', summary: 'A quiet opening', media_type: 'video' },
    scenes: [
      {
        order: 1,
        title: 'Door',
        shots: [
          {
            order: 1,
            duration_sec: 8,
            visual_description: 'The door opens slowly',
            qc_risks: [{ kind: 'door', span: { start_sec: 0.5, end_sec: 3.5 } }],
          },
        ],
      },
    ],
  };
  const assertManifest = (step: string) => {
    const event = f.db
      .prepare(
        `SELECT outbound_manifest_json AS manifest FROM production_events
      WHERE cause='agy_dispatch' AND run_id=? ORDER BY rowid DESC LIMIT 1`,
      )
      .get(run.id);
    expect(JSON.parse(String(event?.manifest))).toMatchObject({
      step,
      bytes: expect.any(Number),
      supplier: 'agy',
    });
  };
  const port: SupplierCliPort = {
    supplierId: 'agy',
    check: async () => sample.readiness,
    resetAuthState() {},
    run: async (request) => {
      assertManifest('prompts');
      expect(request.context.documents?.map(({ name }) => name)).toEqual(['shot-1.json']);
      const facts = JSON.parse(request.context.documents![0]!.text) as { requiredLabels: string[] };
      return {
        ...sample.result,
        requestId: request.requestId,
        json: {
          continuity: {
            character: 'Doorway',
            wardrobe: 'None',
            props: 'Door',
            location: 'Hall',
            light: 'Morning',
          },
          prompts: [
            {
              ...(sample.result.json as object),
              shot: 'shot-1',
              positiveText: ['The door opens slowly.', ...facts.requiredLabels].join(' '),
            },
          ],
        },
      };
    },
  };
  const promptAssist = new StudioPromptAssistService(
    storage,
    (input) => f.h.application.studioPromptAssistContext(input),
    () => port,
    async () => {
      const contextDirectory = mkdtempSync(path.join(runtimeRoot, 'prompt-fixture-'));
      return {
        contextDirectory,
        files: [],
        images: [],
        diagnostics: [],
        port,
        close: async () => {
          rmSync(contextDirectory, { recursive: true, force: true });
        },
      };
    },
  );
  f.service.configurePlanning(runtimeRoot, promptAssist, () => ({
    ...port,
    run: async (request) => {
      assertManifest('brief');
      expect(request.context.files).toEqual([
        'creative-director.md',
        'production-router.md',
        'preset-producer.md',
        'preset-lessons.md',
      ]);
      expect(request.prompt).toContain('Tuân theo sổ bài học');
      expect(request.context.documents).toEqual([
        { name: 'brief.txt', text: 'Open a quiet door.' },
      ]);
      expect(request.prompt).toContain('SCHEMA');
      expect(request.jsonSchema).toMatchObject({
        required: ['schema_version', 'content', 'scenes'],
      });
      return { ...sample.result, requestId: request.requestId, json: proposedScript };
    },
  }));
  const preview = await f.service.draftBrief({
    runId: run.id,
    expectedRevision: run.revision,
    brief: 'Open a quiet door.',
  });
  const refreshed = productionWorkspaceBoardSchema.parse(
    f.service.dispatch('production/board', { contentId: content.id }),
  );
  expect(refreshed.briefPreview).toMatchObject({
    briefRevision: preview.briefRevision,
    scriptDigest: preview.scriptDigest,
    preview: { title: preview.preview.title },
  });
  const unchanged = f.h.store.getKocScript(content.scriptId)!;
  expect(unchanged.scenes).toHaveLength(0);
  expect(preview.preview.schemaVersion).toBe('echoo-script-v2');
  expect(preview.qcRisks).toEqual([
    {
      sceneOrder: 1,
      shotOrder: 1,
      risks: [{ kind: 'door', span: { start_sec: 0.5, end_sec: 3.5 } }],
    },
  ]);
  const save = {
    runId: run.id,
    expectedRevision: preview.run.revision,
    briefRevision: preview.briefRevision,
    scriptDigest: preview.scriptDigest,
    expectedScriptRevision: unchanged.revision,
    reason: 'Reviewed',
  };
  expect(() => f.service.saveBriefScript({ ...save, scriptDigest: 'f'.repeat(64) })).toThrow(
    'PRODUCTION_SCRIPT_DRAFT_CHANGED',
  );
  const confirmed = f.service.saveBriefScript(save);
  expect(confirmed.state).toBe('preproduction');
  const persisted = f.db
    .prepare('SELECT suggested_script_json AS script FROM production_briefs WHERE run_id=?')
    .get(run.id);
  expect(JSON.parse(String(persisted?.script)).shotRisks).toEqual([
    {
      shotId: f.service.board(run.id).items[0]!.shotId,
      shotContentRevision: 1,
      risks: preview.qcRisks[0]!.risks,
    },
  ]);
  const browser = await productionBrowser(f.h, f.service);
  const generated = (await browser.productionAction('production/record-decision', {
    kind: 'draft_prompts',
    runId: run.id,
    expectedRevision: confirmed.revision,
  })) as Awaited<ReturnType<ProductionRunService['draftPrompts']>>;
  const [item] = f.service.board(run.id).items;
  const [prompt] = generated.draft.shots;
  expect(prompt?.text).toContain('The door opens slowly');
  const drafts = [
    {
      contentId: content.id,
      shotId: item!.shotId,
      sceneOrder: 1,
      targetKind: 'content_result',
      expectedRevision: 0,
      configuration: f.draft.configuration,
    },
  ];
  await browser.productionAction('production/record-decision', {
    kind: 'save_prompt_batch',
    runId: run.id,
    expectedRevision: generated.run.revision,
    jobId: generated.jobId,
    drafts,
  });
  expect(f.service.board(run.id).items[0]).toMatchObject({
    state: 'prompt_ready',
    promptDraftRevision: 1,
  });
  expect(
    f.h.store.getStudioGenerationDraft({
      contentId: content.id,
      sceneOrder: 1,
      targetKind: 'content_result',
    })?.configuration.promptSource,
  ).toMatchObject({ jobId: generated.jobId, packageDigest: prompt?.packageDigest });
  await promptAssist.close();
});
