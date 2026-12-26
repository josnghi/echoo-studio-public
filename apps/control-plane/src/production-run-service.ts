import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { z } from 'zod';
import {
  generationIntentSchema,
  studioGenerationDraftSaveSchema,
} from '../../../packages/contracts/src/index';
import {
  flowVideoQuote,
  isAllowedVideoEstimate,
  MAX_PRODUCTION_ESTIMATE,
} from '../../../packages/contracts/src/flow-video-quote';
import { newClientRequestId } from '../../../packages/contracts/src/client-request';
import {
  PreparationError,
  type PreparationBinding,
} from '../../../packages/contracts/src/generation-preparation';
import { generationIntentHash } from '../../../packages/application/src/generation-preparation-service';
import {
  videoGenerationSettings,
  type GenerationIntent,
} from '../../../packages/contracts/src/live-execution';
import { MEDIA_PROBE_PROFILE_DIGEST } from '../../../packages/domain/src/media-probe';
import { productionVideoConfig } from './production/job-config';
import { productionGenerationStatus } from './production/generation-status';
import { draftProductionRepair } from './production/repair';
import { briefQcRisks, productionQcRisks, productionQcSpan } from './production/qc-risk';
import { productionWork, type ProductionWork } from './production/supervisor';
import { productionReport } from './production/report';
import type { ProductionAssemblyPort, ProductionDraftTake } from './production/assembly';
import { productionDraftCommand } from '../../../packages/persistence/src/production-assembly';
import {
  productionWorkspaceBoardSchema,
  type ProductionWorkspaceBoard,
  type ProductionBriefJob,
  type ProductionDraft,
} from '../../../packages/contracts/src/production-board';
import type { EditorCommandResult } from '../../../packages/contracts/src/studio-editor';
import type { ProductionFilmCut } from '../../../packages/application/src/ai-cut-editor';
import { editorSha256 } from '../../../packages/domain/src/editor-canonical';
import {
  productionBriefPlan,
  productionBriefSupplier,
  productionPromptHooks,
} from './production/planning';
import { ApplicationError } from '../../../packages/application/src/index';
import {
  SupplierCliError,
  type SupplierCliErrorCode,
  type SupplierCliResult,
} from '../../../packages/contracts/src/supplier-cli';
import {
  briefJobRecord,
  ProductionBriefJobStore,
  redactBriefDiagnostic,
  type BriefFailureCode,
} from './production/brief-job';
import type { StudioPromptAssistService } from '../../../packages/application/src/studio-prompt-assist';
import type { EchooRuntime } from './runtime';
import {
  dispatchProductionOutbound,
  type ProductionOutboundPlan,
  type ProductionOutboundStage,
} from '../../../packages/adapters/src/supplier-cli/outbound-manifest';
import { promptAssistPresetSchema } from '../../../packages/contracts/src/studio-prompt-assist';
import {
  EDITOR_LIMITS,
  editorDigest,
  editorId,
  editorRevision,
} from '../../../packages/contracts/src/studio-editor';
import {
  productionBoardViewSchema,
  productionCreditsSchema,
  productionEvaluationModeSchema,
  productionItemSchema,
  productionJobSchema,
  productionRunSchema,
  type ProductionDecision,
  type ProductionBoardView,
  type ProductionCreditEvidence,
  type OutboundDispatchManifest,
  type ProductionEvent,
  type ProductionItem,
  type ProductionJob,
  type ProductionRun,
  type ProductionRunState,
} from '../../../packages/contracts/src/production-run';
import {
  canItemTransition,
  canReserveBatch,
  canRelease,
  canRunTransition,
  configDigest,
  headroom,
  matchPreparedToApproval,
  qcAutoRunAllowed,
  type ProductionExposure,
  type ProductionReleaseEvidence,
  type ProductionSpendJob,
} from '../../../packages/domain/src/production-run';
import type { SqliteStore } from '../../../packages/persistence/src/index';
import type { ProductionBrowserOperation } from '../../../packages/loopback-transport/src/contracts/index';
import {
  workflowAiQcInputSchema,
  type WorkflowAiCutInput,
  type WorkflowAiQcInput,
} from '../../../packages/contracts/src/workflow-runtime';

type Storage = Parameters<Parameters<SqliteStore['connectProductionCoordinator']>[0]>[0];
type ProductionEngine = Pick<
  EchooRuntime,
  'application' | 'decisions' | 'store' | 'live' | 'preparations' | 'assets'
>;
const runInput = z.object({ runId: editorId }).strict();
const revisionInput = runInput.extend({ expectedRevision: editorRevision });
const reason = z.string().trim().min(1);
const productionEstimate = z.int().positive().max(MAX_PRODUCTION_ESTIMATE);
const specInput = revisionInput.extend({
  jobs: z
    .array(
      z
        .object({
          itemId: editorId,
          intent: generationIntentSchema,
          estQuote: productionEstimate,
        })
        .strict(),
    )
    .min(1),
});
const batchInput = revisionInput.extend({
  presence: z.object({ sessionId: editorId }).strict().optional(),
  jobs: z
    .array(
      z
        .object({
          id: editorId,
          configDigest: editorDigest,
          approvedMax: productionEstimate,
          intent: generationIntentSchema,
        })
        .strict(),
    )
    .min(1),
});
const createInput = z
  .object({
    contentId: editorId,
    preset: promptAssistPresetSchema,
    creditCeiling: productionCreditsSchema,
    approvalValidityHours: z.int().min(1).max(72).default(24),
    evaluationMode: productionEvaluationModeSchema.default('normal'),
  })
  .strict();
const runColumns = `id, project_id AS projectId, content_id AS contentId, preset,
  credit_ceiling AS creditCeiling, approval_validity_hours AS approvalValidityHours,
  evaluation_mode AS evaluationMode, state, revision`;
const unsubmittedStates: ReadonlySet<ProductionJob['state']> = new Set([
  'specified',
  'approved',
  'queued',
  'preparing',
  'needs_reapproval',
]);
const terminalStates = "'cancelled','completed','completed_with_omissions','failed'";

class ProductionRunError extends Error {
  public constructor(
    public readonly code: string,
    message = code,
  ) {
    super(message);
  }
}

function parseProductionInput<Schema extends z.ZodType>(
  schema: Schema,
  input: unknown,
): z.output<Schema> {
  const result = schema.safeParse(input);
  if (!result.success) throw new ProductionRunError('PRODUCTION_INVALID_INPUT');
  return result.data;
}

export class ProductionRunService {
  private readonly activeBriefs = new Map<
    string,
    { id: string; startedAt: string; controller: AbortController }
  >();
  private readonly activePrompts = new Map<
    string,
    { id: string; startedAt: string; controller: AbortController }
  >();
  private assembly?: ProductionAssemblyPort;
  private quality?: {
    workflow: EchooRuntime['workflow'];
    media: Pick<EchooRuntime['media'], 'registerGeneratedSource'>;
  };
  private planning?: {
    runtimeRoot: string;
    promptAssist: StudioPromptAssistService;
    briefSupplier: typeof productionBriefSupplier;
    briefJobs: ProductionBriefJobStore;
  };

  public constructor(
    private readonly storage: Storage,
    private readonly engine?: ProductionEngine,
  ) {}

  public configureQuality(quality: NonNullable<ProductionRunService['quality']>): void {
    this.quality = quality;
  }
  public configureAssembly(assembly: ProductionAssemblyPort): void {
    this.assembly = assembly;
  }

  public configurePlanning(
    runtimeRoot: string,
    promptAssist: StudioPromptAssistService,
    briefSupplier = productionBriefSupplier,
    briefJobsRoot = path.join(runtimeRoot, 'production-brief-jobs'),
  ): void {
    this.planning = {
      runtimeRoot,
      promptAssist,
      briefSupplier,
      briefJobs: new ProductionBriefJobStore(briefJobsRoot),
    };
  }

  public available(): boolean {
    return (
      this.storage.db.prepare('SELECT 1 FROM schema_migrations WHERE version=49').get() !==
      undefined
    );
  }

  public dispatch(operation: ProductionBrowserOperation, input: unknown): unknown {
    switch (operation) {
      case 'production/create':
        return this.create(input);
      case 'production/get':
        return this.get(parseProductionInput(runInput, input).runId);
      case 'production/board': {
        const address = parseProductionInput(
          z.union([runInput, z.object({ contentId: editorId }).strict()]),
          input,
        );
        if ('runId' in address) return this.board(address.runId);
        const row = this.storage.db
          .prepare(
            'SELECT id FROM production_runs WHERE content_id=? ORDER BY created_at DESC,rowid DESC LIMIT 1',
          )
          .get(address.contentId);
        return typeof row?.id === 'string' ? this.workspaceBoard(row.id) : null;
      }
      case 'production/pause':
      case 'production/resume': {
        const { runId, expectedRevision } = parseProductionInput(revisionInput, input);
        return this.change(runId, expectedRevision, (run) => {
          if (operation === 'production/resume' && run.state !== 'paused') {
            throw new ProductionRunError('PRODUCTION_TRANSITION_REFUSED');
          }
          const next = operation === 'production/pause' ? 'paused' : this.resumeState(run.id);
          this.setRunState(run, next, 'person', operation);
        });
      }
      case 'production/cancel': {
        const { runId, expectedRevision } = parseProductionInput(revisionInput, input);
        const run = this.change(runId, expectedRevision, (current) => {
          this.setRunState(current, 'cancelled', 'person', operation);
          this.cancelUnsubmitted(current.id);
        });
        this.finishEngineCancellations(run.id);
        return run;
      }
      case 'production/omit-item': {
        const request = parseProductionInput(
          revisionInput.extend({ itemId: editorId, reason }),
          input,
        );
        const run = this.change(request.runId, request.expectedRevision, (current) => {
          const item = this.items(current.id).find(({ id }) => id === request.itemId);
          if (
            !item ||
            ['paused', 'cancelled', 'completed', 'completed_with_omissions', 'failed'].includes(
              current.state,
            )
          ) {
            throw new ProductionRunError('PRODUCTION_TRANSITION_REFUSED');
          }
          const decision = this.decision(current.id, 'omission', request.reason, item.id, []);
          this.setItemState(item, 'omitted_by_decision', 'person', operation, [decision]);
          this.cancelUnsubmitted(current.id, item.id);
        });
        this.finishEngineCancellations(run.id);
        return run;
      }
      case 'production/record-decision': {
        if (input && typeof input === 'object' && 'kind' in input) {
          if (input.kind === 'draft_brief' || input.kind === 'save_brief_script') {
            const { kind, ...fields } = input;
            return kind === 'draft_brief' ? this.draftBrief(fields) : this.saveBriefScript(fields);
          }
          if (input.kind === 'cancel_brief') {
            const { kind, ...fields } = input;
            return this.cancelBrief(fields);
          }
          if (input.kind === 'draft_prompts') {
            const { kind, ...fields } = input;
            const { runId, expectedRevision, jobId } = parseProductionInput(
              revisionInput.extend({ jobId: z.uuid().optional() }),
              fields,
            );
            return this.draftPrompts(runId, expectedRevision, jobId);
          }
          if (input.kind === 'cancel_prompts') {
            const { kind, ...fields } = input;
            const { runId, jobId } = parseProductionInput(
              runInput.extend({ jobId: z.uuid() }),
              fields,
            );
            const active = this.activePrompts.get(runId);
            if (active?.id !== jobId) return { cancelled: false };
            active.controller.abort();
            return { cancelled: true };
          }
          if (
            input.kind === 'save_prompt_batch' ||
            input.kind === 'specify_jobs' ||
            input.kind === 'approve_batch'
          ) {
            const { kind, ...fields } = input;
            if (kind === 'save_prompt_batch') return this.savePromptBatch(fields);
            if (kind === 'specify_jobs') return this.specifyJobs(fields);
            return this.approveBatch(fields);
          }
          if (input.kind === 'attach_take') return this.attachTake(input);
          if (input.kind === 'retry_qc') return this.retryQc(input);
          if (input.kind === 'draft_repair') return this.draftRepair(input);
          if (input.kind === 'specify_retake') return this.specifyRetake(input);
          if (input.kind === 'use_draft') return this.useDraft(input);
          if (input.kind === 'request_ai_cut') return this.requestAiCut(input);
          if (input.kind === 'apply_ai_cuts') return this.applyAiCuts(input);
          if (input.kind === 'undo_ai_cuts') return this.undoAiCuts(input);
          if (
            input.kind === 'request_final_review' ||
            input.kind === 'final_review' ||
            input.kind === 'complete_run'
          )
            return this.finishDraft(input);
        }
        if (
          input &&
          typeof input === 'object' &&
          'kind' in input &&
          input.kind === 'credit_reconciliation'
        ) {
          const request = parseProductionInput(
            revisionInput.extend({
              kind: z.literal('credit_reconciliation'),
              jobId: editorId,
              outcome: z.literal('no_charge'),
              reason,
            }),
            input,
          );
          return this.change(request.runId, request.expectedRevision, (run) => {
            const job = this.jobs(run.id).find(({ id }) => id === request.jobId);
            if (!job?.liveJobId)
              throw new ProductionRunError('PRODUCTION_CREDIT_RECONCILIATION_REFUSED');
            const decision = this.decision(run.id, request.kind, request.reason, job.itemId, [
              job.id,
            ]);
            if (!this.storage.reconcileProductionNoCharge(job.liveJobId, decision.id))
              throw new ProductionRunError('PRODUCTION_CREDIT_RECONCILIATION_REFUSED');
          });
        }
        if (input && typeof input === 'object' && 'kind' in input && input.kind === 'verdict_ref') {
          const request = parseProductionInput(
            revisionInput.extend({
              kind: z.literal('verdict_ref'),
              itemId: editorId,
              takeId: editorId,
              verdict: z.enum(['Đạt', 'Loại']),
              reason,
            }),
            input,
          );
          return this.change(request.runId, request.expectedRevision, (run) => {
            const item = this.items(run.id).find(({ id }) => id === request.itemId);
            const take = item && this.acquiredTake(run, item);
            if (
              item?.state !== 'awaiting_verdict' ||
              take?.id !== request.takeId ||
              !this.qcStage(run, Boolean(take.reused))
            )
              throw new ProductionRunError('PRODUCTION_TRANSITION_REFUSED');
            this.decision(run.id, request.kind, request.reason, item.id, [
              take.id,
              request.verdict === 'Đạt' ? 'accepted' : 'rejected',
            ]);
            this.setItemState(
              item,
              request.verdict === 'Đạt' ? 'accepted' : 'rejected',
              'person',
              'take_verdict',
              [],
              [take.sha256],
              request.verdict === 'Đạt' ? take.id : null,
            );
          });
        }
        if (input && typeof input === 'object' && 'kind' in input && input.kind === 'seal_take') {
          const request = parseProductionInput(
            revisionInput.extend({
              kind: z.literal('seal_take'),
              itemId: editorId,
              takeId: editorId,
              fileSha256: editorDigest,
              annotationSha: editorDigest,
            }),
            input,
          );
          return this.change(request.runId, request.expectedRevision, (run) => {
            const item = this.items(run.id).find(({ id }) => id === request.itemId);
            const take = item && this.acquiredTake(run, item);
            if (
              item?.state !== 'qc_held' ||
              take?.id !== request.takeId ||
              take.sha256 !== request.fileSha256
            )
              throw new ProductionRunError('PRODUCTION_QC_TAKE_CHANGED');
            this.event({
              runId: run.id,
              target: 'item',
              itemId: item.id,
              jobId: null,
              actor: 'person',
              cause: 'qc_holdout_sealed',
              from: item.state,
              to: item.state,
              inputDigests: [
                request.fileSha256,
                request.annotationSha,
                editorSha256(request.takeId),
              ],
            });
          });
        }
        const request = parseProductionInput(
          revisionInput.extend({
            kind: z.literal('plan_approved'),
            reason,
            refs: z.array(editorId).default([]),
          }),
          input,
        );
        return this.change(request.runId, request.expectedRevision, (run) => {
          if (this.hasPendingBrief(run.id))
            throw new ProductionRunError('PRODUCTION_SCRIPT_REVIEW_REQUIRED');
          const scriptId = this.pinnedScript(run);
          if (!scriptId) throw new ProductionRunError('PRODUCTION_PINNED_SCRIPT_UNAVAILABLE');
          this.setRunState(run, 'preproduction', 'person', request.kind, true);
          this.decision(run.id, request.kind, request.reason, null, [
            ...new Set([scriptId, ...request.refs]),
          ]);
        });
      }
    }
  }

