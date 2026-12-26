/** Explicit offline generation with the PO-configured pair; no provider or paid media. */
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
if (!directory) throw new Error('ECHOO_FFMPEG_DIR is required');
for (const fps of [24, 25]) {
  const basename = `delivery-${fps}.mp4`,
    file = path.resolve('tests/fixtures/m07-footage', basename);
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
      `testsrc2=size=216x384:rate=${fps}:duration=2`,
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=48000:duration=2',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-crf',
      '30',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-b:a',
      '96k',
      '-movflags',
      '+faststart',
      file,
    ],
    { windowsHide: true },
  );
  const probe = JSON.parse(
    execFileSync(path.join(directory, 'ffprobe.exe'), ffprobeProbeArguments(file), {
      encoding: 'utf8',
      windowsHide: true,
    }),
  ) as { format: { filename: string } };
  probe.format.filename = basename;
  writeFileSync(file.replace('.mp4', '.json'), JSON.stringify(probe, null, 2) + '\n');
  const parsed = parseFfprobeDocument(probe, {
    profileDigest: MEDIA_PROBE_PROFILE_DIGEST,
    toolDigest: fakeToolIdentity.toolDigest,
  });
  if (parsed.status !== 'supported') throw new Error(parsed.reason);
  execFileSync(
    path.join(directory, 'ffmpeg.exe'),
    [
      '-y',
      ...previewStripArguments(
        file,
        previewStripPlan(parsed.probe)!.tiles.map((t) => t.frameIndex),
        file.replace('.mp4', '.jpg'),
      ),
    ],
    { windowsHide: true, stdio: 'pipe' },
  );
}
