import type {
  EditorCommandResult,
  EditorRootCommand,
  StudioEditorPersistencePort,
} from './studio-editor';

export type DraftShotSummary = {
  sceneOrder: number;
  key: string;
  status: 'cut' | 'completed' | 'missing' | 'manual';
  assetId: string | null;
  inSeconds: number | null;
  outSeconds: number | null;
  reasons: string[];
};
/** Internal synchronous editor batch: one transaction, one durable root receipt/Undo. */
export interface DraftBatchPort extends StudioEditorPersistencePort {
  editorDraftBatch(
    command:
      | Extract<EditorRootCommand, { kind: 'createAiDraft' }>
      | {
          schemaVersion: 1;
          actorKind: 'person';
          kind: 'applyAiCut';
          commandId: string;
          contentId: string;
          proposalId: string;
        },
    apply: (editor: StudioEditorPersistencePort) => EditorCommandResult,
    correlationId: string,
  ): EditorCommandResult;
}
