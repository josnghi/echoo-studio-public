import { migrationOwnershipViolations } from '../helpers/migration-ownership';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { editorialPlan } from '../../packages/application/src/editorial-plan-service';
import { MCP_TOOL_SPECS } from '../../packages/mcp-contracts/src/index';
import { canonicalEditorJson } from '../../packages/domain/src/editor-canonical';
import { validateEditorialPlan } from '../../packages/domain/src/editorial-plan';
import { CREATED_AT, makeTarget, OMNI_DURATIONS } from '../fixtures/m09d/builders';
import { S3_EXPECTED, S3_LABEL, s3Handover } from '../fixtures/m09d/s3-handover';
import { loopbackOperations } from '../../packages/loopback-transport/src/contracts/index';

const root = process.cwd();
const read = (relative: string) => readFileSync(path.join(root, relative), 'utf8');
/** Slice 2 code: the new modules and the Slice 1 modules it edits (N1, N5, N6). */
const NEW_CODE = [
  'packages/contracts/src/editorial-plan.ts',
  'packages/domain/src/editorial-plan.ts',
  'packages/application/src/editorial-plan-service.ts',
];
const EDITED_CODE = [
  'packages/contracts/src/segment-intelligence.ts',
  'packages/domain/src/segment-candidates.ts',
  'packages/domain/src/director-decision.ts',
];
const OWNED_CODE = [...NEW_CODE, ...EDITED_CODE];

function strings(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) for (const v of value) strings(v, out);
  else if (value && typeof value === 'object')
    for (const v of Object.values(value)) strings(v, out);
  return out;
}

