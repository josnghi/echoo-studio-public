import type {
  PromptReferenceImage,
  PromptShotContext,
} from '../../contracts/src/studio-prompt-assist';
import type {
  KocScriptScene,
  ProviderCapabilityView,
  StudioCharacterView,
  KocReferenceView,
} from '../../contracts/src/index';
import type {
  StudioSceneCreativeDetailView,
  StudioShotView,
  StudioProjectLibraryAssetView,
} from '../../contracts/src/studio';
import type { StudioPromptAssistRequest } from '../../contracts/src/studio-prompt-assist';
import { directorIntake } from './director-intake-service';
import { materialEnginePlan } from './material-engine-service';
import { promptEngineCompile } from './prompt-engine-service';

/** Legacy/edited shots have no Director sidecar. Project their current facts into the same engines,
 * in memory only: no shot materialization, script import, draft save or generation. */
export type CurrentShotPromptInput = {
  scriptRevision?: number;
  director?: Record<string, unknown>;
  continuity?: { previous: string | null; next: string | null };
  request: StudioPromptAssistRequest;
  scene: KocScriptScene;
  detail: StudioSceneCreativeDetailView | undefined;
  shot: StudioShotView | undefined;
  characterIds?: readonly string[];
  characters: StudioCharacterView[];
  providers: ProviderCapabilityView[];
  library: StudioProjectLibraryAssetView[];
  references: KocReferenceView[];
  libraryComplete: boolean;
};

