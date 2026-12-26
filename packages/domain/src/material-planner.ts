import type {
  DirectorBlueprintSidecarV1,
  SceneSpecV1,
  ShotSpecV1,
} from '../../contracts/src/director-blueprint';
import type { KocReferenceView } from '../../contracts/src/index';
import { normalizeLibraryName } from '../../contracts/src/library-name';
import {
  MATERIAL_ASSET_ROLE_SLOT,
  MATERIAL_MAX_MANIFEST_ENTRIES,
  MATERIAL_MAX_MANIFESTS,
  MATERIAL_MAX_PLAN_BYTES,
  MATERIAL_PAID_ACTIONS,
  MATERIAL_REQUIREMENT_ASSET_ROLE,
  MATERIAL_REQUIREMENT_KINDS,
  MATERIAL_SLOT_ROLES,
  MaterialEngineError,
  materialCatalogV1Schema,
  materialManifestV1Schema,
  materialPlanV1Schema,
  materialSlotFitV1Schema,
  type MaterialCatalogEntryV1,
  type MaterialCatalogOrigin,
  type MaterialCatalogV1,
  type MaterialEngineReason,
  type MaterialFindingV1,
  type MaterialManifestEntryV1,
  type MaterialManifestV1,
  type MaterialMatchV1,
  type MaterialPlanAction,
  type MaterialPlanItemV1,
  type MaterialPlanV1,
  type MaterialRequirementKind,
  type MaterialRequirementV1,
  type MaterialSlotFitV1,
} from '../../contracts/src/material-manifest';
import type { ProductionAssetRefV1 } from '../../contracts/src/production-boundary';
import {
  providerReferenceCapabilityMatch,
  type ProviderCapabilityView,
  type StudioCharacterView,
  type StudioProjectLibraryAssetView,
} from '../../contracts/src/studio';
import { isShotSpecUsable } from './director-linter';
import { canonicalEditorJson, editorSha256 } from './editor-canonical';
import { deriveContinuity, type ContinuityShotInput } from './material-consistency';
import { validateProductionAssetRef } from './production-boundary';

/*
 * WS-M09B Slice 1 Material Engine planner. Pure and in memory: it reads a validated WS-M09A
 * sidecar and a caller-supplied catalog of project materials, and returns requirements, matches,
 * a plan and one manifest per usable shot spec. It reads no store, calls no provider or supplier,
 * writes no draft and generates nothing: every paid step is a plan item that needs its own Rule 12
 * approval later (PO Q-B3). Matching is exact (`normalizeLibraryName`), never fuzzy (D-196/D-197).
 */

function refuse(reason: MaterialEngineReason, ...ids: string[]): never {
  throw new MaterialEngineError([{ reason, ids }]);
}
const detach = <T>(value: T): T => JSON.parse(canonicalEditorJson(value)) as T;
const withoutKey = (value: object, key: string) =>
  Object.fromEntries(Object.entries(value).filter(([k]) => k !== key));
const shortId = (prefix: string, value: unknown) => `${prefix}_${editorSha256(value).slice(0, 32)}`;
const key = (value: string) => normalizeLibraryName(value);
const byString = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const sortedUnique = (values: Iterable<string>) => [...new Set(values)].sort(byString);

const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/u;
const SHA256 = /^[a-f0-9]{64}$/u;
const IMAGE_MIME = new Set(['image/png', 'image/jpeg', 'image/webp']);
const VIDEO_MIME = new Set(['video/mp4', 'video/webm']);

/* ---------------------------------------------------------------------------------------------
 * Catalog: the project's materials as plain views, normalized once. The caller states whether the
 * library list is complete; the 100-row `studioProjectLibraryList` page is not.
 * ------------------------------------------------------------------------------------------- */

/** A frame a shot already has (D-195 §8), with the bytes identity the scene view does not carry. */
export type MaterialShotFrameInput = {
  shotSpecId: string;
  assetId: string;
  sha256: string;
  mimeType: string;
  sizeBytes: number;
  chosenBy: 'person' | 'generation';
};
export type MaterialCatalogInput = {
  projectId: string;
  libraryComplete: boolean;
  characters: readonly StudioCharacterView[];
  library: readonly StudioProjectLibraryAssetView[];
  references: readonly KocReferenceView[];
  shotFrames?: readonly MaterialShotFrameInput[];
};

type Exclusion = MaterialCatalogV1['excluded'][number]['reason'];
type AssetFacts = { assetId: string; sha256: string; mimeType: string; sizeBytes: number };

function assetProblem(asset: AssetFacts): Exclusion | null {
  if (!SAFE_ID.test(asset.assetId) || !SHA256.test(asset.sha256)) return 'id_unsafe';
  if (!Number.isSafeInteger(asset.sizeBytes) || asset.sizeBytes < 1) return 'id_unsafe';
  if (!IMAGE_MIME.has(asset.mimeType) && !VIDEO_MIME.has(asset.mimeType))
    return 'media_unsupported';
  return null;
}

