import { EditorError, type EditorProbe } from '../../contracts/src/studio-editor';
import {
  editorImportMetadataSchema,
  type EditorImportMetadata,
  type EditorImportPersistencePort,
  type EditorImportFilesPort,
  type EditorImportResult,
  type EditorImportArchive,
} from '../../contracts/src/editor-import';
import type { MediaToolingPort } from '../../contracts/src/media-tooling';
import { editorSha256 } from '../../domain/src/editor-canonical';

export function importRequestDigest(m: EditorImportMetadata, sha256: string, byteSize: number) {
  return editorSha256({
    kind: 'importMedia',
    projectId: m.projectId,
    contentId: m.contentId,
    commandId: m.commandId,
    originalBasename: m.originalBasename,
    declaredMimeType: m.declaredMimeType,
    sha256,
    byteSize,
  });
}
export function importMagicMatches(bytes: Uint8Array, declared: string) {
  const b = Buffer.from(bytes);
  if (declared === 'audio/wav')
    return (
      b.length >= 12 &&
      b.toString('ascii', 0, 4) === 'RIFF' &&
      b.toString('ascii', 8, 12) === 'WAVE'
    );
  if (declared === 'audio/mpeg')
    return (
      (b.length >= 3 && b.toString('ascii', 0, 3) === 'ID3') ||
      (b.length >= 4 &&
        b[0] === 255 &&
        ((b[1] ?? 0) & 224) === 224 &&
        ((b[1] ?? 0) & 24) !== 8 &&
        ((b[1] ?? 0) & 6) !== 0 &&
        (b[2] ?? 0) >> 4 > 0 &&
        (b[2] ?? 0) >> 4 < 15 &&
        ((b[2] ?? 0) & 12) !== 12)
    );
  if (declared === 'video/webm')
    return b.length >= 4 && b[0] === 26 && b[1] === 69 && b[2] === 223 && b[3] === 163;
  return (
    (declared === 'audio/mp4' || declared === 'video/mp4') &&
    b.length >= 12 &&
    b.toString('ascii', 4, 8) === 'ftyp' &&
    !b.toString('ascii', 8, 64).includes('qt  ')
  );
}
/** Browser-only ingestion: no generation, provider, or arbitrary path input. */
export class EditorImportService {
  private readonly inFlightImports = new Map<
    string,
    {
      projectId: string;
      contentId: string;
      requestDigest: string;
      promise: Promise<EditorImportResult>;
    }
  >();
  public constructor(
    private readonly port: EditorImportPersistencePort,
    private readonly files: EditorImportFilesPort,
    private readonly tooling: MediaToolingPort,
    private readonly directory: () => string | null,
    private readonly options: { afterPromotion?: () => void | Promise<void> } = {},
  ) {}
  public recoverOrphanedImports(options?: { nowMs?: number; minAgeMs?: number }) {
    return this.files.recoverOrphanedImports(options);
  }
  public async importMedia(
    raw: unknown,
    body: AsyncIterable<Uint8Array>,
  ): Promise<EditorImportResult> {
    const parsed = editorImportMetadataSchema.safeParse(raw);
    if (!parsed.success) throw new EditorError('EDITOR_IMPORT_INVALID');
    const m = parsed.data;
    this.port.scope(m.projectId, m.contentId);
    const expectedExtension = (
      {
        'audio/wav': '.wav',
        'audio/mpeg': '.mp3',
        'audio/mp4': '.m4a',
        'video/mp4': '.mp4',
        'video/webm': '.webm',
      } as const
    )[m.declaredMimeType];
    if (!m.originalBasename.toLowerCase().endsWith(expectedExtension))
      throw new EditorError('EDITOR_IMPORT_MIME_UNSUPPORTED');
    // Headers may identify only an intact, committed, identically-scoped receipt. They never mint.
    if (m.sha256 && m.byteSize) {
      const replay = this.port.receipt(m, importRequestDigest(m, m.sha256, m.byteSize));
      if (replay) {
        await this.files.verify(replay.storage);
        return replay.result;
      }
    }
    const staged = await this.files.stage(m.commandId, body);
    try {
      if (
        (m.sha256 && m.sha256 !== staged.sha256) ||
        (m.byteSize && m.byteSize !== staged.sizeBytes)
      )
        throw new EditorError('EDITOR_IMPORT_INVALID');
      const requestDigest = importRequestDigest(m, staged.sha256, staged.sizeBytes),
        inFlight = this.inFlightImports.get(m.commandId);
      if (inFlight) {
        if (
          inFlight.projectId !== m.projectId ||
          inFlight.contentId !== m.contentId ||
          inFlight.requestDigest !== requestDigest
        )
          throw new EditorError('EDITOR_COMMAND_ID_REUSED');
        await this.files.discard(staged);
        return await inFlight.promise;
      }
      const result = {
        importedAssetId: `iasset_${editorSha256([m.commandId, 'importedAsset']).slice(0, 32)}`,
        sourceId: `src_${editorSha256([m.commandId, 'source']).slice(0, 32)}`,
        revision: 1,
        commandId: m.commandId,
      };
      // Defer work one microtask so the map is installed before any receipt/probe await.
      const promise = Promise.resolve().then(() =>
        this.files.withCommandLock(result.importedAssetId, staged, async () => {
          const replay = this.port.receipt(m, requestDigest);
          if (replay) {
            await this.files.verify(replay.storage);
            return replay.result;
          }
          if (!importMagicMatches(staged.head, m.declaredMimeType))
            throw new EditorError('EDITOR_IMPORT_MIME_UNSUPPORTED');
          const directory = this.directory();
          if (!directory) throw new EditorError('EDITOR_SOURCE_UNAVAILABLE');
          const ready = this.tooling.cached(directory);
          if (ready?.state !== 'ready' && (await this.tooling.check(directory)).state !== 'ready')
            throw new EditorError('EDITOR_SOURCE_UNAVAILABLE');
          await this.tooling.verify(directory);
          const stagedPath = await this.files.path(staged);
          const run = await this.tooling.probe(directory, stagedPath);
          if (run.status !== 'supported' || !run.probe)
            throw new EditorError('EDITOR_IMPORT_INVALID');
          const probe: EditorProbe = run.probe,
            hasVideo = probe.streams.some((s) => s.kind === 'video'),
            hasAudio = probe.streams.some((s) => s.kind === 'audio');
          const durations = probe.streams.map((s) =>
            s.endPTS === null ? 0 : (Number(s.endPTS) * s.timebase.num) / s.timebase.den,
          );
          if (
            !durations.length ||
            !Number.isFinite(Math.max(...durations)) ||
            Math.max(...durations) <= 0 ||
            (m.declaredMimeType.startsWith('audio/') ? !hasAudio || hasVideo : !hasVideo)
          )
            throw new EditorError('EDITOR_IMPORT_INVALID');
          const audioLoudness = !hasVideo
            ? await this.tooling.measureAudioLoudness?.(directory, stagedPath)
            : undefined;
          let measuredProbe = probe;
          if (audioLoudness) {
            const { resultDigest: _digest, ...body } = probe;
            void _digest;
            const measured = { ...body, audioLoudness };
            measuredProbe = { ...measured, resultDigest: editorSha256(measured) };
          }
          const mimeType = m.declaredMimeType.endsWith('/mp4')
            ? hasVideo
              ? 'video/mp4'
              : 'audio/mp4'
            : m.declaredMimeType;
          const extension = (
            {
              'audio/wav': 'wav',
              'audio/mpeg': 'mp3',
              'audio/mp4': 'm4a',
              'video/mp4': 'mp4',
              'video/webm': 'webm',
            } as const
          )[mimeType];
          const internalRelativePath = `imported/${staged.sha256.slice(0, 2)}/${result.importedAssetId}.${extension}`;
          await this.files.publish(staged, internalRelativePath);
          await this.options.afterPromotion?.();
          // Recheck bytes after the probe/promotion and before the atomic source/receipt transaction.
          await this.files.verify({
            internalRelativePath,
            sha256: staged.sha256,
            sizeBytes: staged.sizeBytes,
          });
          this.files.assertActive(staged);
          return this.port.commit({
            metadata: m,
            requestDigest,
            result,
            sha256: staged.sha256,
            sizeBytes: staged.sizeBytes,
            internalRelativePath,
            mimeType,
            mediaKind: hasVideo ? 'video' : 'audio',
            probe: measuredProbe,
          });
        }),
      );
      this.inFlightImports.set(m.commandId, {
        projectId: m.projectId,
        contentId: m.contentId,
        requestDigest,
        promise,
      });
      try {
        return await promise;
      } finally {
        if (this.inFlightImports.get(m.commandId)?.promise === promise)
          this.inFlightImports.delete(m.commandId);
      }
    } finally {
      await this.files.discard(staged);
    }
  }
  public archive(input: EditorImportArchive) {
    if (input.principal !== 'local_browser') throw new EditorError('EDITOR_SCOPE_MISMATCH');
    // Reuse the metadata identifier/basename validation without accepting any filesystem input.
    const valid = editorImportMetadataSchema.safeParse({
      principal: input.principal,
      projectId: input.projectId,
      contentId: input.contentId,
      commandId: input.commandId,
      originalBasename: 'archive',
      declaredMimeType: 'audio/wav',
    });
    if (
      !valid.success ||
      !/^[A-Za-z0-9_-]{1,128}$/u.test(input.sourceId) ||
      !Number.isSafeInteger(input.expectedRevision) ||
      input.expectedRevision < 1
    )
      throw new EditorError('EDITOR_IMPORT_INVALID');
    this.port.scope(input.projectId, input.contentId);
    return this.port.archive(input);
  }
}
