import { z } from 'zod';
import {
  editorDigest,
  editorId,
  editorInteger,
  editorRational,
  editorRevision,
  editorTicks,
  type EditorProbe,
  type EditorProposalSourceBinding,
} from './studio-editor';
import {
  productionScopeRefV1Schema,
  type ProductionAssetRefV1,
  type QCFeedbackEnvelopeV1,
} from './production-boundary';

export class QCError extends Error {
  public constructor(public readonly code: string) {
    super(code);
    this.name = 'QCError';
  }
}
export const QC_PROBE_DETECTORS = [
  'ebur128',
  'blackdetect',
  'freezedetect',
  'cropdetect',
  'silencedetect',
] as const;
const duration = z.number().finite().positive().max(7200);
const db = z.number().finite().min(-120).max(24);
export const qcTechnicalProbeConfigV1Schema = z
  .object({
    blackdetect: z
      .object({
        minDurationSec: duration,
        pictureBlackRatioTh: z.number().min(0).max(1),
        pixelBlackTh: z.number().min(0).max(1),
      })
      .strict(),
    freezedetect: z.object({ noiseToleranceDb: db.max(0), minDurationSec: duration }).strict(),
    silencedetect: z.object({ noiseFloorDb: db.max(0), minDurationSec: duration }).strict(),
    cropdetect: z
      .object({
        limit: z.number().finite().min(0).max(1),
        round: editorRevision.max(256),
        resetCount: editorInteger.max(1000000),
      })
      .strict(),
    ebur128: z
      .object({
        targetIntegratedLufs: db,
        truePeakCeilingDb: db,
        maxLoudnessRangeLu: z.number().finite().min(0).max(120),
      })
      .strict(),
  })
  .strict();
export type QCTechnicalProbeConfigV1 = z.infer<typeof qcTechnicalProbeConfigV1Schema>;
export const QC_SIGNAL_FINDING_KINDS = [
  'black_segment',
  'freeze_segment',
  'silence_segment',
  'crop_letterbox_mismatch',
  'loudness_out_of_bounds',
  'true_peak_clip',
  'pts_discontinuity',
] as const;
export const qcSignalFindingKindSchema = z.enum(QC_SIGNAL_FINDING_KINDS);
export type QCSignalFindingKind = z.infer<typeof qcSignalFindingKindSchema>;
const ordered = (v: { inPTS: string; outPTS: string }) => BigInt(v.outPTS) > BigInt(v.inPTS);
export const qcSignalFindingV1Schema = z
  .object({
    findingId: editorId,
    kind: qcSignalFindingKindSchema,
    detector: z.enum(QC_PROBE_DETECTORS),
    inPTS: editorTicks,
    outPTS: editorTicks,
    timebase: editorRational,
    severity: z.enum(['INFO', 'WARN', 'FAIL']),
    metrics: z.record(
      z.string(),
      z.union([z.number().finite(), z.string(), z.boolean(), z.null()]),
    ),
  })
  .strict()
  .refine(ordered, { path: ['outPTS'], message: 'QC_RANGE_INVALID' });
export type QCSignalFindingV1 = z.infer<typeof qcSignalFindingV1Schema>;
export const ebur128SummaryV1Schema = z
  .object({
    integratedLufs: z.number().finite().nullable(),
    loudnessRangeLu: z.number().finite().nullable(),
    truePeakDbtp: z.number().finite().nullable(),
    samplePeakDb: z.number().finite().nullable(),
  })
  .strict();
export type Ebur128SummaryV1 = z.infer<typeof ebur128SummaryV1Schema>;
export const qcTemporalRangeV1Schema = z
  .object({ sourceId: editorId, inPTS: editorTicks, outPTS: editorTicks, timebase: editorRational })
  .strict()
  .refine(ordered, { path: ['outPTS'], message: 'QC_RANGE_INVALID' });
