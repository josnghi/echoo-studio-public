import { filmPhase, filmAsyncPhase } from '../../../packages/application/src/film-work';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, rm, lstat, copyFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import type { StudioRenderService } from '../../../packages/application/src/studio-render';
import type { ManagedAssetStore } from '../../../packages/asset-store/src/index';
import {
  compileLocalRender,
  RENDER_POLICY,
} from '../../../packages/domain/src/local-render-compiler';
import {
  StudioRenderError,
  type StudioRenderPersistencePort,
  type LocalRenderToolPort,
  type RenderOutputInspection,
  type RenderClaim,
} from '../../../packages/contracts/src/studio-render';
import { isFilmRenderSpec, type RenderSpecV1 } from '../../../packages/contracts/src/editor-render';
import {
  FILM_TRUE_PEAK_CEILING_DBTP,
  usesFilmLoudnessPostLimiter,
} from '../../../packages/domain/src/render-loudness';
import { compileFilmRender } from '../../../packages/domain/src/film-render-compiler';

export type LocalRenderScheduler = { schedule(delay: number, callback: () => void): () => void };
const scheduler: LocalRenderScheduler = {
  schedule(delay, callback) {
    const timer = setTimeout(callback, delay);
    timer.unref();
    return () => clearTimeout(timer);
  },
};
export class LocalRenderTestCrash extends Error {}
type Phase =
  | 'beforeSpawn'
  | 'afterRender'
  | 'afterValidation'
  | 'afterBlob'
  | 'beforePromotion'
  | 'betweenFilmPromotionPhases'
  | 'beforeFilmPromotionTransaction';
export type LocalRenderOptions = {
  owner?: string;
  scheduler?: LocalRenderScheduler;
  clock?: { now(): Date };
  barrierForTesting?: (phase: Phase, claim: RenderClaim) => void | Promise<void>;
};

export function assertRenderOutput(spec: RenderSpecV1, result: RenderOutputInspection) {
  const video = result.streams.filter((s) => s.kind === 'video'),
    audio = result.streams.filter((s) => s.kind === 'audio');
  const hasVideo = spec.outputRole === 'muxed' || spec.outputRole === 'video_only',
    hasAudio = spec.outputRole !== 'video_only';
  const fail = () => {
    throw new StudioRenderError('render_qc_mismatch');
  };
  if (
    result.streams.length !== Number(hasVideo) + Number(hasAudio) ||
    video.length !== Number(hasVideo) ||
    audio.length !== Number(hasAudio)
  )
    fail();
  if (hasVideo) {
    const v = video[0];
    if (
      v?.codec !== 'h264' ||
      v.width !== spec.output.width ||
      v.height !== spec.output.height ||
      v.pixelFormat !== 'yuv420p' ||
      v.fps !== `${String(spec.output.fpsNum)}/${String(spec.output.fpsDen)}` ||
      v.frames !== spec.output.frameCount
    )
      fail();
  }
  if (hasAudio) {
    const a = audio[0],
      samples = Number(BigInt(spec.audioSpan.endSample) - BigInt(spec.audioSpan.startSample));
    if (
      a?.codec !== (spec.outputRole === 'muxed' ? 'aac' : 'pcm_f32le') ||
      a.sampleRate !== 48000 ||
      a.channels !== 2 ||
      result.decodedSamples !== samples ||
      a.durationSamples !== samples
    )
      fail();
    if (
      spec.outputRole === 'muxed' &&
      (result.firstAudioTime === null || Math.abs(result.firstAudioTime) > 0.001)
    )
      fail();
  }
}
async function fileIdentity(file: string) {
  const h = await open(file, 'r');
  try {
    const info = await h.stat();
    if (!info.isFile() || !info.size) throw new StudioRenderError('render_qc_mismatch');
    const hash = createHash('sha256'),
      buffer = Buffer.allocUnsafe(64 * 1024);
    let position = 0;
    for (;;) {
      const { bytesRead } = await h.read(buffer, 0, buffer.length, position);
      if (!bytesRead) break;
      hash.update(buffer.subarray(0, bytesRead));
      position += bytesRead;
    }
    return { sha256: hash.digest('hex'), sizeBytes: position };
  } finally {
    await h.close();
  }
}

