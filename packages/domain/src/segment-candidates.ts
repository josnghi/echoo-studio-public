import {
  type QCAnalysisIdentityV1,
  type QCEvidenceArtifactV1,
  type QCPass0ReportV1,
} from '../../contracts/src/cinematic-qc';
import type {
  QCFeedbackEnvelopeV1,
  ShotIntentSnapshotRefV1,
} from '../../contracts/src/production-boundary';
import {
  humanSegmentObservationV1Schema,
  segmentCandidateV1Schema,
  segmentRangeV1Schema,
  segmentSelectionProfileV1Schema,
  segmentShotInputV1Schema,
  SegmentIntelligenceError,
  SI_AXES,
  SI_EXCLUDING_FINDING_KINDS,
  SI_MATERIAL_RISK_CODES,
  SI_MICROSECOND_TIMEBASE,
  SI_SEMANTIC_DEFECT_AXES,
  SI_SEMANTIC_EVALUATORS,
  SI_WHOLE_CLIP_RISK_KINDS,
  takeMaterialRiskV1Schema,
  type EvidenceRefV1,
  type HumanSegmentObservationV1,
  type SegmentAxis,
  type SegmentAxisVerdict,
  type SegmentCandidateV1,
  type SegmentRangeV1,
  type SegmentRiskToken,
  type SegmentSelectionProfileV1,
  type SegmentShotInputV1,
  type TakeMaterialRiskV1,
} from '../../contracts/src/segment-intelligence';
import type { EditorLibraryShotView } from '../../contracts/src/studio-editor';
import {
  qcEvidenceCoversRange,
  validateQCAnalysisIdentity,
  validateQCPass0Report,
} from './cinematic-qc';
import { canonicalEditorJson, editorSha256 } from './editor-canonical';
import { editorFrame } from './editor';
import { validateQCFeedbackEnvelope, validateShotIntentSnapshotRef } from './production-boundary';

/*
 * WS-M09D Slice 1 — D1: candidate ranges per source, from M08 Pass 0 evidence (pure, BigInt, no
 * model). Native PTS stay native; the µs view is derived (PO Q1). Defects widen OUTWARD to whole
 * output frames (a defect inside a frame taints it); usable ranges shrink INWARD. Coverage gaps make
 * a range `UNINSPECTED`, never `CLEAN`. Axes start `UNCERTAIN` and move only on Gate 2 or human
 * evidence (PO Q-D1, Q-D2); an M09B finding is an input risk, never a footage fact.
 */

export type Timebase = { num: number; den: number };
export type Rounding = 'floor' | 'ceil';
const MAX_TICKS = (1n << 63n) - 1n;

function timebase(tb: Timebase): Timebase {
  if (![tb.num, tb.den].every((v) => Number.isSafeInteger(v) && v > 0))
    throw new SegmentIntelligenceError('TIMEBASE_INVALID');
  return tb;
}
function ticks(value: bigint | string): bigint {
  const v =
    typeof value === 'bigint' ? value : /^(0|[1-9][0-9]*)$/u.test(value) ? BigInt(value) : -1n;
  if (v < 0n || v > MAX_TICKS) throw new SegmentIntelligenceError('TIMEBASE_INVALID');
  return v;
}

/**
 * PO Q-D11: directed-rounding conversion, local to M09D and pinned by test against M08's
 * `normalizeQCFaultRangeToMicroseconds` (floor start, ceil end) and M07's `editorFrame` (ceil).
 * `convertEditorTicks` is exact-only and M08's own helper is private.
 */
export function siConvertTicks(
  value: bigint | string,
  source: Timebase,
  target: Timebase,
  rounding: Rounding,
): bigint {
  timebase(source);
  timebase(target);
  const n = ticks(value) * BigInt(source.num) * BigInt(target.den),
    d = BigInt(source.den) * BigInt(target.num);
  const result = (n + (rounding === 'ceil' ? d - 1n : 0n)) / d;
  if (result > MAX_TICKS) throw new SegmentIntelligenceError('TIMEBASE_INVALID');
  return result;
}
const frameBase = (fps: Timebase): Timebase => ({ num: fps.den, den: fps.num });
/** Output frame index containing / following `pts` (M07: `editorFrame` is the ceil form). */
export const siFrameOf = (pts: bigint | string, tb: Timebase, fps: Timebase, rounding: Rounding) =>
  siConvertTicks(pts, tb, frameBase(fps), rounding);
