import { Button } from './ui';
import { useRef } from 'react';
import { useSegmentDrag, type SegmentDrag } from './useSegmentDrag';
export function LibrarySegment({
  id,
  label,
  onDrag,
  onSelect,
}: {
  id: string;
  label: string;
  onDrag?: SegmentDrag;
  onSelect?: () => void;
}) {
  const dragged = useRef(false);
  const handlers = useSegmentDrag(id, (phase, segmentId, x, y) => {
    if (phase === 'move') dragged.current = true;
    onDrag?.(phase, segmentId, x, y);
  });
  return (
    <Button
      className="library-segment"
      title={label}
      aria-label={label + ' · kéo vào bản dựng'}
      {...handlers}
      onPointerDown={(event) => {
        dragged.current = false;
        handlers.onPointerDown(event);
      }}
      onClick={() => {
        if (!dragged.current) onSelect?.();
      }}
    >
      {label}
    </Button>
  );
}
