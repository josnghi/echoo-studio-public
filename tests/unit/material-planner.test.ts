import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { materialEnginePlan } from '../../packages/application/src/material-engine-service';
import { DIRECTOR_LINT_SEVERITIES } from '../../packages/contracts/src/director-blueprint';
import {
  MATERIAL_FINDING_SEVERITIES,
  MATERIAL_PAID_ACTIONS,
  MATERIAL_REQUIREMENT_ASSET_ROLE,
  MATERIAL_SLOT_ROLES,
  MaterialEngineError,
  materialPlanItemV1Schema,
  type MaterialManifestV1,
  type MaterialPlanV1,
  type MaterialRequirementKind,
} from '../../packages/contracts/src/material-manifest';
import { productionAssetRefV1Schema } from '../../packages/contracts/src/production-boundary';
import { editorSha256 } from '../../packages/domain/src/editor-canonical';
import {
  buildMaterialCatalog,
  fitManifestToCapability,
  planMaterials,
  validateMaterialManifest,
  validateMaterialPlan,
  type MaterialCatalogInput,
} from '../../packages/domain/src/material-planner';
import { validateProductionAssetRef } from '../../packages/domain/src/production-boundary';
import {
  ambiguousCatalog,
  CAST,
  completeCatalog,
  CONTINUITY_SCRIPT,
  generated,
  generatedOnlyCatalog,
  HOA,
  identityUnlinkedCatalog,
  MINH,
  PROVIDER,
  reference,
  sha,
  sidecarOf,
  truncatedCatalog,
  upload,
  withShotDirector,
} from '../fixtures/m09b/materials';

const run = (sidecar = sidecarOf(), input: MaterialCatalogInput = completeCatalog(sidecar)) =>
  materialEnginePlan(sidecar, input);

type Run = ReturnType<typeof run>;
function requirement(
  r: Run,
  scene: number,
  shot: number,
  kind: MaterialRequirementKind,
  subject?: string,
) {
  const found = r.plan.requirements.find(
    (q) =>
      q.sceneOrder === scene &&
      q.shotOrder === shot &&
      q.kind === kind &&
      (subject === undefined || q.subjectKey === subject),
  );
  if (!found) throw new Error(`no ${kind} ${subject ?? ''} in ${String(scene)}.${String(shot)}`);
  return found;
}
const matchOf = (
  r: Run,
  scene: number,
  shot: number,
  kind: MaterialRequirementKind,
  subject?: string,
) => {
  const id = requirement(r, scene, shot, kind, subject).requirementId;
  return r.plan.matches.find((m) => m.requirementId === id)!;
};
const itemsFor = (r: Run, requirementId: string) =>
  r.plan.items.filter((i) => i.requirementIds.includes(requirementId));
const manifestOf = (r: Run, scene: number, shot: number) =>
  r.manifests.find((m) => m.sceneOrder === scene && m.shotOrder === shot);
const reseal = <T extends object>(value: T, digestKey: string): T => {
  const body = Object.fromEntries(Object.entries(value).filter(([k]) => k !== digestKey));
  const sealed: T = { ...value, [digestKey]: editorSha256(body) };
  return sealed;
};
const expectRefusal = (fn: () => unknown, reason: string) => {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(MaterialEngineError);
    expect((error as MaterialEngineError).reasons.map((r) => r.reason)).toContain(reason);
    return;
  }
  throw new Error(`expected ${reason}`);
};

