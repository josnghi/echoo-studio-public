import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, open, rename, stat } from 'node:fs/promises';
import * as http from 'node:http';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { describe, expect, it } from 'vitest';
import ts from 'typescript';
import { commandFixture, seedEditorTake } from '../helpers/editor-commands';
import type { MediaServerStats } from '../helpers/m07-media-server';

const directory = process.env.ECHOO_FFMPEG_DIR;
const SIZE = 200 * 1024 * 1024;
const MEMORY_LIMIT = 32 * 1024 * 1024;

/** Fixed-seed PRNG, shared by padding and seek positions; no randomised test outcomes. */
function generator(seed: number) {
  let value = seed >>> 0;
  return () => (value = (Math.imul(value, 1664525) + 1013904223) >>> 0);
}

async function paddedMedia(file: string) {
  const encoded = spawnSync(
    path.join(directory!, 'ffmpeg.exe'),
    [
      '-hide_banner',
      '-v',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc=size=160x120:rate=30',
      '-t',
      '1',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-movflags',
      '+faststart',
      file,
    ],
    { shell: false, windowsHide: true, timeout: 120_000 },
  );
  expect(encoded.status).toBe(0);
  const originalSize = (await stat(file)).size;
  // A proper MP4 free box pads a real playable file, rather than inventing a signature payload.
  const handle = await open(file, 'a');
  try {
    const header = Buffer.alloc(8);
    header.writeUInt32BE(SIZE - originalSize);
    header.write('free', 4, 'ascii');
    await handle.write(header);
    const random = generator(0x7a2af17);
    const block = Buffer.alloc(64 * 1024);
    for (let i = 0; i < block.length; i += 4) block.writeUInt32LE(random(), i);
    for (let remaining = SIZE - originalSize - 8; remaining > 0;) {
      block.writeUInt32LE(SIZE - remaining, 0); // Every block encodes its absolute offset.
      const length = Math.min(block.length, remaining);
      const written = await handle.write(block, 0, length);
      expect(written.bytesWritten).toBe(length);
      remaining -= written.bytesWritten;
    }
  } finally {
    await handle.close();
  }
  expect((await stat(file)).size).toBe(SIZE);
  const probe = spawnSync(
    path.join(directory!, 'ffprobe.exe'),
    [
      '-v',
      'error',
      '-show_entries',
      'stream=codec_name,nb_frames:format=duration',
      '-of',
      'json',
      file,
    ],
    { shell: false, windowsHide: true, encoding: 'utf8', timeout: 120_000 },
  );
  expect(probe.status).toBe(0);
  expect(JSON.parse(probe.stdout)).toMatchObject({
    streams: [{ codec_name: 'h264', nb_frames: '30' }],
    format: { duration: '1.000000' },
  });
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

/** IPC requests terminate on process failure as well as timeout, so a leaked handle fails. */
function message<T>(child: ChildProcess, send?: { id: number; command: string }): Promise<T> {
  return new Promise((resolve, reject) => {
    const finish = (error?: Error, value?: T) => {
      clearTimeout(timer);
      child.off('message', onMessage);
      child.off('exit', onExit);
      child.off('error', onError);
      if (error) reject(error);
      else resolve(value!);
    };
    const onMessage = (raw: unknown) => {
      const value = raw as { id?: number; error?: string };
      if (send && value.id !== send.id) return;
      finish(value.error ? new Error(value.error) : undefined, raw as T);
    };
    const onExit = (code: number | null) =>
      finish(new Error(`media server exited: ${String(code)}`));
    const onError = (error: Error) => finish(error);
    const timer = setTimeout(() => finish(new Error('media server IPC/cleanup timed out')), 30_000);
    child.on('message', onMessage);
    child.once('exit', onExit);
    child.once('error', onError);
    if (send) child.send(send);
  });
}

function response(port: number, url: string, headers: Record<string, string> = {}) {
  return new Promise<http.IncomingMessage>((resolve, reject) => {
    const request = http.get({ host: '127.0.0.1', port, path: url, headers }, resolve);
    request.on('error', reject);
    request.setTimeout(30_000, () => request.destroy(new Error('media HTTP timeout')));
  });
}

describe.skipIf(!directory)('M07 2a native large-media delivery evidence', () => {
  it('streams 200 MiB in bounded server memory, serves 50 exact seeks and closes 10 aborted ranges', async () => {
    const h = await commandFixture();
    let child: ChildProcess | undefined;
    let diagnostic = '';
    let stopped = false;
    try {
      const assetsRoot = path.join(h.dir, 'assets');
      await mkdir(assetsRoot);
      const file = path.join(assetsRoot, 'scale.mp4');
      const sha256 = await paddedMedia(file);
      const assetId = seedEditorTake(h, 'scale');
      h.run(
        'UPDATE assets SET sha256=?,size_bytes=?,internal_relative_path=? WHERE id=?',
        sha256,
        SIZE,
        'scale.mp4',
        assetId,
      );
      h.reopen({ editorFixturesForTesting: false });
      expect(h.store.getAssetStorage(assetId)).toMatchObject({
        sha256,
        internalRelativePath: 'scale.mp4',
      });
      const compiled = await compileServer(h.dir);
      const comparisonChunk = process.env.ECHOO_MEDIA_MEASURE_HIGH_WATER_MARK;
      if (comparisonChunk !== undefined && comparisonChunk !== '65536')
        throw new Error('Unsupported measurement-only stream chunk size');
      child = spawn(
        process.execPath,
        [compiled, h.dir, h.dbFile, file, ...(comparisonChunk ? [comparisonChunk] : [])],
        {
          env: { ...process.env, NODE_PATH: path.resolve(__dirname, '../../node_modules') },
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
        },
      );
      child.stderr!.on('data', (chunk: Buffer) => {
        diagnostic = (diagnostic + chunk.toString()).slice(-8192);
      });
      const ready = await message<{ port: number; pid: number }>(child);
      expect(ready.pid).not.toBe(process.pid);
      const session = await response(ready.port, '/__echoo/ui/session');
      const cookie = session.headers['set-cookie']![0]!.split(';', 1)[0]!;
      // Session payload is small; consume without retaining it, just like all media responses.
      for await (const chunk of session) void chunk;
      let id = 0;
      const snapshot = async (command = 'snapshot') =>
        (await message<{ stats: MediaServerStats }>(child!, { id: ++id, command })).stats;
      await snapshot('begin');
      const url = `/__echoo/ui/assets/${assetId}`;
      const fullStart = performance.now();
      const full = await response(ready.port, url, { Cookie: cookie });
      let coldTtfb = 0;
      let fullBytes = 0;
      const fullHash = createHash('sha256');
      expect(full.statusCode).toBe(200);
      expect(full.headers['content-length']).toBe(String(SIZE));
      for await (const raw of full) {
        const chunk = raw as Buffer;
        if (!fullBytes) coldTtfb = performance.now() - fullStart;
        fullBytes += chunk.length;
        fullHash.update(chunk); // Deliberately discard each client chunk; never Buffer.concat.
      }
      const fullGetMs = performance.now() - fullStart;
      const transferMs = fullGetMs - coldTtfb;
      const fullGetMiBPerSecond = SIZE / (1024 * 1024) / (fullGetMs / 1000);
      const transferMiBPerSecond = SIZE / (1024 * 1024) / (transferMs / 1000);
      expect(fullBytes).toBe(SIZE);
      expect(fullHash.digest('hex')).toBe(sha256);
      const fullStats = await snapshot();
      console.info(
        'M07_STREAM_FULL',
        JSON.stringify({
          ...fullStats,
          fileBytes: SIZE,
          coldTtfbMs: coldTtfb,
          fullGetMs,
          transferMs,
          fullGetMiBPerSecond,
          transferMiBPerSecond,
          deliveryProfile: comparisonChunk ? '64 KiB measurement override' : 'production 4 KiB',
        }),
      );
      expect(fullStats.digestReads).toBe(1);
      expect(fullStats.maxChunkBytes).toBeGreaterThan(0);
      expect(fullStats.maxChunkBytes).toBeLessThanOrEqual(64 * 1024);
      expect(fullStats.rssIncrease).toBeLessThan(MEMORY_LIMIT);
      expect(fullStats.heapIncrease).toBeLessThan(MEMORY_LIMIT);
      expect(fullStats.wholeFileReads).toBe(0);

      const expected = await open(file, 'r');
      let warmTtfb = 0;
      let aborts = 0;
      try {
        const readRange = async (start: number, end: number, abort: boolean, warm = false) => {
          const started = performance.now();
          const partial = await response(ready.port, url, {
            Cookie: cookie,
            Range: `bytes=${start}-${end}`,
          });
          expect(partial.statusCode).toBe(206);
          expect(partial.headers['content-range']).toBe(`bytes ${start}-${end}/${SIZE}`);
          expect(partial.headers['content-length']).toBe(String(end - start + 1));
          let received = 0;
          for await (const raw of partial) {
            const chunk = raw as Buffer;
            if (warm && !received) warmTtfb = performance.now() - started;
            const buffer = Buffer.alloc(chunk.length);
            const read = await expected.read(buffer, 0, buffer.length, start + received);
            expect(read.bytesRead).toBe(chunk.length);
            expect(chunk.equals(buffer)).toBe(true);
            received += chunk.length;
            if (abort && received >= 128 * 1024) {
              partial.destroy();
              break;
            }
          }
          if (abort) {
            expect(received).toBeGreaterThanOrEqual(128 * 1024);
            expect(received).toBeLessThan(end - start + 1);
            expect(partial.complete).toBe(false);
            aborts++;
          } else expect(received).toBe(end - start + 1);
          const current = await snapshot(); // Explicit close barrier, including every abort.
          expect(current.opened).toBe(current.closed);
          expect(current.activeStreams).toBe(0);
          expect(current.destroyed).toBe(current.streams);
        };
        await readRange(0, 1023, false, true); // Second media request, warm digest cache.
        const random = generator(0x07a2a);
        for (let i = 0; i < 50; i++) {
          const length = 4 * 1024 * 1024 + (random() % (1024 * 1024));
          const start = random() % (SIZE - length);
          await readRange(start, start + length - 1, i % 5 === 0);
        }
      } finally {
        await expected.close();
      }
      const final = await snapshot();
      expect(final.opened).toBe(52);
      expect(final.closed).toBe(52);
      expect(final.streams).toBe(52);
      expect(final.destroyed).toBe(52);
      expect(final.activeStreams).toBe(0);
      expect(final.digestReads).toBe(1);
      expect(final.wholeFileReads).toBe(0);
      expect(aborts).toBe(10);
      // While the server still runs, Windows must permit this immediately: no retained file handle.
      await rename(file, `${file}.renamed`);
      await rename(`${file}.renamed`, file);
      console.info(
        'M07_STREAM_FINAL',
        JSON.stringify({
          ...final,
          fileBytes: SIZE,
          mediaRequests: 52,
          randomRanges: 50,
          aborts,
          coldTtfbMs: coldTtfb,
          warmTtfbMs: warmTtfb,
          fullGetMs,
          transferMs,
          fullGetMiBPerSecond,
          transferMiBPerSecond,
          renameWhileServerRunning: true,
          measurement: 'isolated server child; peak samples include cold digest and delivery',
        }),
      );
      await snapshot('stop');
      stopped = true;
    } catch (error) {
      if (diagnostic) console.error(diagnostic);
      throw error;
    } finally {
      if (child && !stopped && child.exitCode === null) child.kill();
      if (child?.exitCode === null)
        await new Promise<void>((resolve) => child!.once('exit', () => resolve()));
      h.close();
    }
  }, 180_000);
});

/** Compile the current server sources before launching plain Node: no TS loader in RSS samples. */
async function compileServer(directory: string): Promise<string> {
  const repository = path.resolve(__dirname, '../..');
  const configuration = ts.readConfigFile(
    path.join(repository, 'tsconfig.build.json'),
    ts.sys.readFile,
  );
  if (configuration.error)
    throw new Error(ts.flattenDiagnosticMessageText(configuration.error.messageText, '\n'));
  const parsed = ts.parseJsonConfigFileContent(configuration.config, ts.sys, repository);
  const program = ts.createProgram([path.join(repository, 'tests/helpers/m07-media-server.ts')], {
    ...parsed.options,
    outDir: path.join(directory, 'compiled'),
    declaration: false,
    sourceMap: false,
  });
  const result = program.emit();
  const errors = [...ts.getPreEmitDiagnostics(program), ...result.diagnostics].filter(
    (d) => d.category === ts.DiagnosticCategory.Error,
  );
  expect(errors.map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'))).toEqual([]);
  expect(result.emitSkipped).toBe(false);
  return path.join(directory, 'compiled/tests/helpers/m07-media-server.js');
}
