import type { PromptSource } from './prompt-source';
/**
 * Provider-independent product contracts for the M06 Studio.
 *
 * This module deliberately has no imports. React, application services, provider adapters, and
 * tests all consume the same vocabulary without pulling persistence or Zod into the browser.
 */

export {
  ECHOO_PLAN_V1_TEMPLATE,
  ECHOO_SCRIPT_V1_PROMPT_VI,
  ECHOO_SCRIPT_V1_TEMPLATE,
  ECHOO_SCRIPT_V2_PROMPT_VI,
  ECHOO_SCRIPT_V2_TEMPLATE,
} from './studio-templates';

/** Browser-safe UTF-8 limit shared by the importer UI and its application boundary. */
export const MAX_SCRIPT_IMPORT_TEXT_BYTES = 256 * 1024;

/** Echoo-side import bounds. They are local product limits, not provider capability claims. */
export const MAX_PROJECT_LIBRARY_IMAGE_IMPORT_BYTES = 25 * 1024 * 1024;
export const MAX_PROJECT_LIBRARY_VIDEO_IMPORT_BYTES = 25 * 1024 * 1024;

export const studioMediaTypes = ['image', 'video'] as const;
export type StudioMediaType = (typeof studioMediaTypes)[number];
export type GenerationVideoMode = 'Frames' | 'Ingredients';
export type GenerationDurationRange = {
  min: number;
  max: number;
  step: number;
  byMode?: Partial<Record<GenerationVideoMode, { min: number; max: number; step: number }>>;
};

/** D-248: Frames 10s is an Echoo restriction while the provider evidence conflicts. */
export const OMNI_1_2_DURATION_RANGE: GenerationDurationRange = {
  min: 3,
  max: 15,
  step: 1,
  byMode: { Frames: { min: 3, max: 10, step: 1 }, Ingredients: { min: 3, max: 15, step: 1 } },
};

/** The same values feed the picker, Director and authoritative model/mode gates. */
export function providerDurationValues(
  capability: Pick<ProviderMediaCapability, 'durations' | 'durationRange'> | undefined,
  mode: GenerationVideoMode = 'Ingredients',
): string[] {
  const declared = capability?.durationRange;
  if (!declared) return [...(capability?.durations ?? [])];
  const range = declared.byMode?.[mode] ?? declared;
  if (
    ![range.min, range.max, range.step].every(Number.isInteger) ||
    range.min < 3 ||
    range.max > 15 ||
    range.max < range.min ||
    range.step < 1
  )
    return [];
  return Array.from(
    { length: Math.floor((range.max - range.min) / range.step) + 1 },
    (_, i) => `${String(range.min + i * range.step)}s`,
  );
}
export type GenerationReferenceRole = 'reference';

export function studioMediaTypeFromMime(mimeType: string): StudioMediaType | null {
  if (/^image\/(?:png|jpeg|webp)$/u.test(mimeType)) return 'image';
  if (/^video\/(?:mp4|webm)$/u.test(mimeType)) return 'video';
  return null;
}

export function projectLibraryImportLimitBytes(mediaType: StudioMediaType): number {
  return mediaType === 'image'
    ? MAX_PROJECT_LIBRARY_IMAGE_IMPORT_BYTES
    : MAX_PROJECT_LIBRARY_VIDEO_IMPORT_BYTES;
}

export const providerKinds = ['browser_rpa', 'hosted_api', 'local_cli'] as const;
export type ProviderKind = (typeof providerKinds)[number];

export type ProviderReadiness =
  | { state: 'ready'; reason: null; checkedAt: string }
  | { state: 'not_ready'; reason: string; checkedAt: string }
  | { state: 'unknown'; reason: string; checkedAt: null };

export type ProviderCostModel =
  | { kind: 'subscription_credit'; unit: string; billable: true }
  | { kind: 'metered'; unit: string; billable: true }
  | { kind: 'free'; unit: null; billable: false };

export type ProviderMediaCapability = {
  mediaType: 'image' | 'video';
  aspectRatios: string[];
  durations: string[];
  durationRange?: GenerationDurationRange;
  resolutions: string[];
  models: string[];
  batchCounts: number[];
  spendsMoney: boolean;
  /** Reference identities this route can consume as request inputs, not post-run lineage. */
  referenceInputs?: Array<'local_managed_asset' | 'managed_asset' | 'provider_asset'>;
  /** Physical media and role this exact output route/model accepts as generation inputs. */
  referenceMediaInputs?: Array<{
    mediaType: StudioMediaType;
    role: GenerationReferenceRole;
    maxCount: number;
  }>;
  /** Whether this route accepts the declared reference media in the same request. */
  allowsMixedReferenceMedia?: boolean;
};

/**
 * The aggregate picker capacity derived from the route's declared per-media Ingredient quotas.
 *
 * It is presentation/safety information only. Authoritative refusal is always per media/role in
 * `providerReferenceCapabilityMatch`, so a sixth Omni image names the image quota rather than a
 * coincidental total. A route with no declared input quota remains unknown, never unlimited.
 */
export function providerReferenceInputLimit(
  capability: Pick<ProviderMediaCapability, 'referenceMediaInputs'> | undefined,
): number | null {
  const inputs = capability?.referenceMediaInputs;
  return inputs && inputs.length > 0
    ? inputs.reduce((total, input) => total + input.maxCount, 0)
    : null;
}