export type QCTemporalRangeV1 = z.infer<typeof qcTemporalRangeV1Schema>;
export const qcSamplingWindowV1Schema = z
  .object({
    windowId: editorId,
    stage: z.enum(['coarse_sweep', 'anomaly_dense', 'seam_overlap']),
    inPTS: editorTicks,
    outPTS: editorTicks,
    timebase: editorRational,
    sampleCount: editorRevision.max(256),
    samplePTS: z.array(editorTicks).min(1).max(256),
    triggerFindingIds: z.array(editorId).max(32),
  })
  .strict()
  .refine(ordered, { path: ['outPTS'], message: 'QC_RANGE_INVALID' })
  .refine(
    (v) =>
      v.sampleCount === v.samplePTS.length &&
      v.samplePTS.every(
        (p, i) =>
          BigInt(p) >= BigInt(v.inPTS) &&
          BigInt(p) < BigInt(v.outPTS) &&
          (i === 0 || BigInt(p) > BigInt(v.samplePTS[i - 1] ?? v.inPTS)),
      ),
    { path: ['samplePTS'], message: 'QC_SAMPLES_INVALID' },
  );
export type QCSamplingWindowV1 = z.infer<typeof qcSamplingWindowV1Schema>;
export const adaptiveSamplingPlanV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    sourceId: editorId,
    clipRange: qcTemporalRangeV1Schema,
    maxDenseFramesPerWindow: editorRevision.max(256),
    seamOverlapMicroseconds: editorRevision,
    windows: z.array(qcSamplingWindowV1Schema).min(1).max(128),
    planDigest: editorDigest,
  })
  .strict()
  .refine(
    (v) =>
      v.sourceId === v.clipRange.sourceId &&
      v.seamOverlapMicroseconds >= 1000000 &&
      v.windows.every(
        (w) =>
          w.sampleCount <= (w.stage === 'coarse_sweep' ? 256 : v.maxDenseFramesPerWindow) &&
          BigInt(w.inPTS) >= BigInt(v.clipRange.inPTS) &&
          BigInt(w.outPTS) <= BigInt(v.clipRange.outPTS) &&
          w.timebase.num === v.clipRange.timebase.num &&
          w.timebase.den === v.clipRange.timebase.den,
      ),
    { message: 'QC_PLAN_INVALID' },
  );
export type AdaptiveSamplingPlanV1 = z.infer<typeof adaptiveSamplingPlanV1Schema>;
export const qcCoverageReportV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    clipRange: qcTemporalRangeV1Schema,
    inspected: z.array(qcTemporalRangeV1Schema).max(512),
    unknown: z.array(qcTemporalRangeV1Schema).max(512),
    coverageRatio: z.number().finite().min(0).max(1),
    coverageComplete: z.boolean(),
  })
  .strict()
  .refine((v) => !v.coverageComplete || (v.unknown.length === 0 && v.coverageRatio === 1), {
    path: ['coverageComplete'],
    message: 'QC_INCOMPLETE_COVERAGE',
  });
export type QCCoverageReportV1 = z.infer<typeof qcCoverageReportV1Schema>;
export const qcAnalysisIdentityV1Schema = z
  .object({
    identityId: editorId,
    workspaceId: editorId,
    sourceId: editorId,
    assetId: editorId,
    assetSha256: editorDigest,
    probeDigest: editorDigest,
    scope: productionScopeRefV1Schema,
    intentSnapshotDigest: editorDigest,
    evaluationScope: z.enum(['shot_clip', 'scene_cut_window']),
    profileId: editorId,
    profileVersion: editorRevision,
    profileDigest: editorDigest,
    toolDigest: editorDigest,
    identityDigest: editorDigest,
  })
  .strict();
export type QCAnalysisIdentityV1 = z.infer<typeof qcAnalysisIdentityV1Schema>;
export const qcAttemptStateSchema = z.enum([
  'queued',
  'running',
  'completed',
  'failed_retryable',
  'failed_permanent',
  'fenced_out',
  'invalidated',
]);
export type QCAttemptState = z.infer<typeof qcAttemptStateSchema>;
export const qcEvidenceArtifactV1Schema = z
  .object({
    evidenceId: editorId,
    assetId: editorId,
    sha256: editorDigest,
    sizeBytes: editorRevision,
    sourceRange: qcTemporalRangeV1Schema.optional(),
    framePTS: editorTicks.optional(),
    findingId: editorId.optional(),
    coverage: z.enum(['frame', 'range', 'full_motion']),
    detectorName: editorId,
    detectorVersion: editorRevision,
  })
  .strict();
