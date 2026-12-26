import { timelineExtent } from '../../packages/domain/src/editor';
import { describe, expect, it } from 'vitest';
import {
  qcTechnicalProbeConfigV1Schema,
  qcCoverageReportV1Schema,
  qcSignalFindingV1Schema,
  type QCAnalysisIdentityV1,
  type QCPass0ReportV1,
  type QCTemporalRangeV1,
  type QCTechnicalProbeConfigV1,
} from '../../packages/contracts/src/cinematic-qc';
import {
  productionScopeRefV1Schema,
  type ProductionAssetRefV1,
} from '../../packages/contracts/src/production-boundary';
import {
  computeQCProfileDigest,
  computeQCAnalysisIdentityDigest,
  computeQCPass0ReportDigest,
  validateQCAnalysisIdentity,
  validateQCPass0Report,
  parseBlackdetectOutput,
  parseFreezedetectOutput,
  parseSilencedetectOutput,
  parseCropdetectOutput,
  parseEbur128Output,
  qcSecondsToTicks,
  planAdaptiveTemporalSampling,
  computeQCCoverageReport,
  deriveTechnicalOutcome,
  buildPass0QCFeedbackEnvelope,
  buildTechnicalTrimRepairActionRef,
  TechnicalTrimProposalProducer,
  canCertifyCapabilityPass,
  normalizeQCFaultRangeToMicroseconds,
  QC_MAX_TICKS,
  matchesSerializedTick,
  hasQCRequiredSummaries,
  QC_CANONICAL_MICROSECOND_TIMEBASE,
} from '../../packages/domain/src/cinematic-qc';
import {
  qcRepairActionRefDigest,
  validateQCRepairActionRef,
  validateQCFeedbackEnvelope,
} from '../../packages/domain/src/production-boundary';
import { editorSha256 } from '../../packages/domain/src/editor-canonical';
import { validateEditProposal } from '../../packages/domain/src/editor-proposals';
import { simulateEditorCommands } from '../../packages/domain/src/editor-commands';
import { editorFrame, SQLITE_MAX } from '../../packages/domain/src/editor';
import { multitrackEditorDocument } from '../helpers/editor';
import type { EditProposalProducerRequestV1 } from '../../packages/contracts/src/studio-editor';

const digest = 'a'.repeat(64),
  tb = { num: 1, den: 30 };