  public create(input: unknown): ProductionRun {
    const request = parseProductionInput(createInput, input);
    return this.storage.transaction(() => {
      const { db } = this.storage;
      const content = db
        .prepare(
          `SELECT c.project_id AS projectId, c.script_id AS scriptId, s.revision AS revision
        FROM studio_workspace_content_items c JOIN koc_scripts s ON s.id=c.script_id WHERE c.id=?`,
        )
        .get(request.contentId) as
        { projectId: string; scriptId: string; revision: number } | undefined;
      if (!content) throw new ProductionRunError('PRODUCTION_CONTENT_NOT_FOUND');
      const id = randomUUID();
      const now = this.storage.now();
      db.prepare(
        `INSERT INTO production_runs (id,project_id,content_id,script_revision,preset,credit_ceiling,
        approval_validity_hours,evaluation_mode,state,revision,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?,'draft',1,?,?)`,
      ).run(
        id,
        content.projectId,
        request.contentId,
        content.revision,
        request.preset,
        request.creditCeiling,
        request.approvalValidityHours,
        request.evaluationMode,
        now,
        now,
      );
      this.event({
        runId: id,
        target: 'run',
        itemId: null,
        jobId: null,
        actor: 'person',
        cause: 'created',
        from: null,
        to: 'draft',
      });
      const insert =
        db.prepare(`INSERT INTO production_items (id,run_id,shot_id,ordinal,state,script_revision,
        shot_content_revision,revision,created_at,updated_at) VALUES (?,?,?,?,'planned',?,?,1,?,?)`);
      const shots = this.storage.materializeShots(request.contentId, content.scriptId);
      for (const [index, shot] of shots.entries()) {
        const itemId = randomUUID();
        insert.run(
          itemId,
          id,
          shot.shotId,
          index + 1,
          content.revision,
          shot.contentRevision,
          now,
          now,
        );
        this.event({
          runId: id,
          target: 'item',
          itemId,
          jobId: null,
          actor: 'system',
          cause: 'shot_pinned',
          from: null,
          to: 'planned',
        });
      }
      return this.get(id);
    });
  }

  public get(runId: string): ProductionRun {
    const row = this.storage.db
      .prepare(`SELECT ${runColumns} FROM production_runs WHERE id=?`)
      .get(runId);
    if (!row) throw new ProductionRunError('PRODUCTION_RUN_NOT_FOUND');
    return productionRunSchema.parse(row);
  }

  public board(runId: string): ReturnType<typeof productionBoardViewSchema.parse> {
    return this.storage.transaction(() => {
      const run = this.expireDormantApprovals(this.get(runId));
      const rows = this.jobs(runId);
      const referenceWarnings = this.storage.db
        .prepare(
          `SELECT DISTINCT e.job_id AS jobId
        FROM production_events e JOIN production_jobs j ON j.id=e.job_id
        WHERE e.run_id=? AND e.cause='references_require_prepare' AND j.preparation_id IS NULL
        AND j.state IN ('specified','approved') ORDER BY e.job_id`,
        )
        .all(runId);
      const { evidence, spend, exposures } = this.creditFacts(runId, rows);
      const remaining = headroom(run.creditCeiling, spend, exposures);
      const reserved =
        run.creditCeiling -
        headroom(
          run.creditCeiling,
          spend.filter((job) => job.create === 'not_attempted'),
          exposures,
        );
      return productionBoardViewSchema.parse({
        run,
        items: this.items(runId),
        jobs: rows,
        decisions: this.decisions(runId),
        ...(this.quality ? { quality: this.qualityAdvisories(run.id) } : {}),
        ...(referenceWarnings.length
          ? {
              referenceWarnings: referenceWarnings.map(({ jobId }) => ({
                jobId,
                code: 'reference_verification_pending',
              })),
            }
          : {}),
        credits: {
          reserved,
          consumed: run.creditCeiling - remaining - reserved,
          headroom: remaining,
          evidence,
        },
      });
    });
  }

  private hasPendingBrief(runId: string): boolean {
    return (
      this.activeBriefs.has(runId) ||
      Boolean(
        this.storage.db
          .prepare(
            `SELECT 1 FROM production_briefs WHERE run_id=? AND suggested_script_json IS NOT NULL
       AND imported_script_revision IS NULL LIMIT 1`,
          )
          .get(runId),
      )
    );
  }

  private pinnedScript(run: ProductionRun): string | null {
    if (!['draft', 'planning', 'plan_review'].includes(run.state)) return null;
    const row = this.storage.db
      .prepare(
        `SELECT c.script_id AS scriptId FROM production_runs r
       JOIN studio_workspace_content_items c ON c.id=r.content_id
       JOIN koc_scripts k ON k.id=c.script_id AND k.revision=r.script_revision
       WHERE r.id=?
         AND EXISTS (SELECT 1 FROM production_items i WHERE i.run_id=r.id)
         AND NOT EXISTS (
           SELECT 1 FROM production_items i LEFT JOIN studio_shots s
             ON s.shot_id=i.shot_id AND s.content_id=r.content_id AND s.archived_at IS NULL
           WHERE i.run_id=r.id AND (i.script_revision<>r.script_revision
             OR s.shot_id IS NULL OR i.shot_content_revision<>s.content_revision)
         )
         AND NOT EXISTS (
           SELECT 1 FROM studio_shots s WHERE s.content_id=r.content_id AND s.archived_at IS NULL
             AND NOT EXISTS (SELECT 1 FROM production_items i WHERE i.run_id=r.id AND i.shot_id=s.shot_id)
         )`,
      )
      .get(run.id);
    return typeof row?.scriptId === 'string' ? row.scriptId : null;
  }

  private workspaceBoard(runId: string): ProductionWorkspaceBoard {
    return this.storage.transaction(() => {
      const board = this.board(runId);
      const db = this.storage.db;
      const content = this.engine?.store.getStudioContent(board.run.contentId);
      const script = content && this.engine?.store.getKocScript(content.scriptId);
      const shots = db
        .prepare(
          `SELECT i.id AS itemId,i.shot_id AS shotId,s.scene_order AS sceneOrder,
        COALESCE(s.shot_order,i.ordinal) AS shotOrder,s.visual_description AS description,
        s.duration_seconds AS durationSeconds
        FROM production_items i JOIN studio_shots s ON s.shot_id=i.shot_id
        WHERE i.run_id=? ORDER BY i.ordinal`,
        )
        .all(runId);
      const approvals = db
        .prepare(
          `SELECT j.id AS jobId,a.expires_at AS expiresAt,
        e.held_amount AS amount,e.disposition
        FROM production_jobs j JOIN production_items i ON i.id=j.item_id
        JOIN approval_requests a ON a.id=j.approval_request_id
        LEFT JOIN live_credit_exposures e ON e.job_id=j.live_credit_exposure_job_id
        WHERE i.run_id=? ORDER BY i.ordinal,j.created_at,j.id`,
        )
        .all(runId);
      const changes = db
        .prepare(
          `SELECT to_state AS state,created_at AS createdAt
        FROM production_events WHERE run_id=? AND target='run' AND from_state IS NOT to_state
        ORDER BY rowid`,
        )
        .all(runId);
      const draft = this.storage.assembly.readDraft(runId);
      const finishing = draft ? this.storage.assembly.readFinishing(draft) : undefined;
      const activePrompt = this.activePrompts.get(runId);
      const promptBatch =
        board.run.state === 'preproduction' ? this.latestPromptBatch(board) : undefined;
      const lastBrief = this.latestBrief(runId);
      const briefJob = this.briefJob(runId, lastBrief?.briefRevision);
      const briefPreview =
        board.run.state === 'plan_review' && script
          ? this.previewSavedBrief(board.run, script.revision, lastBrief)
          : undefined;
      return productionWorkspaceBoardSchema.parse({
        ...board,
        scriptRevision: script?.revision ?? null,
        canUseExistingScript: Boolean(this.pinnedScript(board.run)) && !this.hasPendingBrief(runId),
        ...(briefJob ? { briefJob } : {}),
        ...(briefPreview ? { briefPreview } : {}),
        ...(activePrompt
          ? { promptJob: { id: activePrompt.id, startedAt: activePrompt.startedAt } }
          : {}),
        ...(promptBatch ? { promptBatch } : {}),
        liveAvailable: Boolean(this.engine?.live),
        qualityPending: this.pendingQuality(runId),
        ...(['preproduction', 'awaiting_batch_approval', 'producing', 'awaiting_review'].includes(
          board.run.state,
        ) &&
        board.items.some(({ state }) => ['planned', 'prompt_ready'].includes(state)) &&
        this.engine
          ? {
              availableTakes: this.contentTakes(board.run, true).map(
                ({ id, sha256, label, shotId, durationMs, durationEstimated, hasPreview }) => ({
                  id,
                  sha256,
                  label,
                  shotId,
                  durationMs,
                  durationEstimated,
                  hasPreview,
                }),
              ),
            }
          : {}),
        shots: shots.map((shot) => {
          const item = board.items.find(({ id }) => id === shot.itemId);
          return {
            ...shot,
            takeId: this.engine && item ? (this.acquiredTake(board.run, item)?.id ?? null) : null,
          };
        }),
        approvals: approvals.map(({ jobId, expiresAt, amount, disposition }) => ({
          jobId,
          expiresAt,
          hold: disposition == null ? null : { amount, disposition },
        })),
        draft,
        ...(finishing ? { finishing } : {}),
        pauseFailure: board.run.state === 'paused' ? this.dispatcherPause(runId) : null,
        cutProposals: this.cutProposals(board, draft),
        cutUndoCommand: this.latestCutGroup(board.decisions),
        report: productionReport(
          board,
          changes.map(({ state, createdAt }) => ({
            to: productionRunSchema.shape.state.parse(state),
            createdAt: String(createdAt),
          })),
          this.storage.now(),
        ),
      });
    });
  }

  private dispatcherPause(runId: string) {
    const row = this.storage.db
      .prepare(
        `SELECT cause,actor FROM production_events WHERE run_id=?
      AND target='run' AND to_state='paused' AND from_state IS NOT to_state ORDER BY rowid DESC LIMIT 1`,
      )
      .get(runId);
    const reason =
      row?.actor === 'system'
        ? /^dispatcher_failure\/([A-Z][A-Z0-9_]{1,95})\/(\d+)$/u.exec(String(row.cause))
        : null;
    return reason?.[1] && reason[2] ? { code: reason[1], count: Number(reason[2]) } : null;
  }

  public reviewDispatcherFault(runId: string, code: string, count: number): void {
    const run = this.get(runId);
    if (run.state === 'paused' || !canRunTransition(run.state, 'paused')) return;
    this.change(run.id, run.revision, (current) =>
      this.setRunState(current, 'paused', 'system', `dispatcher_failure/${code}/${count}`),
    );
  }

  private cutProposals(board: ProductionBoardView, draft: ProductionDraft | null) {
    const workflow = this.quality?.workflow;
    if (!workflow) return [];
    return this.storage.db
      .prepare(
        `SELECT id,execution_input_json AS input FROM studio_workflow_runs
      WHERE definition_id='production_ai_cut'
      AND json_extract(execution_input_json,'$.productionRunId')=? ORDER BY created_at,id`,
      )
      .all(board.run.id)
      .map((row) => {
        const view = workflow.get(String(row.id));
        const scope = JSON.parse(String(row.input)) as WorkflowAiCutInput;
        const output = view.outputs.find(({ kind }) => kind === 'ai_cut');
        const proposal = output?.kind === 'ai_cut' ? output.result.proposal : null;
        const item = board.items.find(({ id }) => id === scope.itemId);
        return {
          itemId: scope.itemId,
          workflowRunId: view.runId,
          state: view.state,
          filmRevision: scope.filmRevision,
          proposal,
          applicable: Boolean(
            proposal &&
            draft &&
            item &&
            board.run.state === 'awaiting_edit_apply' &&
            this.cutMatchesDraft(scope, draft, item, view.runId, board.decisions),
          ),
        };
      });
  }

  private cutDecisions(decisions: readonly ProductionDecision[]) {
    return decisions.filter(
      ({ kind, refs }) =>
        kind === 'edit_applied' && ['ai_cut_group', 'ai_cut_undo'].includes(refs[0] ?? ''),
    );
  }

  private latestCutGroup(decisions: readonly ProductionDecision[]): string | null {
    const latest = this.cutDecisions(decisions).at(-1);
    return latest?.refs[0] === 'ai_cut_group' ? (latest.refs[1] ?? null) : null;
  }

  private cutMatchesDraft(
    scope: WorkflowAiCutInput,
    draft: ProductionDraft,
    item: ProductionItem,
    workflowRunId: string,
    decisions: readonly ProductionDecision[],
  ): boolean {
    if (
      item.state !== 'selected' ||
      item.acceptedTakeId !== scope.assetId ||
      scope.filmAssemblyId !== draft.assemblyId ||
      scope.filmTimelineId !== draft.timelineId
    )
      return false;
    if (scope.filmRevision === draft.timelineRevision) return true;
    const cutDecisions = this.cutDecisions(decisions);
    const undo = cutDecisions.at(-1);
    const group = cutDecisions.at(-2);
    return Boolean(
      undo?.refs[0] === 'ai_cut_undo' &&
      group?.refs[0] === 'ai_cut_group' &&
      group.refs.slice(2).includes(workflowRunId) &&
      this.storage.assembly.sameCutRange(draft, scope.filmRevision, item.shotId, scope.fileSha256),
    );
  }

  private async applyAiCuts(input: unknown): Promise<ProductionRun> {
    const request = parseProductionInput(
      revisionInput.extend({
        kind: z.literal('apply_ai_cuts'),
        expectedTimelineRevision: editorRevision,
        workflowRunIds: z.array(editorId).min(1).max(EDITOR_LIMITS.operations),
      }),
      input,
    );
    const run = this.get(request.runId);
    const apply = this.assembly?.apply;
    const quality = this.quality;
    if (request.expectedRevision !== run.revision)
      throw new ProductionRunError('PRODUCTION_STALE_REVISION');
    const draft = this.storage.assembly.readDraft(run.id);
    if (
      !quality ||
      !apply ||
      run.state !== 'awaiting_edit_apply' ||
      !draft ||
      draft.timelineRevision !== request.expectedTimelineRevision
    )
      throw new ProductionRunError('PRODUCTION_DRAFT_CHANGED');
    const items = this.items(run.id);
    const read = this.storage.db.prepare(`SELECT execution_input_json AS input
      FROM studio_workflow_runs WHERE id=? AND definition_id='production_ai_cut'
      AND json_extract(execution_input_json,'$.productionRunId')=?`);
    const decisions = this.decisions(run.id);
    const selected = new Map<string, { cut: ProductionFilmCut; ordinal: number }>();
    for (const id of new Set(request.workflowRunIds)) {
      const row = read.get(id, run.id);
      if (typeof row?.input !== 'string') throw new ProductionRunError('PRODUCTION_DRAFT_CHANGED');
      const scope = JSON.parse(row.input) as WorkflowAiCutInput;
      const item = items.find(({ id: itemId }) => itemId === scope.itemId);
      const proposal = quality.workflow.get(id).outputs.find(({ kind }) => kind === 'ai_cut');
      if (
        !item ||
        selected.has(item.id) ||
        !this.cutMatchesDraft(scope, draft, item, id, decisions) ||
        proposal?.kind !== 'ai_cut' ||
        proposal.result.proposal.takeId !== scope.assetId
      ) {
        throw new ProductionRunError('PRODUCTION_DRAFT_CHANGED');
      }
      selected.set(item.id, {
        ordinal: item.ordinal,
        cut: {
          id,
          shot: { sceneOrder: scope.sceneOrder, key: scope.shotKey },
          digest: scope.fileSha256,
          proposal: proposal.result.proposal,
        },
      });
    }
    const cuts = [...selected.values()]
      .sort((left, right) => left.ordinal - right.ordinal)
      .map(({ cut }) => cut);
    const commandId =
      'production_cut_' + editorSha256([run.id, run.revision, draft, cuts.map(({ id }) => id)]);
    let updated: ProductionRun | undefined;
    await apply({
      commandId,
      contentId: run.contentId,
      filmAssemblyId: draft.assemblyId,
      timelineId: draft.timelineId,
      expectedRevision: draft.timelineRevision,
      cuts,
      commit: (write) => {
        let result: EditorCommandResult | undefined;
        updated = this.change(run.id, run.revision, (current) => {
          result = write();
          if (result.filmAssembly?.assemblyId !== draft.assemblyId)
            throw new ProductionRunError('PRODUCTION_DRAFT_CHANGED');
          this.decision(run.id, 'edit_applied', 'Áp dụng đề xuất điểm cắt đã chọn', null, [
            'ai_cut_group',
            commandId,
            ...cuts.map(({ id }) => id),
          ]);
          this.event({
            runId: run.id,
            target: 'run',
            itemId: null,
            jobId: null,
            actor: 'person',
            cause: 'production_ai_cuts_applied',
            from: current.state,
            to: current.state,
          });
        });
        if (!result) throw new ProductionRunError('PRODUCTION_DRAFT_CHANGED');
        return result;
      },
    });
    if (!updated) throw new ProductionRunError('PRODUCTION_DRAFT_CHANGED');
    return updated;
  }

