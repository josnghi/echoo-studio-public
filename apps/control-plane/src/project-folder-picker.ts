import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

export type ProjectFolderPickerFailureReason =
  | 'picker_busy'
  | 'picker_failed'
  | 'not_configured'
  | 'path_control_character'
  | 'path_not_absolute'
  | 'path_traversal'
  | 'path_trailing_dot_or_space'
  | 'path_reserved_name'
  | 'path_unc_refused'
  | 'path_namespace_refused'
  | 'path_inside_data_root';

export type ProjectFolderPickerResult =
  | { status: 'selected'; path: string }
  | { status: 'cancelled' }
  | { status: 'failed'; reason: ProjectFolderPickerFailureReason };

export type ProjectFolderPickerLaunchResult = {
  exitCode: number | null;
  stdout: string;
};

/** A narrow process-launch port, matching the injectable Explorer launcher shape. */
export type ProjectFolderPickerLauncher = (
  arguments_: readonly string[],
) => Promise<ProjectFolderPickerLaunchResult>;

function selectFolderScriptPath(): string {
  const sourceTree = path.resolve(__dirname, '..', 'native', 'select-folder.ps1');
  if (existsSync(sourceTree)) return sourceTree;
  // `tsc` retains the app's source tree next to its built JS in a repository checkout.
  return path.resolve(
    __dirname,
    '..',
    '..',
    '..',
    '..',
    'apps',
    'control-plane',
    'native',
    'select-folder.ps1',
  );
}

const launchNativeFolderPicker: ProjectFolderPickerLauncher = async (arguments_) =>
  new Promise<ProjectFolderPickerLaunchResult>((resolve, reject) => {
    const child = spawn('powershell.exe', [...arguments_], {
      shell: false,
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: false,
    });
    let stdout = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.once('error', reject);
    child.once('close', (exitCode) => resolve({ exitCode, stdout }));
  });

/** One process-wide native dialog; a second request is a typed, non-spawning refusal. */
export class ProjectFolderPicker {
  private inFlight = false;

  public constructor(
    private readonly launcher: ProjectFolderPickerLauncher = launchNativeFolderPicker,
  ) {}

  public async pick(initialDirectory?: string): Promise<ProjectFolderPickerResult> {
    if (this.inFlight) return { status: 'failed', reason: 'picker_busy' };
    this.inFlight = true;
    try {
      const arguments_ = [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        selectFolderScriptPath(),
      ];
      if (initialDirectory) arguments_.push('-InitialDirectory', initialDirectory);
      const result = await this.launcher(arguments_);
      if (result.exitCode !== 0) return { status: 'failed', reason: 'picker_failed' };
      const selected = result.stdout.trim();
      return selected ? { status: 'selected', path: selected } : { status: 'cancelled' };
    } catch {
      return { status: 'failed', reason: 'picker_failed' };
    } finally {
      this.inFlight = false;
    }
  }
}
