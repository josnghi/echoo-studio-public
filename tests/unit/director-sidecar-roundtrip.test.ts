import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { directorIntake } from '../../packages/application/src/director-intake-service';
import {
  MAX_IMPORTED_SCENES,
  parseStudioScriptImport,
} from '../../packages/application/src/studio-script-import';
import {
  DIRECTOR_MAX_SCENES,
  DIRECTOR_MAX_SHOTS,
  DIRECTOR_MAX_SHOTS_PER_SCENE,
  DIRECTOR_TICKS_PER_SECOND,
  DirectorBlueprintError,
  type DirectorBlueprintReason,
  type ShotSpecV1,
} from '../../packages/contracts/src/director-blueprint';
import {
  MAX_SHOTS_PER_CONTENT,
  MAX_SHOTS_PER_SCENE,
  type ProviderCapabilityView,
  type StudioCharacterView,
} from '../../packages/contracts/src/index';
import type { ProductionScopeRefV1 } from '../../packages/contracts/src/production-boundary';
import {
  buildDirectorBlueprintSidecar,
  computeShotSpecDigest,
  directorSecondsToTicks,
  parseDirectorSourceValue,
  projectPreview,
  reconstructSourceValue,
  toShotIntentSnapshotRef,
  validateDirectorBlueprintSidecar,
} from '../../packages/domain/src/director-sidecar';
import { canonicalEditorJson } from '../../packages/domain/src/editor-canonical';
import { MEDIA_PROBE_CONTAINER_TIMEBASE } from '../../packages/domain/src/media-probe';
import { validateShotIntentSnapshotRef } from '../../packages/domain/src/production-boundary';

const character: StudioCharacterView = {
  contractVersion: 1,
  id: 'studio_character_11111111111111111111111111111111',
  projectId: 'project_11111111111111111111111111111111',
  name: 'Tiểu Hoa',
  invariantTraits: 'Tóc đen',
  canonicalReferenceId: 'koc_reference_11111111111111111111111111111111',
  lookReferenceIds: [],
  projectCount: 1,
  revision: 1,
  createdAt: '2026-09-09T00:00:00.000Z',
  updatedAt: '2026-09-09T00:00:00.000Z',
};
const provider: ProviderCapabilityView = {
  contractVersion: 1,
  id: 'google_flow',
  displayName: 'Google Flow',
  kind: 'browser_rpa',
  supported: true,
  capabilities: [
    {
      mediaType: 'video',
      aspectRatios: ['9:16'],
      durations: ['8s', '10s'],
      resolutions: ['720p'],
      models: ['Omni 1.2 Flash'],
      batchCounts: [1],
      spendsMoney: true,
    },
  ],
  costModel: { kind: 'subscription_credit', unit: 'credit', billable: true },
  readiness: { state: 'unknown', reason: 'not_checked', checkedAt: null },
};
const options = { characters: [character], providers: [provider], existingSceneCount: 3 };
const template = (name: string) => readFileSync(path.join(process.cwd(), 'docs', name), 'utf8');
const V1 = template('ECHOO_SCRIPT_V1.template.json');
const V2 = template('ECHOO_SCRIPT_V2.template.json');

