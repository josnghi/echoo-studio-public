import { mkdir, mkdtemp, writeFile, rm, symlink } from 'node:fs/promises';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { trustedMediaPath } from '../../packages/adapters/src/media-file-boundary';
import { materializeRenderFilePlan } from '../../packages/adapters/src/media-tooling';
import { filmRenderPlanFixture } from '../helpers/film-render-plan';
import { compileFilmRender } from '../../packages/domain/src/film-render-compiler';
import { compileLocalRender } from '../../packages/domain/src/local-render-compiler';

describe('Wave 3A trusted render inputs and concat lists', () => {
  it('checks canonical roots and every ancestor, refusing protocols, outside files and special characters', async () => {
    await mkdir(path.resolve('tmp'), { recursive: true });
    const root = await mkdtemp(path.resolve('tmp', 'w3-path-'));
    try {
      const managed = path.join(root, 'managed'),
        attempt = path.join(root, 'attempt'),
        outside = path.join(root, 'outside');
      for (const dir of [managed, attempt, outside]) await mkdir(dir);
      const source = path.join(managed, 'source.wav'),
        foreign = path.join(outside, 'foreign.wav');
      await writeFile(source, 'valid');
      await writeFile(foreign, 'outside');
      expect(await trustedMediaPath(source, [managed, attempt])).toBe(source);
      await expect(trustedMediaPath(foreign, [managed, attempt])).rejects.toMatchObject({
        code: 'render_source_unavailable',
      });
      for (const value of [
        'http://example.invalid/file.wav',
        'concat:source.wav',
        'subfile:source.wav',
      ])
        await expect(trustedMediaPath(value, [managed, attempt])).rejects.toMatchObject({
          code: 'render_source_unavailable',
        });
      for (const character of ["'", '\r', '\n', '\0'])
        await expect(
          trustedMediaPath(path.join(managed, 'bad' + character + 'file.wav'), [managed]),
        ).rejects.toMatchObject({ code: 'render_input_path_unsupported' });
      await symlink(outside, path.join(managed, 'jump'), 'junction');
      await expect(
        trustedMediaPath(path.join(managed, 'jump', 'foreign.wav'), [managed]),
      ).rejects.toMatchObject({ code: 'render_source_unavailable' });
      const request = {
        directory: 'D:/configured',
        inputs: [source],
        trustedRoots: [managed, attempt],
        arguments: [],
        output: path.join(attempt, 'output.wav'),
        cwd: attempt,
        timeoutMs: 10000,
        signal: new AbortController().signal,
        progress: () => undefined,
        filePlan: {
          filterGraph: 'anull',
          lists: [{ name: 'film-bed.ffconcat', entries: [{ inputIndex: 0 }] }],
        },
      };
      await expect(
        materializeRenderFilePlan({ ...request, inputs: [foreign] }),
      ).rejects.toMatchObject({ code: 'render_source_unavailable' });
      await expect(materializeRenderFilePlan(request)).resolves.toBeUndefined();
    } finally {
      expect(path.dirname(root)).toBe(path.resolve('tmp'));
      await rm(root, { recursive: true, force: true });
    }
  });
  it('emits the file-only protocol whitelist separately for every Scene/Film input', () => {
    const f = filmRenderPlanFixture();
    f.music();
    const built = f.build(),
      parts = Object.fromEntries(built.spec.parts.map((p, i) => [p.digest, i]));
    const film = compileFilmRender(built.spec, parts, {
      film_audio_asset: built.spec.parts.length,
    });
    const local = compileLocalRender(built.partSpecs[0]!, {
      [built.partSpecs[0]!.sources[0]!.assetId]: 0,
    });
    for (const args of [film.arguments, local.arguments]) {
      expect(args.filter((a) => a === '-protocol_whitelist')).toHaveLength(
        args.filter((a) => a === '-i').length,
      );
      for (let n = 0; n < args.length; n++)
        if (args[n] === '-i') {
          const begin = Math.max(0, args.lastIndexOf('-i', n - 1) + 2);
          expect(args.slice(begin, n)).toContain('-protocol_whitelist');
          expect(args.slice(begin, n)).toContain('file');
        }
    }
  });
});
