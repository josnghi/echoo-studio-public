import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, it } from 'vitest';
import { WorkflowRunService } from '../../packages/application/src/workflow-runtime-service';
import {
  isWorkflowAiClaim,
  type WorkflowAiQcInput,
  type WorkflowClaim,
} from '../../packages/contracts/src/workflow-runtime';
import { deepQcCoverage } from '../../packages/domain/src/production-run';
import { editorSha256 } from '../../packages/domain/src/editor-canonical';
import { SqliteStore } from '../../packages/persistence/src/index';
import { importDirectorQcShot } from '../helpers/director-qc-shot';
import { commandFixture, editorNow } from '../helpers/editor-commands';
import {
  addMigration049Candidate,
  copyMigration048Prefix,
  migration049Name,
} from '../helpers/migration-049';
import { migrationOwners } from '../helpers/migration-ownership';
import { workflowFixture, workflowProbeResult } from '../helpers/workflow-runtime-crash-worker';

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});

it.each(['deadline', 'transient error'] as const)(
  'runs sealed production QC in its 049 output slot and never retries after %s',
  async (failure) => {
    const root = mkdtempSync(path.join(tmpdir(), 'echoo-ai-qc-'));
    const migrationsDirectory = path.join(root, 'migrations');
    cleanup.push(() => rmSync(root, { recursive: true, force: true }));
    copyMigration048Prefix(migrationsDirectory);
    addMigration049Candidate(migrationsDirectory);
    const { h, store, repo, service, clock, close } = await workflowFixture({
      migrationsDirectory,
    });
    cleanup.push(close);
    store.connectProductionCoordinator(({ transaction, materializeShots }) =>
      transaction(() => materializeShots(h.content.id, h.content.scriptId)),
    );
    const shot = store.listStudioShots(h.content.id, 1)[0]!;
    const hash = 'a'.repeat(64);
    h.run(
      `INSERT INTO production_runs
    (id,project_id,content_id,script_revision,preset,credit_ceiling,evaluation_mode,state,revision,created_at,updated_at)
    VALUES ('qc_run',?,?,1,'film',100,'holdout','producing',1,?,?)`,
      h.project.projectId,
      h.content.id,
      editorNow,
      editorNow,
    );
    h.run(
      `INSERT INTO production_items
    (id,run_id,shot_id,ordinal,state,script_revision,shot_content_revision,revision,created_at,updated_at)
    VALUES ('qc_item','qc_run',?,1,'qc_running',1,1,1,?,?)`,
      shot.shotId,
      editorNow,
      editorNow,
    );
    const input: WorkflowAiQcInput = {
      schemaVersion: 1,
      productionRunId: 'qc_run',
      itemId: 'qc_item',
      kind: 'ai_qc_quick',
      workspaceId: 'workspace',
      ownerId: 'owner',
      sourceId: 'wf_source',
      projectId: h.project.projectId,
      contentId: h.content.id,
      shotId: shot.shotId,
      sceneOrder: 1,
      assetId: 'wf_asset',
      fileSha256: hash,
      holdout: true,
      seal: null,
      frameCount: 6,
      riskTagged: true,
      preset: 'film',
      span: { startSeconds: 0.5, endSeconds: 3.5 },
    };
    service.configureAiQc(async () => ({
      verdict: 'defect_possible',
      escalate: true,
      latencyMs: 10,
      stagedBytes: 20,
    }));
    expect(() => service.startAi(input)).toThrow('WORKFLOW_QC_HOLDOUT_UNSEALED');
    expect(() =>
      service.startAi({
        ...input,
        seal: { takeId: input.assetId, fileSha256: 'f'.repeat(64), annotationSha: hash },
      }),
    ).toThrow('WORKFLOW_QC_HOLDOUT_UNSEALED');
    expect(h.db.prepare('SELECT count(*) AS n FROM studio_workflow_runs').get()?.n).toBe(0);
    input.seal = { takeId: input.assetId, fileSha256: hash, annotationSha: hash };
    expect(() => service.startAi(input)).toThrow('WORKFLOW_QC_HOLDOUT_UNSEALED');
    h.run(
      `INSERT INTO production_events
    (id,run_id,item_id,target,actor,cause,from_state,to_state,input_digests_json,created_at)
    VALUES ('test-seal','qc_run','qc_item','item','person','qc_holdout_sealed','qc_held','qc_held',?,?)`,
      JSON.stringify([hash, hash, editorSha256(input.assetId)]),
      editorNow,
    );
    const quick = service.startAi(input);
    expect(service.startAi(input).runId).toBe(quick.runId);
    expect(repo.claim('technical-worker')).toBeNull();
    const claim = repo.claimWork('ai-worker')!;
    expect(isWorkflowAiClaim(claim)).toBe(true);
    expect(Date.parse(claim.deadlineAt) - clock.now().getTime()).toBe(600_000);
    await service.execute(claim, new AbortController().signal);
    expect(service.get(quick.runId).outputs[0]).toMatchObject({
      kind: 'ai_qc',
      outcome: 'completed',
      result: { verdict: 'defect_possible', stagedBytes: 20 },
    });
    expect(
      h.db.prepare('SELECT slot_id FROM studio_workflow_outputs WHERE step_id=?').get(claim.stepId)
        ?.slot_id,
    ).toBe('analysis');
    const deep = service.startAi({ ...input, kind: 'ai_qc_deep' });
    const deepClaim = repo.claimWork('ai-worker')!;
    if (deepClaim.kind !== 'ai_qc_deep') throw new Error('Expected Deep QC claim');
    expect(Date.parse(deepClaim.deadlineAt) - clock.now().getTime()).toBe(900_000);
    const expectedReason =
      failure === 'deadline' ? 'WORKFLOW_AI_QC_TIMEOUT' : 'WORKFLOW_LOCAL_TRANSIENT';
    if (failure === 'deadline') {
      clock.advance(900_000);
      repo.recover();
    } else {
      repo.fail(deepClaim, expectedReason, true);
      clock.advance(900_000);
    }
    const coverage = deepQcCoverage(input.span, []);
    expect(() =>
      repo.publishAi(deepClaim, {
        verdict: coverage.verdict,
        coverage,
        escalate: false,
        latencyMs: 900000,
        stagedBytes: 20,
      }),
    ).toThrow('WORKFLOW_LEASE_FENCED');
    expect(service.get(deep.runId)).toMatchObject({
      outputs: [],
      steps: [{ attemptCount: 1, reason: expectedReason }],
    });
    expect(repo.claimWork('second-worker')).toBeNull();
  },
);

