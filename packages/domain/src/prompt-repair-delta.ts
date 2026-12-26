import {
  ProductionBoundaryError,
  type QCFeedbackEnvelopeV1,
} from '../../contracts/src/production-boundary';
import {
  PROMPT_REPAIR_ACTION_ROUTE,
  PROMPT_REPAIR_DEFECT_CONSTRAINTS,
  promptRepairDeltaV1Schema,
  promptRepairRoutingV1Schema,
  type PromptFindingV1,
  type PromptPackageV1,
  type PromptRepairDeltaV1,
  type PromptRepairRoutingV1,
  type PromptSectionV1,
} from '../../contracts/src/prompt-package';
import { editorSha256 } from './editor-canonical';
import { validateQCFeedbackEnvelope } from './production-boundary';
import {
  applyBudget,
  buildConstraint,
  detach,
  finding,
  mergeConstraints,
  refuse,
  renderConstraintSection,
  sealPackage,
  validatePromptPackage,
  withoutKey,
} from './prompt-compiler';

/*
 * WS-M09C Slice 1 — QC repair input for the Prompt Engine. Pure: a validated D-227
 * `QCFeedbackEnvelopeV1` is routed action by action; only `prompt_constraint_patch` becomes a
 * `PromptRepairDeltaV1`, whose words come from Echoo's closed defect table (PO Q-C7), never from the
 * envelope (which carries no text). A repair child is another proposal: it never executes, and every
 * envelope literally says `authorizesAutoPromotionOrRepair: false`.
 */

function envelopeOf(value: unknown): QCFeedbackEnvelopeV1 {
  try {
    return validateQCFeedbackEnvelope(value);
  } catch (error) {
    if (error instanceof ProductionBoundaryError)
      refuse('ENVELOPE_INVALID', ...error.reasons.map((r) => r.reason));
    throw error;
  }
}

/** Total over the D-227 action kinds: M09C, M09B, M09A, M09D (Rule 12) or the M07 editor. */
export function routeRepairActions(envelope: unknown): PromptRepairRoutingV1 {
  const e = envelopeOf(envelope);
  const body = {
    schemaVersion: 1 as const,
    routingKind: 'qc_repair_routing' as const,
    envelopeId: e.envelopeId,
    envelopeDigest: e.envelopeDigest,
    routes: e.recommendedActions.map((a) => ({
      actionId: a.actionId,
      actionDigest: a.actionDigest,
      actionKind: a.actionKind,
      route: PROMPT_REPAIR_ACTION_ROUTE[a.actionKind],
    })),
  };
  const parsed = promptRepairRoutingV1Schema.parse({ ...body, routingDigest: editorSha256(body) });
  return detach(parsed);
}

export const computeRepairDeltaDigest = (
  delta: Omit<PromptRepairDeltaV1, 'repairDeltaDigest'> | PromptRepairDeltaV1,
) => editorSha256(withoutKey(delta, 'repairDeltaDigest'));

export function validatePromptRepairDelta(value: unknown): PromptRepairDeltaV1 {
  const parsed = promptRepairDeltaV1Schema.safeParse(value);
  if (!parsed.success)
    refuse(
      'SCHEMA_INVALID',
      ...parsed.error.issues.slice(0, 16).map((i) => i.path.map(String).join('.')),
    );
  const delta = detach(parsed.data);
  for (const { constraint } of delta.ops)
    if (constraint.constraintDigest !== editorSha256(withoutKey(constraint, 'constraintDigest')))
      refuse('DIGEST_MISMATCH', constraint.constraintId);
  if (computeRepairDeltaDigest(delta) !== delta.repairDeltaDigest)
    refuse('DIGEST_MISMATCH', 'delta');
  return delta;
}

/**
 * One (parent, envelope, action) gives one delta. Preconditions: the envelope validates, the action
 * is in it and routes to M09C, and the envelope's `intentSnapshotDigest` is the parent's (non-null).
 */
