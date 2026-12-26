import type {
  ProductionScopeRefV1,
  QCFeedbackEnvelopeV1,
  QCRepairActionRefV1,
} from '../../../packages/contracts/src/production-boundary';
import {
  qcFeedbackEnvelopeDigest,
  qcRepairActionRefDigest,
} from '../../../packages/domain/src/production-boundary';
import { sha } from '../m09b/materials';

/*
 * WS-M09C fixtures: D-227 QC envelopes built with the shared digest functions. No producer of an
 * M09 brief-only action exists yet (WS-M08 Gate A emits only `deterministic_trim`), so the repair
 * loop is exercised with these.
 */

type BriefKind = QCRepairActionRefV1['actionKind'];

export function action(
  actionId: string,
  actionKind: BriefKind,
  targetDefects: string[],
  overrides: Partial<Omit<QCRepairActionRefV1, 'actionDigest'>> = {},
): QCRepairActionRefV1 {
  const brief = [
    'prompt_constraint_patch',
    'keyframe_reanchor',
    'controlled_regeneration',
    'script_beat_split',
  ].includes(actionKind);
  const mapped: Record<string, QCRepairActionRefV1['mappedEditorOperationKind']> = {
    deterministic_trim: 'trim',
    audio_bed_rebalance: 'setMix',
    framing_fit_adjust: 'setFit',
    alternate_take_swap: 'replaceTake',
  };
  const body: Omit<QCRepairActionRefV1, 'actionDigest'> = {
    schemaVersion: 1,
    actionId,
    tier: actionKind === 'alternate_take_swap' ? 2 : 1,
    actionKind,
    executionBoundary: brief ? 'm09_repair_brief_only' : 'm07_editor_proposal',
    mappedEditorOperationKind: brief ? null : (mapped[actionKind] ?? null),
    requiresHumanApproval: true,
    requiresPostRepairReQC: true,
    targetDefects,
    faultRangeTicks: { inPTS: '1000000', outPTS: '2000000' },
    ...overrides,
  };
  return { ...body, actionDigest: qcRepairActionRefDigest(body) };
}

export function envelope(
  scope: ProductionScopeRefV1,
  intentSnapshotDigest: string,
  recommendedActions: QCRepairActionRefV1[],
  envelopeId = 'qce_m09c_fixture',
): QCFeedbackEnvelopeV1 {
  const body: Omit<QCFeedbackEnvelopeV1, 'envelopeDigest'> = {
    schemaVersion: 1,
    envelopeId,
    scope,
    evaluatedAsset: {
      schemaVersion: 1,
      assetId: 'asset_take_m09c',
      sha256: sha('asset_take_m09c'),
      assetRole: 'generated_take',
      mimeType: 'video/mp4',
      sizeBytes: 1_000_000,
      probeDigest: sha('probe_m09c'),
    },
    intentSnapshotDigest,
    technicalOutcome: 'TECHNICAL_FAIL',
    cinematicVerdict: 'UNVERIFIED_TECHNICAL_ONLY',
    releaseEligible: false,
    grantsCapabilityCertification: false,
    authorizesAutoPromotionOrRepair: false,
    highestCompletedPass: 0,
    evaluationScope: 'shot_clip',
    defectCodes: [...new Set(recommendedActions.flatMap((a) => a.targetDefects))],
    recommendedActions,
    evaluatorProvenance: {
      evaluatorKind: 'ffmpeg_signal_v1',
      toolDigest: sha('tool_m09c'),
      independentFromGenerator: true,
      humanDecisionRef: null,
    },
    createdAt: '2026-11-02T00:00:00.000Z',
  };
  return { ...body, envelopeDigest: qcFeedbackEnvelopeDigest(body) };
}

/** Every route: one patch with mapped, unmapped and mixed defects, three other briefs and an M07 kind. */
export function allKindsActions(): QCRepairActionRefV1[] {
  return [
    action('act_patch', 'prompt_constraint_patch', [
      'freeze_segment',
      'black_segment',
      'silence_segment',
    ]),
    action('act_reanchor', 'keyframe_reanchor', ['identity_drift']),
    action('act_regen', 'controlled_regeneration', ['freeze_segment']),
    action('act_split', 'script_beat_split', ['pacing_overrun']),
    action('act_trim', 'deterministic_trim', ['black_segment']),
  ];
}
