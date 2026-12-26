import { clockTime } from './TakeMetadata';
import { useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import type {
  EditorLibraryTakeView,
  EditorLibrarySegmentView,
} from '../../../packages/loopback-transport/src/contracts/index';
import type { StudioBrowserClient } from '../../../packages/loopback-transport/src/browser-client/index';
import type {
  PreviewStripView,
  MediaSourceStreamView,
} from '../../../packages/loopback-transport/src/contracts/index';
import {
  boundaryPTS,
  frameDisplayTime,
  previewSeconds,
  snapFrameIndex,
  takeProbe,
  type FrameList,
} from './editor-model';
import { useSegmentDrag } from './useSegmentDrag';
import { rangeLanes, type CutRange } from './footage-model';
import { useI18n } from './i18n';
import { PreviewTile } from './PreviewTile';
import { Button, ContextMenu, IconText, Tooltip } from './ui';
export function TakeTimeline({
  take,
  summary,
  label,
  segments,
  list,
  timingList = list,
  selection,
  selectedId,
  playhead,
  pins,
  onOpen,
  onSelect,
  onRange,
  loading,
  color,
  durationScale,
  time = 0,
  client,
  strip,
  onHide,
  onDelete,
  onAdd,
  editKind = 'idle',
  onSeekFrame,
  onInsertPointer,
  usage = [],
  readError,
  onRetry,
}: {
  readError?: string;
  onRetry?: () => void;
  take: Pick<EditorLibraryTakeView, 'assetId' | 'available' | 'source' | 'unavailableReason'>;
  summary?: MediaSourceStreamView;
  label: string;
  segments: EditorLibrarySegmentView[];
  list: FrameList | null;
  timingList?: FrameList | null;
  selection: { inIndex: number; outIndex: number } | null;
  selectedId: string | null;
  playhead: number | null;
  pins: CutRange[];
  onOpen: () => boolean | undefined;
  onSelect: (s: EditorLibrarySegmentView) => void;
  onRange: (a: number, b: number, focus?: number, kind?: 'new' | 'edit') => void;
  editKind?: 'idle' | 'new' | 'edit';
  onSeekFrame?: (index: number) => void;
  onInsertPointer?: (phase: 'move' | 'drop' | 'cancel', id: string, x: number, y: number) => void;
  usage?: Array<{ segmentId: string }>;
  loading: boolean;
  color: number;
  durationScale?: number;
  time?: number;
  client?: StudioBrowserClient;
  strip?: PreviewStripView;
  onHide?: () => void;
  onDelete?: (segment: EditorLibrarySegmentView) => void;
  onAdd?: (segment?: EditorLibrarySegmentView) => void;
}) {
  const { t } = useI18n();
  const rail = useRef<HTMLDivElement>(null);
  const drag = useRef<{
    start: number;
    end: number;
    at: number;
    handle: 'in' | 'out' | 'slip' | 'new';
    x: number;
    y: number;
    motion: 'slip' | 'insert' | null;
    segmentId: string | null;
  } | null>(null);
  const moved = useRef(false);
  const longPress = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [locked, setLocked] = useState(false),
    [tooltip, setTooltip] = useState('');
  const video = takeProbe(take)?.video ?? summary ?? timingList;
  const selected = segments.find((s) => s.segmentId === selectedId);
  const gripDrag = useSegmentDrag(selected?.segmentId ?? '', locked ? undefined : onInsertPointer);
  const changed =
    !selected ||
    !selection ||
    !list ||
    boundaryPTS(list, selection.inIndex) !== selected.inPTS ||
    boundaryPTS(list, selection.outIndex) !== selected.outPTS;
  const duration = video?.endPTS ? previewSeconds(video.endPTS, video.timebase) : 0;
  const scale = Math.max(1, durationScale ?? duration);
  const pct = (pts: string, tb = video?.timebase) => {
    const index = timingList
      ? pts === timingList.endPTS
        ? timingList.frames.length
        : timingList.frames.indexOf(pts)
      : -1;
    const seconds =
      timingList && index >= 0
        ? frameDisplayTime(timingList, index)
        : tb
          ? previewSeconds(pts, tb)
          : 0;
    return (100 * seconds) / scale;
  };
  const position = (a: string, b: string, tb = video?.timebase) => ({
    left: `${String(pct(a, tb))}%`,
    width: `${String(Math.max(0.1, pct(b, tb) - pct(a, tb)))}%`,
  });
  const frame = (event: PointerEvent) => {
    const rect = rail.current?.getBoundingClientRect();
    if (!list || !rect) return 0;
    const seconds = Math.max(0, (event.clientX - rect.left) / rect.width) * scale;
    return seconds >= duration ? list.maxOut : snapFrameIndex(list, seconds);
  };
  const begin = (e: PointerEvent, handle: 'in' | 'out' | 'slip' | 'new') => {
    if (locked || e.button !== 0) return;
    if (!list) {
      onOpen();
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    moved.current = false;
    const at = frame(e);
    if (handle === 'new' && onOpen() === false) return;
    drag.current = {
      start: handle === 'new' ? at : (selection?.inIndex ?? at),
      end: handle === 'new' ? Math.min(at + 1, list.maxOut) : (selection?.outIndex ?? at + 1),
      at,
      handle,
      x: e.clientX,
      y: e.clientY,
      motion: null,
      segmentId: selected?.segmentId ?? null,
    };
    if (handle !== 'slip') rail.current?.setPointerCapture?.(e.pointerId);
  };
  const move = (e: PointerEvent) => {
    const d = drag.current;
    if (!d || !list || locked) return;
    clearTimeout(longPress.current);
    moved.current = moved.current || frame(e) !== d.at;
    if (d.handle === 'slip' && d.segmentId) {
      if (!d.motion) {
        if (Math.max(Math.abs(e.clientX - d.x), Math.abs(e.clientY - d.y)) < 4) return;
        d.motion = 'slip';
        rail.current?.setPointerCapture?.(e.pointerId);
      }
      if (d.motion === 'insert') {
        onInsertPointer?.('move', d.segmentId, e.clientX, e.clientY);
        return;
      }
    }
    const at = frame(e);
    let a = d.start,
      b = d.end;
    if (d.handle === 'slip') {
      const delta = Math.max(-a, Math.min(list.maxOut - b, at - d.at));
      a += delta;
      b += delta;
    } else if (d.handle === 'in') a = Math.min(at, b - 1);
    else if (d.handle === 'out') b = Math.max(a + 1, at);
    else {
      a = Math.min(d.start, at, list.maxOut - 1);
      b = Math.max(a + 1, at, d.start + 1);
    }
    a = Math.max(0, a);
    b = Math.min(list.maxOut, b);
    onRange(
      a,
      b,
      d.handle === 'out' || d.handle === 'new' ? b - 1 : a,
      d.handle === 'new' ? 'new' : 'edit',
    );
    setTooltip(
      `${previewSeconds(boundaryPTS(list, a), list.timebase).toFixed(3)} – ${previewSeconds(boundaryPTS(list, b), list.timebase).toFixed(3)} s`,
    );
  };
  const lanes = rangeLanes(segments);
  const active = playhead !== null;
  const currentTime = time;
  return (
    <section
      className="take-timeline filmstrip-row"
      aria-label={label}
      data-active={active}
      data-locked={locked}
      style={
        {
          '--take-color': `var(--take-${String(color % 4)})`,
          '--overlap-lanes': Math.max(...lanes.map((l) => l.lane), 0),
        } as CSSProperties
      }
    >
      <header>
        <Button
          type="button"
          aria-label={t('editor.take.openIn', { slot: label })}
          onClick={onOpen}
        >
          <span title={label}>
            {label.startsWith('Video nhập · ') ? label : <>Take {color + 1}</>}
          </span>
        </Button>
        <small>{clockTime(duration)}</small>
        {client && (
          <PreviewTile client={client} assetId={take.assetId} {...(strip ? { strip } : {})} />
        )}
        {loading && <small>{t('editor.ux.reading')}</small>}
      </header>
      <div className="take-rail-stack">
        <div
          ref={rail}
          className="take-rail"
          onDoubleClick={(e) => {
            const target = (e.target as HTMLElement).closest('[data-segment-id]');
            const hit =
              segments.find((s) => s.segmentId === target?.getAttribute('data-segment-id')) ??
              selected;
            if (hit) {
              e.stopPropagation();
              onAdd?.(hit);
            }
          }}
          onPointerDown={(e) => {
            if (e.target !== e.currentTarget) return;
            begin(e, 'new');
          }}
          onPointerMove={move}
          onPointerUp={(e) => {
            if (
              drag.current?.handle === 'new' &&
              !moved.current &&
              list &&
              strip?.status === 'ready'
            ) {
              const index = frame(e);
              const tile =
                [...strip.tiles].reverse().find((tile) => tile.frameIndex <= index) ??
                strip.tiles[0];
              if (tile) onSeekFrame?.(tile.frameIndex);
            } else if (moved.current) move(e);
            drag.current = null;
            clearTimeout(longPress.current);
            setTooltip('');
          }}
          onPointerCancel={() => {
            if (drag.current?.motion === 'insert' && drag.current.segmentId)
              onInsertPointer?.('cancel', drag.current.segmentId, 0, 0);
            drag.current = null;
            clearTimeout(longPress.current);
            setTooltip('');
          }}
        >
          <div
            className="filmstrip"
            style={{ width: `${String(duration > 0 ? (duration / scale) * 100 : 100)}%` }}
          >
            {take.available &&
            !readError &&
            strip?.status === 'unavailable' &&
            strip.reason === 'unsupported_source' ? (
              <span className="filmstrip-neutral">Không có hình xem trước — dùng I/O</span>
            ) : take.available && (readError || strip?.status === 'unavailable') ? (
              <span className="take-read-error">
                <span>{readError ?? 'Không đọc được hình xem trước.'}</span>
                <Button size="sm" onPointerDown={(e) => e.stopPropagation()} onClick={onRetry}>
                  Thử lại
                </Button>
              </span>
            ) : !take.available ? (
              <span className="filmstrip-neutral">
                {take.unavailableReason ?? 'Nguồn không khả dụng'}
              </span>
            ) : client && strip?.status === 'ready' ? (
              strip.tiles.map((tile, i) => {
                const times = {
                  frames: strip.tiles.map((t) => t.pts),
                  endPTS: video?.endPTS ?? tile.pts,
                  timebase: video?.timebase ?? { num: 1, den: 1 },
                };
                const start = frameDisplayTime(times, i);
                const next = strip.tiles[i + 1];
                const end = next ? frameDisplayTime(times, i + 1) : duration;
                return (
                  <div
                    className="filmstrip-cell"
                    data-frame-index={tile.frameIndex}
                    key={tile.frameIndex}
                    style={{
                      left: `${String((start / Math.max(duration, 0.001)) * 100)}%`,
                      width: `${String(((end - start) / Math.max(duration, 0.001)) * 100)}%`,
                    }}
                  >
                    <PreviewTile
                      client={client}
                      assetId={take.assetId}
                      strip={strip}
                      pts={tile.pts}
                    />
                  </div>
                );
              })
            ) : (
              <span className="filmstrip-neutral">Đang tải…</span>
            )}
          </div>
          {lanes.map(({ segment: s, number, lane }) => (
            <div key={s.segmentId}>
              <ContextMenu
                actions={[
                  {
                    label: 'Thêm vào bản dựng',
                    icon: <IconText>＋</IconText>,
                    run: () => onAdd?.(s),
                  },
                  {
                    label: 'Xóa',
                    icon: <IconText>🗑</IconText>,
                    shortcut: 'Delete',
                    disabled: usage.some((e) => e.segmentId === s.segmentId),
                    reason: 'Đoạn đang dùng trong bản dựng. Bỏ các clip tham chiếu để xóa đoạn.',
                    run: () => {
                      onDelete?.(s);
                    },
                  },
                ]}
              >
                <div
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (['Enter', ' '].includes(e.key)) {
                      e.preventDefault();
                      onSelect(s);
                    }
                  }}
                  title={`Đoạn ${String(number)} · ${label} · ${previewSeconds(s.inPTS, s.timebase).toFixed(3)} → ${previewSeconds(s.outPTS, s.timebase).toFixed(3)} · Nhấp để chọn · kéo xuống bản dựng`}
                  onClick={() => {
                    if (!moved.current) onSelect(s);
                    moved.current = false;
                  }}
                  className="source-block"
                  data-segment-id={s.segmentId}
                  aria-label={t('editor.ux.range', { n: number, take: label })}
                  aria-pressed={selectedId === s.segmentId}
                  style={{ ...position(s.inPTS, s.outPTS, s.timebase), top: 2 }}
                  onPointerDown={(e) => {
                    moved.current = false;
                    // Radix owns touch long-press; starting a slip here would cancel its trigger.
                    if (e.pointerType === 'touch') return;
                    if (selectedId === s.segmentId && selection) begin(e, 'slip');
                  }}
                >
                  {selected?.segmentId !== s.segmentId && (
                    <span className="segment-number">{number}</span>
                  )}
                  {selected?.segmentId === s.segmentId && (
                    <Tooltip
                      text={
                        locked
                          ? 'Hàng đã khóa. Mở khóa hàng để kéo đoạn.'
                          : 'Kéo đoạn vào bản dựng; Enter để thêm đoạn.'
                      }
                    >
                      <span
                        className="segment-drag"
                        role="button"
                        tabIndex={0}
                        aria-disabled={locked}
                        aria-label="Kéo đoạn vào bản dựng"
                        style={{
                          left: 12,
                          top: 0,
                        }}
                        {...gripDrag}
                        onPointerDown={(e) => {
                          e.stopPropagation();
                          gripDrag.onPointerDown(e);
                        }}
                        onPointerMove={(e) => {
                          e.stopPropagation();
                          gripDrag.onPointerMove(e);
                        }}
                        onPointerUp={(e) => {
                          e.stopPropagation();
                          gripDrag.onPointerUp(e);
                        }}
                        onKeyDown={(e) => {
                          if (!locked && ['Enter', ' '].includes(e.key)) {
                            e.preventDefault();
                            e.stopPropagation();
                            onAdd?.(selected);
                          }
                        }}
                      >
                        <span className="segment-number grip-number">{number}</span>
                      </span>
                    </Tooltip>
                  )}

                  {usage.filter((e) => e.segmentId === s.segmentId).length > 0 && (
                    <small className="segment-use-badge">
                      trong bản dựng ×{usage.filter((e) => e.segmentId === s.segmentId).length}
                    </small>
                  )}
                </div>
              </ContextMenu>
              {lanes.some((item) => item.lane > 0) && (
                <Button
                  className="range-bracket"
                  aria-label={`Chọn đoạn ${String(number)} · ${label}`}
                  data-segment-id={s.segmentId}
                  style={{ ...position(s.inPTS, s.outPTS, s.timebase), top: 58 + lane * 24 }}
                  onClick={() => onSelect(s)}
                />
              )}
            </div>
          ))}
          {pins
            .filter(
              (p) =>
                !segments.some(
                  (s) =>
                    s.inPTS === p.inPTS &&
                    s.outPTS === p.outPTS &&
                    s.timebase.num === p.timebase.num &&
                    s.timebase.den === p.timebase.den,
                ),
            )
            .map((p, i) => (
              <span
                key={i}
                className="pinned-range"
                aria-label={t('editor.ux.pin', { n: i + 1 })}
                data-in-pts={p.inPTS}
                data-out-pts={p.outPTS}
                style={position(p.inPTS, p.outPTS, p.timebase)}
              />
            ))}
          {selection && list && (
            <div
              className={`range-selection ${editKind === 'new' ? 'provisional' : editKind === 'edit' ? 'editing' : 'idle-selection'}${changed ? ' dirty' : ''}`}
              data-testid="range-selection"
              style={position(
                boundaryPTS(list, selection.inIndex),
                boundaryPTS(list, selection.outIndex),
                list.timebase,
              )}
              onPointerDown={(e) => begin(e, 'slip')}
            >
              {(['in', 'out'] as const).map((end) => (
                <span
                  role="slider"
                  tabIndex={locked ? -1 : 0}
                  key={end}
                  aria-label={t(`editor.ux.${end}`)}
                  aria-valuemin={0}
                  aria-valuemax={list.maxOut}
                  aria-valuenow={end === 'in' ? selection.inIndex : selection.outIndex}
                  className={`range-handle ${end}`}
                  onPointerDown={(e) => begin(e, end)}
                  onKeyDown={(e) => {
                    if (locked || !['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
                    e.preventDefault();
                    e.stopPropagation();
                    const delta = e.key === 'ArrowLeft' ? -1 : 1;
                    onRange(
                      end === 'in'
                        ? Math.max(0, Math.min(selection.outIndex - 1, selection.inIndex + delta))
                        : selection.inIndex,
                      end === 'out'
                        ? Math.max(
                            selection.inIndex + 1,
                            Math.min(list.maxOut, selection.outIndex + delta),
                          )
                        : selection.outIndex,
                    );
                  }}
                />
              ))}
            </div>
          )}
          <span
            className={`take-playhead ${active ? '' : 'ghost'}`}
            style={{ left: `${String((currentTime / scale) * 100)}%` }}
          />
          {tooltip && (
            <span className="drag-time" role="status">
              {tooltip}
            </span>
          )}
        </div>
        <div className="take-controls">
          {' '}
          {selected && (
            <Button
              type="button"
              className="overlay-add"
              aria-label="Thêm đoạn đã chọn vào bản dựng"
              title="Thêm vào bản dựng"
              style={{
                left: `calc(${position(selected.inPTS, selected.outPTS, selected.timebase).left} + ${position(selected.inPTS, selected.outPTS, selected.timebase).width} - 24px)`,
              }}
              onClick={() => onAdd?.(selected)}
            >
              ＋
            </Button>
          )}
        </div>
      </div>
      <div className="take-row-icons">
        <Button type="button" aria-label={`Ẩn ${label}`} title="Ẩn khỏi timeline" onClick={onHide}>
          ◉
        </Button>
        <Button
          type="button"
          aria-label={`Khóa ${label}`}
          aria-pressed={locked}
          title="Khóa thao tác kéo trên take"
          onClick={() => setLocked((old) => !old)}
        >
          {locked ? '🔒' : '🔓'}
        </Button>
      </div>
    </section>
  );
}
