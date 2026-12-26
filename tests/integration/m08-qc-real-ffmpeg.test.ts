import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { type DatabaseSync } from 'node:sqlite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  FfmpegToolchain,
  createSpawnRunner,
  nodeMediaToolingFiles,
  MEDIA_TOOL_LIMITS,
  type MediaProcessRunner,
  type MediaProcessRequest,
  type MediaProcessResult,
} from '../../packages/adapters/src/media-tooling';
import { FfmpegQCProbeAdapter } from '../../packages/adapters/src/media-tooling/qc-probes';
import {
  StudioQCEvaluationService,
  type QCEvaluationRequest,
} from '../../packages/application/src/qc-evaluation-service';
import { StudioQCRepository } from '../../packages/persistence/src/qc-repository';
import { StudioEditorRepository } from '../../packages/persistence/src/studio-editor';
import type {
  QCEvaluation,
  QCTechnicalProbeConfigV1,
} from '../../packages/contracts/src/cinematic-qc';
import {
  computeQCProfileDigest,
  computeQCAnalysisIdentityDigest,
} from '../../packages/domain/src/cinematic-qc';
import { editorSha256 } from '../../packages/domain/src/editor-canonical';
import { shotIntentSnapshotDigest } from '../../packages/domain/src/production-boundary';
import { simulateEditorCommands } from '../../packages/domain/src/editor-commands';
import {
  commandFixture,
  coreDocument,
  setupOperations,
  seedEditorTake,
} from '../helpers/editor-commands';
import { proposalHarness } from '../helpers/editor-proposals';

// Local deterministic lavfi synthesis only; no provider, download or committed media.
const directory = process.env.ECHOO_FFMPEG_DIR ?? process.env.ECHOO_FFMPEG_BIN;
if (!directory)
  describe('M08 real-media QC toolchain unavailable', () => {
    it.skip('ECHOO_FFMPEG_DIR / ECHOO_FFMPEG_BIN is required', () => undefined);
  });
