import { describe, expect, it } from 'vitest';
import {
  WORKFLOW_STEP_OUTCOMES,
  WorkflowManifestError,
  type WorkflowManifestReason,
  type WorkflowManifestV1,
} from '../../packages/contracts/src/workflow-manifest';
import {
  validateWorkflowManifest,
  workflowManifestDigest,
  WORKFLOW_M07_REGISTRY,
} from '../../packages/domain/src/workflow-manifest';
import { manifestFixture } from '../helpers/workflow-manifest';

describe('closed pure WorkflowManifestV1 validation', () => {
  for (const kind of ['per_take', 'per_shot', 'scene_batch', 'review'] as const)
    it(`accepts ${kind} with exact revisions and explicit policies, without mutating input`, () => {
      const m = manifestFixture(kind),
        before = structuredClone(m);
      expect(validateWorkflowManifest(m)).toEqual(m);
      expect(m).toEqual(before);
      expect(workflowManifestDigest(m)).toBe(
        workflowManifestDigest({ ...m, manifestDigest: '0'.repeat(64) }),
      );
      expect(workflowManifestDigest({ ...m, requestedBy: 'other' })).not.toBe(m.manifestDigest);
      expect(workflowManifestDigest({ ...m, createdAt: '2026-10-18T00:00:00.000Z' })).not.toBe(
        m.manifestDigest,
      );
    });
  const negatives: Array<[string, WorkflowManifestReason, (m: WorkflowManifestV1) => void]> = [
    [
      'unknown kind',
      'UNKNOWN_KIND_VERSION',
      (m) => {
        Reflect.set(m.steps[0]!, 'kind', 'unknown');
      },
    ],
    [
      'unknown version',
      'UNKNOWN_KIND_VERSION',
      (m) => {
        Reflect.set(m.steps[0]!, 'kindVersion', 2);
      },
    ],
    [
      'unknown schema',
      'UNKNOWN_KIND_VERSION',
      (m) => {
        Reflect.set(m, 'schemaVersion', 2);
      },
    ],
    [
      'AI kind',
      'UNKNOWN_KIND_VERSION',
      (m) => {
        Reflect.set(m.steps[0]!, 'kind', 'ai_analysis');
      },
    ],
    [
      'paid kind',
      'UNKNOWN_KIND_VERSION',
      (m) => {
        Reflect.set(m.steps[0]!, 'kind', 'paid_generation');
      },
    ],
    [
      'latest',
      'UNRESOLVED_SELECTOR',
      (m) => {
        Reflect.set(m.inputSnapshot.assemblies[0]!, 'revision', 'latest');
      },
    ],
    [
      'cycle',
      'CYCLE',
      (m) => {
        m.steps[0]!.dependsOnStepIds = ['analyze'];
        m.steps[0]!.dependencyOutcomes = [{ stepId: 'analyze', acceptedOutcomes: ['completed'] }];
      },
    ],
    [
      'duplicate step',
      'DUPLICATE_STEP_ID',
      (m) => {
        m.steps.push(structuredClone(m.steps[0]!));
      },
    ],
    [
      'slot type',
      'SLOT_INCOMPATIBLE',
      (m) => {
        m.steps[0]!.inputBindings[0]!.type = 'proposal';
      },
    ],
    [
      'scope',
      'SCOPE_INCOMPATIBLE',
      (m) => {
        m.steps[0]!.inputBindings[0]!.scope = 'film';
      },
    ],
    [
      'cardinality',
      'CARDINALITY_INCOMPATIBLE',
      (m) => {
        m.steps[0]!.inputBindings[0]!.cardinality = 'many';
      },
    ],
    [
      'profile',
      'PROFILE_MISSING',
      (m) => {
        Reflect.deleteProperty(m.profiles.qc, 'digest');
      },
    ],
    [
      'concurrency missing',
      'UNBOUNDED',
      (m) => {
        Reflect.deleteProperty(m.executionPolicy, 'maxLocalConcurrency');
      },
    ],
    [
      'concurrency unbounded',
      'UNBOUNDED',
      (m) => {
        m.executionPolicy.maxLocalConcurrency = Infinity;
      },
    ],
    [
      'concurrency excessive',
      'UNBOUNDED',
      (m) => {
        m.executionPolicy.maxLocalConcurrency = 17;
      },
    ],
    [
      'parameters',
      'UNBOUNDED',
      (m) => {
        Reflect.set(m.steps[0]!.parameters, 'unbounded', 100000);
      },
    ],
    [
      'path',
      'FORBIDDEN_VALUE',
      (m) => {
        Reflect.set(m.steps[0]!.parameters, 'path', 'C:\\outside');
      },
    ],
    [
      'URL',
      'FORBIDDEN_VALUE',
      (m) => {
        Reflect.set(m.steps[0]!.parameters, 'url', 'https://example.test');
      },
    ],
    [
      'code',
      'FORBIDDEN_VALUE',
      (m) => {
        Reflect.set(m.steps[0]!.parameters, 'code', 'eval(x)');
      },
    ],
    [
      'missing revision',
      'INPUT_REVISION_MISSING',
      (m) => {
        Reflect.deleteProperty(m.inputSnapshot.assemblies[0]!, 'timelineRevision');
      },
    ],
    [
      'missing reference',
      'INPUT_REFERENCE_INVALID',
      (m) => {
        Reflect.set(m.steps[0]!.inputBindings[0]!.from, 'ids', ['missing']);
      },
    ],
    [
      'unknown field',
      'SCHEMA_INVALID',
      (m) => {
        Reflect.set(m, 'unknown', true);
      },
    ],
    [
      'changed digest',
      'DIGEST_MISMATCH',
      (m) => {
        m.requestedBy = 'changed';
        m.manifestDigest = '0'.repeat(64);
      },
    ],
  ];
  for (const [name, reason, change] of negatives)
    it(`refuses ${name} with ${reason}`, () => {
      const m = manifestFixture();
      expect(validateWorkflowManifest(m)).toEqual(m);
      change(m);
      if (name !== 'changed digest' && name !== 'concurrency unbounded')
        m.manifestDigest = workflowManifestDigest(m);
      const before = JSON.stringify(m);
      try {
        validateWorkflowManifest(m);
        throw new Error('Expected refusal');
      } catch (e) {
        expect(e).toBeInstanceOf(WorkflowManifestError);
        expect((e as WorkflowManifestError).code).toBe('WORKFLOW_MANIFEST_INVALID');
        expect((e as WorkflowManifestError).reasons.map((r) => r.reason)).toContain(reason);
      }
      expect(JSON.stringify(m)).toBe(before);
    });
  it('exports exactly six registered contracts and six distinct terminal outcomes', () => {
    expect(Object.keys(WORKFLOW_M07_REGISTRY)).toEqual([
      'technical_analysis',
      'technical_trim_proposal',
      'apply_proposal',
      'build_shot_assembly',
      'build_scene_assembly',
      'local_render',
    ]);
    expect(WORKFLOW_STEP_OUTCOMES).toEqual([
      'completed',
      'failed',
      'insufficient',
      'needs_review',
      'blocked',
      'cancelled',
    ]);
  });
  it('refuses deeply nested, cyclic and oversized parameter data without invoking a runtime', () => {
    const m = manifestFixture();
    validateWorkflowManifest(m);
    let nested: unknown = 'leaf';
    for (let i = 0; i < 40; i++) nested = { child: nested };
    Reflect.set(m.steps[0]!.parameters, 'nested', nested);
    expect(() => validateWorkflowManifest(m)).toThrowError('UNBOUNDED');
    const circular: Record<string, unknown> = {};
    circular.child = circular;
    Reflect.set(m.steps[0]!.parameters, 'nested', circular);
    expect(() => validateWorkflowManifest(m)).toThrowError('UNBOUNDED');
    Reflect.set(m.steps[0]!.parameters, 'nested', 'x'.repeat(1_048_577));
    expect(() => validateWorkflowManifest(m)).toThrowError('UNBOUNDED');
  });
  it('requires frozen shot-spec revisions for shot building and enforces one scoped result per step', () => {
    const m = manifestFixture('scene_batch');
    validateWorkflowManifest(m);
    m.inputSnapshot.shotSpecs = [];
    m.manifestDigest = workflowManifestDigest(m);
    expect(() => validateWorkflowManifest(m)).toThrowError('INPUT_REVISION_MISSING');
    const invalid = manifestFixture('scene_batch');
    invalid.steps[1]!.outputSlots[0]!.cardinality = 'many';
    invalid.manifestDigest = workflowManifestDigest(invalid);
    expect(() => validateWorkflowManifest(invalid)).toThrowError('CARDINALITY_INCOMPATIBLE');
  });
  const policies: Array<[string, WorkflowManifestReason, (m: WorkflowManifestV1) => void]> = [
    [
      'undefined dependency outcomes',
      'DEPENDENCY_OUTCOME_UNDEFINED',
      (m) => {
        m.steps.at(-1)!.dependencyOutcomes = [];
      },
    ],
    [
      'implicit insufficient failure',
      'POLICY_INCOMPATIBLE',
      (m) => {
        m.steps.at(-1)!.dependencyOutcomes[0]!.acceptedOutcomes = ['completed'];
      },
    ],
    [
      'incompatible step failure',
      'POLICY_INCOMPATIBLE',
      (m) => {
        m.steps.at(-1)!.failurePolicy = 'stop_item';
      },
    ],
    [
      'incompatible execution policy',
      'POLICY_INCOMPATIBLE',
      (m) => {
        m.executionPolicy.failurePolicy = 'stop_item';
      },
    ],
    [
      'incompatible apply policy',
      'POLICY_INCOMPATIBLE',
      (m) => {
        m.applyPolicy.onInsufficient = 'stop_item';
      },
    ],
    [
      'incompatible gap policy',
      'POLICY_INCOMPATIBLE',
      (m) => {
        m.executionPolicy.allowIncompleteScene = false;
      },
    ],
    [
      'failed dependency accepted',
      'POLICY_INCOMPATIBLE',
      (m) => {
        m.steps.at(-1)!.dependencyOutcomes[0]!.acceptedOutcomes.push('failed');
      },
    ],
    [
      'slot type mismatch',
      'SLOT_INCOMPATIBLE',
      (m) => {
        m.steps.at(-1)!.inputBindings[0]!.type = 'segment';
      },
    ],
    [
      'slot scope mismatch',
      'SCOPE_INCOMPATIBLE',
      (m) => {
        m.steps.at(-1)!.inputBindings[0]!.scope = 'take';
      },
    ],
    [
      'slot cardinality mismatch',
      'CARDINALITY_INCOMPATIBLE',
      (m) => {
        m.steps.at(-1)!.inputBindings[0]!.cardinality = 'many';
      },
    ],
  ];
  for (const [name, reason, change] of policies)
    it(`refuses ${name} while incomplete scenes explicitly accept named gaps`, () => {
      const m = manifestFixture('scene_batch');
      validateWorkflowManifest(m);
      change(m);
      m.manifestDigest = workflowManifestDigest(m);
      expect(() => validateWorkflowManifest(m)).toThrowError(reason);
    });
});
