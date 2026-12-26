/*
 * WS-M09D fixtures. Every Pass 0 report, identity and envelope is built through M08's and D-227's
 * exported builders and digests (PO Q-D9): no FFmpeg, no media, no provider. Gate 2 and human
 * envelopes below are FIXTURES ONLY — nothing in the repository produces them yet, and they certify
 * nothing (ROADMAP Gate 2).
 */
import {
  QC_SIGNAL_DETECTOR_VERSION,
  qcSignalFindingV1Schema,
  type QCEvidenceArtifactV1,
  type QCSignalFindingV1,
  type QCTechnicalProbeConfigV1,
} from '../../../packages/contracts/src/cinematic-qc';
import type {
  ProductionAssetRefV1,
  ProductionScopeRefV1,
  QCFeedbackEnvelopeV1,
  QCRepairActionRefV1,
  ShotIntentSnapshotRefV1,
} from '../../../packages/contracts/src/production-boundary';
import type {
  HumanSegmentObservationV1,
  SegmentAxis,
  SegmentEventAnchorV1,
  SegmentRequiredBeatV1,
  SegmentShotInputV1,
  SiEvidenceProvenanceV1,
} from '../../../packages/contracts/src/segment-intelligence';
import type {
  EditProposalProducerRequestV1,
  EditorProposalSourceBinding,
  TimelineDocumentV1,
} from '../../../packages/contracts/src/studio-editor';
import {
  buildPass0QCFeedbackEnvelope,
  buildTechnicalTrimRepairActionRef,
  computeQCAnalysisIdentityDigest,
  computeQCCoverageReport,
  computeQCPass0ReportDigest,
  computeQCProfileDigest,
  deriveTechnicalOutcome,
  parseBlackdetectOutput,
  parseFreezedetectOutput,
  parseSilencedetectOutput,
  planAdaptiveTemporalSampling,
} from '../../../packages/domain/src/cinematic-qc';
import {
  computeAnchorDigest,
  computeBeatDigest,
} from '../../../packages/domain/src/director-decision';
import { editorFrame } from '../../../packages/domain/src/editor';
import { editorSha256 } from '../../../packages/domain/src/editor-canonical';
import {
  qcFeedbackEnvelopeDigest,
  qcRepairActionRefDigest,
  shotIntentSnapshotDigest,
  validateQCFeedbackEnvelope,
  validateQCRepairActionRef,
  validateShotIntentSnapshotRef,
} from '../../../packages/domain/src/production-boundary';
import {
  computeObservationDigest,
  type SourceQCBundle,
} from '../../../packages/domain/src/segment-candidates';

export const TB = { num: 1, den: 15360 } as const;
export const FPS = 24;
export const CREATED_AT = '2026-11-02T10:00:00.000Z';
export const TOOL_DIGEST = editorSha256('fixture_ffmpeg_toolchain');
export const OMNI_DURATIONS = ['4s', '6s', '8s', '10s'] as const;
export const VEO_LITE_DURATIONS = ['4s', '6s', '8s'] as const;
export const sha = (name: string) => editorSha256(`fixture_${name}`);
/** Seconds → ticks at a timebase, exact for the fixtures' whole/quarter seconds. */
export const ticks = (seconds: number, tb: { num: number; den: number } = TB) =>
  String((seconds * tb.den) / tb.num);

export const QC_CONFIG: QCTechnicalProbeConfigV1 = {
  blackdetect: { minDurationSec: 0.1, pictureBlackRatioTh: 0.98, pixelBlackTh: 0.1 },
  freezedetect: { noiseToleranceDb: -60, minDurationSec: 0.5 },
  silencedetect: { noiseFloorDb: -50, minDurationSec: 0.5 },
  cropdetect: { limit: 0.1, round: 2, resetCount: 0 },
  ebur128: { targetIntegratedLufs: -16, truePeakCeilingDb: -1, maxLoudnessRangeLu: 12 },
};

export const SCOPE: ProductionScopeRefV1 = {
  schemaVersion: 1,
  workspaceId: 'workspace',
  projectId: 'project',
  contentId: 'content',
  scopeKind: 'shot',
  sceneOrder: 1,
  shotId: 'shot_1',
  takeAssetId: null,
  assemblyId: null,
  contentRevision: 3,
  scriptRevision: 2,
};

