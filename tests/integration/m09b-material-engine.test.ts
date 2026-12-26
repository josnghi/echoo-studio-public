import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { loopbackOperations } from '../../packages/loopback-transport/src/contracts/index';
import { directorIntake } from '../../packages/application/src/director-intake-service';
import { materialEnginePlan } from '../../packages/application/src/material-engine-service';
import { parseStudioScriptImport } from '../../packages/application/src/studio-script-import';
import { canonicalEditorJson } from '../../packages/domain/src/editor-canonical';
import {
  validateMaterialManifest,
  validateMaterialPlan,
} from '../../packages/domain/src/material-planner';
import {
  ambiguousCatalog,
  CAST,
  completeCatalog,
  CONTINUITY_SCRIPT,
  generated,
  generatedOnlyCatalog,
  identityUnlinkedCatalog,
  PROVIDER,
  truncatedCatalog,
} from '../fixtures/m09b/materials';

const root = process.cwd();
const read = (relative: string) => readFileSync(path.join(root, relative), 'utf8');
const SOURCES = {
  v1Template: read('docs/ECHOO_SCRIPT_V1.template.json'),
  v2Template: read('docs/ECHOO_SCRIPT_V2.template.json'),
  continuity: CONTINUITY_SCRIPT,
};
const CATALOGS = {
  complete: completeCatalog,
  truncated: truncatedCatalog,
  generatedOnly: generatedOnlyCatalog,
  ambiguous: ambiguousCatalog,
  identityUnlinked: identityUnlinkedCatalog,
};
const context = { characters: CAST, providers: [PROVIDER], existingSceneCount: 0 };

describe('script → director intake → material engine (acceptance 9)', () => {
  for (const [sourceName, text] of Object.entries(SOURCES))
    for (const [catalogName, catalogOf] of Object.entries(CATALOGS))
      it(`${sourceName} × ${catalogName}`, () => {
        const { preview, sidecar } = directorIntake(text, context);
        // The M06 preview stays exactly what M06 itself returns.
        expect(preview).toStrictEqual(
          parseStudioScriptImport(
            text,
            context.characters,
            context.providers,
            context.existingSceneCount,
          ),
        );
        const before = canonicalEditorJson(sidecar);
        const result = materialEnginePlan(sidecar, catalogOf(sidecar), {
          fit: {
            providers: [PROVIDER],
            providerId: 'google_flow',
            model: 'Omni Wide',
            mediaType: 'video',
          },
        });
        expect(canonicalEditorJson(sidecar)).toBe(before);
        expect(validateMaterialPlan(result.plan)).toStrictEqual(result.plan);
        for (const manifest of result.manifests)
          expect(validateMaterialManifest(manifest)).toStrictEqual(manifest);
        const unusable = result.plan.findings.filter((f) => f.code === 'SHOT_SPEC_UNUSABLE').length;
        const shots = sidecar.scenes.reduce((n, scene) => n + scene.shots.length, 0);
        expect(result.manifests).toHaveLength(shots - unusable);
        expect(result.fits).toHaveLength(result.manifests.length);
        expect(JSON.stringify(result)).not.toContain('approved_for_use');
      });

  it('the shipped v2 template reads its look requirement as wardrobe and matches its character', () => {
    const { sidecar } = directorIntake(SOURCES.v2Template, context);
    const result = materialEnginePlan(sidecar, completeCatalog(sidecar));
    const wardrobe = result.plan.requirements.filter((q) => q.kind === 'character_wardrobe');
    expect(wardrobe.map((q) => q.subjectLabel)).toContain('Trang phục đi biển');
    const identity = result.plan.matches.filter(
      (m) =>
        result.plan.requirements.find((q) => q.requirementId === m.requirementId)?.kind ===
        'character_identity',
    );
    expect(identity.length).toBeGreaterThan(0);
    expect(identity.every((m) => m.state === 'matched' && m.evidence === 'm06_unique_match')).toBe(
      true,
    );
  });

  it('refuses exactly what M06 refuses, before any planning', () => {
    const refused = [
      'not json',
      SOURCES.v2Template.replace('"Vũng Tàu"', '"https://example.com"'),
      SOURCES.v2Template.replace('"order": 1,', '"asset_id": "x", "order": 1,'),
    ];
    for (const text of refused) {
      let m06: unknown;
      try {
        parseStudioScriptImport(text, context.characters, context.providers, 0);
      } catch (error) {
        m06 = error;
      }
      expect(m06).toBeInstanceOf(Error);
      expect(() => directorIntake(text, context)).toThrow((m06 as Error).message);
    }
  });
});