const config: QCTechnicalProbeConfigV1 = {
  blackdetect: { minDurationSec: 0.1, pictureBlackRatioTh: 0.98, pixelBlackTh: 0.1 },
  freezedetect: { noiseToleranceDb: -60, minDurationSec: 0.5 },
  silencedetect: { noiseFloorDb: -50, minDurationSec: 0.5 },
  cropdetect: { limit: 0.1, round: 2, resetCount: 0 },
  ebur128: { targetIntegratedLufs: -16, truePeakCeilingDb: -1, maxLoudnessRangeLu: 12 },
};
const range: QCTemporalRangeV1 = {
  sourceId: 'source_video',
  inPTS: '0',
  outPTS: '90',
  timebase: tb,
};
const scope = productionScopeRefV1Schema.parse({
  schemaVersion: 1,
  workspaceId: 'workspace',
  projectId: 'project',
  contentId: 'content',
  scopeKind: 'shot',
  sceneOrder: 1,
  shotId: 'shot',
  takeAssetId: null,
  assemblyId: null,
  contentRevision: 1,
  scriptRevision: 1,
});
const asset: ProductionAssetRefV1 = {
  schemaVersion: 1,
  assetId: 'asset_video',
  sha256: digest,
  assetRole: 'imported_media',
  mimeType: 'video/mp4',
  sizeBytes: 100,
  probeDigest: digest,
};
function identity(): QCAnalysisIdentityV1 {
  const body = {
    identityId: 'identity',
    workspaceId: 'workspace',
    sourceId: range.sourceId,
    assetId: asset.assetId,
    assetSha256: digest,
    probeDigest: digest,
    scope,
    intentSnapshotDigest: digest,
    evaluationScope: 'shot_clip' as const,
    profileId: 'profile',
    profileVersion: 1,
    profileDigest: computeQCProfileDigest(config),
    toolDigest: digest,
  };
  return { ...body, identityDigest: computeQCAnalysisIdentityDigest(body) };
}
function report(
  incomplete = false,
  logs = 'black_start:0 black_end:0.5 black_duration:0.5',
): QCPass0ReportV1 {
  const findings = parseBlackdetectOutput(logs, tb),
    coverage = computeQCCoverageReport(range, incomplete ? [{ ...range, outPTS: '45' }] : [range]);
  const body = {
    schemaVersion: 1 as const,
    attemptId: 'attempt',
    identityDigest: identity().identityDigest,
    profileDigest: computeQCProfileDigest(config),
    toolDigest: digest,
    assetSha256: digest,
    ebur128: null,
    cropBox: null,
    findings,
    samplingPlan: planAdaptiveTemporalSampling({
      clipRange: range,
      findings,
      maxDenseFramesPerWindow: 64,
      coarseSamplesTarget: 16,
      budgetMaxWindows: 16,
      fps: { num: 30, den: 1 },
    }),
    coverage,
    technicalOutcome: deriveTechnicalOutcome(findings, coverage),
  };
  return { ...body, reportDigest: computeQCPass0ReportDigest(body) };
}
function producer(r = report(), frames = '30') {
  const document = multitrackEditorDocument(1);
  const request: EditProposalProducerRequestV1 = {
    requestId: 'request',
    targetSnapshot: {
      contentId: 'content',
      assemblyId: 'assembly',
      assemblyRevision: 1,
      timelineId: 'timeline',
      timelineRevision: 1,
      documentDigest: editorSha256(document),
      document,
    },
    sourceBindings: [
      {
        sourceId: 'source_video',
        sourceKind: 'imported_media',
        assetId: asset.assetId,
        sha256: digest,
        probeDigest: digest,
        scopeBindingDigest: digest,
        segmentId: 'segment_video',
        segmentRevision: 1,
      },
    ],
    profileDigest: r.profileDigest,
    findingsRefs: [],
    cancellation: { cancelled: false },
  };
  return {
    request,
    instance: new TechnicalTrimProposalProducer({
      report: r,
      evidence: [
        {
          evidenceId: 'evidence',
          assetId: asset.assetId,
          sha256: digest,
          sizeBytes: 100,
          sourceRange: range,
          coverage: 'full_motion',
          detectorName: 'blackdetect',
          detectorVersion: 1,
        },
      ],
      clipId: 'clip_0',
      segmentTimebase: tb,
      requiredDuration: { frames, fps: { num: 30, den: 1 } },
      profileId: 'profile',
      profileVersion: 1,
      createdAt: '2026-10-31T00:00:00.000Z',
    }),
  };
}
describe('M08 deterministic signal parsing', () => {
  it('converts decimals exactly beyond Number precision and rounds enclosing ticks', () => {
    expect(qcSecondsToTicks('900719925474099.3', { num: 1, den: 10 })).toBe(9007199254740993n);
    expect(qcSecondsToTicks('0.01', tb)).toBe(0n);
    expect(qcSecondsToTicks('0.01', tb, true)).toBe(1n);
    expect(qcSecondsToTicks('1e-3', { num: 1, den: 1000 })).toBe(1n);
    expect(() => qcSecondsToTicks('NaN', tb)).toThrow('QC_TIME_INVALID');
  });
  it('parses black, freeze and silence into exact ticks and ignores malformed/inverted spans', () => {
    const black = parseBlackdetectOutput(
      '[blackdetect @ 0] black_start:0.5 black_end:1.5 black_duration:1',
      tb,
    );
    expect(black[0]).toMatchObject({
      kind: 'black_segment',
      inPTS: '15',
      outPTS: '45',
      detector: 'blackdetect',
    });
    expect(qcSignalFindingV1Schema.parse(black[0])).toEqual(black[0]);
    expect(
      parseFreezedetectOutput(
        'lavfi.freezedetect.freeze_start: 0.5\nlavfi.freezedetect.freeze_duration: 1\nlavfi.freezedetect.freeze_end: 1.5',
        tb,
      )[0],
    ).toMatchObject({ inPTS: '15', outPTS: '45', kind: 'freeze_segment' });
    expect(
      parseSilencedetectOutput(
        '[silencedetect @ 0] silence_start: 0.5\nsilence_end: 1.5 | silence_duration: 1',
        tb,
      )[0],
    ).toMatchObject({ inPTS: '15', outPTS: '45', kind: 'silence_segment' });
    expect(parseBlackdetectOutput('black_start:2 black_end:1 black_duration:1', tb)).toEqual([]);
    expect(parseFreezedetectOutput('freeze_start: 0', tb)).toEqual([]);
    expect(parseSilencedetectOutput('silence_end: 1', tb)).toEqual([]);
    expect(parseBlackdetectOutput('no detector records', tb)).toEqual([]);
  });
  it('selects modal crop deterministically and reports shrunken active area', () => {
    const r = parseCropdetectOutput(
      'crop=1920:1080:0:0\ncrop=1920:800:0:140\ncrop=1920:800:0:140',
      1920,
      1080,
      tb,
      '90',
    );
    expect(r.cropBox).toEqual({ width: 1920, height: 800, x: 0, y: 140 });
    expect(r.findings[0]?.kind).toBe('crop_letterbox_mismatch');
    expect(parseCropdetectOutput('crop=1920:1080:0:0', 1920, 1080, tb, '90').findings).toEqual([]);
    expect(parseCropdetectOutput('', 1920, 1080, tb, '90').cropBox).toBeNull();
  });
  it('parses ebur128 summary and rejects loudness/true-peak violations independently', () => {
    const logs =
      'Summary:\nIntegrated loudness:\n I: -10.0 LUFS\nLoudness range:\n LRA: 15.0 LU\nTrue peak:\n Peak: 0.5 dBFS\nSample peak:\n Peak: -0.1 dBFS';
    const r = parseEbur128Output(logs, config.ebur128, tb, '90');
    expect(r.summary).toEqual({
      integratedLufs: -10,
      loudnessRangeLu: 15,
      truePeakDbtp: 0.5,
      samplePeakDb: -0.1,
    });
    expect(r.findings.map((f) => f.kind)).toEqual(['loudness_out_of_bounds', 'true_peak_clip']);
    expect(
      parseEbur128Output(
        logs.replace('-10.0', '-16.0').replace('15.0', '5.0').replace('0.5 dBFS', '-2 dBFS'),
        config.ebur128,
        tb,
        '90',
      ).findings,
    ).toEqual([]);
    expect(
      parseEbur128Output('Summary:\nI: -inf LUFS', config.ebur128, tb, '90').summary.integratedLufs,
    ).toBeNull();
    expect(
      parseEbur128Output('Summary:\nI: -16 LUFS\nLRA: 5 LU\nFTPK: -0.1', config.ebur128, tb, '90')
        .findings[0]?.kind,
    ).toBe('true_peak_clip');
  });
});
describe('M08 contracts, digests, sampling and coverage honesty', () => {
  it('strictly bounds profile input, identity scope and canonical digest tampering', () => {
    expect(qcTechnicalProbeConfigV1Schema.parse(config)).toEqual(config);
    expect(
      qcTechnicalProbeConfigV1Schema.safeParse({ ...config, extra: true }).error?.issues[0]?.code,
    ).toBe('unrecognized_keys');
    expect(
      qcTechnicalProbeConfigV1Schema.safeParse({
        ...config,
        blackdetect: { ...config.blackdetect, pixelBlackTh: 2 },
      }).error?.issues[0]?.path,
    ).toEqual(['blackdetect', 'pixelBlackTh']);
    expect(validateQCAnalysisIdentity(identity())).toEqual(identity());
    expect(() => validateQCAnalysisIdentity({ ...identity(), toolDigest: 'b'.repeat(64) })).toThrow(
      'QC_DIGEST_MISMATCH',
    );
    expect(() => validateQCAnalysisIdentity({ ...identity(), workspaceId: 'other' })).toThrow(
      'QC_SCOPE_MISMATCH',
    );
    expect(() => validateQCPass0Report({ ...report(), assetSha256: 'b'.repeat(64) })).toThrow(
      'QC_DIGEST_MISMATCH',
    );
  });
  it('plans full coarse sweep, dense anomalies and >= one-second seam overlaps under frame cap', () => {
    const clipRange = { ...range, outPTS: '900' },
      findings = [
        ...parseBlackdetectOutput('black_start:0 black_end:12 black_duration:12', tb),
        ...parseFreezedetectOutput(
          'lavfi.freezedetect.freeze_start:15\nlavfi.freezedetect.freeze_end:16',
          tb,
        ),
        ...parseSilencedetectOutput('silence_start:20\nsilence_end:21', tb),
      ];
    const p = planAdaptiveTemporalSampling({
      clipRange,
      findings,
      maxDenseFramesPerWindow: 64,
      coarseSamplesTarget: 16,
      budgetMaxWindows: 128,
      fps: { num: 30, den: 1 },
      cutSeamsPTS: ['600'],
    });
    expect(p.windows[0]).toMatchObject({
      stage: 'coarse_sweep',
      inPTS: '0',
      outPTS: '900',
      sampleCount: 16,
    });
    for (const f of findings)
      expect(p.windows.some((w) => w.triggerFindingIds.includes(f.findingId))).toBe(true);
    for (let i = 1; i < p.windows.length; i++) {
      const w = p.windows[i]!;
      expect(w.sampleCount).toBeLessThanOrEqual(64);
      if (w.stage === 'seam_overlap')
        expect(BigInt(p.windows[i - 1]!.outPTS) - BigInt(w.inPTS)).toBeGreaterThanOrEqual(30n);
    }
    expect(p.windows.some((w) => w.stage === 'seam_overlap')).toBe(true);
    expect(
      planAdaptiveTemporalSampling({
        clipRange,
        findings,
        maxDenseFramesPerWindow: 64,
        coarseSamplesTarget: 16,
        budgetMaxWindows: 128,
        fps: { num: 30, den: 1 },
        cutSeamsPTS: ['600'],
      }),
    ).toEqual(p);
    expect(() =>
      planAdaptiveTemporalSampling({
        clipRange,
        findings: [],
        maxDenseFramesPerWindow: 16,
        coarseSamplesTarget: 16,
        budgetMaxWindows: 10,
        fps: { num: 30, den: 1 },
      }),
    ).toThrow('QC_SAMPLING_CAP_TOO_SMALL');
  });
  it('merges exact ranges and marks all gaps unknown, including budget truncation', () => {
    const coverage = computeQCCoverageReport(range, [
      { ...range, inPTS: '45' },
      { ...range, outPTS: '30' },
      { ...range, inPTS: '20', outPTS: '50' },
    ]);
    expect(coverage.coverageComplete).toBe(true);
    expect(coverage.inspected).toEqual([range]);
    const p = planAdaptiveTemporalSampling({
      clipRange: { ...range, outPTS: '900' },
      findings: [],
      maxDenseFramesPerWindow: 64,
      coarseSamplesTarget: 16,
      budgetMaxWindows: 2,
      fps: { num: 30, den: 1 },
    });
    const incomplete = computeQCCoverageReport(
      p.clipRange,
      p.windows
        .filter((w) => w.stage !== 'coarse_sweep')
        .map((w) => ({ ...p.clipRange, inPTS: w.inPTS, outPTS: w.outPTS })),
    );
    expect(incomplete.unknown).toEqual([{ ...p.clipRange, inPTS: '64' }]);
    expect(incomplete.coverageComplete).toBe(false);
    expect(deriveTechnicalOutcome([], incomplete)).toBe('INSUFFICIENT_EVIDENCE');
    expect(
      qcCoverageReportV1Schema.safeParse({ ...incomplete, coverageComplete: true }).error?.issues[0]
        ?.path,
    ).toEqual(['coverageComplete']);
    expect(() => deriveTechnicalOutcome([], { ...incomplete, inspected: [range] })).toThrow(
      'QC_COVERAGE_MISMATCH',
    );
    expect(() => computeQCCoverageReport(range, [{ ...range, sourceId: 'other' }])).toThrow(
      'QC_RANGE_MISMATCH',
    );
    expect(
      deriveTechnicalOutcome(
        parseEbur128Output('Summary:\nTrue peak:\nPeak: 1 dBFS', config.ebur128, tb, '90').findings,
        incomplete,
      ),
    ).toBe('TECHNICAL_FAIL');
  });
  it('never rounds a huge one-tick gap to complete coverage', () => {
    const r = { ...range, outPTS: '9007199254740993' };
    const c = computeQCCoverageReport(r, [{ ...r, outPTS: '9007199254740992' }]);
    expect(c.coverageRatio).toBeLessThan(1);
    expect(c.coverageComplete).toBe(false);
  });
  it.each([false, true])('emits validated honest Pass 0 feedback (incomplete=%s)', (incomplete) => {
    const r = report(incomplete),
      e = buildPass0QCFeedbackEnvelope(identity(), r, [], '2026-10-31T00:00:00.000Z', asset);
    expect(validateQCFeedbackEnvelope(e)).toEqual(e);
    expect(e).toMatchObject({
      cinematicVerdict: incomplete ? 'INSUFFICIENT_EVIDENCE' : 'UNVERIFIED_TECHNICAL_ONLY',
      technicalOutcome: incomplete ? 'INSUFFICIENT_EVIDENCE' : 'TECHNICAL_WARN',
      highestCompletedPass: 0,
      releaseEligible: false,
      grantsCapabilityCertification: false,
      authorizesAutoPromotionOrRepair: false,
      evaluatorProvenance: { evaluatorKind: 'ffmpeg_signal_v1' },
    });
    expect(() => validateQCFeedbackEnvelope({ ...e, cinematicVerdict: 'CINEMATIC_PASS' })).toThrow(
      'PRODUCTION_BOUNDARY_INVALID',
    );
    expect(() =>
      buildPass0QCFeedbackEnvelope(identity(), r, [], '2026-10-31T00:00:00.000Z', {
        ...asset,
        sha256: 'b'.repeat(64),
      }),
    ).toThrow('QC_IDENTITY_MISMATCH');
  });
  it('separates technical PASS from cinematic certification and limits holdout eligibility', () => {
    const r = report(false, '');
    expect(r.technicalOutcome).toBe('TECHNICAL_PASS');
    expect(
      buildPass0QCFeedbackEnvelope(identity(), r, [], '2026-10-31T00:00:00.000Z', asset)
        .cinematicVerdict,
    ).toBe('UNVERIFIED_TECHNICAL_ONLY');
    expect(canCertifyCapabilityPass('dev_scene01')).toBe(false);
    expect(canCertifyCapabilityPass('provisional_val_scene02_04')).toBe(false);
    expect(canCertifyCapabilityPass('sealed_holdout')).toBe(true);
  });
});
describe('M08 technical trim producer compatibility', () => {
  it.each([false, true])(
    'builds a valid digest, evidence, trim, assessments and technical coverage (%s)',
    (incomplete) => {
      const h = producer(report(incomplete)),
        r = h.instance.produce(h.request);
      expect(r.kind).toBe('proposal');
      if (r.kind !== 'proposal') throw new Error('expected proposal');
      expect(validateEditProposal(r.proposal, editorSha256)).toEqual(r.proposal);
      expect(r.proposal.operations).toEqual([
        {
          kind: 'trim',
          clipId: 'clip_0',
          edge: 'in',
          sourceInPTS: '15',
          sourceOutPTS: '90',
          rippleTrackIds: ['track_0'],
        },
      ]);
      expect(r.proposal.technicalCoverage).toEqual({
        inspected: report(incomplete).coverage.inspected,
        unknown: report(incomplete).coverage.unknown,
      });
      expect(r.proposal.assessments.map((a) => a.verdict)).toEqual([
        'REJECT',
        incomplete ? 'UNCERTAIN' : 'USABLE',
      ]);
      expect(r.proposal.evidence[0]).not.toHaveProperty('sizeBytes');
      expect(() =>
        validateEditProposal({ ...r.proposal, proposalDigest: digest }, editorSha256),
      ).toThrow('EDITOR_PROPOSAL_INVALID');
      const action = buildTechnicalTrimRepairActionRef('repair', { inPTS: '0', outPTS: '15' }, [
        'black_segment',
      ]);
      expect(action).toMatchObject({
        tier: 1,
        executionBoundary: 'm07_editor_proposal',
        mappedEditorOperationKind: 'trim',
        requiresPostRepairReQC: true,
        requiresHumanApproval: true,
      });
    },
  );
  it('handles tail defects and contiguous head defects without trimming interior anomalies', () => {
    const r = report(
      false,
      'black_start:0 black_end:0.5 black_duration:0.5\nblack_start:0.5 black_end:1 black_duration:0.5\nblack_start:2.5 black_end:3 black_duration:0.5',
    );
    const h = producer(r),
      result = h.instance.produce(h.request);
    expect(result.kind).toBe('proposal');
    if (result.kind === 'proposal') expect(result.proposal.operations).toHaveLength(2);
    const middle = producer(report(false, 'black_start:1 black_end:1.5 black_duration:0.5'));
    expect(middle.instance.produce(middle.request)).toEqual({
      kind: 'needs_review',
      reasons: ['QC_NO_EDGE_DEFECT'],
    });
  });
  it('P9 accepts aligned linked trim and refuses a one-tick divergent partner by name', () => {
    const f = producer(),
      doc = f.request.targetSnapshot.document,
      video = doc.clips[0]!;
    video.linkedGroupId = 'av';
    doc.clips.push({
      ...structuredClone(video),
      id: 'audio',
      trackId: 'track_2',
      lanes: ['audio'],
      streams: [1],
    });
    doc.linkedGroups = [{ id: 'av', clipIds: [video.id, 'audio'] }];
    f.request.targetSnapshot.documentDigest = editorSha256(doc);
    const proposal = f.instance.produce(f.request);
    expect(proposal.kind).toBe('proposal');
    if (proposal.kind !== 'proposal') throw Error('expected M08 shortening');
    expect(proposal.proposal.operations[0]).toMatchObject({
      rippleTrackIds: ['track_0', 'track_2'],
    });
    const after = simulateEditorCommands(
      doc,
      proposal.proposal.operations,
      () => tb,
      () => 'unused',
    ).document;
    expect(after.clips.map((c) => [c.startFrame, c.durationFrames])).toEqual([
      ['0', '75'],
      ['0', '75'],
    ]);
    expect(timelineExtent(after)).toBe(75n);
    doc.clips[1]!.sourceInPTS = '1';
    f.request.targetSnapshot.documentDigest = editorSha256(doc);
    expect(f.instance.produce(f.request)).toEqual({
      kind: 'needs_review',
      reasons: ['linked_group_diverges'],
    });
  });
  it('refuses insufficient footage, stale bindings, unresolved linked edits and cancellation', () => {
    const h = producer(report(), '80');
    expect(h.instance.produce(h.request)).toMatchObject({
      kind: 'insufficient',
      reason: 'INSUFFICIENT_FOOTAGE',
      availableDuration: { frames: '75' },
    });
    const valid = producer();
    expect(valid.instance.produce({ ...valid.request, profileDigest: digest })).toEqual({
      kind: 'failed',
      reasons: ['QC_TARGET_MISMATCH'],
    });
    expect(valid.instance.produce({ ...valid.request, cancellation: { cancelled: true } })).toEqual(
      { kind: 'failed', reasons: ['QC_CANCELLED'] },
    );
    const linked = structuredClone(valid.request);
    linked.targetSnapshot.document.clips[0]!.linkedGroupId = 'linked';
    linked.targetSnapshot.documentDigest = editorSha256(linked.targetSnapshot.document);
    expect(valid.instance.produce(linked)).toEqual({
      kind: 'needs_review',
      reasons: ['linked_group_diverges'],
    });
  });
});

