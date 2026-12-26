import { linkedGroupAlignment } from './editor-linked-group';
import { qcEvidenceArtifactV1Schema } from '../../contracts/src/cinematic-qc';
import {
  promptRepairRoutingV1Schema,
  type PromptRepairRoutingV1,
} from '../../contracts/src/prompt-package';
import type {
  QCFeedbackEnvelopeV1,
  ShotIntentSnapshotRefV1,
} from '../../contracts/src/production-boundary';
import {
  directorRepairBriefV1Schema,
  segmentEventAnchorV1Schema,
  segmentRequiredBeatV1Schema,
  segmentSelectionDecisionV1Schema,
  SegmentIntelligenceError,
  SI_AXES,
  SI_BEAT_ABSTENTION,
  SI_GENERATION_MARGIN_MICROSECONDS,
  SI_PROVIDER_DURATION,
  SI_SEMANTIC_DEFECT_AXES,
  SI_SEMANTIC_EVALUATORS,
  type DirectorRepairBriefV1,
  type SegmentCandidateV1,
  type SegmentEventAnchorV1,
  type SegmentRequiredBeatV1,
  type SegmentRepairRoute,
  type SegmentSelectionDecisionV1,
  type SegmentSelectionProfileV1,
  type SegmentShotInputV1,
  type SegmentWindowV1,
  type TakeComparisonV1,
} from '../../contracts/src/segment-intelligence';
import {
  EditorError,
  type EditProposalProducerRequestV1,
  type EditProposalProducerResultV1,
  type EditProposalProducerV1,
  type EditProposalV1,
  type EditorOperation,
} from '../../contracts/src/studio-editor';
import { validateQCPass0Report } from './cinematic-qc';
import { canonicalEditorJson, editorSha256 } from './editor-canonical';
import { simulateEditorCommands } from './editor-commands';
import { validateEditProposal } from './editor-proposals';
import { validateQCFeedbackEnvelope } from './production-boundary';
import { routeRepairActions } from './prompt-repair-delta';
import {
  buildSegmentRange,
  requiredDurationFor,
  siFrameBoundary,
  siFrameContaining,
  siFrameOf,
  siOutputFrames,
  validateIntent,
  validateSelectionProfile,
  type RequiredDuration,
  type SourceQCBundle,
} from './segment-candidates';
import { selectionOutcome, validateTakeComparison } from './take-comparison';

/*
 * WS-M09D Slice 1 — D3: the proposal-only director decision through existing M07 contracts
 * (`trim`, `replaceTake`, the M07 `insufficient` result, or a named person action), and D4: bounded,
 * idempotent repair briefs. M07 alone executes; M08 alone evaluates; nothing here applies, persists,
 * approves, enqueues or generates. A head-anchored window is a deterministic fallback, recorded as
 * the assumption `window_anchor_head`, never "the best segment" (PO Q-D3).
 */

export const SI_PRODUCER_IDENTITY = {
  kind: 'm09d_segment_intelligence',
  name: 'take_selection',
  version: 1,
} as const;

const withoutKey = (value: object, key: string) =>
  Object.fromEntries(Object.entries(value).filter(([k]) => k !== key));
const same = (a: unknown, b: unknown) => canonicalEditorJson(a) === canonicalEditorJson(b);
const uniqueSorted = (values: string[]) => [...new Set(values)].sort();

/* ---------------------------------------------------------------------------------------------
 * Window placement (PO Q-D3)
 * ------------------------------------------------------------------------------------------- */

export function placeWindows(
  winner: SegmentCandidateV1,
  required: RequiredDuration,
): { window: SegmentWindowV1; alternatives: SegmentWindowV1[] } {
  const tb = winner.range.timebase,
    fps = required.fps;
  const lo = BigInt(winner.range.inPTS),
    hi = BigInt(winner.range.outPTS);
  const first = siFrameOf(lo, tb, fps, 'ceil');
  const margin = BigInt(winner.range.outputFrames) - required.frames;
  if (margin < 0n) throw new SegmentIntelligenceError('INPUT_INVALID', [winner.candidateId]);
  const place = (anchor: SegmentWindowV1['anchor'], startFrame: bigint): SegmentWindowV1 | null => {
    const a = anchor === 'head' ? lo : siFrameBoundary(startFrame, tb, fps);
    const bRaw = siFrameBoundary(startFrame + required.frames, tb, fps);
    const b = bRaw < hi ? bRaw : hi;
    if (a < lo || b <= a || siOutputFrames(a, b, tb, fps) !== required.frames) return null;
    return {
      range: buildSegmentRange(winner.range.sourceId, a, b, tb, fps),
      anchor,
      basis: 'deterministic_fallback',
    };
  };
  const window = place('head', first);
  if (!window) throw new SegmentIntelligenceError('INPUT_INVALID', [winner.candidateId]);
  const alternatives = margin
    ? [place('centre', first + margin / 2n), place('tail', first + margin)].filter(
        (w): w is SegmentWindowV1 => w !== null && !same(w.range, window.range),
      )
    : [];
  return { window, alternatives };
}

/* ---------------------------------------------------------------------------------------------
 * Slice 2 — N1: evidence-anchored placement (KI-294)
 * ------------------------------------------------------------------------------------------- */

/** Optional N1 inputs: at most one event anchor per source, and the evidenced required beats. */
export type WindowPlacementInput = {
  anchors?: readonly SegmentEventAnchorV1[];
  beats?: readonly SegmentRequiredBeatV1[];
};
export type ValidatedPlacement = {
  anchors: SegmentEventAnchorV1[];
  beats: SegmentRequiredBeatV1[];
};

