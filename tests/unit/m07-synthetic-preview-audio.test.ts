import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { FakeMediaTooling } from '../helpers/media-tooling';
import { SyntheticFootageTooling } from '../helpers/m07-footage-tooling';
import type { PreviewAudioExtraction } from '../../packages/contracts/src/preview-audio';

const request = (chunkIndex: number, seconds: 1 | 10): PreviewAudioExtraction => ({
  directory: 'synthetic-tool-pair',
  managedRoot: 'synthetic-assets',
  absoluteMediaPath: 'take_playback-a.mp4',
  chunkIndex,
  chunkDurationSec: seconds,
  signal: new AbortController().signal,
});
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

describe('synthetic preview PCM compatibility', () => {
  it('emits stereo 48kHz PCM16 WAV and identical samples for overlapping 1s/10s windows', async () => {
    const tools = new FakeMediaTooling();
    await tools.check('synthetic-tool-pair');
    const ten = await tools.extractPreviewAudio(request(0, 10));
    const one = await tools.extractPreviewAudio(request(3, 1));
    const header = new DataView(ten.buffer, ten.byteOffset, 44);
    expect(new TextDecoder().decode(ten.subarray(0, 4))).toBe('RIFF');
    expect(new TextDecoder().decode(ten.subarray(8, 12))).toBe('WAVE');
    expect(header.getUint16(20, true)).toBe(1);
    expect(header.getUint16(22, true)).toBe(2);
    expect(header.getUint32(24, true)).toBe(48000);
    expect(header.getUint16(34, true)).toBe(16);
    expect(header.getUint32(40, true)).toBe(480000 * 4);
    expect(one.byteLength).toBe(44 + 48000 * 4);
    expect(ten.byteLength).toBeLessThanOrEqual(1921000);
    expect(digest(one.subarray(44))).toBe(
      digest(ten.subarray(44 + 3 * 48000 * 4, 44 + 4 * 48000 * 4)),
    );
    const nextTen = await tools.extractPreviewAudio(request(1, 10));
    const nextOne = await tools.extractPreviewAudio(request(10, 1));
    expect(digest(nextOne.subarray(44))).toBe(digest(nextTen.subarray(44, 44 + 48000 * 4)));
  });

  it('inherits valid PCM in the footage adapter with distinct fixture tones and silent b', async () => {
    const tools = new SyntheticFootageTooling();
    await tools.check('synthetic-tool-pair');
    const tone = await tools.extractPreviewAudio({
      ...request(0, 1),
      absoluteMediaPath: 'take_playback-c.mp4',
    });
    const view = new DataView(tone.buffer, tone.byteOffset + 44);
    let real = 0,
      imaginary = 0,
      wrongReal = 0,
      wrongImaginary = 0;
    for (let n = 0; n < 48000; n++) {
      const sample = view.getInt16(n * 4, true) / 32768;
      expect(view.getInt16(n * 4 + 2, true) / 32768).toBe(sample);
      real += sample * Math.cos((2 * Math.PI * 880 * n) / 48000);
      imaginary += sample * Math.sin((2 * Math.PI * 880 * n) / 48000);
      wrongReal += sample * Math.cos((2 * Math.PI * 440 * n) / 48000);
      wrongImaginary += sample * Math.sin((2 * Math.PI * 440 * n) / 48000);
    }
    expect((2 * Math.hypot(real, imaginary)) / 48000).toBeCloseTo(0.02, 4);
    expect((2 * Math.hypot(wrongReal, wrongImaginary)) / 48000).toBeLessThan(1e-6);
    const silent = await tools.extractPreviewAudio({
      ...request(0, 1),
      absoluteMediaPath: 'take_playback-b.mp4',
    });
    expect(silent.subarray(44).every((byte) => byte === 0)).toBe(true);
  });

  it('honors abort and the existing fake binary-identity refusal', async () => {
    const tools = new FakeMediaTooling();
    await tools.check('synthetic-tool-pair');
    const controller = new AbortController();
    controller.abort();
    const calls = [...tools.calls];
    await expect(
      tools.extractPreviewAudio({ ...request(0, 1), signal: controller.signal }),
    ).rejects.toHaveProperty('name', 'AbortError');
    expect(tools.calls).toEqual(calls);
    tools.changed = true;
    await expect(tools.extractPreviewAudio(request(0, 1))).rejects.toHaveProperty(
      'code',
      'MEDIA_TOOLING_CHANGED',
    );
  });
});
