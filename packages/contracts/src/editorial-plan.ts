import { z } from 'zod';
import {
  directorRepairBriefV1Schema,
  evidenceRefV1Schema,
  segmentRangeV1Schema,
  segmentSelectionDecisionV1Schema,
  siEvidenceProvenanceV1Schema,
  siToken,
  SI_EVIDENCE_PROVENANCE_KINDS,
  SI_MAX_CANDIDATES,
  SI_MAX_OBSERVATIONS,
  SI_STOP_REASONS,
  SI_TECHNICAL_STATUSES,
} from './segment-intelligence';
import {
  editorAudioRoleSchema,
  editorDigest,
  editorId,
  editorRational,
  editorRevision,
  editorTicks,
} from './studio-editor';

/*
 * WS-M09D Slice 2 — the director's editorial plan, in memory and proposal-only.
 *
 * One `DirectorEditorialPlanV1` per shot is an ENVELOPE around Slice 1: it embeds the Slice 1
 * decision and brief unchanged, partitions the Slice 1 comparison order into preferred / alternate /
 * unrankable lists (no new ranking or score), and adds only what Slice 1 cannot express: a
 * duration-deficit candidate (N2), audio plan items that are person actions only (N3), provenance by
 * category and named stop reasons (N4). Nothing here applies, persists, approves, enqueues, pads,
 * retimes, creates audio or generates. No field carries free text, and no cinematic or release
 * verdict is reachable: the plan never certifies footage.
 */

export const EDITORIAL_PLAN_VERSION = 1;
export const EP_MAX_AUDIO_ITEMS = 16;
export const EP_MAX_AUDIO_OBSERVATIONS = 64;

export const EP_STATUSES = [
  /** Slice 1 chose a window and expressed it as a reviewable M07 proposal. */
  'PROPOSAL_REVIEW',
  /** N2: the best usable range is shorter than the editorial duration; a person decides. */
  'EDITORIAL_CANDIDATE',
  /** Abstention: unknown, stale or contradictory evidence, an uncoverable beat, or no M07 proposal. */
  'NEEDS_HUMAN_REVIEW',
  /** Nothing to compare. */
  'NO_DECISION',
] as const;
export type EditorialPlanStatus = (typeof EP_STATUSES)[number];
/** Person decisions the plan requires, in this fixed order. A graft is never required. */
export const EP_PERSON_DECISIONS = [
  'proposal_review',
  'duration_acceptance',
  'target_action',
  'evidence_review',
  'beat_coverage_review',
  'foley_repair',
] as const;
/** N2: the only ways a duration deficit is resolved — each by a person, none by the plan. */
export const EP_DURATION_OPTIONS = [
  'accept_shorter',
  'create_segment',
  'request_regeneration_brief',
] as const;
/** N3: closed audio findings a person or an independent evaluator can supply at an anchor. */
export const EP_AUDIO_FINDINGS = ['no_convincing_transient'] as const;
export const EP_STOP_REASONS = [
  ...SI_STOP_REASONS,
  'DURATION_DEFICIT_UNRESOLVED',
  'REQUIRED_BEAT_UNCOVERABLE',
  'NO_USABLE_CANDIDATE',
  'NO_TAKES',
  'M07_NOT_PROPOSED',
] as const;
/** Named behavioural differences from M08 producers (N5: M08 refuses every linked target). */
export const EP_NAMED_DIFFERENCES = ['m08_trim_producer_refuses_linked_group'] as const;

export const EDITORIAL_PLAN_REASONS = [
  'AUDIO_OBSERVATION_INVALID',
  'GRAFT_INVALID',
  'PLAN_INVALID',
] as const;
export type EditorialPlanReason = (typeof EDITORIAL_PLAN_REASONS)[number];
export class EditorialPlanError extends Error {
  public constructor(
    public readonly code: EditorialPlanReason,
    public readonly ids: readonly string[] = [],
  ) {
    super(code);
    this.name = 'EditorialPlanError';
  }
}

/* ---------------------------------------------------------------------------------------------
 * Inputs (N3)
 * ------------------------------------------------------------------------------------------- */

