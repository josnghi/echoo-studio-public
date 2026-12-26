import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, it, vi } from 'vitest';
import { ProductionRunService } from '../../apps/control-plane/src/production-run-service';
import { startStudio } from '../../apps/control-plane/src/studio';
import { EchooApplication } from '../../packages/application/src/index';
import { configDigest } from '../../packages/domain/src/production-run';
import {
  discoverySchema,
  productionBrowserOperations,
} from '../../packages/loopback-transport/src/contracts/index';
import { SqliteStore } from '../../packages/persistence/src/index';
import { editorNow } from '../helpers/editor-commands';
import { liveEngineTestKit } from '../helpers/live-engine';
import { claimLiveForTest } from '../helpers/live-ownership';
import { addMigration049Candidate, copyMigration048Prefix } from '../helpers/migration-049';
import { FakeClock } from '../helpers/runtime';
import { rawLoopbackRequest } from '../helpers/studio';

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function fixturePaths() {
  const root = mkdtempSync(path.join(tmpdir(), 'echoo-production-run-'));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const migrationsDirectory = path.join(root, 'migrations');
  copyMigration048Prefix(migrationsDirectory);
  addMigration049Candidate(migrationsDirectory);
  const stateRoot = path.join(root, 'state');
  const webRoot = path.join(root, 'web');
  mkdirSync(stateRoot);
  mkdirSync(webRoot);
  return {
    stateRoot,
    webRoot,
    migrationsDirectory,
    dbFile: path.join(stateRoot, 'echoo-studio.sqlite'),
  };
}

async function seedContent(app: EchooApplication, store: SqliteStore) {
  const project = await app.studioWorkspacesCreate({
    name: 'Production fixture',
    description: '',
    providerLink: null,
  });
  const content = await app.studioWorkspaceContentsCreate({
    projectId: project.projectId,
    contentDate: '2026-12-01',
    title: 'Production fixture',
    format: { kind: 'video', aspect: '9:16', duration: '8s', resolution: '720p' },
  });
  await app.studioScriptImport({
    mode: 'commit',
    contentId: content.id,
    strategy: 'replace',
    expectedScriptRevision: store.getKocScript(content.scriptId)!.revision,
    acceptedCharacterIdsBySceneOrder: {},
    sourceText: JSON.stringify({
      schema_version: 'echoo-script-v1',
      content: { title: 'Production fixture', summary: '', media_type: 'video' },
      scenes: [1, 2].map((order) => ({
        order,
        duration_sec: 8,
        visual_description: `Shot ${order}`,
      })),
    }),
  });
  return content;
}

async function fixture() {
  const paths = fixturePaths();
  const open = () => {
    const store = new SqliteStore(paths.dbFile, new FakeClock(new Date(editorNow)), paths);
    cleanups.push(() => store.close());
    return store;
  };
  const store = open();
  const content = await seedContent(new EchooApplication(store), store);
  const production = (connection: SqliteStore) =>
    connection.connectProductionCoordinator((storage) => new ProductionRunService(storage));
  const service = production(store);
  const db = new DatabaseSync(paths.dbFile);
  db.exec('PRAGMA foreign_keys=ON');
  cleanups.push(() => db.close());
  const create = { contentId: content.id, preset: 'film', creditCeiling: 50 };
  return { service, create, db, store, content, secondService: () => production(open()) };
}

