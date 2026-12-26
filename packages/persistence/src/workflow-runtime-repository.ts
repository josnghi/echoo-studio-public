import type { StudioEditorRepository } from './studio-editor';
import { StudioQCRepository } from './qc-repository';
import {
  QCError,
  type QCEvaluation,
  type QCEvidenceArtifactV1,
} from '../../contracts/src/cinematic-qc';
import { editorId, type EditProposalV1 } from '../../contracts/src/studio-editor';
import {
  WorkflowRuntimeError,
  workflowOutputSchema,
  workflowAiInputSchema,
  workflowAiCutResultSchema,
  workflowAiQcResultSchema,
  WORKFLOW_AI_QC_DEADLINES,
  isWorkflowAiClaim,
  WORKFLOW_RUNTIME_PROFILE as P,
  type WorkflowClock,
  type WorkflowClaim,
  type WorkflowRunStartV1,
  type WorkflowRunView,
  type WorkflowOutput,
  type WorkflowPhase,
  type WorkflowRuntimePort,
  type WorkflowItemInput,
  type WorkflowAiClaim,
  type WorkflowAiCutClaim,
  type WorkflowAiCutResult,
  type WorkflowAiInput,
  type WorkflowAiQcResult,
  type WorkflowExecutionClaim,
} from '../../contracts/src/workflow-runtime';
import type { WorkflowStepOutcome } from '../../contracts/src/workflow-manifest';
import {
  validateWorkflowRunStart,
  workflowRequestDigest,
  workflowKey,
  workflowRetryDelay,
  classifyWorkflowRecovery,
  aggregateWorkflowOutcomes,
} from '../../domain/src/workflow-runtime';
import { canonicalEditorJson as json, editorSha256 } from '../../domain/src/editor-canonical';
import { validateQCPass0Report } from '../../domain/src/cinematic-qc';
import { qcAutoRunAllowed } from '../../domain/src/production-run';
type DB = ConstructorParameters<typeof StudioEditorRepository>[0];
type Row = Record<string, string | number | null>;
const terminal = ['completed', 'failed', 'insufficient', 'needs_review', 'blocked', 'cancelled'];
const aiDefinition = 'production_ai_qc';
const aiCutDefinition = 'production_ai_cut';
const aiSlot = 'analysis';
const cutSlot = 'proposal';
function error(code: string): never {
  throw new WorkflowRuntimeError(code);
}
export class StudioWorkflowRepository implements WorkflowRuntimePort {
  public constructor(
    private readonly db: DB,
    private readonly clock: WorkflowClock,
    private readonly editor: StudioEditorRepository,
    private readonly options: {
      verifyEvidenceArtifact: (e: QCEvidenceArtifactV1) => boolean;
      verifyPins: (request: WorkflowRunStartV1) => void;
      barrier?: (phase: string) => void;
    },
  ) {}
  private now() {
    return this.clock.now().toISOString();
  }
  private later(ms: number) {
    return new Date(this.clock.now().getTime() + ms).toISOString();
  }
  private row(sql: string, ...args: Array<string | number | null>): Row | undefined {
    return this.db.prepare(sql).get(...args) as Row | undefined;
  }
  private rows(sql: string, ...args: Array<string | number | null>): Row[] {
    return this.db.prepare(sql).all(...args) as Row[];
  }
  private tx<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const v = fn();
      this.db.exec('COMMIT');
      return v;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }
  private update(table: string, id: string, fields: Record<string, string | number | null>) {
    this.db
      .prepare(
        'UPDATE studio_workflow_' +
          table +
          ' SET ' +
          Object.keys(fields)
            .map((k) => k + '=?')
            .join(',') +
          ',revision=revision+1,updated_at=? WHERE ' +
          (table === 'leases' ? 'step_id' : 'id') +
          '=?',
      )
      .run(...Object.values(fields), this.now(), id);
  }
  private request(runId: string): WorkflowRunStartV1 {
    const r =
      this.row('SELECT * FROM studio_workflow_runs WHERE id=?', runId) ??
      error('WORKFLOW_NOT_FOUND');
    const req = validateWorkflowRunStart({
      schemaVersion: 1,
      clientRequestId: r.client_request_id,
      manifest: JSON.parse(String(r.manifest_json)) as unknown,
      executionInput: JSON.parse(String(r.execution_input_json)) as unknown,
    });
    if (
      workflowRequestDigest(req) !== r.request_digest ||
      editorSha256(req.executionInput) !== r.execution_input_digest
    )
      error('WORKFLOW_SNAPSHOT_CORRUPT');
    return req;
  }
  public replayStart(request: WorkflowRunStartV1): WorkflowRunView | null {
    const row = this.row(
      'SELECT id,request_digest FROM studio_workflow_runs WHERE client_request_id=?',
      request.clientRequestId,
    );
    if (!row) return null;
    if (row.request_digest !== workflowRequestDigest(request))
      error('WORKFLOW_REQUEST_DIGEST_MISMATCH');
    return this.get(String(row.id));
  }

  private aiRequest(runId: string): WorkflowAiInput | null {
    const row = this.row(
      'SELECT * FROM studio_workflow_runs WHERE id=? AND definition_id IN (?,?)',
      runId,
      aiDefinition,
      aiCutDefinition,
    );
    if (!row) return null;
    const input = workflowAiInputSchema.parse(
      JSON.parse(String(row.execution_input_json)) as unknown,
    );
    if (
      editorSha256(input) !== row.execution_input_digest ||
      workflowKey(row.definition_id, input) !== row.request_digest ||
      editorSha256(JSON.parse(String(row.manifest_json))) !== row.manifest_digest
    ) {
      error('WORKFLOW_SNAPSHOT_CORRUPT');
    }
    return input;
  }

  private verifyAiPins(input: WorkflowAiInput): void {
    const scope = this.row(
      `SELECT r.evaluation_mode,r.state AS run_state,i.state,i.accepted_take_id,s.sha256,s.media_kind,o.scene_order,
      EXISTS(SELECT 1 FROM production_decisions d WHERE d.run_id=r.id AND d.item_id=i.id
        AND d.actor='person' AND d.kind='verdict_ref' AND d.refs_json=?) AS reused
      FROM production_runs r JOIN production_items i ON i.run_id=r.id
      JOIN studio_edit_content_owners o ON o.owner_id=? AND o.content_id=r.content_id
      JOIN studio_editor_sources s ON s.id=? AND s.workspace_id=?
      LEFT JOIN studio_editor_generated_sources g ON g.source_id=s.id AND g.owner_id=o.owner_id
      LEFT JOIN studio_editor_imported_sources m ON m.source_id=s.id
      WHERE r.id=? AND r.project_id=? AND r.content_id=? AND i.id=? AND i.shot_id=?
      AND (g.asset_id=? OR m.imported_asset_id=?)`,
      JSON.stringify(['existing_take', input.assetId, input.fileSha256]),
      input.ownerId,
      input.sourceId,
      input.workspaceId,
      input.productionRunId,
      input.projectId,
      input.contentId,
      input.itemId,
      input.shotId,
      input.assetId,
      input.assetId,
    );
    if (
      !scope ||
      scope.sha256 !== input.fileSha256 ||
      scope.media_kind !== 'video' ||
      (!scope.reused && scope.scene_order !== input.sceneOrder)
    ) {
      error('WORKFLOW_INPUT_STALE');
    }
    if (input.kind === 'ai_cut_proposal') {
      const film = this.row(
        `SELECT 1 FROM studio_timelines t JOIN studio_assemblies a ON a.id=t.assembly_id
        JOIN studio_edit_content_owners o ON o.owner_id=a.owner_id
        WHERE t.id=? AND t.assembly_id=? AND t.revision=? AND o.scope='film' AND o.content_id=?
        AND a.archived_at IS NULL`,
        input.filmTimelineId,
        input.filmAssemblyId,
        input.filmRevision,
        input.contentId,
      );
      if (
        scope.state !== 'selected' ||
        scope.run_state !== 'awaiting_edit_apply' ||
        scope.accepted_take_id !== input.assetId ||
        !film
      )
        error('WORKFLOW_INPUT_STALE');
    } else if (input.retryId) {
      const requested = this.row(
        `SELECT 1 FROM production_events WHERE run_id=? AND item_id=? AND actor='person'
         AND cause='qc_retry_requested' AND input_digests_json=?`,
        input.productionRunId,
        input.itemId,
        JSON.stringify([
          editorSha256(input.retryId),
          input.fileSha256,
          editorSha256(input.assetId),
        ]),
      );
      if (
        !requested ||
        ![
          'preproduction',
          'awaiting_batch_approval',
          'producing',
          'awaiting_review',
          'editing',
          'awaiting_edit_apply',
        ].includes(String(scope.run_state)) ||
        !['awaiting_verdict', 'accepted', 'selected', 'rejected'].includes(String(scope.state)) ||
        (['accepted', 'selected'].includes(String(scope.state)) &&
          scope.accepted_take_id !== input.assetId)
      )
        error('WORKFLOW_INPUT_STALE');
    } else if (
      scope.state !== 'qc_running' ||
      (!['producing', 'awaiting_review'].includes(String(scope.run_state)) &&
        !(
          scope.reused &&
          ['preproduction', 'awaiting_batch_approval'].includes(String(scope.run_state))
        ))
    ) {
      error('WORKFLOW_INPUT_STALE');
    }
    const seal =
      input.seal &&
      this.row(
        `SELECT 1 FROM production_events WHERE run_id=? AND item_id=?
      AND cause='qc_holdout_sealed' AND actor='person' AND input_digests_json=?`,
        input.productionRunId,
        input.itemId,
        JSON.stringify([
          input.seal.fileSha256,
          input.seal.annotationSha,
          editorSha256(input.assetId),
        ]),
      );
    if (
      !qcAutoRunAllowed(
        {
          id: input.assetId,
          fileSha256: input.fileSha256,
          holdout: input.holdout,
          evaluationMode: scope.evaluation_mode === 'holdout' ? 'holdout' : 'normal',
        },
        seal && input.seal ? [input.seal] : [],
      )
    ) {
      error('WORKFLOW_QC_HOLDOUT_UNSEALED');
    }
  }

  /** AI ingress is internal. It reuses the 041 queue, lease, attempts and output slots. */
  public startAi(raw: WorkflowAiInput): WorkflowRunView {
    const input = workflowAiInputSchema.parse(raw);
    const cut = input.kind === 'ai_cut_proposal';
    const definition = cut ? aiCutDefinition : aiDefinition;
    const key = workflowKey(
      definition,
      input.productionRunId,
      input.itemId,
      input.assetId,
      input.kind,
      ...(input.kind === 'ai_cut_proposal'
        ? [input.filmAssemblyId, input.filmRevision]
        : input.retryId
          ? [input.retryId]
          : []),
    );
    const runId = 'wfr_' + key,
      itemId = 'wfi_' + key,
      stepId = 'wfs_' + key;
    const create = () => {
      this.verifyAiPins(input);
      const previous = this.aiRequest(runId);
      if (previous) {
        if (json(input) !== json(previous)) error('WORKFLOW_REQUEST_DIGEST_MISMATCH');
        return this.get(runId);
      }
      if (
        Number(this.row("SELECT COUNT(*) n FROM studio_workflow_runs WHERE state='queued'")?.n) >=
        P.queuedRuns
      )
        error('WORKFLOW_QUEUE_FULL');
      const manifest = {
        schemaVersion: 1,
        steps: [
          {
            stepId: input.kind,
            outputSlots: [
              cut ? { slotId: cutSlot, type: 'proposal' } : { slotId: aiSlot, type: 'analysis' },
            ],
          },
        ],
      };
      const now = this.now(),
        digest = editorSha256(input);
      this.db
        .prepare(
          `INSERT INTO studio_workflow_runs (id,workspace_id,project_id,content_id,client_request_id,
        request_digest,manifest_id,definition_id,definition_version,manifest_digest,manifest_json,execution_input_json,
        execution_input_digest,runtime_profile_version,requested_by,state,cancel_requested,revision,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?,1,?,?,?,?,1,'production','queued',0,1,?,?)`,
        )
        .run(
          runId,
          input.workspaceId,
          input.projectId,
          input.contentId,
          'production_qc_' + key,
          workflowKey(definition, input),
          'manifest_' + key,
          definition,
          editorSha256(manifest),
          json(manifest),
          json(input),
          digest,
          now,
          now,
        );
      this.db
        .prepare(
          `INSERT INTO studio_workflow_items (id,run_id,ordinal,owner_id,source_id,input_digest,input_pins_json,
        state,revision,created_at,updated_at) VALUES (?,?,1,?,?,?,?,'pending',1,?,?)`,
        )
        .run(itemId, runId, input.ownerId, input.sourceId, digest, json(input), now, now);
      this.db
        .prepare(
          `INSERT INTO studio_workflow_steps (id,run_id,item_id,manifest_step_id,kind,kind_version,input_digest,
        input_refs_json,dependency_refs_json,operation_key,state,attempt_count,revision,created_at,updated_at)
        VALUES (?,?,?,?,?,1,?,'[]','[]',?,'ready',0,1,?,?)`,
        )
        .run(
          stepId,
          runId,
          itemId,
          input.kind,
          input.kind,
          digest,
          workflowKey(runId, itemId, input.kind, digest),
          now,
          now,
        );
      return this.get(runId);
    };
    return this.db.isTransaction ? create() : this.tx(create);
  }
  public start(raw: WorkflowRunStartV1): WorkflowRunView {
    const request = validateWorkflowRunStart(raw),
      digest = workflowRequestDigest(request),
      m = request.manifest;
    return this.tx(() => {
      const replay = this.row(
        'SELECT id,request_digest FROM studio_workflow_runs WHERE client_request_id=?',
        request.clientRequestId,
      );
      if (replay) {
        if (replay.request_digest !== digest) error('WORKFLOW_REQUEST_DIGEST_MISMATCH');
        return this.get(String(replay.id));
      }
      if (
        Number(
          required(this.row("SELECT count(*) n FROM studio_workflow_runs WHERE state='queued'")).n,
        ) >= P.queuedRuns
      )
        error('WORKFLOW_QUEUE_FULL');
      this.options.verifyPins(request);
      const runId = 'wfr_' + workflowKey(request.clientRequestId),
        now = this.now();
      this.db
        .prepare(
          "INSERT INTO studio_workflow_runs (id,workspace_id,project_id,content_id,client_request_id,request_digest,manifest_id,definition_id,definition_version,manifest_digest,manifest_json,execution_input_json,execution_input_digest,runtime_profile_version,requested_by,state,cancel_requested,revision,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,1,?,'queued',0,1,?,?)",
        )
        .run(
          runId,
          m.workspaceId,
          m.projectId,
          m.contentId,
          request.clientRequestId,
          digest,
          m.manifestId,
          m.definitionId,
          m.definitionVersion,
          m.manifestDigest,
          json(m),
          json(request.executionInput),
          editorSha256(request.executionInput),
          m.requestedBy,
          now,
          now,
        );
      for (const [n, i] of request.executionInput.items.entries()) {
        const itemId = 'wfi_' + workflowKey(runId, i.itemId);
        this.db
          .prepare(
            "INSERT INTO studio_workflow_items (id,run_id,ordinal,owner_id,source_id,input_digest,input_pins_json,state,revision,created_at,updated_at) VALUES (?,?,?,?,?,?,?,'pending',1,?,?)",
          )
          .run(itemId, runId, n + 1, i.ownerId, i.sourceId, editorSha256(i), json(i), now, now);
        for (const name of i.stepIds) {
          const s = required(m.steps.find((s) => s.stepId === name)),
            stepId = 'wfs_' + workflowKey(runId, itemId, name);
          const deps = s.dependsOnStepIds.map((d) => 'wfs_' + workflowKey(runId, itemId, d));
          this.db
            .prepare(
              'INSERT INTO studio_workflow_steps (id,run_id,item_id,manifest_step_id,kind,kind_version,input_digest,input_refs_json,dependency_refs_json,operation_key,state,attempt_count,revision,created_at,updated_at) VALUES (?,?,?,?,?,1,?,?,?,?,?,0,1,?,?)',
            )
            .run(
              stepId,
              runId,
              itemId,
              name,
              s.kind,
              editorSha256(i),
              json(s.inputBindings),
              json(deps),
              workflowKey(runId, itemId, name, 1, editorSha256(i)),
              deps.length ? 'pending' : 'ready',
              now,
              now,
            );
        }
      }
      return this.get(runId);
    });
  }
  public get(runId: string): WorkflowRunView {
    const r =
      this.row('SELECT * FROM studio_workflow_runs WHERE id=?', editorId.parse(runId)) ??
      error('WORKFLOW_NOT_FOUND');
    if (!this.aiRequest(runId)) this.request(runId);
    return {
      runId,
      state: String(r.state),
      cancelRequested: r.cancel_requested === 1,
      revision: Number(r.revision),
      items: this.rows(
        'SELECT id,state FROM studio_workflow_items WHERE run_id=? ORDER BY ordinal',
        runId,
      ).map((i) => ({ itemId: String(i.id), state: String(i.state) })),
      steps: this.rows(
        'SELECT * FROM studio_workflow_steps WHERE run_id=? ORDER BY item_id,manifest_step_id',
        runId,
      ).map((s) => ({
        stepId: String(s.id),
        itemId: String(s.item_id),
        state: String(s.state),
        attemptCount: Number(s.attempt_count),
        reason: s.safe_reason_code === null ? null : String(s.safe_reason_code),
      })),
      outputs: this.rows(
        'SELECT o.* FROM studio_workflow_outputs o JOIN studio_workflow_steps s ON s.id=o.step_id WHERE s.run_id=? ORDER BY o.id',
        runId,
      ).map((o) => {
        const envelope = JSON.parse(String(o.outcome_json)) as Record<string, unknown>;
        if (o.result_kind === 'ai_qc' || o.result_kind === 'ai_cut') {
          const table =
            o.result_kind === 'ai_qc' ? 'production_qc_results' : 'production_cut_results';
          const result = this.row(
            `SELECT result_json FROM ${table} WHERE output_id=?`,
            String(o.id),
          );
          if (!result) error('WORKFLOW_OUTPUT_CORRUPT');
          envelope.result = JSON.parse(String(result.result_json)) as unknown;
        }
        const parsed = workflowOutputSchema.safeParse(envelope);
        if (!parsed.success) return error('WORKFLOW_OUTPUT_CORRUPT');
        const v = parsed.data;
        if (
          v.kind !== o.result_kind ||
          v.outcome !== o.outcome ||
          v.digest !== o.result_digest ||
          (v.kind === 'qc_pass0' && v.qcAttemptId !== o.qc_attempt_id) ||
          (v.kind === 'editor_proposal' &&
            (v.proposalId !== o.proposal_id || v.receiptId !== o.editor_receipt_id)) ||
          (v.kind === 'outcome' && v.digest !== workflowKey(v.outcome, v.reason)) ||
          ((v.kind === 'ai_qc' || v.kind === 'ai_cut') && v.digest !== editorSha256(v.result))
        )
          return error('WORKFLOW_OUTPUT_CORRUPT');
        return v;
      }),
    };
  }
  private assert(c: WorkflowExecutionClaim, allowCancel = false): void {
    const r = this.row(
      "SELECT a.id,a.ordinal,a.deadline_at,s.kind,s.operation_key,r.created_at FROM studio_workflow_attempts a JOIN studio_workflow_steps s ON s.id=a.step_id JOIN studio_workflow_leases l ON l.step_id=s.id JOIN studio_workflow_runs r ON r.id=s.run_id WHERE a.id=? AND a.step_id=? AND a.run_id=? AND a.item_id=? AND a.worker_id=? AND a.lease_epoch=? AND l.owner=a.worker_id AND l.epoch=a.lease_epoch AND l.expires_at>? AND a.deadline_at>? AND r.deadline_at>? AND a.state='running' AND a.fence_state='open' AND s.state='running' AND (r.cancel_requested=0 OR ?=1)",
      c.attemptId,
      c.stepId,
      c.runId,
      c.itemId,
      c.owner,
      c.epoch,
      this.now(),
      this.now(),
      this.now(),
      allowCancel ? 1 : 0,
    );
    if (!r) error('WORKFLOW_LEASE_FENCED');
    if (
      r.ordinal !== c.ordinal ||
      r.deadline_at !== c.deadlineAt ||
      r.kind !== c.kind ||
      r.operation_key !== c.operationKey ||
      r.created_at !== c.createdAt
    )
      error('WORKFLOW_CLAIM_MISMATCH');
    if (isWorkflowAiClaim(c)) {
      if (json(c.input) !== json(this.aiRequest(c.runId))) error('WORKFLOW_CLAIM_MISMATCH');
    } else {
      const frozen = this.request(c.runId);
      if (
        json(c.trimProfile) !== json(frozen.manifest.profiles.trim) ||
        !frozen.executionInput.items.some((i) => json(i) === json(c.input))
      )
        error('WORKFLOW_CLAIM_MISMATCH');
    }
    const input = required(
      this.row(
        'SELECT input_digest,input_pins_json FROM studio_workflow_items WHERE id=? AND run_id=?',
        c.itemId,
        c.runId,
      ),
    );
    if (editorSha256(c.input) !== input.input_digest || json(c.input) !== input.input_pins_json)
      error('WORKFLOW_INPUT_MISMATCH');
  }
  public verifyPins(c: WorkflowExecutionClaim) {
    this.assert(c);
    if (isWorkflowAiClaim(c)) this.verifyAiPins(c.input);
    else this.options.verifyPins(this.request(c.runId));
  }
  private record(
    c: WorkflowExecutionClaim,
    phase: WorkflowPhase,
    qcAttemptId: string | null = null,
  ) {
    const n =
      Number(
        required(
          this.row(
            'SELECT coalesce(max(sequence),0) n FROM studio_workflow_checkpoints WHERE attempt_id=?',
            c.attemptId,
          ),
        ).n,
      ) + 1;
    if (n > P.checkpoints) error('WORKFLOW_CHECKPOINT_LIMIT');
    this.db
      .prepare('INSERT INTO studio_workflow_checkpoints VALUES (?,?,?,?,?,?,?,?)')
      .run(
        c.stepId,
        c.attemptId,
        n,
        c.epoch,
        phase,
        json({ schemaVersion: 1 }),
        qcAttemptId,
        this.now(),
      );
  }
  public checkpoint(c: WorkflowExecutionClaim, phase: WorkflowPhase) {
    this.tx(() => {
      this.assert(c);
      if (phase === 'qc_attempt_bound') error('WORKFLOW_CHILD_BINDING_REQUIRED');
      this.record(c, phase);
    });
  }
  public heartbeat(c: WorkflowExecutionClaim) {
    this.tx(() => {
      this.assert(c);
      this.update('leases', c.stepId, {
        heartbeat_at: this.now(),
        expires_at: this.later(P.leaseMs),
      });
    });
  }
  public claim(owner: string): WorkflowClaim | null {
    const claim = this.claimInternal(owner, false);
    if (claim && isWorkflowAiClaim(claim)) error('WORKFLOW_CLAIM_MISMATCH');
    return claim;
  }
  public claimWork(owner: string): WorkflowExecutionClaim | null {
    return this.claimInternal(owner, true);
  }
  private claimInternal(owner: string, includeAi: boolean): WorkflowExecutionClaim | null {
    editorId.parse(owner);
    this.recover();
    return this.tx(() => {
      if (
        this.row(
          "SELECT id FROM studio_workflow_attempts WHERE state='running' AND fence_state='open'",
        )
      )
        return null;
      const filter = includeAi
        ? ''
        : ` AND definition_id NOT IN ('${aiDefinition}','${aiCutDefinition}')`;
      const active = this.row(
        `SELECT id FROM studio_workflow_runs WHERE state='running'${filter} ORDER BY created_at,id LIMIT 1`,
      );
      const r =
        active ??
        this.row(
          `SELECT id FROM studio_workflow_runs WHERE state='queued' AND cancel_requested=0${filter} ORDER BY created_at,id LIMIT 1`,
        );
      if (!r) return null;
      const runId = String(r.id);
      const ai = this.aiRequest(runId);
      const req = ai ? null : this.request(runId);
      const steps = this.rows(
        "SELECT * FROM studio_workflow_steps WHERE run_id=? AND state IN ('pending','ready','retry_wait') ORDER BY item_id,manifest_step_id",
        runId,
      );
      for (const s of steps) {
        const deps = JSON.parse(String(s.dependency_refs_json)) as string[];
        const parents = deps.map(
          (id) =>
            this.row(
              'SELECT state FROM studio_workflow_steps WHERE id=? AND run_id=? AND item_id=?',
              id,
              runId,
              String(s.item_id),
            ) ?? error('WORKFLOW_DEPENDENCY_MISMATCH'),
        );
        if (parents.some((p) => terminal.includes(String(p.state)) && p.state !== 'completed')) {
          this.update('steps', String(s.id), {
            state: 'blocked',
            safe_reason_code: 'WORKFLOW_DEPENDENCY_REFUSED',
            finished_at: this.now(),
          });
          continue;
        }
        if (
          parents.some((p) => p.state !== 'completed') ||
          (s.next_eligible_at !== null && String(s.next_eligible_at) > this.now())
        )
          continue;
        const item = required(
          this.row('SELECT * FROM studio_workflow_items WHERE id=?', String(s.item_id)),
        );
        const input = JSON.parse(String(item.input_pins_json)) as WorkflowItemInput;
        if (
          editorSha256(input) !== item.input_digest ||
          !(ai
            ? json(ai) === item.input_pins_json
            : req?.executionInput.items.some((i) => json(i) === item.input_pins_json))
        )
          error('WORKFLOW_SNAPSHOT_CORRUPT');
        if (!active)
          this.update('runs', runId, {
            state: 'running',
            started_at: this.now(),
            deadline_at: this.later(P.runMs),
          });
        const prior = this.row(
          'SELECT id FROM studio_workflow_attempts WHERE step_id=? ORDER BY ordinal DESC LIMIT 1',
          String(s.id),
        );
        const lease = this.row(
            'SELECT * FROM studio_workflow_leases WHERE step_id=?',
            String(s.id),
          ),
          epoch = Number(lease?.epoch ?? 0) + 1,
          ordinal = Number(s.attempt_count) + 1;
        if (ordinal > (ai ? 1 : P.attempts)) error('WORKFLOW_ATTEMPT_LIMIT');
        const common = {
          runId,
          itemId: String(item.id),
          stepId: String(s.id),
          attemptId: 'wfa_' + workflowKey(s.id, ordinal),
          owner,
          epoch,
          ordinal,
          operationKey: String(s.operation_key),
          deadlineAt: this.later(
            ai
              ? WORKFLOW_AI_QC_DEADLINES[ai.kind]
              : s.kind === 'technical_analysis'
                ? P.qcMs
                : P.proposalMs,
          ),
          createdAt: String(
            required(this.row('SELECT created_at FROM studio_workflow_runs WHERE id=?', runId))
              .created_at,
          ),
        };
        const c: WorkflowExecutionClaim =
          ai?.kind === 'ai_cut_proposal'
            ? { ...common, input: ai, kind: ai.kind }
            : ai
              ? { ...common, input: ai, kind: ai.kind }
              : {
                  ...common,
                  input,
                  kind: s.kind as WorkflowClaim['kind'],
                  trimProfile: required(req).manifest.profiles.trim,
                };
        if (lease)
          this.update('leases', c.stepId, {
            owner,
            epoch,
            acquired_at: this.now(),
            heartbeat_at: this.now(),
            expires_at: this.later(P.leaseMs),
          });
        else
          this.db
            .prepare('INSERT INTO studio_workflow_leases VALUES (?,?,?,?,?,?,1,?,?)')
            .run(
              c.stepId,
              owner,
              epoch,
              this.now(),
              this.now(),
              this.later(P.leaseMs),
              this.now(),
              this.now(),
            );
        this.update('steps', c.stepId, {
          state: 'running',
          attempt_count: ordinal,
          next_eligible_at: null,
        });
        this.update('items', c.itemId, { state: 'running' });
        this.db
          .prepare(
            "INSERT INTO studio_workflow_attempts (id,step_id,run_id,item_id,ordinal,retry_of_attempt_id,lease_epoch,worker_id,state,fence_state,started_at,deadline_at,revision,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,'running','open',?,?,1,?,?)",
          )
          .run(
            c.attemptId,
            c.stepId,
            c.runId,
            c.itemId,
            ordinal,
            prior ? String(prior.id) : null,
            epoch,
            owner,
            this.now(),
            c.deadlineAt,
            this.now(),
            this.now(),
          );
        this.record(c, 'prepared');
        // Re-read frozen scope in the claim transaction. A stale input never dispatches.
        try {
          if (ai) this.verifyAiPins(ai);
          else this.options.verifyPins(required(req));
        } catch {
          this.finish(c, 'needs_review', 'WORKFLOW_INPUT_STALE');
          this.aggregate(runId);
          return null;
        }
        return c;
      }
      this.aggregate(runId);
      return null;
    });
  }
  private finish(
    c: WorkflowExecutionClaim,
    outcome: WorkflowStepOutcome,
    reason: string | null = null,
  ) {
    this.update('attempts', c.attemptId, {
      state:
        outcome === 'cancelled'
          ? 'cancelled'
          : outcome === 'completed'
            ? 'completed'
            : 'failed_permanent',
      fence_state: 'completed',
      finished_at: this.now(),
      safe_error_code: reason,
    });
    this.update('steps', c.stepId, {
      state: outcome,
      safe_reason_code: reason,
      finished_at: this.now(),
    });
    this.update('leases', c.stepId, { expires_at: this.now() });
  }
  private aggregate(runId: string) {
    for (const i of this.rows('SELECT id FROM studio_workflow_items WHERE run_id=?', runId)) {
      const steps = this.rows(
        'SELECT id,state,dependency_refs_json FROM studio_workflow_steps WHERE item_id=?',
        String(i.id),
      );
      for (const s of steps.filter((s) => s.state === 'pending')) {
        const deps = JSON.parse(String(s.dependency_refs_json)) as string[];
        if (
          deps.some((id) =>
            steps.some(
              (x) => x.id === id && terminal.includes(String(x.state)) && x.state !== 'completed',
            ),
          )
        ) {
          this.update('steps', String(s.id), {
            state: 'blocked',
            safe_reason_code: 'WORKFLOW_DEPENDENCY_REFUSED',
            finished_at: this.now(),
          });
          s.state = 'blocked';
        }
      }
      const states = steps.map((s) => String(s.state)),
        a = aggregateWorkflowOutcomes(states);
      const state =
        a === 'completed_with_issues'
          ? states.includes('insufficient')
            ? 'insufficient'
            : 'failed'
          : a;
      this.update('items', String(i.id), {
        state,
        finished_at: a === 'running' ? null : this.now(),
      });
    }
    const r = required(
      this.row('SELECT state,cancel_requested FROM studio_workflow_runs WHERE id=?', runId),
    );
    const states = this.rows('SELECT state FROM studio_workflow_items WHERE run_id=?', runId).map(
      (i) => String(i.state),
    );
    const a = aggregateWorkflowOutcomes(states),
      state = r.cancel_requested === 1 && a !== 'running' ? 'cancelled' : a;
    if (state !== 'running' || r.state !== 'queued')
      this.update('runs', runId, { state, finished_at: state === 'running' ? null : this.now() });
  }
  public cancel(runId: string): WorkflowRunView {
    return this.tx(() => {
      const view = this.get(runId);
      if (terminal.includes(view.state) || view.state === 'completed_with_issues') return view;
      this.update('runs', runId, { cancel_requested: 1 });
      for (const a of this.rows(
        "SELECT * FROM studio_workflow_attempts WHERE run_id=? AND fence_state='open'",
        runId,
      )) {
        this.update('attempts', String(a.id), {
          state: 'cancelled',
          fence_state: 'lost',
          finished_at: this.now(),
        });
        this.fenceChild(String(a.id));
        this.update('leases', String(a.step_id), { expires_at: this.now() });
      }
      for (const s of this.rows('SELECT id,state FROM studio_workflow_steps WHERE run_id=?', runId))
        if (!terminal.includes(String(s.state)))
          this.update('steps', String(s.id), {
            state: 'cancelled',
            safe_reason_code: 'WORKFLOW_CANCELLED',
            finished_at: this.now(),
          });
      this.aggregate(runId);
      return this.get(runId);
    });
  }
  private fenceChild(attemptId: string) {
    const child = this.rows(
      'SELECT qc_attempt_id FROM studio_workflow_checkpoints WHERE attempt_id=? AND qc_attempt_id IS NOT NULL',
      attemptId,
    );
    for (const c of child)
      this.db
        .prepare(
          "UPDATE studio_qc_analysis_attempts SET state='fenced_out',completed_at=? WHERE id=? AND state='running'",
        )
        .run(this.now(), String(c.qc_attempt_id));
  }
  public recover() {
    this.tx(() => {
      const expired = this.rows(
        "SELECT a.*,s.kind,l.owner,l.epoch FROM studio_workflow_attempts a JOIN studio_workflow_leases l ON l.step_id=a.step_id JOIN studio_workflow_steps s ON s.id=a.step_id JOIN studio_workflow_runs r ON r.id=a.run_id WHERE a.fence_state='open' AND (l.expires_at<=? OR a.deadline_at<=? OR r.deadline_at<=?)",
        this.now(),
        this.now(),
        this.now(),
      );
      for (const a of expired) {
        const phase = this.row(
          'SELECT phase FROM studio_workflow_checkpoints WHERE attempt_id=? ORDER BY sequence DESC LIMIT 1',
          String(a.id),
        );
        const disposition = classifyWorkflowRecovery(String(phase?.phase)),
          run = required(
            this.row('SELECT deadline_at FROM studio_workflow_runs WHERE id=?', String(a.run_id)),
          );
        const isAi =
          a.kind === 'ai_qc_quick' || a.kind === 'ai_qc_deep' || a.kind === 'ai_cut_proposal';
        const reason =
          isAi && String(a.deadline_at) <= this.now()
            ? a.kind === 'ai_cut_proposal'
              ? 'WORKFLOW_AI_CUT_TIMEOUT'
              : 'WORKFLOW_AI_QC_TIMEOUT'
            : 'WORKFLOW_RECOVERY_REVIEW';
        const delay = isAi ? null : workflowRetryDelay(Number(a.ordinal)),
          retry =
            disposition !== 'review' && delay !== null && String(run.deadline_at) > this.now();
        this.update('attempts', String(a.id), {
          state: disposition === 'review' ? 'uncertain' : 'interrupted',
          fence_state: 'expired',
          finished_at: this.now(),
          safe_error_code: retry ? 'WORKFLOW_RECOVERED' : reason,
        });
        this.fenceChild(String(a.id));
        this.update('steps', String(a.step_id), {
          state: retry ? 'retry_wait' : 'needs_review',
          next_eligible_at: retry ? this.later(required(delay)) : null,
          safe_reason_code: retry ? 'WORKFLOW_RECOVERED' : reason,
          finished_at: retry ? null : this.now(),
        });
        this.aggregate(String(a.run_id));
      }
      // Runs with no live step still respect their immutable overall deadline.
      for (const r of this.rows(
        "SELECT id FROM studio_workflow_runs WHERE state='running' AND deadline_at<=?",
        this.now(),
      )) {
        for (const s of this.rows(
          'SELECT id,state FROM studio_workflow_steps WHERE run_id=?',
          String(r.id),
        ))
          if (!terminal.includes(String(s.state)))
            this.update('steps', String(s.id), {
              state: 'needs_review',
              safe_reason_code: 'WORKFLOW_RUN_DEADLINE',
              finished_at: this.now(),
            });
        this.aggregate(String(r.id));
      }
    });
  }
  public fail(c: WorkflowExecutionClaim, reason: string, retryable = false) {
    editorId.parse(reason);
    this.tx(() => {
      this.assert(c);
      const delay = workflowRetryDelay(c.ordinal);
      // Only a definite, explicitly named local transient failure may be retried.
      const retry =
        !isWorkflowAiClaim(c) &&
        retryable &&
        reason === 'WORKFLOW_LOCAL_TRANSIENT' &&
        delay !== null;
      if (retry) {
        this.update('attempts', c.attemptId, {
          state: 'failed_retryable',
          fence_state: 'lost',
          safe_error_code: reason,
          finished_at: this.now(),
        });
        this.fenceChild(c.attemptId);
        this.update('leases', c.stepId, { expires_at: this.now() });
        this.update('steps', c.stepId, {
          state: 'retry_wait',
          next_eligible_at: this.later(required(delay)),
          safe_reason_code: reason,
        });
      } else {
        this.finish(c, 'needs_review', reason);
        this.fenceChild(c.attemptId);
      }
      this.aggregate(c.runId);
    });
  }
  public qcFor(c: WorkflowClaim): StudioQCRepository {
    return new StudioQCRepository(this.db, {
      verifyEvidenceArtifact: this.options.verifyEvidenceArtifact,
      workflow: {
        assert: () => {
          try {
            this.assert(c);
            this.options.verifyPins(this.request(c.runId));
          } catch {
            throw new QCError('QC_LEASE_FENCED');
          }
        },
        assertIdentityAvailable: (identityId) => {
          const running = this.rows(
            "SELECT id FROM studio_qc_analysis_attempts WHERE identity_id=? AND state='running'",
            identityId,
          );
          for (const a of running) {
            const bound = this.row(
              'SELECT a.fence_state,l.expires_at FROM studio_workflow_checkpoints p JOIN studio_workflow_attempts a ON a.id=p.attempt_id JOIN studio_workflow_leases l ON l.step_id=a.step_id WHERE p.qc_attempt_id=?',
              String(a.id),
            );
            if (!bound || bound.fence_state === 'open' || String(bound.expires_at) > this.now())
              throw new QCError('QC_WORKFLOW_CHILD_BUSY');
          }
        },
        bind: (a) => {
          this.assert(c);
          this.record(c, 'qc_attempt_bound', a.attemptId);
        },
      },
    });
  }
  public recoverQC(c: WorkflowClaim): QCEvaluation | null {
    this.assert(c);
    const child = this.row(
      'SELECT p.qc_attempt_id,q.state FROM studio_workflow_checkpoints p JOIN studio_workflow_attempts a ON a.id=p.attempt_id JOIN studio_qc_analysis_attempts q ON q.id=p.qc_attempt_id WHERE p.step_id=? ORDER BY a.ordinal DESC,p.sequence DESC LIMIT 1',
      c.stepId,
    );
    if (!child) return null;
    const report = this.row(
      'SELECT report_digest FROM studio_qc_pass0_reports WHERE attempt_id=?',
      String(child.qc_attempt_id),
    );
    if (!report) {
      if (!['fenced_out', 'failed_retryable', 'failed_permanent'].includes(String(child.state)))
        error('WORKFLOW_QC_RECONCILIATION_REQUIRED');
      return null;
    }
    const identity = this.row(
      'SELECT id FROM studio_qc_analysis_identities WHERE identity_digest=?',
      c.input.identity.identityDigest,
    );
    if (!identity) return error('WORKFLOW_QC_RECONCILIATION_REQUIRED');
    const evaluation = this.qcFor(c).findValidCachedEvaluation({
      ...c.input.identity,
      identityId: String(identity.id),
    });
    if (
      !evaluation ||
      evaluation.report.attemptId !== child.qc_attempt_id ||
      evaluation.report.reportDigest !== report.report_digest ||
      json(evaluation.report.coverage.clipRange) !== json(c.input.clipRange)
    )
      return error('WORKFLOW_QC_RECONCILIATION_REQUIRED');
    return evaluation;
  }
  private evaluation(c: WorkflowClaim, stepId: string): QCEvaluation {
    const identityRow = this.row(
      'SELECT id FROM studio_qc_analysis_identities WHERE identity_digest=?',
      c.input.identity.identityDigest,
    );
    if (!identityRow) return error('WORKFLOW_QC_RESULT_MISSING');
    const q = this.qcFor(c),
      identity = { ...c.input.identity, identityId: String(identityRow.id) };
    const e = q.findValidCachedEvaluation(identity);
    const output = this.row(
      "SELECT qc_attempt_id,result_digest FROM studio_workflow_outputs WHERE step_id=? AND result_kind='qc_pass0'",
      stepId,
    );
    if (
      !e ||
      output?.qc_attempt_id !== e.report.attemptId ||
      output.result_digest !== e.report.reportDigest ||
      json(e.report.coverage.clipRange) !== json(c.input.clipRange)
    )
      error('WORKFLOW_QC_RESULT_MISMATCH');
    return required(e);
  }
  public analysisFor(c: WorkflowClaim): QCEvaluation {
    this.assert(c);
    const s = required(
      this.row('SELECT dependency_refs_json FROM studio_workflow_steps WHERE id=?', c.stepId),
    );
    const deps = JSON.parse(String(s.dependency_refs_json)) as string[];
    if (deps.length !== 1) return error('WORKFLOW_DEPENDENCY_MISMATCH');
    return this.evaluation(c, required(deps[0]));
  }
  private output(c: WorkflowExecutionClaim, o: WorkflowOutput) {
    workflowOutputSchema.parse(o);
    const slot = isWorkflowAiClaim(c)
      ? c.kind === 'ai_cut_proposal'
        ? cutSlot
        : aiSlot
      : this.technicalOutputSlot(c);
    const outputId = 'wfo_' + workflowKey(c.stepId, slot);
    const proposal = o.kind === 'ai_qc' || o.kind === 'ai_cut';
    this.options.barrier?.('before_output');
    this.db
      .prepare('INSERT INTO studio_workflow_outputs VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(
        outputId,
        c.stepId,
        slot,
        c.attemptId,
        o.kind,
        o.outcome,
        o.digest,
        o.kind === 'qc_pass0' ? o.qcAttemptId : null,
        o.kind === 'editor_proposal' ? o.proposalId : null,
        o.kind === 'editor_proposal' ? o.receiptId : null,
        json(proposal ? { kind: o.kind, outcome: o.outcome, digest: o.digest } : o),
        this.now(),
      );
    if (proposal) {
      const table = o.kind === 'ai_qc' ? 'production_qc_results' : 'production_cut_results';
      this.db.prepare(`INSERT INTO ${table} VALUES (?,?)`).run(outputId, json(o.result));
    }
    this.record(c, 'output_committed');
    this.finish(c, o.outcome, o.kind === 'outcome' ? o.reason : null);
    this.aggregate(c.runId);
    this.options.barrier?.('before_commit');
  }
  private technicalOutputSlot(c: WorkflowClaim): string {
    const req = this.request(c.runId);
    const step = required(
      this.row('SELECT manifest_step_id FROM studio_workflow_steps WHERE id=?', c.stepId),
    );
    return required(
      required(req.manifest.steps.find((candidate) => candidate.stepId === step.manifest_step_id))
        .outputSlots[0],
    ).slotId;
  }

  public publishAi(c: WorkflowAiClaim, raw: WorkflowAiQcResult): void {
    const result = workflowAiQcResultSchema.parse(raw);
    this.tx(() => {
      this.assert(c);
      this.verifyAiPins(c.input);
      if ((c.kind === 'ai_qc_deep') !== Boolean(result.coverage))
        error('WORKFLOW_OUTPUT_KIND_INVALID');
      this.output(c, {
        kind: 'ai_qc',
        outcome: result.verdict === 'insufficient_evidence' ? 'insufficient' : 'completed',
        digest: editorSha256(result),
        result,
      });
    });
  }
  public publishAiCut(c: WorkflowAiCutClaim, raw: WorkflowAiCutResult): void {
    const result = workflowAiCutResultSchema.parse(raw);
    this.tx(() => {
      this.verifyPins(c);
      if (
        result.proposal.takeId !== c.input.assetId ||
        result.proposal.inSec >= result.proposal.outSec
      )
        error('WORKFLOW_OUTPUT_KIND_INVALID');
      this.output(c, {
        kind: 'ai_cut',
        outcome: 'completed',
        digest: editorSha256(result),
        result,
      });
    });
  }
  public publishQC(c: WorkflowClaim, e: QCEvaluation) {
    if (c.kind !== 'technical_analysis') error('WORKFLOW_OUTPUT_KIND_INVALID');
    const report = validateQCPass0Report(e.report);
    this.tx(() => {
      this.verifyPins(c);
      const r = this.row(
        'SELECT r.*,i.identity_digest FROM studio_qc_pass0_reports r JOIN studio_qc_analysis_identities i ON i.id=r.identity_id WHERE attempt_id=?',
        report.attemptId,
      );
      if (
        r?.report_digest !== report.reportDigest ||
        r.identity_digest !== c.input.identity.identityDigest ||
        json(report.coverage.clipRange) !== json(c.input.clipRange) ||
        !e.evidence.every(this.options.verifyEvidenceArtifact)
      )
        error('WORKFLOW_QC_RESULT_MISMATCH');
      this.output(c, {
        kind: 'qc_pass0',
        outcome:
          report.coverage.coverageComplete && report.technicalOutcome !== 'INSUFFICIENT_EVIDENCE'
            ? 'completed'
            : 'needs_review',
        qcAttemptId: report.attemptId,
        digest: report.reportDigest,
      });
    });
  }
  public publishProposal(c: WorkflowClaim, p: EditProposalV1) {
    this.tx(() => {
      this.verifyPins(c);
      if (
        c.kind !== 'technical_trim_proposal' ||
        p.workflowRunId !== c.runId ||
        p.workflowItemId !== c.itemId ||
        p.proposalId !== 'qcp_' + c.operationKey ||
        p.createdAt !== c.createdAt ||
        p.profileId !== c.trimProfile.id ||
        p.profileVersion !== c.trimProfile.version ||
        p.profileDigest !== c.trimProfile.digest ||
        p.timelineId !== c.input.target?.timelineId ||
        p.targetDocumentDigest !== c.input.target.documentDigest
      )
        error('WORKFLOW_PROPOSAL_MISMATCH');
      this.options.barrier?.('before_proposal');
      const receiptId = 'wfc_' + c.operationKey;
      this.editor.createWorkflowProposalInTransaction(
        {
          schemaVersion: 1,
          commandId: receiptId,
          actorKind: 'workflow',
          producerId: 'm08_qc_pass0:technical_trim_producer:1',
          kind: 'createProposal',
          expectedReviewRevision: 0,
          proposal: p,
        },
        c.runId,
        () => this.options.barrier?.('after_proposal_insert'),
      );
      this.options.barrier?.('after_receipt');
      this.output(c, {
        kind: 'editor_proposal',
        outcome: 'completed',
        proposalId: p.proposalId,
        receiptId,
        digest: p.proposalDigest,
      });
    });
  }
  public publishOutcome(c: WorkflowClaim, outcome: WorkflowStepOutcome, reason: string) {
    editorId.parse(reason);
    this.tx(() => {
      this.assert(c);
      if (outcome === 'completed') error('WORKFLOW_OUTCOME_INVALID');
      this.output(c, { kind: 'outcome', outcome, reason, digest: workflowKey(outcome, reason) });
    });
  }
}

function required<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new WorkflowRuntimeError('WORKFLOW_INTEGRITY');
  return value;
}
