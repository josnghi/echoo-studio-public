import { afterEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import {
  readFile,
  writeFile,
  mkdir,
  readdir,
  stat,
  utimes,
  symlink,
  rename,
  unlink,
} from 'node:fs/promises';
import path from 'node:path';
import { commandFixture } from '../helpers/editor-commands';
import { FakeMediaTooling, recordedFfprobe, fakeToolIdentity } from '../helpers/media-tooling';
import {
  parseFfprobeDocument,
  MEDIA_PROBE_PROFILE_DIGEST,
} from '../../packages/domain/src/media-probe';
import { EditorImportFiles } from '../../packages/asset-store/src/editor-import';
import {
  EditorImportService,
  importRequestDigest,
} from '../../packages/application/src/editor-import';
import type { EditorImportMetadata } from '../../packages/contracts/src/editor-import';

const closers: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
async function* body(bytes: Uint8Array) {
  for (let n = 0; n < bytes.length; n += 17) yield bytes.subarray(n, n + 17);
}
function bytes(mime = 'audio/wav', salt = 0) {
  const b = Buffer.alloc(100, salt);
  if (mime === 'audio/wav') {
    b.write('RIFF');
    b.write('WAVE', 8);
  } else if (mime === 'audio/mpeg') b.write('ID3');
  else if (mime === 'video/webm') b.set([26, 69, 223, 163]);
  else {
    b.writeUInt32BE(24);
    b.write('ftypisom', 4);
  }
  return b;
}
function probe(audio: boolean) {
  const raw = recordedFfprobe('cfr') as { streams: Array<{ codec_type: string }> };
  if (audio) raw.streams = raw.streams.filter((s) => s.codec_type === 'audio');
  const outcome = parseFfprobeDocument(raw, {
    profileDigest: MEDIA_PROBE_PROFILE_DIGEST,
    toolDigest: fakeToolIdentity.toolDigest,
  });
  if (outcome.status !== 'supported') throw Error(outcome.reason);
  return outcome.probe;
}
async function fixture(
  options: {
    maxBytes?: number;
    afterPromotion?: () => void | Promise<void>;
    beforeUnlink?: (p: string) => Promise<void>;
  } = {},
) {
  const h = await commandFixture();
  closers.push(() => h.close());
  const tools = new FakeMediaTooling();
  tools.next = () => ({ status: 'supported', reason: null, probe: probe(true) });
  const root = path.join(h.dir, 'assets'),
    staging = path.join(h.dir, 'staging');
  const files = new EditorImportFiles(staging, root, (p) => h.store.editorImports().referenced(p), {
    ...(options.maxBytes ? { maxBytes: options.maxBytes } : {}),
    ...(options.beforeUnlink ? { beforeUnlink: options.beforeUnlink } : {}),
  });
  const service = new EditorImportService(
    h.store.editorImports(),
    files,
    tools,
    () => 'D:\\Application\\ffmpeg\\bin',
    options.afterPromotion ? { afterPromotion: options.afterPromotion } : {},
  );
  const metadata: EditorImportMetadata = {
    principal: 'local_browser',
    projectId: h.project.projectId,
    contentId: h.content.id,
    commandId: 'user_import_one',
    originalBasename: 'Nhạc của tôi.wav',
    declaredMimeType: 'audio/wav',
  };
  const count = () =>
    Number(h.db.prepare('SELECT count(*) AS n FROM studio_imported_assets').get()!.n);
  return { h, tools, files, service, root, staging, metadata, count };
}
const probes = (tools: FakeMediaTooling) =>
  tools.calls.filter((v) => v.startsWith('probe:')).length;

describe('M07 managed imports: streaming, receipts and scope', () => {
  it('refuses cleanup through a substituted staging junction without deleting outside files', async () => {
    const f = await fixture();
    const staged = await f.files.stage(f.metadata.commandId, body(bytes()));
    const outside = path.join(f.h.dir, 'outside-cleanup'),
      backup = f.staging + '-original';
    await mkdir(outside);
    const sentinel = path.join(outside, staged.lease.stagingFile);
    await writeFile(sentinel, 'outside sentinel');
    await rename(f.staging, backup);
    await symlink(outside, f.staging, 'junction');
    try {
      await expect(f.files.discard(staged)).rejects.toMatchObject({
        code: 'EDITOR_IMPORT_INVALID',
      });
      expect(await readFile(sentinel, 'utf8')).toBe('outside sentinel');
    } finally {
      await unlink(f.staging);
      await rename(backup, f.staging);
      await f.files.discard(staged);
    }
  });
  it.each([
    ['audio/wav', 'wav'],
    ['audio/mpeg', 'mp3'],
    ['audio/mp4', 'm4a'],
    ['video/mp4', 'mp4'],
    ['video/webm', 'webm'],
  ] as const)('binds %s with a verified probe and bounded managed file', async (mime, ext) => {
    const f = await fixture();
    f.tools.next = () => ({
      status: 'supported',
      reason: null,
      probe: probe(mime.startsWith('audio/')),
    });
    const b = bytes(mime),
      before = f.count();
    const r = await f.service.importMedia(
      { ...f.metadata, originalBasename: `Tiếng biển.${ext}`, declaredMimeType: mime },
      body(b),
    );
    expect(f.count()).toBe(before + 1);
    expect(probes(f.tools)).toBe(1);
    const storage = f.h.store.getImportedManagedAssetStorage(r.importedAssetId)!;
    expect(storage.sha256).toBe(sha(b));
    expect(storage.sizeBytes).toBe(b.length);
    expect(await readFile(path.join(f.root, storage.internalRelativePath))).toEqual(b);
    expect(
      f.h.store
        .editorLibrary(f.h.content.id)
        .importedSources.find((s) => s.sourceId === r.sourceId),
    ).toMatchObject({
      originalBasename: `Tiếng biển.${ext}`,
      mimeType: mime,
      hasAudio: true,
      hasVideo: mime.startsWith('video/'),
      probeStatus: 'supported',
      archivedAt: null,
    });
    expect(await readdir(f.staging).catch(() => [])).toEqual([]);
  });
  it('replays before probing, including a pre-upload receipt verified from disk', async () => {
    const f = await fixture(),
      b = bytes(),
      r = await f.service.importMedia(f.metadata, body(b)),
      count = f.count();
    expect(await f.service.importMedia(f.metadata, body(b))).toEqual(r);
    async function* never() {
      throw Error('a committed header replay must not consume bytes');
      yield Buffer.alloc(0);
    }
    expect(
      await f.service.importMedia({ ...f.metadata, sha256: sha(b), byteSize: b.length }, never()),
    ).toEqual(r);
    expect(probes(f.tools)).toBe(1);
    expect(f.count()).toBe(count);
    const stored = f.h.store.getImportedManagedAssetStorage(r.importedAssetId)!;
    await writeFile(path.join(f.root, stored.internalRelativePath), bytes('audio/wav', 4));
    await expect(
      f.service.importMedia({ ...f.metadata, sha256: sha(b), byteSize: b.length }, never()),
    ).rejects.toMatchObject({ code: 'EDITOR_SOURCE_UNAVAILABLE' });
    expect(probes(f.tools)).toBe(1);
  });
  it('refuses cross-project/content replay before minting or binding any asset', async () => {
    const f = await fixture(),
      b = bytes();
    await f.service.importMedia(f.metadata, body(b));
    const n = f.count();
    await expect(
      f.service.importMedia({ ...f.metadata, projectId: 'other_project' }, body(b)),
    ).rejects.toMatchObject({ code: 'EDITOR_SCOPE_MISMATCH' });
    const other = await f.h.app.studioWorkspaceContentsCreate({
      projectId: f.h.project.projectId,
      contentDate: '2026-10-17',
      title: 'Other',
      format: { kind: 'video', aspect: '9:16', duration: '8s', resolution: '720p' },
    });
    await expect(
      f.service.importMedia({ ...f.metadata, contentId: other.id }, body(b)),
    ).rejects.toMatchObject({ code: 'EDITOR_COMMAND_ID_REUSED' });
    expect(f.count()).toBe(n);
    expect(probes(f.tools)).toBe(1);
  });
  it.each(['checksum', 'size', 'empty', 'spoof', 'mov', 'corrupt'] as const)(
    'refuses %s without source rows or staging debris',
    async (kind) => {
      const f = await fixture(),
        n = f.count();
      let b = bytes();
      const m = { ...f.metadata };
      if (kind === 'checksum') m.sha256 = '0'.repeat(64);
      if (kind === 'size') m.byteSize = 1;
      if (kind === 'empty') b = Buffer.alloc(0);
      if (kind === 'spoof') b = Buffer.from('this is not a wave file');
      if (kind === 'mov') m.originalBasename = 'source.mov';
      if (kind === 'corrupt')
        f.tools.next = () => ({ status: 'unsupported', reason: 'probe_failed', probe: null });
      await expect(f.service.importMedia(m, body(b))).rejects.toMatchObject({
        code: expect.stringMatching(/^EDITOR_IMPORT_/u),
      });
      expect(f.count()).toBe(n);
      expect(await readdir(f.staging).catch(() => [])).toEqual([]);
    },
  );
  it('aborts a generated stream at its size bound without consuming the remaining upload', async () => {
    const f = await fixture({ maxBytes: 1024 });
    let produced = 0;
    async function* large() {
      for (let i = 0; i < 10000; i++) {
        produced += 256;
        yield Buffer.alloc(256);
      }
    }
    await expect(f.service.importMedia(f.metadata, large())).rejects.toMatchObject({
      code: 'EDITOR_IMPORT_SIZE_EXCEEDED',
    });
    expect(produced).toBe(1280);
    expect(probes(f.tools)).toBe(0);
    expect(await readdir(f.staging).catch(() => [])).toEqual([]);
  });
  it('coalesces identical concurrent commands and rejects a concurrent changed digest', async () => {
    const f = await fixture(),
      b = bytes();
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const original = f.tools.probe.bind(f.tools);
    f.tools.probe = async (dir, file) => {
      const result = await original(dir, file);
      await held;
      return result;
    };
    const first = f.service.importMedia(f.metadata, body(b));
    await expect.poll(() => probes(f.tools)).toBe(1);
    const same = f.service.importMedia(f.metadata, body(b));
    await expect(
      f.service.importMedia(f.metadata, body(bytes('audio/wav', 3))),
    ).rejects.toMatchObject({ code: 'EDITOR_COMMAND_ID_REUSED' });
    release();
    expect(await same).toEqual(await first);
    expect(probes(f.tools)).toBe(1);
    expect(await readdir(f.staging).catch(() => [])).toEqual([]);
  });
  it('reuses a promoted immutable file after a crash before the DB commit', async () => {
    let fail = true;
    const f = await fixture({
        afterPromotion: () => {
          if (fail) {
            fail = false;
            throw Error('synthetic crash');
          }
        },
      }),
      b = bytes();
    const n = f.count();
    await expect(f.service.importMedia(f.metadata, body(b))).rejects.toThrow('synthetic crash');
    expect(f.count()).toBe(n);
    const prefix = sha(b).slice(0, 2),
      names = await readdir(path.join(f.root, 'imported', prefix)),
      file = path.join(f.root, 'imported', prefix, names[0]!);
    const before = (await stat(file)).mtimeMs;
    const r = await f.service.importMedia(f.metadata, body(b));
    expect(f.count()).toBe(n + 1);
    expect((await stat(file)).mtimeMs).toBe(before);
    expect(f.h.store.getImportedManagedAssetStorage(r.importedAssetId)!.sha256).toBe(sha(b));
  });
  it('refuses path traversal, a substituted staging file and a linked target directory', async () => {
    const f = await fixture();
    await expect(
      f.service.importMedia({ ...f.metadata, originalBasename: '../escape.wav' }, body(bytes())),
    ).rejects.toMatchObject({ code: 'EDITOR_IMPORT_INVALID' });
    const original = f.tools.probe.bind(f.tools);
    f.tools.probe = async (dir, file) => {
      const r = await original(dir, file);
      await writeFile(file, bytes('audio/wav', 8));
      return r;
    };
    await expect(f.service.importMedia(f.metadata, body(bytes()))).rejects.toMatchObject({
      code: 'EDITOR_IMPORT_INVALID',
    });
    const g = await fixture(),
      outside = path.join(g.h.dir, 'outside');
    await mkdir(outside);
    await mkdir(path.join(g.root, 'imported'), { recursive: true });
    await symlink(outside, path.join(g.root, 'imported', sha(bytes()).slice(0, 2)), 'junction');
    await expect(g.service.importMedia(g.metadata, body(bytes()))).rejects.toMatchObject({
      code: 'EDITOR_IMPORT_INVALID',
    });
    expect(await readdir(outside)).toEqual([]);
  });
  it('refuses staged bytes changed and restored during probing, even when the final SHA matches', async () => {
    const f = await fixture(),
      b = bytes();
    const before = f.count();
    const original = f.tools.probe.bind(f.tools);
    f.tools.probe = async (dir, file) => {
      const r = await original(dir, file);
      await writeFile(file, bytes('audio/wav', 8));
      await writeFile(file, b);
      return r;
    };
    await expect(f.service.importMedia(f.metadata, body(b))).rejects.toMatchObject({
      code: 'EDITOR_IMPORT_INVALID',
    });
    expect(f.count()).toBe(before);
  });
});

import { planImportedAudio } from '../../packages/contracts/src/editor-import-audio';
import { sceneAssembly, sceneEdit, sceneDocument } from '../helpers/scene-editor';
import { emptyEditorDocument } from '../helpers/editor';
import { editorSha256 } from '../../packages/domain/src/editor-canonical';

async function importedScene() {
  const f = await fixture(),
    b = bytes(),
    result = await f.service.importMedia(f.metadata, body(b));
  const create = (input: Record<string, unknown>) =>
    f.h.store.editorCreate(
      { ...f.h.base, ...input, commandId: String(input.id) } as never,
      'import-test',
    );
  create({
    kind: 'owner',
    id: 'import_scene_owner',
    workspaceId: 'workspace',
    contentId: f.h.content.id,
    scope: 'scene',
    sceneOrder: 1,
    shotId: null,
  });
  const timelineId = sceneAssembly(f.h, 'import_scene_owner', 'import_scene');
  const source = () =>
    f.h.store
      .editorLibrary(f.h.content.id)
      .importedSources.find((s) => s.sourceId === result.sourceId)!;
  const audio = source().probe.streams.find((s) => s.kind === 'audio')!;
  create({
    kind: 'segment',
    id: 'import_full_segment',
    ownerId: 'import_scene_owner',
    sourceId: result.sourceId,
    probeProfileDigest: source().probe.profileDigest,
    sha256: source().sha256,
    inPTS: '0',
    outPTS: audio.endPTS,
    timebase: audio.timebase,
    streams: [audio.index],
  });
  let sequence = 0;
  const insert = (
    id = timelineId,
    role: 'music' | 'dialogue' | 'sfx' = 'music',
    start = 0n,
    film = false,
    forceNew = false,
  ) => {
    const head = f.h.store.editorRead({ kind: 'timeline', id })!,
      document = head.data.document as ReturnType<typeof emptyEditorDocument>;
    const plan = planImportedAudio({
      document,
      source: source(),
      segmentId: 'import_full_segment',
      segmentRevision: 1,
      role,
      startFrame: start,
      timelineEnd: 10000n,
      film,
      forceNew,
      id: (kind) => `${kind}_${++sequence}`,
    });
    sceneEdit(f.h, id, `insert_import_${++sequence}`, plan.operations);
    return plan;
  };
  const archive = () =>
    f.service.archive({
      principal: 'local_browser',
      projectId: f.metadata.projectId,
      contentId: f.metadata.contentId,
      sourceId: result.sourceId,
      commandId: `archive_import_${++sequence}`,
      expectedRevision: source().revision,
      restore: false,
    });
  const activate = () =>
    f.h.root({
      kind: 'setActiveAssembly',
      ownerId: 'import_scene_owner',
      expectedOwnerRevision: 1,
      assemblyId: 'import_scene',
      expectedAssemblyRevision: f.h.store.editorRead({ kind: 'assembly', id: 'import_scene' })!
        .revision,
    });
  return { ...f, result, source, insert, archive, timelineId, activate };
}
describe('M07 managed imports: transitive pins and frame-based audio track reuse', () => {
  it('archives an unused full-duration convenience segment and restores it with a receipt', async () => {
    const f = await importedScene();
    const archived = f.archive();
    expect(f.source().archivedAt).not.toBeNull();
    expect(f.source().segments[0]!.archived).toBe(true);
    expect(f.h.store.getImportedManagedAssetStorage(f.result.importedAssetId)).toBeNull();
    const restored = f.service.archive({
      principal: 'local_browser',
      projectId: f.metadata.projectId,
      contentId: f.metadata.contentId,
      sourceId: f.result.sourceId,
      commandId: 'restore_import_one',
      expectedRevision: archived.revision,
      restore: true,
    });
    expect(restored.revision).toBe(3);
    expect(f.source().archivedAt).toBeNull();
    expect(f.source().segments[0]!.archived).toBe(false);
    expect(
      f.service.archive({
        principal: 'local_browser',
        projectId: f.metadata.projectId,
        contentId: f.metadata.contentId,
        sourceId: f.result.sourceId,
        commandId: 'restore_import_one',
        expectedRevision: archived.revision,
        restore: true,
      }),
    ).toEqual(restored);
  });
  it.each(['direct', 'film', 'historical', 'archived'] as const)(
    'refuses archive for a %s timeline reference',
    async (kind) => {
      const f = await importedScene();
      const plan = f.insert();
      if (kind === 'film') {
        f.activate();
        const film = f.h.root({
          kind: 'createFilmFromScenes',
          workspaceId: 'workspace',
          contentId: f.h.content.id,
          title: 'Pinned imported Scene',
          output: emptyEditorDocument().output,
        }).filmAssembly!;
        expect(
          Number(
            f.h.db
              .prepare('SELECT count(*) AS n FROM studio_film_revision_refs WHERE timeline_id=?')
              .get(film.timelineId)!.n,
          ),
        ).toBe(1);
      }
      if (kind === 'historical') {
        const clip = (plan.operations.at(-1) as { clip: { id: string } }).clip;
        sceneEdit(f.h, f.timelineId, 'delete_latest_import', [
          { kind: 'delete', clipIds: [clip.id], linkedClipIds: [clip.id] },
        ]);
        expect(sceneDocument(f.h, f.timelineId).clips.filter((c) => !c.archived)).toHaveLength(0);
      }
      if (kind === 'archived') {
        const a = f.h.store.editorRead({ kind: 'assembly', id: 'import_scene' })!,
          t = f.h.store.editorRead({ kind: 'timeline', id: f.timelineId })!;
        f.h.root({
          kind: 'archiveAssembly',
          assemblyId: a.id,
          expectedAssemblyRevision: a.revision,
          expectedTimelineRevision: t.revision,
        });
      }
      expect(() => f.archive()).toThrowError(
        expect.objectContaining({ code: 'EDITOR_SOURCE_PINNED' }),
      );
      expect(f.source().archivedAt).toBeNull();
    },
  );
  it.each([false, true])(
    'reuses one track per role at disjoint frame boundaries (film=%s), allocates for overlaps, and reloads exact pins',
    async (film) => {
      const f = await importedScene();
      let timeline = f.timelineId;
      if (film) {
        f.insert();
        f.activate();
        timeline = f.h.root({
          kind: 'createFilmFromScenes',
          workspaceId: 'workspace',
          contentId: f.h.content.id,
          title: 'Film audio',
          output: emptyEditorDocument().output,
        }).filmAssembly!.timelineId;
      }
      const rolePlans = [];
      for (const role of ['music', 'dialogue', 'sfx'] as const) {
        const first = f.insert(timeline, role, 0n, film),
          second = f.insert(timeline, role, BigInt(first.durationFrames), film);
        expect(first.newTrack).toBe(true);
        expect(second.newTrack).toBe(false);
        expect(second.trackId).toBe(first.trackId);
        rolePlans.push(first);
      }
      let d = sceneDocument(f.h, timeline);
      expect(d.tracks.filter((t) => !t.archived)).toHaveLength(3);
      expect(
        d.clips.map((c) => [
          c.sourceInPTS,
          c.sourceOutPTS,
          c.startFrame,
          c.durationFrames,
          c.audioRole,
          c.segmentId,
          c.segmentRevision,
        ]),
      ).toEqual(
        rolePlans.flatMap((p) => [
          [
            '0',
            f.source().probe.streams.find((s) => s.kind === 'audio')!.endPTS,
            '0',
            p.durationFrames,
            (p.operations.at(-1) as { clip: { audioRole: string } }).clip.audioRole,
            'import_full_segment',
            1,
          ],
          [
            '0',
            f.source().probe.streams.find((s) => s.kind === 'audio')!.endPTS,
            p.durationFrames,
            p.durationFrames,
            (p.operations.at(-1) as { clip: { audioRole: string } }).clip.audioRole,
            'import_full_segment',
            1,
          ],
        ]),
      );
      const overlap = f.insert(timeline, 'music', 0n, film);
      expect(overlap.newTrack).toBe(true);
      expect(overlap.trackId).not.toBe(rolePlans[0]!.trackId);
      f.h.reopen();
      d = sceneDocument(f.h, timeline);
      expect(d.tracks).toHaveLength(4);
      expect(d.clips).toHaveLength(7);
      expect(
        f.h.store
          .editorLibrary(f.h.content.id)
          .importedSources.find((s) => s.sourceId === f.result.sourceId)!.isPinnedInTimelines,
      ).toBe(true);
    },
  );
});

describe('M07 managed imports: lease/age-fenced orphan recovery', () => {
  it('deletes only old expired/unowned files and retains fresh, leased and referenced files', async () => {
    const f = await fixture(),
      b = bytes(),
      r = await f.service.importMedia(f.metadata, body(b)),
      storage = f.h.store.getImportedManagedAssetStorage(r.importedAssetId)!;
    const now = Date.now(),
      old = new Date(now - 3600000),
      lease = (name: string, expiry: number, target: string | null = null) => ({
        pid: process.pid,
        commandId: 'orphan',
        stagingFile: name,
        targetRelativePath: target,
        startedAtMs: old.getTime(),
        heartbeatAtMs: old.getTime(),
        expiresAtMs: expiry,
      });
    for (const [name, expiry] of [
      ['import-aaaa.tmp', now - 1],
      ['import-bbbb.tmp', now + 60000],
      ['import-cccc.tmp', null],
    ] as const) {
      await writeFile(path.join(f.staging, name), b);
      if (expiry !== null)
        await writeFile(
          path.join(f.staging, name.replace('.tmp', '.lease.json')),
          JSON.stringify(lease(name, expiry)),
        );
      if (name !== 'import-cccc.tmp') await utimes(path.join(f.staging, name), old, old);
    }
    const orphan = `imported/aa/iasset_${'a'.repeat(32)}.wav`,
      active = `imported/aa/iasset_${'b'.repeat(32)}.wav`;
    await mkdir(path.join(f.root, 'imported', 'aa'), { recursive: true });
    for (const rel of [orphan, active, storage.internalRelativePath]) {
      await writeFile(path.join(f.root, rel), b);
      await utimes(path.join(f.root, rel), old, old);
    }
    await writeFile(
      path.join(f.staging, 'import-dddd.lease.json'),
      JSON.stringify(lease('import-dddd.tmp', now + 60000, active)),
    );
    expect(await f.files.recoverOrphanedImports({ nowMs: now })).toEqual({ removed: 2 });
    await expect(stat(path.join(f.staging, 'import-aaaa.tmp'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
    await expect(stat(path.join(f.root, orphan))).rejects.toMatchObject({ code: 'ENOENT' });
    for (const rel of [active, storage.internalRelativePath])
      expect((await stat(path.join(f.root, rel))).isFile()).toBe(true);
    expect((await stat(path.join(f.staging, 'import-bbbb.tmp'))).isFile()).toBe(true);
    expect((await stat(path.join(f.staging, 'import-cccc.tmp'))).isFile()).toBe(true);
  });
  it('rechecks SQLite after concurrent commit immediately before unlinking an old promoted orphan', async () => {
    let promote = true,
      committed = false,
      commit: () => void = () => undefined;
    const f = await fixture({
        afterPromotion: () => {
          if (promote) {
            promote = false;
            throw Error('crash');
          }
        },
        beforeUnlink: async () => {
          if (!committed) {
            commit();
            committed = true;
          }
        },
      }),
      b = bytes();
    await expect(f.service.importMedia(f.metadata, body(b))).rejects.toThrow('crash');
    const importedAssetId = `iasset_${editorSha256([f.metadata.commandId, 'importedAsset']).slice(0, 32)}`,
      sourceId = `src_${editorSha256([f.metadata.commandId, 'source']).slice(0, 32)}`,
      relative = `imported/${sha(b).slice(0, 2)}/${importedAssetId}.wav`;
    commit = () => {
      f.h.store.editorImports().commit({
        metadata: f.metadata,
        requestDigest: importRequestDigest(f.metadata, sha(b), b.length),
        result: { sourceId, importedAssetId, revision: 1, commandId: f.metadata.commandId },
        sha256: sha(b),
        sizeBytes: b.length,
        internalRelativePath: relative,
        mimeType: 'audio/wav',
        mediaKind: 'audio',
        probe: probe(true),
      });
    };
    const old = new Date(Date.now() - 3600000);
    await utimes(path.join(f.root, relative), old, old);
    expect(await f.files.recoverOrphanedImports()).toEqual({ removed: 0 });
    expect(committed).toBe(true);
    expect((await stat(path.join(f.root, relative))).isFile()).toBe(true);
  });
  it('preserves an in-process upload across recovery even with an old staging timestamp', async () => {
    const f = await fixture();
    const staged = await f.files.stage('held_import', body(bytes()));
    const file = await f.files.path(staged);
    const old = new Date(Date.now() - 3600000);
    await utimes(file, old, old);
    expect(await f.files.recoverOrphanedImports({ nowMs: Date.now() + 120000 })).toEqual({
      removed: 0,
    });
    expect((await stat(file)).isFile()).toBe(true);
    await f.files.discard(staged);
  });
});

import { startLoopbackServer } from '../../packages/loopback-transport/src/server/index';
import { EchooApplication, HumanDecisionApplication } from '../../packages/application/src/index';
import { ManagedAssetStore } from '../../packages/asset-store/src/index';
import { rawLoopbackRequest } from '../helpers/studio';

async function httpFixture(maxBytes?: number) {
  const f = await fixture(maxBytes ? { maxBytes } : {}),
    assets = new ManagedAssetStore(f.root);
  const app = new EchooApplication(f.h.store, assets, undefined, assets);
  const server = await startLoopbackServer({
    stateRoot: path.join(f.h.dir, 'server-state'),
    runtimeRoot: path.join(f.h.dir, 'server-runtime'),
    webRoot: path.resolve('dist-web'),
    port: 0,
    initialize: () => ({
      services: app,
      decisions: new HumanDecisionApplication(f.h.store),
      imports: f.service,
      close: async () => undefined,
    }),
  });
  closers.push(() => server.close());
  const session = await rawLoopbackRequest(server, { path: '/__echoo/ui/session' });
  const cookie = session.headers['set-cookie']![0]!.split(';', 1)[0]!,
    csrf = (JSON.parse(session.body) as { csrfToken: string }).csrfToken;
  const headers = {
    Cookie: cookie,
    Origin: `http://127.0.0.1:${String(server.port)}`,
    'X-Echoo-CSRF': csrf,
    'X-Echoo-Project-Id': f.metadata.projectId,
    'X-Echoo-Command-Id': f.metadata.commandId,
    'X-Echoo-Filename': encodeURIComponent(f.metadata.originalBasename),
    'Content-Type': f.metadata.declaredMimeType,
  };
  const url = `/api/studio/content-items/${f.metadata.contentId}/imported-media`;
  return { ...f, server, headers, url, cookie };
}
describe('M07 managed imports: authenticated streaming HTTP and managed byte delivery', () => {
  it('enforces browser/Origin/project scope before any staging or probe and serves ranges with integrity', async () => {
    const f = await httpFixture(),
      b = bytes(),
      n = f.count();
    for (const headers of [
      { ...f.headers, Authorization: 'Bearer synthetic-service-principal' },
      { ...f.headers, Origin: 'http://untrusted.invalid' },
      { ...f.headers, 'X-Echoo-CSRF': 'synthetic-wrong-token' },
      { ...f.headers, 'X-Echoo-Project-Id': 'other_project' },
    ]) {
      const rejected = await rawLoopbackRequest(f.server, {
        path: f.url,
        method: 'POST',
        headers,
        body: b,
      });
      expect(rejected.status).toBe(403);
    }
    expect(probes(f.tools)).toBe(0);
    expect(f.count()).toBe(n);
    const response = await rawLoopbackRequest(f.server, {
      path: f.url,
      method: 'POST',
      headers: f.headers,
      body: b,
    });
    expect(response.status).toBe(200);
    const r = (JSON.parse(response.body) as { data: { sourceId: string; importedAssetId: string } })
      .data;
    const served = await rawLoopbackRequest(f.server, {
      path: `/__echoo/ui/assets/${r.importedAssetId}`,
      headers: { Cookie: f.cookie, Range: 'bytes=4-15' },
    });
    expect(served.status).toBe(206);
    expect(served.headers['accept-ranges']).toBe('bytes');
    expect(served.headers['content-range']).toBe('bytes 4-15/100');
    expect(served.body).toBe(b.subarray(4, 16).toString('utf8'));
    const archive = await rawLoopbackRequest(f.server, {
      path: `${f.url}/${r.sourceId}/archive`,
      method: 'POST',
      headers: f.headers,
      body: JSON.stringify({ commandId: 'http_archive', expectedRevision: 1 }),
    });
    expect(archive.status).toBe(200);
    expect(
      (
        await rawLoopbackRequest(f.server, {
          path: `/__echoo/ui/assets/${r.importedAssetId}`,
          headers: { Cookie: f.cookie },
        })
      ).status,
    ).toBe(404);
    const restore = await rawLoopbackRequest(f.server, {
      path: `${f.url}/${r.sourceId}/restore`,
      method: 'POST',
      headers: f.headers,
      body: JSON.stringify({ commandId: 'http_restore', expectedRevision: 2 }),
    });
    expect(restore.status).toBe(200);
    const storage = f.h.store.getImportedManagedAssetStorage(r.importedAssetId)!;
    await writeFile(path.join(f.root, storage.internalRelativePath), bytes('audio/wav', 5));
    expect(
      (
        await rawLoopbackRequest(f.server, {
          path: `/__echoo/ui/assets/${r.importedAssetId}`,
          headers: { Cookie: f.cookie },
        })
      ).status,
    ).toBe(404);
  });
  it('returns a bounded 413 and removes the partial stream without probing', async () => {
    const f = await httpFixture(64),
      response = await rawLoopbackRequest(f.server, {
        path: f.url,
        method: 'POST',
        headers: f.headers,
        body: bytes(),
      });
    expect(response.status).toBe(413);
    expect(JSON.parse(response.body)).toMatchObject({
      error: { code: 'EDITOR_IMPORT_SIZE_EXCEEDED' },
    });
    expect(probes(f.tools)).toBe(0);
    expect(await readdir(f.staging)).toEqual([]);
  });
});

import { beforeAll, afterAll } from 'vitest';
import { createReadStream } from 'node:fs';
import { RenderG1 } from '../helpers/render-g1';
import { StudioRenderService } from '../../packages/application/src/studio-render';
import { StudioEditorService } from '../../packages/application/src/studio-editor';
import { LocalRenderSupervisor } from '../../apps/control-plane/src/local-render';
import { RenderExporter } from '../../apps/control-plane/src/render-export';
import { FakeClock } from '../helpers/runtime';
import { scenePin } from '../helpers/scene-editor';

const realDirectory = process.env.ECHOO_FFMPEG_BIN ?? process.env.ECHOO_FFMPEG_DIR;
describe.skipIf(!realDirectory)(
  'M07 managed imports: real FFmpeg formats and Scene/Film exports',
  () => {
    let g: RenderG1;
    const media = new Map<string, string>();
    beforeAll(async () => {
      g = await RenderG1.create(realDirectory!);
      for (const [mime, ext, codec] of [
        ['audio/wav', 'wav', 'pcm_s16le'],
        ['audio/mpeg', 'mp3', 'libmp3lame'],
        ['audio/mp4', 'm4a', 'aac'],
      ] as const) {
        media.set(
          mime,
          await g.ffmpeg(
            [
              '-f',
              'lavfi',
              '-i',
              'sine=frequency=440:sample_rate=48000:duration=0.4',
              '-c:a',
              codec,
              '-ac',
              '2',
            ],
            `import-tone.${ext}`,
          ),
        );
      }
      media.set(
        'second-wave',
        await g.ffmpeg(
          [
            '-f',
            'lavfi',
            '-i',
            'sine=frequency=880:sample_rate=48000:duration=0.4',
            '-c:a',
            'pcm_s16le',
            '-ac',
            '2',
          ],
          'import-voice.wav',
        ),
      );
      media.set(
        'video/mp4',
        await g.ffmpeg(
          [
            '-f',
            'lavfi',
            '-i',
            'color=c=blue:s=320x180:r=30:d=0.4',
            '-c:v',
            'libx264',
            '-preset',
            'ultrafast',
            '-pix_fmt',
            'yuv420p',
            '-an',
          ],
          'import-picture.mp4',
        ),
      );
      media.set(
        'video/webm',
        await g.ffmpeg(
          [
            '-f',
            'lavfi',
            '-i',
            'color=c=green:s=320x180:r=25:d=0.4',
            '-c:v',
            'libvpx-vp9',
            '-deadline',
            'realtime',
            '-cpu-used',
            '8',
            '-an',
          ],
          'import-picture.webm',
        ),
      );
    }, 120000);
    afterAll(async () => {
      await g?.cleanup();
    });
    async function realFixture() {
      const f = await fixture();
      const service = new EditorImportService(
        f.h.store.editorImports(),
        f.files,
        g.tooling,
        () => realDirectory!,
      );
      return { ...f, service };
    }
    for (const mime of ['audio/wav', 'audio/mpeg', 'audio/mp4', 'video/mp4', 'video/webm'] as const)
      it(`ingests ${mime} using real ffprobe and server-streamed checksum`, async () => {
        const f = await realFixture(),
          file = media.get(mime)!,
          b = await readFile(file);
        const r = await f.service.importMedia(
          { ...f.metadata, declaredMimeType: mime, originalBasename: path.basename(file) },
          createReadStream(file),
        );
        const source = f.h.store
          .editorLibrary(f.h.content.id)
          .importedSources.find((s) => s.sourceId === r.sourceId)!;
        expect(source.probe.evidence).toBe('ffprobe');
        expect(source.probeStatus).toBe('supported');
        expect(source.durationMs).toBeGreaterThan(0);
        expect(source.sha256).toBe(sha(b));
        expect(source.hasVideo).toBe(mime.startsWith('video/'));
        expect(source.hasAudio).toBe(mime.startsWith('audio/'));
      }, 30000);
    for (const film of [false, true])
      it(`exports audible mixed imported music/VO through the production ${film ? 'Film' : 'Scene'} render queue`, async () => {
        const f = await realFixture(),
          assets = new ManagedAssetStore(f.root);
        let serial = 0;
        const create = (input: Record<string, unknown>) =>
          f.h.store.editorCreate(
            { ...f.h.base, ...input, commandId: `real_import_create_${++serial}` } as never,
            'real-import',
          );
        create({
          kind: 'owner',
          id: 'real_import_scene_owner',
          workspaceId: 'workspace',
          contentId: f.h.content.id,
          scope: 'scene',
          sceneOrder: 1,
          shotId: null,
        });
        const sceneTimeline = sceneAssembly(f.h, 'real_import_scene_owner', 'real_import_scene');
        const add = async (
          file: string,
          role: 'music' | 'dialogue',
          timelineId: string,
          ownerId: string,
          isFilm: boolean,
        ) => {
          const imported = await f.service.importMedia(
            {
              ...f.metadata,
              commandId: `real_import_${++serial}`,
              originalBasename: path.basename(file),
            },
            createReadStream(file),
          );
          const source = f.h.store
              .editorLibrary(f.h.content.id)
              .importedSources.find((s) => s.sourceId === imported.sourceId)!,
            audio = source.probe.streams.find((s) => s.kind === 'audio')!,
            segmentId = `real_import_segment_${serial}`;
          create({
            kind: 'segment',
            id: segmentId,
            ownerId,
            sourceId: source.sourceId,
            probeProfileDigest: source.probe.profileDigest,
            sha256: source.sha256,
            inPTS: '0',
            outPTS: audio.endPTS,
            timebase: audio.timebase,
            streams: [audio.index],
          });
          const plan = planImportedAudio({
            document: sceneDocument(f.h, timelineId),
            source,
            segmentId,
            segmentRevision: 1,
            role,
            startFrame: 0n,
            timelineEnd: 0n,
            film: isFilm,
            id: (kind) => `${kind}_${++serial}`,
          });
          sceneEdit(f.h, timelineId, `real_import_edit_${++serial}`, plan.operations);
          return imported;
        };
        await add(
          media.get('audio/wav')!,
          'music',
          sceneTimeline,
          'real_import_scene_owner',
          false,
        );
        let timelineId = sceneTimeline;
        if (film) {
          f.h.root({
            kind: 'setActiveAssembly',
            ownerId: 'real_import_scene_owner',
            expectedOwnerRevision: 1,
            assemblyId: 'real_import_scene',
            expectedAssemblyRevision: f.h.store.editorRead({
              kind: 'assembly',
              id: 'real_import_scene',
            })!.revision,
          });
          const assembly = f.h.root({
            kind: 'createFilmFromScenes',
            workspaceId: 'workspace',
            contentId: f.h.content.id,
            title: 'Imported Film',
            output: emptyEditorDocument().output,
          }).filmAssembly!;
          timelineId = assembly.timelineId;
          await add(
            media.get('second-wave')!,
            'dialogue',
            timelineId,
            f.h.store.editorLibrary(f.h.content.id).filmOwner!.ownerId,
            true,
          );
        } else
          await add(
            media.get('second-wave')!,
            'dialogue',
            timelineId,
            'real_import_scene_owner',
            false,
          );
        const phase = (name: string) =>
          console.info('IMPORT_EXPORT_PHASE', film ? 'film' : 'scene', name, Date.now());
        phase('destination');
        const destination = path.join(f.h.dir, 'exports');
        await mkdir(destination);
        f.h.store.setStudioProjectStorage({
          projectId: f.h.project.projectId,
          mediaOutputFolder: destination,
          autoExportGeneratedMedia: false,
          expectedRevision: 1,
        });
        const port = f.h.store.renderRepository(),
          service = new StudioRenderService(
            port,
            new StudioEditorService(f.h.store),
            g.tooling,
            () => realDirectory!,
            assets,
            () => destination,
          );
        const supervisor = new LocalRenderSupervisor(
          port,
          service,
          g.tooling,
          assets,
          path.join(f.h.dir, 'render-work'),
          { clock: new FakeClock(new Date('2026-10-16T00:00:00.000Z')) },
        );
        phase('prepare');
        const prepared = await service.prepare({
            pin: scenePin(f.h, timelineId),
            presetId: 'auto',
            presetVersion: 1,
            outputRole: 'muxed',
          }),
          job = await service.submit({ specDigest: prepared.specDigest });
        for (let n = 0; n < 8; n++) {
          if (service.get({ id: job.id }).state === 'completed') break;
          if (!(await supervisor.processNext()))
            throw Error(JSON.stringify(service.get({ id: job.id })));
        }
        phase('rendered');
        const completed = service.get({ id: job.id });
        expect(completed.state).toBe('completed');
        expect(completed.assetId).not.toBeNull();
        expect(completed.exports).toHaveLength(1);
        const exporter = new RenderExporter(port, service, assets);
        expect(await exporter.processNext()).toBe(true);
        phase('exported');
        const exported = service.get({ id: job.id }).exports[0]!;
        expect(exported.state).toBe('exported');
        const record = port.getRenderExport(exported.id)!;
        const file = path.join(destination, record.relativePath);
        phase('probe');
        const inspection = await g.probe(file);
        expect(inspection.streams.some((s) => s.codec_type === 'audio')).toBe(true);
        phase('decode');
        const pcmFile = await g.pcm(file, `imported-${film ? 'film' : 'scene'}.f32`),
          pcm = await readFile(pcmFile);
        let sum = 0;
        let dot440 = 0,
          dot880 = 0;
        const count = pcm.length / 8;
        for (let i = 0; i < count; i++) {
          const v = pcm.readFloatLE(i * 8);
          sum += v * v;
          dot440 += v * Math.sin((2 * Math.PI * 440 * i) / 48000);
          dot880 += v * Math.sin((2 * Math.PI * 880 * i) / 48000);
        }
        phase('decoded');
        const rms = Math.sqrt(sum / count),
          amplitude440 = (2 * Math.abs(dot440)) / count,
          amplitude880 = (2 * Math.abs(dot880)) / count;
        expect(rms).toBeGreaterThan(0.02);
        expect(amplitude440).toBeGreaterThan(0.01);
        expect(amplitude880).toBeGreaterThan(0.01);
        await mkdir(path.resolve('tmp/wave3a-rev3'), { recursive: true });
        await writeFile(
          path.resolve(`tmp/wave3a-rev3/import-${film ? 'film' : 'scene'}-export.json`),
          JSON.stringify(
            {
              state: completed.state,
              exportState: exported.state,
              sha256: sha(await readFile(file)),
              streamKinds: inspection.streams.map((s) => s.codec_type),
              rms,
              amplitude440,
              amplitude880,
              frames: inspection.streams.find((s) => s.codec_type === 'video')?.nb_read_frames,
            },
            null,
            2,
          ),
        );
      }, 180000);
  },
);

import { spawn } from 'node:child_process';
it('recovers a genuine process crash after promotion, with an observed refreshed lease and immutable replay', async () => {
  const f = await fixture(),
    b = bytes(),
    before = f.count();
  const child = spawn(
    process.execPath,
    [
      '--import',
      'tsx',
      path.resolve('tests/helpers/import-crash-worker.ts'),
      f.h.dbFile,
      f.root,
      f.staging,
      JSON.stringify(f.metadata),
    ],
    { stdio: 'ignore', windowsHide: true },
  );
  const exit = await new Promise<number | null>((resolve, reject) => {
    child.once('exit', resolve);
    child.once('error', reject);
  });
  expect(exit).toBe(77);
  expect(f.count()).toBe(before);
  const name = (await readdir(f.staging)).find((n) => /^import-.*\.lease\.json$/u.test(n))!,
    lease = JSON.parse(await readFile(path.join(f.staging, name), 'utf8')) as {
      startedAtMs: number;
      heartbeatAtMs: number;
      targetRelativePath: string;
    };
  expect(lease.heartbeatAtMs).toBeGreaterThan(lease.startedAtMs);
  const file = path.join(f.root, lease.targetRelativePath),
    mtime = (await stat(file)).mtimeMs;
  const files = new EditorImportFiles(
    f.staging,
    f.root,
    (p) => f.h.store.editorImports().referenced(p),
    { now: () => Date.now() + 60000 },
  );
  const service = new EditorImportService(
    f.h.store.editorImports(),
    files,
    f.tools,
    () => 'D:\\Application\\ffmpeg\\bin',
  );
  const result = await service.importMedia(f.metadata, body(b));
  expect(f.count()).toBe(before + 1);
  expect((await stat(file)).mtimeMs).toBe(mtime);
  expect(f.h.store.getImportedManagedAssetStorage(result.importedAssetId)!.sha256).toBe(sha(b));
  await files.recoverOrphanedImports({ minAgeMs: 0, nowMs: Date.now() + 60000 });
  expect(await readdir(f.staging)).toEqual([]);
  expect((await stat(file)).isFile()).toBe(true);
}, 30000);

it.each([false, true])(
  'keeps the exact %i Scene/Film track budget without an eight-track cap',
  async (film) => {
    const f = await importedScene();
    let timeline = f.timelineId;
    if (film) {
      f.insert();
      f.activate();
      timeline = f.h.root({
        kind: 'createFilmFromScenes',
        workspaceId: 'workspace',
        contentId: f.h.content.id,
        title: 'Budget Film',
        output: emptyEditorDocument().output,
      }).filmAssembly!.timelineId;
    }
    const limit = film ? 16 : 32;
    for (let n = 0; n < limit; n++) f.insert(timeline, 'music', 0n, film, true);
    const before = structuredClone(sceneDocument(f.h, timeline));
    expect(before.tracks.filter((t) => !t.archived)).toHaveLength(limit);
    expect(() => f.insert(timeline, 'music', 0n, film, true)).toThrowError(
      expect.objectContaining({ code: 'EDITOR_DOCUMENT_LIMIT' }),
    );
    expect(sceneDocument(f.h, timeline)).toEqual(before);
  },
);
it('rejects an expired import owner at the final database commit boundary', async () => {
  const f = await fixture();
  let now = Date.now();
  const files = new EditorImportFiles(
    f.staging,
    f.root,
    (p) => f.h.store.editorImports().referenced(p),
    { now: () => now, leaseMs: 60000 },
  );
  const service = new EditorImportService(
      f.h.store.editorImports(),
      files,
      f.tools,
      () => 'D:\\Application\\ffmpeg\\bin',
      {
        afterPromotion: () => {
          now += 120000;
        },
      },
    ),
    before = f.count();
  await expect(service.importMedia(f.metadata, body(bytes()))).rejects.toMatchObject({
    code: 'EDITOR_IMPORT_BUSY',
  });
  expect(f.count()).toBe(before);
});
