import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import { setTimeout as wait } from 'node:timers/promises';
import { observeFilmWork, type FilmWorkMark } from '../../packages/application/src/film-work';

/** An independent timer, not a timer scheduled only after a blocking operation returns. */
export async function measureFilmResponsiveness<T>(operation: () => T | Promise<T>) {
  let last = performance.now(),
    maxLatenessMs = 0,
    ticks = 0;
  const marks: FilmWorkMark[] = [],
    gaps: Array<{ from: number; to: number; elapsedMs: number; latenessMs: number }> = [];
  const heartbeat = setInterval(() => {
    const now = performance.now();
    maxLatenessMs = Math.max(maxLatenessMs, now - last - 10);
    gaps.push({
      from: last,
      to: now,
      elapsedMs: now - last,
      latenessMs: Math.max(0, now - last - 10),
    });
    last = now;
    ticks++;
  }, 10);
  const delay = monitorEventLoopDelay({ resolution: 10 });
  delay.enable();
  await wait(20);
  const monitorCountAfter20ms = delay.count;
  // A newly enabled native histogram can miss its first blocking interval until its sampler
  // has run. Arm the cross-check before starting the operation; the primary meter is unchanged.
  for (let i = 0; i < 50 && delay.count < 2; i++) await wait(10);
  if (delay.count < 2) {
    clearInterval(heartbeat);
    delay.disable();
    throw Error('Event-loop histogram did not arm');
  }
  const monitorCountAtStart = delay.count;
  maxLatenessMs = 0;
  last = performance.now();
  gaps.length = 0;
  const utilization = performance.eventLoopUtilization(),
    start = performance.now();
  try {
    const result = await observeFilmWork((mark) => marks.push(mark), operation),
      wallMs = performance.now() - start,
      used = performance.eventLoopUtilization(utilization);
    // Observe a final synchronous tail, too. This wait is excluded from operation wall/CPU time.
    await wait(20);
    const open = new Map<number, FilmWorkMark>(),
      phases: Array<{ label: string; from: number; to: number; ms: number }> = [];
    for (const mark of marks) {
      if (mark.kind === 'enter') open.set(mark.id, mark);
      if (mark.kind === 'exit') {
        const first = open.get(mark.id);
        if (first) {
          phases.push({ label: first.label, from: first.at, to: mark.at, ms: mark.at - first.at });
          open.delete(mark.id);
        }
      }
    }
    const topGaps = gaps
      .sort((a, b) => b.latenessMs - a.latenessMs)
      .slice(0, 5)
      .map((gap) => ({
        fromMs: gap.from - start,
        toMs: gap.to - start,
        elapsedMs: gap.elapsedMs,
        latenessMs: gap.latenessMs,
        phases: phases
          .filter((p) => p.to > gap.from && p.from < gap.to)
          .map((p) => ({
            label: p.label,
            ms: Math.min(p.to, gap.to) - Math.max(p.from, gap.from),
          })),
        yields: marks
          .filter(
            (m) =>
              (m.kind === 'yield' || m.kind === 'resume') && m.at >= gap.from && m.at <= gap.to,
          )
          .map((m) => ({ label: m.label, kind: m.kind, atMs: m.at - start })),
      }));
    return {
      result,
      metrics: {
        wallMs,
        longestSyncMs: Math.max(0, maxLatenessMs),
        syncMs: used.active,
        asyncMs: Math.max(0, wallMs - used.active),
        heartbeatTicks: ticks,
        monitorMaxMs: delay.max / 1e6,
        monitorMeanMs: delay.mean / 1e6,
        monitorCountAfter20ms,
        monitorCountAtStart,
        monitorCountFinal: delay.count,
        topGaps,
        phases: phases.map((p) => ({ label: p.label, ms: p.ms })),
        yieldCount: marks.filter((m) => m.kind === 'yield').length,
      },
    };
  } finally {
    clearInterval(heartbeat);
    delay.disable();
  }
}
