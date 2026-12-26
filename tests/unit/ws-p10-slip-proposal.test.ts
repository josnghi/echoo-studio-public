import { describe, expect, it } from 'vitest';
import {
  makeIntent,
  makeTake,
  makeSegment,
  makeShot,
  makeQC,
  makeTarget,
  withLinkedAudio,
  CREATED_AT,
} from '../fixtures/m09d/builders';
import {
  buildSegmentCandidates,
  buildSelectionProfile,
} from '../../packages/domain/src/segment-candidates';
import { compareTakes } from '../../packages/domain/src/take-comparison';
import { decideSegmentSelection } from '../../packages/domain/src/director-decision';
import { editorSha256 } from '../../packages/domain/src/editor-canonical';
import { timelineExtent } from '../../packages/domain/src/editor';
import { simulateEditorCommands } from '../../packages/domain/src/editor-commands';

function fixture(seconds = 8) {
  const intent = makeIntent({ seconds });
  const take = makeTake({ name: 'run7', seconds: 9, tb: { num: 1, den: 12288 } });
  const segment = makeSegment(take, 'segment_run7');
  segment.streams = [0, 1];
  const shot = makeShot([take], [segment], { choice: null });
  const profile = buildSelectionProfile();
  const qc = [makeQC(take, intent, { black: 'black_start:0 black_end:0.5 black_duration:0.5' })];
  const target = withLinkedAudio(
    makeTarget(segment, [{ take, segment }], {
      profileDigest: profile.profileDigest,
      clip: { sourceOutPTS: '98304', durationFrames: '192' },
    }),
    { streams: [1] },
  );
  const document = target.request.targetSnapshot.document;
  const simulate = (operations: Parameters<typeof simulateEditorCommands>[1], streams = [0, 1]) =>
    simulateEditorCommands(
      document,
      operations,
      () => segment.timebase,
      () => 'unused',
      () => ({ ...segment, streams }),
    );
  return { intent, shot, profile, qc, target, document, simulate };
}
describe('WS-P10 Run 7 slip', () => {
  it('existing same-segment replaceTake preserves the linked slot and still validates span and streams', () => {
    const f = fixture();
    const operation = {
      kind: 'replaceTake' as const,
      clipId: f.target.clipId,
      segmentId: 'segment_run7',
      segmentRevision: 1,
      sourceInPTS: '6144',
      preservePositionAndDuration: true as const,
    };
    const before = editorSha256(f.document);
    expect(
      f
        .simulate([operation])
        .document.clips.map((c) => [c.sourceInPTS, c.sourceOutPTS, c.startFrame, c.durationFrames]),
    ).toEqual([
      ['6144', '104448', '0', '192'],
      ['6144', '104448', '0', '192'],
    ]);
    expect(() => f.simulate([{ ...operation, sourceInPTS: '24576' }])).toThrowError(
      expect.objectContaining({ code: 'EDITOR_REPLACEMENT_TOO_SHORT' }),
    );
    expect(() => f.simulate([operation], [0])).toThrowError(
      expect.objectContaining({ code: 'EDITOR_SOURCE_UNAVAILABLE' }),
    );
    expect(editorSha256(f.document)).toBe(before);
  });
  it('genuine shortening stays a scoped ripple trim and closes the gap', () => {
    const f = fixture(7);
    const result = buildSegmentCandidates(f);
    const comparison = compareTakes({ ...f, result });
    const decision = decideSegmentSelection({ ...f, comparison, createdAt: CREATED_AT });
    expect(decision.m07.kind).toBe('proposal');
    if (decision.m07.kind !== 'proposal') throw Error(JSON.stringify(decision.m07));
    expect(decision.m07.proposal.operations.map((op) => op.kind)).toEqual(['trim', 'trim']);
    for (const op of decision.m07.proposal.operations)
      expect(op).toMatchObject({ rippleTrackIds: ['track_a', 'track_v'] });
    const after = f.simulate(decision.m07.proposal.operations).document;
    expect(after.clips.map((c) => [c.startFrame, c.durationFrames])).toEqual([
      ['0', '168'],
      ['0', '168'],
    ]);
    expect(timelineExtent(after)).toBe(168n);
  });
  it('refuses a larger required slot rather than lengthening it with trims', () => {
    const f = fixture(8.5);
    const result = buildSegmentCandidates(f);
    const comparison = compareTakes({ ...f, result });
    const decision = decideSegmentSelection({ ...f, comparison, createdAt: CREATED_AT });
    expect(decision.m07).toEqual({ kind: 'none', reasons: ['target_duration_mismatch'] });
  });
  it('I5 emits exactly one same-segment slip for a clean equal-duration window', () => {
    const f = fixture();
    const result = buildSegmentCandidates(f);
    const comparison = compareTakes({ ...f, result });
    const decision = decideSegmentSelection({ ...f, comparison, createdAt: CREATED_AT });
    expect(decision.m07.kind).toBe('proposal');
    if (decision.m07.kind !== 'proposal') throw Error(JSON.stringify(decision.m07));
    expect(decision.m07.proposal.operations).toEqual([
      {
        kind: 'replaceTake',
        clipId: f.target.clipId,
        segmentId: 'segment_run7',
        segmentRevision: 1,
        sourceInPTS: '6144',
        preservePositionAndDuration: true,
      },
    ]);
    expect(timelineExtent(f.simulate(decision.m07.proposal.operations).document)).toBe(192n);
    expect(
      f
        .simulate(decision.m07.proposal.operations)
        .document.clips.map((c) => [c.sourceInPTS, c.sourceOutPTS, c.startFrame, c.durationFrames]),
    ).toEqual([
      ['6144', '104448', '0', '192'],
      ['6144', '104448', '0', '192'],
    ]);
  });
});