/** Static capability plus operational readiness. A request quote never belongs here. */
export type ProviderCapabilityView = {
  contractVersion: 1;
  id: string;
  displayName: string;
  kind: ProviderKind;
  supported: true;
  capabilities: ProviderMediaCapability[];
  costModel: ProviderCostModel;
  readiness: ProviderReadiness;
};

/**
 * What a person asked a provider for, in the provider-independent vocabulary (M06-1c §1c).
 *
 * Discriminated by media type for the same reason `GenerationSettings` is: an image has no duration
 * and no resolution, so a shape that demanded both forced every image request to invent them. The
 * two unions are deliberately separate declarations rather than one shared import — this module has
 * no imports so that React, the adapters and the tests can consume the product vocabulary without
 * pulling Zod or persistence into the browser bundle — and `tests/unit/preflight.test.ts` asserts
 * they stay the same shape.
 */
export type GenerationCapabilityRequest =
  | { mediaType: 'image'; aspectRatio: string; model: string; batchCount: number }
  | {
      mediaType: 'video';
      aspectRatio: string;
      duration: string;
      videoMode?: GenerationVideoMode | undefined;
      resolution: string;
      model: string;
      batchCount: number;
    };

export type ProviderCapabilityMatch =
  { available: true; reason: null } | { available: false; reason: string };

export function providerCapabilityMatch(
  provider: ProviderCapabilityView,
  request: GenerationCapabilityRequest,
): ProviderCapabilityMatch {
  const mediaCapabilities = provider.capabilities.filter(
    (entry) => entry.mediaType === request.mediaType,
  );
  if (mediaCapabilities.length === 0)
    return { available: false, reason: `media_type:${request.mediaType}` };
  const modelCapabilities = mediaCapabilities.filter((entry) =>
    entry.models.includes(request.model),
  );
  if (modelCapabilities.length === 0) return { available: false, reason: `model:${request.model}` };
  if (!modelCapabilities.some((entry) => entry.aspectRatios.includes(request.aspectRatio)))
    return { available: false, reason: `aspect_ratio:${request.aspectRatio}` };
  const video = request.mediaType === 'video' ? request : null;
  if (
    video &&
    !modelCapabilities.some((entry) =>
      providerDurationValues(entry, video.videoMode).includes(video.duration),
    )
  )
    return { available: false, reason: `duration:${video.duration}` };
  if (video && !modelCapabilities.some((entry) => entry.resolutions.includes(video.resolution)))
    return { available: false, reason: `resolution:${video.resolution}` };
  if (
    !modelCapabilities.some(
      (entry) =>
        entry.aspectRatios.includes(request.aspectRatio) &&
        (video === null ||
          providerDurationValues(entry, video.videoMode).includes(video.duration)) &&
        (video === null || entry.resolutions.includes(video.resolution)) &&
        entry.batchCounts.includes(request.batchCount),
    )
  )
    return { available: false, reason: `batch_count:${String(request.batchCount)}` };
  return { available: true, reason: null };
}

/** One provider-generation decision for advisory reads and authoritative enqueue. */
export function evaluateProviderGenerationGate(input: {
  provider: ProviderCapabilityView | undefined;
  providerId: string;
  request: GenerationCapabilityRequest;
  projectLink: Pick<ProjectProviderLinkView, 'providerId'> | null;
  networkProvidersEnabled: boolean;
  billableActionsEnabled: boolean;
}): string | null {
  const { provider, providerId, request, projectLink } = input;
  if (!provider) return 'provider_not_configured';
  const match = providerCapabilityMatch(provider, request);
  if (!match.available) return match.reason ?? 'provider_capability_unsupported';
  if (projectLink?.providerId !== providerId) return 'provider_project_not_linked';
  if (!input.networkProvidersEnabled) return 'network_provider_policy_disabled';
  const matchedCapability = provider.capabilities.find(
    (capability) =>
      capability.mediaType === request.mediaType &&
      capability.models.includes(request.model) &&
      capability.aspectRatios.includes(request.aspectRatio) &&
      capability.batchCounts.includes(request.batchCount) &&
      (request.mediaType === 'image' ||
        (providerDurationValues(capability, request.videoMode).includes(request.duration) &&
          capability.resolutions.includes(request.resolution))),
  );
  if (matchedCapability?.spendsMoney && !input.billableActionsEnabled)
    return 'billable_action_policy_disabled';
  if (provider.readiness.state === 'not_ready')
    return `provider_not_ready:${provider.readiness.reason}`;
  return null;
}

export type GenerationReferenceCompatibilityInput = {
  mediaType: StudioMediaType;
  role: GenerationReferenceRole;
};

export function providerReferenceCapabilityMatch(
  capability: ProviderMediaCapability | undefined,
  references: readonly GenerationReferenceCompatibilityInput[],
): ProviderCapabilityMatch {
  if (!capability) return { available: false, reason: 'model_route:unknown' };
  if (references.length === 0) return { available: true, reason: null };
  const distinctRequirements = new Map(
    references.map((reference) => [`${reference.role}:${reference.mediaType}`, reference]),
  );
  // Establish whether every input is supported before reporting the interaction between inputs. A
  // Veo request with a video source is actionable as "this route does not accept video", even if
  // another input would also make a mixed set invalid.
  for (const { mediaType, role } of distinctRequirements.values()) {
    const matching = capability.referenceMediaInputs?.find(
      (entry) => entry.mediaType === mediaType && entry.role === role,
    );
    if (!matching) return { available: false, reason: `reference_media_type:${mediaType}` };
    const count = references.filter(
      (reference) => reference.mediaType === mediaType && reference.role === role,
    ).length;
    if (count > matching.maxCount) {
      return { available: false, reason: `reference_media_count:${mediaType}:${String(count)}` };
    }
  }
  const distinctMedia = new Set(references.map((reference) => reference.mediaType));
  if (distinctMedia.size > 1 && capability.allowsMixedReferenceMedia !== true) {
    return { available: false, reason: 'reference_media_mix:unsupported' };
  }
  const aggregateLimit = providerReferenceInputLimit(capability);
  if (aggregateLimit !== null && references.length > aggregateLimit) {
    return { available: false, reason: `reference_count:${String(references.length)}` };
  }
  return { available: true, reason: null };
}

