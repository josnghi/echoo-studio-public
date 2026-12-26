import { z } from 'zod';
import {
  MEDIA_ASSET_UNAVAILABLE,
  MEDIA_PROBE_FAILED,
  MEDIA_TOOLING_MISSING,
  MEDIA_TOOLING_NOT_CONFIGURED,
  MEDIA_TOOLING_UNSUPPORTED,
  MediaToolingError,
  type MediaProbeRun,
  type MediaSourceInfoView,
  type MediaSourceStreamView,
  type MediaToolingPort,
  type MediaToolingReadiness,
  type MediaToolingView,
} from '../../contracts/src/media-tooling';
import {
  EditorError,
  editorProbeSchema,
  editorDigest,
  editorId,
  type EditorProbe,
  type EditorSourceRegistrationResult,
  type StudioEditorPersistencePort,
} from '../../contracts/src/studio-editor';
import { MEDIA_PROBE_PROFILE_DIGEST } from '../../domain/src/media-probe';
import type { ManagedAssetFilePort } from './media-delivery';
import { type PreviewStrips, previewStripPlan } from './preview-strips';
import type { PreviewStripView } from '../../contracts/src/preview-strip';

/** Reads the stored setting fresh on every call: a saved change applies without a restart. */
export type MediaToolingSettingsPort = { ffmpegBinDirectory(): string | null };
export type MediaAssetLookupPort = {
  getAssetStorage(
    assetId: string,
  ): { projectId: string; sha256: string; mimeType: string; internalRelativePath: string } | null;
};

/**
 * Production generated-source registration (M07 2a). No caller-supplied probe, digest or path: the
 * application reads the asset row, re-verifies its bytes, probes it with the ready adapter and only
 * then writes. `importMedia` stays slice 5a.
 */
export const editorSourceRegisterSchema = z
  .object({
    schemaVersion: z.literal(1),
    commandId: editorId,
    id: editorId,
    expectedRevision: z.literal(0),
    actorKind: z.literal('person'),
    workspaceId: editorId,
    ownerId: editorId,
    assetId: editorId,
  })
  .strict();
export type EditorSourceRegister = z.infer<typeof editorSourceRegisterSchema>;

export const mediaSourceInfoInputSchema = z.object({ assetId: editorId }).strict();

const PROBE_CACHE_LIMIT = 64;

function microsecondsOf(ticks: string, timebase: { num: number; den: number }): string {
  return ((BigInt(ticks) * BigInt(timebase.num) * 1_000_000n) / BigInt(timebase.den)).toString();
}

export function mediaToolingView(readiness: MediaToolingReadiness): MediaToolingView {
  const identity = readiness.identity;
  return {
    contractVersion: 1,
    ...(readiness.identityVerification
      ? { identityVerification: readiness.identityVerification }
      : {}),
    state: readiness.state,
    reason: readiness.reason,
    checkedAt: readiness.checkedAt,
    ffmpegVersion: identity?.ffmpeg.version ?? null,
    ffprobeVersion: identity?.ffprobe.version ?? null,
    ffmpegShortHash: identity ? identity.ffmpeg.sha256.slice(0, 12) : null,
    ffprobeShortHash: identity ? identity.ffprobe.sha256.slice(0, 12) : null,
    architecture: identity?.ffprobe.architecture ?? null,
    licence: identity?.licence ?? null,
    encoderCount: identity ? identity.encoders.length : null,
    filterCount: identity ? identity.filters.length : null,
    diagnostic: readiness.diagnostic,
  };
}

export function mediaSourceStreams(probe: EditorProbe): MediaSourceStreamView[] {
  const supported = probe.status === 'supported';
  return probe.streams.map((s) => {
    const verified = supported && s.durationEvidence !== 'unknown' && s.endPTS !== null;
    return {
      index: s.index,
      kind: s.kind,
      codec: s.codec ?? null,
      timebase: s.timebase,
      fps: s.fps ?? null,
      width: s.width ?? null,
      height: s.height ?? null,
      sampleRate: s.sampleRate ?? null,
      channels: s.channels ?? null,
      originPTS: verified ? s.originPTS : null,
      endPTS: verified ? s.endPTS : null,
      frameCount: verified && s.kind === 'video' ? s.framePTS.length : null,
      keyframeCount: verified && s.kind === 'video' ? s.keyframePTS.length : null,
      durationMicroseconds:
        verified && s.endPTS !== null ? microsecondsOf(s.endPTS, s.timebase) : null,
    };
  });
}

/** Browser-principal media tooling surface. Never an MCP operation, never given a path. */
export class StudioMediaService {
  private readonly probes = new Map<string, MediaProbeRun>();

  public constructor(
    private readonly settings: MediaToolingSettingsPort,
    private readonly tooling: MediaToolingPort,
    private readonly assets: MediaAssetLookupPort,
    private readonly files: ManagedAssetFilePort,
    private readonly editor: Pick<
      StudioEditorPersistencePort,
      'editorRegisterProbedSource' | 'editorGeneratedSourceForAsset'
    > &
      Partial<Pick<StudioEditorPersistencePort, 'editorRead'>>,
    private readonly strips?: PreviewStrips,
  ) {}

