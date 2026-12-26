import {
  QCError,
  qcEvidenceArtifactV1Schema,
  type QCAnalysisIdentityV1,
  type QCEvaluation,
  type QCProbePort,
  type QCProbeRequest,
  type QCRepositoryPort,
  type QCPass0ReportV1,
} from '../../contracts/src/cinematic-qc';
import type {
  ShotIntentSnapshotRefV1,
  QCRepairActionRefV1,
} from '../../contracts/src/production-boundary';
import type {
  EditProposalProducerRequestV1,
  EditProposalProducerResultV1,
} from '../../contracts/src/studio-editor';
import { canonicalEditorJson } from '../../domain/src/editor-canonical';
import {
  computeQCProfileDigest,
  validateQCAnalysisIdentity,
  computeQCPass0ReportDigest,
  planAdaptiveTemporalSampling,
  computeQCCoverageReport,
  deriveTechnicalOutcome,
  buildPass0QCFeedbackEnvelope,
  buildTechnicalTrimRepairActionRef,
  TechnicalTrimProposalProducer,
  validateQCPass0Report,
  validateQCProbeSource,
  hasQCRequiredSummaries,
  qcEvidenceCoversRange,
} from '../../domain/src/cinematic-qc';
import {
  validateProductionScopeRef,
  validateProductionAssetRef,
  validateShotIntentSnapshotRef,
} from '../../domain/src/production-boundary';

