import { MonitorToolbar } from './MonitorToolbar';
import type { ReactNode } from 'react';
import { Button, Popover, IconText } from './ui';
import { useEffect, useRef, useState } from 'react';
import type { StudioBrowserClient } from '../../../packages/loopback-transport/src/browser-client/index';
import type {
  EditorProbe,
  MediaToolingView,
} from '../../../packages/loopback-transport/src/contracts/index';
import {
  boundaryPTS,
  frameDisplayTime,
  exactSeconds,
  frameList,
  previewSeconds,
  snapFrameIndex,
} from './editor-model';
import { optionalMessageKey, useI18n } from './i18n';
import {
  markViewer,
  editorErrorText,
  type Slot,
  type ViewerState,
  type SourceLoad,
} from './editor-stage-state';
import { Badge, ToolingNotice } from './editor-stage-status';

export function SourceViewer({
  client,
  view,
  load,
  label,
  chosen,
  available,
  tooling,
  onOpenSystem,
  onUpdate,
  onSave,
  onChoose,
  onCancelRevision,
  onClose,
  seekTo,
  presentation = 'full',
  pending = false,
  unchanged = false,
  feedback = '',
  toolbarExtras,
  canChoose = true,
}: {
  toolbarExtras?: ReactNode;
  canChoose?: boolean;
  seekTo?: { seconds: number };
  presentation?: 'full' | 'player' | 'inspector';
  pending?: boolean;
  unchanged?: boolean;
  feedback?: string;
  slot: Slot;
  client: StudioBrowserClient;
  view: ViewerState;
  load: SourceLoad | undefined;
  label: string;
  chosen: boolean;
  available: boolean;
  tooling: MediaToolingView | null;
  onOpenSystem?: () => void;
  onUpdate: (update: (view: ViewerState) => ViewerState) => void;
  onSave: () => void;
  onChoose: () => void;
  onCancelRevision: () => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const video = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  const [unreadable, setUnreadable] = useState(false);
  const list = load?.status === 'ready' ? frameList(load.probe) : null;
  useEffect(() => {
    const element = video.current;
    if (!element || !seekTo) return;
    const seek = () => {
      element.currentTime = seekTo.seconds + (list?.originSeconds ?? 0);
    };
    if (element.readyState >= 1) seek();
    else element.addEventListener('loadedmetadata', seek, { once: true });
    return () => element.removeEventListener('loadedmetadata', seek);
  }, [seekTo, list?.originSeconds]);
  const src = client.studioManagedAssetUrl?.(view.assetId) ?? null;
  const tooltip = t('editor.viewer.cutTooltip');
  const seek = (index: number) => {
    if (!list) return;
    const next = Math.min(Math.max(index, 0), list.frames.length - 1);
    onUpdate((v) => ({ ...v, playhead: next }));
    const element = video.current;
    if (element)
      element.currentTime = frameDisplayTime(list, next, true) + (list.originSeconds ?? 0);
  };
  const followPlayer = () => {
    const element = video.current;
    if (!list || !element) return;
    const index = snapFrameIndex(list, element.currentTime - (list.originSeconds ?? 0));
    onUpdate((v) => (v.playhead === index ? v : { ...v, playhead: index }));
  };
  const markIn = () => onUpdate((v) => markViewer(v, 'in', list?.maxOut ?? 0));
  const markOut = () => onUpdate((v) => markViewer(v, 'out', list?.maxOut ?? 0));
  const valid =
    list !== null &&
    view.inIndex !== null &&
    view.outIndex !== null &&
    view.inIndex < view.outIndex &&
    view.outIndex <= list.maxOut;
  const seconds = (index: number) =>
    list ? exactSeconds(boundaryPTS(list, index), list.timebase) : '?';
  const frameLabel = list
    ? t('editor.viewer.frameAt', {
        frame: view.playhead + 1,
        total: list.frames.length,
        seconds: seconds(view.playhead),
      })
    : '';
  const unsupportedReason =
    load?.status === 'ready' && !list
      ? (() => {
          const key = load.probe.unsupportedReason
            ? optionalMessageKey(`mediaSource.reason.${load.probe.unsupportedReason}`)
            : '';
          return key ? t(key) : (load.probe.unsupportedReason ?? '?');
        })()
      : null;
  return (
    <article
      className="editor-viewer"
      aria-label={presentation === 'inspector' ? t('editor.ux.inspector') : t('mediaSource.player')}
    >
      <header className="editor-viewer-header">
        <strong>
          {presentation === 'inspector' ? t('editor.ux.inspector') : t('mediaSource.player')}
        </strong>
        <span>{label}</span>
        {chosen && <Badge kind="ok" text={t('editor.badge.inUse')} />}
        <Button className="button button-quiet" type="button" onClick={onClose}>
          {t('common.close')}
        </Button>
      </header>
      {presentation !== 'inspector' && src && (
        <video
          ref={video}
          className="editor-player"
          src={src}
          controls={presentation !== 'player'}
          playsInline
          preload="metadata"
          aria-label={t('mediaSource.player')}
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onSeeked={followPlayer}
          onTimeUpdate={() => {
            if (video.current && !video.current.paused) followPlayer();
          }}
          onError={() => setUnreadable(true)}
        />
      )}
      {presentation === 'player' && (
        <>
          <span className="monitor-source-chip">Nguồn</span>
          <span className="monitor-frame-chip">
            {label} · <span>Khung {view.playhead + 1}</span>
          </span>
        </>
      )}
      {unreadable && <p className="field-note">{t('editor.viewer.unreadable')}</p>}
      {load?.status === 'loading' && <p className="field-note">{t('editor.ux.reading')}</p>}
      {load?.status === 'blocked' && (
        <ToolingNotice tooling={tooling} {...(onOpenSystem ? { onOpenSystem } : {})} />
      )}
      {load?.status === 'error' && (
        <p className="editor-notice" role="alert">
          {editorErrorText(t, load.code)}
        </p>
      )}
      {unsupportedReason !== null && (
        <p className="editor-notice" role="status">
          {t('editor.error.EDITOR_PROBE_UNSUPPORTED_TIMING')}{' '}
          {t('editor.unsupported', { reason: unsupportedReason })}
        </p>
      )}
      {list && (
        <>
          {presentation === 'player' ? (
            <MonitorToolbar
              playing={playing}
              time={previewSeconds(boundaryPTS(list, view.playhead), list.timebase)}
              total={previewSeconds(list.endPTS, list.timebase)}
              onPlay={() => {
                const el = video.current;
                if (el) {
                  if (el.paused) void el.play().catch(() => setPlaying(false));
                  else el.pause();
                }
              }}
              onStep={(delta) => seek(view.playhead + delta)}
              onMark={(edge) => (edge === 'in' ? markIn() : markOut())}
              extras={toolbarExtras}
              onFullscreen={() => {
                void video.current?.requestFullscreen?.();
              }}
            />
          ) : (
            presentation !== 'inspector' && (
              <>
                <div className="editor-frame-controls">
                  <span className="monitor-clock">
                    {list
                      ? `${String(Math.floor(previewSeconds(boundaryPTS(list, view.playhead), list.timebase) / 60)).padStart(2, '0')}:${(previewSeconds(boundaryPTS(list, view.playhead), list.timebase) % 60).toFixed(3).padStart(6, '0')} / ${String(Math.floor(previewSeconds(list.endPTS, list.timebase) / 60)).padStart(2, '0')}:${(previewSeconds(list.endPTS, list.timebase) % 60).toFixed(3).padStart(6, '0')}`
                      : ''}
                  </span>
                  <Button
                    type="button"
                    onClick={() => seek(view.playhead - 1)}
                    disabled={view.playhead <= 0}
                  >
                    {t('editor.viewer.prevFrame')}
                  </Button>
                  <span className="editor-figures">{frameLabel.split(' / ')[0] ?? frameLabel}</span>
                  <Button
                    type="button"
                    onClick={() => seek(view.playhead + 1)}
                    disabled={view.playhead >= list.frames.length - 1}
                  >
                    {t('editor.viewer.nextFrame')}
                  </Button>
                </div>
                <div className="editor-io">
                  <Button
                    className="button button-secondary"
                    type="button"
                    onClick={markIn}
                    title={tooltip}
                  >
                    {t('editor.viewer.markIn')}
                  </Button>
                  <Button
                    className="button button-secondary"
                    type="button"
                    onClick={markOut}
                    title={tooltip}
                  >
                    {t('editor.viewer.markOut')}
                  </Button>
                  <span className="editor-io-hint" role="note" title={tooltip} aria-label={tooltip}>
                    <IconText>ⓘ</IconText>
                  </span>
                </div>
              </>
            )
          )}
          {presentation !== 'player' && (
            <>
              <div className="editor-io-values editor-figures">
                <span>
                  {view.inIndex === null
                    ? t('editor.viewer.inUnset')
                    : t('editor.viewer.in', {
                        frame: view.inIndex + 1,
                        seconds: seconds(view.inIndex),
                      })}
                </span>
                <span>
                  {view.outIndex === null
                    ? t('editor.viewer.outUnset')
                    : t('editor.viewer.out', {
                        frame: view.outIndex,
                        seconds: seconds(view.outIndex),
                      })}
                </span>
                {valid && view.inIndex !== null && view.outIndex !== null && (
                  <span>
                    {t('editor.viewer.duration', {
                      seconds: exactSeconds(
                        BigInt(boundaryPTS(list, view.outIndex)) -
                          BigInt(boundaryPTS(list, view.inIndex)),
                        list.timebase,
                      ),
                      frames: view.outIndex - view.inIndex,
                    })}
                  </span>
                )}
              </div>
              {view.edit.kind === 'edit' && (
                <p className="field-note">{t('editor.viewer.revising')}</p>
              )}
              <div className="editor-viewer-actions">
                {view.edit.kind !== 'idle' && (
                  <Button
                    className="button button-primary"
                    type="button"
                    onClick={onSave}
                    disabled={!valid || pending || unchanged}
                  >
                    {pending
                      ? t('editor.save.saving')
                      : view.edit.kind === 'edit'
                        ? t('editor.ux.saveChanges')
                        : t('editor.viewer.saveRange')}
                  </Button>
                )}
                {view.edit.kind !== 'idle' && (
                  <Button className="button button-quiet" type="button" onClick={onCancelRevision}>
                    {view.edit.kind === 'new' ? 'Bỏ chọn' : t('editor.ux.cancel')}
                  </Button>
                )}
                {feedback && <span role="status">{feedback}</span>}
              </div>
            </>
          )}
        </>
      )}
      {!list && presentation === 'player' && (
        <MonitorToolbar
          playing={playing}
          time={0}
          total={0}
          frameReady={false}
          onPlay={() => {
            const el = video.current;
            if (el) {
              if (el.paused) void el.play().catch(() => setPlaying(false));
              else el.pause();
            }
          }}
          onStep={() => undefined}
          extras={toolbarExtras}
          onFullscreen={() => {
            void video.current?.requestFullscreen?.();
          }}
        />
      )}
      {presentation === 'full' && available && canChoose && (
        <div className="editor-viewer-actions">
          <Button
            className="button button-secondary"
            type="button"
            onClick={onChoose}
            disabled={chosen}
          >
            {chosen ? t('editor.viewer.chosen') : t('editor.viewer.chooseTake')}
          </Button>
        </div>
      )}
      {presentation === 'full' && load?.status === 'ready' && (
        <TechnicalDetails probe={load.probe} frameLabel={frameLabel} />
      )}
    </article>
  );
}

function rational(value: { num: number; den: number } | null | undefined) {
  return value ? `${String(value.num)}/${String(value.den)}` : '?';
}

/** "Thông tin kỹ thuật": collapsed by default; the cut never needs it to be usable. */
export function TechnicalDetails({
  probe,
  frameLabel,
}: {
  probe: EditorProbe;
  frameLabel: string;
}) {
  const { t } = useI18n();
  const reasonKey = probe.unsupportedReason
    ? optionalMessageKey(`mediaSource.reason.${probe.unsupportedReason}`)
    : '';
  return (
    <Popover
      label={t('editor.tech.title')}
      trigger={
        <Button className="editor-tech" aria-label={t('editor.tech.title')}>
          › Thông tin kỹ thuật
        </Button>
      }
    >
      <p>
        {probe.status === 'supported'
          ? probe.evidence === 'ffprobe'
            ? t('editor.tech.supported')
            : t('editor.tech.fixture')
          : t('editor.tech.unsupported', {
              reason: reasonKey ? t(reasonKey) : (probe.unsupportedReason ?? '?'),
            })}
      </p>
      {frameLabel && <p>{frameLabel}</p>}
      <ul>
        {probe.streams.map((stream) => (
          <li key={stream.index} className="mono">
            {stream.kind === 'video'
              ? t('editor.tech.video', {
                  codec: stream.codec ?? '?',
                  size:
                    stream.width != null && stream.height != null
                      ? `${String(stream.width)}×${String(stream.height)}`
                      : '?',
                  fps: rational(stream.fps),
                  timebase: rational(stream.timebase),
                  frames: stream.framePTS.length,
                })
              : t('editor.tech.audio', {
                  codec: stream.codec ?? '?',
                  rate: stream.sampleRate ?? '?',
                  channels: stream.channels ?? '?',
                })}{' '}
            {stream.endPTS !== null &&
              t('editor.tech.end', { end: stream.endPTS, origin: stream.originPTS ?? '?' })}
          </li>
        ))}
      </ul>
    </Popover>
  );
}