export const computeAnchorDigest = (value: object): string =>
  editorSha256(withoutKey(value, 'anchorDigest'));
export const computeBeatDigest = (value: object): string =>
  editorSha256(withoutKey(value, 'beatDigest'));
const byId =
  <T>(id: (v: T) => string) =>
  (a: T, b: T) =>
    id(a) < id(b) ? -1 : id(a) > id(b) ? 1 : 0;

/**
 * Re-validates N1 inputs against the intent and the shot's verified takes: schema, digest, intent,
 * provenance (`vlm` only when independent), source binding, native timebase and span. Two anchors on
 * one source are ambiguous. Every failure is a named refusal; nothing is silently dropped.
 */
export function validatePlacement(
  placement: WindowPlacementInput | undefined,
  intent: ShotIntentSnapshotRefV1,
  shot: SegmentShotInputV1,
  allowFixtureProvenance = false,
): ValidatedPlacement {
  const takeOf = (sourceId: string, id: string) => {
    const take = shot.takes.find((t) => t.sourceId === sourceId && t.available && t.video);
    if (!take?.video) throw new SegmentIntelligenceError('ANCHOR_INVALID', [id]);
    return take.video;
  };
  const accept = (
    id: string,
    v: {
      intentSnapshotDigest: string;
      sourceId: string;
      timebase: { num: number; den: number };
      provenance: { kind: string; independentFromGenerator?: boolean };
    },
  ) => {
    if (
      v.intentSnapshotDigest !== intent.intentDigest ||
      (v.provenance.kind === 'fixture' && !allowFixtureProvenance) ||
      (v.provenance.kind === 'vlm' && v.provenance.independentFromGenerator !== true)
    )
      throw new SegmentIntelligenceError('ANCHOR_INVALID', [id]);
    const video = takeOf(v.sourceId, id);
    if (!same(video.timebase, v.timebase))
      throw new SegmentIntelligenceError('ANCHOR_INVALID', [id]);
    return BigInt(video.endPTS);
  };
  const anchors = (placement?.anchors ?? []).map((raw) => {
    const parsed = segmentEventAnchorV1Schema.safeParse(raw);
    if (!parsed.success) throw new SegmentIntelligenceError('ANCHOR_INVALID');
    const a = parsed.data;
    if (computeAnchorDigest(a) !== a.anchorDigest)
      throw new SegmentIntelligenceError('DIGEST_MISMATCH', [a.anchorId]);
    if (BigInt(a.pts) >= accept(a.anchorId, a))
      throw new SegmentIntelligenceError('ANCHOR_OUTSIDE_RANGE', [a.anchorId]);
    return a;
  });
  const beats = (placement?.beats ?? []).map((raw) => {
    const parsed = segmentRequiredBeatV1Schema.safeParse(raw);
    if (!parsed.success) throw new SegmentIntelligenceError('ANCHOR_INVALID');
    const b = parsed.data;
    if (computeBeatDigest(b) !== b.beatDigest)
      throw new SegmentIntelligenceError('DIGEST_MISMATCH', [b.beatId]);
    if (BigInt(b.outPTS) > accept(b.beatId, b))
      throw new SegmentIntelligenceError('ANCHOR_INVALID', [b.beatId]);
    return b;
  });
  const sources = anchors.map((a) => a.sourceId);
  const ids = [...anchors.map((a) => a.anchorId), ...beats.map((b) => b.beatId)];
  if (new Set(sources).size !== sources.length || new Set(ids).size !== ids.length)
    throw new SegmentIntelligenceError('ANCHOR_INVALID', ids.sort());
  return {
    anchors: anchors.sort(byId((a) => a.anchorId)),
    beats: beats.sort(byId((b) => b.beatId)),
  };
}

export type PlacementResult =
  | { kind: 'placed'; window: SegmentWindowV1; alternatives: SegmentWindowV1[] }
  | { kind: 'abstain'; reason: typeof SI_BEAT_ABSTENTION; beatIds: string[] };

/**
 * N1. Without an anchor on the winner's source the Slice 1 head fallback stands (and keeps
 * `window_anchor_head`). With one, the window is centred on the anchor's output frame, frame-aligned
 * by the Slice 1 helpers, half-open `[in, out)` and clamped inside the usable range; an anchor
 * outside that range is `ANCHOR_OUTSIDE_RANGE`. Every evidenced required beat on the source must stay
 * whole inside the window (the start moves the least needed from centre); when none can, the
 * placement abstains as `required_beat_uncoverable` (PO 2026-11-03), never dropping a beat.
 */
