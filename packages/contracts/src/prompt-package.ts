import { z } from 'zod';
import { MATERIAL_LOCKS, MATERIAL_SLOT_ROLES } from './material-manifest';
import { productionAssetRefV1Schema } from './production-boundary';
import { editorDigest, editorId, editorRevision } from './studio-editor';

/*
 * WS-M09C Slice 1 — the Prompt Engine's package, repair delta and assist contracts, in memory.
 *
 * A package is a proposal of text for one shot's prompt field. It carries no approval, cost, credit,
 * asset bytes, path or URL, and nothing here starts, approves or enqueues a generation (AGENTS.md
 * Rule 12): a later UI slice offers `renderedText` only through an explicit person action that saves
 * `promptOverride` (PO Q-C2). Free text never travels inside a D-227 envelope; a package references
 * envelopes by digest and repair wording comes from Echoo constants (PO Q-C7).
 */

export const PROMPT_COMPILER_VERSION = 1;

/**
 * `generationIntentSchema.prompt` accepts at most 4,000 characters after trimming
 * (`packages/contracts/src/index.ts`). Restated so this contract imports no barrel; a test pins it.
 */
export const PROMPT_INTENT_MAX_CHARS = 4_000;
export const PROMPT_MAX_CONSTRAINTS = 32;
export const PROMPT_MAX_SECTIONS = 16;
export const PROMPT_MAX_BINDINGS = 64;
export const PROMPT_MAX_FINDINGS = 256;
export const PROMPT_CONSTRAINT_MAX_CHARS = 300;
export const PROMPT_MAX_PACKAGE_BYTES = 256 * 1024;

/** Mirrors `StudioDraftKey.targetKind`: `storyboard` (image) and `content_result` (video). */
export const PROMPT_TARGET_KINDS = ['storyboard_frame', 'shot_video'] as const;
export type PromptTargetKind = (typeof PROMPT_TARGET_KINDS)[number];
export const PROMPT_TARGET_MEDIA = {
  storyboard_frame: 'image',
  shot_video: 'video',
} as const satisfies Record<PromptTargetKind, 'image' | 'video'>;

/**
 * What a provider route's prompt accepts. `ProviderMediaCapability` declares none of this, so it is
 * restated per provider: one prompt string (no negative field: avoid constraints render inline) in
 * Vietnamese, as today's composer writes it (PO Q-C5). An unknown provider is refused.
 */
export const PROMPT_TARGET_PROFILES = {
  google_flow: { maxChars: PROMPT_INTENT_MAX_CHARS, negative: 'inline', locale: 'vi' },
} as const satisfies Record<string, { maxChars: number; negative: 'inline'; locale: 'vi' }>;

/**
 * Priority order: a section later in the list is dropped first when the budget is short.
 * `base_text` and `locked_constraints` are never dropped.
 */
export const PROMPT_SECTION_KINDS = [
  'base_text',
  'locked_constraints',
  'character_identity',
  'camera',
  'speech',
  'onscreen_text',
  'reference_notes',
  'subject_action',
  'blocking',
  'continuity',
] as const;
export type PromptSectionKind = (typeof PROMPT_SECTION_KINDS)[number];
export const PROMPT_UNTRUNCATABLE_SECTIONS: readonly PromptSectionKind[] = [
  'base_text',
  'locked_constraints',
];

/** No default avoid-set in v1 (PO Q-C6): locks and repair patches are the only locked sources. */
export const PROMPT_CONSTRAINT_SOURCES = [
  'identity_lock',
  'continuity_lock',
  'repair_patch',
  'assist_proposed',
] as const;
export const PROMPT_CONSTRAINT_POLARITIES = ['require', 'avoid'] as const;

/** Same values as WS-M09A `DIRECTOR_LINT_SEVERITIES`; a test pins them equal. */
export const PROMPT_FINDING_SEVERITIES = ['ERROR', 'WARNING', 'ADVISORY', 'UNCERTAIN'] as const;
export const PROMPT_FINDING_CODES = [
  'MATERIAL_UNRESOLVED',
  'REFERENCE_DROPPED_BY_FIT',
  'SECTION_DROPPED_FOR_BUDGET',
  'CHARACTER_TRAITS_MISSING',
  'CAMERA_UNRESOLVED',
  'CONTINUITY_UNCHECKED',
  'REFERENCE_NOTE_PRIVATE',
  'END_KEYFRAME_NO_SLOT',
  'INTENT_SNAPSHOT_UNAVAILABLE',
  'REPAIR_DEFECT_UNMAPPED',
  'REPAIR_ALREADY_APPLIED',
  'ASSIST_SEMANTICS_UNVERIFIED',
  'LOCKED_CONSTRAINT_ABSENT_FROM_FIELD',
] as const;
export type PromptFindingCode = (typeof PROMPT_FINDING_CODES)[number];

