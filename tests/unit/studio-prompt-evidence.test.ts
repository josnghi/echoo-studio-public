import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import {
  preparePromptEvidence,
  promptImageDigest,
} from '../../packages/adapters/src/studio-prompt-evidence';

it('stages a labelled JPEG once and records its digest, skipping deleted references', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'echoo-prompt-evidence-'));
  const image = Buffer.from('reference source');
  const jpeg = Buffer.from('staged jpeg');
  const source = { kind: 'reference' as const, id: 'ref', sha256: promptImageDigest(image) };
  const extractAiQcFrames = vi.fn(async (_dir, input, context) => {
    expect(await readFile(input)).toEqual(image);
    await writeFile(path.join(context, 'f1.jpg'), jpeg);
    return [0];
  });
  try {
    const prepared = await preparePromptEvidence(
      root,
      root,
      [],
      [
        { key: 'ref', role: 'character', label: 'Tiểu Hoa', source },
        {
          key: 'deleted',
          role: 'location',
          label: 'Cửa',
          source: { ...source, id: 'deleted', sha256: '0'.repeat(64) },
        },
        { key: 'missing', role: 'product', label: 'Cốc' },
      ],
      async ({ id }) => {
        if (id === 'deleted') throw new Error('ENOENT');
        return image;
      },
      { extractAiQcFrames },
      'ffmpeg',
      new AbortController().signal,
    );
    expect(extractAiQcFrames).toHaveBeenCalledWith(
      'ffmpeg',
      expect.any(String),
      prepared.context,
      1,
      expect.any(AbortSignal),
      { still: true },
    );
    expect(prepared.files).toEqual(['reference-1.jpg']);
    expect(prepared.images).toEqual([
      {
        file: 'reference-1.jpg',
        role: 'character',
        label: 'Tiểu Hoa',
        sha256: promptImageDigest(jpeg),
        bytes: jpeg.length,
      },
    ]);
    expect(prepared.diagnostics).toEqual([
      expect.stringContaining('Cửa'),
      expect.stringContaining('Cốc'),
    ]);
    expect(await readFile(path.join(prepared.context, 'reference-1.jpg'))).toEqual(jpeg);
    await prepared.close();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
