import type { CommandFixture } from './editor-commands';
import type {
  EditorProbe,
  TimelineDocumentV1,
  EditorOperation,
} from '../../packages/contracts/src/studio-editor';
import { editorFixtureProbe } from './editor';

export type QcShotVariant = 'primary_two' | 'primary_single' | 'non_primary';

/** I4/I5/I6 share explicit flag-based selection; default coverage still exercises the second shot. */
export async function importDirectorQcShot(
  h: Pick<CommandFixture, 'app' | 'store' | 'content'>,
  seconds: number,
  variant: QcShotVariant = 'non_primary',
) {
  const selected = {
    duration_sec: seconds,
    visual_description: 'Synthetic QC',
    director: { audio_intent: 'silent_visual_only' },
  };
  const sibling = { duration_sec: 8, visual_description: 'Synthetic sibling' };
  const shots =
    variant === 'primary_single'
      ? [selected]
      : variant === 'primary_two'
        ? [selected, sibling]
        : [sibling, selected];
  await h.app.studioScriptImport({
    mode: 'commit',
    contentId: h.content.id,
    strategy: 'replace',
    expectedScriptRevision: h.store.getKocScript(h.content.scriptId)!.revision,
    acceptedCharacterIdsBySceneOrder: {},
    sourceText: JSON.stringify({
      schema_version: 'echoo-script-v2',
      content: { title: 'QC synthetic', summary: '', media_type: 'video' },
      scenes: [
        {
          order: 1,
          title: 'Synthetic',
          shots: shots.map((shot, i) => ({ order: i + 1, ...shot })),
        },
      ],
    }),
  });
  const shot = h.store
    .listStudioShots(h.content.id, 1)
    .find((s) => s.isPrimary === (variant !== 'non_primary'));
  if (!shot) throw Error('QC fixture shot missing');
  return shot;
}

/** Recorded-shape metadata only: 8 s, 192 video frames at 24 fps, video clock 90 kHz + native audio. */
export function p8Probe(): EditorProbe {
  const probe = editorFixtureProbe();
  probe.evidence = 'ffprobe';
  probe.containerDuration = '8000000';
  probe.containerTimebase = { num: 1, den: 1000000 };
  Object.assign(probe.streams[0]!, {
    originPTS: '0',
    timebase: { num: 1, den: 90000 },
    endPTS: '720000',
    framePTS: Array.from({ length: 192 }, (_, i) => String(i * 3750)),
    keyframePTS: ['0', '180000', '360000', '540000'],
    durationEvidence: 'probe_verified',
    width: 360,
    height: 640,
    fps: { num: 24, den: 1 },
  });
  probe.streams.push({
    ...editorFixtureProbe('audio').streams[0]!,
    index: 1,
    originPTS: '0',
    endPTS: '384000',
    durationEvidence: 'probe_verified',
    sampleRate: 48000,
    channels: 2,
  });
  return probe;
}

export function p8Document(doc: TimelineDocumentV1) {
  doc.output.fps = { num: 24, den: 1 };
  const video = doc.clips[0]!;
  video.sourceOutPTS = '675000';
  video.durationFrames = '180';
  video.linkedGroupId = 'p8_av';
  doc.clips.push({ ...video, id: 'p8_audio', trackId: 'track_2', streams: [1], lanes: ['audio'] });
  return doc;
}

/** Mirror the pilot's remove/re-add, recut, then explicit remove/re-add onto segment revision 2/r6. */
export function recutP8(h: Pick<CommandFixture, 'store' | 'base'>) {
  const head = () => h.store.editorRead({ kind: 'timeline', id: 'qc_timeline' })!;
  const doc = structuredClone(head().data.document) as TimelineDocumentV1;
  let sequence = 0;
  const command = (operations: EditorOperation[]) =>
    h.store.editorCommand(
      {
        schemaVersion: 1,
        commandId: 'p8_edit_' + String(++sequence),
        actorKind: 'person',
        timelineId: 'qc_timeline',
        expectedTimelineRevision: head().revision,
        expectedHistoryCursorId: head().data.history_cursor_id as string,
        operations,
      },
      'p8',
    );
  const remove = (): EditorOperation => ({
    kind: 'delete',
    clipIds: doc.clips.map((c) => c.id),
    linkedClipIds: doc.clips.map((c) => c.id),
  });
  const insert = (revision: number): EditorOperation[] =>
    doc.clips.map((c) => ({
      kind: 'insert',
      mode: 'overwrite',
      overwriteClipIds: [],
      rippleTrackIds: [],
      clip: {
        ...c,
        segmentRevision: revision,
        sourceOutPTS: revision === 2 ? '720000' : '675000',
        durationFrames: revision === 2 ? '192' : '180',
      },
    }));
  command([remove()]);
  command(insert(1));
  const segment = h.store.editorRead({ kind: 'segment', id: 'qc_segment' })!;
  const snapshot = segment.data.snapshot as {
    source_id: string;
    probe_profile_digest: string;
    asset_digest: string;
  };
  h.store.editorRootCommand(
    {
      schemaVersion: 1,
      kind: 'reviseSegment',
      commandId: 'p8_recut',
      actorKind: 'person',
      segmentId: segment.id,
      expectedSegmentRevision: 1,
      sourceId: snapshot.source_id,
      probeProfileDigest: snapshot.probe_profile_digest,
      sha256: snapshot.asset_digest,
      inPTS: '0',
      outPTS: '720000',
      timebase: { num: 1, den: 90000 },
      streams: [0, 1],
    },
    'p8',
  );
  return () => {
    command([remove()]);
    command(insert(2));
  };
}