/**
 * The native tick at which output frame `frame` starts under M07's ceil quantization: the largest
 * tick `t ≤ frame × ticksPerFrame`, for which `editorFrame(t) === frame` whenever a frame spans at
 * least one tick (sources coarser than the output rate are refused, see `buildSegmentCandidates`).
 */
export const siFrameBoundary = (frame: bigint, tb: Timebase, fps: Timebase) =>
  siConvertTicks(frame, frameBase(fps), tb, 'floor');
/**
 * Slice 2 (N1): the output frame whose half-open tick span `[siFrameBoundary(k), siFrameBoundary(k+1))`
 * contains `pts`. The floor index can sit one frame low when a frame spans a non-integer number of
 * ticks (e.g. `1/30` at 24 fps), so the next boundary is checked.
 */
export function siFrameContaining(pts: bigint | string, tb: Timebase, fps: Timebase): bigint {
  const t = ticks(pts);
  const k = siFrameOf(t, tb, fps, 'floor');
  return siFrameBoundary(k + 1n, tb, fps) <= t ? k + 1n : k;
}
/** Output frames M07 gives a clip on `[inPTS, outPTS)` (`editorDuration`'s arithmetic). */
export const siOutputFrames = (inPTS: bigint, outPTS: bigint, tb: Timebase, fps: Timebase) =>
  editorFrame(String(outPTS), tb, fps) - editorFrame(String(inPTS), tb, fps);

export function buildSegmentRange(
  sourceId: string,
  inPTS: bigint,
  outPTS: bigint,
  tb: Timebase,
  fps: Timebase,
): SegmentRangeV1 {
  if (outPTS <= inPTS) throw new SegmentIntelligenceError('TIMEBASE_INVALID');
  return segmentRangeV1Schema.parse({
    sourceId,
    inPTS: String(inPTS),
    outPTS: String(outPTS),
    timebase: { num: tb.num, den: tb.den },
    microseconds: {
      inPTS: String(siConvertTicks(inPTS, tb, SI_MICROSECOND_TIMEBASE, 'ceil')),
      outPTS: String(siConvertTicks(outPTS, tb, SI_MICROSECOND_TIMEBASE, 'floor')),
    },
    outputFrames: String(siOutputFrames(inPTS, outPTS, tb, fps)),
  });
}

/* ---------------------------------------------------------------------------------------------
 * Profile, intent, inputs
 * ------------------------------------------------------------------------------------------- */

const withoutKey = (value: object, key: string) =>
  Object.fromEntries(Object.entries(value).filter(([k]) => k !== key));

export function buildSelectionProfile(
  overrides: Partial<
    Pick<
      SegmentSelectionProfileV1,
      'profileId' | 'profileVersion' | 'handleFrames' | 'requiredAxes' | 'regenerationBriefLimit'
    >
  > = {},
): SegmentSelectionProfileV1 {
  const body = {
    schemaVersion: 1 as const,
    profileId: overrides.profileId ?? 'm09d_take_selection',
    profileVersion: overrides.profileVersion ?? 1,
    handleFrames: overrides.handleFrames ?? 0,
    requiredAxes: [...(overrides.requiredAxes ?? SI_AXES)],
    criteriaOrder: ['C1', 'C2', 'C3', 'C4', 'C5', 'C6', 'C7'] as [
      'C1',
      'C2',
      'C3',
      'C4',
      'C5',
      'C6',
      'C7',
    ],
    windowAnchor: 'head' as const,
    regenerationBriefLimit: overrides.regenerationBriefLimit ?? 2,
  };
  return validateSelectionProfile({ ...body, profileDigest: editorSha256(body) });
}
export function validateSelectionProfile(value: unknown): SegmentSelectionProfileV1 {
  const parsed = segmentSelectionProfileV1Schema.safeParse(value);
  if (!parsed.success) throw new SegmentIntelligenceError('PROFILE_INVALID');
  if (editorSha256(withoutKey(parsed.data, 'profileDigest')) !== parsed.data.profileDigest)
    throw new SegmentIntelligenceError('DIGEST_MISMATCH', [parsed.data.profileId]);
  return parsed.data;
}
export function validateIntent(value: unknown): ShotIntentSnapshotRefV1 {
  try {
    return validateShotIntentSnapshotRef(value);
  } catch {
    throw new SegmentIntelligenceError('INTENT_INVALID');
  }
}

