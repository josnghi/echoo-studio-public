import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { RenderG1 } from './render-g1';

/** Reproducible non-provider fixtures: each source frame encodes its index in RGB. */
export async function createFilmClockFixtures(directory: string) {
  const h = await RenderG1.create(directory),
    destination = path.resolve('tests/fixtures/m07-footage');
  await mkdir(destination, { recursive: true });
  try {
    for (const fps of [24, 30])
      for (const [name, base, frequency] of [
        ['a', 0, 440],
        ['b', 32, 880],
      ] as const) {
        const basename = `film-clock-${fps}-${name}`;
        const out = await h.ffmpeg(
          [
            '-f',
            'lavfi',
            '-i',
            `nullsrc=s=1080x1920:r=${fps}:d=1,format=gbrp,geq=r='16+30*mod(N+${base},8)':g='16+30*floor((N+${base})/8)':b=160,scale=out_color_matrix=bt709:out_range=tv,format=yuv420p`,
            '-f',
            'lavfi',
            '-i',
            `sine=frequency=${frequency}:sample_rate=48000:duration=1`,
            '-frames:v',
            String(fps),
            '-c:v',
            'libx264',
            '-preset',
            'medium',
            '-crf',
            '18',
            '-g',
            String(fps * 2),
            '-colorspace',
            'bt709',
            '-color_primaries',
            'bt709',
            '-color_trc',
            'bt709',
            '-color_range',
            'tv',
            '-c:a',
            'aac',
            '-ar',
            '48000',
            '-ac',
            '2',
            '-movflags',
            '+faststart',
            '-shortest',
          ],
          `${basename}.mp4`,
        );
        const raw = await h.run('ffprobe', [
          '-v',
          'error',
          '-show_streams',
          '-show_format',
          '-show_frames',
          '-of',
          'json',
          '-i',
          `file:${out}`,
        ]);
        const probe = JSON.parse(raw.stdout) as { format: { filename: string } };
        probe.format.filename = `${basename}.mp4`;
        await copyFile(out, path.join(destination, `${basename}.mp4`));
        await writeFile(
          path.join(destination, `${basename}.json`),
          JSON.stringify(probe, null, 2) + '\n',
        );
      }
    await writeFile(
      path.resolve('tmp/wave2-clock-fixture-generation.json'),
      JSON.stringify({ identity: h.measurements.identity, commands: h.commands }, null, 2) + '\n',
    );
  } finally {
    await h.cleanup();
  }
}
if (require.main === module)
  void createFilmClockFixtures('D:\\Application\\ffmpeg\\bin').catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