export function makeIntent(
  options: {
    seconds?: number;
    fps?: 24 | 25 | 30;
    audio?: ShotIntentSnapshotRefV1['audioConstraint'];
  } = {},
): ShotIntentSnapshotRefV1 {
  const body = {
    schemaVersion: 1 as const,
    scope: SCOPE,
    shotSpecId: 'shs_fixture_1_1',
    shotSpecRevision: 1,
    targetDurationTicks: String((options.seconds ?? 6) * 1_000_000),
    aspectRatio: '9:16' as const,
    fps: options.fps ?? FPS,
    audioConstraint: options.audio ?? ('ambient_bed_allowed' as const),
    intentFlags: [],
  };
  return validateShotIntentSnapshotRef({ ...body, intentDigest: shotIntentSnapshotDigest(body) });
}

export type TakeSpec = {
  name: string;
  seconds: number;
  ordinal?: number;
  createdAt?: string;
  available?: boolean;
  tb?: { num: number; den: number };
};
export type Take = SegmentShotInputV1['takes'][number];
export function makeTake(spec: TakeSpec): Take {
  const tb = spec.tb ?? TB;
  return {
    assetId: `ast_${spec.name}`,
    sha256: sha(spec.name),
    jobCreatedAt: spec.createdAt ?? '2026-11-01T09:00:00.000Z',
    candidateOrdinal: spec.ordinal ?? 0,
    available: spec.available ?? true,
    sourceId: `src_${spec.name}`,
    probeDigest: sha(`probe_${spec.name}`),
    video: { endPTS: ticks(spec.seconds, tb), timebase: { ...tb } },
  };
}
export const assetOf = (take: Take): ProductionAssetRefV1 => ({
  schemaVersion: 1,
  assetId: take.assetId,
  sha256: take.sha256,
  assetRole: 'generated_take',
  mimeType: 'video/mp4',
  sizeBytes: 4096,
  probeDigest: take.probeDigest,
});

export type QCSpec = {
  /** FFmpeg-style detector logs parsed by M08's own parsers. */
  black?: string;
  freeze?: string;
  silence?: string;
  /** Additional findings (e.g. whole-clip kinds, INFO), schema-parsed. */
  extra?: Array<Omit<QCSignalFindingV1, 'findingId' | 'timebase'>>;
  /** Inspected end in seconds (incomplete coverage) — default: the whole clip. */
  inspectedUntil?: number;
  intent?: ShotIntentSnapshotRefV1;
};
export function makeQC(
  take: Take,
  intent: ShotIntentSnapshotRefV1,
  spec: QCSpec = {},
): SourceQCBundle {
  if (!take.sourceId || !take.video || !take.probeDigest) throw Error('fixture take has no source');
  const tb = take.video.timebase;
  const clipRange = {
    sourceId: take.sourceId,
    inPTS: '0',
    outPTS: take.video.endPTS,
    timebase: tb,
  };
  const findings: QCSignalFindingV1[] = [
    ...(spec.black ? parseBlackdetectOutput(spec.black, tb) : []),
    ...(spec.freeze ? parseFreezedetectOutput(spec.freeze, tb) : []),
    ...(spec.silence ? parseSilencedetectOutput(spec.silence, tb) : []),
    ...(spec.extra ?? []).map((f) => {
      const body = { ...f, timebase: tb };
      return qcSignalFindingV1Schema.parse({ findingId: `qcf_${editorSha256(body)}`, ...body });
    }),
  ];
  const scopedIntent = spec.intent ?? intent;
  const identityBody = {
    identityId: `qci_${take.assetId}`,
    workspaceId: SCOPE.workspaceId,
    sourceId: take.sourceId,
    assetId: take.assetId,
    assetSha256: take.sha256,
    probeDigest: take.probeDigest,
    scope: SCOPE,
    intentSnapshotDigest: scopedIntent.intentDigest,
    evaluationScope: 'shot_clip' as const,
    profileId: 'qc_profile',
    profileVersion: 1,
    profileDigest: computeQCProfileDigest(QC_CONFIG),
    toolDigest: TOOL_DIGEST,
  };
  const identity = {
    ...identityBody,
    identityDigest: computeQCAnalysisIdentityDigest(identityBody),
  };
  const inspected =
    spec.inspectedUntil === undefined
      ? [clipRange]
      : [{ ...clipRange, outPTS: ticks(spec.inspectedUntil, tb) }];
  const coverage = computeQCCoverageReport(clipRange, inspected);
  const body = {
    schemaVersion: 1 as const,
    attemptId: `qca_${take.assetId}`,
    identityDigest: identity.identityDigest,
    profileDigest: identity.profileDigest,
    toolDigest: identity.toolDigest,
    assetSha256: take.sha256,
    ebur128: null,
    cropBox: null,
    findings,
    samplingPlan: planAdaptiveTemporalSampling({
      clipRange,
      findings,
      maxDenseFramesPerWindow: 64,
      coarseSamplesTarget: 16,
      budgetMaxWindows: 128,
      fps: { num: scopedIntent.fps, den: 1 },
    }),
    coverage,
    technicalOutcome: deriveTechnicalOutcome(findings, coverage),
  };
  const report = { ...body, reportDigest: computeQCPass0ReportDigest(body) };
  // As StudioQCEvaluationService does: deterministic trims for edge black/freeze/silence only.
  const actions = report.findings
    .filter(
      (f) =>
        ['black_segment', 'freeze_segment', 'silence_segment'].includes(f.kind) &&
        (f.inPTS === clipRange.inPTS || f.outPTS === clipRange.outPTS),
    )
    .map((f, i) =>
      buildTechnicalTrimRepairActionRef(
        `qcr_${take.assetId}_${String(i)}`,
        f,
        [f.kind],
        f.timebase,
      ),
    );
  const envelope = buildPass0QCFeedbackEnvelope(
    identity,
    report,
    actions,
    CREATED_AT,
    assetOf(take),
  );
  const evidence: QCEvidenceArtifactV1[] = [
    {
      evidenceId: `qce_${take.assetId}`,
      assetId: take.assetId,
      sha256: take.sha256,
      sizeBytes: 4096,
      sourceRange: clipRange,
      coverage: 'full_motion',
      detectorName: 'ffmpeg_signal_v1',
      detectorVersion: QC_SIGNAL_DETECTOR_VERSION,
    },
  ];
  return { identity, report, envelope, evidence };
}

