import { mkdir, mkdtemp, open, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import {
  createSpawnRunner,
  createRenderRunner,
  type SpawnRunnerOptions,
  FfmpegToolchain,
  nodeMediaToolingFiles,
  redactDiagnostic,
} from '../../packages/adapters/src/media-tooling';

export const G1_ENCODER = [
  '-c:v',
  'libx264',
  '-preset',
  'medium',
  '-crf',
  '18',
  '-g',
  '60',
  '-pix_fmt',
  'yuv420p',
  '-colorspace',
  'bt709',
  '-color_trc',
  'bt709',
  '-color_primaries',
  'bt709',
  '-color_range',
  'tv',
  '-movflags',
  '+faststart',
];
export type Probe = {
  streams: Array<{
    codec_type: string;
    codec_name: string;
    profile?: string;
    width?: number;
    height?: number;
    pix_fmt?: string;
    avg_frame_rate?: string;
    nb_read_frames?: string;
    sample_rate?: string;
    channels?: number;
    duration?: string;
    start_time?: string;
    duration_ts?: number;
    time_base?: string;
  }>;
  format: { duration?: string; size?: string };
  packets?: Array<{
    pts_time?: string;
    duration_time?: string;
    side_data_list?: Array<{
      side_data_type: string;
      skip_samples?: number;
      discard_padding?: number;
    }>;
  }>;
};
export class RenderG1 {
  readonly runner = createSpawnRunner();
  processObserver:
    | ((
        request: Parameters<ReturnType<typeof createSpawnRunner>>[0],
        result: Awaited<ReturnType<ReturnType<typeof createSpawnRunner>>>,
        ms: number,
      ) => void)
    | undefined;
  benchmarkRenders = false;
  renderProcessObserver: SpawnRunnerOptions['onRenderMetrics'];
  readonly commands: Array<{ tool: string; args: string[]; milliseconds: number; bytes?: number }> =
    [];
  readonly measurements: Record<string, unknown> = {};
  readonly tooling: FfmpegToolchain;
  constructor(
    readonly directory: string,
    readonly work: string,
  ) {
    this.tooling = new FfmpegToolchain({
      runner: async (request) => {
        const args =
          this.benchmarkRenders && request.args.includes('-progress')
            ? [
                ...request.args.slice(0, -1),
                '-benchmark',
                '-loglevel',
                'info',
                request.args.at(-1)!,
              ]
            : request.args;
        const started = performance.now(),
          result = await this.runner({ ...request, args });
        this.processObserver?.({ ...request, args }, result, performance.now() - started);
        return result;
      },
      renderRunner: async (request) => {
        const runner = createRenderRunner({
          onRenderMetrics: (metrics) => this.renderProcessObserver?.(metrics),
        });
        const args = this.benchmarkRenders
          ? [
              ...request.arguments.slice(0, -1),
              '-benchmark',
              '-loglevel',
              'info',
              request.arguments.at(-1)!,
            ]
          : request.arguments;
        return runner({ ...request, arguments: args });
      },
      files: nodeMediaToolingFiles(path.join(work, 'identity')),
      now: () => new Date(),
    });
  }
  static async create(directory: string) {
    const root = path.resolve('tmp');
    await mkdir(root, { recursive: true });
    const work = await mkdtemp(path.join(root, 'render-g1-'));
    const h = new RenderG1(directory, work);
    const ready = await h.tooling.check(directory);
    if (ready.state !== 'ready') throw new Error(`G1 tooling: ${ready.state}/${ready.reason}`);
    h.measurements.identity = ready.identity;
    h.measurements.buildconf = await h.run('ffmpeg', ['-hide_banner', '-buildconf']);
    return h;
  }
  file(name: string) {
    return path.join(this.work, name);
  }
  fixture(name: string) {
    return path.resolve('tests/fixtures/m07-footage', name);
  }
  safe(value: string) {
    return value
      .replaceAll(this.work, '<work>')
      .replaceAll(path.resolve('tests/fixtures/m07-footage'), '<fixtures>')
      .replaceAll(this.directory, '<configured-bin>');
  }
  async run(tool: 'ffmpeg' | 'ffprobe', args: string[]) {
    await this.tooling.verify(this.directory);
    const started = performance.now();
    const r = await this.runner({
      executable: path.join(this.directory, `${tool}.exe`),
      args,
      cwd: this.work,
      timeoutMs: 180_000,
      maxOutputBytes: 4 * 1024 * 1024,
    });
    this.commands.push({
      tool,
      args: args.map((a) => this.safe(a)),
      milliseconds: performance.now() - started,
    });
    if (r.kind !== 'exited' || r.exitCode !== 0)
      throw new Error(
        `G1 ${tool} ${r.kind}: ${redactDiagnostic(r.stderr.toString(), [this.work, this.directory])}`,
      );
    return { stdout: this.safe(r.stdout.toString()), stderr: this.safe(r.stderr.toString()) };
  }
  async ffmpeg(args: string[], name: string) {
    const out = this.file(name);
    await this.run('ffmpeg', ['-hide_banner', '-nostdin', '-v', 'error', '-y', ...args, out]);
    this.commands[this.commands.length - 1]!.bytes = (await stat(out)).size;
    return out;
  }
  async probe(file: string, extra: string[] = []): Promise<Probe> {
    const r = await this.run('ffprobe', [
      '-v',
      'error',
      ...extra,
      '-count_frames',
      '-show_streams',
      '-show_format',
      '-of',
      'json',
      '-i',
      `file:${file}`,
    ]);
    return JSON.parse(r.stdout) as Probe;
  }
  async video(input: string, start: number, end: number, name: string, padFrames = 0) {
    const filter = `setpts=PTS-STARTPTS,trim=start_frame=${start}:end_frame=${end},setpts=PTS-STARTPTS,fps=30,scale=1080:1920:force_original_aspect_ratio=decrease,pad=1080:1920:(ow-iw)/2:(oh-ih)/2:black,setsar=1${padFrames ? `,tpad=stop_mode=add:stop_duration=${padFrames / 30}` : ''}`;
    return this.ffmpeg(
      [
        '-protocol_whitelist',
        'file',
        '-i',
        `file:${input}`,
        '-vf',
        filter,
        '-frames:v',
        String(end - start + padFrames),
        '-an',
        ...G1_ENCODER,
      ],
      name,
    );
  }
  async rgb(file: string, frames: number[], name: string) {
    const filter = `select='${frames.map((n) => `eq(n\\,${n})`).join('+')}',crop=16:16:(iw-16)/2:(ih-16)/2,format=rgb24`;
    const out = await this.ffmpeg(
      [
        '-i',
        `file:${file}`,
        '-vf',
        filter,
        '-fps_mode',
        'vfr',
        '-an',
        '-f',
        'rawvideo',
        '-pix_fmt',
        'rgb24',
      ],
      name,
    );
    const bytes = await readFile(out);
    if (bytes.length !== frames.length * 16 * 16 * 3) throw new Error('G1 rgb evidence length');
    return frames.map((_, i) =>
      [0, 1, 2].map((c) => {
        let sum = 0;
        for (let p = 0; p < 256; p++) sum += bytes[i * 768 + p * 3 + c]!;
        return sum / 256;
      }),
    );
  }
  async bed(input: string, start: number, end: number, name: string, seek = false) {
    return this.ffmpeg(
      [
        ...(seek ? ['-ss', String(start / 48000)] : []),
        '-i',
        `file:${input}`,
        '-vn',
        '-af',
        `aresample=48000,aformat=sample_fmts=flt:channel_layouts=stereo,atrim=start_sample=${seek ? 0 : start}:end_sample=${seek ? end - start : end},asetpts=N/SR/TB`,
        '-c:a',
        'pcm_f32le',
        '-ar',
        '48000',
        '-ac',
        '2',
      ],
      name,
    );
  }
  async pcm(file: string, name: string, extra: string[] = []) {
    return this.ffmpeg(
      [
        ...extra,
        '-i',
        `file:${file}`,
        '-vn',
        '-ar',
        '48000',
        '-ac',
        '2',
        '-c:a',
        'pcm_f32le',
        '-f',
        'f32le',
      ],
      name,
    );
  }
  async cleanup() {
    await rm(this.work, { recursive: true, force: true });
  }
  async report() {
    const record = { measurements: this.measurements, commands: this.commands };
    const json = JSON.stringify(
      record,
      (_key, value: unknown) => (typeof value === 'string' ? this.safe(value) : value),
      2,
    );
    if (process.env.ECHOO_RENDER_G1_REPORT)
      await writeFile(process.env.ECHOO_RENDER_G1_REPORT, json);
    console.info('M07_RENDER_G1', json);
  }
}

/** Bounded disk reads for float PCM evidence; never decoded bytes through stdout. */
export async function pcmMetrics(file: string, start = 0, count?: number) {
  const h = await open(file, 'r');
  try {
    const samples = (await h.stat()).size / 8;
    const end = Math.min(samples, start + (count ?? samples));
    const buffer = Buffer.alloc(64 * 1024);
    let energy = 0,
      peak = 0,
      crossings = 0,
      previous = 0,
      n = 0;
    for (let position = start * 8; position < end * 8;) {
      const { bytesRead } = await h.read(
        buffer,
        0,
        Math.min(buffer.length, end * 8 - position),
        position,
      );
      if (!bytesRead) break;
      for (let p = 0; p < bytesRead; p += 8) {
        const v = buffer.readFloatLE(p);
        energy += v * v;
        peak = Math.max(peak, Math.abs(v));
        if (n && previous <= 0 && v > 0) crossings++;
        previous = v;
        n++;
      }
      position += bytesRead;
    }
    return {
      samples,
      measured: n,
      rms: Math.sqrt(energy / n),
      peak,
      frequency: (crossings * 48000) / n,
    };
  } finally {
    await h.close();
  }
}
export async function comparePcm(parts: string[], continuous: string) {
  const common = await open(continuous, 'r');
  let offset = 0,
    unequalSamples = 0,
    maxDifference = 0;
  const buffer = Buffer.alloc(64 * 1024),
    expected = Buffer.alloc(64 * 1024);
  try {
    for (const file of parts) {
      const part = await open(file, 'r');
      try {
        for (let position = 0; ;) {
          const { bytesRead } = await part.read(buffer, 0, buffer.length, position);
          if (!bytesRead) break;
          const got = await common.read(expected, 0, bytesRead, offset);
          if (got.bytesRead !== bytesRead) throw new Error('PCM lengths differ');
          for (let i = 0; i < bytesRead; i += 4) {
            const diff = Math.abs(buffer.readFloatLE(i) - expected.readFloatLE(i));
            if (diff !== 0) unequalSamples++;
            maxDifference = Math.max(maxDifference, diff);
          }
          offset += bytesRead;
          position += bytesRead;
        }
      } finally {
        await part.close();
      }
    }
    return {
      unequalSamples,
      maxDifference,
      frames: offset / 8,
      complete: offset === (await common.stat()).size,
    };
  } finally {
    await common.close();
  }
}
