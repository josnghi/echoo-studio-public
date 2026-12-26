import { describe, expect, it } from 'vitest';
import { promptEngineRepair } from '../../packages/application/src/prompt-engine-service';
import {
  PROMPT_REPAIR_DEFECT_CONSTRAINTS,
  PromptEngineError,
  type PromptPackageV1,
} from '../../packages/contracts/src/prompt-package';
import { M09_BRIEF_ONLY_REPAIR_ACTIONS } from '../../packages/contracts/src/production-boundary';
import { canonicalEditorJson } from '../../packages/domain/src/editor-canonical';
import {
  applyRepairDelta,
  derivePromptRepairDelta,
  routeRepairActions,
  validatePromptRepairDelta,
} from '../../packages/domain/src/prompt-repair-delta';
import { action, allKindsActions, envelope } from '../fixtures/m09c/envelopes';
import { compileFixture, PRIVATE_NOTE, scopeFor, VIDEO_TARGET } from '../fixtures/m09c/materials';

const at = (packages: PromptPackageV1[], scene: number, shot: number) =>
  packages.find((p) => p.lineage.sceneOrder === scene && p.lineage.shotOrder === shot)!;
const reasonsOf = (fn: () => unknown) => {
  try {
    fn();
  } catch (error) {
    if (error instanceof PromptEngineError) return error.reasons.map((r) => r.reason);
    throw error;
  }
  return [];
};
const fixture = () => {
  const { packages } = compileFixture();
  const parent = at(packages, 1, 1);
  const other = at(packages, 1, 2);
  return { parent, other, intent: parent.lineage.intentSnapshotDigest! };
};

describe('routing (acceptance 14)', () => {
  it('routes every D-227 kind; only prompt_constraint_patch reaches M09C', () => {
    const { parent, intent } = fixture();
    void parent;
    const e = envelope(scopeFor(1, 1), intent, allKindsActions());
    const routing = routeRepairActions(e);
    expect(routing.routes.map((r) => [r.actionKind, r.route])).toEqual([
      ['prompt_constraint_patch', 'm09c'],
      ['keyframe_reanchor', 'm09b_material'],
      ['controlled_regeneration', 'm09d_rule12'],
      ['script_beat_split', 'm09a_blueprint'],
      ['deterministic_trim', 'm07_editor'],
    ]);
    expect(routing.envelopeDigest).toBe(e.envelopeDigest);
    // Every brief-only kind has a route; regeneration is never M09C.
    for (const kind of M09_BRIEF_ONLY_REPAIR_ACTIONS)
      expect(routing.routes.find((r) => r.actionKind === kind)?.route).toBeDefined();
  });

  it('controlled_regeneration, keyframe_reanchor and script_beat_split never produce M09C output', () => {
    const { parent, intent } = fixture();
    const e = envelope(scopeFor(1, 1), intent, allKindsActions());
    for (const id of ['act_regen', 'act_reanchor', 'act_split', 'act_trim'])
      expect(reasonsOf(() => derivePromptRepairDelta(parent, e, id))).toEqual([
        'REPAIR_ACTION_NOT_M09C',
      ]);
    const only = envelope(scopeFor(1, 1), intent, [
      action('act_regen', 'controlled_regeneration', ['freeze_segment']),
    ]);
    const result = promptEngineRepair(parent, only);
    expect(result.deltas).toEqual([]);
    expect(result.package).toStrictEqual(parent);
  });
});

