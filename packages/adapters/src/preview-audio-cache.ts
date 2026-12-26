import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { PreviewAudioCachePort } from '../../contracts/src/preview-audio';
import { MediaToolingError } from '../../contracts/src/media-tooling';
import { rejectMediaReparsePath, trustedMediaPath } from './media-file-boundary';

const MAX_CHUNK_BYTES = 1921000;
export const MAX_CONCURRENT_PREVIEW_EXTRACTIONS = 4;
type Flight = { controller: AbortController; listeners: number; promise: Promise<Uint8Array> };
export class PreviewAudioCache implements PreviewAudioCachePort {
  readonly rootDir: string;
  private active = 0;
  private readonly waiting: Array<() => void> = [];
  private readonly flights = new Map<string, Flight>();
  private accounting: Promise<void> = Promise.resolve();
  private reservedBytes = 0;
  private initialization: Promise<void> | undefined;
  private readonly entries = new Map<string, { size: number; mtimeMs: number }>();
  public readonly metrics = {
    extractions: 0,
    hits: 0,
    peakActive: 0,
    diskBytes: 0,
    queued: 0,
    phases: [] as Array<{
      key: string;
      t_queueWaitMs: number;
      t_ffmpegExtractMs: number;
      t_cachePublishMs: number;
    }>,
  };
  constructor(
    runtimeRoot: string,
    private readonly capBytes = 256 * 1024 * 1024,
  ) {
    this.rootDir = path.join(runtimeRoot, 'cache', 'preview-audio');
  }
  private initialize() {
    return (this.initialization ??= (async () => {
      await mkdir(this.rootDir, { recursive: true });
      await rejectMediaReparsePath(this.rootDir);
      const entries = [];
      for (const name of await readdir(this.rootDir)) {
        if (!/^[0-9a-f]{64}\.wav$/u.test(name)) continue;
        const file = await trustedMediaPath(path.join(this.rootDir, name), [this.rootDir]);
        const info = await lstat(file);
        entries.push({ key: name.slice(0, -4), size: info.size, mtimeMs: info.mtimeMs });
      }
      for (const entry of entries.sort((a, b) => a.mtimeMs - b.mtimeMs)) {
        this.entries.set(entry.key, entry);
        this.metrics.diskBytes += entry.size;
      }
    })());
  }
  private async checkTarget(file: string) {
    try {
      await rejectMediaReparsePath(file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      await rejectMediaReparsePath(this.rootDir);
    }
  }
  private async read(key: string) {
    // Check containment on EVERY read; the in-memory LRU never confers path trust.
    await this.checkTarget(path.join(this.rootDir, key + '.wav'));
    if (!this.entries.has(key)) return null;
    try {
      const file = await trustedMediaPath(path.join(this.rootDir, key + '.wav'), [this.rootDir]);
      const info = await lstat(file);
      if (info.size > MAX_CHUNK_BYTES || info.size < 44) return null;
      const bytes = await readFile(file);
      const previous = this.entries.get(key);
      if (!previous) return bytes;
      this.metrics.diskBytes += info.size - previous.size;
      this.entries.delete(key);
      this.entries.set(key, { size: info.size, mtimeMs: Date.now() });
      return bytes;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      const old = this.entries.get(key);
      if (old) this.metrics.diskBytes -= old.size;
      this.entries.delete(key);
      return null;
    }
  }
  async get(
    key: string,
    signal: AbortSignal,
    extract: (signal: AbortSignal) => Promise<Uint8Array>,
  ) {
    if (!/^[0-9a-f]{64}$/u.test(key)) throw new MediaToolingError('INVALID_INPUT');
    signal.throwIfAborted();
    await this.initialize();
    const hit = await this.read(key);
    signal.throwIfAborted();
    if (hit) {
      this.metrics.hits++;
      return hit;
    }
    let flight = this.flights.get(key);
    if (!flight) {
      const controller = new AbortController();
      flight = { controller, listeners: 0, promise: this.run(key, controller.signal, extract) };
      this.flights.set(key, flight);
      const owned = flight;
      void flight.promise
        .finally(() => {
          if (this.flights.get(key) === owned) this.flights.delete(key);
        })
        .catch(() => undefined);
    }
    const owned = flight;
    owned.listeners++;
    return new Promise<Uint8Array>((resolve, reject) => {
      let finished = false;
      const finish = (error: unknown, value?: Uint8Array) => {
        if (finished) return;
        finished = true;
        signal.removeEventListener('abort', aborted);
        owned.listeners--;
        if (!owned.listeners) {
          owned.controller.abort();
          if (this.flights.get(key) === owned) this.flights.delete(key);
        }
        if (error) reject(error instanceof Error ? error : new MediaToolingError('PREVIEW_AUDIO_UNAVAILABLE'));
        else if (value) resolve(value);
      };
      const aborted = () => finish(new MediaToolingError('PREVIEW_AUDIO_ABORTED'));
      signal.addEventListener('abort', aborted, { once: true });
      if (signal.aborted) aborted();
      void owned.promise.then(
        (value) => finish(null, value),
        (error: unknown) => finish(error),
      );
    });
  }
  private async run(
    key: string,
    signal: AbortSignal,
    extract: (signal: AbortSignal) => Promise<Uint8Array>,
  ) {
    const queued = performance.now();
    if (this.active >= MAX_CONCURRENT_PREVIEW_EXTRACTIONS)
      await new Promise<void>((resolve, reject) => {
        this.metrics.queued++;
        const ready = () => {
          signal.removeEventListener('abort', aborted);
          this.metrics.queued--;
          resolve();
        };
        const aborted = () => {
          const i = this.waiting.indexOf(ready);
          if (i >= 0) {
            this.waiting.splice(i, 1);
            this.metrics.queued--;
          }
          reject(new MediaToolingError('PREVIEW_AUDIO_ABORTED'));
        };
        this.waiting.push(ready);
        signal.addEventListener('abort', aborted, { once: true });
        if (signal.aborted) aborted();
      });
    else this.active++;
    const t_queueWaitMs = performance.now() - queued;
    this.metrics.peakActive = Math.max(this.metrics.peakActive, this.active);
    try {
      signal.throwIfAborted();
      this.metrics.extractions++;
      const at = performance.now();
      const bytes = await extract(signal);
      const t_ffmpegExtractMs = performance.now() - at;
      signal.throwIfAborted();
      if (bytes.byteLength < 44 || bytes.byteLength > MAX_CHUNK_BYTES)
        throw new MediaToolingError('PREVIEW_AUDIO_INVALID');
      const writeAt = performance.now();
      await this.publish(key, bytes, signal);
      if (this.metrics.phases.length >= 512) this.metrics.phases.shift();
      this.metrics.phases.push({
        key,
        t_queueWaitMs,
        t_ffmpegExtractMs,
        t_cachePublishMs: performance.now() - writeAt,
      });
      return bytes;
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.active--;
    }
  }
  private async locked<T>(work: () => Promise<T> | T): Promise<T> {
    const next = this.accounting.then(work);
    this.accounting = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }
  private async publish(key: string, bytes: Uint8Array, signal: AbortSignal) {
    await rejectMediaReparsePath(this.rootDir);
    const target = path.join(this.rootDir, key + '.wav');
    await this.checkTarget(target);
    await this.locked(async () => {
      const prior = this.entries.get(key);
      if (prior) {
        await unlink(await trustedMediaPath(target, [this.rootDir]));
        this.entries.delete(key);
        this.metrics.diskBytes -= prior.size;
      }
      for (const [old, info] of this.entries) {
        if (this.metrics.diskBytes + this.reservedBytes + bytes.byteLength <= this.capBytes) break;
        await unlink(await trustedMediaPath(path.join(this.rootDir, old + '.wav'), [this.rootDir]));
        this.entries.delete(old);
        this.metrics.diskBytes -= info.size;
      }
      if (this.metrics.diskBytes + this.reservedBytes + bytes.byteLength > this.capBytes)
        throw new MediaToolingError('PREVIEW_AUDIO_CACHE_FULL');
      signal.throwIfAborted();
      this.reservedBytes += bytes.byteLength;
    });
    const temporary = path.join(this.rootDir, key + '.' + randomUUID() + '.tmp');
    let committed = false;
    try {
      signal.throwIfAborted();
      await writeFile(temporary, bytes, { flag: 'wx' });
      signal.throwIfAborted();
      await this.checkTarget(target);
      signal.throwIfAborted();
      await rename(temporary, target);
      await this.locked(() => {
        this.entries.set(key, { size: bytes.byteLength, mtimeMs: Date.now() });
        this.metrics.diskBytes += bytes.byteLength;
        this.reservedBytes -= bytes.byteLength;
        committed = true;
      });
    } finally {
      if (!committed) await unlink(temporary).catch(() => undefined);
      if (!committed)
        await this.locked(() => {
          this.reservedBytes -= bytes.byteLength;
        });
    }
  }
}
