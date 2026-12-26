import { z } from 'zod';
import { productionAssetRefV1Schema } from './production-boundary';
import { editorDigest, editorId, editorRevision } from './studio-editor';

/*
 * WS-M09B Slice 1 — material requirements, matching, plan and shot manifest, in memory.
 *
 * A requirement says what a shot needs; an asset is bytes (`assetId` + `sha256`). Only a match links
 * the two, and only a manifest entry carries a D-227 `ProductionAssetRefV1`. Nothing here names a
 * supplier, provider, model, prompt or cost: a manifest is supplier-neutral, and the one
 * provider-facing shape (`MaterialSlotFitV1`) is a projection, never a manifest. Nothing here
 * redefines a D-227 envelope, an M06 contract or a WS-M08 QC contract.
 */

export const MATERIAL_MAX_TEXT = 4_000;
/** Matches `DIRECTOR_MAX_SHOTS` (WS-M09A): at most one manifest per shot spec. */
export const MATERIAL_MAX_MANIFESTS = 400;
export const MATERIAL_MAX_MANIFEST_ENTRIES = 64;
/** Canonical JSON bytes of one plan: the single bound on requirements, matches, items and findings. */
export const MATERIAL_MAX_PLAN_BYTES = 4 * 1024 * 1024;

export const MATERIAL_REQUIREMENT_KINDS = [
  'start_keyframe',
  'character_identity',
  'character_wardrobe',
  'location',
  'prop',
  'style',
  'other',
  'end_keyframe',
] as const;
export type MaterialRequirementKind = (typeof MATERIAL_REQUIREMENT_KINDS)[number];

/**
 * D-196 request order: the start frame, then `SLOT_ORDER` in `studio-generation-plan.ts`.
 * A test keeps the request-order literals in sync.
 */
export const MATERIAL_SLOT_ROLES = [
  'start_frame',
  'character',
  'location',
  'product',
  'style',
  'other',
  'video',
] as const;
export type MaterialSlotRole = (typeof MATERIAL_SLOT_ROLES)[number];

/**
 * The D-227 role a kind's asset takes. `other` has none in v1 (no `other_reference` role exists):
 * such a requirement gets a `REQUIREMENT_KIND_NO_ROLE` finding and no manifest entry (PO Q-B4).
 * Wardrobe is a character look until a v2 role exists (audit P4).
 */
export const MATERIAL_REQUIREMENT_ASSET_ROLE = {
  start_keyframe: 'start_keyframe',
  character_identity: 'character_canonical',
  character_wardrobe: 'character_look',
  location: 'location_reference',
  prop: 'prop_reference',
  style: 'style_reference',
  other: null,
  end_keyframe: 'end_keyframe',
} as const satisfies Record<MaterialRequirementKind, string | null>;

/** The D-196 slot a D-227 reference role fills. `end_keyframe` has no slot in v1. */
export const MATERIAL_ASSET_ROLE_SLOT = {
  start_keyframe: 'start_frame',
  character_canonical: 'character',
  character_look: 'character',
  location_reference: 'location',
  prop_reference: 'product',
  style_reference: 'style',
  end_keyframe: null,
} as const satisfies Record<string, MaterialSlotRole | null>;

/**
 * Asset eligibility (PO Q-B1, addendum A). `user_selected`: person-selection evidence that exists
 * today. `approved_for_use`: usage-scoped approval evidence, which no record in the codebase holds,
 * so Slice 1 never produces it. Everything else is `candidate_only`.
 */
export const MATERIAL_ELIGIBILITIES = [
  'user_selected',
  'approved_for_use',
  'candidate_only',
] as const;
export type MaterialEligibility = (typeof MATERIAL_ELIGIBILITIES)[number];

export const MATERIAL_CATALOG_ORIGINS = [
  'character_canonical',
  'character_look_reference',
  'character_look_asset',
  'library_upload',
  'library_generated',
  'shot_frame',
] as const;
export type MaterialCatalogOrigin = (typeof MATERIAL_CATALOG_ORIGINS)[number];

export const MATERIAL_CATALOG_EXCLUSIONS = [
  'other_project',
  'id_unsafe',
  'media_unsupported',
  'reference_missing',
  'reference_archived',
  'reference_identity_mismatch',
] as const;

export const MATERIAL_CHARACTER_STATES = [
  'resolved',
  'canonical_reference_missing',
  'canonical_reference_archived',
  'canonical_not_in_library',
] as const;

