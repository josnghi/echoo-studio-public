import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { startStudio } from '../../apps/control-plane/src/studio';
import { mediaToolingScratchRoot } from '../../apps/control-plane/src/runtime';
import {
  FFMPEG_EXECUTABLE,
  FFPROBE_EXECUTABLE,
  FfmpegToolchain,
  MEDIA_TOOL_ARGUMENTS,
  nodeMediaToolingFiles,
  type MediaProcessRequest,
  type MediaProcessResult,
} from '../../packages/adapters/src/media-tooling';
import {
  ECHOO_DATA_MARKER,
  completeEchooStorageMigration,
  prepareEchooDataRoot,
  resolveEchooRoots,
  type EchooBootstrapError,
} from '../../packages/loopback-transport/src/bootstrap/index';
import type { RunningLoopbackServer } from '../../packages/loopback-transport/src/server/index';
import { SqliteStore } from '../../packages/persistence/src/index';
import { rawLoopbackRequest } from '../helpers/studio';
import { studioDataDirectories } from '../helpers/studio-data-root';

/**
 * Hotfix DATA-ROOT-01. Slice 2a left `<data root>/media-tooling` behind after any FFmpeg use, and
 * the strict bootstrap then refused every restart. Scratch now lives under the private runtime root;
 * a leftover is accepted only as a plain directory whose contents are never read or touched.
 */
const modulePath = path.resolve('apps', 'control-plane', 'src', 'runtime.ts');
const RECOGNIZED = new Set([
  ECHOO_DATA_MARKER,
  'echoo-studio.sqlite',
  'echoo-studio.sqlite-wal',
  'echoo-studio.sqlite-shm',
  ...studioDataDirectories,
]);
const dirs: string[] = [];
const servers: RunningLoopbackServer[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) await server.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function temporary(prefix = 'echoo-data-root-01-') {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}
function expectCode(operation: () => void, code: string) {
  let caught: unknown;
  try {
    operation();
  } catch (error) {
    caught = error;
  }
  expect(caught).toMatchObject({ code } satisfies Partial<EchooBootstrapError>);
}
/** A repository-default-style root: same strict rules as `.echoo-data`, all paths injected. */
function defaultStyleRoots(base: string) {
  return resolveEchooRoots({
    modulePath,
    environment: {},
    stateRoot: path.join(base, 'data'),
    stateRootSource: 'repository-default',
    runtimeRoot: path.join(base, 'runtime'),
    legacyRoot: path.join(base, 'legacy'),
  });
}
function markedRoot() {
  const roots = defaultStyleRoots(temporary());
  prepareEchooDataRoot(roots, undefined, () => undefined);
  return roots;
}