/** Request-specific truth returned by the existing preflight/execution path. */
export type GenerationPreflightView = {
  contractVersion: 1;
  providerId: string;
  request: GenerationCapabilityRequest;
  quote:
    | { state: 'not_requested'; reason: string }
    | { state: 'readable'; amount: number; unit: string; noCharge: boolean }
    | { state: 'unreadable'; reason: string };
  authorizedBudget: { amount: number; unit: string };
  canSubmit: boolean;
  refusalReason: string | null;
  /**
   * Present when credit already held plus this budget is above the in-flight warning threshold
   * (D-191). Advisory only: it never changes `canSubmit`, and the job still runs.
   */
  creditCeilingWarning?: StudioCreditCeilingWarningView | null;
};

/** The numbers behind the advisory in-flight credit warning: held X + this job Y > ceiling Z. */
export type StudioCreditCeilingWarningView = { held: number; requested: number; ceiling: number };

export type StudioGenerationPreflightInput = {
  projectId: string;
  providerId: string;
  request: GenerationCapabilityRequest;
  authorizedBudget: number;
};

export type ProviderLibraryMirrorItemView = {
  providerAssetId: string;
  mediaKind: 'image' | 'video';
  label: string;
  canonicalMediaUrl: string | null;
  localAssetId: string | null;
  provenance: 'persisted_provider_observation' | 'fixture';
  observedAt: string;
};

export type ProjectProviderLinkView = {
  contractVersion: 1;
  projectId: string;
  providerId: string;
  providerProjectId: string;
  providerProjectName: string;
  providerProjectUrl: string;
  revision: number;
  createdAt: string;
  updatedAt: string;
  mirror: {
    items: ProviderLibraryMirrorItemView[];
    lastSyncedAt: string | null;
    ageSeconds: number | null;
    provenance: 'persisted_provider_observation' | 'fixture' | 'never_synced';
    sync: { available: boolean; reason: string | null };
  };
};

export type StudioProjectView = {
  contractVersion: 1;
  projectId: string;
  projectName: string;
  targetFormat: string | null;
  channel: StudioProjectChannelView | null;
  profileRevision?: number;
  character: StudioCharacterView | null;
  contentCount: number;
  completedContentCount: number;
  updatedAt: string;
  providerLink: ProjectProviderLinkView | null;
  /** Additive M06-1 workspace metadata. Older clients may omit it. */
  description?: string;
  /** All project characters; `character` remains the compatible main-character projection. */
  characters?: StudioCharacterView[];
};

export type StudioProjectChannelView = {
  profileId: string;
  profileName: string;
  platform: string;
  aspectRatio: string;
};

/**
 * A character is a durable soul shared by the projects that use it. Its canonical reference is a
 * project-local managed reference so existing execution/reference ownership rules stay intact.
 */
export type StudioCharacterView = {
  contractVersion: 1;
  id: string;
  projectId: string;
  name: string;
  invariantTraits: string;
  canonicalReferenceId: string;
  lookReferenceIds: string[];
  /** Generated managed images saved as looks; separate from uploaded KOC references. */
  lookAssetIds?: string[];
  projectCount: number;
  revision: number;
  createdAt: string;
  updatedAt: string;
  isMain?: boolean;
};

export const studioContentKinds = ['image', 'video'] as const;
export type StudioContentKind = (typeof studioContentKinds)[number];

export type StudioContentState = 'draft' | 'in_progress' | 'completed' | 'needs_attention';

/** One dated deliverable inside a KOC project. The four creative stages belong to this identity. */
export type StudioContentView = {
  contractVersion: 1;
  id: string;
  projectId: string;
  contentDate: string;
  title: string;
  kind: StudioContentKind;
  scriptId: string;
  sceneCount: number;
  completedSceneCount: number;
  state: StudioContentState;
  revision: number;
  createdAt: string;
  updatedAt: string;
  defaultFormat?: StudioOutputFormat;
  sceneCharacterIds?: Record<string, string[]>;
  sceneDetails?: Record<string, StudioSceneCreativeDetailView>;
};

export const studioReferenceRequirementTypes = [
  'character_look',
  'product',
  'location',
  'style',
  'other',
] as const;
export type StudioReferenceRequirementType = (typeof studioReferenceRequirementTypes)[number];

export type StudioSceneReferenceRequirementView = {
  order: number;
  type: StudioReferenceRequirementType;
  label: string;
  description: string;
  resolvedReferenceId: string | null;
};

