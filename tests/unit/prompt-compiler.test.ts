import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { promptEngineCompile } from '../../packages/application/src/prompt-engine-service';
import { DIRECTOR_LINT_SEVERITIES } from '../../packages/contracts/src/director-blueprint';
import { generationIntentSchema } from '../../packages/contracts/src/index';
import {
  PROMPT_FINDING_SEVERITIES,
  PROMPT_INTENT_MAX_CHARS,
  PromptEngineError,
  promptTargetV1Schema,
  type PromptPackageV1,
} from '../../packages/contracts/src/prompt-package';
import { toShotIntentSnapshotRef } from '../../packages/domain/src/director-sidecar';
import { canonicalEditorJson, editorSha256 } from '../../packages/domain/src/editor-canonical';
import {
  checkFieldAgainstPackage,
  compilePromptPackage,
  compilePromptPackages,
  isPromptPackageStale,
  PROMPT_PHRASES,
  validatePromptPackage,
} from '../../packages/domain/src/prompt-compiler';
import {
  CAFE_NOTE,
  CAST,
  compileFixture,
  FLOW,
  intake,
  material,
  OPTIONS,
  PRIVATE_NOTE,
  PROMPT_SCRIPT,
  promptCatalog,
  scopeFor,
  SHARED_NOTE,
  snapshotsFor,
  STORYBOARD_TARGET,
  UNKNOWN_PROVIDER,
  VIDEO_TARGET,
} from '../fixtures/m09c/materials';

const root = process.cwd();
const read = (relative: string) => readFileSync(path.join(root, relative), 'utf8');
const at = (packages: PromptPackageV1[], scene: number, shot: number) => {
  const pkg = packages.find((p) => p.lineage.sceneOrder === scene && p.lineage.shotOrder === shot);
  if (!pkg) throw new Error(`no package ${String(scene)}.${String(shot)}`);
  return pkg;
};
const reasonsOf = (fn: () => unknown) => {
  try {
    fn();
  } catch (error) {
    if (error instanceof PromptEngineError) return error.reasons.map((r) => r.reason);
    throw error;
  }
  return [];
};
/** The fixture script with one shot's JSON fields replaced. */
function variant(scene: number, shot: number, fields: Record<string, unknown>): string {
  const value = JSON.parse(PROMPT_SCRIPT) as {
    scenes: Array<{ shots: Array<Record<string, unknown>> }>;
  };
  Object.assign(value.scenes[scene - 1]!.shots[shot - 1]!, fields);
  return JSON.stringify(value);
}
function single(text: string, target = VIDEO_TARGET, scene = 1, shot = 1) {
  const sidecar = intake(text);
  const catalogInput = promptCatalog(sidecar);
  const m = material(sidecar, target, catalogInput);
  const manifest = m.manifests.find((x) => x.sceneOrder === scene && x.shotOrder === shot)!;
  const fit = m.fits!.find((f) => f.manifestDigest === manifest.manifestDigest)!;
  return {
    sidecar,
    m,
    manifest,
    fit,
    input: {
      sidecar,
      plan: m.plan,
      catalog: m.catalog,
      shot: { manifest, fit },
      providers: [FLOW],
      target,
      characters: CAST,
      references: catalogInput.references,
    },
  };
}

