import { describe, expect, it } from 'vitest';
import {
  directorRepairBriefV1Schema,
  humanSegmentObservationV1Schema,
  segmentCandidateV1Schema,
  segmentSelectionDecisionV1Schema,
  segmentSelectionProfileV1Schema,
  segmentShotInputV1Schema,
  SegmentIntelligenceError,
  siToken,
  takeComparisonV1Schema,
} from '../../packages/contracts/src/segment-intelligence';
import type { EditorLibraryShotView } from '../../packages/contracts/src/studio-editor';
import {
  normalizeQCFaultRangeToMicroseconds,
  computeQCPass0ReportDigest,
} from '../../packages/domain/src/cinematic-qc';
import { editorFrame } from '../../packages/domain/src/editor';
import { canonicalEditorJson } from '../../packages/domain/src/editor-canonical';
import {
  buildSegmentCandidates,
  buildSegmentRange,
  buildSelectionProfile,
  shotInputFromLibraryView,
  siConvertTicks,
  siFrameOf,
  validateSelectionProfile,
} from '../../packages/domain/src/segment-candidates';
import {
  makeIntent,
  makeObservation,
  makeQC,
  makeSegment,
  makeSemanticEnvelope,
  makeShot,
  makeTake,
  sha,
  ticks,
  TB,
} from '../fixtures/m09d/builders';
import { scenario } from '../fixtures/m09d/scenario';

const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (error) {
    return error instanceof SegmentIntelligenceError ? error.code : String(error);
  }
  return 'NO_ERROR';
};
const US = { num: 1, den: 1_000_000 };

describe('contracts (acceptance 1)', () => {
  it('every schema is strict and tokens are closed', () => {
    const s = scenario();
    const run = buildSegmentCandidates({
      intent: s.intent,
      shot: s.shot,
      profile: s.profile,
      qc: s.qc,
    });
    const candidate = run.candidates[0]!;
    expect(segmentCandidateV1Schema.safeParse({ ...candidate, note: 'x' }).success).toBe(false);
    expect(segmentSelectionProfileV1Schema.safeParse({ ...s.profile, extra: 1 }).success).toBe(
      false,
    );
    expect(segmentShotInputV1Schema.safeParse({ ...s.shot, extra: 1 }).success).toBe(false);
    const obs = makeObservation(s.A, s.intent, {
      from: 0,
      to: 6,
      axis: 'action',
      verdict: 'SUPPORTED',
    });
    expect(humanSegmentObservationV1Schema.safeParse(obs).success).toBe(true);
    expect(humanSegmentObservationV1Schema.safeParse({ ...obs, note: 'looks fine' }).success).toBe(
      false,
    );
    for (const schema of [
      takeComparisonV1Schema,
      segmentSelectionDecisionV1Schema,
      directorRepairBriefV1Schema,
    ])
      expect(schema.safeParse({}).success).toBe(false);
    for (const bad of ['Has Space', 'UPPER', 'a', 'x/y', 'semi;colon', 'a'.repeat(65)])
      expect(siToken.safeParse(bad).success).toBe(false);
    expect(siToken.safeParse('window_anchor_head').success).toBe(true);
  });
  it('the profile caps the regeneration brief limit at the PO value and pins the criteria order', () => {
    expect(code(() => buildSelectionProfile({ regenerationBriefLimit: 3 }))).toBe(
      'PROFILE_INVALID',
    );
    const p = buildSelectionProfile();
    expect(p.criteriaOrder).toEqual(['C1', 'C2', 'C3', 'C4', 'C5', 'C6', 'C7']);
    expect(p.regenerationBriefLimit).toBe(2);
    expect(p.windowAnchor).toBe('head');
    expect(
      code(() =>
        validateSelectionProfile({
          ...p,
          criteriaOrder: ['C1', 'C2', 'C3', 'C4', 'C6', 'C5', 'C7'],
        }),
      ),
    ).toBe('PROFILE_INVALID');
    expect(code(() => validateSelectionProfile({ ...p, handleFrames: 3 }))).toBe('DIGEST_MISMATCH');
  });
});

