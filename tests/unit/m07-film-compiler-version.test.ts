import { describe, expect, it } from 'vitest';
import { buildRenderSpec } from '../../packages/domain/src/editor-render';
import {
  compileLocalRender,
  LOCAL_RENDER_COMPILER_VERSION,
} from '../../packages/domain/src/local-render-compiler';
import { canonicalEditorJson } from '../../packages/domain/src/editor-canonical';
import { renderFixture, outputFixture, toolchainFixture } from '../helpers/editor-render';
import { editorFixtureDigest } from '../helpers/editor';
import { inputMap } from '../helpers/local-render';

describe('M07 compiler transition identity and legacy encoder compatibility', () => {
  const output = {
    ...outputFixture,
    encoderOptions: [
      { key: 'crf', value: '18' },
      { key: 'preset', value: 'medium' },
      { key: 'g', value: '60' },
    ],
  };
  it('old canonical spec with only compilerVersion changed is exactly the new canonical spec', () => {
    const old = buildRenderSpec(
      renderFixture(),
      { ...toolchainFixture, compilerVersion: 'm07_local_render_1' },
      output,
      editorFixtureDigest,
    );
    const fresh = buildRenderSpec(
      renderFixture(),
      { ...toolchainFixture, compilerVersion: LOCAL_RENDER_COMPILER_VERSION },
      output,
      editorFixtureDigest,
    );
    expect(LOCAL_RENDER_COMPILER_VERSION).toBe('m07_local_render_4');
    expect(
      compileLocalRender(
        { ...fresh.spec, compilerVersion: 'm07_local_render_2' },
        inputMap(fresh.spec),
      ).arguments,
    ).toEqual(compileLocalRender(fresh.spec, inputMap(fresh.spec)).arguments);
    expect(
      canonicalEditorJson({ ...old.spec, compilerVersion: LOCAL_RENDER_COMPILER_VERSION }),
    ).toBe(new TextDecoder().decode(fresh.canonicalBytes));
    expect(fresh.digest).not.toBe(old.digest);
    expect(compileLocalRender(fresh.spec, inputMap(fresh.spec)).arguments).toEqual(
      compileLocalRender(old.spec, inputMap(old.spec)).arguments,
    );
  });
  it('v2 reads preset/CRF/GOP while stored v1 argv remains unchanged', () => {
    const spec = buildRenderSpec(
      renderFixture(),
      { ...toolchainFixture, compilerVersion: LOCAL_RENDER_COMPILER_VERSION },
      output,
      editorFixtureDigest,
    ).spec;
    spec.output.encoderOptions = [
      { key: 'crf', value: '21' },
      { key: 'preset', value: 'fast' },
      { key: 'g', value: '48' },
    ];
    const args = compileLocalRender(spec, inputMap(spec)).arguments;
    expect(
      compileLocalRender({ ...spec, compilerVersion: 'm07_local_render_2' }, inputMap(spec))
        .arguments,
    ).toEqual(args);
    for (const [key, value] of [
      ['-crf', '21'],
      ['-preset', 'fast'],
      ['-g', '48'],
    ])
      expect(args[args.indexOf(key!) + 1]).toBe(value);
    const legacy = compileLocalRender(
      { ...spec, compilerVersion: 'm07_local_render_1' },
      inputMap(spec),
    ).arguments;
    for (const [key, value] of [
      ['-crf', '18'],
      ['-preset', 'medium'],
      ['-g', '60'],
    ])
      expect(legacy[legacy.indexOf(key!) + 1]).toBe(value);
  });
  it('v2 refuses missing, duplicate and unsafe encoder values', () => {
    const spec = buildRenderSpec(
      renderFixture(),
      { ...toolchainFixture, compilerVersion: LOCAL_RENDER_COMPILER_VERSION },
      output,
      editorFixtureDigest,
    ).spec;
    for (const options of [
      [],
      [...output.encoderOptions, { key: 'g', value: '60' }],
      output.encoderOptions.map((o) => (o.key === 'preset' ? { ...o, value: '-y' } : o)),
    ]) {
      expect(() =>
        compileLocalRender(
          { ...spec, output: { ...spec.output, encoderOptions: options } },
          inputMap(spec),
        ),
      ).toThrowError(expect.objectContaining({ code: 'EDITOR_DOCUMENT_INVALID' }));
    }
  });
});
