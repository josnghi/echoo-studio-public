import { useEffect, useState, type PointerEvent as ReactPointerEvent } from 'react';
type Sizes = { library: number; inspector: number; monitor: number };
function breakpoint() {
  return window.innerWidth < 1280 ? 'tablet' : window.innerWidth < 1600 ? 'laptop' : 'desktop';
}
function read(): Sizes {
  const defaults = {
    library: breakpoint() === 'desktop' ? 300 : 260,
    inspector: 300,
    monitor: 0,
  };
  try {
    const v = JSON.parse(
      localStorage.getItem('echoo.editor.panels.' + breakpoint()) ?? 'null',
    ) as Sizes | null;
    return v &&
      Number.isFinite(v.library) &&
      Number.isFinite(v.inspector) &&
      Number.isFinite(v.monitor)
      ? {
          library: Math.max(240, Math.min(420, v.library)),
          inspector: Math.max(280, Math.min(320, v.inspector)),
          monitor: v.monitor > 0 ? Math.max(332, Math.min(window.innerHeight - 351, v.monitor)) : 0,
        }
      : defaults;
  } catch {
    return defaults;
  }
}
export function useEditorPanels() {
  const [sizes, setSizes] = useState(read);
  useEffect(() => {
    const resize = () => setSizes(read());
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, []);
  const start = (axis: keyof Sizes, e: ReactPointerEvent<HTMLElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    const element = e.currentTarget,
      x = e.clientX,
      y = e.clientY,
      initial = {
        ...sizes,
        monitor:
          sizes.monitor > 0
            ? sizes.monitor
            : (document.querySelector('.footage-preview')?.getBoundingClientRect().height ?? 350),
      };
    const move = (event: PointerEvent) => {
      const next = {
        ...initial,
        [axis]:
          axis === 'monitor'
            ? Math.max(
                window.innerHeight >= 1000 ? 534 : 354,
                Math.min(
                  window.innerHeight - (window.innerHeight >= 1000 ? 463 : 441),
                  initial.monitor + event.clientY - y,
                ),
              )
            : Math.max(
                axis === 'library' ? 240 : 280,
                Math.min(
                  axis === 'library' ? 420 : 320,
                  initial[axis] + (axis === 'inspector' ? x - event.clientX : event.clientX - x),
                ),
              ),
      };
      setSizes(next);
      try {
        localStorage.setItem('echoo.editor.panels.' + breakpoint(), JSON.stringify(next));
      } catch {
        /* In-memory sizes. */
      }
    };
    const end = () => {
      element.removeEventListener('pointermove', move);
      element.removeEventListener('pointerup', end);
      element.removeEventListener('pointercancel', end);
    };
    element.addEventListener('pointermove', move);
    element.addEventListener('pointerup', end);
    element.addEventListener('pointercancel', end);
  };
  return { sizes, start };
}
