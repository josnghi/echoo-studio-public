import { z } from 'zod';
import { qcTemporalRangeV1Schema } from './cinematic-qc';
import type { PromptRepairRoutingV1 } from './prompt-package';
import { qcFeedbackEnvelopeV1Schema } from './production-boundary';
import {
  editorDigest,
  editorId,
  editorInteger,
  editorRational,
  editorRevision,
  editorSignedTicks,
  editorTicks,
  editProposalV1Schema,
} from './studio-editor';

/*
 * WS-M09D Slice 1 — segment intelligence, take comparison and the proposal-only director decision,
 * in memory.
 *
 * M08 owns technical and cinematic evidence (PO Q-D1); M07 owns the timeline (it alone executes
 * operations). Everything here is a reviewable proposal or a brief: nothing applies a proposal,
 * creates a segment or assembly, approves, enqueues or generates (AGENTS.md Rule 12, D-199). No field
 * carries free text: reasons, categories and risks are closed tokens that copy 1:1 into
 * `EditProposalV1` reasons and uncertainty (D-227). A technically clean range is never labelled
 * cinematically acceptable: acceptance needs `SUPPORTED` axes, which only Gate 2 or a person can give.
 */

export const SEGMENT_INTELLIGENCE_VERSION = 1;
export const SI_MAX_TAKES = 64;
export const SI_MAX_SEGMENTS = 512;
export const SI_MAX_CANDIDATES = 512;
export const SI_MAX_OBSERVATIONS = 256;
export const SI_MAX_ENVELOPES = 128;
export const SI_MAX_HISTORY = 64;
/** PO Q-D4: the regeneration margin above the editorial duration, in microseconds (+1 s). */
export const SI_GENERATION_MARGIN_MICROSECONDS = 1_000_000n;
/** Canonical microseconds (PO Q1 / D-228), the same as `QC_CANONICAL_MICROSECOND_TIMEBASE`. */
export const SI_MICROSECOND_TIMEBASE = { num: 1, den: 1_000_000 } as const;

/** Closed data token: a subset of `editorId`, so it copies into `EditProposalV1.reasons`. */
export const siToken = z.string().regex(/^[a-z0-9_]{2,64}$/u);

export const SI_AXES = ['action', 'continuity', 'camera', 'motion'] as const;
export type SegmentAxis = (typeof SI_AXES)[number];
export const SI_AXIS_VERDICTS = ['SUPPORTED', 'CONTRADICTED', 'UNCERTAIN'] as const;
export type SegmentAxisVerdict = (typeof SI_AXIS_VERDICTS)[number];
export const SI_TECHNICAL_STATUSES = ['CLEAN', 'UNINSPECTED', 'NO_EVIDENCE'] as const;
export type SegmentTechnicalStatus = (typeof SI_TECHNICAL_STATUSES)[number];

/** M08 Pass 0 kinds that make a range unusable; `silence_segment` only when sound is wanted. */
export const SI_EXCLUDING_FINDING_KINDS = [
  'black_segment',
  'freeze_segment',
  'silence_segment',
  'pts_discontinuity',
] as const;
/** Whole-clip M08 kinds: fixed by `setFit`/`setMix`, never by selection; they become risks. */
export const SI_WHOLE_CLIP_RISK_KINDS = {
  crop_letterbox_mismatch: 'crop_letterbox_risk',
  loudness_out_of_bounds: 'loudness_risk',
  true_peak_clip: 'true_peak_risk',
} as const;
/** M09B input-material findings that become risks on a take; they never move an axis. */
export const SI_MATERIAL_RISK_CODES = {
  IDENTITY_ASSET_DIVERGES: 'identity_input_risk',
  WARDROBE_ASSET_CHANGES_IN_SCENE: 'continuity_input_risk',
  LOCATION_ASSET_CHANGES_IN_SCENE: 'continuity_input_risk',
} as const;
export const SI_RISK_TOKENS = [
  'zero_handle',
  'identity_input_risk',
  'continuity_input_risk',
  'crop_letterbox_risk',
  'loudness_risk',
  'true_peak_risk',
] as const;
export type SegmentRiskToken = (typeof SI_RISK_TOKENS)[number];

/**
 * Semantic defect codes M09D reads from Gate 2 / human envelopes, mapped to an axis. M08 has not
 * published a semantic vocabulary yet (discovery report §6 R1): this table is M09D's consumption
 * mapping, never a producer, and any other code moves no axis (WS-M09D-KI).
 */