export function makeSegment(
  take: Take,
  id: string,
  inSeconds = 0,
  outSeconds?: number,
  options: { revision?: number; archived?: boolean } = {},
): SegmentShotInputV1['segments'][number] {
  if (!take.sourceId || !take.video) throw Error('fixture take has no source');
  return {
    segmentId: id,
    revision: options.revision ?? 1,
    archived: options.archived ?? false,
    sourceId: take.sourceId,
    inPTS: ticks(inSeconds, take.video.timebase),
    outPTS: outSeconds === undefined ? take.video.endPTS : ticks(outSeconds, take.video.timebase),
    timebase: { ...take.video.timebase },
    streams: [0],
  };
}

export function makeShot(
  takes: Take[],
  segments: SegmentShotInputV1['segments'] = [],
  options: { choice?: string | null; hasActiveAssembly?: boolean } = {},
): SegmentShotInputV1 {
  return {
    schemaVersion: 1,
    shotKey: 'shot_1',
    choiceAssetId: options.choice ?? null,
    hasActiveAssembly: options.hasActiveAssembly ?? true,
    takes,
    segments,
  };
}

const DECISION_REF = {
  decisionId: 'person_decision_1',
  decidedBy: 'person_po',
  decidedAt: CREATED_AT,
  revision: 1,
  decisionDigest: sha('person_decision_1'),
};
export function makeObservation(
  take: Take,
  intent: ShotIntentSnapshotRefV1,
  spec: {
    from: number;
    to: number;
    axis: SegmentAxis;
    verdict: 'SUPPORTED' | 'CONTRADICTED';
    id?: string;
  },
): HumanSegmentObservationV1 {
  if (!take.sourceId || !take.video) throw Error('fixture take has no source');
  const body = {
    schemaVersion: 1 as const,
    observationId: spec.id ?? `obs_${take.assetId}_${spec.axis}_${spec.verdict.toLowerCase()}`,
    intentSnapshotDigest: intent.intentDigest,
    sourceId: take.sourceId,
    inPTS: ticks(spec.from, take.video.timebase),
    outPTS: ticks(spec.to, take.video.timebase),
    timebase: { ...take.video.timebase },
    axis: spec.axis,
    verdict: spec.verdict,
    decisionRef: DECISION_REF,
  };
  return { ...body, observationDigest: computeObservationDigest(body) };
}

export function makeBriefAction(
  actionId: string,
  actionKind:
    | 'prompt_constraint_patch'
    | 'keyframe_reanchor'
    | 'controlled_regeneration'
    | 'script_beat_split',
  targetDefects: string[],
): QCRepairActionRefV1 {
  const body = {
    schemaVersion: 1 as const,
    actionId,
    tier: 3 as const,
    actionKind,
    executionBoundary: 'm09_repair_brief_only' as const,
    mappedEditorOperationKind: null,
    requiresHumanApproval: true,
    requiresPostRepairReQC: true as const,
    targetDefects,
    faultRangeTicks: null,
  };
  return validateQCRepairActionRef({ ...body, actionDigest: qcRepairActionRefDigest(body) });
}