/** Unknown keys at every level, `director` objects, and source orders unlike playback order. */
const RICH_V2 = JSON.stringify({
  schema_version: 'echoo-script-v2',
  x_root: { nested: [1, 'a', null, true, { deep: -0 }] },
  '': 'empty key',
  content: { title: 'Giàu', target_duration_sec: 20, x_content: 2.5 },
  scenes: [
    {
      order: 2,
      narrative: 'n'.repeat(600),
      character_hints: ['Tiểu Hoa', ' Minh '],
      reference_requirements: [
        { type: 'location', label: 'Phố cổ', x_req: [1] },
        { type: 'product', x_only: true },
      ],
      director: { location: 'Phố cổ', props: ['Ô'], intent_flags: ['offscreen_speaker'], extra: 1 },
      shots: [
        {
          order: 2,
          duration_sec: 4,
          visual_description: 'B',
          dialogue: 'Lan: Chào!',
          director: { shot_size: 'insert', wardrobe: ['Áo dài'] },
          x_shot: 'kept',
        },
        { order: 1, duration_sec: 8, visual_description: 'A', camera: 'Wide shot' },
      ],
      x_scene: { a: 1 },
    },
    { order: 1, title: 'Một', shots: [{ order: 1, duration_sec: 12, visual_description: 'C' }] },
  ],
});
const RICH_V1 = JSON.stringify({
  schema_version: 'echoo-script-v1',
  content: { title: 'Giàu v1', mystery: true },
  scenes: [
    {
      order: 2,
      duration_sec: 8,
      visual_description: 'Hai',
      shots: [{ ignored: 'v1 counts this as one unknown key' }],
      director: { shot_size: 'wide' },
    },
    { order: 1, duration_sec: 8, visual_description: 'Một', camera: '', title: '' },
  ],
});
const fenced = (text: string) => [
  `\`\`\`json\n${text}\n\`\`\``,
  `\`\`\`\n${text}\n\`\`\``,
  `\`\`\`JSON ${text} \`\`\``,
  `\uFEFF\`\`\`json\n${text}\n\`\`\``,
  `\n\n  ${text}  \n`,
  `\uFEFF${text}`,
];
const SOURCES: Record<string, string> = {
  v1Template: V1,
  v2Template: V2,
  richV1: RICH_V1,
  richV2: RICH_V2,
  ...Object.fromEntries(fenced(V2).map((text, index) => [`v2Fenced${String(index)}`, text])),
  ...Object.fromEntries(
    fenced(RICH_V1).map((text, index) => [`richV1Fenced${String(index)}`, text]),
  ),
};

function reasonOf(run: () => unknown): DirectorBlueprintReason | 'no error' | 'other error' {
  try {
    run();
    return 'no error';
  } catch (error) {
    return error instanceof DirectorBlueprintError
      ? (error.reasons[0]?.reason ?? 'other error')
      : 'other error';
  }
}
function objectRefs(value: unknown, refs = new Set<object>()): Set<object> {
  if (value && typeof value === 'object' && !refs.has(value)) {
    refs.add(value);
    for (const child of Object.values(value)) objectRefs(child, refs);
  }
  return refs;
}
const sharesRefs = (left: unknown, right: unknown) => {
  const leftRefs = objectRefs(left);
  return [...objectRefs(right)].some((ref) => leftRefs.has(ref));
};

