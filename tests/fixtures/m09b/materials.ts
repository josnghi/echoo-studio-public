import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { directorIntake } from '../../../packages/application/src/director-intake-service';
import type { DirectorBlueprintSidecarV1 } from '../../../packages/contracts/src/director-blueprint';
import type {
  KocReferenceView,
  ProviderCapabilityView,
  StudioCharacterView,
  StudioProjectLibraryAssetView,
} from '../../../packages/contracts/src/index';
import type {
  MaterialCatalogInput,
  MaterialShotFrameInput,
} from '../../../packages/domain/src/material-planner';

/*
 * WS-M09B fixtures: a project's materials as the plain views the Studio already reads, built in
 * code so each catalog variant is one small change to the complete one.
 */

export const PROJECT_ID = 'project_m09b';
export const CONTINUITY_SCRIPT = readFileSync(
  path.join(process.cwd(), 'tests/fixtures/m09b/script-continuity.v2.json'),
  'utf8',
);
export const sha = (seed: string) => createHash('sha256').update(seed).digest('hex');
const at = '2026-10-31T00:00:00.000Z';

export function character(
  id: string,
  name: string,
  canonicalReferenceId: string,
  lookReferenceIds: string[] = [],
  lookAssetIds: string[] = [],
): StudioCharacterView {
  return {
    contractVersion: 1,
    id,
    projectId: PROJECT_ID,
    name,
    invariantTraits: '',
    canonicalReferenceId,
    lookReferenceIds,
    lookAssetIds,
    projectCount: 1,
    revision: 1,
    createdAt: at,
    updatedAt: at,
  };
}

export function reference(id: string, revision = 1): KocReferenceView {
  return {
    id,
    contractVersion: 1,
    projectId: PROJECT_ID,
    profileId: 'koc_profile_m09b',
    label: id,
    kind: 'image',
    assetSha256: sha(id),
    mimeType: 'image/png',
    sizeBytes: 1024,
    orchestratorVisibility: 'visible',
    notes: '',
    revision,
    archived: false,
    createdAt: at,
    updatedAt: at,
  };
}

/** An upload: the library row a reference's bytes live in (`external_managed_assets`). */
export function upload(
  referenceId: string,
  label: string,
  kind: StudioProjectLibraryAssetView['kind'],
  mimeType = 'image/png',
): StudioProjectLibraryAssetView {
  const assetId = referenceId.replace(/^koc_reference_/u, 'external_');
  return {
    contractVersion: 1,
    projectId: PROJECT_ID,
    assetId,
    referenceId,
    sha256: sha(referenceId),
    mimeType,
    mediaType: mimeType.startsWith('video/') ? 'video' : 'image',
    sizeBytes: 1024,
    source: 'uploaded',
    provenance: { origin: 'uploaded' },
    label,
    kind,
    createdAt: at,
    resourceUri: `echoo://assets/${assetId}`,
    generatedFor: null,
    usages: [],
  };
}

/** A generated row, as migration 027 files every usable generation. */
export function generated(assetId: string, label: string): StudioProjectLibraryAssetView {
  return {
    contractVersion: 1,
    projectId: PROJECT_ID,
    assetId,
    referenceId: null,
    sha256: sha(assetId),
    mimeType: 'image/png',
    mediaType: 'image',
    sizeBytes: 2048,
    source: 'generated',
    provenance: { origin: 'generated', providerId: 'google_flow', model: 'Nano Banana' },
    label,
    kind: 'generated',
    createdAt: at,
    resourceUri: `echoo://assets/${assetId}`,
    generatedFor: null,
    usages: [],
  };
}

export const HOA = 'studio_character_hoa';
export const MINH = 'studio_character_minh';

export function completeCatalog(sidecar: DirectorBlueprintSidecarV1): MaterialCatalogInput {
  const references = [
    'koc_reference_hoa_canonical',
    'koc_reference_hoa_aodai',
    'koc_reference_minh_canonical',
    'koc_reference_minh_shirt',
    'koc_reference_cafe',
    'koc_reference_cup',
    'koc_reference_style',
  ].map((id) => reference(id));
  return {
    projectId: PROJECT_ID,
    libraryComplete: true,
    characters: CAST,
    references,
    library: [
      upload('koc_reference_hoa_canonical', 'Tiểu Hoa', 'character'),
      upload('koc_reference_hoa_aodai', 'Áo dài trắng.png', 'character'),
      generated('asset_hoa_jacket', 'Áo khoác đỏ'),
      upload('koc_reference_minh_canonical', 'Minh', 'character'),
      upload('koc_reference_minh_shirt', 'Áo sơ mi xanh', 'character'),
      upload('koc_reference_cafe', 'Quán cà phê.png', 'location'),
      upload('koc_reference_cup', 'Ly cà phê', 'product'),
      upload('koc_reference_style', 'Tông màu ấm', 'product'),
      generated('asset_beach_1', 'Bờ biển'),
      generated('asset_beach_2', 'Bờ biển'),
      generated('asset_unrelated', 'Generated · Nano Banana'),
    ],
    shotFrames: frames(sidecar),
  };
}

