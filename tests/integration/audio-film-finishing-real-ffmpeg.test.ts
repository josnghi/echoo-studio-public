import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { realFilmFixture } from '../helpers/film-render-real';
import {
  addRealFilmMusic,
  currentRealFilm,
  renderRealFilm,
  runRealFilmRender,
} from '../helpers/film-audio-real';
import { FilmRenderProbe } from '../helpers/film-render-probe';
import { EditorImportService } from '../../packages/application/src/editor-import';
import { EditorImportFiles } from '../../packages/asset-store/src/editor-import';
import { planImportedAudio } from '../../packages/contracts/src/editor-import-audio';
import { FILM_LOUDNESS_COMPILER_VERSION } from '../../packages/domain/src/render-loudness';

const directory = process.env.ECHOO_FFMPEG_DIR;
// Local-only Cowork MP4 with the observed hot AAC peak, or equivalent 30 fps test footage.
const footage = process.env.ECHOO_REAL_FILM_FOOTAGE;

it.skipIf(!directory || !footage)(
  'contains AAC true peaks on real Film footage and measures the stored encode',
  async () => {
    const f = await realFilmFixture(directory!, 30, 1, footage!);
    try {
      const before = await f.harness.tooling.measureAudioLoudness(directory!, footage!);
      expect(before.truePeakDbtp).toBeGreaterThan(-1.5);
      const rendered = await renderRealFilm(f, directory!, 'muxed', 'real-hot-film');
      const after = await f.harness.tooling.measureAudioLoudness(directory!, rendered.file);
      expect(rendered.job.audioReceipt?.finalLoudness).toEqual(after);
      expect(after.integratedLufs).toBeGreaterThanOrEqual(-15);
      expect(after.integratedLufs).toBeLessThanOrEqual(-13);
      expect(after.truePeakDbtp).not.toBeNull();
      expect(after.truePeakDbtp!).toBeLessThanOrEqual(-1.5);
    } finally {
      await f.close();
    }
  },
  180_000,
);

it.skipIf(!directory)(
  'records an over-ceiling encoded peak but does not publish the asset or export',
  async () => {
    const f = await realFilmFixture(directory!, 30, 1);
    try {
      const over = { integratedLufs: -15.45, truePeakDbtp: 0.5 };
      vi.spyOn(f.harness.tooling, 'measureAudioLoudness').mockResolvedValueOnce(over);
      const { job } = await runRealFilmRender(f, directory!, 'muxed');
      expect(job).toMatchObject({
        state: 'failed',
        safeErrorCode: 'render_true_peak_exceeded',
        assetId: null,
        exports: [],
        audioReceipt: { finalLoudness: over },
      });
    } finally {
      await f.close();
    }
  },
  90_000,
);

