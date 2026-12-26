import { lstat, realpath } from 'node:fs/promises';
import path from 'node:path';
import { MediaToolingError } from '../../contracts/src/media-tooling';

export function assertMediaPathSyntax(file: string) {
  if (/[\r\n\0']/u.test(file)) throw new MediaToolingError('render_input_path_unsupported');
  if (!path.isAbsolute(file)) throw new MediaToolingError('render_source_unavailable');
}
export async function rejectMediaReparsePath(file: string) {
  assertMediaPathSyntax(file);
  for (let current = path.resolve(file); ; current = path.dirname(current)) {
    if ((await lstat(current)).isSymbolicLink())
      throw new MediaToolingError('render_source_unavailable');
    if (path.dirname(current) === current) break;
  }
}
/** Fixed roots come from the asset-store and supervisor, never a transport payload. */
export async function trustedMediaPath(file: string, roots: readonly string[]) {
  await rejectMediaReparsePath(file);
  const canonical = await realpath(file);
  if (!(await lstat(canonical)).isFile()) throw new MediaToolingError('render_source_unavailable');
  for (const root of roots) {
    const relative = path.relative(await realpath(root), canonical);
    if (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative))
      return canonical;
  }
  throw new MediaToolingError('render_source_unavailable');
}
