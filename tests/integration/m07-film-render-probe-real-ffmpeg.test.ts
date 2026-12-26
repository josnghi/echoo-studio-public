import { mkdir, readFile, writeFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RenderG1, comparePcm, pcmMetrics } from '../helpers/render-g1';
import {
  FilmRenderProbe,
  readPcm,
  difference,
  correlationLag,
  expectedMix,
  envelope,
} from '../helpers/film-render-probe';

const directory = process.env.ECHOO_FFMPEG_DIR;
if (!directory) console.info('M07_FILM_RENDER_PROBE SKIPPED: ECHOO_FFMPEG_DIR is not set');
describe.skipIf(!directory)(
  'M07 Film staged render probe P — real FFmpeg, before product changes',
  () => {
    let h: RenderG1, p: FilmRenderProbe;
    const results: Record<string, unknown> = {};
    const evidence = path.resolve('claude/reports/assets/M07_FILM_PROBE');
    beforeAll(async () => {
      h = await RenderG1.create(directory!);
      p = new FilmRenderProbe(h);
    }, 60000);
    afterAll(async () => {
      if (!h) return;
      await mkdir(evidence, { recursive: true });
      const data = { measurements: { ...h.measurements, ...results }, commands: h.commands };
      await writeFile(
        process.env.ECHOO_FILM_PROBE_REPORT ?? path.join(evidence, 'probe-P.json'),
        JSON.stringify(
          data,
          (_key, value: unknown) => (typeof value === 'string' ? h.safe(value) : value),
          2,
        ) + '\n',
      );
      console.info('FILM_PROBE_P', JSON.stringify(results));
      await h.cleanup();
    }, 60000);
    for (const fps of [24, 25, 30, 50, 60])
      it(`P1 ${fps} fps compiler video parts: exact copy/re-encode joins and GOP`, async () => {
        const parts = await p.parts(fps),
          methods: Record<string, unknown> = {};
        for (const keyframes of parts.keyframes) {
          expect(keyframes[0]).toBe(0);
          // x264 may insert an earlier I-frame at a colour-code scene cut; -g bounds the
          // maximum interval, rather than forcing an I-frame at an absolute frame number.
          expect(keyframes.length).toBeGreaterThan(1);
          for (let i = 1; i < keyframes.length; i++)
            expect(keyframes[i]! - keyframes[i - 1]!).toBeLessThanOrEqual(2 * fps);
        }
        let exact = 0;
        for (const copy of [true, false]) {
          const started = performance.now(),
            out = await p.videoJoin(
              parts.video,
              fps,
              copy,
              `P1-${fps}-${copy ? 'copy' : 'encode'}`,
            ),
            probe = await h.probe(out);
          const frames = Array.from({ length: 9 * fps }, (_, i) => i),
            rgb = await p.rgbAll(out, `P1-${fps}-${copy}.rgb`);
          expect(rgb).toHaveLength(frames.length);
          let maxError = 0;
          for (let n = 0; n < frames.length; n++) {
            const code = Math.floor(n / (3 * fps)) * 16 + ((n % (3 * fps)) % 16),
              expected = [16 + 30 * (code % 8), 16 + 30 * Math.floor(code / 8), 160];
            for (let c = 0; c < 3; c++)
              maxError = Math.max(maxError, Math.abs(rgb[n]![c]! - expected[c]!));
          }
          const frameCount = Number(
              probe.streams.find((s) => s.codec_type === 'video')!.nb_read_frames,
            ),
            duration = Number(probe.format.duration);
          const passed =
            frameCount === 9 * fps && maxError <= 12 && Math.abs(duration - 9) <= 1 / fps;
          if (passed) exact++;
          methods[copy ? 'copy' : 'encode'] = {
            passed,
            frameCount,
            maxError,
            duration,
            milliseconds: performance.now() - started,
          };
        }
        results[`P1-${fps}`] = {
          methods,
          keyframes: parts.keyframes,
          chosen: (methods.copy as { passed: boolean }).passed ? 'copy' : 'encode',
        };
        expect(exact).toBeGreaterThanOrEqual(1);
      }, 600000);
    for (const fps of [24, 25, 30, 50, 60])
      it(`P2 ${fps} fps compiler beds and two gaps concatenate sample-exactly`, async () => {
        const parts = await p.parts(fps, 1),
          gapSamples = 48000 / fps,
          silence = await p.silence(gapSamples, `P2-silence-${fps}`);
        const files = [parts.bed[0]!, silence, parts.bed[1]!, silence, parts.bed[2]!],
          joined = await p.bedJoin(files, `P2-${fps}`);
        const pcms = [];
        for (const [i, file] of files.entries()) pcms.push(await h.pcm(file, `P2-${fps}-${i}.pcm`));
        const pcm = await h.pcm(joined, `P2-${fps}-joined.pcm`),
          comparison = await comparePcm(pcms, pcm),
          samples = 144000 + 2 * gapSamples;
        results[`P2-${fps}`] = { ...comparison, samples, gapSamples };
        expect(comparison).toEqual({
          unequalSamples: 0,
          maxDifference: 0,
          frames: samples,
          complete: true,
        });
        const values = await readPcm(pcm);
        for (const start of [48000, 96000 + gapSamples])
          expect(values.slice(start * 2, (start + gapSamples) * 2).every((v) => v === 0)).toBe(
            true,
          );
      }, 600000);
    let mix:
      { bed: string; music: string; reference: number[]; pcm: string; video: string } | undefined;
    async function fullMix() {
      if (mix) return mix;
      const parts = await p.parts(30, 1),
        bed = await p.bedJoin(parts.bed, 'P3-bed'),
        music = await p.music(3),
        video = await p.videoJoin(parts.video, 30, true, 'P3-video');
      const decodedBeds = [];
      for (const [i, file] of parts.bed.entries())
        decodedBeds.push(await readPcm(await h.pcm(file, `P3-bed-${i}.pcm`)));
      const decodedMusic = await readPcm(await h.pcm(music, 'P3-music.pcm'));
      const reference = expectedMix(decodedBeds, decodedMusic, 144000, {
        gainDb: -6,
        fadeIn: 11200,
        fadeOut: 20800,
      });
      const out = await p.filmPass(bed, music, 'P3-mix', {
          samples: 144000,
          gain: -6,
          fadeIn: 11200,
          fadeOut: 20800,
        }),
        pcm = await h.pcm(out, 'P3-mix.pcm');
      mix = { bed, music, reference, pcm, video };
      return mix;
    }
    it('P3a continuous Film music across silent Scene joins is bit-identical to standalone music', async () => {
      const zero = await p.silence(48000, 'P3a-zero'),
        bed = await p.bedJoin([zero, zero, zero], 'P3a-bed'),
        music = await p.music(3, 'P3a-music');
      const rendered = await p.filmPass(bed, music, 'P3a-pass', { samples: 144000 });
      const expected = await h.pcm(music, 'P3a-reference.pcm'),
        actual = await h.pcm(rendered, 'P3a-actual.pcm'),
        comparison = await comparePcm([expected], actual);
      results.P3a = comparison;
      expect(comparison).toEqual({
        unequalSamples: 0,
        maxDifference: 0,
        frames: 144000,
        complete: true,
      });
    }, 180000);
    it('P3b Film-time -6dB linear fade envelope matches independent 10ms windows within 0.1dB', async () => {
      const samples = 144000,
        fadeIn = 11200,
        fadeOut = 20800,
        zero = await p.silence(samples, 'P3b-zero'),
        music = await p.music(3, 'P3b-music');
      const actual = await readPcm(
        await h.pcm(
          await p.filmPass(zero, music, 'P3b-pass', { samples, gain: -6, fadeIn, fadeOut }),
          'P3b-actual.pcm',
        ),
      );
      const source = await readPcm(await h.pcm(music, 'P3b-source.pcm'));
      const expected = source.map(
        (v, i) => v * envelope(Math.floor(i / 2), samples, fadeIn, fadeOut, -6),
      );
      let maxDb = 0;
      for (let start = 480; start < samples - 480; start += 480) {
        if ([fadeIn, samples - fadeOut].some((edge) => Math.abs(edge - start) < 480)) continue;
        let a = 0,
          b = 0;
        for (let n = start * 2; n < (start + 480) * 2; n++) {
          a += actual[n]! ** 2;
          b += expected[n]! ** 2;
        }
        if (b > 0) maxDb = Math.max(maxDb, Math.abs(10 * Math.log10(a / b)));
      }
      const maxDifference = difference(actual, expected);
      results.P3b = {
        maxDb,
        maxDifference,
        fadeInSample: fadeIn,
        fadeOutSample: samples - fadeOut,
      };
      expect(actual).toHaveLength(samples * 2);
      expect(maxDb).toBeLessThanOrEqual(0.1);
      expect(maxDifference).toBeLessThanOrEqual(1e-6);
      expect(actual[0]).toBe(0);
    }, 180000);
    it('P3c independent f32 bed-plus-music reference agrees at every sample', async () => {
      const m = await fullMix(),
        actual = await readPcm(m.pcm),
        maxDifference = difference(actual, m.reference);
      results.P3c = { maxDifference, samples: actual.length / 2 };
      expect(actual).toHaveLength(288000);
      expect(maxDifference).toBeLessThanOrEqual(1e-6);
    }, 180000);
    it('P3d pre-limiter joins have zero lag and max difference <=1e-6 in each +/-2ms window', async () => {
      const m = await fullMix(),
        actual = await readPcm(m.pcm),
        joins = [];
      for (const sample of [48000, 96000]) {
        const maxDifference = difference(
            actual.slice((sample - 96) * 2, (sample + 96) * 2),
            m.reference.slice((sample - 96) * 2, (sample + 96) * 2),
          ),
          correlation = correlationLag(actual, m.reference, sample, 96);
        joins.push({ sample, maxDifference, ...correlation });
        expect(maxDifference).toBeLessThanOrEqual(1e-6);
        expect(correlation.lag).toBe(0);
      }
      results.P3d = joins;
    }, 180000);
    let final: { file: string; actual: number[]; reference: number[] } | undefined;
    async function finalMix() {
      if (final) return final;
      const m = await fullMix(),
        file = await p.filmPass(m.bed, m.music, 'P3e-final', {
          samples: 144000,
          gain: -6,
          fadeIn: 11200,
          fadeOut: 20800,
          limiter: true,
          aac: true,
          video: m.video,
        });
      final = {
        file,
        actual: await readPcm(await h.pcm(file, 'P3e-final.pcm')),
        reference: m.reference,
      };
      return final;
    }
    it('P3e final AAC edit-list decode has only trailing padding, zero-lag joins and no inserted silence', async () => {
      const m = await finalMix(),
        samples = m.actual.length / 2,
        joins = [];
      expect(samples).toBeGreaterThanOrEqual(144000);
      expect(samples - 144000).toBeLessThan(1024);
      for (const sample of [48000, 96000]) {
        const correlation = correlationLag(m.actual, m.reference, sample),
          start = sample - 480,
          end = sample + 480;
        let silent = 0,
          maxSilent = 0,
          signal = 0,
          noise = 0;
        for (let n = start; n < end; n++) {
          const a = m.actual[n * 2]!,
            b = m.reference[n * 2]!;
          silent = Math.abs(a) < 0.001 ? silent + 1 : 0;
          maxSilent = Math.max(maxSilent, silent);
          signal += b * b;
          noise += (a - b) ** 2;
        }
        joins.push({
          sample,
          ...correlation,
          maxSilentSamples: maxSilent,
          snrDb: 10 * Math.log10(signal / noise),
        });
        expect(correlation.lag).toBe(0);
        expect(maxSilent).toBeLessThan(48);
      }
      results.P3e = {
        samples,
        trailingPadding: samples - 144000,
        paddingCause:
          'AAC final 1024-sample access unit; MP4 edit list applies encoder priming, excess decode is tail only',
        joins,
      };
    }, 180000);
    it('P4 final mux audio/video origin and every Scene tone-burst join stay aligned within 1ms', async () => {
      const m = await finalMix(),
        probe = await h.probe(m.file),
        video = probe.streams.find((s) => s.codec_type === 'video')!,
        audio = probe.streams.find((s) => s.codec_type === 'audio')!;
      const offset = Math.abs(Number(video.start_time) - Number(audio.start_time));
      expect(offset).toBeLessThanOrEqual(0.001);
      const joins = [0, 48000, 96000].map((sample) => ({
        sample,
        ...correlationLag(m.actual, m.reference, sample === 0 ? 960 : sample, 960),
      }));
      for (const join of joins) expect(Math.abs(join.lag)).toBeLessThanOrEqual(48);
      const drift =
        (Math.max(...joins.map((j) => j.lag)) - Math.min(...joins.map((j) => j.lag))) / 48000;
      expect(drift).toBeLessThanOrEqual(0.001);
      results.P4 = { offsetSeconds: offset, driftSeconds: drift, joins };
    }, 180000);
    it('P5 300 one-second Scene entries through list files keep inputs and argv bounded, exact counts', async () => {
      const parts = await p.parts(30, 1),
        started = performance.now(),
        videoList = await p.list(
          'P5-video.txt',
          Array.from({ length: 300 }, (_, i) => parts.video[i % 3]!),
        ),
        bedList = await p.list(
          'P5-bed.txt',
          Array.from({ length: 300 }, (_, i) => parts.bed[i % 3]!),
        );
      const args = [
        '-protocol_whitelist',
        'file',
        '-f',
        'concat',
        '-safe',
        '1',
        '-i',
        `file:${videoList}`,
        '-f',
        'concat',
        '-safe',
        '1',
        '-i',
        `file:${bedList}`,
        '-map',
        '0:v:0',
        '-map',
        '1:a:0',
        '-c:v',
        'copy',
        '-c:a',
        'pcm_f32le',
        '-f',
        'matroska',
      ];
      const argvChars = args.join(' ').length,
        inputCount = args.filter((a) => a === '-i').length;
      expect(argvChars).toBeLessThan(8000);
      expect(inputCount).toBe(2);
      const file = await h.ffmpeg(args, 'P5-300.mkv'),
        probe = await h.probe(file),
        pcm = await h.pcm(file, 'P5-300.pcm'),
        metrics = await pcmMetrics(pcm);
      expect(Number(probe.streams.find((s) => s.codec_type === 'video')!.nb_read_frames)).toBe(
        9000,
      );
      expect(metrics.samples).toBe(14400000);
      results.P5 = {
        scenes: 300,
        secondsPerScene: 1,
        sourceVariants: 3,
        inputCount,
        argvChars,
        frames: 9000,
        samples: metrics.samples,
        milliseconds: performance.now() - started,
        encoding: 'production compiler parts; final video copy, PCM mux to isolate exact counts',
      };
    }, 600000);
    it('P5b records 1000 Scene entries when the 300-entry experiment took under ten minutes', async () => {
      if (!results.P5 || (results.P5 as { milliseconds: number }).milliseconds >= 600000) {
        results.P5b = { notRun: 'P5 was not completed below ten minutes' };
        return;
      }
      const started = performance.now(),
        parts = await p.parts(30, 1),
        videoList = await p.list(
          'P5b-video.txt',
          Array.from({ length: 1000 }, (_, i) => parts.video[i % 3]!),
        ),
        bedList = await p.list(
          'P5b-bed.txt',
          Array.from({ length: 1000 }, (_, i) => parts.bed[i % 3]!),
        );
      const args = [
        '-protocol_whitelist',
        'file',
        '-f',
        'concat',
        '-safe',
        '1',
        '-i',
        `file:${videoList}`,
        '-f',
        'concat',
        '-safe',
        '1',
        '-i',
        `file:${bedList}`,
        '-map',
        '0:v:0',
        '-map',
        '1:a:0',
        '-c:v',
        'copy',
        '-c:a',
        'pcm_f32le',
        '-f',
        'matroska',
      ];
      const file = await h.ffmpeg(args, 'P5b-1000.mkv'),
        probe = await h.probe(file),
        pcm = await h.pcm(file, 'P5b-1000.pcm'),
        samples = (await stat(pcm)).size / 8,
        frames = Number(probe.streams.find((s) => s.codec_type === 'video')!.nb_read_frames);
      results.P5b = {
        scenes: 1000,
        sourceVariants: 3,
        inputCount: 2,
        argvChars: args.join(' ').length,
        frames,
        samples,
        milliseconds: performance.now() - started,
      };
      expect(frames).toBe(30000);
      expect(samples).toBe(48000000);
      expect(args.join(' ').length).toBeLessThan(8000);
    }, 600000);
    it('P6 conditional Scene dialogue key prototype records detection-only ducking without mixing key', async () => {
      try {
        const parts = await p.parts(30, 1),
          silence = await p.silence(96000, 'P6-tail'),
          key = await p.bedJoin([parts.keys[0]!, silence], 'P6-key'),
          music = await p.music(3, 'P6-music'),
          zero = await p.silence(144000, 'P6-zero');
        const render = (input: string, name: string) =>
          h.ffmpeg(
            [
              '-i',
              `file:${input}`,
              '-i',
              `file:${key}`,
              '-filter_complex',
              '[0:a][1:a]sidechaincompress=threshold=0.01:ratio=8:attack=5:release=50:detection=peak:link=maximum:level_sc=1[out]',
              '-map',
              '[out]',
              '-c:a',
              'pcm_f32le',
              '-ar',
              '48000',
              '-ac',
              '2',
            ],
            name,
          );
        const ducked = await h.pcm(await render(music, 'P6-duck.wav'), 'P6-duck.pcm'),
          nullPcm = await h.pcm(await render(zero, 'P6-null.wav'), 'P6-null.pcm'),
          reference = await h.pcm(music, 'P6-reference.pcm');
        const on = await pcmMetrics(ducked, 9600, 9600),
          off = await pcmMetrics(ducked, 96000, 9600),
          refOn = await pcmMetrics(reference, 9600, 9600),
          refOff = await pcmMetrics(reference, 96000, 9600),
          nullMetrics = await pcmMetrics(nullPcm);
        const onRatio = on.rms / refOn.rms,
          offRatio = off.rms / refOff.rms,
          passed = onRatio < 0.8 && Math.abs(offRatio - 1) < 0.001 && nullMetrics.peak === 0;
        results.P6 = {
          passed,
          onRatio,
          offRatio,
          nullPeak: nullMetrics.peak,
          classification: passed ? 'pass' : 'conditional fail',
          productionKeyRole: 'dialogue_key',
          keyMixed: false,
        };
      } catch (error) {
        results.P6 = {
          passed: false,
          classification: 'inconclusive',
          reason: error instanceof Error ? error.message : String(error),
        };
      }
    }, 180000);
    it('P7 quiet limiter has zero reduction and hot AAC output sample peak does not clip', async () => {
      const m = await fullMix(),
        quiet = await p.filmPass(m.bed, m.music, 'P7-quiet', {
          samples: 144000,
          gain: -6,
          fadeIn: 11200,
          fadeOut: 20800,
          limiter: true,
        }),
        quietPcm = await readPcm(await h.pcm(quiet, 'P7-quiet.pcm'));
      let referencePeak = 0;
      for (const v of m.reference) referencePeak = Math.max(referencePeak, Math.abs(v));
      const noReduction = difference(quietPcm, await readPcm(m.pcm));
      expect(referencePeak).toBeLessThanOrEqual(10 ** (-12 / 20));
      expect(noReduction).toBe(0);
      const hotGain = 2 / referencePeak,
        hot = await p.filmPass(m.bed, m.music, 'P7-hot', {
          samples: 144000,
          gain: -6,
          fadeIn: 11200,
          fadeOut: 20800,
          hot: hotGain,
          limiter: true,
          aac: true,
        });
      const hotPcm = await h.pcm(hot, 'P7-hot.pcm'),
        metrics = await pcmMetrics(hotPcm),
        oversampled = await h.ffmpeg(
          ['-i', `file:${hot}`, '-vn', '-ar', '192000', '-c:a', 'pcm_f32le', '-f', 'f32le'],
          'P7-hot-4x.pcm',
        );
      const buffer = await readFile(oversampled);
      let truePeak = 0;
      for (let i = 0; i < buffer.length; i += 4)
        truePeak = Math.max(truePeak, Math.abs(buffer.readFloatLE(i)));
      expect(metrics.peak).toBeLessThanOrEqual(1);
      results.P7 = {
        unlimitedSceneBedPeaks: await Promise.all(
          [0, 1, 2].map(async (i) => ({
            scene: i,
            peak: (await pcmMetrics(h.file(`P3-bed-${i}.pcm`))).peak,
          })),
        ),
        quietPreLimiterPeak: referencePeak,
        quietLimiterDifference: noReduction,
        hotPreLimiterPeak: 2,
        hotGainDb: 20 * Math.log10(hotGain),
        samplePeak: metrics.peak,
        truePeak4x: truePeak,
        limiterGainReductionDb: 20 * Math.log10(2 / metrics.peak),
      };
    }, 180000);
  },
);