export const PROMPT_ENGINE_REASONS = [
  'SCHEMA_INVALID',
  'BLUEPRINT_INVALID',
  'MATERIAL_INVALID',
  'LINEAGE_MISMATCH',
  'SHOT_SPEC_NOT_FOUND',
  'SHOT_SPEC_UNUSABLE',
  'MANIFEST_BLOCKED',
  'CAPABILITY_REFUSED',
  'ASPECT_UNSUPPORTED',
  'DURATION_UNSUPPORTED',
  'BASE_TEXT_EMPTY',
  'PROMPT_BUDGET_EXCEEDED',
  'SNAPSHOT_INVALID',
  'ENVELOPE_INVALID',
  'INTENT_SNAPSHOT_MISMATCH',
  'REPAIR_ACTION_NOT_FOUND',
  'REPAIR_ACTION_NOT_M09C',
  'REPAIR_PARENT_INVALID',
  'DIGEST_MISMATCH',
  'UNBOUNDED',
] as const;
export type PromptEngineReason = (typeof PROMPT_ENGINE_REASONS)[number];
export class PromptEngineError extends Error {
  public readonly code = 'PROMPT_ENGINE_INVALID';
  public constructor(
    public readonly reasons: Array<{ reason: PromptEngineReason; ids: string[] }>,
  ) {
    super(`PROMPT_ENGINE_INVALID: ${reasons.map((r) => r.reason).join(', ')}`);
    this.name = 'PromptEngineError';
  }
}

/* ---------------------------------------------------------------------------------------------
 * Repair (report §5.5). Routing is total over the D-227 action kinds; only
 * `prompt_constraint_patch` yields M09C output, and `controlled_regeneration` never does.
 * ------------------------------------------------------------------------------------------- */

export const PROMPT_REPAIR_ROUTES = [
  'm09c',
  'm09b_material',
  'm09a_blueprint',
  'm09d_rule12',
  'm07_editor',
] as const;
export const PROMPT_REPAIR_ACTION_ROUTE = {
  prompt_constraint_patch: 'm09c',
  keyframe_reanchor: 'm09b_material',
  script_beat_split: 'm09a_blueprint',
  controlled_regeneration: 'm09d_rule12',
  deterministic_trim: 'm07_editor',
  audio_bed_rebalance: 'm07_editor',
  framing_fit_adjust: 'm07_editor',
  alternate_take_swap: 'm07_editor',
} as const satisfies Record<string, (typeof PROMPT_REPAIR_ROUTES)[number]>;

/**
 * Closed defect → constraint table (PO Q-C7). Only the three visual WS-M08 Gate A signal kinds map;
 * every other code is `REPAIR_DEFECT_UNMAPPED` and adds no text. The PO may reword these at review.
 */
export const PROMPT_REPAIR_DEFECT_CONSTRAINTS = {
  freeze_segment: { polarity: 'require', text: 'chuyển động liên tục, không đứng hình' },
  black_segment: { polarity: 'avoid', text: 'khung hình đen hoặc mờ dần về màu đen' },
  crop_letterbox_mismatch: { polarity: 'avoid', text: 'viền đen letterbox hoặc pillarbox' },
} as const satisfies Record<
  string,
  { polarity: (typeof PROMPT_CONSTRAINT_POLARITIES)[number]; text: string }
>;

/* ---------------------------------------------------------------------------------------------
 * Assist: supplier eligibility is checked per mode. Studio composes agy; Codex remains blocked
 * under KI-258 and Claude remains unauthorized for live use.
 * ------------------------------------------------------------------------------------------- */