export function buildMaterialCatalog(input: MaterialCatalogInput): MaterialCatalogV1 {
  if (!SAFE_ID.test(input.projectId)) refuse('PROJECT_INVALID');
  const excluded = new Map<string, number>();
  const exclude = (origin: MaterialCatalogOrigin, reason: Exclusion) =>
    excluded.set(`${origin}\u0000${reason}`, (excluded.get(`${origin}\u0000${reason}`) ?? 0) + 1);
  const entries = new Map<string, MaterialCatalogEntryV1>();
  const add = (
    origin: MaterialCatalogOrigin,
    facts: AssetFacts,
    rest: Omit<MaterialCatalogEntryV1, 'catalogEntryId' | 'origin' | 'asset' | 'mediaType'>,
  ): string | null => {
    const problem = assetProblem(facts);
    if (problem) {
      exclude(origin, problem);
      return null;
    }
    const asset = {
      assetId: facts.assetId,
      sha256: facts.sha256,
      mimeType: facts.mimeType as MaterialCatalogEntryV1['asset']['mimeType'],
      sizeBytes: facts.sizeBytes,
    };
    const catalogEntryId = shortId('mce', {
      origin,
      assetId: asset.assetId,
      sha256: asset.sha256,
      characterId: rest.characterId,
      forShotSpecId: rest.forShotSpecId,
    });
    entries.set(catalogEntryId, {
      catalogEntryId,
      origin,
      asset,
      mediaType: IMAGE_MIME.has(asset.mimeType) ? 'image' : 'video',
      ...rest,
    });
    return catalogEntryId;
  };

  const library = input.library.filter((row) => {
    if (row.projectId === input.projectId) return true;
    exclude(row.source === 'uploaded' ? 'library_upload' : 'library_generated', 'other_project');
    return false;
  });
  const references = new Map(
    input.references
      .filter((reference) => reference.projectId === input.projectId)
      .map((reference) => [reference.id, reference]),
  );
  const consumed = new Set<string>();
  type Placed = { ok: true; entryId: string } | { ok: false; reason: Exclusion | 'not_in_library' };
  /** A reference becomes bytes only through its library row (the reference view has no asset id). */
  const placeReference = (
    referenceId: string,
    origin: MaterialCatalogOrigin,
    characterId: string | null,
  ): Placed => {
    const reference = references.get(referenceId);
    if (!reference || !SAFE_ID.test(referenceId)) return { ok: false, reason: 'reference_missing' };
    if (reference.archived) return { ok: false, reason: 'reference_archived' };
    const row = library.find((item) => item.referenceId === referenceId);
    if (!row) return { ok: false, reason: 'not_in_library' };
    if (row.sha256 !== reference.assetSha256)
      return { ok: false, reason: 'reference_identity_mismatch' };
    const entryId = add(origin, row, {
      eligibility: 'user_selected',
      characterId,
      libraryKind: row.kind,
      label: row.label,
      labelKey: key(row.label),
      forShotSpecId: null,
      binding: { kind: 'local_managed_asset', referenceId, referenceRevision: reference.revision },
    });
    if (!entryId) return { ok: false, reason: assetProblem(row) ?? 'id_unsafe' };
    consumed.add(row.assetId);
    return { ok: true, entryId };
  };

  const characters: MaterialCatalogV1['characters'] = [];
  for (const character of input.characters) {
    if (character.projectId !== input.projectId) continue;
    if (!SAFE_ID.test(character.id)) {
      exclude('character_canonical', 'id_unsafe');
      continue;
    }
    const canonical = placeReference(
      character.canonicalReferenceId,
      'character_canonical',
      character.id,
    );
    if (!canonical.ok && canonical.reason !== 'not_in_library')
      exclude('character_canonical', canonical.reason);
    const lookEntryIds: string[] = [];
    let unplacedLookCount = 0;
    for (const referenceId of character.lookReferenceIds) {
      const look = placeReference(referenceId, 'character_look_reference', character.id);
      if (look.ok) lookEntryIds.push(look.entryId);
      else unplacedLookCount += 1;
    }
    for (const assetId of character.lookAssetIds ?? []) {
      const row = library.find((item) => item.assetId === assetId && item.referenceId === null);
      const entryId = row
        ? add('character_look_asset', row, {
            eligibility: 'user_selected',
            characterId: character.id,
            libraryKind: row.kind,
            label: row.label,
            labelKey: key(row.label),
            forShotSpecId: null,
            binding: { kind: 'managed_asset' },
          })
        : null;
      if (row && entryId) consumed.add(row.assetId);
      if (entryId) lookEntryIds.push(entryId);
      else unplacedLookCount += 1;
    }
    characters.push({
      characterId: character.id,
      nameKey: key(character.name),
      state: canonical.ok
        ? 'resolved'
        : canonical.reason === 'reference_missing'
          ? 'canonical_reference_missing'
          : canonical.reason === 'reference_archived'
            ? 'canonical_reference_archived'
            : 'canonical_not_in_library',
      canonicalEntryId: canonical.ok ? canonical.entryId : null,
      lookEntryIds: sortedUnique(lookEntryIds),
      unplacedLookCount,
    });
  }

  for (const row of library) {
    if (consumed.has(row.assetId)) continue;
    if (row.source === 'uploaded' && row.referenceId !== null) {
      // An upload is person-selection evidence (PO Q-B1): bound exactly as the Studio picker does.
      const placed = placeReference(row.referenceId, 'library_upload', null);
      if (!placed.ok)
        exclude(
          'library_upload',
          placed.reason === 'not_in_library' ? 'reference_missing' : placed.reason,
        );
      continue;
    }
    // Every usable generation is filed here automatically (migration 027): a candidate, never approval.
    add('library_generated', row, {
      eligibility: 'candidate_only',
      characterId: null,
      libraryKind: row.kind,
      label: row.label,
      labelKey: key(row.label),
      forShotSpecId: null,
      binding: { kind: 'managed_asset' },
    });
  }

  for (const frame of input.shotFrames ?? []) {
    if (!SAFE_ID.test(frame.shotSpecId)) {
      exclude('shot_frame', 'id_unsafe');
      continue;
    }
    add('shot_frame', frame, {
      eligibility: frame.chosenBy === 'person' ? 'user_selected' : 'candidate_only',
      characterId: null,
      libraryKind: null,
      label: '',
      labelKey: '',
      forShotSpecId: frame.shotSpecId,
      binding: { kind: 'managed_asset' },
    });
  }

  const body: Omit<MaterialCatalogV1, 'catalogDigest'> = {
    schemaVersion: 1,
    projectId: input.projectId,
    libraryComplete: input.libraryComplete,
    characters: characters.sort((a, b) => byString(a.characterId, b.characterId)),
    entries: [...entries.values()].sort((a, b) => byString(a.catalogEntryId, b.catalogEntryId)),
    excluded: [...excluded]
      .map(([k, count]) => {
        const [origin, reason] = k.split('\u0000') as [MaterialCatalogOrigin, Exclusion];
        return { origin, reason, count };
      })
      .sort((a, b) => byString(`${a.origin}:${a.reason}`, `${b.origin}:${b.reason}`)),
  };
  return validateMaterialCatalog({ ...body, catalogDigest: editorSha256(body) });
}

