import { describe, expect, it } from 'vitest';
import {
  SegmentIntelligenceError,
  type DirectorRepairBriefV1,
  type SegmentShotInputV1,
} from '../../packages/contracts/src/segment-intelligence';
import type { EditProposalV1 } from '../../packages/contracts/src/studio-editor';
import { TechnicalTrimProposalProducer } from '../../packages/domain/src/cinematic-qc';
import {
  decideSegmentSelection,
  effectiveBriefLimit,
  mapGenerationDuration,
  placeWindows,
  planRepairBrief,
  SegmentSelectionProducer,
  validateDirectorRepairBrief,
  validateSegmentSelectionDecision,
} from '../../packages/domain/src/director-decision';
import { editorSha256 } from '../../packages/domain/src/editor-canonical';
import { simulateEditorCommands } from '../../packages/domain/src/editor-commands';
import { validateEditProposal } from '../../packages/domain/src/editor-proposals';
import { routeRepairActions } from '../../packages/domain/src/prompt-repair-delta';
import {
  buildSegmentCandidates,
  buildSelectionProfile,
  requiredDurationFor,
} from '../../packages/domain/src/segment-candidates';
import { compareTakes } from '../../packages/domain/src/take-comparison';
import {
  CREATED_AT,
  makeAnchor,
  makeBeat,
  makeBriefAction,
  makeIntent,
  makeObservation,
  makeQC,
  makeSegment,
  makeSemanticEnvelope,
  makeShot,
  makeTake,
  makeTarget,
  OMNI_DURATIONS,
  VEO_LITE_DURATIONS,
  type Take,
} from '../fixtures/m09d/builders';
import { scenario } from '../fixtures/m09d/scenario';

type S = ReturnType<typeof scenario>;
const errorCode = (fn: () => unknown) => {
  try {
    fn();
  } catch (error) {
    return error instanceof SegmentIntelligenceError ? error.code : String(error);
  }
  return 'NO_ERROR';
};
function pipeline(
  s: S,
  options: {
    observations?: Parameters<typeof buildSegmentCandidates>[0]['observations'];
    semanticEnvelopes?: Parameters<typeof buildSegmentCandidates>[0]['semanticEnvelopes'];
    target?: ReturnType<typeof makeTarget>;
    createdAt?: string;
  } = {},
) {
  const input = {
    intent: s.intent,
    shot: s.shot,
    profile: s.profile,
    qc: s.qc,
    materialRisks: s.materialRisks,
    ...(options.observations ? { observations: options.observations } : {}),
    ...(options.semanticEnvelopes ? { semanticEnvelopes: options.semanticEnvelopes } : {}),
  };
  const comparison = compareTakes({
    intent: s.intent,
    shot: s.shot,
    profile: s.profile,
    result: buildSegmentCandidates(input),
  });
  const decision = decideSegmentSelection({
    intent: s.intent,
    shot: s.shot,
    profile: s.profile,
    comparison,
    qc: s.qc,
    ...(options.target ? { target: options.target } : {}),
    createdAt: options.createdAt ?? CREATED_AT,
  });
  return { comparison, decision };
}
const targetOn = (
  s: S,
  segment: SegmentShotInputV1['segments'][number],
  take: Take,
  extra: Array<[Take, SegmentShotInputV1['segments'][number]]> = [],
) =>
  makeTarget(segment, [{ take, segment }, ...extra.map(([t, g]) => ({ take: t, segment: g }))], {
    profileDigest: s.profile.profileDigest,
  });
function simulate(s: S, target: ReturnType<typeof makeTarget>, proposal: EditProposalV1) {
  const seg = (id: string, rev: number) =>
    s.shot.segments.find((x) => x.segmentId === id && x.revision === rev)!;
  return simulateEditorCommands(
    target.request.targetSnapshot.document,
    proposal.operations,
    (c) => seg(c.segmentId, c.segmentRevision).timebase,
    () => 'unused',
    (_c, id, rev) => seg(id, rev),
  ).document.clips[0]!;
}
/** The persistence rule for `apply_valid_technical` (persistence/src/studio-editor.ts, applyProposal). */
const applyValidTechnicalWouldAccept = (p: EditProposalV1, basis: 'technical' | 'semantic') =>
  !(
    basis !== 'technical' ||
    p.assessments.some((a) => a.verdict === 'UNCERTAIN') ||
    p.uncertainty.categories.length ||
    p.uncertainty.missingEvidence.length
  );