export function placeEditorialWindow(
  winner: SegmentCandidateV1,
  required: RequiredDuration,
  placement: ValidatedPlacement,
): PlacementResult {
  const sourceId = winner.range.sourceId;
  const beats = placement.beats.filter((b) => b.sourceId === sourceId);
  const anchor = placement.anchors.find((a) => a.sourceId === sourceId);
  const missing = (w: { inPTS: string; outPTS: string } | null) =>
    beats
      .filter((b) => !w || BigInt(b.inPTS) < BigInt(w.inPTS) || BigInt(b.outPTS) > BigInt(w.outPTS))
      .map((b) => b.beatId);
  const abstain = (beatIds: string[]): PlacementResult => ({
    kind: 'abstain',
    reason: SI_BEAT_ABSTENTION,
    beatIds,
  });
  if (!anchor) {
    const fallback = placeWindows(winner, required);
    const dropped = missing(fallback.window.range);
    return dropped.length ? abstain(dropped) : { kind: 'placed', ...fallback };
  }
  const tb = winner.range.timebase,
    fps = required.fps,
    frames = required.frames;
  const lo = BigInt(winner.range.inPTS),
    hi = BigInt(winner.range.outPTS),
    t = BigInt(anchor.pts);
  if (!same(anchor.timebase, tb))
    throw new SegmentIntelligenceError('ANCHOR_INVALID', [anchor.anchorId]);
  if (t < lo || t >= hi)
    throw new SegmentIntelligenceError('ANCHOR_OUTSIDE_RANGE', [
      anchor.anchorId,
      winner.candidateId,
    ]);
  const first = siFrameOf(lo, tb, fps, 'ceil');
  const margin = BigInt(winner.range.outputFrames) - frames;
  if (margin < 0n) throw new SegmentIntelligenceError('INPUT_INVALID', [winner.candidateId]);
  const anchorFrame = siFrameContaining(t, tb, fps);
  // Feasible window starts: inside the usable range, keeping the anchor frame and every beat whole.
  let low = first > anchorFrame - frames + 1n ? first : anchorFrame - frames + 1n;
  let high = first + margin < anchorFrame ? first + margin : anchorFrame;
  for (const b of beats) {
    const bIn = BigInt(b.inPTS),
      bOut = BigInt(b.outPTS);
    if (bIn < lo || bOut > hi) return abstain(missing(null));
    const bFirst = siFrameContaining(bIn, tb, fps),
      bLast = siFrameContaining(bOut - 1n, tb, fps);
    if (bLast - frames + 1n > low) low = bLast - frames + 1n;
    if (bFirst < high) high = bFirst;
  }
  if (low > high) return abstain(missing(null));
  const centred = anchorFrame - frames / 2n;
  const start = centred < low ? low : centred > high ? high : centred;
  const a = start === first ? lo : siFrameBoundary(start, tb, fps);
  const bRaw = siFrameBoundary(start + frames, tb, fps);
  const b = bRaw < hi ? bRaw : hi;
  const range = { inPTS: String(a), outPTS: String(b) };
  if (a < lo || b <= a || t < a || t >= b || siOutputFrames(a, b, tb, fps) !== frames) {
    if (beats.length) return abstain(missing(null));
    throw new SegmentIntelligenceError('INPUT_INVALID', [winner.candidateId]);
  }
  const dropped = missing(range);
  if (dropped.length) return abstain(dropped);
  return {
    kind: 'placed',
    window: {
      range: buildSegmentRange(sourceId, a, b, tb, fps),
      anchor: 'event',
      basis: 'evidence_anchor',
      evidence: {
        anchorId: anchor.anchorId,
        anchorDigest: anchor.anchorDigest,
        anchorPTS: anchor.pts,
        provenance: anchor.provenance.kind,
        beatIds: beats.map((x) => x.beatId),
      },
    },
    alternatives: [],
  };
}

/* ---------------------------------------------------------------------------------------------
 * D3 — decision
 * ------------------------------------------------------------------------------------------- */

export type DecisionTarget = { request: EditProposalProducerRequestV1; clipId: string };
export type DecisionInput = {
  /** Isolated domain fixtures only; application services never forward this option. */
  allowFixtureProvenance?: boolean;
  intent: ShotIntentSnapshotRefV1;
  shot: SegmentShotInputV1;
  profile: SegmentSelectionProfileV1;
  comparison: TakeComparisonV1;
  qc: readonly SourceQCBundle[];
  target?: DecisionTarget;
  /** Slice 2 (N1): evidence anchors and required beats; absent or empty ⇒ Slice 1 behaviour. */
  placement?: WindowPlacementInput;
  createdAt: string;
};
type M07 = SegmentSelectionDecisionV1['m07'];
const none = (...reasons: string[]): M07 => ({ kind: 'none', reasons });

function uncertaintyFor(
  winner: SegmentCandidateV1,
  profile: SegmentSelectionProfileV1,
  semantic: boolean,
  window: SegmentWindowV1,
) {
  const categories = profile.requiredAxes
    .filter((a) => winner.axes[a] !== 'SUPPORTED')
    .map((a) => `${a}_unverified`);
  // N1: an evidence anchor replaces only the head-fallback assumption; axis doubt is unchanged.
  const placement = window.evidence
    ? ['window_anchor_evidence', `anchor_provenance_${window.evidence.provenance}`]
    : ['window_anchor_head'];
  return {
    categories,
    missingEvidence: categories.length ? ['cinematic_pass4_shot_clip'] : [],
    assumptions: semantic ? placement : ['technical_only', ...placement],
  };
}

