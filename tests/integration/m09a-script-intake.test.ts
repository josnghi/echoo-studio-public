import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { loopbackOperations } from '../../packages/loopback-transport/src/contracts/index';
import { directorIntake } from '../../packages/application/src/director-intake-service';
import {
  parseStudioScriptImport,
  StudioScriptImportValidationError,
} from '../../packages/application/src/studio-script-import';
import { DirectorBlueprintError } from '../../packages/contracts/src/director-blueprint';
import type {
  ProviderCapabilityView,
  StudioCharacterView,
} from '../../packages/contracts/src/index';
import {
  parseDirectorSourceValue,
  projectPreview,
  reconstructSourceValue,
} from '../../packages/domain/src/director-sidecar';
import { canonicalEditorJson } from '../../packages/domain/src/editor-canonical';

const repositoryRoot = process.cwd();
const read = (relative: string) => readFileSync(path.join(repositoryRoot, relative), 'utf8');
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
      durations: ['8s'],
      resolutions: ['720p'],
      models: ['Omni 1.2 Flash'],
      batchCounts: [1],
      spendsMoney: true,
    },
  ],
  costModel: { kind: 'subscription_credit', unit: 'credit', billable: true },
  readiness: { state: 'unknown', reason: 'not_checked', checkedAt: null },
};
const primary = { characters: [character], providers: [provider], existingSceneCount: 0 };
const bare = { characters: [], providers: [], existingSceneCount: 7 };
const contexts = [primary, bare];
const V1 = read('docs/ECHOO_SCRIPT_V1.template.json');
const V2 = read('docs/ECHOO_SCRIPT_V2.template.json');
const v2Value = JSON.parse(V2) as {
  scenes: Array<Record<string, unknown> & { shots: Array<Record<string, unknown>> }>;
};
const withV2 = (edit: (doc: typeof v2Value) => void) => {
  const doc = structuredClone(v2Value);
  edit(doc);
  return JSON.stringify(doc);
};
/** The documented `director` example of `docs/ECHOO_SCRIPT_V2.md`, applied to the template. */
const DIRECTED = withV2((doc) => {
  const scene = doc.scenes[0];
  if (!scene) return;
  scene.director = {
    location: 'Đường ven biển',
    continuity: ['Trang phục sáng màu'],
    intent_flags: ['location_flexible'],
  };
  const shot = scene.shots[1];
  if (shot)
    shot.director = {
      shot_size: 'medium_close_up',
      camera_movement: 'tracking',
      subject: 'Tiểu Hoa',
      action: 'quay đầu nhìn camera và mỉm cười',
    };
});

function outcome(run: () => unknown): { ok: true } | { ok: false; type: string; message: string } {
  try {
    run();
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      type: (error as Error).constructor.name,
      message: (error as Error).message,
    };
  }
}

describe('WS-M09A script intake — through the service (acceptance 1, 4, 8)', () => {
  const sources: Record<string, string> = {
    v1Template: V1,
    v2Template: V2,
    directed: DIRECTED,
    fencedV1: `\`\`\`json\n${V1}\n\`\`\``,
    fencedDirected: `\uFEFF\`\`\`\n${DIRECTED}\n\`\`\``,
  };
  for (const [name, text] of Object.entries(sources))
    for (const [index, context] of contexts.entries())
      it(`${name} (context ${String(index)}): M06 preview unchanged, sidecar lossless`, () => {
        const m06 = parseStudioScriptImport(
          text,
          context.characters,
          context.providers,
          context.existingSceneCount,
        );
        const { preview, sidecar } = directorIntake(text, context);
        expect(preview).toStrictEqual(m06);
        expect(projectPreview(sidecar)).toStrictEqual(m06);
        expect(canonicalEditorJson(reconstructSourceValue(sidecar))).toBe(
          canonicalEditorJson(parseDirectorSourceValue(text)),
        );
      });

  it('reads the documented director example into the spec, counted by M06 as unknown keys', () => {
    const plain = directorIntake(V2, primary);
    const directed = directorIntake(DIRECTED, primary);
    expect(directed.preview.unknownKeyCount).toBe(plain.preview.unknownKeyCount + 2);
    const shot = directed.sidecar.scenes[0]?.shots[1];
    expect(shot).toMatchObject({
      camera: { shotSize: 'medium_close_up', movement: 'tracking' },
      subject: 'Tiểu Hoa',
      action: 'quay đầu nhìn camera và mỉm cười',
      continuityHints: ['Trang phục sáng màu'],
      directorIntentFlags: ['location_flexible'],
      needs: { locations: ['Đường ven biển'], wardrobe: ['Trang phục đi biển'] },
    });
    expect(directed.sidecar.findings).toEqual([
      expect.objectContaining({
        code: 'LOCATION_REQUIREMENT_MISSING',
        severity: 'ADVISORY',
        downgradedByFlag: 'location_flexible',
      }),
    ]);
  });

  it('gives v1 implicit specs and v2 one spec per shot through the service', () => {
    const context = primary;
    expect(
      directorIntake(V1, context).sidecar.scenes.map((scene) =>
        scene.shots.map((shot) => [shot.implicit, shot.studioShotId]),
      ),
    ).toEqual([[[true, null]], [[true, null]], [[true, null]]]);
    expect(
      directorIntake(V2, context).sidecar.scenes.map((scene) =>
        scene.shots.map((s) => s.shotOrder),
      ),
    ).toEqual([
      [1, 2],
      [1, 2],
    ]);
  });
});