export type StudioSceneCreativeDetailView = {
  sceneOrder: number;
  title: string;
  characterHints: string[];
  dialogue: string;
  voiceOver: string;
  onScreenText: string;
  camera: string;
  audioNotes: string;
  storyboardPrompt: string;
  generationNotes: string;
  durationCompatibility: 'compatible' | 'unsupported' | 'unknown';
  referenceRequirements: StudioSceneReferenceRequirementView[];
  /**
   * The media this scene uses, and how it came to be the one (M06-1f §2, §3).
   *
   * `null` has two meanings that the surface must tell apart, and it tells them apart by looking at
   * whether the scene has candidates: no candidates means nothing has been generated yet, and
   * candidates with no frame means a choice is owed and the next step refuses rather than guessing.
   */
  storyboardFrame?: {
    assetId: string;
    providerId: string;
    model: string;
    createdAt: string;
    chosenBy: 'generation' | 'person';
    jobId: string | null;
  } | null;
  /**
   * The scene's shots, present **only** when the scene is explicit (M06-2a).
   *
   * Absent — the key itself, not an empty array — for a scene with no shot rows, which is a scene
   * with one implicit shot. That keeps every implicit scene's view byte-identical to the view before
   * M06-2. For an explicit scene the six shot-level columns above are dormant: they are still read
   * from the scene row and still shown here, but the generation data of the scene is its shots.
   * Active shots come first in `shotOrder`, then archived shots by creation.
   */
  shots?: StudioShotView[];
};

/* ------------------------------------------------------------------------------------------------
 * Scene shots (M06-2a, D-195).
 *
 * A shot is Studio-side identity only. `shotId` is the identity and never changes; `shotOrder` is a
 * display position among the scene's active shots and is a label, never a key. Exactly one shot of
 * an explicit scene carries the immutable primary flag, and every legacy record of the scene — a
 * generation target with no shot reference, the scene's storyboard frame, the scene's drafts —
 * belongs to that shot by the flag, wherever it sits in the order.
 * ---------------------------------------------------------------------------------------------- */

export type StudioShotView = {
  shotId: string;
  contentId: string;
  sceneOrder: number;
  /** Position among the scene's active shots, from 1. Null exactly when the shot is archived. */
  shotOrder: number | null;
  isPrimary: boolean;
  archived: boolean;
  archivedAt: string | null;
  durationSeconds: number;
  visualDescription: string;
  camera: string;
  dialogue: string;
  voiceOver: string;
  onScreenText: string;
  storyboardPrompt: string;
  generationNotes: string;
  durationCompatibility: 'compatible' | 'unsupported' | 'unknown';
  /** Optimistic-concurrency revision. Reorder, archive and restore may move it. */
  revision: number;
  /** Moves only when a generation-relevant field changes (Amendment A02 §2). */
  contentRevision: number;
  createdAt: string;
  updatedAt: string;
  /**
   * The shot's own storyboard frame, resolved by the store (M06-2b): the scene's frame row for the
   * primary, the sidecar row for any other shot. Present in the content read model only; a write
   * result does not carry it.
   */
  storyboardFrame?: StudioSceneCreativeDetailView['storyboardFrame'];
  /**
   * Whether the shot has history — a generation that resolves to it, or a frame (design §1.7.3).
   * Decides whether removing it deletes or archives. Present in the content read model only.
   */
  hasHistory?: boolean;
};

/**
 * The scene's primary shot, read by its flag — never by position.
 *
 * Null for an implicit scene. The read model carries the flag the store resolved; this only finds
 * the row that carries it, so no surface decides "which shot is Shot 1" by itself.
 */
export function primaryStudioShot(
  detail: Pick<StudioSceneCreativeDetailView, 'shots'> | undefined,
): StudioShotView | null {
  return detail?.shots?.find((shot) => shot.isPrimary) ?? null;
}

/**
 * Who owns a scene-keyed record (design §1.3.3).
 *
 * `implicit`: the scene has no shot rows, and its records are the implicit shot's. `primary`: the
 * scene's own rows (frame, drafts, null-target jobs) belong to this shot by its flag. `shot`: a
 * non-primary shot, whose frame and drafts live in the sidecars keyed by its id.
 */
export type StudioShotOwner =
  { kind: 'implicit' } | { kind: 'primary'; shotId: string } | { kind: 'shot'; shotId: string };

/** At most this many active shots in one scene, and this many shot rows in one content item. */
export const MAX_SHOTS_PER_SCENE = 20;
export const MAX_SHOTS_PER_CONTENT = 400;

/** The generation-relevant fields of a shot. A change to any of them is a content change. */
export type StudioShotFields = {
  visualDescription: string;
  durationSeconds: number;
  camera: string;
  dialogue: string;
  voiceOver: string;
  onScreenText: string;
  storyboardPrompt: string;
  generationNotes: string;
};

/**
 * Saves one shot.
 *
 * Without `shotId` it creates a shot at the end of the scene's active list; on an implicit scene that
 * first materializes the implicit shot as the primary, in the same transaction. With `shotId` it
 * updates that shot at `expectedRevision`.
 */
export type StudioShotSaveInput = {
  contentId: string;
  sceneOrder: number;
  shotId?: string;
  expectedRevision?: number;
  fields: StudioShotFields;
};

export type StudioShotReorderInput = {
  contentId: string;
  sceneOrder: number;
  /** Every active shot of the scene, exactly once, in the new order. */
  shotIds: string[];
};

export type StudioShotRemoveInput = {
  contentId: string;
  sceneOrder: number;
  shotId: string;
  expectedRevision: number;
};

