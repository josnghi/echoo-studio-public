import {
  directorEditorialPlanV1Schema,
  editorialAudioObservationV1Schema,
  editorialGraftDonorV1Schema,
  EditorialPlanError,
  EP_MAX_AUDIO_OBSERVATIONS,
  EP_PERSON_DECISIONS,
  EP_STOP_REASONS,
  type DirectorEditorialPlanV1,
  type EditorialAudioItemV1,
  type EditorialAudioObservationV1,
  type EditorialDurationDeficitV1,
  type EditorialGraftDonorV1,
  type EditorialPlanStatus,
  type EditorialProvenanceRefV1,
} from '../../contracts/src/editorial-plan';
import type { ShotIntentSnapshotRefV1 } from '../../contracts/src/production-boundary';
import {
  segmentShotInputV1Schema,
  SegmentIntelligenceError,
  SI_AXES,
  SI_BEAT_ABSTENTION,
  SI_MICROSECOND_TIMEBASE,
  type DirectorRepairBriefV1,
  type EvidenceRefV1,
  type SegmentCandidateV1,
  type SegmentEventAnchorV1,
  type SegmentRangeV1,
  type SegmentSelectionDecisionV1,
  type SegmentSelectionProfileV1,
  type SegmentShotInputV1,
  type TakeComparisonV1,
} from '../../contracts/src/segment-intelligence';
import {
  computeDecisionId,
  validateDirectorRepairBrief,
  validatePlacement,
  validateSegmentSelectionDecision,
  type DecisionTarget,
  type ValidatedPlacement,
  type WindowPlacementInput,
} from './director-decision';
import { canonicalEditorJson, editorSha256 } from './editor-canonical';
import {
  requiredDurationFor,
  siConvertTicks,
  siFrameContaining,
  validateIntent,
  validateSelectionProfile,
} from './segment-candidates';
import { validateTakeComparison } from './take-comparison';

/*
 * WS-M09D Slice 2 — the editorial plan envelope (N2, N3, N4) over Slice 1 outputs. It reuses the
 * Slice 1 comparison order and the Slice 1 decision and brief as they are: no new ranking, scoring,
 * timeline, workflow or QC. It computes only the duration deficit of the best usable range, audio
 * plan items for a person, provenance categories, stop reasons and a clock-free digest.
 */

const withoutKey = (value: object, key: string) =>
  Object.fromEntries(Object.entries(value).filter(([k]) => k !== key));
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export const computeAudioObservationDigest = (value: object): string =>
  editorSha256(withoutKey(value, 'observationDigest'));
export const computeGraftDonorDigest = (value: object): string =>
  editorSha256(withoutKey(value, 'donorDigest'));

/** Keys that carry or derive from the clock; the plan digest never covers them (acceptance 1). */
const CLOCK_KEYS = new Set([
  'createdAt',
  'decisionDigest',
  'proposalDigest',
  'briefDigest',
  'planDigest',
]);
function clockFree(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(clockFree);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value)
        .filter(([k]) => !CLOCK_KEYS.has(k))
        .map(([k, v]) => [k, clockFree(v)]),
    );
  return value;
}
export const computeEditorialPlanDigest = (value: object): string => editorSha256(clockFree(value));

export type EditorialPlanInput = {
  /** Isolated domain fixtures only; application services never forward this option. */
  allowFixtureProvenance?: boolean;
  intent: ShotIntentSnapshotRefV1;
  shot: SegmentShotInputV1;
  profile: SegmentSelectionProfileV1;
  comparison: TakeComparisonV1;
  decision: SegmentSelectionDecisionV1;
  brief?: DirectorRepairBriefV1 | null;
  /** The same N1 inputs the decision was made with. */
  placement?: WindowPlacementInput;
  audioObservations?: readonly EditorialAudioObservationV1[];
  graftDonors?: readonly EditorialGraftDonorV1[];
  /** The target the decision was made for, if any (N5 parity naming only). */
  target?: DecisionTarget;
  createdAt: string;
};