export const computeCatalogDigest = (catalog: MaterialCatalogV1) =>
  editorSha256(withoutKey(catalog, 'catalogDigest'));

export function validateMaterialCatalog(value: unknown): MaterialCatalogV1 {
  const catalog = parse(materialCatalogV1Schema, value);
  if (computeCatalogDigest(catalog) !== catalog.catalogDigest) refuse('DIGEST_MISMATCH', 'catalog');
  return catalog;
}

/* ---------------------------------------------------------------------------------------------
 * Requirements: what each usable shot needs. Never an asset id or a hash.
 * ------------------------------------------------------------------------------------------- */

const KIND_ORDER = new Map(MATERIAL_REQUIREMENT_KINDS.map((kind, index) => [kind, index]));

function finding(
  code: MaterialFindingV1['code'],
  severity: MaterialFindingV1['severity'],
  parts: Partial<Pick<MaterialFindingV1, 'shotSpecIds' | 'requirementIds' | 'facts'>> = {},
): MaterialFindingV1 {
  return {
    code,
    severity,
    shotSpecIds: parts.shotSpecIds ?? [],
    requirementIds: parts.requirementIds ?? [],
    catalogEntryIds: [],
    continuityGroupId: null,
    facts: parts.facts ?? {},
  };
}

export function deriveMaterialRequirements(sidecar: DirectorBlueprintSidecarV1): {
  requirements: MaterialRequirementV1[];
  usableShots: Array<{ scene: SceneSpecV1; shot: ShotSpecV1 }>;
  findings: MaterialFindingV1[];
} {
  const requirements: MaterialRequirementV1[] = [];
  const usableShots: Array<{ scene: SceneSpecV1; shot: ShotSpecV1 }> = [];
  const findings: MaterialFindingV1[] = [];
  for (const scene of sidecar.scenes)
    for (const shot of scene.shots) {
      if (!isShotSpecUsable(sidecar.findings, shot.shotSpecId)) {
        findings.push(finding('SHOT_SPEC_UNUSABLE', 'ERROR', { shotSpecIds: [shot.shotSpecId] }));
        continue;
      }
      usableShots.push({ scene, shot });
      const own: MaterialRequirementV1[] = [];
      const ownerKeys = sortedUnique(shot.needs.characters.map(key).filter(Boolean));
      const push = (
        kind: MaterialRequirementKind,
        label: string,
        source: MaterialRequirementV1['source'],
        necessity: MaterialRequirementV1['necessity'],
        continuityScope: MaterialRequirementV1['continuityScope'],
      ) => {
        const subjectKey = kind === 'start_keyframe' ? 'start_keyframe' : key(label);
        if (!subjectKey || own.some((r) => r.kind === kind && r.subjectKey === subjectKey)) return;
        const body = {
          requirementId: shortId('mrq', {
            shotSpecId: shot.shotSpecId,
            shotSpecRevision: shot.shotSpecRevision,
            kind,
            subjectKey,
          }),
          shotSpecId: shot.shotSpecId,
          shotSpecRevision: shot.shotSpecRevision,
          shotSpecDigest: shot.shotSpecDigest,
          sceneOrder: shot.sceneOrder,
          shotOrder: shot.shotOrder,
          kind,
          subjectLabel: label.trim(),
          subjectKey,
          ownerKeys: kind === 'character_wardrobe' ? ownerKeys : [],
          necessity,
          continuityScope,
          source,
        };
        own.push({ ...body, requirementDigest: editorSha256(body) });
      };
      if (sidecar.content.mediaType === 'video')
        push('start_keyframe', '', 'content.mediaType', 'required', 'shot');
      for (const name of shot.needs.characters)
        push('character_identity', name, 'needs.characters', 'required', 'content');
      for (const item of shot.needs.wardrobe)
        push('character_wardrobe', item, 'needs.wardrobe', 'preferred', 'scene');
      for (const item of shot.needs.locations)
        push('location', item, 'needs.locations', 'preferred', 'scene');
      for (const item of shot.needs.props) push('prop', item, 'needs.props', 'preferred', 'scene');
      // `style` and `other` never reach M09A `needs` (discovery §3.1); read them from the scene.
      for (const requirement of scene.referenceRequirements)
        if (requirement.type === 'style')
          push('style', requirement.label, 'scene.referenceRequirements', 'preferred', 'content');
        else if (requirement.type === 'other')
          push('other', requirement.label, 'scene.referenceRequirements', 'preferred', 'shot');
      own.sort(
        (a, b) =>
          (KIND_ORDER.get(a.kind) ?? 0) - (KIND_ORDER.get(b.kind) ?? 0) ||
          byString(a.subjectKey, b.subjectKey),
      );
      requirements.push(...own);
    }
  return { requirements, usableShots, findings };
}

/* ---------------------------------------------------------------------------------------------
 * Matching: exact, deterministic, and honest about what the catalog cannot tell.
 * ------------------------------------------------------------------------------------------- */

const LIBRARY_KINDS: Partial<Record<MaterialRequirementKind, readonly string[]>> = {
  location: ['location', 'generated'],
  prop: ['product', 'generated'],
  style: ['character', 'product', 'location', 'generated'],
};

type MatchContext = {
  catalog: MaterialCatalogV1;
  entries: Map<string, MaterialCatalogEntryV1>;
  sceneOf: Map<string, SceneSpecV1>;
};

