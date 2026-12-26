import { describe, expect, it } from 'vitest';
import { materialEnginePlan } from '../../packages/application/src/material-engine-service';
import {
  deriveContinuity,
  isManifestStale,
  type ContinuityShotInput,
} from '../../packages/domain/src/material-consistency';
import {
  buildMaterialCatalog,
  type MaterialCatalogInput,
} from '../../packages/domain/src/material-planner';
import { completeCatalog, generated, HOA, MINH, sha, sidecarOf } from '../fixtures/m09b/materials';

const run = () => {
  const sidecar = sidecarOf();
  const input = completeCatalog(sidecar);
  return { sidecar, input, result: materialEnginePlan(sidecar, input) };
};
const manifestOf = (r: ReturnType<typeof run>['result'], scene: number, shot: number) =>
  r.manifests.find((m) => m.sceneOrder === scene && m.shotOrder === shot)!;

describe('continuity across shots (acceptance 6)', () => {
  it('one character keeps one identity, locked in every manifest', () => {
    const { result } = run();
    const identities = result.manifests.flatMap((m) =>
      m.entries.filter((e) => e.continuityGroupId === `char:${HOA}`),
    );
    expect(identities.length).toBe(5);
    expect(new Set(identities.map((e) => e.assetRef.sha256)).size).toBe(1);
    expect(
      identities.every(
        (e) => e.lock === 'identity' && e.assetRef.assetRole === 'character_canonical',
      ),
    ).toBe(true);
    const minh = manifestOf(result, 1, 2).entries.find(
      (e) => e.continuityGroupId === `char:${MINH}`,
    );
    expect(minh?.lock).toBe('identity');
  });

  it('material shared by shots of one scene is continuity-locked; a one-shot use is not', () => {
    const { result } = run();
    for (const shot of [1, 2]) {
      const m = manifestOf(result, 1, shot);
      const prop = m.entries.find((e) => e.slotRole === 'product')!;
      const look = m.entries.find((e) => e.assetRef.assetRole === 'character_look')!;
      expect(prop).toMatchObject({ lock: 'continuity', continuityGroupId: 'prop:1:ly ca phe' });
      expect(look).toMatchObject({ lock: 'continuity', continuityGroupId: `wardrobe:1:${HOA}` });
      expect(m.entries.find((e) => e.slotRole === 'location')).toMatchObject({
        lock: 'continuity',
        continuityGroupId: 'location:1',
      });
    }
    const start = manifestOf(result, 1, 1).entries.find((e) => e.slotRole === 'start_frame')!;
    expect(start).toMatchObject({ lock: 'none', continuityGroupId: null });
  });

  it('a wardrobe change inside a scene is a WARNING on that character group', () => {
    const { result } = run();
    const change = result.findings.filter((f) => f.code === 'WARDROBE_ASSET_CHANGES_IN_SCENE');
    expect(change).toHaveLength(1);
    expect(change[0]).toMatchObject({
      severity: 'WARNING',
      continuityGroupId: `wardrobe:2:${HOA}`,
      facts: { variants: 2 },
    });
    expect(change[0]!.shotSpecIds).toEqual(
      [manifestOf(result, 2, 1).shotSpecId, manifestOf(result, 2, 2).shotSpecId].sort(),
    );
    // Negative control: the same look across scene 1 is not a change.
    expect(change.some((f) => f.continuityGroupId === `wardrobe:1:${HOA}`)).toBe(false);
  });

  it('free-text continuity is reported as uncheckable, never interpreted', () => {
    const { result } = run();
    expect(result.findings.filter((f) => f.code === 'CONTINUITY_HINT_UNCHECKABLE')).toEqual([
      expect.objectContaining({
        severity: 'UNCERTAIN',
        shotSpecIds: [manifestOf(result, 1, 1).shotSpecId],
        facts: { hints: 1 },
      }),
    ]);
  });

  const shot = (
    id: string,
    sceneOrder: number,
    entries: ContinuityShotInput['entries'],
    flags: string[] = [],
  ): ContinuityShotInput => ({
    shotSpecId: id,
    sceneOrder,
    directorIntentFlags: flags,
    continuityHints: [],
    entries,
  });
  const location = (seed: string) => ({
    kind: 'location' as const,
    catalogEntryId: `mce_${seed}`,
    sha256: sha(seed),
    characterIds: [],
    subjectKey: seed,
  });

  it('reports a location change in a scene, lowered by location_flexible', () => {
    const changed = deriveContinuity([
      shot('a', 1, [location('cafe')]),
      shot('b', 1, [location('street')]),
    ]);
    expect(changed.findings).toEqual([
      expect.objectContaining({ code: 'LOCATION_ASSET_CHANGES_IN_SCENE', severity: 'WARNING' }),
    ]);
    const flexible = deriveContinuity([
      shot('a', 1, [location('cafe')]),
      shot('b', 1, [location('street')], ['location_flexible']),
    ]);
    expect(flexible.findings[0]).toMatchObject({
      severity: 'ADVISORY',
      facts: { downgradedByFlag: 'location_flexible', variants: 2 },
    });
    // Negative controls: the same place, two places in one shot, or two different scenes.
    expect(
      deriveContinuity([shot('a', 1, [location('cafe')]), shot('b', 1, [location('cafe')])])
        .findings,
    ).toEqual([]);
    expect(
      deriveContinuity([
        shot('a', 1, [location('cafe'), location('street')]),
        shot('b', 1, [location('cafe'), location('street')]),
      ]).findings,
    ).toEqual([]);
    expect(
      deriveContinuity([shot('a', 1, [location('cafe')]), shot('b', 2, [location('street')])])
        .findings,
    ).toEqual([]);
  });

  it('flags one character with two identity assets as ERROR', () => {
    const identity = (seed: string) => ({
      kind: 'character_identity' as const,
      catalogEntryId: `mce_${seed}`,
      sha256: sha(seed),
      characterIds: [HOA],
      subjectKey: 'tieu hoa',
    });
    const diverged = deriveContinuity([
      shot('a', 1, [identity('one')]),
      shot('b', 2, [identity('two')]),
    ]);
    expect(diverged.findings).toEqual([
      expect.objectContaining({
        code: 'IDENTITY_ASSET_DIVERGES',
        severity: 'ERROR',
        continuityGroupId: `char:${HOA}`,
      }),
    ]);
    expect(
      deriveContinuity([shot('a', 1, [identity('one')]), shot('b', 2, [identity('one')])]).findings,
    ).toEqual([]);
  });

  it('findings and locks do not depend on input order', () => {
    const shots = [
      shot('a', 1, [location('cafe')]),
      shot('b', 1, [location('street')]),
      shot('c', 1, [location('cafe')]),
    ];
    const forward = deriveContinuity(shots);
    const backward = deriveContinuity([...shots].reverse());
    expect(backward.findings).toEqual(forward.findings);
    expect(backward.assignments.get('a')).toEqual(forward.assignments.get('a'));
    expect(forward.assignments.get('a')).toEqual([
      { continuityGroupId: 'location:1', lock: 'continuity' },
    ]);
    expect(forward.assignments.get('b')).toEqual([
      { continuityGroupId: 'location:1', lock: 'none' },
    ]);
  });
});