/** A consistency constraint, never an approval: selection alone locks nothing (PO Q-B1). */
export const MATERIAL_LOCKS = ['none', 'identity', 'continuity'] as const;
export type MaterialLock = (typeof MATERIAL_LOCKS)[number];

export const MATERIAL_MATCH_STATES = [
  'matched',
  'ambiguous',
  'candidate_only',
  'missing',
  'catalog_incomplete',
  'identity_unresolvable',
  'media_unsupported',
  'no_role',
] as const;
export type MaterialMatchState = (typeof MATERIAL_MATCH_STATES)[number];

export const MATERIAL_MATCH_EVIDENCE = [
  'm06_unique_match',
  'exact_character_name',
  'exact_library_label',
  'shot_frame',
  'none',
] as const;

export const MATERIAL_FREE_ACTIONS = [
  'person_resolve_ambiguity',
  'person_select_existing',
  'person_upload',
  'person_confirm_start_frame',
] as const;
export const MATERIAL_PAID_ACTIONS = [
  'generate_master',
  'generate_variant',
  'generate_composite',
  'generate_start_keyframe',
  'generate_end_keyframe',
] as const;
export const MATERIAL_PLAN_ACTIONS = [...MATERIAL_FREE_ACTIONS, ...MATERIAL_PAID_ACTIONS] as const;
export type MaterialPlanAction = (typeof MATERIAL_PLAN_ACTIONS)[number];

/** Same values as WS-M09A `DIRECTOR_LINT_SEVERITIES`; a test pins them equal. */
export const MATERIAL_FINDING_SEVERITIES = ['ERROR', 'WARNING', 'ADVISORY', 'UNCERTAIN'] as const;
export type MaterialFindingSeverity = (typeof MATERIAL_FINDING_SEVERITIES)[number];

export const MATERIAL_FINDING_CODES = [
  'SHOT_SPEC_UNUSABLE',
  'CATALOG_INCOMPLETE',
  'REQUIREMENT_KIND_NO_ROLE',
  'VIDEO_REFERENCE_NEEDS_PROBE',
  'WARDROBE_OWNER_UNKNOWN',
  'CHARACTER_WITHOUT_IDENTITY',
  'IDENTITY_ASSET_DIVERGES',
  'WARDROBE_ASSET_CHANGES_IN_SCENE',
  'LOCATION_ASSET_CHANGES_IN_SCENE',
  'CONTINUITY_HINT_UNCHECKABLE',
] as const;
export type MaterialFindingCode = (typeof MATERIAL_FINDING_CODES)[number];

export const MATERIAL_ENGINE_REASONS = [
  'SCHEMA_INVALID',
  'BLUEPRINT_INVALID',
  'PROJECT_INVALID',
  'DIGEST_MISMATCH',
  'ASSET_REF_INVALID',
  'MANIFEST_NOT_FOUND',
  'CAPABILITY_REFUSED',
  'REQUIRED_REFERENCE_EXCEEDS_CAPACITY',
  'UNBOUNDED',
] as const;
export type MaterialEngineReason = (typeof MATERIAL_ENGINE_REASONS)[number];
export class MaterialEngineError extends Error {
  public readonly code = 'MATERIAL_ENGINE_INVALID';
  public constructor(
    public readonly reasons: Array<{ reason: MaterialEngineReason; ids: string[] }>,
  ) {
    super(`MATERIAL_ENGINE_INVALID: ${reasons.map((r) => r.reason).join(', ')}`);
    this.name = 'MaterialEngineError';
  }
}

const text = z.string().max(MATERIAL_MAX_TEXT);
const ids = z.array(editorId);
const sceneOrder = z.number().int().min(1).max(100);
const shotOrder = z.number().int().min(1).max(20);
const imageMime = z.enum(['image/png', 'image/jpeg', 'image/webp']);
const mediaMime = z.enum([...imageMime.options, 'video/mp4', 'video/webm']);
const necessity = z.enum(['required', 'preferred']);
const specRef = {
  shotSpecId: editorId,
  shotSpecRevision: editorRevision,
  shotSpecDigest: editorDigest,
};

/** How a library item becomes a request input: the D-196 slot key format of the Studio picker. */
export const materialBindingV1Schema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('local_managed_asset'),
      referenceId: editorId,
      referenceRevision: editorRevision,
    })
    .strict(),
  z.object({ kind: z.literal('managed_asset') }).strict(),
]);
export type MaterialBindingV1 = z.infer<typeof materialBindingV1Schema>;