describe('X1 canonical microsecond fault ranges', () => {
  it.each([
    [1, 12800, '25600', '38400', '2000000', '3000000'],
    [1, 90000, '1', '2', '11', '23'],
    [1, 30, '1', '2', '33333', '66667'],
    [1001, 30000, '1', '2', '33366', '66734'],
    [1, 2000000, '1', '2', '0', '1'],
    [1, 1000000, '500', '1500', '500', '1500'],
  ] as const)('encloses %i/%i [%s,%s) exactly', (num, den, inPTS, outPTS, a, b) => {
    const normalized = normalizeQCFaultRangeToMicroseconds({ inPTS, outPTS }, { num, den });
    expect(normalized).toEqual({ inPTS: a, outPTS: b });
    const action = buildTechnicalTrimRepairActionRef(
      'repair',
      { inPTS, outPTS },
      ['black_segment'],
      { num, den },
    );
    expect(validateQCRepairActionRef(action).faultRangeTicks).toEqual(normalized);
  });
  it.each(['-1', '01', ' 1', '1.0', 'abc', ''])('refuses noncanonical start %s', (inPTS) => {
    expect(() => normalizeQCFaultRangeToMicroseconds({ inPTS, outPTS: '10' }, tb)).toThrow(
      expect.objectContaining({ code: 'QC_RANGE_INVALID' }),
    );
    expect(normalizeQCFaultRangeToMicroseconds({ inPTS: '0', outPTS: '10' }, tb).outPTS).toBe(
      '333334',
    );
  });
  it.each([
    ['10', '10'],
    ['10', '5'],
  ])('refuses empty/reversed %s %s', (inPTS, outPTS) =>
    expect(() => normalizeQCFaultRangeToMicroseconds({ inPTS, outPTS }, tb)).toThrow(
      expect.objectContaining({ code: 'QC_RANGE_INVALID' }),
    ),
  );
  it.each([0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])(
    'refuses invalid rational %s',
    (bad) => {
      for (const timebase of [
        { num: bad, den: 30 },
        { num: 1, den: bad },
      ])
        expect(() =>
          normalizeQCFaultRangeToMicroseconds({ inPTS: '0', outPTS: '1' }, timebase),
        ).toThrow(expect.objectContaining({ code: 'QC_TIMEBASE_INVALID' }));
      expect(normalizeQCFaultRangeToMicroseconds({ inPTS: '0', outPTS: '1' }, tb)).toEqual({
        inPTS: '0',
        outPTS: '33334',
      });
    },
  );
  it('accepts the SQLite limit and refuses source and converted overflow, including feedback actions', () => {
    expect(QC_MAX_TICKS).toBe(SQLITE_MAX);
    expect(
      normalizeQCFaultRangeToMicroseconds(
        { inPTS: '0', outPTS: String(QC_MAX_TICKS) },
        QC_CANONICAL_MICROSECOND_TIMEBASE,
      ).outPTS,
    ).toBe(String(QC_MAX_TICKS));
    for (const [outPTS, timebase] of [
      [String(QC_MAX_TICKS + 1n), QC_CANONICAL_MICROSECOND_TIMEBASE],
      ['9223372036855', { num: 1, den: 1 }],
    ] as const)
      expect(() => normalizeQCFaultRangeToMicroseconds({ inPTS: '0', outPTS }, timebase)).toThrow(
        expect.objectContaining({ code: 'QC_TIME_OVERFLOW' }),
      );
    const action = buildTechnicalTrimRepairActionRef('repair', { inPTS: '0', outPTS: '1' }, [
      'black_segment',
    ]);
    expect(
      buildPass0QCFeedbackEnvelope(
        identity(),
        report(),
        [action],
        '2026-10-31T00:00:00.000Z',
        asset,
      ).recommendedActions,
    ).toEqual([action]);
    action.faultRangeTicks = { inPTS: '0', outPTS: String(QC_MAX_TICKS + 1n) };
    action.actionDigest = qcRepairActionRefDigest(action);
    expect(() =>
      buildPass0QCFeedbackEnvelope(
        identity(),
        report(),
        [action],
        '2026-10-31T00:00:00.000Z',
        asset,
      ),
    ).toThrow(expect.objectContaining({ code: 'QC_TIME_OVERFLOW' }));
  });
});