export type RequiredDuration = {
  microseconds: bigint;
  frames: bigint;
  fps: Timebase;
  handleFrames: bigint;
};
/** The editorial target (µs, PO Q1) at the intent's fps; frames round up (never short). */
export function requiredDurationFor(
  intent: ShotIntentSnapshotRefV1,
  profile: SegmentSelectionProfileV1,
): RequiredDuration {
  const fps = { num: intent.fps, den: 1 };
  const microseconds = ticks(intent.targetDurationTicks);
  return {
    microseconds,
    frames: siConvertTicks(microseconds, SI_MICROSECOND_TIMEBASE, frameBase(fps), 'ceil'),
    fps,
    handleFrames: BigInt(profile.handleFrames),
  };
}

/**
 * The M07 library view reduced to what M09D reads. `probeDigests` maps a source id to its verified
 * probe result digest (from `proposalSourceBinding`), which the library view does not carry.
 * Probe choice mirrors the Studio: the latest `ffprobe` probe, else the latest trusted fixture.
 */
export function shotInputFromLibraryView(
  view: EditorLibraryShotView,
  probeDigests: Readonly<Record<string, string>>,
): SegmentShotInputV1 {
  const parsed = segmentShotInputV1Schema.safeParse({
    schemaVersion: 1,
    shotKey: view.key,
    choiceAssetId: view.choice?.assetId ?? null,
    hasActiveAssembly: view.assemblies.some((a) => !a.archived),
    takes: view.takes.map((take) => {
      const probes = take.source?.probes ?? [];
      const probe =
        [...probes].reverse().find((p) => p.evidence === 'ffprobe') ??
        [...probes].reverse().find((p) => p.evidence === 'trusted_fixture') ??
        null;
      const sourceId = take.source?.sourceId ?? null;
      return {
        assetId: take.assetId,
        sha256: take.sha256,
        jobCreatedAt: take.jobCreatedAt,
        candidateOrdinal: take.candidateOrdinal,
        available: take.available,
        sourceId,
        probeDigest: sourceId === null ? null : (probeDigests[sourceId] ?? null),
        video: probe?.video ? { endPTS: probe.video.endPTS, timebase: probe.video.timebase } : null,
      };
    }),
    segments: view.segments.map((s) => ({
      segmentId: s.segmentId,
      revision: s.revision,
      archived: s.archived,
      sourceId: s.sourceId,
      inPTS: s.inPTS,
      outPTS: s.outPTS,
      timebase: s.timebase,
      streams: s.streams,
    })),
  });
  if (!parsed.success) throw new SegmentIntelligenceError('INPUT_INVALID');
  return parsed.data;
}

export const computeObservationDigest = (
  value: Omit<HumanSegmentObservationV1, 'observationDigest'> | HumanSegmentObservationV1,
): string => editorSha256(withoutKey(value, 'observationDigest'));
export function validateObservation(value: unknown): HumanSegmentObservationV1 {
  const parsed = humanSegmentObservationV1Schema.safeParse(value);
  if (!parsed.success || computeObservationDigest(parsed.data) !== parsed.data.observationDigest)
    throw new SegmentIntelligenceError('OBSERVATION_INVALID');
  return parsed.data;
}

/* ---------------------------------------------------------------------------------------------
 * Candidates
 * ------------------------------------------------------------------------------------------- */

export type SourceQCBundle = {
  identity: QCAnalysisIdentityV1;
  report: QCPass0ReportV1;
  envelope: QCFeedbackEnvelopeV1;
  evidence: QCEvidenceArtifactV1[];
};
export type SegmentCandidateInput = {
  intent: ShotIntentSnapshotRefV1;
  shot: SegmentShotInputV1;
  profile: SegmentSelectionProfileV1;
  qc: readonly SourceQCBundle[];
  semanticEnvelopes?: readonly QCFeedbackEnvelopeV1[];
  observations?: readonly HumanSegmentObservationV1[];
  materialRisks?: readonly TakeMaterialRiskV1[];
};
export type SegmentCandidateResult = {
  candidates: SegmentCandidateV1[];
  excludedTakes: Array<{ assetId: string; reason: string }>;
};