describe('directed rounding and timebases (acceptance 3, PO Q-D11)', () => {
  it('agrees with M08 normalizeQCFaultRangeToMicroseconds (floor start, ceil end) on shared cases', () => {
    const timebases = [
      TB,
      { num: 1, den: 90000 },
      { num: 1, den: 30 },
      { num: 1001, den: 30000 },
      { num: 1, den: 48000 },
      { num: 3, den: 7 },
    ];
    const values = ['0', '1', '7', '640', '3749', '111360', '9007199254740993', '123456789012345'];
    for (const tb of timebases)
      for (const a of values)
        for (const b of values) {
          if (BigInt(b) <= BigInt(a)) continue;
          let m08: { inPTS: string; outPTS: string } | null;
          try {
            m08 = normalizeQCFaultRangeToMicroseconds({ inPTS: a, outPTS: b }, tb);
          } catch {
            m08 = null; // M08 refuses a range that collapses in µs; M09D's arithmetic is unchanged
          }
          let local: { inPTS: string; outPTS: string } | null = null;
          try {
            local = {
              inPTS: String(siConvertTicks(a, tb, US, 'floor')),
              outPTS: String(siConvertTicks(b, tb, US, 'ceil')),
            };
          } catch (error) {
            // Both refuse an overflowing conversion (M08: QC_TIME_OVERFLOW).
            expect((error as SegmentIntelligenceError).code).toBe('TIMEBASE_INVALID');
            expect(m08).toBeNull();
          }
          if (m08) expect(local).toEqual(m08);
        }
  });
  it('agrees with M07 editorFrame (ceil) and refuses unsafe timebases and ticks by name', () => {
    const fpsList = [
      { num: 24, den: 1 },
      { num: 30, den: 1 },
      { num: 30000, den: 1001 },
      { num: 60, den: 1 },
    ];
    for (const tb of [TB, { num: 1, den: 90000 }, { num: 1, den: 30 }, { num: 1001, den: 30000 }])
      for (const fps of fpsList)
        for (const pts of ['0', '1', '639', '640', '641', '3750', '90001', '107520'])
          expect(siFrameOf(pts, tb, fps, 'ceil')).toBe(editorFrame(pts, tb, fps));
    expect(code(() => siConvertTicks('1', { num: 0, den: 1 }, US, 'floor'))).toBe(
      'TIMEBASE_INVALID',
    );
    expect(code(() => siConvertTicks('1', { num: 2 ** 53, den: 1 }, US, 'floor'))).toBe(
      'TIMEBASE_INVALID',
    );
    expect(code(() => siConvertTicks('-1', TB, US, 'floor'))).toBe('TIMEBASE_INVALID');
    expect(code(() => siConvertTicks('1.5', TB, US, 'floor'))).toBe('TIMEBASE_INVALID');
    expect(code(() => siConvertTicks('9223372036854775808', TB, US, 'floor'))).toBe(
      'TIMEBASE_INVALID',
    );
  });
  it('keeps native PTS for 1/15360, 1/90000 and 1/30 and derives an inward µs view', () => {
    const intent = makeIntent({ seconds: 4 });
    const profile = buildSelectionProfile();
    for (const tb of [TB, { num: 1, den: 90000 }, { num: 1, den: 30 }]) {
      const take = makeTake({ name: `tb${tb.den}`, seconds: 6, tb });
      // black 0.5–1.01 s: the defect starts and ends inside output frames at 24 fps
      const qc = makeQC(take, intent, {
        black: 'black_start:0.5 black_end:1.01 black_duration:0.51',
      });
      const { candidates } = buildSegmentCandidates({
        intent,
        shot: makeShot([take]),
        profile,
        qc: [qc],
      });
      expect(candidates.map((c) => c.range.timebase)).toEqual([tb, tb]);
      for (const c of candidates) {
        expect(c.range.microseconds.inPTS).toBe(
          String(siConvertTicks(c.range.inPTS, tb, US, 'ceil')),
        );
        expect(c.range.microseconds.outPTS).toBe(
          String(siConvertTicks(c.range.outPTS, tb, US, 'floor')),
        );
        expect(c.range.outputFrames).toBe(
          String(
            editorFrame(c.range.outPTS, tb, { num: 24, den: 1 }) -
              editorFrame(c.range.inPTS, tb, { num: 24, den: 1 }),
          ),
        );
      }
      // Head [0, 0.5 s) = 12 frames; tail starts at the first whole frame after 1.01 s (frame 25).
      expect(candidates[0]!.range.outputFrames).toBe('12');
      expect(candidates[1]!.range.outputFrames).toBe(String(144 - 25));
    }
  });
  it('buildSegmentRange refuses an empty range', () => {
    expect(code(() => buildSegmentRange('s', 5n, 5n, TB, { num: 24, den: 1 }))).toBe(
      'TIMEBASE_INVALID',
    );
  });
});

