import type { PreviewAudioExtraction } from '../../packages/contracts/src/preview-audio';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  MEDIA_TOOLING_CHANGED,
  MediaToolingError,
  type MediaProbeRun,
  type MediaToolingIdentity,
  type MediaToolingPort,
  type MediaToolingReadiness,
} from '../../packages/contracts/src/media-tooling';
import {
  MEDIA_PROBE_PROFILE_DIGEST,
  parseFfprobeDocument,
} from '../../packages/domain/src/media-probe';

/** Recorded ffprobe JSON for synthetic media (tests/fixtures/media-probe). */
export function recordedFfprobe(name: 'cfr' | 'neg' | 'nonzero' | 'vfr'): unknown {
  return JSON.parse(
    readFileSync(path.join(__dirname, '..', 'fixtures', 'media-probe', `${name}.json`), 'utf8'),
  ) as unknown;
}

export const fakeToolIdentity: MediaToolingIdentity = {
  ffmpeg: { sha256: '1'.repeat(64), version: '2026-10-15-git-fake', architecture: 'x64' },
  ffprobe: { sha256: '2'.repeat(64), version: '2026-10-15-git-fake', architecture: 'x64' },
  buildConfiguration: '--enable-gpl --enable-version3',
  licence: 'gpl_v3',
  encoders: ['aac', 'libx264'],
  filters: ['blackdetect'],
  toolDigest: 'd'.repeat(64),
};

/**
 * A fake paired-binary adapter: no process, no file. `next` decides what the next probe observes;
 * `changed` simulates a replaced binary at the next identity recheck.
 */
export class FakeMediaTooling implements MediaToolingPort {
  public readonly calls: string[] = [];
  public next: () => MediaProbeRun = () => this.recorded('cfr');
  public changed = false;
  public readinessFor: (directory: string) => MediaToolingReadiness = () => ({
    state: 'ready',
    reason: null,
    checkedAt: '2026-10-17T00:00:00.000Z',
    identity: fakeToolIdentity,
    diagnostic: null,
  });
  private readonly checks = new Map<string, MediaToolingReadiness>();

  public recorded(name: 'cfr' | 'neg' | 'nonzero' | 'vfr'): MediaProbeRun {
    const outcome = parseFfprobeDocument(recordedFfprobe(name), {
      profileDigest: MEDIA_PROBE_PROFILE_DIGEST,
      toolDigest: fakeToolIdentity.toolDigest,
    });
    return outcome.status === 'supported'
      ? { status: 'supported', reason: null, probe: outcome.probe }
      : { status: 'unsupported', reason: outcome.reason, probe: outcome.probe };
  }

  public async check(directory: string) {
    this.calls.push(`check:${directory}`);
    const readiness = this.readinessFor(directory);
    this.checks.set(directory, readiness);
    return readiness;
  }

  public cached(directory: string) {
    return this.checks.get(directory) ?? null;
  }

  public async verify(directory: string) {
    this.calls.push(`verify:${directory}`);
    const readiness = this.checks.get(directory);
    if (this.changed) {
      this.checks.set(directory, {
        state: 'unsupported_build',
        reason: 'identity_changed',
        checkedAt: '2026-10-17T00:00:00.000Z',
        identity: null,
        diagnostic: null,
      });
      throw new MediaToolingError(MEDIA_TOOLING_CHANGED);
    }
    if (!readiness?.identity) throw new MediaToolingError('MEDIA_TOOLING_MISSING');
    return readiness.identity;
  }

  public async probe(directory: string, absoluteMediaPath: string) {
    await this.verify(directory);
    this.calls.push(`probe:${absoluteMediaPath}`);
    return this.next();
  }
  /** Synthetic-only PCM clock; real decoding/parity remains covered by the FFmpeg adapter. */
  public async extractPreviewAudio(input: PreviewAudioExtraction): Promise<Uint8Array> {
    input.signal.throwIfAborted();
    await this.verify(input.directory);
    input.signal.throwIfAborted();
    const seconds = input.chunkDurationSec ?? 10;
    if (
      !Number.isSafeInteger(input.chunkIndex) ||
      input.chunkIndex < 0 ||
      (seconds !== 1 && seconds !== 10) ||
      input.chunkIndex * seconds > 7200
    )
      throw new MediaToolingError('INVALID_INPUT');
    const rate = 48000,
      channels = 2,
      frames = rate * seconds,
      bytesPerFrame = channels * 2,
      firstSample = input.chunkIndex * frames;
    const wav = Buffer.alloc(44 + frames * bytesPerFrame);
    wav.write('RIFF', 0);
    wav.writeUInt32LE(wav.length - 8, 4);
    wav.write('WAVE', 8);
    wav.write('fmt ', 12);
    wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(1, 20); // Signed PCM16, matching the production WAV wire format.
    wav.writeUInt16LE(channels, 22);
    wav.writeUInt32LE(rate, 24);
    wav.writeUInt32LE(rate * bytesPerFrame, 28);
    wav.writeUInt16LE(bytesPerFrame, 32);
    wav.writeUInt16LE(16, 34);
    wav.write('data', 36);
    wav.writeUInt32LE(frames * bytesPerFrame, 40);
    const name = path.basename(input.absoluteMediaPath);
    const frequency = name.includes('playback-b')
      ? 0
      : name.includes('playback-c')
        ? 880
        : name.includes('playback-end')
          ? 660
          : 440;
    for (let frame = 0; frame < frames; frame++) {
      const sample = Math.round(
        0.02 * 32767 * Math.sin((2 * Math.PI * frequency * (firstSample + frame)) / rate),
      );
      const offset = 44 + frame * bytesPerFrame;
      wav.writeInt16LE(sample, offset);
      wav.writeInt16LE(sample, offset + 2);
    }
    input.signal.throwIfAborted();
    return wav;
  }
}