type Interval = [bigint, bigint];
const same = (a: unknown, b: unknown) => canonicalEditorJson(a) === canonicalEditorJson(b);
function subtract(base: Interval[], cut: Interval[]): Interval[] {
  let out = base;
  for (const [a, b] of cut)
    out = out.flatMap(([x, y]): Interval[] => {
      if (b <= x || a >= y) return [[x, y]];
      return [...(a > x ? [[x, a] as Interval] : []), ...(b < y ? [[b, y] as Interval] : [])];
    });
  return out;
}
function overlapLength([x, y]: Interval, others: Interval[]): bigint {
  let total = 0n;
  const merged = [...others].sort((p, q) => (p[0] < q[0] ? -1 : p[0] > q[0] ? 1 : 0));
  let cursor = x;
  for (const [a, b] of merged) {
    const lo = a > cursor ? a : cursor,
      hi = b < y ? b : y;
    if (hi > lo) {
      total += hi - lo;
      cursor = hi;
    }
  }
  return total;
}

type QCRead =
  { ok: true; bundle: SourceQCBundle; refs: EvidenceRefV1[] } | { ok: false; reason: string };

function readQC(
  take: SegmentShotInputV1['takes'][number],
  bundles: readonly SourceQCBundle[],
  intent: ShotIntentSnapshotRefV1,
): QCRead {
  const mine = bundles.filter(
    (b) => (b as { identity?: { sourceId?: unknown } }).identity?.sourceId === take.sourceId,
  );
  if (mine.length > 1) throw new SegmentIntelligenceError('QC_AMBIGUOUS', [take.assetId]);
  const raw = mine[0];
  if (!raw) return { ok: false, reason: 'qc_missing' };
  let bundle: SourceQCBundle;
  try {
    bundle = {
      identity: validateQCAnalysisIdentity(raw.identity),
      report: validateQCPass0Report(raw.report),
      envelope: validateQCFeedbackEnvelope(raw.envelope),
      evidence: raw.evidence,
    };
  } catch {
    return { ok: false, reason: 'qc_invalid' };
  }
  const { identity, report, envelope } = bundle;
  if (
    identity.intentSnapshotDigest !== intent.intentDigest ||
    envelope.intentSnapshotDigest !== intent.intentDigest
  )
    return { ok: false, reason: 'qc_intent_mismatch' };
  if (
    identity.assetId !== take.assetId ||
    identity.assetSha256 !== take.sha256 ||
    identity.probeDigest !== take.probeDigest ||
    report.identityDigest !== identity.identityDigest ||
    report.assetSha256 !== take.sha256 ||
    envelope.evaluatedAsset.assetId !== take.assetId ||
    envelope.evaluatedAsset.sha256 !== take.sha256 ||
    envelope.evaluatedAsset.probeDigest !== identity.probeDigest ||
    envelope.evaluatorProvenance.evaluatorKind !== 'ffmpeg_signal_v1' ||
    envelope.evaluatorProvenance.toolDigest !== identity.toolDigest
  )
    return { ok: false, reason: 'qc_asset_mismatch' };
  if (
    report.coverage.clipRange.sourceId !== take.sourceId ||
    !take.video ||
    !same(report.coverage.clipRange.timebase, take.video.timebase)
  )
    return { ok: false, reason: 'qc_timebase_mismatch' };
  // As M08 requires before it reports: full-motion evidence covering the evaluated range.
  if (
    !bundle.evidence.some(
      (e) =>
        e.coverage === 'full_motion' &&
        qcEvidenceCoversRange(e, report.coverage.clipRange, envelope.evaluatedAsset),
    )
  )
    return { ok: false, reason: 'qc_evidence_missing' };
  return {
    ok: true,
    bundle,
    refs: [
      {
        kind: 'qc_pass0',
        reportDigest: report.reportDigest,
        findingIds: report.findings
          .filter((f) => f.severity !== 'INFO')
          .map((f) => f.findingId)
          .sort(),
      },
      {
        kind: 'qc_envelope',
        envelopeDigest: envelope.envelopeDigest,
        evaluatorKind: envelope.evaluatorProvenance.evaluatorKind,
        highestCompletedPass: envelope.highestCompletedPass,
      },
    ],
  };
}

