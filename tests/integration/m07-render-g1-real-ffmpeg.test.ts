import { writeFile } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RenderG1, G1_ENCODER, comparePcm, pcmMetrics } from '../helpers/render-g1';

const directory = process.env.ECHOO_FFMPEG_DIR;
if (!directory) console.info('M07_RENDER_G1 SKIPPED: ECHOO_FFMPEG_DIR is not set');

describe.skipIf(!directory)('M07 render G1 real ffmpeg Windows proof', () => {
  let h: RenderG1;
  beforeAll(async () => {
    h = await RenderG1.create(directory!);
  }, 60_000);
  afterAll(async () => {
    if (h) {
      await h.report();
      await h.cleanup();
    }
  });
  const checkCodes = (actual: number[][], codes: number[]) => {
    expect(actual).toHaveLength(codes.length);
    actual.forEach((rgb, i) => {
      const n = codes[i]!;
      const expected = [16 + 30 * (n % 8), 16 + 30 * Math.floor(n / 8), 160];
      rgb.forEach((v, c) => expect(Math.abs(v - expected[c]!)).toBeLessThanOrEqual(12));
    });
  };
  for (const [id, fixture] of [
    ['G1.1', 'frame-zero.mp4'],
    ['G1.2', 'frame-offset.mp4'],
  ] as const) {
    it(`${id} video_only preserves exactly frames 10 through 39, including nonzero origin`, async () => {
      const out = await h.video(h.fixture(fixture), 10, 40, `${id}.mp4`);
      const p = await h.probe(out);
      const rgb = await h.rgb(out, [0, 29], `${id}.rgb`);
      h.measurements[id] = { streams: p.streams, rgb };
      expect(p.streams).toHaveLength(1);
      expect(p.streams[0]).toMatchObject({
        codec_type: 'video',
        codec_name: 'h264',
        width: 1080,
        height: 1920,
        pix_fmt: 'yuv420p',
        avg_frame_rate: '30/1',
        nb_read_frames: '30',
      });
      checkCodes(rgb, [10, 39]);
    }, 180_000);
  }
  it('G1.3 audio_bed has exact samples, audible onset and 440 Hz', async () => {
    const bed = await h.bed(h.fixture('playback-a.mp4'), 48000, 192000, 'G1.3.wav');
    const pcm = await h.pcm(bed, 'G1.3.pcm');
    const full = await pcmMetrics(pcm),
      onset = await pcmMetrics(pcm, 0, 480);
    h.measurements['G1.3'] = { probe: await h.probe(bed), full, onset };
    expect(full.samples).toBe(144000);
    expect(onset.rms).toBeGreaterThan(0);
    expect(Math.abs(full.frequency - 440)).toBeLessThanOrEqual(1);
    expect((await h.probe(bed)).streams).toMatchObject([
      { codec_name: 'pcm_f32le', codec_type: 'audio', sample_rate: '48000', channels: 2 },
    ]);
  }, 180_000);
  it('G1.4 range beyond extent pads exactly 15 black frames and 24000 silent samples', async () => {
    const video = await h.video(h.fixture('frame-zero.mp4'), 0, 60, 'G1.4.mp4', 15);
    const p = await h.probe(video);
    const rgb = await h.rgb(
      video,
      Array.from({ length: 15 }, (_, i) => i + 60),
      'G1.4.rgb',
    );
    const wav = await h.ffmpeg(
      [
        '-i',
        `file:${h.fixture('playback-a.mp4')}`,
        '-vn',
        '-af',
        'aresample=48000,aformat=sample_fmts=flt:channel_layouts=stereo,atrim=end_sample=96000,asetpts=N/SR/TB,apad=whole_len=120000,atrim=end_sample=120000',
        '-c:a',
        'pcm_f32le',
      ],
      'G1.4.wav',
    );
    const pcm = await h.pcm(wav, 'G1.4.pcm');
    const tail = await pcmMetrics(pcm, 96000);
    h.measurements['G1.4'] = { streams: p.streams, rgb, tail };
    expect(p.streams[0]?.nb_read_frames).toBe('75');
    expect(rgb.flat().every((n) => n <= 2)).toBe(true);
    expect(tail).toMatchObject({ samples: 120000, measured: 24000, peak: 0 });
  }, 180_000);
  it('G1.5a contiguous PCM pieces concatenate bit-identically', async () => {
    const decoded = await h.pcm(h.fixture('playback-a.mp4'), 'common.pcm');
    const cut = (start: number, end: number, name: string) =>
      h.ffmpeg(
        [
          '-f',
          'f32le',
          '-ar',
          '48000',
          '-ac',
          '2',
          '-i',
          `file:${decoded}`,
          '-af',
          `atrim=start_sample=${start}:end_sample=${end},asetpts=N/SR/TB`,
          '-c:a',
          'pcm_f32le',
        ],
        name,
      );
    const a = await cut(48000, 96000, 'pcm-a.wav'),
      b = await cut(96000, 144000, 'pcm-b.wav');
    const union = await cut(48000, 144000, 'pcm-union.wav');
    const result = await comparePcm(
      [await h.pcm(a, 'pcm-a.pcm'), await h.pcm(b, 'pcm-b.pcm')],
      await h.pcm(union, 'pcm-union.pcm'),
    );
    h.measurements['G1.5a'] = result;
    expect(result).toEqual({ unequalSamples: 0, maxDifference: 0, frames: 96000, complete: true });
  }, 180_000);
  it('G1.5b separately decoded AAC windows equal the continuous window exactly', async () => {
    const source = h.fixture('playback-a.mp4');
    const continuous = await h.pcm(
      await h.bed(source, 48000, 192000, 'aac-union.wav'),
      'aac-union.pcm',
    );
    const strategies: Record<string, unknown> = {};
    for (const seek of [true, false]) {
      const strategy = seek ? 'input_seek_no_preroll' : 'decode_from_start_then_sample_trim';
      const pieces = [];
      for (const [i, start, end] of [
        [0, 48000, 120000],
        [1, 120000, 192000],
      ] as const) {
        pieces.push(
          await h.pcm(
            await h.bed(source, start, end, `${strategy}-${i}.wav`, seek),
            `${strategy}-${i}.pcm`,
          ),
        );
      }
      strategies[strategy] = await comparePcm(pieces, continuous);
    }
    h.measurements['G1.5b'] = {
      strategies,
      chosen: 'decode_from_start_then_sample_trim',
      firstSampleOffset: 0,
      lastSampleOffset: 0,
    };
    expect(strategies.decode_from_start_then_sample_trim).toEqual({
      unequalSamples: 0,
      maxDifference: 0,
      frames: 144000,
      complete: true,
    });
  }, 180_000);
  it('G1.6 both concat methods retain exact frames and continuous codes at the join', async () => {
    await h.video(h.fixture('frame-zero.mp4'), 0, 30, 'part-a.mp4');
    await h.video(h.fixture('frame-zero.mp4'), 30, 60, 'part-b.mp4');
    // Only fixed test-owned basenames, no caller text in concat directives.
    await writeFile(h.file('parts.txt'), "file 'part-a.mp4'\nfile 'part-b.mp4'\n");
    const records: Record<string, unknown> = {};
    for (const copy of [true, false]) {
      const name = copy ? 'joined-copy.mp4' : 'joined-encode.mp4';
      const out = await h.ffmpeg(
        [
          '-f',
          'concat',
          '-safe',
          '1',
          '-i',
          h.file('parts.txt'),
          ...(copy ? ['-c', 'copy'] : G1_ENCODER),
          '-an',
        ],
        name,
      );
      const p = await h.probe(out),
        rgb = await h.rgb(out, [0, 29, 30, 59], `${name}.rgb`);
      records[name] = { streams: p.streams, rgb };
      expect(p.streams[0]?.nb_read_frames).toBe('60');
      checkCodes(rgb, [0, 29, 30, 59]);
    }
    h.measurements['G1.6'] = records;
  }, 180_000);
  it('G1.7 derived video and bed mux with measured edit-list compensated AAC alignment', async () => {
    const out = await h.ffmpeg(
      [
        '-i',
        `file:${h.file('joined-copy.mp4')}`,
        '-i',
        `file:${h.file('pcm-union.wav')}`,
        '-map',
        '0:v:0',
        '-map',
        '1:a:0',
        '-c:v',
        'copy',
        '-af',
        'alimiter=level_in=1:level_out=1:limit=0.95:attack=5:release=50:level=0:latency=1',
        '-c:a',
        'aac',
        '-profile:a',
        'aac_low',
        '-ar',
        '48000',
        '-ac',
        '2',
        '-movflags',
        '+faststart',
      ],
      'G1.7.mp4',
    );
    const p = await h.probe(out);
    const packets = await h.probe(out, ['-select_streams', 'a:0', '-show_packets']);
    const normal = await h.pcm(out, 'compensated.pcm');
    const raw = await h.pcm(out, 'uncompensated.pcm', ['-ignore_editlist', '1']);
    const decoded = await pcmMetrics(normal),
      uncompensated = await pcmMetrics(raw);
    const first = packets.packets?.[0];
    const skip = first?.side_data_list?.find(
      (s) => s.side_data_type === 'Skip Samples',
    )?.skip_samples;
    const discard = packets.packets
      ?.at(-1)
      ?.side_data_list?.find((s) => s.side_data_type === 'Skip Samples')?.discard_padding;
    const trace = await h.run('ffprobe', [
      '-v',
      'debug',
      '-show_entries',
      'stream=index,start_time,duration,initial_padding',
      '-of',
      'json',
      '-i',
      `file:${out}`,
    ]);
    const audio = p.streams.find((s) => s.codec_type === 'audio')!;
    const video = p.streams.find((s) => s.codec_type === 'video')!;
    const offsetMs =
      (Number(first?.pts_time) + Number(skip) / 48000 - Number(video.start_time)) * 1000;
    h.measurements['G1.7'] = {
      container: p.format,
      audio,
      video,
      firstPacket: first,
      lastPacket: packets.packets?.at(-1),
      decoded,
      uncompensated,
      offsetMs,
      trailingSamples: decoded.samples - 96000,
      aacFrameSamples: 1024,
      editList: {
        encoderDelaySamples: skip,
        trailingDiscardSamples: discard,
        compensated: uncompensated.samples - decoded.samples,
      },
      editListTrace: trace.stderr
        .split(/\r?\n/u)
        .filter((line) => /edit|elst|media time|duration/iu.test(line)),
    };
    expect(video.nb_read_frames).toBe('60');
    expect(audio).toMatchObject({
      codec_name: 'aac',
      profile: 'LC',
      sample_rate: '48000',
      channels: 2,
      start_time: '0.000000',
      duration: '2.000000',
    });
    expect(skip).toBe(1024);
    expect(Math.abs(offsetMs)).toBeLessThanOrEqual(1);
    // G1's first run disproved an old-decoder assumption: this build removes both priming
    // and final discard padding. Account for both measured packet fields, without a tolerance.
    expect(discard).toBe(256);
    expect(uncompensated.samples - decoded.samples).toBe(Number(skip) + Number(discard));
    expect(decoded.samples).toBeGreaterThanOrEqual(96000);
    expect(uncompensated.samples).toBe((Math.ceil(96000 / 1024) + 1) * 1024);
    expect(decoded.samples).toBe(96000);
    expect((await pcmMetrics(normal, 0, 480)).rms).toBeGreaterThan(0);
  }, 180_000);
  it('G1.8 records fixed libx264 settings, 10 second size and encoding time', async () => {
    const out = await h.ffmpeg(
      ['-f', 'lavfi', '-i', 'testsrc2=size=1080x1920:rate=30:duration=10', '-an', ...G1_ENCODER],
      'G1.8.mp4',
    );
    h.measurements['G1.8'] = {
      options: G1_ENCODER,
      encode: h.commands.at(-1),
      probe: await h.probe(out),
    };
    expect(h.tooling.cached(directory!)?.identity?.encoders).toContain('libx264');
  }, 180_000);
});