export const materialRequirementV1Schema = z
  .object({
    requirementId: editorId,
    ...specRef,
    sceneOrder,
    shotOrder,
    kind: z.enum(MATERIAL_REQUIREMENT_KINDS),
    subjectLabel: text,
    subjectKey: text,
    /** Wardrobe only: the keys of the characters named in the shot (PO Q-B2). Else empty. */
    ownerKeys: z.array(text).max(64),
    necessity,
    continuityScope: z.enum(['content', 'scene', 'shot']),
    source: z.enum([
      'needs.characters',
      'needs.wardrobe',
      'needs.locations',
      'needs.props',
      'scene.referenceRequirements',
      'content.mediaType',
    ]),
    requirementDigest: editorDigest,
  })
  .strict();
export type MaterialRequirementV1 = z.infer<typeof materialRequirementV1Schema>;

export const materialCatalogEntryV1Schema = z
  .object({
    catalogEntryId: editorId,
    origin: z.enum(MATERIAL_CATALOG_ORIGINS),
    eligibility: z.enum(MATERIAL_ELIGIBILITIES),
    characterId: editorId.nullable(),
    libraryKind: z
      .enum(['character', 'product', 'location', 'sample_video', 'generated'])
      .nullable(),
    label: text,
    labelKey: text,
    /** `shot_frame` only: the shot spec the frame was supplied for. */
    forShotSpecId: editorId.nullable(),
    mediaType: z.enum(['image', 'video']),
    asset: z
      .object({
        assetId: editorId,
        sha256: editorDigest,
        mimeType: mediaMime,
        sizeBytes: editorRevision,
      })
      .strict(),
    binding: materialBindingV1Schema,
  })
  .strict();
export type MaterialCatalogEntryV1 = z.infer<typeof materialCatalogEntryV1Schema>;

export const materialCatalogV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    projectId: editorId,
    /** Stated by the caller. The 100-row library page is not complete. */
    libraryComplete: z.boolean(),
    characters: z.array(
      z
        .object({
          characterId: editorId,
          nameKey: text,
          state: z.enum(MATERIAL_CHARACTER_STATES),
          canonicalEntryId: editorId.nullable(),
          lookEntryIds: ids,
          /** Looks whose bytes could not be placed (no library row, missing or archived reference). */
          unplacedLookCount: z.number().int().min(0),
        })
        .strict(),
    ),
    entries: z.array(materialCatalogEntryV1Schema),
    excluded: z.array(
      z
        .object({
          origin: z.enum(MATERIAL_CATALOG_ORIGINS),
          reason: z.enum(MATERIAL_CATALOG_EXCLUSIONS),
          count: z.number().int().min(1),
        })
        .strict(),
    ),
    catalogDigest: editorDigest,
  })
  .strict();
export type MaterialCatalogV1 = z.infer<typeof materialCatalogV1Schema>;

export const materialMatchV1Schema = z
  .object({
    requirementId: editorId,
    state: z.enum(MATERIAL_MATCH_STATES),
    evidence: z.enum(MATERIAL_MATCH_EVIDENCE),
    /** Identity and wardrobe: the characters the names resolved to. */
    characterIds: ids,
    candidateEntryIds: ids,
    selectedEntryId: editorId.nullable(),
    /** The selected entry's eligibility and origin, kept as the match's source evidence. */
    selectedEligibility: z.enum(MATERIAL_ELIGIBILITIES).nullable(),
    selectedOrigin: z.enum(MATERIAL_CATALOG_ORIGINS).nullable(),
  })
  .strict();
export type MaterialMatchV1 = z.infer<typeof materialMatchV1Schema>;

export const materialPlanItemV1Schema = z
  .object({
    planItemId: editorId,
    action: z.enum(MATERIAL_PLAN_ACTIONS),
    requirementIds: ids.min(1),
    shotSpecIds: ids.min(1),
    proposedAssetRole: z
      .enum([
        'character_canonical',
        'character_look',
        'location_reference',
        'prop_reference',
        'style_reference',
        'start_keyframe',
        'end_keyframe',
      ])
      .nullable(),
    dependsOn: ids,
    alternativeTo: editorId.nullable(),
    paid: z.boolean(),
    approval: z.enum(['none', 'rule12_individual']),
    capabilityKnown: z.boolean(),
    executionBoundary: z.literal('m09b_plan_only'),
  })
  .strict()
  .superRefine((v, ctx) => {
    const paid = (MATERIAL_PAID_ACTIONS as readonly string[]).includes(v.action);
    // A paid item is never alone and never runs without its own Rule 12 approval (PO Q-B3).
    if (
      v.paid !== paid ||
      v.approval !== (paid ? 'rule12_individual' : 'none') ||
      (paid ? v.alternativeTo === null : v.alternativeTo !== null)
    )
      ctx.addIssue({ code: 'custom', path: ['paid'], message: 'paid boundary' });
  });