it('rejects async production callbacks and rolls back writes made before a thenable is returned', async () => {
  const { db, store } = await fixture();
  const production = store.connectProductionCoordinator((storage) => storage);
  production.db.exec('CREATE TEMP TABLE production_sync_test (value TEXT NOT NULL)');
  const write = production.db.prepare('INSERT INTO production_sync_test VALUES (?)');
  const rows = production.db.prepare('SELECT value FROM production_sync_test');

  expect(() => {
    // @ts-expect-error The internal composition accepts only synchronous callbacks.
    production.transaction(async () => {
      write.run('before await');
      await Promise.resolve();
      write.run('after await');
    });
  }).toThrow('PRODUCTION_TRANSACTION_MUST_BE_SYNC');
  await Promise.resolve();
  expect(rows.all()).toEqual([]);

  for (const thenable of [Promise.reject(new Error('refused')), { then: vi.fn() }]) {
    expect(() =>
      production.transaction((): unknown => {
        write.run('before returning a thenable');
        return thenable;
      }),
    ).toThrow('PRODUCTION_TRANSACTION_MUST_BE_SYNC');
    expect(rows.all()).toEqual([]);
  }

  production.transaction(() => {
    expect(() =>
      production.transaction((): unknown => {
        write.run('nested before returning a thenable');
        return { then: vi.fn() };
      }),
    ).toThrow('PRODUCTION_TRANSACTION_MUST_BE_SYNC');
    expect(rows.all()).toEqual([]);
    write.run('synchronous');
  });
  expect(rows.all()).toEqual([{ value: 'synchronous' }]);
  expect(db.prepare('SELECT COUNT(*) AS total FROM production_runs').get()).toEqual({ total: 0 });
});

function seedJob(
  db: DatabaseSync,
  board: ReturnType<ProductionRunService['board']>,
  index: number,
  state: string,
  liveJobId: string | null = null,
  invalidConfig = false,
) {
  const item = board.items[index]!;
  const config = {
    projectId: board.run.projectId,
    contentId: board.run.contentId,
    shotId: item.shotId,
    scriptRevision: item.scriptRevision,
    shotContentRevision: item.shotContentRevision,
    promptDigest: 'a'.repeat(64),
    provider: 'google_flow',
    model: 'Veo',
    mode: 'video',
    referenceIdentityDigests: [],
    durationSeconds: 8,
    resolution: '720p',
    aspectRatio: '9:16',
    quantity: 1,
  };
  db.prepare(
    `UPDATE production_items SET state='preparing',prompt_draft_revision=1,revision=revision+1 WHERE id=?`,
  ).run(item.id);
  const jobId = `prod_job_${board.run.id}_${index}`;
  db.prepare(
    `INSERT INTO production_jobs (id,item_id,kind,prompt_draft_revision,config_digest,config_json,
    est_quote,approved_max,live_job_id,live_credit_exposure_job_id,finding_ids_json,qc_run_ids_json,
    client_request_id,state,created_at,updated_at) VALUES (?,?,'first',1,?,?,24,24,?,?,'[]','[]',?,?,?,?)`,
  ).run(
    jobId,
    item.id,
    configDigest(config),
    JSON.stringify(invalidConfig ? {} : config),
    liveJobId,
    liveJobId,
    `request_${board.run.id}_${index}`,
    state,
    editorNow,
    editorNow,
  );
  return jobId;
}

it('pins the saved script and all active Shots and refuses competing revisions and leases', async () => {
  const { service, create, db, store, content, secondService } = await fixture();
  const run = service.create(create);
  const board = service.board(run.id);
  expect(
    board.items.map((item) => [item.ordinal, item.scriptRevision, item.shotContentRevision]),
  ).toEqual([
    [1, store.getKocScript(content.scriptId)!.revision, 1],
    [2, store.getKocScript(content.scriptId)!.revision, 1],
  ]);
  const other = secondService();
  const request = { runId: run.id, expectedRevision: 1 };
  const results = await Promise.allSettled([
    Promise.resolve().then(() => service.dispatch('production/pause', request)),
    Promise.resolve().then(() => other.dispatch('production/pause', request)),
  ]);
  expect(results).toEqual([
    { status: 'fulfilled', value: { ...run, revision: 2, state: 'paused' } },
    { status: 'rejected', reason: expect.objectContaining({ code: 'PRODUCTION_STALE_REVISION' }) },
  ]);
  db.prepare('INSERT INTO production_run_leases VALUES (?,?,?)').run(
    run.id,
    'busy',
    '2026-10-17T00:00:00.000Z',
  );
  expect(() => service.dispatch('production/resume', { ...request, expectedRevision: 2 })).toThrow(
    'PRODUCTION_LEASE_BUSY',
  );
  db.prepare('UPDATE production_run_leases SET expires_at=? WHERE run_id=?').run(editorNow, run.id);
  expect(other.dispatch('production/resume', { ...request, expectedRevision: 2 })).toMatchObject({
    revision: 3,
    state: 'draft',
  });
  expect(db.prepare('SELECT COUNT(*) AS total FROM production_run_leases').get()).toEqual({
    total: 0,
  });
});