/** FIXTURE ONLY: a Gate 2-shaped or human envelope. It certifies nothing (ROADMAP Gate 2). */
export function makeSemanticEnvelope(
  take: Take,
  intent: ShotIntentSnapshotRefV1,
  spec: {
    verdict: QCFeedbackEnvelopeV1['cinematicVerdict'];
    defects?: string[];
    evaluator?: QCFeedbackEnvelopeV1['evaluatorProvenance']['evaluatorKind'];
    independent?: boolean;
    actions?: QCRepairActionRefV1[];
    id?: string;
  },
): QCFeedbackEnvelopeV1 {
  const evaluator = spec.evaluator ?? 'multimodal_vlm_v1';
  const pass = spec.verdict === 'CINEMATIC_PASS';
  const body = {
    schemaVersion: 1 as const,
    envelopeId: spec.id ?? `qce_sem_${take.assetId}`,
    scope: SCOPE,
    evaluatedAsset: assetOf(take),
    intentSnapshotDigest: intent.intentDigest,
    technicalOutcome: 'TECHNICAL_PASS' as const,
    cinematicVerdict: spec.verdict,
    releaseEligible: false,
    grantsCapabilityCertification: false as const,
    authorizesAutoPromotionOrRepair: false as const,
    highestCompletedPass: pass ? (4 as const) : (2 as const),
    evaluationScope: 'shot_clip' as const,
    defectCodes: pass ? [] : (spec.defects ?? []),
    recommendedActions: pass ? [] : (spec.actions ?? []),
    evaluatorProvenance: {
      evaluatorKind: evaluator,
      toolDigest: sha(`evaluator_${evaluator}`),
      independentFromGenerator: spec.independent ?? true,
      humanDecisionRef: evaluator === 'human_override_v1' ? DECISION_REF : null,
    },
    createdAt: CREATED_AT,
  };
  return validateQCFeedbackEnvelope({ ...body, envelopeDigest: qcFeedbackEnvelopeDigest(body) });
}

/** A shot assembly snapshot with one video clip on `segment` at the intent fps. */
export function makeTarget(
  segment: SegmentShotInputV1['segments'][number],
  bound: Array<{ take: Take; segment: SegmentShotInputV1['segments'][number] }>,
  options: {
    fps?: number;
    profileDigest: string;
    clip?: Partial<TimelineDocumentV1['clips'][number]>;
  },
): { request: EditProposalProducerRequestV1; clipId: string } {
  const fps = { num: options.fps ?? FPS, den: 1 };
  const document: TimelineDocumentV1 = {
    schemaVersion: 1,
    output: {
      presetId: 'vertical',
      presetVersion: 1,
      fps,
      width: 1080,
      height: 1920,
      sampleRate: 48000,
      quantization: 'first_frame_at_or_after',
    },
    tracks: [
      {
        id: 'track_v',
        revision: 1,
        archived: false,
        kind: 'video',
        order: 0,
        enabled: true,
        locked: false,
        compositionGroupId: null,
        gainDb: 0,
        muted: false,
        fades: { in: null, out: null },
        audioRole: 'source',
        opacityFades: { in: null, out: null },
      },
    ],
    clips: [
      {
        id: 'clip_shot',
        revision: 1,
        archived: false,
        trackId: 'track_v',
        segmentId: segment.segmentId,
        segmentRevision: segment.revision,
        sourceInPTS: segment.inPTS,
        sourceOutPTS: segment.outPTS,
        startFrame: '0',
        durationFrames: String(
          editorFrame(segment.outPTS, segment.timebase, fps) -
            editorFrame(segment.inPTS, segment.timebase, fps),
        ),
        streams: [0],
        lanes: ['video'],
        linkedGroupId: null,
        splitFromClipId: null,
        compositionGroupId: null,
        enabled: true,
        locked: false,
        speed: { num: 1, den: 1 },
        gainDb: 0,
        muted: false,
        fades: { in: null, out: null },
        audioRole: 'source',
        opacityFades: { in: null, out: null },
        fit: { mode: 'contain', crop: { x: 0, y: 0, width: 1, height: 1 }, background: '#000000' },
        origin: null,
        ...options.clip,
      },
    ],
    linkedGroups: [],
    markers: [],
    ducking: [],
    transitions: [],
    compositionGroups: [],
  };
  const sourceBindings: EditorProposalSourceBinding[] = bound.map(({ take, segment: s }) => ({
    sourceId: s.sourceId,
    sourceKind: 'generated_take',
    assetId: take.assetId,
    sha256: take.sha256,
    probeDigest: take.probeDigest ?? sha('none'),
    segmentId: s.segmentId,
    segmentRevision: s.revision,
    scopeBindingDigest: sha('scope_binding'),
  }));
  return {
    clipId: 'clip_shot',
    request: {
      requestId: 'req_m09d_1',
      targetSnapshot: {
        contentId: 'content',
        assemblyId: 'assembly_shot',
        assemblyRevision: 1,
        timelineId: 'timeline_shot',
        timelineRevision: 4,
        documentDigest: editorSha256(document),
        document,
      },
      sourceBindings,
      profileDigest: options.profileDigest,
      findingsRefs: [],
      cancellation: { cancelled: false },
    },
  };
}

