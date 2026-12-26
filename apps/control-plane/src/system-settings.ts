import path from 'node:path';
import { safeProjectFolderName } from '../../../packages/contracts/src/export-name';
export { safeProjectFolderName } from '../../../packages/contracts/src/export-name';
import type {
  PresencePolicyView,
  ProjectView,
  SystemSettingsMediaToolingSetInput,
  SystemSettingsRecord,
  SystemSettingsSetInput,
  SystemSettingsView,
} from '../../../packages/contracts/src/index';
import { correlationId } from '../../../packages/observability/src/index';
import type { ResolvedEchooRoots } from '../../../packages/loopback-transport/src/bootstrap/index';
import { normalizeProjectOutputFolder, ProjectExportError } from './project-export';
import type {
  ProjectFolderPicker,
  ProjectFolderPickerFailureReason,
  ProjectFolderPickerResult,
} from './project-folder-picker';
import { validateProjectOutputFolder } from './project-output-folder';

type SystemSettingsStore = {
  getSystemSettings(): SystemSettingsRecord;
  setSystemSettings(input: SystemSettingsSetInput, correlationId: string): SystemSettingsRecord;
  setMediaToolingDirectory(
    input: SystemSettingsMediaToolingSetInput,
    correlationId: string,
  ): SystemSettingsRecord;
  getPresencePolicy(): PresencePolicyView;
  getProject(projectId: string): ProjectView | null;
  getStudioProjectStorage(projectId: string): { mediaOutputFolder: string | null } | null;
};

export class SystemSettingsError extends Error {
  public constructor(public readonly code: string) {
    super(code);
    this.name = 'SystemSettingsError';
  }
}

/** Longest stored FFmpeg directory; migration 037 enforces the same bound. */
export const MAX_FFMPEG_DIRECTORY_LENGTH = 240;

/**
 * M07 2a: a local, absolute Windows directory only — no UNC, device namespace, URL, relative path,
 * traversal, control character or reserved name — stored as typed after normalization. Refusals
 * reuse the project-folder grammar's reason codes.
 */
export function validateFfmpegDirectory(input: string): string {
  if (input.length > MAX_FFMPEG_DIRECTORY_LENGTH) throw new SystemSettingsError('path_too_long');
  try {
    const normalized = normalizeProjectOutputFolder(input);
    if (normalized.length > MAX_FFMPEG_DIRECTORY_LENGTH)
      throw new SystemSettingsError('path_too_long');
    return normalized;
  } catch (error) {
    if (error instanceof ProjectExportError) throw new SystemSettingsError(error.code);
    throw error;
  }
}

function parseMediaToolingInput(input: unknown): SystemSettingsMediaToolingSetInput {
  const record =
    input && typeof input === 'object' && !Array.isArray(input)
      ? (input as Record<string, unknown>)
      : null;
  if (
    !record ||
    Object.keys(record).sort().join(',') !== 'expectedRevision,ffmpegBinDirectory' ||
    (record.ffmpegBinDirectory !== null && typeof record.ffmpegBinDirectory !== 'string') ||
    !Number.isInteger(record.expectedRevision) ||
    Number(record.expectedRevision) < 1
  )
    throw new SystemSettingsError('INVALID_INPUT');
  const typed = record.ffmpegBinDirectory;
  return {
    // An empty field is the deliberate "not configured" state, never a relative path.
    ffmpegBinDirectory:
      typed === null || typed.trim() === '' ? null : validateFfmpegDirectory(typed.trim()),
    expectedRevision: record.expectedRevision as number,
  };
}

/** Produces a Windows-safe project folder leaf while preserving Vietnamese text. */

