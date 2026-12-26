import { open } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { RenderSpecV1 } from '../../packages/contracts/src/editor-render';
import { compileLocalRender } from '../../packages/domain/src/local-render-compiler';
import { RenderG1, pcmMetrics } from '../helpers/render-g1';
import { localSpec, audioDocument, inputMap } from '../helpers/local-render';
import { coreDocument } from '../helpers/editor-commands';

const directory = process.env.ECHOO_FFMPEG_DIR;
if (!directory) console.info('M07_RENDER_G2 SKIPPED: ECHOO_FFMPEG_DIR is not set');

/** Fourier amplitude of one tone, accumulated from bounded disk reads. */
async function amplitude(file: string, frequency: number, start: number, length = 4800) {
  const fd = await open(file, 'r'),
    buffer = Buffer.alloc(64 * 1024);
  let sin = 0,
    cos = 0,
    n = 0;
  try {
    for (let p = start * 8; p < (start + length) * 8;) {
      const { bytesRead } = await fd.read(
        buffer,
        0,
        Math.min(buffer.length, (start + length) * 8 - p),
        p,
      );
      if (!bytesRead) break;
      for (let i = 0; i < bytesRead; i += 8) {
        const phase = (2 * Math.PI * frequency * (start + n)) / 48000,
          value = buffer.readFloatLE(i);
        sin += value * Math.sin(phase);
        cos += value * Math.cos(phase);
        n++;
      }
      p += bytesRead;
    }
    return (2 * Math.hypot(sin, cos)) / n;
  } finally {
    await fd.close();
  }
}
const db = (ratio: number) => 20 * Math.log10(ratio);