/**
 * N3: an audio observation at an event anchor. It records WHO observed it (`provenance`); M09D never
 * produces audio evidence itself. `vlm` is accepted only when independent of the generator.
 */
export const editorialAudioObservationV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    observationId: editorId,
    intentSnapshotDigest: editorDigest,
    anchorId: editorId,
    finding: z.enum(EP_AUDIO_FINDINGS),
    provenance: siEvidenceProvenanceV1Schema,
    observationDigest: editorDigest,
  })
  .strict();
export type EditorialAudioObservationV1 = z.infer<typeof editorialAudioObservationV1Schema>;

/** N3: a take proposed as the donor of an experimental cross-take audio graft at an anchor. */
export const editorialGraftDonorV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    donorId: editorId,
    intentSnapshotDigest: editorDigest,
    recipientAnchorId: editorId,
    donorAssetId: editorId,
    donorSha256: editorDigest,
    provenance: siEvidenceProvenanceV1Schema,
    donorDigest: editorDigest,
  })
  .strict();
export type EditorialGraftDonorV1 = z.infer<typeof editorialGraftDonorV1Schema>;

/* ---------------------------------------------------------------------------------------------
 * Output
 * ------------------------------------------------------------------------------------------- */

const candidateEntry = z
  .object({
    candidateId: editorId,
    assetId: editorId,
    technicalStatus: z.enum(SI_TECHNICAL_STATUSES),
    eligible: z.boolean(),
    /** The Slice 1 ranking reasons, copied unchanged. */
    reasons: z.array(siToken).max(32),
  })
  .strict();

const fpsShape = z.object({ num: editorRevision, den: editorRevision }).strict();

/** N2: a usable range shorter than the editorial duration, kept exactly; a person decides. */
export const editorialDurationDeficitV1Schema = z
  .object({
    candidateId: editorId,
    assetId: editorId,
    /** The Slice 1 candidate range, unchanged: never padded, duplicated, retimed or extended. */
    range: segmentRangeV1Schema,
    containingSegment: z
      .object({ segmentId: editorId, segmentRevision: editorRevision })
      .strict()
      .nullable(),
    /** Frames as M07's `insufficient` result (editorial + handles); µs is the editorial target. */
    required: z
      .object({
        frames: editorTicks,
        microseconds: editorTicks,
        fps: fpsShape,
        handleFrames: editorTicks,
      })
      .strict(),
    available: z.object({ frames: editorTicks, microseconds: editorTicks }).strict(),
    deficit: z.object({ frames: editorTicks, microseconds: editorTicks }).strict(),
    options: z.tuple([
      z.literal('accept_shorter'),
      z.literal('create_segment'),
      z.literal('request_regeneration_brief'),
    ]),
    /** The Slice 1 brief offered for `request_regeneration_brief`, if any; it authorizes nothing. */
    regenerationBriefId: editorId.nullable(),
    fill: z.literal('none'),
    resolved: z.literal(false),
  })
  .strict();
export type EditorialDurationDeficitV1 = z.infer<typeof editorialDurationDeficitV1Schema>;

const createsNoEdit = { createsEditOperation: z.literal(false) };

/** N3: audio plan items. Recommendations for a person; never an edit operation, never audio. */
export const editorialAudioItemV1Schema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('foley_required'),
      itemId: editorId,
      audioRole: editorAudioRoleSchema.extract(['sfx']),
      assetId: editorId,
      sourceId: editorId,
      atPTS: editorTicks,
      timebase: editorRational,
      /** The anchor instant in canonical µs, rounded down. */
      atMicroseconds: editorTicks,
      /** Output frames from the start of the planned range to the anchor's frame. */
      frameOffset: editorTicks,
      anchorId: editorId,
      anchorDigest: editorDigest,
      observationId: editorId,
      observationDigest: editorDigest,
      finding: z.enum(EP_AUDIO_FINDINGS),
      observedBy: z.enum(SI_EVIDENCE_PROVENANCE_KINDS),
      personActionOnly: z.literal(true),
      ...createsNoEdit,
    })
    .strict(),
  z
    .object({
      kind: z.literal('cross_take_audio_graft'),
      itemId: editorId,
      experimental: z.literal(true),
      gate: z.literal('human_ab_review'),
      isDefault: z.literal(false),
      recipient: z.object({ assetId: editorId, sourceId: editorId, anchorId: editorId }).strict(),
      donor: z.object({ assetId: editorId, sha256: editorDigest, sourceId: editorId }).strict(),
      donorId: editorId,
      donorDigest: editorDigest,
      proposedBy: z.enum(SI_EVIDENCE_PROVENANCE_KINDS),
      ...createsNoEdit,
    })
    .strict(),
]);
export type EditorialAudioItemV1 = z.infer<typeof editorialAudioItemV1Schema>;