describe('WS-M09A script intake — refusal parity with M06 (acceptance 2)', () => {
  const deep = (levels: number): unknown => (levels === 0 ? 'x' : { nested: deep(levels - 1) });
  const refused: Record<string, string> = {
    notJson: '{ "schema_version": "echoo-script-v2", ',
    empty: '   ',
    arrayRoot: '[]',
    stringRoot: '"echoo"',
    unsupportedVersion: V2.replace('echoo-script-v2', 'echoo-script-v3'),
    mediaUrl: withV2((doc) => {
      doc.scenes[0]!.shots[0]!.storyboard_prompt = 'https://example.com/a.png';
    }),
    assetId: withV2((doc) => {
      doc.scenes[0]!.asset_id = 'a';
    }),
    v2ShotId: withV2((doc) => {
      doc.scenes[0]!.shots[0]!.shot_id = 's';
    }),
    prototypeKey: V2.replace('"schema_version"', '"__proto__": {}, "schema_version"'),
    tooDeep: withV2((doc) => {
      doc.scenes[0]!.x = deep(10);
    }),
    longString: withV2((doc) => {
      doc.scenes[0]!.shots[0]!.dialogue = 'x'.repeat(4_001);
    }),
    oversize: `${V2}${' '.repeat(256 * 1024)}`,
    shotKeyOnScene: withV2((doc) => {
      doc.scenes[0]!.camera = 'Wide';
    }),
    duplicateShotOrder: withV2((doc) => {
      doc.scenes[0]!.shots[1]!.order = 1;
    }),
    shotGap: withV2((doc) => {
      doc.scenes[0]!.shots[1]!.order = 3;
    }),
    noShots: withV2((doc) => {
      doc.scenes[0]!.shots = [];
    }),
    missingDescription: withV2((doc) => {
      delete doc.scenes[0]!.shots[0]!.visual_description;
    }),
    sceneGap: withV2((doc) => {
      doc.scenes[1]!.order = 3;
    }),
    tooManyShotsInScene: withV2((doc) => {
      doc.scenes[0]!.shots = Array.from({ length: 21 }, (_, i) => ({
        order: i + 1,
        duration_sec: 1,
        visual_description: 'v',
      }));
    }),
    tooManyScenes: JSON.stringify({
      schema_version: 'echoo-script-v1',
      content: { title: 't' },
      scenes: Array.from({ length: 101 }, (_, i) => ({
        order: i + 1,
        duration_sec: 1,
        visual_description: 'v',
      })),
    }),
    tooManyShots: JSON.stringify({
      schema_version: 'echoo-script-v2',
      content: { title: 't' },
      scenes: Array.from({ length: 21 }, (_, i) => ({
        order: i + 1,
        shots: Array.from({ length: 20 }, (_, j) => ({
          order: j + 1,
          duration_sec: 1,
          visual_description: 'v',
        })),
      })),
    }),
    textAfterFence: `\`\`\`json\n${V2}\n\`\`\`\nGiải thích thêm`,
    v1BadDuration: V1.replace('"duration_sec": 8', '"duration_sec": 0'),
  };
  for (const [name, text] of Object.entries(refused))
    it(`${name}: same error class and message, no sidecar`, () => {
      const m06 = outcome(() => parseStudioScriptImport(text, [character], [provider], 0));
      expect(m06.ok).toBe(false);
      let result: unknown = 'none';
      const intake = outcome(() => {
        result = directorIntake(text, primary);
      });
      expect(intake).toEqual(m06);
      expect(result).toBe('none');
      try {
        directorIntake(text, primary);
      } catch (error) {
        expect(error).toBeInstanceOf(StudioScriptImportValidationError);
      }
    });
});