export const SI_SEMANTIC_DEFECT_AXES = {
  action_mismatch: 'action',
  identity_drift: 'continuity',
  wardrobe_change: 'continuity',
  location_mismatch: 'continuity',
  continuity_break: 'continuity',
  camera_intent_mismatch: 'camera',
  motion_implausible: 'motion',
} as const satisfies Record<string, SegmentAxis>;
/** Evaluators whose envelopes may move an axis. Signal and heuristic evaluators never do. */
export const SI_SEMANTIC_EVALUATORS = ['multimodal_vlm_v1', 'human_override_v1'] as const;

export const SI_CRITERIA = ['C1', 'C2', 'C3', 'C4', 'C5', 'C6', 'C7'] as const;
/**
 * Slice 1 placement is a deterministic fallback (PO Q-D3). Slice 2 (N1, KI-294) adds `event`: a
 * window centred on a supplied evidence anchor, basis `evidence_anchor`. An anchor places a window
 * only; it never changes a technical status or an axis verdict.
 */
export const SI_WINDOW_ANCHORS = ['head', 'centre', 'tail', 'event'] as const;
export const SI_WINDOW_PLACEMENT_BASES = ['deterministic_fallback', 'evidence_anchor'] as const;
/** Slice 2 (N1): what an evidence anchor marks in the source. Closed. */
export const SI_ANCHOR_KINDS = ['visual_impact', 'action_peak', 'beat_onset'] as const;
/** Slice 2 (N1): who supplied an anchor or a beat. `vlm` only when independent of the generator. */
export const SI_EVIDENCE_PROVENANCE_KINDS = ['human', 'vlm', 'fixture'] as const;
/**
 * Slice 2 (N5, KI-295): named M07-target refusals for linked video+audio groups. A linked group is
 * trimmed as a whole only when every member has identical bounds; otherwise it is refused by name.
 */
export const SI_LINKED_GROUP_REFUSALS = [
  'linked_group_diverges',
  'linked_group_replace_unsupported',
] as const;
/** Slice 2 (N1): a window that cannot keep every evidenced required beat abstains by this name. */
export const SI_BEAT_ABSTENTION = 'required_beat_uncoverable' as const;

export const SI_OUTCOMES = [
  'TECHNICAL_PREFERENCE_REVIEW',
  'SEMANTICALLY_SUPPORTED_REVIEW',
  'INSUFFICIENT_FOOTAGE',
  'NO_DECISION',
] as const;
export type SegmentSelectionOutcome = (typeof SI_OUTCOMES)[number];
export const SI_PERSON_ACTIONS = ['create_segment', 'create_shot_assembly'] as const;
export const SI_REPAIR_ROUTES = [
  'm07_select_trim',
  'm07_alternate_take',
  'm09b_material',
  'm09c_prompt',
  'm09a_blueprint',
  'new_generation_rule12',
  'human_review',
] as const;
export type SegmentRepairRoute = (typeof SI_REPAIR_ROUTES)[number];
export const SI_STOP_REASONS = [
  'ATTEMPTS_EXHAUSTED',
  'REPAIR_NOT_CONVERGING',
  'UNCERTAIN_NOT_RETRIED',
  'SEMANTIC_DEFECT_UNEVALUATED',
] as const;
export const SI_PROVIDER_DURATION = z.string().regex(/^[1-9][0-9]{0,4}s$/u);

export const SEGMENT_INTELLIGENCE_REASONS = [
  'INPUT_INVALID',
  'PROFILE_INVALID',
  'INTENT_INVALID',
  'QC_AMBIGUOUS',
  'OBSERVATION_INVALID',
  'ENVELOPE_INVALID',
  'HISTORY_INVALID',
  'TIMEBASE_INVALID',
  'DIGEST_MISMATCH',
  'GENERATION_DURATION_UNAVAILABLE',
  /** Slice 2 (N1): an anchor or beat is malformed, stale, unbound or not independent. */
  'ANCHOR_INVALID',
  /** Slice 2 (N1): an anchor on the chosen source lies outside its usable range (never a head fallback). */
  'ANCHOR_OUTSIDE_RANGE',
] as const;
export type SegmentIntelligenceReason = (typeof SEGMENT_INTELLIGENCE_REASONS)[number];
export class SegmentIntelligenceError extends Error {
  public constructor(
    public readonly code: SegmentIntelligenceReason,
    public readonly ids: readonly string[] = [],
  ) {
    super(code);
    this.name = 'SegmentIntelligenceError';
  }
}

