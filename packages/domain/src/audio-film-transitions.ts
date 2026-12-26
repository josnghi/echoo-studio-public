import type { FilmRenderSpecV1 } from '../../contracts/src/editor-render';

/** Preserve the Film clock: each transition replaces a window centered on an existing cut. */
export function filmTransitionGraph(spec: FilmRenderSpecV1) {
  const joins = spec.filmJoins ?? [];
  if (!joins.length) return '';
  const output = spec.output;
  const seconds = (frames: number) => String((frames * output.fpsDen) / output.fpsNum);
  const rate = `${output.fpsNum}/${output.fpsDen}`;
  const graph = [
    `[filmvideo]fps=${rate},settb=expr=${output.fpsDen}/${output.fpsNum},split=${1 + 2 * joins.length}[filmjoinbase]${joins.map((_, i) => `[filmleft${i}][filmright${i}]`).join('')}`,
  ];
  for (const [i, join] of joins.entries()) {
    const start = Number(join.startFrame),
      cut = Number(join.cutFrame),
      end = Number(join.endFrame);
    const preset = join.preset === 'fadeblack' ? 'fadeblack' : 'dissolve';
    graph.push(
      `[filmleft${i}]trim=start_frame=${start}:end_frame=${cut},setpts=PTS-STARTPTS,tpad=stop_mode=clone:stop=${end - cut}[filmout${i}]`,
      `[filmright${i}]trim=start_frame=${cut}:end_frame=${end},setpts=PTS-STARTPTS,tpad=start_mode=clone:start=${cut - start}[filmin${i}]`,
      `[filmout${i}][filmin${i}]xfade=transition=${preset}:duration=${seconds(end - start)}:offset=0,trim=end_frame=${end - start},setpts=PTS+${start}[filmeffect${i}]`,
      `[${i === 0 ? 'filmjoinbase' : `filmjoin${i - 1}`}][filmeffect${i}]overlay=eof_action=pass:repeatlast=0:shortest=0:enable='gte(n,${start})*lt(n,${end})'[filmjoin${i}]`,
    );
  }
  graph.push(`[filmjoin${joins.length - 1}]format=yuv420p[filmfinishedvideo]`);
  return graph.join(';');
}