export type StudioShotRestoreInput = StudioShotRemoveInput;

/**
 * Saves the one implicit shot of a scene that has no shot rows (M06-2b), without materializing it.
 *
 * An implicit shot's fields are the scene's own: the visual description and duration are the M05
 * script's scene (`scenes_json`), exactly as editing a scene has always written them, and the six
 * other fields are the scene record's columns. So the expected revision is the script's. A scene
 * that has become explicit is refused (`STUDIO_SHOT_TARGET_CONFLICT`): its shots have their own
 * writer.
 */
export type StudioImplicitShotSaveInput = {
  contentId: string;
  sceneOrder: number;
  expectedScriptRevision: number;
  fields: StudioShotFields;
};

export type StudioImplicitShotWriteResult = {
  contractVersion: 1;
  contentId: string;
  sceneOrder: number;
  scriptRevision: number;
};

export type StudioShotWriteResult = {
  contractVersion: 1;
  contentId: string;
  sceneOrder: number;
  outcome: 'created' | 'updated' | 'reordered' | 'archived' | 'deleted' | 'restored';
  /** The shot the write was about; null only for a reorder. */
  shotId: string | null;
  /** The scene's shots after the write, active first in order. */
  shots: StudioShotView[];
};

export const STUDIO_SHOT_NOT_FOUND = 'STUDIO_SHOT_NOT_FOUND';
export const STUDIO_SHOT_REVISION_CONFLICT = 'STUDIO_SHOT_REVISION_CONFLICT';
/** A shot write named a shot outside the scene, or an archived shot where an active one is needed. */
export const STUDIO_SHOT_TARGET_CONFLICT = 'STUDIO_SHOT_TARGET_CONFLICT';
export const STUDIO_SHOT_LIMIT = 'STUDIO_SHOT_LIMIT';
/** A reorder whose list is not exactly the scene's active shots. */
export const STUDIO_SHOT_REORDER_MISMATCH = 'STUDIO_SHOT_REORDER_MISMATCH';
/** The last active shot of a scene cannot be removed. */
export const STUDIO_SHOT_LAST_ACTIVE = 'STUDIO_SHOT_LAST_ACTIVE';
/** Raised by migration 034's triggers; named here so callers can branch on them. */
export const STUDIO_SHOT_IDENTITY_IMMUTABLE = 'STUDIO_SHOT_IDENTITY_IMMUTABLE';
export const STUDIO_SHOT_PRIMARY_REQUIRED = 'STUDIO_SHOT_PRIMARY_REQUIRED';
/**
 * A script import asked to replace scenes whose shots have generation history.
 *
 * The same reasoning as {@link STUDIO_PLAN_REPLACE_HAS_HISTORY}: deleting history is not a Studio
 * operation, so the import is refused by name and says how many shots stand in the way.
 */
export const STUDIO_SCRIPT_REPLACE_HAS_HISTORY = 'STUDIO_SCRIPT_REPLACE_HAS_HISTORY';

export type StudioScriptImportCharacterSuggestion = {
  hint: string;
  characterId: string | null;
  characterName: string | null;
  state: 'unique_match' | 'unknown' | 'ambiguous';
};

/** One shot of an `echoo-script-v2` scene, as the import preview shows it (M06-2a). */
export type StudioScriptImportShotPreview = StudioShotFields & {
  shotOrder: number;
  durationCompatibility: 'compatible' | 'unsupported' | 'unknown';
};

export type StudioScriptImportScenePreview = Omit<StudioSceneCreativeDetailView, 'shots'> & {
  durationSeconds: number;
  visualDescription: string;
  characterSuggestions: StudioScriptImportCharacterSuggestion[];
  /** `echoo-script-v2` only: the scene's own story. Absent for a v1 scene. */
  narrative?: string;
  /**
   * `echoo-script-v2` only: the scene's shots, imported as an explicit scene with shot 1 primary.
   * Absent for a v1 scene, which is upgraded on read to one implicit shot and written as today.
   */
  shots?: StudioScriptImportShotPreview[];
  /**
   * `echoo-script-v2` only, and only when true: the description written to the M05 script column was
   * cut to that column's 500-character limit. No Studio column is ever truncated.
   */
  compileDescriptionTruncated?: true;
};

export type StudioScriptImportPreview = {
  contractVersion: 1;
  schemaVersion: 'echoo-script-v1' | 'echoo-script-v2';
  title: string;
  summary: string;
  mediaType: 'image' | 'video' | null;
  defaultAspectRatio: string | null;
  targetDurationSeconds: number | null;
  totalDurationSeconds: number;
  unknownKeyCount: number;
  existingSceneCount: number;
  scenes: StudioScriptImportScenePreview[];
};

export type StudioScriptImportResult = {
  contractVersion: 1;
  preview: StudioScriptImportPreview;
  committed: boolean;
  scriptRevision: number | null;
};

export type StudioScriptImportCommit = {
  contentId: string;
  scriptId: string;
  expectedScriptRevision: number;
  strategy: 'replace' | 'append';
  title: string;
  summary: string;
  scenes: StudioScriptImportScenePreview[];
  acceptedCharacterIdsBySceneOrder: Record<string, string[]>;
  /** Raw import bytes; omitted only by legacy, unverified internal callers. */
  sourceText?: string;
};