export const PROMPT_ASSIST_DEFAULT_PREFERRED_SUPPLIER = 'agy';
export const PROMPT_ASSIST_SUPPLIER_POLICY = {
  agy: { replay: true, live: 'allowed' },
  codex: { replay: true, live: 'blocked_ki_258' },
  claude: { replay: true, live: 'not_authorized' },
} as const satisfies Record<string, { replay: true; live: string }>;
/** One budget for every supplier: agy's 14,000-byte command-line cap minus a 2,000-byte margin. */
export const PROMPT_ASSIST_MAX_PROMPT_BYTES = 12_000;
export const PROMPT_ASSIST_MAX_SCHEMA_BYTES = 4 * 1024;
export const PROMPT_ASSIST_MAX_OUTPUT_BYTES = 16 * 1024;
export const PROMPT_ASSIST_TIMEOUT_MS = 420_000;
export const PROMPT_ASSIST_REFUSALS = [
  'ASSIST_DISABLED',
  'ASSIST_LIVE_NOT_AUTHORIZED',
  'ASSIST_SUPPLIER_NOT_ALLOWED',
  'ASSIST_PARENT_INVALID',
  'ASSIST_SUPPLIER_NOT_READY',
  'ASSIST_INPUT_TOO_LARGE',
  'ASSIST_SUPPLIER_FAILED',
  'ASSIST_OUTPUT_MISSING',
  'ASSIST_OUTPUT_SCHEMA_INVALID',
  'ASSIST_OUTPUT_UNSAFE',
  'ASSIST_LOCK_VIOLATION',
  'ASSIST_OUTPUT_BUDGET',
] as const;
export type PromptAssistRefusal = (typeof PROMPT_ASSIST_REFUSALS)[number];

/** The supplier's JSON answer. Echoo re-validates it (KI-250); `rationale` is stored, never rendered. */
export const promptAssistOutputV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    positiveText: z.string().min(1).max(PROMPT_INTENT_MAX_CHARS),
    additionalAvoid: z.array(z.string().min(1).max(200)).max(8),
    rationale: z.string().max(500),
  })
  .strict();
export type PromptAssistOutputV1 = z.infer<typeof promptAssistOutputV1Schema>;
/** Sent as the request's `jsonSchema`; derived from the zod schema (zod 4), never hand-written. */
export const PROMPT_ASSIST_JSON_SCHEMA = z.toJSONSchema(promptAssistOutputV1Schema) as Readonly<
  Record<string, unknown>
>;

/* ---------------------------------------------------------------------------------------------
 * Schemas.
 * ------------------------------------------------------------------------------------------- */

const text = z.string().max(4_000);
const factKey = z.string().regex(/^[a-z][A-Za-z]{0,39}$/u);
const facts = z.record(factKey, z.union([z.string().max(200), z.number().int()]));

export const promptFindingV1Schema = z
  .object({
    code: z.enum(PROMPT_FINDING_CODES),
    severity: z.enum(PROMPT_FINDING_SEVERITIES),
    facts,
  })
  .strict();
export type PromptFindingV1 = z.infer<typeof promptFindingV1Schema>;

export const promptTargetV1Schema = z
  .object({
    providerId: z.string().min(1).max(200),
    model: z.string().min(1).max(200),
    mediaType: z.enum(['image', 'video']),
    targetKind: z.enum(PROMPT_TARGET_KINDS),
    aspectRatio: z.string().min(1).max(32),
    /** `${seconds}s` exactly as the capability lists it; `null` for an image. */
    duration: z
      .string()
      .regex(/^[1-9][0-9]*s$/u)
      .max(32)
      .nullable(),
    editorialDurationSeconds: z.number().int().min(1).nullable(),
    capabilityDigest: editorDigest,
    maxChars: z.number().int().min(1).max(PROMPT_INTENT_MAX_CHARS),
    negative: z.literal('inline'),
    locale: z.literal('vi'),
    videoMode: z.enum(['Frames', 'Ingredients']).optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (
      PROMPT_TARGET_MEDIA[v.targetKind] !== v.mediaType ||
      (v.mediaType === 'image') !== (v.duration === null) ||
      (v.mediaType === 'image') !== (v.editorialDurationSeconds === null) ||
      (v.mediaType === 'video' &&
        Number(v.duration?.slice(0, -1)) < (v.editorialDurationSeconds ?? Infinity))
    )
      ctx.addIssue({ code: 'custom', path: ['targetKind'], message: 'target media mismatch' });
  });