describe('the 100-row library page is an incomplete catalog (read port)', () => {
  it('the application read port is still capped at 100 rows (read as text)', () => {
    expect(read('packages/application/src/index.ts')).toContain(
      'return this.store.listStudioProjectLibrary(projectId, 100);',
    );
  });

  it('uploads pushed off the page by auto-filed generations never become paid generation', () => {
    const { sidecar } = directorIntake(CONTINUITY_SCRIPT, context);
    const base = completeCatalog(sidecar);
    // Newest first, as the store orders it: 120 auto-filed generations, then the older uploads.
    const newest = Array.from({ length: 120 }, (_, i) =>
      generated(`asset_auto_${String(i)}`, `Generated · ${String(i)}`),
    );
    const page = [...newest, ...base.library].slice(0, 100);
    expect(page).toHaveLength(100);
    expect(page.some((row) => row.source === 'uploaded')).toBe(false);

    const result = materialEnginePlan(sidecar, { ...base, library: page, libraryComplete: false });
    const kindOf = new Map(result.plan.requirements.map((q) => [q.requirementId, q.kind]));
    const libraryKinds = new Set(['location', 'prop', 'style', 'character_wardrobe']);
    for (const item of result.plan.items.filter((i) => i.paid))
      expect(item.requirementIds.some((id) => libraryKinds.has(kindOf.get(id) ?? ''))).toBe(false);
    expect(result.plan.findings).toContainEqual(
      expect.objectContaining({ code: 'CATALOG_INCOMPLETE' }),
    );
    const hoa = result.plan.requirements.find(
      (q) => q.kind === 'character_identity' && q.subjectKey === 'tieu hoa',
    )!;
    expect(result.plan.matches.find((m) => m.requirementId === hoa.requirementId)?.state).toBe(
      'catalog_incomplete',
    );

    // Negative control: the same page wrongly declared complete proposes paid masters for
    // materials that exist off the page — the risk `libraryComplete` guards against.
    const wrong = materialEnginePlan(sidecar, { ...base, library: page, libraryComplete: true });
    const wrongKind = new Map(wrong.plan.requirements.map((q) => [q.requirementId, q.kind]));
    expect(
      wrong.plan.items.some(
        (i) => i.paid && i.requirementIds.some((id) => wrongKind.get(id) === 'location'),
      ),
    ).toBe(true);
  });
});