const independent = (p: { kind: string; independentFromGenerator?: boolean }) =>
  p.kind !== 'vlm' || p.independentFromGenerator === true;

function validateAudioObservations(
  raw: readonly unknown[],
  intent: ShotIntentSnapshotRefV1,
  placement: ValidatedPlacement,
  allowFixtureProvenance = false,
): EditorialAudioObservationV1[] {
  if (raw.length > EP_MAX_AUDIO_OBSERVATIONS)
    throw new EditorialPlanError('AUDIO_OBSERVATION_INVALID');
  const out = raw.map((value) => {
    const parsed = editorialAudioObservationV1Schema.safeParse(value);
    if (!parsed.success) throw new EditorialPlanError('AUDIO_OBSERVATION_INVALID');
    const o = parsed.data;
    if (computeAudioObservationDigest(o) !== o.observationDigest)
      throw new SegmentIntelligenceError('DIGEST_MISMATCH', [o.observationId]);
    if (
      o.intentSnapshotDigest !== intent.intentDigest ||
      (o.provenance.kind === 'fixture' && !allowFixtureProvenance) ||
      !independent(o.provenance) ||
      !placement.anchors.some((a) => a.anchorId === o.anchorId)
    )
      throw new EditorialPlanError('AUDIO_OBSERVATION_INVALID', [o.observationId]);
    return o;
  });
  if (new Set(out.map((o) => o.observationId)).size !== out.length)
    throw new EditorialPlanError('AUDIO_OBSERVATION_INVALID');
  return out.sort((a, b) => cmp(a.observationId, b.observationId));
}

function validateGraftDonors(
  raw: readonly unknown[],
  intent: ShotIntentSnapshotRefV1,
  shot: SegmentShotInputV1,
  placement: ValidatedPlacement,
  allowFixtureProvenance = false,
): EditorialGraftDonorV1[] {
  if (raw.length > EP_MAX_AUDIO_OBSERVATIONS) throw new EditorialPlanError('GRAFT_INVALID');
  const out = raw.map((value) => {
    const parsed = editorialGraftDonorV1Schema.safeParse(value);
    if (!parsed.success) throw new EditorialPlanError('GRAFT_INVALID');
    const g = parsed.data;
    if (computeGraftDonorDigest(g) !== g.donorDigest)
      throw new SegmentIntelligenceError('DIGEST_MISMATCH', [g.donorId]);
    const anchor = placement.anchors.find((a) => a.anchorId === g.recipientAnchorId);
    const donor = shot.takes.find((t) => t.assetId === g.donorAssetId);
    if (
      g.intentSnapshotDigest !== intent.intentDigest ||
      (g.provenance.kind === 'fixture' && !allowFixtureProvenance) ||
      !independent(g.provenance) ||
      !anchor ||
      !donor?.available ||
      donor.sourceId === null ||
      donor.sha256 !== g.donorSha256 ||
      donor.sourceId === anchor.sourceId
    )
      throw new EditorialPlanError('GRAFT_INVALID', [g.donorId]);
    return g;
  });
  if (new Set(out.map((g) => g.donorId)).size !== out.length)
    throw new EditorialPlanError('GRAFT_INVALID');
  return out.sort((a, b) => cmp(a.donorId, b.donorId));
}

const categoryOf = (
  ref: EvidenceRefV1,
): 'machineEvidence' | 'producerVlmJudgment' | 'humanDecision' => {
  if (ref.kind === 'human_observation') return 'humanDecision';
  if (ref.kind === 'qc_envelope')
    return ref.evaluatorKind === 'multimodal_vlm_v1'
      ? 'producerVlmJudgment'
      : ref.evaluatorKind === 'human_override_v1'
        ? 'humanDecision'
        : 'machineEvidence';
  return 'machineEvidence';
};
const provenanceCategory = {
  human: 'humanDecision',
  vlm: 'producerVlmJudgment',
  fixture: 'fixtureAssumption',
} as const;