const rangeShape = {
  sourceId: editorId,
  inPTS: editorTicks,
  outPTS: editorTicks,
  timebase: editorRational,
};
const ordered = (v: { inPTS: string; outPTS: string }) => BigInt(v.outPTS) > BigInt(v.inPTS);

/* ---------------------------------------------------------------------------------------------
 * Inputs
 * ------------------------------------------------------------------------------------------- */

/**
 * PO Q-D3 profile. The criteria order is fixed in v1 (the person's current choice is C6, below clean
 * margin); `regenerationBriefLimit` counts M09D regeneration briefs only, never generations (PO Q-D6).
 */
export const segmentSelectionProfileV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    profileId: editorId,
    profileVersion: editorRevision,
    handleFrames: editorInteger.max(10_000),
    requiredAxes: z.array(z.enum(SI_AXES)).min(1).max(SI_AXES.length),
    criteriaOrder: z.tuple([
      z.literal('C1'),
      z.literal('C2'),
      z.literal('C3'),
      z.literal('C4'),
      z.literal('C5'),
      z.literal('C6'),
      z.literal('C7'),
    ]),
    windowAnchor: z.literal('head'),
    regenerationBriefLimit: z.number().int().min(1).max(2),
    profileDigest: editorDigest,
  })
  .strict()
  .refine((v) => new Set(v.requiredAxes).size === v.requiredAxes.length, {
    path: ['requiredAxes'],
  });
export type SegmentSelectionProfileV1 = z.infer<typeof segmentSelectionProfileV1Schema>;

/** The subset of `EditorLibraryShotView` M09D reads, plus each take's probe result digest. */
export const segmentShotInputV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    shotKey: editorId,
    choiceAssetId: editorId.nullable(),
    hasActiveAssembly: z.boolean(),
    takes: z
      .array(
        z
          .object({
            assetId: editorId,
            sha256: editorDigest,
            jobCreatedAt: z.iso.datetime(),
            candidateOrdinal: editorInteger,
            available: z.boolean(),
            sourceId: editorId.nullable(),
            /** The verified probe's result digest (an `EditorProposalSourceBinding.probeDigest`). */
            probeDigest: editorDigest.nullable(),
            video: z.object({ endPTS: editorTicks, timebase: editorRational }).strict().nullable(),
          })
          .strict(),
      )
      .max(SI_MAX_TAKES),
    segments: z
      .array(
        z
          .object({
            segmentId: editorId,
            revision: editorRevision,
            archived: z.boolean(),
            ...rangeShape,
            streams: z.array(editorInteger).min(1).max(16),
          })
          .strict()
          .refine(ordered, { path: ['outPTS'] }),
      )
      .max(SI_MAX_SEGMENTS),
  })
  .strict();
export type SegmentShotInputV1 = z.infer<typeof segmentShotInputV1Schema>;

/** The D-227 envelope's `humanDecisionRef` shape, reused (PO Q-D2). */
export const siHumanDecisionRefSchema =
  qcFeedbackEnvelopeV1Schema.shape.evaluatorProvenance.shape.humanDecisionRef.unwrap();

/** PO Q-D2: a range-level human observation, an M09D input record (fixtures only in Slice 1). */
export const humanSegmentObservationV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    observationId: editorId,
    intentSnapshotDigest: editorDigest,
    ...rangeShape,
    axis: z.enum(SI_AXES),
    verdict: z.enum(['SUPPORTED', 'CONTRADICTED']),
    decisionRef: siHumanDecisionRefSchema,
    observationDigest: editorDigest,
  })
  .strict()
  .refine(ordered, { path: ['outPTS'] });
export type HumanSegmentObservationV1 = z.infer<typeof humanSegmentObservationV1Schema>;

/**
 * Slice 2 (N1): who supplied an anchor or a beat. `human` reuses the D-227 `humanDecisionRef`;
 * `vlm` is accepted only with `independentFromGenerator: true` (Slice 1's semantic rule, PO
 * 2026-11-03); `fixture` marks a synthetic test anchor and is recorded as an assumption.
 */