  public previewStripImage(name: string): Promise<Uint8Array | null> {
    return this.strips?.image(name) ?? Promise.resolve(null);
  }

  public async previewStrip(input: unknown): Promise<PreviewStripView> {
    const parsed = mediaSourceInfoInputSchema.safeParse(input);
    if (!parsed.success) throw new MediaToolingError('INVALID_INPUT');
    const unavailable = (reason: NonNullable<PreviewStripView['reason']>): PreviewStripView => ({
      status: 'unavailable',
      reason,
      tileWidth: 0,
      tileHeight: 0,
      tiles: [],
    });
    const asset = this.assets.getAssetStorage(parsed.data.assetId);
    if (!asset?.mimeType.startsWith('video/')) return unavailable('unsupported_source');
    const directory = this.settings.ffmpegBinDirectory();
    const render = this.tooling.renderPreviewStrip?.bind(this.tooling);
    if (
      !directory ||
      !render ||
      !this.strips ||
      (this.tooling.cached(directory) && this.tooling.cached(directory)?.state !== 'ready')
    )
      return unavailable('tooling_not_ready');
    try {
      // Registration uses the existing explicit generated-source path before a strip is requested.
      const source = this.editor.editorGeneratedSourceForAsset?.(parsed.data.assetId);
      const stored =
        source?.sha256 === asset.sha256
          ? this.editor.editorRead?.({ kind: 'source', id: source.sourceId })?.data.probes
          : undefined;
      const probe = Array.isArray(stored)
        ? stored
            .flatMap((p) => {
              const parsed = editorProbeSchema.safeParse(p);
              return parsed.success ? [parsed.data] : [];
            })
            .find((p) => p.profileDigest === MEDIA_PROBE_PROFILE_DIGEST)
        : undefined;
      const metadata = probe ? previewStripPlan(probe) : null;
      if (!metadata || !probe) return unavailable('unsupported_source');
      const key = `${asset.sha256}-${probe.profileDigest}-${String(metadata.tiles.length)}`;

      return await this.strips.request(key, metadata, async () => {
        // Only cold queued work checks tooling, source bytes and identity.
        if ((await this.status()).state !== 'ready')
          throw new MediaToolingError(MEDIA_TOOLING_MISSING);
        // Queued work rechecks source bytes and identity immediately before extraction.
        const fresh = this.assets.getAssetStorage(parsed.data.assetId);
        if (fresh?.sha256 !== asset.sha256) throw new MediaToolingError(MEDIA_ASSET_UNAVAILABLE);
        await this.probeAsset(fresh);
        const absolute = await this.files.managedAssetPath(fresh.internalRelativePath);
        return render(
          directory,
          absolute,
          metadata.tiles.map((t) => t.frameIndex),
        );
      });
    } catch {
      return unavailable('failed');
    }
  }

  /** The last check for the configured directory; the first call for a directory checks it. */
  public async status(): Promise<MediaToolingView> {
    const directory = this.settings.ffmpegBinDirectory();
    if (directory === null) return mediaToolingView(notConfigured());
    return mediaToolingView(
      this.tooling.cached(directory) ?? (await this.tooling.check(directory)),
    );
  }

  /** "Kiểm tra": re-hash, re-version and re-test the configured pair now. */
  public async check(): Promise<MediaToolingView> {
    const directory = this.settings.ffmpegBinDirectory();
    if (directory === null) return mediaToolingView(notConfigured());
    return mediaToolingView(await this.tooling.check(directory));
  }

  /**
   * Source details for a generated or external managed video. Unconfigured or not-ready tooling
   * returns `probe: null` with the honest tooling state; it never fabricates bounds.
   */
  public async sourceInfo(input: unknown): Promise<MediaSourceInfoView> {
    const parsed = mediaSourceInfoInputSchema.safeParse(input);
    if (!parsed.success) throw new MediaToolingError('INVALID_INPUT');
    const asset = this.assets.getAssetStorage(parsed.data.assetId);
    if (!asset?.mimeType.startsWith('video/')) throw new MediaToolingError('NOT_FOUND');
    const tooling = await this.status();
    const base = {
      contractVersion: 1 as const,
      assetId: parsed.data.assetId,
      mimeType: asset.mimeType,
      tooling,
    };
    if (tooling.state !== 'ready') return { ...base, probe: null };
    const run = await this.probeAsset(asset);
    return {
      ...base,
      tooling: await this.status(),
      probe: {
        status: run.status,
        reason: run.reason,
        profileDigest: run.probe?.profileDigest ?? null,
        resultDigest: run.probe?.resultDigest ?? null,
        toolDigest: run.probe?.toolDigest ?? null,
        containerDurationMicroseconds:
          run.status === 'supported' ? (run.probe?.containerDuration ?? null) : null,
        streams: run.probe ? mediaSourceStreams(run.probe) : [],
      },
    };
  }

