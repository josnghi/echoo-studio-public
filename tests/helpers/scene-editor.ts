import type {
  EditorAssemblyPin,
  EditorCommand,
  EditorOperation,
  TimelineDocumentV1 as Doc,
} from '../../packages/contracts/src/studio-editor';
import {
  commandFixture,
  coreDocument,
  setupOperations,
  type CommandFixture,
} from './editor-commands';
import { editorFixtureDigest, emptyEditorDocument } from './editor';

export const sceneHead = (h: CommandFixture, id: string) =>
  h.store.editorRead({ kind: 'timeline', id })!;
export const sceneDocument = (h: CommandFixture, id: string) =>
  sceneHead(h, id).data.document as Doc;
export function scenePin(h: CommandFixture, timelineId: string): EditorAssemblyPin {
  const t = sceneHead(h, timelineId),
    assemblyId = String(t.data.assembly_id);
  return {
    assemblyId,
    assemblyRevision: h.store.editorRead({ kind: 'assembly', id: assemblyId })!.revision,
    timelineId,
    timelineRevision: t.revision,
  };
}
export function sceneEnvelope(
  h: CommandFixture,
  id: string,
  commandId: string,
  operations: EditorOperation[],
): EditorCommand {
  const t = sceneHead(h, id);
  return {
    schemaVersion: 1,
    actorKind: 'fixture',
    commandId,
    timelineId: id,
    expectedTimelineRevision: t.revision,
    expectedHistoryCursorId: t.data.history_cursor_id as string | null,
    operations,
  };
}
export const sceneEdit = (
  h: CommandFixture,
  id: string,
  commandId: string,
  operations: EditorOperation[],
) => h.store.editorCommand(sceneEnvelope(h, id, commandId, operations), 'scene-test');
export function sceneAssembly(h: CommandFixture, ownerId: string, id: string) {
  const owner = h.store.editorRead({ kind: 'owner', id: ownerId })!;
  h.store.editorCreate(
    {
      ...h.base,
      commandId: id,
      id,
      kind: 'assembly',
      ownerId,
      expectedOwnerRevision: owner.revision,
      title: id,
    },
    'scene-test',
  );
  const timelineId = `${id}_timeline`;
  h.store.editorCreate(
    {
      ...h.base,
      commandId: timelineId,
      id: timelineId,
      kind: 'timeline',
      assemblyId: id,
      expectedAssemblyRevision: 1,
      document: emptyEditorDocument(),
    },
    'scene-test',
  );
  return timelineId;
}
export function sceneInsertion(
  h: CommandFixture,
  parent: string,
  child: string,
  destinationFrame: string,
): EditorOperation {
  return {
    kind: 'insertAssemblyRevision',
    child: scenePin(h, child),
    destinationFrame,
    targetTracks: [...sceneDocument(h, child).tracks]
      .sort((a, b) => a.order - b.order)
      .map((t, i) => ({ childTrackId: t.id, order: sceneDocument(h, parent).tracks.length + i })),
  };
}
export const sceneMove = (
  d: Doc,
  shifts: Array<{ ids: string[]; delta: bigint }>,
): EditorOperation => {
  const moves = shifts.flatMap(({ ids, delta }) =>
    d.clips
      .filter((c) => !c.archived && ids.includes(c.id))
      .map((c) => ({
        clipId: c.id,
        trackId: c.trackId,
        startFrame: (BigInt(c.startFrame) + delta).toString(),
      })),
  );
  return {
    kind: 'move',
    moves,
    linkedClipIds: moves.map((m) => m.clipId),
    rippleTrackIds: [],
    rippleFromFrame: '0',
    rippleDeltaFrames: '0',
  };
};
export const sceneReservation = (id: string, frame: string, endFrame: string): EditorOperation => ({
  kind: 'addMarker',
  marker: {
    id,
    revision: 1,
    archived: false,
    frame,
    endFrame,
    category: 'edit',
    label: `Giữ chỗ · ${id}`,
    reservesTime: true,
  },
});

/** P10 construction only: owner → empty assembly/timeline → explicit pinned insertions. */
export async function sceneFixture(count = 3) {
  const h = await commandFixture();
  try {
    const shots: string[] = [];
    for (let i = 0; i < count; i++) {
      let ownerId = 'owner';
      if (i > 0) {
        const shot = await h.app.studioShotSave({
          contentId: h.content.id,
          sceneOrder: 1,
          fields: {
            visualDescription: `Shot ${i + 1}`,
            durationSeconds: 3,
            camera: '',
            dialogue: '',
            voiceOver: '',
            onScreenText: '',
            storyboardPrompt: '',
            generationNotes: '',
          },
        });
        ownerId = `shot_${i}_owner`;
        h.store.editorCreate(
          {
            ...h.base,
            commandId: ownerId,
            id: ownerId,
            kind: 'owner',
            workspaceId: 'workspace',
            contentId: h.content.id,
            scope: 'shot',
            sceneOrder: 1,
            shotId: shot.shotId,
          },
          'scene-test',
        );
      }
      const timeline = i === 0 ? 'timeline' : sceneAssembly(h, ownerId, `shot_${i}`);
      const d = coreDocument(4);
      d.tracks = [d.tracks[0]!, d.tracks[2]!].map((t, n) => ({
        ...t,
        id: `s${i}_t${n}`,
        order: n,
      }));
      d.clips = [d.clips[0]!, d.clips[2]!].map((c, n) => ({
        ...c,
        id: `s${i}_c${n}`,
        trackId: d.tracks[n]!.id,
        linkedGroupId: `s${i}_av`,
        segmentId: i === 0 ? `segment_${n ? 'audio' : 'video'}` : `s${i}_segment_${n}`,
      }));
      d.linkedGroups = [{ id: `s${i}_av`, clipIds: d.clips.map((c) => c.id) }];
      if (i > 0)
        for (const n of [0, 1]) {
          const kind = n ? 'audio' : 'video',
            id = `s${i}_segment_${n}`;
          h.store.editorCreate(
            {
              ...h.base,
              commandId: id,
              id,
              kind: 'segment',
              ownerId,
              sourceId: `source_${kind}`,
              probeProfileDigest: editorFixtureDigest,
              sha256: editorFixtureDigest,
              inPTS: '0',
              outPTS: n ? '480000' : '300',
              timebase: { num: 1, den: n ? 48000 : 30 },
              streams: [0],
            },
            'scene-test',
          );
        }
      sceneEdit(h, timeline, `setup_${i}`, setupOperations(d));
      h.root({
        kind: 'setActiveAssembly',
        ownerId,
        expectedOwnerRevision: h.store.editorRead({ kind: 'owner', id: ownerId })!.revision,
        assemblyId: scenePin(h, timeline).assemblyId,
        expectedAssemblyRevision: 1,
      });
      shots.push(timeline);
    }
    h.store.editorCreate(
      {
        ...h.base,
        commandId: 'scene_owner',
        id: 'scene_owner',
        kind: 'owner',
        workspaceId: 'workspace',
        contentId: h.content.id,
        scope: 'scene',
        sceneOrder: 1,
        shotId: null,
      },
      'scene-test',
    );
    const parent = sceneAssembly(h, 'scene_owner', 'scene');
    for (const [i, child] of shots.entries())
      sceneEdit(h, parent, `insert_${i}`, [sceneInsertion(h, parent, child, String(i * 90))]);
    return { h, parent, shots };
  } catch (error) {
    h.close();
    throw error;
  }
}
