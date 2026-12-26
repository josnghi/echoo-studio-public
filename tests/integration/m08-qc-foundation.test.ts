import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { StudioEditorRepository } from '../../packages/persistence/src/studio-editor';
import { SqliteStore } from '../../packages/persistence/src/index';
import { StudioQCRepository } from '../../packages/persistence/src/qc-repository';
import {
  StudioQCEvaluationService,
  type QCEvaluationRequest,
} from '../../packages/application/src/qc-evaluation-service';
import {
  FfmpegToolchain,
  nodeMediaToolingFiles,
  MEDIA_TOOL_LIMITS,
  type MediaProcessRunner,
  type MediaProcessRequest,
  type MediaProcessResult,
  type MediaToolingFiles,
} from '../../packages/adapters/src/media-tooling';
import { FfmpegQCProbeAdapter } from '../../packages/adapters/src/media-tooling/qc-probes';
import type { QCTechnicalProbeConfigV1 } from '../../packages/contracts/src/cinematic-qc';
import { type ShotIntentSnapshotRefV1 } from '../../packages/contracts/src/production-boundary';
import {
  computeQCAnalysisIdentityDigest,
  computeQCProfileDigest,
} from '../../packages/domain/src/cinematic-qc';
import { shotIntentSnapshotDigest } from '../../packages/domain/src/production-boundary';
import { editorSha256 } from '../../packages/domain/src/editor-canonical';
import {
  commandFixture,
  coreDocument,
  setupOperations,
  type CommandFixture,
} from '../helpers/editor-commands';
import { simulateEditorCommands } from '../../packages/domain/src/editor-commands';
import { editorFrame } from '../../packages/domain/src/editor';
import {
  validateQCFeedbackEnvelope,
  validateQCRepairActionRef,
} from '../../packages/domain/src/production-boundary';
import { editorFixtureProbe } from '../helpers/editor';
import { proposalHarness } from '../helpers/editor-proposals';

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});
const now = '2026-10-31T00:00:00.000Z',
  directory = 'D:\\SyntheticTools\\bin';