describe('evidence binding (acceptance 4)', () => {
  const run = (mutate: (s: ReturnType<typeof scenario>) => void) => {
    const s = scenario();
    mutate(s);
    return buildSegmentCandidates({
      intent: s.intent,
      shot: s.shot,
      profile: s.profile,
      qc: s.qc,
    }).candidates.filter((c) => c.assetId === s.A.assetId);
  };
  it.each([
    ['qc_missing', (s: ReturnType<typeof scenario>) => s.qc.splice(0, 1)],
    [
      'qc_intent_mismatch',
      (s: ReturnType<typeof scenario>) => {
        s.qc[0] = makeQC(s.A, s.intent, { intent: makeIntent({ seconds: 5 }) });
      },
    ],
    [
      'qc_asset_mismatch',
      (s: ReturnType<typeof scenario>) => {
        s.shot.takes[0] = { ...s.shot.takes[0]!, probeDigest: sha('other_probe') };
      },
    ],
    [
      'qc_invalid',
      (s: ReturnType<typeof scenario>) => {
        s.qc[0] = {
          ...s.qc[0]!,
          report: { ...s.qc[0]!.report, technicalOutcome: 'TECHNICAL_PASS' },
        };
      },
    ],
    [
      'qc_invalid',
      (s: ReturnType<typeof scenario>) => {
        const envelope = { ...s.qc[0]!.envelope, authorizesAutoPromotionOrRepair: true };
        s.qc[0] = { ...s.qc[0]!, envelope: envelope as never };
      },
    ],
    [
      'qc_evidence_missing',
      (s: ReturnType<typeof scenario>) => {
        s.qc[0] = { ...s.qc[0]!, evidence: [] };
      },
    ],
    [
      'qc_timebase_mismatch',
      (s: ReturnType<typeof scenario>) => {
        s.shot.takes[0] = {
          ...s.shot.takes[0]!,
          video: { endPTS: '720000', timebase: { num: 1, den: 90000 } },
        };
      },
    ],
  ])('a %s bundle gives NO_EVIDENCE with that reason, never CLEAN', (reason, mutate) => {
    const candidates = run(mutate);
    expect(candidates.length).toBeGreaterThan(0);
    for (const c of candidates) {
      expect(c.technical.status).toBe('NO_EVIDENCE');
      expect(c.technical.reasons).toEqual([reason]);
      expect(c.technical.coverageRatio).toBe(0);
      expect(c.technical.excludedFindingIds).toEqual([]);
    }
  });
  it('re-validates the report digest with M08 validators (a re-signed tamper is still refused)', () => {
    const candidates = run((s) => {
      const body = { ...s.qc[0]!.report, findings: [] };
      s.qc[0] = {
        ...s.qc[0]!,
        report: { ...body, reportDigest: computeQCPass0ReportDigest(body) },
      };
    });
    expect(candidates[0]!.technical.reasons).toEqual(['qc_invalid']);
  });
  it('two bundles for one source are ambiguous', () => {
    const s = scenario();
    expect(
      code(() =>
        buildSegmentCandidates({
          intent: s.intent,
          shot: s.shot,
          profile: s.profile,
          qc: [...s.qc, s.qc[0]!],
        }),
      ),
    ).toBe('QC_AMBIGUOUS');
  });
});