describe('delta preconditions (acceptance 15)', () => {
  it('refuses an invalid or tampered envelope', () => {
    const { parent, intent } = fixture();
    const e = envelope(scopeFor(1, 1), intent, allKindsActions());
    expect(
      reasonsOf(() =>
        derivePromptRepairDelta(parent, { ...e, envelopeDigest: '0'.repeat(64) }, 'act_patch'),
      ),
    ).toEqual(['ENVELOPE_INVALID']);
    const [patch, ...rest] = e.recommendedActions;
    const tampered = {
      ...e,
      recommendedActions: [{ ...patch!, targetDefects: ['black_segment'] }, ...rest],
    };
    expect(reasonsOf(() => derivePromptRepairDelta(parent, tampered, 'act_patch'))).toEqual([
      'ENVELOPE_INVALID',
    ]);
    expect(reasonsOf(() => derivePromptRepairDelta(parent, e, 'act_missing'))).toEqual([
      'REPAIR_ACTION_NOT_FOUND',
    ]);
  });

  it('refuses a snapshot digest that is not the parent’s, or a parent without one', () => {
    const { parent, other, intent } = fixture();
    const e = envelope(scopeFor(1, 1), intent, allKindsActions());
    expect(reasonsOf(() => derivePromptRepairDelta(other, e, 'act_patch'))).toEqual([
      'INTENT_SNAPSHOT_MISMATCH',
    ]);
    const unscoped = at(compileFixture(VIDEO_TARGET, false).packages, 1, 1);
    expect(unscoped.lineage.intentSnapshotDigest).toBeNull();
    expect(reasonsOf(() => derivePromptRepairDelta(unscoped, e, 'act_patch'))).toEqual([
      'INTENT_SNAPSHOT_MISMATCH',
    ]);
    // control
    expect(derivePromptRepairDelta(parent, e, 'act_patch').parentPackageDigest).toBe(
      parent.packageDigest,
    );
  });

  it('a delta applied to another package is a lineage mismatch', () => {
    const { parent, other, intent } = fixture();
    const delta = derivePromptRepairDelta(
      parent,
      envelope(scopeFor(1, 1), intent, allKindsActions()),
      'act_patch',
    );
    expect(reasonsOf(() => applyRepairDelta(other, delta))).toEqual(['LINEAGE_MISMATCH']);
  });
});

describe('defect table (acceptance 16, Q-C7)', () => {
  it('maps only the three visual signal kinds; everything else is UNMAPPED and adds no text', () => {
    const { parent, intent } = fixture();
    const e = envelope(scopeFor(1, 1), intent, [
      action('act_patch', 'prompt_constraint_patch', [
        'freeze_segment',
        'black_segment',
        'crop_letterbox_mismatch',
        'silence_segment',
        'loudness_out_of_bounds',
        'true_peak_clip',
        'pts_discontinuity',
        'identity_drift',
      ]),
    ]);
    const delta = derivePromptRepairDelta(parent, e, 'act_patch');
    expect(delta.ops.map((o) => [o.constraint.polarity, o.constraint.text]).sort()).toEqual(
      Object.values(PROMPT_REPAIR_DEFECT_CONSTRAINTS)
        .map((c) => [c.polarity, c.text])
        .sort(),
    );
    expect(delta.unmappedDefects).toEqual([
      'identity_drift',
      'loudness_out_of_bounds',
      'pts_discontinuity',
      'silence_segment',
      'true_peak_clip',
    ]);
    const { package: child, findings } = applyRepairDelta(parent, delta);
    expect(findings.map((f) => f.facts.defect)).toEqual(delta.unmappedDefects);
    expect(
      findings.every((f) => f.code === 'REPAIR_DEFECT_UNMAPPED' && f.severity === 'UNCERTAIN'),
    ).toBe(true);
    // No envelope string reaches the text: only Echoo's three phrases are new.
    const before = new Set(parent.constraints.map((c) => c.constraintId));
    const fresh = child.constraints.filter((c) => !before.has(c.constraintId));
    expect(fresh.map((c) => c.text).sort()).toEqual(delta.ops.map((o) => o.constraint.text).sort());
    for (const code of delta.targetDefects) expect(child.renderedText).not.toContain(code);
    expect(child.renderedText).not.toContain('act_patch');
    expect(child.renderedText).toContain('Tránh: ');
  });
});