describe.skipIf(!directory)('M07 G2 real compiler semantics and mix', () => {
  let h: RenderG1,
    seq = 0;
  beforeAll(async () => {
    h = await RenderG1.create(directory!);
  }, 60000);
  afterAll(async () => {
    if (h) {
      console.info('M07_RENDER_G2', JSON.stringify(h.measurements));
      await h.cleanup();
    }
  });
  async function render(s: RenderSpecV1, files: Record<string, string>) {
    const map = inputMap(s),
      plan = compileLocalRender(s, map),
      out = h.file(`compiled-${++seq}.${plan.mimeType === 'audio/wav' ? 'wav' : 'mp4'}`);
    const byIndex = new Map(Object.entries(map).map(([id, i]) => [i, files[id]!]));
    const args = plan.arguments.map((arg) =>
      arg === 'file:output'
        ? `file:${out}`
        : /^file:input:\d+$/u.test(arg)
          ? `file:${byIndex.get(Number(arg.split(':').at(-1)))!}`
          : arg,
    );
    await h.run('ffmpeg', args);
    return out;
  }
  const audioFiles = (s: RenderSpecV1) =>
    Object.fromEntries(
      s.sources.map((pin) => [
        pin.assetId,
        h.fixture(pin.segmentId === 'tone_c' ? 'playback-c.mp4' : 'playback-a.mp4'),
      ]),
    );
  it('two track gain and clip/track fades match RMS and independent tone levels within 0.5 dB', async () => {
    const d = audioDocument();
    d.clips[1]!.segmentId = 'tone_c';
    d.clips[0]!.gainDb = -6;
    d.tracks[0]!.gainDb = -3;
    d.clips[0]!.fades.in = { length: '48000', unit: 'samples', curve: 'linear' };
    d.clips[1]!.gainDb = -12;
    d.tracks[1]!.muted = true;
    const s = localSpec(d, { outputRole: 'audio_bed' }).spec;
    const pcm = await h.pcm(await render(s, audioFiles(s)), 'gains.pcm');
    const reference = await h.pcm(
      await h.bed(h.fixture('playback-a.mp4'), 0, 144000, 'ref.wav'),
      'ref.pcm',
    );
    const ref = await pcmMetrics(reference, 57600, 4800),
      steady = await pcmMetrics(pcm, 57600, 4800),
      fade = await pcmMetrics(pcm, 9600, 4800);
    const steadyDb = db(steady.rms / ref.rms),
      fadeDb = db(fade.rms / ref.rms);
    h.measurements.gainFade = { steadyDb, fadeDb };
    expect(Math.abs(steadyDb + 9)).toBeLessThanOrEqual(0.5);
    const fadeFactor = Math.sqrt((0.3 ** 3 - 0.2 ** 3) / (0.1 * 3));
    expect(Math.abs(fadeDb - (-9 + db(fadeFactor)))).toBeLessThanOrEqual(0.5);
    d.tracks[1]!.muted = false;
    d.tracks[1]!.fades.out = { length: '30', unit: 'frames', curve: 'linear' };
    const both = localSpec(d, { outputRole: 'audio_bed' }).spec;
    const mixed = await h.pcm(await render(both, audioFiles(both)), 'two-tones.pcm');
    const toneCRef = await h.pcm(
      await h.bed(h.fixture('playback-c.mp4'), 0, 144000, 'ref-c.wav'),
      'ref-c.pcm',
    );
    const toneDb = db(
      (await amplitude(mixed, 880, 57600)) / (await amplitude(toneCRef, 880, 57600)),
    );
    const outFadeDb = db(
      (await amplitude(mixed, 880, 129600)) / (await amplitude(toneCRef, 880, 129600)),
    );
    h.measurements.twoTone = { toneDb, outFadeDb };
    expect(Math.abs(toneDb + 12)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(outFadeDb - (-12 + db(0.25)))).toBeLessThanOrEqual(0.5);
  }, 180000);
  it('ducking keys only audible marked dialogue; unmarked or muted audio never ducks music', async () => {
    const d = audioDocument();
    d.clips[1]!.segmentId = 'tone_c';
    d.clips[1]!.durationFrames = '120';
    d.clips[1]!.sourceOutPTS = '192000';
    d.clips[0]!.startFrame = '30';
    d.clips[0]!.durationFrames = '30';
    d.clips[0]!.sourceOutPTS = '48000';
    d.clips[0]!.audioRole = 'dialogue';
    d.tracks[0]!.audioRole = 'dialogue';
    d.clips[1]!.audioRole = 'music';
    d.tracks[1]!.audioRole = 'music';
    d.ducking = [
      {
        id: 'duck',
        enabled: true,
        dialogueSources: [{ kind: 'track', id: d.tracks[0]!.id }],
        destinations: [{ kind: 'track', id: d.tracks[1]!.id }],
        profile: {
          id: 'v1',
          version: 1,
          thresholdDb: -36,
          ratio: 8,
          attackMs: 5,
          releaseMs: 50,
          rangeDb: 18,
        },
      },
    ];
    const results: Record<string, number[]> = {};
    for (const variant of ['audible', 'muted', 'unmarked'] as const) {
      const doc = structuredClone(d);
      if (variant === 'muted') doc.tracks[0]!.muted = true;
      if (variant === 'unmarked') {
        doc.ducking = [];
        doc.clips[0]!.audioRole = 'source';
        doc.tracks[0]!.audioRole = 'source';
      }
      const s = localSpec(doc, { outputRole: 'audio_bed' }).spec,
        pcm = await h.pcm(await render(s, audioFiles(s)), `${variant}.pcm`);
      results[variant] = await Promise.all(
        [24000, 72000, 144000].map((start) => amplitude(pcm, 880, start)),
      );
    }
    h.measurements.ducking = results;
    expect(db(results.audible![1]! / results.unmarked![1]!)).toBeLessThan(-3);
    for (const i of [0, 2])
      expect(Math.abs(db(results.audible![i]! / results.unmarked![i]!))).toBeLessThanOrEqual(0.5);
    expect(Math.abs(db(results.muted![1]! / results.unmarked![1]!))).toBeLessThanOrEqual(0.5);
  }, 180000);
  it('audio crossfade preserves exact total sample span and overlaps both tones across the cut', async () => {
    const d = audioDocument(),
      a = d.clips[0]!,
      b = d.clips[1]!;
    b.trackId = a.trackId;
    d.tracks = d.tracks.slice(0, 1);
    b.segmentId = 'tone_c';
    a.sourceInPTS = '48000';
    a.sourceOutPTS = '120000';
    a.durationFrames = '45';
    b.sourceInPTS = '120000';
    b.sourceOutPTS = '192000';
    b.durationFrames = '45';
    b.startFrame = '45';
    d.transitions = [
      {
        id: 'cross',
        kind: 'audio_crossfade',
        fromClipId: a.id,
        toClipId: b.id,
        durationSamples: '4800',
        fromHandleSamples: '4800',
        toHandleSamples: '4800',
        curve: 'equal_power',
      },
    ];
    const s = localSpec(d, { outputRole: 'audio_bed' }).spec,
      pcm = await h.pcm(await render(s, audioFiles(s)), 'cross.pcm');
    const metrics = await pcmMetrics(pcm),
      f440 = await amplitude(pcm, 440, 70800, 2400),
      f880 = await amplitude(pcm, 880, 70800, 2400);
    h.measurements.crossfade = { metrics, f440, f880 };
    expect(metrics.samples).toBe(144000);
    expect(f440).toBeGreaterThan(0.01);
    expect(f880).toBeGreaterThan(0.01);
  }, 180000);
  for (const role of ['muxed', 'video_only', 'audio_bed', 'dialogue_key'] as const)
    it(`${role}: video-only timeline has exact background/silence padding beyond extent`, async () => {
      const d = coreDocument(1);
      d.clips[0]!.durationFrames = '60';
      d.clips[0]!.sourceOutPTS = '60';
      const s = localSpec(d, {
        outputRole: role,
        renderRange: { startFrame: '10', endFrame: '75' },
      }).spec;
      const out = await render(
          s,
          Object.fromEntries(s.sources.map((pin) => [pin.assetId, h.fixture('frame-offset.mp4')])),
        ),
        p = await h.probe(out);
      const video = p.streams.find((st) => st.codec_type === 'video'),
        audio = p.streams.find((st) => st.codec_type === 'audio');
      if (role === 'audio_bed' || role === 'dialogue_key') expect(video).toBeUndefined();
      else {
        expect(video?.nb_read_frames).toBe('65');
        const rgb = await h.rgb(out, [0, 49, 50, 64], `${role}.rgb`);
        for (const [i, n] of [
          [0, 10],
          [1, 59],
        ]) {
          const expected = [16 + 30 * (n! % 8), 16 + 30 * Math.floor(n! / 8), 160];
          rgb[i!]!.forEach((v, c) => expect(Math.abs(v - expected[c]!)).toBeLessThanOrEqual(12));
        }
        expect(
          rgb
            .slice(2)
            .flat()
            .every((v) => v <= 2),
        ).toBe(true);
      }
      if (role === 'video_only') expect(audio).toBeUndefined();
      else {
        const pcm = await h.pcm(out, `${role}.pcm`),
          metrics = await pcmMetrics(pcm);
        expect(metrics.samples).toBe(104000);
        expect(metrics.peak).toBe(0);
      }
      h.measurements[role] = { streams: p.streams };
    }, 180000);
  it('audio-only timeline emits background picture and ordinary gaps remain silent and black', async () => {
    const d = audioDocument();
    d.clips = d.clips.slice(0, 1);
    d.tracks = d.tracks.slice(0, 1);
    d.clips[0]!.startFrame = '30';
    d.clips[0]!.durationFrames = '30';
    d.clips[0]!.sourceOutPTS = '48000';
    const s = localSpec(d, { renderRange: { startFrame: '0', endFrame: '90' } }).spec;
    const out = await render(s, audioFiles(s)),
      p = await h.probe(out),
      rgb = await h.rgb(out, [0, 45, 89], 'audio-only.rgb');
    expect(p.streams.find((st) => st.codec_type === 'video')?.nb_read_frames).toBe('90');
    expect(rgb.flat().every((v) => v <= 2)).toBe(true);
    const pcm = await h.pcm(out, 'audio-only.pcm');
    expect((await pcmMetrics(pcm, 0, 24000)).peak).toBe(0);
    expect((await pcmMetrics(pcm, 72000, 4800)).rms).toBeGreaterThan(0.01);
    expect((await pcmMetrics(pcm, 120000, 24000)).peak).toBe(0);
    const video = localSpec(d, { outputRole: 'video_only' }).spec,
      vo = await render(video, audioFiles(video));
    expect((await h.probe(vo)).streams.map((st) => st.codec_type)).toEqual(['video']);
  }, 180000);
  it('stacked video uses track order and opacity fades to reveal the lower layer', async () => {
    const d = coreDocument(2);
    for (const c of d.clips) {
      c.durationFrames = '30';
      c.sourceOutPTS = String(Number(c.sourceInPTS) + 30);
    }
    d.clips[1]!.sourceInPTS = '30';
    d.clips[1]!.sourceOutPTS = '60';
    d.clips[1]!.opacityFades.in = { length: '15', unit: 'frames', curve: 'linear' };
    const s = localSpec(d, { outputRole: 'video_only' }).spec,
      out = await render(
        s,
        Object.fromEntries(s.sources.map((pin) => [pin.assetId, h.fixture('frame-zero.mp4')])),
      );
    const rgb = await h.rgb(out, [0, 29], 'layers.rgb');
    const expected = [
      [16, 16, 160],
      [106, 226, 160],
    ];
    rgb.forEach((r, i) =>
      r.forEach((v, c) => expect(Math.abs(v - expected[i]![c]!)).toBeLessThanOrEqual(12)),
    );
  }, 180000);
  it('equal-power opacity and track fades use the authored curve and global timeline clock', async () => {
    const d = coreDocument(1),
      clip = d.clips[0]!;
    clip.durationFrames = '30';
    clip.sourceOutPTS = '30';
    clip.opacityFades.in = { length: '15', unit: 'frames', curve: 'equal_power' };
    let s = localSpec(d, { outputRole: 'video_only' }).spec;
    const files = Object.fromEntries(
      s.sources.map((pin) => [pin.assetId, h.fixture('frame-zero.mp4')]),
    );
    const out = await render(s, files),
      rgb = await h.rgb(out, [0, 7, 29], 'power-opacity.rgb');
    expect(rgb[0]!.every((v) => v <= 2)).toBe(true);
    expect(Math.abs(rgb[1]![2]! - 160 * Math.sin(((Math.PI / 2) * 7) / 15))).toBeLessThanOrEqual(
      12,
    );
    expect(Math.abs(rgb[2]![2]! - 160)).toBeLessThanOrEqual(12);
    clip.opacityFades.in = null;
    clip.startFrame = '30';
    d.tracks[0]!.opacityFades.in = { length: '15', unit: 'frames', curve: 'linear' };
    s = localSpec(d, { outputRole: 'video_only' }).spec;
    const shifted = await render(s, files),
      onset = await h.rgb(shifted, [30], 'global-opacity.rgb');
    expect(Math.abs(onset[0]![2]! - 160)).toBeLessThanOrEqual(12);
  }, 180000);
});
