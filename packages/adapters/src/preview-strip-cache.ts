import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type {
  PreviewStripCachePort,
  PreviewStripMetadata,
} from '../../contracts/src/preview-strip';

export const PREVIEW_IMAGE_NAME = /^[0-9a-f]{64}-[0-9a-f]{16,64}-\d{1,2}\.jpg$/u;
const validKey = (key: string) => PREVIEW_IMAGE_NAME.test(key + '.jpg');

/** Construct only with the prepared private runtime root, never EchooDataRoot. */
export class PreviewStripCache implements PreviewStripCachePort {
  private readonly directory: string;
  private writes: Promise<void> = Promise.resolve();
  public constructor(
    runtimeRoot: string,
    private readonly capBytes = 500 * 1024 * 1024,
  ) {
    this.directory = path.join(runtimeRoot, 'media-cache', 'strip-v1');
  }
  public async read(key: string): Promise<PreviewStripMetadata | null> {
    if (!validKey(key)) return null;
    try {
      const info = await lstat(path.join(this.directory, key + '.jpg'));
      if (!info.isFile() || info.size > 8_000_000) return null;
      const sidecar = path.join(this.directory, key + '.json');
      const side = await lstat(sidecar);
      if (!side.isFile() || side.size > 16_384) return null;
      const value: unknown = JSON.parse(await readFile(sidecar, 'utf8'));
      if (!validMetadata(value)) return null;
      return value;
    } catch {
      return null;
    }
  }
  public async image(name: string): Promise<Uint8Array | null> {
    if (!PREVIEW_IMAGE_NAME.test(name)) return null;
    if (!(await this.read(name.slice(0, -4)))) return null;
    try {
      return await readFile(path.join(this.directory, name));
    } catch {
      return null;
    }
  }
  public async write(key: string, metadata: PreviewStripMetadata, jpeg: Uint8Array): Promise<void> {
    const next = this.writes.then(() => this.publish(key, metadata, jpeg));
    this.writes = next.catch(() => undefined);
    return next;
  }
  private async publish(
    key: string,
    metadata: PreviewStripMetadata,
    jpeg: Uint8Array,
  ): Promise<void> {
    if (!validKey(key) || !validMetadata(metadata) || jpeg.byteLength > 8_000_000)
      throw new Error('PREVIEW_STRIP_INVALID');
    await mkdir(this.directory, { recursive: true });
    const temporary = path.join(this.directory, randomUUID());
    try {
      await writeFile(temporary + '.jpg', jpeg, { flag: 'wx' });
      await writeFile(temporary + '.json', JSON.stringify(metadata), { flag: 'wx' });
      await rename(temporary + '.jpg', path.join(this.directory, key + '.jpg'));
      // The sidecar is the completion marker: an incomplete pair is always a cache miss.
      await rename(temporary + '.json', path.join(this.directory, key + '.json'));
      await this.evict();
    } finally {
      await Promise.all(
        ['.jpg', '.json'].map((ext) => unlink(temporary + ext).catch(() => undefined)),
      );
    }
  }
  private async evict() {
    const files = await Promise.all(
      (await readdir(this.directory))
        .filter((name) => PREVIEW_IMAGE_NAME.test(name))
        .map(async (name) => {
          const info = await lstat(path.join(this.directory, name));
          return { name, size: info.size, time: info.mtimeMs };
        }),
    );
    let total = files.reduce((n, f) => n + f.size, 0);
    for (const file of files.sort((a, b) => a.time - b.time)) {
      if (total <= this.capBytes) break;
      await unlink(path.join(this.directory, file.name)).catch(() => undefined);
      await unlink(path.join(this.directory, file.name.slice(0, -4) + '.json')).catch(
        () => undefined,
      );
      total -= file.size;
    }
  }
}
function validMetadata(value: unknown): value is PreviewStripMetadata {
  if (!value || typeof value !== 'object') return false;
  const v = value as PreviewStripMetadata;
  return (
    Number.isInteger(v.tileWidth) &&
    v.tileWidth > 0 &&
    v.tileWidth <= 8192 &&
    v.tileHeight === 120 &&
    Array.isArray(v.tiles) &&
    v.tiles.length >= 1 &&
    v.tiles.length <= 32 &&
    v.tiles.every(
      (t) =>
        Number.isSafeInteger(t.frameIndex) &&
        t.frameIndex >= 0 &&
        typeof t.pts === 'string' &&
        /^\d+$/u.test(t.pts),
    )
  );
}
