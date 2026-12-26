import {
  WorkflowManifestError,
  workflowManifestV1Schema,
  WORKFLOW_M07_KINDS,
  type WorkflowManifestV1,
  type WorkflowManifestReason,
  type WorkflowM07Kind,
} from '../../contracts/src/workflow-manifest';
import { canonicalEditorJson, editorSha256 } from './editor-canonical';
import { editorTime } from './editor';

export function workflowManifestDigest(
  value: Omit<WorkflowManifestV1, 'manifestDigest'> | WorkflowManifestV1,
): string {
  const body = Object.fromEntries(
    Object.entries(value).filter(([key]) => key !== 'manifestDigest'),
  );
  return editorSha256(body);
}
/** Closed registry describes type-checking only; it contains no executable handlers. */
export const WORKFLOW_M07_REGISTRY = {
  technical_analysis: {
    scopes: ['take', 'shot'],
    inputs: ['source'],
    required: [['source']],
    output: 'analysis',
  },
  technical_trim_proposal: {
    scopes: ['take', 'shot'],
    inputs: ['source', 'segment', 'analysis', 'assembly'],
    required: [['source', 'segment'], ['analysis'], ['assembly']],
    output: 'proposal',
  },
  apply_proposal: {
    scopes: ['take', 'shot'],
    inputs: ['proposal', 'assembly', 'source'],
    required: [['proposal'], ['assembly']],
    output: 'assembly',
  },
  build_shot_assembly: {
    scopes: ['shot'],
    inputs: ['segment', 'assembly'],
    required: [['segment', 'assembly']],
    output: 'assembly',
  },
  build_scene_assembly: {
    scopes: ['scene'],
    inputs: ['assembly'],
    required: [['assembly']],
    output: 'assembly',
  },
  local_render: {
    scopes: ['shot', 'scene', 'film'],
    inputs: ['assembly', 'source'],
    required: [['assembly']],
    output: 'render',
  },
} satisfies Record<
  WorkflowM07Kind,
  { scopes: string[]; inputs: string[]; required: string[][]; output: string }
>;