export function derivePromptRepairDelta(
  parent: unknown,
  envelope: unknown,
  actionId: string,
): PromptRepairDeltaV1 {
  const pkg = validatePromptPackage(parent);
  const e = envelopeOf(envelope);
  const action = e.recommendedActions.find((a) => a.actionId === actionId);
  if (!action) return refuse('REPAIR_ACTION_NOT_FOUND', actionId);
  if (PROMPT_REPAIR_ACTION_ROUTE[action.actionKind] !== 'm09c')
    refuse('REPAIR_ACTION_NOT_M09C', action.actionKind);
  const intent = pkg.lineage.intentSnapshotDigest;
  if (intent === null || e.intentSnapshotDigest !== intent)
    refuse('INTENT_SNAPSHOT_MISMATCH', pkg.lineage.shotSpecId);
  if (e.scope.sceneOrder !== pkg.lineage.sceneOrder)
    refuse('INTENT_SNAPSHOT_MISMATCH', 'scene_order');

  const defects = [...new Set(action.targetDefects)].sort();
  const table = PROMPT_REPAIR_DEFECT_CONSTRAINTS as Record<
    string,
    { polarity: 'require' | 'avoid'; text: string } | undefined
  >;
  const ops = mergeConstraints(
    defects.flatMap((code) => {
      const entry = Object.hasOwn(table, code) ? table[code] : undefined;
      return entry
        ? [buildConstraint(entry.polarity, entry.text, 'repair_patch', action.actionId)]
        : [];
    }),
  ).map((constraint) => ({ op: 'add_constraint' as const, constraint }));
  const body: Omit<PromptRepairDeltaV1, 'repairDeltaDigest'> = {
    schemaVersion: 1,
    deltaKind: 'prompt_constraint_patch',
    envelopeId: e.envelopeId,
    envelopeDigest: e.envelopeDigest,
    intentSnapshotDigest: intent,
    actionId: action.actionId,
    actionDigest: action.actionDigest,
    tier: action.tier,
    requiresHumanApproval: action.requiresHumanApproval,
    targetDefects: defects,
    faultRangeTicks: action.faultRangeTicks,
    parentPackageDigest: pkg.packageDigest,
    ops,
    unmappedDefects: defects.filter((code) => !Object.hasOwn(table, code)),
    executionBoundary: 'm09c_repair_brief_only',
  };
  return validatePromptRepairDelta({ ...body, repairDeltaDigest: computeRepairDeltaDigest(body) });
}

export type PromptRepairApplication = {
  package: PromptPackageV1;
  /** `false`: every op was already in the parent; the parent is returned unchanged. */
  changed: boolean;
  findings: PromptFindingV1[];
};

/**
 * The child keeps every parent constraint (monotonic), adds the delta's, and is re-rendered under
 * the same budget rule. Same parent + delta ⇒ same child digest. Re-applying to the child changes
 * nothing (`REPAIR_ALREADY_APPLIED`), so a delta can never loop.
 */
export function applyRepairDelta(parent: unknown, delta: unknown): PromptRepairApplication {
  const pkg = validatePromptPackage(parent);
  const d = validatePromptRepairDelta(delta);
  if (pkg.origin === 'assisted') refuse('REPAIR_PARENT_INVALID', 'assisted');
  const unmapped = d.unmappedDefects.map((code) =>
    finding('REPAIR_DEFECT_UNMAPPED', 'UNCERTAIN', { defect: code, actionId: d.actionId }),
  );
  const present = new Set(pkg.constraints.map((c) => c.constraintId));
  const fresh = d.ops.map((o) => o.constraint).filter((c) => !present.has(c.constraintId));
  if (fresh.length === 0) {
    // Only the delta made for this package or for its direct parent (a re-application).
    if (
      d.parentPackageDigest !== pkg.packageDigest &&
      d.parentPackageDigest !== pkg.parentPackageDigest
    )
      refuse('LINEAGE_MISMATCH', 'delta_parent');
    return {
      package: pkg,
      changed: false,
      findings: [
        finding('REPAIR_ALREADY_APPLIED', 'ADVISORY', { actionId: d.actionId }),
        ...unmapped,
      ],
    };
  }
  if (d.parentPackageDigest !== pkg.packageDigest) refuse('LINEAGE_MISMATCH', 'delta_parent');

  const constraints = mergeConstraints(pkg.constraints, fresh);
  const sections: Array<Omit<PromptSectionV1, 'included'>> = pkg.sections
    .filter((s) => s.kind !== 'locked_constraints')
    .map(({ kind, text, sourceFields }) => ({ kind, text, sourceFields }));
  sections.push({
    kind: 'locked_constraints',
    text: renderConstraintSection(constraints),
    sourceFields: ['manifest.entries.lock', 'repair.ops'],
  });
  const budget = applyBudget(sections, pkg.target.maxChars);
  const findings = [
    ...pkg.findings.filter(
      (f) => f.code !== 'SECTION_DROPPED_FOR_BUDGET' && f.code !== 'REPAIR_DEFECT_UNMAPPED',
    ),
    ...budget.droppedSections.map((kind) =>
      finding('SECTION_DROPPED_FOR_BUDGET', 'WARNING', { section: kind }),
    ),
    ...unmapped,
  ];
  const child = sealPackage({
    ...withoutKey(pkg, 'packageDigest'),
    origin: 'repair',
    sections: budget.sections,
    constraints,
    renderedText: budget.renderedText,
    budget: {
      maxChars: pkg.target.maxChars,
      usedChars: budget.renderedText.length,
      droppedSections: budget.droppedSections,
    },
    findings,
    parentPackageDigest: pkg.packageDigest,
    repairDeltaDigest: d.repairDeltaDigest,
    assist: null,
  } as Omit<PromptPackageV1, 'packageDigest'>);
  return { package: child, changed: true, findings: unmapped };
}