/* ---------------------------------------------------------------------------------------------
 * WS-M09D Slice 2 fixtures (N1 anchors and beats, N5 linked groups). Synthetic; no media.
 * ------------------------------------------------------------------------------------------- */

export type ProvenanceSpec =
  { kind: 'human' } | { kind: 'vlm'; independent?: boolean } | { kind: 'fixture'; id?: string };
export function makeProvenance(spec: ProvenanceSpec = { kind: 'human' }): SiEvidenceProvenanceV1 {
  if (spec.kind === 'human') return { kind: 'human', decisionRef: DECISION_REF };
  if (spec.kind === 'vlm')
    return {
      kind: 'vlm',
      evaluatorKind: 'multimodal_vlm_v1',
      toolDigest: sha('evaluator_multimodal_vlm_v1'),
      independentFromGenerator: spec.independent ?? true,
    };
  return { kind: 'fixture', fixtureId: spec.id ?? 'fixture_anchor' };
}

/** An event anchor at a native tick of the take's source. */
export function makeAnchor(
  take: Take,
  intent: ShotIntentSnapshotRefV1,
  spec: {
    pts: string;
    kind?: SegmentEventAnchorV1['kind'];
    provenance?: ProvenanceSpec;
    id?: string;
  },
): SegmentEventAnchorV1 {
  if (!take.sourceId || !take.video) throw Error('fixture take has no source');
  const body = {
    schemaVersion: 1 as const,
    anchorId: spec.id ?? `anc_${take.assetId}`,
    intentSnapshotDigest: intent.intentDigest,
    sourceId: take.sourceId,
    pts: spec.pts,
    timebase: { ...take.video.timebase },
    kind: spec.kind ?? ('visual_impact' as const),
    provenance: makeProvenance(spec.provenance),
  };
  return { ...body, anchorDigest: computeAnchorDigest(body) };
}

/** An evidenced required narrative beat `[inPTS, outPTS)` on the take's source. */
export function makeBeat(
  take: Take,
  intent: ShotIntentSnapshotRefV1,
  spec: { inPTS: string; outPTS: string; provenance?: ProvenanceSpec; id?: string },
): SegmentRequiredBeatV1 {
  if (!take.sourceId || !take.video) throw Error('fixture take has no source');
  const body = {
    schemaVersion: 1 as const,
    beatId: spec.id ?? `beat_${take.assetId}`,
    intentSnapshotDigest: intent.intentDigest,
    sourceId: take.sourceId,
    inPTS: spec.inPTS,
    outPTS: spec.outPTS,
    timebase: { ...take.video.timebase },
    provenance: makeProvenance(spec.provenance),
  };
  return { ...body, beatDigest: computeBeatDigest(body) };
}

/**
 * N5: adds an audio track and an audio clip linked to the target's video clip (same segment,
 * bounds, position and duration unless `audio` overrides them), and re-signs the snapshot.
 */
export function withLinkedAudio(
  target: { request: EditProposalProducerRequestV1; clipId: string },
  audio: Partial<TimelineDocumentV1['clips'][number]> = {},
): { request: EditProposalProducerRequestV1; clipId: string } {
  const document = structuredClone(target.request.targetSnapshot.document);
  const video = document.clips.find((c) => c.id === target.clipId);
  const videoTrack = document.tracks.find((t) => t.id === video?.trackId);
  if (!video || !videoTrack) throw Error('fixture target has no clip');
  document.tracks.push({ ...videoTrack, id: 'track_a', kind: 'audio', order: 1 });
  video.linkedGroupId = 'lg_shot';
  document.clips.push({
    ...structuredClone(video),
    id: 'clip_shot_audio',
    trackId: 'track_a',
    lanes: ['audio'],
    ...audio,
  });
  document.linkedGroups.push({ id: 'lg_shot', clipIds: [video.id, 'clip_shot_audio'] });
  return {
    clipId: target.clipId,
    request: {
      ...target.request,
      targetSnapshot: {
        ...target.request.targetSnapshot,
        document,
        documentDigest: editorSha256(document),
      },
    },
  };
}