const work = mkdtempSync(path.join(tmpdir(), 'echoo-real-qc-'));
const close: (() => void)[] = [];
afterEach(() => {
  for (const fn of close.splice(0).reverse()) fn();
});
afterAll(() => rmSync(work, { recursive: true, force: true }));
const now = '2026-11-02T00:00:00.000Z';
const config: QCTechnicalProbeConfigV1 = {
  blackdetect: { minDurationSec: 0.1, pictureBlackRatioTh: 0.98, pixelBlackTh: 0.1 },
  freezedetect: { noiseToleranceDb: -60, minDurationSec: 0.2 },
  silencedetect: { noiseFloorDb: -50, minDurationSec: 0.2 },
  cropdetect: { limit: 0.1, round: 2, resetCount: 0 },
  ebur128: { targetIntegratedLufs: -16, truePeakCeilingDb: -1, maxLoudnessRangeLu: 12 },
};
const video = ['-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=30'];
const audio = ['-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000'];
const codec = ['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '15', '-c:a', 'aac'];
const clean = (seconds: string) => [
  ...video,
  ...audio,
  '-t',
  seconds,
  '-af',
  'volume=6dB',
  ...codec,
];
function edge(tail: boolean): string[] {
  // Lossless ALAC keeps the deliberately exact half-second silence boundary reviewable
  // by M07's video-frame range validation. AAC continuity is covered separately below.
  return [
    ...video,
    '-f',
    'lavfi',
    '-i',
    tail
      ? "aevalsrc='if(gte(t,1.5),0,0.25*cos(2*PI*440*t))':s=48000:c=mono"
      : "aevalsrc='if(lt(t,0.5),0,0.25*cos(2*PI*440*t))':s=48000:c=mono",
    '-t',
    '2',
    '-vf',
    tail
      ? "drawbox=color=black:t=fill:enable='gte(t,1.5)'"
      : "drawbox=color=black:t=fill:enable='lt(t,0.5)'",
    ...codec,
    '-c:a',
    'alac',
  ];
}

function generate(file: string, args: string[]) {
  const result = spawnSync(
    path.join(directory!, 'ffmpeg.exe'),
    ['-hide_banner', '-v', 'error', '-y', ...args, file],
    { shell: false, windowsHide: true, timeout: 120_000 },
  );
  expect(result.error).toBeUndefined();
  expect(result.status, result.stderr?.toString()).toBe(0);
}
const nativeRunner = createSpawnRunner();
const files = nodeMediaToolingFiles(path.join(work, 'tooling'));
const toolchain = new FfmpegToolchain({ runner: nativeRunner, files, now: () => new Date() });
let toolDigest: string;
async function fixture(
  args: string[],
  options: { inPTS?: string; cap?: number; unsupported?: boolean } = {},
) {
  const h = await commandFixture();
  close.push(() => h.close());
  const file = path.join(h.dir, 'real.mp4');
  generate(file, args);
  const run = await toolchain.probe(directory!, file);
  expect(run.status).toBe(options.unsupported ? 'unsupported' : 'supported');
  const probe = run.probe!;
  const v = probe.streams.find((s) => s.kind === 'video')!;
  const a = probe.streams.find((s) => s.kind === 'audio');
  const sha256 = createHash('sha256').update(readFileSync(file)).digest('hex');
  const sizeBytes = statSync(file).size;
  // Seed durable local test ownership only; real ffprobe evidence uses the production
  // registration boundary, never the trusted-fixture import route.
  seedEditorTake(h, 'real');
  h.run(
    'UPDATE assets SET sha256=?,size_bytes=?,internal_relative_path=? WHERE id=?',
    sha256,
    sizeBytes,
    'real.mp4',
    'take_real',
  );
  h.store.editorRegisterProbedSource(
    {
      ...h.base,
      commandId: 'qc_source',
      id: 'qc_source',
      kind: 'generatedSource',
      workspaceId: 'workspace',
      ownerId: 'owner',
      assetId: 'take_real',
      sha256,
      probe,
    },
    'corr',
  );
  expect(
    JSON.parse(
      String(
        h.db
          .prepare('SELECT document_json FROM studio_media_probes WHERE source_id=?')
          .get('qc_source')!.document_json,
      ),
    ),
  ).toEqual(probe);
  if (!options.unsupported) {
    const segmentClock = { num: 1, den: 60 };
    const outPTS = String((BigInt(v.endPTS!) * 60n) / BigInt(v.timebase.den));
    h.store.editorCreate(
      {
        ...h.base,
        commandId: 'qc_segment',
        id: 'qc_segment',
        kind: 'segment',
        ownerId: 'owner',
        sourceId: 'qc_source',
        probeProfileDigest: probe.profileDigest,
        sha256,
        inPTS: '0',
        outPTS,
        timebase: segmentClock,
        streams: [v.index],
      },
      'corr',
    );
    const doc = coreDocument(1);
    doc.clips[0]!.segmentId = 'qc_segment';
    doc.clips[0]!.sourceOutPTS = outPTS;
    doc.clips[0]!.durationFrames = String(BigInt(outPTS) / 2n);
    h.command(setupOperations(doc));
  }
  const scope = {
    schemaVersion: 1 as const,
    workspaceId: 'workspace',
    projectId: h.project.projectId,
    contentId: h.content.id,
    scopeKind: 'shot' as const,
    sceneOrder: 1,
    shotId: 'legacy_primary',
    takeAssetId: null,
    assemblyId: null,
    contentRevision: 1,
    scriptRevision: 1,
  };
  const intentBody = {
    schemaVersion: 1 as const,
    scope,
    shotSpecId: 'legacy_primary',
    shotSpecRevision: 1,
    targetDurationTicks: '1000000',
    aspectRatio: '9:16' as const,
    fps: 30 as const,
    audioConstraint: 'ambient_bed_allowed' as const,
    intentFlags: [],
  };
  const intent = { ...intentBody, intentDigest: shotIntentSnapshotDigest(intentBody) };
  const identityBody = {
    identityId: 'qc_identity',
    workspaceId: 'workspace',
    sourceId: 'qc_source',
    assetId: 'take_real',
    assetSha256: sha256,
    probeDigest: probe.resultDigest,
    scope,
    intentSnapshotDigest: intent.intentDigest,
    evaluationScope: 'shot_clip' as const,
    profileId: 'qc_profile',
    profileVersion: 1,
    profileDigest: computeQCProfileDigest(config),
    toolDigest,
  };
  const request: QCEvaluationRequest = {
    identity: { ...identityBody, identityDigest: computeQCAnalysisIdentityDigest(identityBody) },
    intent,
    workerId: 'real_worker',
    leaseEpoch: 1,
    now,
    probe: {
      directory: directory!,
      absoluteMediaPath: file,
      managedRoot: h.dir,
      asset: {
        schemaVersion: 1,
        assetId: 'take_real',
        sha256,
        assetRole: 'generated_take',
        mimeType: 'video/mp4',
        sizeBytes,
        probeDigest: probe.resultDigest,
      },
      sourceProbe: probe,
      clipRange: {
        sourceId: 'qc_source',
        inPTS: options.inPTS ?? '0',
        outPTS: v.endPTS ?? '30720',
        timebase: v.timebase,
      },
      config,
      expectedToolDigest: toolDigest,
      expectedWidth: 320,
      expectedHeight: 240,
      hasVideo: true,
      hasAudio: Boolean(a),
    },
  };
  const observations: { request: MediaProcessRequest; result: MediaProcessResult }[] = [];
  const runner: MediaProcessRunner = async (req) => {
    const result = await nativeRunner(
      options.cap === undefined ? req : { ...req, maxStderrBytes: options.cap },
    );
    observations.push({ request: req, result });
    return result;
  };
  const repository = new StudioQCRepository(h.db, {
    verifyEvidenceArtifact: (e) =>
      e.assetId === 'take_real' &&
      e.sha256 === sha256 &&
      e.sizeBytes === statSync(file).size &&
      createHash('sha256').update(readFileSync(file)).digest('hex') === sha256,
  });
  const service = new StudioQCEvaluationService({
    repository,
    probes: new FfmpegQCProbeAdapter({ files, runner, toolchain }),
  });
  return { h, request, service, observations, probe, run };
}
function canonicalFindings(e: QCEvaluation) {
  for (const f of e.report.findings) {
    const { findingId, ...body } = f;
    expect(findingId).toBe('qcf_' + editorSha256(body));
    expect(BigInt(f.outPTS)).toBeGreaterThan(BigInt(f.inPTS));
  }
}
function propose(f: Awaited<ReturnType<typeof fixture>>, e: QCEvaluation, tail: boolean) {
  const request = {
    ...proposalHarness(f.h, []).request('real_trim'),
    profileDigest: e.report.profileDigest,
  };
  const result = f.service.produceTechnicalTrimProposal(request, {
    report: e.report,
    evidence: e.evidence,
    clipId: 'clip_0',
    segmentTimebase: { num: 1, den: 60 },
    requiredDuration: { frames: '30', fps: { num: 30, den: 1 } },
    profileId: 'qc_profile',
    profileVersion: 1,
    createdAt: now,
  });
  expect(result.kind).toBe('proposal');
  if (result.kind !== 'proposal') throw Error('Expected reviewable trim');
  expect(result.proposal.operations).toContainEqual(
    expect.objectContaining(
      tail
        ? { kind: 'trim', edge: 'out', sourceInPTS: '0', sourceOutPTS: '90' }
        : { kind: 'trim', edge: 'in', sourceInPTS: '30', sourceOutPTS: '120' },
    ),
  );
  const simulated = simulateEditorCommands(
    request.targetSnapshot.document,
    result.proposal.operations,
    () => ({ num: 1, den: 60 }),
    () => {
      throw Error('unexpected allocation');
    },
  );
  expect(simulated.document.clips[0]!.durationFrames).toBe('45');
  const head = f.h.head().revision;
  const host = f.h.store as unknown as { db: DatabaseSync; transaction: <T>(fn: () => T) => T };
  new StudioEditorRepository(
    host.db,
    f.h.store,
    (fn) => host.transaction(fn),
    () => now,
  ).createProposal(
    {
      schemaVersion: 1,
      commandId: 'persist_real_trim',
      actorKind: 'fixture',
      kind: 'createProposal',
      expectedReviewRevision: 0,
      proposal: result.proposal,
    },
    'corr',
    'technical',
  );
  expect(
    f.h.db
      .prepare('SELECT digest FROM studio_edit_proposals WHERE id=?')
      .get(result.proposal.proposalId)!.digest,
  ).toBe(result.proposal.proposalDigest);
  expect(f.h.head().revision).toBe(head);
}

describe.skipIf(!directory)('WS-M08-RM real FFmpeg QC → SQLite → M07 proposals', () => {
  beforeAll(async () => {
    const ready = await toolchain.check(directory!);
    expect(ready.state).toBe('ready');
    toolDigest = ready.identity!.toolDigest;
    console.info(
      'M08_REAL_FFMPEG',
      JSON.stringify({
        ffmpeg: ready.identity!.ffmpeg,
        ffprobe: ready.identity!.ffprobe,
        toolDigest,
      }),
    );
  }, 120_000);

  it('evaluates 4s / 120 frames with >16 KiB crop telemetry as TECHNICAL_PASS (O1)', async () => {
    const f = await fixture(clean('4'));
    const e = await f.service.evaluatePass0(f.request);
    expect(e.report).toMatchObject({
      technicalOutcome: 'TECHNICAL_PASS',
      findings: [],
      cropBox: { width: 320, height: 240, x: 0, y: 0 },
      coverage: { coverageComplete: true },
    });
    expect(f.probe.streams[0]!.framePTS).toHaveLength(120);
    const telemetry = f.observations.find((o) => o.request.args.includes('-vf'))!;
    expect(telemetry.result.stderr.byteLength).toBeGreaterThan(16 * 1024);
    console.info(
      'M08_QC_TELEMETRY',
      JSON.stringify({ videoStderrBytes: telemetry.result.stderr.byteLength }),
    );
    expect(telemetry.request.maxStderrBytes).toBe(MEDIA_TOOL_LIMITS.qcStderrBytes);
    for (const value of Object.values(e.report.ebur128!))
      if (value !== null) expect(Number.isFinite(value)).toBe(true);
    expect(
      f.h.db.prepare('SELECT is_simulated_fixture FROM studio_qc_analysis_attempts').get()!
        .is_simulated_fixture,
    ).toBe(0);
  }, 120_000);

  it.each([false, true])(
    'detects head/tail black, freeze and silence and persists a reviewable trim (tail=%s)',
    async (tail) => {
      const f = await fixture(edge(tail));
      const e = await f.service.evaluatePass0(f.request);
      expect(e.report).toMatchObject({
        technicalOutcome: 'TECHNICAL_WARN',
        coverage: { coverageComplete: true },
      });
      for (const kind of ['black_segment', 'freeze_segment', 'silence_segment']) {
        const finding = e.report.findings.find((x) => x.kind === kind)!;
        expect(finding).toBeDefined();
        expect(tail ? finding.outPTS : finding.inPTS).toBe(tail ? '30720' : '0');
      }
      canonicalFindings(e);
      expect(e.envelope.recommendedActions).toContainEqual(
        expect.objectContaining({
          actionKind: 'deterministic_trim',
          faultRangeTicks: tail
            ? { inPTS: '1500000', outPTS: '2000000' }
            : { inPTS: '0', outPTS: '500000' },
        }),
      );
      propose(f, e, tail);
    },
    120_000,
  );

  it('proves all-black coverage without physical crop geometry and reuses its cache', async () => {
    const f = await fixture(['-f', 'lavfi', '-i', 'color=c=black:s=320x240:r=30:d=1.0', ...codec]);
    const e = await f.service.evaluatePass0(f.request);
    expect(e.report).toMatchObject({
      cropBox: null,
      technicalOutcome: 'TECHNICAL_WARN',
      coverage: { coverageComplete: true },
    });
    expect(e.report.findings).toContainEqual(
      expect.objectContaining({
        kind: 'black_segment',
        inPTS: '0',
        outPTS: '15360',
        metrics: { cropGeometryUnavailable: true },
      }),
    );
    canonicalFindings(e);
    expect((await f.service.evaluatePass0(f.request)).cached).toBe(true);
  }, 120_000);

  it('detects letterbox mismatch, loudness and true-peak clipping as TECHNICAL_FAIL', async () => {
    const f = await fixture([
      '-f',
      'lavfi',
      '-i',
      'testsrc=size=320x180:rate=30',
      ...audio,
      '-t',
      '1.5',
      '-vf',
      'pad=320:240:0:30:black',
      '-af',
      'volume=20dB',
      ...codec,
    ]);
    const e = await f.service.evaluatePass0(f.request);
    expect(e.report).toMatchObject({
      technicalOutcome: 'TECHNICAL_FAIL',
      coverage: { coverageComplete: true },
      cropBox: { width: 320, height: 180, x: 0, y: 30 },
    });
    for (const [kind, severity] of [
      ['crop_letterbox_mismatch', 'WARN'],
      ['loudness_out_of_bounds', 'WARN'],
      ['true_peak_clip', 'FAIL'],
    ])
      expect(e.report.findings).toContainEqual(expect.objectContaining({ kind, severity }));
    canonicalFindings(e);
  }, 120_000);

  it.each(['0.5', '-0.5'])(
    'normalizes real origin/edit-list offset %s',
    async (offset) => {
      const f = await fixture([...clean('2'), '-output_ts_offset', offset]);
      if (offset === '0.5')
        for (const s of f.probe.streams) expect(BigInt(s.originPTS!)).toBeGreaterThan(0n);
      else expect(f.probe.streams[0]).toMatchObject({ originPTS: '0', endPTS: '23040' });
      expect((await f.service.evaluatePass0(f.request)).report.coverage.coverageComplete).toBe(
        true,
      );
    },
    120_000,
  );

  it('snaps frame-1 non-terminating detector decimals while using exact crop pts', async () => {
    const f = await fixture(edge(false), { inPTS: '512' });
    const e = await f.service.evaluatePass0(f.request);
    expect(e.report.coverage.coverageComplete).toBe(true);
    for (const kind of ['black_segment', 'freeze_segment'])
      expect(e.report.findings).toContainEqual(expect.objectContaining({ kind, inPTS: '512' }));
    canonicalFindings(e);
  }, 120_000);

  it('selects primary streams and fails closed on the real no-edit-list AAC sample gap', async () => {
    const f = await fixture([
      ...video,
      ...audio,
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=880:sample_rate=48000',
      '-map',
      '0:v',
      '-map',
      '1:a',
      '-map',
      '2:a',
      '-t',
      '2',
      ...codec,
      '-use_editlist',
      '0',
    ]);
    expect(f.probe.streams.filter((s) => s.kind === 'audio')).toHaveLength(2);
    const e = await f.service.evaluatePass0(f.request);
    expect(e.report).toMatchObject({
      technicalOutcome: 'INSUFFICIENT_EVIDENCE',
      coverage: { coverageComplete: false },
    });
    const observed = f.observations.find((o) => o.request.args.includes('-af'))!;
    expect(observed.request.args[observed.request.args.indexOf('-map') + 1]).toBe('0:1');
    const samples = [
      ...observed.result.stderr.toString().matchAll(/Number of samples:\s*(\d+)/gu),
    ].at(-1)![1]!;
    expect(BigInt(samples)).not.toBe(96000n);
  }, 120_000);

  it('refuses real VFR before creating any QC attempt', async () => {
    const f = await fixture(
      [
        ...video,
        '-t',
        '2',
        '-vf',
        "setpts='(N+if(gte(N,30),N-30,0))/30/TB'",
        '-fps_mode',
        'vfr',
        ...codec,
      ],
      { unsupported: true },
    );
    expect(f.run).toMatchObject({ status: 'unsupported', reason: 'vfr' });
    await expect(f.service.evaluatePass0(f.request)).rejects.toMatchObject({
      code: 'QC_SOURCE_PROBE_MISMATCH',
    });
    expect(f.h.db.prepare('SELECT count(*) n FROM studio_qc_analysis_attempts').get()!.n).toBe(0);
  }, 120_000);

  it('kills real FFmpeg on QC stderr overrun and persists failed_retryable', async () => {
    const f = await fixture(clean('4'), { cap: 1024 });
    await expect(f.service.evaluatePass0(f.request)).rejects.toMatchObject({
      code: 'QC_PROBE_FAILED',
    });
    expect(f.observations.some((o) => o.result.kind === 'output_limit')).toBe(true);
    expect(
      f.h.db.prepare('SELECT state,safe_error_code FROM studio_qc_analysis_attempts').get(),
    ).toMatchObject({ state: 'failed_retryable', safe_error_code: 'QC_PROBE_FAILED' });
    expect(f.h.db.prepare('SELECT count(*) n FROM studio_qc_pass0_reports').get()!.n).toBe(0);
  }, 120_000);
});
