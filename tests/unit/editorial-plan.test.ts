import { describe, expect, it } from 'vitest';
import {
  editorialPlan,
  type EditorialPlanServiceInput,
} from '../../packages/application/src/editorial-plan-service';
import { EditorialPlanError } from '../../packages/contracts/src/editorial-plan';
import {
  SegmentIntelligenceError,
  type DirectorRepairBriefV1,
  type SegmentSelectionDecisionV1,
} from '../../packages/contracts/src/segment-intelligence';
import type { EditProposalV1 } from '../../packages/contracts/src/studio-editor';
import { TechnicalTrimProposalProducer } from '../../packages/domain/src/cinematic-qc';
import {
  decideSegmentSelection,
  planRepairBrief,
} from '../../packages/domain/src/director-decision';
import { canonicalEditorJson, editorSha256 } from '../../packages/domain/src/editor-canonical';
import { simulateEditorCommands } from '../../packages/domain/src/editor-commands';
import { validateEditProposal } from '../../packages/domain/src/editor-proposals';
import {
  buildEditorialPlan,
  validateEditorialPlan,
} from '../../packages/domain/src/editorial-plan';
import {
  buildSegmentCandidates,
  buildSelectionProfile,
  siFrameContaining,
} from '../../packages/domain/src/segment-candidates';
import { compareTakes } from '../../packages/domain/src/take-comparison';
import {
  CREATED_AT,
  makeAnchor,
  makeBeat,
  makeIntent,
  makeObservation,
  makeQC,
  makeSegment,
  makeSemanticEnvelope,
  makeShot,
  makeTake,
  makeTarget,
  OMNI_DURATIONS,
  withLinkedAudio,
  type Take,
} from '../fixtures/m09d/builders';
import { scenario } from '../fixtures/m09d/scenario';
import { makeAudioObservation, makeGraftDonor } from '../fixtures/m09d/s3-handover';

type S = ReturnType<typeof scenario>;
const errorCode = (fn: () => unknown) => {
  try {
    fn();
  } catch (error) {
    if (error instanceof SegmentIntelligenceError || error instanceof EditorialPlanError)
      return error.code;
    return String(error);
  }
  return 'NO_ERROR';
};
function baseInput(
  s: S,
  extra: Partial<EditorialPlanServiceInput> = {},
): EditorialPlanServiceInput {
  return {
    intent: s.intent,
    shot: s.shot,
    profile: s.profile,
    qc: s.qc,
    materialRisks: s.materialRisks,
    createdAt: CREATED_AT,
    ...extra,
  };
}
const run = (s: S, extra: Partial<EditorialPlanServiceInput> = {}) =>
  editorialPlan(baseInput(s, extra));
/** Explicit domain-only fixture opt-in; never passed through an application service. */
function domainFixturePlan(s: S, extra: Partial<EditorialPlanServiceInput> = {}, allow = true) {
  const input = baseInput(s, extra);
  const baseline = editorialPlan({
    ...input,
    placement: {},
    audioObservations: [],
    graftDonors: [],
  });
  const decision = decideSegmentSelection({
    ...input,
    comparison: baseline.comparison,
    allowFixtureProvenance: allow,
  });
  const plan = buildEditorialPlan({
    ...input,
    comparison: baseline.comparison,
    decision,
    allowFixtureProvenance: allow,
  });
  return { decision, plan };
}
const targetOn = (s: S, segment: S['segA'], take: Take, extra: Array<[Take, S['segA']]> = []) =>
  makeTarget(segment, [{ take, segment }, ...extra.map(([t, g]) => ({ take: t, segment: g }))], {
    profileDigest: s.profile.profileDigest,
  });
const proposalOf = (d: { m07: SegmentSelectionDecisionV1['m07'] }) =>
  (d.m07 as { proposal: EditProposalV1 }).proposal;
/** The persistence rule for `apply_valid_technical` (as the Slice 1 director-decision test). */
const applyValidTechnicalWouldAccept = (p: EditProposalV1, basis: 'technical' | 'semantic') =>
  !(
    basis !== 'technical' ||
    p.assessments.some((a) => a.verdict === 'UNCERTAIN') ||
    p.uncertainty.categories.length ||
    p.uncertainty.missingEvidence.length
  );
function simulate(s: S, target: ReturnType<typeof makeTarget>, p: EditProposalV1) {
  const seg = (id: string, rev: number) =>
    s.shot.segments.find((x) => x.segmentId === id && x.revision === rev)!;
  return simulateEditorCommands(
    target.request.targetSnapshot.document,
    p.operations,
    (c) => seg(c.segmentId, c.segmentRevision).timebase,
    () => 'unused',
    (_c, id, rev) => seg(id, rev),
  ).document;
}
/** One 8 s take at `tb`, clean, for a 6 s / 24 fps intent. */
function single(tb: { num: number; den: number }): S {
  const s = scenario();
  const T = makeTake({ name: `t${String(tb.den)}`, seconds: 8, tb });
  const segT = makeSegment(T, `seg_t${String(tb.den)}`);
  return {
    ...s,
    A: T,
    segA: segT,
    qc: [makeQC(T, s.intent)],
    materialRisks: [],
    shot: makeShot([T], [segT]),
  };
}

