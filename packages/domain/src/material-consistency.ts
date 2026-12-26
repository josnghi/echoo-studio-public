import type {
  MaterialCatalogV1,
  MaterialFindingV1,
  MaterialLock,
  MaterialManifestV1,
  MaterialRequirementKind,
} from '../../contracts/src/material-manifest';
import { canonicalEditorJson } from './editor-canonical';

/*
 * WS-M09B continuity across shots. Pure and deterministic: groups the entries a shot's manifest
 * would carry, locks what must stay the same, and reports what changes or cannot be checked. A lock
 * is a consistency constraint (it keeps an entry when capacity is short), never an approval:
 * selection alone locks nothing (PO Q-B1).
 */

export type ContinuityEntryInput = {
  kind: MaterialRequirementKind;
  catalogEntryId: string;
  sha256: string;
  /** Identity: the one character; wardrobe: the character whose look was matched. */
  characterIds: readonly string[];
  subjectKey: string;
};
export type ContinuityShotInput = {
  shotSpecId: string;
  sceneOrder: number;
  directorIntentFlags: readonly string[];
  continuityHints: readonly string[];
  entries: readonly ContinuityEntryInput[];
};
export type ContinuityAssignment = { continuityGroupId: string | null; lock: MaterialLock };

/** The group an entry belongs to; `null` for shot-local material (a start frame). */
export function continuityGroupId(entry: ContinuityEntryInput, sceneOrder: number): string | null {
  const scene = String(sceneOrder);
  switch (entry.kind) {
    case 'character_identity':
      return `char:${entry.characterIds[0] ?? ''}`;
    case 'character_wardrobe':
      return `wardrobe:${scene}:${[...entry.characterIds].sort().join('+')}`;
    case 'location':
      return `location:${scene}`;
    case 'prop':
      return `prop:${scene}:${entry.subjectKey}`;
    case 'style':
      return `style:${entry.subjectKey}`;
    default:
      return null;
  }
}

const finding = (
  code: MaterialFindingV1['code'],
  severity: MaterialFindingV1['severity'],
  shotSpecIds: string[],
  catalogEntryIds: string[],
  group: string | null,
  facts: MaterialFindingV1['facts'] = {},
): MaterialFindingV1 => ({
  code,
  severity,
  shotSpecIds: [...new Set(shotSpecIds)].sort(),
  requirementIds: [],
  catalogEntryIds: [...new Set(catalogEntryIds)].sort(),
  continuityGroupId: group,
  facts,
});

/**
 * Locks and findings for every shot. `identity` always locks a character's identity entry;
 * `continuity` locks an entry whose bytes recur in another shot of the same group. A group whose
 * shots carry different sets of bytes is reported; within one shot several values are not a change.
 */
export function deriveContinuity(shots: readonly ContinuityShotInput[]): {
  assignments: Map<string, ContinuityAssignment[]>;
  findings: MaterialFindingV1[];
} {
  type Member = {
    shotSpecId: string;
    sha256: string;
    catalogEntryId: string;
    flags: readonly string[];
  };
  const groups = new Map<string, Member[]>();
  for (const shot of shots)
    for (const entry of shot.entries) {
      const group = continuityGroupId(entry, shot.sceneOrder);
      if (group === null) continue;
      const members = groups.get(group) ?? [];
      members.push({
        shotSpecId: shot.shotSpecId,
        sha256: entry.sha256,
        catalogEntryId: entry.catalogEntryId,
        flags: shot.directorIntentFlags,
      });
      groups.set(group, members);
    }

  const assignments = new Map<string, ContinuityAssignment[]>();
  for (const shot of shots)
    assignments.set(
      shot.shotSpecId,
      shot.entries.map((entry) => {
        const group = continuityGroupId(entry, shot.sceneOrder);
        if (group === null) return { continuityGroupId: null, lock: 'none' };
        if (entry.kind === 'character_identity')
          return { continuityGroupId: group, lock: 'identity' };
        const recurs = (groups.get(group) ?? []).some(
          (member) => member.shotSpecId !== shot.shotSpecId && member.sha256 === entry.sha256,
        );
        return { continuityGroupId: group, lock: recurs ? 'continuity' : 'none' };
      }),
    );

  const findings: MaterialFindingV1[] = [];
  for (const [group, members] of [...groups].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const kind = group.slice(0, group.indexOf(':'));
    const shotIds = members.map((member) => member.shotSpecId);
    const entryIds = members.map((member) => member.catalogEntryId);
    if (kind === 'char') {
      const distinct = new Set(members.map((member) => member.sha256)).size;
      if (distinct > 1)
        findings.push(
          finding('IDENTITY_ASSET_DIVERGES', 'ERROR', shotIds, entryIds, group, {
            assets: distinct,
          }),
        );
      continue;
    }
    if (kind !== 'wardrobe' && kind !== 'location') continue;
    const perShot = new Map<string, Set<string>>();
    for (const member of members)
      perShot.set(
        member.shotSpecId,
        (perShot.get(member.shotSpecId) ?? new Set()).add(member.sha256),
      );
    const sets = new Set([...perShot.values()].map((set) => canonicalEditorJson([...set].sort())));
    if (sets.size < 2) continue;
    // `location_flexible` (WS-M09A) is the director saying a location may vary: lowered, kept.
    const flexible =
      kind === 'location' && members.some((member) => member.flags.includes('location_flexible'));
    findings.push(
      finding(
        kind === 'wardrobe' ? 'WARDROBE_ASSET_CHANGES_IN_SCENE' : 'LOCATION_ASSET_CHANGES_IN_SCENE',
        flexible ? 'ADVISORY' : 'WARNING',
        shotIds,
        entryIds,
        group,
        flexible
          ? { variants: sets.size, downgradedByFlag: 'location_flexible' }
          : { variants: sets.size },
      ),
    );
  }
  // Free-text continuity cannot be checked mechanically; say so once per shot that carries it.
  for (const shot of shots)
    if (shot.continuityHints.length > 0)
      findings.push(
        finding('CONTINUITY_HINT_UNCHECKABLE', 'UNCERTAIN', [shot.shotSpecId], [], null, {
          hints: shot.continuityHints.length,
        }),
      );
  return { assignments, findings };
}

/**
 * Whether a manifest no longer describes the catalog: an entry is gone (archived, removed from the
 * library, or its reference gone), or its bytes or binding revision changed. Mirrors
 * the facts the Studio's D-196 revalidation re-reads; it never replaces that check.
 */
export function isManifestStale(manifest: MaterialManifestV1, catalog: MaterialCatalogV1): boolean {
  if (manifest.catalogDigest === catalog.catalogDigest) return false;
  const byId = new Map(catalog.entries.map((entry) => [entry.catalogEntryId, entry]));
  return manifest.entries.some((entry) => {
    const current = byId.get(entry.catalogEntryId);
    return (
      current?.asset.assetId !== entry.assetRef.assetId ||
      current.asset.sha256 !== entry.assetRef.sha256 ||
      canonicalEditorJson(current.binding) !== canonicalEditorJson(entry.binding)
    );
  });
}