describe('hotfix DATA-ROOT-01: media scratch never blocks a restart', () => {
  it('recognizes private import staging across restart, while refusing files, links and foreign siblings', () => {
    const roots = markedRoot();
    const staging = path.join(roots.stateRoot, 'staging');
    mkdirSync(staging);
    writeFileSync(path.join(staging, 'keep.txt'), 'untouched');
    expect(() => prepareEchooDataRoot(roots, undefined, () => undefined)).not.toThrow();
    expect(readFileSync(path.join(staging, 'keep.txt'), 'utf8')).toBe('untouched');
    writeFileSync(path.join(roots.stateRoot, 'foreign.txt'), 'foreign');
    expectCode(() => prepareEchooDataRoot(roots), 'ECHOO_ROOT_UNKNOWN_CONTENT');
    const file = markedRoot();
    writeFileSync(path.join(file.stateRoot, 'staging'), 'not a directory');
    expectCode(() => prepareEchooDataRoot(file), 'ECHOO_ROOT_UNKNOWN_CONTENT');
    const linked = markedRoot(),
      outside = temporary('echoo-import-staging-outside-');
    writeFileSync(path.join(outside, 'keep.txt'), 'outside');
    symlinkSync(outside, path.join(linked.stateRoot, 'staging'), 'junction');
    expectCode(() => prepareEchooDataRoot(linked), 'ECHOO_ROOT_UNKNOWN_CONTENT');
    expect(readFileSync(path.join(outside, 'keep.txt'), 'utf8')).toBe('outside');
  });
  it('restarts on the real bootstrap after a real media-tooling work cycle', async () => {
    const base = temporary();
    const roots = defaultStyleRoots(base);
    const webRoot = path.join(base, 'web');
    mkdirSync(webRoot);
    writeFileSync(path.join(webRoot, 'index.html'), '<!doctype html><title>t</title>');
    // Real Windows executables standing in for the pair: the real file layer hashes them and reads
    // their PE headers; the real spawn runner starts them, and they fail `-version` harmlessly.
    const bin = path.join(base, 'bin');
    mkdirSync(bin);
    const stand = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'whoami.exe');
    copyFileSync(stand, path.join(bin, FFMPEG_EXECUTABLE));
    copyFileSync(stand, path.join(bin, FFPROBE_EXECUTABLE));
    const start = async () => {
      const server = await startStudio({
        stateRoot: roots.stateRoot,
        stateRootSource: 'repository-default',
        runtimeRoot: roots.runtimeRoot,
        legacyRoot: roots.legacyRoot,
        webRoot,
        port: 0,
        worker: { pollMilliseconds: 5, leaseMilliseconds: 1_000 },
        adapter: { stepDelayMilliseconds: 1 },
      });
      servers.push(server);
      return server;
    };
    const server = await start();
    const session = await rawLoopbackRequest(server, { path: '/__echoo/ui/session' });
    const headers = {
      Cookie: session.headers['set-cookie']![0]!.split(';', 1)[0]!,
      Origin: `http://127.0.0.1:${String(server.port)}`,
      'X-Echoo-CSRF': (JSON.parse(session.body) as { csrfToken: string }).csrfToken,
    };
    const local = async (route: string, input: unknown) =>
      JSON.parse(
        (
          await rawLoopbackRequest(server, {
            path: `/__echoo/local/v1/${route}`,
            method: 'POST',
            headers,
            body: JSON.stringify(input),
          })
        ).body,
      ) as { ok: boolean; data: { state?: string; reason?: string } };
    expect(
      (
        await local('system-settings/media-tooling-set', {
          ffmpegBinDirectory: bin,
          expectedRevision: 1,
        })
      ).ok,
    ).toBe(true);
    // "Kiểm tra": hashes, PE headers, then one private run directory for the version checks.
    const checked = await local('media/check', {});
    expect(checked.data).toMatchObject({ state: 'unsupported_build', reason: 'tool_failed' });
    await servers.pop()!.close();
    // The defect: this second start refused with ECHOO_ROOT_UNKNOWN_CONTENT.
    expect(() => prepareEchooDataRoot(roots, undefined, () => undefined)).not.toThrow();
    const scratch = mediaToolingScratchRoot(roots.stateRoot, roots.runtimeRoot);
    expect(scratch).toBe(path.join(roots.runtimeRoot, 'media-tooling'));
    expect(existsSync(scratch)).toBe(true);
    expect(readdirSync(scratch)).toEqual([]);
    expect(readdirSync(roots.stateRoot).every((entry) => RECOGNIZED.has(entry))).toBe(true);
    expect(existsSync(path.join(roots.stateRoot, 'media-tooling'))).toBe(false);
    const again = await start();
    expect(again.port).toBeGreaterThan(0);
  });

  it('removes every real run directory after success, timeout, kill, spawn failure and a throw', async () => {
    const base = temporary();
    const bin = path.join(base, 'bin');
    mkdirSync(bin);
    const head = Buffer.alloc(0x100);
    head.write('MZ', 0, 'latin1');
    head.writeUInt32LE(0x80, 0x3c);
    head.write('PE\0\0', 0x80, 'latin1');
    head.writeUInt16LE(0x8664, 0x84);
    writeFileSync(path.join(bin, FFMPEG_EXECUTABLE), head);
    writeFileSync(path.join(bin, FFPROBE_EXECUTABLE), head);
    const scratch = mediaToolingScratchRoot(path.join(base, 'data'), path.join(base, 'runtime'));
    const media = path.join(base, 'take.mp4');
    writeFileSync(media, 'synthetic');
    const config = 'configuration: --enable-gpl --enable-version3';
    const ok = (stdout: string): MediaProcessResult => ({
      kind: 'exited',
      exitCode: 0,
      stdout: Buffer.from(stdout),
      stderr: Buffer.alloc(0),
    });
    const cfr = readFileSync(
      path.join(__dirname, '..', 'fixtures', 'media-probe', 'cfr.json'),
      'utf8',
    );
    let probeOutcome: () => MediaProcessResult = () => ok(cfr);
    const cwds: string[] = [];
    const runner = async (request: MediaProcessRequest): Promise<MediaProcessResult> => {
      cwds.push(request.cwd);
      // Each run happens inside a real, existing private directory under the scratch root.
      expect(path.dirname(request.cwd)).toBe(scratch);
      expect(path.basename(request.cwd)).toMatch(/^run-/u);
      expect(existsSync(request.cwd)).toBe(true);
      const args = request.args.join(' ');
      const name = path.basename(request.executable) === FFMPEG_EXECUTABLE ? 'ffmpeg' : 'ffprobe';
      if (args === MEDIA_TOOL_ARGUMENTS.version.join(' '))
        return ok(`${name} version 2026-10-15-git-test Copyright\n${config}\n`);
      if (args === MEDIA_TOOL_ARGUMENTS.capability.join(' '))
        return ok(
          JSON.stringify({
            frames: [
              { media_type: 'video', stream_index: 0, key_frame: 1, pts: 0, duration: 1 },
              { media_type: 'video', stream_index: 0, key_frame: 1, pts: 1, duration: 1 },
            ],
            streams: [
              {
                index: 0,
                codec_name: 'wrapped_avframe',
                codec_type: 'video',
                r_frame_rate: '10/1',
                avg_frame_rate: '10/1',
                time_base: '1/10',
                start_pts: 0,
              },
            ],
            format: { start_time: '0.000000' },
          }),
        );
      if (
        args === MEDIA_TOOL_ARGUMENTS.encoders.join(' ') ||
        args === MEDIA_TOOL_ARGUMENTS.filters.join(' ')
      )
        return ok('');
      return probeOutcome();
    };
    const toolchain = new FfmpegToolchain({
      runner,
      files: nodeMediaToolingFiles(scratch),
      now: () => new Date('2026-10-18T00:00:00.000Z'),
    });
    expect((await toolchain.check(bin)).state).toBe('ready');
    const empty = () => expect(readdirSync(scratch)).toEqual([]);
    empty();
    expect((await toolchain.probe(bin, media)).status).toBe('supported');
    empty();
    for (const outcome of [
      { kind: 'timeout', stderr: Buffer.alloc(0) },
      { kind: 'output_limit', stderr: Buffer.alloc(0) },
      { kind: 'spawn_failed', stderr: Buffer.alloc(0) },
    ] as MediaProcessResult[]) {
      probeOutcome = () => outcome;
      expect((await toolchain.probe(bin, media)).status).toBe('unsupported');
      empty();
    }
    probeOutcome = () => {
      throw new Error('runner crashed');
    };
    await expect(toolchain.probe(bin, media)).rejects.toThrow('runner crashed');
    empty();
    expect(cwds.length).toBeGreaterThan(5);
  });

  it('starts with a leftover media-tooling directory and never touches its contents', () => {
    for (const stale of [false, true]) {
      const roots = markedRoot();
      const leftover = path.join(roots.stateRoot, 'media-tooling');
      mkdirSync(leftover);
      if (stale) {
        mkdirSync(path.join(leftover, 'run-AbC123'));
        writeFileSync(path.join(leftover, 'run-AbC123', 'note.txt'), 'kept');
      }
      expect(() => prepareEchooDataRoot(roots, undefined, () => undefined)).not.toThrow();
      expect(readdirSync(leftover)).toEqual(stale ? ['run-AbC123'] : []);
      if (stale)
        expect(readFileSync(path.join(leftover, 'run-AbC123', 'note.txt'), 'utf8')).toBe('kept');
    }
  });

  it('stays strict: another unknown entry, a media-tooling file or a link is refused', () => {
    const unknown = markedRoot();
    mkdirSync(path.join(unknown.stateRoot, 'media-tooling'));
    writeFileSync(path.join(unknown.stateRoot, 'foreign.txt'), 'foreign');
    expectCode(() => prepareEchooDataRoot(unknown), 'ECHOO_ROOT_UNKNOWN_CONTENT');

    const file = markedRoot();
    writeFileSync(path.join(file.stateRoot, 'media-tooling'), 'not a directory');
    expectCode(() => prepareEchooDataRoot(file), 'ECHOO_ROOT_UNKNOWN_CONTENT');

    const linked = markedRoot();
    const elsewhere = temporary('echoo-data-root-01-target-');
    writeFileSync(path.join(elsewhere, 'secret.txt'), 'outside');
    symlinkSync(elsewhere, path.join(linked.stateRoot, 'media-tooling'), 'junction');
    expectCode(() => prepareEchooDataRoot(linked), 'ECHOO_ROOT_UNKNOWN_CONTENT');
    // Never followed, never deleted.
    expect(readFileSync(path.join(elsewhere, 'secret.txt'), 'utf8')).toBe('outside');
  });

  it('keeps adoption and the migration destination check consistent with the leftover', () => {
    const base = temporary();
    const adopted = path.join(base, 'adopted');
    mkdirSync(adopted);
    new SqliteStore(path.join(adopted, 'echoo-studio.sqlite')).close();
    mkdirSync(path.join(adopted, 'media-tooling'));
    const roots = resolveEchooRoots({
      modulePath,
      environment: {},
      stateRoot: adopted,
      stateRootSource: 'environment',
      runtimeRoot: path.join(base, 'runtime'),
      legacyRoot: path.join(base, 'legacy'),
    });
    prepareEchooDataRoot(roots, undefined, () => undefined);
    expect(existsSync(path.join(adopted, ECHOO_DATA_MARKER))).toBe(true);

    const completion = {
      legacySourcePath: path.join(base, 'legacy'),
      completedAt: '2026-10-18T00:00:00.000Z',
      databaseLogicalDigest: 'a'.repeat(64),
      assets: { files: 0, bytes: 0, aggregateDigest: 'b'.repeat(64) },
      legacyDatabaseFingerprint: {
        'echoo-studio.sqlite': null,
        'echoo-studio.sqlite-wal': null,
        'echoo-studio.sqlite-shm': null,
      },
    };
    const probe = { verify: () => undefined };
    const destination = (scratch: 'directory' | 'file') => {
      const root = path.join(base, `destination-${scratch}`);
      mkdirSync(root);
      new SqliteStore(path.join(root, 'echoo-studio.sqlite')).close();
      if (scratch === 'directory') mkdirSync(path.join(root, 'media-tooling'));
      else writeFileSync(path.join(root, 'media-tooling'), 'file');
      return root;
    };
    const good = destination('directory');
    completeEchooStorageMigration(good, completion, probe);
    expect(existsSync(path.join(good, ECHOO_DATA_MARKER))).toBe(true);
    expectCode(
      () => completeEchooStorageMigration(destination('file'), completion, probe),
      'ECHOO_MIGRATION_DESTINATION_INVALID',
    );
  });
});
