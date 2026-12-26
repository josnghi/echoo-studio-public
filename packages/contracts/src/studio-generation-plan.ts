import type { AssetView, KocReferenceView, KocScriptView } from './index';
import type {
  GenerationIntent,
  GenerationSettings,
  GenerationReferenceIntent,
} from './live-execution';
import {
  providerReferenceInputLimit,
  providerDurationValues,
  providerReferenceCapabilityMatch,
  primaryStudioShot,
  type StudioDraftConfiguration,
  type ProviderCapabilityView,
  type StudioCharacterView,
  type StudioContentView,
  type StudioProjectLibraryAssetView,
  type StudioReferenceRequirementType,
  type StudioShotView,
} from './studio';
import {
  automaticReferenceOrigins,
  composeGenerationPrompt,
  effectiveProviderInputPlan,
  sceneCharacterAttachments,
  type AutomaticReferenceOrigin,
} from './generation-input-rules';
export type GenerationPreviewImagePort = {
  studioReferenceImageUrl(id: string): string;
  studioManagedAssetUrl?(id: string): string;
};
/**
 * An attachment a person did not ask for, and where it came from (M06-1g §2).
 *
 * The origin is what makes the list actionable: five thumbnails against a limit of four is a dead
 * end unless a person can tell which one is the storyboard frame and which is the character.
 */
export type AttachedReference = PickableReference & {
  origin: AutomaticReferenceOrigin | 'storyboard_frame';
};

export type PickableReference = {
  /** Stable across renders. The `asset_id` behind it is never rendered (M06-1b §4). */
  key: string;
  label: string;
  /**
   * Where the thumbnail comes from, or `null` when this build cannot render one.
   *
   * Attachment and display are separate concerns and must not be confused: a reference the Studio
   * cannot draw is still a reference the generation carries. Conflating them silently dropped the
   * storyboard frame from the intent.
   */
  src: string | null;
  mediaType: 'image' | 'video';
  intent: GenerationReferenceIntent;
  slotRole?: ReferenceSlot['role'] | 'start_frame';
  slotNote?: string;
};

export type ReferenceSlot = NonNullable<StudioDraftConfiguration['referenceSlots']>[number];

const SLOT_ORDER: ReferenceSlot['role'][] = [
  'character',
  'location',
  'product',
  'style',
  'other',
  'video',
];

export const REQUIREMENT_SLOT_ROLE: Record<StudioReferenceRequirementType, ReferenceSlot['role']> =
  {
    character_look: 'character',
    location: 'location',
    product: 'product',
    style: 'style',
    other: 'other',
  };

function slotRoleFor(
  inputs: SceneGenerationInputs,
  reference: PickableReference,
): ReferenceSlot['role'] {
  if (reference.mediaType === 'video') return 'video';
  if (
    inputs.anchorReferenceId === reference.key ||
    inputs.additionalReferenceIds.includes(reference.key)
  )
    return 'character';
  const requirement = inputs.requirements.find(
    (item) => item.resolvedReferenceId === reference.key,
  );
  return requirement ? REQUIREMENT_SLOT_ROLE[requirement.type] : 'other';
}

/**
 * Everything this project offers as a reference, from its own library.
 *
 * A library row that came from an upload carries a `referenceId`, so it can be bound as the durable
 * `local_managed_asset` a live job re-verifies at its exact revision; one Echoo generated carries
 * only an asset id and is bound as a `managed_asset`. Both are the project's own bytes, and the
 * person picking sees a thumbnail either way.
 */
export function pickableProjectReferences(
  items: readonly StudioProjectLibraryAssetView[],
  references: readonly KocReferenceView[],
  client: GenerationPreviewImagePort,
): PickableReference[] {
  return items.flatMap<PickableReference>((item) => {
    if (item.referenceId) {
      const reference = references.find((entry) => entry.id === item.referenceId);
      if (!reference) return [];
      return [
        {
          key: reference.id,
          label: item.label,
          src:
            item.mediaType === 'video'
              ? (client.studioManagedAssetUrl?.(item.assetId) ?? null)
              : client.studioReferenceImageUrl(reference.id),
          mediaType: item.mediaType,
          intent: {
            kind: 'local_managed_asset',
            referenceId: reference.id,
            referenceRevision: reference.revision,
            sha256: reference.assetSha256,
            mediaType: item.mediaType,
            role: 'reference',
          },
        },
      ];
    }
    // Only offered for picking when it can be shown: a person cannot choose a thumbnail that does
    // not render. An automatic reference is attached whether or not it can be drawn.
    if (!client.studioManagedAssetUrl) return [];
    return [
      {
        key: item.assetId,
        label: item.label,
        src: client.studioManagedAssetUrl(item.assetId),
        mediaType: item.mediaType,
        intent: {
          kind: 'managed_asset',
          assetId: item.assetId,
          sha256: item.sha256,
          mediaType: item.mediaType,
          role: 'reference',
        },
      },
    ];
  });
}