it('recovers from an interrupted submission without touching a prepared sibling or enqueuing a live job', async () => {
  const { service, create, db, secondService } = await fixture();
  const run = service.create(create);
  const board = service.board(run.id);
  seedJob(db, board, 0, 'submitting');
  seedJob(db, board, 1, 'preparing');
  db.prepare('INSERT INTO production_run_leases VALUES (?,?,?)').run(run.id, 'expired', editorNow);
  const restarted = secondService();
  restarted.recover();
  restarted.recover();
  const recovered = restarted.board(run.id);
  expect(recovered.run.revision).toBe(2);
  expect(recovered.jobs.map(({ state }) => state)).toEqual(['uncertain', 'preparing']);
  expect(recovered.items.map(({ state }) => state)).toEqual(['uncertain', 'preparing']);
  expect(db.prepare('SELECT COUNT(*) AS total FROM jobs').get()).toEqual({ total: 0 });
  expect(db.prepare('SELECT COUNT(*) AS total FROM production_run_leases').get()).toEqual({
    total: 0,
  });
});

it('reports a corrupt recovery row and continues recovering the next run', async () => {
  const { service, create, db, secondService } = await fixture();
  const corrupt = service.create(create);
  seedJob(db, service.board(corrupt.id), 0, 'submitting', null, true);
  const healthy = service.create(create);
  seedJob(db, service.board(healthy.id), 0, 'submitting');
  const restarted = secondService();
  expect(() => restarted.recover()).not.toThrow();
  expect(restarted.get(corrupt.id).state).toBe('failed');
  expect(
    db
      .prepare('SELECT cause FROM production_events WHERE run_id=? ORDER BY rowid DESC LIMIT 1')
      .get(corrupt.id),
  ).toEqual({ cause: 'restart_needs_review' });
  expect(restarted.board(healthy.id).jobs[0]?.state).toBe('uncertain');
});

it.each(['failed', 'timed_out'] as const)(
  'sends %s QC to advisory review without automatically requeuing it',
  async (failure) => {
    const { service, create, db } = await fixture();
    const run = service.create(create);
    const item = service.board(run.id).items[0]!;
    expect(() => service.recordQcUnavailable(run.id, run.revision, item.id, failure)).toThrow(
      'PRODUCTION_TRANSITION_REFUSED',
    );
    db.prepare("UPDATE production_items SET state='qc_running',revision=revision+1 WHERE id=?").run(
      item.id,
    );
    const updated = service.recordQcUnavailable(run.id, run.revision, item.id, failure);
    expect(service.board(run.id).items[0]?.state).toBe('awaiting_verdict');
    expect(
      db
        .prepare('SELECT cause FROM production_events WHERE item_id=? ORDER BY rowid DESC LIMIT 1')
        .get(item.id),
    ).toEqual({ cause: `qc_${failure}` });
    expect(() => service.recordQcUnavailable(run.id, updated.revision, item.id, failure)).toThrow(
      'PRODUCTION_TRANSITION_REFUSED',
    );
  },
);

