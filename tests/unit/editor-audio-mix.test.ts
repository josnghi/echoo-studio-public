import { videoTransition as videoPreset } from '../helpers/video-transitions';
import { describe, expect, it } from 'vitest';
import {
  type EditorOperation,
  type TimelineDocumentV1,
} from '../../packages/contracts/src/studio-editor';
import {
  parseEditorOperations,
  simulateEditorCommands,
} from '../../packages/domain/src/editor-commands';
import { validateTimelineDocument } from '../../packages/domain/src/editor';
import { flattenAssembly, removeComposition } from '../../packages/domain/src/editor-composition';
import { applyFilmOperations } from '../../packages/domain/src/editor-film';
import { coreDocument } from '../helpers/editor-commands';

export function audioDocument() {
  const d = coreDocument(4);
  d.clips = [
    d.clips[2]!,
    { ...d.clips[2]!, id: 'next', startFrame: '90', sourceInPTS: '4800', sourceOutPTS: '148800' },
  ];
  return d;
}
const transition = {
  id: 'crossfade',
  kind: 'audio_crossfade' as const,
  fromClipId: 'clip_2',
  toClipId: 'next',
  durationSamples: '4800',
  fromHandleSamples: '4800',
  toHandleSamples: '4800',
  curve: 'equal_power' as const,
};
const simulate = (d: TimelineDocumentV1, ops: EditorOperation[]) =>
  simulateEditorCommands(
    d,
    ops,
    () => ({ num: 1, den: 48000 }),
    (id, index, side) => `${id}_${index}_${side}`,
  ).document;
const set: EditorOperation = { kind: 'setTransition', transition };
function refused(fn: () => unknown, code: string) {
  expect(fn).toThrowError(expect.objectContaining({ code }));
}