describe('WS-M09A fence stripping — parity with the M06 importer (PO Q4)', () => {
  const bodies = [V1, V2, DIRECTED, '{"not": "a script"}', 'not json'];
  const wrappers = [
    (t: string) => t,
    (t: string) => `\`\`\`json\n${t}\n\`\`\``,
    (t: string) => `\`\`\`JSON${t}\`\`\``,
    (t: string) => `\`\`\`\n${t}\n\`\`\``,
    (t: string) => `\uFEFF  \`\`\`json\n${t}\n\`\`\`  `,
    (t: string) => `\`\`\`js\n${t}\n\`\`\``,
    (t: string) => `~~~json\n${t}\n~~~`,
    (t: string) => `\`\`\`json\n\`\`\`json\n${t}\n\`\`\`\n\`\`\``,
    (t: string) => `Đây là JSON:\n\`\`\`json\n${t}\n\`\`\``,
  ];
  const JSON_REFUSAL = 'JSON không hợp lệ; Echoo không tự sửa nội dung.';
  for (const [b, body] of bodies.entries())
    for (const [w, wrap] of wrappers.entries())
      it(`body ${String(b)} · wrapper ${String(w)}`, () => {
        const text = wrap(body);
        const m06 = outcome(() => parseStudioScriptImport(text, [], [], 0));
        const local = outcome(() => parseDirectorSourceValue(text));
        // The local unwrap fails to produce JSON exactly when M06 says the JSON is invalid.
        expect(!local.ok).toBe(!m06.ok && m06.message === JSON_REFUSAL);
        if (!local.ok) expect(local.type).toBe(DirectorBlueprintError.name);
        // Where M06 accepts, the intake proves the locally parsed value is the one M06 read.
        if (m06.ok) expect(outcome(() => directorIntake(text, bare))).toEqual({ ok: true });
      });
});

