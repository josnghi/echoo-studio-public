import { ScanLine } from 'lucide-react';
import { useCutViewport, cutX } from './useCutViewport';
import { takeProbe } from './editor-model';
import { Button, IconButton, ContextMenu } from './ui';
import { useRef, useState, useEffect, type CSSProperties } from 'react';
import type { EditorLibraryShotView } from '../../../packages/loopback-transport/src/contracts/index';
import type { StudioBrowserClient } from '../../../packages/loopback-transport/src/browser-client/index';
import type { PreviewStripView } from '../../../packages/loopback-transport/src/contracts/index';
import { cutRange, takeSegments, type HistoricalRanges, type CutEntry } from './footage-model';
import { useI18n } from './i18n';
import { CutPictures } from './CutPictures';
import { clockTime } from './TakeMetadata';
import { AudioLanes } from './EditorShell';
import type { TimelineDocumentV1 } from '../../../packages/loopback-transport/src/contracts/index';
export type CutInsertControls = {
  hover: (x: number, y: number) => void;
  drop: (id: string, x: number, y: number) => void;
  clear: () => void;
};
export function CutTimeline({
  document,
  buildContext,
  shot,
  history,
  entries,
  onUpdate,
  selectedId,
  onSelect,
  savedId,
  onPreview,
  takeLabel,
  pending,
  client,
  strips = {},
  selectedClip = null,
  time = 0,
  playing = false,
  seekSerial = 0,
  playSerial = 0,
  flash,
  onInsert,
  onInsertControls,
  revision,
  onTrim,
  onSeek,
}: {
  document?: TimelineDocumentV1 | undefined;
  onSeek?: (seconds: number) => void;
  revision?: number | null;
  onTrim?: (index: number, edge: 'in' | 'out', pts: string) => void;
  history: HistoricalRanges;
  shot: EditorLibraryShotView;
  entries: CutEntry[];
  onUpdate: (entries: CutEntry[], label?: string) => void;
  selectedId: string | null;
  onSelect: (entry: CutEntry, index: number) => boolean | undefined;
  savedId: string | null;
  buildContext?: string;
  onPreview: (refs: CutEntry[]) => void;
  takeLabel: (id: string) => string;
  pending: boolean;
  client: StudioBrowserClient;
  strips?: Record<string, PreviewStripView>;
  selectedClip?: number | null;
  time?: number;
  playing?: boolean;
  seekSerial?: number;
  playSerial?: number;
  flash?: { index: number; serial: number; text: string } | null;
  onInsert?: (id: string, index: number) => void;
  onInsertControls?: (controls: CutInsertControls | null) => void;
}) {
  const { t } = useI18n();
  const saved = shot.assemblies.find((a) => a.assemblyId === savedId),
    shown = entries;
  const ranges = shown.map((entry) => cutRange(shot, entry, history)),
    seconds = ranges.reduce((n, r) => n + (r?.seconds ?? 0), 0);
  const timelineSeconds = document
    ? (Number(
        document.markers
          .filter((m) => !m.archived && m.reservesTime && m.endFrame !== null)
          .reduce(
            (end, m) => {
              if (m.endFrame === null) return end;
              const next = BigInt(m.endFrame);
              return next > end ? next : end;
            },
            document.clips
              .filter((c) => !c.archived)
              .reduce((end, c) => {
                const next = BigInt(c.startFrame) + BigInt(c.durationFrames);
                return next > end ? next : end;
              }, 0n),
          ),
      ) *
        document.output.fps.den) /
      document.output.fps.num
    : seconds;
  const [zoom, setZoom] = useState(1);
  const viewport = useCutViewport(
    ranges.map((r) => r?.seconds ?? 0),
    time,
    playing,
    zoom,
    seekSerial,
    playSerial,
  );
  const { canvas } = viewport;
  const changeZoom = (next: number) => {
    viewport.beforeZoom();
    setZoom(Math.max(1, Math.min(8, next)));
  };
  const rate = shot.takes[0] && takeProbe(shot.takes[0])?.video?.fps;
  const fps = rate ? rate.num / rate.den : 30;
  const seek = (at: number) => onSeek?.(Math.max(0, Math.min(seconds, at)));
  const target = useRef<HTMLElement>(null);
  const [insertAt, setInsertAt] = useState<number | null>(null);
  const [flashAt, setFlashAt] = useState<number | null>(null);
  useEffect(() => {
    if (!flash) return;
    setFlashAt(flash.index);
    viewport.reveal(flash.index);
    const timer = setTimeout(() => setFlashAt(null), 1000);
    return () => clearTimeout(timer);
  }, [flash?.serial]);
  const insertion = (x: number) => {
    const blocks = Array.from(canvas.current?.querySelectorAll('.cut-block') ?? []);
    const index = blocks.findIndex((e) => {
      const b = e.getBoundingClientRect();
      return x < b.left + b.width / 2;
    });
    return index < 0 ? shown.length : index;
  };
  useEffect(() => {
    const inside = (x: number, y: number) => {
      const box = target.current?.getBoundingClientRect();
      return !!box && x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
    };
    onInsertControls?.({
      hover: (x, y) => setInsertAt(inside(x, y) ? insertion(x) : null),
      drop: (id, x, y) => {
        if (inside(x, y) && shot.segments.some((s) => s.segmentId === id && !s.archived))
          onInsert?.(id, insertion(x));
        setInsertAt(null);
      },
      clear: () => setInsertAt(null),
    });
    return () => onInsertControls?.(null);
  }, [savedId, shot, onInsert, onInsertControls, shown]);
  const drag = useRef<{
    index: number;
    x: number;
    y: number;
    lifted: boolean;
    timer?: ReturnType<typeof setTimeout>;
  } | null>(null);
  const [ghost, setGhost] = useState<{ x: number; y: number; index: number } | null>(null);
  const cancelDrag = () => {
    clearTimeout(drag.current?.timer);
    drag.current = null;
    setGhost(null);
    setInsertAt(null);
  };
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') cancelDrag();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);
  const dragged = useRef(false);
  const move = (from: number, to: number) => {
    if (pending || to < 0 || to >= entries.length || from === to) return;
    const next = [...entries],
      item = next.splice(from, 1)[0];
    if (!item) return;
    next.splice(to, 0, item);
    onUpdate(next, `di chuyển clip ${String(from + 1)}`);
    onSelect(item, to);
  };
  const remove = (index: number) => {
    if (!pending)
      onUpdate(
        entries.filter((_, i) => i !== index),
        `bỏ clip ${String(index + 1)} khỏi bản dựng`,
      );
  };
  return (
    <section
      className={`cut-timeline picture-cut-timeline${document?.tracks.some((t) => !t.archived && t.kind === 'audio') ? ' with-shot-audio' : ''}`}
      aria-label={t('editor.ux.cut')}
      ref={target}
    >
      <header>
        <span className="section-label cut-heading">BẢN DỰNG SHOT</span>
        <strong className="cut-name" title={buildContext ?? saved?.title}>
          <span className="cut-build-context">
            {buildContext ??
              (saved
                ? saved.title
                : savedId
                  ? 'Chưa tải được bản dựng đã chọn'
                  : 'Chưa có bản dựng')}
          </span>
        </strong>
        <span className="cut-stats">
          r{revision ?? saved?.timelineRevision ?? 0} · {shown.length} clip ·{' '}
          {timelineSeconds.toFixed(3)} s
        </span>
        <Button
          type="button"
          aria-label="Xem thử bản dựng"
          disabled={!shown.length || ranges.some((r) => !r)}
          onClick={() => onPreview(shown)}
        >
          ▶
        </Button>
        <time>{clockTime(time, true)}</time>
        <IconButton
          size="sm"
          label="Theo playhead"
          variant={viewport.follow ? 'accent' : 'ghost'}
          tooltip="Theo playhead · tự cuộn khi phát; cuộn tay để tạm tắt"
          aria-pressed={viewport.follow}
          onClick={viewport.toggle}
        >
          <ScanLine size={16} strokeWidth={1.8} />
        </IconButton>
        <Button type="button" aria-label="Thu nhỏ bản dựng" onClick={() => changeZoom(zoom - 1)}>
          −
        </Button>
        <span className="cut-zoom">{zoom}×</span>
        <Button
          type="button"
          aria-label="Phóng to bản dựng thêm"
          onClick={() => changeZoom(zoom + 1)}
        >
          +
        </Button>
      </header>
      {!shown.length && (
        <p className="cut-empty">
          Kéo đoạn vào đây, nhấp đúp vào đoạn, hoặc bấm ＋ Thêm vào bản dựng
        </p>
      )}
      <div
        className="cut-strip"
        ref={viewport.strip}
        tabIndex={0}
        aria-label="Vùng cuộn bản dựng"
        onScroll={viewport.onScroll}
        onWheel={viewport.override}
        onPointerDown={(e) => {
          if (!(e.target instanceof Element) || !e.target.closest('.cut-block, .cut-ruler'))
            viewport.override();
        }}
        onKeyDown={(e) => {
          if (
            e.target === e.currentTarget &&
            ['ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(e.key)
          )
            viewport.override();
        }}
      >
        <div
          className="cut-canvas"
          ref={canvas}
          style={{
            width: `${String(zoom * 100)}%`,
            minWidth: `${String(shown.length * 104 + (document ? 148 : 0))}px`,
            ...(document?.tracks.some((t) => !t.archived && t.kind === 'audio')
              ? {
                  height: `calc(var(--shot-ruler-row, 24px) + var(--shot-picture-row, 64px) + ${String(document.tracks.filter((t) => !t.archived && t.kind === 'audio').length * 30)}px)`,
                }
              : {}),
          }}
        >
          <div
            className="cut-ruler"
            role="slider"
            tabIndex={0}
            aria-label="Vị trí bản dựng"
            aria-valuemin={0}
            aria-valuemax={seconds}
            aria-valuenow={time}
            aria-valuetext={clockTime(time, true)}
            onPointerDown={(e) => {
              if (e.button !== 0) return;
              e.currentTarget.setPointerCapture(e.pointerId);
              seek(viewport.timeAt(e.clientX));
            }}
            onPointerMove={(e) => {
              if (e.currentTarget.hasPointerCapture(e.pointerId)) seek(viewport.timeAt(e.clientX));
            }}
            onKeyDown={(e) => {
              if (
                !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)
              )
                return;
              e.preventDefault();
              e.stopPropagation();
              seek(
                e.key === 'Home'
                  ? 0
                  : e.key === 'End'
                    ? seconds
                    : time +
                      (['ArrowLeft', 'ArrowDown'].includes(e.key) ? -1 : 1) *
                        (e.shiftKey ? 1 : 1 / fps),
              );
            }}
          >
            {Array.from({ length: Math.floor(seconds) + 1 }, (_, tick) => (
              <span key={tick} style={{ left: cutX(viewport.geometry, tick) }}>
                {tick}s
              </span>
            ))}
          </div>
          <div className="cut-picture-row">
            {document?.tracks.some((t) => !t.archived && t.kind === 'audio') && (
              <span className="picture-lane-label cut-picture-label">Hình · V1</span>
            )}
            {shown.map((entry, i) => {
              const r = ranges[i],
                s = shot.segments.find((s) => s.segmentId === entry.segmentId);
              const number = s
                ? takeSegments(shot, s.assetId ?? '').findIndex(
                    (x) => x.segmentId === s.segmentId,
                  ) + 1
                : 0;
              const color =
                Math.max(
                  0,
                  shot.takes.findIndex((t) => t.assetId === r?.assetId),
                ) % 4;
              return (
                <div
                  className="cut-block"
                  key={'id' in entry ? String(entry.id) : i}
                  data-cut-index={i}
                  data-flash={flashAt === i}
                  data-segment-id={entry.segmentId}
                  data-seconds={r?.seconds}
                  data-in-pts={r?.inPTS}
                  data-out-pts={r?.outPTS}
                  data-selected={selectedId === entry.segmentId}
                  data-focused={selectedClip === i}
                  data-saving={pending}
                  style={
                    {
                      transform:
                        insertAt !== null && i >= insertAt ? 'translateX(36px)' : undefined,
                      width: `calc(${String(seconds ? ((r?.seconds ?? 0) / seconds) * 100 : 100 / shown.length)}% - ${String((Math.max(0, shown.length - 1) * 4) / Math.max(1, shown.length))}px)`,
                      '--take-color': `var(--take-${String(color)})`,
                    } as CSSProperties
                  }
                >
                  <ContextMenu
                    actions={[
                      { label: t('editor.ux.remove'), run: () => remove(i) },
                      { label: 'Di chuyển sang trái', run: () => move(i, i - 1) },
                      { label: 'Di chuyển sang phải', run: () => move(i, i + 1) },
                    ]}
                  >
                    <div
                      role="button"
                      tabIndex={0}
                      className="cut-select"
                      aria-label={`Clip ${String(i + 1)} · ${t('editor.ux.range', { n: number, take: takeLabel(r?.assetId ?? '') })}`}
                      aria-pressed={selectedClip === i}
                      onClick={() => {
                        if (!dragged.current) onSelect(entry, i);
                        dragged.current = false;
                      }}
                      onFocus={() => onSelect(entry, i)}
                      onPointerDown={(e) => {
                        if (e.button !== 0) return;
                        dragged.current = false;
                        if (onSelect(entry, i) === false) return;
                        if (pending) return;
                        const start = {
                          index: i,
                          x: e.clientX,
                          y: e.clientY,
                          lifted: e.pointerType !== 'touch',
                        };
                        drag.current = start;
                        if (e.pointerType === 'touch')
                          drag.current.timer = setTimeout(() => {
                            if (drag.current === start) start.lifted = true;
                          }, 500);
                        e.currentTarget.setPointerCapture?.(e.pointerId);
                      }}
                      onPointerMove={(e) => {
                        const start = drag.current;
                        if (
                          !start?.lifted ||
                          Math.hypot(e.clientX - start.x, e.clientY - start.y) < 4
                        )
                          return;
                        dragged.current = true;
                        setGhost({ index: i, x: e.clientX, y: e.clientY });
                        setInsertAt(insertion(e.clientX));
                      }}
                      onPointerUp={(e) => {
                        const start = drag.current;
                        const box = target.current?.getBoundingClientRect();
                        if (
                          start?.lifted &&
                          dragged.current &&
                          box &&
                          e.clientX >= box.left &&
                          e.clientX <= box.right &&
                          e.clientY >= box.top &&
                          e.clientY <= box.bottom
                        ) {
                          const at = insertion(e.clientX);
                          move(
                            start.index,
                            Math.max(0, Math.min(shown.length - 1, at > start.index ? at - 1 : at)),
                          );
                        }
                        cancelDrag();
                      }}
                      onPointerCancel={cancelDrag}
                      onKeyDown={(e) => {
                        if (['Enter', ' '].includes(e.key)) {
                          e.preventDefault();
                          onSelect(entry, i);
                          return;
                        }
                        if (!['ArrowLeft', 'ArrowRight', 'Delete', 'Backspace'].includes(e.key))
                          return;
                        e.preventDefault();
                        e.stopPropagation();
                        if (e.key === 'Delete' || e.key === 'Backspace') remove(i);
                        else move(i, i + (e.key === 'ArrowLeft' ? -1 : 1));
                      }}
                    >
                      {r && (
                        <CutPictures
                          client={client}
                          range={r}
                          {...(strips[r.assetId] ? { strip: strips[r.assetId] } : {})}
                        />
                      )}
                      <span className="cut-number">{i + 1}</span>
                      {s && s.revision !== entry.segmentRevision && (
                        <span className="cut-version-note" title={t('editor.ux.old')}>
                          {t('editor.ux.old')}
                        </span>
                      )}
                      <span
                        className="cut-source-badge"
                        title={`${String(i + 1)} · ${r && takeLabel(r.assetId).startsWith('Video nhập · ') ? takeLabel(r.assetId) : 'Take ' + String(color + 1)} · Đoạn ${String(number)} · ${(r?.seconds ?? 0).toFixed(3)} s${s && s.revision !== entry.segmentRevision ? ' · Phiên bản cũ' : ''}`}
                      >
                        <span className="cut-label">
                          {i + 1} ·{' '}
                          {r && takeLabel(r.assetId).startsWith('Video nhập · ')
                            ? takeLabel(r.assetId)
                            : 'Take ' + String(color + 1)}{' '}
                          · Đoạn {number}
                        </span>
                        <small className="cut-duration">
                          {pending ? 'Đang lưu…' : (r?.seconds ?? 0).toFixed(3) + ' s'}
                        </small>
                      </span>
                    </div>
                  </ContextMenu>
                  {onTrim &&
                    r &&
                    (['in', 'out'] as const).map((edge) => (
                      <Button
                        key={edge}
                        className={'cut-trim cut-trim-' + edge}
                        aria-label={`Cắt ${edge} clip ${String(i + 1)}`}
                        onPointerDown={(e) => {
                          if (e.button !== 0 || pending) return;
                          const x = e.clientX,
                            element = e.currentTarget;
                          element.setPointerCapture(e.pointerId);
                          const done = (up: PointerEvent) => {
                            element.removeEventListener('pointerup', done);
                            const box = element.parentElement?.getBoundingClientRect();
                            const bounds = cutRange(shot, entry, history),
                              limit = cutRange(
                                shot,
                                {
                                  segmentId: entry.segmentId,
                                  segmentRevision: entry.segmentRevision,
                                },
                                history,
                              );
                            if (!box || !bounds || !limit) return;
                            const delta = BigInt(
                              Math.round(
                                ((up.clientX - x) / box.width) *
                                  Number(BigInt(bounds.outPTS) - BigInt(bounds.inPTS)),
                              ),
                            );
                            const proposed =
                              BigInt(edge === 'in' ? bounds.inPTS : bounds.outPTS) + delta;
                            const min =
                              BigInt(edge === 'in' ? limit.inPTS : bounds.inPTS) +
                              (edge === 'out' ? 1n : 0n);
                            const max =
                              BigInt(edge === 'out' ? limit.outPTS : bounds.outPTS) -
                              (edge === 'in' ? 1n : 0n);
                            onTrim(
                              i,
                              edge,
                              (proposed < min ? min : proposed > max ? max : proposed).toString(),
                            );
                          };
                          element.addEventListener('pointerup', done, { once: true });
                        }}
                      >
                        │
                      </Button>
                    ))}
                </div>
              );
            })}
          </div>
          {insertAt !== null && (
            <i
              className="cut-insert-marker"
              data-insert-index={insertAt}
              data-position={insertAt + 1}
              style={{
                left:
                  String(
                    insertAt === shown.length
                      ? 100
                      : (ranges.slice(0, insertAt).reduce((n, r) => n + (r?.seconds ?? 0), 0) /
                          Math.max(0.001, seconds)) *
                          100,
                  ) + '%',
              }}
            />
          )}
          {document && (
            <AudioLanes
              document={document}
              timeX={viewport.x}
              mapTime={(value) => cutX(viewport.geometry, value)}
            />
          )}
          <i className="cut-playhead" style={{ left: viewport.x }} />
        </div>
      </div>
      {ghost && (
        <div className="cut-drag-ghost" style={{ left: ghost.x + 12, top: ghost.y + 12 }}>
          Clip {ghost.index + 1}
        </div>
      )}
    </section>
  );
}