describe('contracts (acceptance 1)', () => {
  it('restates the M09A severities and the D-196 slot order exactly', () => {
    expect([...MATERIAL_FINDING_SEVERITIES]).toEqual([...DIRECTOR_LINT_SEVERITIES]);
    const source = readFileSync(
      path.join(process.cwd(), 'packages/contracts/src/studio-generation-plan.ts'),
      'utf8',
    );
    const literal = /const SLOT_ORDER: ReferenceSlot\['role'\]\[\] = \[([^\]]*)\];/u.exec(source);
    expect(literal).not.toBeNull();
    const order = [...(literal?.[1] ?? '').matchAll(/'([a-z_]+)'/gu)].map((m) => m[1]);
    expect([...MATERIAL_SLOT_ROLES]).toEqual(['start_frame', ...order]);
  });

  it('maps every kind to a D-227 role, except `other` (PO Q-B4)', () => {
    const roles = productionAssetRefV1Schema.shape.assetRole.options as readonly string[];
    for (const [kind, role] of Object.entries(MATERIAL_REQUIREMENT_ASSET_ROLE))
      if (kind === 'other') expect(role).toBeNull();
      else expect(roles).toContain(role);
    expect(MATERIAL_REQUIREMENT_ASSET_ROLE.character_wardrobe).toBe('character_look');
  });

  it('refuses a supplier, provider, model, prompt or cost key on a plan or a manifest', () => {
    const r = run();
    const manifest = r.manifests[0]!;
    for (const key of ['supplierId', 'providerId', 'model', 'prompt', 'cost'] as const) {
      expectRefusal(
        () => validateMaterialManifest(reseal({ ...manifest, [key]: 'x' }, 'manifestDigest')),
        'SCHEMA_INVALID',
      );
      expectRefusal(
        () => validateMaterialPlan(reseal({ ...r.plan, [key]: 'x' }, 'planDigest')),
        'SCHEMA_INVALID',
      );
      const entry = { ...manifest.entries[0]!, [key]: 'x' };
      expectRefusal(
        () =>
          validateMaterialManifest(
            reseal(
              { ...manifest, entries: [entry, ...manifest.entries.slice(1)] },
              'manifestDigest',
            ),
          ),
        'SCHEMA_INVALID',
      );
    }
  });

  it('every asset reference passes the D-227 validator unchanged', () => {
    const r = run();
    const refs = r.manifests.flatMap((m) => m.entries.map((e) => e.assetRef));
    expect(refs.length).toBeGreaterThan(0);
    for (const ref of refs) expect(validateProductionAssetRef(ref)).toStrictEqual(ref);
  });

  it('the plan-item schema itself refuses a paid item without its Rule 12 boundary (negative control)', () => {
    const paid = run().plan.items.find((i) => i.paid)!;
    expect(materialPlanItemV1Schema.safeParse(paid).success).toBe(true);
    expect(materialPlanItemV1Schema.safeParse({ ...paid, approval: 'none' }).success).toBe(false);
    expect(materialPlanItemV1Schema.safeParse({ ...paid, alternativeTo: null }).success).toBe(
      false,
    );
    expect(materialPlanItemV1Schema.safeParse({ ...paid, paid: false }).success).toBe(false);
    expect(
      materialPlanItemV1Schema.safeParse({ ...paid, executionBoundary: 'execute' }).success,
    ).toBe(false);
  });
});

describe('requirements (acceptance 2)', () => {
  it('one per (shot, kind, subject), stable ids, never an asset id or hash', () => {
    const a = run();
    const b = run();
    expect(a.plan.requirements.map((q) => q.requirementId)).toEqual(
      b.plan.requirements.map((q) => q.requirementId),
    );
    const keys = a.plan.requirements.map((q) => `${q.shotSpecId}|${q.kind}|${q.subjectKey}`);
    expect(new Set(keys).size).toBe(keys.length);
    for (const q of a.plan.requirements) {
      expect(Object.keys(q)).not.toContain('assetId');
      expect(Object.keys(q)).not.toContain('sha256');
    }
  });

  it('reads wardrobe from needs and style/other from the scene requirements', () => {
    const r = run();
    expect(requirement(r, 1, 1, 'character_wardrobe').subjectLabel).toBe('Áo dài trắng');
    expect(requirement(r, 1, 1, 'character_wardrobe').ownerKeys).toEqual(['tieu hoa']);
    expect(requirement(r, 1, 1, 'style').source).toBe('scene.referenceRequirements');
    expect(requirement(r, 1, 1, 'other').subjectLabel).toBe('Logo quán');
    expect(requirement(r, 1, 1, 'location').subjectKey).toBe('quan ca phe');
  });

  it('asks for a start keyframe only for video content', () => {
    expect(run().plan.requirements.some((q) => q.kind === 'start_keyframe')).toBe(true);
    const image = sidecarOf(
      CONTINUITY_SCRIPT.replace('"media_type": "video"', '"media_type": "image"'),
    );
    expect(run(image).plan.requirements.some((q) => q.kind === 'start_keyframe')).toBe(false);
  });

  it('an unusable spec gets a finding and no manifest; the other shots continue', () => {
    const sidecar = sidecarOf();
    const r = run(sidecar);
    const unusable = sidecar.scenes[0]!.shots[2]!.shotSpecId;
    expect(r.plan.findings).toContainEqual(
      expect.objectContaining({
        code: 'SHOT_SPEC_UNUSABLE',
        severity: 'ERROR',
        shotSpecIds: [unusable],
      }),
    );
    expect(r.manifests.map((m) => m.shotSpecId)).not.toContain(unusable);
    expect(r.manifests).toHaveLength(6);
    expect(r.plan.requirements.some((q) => q.shotSpecId === unusable)).toBe(false);
  });

  it('negative control: without the lint ERROR (no provider durations) the 12 s shot is planned', () => {
    const sidecar = sidecarOf();
    const usable = { ...sidecar, findings: sidecar.findings.filter((f) => f.severity !== 'ERROR') };
    const r = planMaterials(
      reseal(usable, 'blueprintDigest'),
      buildMaterialCatalog(completeCatalog(sidecar)),
    );
    expect(r.manifests).toHaveLength(7);
  });
});

