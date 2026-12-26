import { Button } from './ui';
import { useState } from 'react';
import type { EditorLibrarySegmentView } from '../../../packages/loopback-transport/src/contracts/index';
import { exactSeconds } from './editor-model';
export function ArchivedTakeRanges({
  segments,
  onRestore,
  className = 'archived-take-ranges',
  pending = false,
  error,
}: {
  error?: string | undefined;
  className?: string;
  pending?: boolean;
  segments: EditorLibrarySegmentView[];
  onRestore?: (segment: EditorLibrarySegmentView) => void;
}) {
  const [attempted, setAttempted] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  if (!segments.length) return null;
  return (
    <details className={className} open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>Đoạn đã xóa ({segments.length})</summary>
      {open &&
        [...segments]
          .sort((a, b) => Number(BigInt(a.inPTS) - BigInt(b.inPTS)))
          .map((segment) => (
            <div key={segment.segmentId}>
              <div className="archived-block">
                <span
                  title={`${exactSeconds(segment.inPTS, segment.timebase)}–${exactSeconds(segment.outPTS, segment.timebase)} s`}
                >
                  {exactSeconds(segment.inPTS, segment.timebase)}–
                  {exactSeconds(segment.outPTS, segment.timebase)} s
                </span>
                <Button
                  size="sm"
                  variant="ghost"
                  type="button"
                  disabled={pending || !onRestore}
                  onClick={() => {
                    setAttempted(segment.segmentId);
                    onRestore?.(segment);
                  }}
                >
                  Khôi phục
                </Button>
              </div>
              {attempted === segment.segmentId && error && <small role="alert">{error}</small>}
            </div>
          ))}
    </details>
  );
}
