import type { TimelineDocumentV1 } from '../../contracts/src/studio-editor';
import type { RenderBlocker } from '../../contracts/src/studio-render';
import type { RenderOutputPreset } from '../../contracts/src/editor-render';
import { normalizedRational } from './editor-canonical';
import { TIKTOK_RENDER_PRESET } from './local-render-compiler';

export const DELIVERY_GEOMETRIES = [
  { id: 'delivery_vertical_9x16', width: 1080, height: 1920 },
  { id: 'delivery_landscape_16x9', width: 1920, height: 1080 },
  { id: 'delivery_square_1x1', width: 1080, height: 1080 },
] as const;
export const DELIVERY_FRAME_RATES = [24, 25, 30, 50, 60] as const;
/** Delivery follows the immutable root timeline. Authoring preset ids have no compatibility role. */
export function evaluateRenderProfile(output: TimelineDocumentV1['output'], requested = 'auto') {
  const geometry = DELIVERY_GEOMETRIES.find(
    (g) => g.width === output.width && g.height === output.height,
  );
  const fps = normalizedRational(output.fps);
  const blockers: RenderBlocker[] = [];
  const id = requested === 'tiktok_vertical_9x16' ? 'delivery_vertical_9x16' : requested;
  if (!geometry || (id !== 'auto' && id !== geometry.id))
    blockers.push({
      code: 'render_geometry_unsupported',
      severity: 'error',
      actual: `${String(output.width)}×${String(output.height)}`,
      required: DELIVERY_GEOMETRIES.filter((g) => id === 'auto' || g.id === id)
        .map((g) => `${String(g.width)}×${String(g.height)}`)
        .join(', '),
    });
  if (fps.den !== 1 || !DELIVERY_FRAME_RATES.some((r) => r === fps.num))
    blockers.push({
      code: 'render_fps_unsupported',
      severity: 'error',
      actual: `${String(output.fps.num)}/${String(output.fps.den)}`,
      required: DELIVERY_FRAME_RATES.join(', '),
    });
  if (output.sampleRate !== 48000)
    blockers.push({
      code: 'render_sample_rate_unsupported',
      severity: 'error',
      actual: String(output.sampleRate),
      required: '48000',
    });
  const preset: RenderOutputPreset | null =
    geometry && !blockers.length
      ? {
          ...TIKTOK_RENDER_PRESET,
          presetId: geometry.id,
          width: geometry.width,
          height: geometry.height,
          fps,
          fitPolicy: output.fitPolicy ?? 'contain',
          encoderOptions: TIKTOK_RENDER_PRESET.encoderOptions.map((o) =>
            o.key === 'g' ? { ...o, value: String(fps.num * 2) } : { ...o },
          ),
        }
      : null;
  return { preset, blockers };
}
