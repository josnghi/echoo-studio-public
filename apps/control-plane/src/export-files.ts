import { existsSync, lstatSync } from 'node:fs';
import path from 'node:path';

const reservedWindowsName = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/iu;

export class ProjectExportError extends Error {
  public constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ProjectExportError';
  }
}

/** Validates and canonicalizes a user-entered Windows folder without creating it. */
export function normalizeProjectOutputFolder(input: string): string {
  if (input.length === 0)
    throw new ProjectExportError('not_configured', 'Project media output folder is not configured');
  if (Array.from(input).some((character) => character.charCodeAt(0) <= 0x1f))
    throw new ProjectExportError('path_control_character', 'Folder contains a control character');
  const windowsInput = input.replaceAll('/', '\\');
  if (
    windowsInput.startsWith('\\\\?\\') ||
    windowsInput.startsWith('\\\\.\\') ||
    windowsInput.startsWith('\\??\\')
  ) {
    throw new ProjectExportError(
      'path_namespace_refused',
      'Device and long-path namespaces are not supported',
    );
  }
  if (windowsInput.startsWith('\\\\')) {
    throw new ProjectExportError('path_unc_refused', 'UNC output folders are not supported');
  }
  if (!/^[A-Za-z]:\\/u.test(windowsInput)) {
    throw new ProjectExportError('path_not_absolute', 'Folder must be an absolute Windows path');
  }
  const parsed = path.win32.parse(windowsInput);
  const tail = windowsInput.slice(parsed.root.length);
  const segments = tail.split(/[\\/]/u).filter((segment) => segment.length > 0);
  if (segments.some((segment) => segment === '.' || segment === '..')) {
    throw new ProjectExportError('path_traversal', 'Folder may not contain traversal segments');
  }
  for (const segment of segments) {
    if (/[. ]$/u.test(segment))
      throw new ProjectExportError(
        'path_trailing_dot_or_space',
        'Folder segments may not end with a dot or space',
      );
    if (reservedWindowsName.test(segment))
      throw new ProjectExportError('path_reserved_name', 'Folder contains a reserved device name');
  }
  const normalized = path.win32.normalize(windowsInput);
  return /^[A-Za-z]:\\$/u.test(normalized) ? normalized : normalized.replace(/\\+$/u, '');
}

export function contained(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return (
    relative === '' ||
    (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))
  );
}

export function rejectReparseComponents(folder: string): void {
  const resolved = path.resolve(folder);
  let cursor = path.parse(resolved).root;
  for (const segment of resolved.slice(cursor.length).split(path.sep).filter(Boolean)) {
    cursor = path.join(cursor, segment);
    if (existsSync(cursor) && lstatSync(cursor).isSymbolicLink()) {
      throw new ProjectExportError('reparse_escape', 'Export folder contains a reparse point');
    }
  }
}

export function conflictRelative(relativePath: string, ordinal: number): string {
  const extension = path.win32.extname(relativePath);
  const stem = relativePath.slice(0, -extension.length);
  return `${stem}-conflict${String(ordinal).padStart(2, '0')}${extension}`;
}
