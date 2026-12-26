import { describe, it, expect } from 'vitest';
import {
  type WorkflowRunStartV1,
  WORKFLOW_RUNTIME_PROFILE,
} from '../../packages/contracts/src/workflow-runtime';
import {
  validateWorkflowRunStart,
  workflowRequestDigest,
  workflowKey,
  classifyWorkflowRecovery,
  workflowRetryDelay,
  aggregateWorkflowOutcomes,
} from '../../packages/domain/src/workflow-runtime';
import { workflowManifestDigest } from '../../packages/domain/src/workflow-manifest';
import {
  computeQCAnalysisIdentityDigest,
  computeQCProfileDigest,
} from '../../packages/domain/src/cinematic-qc';
import { shotIntentSnapshotDigest } from '../../packages/domain/src/production-boundary';
import { manifestFixture } from '../helpers/workflow-manifest';
import { workflowConfig } from '../helpers/workflow-runtime-crash-worker';
function request(): WorkflowRunStartV1 {
  const m = manifestFixture();
  m.executionPolicy.maxLocalConcurrency = 1;
  const pd = computeQCProfileDigest(workflowConfig);
  m.profiles.technicalAnalysis.digest = pd;
  m.profiles.technicalAnalysis.id = 'profile';
  const analysis = m.steps[0]!;
  if (analysis.kind !== 'technical_analysis') throw Error('fixture');
  analysis.parameters = {
    profileDigest: pd,
    toolDigest: 'c'.repeat(64),
    range: { inPTS: '0', outPTS: '300' },
  };
  m.manifestDigest = workflowManifestDigest(m);
  const scope = {
    schemaVersion: 1 as const,
    workspaceId: m.workspaceId,
    projectId: m.projectId,
    contentId: m.contentId,
    scopeKind: 'shot' as const,
    sceneOrder: 1,
    shotId: 'legacy_primary',
    takeAssetId: null,
    assemblyId: null,
    contentRevision: 1,
    scriptRevision: 1,
  };
  const ib = {
    schemaVersion: 1 as const,
    scope,
    shotSpecId: 'legacy_primary',
    shotSpecRevision: 1,
    targetDurationTicks: '8000000',
    aspectRatio: '9:16' as const,
    fps: 30 as const,
    audioConstraint: 'silent_visual_only' as const,
    intentFlags: [],
  };
  const intent = { ...ib, intentDigest: shotIntentSnapshotDigest(ib) };
  const id = {
    identityId: 'identity',
    workspaceId: m.workspaceId,
    sourceId: 'source',
    assetId: 'asset',
    assetSha256: 'a'.repeat(64),
    probeDigest: 'a'.repeat(64),
    scope,
    intentSnapshotDigest: intent.intentDigest,
    evaluationScope: 'shot_clip' as const,
    profileId: 'profile',
    profileVersion: 1,
    profileDigest: pd,
    toolDigest: 'c'.repeat(64),
  };
  return {
    schemaVersion: 1,
    clientRequestId: 'intention',
    manifest: m,
    executionInput: {
      schemaVersion: 1,
      items: [
        {
          itemId: 'item',
          ownerId: 'owner',
          sourceId: 'source',
          stepIds: ['analyze'],
          identity: { ...id, identityDigest: computeQCAnalysisIdentityDigest(id) },
          intent,
          asset: {
            schemaVersion: 1,
            assetId: 'asset',
            sha256: 'a'.repeat(64),
            assetRole: 'generated_take',
            mimeType: 'video/mp4',
            sizeBytes: 100,
            probeDigest: 'a'.repeat(64),
          },
          clipRange: {
            sourceId: 'source',
            inPTS: '0',
            outPTS: '300',
            timebase: { num: 1, den: 30 },
          },
          config: workflowConfig,
          sourceBindings: [],
        },
      ],
    },
  };
}
describe('bounded local workflow admission and recovery', () => {
  it('accepts immutable local analysis and stable intention/operation digests', () => {
    const r = request();
    expect(validateWorkflowRunStart(r)).toEqual(r);
    expect(workflowRequestDigest(structuredClone(r))).toBe(workflowRequestDigest(r));
    expect(workflowRequestDigest({ ...r, clientRequestId: 'new' })).not.toBe(
      workflowRequestDigest(r),
    );
    expect(workflowKey('run', 'item', 'step', 1)).not.toBe(workflowKey('run', 'other', 'step', 1));
  });
  const negatives: Array<[string, string, (r: WorkflowRunStartV1) => void]> = [
    [
      'auto Apply',
      'WORKFLOW_POLICY_UNSUPPORTED',
      (r) => {
        r.manifest.applyPolicy.mode = 'apply_valid_technical';
      },
    ],
    [
      'excess concurrency',
      'WORKFLOW_CONCURRENCY_UNSUPPORTED',
      (r) => {
        r.manifest.executionPolicy.maxLocalConcurrency = 2;
      },
    ],
    [
      'unknown profile',
      'WORKFLOW_POLICY_UNSUPPORTED',
      (r) => {
        r.manifest.executionPolicy.resourceProfileVersion = 2;
      },
    ],
    [
      'unknown generation kind',
      'WORKFLOW_INPUT_INVALID',
      (r) => {
        Reflect.set(r.manifest.steps[0]!, 'kind', 'paid_generation');
      },
    ],
    [
      'unknown version',
      'WORKFLOW_INPUT_INVALID',
      (r) => {
        Reflect.set(r.manifest.steps[0]!, 'kindVersion', 2);
      },
    ],
    [
      'path',
      'WORKFLOW_INPUT_INVALID',
      (r) => {
        Reflect.set(r.executionInput.items[0]!, 'path', 'D:/arbitrary');
      },
    ],
    [
      'remote callback',
      'WORKFLOW_INPUT_INVALID',
      (r) => {
        Reflect.set(r.executionInput.items[0]!, 'remote', { url: 'https://example.test' });
      },
    ],
    [
      'latest',
      'WORKFLOW_INPUT_INVALID',
      (r) => {
        Reflect.set(r.executionInput.items[0]!.identity, 'sourceId', 'latest');
        Reflect.set(r.executionInput.items[0]!, 'selector', 'latest');
      },
    ],
    [
      'over 64 items',
      'WORKFLOW_INPUT_INVALID',
      (r) => {
        r.executionInput.items = Array.from({ length: 65 }, () =>
          structuredClone(r.executionInput.items[0]!),
        );
      },
    ],
    [
      'duplicate items',
      'WORKFLOW_DUPLICATE_NODE',
      (r) => {
        r.executionInput.items.push({
          ...structuredClone(r.executionInput.items[0]!),
          itemId: 'other',
        });
      },
    ],
    [
      'range changed',
      'WORKFLOW_INPUT_MISMATCH',
      (r) => {
        r.executionInput.items[0]!.clipRange.outPTS = '299';
      },
    ],
    [
      'bytes changed',
      'WORKFLOW_INPUT_MISMATCH',
      (r) => {
        r.executionInput.items[0]!.asset.sha256 = 'f'.repeat(64);
      },
    ],
    [
      'unbound node',
      'WORKFLOW_UNBOUND_NODE',
      (r) => {
        r.manifest.steps.push({ ...structuredClone(r.manifest.steps[0]!), stepId: 'unbound' });
      },
    ],
    [
      'multiple output slots',
      'WORKFLOW_CARDINALITY_UNSUPPORTED',
      (r) => {
        r.manifest.steps[0]!.outputSlots.push({
          ...r.manifest.steps[0]!.outputSlots[0]!,
          slotId: 'extra',
        });
      },
    ],
  ];
  for (const [name, code, mutate] of negatives)
    it('refuses ' + name + ' with a valid adjacent control', () => {
      const r = request();
      expect(validateWorkflowRunStart(r)).toEqual(r);
      mutate(r);
      r.manifest.manifestDigest = workflowManifestDigest(r.manifest);
      expect(() => validateWorkflowRunStart(r)).toThrow(code);
    });
  it('refuses the four unsupported executable M07 kinds even though their manifest is valid', () => {
    const r = request();
    r.manifest = manifestFixture('review');
    r.manifest.executionPolicy.maxLocalConcurrency = 1;
    r.manifest.manifestDigest = workflowManifestDigest(r.manifest);
    expect(() => validateWorkflowRunStart(r)).toThrow('WORKFLOW_KIND_UNSUPPORTED');
  });

  for (const kind of [
    'apply_proposal',
    'build_shot_assembly',
    'build_scene_assembly',
    'local_render',
  ] as const)
    it('specifically refuses unsupported ' + kind + ' before dispatch', () => {
      const r = request(),
        m = manifestFixture('review'),
        base = m.steps[0]!;
      if (kind === 'apply_proposal') m.steps = m.steps.slice(0, 3);
      if (kind === 'build_shot_assembly')
        m.steps = [
          base,
          {
            ...base,
            stepId: 'unsupported',
            kind,
            parameters: { orderDigest: m.inputSnapshot.orderDigest },
            inputBindings: [
              {
                inputId: 'segment',
                type: 'segment',
                scope: 'shot',
                cardinality: 'one',
                from: { kind: 'snapshot', collection: 'segments', ids: ['segment'] },
              },
            ],
            outputSlots: [
              { slotId: 'assembly', type: 'assembly', scope: 'shot', cardinality: 'one' },
            ],
          },
        ];
      if (kind === 'build_scene_assembly') {
        m.scope.kind = 'scene';
        m.steps = [
          base,
          {
            ...base,
            stepId: 'unsupported',
            scope: 'scene',
            kind,
            parameters: { orderDigest: m.inputSnapshot.orderDigest, gapPolicy: 'refuse' },
            inputBindings: [
              {
                inputId: 'assembly',
                type: 'assembly',
                scope: 'scene',
                cardinality: 'one',
                from: { kind: 'snapshot', collection: 'assemblies', ids: ['draft'] },
              },
            ],
            outputSlots: [
              { slotId: 'assembly', type: 'assembly', scope: 'scene', cardinality: 'one' },
            ],
          },
        ];
      }
      if (kind === 'local_render')
        m.steps = [
          base,
          {
            ...base,
            stepId: 'unsupported',
            kind,
            parameters: { toolchainDigest: 'c'.repeat(64) },
            inputBindings: [
              {
                inputId: 'assembly',
                type: 'assembly',
                scope: 'shot',
                cardinality: 'one',
                from: { kind: 'snapshot', collection: 'assemblies', ids: ['draft'] },
              },
            ],
            outputSlots: [{ slotId: 'render', type: 'render', scope: 'shot', cardinality: 'one' }],
          },
        ];
      m.executionPolicy.maxLocalConcurrency = 1;
      m.manifestDigest = workflowManifestDigest(m);
      r.manifest = m;
      expect(() => validateWorkflowRunStart(r)).toThrow('WORKFLOW_KIND_UNSUPPORTED');
    });
  it('refuses a many-source binding even when the static manifest cardinality is valid', () => {
    const r = request(),
      m = r.manifest;
    m.inputSnapshot.sources.push({ ...m.inputSnapshot.sources[0]!, sourceId: 'second' });
    m.steps[0]!.inputBindings[0]!.from = {
      kind: 'snapshot',
      collection: 'sources',
      ids: ['source', 'second'],
    };
    m.steps[0]!.inputBindings[0]!.cardinality = 'many';
    m.manifestDigest = workflowManifestDigest(m);
    expect(() => validateWorkflowRunStart(r)).toThrow('WORKFLOW_CARDINALITY_UNSUPPORTED');
  });
  it('refuses an expansion above 128 nodes and a changed full probe profile', () => {
    const r = request();
    r.manifest.steps = Array.from({ length: 129 }, (_, n) => ({
      ...r.manifest.steps[0]!,
      stepId: 'node_' + String(n),
    }));
    r.manifest.manifestDigest = workflowManifestDigest(r.manifest);
    expect(() => validateWorkflowRunStart(r)).toThrow('WORKFLOW_INPUT_INVALID');
    const p = request();
    p.executionInput.items[0]!.config.blackdetect.minDurationSec = 0.2;
    expect(() => validateWorkflowRunStart(p)).toThrow('WORKFLOW_INPUT_MISMATCH');
  });
  it('classifies known-safe recovery, child reconciliation and unknown/committed ambiguity separately', () => {
    expect(classifyWorkflowRecovery('prepared')).toBe('retry');
    expect(classifyWorkflowRecovery('qc_attempt_bound')).toBe('reconcile');
    expect(classifyWorkflowRecovery('future_paid_phase')).toBe('review');
    expect(classifyWorkflowRecovery('output_committed')).toBe('review');
    expect(workflowRetryDelay(1)).toBe(250);
    expect(workflowRetryDelay(2)).toBe(1000);
    expect(workflowRetryDelay(3)).toBeNull();
    expect(WORKFLOW_RUNTIME_PROFILE.attempts).toBe(3);
  });
  it('aggregates item issues honestly, independently of technical or cinematic judgments', () => {
    expect(aggregateWorkflowOutcomes(['completed', 'completed'])).toBe('completed');
    expect(aggregateWorkflowOutcomes(['completed', 'insufficient'])).toBe('completed_with_issues');
    expect(aggregateWorkflowOutcomes(['completed', 'needs_review'])).toBe('needs_review');
    expect(aggregateWorkflowOutcomes(['ready', 'completed'])).toBe('running');
    expect(aggregateWorkflowOutcomes(['cancelled'])).toBe('cancelled');
  });
});
