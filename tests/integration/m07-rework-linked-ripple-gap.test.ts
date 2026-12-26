import { afterEach, describe, expect, it } from 'vitest';
import type {
  EditorOperation,
  EditorRootCommand,
  TimelineDocumentV1,
} from '../../packages/contracts/src/studio-editor';
import { commandFixture, type CommandFixture } from '../helpers/editor-commands';
import {
  editorFixtureDigest as digest,
  editorFixtureProbe,
  emptyEditorDocument,
} from '../helpers/editor';
import { shotCutClips } from '../../packages/contracts/src/editor-shot-cut';

const fixtures: CommandFixture[] = [];
afterEach(() => {
  for (const h of fixtures.splice(0)) h.close();
});
const person = { schemaVersion: 1 as const, actorKind: 'person' as const };
async function fixture() {
  const h = await commandFixture();
  fixtures.push(h);
  const probe = editorFixtureProbe('video');
  probe.streams.push({ ...editorFixtureProbe('audio').streams[0]!, index: 1 });
  h.store.editorImportFixture(
    {
      ...h.base,
      commandId: 'source_av',
      id: 'source_av',
      kind: 'importFixture',
      workspaceId: 'workspace',
      contentId: h.content.id,
      importedAssetId: 'asset_av',
      sha256: digest,
      mediaKind: 'video',
      mimeType: 'video/mp4',
      sizeBytes: 100,
      originalBasename: 'synthetic-av',
      provenance: { origin: 'synthetic_fixture', fixtureId: 'av' },
      probe,
    },
    'ripple_gap',
  );
  h.store.editorCreate(
    {
      ...h.base,
      commandId: 'segment_av',
      id: 'segment_av',
      kind: 'segment',
      ownerId: 'owner',
      sourceId: 'source_av',
      probeProfileDigest: digest,
      sha256: digest,
      inPTS: '0',
      outPTS: '300',
      timebase: { num: 1, den: 30 },
      streams: [0, 1],
    },
    'ripple_gap',
  );
  return h;
}
function cut(h: CommandFixture, id: string, segments: string[]) {
  const input: Extract<EditorRootCommand, { kind: 'createShotAssemblyFromSegments' }> = {
    ...person,
    commandId: id,
    kind: 'createShotAssemblyFromSegments',
    ownerId: 'owner',
    expectedOwnerRevision: 1,
    title: id,
    output: emptyEditorDocument().output,
    segments: segments.map((segmentId) => ({ segmentId, segmentRevision: 1 })),
  };
  return h.store.editorRootCommand(input, 'ripple_gap').shotAssembly!;
}
function document(h: CommandFixture, id: string) {
  return h.store.editorRead({ kind: 'timeline', id })!.data.document as TimelineDocumentV1;
}
function edit(
  h: CommandFixture,
  id: string,
  commandId: string,
  operation: EditorOperation | EditorOperation[],
) {
  const head = h.store.editorRead({ kind: 'timeline', id })!;
  return h.store.editorCommand(
    {
      ...person,
      commandId,
      timelineId: id,
      expectedTimelineRevision: head.revision,
      expectedHistoryCursorId: head.data.history_cursor_id as string | null,
      operations: Array.isArray(operation) ? operation : [operation],
    },
    'ripple_gap',
  );
}
describe('REWORK approved ripple across fully empty scoped tracks', () => {
  it('inserts a linked AV pair once at a silent boundary, shifting both existing lanes together', async () => {
    const h = await fixture(),
      c = cut(h, 'av_insert', ['segment_av', 'segment_video', 'segment_av']);
    const before = document(h, c.timelineId),
      video = before.tracks.find((t) => t.kind === 'video')!,
      audio = before.tracks.find((t) => t.kind === 'audio')!;
    const clips = shotCutClips({
      segmentId: 'segment_av',
      segmentRevision: 1,
      inPTS: '0',
      outPTS: '300',
      timebase: { num: 1, den: 30 },
      fps: before.output.fps,
      startFrame: '300',
      videoTrackId: video.id,
      audioTrackId: audio.id,
      streams: [
        { index: 0, kind: 'video' },
        { index: 1, kind: 'audio' },
      ],
      ids: { video: 'insert_video', audio: 'insert_audio', link: 'insert_link' },
    });
    edit(
      h,
      c.timelineId,
      'insert_pair',
      clips.map((clip, index) => ({
        kind: 'insert',
        clip,
        mode: index === 0 ? 'insert' : 'overwrite',
        rippleTrackIds: index === 0 ? before.tracks.map((t) => t.id) : [],
        overwriteClipIds: [],
      })),
    );
    const after = document(h, c.timelineId);
    expect(
      after.clips
        .filter((c) => c.lanes.includes('video'))
        .map((c) => c.startFrame)
        .sort((a, b) => Number(a) - Number(b)),
    ).toEqual(['0', '300', '600', '900']);
    expect(
      after.clips
        .filter((c) => c.lanes.includes('audio'))
        .map((c) => c.startFrame)
        .sort((a, b) => Number(a) - Number(b)),
    ).toEqual(['0', '300', '900']);
    expect(after.linkedGroups.find((g) => g.id === 'insert_link')?.clipIds).toEqual([
      'insert_video',
      'insert_audio',
    ]);
    expect(h.store.editorRead({ kind: 'segment', id: 'segment_av' })?.revision).toBe(1);
    edit(h, c.timelineId, 'undo_insert', { kind: 'undo' });
    expect(document(h, c.timelineId)).toEqual(before);
    edit(h, c.timelineId, 'redo_insert', { kind: 'redo' });
    h.reopen();
    expect(document(h, c.timelineId)).toEqual(after);
  });
  it('positive control: removes the middle clip of a silent-only sequence and butt-joins it', async () => {
    const h = await fixture();
    const c = cut(h, 'silent_cut', ['segment_video', 'segment_video', 'segment_video']);
    const d = document(h, c.timelineId),
      middle = d.clips[1]!;
    edit(h, c.timelineId, 'remove_silent', {
      kind: 'rippleDelete',
      clipIds: [middle.id],
      linkedClipIds: [middle.id],
      trackIds: [middle.trackId],
      startFrame: '300',
      endFrame: '600',
    });
    expect(document(h, c.timelineId).clips.map((v) => v.startFrame)).toEqual(['0', '300']);
  });
  it('removes the silent interval on both tracks, keeps AV in sync through undo/redo/reopen', async () => {
    const h = await fixture(),
      c = cut(h, 'mixed_cut', ['segment_av', 'segment_video', 'segment_av']);
    const d = document(h, c.timelineId),
      middle = d.clips.find((v) => v.segmentId === 'segment_video')!;
    expect(d.clips).toHaveLength(5);
    expect(d.linkedGroups).toHaveLength(2);
    const op: EditorOperation = {
      kind: 'rippleDelete',
      clipIds: [middle.id],
      linkedClipIds: [middle.id],
      trackIds: d.tracks.map((t) => t.id),
      startFrame: '300',
      endFrame: '600',
    };
    const before = h.snapshot();
    expect(() =>
      edit(h, c.timelineId, 'missing_audio', { ...op, trackIds: [middle.trackId] }),
    ).toThrowError(expect.objectContaining({ code: 'EDITOR_RIPPLE_SCOPE_REQUIRED' }));
    expect(h.snapshot()).toEqual(before);
    edit(h, c.timelineId, 'remove_middle', op);
    const after = document(h, c.timelineId);
    expect(after.clips.filter((v) => v.lanes.includes('video')).map((v) => v.startFrame)).toEqual([
      '0',
      '300',
    ]);
    expect(after.clips.filter((v) => v.lanes.includes('audio')).map((v) => v.startFrame)).toEqual([
      '0',
      '300',
    ]);
    expect(after.clips.every((v) => v.segmentRevision === 1)).toBe(true);
    edit(h, c.timelineId, 'undo_remove', { kind: 'undo' });
    expect(document(h, c.timelineId)).toEqual(d);
    h.reopen();
    expect(document(h, c.timelineId)).toEqual(d);
    edit(h, c.timelineId, 'redo_remove', { kind: 'redo' });
    expect(document(h, c.timelineId)).toEqual(after);
    h.reopen();
    expect(document(h, c.timelineId)).toEqual(after);
  });
  it.each(['unselected', 'partial', 'locked', 'no_selection'] as const)(
    'refuses %s and leaves every DB table unchanged',
    async (scenario) => {
      const h = await fixture(),
        c = cut(h, 'negative_cut', ['segment_av', 'segment_video', 'segment_av']);
      let d = document(h, c.timelineId);
      const middle = d.clips.find((v) => v.segmentId === 'segment_video')!;
      const audioTrack = d.tracks.find((t) => t.kind === 'audio')!;
      const extra = {
        ...structuredClone(d.clips.find((v) => v.lanes.includes('audio'))!),
        id: 'extra_audio',
        linkedGroupId: null,
        segmentRevision: 1,
        startFrame: '330',
        sourceOutPTS: '240',
        durationFrames: '240',
      };
      if (scenario === 'unselected' || scenario === 'partial')
        edit(h, c.timelineId, 'extra', {
          kind: 'insert',
          clip: extra,
          mode: 'overwrite',
          rippleTrackIds: [],
          overwriteClipIds: [],
        });
      if (scenario === 'locked')
        edit(h, c.timelineId, 'lock', {
          kind: 'setTrackState',
          trackId: audioTrack.id,
          locked: true,
          enabled: audioTrack.enabled,
          gainDb: audioTrack.gainDb,
          muted: audioTrack.muted,
          fades: audioTrack.fades,
          opacityFades: audioTrack.opacityFades,
          audioRole: audioTrack.audioRole,
        });
      d = document(h, c.timelineId);
      const op: EditorOperation = {
        kind: 'rippleDelete',
        ...(scenario === 'no_selection' ? {} : { clipIds: [middle.id] }),
        linkedClipIds:
          scenario === 'no_selection'
            ? []
            : scenario === 'partial'
              ? [middle.id, extra.id]
              : [middle.id],
        trackIds: d.tracks.map((t) => t.id),
        startFrame: '300',
        endFrame: '600',
      };
      if (scenario === 'partial' && op.kind === 'rippleDelete') op.clipIds = [middle.id, extra.id];
      const before = h.snapshot();
      expect(() => edit(h, c.timelineId, 'refuse', op)).toThrowError(
        expect.objectContaining({
          code: scenario === 'locked' ? 'EDITOR_TRACK_LOCKED' : 'EDITOR_RIPPLE_SCOPE_REQUIRED',
        }),
      );
      expect(h.snapshot()).toEqual(before);
    },
  );
});