/** A Slice 2 input record cited in provenance. */
export const editorialInputRefV1Schema = z
  .object({
    kind: z.enum(['event_anchor', 'required_beat', 'audio_observation', 'graft_donor']),
    id: editorId,
    digest: editorDigest,
  })
  .strict();
const provenanceRef = z.union([evidenceRefV1Schema, editorialInputRefV1Schema]);
export type EditorialProvenanceRefV1 = z.infer<typeof provenanceRef>;

export const directorEditorialPlanV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    planId: editorId,
    shotKey: editorId,
    intentSnapshotDigest: editorDigest,
    profileDigest: editorDigest,
    comparisonDigest: editorDigest,
    status: z.enum(EP_STATUSES),
    /** The Slice 1 decision, unchanged (its own digest is re-checked by the Slice 1 validator). */
    decision: segmentSelectionDecisionV1Schema,
    /** The Slice 1 brief, unchanged, or null when no repair inputs were supplied. */
    repairBrief: directorRepairBriefV1Schema.nullable(),
    /** The Slice 1 comparison order partitioned, never re-ranked. */
    candidates: z
      .object({
        preferred: z.array(candidateEntry).max(1),
        alternate: z.array(candidateEntry).max(SI_MAX_CANDIDATES),
        unrankable: z.array(candidateEntry).max(SI_MAX_CANDIDATES),
      })
      .strict(),
    durationDeficit: editorialDurationDeficitV1Schema.nullable(),
    audio: z.array(editorialAudioItemV1Schema).max(EP_MAX_AUDIO_ITEMS),
    requiredPersonDecisions: z.array(z.enum(EP_PERSON_DECISIONS)).max(EP_PERSON_DECISIONS.length),
    stopReasons: z.array(z.enum(EP_STOP_REASONS)).max(EP_STOP_REASONS.length),
    namedDifferences: z.array(z.enum(EP_NAMED_DIFFERENCES)).max(EP_NAMED_DIFFERENCES.length),
    /** Machine evidence, producer-VLM judgment and human decisions stay separate. */
    provenance: z
      .object({
        machineEvidence: z.array(provenanceRef).max(SI_MAX_OBSERVATIONS),
        producerVlmJudgment: z.array(provenanceRef).max(SI_MAX_OBSERVATIONS),
        humanDecision: z.array(provenanceRef).max(SI_MAX_OBSERVATIONS),
        /** Synthetic test inputs (`fixture` provenance); they support nothing. */
        fixtureAssumption: z.array(provenanceRef).max(SI_MAX_OBSERVATIONS),
      })
      .strict(),
    authorizesAutoApply: z.literal(false),
    authorizesRegeneration: z.literal(false),
    executionBoundary: z.literal('m09d_editorial_plan_only'),
    createdAt: z.iso.datetime(),
    /** Over the plan without clock-bearing fields: identical inputs ⇒ identical digest at any time. */
    planDigest: editorDigest,
  })
  .strict()
  .refine((v) => (v.status === 'EDITORIAL_CANDIDATE') === (v.durationDeficit !== null), {
    path: ['durationDeficit'],
  })
  .refine(
    (v) =>
      !v.audio.some((a) => a.kind === 'cross_take_audio_graft') ||
      v.audio.some((a) => a.kind === 'foley_required'),
    { path: ['audio'] },
  );
export type DirectorEditorialPlanV1 = z.infer<typeof directorEditorialPlanV1Schema>;