export type SceneRequirement = NonNullable<
  StudioContentView['sceneDetails']
>[string]['referenceRequirements'][number];

/** The providers that can serve this media type at all. */
export function generationCompatibleProviders(
  providers: readonly ProviderCapabilityView[],
  mediaType: 'image' | 'video',
): ProviderCapabilityView[] {
  return providers.filter((provider) =>
    provider.capabilities.some((capability) => capability.mediaType === mediaType),
  );
}

/** One provider's capabilities for this media type, or none for a provider that is not there. */
export function providerMediaCapabilities(
  provider: ProviderCapabilityView | undefined,
  mediaType: 'image' | 'video',
): ProviderCapabilityView['capabilities'] {
  return provider?.capabilities.filter((item) => item.mediaType === mediaType) ?? [];
}

/**
 * What one scene's generation is built from, apart from the values a person configured.
 *
 * The fields carry the names `GenerationSurface` already takes as props, so the Tạo surface builds
 * one of these per scene and the open form and the multi-scene launch read the same object.
 */
export type SceneGenerationInputs = {
  client: GenerationPreviewImagePort;
  mediaType: 'image' | 'video';
  prompt: string;
  composePrompt: boolean;
  scriptReferenceIds: readonly string[];
  references: KocReferenceView[];
  assets: AssetView[];
  additionalReferenceIds: string[];
  managedReferenceAssetId?: string;
  requirements: SceneRequirement[];
  libraryItems: StudioProjectLibraryAssetView[];
  anchorReferenceId?: string;
  characterTraits: Array<{ name: string; traits: string }>;
  providers: ProviderCapabilityView[];
  /** The label the scene's storyboard frame carries wherever it is listed. */
  storyboardFrameLabel: string;
  characterHints?: readonly string[];
};

/** Why a scene's configuration cannot be reviewed, one entry per failed prerequisite. */
export type SceneGenerationRefusal =
  | 'provider'
  | 'prompt'
  | 'model'
  | 'model_unavailable'
  | 'batch'
  | 'references'
  | 'aspect'
  | 'resolution'
  | 'duration'
  | 'reference_missing'
  | 'frame_missing'
  | 'requirement'
  | 'frames_references';

/**
 * The one way a scene's request is built (MULTI-SCENE-LAUNCH-01 §2.1).
 *
 * Pure: a function of the scene and of a configuration, with no state and no request. The open
 * form calls it with the values on screen and the multi-scene launch with each scene's saved draft,
 * so the references, the prompt and the settings a batch sends cannot differ from what the same
 * scene sends on its own. A second copy of any part of this would be a second answer to "what is
 * about to be sent", which is the one question the confirmation exists to answer.
 */