describe('matching (acceptance 3, PO Q-B1, Q-B2)', () => {
  it('is exact through normalizeLibraryName: accents, đ, extension and case', () => {
    const r = run();
    const look = matchOf(r, 1, 1, 'character_wardrobe');
    expect(look).toMatchObject({ state: 'matched', evidence: 'exact_library_label' });
    expect(matchOf(r, 1, 1, 'location')).toMatchObject({
      state: 'matched',
      selectedOrigin: 'library_upload',
    });
  });

  it("prefers M06's unique suggestion, then exact name equality", () => {
    const withCast = run(sidecarOf(CONTINUITY_SCRIPT, CAST));
    expect(matchOf(withCast, 1, 1, 'character_identity')).toMatchObject({
      state: 'matched',
      evidence: 'm06_unique_match',
      characterIds: [HOA],
    });
    const byName = run(sidecarOf(CONTINUITY_SCRIPT, []));
    expect(matchOf(byName, 1, 1, 'character_identity')).toMatchObject({
      state: 'matched',
      evidence: 'exact_character_name',
      characterIds: [HOA],
    });
  });

  it('gives each fixture exactly its expected state', () => {
    const complete = run();
    expect(matchOf(complete, 1, 1, 'start_keyframe').state).toBe('matched');
    expect(matchOf(complete, 1, 2, 'start_keyframe').state).toBe('candidate_only');
    expect(matchOf(complete, 2, 1, 'location').state).toBe('candidate_only');
    expect(matchOf(complete, 3, 1, 'location').state).toBe('missing');
    expect(matchOf(complete, 3, 1, 'character_identity').state).toBe('missing');

    const sidecar = sidecarOf();
    const truncated = run(sidecar, truncatedCatalog(sidecar));
    expect(matchOf(truncated, 1, 1, 'location').state).toBe('catalog_incomplete');
    expect(matchOf(truncated, 3, 1, 'location').state).toBe('catalog_incomplete');
    expect(matchOf(truncated, 1, 2, 'character_identity', 'minh').state).toBe('catalog_incomplete');

    const ambiguous = run(sidecar, ambiguousCatalog(sidecar));
    expect(matchOf(ambiguous, 1, 1, 'location')).toMatchObject({ state: 'ambiguous' });
    expect(matchOf(ambiguous, 1, 1, 'location').candidateEntryIds).toHaveLength(2);

    const generatedOnly = run(sidecar, generatedOnlyCatalog(sidecar));
    expect(matchOf(generatedOnly, 1, 1, 'location').state).toBe('candidate_only');
    expect(matchOf(generatedOnly, 1, 1, 'prop').state).toBe('candidate_only');

    const unlinked = run(sidecar, identityUnlinkedCatalog(sidecar));
    expect(matchOf(unlinked, 1, 1, 'character_identity', 'tieu hoa').state).toBe(
      'identity_unresolvable',
    );
  });

  it('negative control: the same unlinked canonical on an incomplete page is not "unresolvable"', () => {
    const sidecar = sidecarOf();
    const r = run(sidecar, { ...identityUnlinkedCatalog(sidecar), libraryComplete: false });
    expect(matchOf(r, 1, 1, 'character_identity', 'tieu hoa').state).toBe('catalog_incomplete');
  });

  it('never matches fuzzily or partially', () => {
    const sidecar = sidecarOf();
    const base = completeCatalog(sidecar);
    const nearMiss: MaterialCatalogInput = {
      ...base,
      references: [
        ...base.references,
        reference('koc_reference_near_1'),
        reference('koc_reference_near_2'),
      ],
      library: [
        ...base.library.filter((row) => row.assetId !== 'external_cafe'),
        upload('koc_reference_near_1', 'Quán cà phê 2', 'location'),
        upload('koc_reference_near_2', 'Quan ca ph', 'location'),
        generated('asset_near_3', 'quán cà phê sáng'),
      ],
    };
    expect(matchOf(run(sidecar, nearMiss), 1, 1, 'location')).toMatchObject({
      state: 'missing',
      candidateEntryIds: [],
    });
  });

  it('Q-B1: never produces approved_for_use, keeps evidence, and grades eligibility by source', () => {
    const sidecar = sidecarOf();
    for (const input of [
      completeCatalog(sidecar),
      truncatedCatalog(sidecar),
      generatedOnlyCatalog(sidecar),
      ambiguousCatalog(sidecar),
      identityUnlinkedCatalog(sidecar),
    ])
      expect(JSON.stringify(run(sidecar, input))).not.toContain('approved_for_use');
    const r = run(sidecar);
    const byOrigin = (origin: string) => r.catalog.entries.filter((e) => e.origin === origin);
    expect(byOrigin('library_generated').every((e) => e.eligibility === 'candidate_only')).toBe(
      true,
    );
    expect(byOrigin('library_upload').every((e) => e.eligibility === 'user_selected')).toBe(true);
    expect(byOrigin('character_canonical').every((e) => e.eligibility === 'user_selected')).toBe(
      true,
    );
    expect(byOrigin('character_look_asset').every((e) => e.eligibility === 'user_selected')).toBe(
      true,
    );
    expect(
      byOrigin('shot_frame')
        .map((e) => e.eligibility)
        .sort(),
    ).toEqual(['candidate_only', 'user_selected']);
    for (const match of r.plan.matches.filter((m) => m.state === 'matched')) {
      expect(match.selectedEligibility).toBe('user_selected');
      expect(match.selectedOrigin).not.toBeNull();
      expect(match.evidence).not.toBe('none');
    }
  });

  it('Q-B1: a user_selected match is proposed, not locked by selection', () => {
    const r = run();
    const look = manifestOf(r, 2, 1)!.entries.find(
      (e) => e.assetRef.assetRole === 'character_look',
    )!;
    expect(look.lock).toBe('none');
  });

  it('Q-B2: a look label on a character not in the shot is never matched', () => {
    const r = run();
    // Minh owns "Áo sơ mi xanh"; shot 3.2 names only Tiểu Hoa.
    expect(
      r.catalog.entries.some((e) => e.characterId === MINH && e.labelKey === 'ao so mi xanh'),
    ).toBe(true);
    expect(matchOf(r, 3, 2, 'character_wardrobe')).toMatchObject({
      state: 'missing',
      characterIds: [HOA],
      candidateEntryIds: [],
    });
  });

  it('Q-B2 negative control: naming Minh in the shot makes his look match', () => {
    const sidecar = sidecarOf(
      withShotDirector(3, 2, { characters: ['Tiểu Hoa', 'Minh'], wardrobe: ['Áo sơ mi xanh'] }),
    );
    const match = matchOf(run(sidecar), 3, 2, 'character_wardrobe');
    expect(match).toMatchObject({ state: 'matched', selectedOrigin: 'character_look_reference' });
  });

  it('Q-B2: several looks of the shot characters are ambiguous → person_select_existing', () => {
    const sidecar = sidecarOf(
      withShotDirector(3, 2, { characters: ['Tiểu Hoa', 'Minh'], wardrobe: ['Áo dài trắng'] }),
    );
    const base = completeCatalog(sidecar);
    const input: MaterialCatalogInput = {
      ...base,
      characters: [
        CAST[0]!,
        { ...CAST[1]!, lookReferenceIds: ['koc_reference_minh_shirt', 'koc_reference_minh_aodai'] },
      ],
      references: [...base.references, reference('koc_reference_minh_aodai')],
      library: [...base.library, upload('koc_reference_minh_aodai', 'Áo dài trắng', 'character')],
    };
    const r = run(sidecar, input);
    const q = requirement(r, 3, 2, 'character_wardrobe');
    expect(matchOf(r, 3, 2, 'character_wardrobe').state).toBe('ambiguous');
    expect(itemsFor(r, q.requirementId).map((i) => i.action)).toEqual(['person_select_existing']);
  });

  it('a wardrobe with no named character is reported, never searched across the cast', () => {
    const sidecar = sidecarOf(
      withShotDirector(3, 1, { characters: ['Bà Tư'], wardrobe: ['Áo dài trắng'] }),
    );
    const r = run(sidecar);
    const q = requirement(r, 3, 1, 'character_wardrobe');
    expect(matchOf(r, 3, 1, 'character_wardrobe')).toMatchObject({
      state: 'missing',
      characterIds: [],
    });
    expect(r.plan.findings).toContainEqual(
      expect.objectContaining({
        code: 'WARDROBE_OWNER_UNKNOWN',
        requirementIds: [q.requirementId],
      }),
    );
    expect(itemsFor(r, q.requirementId).every((i) => !i.paid)).toBe(true);
  });

  it('a video library row is never a v1 reference: media_unsupported with a finding', () => {
    const sidecar = sidecarOf();
    const base = completeCatalog(sidecar);
    const input: MaterialCatalogInput = {
      ...base,
      references: [...base.references, reference('koc_reference_night')],
      library: [...base.library, upload('koc_reference_night', 'Phố đêm', 'location', 'video/mp4')],
    };
    const r = run(sidecar, input);
    const q = requirement(r, 3, 1, 'location');
    expect(matchOf(r, 3, 1, 'location').state).toBe('media_unsupported');
    expect(r.plan.findings).toContainEqual(
      expect.objectContaining({
        code: 'VIDEO_REFERENCE_NEEDS_PROBE',
        requirementIds: [q.requirementId],
      }),
    );
    expect(
      manifestOf(r, 3, 1)!.entries.every((e) => e.assetRef.mimeType.startsWith('image/')),
    ).toBe(true);
  });
});