describe('determinism and lineage (acceptance 1, 2)', () => {
  it('compiles byte-identical packages twice and leaves the inputs untouched', () => {
    const first = compileFixture();
    const before = canonicalEditorJson(first.material);
    const second = compileFixture();
    expect(canonicalEditorJson(second.packages)).toBe(canonicalEditorJson(first.packages));
    expect(second.packages.map((p) => p.packageDigest)).toEqual(
      first.packages.map((p) => p.packageDigest),
    );
    expect(canonicalEditorJson(first.material)).toBe(before);
    for (const pkg of first.packages) expect(validatePromptPackage(pkg)).toStrictEqual(pkg);
  });

  it('records every input digest as lineage', () => {
    const { packages, material: m, sidecar } = compileFixture();
    for (const pkg of packages) {
      const manifest = m.manifests.find((x) => x.shotSpecId === pkg.lineage.shotSpecId)!;
      const fit = m.fits!.find((f) => f.manifestDigest === manifest.manifestDigest)!;
      const scene = sidecar.scenes.find((s) => s.sceneOrder === pkg.lineage.sceneOrder)!;
      expect(pkg.lineage).toMatchObject({
        blueprintDigest: sidecar.blueprintDigest,
        sceneSpecId: scene.sceneSpecId,
        sceneSpecDigest: scene.sceneSpecDigest,
        planDigest: m.plan.planDigest,
        catalogDigest: m.catalog.catalogDigest,
        manifestDigest: manifest.manifestDigest,
        fitDigest: fit.fitDigest,
        shotSpecDigest: manifest.shotSpecDigest,
      });
    }
  });

  it('refuses inputs whose digests do not chain (negative controls, one link at a time)', () => {
    const a = single(PROMPT_SCRIPT);
    const otherCatalog = { ...promptCatalog(a.sidecar), libraryComplete: false };
    const b = material(a.sidecar, VIDEO_TARGET, otherCatalog);
    expect(b.plan.planDigest).not.toBe(a.m.plan.planDigest);
    // plan and catalog from another run: the manifest's plan/catalog digests no longer match.
    expect(
      reasonsOf(() => compilePromptPackage({ ...a.input, plan: b.plan, catalog: b.catalog })),
    ).toEqual(['LINEAGE_MISMATCH']);
    // plan of one run with the catalog of another.
    expect(reasonsOf(() => compilePromptPackage({ ...a.input, catalog: b.catalog }))).toEqual([
      'LINEAGE_MISMATCH',
    ]);
    // a sidecar of another script.
    const other = intake(variant(1, 1, { generation_notes: 'Khác.' }));
    expect(reasonsOf(() => compilePromptPackage({ ...a.input, sidecar: other }))).toEqual([
      'LINEAGE_MISMATCH',
    ]);
    // a fit of another manifest.
    const otherFit = a.m.fits!.find((f) => f.manifestDigest !== a.manifest.manifestDigest)!;
    expect(
      reasonsOf(() =>
        compilePromptPackage({ ...a.input, shot: { manifest: a.manifest, fit: otherFit } }),
      ),
    ).toEqual(['LINEAGE_MISMATCH']);
    // a tampered digest is refused by the owning validator.
    expect(
      reasonsOf(() =>
        compilePromptPackage({
          ...a.input,
          shot: { manifest: { ...a.manifest, manifestDigest: '0'.repeat(64) }, fit: a.fit },
        }),
      ),
    ).toEqual(['MATERIAL_INVALID']);
    expect(
      reasonsOf(() =>
        compilePromptPackage({
          ...a.input,
          sidecar: { ...a.sidecar, blueprintDigest: '0'.repeat(64) },
        }),
      ),
    ).toEqual(['BLUEPRINT_INVALID']);
    // control: the untouched input compiles.
    expect(compilePromptPackage(a.input).lineage.manifestDigest).toBe(a.manifest.manifestDigest);
  });
});

describe('usability and manifest status (acceptance 3)', () => {
  it('names an ERROR spec as unusable and never compiles it', () => {
    const { refusals, packages, sidecar } = compileFixture();
    const unusable = sidecar.scenes[1]!.shots[0]!.shotSpecId;
    expect(refusals).toEqual([
      { shotSpecId: unusable, reasons: [{ reason: 'SHOT_SPEC_UNUSABLE', ids: [unusable] }] },
    ]);
    expect(packages.some((p) => p.lineage.shotSpecId === unusable)).toBe(false);
  });

  it('refuses a blocked manifest and compiles an incomplete one with named gaps', () => {
    const { packages } = compileFixture();
    const beach = at(packages, 2, 2);
    expect(
      beach.findings
        .filter((f) => f.code === 'MATERIAL_UNRESOLVED')
        .map((f) => f.facts.kind)
        .sort(),
    ).toEqual(['location', 'start_keyframe']);
    // The unresolved location is never described as present.
    expect(beach.renderedText).not.toContain('Tư liệu Bờ biển');

    const a = single(PROMPT_SCRIPT);
    const blocked = { ...a.manifest, status: 'blocked' as const };
    const { manifestDigest: _drop, ...body } = blocked;
    void _drop;
    const sealed = { ...body, manifestDigest: editorSha256(body) };
    const fitBody = { ...a.fit, manifestDigest: sealed.manifestDigest };
    const { fitDigest: _f, ...fitRest } = fitBody;
    void _f;
    const fit = { ...fitRest, fitDigest: editorSha256(fitRest) };
    expect(
      reasonsOf(() => compilePromptPackage({ ...a.input, shot: { manifest: sealed, fit } })),
    ).toEqual(['MANIFEST_BLOCKED']);
  });
});