/* ------------------------------------------------------------------------------------------------
 * `echoo-plan-v1` — a whole campaign in one document (M06-1c §8.2).
 *
 * The design rule that matters is that a plan's `contents[]` entry is **the same `content` +
 * `scenes` pair** `echoo-script-v1` carries. One validator core, shared. If the plan schema grew its
 * own scene validator the two would drift, and the drift would be discovered by a person losing
 * work.
 * ---------------------------------------------------------------------------------------------- */

/** At most a year of days, so a malformed document cannot ask for an unbounded write. */
export const MAX_IMPORTED_PLAN_DAYS = 366;
/** At most this many deliverables on one day. Generous, and still a bound. */
export const MAX_IMPORTED_CONTENTS_PER_DAY = 20;

/** One deliverable inside one day of a plan: exactly one `echoo-script-v1` content and its scenes. */
export type StudioPlanContentPreview = {
  title: string;
  summary: string;
  mediaType: 'image' | 'video' | null;
  defaultAspectRatio: string | null;
  targetDurationSeconds: number | null;
  totalDurationSeconds: number;
  scenes: StudioScriptImportScenePreview[];
};

export type StudioPlanDayPreview = {
  day: number;
  /** Optional in the document: `day` is the ordering, and a date is a convenience. */
  date: string | null;
  note: string;
  contents: StudioPlanContentPreview[];
};

export type StudioPlanImportPreview = {
  contractVersion: 1;
  schemaVersion: 'echoo-plan-v1';
  title: string;
  summary: string;
  startDate: string | null;
  /**
   * What the document claimed, and what it actually contains.
   *
   * `declaredDayCount` is informational: the truth is `days.length`, and a mismatch is reported here
   * rather than refused. Refusing on it would reject a document whose content is entirely valid
   * because a model miscounted its own output.
   */
  declaredDayCount: number | null;
  dayCount: number;
  contentCount: number;
  sceneCount: number;
  unknownKeyCount: number;
  /** How many content items the project already has, so the size of the write is visible first. */
  existingContentCount: number;
  days: StudioPlanDayPreview[];
};

export type StudioPlanImportResult = {
  contractVersion: 1;
  preview: StudioPlanImportPreview;
  committed: boolean;
  /** The content items created, in document order. Empty until the import is confirmed. */
  createdContentIds: string[];
};

export const STUDIO_PLAN_IMPORT_INVALID = 'STUDIO_PLAN_IMPORT_INVALID';
/**
 * A plan import asked to replace content that has already been generated against.
 *
 * Refused rather than performed. Those content items carry durable execution records — jobs,
 * provider results, managed assets — and deleting them is not a Studio operation. The refusal names
 * how many stand in the way so a person can decide, instead of history disappearing quietly.
 */
export const STUDIO_PLAN_REPLACE_HAS_HISTORY = 'STUDIO_PLAN_REPLACE_HAS_HISTORY';

export type StudioOutputFormat = {
  kind: StudioContentKind;
  aspect: string;
  duration: string | null;
  resolution: string | null;
};

/**
 * The library's own `Loại` axis, as spec §11 names it (M06-1c §7).
 *
 * The person chooses one when they put a file in, because what kind of thing an image is is
 * something only they know. `generated` is not in this list: it is not a kind of thing, it is where
 * the bytes came from, and that is the separate `Nguồn` axis below.
 */
export const studioLibraryKinds = ['character', 'product', 'location', 'sample_video'] as const;
export type StudioLibraryKind = (typeof studioLibraryKinds)[number];

/**
 * Where an asset came from — a recorded fact, never something a person typed (M06-1c §7).
 *
 * Echoo knows this: either a person uploaded the bytes, or a named provider and model produced
 * them. Asking a person to type it produced a field nothing could rely on and that no later feature
 * could read.
 */
export const STUDIO_UPLOAD_PROVENANCE = 'user_upload';

export type StudioAssetProvenance =
  { origin: 'uploaded' } | { origin: 'generated'; providerId: string; model: string };

/**
 * What a generated library item was made for (M06-1h §4).
 *
 * Read from the generation's own durable target, never from a label, so the library can say "a look
 * of Tiểu Hoa" or "scene 1 of Debut" instead of being a second inbox of identical thumbnails.
 */
export type StudioGeneratedFor = {
  shotOrder?: number | null;
  target: 'storyboard' | 'content_result' | 'character_look' | 'library';
  contentTitle: string | null;
  sceneOrder: number | null;
  characterName: string | null;
};

/**
 * Something in this project that uses a library item (M06-1h §5).
 *
 * Shown before a removal so a person knows what they are taking out of the collection. Removing the
 * library link never breaks any of these: each one points at the asset or its reference directly,
 * not at the library row.
 */
export type StudioLibraryItemUsage =
  | { kind: 'storyboard_frame'; contentTitle: string; sceneOrder: number }
  | { kind: 'character_canonical'; characterName: string }
  | { kind: 'character_look'; characterName: string }
  | { kind: 'scene_requirement'; contentTitle: string; sceneOrder: number; label: string }
  | { kind: 'script_reference'; contentTitle: string };

export type StudioProjectLibraryAssetView = {
  contractVersion: 1;
  projectId: string;
  assetId: string;
  referenceId: string | null;
  sha256: string;
  mimeType: string;
  /** Derived from the managed asset MIME; never from the library's semantic `kind`. */
  mediaType: StudioMediaType;
  sizeBytes: number;
  source: 'uploaded' | 'generated';
  provenance: StudioAssetProvenance;
  label: string;
  kind: StudioLibraryKind | 'generated';
  createdAt: string;
  resourceUri: string;
  /** `null` for an upload, and for a generated asset whose generation had no Studio target. */
  generatedFor: StudioGeneratedFor | null;
  usages: StudioLibraryItemUsage[];
};