function proposalFor(
  input: DecisionInput & { target: DecisionTarget },
  winner: SegmentCandidateV1,
  window: SegmentWindowV1,
  required: RequiredDuration,
  semantic: boolean,
  decisionId: string,
): M07 {
  const { request, clipId } = input.target;
  const doc = request.targetSnapshot.document;
  if (request.cancellation.cancelled) return none('cancelled');
  if (request.targetSnapshot.documentDigest !== editorSha256(doc))
    return none('target_digest_mismatch');
  if (!same(doc.output.fps, required.fps)) return none('target_fps_mismatch');
  if (request.profileDigest !== input.profile.profileDigest) return none('profile_mismatch');
  const clip = doc.clips.find((c) => c.id === clipId && !c.archived && c.enabled);
  if (!clip) return none('target_clip_missing');
  if (
    clip.speed.num !== clip.speed.den ||
    clip.compositionGroupId !== null ||
    !clip.lanes.includes('video')
  )
    return none('target_unsupported');
  const segments = input.shot.segments.filter((s) => !s.archived);
  const segmentOf = (id: string, revision: number) =>
    input.shot.segments.find((s) => s.segmentId === id && s.revision === revision);
  const alignment = linkedGroupAlignment(
    doc,
    clipId,
    (member) => segmentOf(member.segmentId, member.segmentRevision)?.timebase,
  );
  if (alignment.state === 'unresolved' || alignment.state === 'diverged')
    return none('linked_group_diverges');
  const clipSegment = segmentOf(clip.segmentId, clip.segmentRevision);
  if (!clipSegment) return none('target_segment_unknown');
  const w = window.range;
  const contains = (s: (typeof segments)[number]) =>
    s.sourceId === w.sourceId &&
    same(s.timebase, w.timebase) &&
    BigInt(s.inPTS) <= BigInt(w.inPTS) &&
    BigInt(s.outPTS) >= BigInt(w.outPTS);
  const windowSegment = segments
    .filter(contains)
    .sort(
      (p, q) =>
        Number(BigInt(p.outPTS) - BigInt(p.inPTS) - (BigInt(q.outPTS) - BigInt(q.inPTS))) ||
        (p.segmentId < q.segmentId ? -1 : p.segmentId > q.segmentId ? 1 : q.revision - p.revision),
    )[0];
  if (!windowSegment)
    return {
      kind: 'person_action',
      action: 'create_segment',
      range: { sourceId: w.sourceId, inPTS: w.inPTS, outPTS: w.outPTS, timebase: w.timebase },
    };
  const operations: EditorOperation[] = [];
  const rippleTrackIds = uniqueSorted(
    (alignment.state === 'aligned' ? alignment.members : [clip]).map((c) => c.trackId),
  );
  if (required.frames > BigInt(clip.durationFrames)) return none('target_duration_mismatch');
  if (
    !clipSegment.archived &&
    contains(clipSegment) &&
    required.frames === BigInt(clip.durationFrames)
  ) {
    if (clip.sourceInPTS === w.inPTS && clip.sourceOutPTS === w.outPTS)
      return none('already_selected');
    if (
      !request.sourceBindings.some(
        (b) => b.segmentId === clip.segmentId && b.segmentRevision === clip.segmentRevision,
      )
    )
      return none('binding_missing');
    operations.push({
      kind: 'replaceTake',
      clipId,
      segmentId: clip.segmentId,
      segmentRevision: clip.segmentRevision,
      sourceInPTS: w.inPTS,
      preservePositionAndDuration: true,
    });
  } else if (!clipSegment.archived && contains(clipSegment)) {
    if (clip.sourceInPTS !== w.inPTS)
      operations.push({
        kind: 'trim',
        clipId,
        edge: 'in',
        sourceInPTS: w.inPTS,
        sourceOutPTS: clip.sourceOutPTS,
        rippleTrackIds,
      });
    if (clip.sourceOutPTS !== w.outPTS)
      operations.push({
        kind: 'trim',
        clipId,
        edge: 'out',
        sourceInPTS: w.inPTS,
        sourceOutPTS: w.outPTS,
        rippleTrackIds,
      });
  } else {
    if (
      !request.sourceBindings.some(
        (b) =>
          b.segmentId === windowSegment.segmentId && b.segmentRevision === windowSegment.revision,
      )
    )
      return none('binding_missing');
    operations.push({
      kind: 'replaceTake',
      clipId,
      segmentId: windowSegment.segmentId,
      segmentRevision: windowSegment.revision,
      sourceInPTS: w.inPTS,
      preservePositionAndDuration: true,
    });
    if (BigInt(clip.durationFrames) !== required.frames)
      operations.push({
        kind: 'trim',
        clipId,
        edge: 'out',
        sourceInPTS: w.inPTS,
        sourceOutPTS: w.outPTS,
        rippleTrackIds,
      });
  }
  if (!operations.length) return none('already_selected');
  const binding = request.sourceBindings.find(
    (b) =>
      b.sourceId === w.sourceId && b.assetId === winner.assetId && b.sha256 === winner.assetSha256,
  );
  if (!binding) return none('binding_missing');
  try {
    const simulated = simulateEditorCommands(
      doc,
      operations,
      (c) => {
        const s = segmentOf(c.segmentId, c.segmentRevision);
        if (!s) throw new EditorError('EDITOR_SOURCE_UNAVAILABLE', [c.segmentId]);
        return s.timebase;
      },
      (id, index, side) => `${id}_m09d_${String(index)}_${String(side)}`,
      (_c, id, revision) => {
        const s = segmentOf(id, revision);
        if (!s || s.archived) throw new EditorError('EDITOR_SOURCE_UNAVAILABLE', [id]);
        return { inPTS: s.inPTS, outPTS: s.outPTS, timebase: s.timebase, streams: s.streams };
      },
    );
    const after = simulated.document.clips.find((c) => c.id === clipId);
    if (
      after?.sourceInPTS !== w.inPTS ||
      after.sourceOutPTS !== w.outPTS ||
      BigInt(after.durationFrames) !== required.frames
    )
      return none('m07_duration_mismatch');
    const afterAlignment = linkedGroupAlignment(
      simulated.document,
      clipId,
      (member) => segmentOf(member.segmentId, member.segmentRevision)?.timebase,
    );
    if (afterAlignment.state === 'unresolved' || afterAlignment.state === 'diverged')
      return none('linked_group_diverges');
  } catch (error) {
    if (error instanceof EditorError) return none('m07_simulation_refused', error.code);
    throw error;
  }

  const basis = semantic ? ('semantic' as const) : ('technical' as const);
  const bundle = input.qc.find((b) => b.identity.sourceId === w.sourceId);
  const report =
    winner.technical.status === 'CLEAN' && bundle ? validateQCPass0Report(bundle.report) : null;
  const evidence =
    report && bundle
      ? bundle.evidence.map((raw) => {
          const e = qcEvidenceArtifactV1Schema.parse(raw);
          return withoutKey(e, 'sizeBytes') as EditProposalV1['evidence'][number];
        })
      : [];
  const windowRange = {
    sourceId: w.sourceId,
    inPTS: w.inPTS,
    outPTS: w.outPTS,
    timebase: w.timebase,
  };
  const uncertainty = uncertaintyFor(winner, input.profile, semantic, window);
  const assessments: EditProposalV1['assessments'] = semantic
    ? [
        {
          range: windowRange,
          basis,
          verdict: 'USABLE',
          confidence: null,
          reasons: uniqueSorted(
            input.profile.requiredAxes.flatMap((a) =>
              winner.axisEvidence[a].map((e) =>
                e.kind === 'human_observation' ? 'human_observation' : 'gate2_envelope',
              ),
            ),
          ),
        },
      ]
    : [
        ...(report?.findings ?? [])
          .filter((f) => winner.technical.excludedFindingIds.includes(f.findingId))
          .map((f) => ({
            range: { sourceId: w.sourceId, inPTS: f.inPTS, outPTS: f.outPTS, timebase: f.timebase },
            basis,
            verdict: 'REJECT' as const,
            confidence: null,
            reasons: [f.kind],
          })),
        {
          range: windowRange,
          basis,
          verdict: 'UNCERTAIN',
          confidence: null,
          reasons: ['pass0_signal_only'],
        },
      ];
  const target = request.targetSnapshot;
  const body = {
    schemaVersion: 1 as const,
    proposalId: `sip_${editorSha256([request.requestId, decisionId]).slice(0, 40)}`,
    producer: { ...SI_PRODUCER_IDENTITY },
    contentId: target.contentId,
    assemblyId: target.assemblyId,
    timelineId: target.timelineId,
    targetTimelineRevision: target.timelineRevision,
    targetAssemblyRevision: target.assemblyRevision,
    targetDocumentDigest: target.documentDigest,
    profileId: input.profile.profileId,
    profileVersion: input.profile.profileVersion,
    profileDigest: input.profile.profileDigest,
    ...(report
      ? {
          technicalCoverage: {
            inspected: report.coverage.inspected,
            unknown: report.coverage.unknown,
          },
        }
      : {}),
    sourceBindings: request.sourceBindings,
    operations,
    evidence,
    assessments,
    uncertainty,
    requiredValidation: ['human_review', 'post_repair_reqc'],
    createdAt: input.createdAt,
  };
  return {
    kind: 'proposal',
    proposal: validateEditProposal({ ...body, proposalDigest: editorSha256(body) }, editorSha256),
  };
}

