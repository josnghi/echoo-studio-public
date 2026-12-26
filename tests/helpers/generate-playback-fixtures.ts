/** Explicit local-only fixture generation: ECHOO_FFMPEG_DIR must name the installed pair. */
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  ffprobeProbeArguments,
  previewStripArguments,
} from '../../packages/adapters/src/media-tooling';
import {
  parseFfprobeDocument,
  MEDIA_PROBE_PROFILE_DIGEST,
} from '../../packages/domain/src/media-probe';
import { previewStripPlan } from '../../packages/application/src/preview-strips';
import { fakeToolIdentity } from './media-tooling';

const directory = process.env.ECHOO_FFMPEG_DIR;
if (!directory) throw Error('Set ECHOO_FFMPEG_DIR to generate playback fixtures');
for (const [key, tone] of [
  ['playback-a', 440],
  ['playback-b', 0],
  ['playback-c', 880],
  ['playback-end', 660],
] as const) {
  if (process.env.ECHOO_FIXTURE_ONLY && key !== process.env.ECHOO_FIXTURE_ONLY) continue;
  const media = path.resolve('tests/fixtures/m07-footage', key + '.mp4');
  execFileSync(
    path.join(directory, 'ffmpeg.exe'),
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=216x384:rate=30:duration=9',
      ...(tone ? ['-f', 'lavfi', '-i', `sine=frequency=${tone}:sample_rate=48000:duration=9`] : []),
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-crf',
      '30',
      '-pix_fmt',
      'yuv420p',
      ...(tone ? ['-c:a', 'aac', '-b:a', '96k'] : ['-an']),
      ...(key === 'playback-end' ? ['-output_ts_offset', '0.021333'] : []),
      '-movflags',
      '+faststart',
      media,
    ],
    { windowsHide: true },
  );
  const doc = JSON.parse(
    execFileSync(path.join(directory, 'ffprobe.exe'), ffprobeProbeArguments(media), {
      encoding: 'utf8',
    }),
  ) as { format: { filename: string } };
  doc.format.filename = key + '.mp4';
  writeFileSync(media.replace('.mp4', '.json'), JSON.stringify(doc, null, 2) + '\n');
  const result = parseFfprobeDocument(doc, {
    profileDigest: MEDIA_PROBE_PROFILE_DIGEST,
    toolDigest: fakeToolIdentity.toolDigest,
  });
  if (result.status !== 'supported') throw Error(result.reason);
  execFileSync(
    path.join(directory, 'ffmpeg.exe'),
    [
      '-y',
      ...previewStripArguments(
        media,
        previewStripPlan(result.probe)!.tiles.map((t) => t.frameIndex),
        media.replace('.mp4', '.jpg'),
      ),
    ],
    { windowsHide: true },
  );
}