export function buildEditorialPlan(input: EditorialPlanInput): DirectorEditorialPlanV1 {
  const intent = validateIntent(input.intent);
  const profile = validateSelectionProfile(input.profile);
  const comparison = validateTakeComparison(input.comparison);
  const decision = validateSegmentSelectionDecision(input.decision);
  const brief = input.brief ? validateDirectorRepairBrief(input.brief) : null;
  const shotParsed = segmentShotInputV1Schema.safeParse(input.shot);
  if (!shotParsed.success) throw new SegmentIntelligenceError('INPUT_INVALID');
  const shot = shotParsed.data;

  // Acceptance 2: every Slice 1 output must be bound to these inputs; a stale one is refused.
  if (
    comparison.intentSnapshotDigest !== intent.intentDigest ||
    comparison.profile.profileDigest !== profile.profileDigest ||
    decision.intentSnapshotDigest !== intent.intentDigest ||
    decision.comparisonDigest !== comparison.comparisonDigest ||
    decision.profileDigest !== profile.profileDigest ||
    (brief &&
      (brief.decisionDigest !== decision.decisionDigest ||
        brief.intentSnapshotDigest !== intent.intentDigest ||
        brief.profileDigest !== profile.profileDigest))
  )
    throw new SegmentIntelligenceError('DIGEST_MISMATCH');
  for (const c of comparison.candidates) {
    const take = shot.takes.find((t) => t.assetId === c.assetId);
    if (
      take?.sha256 !== c.assetSha256 ||
      take.sourceId !== c.range.sourceId ||
      !take.video ||
      canonicalEditorJson(take.video.timebase) !== canonicalEditorJson(c.range.timebase)
    )
      throw new SegmentIntelligenceError('DIGEST_MISMATCH', [c.candidateId]);
  }
  const placement = validatePlacement(input.placement, intent, shot, input.allowFixtureProvenance);
  // The decision must have been made for this target and these N1 inputs (its id binds both).
  if (
    computeDecisionId(
      comparison.comparisonDigest,
      profile.profileDigest,
      input.target,
      placement,
    ) !== decision.decisionId
  )
    throw new SegmentIntelligenceError('DIGEST_MISMATCH', [decision.decisionId]);
  const chosenWindow = decision.chosen?.window ?? null;
  const chosenAnchor = chosenWindow
    ? placement.anchors.find((a) => a.sourceId === chosenWindow.range.sourceId)
    : undefined;
  // The decision must have been made with these anchors (an anchored window ⇔ an anchor input).
  if (
    chosenWindow &&
    (chosenWindow.evidence?.anchorDigest ?? null) !== (chosenAnchor?.anchorDigest ?? null)
  )
    throw new SegmentIntelligenceError('DIGEST_MISMATCH', [decision.decisionId]);
  const audioObservations = validateAudioObservations(
    input.audioObservations ?? [],
    intent,
    placement,
    input.allowFixtureProvenance,
  );
  const graftDonors = validateGraftDonors(
    input.graftDonors ?? [],
    intent,
    shot,
    placement,
    input.allowFixtureProvenance,
  );

  // N4: the Slice 1 order, partitioned. N2: the best usable range when nothing is eligible.
  const candidateOf = (id: string): SegmentCandidateV1 => {
    const c = comparison.candidates.find((x) => x.candidateId === id);
    if (!c) throw new SegmentIntelligenceError('INPUT_INVALID', [id]);
    return c;
  };
  const deficitEntry =
    decision.outcome === 'INSUFFICIENT_FOOTAGE'
      ? comparison.ranking.find((r) => {
          const c = candidateOf(r.candidateId);
          return (
            c.technical.status === 'CLEAN' &&
            !SI_AXES.some((a) => c.axes[a] === 'CONTRADICTED') &&
            r.reasons.length === 1 &&
            r.reasons[0] === 'too_short'
          );
        })
      : undefined;
  const preferredId = decision.chosen?.candidateId ?? deficitEntry?.candidateId ?? null;
  const entries = comparison.ranking.map((r) => {
    const c = candidateOf(r.candidateId);
    return {
      candidateId: r.candidateId,
      assetId: c.assetId,
      technicalStatus: c.technical.status,
      eligible: r.eligible,
      reasons: [...r.reasons],
    };
  });
  const candidates = {
    preferred: entries.filter((e) => e.candidateId === preferredId),
    alternate: entries.filter(
      (e) => e.candidateId !== preferredId && e.technicalStatus === 'CLEAN',
    ),
    unrankable: entries.filter((e) => e.technicalStatus !== 'CLEAN'),
  };

  const required = requiredDurationFor(intent, profile);
  let durationDeficit: EditorialDurationDeficitV1 | null = null;
  let plannedRange: SegmentRangeV1 | null = chosenWindow?.range ?? null;
  let plannedAssetId = decision.chosen?.assetId ?? null;
  if (deficitEntry) {
    const c = candidateOf(deficitEntry.candidateId);
    const anchor = placement.anchors.find((a) => a.sourceId === c.range.sourceId);
    if (
      anchor &&
      (BigInt(anchor.pts) < BigInt(c.range.inPTS) || BigInt(anchor.pts) >= BigInt(c.range.outPTS))
    )
      throw new SegmentIntelligenceError('ANCHOR_OUTSIDE_RANGE', [anchor.anchorId, c.candidateId]);
    const requiredFrames = required.frames + required.handleFrames;
    const availableFrames = BigInt(c.range.outputFrames);
    const availableUs = BigInt(c.range.microseconds.outPTS) - BigInt(c.range.microseconds.inPTS);
    const deficitUs = required.microseconds - availableUs;
    durationDeficit = {
      candidateId: c.candidateId,
      assetId: c.assetId,
      range: c.range,
      containingSegment: c.containingSegment,
      required: {
        frames: String(requiredFrames),
        microseconds: String(required.microseconds),
        fps: required.fps,
        handleFrames: String(required.handleFrames),
      },
      available: { frames: String(availableFrames), microseconds: String(availableUs) },
      deficit: {
        frames: String(requiredFrames - availableFrames),
        microseconds: String(deficitUs > 0n ? deficitUs : 0n),
      },
      options: ['accept_shorter', 'create_segment', 'request_regeneration_brief'],
      regenerationBriefId: brief?.generation ? brief.briefId : null,
      fill: 'none',
      resolved: false,
    };
    plannedRange = c.range;
    plannedAssetId = c.assetId;
  }

  // N3: Foley only where a supplied observation says so, at its anchor tick; a graft only beside it.
  const audio: EditorialAudioItemV1[] = [];
  if (plannedRange && plannedAssetId) {
    const range = plannedRange;
    const fps = required.fps;
    const startFrame = siFrameContaining(range.inPTS, range.timebase, fps);
    const anchorsHere = new Map<string, SegmentEventAnchorV1>(
      placement.anchors
        .filter(
          (a) =>
            a.sourceId === range.sourceId &&
            BigInt(a.pts) >= BigInt(range.inPTS) &&
            BigInt(a.pts) < BigInt(range.outPTS),
        )
        .map((a) => [a.anchorId, a]),
    );
    const foleyAnchors = new Set<string>();
    for (const o of audioObservations) {
      const anchor = anchorsHere.get(o.anchorId);
      if (!anchor || o.finding !== 'no_convincing_transient') continue;
      foleyAnchors.add(anchor.anchorId);
      audio.push({
        kind: 'foley_required',
        itemId: `epf_${editorSha256([o.observationDigest, anchor.anchorDigest]).slice(0, 32)}`,
        audioRole: 'sfx',
        assetId: plannedAssetId,
        sourceId: range.sourceId,
        atPTS: anchor.pts,
        timebase: anchor.timebase,
        atMicroseconds: String(
          siConvertTicks(anchor.pts, anchor.timebase, SI_MICROSECOND_TIMEBASE, 'floor'),
        ),
        frameOffset: String(siFrameContaining(anchor.pts, anchor.timebase, fps) - startFrame),
        anchorId: anchor.anchorId,
        anchorDigest: anchor.anchorDigest,
        observationId: o.observationId,
        observationDigest: o.observationDigest,
        finding: o.finding,
        observedBy: o.provenance.kind,
        personActionOnly: true,
        createsEditOperation: false,
      });
    }
    for (const g of graftDonors) {
      if (!foleyAnchors.has(g.recipientAnchorId)) continue;
      const donor = shot.takes.find((t) => t.assetId === g.donorAssetId);
      if (!donor?.sourceId) throw new EditorialPlanError('GRAFT_INVALID', [g.donorId]);
      audio.push({
        kind: 'cross_take_audio_graft',
        itemId: `epg_${g.donorDigest.slice(0, 32)}`,
        experimental: true,
        gate: 'human_ab_review',
        isDefault: false,
        recipient: {
          assetId: plannedAssetId,
          sourceId: range.sourceId,
          anchorId: g.recipientAnchorId,
        },
        donor: { assetId: donor.assetId, sha256: donor.sha256, sourceId: donor.sourceId },
        donorId: g.donorId,
        donorDigest: g.donorDigest,
        proposedBy: g.provenance.kind,
        createsEditOperation: false,
      });
    }
  }

  // Status, person decisions and stop reasons (all closed tokens).
  const m07 = decision.m07;
  const decisions: Array<(typeof EP_PERSON_DECISIONS)[number]> = [];
  const stops: Array<(typeof EP_STOP_REASONS)[number]> = [];
  let status: EditorialPlanStatus;
  if (decision.outcome === 'NO_DECISION') {
    const beat = m07.kind === 'none' && m07.reasons.includes(SI_BEAT_ABSTENTION);
    status = beat ? 'NEEDS_HUMAN_REVIEW' : 'NO_DECISION';
    stops.push(beat ? 'REQUIRED_BEAT_UNCOVERABLE' : 'NO_TAKES');
    if (beat) decisions.push('beat_coverage_review');
  } else if (decision.outcome === 'INSUFFICIENT_FOOTAGE') {
    status = durationDeficit ? 'EDITORIAL_CANDIDATE' : 'NEEDS_HUMAN_REVIEW';
    stops.push(durationDeficit ? 'DURATION_DEFICIT_UNRESOLVED' : 'NO_USABLE_CANDIDATE');
    decisions.push(durationDeficit ? 'duration_acceptance' : 'evidence_review');
  } else if (m07.kind === 'proposal') {
    status = 'PROPOSAL_REVIEW';
    decisions.push('proposal_review');
  } else {
    status = 'NEEDS_HUMAN_REVIEW';
    stops.push('M07_NOT_PROPOSED');
    decisions.push('target_action');
  }
  if (audio.some((a) => a.kind === 'foley_required')) decisions.push('foley_repair');
  if (brief?.stopReason) stops.push(brief.stopReason);

  // P9: linked AV parity is shared with M08. Retain the contract token for historical data.
  const namedDifferences: DirectorEditorialPlanV1['namedDifferences'] = [];
  if (m07.kind === 'proposal' && input.target) {
    const snapshot = input.target.request.targetSnapshot;
    if (m07.proposal.targetDocumentDigest !== snapshot.documentDigest)
      throw new SegmentIntelligenceError('DIGEST_MISMATCH', [m07.proposal.proposalId]);
  }

  // N4: provenance by category, deduplicated and canonically ordered.
  const buckets: Record<keyof DirectorEditorialPlanV1['provenance'], EditorialProvenanceRefV1[]> = {
    machineEvidence: [],
    producerVlmJudgment: [],
    humanDecision: [],
    fixtureAssumption: [],
  };
  for (const c of comparison.candidates)
    for (const ref of [
      ...c.technical.evidence,
      ...SI_AXES.flatMap((a) => c.axisEvidence[a]),
      ...c.riskEvidence,
    ])
      buckets[categoryOf(ref)].push(ref);
  for (const a of placement.anchors)
    buckets[provenanceCategory[a.provenance.kind]].push({
      kind: 'event_anchor',
      id: a.anchorId,
      digest: a.anchorDigest,
    });
  for (const b of placement.beats)
    buckets[provenanceCategory[b.provenance.kind]].push({
      kind: 'required_beat',
      id: b.beatId,
      digest: b.beatDigest,
    });
  for (const o of audioObservations)
    buckets[provenanceCategory[o.provenance.kind]].push({
      kind: 'audio_observation',
      id: o.observationId,
      digest: o.observationDigest,
    });
  for (const g of graftDonors)
    buckets[provenanceCategory[g.provenance.kind]].push({
      kind: 'graft_donor',
      id: g.donorId,
      digest: g.donorDigest,
    });
  const ordered = (refs: EditorialProvenanceRefV1[]) =>
    [...new Map(refs.map((r) => [canonicalEditorJson(r), r])).entries()]
      .sort(([a], [b]) => cmp(a, b))
      .map(([, r]) => r);

  const order = <T extends string>(all: readonly T[], picked: T[]) =>
    all.filter((v) => picked.includes(v));
  const inputDigests = [
    ...placement.anchors.map((a) => a.anchorDigest),
    ...placement.beats.map((b) => b.beatDigest),
    ...audioObservations.map((o) => o.observationDigest),
    ...graftDonors.map((g) => g.donorDigest),
  ].sort();
  const body = {
    schemaVersion: 1 as const,
    planId: `sep_${editorSha256([
      decision.decisionId,
      comparison.comparisonDigest,
      brief?.idempotencyKey ?? null,
      inputDigests,
    ]).slice(0, 40)}`,
    shotKey: shot.shotKey,
    intentSnapshotDigest: intent.intentDigest,
    profileDigest: profile.profileDigest,
    comparisonDigest: comparison.comparisonDigest,
    status,
    decision,
    repairBrief: brief,
    candidates,
    durationDeficit,
    audio,
    requiredPersonDecisions: order(EP_PERSON_DECISIONS, decisions),
    stopReasons: order(EP_STOP_REASONS, stops),
    namedDifferences,
    provenance: {
      machineEvidence: ordered(buckets.machineEvidence),
      producerVlmJudgment: ordered(buckets.producerVlmJudgment),
      humanDecision: ordered(buckets.humanDecision),
      fixtureAssumption: ordered(buckets.fixtureAssumption),
    },
    authorizesAutoApply: false as const,
    authorizesRegeneration: false as const,
    executionBoundary: 'm09d_editorial_plan_only' as const,
    createdAt: input.createdAt,
  };
  return validateEditorialPlan({ ...body, planDigest: computeEditorialPlanDigest(body) });
}

export function validateEditorialPlan(value: unknown): DirectorEditorialPlanV1 {
  const parsed = directorEditorialPlanV1Schema.safeParse(value);
  if (!parsed.success) throw new EditorialPlanError('PLAN_INVALID');
  const plan = parsed.data;
  if (computeEditorialPlanDigest(plan) !== plan.planDigest)
    throw new SegmentIntelligenceError('DIGEST_MISMATCH', [plan.planId]);
  validateSegmentSelectionDecision(plan.decision);
  if (plan.repairBrief) validateDirectorRepairBrief(plan.repairBrief);
  if (
    plan.decision.comparisonDigest !== plan.comparisonDigest ||
    plan.decision.intentSnapshotDigest !== plan.intentSnapshotDigest ||
    (plan.repairBrief && plan.repairBrief.decisionDigest !== plan.decision.decisionDigest)
  )
    throw new SegmentIntelligenceError('DIGEST_MISMATCH', [plan.planId]);
  return plan;
}
