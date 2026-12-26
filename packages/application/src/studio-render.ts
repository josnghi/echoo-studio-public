import { subtitleIsCurrent } from '../../domain/src/subtitle-document';
import { resolveVideoTransitionPreset } from '../../domain/src/editor-video-transitions';
import { filmPhase, filmAsyncPhase, filmYield } from './film-work';
import { z } from 'zod';
import {
  EditorError,
  editorDigest,
  editorId,
  editorRevision,
  type TimelineDocumentV1,
  type FilmDocumentV1,
  type FilmView,
  isFilmDocument,
} from '../../contracts/src/studio-editor';
import {
  renderPreflightRequestSchema,
  renderPrepareRequestSchema,
  type RenderSpecV1,
  type RenderPrepareRequest,
  isFilmRenderSpec,
  type FilmRenderSpecV1,
} from '../../contracts/src/editor-render';
import {
  StudioRenderError,
  type StudioRenderPersistencePort,
  type LocalRenderToolPort,
  type RenderReadiness,
  type RenderClaim,
  type RenderStoredAsset,
  type RenderBlocker,
  type RenderPreflight,
  type RenderPartAsset,
} from '../../contracts/src/studio-render';
import { editorSha256, canonicalEditorJson } from '../../domain/src/editor-canonical';
import {
  compileLocalRender,
  LOCAL_RENDER_COMPILER_VERSION,
} from '../../domain/src/local-render-compiler';
import { evaluateRenderProfile } from '../../domain/src/render-profile';
import { timelineExtent } from '../../domain/src/editor';
import { compileFilmRender } from '../../domain/src/film-render-compiler';
import { FILM_PUBLISHED_RENDER_REF_LIMIT } from '../../domain/src/film-render';
import type { ManagedAssetFilePort } from './media-delivery';
import type { StudioEditorService } from './studio-editor';

const digestInput = z.object({ specDigest: editorDigest }).strict();
const idInput = z.object({ id: editorId }).strict();
const mutateInput = idInput.extend({ expectedRevision: editorRevision }).strict();
type VerifiedFile = {
  relativePath: string;
  size: number;
  modifiedMs: number;
  fileId: string | null;
  error: 'render_part_failed' | 'render_source_unavailable';
};

