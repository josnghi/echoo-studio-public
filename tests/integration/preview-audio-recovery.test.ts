import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { recoveryFixture, recoveryScratch } from '../helpers/gate-p-recovery';
import { readPreviewAudioPlan } from '../../packages/application/src/preview-audio';
import { rawLoopbackRequest } from '../helpers/studio';
import { readFile, writeFile } from 'node:fs/promises';
import { previewWavPcm } from '../helpers/preview-audio';
import { diagnosePreviewSamples } from '../helpers/preview-sample-diagnostic';

const directory = process.env.ECHOO_FFMPEG_BIN;
describe.skipIf(!directory)('Gate P recovery real plan service', () => {
  let f: Awaited<ReturnType<typeof recoveryFixture>>;
  beforeAll(async () => {
    f = await recoveryFixture(directory!, path.resolve('dist-web'));
  }, 180000);
  afterAll(async () => {
    await f?.close();
  });
  const request = () => ({
    pin: f.pinFor(f.pins[0]!.timelineId),
    presetId: 'auto',
    presetVersion: 1,
    outputRole: 'audio_bed',
  });
  const plan = (contentItemId = f.h.content.id) =>
    readPreviewAudioPlan(
      { contentItemId, request: request() },
      f.service,
      f.editor,
      f.harness.tooling,
      directory!,
    );
  it('uses the strict preflight contract and reads native Scene and multitrack Film plans without render or asset work', async () => {
    const before = f.h.snapshot();
    const scene = await plan();
    expect(scene.nativeEligible).toBe(true);
    expect(scene.clips).toHaveLength(24);
    expect(scene.durationSamples).toBe(24 * 48000);
    const film = await readPreviewAudioPlan(
      {
        contentItemId: f.h.content.id,
        request: { ...request(), pin: f.pinFor(f.film.timelineId) },
      },
      f.service,
      f.editor,
      f.harness.tooling,
      directory!,
    );
    expect(film.nativeEligible).toBe(false);
    expect(film.durationSamples).toBe(48 * 48000);
    expect(f.h.snapshot()).toEqual(before);
    expect(f.cache.metrics.extractions).toBe(0);
    expect(f.assets.verificationMetrics.hashes).toBe(0);
    await expect(plan('foreign_content')).rejects.toMatchObject({
      code: 'render_source_unavailable',
    });
    await expect(
      readPreviewAudioPlan(
        { contentItemId: f.h.content.id, request: { ...request(), arbitrary: true } },
        f.service,
        f.editor,
        f.harness.tooling,
        directory!,
      ),
    ).rejects.toBeDefined();
  });
  it('updates the Scene plan after inserting and deleting music, while Film stays multitrack', async () => {
    const id = f.addTone(f.pins[0]!.timelineId, 0, 2, 8);
    const mixed = await plan();
    expect(mixed.nativeEligible).toBe(false);
    expect(mixed.clips.find((c) => c.id === id)).toMatchObject({
      start: 2 * 48000,
      length: 8 * 48000,
      gain: 1,
    });
    f.edit(f.pins[0]!.timelineId, [{ kind: 'delete', clipIds: [id], linkedClipIds: [id] }]);
    const native = await plan();
    expect(native.nativeEligible).toBe(true);
    expect(native.clips.some((c) => c.id === id)).toBe(false);
  });
  it('matches AAC video-source extraction to continuous FFmpeg at every ten-second chunk', async () => {
    const sourceId = (await plan()).clips[0]!.sourceId;
    const stored = f.h.store.editorPreviewAudioSource(f.h.content.id, sourceId)!;
    const file = await f.assets.managedAssetPath(stored.internalRelativePath);
    const reference = await readFile(
      await f.harness.ffmpeg(
        [
          '-i',
          `file:${file}`,
          '-vn',
          '-c:a',
          'pcm_s16le',
          '-ar',
          '48000',
          '-ac',
          '2',
          '-f',
          's16le',
        ],
        'recovery-video-reference.pcm',
      ),
    );
    const diagnostics = [];
    for (let chunkIndex = 0; chunkIndex < 3; chunkIndex++) {
      const actual = previewWavPcm(
        await f.audio.chunk(
          { contentItemId: f.h.content.id, sourceId, chunkIndex },
          new AbortController().signal,
        ),
      );
      const expected = reference.subarray(
        chunkIndex * 48000 * 10 * 4,
        (chunkIndex + 1) * 48000 * 10 * 4,
      );
      const count = Math.min(24000, expected.length / 4);
      diagnostics.push({
        chunkIndex,
        bitExact: actual.subarray(0, expected.length).equals(expected),
        samples: diagnosePreviewSamples(
          Array.from({ length: count }, (_, i) => actual.readInt16LE(i * 4) / 32768),
          Array.from({ length: count }, (_, i) => expected.readInt16LE(i * 4) / 32768),
        ),
      });
    }
    await writeFile(
      path.join(
        recoveryScratch,
        `aac-lag-${process.env.ECHOO_GATE_P_PHASE ?? 'current'}-${Date.now()}.json`,
      ),
      JSON.stringify(diagnostics, null, 2),
    );
    for (const diagnostic of diagnostics)
      expect(diagnostic.bitExact, `AAC chunk ${diagnostic.chunkIndex}`).toBe(true);
  }, 60000);
  it('requires a browser session, Origin and CSRF for the plan route, with a valid positive control', async () => {
    const body = JSON.stringify({ contentItemId: f.h.content.id, request: request() });
    const send = (headers: Record<string, string> = {}) =>
      rawLoopbackRequest(f.browser.server, {
        path: '/__echoo/local/v1/media/preview-audio-plan',
        method: 'POST',
        body,
        headers: {
          Cookie: f.browser.cookie,
          Origin: f.browser.origin,
          'X-Echoo-CSRF': f.browser.csrf,
          ...headers,
        },
      });
    expect((await send()).status).toBe(200);
    expect((await send({ Cookie: '' })).status).toBe(403);
    expect((await send({ Origin: 'http://foreign.invalid' })).status).toBe(403);
    expect((await send({ 'X-Echoo-CSRF': '' })).status).toBe(403);
    expect((await send({ Authorization: 'Bearer synthetic-rejected-principal' })).status).toBe(403);
  });
});
