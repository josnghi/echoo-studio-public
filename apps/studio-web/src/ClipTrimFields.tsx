import { Button, Popover } from './ui';
import { boundaryPTS, exactSeconds, type FrameList } from './editor-model';
export function ClipTrimFields({
  clip,
  bounds,
  list,
  pending,
  onTrim,
}: {
  clip: { id: string; revision: number; sourceInPTS: string; sourceOutPTS: string };
  bounds: { inPTS: string; outPTS: string } | null;
  list: FrameList | null;
  pending: boolean;
  onTrim: (edge: 'in' | 'out', pts: string) => void;
}) {
  if (!bounds || !list) return <p>Đang đọc thời gian khung hình…</p>;
  return (
    <>
      {(['in', 'out'] as const).map((edge) => {
        const pts = edge === 'in' ? clip.sourceInPTS : clip.sourceOutPTS;
        const boundaries = [...list.frames, list.endPTS];
        const at = boundaries.indexOf(pts);
        const allowed = (index: number) => {
          const value = boundaries[index];
          return (
            value !== undefined &&
            index <= list.maxOut &&
            BigInt(value) >= BigInt(bounds.inPTS) &&
            BigInt(value) <= BigInt(bounds.outPTS) &&
            (edge === 'in'
              ? BigInt(value) < BigInt(clip.sourceOutPTS)
              : BigInt(value) > BigInt(clip.sourceInPTS))
          );
        };
        const label = edge === 'in' ? 'In' : 'Out';
        return (
          <div key={edge} className="clip-trim-row">
            <label>
              <span>{edge === 'in' ? 'Vào' : 'Ra'}</span>
              <input
                aria-label={`Cắt ${label} clip`}
                type="number"
                step="0.001"
                key={`${clip.id}${edge}${String(clip.revision)}`}
                defaultValue={exactSeconds(pts, list.timebase)}
                disabled={pending || at < 0}
                onBlur={(e) => {
                  if (!e.currentTarget.value || !e.currentTarget.checkValidity()) return;
                  const seconds = Number(e.currentTarget.value);
                  const candidates = boundaries
                    .map((p, index) => ({ p, index }))
                    .filter((c) => allowed(c.index));
                  const nearest = candidates.sort(
                    (a, b) =>
                      Math.abs((Number(a.p) * list.timebase.num) / list.timebase.den - seconds) -
                      Math.abs((Number(b.p) * list.timebase.num) / list.timebase.den - seconds),
                  )[0];
                  if (nearest) {
                    e.currentTarget.value = exactSeconds(nearest.p, list.timebase);
                    if (nearest.p !== pts) onTrim(edge, nearest.p);
                  }
                }}
              />
              <output className="trim-frame-caption">s · khung {at + 1}</output>
            </label>
            {[-1, 1].map((delta) => (
              <Button
                key={delta}
                aria-label={`Cắt ${label} ${delta < 0 ? '−' : '+'}1 khung`}
                disabledReason={
                  pending
                    ? 'Đang lưu. Chờ lệnh hoàn tất để cắt clip.'
                    : !allowed(at + delta)
                      ? 'Đã tới giới hạn đoạn nguồn. Chọn khung trong đoạn để cắt.'
                      : undefined
                }
                onClick={() => onTrim(edge, boundaryPTS(list, at + delta))}
              >
                {delta < 0 ? '‹' : '›'}
              </Button>
            ))}
          </div>
        );
      })}
      <details className="clip-technical">
        <summary>Thông tin kỹ thuật</summary>
        {(['in', 'out'] as const).map((edge) => {
          const label = edge === 'in' ? 'In' : 'Out';
          const pts = edge === 'in' ? clip.sourceInPTS : clip.sourceOutPTS;
          return (
            <Popover
              key={edge}
              label={`Kỹ thuật Cắt ${label}`}
              trigger={
                <Button size="sm" aria-label={`Kỹ thuật Cắt ${label}`}>
                  Cắt {label}
                </Button>
              }
            >
              <p>
                PTS {pts} · timebase {list.timebase.num}/{list.timebase.den}
              </p>
            </Popover>
          );
        })}
      </details>
    </>
  );
}