describe('base text parity with the Studio (acceptance 4)', () => {
  it('storyboard uses storyboardPrompt, else visualDescription; video uses visualDescription + generationNotes', () => {
    const video = compileFixture().packages;
    const board = compileFixture(STORYBOARD_TARGET).packages;
    const base = (pkg: PromptPackageV1) => pkg.sections.find((s) => s.kind === 'base_text')!;
    expect(base(at(video, 1, 1)).text).toBe(
      'Tiểu Hoa ngồi bên cửa sổ, cầm ly cà phê.\nÁnh sáng buổi sáng dịu.',
    );
    expect(base(at(video, 1, 1)).sourceFields).toEqual(['visualDescription', 'generationNotes']);
    expect(base(at(video, 1, 2)).text).toBe('Minh bước vào và ngồi đối diện Tiểu Hoa.');
    expect(base(at(board, 1, 1)).text).toBe('Cô gái trẻ ngồi bên cửa sổ quán cà phê, tay cầm ly.');
    expect(base(at(board, 1, 2))).toMatchObject({
      text: 'Minh bước vào và ngồi đối diện Tiểu Hoa.',
      sourceFields: ['visualDescription'],
    });
  });

  it('pins the precedence to the Studio source (read as text)', () => {
    const studio = read('apps/studio-web/src/M06Studio.tsx');
    expect(studio).toContain(
      "if (shot) return shot.storyboardPrompt !== '' ? shot.storyboardPrompt : shot.visualDescription;",
    );
    expect(read('packages/contracts/src/studio-generation-plan.ts')).toContain(
      "? [primary.visualDescription, primary.generationNotes].filter(Boolean).join('\\n')",
    );
  });
});

describe('target resolution (acceptance 5)', () => {
  it('chooses the route like the Studio and refuses what it cannot offer', () => {
    const a = single(PROMPT_SCRIPT);
    expect(compilePromptPackage(a.input).target).toMatchObject({
      providerId: 'google_flow',
      model: 'Omni 1.2 Flash',
      mediaType: 'video',
      duration: '8s',
      maxChars: PROMPT_INTENT_MAX_CHARS,
      negative: 'inline',
      locale: 'vi',
    });
    expect(
      reasonsOf(() =>
        compilePromptPackage({
          ...a.input,
          providers: [UNKNOWN_PROVIDER],
          target: { ...VIDEO_TARGET, providerId: 'other_provider' },
        }),
      ),
    ).toEqual(['CAPABILITY_REFUSED']);
    expect(
      reasonsOf(() =>
        compilePromptPackage({ ...a.input, target: { ...VIDEO_TARGET, model: 'No Such Model' } }),
      ),
    ).toEqual(['CAPABILITY_REFUSED']);
    expect(
      reasonsOf(() =>
        compilePromptPackage({ ...a.input, target: { ...VIDEO_TARGET, aspectRatio: '1:1' } }),
      ),
    ).toEqual(['ASPECT_UNSUPPORTED']);
  });

  it('never rounds a duration: a 7 s shot has no exact route duration', () => {
    const seven = single(variant(1, 1, { duration_sec: 7 }));
    expect(reasonsOf(() => compilePromptPackage(seven.input))).toEqual(['DURATION_UNSUPPORTED']);
    // Veo Lite has no 10 s route; Omni does.
    const ten = single(variant(1, 1, { duration_sec: 10 }));
    expect(compilePromptPackage(ten.input).target.duration).toBe('10s');
  });

  it('an image target has no duration', () => {
    for (const pkg of compileFixture(STORYBOARD_TARGET).packages) {
      expect(pkg.target).toMatchObject({
        mediaType: 'image',
        duration: null,
        targetKind: 'storyboard_frame',
      });
    }
  });
});