const workflowTables = [
  'studio_workflow_runs',
  'studio_workflow_items',
  'studio_workflow_steps',
  'studio_workflow_attempts',
  'studio_workflow_leases',
  'studio_workflow_checkpoints',
  'studio_workflow_outputs',
] as const;
const productionTables = [
  'production_qc_results',
  'production_cut_results',
  'production_repair_proposals',
  'production_runs',
  'production_run_leases',
  'production_job_approvals',
  'production_prompt_batches',
  'production_briefs',
  'production_items',
  'production_jobs',
  'production_decisions',
  'production_credit_evidence',
  'production_events',
];
const workflowSchemaObjects = (db: DatabaseSync) =>
  db
    .prepare(
      `
  SELECT type,name,tbl_name,sql FROM sqlite_schema
  WHERE type IN ('trigger','index') AND tbl_name GLOB 'studio_workflow_*'
  ORDER BY type,name
`,
    )
    .all();
const workflowRows = (db: DatabaseSync) =>
  workflowTables.map((table) => ({
    table,
    rows: db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all(),
  }));

function writeOutput(
  db: DatabaseSync,
  claim: Pick<WorkflowClaim, 'stepId' | 'attemptId'>,
  id: string,
  slot: string,
  kind: string,
  refs: { qcAttemptId?: string; proposalId?: string; receiptId?: string } = {},
) {
  const digest = 'e'.repeat(64);
  return db
    .prepare(
      `
    INSERT INTO studio_workflow_outputs
      (id,step_id,slot_id,producing_attempt_id,result_kind,outcome,result_digest,
       qc_attempt_id,proposal_id,editor_receipt_id,outcome_json,created_at)
    VALUES (?,?,?,?,?,'completed',?,?,?,?,?,?)
  `,
    )
    .run(
      id,
      claim.stepId,
      slot,
      claim.attemptId,
      kind,
      digest,
      refs.qcAttemptId ?? null,
      refs.proposalId ?? null,
      refs.receiptId ?? null,
      JSON.stringify({ kind, outcome: 'completed', digest }),
      editorNow,
    );
}

