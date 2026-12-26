import type { EditorProbe, TimelineDocumentV1 } from '../../packages/contracts/src/studio-editor';

export const editorFixtureDigest = 'a'.repeat(64);
export const editorFixtureProbe = (kind: 'audio' | 'video' = 'video'): EditorProbe => ({
  profileDigest: editorFixtureDigest,
  resultDigest: 'b'.repeat(64),
  toolDigest: 'c'.repeat(64),
  evidence: 'trusted_fixture',
  status: 'supported',
  containerDuration: kind === 'video' ? '300' : '480000',
  streams: [
    {
      index: 0,
      kind,
      originPTS: '-30',
      timebase: { num: 1, den: kind === 'video' ? 30 : 48000 },
      endPTS: kind === 'video' ? '300' : '480000',
      framePTS: kind === 'video' ? Array.from({ length: 300 }, (_, i) => String(i)) : [],
      keyframePTS: kind === 'video' ? ['0', '90', '180'] : [],
      indexRef: null,
      durationEvidence: 'fixture_verified',
    },
  ],
});
export function emptyEditorDocument(): TimelineDocumentV1 {
  return {
    schemaVersion: 1,
    output: {
      presetId: 'vertical',
      presetVersion: 1,
      fps: { num: 30, den: 1 },
      width: 1080,
      height: 1920,
      sampleRate: 48000,
      quantization: 'first_frame_at_or_after',
    },
    tracks: [],
    clips: [],
    linkedGroups: [],
    markers: [],
    ducking: [],
    transitions: [],
    compositionGroups: [],
  };
}
export function multitrackEditorDocument(count = 48): TimelineDocumentV1 {
  const d = emptyEditorDocument();
  for (let i = 0; i < 4; i++)
    d.tracks.push({
      id: `track_${i}`,
      revision: 1,
      archived: false,
      kind: i < 2 ? 'video' : 'audio',
      order: i,
      enabled: true,
      locked: false,
      compositionGroupId: null,
      gainDb: 0,
      muted: false,
      fades: { in: null, out: null },
      audioRole: i === 2 ? 'dialogue' : i === 3 ? 'music' : 'source',
      opacityFades: { in: null, out: null },
    });
  for (let i = 0; i < count; i++) {
    const t = i % 4;
    d.clips.push({
      id: `clip_${i}`,
      revision: 1,
      archived: false,
      trackId: `track_${t}`,
      segmentId: t < 2 ? 'segment_video' : 'segment_audio',
      segmentRevision: 1,
      sourceInPTS: '0',
      sourceOutPTS: t < 2 ? '90' : '144000',
      startFrame: String(Math.floor(i / 4) * 90),
      durationFrames: '90',
      streams: [0],
      lanes: t < 2 ? ['video'] : ['audio'],
      linkedGroupId: null,
      splitFromClipId: null,
      compositionGroupId: null,
      enabled: true,
      locked: false,
      speed: { num: 1, den: 1 },
      gainDb: 0,
      muted: false,
      fades: { in: null, out: null },
      audioRole: t === 2 ? 'dialogue' : t === 3 ? 'music' : 'source',
      opacityFades: { in: null, out: null },
      fit: { mode: 'contain', crop: { x: 0, y: 0, width: 1, height: 1 }, background: '#000000' },
      origin: null,
    });
  }
  if (count >= 8) {
    d.compositionGroups.push({
      id: 'composition',
      offsetFrames: '0',
      childAssemblyId: 'assembly_child',
      childAssemblyRevision: 1,
      childTimelineId: 'child',
      childTimelineRevision: 1,
      mapping: { clips: [], tracks: [], links: [], transitions: [] },
    });
    d.clips[0]!.linkedGroupId = 'link';
    d.clips[2]!.linkedGroupId = 'link';
    d.linkedGroups.push({ id: 'link', clipIds: ['clip_0', 'clip_2'] });
    d.clips[2]!.fades.in = { length: '240', unit: 'samples', curve: 'equal_power' };
    d.tracks[3]!.gainDb = -6;
    d.ducking.push({
      id: 'duck',
      enabled: true,
      destinations: [{ kind: 'track', id: 'track_3' }],
      dialogueSources: [{ kind: 'track', id: 'track_2' }],
      profile: {
        id: 'duck_profile',
        version: 1,
        thresholdDb: -24,
        ratio: 4,
        attackMs: 10,
        releaseMs: 150,
        rangeDb: 12,
      },
    });
    d.transitions.push({
      id: 'xfade',
      kind: 'video',
      fromClipId: 'clip_0',
      toClipId: 'clip_4',
      presetId: 'dissolve',
      presetVersion: 1,
      verificationDigest: editorFixtureDigest,
      durationFrames: '6',
      fromHandleFrames: '6',
      toHandleFrames: '6',
      parameters: { direction: null, softness: null },
    });
    d.transitions.push({
      id: 'audio_fade',
      kind: 'audio_crossfade',
      fromClipId: 'clip_2',
      toClipId: 'clip_6',
      durationSamples: '960',
      fromHandleSamples: '960',
      toHandleSamples: '960',
      curve: 'equal_power',
    });
    d.markers.push({
      id: 'marker',
      revision: 1,
      archived: false,
      frame: '0',
      endFrame: '90',
      label: 'Synthetic',
      category: 'edit',
    });
  }
  return d;
}