export const siEvidenceProvenanceV1Schema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('human'), decisionRef: siHumanDecisionRefSchema }).strict(),
  z
    .object({
      kind: z.literal('vlm'),
      evaluatorKind: z.literal('multimodal_vlm_v1'),
      toolDigest: editorDigest,
      independentFromGenerator: z.boolean(),
    })
    .strict(),
  z.object({ kind: z.literal('fixture'), fixtureId: editorId }).strict(),
]);
export type SiEvidenceProvenanceV1 = z.infer<typeof siEvidenceProvenanceV1Schema>;

/** Slice 2 (N1): an event anchor — one tick in the source's native timebase. */
export const segmentEventAnchorV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    anchorId: editorId,
    intentSnapshotDigest: editorDigest,
    sourceId: editorId,
    pts: editorTicks,
    timebase: editorRational,
    kind: z.enum(SI_ANCHOR_KINDS),
    provenance: siEvidenceProvenanceV1Schema,
    anchorDigest: editorDigest,
  })
  .strict();
export type SegmentEventAnchorV1 = z.infer<typeof segmentEventAnchorV1Schema>;

/** Slice 2 (N1, PO 2026-11-03): an evidenced narrative beat a window must keep whole, `[in, out)`. */
export const segmentRequiredBeatV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    beatId: editorId,
    intentSnapshotDigest: editorDigest,
    ...rangeShape,
    provenance: siEvidenceProvenanceV1Schema,
    beatDigest: editorDigest,
  })
  .strict()
  .refine(ordered, { path: ['outPTS'] });
export type SegmentRequiredBeatV1 = z.infer<typeof segmentRequiredBeatV1Schema>;

/** A take generated from materials that carry an M09B finding (caller-supplied lineage, report I4). */
export const takeMaterialRiskV1Schema = z
  .object({
    assetId: editorId,
    planDigest: editorDigest,
    code: z.enum(
      Object.keys(SI_MATERIAL_RISK_CODES) as [
        keyof typeof SI_MATERIAL_RISK_CODES,
        ...(keyof typeof SI_MATERIAL_RISK_CODES)[],
      ],
    ),
  })
  .strict();
export type TakeMaterialRiskV1 = z.infer<typeof takeMaterialRiskV1Schema>;

/* ---------------------------------------------------------------------------------------------
 * Outputs
 * ------------------------------------------------------------------------------------------- */

export const evidenceRefV1Schema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('qc_pass0'),
      reportDigest: editorDigest,
      findingIds: z.array(editorId).max(512),
    })
    .strict(),
  z
    .object({
      kind: z.literal('qc_envelope'),
      envelopeDigest: editorDigest,
      evaluatorKind: siToken,
      highestCompletedPass: z.number().int().min(0).max(4),
    })
    .strict(),
  z
    .object({
      kind: z.literal('human_observation'),
      observationDigest: editorDigest,
      decisionRef: siHumanDecisionRefSchema,
    })
    .strict(),
  z
    .object({ kind: z.literal('material_finding'), planDigest: editorDigest, code: editorId })
    .strict(),
]);
export type EvidenceRefV1 = z.infer<typeof evidenceRefV1Schema>;

/** Native range (PO Q1: native PTS stays native) plus its derived, inward-rounded µs view. */
export const segmentRangeV1Schema = z
  .object({
    ...rangeShape,
    microseconds: z.object({ inPTS: editorTicks, outPTS: editorTicks }).strict(),
    outputFrames: editorTicks,
  })
  .strict()
  .refine(ordered, { path: ['outPTS'] });
export type SegmentRangeV1 = z.infer<typeof segmentRangeV1Schema>;

const axisRecord = <T extends z.ZodType>(value: T) =>
  z.object({ action: value, continuity: value, camera: value, motion: value }).strict();

