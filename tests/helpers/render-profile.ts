import { emptyEditorDocument } from './editor';
import { setupOperations } from './editor-commands';
import type { renderFixture } from './studio-render';
import type { TimelineDocumentV1 } from '../../packages/contracts/src/studio-editor';
import { editorDuration } from '../../packages/domain/src/editor';
import type { RenderPrepareRequest } from '../../packages/contracts/src/editor-render';

/** New fixture documents only; never changes any pinned production document. */
export function profileTimeline(
  f: Omit<Awaited<ReturnType<typeof renderFixture>>, 'request'> & {
    request: () => RenderPrepareRequest;
  },
  output: TimelineDocumentV1['output'],
  scope: 'shot' | 'scene' | 'film' = 'shot',
  populated = true,
) {
  const key = `${scope}_${output.width}_${output.height}_${output.fps.num}_${output.fps.den}_${output.sampleRate}`;
  const base = {
    schemaVersion: 1 as const,
    expectedRevision: 0 as const,
    actorKind: 'fixture' as const,
  };
  const ownerId = scope === 'shot' ? 'owner' : `${key}_owner`;
  if (scope !== 'shot')
    f.h.store.editorCreate(
      {
        ...base,
        commandId: ownerId,
        id: ownerId,
        kind: 'owner',
        workspaceId: 'workspace',
        contentId: f.h.content.id,
        scope,
        sceneOrder: scope === 'scene' ? 1 : null,
        shotId: null,
      },
      'profile_test',
    );
  const owner = f.h.store.editorRead({ kind: 'owner', id: ownerId })!;
  const assemblyId = `${key}_assembly`,
    timelineId = `${key}_timeline`;
  f.h.store.editorCreate(
    {
      ...base,
      commandId: assemblyId,
      id: assemblyId,
      kind: 'assembly',
      ownerId,
      expectedOwnerRevision: owner.revision,
      title: key,
    },
    'profile_test',
  );
  const doc = { ...emptyEditorDocument(), output };
  f.h.store.editorCreate(
    {
      ...base,
      commandId: timelineId,
      id: timelineId,
      kind: 'timeline',
      assemblyId,
      expectedAssemblyRevision: 1,
      document: doc,
    },
    'profile_test',
  );
  if (populated) {
    const source = structuredClone(f.h.head().data.document as TimelineDocumentV1);
    for (const clip of source.clips) {
      const segment = f.h.store.editorRead({
        kind: 'segment',
        id: clip.segmentId,
        revision: clip.segmentRevision,
      })!.data.snapshot as Record<string, unknown>;
      clip.durationFrames = editorDuration(
        clip,
        { num: Number(segment.timebase_num), den: Number(segment.timebase_den) },
        output.fps,
      );
    }
    const operations =
      scope === 'scene'
        ? [
            {
              kind: 'insertAssemblyRevision' as const,
              child: f.request().pin,
              destinationFrame: '0',
              targetTracks: source.tracks.map((t) => ({ childTrackId: t.id, order: t.order })),
            },
          ]
        : setupOperations(source);
    f.h.store.editorCommand(
      {
        schemaVersion: 1,
        commandId: `${key}_insert`,
        actorKind: 'fixture',
        timelineId,
        expectedTimelineRevision: 1,
        expectedHistoryCursorId: null,
        operations,
      },
      'profile_test',
    );
  }
  const head = f.h.store.editorRead({ kind: 'timeline', id: timelineId })!;
  return {
    pin: {
      assemblyId,
      assemblyRevision: Number((head.data.snapshot as Record<string, unknown>).assembly_revision),
      timelineId,
      timelineRevision: head.revision,
    },
    presetId: 'auto' as const,
    presetVersion: 1 as const,
    outputRole: 'muxed' as const,
  };
}