describe('N1 — evidence-anchored window placement (acceptance 3, 5; KI-294)', () => {
  it.each([
    // [timebase, anchor tick, expected [in, out), why]
    [{ num: 1, den: 15360 }, '61540', ['15360', '107520'], 'mid-range, 640 ticks per frame'],
    [{ num: 1, den: 90000 }, '180001', ['0', '540000'], 'clamped to the head of the range'],
    [{ num: 1, den: 30 }, '230', ['60', '240'], 'clamped to the tail of the range'],
    [{ num: 1, den: 30 }, '101', ['11', '191'], 'non-integer 1.25 ticks per frame'],
  ] as const)(
    'at %o the anchor %s gives [%o) (%s), half-open and frame-aligned',
    (tb, pts, [inPTS, outPTS], why) => {
      expect(why).not.toBe('');
      const s = single(tb);
      const anchor = makeAnchor(s.A, s.intent, { pts, provenance: { kind: 'human' } });
      const { decision, candidates } = run(s, { placement: { anchors: [anchor] } });
      const w = decision.chosen!.window;
      expect([w.anchor, w.basis, w.range.inPTS, w.range.outPTS, w.range.outputFrames]).toEqual([
        'event',
        'evidence_anchor',
        inPTS,
        outPTS,
        '144',
      ]);
      expect(w.evidence).toEqual({
        anchorId: anchor.anchorId,
        anchorDigest: anchor.anchorDigest,
        anchorPTS: pts,
        provenance: 'human',
        beatIds: [],
      });
      // Half-open [in, out) containing the anchor, inside the usable range.
      const c = candidates[0]!;
      expect(BigInt(w.range.inPTS) <= BigInt(pts) && BigInt(pts) < BigInt(w.range.outPTS)).toBe(
        true,
      );
      expect(BigInt(c.range.inPTS) <= BigInt(w.range.inPTS)).toBe(true);
      expect(BigInt(w.range.outPTS) <= BigInt(c.range.outPTS)).toBe(true);
      // Centred where the range allows: the anchor frame sits at index 72 of 144 or the edge clamps.
      const fps = { num: 24, den: 1 };
      const offset = siFrameContaining(pts, tb, fps) - siFrameContaining(w.range.inPTS, tb, fps);
      expect(offset >= 0n && offset < 144n).toBe(true);
    },
  );
  it('the 1/30 case uses the containing frame (M07 first_frame_at_or_after), not the floor', () => {
    const fps = { num: 24, den: 1 };
    // Tick 101 starts frame 81 (floor(81 × 1.25) = 101), although 101 / 1.25 = 80.8.
    expect(siFrameContaining('101', { num: 1, den: 30 }, fps)).toBe(81n);
    expect(siFrameContaining('100', { num: 1, den: 30 }, fps)).toBe(80n);
    expect(siFrameContaining('61540', { num: 1, den: 15360 }, fps)).toBe(96n);
  });
  it('an anchor outside the usable range is ANCHOR_OUTSIDE_RANGE, never a silent head fallback', () => {
    const s = scenario();
    // A is clean on [0, 111360); 111360 is the exclusive end (half-open).
    for (const pts of ['111360', '115200'])
      expect(
        errorCode(() => run(s, { placement: { anchors: [makeAnchor(s.A, s.intent, { pts })] } })),
      ).toBe('ANCHOR_OUTSIDE_RANGE');
    // Beyond the take's span: refused when validated, whichever take wins.
    expect(
      errorCode(() =>
        run(s, { placement: { anchors: [makeAnchor(s.C, s.intent, { pts: '107520' })] } }),
      ),
    ).toBe('ANCHOR_OUTSIDE_RANGE');
    // Valid counterpart: the last tick of the range is inside, the window clamps to the tail.
    const w = run(s, { placement: { anchors: [makeAnchor(s.A, s.intent, { pts: '111359' })] } })
      .decision.chosen!.window;
    expect([w.basis, w.range.inPTS, w.range.outPTS]).toEqual([
      'evidence_anchor',
      '19200',
      '111360',
    ]);
  });
  it('an anchor never upgrades a technical status or an axis verdict; only the head token changes', () => {
    const s = scenario();
    const target = targetOn(s, s.segA, s.A);
    const plain = run(s, { target });
    // 5 s = frame 120 on A: centred start 48 clamps to the last start 30 of the clean [0, 111360).
    const anchored = run(s, {
      target,
      placement: { anchors: [makeAnchor(s.A, s.intent, { pts: '76800' })] },
    });
    expect(anchored.candidates).toEqual(plain.candidates);
    expect(anchored.comparison).toEqual(plain.comparison);
    expect(anchored.decision.outcome).toBe('TECHNICAL_PREFERENCE_REVIEW');
    expect(anchored.decision.uncertainty).toEqual({
      ...plain.decision.uncertainty,
      assumptions: ['technical_only', 'window_anchor_evidence', 'anchor_provenance_human'],
    });
    expect(plain.decision.uncertainty.assumptions).toEqual([
      'technical_only',
      'window_anchor_head',
    ]);
    const p = proposalOf(anchored.decision);
    expect(validateEditProposal(p, editorSha256)).toEqual(p);
    expect(p.operations).toEqual([
      {
        kind: 'trim',
        clipId: 'clip_shot',
        edge: 'in',
        sourceInPTS: '19200',
        sourceOutPTS: '122880',
        rippleTrackIds: ['track_v'],
      },
      {
        kind: 'trim',
        clipId: 'clip_shot',
        edge: 'out',
        sourceInPTS: '19200',
        sourceOutPTS: '111360',
        rippleTrackIds: ['track_v'],
      },
    ]);
    const clip = simulate(s, target, p).clips[0]!;
    expect([clip.sourceInPTS, clip.sourceOutPTS, clip.durationFrames]).toEqual([
      '19200',
      '111360',
      '144',
    ]);
    expect(p.assessments.map((a) => [a.verdict, a.basis, a.reasons])).toEqual([
      ['REJECT', 'technical', ['freeze_segment']],
      ['UNCERTAIN', 'technical', ['pass0_signal_only']],
    ]);
    expect(applyValidTechnicalWouldAccept(p, 'technical')).toBe(false);
  });
  it('no anchor on the chosen source keeps the Slice 1 head fallback and its uncertainty token', () => {
    const s = scenario();
    const onC = run(s, { placement: { anchors: [makeAnchor(s.C, s.intent, { pts: '15360' })] } });
    const w = onC.decision.chosen!.window;
    expect([onC.decision.chosen!.assetId, w.anchor, w.basis, w.evidence]).toEqual([
      s.A.assetId,
      'head',
      'deterministic_fallback',
      undefined,
    ]);
    expect(onC.decision.uncertainty.assumptions).toContain('window_anchor_head');
    // Without placement inputs the decision is byte-identical to Slice 1 (same id and digest).
    const slice1 = decideSegmentSelection({
      intent: s.intent,
      shot: s.shot,
      profile: s.profile,
      comparison: onC.comparison,
      qc: s.qc,
      createdAt: CREATED_AT,
    });
    expect(run(s).decision).toEqual(slice1);
    expect(run(s, { placement: { anchors: [], beats: [] } }).decision).toEqual(slice1);
  });
  it('refuses malformed, stale, unbound, ambiguous or non-independent anchors by name', () => {
    const s = scenario();
    const ok = makeAnchor(s.A, s.intent, { pts: '15360' });
    const place = (anchors: unknown[]) => () =>
      run(s, { placement: { anchors: anchors as never[] } });
    expect(errorCode(place([{ ...ok, pts: '15361' }]))).toBe('DIGEST_MISMATCH');
    expect(errorCode(place([{ ...ok, extra: 1 }]))).toBe('ANCHOR_INVALID');
    expect(errorCode(place([makeAnchor(s.A, makeIntent({ seconds: 5 }), { pts: '15360' })]))).toBe(
      'ANCHOR_INVALID',
    );
    expect(
      errorCode(
        place([
          makeAnchor(s.A, s.intent, {
            pts: '15360',
            provenance: { kind: 'vlm', independent: false },
          }),
        ]),
      ),
    ).toBe('ANCHOR_INVALID');
    expect(
      errorCode(place([ok, makeAnchor(s.A, s.intent, { pts: '30720', id: 'anc_second' })])),
    ).toBe('ANCHOR_INVALID');
    const stranger = makeTake({ name: 'stranger', seconds: 8 });
    expect(errorCode(place([makeAnchor(stranger, s.intent, { pts: '15360' })]))).toBe(
      'ANCHOR_INVALID',
    );
    const otherClock = makeAnchor(
      { ...s.A, video: { endPTS: '720000', timebase: { num: 1, den: 90000 } } },
      s.intent,
      { pts: '90000' },
    );
    expect(errorCode(place([otherClock]))).toBe('ANCHOR_INVALID');
    // Valid counterparts: an independent VLM anchor and a fixture anchor are accepted as such.
    for (const [provenance, token] of [
      [{ kind: 'vlm', independent: true }, 'anchor_provenance_vlm'],
      [{ kind: 'fixture' }, 'anchor_provenance_fixture'],
    ] as const) {
      const d = domainFixturePlan(s, {
        placement: { anchors: [makeAnchor(s.A, s.intent, { pts: '15360', provenance })] },
      }).decision;
      expect([d.chosen!.window.basis, d.uncertainty.assumptions]).toEqual([
        'evidence_anchor',
        ['technical_only', 'window_anchor_evidence', token],
      ]);
    }
  });
  it('keeps every evidenced required beat whole, moving the start the least from centre', () => {
    const s = scenario();
    // Anchor 1 s (frame 24); beat 6.5–7 s (frames 156–167): starts 24…24 keep both.
    const anchor = makeAnchor(s.A, s.intent, { pts: '15360' });
    const beat = makeBeat(s.A, s.intent, { inPTS: '99840', outPTS: '107520' });
    const w = run(s, { placement: { anchors: [anchor], beats: [beat] } }).decision.chosen!.window;
    expect([w.range.inPTS, w.range.outPTS, w.range.outputFrames, w.evidence?.beatIds]).toEqual([
      '15360',
      '107520',
      '144',
      [beat.beatId],
    ]);
    // Without the beat the anchor-centred window would clamp to the head and drop it.
    const free = run(s, { placement: { anchors: [anchor] } }).decision.chosen!.window;
    expect([free.range.inPTS, free.range.outPTS]).toEqual(['0', '92160']);
  });
  it('a beat no window can keep abstains as required_beat_uncoverable (named), never dropped', () => {
    const s = scenario();
    const anchor = makeAnchor(s.A, s.intent, { pts: '15360' });
    const cases = [
      // 6.5 s of beat in a 6 s window.
      { anchors: [anchor], beats: [makeBeat(s.A, s.intent, { inPTS: '7680', outPTS: '107520' })] },
      // A beat inside A's frozen ending lies outside the usable range.
      {
        anchors: [anchor],
        beats: [makeBeat(s.A, s.intent, { inPTS: '112000', outPTS: '115200' })],
      },
      // No anchor: the head fallback would drop a late beat.
      { beats: [makeBeat(s.A, s.intent, { inPTS: '99840', outPTS: '107520' })] },
    ];
    for (const placement of cases) {
      const { decision, brief, plan } = run(s, {
        placement,
        target: targetOn(s, s.segA, s.A),
        repair: { routeDurations: OMNI_DURATIONS },
      });
      expect([decision.outcome, decision.chosen, decision.m07]).toEqual([
        'NO_DECISION',
        null,
        { kind: 'none', reasons: ['required_beat_uncoverable'] },
      ]);
      expect([brief?.route, brief?.reasons, brief?.generation]).toEqual([
        'human_review',
        ['required_beat_uncoverable'],
        null,
      ]);
      expect([plan.status, plan.stopReasons, plan.requiredPersonDecisions]).toEqual([
        'NEEDS_HUMAN_REVIEW',
        ['REQUIRED_BEAT_UNCOVERABLE'],
        ['beat_coverage_review'],
      ]);
      expect(plan.candidates.preferred).toEqual([]);
    }
    // Valid counterpart: a beat inside the head window keeps the Slice 1 fallback.
    const kept = run(s, {
      placement: { beats: [makeBeat(s.A, s.intent, { inPTS: '15360', outPTS: '30720' })] },
    }).decision.chosen!.window;
    expect([kept.anchor, kept.basis, kept.range.outPTS]).toEqual([
      'head',
      'deterministic_fallback',
      '92160',
    ]);
  });
});

