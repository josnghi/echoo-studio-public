import { StudioRenderError } from '../../contracts/src/studio-render';
export const FILM_LOUDNESS_COMPILER_VERSION = 'm07_local_render_8';
export const FILM_TRUE_PEAK_CEILING_DBTP = -1.5;

export function usesFilmLoudnessPostLimiter(compilerVersion: string): boolean {
  return (
    compilerVersion === 'm07_local_render_7' || compilerVersion === FILM_LOUDNESS_COMPILER_VERSION
  );
}

/** FFmpeg's first-pass telemetry, never operator-supplied filter text. */
export function measuredLoudnessFilter(
  diagnostic: string,
  mode: 'auto' | 'dynamic' = 'auto',
): string {
  const blocks = diagnostic.match(/\{[^{}]*"input_i"[^{}]*\}/gu);
  const data = blocks?.length
    ? (JSON.parse(blocks.at(-1) ?? '{}') as Record<string, unknown>)
    : null;
  if (!data) throw new StudioRenderError('render_process_failed');
  // Digital silence has no finite integrated loudness. Preserve it without inventing a gain.
  if (data.input_i === '-inf') return 'I=-14:TP=-1.5:LRA=11';
  const values = ['input_i', 'input_tp', 'input_lra', 'input_thresh', 'target_offset'].map((key) =>
    Number(data[key]),
  );
  if (values.some((v) => !Number.isFinite(v))) throw new StudioRenderError('render_process_failed');
  // A linear pass derives gain from measured I; keep its explicit offset neutral.
  // Dynamic fallback uses the first pass's measured output correction.
  const linear =
    mode === 'auto' &&
    Number(values[2]) <= 11 &&
    Number(values[1]) - 14 - Number(values[0]) <= -1.5;
  const offset = linear ? 0 : values[4];
  // FFmpeg uses exactly zero measured_LRA as its "not supplied" sentinel. A zero-range short
  // program is linear-eligible; epsilon preserves that fact instead of selecting dynamic DSP.
  const lra = linear && values[2] === 0 ? 0.000001 : values[2];
  return `I=-14:TP=-1.5:LRA=11:measured_I=${String(values[0])}:measured_TP=${String(values[1])}:measured_LRA=${String(lra)}:measured_thresh=${String(values[3])}:offset=${String(offset)}:linear=${mode === 'auto'}:print_format=json`;
}