describe('staleness (acceptance 7)', () => {
  const rebuilt = (input: MaterialCatalogInput) => buildMaterialCatalog(input);

  it('is false for the same or an unrelated change, true after each identity change', () => {
    const { input, result } = run();
    const m = manifestOf(result, 1, 1);
    expect(isManifestStale(m, result.catalog)).toBe(false);
    expect(isManifestStale(m, rebuilt(input))).toBe(false);
    const unrelated = rebuilt({
      ...input,
      library: [...input.library, generated('asset_new', 'Mới')],
    });
    expect(unrelated.catalogDigest).not.toBe(result.catalog.catalogDigest);
    expect(isManifestStale(m, unrelated)).toBe(false);

    const bump = rebuilt({
      ...input,
      references: input.references.map((r) =>
        r.id === 'koc_reference_hoa_canonical' ? { ...r, revision: 2 } : r,
      ),
    });
    const archived = rebuilt({
      ...input,
      references: input.references.map((r) =>
        r.id === 'koc_reference_cafe' ? { ...r, archived: true } : r,
      ),
    });
    const rehashed = rebuilt({
      ...input,
      references: input.references.map((r) =>
        r.id === 'koc_reference_cup' ? { ...r, assetSha256: sha('new cup') } : r,
      ),
      library: input.library.map((row) =>
        row.assetId === 'external_cup' ? { ...row, sha256: sha('new cup') } : row,
      ),
    });
    const removed = rebuilt({
      ...input,
      library: input.library.filter((row) => row.assetId !== 'external_style'),
    });
    const frameGone = rebuilt({ ...input, shotFrames: [] });
    for (const catalog of [bump, archived, rehashed, removed, frameGone])
      expect(isManifestStale(m, catalog)).toBe(true);
  });
});
