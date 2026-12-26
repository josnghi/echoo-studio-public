import type {
  EditorAssemblyPin,
  EditorOperation,
  FilmDocumentV1,
} from '../../packages/contracts/src/studio-editor';
import { commandFixture, coreDocument, setupOperations } from './editor-commands';
import { emptyEditorDocument } from './editor';

export async function filmEditorFixture(
  options: Parameters<typeof commandFixture>[0] = {},
  sceneCount = 1,
) {
  const h = await commandFixture(options, sceneCount);
  let sequence = 0;
  const command = (
    timelineId: string,
    operations: EditorOperation[],
    commandId = `film_edit_${++sequence}`,
  ) => {
    const head = h.store.editorRead({ kind: 'timeline', id: timelineId })!;
    return h.store.editorCommand(
      {
        schemaVersion: 1,
        commandId,
        actorKind: 'fixture',
        timelineId,
        expectedTimelineRevision: head.revision,
        expectedHistoryCursorId: head.data.history_cursor_id as string | null,
        operations,
      },
      'corr',
    );
  };
  const sceneOwner = 'scene_owner';
  h.store.editorCreate(
    {
      ...h.base,
      commandId: sceneOwner,
      id: sceneOwner,
      kind: 'owner',
      workspaceId: 'workspace',
      contentId: h.content.id,
      scope: 'scene',
      sceneOrder: 1,
      shotId: null,
    },
    'corr',
  );
  const scene = (name: string, durationFrames = '30') => {
    h.store.editorCreate(
      {
        ...h.base,
        commandId: `assembly_${name}`,
        id: `a_${name}`,
        kind: 'assembly',
        ownerId: sceneOwner,
        expectedOwnerRevision: h.store.editorRead({ kind: 'owner', id: sceneOwner })!.revision,
        title: name,
      },
      'corr',
    );
    h.store.editorCreate(
      {
        ...h.base,
        commandId: `timeline_${name}`,
        id: name,
        kind: 'timeline',
        assemblyId: `a_${name}`,
        expectedAssemblyRevision: 1,
        document: emptyEditorDocument(),
      },
      'corr',
    );
    const d = coreDocument(1);
    d.clips[0]!.durationFrames = durationFrames;
    d.clips[0]!.sourceOutPTS = durationFrames;
    command(name, setupOperations(d));
    return pin(name);
  };
  const pin = (name: string): EditorAssemblyPin => {
    const head = h.store.editorRead({ kind: 'timeline', id: name })!;
    const snap = head.data.snapshot as { assembly_id: string; assembly_revision: number };
    return {
      assemblyId: snap.assembly_id,
      assemblyRevision: snap.assembly_revision,
      timelineId: name,
      timelineRevision: head.revision,
    };
  };
  const activate = (p: EditorAssemblyPin) =>
    h.root({
      kind: 'setActiveAssembly',
      ownerId: sceneOwner,
      expectedOwnerRevision: h.store.editorRead({ kind: 'owner', id: sceneOwner })!.revision,
      assemblyId: p.assemblyId,
      expectedAssemblyRevision: p.assemblyRevision,
    });
  const create = (id = `film_create_${++sequence}`) => {
    const result = h.store.editorRootCommand(
      {
        schemaVersion: 1,
        commandId: id,
        actorKind: 'fixture',
        kind: 'createFilmFromScenes',
        workspaceId: 'workspace',
        contentId: h.content.id,
        title: id,
        output: emptyEditorDocument().output,
      },
      'corr',
    );
    return result.filmAssembly!;
  };
  const doc = (timelineId: string): FilmDocumentV1 =>
    h.store.editorRead({ kind: 'film', id: timelineId })!.data.document as FilmDocumentV1;
  const invariant = (timelineId: string) => {
    const revisions = h.db
      .prepare(
        'SELECT revision,document_json FROM studio_timeline_revisions WHERE timeline_id=? ORDER BY revision',
      )
      .all(timelineId);
    for (const revision of revisions) {
      const document = JSON.parse(String(revision.document_json)) as FilmDocumentV1;
      const actual = h.db
        .prepare(
          'SELECT ref_id,ordinal,start_frame,scene_assembly_id,scene_assembly_revision,scene_timeline_id,scene_timeline_revision FROM studio_film_revision_refs WHERE timeline_id=? AND timeline_revision=? ORDER BY ordinal',
        )
        .all(timelineId, Number(revision.revision));
      const expected = document.refs.map((r, ordinal) => ({
        ref_id: r.refId,
        ordinal,
        start_frame: Number(r.startFrame),
        scene_assembly_id: r.pin.assemblyId,
        scene_assembly_revision: r.pin.assemblyRevision,
        scene_timeline_id: r.pin.timelineId,
        scene_timeline_revision: r.pin.timelineRevision,
      }));
      if (JSON.stringify(actual) !== JSON.stringify(expected))
        throw new Error('Film ref invariant failed');
    }
  };
  return {
    h,
    scene,
    activate,
    create,
    command,
    doc,
    pin,
    invariant,
    sceneOwner,
    close: () => h.close(),
  };
}