describe('the 4,000-character intent cap (acceptance 6)', () => {
  it('equals what generationIntentSchema accepts, and every package passes it', () => {
    const prompt = generationIntentSchema.shape.prompt;
    expect(prompt.safeParse('x'.repeat(PROMPT_INTENT_MAX_CHARS)).success).toBe(true);
    expect(prompt.safeParse('x'.repeat(PROMPT_INTENT_MAX_CHARS + 1)).success).toBe(false);
    for (const pkg of [
      ...compileFixture().packages,
      ...compileFixture(STORYBOARD_TARGET).packages,
    ]) {
      expect(prompt.safeParse(pkg.renderedText).success).toBe(true);
      expect(pkg.renderedText).toBe(pkg.renderedText.trim());
    }
  });
});

describe('budget (acceptance 7)', () => {
  it('drops whole sections lowest priority first and never base text or constraints', () => {
    const long = single(
      variant(1, 1, {
        visual_description: `Tiểu Hoa ${'ngồi '.repeat(560)}`.trim(),
        director: {
          characters: ['Tiểu Hoa'],
          wardrobe: ['Áo dài trắng'],
          props: ['Ly cà phê'],
          continuity: ['Ly cà phê ở tay phải '.repeat(30).trim()],
          blocking: `Bố trí ${'trái '.repeat(150)}`.trim(),
          subject: 'Tiểu Hoa',
        },
      }),
    );
    const pkg = compilePromptPackage(long.input);
    expect(pkg.budget.droppedSections.slice(0, 2)).toEqual(['continuity', 'blocking']);
    expect(
      pkg.findings
        .filter((f) => f.code === 'SECTION_DROPPED_FOR_BUDGET')
        .map((f) => f.facts.section),
    ).toEqual(pkg.budget.droppedSections);
    for (const kind of pkg.budget.droppedSections)
      expect(pkg.sections.find((s) => s.kind === kind)).toMatchObject({ included: false });
    expect(
      pkg.sections
        .filter((s) => s.kind === 'base_text' || s.kind === 'locked_constraints')
        .every((s) => s.included),
    ).toBe(true);
    expect(pkg.renderedText.length).toBeLessThanOrEqual(PROMPT_INTENT_MAX_CHARS);
    expect(pkg.budget.usedChars).toBe(pkg.renderedText.length);
  });

  it('refuses when base text and locked constraints alone exceed the cap', () => {
    const huge = single(
      variant(1, 1, { storyboard_prompt: 'Cô gái '.repeat(560).trim() }),
      STORYBOARD_TARGET,
    );
    expect(reasonsOf(() => compilePromptPackage(huge.input))).toEqual(['PROMPT_BUDGET_EXCEEDED']);
  });
});