export type PromptTargetV1 = z.infer<typeof promptTargetV1Schema>;

export const promptConstraintV1Schema = z
  .object({
    /** `pcn_` + digest of polarity and text: the same words are the same constraint. */
    constraintId: editorId,
    polarity: z.enum(PROMPT_CONSTRAINT_POLARITIES),
    text: z.string().min(1).max(PROMPT_CONSTRAINT_MAX_CHARS),
    source: z.enum(PROMPT_CONSTRAINT_SOURCES),
    locked: z.boolean(),
    /** The requirement, action or other record the constraint came from. */
    sourceRef: editorId.nullable(),
    constraintDigest: editorDigest,
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.locked === (v.source === 'assist_proposed'))
      ctx.addIssue({ code: 'custom', path: ['locked'], message: 'lock source mismatch' });
  });
export type PromptConstraintV1 = z.infer<typeof promptConstraintV1Schema>;

export const promptSectionV1Schema = z
  .object({
    kind: z.enum(PROMPT_SECTION_KINDS),
    text: z
      .string()
      .min(1)
      .max(PROMPT_INTENT_MAX_CHARS * 2),
    included: z.boolean(),
    sourceFields: z.array(z.string().min(1).max(64)).max(16),
  })
  .strict();
export type PromptSectionV1 = z.infer<typeof promptSectionV1Schema>;

/**
 * One reference in the request order (start frame, then the fit's D-196 slots). Structural
 * metadata only: `renderedText` names subjects by label and never by ordinal or slot role (PO Q-C3).
 */
export const promptReferenceBindingV1Schema = z
  .object({
    ordinal: z.number().int().min(1).max(PROMPT_MAX_BINDINGS),
    slotRole: z.enum(MATERIAL_SLOT_ROLES),
    key: editorId,
    catalogEntryId: editorId,
    assetRole: productionAssetRefV1Schema.shape.assetRole,
    sha256: editorDigest,
    subjectLabel: text,
    characterId: editorId.nullable(),
    lock: z.enum(MATERIAL_LOCKS),
  })
  .strict();
export type PromptReferenceBindingV1 = z.infer<typeof promptReferenceBindingV1Schema>;

export const promptAssistProvenanceV1Schema = z
  .object({
    supplierId: z.string().min(1).max(64),
    identity: z.object({ sha256: editorDigest, version: z.string().min(1).max(64) }).strict(),
    fileContext: z.enum(['verified', 'documented', 'unsupported']),
    mode: z.enum(['replay', 'live']),
    rawSupplierText: z.string().max(PROMPT_ASSIST_MAX_OUTPUT_BYTES).optional(),
    requestId: z.string().min(1).max(128),
    requestDigest: editorDigest,
    outputDigest: editorDigest,
    /** Supplier output, validated like the rest; stored for the person, never rendered. */
    rationale: z.string().max(500),
  })
  .strict();
export type PromptAssistProvenanceV1 = z.infer<typeof promptAssistProvenanceV1Schema>;