function crossClockProducer(
  qcTb: { num: number; den: number },
  segTb: { num: number; den: number },
  qcEnd: string,
  segEnd: string,
  faultIn: string,
  faultOut: string,
  frames: string,
) {
  const clipRange = { ...range, outPTS: qcEnd, timebase: qcTb };
  const findings = qcSignalFindingV1Schema.array().parse([
    {
      findingId: 'cross_fault',
      kind: 'black_segment',
      detector: 'blackdetect',
      inPTS: faultIn,
      outPTS: faultOut,
      timebase: qcTb,
      severity: 'WARN',
      metrics: {},
    },
  ]);
  const coverage = computeQCCoverageReport(clipRange, [clipRange]);
  const body = {
    ...report(),
    findings,
    coverage,
    samplingPlan: planAdaptiveTemporalSampling({
      clipRange,
      findings,
      maxDenseFramesPerWindow: 64,
      coarseSamplesTarget: 16,
      budgetMaxWindows: 16,
      fps: { num: 30, den: 1 },
    }),
    technicalOutcome: deriveTechnicalOutcome(findings, coverage),
  };
  body.reportDigest = computeQCPass0ReportDigest(body);
  const request = producer().request;
  const doc = request.targetSnapshot.document;
  doc.clips[0]!.sourceOutPTS = segEnd;
  doc.clips[0]!.durationFrames = String(editorFrame(segEnd, segTb, doc.output.fps));
  request.targetSnapshot.documentDigest = editorSha256(doc);
  const instance = new TechnicalTrimProposalProducer({
    report: body,
    evidence: [],
    clipId: 'clip_0',
    segmentTimebase: segTb,
    requiredDuration: { frames, fps: doc.output.fps },
    profileId: 'profile',
    profileVersion: 1,
    createdAt: '2026-10-31T00:00:00.000Z',
  });
  return { request, instance };
}
describe('H2 exact segment-clock trims', () => {
  it('refuses insufficient duration after converting 30 QC ticks to 60 segment ticks', () => {
    const h = crossClockProducer(tb, { num: 1, den: 60 }, '45', '90', '0', '30', '30');
    expect(h.instance.produce(h.request)).toMatchObject({
      kind: 'insufficient',
      reason: 'INSUFFICIENT_FOOTAGE',
      availableDuration: { frames: '15', fps: { num: 30, den: 1 } },
    });
  });
  it('creates and simulates the correctly converted 15-frame trim', () => {
    const segTb = { num: 1, den: 60 },
      h = crossClockProducer(tb, segTb, '45', '90', '0', '30', '15'),
      result = h.instance.produce(h.request);
    if (result.kind !== 'proposal') throw Error('expected proposal');
    expect(validateEditProposal(result.proposal, editorSha256)).toEqual(result.proposal);
    expect(result.proposal.operations[0]).toMatchObject({
      kind: 'trim',
      sourceInPTS: '60',
      sourceOutPTS: '90',
    });
    expect(result.proposal.assessments.at(-1)?.range).toEqual({
      ...range,
      inPTS: '60',
      outPTS: '90',
      timebase: segTb,
    });
    expect(result.proposal.assessments[0]?.range.timebase).toEqual(tb);
    expect(
      simulateEditorCommands(
        h.request.targetSnapshot.document,
        result.proposal.operations,
        () => segTb,
        () => {
          throw Error('unexpected allocation');
        },
      ).document.clips[0]!.durationFrames,
    ).toBe('15');
  });
  it.each([
    [1, 90000, '135000', '90', '0', '1001', '1', '90'],
    [1, 90000, '135000', '90', '134999', '135000', '0', '89'],
    [1001, 30000, '30', '60', '0', '1', '3', '60'],
    [1001, 30000, '30', '60', '29', '30', '0', '58'],
  ] as const)(
    'rounds head/tail safely from %i/%i',
    (num, den, qcEnd, segEnd, faultIn, faultOut, a, b) => {
      const segTb = { num: 1, den: 60 },
        h = crossClockProducer({ num, den }, segTb, qcEnd, segEnd, faultIn, faultOut, '1'),
        result = h.instance.produce(h.request);
      if (result.kind !== 'proposal') throw Error('expected proposal');
      expect(result.proposal.operations.at(-1)).toMatchObject({ sourceInPTS: a, sourceOutPTS: b });
      if (faultIn === '0')
        expect(BigInt(a) * BigInt(den)).toBeGreaterThanOrEqual(
          BigInt(faultOut) * BigInt(num) * 60n,
        );
      else expect(BigInt(b) * BigInt(den)).toBeLessThanOrEqual(BigInt(faultIn) * BigInt(num) * 60n);
      const simulated = simulateEditorCommands(
        h.request.targetSnapshot.document,
        result.proposal.operations,
        () => segTb,
        () => {
          throw Error('unexpected allocation');
        },
      ).document.clips[0]!;
      expect(simulated.durationFrames).toBe(
        String(
          editorFrame(b, segTb, { num: 30, den: 1 }) - editorFrame(a, segTb, { num: 30, den: 1 }),
        ),
      );
    },
  );
  it('compares physical ranges and keeps M07 endpoint anchoring, not duration-floor rounding', () => {
    const h = crossClockProducer(
      { num: 1, den: 90000 },
      { num: 1, den: 60 },
      '135000',
      '90',
      '134999',
      '135000',
      '45',
    );
    expect(h.instance.produce(h.request).kind).toBe('proposal'); // ceil(89/2)-ceil(0)=45, while floor(89/2)=44.
    h.request.targetSnapshot.document.clips[0]!.sourceOutPTS = '92';
    h.request.targetSnapshot.documentDigest = editorSha256(h.request.targetSnapshot.document);
    expect(h.instance.produce(h.request)).toEqual({
      kind: 'needs_review',
      reasons: ['QC_TARGET_UNSUPPORTED'],
    });
  });
});