it('records the permitted manifest before dispatch and refuses an invalid plan before staging', async () => {
  const { service, create, db } = await fixture();
  const draft = service.create(create);
  const run = service.transition(draft.id, draft.revision, 'planning');
  const runtimeRoot = path.resolve('production-runtime-fixture');
  const plan = {
    manifest: {
      step: 'brief' as const,
      categories: ['brief_text' as const],
      counts: { brief_text: 1 },
    },
    runtimeRoot,
    contextDirectory: path.join(runtimeRoot, 'job-1'),
    skillsRoot: path.resolve('production-skills-fixture'),
    skills: [],
    ledgers: [],
    references: [],
  };
  const stage = vi.fn(async () => ({
    context: 'fixture',
    bytes: 64,
    counts: { brief_text: 1 },
    references: [],
    close: async () => {},
  }));
  const stored = db.prepare(
    "SELECT outbound_manifest_json AS manifest FROM production_events WHERE run_id=? AND cause='agy_dispatch'",
  );
  const dispatch = vi.fn(async () => {
    const row = stored.get(run.id);
    expect(JSON.parse(String(row?.manifest))).toEqual({
      ...plan.manifest,
      supplier: 'agy',
      policyVersion: 1,
      contextRoot: 'job-1',
      bytes: 64,
    });
    return 'fixture-result';
  });
  await expect(
    service.dispatchOutbound(
      run.id,
      run.revision,
      {
        ...plan,
        manifest: { step: 'brief', categories: ['take_frames'], counts: { take_frames: 1 } },
      },
      stage,
      dispatch,
    ),
  ).rejects.toMatchObject({ code: 'PRODUCTION_OUTBOUND_POLICY_REFUSED' });
  expect(stage).not.toHaveBeenCalled();
  expect(dispatch).not.toHaveBeenCalled();
  expect(stored.get(run.id)).toBeUndefined();
  await expect(service.dispatchOutbound(run.id, run.revision, plan, stage, dispatch)).resolves.toBe(
    'fixture-result',
  );
});

it('cancels a proven pre-Create engine job and preserves an uncertain exposure', async () => {
  const paths = fixturePaths();
  const kit = liveEngineTestKit();
  cleanups.push(() => kit.cleanup());
  const clock = new FakeClock(new Date(editorNow));
  const host = kit.harness(clock, paths);
  const content = await seedContent(host.application, host.store);
  const service = host.store.connectProductionCoordinator(
    (storage) => new ProductionRunService(storage),
  );
  const run = service.create({ contentId: content.id, preset: 'film', creditCeiling: 50 });
  const board = service.board(run.id);
  const db = new DatabaseSync(path.join(host.root, 'echoo.sqlite'));
  cleanups.push(() => db.close());
  const claimWithHold = async (label: string) => {
    const { job } = await kit.liveJob(host, label, { authorizedCreditBudget: 24 });
    const claim = claimLiveForTest(host.store, label, 2_000_000, label)!;
    expect(claim.jobId).toBe(job.id);
    host.store.beginLiveGeneration(
      claim,
      host.store.getGenerationIntent(job.id)!.intentDigest,
      label,
    );
    return claim;
  };
  const uncertain = await claimWithHold('uncertain');
  host.store.checkpointWithLease(uncertain, 'external_side_effect_started', {});
  host.store.transitionWithLease(uncertain, 'uncertain', 'uncertain');
  host.store.transitionWithLease(uncertain, 'reconciling', 'uncertain');
  host.store.transitionWithLease(uncertain, 'manual_review', 'uncertain');
  seedJob(db, board, 0, 'uncertain', uncertain.jobId);
  const ready = await claimWithHold('ready');
  seedJob(db, board, 1, 'preparing', ready.jobId);
  expect(
    service.dispatch('production/cancel', { runId: run.id, expectedRevision: run.revision }),
  ).toMatchObject({ state: 'cancelled' });
  expect(host.store.isCancellationRequested(ready.jobId)).toBe(true);
  expect(host.store.classifyAndApplyCancellation(ready, 'cancelled')).toBe('cancelled');
  expect(host.store.getLiveCreditExposure(ready.jobId)).toMatchObject({
    disposition: 'released',
    heldAmount: 0,
  });
  expect(host.store.isCancellationRequested(uncertain.jobId)).toBe(false);
  expect(host.store.getLiveCreditExposure(uncertain.jobId)).toMatchObject({
    disposition: 'unresolved',
    heldAmount: 24,
  });
  expect(service.board(run.id).credits).toMatchObject({ reserved: 0, consumed: 24, headroom: 26 });
});