/**
 * The decision id binds the comparison, profile, target and (Slice 2) placement inputs, never the
 * clock: replays keep their id. Without placement inputs it is exactly the Slice 1 id.
 */
export function computeDecisionId(
  comparisonDigest: string,
  profileDigest: string,
  target: DecisionTarget | undefined,
  placement: ValidatedPlacement,
): string {
  const anchored = placement.anchors.length > 0 || placement.beats.length > 0;
  return `sid_${editorSha256([
    comparisonDigest,
    profileDigest,
    target ? [target.clipId, target.request.targetSnapshot.documentDigest] : null,
    ...(anchored
      ? [
          [
            ...placement.anchors.map((a) => a.anchorDigest),
            ...placement.beats.map((b) => b.beatDigest),
          ],
        ]
      : []),
  ]).slice(0, 40)}`;
}

export const computeDecisionDigest = (value: object): string =>
  editorSha256(withoutKey(value, 'decisionDigest'));

export function decideSegmentSelection(input: DecisionInput): SegmentSelectionDecisionV1 {
  const intent = validateIntent(input.intent);
  const profile = validateSelectionProfile(input.profile);
  const comparison = validateTakeComparison(input.comparison);
  if (
    comparison.intentSnapshotDigest !== intent.intentDigest ||
    comparison.profile.profileDigest !== profile.profileDigest
  )
    throw new SegmentIntelligenceError('INPUT_INVALID');
  const required = requiredDurationFor(intent, profile);
  const selected = selectionOutcome(comparison, profile);
  const placement = validatePlacement(
    input.placement,
    intent,
    input.shot,
    input.allowFixtureProvenance,
  );
  const anchored = placement.anchors.length > 0 || placement.beats.length > 0;
  const result = selected.winner
    ? anchored
      ? placeEditorialWindow(selected.winner, required, placement)
      : ({ kind: 'placed', ...placeWindows(selected.winner, required) } as const)
    : null;
  // N1: a window that cannot keep every required beat abstains (NO_DECISION), never drops one.
  const abstained = result?.kind === 'abstain';
  const outcome = abstained ? 'NO_DECISION' : selected.outcome;
  const winner = abstained ? null : selected.winner;
  const semantic = outcome === 'SEMANTICALLY_SUPPORTED_REVIEW';
  const placed = result?.kind === 'placed' ? result : null;
  const chosen =
    winner && placed
      ? {
          candidateId: winner.candidateId,
          assetId: winner.assetId,
          window: placed.window,
          alternativeWindows: placed.alternatives,
        }
      : null;
  const alternatives = comparison.ranking
    .filter((r) => r.eligible && r.candidateId !== winner?.candidateId)
    .map((r) => r.candidateId);
  const decisionId = computeDecisionId(
    comparison.comparisonDigest,
    profile.profileDigest,
    input.target,
    placement,
  );
  let m07: M07;
  if (abstained) m07 = none(SI_BEAT_ABSTENTION);
  else if (outcome === 'NO_DECISION') m07 = none('no_takes');
  else if (outcome === 'INSUFFICIENT_FOOTAGE') {
    const available = comparison.candidates
      .filter(
        (c) => c.technical.status === 'CLEAN' && !Object.values(c.axes).includes('CONTRADICTED'),
      )
      .reduce((m, c) => (BigInt(c.range.outputFrames) > m ? BigInt(c.range.outputFrames) : m), 0n);
    m07 = {
      kind: 'insufficient',
      reason: 'INSUFFICIENT_FOOTAGE',
      requiredDuration: {
        frames: String(required.frames + required.handleFrames),
        fps: required.fps,
      },
      availableDuration: { frames: String(available), fps: required.fps },
    };
  } else if (!input.target)
    m07 = input.shot.hasActiveAssembly
      ? none('target_not_supplied')
      : { kind: 'person_action', action: 'create_shot_assembly', range: null };
  else if (!winner || !placed) throw new SegmentIntelligenceError('INPUT_INVALID');
  else
    m07 = proposalFor(
      { ...input, target: input.target, profile },
      winner,
      placed.window,
      required,
      semantic,
      decisionId,
    );

  const uncertainty =
    winner && placed
      ? uncertaintyFor(winner, profile, semantic, placed.window)
      : { categories: [], missingEvidence: [], assumptions: [] };
  const body = {
    schemaVersion: 1 as const,
    decisionId,
    intentSnapshotDigest: intent.intentDigest,
    comparisonDigest: comparison.comparisonDigest,
    profileDigest: profile.profileDigest,
    outcome,
    chosen,
    alternatives,
    m07,
    uncertainty,
    requiredValidation: chosen
      ? (['human_review', 'post_repair_reqc'] as const)
      : (['human_review'] as const),
    executionBoundary: 'm09d_proposal_only' as const,
    createdAt: input.createdAt,
  };
  return validateSegmentSelectionDecision({ ...body, decisionDigest: computeDecisionDigest(body) });
}

