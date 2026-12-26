import type {
  ProductionScopeRefV1,
  QCFeedbackEnvelopeV1,
  ShotIntentSnapshotRefV1,
} from './production-boundary';
import type { DirectorEditorialPlanV1 } from './editorial-plan';
import type {
  DirectorRepairBriefV1,
  SegmentCandidateV1,
  SegmentSelectionDecisionV1,
  TakeComparisonV1,
} from './segment-intelligence';
import { z } from 'zod';
import { editorId } from './studio-editor';
import type { WorkflowItemInput } from './workflow-runtime';
import type { SegmentSelectionProfileV1 } from './segment-intelligence';

export const segmentIntelligenceEvaluateSchema = z
  .object({
    contentId: editorId,
    assemblyId: editorId,
    segmentId: editorId,
    clientRequestId: editorId,
  })
  .strict();
export const segmentIntelligenceReadSchema = z
  .object({
    contentId: editorId,
    assemblyId: editorId,
    segmentId: editorId,
    evaluationId: editorId.optional(),
  })
  .strict();
export type SegmentIntelligenceRead = z.infer<typeof segmentIntelligenceReadSchema>;
export type SegmentIntelligencePins = z.infer<typeof segmentIntelligenceEvaluateSchema> & {
  item: WorkflowItemInput;
  contentRevision: number;
  scriptRevision: number;
  shotId: string;
  shotSpecId: string;
  shotSpecRevision: number;
  shotViewDigest: string;
  profile: SegmentSelectionProfileV1;
  routeDurations: readonly string[];
};
export type SegmentIntelligenceEvaluation = EditorialPlanResult & {
  /** Authorized outer projection; the embedded M09D decision is unchanged. */
  m07: EditorialPlanResult['decision']['m07'] | { kind: 'already_satisfied' };
  repairBrief: null | {
    route: 'TRIM_OR_SEGMENT_REPAIR' | 'REGENERATE_SAME_PROMPT' | 'ESCALATE_HUMAN';
    escalationReasons: string[];
  };
  editorialAction:
    | 'APPLY_PROPOSAL_AFTER_REVIEW'
    | 'CREATE_SEGMENT_THEN_PROPOSE'
    | 'KEEP_CURRENT_CLIP'
    | 'REQUEST_REGENERATION'
    | 'MANUAL_EDITORIAL_DECISION';
  evaluationId: string;
  replayed: boolean;
  requestDigest: string;
  shotInputDigest: string;
  qcEvidenceDigest: string;
  corruptBundleCount: number;
  proposalReviewState: 'pending' | 'applied' | 'rejected' | 'modified' | 'stale' | null;
  directorBriefQuota: { used: number; limit: number };
};
export type SegmentIntelligenceView = {
  contractVersion: 1;
  evaluation: SegmentIntelligenceEvaluation | null;
};
export type ShotRepairContext =
  | null
  | { status: 'corrupt'; evaluationId: string }
  | {
      status: 'fresh' | 'stale' | 'resolved';
      evaluationId: string;
      briefId: string | null;
      brief: DirectorRepairBriefV1 | null;
      storedRoute: string;
      directorBriefQuota: { used: number; limit: number };
      intentSnapshotDigest: string;
      pins: null | {
        scope: ProductionScopeRefV1;
        fps: ShotIntentSnapshotRefV1['fps'];
        aspectRatio: '9:16' | '16:9' | '1:1';
        shotSceneOrder: number;
        shotContentRevision: number;
      };
      envelopes: QCFeedbackEnvelopeV1[];
    };
export type EditorialPlanResult = {
  candidates: SegmentCandidateV1[];
  comparison: TakeComparisonV1;
  decision: SegmentSelectionDecisionV1;
  brief: DirectorRepairBriefV1 | null;
  plan: DirectorEditorialPlanV1;
};
