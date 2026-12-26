import {
  WorkflowRuntimeError,
  isWorkflowAiClaim,
  type WorkflowRuntimePort,
  type WorkflowLocalHostPort,
  type WorkflowClock,
  type WorkflowExecutionClaim,
  type WorkflowAiClaim,
  type WorkflowAiCutClaim,
  type WorkflowAiCutResult,
  type WorkflowAiInput,
  type WorkflowAiQcResult,
} from '../../contracts/src/workflow-runtime';
import { QCError, type QCProbePort } from '../../contracts/src/cinematic-qc';
import { EditorError } from '../../contracts/src/studio-editor';
import { validateWorkflowRunStart } from '../../domain/src/workflow-runtime';
import { editorSha256 } from '../../domain/src/editor-canonical';
import { StudioQCEvaluationService } from './qc-evaluation-service';
export class WorkflowRunService {
  private accepting = true;
  private aiQc?: (claim: WorkflowAiClaim, signal: AbortSignal) => Promise<WorkflowAiQcResult>;
  private aiCut?: (claim: WorkflowAiCutClaim, signal: AbortSignal) => Promise<WorkflowAiCutResult>;
  public constructor(
    private readonly repository: WorkflowRuntimePort,
    private readonly host: WorkflowLocalHostPort,
    private readonly probes: QCProbePort,
    private readonly clock: WorkflowClock,
  ) {}
  public stopAdmission() {
    this.accepting = false;
  }
  public configureAiQc(execute: NonNullable<WorkflowRunService['aiQc']>) {
    this.aiQc = execute;
  }
  public configureAiCut(execute: NonNullable<WorkflowRunService['aiCut']>) {
    this.aiCut = execute;
  }
  public startAi(input: WorkflowAiInput) {
    if (!this.accepting) throw new WorkflowRuntimeError('WORKFLOW_SHUTTING_DOWN');
    const configured = input.kind === 'ai_cut_proposal' ? this.aiCut : this.aiQc;
    if (!configured || !this.repository.startAi)
      throw new WorkflowRuntimeError('WORKFLOW_AI_QC_UNAVAILABLE');
    return this.repository.startAi(input);
  }
  public verifyAiDispatch(claim: WorkflowAiClaim | WorkflowAiCutClaim): void {
    this.repository.verifyPins(claim);
  }
  public async start(input: unknown) {
    if (!this.accepting) throw new WorkflowRuntimeError('WORKFLOW_SHUTTING_DOWN');
    const request = validateWorkflowRunStart(input);
    const replay = this.repository.replayStart(request);
    if (replay) return replay;
    // Byte/tool checks occur outside the SQLite write lock; mutable pins are re-read inside it.
    for (const item of request.executionInput.items) {
      let resolved = false;
      try {
        await this.host.resolveProbe(item);
        resolved = true;
      } finally {
        if (resolved) this.host.releaseProbe?.(item);
      }
    }
    if (!this.accepting) throw new WorkflowRuntimeError('WORKFLOW_SHUTTING_DOWN');
    return this.repository.start(request);
  }
  public get(runId: string) {
    return this.repository.get(runId);
  }
  public cancel(runId: string) {
    return this.repository.cancel(runId);
  }
  public async execute(claim: WorkflowExecutionClaim, signal: AbortSignal): Promise<void> {
    let prepared = false;
    try {
      this.repository.verifyPins(claim);
      if (isWorkflowAiClaim(claim)) {
        this.repository.checkpoint(claim, 'before_local_work');
        if (claim.kind === 'ai_cut_proposal') {
          if (!this.aiCut || !this.repository.publishAiCut)
            throw new WorkflowRuntimeError('WORKFLOW_AI_CUT_UNAVAILABLE');
          const result = await this.aiCut(claim, signal);
          if (!signal.aborted) this.repository.publishAiCut(claim, result);
        } else {
          if (!this.aiQc || !this.repository.publishAi)
            throw new WorkflowRuntimeError('WORKFLOW_AI_QC_UNAVAILABLE');
          const result = await this.aiQc(claim, signal);
          if (!signal.aborted) this.repository.publishAi(claim, result);
        }
        return;
      }
      const qc = new StudioQCEvaluationService({
        repository: this.repository.qcFor(claim),
        probes: this.probes,
      });
      if (claim.kind === 'technical_analysis') {
        this.repository.checkpoint(claim, 'before_local_work');
        const probe = await this.host.resolveProbe(claim.input, signal);
        prepared = true;
        const evaluation =
          this.repository.recoverQC(claim) ??
          (await qc.evaluatePass0({
            identity: claim.input.identity,
            intent: claim.input.intent,
            probe,
            workerId: claim.owner,
            leaseEpoch: claim.epoch,
            now: this.clock.now().toISOString(),
          }));
        if (signal.aborted) return;
        this.repository.publishQC(claim, evaluation);
      } else {
        const i = claim.input;
        await this.host.resolveProbe(i, signal);
        prepared = true;
        const evaluation = this.repository.analysisFor(claim);
        if (signal.aborted) return;
        if (!i.target || !i.clipId || !i.segmentTimebase || !i.requiredDuration)
          throw new WorkflowRuntimeError('WORKFLOW_PROPOSAL_INPUT_MISSING');
        this.repository.checkpoint(claim, 'before_proposal_commit');
        const result = qc.produceTechnicalTrimProposal(
          {
            requestId: claim.operationKey,
            targetSnapshot: i.target,
            sourceBindings: i.sourceBindings,
            profileDigest: i.identity.profileDigest,
            findingsRefs: [evaluation.report.attemptId],
            cancellation: {
              get cancelled() {
                return signal.aborted;
              },
            },
          },
          {
            report: evaluation.report,
            evidence: evaluation.evidence,
            clipId: i.clipId,
            segmentTimebase: i.segmentTimebase,
            requiredDuration: i.requiredDuration,
            profileId: claim.trimProfile.id,
            profileVersion: claim.trimProfile.version,
            createdAt: claim.createdAt,
          },
        );
        if (result.kind === 'proposal') {
          const body = {
            ...result.proposal,
            workflowRunId: claim.runId,
            workflowItemId: claim.itemId,
          };
          const unsigned = Object.fromEntries(
            Object.entries(body).filter(([key]) => key !== 'proposalDigest'),
          ) as Omit<typeof body, 'proposalDigest'>;
          this.repository.publishProposal(claim, {
            ...unsigned,
            proposalDigest: editorSha256(unsigned),
          });
        } else
          this.repository.publishOutcome(
            claim,
            result.kind,
            result.kind === 'insufficient'
              ? result.reason
              : (result.reasons[0] ?? 'WORKFLOW_PRODUCER_REFUSED'),
          );
      }
    } catch (e) {
      if (signal.aborted) return;
      const code =
        e instanceof WorkflowRuntimeError || e instanceof QCError || e instanceof EditorError
          ? e.code
          : 'WORKFLOW_LOCAL_FAILURE';
      if (['WORKFLOW_LEASE_FENCED', 'QC_LEASE_FENCED'].includes(code)) return;
      try {
        this.repository.fail(claim, code, code === 'WORKFLOW_LOCAL_TRANSIENT');
      } catch (fence) {
        if (!(fence instanceof WorkflowRuntimeError && fence.code === 'WORKFLOW_LEASE_FENCED'))
          throw fence;
      }
    } finally {
      if (prepared && !isWorkflowAiClaim(claim)) this.host.releaseProbe?.(claim.input);
    }
  }
}