describe('WS-M09A sidecar — lossless round trip (acceptance 1)', () => {
  for (const [name, text] of Object.entries(SOURCES))
    it(`${name}: reconstructs the parsed value, projects the M06 preview, hashes the bytes`, () => {
      const { preview, sidecar } = directorIntake(text, options);
      expect(canonicalEditorJson(reconstructSourceValue(sidecar))).toBe(
        canonicalEditorJson(parseDirectorSourceValue(text)),
      );
      const m06 = parseStudioScriptImport(text, [character], [provider], 3);
      expect(projectPreview(sidecar)).toStrictEqual(m06);
      expect(preview).toStrictEqual(m06);
      expect(sidecar.sourceDigest).toBe(
        createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex'),
      );
    });

  it('keeps every unknown key the preview only counts, including `director`', () => {
    const { preview, sidecar } = directorIntake(RICH_V2, options);
    // root 2, content 1, scene 2, requirements 2, shot 2.
    expect(preview.unknownKeyCount).toBe(9);
    expect(sidecar.rootExtensions).toEqual({
      x_root: { nested: [1, 'a', null, true, { deep: 0 }] },
      '': 'empty key',
    });
    const scene2 = sidecar.scenes.find((scene) => scene.sceneOrder === 2);
    expect(Object.keys(scene2?.extensions ?? {}).sort()).toEqual(['director', 'x_scene']);
    expect(scene2?.shots.map((shot) => [shot.shotOrder, shot.sourceIndex])).toEqual([
      [1, 1],
      [2, 0],
    ]);
    expect(scene2?.shots[1]?.extensions).toEqual({
      director: { shot_size: 'insert', wardrobe: ['Áo dài'] },
      x_shot: 'kept',
    });
    // Playback order in the sidecar; document order in the preview.
    expect(sidecar.scenes.map((scene) => [scene.sceneOrder, scene.sourceIndex])).toEqual([
      [1, 1],
      [2, 0],
    ]);
    expect(preview.scenes.map((scene) => scene.sceneOrder)).toEqual([2, 1]);
  });

  it('derives needs, inherited flags and camera from scene and shot director objects', () => {
    const { sidecar } = directorIntake(RICH_V2, options);
    const shot = sidecar.scenes[1]?.shots[1];
    expect(shot).toMatchObject({
      camera: { text: '', shotSize: 'insert', movement: null, angle: null },
      directorIntentFlags: ['offscreen_speaker'],
      needs: {
        characters: ['Tiểu Hoa', 'Minh'],
        locations: ['Phố cổ'],
        props: ['Ô'],
        wardrobe: ['Áo dài'],
      },
    });
    expect(sidecar.scenes[1]?.directorNotes).toMatchObject({ location: 'Phố cổ', props: ['Ô'] });
  });
});

describe('WS-M09A sidecar — identity, digests, detachment (acceptance 3, 4)', () => {
  it('is deterministic: identical digests and shotSpecIds for the same input', () => {
    const first = directorIntake(RICH_V2, options).sidecar;
    const second = directorIntake(RICH_V2, options).sidecar;
    expect(second).toStrictEqual(first);
    expect(second.blueprintDigest).toBe(first.blueprintDigest);
    const ids = first.scenes.flatMap((scene) => scene.shots.map((shot) => shot.shotSpecId));
    const prefix = first.sourceDigest.slice(0, 16);
    expect(ids).toEqual([`shs_${prefix}_1_1`, `shs_${prefix}_2_1`, `shs_${prefix}_2_2`]);
    expect(validateDirectorBlueprintSidecar(first)).toStrictEqual(first);
  });

  it('gives v1 one implicit spec per scene and v2 one spec per shot, in order', () => {
    const v1 = directorIntake(V1, options).sidecar;
    expect(v1.scenes.map((scene) => scene.shots.length)).toEqual([1, 1, 1]);
    for (const scene of v1.scenes)
      expect(scene.shots[0]).toMatchObject({
        implicit: true,
        studioShotId: null,
        shotOrder: 1,
        sourceIndex: null,
        shotSpecRevision: 1,
      });
    const v2 = directorIntake(V2, options).sidecar;
    expect(
      v2.scenes.flatMap((scene) =>
        scene.shots.map((shot) => [
          shot.sceneOrder,
          shot.shotOrder,
          shot.implicit,
          shot.studioShotId,
        ]),
      ),
    ).toEqual([
      [1, 1, false, null],
      [1, 2, false, null],
      [2, 1, false, null],
      [2, 2, false, null],
    ]);
  });

  it('changes a spec digest when any spec field changes', () => {
    const spec = directorIntake(RICH_V2, options).sidecar.scenes[1]?.shots[1] as ShotSpecV1;
    const original = computeShotSpecDigest(spec);
    expect(original).toBe(spec.shotSpecDigest);
    const mutate = (value: unknown): unknown => {
      if (typeof value === 'string') return `${value}x`;
      if (typeof value === 'number') return value + 1;
      if (typeof value === 'boolean') return !value;
      if (value === null) return 'x';
      if (Array.isArray(value)) return [...(value as unknown[]), 'x'];
      return { ...(value as object), x: 1 };
    };
    for (const key of Object.keys(spec).filter((k) => k !== 'shotSpecDigest')) {
      const changed: ShotSpecV1 = { ...spec, [key]: mutate(spec[key as keyof ShotSpecV1]) };
      expect(computeShotSpecDigest(changed), key).not.toBe(original);
    }
    const sidecar = directorIntake(RICH_V2, options).sidecar;
    const tampered = structuredClone(sidecar);
    if (tampered.scenes[0]?.shots[0]) tampered.scenes[0].shots[0].visualDescription = 'changed';
    expect(reasonOf(() => validateDirectorBlueprintSidecar(tampered))).toBe('DIGEST_MISMATCH');
  });

  it('shares no references with its inputs or between projections', () => {
    const value = parseDirectorSourceValue(RICH_V2);
    const preview = parseStudioScriptImport(RICH_V2, [character], [provider], 3);
    const sidecar = buildDirectorBlueprintSidecar({ sourceText: RICH_V2, value, preview });
    expect(sharesRefs(sidecar, value)).toBe(false);
    expect(sharesRefs(sidecar, preview)).toBe(false);
    expect(sharesRefs(reconstructSourceValue(sidecar), sidecar)).toBe(false);
    expect(sharesRefs(projectPreview(sidecar), sidecar)).toBe(false);
    const { preview: servicePreview, sidecar: serviceSidecar } = directorIntake(RICH_V2, options);
    expect(sharesRefs(servicePreview, options)).toBe(false);
    expect(sharesRefs(serviceSidecar, options)).toBe(false);
    (value as { content: { title: string } }).content.title = 'mutated';
    expect(sidecar.content.title).toBe('Giàu');
  });
});

