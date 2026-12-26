import { migrationOwnershipViolations } from '../helpers/migration-ownership';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { loopbackOperations } from '../../packages/loopback-transport/src/contracts/index';
import { directorIntake } from '../../packages/application/src/director-intake-service';
import {
  promptEngineAssist,
  promptEngineRepair,
} from '../../packages/application/src/prompt-engine-service';
import { parseStudioScriptImport } from '../../packages/application/src/studio-script-import';
import { generationIntentSchema } from '../../packages/contracts/src/index';
import { canonicalEditorJson } from '../../packages/domain/src/editor-canonical';
import { validatePromptPackage } from '../../packages/domain/src/prompt-compiler';
import { allKindsActions, envelope } from '../fixtures/m09c/envelopes';
import {
  CAST,
  compileFixture,
  FLOW,
  PRIVATE_NOTE,
  PROMPT_SCRIPT,
  scopeFor,
  STORYBOARD_TARGET,
} from '../fixtures/m09c/materials';
import { ReplaySupplierCliPort, replayFixture } from '../fixtures/m09c/replay-port';

const root = process.cwd();
const read = (relative: string) => readFileSync(path.join(root, relative), 'utf8');

describe('script → director intake → material engine → prompt engine (end to end)', () => {
  it('compiles, repairs and assists without touching the M06 preview or any input', async () => {
    const context = { characters: CAST, providers: [FLOW], existingSceneCount: 0 };
    const { preview } = directorIntake(PROMPT_SCRIPT, context);
    expect(preview).toStrictEqual(parseStudioScriptImport(PROMPT_SCRIPT, CAST, [FLOW], 0));

    const run = compileFixture();
    const sidecarBefore = canonicalEditorJson(run.sidecar);
    const shots = run.sidecar.scenes.reduce((n, s) => n + s.shots.length, 0);
    expect(run.packages.length + run.refusals.length).toBe(shots);
    for (const pkg of run.packages) {
      expect(validatePromptPackage(pkg)).toStrictEqual(pkg);
      expect(generationIntentSchema.shape.prompt.safeParse(pkg.renderedText).success).toBe(true);
      expect(pkg.executionBoundary).toBe('m09c_proposal_only');
    }
    const board = compileFixture(STORYBOARD_TARGET);
    expect(board.packages.length + board.refusals.length).toBe(shots);
    expect(board.refusals.map((r) => r.reasons[0]?.reason)).toEqual(['SHOT_SPEC_UNUSABLE']);

    const parent = run.packages.find(
      (p) => p.lineage.sceneOrder === 1 && p.lineage.shotOrder === 1,
    )!;
    const repair = promptEngineRepair(
      parent,
      envelope(scopeFor(1, 1), parent.lineage.intentSnapshotDigest!, allKindsActions()),
    );
    expect(repair.routing.routes).toHaveLength(5);
    expect(repair.deltas).toHaveLength(1);
    expect(repair.package).toMatchObject({
      origin: 'repair',
      parentPackageDigest: parent.packageDigest,
    });

    const assisted = await promptEngineAssist(
      parent,
      [new ReplaySupplierCliPort(replayFixture('valid-agy'))],
      { enabled: true, mode: 'replay' },
    );
    expect(assisted.ok).toBe(true);
    if (assisted.ok) expect(assisted.value.parentPackageDigest).toBe(parent.packageDigest);

    for (const text of [
      ...run.packages.map((p) => p.renderedText),
      repair.package.renderedText,
      JSON.stringify(repair.deltas),
      assisted.ok ? assisted.value.renderedText : '',
    ])
      expect(text).not.toContain(PRIVATE_NOTE);
    expect(canonicalEditorJson(run.sidecar)).toBe(sidecarBefore);
    // Nothing is written anywhere: the same run compiles to the same digests.
    expect(compileFixture().packages.map((p) => p.packageDigest)).toEqual(
      run.packages.map((p) => p.packageDigest),
    );
  });
});

