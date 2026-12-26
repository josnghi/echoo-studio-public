import { readFile, writeFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import type { RenderSpecV1 } from '../../packages/contracts/src/editor-render';
import { buildRenderSpec } from '../../packages/domain/src/editor-render';
import {
  compileLocalRender,
  LOCAL_RENDER_COMPILER_VERSION,
} from '../../packages/domain/src/local-render-compiler';
import { snapshot } from './track-h1';
import { outputFixture, toolchainFixture } from './editor-render';
import { emptyEditorDocument, multitrackEditorDocument, editorFixtureDigest } from './editor';
import type { RenderG1 } from './render-g1';

export type ProbeParts = {
  video: string[];
  bed: string[];
  keys: string[];
  keyframes: number[][];
  specs: RenderSpecV1[];
};
/** Test-only argv join experiment. Production spawning always stays in the existing adapter. */
export class FilmRenderProbe {
  readonly cache = new Map<string, Promise<ProbeParts>>();
  constructor(readonly h: RenderG1) {}
  async parts(fps: number, seconds = 3): Promise<ProbeParts> {
    const key = `${fps}-${seconds}`,
      old = this.cache.get(key);
    if (old) return old;
    const task = this.buildParts(fps, seconds);
    this.cache.set(key, task);
    return task;
  }
  private async buildParts(fps: number, seconds: number): Promise<ProbeParts> {
    const h = this.h,
      video: string[] = [],
      bed: string[] = [],
      keys: string[] = [],
      keyframes: number[][] = [],
      specs: RenderSpecV1[] = [];
    for (let i = 0; i < 3; i++) {
      const name = `source-${fps}-${seconds}-${i}`;
      const source = await h.ffmpeg(
        [
          '-f',
          'lavfi',
          '-i',
          `nullsrc=s=320x180:r=${fps}:d=${seconds},format=gbrp,geq=r='16+30*mod(mod(N,16)+${i * 16},8)':g='16+30*floor((mod(N,16)+${i * 16})/8)':b=160,scale=out_color_matrix=bt709:out_range=tv,format=yuv420p`,
          '-f',
          'lavfi',
          '-i',
          `aevalsrc='0.035*sin(2*PI*${330 + i * 220}*t)+if(lt(mod(t,1),0.02),0.08*sin(2*PI*2200*t),0)':s=48000:d=${seconds}`,
          '-c:v',
          'libx264',
          '-preset',
          'medium',
          '-crf',
          '18',
          '-g',
          String(2 * fps),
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
          '-c:a',
          'aac',
          '-ar',
          '48000',
          '-ac',
          '2',
          '-shortest',
        ],
        `${name}.mp4`,
      );
      const bytes = await readFile(source),
        sha256 = createHash('sha256').update(bytes).digest('hex');
      const doc = emptyEditorDocument(),
        template = multitrackEditorDocument(1);
      doc.output.fps = { num: fps, den: 1 };
      doc.tracks = [template.tracks[0]!];
      doc.tracks[0]!.audioRole = 'dialogue';
      doc.clips = [
        {
          ...template.clips[0]!,
          sourceOutPTS: String(fps * seconds),
          durationFrames: String(fps * seconds),
          streams: [0, 1],
          lanes: ['video', 'audio'],
          audioRole: 'dialogue',
        },
      ];
      const root = snapshot(doc, `scene_${fps}_${seconds}_${i}`);
      root.ownerKind = 'scene';
      root.sourcePins = root.sourcePins.map((p) => ({
        ...p,
        sha256,
        length: String(bytes.length),
        sourceTimebase: { num: 1, den: fps },
        streams: [
          { index: 0, kind: 'video', originPTS: '0', timebase: { num: 1, den: fps } },
          { index: 1, kind: 'audio', originPTS: '0', timebase: { num: 1, den: 48000 } },
        ],
      }));
      for (const role of [
        'video_only',
        'audio_bed',
        ...(fps === 30 && seconds === 1 ? ['dialogue_key' as const] : []),
      ] as const) {
        const spec = buildRenderSpec(
          { ...root, pinnedChildren: [] },
          { ...toolchainFixture, compilerVersion: LOCAL_RENDER_COMPILER_VERSION },
          {
            ...outputFixture,
            fps: { num: fps, den: 1 },
            encoderOptions: [
              { key: 'crf', value: '18' },
              { key: 'preset', value: 'medium' },
              { key: 'g', value: String(2 * fps) },
            ],
          },
          editorFixtureDigest,
          { outputRole: role },
        ).spec;
        specs.push(spec);
        const plan = compileLocalRender(spec, { [spec.sources[0]!.assetId]: 0 }),
          out = h.file(`${name}-${role}.${role === 'video_only' ? 'mp4' : 'wav'}`);
        const args = plan.arguments.map((arg, index, array) =>
          arg === 'file:input:0'
            ? `file:${source}`
            : arg === 'file:output'
              ? `file:${out}`
              : array[index - 1] === '-g'
                ? String(2 * fps)
                : arg,
        );
        // Only the documented F-1 GOP exception; every other compiler argument is verbatim.
        for (let n = 0; n < args.length; n++)
          if (
            plan.arguments[n] !== args[n] &&
            !['file:input:0', 'file:output'].includes(plan.arguments[n]!) &&
            plan.arguments[n - 1] !== '-g'
          )
            throw Error('Unexpected compiler argv substitution');
        await h.run('ffmpeg', args);
        if (role === 'video_only') {
          video.push(out);
          const raw = await h.run('ffprobe', [
            '-v',
            'error',
            '-select_streams',
            'v',
            '-show_frames',
            '-show_entries',
            'frame=key_frame,best_effort_timestamp_time',
            '-of',
            'json',
            `file:${out}`,
          ]);
          const frames = (
            JSON.parse(raw.stdout) as {
              frames: Array<{ key_frame: number; best_effort_timestamp_time: string }>;
            }
          ).frames;
          keyframes.push(frames.flatMap((f, index) => (f.key_frame ? [index] : [])));
        } else if (role === 'audio_bed') bed.push(out);
        else keys.push(out);
      }
    }
    return { video, bed, keys, keyframes, specs };
  }
  async list(name: string, files: string[]) {
    // Controlled basenames exclusively in the owned attempt; no user concat directives.
    for (const f of files)
      if (path.dirname(f) !== this.h.work || !/^[a-zA-Z0-9_.-]+$/u.test(path.basename(f)))
        throw Error('Unsafe probe list member');
    const file = this.h.file(name);
    await writeFile(
      file,
      'ffconcat version 1.0\n' + files.map((f) => `file '${path.basename(f)}'\n`).join(''),
    );
    return file;
  }
  async rgbAll(file: string, name: string) {
    // Every frame is required here. Avoid a long nested select(eq(n,...)+...) expression,
    // which hits FFmpeg's expression parser depth before it can decode the oracle.
    const out = await this.h.ffmpeg(
      [
        '-i',
        `file:${file}`,
        '-vf',
        'crop=16:16:(iw-16)/2:(ih-16)/2,format=rgb24',
        '-fps_mode',
        'passthrough',
        '-an',
        '-f',
        'rawvideo',
        '-pix_fmt',
        'rgb24',
      ],
      name,
    );
    const bytes = await readFile(out);
    if (bytes.length % 768) throw Error('Incomplete RGB frame');
    return Array.from({ length: bytes.length / 768 }, (_, i) =>
      [0, 1, 2].map((c) => {
        let sum = 0;
        for (let pixel = 0; pixel < 256; pixel++) sum += bytes[i * 768 + pixel * 3 + c]!;
        return sum / 256;
      }),
    );
  }
  async videoJoin(files: string[], fps: number, copy: boolean, name: string) {
    const list = await this.list(`${name}.txt`, files);
    return this.h.ffmpeg(
      [
        '-protocol_whitelist',
        'file',
        '-f',
        'concat',
        '-safe',
        '1',
        '-i',
        `file:${list}`,
        ...(copy
          ? ['-c:v', 'copy']
          : [
              '-c:v',
              'libx264',
              '-preset',
              'medium',
              '-crf',
              '18',
              '-g',
              String(2 * fps),
              '-pix_fmt',
              'yuv420p',
            ]),
        '-an',
        '-movflags',
        '+faststart',
      ],
      `${name}.mp4`,
    );
  }
  async bedJoin(files: string[], name: string) {
    const list = await this.list(`${name}.txt`, files);
    return this.h.ffmpeg(
      [
        '-protocol_whitelist',
        'file',
        '-f',
        'concat',
        '-safe',
        '1',
        '-i',
        `file:${list}`,
        '-vn',
        '-c:a',
        'pcm_f32le',
        '-ar',
        '48000',
        '-ac',
        '2',
      ],
      `${name}.wav`,
    );
  }
  async silence(samples: number, name: string) {
    return this.h.ffmpeg(
      [
        '-f',
        'lavfi',
        '-i',
        'anullsrc=r=48000:cl=stereo',
        '-af',
        `atrim=end_sample=${samples}`,
        '-c:a',
        'pcm_f32le',
      ],
      `${name}.wav`,
    );
  }
  async music(seconds: number, name = 'music') {
    // Multiple non-harmonically related tones give the zero-lag oracle a unique maximum.
    return this.h.ffmpeg(
      [
        '-f',
        'lavfi',
        '-i',
        `aevalsrc=0.023*sin(2*PI*601*t)+0.019*sin(2*PI*997*t)+0.012*sin(2*PI*(160*t+39*t*t)):s=48000:d=${seconds}`,
        '-c:a',
        'pcm_f32le',
        '-ar',
        '48000',
        '-ac',
        '2',
      ],
      `${name}.wav`,
    );
  }
  async filmPass(
    bed: string,
    music: string,
    name: string,
    options: {
      gain?: number;
      fadeIn?: number;
      fadeOut?: number;
      samples: number;
      limiter?: boolean;
      aac?: boolean;
      hot?: number;
      video?: string;
    },
  ) {
    const h = this.h,
      n = options.samples,
      gain = options.gain ?? 0,
      fadeIn = options.fadeIn ?? 0,
      fadeOut = options.fadeOut ?? 0;
    const musicGraph = `[1:a]aresample=48000,aformat=sample_fmts=flt:channel_layouts=stereo,atrim=end_sample=${n},asetpts=N/SR/TB,volume=${10 ** (gain / 20)}${fadeIn ? `,afade=t=in:ss=0:ns=${fadeIn}:curve=tri` : ''}${fadeOut ? `,afade=t=out:ss=${n - fadeOut}:ns=${fadeOut}:curve=tri` : ''}[music]`;
    const graph = `[0:a]aresample=48000,aformat=sample_fmts=flt:channel_layouts=stereo,atrim=end_sample=${n},asetpts=N/SR/TB[bed];${musicGraph};[bed][music]amix=inputs=2:normalize=0:duration=longest${options.hot ? `,volume=${options.hot}` : ''}${options.limiter ? ',alimiter=limit=0.95:attack=5:release=50:level=0:latency=1' : ''},apad=whole_len=${n},atrim=end_sample=${n}[out]`;
    return h.ffmpeg(
      [
        '-protocol_whitelist',
        'file',
        '-i',
        `file:${bed}`,
        '-i',
        `file:${music}`,
        ...(options.video ? ['-i', `file:${options.video}`] : []),
        '-filter_complex',
        graph,
        '-map',
        '[out]',
        ...(options.video ? ['-map', '2:v:0', '-c:v', 'copy'] : ['-vn']),
        '-c:a',
        options.aac ? 'aac' : 'pcm_f32le',
        '-ar',
        '48000',
        '-ac',
        '2',
        ...(options.video ? ['-movflags', '+faststart'] : []),
      ],
      `${name}.${options.video ? 'mp4' : options.aac ? 'm4a' : 'wav'}`,
    );
  }
}
export async function readPcm(file: string) {
  const b = await readFile(file);
  return Array.from({ length: b.length / 4 }, (_, i) => b.readFloatLE(i * 4));
}
export function difference(a: number[], b: number[]) {
  if (a.length !== b.length) return Infinity;
  let max = 0;
  for (let i = 0; i < a.length; i++) max = Math.max(max, Math.abs(a[i]! - b[i]!));
  return max;
}
export async function fileSamples(file: string) {
  return (await stat(file)).size / 8;
}
export function correlationLag(
  actual: number[],
  reference: number[],
  center: number,
  radius = 960,
  maxLag = 48,
) {
  let best = -Infinity,
    lag = 0;
  for (let shift = -maxLag; shift <= maxLag; shift++) {
    let xy = 0,
      xx = 0,
      yy = 0;
    for (let n = center - radius; n < center + radius; n++) {
      const x = actual[(n + shift) * 2] ?? 0,
        y = reference[n * 2] ?? 0;
      xy += x * y;
      xx += x * x;
      yy += y * y;
    }
    const score = xy / Math.sqrt(xx * yy);
    if (score > best) {
      best = score;
      lag = shift;
    }
  }
  return { lag, score: best };
}
export function envelope(
  n: number,
  total: number,
  fadeIn: number,
  fadeOut: number,
  gainDb: number,
) {
  return (
    10 ** (gainDb / 20) * Math.min(1, fadeIn ? n / fadeIn : 1, fadeOut ? (total - n) / fadeOut : 1)
  );
}
export function expectedMix(
  beds: number[][],
  music: number[],
  samples: number,
  { gainDb = 0, fadeIn = 0, fadeOut = 0 } = {},
) {
  const bed = beds.flat(),
    out = new Array<number>(samples * 2);
  for (let i = 0; i < out.length; i++)
    out[i] =
      (bed[i] ?? 0) +
      (music[i] ?? 0) * envelope(Math.floor(i / 2), samples, fadeIn, fadeOut, gainDb);
  return out;
}
