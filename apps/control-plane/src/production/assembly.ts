import type {
  EditorCommandResult,
  EditorLibraryView,
  TimelineDocumentV1,
} from '../../../../packages/contracts/src/studio-editor';
import {
  AiDraftCutService,
  type DraftEvidencePort,
} from '../../../../packages/application/src/ai-draft-cut';
import { applyProductionFilmCuts } from '../../../../packages/application/src/ai-cut-editor';
import type { SqliteStore } from '../../../../packages/persistence/src/index';
import type { ProductionRun } from '../../../../packages/contracts/src/production-run';

export type ProductionDraftTake = {
  itemId: string;
  shotId: string;
  sceneOrder: number;
  takeId: string;
};

export type ProductionAssemblyPort = {
  draft(input: {
    commandId: string;
    run: ProductionRun;
    takes: readonly ProductionDraftTake[];
  }): Promise<EditorCommandResult>;
  apply?(input: Parameters<typeof applyProductionFilmCuts>[2]): Promise<EditorCommandResult>;
  undo?(draftCommandId: string, commandId: string): EditorCommandResult;
};

export function createProductionAssembly(
  store: SqliteStore,
  evidence: DraftEvidencePort,
): ProductionAssemblyPort {
  return {
    apply: (input) => applyProductionFilmCuts(store, evidence, input),
    undo: (draftCommandId, commandId) =>
      store.editorRootCommand(
        {
          schemaVersion: 1,
          kind: 'undoAiDraft',
          actorKind: 'person',
          commandId,
          draftCommandId,
        },
        commandId,
      ),
    async draft({ commandId, run, takes }) {
      const selected = new Map(takes.map(({ shotId, takeId }) => [shotId, takeId]));
      const scope = (library: EditorLibraryView): EditorLibraryView => ({
        ...library,
        scenes: library.scenes.map((scene) => ({
          ...scene,
          shots: scene.shots.flatMap((shot) => {
            const takeId = shot.shotId && selected.get(shot.shotId);
            if (!takeId || shot.archived) return [];
            return [
              {
                ...shot,
                takes: shot.takes.filter(({ assetId }) => assetId === takeId),
                assemblies: [],
              },
            ];
          }),
        })),
      });
      const source = store.getStudioContent(run.contentId);
      const aspect = source?.defaultFormat?.aspect;
      const output: TimelineDocumentV1['output'] = {
        presetId: 'production_' + (aspect ?? '9:16').replace(':', '_'),
        presetVersion: 1,
        fps: { num: 30, den: 1 },
        width: aspect === '16:9' ? 1920 : 1080,
        height: aspect === '16:9' || aspect === '1:1' ? 1080 : aspect === '4:5' ? 1350 : 1920,
        sampleRate: 48_000,
        quantization: 'first_frame_at_or_after',
        fitPolicy: 'contain',
      };
      const cutter = new AiDraftCutService(
        {
          editorLibrary: (id) => scope(store.editorLibrary(id)),
          editorRead: store.editorRead.bind(store),
          editorCreate: store.editorCreate.bind(store),
          editorRootCommand: store.editorRootCommand.bind(store),
          editorCommand: store.editorCommand.bind(store),
          editorDraftBatch: (command, apply, correlationId) =>
            store.editorDraftBatch(
              command,
              (editor) => {
                const library = store.editorLibrary(run.contentId);
                const numbering = (library.filmAssemblies ?? []).map(({ title }) =>
                  Number(/^Nháp sản xuất (\d+)$/u.exec(title)?.[1] ?? 0),
                );
                const title = `Nháp sản xuất ${Math.max(0, ...numbering) + 1}`;
                const result = apply({
                  ...editor,
                  editorLibrary: (id) => scope(editor.editorLibrary!(id)),
                  editorRootCommand: (input, correlation) =>
                    editor.editorRootCommand(
                      input.kind === 'createFilmFromScenes' ? { ...input, title } : input,
                      correlation,
                    ),
                });
                if (
                  !result.draftCut ||
                  !result.filmAssembly ||
                  result.draftCut.shots.length !== takes.length ||
                  takes.some(
                    ({ sceneOrder, takeId }) =>
                      !result.draftCut!.shots.some(
                        (row) =>
                          row.sceneOrder === sceneOrder &&
                          row.assetId === takeId &&
                          row.status === 'cut',
                      ),
                  )
                )
                  throw Object.assign(
                    new Error('Production draft could not use every approved take'),
                    { code: 'PRODUCTION_DRAFT_INCOMPLETE' },
                  );
                return { ...result, draftCut: { ...result.draftCut, title } };
              },
              correlationId,
            ),
        },
        {
          take: async (contentId, take) => ({
            ...(await evidence.take(contentId, take)),
            human: 'Đạt',
            ai: null,
          }),
        },
      );
      return cutter.create(
        {
          schemaVersion: 1,
          kind: 'createAiDraft',
          actorKind: 'person',
          commandId,
          contentId: run.contentId,
          output,
        },
        run.id,
      );
    },
  };
}
