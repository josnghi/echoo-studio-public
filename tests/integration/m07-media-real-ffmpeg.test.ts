import { spawn, spawnSync } from 'node:child_process';
import {
  appendFileSync,
  copyFileSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  FFMPEG_EXECUTABLE,
  FfmpegToolchain,
  createSpawnRunner,
  nodeMediaToolingFiles,
} from '../../packages/adapters/src/media-tooling';
import { SystemSettingsService } from '../../apps/control-plane/src/system-settings';
import { StudioMediaService } from '../../packages/application/src/media-tooling';
import { ManagedAssetStore } from '../../packages/asset-store/src/index';
import { commandFixture, seedEditorTake } from '../helpers/editor-commands';

/**
 * M07 2a against a user-installed ffmpeg/ffprobe pair. Gated on ECHOO_FFMPEG_DIR: without it every
 * case is SKIPPED (never PASS). Media is generated at test time from lavfi into a temporary
 * directory and deleted afterwards; nothing is downloaded and no media is committed.
 */
const directory = process.env.ECHOO_FFMPEG_DIR;
const SKIP_REASON = 'ECHOO_FFMPEG_DIR is not set: no user-installed ffmpeg/ffprobe pair';
if (!directory) console.info(`M07_REAL_FFMPEG SKIPPED: ${SKIP_REASON}`);

const work = mkdtempSync(path.join(tmpdir(), 'echoo-real-ffmpeg-'));
afterAll(() => rmSync(work, { recursive: true, force: true }));