export type MaterialPlanItemV1 = z.infer<typeof materialPlanItemV1Schema>;

export const materialFindingV1Schema = z
  .object({
    code: z.enum(MATERIAL_FINDING_CODES),
    severity: z.enum(MATERIAL_FINDING_SEVERITIES),
    shotSpecIds: ids,
    requirementIds: ids,
    catalogEntryIds: ids,
    continuityGroupId: text.nullable(),
    facts: z.record(
      z.string().regex(/^[a-z][A-Za-z]{0,39}$/u),
      z.union([z.string().max(200), z.number().int()]),
    ),
  })
  .strict();
export type MaterialFindingV1 = z.infer<typeof materialFindingV1Schema>;

export const materialPlanV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    planKind: z.literal('material_plan'),
    blueprintDigest: editorDigest,
    catalogDigest: editorDigest,
    requirements: z.array(materialRequirementV1Schema),
    matches: z.array(materialMatchV1Schema),
    items: z.array(materialPlanItemV1Schema),
    findings: z.array(materialFindingV1Schema),
    planDigest: editorDigest,
  })
  .strict();
export type MaterialPlanV1 = z.infer<typeof materialPlanV1Schema>;

export const materialManifestEntryV1Schema = z
  .object({
    catalogEntryId: editorId,
    slotRole: z.enum(MATERIAL_SLOT_ROLES),
    /** Priority used only when a provider's capacity is short; 1 is kept longest. */
    rank: z.number().int().min(1).max(MATERIAL_MAX_MANIFEST_ENTRIES),
    lock: z.enum(MATERIAL_LOCKS),
    necessity,
    continuityGroupId: text.nullable(),
    requirementIds: ids.min(1),
    assetRef: productionAssetRefV1Schema,
    binding: materialBindingV1Schema,
  })
  .strict();
export type MaterialManifestEntryV1 = z.infer<typeof materialManifestEntryV1Schema>;

export const materialManifestV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    manifestKind: z.literal('shot_material'),
    ...specRef,
    sceneOrder,
    shotOrder,
    blueprintDigest: editorDigest,
    catalogDigest: editorDigest,
    planDigest: editorDigest,
    status: z.enum(['complete', 'incomplete', 'blocked']),
    /** D-196 role order, then `rank`. */
    entries: z.array(materialManifestEntryV1Schema).max(MATERIAL_MAX_MANIFEST_ENTRIES),
    unresolvedRequirementIds: ids,
    /** `other` requirements: no D-227 role in v1, so no entry (PO Q-B4). */
    unsupportedRequirementIds: ids,
    planItemIds: ids,
    parentManifestDigest: editorDigest.nullable(),
    manifestDigest: editorDigest,
  })
  .strict();
export type MaterialManifestV1 = z.infer<typeof materialManifestV1Schema>;

const studioSlotRole = z.enum(['character', 'location', 'product', 'style', 'video', 'other']);
/** A manifest projected onto one provider route's D-196 slots. Not a manifest; never written. */
export const materialSlotFitV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    fitKind: z.literal('slot_fit'),
    manifestDigest: editorDigest,
    providerId: z.string().min(1).max(200),
    model: z.string().min(1).max(200),
    mediaType: z.enum(['image', 'video']),
    /** The frame's asset id: the Studio attaches it as the shot's own start frame. */
    startFrameKey: editorId.nullable(),
    /** Exactly `StudioDraftConfiguration.referenceSlots`. */
    referenceSlots: z.array(z.object({ role: studioSlotRole, key: editorId }).strict()),
    dropped: z.array(z.object({ catalogEntryId: editorId, reason: text }).strict()),
    refusal: z
      .object({
        reason: z.enum(['CAPABILITY_REFUSED', 'REQUIRED_REFERENCE_EXCEEDS_CAPACITY']),
        detail: text,
      })
      .strict()
      .nullable(),
    fitDigest: editorDigest,
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.refusal !== null && (v.referenceSlots.length > 0 || v.startFrameKey !== null))
      ctx.addIssue({ code: 'custom', path: ['refusal'], message: 'refused fit carries slots' });
  });
export type MaterialSlotFitV1 = z.infer<typeof materialSlotFitV1Schema>;