export const segmentCandidateV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    candidateId: editorId,
    assetId: editorId,
    assetSha256: editorDigest,
    range: segmentRangeV1Schema,
    containingSegment: z
      .object({ segmentId: editorId, segmentRevision: editorRevision })
      .strict()
      .nullable(),
    technical: z
      .object({
        status: z.enum(SI_TECHNICAL_STATUSES),
        coverageRatio: z.number().finite().min(0).max(1),
        unknownMicroseconds: editorTicks,
        excludedFindingIds: z.array(editorId).max(512),
        reasons: z.array(siToken).max(32),
        evidence: z.array(evidenceRefV1Schema).max(8),
      })
      .strict(),
    axes: axisRecord(z.enum(SI_AXIS_VERDICTS)),
    axisEvidence: axisRecord(z.array(evidenceRefV1Schema).max(SI_MAX_OBSERVATIONS)),
    risks: z.array(z.enum(SI_RISK_TOKENS)).max(SI_RISK_TOKENS.length),
    riskEvidence: z.array(evidenceRefV1Schema).max(64),
    /** Proven defect tokens on this take: excluding M08 kinds and contradicted-axis codes. */
    defects: z.array(siToken).max(32),
  })
  .strict();
export type SegmentCandidateV1 = z.infer<typeof segmentCandidateV1Schema>;

export const criteriaVectorV1Schema = z
  .object({
    C1: z.boolean(),
    C2: editorInteger,
    C3: editorInteger,
    C4: editorInteger,
    C5: editorSignedTicks,
    C6: z.boolean(),
    C7: z
      .object({
        jobCreatedAt: z.iso.datetime(),
        candidateOrdinal: editorInteger,
        candidateId: editorId,
      })
      .strict(),
  })
  .strict();
export type CriteriaVectorV1 = z.infer<typeof criteriaVectorV1Schema>;

export const takeComparisonV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    intentSnapshotDigest: editorDigest,
    profile: z
      .object({ profileId: editorId, profileVersion: editorRevision, profileDigest: editorDigest })
      .strict(),
    required: z
      .object({
        microseconds: editorTicks,
        frames: editorTicks,
        fps: editorRational,
        handleFrames: editorTicks,
      })
      .strict(),
    candidates: z.array(segmentCandidateV1Schema).max(SI_MAX_CANDIDATES),
    /** Takes that yield no candidate range (unavailable, or no verified video span). */
    excludedTakes: z
      .array(z.object({ assetId: editorId, reason: siToken }).strict())
      .max(SI_MAX_TAKES),
    ranking: z
      .array(
        z
          .object({
            candidateId: editorId,
            eligible: z.boolean(),
            criteria: criteriaVectorV1Schema,
            reasons: z.array(siToken).max(32),
          })
          .strict(),
      )
      .max(SI_MAX_CANDIDATES),
    comparisonDigest: editorDigest,
  })
  .strict();
export type TakeComparisonV1 = z.infer<typeof takeComparisonV1Schema>;

export const segmentWindowV1Schema = z
  .object({
    range: segmentRangeV1Schema,
    anchor: z.enum(SI_WINDOW_ANCHORS),
    /** `deterministic_fallback` is never a cinematic finding (PO Q-D3); `evidence_anchor` is Slice 2. */
    basis: z.enum(SI_WINDOW_PLACEMENT_BASES),
    /** Slice 2 (N1): present exactly when `basis` is `evidence_anchor`. */
    evidence: z
      .object({
        anchorId: editorId,
        anchorDigest: editorDigest,
        anchorPTS: editorTicks,
        provenance: z.enum(SI_EVIDENCE_PROVENANCE_KINDS),
        beatIds: z.array(editorId).max(SI_MAX_OBSERVATIONS),
      })
      .strict()
      .optional(),
  })
  .strict()
  .refine(
    (v) =>
      (v.basis === 'evidence_anchor') === (v.anchor === 'event') &&
      (v.basis === 'evidence_anchor') === (v.evidence !== undefined),
    { path: ['basis'] },
  );
export type SegmentWindowV1 = z.infer<typeof segmentWindowV1Schema>;

const durationShape = z
  .object({
    frames: editorTicks,
    fps: z.object({ num: editorRevision, den: editorRevision }).strict(),
  })
  .strict();

