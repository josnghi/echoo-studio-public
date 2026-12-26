import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readFile, realpath, writeFile, lstat, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import type { Readable } from 'node:stream';

/** One opened managed asset (M07 2a delivery). */
export type ManagedAssetReadHandle = {
  size: number;
  modifiedMs: number;
  absolutePath: string;
  verifySha256(expected: string): Promise<boolean>;
  fileId?: string | null;
  /** Bytes `[start, endInclusive]`; the stream never closes the shared handle. */
  stream(start: number, endInclusive: number): Readable;
  sha256(): Promise<string>;
  close(): Promise<void>;
};

export type StoredAsset = {
  assetId: string;
  sha256: string;
  mimeType: string;
  sizeBytes: number;
  internalRelativePath: string;
  createdAt: string;
};

export type ManagedAssetStoreOptions = {
  relativePathFactory?: (assetId: string, sha256: string) => string;
};

/**
 * The media types a managed output asset may have, and the extension each one gets.
 *
 * An allowlist, for the reason D-069 gives: a type nobody anticipated is refused rather than
 * written to disk with a guessed extension. It is also what keeps the filename derived from a
 * declared type rather than from anything a provider page said.
 */
const MANAGED_MEDIA_EXTENSIONS: Readonly<Record<string, string>> = {
  'audio/wav': '.wav',
  'video/mp4': '.mp4',
  'video/webm': '.webm',
};

const MANAGED_IMAGE_EXTENSIONS: Readonly<Record<string, string>> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
};

export function imageTypeFromMagicBytes(
  bytes: Uint8Array,
): 'image/png' | 'image/jpeg' | 'image/webp' | null {
  const buffer = Buffer.from(bytes);
  if (
    buffer.length >= 8 &&
    buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  )
    return 'image/png';
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff)
    return 'image/jpeg';
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  )
    return 'image/webp';
  return null;
}

export function mediaTypeFromMagicBytes(bytes: Uint8Array): 'video/mp4' | 'video/webm' | null {
  const buffer = Buffer.from(bytes);
  if (buffer.length >= 12 && buffer.subarray(4, 8).toString('ascii') === 'ftyp') return 'video/mp4';
  if (
    buffer.length >= 4 &&
    buffer[0] === 0x1a &&
    buffer[1] === 0x45 &&
    buffer[2] === 0xdf &&
    buffer[3] === 0xa3
  )
    return 'video/webm';
  return null;
}

export class ManagedAssetStore {
  private readonly verifiedFiles = new Map<
    string,
    { size: number; modifiedMs: number; fileId: string | null; sha256: string }
  >();
  private readonly verifyingFiles = new Map<string, Promise<string>>();
  readonly verificationMetrics = { hashes: 0, bytesHashed: 0 };
  private readonly relativePathFactory: (assetId: string, sha256: string) => string;

  public constructor(
    private readonly root: string,
    options: ManagedAssetStoreOptions = {},
  ) {
    this.relativePathFactory =
      options.relativePathFactory ??
      ((assetId, sha256) => path.join(sha256.slice(0, 2), `${assetId}.json`));
  }

  public managedAssetRoot(): string {
    return this.root;
  }