const config: QCTechnicalProbeConfigV1 = {
  blackdetect: { minDurationSec: 0.1, pictureBlackRatioTh: 0.98, pixelBlackTh: 0.1 },
  freezedetect: { noiseToleranceDb: -60, minDurationSec: 0.5 },
  silencedetect: { noiseFloorDb: -50, minDurationSec: 0.5 },
  cropdetect: { limit: 0.1, round: 2, resetCount: 0 },
  ebur128: { targetIntegratedLufs: -16, truePeakCeilingDb: -1, maxLoudnessRangeLu: 12 },
};
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
function temporary() {
  const dir = mkdtempSync(path.join(tmpdir(), 'echoo-qc-'));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
async function fixture(
  options: {
    clock?: { num: number; den: number };
    videoOnly?: boolean;
    segmentClock?: { num: number; den: number };
    clipSeconds?: number;
    headSeconds?: number;
  } = {},
) {
  const clock = options.clock ?? { num: 1, den: 30 },
    segmentClock = options.segmentClock ?? clock,
    clipSeconds = options.clipSeconds ?? 3,
    headSeconds = options.headSeconds ?? 0.5;
  const sourceProbe = editorFixtureProbe();
  const video = sourceProbe.streams[0]!;
  video.timebase = clock;
  video.endPTS = String((10 * clock.den) / clock.num);
  video.framePTS = Array.from({ length: 300 }, (_, i) =>
    String((BigInt(i) * BigInt(clock.den)) / (30n * BigInt(clock.num))),
  );
  video.keyframePTS = [video.framePTS[0]!, video.framePTS[90]!, video.framePTS[180]!];
  video.width = 1080;
  video.height = 1920;
  video.fps = { num: 30, den: 1 };
  sourceProbe.containerDuration = video.endPTS;
  sourceProbe.containerTimebase = clock;
  if (!options.videoOnly)
    sourceProbe.streams.push({
      ...editorFixtureProbe('audio').streams[0]!,
      index: 1,
      sampleRate: 48000,
      channels: 2,
    });
  const h = await commandFixture();
  cleanup.push(() => h.close());
  const media = path.join(h.dir, 'synthetic.mp4'),
    bytes = Buffer.alloc(100, 42),
    sha256 = hash(bytes);
  writeFileSync(media, bytes);
  h.store.editorImportFixture(
    {
      ...h.base,
      commandId: 'qc_source',
      id: 'qc_source',
      kind: 'importFixture',
      workspaceId: 'workspace',
      contentId: h.content.id,
      importedAssetId: 'qc_asset',
      sha256,
      mediaKind: 'video',
      mimeType: 'video/mp4',
      sizeBytes: 100,
      originalBasename: 'synthetic',
      provenance: { origin: 'synthetic_fixture', fixtureId: 'qc' },
      probe: sourceProbe,
    },
    'corr',
  );
  h.store.editorCreate(
    {
      ...h.base,
      commandId: 'qc_segment',
      id: 'qc_segment',
      kind: 'segment',
      ownerId: 'owner',
      sourceId: 'qc_source',
      probeProfileDigest: 'a'.repeat(64),
      sha256,
      inPTS: '0',
      outPTS: String((10 * segmentClock.den) / segmentClock.num),
      timebase: segmentClock,
      streams: [0],
    },
    'corr',
  );
  const document = coreDocument(1);
  document.clips[0]!.segmentId = 'qc_segment';
  document.clips[0]!.sourceOutPTS = String((clipSeconds * segmentClock.den) / segmentClock.num);
  document.clips[0]!.durationFrames = String(
    editorFrame(document.clips[0]!.sourceOutPTS, segmentClock, document.output.fps),
  );
  h.command(setupOperations(document));
  const calls: MediaProcessRequest[] = [],
    removed: string[] = [];
  const state = {
    failNext: false,
    changeBinary: false,
    changeDuringRun: false,
    emptyAudio: false,
    emptyVideo: false,
    videoTextOverride: null as string | null,
    videoWithoutProgress: false,
    partialVideo: false,
    outsideVideo: false,
    partialAudio: false,
    noSampleCount: false,
  };
  const realFiles = nodeMediaToolingFiles(path.join(h.dir, 'qc-work'));
  const head = Buffer.alloc(256);
  head.write('MZ');
  head.writeUInt32LE(128, 60);
  head.write('PE\0\0', 128);
  head.writeUInt16LE(0x8664, 132);
  const files: MediaToolingFiles = {
    makeWorkDirectory: realFiles.makeWorkDirectory,
    stat: async (target) =>
      target === directory
        ? { kind: 'directory', size: 0 }
        : target.endsWith('.exe')
          ? { kind: 'file', size: 10 }
          : realFiles.stat(target),
    sha256: async (target) =>
      target.endsWith('.exe')
        ? (state.changeBinary ? '9' : target.endsWith('ffmpeg.exe') ? '1' : '2').repeat(64)
        : realFiles.sha256(target),
    readHead: async () => head,
    removeWorkDirectory: async (cwd) => {
      removed.push(cwd);
      await realFiles.removeWorkDirectory(cwd);
    },
  };
  const exited = (stdout = '', stderr = ''): MediaProcessResult => ({
    kind: 'exited',
    exitCode: 0,
    stdout: Buffer.from(stdout),
    stderr: Buffer.from(stderr),
  });
  const runner: MediaProcessRunner = async (req) => {
    calls.push(req);
    if (req.args.includes('-version'))
      return exited(
        `${req.executable.endsWith('ffprobe.exe') ? 'ffprobe' : 'ffmpeg'} version synthetic Copyright\nconfiguration: --enable-gpl\n`,
      );
    if (req.args.includes('-encoders'))
      return exited(' V....D libx264 encoder\n A....D aac encoder');
    if (req.args.includes('-filters'))
      return exited(
        ' ... blackdetect V->V\n ... freezedetect V->V\n ... cropdetect V->V\n ... silencedetect A->A\n ... ebur128 A->A',
      );
    if (req.args.includes('lavfi'))
      return exited(
        JSON.stringify({
          frames: [
            { media_type: 'video', stream_index: 0, key_frame: 1, pts: 0, duration: 1 },
            { media_type: 'video', stream_index: 0, key_frame: 1, pts: 1, duration: 1 },
          ],
          streams: [
            {
              index: 0,
              codec_name: 'wrapped_avframe',
              codec_type: 'video',
              r_frame_rate: '10/1',
              avg_frame_rate: '10/1',
              time_base: '1/10',
              start_pts: 0,
            },
          ],
          format: { start_time: '0.000000' },
        }),
      );
    if (state.failNext) {
      state.failNext = false;
      return { kind: 'timeout', stderr: Buffer.from(media) };
    }
    if (state.changeDuringRun) state.changeBinary = true;
    if (req.args.includes('-vf')) {
      const filter = req.args[req.args.indexOf('-vf') + 1]!;
      const match = /trim=start_pts=(\d+):end_pts=(\d+)/u.exec(filter)!;
      const a = match[1]!,
        b = match[2]!;
      const selected = video.framePTS.filter(
        (p) => BigInt(p) >= BigInt(a) && BigInt(p) < BigInt(b),
      );
      const count = selected.length - (state.partialVideo ? 1 : 0);
      const time = state.outsideVideo
        ? (Number(b) * clock.num) / clock.den
        : (Number(selected.at(-1) ?? a) * clock.num) / clock.den;
      const progress = state.videoWithoutProgress
        ? ''
        : 'frame=' + String(count) + '\nprogress=end\n';
      const black =
        BigInt(a) === 0n
          ? '[blackdetect @ 0] black_start:0 black_end:' +
            String(headSeconds) +
            ' black_duration:' +
            String(headSeconds) +
            '\n'
          : '';
      return exited(
        progress,
        state.emptyVideo
          ? ''
          : (state.videoTextOverride ?? black + 't:' + String(time) + ' crop=1080:1920:0:0'),
      );
    }
    const filter = req.args[req.args.indexOf('-af') + 1]!;
    const match = /atrim=start_pts=(\d+):end_pts=(\d+)/u.exec(filter)!;
    const samples = BigInt(match[2]!) - BigInt(match[1]!) - (state.partialAudio ? 1n : 0n);
    return exited(
      'progress=end\n',
      state.emptyAudio
        ? ''
        : 'Summary:\nI: -16 LUFS\nLRA: 5 LU\nTrue peak:\nPeak: -2 dBFS' +
            (state.noSampleCount ? '' : '\nNumber of samples: ' + String(samples)),
    );
  };
  const toolchain = new FfmpegToolchain({ files, runner, now: () => new Date(now) });
  const ready = await toolchain.check(directory);
  expect(ready.state).toBe('ready');
  const probes = new FfmpegQCProbeAdapter({ files, runner, toolchain });
  const verifyEvidenceArtifact = () => {
    try {
      return statSync(media).size === 100 && hash(readFileSync(media)) === sha256;
    } catch {
      return false;
    }
  };
  const repository = new StudioQCRepository(h.db, { verifyEvidenceArtifact });
  // The runner is synthetic; preserve provenance explicitly at the injected port.
  const service = new StudioQCEvaluationService({
    repository,
    probes: { probe: async (req) => ({ ...(await probes.probe(req)), isSimulatedFixture: true }) },
  });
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
    targetDurationTicks: '3000000',
    aspectRatio: '9:16' as const,
    fps: 30 as const,
    audioConstraint: 'ambient_bed_allowed' as const,
    intentFlags: [],
  };
  const intent: ShotIntentSnapshotRefV1 = {
    ...intentBody,
    intentDigest: shotIntentSnapshotDigest(intentBody),
  };
  const identityBody = {
    identityId: 'qc_identity',
    workspaceId: 'workspace',
    sourceId: 'qc_source',
    assetId: 'qc_asset',
    assetSha256: sha256,
    probeDigest: 'b'.repeat(64),
    scope,
    intentSnapshotDigest: intent.intentDigest,
    evaluationScope: 'shot_clip' as const,
    profileId: 'qc_profile',
    profileVersion: 1,
    profileDigest: computeQCProfileDigest(config),
    toolDigest: ready.identity!.toolDigest,
  };
  const request: QCEvaluationRequest = {
    identity: { ...identityBody, identityDigest: computeQCAnalysisIdentityDigest(identityBody) },
    intent,
    workerId: 'worker',
    leaseEpoch: 1,
    now,
    probe: {
      directory,
      absoluteMediaPath: media,
      managedRoot: h.dir,
      asset: {
        schemaVersion: 1,
        assetId: 'qc_asset',
        sha256,
        assetRole: 'imported_media',
        mimeType: 'video/mp4',
        sizeBytes: 100,
        probeDigest: 'b'.repeat(64),
      },
      clipRange: {
        sourceId: 'qc_source',
        inPTS: '0',
        outPTS: String((clipSeconds * clock.den) / clock.num),
        timebase: clock,
      },
      sourceProbe,
      sourceDurationTicks: video.endPTS,
      config,
      expectedToolDigest: ready.identity!.toolDigest,
      expectedWidth: 1080,
      expectedHeight: 1920,
      hasVideo: true,
      hasAudio: !options.videoOnly,
    },
  };
  const count = (table: string) => Number(h.db.prepare(`SELECT count(*) n FROM ${table}`).get()!.n);
  return {
    h,
    media,
    files,
    calls,
    removed,
    state,
    toolchain,
    probes,
    repository,
    service,
    request,
    count,
    sourceProbe,
    segmentClock,
  };
}
function proposalRequest(h: CommandFixture, profileDigest: string) {
  const request = proposalHarness(h, []).request('qc_trim');
  return { ...request, profileDigest };
}
describe('M08 migration 040 preflight', () => {
  it('upgrades a real 039 database once, preserves rows and does not reapply on reopen', () => {
    const root = temporary(),
      migrations = path.resolve('packages/persistence/migrations'),
      oldDir = path.join(root, 'migrations');
    mkdirSync(oldDir);
    for (const name of readdirSync(migrations).filter((n) => Number(n.slice(0, 3)) <= 39))
      copyFileSync(path.join(migrations, name), path.join(oldDir, name));
    const file = path.join(root, 'echoo.sqlite');
    const old = new SqliteStore(file, undefined, { migrationsDirectory: oldDir });
    expect(old.migrationVersions().at(-1)).toBe(39);
    old.close();
    const beforeDB = new DatabaseSync(file),
      before = beforeDB.prepare('SELECT * FROM system_settings').all();
    beforeDB.close();
    const upgraded = new SqliteStore(file);
    const shippedVersions = readdirSync(migrations)
      .filter((n) => /^\d{3}_.*\.sql$/u.test(n))
      .map((n) => Number(n.slice(0, 3)))
      .sort((a, b) => a - b);
    expect(upgraded.migrationVersions()).toEqual(shippedVersions);
    upgraded.close();
    const reopened = new SqliteStore(file);
    expect(reopened.migrationVersions().at(-1)).toBe(shippedVersions.at(-1));
    reopened.close();
    const db = new DatabaseSync(file);
    try {
      expect(db.prepare('SELECT * FROM system_settings').all()).toEqual(before);
      expect(db.prepare('SELECT count(*) n FROM schema_migrations WHERE version=40').get()!.n).toBe(
        1,
      );
    } finally {
      db.close();
    }
  });
  it('enforces SQLite verdict/capability constraints with passing controls beside every refusal', async () => {
    const f = await fixture();
    await f.service.evaluatePass0(f.request);
    const original = f.h.db.prepare('SELECT * FROM studio_qc_feedback_envelopes').get()!;
    const attempt = f.repository.startAttempt({
      identityId: f.request.identity.identityId,
      workerId: 'preflight',
      leaseEpoch: 2,
      now,
    });
    function insert(changes: Record<string, SQLInputValue>) {
      const row = {
        ...original,
        envelope_id: 'sql_preflight',
        attempt_id: attempt.attemptId,
        envelope_digest: 'e'.repeat(64),
        ...changes,
      };
      const columns = Object.keys(row);
      f.h.db
        .prepare(
          `INSERT INTO studio_qc_feedback_envelopes (${columns.join(',')}) VALUES (${columns.map(() => '?').join(',')})`,
        )
        .run(...Object.values(row));
    }
    const cases: Record<string, SQLInputValue>[] = [
      { coverage_complete: 0, technical_outcome: 'TECHNICAL_PASS' },
      {
        coverage_complete: 0,
        technical_outcome: 'INSUFFICIENT_EVIDENCE',
        cinematic_verdict: 'CINEMATIC_PASS',
      },
      {
        evaluator_kind: 'ffmpeg_signal_v1',
        technical_outcome: 'TECHNICAL_PASS',
        highest_completed_pass: 4,
        cinematic_verdict: 'CINEMATIC_PASS',
      },
      {
        evaluator_kind: 'heuristic_v1',
        technical_outcome: 'TECHNICAL_PASS',
        highest_completed_pass: 4,
        cinematic_verdict: 'CINEMATIC_PASS',
      },
      { grants_capability_certification: 1 },
      { authorizes_auto_promotion_or_repair: 1 },
      { release_eligible: 1 },
    ];
    for (const bad of cases) {
      f.h.db.exec('SAVEPOINT qc_preflight');
      expect(() => insert(bad)).toThrow(/CHECK constraint failed/u);
      f.h.db.exec('ROLLBACK TO qc_preflight; RELEASE qc_preflight');
      f.h.db.exec('SAVEPOINT qc_positive');
      expect(() => insert({})).not.toThrow();
      f.h.db.exec('ROLLBACK TO qc_positive; RELEASE qc_positive');
    }
    const r = f.h.db.prepare('SELECT * FROM studio_qc_pass0_reports').get()!;
    const row = { ...r, attempt_id: attempt.attemptId, technical_outcome: 'TECHNICAL_PASS' };
    expect(() =>
      f.h.db
        .prepare(
          `INSERT INTO studio_qc_pass0_reports (${Object.keys(row).join(',')}) VALUES (${Object.keys(
            row,
          )
            .map(() => '?')
            .join(',')})`,
        )
        .run(...Object.values(row)),
    ).toThrow('QC_INCOMPLETE_COVERAGE_PASS_FORBIDDEN');
    expect(f.h.store.migrationVersions().at(-1)).toBe(
      Math.max(
        ...readdirSync(path.resolve('packages/persistence/migrations'))
          .filter((n) => /^\d{3}_.*\.sql$/u.test(n))
          .map((n) => Number(n.slice(0, 3))),
      ),
    );
  });
  it('rejects updates/deletes of every immutable ledger and deletes of identities/attempts', async () => {
    const f = await fixture();
    await f.service.evaluatePass0(f.request);
    for (const table of [
      'studio_qc_pass0_reports',
      'studio_qc_signal_findings',
      'studio_qc_feedback_envelopes',
    ]) {
      expect(f.count(table)).toBeGreaterThan(0);
      expect(() => f.h.db.exec(`DELETE FROM ${table}`)).toThrow('QC_IMMUTABLE');
      const col =
        table === 'studio_qc_pass0_reports'
          ? 'report_digest'
          : table === 'studio_qc_signal_findings'
            ? 'severity'
            : 'envelope_digest';
      expect(() => f.h.db.exec(`UPDATE ${table} SET ${col}=${col}`)).toThrow('QC_IMMUTABLE');
    }
    for (const table of ['studio_qc_analysis_attempts', 'studio_qc_analysis_identities'])
      expect(() => f.h.db.exec(`DELETE FROM ${table}`)).toThrow('QC_IMMUTABLE');
    expect(() =>
      f.h.db.prepare('UPDATE studio_qc_analysis_identities SET cache_state=?').run('invalidated'),
    ).not.toThrow();
  });
});
describe('M08 deterministic adapter → service → SQLite → M07 proposal', () => {
  it('persists honest feedback and a validated reviewable M07 trim without applying it', async () => {
    const f = await fixture(),
      evaluation = await f.service.evaluatePass0(f.request);
    expect(evaluation).toMatchObject({
      cached: false,
      report: { technicalOutcome: 'TECHNICAL_WARN', coverage: { coverageComplete: true } },
      envelope: {
        cinematicVerdict: 'UNVERIFIED_TECHNICAL_ONLY',
        releaseEligible: false,
        grantsCapabilityCertification: false,
        authorizesAutoPromotionOrRepair: false,
      },
    });
    expect(f.count('studio_qc_pass0_reports')).toBe(1);
    expect(f.count('studio_qc_signal_findings')).toBe(1);
    expect(f.count('studio_qc_feedback_envelopes')).toBe(1);
    expect(
      f.h.db.prepare('SELECT is_simulated_fixture FROM studio_qc_analysis_attempts').get()!
        .is_simulated_fixture,
    ).toBe(1);
    const req = proposalRequest(f.h, evaluation.report.profileDigest),
      result = f.service.produceTechnicalTrimProposal(req, {
        report: evaluation.report,
        evidence: evaluation.evidence,
        clipId: 'clip_0',
        segmentTimebase: { num: 1, den: 30 },
        requiredDuration: { frames: '30', fps: { num: 30, den: 1 } },
        profileId: 'qc_profile',
        profileVersion: 1,
        createdAt: now,
      });
    expect(result.kind).toBe('proposal');
    if (result.kind !== 'proposal') throw new Error('Expected proposal');
    const revision = f.h.head().revision;
    const host = f.h.store as unknown as { db: DatabaseSync; transaction: <T>(fn: () => T) => T };
    new StudioEditorRepository(
      host.db,
      f.h.store,
      (fn) => host.transaction(fn),
      () => now,
    ).createProposal(
      {
        schemaVersion: 1,
        commandId: 'persist_qc_proposal',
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
    expect(f.h.head().revision).toBe(revision);
    const calls = f.calls.filter((c) => c.args.includes('-vf') || c.args.includes('-af'));
    expect(calls).toHaveLength(2);
    for (const call of calls) {
      expect(call.args).toContain('-nostdin');
      expect(call.args).toContain('-protocol_whitelist');
      expect(call.args).toContain(`file:${realpathSync.native(f.media)}`);
      expect(call.timeoutMs).toBe(MEDIA_TOOL_LIMITS.probeTimeoutMs);
      expect(call.maxOutputBytes).toBe(MEDIA_TOOL_LIMITS.probeOutputBytes);
      expect(call.maxStderrBytes).toBe(MEDIA_TOOL_LIMITS.qcStderrBytes);
      expect(f.removed).toContain(call.cwd);
    }
    const before = f.calls.length;
    expect((await f.service.evaluatePass0(f.request)).cached).toBe(true);
    expect(f.calls).toHaveLength(before);
    const otherId = { ...f.request.identity, identityId: 'different_request_id' };
    otherId.identityDigest = computeQCAnalysisIdentityDigest(otherId);
    expect(f.repository.registerIdentity(otherId, now)).toEqual(f.request.identity);

    const rawMedia = `${f.h.dir}${path.sep}.${path.sep}${path.basename(f.media)}`;
    const rawRoot = `${f.h.dir}${path.sep}.`;
    const canonicalMedia = realpathSync.native(f.media);
    const canonicalRoot = realpathSync.native(f.h.dir);
    expect(rawMedia).not.toBe(canonicalMedia);
    expect(rawRoot).not.toBe(canonicalRoot);
    expect(path.relative(canonicalRoot, canonicalMedia)).toBe(path.basename(f.media));
    const callStart = f.calls.length;
    await f.probes.probe({
      ...f.request.probe,
      absoluteMediaPath: rawMedia,
      managedRoot: rawRoot,
    });
    const canonicalCalls = f.calls
      .slice(callStart)
      .filter((call) => call.args.includes('-vf') || call.args.includes('-af'));
    expect(canonicalCalls).toHaveLength(2);
    for (const call of canonicalCalls) {
      expect(call.args).toContain(`file:${canonicalMedia}`);
      expect(call.args).not.toContain(`file:${rawMedia}`);
    }
  });
  it.each(['missing', 'hash', 'size'] as const)(
    'fails closed on evidence %s and invalidates the completed attempt',
    async (kind) => {
      const f = await fixture();
      await f.service.evaluatePass0(f.request);
      if (kind === 'missing') unlinkSync(f.media);
      else writeFileSync(f.media, Buffer.alloc(kind === 'size' ? 101 : 100, 9));
      expect(f.repository.findValidCachedEvaluation(f.request.identity)).toBeNull();
      expect(
        f.h.db.prepare('SELECT cache_state FROM studio_qc_analysis_identities').get()!.cache_state,
      ).toBe('invalidated');
      expect(f.h.db.prepare('SELECT state FROM studio_qc_analysis_attempts').get()!.state).toBe(
        'invalidated',
      );
    },
  );
  it.each(['profileDigest', 'toolDigest', 'assetSha256'] as const)(
    'invalidates a cache hit when %s changes',
    async (key) => {
      const f = await fixture();
      await f.service.evaluatePass0(f.request);
      const changed = { ...f.request.identity, [key]: 'f'.repeat(64) };
      changed.identityDigest = computeQCAnalysisIdentityDigest(changed);
      expect(f.repository.findValidCachedEvaluation(changed)).toBeNull();
      expect(
        f.h.db.prepare('SELECT cache_state FROM studio_qc_analysis_identities').get()!.cache_state,
      ).toBe('invalidated');
    },
  );
  it('fails closed without an evidence verifier and retries a transient failure on ordinal 2', async () => {
    const f = await fixture();
    f.state.failNext = true;
    await expect(f.service.evaluatePass0(f.request)).rejects.toMatchObject({
      code: 'QC_PROBE_FAILED',
    });
    expect(f.h.db.prepare('SELECT state FROM studio_qc_analysis_attempts').get()!.state).toBe(
      'failed_retryable',
    );
    expect(f.count('studio_qc_pass0_reports')).toBe(0);
    const result = await f.service.evaluatePass0(f.request);
    expect(result.cached).toBe(false);
    expect(
      f.h.db
        .prepare('SELECT attempt_ordinal FROM studio_qc_analysis_attempts WHERE state=?')
        .get('completed')!.attempt_ordinal,
    ).toBe(2);
    expect(new StudioQCRepository(f.h.db).findValidCachedEvaluation(f.request.identity)).toBeNull();
  });
  it('fences an old worker and rejects its success and failure writes', async () => {
    const f = await fixture();
    const evaluation = await f.service.evaluatePass0(f.request);
    const a = f.repository.startAttempt({
      identityId: f.request.identity.identityId,
      workerId: 'old',
      leaseEpoch: 2,
      now,
    });
    expect(() =>
      f.repository.startAttempt({ identityId: a.identityId, workerId: 'same', leaseEpoch: 2, now }),
    ).toThrow('QC_LEASE_FENCED');
    const b = f.repository.startAttempt({
      identityId: a.identityId,
      workerId: 'new',
      leaseEpoch: 3,
      now,
    });
    expect(
      f.h.db.prepare('SELECT state FROM studio_qc_analysis_attempts WHERE id=?').get(a.attemptId)!
        .state,
    ).toBe('fenced_out');
    expect(() =>
      f.repository.completePass0Attempt({
        ...evaluation,
        attemptId: a.attemptId,
        leaseEpoch: 2,
        now,
        isSimulatedFixture: true,
      }),
    ).toThrow('QC_LEASE_FENCED');
    expect(() =>
      f.repository.markAttemptFailedRetryable({
        attemptId: a.attemptId,
        leaseEpoch: 2,
        now,
        safeErrorCode: 'QC_PROBE_FAILED',
      }),
    ).toThrow('QC_LEASE_FENCED');
    expect(() =>
      f.repository.markAttemptFailedRetryable({
        attemptId: b.attemptId,
        leaseEpoch: 3,
        now,
        safeErrorCode: 'QC_PROBE_FAILED',
      }),
    ).not.toThrow();
  });
  it('rolls back report/findings/envelope as one fact and succeeds after failure is removed', async () => {
    const f = await fixture();
    f.h.db.exec(
      "CREATE TRIGGER qc_test_failure BEFORE INSERT ON studio_qc_feedback_envelopes BEGIN SELECT RAISE(ABORT,'QC_TEST_ROLLBACK'); END",
    );
    await expect(f.service.evaluatePass0(f.request)).rejects.toThrow('QC_TEST_ROLLBACK');
    for (const table of [
      'studio_qc_pass0_reports',
      'studio_qc_signal_findings',
      'studio_qc_feedback_envelopes',
    ])
      expect(f.count(table)).toBe(0);
    f.h.db.exec('DROP TRIGGER qc_test_failure');
    expect((await f.service.evaluatePass0(f.request)).report.coverage.coverageComplete).toBe(true);
    f.repository.invalidateBySource('qc_source');
    expect(f.repository.findValidCachedEvaluation(f.request.identity)).toBeNull();
  });
  it('never treats an empty audio summary or truncated sampling budget as full evidence', async () => {
    const f = await fixture();
    f.state.emptyAudio = true;
    const incomplete = await f.service.evaluatePass0(f.request);
    expect(incomplete.report.technicalOutcome).toBe('INSUFFICIENT_EVIDENCE');
    expect(incomplete.envelope.cinematicVerdict).toBe('INSUFFICIENT_EVIDENCE');
    f.repository.invalidateBySource('qc_source');
    f.state.emptyAudio = false;
    const truncated = await f.service.evaluatePass0({ ...f.request, budgetMaxWindows: 1 });
    expect(truncated.report.coverage.unknown).toEqual([f.request.probe.clipRange]);
    expect(truncated.report.technicalOutcome).toBe('INSUFFICIENT_EVIDENCE');
  });
  it('refuses outside-root media, changed asset bytes and changed binary identity with cleanup', async () => {
    const f = await fixture(),
      outside = temporary();
    await expect(
      f.probes.probe({ ...f.request.probe, managedRoot: outside }),
    ).rejects.toMatchObject({ code: 'render_source_unavailable' });
    writeFileSync(f.media, Buffer.alloc(100, 3));
    await expect(f.probes.probe(f.request.probe)).rejects.toMatchObject({
      code: 'QC_ASSET_CHANGED',
    });
    writeFileSync(f.media, Buffer.alloc(100, 42));
    f.state.changeDuringRun = true;
    await expect(f.probes.probe(f.request.probe)).rejects.toMatchObject({
      code: 'MEDIA_TOOLING_CHANGED',
    });
    const last = f.calls.filter((c) => c.args.includes('-vf')).at(-1)!;
    expect(f.removed).toContain(last.cwd);
  });
  it('validates request identity before any attempt, and refuses forged scope or intent', async () => {
    const f = await fixture();
    await expect(
      f.service.evaluatePass0({
        ...f.request,
        probe: { ...f.request.probe, asset: { ...f.request.probe.asset, sha256: 'f'.repeat(64) } },
      }),
    ).rejects.toMatchObject({ code: 'QC_IDENTITY_MISMATCH' });
    const forged = structuredClone(f.request);
    forged.identity.assetId = 'wrong_asset';
    forged.identity.identityDigest = computeQCAnalysisIdentityDigest(forged.identity);
    forged.probe.asset.assetId = 'wrong_asset';
    await expect(f.service.evaluatePass0(forged)).rejects.toMatchObject({
      code: 'QC_SOURCE_BINDING_MISMATCH',
    });
    const forgedIntent = structuredClone(f.request);
    forgedIntent.intent.intentFlags = ['different_intent'];
    forgedIntent.intent.intentDigest = shotIntentSnapshotDigest(forgedIntent.intent);
    await expect(f.service.evaluatePass0(forgedIntent)).rejects.toMatchObject({
      code: 'QC_IDENTITY_MISMATCH',
    });
    expect(f.count('studio_qc_analysis_attempts')).toBe(0);
    const valid = await f.service.evaluatePass0(f.request);
    expect(editorSha256(valid.report)).toHaveLength(64);
  });
});

describe('Gate A remediation: scoped detector evidence and clock boundaries', () => {
  it('persists native 1/12800 findings and normalized microsecond actions with valid digests', async () => {
    const f = await fixture({ clock: { num: 1, den: 12800 }, headSeconds: 2 });
    const e = await f.service.evaluatePass0(f.request);
    expect(e.report.findings[0]).toMatchObject({
      inPTS: '0',
      outPTS: '25600',
      timebase: { num: 1, den: 12800 },
    });
    expect(e.envelope.recommendedActions[0]!.faultRangeTicks).toEqual({
      inPTS: '0',
      outPTS: '2000000',
    });
    expect(validateQCFeedbackEnvelope(e.envelope)).toEqual(e.envelope);
    expect(validateQCRepairActionRef(e.envelope.recommendedActions[0])).toEqual(
      e.envelope.recommendedActions[0],
    );
    const r = f.h.db.prepare('SELECT report_json FROM studio_qc_pass0_reports').get()!;
    const envelope = f.h.db
      .prepare('SELECT envelope_json FROM studio_qc_feedback_envelopes')
      .get()!;
    expect(JSON.parse(String(r.report_json))).toEqual(e.report);
    expect(JSON.parse(String(envelope.envelope_json))).toEqual(e.envelope);
  });
  it.each([
    'emptyVideo',
    'videoWithoutProgress',
    'partialVideo',
    'outsideVideo',
    'emptyAudio',
    'partialAudio',
    'noSampleCount',
  ] as const)('refuses coverage when %s prevents full detector-span proof', async (flag) => {
    const f = await fixture();
    f.state[flag] = true;
    const e = await f.service.evaluatePass0(f.request);
    expect(e.report.coverage).toMatchObject({
      coverageComplete: false,
      inspected: [],
      unknown: [f.request.probe.clipRange],
    });
    expect(e.report.technicalOutcome).toBe('INSUFFICIENT_EVIDENCE');
    expect(e.envelope.cinematicVerdict).toBe('INSUFFICIENT_EVIDENCE');
    f.repository.invalidateBySource('qc_source');
    f.state[flag] = false;
    expect((await f.service.evaluatePass0(f.request)).report.coverage.coverageComplete).toBe(true);
  });
  it.each([
    { num: 1, den: 30 },
    { num: 1, den: 15360 },
  ])('requires exact crop pts and bounded detector serialization on %j', async (clock) => {
    const f = await fixture({ clock, videoOnly: true });
    const first = String(clock.den / 30);
    f.request.probe.clipRange.inPTS = first;
    const good =
      `pts:${first} t:0.033333 crop=1080:1920:0:0\n` +
      'black_start:0.0333333 black_end:0.5 black_duration:0.466667';
    f.state.videoTextOverride = good;
    const e = await f.service.evaluatePass0(f.request);
    expect(e.report.coverage.coverageComplete).toBe(true);
    expect(e.report.findings).toContainEqual(
      expect.objectContaining({ kind: 'black_segment', inPTS: first }),
    );
    for (const invalid of [
      good.replace(`pts:${first}`, 'pts:0'), // Float t would be inside, exact PTS is outside.
      good.replace(`pts:${first}`, 'pts:-1'),
      good.replace(`pts:${first}`, `pts:${f.request.probe.clipRange.outPTS}`),
      good.replace('black_start:0.0333333', 'black_start:0'),
      good.replace('black_end:0.5', 'black_end:3.0333333'),
    ]) {
      f.repository.invalidateBySource('qc_source');
      f.state.videoTextOverride = invalid;
      const refused = await f.service.evaluatePass0(f.request);
      expect(refused.report.coverage.coverageComplete).toBe(false);
      expect(refused.report.technicalOutcome).toBe('INSUFFICIENT_EVIDENCE');
    }
    f.repository.invalidateBySource('qc_source');
    f.state.videoTextOverride = good;
    expect((await f.service.evaluatePass0(f.request)).report.coverage.coverageComplete).toBe(true);
  });
  it('never extends an EOF black segment without complete frame/progress proof', async () => {
    const f = await fixture({ videoOnly: true });
    f.state.videoTextOverride =
      'pts:89 t:2.96667 crop=-1078:-1918:1080:1920\n' +
      'black_start:0 black_end:2.96667 black_duration:2.96667';
    f.state.partialVideo = true;
    const partial = await f.service.evaluatePass0(f.request);
    expect(partial.report.coverage.coverageComplete).toBe(false);
    expect(partial.report.cropBox).toBeNull();
    expect(partial.report.findings.find((x) => x.kind === 'black_segment')!.outPTS).not.toBe('90');
    f.repository.invalidateBySource('qc_source');
    f.state.partialVideo = false;
    const full = await f.service.evaluatePass0(f.request);
    expect(full.report.coverage.coverageComplete).toBe(true);
    expect(full.report.findings).toContainEqual(
      expect.objectContaining({
        kind: 'black_segment',
        outPTS: '90',
        metrics: { cropGeometryUnavailable: true },
      }),
    );
  });
  it('refuses contradictory source parameters before cache reuse or another attempt', async () => {
    const f = await fixture();
    await f.service.evaluatePass0(f.request);
    const calls = f.calls.length;
    const variants = [
      { hasAudio: false },
      { hasVideo: false },
      { hasAudio: false, hasVideo: false },
      { expectedWidth: 720 },
      { expectedHeight: 1080 },
      { clipRange: { ...f.request.probe.clipRange, timebase: { num: 1, den: 60 } } },
    ];
    for (const changes of variants)
      await expect(
        f.service.evaluatePass0({ ...f.request, probe: { ...f.request.probe, ...changes } }),
      ).rejects.toMatchObject({ code: 'QC_SOURCE_PROBE_MISMATCH' });
    await expect(
      f.service.evaluatePass0({
        ...f.request,
        probe: {
          ...f.request.probe,
          clipRange: { ...f.request.probe.clipRange, inPTS: '300', outPTS: '330' },
        },
      }),
    ).rejects.toMatchObject({ code: 'QC_RANGE_OUT_OF_BOUNDS' });
    await expect(
      f.service.evaluatePass0({
        ...f.request,
        probe: { ...f.request.probe, sourceDurationTicks: '30' },
      }),
    ).rejects.toMatchObject({ code: 'QC_RANGE_OUT_OF_BOUNDS' });
    expect(f.calls).toHaveLength(calls);
    expect(f.count('studio_qc_analysis_attempts')).toBe(1);
    expect((await f.service.evaluatePass0(f.request)).cached).toBe(true);
    const video = await fixture({ videoOnly: true });
    await expect(
      video.service.evaluatePass0({
        ...video.request,
        probe: { ...video.request.probe, hasAudio: true },
      }),
    ).rejects.toMatchObject({ code: 'QC_SOURCE_PROBE_MISMATCH' });
    expect(
      (await video.service.evaluatePass0(video.request)).report.coverage.coverageComplete,
    ).toBe(true);
  });
  it('validates the persisted probe document, not caller-supplied metadata', async () => {
    const f = await fixture();
    const raw = f.h.db
      .prepare('SELECT document_json FROM studio_media_probes WHERE source_id=?')
      .get('qc_source')!;
    const doc = JSON.parse(String(raw.document_json)) as typeof f.sourceProbe;
    doc.resultDigest = 'f'.repeat(64);
    const prepare = f.h.db.prepare.bind(f.h.db);
    const readFault = vi.spyOn(f.h.db, 'prepare').mockImplementation((sql) => {
      const statement = prepare(sql);
      if (sql.includes('SELECT p.document_json'))
        vi.spyOn(statement, 'get').mockReturnValue({ document_json: JSON.stringify(doc) });
      return statement;
    });
    try {
      await expect(f.service.evaluatePass0(f.request)).rejects.toMatchObject({
        code: 'QC_SOURCE_PROBE_MISMATCH',
      });
      expect(f.count('studio_qc_analysis_attempts')).toBe(0);
    } finally {
      readFault.mockRestore();
    }
    expect(f.repository.getVerifiedSourceProbe(f.request.identity).resultDigest).toBe(
      'b'.repeat(64),
    );
    expect((await f.service.evaluatePass0(f.request)).cached).toBe(false);
  });
  it('isolates two subranges and binds both trim graphs and cache evidence to their spans', async () => {
    const f = await fixture(),
      first = await f.service.evaluatePass0(f.request);
    expect(first.report.technicalOutcome).toBe('TECHNICAL_WARN');
    const secondRequest = {
      ...f.request,
      probe: {
        ...f.request.probe,
        clipRange: { ...f.request.probe.clipRange, inPTS: '90', outPTS: '180' },
      },
    };
    const second = await f.service.evaluatePass0(secondRequest);
    expect(second.cached).toBe(false);
    expect(second.report.technicalOutcome).toBe('TECHNICAL_PASS');
    expect(second.report.findings).toEqual([]);
    const videos = f.calls
      .filter((c) => c.args.includes('-vf'))
      .map((c) => c.args[c.args.indexOf('-vf') + 1]!);
    expect(videos[0]).toContain('trim=start_pts=0:end_pts=90');
    expect(videos[1]).toContain('trim=start_pts=90:end_pts=180');
    expect(videos[1]!.indexOf('setpts=PTS-STARTPTS')).toBeLessThan(
      videos[1]!.indexOf('trim=start_pts=90'),
    );
    const audios = f.calls
      .filter((c) => c.args.includes('-af'))
      .map((c) => c.args[c.args.indexOf('-af') + 1]!);
    expect(audios[0]).toContain('atrim=start_pts=0:end_pts=144000');
    expect(audios[1]).toContain('atrim=start_pts=144000:end_pts=288000');
    expect(second.evidence[0]!.sourceRange).toEqual(secondRequest.probe.clipRange);
    expect((await f.service.evaluatePass0(secondRequest)).cached).toBe(true);
  });
  it.each(['old_protocol', 'missing_range', 'short_range', 'wrong_size'] as const)(
    'invalidates cached evidence with %s despite a passing byte verifier',
    async (mode) => {
      const f = await fixture(),
        e = await f.service.evaluatePass0(f.request),
        evidence = structuredClone(e.evidence);
      if (mode === 'old_protocol') evidence[0]!.detectorVersion = 1;
      if (mode === 'missing_range') delete evidence[0]!.sourceRange;
      if (mode === 'short_range') evidence[0]!.sourceRange!.outPTS = '1';
      if (mode === 'wrong_size') evidence[0]!.sizeBytes = 99;
      f.h.db
        .prepare('UPDATE studio_qc_analysis_attempts SET evidence_manifest_json=? WHERE id=?')
        .run(JSON.stringify(evidence), e.report.attemptId);
      expect(f.repository.findValidCachedEvaluation(f.request.identity)).toBeNull();
      expect(
        f.h.db
          .prepare('SELECT state FROM studio_qc_analysis_attempts WHERE id=?')
          .get(e.report.attemptId)!.state,
      ).toBe('invalidated');
      expect((await f.service.evaluatePass0(f.request)).report.coverage.coverageComplete).toBe(
        true,
      );
    },
  );
  it('uses the pinned 1/60 segment clock for insufficient footage and persisted M07 trim simulation', async () => {
    const f = await fixture({
        segmentClock: { num: 1, den: 60 },
        clipSeconds: 1.5,
        headSeconds: 1,
      }),
      e = await f.service.evaluatePass0(f.request),
      request = proposalRequest(f.h, e.report.profileDigest);
    const input = {
      report: e.report,
      evidence: e.evidence,
      clipId: 'clip_0',
      segmentTimebase: f.segmentClock,
      requiredDuration: { frames: '30', fps: { num: 30, den: 1 } },
      profileId: 'qc_profile',
      profileVersion: 1,
      createdAt: now,
    };
    expect(f.service.produceTechnicalTrimProposal(request, input)).toMatchObject({
      kind: 'insufficient',
      availableDuration: { frames: '15' },
    });
    expect(
      f.service.produceTechnicalTrimProposal(request, {
        ...input,
        segmentTimebase: { num: 1, den: 30 },
      }),
    ).toEqual({ kind: 'failed', reasons: ['QC_TARGET_MISMATCH'] });
    const missing = structuredClone(request);
    missing.targetSnapshot.document.clips[0]!.segmentRevision = 999;
    missing.sourceBindings.find(
      (b) => b.segmentId === missing.targetSnapshot.document.clips[0]!.segmentId,
    )!.segmentRevision = 999;
    expect(f.service.produceTechnicalTrimProposal(missing, input)).toEqual({
      kind: 'failed',
      reasons: ['QC_TARGET_MISMATCH'],
    });
    const result = f.service.produceTechnicalTrimProposal(request, {
      ...input,
      requiredDuration: { ...input.requiredDuration, frames: '15' },
    });
    if (result.kind !== 'proposal') throw Error('expected proposal');
    expect(result.proposal.operations[0]).toMatchObject({
      kind: 'trim',
      sourceInPTS: '60',
      sourceOutPTS: '90',
    });
    expect(
      simulateEditorCommands(
        request.targetSnapshot.document,
        result.proposal.operations,
        () => f.segmentClock,
        () => {
          throw Error('unexpected allocation');
        },
      ).document.clips[0]!.durationFrames,
    ).toBe('15');
    const host = f.h.store as unknown as { db: DatabaseSync; transaction: <T>(fn: () => T) => T };
    new StudioEditorRepository(
      host.db,
      f.h.store,
      (fn) => host.transaction(fn),
      () => now,
    ).createProposal(
      {
        schemaVersion: 1,
        commandId: 'persist_cross_clock',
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
        .prepare('SELECT id FROM studio_edit_proposals WHERE id=?')
        .get(result.proposal.proposalId)!.id,
    ).toBe(result.proposal.proposalId);
    expect(f.h.head().revision).toBe(request.targetSnapshot.timelineRevision);
  });
});