/**
 * A look taken off a character, and nothing else (M06-1i §7).
 *
 * The same guarantee as a library removal: the link goes; the managed asset, its library entry and
 * every frame or generation that uses it stay. `usageCount` is how many other things still use it.
 */
export type StudioCharacterLookRemoveResult = {
  contractVersion: 1;
  characterId: string;
  projectId: string;
  assetId: string;
  usageCount: number;
};

export type StudioProjectLibraryRemoveResult = {
  contractVersion: 1;
  projectId: string;
  assetId: string;
  /** How many things used it when it was removed. They still do; only the library link went. */
  usageCount: number;
};

/**
 * Why an asset may not become a scene's frame, or `null` when it may (M06-1h §2).
 *
 * One rule, read by the surface that decides whether to offer **Dùng cho cảnh này** and by the store
 * that decides whether to write the frame. The store enforces it independently from its own facts;
 * the surface reads it so it never offers an action this rule is guaranteed to refuse. Kết quả used
 * to render the button under every candidate and let the store say no afterwards, which is the third
 * time this build offered a control that could not succeed — after the unresolvable requirement chip
 * and the unremovable automatic reference.
 *
 * The checks are ordered from the most fundamental to the most specific, and the first one that fails
 * is the reason: a scene with no record is not made choosable by an image being usable.
 */
export type StudioSceneFrameRefusal =
  | 'scene_missing'
  | 'not_this_project'
  | 'not_image'
  | 'not_from_this_content'
  | 'not_from_this_shot'
  | 'not_usable';

export function studioSceneFrameRefusal(facts: {
  sceneExists: boolean;
  assetInProject: boolean;
  mimeType: string | null;
  fromThisContent: boolean;
  /**
   * Whether the asset's generation resolves to the shot the frame is chosen for (M06-2b). A shot's
   * frame comes from that shot's own outputs only. Absent where no shot is named — a scene's frame
   * as it was before shots — and then it does not refuse.
   */
  fromThisShot?: boolean;
  usable: boolean;
}): StudioSceneFrameRefusal | null {
  if (!facts.sceneExists) return 'scene_missing';
  if (!facts.assetInProject) return 'not_this_project';
  if (!(facts.mimeType ?? '').startsWith('image/')) return 'not_image';
  if (!facts.fromThisContent) return 'not_from_this_content';
  if (facts.fromThisShot === false) return 'not_from_this_shot';
  if (!facts.usable) return 'not_usable';
  return null;
}

export type StudioContentGenerationLinkView = {
  contractVersion: 1;
  contentId: string;
  jobId: string;
  sceneOrder: number;
  createdAt: string;
};

export type StudioSceneResultView = {
  sceneOrder: number;
  sceneLabel: string;
  requestedOutputCount: number;
  usableOutputCount: number;
  generations: StudioGenerationResultView[];
};

export type ExternalManagedAssetView = {
  id: string;
  contractVersion: 1;
  projectId: string;
  referenceId: string;
  sha256: string;
  mimeType: string;
  sizeBytes: number;
  source: 'external';
  sourceName: string;
  label: string;
  createdAt: string;
  resourceUri: string;
};

export type ExternalAssetImportView = {
  contractVersion: 1;
  asset: ExternalManagedAssetView;
  referenceId: string;
};

export type StudioCandidateView = {
  resultId?: string | null;
  ordinal: number;
  disposition: 'completed' | 'provider_failed' | 'rejected_provider' | 'uncertain';
  progress: number | null;
  /**
   * The provider's own words about this candidate, verbatim (M06-1i §6). Never Echoo's paraphrase,
   * and never a media identity: a refusal settles none.
   */
  providerMessage: string | null;
  /** The display name of the provider that wrote `providerMessage`, or null when not attributed. */
  providerMessageSource: string | null;
  assetId: string | null;
  mimeType: string | null;
  usable: boolean;
};