describe('N5 — linked video+audio targets (acceptance 6, 13; KI-295)', () => {
  it('an identical linked group is trimmed whole: one trim, M07 moves every member to the window', () => {
    const s = scenario();
    const target = withLinkedAudio(targetOn(s, s.segA, s.A));
    const { decision, plan } = run(s, { target });
    const p = proposalOf(decision);
    expect(validateEditProposal(p, editorSha256)).toEqual(p);
    expect(p.operations).toEqual([
      {
        kind: 'trim',
        clipId: 'clip_shot',
        edge: 'out',
        sourceInPTS: '0',
        sourceOutPTS: '92160',
        rippleTrackIds: ['track_a', 'track_v'],
      },
    ]);
    const after = simulate(s, target, p);
    const bounds = after.clips.map((c) => [
      c.id,
      c.segmentId,
      c.segmentRevision,
      c.sourceInPTS,
      c.sourceOutPTS,
      c.startFrame,
      c.durationFrames,
      c.linkedGroupId,
    ]);
    expect(bounds).toEqual([
      ['clip_shot', 'seg_a', 1, '0', '92160', '0', '144', 'lg_shot'],
      ['clip_shot_audio', 'seg_a', 1, '0', '92160', '0', '144', 'lg_shot'],
    ]);
    expect(after.linkedGroups).toEqual([
      { id: 'lg_shot', clipIds: ['clip_shot', 'clip_shot_audio'] },
    ]);
    expect(applyValidTechnicalWouldAccept(p, 'technical')).toBe(false);
    // P9: both producers support aligned linked AV; no obsolete parity label is emitted.
    const report = s.qc[0]!.report;
    const m08 = new TechnicalTrimProposalProducer({
      report,
      evidence: s.qc[0]!.evidence,
      clipId: 'clip_shot',
      segmentTimebase: s.A.video!.timebase,
      requiredDuration: { frames: '144', fps: { num: 24, den: 1 } },
      profileId: 'qc_profile',
      profileVersion: 1,
      createdAt: CREATED_AT,
    }).produce({ ...target.request, profileDigest: report.profileDigest });
    expect(m08.kind).toBe('proposal');
    expect(plan.namedDifferences).toEqual([]);
    expect(run(s, { target: targetOn(s, s.segA, s.A) }).plan.namedDifferences).toEqual([]);
  });
  it.each([
    ['source bounds', { sourceInPTS: '640' }, 'linked_group_diverges'],
    ['duration', { durationFrames: '150' }, 'linked_group_diverges'],
    ['position', { startFrame: '24' }, 'linked_group_diverges'],
    ['segment revision', { segmentRevision: 2 }, 'linked_group_diverges'],
  ] as const)('a member diverging in %s is refused by name (%s)', (_name, audio, reason) => {
    const s = scenario();
    const target = withLinkedAudio(targetOn(s, s.segA, s.A), audio);
    const { decision, plan } = run(s, { target });
    expect(decision.m07).toEqual({ kind: 'none', reasons: [reason] });
    expect(plan.namedDifferences).toEqual([]);
    expect([plan.status, plan.stopReasons, plan.requiredPersonDecisions]).toEqual([
      'NEEDS_HUMAN_REVIEW',
      ['M07_NOT_PROPOSED'],
      ['target_action'],
    ]);
  });
  it('a linked group can replaceTake; locked and unresolved groups still refuse', () => {
    const s = scenario();
    const onC = withLinkedAudio(targetOn(s, s.segC, s.C, [[s.A, s.segA]]));
    const chosen = run(s, { target: onC });
    expect(chosen.decision.m07.kind).toBe('proposal');
    expect(chosen.plan.namedDifferences).toEqual([]);
    const after = simulate(s, onC, proposalOf(chosen.decision));
    expect(after.clips.every((c) => c.segmentId === s.segA.segmentId)).toBe(true);
    // A locked member: the M07 simulation's own refusal, reported by code.
    const locked = withLinkedAudio(targetOn(s, s.segA, s.A), { locked: true });
    expect(run(s, { target: locked }).decision.m07).toEqual({
      kind: 'none',
      reasons: ['m07_simulation_refused', 'EDITOR_TRACK_LOCKED'],
    });
    // An unresolvable group refuses with the same named divergence as M08.
    const dangling = makeTarget(s.segA, [{ take: s.A, segment: s.segA }], {
      profileDigest: s.profile.profileDigest,
      clip: { linkedGroupId: 'link' },
    });
    expect(run(s, { target: dangling }).decision.m07).toEqual({
      kind: 'none',
      reasons: ['linked_group_diverges'],
    });
  });
});