export function validateWorkflowManifest(value: unknown): WorkflowManifestV1 {
  const reasons: WorkflowManifestError['reasons'] = [];
  const refuse = (reason: WorkflowManifestReason, ...ids: string[]) =>
    reasons.push({ reason, ids });
  // Inspect values as data; never evaluate a selector, parameter or expression.
  let nodes = 0;
  const scan = (v: unknown, key = '', depth = 0) => {
    if (++nodes > 100_000 || depth > 32) {
      if (nodes === 100_001 || depth === 33) refuse('UNBOUNDED', key);
      return;
    }
    if (typeof v === 'string') {
      if (/^latest$/iu.test(v)) refuse('UNRESOLVED_SELECTOR', key);
      if (/[\\/]|:\/\/|^[A-Za-z]:|[{};`]|=>|\b(?:eval|function|import|require)\s*\(/u.test(v))
        refuse('FORBIDDEN_VALUE', key);
    } else if (typeof v === 'number' && !Number.isFinite(v)) refuse('UNBOUNDED', key);
    else if (Array.isArray(v)) v.forEach((item) => scan(item, key, depth + 1));
    else if (v && typeof v === 'object')
      for (const [k, item] of Object.entries(v)) {
        if (/^(?:path|url|code|script|selector)$/iu.test(k))
          refuse(k === 'selector' ? 'UNRESOLVED_SELECTOR' : 'FORBIDDEN_VALUE', k);
        scan(item, k, depth + 1);
      }
  };
  scan(value);
  try {
    if (new TextEncoder().encode(JSON.stringify(value)).byteLength > 1_048_576) refuse('UNBOUNDED');
  } catch {
    refuse('SCHEMA_INVALID');
  }
  if (reasons.length) throw new WorkflowManifestError(reasons);
  const parsed = workflowManifestV1Schema.safeParse(value);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const path = issue.path.map(String);
      const key = path.at(-1) ?? '';
      refuse(
        path.includes('profiles')
          ? 'PROFILE_MISSING'
          : ['kind', 'kindVersion', 'schemaVersion'].includes(key)
            ? 'UNKNOWN_KIND_VERSION'
            : /revision$/iu.test(key)
              ? 'INPUT_REVISION_MISSING'
              : path.includes('dependencyOutcomes')
                ? 'DEPENDENCY_OUTCOME_UNDEFINED'
                : issue.code === 'too_big' ||
                    path.includes('parameters') ||
                    path.includes('maxLocalConcurrency')
                  ? 'UNBOUNDED'
                  : 'SCHEMA_INVALID',
        path.join('_'),
      );
    }
    throw new WorkflowManifestError(reasons);
  }
  const m = parsed.data;
  if (workflowManifestDigest(m) !== m.manifestDigest) refuse('DIGEST_MISMATCH', m.manifestId);
  const unique = (ids: string[], reason: WorkflowManifestReason) => {
    if (new Set(ids).size !== ids.length) refuse(reason, ...ids);
  };
  unique(
    m.steps.map((s) => s.stepId),
    'DUPLICATE_STEP_ID',
  );
  unique(m.scope.orderedOwnerIds, 'INPUT_REFERENCE_INVALID');
  unique(m.scope.orderedSourceIds, 'INPUT_REFERENCE_INVALID');
  const input = m.inputSnapshot;
  for (const ids of [
    input.sources.map((s) => s.sourceId),
    input.segments.map((s) => s.segmentId),
    input.assemblies.map((s) => s.assemblyId),
  ])
    unique([...ids], 'INPUT_REFERENCE_INVALID');
  for (const id of m.scope.orderedSourceIds)
    if (!input.sources.some((s) => s.sourceId === id)) refuse('INPUT_REFERENCE_INVALID', id);
  for (const spec of input.shotSpecs) {
    if (
      !m.scope.orderedOwnerIds.includes(spec.ownerId) ||
      spec.scriptRevision !== input.scriptRevision
    )
      refuse('INPUT_REFERENCE_INVALID', spec.ownerId);
    if (editorSha256(spec.snapshot) !== spec.snapshotDigest)
      refuse('DIGEST_MISMATCH', spec.ownerId);
  }
  if (
    m.steps.some(
      (s) =>
        s.kind === 'build_shot_assembly' ||
        (s.kind === 'technical_trim_proposal' && s.scope === 'shot'),
    )
  )
    for (const ownerId of m.scope.orderedOwnerIds)
      if (!input.shotSpecs.some((spec) => spec.ownerId === ownerId))
        refuse('INPUT_REVISION_MISSING', ownerId);
  if (
    editorSha256({
      orderedOwnerIds: m.scope.orderedOwnerIds,
      orderedSourceIds: m.scope.orderedSourceIds,
    }) !== input.orderDigest
  )
    refuse('DIGEST_MISMATCH', 'orderDigest');
  const steps = new Map(m.steps.map((s) => [s.stepId, s]));
  const visiting = new Set<string>(),
    visited = new Set<string>();
  const visit = (id: string) => {
    if (visiting.has(id)) {
      refuse('CYCLE', id);
      return;
    }
    if (visited.has(id)) return;
    visiting.add(id);
    const s = steps.get(id);
    if (!s) refuse('INPUT_REFERENCE_INVALID', id);
    else s.dependsOnStepIds.forEach(visit);
    visiting.delete(id);
    visited.add(id);
  };
  m.steps.forEach((s) => visit(s.stepId));
  for (const s of m.steps) {
    const rule: { scopes: string[]; inputs: string[]; required: string[][]; output: string } =
      WORKFLOW_M07_REGISTRY[s.kind];
    if (!(WORKFLOW_M07_KINDS as readonly string[]).includes(s.kind) || s.kindVersion !== 1)
      refuse('UNKNOWN_KIND_VERSION', s.stepId);
    if (
      !rule.scopes.includes(s.scope) ||
      (m.scope.kind === 'takes' && s.scope !== 'take') ||
      (m.scope.kind === 'shots' && !['take', 'shot'].includes(s.scope)) ||
      (m.scope.kind === 'scene' && s.scope === 'film')
    )
      refuse('SCOPE_INCOMPATIBLE', s.stepId);
    if (s.failurePolicy !== m.executionPolicy.failurePolicy)
      refuse('POLICY_INCOMPATIBLE', s.stepId);
    unique(s.dependsOnStepIds, 'INPUT_REFERENCE_INVALID');
    unique(
      s.dependencyOutcomes.map((d) => d.stepId),
      'DEPENDENCY_OUTCOME_UNDEFINED',
    );
    unique(
      s.inputBindings.map((b) => b.inputId),
      'SLOT_INCOMPATIBLE',
    );
    unique(
      s.outputSlots.map((o) => o.slotId),
      'SLOT_INCOMPATIBLE',
    );
    for (const id of s.dependsOnStepIds) {
      const policy = s.dependencyOutcomes.find((p) => p.stepId === id);
      if (!policy) {
        refuse('DEPENDENCY_OUTCOME_UNDEFINED', s.stepId, id);
        continue;
      }
      unique(policy.acceptedOutcomes, 'POLICY_INCOMPATIBLE');
      if (
        !policy.acceptedOutcomes.includes('completed') ||
        policy.acceptedOutcomes.some((o) =>
          ['failed', 'blocked', 'cancelled', 'needs_review'].includes(o),
        )
      )
        refuse('POLICY_INCOMPATIBLE', s.stepId, id);
      const sceneGap = s.kind === 'build_scene_assembly' && steps.get(id)?.scope === 'shot';
      if (
        policy.acceptedOutcomes.includes('insufficient') &&
        !(
          sceneGap &&
          m.executionPolicy.allowIncompleteScene &&
          m.applyPolicy.onInsufficient === 'incomplete_draft' &&
          s.parameters.gapPolicy === 'named_gaps'
        )
      )
        refuse('POLICY_INCOMPATIBLE', s.stepId, id);
      if (
        sceneGap &&
        m.executionPolicy.allowIncompleteScene &&
        !policy.acceptedOutcomes.includes('insufficient')
      )
        refuse('POLICY_INCOMPATIBLE', s.stepId, id);
    }
    if (s.dependencyOutcomes.some((p) => !s.dependsOnStepIds.includes(p.stepId)))
      refuse('DEPENDENCY_OUTCOME_UNDEFINED', s.stepId);
    if (
      s.kind === 'build_scene_assembly' &&
      (s.parameters.gapPolicy === 'named_gaps') !==
        (m.executionPolicy.allowIncompleteScene &&
          m.applyPolicy.onInsufficient === 'incomplete_draft')
    )
      refuse('POLICY_INCOMPATIBLE', s.stepId);
    for (const b of s.inputBindings) {
      if (!rule.inputs.includes(b.type)) refuse('SLOT_INCOMPATIBLE', s.stepId, b.inputId);
      if (b.from.kind === 'step') {
        const producer = steps.get(b.from.stepId);
        const ref = b.from;
        const slot = producer?.outputSlots.find((o) => o.slotId === ref.slotId);
        if (!s.dependsOnStepIds.includes(b.from.stepId) || !slot) {
          refuse('INPUT_REFERENCE_INVALID', s.stepId, b.inputId);
          continue;
        }
        if (slot.type !== b.type) refuse('SLOT_INCOMPATIBLE', s.stepId, b.inputId);
        if (slot.scope !== b.scope) refuse('SCOPE_INCOMPATIBLE', s.stepId, b.inputId);
        if (slot.cardinality !== b.cardinality)
          refuse('CARDINALITY_INCOMPATIBLE', s.stepId, b.inputId);
      } else {
        const collection = b.from.collection;
        const type =
          collection === 'sources' ? 'source' : collection === 'segments' ? 'segment' : 'assembly';
        if (b.type !== type) refuse('SLOT_INCOMPATIBLE', s.stepId, b.inputId);
        unique(b.from.ids, 'INPUT_REFERENCE_INVALID');
        for (const id of b.from.ids)
          if (
            !(
              input[collection] as Array<{
                sourceId?: string;
                segmentId?: string;
                assemblyId?: string;
              }>
            ).some((v) => (v.sourceId ?? v.segmentId ?? v.assemblyId) === id)
          )
            refuse('INPUT_REFERENCE_INVALID', id);
        if ((b.cardinality === 'one') !== (b.from.ids.length === 1))
          refuse('CARDINALITY_INCOMPATIBLE', s.stepId, b.inputId);
      }
      if (!(
        b.scope === s.scope ||
        (s.scope === 'shot' && b.scope === 'take') ||
        (s.kind === 'build_scene_assembly' && b.scope === 'shot')
      ))
        refuse('SCOPE_INCOMPATIBLE', s.stepId, b.inputId);
    }
    for (const required of rule.required)
      if (!s.inputBindings.some((b) => required.includes(b.type)))
        refuse('SLOT_INCOMPATIBLE', s.stepId);
    for (const o of s.outputSlots) {
      if (o.type !== rule.output) refuse('SLOT_INCOMPATIBLE', s.stepId, o.slotId);
      if (o.scope !== s.scope) refuse('SCOPE_INCOMPATIBLE', s.stepId, o.slotId);
      if (o.cardinality !== 'one') refuse('CARDINALITY_INCOMPATIBLE', s.stepId, o.slotId);
    }
    if (
      'profileDigest' in s.parameters &&
      s.parameters.profileDigest !==
        (s.kind === 'technical_analysis'
          ? m.profiles.technicalAnalysis.digest
          : m.profiles.trim.digest)
    )
      refuse('PROFILE_MISSING', s.stepId);
    if (s.kind === 'apply_proposal' && s.parameters.applyPolicyDigest !== m.applyPolicy.digest)
      refuse('POLICY_INCOMPATIBLE', s.stepId);
    if ('orderDigest' in s.parameters && s.parameters.orderDigest !== input.orderDigest)
      refuse('DIGEST_MISMATCH', s.stepId);
    if (s.kind === 'technical_analysis' && s.parameters.range) {
      try {
        if (editorTime(s.parameters.range.inPTS) >= editorTime(s.parameters.range.outPTS))
          refuse('UNBOUNDED', s.stepId);
      } catch {
        refuse('UNBOUNDED', s.stepId);
      }
    }
  }
  if (
    m.executionPolicy.allowIncompleteScene !==
    (m.applyPolicy.onInsufficient === 'incomplete_draft')
  )
    refuse('POLICY_INCOMPATIBLE', m.manifestId);
  if (reasons.length) throw new WorkflowManifestError(reasons);
  // Return a detached, normalized JSON value; validation never writes state or starts work.
  return JSON.parse(canonicalEditorJson(m)) as WorkflowManifestV1;
}
