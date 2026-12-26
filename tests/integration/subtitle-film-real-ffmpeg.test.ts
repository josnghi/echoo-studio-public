import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, it } from 'vitest';
import { realFilmFixture } from '../helpers/film-render-real';
import { renderRealFilm } from '../helpers/film-audio-real';
import { RenderExporter } from '../../apps/control-plane/src/render-export';
import { StudioRenderService } from '../../packages/application/src/studio-render';
import { FILM_LOUDNESS_COMPILER_VERSION } from '../../packages/domain/src/render-loudness';

const directory = process.env.ECHOO_FFMPEG_DIR;

it.skipIf(!directory)(
  'burns Vietnamese subtitles onto Film and publishes a collision-safe SRT beside the MP4',
  async () => {
    const f = await realFilmFixture(directory!, 24, 2);
    const folder = path.join(f.h.dir, 'delivery');
    try {
      await mkdir(folder);
      f.h.store.setStudioProjectStorage({
        projectId: f.h.project.projectId,
        mediaOutputFolder: folder,
        autoExportGeneratedMedia: false,
        expectedRevision: 1,
      });
      const id = f.film.timelineId;
      const head = f.h.store.editorRead({ kind: 'timeline', id })!;
      f.h.store.editorCommand(
        {
          schemaVersion: 1,
          actorKind: 'person',
          commandId: 'p2_set_subtitles',
          timelineId: id,
          expectedTimelineRevision: head.revision,
          expectedHistoryCursorId: head.data.history_cursor_id as string | null,
          operations: [
            {
              kind: 'setFilmSubtitles',
              subtitles: {
                burnIn: true,
                cues: [
                  { id: 'caption', startFrame: '6', endFrame: '21', text: 'Tiếng Việt rõ dấu' },
                ],
              },
            },
          ],
        },
        'subtitle_fixture',
      );
      const rendered = await renderRealFilm(f, directory!, 'muxed', 'p2-subtitle');
      expect(rendered.spec.compilerVersion).toBe(FILM_LOUDNESS_COMPILER_VERSION);
      const service = new StudioRenderService(
        f.port,
        f.editor,
        f.harness.tooling,
        () => directory!,
        f.assets,
      );
      const exporter = new RenderExporter(f.port, service, f.assets);
      const record = f.port.getRenderExport(rendered.job.exports[0]!.id)!;
      const originalSidecar = path.join(folder, record.relativePath.replace(/\.mp4$/u, '.srt'));
      await mkdir(path.dirname(originalSidecar), { recursive: true });
      await writeFile(originalSidecar, 'existing subtitle');
      expect(await exporter.processNext()).toBe(true);
      const exported = f.port.getRenderExport(record.id)!;
      expect(exported.state).toBe('exported');
      expect(exported.relativePath).toMatch(/-conflict01\.mp4$/u);
      const fileName = path.basename(exported.relativePath);
      expect(service.get({ id: rendered.job.id }).exports[0]).toMatchObject({
        fileName,
        subtitleFileName: fileName.replace(/\.mp4$/u, '.srt'),
      });
      expect(await readFile(originalSidecar, 'utf8')).toBe('existing subtitle');
      const file = path.join(folder, exported.relativePath);
      expect(await readFile(file.replace(/\.mp4$/u, '.srt'), 'utf8')).toBe(
        '1\r\n00:00:00,250 --> 00:00:00,875\r\nTiếng Việt rõ dấu\r\n\r\n',
      );
      const brightPixels = async (frame: number) => {
        const raw = await f.harness.ffmpeg(
          [
            '-i',
            `file:${file}`,
            '-vf',
            `select=eq(n\\,${frame}),crop=iw:ih/5:0:ih*4/5`,
            '-frames:v',
            '1',
            '-f',
            'rawvideo',
            '-pix_fmt',
            'gray',
          ],
          `subtitle-${frame}.gray`,
        );
        return (await readFile(raw)).reduce((lit, value) => lit + (value > 185 ? 1 : 0), 0);
      };
      expect(await brightPixels(12)).toBeGreaterThan((await brightPixels(2)) + 100);
      expect(await brightPixels(30)).toBeLessThan((await brightPixels(12)) - 100);
    } finally {
      await f.close();
    }
  },
  180000,
);