describe('window placement (PO Q-D3)', () => {
  it('KI-314 permits fixture anchors and beats only with an explicit domain opt-in', () => {
    const s = scenario(),
      { comparison } = pipeline(s);
    const base = {
      intent: s.intent,
      shot: s.shot,
      profile: s.profile,
      comparison,
      qc: s.qc,
      createdAt: CREATED_AT,
    };
    for (const placement of [
      { anchors: [makeAnchor(s.A, s.intent, { pts: '15360', provenance: { kind: 'fixture' } })] },
      {
        beats: [
          makeBeat(s.A, s.intent, { inPTS: '0', outPTS: '15360', provenance: { kind: 'fixture' } }),
        ],
      },
    ]) {
      expect(errorCode(() => decideSegmentSelection({ ...base, placement }))).toBe(
        'ANCHOR_INVALID',
      );
      expect(
        errorCode(() =>
          decideSegmentSelection({ ...base, placement, allowFixtureProvenance: true }),
        ),
      ).toBe('NO_ERROR');
    }
  });
  it('head is a deterministic fallback; centre and tail are listed, never chosen', () => {
    const s = scenario();
    const { comparison } = pipeline(s);
    const winner = comparison.candidates.find((c) => c.assetId === s.A.assetId)!;
    const { window, alternatives } = placeWindows(winner, requiredDurationFor(s.intent, s.profile));
    expect([
      window.anchor,
      window.basis,
      window.range.inPTS,
      window.range.outPTS,
      window.range.outputFrames,
    ]).toEqual(['head', 'deterministic_fallback', '0', '92160', '144']);
    expect(window.range.microseconds).toEqual({ inPTS: '0', outPTS: '6000000' });
    expect(
      alternatives.map((w) => [w.anchor, w.range.inPTS, w.range.outPTS, w.range.outputFrames]),
    ).toEqual([
      ['centre', '9600', '101760', '144'],
      ['tail', '19200', '111360', '144'],
    ]);
    const b = comparison.candidates.find((c) => c.assetId === s.B.assetId)!;
    expect(placeWindows(b, requiredDurationFor(s.intent, s.profile)).alternatives).toEqual([]);
  });
});