  private undoAiCuts(input: unknown): ProductionRun {
    const request = parseProductionInput(
      revisionInput.extend({
        kind: z.literal('undo_ai_cuts'),
        commandId: editorId,
      }),
      input,
    );
    return this.change(request.runId, request.expectedRevision, (run) => {
      const undo = this.assembly?.undo;
      if (
        !undo ||
        run.state !== 'awaiting_edit_apply' ||
        this.latestCutGroup(this.decisions(run.id)) !== request.commandId
      )
        throw new ProductionRunError('PRODUCTION_DRAFT_CHANGED');
      const commandId =
        'production_undo_' + editorSha256([run.id, run.revision, request.commandId]);
      undo(request.commandId, commandId);
      this.decision(run.id, 'edit_applied', 'Hoàn tác nhóm điểm cắt', null, [
        'ai_cut_undo',
        commandId,
      ]);
    });
  }

  private async requestAiCut(input: unknown): Promise<ProductionRun> {
    const request = parseProductionInput(
      revisionInput.extend({
        kind: z.literal('request_ai_cut'),
        itemIds: z.array(editorId).min(1).max(256),
      }),
      input,
    );
    const run = this.get(request.runId);
    const quality = this.quality;
    if (run.revision !== request.expectedRevision)
      throw new ProductionRunError('PRODUCTION_STALE_REVISION');
    const draft = this.storage.assembly.readDraft(run.id);
    if (!draft || !quality || run.state !== 'awaiting_edit_apply')
      throw new ProductionRunError('PRODUCTION_TRANSITION_REFUSED');
    const items = this.items(run.id);
    const { store } = this.requireEngine();
    const library = store.editorLibrary(run.contentId);
    const inputs: WorkflowAiCutInput[] = [];
    for (const id of new Set(request.itemIds)) {
      const item = items.find(({ id: itemId }) => itemId === id);
      const take = item && this.acquiredTake(run, item);
      if (!item || item.state !== 'selected' || !take || take.id !== item.acceptedTakeId)
        throw new ProductionRunError('PRODUCTION_DRAFT_TAKE_CHANGED');
      const seal = this.qcSeal(item, take);
      if (
        !qcAutoRunAllowed(
          {
            id: take.id,
            fileSha256: take.sha256,
            holdout: run.evaluationMode === 'holdout',
            evaluationMode: run.evaluationMode,
          },
          seal ? [seal] : [],
        )
      )
        throw new ProductionRunError('PRODUCTION_QC_HOLDOUT_UNSEALED');
      const shot = library.scenes
        .flatMap(({ shots }) => shots)
        .find(({ shotId }) => shotId === item.shotId);
      if (!shot?.targetSeconds || shot.archived)
        throw new ProductionRunError('PRODUCTION_DRAFT_TAKE_CHANGED');
      const {
        frameCount: _frames,
        riskTagged: _risk,
        ...source
      } = await this.qcInput(run, item, take);
      inputs.push({
        ...source,
        kind: 'ai_cut_proposal',
        seal,
        shotKey: shot.key,
        filmAssemblyId: draft.assemblyId,
        filmTimelineId: draft.timelineId,
        filmRevision: draft.timelineRevision,
        span: { startSeconds: 0, endSeconds: shot.targetSeconds },
      });
    }
    return this.change(run.id, run.revision, (current) => {
      for (const pinned of inputs) quality.workflow.startAi(pinned);
      this.event({
        runId: run.id,
        target: 'run',
        itemId: null,
        jobId: null,
        actor: 'person',
        cause: 'production_ai_cut_requested',
        from: current.state,
        to: current.state,
        inputDigests: inputs.map((entry) => editorSha256(entry)),
      });
    });
  }

  private creditFacts(runId: string, rows: ProductionJob[]) {
    const evidence = this.storage.db
      .prepare(
        `SELECT e.id,e.job_id AS jobId,e.class,e.evidence_kind AS evidenceKind,
        e.amount,e.observed_at AS observedAt,e.evidence_digest AS evidenceDigest
        FROM production_credit_evidence e JOIN production_jobs j ON j.id=e.job_id
        JOIN production_items i ON i.id=j.item_id WHERE i.run_id=? ORDER BY e.observed_at DESC,e.rowid DESC`,
      )
      .all(runId);
    const spend: ProductionSpendJob[] = rows.map((job) => {
      const debit = evidence.find(
        (entry) => entry.jobId === job.id && entry.class === 'confirmed_debit',
      );
      const release = evidence.find(
        (entry) => entry.jobId === job.id && entry.class === 'released_evidence',
      );
      const create =
        job.state === 'submitting' || job.state === 'uncertain' || job.state === 'provider_refused'
          ? 'uncertain'
          : ['submitted', 'generating', 'acquired'].includes(job.state)
            ? 'submitted'
            : 'not_attempted';
      return {
        id: job.id,
        create,
        approvedMax: job.approvedMax ?? 0,
        ...(typeof debit?.amount === 'number' ? { confirmedDebit: debit.amount } : {}),
        ...(release
          ? {
              releaseEvidence: {
                jobId: job.id,
                kind: release.evidenceKind as ProductionReleaseEvidence['kind'],
              },
            }
          : {}),
      };
    });
    const exposures: ProductionExposure[] = this.storage.db
      .prepare(
        `SELECT j.id AS jobId,
        e.approved_amount AS approvedAmount,e.disposition FROM live_credit_exposures e
        JOIN production_jobs j ON j.live_credit_exposure_job_id=e.job_id
        JOIN production_items i ON i.id=j.item_id WHERE i.run_id=?`,
      )
      .all(runId) as ProductionExposure[];
    return { evidence, spend, exposures };
  }

  public transition(
    runId: string,
    expectedRevision: number,
    to: ProductionRunState,
  ): ProductionRun {
    return this.change(runId, expectedRevision, (run) =>
      this.setRunState(run, to, 'system', 'stage_advanced'),
    );
  }

  private contentTakes(run: ProductionRun, includeMetadata = false) {
    const { store } = this.requireEngine();
    const library = store.editorLibrary(run.contentId);
    return [
      ...library.scenes.flatMap((scene) =>
        scene.shots.flatMap((shot) =>
          shot.takes
            .filter((take) => take.available && take.mimeType.startsWith('video/'))
            .map((take) => {
              const video = take.source?.probes.find(
                ({ profileDigest, video }) => profileDigest === MEDIA_PROBE_PROFILE_DIGEST && video,
              )?.video;
              const measured =
                video &&
                Math.round(
                  (Number(video.endPTS) * video.timebase.num * 1_000) / video.timebase.den,
                );
              const settings =
                !includeMetadata || measured
                  ? null
                  : store.getGenerationIntent(take.jobId)?.settings;
              const requested = settings ? videoGenerationSettings(settings)?.duration : undefined;
              return {
                id: take.assetId,
                sha256: take.sha256,
                label: `Cảnh ${scene.sceneOrder} · Shot ${shot.shotOrder ?? 1} · Take ${take.candidateOrdinal + 1}`,
                sceneOrder: scene.sceneOrder,
                shotId: shot.shotId,
                sourceId: null as string | null,
                durationMs: measured || (requested ? Number.parseInt(requested, 10) * 1_000 : null),
                durationEstimated: !measured && Boolean(requested),
                hasPreview: Boolean(video),
              };
            }),
        ),
      ),
      ...(library.importedSources ?? [])
        .filter(
          (source) =>
            !source.archivedAt &&
            source.mediaKind === 'video' &&
            source.probeStatus === 'supported',
        )
        .map((source) => ({
          id: source.importedAssetId,
          sha256: source.sha256,
          label: source.originalBasename,
          sceneOrder: null,
          shotId: null,
          sourceId: source.sourceId,
          durationMs: source.durationMs > 0 ? source.durationMs : null,
          durationEstimated: false,
          hasPreview: false,
        })),
    ];
  }

  private reusedTake(runId: string, itemId: string) {
    const stored = this.storage.db
      .prepare(
        `SELECT refs_json AS refs FROM production_decisions
      WHERE run_id=? AND item_id=? AND actor='person' AND kind='verdict_ref'
      AND json_extract(refs_json,'$[0]')='existing_take' ORDER BY rowid DESC LIMIT 1`,
      )
      .get(runId, itemId);
    if (!stored) return null;
    const [, id, sha256] = JSON.parse(String(stored.refs)) as [string, string, string];
    return { id, sha256 };
  }

  private qcStage(run: ProductionRun, reused: boolean) {
    return (
      ['producing', 'awaiting_review'].includes(run.state) ||
      (reused && ['preproduction', 'awaiting_batch_approval'].includes(run.state))
    );
  }

  private async attachTake(input: unknown) {
    const request = parseProductionInput(
      revisionInput.extend({
        kind: z.literal('attach_take'),
        itemId: editorId,
        takeId: editorId,
        fileSha256: editorDigest,
      }),
      input,
    );
    const { store, assets } = this.requireEngine();
    const run = this.get(request.runId);
    if (run.revision !== request.expectedRevision)
      throw new ProductionRunError('PRODUCTION_STALE_REVISION');
    const item = this.items(run.id).find(({ id }) => id === request.itemId);
    if (
      !item ||
      !this.qcStage(run, true) ||
      !['planned', 'prompt_ready'].includes(item.state) ||
      this.reusedTake(run.id, item.id) ||
      this.jobs(run.id).some(({ itemId }) => itemId === item.id)
    )
      throw new ProductionRunError('PRODUCTION_TAKE_ALREADY_ASSIGNED');
    const shot = store.getStudioShot(item.shotId);
    const take = this.contentTakes(run).find(({ id }) => id === request.takeId);
    const asset =
      store.getAssetStorage(request.takeId) ?? store.getImportedManagedAssetStorage(request.takeId);
    if (
      !shot ||
      shot.archived ||
      shot.contentRevision !== item.shotContentRevision ||
      !take ||
      !asset ||
      asset.projectId !== run.projectId ||
      take.sha256 !== request.fileSha256 ||
      asset.sha256 !== request.fileSha256
    )
      throw new ProductionRunError('PRODUCTION_QC_TAKE_CHANGED');
    try {
      const file = await assets.openManagedAsset(asset.internalRelativePath);
      try {
        if ((await file.sha256()) !== request.fileSha256)
          throw new ProductionRunError('PRODUCTION_QC_TAKE_CHANGED');
      } finally {
        await file.close();
      }
    } catch {
      throw new ProductionRunError('PRODUCTION_QC_TAKE_CHANGED');
    }
    return this.change(run.id, run.revision, (current) => {
      this.decision(run.id, 'verdict_ref', 'Dùng take có sẵn', item.id, [
        'existing_take',
        take.id,
        take.sha256,
      ]);
      this.setItemState(item, 'acquired', 'person', 'existing_take_attached', [], [take.sha256]);
      this.setItemState(
        { ...item, state: 'acquired' },
        'qc_pending',
        'system',
        'take_ready_for_qc',
      );
      if (
        current.state === 'preproduction' &&
        !this.items(run.id).some(({ state }) =>
          ['planned', 'prompt_ready', 'job_specified'].includes(state),
        )
      )
        this.setRunState(current, 'producing', 'system', 'existing_takes_ready');
    });
  }

  /** Verify the managed take and its holdout seal before admitting any supplier step. */
  public async admitQc(
    runId: string,
    expectedRevision: number,
    itemId: string,
    take: { id: string; holdout: boolean },
    corpus: Parameters<typeof qcAutoRunAllowed>[1],
    schedule?: (digest: string) => void,
  ): Promise<{ run: ProductionRun; allowed: boolean }> {
    const { application, store, assets } = this.requireEngine();
    const run = this.get(runId);
    if (run.revision !== expectedRevision)
      throw new ProductionRunError('PRODUCTION_STALE_REVISION');
    const item = this.items(runId).find(({ id }) => id === itemId);
    const shot = item && store.getStudioShot(item.shotId);
    if (
      !item ||
      !shot ||
      !this.qcStage(run, Boolean(this.reusedTake(runId, itemId))) ||
      !['qc_pending', 'qc_held'].includes(item.state)
    ) {
      throw new ProductionRunError('PRODUCTION_TRANSITION_REFUSED');
    }
    const reused = this.reusedTake(run.id, item.id);
    if (reused) {
      if (
        reused.id !== take.id ||
        !this.contentTakes(run).some(({ id, sha256 }) => id === take.id && sha256 === reused.sha256)
      )
        throw new ProductionRunError('PRODUCTION_QC_TAKE_CHANGED');
    } else {
      const facts = await application.studioAiQcTakeFacts({
        contentId: run.contentId,
        assetId: take.id,
        shot: { shotId: shot.shotId, sceneOrder: shot.sceneOrder },
      });
      const generated = store.getAsset(take.id);
      const sourceShot = generated
        ? store.resolvedShotOfJob(generated.jobId)?.storedShotId
        : facts.shotId;
      if (sourceShot !== item.shotId) throw new ProductionRunError('PRODUCTION_QC_TAKE_CHANGED');
    }
    const asset = store.getAssetStorage(take.id) ?? store.getImportedManagedAssetStorage(take.id);
    if (!asset?.mimeType.startsWith('video/'))
      throw new ProductionRunError('PRODUCTION_QC_TAKE_CHANGED');
    const file = await assets.openManagedAsset(asset.internalRelativePath);
    let fileSha256: string;
    try {
      fileSha256 = await file.sha256();
    } finally {
      await file.close();
    }
    if (fileSha256 !== asset.sha256 || (reused && fileSha256 !== reused.sha256))
      throw new ProductionRunError('PRODUCTION_QC_TAKE_CHANGED');
    const allowed = qcAutoRunAllowed(
      { ...take, fileSha256, evaluationMode: run.evaluationMode },
      corpus,
    );
    if (!allowed && item.state === 'qc_held') {
      const current = this.get(runId);
      if (current.revision !== expectedRevision)
        throw new ProductionRunError('PRODUCTION_STALE_REVISION');
      return { run: current, allowed };
    }
    const updated = this.change(runId, expectedRevision, () => {
      this.setItemState(
        item,
        allowed ? 'qc_running' : 'qc_held',
        'system',
        allowed ? 'qc_admitted' : 'qc_holdout_unsealed',
        [],
        [fileSha256],
      );
      if (allowed) schedule?.(fileSha256);
    });
    return { run: updated, allowed };
  }

  private acquiredTake(run: ProductionRun, item: ProductionItem) {
    const { store } = this.requireEngine();
    const pinned = this.reusedTake(run.id, item.id);
    if (pinned) {
      const reused = this.contentTakes(run).find(
        ({ id, sha256 }) => id === pinned.id && sha256 === pinned.sha256,
      );
      const asset =
        store.getAssetStorage(pinned.id) ?? store.getImportedManagedAssetStorage(pinned.id);
      return reused && asset?.sha256 === pinned.sha256
        ? { ...asset, ...pinned, reused, parent: null }
        : null;
    }
    const acquired = this.jobs(run.id).filter(
      (candidate) => candidate.itemId === item.id && candidate.state === 'acquired',
    );
    const job = acquired.find(
      (candidate) => !acquired.some((child) => child.parentJobId === candidate.id),
    );
    const worker = job?.liveJobId ? store.getJob(job.liveJobId) : null;
    if (!job || !worker) return null;
    for (const id of worker.assetIds) {
      const asset = store.getAssetStorage(id);
      if (asset?.projectId === run.projectId && asset.mimeType.startsWith('video/'))
        return { id, ...asset, parent: job, reused: null };
    }
    return null;
  }

  private qcSeal(
    item: ProductionItem,
    take: NonNullable<ReturnType<ProductionRunService['acquiredTake']>>,
  ) {
    const row = this.storage.db
      .prepare(
        `SELECT input_digests_json AS digests FROM production_events
      WHERE item_id=? AND cause='qc_holdout_sealed' AND json_extract(input_digests_json,'$[0]')=?
      AND json_extract(input_digests_json,'$[2]')=? ORDER BY rowid DESC LIMIT 1`,
      )
      .get(item.id, take.sha256, editorSha256(take.id));
    const digest = editorDigest.safeParse(row && (JSON.parse(String(row.digests)) as unknown[])[1]);
    return digest.success
      ? { takeId: take.id, fileSha256: take.sha256, annotationSha: digest.data }
      : null;
  }

