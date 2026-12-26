import { useEffect, useRef, type PointerEvent } from 'react';
export type SegmentDrag = (
  phase: 'move' | 'drop' | 'cancel',
  id: string,
  x: number,
  y: number,
) => void;
/** Touch must hold before lift; mouse lifts after the first deliberate movement. */
export function useSegmentDrag(id: string, onDrag?: SegmentDrag) {
  const gesture = useRef<{
    x: number;
    y: number;
    pointer: number;
    lifted: boolean;
    timer?: ReturnType<typeof setTimeout>;
  } | null>(null);
  const latest = useRef(onDrag);
  latest.current = onDrag;
  const cancel = () => {
    clearTimeout(gesture.current?.timer);
    gesture.current = null;
    latest.current?.('cancel', id, 0, 0);
  };
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') cancel();
    };
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('keydown', key);
      clearTimeout(gesture.current?.timer);
    };
  }, [id]);
  return {
    onPointerDown: (e: PointerEvent<HTMLElement>) => {
      if (e.button !== 0 || !onDrag) return;
      const start = { x: e.clientX, y: e.clientY, pointer: e.pointerId, lifted: false };
      gesture.current = start;
      if (e.pointerType === 'touch')
        gesture.current.timer = setTimeout(() => {
          if (gesture.current === start) {
            start.lifted = true;
            latest.current?.('move', id, start.x, start.y);
          }
        }, 500);
      e.currentTarget.setPointerCapture?.(e.pointerId);
    },
    onPointerMove: (e: PointerEvent<HTMLElement>) => {
      const start = gesture.current;
      if (!start) return;
      if (start.pointer !== e.pointerId) return;
      if (Math.hypot(e.clientX - start.x, e.clientY - start.y) < 4) return;
      if (e.pointerType !== 'touch') start.lifted = true;
      if (start.lifted) latest.current?.('move', id, e.clientX, e.clientY);
      else cancel();
    },
    onPointerUp: (e: PointerEvent<HTMLElement>) => {
      const start = gesture.current;
      if (!start) return;
      if (start.pointer !== e.pointerId) return;
      clearTimeout(start.timer);
      gesture.current = null;
      latest.current?.(start.lifted ? 'drop' : 'cancel', id, e.clientX, e.clientY);
    },
    onPointerCancel: cancel,
  };
}
