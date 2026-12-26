import type { EditorLibraryImportedSourceView } from '../../../../packages/loopback-transport/src/contracts/index';
import type { EditorStageController } from '../useEditorStage';
import { importedSegmentIdentity } from '../import-audio';

export async function ensureImportedAudioSegment(
  commands: EditorStageController['commands'],
  ownerId: string,
  source: EditorLibraryImportedSourceView,
) {
  const audio = source.probe.streams.find((stream) => stream.kind === 'audio');
  if (!audio?.endPTS)
    throw Object.assign(new Error('EDITOR_SOURCE_UNAVAILABLE'), {
      code: 'EDITOR_SOURCE_UNAVAILABLE',
    });
  const id = await importedSegmentIdentity(ownerId, source.sourceId);
  let segment = source.segments.find(
    (s) =>
      s.ownerId === ownerId &&
      !s.archived &&
      s.inPTS === '0' &&
      s.outPTS === audio.endPTS &&
      s.timebase?.num === audio.timebase.num &&
      s.timebase.den === audio.timebase.den &&
      s.streams?.length === 1 &&
      s.streams[0] === audio.index,
  );
  if (!segment) {
    const created = (await commands.run({
      route: 'create',
      input: {
        schemaVersion: 1,
        actorKind: 'person',
        commandId: `create_${id}`,
        kind: 'segment',
        id,
        expectedRevision: 0,
        ownerId,
        sourceId: source.sourceId,
        probeProfileDigest: source.probe.profileDigest,
        sha256: source.sha256,
        inPTS: '0',
        outPTS: audio.endPTS,
        timebase: audio.timebase,
        streams: [audio.index],
      },
    })) as { id: string; revision: number };
    segment = { segmentId: created.id, revision: created.revision, ownerId, archived: false };
  }
  return segment;
}