  private async qcInput(
    run: ProductionRun,
    item: ProductionItem,
    take: NonNullable<ReturnType<ProductionRunService['acquiredTake']>>,
  ) {
    const { store } = this.requireEngine();
    const quality = this.quality;
    const shot = store.getStudioShot(item.shotId);
    if (!shot || !quality) throw new ProductionRunError('PRODUCTION_QC_TAKE_CHANGED');
    const db = this.storage.db;
    const base = {
      schemaVersion: 1 as const,
      actorKind: 'person' as const,
      expectedRevision: 0 as const,
    };
    const key = (kind: string, id: string) => kind + '_' + editorSha256(id).slice(0, 40);
    const workspace = db
      .prepare('SELECT workspace_id FROM studio_edit_project_workspaces WHERE project_id=?')
      .get(run.projectId);
    const workspaceId = workspace ? String(workspace.workspace_id) : key('qpws', run.projectId);
    if (!workspace)
      store.editorCreate(
        {
          ...base,
          kind: 'workspace',
          commandId: key('qpws_create', workspaceId),
          id: workspaceId,
          projectId: run.projectId,
        },
        'production-qc',
      );
    const sourceSceneOrder = take.reused?.sceneOrder ?? shot.sceneOrder;
    const sourceShotId = take.reused?.shotId ?? shot.shotId;
    const owner = store
      .editorLibrary(run.contentId)
      .scenes.find(({ sceneOrder }) => sceneOrder === sourceSceneOrder)
      ?.shots.find(({ shotId }) => shotId === sourceShotId)?.owner;
    const ownerId = owner?.ownerId ?? key('qpow', sourceShotId);
    if (!owner)
      store.editorCreate(
        {
          ...base,
          kind: 'owner',
          commandId: key('qpow_create', ownerId),
          id: ownerId,
          workspaceId,
          contentId: run.contentId,
          scope: 'shot',
          sceneOrder: sourceSceneOrder,
          shotId: sourceShotId,
        },
        'production-qc',
      );
    const registered = take.reused?.sourceId
      ? { sourceId: take.reused.sourceId }
      : await quality.media.registerGeneratedSource(
          {
            ...base,
            commandId: key('qpsrc_create', take.id),
            id: key('qpsrc', take.id),
            workspaceId,
            ownerId,
            assetId: take.id,
          },
          'production-qc',
        );
    const binding = db
      .prepare(
        `SELECT json_extract(risk.value,'$.risks') AS risks
       FROM production_briefs b, json_each(b.suggested_script_json,'$.shotRisks') AS risk
       WHERE b.run_id=? AND b.imported_script_revision IS NOT NULL
         AND json_extract(risk.value,'$.shotId')=? AND json_extract(risk.value,'$.shotContentRevision')=?
       ORDER BY b.brief_revision DESC LIMIT 1`,
      )
      .get(run.id, shot.shotId, shot.contentRevision);
    const risks =
      typeof binding?.risks === 'string'
        ? productionQcRisks.parse(JSON.parse(binding.risks))
        : undefined;
    const temporal = productionQcSpan(risks, shot.generationNotes, shot.durationSeconds);
    return {
      schemaVersion: 1,
      productionRunId: run.id,
      itemId: item.id,
      kind: 'ai_qc_quick',
      workspaceId,
      ownerId,
      sourceId: registered.sourceId,
      projectId: run.projectId,
      contentId: run.contentId,
      shotId: shot.shotId,
      sceneOrder: shot.sceneOrder,
      assetId: take.id,
      fileSha256: take.sha256,
      holdout: run.evaluationMode === 'holdout',
      seal: this.qcSeal(item, take),
      preset: run.preset,
      frameCount: 6,
      ...temporal,
    } satisfies WorkflowAiQcInput;
  }

  public async advanceQuality(work: ProductionWork = productionWork): Promise<void> {
    if (!this.available() || !this.quality) return;
    const { workflow } = this.quality;
    const db = this.storage.db;
    const runs = db
      .prepare(
        `SELECT ${runColumns} FROM production_runs WHERE state IN ('preproduction','awaiting_batch_approval','producing','awaiting_review') ORDER BY created_at,id`,
      )
      .all();
    for (const row of runs) {
      const progress = await work(String(row.id), 'quality', async () => {
        const run = productionRunSchema.parse(row);
        for (const item of this.items(run.id)) {
          if (!['qc_pending', 'qc_held', 'qc_running'].includes(item.state)) continue;
          const take = this.acquiredTake(run, item);
          if (!take || !this.qcStage(run, Boolean(take.reused))) continue;
          const seal = this.qcSeal(item, take);
          const holdout = run.evaluationMode === 'holdout';
          if (item.state !== 'qc_running') {
            const canStage = qcAutoRunAllowed(
              {
                id: take.id,
                fileSha256: take.sha256,
                holdout,
                evaluationMode: run.evaluationMode,
              },
              seal ? [seal] : [],
            );
            if (!canStage && item.state === 'qc_held') continue;
            if (!canStage) {
              await this.admitQc(run.id, run.revision, item.id, { id: take.id, holdout }, []);
              return true;
            }
            const input = await this.qcInput(run, item, take);
            await this.admitQc(
              run.id,
              run.revision,
              item.id,
              { id: take.id, holdout },
              seal ? [seal] : [],
              (digest) => workflow.startAi({ ...input, fileSha256: digest }),
            );
            return true;
          }
          const entries = db
            .prepare(
              `SELECT r.id,r.execution_input_json AS input, s.kind
          FROM studio_workflow_runs r JOIN studio_workflow_steps s ON r.id=s.run_id
          WHERE r.definition_id='production_ai_qc' AND json_extract(r.execution_input_json,'$.productionRunId')=?
          AND json_extract(r.execution_input_json,'$.itemId')=? AND json_extract(r.execution_input_json,'$.assetId')=?`,
            )
            .all(run.id, item.id, take.id);
          const deep = entries.find(({ kind }) => kind === 'ai_qc_deep');
          const latest = deep ?? entries.find(({ kind }) => kind === 'ai_qc_quick');
          if (!latest) continue;
          const view = workflow.get(String(latest.id));
          if (['queued', 'running'].includes(view.state)) continue;
          const output = view.outputs.find(({ kind }) => kind === 'ai_qc');
          if (!output || output.kind !== 'ai_qc') {
            this.recordQcUnavailable(
              run.id,
              run.revision,
              item.id,
              view.steps.some(({ reason }) => reason?.includes('TIMEOUT')) ? 'timed_out' : 'failed',
            );
          } else if (!deep && output.result.escalate) {
            this.change(run.id, run.revision, () => {
              const input = JSON.parse(String(latest.input)) as WorkflowAiQcInput;
              const time = output.result.findingAtSeconds;
              const span =
                !input.riskTagged &&
                time !== undefined &&
                time >= input.span.startSeconds &&
                time <= input.span.endSeconds
                  ? {
                      startSeconds: Math.max(input.span.startSeconds, time - 1),
                      endSeconds: Math.min(input.span.endSeconds, time + 1),
                    }
                  : input.span;
              workflow.startAi({ ...input, span, kind: 'ai_qc_deep', seal });
            });
          } else {
            this.change(run.id, run.revision, () =>
              this.setItemState(
                item,
                'awaiting_verdict',
                'system',
                'qc_advisory_ready',
                [],
                [output.digest],
              ),
            );
          }
          return true;
        }
        return false;
      });
      if (progress?.value) return;
    }
  }

  private pendingQuality(runId: string): string[] {
    return this.storage.db
      .prepare(
        `SELECT DISTINCT json_extract(execution_input_json,'$.itemId') AS itemId
       FROM studio_workflow_runs WHERE definition_id='production_ai_qc'
       AND state IN ('queued','running') AND json_extract(execution_input_json,'$.productionRunId')=?`,
      )
      .all(runId)
      .map(({ itemId }) => editorId.parse(itemId));
  }

  private retryQc(input: unknown): ProductionRun {
    const request = parseProductionInput(
      revisionInput.extend({
        kind: z.literal('retry_qc'),
        itemId: editorId,
        workflowRunId: editorId,
      }),
      input,
    );
    const workflow = this.quality?.workflow;
    if (!workflow) throw new ProductionRunError('PRODUCTION_QC_RETRY_UNAVAILABLE');
    return this.change(request.runId, request.expectedRevision, (run) => {
      const item = this.items(run.id).find(({ id }) => id === request.itemId);
      const take = item && this.acquiredTake(run, item);
      const latest = this.qualityAdvisories(run.id)
        .filter(({ itemId, takeId }) => itemId === request.itemId && takeId === take?.id)
        .at(-1);
      if (
        !item ||
        !take ||
        !latest?.failure ||
        latest.workflowRunId !== request.workflowRunId ||
        ![
          'preproduction',
          'awaiting_batch_approval',
          'producing',
          'awaiting_review',
          'editing',
          'awaiting_edit_apply',
        ].includes(run.state) ||
        !['awaiting_verdict', 'accepted', 'selected', 'rejected'].includes(item.state) ||
        this.pendingQuality(run.id).includes(item.id)
      )
        throw new ProductionRunError('PRODUCTION_QC_RETRY_UNAVAILABLE');
      const stored = this.storage.db
        .prepare(
          `SELECT execution_input_json AS input FROM studio_workflow_runs WHERE id=? AND definition_id='production_ai_qc'`,
        )
        .get(latest.workflowRunId);
      const prior = workflowAiQcInputSchema.parse(JSON.parse(String(stored?.input)));
      if (prior.fileSha256 !== take.sha256)
        throw new ProductionRunError('PRODUCTION_QC_TAKE_CHANGED');
      const seal = this.qcSeal(item, take);
      if (
        !qcAutoRunAllowed(
          {
            id: take.id,
            fileSha256: take.sha256,
            holdout: prior.holdout,
            evaluationMode: run.evaluationMode,
          },
          seal ? [seal] : [],
        )
      )
        throw new ProductionRunError('PRODUCTION_QC_HOLDOUT_UNSEALED');
      const retryId = randomUUID();
      this.event({
        runId: run.id,
        target: 'item',
        itemId: item.id,
        jobId: null,
        actor: 'person',
        cause: 'qc_retry_requested',
        from: item.state,
        to: item.state,
        inputDigests: [editorSha256(retryId), take.sha256, editorSha256(take.id)],
      });
      workflow.startAi({ ...prior, seal, retryId });
    });
  }

  private qualityAdvisories(runId: string): NonNullable<ProductionBoardView['quality']> {
    const workflow = this.quality?.workflow;
    if (!workflow) return [];
    return this.storage.db
      .prepare(
        `SELECT r.id, s.kind,
      json_extract(r.execution_input_json,'$.itemId') AS itemId,
      json_extract(r.execution_input_json,'$.assetId') AS takeId
      FROM studio_workflow_runs r JOIN studio_workflow_steps s ON s.run_id=r.id
      WHERE r.definition_id='production_ai_qc' AND json_extract(r.execution_input_json,'$.productionRunId')=?
      AND r.state NOT IN ('queued','running') ORDER BY r.rowid`,
      )
      .all(runId)
      .map(({ id, itemId, takeId, kind }) => {
        if (kind !== 'ai_qc_quick' && kind !== 'ai_qc_deep')
          throw new ProductionRunError('PRODUCTION_QC_RESULT_INVALID');
        const identity = {
          itemId: editorId.parse(itemId),
          takeId: editorId.parse(takeId),
          kind,
        } as const;
        const workflowRunId = String(id);
        const view = workflow.get(workflowRunId);
        const result = view.outputs.find((output) => output.kind === 'ai_qc');
        if (result?.kind === 'ai_qc') {
          const { verdict, coverage, finding, latencyMs, stagedBytes, frames, findingFrame } =
            result.result;
          return {
            ...identity,
            workflowRunId,
            verdict,
            ...(coverage ? { coverage } : {}),
            ...(finding ? { finding } : {}),
            ...(frames ? { frames } : {}),
            ...(findingFrame ? { findingFrame } : {}),
            latencyMs,
            stagedBytes,
          };
        }
        return {
          ...identity,
          workflowRunId,
          failure:
            view.steps.find(({ reason }) => reason)?.reason ?? 'WORKFLOW_AI_QC_SUPPLIER_FAILED',
        };
      });
  }

  public async advanceAssembly(work: ProductionWork = productionWork): Promise<void> {
    const assembly = this.assembly;
    if (!this.available() || !assembly) return;
    const db = this.storage.db;
    const runs = db
      .prepare(
        `SELECT ${runColumns} FROM production_runs
      WHERE state IN ('preproduction','awaiting_batch_approval','producing','awaiting_review','editing') ORDER BY created_at,id`,
      )
      .all();
    for (const row of runs) {
      const result = await work(String(row.id), 'assembly', async () => {
        let run = productionRunSchema.parse(row);
        const items = this.items(run.id);
        if (
          !items.length ||
          items.some(({ state }) => !['accepted', 'omitted_by_decision'].includes(state))
        )
          return false;
        const { store } = this.requireEngine();
        const takes: ProductionDraftTake[] = items.flatMap((item) => {
          if (item.state !== 'accepted') return [];
          const take = this.acquiredTake(run, item);
          const shot = store.getStudioShot(item.shotId);
          if (
            !take ||
            !shot ||
            item.acceptedTakeId !== take.id ||
            shot.archived ||
            shot.contentRevision !== item.shotContentRevision
          )
            throw new ProductionRunError('PRODUCTION_DRAFT_TAKE_CHANGED');
          return [
            { itemId: item.id, shotId: shot.shotId, sceneOrder: shot.sceneOrder, takeId: take.id },
          ];
        });
        if (run.state !== 'editing') {
          run = this.change(run.id, run.revision, (current) =>
            this.setRunState(current, 'editing', 'system', 'accepted_takes_ready'),
          );
        }
        if (this.pendingQuality(run.id).length) return false;
        if (takes.length && !this.storage.assembly.readDraft(run.id)) {
          const result = await assembly.draft({
            commandId: productionDraftCommand(run.id),
            run,
            takes,
          });
          const planned = result.draftCut?.shots ?? [];
          if (
            !result.filmAssembly ||
            planned.length !== takes.length ||
            takes.some(
              (take) =>
                !planned.some(
                  (shot) =>
                    shot.status === 'cut' &&
                    shot.sceneOrder === take.sceneOrder &&
                    shot.assetId === take.takeId,
                ),
            ) ||
            !this.storage.assembly.readDraft(run.id)
          )
            throw new ProductionRunError('PRODUCTION_DRAFT_INCOMPLETE');
        }
        this.change(run.id, run.revision, (current) => {
          for (const item of items)
            if (item.state === 'accepted')
              this.setItemState(item, 'selected', 'system', 'take_in_production_draft');
          this.setRunState(current, 'awaiting_edit_apply', 'system', 'production_draft_ready');
        });
        return true;
      });
      if (result?.value) return;
    }
  }

  private useDraft(input: unknown): ProductionRun {
    const request = parseProductionInput(
      revisionInput.extend({
        kind: z.literal('use_draft'),
        assemblyId: editorId.nullable(),
        timelineRevision: editorRevision.nullable(),
        reason,
      }),
      input,
    );
    return this.change(request.runId, request.expectedRevision, (run) => {
      if (run.state !== 'awaiting_edit_apply')
        throw new ProductionRunError('PRODUCTION_TRANSITION_REFUSED');
      const items = this.items(run.id);
      const draft = this.storage.assembly.readDraft(run.id);
      if (
        (draft?.assemblyId ?? null) !== request.assemblyId ||
        (draft?.timelineRevision ?? null) !== request.timelineRevision ||
        items.some(({ state }) => !['selected', 'omitted_by_decision'].includes(state)) ||
        (!draft && items.some(({ state }) => state === 'selected'))
      )
        throw new ProductionRunError('PRODUCTION_DRAFT_CHANGED');
      for (const item of items)
        if (item.state === 'selected')
          this.setItemState(item, 'in_film', 'person', 'production_draft_applied');
      this.decision(run.id, 'edit_applied', request.reason, null, draft ? [draft.assemblyId] : []);
      this.setRunState(run, 'finishing', 'person', 'production_draft_applied');
    });
  }