describe('WS-M09A boundaries (acceptance 9)', () => {
  const owned = [
    'packages/contracts/src/director-blueprint.ts',
    'packages/domain/src/director-linter.ts',
    'packages/domain/src/director-sidecar.ts',
    'packages/application/src/director-intake-service.ts',
    'tests/unit/director-linter.test.ts',
    'tests/unit/director-sidecar-roundtrip.test.ts',
    'tests/integration/m09a-script-intake.test.ts',
  ];
  const imports = (source: string) =>
    [...source.matchAll(/(?:^|\n)\s*(?:import|export)\b[^'"`]*?from\s+['"]([^'"]+)['"]/gu)]
      .map((match) => match[1] ?? '')
      .concat(
        [...source.matchAll(/\b(?:require|import)\(\s*['"]([^'"]+)['"]\s*\)/gu)].map(
          (m) => m[1] ?? '',
        ),
      );

  it('imports no adapter, persistence, app, process, network or supplier module', () => {
    for (const file of owned) {
      const specifiers = imports(read(file));
      expect(specifiers.length, file).toBeGreaterThan(0);
      const forbidden = specifiers.filter((specifier) =>
        /packages\/adapters|\/adapters\/|packages\/persistence|\/persistence\/|(?:^|\/)apps\/|child_process|^(?:node:)?(?:http|https|http2|net|tls|dgram|dns|worker_threads)$|supplier/u.test(
          specifier,
        ),
      );
      expect(forbidden, file).toEqual([]);
    }
  });

  it('keeps the contract on zod and editor primitives, and the domain off the application layer', () => {
    expect(imports(read('packages/contracts/src/director-blueprint.ts')).sort()).toEqual([
      './studio-editor',
      'zod',
    ]);
    for (const file of [
      'packages/domain/src/director-linter.ts',
      'packages/domain/src/director-sidecar.ts',
    ])
      expect(
        imports(read(file)).filter((s) => s.includes('application')),
        file,
      ).toEqual([]);
    expect(read('packages/contracts/src/director-blueprint.ts')).not.toMatch(
      /shotIntentSnapshotRefV1Schema|qcFeedbackEnvelopeV1Schema|productionScopeRefV1Schema/u,
    );
  });

  // The wiring surfaces: package barrels (including `ApplicationService` in
  // `packages/application/src/index.ts`), loopback, MCP and every app. Other domain or application
  // modules (M09B, M09C) may import M09A directly; that is not wiring (WS-M09B-KI1).
  const wiringSurfaces = [
    /^packages\/[^/]+\/src\/index\.tsx?$/u,
    /^packages\/loopback-transport\//u,
    /^packages\/mcp-contracts\//u,
    /^apps\//u,
  ];
  const m09aReference = /director-(?:blueprint|linter|sidecar|intake-service)/u;
  const wiredInto = (files: ReadonlyArray<{ file: string; source: string }>) =>
    files
      .filter(
        ({ file, source }) =>
          wiringSurfaces.some((surface) => surface.test(file)) && m09aReference.test(source),
      )
      .map(({ file }) => file);

  it('is not exported from a barrel or wired into ApplicationService, loopback, MCP or apps', () => {
    const sources = (directory: string): string[] =>
      readdirSync(path.join(repositoryRoot, directory), { withFileTypes: true }).flatMap(
        (entry) => {
          const relative = `${directory}/${entry.name}`;
          if (entry.isDirectory())
            return /^(?:node_modules|dist|dist-web|coverage)$/u.test(entry.name)
              ? []
              : sources(relative);
          return /\.tsx?$/u.test(entry.name) ? [relative] : [];
        },
      );
    const files = [...sources('apps'), ...sources('packages')].filter(
      (file) => !owned.includes(file),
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
      ['packages/contracts/src/index.ts', "export * from './director-blueprint';"],
      [
        'packages/domain/src/index.ts',
        "export { lintDirectorBlueprint } from './director-linter';",
      ],
      [
        'packages/application/src/index.ts',
        "import { directorIntake } from './director-intake-service';",
      ],
      [
        'packages/loopback-transport/src/server/index.ts',
        "from '../../../domain/src/director-sidecar'",
      ],
      ['packages/mcp-contracts/src/index.ts', "import '../../contracts/src/director-blueprint';"],
      [
        'apps/mcp-server/src/server.ts',
        "from '../../../packages/application/src/director-intake-service'",
      ],
      [
        'apps/studio-web/src/M06Studio.tsx',
        "from '../../../packages/contracts/src/director-blueprint'",
      ],
    ].map(([file, source]) => ({ file: file ?? '', source: source ?? '' }));
    expect(wiredInto(wiring)).toEqual(wiring.map(({ file }) => file));
    const direct = [
      ['packages/domain/src/material-planner.ts', "from './director-sidecar'"],
      ['packages/application/src/material-engine-service.ts', "from './director-intake-service'"],
      ['packages/contracts/src/material-manifest.ts', "from './director-blueprint'"],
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
    [
      'apps/control-plane/src/production/repair.ts',
      'packages/application/src/prompt-engine-service.ts',
    ],
    ['packages/application/src/index.ts', 'packages/application/src/current-shot-prompt.ts'],
    ['packages/application/src/index.ts', 'packages/application/src/director-preview-service.ts'],
    [
      'packages/application/src/index.ts',
      'packages/application/src/director-shot-proposal-service.ts',
    ],
    ['packages/application/src/index.ts', 'packages/application/src/director-source-service.ts'],
    [
      'packages/application/src/index.ts',
      'packages/application/src/technical-qc-request-service.ts',
    ],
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
      for (const entry of readdirSync(path.join(repositoryRoot, directory), {
        withFileTypes: true,
      })) {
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
      (file) => !owned.includes(file) && !isSurface(file) && m09aReference.test(read(file)),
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
      'packages/application/src/director-source-service.ts',
      'packages/application/src/technical-qc-request-service.ts',
      'packages/application/src/material-engine-service.ts',
    ];
    const surfaces = [
      {
        file: 'packages/application/src/index.ts',
        source:
          "import { directorPreview } from './director-preview-service'; import { directorShotProposal } from './director-shot-proposal-service'; import { directorSourceRead } from './director-source-service'; import { TechnicalQcRequestService } from './technical-qc-request-service';",
      },
      {
        file: 'apps/mcp-server/src/server.ts',
        source: "from '../../../packages/application/src/material-engine-service'",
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