type AxisState = { verdict: SegmentAxisVerdict; evidence: EvidenceRefV1[]; defects: string[] };

function axesFor(
  take: SegmentShotInputV1['takes'][number],
  span: Interval,
  envelopes: readonly QCFeedbackEnvelopeV1[],
  observations: readonly HumanSegmentObservationV1[],
): Record<SegmentAxis, AxisState> {
  const contra: Record<SegmentAxis, EvidenceRefV1[]> = {
    action: [],
    continuity: [],
    camera: [],
    motion: [],
  };
  const support: Record<SegmentAxis, EvidenceRefV1[]> = {
    action: [],
    continuity: [],
    camera: [],
    motion: [],
  };
  const defects: Record<SegmentAxis, string[]> = {
    action: [],
    continuity: [],
    camera: [],
    motion: [],
  };
  const supportedSpans: Record<SegmentAxis, Interval[]> = {
    action: [],
    continuity: [],
    camera: [],
    motion: [],
  };
  for (const env of envelopes) {
    const p = env.evaluatorProvenance;
    if (
      env.evaluatedAsset.assetId !== take.assetId ||
      env.evaluatedAsset.sha256 !== take.sha256 ||
      !(SI_SEMANTIC_EVALUATORS as readonly string[]).includes(p.evaluatorKind) ||
      (p.evaluatorKind === 'multimodal_vlm_v1' && !p.independentFromGenerator)
    )
      continue;
    const ref: EvidenceRefV1 = {
      kind: 'qc_envelope',
      envelopeDigest: env.envelopeDigest,
      evaluatorKind: p.evaluatorKind,
      highestCompletedPass: env.highestCompletedPass,
    };
    if (env.cinematicVerdict === 'CINEMATIC_PASS')
      for (const axis of SI_AXES) {
        support[axis].push(ref);
        supportedSpans[axis].push(span);
      }
    if (env.cinematicVerdict === 'REPAIRABLE_FAIL' || env.cinematicVerdict === 'HARD_FAIL')
      for (const code of env.defectCodes) {
        const axis = (SI_SEMANTIC_DEFECT_AXES as Record<string, SegmentAxis | undefined>)[code];
        if (!axis) continue;
        contra[axis].push(ref);
        defects[axis].push(code);
      }
  }
  for (const o of observations) {
    if (o.sourceId !== take.sourceId) continue;
    const ref: EvidenceRefV1 = {
      kind: 'human_observation',
      observationDigest: o.observationDigest,
      decisionRef: o.decisionRef,
    };
    const range: Interval = [BigInt(o.inPTS), BigInt(o.outPTS)];
    if (o.verdict === 'CONTRADICTED' && range[0] < span[1] && range[1] > span[0]) {
      contra[o.axis].push(ref);
      defects[o.axis].push(`contradicted_${o.axis}`);
    }
    if (o.verdict === 'SUPPORTED' && range[0] < span[1] && range[1] > span[0]) {
      support[o.axis].push(ref);
      supportedSpans[o.axis].push(range);
    }
  }
  const result = {} as Record<SegmentAxis, AxisState>;
  for (const axis of SI_AXES) {
    const covered = overlapLength(span, supportedSpans[axis]) === span[1] - span[0];
    result[axis] = contra[axis].length
      ? { verdict: 'CONTRADICTED', evidence: contra[axis], defects: defects[axis] }
      : covered && support[axis].length
        ? { verdict: 'SUPPORTED', evidence: support[axis], defects: [] }
        : { verdict: 'UNCERTAIN', evidence: [], defects: [] };
  }
  return result;
}

const uniqueSorted = <T extends string>(values: T[]): T[] => [...new Set(values)].sort();
const takeOrder = (
  a: SegmentShotInputV1['takes'][number],
  b: SegmentShotInputV1['takes'][number],
) =>
  a.jobCreatedAt < b.jobCreatedAt
    ? -1
    : a.jobCreatedAt > b.jobCreatedAt
      ? 1
      : a.candidateOrdinal - b.candidateOrdinal ||
        (a.assetId < b.assetId ? -1 : a.assetId > b.assetId ? 1 : 0);

