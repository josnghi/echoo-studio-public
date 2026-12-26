import { useEffect, useRef, useState } from 'react';
import type { StudioBrowserClient } from '../../../packages/loopback-transport/src/browser-client/index';
import type {
  PreviewStripView,
  TimelineDocumentV1,
} from '../../../packages/loopback-transport/src/contracts/index';
import { Button } from './ui';
import { CutPictures } from './CutPictures';
import { useCutViewport, cutX } from './useCutViewport';
import { AudioLanes, TrackBudget } from './EditorShell';
import {
  sceneLane,
  sceneBlockFlags,
  scenePreviewItems,
  type ScenePinnedRange,
  type SceneView,
} from './scene-model';
import type { EditorStageController } from './useEditorStage';
import type { useSceneEditing } from './useSceneEditing';
import { sceneItems, sceneTrimLimits } from './scene-model';
export type SceneLaneControls = { startShot: (key: string, x: number, y: number) => void };
export function SceneLane({
  scene,
  assembly,
  document,
  ranges,
  client,
  strips,
  library,
  selected,
  onSelect,
  time,
  playing,
  seekSerial,
  playSerial,
  onSeek,
  editing,
  onControls,
}: {
  editing: ReturnType<typeof useSceneEditing>;
  onControls: (controls: SceneLaneControls | null) => void;
  scene: SceneView;
  assembly: SceneView['assemblies'][number];
  document: TimelineDocumentV1;
  ranges: Record<string, ScenePinnedRange>;
  client: StudioBrowserClient;
  strips: Record<string, PreviewStripView>;
  library: NonNullable<EditorStageController['library']>;
  selected: string | null;
  onSelect: (id: string) => void;
  time: number;
  playing: boolean;
  seekSerial: number;
  playSerial: number;
  onSeek: (time: number) => void;
}) {
  const [zoom, setZoom] = useState(1),
    lane = sceneLane(assembly);
  // Imported audio can extend beyond the last Shot; retain its full time axis without editing pins.
  const laneEnd = lane.at(-1)?.end ?? 0n,
    documentEnd = document.clips.reduce((end, clip) => {
      if (
        clip.archived ||
        !document.tracks.some((track) => track.id === clip.trackId && !track.archived)
      )
        return end;
      const clipEnd = BigInt(clip.startFrame) + BigInt(clip.durationFrames);
      return clipEnd > end ? clipEnd : end;
    }, 0n);
  if (
    document.clips.some((c) => !c.archived && !c.lanes.includes('video')) &&
    documentEnd > laneEnd
  )
    lane.push({
      id: `audio_tail_${documentEnd.toString()}`,
      kind: 'gap',
      start: laneEnd,
      end: documentEnd,
    });
  const fps = document.output.fps.num / document.output.fps.den;
  const seconds = Number(lane.at(-1)?.end ?? 0n) / fps;
  const seek = (value: number) => onSeek(Math.max(0, Math.min(seconds, value)));
  const viewport = useCutViewport(
    lane.map((i) => Number(i.end - i.start) / fps),
    time,
    playing,
    zoom,
    seekSerial,
    playSerial,
  );
  const clips = scenePreviewItems(document, assembly, ranges);
  const [ghost, setGhost] = useState<{ x: number; y: number; label: string } | null>(null);
  const [insertAt, setInsertAt] = useState<number | null>(null);
  const drag = useRef<{
    key: string;
    kind: 'shot' | 'block' | 'in' | 'out';
    x: number;
    y: number;
    lastX: number;
    lastY: number;
    lifted: boolean;
  } | null>(null);
  const latest = useRef({ editing, scene, zoom });
  latest.current = { editing, scene, zoom };
  const begin = (
    kind: NonNullable<typeof drag.current>['kind'],
    key: string,
    x: number,
    y: number,
  ) => {
    if (editing.pending) return;
    drag.current = { key, kind, x, y, lastX: x, lastY: y, lifted: false };
  };
  useEffect(() => {
    onControls({ startShot: (key, x, y) => begin('shot', key, x, y) });
    return () => onControls(null);
  });
  useEffect(() => {
    let animation = 0;
    const insertion = (x: number) => {
      const blocks = Array.from(
        viewport.canvas.current?.querySelectorAll<HTMLElement>('.scene-block:not(.scene-gap)') ??
          [],
      );
      const index = blocks.findIndex((el) => {
        const b = el.getBoundingClientRect();
        return x < b.left + b.width / 2;
      });
      return index < 0 ? blocks.length : index;
    };
    const clear = () => {
      drag.current = null;
      setGhost(null);
      setInsertAt(null);
      cancelAnimationFrame(animation);
    };
    const inside = (x: number, y: number) => {
      const box = viewport.strip.current?.getBoundingClientRect();
      return !!box && x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
    };
    const scroll = () => {
      const d = drag.current,
        strip = viewport.strip.current;
      if (!d?.lifted || !strip) return;
      const box = strip.getBoundingClientRect();
      if (d.lastY >= box.top && d.lastY <= box.bottom) {
        const delta = d.lastX < box.left + 32 ? -10 : d.lastX > box.right - 32 ? 10 : 0;
        if (delta) {
          viewport.override();
          strip.scrollLeft += delta;
          setInsertAt(insertion(d.lastX));
        }
      }
      animation = requestAnimationFrame(scroll);
    };
    const move = (event: PointerEvent) => {
      const d = drag.current;
      if (!d) return;
      d.lastX = event.clientX;
      d.lastY = event.clientY;
      if (!d.lifted && Math.hypot(event.clientX - d.x, event.clientY - d.y) < 5) return;
      if (!d.lifted) {
        d.lifted = true;
        animation = requestAnimationFrame(scroll);
      }
      setGhost({
        x: event.clientX,
        y: event.clientY,
        label:
          d.kind === 'in' || d.kind === 'out'
            ? 'Cắt mép khối'
            : d.kind === 'shot'
              ? 'Thêm shot'
              : 'Chuyển shot',
      });
      setInsertAt(inside(event.clientX, event.clientY) ? insertion(event.clientX) : null);
    };
    const up = (event: PointerEvent) => {
      const d = drag.current,
        e = latest.current.editing;
      if (d?.lifted && !e.pending) {
        if (d.kind === 'in' || d.kind === 'out')
          e.trim(
            d.key,
            d.kind,
            BigInt(Math.round(((event.clientX - d.x) * fps) / (44 * latest.current.zoom))),
          );
        else if (inside(event.clientX, event.clientY)) {
          const index = insertion(event.clientX);
          if (d.kind === 'shot') {
            const shot = latest.current.scene.shots.find((s) => s.key === d.key);
            if (shot) e.insert(shot, index);
          } else {
            const items = e.ctx ? sceneItems(e.ctx.assembly) : [],
              from = items.findIndex((i) => i.id === d.key);
            e.reorder(
              d.key,
              Math.max(0, Math.min(items.length - 1, index > from ? index - 1 : index)),
            );
          }
        }
      }
      clear();
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') clear();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('keydown', key);
    return () => {
      clear();
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('keydown', key);
    };
  }, [fps]);
  return (
    <section className="scene-lane with-audio-lanes" aria-label="Lane cảnh">
      <header>
        <strong>
          Cảnh {scene.sceneOrder} · {lane.length} khối
        </strong>
        <TrackBudget document={document} />
        <Button size="sm" onClick={viewport.toggle} aria-pressed={viewport.follow}>
          Theo con trỏ
        </Button>
        <label>
          Thu phóng{' '}
          <input
            aria-label="Thu phóng cảnh"
            type="range"
            min="1"
            max="8"
            step="0.5"
            value={zoom}
            onChange={(e) => {
              viewport.beforeZoom();
              setZoom(Number(e.target.value));
            }}
          />
        </label>
      </header>
      <div
        className="cut-strip"
        ref={viewport.strip}
        onScroll={viewport.onScroll}
        onWheel={viewport.override}
      >
        <div className="scene-canvas" ref={viewport.canvas}>
          <div
            className="scene-ruler"
            role="slider"
            tabIndex={0}
            aria-label="Vị trí bản dựng"
            aria-valuemin={0}
            aria-valuemax={seconds}
            aria-valuenow={time}
            aria-valuetext={`${time.toFixed(2)} s`}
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
            {lane.map((i) => (
              <span
                key={i.id}
                style={{ width: Math.max(24, (Number(i.end - i.start) / fps) * 44 * zoom) }}
              >
                {(Number(i.start) / fps).toFixed(1)}s
              </span>
            ))}
          </div>
          <div className="scene-blocks" aria-busy={editing.pending}>
            <span className="picture-lane-label">Hình · Các Shot</span>
            {lane.map((item) => {
              const block = assembly.blocks.find((b) => b.groupId === item.id);
              const shot = scene.shots.find((s) => s.key === block?.shotKey);
              const marker = assembly.reservations.find((m) => m.markerId === item.id);
              const title = block
                ? `Shot ${String(shot?.shotOrder ?? '?')} · ${shot?.assemblies.find((a) => a.assemblyId === block.pin.assemblyId)?.title ?? block.pin.assemblyId}`
                : marker
                  ? `${marker.label} · Không phải footage`
                  : 'Khoảng trống';
              const own = clips.filter((c) => c.blockId === item.id);
              return (
                <div
                  className={`cut-block scene-block scene-${item.kind}${selected === item.id ? ' selected' : ''}`}
                  key={item.id}
                  data-scene-item={item.id}
                  data-pin={
                    block
                      ? `${block.pin.assemblyId}:${String(block.pin.assemblyRevision)}:${String(block.pin.timelineRevision)}`
                      : undefined
                  }
                  data-start-frame={item.start.toString()}
                  data-end-frame={item.end.toString()}
                  tabIndex={0}
                  role="button"
                  aria-pressed={selected === item.id}
                  title={`${title} · ${(Number(item.end - item.start) / fps).toFixed(3)} s`}
                  style={{ width: Math.max(24, (Number(item.end - item.start) / fps) * 44 * zoom) }}
                  onClick={() => onSelect(item.id)}
                  onPointerDown={(event) => {
                    onSelect(item.id);
                    if (block) begin('block', item.id, event.clientX, event.clientY);
                  }}
                  onKeyDown={(e) => {
                    if (block && e.altKey && ['ArrowLeft', 'ArrowRight'].includes(e.key)) {
                      e.preventDefault();
                      const items = sceneItems(assembly),
                        from = items.findIndex((i) => i.id === item.id);
                      const to = from + (e.key === 'ArrowLeft' ? -1 : 1);
                      if (to >= 0 && to < items.length) editing.reorder(item.id, to);
                    }
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onSelect(item.id);
                    }
                  }}
                >
                  {block &&
                    (['in', 'out'] as const).map((edge) => {
                      const limits =
                        editing.ctx && sceneTrimLimits(editing.ctx, item.id, edge, ranges);
                      return (
                        <button
                          key={edge}
                          className={`scene-trim scene-trim-${edge}`}
                          aria-label={`Cắt ${edge === 'in' ? 'đầu' : 'cuối'} ${title}`}
                          disabled={editing.pending || !limits}
                          title={
                            !limits
                              ? 'Mép khối không phải một clip hình'
                              : 'Kéo mép hoặc dùng ←/→; Shift: 10 khung'
                          }
                          onClick={(event) => event.stopPropagation()}
                          onPointerDown={(event) => {
                            event.stopPropagation();
                            begin(edge, item.id, event.clientX, event.clientY);
                          }}
                          onKeyDown={(event) => {
                            event.stopPropagation();
                            if (['ArrowLeft', 'ArrowRight'].includes(event.key)) {
                              event.preventDefault();
                              editing.trim(
                                item.id,
                                edge,
                                BigInt(
                                  (event.key === 'ArrowLeft' ? -1 : 1) * (event.shiftKey ? 10 : 1),
                                ),
                              );
                            }
                          }}
                        >
                          ↔
                        </button>
                      );
                    })}
                  <div className="scene-pictures">
                    {own.map((clip) => {
                      const ref = document.clips.find((c) => c.id === clip.clipId);
                      const range =
                        ref && ranges[`${ref.segmentId}:${String(ref.segmentRevision)}`];
                      return range && ref ? (
                        <span
                          key={ref.id}
                          data-segment-pin={`${ref.segmentId}:${String(ref.segmentRevision)}`}
                          data-source-in={ref.sourceInPTS}
                          data-source-out={ref.sourceOutPTS}
                          style={{ flex: clip.end - clip.start }}
                        >
                          <CutPictures
                            client={client}
                            range={{
                              ...range,
                              segmentId: ref.segmentId,
                              segmentRevision: ref.segmentRevision,
                              inPTS: ref.sourceInPTS,
                              outPTS: ref.sourceOutPTS,
                              seconds: clip.end - clip.start,
                            }}
                            {...(strips[range.assetId] ? { strip: strips[range.assetId] } : {})}
                          />
                        </span>
                      ) : (
                        <span key={clip.clipId} className="cut-no-pictures">
                          Nguồn chưa sẵn sàng
                        </span>
                      );
                    })}
                  </div>
                  <strong className="scene-block-label">{title}</strong>
                  <small>{(Number(item.end - item.start) / fps).toFixed(1)} s</small>
                  {block &&
                    sceneBlockFlags(block, library).map((f) => (
                      <span key={f.kind} className={`scene-flag ${f.kind}`} title={f.text}>
                        {f.text}
                      </span>
                    ))}
                </div>
              );
            })}
          </div>
          <AudioLanes
            document={document}
            disabled={editing.pending}
            onMute={(t) =>
              editing.mix([
                {
                  kind: 'setMix',
                  target: { kind: 'track', id: t.id },
                  mix: {
                    gainDb: t.gainDb,
                    muted: !t.muted,
                    fades: t.fades,
                    opacityFades: t.opacityFades,
                  },
                },
              ])
            }
            timeX={viewport.x}
            mapTime={(seconds) => cutX(viewport.geometry, seconds)}
          />
          {insertAt !== null && (
            <span
              className="scene-insertion"
              style={{
                left: (() => {
                  const boxes = Array.from(
                    viewport.canvas.current?.querySelectorAll<HTMLElement>(
                      '.scene-block:not(.scene-gap)',
                    ) ?? [],
                  );
                  const el = boxes[insertAt];
                  return el ? el.offsetLeft : (viewport.canvas.current?.scrollWidth ?? 0);
                })(),
              }}
            />
          )}
          <span className="scene-playhead" style={{ left: viewport.x }} />
        </div>
      </div>
      {ghost && (
        <div className="scene-ghost" style={{ left: ghost.x + 12, top: ghost.y + 12 }}>
          {ghost.label}
        </div>
      )}
    </section>
  );
}
