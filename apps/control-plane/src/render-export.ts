import { subtitlesForRender, writeSrt } from '../../../packages/domain/src/subtitle-document';
import { isFilmRenderSpec } from '../../../packages/contracts/src/editor-render';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync } from 'node:fs';
import { link, lstat, mkdir, open, realpath, unlink } from 'node:fs/promises';
import path from 'node:path';
import type {
  StudioRenderPersistencePort,
  RenderExportRecord,
} from '../../../packages/contracts/src/studio-render';
import type { StudioRenderService } from '../../../packages/application/src/studio-render';
import type { ManagedAssetFilePort } from '../../../packages/application/src/media-delivery';
import {
  ProjectExportError,
  normalizeProjectOutputFolder,
  contained,
  rejectReparseComponents,
  conflictRelative,
} from './export-files';
import { openWithExplorer, type ProjectExportLauncher } from './project-export';
type Options = { copiedChunk?: () => Promise<void>; launcher?: ProjectExportLauncher };
export class RenderExportTestCrash extends Error {}
async function matches(file: string, hash: string, size: number) {
  let handle;
  try {
    rejectReparseComponents(file);
    handle = await open(file, 'r');
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size !== size) return false;
    const digest = createHash('sha256'),
      buffer = Buffer.allocUnsafe(64 * 1024);
    for (;;) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
      if (!bytesRead) break;
      digest.update(buffer.subarray(0, bytesRead));
    }
    return digest.digest('hex') === hash;
  } catch {
    return false;
  } finally {
    await handle?.close();
  }
}
function subtitleSidecar(spec: ReturnType<StudioRenderService['spec']>) {
  if (!isFilmRenderSpec(spec) || !spec.subtitles) return undefined;
  const fps = { num: spec.output.fpsNum, den: spec.output.fpsDen };
  const doc = subtitlesForRender(
    spec.subtitles,
    {
      filmTimelineId: spec.timelineId,
      filmRevision: spec.timelineRevision,
    },
    fps,
    spec.output.frameCount,
  );
  if (!doc?.cues.length) return undefined;
  const bytes = Buffer.from(writeSrt(doc, fps), 'utf8');
  return { bytes, sha256: createHash('sha256').update(bytes).digest('hex') };
}
const sidecarPath = (video: string) =>
  video.slice(0, video.length - path.extname(video).length) + '.srt';

async function publishFile(temp: string, candidate: string, hash: string, size: number) {
  rejectReparseComponents(candidate);
  try {
    await link(temp, candidate);
    return 'linked' as const;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    return (await matches(candidate, hash, size)) ? ('matched' as const) : ('collision' as const);
  }
}

async function removeExportLink(temp: string, candidate: string) {
  const source = await lstat(temp, { bigint: true });
  const target = await lstat(candidate, { bigint: true }).catch(() => null);
  if (target && source.dev === target.dev && source.ino === target.ino) await unlink(candidate);
}