export function validateSegmentSelectionDecision(value: unknown): SegmentSelectionDecisionV1 {
  const parsed = segmentSelectionDecisionV1Schema.safeParse(value);
  if (!parsed.success) throw new SegmentIntelligenceError('INPUT_INVALID');
  if (computeDecisionDigest(parsed.data) !== parsed.data.decisionDigest)
    throw new SegmentIntelligenceError('DIGEST_MISMATCH', [parsed.data.decisionId]);
  if (parsed.data.m07.kind === 'proposal')
    validateEditProposal(parsed.data.m07.proposal, editorSha256);
  return parsed.data;
}

/**
 * The decision through the M07 producer port (report §4.3). Person actions and refusals surface as
 * `needs_review` with their token; nothing is persisted (registration is a later slice, PO Q-D7).
 */
export class SegmentSelectionProducer implements EditProposalProducerV1 {
  public readonly identity = { ...SI_PRODUCER_IDENTITY };
  public readonly basis: 'technical' | 'semantic';
  public constructor(private readonly plan: Omit<DecisionInput, 'target'> & { clipId: string }) {
    const { outcome } = selectionOutcome(
      validateTakeComparison(plan.comparison),
      validateSelectionProfile(plan.profile),
    );
    this.basis = outcome === 'SEMANTICALLY_SUPPORTED_REVIEW' ? 'semantic' : 'technical';
  }
  public produce(request: EditProposalProducerRequestV1): EditProposalProducerResultV1 {
    if (request.cancellation.cancelled) return { kind: 'failed', reasons: ['cancelled'] };
    const d = decideSegmentSelection({
      ...this.plan,
      target: { request, clipId: this.plan.clipId },
    });
    switch (d.m07.kind) {
      case 'proposal':
        return { kind: 'proposal', proposal: d.m07.proposal };
      case 'insufficient':
        return d.m07;
      case 'person_action':
        return { kind: 'needs_review', reasons: [d.m07.action] };
      case 'none':
        return { kind: 'needs_review', reasons: d.m07.reasons };
    }
  }
}

/* ---------------------------------------------------------------------------------------------
 * D4 — repair briefs
 * ------------------------------------------------------------------------------------------- */

/**
 * PO Q-D4 (KI-280): keep the editorial µs; target the smallest route-listed duration ≥ editorial +
 * 1 s. None ⇒ `GENERATION_DURATION_UNAVAILABLE`. The ShotSpec is never changed.
 */
export function mapGenerationDuration(
  editorialMicroseconds: bigint,
  routeDurations: readonly string[],
  marginMicroseconds: bigint = SI_GENERATION_MARGIN_MICROSECONDS,
): string {
  const needed = editorialMicroseconds + marginMicroseconds;
  const fits = routeDurations
    .map((d) => {
      if (!SI_PROVIDER_DURATION.safeParse(d).success)
        throw new SegmentIntelligenceError('INPUT_INVALID', [d]);
      return { d, us: BigInt(d.slice(0, -1)) * 1_000_000n };
    })
    .filter((x) => x.us >= needed)
    .sort((a, b) => (a.us < b.us ? -1 : a.us > b.us ? 1 : 0));
  const best = fits[0];
  if (!best) throw new SegmentIntelligenceError('GENERATION_DURATION_UNAVAILABLE');
  return best.d;
}

