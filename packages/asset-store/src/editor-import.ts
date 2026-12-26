import { createHash, randomUUID } from 'node:crypto';
import { open, mkdir, lstat, realpath, readdir, rename, unlink, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { BigIntStats } from 'node:fs';
import { EditorError } from '../../contracts/src/studio-editor';
import {
  EDITOR_IMPORT_MAX_BYTES,
  type EditorImportFilesPort,
  type ImportLease,
  type StagedImport,
  type EditorImportStorage,
} from '../../contracts/src/editor-import';

export const EDITOR_IMPORT_STAGING_DIRECTORY = 'staging';

const codeOf = (error: unknown) => (error as NodeJS.ErrnoException).code;
const equalPath = (a: string, b: string) =>
  process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
/** Private staging and promoted files. No caller-supplied absolute path reaches these methods. */
export class EditorImportFiles implements EditorImportFilesPort {
  private readonly active = new Map<
    string,
    { lease: ImportLease; timer: ReturnType<typeof setInterval>; heartbeat: Promise<void> }
  >();
  private readonly ownedLocks = new Map<string, string>();
  private readonly stagedIdentities = new Map<string, BigIntStats>();
  public constructor(
    private stagingRoot: string,
    private assetRoot: string,
    private readonly referenced: (relativePath: string) => boolean,
    private readonly options: {
      maxBytes?: number;
      leaseMs?: number;
      now?: () => number;
      beforeUnlink?: (relativePath: string) => Promise<void>;
    } = {},
  ) {}
  private now() {
    return this.options.now?.() ?? Date.now();
  }
  private async directory(dir: string) {
    const resolved = path.resolve(dir),
      parts = resolved.slice(path.parse(resolved).root.length).split(path.sep).filter(Boolean);
    let current = path.parse(resolved).root;
    for (const part of parts) {
      current = path.join(current, part);
      const stat = await lstat(current);
      const canonical = await realpath(current);
      const shortName =
        /^[^~]{1,6}~[0-9]+(?:\.[^.]+)?$/u.test(path.basename(current)) &&
        equalPath(path.dirname(canonical), path.dirname(current));
      if (
        !stat.isDirectory() ||
        stat.isSymbolicLink() ||
        (!equalPath(canonical, current) && !shortName)
      )
        throw new EditorError('EDITOR_IMPORT_INVALID');
      current = canonical;
    }
    return current;
  }
  private async initialize() {
    for (const root of [this.stagingRoot, this.assetRoot]) {
      await this.ensureDirectory(root);
    }
    this.stagingRoot = await this.directory(this.stagingRoot);
    this.assetRoot = await this.directory(this.assetRoot);
  }
  private async ensureDirectory(dir: string): Promise<void> {
    try {
      await this.directory(dir);
      return;
    } catch (error) {
      if (codeOf(error) !== 'ENOENT') throw error;
    }
    await this.ensureDirectory(path.dirname(dir));
    await mkdir(dir).catch((error: unknown) => {
      if (codeOf(error) !== 'EEXIST') throw error;
    });
    await this.directory(dir);
  }
  private stagePath(name: string) {
    if (!/^import-[a-f0-9-]+\.tmp$/u.test(name)) throw new EditorError('EDITOR_IMPORT_INVALID');
    return path.join(this.stagingRoot, name);
  }
  private leasePath(lease: ImportLease) {
    return this.stagePath(lease.stagingFile).replace(/\.tmp$/u, '.lease.json');
  }
  private targetPath(relative: string) {
    if (!/^imported\/[a-f0-9]{2}\/iasset_[a-f0-9]{32}\.(wav|mp3|m4a|mp4|webm)$/u.test(relative))
      throw new EditorError('EDITOR_IMPORT_INVALID');
    return path.join(this.assetRoot, ...relative.split('/'));
  }
  private async unlinkStaging(file: string) {
    await this.directory(this.stagingRoot);
    if (!equalPath(path.dirname(file), this.stagingRoot))
      throw new EditorError('EDITOR_IMPORT_INVALID');
    await unlink(file);
  }
  private async writeLease(file: string, lease: ImportLease) {
    await this.directory(this.stagingRoot);
    const temp = path.join(this.stagingRoot, `lease-${randomUUID()}.tmp`);
    const handle = await open(temp, 'wx');
    try {
      await handle.writeFile(JSON.stringify(lease));
      await handle.sync();
    } finally {
      await handle.close();
    }
    try {
      await this.directory(this.stagingRoot);
      await rename(temp, file);
    } finally {
      await this.unlinkStaging(temp).catch(() => undefined);
    }
  }
  public async stage(commandId: string, body: AsyncIterable<Uint8Array>): Promise<StagedImport> {
    await this.initialize();
    const started = this.now(),
      lease: ImportLease = {
        pid: process.pid,
        commandId,
        stagingFile: `import-${randomUUID()}.tmp`,
        targetRelativePath: null,
        startedAtMs: started,
        heartbeatAtMs: started,
        expiresAtMs: started + (this.options.leaseMs ?? 60000),
      };
    await this.writeLease(this.leasePath(lease), lease);
    const entry = {
      lease,
      timer: undefined as unknown as ReturnType<typeof setInterval>,
      heartbeat: Promise.resolve(),
    };
    entry.timer = setInterval(
      () => {
        entry.heartbeat = entry.heartbeat
          .then(async () => {
            const now = this.now();
            // An expired owner cannot silently reacquire a lease after a long process pause.
            if (lease.expiresAtMs <= now) {
              lease.expiresAtMs = 0;
              return;
            }
            lease.heartbeatAtMs = now;
            lease.expiresAtMs = lease.heartbeatAtMs + (this.options.leaseMs ?? 60000);
            await this.writeLease(this.leasePath(lease), lease);
            for (const [lock, owner] of this.ownedLocks)
              if (owner === lease.stagingFile) await this.writeLease(lock, lease);
          })
          .catch(() => {
            lease.expiresAtMs = 0;
          });
      },
      Math.max(50, Math.floor((this.options.leaseMs ?? 60000) / 4)),
    );
    entry.timer.unref();
    this.active.set(lease.stagingFile, entry);
    const staged: StagedImport = { lease, sha256: '', sizeBytes: 0, head: new Uint8Array(0) };
    let handle: Awaited<ReturnType<typeof open>> | undefined;
    try {
      await this.directory(this.stagingRoot);
      handle = await open(this.stagePath(lease.stagingFile), 'wx');
      const hash = createHash('sha256'),
        head = Buffer.alloc(64);
      let headBytes = 0;
      for await (const chunk of body) {
        staged.sizeBytes += chunk.byteLength;
        if (staged.sizeBytes > (this.options.maxBytes ?? EDITOR_IMPORT_MAX_BYTES))
          throw new EditorError('EDITOR_IMPORT_SIZE_EXCEEDED');
        const bytes = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
        if (headBytes < 64)
          headBytes += bytes.copy(head, headBytes, 0, Math.min(bytes.length, 64 - headBytes));
        hash.update(bytes);
        let offset = 0;
        while (offset < bytes.length) {
          const n = await handle.write(bytes, offset, bytes.length - offset);
          if (!n.bytesWritten) throw new EditorError('EDITOR_IMPORT_INVALID');
          offset += n.bytesWritten;
        }
      }
      if (!staged.sizeBytes) throw new EditorError('EDITOR_IMPORT_INVALID');
      await handle.sync();
      const identity = await handle.stat({ bigint: true });
      if (identity.dev === 0n || identity.ino === 0n)
        throw new EditorError('EDITOR_IMPORT_INVALID');
      this.stagedIdentities.set(lease.stagingFile, identity);
      await handle.close();
      handle = undefined;
      staged.sha256 = hash.digest('hex');
      staged.head = head.subarray(0, headBytes);
      return staged;
    } catch (error) {
      await handle?.close();
      await this.discard(staged);
      throw error;
    }
  }
  public async path(staged: StagedImport) {
    if (staged.lease.expiresAtMs <= this.now()) throw new EditorError('EDITOR_IMPORT_BUSY');
    await this.directory(this.stagingRoot);
    const file = this.stagePath(staged.lease.stagingFile),
      stat = await lstat(file, { bigint: true }),
      identity = this.stagedIdentities.get(staged.lease.stagingFile);
    if (
      !stat.isFile() ||
      stat.isSymbolicLink() ||
      stat.dev !== identity?.dev ||
      stat.ino !== identity.ino ||
      stat.mtimeNs !== identity.mtimeNs ||
      stat.ctimeNs !== identity.ctimeNs ||
      stat.size !== BigInt(staged.sizeBytes) ||
      !equalPath(await realpath(file), path.resolve(file))
    )
      throw new EditorError('EDITOR_IMPORT_INVALID');
    return file;
  }
  public assertActive(staged: StagedImport) {
    if (!this.active.has(staged.lease.stagingFile) || staged.lease.expiresAtMs <= this.now())
      throw new EditorError('EDITOR_IMPORT_BUSY');
  }
  private async digest(file: string) {
    const stat = await lstat(file);
    if (
      !stat.isFile() ||
      stat.isSymbolicLink() ||
      !equalPath(await realpath(file), path.resolve(file))
    )
      throw new EditorError('EDITOR_SOURCE_UNAVAILABLE');
    const h = await open(file, 'r'),
      hash = createHash('sha256'),
      buffer = Buffer.allocUnsafe(65536);
    let size = 0;
    try {
      const opened = await h.stat();
      if (opened.dev !== stat.dev || opened.ino !== stat.ino)
        throw new EditorError('EDITOR_SOURCE_UNAVAILABLE');
      for (;;) {
        const { bytesRead } = await h.read(buffer, 0, buffer.length, size);
        if (!bytesRead) break;
        hash.update(buffer.subarray(0, bytesRead));
        size += bytesRead;
      }
      const after = await h.stat();
      if (after.size !== size || after.mtimeMs !== opened.mtimeMs)
        throw new EditorError('EDITOR_SOURCE_UNAVAILABLE');
      return { sha256: hash.digest('hex'), sizeBytes: size };
    } finally {
      await h.close();
    }
  }
  public async verify(
    storage: Pick<EditorImportStorage, 'internalRelativePath' | 'sha256' | 'sizeBytes'>,
  ) {
    const file = this.targetPath(storage.internalRelativePath);
    await this.directory(path.dirname(file));
    const actual = await this.digest(file);
    if (actual.sha256 !== storage.sha256 || actual.sizeBytes !== storage.sizeBytes)
      throw new EditorError('EDITOR_SOURCE_UNAVAILABLE');
  }
  private lockPath(assetId: string) {
    if (!/^iasset_[a-f0-9]{32}$/u.test(assetId)) throw new EditorError('EDITOR_IMPORT_INVALID');
    return path.join(this.stagingRoot, `lock-${assetId}.json`);
  }
  private alive(pid: number) {
    try {
      process.kill(pid, 0);
      return true;
    } catch (e) {
      return codeOf(e) !== 'ESRCH';
    }
  }
  private async readLease(file: string): Promise<ImportLease | null> {
    try {
      const stat = await lstat(file);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 4096) return null;
      const v = JSON.parse(await readFile(file, 'utf8')) as ImportLease;
      return Number.isSafeInteger(v.pid) &&
        v.pid > 0 &&
        typeof v.stagingFile === 'string' &&
        /^import-[a-f0-9-]+\.tmp$/u.test(v.stagingFile) &&
        typeof v.commandId === 'string' &&
        Number.isFinite(v.expiresAtMs) &&
        Number.isFinite(v.startedAtMs) &&
        (v.targetRelativePath === null ||
          (typeof v.targetRelativePath === 'string' &&
            /^imported\/[a-f0-9]{2}\/iasset_[a-f0-9]{32}\.(wav|mp3|m4a|mp4|webm)$/u.test(
              v.targetRelativePath,
            )))
        ? v
        : null;
    } catch {
      return null;
    }
  }
  private async acquire(assetId: string, lease: ImportLease, wait: boolean) {
    const file = this.lockPath(assetId),
      deadline = this.now() + (wait ? 30000 : 0);
    for (;;) {
      await this.directory(this.stagingRoot);
      try {
        const handle = await open(file, 'wx');
        try {
          await handle.writeFile(JSON.stringify(lease));
          await handle.sync();
        } finally {
          await handle.close();
        }
        this.ownedLocks.set(file, lease.stagingFile);
        return file;
      } catch (error) {
        if (codeOf(error) !== 'EEXIST') throw error;
        const old = await this.readLease(file);
        // A paused, still-live owner cannot lose its lock even if its heartbeat is late.
        if (old && old.expiresAtMs < this.now() && !this.alive(old.pid)) {
          // Serialize reclaimers of this particular dead owner, so one cannot unlink a new lock.
          const claim = path.join(this.stagingRoot, `claim-${old.stagingFile}.json`);
          let handle: Awaited<ReturnType<typeof open>> | undefined;
          try {
            handle = await open(claim, 'wx');
            await handle.writeFile(JSON.stringify({ pid: process.pid, startedAtMs: this.now() }));
            const fresh = await this.readLease(file);
            if (fresh?.stagingFile === old.stagingFile && fresh.expiresAtMs === old.expiresAtMs)
              await this.unlinkStaging(file);
          } catch (error) {
            if (codeOf(error) !== 'EEXIST' && codeOf(error) !== 'ENOENT') throw error;
          } finally {
            if (handle) {
              await handle.close();
              await this.unlinkStaging(claim);
            }
          }
          if (handle) continue;
        }
        if (this.now() >= deadline) return null;
        await pause(25);
      }
    }
  }
  public async withCommandLock<T>(assetId: string, staged: StagedImport, work: () => Promise<T>) {
    const lock = await this.acquire(assetId, staged.lease, true);
    if (!lock) throw new EditorError('EDITOR_IMPORT_BUSY');
    try {
      return await work();
    } finally {
      this.ownedLocks.delete(lock);
      await this.active.get(staged.lease.stagingFile)?.heartbeat;
      if ((await this.readLease(lock))?.stagingFile === staged.lease.stagingFile)
        await this.unlinkStaging(lock);
    }
  }
  public async publish(staged: StagedImport, relative: string) {
    if (staged.lease.expiresAtMs <= this.now()) throw new EditorError('EDITOR_IMPORT_BUSY');
    const target = this.targetPath(relative),
      assetId = path.parse(target).name;
    const lock = this.lockPath(assetId);
    if (
      this.ownedLocks.get(lock) !== staged.lease.stagingFile ||
      (await this.readLease(lock))?.stagingFile !== staged.lease.stagingFile
    )
      throw new EditorError('EDITOR_IMPORT_BUSY');
    await this.ensureDirectory(path.dirname(target));
    staged.lease.targetRelativePath = relative;
    await this.active.get(staged.lease.stagingFile)?.heartbeat;
    await this.writeLease(this.leasePath(staged.lease), staged.lease);
    const expected = {
      sha256: staged.sha256,
      sizeBytes: staged.sizeBytes,
      internalRelativePath: relative,
    };
    try {
      await lstat(target);
      await this.verify(expected);
      await this.unlinkStaging(await this.path(staged));
      return;
    } catch (error) {
      if (codeOf(error) !== 'ENOENT') throw error;
    }
    const source = await this.path(staged),
      actual = await this.digest(source);
    if (actual.sha256 !== staged.sha256 || actual.sizeBytes !== staged.sizeBytes)
      throw new EditorError('EDITOR_IMPORT_INVALID');
    await this.path(staged);
    await this.directory(path.dirname(target));
    await rename(source, target);
    await this.verify(expected);
  }
  public async discard(staged: StagedImport) {
    const entry = this.active.get(staged.lease.stagingFile);
    if (entry) {
      clearInterval(entry.timer);
      await entry.heartbeat;
      this.active.delete(staged.lease.stagingFile);
    }
    this.stagedIdentities.delete(staged.lease.stagingFile);
    await this.unlinkStaging(this.stagePath(staged.lease.stagingFile)).catch((e: unknown) => {
      if (codeOf(e) !== 'ENOENT') throw e;
    });
    await this.unlinkStaging(this.leasePath(staged.lease)).catch((e: unknown) => {
      if (codeOf(e) !== 'ENOENT') throw e;
    });
  }
  private async activeLease(file: string, relative: string | null, now: number) {
    for (const name of await readdir(this.stagingRoot))
      if (/^import-[a-f0-9-]+\.lease\.json$/u.test(name)) {
        const lease = await this.readLease(path.join(this.stagingRoot, name));
        if (!lease && (relative !== null || name.replace(/\.lease\.json$/u, '.tmp') === file))
          return true;
        if (
          lease &&
          (lease.stagingFile === file ||
            (relative !== null && lease.targetRelativePath === relative)) &&
          lease.expiresAtMs >= now
        )
          return true;
      }
    return false;
  }
  public async recoverOrphanedImports(options: { nowMs?: number; minAgeMs?: number } = {}) {
    const now = options.nowMs ?? this.now(),
      age = options.minAgeMs ?? 15 * 60 * 1000;
    let removed = 0;
    if (!Number.isFinite(now) || !Number.isFinite(age) || age < 0)
      throw new EditorError('EDITOR_IMPORT_INVALID');
    // A clean application startup has no import state and must not create scratch entries.
    try {
      await this.directory(this.stagingRoot);
    } catch (error) {
      if (codeOf(error) !== 'ENOENT') throw error;
      try {
        await this.directory(path.join(this.assetRoot, 'imported'));
      } catch (error) {
        if (codeOf(error) === 'ENOENT') return { removed: 0 };
        throw error;
      }
    }
    await this.initialize();
    for (const name of await readdir(this.stagingRoot)) {
      if (!/^import-[a-f0-9-]+\.lease\.json$/u.test(name)) continue;
      const file = path.join(this.stagingRoot, name),
        lease = await this.readLease(file),
        stat = await lstat(file);
      if (
        !lease ||
        lease.expiresAtMs >= now ||
        now - stat.mtimeMs < age ||
        this.active.has(lease.stagingFile) ||
        this.alive(lease.pid)
      )
        continue;
      if (
        await lstat(this.stagePath(lease.stagingFile)).then(
          () => true,
          () => false,
        )
      )
        continue;
      const fresh = await this.readLease(file);
      if (fresh?.stagingFile === lease.stagingFile && fresh.expiresAtMs === lease.expiresAtMs)
        await this.unlinkStaging(file);
    }
    const remove = async (file: string, relative: string | null) => {
      const stat = await lstat(file).catch(() => null),
        name = path.basename(file);
      if (
        !stat?.isFile() ||
        stat.isSymbolicLink() ||
        now - stat.mtimeMs < age ||
        this.active.has(name) ||
        (await this.activeLease(name, relative, now))
      )
        return;
      await this.options.beforeUnlink?.(relative ?? name);
      await this.directory(path.dirname(file));
      const fresh = await lstat(file).catch(() => null);
      if (
        !fresh?.isFile() ||
        fresh.isSymbolicLink() ||
        fresh.ino !== stat.ino ||
        fresh.dev !== stat.dev ||
        fresh.mtimeMs !== stat.mtimeMs ||
        (await this.activeLease(name, relative, now))
      )
        return;
      // The target's command lock fences publication/commit in every process; this is the final DB read.
      await this.directory(path.dirname(file));
      const storagePath = relative ?? path.relative(this.assetRoot, file).split(path.sep).join('/');
      if (this.referenced(storagePath)) return;
      await unlink(file);
      removed++;
      if (relative === null)
        await this.unlinkStaging(file.replace(/\.tmp$/u, '.lease.json')).catch(() => undefined);
    };
    for (const name of await readdir(this.stagingRoot))
      if (/^import-[a-f0-9-]+\.tmp$/u.test(name)) await remove(this.stagePath(name), null);
    const imported = path.join(this.assetRoot, 'imported');
    try {
      await this.directory(imported);
    } catch (e) {
      if (codeOf(e) === 'ENOENT') return { removed };
      throw e;
    }
    for (const prefix of await readdir(imported)) {
      if (!/^[a-f0-9]{2}$/u.test(prefix)) continue;
      await this.directory(path.join(imported, prefix));
      for (const name of await readdir(path.join(imported, prefix))) {
        if (!/^iasset_[a-f0-9]{32}\.(wav|mp3|m4a|mp4|webm)$/u.test(name)) continue;
        const relative = `imported/${prefix}/${name}`,
          assetId = path.parse(name).name;
        const recovery: ImportLease = {
          pid: process.pid,
          commandId: 'recovery',
          stagingFile: `import-${randomUUID()}.tmp`,
          targetRelativePath: relative,
          startedAtMs: now,
          heartbeatAtMs: now,
          expiresAtMs: now + 60000,
        };
        const lock = await this.acquire(assetId, recovery, false);
        if (!lock) continue;
        try {
          await remove(this.targetPath(relative), relative);
        } finally {
          this.ownedLocks.delete(lock);
          await this.unlinkStaging(lock);
        }
      }
    }
    return { removed };
  }
}