export type StudioGenerationResultView = {
  /** The server runs this generation through Studio's live browser. */
  needsLiveBrowser?: true;
  canRecoverResult?: boolean;
  canDiscard?: boolean;
  checkpointPhase?: string | null;
  step?: string | null;
  contractVersion: 1;
  projectId: string;
  jobId: string;
  providerId: string | null;
  providerDisplayName: string | null;
  /**
   * What the generation was for, so the Studio can send a person back to the surface that made it
   * (M06-1i §3). Null for a job no Studio target owns.
   */
  targetKind: 'storyboard' | 'content_result' | 'character_look' | 'library' | null;
  /**
   * The shot this generation resolves to (M06-2c1, design §1.7.2), decided by the store's one
   * resolver: the target's own shot when it names one, else the scene's primary by its flag. Present
   * only when the scene is explicit; absent for an implicit scene and for a job with no scene, so
   * their view is exactly what it was before shots existed. `#k` is counted per this value.
   */
  shotId?: string;
  /**
   * The resolved shot's **current** position, for the label `Shot M` only; null when the shot is
   * archived. Read when the view is built, so a reorder relabels and moves nothing.
   */
  shotOrder?: number | null;
  state: string;
  /**
   * Whether this generation has stopped moving.
   *
   * Read from the durable job state rather than inferred in the browser, so the Studio's "one job
   * running" indicator clears the moment the job stops — including when it stops by failing inside
   * the worker with nobody watching (M06-1c §2).
   */
  terminal: boolean;
  /**
   * Why it failed, when it did. Null while a job is still moving and null when it succeeded.
   *
   * The code is what the error report block carries and what the Studio maps to one human sentence;
   * `detail` is the worker's own technician text, shown verbatim beneath it. A settings readback
   * mismatch puts the requested and observed composer signatures there, which is the difference
   * between a diagnosis and a shrug.
   */
  failure: { code: string; detail: string; retryable: boolean } | null;
  requestedOutputCount: number;
  usableOutputCount: number;
  candidates: StudioCandidateView[];
  /**
   * When the durable job was created. The scene-local ordinal is derived from this and the job id
   * (M06-1j2 §1.2), so it never depends on what a surface happens to render.
   */
  createdAt: string;
  /**
   * The settings this job's immutable generation intent carried — what execution actually used, never
   * the current draft or a capability default (M06-1j2 §1.3). Null when the job has no intent; a
   * field the intent does not carry (an image has no duration) is absent rather than guessed.
   */
  execution?: StudioGenerationExecutionView | null;
  /**
   * This job's durable attempts, timestamps only (M06-1k §7 F1).
   *
   * A duration is attributable to execution or it is not shown at all. `updatedAt - createdAt` is
   * the age of the row — a job created on 09/09 and discarded on 18/09 rendered `12230m30s` — and
   * `StudioGenerationResultView` carried no other timestamp to replace it with. These come from the
   * `runs` rows that already exist, so nothing is invented and no schema changed. One job is not one
   * run: `studioJobDuration` decides what, if anything, the pair of timestamps means.
   */
  runs?: StudioJobRunView[];
  /**
   * The job this one is a retry of, or null for a first attempt — which is every job created before
   * M06-1k. The predecessor is never mutated: both rows are true at once (M06-1k §5 item 5).
   */
  retryOfJobId?: string | null;
  /**
   * The advisory in-flight credit warning recorded when this job was admitted (D-191), or absent.
   * The job ran regardless; this only tells the person it went above their threshold.
   */
  creditCeilingWarning?: StudioCreditCeilingWarningView | null;
  updatedAt: string;
};

/** One durable attempt of a job. Timestamps only: no state name reaches a product surface. */
export type StudioJobRunView = {
  attemptNumber: number;
  startedAt: string | null;
  finishedAt: string | null;
};

export type StudioGenerationExecutionView = {
  mediaType: 'image' | 'video';
  model: string;
  aspectRatio: string;
  resolution?: string;
  duration?: string;
  batchCount: number;
};

export const STUDIO_PROJECT_INCOMPLETE = 'STUDIO_PROJECT_INCOMPLETE';
export const STUDIO_CHARACTER_NOT_FOUND = 'STUDIO_CHARACTER_NOT_FOUND';
export const STUDIO_CONTENT_NOT_FOUND = 'STUDIO_CONTENT_NOT_FOUND';
export const STUDIO_CONTENT_TITLE_CONFLICT = 'STUDIO_CONTENT_TITLE_CONFLICT';
export const STUDIO_CONTENT_GENERATION_CONFLICT = 'STUDIO_CONTENT_GENERATION_CONFLICT';

export function countUsableStudioCandidates(candidates: readonly StudioCandidateView[]): number {
  return candidates.filter((candidate) => candidate.usable).length;
}

export const PROVIDER_LIBRARY_SYNC_UNAVAILABLE = 'PROVIDER_LIBRARY_SYNC_UNAVAILABLE';
export const PROJECT_PROVIDER_LINK_REVISION_CONFLICT = 'PROJECT_PROVIDER_LINK_REVISION_CONFLICT';
export const PROJECT_PROVIDER_LINK_NOT_FOUND = 'PROJECT_PROVIDER_LINK_NOT_FOUND';
export const EXTERNAL_ASSET_MEDIA_INVALID = 'EXTERNAL_ASSET_MEDIA_INVALID';

export type StudioDraftKey = {
  contentId: string;
  sceneOrder: number;
  targetKind: 'storyboard' | 'content_result';
  /**
   * The shot whose draft this is (M06-2b). Absent means the scene's primary or implicit shot, which
   * is every draft written before shots existed. The store routes it through `resolveShotOwner`: the
   * primary's draft is the scene row, any other shot's draft is the sidecar row keyed by its id.
   */
  shotId?: string;
};
export type StudioDraftConfiguration = {
  providerId: string;
  model: string;
  aspect: string;
  resolution: string;
  duration: string;
  videoMode?: GenerationVideoMode | undefined;
  batchCount: number;
  budget: number;
  productionEstimate?: number | undefined;
  promptOverride: string | null;
  promptSource?: PromptSource | undefined;
  pickedReferenceKeys: string[];
  detachedKeys: string[];
  referenceSlots?:
    | {
        role: 'character' | 'location' | 'product' | 'style' | 'video' | 'other';
        key: string;
        note?: string | undefined;
      }[]
    | undefined;
};
export type StudioGenerationDraft = StudioDraftKey & {
  configuration: StudioDraftConfiguration;
  revision: number;
  createdAt: string;
  updatedAt: string;
};

export type StudioGenerationDraftSaveInput = StudioDraftKey & {
  expectedRevision: number;
  configuration: StudioDraftConfiguration;
};
