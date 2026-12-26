import type { StudioContentView } from '../../../packages/loopback-transport/src/contracts/studio-production';
import { FilmRenderLoudness, FilmVoiceLines } from './audio/FilmFinishing';
import { ensureImportedAudioSegment } from './audio/imported-audio-segment';
import {
  planVoiceRecording,
  type VoiceLine,
} from '../../../packages/loopback-transport/src/contracts/studio-production';
import { FilmSubtitles } from './subtitles/FilmSubtitles';
import { AudioMixer } from './AudioMixControls';
import { defaultFilmAudioFinishing, FilmTransitions } from './audio/FilmAudioControls';
import { useEffect, useRef, useState } from 'react';
import type { StudioBrowserClient } from '../../../packages/loopback-transport/src/browser-client/index';
import type {
  EditorAssemblyPin,
  EditorCommandResult,
  EditorLibraryView,
  EditorLibraryImportedSourceView,
  EditorOperation,
  FilmView,
  TimelineDocumentV1,
} from '../../../packages/loopback-transport/src/contracts/index';
import type { EditorStageController } from './useEditorStage';
import type { SceneSaveStatus } from './SceneMode';
import { Button, Dialog } from './ui';
import { SequencePreview, type SequenceControls } from './SequencePreview';
import { assemblySeconds, newEditorId, shotCutOutput } from './editor-model';
import { codeOf } from './editor-stage-state';
import { ScopeToolbar, InspectorTabs, AudioLanes, type InspectorTab } from './EditorShell';
import './scene.css';
import './film.css';
import { cutX } from './useCutViewport';
import { ImportedMediaBin } from './ImportedMediaBin';
import { auditionedPreviewDifferences } from './editor-guidance';
import { removeFilmBlock } from './film-model';

type Head = NonNullable<Awaited<ReturnType<NonNullable<StudioBrowserClient['studioEditorRead']>>>>;
const labels = {
  current: 'Đang dùng bản đã ghim',
  newer_scene_build: 'Có bản Cảnh mới',
  different_scene_build: 'Cảnh đang dùng phương án khác',
  scene_archived: 'Bản Cảnh đã lưu trữ',
  source_unavailable: 'Nguồn Cảnh không dùng được',
  profile_mismatch: 'Định dạng Cảnh khác Phim',
  scene_ready_for_placeholder: 'Đã có bản Cảnh để thay giữ chỗ',
};
const pinOf = (a: {
  assemblyId: string;
  revision: number;
  timelineId: string | null;
  timelineRevision: number | null;
}): EditorAssemblyPin | null =>
  a.timelineId && a.timelineRevision !== null
    ? {
        assemblyId: a.assemblyId,
        assemblyRevision: a.revision,
        timelineId: a.timelineId,
        timelineRevision: a.timelineRevision,
      }
    : null;

