import type {
  DirectorRepairBriefV1,
  SegmentCandidateV1,
  SegmentSelectionDecisionV1,
  TakeComparisonV1,
} from '../../contracts/src/segment-intelligence';
import { decideSegmentSelection, planRepairBrief } from '../../domain/src/director-decision';
import { validateQCFeedbackEnvelope } from '../../domain/src/production-boundary';
import { buildSegmentCandidates } from '../../domain/src/segment-candidates';
import { compareTakes } from '../../domain/src/take-comparison';

/*
 * WS-M09D Slice 1 — standalone, in-memory orchestration of D1 → D2 → D3 → D4. Not exported from a
 * barrel and not wired into `ApplicationService`, loopback, MCP or UI; no persistence, no producer
 * registration (PO Q-D7), no supplier, provider, FFmpeg or model (PO Q-D1). Every output is a
 * reviewable proposal or a brief.
 */

import type { SegmentIntelligencePlanInput } from '../../domain/src/editorial-planning';
export type { SegmentIntelligencePlanInput } from '../../domain/src/editorial-planning';
export type SegmentIntelligencePlan = {
  candidates: SegmentCandidateV1[];
  comparison: TakeComparisonV1;
  decision: SegmentSelectionDecisionV1;
  brief: DirectorRepairBriefV1 | null;
};

export function segmentIntelligencePlan(
  input: SegmentIntelligencePlanInput,
): SegmentIntelligencePlan {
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
          // D1 reads an invalid Pass 0 bundle as NO_EVIDENCE; only valid ones inform routing.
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
  return { candidates: result.candidates, comparison, decision, brief };
}