describe('director decision → M07 (acceptance 10, 11)', () => {
  it('§9.1: A wins, a trim proposal with technical basis, refused by apply_valid_technical', () => {
    const s = scenario();
    const target = targetOn(s, s.segA, s.A);
    const { decision } = pipeline(s, { target });
    expect(decision.outcome).toBe('TECHNICAL_PREFERENCE_REVIEW');
    expect(decision.chosen!.assetId).toBe(s.A.assetId);
    expect(decision.executionBoundary).toBe('m09d_proposal_only');
    expect(decision.m07.kind).toBe('proposal');
    const p = (decision.m07 as { proposal: EditProposalV1 }).proposal;
    expect(validateEditProposal(p, editorSha256)).toEqual(p);
    expect(p.operations).toEqual([
      {
        kind: 'trim',
        clipId: 'clip_shot',
        edge: 'out',
        sourceInPTS: '0',
        sourceOutPTS: '92160',
        rippleTrackIds: ['track_v'],
      },
    ]);
    expect(new Set(p.assessments.map((a) => a.basis))).toEqual(new Set(['technical']));
    expect(p.assessments.map((a) => [a.verdict, a.reasons, a.confidence])).toEqual([
      ['REJECT', ['freeze_segment'], null],
      ['UNCERTAIN', ['pass0_signal_only'], null],
    ]);
    expect(p.uncertainty).toEqual({
      categories: [
        'action_unverified',
        'continuity_unverified',
        'camera_unverified',
        'motion_unverified',
      ],
      missingEvidence: ['cinematic_pass4_shot_clip'],
      assumptions: ['technical_only', 'window_anchor_head'],
    });
    expect(p.requiredValidation).toEqual(['human_review', 'post_repair_reqc']);
    expect(applyValidTechnicalWouldAccept(p, 'technical')).toBe(false);
    const clip = simulate(s, target, p);
    expect([clip.sourceInPTS, clip.sourceOutPTS, clip.durationFrames]).toEqual([
      '0',
      '92160',
      '144',
    ]);
    expect(decision.alternatives).toHaveLength(2);
  });
  it('clip on C ⇒ replaceTake to A’s segment, then trim to 144 frames', () => {
    const s = scenario();
    const target = targetOn(s, s.segC, s.C, [[s.A, s.segA]]);
    const p = (pipeline(s, { target }).decision.m07 as { proposal: EditProposalV1 }).proposal;
    expect(p.operations.map((o) => o.kind)).toEqual(['replaceTake', 'trim']);
    expect(p.operations[0]).toMatchObject({
      segmentId: 'seg_a',
      sourceInPTS: '0',
      preservePositionAndDuration: true,
    });
    const clip = simulate(s, target, p);
    expect([clip.segmentId, clip.sourceInPTS, clip.sourceOutPTS, clip.durationFrames]).toEqual([
      'seg_a',
      '0',
      '92160',
      '144',
    ]);
  });
  it('no segment contains the window ⇒ create_segment; no assembly ⇒ create_shot_assembly', () => {
    const s = scenario();
    s.shot.segments = [makeSegment(s.A, 'seg_a_late', 2, 8), s.segC];
    const target = targetOn(s, s.segC, s.C);
    expect(pipeline(s, { target }).decision.m07).toEqual({
      kind: 'person_action',
      action: 'create_segment',
      range: { sourceId: 'src_a', inPTS: '0', outPTS: '92160', timebase: { num: 1, den: 15360 } },
    });
    const bare = scenario();
    bare.shot.hasActiveAssembly = false;
    expect(pipeline(bare).decision.m07).toEqual({
      kind: 'person_action',
      action: 'create_shot_assembly',
      range: null,
    });
    expect(pipeline(scenario()).decision.m07).toEqual({
      kind: 'none',
      reasons: ['target_not_supplied'],
    });
  });
  it('a contradiction on A makes C the choice; everything short ⇒ INSUFFICIENT_FOOTAGE (M07 shape)', () => {
    const s = scenario();
    const target = targetOn(s, s.segC, s.C);
    const { decision } = pipeline(s, {
      target,
      observations: [
        makeObservation(s.A, s.intent, { from: 0, to: 1, axis: 'action', verdict: 'CONTRADICTED' }),
      ],
    });
    expect(decision.chosen!.assetId).toBe(s.C.assetId);
    expect((decision.m07 as { proposal: EditProposalV1 }).proposal.operations).toEqual([
      {
        kind: 'trim',
        clipId: 'clip_shot',
        edge: 'out',
        sourceInPTS: '0',
        sourceOutPTS: '92160',
        rippleTrackIds: ['track_v'],
      },
    ]);
    const short = scenario({ seconds: 8 });
    const insufficient = pipeline(short, { target: targetOn(short, short.segA, short.A) }).decision;
    expect([insufficient.outcome, insufficient.chosen]).toEqual(['INSUFFICIENT_FOOTAGE', null]);
    expect(insufficient.m07).toEqual({
      kind: 'insufficient',
      reason: 'INSUFFICIENT_FOOTAGE',
      requiredDuration: { frames: '192', fps: { num: 24, den: 1 } },
      availableDuration: { frames: '174', fps: { num: 24, den: 1 } },
    });
  });
  it('semantic basis only when every assessment rests on human or Gate 2 evidence (PO Q-D8)', () => {
    const s = scenario();
    const observations = (['action', 'continuity', 'camera', 'motion'] as const).map((axis) =>
      makeObservation(s.A, s.intent, { from: 0, to: 7.25, axis, verdict: 'SUPPORTED' }),
    );
    const { decision } = pipeline(s, { target: targetOn(s, s.segA, s.A), observations });
    expect(decision.outcome).toBe('SEMANTICALLY_SUPPORTED_REVIEW');
    const p = (decision.m07 as { proposal: EditProposalV1 }).proposal;
    expect(p.assessments).toEqual([
      {
        range: { sourceId: 'src_a', inPTS: '0', outPTS: '92160', timebase: { num: 1, den: 15360 } },
        basis: 'semantic',
        verdict: 'USABLE',
        confidence: null,
        reasons: ['human_observation'],
      },
    ]);
    expect(p.uncertainty).toEqual({
      categories: [],
      missingEvidence: [],
      assumptions: ['window_anchor_head'],
    });
    // Even semantic proposals are never apply_valid_technical (that mode is technical-only).
    expect(applyValidTechnicalWouldAccept(p, 'semantic')).toBe(false);
  });
  it.each([
    [
      'target_fps_mismatch',
      (s: S) =>
        makeTarget(s.segA, [{ take: s.A, segment: s.segA }], {
          profileDigest: s.profile.profileDigest,
          fps: 30,
        }),
    ],
    [
      'profile_mismatch',
      (s: S) =>
        makeTarget(s.segA, [{ take: s.A, segment: s.segA }], {
          profileDigest: editorSha256('other'),
        }),
    ],
    [
      'binding_missing',
      (s: S) =>
        makeTarget(s.segC, [{ take: s.C, segment: s.segC }], {
          profileDigest: s.profile.profileDigest,
        }),
    ],
    [
      'linked_group_diverges',
      (s: S) =>
        makeTarget(s.segA, [{ take: s.A, segment: s.segA }], {
          profileDigest: s.profile.profileDigest,
          clip: { linkedGroupId: 'link' },
        }),
    ],
    [
      'target_digest_mismatch',
      (s: S) => {
        const t = targetOn(s, s.segA, s.A);
        t.request.targetSnapshot.documentDigest = editorSha256('stale');
        return t;
      },
    ],
    [
      'already_selected',
      (s: S) => {
        const exact = makeSegment(s.A, 'seg_a_6', 0, 6);
        s.shot.segments.push(exact);
        return targetOn(s, exact, s.A);
      },
    ],
  ])('a %s target yields m07 none with that reason (no proposal)', (reason, build) => {
    const s = scenario();
    const target = build(s);
    expect(pipeline(s, { target }).decision.m07).toEqual({ kind: 'none', reasons: [reason] });
  });
  it('an M07 simulation refusal is reported by its code, never worked around', () => {
    const s = scenario();
    // A's only segment is long enough for the window but not for the clip's current 168 frames.
    const segA = makeSegment(s.A, 'seg_a_short', 0, 6.5);
    s.shot.segments = [segA, s.segB, s.segC];
    const { decision } = pipeline(s, { target: targetOn(s, s.segC, s.C, [[s.A, segA]]) });
    expect(decision.m07).toEqual({
      kind: 'none',
      reasons: ['m07_simulation_refused', 'EDITOR_REPLACEMENT_TOO_SHORT'],
    });
  });
  it('the producer port: proposal, person action as needs_review, cancellation as failed', () => {
    const s = scenario();
    const { comparison } = pipeline(s);
    const producer = new SegmentSelectionProducer({
      intent: s.intent,
      shot: s.shot,
      profile: s.profile,
      comparison,
      qc: s.qc,
      createdAt: CREATED_AT,
      clipId: 'clip_shot',
    });
    expect([producer.basis, producer.identity]).toEqual([
      'technical',
      { kind: 'm09d_segment_intelligence', name: 'take_selection', version: 1 },
    ]);
    const target = targetOn(s, s.segA, s.A);
    const result = producer.produce(target.request);
    expect(result.kind).toBe('proposal');
    expect((result as { proposal: EditProposalV1 }).proposal.producer).toEqual(producer.identity);
    expect(producer.produce({ ...target.request, cancellation: { cancelled: true } })).toEqual({
      kind: 'failed',
      reasons: ['cancelled'],
    });
    s.shot.segments = [s.segB, s.segC];
    const noSegment = new SegmentSelectionProducer({
      intent: s.intent,
      shot: s.shot,
      profile: s.profile,
      comparison,
      qc: s.qc,
      createdAt: CREATED_AT,
      clipId: 'clip_shot',
    });
    expect(noSegment.produce(targetOn(s, s.segC, s.C).request)).toEqual({
      kind: 'needs_review',
      reasons: ['create_segment'],
    });
  });
});