export function buildSegmentCandidates(input: SegmentCandidateInput): SegmentCandidateResult {
  const intent = validateIntent(input.intent);
  const profile = validateSelectionProfile(input.profile);
  const shotParsed = segmentShotInputV1Schema.safeParse(input.shot);
  if (!shotParsed.success) throw new SegmentIntelligenceError('INPUT_INVALID');
  const shot = shotParsed.data;
  const envelopes = (input.semanticEnvelopes ?? []).map((e) => {
    try {
      return validateQCFeedbackEnvelope(e);
    } catch {
      throw new SegmentIntelligenceError('ENVELOPE_INVALID');
    }
  });
  const observations = (input.observations ?? []).map(validateObservation);
  for (const o of observations)
    if (o.intentSnapshotDigest !== intent.intentDigest)
      throw new SegmentIntelligenceError('OBSERVATION_INVALID', [o.observationId]);
  const materialRisks = (input.materialRisks ?? []).map((r) => {
    const parsed = takeMaterialRiskV1Schema.safeParse(r);
    if (!parsed.success) throw new SegmentIntelligenceError('INPUT_INVALID');
    return parsed.data;
  });
  const required = requiredDurationFor(intent, profile);
  const fps = required.fps;
  const semanticEnvelopes = envelopes.filter((e) => e.intentSnapshotDigest === intent.intentDigest);

  const candidates: SegmentCandidateV1[] = [];
  const excludedTakes: SegmentCandidateResult['excludedTakes'] = [];
  for (const take of [...shot.takes].sort(takeOrder)) {
    if (!take.available) {
      excludedTakes.push({ assetId: take.assetId, reason: 'take_unavailable' });
      continue;
    }
    if (!take.sourceId || !take.video) {
      excludedTakes.push({ assetId: take.assetId, reason: 'video_span_unverified' });
      continue;
    }
    const sourceId = take.sourceId;
    const tb = timebase(take.video.timebase);
    // A source clock coarser than the output frame rate cannot place output frame boundaries.
    if (BigInt(tb.den) * BigInt(fps.den) < BigInt(tb.num) * BigInt(fps.num)) {
      excludedTakes.push({ assetId: take.assetId, reason: 'timebase_coarser_than_fps' });
      continue;
    }
    for (const o of observations)
      if (o.sourceId === sourceId && !same(o.timebase, tb))
        throw new SegmentIntelligenceError('OBSERVATION_INVALID', [o.observationId]);
    const end = ticks(take.video.endPTS);
    const qc = readQC(take, input.qc, intent);
    const exclusions: Interval[] = [];
    const excludedFindingIds: string[] = [];
    const takeDefects: string[] = [];
    const risks: SegmentRiskToken[] = [];
    const riskEvidence: EvidenceRefV1[] = [];
    let inspected: Interval[] = [];
    let clip: Interval = [0n, 0n];
    if (qc.ok) {
      const report = qc.bundle.report;
      clip = [BigInt(report.coverage.clipRange.inPTS), BigInt(report.coverage.clipRange.outPTS)];
      inspected = report.coverage.inspected.map(
        (r) => [BigInt(r.inPTS), BigInt(r.outPTS)] as Interval,
      );
      const soundWanted = intent.audioConstraint !== 'silent_visual_only';
      for (const f of report.findings) {
        if (f.severity === 'INFO') continue;
        const excluding =
          (SI_EXCLUDING_FINDING_KINDS as readonly string[]).includes(f.kind) &&
          (f.kind !== 'silence_segment' || soundWanted);
        if (excluding) {
          // Outward: the whole output frame containing any defective tick is excluded.
          const a = siFrameBoundary(siFrameOf(f.inPTS, tb, fps, 'floor'), tb, fps);
          const b = siFrameBoundary(siFrameOf(f.outPTS, tb, fps, 'ceil'), tb, fps);
          exclusions.push([a, b]);
          excludedFindingIds.push(f.findingId);
          takeDefects.push(f.kind);
        }
        const risk = (SI_WHOLE_CLIP_RISK_KINDS as Record<string, SegmentRiskToken | undefined>)[
          f.kind
        ];
        if (risk) {
          risks.push(risk);
          riskEvidence.push({
            kind: 'qc_pass0',
            reportDigest: report.reportDigest,
            findingIds: [f.findingId],
          });
        }
      }
    }
    for (const r of materialRisks)
      if (r.assetId === take.assetId) {
        risks.push(SI_MATERIAL_RISK_CODES[r.code]);
        riskEvidence.push({ kind: 'material_finding', planDigest: r.planDigest, code: r.code });
      }
    const pieces = subtract([[0n, end]], exclusions).flatMap(([a, b]): Interval[] => {
      // Inward: a usable range starts and ends on output frame boundaries inside the clean span.
      const x = siFrameBoundary(siFrameOf(a, tb, fps, 'ceil'), tb, fps);
      const y = siFrameBoundary(siFrameOf(b, tb, fps, 'floor'), tb, fps);
      return y > x && siOutputFrames(x, y, tb, fps) >= 1n ? [[x, y]] : [];
    });
    for (const [a, b] of pieces) {
      const range = buildSegmentRange(sourceId, a, b, tb, fps);
      const length = b - a;
      const seen = qc.ok
        ? overlapLength(
            [a, b],
            inspected.map(([x, y]): Interval => [
              x > clip[0] ? x : clip[0],
              y < clip[1] ? y : clip[1],
            ]),
          )
        : 0n;
      const status = !qc.ok ? 'NO_EVIDENCE' : seen === length ? 'CLEAN' : 'UNINSPECTED';
      const axes = axesFor(take, [a, b], semanticEnvelopes, observations);
      const frames = BigInt(range.outputFrames);
      const containing = shot.segments
        .filter(
          (s) =>
            !s.archived &&
            s.sourceId === sourceId &&
            same(s.timebase, tb) &&
            BigInt(s.inPTS) <= a &&
            BigInt(s.outPTS) >= b,
        )
        .sort(
          (p, q) =>
            Number(BigInt(p.outPTS) - BigInt(p.inPTS) - (BigInt(q.outPTS) - BigInt(q.inPTS))) ||
            (p.segmentId < q.segmentId
              ? -1
              : p.segmentId > q.segmentId
                ? 1
                : q.revision - p.revision),
        )[0];
      const candidateRisks = [...risks];
      if (frames === required.frames + required.handleFrames) candidateRisks.push('zero_handle');
      const body = {
        schemaVersion: 1 as const,
        candidateId: `sgc_${editorSha256({ sha: take.sha256, sourceId, a: String(a), b: String(b), tb }).slice(0, 32)}`,
        assetId: take.assetId,
        assetSha256: take.sha256,
        range,
        containingSegment: containing
          ? { segmentId: containing.segmentId, segmentRevision: containing.revision }
          : null,
        technical: {
          status,
          coverageRatio:
            status === 'CLEAN'
              ? 1
              : Math.min(
                  1 - Number.EPSILON,
                  Number((seen * 1_000_000_000n) / length) / 1_000_000_000,
                ),
          unknownMicroseconds: String(
            siConvertTicks(length - seen, tb, SI_MICROSECOND_TIMEBASE, 'ceil'),
          ),
          excludedFindingIds: uniqueSorted(excludedFindingIds),
          reasons: qc.ok ? (status === 'UNINSPECTED' ? ['coverage_incomplete'] : []) : [qc.reason],
          evidence: qc.ok ? qc.refs : [],
        },
        axes: {
          action: axes.action.verdict,
          continuity: axes.continuity.verdict,
          camera: axes.camera.verdict,
          motion: axes.motion.verdict,
        },
        axisEvidence: {
          action: axes.action.evidence,
          continuity: axes.continuity.evidence,
          camera: axes.camera.evidence,
          motion: axes.motion.evidence,
        },
        risks: uniqueSorted(candidateRisks),
        riskEvidence,
        defects: uniqueSorted([
          ...takeDefects,
          ...SI_AXES.flatMap((axis) => axes[axis].defects),
        ]).slice(0, 32),
      };
      candidates.push(segmentCandidateV1Schema.parse(body));
    }
    if (!pieces.length) excludedTakes.push({ assetId: take.assetId, reason: 'no_usable_frame' });
  }
  return { candidates, excludedTakes };
}
