import type {
  EditorCommandResult,
  EditorLibraryAssemblyView,
  EditorLibrarySegmentView,
  EditorLibraryShotView,
  EditorLibraryImportedSourceView,
} from '../../../packages/loopback-transport/src/contracts/index';
import type { StudioContentView } from '../../../packages/loopback-transport/src/contracts/studio';
import { EditorCommandRefused, type EditorEnvelope } from './editor-commands';
import { newEditorId, shotCutOutput, footageFps } from './editor-model';
import { bucketOf, takeFps, type findShot, type Notice } from './editor-stage-state';
import { useI18n } from './i18n';
export function useEditorCutActions({
  current,
  content,
  runOnce,
  setNotice,
  handle,
  setExpandedCut,
  importedSources = [],
}: {
  current: ReturnType<typeof findShot>;
  importedSources?: readonly EditorLibraryImportedSourceView[];
  content: StudioContentView;
  runOnce: (key: string, build: () => EditorEnvelope) => Promise<unknown>;
  setNotice: (notice: Notice) => void;
  handle: (error: unknown) => void;
  setExpandedCut: (id: string) => void;
}) {
  const { t } = useI18n();
  const buildCut = async (entries: Array<{ segmentId: string; segmentRevision: number }>) => {
    if (!current) return;
    const theBucket = bucketOf(current.scene.sceneOrder, current.shot.key);
    const selected = entries.flatMap((ref) => {
      const segment = current.shot.segments.find((s) => s.segmentId === ref.segmentId);
      return segment ? [segment] : [];
    });
    if (!selected.length || selected.length !== entries.length || !current.shot.owner) return;
    const owner = current.shot.owner;
    const rates = selected.map(
      (s) =>
        takeFps(current.shot.takes.find((take) => take.assetId === s.assetId)) ??
        footageFps(current.shot, importedSources, s.assetId),
    );
    if (
      rates.some(
        (rate) => !rate || !rates[0] || rate.num * rates[0].den !== rates[0].num * rate.den,
      )
    )
      return;
    setNotice(null);
    try {
      const result = (await runOnce(`cut:${theBucket}`, () => ({
        route: 'root',
        input: {
          schemaVersion: 1,
          commandId: newEditorId('cut'),
          actorKind: 'person',
          kind: 'createShotAssemblyFromSegments',
          ownerId: owner.ownerId,
          expectedOwnerRevision: owner.revision,
          title: t('editor.cuts.defaultTitle', { number: current.shot.assemblies.length + 1 }),
          output: shotCutOutput(content.defaultFormat?.aspect, rates[0] ?? null),
          segments: entries,
        },
      }))) as EditorCommandResult;
      if (result.shotAssembly) setExpandedCut(result.shotAssembly.assemblyId);
      return result;
    } catch (error) {
      handle(error);
    }
  };

  const setActive = async (
    cut: EditorLibraryAssemblyView,
    shot: EditorLibraryShotView | undefined = current?.shot,
  ) => {
    if (!shot?.owner) return;
    const owner = shot.owner;
    setNotice(null);
    try {
      await runOnce(`active:${cut.assemblyId}:${String(owner.revision)}`, () => ({
        route: 'root',
        input: {
          schemaVersion: 1,
          commandId: newEditorId('active'),
          actorKind: 'person',
          kind: 'setActiveAssembly',
          ownerId: owner.ownerId,
          expectedOwnerRevision: owner.revision,
          assemblyId: cut.assemblyId,
          expectedAssemblyRevision: cut.revision,
        },
      }));
    } catch (error) {
      handle(error);
    }
  };

  const replaceTake = async (
    cut: EditorLibraryAssemblyView,
    clipId: string,
    segment: EditorLibrarySegmentView,
    required: string,
    available: string,
  ) => {
    if (!cut.timelineId || cut.timelineRevision === null) return;
    const timelineId = cut.timelineId,
      revision = cut.timelineRevision;
    setNotice(null);
    try {
      await runOnce(
        `replace:${timelineId}:${String(revision)}:${clipId}:${segment.segmentId}`,
        () => ({
          route: 'command',
          input: {
            schemaVersion: 1,
            commandId: newEditorId('replace'),
            actorKind: 'person',
            timelineId,
            expectedTimelineRevision: revision,
            expectedHistoryCursorId: cut.historyCursorId,
            operations: [
              {
                kind: 'replaceTake',
                clipId,
                segmentId: segment.segmentId,
                segmentRevision: segment.revision,
                sourceInPTS: segment.inPTS,
                preservePositionAndDuration: true,
              },
            ],
          },
        }),
      );
    } catch (error) {
      if (error instanceof EditorCommandRefused && error.code === 'EDITOR_REPLACEMENT_TOO_SHORT')
        setNotice({ code: error.code, required, available });
      else handle(error);
    }
  };

  return { buildCut, setActive, replaceTake };
}