describe('plan (acceptance 4, PO Q-B3)', () => {
  const variants = () => {
    const sidecar = sidecarOf();
    return [
      run(sidecar),
      run(sidecar, truncatedCatalog(sidecar)),
      run(sidecar, generatedOnlyCatalog(sidecar)),
      run(sidecar, ambiguousCatalog(sidecar)),
      run(sidecar, identityUnlinkedCatalog(sidecar)),
    ];
  };

  it('every paid item carries the Rule 12 boundary and is the alternative to an earlier free item', () => {
    for (const r of variants()) {
      const paid = r.plan.items.filter((i) => i.paid);
      for (const item of paid) {
        expect((MATERIAL_PAID_ACTIONS as readonly string[]).includes(item.action)).toBe(true);
        expect(item).toMatchObject({
          approval: 'rule12_individual',
          executionBoundary: 'm09b_plan_only',
        });
        const free = r.plan.items.find((i) => i.planItemId === item.alternativeTo);
        expect(free).toMatchObject({ paid: false, approval: 'none', alternativeTo: null });
        expect(free!.requirementIds).toEqual(item.requirementIds);
        expect(r.plan.items.indexOf(free!)).toBeLessThan(r.plan.items.indexOf(item));
      }
      for (const item of r.plan.items.filter((i) => !i.paid))
        expect(item).toMatchObject({
          approval: 'none',
          alternativeTo: null,
          executionBoundary: 'm09b_plan_only',
        });
    }
    expect(run().plan.items.some((i) => i.paid)).toBe(true);
  });

  it('catalog_incomplete, candidate_only and ambiguous never yield a paid item', () => {
    for (const r of variants())
      for (const match of r.plan.matches.filter((m) => m.state !== 'missing'))
        expect(itemsFor(r, match.requirementId).some((i) => i.paid)).toBe(false);
    const sidecar = sidecarOf();
    const truncated = run(sidecar, truncatedCatalog(sidecar));
    const night = requirement(truncated, 3, 1, 'location');
    expect(itemsFor(truncated, night.requirementId).map((i) => i.action)).toEqual([
      'person_select_existing',
    ]);
    // Negative control: the same requirement on a complete list is truly missing → upload or paid.
    const complete = run(sidecar);
    expect(
      itemsFor(complete, requirement(complete, 3, 1, 'location').requirementId).map(
        (i) => i.action,
      ),
    ).toEqual(['person_upload', 'generate_master']);
  });

  it('chooses the free action by state', () => {
    const r = run();
    const actions = (scene: number, shot: number, kind: MaterialRequirementKind) =>
      itemsFor(r, requirement(r, scene, shot, kind).requirementId).map((i) => i.action);
    expect(actions(1, 2, 'start_keyframe')).toEqual(['person_confirm_start_frame']);
    expect(actions(2, 1, 'start_keyframe')).toEqual([
      'person_select_existing',
      'generate_start_keyframe',
    ]);
    expect(actions(2, 1, 'location')).toEqual(['person_select_existing']);
    expect(actions(3, 1, 'character_identity')).toEqual(['person_upload', 'generate_master']);
    expect(actions(3, 2, 'character_wardrobe')).toEqual(['person_upload', 'generate_variant']);
    expect(actions(1, 1, 'location')).toEqual([]);
  });

  it('groups one missing subject across shots into one item', () => {
    const r = run();
    const upload = r.plan.items.find(
      (i) => i.action === 'person_upload' && i.proposedAssetRole === 'location_reference',
    )!;
    expect(upload.shotSpecIds).toHaveLength(2);
    expect(upload.requirementIds).toHaveLength(2);
  });

  it('a variant waits on its master; a keyframe waits on the shot identity and location', () => {
    const complete = run();
    const keyframe = itemsFor(
      complete,
      requirement(complete, 3, 1, 'start_keyframe').requirementId,
    ).find((i) => i.paid)!;
    const identityFree = itemsFor(
      complete,
      requirement(complete, 3, 1, 'character_identity').requirementId,
    ).find((i) => !i.paid)!;
    const locationFree = itemsFor(
      complete,
      requirement(complete, 3, 1, 'location').requirementId,
    ).find((i) => !i.paid)!;
    expect(keyframe.dependsOn).toEqual([identityFree.planItemId, locationFree.planItemId].sort());
    const variant = itemsFor(
      complete,
      requirement(complete, 3, 2, 'character_wardrobe').requirementId,
    ).find((i) => i.paid)!;
    expect(variant.dependsOn).toEqual([]); // her identity is matched

    const sidecar = sidecarOf();
    const unlinked = run(sidecar, identityUnlinkedCatalog(sidecar));
    const unlinkedVariant = itemsFor(
      unlinked,
      requirement(unlinked, 3, 2, 'character_wardrobe').requirementId,
    ).find((i) => i.paid)!;
    const master = itemsFor(
      unlinked,
      requirement(unlinked, 3, 2, 'character_identity').requirementId,
    )[0]!;
    expect(unlinkedVariant.dependsOn).toEqual([master.planItemId]);
  });

  it('names no provider, model, prompt or cost', () => {
    const text = JSON.stringify(run().plan);
    for (const word of [
      'providerId',
      '"model"',
      'prompt',
      'cost',
      'credit',
      'google_flow',
      'Nano Banana',
    ])
      expect(text).not.toContain(word);
  });
});

