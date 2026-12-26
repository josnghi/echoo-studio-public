import path from 'node:path';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { previewAudioFixture, previewWavPcm } from '../helpers/preview-audio';

const directory = process.env.ECHOO_FFMPEG_BIN;
describe.skipIf(!directory)('Gate P sixty independent continuous PCM windows', () => {
  it('matches four sources at fifteen positions including each ten-second join, with a corrupt-seam control', async () => {
    const f = await previewAudioFixture(directory!);
    const rows: Array<{
      source: number;
      startSeconds: number;
      frames: number;
      bitExact: boolean;
      corruptSeamDetected: boolean;
    }> = [];
    try {
      for (const [source, sourceId] of f.sources.entries()) {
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
            `continuity-${source}.pcm`,
          ),
        );
        const chunks = [];
        for (const chunkIndex of [0, 1])
          chunks.push(
            previewWavPcm(
              await f.audio.chunk(
                { contentItemId: f.h.content.id, sourceId, chunkIndex },
                new AbortController().signal,
              ),
            ),
          );
        const joined = Buffer.concat(chunks),
          corrupt = Buffer.from(joined);
        corrupt.writeUInt16LE(corrupt.readUInt16LE(10 * 48000 * 4) ^ 1, 10 * 48000 * 4);
        for (const startSeconds of [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 9.5, 10, 11, 15, 19]) {
          const start = startSeconds * 48000 * 4,
            end = start + 48000 * 4;
          rows.push({
            source,
            startSeconds,
            frames: 48000,
            bitExact: joined.subarray(start, end).equals(reference.subarray(start, end)),
            corruptSeamDetected: !corrupt
              .subarray(start, end)
              .equals(reference.subarray(start, end)),
          });
        }
      }
      await mkdir(path.resolve('tmp/gate-p-recovery'), { recursive: true });
      await writeFile(
        path.resolve(`tmp/gate-p-recovery/continuity-60-${Date.now()}.json`),
        JSON.stringify(
          { configuration: 'after-auto only', comparisons: rows.length, rows },
          null,
          2,
        ),
      );
      expect(rows).toHaveLength(60);
      expect(rows.every((row) => row.bitExact)).toBe(true);
      for (const source of [0, 1, 2, 3])
        expect(rows.some((row) => row.source === source && row.corruptSeamDetected)).toBe(true);
    } finally {
      await f.close();
    }
  }, 180000);
});
