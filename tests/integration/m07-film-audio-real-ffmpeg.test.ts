import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { realFilmFixture } from '../helpers/film-render-real';
import {
  addRealFilmMusic,
  renderRealFilm,
  currentRealFilm,
  useTwoShotScene24,
} from '../helpers/film-audio-real';
import { FilmRenderProbe } from '../helpers/film-render-probe';
import type { FilmRenderSpecV1 } from '../../packages/contracts/src/editor-render';
const directory = process.env.ECHOO_FFMPEG_DIR;
describe.skipIf(!directory)('M07 product Film independent audio oracle — real FFmpeg', () => {
  for (const fps of [24, 25, 30, 50, 60])
    it(`${fps} fps: three Scenes, a gap, Film-time music/fades, independent sum and final A/V joins`, async () => {
      const f = await realFilmFixture(directory!, fps, 3);
      try {
        const shotPins = fps === 24 ? await useTwoShotScene24(f) : [];
        if (fps === 24) expect(shotPins).toHaveLength(2);
        const refs = currentRealFilm(f).refs;
        f.edit(f.film.timelineId, [
          ...refs.map((ref) => ({ kind: 'removeSceneRef' as const, refId: ref.refId })),
          ...refs.map((ref, index) => ({
            kind: 'insertSceneRef' as const,
            refId: ref.refId,
            pin: ref.pin,
            startFrame: String(index * fps + (index ? 2 : 0)),
          })),
        ]);
        const frames = 3 * fps + 2,
          music = await addRealFilmMusic(f, frames, fps),
          bed = await renderRealFilm(f, directory!, 'audio_bed', `oracle-bed-${fps}`),
          spec = bed.spec as FilmRenderSpecV1,
          reference = Buffer.alloc(music.samples * 8);
        for (const span of spec.spans) {
          if (span.kind !== 'scene') continue;
          const part = spec.parts[span.bedPart]!,
            asset = f.port.renderPartAsset(part.digest, 'audio_bed')!,
            file = await f.assets.managedAssetPath(asset.internalRelativePath),
            pcm = await readFile(await f.harness.pcm(file, `oracle-part-${fps}-${span.refId}.pcm`));
          pcm.copy(reference, ((Number(span.startFrame) * 48000) / fps) * 8);
        }
        let maxDiff = 0,
          joinDiff = 0;
        const joins = spec.spans
          .filter((span) => span.kind === 'scene')
          .map((span) => (Number(span.startFrame) * 48000) / fps);
        for (let n = 0; n < music.samples; n++) {
          const envelope =
            (music.fadeInSamples ? Math.min(1, n / music.fadeInSamples) : 1) *
            (music.fadeOutSamples ? Math.min(1, (music.samples - n) / music.fadeOutSamples) : 1) *
            music.gain;
          for (let c = 0; c < 2; c++) {
            const offset = n * 8 + c * 4,
              expected = reference.readFloatLE(offset) + music.pcm.readFloatLE(offset) * envelope;
            reference.writeFloatLE(expected, offset);
            const diff = Math.abs(bed.pcm.readFloatLE(offset) - expected);
            maxDiff = Math.max(maxDiff, diff);
            if (joins.some((join) => Math.abs(n - join) <= 96)) joinDiff = Math.max(joinDiff, diff);
          }
        }
        expect(bed.pcm.length).toBe(music.samples * 8);
        expect(maxDiff).toBeLessThanOrEqual(1e-6);
        expect(joinDiff).toBeLessThanOrEqual(1e-6);
        const mux = await renderRealFilm(f, directory!, 'muxed', `oracle-mux-${fps}`),
          inspection = await f.harness.tooling.inspectRender(directory!, mux.file),
          rgb = await new FilmRenderProbe(f.harness).rgbAll(mux.file, `oracle-${fps}.rgb`);
        expect(rgb).toHaveLength(frames);
        expect(inspection.decodedSamples).toBe(music.samples);
        expect(Math.abs(inspection.firstAudioTime!)).toBeLessThanOrEqual(0.001);
        let maxRgb = 0;
        for (let frame = 0; frame < frames; frame++) {
          const gap = frame >= fps && frame < fps + 2,
            index = frame < fps ? 0 : frame < 2 * fps + 2 ? 1 : 2,
            local = frame - (index * fps + (index ? 2 : 0)),
            color = gap
              ? [0, 0, 0]
              : [
                  16 + 30 * (local % 8),
                  16 + 30 * Math.floor(local / 8),
                  80 + 40 * (fps === 24 && index === 0 && local >= 12 ? 1 : index),
                ];
          for (let c = 0; c < 3; c++)
            maxRgb = Math.max(maxRgb, Math.abs(rgb[frame]![c]! - color[c]!));
        }
        expect(maxRgb).toBeLessThanOrEqual(12);
        const lags: number[] = [];
        for (const join of joins.slice(1)) {
          let best = -Infinity,
            lag = 0;
          for (let shift = -48; shift <= 48; shift++) {
            let dot = 0,
              energy = 0,
              expectedEnergy = 0;
            for (let n = join - 960; n < join + 960; n++) {
              const expected = reference.readFloatLE(n * 8),
                actual = mux.pcm.readFloatLE((n + shift) * 8);
              dot += expected * actual;
              energy += actual * actual;
              expectedEnergy += expected * expected;
            }
            const corr = dot / Math.sqrt(energy * expectedEnergy);
            if (corr > best) {
              best = corr;
              lag = shift;
            }
          }
          lags.push(lag);
          expect(Math.abs(lag)).toBeLessThanOrEqual(48);
        }
        expect(Math.abs(lags.at(-1)! - lags[0]!)).toBeLessThanOrEqual(48);
        await writeFile(
          path.resolve(`tmp/wave2-product-oracle-${fps}.json`),
          JSON.stringify(
            {
              fps,
              twoShotScene: fps === 24,
              frames,
              samples: music.samples,
              maxDiff,
              joinDiff,
              maxRgb,
              lags,
              firstAudioTime: inspection.firstAudioTime,
            },
            null,
            2,
          ),
        );
      } finally {
        await f.close();
      }
    }, 600000);
  it('W8 Scene dialogue key ducks only Film music; key-only null is bit-identical to the bed without the key', async () => {
    const f = await realFilmFixture(directory!, 30, 3);
    try {
      const document = currentRealFilm(f),
        ref = document.refs[1]!,
        clip = f.documents[1]!.clips[0]!;
      f.edit(ref.pin.timelineId, [
        { kind: 'setAudioRole', target: { kind: 'clip', id: clip.id }, audioRole: 'dialogue' },
      ]);
      f.edit(f.film.timelineId, [
        {
          kind: 'updateSceneRefPin',
          refId: ref.refId,
          oldPin: ref.pin,
          newPin: { ...ref.pin, timelineRevision: 3 },
        },
      ]);
      const music = await addRealFilmMusic(f, 90, 30, 0, false),
        baseline = await renderRealFilm(f, directory!, 'audio_bed', 'w8-base'),
        route = {
          id: 'real_scene_duck',
          enabled: true,
          dialogueSources: [],
          sceneDialogueRefIds: [ref.refId],
          destinations: [{ kind: 'track' as const, id: music.track.id }],
          profile: {
            id: 'duck',
            version: 1,
            thresholdDb: -45,
            ratio: 8,
            attackMs: 5,
            releaseMs: 50,
            rangeDb: 18,
          },
        };
      f.edit(f.film.timelineId, [{ kind: 'setDucking', route }]);
      const ducked = await renderRealFilm(f, directory!, 'audio_bed', 'w8-duck');
      f.edit(f.film.timelineId, [
        {
          kind: 'setMix',
          target: { kind: 'clip', id: music.clip.id },
          mix: {
            gainDb: 0,
            muted: true,
            fades: { in: null, out: null },
            opacityFades: { in: null, out: null },
          },
        },
      ]);
      const keyNull = await renderRealFilm(f, directory!, 'audio_bed', 'w8-null-key');
      f.edit(f.film.timelineId, [{ kind: 'setDucking', route: { ...route, enabled: false } }]);
      const noKey = await renderRealFilm(f, directory!, 'audio_bed', 'w8-null-no-key');
      expect(keyNull.pcm.equals(noKey.pcm)).toBe(true);
      const ratio = (from: number) => {
        let base = 0,
          duck = 0;
        for (let n = from; n < from + 4800; n++) {
          const bed = noKey.pcm.readFloatLE(n * 8);
          base += (baseline.pcm.readFloatLE(n * 8) - bed) ** 2;
          duck += (ducked.pcm.readFloatLE(n * 8) - bed) ** 2;
        }
        return Math.sqrt(duck / base);
      };
      const before = ratio(19200),
        on = ratio(67200),
        after = ratio(120000);
      expect(before).toBeCloseTo(1, 3);
      expect(on).toBeLessThan(0.8);
      expect(after).toBeCloseTo(1, 3);
      expect(
        (ducked.spec as FilmRenderSpecV1).parts.filter((p) => p.role === 'dialogue_key'),
      ).toHaveLength(1);
      await writeFile(
        path.resolve('tmp/wave2-product-w8.json'),
        JSON.stringify({ before, on, after, keyNullBitIdentical: true }, null, 2),
      );
    } finally {
      await f.close();
    }
  }, 600000);
});