function parseSetInput(input: unknown): SystemSettingsSetInput {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new SystemSettingsError('INVALID_INPUT');
  }
  const record = input as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  if (
    keys.filter((key) => key !== 'allowHeadlessChrome').join(',') !==
      'defaultMediaOutputParent,expectedRevision,liveLaunchStaggerMs,maxConcurrentJobs,maxInFlightCredits,providerLibraryReconEnabled' ||
    !Number.isInteger(record.maxConcurrentJobs) ||
    Number(record.maxConcurrentJobs) < 1 ||
    Number(record.maxConcurrentJobs) > 4 ||
    !Number.isInteger(record.maxInFlightCredits) ||
    Number(record.maxInFlightCredits) < 0 ||
    Number(record.maxInFlightCredits) > 400000 ||
    !Number.isInteger(record.liveLaunchStaggerMs) ||
    Number(record.liveLaunchStaggerMs) < 0 ||
    Number(record.liveLaunchStaggerMs) > 10000 ||
    typeof record.providerLibraryReconEnabled !== 'boolean' ||
    (record.allowHeadlessChrome !== undefined && typeof record.allowHeadlessChrome !== 'boolean') ||
    (record.defaultMediaOutputParent !== null &&
      typeof record.defaultMediaOutputParent !== 'string') ||
    !Number.isInteger(record.expectedRevision) ||
    Number(record.expectedRevision) < 1
  ) {
    throw new SystemSettingsError('INVALID_INPUT');
  }
  return {
    providerLibraryReconEnabled: record.providerLibraryReconEnabled,
    ...(typeof record.allowHeadlessChrome === 'boolean'
      ? { allowHeadlessChrome: record.allowHeadlessChrome }
      : {}),
    maxConcurrentJobs: record.maxConcurrentJobs as number,
    maxInFlightCredits: record.maxInFlightCredits as number,
    liveLaunchStaggerMs: record.liveLaunchStaggerMs as number,
    defaultMediaOutputParent: record.defaultMediaOutputParent,
    expectedRevision: record.expectedRevision as number,
  };
}

/** Browser-principal system settings boundary. Presence remains read-only here. */
export class SystemSettingsService {
  public constructor(
    private readonly store: SystemSettingsStore,
    private readonly roots: ResolvedEchooRoots,
    private readonly folderPicker: ProjectFolderPicker,
  ) {}

  public read(): SystemSettingsView {
    const settings = this.store.getSystemSettings();
    const presence = this.store.getPresencePolicy();
    return {
      providerLibraryReconEnabled: settings.providerLibraryReconEnabled,
      maxConcurrentJobs: settings.maxConcurrentJobs,
      maxInFlightCredits: settings.maxInFlightCredits,
      liveLaunchStaggerMs: settings.liveLaunchStaggerMs,
      allowHeadlessChrome: settings.allowHeadlessChrome,
      defaultMediaOutputParent: settings.defaultMediaOutputParent,
      ffmpegBinDirectory: settings.ffmpegBinDirectory,
      revision: settings.revision,
      presence: {
        required: presence.presenceRequired,
        sessionTtlSeconds: presence.sessionTtlSeconds,
        revision: presence.revision,
      },
    };
  }

  public set(input: unknown): SystemSettingsView {
    const parsed = parseSetInput(input);
    this.store.setSystemSettings(
      {
        ...parsed,
        defaultMediaOutputParent:
          parsed.defaultMediaOutputParent === null
            ? null
            : validateProjectOutputFolder(parsed.defaultMediaOutputParent, this.roots),
      },
      correlationId(),
    );
    return this.read();
  }

  /** The FFmpeg section's own typed complete write; it shares the settings revision. */
  public setMediaTooling(input: unknown): SystemSettingsView {
    this.store.setMediaToolingDirectory(parseMediaToolingInput(input), correlationId());
    return this.read();
  }

  public async pickFolder(): Promise<ProjectFolderPickerResult> {
    const result = await this.folderPicker.pick(
      this.store.getSystemSettings().defaultMediaOutputParent ?? undefined,
    );
    if (result.status !== 'selected') return result;
    try {
      return {
        status: 'selected',
        path: validateProjectOutputFolder(result.path, this.roots),
      };
    } catch (error) {
      if (error instanceof ProjectExportError) {
        return {
          status: 'failed',
          reason: error.code as ProjectFolderPickerFailureReason,
        };
      }
      throw error;
    }
  }

  /** A read-only prefill. It neither creates nor saves the suggested directory. */
  public suggestProjectFolder(projectId: string): string | null {
    const parent = this.store.getSystemSettings().defaultMediaOutputParent;
    const storage = this.store.getStudioProjectStorage(projectId);
    const project = this.store.getProject(projectId);
    if (!parent || storage?.mediaOutputFolder !== null || !project) return null;
    try {
      return validateProjectOutputFolder(
        path.win32.join(parent, safeProjectFolderName(project.name)),
        this.roots,
      );
    } catch {
      return null;
    }
  }
}