/** One local lane, independently fenced from generation workers and provider approvals. */
export class LocalRenderSupervisor {
  private readonly owner: string;
  private readonly scheduler: LocalRenderScheduler;
  private running = false;
  private stopping = false;
  private cancelPoll: (() => void) | undefined;
  private controller: AbortController | undefined;
  private pending: Promise<boolean> | undefined;
  constructor(
    private readonly port: StudioRenderPersistencePort,
    private readonly service: StudioRenderService,
    private readonly tools: LocalRenderToolPort,
    private readonly assets: ManagedAssetStore,
    private readonly workRoot: string,
    private readonly options: LocalRenderOptions = {},
  ) {
    this.owner = options.owner ?? `renderer_${randomUUID().replaceAll('-', '')}`;
    this.scheduler = options.scheduler ?? scheduler;
  }
  public start() {
    if (this.running) return;
    this.stopping = false;
    this.running = true;
    this.schedule(0);
  }
  public async stop() {
    this.stopping = true;
    this.running = false;
    this.cancelPoll?.();
    this.controller?.abort();
    await this.pending?.catch(() => false);
  }
  private schedule(delay: number) {
    this.cancelPoll = this.scheduler.schedule(delay, () => {
      if (!this.running) return;
      this.pending = this.processNext();
      void this.pending
        .catch(() => false)
        .finally(() => {
          this.pending = undefined;
          if (this.running) this.schedule(250);
        });
    });
  }
  private attemptDirectory(id: string) {
    if (!/^rattempt_[a-f0-9]{32}$/u.test(id)) throw new StudioRenderError('render_attempt_invalid');
    const root = path.resolve(this.workRoot),
      folder = path.resolve(root, id);
    if (!folder.startsWith(`${root}${path.sep}`))
      throw new StudioRenderError('render_attempt_invalid');
    return folder;
  }
  public async processNext(): Promise<boolean> {
    if (this.controller) return false;
    const claim = filmPhase('render.claim', () => {
      this.port.recoverRenders();
      return this.port.claimRender(this.owner, RENDER_POLICY.leaseMs);
    });
    if (!claim) return false;
    const controller = new AbortController();
    this.controller = controller;
    let stopHeartbeat: (() => void) | undefined,
      leaseLost = false;
    const heartbeat = () => {
      try {
        if (!this.port.heartbeatRender(claim, RENDER_POLICY.leaseMs)) controller.abort();
      } catch {
        leaseLost = true;
        controller.abort();
      }
      if (!controller.signal.aborted)
        stopHeartbeat = this.scheduler.schedule(RENDER_POLICY.heartbeatMs, heartbeat);
    };
    stopHeartbeat = this.scheduler.schedule(RENDER_POLICY.heartbeatMs, heartbeat);
    const folder = this.attemptDirectory(claim.attemptId);
    let preserve = false,
      recoveredFolder: string | undefined;
    try {
      const job = this.port.getRenderJob(claim.jobId);
      if (!job) throw new StudioRenderError('render_not_found');
      const spec = this.service.spec(job.specDigest),
        directory = await filmAsyncPhase('render.toolchain', () =>
          this.service.verifyToolchain(spec, job.purpose ?? 'final'),
        );
      const filmInputs = isFilmRenderSpec(spec)
        ? await filmAsyncPhase('render.inputs', () => this.service.filmInputs(spec))
        : null;
      const inputs =
          filmInputs?.paths ??
          (await filmAsyncPhase('render.inputs', () => this.service.inputs(spec))),
        plan =
          isFilmRenderSpec(spec) && filmInputs
            ? compileFilmRender(spec, filmInputs.partInputs, filmInputs.sourceInputs)
            : compileLocalRender(spec, this.service.inputIndex(spec));
      await mkdir(this.workRoot, { recursive: true });
      if ((await lstat(this.workRoot)).isSymbolicLink())
        throw new StudioRenderError('render_attempt_invalid');
      await mkdir(folder, { recursive: true });
      if ((await lstat(folder)).isSymbolicLink())
        throw new StudioRenderError('render_attempt_invalid');
      const output = path.join(folder, plan.mimeType === 'audio/wav' ? 'output.wav' : 'output.mp4');
      await this.options.barrierForTesting?.('beforeSpawn', claim);
      if (this.port.renderCancelled(claim) || controller.signal.aborted)
        throw new StudioRenderError('render_cancelled');
      let reused = false;
      const recovered = this.port.renderRecoveryManifest(claim);
      if (recovered?.specDigest === job.specDigest && recovered.file === path.basename(output)) {
        const old = path.join(this.attemptDirectory(recovered.attemptId), recovered.file);
        if (isFilmRenderSpec(spec) || job.purpose === 'part') recoveredFolder = path.dirname(old);
        try {
          if (!(await lstat(path.dirname(old))).isSymbolicLink() && (await lstat(old)).isFile()) {
            const identity = await fileIdentity(old);
            if (
              identity.sha256 === recovered.sha256 &&
              identity.sizeBytes === recovered.sizeBytes
            ) {
              await copyFile(old, output, constants.COPYFILE_EXCL);
              reused = true;
            }
          }
        } catch {
          /* Missing/unusable private output: a fresh local render is safe. */
        }
      }
      const result = reused
        ? {
            kind: 'exited' as const,
            exitCode: 0,
            diagnostic: '',
            audioReceipt: recovered?.audioReceipt,
          }
        : await filmAsyncPhase('render.encode', () =>
            this.tools.render({
              directory,
              arguments: plan.arguments,
              inputs,
              binaryDigests: spec.toolchain.binaryDigests,
              trustedRoots: [this.service.managedAssetRoot(), this.workRoot].filter(
                (root): root is string => !!root,
              ),
              output,
              cwd: folder,
              timeoutMs: RENDER_POLICY.timeoutMs,
              signal: controller.signal,
              progress: (frame) => {
                if (
                  !this.port.heartbeatRender(
                    claim,
                    RENDER_POLICY.leaseMs,
                    Math.min(frame, Number(spec.output.frameCount)),
                  )
                )
                  controller.abort();
              },
              ...('filePlan' in plan ? { filePlan: plan.filePlan } : {}),
              ...('loudnessAnalysis' in plan && plan.loudnessAnalysis
                ? { loudnessAnalysis: plan.loudnessAnalysis }
                : {}),
              ...(spec.outputRole === 'audio_bed' || spec.outputRole === 'dialogue_key'
                ? { audioProgressFps: { num: spec.output.fpsNum, den: spec.output.fpsDen } }
                : {}),
            }),
          );
      await this.options.barrierForTesting?.('afterRender', claim);
      if (leaseLost) throw new StudioRenderError('render_lease_lost');
      if (
        result.kind === 'cancelled' ||
        controller.signal.aborted ||
        this.port.renderCancelled(claim)
      )
        throw new StudioRenderError('render_cancelled');
      if (result.kind !== 'exited' || result.exitCode !== 0)
        throw new StudioRenderError(
          result.kind === 'timeout' ? 'render_timeout' : 'render_process_failed',
        );
      this.port.renderValidating(claim);
      const inspection = await filmAsyncPhase('render.qc', () =>
        this.tools.inspectRender(
          directory,
          output,
          controller.signal,
          spec.toolchain.binaryDigests,
        ),
      );
      assertRenderOutput(spec, inspection);
      await this.options.barrierForTesting?.('afterValidation', claim);
      if (this.port.renderCancelled(claim)) throw new StudioRenderError('render_cancelled');
      const identity = await filmAsyncPhase('render.outputHash', () => fileIdentity(output));
      this.port.renderManifest(claim, {
        schemaVersion: 1,
        specDigest: job.specDigest,
        attemptId: claim.attemptId,
        outputRole: spec.outputRole,
        file: path.basename(output),
        ...(result.audioReceipt ? { audioReceipt: result.audioReceipt } : {}),
        ...identity,
      });
      if (isFilmRenderSpec(spec) && spec.outputRole === 'muxed' && spec.output.normalizeLoudness) {
        const loudness = result.audioReceipt?.finalLoudness;
        if (!loudness && usesFilmLoudnessPostLimiter(spec.compilerVersion))
          throw new StudioRenderError('render_loudness_unavailable');
        if (loudness?.truePeakDbtp != null && loudness.truePeakDbtp > FILM_TRUE_PEAK_CEILING_DBTP)
          throw new StudioRenderError('render_true_peak_exceeded');
      }
      const stored = await filmAsyncPhase('render.assetPut', () =>
        this.assets.putMediaFile(
          output,
          plan.mimeType,
          (this.options.clock?.now() ?? new Date()).toISOString(),
          identity,
        ),
      );
      await this.options.barrierForTesting?.('afterBlob', claim);
      // Re-hash source bytes and re-read eligibility immediately before the fenced transaction.
      if (!isFilmRenderSpec(spec))
        await filmAsyncPhase('render.inputRehash', () => this.service.inputs(spec));
      await this.options.barrierForTesting?.('beforePromotion', claim);
      if (isFilmRenderSpec(spec) && filmInputs) {
        await this.service.checkFilmPromotionFiles(spec, filmInputs);
        await this.options.barrierForTesting?.('betweenFilmPromotionPhases', claim);
        await this.service.promoteFilm(claim, stored, spec, filmInputs, () =>
          this.options.barrierForTesting?.('beforeFilmPromotionTransaction', claim),
        );
      } else filmPhase('render.promotion', () => this.service.promote(claim, stored));
    } catch (error) {
      if (error instanceof LocalRenderTestCrash) {
        preserve = true;
        throw error;
      }
      const code =
        error && typeof error === 'object' && 'code' in error
          ? String(error.code)
          : 'render_failed';
      if (this.stopping && code === 'render_cancelled' && !this.port.renderCancelled(claim)) {
        preserve = true;
        return true;
      }
      const safe =
        code.startsWith('EDITOR_SOURCE') || code === 'MEDIA_ASSET_UNAVAILABLE'
          ? 'render_source_unavailable'
          : code === 'MEDIA_TOOLING_CHANGED' || code === 'identity_changed'
            ? 'render_toolchain_changed'
            : code.startsWith('render_') || code === 'film_ref_archived'
              ? code
              : 'render_failed';
      try {
        this.port.finishRender(claim, code === 'render_cancelled' ? 'cancelled' : 'failed', safe);
      } catch {
        preserve = true; /* Lost fence: the replacement worker owns recovery. */
      }
    } finally {
      stopHeartbeat?.();
      this.controller = undefined;
      if (!preserve) await rm(folder, { recursive: true, force: true }).catch(() => undefined);
      if (
        !preserve &&
        recoveredFolder &&
        ['completed', 'cancelled'].includes(this.port.getRenderJob(claim.jobId)?.state ?? '')
      )
        await rm(recoveredFolder, { recursive: true, force: true }).catch(() => undefined);
    }
    return true;
  }
}
