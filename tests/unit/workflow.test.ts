import { describe, expect, it } from 'vitest';
import { kocFixture } from '../../packages/testkit/src/index';
import { validateWorkflow } from '../../packages/workflow/src/index';
import { MAX_CREATIVE_SCENE_DURATION_SECONDS } from '../../packages/contracts/src/index';

describe('KOC-shaped deterministic workflow compiler', () => {
  it('produces a stable plan and input hash', () => {
    const fixture = kocFixture('project_fixture');
    const first = validateWorkflow(fixture);
    const second = validateWorkflow(JSON.parse(JSON.stringify(fixture)));
    expect(first.valid).toBe(true);
    expect(second.valid).toBe(true);
    if (first.valid && second.valid) {
      expect(first.plan.inputHash).toBe(second.plan.inputHash);
      expect(first.plan.orderedNodeIds).toEqual(['node_brief', 'node_scenes', 'node_artifact']);
    }
  });

  it('normalizes an unordered scene array by explicit scene.order', () => {
    const fixture = kocFixture('project_fixture');
    const canonical = validateWorkflow(structuredClone(fixture));
    fixture.scenes.reverse();
    const result = validateWorkflow(fixture);
    expect(result.valid).toBe(true);
    expect(canonical.valid).toBe(true);
    if (result.valid && canonical.valid) {
      expect(result.plan.snapshot.scenes.map((scene) => scene.order)).toEqual([1, 2]);
      expect(result.plan.inputHash).toBe(canonical.plan.inputHash);
    }
  });

  it('rejects duplicate and gapped scene ordering with stable codes', () => {
    const duplicate = kocFixture('project_fixture');
    duplicate.scenes[1]!.order = 1;
    const duplicateResult = validateWorkflow(duplicate);
    expect(duplicateResult.valid).toBe(false);
    if (!duplicateResult.valid)
      expect(duplicateResult.errors.map((error) => error.code)).toContain('DUPLICATE_SCENE_ORDER');

    const gap = kocFixture('project_fixture');
    gap.scenes[1]!.order = 3;
    const gapResult = validateWorkflow(gap);
    expect(gapResult.valid).toBe(false);
    if (!gapResult.valid)
      expect(gapResult.errors.map((error) => error.code)).toContain('SCENE_ORDER_GAP');
  });

  it('keeps provider-independent durations and rejects only the creative safety bound', () => {
    const providerIndependent = kocFixture('project_fixture');
    providerIndependent.scenes[0]!.durationSeconds = 24;
    expect(validateWorkflow(providerIndependent).valid).toBe(true);
    const longScene = kocFixture('project_fixture');
    longScene.scenes[0]!.durationSeconds = MAX_CREATIVE_SCENE_DURATION_SECONDS + 1;
    const longResult = validateWorkflow(longScene);
    expect(longResult.valid).toBe(false);
    if (!longResult.valid)
      expect(longResult.errors.map((error) => error.code)).toContain('SCHEMA_INVALID');
    const missing = structuredClone(kocFixture('project_fixture')) as Record<string, unknown>;
    delete missing.contentBrief;
    const missingResult = validateWorkflow(missing);
    expect(missingResult.valid).toBe(false);
    if (!missingResult.valid)
      expect(missingResult.errors.map((error) => error.code)).toContain('SCHEMA_INVALID');
  });

  it('rejects invalid typed ports, cycles, unsafe references, and unsupported capabilities', () => {
    const typed = kocFixture('project_fixture');
    typed.graph.nodes[2]!.inputs.plan = 'brief';
    const typedResult = validateWorkflow(typed);
    expect(typedResult.valid).toBe(false);
    if (!typedResult.valid)
      expect(typedResult.errors.map((error) => error.code)).toContain('PORT_TYPE_MISMATCH');

    const cycle = kocFixture('project_fixture');
    cycle.graph.nodes[0]!.inputs.loop = 'brief';
    cycle.graph.nodes[2]!.outputs.loop = 'brief';
    cycle.graph.edges.push({
      id: 'edge_cycle',
      fromNode: 'node_artifact',
      fromPort: 'loop',
      toNode: 'node_brief',
      toPort: 'loop',
    });
    const cycleResult = validateWorkflow(cycle);
    expect(cycleResult.valid).toBe(false);
    if (!cycleResult.valid) {
      const codes = cycleResult.errors.map((error) => error.code);
      expect(codes).toContain('GRAPH_CYCLE');
      expect(codes).not.toContain('UNKNOWN_PORT');
    }

    const unsafe = kocFixture('project_fixture') as unknown as Record<string, unknown>;
    const promptPlan = unsafe.promptPlan as { references: Array<{ assetId: string }> };
    promptPlan.references[0]!.assetId = '../private.png';
    const unsafeResult = validateWorkflow(unsafe);
    expect(unsafeResult.valid).toBe(false);
    if (!unsafeResult.valid)
      expect(unsafeResult.errors.map((error) => error.code)).toContain('SCHEMA_INVALID');

    const unsupported = kocFixture('project_fixture') as unknown as Record<string, unknown>;
    unsupported.platform = 'YouTube';
    const unsupportedResult = validateWorkflow(unsupported);
    expect(unsupportedResult.valid).toBe(false);
    if (!unsupportedResult.valid)
      expect(unsupportedResult.errors.map((error) => error.code)).toContain('SCHEMA_INVALID');
  });

  it('rejects the deterministic validation-failure scenario before enqueue', () => {
    const result = validateWorkflow(kocFixture('project_fixture', 'validation_failure'));
    expect(result.valid).toBe(false);
    if (!result.valid)
      expect(result.errors.map((error) => error.code)).toContain('FAKE_VALIDATION_FAILURE');
  });
});