  private finishDraft(input: unknown): ProductionRun {
    const request = parseProductionInput(
      revisionInput.extend({
        kind: z.enum(['request_final_review', 'final_review', 'complete_run']),
        reason,
      }),
      input,
    );
    return this.change(request.runId, request.expectedRevision, (run) => {
      if (request.kind === 'request_final_review') {
        this.setRunState(run, 'final_review', 'person', request.kind);
        return;
      }
      const items = this.items(run.id);
      const draft = this.storage.assembly.readDraft(run.id);
      if (request.kind === 'final_review') {
        if (!draft && items.some(({ state }) => state === 'in_film'))
          throw new ProductionRunError('PRODUCTION_DRAFT_CHANGED');
        this.decision(
          run.id,
          'final_review',
          request.reason,
          null,
          draft ? [draft.assemblyId, editorSha256(draft)] : [],
        );
        this.setRunState(run, 'exporting', 'person', request.kind);
        return;
      }
      const finalReview = this.decisions(run.id)
        .reverse()
        .find(({ kind }) => kind === 'final_review');
      if (
        run.state !== 'exporting' ||
        (draft
          ? finalReview?.refs[1] !== editorSha256(draft) ||
            !this.storage.assembly.isExported(run.contentId, draft)
          : items.some(({ state }) => state !== 'omitted_by_decision'))
      )
        throw new ProductionRunError('PRODUCTION_EXPORT_REQUIRED');
      const omitted = items.some(({ state }) => state === 'omitted_by_decision');
      this.setRunState(
        run,
        omitted ? 'completed_with_omissions' : 'completed',
        'person',
        request.kind,
      );
    });
  }

  public async draftRepair(input: unknown) {
    const request = parseProductionInput(
      revisionInput.extend({
        kind: z.literal('draft_repair'),
        itemId: editorId,
        takeId: editorId,
        workflowRunId: editorId.optional(),
        reason: z.string().trim().min(1).max(500),
      }),
      input,
    );
    const { application, store } = this.requireEngine();
    const { runtimeRoot, promptAssist, briefSupplier } = this.requirePlanning();
    const run = this.get(request.runId);
    if (run.revision !== request.expectedRevision)
      throw new ProductionRunError('PRODUCTION_STALE_REVISION');
    const item = this.items(run.id).find(({ id }) => id === request.itemId);
    const take = item && this.acquiredTake(run, item);
    const shot = item && store.getStudioShot(item.shotId);
    const advisory = this.qualityAdvisories(run.id).find(
      (result) =>
        result.workflowRunId === request.workflowRunId &&
        result.itemId === item?.id &&
        result.takeId === take?.id,
    );
    if (
      !item ||
      !shot ||
      take?.id !== request.takeId ||
      !take.parent ||
      !['producing', 'awaiting_review'].includes(run.state) ||
      (item.state !== 'rejected' &&
        (item.state !== 'awaiting_verdict' ||
          !advisory ||
          !['defect_possible', 'defect_clear'].includes(advisory.verdict ?? '')))
    ) {
      throw new ProductionRunError('PRODUCTION_REPAIR_REFUSED');
    }
    const facts = await application.studioAiQcTakeFacts({
      contentId: run.contentId,
      assetId: take.id,
      shot: { shotId: shot.shotId, sceneOrder: shot.sceneOrder },
    });
    const parent = await application.studioPromptAssistPackage(
      application.studioPromptRepairInput(facts, run.preset),
    );
    const repairId = 'repair_' + randomUUID();
    const result = await draftProductionRepair(
      this,
      runtimeRoot,
      promptAssist.settingsGet(),
      briefSupplier,
      run.id,
      run.revision,
      parent,
      facts.savedPrompt,
      {
        qcJobId: advisory?.workflowRunId ?? repairId,
        takeId: take.id,
        takeDigest: take.sha256,
        parentJobId: facts.jobId,
        parentPromptSource: facts.jobId ? store.getStudioPromptSource(facts.jobId) : null,
        reason: advisory?.finding
          ? `${request.reason}\nQC observation: ${advisory.finding}`
          : request.reason,
        frames: [],
        findings: [],
      },
    );
    if (!result.ok) throw new ProductionRunError(result.refusal);
    const updated = this.change(run.id, run.revision + 1, () => {
      this.storage.db
        .prepare(
          `INSERT INTO production_repair_proposals
        (id,item_id,parent_job_id,take_id,qc_run_id,prompt,created_at) VALUES (?,?,?,?,?,?,?)`,
        )
        .run(
          repairId,
          item.id,
          take.parent.id,
          take.id,
          advisory?.workflowRunId ?? null,
          result.value.renderedText,
          this.storage.now(),
        );
      this.event({
        runId: run.id,
        target: 'item',
        itemId: item.id,
        jobId: null,
        actor: 'system',
        cause: 'retake_proposal_drafted',
        from: item.state,
        to: item.state,
        inputDigests: [editorSha256(result.value.renderedText)],
      });
    });
    return { run: updated, repairId, prompt: result.value.renderedText };
  }

  public specifyRetake(input: unknown): ProductionRun {
    const request = parseProductionInput(
      revisionInput.extend({
        kind: z.literal('specify_retake'),
        repairId: editorId,
        intent: generationIntentSchema,
        estQuote: productionEstimate,
      }),
      input,
    );
    const { application, store, preparations } = this.requireEngine();
    return this.change(request.runId, request.expectedRevision, (run) => {
      const db = this.storage.db;
      const proposal = db
        .prepare(
          `SELECT p.* FROM production_repair_proposals p JOIN production_items i ON i.id=p.item_id
        WHERE p.id=? AND i.run_id=?`,
        )
        .get(request.repairId, run.id);
      const item = proposal && this.items(run.id).find(({ id }) => id === proposal.item_id);
      const shot = item && store.getStudioShot(item.shotId);
      const take = item && this.acquiredTake(run, item);
      const oldDraft =
        shot &&
        store.getStudioGenerationDraft({
          contentId: run.contentId,
          sceneOrder: shot.sceneOrder,
          shotId: shot.shotId,
          targetKind: 'content_result',
        });
      if (
        !proposal ||
        item?.state !== 'rejected' ||
        !shot ||
        !oldDraft ||
        !take?.parent ||
        !['producing', 'awaiting_review'].includes(run.state) ||
        take.id !== proposal.take_id ||
        take.parent.id !== proposal.parent_job_id ||
        request.intent.prompt !== proposal.prompt ||
        oldDraft.revision !== item.promptDraftRevision
      )
        throw new ProductionRunError('PRODUCTION_REPAIR_REFUSED');
      this.setItemState(item, 'repair_drafting', 'person', 'retake_proposal_selected');
      const { promptSource: _previous, ...configuration } = oldDraft.configuration;
      const saved = application.saveProductionPromptDraft(
        {
          contentId: run.contentId,
          sceneOrder: shot.sceneOrder,
          shotId: shot.shotId,
          targetKind: 'content_result',
          expectedRevision: oldDraft.revision,
          configuration: { ...configuration, promptOverride: request.intent.prompt },
        },
        { origin: 'studio' },
      );
      db.prepare(
        'UPDATE production_items SET prompt_draft_revision=?, revision=revision+1, updated_at=? WHERE id=?',
      ).run(saved.revision, this.storage.now(), item.id);
      this.setItemState(
        { ...item, state: 'repair_drafting' },
        'retake_specified',
        'person',
        'retake_specified',
      );
      item.promptDraftRevision = saved.revision;
      this.confirmDraft(run, item, request.intent);
      const config = productionVideoConfig(run, item, request.intent);
      if (!config.success) throw new ProductionRunError('PRODUCTION_JOB_CONFIG_INVALID');
      this.checkQuote(run, request.intent.settings, request.estQuote);
      if (request.intent.authorizedCreditBudget < request.estQuote)
        throw new ProductionRunError('PRODUCTION_QUOTE_OUT_OF_RANGE');
      const id = randomUUID();
      const requestId = newClientRequestId();
      const reference = preparations.productionReferenceVerification(
        this.preparationRequest(run, item, request.intent, requestId),
      );
      const now = this.storage.now();
      db.prepare(
        `INSERT INTO production_jobs (id,item_id,kind,prompt_draft_revision,
        config_digest,config_json,est_quote,parent_take_id,parent_job_id,repair_job_id,finding_ids_json,qc_run_ids_json,
        client_request_id,state,created_at,updated_at) VALUES (?,?,'retake',?,?,?,?,?,?,?,'[]',?,?,'specified',?,?)`,
      ).run(
        id,
        item.id,
        saved.revision,
        configDigest(config.data),
        JSON.stringify(config.data),
        request.estQuote,
        take.id,
        take.parent.id,
        request.repairId,
        JSON.stringify(proposal.qc_run_id ? [proposal.qc_run_id] : []),
        requestId,
        now,
        now,
      );
      this.event({
        runId: run.id,
        target: 'job',
        itemId: item.id,
        jobId: id,
        actor: 'person',
        cause: 'retake_specified',
        from: null,
        to: 'specified',
      });
      if (reference === 'prepare') this.recordReferenceWarning(run.id, item.id, id, 'specified');
    });
  }

  /** A terminal supplier failure leaves the Shot for a human verdict after one attempt. */
  public recordQcUnavailable(
    runId: string,
    expectedRevision: number,
    itemId: string,
    failure: 'failed' | 'timed_out',
  ): ProductionRun {
    return this.change(runId, expectedRevision, (run) => {
      const item = this.items(runId).find(({ id }) => id === itemId);
      if (
        !item ||
        ['cancelled', 'completed', 'completed_with_omissions', 'failed'].includes(run.state)
      ) {
        throw new ProductionRunError('PRODUCTION_TRANSITION_REFUSED');
      }
      this.setItemState(item, 'awaiting_verdict', 'system', `qc_${failure}`);
    });
  }

  private latestBrief(runId: string) {
    const row = this.storage.db
      .prepare(
        `SELECT brief_revision AS briefRevision, suggested_script_json AS sourceText,
        imported_script_revision AS importedScriptRevision
      FROM production_briefs WHERE run_id=? ORDER BY brief_revision DESC LIMIT 1`,
      )
      .get(runId);
    return row && typeof row.briefRevision === 'number'
      ? {
          briefRevision: row.briefRevision,
          sourceText:
            typeof row.sourceText === 'string' && row.importedScriptRevision === null
              ? row.sourceText
              : null,
        }
      : undefined;
  }

  private previewSavedBrief(
    run: ProductionRun,
    scriptRevision: number,
    brief: ReturnType<ProductionRunService['latestBrief']>,
  ) {
    const application = this.engine?.application;
    if (!application || !brief?.sourceText) return undefined;
    const { sourceText, briefRevision } = brief;
    const reviewed = application.importProductionScript(
      { mode: 'preview', contentId: run.contentId, sourceText },
      { origin: 'studio' },
    );
    return {
      briefRevision,
      scriptRevision,
      preview: reviewed.preview,
      scriptDigest: createHash('sha256').update(sourceText, 'utf8').digest('hex'),
    };
  }

  private briefJob(runId: string, revision: number | undefined): ProductionBriefJob | undefined {
    const active = this.activeBriefs.get(runId);
    if (active) return { status: 'running', id: active.id, startedAt: active.startedAt };
    if (revision === undefined) return undefined;
    const last = this.planning?.briefJobs.read(runId, revision);
    if (!last?.code || last.status === 'completed') return undefined;
    return { status: last.status, code: last.code, importerError: last.importerError };
  }

  private cancelBrief(input: unknown) {
    const { runId, jobId } = parseProductionInput(runInput.extend({ jobId: z.uuid() }), input);
    const active = this.activeBriefs.get(runId);
    if (active?.id !== jobId) return { cancelled: false };
    active.controller.abort();
    return { cancelled: true };
  }

  public async draftBrief(input: unknown) {
    const request = parseProductionInput(
      revisionInput.extend({
        brief: z.string().trim().min(1).max(16000),
        jobId: z.uuid().optional(),
      }),
      input,
    );
    const { application } = this.requireEngine();
    const planning = this.requirePlanning();
    if (this.activeBriefs.has(request.runId))
      throw new ProductionRunError('PRODUCTION_SCRIPT_DRAFT_RUNNING');
    let briefRevision = 0;
    const run = this.change(request.runId, request.expectedRevision, (current) => {
      if (current.state !== 'planning')
        this.setRunState(current, 'planning', 'person', 'brief_requested');
      const now = this.storage.now();
      const last = this.storage.db
        .prepare('SELECT MAX(brief_revision) AS revision FROM production_briefs WHERE run_id=?')
        .get(current.id);
      briefRevision = Number(last?.revision ?? 0) + 1;
      this.storage.db
        .prepare(
          `INSERT INTO production_briefs (run_id,brief_revision,brief_json,created_at,updated_at) VALUES (?,?,?,?,?)`,
        )
        .run(current.id, briefRevision, JSON.stringify({ text: request.brief }), now, now);
    });
    const settings = planning.promptAssist.settingsGet();
    const knownPaths = [planning.runtimeRoot, settings.agyPath, settings.skillsFolder];
    const job = {
      id: request.jobId ?? randomUUID(),
      startedAt: this.storage.now(),
      controller: new AbortController(),
    };
    this.activeBriefs.set(run.id, job);
    let result: SupplierCliResult | undefined;
    let supplierError: SupplierCliErrorCode | null = null;
    let failure: { code: string; importerError?: string } | undefined;
    const refuse = (code: BriefFailureCode, detail?: string): never => {
      failure = {
        code,
        ...(detail ? { importerError: redactBriefDiagnostic(detail, knownPaths, 400) } : {}),
      };
      throw new ProductionRunError(code, failure.importerError);
    };
    try {
      const { plan, stage } = await productionBriefPlan(
        planning.runtimeRoot,
        settings,
        request.brief,
        run.preset,
        job.id,
      );
      if (job.controller.signal.aborted) refuse('PRODUCTION_SCRIPT_CANCELLED');
      result = await this.dispatchOutbound(run.id, run.revision, plan, stage, (payload) =>
        planning
          .briefSupplier(settings, plan.contextDirectory)
          .run(payload, { signal: job.controller.signal }),
      );
      if (job.controller.signal.aborted || result.status === 'cancelled')
        refuse('PRODUCTION_SCRIPT_CANCELLED');
      if (
        result.error === 'supplier_output_invalid' &&
        result.diagnostics.some(
          (line) => line === 'output: json_unparseable' || line === 'output: non_json_line',
        )
      )
        refuse('PRODUCTION_SCRIPT_NOT_JSON');
      if (result.status !== 'completed') refuse('PRODUCTION_SCRIPT_SUPPLIER_FAILED');
      if (result.json === undefined) refuse('PRODUCTION_SCRIPT_NOT_JSON');
      const sourceText = JSON.stringify(result.json);
      const reviewed = (() => {
        try {
          return application.importProductionScript(
            { mode: 'preview', contentId: run.contentId, sourceText },
            { origin: 'studio' },
          );
        } catch (error) {
          if (error instanceof ApplicationError && error.code === 'STUDIO_SCRIPT_IMPORT_INVALID')
            return refuse('PRODUCTION_SCRIPT_SCHEMA_INVALID', error.publicMessage);
          throw error;
        }
      })();
      if (reviewed.preview.schemaVersion !== 'echoo-script-v2')
        refuse('PRODUCTION_SCRIPT_SCHEMA_INVALID', 'schema_version phải là echoo-script-v2.');
      const qcRisks = (() => {
        try {
          return briefQcRisks(result.json);
        } catch {
          return refuse(
            'PRODUCTION_SCRIPT_SCHEMA_INVALID',
            'qc_risks không hợp lệ hoặc vượt thời lượng Shot.',
          );
        }
      })();
      const updated = this.change(run.id, run.revision + 1, (current) => {
        this.storage.db
          .prepare(
            `UPDATE production_briefs SET suggested_job_id=?,suggested_script_json=?,updated_at=?
          WHERE run_id=? AND brief_revision=?`,
          )
          .run(job.id, sourceText, this.storage.now(), run.id, briefRevision);
        this.setRunState(current, 'plan_review', 'system', 'script_preview_ready');
      });
      return {
        run: updated,
        briefRevision,
        preview: reviewed.preview,
        qcRisks,
        scriptDigest: createHash('sha256').update(sourceText, 'utf8').digest('hex'),
      };
    } catch (error) {
      if (failure) throw error;
      if (job.controller.signal.aborted) return refuse('PRODUCTION_SCRIPT_CANCELLED');
      if (error instanceof ProductionRunError) {
        failure = { code: error.code };
        throw error;
      }
      if (error instanceof SupplierCliError) supplierError = error.code;
      if (!result) return refuse('PRODUCTION_SCRIPT_SUPPLIER_FAILED');
      failure = { code: 'PRODUCTION_SCRIPT_SUPPLIER_FAILED' };
      throw error;
    } finally {
      try {
        const now = this.storage.now();
        const record = briefJobRecord(job, result, supplierError, failure, now, knownPaths);
        planning.briefJobs.write(run.id, briefRevision, record);
      } finally {
        this.activeBriefs.delete(run.id);
      }
    }
  }

  private readBriefRisks(script: unknown) {
    try {
      return briefQcRisks(script);
    } catch {
      throw new ProductionRunError('PRODUCTION_SCRIPT_QC_RISK_INVALID');
    }
  }