describe('Gate M/T transition coexistence and lifecycle', () => {
  it('admits only canonical roles and keeps video identities reserved', () => {
    refused(
      () =>
        parseEditorOperations([
          { kind: 'setAudioRole', target: { kind: 'clip', id: 'clip_2' }, audioRole: 'effects' },
        ]),
      'EDITOR_DOCUMENT_INVALID',
    );
    expect(
      simulate(audioDocument(), [
        { kind: 'setAudioRole', target: { kind: 'clip', id: 'clip_2' }, audioRole: 'sfx' },
      ]).clips[0]!.audioRole,
    ).toBe('sfx');
    const d = audioDocument();
    d.transitions.push({
      id: transition.id,
      kind: 'video',
      fromClipId: 'clip_2',
      toClipId: 'next',
      presetId: 'p',
      presetVersion: 1,
      verificationDigest: 'a'.repeat(64),
      durationFrames: '1',
      fromHandleFrames: '1',
      toHandleFrames: '1',
      parameters: { direction: null, softness: null },
    });
    refused(() => simulate(d, [set]), 'EDITOR_FEATURE_UNSUPPORTED');
  });
  it('admits, upserts by pair, removes and rejects missing transition', () => {
    let d = simulate(audioDocument(), parseEditorOperations([set]));
    expect(d.transitions).toEqual([transition]);
    d = simulate(d, [
      {
        kind: 'setTransition',
        transition: { ...transition, id: 'updated', durationSamples: '2400' },
      },
    ]);
    expect(d.transitions).toHaveLength(1);
    expect(d.transitions[0]!.id).toBe('updated');
    d = simulate(d, [{ kind: 'removeTransition', transitionId: 'updated' }]);
    expect(d.transitions).toHaveLength(0);
    refused(
      () => simulate(d, [{ kind: 'removeTransition', transitionId: 'missing' }]),
      'EDITOR_NOT_FOUND',
    );
  });
  it('admits adjacent cross-Shot groups and refuses unrelated cross-track clips', () => {
    const d = audioDocument();
    d.clips[1]!.trackId = 'track_3';
    refused(() => simulate(d, [set]), 'EDITOR_DOCUMENT_INVALID');
    for (const [i, c] of d.clips.entries()) {
      const id = `group_${i}`;
      c.compositionGroupId = id;
      d.compositionGroups.push({
        id,
        offsetFrames: c.startFrame,
        childAssemblyId: 'child',
        childAssemblyRevision: 1,
        childTimelineId: 'child_t',
        childTimelineRevision: 1,
        mapping: { clips: [], tracks: [], links: [], transitions: [] },
      });
    }
    expect(simulate(d, [set]).transitions).toHaveLength(1);
    expect(validateTimelineDocument({ ...d, transitions: [transition] }).transitions).toHaveLength(
      1,
    );
  });
  it.each(['0', '200000', 'bad'])(
    'refuses invalid duration %s with the exact handle error',
    (durationSamples) => {
      refused(
        () =>
          simulate(
            audioDocument(),
            parseEditorOperations([
              { kind: 'setTransition', transition: { ...transition, durationSamples } },
            ]),
          ),
        'EDITOR_HANDLE_TOO_SHORT',
      );
      expect(simulate(audioDocument(), [set]).transitions).toHaveLength(1);
    },
  );
  it('refuses short declared handles, insufficient pre-source, nonadjacency and locked endpoints', () => {
    refused(
      () =>
        simulate(audioDocument(), [
          { kind: 'setTransition', transition: { ...transition, fromHandleSamples: '1' } },
        ]),
      'EDITOR_HANDLE_TOO_SHORT',
    );
    const d = audioDocument();
    d.clips[1]!.sourceInPTS = '0';
    refused(() => simulate(d, [set]), 'EDITOR_HANDLE_TOO_SHORT');
    d.clips[1]!.sourceInPTS = '4800';
    d.clips[1]!.startFrame = '91';
    refused(() => simulate(d, [set]), 'EDITOR_DOCUMENT_INVALID');
    d.clips[1]!.startFrame = '90';
    d.clips[1]!.locked = true;
    refused(() => simulate(d, [set]), 'EDITOR_TRACK_LOCKED');
    d.clips[1]!.locked = false;
    expect(simulate(d, [set]).transitions).toHaveLength(1);
  });
  it('admits registered video transitions and preserves audio on the same boundary', () => {
    const d = audioDocument();
    d.tracks.find((t) => t.id === 'track_2')!.kind = 'video';
    for (const c of d.clips) c.lanes = ['video', 'audio'];
    const video = {
      id: 'video',
      kind: 'video' as const,
      fromClipId: 'clip_2',
      toClipId: 'next',
      presetId: 'dissolve',
      presetVersion: 1,
      verificationDigest: 'a'.repeat(64),
      durationFrames: '6',
      fromHandleFrames: '6',
      toHandleFrames: '6',
      parameters: { direction: null, softness: null },
    };
    // Audio timebase: three video frames require 4800 source ticks.
    const both = simulate(
      d,
      parseEditorOperations([set, { kind: 'setTransition', transition: video }]),
    );
    expect(both.transitions.map((t) => t.kind)).toEqual(['audio_crossfade', 'video']);
    expect(
      simulate(both, [{ kind: 'removeTransition', transitionId: 'video' }]).transitions,
    ).toEqual([transition]);
    refused(
      () =>
        parseEditorOperations([
          { kind: 'setTransition', transition: { ...video, presetId: 'external' } },
        ]),
      'EDITOR_FEATURE_UNSUPPORTED',
    );
    refused(
      () =>
        simulate(d, [{ kind: 'setTransition', transition: { ...video, id: transition.id } }, set]),
      'EDITOR_FEATURE_UNSUPPORTED',
    );
  });
  it.each(['0', 'bad', '91'])(
    'maps invalid video duration %s to the exact handle error',
    (durationFrames) => {
      const d = audioDocument();
      d.tracks.find((t) => t.id === 'track_2')!.kind = 'video';
      for (const c of d.clips) c.lanes = ['video', 'audio'];
      const valid = videoPreset('clip_2', 'next', '6');
      expect(
        simulate(d, parseEditorOperations([{ kind: 'setTransition', transition: valid }]))
          .transitions,
      ).toHaveLength(1);
      refused(
        () =>
          simulate(
            d,
            parseEditorOperations([
              { kind: 'setTransition', transition: videoPreset('clip_2', 'next', durationFrames) },
            ]),
          ),
        'EDITOR_HANDLE_TOO_SHORT',
      );
      refused(
        () =>
          simulate(d, [{ kind: 'setTransition', transition: { ...valid, fromHandleFrames: '1' } }]),
        'EDITOR_HANDLE_TOO_SHORT',
      );
    },
  );
  it.each<EditorOperation>([
    { kind: 'delete', clipIds: ['next'], linkedClipIds: ['next'] },
    {
      kind: 'trim',
      clipId: 'clip_2',
      edge: 'out',
      sourceInPTS: '0',
      sourceOutPTS: '139200',
      rippleTrackIds: [],
    },
    {
      kind: 'move',
      moves: [{ clipId: 'next', trackId: 'track_2', startFrame: '91' }],
      linkedClipIds: ['next'],
      rippleTrackIds: [],
      rippleFromFrame: '0',
      rippleDeltaFrames: '0',
    },
    { kind: 'split', clipId: 'next', frame: '120' },
    { kind: 'archiveTrack', trackId: 'track_2', removeClipIds: ['clip_2', 'next'] },
  ])('cleans crossfades after $kind', (op) => {
    const d = simulate(audioDocument(), [set]);
    expect(d.transitions).toHaveLength(1);
    expect(simulate(d, [op]).transitions).toHaveLength(0);
  });
  it('composition removal prunes parent crossfade and ducking references', () => {
    const child = audioDocument();
    child.tracks = child.tracks.filter((t) => t.id === 'track_2');
    child.clips = [child.clips[0]!];
    child.clips[0]!.audioRole = child.tracks[0]!.audioRole = 'dialogue';
    const placed = flattenAssembly(
      coreDocument(),
      child,
      {
        child: { assemblyId: 'a', assemblyRevision: 1, timelineId: 't', timelineRevision: 1 },
        destinationFrame: '0',
        targetTracks: [{ childTrackId: 'track_2', order: 4 }],
      },
      (kind, id) => `${kind}_${id}`,
    ).document;
    const music = {
      ...child.tracks[0]!,
      id: 'music',
      compositionGroupId: null,
      order: 5,
      audioRole: 'music' as const,
    };
    placed.tracks.push(music);
    placed.ducking.push({
      id: 'duck',
      enabled: true,
      dialogueSources: [
        { kind: 'track', id: placed.tracks.find((t) => t.compositionGroupId !== null)!.id },
      ],
      destinations: [{ kind: 'track', id: music.id }],
      profile: {
        id: 'p',
        version: 1,
        thresholdDb: -30,
        ratio: 4,
        attackMs: 10,
        releaseMs: 100,
        rangeDb: 12,
      },
    });
    expect(placed.ducking).toHaveLength(1);
    const removed = removeComposition(placed, placed.compositionGroups[0]!);
    expect(removed.ducking).toHaveLength(0);
    expect(validateTimelineDocument(removed)).toBeTruthy();
  });
  it('Film refuses crossfades and cleans endpoint removal while retaining Scene-key routes', () => {
    const local = audioDocument();
    local.tracks = local.tracks.filter((t) => t.kind === 'audio');
    local.clips[0]!.audioRole = 'dialogue';
    local.clips[1]!.audioRole = 'music';
    const { output, tracks, clips, linkedGroups, markers, ducking } = local;
    const base = {
      schemaVersion: 1 as const,
      output,
      tracks,
      clips,
      linkedGroups,
      markers,
      ducking,
    };
    const film = { ...base, documentKind: 'film' as const, refs: [] };
    const resolve = () => audioDocument();
    refused(
      () =>
        applyFilmOperations(
          film,
          [set],
          resolve,
          () => ({ num: 1, den: 48000 }),
          (id) => id,
        ),
      'EDITOR_FEATURE_UNSUPPORTED',
    );
    const route = {
      id: 'duck',
      enabled: true,
      dialogueSources: [{ kind: 'clip' as const, id: 'clip_2' }],
      destinations: [{ kind: 'clip' as const, id: 'next' }],
      profile: {
        id: 'p',
        version: 1,
        thresholdDb: -30,
        ratio: 4,
        attackMs: 10,
        releaseMs: 100,
        rangeDb: 12,
      },
    };
    const withRoute = applyFilmOperations(
      film,
      [{ kind: 'setDucking', route }],
      resolve,
      () => ({ num: 1, den: 48000 }),
      (id) => id,
    ).document;
    expect(withRoute.ducking).toHaveLength(1);
    const removed = applyFilmOperations(
      withRoute,
      [{ kind: 'delete', clipIds: ['next'], linkedClipIds: ['next'] }],
      resolve,
      () => ({ num: 1, den: 48000 }),
      (id) => id,
    ).document;
    expect(removed.ducking).toHaveLength(0);
  });
});
