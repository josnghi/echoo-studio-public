import { z } from 'zod';
import { readDraftPreviewAudioPlan } from './preview-audio-draft';
import { editorId } from '../../contracts/src/studio-editor';
import { MediaToolingError, type MediaToolingPort } from '../../contracts/src/media-tooling';
import type {
  PreviewAudioCachePort,
  PreviewAudioSourcePort,
  PreviewAudioSource,
} from '../../contracts/src/preview-audio';
import { editorSha256 } from '../../domain/src/editor-canonical';
import { previewAudioPlan } from '../../domain/src/preview-audio-plan';
import { renderPrepareRequestSchema } from '../../contracts/src/editor-render';
import { StudioRenderError, type LocalRenderToolPort } from '../../contracts/src/studio-render';
import { LOCAL_RENDER_COMPILER_VERSION } from '../../domain/src/local-render-compiler';
import { evaluateRenderProfile } from '../../domain/src/render-profile';
import {
  isFilmDocument,
  type TimelineDocumentV1,
  type FilmDocumentV1,
} from '../../contracts/src/studio-editor';
import type { StudioEditorService } from './studio-editor';
import type { StudioRenderService } from './studio-render';
import type { ManagedAssetFilePort } from './media-delivery';

/** Preview reads share c1 preflight and editor builders without changing the render service. */
export async function readPreviewAudioPlan(
  input: unknown,
  render: StudioRenderService,
  editor: StudioEditorService,
  tools: LocalRenderToolPort,
  directory: string | null,
) {
  const record = z
    .object({ contentItemId: editorId, request: renderPrepareRequestSchema })
    .strict()
    .parse(input);
  const request = { ...record.request, outputRole: 'audio_bed' as const };
  const view = await render.preflight({
    pin: request.pin,
    outputRole: request.outputRole,
    ...(request.renderRange ? { renderRange: request.renderRange } : {}),
  });
  const draftOnly =
    !view.ready &&
    view.blockers.some((b) => b.code === 'EDITOR_DRAFT_INCOMPLETE') &&
    view.blockers.every((b) => b.severity !== 'error' || b.code === 'EDITOR_DRAFT_INCOMPLETE');
  if ((!view.ready && !draftOnly) || !directory)
    throw new StudioRenderError('render_not_ready', view.blockers);
  const bundle = await editor.readFilmBundle({
    kind: 'timeline',
    id: request.pin.timelineId,
    revision: request.pin.timelineRevision,
  });
  const document = bundle?.timeline?.data.document as
    TimelineDocumentV1 | FilmDocumentV1 | undefined;
  if (!document) throw new StudioRenderError('render_source_unavailable');
  const identity = await tools.verify(directory);
  const profile = evaluateRenderProfile(document.output, request.presetId);
  if (!profile.preset) throw new StudioRenderError('render_not_ready', profile.blockers);
  const args = [
    request.pin,
    {
      compilerVersion: LOCAL_RENDER_COMPILER_VERSION,
      ffmpegVersion: identity.ffmpeg.version,
      ffprobeVersion: identity.ffprobe.version,
      binaryDigests: { ffmpeg: identity.ffmpeg.sha256, ffprobe: identity.ffprobe.sha256 },
      buildConfiguration: [`configuration_${editorSha256(identity.buildConfiguration)}`],
      encoderImplementation: 'libx264',
      platformProfile: 'windows_x64_software',
    },
    profile.preset,
    editorSha256({ profile: 'm07_structural_qc', version: 1 }),
    {
      outputRole: 'audio_bed' as const,
      ...(request.renderRange ? { renderRange: request.renderRange } : {}),
    },
  ] satisfies Parameters<StudioEditorService['buildRenderSpec']>;
  if (draftOnly) {
    const plan = await readDraftPreviewAudioPlan(editor, ...args);
    if (plan.contentItemId !== record.contentItemId)
      throw new StudioRenderError('render_source_unavailable');
    return plan;
  }
  if (isFilmDocument(document)) {
    const built = await editor.buildFilmRenderSpec(...args, bundle ?? undefined);
    if (built.spec.contentId !== record.contentItemId)
      throw new StudioRenderError('render_source_unavailable');
    return previewAudioPlan(built.spec, built.partSpecs, document.audioFinishing?.soloTrackIds);
  }
  const built = editor.buildRenderSpec(...args);
  if (built.spec.contentId !== record.contentItemId)
    throw new StudioRenderError('render_source_unavailable');
  return previewAudioPlan(built.spec);
}
const chunkRequest = z
  .object({
    contentItemId: editorId,
    sourceId: editorId,
    chunkIndex: z.number().int().min(0).max(7200),
    chunkDurationSec: z.union([z.literal(1), z.literal(10)]).default(10),
  })
  .strict();