describe('coverage and exclusions (acceptance 5, 6)', () => {
  const intent = makeIntent({ seconds: 2 });
  const profile = buildSelectionProfile();
  it('overlap with coverage.unknown is UNINSPECTED with the ratio and unknown µs reported', () => {
    const take = makeTake({ name: 'cov', seconds: 8 });
    const qc = makeQC(take, intent, { inspectedUntil: 6 });
    const [c] = buildSegmentCandidates({
      intent,
      shot: makeShot([take]),
      profile,
      qc: [qc],
    }).candidates;
    expect(c!.technical.status).toBe('UNINSPECTED');
    expect(c!.technical.reasons).toEqual(['coverage_incomplete']);
    expect(c!.technical.coverageRatio).toBeCloseTo(0.75, 9);
    expect(c!.technical.unknownMicroseconds).toBe('2000000');
  });
  it('head, interior and tail defects split the take; outward widening taints whole frames', () => {
    const take = makeTake({ name: 'split', seconds: 10, tb: { num: 1, den: 90000 } });
    const qc = makeQC(take, intent, {
      black: 'black_start:0 black_end:0.5 black_duration:0.5',
      freeze: 'lavfi.freezedetect.freeze_start: 4.01\nlavfi.freezedetect.freeze_end: 5.02',
      silence: 'silence_start: 9.5\nsilence_end: 10',
      extra: [
        {
          kind: 'pts_discontinuity',
          detector: 'ebur128',
          inPTS: '630000',
          outPTS: '630001',
          severity: 'WARN',
          metrics: {},
        },
        {
          kind: 'black_segment',
          detector: 'blackdetect',
          inPTS: '180000',
          outPTS: '270000',
          severity: 'INFO',
          metrics: {},
        },
      ],
    });
    const { candidates } = buildSegmentCandidates({
      intent,
      shot: makeShot([take]),
      profile,
      qc: [qc],
    });
    // 3750 ticks per frame: freeze 4.01 s (frame 96.24) widens down to frame 96 = 360000; 5.02 s up to frame 121 = 453750.
    expect(candidates.map((c) => [c.range.inPTS, c.range.outPTS])).toEqual([
      ['45000', '360000'],
      ['453750', '630000'],
      ['633750', '855000'],
    ]);
    expect(candidates[0]!.technical.excludedFindingIds).toHaveLength(4);
    expect(candidates[0]!.defects).toEqual([
      'black_segment',
      'freeze_segment',
      'pts_discontinuity',
      'silence_segment',
    ]);
  });
  it('silence does not exclude under silent_visual_only; whole-clip kinds are risks, not ranges', () => {
    const silent = makeIntent({ seconds: 2, audio: 'silent_visual_only' });
    const take = makeTake({ name: 'quiet', seconds: 6 });
    const qc = makeQC(take, silent, {
      silence: 'silence_start: 1\nsilence_end: 3',
      extra: [
        {
          kind: 'crop_letterbox_mismatch',
          detector: 'cropdetect',
          inPTS: '0',
          outPTS: '92160',
          severity: 'WARN',
          metrics: {},
        },
      ],
    });
    const { candidates } = buildSegmentCandidates({
      intent: silent,
      shot: makeShot([take]),
      profile,
      qc: [qc],
    });
    expect(candidates).toHaveLength(1);
    expect(candidates[0]!.range.outPTS).toBe('92160');
    expect(candidates[0]!.risks).toEqual(['crop_letterbox_risk']);
    expect(candidates[0]!.riskEvidence[0]).toMatchObject({ kind: 'qc_pass0' });
  });
  it('unavailable takes and takes without a verified span yield no candidate, with a reason', () => {
    const gone = makeTake({ name: 'gone', seconds: 6, available: false });
    const blind = { ...makeTake({ name: 'blind', seconds: 6 }), video: null };
    const result = buildSegmentCandidates({
      intent,
      shot: makeShot([gone, blind]),
      profile,
      qc: [],
    });
    expect(result.candidates).toEqual([]);
    const coarse = makeTake({ name: 'coarse', seconds: 6, tb: { num: 1, den: 10 } });
    const result2 = buildSegmentCandidates({ intent, shot: makeShot([coarse]), profile, qc: [] });
    expect(result2.excludedTakes).toEqual([
      { assetId: 'ast_coarse', reason: 'timebase_coarser_than_fps' },
    ]);
    expect(result.excludedTakes).toEqual([
      { assetId: 'ast_blind', reason: 'video_span_unverified' },
      { assetId: 'ast_gone', reason: 'take_unavailable' },
    ]);
  });
  it('a take entirely defective has no candidate and is named no_usable_frame', () => {
    const take = makeTake({ name: 'black', seconds: 2 });
    const qc = makeQC(take, intent, { black: 'black_start:0 black_end:2 black_duration:2' });
    const result = buildSegmentCandidates({ intent, shot: makeShot([take]), profile, qc: [qc] });
    expect(result.excludedTakes).toEqual([{ assetId: 'ast_black', reason: 'no_usable_frame' }]);
  });
  it('records the containing segment (smallest) when one exists', () => {
    const s = scenario();
    const shot = makeShot(
      [s.A],
      [
        makeSegment(s.A, 'seg_big'),
        makeSegment(s.A, 'seg_tight', 0, 7.25),
        makeSegment(s.A, 'seg_short', 0, 5),
      ],
    );
    const [c] = buildSegmentCandidates({
      intent: s.intent,
      shot,
      profile: s.profile,
      qc: [s.qc[0]!],
    }).candidates;
    expect(c!.containingSegment).toEqual({ segmentId: 'seg_tight', segmentRevision: 1 });
  });
});