export type QCEvaluationRequest = {
  identity: QCAnalysisIdentityV1;
  intent: ShotIntentSnapshotRefV1;
  probe: QCProbeRequest;
  workerId: string;
  leaseEpoch: number;
  now: string;
  maxDenseFramesPerWindow?: number;
  coarseSamplesTarget?: number;
  budgetMaxWindows?: number;
};
export class StudioQCEvaluationService {
  public constructor(
    private readonly options: { repository: QCRepositoryPort; probes: QCProbePort },
  ) {}
  public async evaluatePass0(
    request: QCEvaluationRequest,
  ): Promise<QCEvaluation & { cached: boolean }> {
    const id = validateQCAnalysisIdentity(request.identity),
      scope = validateProductionScopeRef(id.scope),
      asset = validateProductionAssetRef(request.probe.asset),
      intent = validateShotIntentSnapshotRef(request.intent);
    const intentScope = intent.scope;
    const sceneCompatible =
      id.evaluationScope === 'scene_cut_window' &&
      intentScope.workspaceId === scope.workspaceId &&
      intentScope.projectId === scope.projectId &&
      intentScope.contentId === scope.contentId &&
      intentScope.sceneOrder === scope.sceneOrder &&
      intentScope.contentRevision === scope.contentRevision &&
      intentScope.scriptRevision === scope.scriptRevision;
    if (
      (!sceneCompatible && canonicalEditorJson(scope) !== canonicalEditorJson(intentScope)) ||
      intent.intentDigest !== id.intentSnapshotDigest ||
      asset.assetId !== id.assetId ||
      asset.sha256 !== id.assetSha256 ||
      asset.probeDigest !== id.probeDigest ||
      computeQCProfileDigest(request.probe.config) !== id.profileDigest ||
      request.probe.expectedToolDigest !== id.toolDigest ||
      request.probe.clipRange.sourceId !== id.sourceId
    )
      throw new QCError('QC_IDENTITY_MISMATCH');
    // Reject an explicitly unsupported caller probe before durable identity/attempt writes.
    // A supported caller document still must match the independently pinned repository probe.
    if (request.probe.sourceProbe) validateQCProbeSource(request.probe, request.probe.sourceProbe);
    const sourceProbe = this.options.repository.getVerifiedSourceProbe(id);
    validateQCProbeSource(request.probe, sourceProbe);
    const identity = this.options.repository.registerIdentity(id, request.now);
    const cached = this.options.repository.findValidCachedEvaluation(identity);
    // Migration 040's cache key describes the full source evaluation. Never reuse another range.
    if (
      cached &&
      (!cached.report.coverage.coverageComplete ||
        hasQCRequiredSummaries(cached.report, sourceProbe)) &&
      cached.evidence.some((e) => qcEvidenceCoversRange(e, request.probe.clipRange, asset)) &&
      canonicalEditorJson(cached.report.coverage.clipRange) ===
        canonicalEditorJson(request.probe.clipRange)
    )
      return { ...cached, cached: true };
    const attempt = this.options.repository.startAttempt({
      identityId: identity.identityId,
      workerId: request.workerId,
      leaseEpoch: request.leaseEpoch,
      now: request.now,
    });
    try {
      const result = await this.options.probes.probe({ ...request.probe, sourceProbe });
      const evidence = qcEvidenceArtifactV1Schema.array().min(1).max(512).parse(result.evidence);
      const proven =
        hasQCRequiredSummaries(
          {
            ...result,
            coverage: { clipRange: request.probe.clipRange } as QCPass0ReportV1['coverage'],
          },
          sourceProbe,
        ) &&
        evidence.some(
          (e) =>
            e.coverage === 'full_motion' &&
            qcEvidenceCoversRange(e, request.probe.clipRange, asset),
        );
      const samplingPlan = planAdaptiveTemporalSampling({
        clipRange: request.probe.clipRange,
        findings: result.findings,
        maxDenseFramesPerWindow: request.maxDenseFramesPerWindow ?? 64,
        coarseSamplesTarget: request.coarseSamplesTarget ?? 16,
        budgetMaxWindows: request.budgetMaxWindows ?? 128,
        fps: { num: intent.fps, den: 1 },
      });
      // Planning alone is not observation: intersect scheduled dense ranges with actual probe coverage.
      const inspected = samplingPlan.windows
        .filter((w) => w.stage !== 'coarse_sweep')
        .flatMap((w) =>
          (proven ? result.inspected : []).flatMap((r) => {
            if (
              r.sourceId !== samplingPlan.sourceId ||
              canonicalEditorJson(r.timebase) !== canonicalEditorJson(w.timebase)
            )
              throw new QCError('QC_RANGE_MISMATCH');
            const a = BigInt(w.inPTS) > BigInt(r.inPTS) ? w.inPTS : r.inPTS,
              b = BigInt(w.outPTS) < BigInt(r.outPTS) ? w.outPTS : r.outPTS;
            return BigInt(b) > BigInt(a) ? [{ ...r, inPTS: a, outPTS: b }] : [];
          }),
        );
      const coverage = computeQCCoverageReport(request.probe.clipRange, inspected);
      const body = {
        schemaVersion: 1 as const,
        attemptId: attempt.attemptId,
        identityDigest: identity.identityDigest,
        profileDigest: identity.profileDigest,
        toolDigest: identity.toolDigest,
        assetSha256: identity.assetSha256,
        ebur128: result.ebur128,
        cropBox: result.cropBox,
        findings: result.findings,
        samplingPlan,
        coverage,
        technicalOutcome: deriveTechnicalOutcome(result.findings, coverage),
      };
      const report = validateQCPass0Report({
        ...body,
        reportDigest: computeQCPass0ReportDigest(body),
      });
      const actions: QCRepairActionRefV1[] = report.findings
        .filter(
          (f) =>
            ['black_segment', 'freeze_segment', 'silence_segment'].includes(f.kind) &&
            (f.inPTS === coverage.clipRange.inPTS || f.outPTS === coverage.clipRange.outPTS),
        )
        .slice(0, 16)
        .map((f, i) =>
          buildTechnicalTrimRepairActionRef(
            `qcr_${attempt.attemptId}_${String(i)}`,
            { inPTS: f.inPTS, outPTS: f.outPTS },
            [f.kind],
            f.timebase,
          ),
        );
      const envelope = buildPass0QCFeedbackEnvelope(identity, report, actions, request.now, asset);
      const evaluation = { report, envelope, evidence };
      this.options.repository.completePass0Attempt({
        ...evaluation,
        attemptId: attempt.attemptId,
        leaseEpoch: attempt.leaseEpoch,
        now: request.now,
        isSimulatedFixture: result.isSimulatedFixture,
      });
      return { ...evaluation, cached: false };
    } catch (error) {
      const code = error instanceof QCError ? error.code : 'QC_PROBE_FAILED';
      if (code !== 'QC_LEASE_FENCED')
        this.options.repository.markAttemptFailedRetryable({
          attemptId: attempt.attemptId,
          leaseEpoch: attempt.leaseEpoch,
          now: request.now,
          safeErrorCode: code,
        });
      throw error;
    }
  }
  public produceTechnicalTrimProposal(
    request: EditProposalProducerRequestV1,
    input: ConstructorParameters<typeof TechnicalTrimProposalProducer>[0],
  ): EditProposalProducerResultV1 {
    const clip = request.targetSnapshot.document.clips.find((c) => c.id === input.clipId);
    const binding = request.sourceBindings.find(
      (b) =>
        b.segmentId === clip?.segmentId &&
        b.segmentRevision === clip?.segmentRevision &&
        b.sourceId === input.report.coverage.clipRange.sourceId,
    );
    if (!binding) return { kind: 'failed', reasons: ['QC_TARGET_MISMATCH'] };
    try {
      if (
        canonicalEditorJson(this.options.repository.getVerifiedSegmentTimebase(binding)) !==
        canonicalEditorJson(input.segmentTimebase)
      )
        return { kind: 'failed', reasons: ['QC_TARGET_MISMATCH'] };
    } catch (error) {
      if (error instanceof QCError && error.code === 'QC_TARGET_MISMATCH')
        return { kind: 'failed', reasons: ['QC_TARGET_MISMATCH'] };
      throw error;
    }
    return new TechnicalTrimProposalProducer(input).produce(request);
  }
}
