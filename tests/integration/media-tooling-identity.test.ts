import {
  mkdir,
  mkdtemp,
  writeFile,
  readFile,
  rm,
  rename,
  symlink,
  stat,
  open,
  utimes,
} from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  FfmpegToolchain,
  nodeMediaToolingFiles,
  type MediaProcessRequest,
  type BinaryFileIdentity,
} from '../../packages/adapters/src/media-tooling';
const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) {
    expect(path.dirname(root)).toBe(path.resolve('tmp'));
    await rm(root, { recursive: true, force: true });
  }
});
const capability = JSON.stringify({
  streams: [{ codec_type: 'video', time_base: '1/10', avg_frame_rate: '10/1' }],
  frames: [
    { pts: 0, key_frame: 1, media_type: 'video', stream_index: 0 },
    { pts: 1, key_frame: 1, media_type: 'video', stream_index: 0 },
  ],
  format: { start_time: '0' },
});
async function fixture() {
  await mkdir(path.resolve('tmp'), { recursive: true });
  const root = await mkdtemp(path.resolve('tmp', 'w3-identity-'));
  roots.push(root);
  const directory = path.join(root, 'bin');
  await mkdir(directory);
  const head = Buffer.alloc(256);
  head.write('MZ');
  head.writeUInt32LE(128, 60);
  head.write('PE\0\0', 128);
  head.writeUInt16LE(0x8664, 132);
  const binaries = ['ffmpeg.exe', 'ffprobe.exe'].map((name) => path.join(directory, name));
  for (const file of binaries) await writeFile(file, head);
  let now = Date.parse('2026-10-26T00:00:00Z'),
    probes = 0;
  let mutate: (() => Promise<void>) | undefined;
  let metadata: ((value: BinaryFileIdentity) => BinaryFileIdentity) | undefined;
  const files = nodeMediaToolingFiles(path.join(root, 'work'));
  const original = files.binaryIdentity!;
  files.binaryIdentity = async (...args) => {
    const value = await original(...args);
    return metadata?.(value) ?? value;
  };
  const runner = async (request: MediaProcessRequest) => {
    let stdout: string;
    if (request.args.includes('-version'))
      stdout =
        path.basename(request.executable).replace('.exe', '') +
        ' version fixture Copyright fixture\nconfiguration: --enable-gpl\n';
    else if (request.args.includes('-encoders'))
      stdout = ' V....D libx264 encoder\n A....D aac encoder\n';
    else if (request.args.includes('-filters')) stdout = ' ... volume A->A volume\n';
    else if (request.args.includes('lavfi')) stdout = capability;
    else {
      probes++;
      await mutate?.();
      stdout = await readFile(path.resolve('tests/fixtures/media-probe/cfr.json'), 'utf8');
    }
    return {
      kind: 'exited' as const,
      exitCode: 0,
      stdout: Buffer.from(stdout),
      stderr: Buffer.alloc(0),
    };
  };
  const create = () =>
    new FfmpegToolchain({
      files,
      runner,
      now: () => new Date(now),
      renderRunner: async () => {
        probes++;
        await mutate?.();
        return { kind: 'exited', exitCode: 0, diagnostic: '' };
      },
    });
  const tools = create();
  return {
    root,
    directory,
    binaries,
    files,
    tools,
    create,
    get probes() {
      return probes;
    },
    advance: (ms: number) => {
      now += ms;
    },
    mutation: (fn: () => Promise<void>) => {
      mutate = fn;
    },
    metadata: (fn: (v: BinaryFileIdentity) => BinaryFileIdentity) => {
      metadata = fn;
    },
  };
}
describe('Wave 3A D9 Windows identity and checkpoint semantics', () => {
  it('proves actual-volume identity across reads/reopens, replacement, and a fresh service instance', async () => {
    const f = await fixture();
    for (const file of f.binaries) {
      const before = await stat(file, { bigint: true });
      for (let n = 0; n < 3; n++) {
        const handle = await open(file, 'r');
        try {
          await handle.read(Buffer.alloc(32), 0, 32, 0);
          const next = await handle.stat({ bigint: true });
          for (const key of ['dev', 'ino', 'mtimeNs', 'ctimeNs'] as const)
            expect(next[key]).toBe(before[key]);
        } finally {
          await handle.close();
        }
      }
      expect(before.dev).not.toBe(0n);
      expect(before.ino).not.toBe(0n);
    }
    expect((await f.tools.check(f.directory)).state).toBe('ready');
    const fresh = f.create();
    expect(fresh.identityMetrics.fullHashCount).toBe(0);
    expect(fresh.cached(f.directory)).toBeNull();
    await fresh.check(f.directory);
    expect(fresh.identityMetrics.fullHashCount).toBe(1);
    const before = await stat(f.binaries[0]!, { bigint: true });
    const replacement = path.join(f.root, 'replacement.exe');
    await writeFile(replacement, await readFile(f.binaries[0]!));
    await rename(replacement, f.binaries[0]!);
    expect((await stat(f.binaries[0]!, { bigint: true })).ino).not.toBe(before.ino);
    // Same bytes with a new identity refresh safely, then continue.
    await expect(f.tools.probe(f.directory, 'fixture.mp4')).resolves.toMatchObject({
      status: 'supported',
    });
    expect(f.tools.identityMetrics.invalidationCount).toBe(1);
  });
  it('hashes once before spawn 65 and 129, counts checkpoint spawns once, and continues the same identity', async () => {
    const f = await fixture();
    await f.tools.check(f.directory);
    const pinned = await f.tools.verify(f.directory);
    const initial = f.tools.identityMetrics.fullHashCount;
    for (let spawn = 1; spawn <= 130; spawn++) {
      await f.tools.probe(f.directory, 'fixture.mp4');
      expect(f.tools.identityMetrics.fullHashCount - initial).toBe(
        spawn >= 129 ? 2 : spawn >= 65 ? 1 : 0,
      );
      expect(f.tools.cached(f.directory)?.identity).toEqual(pinned);
    }
    expect(f.probes).toBe(130);
    expect(f.tools.identityMetrics.fallbackCount).toBe(0);
    const before = f.tools.identityMetrics.fullHashCount;
    f.advance(600001);
    await f.tools.probe(f.directory, 'fixture.mp4');
    expect(f.tools.identityMetrics.fullHashCount - before).toBe(1);
    expect(f.tools.identityMetrics.bytesHashed).toBe(f.tools.identityMetrics.fullHashCount * 512);
  });
  for (const change of ['replace', 'in_place', 'directory_junction'] as const)
    it('refuses changed/untrusted binaries before spawn: ' + change, async () => {
      const f = await fixture();
      await f.tools.check(f.directory);
      const before = f.probes;
      if (change === 'replace') {
        const next = path.join(f.root, 'next.exe');
        await writeFile(next, Buffer.alloc(256, 7));
        await rename(next, f.binaries[0]!);
      }
      if (change === 'in_place') {
        const original = await stat(f.binaries[0]!);
        const bytes = await readFile(f.binaries[0]!);
        bytes[255] = 8;
        await writeFile(f.binaries[0]!, bytes);
        await utimes(f.binaries[0]!, original.atime, original.mtime);
      }
      if (change === 'directory_junction') {
        const old = path.join(f.root, 'real-bin');
        await rename(f.directory, old);
        await symlink(old, f.directory, 'junction');
      }
      await expect(f.tools.probe(f.directory, 'fixture.mp4')).rejects.toMatchObject({
        code: 'MEDIA_TOOLING_CHANGED',
      });
      expect(f.probes).toBe(before);
      expect(f.tools.cached(f.directory)?.reason).toBe('identity_changed');
    });
  it('checks after exit before returning the process result', async () => {
    const f = await fixture();
    await f.tools.check(f.directory);
    f.mutation(async () => {
      const bytes = await readFile(f.binaries[1]!);
      bytes[255] = 9;
      await writeFile(f.binaries[1]!, bytes);
    });
    await expect(f.tools.probe(f.directory, 'fixture.mp4')).rejects.toMatchObject({
      code: 'MEDIA_TOOLING_CHANGED',
    });
    expect(f.probes).toBe(1);
    expect(f.tools.cached(f.directory)?.identity).toBeNull();
  });
  for (const mode of ['zero_dev', 'zero_ino', 'unstable'] as const)
    it('uses full-hash fallback without refusing supported media: ' + mode, async () => {
      const f = await fixture();
      let serial = 0;
      f.metadata((v) => ({
        ...v,
        ...(mode === 'zero_dev'
          ? { dev: 0n }
          : mode === 'zero_ino'
            ? { ino: 0n }
            : { ctimeNs: BigInt(++serial) }),
      }));
      expect((await f.tools.check(f.directory)).state).toBe('ready');
      const before = f.tools.identityMetrics.fullHashCount;
      await expect(f.tools.probe(f.directory, 'fixture.mp4')).resolves.toMatchObject({
        status: 'supported',
      });
      expect(f.tools.identityMetrics.fullHashCount - before).toBe(2);
      expect(f.tools.identityMetrics.fallbackCount).toBeGreaterThan(0);
    });
  it('render rejects identity substitution after a fresh readiness check and maps the named failure', async () => {
    const f = await fixture();
    const old = (await f.tools.check(f.directory)).identity!;
    const bytes = await readFile(f.binaries[0]!);
    bytes[255] = 8;
    await writeFile(f.binaries[0]!, bytes);
    expect((await f.tools.check(f.directory)).state).toBe('ready');
    const before = f.probes;
    await expect(
      f.tools.render({
        directory: f.directory,
        inputs: [],
        arguments: [],
        cwd: f.root,
        output: path.join(f.root, 'output.mp4'),
        signal: new AbortController().signal,
        timeoutMs: 10000,
        progress: () => undefined,
        binaryDigests: { ffmpeg: old.ffmpeg.sha256, ffprobe: old.ffprobe.sha256 },
      }),
    ).rejects.toMatchObject({ code: 'render_toolchain_changed' });
    expect(f.probes).toBe(before);
  });
  it('post-exit render identity failure never returns success to QC', async () => {
    const f = await fixture();
    const old = (await f.tools.check(f.directory)).identity!;
    f.mutation(async () => {
      const bytes = await readFile(f.binaries[1]!);
      bytes[255] = 9;
      await writeFile(f.binaries[1]!, bytes);
    });
    await expect(
      f.tools.render({
        directory: f.directory,
        inputs: [],
        arguments: [],
        cwd: f.root,
        output: path.join(f.root, 'output.mp4'),
        signal: new AbortController().signal,
        timeoutMs: 10000,
        progress: () => undefined,
        binaryDigests: { ffmpeg: old.ffmpeg.sha256, ffprobe: old.ffprobe.sha256 },
      }),
    ).rejects.toMatchObject({ code: 'render_toolchain_changed' });
    expect(f.probes).toBe(1);
  });
  it('reports a late loss of stable metadata as fallback while the unchanged binaries remain usable', async () => {
    const f = await fixture();
    await f.tools.check(f.directory);
    expect(f.tools.cached(f.directory)?.identityVerification).toBe('metadata');
    f.metadata((value) => ({ ...value, dev: 0n }));
    await expect(f.tools.probe(f.directory, 'fixture.mp4')).resolves.toMatchObject({
      status: 'supported',
    });
    expect(f.tools.cached(f.directory)?.identityVerification).toBe('full_hash_fallback');
  });
  const configured = process.env.ECHOO_FFMPEG_BIN;
  it.skipIf(!configured)('reads the configured FFmpeg volume without writing to it', async () => {
    const f = await fixture(),
      files = nodeMediaToolingFiles(path.join(f.root, 'work'));
    for (const name of ['ffmpeg.exe', 'ffprobe.exe']) {
      const target = path.join(configured!, name),
        before = await files.binaryIdentity!(target, configured!);
      for (let n = 0; n < 3; n++) {
        const handle = await open(target, 'r');
        try {
          await handle.read(Buffer.alloc(32), 0, 32, 0);
        } finally {
          await handle.close();
        }
        expect(await files.binaryIdentity!(target, configured!)).toEqual(before);
      }
      expect(before.dev).not.toBe(0n);
      expect(before.ino).not.toBe(0n);
    }
  });
});