  /** Idempotent per asset and probe profile; an existing registration is not re-probed. */
  public async probeForDraft(assetId: string): Promise<EditorProbe> {
    const asset = this.assets.getAssetStorage(assetId);
    if (!asset?.mimeType.startsWith('video/')) throw new EditorError('EDITOR_SOURCE_UNAVAILABLE');
    await this.status();
    const result = await this.probeAsset(asset);
    if (!result.probe || result.status !== 'supported')
      throw new EditorError('EDITOR_PROBE_UNSUPPORTED_TIMING');
    return result.probe;
  }
  public async registerGeneratedSource(
    input: unknown,
    correlationId: string,
  ): Promise<EditorSourceRegistrationResult> {
    const parsed = editorSourceRegisterSchema.safeParse(input);
    if (!parsed.success) throw new EditorError('EDITOR_DOCUMENT_INVALID');
    if (!this.editor.editorRegisterProbedSource || !this.editor.editorGeneratedSourceForAsset)
      throw new EditorError('EDITOR_FEATURE_UNSUPPORTED');
    const asset = this.assets.getAssetStorage(parsed.data.assetId);
    if (!asset?.mimeType.startsWith('video/')) throw new EditorError('EDITOR_SOURCE_UNAVAILABLE');
    // Idempotent per asset and probe profile: a registered pair is answered without re-probing.
    const existing = this.editor.editorGeneratedSourceForAsset(parsed.data.assetId);
    const known = existing?.probes.find((p) => p.profileDigest === MEDIA_PROBE_PROFILE_DIGEST);
    if (existing && known) {
      if (existing.sha256 !== asset.sha256) throw new EditorError('EDITOR_SOURCE_UNAVAILABLE');
      return {
        schemaVersion: 1,
        sourceId: existing.sourceId,
        probeProfileDigest: known.profileDigest,
        status: known.status,
        created: 'none',
      };
    }
    const directory = this.settings.ffmpegBinDirectory();
    if (directory === null) throw new MediaToolingError(MEDIA_TOOLING_NOT_CONFIGURED);
    const readiness = this.tooling.cached(directory) ?? (await this.tooling.check(directory));
    if (readiness.state !== 'ready')
      throw new MediaToolingError(
        readiness.state === 'unsupported_build' ? MEDIA_TOOLING_UNSUPPORTED : MEDIA_TOOLING_MISSING,
      );
    const run = await this.probeAsset(asset);
    // A tool failure is an observation, not evidence: nothing is persisted for it.
    if (!run.probe) throw new MediaToolingError(MEDIA_PROBE_FAILED);
    if (!editorDigest.safeParse(asset.sha256).success)
      throw new EditorError('EDITOR_SOURCE_UNAVAILABLE');
    return this.editor.editorRegisterProbedSource(
      {
        schemaVersion: 1,
        kind: 'generatedSource',
        commandId: parsed.data.commandId,
        id: parsed.data.id,
        expectedRevision: 0,
        actorKind: 'person',
        workspaceId: parsed.data.workspaceId,
        ownerId: parsed.data.ownerId,
        assetId: parsed.data.assetId,
        sha256: asset.sha256,
        probe: run.probe,
      },
      correlationId,
    );
  }

  /**
   * Verifies the stored digest through the asset store, then probes the contained file. Results
   * are cached by (asset digest, tool digest); the adapter still rechecks the pair's identity.
   */
  private async probeAsset(asset: {
    sha256: string;
    internalRelativePath: string;
  }): Promise<MediaProbeRun> {
    const directory = this.settings.ffmpegBinDirectory();
    if (directory === null) throw new MediaToolingError(MEDIA_TOOLING_NOT_CONFIGURED);
    let handle: Awaited<ReturnType<ManagedAssetFilePort['openManagedAsset']>>;
    try {
      handle = await this.files.openManagedAsset(asset.internalRelativePath);
    } catch {
      throw new MediaToolingError(MEDIA_ASSET_UNAVAILABLE);
    }
    try {
      if ((await handle.sha256()) !== asset.sha256)
        throw new MediaToolingError(MEDIA_ASSET_UNAVAILABLE);
    } finally {
      await handle.close();
    }
    // Identity is rechecked before every probe, cached result or not: `probe` verifies first, and a
    // cache hit verifies explicitly, so a replaced binary is refused either way.
    const known = this.tooling.cached(directory)?.identity;
    const key = `${asset.sha256}:${known?.toolDigest ?? ''}`;
    const cached = known ? this.probes.get(key) : undefined;
    if (cached) {
      await this.tooling.verify(directory);
      return cached;
    }
    const absolute = await this.files.managedAssetPath(asset.internalRelativePath);
    const run = await this.tooling.probe(directory, absolute);
    if (run.probe && known) {
      if (this.probes.size >= PROBE_CACHE_LIMIT) this.probes.clear();
      this.probes.set(key, run);
    }
    return run;
  }
}

function notConfigured(): MediaToolingReadiness {
  return {
    state: 'not_configured',
    reason: 'not_configured',
    checkedAt: null,
    identity: null,
    diagnostic: null,
  };
}