export function prepareCurrentShotPrompt(input: CurrentShotPromptInput) {
  const { request, scene, detail, shot } = input;
  const facts = shot ?? detail;
  const selectedDuration = request.target.generationDuration;
  const durationSeconds =
    selectedDuration && /^[1-9][0-9]*s$/u.test(selectedDuration)
      ? Number(selectedDuration.slice(0, -1))
      : (shot?.durationSeconds ?? scene.durationSeconds);
  const selectedNames =
    input.characterIds === undefined
      ? (detail?.characterHints ?? [])
      : input.characters
          .filter((character) => input.characterIds?.includes(character.id))
          .map((character) => character.name);
  const attachedNames = input.characters
    .filter((character) =>
      request.attachedReferenceKeys.some(
        (key) =>
          key === character.canonicalReferenceId ||
          key.endsWith(':' + character.canonicalReferenceId),
      ),
    )
    .map((character) => character.name);
  const hints = [...new Set([...selectedNames, ...attachedNames])];
  // Drafting reads the person's attached images as context; it never promises they can be sent.
  // The live catalog deliberately leaves Omni inputs unknown. Keep that catalog unchanged and
  // project only this text compiler's current context, so paid preflight/Prepare still decides.
  const contextCount = Math.max(request.attachedReferenceKeys.length, hints.length);
  const providers =
    contextCount === 0
      ? input.providers
      : input.providers.map((provider) => ({
          ...provider,
          capabilities: provider.capabilities.map(
            (capability): ProviderCapabilityView['capabilities'][number] =>
              capability.models.includes(request.target.model) &&
              capability.mediaType === 'video' &&
              (capability.referenceMediaInputs?.length ?? 0) === 0
                ? {
                    ...capability,
                    referenceInputs: ['local_managed_asset', 'managed_asset', 'provider_asset'],
                    referenceMediaInputs: [
                      {
                        mediaType: 'image' as const,
                        role: 'reference' as const,
                        maxCount: contextCount,
                      },
                    ],
                  }
                : capability,
          ),
        }));
  const source = JSON.stringify({
    schema_version: 'echoo-script-v2',
    content: {
      title: 'Shot ' + String(scene.order),
      summary: '',
      media_type: request.target.targetKind === 'shot_video' ? 'video' : 'image',
      default_aspect_ratio: request.target.aspectRatio,
      target_duration_sec: durationSeconds,
    },
    scenes: [
      {
        order: 1,
        title: detail?.title ?? '',
        narrative: scene.description,
        character_hints: hints,
        reference_requirements:
          detail?.referenceRequirements.map((r) => ({
            type: r.type,
            label: r.label,
            description: r.description,
          })) ?? [],
        audio_notes: detail?.audioNotes ?? '',
        shots: [
          {
            order: 1,
            duration_sec: durationSeconds,
            visual_description: shot?.visualDescription ?? scene.description,
            camera: facts?.camera ?? '',
            dialogue: facts?.dialogue ?? '',
            voice_over: facts?.voiceOver ?? '',
            on_screen_text: facts?.onScreenText ?? '',
            storyboard_prompt: facts?.storyboardPrompt ?? '',
            generation_notes: facts?.generationNotes ?? '',
            director: { ...input.director, characters: hints },
          },
        ],
      },
    ],
  });
  const { sidecar } = directorIntake(source, {
    characters: input.characters,
    providers,
    existingSceneCount: 0,
  });
  const material = materialEnginePlan(
    sidecar,
    {
      projectId: request.projectId,
      characters: input.characters,
      references: input.references,
      library: input.library,
      libraryComplete: input.libraryComplete,
      shotFrames: [],
    },
    {
      fit: {
        providers,
        providerId: request.target.providerId,
        model: request.target.model,
        mediaType: request.target.targetKind === 'shot_video' ? 'video' : 'image',
      },
    },
  );
  const result = promptEngineCompile(
    sidecar,
    {
      catalog: material.catalog,
      plan: material.plan,
      manifests: material.manifests,
      fits: material.fits ?? [],
    },
    {
      providers,
      target: {
        providerId: request.target.providerId,
        model: request.target.model,
        targetKind: request.target.targetKind,
        aspectRatio: request.target.aspectRatio,
        ...(request.target.generationDuration === undefined
          ? {}
          : { generationDuration: request.target.generationDuration }),
        ...(request.target.videoMode === undefined ? {} : { videoMode: request.target.videoMode }),
      },
      characters: input.characters,
      references: input.references,
    },
  );
  const pkg = result.packages[0];
  if (!pkg) {
    throw new Error(
      'ASSIST_PARENT_INVALID:' +
        result.refusals
          .flatMap((refusal) => refusal.reasons.map((reason) => reason.reason))
          .join(','),
    );
  }
  const context: PromptShotContext = {
    schemaVersion: 1,
    source: {
      sceneOrder: scene.order,
      scriptRevision: input.scriptRevision ?? 1,
      shotRevision: shot?.contentRevision ?? null,
    },
    fixed: {
      action: shot?.visualDescription ?? scene.description,
      dialogue: facts?.dialogue ?? '',
      voiceOver: facts?.voiceOver ?? '',
      onScreenText: facts?.onScreenText ?? '',
      duration:
        request.target.targetKind === 'shot_video'
          ? (request.target.generationDuration ?? String(durationSeconds) + 's')
          : null,
      aspectRatio: request.target.aspectRatio,
      subjects: hints.map((label) => ({
        label,
        traits: input.characters.find((c) => c.name === label)?.invariantTraits ?? '',
      })),
      references: request.attachedReferenceKeys.map((key, index) => {
        const binding = pkg.referenceBindings.find(
          (b) => b.key === key || key.endsWith(':' + b.key),
        );
        const library = input.library.find((item) =>
          [item.referenceId, item.assetId].some(
            (id) => id && (id === key || key.endsWith(':' + id)),
          ),
        );
        const selected = request.attachedReferences?.find((r) => r.key === key);
        return {
          label:
            [binding?.subjectLabel, library?.label].find((label) => label?.trim()) ??
            'Tư liệu ' + String(index + 1),
          role: selected?.role ?? binding?.slotRole ?? 'other',
          note: selected?.note ?? '',
        };
      }),
    },
    direction: {
      camera: facts?.camera ?? '',
      audioNotes: detail?.audioNotes ?? '',
      generationNotes: facts?.generationNotes ?? '',
      director: { ...(sidecar.scenes[0]?.shots[0]?.directorNotes ?? {}) },
    },
    continuity: input.continuity ?? { previous: null, next: null },
    creativeFreedom: [
      ...(facts?.camera ? [] : ['camera']),
      'lighting and atmosphere consistent with the shot',
      'physical motion details that preserve the fixed action',
    ],
  };
  const planned: PromptReferenceImage[] = (material.manifests[0]?.entries ?? [])
    .filter((entry) => entry.assetRef.mimeType.startsWith('image/'))
    .map((entry) => {
      const isReference = entry.binding.kind === 'local_managed_asset';
      const id =
        entry.binding.kind === 'local_managed_asset'
          ? entry.binding.referenceId
          : entry.assetRef.assetId;
      const catalog = material.catalog.entries.find(
        (item) => item.catalogEntryId === entry.catalogEntryId,
      );
      return {
        key: id,
        label: catalog?.label || entry.slotRole,
        role: entry.slotRole,
        source: { id, kind: isReference ? 'reference' : 'managed', sha256: entry.assetRef.sha256 },
      };
    });
  const attached = request.attachedReferenceKeys.map((key, index): PromptReferenceImage => {
    const matches = (id: string | null) => id !== null && (id === key || key.endsWith(':' + id));
    const row = input.library.find((item) => matches(item.referenceId) || matches(item.assetId));
    const reference = input.references.find(
      (item) => matches(item.id) || item.id === row?.referenceId,
    );
    const source =
      reference?.mimeType.startsWith('image/') && !reference.archived
        ? { id: reference.id, kind: 'reference' as const, sha256: reference.assetSha256 }
        : !reference && !row?.referenceId && row?.mimeType.startsWith('image/')
          ? { id: row.assetId, kind: 'managed' as const, sha256: row.sha256 }
          : undefined;
    const { label, role } = context.fixed.references[index]!;
    return {
      key,
      label: reference?.label ?? row?.label ?? label,
      role,
      ...(source ? { source } : {}),
    };
  });
  const images = [
    ...attached,
    ...planned.filter(
      (item) => !attached.some((selected) => selected.source?.id === item.source?.id),
    ),
  ];
  return { package: pkg, context, images };
}

export function compileCurrentShotPrompt(input: CurrentShotPromptInput) {
  return prepareCurrentShotPrompt(input).package;
}