/** Fixed argument arrays, shell:false, hidden window: the same rules as the adapter. */
function generate(name: string, args: string[]): string {
  const output = path.join(work, name);
  const result = spawnSync(
    path.join(directory as string, FFMPEG_EXECUTABLE),
    ['-hide_banner', '-v', 'error', '-y', ...args, output],
    { shell: false, windowsHide: true, timeout: 120_000 },
  );
  if (result.status !== 0) throw new Error(`generation failed: ${name}`);
  return output;
}
const lavfiVideo = ['-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=30'];
const lavfiAudio = ['-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000'];
const h264 = ['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '15'];

describe.skipIf(!directory)('M07 2a real ffprobe (user-installed pair)', () => {
  const toolchain = new FfmpegToolchain({
    runner: createSpawnRunner(),
    files: nodeMediaToolingFiles(path.join(work, 'tooling')),
    now: () => new Date(),
  });

  it('is ready and records version, build and hashes', async () => {
    const readiness = await toolchain.check(directory as string);
    expect(readiness.state).toBe('ready');
    const identity = readiness.identity!;
    expect(identity.ffmpeg.version).toBe(identity.ffprobe.version);
    const record = {
      ffmpegVersion: identity.ffmpeg.version,
      ffprobeVersion: identity.ffprobe.version,
      architecture: identity.ffprobe.architecture,
      licence: identity.licence,
      ffmpegSha256: identity.ffmpeg.sha256,
      ffprobeSha256: identity.ffprobe.sha256,
      toolDigest: identity.toolDigest,
      encoders: identity.encoders.length,
      filters: identity.filters.length,
      buildConfiguration: identity.buildConfiguration,
    };
    console.info('M07_REAL_FFMPEG', JSON.stringify(record));
    if (process.env.ECHOO_FFMPEG_REPORT)
      writeFileSync(process.env.ECHOO_FFMPEG_REPORT, JSON.stringify(record, null, 2));
  });

  it('probes CFR 30/1 with AAC exactly', async () => {
    const file = generate('cfr.mp4', [
      ...lavfiVideo,
      ...lavfiAudio,
      '-t',
      '2',
      ...h264,
      '-c:a',
      'aac',
      '-shortest',
    ]);
    const run = await toolchain.probe(directory as string, file);
    expect(run.status).toBe('supported');
    const [video, audio] = run.probe!.streams;
    expect(video).toMatchObject({
      kind: 'video',
      originPTS: '0',
      endPTS: '30720',
      timebase: { num: 1, den: 15360 },
      fps: { num: 30, den: 1 },
    });
    expect(video?.framePTS).toEqual(Array.from({ length: 60 }, (_, i) => String(i * 512)));
    expect(video?.keyframePTS).toEqual(['0', '7680', '15360', '23040']);
    expect(audio).toMatchObject({
      kind: 'audio',
      originPTS: '0',
      endPTS: '96000',
      timebase: { num: 1, den: 48000 },
    });
    expect(run.probe!.containerDuration).toBe('2000000');
  });

  it('probes a negative start (-output_ts_offset -0.5) as the presented edit-list timeline', async () => {
    const file = generate('negative.mp4', [
      ...lavfiVideo,
      ...lavfiAudio,
      '-t',
      '2',
      ...h264,
      '-c:a',
      'aac',
      '-shortest',
      '-output_ts_offset',
      '-0.5',
    ]);
    const run = await toolchain.probe(directory as string, file);
    expect(run.status).toBe('supported');
    const [video, audio] = run.probe!.streams;
    expect(video).toMatchObject({ originPTS: '0', endPTS: '23040' });
    expect(video?.framePTS).toHaveLength(45);
    expect(audio).toMatchObject({ originPTS: '0', endPTS: '72000' });
    expect(run.probe!.containerDuration).toBe('1500000');
  });

  it('probes a non-zero origin (no edit list) and normalizes it into originPTS', async () => {
    const file = generate('nonzero.mp4', [
      ...lavfiVideo,
      ...lavfiAudio,
      '-t',
      '2',
      ...h264,
      '-c:a',
      'aac',
      '-shortest',
      '-use_editlist',
      '0',
    ]);
    const run = await toolchain.probe(directory as string, file);
    expect(run.status).toBe('supported');
    const [video] = run.probe!.streams;
    expect(video).toMatchObject({ originPTS: '1024', endPTS: '30720' });
    expect(video?.framePTS[0]).toBe('0');
    expect(video?.framePTS).toHaveLength(60);
  });

  it('refuses VFR (setpts jitter) as unsupported with no bounds', async () => {
    const file = generate('vfr.mp4', [
      ...lavfiVideo,
      '-t',
      '2',
      '-vf',
      "setpts='(N+if(gte(N,30),N-30,0))/30/TB'",
      '-fps_mode',
      'vfr',
      ...h264,
    ]);
    const run = await toolchain.probe(directory as string, file);
    expect(run).toMatchObject({ status: 'unsupported', reason: 'vfr' });
    expect(run.probe!.streams.every((s) => s.endPTS === null && s.framePTS.length === 0)).toBe(
      true,
    );
  });

  it('refuses a replaced real ffprobe before spawn or any registration write, then rechecks honestly', async () => {
    const pair = mkdtempSync(path.join(work, 'pair-'));
    for (const executable of ['ffmpeg.exe', 'ffprobe.exe'])
      copyFileSync(path.join(directory!, executable), path.join(pair, executable));
    const f = await applicationFixture();
    try {
      f.settings.setMediaTooling({ ffmpegBinDirectory: pair, expectedRevision: 1 });
      expect(await f.media.check()).toMatchObject({ state: 'ready' }); // "Kiểm tra"
      const originalHash = f.tooling.cached(pair)!.identity!.ffprobe.sha256;
      expect(await f.media.registerGeneratedSource(f.request('first'), 'corr')).toMatchObject({
        created: 'source',
        status: 'supported',
      });
      expect(f.spawns.some((s) => s.args.some((a) => a.startsWith('file:')))).toBe(true);
      // Only a private copy changes. Appending a byte preserves a working executable, so the
      // explicit next check must report ready with a NEW identity rather than a cached hash.
      const replacement = path.join(pair, 'replacement.exe');
      copyFileSync(path.join(directory!, 'ffprobe.exe'), replacement);
      appendFileSync(replacement, Buffer.from([0]));
      renameSync(path.join(pair, 'ffprobe.exe'), path.join(pair, 'retired.exe'));
      renameSync(replacement, path.join(pair, 'ffprobe.exe'));
      const before = f.h.snapshot();
      const spawned = f.spawns.length;
      await expect(
        f.media.registerGeneratedSource(f.request('second'), 'corr'),
      ).rejects.toMatchObject({
        code: 'MEDIA_TOOLING_CHANGED',
      });
      expect(f.h.snapshot()).toEqual(before);
      expect(
        f.h.db.prepare('SELECT id FROM studio_editor_sources WHERE id=?').all('source_second'),
      ).toEqual([]);
      expect(f.spawns).toHaveLength(spawned); // In particular, the replaced executable never ran.
      expect(await f.media.status()).toMatchObject({
        state: 'unsupported_build',
        reason: 'identity_changed',
      });
      expect(await f.media.check()).toMatchObject({ state: 'ready', reason: null });
      expect(f.tooling.cached(pair)!.identity!.ffprobe.sha256).not.toBe(originalHash);
      expect(f.spawns.length).toBeGreaterThan(spawned);
      console.info(
        'M07_REAL_CHANGED',
        JSON.stringify({ refusedWrites: 0, refusedSpawns: 0, rechecked: 'ready_with_new_hash' }),
      );
    } finally {
      f.h.close();
    }
  }, 120_000);

  it('ignores an explicitly resolvable PATH pair when the persisted setting is NULL, spawning nothing', async () => {
    const previous = process.env.PATH;
    const f = await applicationFixture();
    try {
      process.env.PATH = `${directory!}${path.delimiter}${previous ?? ''}`;
      const where = spawnSync('where.exe', ['ffprobe'], {
        shell: false,
        windowsHide: true,
        encoding: 'utf8',
      });
      expect(where.status).toBe(0);
      expect(where.stdout.split(/\r?\n/u).map((p) => path.normalize(p).toLowerCase())).toContain(
        path.join(directory!, 'ffprobe.exe').toLowerCase(),
      );
      expect(f.settings.read().ffmpegBinDirectory).toBeNull();
      expect(await f.media.status()).toMatchObject({
        state: 'not_configured',
        reason: 'not_configured',
      });
      expect(await f.media.check()).toMatchObject({
        state: 'not_configured',
        reason: 'not_configured',
      });
      // The UI's existing MediaSource.test.tsx renders this exact state as "Chưa cấu hình FFmpeg".
      expect(await f.media.sourceInfo({ assetId: 'take_first' })).toMatchObject({
        tooling: { state: 'not_configured' },
        probe: null,
      });
      const before = f.h.snapshot();
      await expect(
        f.media.registerGeneratedSource(f.request('first'), 'corr'),
      ).rejects.toMatchObject({
        code: 'MEDIA_TOOLING_NOT_CONFIGURED',
      });
      expect(f.h.snapshot()).toEqual(before);
      expect(f.spawns).toEqual([]);
      // Positive control: the same service and asset work once the real setting is saved.
      f.settings.setMediaTooling({ ffmpegBinDirectory: directory!, expectedRevision: 1 });
      expect(await f.media.check()).toMatchObject({ state: 'ready' });
      expect(await f.media.registerGeneratedSource(f.request('first'), 'corr')).toMatchObject({
        created: 'source',
        status: 'supported',
      });
      expect(f.spawns.length).toBeGreaterThan(0);
      console.info(
        'M07_REAL_PATH',
        JSON.stringify({ whereResolved: true, unconfiguredSpawns: 0, refusedWrites: 0 }),
      );
    } finally {
      if (previous === undefined) delete process.env.PATH;
      else process.env.PATH = previous;
      f.h.close();
    }
  }, 120_000);
});

// Do not manufacture a skipped sentinel case on machines where all real cases ran.
if (!directory)
  describe('M07 2a real ffprobe — not available', () => {
    it.skip(SKIP_REASON, () => undefined);
  });

async function applicationFixture() {
  const h = await commandFixture();
  h.reopen({ editorFixturesForTesting: false });
  try {
    const assets = new ManagedAssetStore(path.join(h.dir, 'assets'));
    const file = generate(`application-${path.basename(h.dir)}.mp4`, [
      ...lavfiVideo,
      '-t',
      '1',
      ...h264,
    ]);
    const stored = await assets.putMediaBytes(
      readFileSync(file),
      'video/mp4',
      '2026-10-17T00:00:00.000Z',
    );
    for (const key of ['first', 'second']) {
      seedEditorTake(h, key);
      h.run(
        'UPDATE assets SET sha256=?,size_bytes=?,internal_relative_path=? WHERE id=?',
        stored.sha256,
        stored.sizeBytes,
        stored.internalRelativePath,
        `take_${key}`,
      );
    }
    const spawns: Array<{ executable: string; args: readonly string[] }> = [];
    const tooling = new FfmpegToolchain({
      runner: createSpawnRunner({
        spawnImpl: (executable, args, options) => {
          spawns.push({ executable, args });
          return spawn(executable, [...args], options);
        },
      }),
      files: nodeMediaToolingFiles(path.join(h.dir, 'tooling')),
      now: () => new Date('2026-10-17T00:00:00.000Z'),
    });
    const settings = new SystemSettingsService(h.store, {} as never, {} as never);
    const media = new StudioMediaService(
      { ffmpegBinDirectory: () => settings.read().ffmpegBinDirectory ?? null },
      tooling,
      h.store,
      assets,
      h.store,
    );
    return {
      h,
      spawns,
      tooling,
      settings,
      media,
      request: (key: string) => ({
        schemaVersion: 1,
        commandId: `register_${key}`,
        id: `source_${key}`,
        expectedRevision: 0,
        actorKind: 'person',
        workspaceId: 'workspace',
        ownerId: 'owner',
        assetId: `take_${key}`,
      }),
    };
  } catch (error) {
    h.close();
    throw error;
  }
}