describe('axes from evidence only (acceptance 8, PO Q-D1, Q-D2)', () => {
  const base = () => {
    const s = scenario();
    return { s, input: { intent: s.intent, shot: s.shot, profile: s.profile, qc: s.qc } };
  };
  const axesOf = (result: ReturnType<typeof buildSegmentCandidates>, assetId: string) =>
    result.candidates.find((c) => c.assetId === assetId)!;
  it('every axis starts UNCERTAIN; a Pass 0 (ffmpeg) envelope and an M09B risk never move one', () => {
    const { s, input } = base();
    const result = buildSegmentCandidates({
      ...input,
      semanticEnvelopes: s.qc.map((b) => b.envelope),
      materialRisks: s.materialRisks,
    });
    for (const c of result.candidates)
      expect(Object.values(c.axes)).toEqual(['UNCERTAIN', 'UNCERTAIN', 'UNCERTAIN', 'UNCERTAIN']);
    expect(axesOf(result, s.B.assetId).risks).toContain('continuity_input_risk');
  });
  it('a covering human observation supports an axis; a partial one does not; an overlapping contradiction wins', () => {
    const { s, input } = base();
    const result = buildSegmentCandidates({
      ...input,
      observations: [
        makeObservation(s.A, s.intent, { from: 0, to: 7.25, axis: 'action', verdict: 'SUPPORTED' }),
        makeObservation(s.C, s.intent, { from: 0, to: 3, axis: 'action', verdict: 'SUPPORTED' }),
        makeObservation(s.B, s.intent, {
          from: 5,
          to: 6,
          axis: 'continuity',
          verdict: 'CONTRADICTED',
        }),
        makeObservation(s.B, s.intent, {
          from: 0,
          to: 6,
          axis: 'continuity',
          verdict: 'SUPPORTED',
          id: 'obs_b_support',
        }),
      ],
    });
    expect(axesOf(result, s.A.assetId).axes.action).toBe('SUPPORTED');
    expect(axesOf(result, s.A.assetId).axisEvidence.action[0]).toMatchObject({
      kind: 'human_observation',
    });
    expect(axesOf(result, s.C.assetId).axes.action).toBe('UNCERTAIN');
    expect(axesOf(result, s.B.assetId).axes.continuity).toBe('CONTRADICTED');
    expect(axesOf(result, s.B.assetId).defects).toContain('contradicted_continuity');
  });
  it('Gate 2-shaped fixture envelopes: CINEMATIC_PASS supports all axes; a mapped defect contradicts its axis', () => {
    const { s, input } = base();
    const result = buildSegmentCandidates({
      ...input,
      semanticEnvelopes: [
        makeSemanticEnvelope(s.A, s.intent, {
          verdict: 'CINEMATIC_PASS',
          evaluator: 'human_override_v1',
        }),
        makeSemanticEnvelope(s.C, s.intent, {
          verdict: 'REPAIRABLE_FAIL',
          defects: ['action_mismatch', 'unknown_code'],
        }),
        makeSemanticEnvelope(s.B, s.intent, {
          verdict: 'HARD_FAIL',
          defects: ['continuity_break'],
          independent: false,
        }),
      ],
    });
    expect(Object.values(axesOf(result, s.A.assetId).axes)).toEqual([
      'SUPPORTED',
      'SUPPORTED',
      'SUPPORTED',
      'SUPPORTED',
    ]);
    expect(axesOf(result, s.C.assetId).axes).toEqual({
      action: 'CONTRADICTED',
      continuity: 'UNCERTAIN',
      camera: 'UNCERTAIN',
      motion: 'UNCERTAIN',
    });
    expect(axesOf(result, s.C.assetId).defects).toContain('action_mismatch');
    // A VLM that is not independent from the generator moves nothing.
    expect(Object.values(axesOf(result, s.B.assetId).axes)).toEqual([
      'UNCERTAIN',
      'UNCERTAIN',
      'UNCERTAIN',
      'UNCERTAIN',
    ]);
  });
  it('heuristic evaluators never move an axis; envelopes for another intent are ignored', () => {
    const { s, input } = base();
    const other = makeIntent({ seconds: 5 });
    const result = buildSegmentCandidates({
      ...input,
      semanticEnvelopes: [
        makeSemanticEnvelope(s.A, s.intent, {
          verdict: 'HARD_FAIL',
          defects: ['action_mismatch'],
          evaluator: 'heuristic_v1',
        }),
        makeSemanticEnvelope(s.C, other, { verdict: 'HARD_FAIL', defects: ['action_mismatch'] }),
      ],
    });
    for (const c of result.candidates) expect(c.axes.action).toBe('UNCERTAIN');
  });
  it('refuses invalid observations and envelopes by name', () => {
    const { s, input } = base();
    const obs = makeObservation(s.A, s.intent, {
      from: 0,
      to: 2,
      axis: 'action',
      verdict: 'SUPPORTED',
    });
    expect(
      code(() => buildSegmentCandidates({ ...input, observations: [{ ...obs, axis: 'camera' }] })),
    ).toBe('OBSERVATION_INVALID');
    const otherIntent = makeObservation(s.A, makeIntent({ seconds: 5 }), {
      from: 0,
      to: 2,
      axis: 'action',
      verdict: 'SUPPORTED',
    });
    expect(code(() => buildSegmentCandidates({ ...input, observations: [otherIntent] }))).toBe(
      'OBSERVATION_INVALID',
    );
    const wrongClock = makeObservation(
      makeTake({ name: 'a', seconds: 8, tb: { num: 1, den: 90000 } }),
      s.intent,
      {
        from: 0,
        to: 2,
        axis: 'action',
        verdict: 'SUPPORTED',
      },
    );
    expect(code(() => buildSegmentCandidates({ ...input, observations: [wrongClock] }))).toBe(
      'OBSERVATION_INVALID',
    );
    const env = makeSemanticEnvelope(s.A, s.intent, { verdict: 'CINEMATIC_PASS' });
    expect(
      code(() =>
        buildSegmentCandidates({
          ...input,
          semanticEnvelopes: [{ ...env, authorizesAutoPromotionOrRepair: true } as never],
        }),
      ),
    ).toBe('ENVELOPE_INVALID');
    expect(
      code(() => buildSegmentCandidates({ ...input, intent: { ...s.intent, fps: 23 } as never })),
    ).toBe('INTENT_INVALID');
  });
});

