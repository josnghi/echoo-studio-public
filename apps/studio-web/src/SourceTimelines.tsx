import { Button } from './ui';
import { type ReactNode, useRef, useEffect, useState } from 'react';
export function SourceTimelines({
  duration,
  time,
  zoom,
  onZoom,
  onSeek,
  children,
  takeCount = 0,
  segmentCount = 0,
}: {
  takeCount?: number;
  segmentCount?: number;
  duration: number;
  time: number;
  zoom: number;
  onZoom: (zoom: number) => void;
  onSeek: (seconds: number) => void;
  children: ReactNode;
}) {
  const ruler = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLElement>(null);
  const [below, setBelow] = useState(0);
  useEffect(() => {
    const scroll = panel.current?.querySelector('.source-scroll');
    if (!scroll) return;
    const measure = () =>
      setBelow(
        Math.max(0, Math.ceil((scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight) / 58)),
      );
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(scroll);
    const canvas = scroll.firstElementChild;
    if (canvas) observer?.observe(canvas);
    scroll.addEventListener('scroll', measure);
    measure();
    return () => {
      observer?.disconnect();
      scroll.removeEventListener('scroll', measure);
    };
  }, [children]);
  useEffect(() => {
    const element = panel.current;
    const wheel = (e: WheelEvent) => {
      if (e.ctrlKey) {
        e.preventDefault();
        onZoom(Math.max(1, Math.min(8, zoom * (e.deltaY < 0 ? 1.2 : 1 / 1.2))));
      }
    };
    element?.addEventListener('wheel', wheel, { passive: false });
    return () => element?.removeEventListener('wheel', wheel);
  }, [zoom, onZoom]);
  const seek = (x: number) => {
    const rect = ruler.current?.getBoundingClientRect();
    if (rect) onSeek(Math.max(0, Math.min(duration, ((x - rect.left) / rect.width) * duration)));
  };
  const step = Math.max(1, Math.ceil(duration / 6));
  return (
    <section
      ref={panel}
      className="take-timelines source-timeline-panel"
      aria-label="Timeline nguồn (các take đã chọn)"
    >
      <header>
        <strong>NGUỒN</strong>
        <span>
          {takeCount} take đang hiện · {segmentCount} đoạn
        </span>
        <Button
          type="button"
          aria-label="Thu nhỏ timeline nguồn"
          onClick={() => onZoom(Math.max(1, zoom / 1.25))}
        >
          −
        </Button>
        <span>{zoom.toFixed(1)}×</span>
        <Button
          type="button"
          aria-label="Phóng to timeline nguồn"
          onClick={() => onZoom(Math.min(8, zoom * 1.25))}
        >
          +
        </Button>
      </header>
      <div className="source-scroll">
        <div
          className="source-canvas"
          style={{ width: `calc(${String(zoom * 100)}% - ${String(180 * (zoom - 1))}px)` }}
        >
          <div className="shared-ruler-row">
            <span />
            <div
              className="shared-ruler"
              ref={ruler}
              role="slider"
              aria-label="Tua timeline nguồn"
              tabIndex={0}
              aria-valuemin={0}
              aria-valuemax={duration}
              aria-valuenow={time}
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId);
                seek(e.clientX);
              }}
              onPointerMove={(e) => {
                if (e.buttons) seek(e.clientX);
              }}
              onKeyDown={(e) => {
                if (['ArrowLeft', 'ArrowRight'].includes(e.key)) {
                  e.preventDefault();
                  e.stopPropagation();
                  onSeek(Math.max(0, Math.min(duration, time + (e.key === 'ArrowLeft' ? -1 : 1))));
                }
              }}
            >
              {Array.from({ length: Math.floor(duration / step) + 1 }, (_, i) => (
                <span
                  key={i}
                  style={{ left: `${String(((i * step) / Math.max(1, duration)) * 100)}%` }}
                >
                  {i * step}s
                </span>
              ))}
              <i
                className="shared-playhead"
                style={{ left: `${String((time / Math.max(1, duration)) * 100)}%` }}
              />
            </div>
            <span />
          </div>
          {children}
        </div>
      </div>
      {below > 0 && <small className="rows-below">+{below} take bên dưới ↓</small>}
    </section>
  );
}