export function planSceneGeneration(
  inputs: SceneGenerationInputs,
  configuration: StudioDraftConfiguration,
) {
  const { client, mediaType, references, libraryItems, anchorReferenceId } = inputs;
  const compatible = generationCompatibleProviders(inputs.providers, mediaType);
  const provider = compatible.find((item) => item.id === configuration.providerId);
  const mediaCapabilities = providerMediaCapabilities(provider, mediaType);
  const { model, batchCount, budget, resolution, duration, pickedReferenceKeys, detachedKeys } =
    configuration;
  const selectedCapability = mediaCapabilities.find((item) => item.models.includes(model));
  // A stored model the chosen provider no longer offers. Never remapped: it stays the model until a
  // person picks another one (FLOW-MODEL-CATALOG-01, -02).
  const modelUnavailable = Boolean(provider && model && !selectedCapability);
  const aspectRatio = configuration.aspect as GenerationSettings['aspectRatio'];

  // Each automatic reference keeps the name of what put it here, so a person deciding what to
  // remove reads "from the character" rather than counting thumbnails (M06-1g §2). The order is the
  // order the provider will receive them and is deliberately unchanged.
  const automaticOrigins = automaticReferenceOrigins({
    scriptReferenceIds: inputs.scriptReferenceIds,
    characterReferenceIds: inputs.additionalReferenceIds,
    requirementReferenceIds: inputs.requirements.flatMap((requirement) =>
      requirement.resolvedReferenceId ? [requirement.resolvedReferenceId] : [],
    ),
    ...(anchorReferenceId === undefined ? {} : { anchorReferenceId }),
  });
  const managedAsset = inputs.managedReferenceAssetId
    ? inputs.assets.find((item) => item.id === inputs.managedReferenceAssetId)
    : undefined;
  const projectReferences = pickableProjectReferences(libraryItems, references, client);

  /**
   * What this generation will carry, in the order the provider will receive it (M06-1e §3).
   *
   * The anchor first, because it is the reference whose face and body must survive; then whatever
   * the scene or the storyboard already established; then whatever the person picked. Order is not
   * cosmetic: the provider reads the ingredient list in the order it is attached, and a person who
   * put the anchor first should see it first everywhere afterwards.
   */
  const anchorReference: PickableReference | undefined = anchorReferenceId
    ? (projectReferences.find((item) => item.key === anchorReferenceId) ??
      (() => {
        const reference = references.find((item) => item.id === anchorReferenceId);
        return reference
          ? {
              key: reference.id,
              label: reference.label,
              src: client.studioReferenceImageUrl(reference.id),
              mediaType: 'image' as const,
              intent: {
                kind: 'local_managed_asset' as const,
                referenceId: reference.id,
                referenceRevision: reference.revision,
                sha256: reference.assetSha256,
                mediaType: 'image' as const,
                role: 'reference' as const,
              },
            }
          : undefined;
      })())
    : undefined;

  const automaticReferences: AttachedReference[] = [
    ...automaticOrigins.flatMap<AttachedReference>(({ referenceId, origin }) => {
      const reference = references.find((item) => item.id === referenceId);
      return reference
        ? [
            {
              key: reference.id,
              label: reference.label,
              src: client.studioReferenceImageUrl(reference.id),
              mediaType: 'image',
              origin,
              intent: {
                kind: 'local_managed_asset',
                referenceId: reference.id,
                referenceRevision: reference.revision,
                sha256: reference.assetSha256,
                mediaType: 'image',
                role: 'reference',
              },
            },
          ]
        : [];
    }),
    ...(managedAsset
      ? [
          {
            key: managedAsset.id,
            label: inputs.storyboardFrameLabel,
            src: client.studioManagedAssetUrl?.(managedAsset.id) ?? null,
            mediaType: 'image' as const,
            origin: 'storyboard_frame' as const,
            intent: {
              kind: 'managed_asset' as const,
              assetId: managedAsset.id,
              sha256: managedAsset.sha256,
              mediaType: 'image' as const,
              role: 'reference' as const,
            },
          },
        ]
      : []),
  ];

  // Detached ones stay in the list, marked and re-attachable, rather than disappearing into the
  // library: a person who removed something must be able to see that they did and put it back.
  const attachedAutomatic = automaticReferences.filter((item) => !detachedKeys.includes(item.key));
  const attachedKeys = new Set(
    [anchorReference, ...automaticReferences].flatMap((item) => (item ? [item.key] : [])),
  );
  const pickable = projectReferences.filter((item) => !attachedKeys.has(item.key));
  const picked = pickable.filter((item) => pickedReferenceKeys.includes(item.key));
  // Scene state and provider inputs are related but not interchangeable. A storyboard frame is a
  // keyframe the scene retains; an explicit V2V source is the input Omni receives for this run.
  // The plan keeps that distinction until the immutable intent is built, so compatibility sees the
  // exact provider set instead of every image the scene happens to own.
  const providerInputCandidates = [
    ...(anchorReference ? [{ sourceRole: 'reference' as const, value: anchorReference }] : []),
    ...attachedAutomatic.map((item) => ({
      sourceRole:
        item.origin === 'storyboard_frame' ? ('scene_keyframe' as const) : ('reference' as const),
      value: item,
    })),
    ...picked.map((item) => ({ sourceRole: 'reference' as const, value: item })),
  ];
  const legacyInputs = effectiveProviderInputPlan(mediaType, providerInputCandidates);
  const prefilledReferenceSlots: ReferenceSlot[] = [];
  for (const { value, sourceRole } of legacyInputs) {
    if (
      sourceRole === 'scene_keyframe' ||
      prefilledReferenceSlots.some((item) => item.key === value.key)
    )
      continue;
    prefilledReferenceSlots.push({ role: slotRoleFor(inputs, value), key: value.key });
  }
  // Absent means the legacy contract, including its ordering. An explicit [] is authoritative.
  const slots = configuration.referenceSlots;
  const slotSources = new Map(
    [
      ...automaticReferences,
      ...(anchorReference ? [anchorReference] : []),
      ...projectReferences,
    ].map((item) => [item.key, item]),
  );
  const slottedReferences =
    slots === undefined
      ? []
      : SLOT_ORDER.flatMap((role) =>
          slots
            .filter((slot) => slot.role === role)
            .flatMap((slot) => {
              const item = slotSources.get(slot.key);
              if (!item || (item.mediaType === 'video') !== (slot.role === 'video')) return [];
              return [
                {
                  ...item,
                  slotRole: role,
                  ...(slot.note === undefined ? {} : { slotNote: slot.note }),
                },
              ];
            }),
        );
  const frameInputs = legacyInputs.filter((input) => input.sourceRole === 'scene_keyframe');
  const effectiveProviderInputs =
    slots === undefined
      ? legacyInputs
      : [
          ...frameInputs.map((input) => ({
            ...input,
            value: { ...input.value, slotRole: 'start_frame' as const },
          })),
          ...slottedReferences.map((value) => ({ sourceRole: 'reference' as const, value })),
        ];
  const intentReferences: GenerationReferenceIntent[] = effectiveProviderInputs.map(
    (input) => input.value.intent,
  );
  const providerAutomaticReferences = automaticReferences;
  const supportedInputs = selectedCapability?.referenceInputs ?? [];
  const referenceCompatibility = providerReferenceCapabilityMatch(
    selectedCapability,
    intentReferences.map(({ mediaType, role }) => ({ mediaType, role })),
  );
  const referencesSupported =
    intentReferences.every((item) => supportedInputs.includes(item.kind)) &&
    referenceCompatibility.available;
  // Derived only for picker guidance. The matcher above remains authoritative and reports the media
  // quota a provider actually rejected rather than an independently maintained total.
  const referenceLimit = providerReferenceInputLimit(selectedCapability);

  const unresolved =
    slots === undefined ? inputs.requirements.filter((item) => !item.resolvedReferenceId) : [];
  // A reference the scene named that this project can no longer resolve. Still a refusal: sending a
  // generation with a reference silently missing is how the wrong thing gets made.
  const missingLocal =
    slots === undefined
      ? automaticOrigins.some(
          ({ referenceId }) => !references.some((item) => item.id === referenceId),
        )
      : slottedReferences.length !== slots.length ||
        slottedReferences.some(
          (item) =>
            item.intent.kind === 'local_managed_asset' &&
            !references.some((entry) => entry.id === item.key && !entry.archived),
        );
  const missingManaged = Boolean(
    inputs.managedReferenceAssetId &&
    !managedAsset &&
    (slots === undefined || !detachedKeys.includes(inputs.managedReferenceAssetId)),
  );
  // Checked against the chosen provider's own capability for this media type, not against the union
  // the content form offered (M06-1f §7). A content item created for an image can be opened on the
  // video surface, and the video composer offers two of the five ratios the image one does — so the
  // ratio that was legitimate when the content item was created can be one this generation cannot
  // ask for. Unknown is refused the same way unsupported is (spec §9.1).
  const aspectSupported =
    aspectRatio.length > 0 && (selectedCapability?.aspectRatios ?? []).includes(aspectRatio);
  // An image request carries neither of these, and the settings type no longer has a place to put
  // them (M06-1c §1c). The video branch reads its two values from the content item's default format
  // and falls back to the provider's own first supported value; there is no sentinel in either.
  const videoSettings =
    mediaType === 'video'
      ? {
          resolution: resolution as Extract<
            GenerationSettings,
            { mediaType: 'video' }
          >['resolution'],
          duration: duration as Extract<GenerationSettings, { mediaType: 'video' }>['duration'],
        }
      : null;
  const resolutionSupported =
    videoSettings === null || (selectedCapability?.resolutions ?? []).includes(resolution);
  const durationSupported =
    videoSettings === null ||
    providerDurationValues(selectedCapability, configuration.videoMode).includes(duration);
  // Flow's Frames mode takes image slots, not ingredient chips, and Echoo does not drive those yet
  // (FLOW-FRAMES-01). A Frames job with references reached Flow and failed there (live 2026-11-13).
  const framesWithReferences =
    videoSettings !== null && configuration.videoMode === 'Frames' && intentReferences.length > 0;
  const settings: GenerationSettings =
    videoSettings === null
      ? {
          mediaType: 'image',
          model,
          aspectRatio,
          batchCount: batchCount as GenerationSettings['batchCount'],
        }
      : {
          mediaType: 'video',
          model,
          aspectRatio,
          resolution: videoSettings.resolution,
          duration: videoSettings.duration,
          batchCount: batchCount as GenerationSettings['batchCount'],
          ...(configuration.videoMode === undefined ? {} : { videoMode: configuration.videoMode }),
        };
  /**
   * What the confirmation lists, which is exactly what the intent carries.
   *
   * The same three lists the picker renders, in the same order, so the screen that answers "what am
   * I about to send" cannot disagree with what is sent. It used to be a second mapping over the
   * intent that dropped any reference it could not draw a thumbnail for, which would have shown a
   * person "no references" on a generation that carried one.
   */
  const confirmationReferences: PickableReference[] = effectiveProviderInputs.map((input) => {
    const value: PickableReference = input.value;
    return {
      ...value,
      slotRole:
        value.slotRole ??
        (input.sourceRole === 'scene_keyframe' ? 'start_frame' : slotRoleFor(inputs, value)),
    };
  });
  const attachedSlotKeys = new Set(confirmationReferences.map((item) => item.key));
  // Role changes never reorder the prompt's reference notes or introduce a prompt engine.
  const promptSeen = new Set<string>();
  const promptReferences =
    slots === undefined
      ? confirmationReferences
      : [...legacyInputs.map((input) => input.value), ...projectReferences].filter((item) => {
          if (!attachedSlotKeys.has(item.key) || promptSeen.has(item.key)) return false;
          promptSeen.add(item.key);
          return true;
        });

  /**
   * What Echoo proposes, and what will actually be sent (M06-1f §8).
   *
   * The proposal is rebuilt from the scene, the characters and the references currently attached, so
   * attaching one more changes what is offered. `effectivePrompt` is the single source for the
   * intent, the field and the confirmation — there is no second path by which the scene's raw text
   * could reach the provider instead of the words on the screen.
   */
  const composedPrompt = inputs.composePrompt
    ? composeGenerationPrompt({
        scene: inputs.prompt,
        characterTraits: inputs.characterTraits,
        references: promptReferences.flatMap((item) => {
          const reference = references.find((entry) => entry.id === item.key);
          return reference
            ? [
                {
                  label: item.label,
                  notes: reference.notes,
                  orchestratorVisibility: reference.orchestratorVisibility,
                },
              ]
            : [];
        }),
      })
    : inputs.prompt;
  const effectivePrompt = configuration.promptOverride ?? composedPrompt;

  const intent: GenerationIntent = {
    prompt: effectivePrompt.trim(),
    settings,
    references: intentReferences,
    outputDelivery: 'provider_original',
    authorizedCreditBudget: budget,
  };
  const refusals: SceneGenerationRefusal[] = [
    ...(provider ? [] : (['provider'] as const)),
    ...(effectivePrompt.trim() ? [] : (['prompt'] as const)),
    ...(model ? [] : (['model'] as const)),
    ...(modelUnavailable ? (['model_unavailable'] as const) : []),
    ...(selectedCapability?.batchCounts.includes(batchCount) ? [] : (['batch'] as const)),
    ...(referencesSupported ? [] : (['references'] as const)),
    ...(aspectSupported ? [] : (['aspect'] as const)),
    ...(resolutionSupported ? [] : (['resolution'] as const)),
    ...(durationSupported ? [] : (['duration'] as const)),
    ...(missingLocal ? (['reference_missing'] as const) : []),
    ...(missingManaged ? (['frame_missing'] as const) : []),
    ...(unresolved.length === 0 ? [] : (['requirement'] as const)),
    ...(framesWithReferences ? (['frames_references'] as const) : []),
  ];
  return {
    provider,
    selectedCapability,
    modelUnavailable,
    aspectRatio,
    anchorReference,
    automaticReferences,
    providerAutomaticReferences,
    managedAsset,
    pickable,
    intentReferences,
    referenceCompatibility,
    referencesSupported,
    referenceLimit,
    unresolved,
    aspectSupported,
    videoSettings,
    resolutionSupported,
    durationSupported,
    settings,
    confirmationReferences,
    prefilledReferenceSlots,
    referenceSlotSources: [...slotSources.values()],
    intentDisplay: {
      referenceSlots: confirmationReferences.map((item) => ({
        key: item.key,
        role: item.slotRole,
        ...(item.slotNote === undefined ? {} : { note: item.slotNote }),
      })),
    },
    slotLibraryKeys: confirmationReferences
      .filter((reference) => projectReferences.some((item) => item.key === reference.key))
      .map((item) => item.key),
    composedPrompt,
    effectivePrompt,
    intent,
    refusals,
    canReview: refusals.length === 0,
  };
}