export type BriefLimits = {
  authorizedMaxAttempts?: number | null;
  maxAttemptCount?: number | null;
};
/** PO Q-D6: the brief limit is the minimum of the profile limit and any supplied D-123 / D-199 limit. */
export function effectiveBriefLimit(profile: SegmentSelectionProfileV1, limits: BriefLimits = {}) {
  const sources = {
    profile: profile.regenerationBriefLimit,
    authorizedMaxAttempts: limits.authorizedMaxAttempts ?? null,
    maxAttemptCount: limits.maxAttemptCount ?? null,
  };
  for (const v of [sources.authorizedMaxAttempts, sources.maxAttemptCount])
    if (v !== null && (!Number.isSafeInteger(v) || v < 1))
      throw new SegmentIntelligenceError('INPUT_INVALID');
  return {
    limit: Math.min(
      sources.profile,
      sources.authorizedMaxAttempts ?? Number.MAX_SAFE_INTEGER,
      sources.maxAttemptCount ?? Number.MAX_SAFE_INTEGER,
    ),
    sources,
  };
}

export const computeBriefDigest = (value: object): string =>
  editorSha256(withoutKey(value, 'briefDigest'));

export function validateDirectorRepairBrief(value: unknown): DirectorRepairBriefV1 {
  const parsed = directorRepairBriefV1Schema.safeParse(value);
  if (!parsed.success) throw new SegmentIntelligenceError('HISTORY_INVALID');
  const b = parsed.data;
  if (computeBriefDigest(b) !== b.briefDigest)
    throw new SegmentIntelligenceError('DIGEST_MISMATCH', [b.briefId]);
  if (b.routing !== null && !promptRepairRoutingV1Schema.safeParse(b.routing).success)
    throw new SegmentIntelligenceError('HISTORY_INVALID', [b.briefId]);
  return b;
}

export type RepairBriefInput = {
  intent: ShotIntentSnapshotRefV1;
  shot: SegmentShotInputV1;
  profile: SegmentSelectionProfileV1;
  comparison: TakeComparisonV1;
  decision: SegmentSelectionDecisionV1;
  /** Any validated envelopes for this shot: Pass 0, Gate 2 or human. Other intents are ignored. */
  envelopes?: readonly QCFeedbackEnvelopeV1[];
  history?: readonly DirectorRepairBriefV1[];
  limits?: BriefLimits;
  routeDurations: readonly string[];
  packageDigest?: string | null;
  manifestDigest?: string | null;
};

const LADDER: ReadonlyArray<
  [PromptRepairRoutingV1['routes'][number]['route'], SegmentRepairRoute]
> = [
  ['m09b_material', 'm09b_material'],
  ['m09c', 'm09c_prompt'],
  ['m09a_blueprint', 'm09a_blueprint'],
];

