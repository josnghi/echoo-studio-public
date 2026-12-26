import { expect, it } from 'vitest';
import type { SubtitleDocument } from '../../packages/contracts/src/studio-editor';
import { validateSubtitles, writeSrt } from '../../packages/domain/src/subtitle-document';
import { FILM_LOUDNESS_COMPILER_VERSION } from '../../packages/domain/src/render-loudness';
import { compileFilmRender } from '../../packages/domain/src/film-render-compiler';
import { filmRenderPlanFixture } from '../helpers/film-render-plan';

const fps = { num: 24, den: 1 };
const doc: SubtitleDocument = {
  schemaVersion: 1,
  documentKind: 'subtitle',
  ref: { filmTimelineId: 'film_timeline', filmRevision: 1 },
  burnIn: false,
  cues: [
    { id: 'b', startFrame: '24', endFrame: '40', text: 'Bắt đầu\nCảnh tiếp theo' },
    { id: 'a', startFrame: '1', endFrame: '24', text: 'Tiếng Việt' },
  ],
};

it('validates an exact frame clock and writes UTF-8 SRT with numbered CRLF cues', () => {
  const valid = validateSubtitles(doc, fps, '48');
  expect(writeSrt(valid, fps)).toBe(
    '1\r\n00:00:00,042 --> 00:00:01,000\r\nTiếng Việt\r\n\r\n' +
      '2\r\n00:00:01,000 --> 00:00:01,667\r\nBắt đầu\r\nCảnh tiếp theo\r\n\r\n',
  );
  for (const invalid of [
    { ...doc.cues[0]!, startFrame: '23' },
    { ...doc.cues[0]!, endFrame: '35' },
    { ...doc.cues[0]!, text: 'ả'.repeat(43) },
    { ...doc.cues[0]!, text: 'Một\n\nHai' },
    { ...doc.cues[0]!, endFrame: '49' },
  ]) {
    expect(() => validateSubtitles({ ...doc, cues: [doc.cues[1]!, invalid] }, fps, '48')).toThrow(
      'EDITOR_SUBTITLE_INVALID',
    );
  }
});

it('compiles a subtitle revision as sidecar-only by default and inserts libass on request', () => {
  const fixture = filmRenderPlanFixture(2, 24);
  fixture.document.subtitles = doc;
  const compile = () => {
    const { spec } = fixture.build();
    expect(spec.compilerVersion).toBe(FILM_LOUDNESS_COMPILER_VERSION);
    return compileFilmRender(
      spec,
      Object.fromEntries(spec.parts.map((part, index) => [part.digest, index])),
      {},
    );
  };
  const sidecarOnly = compile();
  expect(sidecarOnly.copyVideo).toBe(true);
  expect(sidecarOnly.filePlan.subtitleSrt).toBeUndefined();
  fixture.document.subtitles = { ...doc, burnIn: true };
  const burned = compile();
  expect(burned.copyVideo).toBe(false);
  expect(burned.filePlan.filterGraph).toContain('subtitles=filename=film-subtitles.srt');
  expect(burned.filePlan.subtitleSrt).toBe(writeSrt(validateSubtitles(doc, fps, '48'), fps));
  fixture.document.subtitles = { ...doc, ref: { ...doc.ref, filmRevision: 2 } };
  expect(() => fixture.build()).toThrow('EDITOR_SUBTITLE_NEEDS_RECONFORM');
});

it('rejects libass override braces for burn-in while preserving them in the SRT sidecar', () => {
  const source = { ...doc, cues: [{ ...doc.cues[1]!, text: '{\\i1}Tiếng Việt' }] };
  expect(writeSrt(validateSubtitles(source, fps, '48'), fps)).toContain(source.cues[0]!.text);
  expect(() => validateSubtitles({ ...source, burnIn: true }, fps, '48')).toThrow(
    'EDITOR_SUBTITLE_BURN_IN_BRACES',
  );
  const fixture = filmRenderPlanFixture(2, 24);
  fixture.document.subtitles = { ...source, burnIn: true };
  expect(() => fixture.build()).toThrow('EDITOR_SUBTITLE_BURN_IN_BRACES');
});