/** A name to characters: M06's own unique suggestion first, then exact name equality. */
function resolveCharacters(
  name: string,
  scene: SceneSpecV1 | undefined,
  catalog: MaterialCatalogV1,
): { ids: string[]; evidence: MaterialMatchV1['evidence'] } {
  const nameKey = key(name);
  const suggestion = scene?.characterSuggestions.find(
    (s) => s.state === 'unique_match' && s.characterId !== null && key(s.hint) === nameKey,
  );
  if (suggestion && catalog.characters.some((c) => c.characterId === suggestion.characterId))
    return { ids: [suggestion.characterId as string], evidence: 'm06_unique_match' };
  const ids = catalog.characters.filter((c) => c.nameKey === nameKey).map((c) => c.characterId);
  return { ids: ids.sort(byString), evidence: ids.length > 0 ? 'exact_character_name' : 'none' };
}

function classify(
  hits: readonly MaterialCatalogEntryV1[],
  evidence: MaterialMatchV1['evidence'],
  characterIds: string[],
  incomplete: boolean,
): Omit<MaterialMatchV1, 'requirementId'> {
  const images = hits.filter((hit) => hit.mediaType === 'image');
  const selected = images.filter((hit) => hit.eligibility !== 'candidate_only');
  const base = {
    evidence: hits.length > 0 ? evidence : ('none' as const),
    characterIds,
    candidateEntryIds: sortedUnique(hits.map((hit) => hit.catalogEntryId)),
    selectedEntryId: null,
    selectedEligibility: null,
    selectedOrigin: null,
  };
  if (selected.length === 1) {
    const [hit] = selected as [MaterialCatalogEntryV1];
    return {
      ...base,
      state: 'matched',
      selectedEntryId: hit.catalogEntryId,
      selectedEligibility: hit.eligibility,
      selectedOrigin: hit.origin,
    };
  }
  if (selected.length > 1) return { ...base, state: 'ambiguous' };
  if (images.length > 0) return { ...base, state: 'candidate_only' };
  if (hits.length > 0) return { ...base, state: 'media_unsupported' };
  return { ...base, state: incomplete ? 'catalog_incomplete' : 'missing' };
}

function matchRequirement(
  requirement: MaterialRequirementV1,
  context: MatchContext,
): MaterialMatchV1 {
  const { catalog, entries } = context;
  const scene = context.sceneOf.get(requirement.shotSpecId);
  const entry = (id: string | null) => (id ? entries.get(id) : undefined);
  const result = (match: Omit<MaterialMatchV1, 'requirementId'>): MaterialMatchV1 => ({
    requirementId: requirement.requirementId,
    ...match,
  });
  const none = {
    evidence: 'none' as const,
    characterIds: [],
    candidateEntryIds: [],
    selectedEntryId: null,
    selectedEligibility: null,
    selectedOrigin: null,
  };
  switch (requirement.kind) {
    case 'other':
    case 'end_keyframe':
      return result({ ...none, state: 'no_role' });
    case 'character_identity': {
      const { ids, evidence } = resolveCharacters(requirement.subjectLabel, scene, catalog);
      const characters = catalog.characters.filter((c) => ids.includes(c.characterId));
      const canonical = characters.flatMap((c) =>
        c.canonicalEntryId ? [entry(c.canonicalEntryId)].filter((e) => e !== undefined) : [],
      );
      if (characters.length === 0) return result({ ...none, state: 'missing' });
      if (characters.length > 1)
        return result({
          ...none,
          state: 'ambiguous',
          evidence,
          characterIds: ids,
          candidateEntryIds: sortedUnique(canonical.map((e) => e.catalogEntryId)),
        });
      const [character] = characters as [MaterialCatalogV1['characters'][number]];
      if (character.state === 'resolved' && canonical[0])
        return result(classify(canonical, evidence, ids, false));
      // The canonical reference may simply be off the library page: never call that missing.
      const offPage = character.state === 'canonical_not_in_library' && !catalog.libraryComplete;
      return result({
        ...none,
        evidence,
        characterIds: ids,
        state: offPage ? 'catalog_incomplete' : 'identity_unresolvable',
      });
    }
    case 'character_wardrobe': {
      // PO Q-B2: only the looks of the characters named in this shot, never anyone else's.
      const owners = catalog.characters.filter((c) =>
        requirement.ownerKeys.some((ownerKey) => {
          const resolved = resolveCharacters(ownerKey, scene, catalog).ids;
          return resolved.length === 1 && resolved[0] === c.characterId;
        }),
      );
      const ownerIds = owners.map((c) => c.characterId).sort(byString);
      if (owners.length === 0) return result({ ...none, state: 'missing' });
      const looks = owners.flatMap((c) => c.lookEntryIds.map(entry).filter((e) => e !== undefined));
      const hits = looks.filter((look) => look.labelKey === requirement.subjectKey);
      const incomplete =
        !catalog.libraryComplete && owners.some((owner) => owner.unplacedLookCount > 0);
      return result(classify(hits, 'exact_library_label', ownerIds, incomplete));
    }
    case 'start_keyframe': {
      const frames = catalog.entries.filter(
        (e) => e.origin === 'shot_frame' && e.forShotSpecId === requirement.shotSpecId,
      );
      return result(classify(frames, 'shot_frame', [], false));
    }
    default: {
      const kinds = LIBRARY_KINDS[requirement.kind] ?? [];
      const hits = catalog.entries.filter(
        (e) =>
          (e.origin === 'library_upload' || e.origin === 'library_generated') &&
          e.libraryKind !== null &&
          kinds.includes(e.libraryKind) &&
          e.labelKey === requirement.subjectKey,
      );
      return result(classify(hits, 'exact_library_label', [], !catalog.libraryComplete));
    }
  }
}

/* ---------------------------------------------------------------------------------------------
 * Plan: free person actions first; a paid step only as the alternative to a free one, only for
 * material that is truly missing from a complete catalog, and never executed (PO Q-B1, Q-B3).
 * ------------------------------------------------------------------------------------------- */