describe('manifests (acceptance 5, PO Q-B4)', () => {
  it('one per usable spec, pinned to the spec and the blueprint', () => {
    const sidecar = sidecarOf();
    const r = run(sidecar);
    const shots = sidecar.scenes
      .flatMap((s) => s.shots)
      .filter((s) => !(s.sceneOrder === 1 && s.shotOrder === 3));
    expect(r.manifests.map((m) => `${m.shotSpecId}@${String(m.shotSpecRevision)}`)).toEqual(
      shots.map((s) => `${s.shotSpecId}@${String(s.shotSpecRevision)}`),
    );
    for (const [i, m] of r.manifests.entries()) {
      expect(m.shotSpecDigest).toBe(shots[i]!.shotSpecDigest);
      expect(m.blueprintDigest).toBe(sidecar.blueprintDigest);
      expect(m.planDigest).toBe(r.plan.planDigest);
      expect(m.catalogDigest).toBe(r.catalog.catalogDigest);
      expect(m.parentManifestDigest).toBeNull();
    }
  });

  it('orders entries by D-196 role, then rank, with the right roles and keys', () => {
    const m = manifestOf(run(), 1, 1)!;
    expect(m.entries.map((e) => [e.slotRole, e.assetRef.assetRole, e.rank])).toEqual([
      ['start_frame', 'start_keyframe', 1],
      ['character', 'character_canonical', 2],
      ['character', 'character_look', 3],
      ['location', 'location_reference', 4],
      ['product', 'prop_reference', 5],
      ['style', 'style_reference', 6],
    ]);
    expect(m.entries[1]!.binding).toEqual({
      kind: 'local_managed_asset',
      referenceId: 'koc_reference_hoa_canonical',
      referenceRevision: 1,
    });
    expect(m.entries[0]!.binding).toEqual({ kind: 'managed_asset' });
  });

  it('collapses requirements on the same bytes into one entry', () => {
    const sidecar = sidecarOf();
    const base = completeCatalog(sidecar);
    const cafe = sha('koc_reference_cafe');
    const input: MaterialCatalogInput = {
      ...base,
      references: base.references.map((r) =>
        r.id === 'koc_reference_style' ? { ...r, assetSha256: cafe } : r,
      ),
      library: base.library.map((row) =>
        row.assetId === 'external_style' ? { ...row, sha256: cafe } : row,
      ),
    };
    const r = run(sidecar, input);
    const m = manifestOf(r, 1, 1)!;
    const shared = m.entries.filter((e) => e.assetRef.sha256 === cafe);
    expect(shared).toHaveLength(1);
    expect(shared[0]!.slotRole).toBe('location');
    expect(shared[0]!.requirementIds.sort()).toEqual(
      [
        requirement(r, 1, 1, 'location').requirementId,
        requirement(r, 1, 1, 'style').requirementId,
      ].sort(),
    );
  });

  it('status: complete, incomplete, blocked', () => {
    const r = run();
    expect(manifestOf(r, 1, 1)!.status).toBe('complete');
    expect(manifestOf(r, 1, 2)!.status).toBe('incomplete');
    expect(manifestOf(r, 3, 1)!.status).toBe('blocked');
    expect(r.plan.findings).toContainEqual(
      expect.objectContaining({ code: 'CHARACTER_WITHOUT_IDENTITY', severity: 'ERROR' }),
    );
  });

  it('Q-B4: `other` gets a finding and no entry; the shot and the plan continue', () => {
    const r = run();
    const other = requirement(r, 1, 1, 'other');
    const m = manifestOf(r, 1, 1)!;
    expect(m.status).toBe('complete');
    expect(m.unsupportedRequirementIds).toEqual([other.requirementId]);
    expect(m.unresolvedRequirementIds).not.toContain(other.requirementId);
    expect(m.entries.some((e) => e.requirementIds.includes(other.requirementId))).toBe(false);
    expect(matchOf(r, 1, 1, 'other').state).toBe('no_role');
    expect(r.plan.findings).toContainEqual(
      expect.objectContaining({
        code: 'REQUIREMENT_KIND_NO_ROLE',
        requirementIds: [other.requirementId],
      }),
    );
    expect(itemsFor(r, other.requirementId)).toEqual([]);
    expect(validateMaterialPlan(r.plan)).toStrictEqual(r.plan);
  });

  it('is deterministic, digest-bound and detached', () => {
    const sidecar = sidecarOf();
    const input = completeCatalog(sidecar);
    const snapshot = JSON.stringify(input);
    const a = run(sidecar, input);
    const b = run(sidecar, input);
    expect(a).toStrictEqual(b);
    expect(JSON.stringify(input)).toBe(snapshot);
    const m = a.manifests[0]!;
    const changed = { ...m, status: 'incomplete' as const };
    expect(
      editorSha256(
        Object.fromEntries(Object.entries(changed).filter(([k]) => k !== 'manifestDigest')),
      ),
    ).not.toBe(m.manifestDigest);
    expectRefusal(() => validateMaterialManifest(changed), 'DIGEST_MISMATCH');
    expectRefusal(
      () => validateMaterialPlan({ ...a.plan, items: a.plan.items.slice(1) }),
      'DIGEST_MISMATCH',
    );
    // Mutating an output never reaches the inputs or another output.
    (a.manifests[0]!.entries[0]!.assetRef as { assetId: string }).assetId = 'tampered';
    a.catalog.entries[0]!.label = 'tampered';
    expect(JSON.stringify(input)).toBe(snapshot);
    expect(b.manifests[0]!.entries[0]!.assetRef.assetId).not.toBe('tampered');
    expect(input.library.some((row) => row.label === 'tampered')).toBe(false);
  });

  it('refuses a tampered or invalid blueprint by name', () => {
    const sidecar = sidecarOf();
    expectRefusal(
      () =>
        materialEnginePlan(
          { ...sidecar, blueprintDigest: '0'.repeat(64) },
          completeCatalog(sidecar),
        ),
      'BLUEPRINT_INVALID',
    );
    expectRefusal(
      () => materialEnginePlan({ nope: true }, completeCatalog(sidecar)),
      'BLUEPRINT_INVALID',
    );
    expectRefusal(
      () => run(sidecar, { ...completeCatalog(sidecar), projectId: 'bad/id' }),
      'PROJECT_INVALID',
    );
  });
});