describe('WS-M09A sidecar — bounds (acceptance 6)', () => {
  it('pins its bounds to the M06 import bounds', () => {
    expect(DIRECTOR_MAX_SCENES).toBe(MAX_IMPORTED_SCENES);
    expect(DIRECTOR_MAX_SHOTS_PER_SCENE).toBe(MAX_SHOTS_PER_SCENE);
    expect(DIRECTOR_MAX_SHOTS).toBe(MAX_SHOTS_PER_CONTENT);
  });

  it('accepts 100 v1 scenes and 400 v2 shots', () => {
    const v1 = JSON.stringify({
      schema_version: 'echoo-script-v1',
      content: { title: 'Max' },
      scenes: Array.from({ length: 100 }, (_, i) => ({
        order: i + 1,
        duration_sec: 8,
        visual_description: `S${String(i)}`,
      })),
    });
    expect(directorIntake(v1, options).sidecar.scenes).toHaveLength(100);
    const v2 = JSON.stringify({
      schema_version: 'echoo-script-v2',
      content: { title: 'Max' },
      scenes: Array.from({ length: 100 }, (_, i) => ({
        order: i + 1,
        shots: Array.from({ length: 4 }, (_, j) => ({
          order: j + 1,
          duration_sec: 8,
          visual_description: `S${String(i)}.${String(j)}`,
        })),
      })),
    });
    const sidecar = directorIntake(v2, options).sidecar;
    expect(sidecar.scenes.reduce((n, scene) => n + scene.shots.length, 0)).toBe(
      MAX_SHOTS_PER_CONTENT,
    );
  });

  it('refuses oversize input by name', () => {
    const preview = parseStudioScriptImport(V2, [], [], 0);
    const build = (value: unknown) => () =>
      buildDirectorBlueprintSidecar({ sourceText: 'x', value, preview });
    const scenes = (count: number, shots: number) =>
      Array.from({ length: count }, (_, i) => ({
        order: i + 1,
        shots: Array.from({ length: shots }, (_, j) => ({
          order: j + 1,
          duration_sec: 1,
          visual_description: 'v',
        })),
      }));
    const doc = (s: unknown[]) => ({
      schema_version: 'echoo-script-v2',
      content: { title: 't' },
      scenes: s,
    });
    expect(reasonOf(build(doc(scenes(101, 1))))).toBe('TOO_MANY_SCENES');
    expect(reasonOf(build(doc(scenes(1, 21))))).toBe('TOO_MANY_SHOTS_IN_SCENE');
    expect(reasonOf(build(doc(scenes(21, 20))))).toBe('TOO_MANY_SHOTS');
    expect(reasonOf(() => parseDirectorSourceValue(' '.repeat(256 * 1024 + 1)))).toBe(
      'SOURCE_TOO_LARGE',
    );
    const big = structuredClone(directorIntake(V2, options).sidecar);
    big.rootExtensions = { x: 'x'.repeat(5 * 1024 * 1024) };
    expect(reasonOf(() => validateDirectorBlueprintSidecar(big))).toBe('SIDECAR_TOO_LARGE');
  });

  it('refuses a non-finite number M06 accepts, by name (WS-M09A-KI1)', () => {
    const text = V2.replace('"schema_version"', '"x_huge": 1e400, "schema_version"');
    expect(() => parseStudioScriptImport(text, [], [], 0)).not.toThrow();
    expect(reasonOf(() => directorIntake(text, options))).toBe('NON_FINITE_NUMBER');
  });
});