it.skipIf(!directory)(
  'imports, loops and meters a local bed, then exports the full mix and both join presets while the bed is soloed',
  async () => {
    const f = await realFilmFixture(directory!, 24, 3);
    try {
      const media = await f.harness.ffmpeg(
        [
          '-f',
          'lavfi',
          '-i',
          'sine=frequency=990:sample_rate=48000:duration=1.25',
          '-c:a',
          'pcm_s16le',
        ],
        'p2-bed.wav',
      );
      const bytes = await readFile(media);
      const port = f.h.store.editorImports();
      const service = new EditorImportService(
        port,
        new EditorImportFiles(
          path.join(f.h.dir, 'staging'),
          path.join(f.h.dir, 'assets'),
          (relative) => port.referenced(relative),
        ),
        f.harness.tooling,
        () => directory!,
      );
      const imported = await service.importMedia(
        {
          principal: 'local_browser',
          projectId: f.h.project.projectId,
          contentId: f.h.content.id,
          commandId: 'p2_import_music',
          originalBasename: 'p2-bed.wav',
          declaredMimeType: 'audio/wav',
        },
        (async function* () {
          yield bytes;
        })(),
      );
      const source = port.list(f.h.content.id).find((item) => item.sourceId === imported.sourceId);
      expect(source!.sha256).toBe(createHash('sha256').update(bytes).digest('hex'));
      expect(source!.durationMs).toBe(1250);
      expect(source!.probe.streams[0]!.sampleRate).toBe(48000);
      expect(source!.probe.audioLoudness?.integratedLufs).toBeLessThan(-10);
      const audio = source!.probe.streams[0]!;
      const voice = await addRealFilmMusic(f, 72, 24, 0, false);
      f.edit(f.film.timelineId, [
        {
          kind: 'setAudioRole',
          target: { kind: 'track', id: voice.track.id },
          audioRole: 'dialogue',
        },
        {
          kind: 'setAudioRole',
          target: { kind: 'clip', id: voice.clip.id },
          audioRole: 'dialogue',
        },
      ]);
      const root = currentRealFilm(f);
      f.h.store.editorCreate(
        {
          ...f.h.base,
          kind: 'segment',
          commandId: 'p2_music_segment',
          id: 'p2_music_segment',
          ownerId: 'owner',
          sourceId: source!.sourceId,
          sha256: source!.sha256,
          probeProfileDigest: source!.probe.profileDigest,
          inPTS: '0',
          outPTS: audio.endPTS!,
          timebase: audio.timebase,
          streams: [audio.index],
        },
        'p2_music',
      );
      let next = 0;
      const bed = planImportedAudio({
        document: root,
        source: source!,
        role: 'music',
        segmentId: 'p2_music_segment',
        segmentRevision: 1,
        startFrame: 0n,
        timelineEnd: 72n,
        film: true,
        bedFrames: 72n,
        id: () => `p2_audio_${++next}`,
      });
      const inserts = bed.operations.filter((op) => op.kind === 'insert');
      expect(inserts.map(({ clip }) => [clip.startFrame, clip.durationFrames])).toEqual([
        ['0', '30'],
        ['30', '30'],
        ['60', '12'],
      ]);
      expect(inserts[0]?.clip.fades.in?.length).toBe('12');
      expect(inserts[2]?.clip.fades.out?.length).toBe('6');
      f.edit(f.film.timelineId, [
        ...bed.operations,
        {
          kind: 'setFilmAudioFinishing',
          settings: {
            defaultTransition: 'dissolve',
            soloTrackIds: [bed.trackId],
            joins: [
              { fromRefId: root.refs[1]!.refId, toRefId: root.refs[2]!.refId, preset: 'fadeblack' },
            ],
          },
        },
      ]);
      const result = await renderRealFilm(f, directory!, 'muxed', 'p2-finishing');
      expect(result.spec.compilerVersion).toBe(FILM_LOUDNESS_COMPILER_VERSION);
      const receipt = result.job.audioReceipt!;
      expect(receipt.tracks).toEqual([
        { trackId: voice.track.id, peakDbfs: expect.any(Number) },
        { trackId: bed.trackId, peakDbfs: expect.any(Number) },
      ]);
      // Project ten cycles or more of each tone in Scene 1 onto its frequency after AAC decoding.
      // Scene source is 330 Hz, dialogue 770 Hz and the soloed music bed 990 Hz.
      for (const hz of [330, 770, 990]) {
        let sine = 0;
        let cosine = 0;
        for (let n = 24000; n < 38400; n++) {
          const sample = result.pcm.readFloatLE(n * 8);
          const phase = (2 * Math.PI * hz * n) / 48000;
          sine += sample * Math.sin(phase);
          cosine += sample * Math.cos(phase);
        }
        expect(
          (2 * Math.hypot(sine, cosine)) / 14400,
          `${hz} Hz in the exported mix`,
        ).toBeGreaterThan(0.005);
      }
      const loudness = receipt.finalLoudness;
      expect(loudness.integratedLufs).not.toBeNull();
      expect(Math.abs(loudness.integratedLufs! + 14)).toBeLessThanOrEqual(1);
      expect(loudness.truePeakDbtp).not.toBeNull();
      expect(loudness.truePeakDbtp!).toBeLessThanOrEqual(-1.5);
      const rgb = await new FilmRenderProbe(f.harness).rgbAll(result.file, 'p2-finishing.rgb');
      expect(rgb).toHaveLength(72);
      expect(Math.max(...rgb[48]!)).toBeLessThan(80);
      console.info('Film fixture audio receipt', receipt);
    } finally {
      await f.close();
    }
  },
  180000,
);
