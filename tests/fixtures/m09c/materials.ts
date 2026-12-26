import { readFileSync } from 'node:fs';
import path from 'node:path';
import { directorIntake } from '../../../packages/application/src/director-intake-service';
import { materialEnginePlan } from '../../../packages/application/src/material-engine-service';
import {
  promptEngineCompile,
  type PromptEngineCompileOptions,
} from '../../../packages/application/src/prompt-engine-service';
import type { DirectorBlueprintSidecarV1 } from '../../../packages/contracts/src/director-blueprint';
import type {
  KocReferenceView,
  ProviderCapabilityView,
  StudioCharacterView,
} from '../../../packages/contracts/src/index';
import type { ProductionScopeRefV1 } from '../../../packages/contracts/src/production-boundary';
import type { PromptCompileTarget } from '../../../packages/domain/src/prompt-compiler';
import type { MaterialCatalogInput } from '../../../packages/domain/src/material-planner';
import { character, generated, PROJECT_ID, reference, sha, upload } from '../m09b/materials';

/*
 * WS-M09C fixtures: a two-scene script, the project's materials as plain views (built with the
 * WS-M09B helpers, read-only), the three Flow routes' capability shape, and scopes for the
 * intent-snapshot digest. Built in code so each variant is one small change.
 */

export const PROMPT_SCRIPT = readFileSync(
  path.join(process.cwd(), 'tests/fixtures/m09c/script-prompt.v2.json'),
  'utf8',
);

export const HOA = 'studio_character_hoa';
export const MINH = 'studio_character_minh';
export const PRIVATE_NOTE = 'Nốt ruồi nhỏ dưới mắt trái, chỉ dùng nội bộ';
export const SHARED_NOTE = 'Áo dài trắng tinh, cổ cao';
export const CAFE_NOTE = 'Quán gỗ, nắng sớm qua cửa sổ';

export const CAST: StudioCharacterView[] = [
  {
    ...character(
      HOA,
      'Tiểu Hoa',
      'koc_reference_hoa_canonical',
      ['koc_reference_hoa_aodai'],
      ['asset_hoa_jacket'],
    ),
    invariantTraits: 'Tóc đen dài, mắt nâu, dáng mảnh',
  },
  character(MINH, 'Minh', 'koc_reference_minh_canonical'),
];

const noted = (id: string, notes: string, orchestratorVisibility: string): KocReferenceView => ({
  ...reference(id),
  notes,
  orchestratorVisibility,
});

export function promptCatalog(sidecar: DirectorBlueprintSidecarV1): MaterialCatalogInput {
  const first = sidecar.scenes[0]?.shots[0];
  return {
    projectId: PROJECT_ID,
    libraryComplete: true,
    characters: CAST,
    references: [
      noted('koc_reference_hoa_canonical', PRIVATE_NOTE, 'private'),
      noted('koc_reference_hoa_aodai', SHARED_NOTE, 'metadata_only'),
      noted('koc_reference_minh_canonical', '', 'private'),
      noted('koc_reference_cafe', CAFE_NOTE, 'metadata_only'),
      noted('koc_reference_cup', 'Ly sứ trắng, quai tròn', 'visible'),
      noted('koc_reference_style', '', 'private'),
    ],
    library: [
      upload('koc_reference_hoa_canonical', 'Tiểu Hoa', 'character'),
      upload('koc_reference_hoa_aodai', 'Áo dài trắng.png', 'character'),
      generated('asset_hoa_jacket', 'Áo khoác đỏ'),
      upload('koc_reference_minh_canonical', 'Minh', 'character'),
      upload('koc_reference_cafe', 'Quán cà phê.png', 'location'),
      upload('koc_reference_cup', 'Ly cà phê', 'product'),
      upload('koc_reference_style', 'Tông màu ấm', 'product'),
      generated('asset_beach', 'Bờ biển'),
    ],
    shotFrames: first
      ? [
          {
            shotSpecId: first.shotSpecId,
            assetId: 'asset_frame_s1_1',
            sha256: sha('asset_frame_s1_1'),
            mimeType: 'image/png',
            sizeBytes: 4096,
            chosenBy: 'person',
          },
        ]
      : [],
  };
}

type Capability = ProviderCapabilityView['capabilities'][number];
const route = (
  mediaType: 'image' | 'video',
  models: string[],
  aspectRatios: string[],
  durations: string[],
  images: number,
): Capability => ({
  mediaType,
  aspectRatios,
  durations,
  resolutions: mediaType === 'video' ? ['720p'] : [],
  models,
  batchCounts: [1],
  spendsMoney: mediaType === 'video',
  referenceInputs: ['local_managed_asset', 'managed_asset', 'provider_asset'],
  referenceMediaInputs: [{ mediaType: 'image', role: 'reference', maxCount: images }],
  allowsMixedReferenceMedia: false,
});

