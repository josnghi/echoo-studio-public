import type {
  WorkflowManifestV1,
  WorkflowManifestStep,
} from '../../packages/contracts/src/workflow-manifest';
import { editorSha256 } from '../../packages/domain/src/editor-canonical';
import { workflowManifestDigest } from '../../packages/domain/src/workflow-manifest';
import { editorFixtureDigest as digest } from './editor';

export function manifestFixture(
  kind: 'per_take' | 'per_shot' | 'scene_batch' | 'review' = 'per_take',
): WorkflowManifestV1 {
  const scope = kind === 'per_take' ? 'take' : 'shot';
  const order = { orderedOwnerIds: ['owner'], orderedSourceIds: ['source'] };
  const orderDigest = editorSha256(order);
  const profile = { id: 'fixture', version: 1, digest };
  const analysis: WorkflowManifestStep = {
    stepId: 'analyze',
    kind: 'technical_analysis',
    kindVersion: 1,
    scope,
    dependsOnStepIds: [],
    dependencyOutcomes: [],
    failurePolicy: 'continue_independent',
    inputBindings: [
      {
        inputId: 'source',
        type: 'source',
        scope,
        cardinality: 'one',
        from: { kind: 'snapshot', collection: 'sources', ids: ['source'] },
      },
    ],
    parameters: { profileDigest: digest, toolDigest: digest },
    outputSlots: [{ slotId: 'analysis', type: 'analysis', scope, cardinality: 'one' }],
  };
  const m: WorkflowManifestV1 = {
    schemaVersion: 1,
    manifestId: 'manifest',
    definitionId: 'definition',
    definitionVersion: 1,
    manifestDigest: digest,
    workspaceId: 'workspace',
    projectId: 'project',
    contentId: 'content',
    scope: {
      kind: kind === 'scene_batch' ? 'scene' : kind === 'per_take' ? 'takes' : 'shots',
      ...order,
    },
    inputSnapshot: {
      contentRevision: 1,
      scriptRevision: 1,
      shotChoiceRevisions: [{ ownerId: 'owner', revision: 1 }],
      shotSpecs: [
        {
          ownerId: 'owner',
          shotSpecRevision: 1,
          scriptRevision: 1,
          snapshot: { durationSeconds: 8, visualDescription: 'Synthetic shot', dialogue: '' },
          snapshotDigest: editorSha256({
            durationSeconds: 8,
            visualDescription: 'Synthetic shot',
            dialogue: '',
          }),
        },
      ],
      sources: [
        {
          sourceId: 'source',
          sourceKind: 'generated_take',
          assetId: 'asset',
          sha256: digest,
          probeDigest: digest,
        },
      ],
      segments: [{ segmentId: 'segment', revision: 1, digest }],
      assemblies: [
        {
          assemblyId: 'draft',
          revision: 1,
          timelineId: 'timeline',
          timelineRevision: 2,
          documentDigest: digest,
        },
      ],
      orderDigest,
    },
    profiles: {
      technicalAnalysis: profile,
      trim: profile,
      output: profile,
      qc: profile,
      transitionRegistry: profile,
    },
    steps: [analysis],
    applyPolicy: {
      ...profile,
      mode: 'review_each',
      allowedProducerKinds: ['technical'],
      allowedOperationKinds: ['trim'],
      onUncertain: 'needs_review',
      onInsufficient: 'stop_item',
    },
    draftPolicy: { mode: 'new_draft', promote: 'explicit_user_only' },
    executionPolicy: {
      maxLocalConcurrency: 2,
      cancellationMode: 'checkpoint_and_stop',
      failurePolicy: 'continue_independent',
      allowIncompleteScene: false,
      resourceProfileVersion: 1,
    },
    requestedBy: 'fixture_user',
    createdAt: '2026-10-17T00:00:00.000Z',
  };
  if (kind === 'scene_batch') {
    m.executionPolicy.allowIncompleteScene = true;
    m.applyPolicy.onInsufficient = 'incomplete_draft';
    for (const id of ['shot_a', 'shot_b'])
      m.steps.push({
        ...analysis,
        stepId: id,
        kind: 'build_shot_assembly',
        scope: 'shot',
        inputBindings: [
          {
            inputId: 'selected',
            type: 'segment',
            scope: 'shot',
            cardinality: 'one',
            from: { kind: 'snapshot', collection: 'segments', ids: ['segment'] },
          },
        ],
        outputSlots: [{ slotId: 'cut', type: 'assembly', scope: 'shot', cardinality: 'one' }],
        parameters: { orderDigest },
      });
    m.steps.push({
      ...analysis,
      stepId: 'scene',
      kind: 'build_scene_assembly',
      scope: 'scene',
      dependsOnStepIds: ['shot_a', 'shot_b'],
      dependencyOutcomes: ['shot_a', 'shot_b'].map((stepId) => ({
        stepId,
        acceptedOutcomes: ['completed', 'insufficient'],
      })),
      inputBindings: ['shot_a', 'shot_b'].map((stepId) => ({
        inputId: stepId,
        type: 'assembly',
        scope: 'shot',
        cardinality: 'one',
        from: { kind: 'step', stepId, slotId: 'cut' },
      })),
      outputSlots: [{ slotId: 'cut', type: 'assembly', scope: 'scene', cardinality: 'one' }],
      parameters: { orderDigest, gapPolicy: 'named_gaps' },
    });
  }
  if (kind === 'review') {
    m.steps.push({
      ...analysis,
      stepId: 'propose',
      kind: 'technical_trim_proposal',
      dependsOnStepIds: ['analyze'],
      dependencyOutcomes: [{ stepId: 'analyze', acceptedOutcomes: ['completed'] }],
      inputBindings: [
        ...analysis.inputBindings,
        {
          inputId: 'findings',
          type: 'analysis',
          scope,
          cardinality: 'one',
          from: { kind: 'step', stepId: 'analyze', slotId: 'analysis' },
        },
        {
          inputId: 'target',
          type: 'assembly',
          scope,
          cardinality: 'one',
          from: { kind: 'snapshot', collection: 'assemblies', ids: ['draft'] },
        },
      ],
      parameters: { profileDigest: digest },
      outputSlots: [{ slotId: 'proposal', type: 'proposal', scope, cardinality: 'one' }],
    });
    m.steps.push({
      ...analysis,
      stepId: 'review',
      kind: 'apply_proposal',
      dependsOnStepIds: ['propose'],
      dependencyOutcomes: [{ stepId: 'propose', acceptedOutcomes: ['completed'] }],
      inputBindings: [
        {
          inputId: 'proposal',
          type: 'proposal',
          scope,
          cardinality: 'one',
          from: { kind: 'step', stepId: 'propose', slotId: 'proposal' },
        },
        {
          inputId: 'target',
          type: 'assembly',
          scope,
          cardinality: 'one',
          from: { kind: 'snapshot', collection: 'assemblies', ids: ['draft'] },
        },
      ],
      parameters: { applyPolicyDigest: digest },
      outputSlots: [{ slotId: 'draft', type: 'assembly', scope, cardinality: 'one' }],
    });
  }
  m.manifestDigest = workflowManifestDigest(m);
  return m;
}