export type QCEvidenceArtifactV1 = z.infer<typeof qcEvidenceArtifactV1Schema>;
export const qcPass0ReportV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    attemptId: editorId,
    identityDigest: editorDigest,
    profileDigest: editorDigest,
    toolDigest: editorDigest,
    assetSha256: editorDigest,
    ebur128: ebur128SummaryV1Schema.nullable(),
    cropBox: z
      .object({ width: editorInteger, height: editorInteger, x: editorInteger, y: editorInteger })
      .strict()
      .nullable(),
    findings: z.array(qcSignalFindingV1Schema).max(512),
    samplingPlan: adaptiveSamplingPlanV1Schema,
    coverage: qcCoverageReportV1Schema,
    technicalOutcome: z.enum([
      'TECHNICAL_PASS',
      'TECHNICAL_WARN',
      'TECHNICAL_FAIL',
      'INSUFFICIENT_EVIDENCE',
    ]),
    reportDigest: editorDigest,
  })
  .strict()
  .refine(
    (v) =>
      v.coverage.coverageComplete ||
      ['TECHNICAL_FAIL', 'INSUFFICIENT_EVIDENCE'].includes(v.technicalOutcome),
    { path: ['technicalOutcome'], message: 'QC_INCOMPLETE_COVERAGE' },
  );
export type QCPass0ReportV1 = z.infer<typeof qcPass0ReportV1Schema>;
export const qcDatasetPartitionSchema = z.enum([
  'dev_scene01',
  'provisional_val_scene02_04',
  'sealed_holdout',
]);
export type QCDatasetPartition = z.infer<typeof qcDatasetPartitionSchema>;

export const QC_SIGNAL_DETECTOR_VERSION = 2;

/** Internal application ports, never transport payloads. Paths originate at the managed asset host. */
export type QCProbeRequest = {
  directory: string;
  absoluteMediaPath: string;
  managedRoot: string;
  asset: ProductionAssetRefV1;
  clipRange: QCTemporalRangeV1;
  config: QCTechnicalProbeConfigV1;
  expectedToolDigest: string;
  expectedWidth: number;
  expectedHeight: number;
  hasVideo: boolean;
  hasAudio: boolean;
  /** Replaced by the persisted probe at the application boundary. Required by the adapter. */
  sourceProbe?: EditorProbe;
  sourceDurationTicks?: string;
  signal?: AbortSignal;
};
export type QCProbeResult = {
  findings: QCSignalFindingV1[];
  ebur128: Ebur128SummaryV1 | null;
  cropBox: QCPass0ReportV1['cropBox'];
  inspected: QCTemporalRangeV1[];
  evidence: QCEvidenceArtifactV1[];
  isSimulatedFixture: boolean;
};
export interface QCProbePort {
  probe(request: QCProbeRequest): Promise<QCProbeResult>;
}
export type QCEvaluation = {
  report: QCPass0ReportV1;
  envelope: QCFeedbackEnvelopeV1;
  evidence: QCEvidenceArtifactV1[];
};
export type QCAttempt = {
  attemptId: string;
  identityId: string;
  attemptOrdinal: number;
  workerId: string;
  leaseEpoch: number;
};
export interface QCRepositoryPort {
  getVerifiedSegmentTimebase(binding: EditorProposalSourceBinding): { num: number; den: number };
  getVerifiedSourceProbe(identity: QCAnalysisIdentityV1): EditorProbe;
  registerIdentity(identity: QCAnalysisIdentityV1, now: string): QCAnalysisIdentityV1;
  findValidCachedEvaluation(identity: QCAnalysisIdentityV1): QCEvaluation | null;
  startAttempt(input: {
    identityId: string;
    workerId: string;
    leaseEpoch: number;
    now: string;
  }): QCAttempt;
  markAttemptFailedRetryable(input: {
    attemptId: string;
    leaseEpoch: number;
    now: string;
    safeErrorCode: string;
  }): void;
  completePass0Attempt(
    input: QCEvaluation & {
      attemptId: string;
      leaseEpoch: number;
      now: string;
      isSimulatedFixture: boolean;
    },
  ): void;
  invalidateBySource(sourceId: string): void;
}