  /** Explicit operator save of the exact script shown in the preview. */
  public saveBriefScript(input: unknown): ProductionRun {
    const request = parseProductionInput(
      revisionInput.extend({
        briefRevision: editorRevision,
        scriptDigest: editorDigest,
        expectedScriptRevision: editorRevision,
        acceptedCharacterIdsBySceneOrder: z.record(z.string(), z.array(editorId)).default({}),
        reason,
      }),
      input,
    );
    const { application, store } = this.requireEngine();
    return this.change(request.runId, request.expectedRevision, (run) => {
      if (run.state !== 'plan_review')
        throw new ProductionRunError('PRODUCTION_TRANSITION_REFUSED');
      const suggestion = this.storage.db
        .prepare(
          `SELECT suggested_script_json AS script,suggested_job_id AS jobId
        FROM production_briefs WHERE run_id=? AND brief_revision=? AND imported_script_revision IS NULL`,
        )
        .get(run.id, request.briefRevision);
      if (
        typeof suggestion?.script !== 'string' ||
        typeof suggestion.jobId !== 'string' ||
        createHash('sha256').update(suggestion.script, 'utf8').digest('hex') !==
          request.scriptDigest
      ) {
        throw new ProductionRunError('PRODUCTION_SCRIPT_DRAFT_CHANGED');
      }
      const imported = application.importProductionScript(
        {
          mode: 'commit',
          strategy: 'append',
          contentId: run.contentId,
          sourceText: suggestion.script,
          expectedScriptRevision: request.expectedScriptRevision,
          acceptedCharacterIdsBySceneOrder: request.acceptedCharacterIdsBySceneOrder,
        },
        { origin: 'studio' },
      );
      if (imported.scriptRevision === null)
        throw new ProductionRunError('PRODUCTION_SCRIPT_DRAFT_REFUSED');
      const scriptId = store.getStudioContent(run.contentId)!.scriptId;
      const shots = this.storage.materializeShots(run.contentId, scriptId);
      const risks = this.readBriefRisks(JSON.parse(suggestion.script));
      const shotRisks = risks.map((risk) => {
        const shot = shots.find(
          (candidate) =>
            candidate.sceneOrder === imported.preview.existingSceneCount + risk.sceneOrder &&
            candidate.shotOrder === risk.shotOrder,
        );
        if (!shot) throw new ProductionRunError('PRODUCTION_SCRIPT_QC_RISK_INVALID');
        return {
          shotId: shot.shotId,
          shotContentRevision: shot.contentRevision,
          risks: risk.risks,
        };
      });
      const items = this.items(run.id);
      let ordinal = items.length;
      const now = this.storage.now();
      for (const shot of shots) {
        const item = items.find(({ shotId }) => shotId === shot.shotId);
        const itemId = item?.id ?? randomUUID();
        if (item) {
          this.storage.db
            .prepare(
              `UPDATE production_items SET script_revision=?,shot_content_revision=?,revision=revision+1,updated_at=? WHERE id=?`,
            )
            .run(imported.scriptRevision, shot.contentRevision, now, item.id);
        } else {
          this.storage.db
            .prepare(
              `INSERT INTO production_items (id,run_id,shot_id,ordinal,state,script_revision,
            shot_content_revision,revision,created_at,updated_at) VALUES (?,?,?,?,'planned',?,?,1,?,?)`,
            )
            .run(
              itemId,
              run.id,
              shot.shotId,
              ++ordinal,
              imported.scriptRevision,
              shot.contentRevision,
              now,
              now,
            );
        }
        this.event({
          runId: run.id,
          target: 'item',
          itemId,
          jobId: null,
          actor: 'system',
          cause: 'script_shot_pinned',
          from: item?.state ?? null,
          to: 'planned',
        });
      }
      this.storage.db
        .prepare(
          `UPDATE production_briefs SET selected_job_id=?,selected_job_digest=?,imported_script_revision=?,
        suggested_script_json=?,updated_at=?
        WHERE run_id=? AND brief_revision=?`,
        )
        .run(
          suggestion.jobId,
          request.scriptDigest,
          imported.scriptRevision,
          shotRisks.length
            ? JSON.stringify({ sourceText: suggestion.script, shotRisks })
            : suggestion.script,
          now,
          run.id,
          request.briefRevision,
        );
      this.setRunState(run, 'preproduction', 'person', 'plan_approved');
      this.decision(run.id, 'plan_approved', request.reason, null, [suggestion.jobId]);
    });
  }

  private latestPromptBatch(board: ProductionBoardView) {
    const entry = this.storage.db
      .prepare(
        'SELECT job_id FROM production_prompt_batches WHERE run_id=? ORDER BY rowid DESC LIMIT 1',
      )
      .get(board.run.id);
    if (typeof entry?.job_id !== 'string' || !this.planning) return undefined;
    const job = this.planning.promptAssist.get({ id: entry.job_id });
    if (!job.batch) return undefined;
    return {
      id: job.id,
      shots: board.items.flatMap((item) => {
        const draft = job.batch?.shots.find(({ shotId }) => shotId === item.shotId);
        return draft ? [{ itemId: item.id, text: draft.text ?? null }] : [];
      }),
    };
  }

  public async draftPrompts(runId: string, expectedRevision: number, jobId: string = randomUUID()) {
    const planning = this.requirePlanning();
    const { application, store } = this.requireEngine();
    const run = this.get(runId);
    if (run.revision !== expectedRevision)
      throw new ProductionRunError('PRODUCTION_STALE_REVISION');
    if (run.state !== 'preproduction')
      throw new ProductionRunError('PRODUCTION_TRANSITION_REFUSED');
    const items = this.items(runId);
    const input = application.studioPromptBatchInputs({
      projectId: run.projectId,
      contentId: run.contentId,
      preset: run.preset,
    });
    if (
      items.length !== input.length ||
      !input.every((shot) =>
        items.some(
          (item) =>
            item.shotId === shot.shotId &&
            item.scriptRevision === shot.sourceRevision?.scriptRevision &&
            item.shotContentRevision === shot.sourceRevision.shotContentRevision,
        ),
      )
    ) {
      throw new ProductionRunError('PRODUCTION_JOB_SNAPSHOT_CHANGED');
    }
    const content = store.getStudioContent(run.contentId)!;
    const refs = new Set(store.getKocScript(content.scriptId)?.referenceIds ?? []);
    const ownsTakeAsset = this.storage.db
      .prepare(`SELECT 1 FROM assets a JOIN studio_workspace_generation_links g ON g.job_id=a.job_id
      WHERE g.content_id=? AND a.id=? AND a.sha256=?`);
    if (this.activePrompts.has(runId))
      throw new ProductionRunError('PRODUCTION_PROMPT_BATCH_RUNNING');
    const active = { id: jobId, startedAt: this.storage.now(), controller: new AbortController() };
    this.activePrompts.set(runId, active);
    let revision = expectedRevision;
    try {
      const job = await planning.promptAssist.runBatchForProduction(
        input,
        productionPromptHooks(
          planning.runtimeRoot,
          (source) => {
            if (source.kind === 'reference') return refs.has(source.id);
            const imported = store.getExternalManagedAssetStorageByAssetId(source.id);
            return imported
              ? refs.has(imported.referenceId) && imported.sha256 === source.sha256
              : Boolean(ownsTakeAsset.get(run.contentId, source.id, source.sha256));
          },
          (manifest) => {
            revision = this.recordOutbound(runId, revision, manifest).revision;
          },
        ),
        active.controller.signal,
      );
      if (active.controller.signal.aborted)
        throw new ProductionRunError('PRODUCTION_PROMPT_BATCH_CANCELLED');
      if (job.state !== 'completed' || !job.batch) {
        throw new ProductionRunError(
          job.refusal?.detail === 'PRODUCTION_OUTBOUND_POLICY_REFUSED' ||
            job.refusal?.detail === 'PRODUCTION_PROMPT_REFERENCE_SCOPE'
            ? job.refusal.detail
            : 'PRODUCTION_PROMPT_BATCH_FAILED',
        );
      }
      const updated = this.change(runId, revision, () => {
        this.storage.db
          .prepare('INSERT INTO production_prompt_batches (job_id,run_id) VALUES (?,?)')
          .run(job.id, runId);
      });
      return { run: updated, jobId: job.id, draft: job.batch };
    } finally {
      this.activePrompts.delete(runId);
    }
  }

  public savePromptBatch(input: unknown): ProductionRun {
    const request = parseProductionInput(
      revisionInput.extend({
        jobId: editorId,
        drafts: z.array(studioGenerationDraftSaveSchema).min(1),
      }),
      input,
    );
    const { application, store } = this.requireEngine();
    return this.change(request.runId, request.expectedRevision, (run) => {
      if (
        run.state !== 'preproduction' ||
        !this.storage.db
          .prepare('SELECT 1 FROM production_prompt_batches WHERE job_id=? AND run_id=?')
          .get(request.jobId, run.id)
      ) {
        throw new ProductionRunError('PRODUCTION_TRANSITION_REFUSED');
      }
      const job = this.requirePlanning().promptAssist.get({ id: request.jobId });
      const items = this.items(run.id);
      const content = store.getStudioContent(run.contentId);
      const script = content && store.getKocScript(content.scriptId);
      if (new Set(request.drafts.map(({ shotId }) => shotId)).size !== request.drafts.length)
        throw new ProductionRunError('PRODUCTION_INVALID_INPUT');
      for (const draft of request.drafts) {
        const item = items.find(({ shotId }) => shotId === draft.shotId);
        const result = job.batch?.shots.find(({ shotId }) => shotId === draft.shotId);
        const shot = item && store.getStudioShot(item.shotId);
        if (
          draft.contentId !== run.contentId ||
          draft.targetKind !== 'content_result' ||
          !shot ||
          shot.archived ||
          shot.sceneOrder !== draft.sceneOrder ||
          !item ||
          !['planned', 'prompt_ready'].includes(item.state) ||
          !result?.text ||
          !result.packageDigest ||
          result.sourceRevision?.scriptRevision !== script?.revision ||
          script?.revision !== item.scriptRevision ||
          result.sourceRevision?.shotContentRevision !== shot.contentRevision ||
          shot.contentRevision !== item.shotContentRevision
        )
          throw new ProductionRunError('PRODUCTION_JOB_SNAPSHOT_CHANGED');
        this.checkQuote(run, draft.configuration, draft.configuration.budget);
        const saved = application.saveProductionPromptDraft(
          {
            ...draft,
            configuration: {
              ...draft.configuration,
              productionEstimate: draft.configuration.budget,
              promptOverride: result.text,
              promptSource: {
                kind: 'ai_assist',
                jobId: job.id,
                packageDigest: result.packageDigest,
                selectedAt: this.storage.now(),
              },
            },
          },
          { origin: 'studio' },
        );
        this.storage.db
          .prepare(
            `UPDATE production_items SET prompt_draft_revision=?,state='prompt_ready',revision=revision+1,updated_at=? WHERE id=?`,
          )
          .run(saved.revision, this.storage.now(), item.id);
        this.event({
          runId: run.id,
          target: 'item',
          itemId: item.id,
          jobId: null,
          actor: 'person',
          cause: 'prompt_draft_saved',
          from: item.state,
          to: 'prompt_ready',
        });
      }
    });
  }

  private checkQuote(
    run: ProductionRun,
    settings: GenerationIntent['settings'] | Parameters<typeof flowVideoQuote>[0],
    estimate: number,
  ) {
    const quote =
      'mediaType' in settings && settings.mediaType === 'image'
        ? null
        : flowVideoQuote(settings, run.creditCeiling);
    if (!quote) throw new ProductionRunError('PRODUCTION_QUOTE_UNAVAILABLE');
    if (!isAllowedVideoEstimate(quote, estimate))
      throw new ProductionRunError('PRODUCTION_QUOTE_OUT_OF_RANGE');
  }

  public specifyJobs(input: unknown): ProductionRun {
    const request = parseProductionInput(specInput, input);
    const { preparations } = this.requireEngine();
    return this.change(request.runId, request.expectedRevision, (run) => {
      if (!['preproduction', 'awaiting_batch_approval', 'producing'].includes(run.state)) {
        throw new ProductionRunError('PRODUCTION_TRANSITION_REFUSED');
      }
      const items = this.items(run.id);
      const existingJobs = this.jobs(run.id);
      for (const spec of request.jobs) {
        const item = items.find((candidate) => candidate.id === spec.itemId);
        if (
          !item ||
          item.promptDraftRevision === null ||
          !['prompt_ready', 'job_specified'].includes(item.state) ||
          existingJobs.some((job) => job.itemId === item.id && job.state === 'specified') ||
          request.jobs.filter((candidate) => candidate.itemId === item.id).length > 1
        ) {
          throw new ProductionRunError('PRODUCTION_JOB_NOT_SPECIFIABLE');
        }
        this.confirmDraft(run, item, spec.intent);
        const config = productionVideoConfig(run, item, spec.intent);
        if (!config.success) throw new ProductionRunError('PRODUCTION_JOB_CONFIG_INVALID');
        this.checkQuote(run, spec.intent.settings, spec.estQuote);
        if (spec.intent.authorizedCreditBudget < spec.estQuote)
          throw new ProductionRunError('PRODUCTION_QUOTE_OUT_OF_RANGE');
        const id = randomUUID();
        const clientRequestId = newClientRequestId();
        const referenceVerification = preparations.productionReferenceVerification(
          this.preparationRequest(run, item, spec.intent, clientRequestId),
        );
        const now = this.storage.now();
        this.storage.db
          .prepare(
            `INSERT INTO production_jobs (id,item_id,kind,prompt_draft_revision,
          config_digest,config_json,est_quote,finding_ids_json,qc_run_ids_json,client_request_id,state,created_at,updated_at)
          VALUES (?,?,'first',?,?,?,?,'[]','[]',?,'specified',?,?)`,
          )
          .run(
            id,
            item.id,
            item.promptDraftRevision,
            configDigest(config.data),
            JSON.stringify(config.data),
            spec.estQuote,
            clientRequestId,
            now,
            now,
          );
        this.event({
          runId: run.id,
          target: 'job',
          itemId: item.id,
          jobId: id,
          actor: 'person',
          cause: 'job_specified',
          from: null,
          to: 'specified',
        });
        if (referenceVerification === 'prepare')
          this.recordReferenceWarning(run.id, item.id, id, 'specified');
        if (item.state === 'prompt_ready')
          this.setItemState(item, 'job_specified', 'person', 'job_specified');
      }
      if (run.state === 'preproduction')
        this.setRunState(run, 'awaiting_batch_approval', 'system', 'specifications_ready');
    });
  }