describe('parity with M08 TechnicalTrimProposalProducer (acceptance 7)', () => {
  function m08(s: S, take: Take, qcIndex: number, frames: string) {
    const target = targetOn(
      s,
      s.shot.segments.find((g) => g.sourceId === take.sourceId)!,
      take,
    );
    const report = s.qc[qcIndex]!.report;
    return new TechnicalTrimProposalProducer({
      report,
      evidence: s.qc[qcIndex]!.evidence,
      clipId: 'clip_shot',
      segmentTimebase: take.video!.timebase,
      requiredDuration: { frames, fps: { num: 24, den: 1 } },
      profileId: 'qc_profile',
      profileVersion: 1,
      createdAt: CREATED_AT,
    }).produce({ ...target.request, profileDigest: report.profileDigest });
  }
  it('tail defect, window = clean length: same trim operations', () => {
    const s = scenario({ seconds: 7.25 });
    s.shot.takes = [s.A];
    s.qc = [s.qc[0]!];
    const ours = (
      pipeline(s, { target: targetOn(s, s.segA, s.A) }).decision.m07 as { proposal: EditProposalV1 }
    ).proposal;
    const theirs = m08(s, s.A, 0, '174');
    expect(theirs.kind).toBe('proposal');
    expect(ours.operations).toEqual((theirs as { proposal: EditProposalV1 }).proposal.operations);
  });
  it('head defect: same trim operations', () => {
    const intent = makeIntent({ seconds: 7 });
    const H = makeTake({ name: 'h', seconds: 7.5 });
    const segH = makeSegment(H, 'seg_h');
    const s: S = {
      ...scenario({ seconds: 7 }),
      intent,
      A: H,
      segA: segH,
      qc: [makeQC(H, intent, { black: 'black_start:0 black_end:0.5 black_duration:0.5' })],
    };
    s.shot = makeShot([H], [segH]);
    const ours = (
      pipeline(s, { target: targetOn(s, segH, H) }).decision.m07 as { proposal: EditProposalV1 }
    ).proposal;
    const theirs = m08(s, H, 0, '168');
    expect(ours.operations).toEqual((theirs as { proposal: EditProposalV1 }).proposal.operations);
    expect(ours.operations).toEqual([
      {
        kind: 'trim',
        clipId: 'clip_shot',
        edge: 'in',
        sourceInPTS: '7680',
        sourceOutPTS: '115200',
        rippleTrackIds: ['track_v'],
      },
    ]);
  });
  it('insufficient footage: same frame counts', () => {
    const s = scenario({ seconds: 8 });
    s.shot.takes = [s.A];
    s.qc = [s.qc[0]!];
    const ours = pipeline(s, { target: targetOn(s, s.segA, s.A) }).decision.m07;
    const { kind: _k, ...theirs } = m08(s, s.A, 0, '192') as { kind: string };
    void _k;
    expect(ours).toEqual({ kind: 'insufficient', ...theirs });
  });
});