describe('static boundaries (acceptance 21)', () => {
  const OWNED_CODE = [
    'packages/contracts/src/prompt-package.ts',
    'packages/domain/src/prompt-compiler.ts',
    'packages/domain/src/prompt-repair-delta.ts',
    'packages/domain/src/prompt-assist.ts',
    'packages/application/src/prompt-engine-service.ts',
  ];
  const DOMAIN = OWNED_CODE.filter((f) => f.startsWith('packages/domain/'));
  const specifiers = (source: string) =>
    [...source.matchAll(/(?:from|import)\s*\(?\s*'([^']+)'/gu)].map((m) => m[1] ?? '');
  /** Code without comments: comments may describe the boundary they keep. */
  const code = (source: string) =>
    source
      .replace(/\/\*[\s\S]*?\*\//gu, '')
      .replace(/^\s*\/\/.*$/gmu, '')
      .replace(/\s\/\/\s.*$/gmu, '');

  it('owned code imports no adapter, persistence, app, process, network or file module', () => {
    for (const file of OWNED_CODE)
      for (const specifier of specifiers(read(file)))
        expect(specifier).not.toMatch(
          /adapters\/|persistence\/|apps\/|child_process|^node:(?:net|http|https|dgram|tls|fs)|^(?:fs|net|http|https)$/u,
        );
    for (const file of DOMAIN)
      for (const specifier of specifiers(read(file))) expect(specifier).not.toMatch(/supplier/u);
    expect(specifiers(read(OWNED_CODE[0]!)).sort()).toEqual([
      './material-manifest',
      './production-boundary',
      './studio-editor',
      'zod',
    ]);
  });

  it('owned code names no approval, enqueue, intent-write or ApplicationService symbol', () => {
    const forbidden =
      /\b(?:approvalsPrepare|approvalsDecide|liveJobsEnqueue|generationIntent\w*|ApplicationService|studioGenerationDraftSave|createApprovalRequest)\b/u;
    for (const file of OWNED_CODE) expect(code(read(file))).not.toMatch(forbidden);
    // control: the stripped scan still sees code
    expect(code('const x = liveJobsEnqueue(); // note\n/* approvalsPrepare */')).toMatch(forbidden);
    expect(code('/* approvalsPrepare */\n// liveJobsEnqueue')).not.toMatch(forbidden);
  });

  const wiringSurfaces = [
    /^packages\/[^/]+\/src\/index\.tsx?$/u,
    /^packages\/loopback-transport\//u,
    /^packages\/mcp-contracts\//u,
    /^apps\//u,
  ];
  const m09cReference = /prompt-(?:package|compiler|repair-delta|assist|engine-service)/u;
  const wiredInto = (files: ReadonlyArray<{ file: string; source: string }>) =>
    files
      .filter(
        ({ file, source }) =>
          wiringSurfaces.some((surface) => surface.test(file)) && m09cReference.test(source),
      )
      .map(({ file }) => file);

  it('is wired only into the PO-authorized Studio surfaces, with no MCP or generic barrel export', () => {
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
    const files = [...walk('apps'), ...walk('packages')].filter((f) => !OWNED_CODE.includes(f));
    const surfaces = files.filter((file) => wiringSurfaces.some((surface) => surface.test(file)));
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
    expect(wiredInto(surfaces.map((file) => ({ file, source: read(file) }))).sort()).toEqual([
      // Standalone job wiring and the L15 production stages share assist and evidence services.
      'apps/control-plane/src/ai-cut.ts',
      'apps/control-plane/src/production-run-service.ts',
      'apps/control-plane/src/production/brief-job.ts',
      'apps/control-plane/src/production/cut-proposal.ts',
      'apps/control-plane/src/production/planning.ts',
      'apps/control-plane/src/production/quality.ts',
      'apps/control-plane/src/production/repair.ts',
      'apps/control-plane/src/studio-ai-qc.ts',
      'apps/control-plane/src/studio-prompt-assist.ts',
      'apps/control-plane/src/studio.ts',
      // The prompt panels and fixtures use the authenticated Studio client.
      'apps/studio-web/src/PromptAssistPanel.test.tsx',
      'apps/studio-web/src/PromptAssistPanel.tsx',
      'apps/studio-web/src/PromptBatchPanel.test.tsx',
      'apps/studio-web/src/PromptBatchPanel.tsx',
      // ApplicationService and authenticated Studio transport wire the named operations.
      'packages/application/src/index.ts',
      'packages/loopback-transport/src/bootstrap/index.ts',
      'packages/loopback-transport/src/browser-client/index.ts',
      'packages/loopback-transport/src/contracts/studio-production.ts',
      'packages/loopback-transport/src/server/index.ts',
    ]);
  });

  it('still catches a barrel or wiring reference, and allows direct module imports (control)', () => {
    const wiring = [
      ['packages/contracts/src/index.ts', "export * from './prompt-package';"],
      [
        'packages/domain/src/index.ts',
        "export { compilePromptPackages } from './prompt-compiler';",
      ],
      [
        'packages/application/src/index.ts',
        "import { promptEngineCompile } from './prompt-engine-service';",
      ],
      [
        'packages/loopback-transport/src/server/index.ts',
        "from '../../../domain/src/prompt-assist'",
      ],
      ['packages/mcp-contracts/src/index.ts', "import '../../contracts/src/prompt-package';"],
      ['apps/mcp-server/src/server.ts', "from '../../../packages/domain/src/prompt-repair-delta'"],
      [
        'apps/studio-web/src/M06Studio.tsx',
        "from '../../../packages/contracts/src/prompt-package'",
      ],
    ].map(([file, source]) => ({ file: file ?? '', source: source ?? '' }));
    expect(wiredInto(wiring)).toEqual(wiring.map(({ file }) => file));
    const direct = [
      ['packages/domain/src/some-later-engine.ts', "from './prompt-compiler'"],
      ['packages/application/src/some-later-service.ts', "from './prompt-engine-service'"],
    ].map(([file, source]) => ({ file: file ?? '', source: source ?? '' }));
    expect(wiredInto(direct)).toEqual([]);
  });

  const ALLOWED_BRIDGES = Object.entries({
    // Standalone AI Cut composes evidence extraction, persistence, QC, and cut application.
    'apps/control-plane/src/ai-cut.ts': [
      'packages/adapters/src/ai-cut-storage.ts',
      'packages/adapters/src/ai-cut.ts',
      'packages/adapters/src/studio-ai-qc.ts',
      'packages/application/src/ai-cut.ts',
      'packages/application/src/studio-ai-qc.ts',
      'packages/contracts/src/ai-cut.ts',
      'packages/contracts/src/studio-prompt-assist.ts',
    ],
    // Draft editing uses validated cut operations and the shared QC summaries.
    'apps/control-plane/src/ai-draft-cut.ts': ['packages/application/src/studio-ai-qc.ts'],
    // Assembly validates take ranges and invokes the existing cut editor and draft builder.
    'apps/control-plane/src/production/assembly.ts': ['packages/contracts/src/production-run.ts'],
    // The brief worker shares the supplier job log and filtering adapter.
    'apps/control-plane/src/production/brief-job.ts': [
      'packages/adapters/src/supplier-cli/prompt-assist-storage.ts',
    ],
    // Cut proposals use the shared editor contract, diagnostic job port, and workflow receipt.
    'apps/control-plane/src/production/cut-proposal.ts': [
      'packages/contracts/src/ai-cut.ts',
      'packages/contracts/src/studio-prompt-assist.ts',
      'packages/contracts/src/workflow-runtime.ts',
    ],
    // Generation status maps job progress to production item state.
    'apps/control-plane/src/production/generation-status.ts': [
      'packages/contracts/src/production-run.ts',
    ],
    // Job configuration validates the production item and quote contract.
    'apps/control-plane/src/production/job-config.ts': ['packages/contracts/src/production-run.ts'],
    // Planning invokes the staged prompt assistant and records supplier manifests and job diagnostics.
    'apps/control-plane/src/production/planning.ts': [
      'packages/adapters/src/supplier-cli/prompt-assist-storage.ts',
      'packages/application/src/studio-prompt-assist.ts',
      'packages/contracts/src/production-run.ts',
      'packages/contracts/src/studio-prompt-assist.ts',
    ],
    // Production QC reuses Studio QC, its staging manifest and diagnostics, and records workflow findings.
    'apps/control-plane/src/production/quality.ts': [
      'packages/adapters/src/studio-ai-qc.ts',
      'packages/application/src/studio-ai-qc.ts',
      'packages/contracts/src/production-run.ts',
      'packages/contracts/src/studio-ai-qc.ts',
      'packages/contracts/src/studio-prompt-assist.ts',
      'packages/contracts/src/workflow-runtime.ts',
    ],
    // Repair compiles the current prompt package and logs staged inputs on the shared supplier path.
    'apps/control-plane/src/production/repair.ts': [
      'packages/contracts/src/studio-prompt-assist.ts',
    ],
    // Reports read the pinned production run and its public receipt shapes.
    'apps/control-plane/src/production/report.ts': ['packages/contracts/src/production-run.ts'],
    // The coordinator binds production stages and their board and workflow contracts.
    'apps/control-plane/src/production-run-service.ts': [
      'packages/application/src/studio-prompt-assist.ts',
      'packages/contracts/src/production-run.ts',
      'packages/contracts/src/studio-prompt-assist.ts',
      'packages/contracts/src/workflow-runtime.ts',
    ],
    // Runtime composes workflow supervision, local QC probes, and draft editing.
    'apps/control-plane/src/runtime.ts': ['packages/contracts/src/workflow-runtime.ts'],
    // Standalone QC composes the shared service, local evidence adapter, and diagnostic storage.
    'apps/control-plane/src/studio-ai-qc.ts': [
      'packages/adapters/src/studio-ai-qc.ts',
      'packages/application/src/studio-ai-qc.ts',
      'packages/contracts/src/studio-prompt-assist.ts',
    ],
    // Standalone assist composes local evidence, QC, job logs, and the preset lesson ledger.
    'apps/control-plane/src/studio-prompt-assist.ts': [
      'packages/adapters/src/studio-ai-qc.ts',
      'packages/adapters/src/studio-prompt-evidence.ts',
      'packages/adapters/src/supplier-cli/prompt-assist-storage.ts',
      'packages/adapters/src/supplier-cli/prompt-lesson-ledger.ts',
      'packages/application/src/studio-ai-qc.ts',
      'packages/application/src/studio-prompt-assist.ts',
      'packages/contracts/src/studio-prompt-assist.ts',
    ],
    // Studio composition supplies the shared prompt diagnostic storage for its job handlers.
    'apps/control-plane/src/studio.ts': [
      'packages/adapters/src/supplier-cli/prompt-assist-storage.ts',
    ],
    // ApplicationService exposes the shipped director, prompt, QC, and workflow operations and contracts.
    'packages/application/src/index.ts': [
      'packages/application/src/current-shot-prompt.ts',
      'packages/application/src/director-preview-service.ts',
      'packages/application/src/director-shot-proposal-service.ts',
      'packages/contracts/src/studio-ai-qc.ts',
      'packages/contracts/src/studio-prompt-assist.ts',
      'packages/contracts/src/workflow-runtime.ts',
    ],
    // The authenticated browser client encodes the shipped cut, QC, and prompt operations.
    'packages/loopback-transport/src/browser-client/index.ts': [
      'packages/contracts/src/ai-cut.ts',
      'packages/contracts/src/studio-ai-qc.ts',
      'packages/contracts/src/studio-prompt-assist.ts',
    ],
    // The Studio facade exposes named production, cut, QC, and prompt helpers and view types.
    'packages/loopback-transport/src/contracts/studio-production.ts': [
      'packages/contracts/src/ai-cut.ts',
      'packages/contracts/src/production-run.ts',
      'packages/contracts/src/studio-ai-qc.ts',
      'packages/contracts/src/studio-prompt-assist.ts',
    ],
    // SQLite composition owns production assembly, workflow, segment intelligence, and QC reads.
    'packages/persistence/src/index.ts': ['packages/contracts/src/workflow-runtime.ts'],
  }).flatMap(([surface, bridges]) => bridges.map((bridge) => [surface, bridge]));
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
        .filter((bridge) =>
          specifiers(source).some(
            (specifier) =>
              path.resolve(path.dirname(file), specifier) ===
              path.resolve(bridge.replace(/\.ts$/u, '')),
          ),
        )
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
      (file) => !OWNED_CODE.includes(file) && !isSurface(file) && m09cReference.test(read(file)),
    );
    expect(bridges).toContain('packages/application/src/director-preview-service.ts');
    const surfaces = files.filter(isSurface).map((file) => ({ file, source: read(file) }));
    expect(bridgedInto(surfaces, bridges).sort()).toEqual([...ALLOWED_BRIDGES].sort());
    expect(m09Routes(loopbackOperations)).toEqual(ALLOWED_ROUTES);
  });

  it('still catches an unlisted bridge or route next to the allowlisted ones (control)', () => {
    const bridges = [
      'packages/application/src/director-preview-service.ts',
      'packages/application/src/director-shot-proposal-service.ts',
      'packages/application/src/later-prompt-service.ts',
    ];
    const surfaces = [
      {
        file: 'packages/application/src/index.ts',
        source:
          "import { directorPreview } from './director-preview-service'; import { directorShotProposal } from './director-shot-proposal-service';",
      },
      {
        file: 'apps/mcp-server/src/server.ts',
        source: "from '../../../packages/application/src/later-prompt-service'",
      },
    ];
    expect(bridgedInto(surfaces, bridges)).not.toEqual(ALLOWED_BRIDGES);
    expect(bridgedInto(surfaces.slice(0, 1), bridges)).toEqual(
      ALLOWED_BRIDGES.filter(
        ([file, bridge]) =>
          file === 'packages/application/src/index.ts' && bridges.includes(bridge ?? ''),
      ),
    );
    expect(m09Routes([...loopbackOperations, 'studioLaterPrompt'])).not.toEqual(ALLOWED_ROUTES);
  });

  it('adds no migration beyond 041, and the app composer does not import M09C', () => {
    const migrations = readdirSync(path.join(root, 'packages/persistence/migrations'), {
      withFileTypes: true,
    })
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name);
    expect(migrationOwnershipViolations(migrations, ['M09C'])).toEqual([]);
    expect(migrationOwnershipViolations([...migrations, '044_hypothetical.sql'], ['M09C'])).toEqual(
      ['044_hypothetical.sql'],
    );
    expect(read('apps/studio-web/src/studio-rules.ts')).not.toMatch(/prompt-(?:compiler|package)/u);
  });
});