/** Film uses the existing Dựng regions and shared durable command receipt queue. */
export function FilmMode({
  library,
  client,
  controller,
  aspect,
  onOpenScene,
  onExport,
  onPinChange,
  initialAssemblyId,
  initialFinishing = false,
  content,
  onSaveStatus,
}: {
  library: EditorLibraryView;
  client: StudioBrowserClient;
  controller: Pick<EditorStageController, 'commands' | 'reload'>;
  aspect?: string | undefined;
  onOpenScene?: (order: number) => void;
  onExport?: (pin: EditorAssemblyPin) => void;
  onPinChange?: (pin: EditorAssemblyPin | null) => void;
  initialAssemblyId?: string | undefined;
  initialFinishing?: boolean;
  content?: StudioContentView;
  onSaveStatus?: (status: SceneSaveStatus) => void;
}) {
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>(
      initialFinishing ? 'audio' : 'properties',
    ),
    [inspectorOpen, setInspectorOpen] = useState(true),
    [updateAllOpen, setUpdateAllOpen] = useState(false);
  const assemblies = library.filmAssemblies ?? [];
  const [selected, setSelected] = useState(
    () =>
      (assemblies.some((a) => a.assemblyId === initialAssemblyId)
        ? initialAssemblyId
        : undefined) ??
      library.filmOwner?.activeAssemblyId ??
      assemblies.filter((a) => !a.archived).at(-1)?.assemblyId ??
      assemblies.at(-1)?.assemblyId ??
      '',
  );
  const assembly =
    assemblies.find((a) => a.assemblyId === selected) ??
    assemblies.filter((a) => !a.archived).at(-1) ??
    assemblies.at(-1);
  const [head, setHead] = useState<Head | null>(null),
    [view, setView] = useState<FilmView | null>(null);
  const [busy, setBusy] = useState(false),
    [failure, setFailure] = useState(''),
    [voiceNotice, setVoiceNotice] = useState(''),
    [time, setTime] = useState(0),
    [activeRef, setActiveRef] = useState<string | null>(null);
  const [differences, setDifferences] = useState(false),
    [resize, setResize] = useState<{ markerId: string; expectedFrames: string } | null>(null),
    [frames, setFrames] = useState('');
  const [audioStatus, setAudioStatus] = useState<'idle' | 'active' | 'error'>('idle');
  const [previewPlaying, setPreviewPlaying] = useState(false);
  const previewDifferences = auditionedPreviewDifferences(
    view?.previewDifferences ?? [],
    audioStatus === 'active',
  );
  const [confirm, setConfirm] = useState<{
    preview: NonNullable<FilmView['pinUpdatePreview']>;
    revision: number;
    cursor: string | null;
  } | null>(null);
  const controls = useRef<SequenceControls | null>(null),
    epoch = useRef(0),
    lock = useRef(false),
    latest = useRef({ library, assembly });
  latest.current = { library, assembly };
  const pending = busy || controller.commands.pending;
  const displayedAssembly = useRef<string | undefined>(undefined);
  const readFilm = async (timelineId: string) => {
    const generation = ++epoch.current,
      record = await client.studioEditorRead?.({ kind: 'film', id: timelineId });
    if (!record) throw new Error('Không đọc được Phim');
    if (generation === epoch.current) {
      setHead(record);
      setView(record.data as unknown as FilmView);
    }
    return record;
  };
  const retry = () => {
    void controller.commands
      .retry()
      .then(() => controller.reload())
      .then(() => {
        const id = latest.current.assembly?.timelineId;
        if (id) return readFilm(id);
      })
      .catch((e: unknown) => setFailure(codeOf(e)));
  };
  useEffect(() => {
    ++epoch.current;
    if (displayedAssembly.current !== assembly?.assemblyId) {
      setVoiceNotice('');
      displayedAssembly.current = assembly?.assemblyId;
      setHead(null);
      setView(null);
      controls.current?.pause();
      setTime(0);
      setActiveRef(null);
    }
    if (assembly?.timelineId && !assembly.legacyFlat)
      void readFilm(assembly.timelineId).catch((e: unknown) => setFailure(codeOf(e)));
    return () => {
      ++epoch.current;
    };
  }, [client, assembly?.assemblyId, assembly?.timelineRevision, assembly?.legacyFlat]);
  useEffect(() => {
    onSaveStatus?.({
      state:
        controller.commands.state.kind === 'offline'
          ? controller.commands.state
          : busy
            ? { kind: 'saving' }
            : controller.commands.state,
      retry,
    });
  }, [busy, controller.commands.state, onSaveStatus]);
  const action = async (work: () => Promise<void>) => {
    if (lock.current || controller.commands.pending) return;
    lock.current = true;
    setBusy(true);
    setFailure('');
    try {
      await work();
    } catch (e) {
      setFailure(codeOf(e));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  const root = (input: Record<string, unknown>) =>
    controller.commands.run({
      route: 'root',
      input: {
        schemaVersion: 1,
        actorKind: 'person',
        commandId: newEditorId('film_root'),
        ...input,
      },
    });
  const edit = async (
    operations: EditorOperation[],
    expected?: { revision: number; cursor: string | null },
  ) => {
    if (!assembly?.timelineId || !head || !view || assembly.legacyFlat) return;
    await controller.commands.run({
      route: 'command',
      input: {
        schemaVersion: 1,
        actorKind: 'person',
        commandId: newEditorId('film_edit'),
        timelineId: assembly.timelineId,
        expectedTimelineRevision: expected?.revision ?? head.revision,
        expectedHistoryCursorId: expected ? expected.cursor : head.data.history_cursor_id,
        operations,
      },
    });
    await readFilm(assembly.timelineId);
  };
  const placeVoice = (line: VoiceLine, source: EditorLibraryImportedSourceView) =>
    void action(async () => {
      const ownerId = library.filmOwner?.ownerId;
      if (!view || !ownerId) return;
      setVoiceNotice('');
      const draft = planVoiceRecording({
        document: view.document,
        line,
        source,
        segmentId: 'pending',
        segmentRevision: 1,
        timelineEnd: view.spans.at(-1)?.endFrame ?? '0',
        id: newEditorId,
      });
      const segment = await ensureImportedAudioSegment(controller.commands, ownerId, source);
      const operations: EditorOperation[] = draft.operations.map((op) =>
        op.kind === 'insert'
          ? {
              ...op,
              clip: {
                ...op.clip,
                segmentId: segment.segmentId,
                segmentRevision: segment.revision,
              },
            }
          : op,
      );
      if (!view.document.audioFinishing)
        operations.push({
          kind: 'setFilmAudioFinishing',
          settings: defaultFilmAudioFinishing,
        });
      controls.current?.pause();
      await edit(operations);
      setVoiceNotice(
        draft.trimmed
          ? 'Đã đặt bản thu và cắt gọn theo thời lượng Shot.'
          : 'Đã đặt bản thu vào track thoại.',
      );
      await controller.reload();
    });
  const create = () =>
    action(async () => {
      let workspaceId = latest.current.library.workspaceId;
      if (!workspaceId) {
        workspaceId = `editor_workspace_${library.projectId}`;
        await controller.commands.run({
          route: 'create',
          input: {
            schemaVersion: 1,
            actorKind: 'person',
            commandId: newEditorId('film_workspace'),
            expectedRevision: 0,
            kind: 'workspace',
            id: workspaceId,
            projectId: library.projectId,
          },
        });
      }
      const active = library.scenes.flatMap((s) =>
        s.assemblies.filter((a) => !a.archived && a.assemblyId === s.owner?.activeAssemblyId),
      )[0];
      const record = active?.timelineId
        ? await client.studioEditorRead?.({ kind: 'timeline', id: active.timelineId })
        : null;
      const output =
        (record?.data.document as TimelineDocumentV1 | undefined)?.output ??
        shotCutOutput(aspect, null);
      const result = (await root({
        kind: 'createFilmFromScenes',
        workspaceId,
        contentId: library.contentId,
        title: `Phim ${String(assemblies.length + 1)}`,
        output,
      })) as EditorCommandResult;
      if (result.filmAssembly) {
        setSelected(result.filmAssembly.assemblyId);
        await readFilm(result.filmAssembly.timelineId);
      }
    });
  const fps = view ? view.document.output.fps.num / view.document.output.fps.den : 30,
    total = view?.spans.at(-1)?.endFrame ?? '0';
  const selectedRef = view?.document.refs.find((r) => r.refId === activeRef),
    selectedInfo = view?.refs.find((r) => r.refId === activeRef),
    marker = view?.document.markers.find(
      (m) => m.id === activeRef && !m.archived && m.reservesTime,
    );
  const candidate = (refId: string) => {
    const info = view?.refs.find((r) => r.refId === refId);
    if (!info) return null;
    const scene = library.scenes.find((s) => s.sceneOrder === info.sceneOrder),
      active = scene?.assemblies.find(
        (a) => a.assemblyId === scene.owner?.activeAssemblyId && !a.archived,
      );
    return (active ? pinOf(active) : null) ?? info.head;
  };
  const previewUpdate = (refId: string) =>
    action(async () => {
      if (!assembly?.timelineId) return;
      const newPin = candidate(refId);
      if (!newPin) return;
      const record = await client.studioEditorRead?.({
          kind: 'film',
          id: assembly.timelineId,
          compareSceneRef: { refId, newPin },
        }),
        preview = (record?.data as unknown as FilmView | undefined)?.pinUpdatePreview;
      if (record && preview)
        setConfirm({
          preview,
          revision: record.revision,
          cursor: record.data.history_cursor_id as string | null,
        });
    });
  const reorder = (refId: string, direction: -1 | 1) =>
    action(async () => {
      if (!view) return;
      const index = view.spans.findIndex((s) => s.id === refId),
        span = view.spans[index],
        other = view.spans[index + direction];
      if (!span || !other) return;
      const startFrame =
        direction === -1
          ? other.startFrame
          : String(BigInt(other.endFrame) - (BigInt(span.endFrame) - BigInt(span.startFrame)));
      await edit([{ kind: 'moveSceneRef', refId, startFrame }]);
    });
  const choose = (id: string) => {
    setActiveRef(id);
    const span = view?.spans.find((s) => s.id === id);
    if (span) controls.current?.seek(Number(span.startFrame) / fps);
  };
  const exportPin = assembly ? pinOf(assembly) : null;
  if (exportPin && head?.id === exportPin.timelineId) {
    const snapshot = head.data.snapshot as { assembly_revision?: unknown } | undefined;
    exportPin.timelineRevision = head.revision;
    exportPin.assemblyRevision = Number(snapshot?.assembly_revision ?? exportPin.assemblyRevision);
  }
  useEffect(() => {
    onPinChange?.(exportPin);
  }, [
    assembly?.assemblyId,
    assembly?.revision,
    assembly?.timelineId,
    assembly?.timelineRevision,
    head?.id,
    head?.revision,
    onPinChange,
  ]);
  const selectFilm = (id: string) => {
    controls.current?.pause();
    setPreviewPlaying(false);
    setSelected(id);
    const next = assemblies.find((a) => a.assemblyId === id);
    onPinChange?.(next ? pinOf(next) : null);
  };
  const disabled = pending
    ? 'Chờ lưu Phim; nếu mất kết nối, dùng Thử lại ở trạng thái lưu.'
    : !view
      ? 'Chọn hoặc tạo một bản Phim để chỉnh sửa.'
      : assembly?.archived
        ? 'Khôi phục bản Phim trước khi chỉnh sửa.'
        : undefined;
  const newerRefs = (view?.refs ?? []).filter((info) => {
    const old = view?.document.refs.find((r) => r.refId === info.refId);
    return (
      old &&
      JSON.stringify(candidate(info.refId)) !== JSON.stringify(old.pin) &&
      ['newer_scene_build', 'different_scene_build'].includes(info.status)
    );
  });
  const activateFilm = () =>
    action(async () => {
      if (!assembly || !library.filmOwner) return;
      await root({
        kind: 'setActiveAssembly',
        ownerId: library.filmOwner.ownerId,
        expectedOwnerRevision: library.filmOwner.revision,
        assemblyId: assembly.assemblyId,
        expectedAssemblyRevision: assembly.revision,
      });
    });
  const duplicateFilm = () =>
    action(async () => {
      if (!assembly?.timelineId || !library.filmOwner || !head) return;
      const result = (await root({
        kind: 'duplicateAssembly',
        ownerId: library.filmOwner.ownerId,
        expectedOwnerRevision: library.filmOwner.revision,
        title: assembly.title + ' (nháp)',
        source: {
          assemblyId: assembly.assemblyId,
          timelineId: assembly.timelineId,
          timelineRevision: head.revision,
        },
      })) as EditorCommandResult;
      await controller.reload();
      const id = result.filmAssembly?.assemblyId ?? result.shotAssembly?.assemblyId;
      if (id) setSelected(id);
    });
  const updateAll = () =>
    action(async () => {
      if (!assembly?.timelineId) return;
      const changes = newerRefs.map((r) => ({ id: r.refId, pin: candidate(r.refId) }));
      for (const change of changes) {
        if (!change.pin) continue;
        const fresh = await client.studioEditorRead?.({ kind: 'film', id: assembly.timelineId });
        if (!fresh) throw Error('Không đọc được Phim');
        const ref = (fresh.data as unknown as FilmView).document.refs.find(
          (r) => r.refId === change.id,
        );
        if (!ref) throw Error('Không tìm thấy Cảnh đã ghim');
        await controller.commands.run({
          route: 'command',
          input: {
            schemaVersion: 1,
            actorKind: 'person',
            commandId: newEditorId('film_update'),
            timelineId: assembly.timelineId,
            expectedTimelineRevision: fresh.revision,
            expectedHistoryCursorId: fresh.data.history_cursor_id,
            operations: [
              {
                kind:
                  ref.pin.assemblyId === change.pin.assemblyId
                    ? 'updateSceneRefPin'
                    : 'replaceSceneRef',
                refId: ref.refId,
                oldPin: ref.pin,
                newPin: change.pin,
              },
            ],
          },
        });
      }
      await readFilm(assembly.timelineId);
      setUpdateAllOpen(false);
    });
  let pictureLeft = 148;
  const pictureBoxes = (view?.spans ?? []).map((span) => {
    const length = Number(BigInt(span.endFrame) - BigInt(span.startFrame)) / fps,
      width = Math.max(24, length * 44),
      box = { left: pictureLeft, width, start: Number(span.startFrame) / fps, length };
    pictureLeft += width;
    return box;
  });
  const pictureX = (seconds: number) => cutX(pictureBoxes, seconds);
  return (
    <section
      className={`scene-workspace film-workspace${inspectorOpen ? '' : ' inspector-closed'}`}
      aria-label="Phim"
    >
      <ScopeToolbar
        primary={
          !assembly ? (
            <span className="editor-active-pill">Chưa có bản Phim</span>
          ) : library.filmOwner?.activeAssemblyId !== assembly.assemblyId ? (
            <Button
              className="btn-commit"
              size="sm"
              variant="primary"
              disabledReason={disabled}
              onClick={() => void activateFilm()}
            >
              ✓ Đặt làm bản Phim chính
            </Button>
          ) : newerRefs.length ? (
            <Button
              className="btn-commit"
              size="sm"
              variant="primary"
              disabledReason={disabled}
              onClick={() => setUpdateAllOpen(true)}
            >
              ✓ Cập nhật {newerRefs.length} Cảnh trong Phim
            </Button>
          ) : (
            <span className="editor-active-pill">✓ Bản chính đang dùng</span>
          )
        }
        navigation={[
          {
            label: 'Mở Xuất →',
            disabled: !exportPin,
            run: () => {
              if (exportPin) onExport?.(exportPin);
            },
          },
        ]}
        version={() => {
          setInspectorOpen(true);
          setInspectorTab('versions');
        }}
        undo={() => void action(() => edit([{ kind: 'undo' }]))}
        redo={() => void action(() => edit([{ kind: 'redo' }]))}
        undoDisabled={!!disabled || !head?.data.history_cursor_id}
        redoDisabled={!!disabled || head?.data.redoAvailable !== true}
        inspectorOpen={inspectorOpen}
        onInspector={() => setInspectorOpen((v) => !v)}
        overflow={[
          {
            label: 'Đọc lại Phim',
            run: () => {
              void controller
                .reload()
                .then(() => {
                  if (assembly?.timelineId) return readFilm(assembly.timelineId);
                })
                .catch((e: unknown) => setFailure(codeOf(e)));
            },
          },
        ]}
      />
      {failure && (
        <div className="scene-notice" role="alert">
          Không lưu được Phim: {failure} <Button onClick={retry}>Thử lại lệnh đã gửi</Button>
          <Button
            onClick={() =>
              void controller
                .reload()
                .then(() => {
                  if (assembly?.timelineId && !assembly.legacyFlat)
                    return readFilm(assembly.timelineId);
                })
                .catch(() => undefined)
            }
          >
            Đọc lại để sửa xung đột
          </Button>
        </div>
      )}
      {pending && (
        <p className="scene-notice" role="status">
          Đang lưu Phim…
        </p>
      )}
      <div className="scene-grid">
        <aside className="scene-library">
          <ImportedMediaBin
            client={client}
            controller={controller}
            library={library}
            ownerId={library.filmOwner?.ownerId}
            timelineId={assembly?.timelineId}
            document={view?.document}
            time={time}
            extent={total}
            filmBedFrames={view?.spans.filter((span) => span.kind !== 'gap').at(-1)?.endFrame}
            film
            onChanged={async () => {
              await controller.reload();
              if (assembly?.timelineId) await readFilm(assembly.timelineId);
            }}
          />
          <Button
            disabledReason={
              pending ? 'Chờ lệnh hiện tại hoàn tất hoặc Thử lại khi mất kết nối.' : undefined
            }
            onClick={() => void create()}
          >
            Tạo Phim từ các Cảnh đang dùng
          </Button>
          <h3>Cảnh trong nội dung</h3>
          {library.scenes.map((s) => {
            const active = s.assemblies.find(
                (a) => a.assemblyId === s.owner?.activeAssemblyId && !a.archived,
              ),
              pin = active ? pinOf(active) : null;
            return (
              <div className="scene-shot-card" key={s.sceneOrder}>
                <strong>
                  Cảnh {s.sceneOrder} · {s.title}
                </strong>
                <p>
                  {active
                    ? `${active.title} · r${String(active.timelineRevision ?? '—')} · ${assemblySeconds(active)} s · ${active.reservations.length ? 'Còn vị trí giữ chỗ' : 'Đang dùng được'}`
                    : 'Chưa có bản dựng Cảnh đang dùng'}
                </p>
                <Button
                  size="sm"
                  disabledReason={
                    disabled ??
                    (!pin
                      ? 'Hoàn tất bản dựng trong phạm vi Cảnh trước khi thêm vào Phim.'
                      : undefined)
                  }
                  onClick={() =>
                    void action(() =>
                      pin
                        ? edit([
                            {
                              kind: 'insertSceneRef',
                              refId: newEditorId('scene_ref'),
                              pin,
                              startFrame: total,
                            },
                          ])
                        : Promise.resolve(),
                    )
                  }
                >
                  Thêm Cảnh {s.sceneOrder}
                </Button>
                <Button
                  size="sm"
                  disabledReason={
                    onOpenScene ? undefined : 'Chọn phạm vi Cảnh ở thanh trên để chỉnh sửa.'
                  }
                  onClick={() => onOpenScene?.(s.sceneOrder)}
                >
                  Mở Cảnh {s.sceneOrder}
                </Button>
              </div>
            );
          })}
        </aside>
        <main className="scene-main">
          {assembly?.legacyFlat ? (
            <section className="scene-initialize">
              <h3>Bản Phim dạng cũ — chỉ xem</h3>
              <p>
                Tạo Phim từ các Cảnh đang dùng để có refs ghim revision và xem thử trên đồng hồ
                Phim.
              </p>
            </section>
          ) : view ? (
            <>
              <div className="scene-monitor">
                <SequencePreview
                  key={`${assembly?.assemblyId ?? ''}:${String(head?.revision ?? 0)}`}
                  client={client}
                  autoPlay={previewPlaying}
                  startAt={time}
                  onPlaybackChange={setPreviewPlaying}
                  audio={
                    exportPin
                      ? { contentId: library.contentId, pin: exportPin, nativeEligible: false }
                      : undefined
                  }
                  onAudioStatus={setAudioStatus}
                  items={view.previewItems}
                  onControls={(v) => {
                    controls.current = v;
                  }}
                  onProgress={setTime}
                  toolbarExtras={
                    previewDifferences.length ? (
                      <Button size="sm" onClick={() => setDifferences(true)}>
                        Khác bản xuất ({previewDifferences.length})
                      </Button>
                    ) : undefined
                  }
                />
              </div>
              <section
                className="scene-lane film-lane with-audio-lanes"
                aria-label="Làn Cảnh của Phim"
              >
                <header>
                  <strong>Cảnh</strong>
                  <output data-film-frame={Math.floor(time * fps)}>
                    {Math.floor(time * fps)} / {total} khung
                  </output>
                  <input
                    aria-label="Vị trí Phim (khung)"
                    type="range"
                    min="0"
                    max={Math.max(0, Number(total) - 1)}
                    step="1"
                    value={Math.min(Math.floor(time * fps), Math.max(0, Number(total) - 1))}
                    onChange={(e) => controls.current?.seek(Number(e.target.value) / fps)}
                  />
                </header>
                <div className="film-scroll">
                  <div className="film-time-canvas" style={{ width: Math.max(148, pictureLeft) }}>
                    <div className="film-spans" role="list">
                      <span className="film-picture-header">Hình · Các Cảnh</span>
                      {view.spans.map((span, index) => {
                        const ref = view.document.refs.find((r) => r.refId === span.id),
                          info = view.refs.find((r) => r.refId === span.id),
                          mark = view.document.markers.find((m) => m.id === span.id);
                        return (
                          <div
                            role="listitem"
                            className={`film-span film-${span.kind}`}
                            key={span.id}
                            data-film-ref={span.id}
                            style={{ width: pictureBoxes[index]?.width }}
                          >
                            <button
                              type="button"
                              className="film-select"
                              aria-pressed={activeRef === span.id}
                              onClick={() => choose(span.id)}
                              onKeyDown={(e) => {
                                if (
                                  ref &&
                                  e.altKey &&
                                  (e.key === 'ArrowLeft' || e.key === 'ArrowRight')
                                ) {
                                  e.preventDefault();
                                  void reorder(ref.refId, e.key === 'ArrowLeft' ? -1 : 1);
                                }
                              }}
                            >
                              <strong>{info?.title ?? mark?.label ?? 'Khoảng trống'}</strong>
                              <span>
                                {ref ? `r${String(ref.pin.timelineRevision)} · ` : ''}
                                {String((Number(span.endFrame) - Number(span.startFrame)) / fps)} s
                              </span>
                              {info && <span className="scene-flag">{labels[info.status]}</span>}
                              {mark?.provisional && (
                                <span>
                                  Thời lượng tạm{' '}
                                  {String((Number(span.endFrame) - Number(span.startFrame)) / fps)}{' '}
                                  s — chưa phải thời lượng Cảnh
                                </span>
                              )}
                            </button>
                            {ref && (
                              <div>
                                <Button
                                  size="sm"
                                  aria-label={`Đưa ${info?.title ?? ref.refId} sang trái`}
                                  disabledReason={
                                    disabled ?? (index === 0 ? 'Đã là Cảnh đầu Phim.' : undefined)
                                  }
                                  onClick={() => void reorder(ref.refId, -1)}
                                >
                                  ←
                                </Button>
                                <Button
                                  size="sm"
                                  aria-label={`Đưa ${info?.title ?? ref.refId} sang phải`}
                                  disabledReason={
                                    disabled ??
                                    (index === view.spans.length - 1
                                      ? 'Đã là Cảnh cuối Phim.'
                                      : undefined)
                                  }
                                  onClick={() => void reorder(ref.refId, 1)}
                                >
                                  →
                                </Button>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                    <p className="editor-track-fold">
                      {audioStatus === 'active'
                        ? 'Nhạc/VO: nhập từ thư viện bên trái · đang nghe bản trộn trước limiter'
                        : 'Nhạc/VO: nhập từ thư viện bên trái · chỉ nghe ở bản kết xuất'}
                    </p>
                    {audioStatus !== 'active' && view.document.clips.some((c) => !c.archived) && (
                      <p className="editor-track-fold">
                        Không phát trong xem thử — nghe ở bản kết xuất
                      </p>
                    )}
                    <AudioLanes
                      document={view.document}
                      disabled={busy || controller.commands.pending || !!assembly?.legacyFlat}
                      onMute={(t) => {
                        controls.current?.pause();
                        void action(() =>
                          edit([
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
                          ]),
                        );
                      }}
                      timeX={pictureX(time)}
                      mapTime={pictureX}
                    />
                    <span className="film-playhead" style={{ left: pictureX(time) }} />
                  </div>
                </div>
              </section>
            </>
          ) : (
            <section className="scene-initialize">
              <h3>{assembly ? 'Đang đọc Phim…' : 'Chưa có bản Phim'}</h3>
              <p>Các Cảnh được ghim bằng revision; thay đổi Cảnh không tự cập nhật Phim.</p>
            </section>
          )}
        </main>
        <aside className="scene-inspector">
          <InspectorTabs tab={inspectorTab} onTab={setInspectorTab} filmSubtitles>
            {inspectorTab === 'properties' ? (
              <>
                {' '}
                <h3>{selectedInfo?.title ?? marker?.label ?? assembly?.title ?? 'Phim'}</h3>
                {selectedRef && (
                  <>
                    <p>
                      Đang ghim r{selectedRef.pin.timelineRevision} ·{' '}
                      {selectedInfo ? labels[selectedInfo.status] : ''}
                    </p>
                    <Button
                      disabledReason={
                        disabled ??
                        (JSON.stringify(candidate(selectedRef.refId)) ===
                        JSON.stringify(selectedRef.pin)
                          ? 'Phim đang ghim bản Cảnh mới nhất.'
                          : undefined)
                      }
                      onClick={() => void previewUpdate(selectedRef.refId)}
                    >
                      Dùng bản Cảnh mới
                    </Button>
                    <Button
                      disabledReason={disabled}
                      onClick={() => void action(() => edit(removeFilmBlock(selectedRef)))}
                    >
                      Bỏ khỏi Phim
                    </Button>
                  </>
                )}
                {selectedInfo?.status === 'scene_archived' && (
                  <Button
                    disabledReason={disabled}
                    onClick={() =>
                      void action(async () => {
                        const a = await client.studioEditorRead?.({
                            kind: 'assembly',
                            id: selectedInfo.head.assemblyId,
                          }),
                          t = await client.studioEditorRead?.({
                            kind: 'timeline',
                            id: selectedInfo.head.timelineId,
                          });
                        if (a && t)
                          await root({
                            kind: 'restoreAssembly',
                            assemblyId: selectedInfo.head.assemblyId,
                            expectedAssemblyRevision: a.revision,
                            expectedTimelineRevision: t.revision,
                          });
                        if (assembly?.timelineId) await readFilm(assembly.timelineId);
                      })
                    }
                  >
                    Khôi phục Cảnh
                  </Button>
                )}
                {!!selectedInfo?.pinningFilms?.length && (
                  <div>
                    <p>Đang được dùng trong:</p>
                    {selectedInfo.pinningFilms.map((film) => (
                      <p key={film.assemblyId}>
                        <a
                          href={`#film-${film.assemblyId}`}
                          onClick={(e) => {
                            e.preventDefault();
                            selectFilm(film.assemblyId);
                          }}
                        >
                          Phim “{film.title}” r{film.timelineRevision}
                        </a>
                      </p>
                    ))}
                  </div>
                )}
                {marker && (
                  <>
                    <p>Không phải footage</p>
                    <Button
                      disabledReason={disabled}
                      onClick={() => void action(() => edit(removeFilmBlock(marker)))}
                    >
                      Bỏ khỏi Phim
                    </Button>
                    {marker.sceneOrder && !selectedInfo && (
                      <Button
                        disabledReason={onOpenScene ? undefined : 'Mở phạm vi Cảnh để hoàn tất.'}
                        onClick={() => {
                          if (marker.sceneOrder) onOpenScene?.(marker.sceneOrder);
                        }}
                      >
                        Mở Cảnh {marker.sceneOrder} để hoàn tất
                      </Button>
                    )}
                    <Button
                      disabledReason={disabled}
                      onClick={() => {
                        const length = String(
                          BigInt(marker.endFrame ?? marker.frame) - BigInt(marker.frame),
                        );
                        setResize({ markerId: marker.id, expectedFrames: length });
                        setFrames(length);
                      }}
                    >
                      Đổi thời lượng
                    </Button>
                    <Button
                      disabledReason={
                        disabled ??
                        (selectedInfo?.status !== 'scene_ready_for_placeholder'
                          ? 'Hoàn tất Cảnh rồi chọn lại vị trí này; Phim giữ nguyên đến khi thay rõ ràng.'
                          : undefined)
                      }
                      onClick={() =>
                        void action(() =>
                          selectedInfo
                            ? edit([
                                {
                                  kind: 'replaceFilmPlaceholder',
                                  markerId: marker.id,
                                  refId: newEditorId('scene_ref'),
                                  pin: selectedInfo.head,
                                },
                              ])
                            : Promise.resolve(),
                        )
                      }
                    >
                      Thay bằng bản Cảnh
                    </Button>
                  </>
                )}
                {selectedInfo && (
                  <Button
                    disabledReason={
                      onOpenScene ? undefined : 'Chọn phạm vi Cảnh trên thanh công cụ để sửa.'
                    }
                    onClick={() => onOpenScene?.(selectedInfo.sceneOrder)}
                  >
                    Sửa trong Cảnh
                  </Button>
                )}
                {assembly?.archived && assembly.timelineRevision !== null && (
                  <Button
                    disabledReason={pending ? 'Chờ lưu Phim.' : undefined}
                    onClick={() =>
                      void action(async () => {
                        await root({
                          kind: 'restoreAssembly',
                          assemblyId: assembly.assemblyId,
                          expectedAssemblyRevision: assembly.revision,
                          expectedTimelineRevision: assembly.timelineRevision,
                        });
                        if (assembly.timelineId && !assembly.legacyFlat)
                          await readFilm(assembly.timelineId);
                      })
                    }
                  >
                    Khôi phục bản Phim
                  </Button>
                )}
              </>
            ) : inspectorTab === 'audio' ? (
              <>
                <FilmRenderLoudness
                  key={assembly?.assemblyId}
                  client={client}
                  assemblyId={assembly?.assemblyId}
                  ownerId={library.filmOwner?.ownerId}
                />
                {view && content && (
                  <FilmVoiceLines
                    view={view}
                    client={client}
                    library={library}
                    content={content}
                    disabled={!!disabled}
                    notice={voiceNotice}
                    onPlace={placeVoice}
                  />
                )}
                <Button size="sm" onClick={() => setInspectorTab('subtitles')}>
                  {view?.subtitleStatus?.state === 'needs_reconform'
                    ? 'Khớp lại phụ đề'
                    : 'Chỉnh phụ đề'}
                </Button>
                {view && (
                  <AudioMixer
                    document={view.document}
                    client={client}
                    clipTimebase={(segmentId, revision) =>
                      library.importedSources
                        ?.flatMap((source) => source.segments)
                        .find(
                          (segment) =>
                            segment.segmentId === segmentId && segment.revision === revision,
                        )?.timebase
                    }
                    disabled={busy || controller.commands.pending || !!assembly?.legacyFlat}
                    onEdit={(ops) => {
                      controls.current?.pause();
                      void action(() =>
                        edit([
                          ...ops,
                          ...(!view.document.audioFinishing &&
                          !ops.some((op) => op.kind === 'setFilmAudioFinishing')
                            ? [
                                {
                                  kind: 'setFilmAudioFinishing' as const,
                                  settings: defaultFilmAudioFinishing,
                                },
                              ]
                            : []),
                        ]),
                      );
                    }}
                  />
                )}
                {view && !view.document.audioFinishing && (
                  <Button
                    disabled={!view || !!disabled}
                    onClick={() =>
                      void action(() =>
                        edit([
                          { kind: 'setFilmAudioFinishing', settings: defaultFilmAudioFinishing },
                        ]),
                      )
                    }
                  >
                    Bật chuẩn âm lượng xuất Phim
                  </Button>
                )}
                <h4>Tiếng của các Cảnh</h4>
                <p>
                  Các Cảnh giữ nguyên audio theo bản đã ghim. Bấm Phát để nghe bản trộn; ducking chỉ
                  xem thử xấp xỉ và limiter chỉ có ở bản xuất.
                </p>
              </>
            ) : inspectorTab === 'subtitles' ? (
              view &&
              head && (
                <FilmSubtitles
                  key={head.id + ':' + head.revision}
                  view={view}
                  disabled={!!disabled}
                  time={time}
                  onEdit={(op) => void action(() => edit([op]))}
                />
              )
            ) : inspectorTab === 'transitions' ? (
              view && (
                <FilmTransitions
                  view={view}
                  disabled={!!disabled}
                  onEdit={(ops) => {
                    controls.current?.pause();
                    void action(() => edit(ops));
                  }}
                />
              )
            ) : inspectorTab === 'versions' ? (
              <>
                <h3>Bản dựng đang chỉnh · {assembly?.title ?? 'Chưa có Phim'}</h3>{' '}
                <label>
                  Bản Phim{' '}
                  <select
                    aria-label="Bản Phim"
                    value={assembly?.assemblyId ?? ''}
                    disabled={pending || !assemblies.length}
                    onChange={(e) => selectFilm(e.target.value)}
                  >
                    {!assemblies.length && <option value="">Chưa có Phim</option>}
                    {assemblies.map((a) => (
                      <option key={a.assemblyId} value={a.assemblyId}>
                        {a.title}
                        {a.archived ? ' · đã lưu trữ' : ''}
                        {a.legacyFlat
                          ? ' · Bản Phim dạng cũ — chỉ xem'
                          : ` · r${String(a.timelineRevision ?? '—')}`}
                      </option>
                    ))}
                  </select>
                </label>
                <p>
                  Bản chính đang dùng:{' '}
                  {assemblies.find((a) => a.assemblyId === library.filmOwner?.activeAssemblyId)
                    ?.title ?? 'Chưa đặt bản chính'}
                </p>
                <Button disabledReason={disabled} onClick={() => void duplicateFilm()}>
                  Tạo nháp từ bản đang chỉnh
                </Button>
                {assembly && library.filmOwner?.activeAssemblyId !== assembly.assemblyId && (
                  <>
                    <Button
                      aria-label="Dùng bản Phim này"
                      disabledReason={disabled}
                      onClick={() => void activateFilm()}
                    >
                      ✓ Đặt làm bản Phim chính
                    </Button>
                    <Button
                      disabledReason={disabled}
                      onClick={() =>
                        void action(async () => {
                          await root({
                            kind: 'archiveAssembly',
                            assemblyId: assembly.assemblyId,
                            expectedAssemblyRevision: assembly.revision,
                            expectedTimelineRevision: head?.revision ?? assembly.timelineRevision,
                          });
                          await controller.reload();
                        })
                      }
                    >
                      Lưu trữ nháp
                    </Button>
                  </>
                )}
                <p>
                  Cảnh ghim:{' '}
                  {view?.document.refs.length
                    ? view.document.refs.map((r) => r.pin.timelineRevision).join(', ')
                    : 'Chưa có'}
                </p>
                {view?.document.refs.map((r) => (
                  <p key={r.refId}>
                    {view.refs.find((info) => info.refId === r.refId)?.title ?? 'Cảnh'} ·{' '}
                    {r.pin.assemblyId} · r{r.pin.assemblyRevision}/t{r.pin.timelineRevision}
                  </p>
                ))}
              </>
            ) : (
              <>
                <h3>Kiểm tra Phim</h3>
                {exports}
                <h4>Khác bản xuất ({previewDifferences.length})</h4>
                <ul>
                  {previewDifferences.map((d, i) => (
                    <li key={i}>{d.label}</li>
                  ))}
                </ul>
              </>
            )}
          </InspectorTabs>
        </aside>
      </div>
      <Dialog
        title="Cập nhật các Cảnh trong Phim"
        open={updateAllOpen}
        onClose={() => setUpdateAllOpen(false)}
      >
        <p>Giữ vị trí clip âm thanh Phim; các Cảnh sau thay đổi theo thời lượng bản ghim mới.</p>
        {newerRefs.map((r) => (
          <p key={r.refId}>
            {r.title} · r{r.head.timelineRevision}
          </p>
        ))}
        <Button disabled={pending} onClick={() => void updateAll()}>
          Xác nhận cập nhật {newerRefs.length} Cảnh
        </Button>
      </Dialog>
      <Dialog title="Khác bản xuất" open={differences} onClose={() => setDifferences(false)}>
        <ul>
          {previewDifferences.map((d, i) => (
            <li key={`${d.kind}_${String(i)}`}>{d.label}</li>
          ))}
        </ul>
        <p>
          {audioStatus === 'active'
            ? 'Đang xem thử bản trộn nhiều lớp trước limiter. Các hiệu ứng còn trong danh sách chỉ chính xác ở bản xuất.'
            : 'Bản trộn chưa sẵn sàng. Bấm Phát để tải và nghe âm thanh Phim cùng các Cảnh; các khác biệt vẫn được hiển thị đầy đủ.'}
        </p>
      </Dialog>
      <Dialog title="Dùng bản Cảnh mới" open={confirm !== null} onClose={() => setConfirm(null)}>
        {confirm && (
          <>
            <p>
              r{confirm.preview.oldPin.timelineRevision} → r
              {confirm.preview.newPin.timelineRevision}
            </p>
            <p>
              Δ thời lượng: {confirm.preview.deltaFrames} khung (
              {String(Number(confirm.preview.deltaFrames) / fps)} s)
            </p>
            <p>
              Clip Phim giữ nguyên vị trí. Clip đổi overlap:{' '}
              {confirm.preview.overlapChanged.join(', ') || 'Không có'}
            </p>
            <Button
              disabledReason={pending ? 'Chờ lưu Phim.' : undefined}
              onClick={() =>
                void action(async () => {
                  await edit(
                    [
                      {
                        kind:
                          confirm.preview.oldPin.assemblyId === confirm.preview.newPin.assemblyId
                            ? 'updateSceneRefPin'
                            : 'replaceSceneRef',
                        refId: confirm.preview.refId,
                        oldPin: confirm.preview.oldPin,
                        newPin: confirm.preview.newPin,
                      },
                    ],
                    { revision: confirm.revision, cursor: confirm.cursor },
                  );
                  setConfirm(null);
                })
              }
            >
              Xác nhận dùng bản Cảnh
            </Button>
          </>
        )}
      </Dialog>
      <Dialog title="Đổi thời lượng giữ chỗ" open={resize !== null} onClose={() => setResize(null)}>
        <label>
          Thời lượng (khung)
          <input
            aria-label="Thời lượng giữ chỗ (khung)"
            inputMode="numeric"
            value={frames}
            onChange={(e) => setFrames(e.target.value)}
          />
        </label>
        <p>Chỉ đổi làn Cảnh; nhạc/VO Phim giữ nguyên thời gian.</p>
        <Button
          disabledReason={
            pending
              ? 'Chờ lưu Phim.'
              : !/^[1-9][0-9]*$/u.test(frames)
                ? 'Nhập số khung nguyên dương.'
                : undefined
          }
          onClick={() =>
            void action(async () => {
              if (resize)
                await edit([
                  {
                    kind: 'resizeFilmPlaceholder',
                    markerId: resize.markerId,
                    expectedFrames: resize.expectedFrames,
                    newDurationFrames: frames,
                  },
                ]);
              setResize(null);
            })
          }
        >
          Lưu thời lượng
        </Button>
      </Dialog>
    </section>
  );
}
