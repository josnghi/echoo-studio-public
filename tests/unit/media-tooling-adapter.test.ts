import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  FFMPEG_EXECUTABLE,
  FFPROBE_EXECUTABLE,
  FfmpegToolchain,
  MEDIA_TOOL_ARGUMENTS,
  ffprobeProbeArguments,
  licenceFromConfiguration,
  peArchitecture,
  redactDiagnostic,
  type MediaFileStat,
  type MediaProcessRequest,
  type MediaProcessResult,
  type MediaToolingFiles,
} from '../../packages/adapters/src/media-tooling';
import { MediaToolingError } from '../../packages/contracts/src/media-tooling';
import { MEDIA_PROBE_PROFILE_DIGEST } from '../../packages/domain/src/media-probe';
import { editorSha256 } from '../../packages/domain/src/editor-canonical';

/**
 * M07 2a adapter with a fake process runner and fake file access: no binary, no sleep, no PATH.
 */
const directory = 'D:\\Tools\\ffmpeg\\bin';
const ffmpeg = path.win32.join(directory, FFMPEG_EXECUTABLE);
const ffprobe = path.win32.join(directory, FFPROBE_EXECUTABLE);
const media = 'D:\\EchooData\\m01-assets\\media\\ab\\take.mp4';
const configuration =
  '--enable-gpl --enable-version3 --enable-static --disable-w32threads --enable-libx264';

function peHeader(machine = 0x8664): Buffer {
  const head = Buffer.alloc(0x100);
  head.write('MZ', 0, 'latin1');
  head.writeUInt32LE(0x80, 0x3c);
  head.write('PE\0\0', 0x80, 'latin1');
  head.writeUInt16LE(machine, 0x84);
  return head;
}

const exited = (stdout: string, exitCode = 0): MediaProcessResult => ({
  kind: 'exited',
  exitCode,
  stdout: Buffer.from(stdout),
  stderr: Buffer.alloc(0),
});
const versionText = (name: string, version = '2026-10-15-git-afead44165') =>
  `${name} version ${version} Copyright (c) 2007-2026 the FFmpeg developers\nbuilt with gcc\nconfiguration: ${configuration}\nlibavutil 60.\n`;
const capability = JSON.stringify({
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
});
const cfrJson = readFileSync(
  path.join(__dirname, '..', 'fixtures', 'media-probe', 'cfr.json'),
  'utf8',
);

type Harness = {
  calls: MediaProcessRequest[];
  files: Map<string, { stat: MediaFileStat; sha256: string; head: Buffer }>;
  responses: Map<string, (request: MediaProcessRequest) => MediaProcessResult>;
  removed: string[];
  made: string[];
  toolchain: FfmpegToolchain;
};

function harness(): Harness {
  const calls: MediaProcessRequest[] = [];
  const removed: string[] = [];
  const made: string[] = [];
  const files = new Map<string, { stat: MediaFileStat; sha256: string; head: Buffer }>([
    [directory, { stat: { kind: 'directory', size: 0 }, sha256: '', head: Buffer.alloc(0) }],
    [ffmpeg, { stat: { kind: 'file', size: 10 }, sha256: '1'.repeat(64), head: peHeader() }],
    [ffprobe, { stat: { kind: 'file', size: 10 }, sha256: '2'.repeat(64), head: peHeader() }],
  ]);
  const responses = new Map<string, (request: MediaProcessRequest) => MediaProcessResult>([
    [`${ffmpeg} -version`, () => exited(versionText('ffmpeg'))],
    [`${ffprobe} -version`, () => exited(versionText('ffprobe'))],
    [`${ffprobe} capability`, () => exited(capability)],
    [
      `${ffmpeg} -encoders`,
      () =>
        exited(
          'Encoders:\n V..... = Video\n ------\n V....D libx264              H.264\n A....D aac                  AAC\n',
        ),
    ],
    [
      `${ffmpeg} -filters`,
      () =>
        exited(
          'Filters:\n  T.. = Timeline support\n ... blackdetect       V->V       Detect black\n ... silencedetect     A->A       Detect silence\n',
        ),
    ],
    [`${ffprobe} probe`, () => exited(cfrJson)],
  ]);
  let sequence = 0;
  const fileAccess: MediaToolingFiles = {
    stat: async (target) => files.get(target)?.stat ?? null,
    sha256: async (target) => files.get(target)?.sha256 ?? '',
    readHead: async (target) => files.get(target)?.head ?? Buffer.alloc(0),
    makeWorkDirectory: async () => {
      const dir = `D:\\EchooData\\media-tooling\\run-${String(++sequence)}`;
      made.push(dir);
      return dir;
    },
    removeWorkDirectory: async (dir) => {
      removed.push(dir);
    },
  };
  const key = (request: MediaProcessRequest) => {
    const args = request.args.join(' ');
    if (args === MEDIA_TOOL_ARGUMENTS.version.join(' ')) return `${request.executable} -version`;
    if (args === MEDIA_TOOL_ARGUMENTS.capability.join(' '))
      return `${request.executable} capability`;
    if (args === MEDIA_TOOL_ARGUMENTS.encoders.join(' ')) return `${request.executable} -encoders`;
    if (args === MEDIA_TOOL_ARGUMENTS.filters.join(' ')) return `${request.executable} -filters`;
    return `${request.executable} probe`;
  };
  const toolchain = new FfmpegToolchain({
    runner: async (request) => {
      calls.push(request);
      const respond = responses.get(key(request));
      return respond ? respond(request) : { kind: 'spawn_failed', stderr: Buffer.alloc(0) };
    },
    files: fileAccess,
    now: () => new Date('2026-10-17T00:00:00.000Z'),
  });
  return { calls, files, responses, removed, made, toolchain };
}

