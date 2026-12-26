import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { SlidersHorizontal, Volume2, Layers, GitBranch, ListChecks, Captions } from 'lucide-react';
import { Button, Menu, type MenuAction } from './ui';
import type { TimelineDocumentV1 } from '../../../packages/loopback-transport/src/contracts/index';

export const EditorToolbarContext = createContext<{
  workflow: HTMLElement | null;
  controls: HTMLElement | null;
}>({ workflow: null, controls: null });
export type InspectorTab =
  'properties' | 'audio' | 'subtitles' | 'transitions' | 'versions' | 'diagnostics';
const tabs = [
  ['properties', 'Thuộc tính', SlidersHorizontal],
  ['audio', 'Âm thanh', Volume2],
  ['subtitles', 'Phụ đề', Captions],
  ['transitions', 'Chuyển cảnh', Layers],
  ['versions', 'Bản dựng', GitBranch],
  ['diagnostics', 'Kiểm tra', ListChecks],
] as const;
export function InspectorTabs({
  tab,
  onTab,
  children,
  filmSubtitles = false,
}: {
  tab: InspectorTab;
  filmSubtitles?: boolean;
  onTab: (value: InspectorTab) => void;
  children: ReactNode;
}) {
  const visibleTabs = tabs
    .filter(([id]) => filmSubtitles || id !== 'subtitles')
    .map(([id, label, Icon]) => ({
      id,
      label: filmSubtitles && id === 'audio' ? 'Hoàn thiện' : label,
      Icon,
    }));
  return (
    <>
      <div className="editor-inspector-tabs" role="tablist" aria-label="Thuộc tính bản dựng">
        {visibleTabs.map(({ id, label, Icon }) => (
          <Button
            key={id}
            size="sm"
            role="tab"
            aria-label={label}
            title={label}
            aria-selected={tab === id}
            onClick={() => onTab(id)}
          >
            <Icon size={14} aria-hidden="true" />
            {tab === id && <span>{label}</span>}
          </Button>
        ))}
      </div>
      <div
        className="editor-inspector-content"
        role="tabpanel"
        aria-label={visibleTabs.find(({ id }) => id === tab)?.label}
      >
        {children}
      </div>
    </>
  );
}
export function ScopeToolbar({
  primary,
  navigation,
  version,
  versionTitle,
  undo,
  redo,
  undoDisabled,
  redoDisabled,
  inspectorOpen,
  onInspector,
  overflow,
  fallback,
}: {
  primary: ReactNode;
  navigation: MenuAction[];
  version: () => void;
  versionTitle?: string;
  undo: () => void;
  redo: () => void;
  undoDisabled: boolean;
  redoDisabled: boolean;
  inspectorOpen: boolean;
  onInspector: () => void;
  overflow: MenuAction[];
  fallback?: HTMLElement | null;
}) {
  const targets = useContext(EditorToolbarContext);
  const workflow = (
    <div className="editor-workflow-slot">
      {primary}
      <span className="editor-workflow-navigation">
        {navigation.map((a) => (
          <Button key={a.label} size="sm" disabled={a.disabled} onClick={a.run}>
            {a.label}
          </Button>
        ))}
      </span>
    </div>
  );
  const controls = (
    <>
      <Button
        size="sm"
        aria-label="Bản dựng đang chỉnh"
        title={versionTitle ?? 'Bản dựng đang chỉnh'}
        onClick={version}
      >
        ▤
      </Button>
      <Button size="sm" aria-label="Hoàn tác" disabled={undoDisabled} onClick={undo}>
        ↶
      </Button>
      <Button size="sm" aria-label="Làm lại" disabled={redoDisabled} onClick={redo}>
        ↷
      </Button>
      <Button
        size="sm"
        aria-label="Thuộc tính"
        aria-pressed={inspectorOpen}
        title={inspectorOpen ? 'Tập trung dựng' : 'Thuộc tính'}
        onClick={onInspector}
      >
        ☷
      </Button>
      <Menu actions={[...navigation, ...overflow]}>
        <Button size="sm" aria-label="Thêm thao tác" title="Thêm thao tác">
          ⋯
        </Button>
      </Menu>
    </>
  );
  if (!targets.workflow || !targets.controls)
    return fallback ? (
      createPortal(
        <>
          {workflow}
          {controls}
        </>,
        fallback,
      )
    ) : (
      <div className="editor-standalone-toolbar">
        {workflow}
        {controls}
      </div>
    );
  return (
    <>
      {createPortal(workflow, targets.workflow)}
      {createPortal(controls, targets.controls)}
    </>
  );
}
export const roleName = (role: string) =>
  ({ source: 'Âm thanh gốc', dialogue: 'Thoại', music: 'Nhạc nền', sfx: 'Hiệu ứng SFX' })[role] ??
  role;