function checkLegacyRefusals(
  fixture: Awaited<ReturnType<typeof workflowFixture>>,
  claim: WorkflowClaim,
) {
  const db = fixture.h.db;
  const definition = fixture.request.manifest.steps.find((step) => step.kind === claim.kind)!;
  const slot = definition.outputSlots[0]!.slotId;
  if (claim.kind === 'technical_analysis') {
    expect(() =>
      writeOutput(db, claim, 'bad_qc_slot', 'missing_slot', 'qc_pass0', {
        qcAttemptId: 'missing_attempt',
      }),
    ).toThrow('WORKFLOW_OUTPUT_KIND_INVALID');
    expect(() =>
      writeOutput(db, claim, 'bad_qc_attempt', slot, 'qc_pass0', {
        qcAttemptId: 'missing_attempt',
      }),
    ).toThrow('WORKFLOW_QC_RESULT_MISMATCH');
  } else {
    expect(() =>
      writeOutput(db, claim, 'wrong_proposal_kind', slot, 'qc_pass0', {
        qcAttemptId: 'missing_attempt',
      }),
    ).toThrow('WORKFLOW_OUTPUT_KIND_INVALID');
    expect(() =>
      writeOutput(db, claim, 'bad_receipt', slot, 'editor_proposal', {
        proposalId: 'missing_proposal',
        receiptId: 'missing_receipt',
      }),
    ).toThrow('WORKFLOW_RECEIPT_MISMATCH');
  }
  expect(() => writeOutput(db, claim, 'unknown_output', slot, 'unknown_result')).toThrow(
    'WORKFLOW_OUTPUT_KIND_INVALID',
  );
}

function seedAiOutputSlot(
  fixture: Awaited<ReturnType<typeof workflowFixture>>,
  template: WorkflowClaim,
  kind: 'ai_qc_quick' | 'ai_qc_deep' | 'ai_cut_proposal',
  ordinal: number,
) {
  const legacyStep = kind === 'ai_cut_proposal' ? 'technical_trim_proposal' : 'technical_analysis';
  const definition = fixture.request.manifest.steps.find((step) => step.kind === legacyStep)!;
  const itemId = kind + '_item';
  const stepId = kind + '_step';
  const attemptId = kind + '_attempt';

  fixture.h.run(
    `
    INSERT INTO studio_workflow_items
    SELECT ?,run_id,?,owner_id,source_id,input_digest,json_set(input_pins_json,'$.itemId',?),
      state,safe_reason_code,revision,created_at,updated_at,finished_at
    FROM studio_workflow_items WHERE id=?
  `,
    itemId,
    ordinal,
    itemId,
    template.itemId,
  );
  fixture.h.run(
    `
    INSERT INTO studio_workflow_steps
    SELECT ?,run_id,?,?,?,kind_version,input_digest,input_refs_json,dependency_refs_json,
      ?,state,attempt_count,next_eligible_at,safe_reason_code,revision,created_at,updated_at,finished_at
    FROM studio_workflow_steps WHERE id=?
  `,
    stepId,
    itemId,
    definition.stepId,
    kind,
    ordinal.toString().repeat(64),
    template.stepId,
  );
  fixture.h.run(
    `
    INSERT INTO studio_workflow_attempts
    SELECT ?,?,run_id,?,ordinal,retry_of_attempt_id,lease_epoch,worker_id,state,fence_state,
      started_at,deadline_at,finished_at,safe_error_code,revision,created_at,updated_at
    FROM studio_workflow_attempts WHERE id=?
  `,
    attemptId,
    stepId,
    itemId,
    template.attemptId,
  );
  fixture.h.run(
    `
    INSERT INTO studio_workflow_leases
    SELECT ?,owner,epoch,acquired_at,heartbeat_at,expires_at,revision,created_at,updated_at
    FROM studio_workflow_leases WHERE step_id=?
  `,
    stepId,
    template.stepId,
  );
  return { stepId, attemptId, slot: definition.outputSlots[0]!.slotId };
}