type ItemDraft = {
  action: MaterialPlanAction;
  groupKey: string;
  requirement: MaterialRequirementV1;
  proposedAssetRole: MaterialPlanItemV1['proposedAssetRole'];
  dependsOnRequirements: string[];
};

function freeAction(
  requirement: MaterialRequirementV1,
  match: MaterialMatchV1,
): MaterialPlanAction | null {
  switch (match.state) {
    case 'ambiguous':
      // PO Q-B2: several looks of the shot's characters → the person picks one.
      return requirement.kind === 'character_wardrobe'
        ? 'person_select_existing'
        : 'person_resolve_ambiguity';
    case 'candidate_only':
      return requirement.kind === 'start_keyframe'
        ? 'person_confirm_start_frame'
        : 'person_select_existing';
    case 'catalog_incomplete':
    case 'identity_unresolvable':
      return 'person_select_existing';
    case 'missing':
      return requirement.kind === 'start_keyframe' ||
        (requirement.kind === 'character_wardrobe' && match.characterIds.length === 0)
        ? 'person_select_existing'
        : 'person_upload';
    default:
      return null;
  }
}

function paidAction(
  requirement: MaterialRequirementV1,
  match: MaterialMatchV1,
): MaterialPlanAction | null {
  if (match.state !== 'missing') return null;
  switch (requirement.kind) {
    case 'start_keyframe':
      return 'generate_start_keyframe';
    case 'character_wardrobe':
      // A variant needs its master: with no named owner there is nothing to vary.
      return match.characterIds.length > 0 ? 'generate_variant' : null;
    case 'character_identity':
    case 'location':
    case 'prop':
    case 'style':
      return 'generate_master';
    default:
      return null;
  }
}

function planItems(
  requirements: readonly MaterialRequirementV1[],
  matches: ReadonlyMap<string, MaterialMatchV1>,
): MaterialPlanItemV1[] {
  const drafts: ItemDraft[] = [];
  for (const requirement of requirements) {
    const match = matches.get(requirement.requirementId) as MaterialMatchV1;
    const free = freeAction(requirement, match);
    if (!free) continue;
    const groupKey =
      requirement.kind === 'start_keyframe'
        ? requirement.shotSpecId
        : requirement.kind === 'character_wardrobe'
          ? `${requirement.subjectKey}\u0000${match.characterIds.join('+')}`
          : requirement.subjectKey;
    const role = MATERIAL_REQUIREMENT_ASSET_ROLE[requirement.kind];
    const unmatched = (kinds: MaterialRequirementKind[], subjects?: readonly string[]) =>
      requirements
        .filter(
          (other) =>
            other.shotSpecId === requirement.shotSpecId &&
            kinds.includes(other.kind) &&
            (subjects === undefined || subjects.includes(other.subjectKey)) &&
            matches.get(other.requirementId)?.state !== 'matched',
        )
        .map((other) => other.requirementId);
    drafts.push({
      action: free,
      groupKey,
      requirement,
      proposedAssetRole: role,
      dependsOnRequirements: [],
    });
    const paid = paidAction(requirement, match);
    if (paid)
      drafts.push({
        action: paid,
        groupKey,
        requirement,
        proposedAssetRole: role,
        // The master comes first: a variant waits on its owner's identity, a keyframe on the
        // shot's identity and location material, whichever free path supplies them.
        dependsOnRequirements:
          paid === 'generate_variant'
            ? unmatched(['character_identity'], requirement.ownerKeys)
            : paid === 'generate_start_keyframe'
              ? unmatched(['character_identity', 'location'])
              : [],
      });
  }
  const itemId = (action: MaterialPlanAction, draft: ItemDraft) =>
    shortId('mpi', { action, kind: draft.requirement.kind, groupKey: draft.groupKey });
  const freeOf = (draft: ItemDraft) => {
    const free = freeAction(
      draft.requirement,
      matches.get(draft.requirement.requirementId) as MaterialMatchV1,
    ) as MaterialPlanAction;
    return itemId(free, draft);
  };
  const freeItemByRequirement = new Map<string, string>();
  for (const draft of drafts)
    if (!(MATERIAL_PAID_ACTIONS as readonly string[]).includes(draft.action))
      freeItemByRequirement.set(draft.requirement.requirementId, itemId(draft.action, draft));

  const order = new Map(requirements.map((r, index) => [r.requirementId, index]));
  const grouped = new Map<string, { first: number; drafts: ItemDraft[] }>();
  for (const draft of drafts) {
    const id = itemId(draft.action, draft);
    const group = grouped.get(id) ?? {
      first: order.get(draft.requirement.requirementId) ?? 0,
      drafts: [],
    };
    group.drafts.push(draft);
    grouped.set(id, group);
  }
  return [...grouped]
    .map(([planItemId, { first, drafts: members }]) => {
      const [head] = members as [ItemDraft];
      const paid = (MATERIAL_PAID_ACTIONS as readonly string[]).includes(head.action);
      const dependsOn = sortedUnique(
        members.flatMap((m) =>
          m.dependsOnRequirements.flatMap((id) => freeItemByRequirement.get(id) ?? []),
        ),
      ).filter((id) => id !== planItemId);
      const item: MaterialPlanItemV1 = {
        planItemId,
        action: head.action,
        requirementIds: sortedUnique(members.map((m) => m.requirement.requirementId)),
        shotSpecIds: sortedUnique(members.map((m) => m.requirement.shotSpecId)),
        proposedAssetRole: head.proposedAssetRole,
        dependsOn,
        alternativeTo: paid ? freeOf(head) : null,
        paid,
        approval: paid ? 'rule12_individual' : 'none',
        capabilityKnown: head.action !== 'generate_end_keyframe',
        executionBoundary: 'm09b_plan_only',
      };
      return { first, paid, item };
    })
    .sort((a, b) => a.first - b.first || Number(a.paid) - Number(b.paid))
    .map(({ item }) => item);
}