describe('WS-M08-RM crop geometry and rational serialization', () => {
  it('keeps degenerate crop geometry unavailable and requires full-window black evidence', () => {
    for (const text of ['crop=-318:-238:320:240', 'crop=0:0:0:0']) {
      expect(parseCropdetectOutput(text, 320, 240, tb, '30')).toEqual({
        cropBox: null,
        findings: [],
        degenerate: true,
      });
    }
    expect(parseCropdetectOutput('', 320, 240, tb, '30').degenerate).toBe(false);
    const probe = { streams: [{ kind: 'video' }] } as Parameters<typeof hasQCRequiredSummaries>[1];
    const r = report();
    r.coverage.clipRange = { ...range, outPTS: '15' };
    expect(hasQCRequiredSummaries(r, probe)).toBe(false);
    r.findings[0]!.metrics.cropGeometryUnavailable = true;
    expect(hasQCRequiredSummaries(r, probe)).toBe(true);
    r.coverage.clipRange.outPTS = '16';
    expect(hasQCRequiredSummaries(r, probe)).toBe(false);
    expect(
      hasQCRequiredSummaries({ ...r, cropBox: { width: 320, height: 240, x: 0, y: 0 } }, probe),
    ).toBe(true);
    expect(
      hasQCRequiredSummaries({ ...r, cropBox: { width: 0, height: 0, x: 0, y: 0 } }, probe),
    ).toBe(false);
  });
  it.each([
    { num: 1, den: 30 },
    { num: 1, den: 15360 },
  ])('accepts rounded serialization but never an adjacent frame on %j', (clock) => {
    const tick = BigInt(clock.den / 30);
    for (const text of ['0.0333333', '0.033333', '3.33333e-2']) {
      expect(matchesSerializedTick(text, tick, clock)).toBe(true);
      expect(matchesSerializedTick(text, 0n, clock)).toBe(false);
      expect(matchesSerializedTick(text, tick * 2n, clock)).toBe(false);
    }
    expect(matchesSerializedTick('-0.0333333', tick, clock)).toBe(false);
    expect(matchesSerializedTick('bad', tick, clock)).toBe(false);
    expect(matchesSerializedTick('100.0001', BigInt(clock.den) * 100n, clock)).toBe(true);
    expect(matchesSerializedTick('100.001', BigInt(clock.den) * 100n, clock)).toBe(false);
  });
});