describe('WS-M09A snapshot builder (acceptance 7)', () => {
  const scope = (patch: Partial<ProductionScopeRefV1> = {}): ProductionScopeRefV1 => ({
    schemaVersion: 1,
    workspaceId: 'workspace_1',
    projectId: 'project_1',
    contentId: 'content_1',
    scopeKind: 'shot',
    sceneOrder: 2,
    shotId: 'studio_shot_1',
    takeAssetId: null,
    assemblyId: null,
    contentRevision: 1,
    scriptRevision: 1,
    ...patch,
  });
  const rich = () => directorIntake(RICH_V2, options).sidecar;

  it('emits a snapshot that passes validateShotIntentSnapshotRef unchanged', () => {
    const spec = rich().scenes[1]?.shots[1] as ShotSpecV1;
    const snapshot = toShotIntentSnapshotRef(spec, scope(), { aspectRatio: '9:16', fps: 30 });
    expect(validateShotIntentSnapshotRef(snapshot)).toStrictEqual(snapshot);
    expect(snapshot).toMatchObject({
      shotSpecId: spec.shotSpecId,
      shotSpecRevision: 1,
      targetDurationTicks: '4000000',
      aspectRatio: '9:16',
      fps: 30,
      audioConstraint: 'synchronized_dialogue',
    });
    expect(snapshot.intentFlags).toEqual(spec.directorIntentFlags);
    // No creative text crosses the boundary (audit R3).
    const serialized = canonicalEditorJson(snapshot);
    for (const words of ['Lan', 'Chào', 'Phố cổ', 'Áo dài', 'B'])
      expect(serialized).not.toContain(`"${words}`);
  });

  it('derives the audio constraint and copies flags 1:1', () => {
    const doc = (shot: Record<string, unknown>) =>
      JSON.stringify({
        schema_version: 'echoo-script-v2',
        content: { title: 't' },
        scenes: [
          { order: 1, shots: [{ order: 1, duration_sec: 8, visual_description: 'v', ...shot }] },
        ],
      });
    const snapshot = (shot: Record<string, unknown>) =>
      toShotIntentSnapshotRef(
        directorIntake(doc(shot), options).sidecar.scenes[0]?.shots[0] as ShotSpecV1,
        scope({ sceneOrder: 1 }),
        { aspectRatio: '16:9', fps: 24 },
      );
    expect(snapshot({}).audioConstraint).toBe('ambient_bed_allowed');
    expect(snapshot({ voice_over: 'Biển' }).audioConstraint).toBe('voiceover_driven');
    const silent = snapshot({
      dialogue: 'A: b',
      director: { intent_flags: ['silent_visual_only', 'intentional_jump_cut'] },
    });
    expect(silent.audioConstraint).toBe('silent_visual_only');
    expect(silent.intentFlags).toEqual(['intentional_jump_cut', 'silent_visual_only']);
  });

  it('refuses an implicit spec, a mismatched scope and a tampered spec by name', () => {
    const implicit = directorIntake(V1, options).sidecar.scenes[0]?.shots[0] as ShotSpecV1;
    expect(
      reasonOf(() =>
        toShotIntentSnapshotRef(implicit, scope({ sceneOrder: 1 }), {
          aspectRatio: '9:16',
          fps: 30,
        }),
      ),
    ).toBe('IMPLICIT_SHOT_NOT_MATERIALIZED');
    const spec = rich().scenes[1]?.shots[1] as ShotSpecV1;
    const build =
      (s: ProductionScopeRefV1, candidate: ShotSpecV1 = spec) =>
      () =>
        toShotIntentSnapshotRef(candidate, s, { aspectRatio: '9:16', fps: 30 });
    expect(reasonOf(build(scope({ sceneOrder: 1 })))).toBe('SCOPE_MISMATCH');
    expect(reasonOf(build(scope({ scopeKind: 'scene', shotId: null })))).toBe('SCOPE_MISMATCH');
    expect(reasonOf(build(scope(), { ...spec, durationSeconds: 5 }))).toBe('DIGEST_MISMATCH');
    const bound = { ...spec, studioShotId: 'studio_shot_9' };
    const rebound = { ...bound, shotSpecDigest: computeShotSpecDigest(bound) };
    expect(reasonOf(build(scope(), rebound))).toBe('SCOPE_MISMATCH');
    expect(reasonOf(build(scope({ shotId: 'studio_shot_9' }), rebound))).toBe('no error');
    expect(reasonOf(build(scope({ scopeKind: 'take', takeAssetId: 'asset_1' })))).toBe('no error');
  });
});