export function planRepairBrief(input: RepairBriefInput): DirectorRepairBriefV1 {
  const intent = validateIntent(input.intent);
  const profile = validateSelectionProfile(input.profile);
  const comparison = validateTakeComparison(input.comparison);
  const decision = validateSegmentSelectionDecision(input.decision);
  if (
    decision.comparisonDigest !== comparison.comparisonDigest ||
    decision.intentSnapshotDigest !== intent.intentDigest ||
    comparison.profile.profileDigest !== profile.profileDigest
  )
    throw new SegmentIntelligenceError('INPUT_INVALID');
  const validated = (input.envelopes ?? [])
    .map((e) => {
      try {
        return validateQCFeedbackEnvelope(e);
      } catch {
        throw new SegmentIntelligenceError('ENVELOPE_INVALID');
      }
    })
    .filter((e) => e.intentSnapshotDigest === intent.intentDigest);
  const envelopes = [...new Map(validated.map((e) => [e.envelopeDigest, e])).values()].sort(
    (a, b) =>
      a.envelopeDigest < b.envelopeDigest ? -1 : a.envelopeDigest > b.envelopeDigest ? 1 : 0,
  );
  const history = (input.history ?? [])
    .map(validateDirectorRepairBrief)
    .filter((b) => b.intentSnapshotDigest === intent.intentDigest);
  const knownTakeAssetIds = input.shot.takes
    .filter((t) => t.available)
    .map((t) => t.assetId)
    .sort();
  const allDigests = envelopes.map((e) => e.envelopeDigest);

  // 1. Proposed route before bounds.
  let route: SegmentRepairRoute;
  let routing: PromptRepairRoutingV1 | null = null;
  let sourceEnvelopeDigests = allDigests;
  let addressedDefects: string[] = [];
  let stopReason: DirectorRepairBriefV1['stopReason'] = null;
  const reasons: string[] = [];
  const candidates = comparison.candidates;
  if (decision.chosen) {
    const ops = decision.m07.kind === 'proposal' ? decision.m07.proposal.operations : [];
    route =
      ops.some((op) => op.kind === 'replaceTake') ||
      (ops.length === 0 && input.shot.choiceAssetId !== decision.chosen.assetId)
        ? 'm07_alternate_take'
        : 'm07_select_trim';
    reasons.push('eligible_footage');
  } else if (decision.outcome === 'NO_DECISION') {
    route = 'human_review';
    reasons.push(
      decision.m07.kind === 'none' && decision.m07.reasons.includes(SI_BEAT_ABSTENTION)
        ? SI_BEAT_ABSTENTION
        : 'no_footage_to_compare',
    );
  } else {
    addressedDefects = uniqueSorted(candidates.flatMap((c) => c.defects)).slice(0, 32);
    const semanticCode = (code: string) => code in SI_SEMANTIC_DEFECT_AXES;
    const unevaluated = envelopes.some(
      (e) =>
        !(SI_SEMANTIC_EVALUATORS as readonly string[]).includes(
          e.evaluatorProvenance.evaluatorKind,
        ) &&
        (e.defectCodes.some(semanticCode) ||
          e.recommendedActions.some((a) => a.targetDefects.some(semanticCode))),
    );
    const routed = envelopes.map((e) => ({ e, routing: routeRepairActions(e) }));
    const rung = LADDER.map(([from, to]) => {
      const hit = routed.find((r) => r.routing.routes.some((x) => x.route === from));
      return hit ? { to, hit, from } : null;
    }).find((x) => x !== null);
    const unproven = candidates.some(
      (c) => c.technical.status !== 'CLEAN' && !Object.values(c.axes).includes('CONTRADICTED'),
    );
    if (unevaluated) {
      route = 'human_review';
      stopReason = 'SEMANTIC_DEFECT_UNEVALUATED';
    } else if (rung) {
      route = rung.to;
      routing = rung.hit.routing;
      sourceEnvelopeDigests = [rung.hit.e.envelopeDigest];
      const ids = new Set(
        rung.hit.routing.routes.filter((x) => x.route === rung.from).map((x) => x.actionId),
      );
      addressedDefects = uniqueSorted(
        rung.hit.e.recommendedActions
          .filter((a) => ids.has(a.actionId))
          .flatMap((a) => a.targetDefects),
      );
      reasons.push('repair_action_routed');
    } else if (unproven) {
      route = 'human_review';
      stopReason = 'UNCERTAIN_NOT_RETRIED';
      reasons.push('reqc_needed');
    } else route = 'new_generation_rule12';
  }

  const idempotencyKey = editorSha256({
    intentSnapshotDigest: intent.intentDigest,
    comparisonDigest: comparison.comparisonDigest,
    profileDigest: profile.profileDigest,
    sourceEnvelopeDigests,
    route,
    addressedDefects,
    knownTakeAssetIds,
  });
  const replay = history.find((b) => b.idempotencyKey === idempotencyKey);
  if (replay) return replay;

  // 2. Bounds (PO Q-D6), convergence, duration (PO Q-D4).
  const { limit, sources } = effectiveBriefLimit(profile, input.limits);
  const regenerations = [
    ...new Map(
      history.filter((b) => b.generation !== null).map((b) => [b.idempotencyKey, b]),
    ).values(),
  ];
  let ordinal: number | null = null;
  let generation: DirectorRepairBriefV1['generation'] = null;
  if (route === 'new_generation_rule12') {
    const latest = [...regenerations].sort(
      (a, b) => (b.attempt.ordinal ?? 0) - (a.attempt.ordinal ?? 0),
    )[0];
    const fresh = latest
      ? knownTakeAssetIds.filter((id) => !latest.knownTakeAssetIds.includes(id))
      : [];
    const contradictedAxes = (assetId: string) =>
      new Set(
        candidates
          .filter((c) => c.assetId === assetId)
          .flatMap((c) => SI_AXES.filter((a) => c.axes[a] === 'CONTRADICTED')),
      );
    // Slice 2 (N6, KI-297): after a brief that addressed no defect token, a new take also counts
    // when an axis contradicted on it is contradicted on another take of this lineage as well.
    const repeatedContradiction = (assetId: string) =>
      latest?.addressedDefects.length === 0 &&
      [...contradictedAxes(assetId)].some((axis) =>
        knownTakeAssetIds.some((other) => other !== assetId && contradictedAxes(other).has(axis)),
      );
    const stillDefective = (assetId: string) =>
      comparison.excludedTakes.some(
        (t) => t.assetId === assetId && t.reason === 'no_usable_frame',
      ) ||
      candidates.some(
        (c) => c.assetId === assetId && c.defects.some((d) => latest?.addressedDefects.includes(d)),
      ) ||
      repeatedContradiction(assetId);
    if (latest && fresh.length && fresh.every(stillDefective)) {
      route = 'human_review';
      stopReason = 'REPAIR_NOT_CONVERGING';
    } else if (regenerations.length >= limit) {
      route = 'human_review';
      stopReason = 'ATTEMPTS_EXHAUSTED';
    } else {
      try {
        generation = {
          editorialMicroseconds: intent.targetDurationTicks,
          marginMicroseconds: String(SI_GENERATION_MARGIN_MICROSECONDS) as '1000000',
          proposedProviderDuration: mapGenerationDuration(
            BigInt(intent.targetDurationTicks),
            input.routeDurations,
          ),
          quantity: 1,
          packageDigest: input.packageDigest ?? null,
          manifestDigest: input.manifestDigest ?? null,
          approval: 'rule12_individual',
          executionBoundary: 'm09d_regeneration_brief_only',
        };
        ordinal = regenerations.length + 1;
        reasons.push('no_eligible_footage');
      } catch (error) {
        if (
          !(error instanceof SegmentIntelligenceError) ||
          error.code !== 'GENERATION_DURATION_UNAVAILABLE'
        )
          throw error;
        route = 'm09a_blueprint';
        reasons.push('generation_duration_unavailable');
      }
    }
  }
  const body = {
    schemaVersion: 1 as const,
    briefId: `sib_${idempotencyKey.slice(0, 40)}`,
    idempotencyKey,
    intentSnapshotDigest: intent.intentDigest,
    decisionDigest: decision.decisionDigest,
    profileDigest: profile.profileDigest,
    sourceEnvelopeDigests,
    route,
    routing,
    addressedDefects,
    knownTakeAssetIds,
    attempt: {
      priorRegenerationBriefs: regenerations.length,
      regenerationBriefLimit: limit,
      limitSources: sources,
      ordinal,
      priorBriefIds: history.map((b) => b.briefId).sort(),
    },
    generation,
    stopReason,
    reasons: uniqueSorted(reasons),
    requiresHumanApproval: true as const,
    executionBoundary: 'm09d_repair_brief_only' as const,
  };
  return validateDirectorRepairBrief({ ...body, briefDigest: computeBriefDigest(body) });
}