describe('repair routing (acceptance 12)', () => {
  function brief(
    s: S,
    extra: {
      envelopes?: Parameters<typeof planRepairBrief>[0]['envelopes'];
      history?: DirectorRepairBriefV1[];
      limits?: Parameters<typeof planRepairBrief>[0]['limits'];
      routeDurations?: readonly string[];
      observations?: Parameters<typeof buildSegmentCandidates>[0]['observations'];
      semanticEnvelopes?: Parameters<typeof buildSegmentCandidates>[0]['semanticEnvelopes'];
      target?: ReturnType<typeof makeTarget>;
    } = {},
  ) {
    const { comparison, decision } = pipeline(s, {
      ...(extra.observations ? { observations: extra.observations } : {}),
      ...(extra.semanticEnvelopes ? { semanticEnvelopes: extra.semanticEnvelopes } : {}),
      ...(extra.target ? { target: extra.target } : {}),
    });
    return planRepairBrief({
      intent: s.intent,
      shot: s.shot,
      profile: s.profile,
      comparison,
      decision,
      envelopes: [...s.qc.map((b) => b.envelope), ...(extra.envelopes ?? [])],
      history: extra.history ?? [],
      ...(extra.limits ? { limits: extra.limits } : {}),
      routeDurations: extra.routeDurations ?? OMNI_DURATIONS,
    });
  }
  const allContradicted = (s: S) =>
    [s.A, s.B, s.C].map((t) =>
      makeObservation(t, s.intent, { from: 0, to: 1, axis: 'action', verdict: 'CONTRADICTED' }),
    );

  it('eligible footage routes to M07: select/trim on the clip’s take, alternate take otherwise', () => {
    const s = scenario();
    expect(brief(s, { target: targetOn(s, s.segA, s.A) }).route).toBe('m07_select_trim');
    expect(brief(s, { target: targetOn(s, s.segC, s.C, [[s.A, s.segA]]) }).route).toBe(
      'm07_alternate_take',
    );
    const b = brief(s);
    expect([b.generation, b.stopReason, b.requiresHumanApproval, b.executionBoundary]).toEqual([
      null,
      null,
      true,
      'm09d_repair_brief_only',
    ]);
  });
  it('M07-executable envelope actions are not rerouted; brief-only actions follow the ladder (B, C, A first)', () => {
    const s = scenario();
    const observations = allContradicted(s);
    const env = (id: string, kinds: Array<Parameters<typeof makeBriefAction>[1]>) =>
      makeSemanticEnvelope(s.A, s.intent, {
        id,
        verdict: 'REPAIRABLE_FAIL',
        defects: ['action_mismatch'],
        actions: kinds.map((k, i) =>
          makeBriefAction(`act_${id}_${String(i)}`, k, ['action_mismatch']),
        ),
      });
    const prompt = env('env_prompt', ['prompt_constraint_patch', 'controlled_regeneration']);
    const material = env('env_material', ['keyframe_reanchor']);
    const script = env('env_script', ['script_beat_split']);
    const m09c = brief(s, { observations, envelopes: [prompt] });
    expect([
      m09c.route,
      m09c.sourceEnvelopeDigests,
      m09c.addressedDefects,
      m09c.generation,
    ]).toEqual(['m09c_prompt', [prompt.envelopeDigest], ['action_mismatch'], null]);
    expect(m09c.routing).toEqual(routeRepairActions(prompt));
    expect(brief(s, { observations, envelopes: [prompt, material, script] }).route).toBe(
      'm09b_material',
    );
    expect(brief(s, { observations, envelopes: [prompt, script] }).route).toBe('m09c_prompt');
    expect(brief(s, { observations, envelopes: [script] }).route).toBe('m09a_blueprint');
    // controlled_regeneration alone never yields M09C output; it becomes a Rule 12 brief.
    const regen = brief(s, {
      observations,
      envelopes: [env('env_regen', ['controlled_regeneration'])],
    });
    expect(regen.route).toBe('new_generation_rule12');
  });
  it('proven insufficiency yields a regeneration brief: Rule 12, quantity 1, editorial µs kept (PO Q-D4)', () => {
    const s = scenario();
    const before = JSON.stringify(s.intent);
    const b = brief(s, { observations: allContradicted(s) });
    expect(b.route).toBe('new_generation_rule12');
    expect(b.generation).toEqual({
      editorialMicroseconds: '6000000',
      marginMicroseconds: '1000000',
      proposedProviderDuration: '8s',
      quantity: 1,
      packageDigest: null,
      manifestDigest: null,
      approval: 'rule12_individual',
      executionBoundary: 'm09d_regeneration_brief_only',
    });
    expect(b.attempt).toMatchObject({
      ordinal: 1,
      priorRegenerationBriefs: 0,
      regenerationBriefLimit: 2,
    });
    expect(b.addressedDefects).toEqual(['contradicted_action', 'freeze_segment']);
    expect(JSON.stringify(s.intent)).toBe(before);
  });
  it('UNCERTAIN alone never yields regeneration (D-123): re-QC first', () => {
    const s = scenario({ seconds: 8 });
    s.qc = [makeQC(s.A, s.intent, { inspectedUntil: 4 }), s.qc[1]!, s.qc[2]!];
    const b = brief(s);
    expect([b.route, b.stopReason, b.reasons, b.generation]).toEqual([
      'human_review',
      'UNCERTAIN_NOT_RETRIED',
      ['reqc_needed'],
      null,
    ]);
  });
  it('a semantic defect from a non-semantic evaluator stops as SEMANTIC_DEFECT_UNEVALUATED', () => {
    const s = scenario();
    const heuristic = makeSemanticEnvelope(s.A, s.intent, {
      verdict: 'REPAIRABLE_FAIL',
      evaluator: 'heuristic_v1',
      defects: ['action_mismatch'],
      actions: [makeBriefAction('act_h', 'controlled_regeneration', ['action_mismatch'])],
    });
    const b = brief(s, { observations: allContradicted(s), envelopes: [heuristic] });
    expect([b.route, b.stopReason, b.generation]).toEqual([
      'human_review',
      'SEMANTIC_DEFECT_UNEVALUATED',
      null,
    ]);
  });
});