describe('catalog', () => {
  it('excludes what cannot be a boundary-safe reference, and counts it', () => {
    const sidecar = sidecarOf();
    const base = completeCatalog(sidecar);
    const input: MaterialCatalogInput = {
      ...base,
      references: base.references.map((r) =>
        r.id === 'koc_reference_cup' ? { ...r, archived: true } : r,
      ),
      library: [
        ...base.library,
        { ...generated('asset_bad', 'x'), assetId: 'bad id' },
        { ...generated('asset_gif', 'y'), mimeType: 'image/gif' },
        { ...generated('asset_other', 'z'), projectId: 'project_other' },
      ],
    };
    const catalog = buildMaterialCatalog(input);
    expect(catalog.excluded).toEqual([
      { origin: 'library_generated', reason: 'id_unsafe', count: 1 },
      { origin: 'library_generated', reason: 'media_unsupported', count: 1 },
      { origin: 'library_generated', reason: 'other_project', count: 1 },
      { origin: 'library_upload', reason: 'reference_archived', count: 1 },
    ]);
    expect(catalog.entries.some((e) => e.label === 'Ly cà phê')).toBe(false);
  });

  it('places character identity only through a library row that matches the reference bytes', () => {
    const sidecar = sidecarOf();
    const base = completeCatalog(sidecar);
    const mismatch = buildMaterialCatalog({
      ...base,
      library: base.library.map((row) =>
        row.assetId === 'external_hoa_canonical' ? { ...row, sha256: sha('other') } : row,
      ),
    });
    expect(mismatch.characters.find((c) => c.characterId === HOA)?.state).toBe(
      'canonical_not_in_library',
    );
    const archived = buildMaterialCatalog({
      ...base,
      references: base.references.map((r) =>
        r.id === 'koc_reference_hoa_canonical' ? { ...r, archived: true } : r,
      ),
    });
    expect(archived.characters.find((c) => c.characterId === HOA)?.state).toBe(
      'canonical_reference_archived',
    );
  });
});