/** One export lane. Every path is derived from an immutable stored identity. */
export class RenderExporter {
  constructor(
    private readonly port: StudioRenderPersistencePort,
    private readonly service: StudioRenderService,
    private readonly files: ManagedAssetFilePort,
    private readonly options: Options = {},
  ) {}
  guard(record: RenderExportRecord) {
    const job = this.port.getRenderJob(record.renderJobId);
    if (job?.state !== 'completed' || job.assetId !== record.assetId)
      throw new ProjectExportError('render_source_unavailable', 'Render unavailable');
    const spec = this.service.spec(job.specDigest);
    this.service.assertSources(spec);
    return spec;
  }
  async location(record: RenderExportRecord, create: boolean) {
    if (!/^rexport_[a-f0-9]{32}$/u.test(record.id))
      throw new ProjectExportError('export_identity_invalid', 'Invalid export identity');
    if (!record.destinationFolder)
      throw new ProjectExportError('not_configured', 'Output folder unavailable');
    const folder = path.resolve(normalizeProjectOutputFolder(record.destinationFolder));
    rejectReparseComponents(folder);
    if (!existsSync(folder) || !lstatSync(folder).isDirectory())
      throw new ProjectExportError('folder_unavailable', 'Output folder unavailable');
    const file = path.resolve(folder, record.relativePath),
      parent = path.dirname(file);
    if (!record.relativePath || !contained(folder, file))
      throw new ProjectExportError('path_traversal', 'Export path escapes output folder');
    rejectReparseComponents(parent);
    if (create) await mkdir(parent, { recursive: true });
    rejectReparseComponents(parent);
    if (!contained(await realpath(folder), await realpath(parent)))
      throw new ProjectExportError('reparse_escape', 'Export path escapes output folder');
    return { folder, file, parent, temp: path.join(parent, `.echoo-partial-${record.id}`) };
  }
  async recover() {
    for (const record of this.port.recoverRenderExports()) {
      try {
        const { temp } = await this.location(record, false);
        for (const candidate of [temp, temp + '.srt']) {
          rejectReparseComponents(candidate);
          if (existsSync(candidate)) {
            if (!lstatSync(candidate).isFile())
              throw new ProjectExportError('reparse_escape', 'Invalid export temporary');
            await unlink(candidate);
          }
        }
        this.port.resetRenderExport(record.id);
      } catch (error) {
        this.port.finishRenderExport(
          record.id,
          null,
          error instanceof ProjectExportError ? error.code : 'export_recovery_failed',
        );
      }
    }
  }
  async processNext() {
    const record = this.port.claimRenderExport();
    if (!record) return false;
    try {
      const relative = await this.copy(record);
      this.port.finishRenderExport(record.id, relative, null);
    } catch (error) {
      if (error instanceof RenderExportTestCrash) throw error;
      this.port.finishRenderExport(
        record.id,
        null,
        error instanceof ProjectExportError ? error.code : 'export_io_failed',
      );
    }
    return true;
  }
  private async copy(record: RenderExportRecord) {
    const spec = this.guard(record);
    if (isFilmRenderSpec(spec)) this.service.assertCompletedFilm(spec);
    const location = await this.location(record, true);
    const sidecar = subtitleSidecar(spec);
    const subtitleTemp = location.temp + '.srt';
    let preserve = false,
      ownsTemp = false,
      ownsSubtitleTemp = false;
    try {
      const input = await this.files.openManagedAsset(record.internalRelativePath);
      try {
        if (input.size !== record.expectedSizeBytes)
          throw new ProjectExportError('managed_asset_mismatch', 'Managed asset mismatch');
        const output = await open(location.temp, 'wx');
        ownsTemp = true;
        try {
          const hash = createHash('sha256');
          let size = 0;
          for await (const raw of input.stream(0, input.size - 1)) {
            const chunk = raw as Buffer;
            hash.update(chunk);
            size += chunk.length;
            let offset = 0;
            while (offset < chunk.length) {
              const written = await output.write(chunk, offset, chunk.length - offset);
              offset += written.bytesWritten;
            }
            await this.options.copiedChunk?.();
          }
          if (size !== record.expectedSizeBytes || hash.digest('hex') !== record.expectedSha256)
            throw new ProjectExportError('managed_asset_mismatch', 'Managed asset mismatch');
          await output.sync();
        } finally {
          await output.close();
        }
      } finally {
        await input.close();
      }
      if (sidecar) {
        const output = await open(subtitleTemp, 'wx');
        ownsSubtitleTemp = true;
        try {
          await output.writeFile(sidecar.bytes);
          await output.sync();
        } finally {
          await output.close();
        }
      }
      const refreshed = this.guard(record);
      if (isFilmRenderSpec(refreshed)) this.service.assertCompletedFilm(refreshed);
      for (let collision = 0; collision <= 99; collision++) {
        const relative =
          collision === 0 ? record.relativePath : conflictRelative(record.relativePath, collision);
        const candidate = path.resolve(location.folder, relative);
        await this.location(record, false);
        const subtitle = sidecarPath(candidate);
        let subtitleLinked = false;
        if (sidecar) {
          if (
            existsSync(candidate) &&
            !(await matches(candidate, record.expectedSha256, record.expectedSizeBytes))
          )
            continue;
          const result = await publishFile(
            subtitleTemp,
            subtitle,
            sidecar.sha256,
            sidecar.bytes.length,
          );
          if (result === 'collision') continue;
          subtitleLinked = result === 'linked';
        }
        let accepted = false;
        try {
          accepted =
            (await publishFile(
              location.temp,
              candidate,
              record.expectedSha256,
              record.expectedSizeBytes,
            )) !== 'collision';
          if (accepted) return path.relative(location.folder, candidate);
        } finally {
          if (subtitleLinked && !accepted) await removeExportLink(subtitleTemp, subtitle);
        }
      }
      throw new ProjectExportError('collision_limit', 'No collision-safe name remains');
    } catch (error) {
      preserve = error instanceof RenderExportTestCrash;
      throw error;
    } finally {
      if (ownsTemp && !preserve) await unlink(location.temp).catch(() => undefined);
      if (ownsSubtitleTemp && !preserve) await unlink(subtitleTemp).catch(() => undefined);
    }
  }
  async open(exportId: string, folder: boolean) {
    const record = this.port.getRenderExport(exportId);
    if (record?.state !== 'exported')
      throw new ProjectExportError('export_not_openable', 'Export unavailable');
    const spec = this.guard(record);
    if (isFilmRenderSpec(spec)) this.service.assertCompletedFilm(spec);
    const location = await this.location(record, false);
    if (!(await matches(location.file, record.expectedSha256, record.expectedSizeBytes)))
      throw new ProjectExportError('export_mismatch', 'Export unavailable');
    const sidecar = subtitleSidecar(spec);
    if (
      sidecar &&
      !(await matches(sidecarPath(location.file), sidecar.sha256, sidecar.bytes.length))
    )
      throw new ProjectExportError('export_mismatch', 'Subtitle sidecar unavailable');
    await openWithExplorer(
      folder ? ['/select,', location.file] : [location.file],
      this.options.launcher,
    );
  }
}
export class RenderExportSupervisor {
  private timer: NodeJS.Timeout | undefined;
  private running = false;
  private active: Promise<void> | undefined;
  constructor(private readonly worker: RenderExporter) {}
  start() {
    if (this.running) return;
    this.running = true;
    this.active = this.worker.recover().then(() => this.schedule(0));
  }
  async stop() {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    await this.active;
  }
  schedule(delay: number) {
    if (!this.running) return;
    this.timer = setTimeout(() => {
      this.active = this.tick();
    }, delay);
    this.timer.unref();
  }
  async tick() {
    try {
      const processed = await this.worker.processNext();
      this.schedule(processed ? 0 : 250);
    } catch {
      this.schedule(250);
    }
  }
}