describe('S3 handover end to end (acceptance 9, 12) — SYNTHETIC, raw files not verified', () => {
  function run(extra: Partial<Parameters<typeof editorialPlan>[0]> = {}) {
    const f = s3Handover();
    const input = {
      intent: f.intent,
      shot: f.shot,
      profile: f.profile,
      qc: f.qc,
      placement: { anchors: [f.impact] },
      audioObservations: [f.noTransient],
      graftDonors: [f.graftC4],
      target: makeTarget(f.segC2, [{ take: f.C2, segment: f.segC2 }], {
        profileDigest: f.profile.profileDigest,
      }),
      repair: { routeDurations: OMNI_DURATIONS },
      createdAt: CREATED_AT,
      ...extra,
    };
    return { f, input, result: editorialPlan(input) };
  }

  it('the fixture is labelled synthetic and unverified', () => {
    expect(S3_LABEL).toBe('synthetic_s3_handover_raw_files_unverified');
    const source = read('tests/fixtures/m09d/s3-handover.ts');
    expect(source).toMatch(
      /SYNTHETIC — derived from the S3 handover facts; raw files NOT verified/u,
    );
    expect(source).toMatch(/NOT the verified original ShotSpec/u);
  });

  it('C2 is the editorial candidate with an unresolved 12-frame / 500,000 µs deficit; nothing padded', () => {
    const { f, input, result } = run();
    const before = canonicalEditorJson(input);
    const { plan, decision, brief, comparison } = result;
    expect(validateEditorialPlan(plan)).toEqual(plan);
    // Slice 1 says insufficient, exactly as M07's insufficient shape.
    expect([decision.outcome, decision.m07]).toEqual([
      'INSUFFICIENT_FOOTAGE',
      {
        kind: 'insufficient',
        reason: 'INSUFFICIENT_FOOTAGE',
        requiredDuration: { frames: S3_EXPECTED.requiredFrames, fps: { num: 24, den: 1 } },
        availableDuration: { frames: S3_EXPECTED.retainedFrames, fps: { num: 24, den: 1 } },
      },
    ]);
    // N2: the range is kept exactly; the deficit is shown, never resolved by the plan.
    const c2 = comparison.candidates.find((c) => c.assetId === f.C2.assetId)!;
    expect(plan.status).toBe('EDITORIAL_CANDIDATE');
    expect(plan.durationDeficit).toEqual({
      candidateId: c2.candidateId,
      assetId: f.C2.assetId,
      range: {
        sourceId: 'src_c2',
        inPTS: '0',
        outPTS: '84480',
        timebase: { num: 1, den: 15360 },
        microseconds: { inPTS: '0', outPTS: S3_EXPECTED.retainedMicroseconds },
        outputFrames: S3_EXPECTED.retainedFrames,
      },
      containingSegment: { segmentId: 'SEG_C2_EVIDENCE_TRIM', segmentRevision: 1 },
      required: {
        frames: S3_EXPECTED.requiredFrames,
        microseconds: S3_EXPECTED.requiredMicroseconds,
        fps: { num: 24, den: 1 },
        handleFrames: '0',
      },
      available: {
        frames: S3_EXPECTED.retainedFrames,
        microseconds: S3_EXPECTED.retainedMicroseconds,
      },
      deficit: { frames: S3_EXPECTED.deficitFrames, microseconds: S3_EXPECTED.deficitMicroseconds },
      options: ['accept_shorter', 'create_segment', 'request_regeneration_brief'],
      regenerationBriefId: brief!.briefId,
      fill: 'none',
      resolved: false,
    });
    expect(plan.durationDeficit!.range).toEqual(c2.range);
    expect(plan.candidates.preferred.map((e) => e.assetId)).toEqual([f.C2.assetId]);
    expect(plan.candidates.alternate.map((e) => [e.assetId, e.reasons])).toEqual([
      [f.C4.assetId, ['too_short']],
    ]);
    expect(plan.candidates.unrankable).toEqual([]);
    // No padding, duplication, retiming or edit: no operation exists anywhere in the plan.
    expect(JSON.stringify(plan)).not.toMatch(/"operations"|"speed"|"replaceTake"|"trim"/u);
    expect([plan.requiredPersonDecisions, plan.stopReasons]).toEqual([
      ['duration_acceptance', 'foley_repair'],
      ['DURATION_DEFICIT_UNRESOLVED'],
    ]);
    // Deterministic, and the inputs are untouched.
    expect(editorialPlan(input).plan).toEqual(plan);
    expect(canonicalEditorJson(input)).toBe(before);
  });

  it('foley_required at the human impact anchor (frame 34); C4 graft only as experimental A/B', () => {
    const { f, result } = run();
    const [foley, graft, ...rest] = result.plan.audio;
    expect(rest).toEqual([]);
    expect(foley).toMatchObject({
      kind: 'foley_required',
      audioRole: 'sfx',
      assetId: f.C2.assetId,
      atPTS: S3_EXPECTED.impactPTS,
      atMicroseconds: S3_EXPECTED.impactMicroseconds,
      frameOffset: S3_EXPECTED.impactFrame,
      anchorId: 'anc_c2_impact',
      observationId: 'aob_c2_no_transient',
      observedBy: 'human',
      personActionOnly: true,
      createsEditOperation: false,
    });
    expect(graft).toMatchObject({
      kind: 'cross_take_audio_graft',
      experimental: true,
      gate: 'human_ab_review',
      isDefault: false,
      createsEditOperation: false,
      recipient: { assetId: f.C2.assetId, anchorId: 'anc_c2_impact' },
      donor: { assetId: f.C4.assetId, sha256: f.C4.sha256 },
    });
    expect(result.plan.requiredPersonDecisions).not.toContain('graft_ab_review');
    // Human provenance for the anchor, the observation and the donor; nothing machine-claimed.
    expect(result.plan.provenance.humanDecision.map((r) => r.kind).sort()).toEqual([
      'audio_observation',
      'event_anchor',
      'graft_donor',
    ]);
    expect(result.plan.provenance.producerVlmJudgment).toEqual([]);
  });

  it('no regeneration is authorized; briefs stay ≤ 2 and follow the minimum of supplied limits', () => {
    const { result } = run();
    const { plan, brief } = result;
    expect(plan.authorizesRegeneration).toBe(false);
    expect(plan.authorizesAutoApply).toBe(false);
    expect(brief).toMatchObject({
      route: 'new_generation_rule12',
      requiresHumanApproval: true,
      executionBoundary: 'm09d_repair_brief_only',
      generation: {
        editorialMicroseconds: S3_EXPECTED.requiredMicroseconds,
        proposedProviderDuration: '8s',
        quantity: 1,
        approval: 'rule12_individual',
        executionBoundary: 'm09d_regeneration_brief_only',
      },
      attempt: { regenerationBriefLimit: 2, ordinal: 1 },
    });
    expect(plan.repairBrief).toEqual(brief);
    const limited = run({
      repair: { routeDurations: OMNI_DURATIONS, limits: { authorizedMaxAttempts: 1 } },
    }).result.brief!;
    expect(limited.attempt.regenerationBriefLimit).toBe(1);
    expect(result.brief!.attempt.limitSources).toEqual({
      profile: 2,
      authorizedMaxAttempts: null,
      maxAttemptCount: null,
    });
  });

  it('outputs carry no free text: every string is an id, digest, token, tick or timestamp', () => {
    const { result } = run();
    const allowed = /^(?:[A-Za-z0-9_-]{1,128}|\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)$/u;
    const all = strings(result.plan);
    expect(all.length).toBeGreaterThan(50);
    expect(all.filter((v) => !allowed.test(v))).toEqual([]);
    expect(all).not.toContain('CINEMATIC_PASS');
    expect(all).not.toContain('RELEASE_READY');
    expect(
      strings({ note: 'không có tiếng va chạm' }).filter((v) => !allowed.test(v)),
    ).toHaveLength(1);
  });
});

