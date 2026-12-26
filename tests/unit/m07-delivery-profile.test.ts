import { describe, expect, it } from 'vitest';
import {
  evaluateRenderProfile,
  DELIVERY_GEOMETRIES,
  DELIVERY_FRAME_RATES,
} from '../../packages/domain/src/render-profile';
import { buildRenderSpec } from '../../packages/domain/src/editor-render';
import { renderFixture, toolchainFixture, outputFixture } from '../helpers/editor-render';
import { editorFixtureDigest } from '../helpers/editor';
import { compileLocalRender } from '../../packages/domain/src/local-render-compiler';

describe('D-219 delivery follows the timeline', () => {
  for (const geometry of DELIVERY_GEOMETRIES)
    for (const fps of DELIVERY_FRAME_RATES)
      it(`${geometry.id} at ${fps} fps is executable without altering authoring metadata`, () => {
        const root = renderFixture();
        Object.assign(root.document.output, {
          ...geometry,
          presetId: 'content_custom',
          presetVersion: 42,
          fps: { num: fps, den: 1 },
        });
        // Geometry's family id is not part of the document schema.
        delete (root.document.output as unknown as Record<string, unknown>).id;
        const before = structuredClone(root);
        const result = evaluateRenderProfile(root.document.output);
        expect(result.blockers).toEqual([]);
        expect(result.preset).toMatchObject({
          presetId: geometry.id,
          width: geometry.width,
          height: geometry.height,
          fps: { num: fps, den: 1 },
          sampleRate: 48000,
        });
        const built = buildRenderSpec(
          root,
          { ...toolchainFixture, compilerVersion: 'm07_local_render_1' },
          result.preset!,
          editorFixtureDigest,
        );
        expect(built.spec.output).toMatchObject({ presetId: geometry.id, fpsNum: fps, fpsDen: 1 });
        expect(built.spec.output.encoderOptions).toContainEqual({
          key: 'g',
          value: String(fps * 2),
        });
        expect(compileLocalRender(built.spec, { asset_video: 0 }).arguments).toContain(
          '-filter_complex',
        );
        expect(root).toEqual(before);
      });
  for (const [change, code, actual] of [
    [{ fps: { num: 30000, den: 1001 } }, 'render_fps_unsupported', '30000/1001'],
    [{ fps: { num: 24000, den: 1001 } }, 'render_fps_unsupported', '24000/1001'],
    [{ width: 720, height: 1280 }, 'render_geometry_unsupported', '720×1280'],
    [{ sampleRate: 44100 }, 'render_sample_rate_unsupported', '44100'],
  ] as const)
    it(`refuses ${actual} with actual and required values`, () => {
      const root = renderFixture();
      Object.assign(root.document.output, change);
      expect(evaluateRenderProfile(root.document.output)).toMatchObject({
        preset: null,
        blockers: [{ code, severity: 'error', actual, required: expect.any(String) }],
      });
    });
  it('normalizes equivalent integer fps and keeps the legacy vertical alias', () => {
    const root = renderFixture();
    root.document.output.fps = { num: 48, den: 2 };
    expect(evaluateRenderProfile(root.document.output, 'tiktok_vertical_9x16').preset?.fps).toEqual(
      { num: 24, den: 1 },
    );
    expect(
      evaluateRenderProfile(root.document.output, 'delivery_square_1x1').blockers[0]?.code,
    ).toBe('render_geometry_unsupported');
  });
  for (const field of ['width', 'height', 'fps', 'sampleRate', 'fitPolicy'] as const)
    it(`direct buildRenderSpec preserves EDITOR_PROFILE_CONFLICT and identifies ${field}`, () => {
      const root = renderFixture();
      const preset = {
        ...outputFixture,
        [field]:
          field === 'fps'
            ? { num: 25, den: 1 }
            : field === 'fitPolicy'
              ? 'crop'
              : outputFixture[field] + 1,
      } as typeof outputFixture;
      expect(() =>
        buildRenderSpec(root, toolchainFixture, preset, editorFixtureDigest),
      ).toThrowError(
        expect.objectContaining({ code: 'EDITOR_PROFILE_CONFLICT', affectedIds: [field] }),
      );
      expect(
        buildRenderSpec(
          root,
          toolchainFixture,
          { ...outputFixture, presetId: 'other', presetVersion: 9 },
          editorFixtureDigest,
        ).spec.output.presetId,
      ).toBe('other');
    });
});