describe('N6 — repeated contradictions after a brief that addressed no defect (acceptance 13; KI-297)', () => {
  const intent = makeIntent({ seconds: 6 });
  const profile = buildSelectionProfile();
  /** Two clean takes too short for 6 s: the first regeneration brief addresses no defect token. */
  function lineage() {
    const P = makeTake({ name: 'p', seconds: 4, createdAt: '2026-11-01T09:00:00.000Z' });
    const Q = makeTake({ name: 'q', seconds: 5, createdAt: '2026-11-01T09:05:00.000Z' });
    const shot = makeShot([P, Q], [makeSegment(P, 'seg_p'), makeSegment(Q, 'seg_q')]);
    return { P, Q, shot, qc: [makeQC(P, intent), makeQC(Q, intent)] };
  }
  function round(
    l: ReturnType<typeof lineage>,
    observations: ReturnType<typeof makeObservation>[],
    history: DirectorRepairBriefV1[],
  ) {
    const comparison = compareTakes({
      intent,
      shot: l.shot,
      profile,
      result: buildSegmentCandidates({ intent, shot: l.shot, profile, qc: l.qc, observations }),
    });
    const decision = decideSegmentSelection({
      intent,
      shot: l.shot,
      profile,
      comparison,
      qc: l.qc,
      createdAt: CREATED_AT,
    });
    return planRepairBrief({
      intent,
      shot: l.shot,
      profile,
      comparison,
      decision,
      envelopes: l.qc.map((b) => b.envelope),
      history,
      routeDurations: OMNI_DURATIONS,
    });
  }
  const contradict = (t: Take, axis: 'action' | 'camera') =>
    makeObservation(t, intent, {
      from: 0,
      to: 1,
      axis,
      verdict: 'CONTRADICTED',
      id: `obs_${t.assetId}_${axis}`,
    });
  function afterFirst() {
    const l = lineage();
    const first = round(l, [], []);
    expect([first.route, first.addressedDefects, first.attempt.ordinal]).toEqual([
      'new_generation_rule12',
      [],
      1,
    ]);
    const D = makeTake({ name: 'd', seconds: 8, createdAt: '2026-11-02T09:00:00.000Z' });
    l.shot.takes.push(D);
    l.shot.segments.push(makeSegment(D, 'seg_d'));
    l.qc.push(makeQC(D, intent));
    return { l, first, D };
  }
  it('the same axis contradicted on the new take and on another take ⇒ REPAIR_NOT_CONVERGING', () => {
    const { l, first, D } = afterFirst();
    const next = round(l, [contradict(D, 'action'), contradict(l.P, 'action')], [first]);
    expect([next.route, next.stopReason, next.generation]).toEqual([
      'human_review',
      'REPAIR_NOT_CONVERGING',
      null,
    ]);
  });
  it('valid counterparts: a single or a different-axis contradiction still allows brief 2 of 2', () => {
    for (const obs of [
      (x: ReturnType<typeof afterFirst>) => [contradict(x.D, 'action')],
      (x: ReturnType<typeof afterFirst>) => [
        contradict(x.D, 'action'),
        contradict(x.l.P, 'camera'),
      ],
    ]) {
      const x = afterFirst();
      const next = round(x.l, obs(x), [x.first]);
      expect([next.route, next.stopReason, next.attempt.ordinal]).toEqual([
        'new_generation_rule12',
        null,
        2,
      ]);
      expect(next.attempt.regenerationBriefLimit).toBe(2);
    }
  });
});

