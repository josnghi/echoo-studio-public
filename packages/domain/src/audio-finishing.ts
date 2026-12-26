import type { FilmAudioFinishing, FilmSpan } from '../../contracts/src/studio-editor';
import { resolveVideoTransitionPreset } from '../../contracts/src/studio-render';

export const FILM_FINISHING_COMPILER_VERSION = 'm07_local_render_5';

export const filmJoinId = (from: string, to: string) => `${from}:${to}`;

export function filmJoinTransitions(
  spans: FilmSpan[],
  settings: FilmAudioFinishing,
  fps: { num: number; den: number },
) {
  const overrides = new Map(
    settings.joins.map((join) => [filmJoinId(join.fromRefId, join.toRefId), join.preset]),
  );
  const frames = BigInt(Math.max(2, Math.round(fps.num / (4 * fps.den))));
  return spans.flatMap((to, index) => {
    const from = spans[index - 1];
    if (from?.kind !== 'scene' || to.kind !== 'scene' || from.endFrame !== to.startFrame) return [];
    const id = filmJoinId(from.id, to.id);
    const preset = overrides.get(id) ?? settings.defaultTransition;
    const transition = resolveVideoTransitionPreset(preset, 1, { direction: null, softness: null });
    if (!transition) return [];
    const cut = BigInt(to.startFrame);
    const fromHalf = (cut - BigInt(from.startFrame)) / 2n;
    const toHalf = (BigInt(to.endFrame) - cut) / 2n;
    const half = frames / 2n;
    const before = fromHalf < half ? fromHalf : half;
    const after = toHalf < frames - half ? toHalf : frames - half;
    if (!before || !after) return [];
    return [
      {
        fromRefId: from.id,
        toRefId: to.id,
        startFrame: String(cut - before),
        cutFrame: String(cut),
        endFrame: String(cut + after),
        preset,
      },
    ];
  });
}