export class PreviewAudio {
  readonly metrics = { verifications: [] as number[] };
  constructor(
    private readonly source: PreviewAudioSourcePort,
    private readonly files: ManagedAssetFilePort,
    private readonly tools: MediaToolingPort,
    private readonly directory: () => string | null,
    private readonly cache: PreviewAudioCachePort,
  ) {}
  private async verifySourceAndOpen(contentId: string, sourceId: string) {
    const at = performance.now();
    const asset = this.source.editorPreviewAudioSource(contentId, sourceId);
    if (!asset) throw new MediaToolingError('NOT_FOUND');
    const handle = await this.files.openManagedAsset(asset.internalRelativePath);
    try {
      if (handle.size !== asset.sizeBytes) throw new MediaToolingError('MEDIA_ASSET_UNAVAILABLE');
      const valid = handle.verifySha256
        ? await handle.verifySha256(asset.sha256)
        : (await handle.sha256()) === asset.sha256;
      if (!valid) throw new MediaToolingError('MEDIA_ASSET_UNAVAILABLE');
      const absoluteMediaPath =
        handle.absolutePath ?? (await this.files.managedAssetPath(asset.internalRelativePath));
      if (this.metrics.verifications.length >= 512) this.metrics.verifications.shift();
      this.metrics.verifications.push(performance.now() - at);
      return { asset, absoluteMediaPath };
    } finally {
      await handle.close();
    }
  }
  private eligible(contentId: string, sourceId: string, asset: PreviewAudioSource) {
    if (this.source.editorPreviewAudioSource(contentId, sourceId)?.sha256 !== asset.sha256)
      throw new MediaToolingError('NOT_FOUND');
  }
  async chunk(input: unknown, signal: AbortSignal): Promise<Uint8Array> {
    const parsed = chunkRequest.safeParse(input);
    if (!parsed.success) throw new MediaToolingError('INVALID_INPUT');
    const request = parsed.data;
    if (request.chunkIndex > 7200 / request.chunkDurationSec)
      throw new MediaToolingError('INVALID_INPUT');
    signal.throwIfAborted();
    const { asset, absoluteMediaPath } = await this.verifySourceAndOpen(
      request.contentItemId,
      request.sourceId,
    );
    const directory = this.directory(),
      root = this.files.managedAssetRoot?.();
    if (!directory || !root || !this.tools.extractPreviewAudio)
      throw new MediaToolingError('PREVIEW_AUDIO_NOT_READY');
    const extract = this.tools.extractPreviewAudio.bind(this.tools);
    if (!this.tools.cached(directory)) await this.tools.check(directory);
    // Toolchain identity is checked in the existing mandatory pre/post-spawn path on misses.
    const identity = this.tools.cached(directory)?.identity;
    if (!identity) throw new MediaToolingError('PREVIEW_AUDIO_NOT_READY');
    const key = editorSha256({
      cacheVersion: 3,
      sourceAssetHash: asset.sha256,
      toolIdentityHash: identity.toolDigest,
      chunkIndex: request.chunkIndex,
      chunkDurationSec: request.chunkDurationSec,
      sampleRate: 48000,
      channels: 2,
    });
    const result = await this.cache.get(key, signal, (extractionSignal) =>
      extract({
        directory,
        managedRoot: root,
        absoluteMediaPath,
        chunkIndex: request.chunkIndex,
        chunkDurationSec: request.chunkDurationSec,
        signal: extractionSignal,
      }),
    );
    this.eligible(request.contentItemId, request.sourceId, asset);
    signal.throwIfAborted();
    return result;
  }
}