describe('reference bindings (acceptance 8, Q-C3)', () => {
  it('follow the fit request order: start frame, then D-196 slots; each matches its manifest entry', () => {
    const { packages, material: m } = compileFixture();
    const pkg = at(packages, 1, 1);
    expect(pkg.referenceBindings.map((b) => b.slotRole)).toEqual([
      'start_frame',
      'character',
      'character',
      'location',
      'product',
      'style',
    ]);
    expect(pkg.referenceBindings.map((b) => b.ordinal)).toEqual([1, 2, 3, 4, 5, 6]);
    const manifest = m.manifests.find((x) => x.shotSpecId === pkg.lineage.shotSpecId)!;
    for (const b of pkg.referenceBindings) {
      const entry = manifest.entries.find((e) => e.catalogEntryId === b.catalogEntryId)!;
      expect(b.sha256).toBe(entry.assetRef.sha256);
      expect(b.assetRole).toBe(entry.assetRef.assetRole);
      expect(b.lock).toBe(entry.lock);
    }
  });

  it('a fit drop is unbound and reported', () => {
    const tiny = compileFixture({ ...VIDEO_TARGET, model: 'Tiny Model' });
    const pkg = at(tiny.packages, 2, 2);
    const fit = tiny.material.fits!.find((f) => f.manifestDigest === pkg.lineage.manifestDigest)!;
    expect(fit.dropped).toHaveLength(1);
    expect(pkg.referenceBindings.map((b) => b.catalogEntryId)).not.toContain(
      fit.dropped[0]!.catalogEntryId,
    );
    expect(pkg.findings).toContainEqual({
      code: 'REFERENCE_DROPPED_BY_FIT',
      severity: 'WARNING',
      facts: { catalogEntryId: fit.dropped[0]!.catalogEntryId },
    });
    expect(pkg.renderedText).not.toContain('Áo khoác đỏ');
    // A required reference over capacity refuses the shot by name.
    expect(
      tiny.refusals.find(
        (r) => r.shotSpecId === at(compileFixture().packages, 1, 1).lineage.shotSpecId,
      )?.reasons,
    ).toEqual([{ reason: 'CAPABILITY_REFUSED', ids: ['fit:REQUIRED_REFERENCE_EXCEEDS_CAPACITY'] }]);
  });

  it('never names a reference by ordinal, key, id, digest or slot role (Q-C3)', () => {
    const all = [...compileFixture().packages, ...compileFixture(STORYBOARD_TARGET).packages];
    for (const pkg of all) {
      expect(pkg.renderedText).not.toMatch(
        /\b(?:reference|ref|ảnh|tham chiếu|tư liệu|slot)\s*#?\d/iu,
      );
      expect(pkg.renderedText).not.toMatch(
        /\b(?:start_frame|character|location|product|style|video|other)\b/u,
      );
      for (const b of pkg.referenceBindings) {
        expect(pkg.renderedText).not.toContain(b.key);
        expect(pkg.renderedText).not.toContain(b.catalogEntryId);
        expect(pkg.renderedText).not.toContain(b.sha256);
      }
      expect(pkg.renderedText).not.toMatch(/[a-f0-9]{32}/u);
    }
  });

  it('slot roles never feed text: a fit whose roles disagree with the manifest is refused, never guessed', () => {
    const a = single(PROMPT_SCRIPT);
    const pkg = compilePromptPackage(a.input);
    // Every slot role in the fit is renamed to `other` and re-signed.
    const fitBody = {
      ...a.fit,
      referenceSlots: a.fit.referenceSlots.map((s) => ({ ...s, role: 'other' as const })),
    };
    const { fitDigest: _d, ...rest } = fitBody;
    void _d;
    const relabelled = { ...rest, fitDigest: editorSha256(rest) };
    // The fit no longer matches the manifest's roles, so binding refuses rather than guessing.
    expect(
      reasonsOf(() =>
        compilePromptPackage({ ...a.input, shot: { manifest: a.manifest, fit: relabelled } }),
      ),
    ).toEqual(['LINEAGE_MISMATCH']);
    // And the compiler's text sources contain no slot-role or slot-note read.
    const source = read('packages/domain/src/prompt-compiler.ts');
    expect(source).not.toMatch(/\.note\b/u);
    expect(pkg.sections.map((s) => s.sourceFields.join(','))).not.toContain('slotRole');
  });
});