describe('bounds, idempotency and duration (acceptance 13, 14; PO Q-D4, Q-D6)', () => {
  function regenerationRound(
    s: S,
    history: DirectorRepairBriefV1[],
    limits?: Parameters<typeof planRepairBrief>[0]['limits'],
  ) {
    // Only the original three takes are contradicted; later takes carry their own evidence.
    const observations = [s.A, s.B, s.C].map((t) =>
      makeObservation(t, s.intent, {
        from: 0,
        to: 1,
        axis: 'action',
        verdict: 'CONTRADICTED',
        id: `obs_${t.assetId}`,
      }),
    );
    const { comparison, decision } = pipeline(s, { observations });
    return planRepairBrief({
      intent: s.intent,
      shot: s.shot,
      profile: s.profile,
      comparison,
      decision,
      envelopes: s.qc.map((b) => b.envelope),
      history,
      ...(limits ? { limits } : {}),
      routeDurations: OMNI_DURATIONS,
    });
  }
  /** A new 4 s take: technically clean but too short — a proven, non-repeating insufficiency. */
  const addTake = (s: S, name: string, spec: Parameters<typeof makeQC>[2] = {}, seconds = 4) => {
    const t = makeTake({
      name,
      seconds,
      createdAt: `2026-11-02T0${String(s.shot.takes.length)}:00:00.000Z`,
    });
    s.shot.takes.push(t);
    s.shot.segments.push(makeSegment(t, `seg_${name}`));
    s.qc.push(makeQC(t, s.intent, spec));
  };
  it('same inputs ⇒ the same brief, returned verbatim from history (no new attempt)', () => {
    const s = scenario();
    const first = regenerationRound(s, []);
    const again = regenerationRound(s, [first]);
    expect(again).toEqual(first);
    // A new decision timestamp does not create a new attempt either.
    const { comparison } = pipeline(s, {
      observations: s.shot.takes.map((t) =>
        makeObservation(t, s.intent, {
          from: 0,
          to: 1,
          axis: 'action',
          verdict: 'CONTRADICTED',
          id: `obs_${t.assetId}`,
        }),
      ),
    });
    const later = decideSegmentSelection({
      intent: s.intent,
      shot: s.shot,
      profile: s.profile,
      comparison,
      qc: s.qc,
      createdAt: '2026-11-03T00:00:00.000Z',
    });
    expect(
      planRepairBrief({
        intent: s.intent,
        shot: s.shot,
        profile: s.profile,
        comparison,
        decision: later,
        envelopes: s.qc.map((b) => b.envelope),
        history: [first],
        routeDurations: OMNI_DURATIONS,
      }),
    ).toEqual(first);
  });
  it('the limit is 2 regeneration briefs per shot lineage, then ATTEMPTS_EXHAUSTED', () => {
    const s = scenario();
    const first = regenerationRound(s, []);
    addTake(s, 'd');
    const second = regenerationRound(s, [first]);
    expect([second.route, second.attempt.ordinal, second.attempt.priorBriefIds]).toEqual([
      'new_generation_rule12',
      2,
      [first.briefId],
    ]);
    addTake(s, 'e');
    const third = regenerationRound(s, [first, second]);
    expect([third.route, third.stopReason, third.generation, third.attempt.ordinal]).toEqual([
      'human_review',
      'ATTEMPTS_EXHAUSTED',
      null,
      null,
    ]);
  });
  it('the effective limit is the minimum of the supplied limits (PO Q-D6)', () => {
    const p = buildSelectionProfile();
    expect(effectiveBriefLimit(p)).toEqual({
      limit: 2,
      sources: { profile: 2, authorizedMaxAttempts: null, maxAttemptCount: null },
    });
    expect(effectiveBriefLimit(p, { authorizedMaxAttempts: 1, maxAttemptCount: 5 }).limit).toBe(1);
    expect(effectiveBriefLimit(p, { authorizedMaxAttempts: 9, maxAttemptCount: 5 }).limit).toBe(2);
    expect(
      effectiveBriefLimit(buildSelectionProfile({ regenerationBriefLimit: 1 }), {
        maxAttemptCount: 5,
      }).limit,
    ).toBe(1);
    expect(errorCode(() => effectiveBriefLimit(p, { maxAttemptCount: 0 }))).toBe('INPUT_INVALID');
    const s = scenario();
    const first = regenerationRound(s, [], { authorizedMaxAttempts: 1 });
    expect(first.attempt.limitSources).toEqual({
      profile: 2,
      authorizedMaxAttempts: 1,
      maxAttemptCount: null,
    });
    addTake(s, 'd');
    expect(regenerationRound(s, [first], { authorizedMaxAttempts: 1 }).stopReason).toBe(
      'ATTEMPTS_EXHAUSTED',
    );
  });
  it('a new take still showing the addressed defect ⇒ REPAIR_NOT_CONVERGING', () => {
    const s = scenario();
    const first = regenerationRound(s, []);
    // An 8 s take whose freeze (3–4 s) leaves no 6 s piece: the defect the first brief addressed.
    addTake(
      s,
      'd',
      { freeze: 'lavfi.freezedetect.freeze_start: 3\nlavfi.freezedetect.freeze_end: 4' },
      8,
    );
    const next = regenerationRound(s, [first]);
    expect([next.route, next.stopReason]).toEqual(['human_review', 'REPAIR_NOT_CONVERGING']);
  });
  it('maps editorial → generation duration with +1 s and refuses by name (PO Q-D4, KI-280)', () => {
    expect(mapGenerationDuration(6_000_000n, OMNI_DURATIONS)).toBe('8s');
    expect(mapGenerationDuration(7_000_000n, OMNI_DURATIONS)).toBe('8s');
    expect(mapGenerationDuration(7_000_001n, OMNI_DURATIONS)).toBe('10s');
    expect(mapGenerationDuration(8_000_000n, ['9s', '10s'])).toBe('9s');
    expect(mapGenerationDuration(3_000_000n, ['10s', '4s', '6s'])).toBe('4s');
    expect(errorCode(() => mapGenerationDuration(8_000_000n, VEO_LITE_DURATIONS))).toBe(
      'GENERATION_DURATION_UNAVAILABLE',
    );
    expect(errorCode(() => mapGenerationDuration(6_000_000n, ['6 s']))).toBe('INPUT_INVALID');
    const s = scenario({ seconds: 8 });
    const observations = s.shot.takes.map((t) =>
      makeObservation(t, s.intent, { from: 0, to: 1, axis: 'action', verdict: 'CONTRADICTED' }),
    );
    const { comparison, decision } = pipeline(s, { observations });
    const veo = planRepairBrief({
      intent: s.intent,
      shot: s.shot,
      profile: s.profile,
      comparison,
      decision,
      envelopes: [],
      routeDurations: VEO_LITE_DURATIONS,
    });
    expect([veo.route, veo.reasons, veo.generation]).toEqual([
      'm09a_blueprint',
      ['generation_duration_unavailable'],
      null,
    ]);
    const omni = planRepairBrief({
      intent: s.intent,
      shot: s.shot,
      profile: s.profile,
      comparison,
      decision,
      envelopes: [],
      routeDurations: OMNI_DURATIONS,
    });
    expect(omni.generation).toMatchObject({
      editorialMicroseconds: '8000000',
      proposedProviderDuration: '10s',
    });
  });
});