  public async initialize(): Promise<void> {
    await mkdir(this.root, { recursive: true });
  }
  /** Hash and copy with one reusable buffer; publish an attempt output atomically into the store. */
  public async putMediaFile(
    source: string,
    mimeType: string,
    timestamp: string,
    expected?: { sha256: string; sizeBytes: number },
  ): Promise<StoredAsset> {
    await this.initialize();
    if (!(await lstat(source)).isFile())
      throw new Error('Managed render source is not a regular file');
    const input = await open(source, 'r');
    const assetId = `asset_${randomUUID().replaceAll('-', '')}`;
    const temporary = this.resolveInternal(path.join('rendered', `.incoming-${assetId}`));
    await mkdir(path.dirname(temporary), { recursive: true });
    await this.assertContained(temporary);
    let output: Awaited<ReturnType<typeof open>> | undefined;
    try {
      const head = Buffer.alloc(16);
      const first = await input.read(head, 0, head.length, 0);
      const magic = head.subarray(0, first.bytesRead);
      const wav =
        magic.subarray(0, 4).toString('ascii') === 'RIFF' &&
        magic.subarray(8, 12).toString('ascii') === 'WAVE';
      const detected = wav ? 'audio/wav' : mediaTypeFromMagicBytes(magic);
      const extension = MANAGED_MEDIA_EXTENSIONS[mimeType];
      if (!extension || detected !== mimeType)
        throw new Error('Managed render media signature mismatch');
      output = await open(temporary, 'wx');
      const buffer = Buffer.allocUnsafe(64 * 1024),
        hash = createHash('sha256');
      let sizeBytes = 0;
      for (;;) {
        const { bytesRead } = await input.read(buffer, 0, buffer.length, sizeBytes);
        if (!bytesRead) break;
        hash.update(buffer.subarray(0, bytesRead));
        let written = 0;
        while (written < bytesRead) {
          const next = await output.write(
            buffer,
            written,
            bytesRead - written,
            sizeBytes + written,
          );
          if (!next.bytesWritten) throw new Error('Managed render copy stopped');
          written += next.bytesWritten;
        }
        sizeBytes += bytesRead;
      }
      if (!sizeBytes) throw new Error('Managed render is empty');
      const sha256 = hash.digest('hex');
      if (expected && (sha256 !== expected.sha256 || sizeBytes !== expected.sizeBytes))
        throw new Error('Managed render changed during promotion');
      await output.sync();
      await output.close();
      output = undefined;
      const relative = path.join('rendered', sha256.slice(0, 2), `${assetId}${extension}`),
        absolute = this.resolveInternal(relative);
      await mkdir(path.dirname(absolute), { recursive: true });
      await this.assertContained(absolute);
      try {
        await lstat(absolute);
        throw new Error('Managed render collision');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
      await rename(temporary, absolute);
      return {
        assetId,
        sha256,
        mimeType,
        sizeBytes,
        internalRelativePath: relative.replaceAll('\\', '/'),
        createdAt: timestamp,
      };
    } finally {
      await input.close();
      await output?.close();
      await rm(temporary, { force: true });
    }
  }

  public async putSyntheticJson(payload: unknown, timestamp: string): Promise<StoredAsset> {
    await this.initialize();
    const bytes = Buffer.from(`${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const assetId = `asset_${randomUUID().replaceAll('-', '')}`;
    const relative = this.relativePathFactory(assetId, sha256);
    const absolute = this.resolveInternal(relative);
    await mkdir(path.dirname(absolute), { recursive: true });
    await this.assertContained(absolute);
    await writeFile(absolute, bytes, { flag: 'wx' });
    return {
      assetId,
      sha256,
      mimeType: 'application/json',
      sizeBytes: bytes.length,
      internalRelativePath: relative,
      createdAt: timestamp,
    };
  }

  /**
   * Stores the bytes a provider actually produced, as a managed asset (M04A).
   *
   * Distinct from {@link putReferenceBytes}, which is content-addressed input a user supplied and
   * carries no asset identity. This is *output*: it gets an `assetId`, so `assets` can point at it
   * with the job, run, node run, and attempt that produced it, which is what makes a live result
   * traceable to the approval that paid for it.
   *
   * The extension is chosen from the declared media type through a closed map rather than taken
   * from anything the provider said. A filename from a page is page content, and a path assembled
   * from it is the shortest route from "we downloaded a video" to "we wrote a file somewhere the
   * caller chose". Nothing here reads a provider-supplied name.
   */
  public async putMediaBytes(
    bytes: Uint8Array,
    mimeType: string,
    timestamp: string,
  ): Promise<StoredAsset> {
    await this.initialize();
    const buffer = Buffer.from(bytes);
    if (buffer.byteLength === 0) throw new Error('Refusing to store an empty managed asset');
    const detectedMimeType = mediaTypeFromMagicBytes(buffer) ?? imageTypeFromMagicBytes(buffer);
    if (!detectedMimeType) throw new Error('Managed media magic bytes are not recognized');
    if (detectedMimeType !== mimeType) {
      throw new Error('Managed media declaration does not match its magic bytes');
    }
    const extension =
      MANAGED_MEDIA_EXTENSIONS[detectedMimeType] ?? MANAGED_IMAGE_EXTENSIONS[detectedMimeType];
    if (extension === undefined) throw new Error(`Unsupported managed media type: ${mimeType}`);
    const sha256 = createHash('sha256').update(buffer).digest('hex');
    const assetId = `asset_${randomUUID().replaceAll('-', '')}`;
    const relative = path.join('media', sha256.slice(0, 2), `${sha256}${extension}`);
    const absolute = this.resolveInternal(relative);
    await mkdir(path.dirname(absolute), { recursive: true });
    await this.assertContained(absolute);
    await writeFile(absolute, buffer, { flag: 'wx' }).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    });
    return {
      assetId,
      sha256,
      mimeType: detectedMimeType,
      sizeBytes: buffer.byteLength,
      internalRelativePath: relative,
      createdAt: timestamp,
    };
  }

  /**
   * Stores reference bytes content-addressed by their SHA-256. The database keeps only the digest,
   * never a filesystem path, so no row can leak a location into an audit row or an MCP result.
   */
  public async putReferenceBytes(
    bytes: Uint8Array,
    mimeType: string,
    timestamp: string,
  ): Promise<{ sha256: string; sizeBytes: number; mimeType: string; createdAt: string }> {
    await this.initialize();
    const buffer = Buffer.from(bytes);
    const sha256 = createHash('sha256').update(buffer).digest('hex');
    const absolute = this.resolveInternal(this.referenceRelativePath(sha256));
    await mkdir(path.dirname(absolute), { recursive: true });
    await this.assertContained(absolute);
    // Content addressed: an identical upload is already stored, so a collision is a no-op.
    await writeFile(absolute, buffer, { flag: 'wx' }).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    });
    return { sha256, sizeBytes: buffer.byteLength, mimeType, createdAt: timestamp };
  }

  /** Stores user-selected image or video bytes after MIME/signature verification. */
  public async putExternalMediaBytes(
    bytes: Uint8Array,
    mimeType: string,
    timestamp: string,
  ): Promise<StoredAsset> {
    await this.initialize();
    const buffer = Buffer.from(bytes);
    if (buffer.byteLength === 0) throw new Error('Refusing to store empty external media');
    const detectedMimeType = imageTypeFromMagicBytes(buffer) ?? mediaTypeFromMagicBytes(buffer);
    if (!detectedMimeType) throw new Error('External media magic bytes are not recognized');
    if (detectedMimeType !== mimeType)
      throw new Error('External media declaration does not match its magic bytes');
    const extension =
      MANAGED_IMAGE_EXTENSIONS[detectedMimeType] ?? MANAGED_MEDIA_EXTENSIONS[detectedMimeType];
    if (!extension) throw new Error(`Unsupported external media type: ${mimeType}`);
    const sha256 = createHash('sha256').update(buffer).digest('hex');
    const assetId = `asset_${randomUUID().replaceAll('-', '')}`;
    const relative = path.join('external', sha256.slice(0, 2), `${sha256}${extension}`);
    const absolute = this.resolveInternal(relative);
    await mkdir(path.dirname(absolute), { recursive: true });
    await this.assertContained(absolute);
    await writeFile(absolute, buffer, { flag: 'wx' }).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    });
    return {
      assetId,
      sha256,
      mimeType: detectedMimeType,
      sizeBytes: buffer.byteLength,
      internalRelativePath: relative,
      createdAt: timestamp,
    };
  }

  /** Retained image-only contract for character/profile paths. */
  public async putExternalImageBytes(
    bytes: Uint8Array,
    mimeType: string,
    timestamp: string,
  ): Promise<StoredAsset> {
    if (!imageTypeFromMagicBytes(bytes)) {
      throw new Error('External image magic bytes are not recognized');
    }
    return this.putExternalMediaBytes(bytes, mimeType, timestamp);
  }

  public referenceRelativePath(sha256: string): string {
    return path.join('references', sha256.slice(0, 2), sha256);
  }

  public async readReferenceBytes(sha256: string): Promise<Uint8Array> {
    if (!/^[0-9a-f]{64}$/u.test(sha256)) throw new Error('Invalid reference content digest');
    const absolute = this.resolveInternal(this.referenceRelativePath(sha256));
    await this.assertContained(absolute);
    return readFile(absolute);
  }

  public async readManagedAssetBytes(internalRelativePath: string): Promise<Uint8Array> {
    const absolute = this.resolveInternal(internalRelativePath);
    await this.assertContained(absolute);
    return readFile(absolute);
  }

  /**
   * M07 2a bounded reads behind the application asset-read port. One open handle per request; every
   * stream and the digest read through that same handle, and the caller closes it exactly once.
   * The path comes only from a stored row's internal relative path, never from a request.
   */
  public async openManagedAsset(internalRelativePath: string): Promise<ManagedAssetReadHandle> {
    const absolute = this.resolveInternal(internalRelativePath);
    await this.assertContained(absolute);
    const handle = await open(absolute, 'r');
    try {
      const fileInfo = await handle.stat({ bigint: true });
      if (!fileInfo.isFile()) throw new Error('Managed asset is not a regular file');
      const size = Number(fileInfo.size),
        modifiedMs = Number(fileInfo.mtimeMs);
      const fileId =
        fileInfo.dev && fileInfo.ino ? String(fileInfo.dev) + ':' + String(fileInfo.ino) : null;
      const matches = (
        known: { size: number; modifiedMs: number; fileId: string | null } | undefined,
      ) =>
        !!known &&
        !!fileId &&
        known.size === size &&
        known.modifiedMs === modifiedMs &&
        known.fileId === fileId;
      if (!matches(this.verifiedFiles.get(internalRelativePath)))
        this.verifiedFiles.delete(internalRelativePath);
      let closed = false;
      const sha256 = async () => {
        this.verificationMetrics.hashes++;
        const hash = createHash('sha256'),
          buffer = Buffer.allocUnsafe(Math.min(1024 * 1024, Math.max(64 * 1024, size)));
        let position = 0;
        for (;;) {
          const { bytesRead } = await handle.read(buffer, 0, buffer.length, position);
          if (!bytesRead) break;
          hash.update(buffer.subarray(0, bytesRead));
          position += bytesRead;
          this.verificationMetrics.bytesHashed += bytesRead;
        }
        const sha256 = hash.digest('hex');
        if (this.verifiedFiles.size >= 512)
          this.verifiedFiles.delete(this.verifiedFiles.keys().next().value ?? '');
        this.verifiedFiles.set(internalRelativePath, { size, modifiedMs, fileId, sha256 });
        return sha256;
      };
      return {
        size,
        modifiedMs,
        fileId,
        absolutePath: absolute,
        stream: (start, endInclusive) =>
          handle.createReadStream({
            start,
            end: endInclusive,
            autoClose: false,
            highWaterMark: 4 * 1024,
          }),
        sha256,
        verifySha256: async (expected) => {
          const known = this.verifiedFiles.get(internalRelativePath);
          if (matches(known) && known?.sha256 === expected) return true;
          this.verifiedFiles.delete(internalRelativePath);
          const key = JSON.stringify([internalRelativePath, expected, size, modifiedMs, fileId]);
          let work = fileId ? this.verifyingFiles.get(key) : undefined;
          if (!work) {
            work = sha256();
            if (fileId) this.verifyingFiles.set(key, work);
          }
          try {
            const valid = (await work) === expected;
            if (!valid) this.verifiedFiles.delete(internalRelativePath);
            return valid;
          } finally {
            if (this.verifyingFiles.get(key) === work) this.verifyingFiles.delete(key);
          }
        },
        close: async () => {
          if (closed) return;
          closed = true;
          await handle.close();
        },
      };
    } catch (error) {
      await handle.close();
      throw error;
    }
  }

  /** The contained absolute path, for the media-tool adapter's single `file:` argument only. */
  public async managedAssetPath(internalRelativePath: string): Promise<string> {
    const absolute = this.resolveInternal(internalRelativePath);
    await this.assertContained(absolute);
    return absolute;
  }

  public resolveInternal(relativePath: string): string {
    if (
      path.isAbsolute(relativePath) ||
      relativePath.split(/[\\/]/u).some((segment) => segment === '..')
    )
      throw new Error('Unsafe asset path');
    const resolved = path.resolve(this.root, relativePath);
    const rootWithSeparator = `${path.resolve(this.root)}${path.sep}`;
    if (!resolved.startsWith(rootWithSeparator)) throw new Error('Asset path escapes managed root');
    return resolved;
  }

  private async assertContained(candidate: string): Promise<void> {
    const canonicalRoot = await realpath(this.root);
    const parent = await realpath(path.dirname(candidate));
    if (parent !== canonicalRoot && !parent.startsWith(`${canonicalRoot}${path.sep}`)) {
      throw new Error('Asset path escapes managed root');
    }
  }
}
