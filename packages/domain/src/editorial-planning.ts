import type {
  QCFeedbackEnvelopeV1,
  ShotIntentSnapshotRefV1,
} from '../../contracts/src/production-boundary';
import type {
  HumanSegmentObservationV1,
  SegmentSelectionProfileV1,
  SegmentShotInputV1,
  TakeMaterialRiskV1,
} from '../../contracts/src/segment-intelligence';
import type { BriefLimits, DecisionTarget } from './director-decision';
import type { SourceQCBundle } from './segment-candidates';
import type {
  EditorialAudioObservationV1,
  EditorialGraftDonorV1,
} from '../../contracts/src/editorial-plan';
import type { DirectorRepairBriefV1 } from '../../contracts/src/segment-intelligence';
import {
  decideSegmentSelection,
  planRepairBrief,
  type WindowPlacementInput,
} from './director-decision';
import { buildEditorialPlan } from './editorial-plan';
import { validateQCFeedbackEnvelope } from './production-boundary';
import { buildSegmentCandidates } from './segment-candidates';
import { compareTakes } from './take-comparison';

/*
 * Pure, in-memory planning: D1 → D2 → D3 (with placement inputs) → D4, then the editorial envelope.
 * Shared by application composition and the transactional I5 repository. No persistence,
 * supplier, provider, FFmpeg or model dependency. Every output is reviewable only.
 */

export type SegmentIntelligencePlanInput = {
  intent: ShotIntentSnapshotRefV1;
  shot: SegmentShotInputV1;
  profile: SegmentSelectionProfileV1;
  qc: readonly SourceQCBundle[];
  semanticEnvelopes?: readonly QCFeedbackEnvelopeV1[];
  observations?: readonly HumanSegmentObservationV1[];
  materialRisks?: readonly TakeMaterialRiskV1[];
  target?: DecisionTarget;
  repair?: {
    envelopes?: readonly QCFeedbackEnvelopeV1[];
    history?: readonly DirectorRepairBriefV1[];
    limits?: BriefLimits;
    routeDurations: readonly string[];
    packageDigest?: string | null;
    manifestDigest?: string | null;
  };
  createdAt: string;
};

export type EditorialPlanServiceInput = SegmentIntelligencePlanInput & {
  placement?: WindowPlacementInput;
  audioObservations?: readonly EditorialAudioObservationV1[];
  graftDonors?: readonly EditorialGraftDonorV1[];
};
import type { EditorialPlanResult } from '../../contracts/src/studio-segment-intelligence';
export function editorialPlan(input: EditorialPlanServiceInput): EditorialPlanResult {
  const result = buildSegmentCandidates({
    intent: input.intent,
    shot: input.shot,
    profile: input.profile,
    qc: input.qc,
    ...(input.semanticEnvelopes ? { semanticEnvelopes: input.semanticEnvelopes } : {}),
    ...(input.observations ? { observations: input.observations } : {}),
    ...(input.materialRisks ? { materialRisks: input.materialRisks } : {}),
  });
  const comparison = compareTakes({
    intent: input.intent,
    shot: input.shot,
    profile: input.profile,
    result,
  });
  const decision = decideSegmentSelection({
    intent: input.intent,
    shot: input.shot,
    profile: input.profile,
    comparison,
    qc: input.qc,
    ...(input.target ? { target: input.target } : {}),
    ...(input.placement ? { placement: input.placement } : {}),
    createdAt: input.createdAt,
  });
  const repair = input.repair;
  const brief = repair
    ? planRepairBrief({
        intent: input.intent,
        shot: input.shot,
        profile: input.profile,
        comparison,
        decision,
        envelopes: [
          // As the Slice 1 service: an invalid Pass 0 bundle is NO_EVIDENCE and informs no route.
          ...input.qc.flatMap((b) => {
            try {
              return [validateQCFeedbackEnvelope(b.envelope)];
            } catch {
              return [];
            }
          }),
          ...(input.semanticEnvelopes ?? []),
          ...(repair.envelopes ?? []),
        ],
        history: repair.history ?? [],
        ...(repair.limits ? { limits: repair.limits } : {}),
        routeDurations: repair.routeDurations,
        packageDigest: repair.packageDigest ?? null,
        manifestDigest: repair.manifestDigest ?? null,
      })
    : null;
  const plan = buildEditorialPlan({
    intent: input.intent,
    shot: input.shot,
    profile: input.profile,
    comparison,
    decision,
    brief,
    ...(input.placement ? { placement: input.placement } : {}),
    ...(input.audioObservations ? { audioObservations: input.audioObservations } : {}),
    ...(input.graftDonors ? { graftDonors: input.graftDonors } : {}),
    ...(input.target ? { target: input.target } : {}),
    createdAt: input.createdAt,
  });
  return { candidates: result.candidates, comparison, decision, brief, plan };
}