it('upgrades populated 048 storage, preserves legacy writes, and admits scoped AI outputs', async () => {
  const temp = mkdtempSync(path.join(tmpdir(), 'echoo-049-'));
  cleanup.push(() => rmSync(temp, { recursive: true, force: true }));
  const migrationsDirectory = path.join(temp, 'migrations');
  copyMigration048Prefix(migrationsDirectory);
  const fixture = await workflowFixture({ migrationsDirectory });
  cleanup.push(() => fixture.close());
  expect(fixture.store.migrationVersions().at(-1)).toBe(48);
  expect(migrationOwners[migration049Name]).toBe('WS-L15-C0');

  const completed = await fixture.service.start(fixture.request);
  for (const kind of ['technical_analysis', 'technical_trim_proposal']) {
    const claim = fixture.repo.claim('fixture_worker')!;
    expect(claim.kind).toBe(kind);
    checkLegacyRefusals(fixture, claim);
    await fixture.service.execute(claim, new AbortController().signal);
  }
  expect(
    fixture.repo
      .get(completed.runId)
      .outputs.map((output) => output.kind)
      .sort(),
  ).toEqual(['editor_proposal', 'qc_pass0']);
  const pending = await fixture.service.start({
    ...fixture.request,
    clientRequestId: 'fixture_in_flight',
  });
  const liveClaim = fixture.repo.claim('fixture_worker')!;
  expect(liveClaim.runId).toBe(pending.runId);

  const before = workflowRows(fixture.h.db);
  for (const { rows } of before) expect(rows.length).toBeGreaterThan(0);
  const originalObjects = workflowSchemaObjects(fixture.h.db);
  expect(originalObjects.filter((object) => object.type === 'trigger').length).toBeGreaterThan(0);
  expect(originalObjects.filter((object) => object.type === 'index').length).toBeGreaterThan(0);
  addMigration049Candidate(migrationsDirectory);
  const upgraded = new SqliteStore(fixture.h.dbFile, fixture.clock, { migrationsDirectory });
  cleanup.push(() => upgraded.close());
  expect(upgraded.migrationVersions()).toEqual(Array.from({ length: 49 }, (_, index) => index + 1));
  expect(workflowRows(fixture.h.db)).toEqual(before);
  const newObjects = workflowSchemaObjects(fixture.h.db);
  const slotTrigger = 'studio_workflow_output_slot';
  expect(newObjects.filter((object) => object.name !== slotTrigger)).toEqual(
    originalObjects.filter((object) => object.name !== slotTrigger),
  );
  const triggerBefore = originalObjects.find((object) => object.name === slotTrigger)!.sql;
  const triggerAfter = newObjects.find((object) => object.name === slotTrigger)!.sql;
  const aiBranches = [
    "   OR (NEW.result_kind='ai_qc' AND s.kind IN ('ai_qc_quick','ai_qc_deep') AND json_extract(slot.value,'$.type')='analysis')",
    "   OR (NEW.result_kind='ai_cut' AND s.kind='ai_cut_proposal' AND json_extract(slot.value,'$.type')='proposal')",
  ].join('\n');
  expect(triggerAfter).toContain(aiBranches);
  expect(String(triggerAfter).replace('\n' + aiBranches, '')).toBe(triggerBefore);
  expect(fixture.h.db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  expect(fixture.h.db.prepare('PRAGMA integrity_check').all()).toEqual([{ integrity_check: 'ok' }]);
  for (const name of productionTables) {
    expect(
      fixture.h.db.prepare('SELECT strict FROM pragma_table_list WHERE name=?').get(name),
    ).toEqual({ strict: 1 });
  }

  const db = fixture.h.db;
  const insertStep = db.prepare(`
    INSERT INTO studio_workflow_steps
    SELECT ?,run_id,item_id,?, ?,kind_version,input_digest,input_refs_json,dependency_refs_json,
      ?,state,attempt_count,next_eligible_at,safe_reason_code,revision,created_at,updated_at,finished_at
    FROM studio_workflow_steps WHERE id=?
  `);
  db.exec('SAVEPOINT output_kind_checks');
  try {
    expect(() =>
      insertStep.run('bad_kind', 'bad_kind', 'unknown_kind', 'f'.repeat(64), liveClaim.stepId),
    ).toThrow(/CHECK constraint failed.*kind/u);
    for (const [index, kind] of (
      ['ai_qc_quick', 'ai_qc_deep', 'ai_cut_proposal'] as const
    ).entries()) {
      const claim = seedAiOutputSlot(fixture, liveClaim, kind, index + 2);
      const resultKind = kind === 'ai_cut_proposal' ? 'ai_cut' : 'ai_qc';
      const oppositeKind = resultKind === 'ai_qc' ? 'ai_cut' : 'ai_qc';
      expect(() => writeOutput(db, claim, 'wrong_ai_kind', claim.slot, oppositeKind)).toThrow(
        'WORKFLOW_OUTPUT_KIND_INVALID',
      );
      expect(() => writeOutput(db, claim, 'wrong_ai_slot', 'missing_slot', resultKind)).toThrow(
        'WORKFLOW_OUTPUT_KIND_INVALID',
      );
      for (const field of ['qcAttemptId', 'proposalId', 'receiptId'] as const) {
        expect(() =>
          writeOutput(db, claim, 'technical_foreign_key', claim.slot, resultKind, {
            [field]: 'foreign_id',
          }),
        ).toThrow(/CHECK constraint failed/u);
      }
      expect(writeOutput(db, claim, kind + '_output', claim.slot, resultKind).changes).toBe(1);
      expect(() => writeOutput(db, claim, 'duplicate_output', claim.slot, resultKind)).toThrow(
        'UNIQUE constraint failed: studio_workflow_outputs.step_id, studio_workflow_outputs.slot_id',
      );
    }
  } finally {
    db.exec('ROLLBACK TO output_kind_checks; RELEASE output_kind_checks');
  }

  const repo = upgraded.workflowRepository({ verifyEvidenceArtifact: () => true });
  const service = new WorkflowRunService(
    repo,
    fixture.host,
    {
      probe: async (request) => workflowProbeResult(request),
    },
    fixture.clock,
  );
  checkLegacyRefusals(fixture, liveClaim);
  await service.execute(liveClaim, new AbortController().signal);
  const next = repo.claim('fixture_worker')!;
  expect(next.kind).toBe('technical_trim_proposal');
  checkLegacyRefusals(fixture, next);
  await service.execute(next, new AbortController().signal);
  expect(repo.get(pending.runId).state).toBe('completed');
  expect(
    repo
      .get(pending.runId)
      .outputs.map((output) => output.kind)
      .sort(),
  ).toEqual(['editor_proposal', 'qc_pass0']);
  expect(fixture.h.db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
});

it('applies 049 by default and protects new production rows', async () => {
  const fixture = await commandFixture();
  cleanup.push(() => fixture.close());
  expect(fixture.store.migrationVersions().at(-1)).toBe(49);
  const content = await fixture.app.studioWorkspaceContentsCreate({
    projectId: fixture.project.projectId,
    contentDate: '2026-10-16',
    title: 'Production run fixture',
    format: { kind: 'video', aspect: '9:16', duration: '8s', resolution: '720p' },
  });
  const shot = await importDirectorQcShot(
    { app: fixture.app, store: fixture.store, content },
    8,
    'primary_single',
  );
  const params = [fixture.project.projectId, content.id, editorNow, editorNow] as const;
  fixture.run(
    `INSERT INTO production_runs
    (id,project_id,content_id,script_revision,preset,credit_ceiling,evaluation_mode,state,revision,created_at,updated_at)
    VALUES ('run',?,?,1,'koc',50,'holdout','draft',1,?,?)`,
    ...params,
  );
  expect(
    fixture.db.prepare('SELECT approval_validity_hours FROM production_runs WHERE id=?').get('run'),
  ).toEqual({ approval_validity_hours: 24 });
  expect(() => fixture.run("UPDATE production_runs SET state='planning' WHERE id='run'")).toThrow(
    'PRODUCTION_IMMUTABLE',
  );
  fixture.run("UPDATE production_runs SET state='planning',revision=2 WHERE id='run'");
  expect(() =>
    fixture.run("UPDATE production_runs SET evaluation_mode='normal',revision=3 WHERE id='run'"),
  ).toThrow('PRODUCTION_IMMUTABLE');
  expect(() =>
    fixture.run("UPDATE production_runs SET credit_ceiling=100,revision=3 WHERE id='run'"),
  ).toThrow('PRODUCTION_IMMUTABLE');
  fixture.run(
    `INSERT INTO production_items
    (id,run_id,shot_id,ordinal,state,script_revision,shot_content_revision,prompt_draft_revision,revision,created_at,updated_at)
    VALUES ('item','run',?,1,'job_specified',1,1,2,1,?,?)`,
    shot.shotId,
    editorNow,
    editorNow,
  );
  const insertJob = (id: string) =>
    fixture.run(
      `INSERT INTO production_jobs
    (id,item_id,kind,prompt_draft_revision,config_digest,config_json,est_quote,
     finding_ids_json,qc_run_ids_json,client_request_id,state,created_at,updated_at)
    VALUES (?,'item','first',2,?,'{}',24,'[]','[]','request','specified',?,?)`,
      id,
      'a'.repeat(64),
      editorNow,
      editorNow,
    );
  insertJob('job');
  expect(() => insertJob('duplicate')).toThrow(
    'UNIQUE constraint failed: production_jobs.client_request_id',
  );
  expect(() =>
    fixture.run("UPDATE production_jobs SET prompt_draft_revision=3 WHERE id='job'"),
  ).toThrow('PRODUCTION_IMMUTABLE');

  fixture.run(
    `INSERT INTO workflow_definitions
       (id,project_id,contract_version,input_hash,snapshot_json,plan_json,created_at)
     VALUES ('workflow',?,1,'fixture','{}','{}',?)`,
    fixture.project.projectId,
    editorNow,
  );
  for (const id of ['original', 'replacement']) {
    fixture.run(
      `INSERT INTO jobs
         (id,project_id,workflow_id,state,input_hash,input_snapshot_json,cost_estimate_json,
          fake_scenario,created_at,updated_at)
       VALUES (?,?,'workflow','queued','fixture','{}','{}','success',?,?)`,
      id,
      fixture.project.projectId,
      editorNow,
      editorNow,
    );
    fixture.run(
      `INSERT INTO approval_requests
         (id,job_id,script_id,contract_version,kind,requested_at,expires_at,created_at,updated_at)
       VALUES (?,?,?,1,'fixture',?,?,?,?)`,
      id,
      id,
      content.scriptId,
      editorNow,
      '2026-10-17T00:00:00.000Z',
      editorNow,
      editorNow,
    );
    fixture.run(
      `INSERT INTO human_presence_proofs
         (id,purpose,subject_id,subject_revision,decision,snapshot_digest,code_hash,nonce,issued_at,
          expires_at,channel,created_at)
       VALUES (?,'approval_decision',?,1,'approve','fixture','fixture','fixture',?,?,'fixture',?)`,
      id,
      id,
      editorNow,
      '2026-10-17T00:00:00.000Z',
      editorNow,
    );
    fixture.run(
      `INSERT INTO live_credit_exposures
         (job_id,idempotency_key,intent_digest,approval_request_id,presence_proof_id,
          approved_amount,held_amount,disposition,revision,created_at,updated_at)
       VALUES (?,?,'fixture',?,?,24,24,'held',1,?,?)`,
      id,
      id,
      id,
      id,
      editorNow,
      editorNow,
    );
  }
  const writeOnceFields = [
    ['approved_max', 24, 25],
    ['approval_request_id', 'original', 'replacement'],
    ['live_job_id', 'original', 'replacement'],
    ['live_credit_exposure_job_id', 'original', 'replacement'],
  ] as const;
  for (const [field, initial, replacement] of writeOnceFields) {
    const update = fixture.db.prepare(`UPDATE production_jobs SET ${field}=? WHERE id='job'`);
    expect(update.run(initial).changes).toBe(1);
    expect(() => update.run(replacement)).toThrow('PRODUCTION_IMMUTABLE');
    expect(() => update.run(null)).toThrow('PRODUCTION_IMMUTABLE');
  }
  expect(fixture.run("UPDATE production_jobs SET state='queued' WHERE id='job'").changes).toBe(1);

  fixture.run(
    `INSERT INTO production_events
    (id,run_id,target,actor,cause,from_state,to_state,input_digests_json,created_at)
    VALUES ('event','run','run','system','plan','draft','planning','[]',?)`,
    editorNow,
  );
  expect(() => fixture.run("DELETE FROM production_events WHERE id='event'")).toThrow(
    'PRODUCTION_IMMUTABLE',
  );
  expect(fixture.db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
});