describe('N4 — the editorial plan envelope (acceptance 1, 2, 4, 5, 6, 11)', () => {
  it('§9.1: preferred / alternate / unrankable equal the Slice 1 order; one reviewable proposal', () => {
    const s = scenario();
    const target = targetOn(s, s.segA, s.A);
    const { plan, comparison, decision, brief } = run(s, {
      target,
      repair: { routeDurations: OMNI_DURATIONS },
    });
    const asset = (id: string) => comparison.candidates.find((c) => c.candidateId === id)!.assetId;
    expect(plan.candidates.preferred.map((e) => asset(e.candidateId))).toEqual([s.A.assetId]);
    expect(plan.candidates.alternate.map((e) => asset(e.candidateId))).toEqual([
      s.C.assetId,
      s.B.assetId,
    ]);
    expect(plan.candidates.unrankable).toEqual([]);
    expect(
      [...plan.candidates.preferred, ...plan.candidates.alternate].map((e) => e.candidateId),
    ).toEqual(comparison.ranking.map((r) => r.candidateId));
    for (const e of [...plan.candidates.preferred, ...plan.candidates.alternate]) {
      const r = comparison.ranking.find((x) => x.candidateId === e.candidateId)!;
      expect([e.eligible, e.reasons]).toEqual([r.eligible, r.reasons]);
    }
    expect([plan.decision, plan.repairBrief]).toEqual([decision, brief]);
    expect([
      plan.status,
      plan.requiredPersonDecisions,
      plan.stopReasons,
      plan.authorizesAutoApply,
      plan.authorizesRegeneration,
      plan.executionBoundary,
      plan.durationDeficit,
      plan.audio,
    ]).toEqual([
      'PROPOSAL_REVIEW',
      ['proposal_review'],
      [],
      false,
      false,
      'm09d_editorial_plan_only',
      null,
      [],
    ]);
    const p = proposalOf(plan.decision);
    expect(validateEditProposal(p, editorSha256)).toEqual(p);
    expect(simulate(s, target, p).clips[0]!.durationFrames).toBe('144');
    expect(applyValidTechnicalWouldAccept(p, 'technical')).toBe(false);
    expect(validateEditorialPlan(plan)).toEqual(plan);
  });
  it('stable digest: identical inputs ⇒ identical plan; the clock is not in the digest; inputs untouched', () => {
    const s = scenario();
    const input = baseInput(s, {
      target: targetOn(s, s.segA, s.A),
      placement: { anchors: [makeAnchor(s.A, s.intent, { pts: '76800' })] },
      repair: { routeDurations: OMNI_DURATIONS },
    });
    const before = canonicalEditorJson(input);
    const one = editorialPlan(input).plan;
    expect(editorialPlan(input).plan).toEqual(one);
    expect(canonicalEditorJson(input)).toBe(before);
    const later = editorialPlan({ ...input, createdAt: '2026-11-04T00:00:00.000Z' }).plan;
    expect([later.planId, later.planDigest]).toEqual([one.planId, one.planDigest]);
    expect(later.createdAt).not.toBe(one.createdAt);
    expect(later.decision.decisionDigest).not.toBe(one.decision.decisionDigest);
    // The digest moves with the content.
    const other = editorialPlan({
      ...input,
      placement: { anchors: [makeAnchor(s.A, s.intent, { pts: '61440' })] },
    }).plan;
    expect(other.planDigest).not.toBe(one.planDigest);
    // Tampering is refused by name; a forbidden literal never parses.
    expect(errorCode(() => validateEditorialPlan({ ...one, status: 'NO_DECISION' }))).toBe(
      'DIGEST_MISMATCH',
    );
    expect(errorCode(() => validateEditorialPlan({ ...one, authorizesAutoApply: true }))).toBe(
      'PLAN_INVALID',
    );
    expect(errorCode(() => validateEditorialPlan({ ...one, authorizesRegeneration: true }))).toBe(
      'PLAN_INVALID',
    );
  });
  it('stale or mismatched Slice 1 outputs are refused by their existing names', () => {
    const s = scenario();
    const target = targetOn(s, s.segA, s.A);
    const anchor = makeAnchor(s.A, s.intent, { pts: '76800' });
    const r = run(s, { target, repair: { routeDurations: OMNI_DURATIONS } });
    const plan = (extra: Partial<Parameters<typeof buildEditorialPlan>[0]>) => () =>
      buildEditorialPlan({
        intent: s.intent,
        shot: s.shot,
        profile: s.profile,
        comparison: r.comparison,
        decision: r.decision,
        brief: r.brief,
        target,
        createdAt: CREATED_AT,
        ...extra,
      });
    expect(errorCode(plan({}))).toBe('NO_ERROR');
    // Decision made for another target, or without the anchors now supplied.
    expect(errorCode(plan({ target: targetOn(s, s.segC, s.C, [[s.A, s.segA]]) }))).toBe(
      'DIGEST_MISMATCH',
    );
    expect(errorCode(plan({ placement: { anchors: [anchor] } }))).toBe('DIGEST_MISMATCH');
    // A brief of another decision; a comparison under another profile.
    const other = run(s, { repair: { routeDurations: OMNI_DURATIONS } });
    expect(errorCode(plan({ brief: other.brief }))).toBe('DIGEST_MISMATCH');
    expect(errorCode(plan({ profile: buildSelectionProfile({ handleFrames: 2 }) }))).toBe(
      'DIGEST_MISMATCH',
    );
    // Take identity: a shot whose A bytes changed since the comparison.
    const changed = structuredClone(s.shot);
    changed.takes[0]!.sha256 = editorSha256('other_bytes');
    expect(errorCode(plan({ shot: changed }))).toBe('DIGEST_MISMATCH');
    // Tampered Slice 1 outputs keep their Slice 1 names.
    expect(errorCode(plan({ decision: { ...r.decision, outcome: 'NO_DECISION' } }))).toBe(
      'INPUT_INVALID',
    );
    expect(
      errorCode(
        plan({
          comparison: { ...r.comparison, required: { ...r.comparison.required, frames: '1' } },
        }),
      ),
    ).toBe('DIGEST_MISMATCH');
    // Two Pass 0 bundles for one source stay QC_AMBIGUOUS.
    expect(errorCode(() => run(s, { qc: [...s.qc, s.qc[0]!] }))).toBe('QC_AMBIGUOUS');
  });
  it('NO_EVIDENCE and UNINSPECTED candidates are unrankable, never preferred', () => {
    const s = scenario();
    s.qc = [makeQC(s.A, s.intent, { inspectedUntil: 4 }), s.qc[1]!];
    const { plan, comparison } = run(s);
    const status = (id: string) => plan.candidates.unrankable.find((e) => e.candidateId === id);
    expect(plan.candidates.preferred.map((e) => e.assetId)).toEqual([s.B.assetId]);
    expect(plan.candidates.unrankable.map((e) => [e.assetId, e.technicalStatus])).toEqual(
      comparison.ranking
        .map((r) => comparison.candidates.find((c) => c.candidateId === r.candidateId)!)
        .filter((c) => c.technical.status !== 'CLEAN')
        .map((c) => [c.assetId, c.technical.status]),
    );
    expect(plan.candidates.unrankable.map((e) => e.technicalStatus).sort()).toEqual([
      'NO_EVIDENCE',
      'UNINSPECTED',
    ]);
    expect(status(plan.candidates.preferred[0]!.candidateId)).toBeUndefined();
  });
  it('unknown or stale evidence only ⇒ NEEDS_HUMAN_REVIEW, no invented winner', () => {
    const s = scenario();
    // A partially inspected, C's report built for another intent, B without any report.
    s.qc = [makeQC(s.A, s.intent, { inspectedUntil: 4 }), makeQC(s.C, makeIntent({ seconds: 5 }))];
    const { plan } = run(s, { repair: { routeDurations: OMNI_DURATIONS } });
    expect([
      plan.status,
      plan.candidates.preferred,
      plan.candidates.alternate,
      plan.durationDeficit,
      plan.stopReasons,
      plan.requiredPersonDecisions,
    ]).toEqual([
      'NEEDS_HUMAN_REVIEW',
      [],
      [],
      null,
      // Closed enum order: Slice 1 stop reasons first.
      ['UNCERTAIN_NOT_RETRIED', 'NO_USABLE_CANDIDATE'],
      ['evidence_review'],
    ]);
    expect(plan.candidates.unrankable).toHaveLength(3);
    expect(plan.repairBrief?.generation).toBeNull();
    // Nothing at all to compare ⇒ NO_DECISION.
    const empty = scenario();
    empty.shot = makeShot([], []);
    empty.qc = [];
    expect([run(empty).plan.status, run(empty).plan.stopReasons]).toEqual([
      'NO_DECISION',
      ['NO_TAKES'],
    ]);
  });
  it('contradictory evidence never yields its take as preferred', () => {
    const s = scenario();
    const { plan, comparison } = run(s, {
      semanticEnvelopes: [makeSemanticEnvelope(s.A, s.intent, { verdict: 'CINEMATIC_PASS' })],
      observations: [
        makeObservation(s.A, s.intent, { from: 2, to: 3, axis: 'camera', verdict: 'CONTRADICTED' }),
      ],
    });
    const a = comparison.candidates.find((c) => c.assetId === s.A.assetId)!;
    expect(a.axes.camera).toBe('CONTRADICTED');
    expect(plan.candidates.preferred.map((e) => e.assetId)).toEqual([s.C.assetId]);
    expect(plan.candidates.alternate.find((e) => e.assetId === s.A.assetId)?.reasons).toEqual([
      'axis_contradicted',
    ]);
  });
  it('provenance keeps machine evidence, producer-VLM judgment and human decisions apart', () => {
    const s = scenario();
    const vlm = makeSemanticEnvelope(s.C, s.intent, { verdict: 'CINEMATIC_PASS' });
    const human = makeSemanticEnvelope(s.B, s.intent, {
      verdict: 'REPAIRABLE_FAIL',
      evaluator: 'human_override_v1',
      defects: ['camera_intent_mismatch'],
      id: 'qce_human_b',
    });
    const observation = makeObservation(s.A, s.intent, {
      // Covers A's whole clean range [0, 7.25 s), so Slice 1 records it as axis evidence.
      from: 0,
      to: 7.25,
      axis: 'action',
      verdict: 'SUPPORTED',
    });
    const fixtureAnchor = makeAnchor(s.A, s.intent, {
      pts: '15360',
      provenance: { kind: 'fixture' },
    });
    const { plan } = domainFixturePlan(s, {
      semanticEnvelopes: [vlm, human],
      observations: [observation],
      placement: { anchors: [fixtureAnchor] },
    });
    const kinds = (refs: Array<{ kind: string; evaluatorKind?: string }>) =>
      [...new Set(refs.map((r) => `${r.kind}:${r.evaluatorKind ?? ''}`))].sort();
    expect(kinds(plan.provenance.machineEvidence)).toEqual([
      'material_finding:',
      'qc_envelope:ffmpeg_signal_v1',
      'qc_pass0:',
    ]);
    expect(kinds(plan.provenance.producerVlmJudgment)).toEqual(['qc_envelope:multimodal_vlm_v1']);
    expect(kinds(plan.provenance.humanDecision)).toEqual([
      'human_observation:',
      'qc_envelope:human_override_v1',
    ]);
    expect(plan.provenance.fixtureAssumption).toEqual([
      { kind: 'event_anchor', id: fixtureAnchor.anchorId, digest: fixtureAnchor.anchorDigest },
    ]);
    // A CINEMATIC_PASS input is never echoed: no cinematic or release verdict is reachable.
    const json = JSON.stringify(plan);
    expect(json).not.toMatch(/CINEMATIC_PASS|RELEASE_READY|releaseEligible|cinematicVerdict/u);
    expect(JSON.stringify(vlm)).toMatch(/CINEMATIC_PASS/u); // control: the input carries it
  });
});