describe('M07 2a paired-binary readiness', () => {
  it('refuses strip extraction before spawn when either verified executable changes', async () => {
    const h = harness();
    await h.toolchain.check(directory);
    const before = h.calls.length;
    h.files.get(ffmpeg)!.sha256 = '9'.repeat(64);
    await expect(h.toolchain.renderPreviewStrip(directory, media, [0, 30])).rejects.toMatchObject({
      code: 'MEDIA_TOOLING_CHANGED',
    });
    expect(h.calls).toHaveLength(before);
  });
  it('runs strip extraction with bounded work and cleans up after timeout or output overrun', async () => {
    for (const kind of ['timeout', 'output_limit'] as const) {
      const h = harness();
      await h.toolchain.check(directory);
      h.responses.set(`${ffmpeg} probe`, () => ({ kind, stderr: Buffer.alloc(0) }));
      await expect(h.toolchain.renderPreviewStrip(directory, media, [0, 30])).rejects.toMatchObject(
        { code: 'PREVIEW_STRIP_FAILED' },
      );
      expect(h.calls.at(-1)).toMatchObject({
        executable: ffmpeg,
        timeoutMs: 30_000,
        maxOutputBytes: 1_000_000,
      });
      expect(h.removed).toEqual(h.made);
    }
  });
  it('is ready only after hashes, versions, build and the JSON capability all check out', async () => {
    const h = harness();
    const readiness = await h.toolchain.check(directory);
    expect(readiness).toMatchObject({
      state: 'ready',
      reason: null,
      checkedAt: '2026-10-17T00:00:00.000Z',
      diagnostic: null,
    });
    expect(readiness.identity).toEqual({
      ffmpeg: { sha256: '1'.repeat(64), version: '2026-10-15-git-afead44165', architecture: 'x64' },
      ffprobe: {
        sha256: '2'.repeat(64),
        version: '2026-10-15-git-afead44165',
        architecture: 'x64',
      },
      buildConfiguration: configuration,
      licence: 'gpl_v3',
      encoders: ['aac', 'libx264'],
      filters: ['blackdetect', 'silencedetect'],
      toolDigest: editorSha256({
        ffmpeg: '1'.repeat(64),
        ffprobe: '2'.repeat(64),
        version: '2026-10-15-git-afead44165',
      }),
    });
    expect(h.toolchain.cached(directory)).toEqual(readiness);
  });

  it('reports missing: no directory, a missing executable, or not a regular file', async () => {
    let h = harness();
    h.files.delete(directory);
    expect(await h.toolchain.check(directory)).toMatchObject({
      state: 'missing',
      reason: 'directory_missing',
    });
    h = harness();
    h.files.delete(ffprobe);
    expect(await h.toolchain.check(directory)).toMatchObject({
      state: 'missing',
      reason: 'ffprobe_missing',
    });
    h = harness();
    h.files.get(ffmpeg)!.stat = { kind: 'other', size: 0 };
    expect(await h.toolchain.check(directory)).toMatchObject({
      state: 'missing',
      reason: 'not_regular_file',
    });
    // None of these ran any process.
    expect(h.calls).toEqual([]);
  });

  it('reports unsupported_build for a wrong or non-ffprobe executable', async () => {
    const cases: Array<[string, (h: Harness) => void, string]> = [
      [
        'a batch file renamed to .exe',
        (h) => (h.files.get(ffprobe)!.head = Buffer.from('@echo off')),
        'not_windows_executable',
      ],
      [
        'mixed architectures',
        (h) => (h.files.get(ffprobe)!.head = peHeader(0xaa64)),
        'architecture_mismatch',
      ],
      [
        'a program that answers -version but is not ffprobe',
        (h) =>
          h.responses.set(`${ffprobe} -version`, () => exited('hello version 1.0 (not ffprobe)\n')),
        'version_unrecognized',
      ],
      [
        'binaries from two builds',
        (h) => h.responses.set(`${ffprobe} -version`, () => exited(versionText('ffprobe', '7.1'))),
        'pair_mismatch',
      ],
      [
        'an ffprobe without the JSON frame capability',
        (h) => h.responses.set(`${ffprobe} capability`, () => exited('{"streams":[]}')),
        'capability_missing',
      ],
      [
        'a hung -version',
        (h) =>
          h.responses.set(`${ffmpeg} -version`, () => ({
            kind: 'timeout',
            stderr: Buffer.alloc(0),
          })),
        'tool_timeout',
      ],
    ];
    for (const [, mutate, reason] of cases) {
      const h = harness();
      mutate(h);
      const readiness = await h.toolchain.check(directory);
      expect(readiness).toMatchObject({ state: 'unsupported_build', reason, identity: null });
      // Every check that started a run removed its private working directory.
      expect(h.removed).toEqual(h.made);
    }
  });

  it('turns stale when a binary hash changes and refuses every probe until checked again', async () => {
    const h = harness();
    await h.toolchain.check(directory);
    const before = h.calls.length;
    h.files.get(ffprobe)!.sha256 = '9'.repeat(64);
    await expect(h.toolchain.probe(directory, media)).rejects.toMatchObject({
      code: 'MEDIA_TOOLING_CHANGED',
    });
    // The replaced binary was never run.
    expect(h.calls).toHaveLength(before);
    expect(h.toolchain.cached(directory)).toMatchObject({
      state: 'unsupported_build',
      reason: 'identity_changed',
      identity: null,
    });
    await expect(h.toolchain.probe(directory, media)).rejects.toBeInstanceOf(MediaToolingError);
    expect(h.calls).toHaveLength(before);
    // Re-verifying the pair is the only way back to ready.
    expect((await h.toolchain.check(directory)).state).toBe('ready');
    expect((await h.toolchain.probe(directory, media)).status).toBe('supported');
  });

  it('refuses to probe before any check, and reports a removed binary as missing', async () => {
    const h = harness();
    await expect(h.toolchain.probe(directory, media)).rejects.toMatchObject({
      code: 'MEDIA_TOOLING_MISSING',
    });
    await h.toolchain.check(directory);
    h.files.delete(ffmpeg);
    await expect(h.toolchain.verify(directory)).rejects.toMatchObject({
      code: 'MEDIA_TOOLING_CHANGED',
    });
    expect(h.toolchain.cached(directory)).toMatchObject({ state: 'missing' });
  });
});