describe('static boundaries (acceptance 11)', () => {
  const OWNED_CODE = [
    'packages/contracts/src/material-manifest.ts',
    'packages/domain/src/material-planner.ts',
    'packages/domain/src/material-consistency.ts',
    'packages/application/src/material-engine-service.ts',
  ];
  const specifiers = (source: string) =>
    [...source.matchAll(/(?:from|import)\s*\(?\s*'([^']+)'/gu)].map((m) => m[1] ?? '');

  it('owned code imports no adapter, persistence, app, process, network or supplier module', () => {
    for (const file of OWNED_CODE)
      for (const specifier of specifiers(read(file)))
        expect(specifier).not.toMatch(
          /adapters\/|persistence\/|apps\/|child_process|^node:(?:net|http|https|dgram|tls|fs)|supplier/u,
        );
    expect(specifiers(read(OWNED_CODE[0]!)).sort()).toEqual([
      './production-boundary',
      './studio-editor',
      'zod',
    ]);
  });

  // The wiring surfaces: package barrels (including `ApplicationService` in
  // `packages/application/src/index.ts`), loopback, MCP and every app. Other domain or application
  // modules (M09C) may import M09B directly; that is not wiring (WS-M09C Q-C1, as `7c807df` for M09A).
  const wiringSurfaces = [
    /^packages\/[^/]+\/src\/index\.tsx?$/u,
    /^packages\/loopback-transport\//u,
    /^packages\/mcp-contracts\//u,
    /^apps\//u,
  ];
  const m09bReference = /material-(?:manifest|planner|consistency|engine-service)/u;
  const wiredInto = (files: ReadonlyArray<{ file: string; source: string }>) =>
    files
      .filter(
        ({ file, source }) =>
          wiringSurfaces.some((surface) => surface.test(file)) && m09bReference.test(source),
      )
      .map(({ file }) => file);

  it('is not exported from a barrel or wired into ApplicationService, loopback, MCP or apps', () => {
    const walk = (dir: string): string[] =>
      readdirSync(path.join(root, dir)).flatMap((name) => {
        const relative = `${dir}/${name}`;
        if (name === 'node_modules' || name === 'dist' || name === 'dist-web') return [];
        return statSync(path.join(root, relative)).isDirectory()
          ? walk(relative)
          : /\.(?:ts|tsx|mts)$/u.test(name)
            ? [relative]
            : [];
      });
    const files = [...walk('apps'), ...walk('packages')].filter(
      (file) => !OWNED_CODE.includes(file),
    );
    const surfaces = files.filter((file) => wiringSurfaces.some((surface) => surface.test(file)));
    // The scan must actually cover each surface, or an empty match would pass vacuously.
    for (const expected of [
      'packages/application/src/index.ts',
      'packages/contracts/src/index.ts',
      'packages/domain/src/index.ts',
      'apps/mcp-server/src/server.ts',
    ])
      expect(surfaces).toContain(expected);
    expect(surfaces.some((file) => file.startsWith('packages/loopback-transport/'))).toBe(true);
    expect(surfaces.some((file) => file.startsWith('packages/mcp-contracts/'))).toBe(true);
    expect(surfaces.some((file) => file.startsWith('apps/studio-web/'))).toBe(true);
    expect(wiredInto(surfaces.map((file) => ({ file, source: read(file) })))).toEqual([]);
  });

  it('still catches a barrel or wiring reference, and allows direct module imports (control)', () => {
    const wiring = [
      ['packages/contracts/src/index.ts', "export * from './material-manifest';"],
      ['packages/domain/src/index.ts', "export { planMaterials } from './material-planner';"],
      [
        'packages/application/src/index.ts',
        "import { materialEnginePlan } from './material-engine-service';",
      ],
      [
        'packages/loopback-transport/src/server/index.ts',
        "from '../../../domain/src/material-consistency'",
      ],
      ['packages/mcp-contracts/src/index.ts', "import '../../contracts/src/material-manifest';"],
      [
        'apps/mcp-server/src/server.ts',
        "from '../../../packages/application/src/material-engine-service'",
      ],
      [
        'apps/studio-web/src/M06Studio.tsx',
        "from '../../../packages/contracts/src/material-manifest'",
      ],
    ].map(([file, source]) => ({ file: file ?? '', source: source ?? '' }));
    expect(wiredInto(wiring)).toEqual(wiring.map(({ file }) => file));
    const direct = [
      ['packages/domain/src/prompt-compiler.ts', "from './material-planner'"],
      ['packages/application/src/prompt-engine-service.ts', "from './material-engine-service'"],
      ['packages/contracts/src/prompt-package.ts', "from './material-manifest'"],
      [
        'packages/application/src/index.ts',
        "import { parseStudioScriptImport } from './studio-script-import';",
      ],
    ].map(([file, source]) => ({ file: file ?? '', source: source ?? '' }));
    expect(wiredInto(direct)).toEqual([]);
  });

  // Production repair compiles or reads the staged prompt package. ApplicationService exposes
  // the current-shot prompt and the shipped Director/QC or prompt-package contracts.
  const ALLOWED_BRIDGES = [
    ['apps/control-plane/src/production/repair.ts', 'packages/contracts/src/prompt-package.ts'],
    ['packages/application/src/index.ts', 'packages/application/src/current-shot-prompt.ts'],
    ['packages/application/src/index.ts', 'packages/application/src/director-preview-service.ts'],
    [
      'packages/application/src/index.ts',
      'packages/application/src/director-shot-proposal-service.ts',
    ],
    ['packages/application/src/index.ts', 'packages/contracts/src/prompt-package.ts'],
  ];
  const ALLOWED_ROUTES = [
    'studioDirectorPreview',
    'studioDirectorShotProposal',
    'studioSegmentIntelligenceEvaluate',
    'studioSegmentIntelligenceRead',
  ];
  const bridgedInto = (
    surfaces: ReadonlyArray<{ file: string; source: string }>,
    bridges: readonly string[],
  ) =>
    surfaces.flatMap(({ file, source }) =>
      bridges
        .filter((bridge) => source.includes(`/${path.basename(bridge, '.ts')}'`))
        .map((bridge) => [file, bridge]),
    );
  const m09Routes = (operations: readonly string[]) =>
    operations.filter((operation) => /director|material|prompt|segment/iu.test(operation));

  it('reaches ApplicationService and loopback only through the allowlisted bridge and route', () => {
    const files: string[] = [];
    const collect = (directory: string) => {
      for (const entry of readdirSync(path.join(root, directory), { withFileTypes: true })) {
        const relative = `${directory}/${entry.name}`;
        if (entry.isDirectory()) {
          if (!/^(?:node_modules|dist|dist-web|coverage)$/u.test(entry.name)) collect(relative);
        } else if (/\.tsx?$/u.test(entry.name) && !/\.test\.tsx?$/u.test(entry.name))
          files.push(relative);
      }
    };
    collect('apps');
    collect('packages');
    const isSurface = (file: string) => wiringSurfaces.some((surface) => surface.test(file));
    const bridges = files.filter(
      (file) => !OWNED_CODE.includes(file) && !isSurface(file) && m09bReference.test(read(file)),
    );
    expect(bridges).toContain('packages/application/src/director-preview-service.ts');
    const surfaces = files.filter(isSurface).map((file) => ({ file, source: read(file) }));
    expect(bridgedInto(surfaces, bridges)).toEqual(ALLOWED_BRIDGES);
    expect(m09Routes(loopbackOperations)).toEqual(ALLOWED_ROUTES);
  });

  it('still catches an unlisted bridge or route next to the allowlisted ones (control)', () => {
    const bridges = [
      'packages/application/src/director-preview-service.ts',
      'packages/application/src/director-shot-proposal-service.ts',
      'packages/application/src/prompt-engine-service.ts',
    ];
    const surfaces = [
      {
        file: 'packages/application/src/index.ts',
        source:
          "import { directorPreview } from './director-preview-service'; import { directorShotProposal } from './director-shot-proposal-service';",
      },
      {
        file: 'apps/mcp-server/src/server.ts',
        source: "from '../../../packages/application/src/prompt-engine-service'",
      },
    ];
    expect(bridgedInto(surfaces, bridges)).not.toEqual(ALLOWED_BRIDGES);
    expect(bridgedInto(surfaces.slice(0, 1), bridges)).toEqual(
      ALLOWED_BRIDGES.filter(
        ([file, bridge]) => file === surfaces[0]?.file && bridges.includes(bridge!),
      ),
    );
    expect(m09Routes([...loopbackOperations, 'studioLaterPrompt'])).not.toEqual(ALLOWED_ROUTES);
  });
});