describe('locks (acceptance 9)', () => {
  it('identity and continuity locks become locked constraints in the never-dropped section', () => {
    const pkg = at(compileFixture().packages, 1, 1);
    const locked = pkg.referenceBindings.filter((b) => b.lock !== 'none');
    expect(locked.length).toBeGreaterThan(0);
    expect(pkg.constraints.every((c) => c.locked)).toBe(true);
    expect(pkg.constraints.map((c) => c.source).sort()).toEqual(
      locked.map((b) => (b.lock === 'identity' ? 'identity_lock' : 'continuity_lock')).sort(),
    );
    expect(pkg.renderedText).toContain(
      `${PROMPT_PHRASES.require}giữ nguyên nhận diện của Tiểu Hoa`,
    );
    expect(pkg.renderedText).not.toContain(PROMPT_PHRASES.avoid); // no default avoid-set (Q-C6)
  });

  it('checkFieldAgainstPackage reports a removed locked constraint and nothing when present', () => {
    const pkg = at(compileFixture().packages, 1, 1);
    expect(checkFieldAgainstPackage(pkg.renderedText, pkg)).toEqual([]);
    const [first] = pkg.constraints;
    const edited = pkg.renderedText.replace(first!.text, 'người khác');
    expect(checkFieldAgainstPackage(edited, pkg)).toEqual([
      {
        code: 'LOCKED_CONSTRAINT_ABSENT_FROM_FIELD',
        severity: 'ADVISORY',
        facts: { constraintId: first!.constraintId },
      },
    ]);
  });
});

describe('camera (acceptance 10)', () => {
  it('maps closed enums to fixed phrases and never guesses unknown', () => {
    const { packages } = compileFixture();
    expect(at(packages, 1, 1).renderedText).toContain(
      `${PROMPT_PHRASES.camera}trung cảnh, máy đứng yên`,
    );
    const ambiguous = at(packages, 1, 2);
    expect(ambiguous.findings).toContainEqual({
      code: 'CAMERA_UNRESOLVED',
      severity: 'UNCERTAIN',
      facts: { axis: 'shotSize', value: 'unknown' },
    });
    expect(ambiguous.renderedText).not.toContain(PROMPT_PHRASES.camera);
  });
});

describe('private reference notes (acceptance 11, Q-C4)', () => {
  it('keep private notes in local metadata only and render metadata_only notes', () => {
    const { packages } = compileFixture();
    for (const pkg of packages) {
      expect(pkg.renderedText).not.toContain(PRIVATE_NOTE);
      expect(JSON.stringify(pkg.sections)).not.toContain(PRIVATE_NOTE);
      expect(JSON.stringify(pkg.constraints)).not.toContain(PRIVATE_NOTE);
      expect(JSON.stringify(pkg.findings)).not.toContain(PRIVATE_NOTE);
    }
    const pkg = at(packages, 1, 1);
    expect(pkg.localOnly.privateReferenceNotes.map((n) => n.notes)).toContain(PRIVATE_NOTE);
    // An unknown visibility value is treated as private (fail closed).
    expect(pkg.localOnly.privateReferenceNotes.map((n) => n.notes)).toContain(
      'Ly sứ trắng, quai tròn',
    );
    expect(pkg.renderedText).toContain(
      `${PROMPT_PHRASES.reference}Áo dài trắng.png: ${SHARED_NOTE}`,
    );
    expect(pkg.renderedText).toContain(CAFE_NOTE);
    expect(pkg.findings.filter((f) => f.code === 'REFERENCE_NOTE_PRIVATE')).toHaveLength(2);
  });
});

