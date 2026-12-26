import type { DraftShotSummary } from '../../contracts/src/ai-draft-cut';
/** Deterministic editorial policy. Times are source-relative seconds; no I/O or AI calls. */
export type DraftFault = { start: number; end: number; reason: string };
export type DraftTake = {
  assetId: string;
  createdAt: string;
  duration: number;
  human: 'Đạt' | 'Loại' | null;
  ai: 'Đạt' | 'Cần sửa' | 'Loại' | null;
  pass0: boolean;
  edges: DraftFault[];
  clear: DraftFault[];
  unavailableReason?: string;
};
export type DraftShot = {
  sceneOrder: number;
  key: string;
  targetSeconds: number | null;
  completed: boolean;
  takes: DraftTake[];
};
export type DraftShotPlan = DraftShotSummary;
const seconds = (n: number) => String(Number(n.toFixed(3)));
const cutReason = (f: DraftFault) => `bỏ ${seconds(f.start)}–${seconds(f.end)} s: ${f.reason}`;
const rank = (t: DraftTake) => (t.human === 'Đạt' ? 0 : t.ai === 'Đạt' ? 1 : t.pass0 ? 2 : 3);
export function planAiDraft(shots: DraftShot[]): DraftShotPlan[] {
  return shots.map((shot) => {
    const base = {
      sceneOrder: shot.sceneOrder,
      key: shot.key,
      assetId: null,
      inSeconds: null,
      outSeconds: null,
    };
    if (shot.completed) return { ...base, status: 'completed', reasons: ['Giữ bản Hoàn tất Shot'] };
    const take = shot.takes
      .filter((t) => t.human !== 'Loại' && t.ai !== 'Loại')
      .sort(
        (a, b) =>
          rank(a) - rank(b) ||
          b.createdAt.localeCompare(a.createdAt) ||
          b.assetId.localeCompare(a.assetId),
      )[0];
    if (!take) return { ...base, status: 'missing', reasons: ['thiếu take'] };
    if (take.unavailableReason)
      return {
        ...base,
        assetId: take.assetId,
        status: 'manual',
        reasons: [`cần chọn tay: ${take.unavailableReason}`],
      };
    let start = 0,
      end = take.duration;
    const reasons: string[] = [];
    // Merge touching edge defects, including successive black/freeze spans at the same edge.
    const edges = take.edges.filter((f) => f.end > f.start).sort((a, b) => a.start - b.start);
    for (const f of edges)
      if (f.start <= start + 0.001 && f.end > start) {
        start = Math.min(end, f.end);
        reasons.push(cutReason(f));
      }
    for (const f of [...edges].reverse())
      if (f.end >= end - 0.001 && f.start < end) {
        end = Math.max(start, f.start);
        reasons.push(cutReason(f));
      }
    let windows = [{ start, end }];
    for (const f of take.clear.filter(
      (f) => Number.isFinite(f.start) && Number.isFinite(f.end) && f.end > f.start,
    )) {
      if (f.end <= start || f.start >= end) continue;
      reasons.push(cutReason(f));
      windows = windows.flatMap((w) =>
        f.end <= w.start || f.start >= w.end
          ? [w]
          : [
              ...(f.start > w.start ? [{ start: w.start, end: Math.min(f.start, w.end) }] : []),
              ...(f.end < w.end ? [{ start: Math.max(f.end, w.start), end: w.end }] : []),
            ],
      );
    }
    const window = windows.sort(
      (a, b) => b.end - b.start - (a.end - a.start) || a.start - b.start,
    )[0];
    if (window && shot.targetSeconds !== null && window.end - window.start > shot.targetSeconds) {
      const old = window.end;
      window.end = window.start + shot.targetSeconds;
      reasons.push(cutReason({ start: window.end, end: old, reason: 'thời lượng biên tập Shot' }));
    }
    if (!window || !Number.isFinite(window.end) || window.end - window.start < 2)
      return {
        ...base,
        assetId: take.assetId,
        status: 'manual',
        reasons: [...reasons, 'cần chọn tay: cửa sổ sạch dưới 2 s'],
      };
    if (window.start > start || window.end < end)
      reasons.push('Giữ cửa sổ sạch liên tục dài nhất, giới hạn theo thời lượng Shot');
    return {
      ...base,
      assetId: take.assetId,
      status: 'cut',
      inSeconds: window.start,
      outSeconds: window.end,
      reasons: reasons.length ? reasons : ['Giữ toàn bộ take'],
    };
  });
}

/** A point finding covers its sampled-frame cell, bounded by adjacent evidence midpoints.
 * Explicit timestamp ranges take precedence. This avoids inventing frame-accurate AI evidence. */
export function qcFindingRange(
  timecode: string,
  at: number,
  samples: number[],
  duration: number,
): { start: number; end: number } {
  const parse = (value: string) => {
    const parts = value.trim().replace(/\s*s$/u, '').split(':').map(Number);
    return parts.every(Number.isFinite) ? parts.reduce((n, p) => n * 60 + p, 0) : NaN;
  };
  const range = timecode.split(/\s*(?:–|—|->|-|\s+to\s+)\s*/u);
  if (range.length === 2) {
    const start = parse(range[0] ?? ''),
      end = parse(range[1] ?? '');
    if (start >= 0 && end > start)
      return { start: Math.min(duration, start), end: Math.min(duration, end) };
  }
  const sorted = [...new Set(samples)].sort((a, b) => a - b);
  const previous = sorted.filter((s) => s < at).at(-1),
    next = sorted.find((s) => s > at);
  return {
    start: previous === undefined ? 0 : (previous + at) / 2,
    end: next === undefined ? duration : (next + at) / 2,
  };
}