  /** Internal coordinator entry point for an explicit operator confirmation of the selected snapshots. */
  public approveBatch(input: unknown): ProductionRun {
    const request = parseProductionInput(batchInput, input);
    const engine = this.requireEngine();
    const live = engine.live;
    if (!live) throw new ProductionRunError('PRODUCTION_LIVE_UNAVAILABLE');
    return this.change(request.runId, request.expectedRevision, (run) => {
      if (!['awaiting_batch_approval', 'producing', 'awaiting_review'].includes(run.state)) {
        throw new ProductionRunError('PRODUCTION_TRANSITION_REFUSED');
      }
      const jobs = this.jobs(run.id);
      const items = this.items(run.id);
      const { spend, exposures } = this.creditFacts(run.id, jobs);
      if (
        !canReserveBatch(
          run,
          request.expectedRevision,
          spend,
          exposures,
          request.jobs.map(({ approvedMax }) => approvedMax),
        )
      ) {
        throw new ProductionRunError('PRODUCTION_CEILING_EXCEEDED');
      }
      if (new Set(request.jobs.map(({ id }) => id)).size !== request.jobs.length)
        throw new ProductionRunError('PRODUCTION_INVALID_INPUT');
      const content = engine.store.getStudioContent(run.contentId);
      const script = content && engine.store.getKocScript(content.scriptId);
      const report = script && engine.store.getLatestPreflightReport(script.id);
      if (!script || !report || report.verdict !== 'ready')
        throw new ProductionRunError('PRODUCTION_PREFLIGHT_REQUIRED');
      const context = { correlationId: run.id, origin: 'studio' } as const;
      for (const selection of request.jobs) {
        const job = jobs.find(({ id }) => id === selection.id);
        const item = job && items.find(({ id }) => id === job.itemId);
        const intent = selection.intent;
        const config = item && productionVideoConfig(run, item, intent);
        if (
          !job ||
          !item ||
          !['job_specified', 'retake_specified'].includes(item.state) ||
          job.state !== 'specified' ||
          item.promptDraftRevision !== job.promptDraftRevision ||
          script.revision !== item.scriptRevision ||
          selection.configDigest !== job.configDigest ||
          !config?.success ||
          configDigest(config.data) !== job.configDigest ||
          intent.authorizedCreditBudget !== selection.approvedMax
        ) {
          throw new ProductionRunError('PRODUCTION_JOB_SNAPSHOT_CHANGED');
        }
        if (selection.approvedMax < job.estQuote)
          throw new ProductionRunError('PRODUCTION_QUOTE_OUT_OF_RANGE');
        const shot = this.confirmDraft(run, item, intent);
        const referenceVerification = engine.preparations.productionReferenceVerification(
          this.preparationRequest(run, item, intent, job.clientRequestId),
        );
        const pending = engine.application.prepareProductionApproval(
          {
            scriptId: script.id,
            kind: 'live_google_flow',
            summary: {
              scriptRevision: script.revision,
              profileRevision: report.profileRevision,
              sceneCount: script.scenes.length,
              referenceCount: intent.references.length,
              capabilityCount: report.requiredCapabilities.length,
              estimatedCredits: job.estQuote,
              preflightVerdict: 'ready',
              preflightReportId: report.id,
            },
            generationIntent: intent,
          },
          run.approvalValidityHours * 3_600_000,
          context,
        );
        const approval = engine.decisions.approveProductionJob(
          {
            requestId: pending.id,
            expectedRevision: pending.revision,
            ...(request.presence ? { presence: request.presence } : {}),
          },
          context,
        );
        this.storage.db
          .prepare(
            `INSERT INTO production_job_approvals (approval_request_id,production_job_id,config_digest,approved_max)
          VALUES (?,?,?,?)`,
          )
          .run(approval.id, job.id, job.configDigest, selection.approvedMax);
        const reserved = live.reserveProductionJob(
          {
            scriptId: script.id,
            approvalRequestId: approval.id,
            clientRequestId: job.clientRequestId,
            intent,
            studioTarget: {
              kind: 'content_result',
              projectId: run.projectId,
              contentId: run.contentId,
              sceneOrder: shot.sceneOrder,
              shotId: shot.shotId,
              expectedShotContentRevision: shot.contentRevision,
            },
          },
          context,
        );
        this.storage.db
          .prepare(
            `UPDATE production_jobs SET approved_max=?,approval_request_id=?,live_job_id=?,live_credit_exposure_job_id=?,updated_at=?
          WHERE id=?`,
          )
          .run(
            selection.approvedMax,
            approval.id,
            reserved.id,
            reserved.id,
            this.storage.now(),
            job.id,
          );
        this.setJobState(run.id, job, 'approved', 'person', 'batch_approved');
        if (referenceVerification === 'prepare')
          this.recordReferenceWarning(run.id, item.id, job.id, 'approved');
        this.setItemState(item, 'approved', 'person', 'batch_approved');
        item.state = 'approved';
      }
      this.decision(
        run.id,
        'batch_approved',
        'Approved exact production jobs',
        null,
        request.jobs.map(({ id }) => id),
      );
      if (run.state !== 'producing') this.setRunState(run, 'producing', 'person', 'batch_approved');
    });
  }

  private recordReferenceWarning(
    runId: string,
    itemId: string,
    jobId: string,
    state: 'specified' | 'approved',
  ): void {
    this.event({
      runId,
      itemId,
      jobId,
      target: 'job',
      actor: 'system',
      cause: 'references_require_prepare',
      from: state,
      to: state,
    });
  }

  public async requestPrepare(runId: string, expectedRevision: number, jobId: string) {
    const engine = this.requireEngine();
    const run = this.get(runId);
    const job = this.jobs(runId).find(({ id }) => id === jobId);
    const item = job && this.items(runId).find(({ id }) => id === job.itemId);
    const intent = job?.liveJobId && engine.store.getGenerationIntent(job.liveJobId);
    if (run.revision !== expectedRevision)
      throw new ProductionRunError('PRODUCTION_STALE_REVISION');
    if (
      run.state !== 'producing' ||
      job?.state !== 'approved' ||
      !item ||
      !intent ||
      !job.approvalRequestId
    ) {
      throw new ProductionRunError('PRODUCTION_JOB_NOT_ARMABLE');
    }
    if (!this.approvalIsCurrent(job.approvalRequestId)) {
      this.change(runId, expectedRevision, () =>
        this.needsReapproval(runId, job, item, 'approval_expired_or_invalid'),
      );
      throw new ProductionRunError('PRODUCTION_APPROVAL_UNAVAILABLE');
    }
    try {
      return await engine.preparations.studioGenerationPreparationRequest(
        this.preparationRequest(run, item, intent, job.clientRequestId),
      );
    } catch (error) {
      const drift =
        (error instanceof PreparationError &&
          [
            'PREPARATION_INPUT_CHANGED',
            'PREPARATION_REFERENCE_MISMATCH',
            'PREPARATION_SCOPE_UNSUPPORTED',
            'CLIENT_REQUEST_CONFLICT',
          ].includes(error.code)) ||
        (error instanceof ProductionRunError && error.code === 'PRODUCTION_JOB_SNAPSHOT_CHANGED');
      if (drift)
        this.change(runId, expectedRevision, () =>
          this.needsReapproval(runId, job, item, 'prepare_snapshot_mismatch'),
        );
      throw error;
    }
  }

  /** Advance production against the existing Prepare and worker queues one job at a time. */
  public async advanceGeneration(work: ProductionWork = productionWork): Promise<void> {
    if (!this.available() || !this.engine?.live) return;
    const db = this.storage.db;
    const candidates = db
      .prepare(
        `SELECT ${runColumns} FROM production_runs
      WHERE state IN ('producing','awaiting_review','paused','cancelled') ORDER BY created_at,id`,
      )
      .all();
    const reconciled = new Set<string>();
    for (const row of candidates) {
      const runId = String(row.id);
      const result = await work(runId, 'reconcile', () => {
        if (row.state === 'paused' && this.dispatcherPause(runId)) return;
        this.reconcileGeneration(productionRunSchema.parse(row));
      });
      if (result) reconciled.add(runId);
    }
    const busy = db
      .prepare(
        `SELECT 1 FROM production_jobs p JOIN jobs j ON j.id=p.live_job_id
      WHERE p.preparation_id IS NOT NULL AND j.state IN ('queued','running','interrupted','reconciling') LIMIT 1`,
      )
      .get();
    if (busy) return;
    for (const row of candidates) {
      if (!reconciled.has(String(row.id))) continue;
      const progress = await work(String(row.id), 'generation', async () => {
        const current = this.get(String(row.id));
        if (current.state !== 'producing') return false;
        const run = this.expireDormantApprovals(current);
        const job = this.jobs(run.id).find(({ state }) => state === 'approved');
        if (!job) return false;
        const preparation = await this.requestPrepare(run.id, run.revision, job.id);
        if (preparation.state === 'ready' && preparation.review) {
          this.finishPrepare(run.id, run.revision, job.id, preparation.review.binding);
        } else if (!['queued', 'running'].includes(preparation.state)) {
          this.change(run.id, run.revision, () => {
            const item = this.items(run.id).find(({ id }) => id === job.itemId);
            if (item?.state === 'approved')
              this.needsReapproval(run.id, job, item, 'prepare_no_longer_eligible');
          });
        }
        return true;
      });
      if (progress?.value) return;
    }
  }

  private reconcileGeneration(run: ProductionRun): void {
    const { store } = this.requireEngine();
    const items = this.items(run.id);
    for (const job of this.jobs(run.id)) {
      if (
        !job.liveJobId ||
        ![
          'queued',
          'preparing',
          'submitting',
          'submitted',
          'generating',
          'uncertain',
          'provider_refused',
        ].includes(job.state)
      )
        continue;
      const worker = store.getJob(job.liveJobId);
      const item = items.find(({ id }) => id === job.itemId);
      if (!worker || !item) continue;
      const execution = store.getProviderExecution(worker.id);
      const facts = store.liveExposureFacts(worker.id);
      const createStarted = facts.phases.some((phase) =>
        ['external_side_effect_started', 'provider_processing', 'provider_completed'].includes(
          phase,
        ),
      );
      const take = worker.assetIds
        .map((assetId) => store.getAssetStorage(assetId))
        .find((asset) => asset?.projectId === run.projectId && asset.mimeType.startsWith('video/'));
      const status = productionGenerationStatus(worker, execution, createStarted, Boolean(take));
      if (!status || status === job.state) continue;
      run = this.change(run.id, run.revision, () => {
        if (status === 'needs_reapproval') {
          this.needsReapproval(run.id, job, item, 'worker_requires_reapproval');
          return;
        }
        const move = (to: ProductionItem['state'], cause: string, digests: string[] = []) => {
          this.setItemState(item, to, 'system', cause, [], digests);
          item.state = to;
        };
        if (item.state === 'queued') move('preparing', 'worker_claimed');
        if (['generating', 'acquired'].includes(status) && item.state === 'provider_refused')
          move('uncertain', 'reconciliation_observed');
        if (['generating', 'acquired'].includes(status) && item.state === 'preparing')
          move('submitted', 'create_observed');
        if (status === 'generating' && ['submitted', 'uncertain'].includes(item.state))
          move('generating', 'provider_generating');
        if (
          status === 'acquired' &&
          ['submitted', 'generating', 'uncertain'].includes(item.state)
        ) {
          move('acquired', 'take_acquired', take ? [take.sha256] : []);
          move('qc_pending', 'take_ready_for_qc');
        }
        if (
          status === 'provider_refused' &&
          ['preparing', 'submitted', 'generating', 'uncertain'].includes(item.state)
        )
          move('provider_refused', 'provider_refused');
        if (
          status === 'uncertain' &&
          ['preparing', 'submitted', 'generating', 'provider_refused'].includes(item.state)
        )
          move('uncertain', 'create_outcome_uncertain');
        this.setJobState(run.id, job, status, 'system', 'worker_state_observed');
        if (job.approvedMax !== null)
          this.creditEvidence(job, 'approved_max', 'batch_approval', job.approvedMax);
        if (execution)
          this.creditEvidence(job, 'quoted', 'provider_quote', execution.quotedCredits);
        if (createStarted)
          this.creditEvidence(job, 'submitted', 'create_marker', execution?.quotedCredits ?? null);
        if (execution && execution.actualChargedCredits !== null)
          this.creditEvidence(
            job,
            'confirmed_debit',
            'provider_charge',
            execution.actualChargedCredits,
          );
        if (status === 'uncertain' || status === 'provider_refused')
          this.creditEvidence(job, 'uncertain', status, job.approvedMax);
      });
    }
  }

  private creditEvidence(
    job: ProductionJob,
    kind: ProductionCreditEvidence['class'],
    evidenceKind: string,
    amount: number | null,
  ): void {
    const digest = editorSha256({ jobId: job.id, kind, evidenceKind, amount });
    this.storage.db
      .prepare(
        `INSERT INTO production_credit_evidence (id,job_id,class,evidence_kind,amount,observed_at,evidence_digest)
      VALUES (?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING`,
      )
      .run(digest, job.id, kind, evidenceKind, amount, this.storage.now(), digest);
  }

  private preparationRequest(
    run: ProductionRun,
    item: ProductionItem,
    intent: GenerationIntent,
    clientRequestId: string,
  ) {
    const { store } = this.requireEngine();
    const content = store.getStudioContent(run.contentId);
    const script = content && store.getKocScript(content.scriptId);
    const profile = script && store.getKocProfile(script.profileId);
    const shot = store.getStudioShot(item.shotId);
    if (!content || !script || !profile || !shot || item.promptDraftRevision === null) {
      throw new ProductionRunError('PRODUCTION_JOB_SNAPSHOT_CHANGED');
    }
    return {
      clientRequestId,
      expectedIntentDigest: generationIntentHash(intent),
      target: {
        projectId: run.projectId,
        contentId: run.contentId,
        scriptId: script.id,
        sceneOrder: shot.sceneOrder,
        kind: 'content_result' as const,
        shot: {
          kind: 'explicit' as const,
          shotId: item.shotId,
          contentRevision: item.shotContentRevision,
        },
        contentRevision: content.revision,
        scriptRevision: item.scriptRevision,
        profileRevision: profile.revision,
        draftRevision: item.promptDraftRevision,
      },
    };
  }

  private approvalIsCurrent(id: string): boolean {
    const { store } = this.requireEngine();
    const approval = store.getApprovalRequest(id);
    const authorization = store.getApprovalPresenceAuthorization(id);
    const policy = store.getPresencePolicy();
    const session = authorization?.presenceSessionId
      ? store.getPresenceSessionState(authorization.presenceSessionId)
      : null;
    const now = this.storage.now();
    return Boolean(
      authorization &&
      approval?.state === 'approved' &&
      approval.expiresAt > now &&
      (!policy.presenceRequired ||
        (session && session.endedAt === null && session.expiresAt > now)),
    );
  }

  public finishPrepare(
    runId: string,
    expectedRevision: number,
    jobId: string,
    binding: PreparationBinding,
  ) {
    const engine = this.requireEngine();
    let outcome: 'queued' | 'needs_reapproval' = 'needs_reapproval';
    const run = this.change(runId, expectedRevision, (current) => {
      if (current.state !== 'producing')
        throw new ProductionRunError('PRODUCTION_TRANSITION_REFUSED');
      const job = this.jobs(runId).find(({ id }) => id === jobId);
      const item = job && this.items(runId).find(({ id }) => id === job.itemId);
      const approval =
        job?.approvalRequestId && engine.store.getApprovalRequest(job.approvalRequestId);
      if (
        !job?.liveJobId ||
        !item ||
        !approval ||
        job.approvedMax === null ||
        job.state !== 'approved' ||
        item.state !== 'approved'
      ) {
        throw new ProductionRunError('PRODUCTION_JOB_NOT_ARMABLE');
      }
      const refuse = (cause: string) => this.needsReapproval(runId, job, item, cause);
      if (
        !this.approvalIsCurrent(approval.id) ||
        engine.store.getJob(job.liveJobId)?.state !== 'awaiting_approval'
      ) {
        refuse('approval_expired_or_invalid');
        return;
      }
      let prepared;
      try {
        prepared = engine.store.assertGenerationPreparation(binding);
      } catch (error) {
        if (!(error instanceof PreparationError)) throw error;
        refuse('prepare_no_longer_eligible');
        return;
      }
      const shot = prepared.target.shot;
      const observed = prepared.observed;
      const preparedItem = {
        shotId: shot.kind === 'explicit' ? shot.shotId : '',
        shotContentRevision: shot.kind === 'explicit' ? shot.contentRevision : 0,
        scriptRevision: prepared.target.scriptRevision,
      };
      const rebuilt = productionVideoConfig(prepared.target, preparedItem, prepared.intent);
      const matched = matchPreparedToApproval(
        {
          config: rebuilt.success
            ? {
                ...rebuilt.data,
                provider: prepared.providerId,
                model: observed.model,
                mode: observed.videoMode,
                promptDigest: observed.promptDigest,
                durationSeconds: observed.durationSeconds,
                resolution: observed.resolution,
                quantity: observed.batchCount,
                aspectRatio: observed.aspectRatio,
              }
            : null,
          quote: prepared.quote.amount,
          readbackMatches:
            prepared.target.draftRevision === job.promptDraftRevision &&
            observed.referenceCount === prepared.intent.references.length &&
            prepared.quote.authorizedCeiling === job.approvedMax &&
            generationIntentHash(prepared.intent) ===
              engine.store.getGenerationIntent(job.liveJobId)?.intentDigest,
        },
        { config: job.config, configDigest: job.configDigest, approvedMax: job.approvedMax },
      );
      if (matched.decision === 'needs_reapproval') {
        refuse('prepare_snapshot_mismatch');
        return;
      }
      engine.store.armProductionJob(job.liveJobId, binding);
      this.setJobState(runId, job, 'queued', 'system', 'prepare_matches_approval');
      this.setItemState(item, 'queued', 'system', 'prepare_matches_approval');
      outcome = 'queued';
    });
    return { run, outcome };
  }

  private needsReapproval(
    runId: string,
    job: ProductionJob,
    item: ProductionItem,
    cause: string,
  ): void {
    this.setJobState(runId, job, 'needs_reapproval', 'system', cause);
    this.setItemState(item, 'job_specified', 'system', cause);
    if (
      job.liveJobId &&
      this.storage.liveCreateUnattempted(job.liveJobId) &&
      canRelease(
        { id: job.id, create: 'not_attempted', approvedMax: job.approvedMax ?? 0 },
        { jobId: job.id, kind: 'cancel_before_create' },
      )
    )
      this.storage.cancelLiveJob(job.liveJobId, runId);
  }