/* ---------------------------------------------------------------------------------------------
 * Manifests: one per usable shot spec, the matched material as D-227 asset references.
 * ------------------------------------------------------------------------------------------- */

const SLOT_ORDER = new Map(MATERIAL_SLOT_ROLES.map((role, index) => [role, index]));

type EntryDraft = Omit<MaterialManifestEntryV1, 'lock' | 'continuityGroupId' | 'rank'> & {
  kind: MaterialRequirementKind;
  characterIds: string[];
  subjectKey: string;
};

function assetRef(
  entry: MaterialCatalogEntryV1,
  kind: MaterialRequirementKind,
): ProductionAssetRefV1 {
  const role = MATERIAL_REQUIREMENT_ASSET_ROLE[kind];
  try {
    return validateProductionAssetRef({
      schemaVersion: 1,
      assetId: entry.asset.assetId,
      sha256: entry.asset.sha256,
      assetRole: role,
      mimeType: entry.asset.mimeType,
      sizeBytes: entry.asset.sizeBytes,
      probeDigest: null,
    });
  } catch {
    return refuse('ASSET_REF_INVALID', entry.catalogEntryId);
  }
}

export type MaterialPlanResult = { plan: MaterialPlanV1; manifests: MaterialManifestV1[] };

/** The whole pass: requirements → matches → plan → manifests, with continuity across shots. */
export function planMaterials(
  sidecar: DirectorBlueprintSidecarV1,
  catalog: MaterialCatalogV1,
): MaterialPlanResult {
  const derived = deriveMaterialRequirements(sidecar);
  const { requirements, usableShots } = derived;
  if (usableShots.length > MATERIAL_MAX_MANIFESTS) refuse('UNBOUNDED', 'manifests');
  const entries = new Map(catalog.entries.map((entry) => [entry.catalogEntryId, entry]));
  const sceneOf = new Map(usableShots.map(({ scene, shot }) => [shot.shotSpecId, scene]));
  const context: MatchContext = { catalog, entries, sceneOf };
  const matchList = requirements.map((requirement) => matchRequirement(requirement, context));
  const matches = new Map(matchList.map((match) => [match.requirementId, match]));
  const items = planItems(requirements, matches);

  const findings: MaterialFindingV1[] = [...derived.findings];
  if (!catalog.libraryComplete)
    findings.push(
      finding('CATALOG_INCOMPLETE', 'ADVISORY', { facts: { entries: catalog.entries.length } }),
    );
  for (const requirement of requirements) {
    const match = matches.get(requirement.requirementId) as MaterialMatchV1;
    const on = {
      shotSpecIds: [requirement.shotSpecId],
      requirementIds: [requirement.requirementId],
    };
    if (match.state === 'no_role')
      findings.push(
        finding('REQUIREMENT_KIND_NO_ROLE', 'WARNING', {
          ...on,
          facts: { kind: requirement.kind },
        }),
      );
    else if (match.state === 'media_unsupported')
      findings.push(finding('VIDEO_REFERENCE_NEEDS_PROBE', 'WARNING', on));
    else if (requirement.kind === 'character_wardrobe' && match.characterIds.length === 0)
      findings.push(finding('WARDROBE_OWNER_UNKNOWN', 'UNCERTAIN', on));
    else if (requirement.kind === 'character_identity' && match.state !== 'matched')
      findings.push(
        finding('CHARACTER_WITHOUT_IDENTITY', 'ERROR', { ...on, facts: { state: match.state } }),
      );
  }

  const shotDrafts = usableShots.map(({ shot }) => {
    const own = requirements.filter((r) => r.shotSpecId === shot.shotSpecId);
    const drafts: EntryDraft[] = [];
    for (const requirement of own) {
      const match = matches.get(requirement.requirementId) as MaterialMatchV1;
      const entry =
        match.state === 'matched' ? entries.get(match.selectedEntryId ?? '') : undefined;
      if (!entry) continue;
      // One entry per byte identity; it serves every requirement that resolved to it.
      const same = drafts.find((d) => d.assetRef.sha256 === entry.asset.sha256);
      if (same) {
        same.requirementIds = sortedUnique([...same.requirementIds, requirement.requirementId]);
        if (requirement.necessity === 'required') same.necessity = 'required';
        continue;
      }
      const ref = assetRef(entry, requirement.kind);
      const slotRole =
        MATERIAL_ASSET_ROLE_SLOT[ref.assetRole as keyof typeof MATERIAL_ASSET_ROLE_SLOT] ?? null;
      if (slotRole === null) continue;
      drafts.push({
        catalogEntryId: entry.catalogEntryId,
        slotRole,
        necessity: requirement.necessity,
        requirementIds: [requirement.requirementId],
        assetRef: ref,
        binding: entry.binding,
        kind: requirement.kind,
        // Wardrobe continuity follows the look's own character, not everyone in the shot.
        characterIds:
          requirement.kind === 'character_wardrobe' && entry.characterId !== null
            ? [entry.characterId]
            : match.characterIds,
        subjectKey: requirement.subjectKey,
      });
    }
    if (drafts.length > MATERIAL_MAX_MANIFEST_ENTRIES) refuse('UNBOUNDED', shot.shotSpecId);
    return { shot, own, drafts };
  });

  const continuityInput: ContinuityShotInput[] = shotDrafts.map(({ shot, drafts }) => ({
    shotSpecId: shot.shotSpecId,
    sceneOrder: shot.sceneOrder,
    directorIntentFlags: shot.directorIntentFlags,
    continuityHints: shot.continuityHints,
    entries: drafts.map((d) => ({
      kind: d.kind,
      catalogEntryId: d.catalogEntryId,
      sha256: d.assetRef.sha256,
      characterIds: d.characterIds,
      subjectKey: d.subjectKey,
    })),
  }));
  const continuity = deriveContinuity(continuityInput);
  findings.push(...continuity.findings);

  const severityOrder = ['ERROR', 'WARNING', 'ADVISORY', 'UNCERTAIN'];
  findings.sort(
    (a, b) =>
      severityOrder.indexOf(a.severity) - severityOrder.indexOf(b.severity) ||
      byString(a.code, b.code) ||
      byString(a.shotSpecIds[0] ?? '', b.shotSpecIds[0] ?? '') ||
      byString(a.requirementIds[0] ?? '', b.requirementIds[0] ?? '') ||
      byString(a.continuityGroupId ?? '', b.continuityGroupId ?? ''),
  );
  const planBody: Omit<MaterialPlanV1, 'planDigest'> = {
    schemaVersion: 1,
    planKind: 'material_plan',
    blueprintDigest: sidecar.blueprintDigest,
    catalogDigest: catalog.catalogDigest,
    requirements,
    matches: matchList,
    items,
    findings,
  };
  const plan = validateMaterialPlan({ ...planBody, planDigest: editorSha256(planBody) });

  const manifests = shotDrafts.map(({ shot, own, drafts }) => {
    const assigned = continuity.assignments.get(shot.shotSpecId) ?? [];
    const ranked = drafts.map((draft, index) => ({ draft, ...assigned[index] }));
    // Rank follows requirement kind order (start frame, identity, wardrobe, location, prop, style).
    ranked.sort(
      (a, b) =>
        (KIND_ORDER.get(a.draft.kind) ?? 0) - (KIND_ORDER.get(b.draft.kind) ?? 0) ||
        byString(a.draft.subjectKey, b.draft.subjectKey),
    );
    const manifestEntries: MaterialManifestEntryV1[] = ranked
      .map(({ draft, continuityGroupId, lock }, index) => ({
        catalogEntryId: draft.catalogEntryId,
        slotRole: draft.slotRole,
        rank: index + 1,
        lock: lock ?? 'none',
        necessity: draft.necessity,
        continuityGroupId: continuityGroupId ?? null,
        requirementIds: draft.requirementIds,
        assetRef: draft.assetRef,
        binding: draft.binding,
      }))
      .sort(
        (a, b) =>
          (SLOT_ORDER.get(a.slotRole) ?? 0) - (SLOT_ORDER.get(b.slotRole) ?? 0) || a.rank - b.rank,
      );
    const resolved = new Set(manifestEntries.flatMap((e) => e.requirementIds));
    const unresolved = own.filter((r) => r.kind !== 'other' && !resolved.has(r.requirementId));
    const ownIds = new Set(own.map((r) => r.requirementId));
    const body: Omit<MaterialManifestV1, 'manifestDigest'> = {
      schemaVersion: 1,
      manifestKind: 'shot_material',
      shotSpecId: shot.shotSpecId,
      shotSpecRevision: shot.shotSpecRevision,
      shotSpecDigest: shot.shotSpecDigest,
      sceneOrder: shot.sceneOrder,
      shotOrder: shot.shotOrder,
      blueprintDigest: sidecar.blueprintDigest,
      catalogDigest: catalog.catalogDigest,
      planDigest: plan.planDigest,
      status: unresolved.some((r) => r.kind === 'character_identity')
        ? 'blocked'
        : unresolved.length > 0
          ? 'incomplete'
          : 'complete',
      entries: manifestEntries,
      unresolvedRequirementIds: unresolved.map((r) => r.requirementId).sort(byString),
      unsupportedRequirementIds: own
        .filter((r) => r.kind === 'other')
        .map((r) => r.requirementId)
        .sort(byString),
      planItemIds: sortedUnique(
        plan.items
          .filter((i) => i.requirementIds.some((id) => ownIds.has(id)))
          .map((i) => i.planItemId),
      ),
      parentManifestDigest: null,
    };
    return validateMaterialManifest({ ...body, manifestDigest: editorSha256(body) });
  });
  return { plan, manifests };
}