describe('WS-M09A microsecond ticks (PO Q1)', () => {
  it('uses the media-probe container timebase', () => {
    expect(DIRECTOR_TICKS_PER_SECOND).toBe(1_000_000n);
    expect(BigInt(MEDIA_PROBE_CONTAINER_TIMEBASE.den)).toBe(DIRECTOR_TICKS_PER_SECOND);
    expect(MEDIA_PROBE_CONTAINER_TIMEBASE.num).toBe(1);
  });

  it('converts exactly and refuses sub-microsecond values by name', () => {
    const cases: Array<[number | string, string]> = [
      [8, '8000000'],
      [86_400, '86400000000'],
      ['0.5', '500000'],
      ['1.000001', '1000001'],
      [0.000001, '1'],
      ['1e-6', '1'],
      ['1.5000000', '1500000'],
      ['2.5E3', '2500000000'],
      ['1.0000001', 'DURATION_NOT_WHOLE_MICROSECONDS'],
      [1e-7, 'DURATION_NOT_WHOLE_MICROSECONDS'],
      [0.1 + 0.2, 'DURATION_NOT_WHOLE_MICROSECONDS'],
      ['1e-999999', 'DURATION_NOT_WHOLE_MICROSECONDS'],
      [0, 'DURATION_OUT_OF_RANGE'],
      ['0.0000001e1', '1'],
      [-1, 'DURATION_OUT_OF_RANGE'],
      [Number.NaN, 'DURATION_OUT_OF_RANGE'],
      [Number.POSITIVE_INFINITY, 'DURATION_OUT_OF_RANGE'],
      ['1e14', 'DURATION_OUT_OF_RANGE'],
      ['abc', 'DURATION_OUT_OF_RANGE'],
    ];
    for (const [input, expected] of cases) {
      const outcome = /^\d+$/u.test(expected)
        ? directorSecondsToTicks(input)
        : reasonOf(() => directorSecondsToTicks(input));
      expect(outcome, String(input)).toBe(expected);
    }
  });
});
