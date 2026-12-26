import { linkedGroupAlignment } from './editor-linked-group';
import {
  QCError,
  QC_SIGNAL_DETECTOR_VERSION,
  type QCProbeRequest,
  qcTechnicalProbeConfigV1Schema,
  qcAnalysisIdentityV1Schema,
  qcPass0ReportV1Schema,
  qcSignalFindingV1Schema,
  qcTemporalRangeV1Schema,
  adaptiveSamplingPlanV1Schema,
  qcCoverageReportV1Schema,
  qcEvidenceArtifactV1Schema,
  type QCTechnicalProbeConfigV1,
  type QCAnalysisIdentityV1,
  type QCPass0ReportV1,
  type QCSignalFindingV1,
  type QCTemporalRangeV1,
  type AdaptiveSamplingPlanV1,
  type QCCoverageReportV1,
  type Ebur128SummaryV1,
  type QCDatasetPartition,
  type QCEvidenceArtifactV1,
} from '../../contracts/src/cinematic-qc';
import type {
  ProductionAssetRefV1,
  QCRepairActionRefV1,
  QCFeedbackEnvelopeV1,
} from '../../contracts/src/production-boundary';
import type {
  EditProposalProducerV1,
  EditProposalProducerRequestV1,
  EditProposalProducerResultV1,
  EditProposalV1,
  EditorProbe,
} from '../../contracts/src/studio-editor';
import {
  editorProbeSchema,
  editorRational,
  editorRevision,
} from '../../contracts/src/studio-editor';
import { canonicalEditorJson, editorSha256 } from './editor-canonical';
import { validateEditProposal } from './editor-proposals';
import { validateEditorProbe, convertEditorTicks, editorFrame, editorTime } from './editor';
import {
  validateProductionScopeRef,
  validateProductionAssetRef,
  qcFeedbackEnvelopeDigest,
  validateQCFeedbackEnvelope,
  qcRepairActionRefDigest,
  validateQCRepairActionRef,
} from './production-boundary';

function without(value: object, key: string) {
  return Object.fromEntries(Object.entries(value).filter(([k]) => k !== key));
}
export const computeQCProfileDigest = (config: QCTechnicalProbeConfigV1): string =>
  editorSha256(qcTechnicalProbeConfigV1Schema.parse(config));
export const computeQCAnalysisIdentityDigest = (
  identity: Omit<QCAnalysisIdentityV1, 'identityDigest'> | QCAnalysisIdentityV1,
): string => editorSha256(without(identity, 'identityDigest'));
export const computeQCPass0ReportDigest = (
  report: Omit<QCPass0ReportV1, 'reportDigest'> | QCPass0ReportV1,
): string => editorSha256(without(report, 'reportDigest'));
function same(a: unknown, b: unknown) {
  return canonicalEditorJson(a) === canonicalEditorJson(b);
}
export function validateQCAnalysisIdentity(value: unknown): QCAnalysisIdentityV1 {
  const v = qcAnalysisIdentityV1Schema.parse(value);
  validateProductionScopeRef(v.scope);
  if (
    v.workspaceId !== v.scope.workspaceId ||
    (v.scope.takeAssetId !== null && v.scope.takeAssetId !== v.assetId) ||
    (v.evaluationScope === 'shot_clip'
      ? !['shot', 'take'].includes(v.scope.scopeKind)
      : v.scope.scopeKind !== 'scene')
  )
    throw new QCError('QC_SCOPE_MISMATCH');
  if (v.identityDigest !== computeQCAnalysisIdentityDigest(v))
    throw new QCError('QC_DIGEST_MISMATCH');
  return v;
}