/* ---------------------------------------------------------------------------------------------
 * Validation: schema, digests, cross-references and the D-227 asset references.
 * ------------------------------------------------------------------------------------------- */

type Schema<T> = {
  safeParse(
    value: unknown,
  ):
    | { success: true; data: T }
    | { success: false; error: { issues: Array<{ path: PropertyKey[] }> } };
};
function parse<T>(schema: Schema<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success)
    refuse(
      'SCHEMA_INVALID',
      ...parsed.error.issues.slice(0, 16).map((issue) => issue.path.map(String).join('.')),
    );
  return detach(parsed.data);
}

export const computePlanDigest = (plan: MaterialPlanV1) =>
  editorSha256(withoutKey(plan, 'planDigest'));
export const computeManifestDigest = (manifest: MaterialManifestV1) =>
  editorSha256(withoutKey(manifest, 'manifestDigest'));
export const computeSlotFitDigest = (fit: MaterialSlotFitV1) =>
  editorSha256(withoutKey(fit, 'fitDigest'));

export function validateMaterialPlan(value: unknown): MaterialPlanV1 {
  const plan = parse(materialPlanV1Schema, value);
  if (new TextEncoder().encode(canonicalEditorJson(plan)).byteLength > MATERIAL_MAX_PLAN_BYTES)
    refuse('UNBOUNDED', 'plan');
  const requirementIds = new Set(plan.requirements.map((r) => r.requirementId));
  const itemIds = new Set(plan.items.map((i) => i.planItemId));
  const broken =
    requirementIds.size !== plan.requirements.length ||
    plan.matches.length !== plan.requirements.length ||
    plan.matches.some((m) => !requirementIds.has(m.requirementId)) ||
    plan.items.some(
      (i) =>
        i.requirementIds.some((id) => !requirementIds.has(id)) ||
        i.dependsOn.some((id) => !itemIds.has(id)) ||
        (i.alternativeTo !== null && !itemIds.has(i.alternativeTo)),
    );
  if (broken) refuse('SCHEMA_INVALID', 'references');
  for (const requirement of plan.requirements)
    if (
      requirement.requirementDigest !== editorSha256(withoutKey(requirement, 'requirementDigest'))
    )
      refuse('DIGEST_MISMATCH', requirement.requirementId);
  if (computePlanDigest(plan) !== plan.planDigest) refuse('DIGEST_MISMATCH', 'plan');
  return plan;
}

