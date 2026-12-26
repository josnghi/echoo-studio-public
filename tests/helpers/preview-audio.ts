import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { realFilmFixture } from './film-render-real';
import { addRealFilmMusic } from './film-audio-real';
import { PreviewAudio } from '../../packages/application/src/preview-audio';
import { PreviewAudioCache } from '../../packages/adapters/src/preview-audio-cache';
import { EchooApplication, HumanDecisionApplication } from '../../packages/application/src/index';
import { startLoopbackServer } from '../../packages/loopback-transport/src/server/index';
import { rawLoopbackRequest } from './studio';
import { editorSha256 } from '../../packages/domain/src/editor-canonical';
import type { EditorProbe } from '../../packages/contracts/src/studio-editor';

export async function previewAudioFixture(directory: string, webRoot?: string) {
  const f = await realFilmFixture(directory, 30, 2);
  let server: Awaited<ReturnType<typeof startLoopbackServer>> | undefined;
  try {
    await addRealFilmMusic(f, 600, 30, 0, false);
    const probe = JSON.parse(
      String(
        f.h.db
          .prepare('SELECT document_json FROM studio_media_probes WHERE source_id=?')
          .get('real_music_source')!.document_json,
      ),
    ) as EditorProbe;
    const sources = ['real_music_source'];
    for (let i = 1; i < 4; i++) {
      const file = await f.harness.ffmpeg(
        [
          '-f',
          'lavfi',
          '-i',
          `aevalsrc='0.012*sin(2*PI*${String(330 + i * 180)}*t)|0.012*sin(2*PI*${String(330 + i * 180)}*t)':s=48000:d=20`,
          '-c:a',
          'pcm_f32le',
          '-ar',
          '48000',
          '-ac',
          '2',
        ],
        `preview-${String(i)}.wav`,
      );
      const bytes = await readFile(file),
        sha256 = createHash('sha256').update(bytes).digest('hex');
      const id = `preview_source_${String(i)}`;
      f.h.store.editorImportFixture(
        {
          ...f.h.base,
          kind: 'importFixture',
          commandId: id,
          id,
          workspaceId: 'workspace',
          contentId: f.h.content.id,
          importedAssetId: `preview_asset_${String(i)}`,
          sha256,
          mediaKind: 'audio',
          mimeType: 'audio/wav',
          sizeBytes: bytes.length,
          originalBasename: `preview-${String(i)}.wav`,
          provenance: { origin: 'synthetic_fixture', fixtureId: id },
          probe: { ...probe, resultDigest: editorSha256({ probe, digest: sha256 }) },
        },
        'preview_audio_fixture',
      );
      await writeFile(path.join(f.h.dir, 'assets', 'fixtures', sha256), bytes);
      sources.push(id);
    }
    const cache = new PreviewAudioCache(path.join(f.h.dir, 'preview-runtime'));
    const audio = new PreviewAudio(f.h.store, f.assets, f.harness.tooling, () => directory, cache);
    const web = webRoot ?? path.join(f.h.dir, 'web');
    if (!webRoot) {
      await mkdir(web);
      await writeFile(
        path.join(web, 'index.html'),
        '<!doctype html><title>Preview audio proof</title>',
      );
    }
    const app = new EchooApplication(f.h.store, f.assets, undefined, f.assets);
    server = await startLoopbackServer({
      stateRoot: path.join(f.h.dir, 'server-state'),
      runtimeRoot: path.join(f.h.dir, 'server-runtime'),
      webRoot: web,
      port: 0,
      initialize: () => ({
        services: app,
        decisions: new HumanDecisionApplication(f.h.store),
        media: {
          status: async () => ({}),
          check: async () => ({}),
          sourceInfo: async () => ({}),
          previewAudioChunk: (input, signal) => audio.chunk(input, signal),
        },
        close: async () => undefined,
      }),
    });
    const session = await rawLoopbackRequest(server, { path: '/__echoo/ui/session' });
    const cookie = session.headers['set-cookie']![0]!.split(';', 1)[0]!,
      csrf = (JSON.parse(session.body) as { csrfToken: string }).csrfToken;
    const origin = `http://${server.bindAddress}:${String(server.port)}`;
    return {
      ...f,
      audio,
      cache,
      sources,
      server,
      origin,
      cookie,
      csrf,
      url: (sourceId: string, index: number) =>
        `/api/studio/content-items/${f.h.content.id}/preview-audio-chunks?sourceId=${sourceId}&chunkIndex=${String(index)}`,
      close: async () => {
        await server?.close();
        await f.close();
      },
    };
  } catch (error) {
    await server?.close();
    await f.close();
    throw error;
  }
}
/** WAV pipe output can have an unknown RIFF length. The bounded data chunk still ends at EOF. */
export function previewWavPcm(bytes: Uint8Array) {
  const buffer = Buffer.from(bytes);
  if (buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WAVE')
    throw Error('Invalid WAV');
  for (let at = 12; at + 8 <= buffer.length;) {
    const size = buffer.readUInt32LE(at + 4);
    if (buffer.toString('ascii', at, at + 4) === 'data')
      return buffer.subarray(at + 8, Math.min(buffer.length, at + 8 + size));
    at += 8 + size + (size % 2);
  }
  throw Error('Missing PCM');
}
