import {
  mkdir,
  mkdtemp,
  writeFile,
  readFile,
  readdir,
  realpath,
  rename,
  symlink,
  rm,
} from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  FfmpegToolchain,
  nodeMediaToolingFiles,
  type MediaProcessRequest,
} from '../../packages/adapters/src/media-tooling';
import { PreviewAudioCache } from '../../packages/adapters/src/preview-audio-cache';
import { editorSha256 } from '../../packages/domain/src/editor-canonical';

// File symlink creation needs an unavailable Windows privilege. Exercise its exact lstat
// rejection branch with metadata injection; directory/junction substitutions below use real NTFS.
const linkMetadata = vi.hoisted(() => ({ file: null as string | null }));
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    lstat: vi.fn(
      async (
        file: Parameters<typeof actual.lstat>[0],
        options?: Parameters<typeof actual.lstat>[1],
      ) => {
        const info = await actual.lstat(file, options);
        if (String(file) === linkMetadata.file) info.isSymbolicLink = () => true;
        return info;
      },
    ),
  };
});

const roots: string[] = [];
afterEach(async () => {
  linkMetadata.file = null;
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) {
    if (!root.startsWith(path.resolve('tmp/gate-p-recovery') + path.sep))
      throw Error('Unsafe fixture cleanup');
    await rm(root, { recursive: true, force: true });
  }
});
async function fixture() {
  await mkdir(path.resolve('tmp/gate-p-recovery'), { recursive: true });
  const root = await mkdtemp(path.resolve('tmp/gate-p-recovery/pass7-boundary-'));
  roots.push(root);
  const directory = path.join(root, 'bin'),
    managedRoot = path.join(root, 'assets'),
    inner = path.join(managedRoot, 'inner'),
    foreign = path.join(root, 'outside');
  for (const folder of [directory, inner, foreign]) await mkdir(folder, { recursive: true });
  const head = Buffer.alloc(256);
  head.write('MZ');
  head.writeUInt32LE(128, 60);
  head.write('PE\0\0', 128);
  head.writeUInt16LE(0x8664, 132);
  const binary = path.join(directory, 'ffmpeg.exe');
  for (const name of ['ffmpeg.exe', 'ffprobe.exe'])
    await writeFile(path.join(directory, name), head);
  const source = path.join(inner, 'sound.wav'),
    outside = path.join(foreign, 'sound.wav');
  await writeFile(source, 'synthetic unit source');
  await writeFile(outside, 'outside unit source');
  const files = nodeMediaToolingFiles(path.join(root, 'work'));
  let before: (() => Promise<void>) | undefined, after: (() => Promise<void>) | undefined;
  const original = files.binaryIdentity!;
  files.binaryIdentity = async (...args) => {
    const value = await original(...args);
    if (path.basename(args[0]) === 'ffprobe.exe' && before) {
      const run = before;
      before = undefined;
      await run();
    }
    return value;
  };
  const requests: MediaProcessRequest[] = [];
  const tooling = new FfmpegToolchain({
    files,
    now: () => new Date('2026-10-27T00:00:00Z'),
    runner: async (request) => {
      let stdout: string | Buffer;
      if (request.args.includes('-version'))
        stdout =
          path.basename(request.executable).replace('.exe', '') +
          ' version fixture Copyright fixture\nconfiguration: --enable-gpl\n';
      else if (request.args.includes('-encoders'))
        stdout = ' V....D libx264 encoder\n A....D aac encoder\n';
      else if (request.args.includes('-filters')) stdout = ' ... volume A->A volume\n';
      else if (request.args.includes('lavfi'))
        stdout = JSON.stringify({
          streams: [{ codec_type: 'video', time_base: '1/10', avg_frame_rate: '10/1' }],
          frames: [
            { pts: 0, key_frame: 1, media_type: 'video', stream_index: 0 },
            { pts: 1, key_frame: 1, media_type: 'video', stream_index: 0 },
          ],
          format: { start_time: '0' },
        });
      else {
        requests.push(request);
        await after?.();
        stdout = Buffer.alloc(100, 37);
      }
      return { kind: 'exited', exitCode: 0, stdout: Buffer.from(stdout), stderr: Buffer.alloc(0) };
    },
  });
  expect((await tooling.check(directory)).state).toBe('ready');
  const make = vi.spyOn(files, 'makeWorkDirectory'),
    remove = vi.spyOn(files, 'removeWorkDirectory');
  return {
    root,
    directory,
    managedRoot,
    inner,
    foreign,
    source,
    outside,
    binary,
    files,
    tooling,
    requests,
    make,
    remove,
    pre: (fn: () => Promise<void>) => {
      before = fn;
    },
    post: (fn: () => Promise<void>) => {
      after = fn;
    },
    extract: (patch: Record<string, unknown> = {}) =>
      tooling.extractPreviewAudio({
        directory,
        managedRoot,
        absoluteMediaPath: source,
        chunkIndex: 7,
        chunkDurationSec: 1,
        signal: new AbortController().signal,
        ...patch,
      }),
  };
}
describe('Pass7 preview extraction spawn-boundary security', () => {
  it('uses canonical source cwd, pipe output, automatic decoder threads, zero work directories and identity probes on both sides', async () => {
    const f = await fixture(),
      before = await readdir(f.inner),
      probes = f.tooling.identityMetrics.fastProbeCount;
    expect((await f.extract()).length).toBe(100);
    expect(f.requests).toHaveLength(1);
    const request = f.requests[0]!;
    expect(request.cwd).toBe(await realpath(f.inner));
    expect(path.relative(await realpath(f.managedRoot), request.cwd)).toBe('inner');
    expect(request.args.slice(0, 4)).toEqual(['-nostdin', '-hide_banner', '-v', 'error']);
    expect(request.args).not.toContain('-threads');
    expect(request.args.at(-1)).toBe('pipe:1');
    expect(await readdir(f.inner)).toEqual(before);
    expect(f.make).toHaveBeenCalledTimes(0);
    expect(f.remove).toHaveBeenCalledTimes(0);
    expect(f.tooling.identityMetrics.fastProbeCount - probes).toBe(2);
  });
  for (const input of [
    { chunkIndex: -1 },
    { chunkIndex: 721, chunkDurationSec: 10 },
    { chunkIndex: 7201, chunkDurationSec: 1 },
    { chunkIndex: 0.5 },
    { chunkDurationSec: 2 },
  ])
    it('rejects invalid chunk before runner ' + JSON.stringify(input), async () => {
      const f = await fixture();
      await expect(f.extract(input)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
      expect(f.requests).toHaveLength(0);
    });
  for (const kind of [
    'outside',
    'traversal',
    'file_symlink',
    'directory_junction',
    'substituted_file',
    'substituted_cwd',
  ] as const)
    it('refuses ' + kind + ' before extraction runner', async () => {
      const f = await fixture();
      let absoluteMediaPath = f.source;
      if (kind === 'outside') absoluteMediaPath = f.outside;
      if (kind === 'traversal')
        absoluteMediaPath = path.join(f.managedRoot, '..', 'outside', 'sound.wav');
      if (kind === 'file_symlink') {
        linkMetadata.file = f.source;
      }
      if (kind === 'directory_junction') {
        await rename(f.inner, f.inner + '-original');
        await symlink(f.foreign, f.inner, 'junction');
      }
      if (kind === 'substituted_file')
        f.pre(async () => {
          linkMetadata.file = f.source;
        });
      if (kind === 'substituted_cwd')
        f.pre(async () => {
          await rename(f.inner, f.inner + '-original');
          await symlink(f.foreign, f.inner, 'junction');
        });
      await expect(f.extract({ absoluteMediaPath })).rejects.toMatchObject({
        code: 'render_source_unavailable',
      });
      expect(f.requests).toHaveLength(0);
      expect(f.make).toHaveBeenCalledTimes(0);
    });
  for (const when of ['pre', 'post'] as const)
    it('fails closed on ' + when + ' binary identity mismatch', async () => {
      const f = await fixture(),
        mutate = async () => {
          const bytes = await readFile(f.binary);
          bytes[200] = 17;
          await writeFile(f.binary, bytes);
        };
      if (when === 'pre') await mutate();
      else f.post(mutate);
      await expect(f.extract()).rejects.toMatchObject({ code: 'MEDIA_TOOLING_CHANGED' });
      expect(f.requests).toHaveLength(when === 'pre' ? 0 : 1);
    });
});
describe('Pass7 preview publication TOCTOU controls', () => {
  for (const phase of ['pre-write', 'pre-rename'] as const)
    it(
      'rejects substituted target junction ' + phase + ' and removes all temporary files',
      async () => {
        const f = await fixture(),
          cache = new PreviewAudioCache(path.join(f.root, 'runtime')),
          key = editorSha256(phase);
        const boundary = cache as unknown as { checkTarget: (file: string) => Promise<void> };
        const check = boundary.checkTarget.bind(cache);
        let calls = 0;
        vi.spyOn(boundary, 'checkTarget').mockImplementation(async (file) => {
          calls++;
          if (calls === (phase === 'pre-write' ? 2 : 3)) await symlink(f.foreign, file, 'junction');
          return check(file);
        });
        await expect(
          cache.get(key, new AbortController().signal, async () => Buffer.alloc(100)),
        ).rejects.toMatchObject({ code: 'render_source_unavailable' });
        expect(calls).toBe(phase === 'pre-write' ? 2 : 3);
        expect((await readdir(cache.rootDir)).filter((n) => n.endsWith('.tmp'))).toEqual([]);
        expect(cache.metrics.diskBytes).toBe(0);
      },
    );
  it('rejects source-root directory junction substitution across pre-publication work', async () => {
    const f = await fixture(),
      cache = new PreviewAudioCache(path.join(f.root, 'runtime')),
      key = editorSha256('root');
    const boundary = cache as unknown as { checkTarget: (file: string) => Promise<void> };
    const check = boundary.checkTarget.bind(cache);
    let calls = 0;
    vi.spyOn(boundary, 'checkTarget').mockImplementation(async (file) => {
      if (++calls === 2) {
        await rename(cache.rootDir, cache.rootDir + '-original');
        await symlink(f.foreign, cache.rootDir, 'junction');
      }
      return check(file);
    });
    await expect(
      cache.get(key, new AbortController().signal, async () => Buffer.alloc(100)),
    ).rejects.toMatchObject({ code: 'render_source_unavailable' });
    expect(await readdir(f.foreign)).toEqual(['sound.wav']);
    expect((await readdir(cache.rootDir + '-original')).filter((n) => n.endsWith('.tmp'))).toEqual(
      [],
    );
  });
  it('publishes concurrently under exact reservation cap with no temporary files and preserves warm bytes', async () => {
    const f = await fixture(),
      cache = new PreviewAudioCache(path.join(f.root, 'runtime'), 400),
      signal = new AbortController().signal;
    const buffers = Array.from({ length: 4 }, (_, i) => Buffer.alloc(100, i + 1));
    const actual = await Promise.all(
      buffers.map((bytes, i) => cache.get(editorSha256(i), signal, async () => bytes)),
    );
    expect(actual).toEqual(buffers);
    expect(cache.metrics.diskBytes).toBe(400);
    expect(cache.metrics.peakActive).toBe(4);
    expect((await readdir(cache.rootDir)).filter((n) => n.endsWith('.tmp'))).toEqual([]);
    const extract = vi.fn(async () => Buffer.alloc(100, 99));
    expect(await cache.get(editorSha256(0), signal, extract)).toEqual(buffers[0]);
    expect(extract).toHaveBeenCalledTimes(0);
    await expect(
      new PreviewAudioCache(path.join(f.root, 'tiny'), 99).get(
        editorSha256('too-large'),
        signal,
        async () => Buffer.alloc(100),
      ),
    ).rejects.toMatchObject({ code: 'PREVIEW_AUDIO_CACHE_FULL' });
  });
});
