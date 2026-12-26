import { migrationOwnershipViolations } from '../helpers/migration-ownership';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { segmentIntelligencePlan } from '../../packages/application/src/segment-intelligence-service';
import type { EditProposalV1 } from '../../packages/contracts/src/studio-editor';
import { canonicalEditorJson, editorSha256 } from '../../packages/domain/src/editor-canonical';
import { simulateEditorCommands } from '../../packages/domain/src/editor-commands';
import { validateEditProposal } from '../../packages/domain/src/editor-proposals';
import { CREATED_AT, makeObservation, makeTarget, OMNI_DURATIONS } from '../fixtures/m09d/builders';
import { scenario } from '../fixtures/m09d/scenario';
import { loopbackOperations } from '../../packages/loopback-transport/src/contracts/index';

const root = process.cwd();
const read = (relative: string) => readFileSync(path.join(root, relative), 'utf8');
const OWNED_CODE = [
  'packages/contracts/src/segment-intelligence.ts',
  'packages/domain/src/segment-candidates.ts',
  'packages/domain/src/take-comparison.ts',
  'packages/domain/src/director-decision.ts',
  'packages/application/src/segment-intelligence-service.ts',
];

/** Every string in an output is an id, digest, token, tick, rational, time or MIME — never prose. */
function strings(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) for (const v of value) strings(v, out);
  else if (value && typeof value === 'object')
    for (const v of Object.values(value)) strings(v, out);
  return out;
}

describe('§9.1 scenario end to end through the service (in memory)', () => {
  it('boundary: allows only the named Director and I5 loopback routes', () => {
    const routes = (ops: readonly string[]) =>
      ops.filter((op) => /director|material|prompt|segment/iu.test(op));
    const expected = [
      'studioDirectorPreview',
      'studioDirectorShotProposal',
      'studioSegmentIntelligenceEvaluate',
      'studioSegmentIntelligenceRead',
    ];
    expect(routes(loopbackOperations)).toEqual(expected);
    expect(routes([...loopbackOperations, 'studioSegmentAutoApply'])).not.toEqual(expected);
  });
  function run(extra: Partial<Parameters<typeof segmentIntelligencePlan>[0]> = {}) {
    const s = scenario();
    const target = makeTarget(s.segA, [{ take: s.A, segment: s.segA }], {
      profileDigest: s.profile.profileDigest,
    });
    const input = {
      intent: s.intent,
      shot: s.shot,
      profile: s.profile,
      qc: s.qc,
      materialRisks: s.materialRisks,
      target,
      repair: { routeDurations: OMNI_DURATIONS },
      createdAt: CREATED_AT,
      ...extra,
    };
    return { s, input, target, plan: segmentIntelligencePlan(input) };
  }

  it('A, C, B → technical preference for A [0, 92160) → one reviewable trim → M07 select/trim brief', () => {
    const { s, input, target, plan } = run();
    const before = canonicalEditorJson(input);
    const byAsset = (id: string) => plan.candidates.find((c) => c.assetId === id)!;
    expect(
      plan.comparison.ranking.map(
        (r) => plan.candidates.find((c) => c.candidateId === r.candidateId)!.assetId,
      ),
    ).toEqual([s.A.assetId, s.C.assetId, s.B.assetId]);
    expect([byAsset(s.A.assetId).range.outPTS, byAsset(s.A.assetId).range.outputFrames]).toEqual([
      '111360',
      '174',
    ]);
    expect(byAsset(s.B.assetId).risks).toEqual(['continuity_input_risk', 'zero_handle']);
    for (const c of plan.candidates)
      expect(Object.values(c.axes)).toEqual(['UNCERTAIN', 'UNCERTAIN', 'UNCERTAIN', 'UNCERTAIN']);

    const d = plan.decision;
    expect([d.outcome, d.chosen?.window.anchor, d.chosen?.window.basis]).toEqual([
      'TECHNICAL_PREFERENCE_REVIEW',
      'head',
      'deterministic_fallback',
    ]);
    expect(d.chosen!.window.range).toEqual({
      sourceId: 'src_a',
      inPTS: '0',
      outPTS: '92160',
      timebase: { num: 1, den: 15360 },
      microseconds: { inPTS: '0', outPTS: '6000000' },
      outputFrames: '144',
    });
    const proposal = (d.m07 as { proposal: EditProposalV1 }).proposal;
    expect(validateEditProposal(proposal, editorSha256)).toEqual(proposal);
    const after = simulateEditorCommands(
      target.request.targetSnapshot.document,
      proposal.operations,
      () => ({ num: 1, den: 15360 }),
      () => 'unused',
    ).document.clips[0]!;
    expect(after.durationFrames).toBe('144');
    expect(proposal.uncertainty.assumptions).toContain('window_anchor_head');
    expect(plan.brief).toMatchObject({
      route: 'm07_select_trim',
      generation: null,
      stopReason: null,
    });
    // Deterministic, and the inputs are untouched.
    expect(segmentIntelligencePlan(input)).toEqual(plan);
    expect(canonicalEditorJson(input)).toBe(before);
  });

  it('every take contradicted by a person → a Rule 12 regeneration brief for 8 s, nothing executed', () => {
    const s0 = scenario();
    const observations = [s0.A, s0.B, s0.C].map((t) =>
      makeObservation(t, s0.intent, { from: 0, to: 1, axis: 'action', verdict: 'CONTRADICTED' }),
    );
    const { plan } = run({ observations });
    expect(plan.decision.outcome).toBe('INSUFFICIENT_FOOTAGE');
    expect(plan.decision.m07.kind).toBe('insufficient');
    expect(plan.brief).toMatchObject({
      route: 'new_generation_rule12',
      requiresHumanApproval: true,
      executionBoundary: 'm09d_repair_brief_only',
      generation: {
        editorialMicroseconds: '6000000',
        proposedProviderDuration: '8s',
        quantity: 1,
        approval: 'rule12_individual',
        executionBoundary: 'm09d_regeneration_brief_only',
      },
    });
  });

  it('outputs carry no free text: every string is an id, digest, token, tick or timestamp', () => {
    const { plan } = run();
    const allowed = /^(?:[A-Za-z0-9_-]{1,128}|\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)$/u;
    const all = strings(plan);
    expect(all.length).toBeGreaterThan(50);
    expect(all.filter((v) => !allowed.test(v))).toEqual([]);
    // control: prose is caught
    expect(strings({ note: 'nhân vật bước vào' }).filter((v) => !allowed.test(v))).toHaveLength(1);
  });
});