/**
 * The shape of the three Flow routes in `apps/control-plane/src/runtime.ts` (image, Omni, Veo Lite),
 * with Omni's image count raised from 5 to 8 so the richest fixture shot fits, plus a one-image
 * `Tiny Model` route for the fit-drop and capacity-refusal cases.
 */
export const FLOW: ProviderCapabilityView = {
  contractVersion: 1,
  id: 'google_flow',
  displayName: 'Google Flow',
  kind: 'browser_rpa',
  supported: true,
  capabilities: [
    route('image', ['Nano Banana Pro'], ['9:16', '16:9', '4:3', '1:1', '3:4'], [], 10),
    route('video', ['Omni 1.2 Flash'], ['9:16', '16:9'], ['4s', '6s', '8s', '10s'], 8),
    route('video', ['Veo 3.1 - Lite'], ['9:16', '16:9'], ['4s', '6s', '8s'], 3),
    route('video', ['Tiny Model'], ['9:16'], ['4s', '6s', '8s', '10s'], 1),
  ],
  costModel: { kind: 'subscription_credit', unit: 'credit', billable: true },
  readiness: { state: 'unknown', reason: 'not_checked', checkedAt: null },
};
export const UNKNOWN_PROVIDER: ProviderCapabilityView = { ...FLOW, id: 'other_provider' };

export const VIDEO_TARGET: PromptCompileTarget = {
  providerId: 'google_flow',
  model: 'Omni 1.2 Flash',
  targetKind: 'shot_video',
  aspectRatio: '9:16',
};
export const STORYBOARD_TARGET: PromptCompileTarget = {
  providerId: 'google_flow',
  model: 'Nano Banana Pro',
  targetKind: 'storyboard_frame',
  aspectRatio: '9:16',
};
const fitTarget = (target: PromptCompileTarget) => ({
  providers: [FLOW],
  providerId: target.providerId,
  model: target.model,
  mediaType: target.targetKind === 'storyboard_frame' ? ('image' as const) : ('video' as const),
});

export function intake(text: string = PROMPT_SCRIPT) {
  return directorIntake(text, { characters: CAST, providers: [FLOW], existingSceneCount: 0 })
    .sidecar;
}

export function material(
  sidecar: DirectorBlueprintSidecarV1,
  target: PromptCompileTarget = VIDEO_TARGET,
  catalog: MaterialCatalogInput = promptCatalog(sidecar),
) {
  return materialEnginePlan(sidecar, catalog, { fit: fitTarget(target) });
}

/** A materialized shot's scope (the caller binds `shotId`, D-228 D6). */
export function scopeFor(sceneOrder: number, shotOrder: number): ProductionScopeRefV1 {
  return {
    schemaVersion: 1,
    workspaceId: 'workspace_m09c',
    projectId: PROJECT_ID,
    contentId: 'content_m09c',
    scopeKind: 'shot',
    sceneOrder,
    shotId: `studio_shot_${String(sceneOrder)}_${String(shotOrder)}`,
    takeAssetId: null,
    assemblyId: null,
    contentRevision: 1,
    scriptRevision: 1,
  };
}

export function snapshotsFor(sidecar: DirectorBlueprintSidecarV1) {
  const out: Record<string, { scope: ProductionScopeRefV1; fps: 24 }> = {};
  for (const scene of sidecar.scenes)
    for (const shot of scene.shots)
      out[shot.shotSpecId] = { scope: scopeFor(shot.sceneOrder, shot.shotOrder), fps: 24 };
  return out;
}

export const OPTIONS: PromptEngineCompileOptions = {
  providers: [FLOW],
  target: VIDEO_TARGET,
  characters: CAST,
  references: [],
};

/** The whole pipeline for the fixture script: sidecar, material result, packages. */
export function compileFixture(
  target: PromptCompileTarget = VIDEO_TARGET,
  withSnapshots = true,
  text: string = PROMPT_SCRIPT,
) {
  const sidecar = intake(text);
  const catalogInput = promptCatalog(sidecar);
  const result = material(sidecar, target, catalogInput);
  const compiled = promptEngineCompile(
    sidecar,
    {
      catalog: result.catalog,
      plan: result.plan,
      manifests: result.manifests,
      fits: result.fits ?? [],
    },
    {
      ...OPTIONS,
      target,
      references: catalogInput.references,
      ...(withSnapshots ? { snapshots: snapshotsFor(sidecar) } : {}),
    },
  );
  return { sidecar, catalogInput, material: result, ...compiled };
}