describe('capability fit (acceptance 8, PO Q-B5)', () => {
  const target = (model: string) => ({
    providerId: 'google_flow',
    model,
    mediaType: 'video' as const,
  });

  it('projects every entry on a wide route, in the Studio slot-key format', () => {
    const r = run();
    const m = manifestOf(r, 1, 1)!;
    const before = JSON.stringify(m);
    const fit = fitManifestToCapability(m, [PROVIDER], target('Omni Wide'));
    expect(JSON.stringify(m)).toBe(before);
    expect(fit).toMatchObject({ refusal: null, startFrameKey: 'asset_frame_s1_1', dropped: [] });
    expect(fit.referenceSlots).toEqual([
      { role: 'character', key: 'koc_reference_hoa_canonical' },
      { role: 'character', key: 'koc_reference_hoa_aodai' },
      { role: 'location', key: 'koc_reference_cafe' },
      { role: 'product', key: 'koc_reference_cup' },
      { role: 'style', key: 'koc_reference_style' },
    ]);
    const generatedLook = fitManifestToCapability(
      manifestOf(r, 2, 1)!,
      [PROVIDER],
      target('Omni Wide'),
    );
    expect(generatedLook.referenceSlots).toContainEqual({
      role: 'character',
      key: 'asset_hoa_jacket',
    });
  });

  it('drops preferred unlocked entries by rank, each with the matcher reason', () => {
    const script = JSON.parse(CONTINUITY_SCRIPT) as {
      scenes: Array<{ shots: unknown[] }>;
    };
    const [first] = script.scenes;
    const single = JSON.stringify({
      ...script,
      scenes: [{ ...first, shots: first?.shots.slice(0, 1) }],
    });
    const sidecar = sidecarOf(single);
    const r = run(sidecar);
    const m = r.manifests[0]!;
    expect(m.entries.every((e) => e.lock !== 'continuity')).toBe(true);
    const fit = fitManifestToCapability(m, [PROVIDER], target('Omni Small'));
    expect(fit.refusal).toBeNull();
    // Start frame counts as one image: 6 → 3 by dropping style, prop, location.
    expect(
      fit.dropped.map(
        (d) => m.entries.find((e) => e.catalogEntryId === d.catalogEntryId)!.slotRole,
      ),
    ).toEqual(['style', 'product', 'location']);
    expect(fit.dropped.map((d) => d.reason)).toEqual([
      'reference_media_count:image:6',
      'reference_media_count:image:5',
      'reference_media_count:image:4',
    ]);
    expect(fit.startFrameKey).toBe('asset_frame_s1_1');
    expect(fit.referenceSlots.map((s) => s.role)).toEqual(['character', 'character']);
  });

  it('refuses by name when a locked or required entry would have to go', () => {
    // Shot 1.1: start frame (required), identity (identity lock) and the rest continuity-locked
    // with shot 1.2, so nothing may be dropped.
    const m = manifestOf(run(), 1, 1)!;
    expect(m.entries.every((e) => e.lock !== 'none' || e.necessity === 'required')).toBe(true);
    const fit = fitManifestToCapability(m, [PROVIDER], target('Omni Small'));
    expect(fit.refusal).toEqual({
      reason: 'REQUIRED_REFERENCE_EXCEEDS_CAPACITY',
      detail: 'reference_media_count:image:6',
    });
    expect(fit.dropped).toEqual([]);
    expect(fit.referenceSlots).toEqual([]);
    expect(fit.startFrameKey).toBeNull();
  });

  it('refuses unknown routes, undeclared quotas and unsupported reference kinds', () => {
    const m = manifestOf(run(), 1, 1)!;
    expect(fitManifestToCapability(m, [PROVIDER], target('Nope')).refusal).toEqual({
      reason: 'CAPABILITY_REFUSED',
      detail: 'model_route:unknown',
    });
    expect(fitManifestToCapability(m, [], target('Omni Wide')).refusal?.detail).toBe(
      'model_route:unknown',
    );
    expect(fitManifestToCapability(m, [PROVIDER], target('Omni Unknown')).refusal).toEqual({
      reason: 'CAPABILITY_REFUSED',
      detail: 'reference_media_type:image',
    });
    const managedOnly = {
      ...PROVIDER,
      capabilities: PROVIDER.capabilities.map((c) => ({
        ...c,
        referenceInputs: ['managed_asset' as const],
      })),
    };
    expect(fitManifestToCapability(m, [managedOnly], target('Omni Wide')).refusal?.detail).toBe(
      'reference_input:local_managed_asset',
    );
  });

  it('runs through the service for every manifest', () => {
    const sidecar = sidecarOf();
    const r = materialEnginePlan(sidecar, completeCatalog(sidecar), {
      fit: { providers: [PROVIDER], ...target('Omni Wide') },
    });
    expect(r.fits).toHaveLength(r.manifests.length);
    expect(r.fits!.map((f) => f.manifestDigest)).toEqual(r.manifests.map((m) => m.manifestDigest));
    expect(run().fits).toBeNull();
  });
});

// Type-level guard: the outputs are the contract types.
export type _Outputs = [MaterialPlanV1, MaterialManifestV1];
