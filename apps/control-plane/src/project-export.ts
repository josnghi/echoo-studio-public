import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, statSync } from 'node:fs';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  ProjectExportError,
  normalizeProjectOutputFolder,
  contained,
  rejectReparseComponents,
  conflictRelative,
} from './export-files';
export { ProjectExportError, normalizeProjectOutputFolder } from './export-files';
import type { ManagedAssetStore } from '../../../packages/asset-store/src/index';
import type { SqliteStore, StudioMediaExportRecord } from '../../../packages/persistence/src/index';

async function fileMatches(
  file: string,
  expectedHash: string,
  expectedLength: number,
): Promise<boolean> {
  try {
    const bytes = await readFile(file);
    return (
      bytes.byteLength === expectedLength &&
      createHash('sha256').update(bytes).digest('hex') === expectedHash
    );
  } catch {
    return false;
  }
}

export class ProjectMediaExporter {
  public constructor(
    private readonly store: SqliteStore,
    private readonly assets: ManagedAssetStore,
  ) {}

  public recover(): void {
    this.store.recoverStudioMediaExports();
    this.store.reconcileStudioMediaExports();
  }

  public async processNext(): Promise<boolean> {
    const record = this.store.claimNextStudioMediaExport();
    if (!record) return false;
    try {
      const relativePath = await this.copy(record);
      this.store.completeStudioMediaExport(record.id, relativePath);
    } catch (error) {
      this.store.failStudioMediaExport(
        record.id,
        error instanceof ProjectExportError ? error.code : 'export_io_failed',
      );
    }
    return true;
  }

  private async copy(record: StudioMediaExportRecord): Promise<string> {
    if (!record.destinationFolder)
      throw new ProjectExportError('not_configured', 'Project output is not configured');
    if (!record.relativePath)
      throw new ProjectExportError('export_name_unavailable', 'Export filename is unavailable');
    if (!record.internalRelativePath)
      throw new ProjectExportError(
        'managed_asset_missing',
        'Managed asset identity is unavailable',
      );
    const configured = normalizeProjectOutputFolder(record.destinationFolder);
    const folder = path.resolve(configured);
    if (!existsSync(folder)) {
      throw new ProjectExportError('folder_unavailable', 'Project output folder is unavailable');
    }
    rejectReparseComponents(folder);
    if (!lstatSync(folder).isDirectory()) {
      throw new ProjectExportError('folder_unavailable', 'Project output folder is unavailable');
    }
    const canonicalFolder = await realpath(folder);
    const bytes = Buffer.from(await this.assets.readManagedAssetBytes(record.internalRelativePath));
    if (
      bytes.byteLength !== record.expectedSizeBytes ||
      createHash('sha256').update(bytes).digest('hex') !== record.expectedSha256
    ) {
      throw new ProjectExportError(
        'managed_asset_mismatch',
        'Managed asset does not match the durable export record',
      );
    }
    let candidateRelative = record.relativePath;
    for (let collision = 0; collision <= 99; collision += 1) {
      if (collision > 0) candidateRelative = conflictRelative(record.relativePath, collision);
      const candidate = path.resolve(folder, candidateRelative);
      if (!contained(folder, candidate)) {
        throw new ProjectExportError('path_traversal', 'Export path escapes the project folder');
      }
      const parent = path.dirname(candidate);
      await mkdir(parent, { recursive: true });
      rejectReparseComponents(parent);
      const canonicalParent = await realpath(parent);
      if (!contained(canonicalFolder, canonicalParent)) {
        throw new ProjectExportError(
          'reparse_escape',
          'Export path escapes through a reparse point',
        );
      }
      try {
        await writeFile(candidate, bytes, { flag: 'wx' });
        return path.relative(folder, candidate);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        if (await fileMatches(candidate, record.expectedSha256, record.expectedSizeBytes)) {
          return path.relative(folder, candidate);
        }
      }
    }
    throw new ProjectExportError('collision_limit', 'No collision-safe export filename remains');
  }
}

export class ProjectExportSupervisor {
  private timer: NodeJS.Timeout | undefined;
  private running = false;

  public constructor(
    private readonly worker: ProjectMediaExporter,
    private readonly pollMilliseconds = 250,
  ) {}

  public start(): void {
    if (this.running) return;
    this.worker.recover();
    this.running = true;
    this.schedule(0);
  }

  public async stop(): Promise<void> {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }

  private schedule(delay: number): void {
    this.timer = setTimeout(() => void this.tick(), delay);
    this.timer.unref();
  }

  private async tick(): Promise<void> {
    if (!this.running) return;
    const processed = await this.worker.processNext().catch(() => false);
    if (this.running) this.schedule(processed ? 0 : this.pollMilliseconds);
  }
}

function recordedExportPath(store: SqliteStore, exportId: string): string {
  const record = store.getStudioMediaExport(exportId);
  if (record?.status !== 'exported' || !record.destinationFolder || !record.relativePath) {
    throw new ProjectExportError(
      'export_not_openable',
      'Only a recorded exported file can be opened',
    );
  }
  const folder = path.resolve(normalizeProjectOutputFolder(record.destinationFolder));
  const file = path.resolve(folder, record.relativePath);
  if (!contained(folder, file) || !existsSync(file)) {
    throw new ProjectExportError('export_unavailable', 'The recorded export is unavailable');
  }
  rejectReparseComponents(file);
  const bytes = readFileSync(file);
  if (
    statSync(file).size !== record.expectedSizeBytes ||
    createHash('sha256').update(bytes).digest('hex') !== record.expectedSha256
  ) {
    throw new ProjectExportError('export_mismatch', 'The recorded export no longer matches');
  }
  return file;
}

export type ProjectExportLauncher = (arguments_: readonly string[]) => Promise<void>;

const launchExplorer: ProjectExportLauncher = async (arguments_) => {
  await new Promise<void>((resolve, reject) => {
    const child = spawn('explorer.exe', [...arguments_], {
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
    });
    const failed = (error: Error) => reject(error);
    child.once('error', failed);
    child.once('spawn', () => {
      child.off('error', failed);
      // Success is the spawn. Explorer's eventual exit code is deliberately irrelevant.
      child.on('error', () => undefined);
      child.unref();
      resolve();
    });
  });
};

export async function openWithExplorer(
  arguments_: readonly string[],
  launcher: ProjectExportLauncher = launchExplorer,
): Promise<void> {
  try {
    await launcher(arguments_);
  } catch {
    throw new ProjectExportError('explorer_launch_failed', 'Windows Explorer could not be started');
  }
}

/** Accepts an export identity only; no client path crosses this boundary. */
export async function openRecordedProjectExportFile(
  store: SqliteStore,
  exportId: string,
  launcher: ProjectExportLauncher = launchExplorer,
): Promise<void> {
  await openWithExplorer([recordedExportPath(store, exportId)], launcher);
}

/** Accepts an export identity only; the folder comes from the recorded exported path. */
export async function openRecordedProjectExportFolder(
  store: SqliteStore,
  exportId: string,
  launcher: ProjectExportLauncher = launchExplorer,
): Promise<void> {
  await openWithExplorer(['/select,', recordedExportPath(store, exportId)], launcher);
}