export const promptPackageV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    packageKind: z.literal('shot_prompt'),
    compilerVersion: z.literal(PROMPT_COMPILER_VERSION),
    origin: z.enum(['deterministic', 'repair', 'assisted']),
    lineage: z
      .object({
        blueprintDigest: editorDigest,
        sceneSpecId: editorId,
        sceneSpecDigest: editorDigest,
        shotSpecId: editorId,
        shotSpecRevision: editorRevision,
        shotSpecDigest: editorDigest,
        sceneOrder: z.number().int().min(1).max(100),
        shotOrder: z.number().int().min(1).max(20),
        planDigest: editorDigest,
        catalogDigest: editorDigest,
        manifestDigest: editorDigest,
        fitDigest: editorDigest,
        intentSnapshotDigest: editorDigest.nullable(),
      })
      .strict(),
    target: promptTargetV1Schema,
    sections: z.array(promptSectionV1Schema).min(1).max(PROMPT_MAX_SECTIONS),
    constraints: z.array(promptConstraintV1Schema).max(PROMPT_MAX_CONSTRAINTS),
    referenceBindings: z.array(promptReferenceBindingV1Schema).max(PROMPT_MAX_BINDINGS),
    /**
     * Local package metadata only (PO Q-C4): reference notes whose `orchestratorVisibility` is not
     * `metadata_only`. They never enter `renderedText`, a section, a constraint, an assist request
     * or repair output.
     */
    localOnly: z
      .object({
        privateReferenceNotes: z
          .array(z.object({ catalogEntryId: editorId, label: text, notes: text }).strict())
          .max(PROMPT_MAX_BINDINGS),
      })
      .strict(),
    /** The exact proposal for the prompt field: trimmed, within `target.maxChars`. */
    renderedText: z.string().min(1).max(PROMPT_INTENT_MAX_CHARS),
    budget: z
      .object({
        maxChars: z.number().int().min(1).max(PROMPT_INTENT_MAX_CHARS),
        usedChars: z.number().int().min(1).max(PROMPT_INTENT_MAX_CHARS),
        droppedSections: z.array(z.enum(PROMPT_SECTION_KINDS)).max(PROMPT_MAX_SECTIONS),
      })
      .strict(),
    findings: z.array(promptFindingV1Schema).max(PROMPT_MAX_FINDINGS),
    parentPackageDigest: editorDigest.nullable(),
    repairDeltaDigest: editorDigest.nullable(),
    assist: promptAssistProvenanceV1Schema.nullable(),
    executionBoundary: z.literal('m09c_proposal_only'),
    packageDigest: editorDigest,
  })
  .strict()
  .superRefine((v, ctx) => {
    const lineage =
      v.origin === 'deterministic'
        ? v.parentPackageDigest === null && v.repairDeltaDigest === null && v.assist === null
        : v.origin === 'repair'
          ? v.parentPackageDigest !== null && v.repairDeltaDigest !== null && v.assist === null
          : v.parentPackageDigest !== null && v.repairDeltaDigest === null && v.assist !== null;
    if (!lineage) ctx.addIssue({ code: 'custom', path: ['origin'], message: 'origin lineage' });
  });
export type PromptPackageV1 = z.infer<typeof promptPackageV1Schema>;

export const promptRepairRoutingV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    routingKind: z.literal('qc_repair_routing'),
    envelopeId: editorId,
    envelopeDigest: editorDigest,
    routes: z
      .array(
        z
          .object({
            actionId: editorId,
            actionDigest: editorDigest,
            actionKind: z.enum(
              Object.keys(PROMPT_REPAIR_ACTION_ROUTE) as [
                keyof typeof PROMPT_REPAIR_ACTION_ROUTE,
                ...(keyof typeof PROMPT_REPAIR_ACTION_ROUTE)[],
              ],
            ),
            route: z.enum(PROMPT_REPAIR_ROUTES),
          })
          .strict(),
      )
      .max(16),
    routingDigest: editorDigest,
  })
  .strict();
export type PromptRepairRoutingV1 = z.infer<typeof promptRepairRoutingV1Schema>;

export const promptRepairDeltaV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    deltaKind: z.literal('prompt_constraint_patch'),
    envelopeId: editorId,
    envelopeDigest: editorDigest,
    intentSnapshotDigest: editorDigest,
    actionId: editorId,
    actionDigest: editorDigest,
    tier: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
    requiresHumanApproval: z.boolean(),
    targetDefects: z
      .array(z.string().regex(/^[a-z0-9_]{2,64}$/u))
      .min(1)
      .max(16),
    /** Microseconds (PO Q1); carried for M09D context, never rendered. */
    faultRangeTicks: z
      .object({
        inPTS: z.string().regex(/^(0|[1-9][0-9]{0,18})$/u),
        outPTS: z.string().regex(/^(0|[1-9][0-9]{0,18})$/u),
      })
      .strict()
      .nullable(),
    parentPackageDigest: editorDigest,
    ops: z
      .array(
        z
          .object({ op: z.literal('add_constraint'), constraint: promptConstraintV1Schema })
          .strict(),
      )
      .max(16),
    unmappedDefects: z.array(z.string().regex(/^[a-z0-9_]{2,64}$/u)).max(16),
    executionBoundary: z.literal('m09c_repair_brief_only'),
    repairDeltaDigest: editorDigest,
  })
  .strict();
export type PromptRepairDeltaV1 = z.infer<typeof promptRepairDeltaV1Schema>;
