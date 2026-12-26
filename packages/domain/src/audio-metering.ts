import { audioLoudnessSchema, StudioRenderError } from '../../contracts/src/studio-render';

function db(value: unknown) {
  if (value === '-inf') return null;
  if (typeof value !== 'string' || !/^-?\d+(?:\.\d+)?$/u.test(value))
    throw new StudioRenderError('render_process_failed');
  return Number(value);
}

export function readAudioLoudness(log: string) {
  const block = log.match(/\{[^{}]*"input_i"[^{}]*\}/gu)?.at(-1);
  if (!block) throw new StudioRenderError('render_process_failed');
  const data = JSON.parse(block) as Record<string, unknown>;
  return audioLoudnessSchema.parse({
    integratedLufs: db(data.input_i),
    truePeakDbtp: db(data.input_tp),
  });
}

export function readFilmTrackPeaks(log: string, trackIds: string[]) {
  const peaks = new Map<number, string>();
  for (const match of log.matchAll(
    /\[astats@filmtrack(\d+) @ [^\]]+\] Peak level dB: (-inf|-?\d+(?:\.\d+)?)/gu,
  ))
    peaks.set(Number(match[1]), match[2] ?? '');
  return trackIds.map((trackId, index) => ({ trackId, peakDbfs: db(peaks.get(index)) }));
}