describe('validation, boundary and determinism (acceptance 1, 2, 15)', () => {
  it('a brief with generation requires the Rule 12 approval literal; digests are checked', () => {
    const s = scenario();
    const observations = s.shot.takes.map((t) =>
      makeObservation(t, s.intent, { from: 0, to: 1, axis: 'action', verdict: 'CONTRADICTED' }),
    );
    const { comparison, decision } = pipeline(s, { observations });
    const b = planRepairBrief({
      intent: s.intent,
      shot: s.shot,
      profile: s.profile,
      comparison,
      decision,
      envelopes: [],
      routeDurations: OMNI_DURATIONS,
    });
    expect(validateDirectorRepairBrief(b)).toEqual(b);
    expect(
      errorCode(() =>
        validateDirectorRepairBrief({
          ...b,
          generation: { ...b.generation!, approval: 'budget_envelope' },
        }),
      ),
    ).toBe('HISTORY_INVALID');
    expect(errorCode(() => validateDirectorRepairBrief({ ...b, route: 'human_review' }))).toBe(
      'HISTORY_INVALID',
    );
    expect(
      errorCode(() => validateDirectorRepairBrief({ ...b, requiresHumanApproval: false })),
    ).toBe('HISTORY_INVALID');
    expect(errorCode(() => validateDirectorRepairBrief({ ...b, addressedDefects: [] }))).toBe(
      'DIGEST_MISMATCH',
    );
    expect(
      errorCode(() =>
        validateSegmentSelectionDecision({ ...decision, createdAt: '2026-11-04T00:00:00.000Z' }),
      ),
    ).toBe('DIGEST_MISMATCH');
    expect(
      errorCode(() =>
        validateSegmentSelectionDecision({ ...decision, executionBoundary: 'm07_apply' }),
      ),
    ).toBe('INPUT_INVALID');
  });
  it('envelopes that authorize execution are refused; no output carries an envelope', () => {
    const s = scenario();
    const { comparison, decision } = pipeline(s);
    const bad = { ...s.qc[0]!.envelope, authorizesAutoPromotionOrRepair: true } as never;
    expect(
      errorCode(() =>
        planRepairBrief({
          intent: s.intent,
          shot: s.shot,
          profile: s.profile,
          comparison,
          decision,
          envelopes: [bad],
          routeDurations: OMNI_DURATIONS,
        }),
      ),
    ).toBe('ENVELOPE_INVALID');
    const json = JSON.stringify([comparison, decision]);
    for (const key of [
      'cinematicVerdict',
      'authorizesAutoPromotionOrRepair',
      'recommendedActions',
      'evaluatedAsset',
    ])
      expect(json).not.toContain(`"${key}"`);
  });
  it('identity binds comparison, profile and target, not the clock; digests change with their inputs', () => {
    const s = scenario();
    const target = targetOn(s, s.segA, s.A);
    const one = pipeline(s, { target }).decision;
    const two = pipeline(s, { target, createdAt: '2026-11-03T00:00:00.000Z' }).decision;
    expect(two.decisionId).toBe(one.decisionId);
    expect(two.decisionDigest).not.toBe(one.decisionDigest);
    expect(pipeline(s, { target }).decision).toEqual(one);
    const moved = targetOn(s, s.segA, s.A);
    moved.request.targetSnapshot.timelineRevision = 5;
    expect(pipeline(s, { target: moved }).decision.decisionDigest).not.toBe(one.decisionDigest);
    const mismatched = scenario({ seconds: 5 });
    expect(
      errorCode(() =>
        decideSegmentSelection({
          intent: mismatched.intent,
          shot: s.shot,
          profile: s.profile,
          comparison: pipeline(s).comparison,
          qc: s.qc,
          createdAt: CREATED_AT,
        }),
      ),
    ).toBe('INPUT_INVALID');
  });
});
