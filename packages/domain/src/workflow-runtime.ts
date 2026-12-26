import {
  workflowRunStartV1Schema,
  WorkflowRuntimeError,
  WORKFLOW_RUNTIME_PROFILE as P,
  type WorkflowRunStartV1,
  type WorkflowPhase,
} from '../../contracts/src/workflow-runtime';
import { validateWorkflowManifest } from './workflow-manifest';
import { canonicalEditorJson, editorSha256 } from './editor-canonical';
import { validateQCAnalysisIdentity, computeQCProfileDigest } from './cinematic-qc';
import { validateShotIntentSnapshotRef } from './production-boundary';
export const workflowKey = (...parts: unknown[]) => editorSha256(parts);
export const workflowRequestDigest = (request: WorkflowRunStartV1) =>
  workflowKey('studio_workflow.start:v1', request);
function refuse(code: string): never {
  throw new WorkflowRuntimeError(code);
}
const equal = (a: unknown, b: unknown) => canonicalEditorJson(a) === canonicalEditorJson(b);
export function validateWorkflowRunStart(value: unknown): WorkflowRunStartV1 {
  let json: string;
  try {
    json = JSON.stringify(value);
  } catch {
    return refuse('WORKFLOW_INPUT_INVALID');
  }
  if (new TextEncoder().encode(required(json)).length > 2 * P.jsonBytes)
    refuse('WORKFLOW_INPUT_TOO_LARGE');
  const parsed = workflowRunStartV1Schema.safeParse(value);
  if (!parsed.success) refuse('WORKFLOW_INPUT_INVALID');
  const r = required(parsed.data),
    m = validateWorkflowManifest(r.manifest);
  if (new TextEncoder().encode(canonicalEditorJson(r.executionInput)).length > P.jsonBytes)
    refuse('WORKFLOW_INPUT_TOO_LARGE');
  if (
    m.applyPolicy.mode !== 'review_each' ||
    m.executionPolicy.allowIncompleteScene ||
    m.executionPolicy.resourceProfileVersion !== 1
  )
    refuse('WORKFLOW_POLICY_UNSUPPORTED');
  if (m.executionPolicy.maxLocalConcurrency !== 1) refuse('WORKFLOW_CONCURRENCY_UNSUPPORTED');
  if (m.steps.some((s) => !['technical_analysis', 'technical_trim_proposal'].includes(s.kind)))
    refuse('WORKFLOW_KIND_UNSUPPORTED');
  if (
    m.steps.some(
      (s) => s.outputSlots.length !== 1 || s.inputBindings.some((b) => b.cardinality !== 'one'),
    )
  )
    refuse('WORKFLOW_CARDINALITY_UNSUPPORTED');
  const used = new Set<string>(),
    items = new Set<string>();
  for (const i of r.executionInput.items) {
    if (items.has(i.itemId)) refuse('WORKFLOW_DUPLICATE_ITEM');
    items.add(i.itemId);
    if (
      !m.scope.orderedOwnerIds.includes(i.ownerId) ||
      !m.scope.orderedSourceIds.includes(i.sourceId)
    )
      refuse('WORKFLOW_INPUT_MISMATCH');
    const id = validateQCAnalysisIdentity(i.identity),
      intent = validateShotIntentSnapshotRef(i.intent);
    if (
      !equal(id.scope, intent.scope) ||
      id.workspaceId !== m.workspaceId ||
      id.scope.projectId !== m.projectId ||
      id.scope.contentId !== m.contentId ||
      id.sourceId !== i.sourceId ||
      id.intentSnapshotDigest !== intent.intentDigest ||
      id.assetId !== i.asset.assetId ||
      id.assetSha256 !== i.asset.sha256 ||
      id.probeDigest !== i.asset.probeDigest ||
      id.profileDigest !== computeQCProfileDigest(i.config) ||
      i.clipRange.sourceId !== i.sourceId ||
      id.scope.contentRevision !== m.inputSnapshot.contentRevision ||
      id.scope.scriptRevision !== m.inputSnapshot.scriptRevision
    )
      refuse('WORKFLOW_INPUT_MISMATCH');
    const src = m.inputSnapshot.sources.find((s) => s.sourceId === i.sourceId);
    if (
      src?.assetId !== i.asset.assetId ||
      src.sha256 !== i.asset.sha256 ||
      src.probeDigest !== i.asset.probeDigest
    )
      refuse('WORKFLOW_INPUT_MISMATCH');
    if (
      (src.sourceKind === 'generated_take' && i.asset.assetRole !== 'generated_take') ||
      (src.sourceKind === 'imported_media' && i.asset.assetRole !== 'imported_media')
    )
      refuse('WORKFLOW_ASSET_ROLE_MISMATCH');
    if (
      id.profileId !== m.profiles.technicalAnalysis.id ||
      id.profileVersion !== m.profiles.technicalAnalysis.version
    )
      refuse('WORKFLOW_PROFILE_MISMATCH');
    const specs = m.inputSnapshot.shotSpecs.filter((s) => s.ownerId === i.ownerId);
    if (specs.length !== 1 || required(specs[0]).shotSpecRevision !== intent.shotSpecRevision)
      refuse('WORKFLOW_INTENT_UNBOUND');
    const nodes = i.stepIds.map(
      (id) => m.steps.find((s) => s.stepId === id) ?? refuse('WORKFLOW_INPUT_MISMATCH'),
    );
    const analysis = nodes.find((s) => s.kind === 'technical_analysis');
    if (
      !analysis ||
      nodes[0] !== analysis ||
      analysis.dependsOnStepIds.length ||
      nodes.filter((s) => s.kind === 'technical_analysis').length !== 1
    )
      refuse('WORKFLOW_CARDINALITY_UNSUPPORTED');
    for (const s of nodes) {
      if (used.has(s.stepId)) refuse('WORKFLOW_DUPLICATE_NODE');
      used.add(s.stepId);
      for (const b of s.inputBindings) {
        if (
          b.from.kind === 'snapshot' &&
          b.from.ids.some(
            (id) =>
              !(b.type === 'source'
                ? id === i.sourceId
                : b.type === 'segment'
                  ? i.sourceBindings.some((x) => x.segmentId === id)
                  : id === i.target?.assemblyId),
          )
        )
          refuse('WORKFLOW_INPUT_MISMATCH');
      }
    }
    if (
      analysis.kind !== 'technical_analysis' ||
      analysis.parameters.profileDigest !== id.profileDigest ||
      analysis.parameters.toolDigest !== id.toolDigest ||
      !analysis.parameters.range ||
      !equal(analysis.parameters.range, { inPTS: i.clipRange.inPTS, outPTS: i.clipRange.outPTS })
    )
      refuse('WORKFLOW_INPUT_MISMATCH');
    if (nodes.length === 2) {
      const p = required(nodes[1]);
      if (
        p.kind !== 'technical_trim_proposal' ||
        !equal(p.dependsOnStepIds, [analysis.stepId]) ||
        p.inputBindings.filter((b) => b.from.kind === 'step').length !== 1 ||
        !p.inputBindings.some(
          (b) =>
            b.from.kind === 'step' &&
            b.from.stepId === analysis.stepId &&
            b.from.slotId === required(analysis.outputSlots[0]).slotId,
        ) ||
        !i.target ||
        !i.clipId ||
        !i.segmentTimebase ||
        !i.requiredDuration ||
        i.requiredDuration.frames === '0' ||
        p.parameters.profileDigest !== id.profileDigest
      )
        refuse('WORKFLOW_PROPOSAL_INPUT_MISSING');
      if (
        i.target.contentId !== m.contentId ||
        editorSha256(i.target.document) !== i.target.documentDigest ||
        !equal(i.target.document.output.fps, i.requiredDuration.fps)
      )
        refuse('WORKFLOW_TARGET_MISMATCH');
      const pin = m.inputSnapshot.assemblies.find(
        (a) => a.assemblyId === required(i.target).assemblyId,
      );
      if (
        pin?.revision !== i.target.assemblyRevision ||
        pin.timelineId !== i.target.timelineId ||
        pin.timelineRevision !== i.target.timelineRevision ||
        pin.documentDigest !== i.target.documentDigest
      )
        refuse('WORKFLOW_TARGET_MISMATCH');
      if (
        BigInt(required(i.requiredDuration).frames) *
          1000000n *
          BigInt(required(i.requiredDuration).fps.den) !==
        BigInt(i.intent.targetDurationTicks) * BigInt(required(i.requiredDuration).fps.num)
      )
        refuse('WORKFLOW_DURATION_MISMATCH');
      const ratio = i.intent.aspectRatio.split(':').map(Number);
      if (
        i.target.document.output.fps.num !== i.intent.fps * i.target.document.output.fps.den ||
        i.target.document.output.width * required(ratio[1]) !==
          i.target.document.output.height * required(ratio[0])
      )
        refuse('WORKFLOW_TARGET_MISMATCH');
      const clip = i.target.document.clips.find((c) => c.id === i.clipId);
      if (
        !clip ||
        !i.sourceBindings.some(
          (b) =>
            b.sourceId === i.sourceId &&
            b.segmentId === clip.segmentId &&
            b.segmentRevision === clip.segmentRevision,
        )
      )
        refuse('WORKFLOW_TARGET_MISMATCH');
    }
  }
  if (used.size !== m.steps.length || used.size > P.steps) refuse('WORKFLOW_UNBOUND_NODE');
  return r;
}
export function classifyWorkflowRecovery(phase: string): 'retry' | 'reconcile' | 'review' {
  if (
    [
      'prepared',
      'before_local_work',
      'recovery_classified',
      'local_result_verified',
      'before_proposal_commit',
    ].includes(phase)
  )
    return 'retry';
  if (phase === 'qc_attempt_bound') return 'reconcile';
  return 'review';
}
export function workflowRetryDelay(ordinal: number): number | null {
  return ordinal === 1 ? 250 : ordinal === 2 ? 1000 : null;
}
export function aggregateWorkflowOutcomes(states: string[]): string {
  if (
    states.some(
      (s) =>
        ![
          'completed',
          'failed',
          'insufficient',
          'blocked',
          'cancelled',
          'needs_review',
          'uncertain',
        ].includes(s),
    )
  )
    return 'running';
  if (states.some((s) => ['needs_review', 'uncertain'].includes(s))) return 'needs_review';
  if (states.every((s) => s === 'completed')) return 'completed';
  if (states.every((s) => s === 'cancelled')) return 'cancelled';
  return 'completed_with_issues';
}
export function isWorkflowPhase(value: string): value is WorkflowPhase {
  return [
    'prepared',
    'before_local_work',
    'qc_attempt_bound',
    'local_result_verified',
    'before_proposal_commit',
    'output_committed',
    'cancelled',
    'recovery_classified',
  ].includes(value);
}

function required<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new WorkflowRuntimeError('WORKFLOW_INTEGRITY');
  return value;
}