describe('idempotency and lineage (acceptance 17)', () => {
  it('same parent + envelope + action gives the same delta and child; re-application changes nothing', () => {
    const { parent, intent } = fixture();
    const e = envelope(scopeFor(1, 1), intent, allKindsActions());
    const d1 = derivePromptRepairDelta(parent, e, 'act_patch');
    const d2 = derivePromptRepairDelta(parent, e, 'act_patch');
    expect(d1.repairDeltaDigest).toBe(d2.repairDeltaDigest);
    expect(validatePromptRepairDelta(d1)).toStrictEqual(d1);
    const c1 = applyRepairDelta(parent, d1);
    const c2 = applyRepairDelta(parent, d2);
    expect(c1.changed).toBe(true);
    expect(c1.package.packageDigest).toBe(c2.package.packageDigest);
    expect(c1.package).toMatchObject({
      origin: 'repair',
      parentPackageDigest: parent.packageDigest,
      repairDeltaDigest: d1.repairDeltaDigest,
    });
    // monotonic: every parent constraint survives, still locked
    for (const c of parent.constraints) expect(c1.package.constraints).toContainEqual(c);
    expect(c1.package.constraints.every((c) => c.locked)).toBe(true);
    // re-application to the child: no grandchild, a finding
    const again = applyRepairDelta(c1.package, d1);
    expect(again.changed).toBe(false);
    expect(again.package).toStrictEqual(c1.package);
    expect(again.findings[0]).toMatchObject({ code: 'REPAIR_ALREADY_APPLIED' });
  });

  it('the service chains several patch actions, each to the latest child', () => {
    const { parent, intent } = fixture();
    const e = envelope(scopeFor(1, 1), intent, [
      action('act_a', 'prompt_constraint_patch', ['freeze_segment']),
      action('act_b', 'prompt_constraint_patch', ['black_segment']),
    ]);
    const result = promptEngineRepair(parent, e);
    expect(result.deltas.map((d) => d.actionId)).toEqual(['act_a', 'act_b']);
    expect(result.deltas[1]!.parentPackageDigest).not.toBe(parent.packageDigest);
    expect(result.package.constraints.filter((c) => c.source === 'repair_patch')).toHaveLength(2);
    expect(canonicalEditorJson(promptEngineRepair(parent, e))).toBe(canonicalEditorJson(result));
  });

  it('tier and approval are carried, never acted on', () => {
    const { parent, intent } = fixture();
    const e = envelope(scopeFor(1, 1), intent, [
      action('act_t3', 'prompt_constraint_patch', ['freeze_segment'], {
        tier: 3,
        requiresHumanApproval: true,
      }),
    ]);
    const delta = derivePromptRepairDelta(parent, e, 'act_t3');
    expect(delta).toMatchObject({
      tier: 3,
      requiresHumanApproval: true,
      executionBoundary: 'm09c_repair_brief_only',
    });
    expect(e.authorizesAutoPromotionOrRepair).toBe(false);
  });
});

describe('repair output never carries a private note (Q-C4)', () => {
  it('delta and child keep private notes out of every provider-bound string', () => {
    const { parent, intent } = fixture();
    expect(parent.localOnly.privateReferenceNotes.map((n) => n.notes)).toContain(PRIVATE_NOTE);
    const delta = derivePromptRepairDelta(
      parent,
      envelope(scopeFor(1, 1), intent, allKindsActions()),
      'act_patch',
    );
    expect(JSON.stringify(delta)).not.toContain(PRIVATE_NOTE);
    const child = applyRepairDelta(parent, delta).package;
    expect(child.renderedText).not.toContain(PRIVATE_NOTE);
    expect(JSON.stringify(child.sections)).not.toContain(PRIVATE_NOTE);
    expect(JSON.stringify(child.constraints)).not.toContain(PRIVATE_NOTE);
    // It stays only in local metadata.
    expect(child.localOnly).toStrictEqual(parent.localOnly);
  });
});