describe('N3 — audio plan items, person actions only (acceptance 7, 8)', () => {
  it('KI-314 rejects fixture anchors, beats, audio and grafts in default domain and application calls', () => {
    const s = scenario();
    const anchor = makeAnchor(s.A, s.intent, { pts: '15360', provenance: { kind: 'human' } });
    const fixtureAnchor = makeAnchor(s.A, s.intent, {
      pts: '15360',
      provenance: { kind: 'fixture' },
    });
    const cases: Array<[Partial<EditorialPlanServiceInput>, string]> = [
      [{ placement: { anchors: [fixtureAnchor] } }, 'ANCHOR_INVALID'],
      [
        {
          placement: {
            beats: [
              makeBeat(s.A, s.intent, {
                inPTS: '0',
                outPTS: '15360',
                provenance: { kind: 'fixture' },
              }),
            ],
          },
        },
        'ANCHOR_INVALID',
      ],
      [
        {
          placement: { anchors: [anchor] },
          audioObservations: [
            makeAudioObservation(anchor, s.intent, { provenance: { kind: 'fixture' } }),
          ],
        },
        'AUDIO_OBSERVATION_INVALID',
      ],
      [
        {
          placement: { anchors: [anchor] },
          graftDonors: [makeGraftDonor(anchor, s.C, s.intent, { provenance: { kind: 'fixture' } })],
        },
        'GRAFT_INVALID',
      ],
    ];
    for (const [extra, code] of cases) {
      expect(errorCode(() => run(s, extra))).toBe(code);
      expect(errorCode(() => domainFixturePlan(s, extra, false))).toBe(code);
      expect(errorCode(() => domainFixturePlan(s, extra))).toBe('NO_ERROR');
      // A rogue untyped caller cannot enable the domain exception through the application.
      expect(
        errorCode(() =>
          editorialPlan({ ...baseInput(s, extra), ...{ allowFixtureProvenance: true } }),
        ),
      ).toBe(code);
    }
    const normal = run(s, { placement: { anchors: [anchor] } });
    expect(
      errorCode(() =>
        buildEditorialPlan({
          ...baseInput(s),
          comparison: normal.comparison,
          decision: domainFixturePlan(s, cases[0]![0]).decision,
          placement: { anchors: [fixtureAnchor] },
        }),
      ),
    ).toBe('ANCHOR_INVALID');
  });
  function anchoredA() {
    const s = scenario();
    const anchor = makeAnchor(s.A, s.intent, { pts: '76800', id: 'anc_a_impact' });
    return { s, anchor, target: targetOn(s, s.segA, s.A) };
  }
  it('foley_required sits at the supplied anchor tick on role sfx and cites who observed it', () => {
    const { s, anchor, target } = anchoredA();
    const observation = makeAudioObservation(anchor, s.intent, { provenance: { kind: 'human' } });
    const { plan } = run(s, {
      target,
      placement: { anchors: [anchor] },
      audioObservations: [observation],
    });
    expect(plan.audio).toHaveLength(1);
    expect(plan.audio[0]).toMatchObject({
      kind: 'foley_required',
      audioRole: 'sfx',
      assetId: s.A.assetId,
      sourceId: 'src_a',
      atPTS: '76800',
      timebase: { num: 1, den: 15360 },
      atMicroseconds: '5000000',
      // Window [19200, 111360) starts at frame 30; the anchor is frame 120.
      frameOffset: '90',
      anchorId: anchor.anchorId,
      anchorDigest: anchor.anchorDigest,
      observationId: observation.observationId,
      observationDigest: observation.observationDigest,
      finding: 'no_convincing_transient',
      observedBy: 'human',
      personActionOnly: true,
      createsEditOperation: false,
    });
    expect(plan.requiredPersonDecisions).toEqual(['proposal_review', 'foley_repair']);
    expect(plan.provenance.humanDecision).toContainEqual({
      kind: 'audio_observation',
      id: observation.observationId,
      digest: observation.observationDigest,
    });
    // No edit operation creates audio: the proposal is the same with or without the item.
    const without = run(s, { target, placement: { anchors: [anchor] } }).plan;
    expect(proposalOf(plan.decision).operations).toEqual(proposalOf(without.decision).operations);
    expect(proposalOf(plan.decision).operations.every((o) => o.kind === 'trim')).toBe(true);
    // Valid counterpart: no observation ⇒ no Foley item and no Foley decision.
    expect([without.audio, without.requiredPersonDecisions]).toEqual([[], ['proposal_review']]);
  });
  it('emits nothing for an observation on another take; refuses unbound, stale or dependent ones', () => {
    const { s, anchor, target } = anchoredA();
    const onC = makeAnchor(s.C, s.intent, { pts: '15360', id: 'anc_c' });
    const elsewhere = run(s, {
      target,
      placement: { anchors: [anchor, onC] },
      audioObservations: [makeAudioObservation(onC, s.intent)],
    }).plan;
    expect(elsewhere.audio).toEqual([]);
    const audio =
      (o: unknown, anchors = [anchor]) =>
      () =>
        run(s, { target, placement: { anchors }, audioObservations: [o as never] });
    const ok = makeAudioObservation(anchor, s.intent);
    expect(errorCode(audio(ok, []))).toBe('AUDIO_OBSERVATION_INVALID');
    expect(
      errorCode(audio({ ...ok, finding: 'no_convincing_transient', anchorId: 'anc_other' })),
    ).toBe('DIGEST_MISMATCH');
    expect(
      errorCode(
        audio(
          makeAudioObservation(anchor, s.intent, {
            provenance: { kind: 'vlm', independent: false },
          }),
        ),
      ),
    ).toBe('AUDIO_OBSERVATION_INVALID');
    expect(errorCode(audio(makeAudioObservation(anchor, makeIntent({ seconds: 5 }))))).toBe(
      'AUDIO_OBSERVATION_INVALID',
    );
    expect(errorCode(audio({ ...ok, finding: 'sounds_bad' }))).toBe('AUDIO_OBSERVATION_INVALID');
  });
  it('cross_take_audio_graft is experimental, human-gated, never default and never an edit', () => {
    const { s, anchor, target } = anchoredA();
    const observation = makeAudioObservation(anchor, s.intent);
    const donor = makeGraftDonor(anchor, s.C, s.intent);
    const { plan } = run(s, {
      target,
      placement: { anchors: [anchor] },
      audioObservations: [observation],
      graftDonors: [donor],
    });
    const graft = plan.audio.find((a) => a.kind === 'cross_take_audio_graft');
    expect(graft).toMatchObject({
      experimental: true,
      gate: 'human_ab_review',
      isDefault: false,
      createsEditOperation: false,
      recipient: { assetId: s.A.assetId, sourceId: 'src_a', anchorId: anchor.anchorId },
      donor: { assetId: s.C.assetId, sha256: s.C.sha256, sourceId: 'src_c' },
      proposedBy: 'human',
    });
    // Never required, never the default, never in the operations.
    expect(plan.requiredPersonDecisions).toEqual(['proposal_review', 'foley_repair']);
    const ops = JSON.stringify(proposalOf(plan.decision).operations);
    expect(ops).not.toMatch(/src_c|ast_c|graft/u);
    // Without a Foley need there is no graft item.
    const noNeed = run(s, { target, placement: { anchors: [anchor] }, graftDonors: [donor] }).plan;
    expect(noNeed.audio).toEqual([]);
    // Refusals: a donor on the recipient's own source, unknown bytes, an unbound anchor.
    const graftWith = (g: unknown) => () =>
      run(s, {
        target,
        placement: { anchors: [anchor] },
        audioObservations: [observation],
        graftDonors: [g as never],
      });
    expect(errorCode(graftWith(makeGraftDonor(anchor, s.A, s.intent)))).toBe('GRAFT_INVALID');
    expect(
      errorCode(graftWith(makeGraftDonor(anchor, { ...s.C, sha256: editorSha256('x') }, s.intent))),
    ).toBe('GRAFT_INVALID');
    expect(
      errorCode(graftWith(makeGraftDonor({ ...anchor, anchorId: 'anc_unknown' }, s.C, s.intent))),
    ).toBe('GRAFT_INVALID');
  });
});
