import { SkipBack, SkipForward } from 'lucide-react';
import type { ReactNode } from 'react';
import { Button, IconButton } from './ui';
import { clockTime } from './TakeMetadata';
export function MonitorToolbar({
  playing,
  time,
  total,
  onPlay,
  onStep,
  onMark,
  extras,
  onFullscreen,
  playLabel,
  frameReady = true,
  playDisabledReason,
  fullscreenReady = true,
}: {
  playing: boolean;
  time: number;
  total: number;
  onPlay: () => void;
  onStep: (delta: number) => void;
  onMark?: (edge: 'in' | 'out') => void;
  extras?: ReactNode;
  onFullscreen: () => void;
  playLabel?: string;
  frameReady?: boolean;
  playDisabledReason?: string | undefined;
  fullscreenReady?: boolean;
}) {
  return (
    <div className="monitor-toolbar" role="toolbar" aria-label="Điều khiển xem">
      <IconButton
        variant="ghost"
        label="◀ khung"
        tooltip="Lùi một khung"
        onClick={() => onStep(-1)}
        disabledReason={
          !frameReady
            ? 'Đợi nguồn có danh sách khung đã xác minh, hoặc chọn take khác để bước khung.'
            : undefined
        }
      >
        <SkipBack size={16} strokeWidth={1.8} aria-hidden="true" />
      </IconButton>
      <Button
        className="monitor-play"
        variant="primary"
        aria-label={playLabel ?? (playing ? 'Tạm dừng' : 'Phát')}
        title="Phát / dừng (Space)"
        onClick={onPlay}
        disabledReason={playDisabledReason}
      >
        {playing ? 'Ⅱ' : '▶'}
      </Button>
      <IconButton
        variant="ghost"
        label="khung ▶"
        tooltip="Tiến một khung"
        onClick={() => onStep(1)}
        disabledReason={
          !frameReady
            ? 'Đợi nguồn có danh sách khung đã xác minh, hoặc chọn take khác để bước khung.'
            : undefined
        }
      >
        <SkipForward size={16} strokeWidth={1.8} aria-hidden="true" />
      </IconButton>
      <time>
        {clockTime(time, true)} <span>/ {clockTime(total, true)}</span>
      </time>
      <span className="toolbar-divider" />
      {(['in', 'out'] as const).map((edge) => (
        <Button
          key={edge}
          size="sm"
          aria-label={edge === 'in' ? 'Đặt điểm vào' : 'Đặt điểm ra'}
          title="Vị trí xem trước có thể lệch một vài khung hình. Điểm cắt khi dựng được xác định theo khung hình."
          disabledReason={
            !onMark
              ? 'Chọn nguồn để đặt điểm vào/ra; clip trong bản dựng được cắt bằng tay nắm.'
              : undefined
          }
          onClick={() => onMark?.(edge)}
        >
          <kbd>{edge === 'in' ? 'I' : 'O'}</kbd>
          <span className="wide-label">{edge === 'in' ? 'Đặt điểm vào' : 'Đặt điểm ra'}</span>
          <span className="compact-label">{edge === 'in' ? 'Vào' : 'Ra'}</span>
        </Button>
      ))}
      <span className="toolbar-spacer" />
      {extras}
      <IconButton
        className="monitor-fullscreen"
        variant="ghost"
        label="Toàn màn hình xem thử"
        tooltip="Toàn màn hình"
        onClick={onFullscreen}
        disabledReason={!fullscreenReady ? 'Chọn take có video để mở toàn màn hình.' : undefined}
      >
        ⛶
      </IconButton>
    </div>
  );
}
