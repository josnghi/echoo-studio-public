import { existsSync, realpathSync } from 'node:fs';
import path from 'node:path';
import type { ResolvedEchooRoots } from '../../../packages/loopback-transport/src/bootstrap/index';
import { normalizeProjectOutputFolder, ProjectExportError } from './project-export';

function canonicalWindowsFolder(folder: string): string {
  const normalized = path.win32.normalize(folder.replaceAll('/', '\\'));
  return /^[A-Za-z]:\\$/u.test(normalized) ? normalized : normalized.replace(/\\+$/u, '');
}

function isWindowsDescendantOrSame(root: string, candidate: string): boolean {
  const relative = path.win32.relative(
    root.toLocaleLowerCase('en-US'),
    candidate.toLocaleLowerCase('en-US'),
  );
  const outside =
    relative === '..' ||
    relative.startsWith('..\\') ||
    relative.startsWith('../') ||
    path.win32.isAbsolute(relative);
  return relative === '' || !outside;
}

/** Applies the project-folder grammar plus the control-plane data-root boundary. */
export function validateProjectOutputFolder(input: string, roots: ResolvedEchooRoots): string {
  const normalized = normalizeProjectOutputFolder(input);
  const root = canonicalWindowsFolder(roots.stateRoot);
  const candidate = canonicalWindowsFolder(normalized);
  if (isWindowsDescendantOrSame(root, candidate)) {
    throw new ProjectExportError(
      'path_inside_data_root',
      'Output folder may not be inside Echoo data',
    );
  }
  if (existsSync(candidate)) {
    const canonicalRoot = canonicalWindowsFolder(realpathSync.native(root));
    const canonicalCandidate = canonicalWindowsFolder(realpathSync.native(candidate));
    if (isWindowsDescendantOrSame(canonicalRoot, canonicalCandidate)) {
      throw new ProjectExportError(
        'path_inside_data_root',
        'Output folder may not be inside Echoo data',
      );
    }
  }
  return normalized;
}