it('refuses the MCP service principal, a worker bearer and unauthenticated callers on every production route', async () => {
  const paths = fixturePaths();
  const server = await startStudio({
    stateRoot: paths.stateRoot,
    webRoot: paths.webRoot,
    port: 0,
    persistenceForTesting: { migrationsDirectory: paths.migrationsDirectory },
    runtimeAcl: { establishAndVerify: () => undefined },
  });
  cleanups.push(() => server.close());
  const store = new SqliteStore(paths.dbFile, undefined, paths);
  const content = await seedContent(new EchooApplication(store), store).finally(() =>
    store.close(),
  );
  const session = await rawLoopbackRequest(server, { path: '/__echoo/ui/session' });
  const servicePrincipal = discoverySchema.parse(
    JSON.parse(readFileSync(server.discoveryPath, 'utf8')),
  );
  const browser = {
    Cookie: session.headers['set-cookie']![0]!.split(';', 1)[0]!,
    Origin: `http://127.0.0.1:${server.port}`,
    'X-Echoo-CSRF': (JSON.parse(session.body) as { csrfToken: string }).csrfToken,
  };
  const call = (operation: string, input: unknown, headers: Record<string, string>) =>
    rawLoopbackRequest(server, {
      path: `/__echoo/local/v1/${operation}`,
      method: 'POST',
      headers,
      body: JSON.stringify(input),
    });
  const create = { contentId: content.id, preset: 'film', creditCeiling: 50 };
  for (const operation of productionBrowserOperations) {
    for (const headers of [
      { Authorization: `Bearer ${servicePrincipal.serviceToken}` },
      { ...browser, Authorization: 'Bearer fixture-worker' },
      { ...browser, 'X-Echoo-CSRF': 'wrong' },
      {},
    ]) {
      expect((await call(operation, create, headers)).status).toBe(403);
    }
  }
  const created = await call('production/create', create, browser);
  expect(created.status).toBe(200);
  expect((await call('production/approve-batch', {}, browser)).status).toBe(400);
  const run = (JSON.parse(created.body) as { data: { id: string; revision: number } }).data;
  expect((await call('production/get', { runId: run.id }, browser)).status).toBe(200);
  expect((await call('production/board', { runId: run.id }, browser)).status).toBe(200);
  const workspace = await call('production/board', { contentId: content.id }, browser);
  expect(workspace.status).toBe(200);
  expect(JSON.parse(workspace.body)).toMatchObject({
    data: { run: { id: run.id }, approvals: [], report: { runId: run.id } },
  });
  expect(
    (await call('production/pause', { runId: run.id, expectedRevision: run.revision }, browser))
      .status,
  ).toBe(200);
  expect((await call('production/board', { runId: 42 }, browser)).status).toBe(400);
  const board = vi.spyOn(ProductionRunService.prototype, 'board').mockImplementationOnce(() => {
    throw new Error('Do not log production input marker');
  });
  const logs = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  try {
    const failed = await call('production/board', { runId: run.id }, browser);
    expect(failed.status).toBe(500);
    expect(failed.body).toContain('INTERNAL_ERROR');
    expect(failed.body).not.toContain('production input marker');
    expect(logs.mock.calls.map(([line]) => String(line)).join('')).toContain(
      'redacted unexpected error message',
    );
    expect(logs.mock.calls.map(([line]) => String(line)).join('')).not.toContain(
      'production input marker',
    );
  } finally {
    logs.mockRestore();
    board.mockRestore();
  }
});