describe('M07 2a process rules', () => {
  it('runs only the configured pair, with exactly the fixed argument arrays', async () => {
    const h = harness();
    await h.toolchain.check(directory);
    await h.toolchain.probe(directory, media);
    expect(h.calls.map((c) => [c.executable, c.args])).toEqual([
      [ffmpeg, ['-hide_banner', '-version']],
      [ffprobe, ['-hide_banner', '-version']],
      [
        ffprobe,
        [
          '-hide_banner',
          '-v',
          'error',
          '-of',
          'json',
          '-f',
          'lavfi',
          '-i',
          'testsrc=duration=0.2:size=16x16:rate=10',
          '-show_entries',
          'format=start_time,duration:stream=index,codec_type,codec_name,time_base,start_pts,duration_ts,r_frame_rate,avg_frame_rate,sample_rate,channels,width,height:frame=media_type,stream_index,pts,duration,key_frame',
        ],
      ],
      [ffmpeg, ['-hide_banner', '-encoders']],
      [ffmpeg, ['-hide_banner', '-filters']],
      [ffprobe, ffprobeProbeArguments(media)],
    ]);
    expect(ffprobeProbeArguments(media)).toEqual([
      '-hide_banner',
      '-v',
      'error',
      '-protocol_whitelist',
      'file',
      '-of',
      'json',
      '-show_entries',
      expect.stringContaining('frame=media_type'),
      '-i',
      `file:${media}`,
    ]);
    // Every run had a private working directory, a timeout and an output cap.
    for (const call of h.calls) {
      expect(call.cwd).toMatch(/^D:\\EchooData\\media-tooling\\run-\d+$/u);
      expect(call.timeoutMs).toBeGreaterThan(0);
      expect(call.maxOutputBytes).toBeGreaterThan(0);
    }
    expect(h.removed).toEqual(h.made);
  });

  it('classifies a timed-out, killed or failed probe as an observation, never a document', async () => {
    for (const [result, reason] of [
      [{ kind: 'timeout', stderr: Buffer.alloc(0) }, 'probe_timeout'],
      [{ kind: 'output_limit', stderr: Buffer.alloc(0) }, 'probe_killed'],
      [exited('', 1), 'probe_failed'],
      [exited('{not json'), 'probe_failed'],
    ] as const) {
      const h = harness();
      await h.toolchain.check(directory);
      h.responses.set(`${ffprobe} probe`, () => result);
      expect(await h.toolchain.probe(directory, media)).toEqual({
        status: 'unsupported',
        reason,
        probe: null,
      });
      expect(h.removed).toEqual(h.made);
    }
  });

  it('binds the probe document to the verified pair and the profile', async () => {
    const h = harness();
    const readiness = await h.toolchain.check(directory);
    const run = await h.toolchain.probe(directory, media);
    expect(run.probe).toMatchObject({
      evidence: 'ffprobe',
      profileDigest: MEDIA_PROBE_PROFILE_DIGEST,
      toolDigest: readiness.identity?.toolDigest,
    });
  });

  it('redacts paths and bounds diagnostics', async () => {
    const text = `Error opening input ${media}: file:${media} at C:/Users/someone/x.mp4 via \\\\server\\share\\y and ${directory}\\ffprobe.exe ${'x'.repeat(4000)}`;
    const redacted = redactDiagnostic(text, [directory, media]);
    expect(redacted).not.toMatch(/[A-Za-z]:[\\/]/u);
    expect(redacted).not.toContain('server');
    expect(redacted).not.toContain('someone');
    expect(redacted).toContain('<path>');
    expect(redacted.length).toBeLessThanOrEqual(1025);
    const h = harness();
    h.responses.set(`${ffprobe} capability`, () => ({
      kind: 'exited',
      exitCode: 1,
      stdout: Buffer.alloc(0),
      stderr: Buffer.from(`Unknown input format 'lavfi' while opening ${directory}\\cache`),
    }));
    const readiness = await h.toolchain.check(directory);
    expect(readiness).toMatchObject({ state: 'unsupported_build', reason: 'capability_missing' });
    expect(readiness.diagnostic).toBe("Unknown input format 'lavfi' while opening <path>\\cache");
  });

  it('reads architecture and licence without executing anything', () => {
    expect(peArchitecture(peHeader())).toBe('x64');
    expect(peArchitecture(peHeader(0xaa64))).toBe('arm64');
    expect(peArchitecture(Buffer.from('#!/bin/sh'))).toBeNull();
    expect(licenceFromConfiguration('--enable-gpl --enable-nonfree')).toBe('nonfree');
    expect(licenceFromConfiguration('--enable-gpl')).toBe('gpl');
    expect(licenceFromConfiguration('--enable-version3')).toBe('lgpl_v3');
    expect(licenceFromConfiguration('--disable-doc')).toBe('lgpl');
  });
});