export class StudioRenderService {
  constructor(
    private readonly port: StudioRenderPersistencePort,
    private readonly editor: StudioEditorService,
    private readonly tooling: LocalRenderToolPort,
    private readonly directory: () => string | null,
    private readonly files: ManagedAssetFilePort,
    private readonly destinationFolder: (projectId: string) => string | null = () => null,
  ) {}
  public async readiness(): Promise<RenderReadiness> {
    const directory = this.directory();
    if (!directory) return { ready: false, reason: 'not_configured' };
    const status = this.tooling.cached(directory) ?? (await this.tooling.checkReadOnly(directory));
    if (status.state !== 'ready' || !status.identity)
      return { ready: false, reason: status.reason ?? 'render_not_supported' };
    try {
      await filmAsyncPhase('toolchain.verify', () => this.tooling.verify(directory, false));
    } catch {
      return { ready: false, reason: 'identity_changed' };
    }
    return status.identity.encoders.includes('libx264')
      ? { ready: true, reason: null }
      : { ready: false, reason: 'render_encoder_missing' };
  }
  public async preflight(input: unknown): Promise<RenderPreflight> {
    const request = renderPreflightRequestSchema.parse(input);
    return (
      await this.evaluate({
        ...request,
        presetId: 'auto',
        presetVersion: 1,
        outputRole: request.outputRole ?? 'muxed',
      })
    ).view;
  }
  private refuse(blockers: RenderBlocker[]): never {
    throw new StudioRenderError(
      blockers.find((b) => b.severity === 'error')?.code ?? 'render_not_ready',
      blockers,
    );
  }
  private refusal(error: unknown): RenderBlocker {
    if (error instanceof StudioRenderError)
      return error.details[0] ?? { code: error.code, severity: 'error' };
    if (error instanceof EditorError)
      return { code: error.code, severity: 'error', ids: error.affectedIds };
    throw error;
  }
  /** Evaluates without spec/job/revision writes; video presets may populate the bounded verification cache. */
  private async evaluate(request: RenderPrepareRequest) {
    const blockers: RenderBlocker[] = [];
    const loadedFilm = await this.editor.readFilmBundle({
      kind: 'timeline',
      id: request.pin.timelineId,
      revision: request.pin.timelineRevision,
    });
    const timeline = loadedFilm?.timeline;
    const document = timeline?.data.document as TimelineDocumentV1 | FilmDocumentV1 | undefined;
    if (!document)
      this.refuse([
        { code: 'EDITOR_SOURCE_UNAVAILABLE', severity: 'error', ids: [request.pin.timelineId] },
      ]);
    if (isFilmDocument(document)) await filmYield('film.evaluate.boundary');
    const assembly = await this.editor.read({
      kind: 'assembly',
      id: request.pin.assemblyId,
      revision: request.pin.assemblyRevision,
    });
    const owner =
      assembly && (await this.editor.read({ kind: 'owner', id: String(assembly.data.owner_id) }));
    const binding = owner?.data.binding as { scope?: string } | undefined;
    if (binding?.scope === 'film' && !isFilmDocument(document))
      blockers.push({ code: 'render_scope_unsupported', severity: 'error' });
    if (isFilmDocument(document) && document.refs.length > FILM_PUBLISHED_RENDER_REF_LIMIT)
      blockers.push({
        code: 'render_film_too_large',
        severity: 'error',
        actual: String(document.refs.length),
        required: String(FILM_PUBLISHED_RENDER_REF_LIMIT),
      });
    const workspace =
      owner && (await this.editor.read({ kind: 'workspace', id: String(owner.data.workspace_id) }));
    const projectId =
      (workspace?.data.binding as { project_id?: string } | undefined)?.project_id ?? '';
    const folder = projectId ? this.destinationFolder(projectId) : null;
    const profile = evaluateRenderProfile(document.output, request.presetId);
    blockers.push(...profile.blockers);
    const film = isFilmDocument(document) ? loadedFilm?.film : null;
    if (isFilmDocument(document)) await filmYield('film.readModel.after');
    const filmRefs = (film?.data.refs ?? []) as FilmView['refs'];
    for (const ref of filmRefs) {
      if (ref.status === 'scene_archived')
        blockers.push({ code: 'film_ref_archived', severity: 'error', ids: [ref.refId] });
      if (ref.status === 'source_unavailable')
        blockers.push({ code: 'EDITOR_SOURCE_UNAVAILABLE', severity: 'error', ids: [ref.refId] });
    }
    const spans = (film?.data.spans ?? []) as FilmView['spans'];
    const extent = isFilmDocument(document)
      ? (spans.at(-1)?.endFrame ?? '0')
      : timelineExtent(document).toString();
    if (extent === '0')
      blockers.push({
        code: 'render_timeline_empty',
        severity: 'error',
        actual: '0',
        required: '> 0',
      });
    const subtitles =
      isFilmDocument(document) && request.outputRole === 'muxed' ? document.subtitles : undefined;
    const subtitleCurrent =
      subtitles &&
      subtitleIsCurrent(subtitles, {
        filmTimelineId: request.pin.timelineId,
        filmRevision: request.pin.timelineRevision,
      });
    if (subtitles && !subtitleCurrent)
      blockers.push({
        code: 'EDITOR_SUBTITLE_NEEDS_RECONFORM',
        severity: 'error',
        ids: [request.pin.timelineId],
      });
    const transitionDocuments = isFilmDocument(document)
      ? (loadedFilm?.sceneRecords ?? []).map((r) => r.data.document as TimelineDocumentV1)
      : [document];
    // Paged bundles resolve exact pinned Scene revisions; never substitute the current head.
    if (isFilmDocument(document) && !loadedFilm?.sceneRecords.length) {
      for (const ref of document.refs) {
        const scene = await this.editor.read({
          kind: 'timeline',
          id: ref.pin.timelineId,
          revision: ref.pin.timelineRevision,
        });
        if (scene && !isFilmDocument(scene.data.document))
          transitionDocuments.push(scene.data.document as TimelineDocumentV1);
      }
    }
    const features = [
      ...transitionDocuments
        .flatMap((d) => d.transitions)
        .filter(
          (t) =>
            t.kind === 'video' &&
            !resolveVideoTransitionPreset(t.presetId, t.presetVersion, t.parameters),
        ),
      ...document.clips.filter((c) => !c.archived && c.speed.num !== c.speed.den),
    ];
    if (features.length)
      blockers.push({
        code: 'EDITOR_FEATURE_UNSUPPORTED',
        severity: 'error',
        ids: features.map((v) => v.id),
      });
    const placeholders = document.markers.filter((m) => !m.archived && m.reservesTime);
    if (placeholders.length)
      blockers.push({
        code: 'EDITOR_DRAFT_INCOMPLETE',
        severity: 'error',
        ids: placeholders.map((m) => m.id),
      });
    const unavailable = (
      timeline?.data.sourceAvailability as Array<{ clipId: string; sourceUnavailable: boolean }>
    ).filter((c) => c.sourceUnavailable);
    if (unavailable.length)
      blockers.push({
        code: 'EDITOR_SOURCE_UNAVAILABLE',
        severity: 'error',
        ids: unavailable.map((c) => c.clipId),
      });
    if (isFilmDocument(document)) await filmYield('toolchain.before');
    const ready = await this.readiness();
    if (!ready.ready)
      blockers.push({ code: ready.reason ?? 'render_not_supported', severity: 'error' });
    if (isFilmDocument(document)) await filmYield('toolchain.readiness.after');
    const directory = this.directory();
    const identity =
      ready.ready && directory
        ? await filmAsyncPhase('toolchain.verify', () => this.tooling.verify(directory))
        : null;
    if (
      identity &&
      subtitleCurrent &&
      subtitles?.burnIn &&
      subtitles.cues.length &&
      !identity.filters.includes('subtitles')
    ) {
      blockers.push({ code: 'render_subtitle_filter_missing', severity: 'error' });
    }
    for (const t of transitionDocuments
      .flatMap((d) => d.transitions)
      .filter((t) => t.kind === 'video')) {
      const preset = resolveVideoTransitionPreset(t.presetId, t.presetVersion, t.parameters);
      const refuse = () =>
        blockers.push({ code: 'EDITOR_FEATURE_UNSUPPORTED', severity: 'error', ids: [t.id] });
      if (!preset) continue;
      if (
        !ready.ready ||
        !directory ||
        !identity ||
        !this.port.getTransitionVerification ||
        !this.port.recordTransitionVerification
      ) {
        refuse();
        continue;
      }
      const lookup = {
        presetId: t.presetId,
        presetVersion: t.presetVersion,
        parametersJson: canonicalEditorJson(t.parameters),
        fixtureSuite: 'm07_gate_t_core_v1',
        compilerDigest: editorSha256({ compilerVersion: LOCAL_RENDER_COMPILER_VERSION }),
        configurationDigest: editorSha256(identity.buildConfiguration ?? ''),
        toolchainDigest: identity.ffmpeg.sha256,
      };
      let cached = this.port.getTransitionVerification(lookup);
      if (!cached && this.tooling.verifyTransitionPreset) {
        try {
          const result = await this.tooling.verifyTransitionPreset({
            directory,
            ffmpegTransition: preset.ffmpegTransition,
            binaryDigests: { ffmpeg: identity.ffmpeg.sha256, ffprobe: identity.ffprobe.sha256 },
          });
          this.port.recordTransitionVerification({
            ...lookup,
            id: 'tverify_' + editorSha256(lookup),
            resultJson: canonicalEditorJson(result),
            previewAssetId: null,
            createdAt: new Date().toISOString(),
          });
          cached = this.port.getTransitionVerification(lookup);
        } catch {
          /* Identity/process failures cannot authorize a render. */
        }
      }
      if (cached?.verified !== true) refuse();
    }
    if (isFilmDocument(document)) await filmYield('toolchain.verify.after');
    let built:
      | (ReturnType<StudioEditorService['buildRenderSpec']> & {
          partSpecs?: RenderSpecV1[];
          estimatedDiskBytes?: string;
          canonicalIdentity?: object;
          preparedPartBytes?: Array<{ digest: string; canonical: string; identity: object }>;
        })
      | null = null;
    if (profile.preset)
      try {
        const buildArguments = [
          request.pin,
          {
            compilerVersion: LOCAL_RENDER_COMPILER_VERSION,
            ffmpegVersion: identity?.ffmpeg.version ?? 'unavailable',
            ffprobeVersion: identity?.ffprobe.version ?? 'unavailable',
            binaryDigests: {
              ffmpeg: identity?.ffmpeg.sha256 ?? '0'.repeat(64),
              ffprobe: identity?.ffprobe.sha256 ?? '0'.repeat(64),
            },
            buildConfiguration: [
              `configuration_${editorSha256(identity?.buildConfiguration ?? '')}`,
            ],
            encoderImplementation: 'libx264',
            platformProfile: 'windows_x64_software',
          },
          { ...profile.preset, normalizeLoudness: request.normalizeLoudness ?? true },
          editorSha256({ profile: 'm07_structural_qc', version: 1 }),
          {
            outputRole: request.outputRole,
            ...(request.renderRange ? { renderRange: request.renderRange } : {}),
          },
        ] satisfies Parameters<StudioEditorService['buildRenderSpec']>;
        built = isFilmDocument(document)
          ? await this.editor.buildFilmRenderSpec(...buildArguments, loadedFilm ?? undefined)
          : this.editor.buildRenderSpec(...buildArguments);
        if (isFilmDocument(document)) await filmYield('film.build.after');
        if (extent !== '0') {
          if (isFilmRenderSpec(built.spec)) {
            const filmSpec = built.spec;
            const sourceIndex = Object.fromEntries(
              Object.entries(this.inputIndex(filmSpec)).map(([asset, i]) => [
                asset,
                filmSpec.parts.length + i,
              ]),
            );
            await filmYield('film.inputIndex.after');
            filmPhase('film.compile', () =>
              compileFilmRender(
                filmSpec,
                Object.fromEntries(filmSpec.parts.map((part, i) => [part.digest, i])),
                sourceIndex,
              ),
            );
            await filmYield('film.compile.after');
          } else compileLocalRender(built.spec, this.inputIndex(built.spec));
        }
      } catch (error) {
        const refusal = this.refusal(error);
        if (!blockers.some((b) => b.code === refusal.code)) blockers.push(refusal);
      }
    if (!folder) blockers.push({ code: 'export_destination_not_configured', severity: 'warning' });
    const view: RenderPreflight = {
      ready: !blockers.some((b) => b.severity === 'error'),
      preset: profile.preset
        ? {
            id: profile.preset.presetId,
            width: profile.preset.width,
            height: profile.preset.height,
            fps: profile.preset.fps,
            sampleRate: profile.preset.sampleRate,
          }
        : null,
      timeline: {
        width: document.output.width,
        height: document.output.height,
        fps: document.output.fps,
        sampleRate: document.output.sampleRate,
        durationFrames: extent,
        fitPolicy: document.output.fitPolicy ?? 'contain',
      },
      destination: { configured: Boolean(folder), folder },
      blockers,
      ...(built?.estimatedDiskBytes !== undefined
        ? { estimatedDiskBytes: built.estimatedDiskBytes }
        : {}),
    };
    return { view, built };
  }
  public async prepare(input: unknown) {
    const request = renderPrepareRequestSchema.parse(input);
    const { view, built } = await this.evaluate(request);
    if (!view.ready || !built) this.refuse(view.blockers);
    const partBytes: Array<{ digest: string; canonical: string; identity?: object }> = [];
    if (isFilmRenderSpec(built.spec))
      for (let i = 0; i < (built.partSpecs?.length ?? 0); i += 12) {
        await filmYield('film.evaluate.boundary');
        if (built.preparedPartBytes) partBytes.push(...built.preparedPartBytes.slice(i, i + 12));
        else
          for (const part of (built.partSpecs ?? []).slice(i, i + 12)) {
            const identity = built.spec.parts[partBytes.length];
            if (!identity) throw new StudioRenderError('render_spec_invalid');
            partBytes.push({ digest: identity.digest, canonical: canonicalEditorJson(part) });
          }
      }
    if (isFilmRenderSpec(built.spec)) await filmYield('persist.prepare.before');
    filmPhase('persist.prepare', () =>
      this.port.prepareRender(
        built.spec,
        new TextDecoder().decode(built.canonicalBytes),
        built.digest,
        built.partSpecs,
        partBytes.length ? partBytes : undefined,
        built.canonicalIdentity,
      ),
    );
    return {
      specDigest: built.digest,
      ownerId: built.spec.ownerId,
      timelineRevision: built.spec.timelineRevision,
      outputRole: built.spec.outputRole,
      frameCount: built.spec.output.frameCount,
    };
  }
  private assertFilmReadiness(spec: FilmRenderSpecV1) {
    const refs = spec.spans.filter((span) => span.kind === 'scene').length;
    if (refs > FILM_PUBLISHED_RENDER_REF_LIMIT)
      this.refuse([
        {
          code: 'render_film_too_large',
          severity: 'error',
          actual: String(refs),
          required: String(FILM_PUBLISHED_RENDER_REF_LIMIT),
        },
      ]);
  }
  public async submit(input: unknown) {
    const { specDigest } = digestInput.parse(input),
      spec = this.spec(specDigest);
    if (isFilmRenderSpec(spec)) this.assertFilmReadiness(spec);
    const evaluation = isFilmRenderSpec(spec)
      ? null
      : await this.evaluate({
          pin: {
            assemblyId: spec.assemblyId,
            assemblyRevision: spec.assemblyRevision,
            timelineId: spec.timelineId,
            timelineRevision: spec.timelineRevision,
          },
          presetId: 'auto',
          presetVersion: 1,
          outputRole: spec.outputRole,
          renderRange: spec.renderRange,
        });
    if (evaluation && !evaluation.view.ready) this.refuse(evaluation.view.blockers);
    try {
      await this.verifyToolchain(spec);
      const existing = this.port.findRenderJob(specDigest);
      if (existing) return existing;
      if (isFilmRenderSpec(spec)) await filmYield('persist.submit.before');
      return filmPhase('persist.submit', () =>
        this.port.submitRender(specDigest, () => this.assertSources(spec)),
      );
    } catch (error) {
      this.refuse([this.refusal(error)]);
    }
  }
  public get(input: unknown) {
    const { id } = idInput.parse(input);
    const job = this.port.getRenderJob(id);
    if (!job) throw new StudioRenderError('render_not_found');
    return job;
  }
  public list(input: unknown) {
    const { ownerId } = z.object({ ownerId: editorId }).strict().parse(input);
    return this.port.listRenderJobs(ownerId);
  }
  public cancel(input: unknown) {
    const { id, expectedRevision } = mutateInput.parse(input);
    return this.port.cancelRender(id, expectedRevision);
  }
  public retryLocal(input: unknown) {
    const { id, expectedRevision } = mutateInput.parse(input);
    const job = this.get({ id }),
      spec = this.spec(job.specDigest);
    if (isFilmRenderSpec(spec)) this.assertFilmReadiness(spec);
    return this.port.retryRender(id, expectedRevision);
  }
  public exportRetry(input: unknown) {
    const { id } = idInput.parse(input);
    return this.port.retryRenderExport(id);
  }
  public spec(digest: string) {
    const spec = this.port.getRenderSpec(digest);
    if (!spec) throw new StudioRenderError('render_spec_not_found');
    return spec;
  }
  public inputIndex(spec: RenderSpecV1) {
    return filmPhase('film.inputIndex', () =>
      Object.fromEntries(
        [...new Set(spec.sources.map((s) => s.assetId))].sort().map((id, i) => [id, i]),
      ),
    );
  }
  public async verifyToolchain(
    spec: RenderSpecV1,
    purpose: 'final' | 'part' | 'preview' = 'final',
  ) {
    const readiness = await this.readiness();
    if (!readiness.ready) throw new StudioRenderError(readiness.reason ?? 'render_not_ready');
    const directory = this.directory();
    if (!directory) throw new StudioRenderError('not_configured');
    const identity = await filmAsyncPhase('toolchain.verify', () =>
      this.tooling.verify(directory, purpose === 'final'),
    );
    if (
      identity.ffmpeg.sha256 !== spec.toolchain.binaryDigests.ffmpeg ||
      identity.ffprobe.sha256 !== spec.toolchain.binaryDigests.ffprobe
    )
      throw new StudioRenderError('render_toolchain_changed');
    return directory;
  }
  public managedAssetRoot() {
    return this.files.managedAssetRoot?.();
  }
  public assertCompletedFilm(spec: FilmRenderSpecV1, digest = editorSha256(spec)) {
    this.assertSources(spec, digest);
    if (!this.port.assertFilmPartsCompleted) throw new StudioRenderError('render_spec_invalid');
    this.port.assertFilmPartsCompleted(digest);
  }
  public assertSources(spec: RenderSpecV1, digest?: string) {
    if (isFilmRenderSpec(spec)) {
      if (!this.port.assertFilmRenderEligible) throw new StudioRenderError('render_spec_invalid');
      this.port.assertFilmRenderEligible(digest ?? editorSha256(spec));
      return;
    }
    const { fpsNum, fpsDen, frameCount: _frames, ...output } = spec.output;
    void _frames;
    const built = this.editor.buildRenderSpec(
      {
        assemblyId: spec.assemblyId,
        assemblyRevision: spec.assemblyRevision,
        timelineId: spec.timelineId,
        timelineRevision: spec.timelineRevision,
      },
      { ...spec.toolchain, compilerVersion: spec.compilerVersion },
      { ...output, fps: { num: fpsNum, den: fpsDen } },
      spec.qcProfileDigest,
      { outputRole: spec.outputRole, renderRange: spec.renderRange },
    );
    if (editorSha256(built.spec) !== editorSha256(spec))
      throw new StudioRenderError('render_source_unavailable');
  }
  public async inputs(spec: RenderSpecV1): Promise<string[]> {
    if (isFilmRenderSpec(spec)) return (await this.filmInputs(spec)).paths;
    this.assertSources(spec);
    return this.verifiedSourcePaths(spec);
  }
  private async verifiedSourcePaths(spec: RenderSpecV1, identities?: VerifiedFile[]) {
    const paths = new Map<string, string>();
    for (const pin of spec.sources) {
      const stored = this.port.renderInput(pin.sourceId);
      if (
        stored?.assetId !== pin.assetId ||
        stored.sha256 !== pin.sha256 ||
        String(stored.sizeBytes) !== pin.length
      )
        throw new StudioRenderError('render_source_unavailable');
      const handle = await this.files.openManagedAsset(stored.internalRelativePath);
      try {
        if (handle.size !== stored.sizeBytes || (await handle.sha256()) !== pin.sha256)
          throw new StudioRenderError('render_source_unavailable');
        identities?.push({
          relativePath: stored.internalRelativePath,
          size: handle.size,
          modifiedMs: handle.modifiedMs,
          fileId: handle.fileId ?? null,
          error: 'render_source_unavailable',
        });
      } finally {
        await handle.close();
      }
      paths.set(pin.assetId, await this.files.managedAssetPath(stored.internalRelativePath));
    }
    return [...paths].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, p]) => p);
  }
  public async filmInputs(spec: FilmRenderSpecV1) {
    this.assertSources(spec);
    const parts: RenderPartAsset[] = [],
      paths: string[] = [],
      partInputs: Record<string, number> = {},
      identities: VerifiedFile[] = [];
    for (const part of spec.parts) {
      const stored = this.port.renderPartAsset(part.digest, part.role);
      if (!stored) throw new StudioRenderError('render_part_failed');
      let handle: Awaited<ReturnType<ManagedAssetFilePort['openManagedAsset']>>;
      try {
        handle = await this.files.openManagedAsset(stored.internalRelativePath);
      } catch {
        throw new StudioRenderError('render_part_integrity_failed');
      }
      try {
        if (handle.size !== stored.sizeBytes || (await handle.sha256()) !== stored.sha256)
          throw new StudioRenderError('render_part_integrity_failed');
        identities.push({
          relativePath: stored.internalRelativePath,
          size: handle.size,
          modifiedMs: handle.modifiedMs,
          fileId: handle.fileId ?? null,
          error: 'render_part_failed',
        });
      } finally {
        await handle.close();
      }
      partInputs[part.digest] = paths.length;
      paths.push(await this.files.managedAssetPath(stored.internalRelativePath));
      parts.push(stored);
    }
    const sourceInputs = Object.fromEntries(
      Object.entries(this.inputIndex(spec)).map(([asset, index]) => [asset, index + paths.length]),
    );
    paths.push(...(await this.verifiedSourcePaths(spec, identities)));
    return { paths, partInputs, sourceInputs, parts, identities };
  }
  /** Phase 1 is outside the write transaction. Managed files are immutable by app contract;
   * cheap file identity probes detect external replacement/modification without hashing under lock. */
  public async checkFilmPromotionFiles(
    spec: FilmRenderSpecV1,
    proof: { identities: VerifiedFile[] },
  ) {
    this.assertSources(spec);
    for (const expected of proof.identities) {
      try {
        const handle = await this.files.openManagedAsset(expected.relativePath);
        try {
          if (
            handle.size !== expected.size ||
            handle.modifiedMs !== expected.modifiedMs ||
            (expected.fileId !== null && handle.fileId !== expected.fileId)
          )
            throw new StudioRenderError(expected.error);
        } finally {
          await handle.close();
        }
      } catch {
        throw new StudioRenderError(expected.error);
      }
    }
  }
  public async promoteFilm(
    claim: RenderClaim,
    asset: RenderStoredAsset,
    spec: FilmRenderSpecV1,
    proof: { parts: RenderPartAsset[]; identities: VerifiedFile[] },
    beforeTransaction?: () => Promise<void> | void,
  ) {
    // Also probe after the between-phases test hook, immediately before entering phase 2.
    await this.checkFilmPromotionFiles(spec, proof);
    const digest = editorSha256(spec);
    await filmYield('persist.promote.before');
    await beforeTransaction?.();
    filmPhase('persist.promote', () =>
      this.port.promoteRender(
        claim,
        asset,
        () => this.assertSources(spec, digest),
        proof.parts,
        digest,
      ),
    );
  }
  public promote(claim: RenderClaim, asset: RenderStoredAsset, parts?: RenderPartAsset[]) {
    const job = this.port.getRenderJob(claim.jobId);
    if (!job) throw new StudioRenderError('render_not_found');
    const spec = this.spec(job.specDigest);
    const digest = isFilmRenderSpec(spec) ? editorSha256(spec) : undefined;
    this.port.promoteRender(claim, asset, () => this.assertSources(spec, digest), parts, digest);
  }
}
