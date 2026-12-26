import { measureRealFilm300 } from '../helpers/film-render-metrics';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { filmRenderFixture } from '../helpers/film-render';
import { RenderG1 } from '../helpers/render-g1';
import { StudioRenderService } from '../../packages/application/src/studio-render';
import { LocalRenderSupervisor } from '../../apps/control-plane/src/local-render';
import { isFilmRenderSpec } from '../../packages/contracts/src/editor-render';
import { realFilmFixture } from '../helpers/film-render-real';
import { multitrackEditorDocument } from '../helpers/editor';
import { FilmRenderProbe } from '../helpers/film-render-probe';
import { pcmMetrics } from '../helpers/render-g1';
import type { FilmDocumentV1 } from '../../packages/contracts/src/studio-editor';

const directory = process.env.ECHOO_FFMPEG_DIR;
describe.skipIf(!directory)('M07 staged Film product render — real FFmpeg', () => {
  it('300 distinct one-second Scene pins complete the production part queue, final mux and exact lineage', async () => {
    const start = performance.now(),
      f = await realFilmFixture(directory!, 30, 300);
    try {
      await measureRealFilm300(f, directory!, performance.now() - start);
    } finally {
      await f.close();
    }
    // New c4 proof budget: 600 real D9-verified encodes plus final QC; no historical timeout changes.
  }, 5400000);
  for (const fps of [24, 25, 30, 50, 60])
    it(`product ${fps} fps: leading/middle/trailing frame gaps, exact picture and zero PCM gaps`, async () => {
      const f = await realFilmFixture(directory!, fps);
      try {
        const document = f.h.store.editorRead({ kind: 'film', id: f.film.timelineId })!.data
            .document as FilmDocumentV1,
          template = multitrackEditorDocument(3),
          track = { ...template.tracks[2]!, id: 'film_audio_tail', audioRole: 'music' as const },
          clip = {
            ...template.clips[2]!,
            id: 'silent_tail',
            trackId: track.id,
            segmentId: f.sources[0]!.segmentId,
            sourceInPTS: '0',
            sourceOutPTS: f.sources[0]!.firstFrameEnd,
            startFrame: String(2 * fps + 2),
            durationFrames: '1',
            streams: [f.sources[0]!.probe.streams.find((s) => s.kind === 'audio')!.index],
            muted: true,
            audioRole: 'music' as const,
          };
        f.edit(f.film.timelineId, [
          ...document.refs.map((ref) => ({ kind: 'removeSceneRef' as const, refId: ref.refId })),
          { kind: 'insertSceneRef', refId: 'gap_scene_0', pin: f.pins[0]!, startFrame: '1' },
          {
            kind: 'insertSceneRef',
            refId: 'gap_scene_1',
            pin: f.pins[1]!,
            startFrame: String(fps + 2),
          },
          { kind: 'addTrack', track },
          { kind: 'insert', clip, mode: 'overwrite', rippleTrackIds: [], overwriteClipIds: [] },
        ]);
        const service = new StudioRenderService(
            f.port,
            f.editor,
            f.harness.tooling,
            () => directory!,
            f.assets,
          ),
          supervisor = new LocalRenderSupervisor(
            f.port,
            service,
            f.harness.tooling,
            f.assets,
            f.workRoot,
            { clock: f.clock, scheduler: f.scheduler },
          );
        const prepared = await service.prepare(f.request()),
          job = await service.submit({ specDigest: prepared.specDigest });
        for (let i = 0; i < 5; i++) expect(await supervisor.processNext()).toBe(true);
        const completed = f.port.getRenderJob(job.id)!;
        await writeFile(
          path.resolve(`tmp/wave2-real-film-gap-${fps}.json`),
          JSON.stringify({ job: completed }, null, 2),
        );
        expect(completed.state).toBe('completed');
        const fileRow = f.h.db
            .prepare('SELECT internal_relative_path FROM studio_derived_assets WHERE id=?')
            .get(completed.assetId)!,
          file = await f.assets.managedAssetPath(String(fileRow.internal_relative_path)),
          probe = await f.harness.probe(file),
          rgb = await new FilmRenderProbe(f.harness).rgbAll(file, `gap-${fps}.rgb`),
          frames = 2 * fps + 3;
        expect(probe.streams.find((s) => s.codec_type === 'video')!.nb_read_frames).toBe(
          String(frames),
        );
        expect(rgb).toHaveLength(frames);
        for (let n = 0; n < frames; n++) {
          const gap = n === 0 || n === fps + 1 || n === 2 * fps + 2,
            index = n <= fps ? 0 : 1,
            local = n - (index === 0 ? 1 : fps + 2),
            color = gap
              ? [0, 0, 0]
              : [16 + 30 * (local % 8), 16 + 30 * Math.floor(local / 8), 80 + 40 * index];
          for (let c = 0; c < 3; c++)
            expect(Math.abs(rgb[n]![c]! - color[c]!)).toBeLessThanOrEqual(gap ? 2 : 12);
        }
        const bedPrepared = await service.prepare({ ...f.request(), outputRole: 'audio_bed' }),
          bedJob = await service.submit({ specDigest: bedPrepared.specDigest });
        expect(await supervisor.processNext()).toBe(true);
        const bed = f.port.getRenderJob(bedJob.id)!;
        expect(bed.state).toBe('completed');
        const bedRow = f.h.db
            .prepare('SELECT internal_relative_path FROM studio_derived_assets WHERE id=?')
            .get(bed.assetId)!,
          bedFile = await f.assets.managedAssetPath(String(bedRow.internal_relative_path)),
          pcm = await f.harness.pcm(bedFile, `gap-${fps}.pcm`),
          samples = (frames * 48000) / fps;
        expect((await pcmMetrics(pcm)).samples).toBe(samples);
        for (const frame of [0, fps + 1, 2 * fps + 2])
          expect((await pcmMetrics(pcm, (frame * 48000) / fps, 48000 / fps)).peak).toBe(0);
        const lineage = f.h.db
          .prepare('SELECT source_kind FROM studio_derived_asset_sources WHERE derived_asset_id=?')
          .all(completed.assetId);
        expect(lineage.filter((r) => r.source_kind === 'derived_asset')).toHaveLength(4);
        expect(lineage.filter((r) => r.source_kind === 'imported_media')).toHaveLength(1);
        await writeFile(
          path.resolve(`tmp/wave2-real-film-gap-${fps}.json`),
          JSON.stringify(
            {
              fps,
              frames,
              samples,
              gapPeak: 0,
              derivedLineage: 4,
              filmClipLineage: 1,
              completed: true,
            },
            null,
            2,
          ),
        );
      } finally {
        await f.close();
      }
    }, 600000);
  it('runs normal Scene video/bed parts and the Film mux through the production supervisor and adapter', async () => {
    const f = await filmRenderFixture(),
      h = await RenderG1.create(directory!);
    try {
      const render = h.tooling.render.bind(h.tooling);
      h.tooling.render = async (request) => {
        const result = await render(request);
        if (result.kind !== 'exited' || result.exitCode !== 0)
          await writeFile(
            path.resolve('tmp/wave2-real-film-diagnostic.json'),
            JSON.stringify(
              { result, arguments: request.arguments, filePlan: request.filePlan },
              null,
              2,
            ),
          );
        return result;
      };
      const service = new StudioRenderService(
          f.port,
          f.editor,
          h.tooling,
          () => directory!,
          f.assets,
        ),
        supervisor = new LocalRenderSupervisor(f.port, service, h.tooling, f.assets, f.workRoot, {
          clock: f.clock,
          scheduler: f.scheduler,
        });
      const prepared = await service.prepare(f.request()),
        spec = f.port.getRenderSpec(prepared.specDigest)!;
      expect(isFilmRenderSpec(spec)).toBe(true);
      const job = await service.submit({ specDigest: prepared.specDigest });
      for (let i = 0; i < 3; i++) expect(await supervisor.processNext()).toBe(true);
      const completed = f.port.getRenderJob(job.id)!;
      const evidence = {
        job: completed,
        events: f.h.db
          .prepare('SELECT kind,payload_json FROM studio_render_events ORDER BY rowid')
          .all(),
      };
      await mkdir(path.resolve('tmp'), { recursive: true });
      await writeFile(
        path.resolve('tmp/wave2-real-film-first.json'),
        JSON.stringify(evidence, null, 2),
      );
      expect(completed.state).toBe('completed');
      expect(completed.assetId).not.toBeNull();
      const storage = f.h.db
        .prepare('SELECT internal_relative_path FROM studio_derived_assets WHERE id=?')
        .get(completed.assetId)!;
      const output = await f.assets.managedAssetPath(String(storage.internal_relative_path)),
        probe = await h.probe(output),
        rgb = await h.rgb(output, [0, 29, 30, 59], 'product-first.rgb');
      expect(probe.streams.find((s) => s.codec_type === 'video')!.nb_read_frames).toBe('60');
      const expected = [0, 29, 30, 59];
      for (let i = 0; i < expected.length; i++) {
        const n = expected[i]!,
          color = [16 + 30 * (n % 8), 16 + 30 * Math.floor(n / 8), 160];
        for (let c = 0; c < 3; c++)
          expect(Math.abs(rgb[i]![c]! - color[c]!)).toBeLessThanOrEqual(12);
      }
    } finally {
      await h.cleanup();
      f.h.close();
    }
  }, 600000);
});