describe('source guards (acceptance 10, 11)', () => {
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
  const specifiers = (source: string) =>
    [...source.matchAll(/(?:from|import)\s+['"]([^'"]+)['"]/gu)].map((m) => m[1] ?? '');
  const code = (source: string) =>
    source
      .replace(/\/\*[\s\S]*?\*\//gu, '')
      .replace(/^\s*\/\/.*$/gmu, '')
      .replace(/\s\/\/\s.*$/gmu, '');
  const FORBIDDEN_IMPORT =
    /adapters\/|persistence\/|apps\/|loopback-transport|mcp-contracts|mcp-server|child_process|supplier|provider|media-tooling|ffmpeg|^node:|^(?:fs|net|http|https)$/u;
  const forbiddenImports = (source: string) =>
    specifiers(source).filter((s) => FORBIDDEN_IMPORT.test(s));

  it('owned code imports no persistence, adapter, supplier, app, loopback, MCP, process or file module', () => {
    for (const file of OWNED_CODE) expect([file, forbiddenImports(read(file))]).toEqual([file, []]);
    expect(specifiers(read(NEW_CODE[0]!)).sort()).toEqual([
      './segment-intelligence',
      './studio-editor',
      'zod',
    ]);
  });

  it('negative control: an injected forbidden import is caught', () => {
    for (const injected of [
      "import { openStudioDatabase } from '../../persistence/src/index';",
      "import { spawn } from 'node:child_process';",
      "import { SupplierCliPort } from '../../adapters/src/supplier-cli';",
      "import { McpToolRouter } from '../../mcp-contracts/src/index';",
      "import { startLoopback } from '../../loopback-transport/src/server/index';",
      "import { App } from '../../../apps/studio-web/src/App';",
    ]) {
      const tampered = `${injected}\n${read(NEW_CODE[1]!)}`;
      expect(forbiddenImports(tampered)).toHaveLength(1);
    }
  });

  it('owned code names no approval, enqueue, apply, persistence, generation or model call', () => {
    const forbidden =
      /\b(?:approvalsPrepare|approvalsDecide|liveJobsEnqueue|generationIntent\w*|ApplicationService|studioGenerationDraftSave|createApprovalRequest|applyProposal|editorProposalCreate|createProposal|SupplierCliPort|promptEngineAssist|submitGeneration|enqueue\w*)\b/u;
    for (const file of OWNED_CODE)
      expect([file, forbidden.exec(code(read(file)))]).toEqual([file, null]);
    expect(code('const x = applyProposal();')).toMatch(forbidden);
    // No cinematic or release verdict literal is produced by the new modules.
    for (const file of NEW_CODE)
      expect(code(read(file))).not.toMatch(/CINEMATIC_PASS|RELEASE_READY|releaseEligible/u);
  });

  const wiringSurfaces = [
    /^packages\/[^/]+\/src\/index\.tsx?$/u,
    /^packages\/loopback-transport\//u,
    /^packages\/mcp-contracts\//u,
    /^apps\//u,
  ];
  const wiredInto = (files: ReadonlyArray<{ file: string; source: string }>) =>
    files
      .filter(
        ({ file, source }) =>
          wiringSurfaces.some((surface) => surface.test(file)) && source.includes('editorial-plan'),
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
    const files = [...walk('apps'), ...walk('packages')].filter((f) => !OWNED_CODE.includes(f));
    const surfaces = files.filter((file) => wiringSurfaces.some((surface) => surface.test(file)));
    for (const expected of [
      'packages/application/src/index.ts',
      'packages/contracts/src/index.ts',
      'packages/domain/src/index.ts',
      'packages/mcp-contracts/src/index.ts',
    ])
      expect(surfaces).toContain(expected);
    expect(wiredInto(surfaces.map((file) => ({ file, source: read(file) })))).toEqual([]);
    // Negative control: a barrel export is caught; a direct module import elsewhere is not wiring.
    expect(
      wiredInto([
        { file: 'packages/domain/src/index.ts', source: "export * from './editorial-plan';" },
        {
          file: 'apps/studio-web/src/X.tsx',
          source: "from '../../../packages/domain/src/editorial-plan'",
        },
      ]),
    ).toEqual(['packages/domain/src/index.ts', 'apps/studio-web/src/X.tsx']);
    expect(
      wiredInto([{ file: 'packages/domain/src/later.ts', source: "from './editorial-plan'" }]),
    ).toEqual([]);
  });

  it('MCP stays 11 tools at contractVersion 1; no migration beyond 041; no producer registered', () => {
    expect(MCP_TOOL_SPECS).toHaveLength(11);
    expect(MCP_TOOL_SPECS.some((t) => /editorial|segment|director/iu.test(t.name))).toBe(false);
    expect(read('packages/mcp-contracts/src/index.ts')).toMatch(/contractVersion: 1;/u);
    const migrations = readdirSync(path.join(root, 'packages/persistence/migrations'), {
      withFileTypes: true,
    })
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name);
    expect(migrationOwnershipViolations(migrations, ['M09D-S2'])).toEqual([]);
    expect(
      migrationOwnershipViolations([...migrations, '044_hypothetical.sql'], ['M09D-S2']),
    ).toEqual(['044_hypothetical.sql']);
    expect(read('packages/persistence/src/index.ts')).not.toMatch(
      /m09d_segment_intelligence|editorial[-_]plan/u,
    );
  });
});