export const segmentSelectionDecisionV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    decisionId: editorId,
    intentSnapshotDigest: editorDigest,
    comparisonDigest: editorDigest,
    profileDigest: editorDigest,
    outcome: z.enum(SI_OUTCOMES),
    chosen: z
      .object({
        candidateId: editorId,
        assetId: editorId,
        window: segmentWindowV1Schema,
        alternativeWindows: z.array(segmentWindowV1Schema).max(2),
      })
      .strict()
      .nullable(),
    alternatives: z.array(editorId).max(SI_MAX_CANDIDATES),
    m07: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('proposal'), proposal: editProposalV1Schema }).strict(),
      z
        .object({
          kind: z.literal('insufficient'),
          reason: z.literal('INSUFFICIENT_FOOTAGE'),
          requiredDuration: durationShape,
          availableDuration: durationShape,
        })
        .strict(),
      z
        .object({
          kind: z.literal('person_action'),
          action: z.enum(SI_PERSON_ACTIONS),
          range: qcTemporalRangeV1Schema.nullable(),
        })
        .strict(),
      z.object({ kind: z.literal('none'), reasons: z.array(editorId).max(32) }).strict(),
    ]),
    uncertainty: z
      .object({
        categories: z.array(siToken).max(32),
        missingEvidence: z.array(siToken).max(64),
        assumptions: z.array(siToken).max(32),
      })
      .strict(),
    requiredValidation: z.array(z.enum(['human_review', 'post_repair_reqc'])).max(2),
    executionBoundary: z.literal('m09d_proposal_only'),
    createdAt: z.iso.datetime(),
    decisionDigest: editorDigest,
  })
  .strict()
  .refine(
    (v) =>
      (v.chosen === null) === (v.outcome === 'INSUFFICIENT_FOOTAGE' || v.outcome === 'NO_DECISION'),
    { path: ['chosen'] },
  )
  .refine((v) => (v.outcome === 'INSUFFICIENT_FOOTAGE') === (v.m07.kind === 'insufficient'), {
    path: ['m07'],
  });
export type SegmentSelectionDecisionV1 = z.infer<typeof segmentSelectionDecisionV1Schema>;

const defectToken = z.string().regex(/^[a-z0-9_]{2,64}$/u);

export const directorRepairBriefV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    briefId: editorId,
    /** Same inputs ⇒ same key; a prior brief with this key is returned unchanged (no new attempt). */
    idempotencyKey: editorDigest,
    intentSnapshotDigest: editorDigest,
    decisionDigest: editorDigest,
    profileDigest: editorDigest,
    sourceEnvelopeDigests: z.array(editorDigest).max(SI_MAX_ENVELOPES),
    route: z.enum(SI_REPAIR_ROUTES),
    /** `routeRepairActions` (M09C) over the envelope that triggered a brief-only rung, if any. */
    routing: z.custom<PromptRepairRoutingV1>((v) => typeof v === 'object').nullable(),
    addressedDefects: z.array(defectToken).max(32),
    knownTakeAssetIds: z.array(editorId).max(SI_MAX_TAKES),
    attempt: z
      .object({
        priorRegenerationBriefs: editorInteger,
        /** Brief limit, never a generation count (PO Q-D6). */
        regenerationBriefLimit: editorRevision,
        limitSources: z
          .object({
            profile: editorRevision,
            authorizedMaxAttempts: editorRevision.nullable(),
            maxAttemptCount: editorRevision.nullable(),
          })
          .strict(),
        ordinal: editorRevision.nullable(),
        priorBriefIds: z.array(editorId).max(SI_MAX_HISTORY),
      })
      .strict(),
    generation: z
      .object({
        editorialMicroseconds: editorTicks,
        marginMicroseconds: z.literal('1000000'),
        proposedProviderDuration: SI_PROVIDER_DURATION,
        quantity: z.literal(1),
        packageDigest: editorDigest.nullable(),
        manifestDigest: editorDigest.nullable(),
        approval: z.literal('rule12_individual'),
        executionBoundary: z.literal('m09d_regeneration_brief_only'),
      })
      .strict()
      .nullable(),
    stopReason: z.enum(SI_STOP_REASONS).nullable(),
    reasons: z.array(siToken).max(32),
    requiresHumanApproval: z.literal(true),
    executionBoundary: z.literal('m09d_repair_brief_only'),
    briefDigest: editorDigest,
  })
  .strict()
  .refine(
    (v) =>
      (v.generation !== null) === (v.route === 'new_generation_rule12' && v.stopReason === null),
    { path: ['generation'] },
  )
  .refine((v) => (v.attempt.ordinal !== null) === (v.generation !== null), {
    path: ['attempt', 'ordinal'],
  })
  .refine((v) => v.stopReason === null || v.route === 'human_review', { path: ['stopReason'] });
export type DirectorRepairBriefV1 = z.infer<typeof directorRepairBriefV1Schema>;