export type SceneGenerationPlan = ReturnType<typeof planSceneGeneration>;

/**
 * What one Tạo scene's generation is built from (MULTI-SCENE-LAUNCH-01 §2.1).
 *
 * The open form and the multi-scene launch both read this object, so the scene's prompt, its
 * characters, its frame and its requirements reach `planSceneGeneration` the same way whichever
 * control a person used.
 */
export function createSceneGenerationInputs<Client extends GenerationPreviewImagePort>({
  client,
  content,
  script,
  scene,
  shot,
  references,
  assets,
  libraryItems,
  characters,
  providers,
  storyboardFrameLabel,
}: {
  client: Client;
  content: StudioContentView;
  script: KocScriptView;
  scene: { order: number; description: string };
  shot?: StudioShotView | null;
  references: KocReferenceView[];
  assets: AssetView[];
  libraryItems: StudioProjectLibraryAssetView[];
  characters: StudioCharacterView[];
  providers: ProviderCapabilityView[];
  storyboardFrameLabel: string;
}): SceneGenerationInputs & {
  client: Client;
  attachments: ReturnType<typeof sceneCharacterAttachments>;
} {
  const detail = content.sceneDetails?.[String(scene.order)];
  const attachments = sceneCharacterAttachments(
    content.sceneCharacterIds?.[String(scene.order)] ?? [],
    characters,
    references,
  );
  // A named shot supplies its own fields and frame (D2). Existing callers that omit it still
  // resolve the primary by flag. Characters and requirements remain inherited from the scene (D1),
  // whose frame row belongs to the primary. An implicit scene builds exactly its legacy request.
  const primary = shot ?? primaryStudioShot(detail);
  const frame = primary && !primary.isPrimary ? primary.storyboardFrame : detail?.storyboardFrame;
  return {
    client,
    mediaType: content.kind,
    prompt: primary
      ? [primary.visualDescription, primary.generationNotes].filter(Boolean).join('\n')
      : [scene.description, detail?.generationNotes].filter(Boolean).join('\n'),
    composePrompt: true,
    scriptReferenceIds: script.referenceIds,
    references,
    assets,
    additionalReferenceIds: attachments.referenceIds,
    ...(frame ? { managedReferenceAssetId: frame.assetId } : {}),
    requirements: detail?.referenceRequirements ?? [],
    libraryItems,
    characterHints: detail?.characterHints ?? [],
    ...(attachments.anchorReferenceId ? { anchorReferenceId: attachments.anchorReferenceId } : {}),
    characterTraits: attachments.traits,
    providers,
    storyboardFrameLabel,
    attachments,
  };
}