describe('composer parity (acceptance 12, WS-M09C-KI1)', () => {
  it('reuses the current shared composer line prefixes', () => {
    const rules = read('packages/contracts/src/generation-input-rules.ts');
    expect(rules).toContain('lines.push(`Nhân vật ${character.name}: ${character.traits}`);');
    expect(rules).toContain("reference.orchestratorVisibility === 'metadata_only'");
    expect(PROMPT_PHRASES.character).toBe('Nhân vật ');
    expect(PROMPT_PHRASES.reference).toBe('Tư liệu ');
    const pkg = at(compileFixture().packages, 1, 1);
    expect(pkg.renderedText).toContain('Nhân vật Tiểu Hoa: Tóc đen dài, mắt nâu, dáng mảnh');
  });

  it('composer and M09C both exclude private notes and include metadata_only notes', () => {
    const pkg = at(compileFixture().packages, 1, 1);
    const exports: { composeGenerationPrompt?: (input: unknown) => string } = {};
    const file = ts.createSourceFile(
      'composer.ts',
      read('packages/contracts/src/generation-input-rules.ts'),
      ts.ScriptTarget.Latest,
      true,
    );
    const composer = file.statements.find(
      (node) => ts.isFunctionDeclaration(node) && node.name?.text === 'composeGenerationPrompt',
    );
    if (!composer) throw new Error('Composer declaration missing');
    runInNewContext(
      ts.transpileModule(composer.getText(file), {
        compilerOptions: { module: ts.ModuleKind.CommonJS },
      }).outputText,
      { exports },
    );
    const composed = exports.composeGenerationPrompt!({
      scene: 'Scene',
      characterTraits: [],
      references: [
        { label: 'Private', notes: PRIVATE_NOTE, orchestratorVisibility: 'private' },
        { label: 'Shared', notes: SHARED_NOTE, orchestratorVisibility: 'metadata_only' },
      ],
    });
    for (const text of [pkg.renderedText, composed]) {
      expect(text).not.toContain(PRIVATE_NOTE);
      expect(text).toContain(SHARED_NOTE);
    }
  });

  it('a character without traits is a finding, not an empty line', () => {
    const pkg = at(compileFixture().packages, 1, 2);
    expect(pkg.findings).toContainEqual({
      code: 'CHARACTER_TRAITS_MISSING',
      severity: 'ADVISORY',
      facts: { characterId: 'studio_character_minh' },
    });
    expect(pkg.renderedText).not.toContain('Nhân vật Minh');
  });
});

describe('intent snapshot digest (acceptance 13)', () => {
  it('equals the M09A snapshot digest with a scope, and is null without one', () => {
    const { packages, sidecar } = compileFixture();
    const spec = sidecar.scenes[0]!.shots[0]!;
    const expected = toShotIntentSnapshotRef(spec, scopeFor(1, 1), {
      aspectRatio: '9:16',
      fps: 24,
    }).intentDigest;
    expect(at(packages, 1, 1).lineage.intentSnapshotDigest).toBe(expected);
    for (const pkg of compileFixture(VIDEO_TARGET, false).packages)
      expect(pkg.lineage.intentSnapshotDigest).toBeNull();
  });

  it('an implicit (v1) shot stays null with a finding', () => {
    const v1 = read('docs/ECHOO_SCRIPT_V1.template.json');
    const sidecar = intake(v1);
    const catalogInput = promptCatalog(sidecar);
    const m = material(sidecar, STORYBOARD_TARGET, catalogInput);
    const result = promptEngineCompile(
      sidecar,
      { catalog: m.catalog, plan: m.plan, manifests: m.manifests, fits: m.fits ?? [] },
      {
        ...OPTIONS,
        target: STORYBOARD_TARGET,
        references: catalogInput.references,
        snapshots: snapshotsFor(sidecar),
      },
    );
    expect(result.packages.length).toBeGreaterThan(0);
    for (const pkg of result.packages) {
      expect(pkg.lineage.intentSnapshotDigest).toBeNull();
      expect(pkg.findings).toContainEqual({
        code: 'INTENT_SNAPSHOT_UNAVAILABLE',
        severity: 'ADVISORY',
        facts: { reason: 'implicit_shot' },
      });
    }
  });
});