/** Scene 1 shot 1: a frame a person chose; scene 1 shot 2: a frame generation adopted. */
export function frames(sidecar: DirectorBlueprintSidecarV1): MaterialShotFrameInput[] {
  const scene = sidecar.scenes[0];
  const [first, second] = scene?.shots ?? [];
  const frame = (shotSpecId: string, assetId: string, chosenBy: 'person' | 'generation') => ({
    shotSpecId,
    assetId,
    sha256: sha(assetId),
    mimeType: 'image/png',
    sizeBytes: 4096,
    chosenBy,
  });
  return [
    ...(first ? [frame(first.shotSpecId, 'asset_frame_s1_1', 'person' as const)] : []),
    ...(second ? [frame(second.shotSpecId, 'asset_frame_s1_2', 'generation' as const)] : []),
  ];
}

const without = (input: MaterialCatalogInput, ...assetIds: string[]): MaterialCatalogInput => ({
  ...input,
  library: input.library.filter((row) => !assetIds.includes(row.assetId)),
});

/** The 100-row page: the café location and Minh's canonical row fell off it. */
export const truncatedCatalog = (sidecar: DirectorBlueprintSidecarV1): MaterialCatalogInput => ({
  ...without(completeCatalog(sidecar), 'external_cafe', 'external_minh_canonical'),
  libraryComplete: false,
});

/** Only `Generated · …`-style rows carry the labels: candidates, never person selection. */
export function generatedOnlyCatalog(sidecar: DirectorBlueprintSidecarV1): MaterialCatalogInput {
  const base = without(completeCatalog(sidecar), 'external_cafe', 'external_cup', 'external_style');
  return {
    ...base,
    library: [
      ...base.library,
      generated('asset_cafe_gen', 'Quán cà phê'),
      generated('asset_cup_gen', 'Ly cà phê'),
      generated('asset_style_gen', 'Tông màu ấm'),
    ],
  };
}

/** Two uploads whose labels normalize the same way. */
export function ambiguousCatalog(sidecar: DirectorBlueprintSidecarV1): MaterialCatalogInput {
  const base = completeCatalog(sidecar);
  return {
    ...base,
    references: [...base.references, reference('koc_reference_cafe_two')],
    library: [...base.library, upload('koc_reference_cafe_two', 'quan ca phe', 'location')],
  };
}

/** Tiểu Hoa's canonical reference has no library row, on a complete list. */
export const identityUnlinkedCatalog = (sidecar: DirectorBlueprintSidecarV1) =>
  without(completeCatalog(sidecar), 'external_hoa_canonical');

const capability = (
  mediaType: 'image' | 'video',
  models: string[],
  referenceMediaInputs?: Array<{ mediaType: 'image' | 'video'; maxCount: number }>,
  allowsMixedReferenceMedia?: boolean,
): ProviderCapabilityView['capabilities'][number] => ({
  mediaType,
  aspectRatios: ['9:16'],
  durations: mediaType === 'video' ? ['8s'] : [],
  resolutions: mediaType === 'video' ? ['720p'] : [],
  models,
  batchCounts: [1],
  spendsMoney: true,
  referenceInputs: ['local_managed_asset', 'managed_asset'],
  ...(referenceMediaInputs
    ? {
        referenceMediaInputs: referenceMediaInputs.map((input) => ({
          ...input,
          role: 'reference' as const,
        })),
      }
    : {}),
  ...(allowsMixedReferenceMedia === undefined ? {} : { allowsMixedReferenceMedia }),
});

export const PROVIDER: ProviderCapabilityView = {
  contractVersion: 1,
  id: 'google_flow',
  displayName: 'Google Flow',
  kind: 'browser_rpa',
  supported: true,
  capabilities: [
    capability('video', ['Omni Small'], [{ mediaType: 'image', maxCount: 3 }]),
    capability(
      'video',
      ['Omni Wide'],
      [
        { mediaType: 'image', maxCount: 10 },
        { mediaType: 'video', maxCount: 2 },
      ],
      true,
    ),
    capability('video', ['Omni Unknown']),
  ],
  costModel: { kind: 'subscription_credit', unit: 'credit', billable: true },
  readiness: { state: 'unknown', reason: 'not_checked', checkedAt: null },
};

export const CAST = [
  character(
    HOA,
    'Tiểu Hoa',
    'koc_reference_hoa_canonical',
    ['koc_reference_hoa_aodai'],
    ['asset_hoa_jacket'],
  ),
  character(MINH, 'Minh', 'koc_reference_minh_canonical', ['koc_reference_minh_shirt']),
];

/** The WS-M09A sidecar of a script, read with M06's own suggestions for `characters`. */
export function sidecarOf(
  sourceText: string = CONTINUITY_SCRIPT,
  characters: readonly StudioCharacterView[] = [],
): DirectorBlueprintSidecarV1 {
  return directorIntake(sourceText, { characters, providers: [PROVIDER], existingSceneCount: 0 })
    .sidecar;
}

/** The continuity script with one shot's `director` object replaced. */
export function withShotDirector(
  scene: number,
  shot: number,
  director: Record<string, unknown>,
): string {
  const value = JSON.parse(CONTINUITY_SCRIPT) as {
    scenes: Array<{ shots: Array<Record<string, unknown>> }>;
  };
  const target = value.scenes[scene - 1]?.shots[shot - 1];
  if (target) target.director = director;
  return JSON.stringify(value);
}