export function MuteBadge({
  muted,
  onToggle,
  disabled = false,
}: {
  muted: boolean;
  onToggle?: (() => void) | undefined;
  disabled?: boolean | undefined;
}) {
  if (onToggle)
    return (
      <button
        type="button"
        className={`editor-mute-badge${muted ? ' is-muted' : ''}`}
        disabled={disabled}
        aria-pressed={muted}
        aria-label={muted ? 'Bật tiếng track' : 'Tắt tiếng track'}
        onClick={onToggle}
      >
        M
      </button>
    );
  return (
    <span
      className={`editor-mute-badge${muted ? ' is-muted' : ''}`}
      aria-disabled="true"
      aria-label={muted ? 'Đang tắt tiếng' : 'Đang có tiếng'}
      title="Trạng thái tiếng"
    >
      M
    </span>
  );
}
export function TrackBudget({
  document,
  film = false,
}: {
  document: Pick<TimelineDocumentV1, 'tracks'>;
  film?: boolean;
}) {
  const used = document.tracks.filter((t) => !t.archived).length;
  return (
    <p className="editor-track-budget">
      {film
        ? `Track âm thanh Phim: ${String(used)}/16 · Tổng đường tiếng khi xuất: ${String(used + 1)}/32`
        : `Track ${String(used)}/32 · còn ${String(32 - used)} · đủ thêm ${String(Math.floor((32 - used) / 2))} Shot`}
    </p>
  );
}
export function AudioTrackSummary({
  document,
  film = false,
  onMute,
  disabled,
}: {
  onMute?: (track: TimelineDocumentV1['tracks'][number]) => void;
  disabled?: boolean;
  document: Pick<TimelineDocumentV1, 'tracks' | 'clips' | 'ducking'>;
  film?: boolean;
}) {
  return (
    <>
      <TrackBudget document={document} film={film} />
      <h4>Track âm thanh</h4>
      {document.tracks
        .filter((t) => !t.archived && t.kind === 'audio')
        .map((t) => (
          <p key={t.id}>
            {roleName(t.audioRole)} ·{' '}
            {document.clips.filter((c) => !c.archived && c.trackId === t.id).length} clip{' '}
            <MuteBadge
              muted={t.muted || !t.enabled}
              onToggle={onMute ? () => onMute(t) : undefined}
              disabled={!!disabled || t.locked}
            />{' '}
            {t.gainDb} dB
            <small className="shot-audio-summary">
              {document.clips
                .filter((c) => !c.archived && c.trackId === t.id)
                .map(
                  (c, i) =>
                    `Clip ${String(i + 1)}: ${String(c.gainDb)} dB · ${c.muted ? 'tắt tiếng' : 'có tiếng'} · ${roleName(c.audioRole)} · fade ${c.fades.in?.length ?? '0'}/${c.fades.out?.length ?? '0'} khung`,
                )
                .join('; ')}
            </small>
          </p>
        ))}
      {document.ducking.some((d) => d.enabled) && (
        <p>Ducking theo bản dựng · xem thử xấp xỉ; bản xuất tính bằng FFmpeg</p>
      )}
      <p>Chọn clip để chỉnh âm thanh trong Thuộc tính.</p>
    </>
  );
}
export function AudioLanes({
  document,
  timeX,
  mapTime,
  onMute,
  disabled,
}: {
  onMute?: (track: TimelineDocumentV1['tracks'][number]) => void;
  disabled?: boolean;
  document: Pick<TimelineDocumentV1, 'tracks' | 'clips' | 'output'>;
  timeX: number;
  mapTime: (seconds: number) => number;
}) {
  const tracks = document.tracks.filter((t) => !t.archived && t.kind === 'audio'),
    fps = document.output.fps.num / document.output.fps.den;
  const root = useRef<HTMLDivElement>(null);
  const [below, setBelow] = useState(0);
  useLayoutEffect(() => {
    const element = root.current,
      scroller = element?.closest('.cut-strip,.film-scroll');
    if (!element || !scroller) return;
    const measure = () => {
      const bottom = scroller.getBoundingClientRect().bottom;
      setBelow(
        [...element.querySelectorAll('.editor-audio-row')].filter(
          (row) => row.getBoundingClientRect().bottom > bottom + 1,
        ).length,
      );
    };
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(scroller);
    scroller.addEventListener('scroll', measure);
    return () => {
      observer?.disconnect();
      scroller.removeEventListener('scroll', measure);
    };
  }, [tracks.length]);
  return (
    <div ref={root} className="editor-audio-lanes" aria-label="Các track âm thanh">
      {tracks.map((t) => (
        <div className="editor-audio-row" key={t.id}>
          <div className="editor-track-header">
            <Volume2 size={13} aria-hidden="true" />
            <span title={roleName(t.audioRole)}>{roleName(t.audioRole)}</span>
            <small>
              {document.clips.filter((c) => !c.archived && c.trackId === t.id).length} clip
            </small>
            <MuteBadge
              muted={t.muted || !t.enabled}
              onToggle={onMute ? () => onMute(t) : undefined}
              disabled={!!disabled || t.locked}
            />
            <small>{t.gainDb} dB</small>
          </div>
          {document.clips
            .filter((c) => !c.archived && c.trackId === t.id)
            .map((c) => (
              <span
                className="editor-audio-clip"
                key={c.id}
                title={`${roleName(c.audioRole)} · ${String(c.gainDb)} dB${c.muted ? ' · tắt tiếng' : ''}`}
                style={{
                  left: mapTime(Number(c.startFrame) / fps),
                  width: Math.max(
                    2,
                    mapTime(Number(BigInt(c.startFrame) + BigInt(c.durationFrames)) / fps) -
                      mapTime(Number(c.startFrame) / fps),
                  ),
                }}
              >
                {roleName(c.audioRole)}
              </span>
            ))}
        </div>
      ))}
      {!!tracks.length && <span className="editor-audio-playhead" style={{ left: timeX }} />}
      {below > 0 && <div className="editor-track-fold">↓ Còn {below} track âm thanh bên dưới</div>}
    </div>
  );
}