type Timebase = { num: number; den: number };
export const QC_CANONICAL_MICROSECOND_TIMEBASE = { num: 1, den: 1_000_000 } as const;
export const QC_MAX_TICKS = (1n << 63n) - 1n;
function qcTimebase(tb: Timebase): Timebase {
  if (![tb.num, tb.den].every((v) => Number.isSafeInteger(v) && v > 0))
    throw new QCError('QC_TIMEBASE_INVALID');
  return tb;
}
function qcTicks(value: string): bigint {
  if (!/^(0|[1-9][0-9]*)$/u.test(value)) throw new QCError('QC_RANGE_INVALID');
  const n = BigInt(value);
  if (n > QC_MAX_TICKS) throw new QCError('QC_TIME_OVERFLOW');
  return n;
}
function convertQCTicks(value: string, source: Timebase, target: Timebase, ceil = false): bigint {
  qcTimebase(source);
  qcTimebase(target);
  const n = qcTicks(value) * BigInt(source.num) * BigInt(target.den),
    d = BigInt(source.den) * BigInt(target.num);
  const ticks = (n + (ceil ? d - 1n : 0n)) / d;
  if (ticks > QC_MAX_TICKS) throw new QCError('QC_TIME_OVERFLOW');
  return ticks;
}
export function normalizeQCFaultRangeToMicroseconds(
  range: { inPTS: string; outPTS: string },
  timebase: Timebase,
): { inPTS: string; outPTS: string } {
  qcTimebase(timebase);
  const a = qcTicks(range.inPTS),
    b = qcTicks(range.outPTS);
  if (b <= a) throw new QCError('QC_RANGE_INVALID');
  const start = convertQCTicks(range.inPTS, timebase, QC_CANONICAL_MICROSECOND_TIMEBASE),
    end = convertQCTicks(range.outPTS, timebase, QC_CANONICAL_MICROSECOND_TIMEBASE, true);
  if (end <= start) throw new QCError('QC_RANGE_INVALID');
  return { inPTS: String(start), outPTS: String(end) };
}
/** Validate every request against the pinned source before cache lookup or process execution. */
export function validateQCProbeSource(input: QCProbeRequest, value: EditorProbe) {
  try {
    const probe = editorProbeSchema.parse(value);
    validateEditorProbe(probe);
    const range = qcTemporalRangeV1Schema.parse(input.clipRange);
    const a = qcTicks(range.inPTS),
      b = qcTicks(range.outPTS);
    const video = probe.streams.find((s) => s.kind === 'video'),
      audio = probe.streams.find((s) => s.kind === 'audio');
    const primary = video ?? audio;
    if (
      !primary ||
      probe.status !== 'supported' ||
      probe.resultDigest !== input.asset.probeDigest ||
      input.hasVideo !== Boolean(video) ||
      input.hasAudio !== Boolean(audio) ||
      !same(range.timebase, primary.timebase) ||
      b <= a
    )
      throw new QCError('QC_SOURCE_PROBE_MISMATCH');
    if (video && (video.width !== input.expectedWidth || video.height !== input.expectedHeight))
      throw new QCError('QC_SOURCE_PROBE_MISMATCH');
    for (const stream of [video, audio]) {
      if (!stream) continue;
      if (
        stream.durationEvidence === 'unknown' ||
        stream.endPTS === null ||
        stream.originPTS === null
      )
        throw new QCError('QC_SOURCE_PROBE_MISMATCH');
      const start = convertEditorTicks(range.inPTS, range.timebase, stream.timebase),
        end = convertEditorTicks(range.outPTS, range.timebase, stream.timebase);
      if (BigInt(start) < 0n || BigInt(end) > BigInt(stream.endPTS))
        throw new QCError('QC_RANGE_OUT_OF_BOUNDS');
    }
    if (input.sourceDurationTicks !== undefined && b > qcTicks(input.sourceDurationTicks))
      throw new QCError('QC_RANGE_OUT_OF_BOUNDS');
    return { probe, video, audio };
  } catch (error) {
    if (error instanceof QCError) throw error;
    throw new QCError('QC_SOURCE_PROBE_MISMATCH');
  }
}
export function hasQCRequiredSummaries(
  report: Pick<QCPass0ReportV1, 'cropBox' | 'ebur128'> &
    Partial<Pick<QCPass0ReportV1, 'findings' | 'coverage'>>,
  probe: EditorProbe,
): boolean {
  const range = report.coverage?.clipRange;
  const cropAvailable =
    report.cropBox !== null && report.cropBox.width > 0 && report.cropBox.height > 0;
  const fullBlack =
    report.cropBox === null &&
    range !== undefined &&
    report.findings?.some(
      (f) =>
        f.kind === 'black_segment' &&
        f.metrics.cropGeometryUnavailable === true &&
        BigInt(f.inPTS) <= BigInt(range.inPTS) &&
        BigInt(f.outPTS) >= BigInt(range.outPTS),
    );
  return (
    (!probe.streams.some((s) => s.kind === 'video') || cropAvailable || Boolean(fullBlack)) &&
    (!probe.streams.some((s) => s.kind === 'audio') ||
      (typeof report.ebur128?.integratedLufs === 'number' &&
        typeof report.ebur128.loudnessRangeLu === 'number' &&
        typeof report.ebur128.truePeakDbtp === 'number'))
  );
}
export function qcEvidenceCoversRange(
  evidence: QCEvidenceArtifactV1,
  range: QCTemporalRangeV1,
  asset: Pick<ProductionAssetRefV1, 'assetId' | 'sha256' | 'sizeBytes'>,
): boolean {
  const r = evidence.sourceRange;
  if (
    !r ||
    evidence.detectorName !== 'ffmpeg_signal_v1' ||
    evidence.detectorVersion !== QC_SIGNAL_DETECTOR_VERSION ||
    evidence.assetId !== asset.assetId ||
    evidence.sha256 !== asset.sha256 ||
    evidence.sizeBytes !== asset.sizeBytes ||
    r.sourceId !== range.sourceId ||
    evidence.coverage === 'frame'
  )
    return false;
  return (
    BigInt(r.inPTS) * BigInt(r.timebase.num) * BigInt(range.timebase.den) <=
      BigInt(range.inPTS) * BigInt(range.timebase.num) * BigInt(r.timebase.den) &&
    BigInt(r.outPTS) * BigInt(r.timebase.num) * BigInt(range.timebase.den) >=
      BigInt(range.outPTS) * BigInt(range.timebase.num) * BigInt(r.timebase.den)
  );
}
function capture(values: readonly string[], index: number): string {
  const value = values[index];
  if (value === undefined) throw new QCError('QC_PARSE_INVALID');
  return value;
}
const numeric = '(-?\\d+(?:\\.\\d+)?(?:[eE][+-]?\\d+)?)';
/** Exact decimal rational conversion; conservative half-open bounds, never Number(seconds). */
export function qcSecondsToTicks(seconds: string, timebase: Timebase, ceil = false): bigint {
  editorRational.parse(timebase);
  const m = /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/u.exec(seconds);
  if (!m) throw new QCError('QC_TIME_INVALID');
  const fraction = m[3] ?? '',
    exponent = Number(m[4] ?? 0);
  if (Math.abs(exponent) > 30 || seconds.length > 80) throw new QCError('QC_TIME_INVALID');
  let n = BigInt(capture(m, 2) + fraction) * BigInt(timebase.den),
    d = 10n ** BigInt(fraction.length) * BigInt(timebase.num);
  if (exponent >= 0) n *= 10n ** BigInt(exponent);
  else d *= 10n ** BigInt(-exponent);
  if (m[1] === '-') return 0n;
  return (n + (ceil ? d - 1n : 0n)) / d;
}
/** Compare FFmpeg decimal serialization with exact rational media time, never whole-tick tolerance. */
export function matchesSerializedTick(
  secondsText: string,
  targetTick: bigint,
  timebase: Timebase,
): boolean {
  qcTimebase(timebase);
  const m = /^(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/iu.exec(secondsText);
  if (!m || secondsText.length > 80 || targetTick < 0n) return false;
  const fraction = m[2] ?? '';
  const exponent = Number(m[3] ?? 0);
  if (!Number.isSafeInteger(exponent) || Math.abs(exponent) > 30) return false;
  let sNum = BigInt((m[1] ?? '0') + fraction),
    sDen = 10n ** BigInt(fraction.length);
  if (exponent >= 0) sNum *= 10n ** BigInt(exponent);
  else sDen *= 10n ** BigInt(-exponent);
  const den = BigInt(timebase.den),
    num = BigInt(timebase.num);
  const delta = sNum * den - targetTick * num * sDen;
  const scale = den * sDen,
    target = targetTick * num * sDen;
  return (delta < 0n ? -delta : delta) * 500_000n <= (scale > target ? scale : target);
}
function finding(
  kind: QCSignalFindingV1['kind'],
  detector: QCSignalFindingV1['detector'],
  start: bigint,
  end: bigint,
  timebase: Timebase,
  metrics: QCSignalFindingV1['metrics'] = {},
  severity: QCSignalFindingV1['severity'] = 'WARN',
): QCSignalFindingV1 | null {
  if (end <= start) return null;
  const body = {
    kind,
    detector,
    inPTS: String(start),
    outPTS: String(end),
    timebase,
    severity,
    metrics,
  };
  return qcSignalFindingV1Schema.parse({ findingId: `qcf_${editorSha256(body)}`, ...body });
}
function uniqueFindings(items: (QCSignalFindingV1 | null)[]) {
  return [
    ...new Map(
      items.filter((v): v is QCSignalFindingV1 => v !== null).map((v) => [v.findingId, v]),
    ).values(),
  ];
}
export function parseBlackdetectOutput(text: string, tb: Timebase): QCSignalFindingV1[] {
  const re = new RegExp(
    `black_start:${numeric}\\s+black_end:${numeric}\\s+black_duration:${numeric}`,
    'gu',
  );
  return uniqueFindings(
    [...text.matchAll(re)].map((m) =>
      finding(
        'black_segment',
        'blackdetect',
        qcSecondsToTicks(capture(m, 1), tb),
        qcSecondsToTicks(capture(m, 2), tb, true),
        tb,
      ),
    ),
  );
}
function paired(
  text: string,
  tb: Timebase,
  prefix: string,
  kind: QCSignalFindingV1['kind'],
  detector: QCSignalFindingV1['detector'],
) {
  const re = new RegExp(`${prefix}(start|end|duration)\\s*[:=]\\s*${numeric}`, 'gu');
  let start: bigint | null = null;
  const result: (QCSignalFindingV1 | null)[] = [];
  for (const m of text.matchAll(re)) {
    if (m[1] === 'start') start = qcSecondsToTicks(capture(m, 2), tb);
    if (m[1] === 'end' && start !== null) {
      result.push(finding(kind, detector, start, qcSecondsToTicks(capture(m, 2), tb, true), tb));
      start = null;
    }
  }
  return uniqueFindings(result);
}
export const parseFreezedetectOutput = (text: string, tb: Timebase): QCSignalFindingV1[] =>
  paired(text, tb, '(?:lavfi\\.)?freezedetect\\.freeze_', 'freeze_segment', 'freezedetect');
export const parseSilencedetectOutput = (text: string, tb: Timebase): QCSignalFindingV1[] =>
  paired(text, tb, 'silence_', 'silence_segment', 'silencedetect');
export function parseCropdetectOutput(
  text: string,
  expectedWidth: number,
  expectedHeight: number,
  tb: Timebase,
  durationTicks: string,
) {
  const counts = new Map<string, number>();
  for (const m of text.matchAll(/\bcrop=(\d+):(\d+):(\d+):(\d+)/gu)) {
    if (Number(m[1]) <= 0 || Number(m[2]) <= 0) continue;
    const key = m.slice(1).join(':');
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const key = [...counts].sort(
    (a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0),
  )[0]?.[0];
  const nums = key?.split(':').map(Number);
  const cropBox = nums
    ? { width: nums[0] ?? 0, height: nums[1] ?? 0, x: nums[2] ?? 0, y: nums[3] ?? 0 }
    : null;
  const mismatch =
    cropBox && (cropBox.width < expectedWidth - 2 || cropBox.height < expectedHeight - 2);
  return {
    cropBox,
    degenerate: cropBox === null && /\bcrop=-?\d+:-?\d+:\d+:\d+/u.test(text),
    findings: mismatch
      ? uniqueFindings([
          finding('crop_letterbox_mismatch', 'cropdetect', 0n, BigInt(durationTicks), tb, cropBox),
        ])
      : [],
  };
}
export function parseEbur128Output(
  text: string,
  config: QCTechnicalProbeConfigV1['ebur128'],
  tb: Timebase,
  durationTicks: string,
): { summary: Ebur128SummaryV1; findings: QCSignalFindingV1[] } {
  const summaryText = text.slice(text.lastIndexOf('Summary:'));
  const value = (re: RegExp, input = summaryText): number | null => {
    const matches = [...input.matchAll(re)];
    const raw = matches.at(-1)?.[1];
    const n = raw === undefined ? NaN : Number(raw);
    return Number.isFinite(n) ? n : null;
  };
  const peak =
    value(/True peak:\s*Peak:\s*(-?[\d.]+)\s*dBFS/gu) ?? value(/FTPK:\s*(-?[\d.]+)/gu, text);
  const summary: Ebur128SummaryV1 = {
    integratedLufs: value(/\bI:\s*(-?[\d.]+)\s*LUFS/gu),
    loudnessRangeLu: value(/\bLRA:\s*(-?[\d.]+)\s*LU/gu),
    truePeakDbtp: peak,
    samplePeakDb: value(/Sample peak:\s*Peak:\s*(-?[\d.]+)\s*dBFS/gu),
  };
  const findings: (QCSignalFindingV1 | null)[] = [];
  if (
    (summary.integratedLufs !== null &&
      Math.abs(summary.integratedLufs - config.targetIntegratedLufs) > 1) ||
    (summary.loudnessRangeLu !== null && summary.loudnessRangeLu > config.maxLoudnessRangeLu)
  )
    findings.push(
      finding('loudness_out_of_bounds', 'ebur128', 0n, BigInt(durationTicks), tb, { ...summary }),
    );
  if (peak !== null && peak > config.truePeakCeilingDb)
    findings.push(
      finding(
        'true_peak_clip',
        'ebur128',
        0n,
        BigInt(durationTicks),
        tb,
        { truePeakDbtp: peak },
        'FAIL',
      ),
    );
  return { summary, findings: uniqueFindings(findings) };
}

function bounds(r: QCTemporalRangeV1, start: bigint, end: bigint): QCTemporalRangeV1 {
  return { ...r, inPTS: String(start), outPTS: String(end) };
}
const min = (a: bigint, b: bigint) => (a < b ? a : b);
const max = (a: bigint, b: bigint) => (a > b ? a : b);
export function computeQCCoverageReport(
  clipRange: QCTemporalRangeV1,
  inspected: QCTemporalRangeV1[],
): QCCoverageReportV1 {
  const r = qcTemporalRangeV1Schema.parse(clipRange),
    lo = BigInt(r.inPTS),
    hi = BigInt(r.outPTS);
  const intervals = inspected
    .map((raw) => {
      const v = qcTemporalRangeV1Schema.parse(raw);
      if (v.sourceId !== r.sourceId || !same(v.timebase, r.timebase))
        throw new QCError('QC_RANGE_MISMATCH');
      return [max(lo, BigInt(v.inPTS)), min(hi, BigInt(v.outPTS))] as const;
    })
    .filter(([a, b]) => b > a)
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const merged: QCTemporalRangeV1[] = [],
    unknown: QCTemporalRangeV1[] = [];
  for (const [a, b] of intervals) {
    const last = merged.at(-1);
    if (last && a <= BigInt(last.outPTS)) last.outPTS = String(max(b, BigInt(last.outPTS)));
    else merged.push(bounds(r, a, b));
  }
  let cursor = lo,
    total = 0n;
  for (const v of merged) {
    const a = BigInt(v.inPTS),
      b = BigInt(v.outPTS);
    if (a > cursor) unknown.push(bounds(r, cursor, a));
    total += b - a;
    cursor = b;
  }
  if (cursor < hi) unknown.push(bounds(r, cursor, hi));
  const complete = unknown.length === 0;
  // Avoid a rounded-up 1 for a one-tick gap above Number's exact integer range.
  const ratio = complete
    ? 1
    : Math.min(1 - Number.EPSILON, Number((total * 1000000000n) / (hi - lo)) / 1000000000);
  return qcCoverageReportV1Schema.parse({
    schemaVersion: 1,
    clipRange: r,
    inspected: merged,
    unknown,
    coverageRatio: ratio,
    coverageComplete: complete,
  });
}
export type QCSamplingOptions = {
  clipRange: QCTemporalRangeV1;
  findings: QCSignalFindingV1[];
  maxDenseFramesPerWindow: number;
  coarseSamplesTarget: number;
  budgetMaxWindows: number;
  fps?: Timebase;
  cutSeamsPTS?: string[];
};
export function planAdaptiveTemporalSampling(input: QCSamplingOptions): AdaptiveSamplingPlanV1 {
  const r = qcTemporalRangeV1Schema.parse(input.clipRange),
    fps = editorRational.parse(input.fps ?? { num: 24, den: 1 });
  const cap = editorRevision.max(256).parse(input.maxDenseFramesPerWindow),
    budget = editorRevision.max(128).parse(input.budgetMaxWindows),
    coarse = editorRevision.max(256).parse(input.coarseSamplesTarget);
  const lo = BigInt(r.inPTS),
    hi = BigInt(r.outPTS),
    windows: AdaptiveSamplingPlanV1['windows'] = [];
  const add = (
    stage: AdaptiveSamplingPlanV1['windows'][number]['stage'],
    a: bigint,
    b: bigint,
    count: number,
    triggers: string[],
  ) => {
    if (windows.length >= budget || b <= a) return;
    const samples = [
      ...new Set(
        Array.from({ length: count }, (_, i) =>
          String(a + ((b - a - 1n) * BigInt(i)) / BigInt(Math.max(1, count - 1))),
        ),
      ),
    ];
    windows.push({
      windowId: `qcw_${String(windows.length)}`,
      stage,
      inPTS: String(a),
      outPTS: String(b),
      timebase: r.timebase,
      sampleCount: samples.length,
      samplePTS: samples,
      triggerFindingIds: triggers,
    });
  };
  add('coarse_sweep', lo, hi, coarse, []);
  const overlap = (BigInt(r.timebase.den) + BigInt(r.timebase.num) - 1n) / BigInt(r.timebase.num);
  const span =
    (BigInt(cap) * BigInt(fps.den) * BigInt(r.timebase.den)) /
    (BigInt(fps.num) * BigInt(r.timebase.num));
  if (span <= overlap && hi - lo > span) throw new QCError('QC_SAMPLING_CAP_TOO_SMALL');
  const schedule = (a: bigint, b: bigint, triggers: string[]) => {
    let cursor = max(lo, a),
      index = 0;
    const end = min(hi, b);
    while (cursor < end && windows.length < budget) {
      const stop = min(end, cursor + max(1n, span));
      add(index++ === 0 ? 'anomaly_dense' : 'seam_overlap', cursor, stop, cap, triggers);
      if (stop === end) break;
      cursor = stop - overlap;
    }
  };
  for (const raw of input.findings) {
    const f = qcSignalFindingV1Schema.parse(raw);
    if (!same(f.timebase, r.timebase)) throw new QCError('QC_RANGE_MISMATCH');
    if (f.severity !== 'INFO')
      schedule(BigInt(f.inPTS) - overlap, BigInt(f.outPTS) + overlap, [f.findingId]);
  }
  for (const seam of input.cutSeamsPTS ?? [])
    schedule(BigInt(seam) - overlap, BigInt(seam) + overlap, []);
  schedule(lo, hi, []);
  const body = {
    schemaVersion: 1 as const,
    sourceId: r.sourceId,
    clipRange: r,
    maxDenseFramesPerWindow: cap,
    seamOverlapMicroseconds: 1000000,
    windows,
  };
  return adaptiveSamplingPlanV1Schema.parse({ ...body, planDigest: editorSha256(body) });
}
export function deriveTechnicalOutcome(
  findings: QCSignalFindingV1[],
  coverage: QCCoverageReportV1,
): QCPass0ReportV1['technicalOutcome'] {
  const actual = computeQCCoverageReport(coverage.clipRange, coverage.inspected);
  if (!same(actual, coverage)) throw new QCError('QC_COVERAGE_MISMATCH');
  if (findings.some((f) => f.severity === 'FAIL')) return 'TECHNICAL_FAIL';
  if (!actual.coverageComplete) return 'INSUFFICIENT_EVIDENCE';
  return findings.some((f) => f.severity === 'WARN') ? 'TECHNICAL_WARN' : 'TECHNICAL_PASS';
}
export function validateQCPass0Report(value: unknown): QCPass0ReportV1 {
  const r = qcPass0ReportV1Schema.parse(value);
  if (
    computeQCPass0ReportDigest(r) !== r.reportDigest ||
    editorSha256(without(r.samplingPlan, 'planDigest')) !== r.samplingPlan.planDigest
  )
    throw new QCError('QC_DIGEST_MISMATCH');
  if (
    !same(r.coverage.clipRange, r.samplingPlan.clipRange) ||
    r.findings.some(
      (f) =>
        !same(f.timebase, r.coverage.clipRange.timebase) ||
        BigInt(f.inPTS) < BigInt(r.coverage.clipRange.inPTS) ||
        BigInt(f.outPTS) > BigInt(r.coverage.clipRange.outPTS),
    ) ||
    deriveTechnicalOutcome(r.findings, r.coverage) !== r.technicalOutcome
  )
    throw new QCError('QC_REPORT_MISMATCH');
  return r;
}
export function buildTechnicalTrimRepairActionRef(
  actionId: string,
  faultRangeTicks: { inPTS: string; outPTS: string },
  targetDefects: string[],
  sourceTimebase: Timebase = QC_CANONICAL_MICROSECOND_TIMEBASE,
): QCRepairActionRefV1 {
  const body = {
    schemaVersion: 1 as const,
    actionId,
    tier: 1 as const,
    actionKind: 'deterministic_trim' as const,
    executionBoundary: 'm07_editor_proposal' as const,
    mappedEditorOperationKind: 'trim' as const,
    requiresHumanApproval: true,
    requiresPostRepairReQC: true as const,
    targetDefects,
    faultRangeTicks: normalizeQCFaultRangeToMicroseconds(faultRangeTicks, sourceTimebase),
  };
  return validateQCRepairActionRef({ ...body, actionDigest: qcRepairActionRefDigest(body) });
}
/** The original asset metadata is required: identity does not contain MIME type or byte size. */
export function buildPass0QCFeedbackEnvelope(
  identity: QCAnalysisIdentityV1,
  report: QCPass0ReportV1,
  recommendedActions: QCRepairActionRefV1[],
  createdAt: string,
  evaluatedAsset: ProductionAssetRefV1,
): QCFeedbackEnvelopeV1 {
  const id = validateQCAnalysisIdentity(identity),
    r = validateQCPass0Report(report),
    asset = validateProductionAssetRef(evaluatedAsset);
  if (
    r.identityDigest !== id.identityDigest ||
    r.profileDigest !== id.profileDigest ||
    r.toolDigest !== id.toolDigest ||
    r.assetSha256 !== id.assetSha256 ||
    asset.assetId !== id.assetId ||
    asset.sha256 !== id.assetSha256 ||
    asset.probeDigest !== id.probeDigest ||
    r.coverage.clipRange.sourceId !== id.sourceId
  )
    throw new QCError('QC_IDENTITY_MISMATCH');
  for (const action of recommendedActions) {
    validateQCRepairActionRef(action);
    if (action.faultRangeTicks)
      normalizeQCFaultRangeToMicroseconds(
        action.faultRangeTicks,
        QC_CANONICAL_MICROSECOND_TIMEBASE,
      );
  }
  const body = {
    schemaVersion: 1 as const,
    envelopeId: `qce_${r.attemptId}`,
    scope: id.scope,
    evaluatedAsset: asset,
    intentSnapshotDigest: id.intentSnapshotDigest,
    technicalOutcome: r.technicalOutcome,
    cinematicVerdict: r.coverage.coverageComplete
      ? ('UNVERIFIED_TECHNICAL_ONLY' as const)
      : ('INSUFFICIENT_EVIDENCE' as const),
    releaseEligible: false,
    grantsCapabilityCertification: false as const,
    authorizesAutoPromotionOrRepair: false as const,
    highestCompletedPass: 0 as const,
    evaluationScope: id.evaluationScope,
    defectCodes: [...new Set(r.findings.map((f) => f.kind))],
    recommendedActions,
    evaluatorProvenance: {
      evaluatorKind: 'ffmpeg_signal_v1' as const,
      toolDigest: id.toolDigest,
      independentFromGenerator: true,
      humanDecisionRef: null,
    },
    createdAt,
  };
  return validateQCFeedbackEnvelope({ ...body, envelopeDigest: qcFeedbackEnvelopeDigest(body) });
}
export const canCertifyCapabilityPass = (partition: QCDatasetPartition): boolean =>
  partition === 'sealed_holdout';

export class TechnicalTrimProposalProducer implements EditProposalProducerV1 {
  public readonly basis = 'technical' as const;
  public readonly identity = { kind: 'm08_qc_pass0', name: 'technical_trim_producer', version: 1 };
  public constructor(
    private readonly input: {
      report: QCPass0ReportV1;
      evidence: QCEvidenceArtifactV1[];
      clipId: string;
      segmentTimebase: Timebase;
      requiredDuration: { frames: string; fps: Timebase };
      profileId: string;
      profileVersion: number;
      createdAt: string;
    },
  ) {}
  public produce(request: EditProposalProducerRequestV1): EditProposalProducerResultV1 {
    if (request.cancellation.cancelled) return { kind: 'failed', reasons: ['QC_CANCELLED'] };
    const report = validateQCPass0Report(this.input.report),
      target = request.targetSnapshot;
    const clip = target.document.clips.find(
      (c) => c.id === this.input.clipId && !c.archived && c.enabled,
    );
    const sourceId = report.coverage.clipRange.sourceId;
    const binding = request.sourceBindings.find(
      (b) =>
        b.sourceId === sourceId &&
        b.segmentId === clip?.segmentId &&
        b.segmentRevision === clip?.segmentRevision,
    );
    if (
      !clip ||
      binding?.sha256 !== report.assetSha256 ||
      request.profileDigest !== report.profileDigest ||
      target.documentDigest !== editorSha256(target.document) ||
      !same(this.input.requiredDuration.fps, target.document.output.fps) ||
      BigInt(this.input.requiredDuration.frames) < 1n
    )
      return { kind: 'failed', reasons: ['QC_TARGET_MISMATCH'] };
    const range = report.coverage.clipRange,
      segTb = editorRational.parse(this.input.segmentTimebase);
    const alignment = linkedGroupAlignment(target.document, clip.id, (member) =>
      member.segmentId === clip.segmentId && member.segmentRevision === clip.segmentRevision
        ? segTb
        : undefined,
    );
    if (alignment.state === 'diverged' || alignment.state === 'unresolved')
      return { kind: 'needs_review', reasons: ['linked_group_diverges'] };
    const segScale = BigInt(segTb.num) * BigInt(range.timebase.den),
      qcScale = BigInt(range.timebase.num) * BigInt(segTb.den);
    if (
      editorTime(clip.sourceInPTS) * segScale < qcTicks(range.inPTS) * qcScale ||
      editorTime(clip.sourceOutPTS) * segScale > qcTicks(range.outPTS) * qcScale ||
      clip.speed.num !== clip.speed.den ||
      clip.compositionGroupId !== null
    )
      return { kind: 'needs_review', reasons: ['QC_TARGET_UNSUPPORTED'] };
    let a = editorTime(clip.sourceInPTS),
      b = editorTime(clip.sourceOutPTS);
    const defects = report.findings.filter(
      (f) =>
        ['black_segment', 'freeze_segment', 'silence_segment'].includes(f.kind) &&
        f.severity !== 'INFO',
    );
    // Iterate to absorb adjacent/overlapping head and tail defects without trimming interior spans.
    for (let i = 0; i <= defects.length; i++)
      for (const f of defects) {
        if (!same(f.timebase, range.timebase))
          return { kind: 'failed', reasons: ['QC_RANGE_MISMATCH'] };
        const x = convertQCTicks(f.inPTS, f.timebase, segTb),
          y = convertQCTicks(f.outPTS, f.timebase, segTb, true);
        if (x <= a && y > a) a = min(b, y);
        if (y >= b && x < b) b = max(a, x);
      }
    const fps = target.document.output.fps;
    const available = editorFrame(String(b), segTb, fps) - editorFrame(String(a), segTb, fps);
    if (available < BigInt(this.input.requiredDuration.frames))
      return {
        kind: 'insufficient',
        reason: 'INSUFFICIENT_FOOTAGE',
        requiredDuration: this.input.requiredDuration,
        availableDuration: { frames: String(available), fps },
      };
    // This producer only removes defects inside the current clip range. It never extends
    // into uninspected handles; genuine shortening keeps the slot's head and closes the tail.
    const rippleTrackIds = [
      ...new Set(
        (alignment.state === 'aligned' ? alignment.members : [clip]).map((c) => c.trackId),
      ),
    ].sort();
    const operations: EditProposalV1['operations'] = [];
    if (a > BigInt(clip.sourceInPTS))
      operations.push({
        kind: 'trim',
        clipId: clip.id,
        edge: 'in',
        sourceInPTS: String(a),
        sourceOutPTS: clip.sourceOutPTS,
        rippleTrackIds,
      });
    if (b < BigInt(clip.sourceOutPTS))
      operations.push({
        kind: 'trim',
        clipId: clip.id,
        edge: 'out',
        sourceInPTS: String(a),
        sourceOutPTS: String(b),
        rippleTrackIds,
      });
    if (!operations.length) return { kind: 'needs_review', reasons: ['QC_NO_EDGE_DEFECT'] };
    const evidence = this.input.evidence.map((raw) => {
      const e = qcEvidenceArtifactV1Schema.parse(raw);
      return Object.fromEntries(
        Object.entries(e).filter(([key]) => key !== 'sizeBytes'),
      ) as EditProposalV1['evidence'][number];
    });
    const assessments: EditProposalV1['assessments'] = defects.map((f) => ({
      range: { sourceId, inPTS: f.inPTS, outPTS: f.outPTS, timebase: f.timebase },
      basis: 'technical',
      verdict: 'REJECT',
      confidence: null,
      reasons: [f.kind],
    }));
    assessments.push({
      range: { ...bounds(range, a, b), timebase: segTb },
      basis: 'technical',
      verdict: report.coverage.coverageComplete ? 'USABLE' : 'UNCERTAIN',
      confidence: null,
      reasons: [report.coverage.coverageComplete ? 'pass0_signal_only' : 'coverage_incomplete'],
    });
    const body = {
      schemaVersion: 1 as const,
      proposalId: `qcp_${request.requestId}`,
      producer: this.identity,
      contentId: target.contentId,
      assemblyId: target.assemblyId,
      timelineId: target.timelineId,
      targetTimelineRevision: target.timelineRevision,
      targetAssemblyRevision: target.assemblyRevision,
      targetDocumentDigest: target.documentDigest,
      profileId: this.input.profileId,
      profileVersion: this.input.profileVersion,
      profileDigest: request.profileDigest,
      technicalCoverage: { inspected: report.coverage.inspected, unknown: report.coverage.unknown },
      sourceBindings: request.sourceBindings,
      operations,
      evidence,
      assessments,
      uncertainty: {
        categories: report.coverage.coverageComplete ? [] : ['coverage_incomplete'],
        missingEvidence: [],
        assumptions: ['technical_only'],
      },
      requiredValidation: ['post_repair_reqc', 'human_review'],
      createdAt: this.input.createdAt,
    };
    return {
      kind: 'proposal',
      proposal: validateEditProposal({ ...body, proposalDigest: editorSha256(body) }, editorSha256),
    };
  }
}