describe('source guards (acceptance 16)', () => {
  const specifiers = (source: string) =>
    [...source.matchAll(/(?:from|import)\s+['"]([^'"]+)['"]/gu)].map((m) => m[1] ?? '');
  const code = (source: string) =>
    source
      .replace(/\/\*[\s\S]*?\*\//gu, '')
      .replace(/^\s*\/\/.*$/gmu, '')
      .replace(/\s\/\/\s.*$/gmu, '');

  it('owned code imports no adapter, persistence, app, process, network, file, supplier or FFmpeg module', () => {
    for (const file of OWNED_CODE)
      for (const specifier of specifiers(read(file)))
        expect(specifier).not.toMatch(
          /adapters\/|persistence\/|apps\/|child_process|supplier|media-tooling|ffmpeg|^node:|^(?:fs|net|http|https)$/u,
        );
    expect(specifiers(read(OWNED_CODE[0]!)).sort()).toEqual([
      './cinematic-qc',
      './production-boundary',
      './prompt-package',
      './studio-editor',
      'zod',
    ]);
    // The prompt-package import is type-only (task file: "(types)").
    expect(read(OWNED_CODE[0]!)).toMatch(
      /import type \{ PromptRepairRoutingV1 \} from '\.\/prompt-package';/u,
    );
  });

  it('owned code names no approval, enqueue, intent write, apply, persistence or model call', () => {
    const forbidden =
      /\b(?:approvalsPrepare|approvalsDecide|liveJobsEnqueue|generationIntent\w*|ApplicationService|studioGenerationDraftSave|createApprovalRequest|applyProposal|editorProposalCreate|createProposal|SupplierCliPort|promptEngineAssist)\b/u;
    for (const file of OWNED_CODE) expect(code(read(file))).not.toMatch(forbidden);
    expect(code('const x = applyProposal(); // note\n/* liveJobsEnqueue */')).toMatch(forbidden);
    expect(code('/* applyProposal */\n// liveJobsEnqueue')).not.toMatch(forbidden);
  });

  const wiringSurfaces = [
    /^packages\/[^/]+\/src\/index\.tsx?$/u,
    /^packages\/loopback-transport\//u,
    /^packages\/mcp-contracts\//u,
    /^apps\//u,
  ];
  const m09dReference = /segment-(?:intelligence|candidates)|take-comparison|director-decision/u;
  const i5Bridges: Record<string, string[]> = {
    'packages/application/src/index.ts': ['./studio-segment-intelligence-service'],
    'packages/persistence/src/index.ts': [
      './segment-intelligence-repository',
      '../../contracts/src/studio-segment-intelligence',
    ],
    'packages/loopback-transport/src/contracts/index.ts': [
      '../../../application/src/studio-segment-intelligence-service',
    ],
  };
  const withoutI5Bridges = (file: string, source: string) =>
    (i5Bridges[file] ?? []).reduce(
      (s, module) => s.replaceAll(`'${module}'`, "'authorized_i5_bridge'"),
      source,
    );
  const wiredInto = (files: ReadonlyArray<{ file: string; source: string }>) =>
    files
      .filter(
        ({ file, source }) =>
          wiringSurfaces.some((surface) => surface.test(file)) &&
          m09dReference.test(withoutI5Bridges(file, source)),
      )
      .map(({ file }) => file);

  it('boundary: is not exported from a barrel or wired beyond the explicit I5 bridges', () => {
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
    expect(wiredInto(surfaces.map((file) => ({ file, source: read(file) })))).toEqual([]);
  });

  it('boundary: still catches a barrel or wiring reference, and allows direct module imports (control)', () => {
    expect(
      wiredInto([
        {
          file: 'packages/persistence/src/index.ts',
          source:
            "import type { SegmentIntelligencePins } from '../../application/src/studio-segment-intelligence-service';",
        },
      ]),
    ).toEqual(['packages/persistence/src/index.ts']);
    for (const [file, modules] of Object.entries(i5Bridges)) {
      const allowed = modules.map((m) => `import '${m}';`).join('\n');
      expect(wiredInto([{ file, source: allowed }])).toEqual([]);
      expect(
        wiredInto([{ file, source: allowed + "\nimport '../../domain/src/director-decision';" }]),
      ).toEqual([file]);
    }
    const wiring = [
      ['packages/contracts/src/index.ts', "export * from './segment-intelligence';"],
      ['packages/domain/src/index.ts', "export { compareTakes } from './take-comparison';"],
      [
        'packages/application/src/index.ts',
        "import { segmentIntelligencePlan } from './segment-intelligence-service';",
      ],
      [
        'packages/loopback-transport/src/server/index.ts',
        "from '../../../domain/src/director-decision'",
      ],
      ['packages/mcp-contracts/src/index.ts', "import '../../contracts/src/segment-intelligence';"],
      [
        'apps/studio-web/src/FootageMode.tsx',
        "from '../../../packages/domain/src/segment-candidates'",
      ],
    ].map(([file, source]) => ({ file: file ?? '', source: source ?? '' }));
    expect(wiredInto(wiring)).toEqual(wiring.map(({ file }) => file));
    const direct = [['packages/domain/src/some-later-engine.ts', "from './director-decision'"]].map(
      ([file, source]) => ({ file: file ?? '', source: source ?? '' }),
    );
    expect(wiredInto(direct)).toEqual([]);
  });

  it('adds no migration beyond 041 and registers no producer in persistence', () => {
    const migrations = readdirSync(path.join(root, 'packages/persistence/migrations'), {
      withFileTypes: true,
    })
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name);
    expect(migrationOwnershipViolations(migrations, ['M09D'])).toEqual([]);
    expect(migrationOwnershipViolations([...migrations, '044_hypothetical.sql'], ['M09D'])).toEqual(
      ['044_hypothetical.sql'],
    );
    expect(read('packages/persistence/src/index.ts')).not.toMatch(/m09d_segment_intelligence/u);
  });
});