describe('determinism and detachment (acceptance 2)', () => {
  it('identical inputs give identical candidates and inputs are not mutated', () => {
    const s = scenario();
    const input = {
      intent: s.intent,
      shot: s.shot,
      profile: s.profile,
      qc: s.qc,
      materialRisks: s.materialRisks,
    };
    const before = canonicalEditorJson(input);
    const one = buildSegmentCandidates(input);
    const two = buildSegmentCandidates(input);
    expect(canonicalEditorJson(one)).toBe(canonicalEditorJson(two));
    expect(canonicalEditorJson(input)).toBe(before);
    expect(new Set(one.candidates.map((c) => c.candidateId)).size).toBe(one.candidates.length);
  });
});

describe('library view adapter', () => {
  it('reduces an EditorLibraryShotView, prefers the ffprobe probe and needs the probe digest map', () => {
    const view: EditorLibraryShotView = {
      key: 'shot_1',
      shotId: 'shot_1',
      shotOrder: 1,
      isPrimary: false,
      archived: false,
      targetSeconds: 6,
      owner: null,
      choice: { assetId: 'ast_a', revision: 2 },
      takes: [
        {
          assetId: 'ast_a',
          sha256: sha('a'),
          mimeType: 'video/mp4',
          jobId: 'job',
          jobCreatedAt: '2026-11-01T09:00:00.000Z',
          candidateOrdinal: 0,
          available: true,
          unavailableReason: null,
          source: {
            sourceId: 'src_a',
            probes: [
              {
                profileDigest: sha('p1'),
                evidence: 'ffprobe',
                status: 'supported',
                unsupportedReason: null,
                video: {
                  endPTS: ticks(8),
                  timebase: TB,
                  frameCount: 192,
                  fps: { num: 24, den: 1 },
                },
              },
              {
                profileDigest: sha('p2'),
                evidence: 'trusted_fixture',
                status: 'supported',
                unsupportedReason: null,
                video: { endPTS: '1', timebase: TB, frameCount: 1, fps: null },
              },
            ],
          },
        },
      ],
      segments: [
        {
          segmentId: 'seg_a',
          revision: 1,
          archived: false,
          sourceId: 'src_a',
          assetId: 'ast_a',
          probeProfileDigest: sha('p1'),
          sha256: sha('a'),
          inPTS: '0',
          outPTS: ticks(8),
          timebase: TB,
          streams: [0],
          createdAt: '2026-11-01T09:00:00.000Z',
          updatedAt: '2026-11-01T09:00:00.000Z',
        },
      ],
      assemblies: [],
    };
    const shot = shotInputFromLibraryView(view, { src_a: sha('probe_a') });
    expect(shot.takes[0]).toMatchObject({
      probeDigest: sha('probe_a'),
      video: { endPTS: ticks(8) },
    });
    expect(shot.choiceAssetId).toBe('ast_a');
    expect(shot.hasActiveAssembly).toBe(false);
    expect(shotInputFromLibraryView(view, {}).takes[0]!.probeDigest).toBeNull();
  });
});