describe('validation and freshness', () => {
  it('refuses a tampered package and a re-signed one whose text no longer matches its sections', () => {
    const pkg = at(compileFixture().packages, 1, 1);
    expect(
      reasonsOf(() => validatePromptPackage({ ...pkg, renderedText: `${pkg.renderedText} thêm` })),
    ).toEqual(['DIGEST_MISMATCH']);
    const { packageDigest: _p, ...body } = { ...pkg, renderedText: `${pkg.renderedText} thêm` };
    void _p;
    expect(
      reasonsOf(() => validatePromptPackage({ ...body, packageDigest: editorSha256(body) })),
    ).toEqual(['SCHEMA_INVALID']);
    expect(
      reasonsOf(() => validatePromptPackage({ ...pkg, executionBoundary: 'execute' })),
    ).toEqual(['SCHEMA_INVALID']);
  });

  it('isPromptPackageStale detects any lineage or capability change', () => {
    const pkg = at(compileFixture().packages, 1, 1);
    const current = {
      blueprintDigest: pkg.lineage.blueprintDigest,
      planDigest: pkg.lineage.planDigest,
      catalogDigest: pkg.lineage.catalogDigest,
      manifestDigest: pkg.lineage.manifestDigest,
      fitDigest: pkg.lineage.fitDigest,
      capabilityDigest: pkg.target.capabilityDigest,
    };
    expect(isPromptPackageStale(pkg, current)).toBe(false);
    for (const key of Object.keys(current) as Array<keyof typeof current>)
      expect(isPromptPackageStale(pkg, { ...current, [key]: '0'.repeat(64) })).toBe(true);
  });

  it('severities restate the M09A set; the batch API names a missing fit per shot', () => {
    expect(PROMPT_FINDING_SEVERITIES).toEqual(DIRECTOR_LINT_SEVERITIES);
    const a = single(PROMPT_SCRIPT);
    const result = compilePromptPackages({
      ...a.input,
      shots: [{ manifest: a.manifest, fit: undefined }],
    });
    expect(result.packages).toEqual([]);
    expect(result.refusals).toEqual([
      {
        shotSpecId: a.manifest.shotSpecId,
        reasons: [{ reason: 'MATERIAL_INVALID', ids: ['SCHEMA_INVALID'] }],
      },
    ]);
  });
});

describe('I-3 editorial and provider generation durations', () => {
  it('keeps editorial ticks and digest unchanged when a person chooses 8s for a 7s shot', () => {
    const a = single(variant(1, 1, { duration_sec: 7 }));
    const spec = a.sidecar.scenes[0]!.shots[0]!;
    const scope = { scope: scopeFor(1, 1), fps: 24 as const };
    const input = { ...a.input, shot: { ...a.input.shot, snapshot: scope } };
    expect(reasonsOf(() => compilePromptPackage(input))).toEqual(['DURATION_UNSUPPORTED']);
    const pkg = compilePromptPackage({
      ...input,
      target: { ...VIDEO_TARGET, generationDuration: '8s' },
    });
    expect(pkg.target).toMatchObject({ editorialDurationSeconds: 7, duration: '8s' });
    expect(spec.durationSeconds).toBe(7);
    const snapshot = toShotIntentSnapshotRef(spec, scope.scope, { aspectRatio: '9:16', fps: 24 });
    expect(snapshot.targetDurationTicks).toBe('7000000');
    expect(pkg.lineage.intentSnapshotDigest).toBe(snapshot.intentDigest);
    const ten = compilePromptPackage({
      ...input,
      target: { ...VIDEO_TARGET, generationDuration: '10s' },
    });
    expect(ten.lineage.intentSnapshotDigest).toBe(pkg.lineage.intentSnapshotDigest);
    for (const generationDuration of ['6s', '7s', '99s', 'garbage'])
      expect(
        reasonsOf(() =>
          compilePromptPackage({ ...input, target: { ...VIDEO_TARGET, generationDuration } }),
        ),
      ).toEqual(['DURATION_UNSUPPORTED']);
    const board = compilePromptPackage({
      ...a.input,
      target: STORYBOARD_TARGET,
      shot: {
        manifest: material(a.sidecar, STORYBOARD_TARGET, promptCatalog(a.sidecar)).manifests[0]!,
        fit: material(a.sidecar, STORYBOARD_TARGET, promptCatalog(a.sidecar)).fits![0]!,
      },
    });
    expect(board.target).toMatchObject({ duration: null, editorialDurationSeconds: null });
    expect(promptTargetV1Schema.safeParse(pkg.target).success).toBe(true);
    for (const change of [
      { duration: '6s' },
      { editorialDurationSeconds: null },
      { duration: null },
    ]) {
      const result = promptTargetV1Schema.safeParse({ ...pkg.target, ...change });
      expect(result.success).toBe(false);
      if (!result.success) expect(result.error.issues[0]!.path).toEqual(['targetKind']);
    }
  });
});
