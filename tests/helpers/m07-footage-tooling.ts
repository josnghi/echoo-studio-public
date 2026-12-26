import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { FakeMediaTooling, fakeToolIdentity } from './media-tooling';
import {
  parseFfprobeDocument,
  MEDIA_PROBE_PROFILE_DIGEST,
} from '../../packages/domain/src/media-probe';
import { previewStripPlan } from '../../packages/application/src/preview-strips';
/** Uses the inherited deterministic PCM adapter; probe/sprite evidence remains recorded fixtures. */
export class SyntheticFootageTooling extends FakeMediaTooling {
  override async probe(directory: string, media: string) {
    await this.verify(directory);
    const key = path.basename(media).replace('take_', '').replace('.mp4', '');
    const outcome = parseFfprobeDocument(
      JSON.parse(readFileSync(path.resolve('tests/fixtures/m07-footage', key + '.json'), 'utf8')),
      { profileDigest: MEDIA_PROBE_PROFILE_DIGEST, toolDigest: fakeToolIdentity.toolDigest },
    );
    return outcome.status === 'supported'
      ? { status: 'supported' as const, reason: null, probe: outcome.probe }
      : { status: 'unsupported' as const, reason: outcome.reason, probe: outcome.probe };
  }
  async renderPreviewStrip(directory: string, media: string, indices: readonly number[]) {
    const result = await this.probe(directory, media);
    assert.equal(result.status, 'supported');
    assert.deepEqual(
      indices,
      previewStripPlan(result.probe!)!.tiles.map((t) => t.frameIndex),
    );
    return readFileSync(
      path.resolve(
        'tests/fixtures/m07-footage',
        path.basename(media).replace('take_', '').replace('.mp4', '.jpg'),
      ),
    );
  }
}