  private requireEngine(): ProductionEngine {
    if (!this.engine) throw new ProductionRunError('PRODUCTION_ENGINE_UNAVAILABLE');
    return this.engine;
  }

  private requirePlanning() {
    if (!this.planning) throw new ProductionRunError('PRODUCTION_PLANNING_UNAVAILABLE');
    return this.planning;
  }

  private confirmDraft(run: ProductionRun, item: ProductionItem, intent: GenerationIntent) {
    const { store } = this.requireEngine();
    const shot = store.getStudioShot(item.shotId);
    const content = store.getStudioContent(run.contentId);
    const script = content && store.getKocScript(content.scriptId);
    if (
      !shot ||
      shot.archived ||
      shot.contentId !== run.contentId ||
      shot.contentRevision !== item.shotContentRevision ||
      !script ||
      script.revision !== item.scriptRevision ||
      intent.settings.mediaType !== 'video'
    ) {
      throw new ProductionRunError('PRODUCTION_JOB_SNAPSHOT_CHANGED');
    }
    const draft = store.getStudioGenerationDraft({
      contentId: run.contentId,
      targetKind: 'content_result',
      sceneOrder: shot.sceneOrder,
      shotId: shot.shotId,
    });
    const configuration = draft?.configuration;
    if (
      !configuration ||
      draft.revision !== item.promptDraftRevision ||
      configuration.promptOverride !== intent.prompt ||
      configuration.providerId !== 'google_flow' ||
      configuration.model !== intent.settings.model ||
      configuration.duration !== intent.settings.duration ||
      configuration.aspect !== intent.settings.aspectRatio ||
      configuration.resolution !== intent.settings.resolution ||
      configuration.batchCount !== intent.settings.batchCount ||
      (configuration.videoMode ?? 'Frames') !== (intent.settings.videoMode ?? 'Frames') ||
      configuration.budget !== intent.authorizedCreditBudget
    ) {
      throw new ProductionRunError('PRODUCTION_JOB_SNAPSHOT_CHANGED');
    }
    return shot;
  }

  public async dispatchOutbound<Context, Result>(
    runId: string,
    expectedRevision: number,
    plan: ProductionOutboundPlan,
    stage: ProductionOutboundStage<Context>,
    dispatch: (context: Context) => Promise<Result>,
    verifyScope?: (current: ProductionRun) => void,
  ): Promise<Result> {
    const run = this.get(runId);
    if (run.revision !== expectedRevision)
      throw new ProductionRunError('PRODUCTION_STALE_REVISION');
    if (
      ['paused', 'cancelled', 'completed', 'completed_with_omissions', 'failed'].includes(run.state)
    ) {
      throw new ProductionRunError('PRODUCTION_TRANSITION_REFUSED');
    }
    return dispatchProductionOutbound(
      plan,
      stage,
      (outboundManifest) => {
        if (!verifyScope) {
          this.recordOutbound(runId, expectedRevision, outboundManifest);
          return;
        }
        const current = this.get(runId);
        verifyScope(current);
        this.recordOutbound(runId, current.revision, outboundManifest);
      },
      dispatch,
    );
  }

  private recordOutbound(
    runId: string,
    expectedRevision: number,
    outboundManifest: OutboundDispatchManifest,
  ): ProductionRun {
    return this.change(runId, expectedRevision, (current) => {
      this.event({
        runId,
        target: 'run',
        itemId: null,
        jobId: null,
        actor: 'system',
        cause: 'agy_dispatch',
        from: current.state,
        to: current.state,
        outboundManifest,
      });
    });
  }

  public recover(): void {
    if (!this.available()) return;
    const { db } = this.storage;
    this.storage.transaction(() => {
      db.prepare('DELETE FROM production_run_leases WHERE expires_at<=?').run(this.storage.now());
    });
    const openRuns = db
      .prepare(`SELECT ${runColumns} FROM production_runs WHERE state NOT IN (${terminalStates})`)
      .all();
    for (const row of openRuns) {
      let revision = Number(row.revision);
      try {
        const run = this.expireDormantApprovals(productionRunSchema.parse(row));
        revision = run.revision;
        const interrupted = db
          .prepare(
            `SELECT 1 FROM production_jobs j JOIN production_items i ON i.id=j.item_id
          WHERE i.run_id=? AND j.state='submitting' AND j.live_job_id IS NULL LIMIT 1`,
          )
          .get(run.id);
        if (!interrupted) continue;
        this.change(run.id, run.revision, () => {
          const jobs = this.jobs(run.id);
          const items = this.items(run.id);
          for (const job of jobs.filter(
            ({ state, liveJobId }) => state === 'submitting' && liveJobId === null,
          )) {
            this.setJobState(run.id, job, 'uncertain', 'system', 'restart_during_submit');
            const item = items.find(({ id }) => id === job.itemId);
            if (item?.state === 'preparing') {
              this.setItemState(item, 'uncertain', 'system', 'restart_during_submit');
              item.state = 'uncertain';
            }
          }
        });
      } catch (error) {
        if (
          !(error instanceof ProductionRunError) ||
          !['PRODUCTION_STALE_REVISION', 'PRODUCTION_LEASE_BUSY'].includes(error.code)
        ) {
          this.recordRecoveryFailure(String(row.id), revision);
        }
      }
    }
    for (const row of db
      .prepare(
        `SELECT DISTINCT i.run_id AS runId FROM production_items i
      JOIN production_jobs j ON j.item_id=i.id WHERE j.state='cancelled' AND j.live_job_id IS NOT NULL`,
      )
      .all()) {
      try {
        this.finishEngineCancellations(String(row.runId));
      } catch {
        this.recordRecoveryFailure(String(row.runId));
      }
    }
  }

  private expireDormantApprovals(run: ProductionRun): ProductionRun {
    if (['cancelled', 'completed', 'completed_with_omissions', 'failed'].includes(run.state))
      return run;
    const expired = this.storage.db
      .prepare(
        `SELECT j.id FROM production_jobs j JOIN production_items i ON i.id=j.item_id
      JOIN production_job_approvals p ON p.production_job_id=j.id
      JOIN approval_requests a ON a.id=p.approval_request_id
      WHERE i.run_id=? AND i.state='approved' AND j.state='approved' AND a.expires_at<=?`,
      )
      .all(run.id, this.storage.now());
    if (!expired.length) return run;
    const ids = new Set(expired.map(({ id }) => id));
    return this.change(run.id, run.revision, () => {
      const items = this.items(run.id);
      for (const job of this.jobs(run.id)) {
        if (!ids.has(job.id)) continue;
        const item = items.find(({ id }) => id === job.itemId);
        if (item?.state === 'approved')
          this.needsReapproval(run.id, job, item, 'approval_expired_or_invalid');
      }
    });
  }

  private recordRecoveryFailure(runId: string, revision?: number): void {
    try {
      this.change(runId, revision ?? this.get(runId).revision, (current) => {
        if (canRunTransition(current.state, 'failed')) {
          this.setRunState(current, 'failed', 'system', 'restart_needs_review');
        } else {
          this.event({
            runId: current.id,
            target: 'run',
            itemId: null,
            jobId: null,
            actor: 'system',
            cause: 'restart_needs_review',
            from: current.state,
            to: current.state,
          });
        }
      });
    } catch {
      // A second storage failure may prevent recording the review event. Other runs still recover.
      process.stderr.write('Production recovery could not record a run needing review\n');
    }
  }

  private change(
    runId: string,
    expectedRevision: number,
    mutate: (run: ProductionRun) => void,
  ): ProductionRun {
    return this.storage.transaction(() => {
      const { db } = this.storage;
      const run = this.get(runId);
      if (run.revision !== expectedRevision)
        throw new ProductionRunError('PRODUCTION_STALE_REVISION');
      const token = randomUUID();
      const now = this.storage.now();
      const expires = new Date(Date.parse(now) + 30_000).toISOString();
      const taken = db
        .prepare(
          `INSERT INTO production_run_leases (run_id,token,expires_at) VALUES (?,?,?)
        ON CONFLICT(run_id) DO UPDATE SET token=excluded.token,expires_at=excluded.expires_at
        WHERE production_run_leases.expires_at<=?`,
        )
        .run(runId, token, expires, now);
      if (taken.changes !== 1) throw new ProductionRunError('PRODUCTION_LEASE_BUSY');
      mutate(run);
      const updated = db
        .prepare(
          `UPDATE production_runs SET state=?,revision=revision+1,updated_at=?
        WHERE id=? AND revision=? AND EXISTS (SELECT 1 FROM production_run_leases l
        WHERE l.run_id=production_runs.id AND l.token=? AND l.expires_at>?)`,
        )
        .run(run.state, this.storage.now(), runId, expectedRevision, token, this.storage.now());
      if (updated.changes !== 1) throw new ProductionRunError('PRODUCTION_LEASE_LOST');
      db.prepare('DELETE FROM production_run_leases WHERE run_id=? AND token=?').run(runId, token);
      return this.get(runId);
    });
  }

  private items(runId: string): ProductionItem[] {
    return this.storage.db
      .prepare(
        `SELECT id,run_id AS runId,shot_id AS shotId,ordinal,state,revision,
      script_revision AS scriptRevision,shot_content_revision AS shotContentRevision,
      prompt_draft_revision AS promptDraftRevision,accepted_take_id AS acceptedTakeId
      FROM production_items WHERE run_id=? ORDER BY ordinal`,
      )
      .all(runId)
      .map((row) => productionItemSchema.parse(row));
  }

  private jobs(runId: string): ProductionJob[] {
    return this.storage.db
      .prepare(
        `SELECT j.id,j.item_id AS itemId,j.kind,
      j.prompt_draft_revision AS promptDraftRevision,j.config_digest AS configDigest,j.config_json AS config,
      j.est_quote AS estQuote,j.approved_max AS approvedMax,j.approval_request_id AS approvalRequestId,
      j.preparation_id AS preparationId,j.live_job_id AS liveJobId,j.parent_take_id AS parentTakeId,
      j.parent_job_id AS parentJobId,j.repair_job_id AS repairJobId,j.finding_ids_json AS findingIds,
      j.qc_run_ids_json AS qcRunIds,j.client_request_id AS clientRequestId,j.state
      FROM production_jobs j JOIN production_items i ON i.id=j.item_id WHERE i.run_id=?
      ORDER BY i.ordinal,j.created_at,j.id`,
      )
      .all(runId)
      .map((row) =>
        productionJobSchema.parse({
          ...row,
          config: JSON.parse(String(row.config)),
          findingIds: JSON.parse(String(row.findingIds)),
          qcRunIds: JSON.parse(String(row.qcRunIds)),
        }),
      );
  }

  private decisions(runId: string): ProductionDecision[] {
    return this.storage.db
      .prepare(
        `SELECT id,run_id AS runId,item_id AS itemId,kind,actor,reason,
      refs_json AS refs,created_at AS createdAt FROM production_decisions WHERE run_id=? ORDER BY rowid`,
      )
      .all(runId)
      .map((row) => ({ ...row, refs: JSON.parse(String(row.refs)) }) as ProductionDecision);
  }

  private decision(
    runId: string,
    kind: ProductionDecision['kind'],
    reason: string,
    itemId: string | null,
    refs: string[],
  ): ProductionDecision {
    const decision = {
      id: randomUUID(),
      runId,
      itemId,
      kind,
      actor: 'person',
      reason,
      refs,
      createdAt: this.storage.now(),
    } as const;
    this.storage.db
      .prepare(
        `INSERT INTO production_decisions (id,run_id,item_id,kind,actor,reason,refs_json,created_at)
      VALUES (?,?,?,?,?,?,?,?)`,
      )
      .run(
        decision.id,
        runId,
        itemId,
        kind,
        decision.actor,
        reason,
        JSON.stringify(refs),
        decision.createdAt,
      );
    return decision;
  }

  private resumeState(runId: string): ProductionRunState {
    const pause = this.storage.db
      .prepare(
        `SELECT from_state FROM production_events WHERE run_id=?
      AND target='run' AND to_state='paused' ORDER BY rowid DESC LIMIT 1`,
      )
      .get(runId);
    return productionRunSchema.shape.state.parse(pause?.from_state);
  }

  private setRunState(
    run: ProductionRun,
    to: ProductionRunState,
    actor: 'person' | 'system',
    cause: string,
    usingPinnedScript = false,
  ): void {
    const resumeState = run.state === 'paused' ? this.resumeState(run.id) : undefined;
    const completion = to === 'completed' || to === 'completed_with_omissions';
    if (
      !canRunTransition(run.state, to, {
        usingPinnedScript,
        ...(resumeState ? { resumeState } : {}),
        ...(completion || to === 'editing' ? { items: this.items(run.id) } : {}),
        ...(completion ? { decisions: this.decisions(run.id) } : {}),
      })
    ) {
      throw new ProductionRunError('PRODUCTION_TRANSITION_REFUSED');
    }
    this.event({
      runId: run.id,
      target: 'run',
      itemId: null,
      jobId: null,
      actor,
      cause,
      from: run.state,
      to,
    });
    run.state = to;
  }

  private setItemState(
    item: ProductionItem,
    to: ProductionItem['state'],
    actor: 'person' | 'system',
    cause: string,
    decisions: ProductionDecision[] = [],
    inputDigests: string[] = [],
    takeId?: string | null,
  ): void {
    if (!canItemTransition(item, to, decisions))
      throw new ProductionRunError('PRODUCTION_TRANSITION_REFUSED');
    this.storage.db
      .prepare(
        'UPDATE production_items SET state=?, accepted_take_id=CASE WHEN ? THEN ? ELSE accepted_take_id END, revision=revision+1, updated_at=? WHERE id=?',
      )
      .run(to, takeId === undefined ? 0 : 1, takeId ?? null, this.storage.now(), item.id);
    this.event({
      runId: item.runId,
      target: 'item',
      itemId: item.id,
      jobId: null,
      actor,
      cause,
      from: item.state,
      to,
      inputDigests,
    });
  }

  private setJobState(
    runId: string,
    job: ProductionJob,
    to: ProductionJob['state'],
    actor: 'person' | 'system',
    cause: string,
  ): void {
    this.storage.db
      .prepare('UPDATE production_jobs SET state=?,updated_at=? WHERE id=?')
      .run(to, this.storage.now(), job.id);
    this.event({
      runId,
      target: 'job',
      itemId: job.itemId,
      jobId: job.id,
      actor,
      cause,
      from: job.state,
      to,
    });
  }

  private cancelUnsubmitted(runId: string, itemId?: string): void {
    for (const job of this.jobs(runId)) {
      if (!unsubmittedStates.has(job.state) || (itemId && job.itemId !== itemId)) continue;
      if (job.liveJobId && !this.storage.liveCreateUnattempted(job.liveJobId)) continue;
      this.setJobState(runId, job, 'cancelled', 'person', 'cancel_before_create');
    }
  }

  private finishEngineCancellations(runId: string): void {
    const jobs = this.storage.db
      .prepare(
        `SELECT j.id,j.live_job_id AS liveJobId,j.approved_max AS approvedMax
      FROM production_jobs j JOIN production_items i ON i.id=j.item_id JOIN jobs engine ON engine.id=j.live_job_id
      WHERE i.run_id=? AND j.state='cancelled' AND engine.cancel_requested=0
      AND engine.state IN ('queued','awaiting_approval','waiting_for_user','running')`,
      )
      .all(runId);
    for (const job of jobs) {
      const id = String(job.id);
      const liveJobId = String(job.liveJobId);
      const create = this.storage.liveCreateUnattempted(liveJobId) ? 'not_attempted' : 'uncertain';
      if (
        canRelease(
          { id, create, approvedMax: Number(job.approvedMax ?? 0) },
          { jobId: id, kind: 'cancel_before_create' },
        )
      ) {
        this.storage.cancelLiveJob(liveJobId, runId);
      }
    }
  }

  private event(
    input: Pick<
      ProductionEvent,
      | 'runId'
      | 'target'
      | 'itemId'
      | 'jobId'
      | 'actor'
      | 'cause'
      | 'from'
      | 'to'
      | 'outboundManifest'
    > & { inputDigests?: readonly string[] },
  ): void {
    this.storage.db
      .prepare(
        `INSERT INTO production_events
      (id,run_id,item_id,job_id,target,actor,cause,from_state,to_state,input_digests_json,outbound_manifest_json,created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        randomUUID(),
        input.runId,
        input.itemId,
        input.jobId,
        input.target,
        input.actor,
        input.cause,
        input.from,
        input.to,
        JSON.stringify(input.inputDigests ?? []),
        input.outboundManifest ? JSON.stringify(input.outboundManifest) : null,
        this.storage.now(),
      );
  }
}