export function validateMaterialManifest(value: unknown): MaterialManifestV1 {
  const manifest = parse(materialManifestV1Schema, value);
  for (const entry of manifest.entries) {
    try {
      validateProductionAssetRef(entry.assetRef);
    } catch {
      refuse('ASSET_REF_INVALID', entry.catalogEntryId);
    }
    const slot = (MATERIAL_ASSET_ROLE_SLOT as Record<string, string | null>)[
      entry.assetRef.assetRole
    ];
    if (slot !== entry.slotRole) refuse('SCHEMA_INVALID', entry.catalogEntryId);
  }
  let previous: { role: number; rank: number } | null = null;
  for (const entry of manifest.entries) {
    const role = SLOT_ORDER.get(entry.slotRole) ?? 0;
    if (
      previous &&
      (role < previous.role || (role === previous.role && entry.rank <= previous.rank))
    )
      refuse('SCHEMA_INVALID', 'entries');
    previous = { role, rank: entry.rank };
  }
  if (computeManifestDigest(manifest) !== manifest.manifestDigest)
    refuse('DIGEST_MISMATCH', manifest.shotSpecId);
  return manifest;
}

export function validateMaterialSlotFit(value: unknown): MaterialSlotFitV1 {
  const fit = parse(materialSlotFitV1Schema, value);
  if (computeSlotFitDigest(fit) !== fit.fitDigest) refuse('DIGEST_MISMATCH', 'fit');
  return fit;
}

/* ---------------------------------------------------------------------------------------------
 * Capability fit (PO Q-B5): a manifest projected onto one provider route's D-196 slots. The fit
 * never writes a draft; the Studio's own revalidation runs again before approval and enqueue.
 * ------------------------------------------------------------------------------------------- */

export type MaterialFitTarget = { providerId: string; model: string; mediaType: 'image' | 'video' };

/** The D-196 slot key: a reference id for an upload, the asset id for a generated item. */
const slotKey = (entry: MaterialManifestEntryV1) =>
  entry.binding.kind === 'local_managed_asset' ? entry.binding.referenceId : entry.assetRef.assetId;

export function fitManifestToCapability(
  manifest: MaterialManifestV1,
  providers: readonly ProviderCapabilityView[],
  target: MaterialFitTarget,
): MaterialSlotFitV1 {
  const seal = (
    kept: readonly MaterialManifestEntryV1[],
    dropped: MaterialSlotFitV1['dropped'],
    refusal: MaterialSlotFitV1['refusal'],
  ) => {
    const start = refusal ? undefined : kept.find((e) => e.slotRole === 'start_frame');
    const body: Omit<MaterialSlotFitV1, 'fitDigest'> = {
      schemaVersion: 1,
      fitKind: 'slot_fit',
      manifestDigest: manifest.manifestDigest,
      providerId: target.providerId,
      model: target.model,
      mediaType: target.mediaType,
      startFrameKey: start ? start.assetRef.assetId : null,
      referenceSlots: refusal
        ? []
        : kept
            .filter((e) => e.slotRole !== 'start_frame')
            .map((e) => ({
              role: e.slotRole as MaterialSlotFitV1['referenceSlots'][number]['role'],
              key: slotKey(e),
            })),
      dropped,
      refusal,
    };
    return validateMaterialSlotFit({ ...body, fitDigest: editorSha256(body) });
  };
  const refused = (
    reason: NonNullable<MaterialSlotFitV1['refusal']>['reason'],
    detail: string,
    dropped: MaterialSlotFitV1['dropped'] = [],
  ) => seal([], dropped, { reason, detail });

  const provider = providers.find((p) => p.id === target.providerId);
  // Chosen exactly as the Studio chooses it: the route of this media type that offers the model.
  const capability = provider?.capabilities
    .filter((c) => c.mediaType === target.mediaType)
    .find((c) => c.models.includes(target.model));
  if (!capability) return refused('CAPABILITY_REFUSED', 'model_route:unknown');
  const supported = capability.referenceInputs ?? [];
  const unsupported = manifest.entries.find((e) => !supported.includes(e.binding.kind));
  if (unsupported)
    return refused('CAPABILITY_REFUSED', `reference_input:${unsupported.binding.kind}`);

  const media = (e: MaterialManifestEntryV1) =>
    e.assetRef.mimeType.startsWith('video/') ? ('video' as const) : ('image' as const);
  const check = (kept: readonly MaterialManifestEntryV1[]) =>
    providerReferenceCapabilityMatch(
      capability,
      kept.map((e) => ({ mediaType: media(e), role: 'reference' as const })),
    );
  let kept = [...manifest.entries];
  const dropped: MaterialSlotFitV1['dropped'] = [];
  for (let verdict = check(kept); !verdict.available; verdict = check(kept)) {
    const reason = verdict.reason;
    // Dropping never resolves a media-type or mixing refusal; only a count can shrink.
    if (!/^reference_(?:media_)?count:/u.test(reason))
      return refused('CAPABILITY_REFUSED', reason, dropped);
    const droppable = kept
      .filter((e) => e.lock === 'none' && e.necessity === 'preferred')
      .sort((a, b) => b.rank - a.rank)[0];
    if (!droppable) return refused('REQUIRED_REFERENCE_EXCEEDS_CAPACITY', reason, dropped);
    kept = kept.filter((e) => e !== droppable);
    dropped.push({ catalogEntryId: droppable.catalogEntryId, reason });
  }
  return seal(kept, dropped, null);
}
