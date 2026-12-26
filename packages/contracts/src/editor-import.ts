import { z } from 'zod';
import { editorId, editorDigest, type EditorProbe } from './studio-editor';

export const EDITOR_IMPORT_MAX_BYTES = 256 * 1024 * 1024;
export const editorImportMime = z.enum([
  'audio/wav',
  'audio/mpeg',
  'audio/mp4',
  'video/mp4',
  'video/webm',
]);
export const editorImportMetadataSchema = z
  .object({
    principal: z.literal('local_browser'),
    projectId: editorId,
    contentId: editorId,
    commandId: editorId,
    originalBasename: z
      .string()
      .min(1)
      .max(128)
      .regex(/^[^\\/:*?"<>|]+$/u)
      .refine((name) => {
        for (let index = 0; index < name.length; index++)
          if (name.charCodeAt(index) < 32) return false;
        return true;
      }),
    declaredMimeType: editorImportMime,
    sha256: editorDigest.optional(),
    byteSize: z.number().int().positive().max(EDITOR_IMPORT_MAX_BYTES).optional(),
  })
  .strict();
export type EditorImportMetadata = z.infer<typeof editorImportMetadataSchema>;
export type EditorImportResult = {
  sourceId: string;
  importedAssetId: string;
  revision: number;
  commandId: string;
};
export type EditorImportStorage = {
  importedAssetId: string;
  projectId: string;
  contentId: string;
  sha256: string;
  sizeBytes: number;
  mimeType: string;
  internalRelativePath: string;
};
export type EditorLibraryImportedSourceView = EditorImportResult & {
  originalBasename: string;
  mimeType: string;
  mediaKind: 'audio' | 'video';
  durationMs: number;
  hasAudio: boolean;
  hasVideo: boolean;
  probeStatus: 'supported' | 'unsupported';
  archivedAt: string | null;
  sha256: string;
  sizeBytes: number;
  probe: EditorProbe;
  isPinnedInTimelines: boolean;
  segments: Array<{
    segmentId: string;
    ownerId: string;
    revision: number;
    archived: boolean;
    inPTS?: string;
    outPTS?: string;
    timebase?: { num: number; den: number };
    streams?: number[];
  }>;
};
export type EditorImportCommit = {
  metadata: EditorImportMetadata;
  requestDigest: string;
  result: EditorImportResult;
  sha256: string;
  sizeBytes: number;
  internalRelativePath: string;
  mimeType: string;
  mediaKind: 'audio' | 'video';
  probe: EditorProbe;
};
export type EditorImportArchive = {
  principal: 'local_browser';
  projectId: string;
  contentId: string;
  sourceId: string;
  commandId: string;
  expectedRevision: number;
  restore: boolean;
};
export interface EditorImportPersistencePort {
  scope(projectId: string, contentId: string): void;
  receipt(
    metadata: EditorImportMetadata,
    requestDigest: string,
  ): { result: EditorImportResult; storage: EditorImportStorage } | null;
  commit(input: EditorImportCommit): EditorImportResult;
  archive(input: EditorImportArchive): EditorImportResult;
  referenced(relativePath: string): boolean;
  storage(assetId: string): EditorImportStorage | null;
  list(contentId: string): EditorLibraryImportedSourceView[];
}
export type ImportLease = {
  pid: number;
  commandId: string;
  stagingFile: string;
  targetRelativePath: string | null;
  startedAtMs: number;
  heartbeatAtMs: number;
  expiresAtMs: number;
};
export type StagedImport = {
  lease: ImportLease;
  sha256: string;
  sizeBytes: number;
  head: Uint8Array;
};
export interface EditorImportFilesPort {
  assertActive(staged: StagedImport): void;
  stage(commandId: string, body: AsyncIterable<Uint8Array>): Promise<StagedImport>;
  path(staged: StagedImport): Promise<string>;
  verify(
    storage: Pick<EditorImportStorage, 'internalRelativePath' | 'sha256' | 'sizeBytes'>,
  ): Promise<void>;
  publish(staged: StagedImport, relativePath: string): Promise<void>;
  withCommandLock<T>(assetId: string, staged: StagedImport, work: () => Promise<T>): Promise<T>;
  discard(staged: StagedImport): Promise<void>;
  recoverOrphanedImports(options?: {
    nowMs?: number;
    minAgeMs?: number;
  }): Promise<{ removed: number }>;
}
