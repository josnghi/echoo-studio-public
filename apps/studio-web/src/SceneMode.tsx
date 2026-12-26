import { VideoTransitionControls } from './VideoTransitionControls';
import { AudioCrossfades } from './AudioMixControls';
import { AudioMixer } from './AudioMixControls';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { EditorSaveState } from './editor-commands';
import type { StudioBrowserClient } from '../../../packages/loopback-transport/src/browser-client/index';
import type {
  TimelineDocumentV1,
  EditorCommandResult,
} from '../../../packages/loopback-transport/src/contracts/index';
import type { StudioContentView } from '../../../packages/loopback-transport/src/contracts/studio';
import type { EditorStageController } from './useEditorStage';
import { Button, Dialog, Toast } from './ui';
import { useSceneWorkspace } from './useSceneWorkspace';
import {
  sceneBlockFlags,
  sceneDialogDefaults,
  scenePreviewItems,
  finishedShot,
  updateSceneBlock,
  type SceneChoice,
} from './scene-model';
import { SequencePreview, type SequenceControls } from './SequencePreview';
import { SceneLane, type SceneLaneControls } from './SceneLane';
import { SceneInspector } from './SceneInspector';
import { useSceneEditing } from './useSceneEditing';
import { usePreviewStrips } from './usePreviewStrips';
import { mediaQueue } from './media-queue';
import { bucketOf, editorErrorText } from './editor-stage-state';
import { useI18n } from './i18n';
import { NoticeLine } from './editor-stage-status';
import './scene.css';
import { useRenderPreflight } from './useRenderPreflight';
import {
  collectScenePreviewDifferences,
  sceneNativeAudioEligible,
  auditionedPreviewDifferences,
} from './editor-guidance';
import { ScopeToolbar } from './EditorShell';
import { SceneInspectorTabs, type SceneInspectorTab } from './SceneInspectorTabs';
import type { RenderFix } from './RenderPreflightPanel';
import { SceneShotCard } from './SceneShotCard';
import { ImportedMediaBin } from './ImportedMediaBin';
export type SceneSession = {
  order?: number | undefined;
  selected?: string | null;
  time?: number;
  dismissed: Set<string>;
};
export type SceneSaveStatus = { state: EditorSaveState; retry: () => void };
export function SceneCommandError({ action, code }: { action: string; code: string }) {
  const { t } = useI18n();
  return (
    <>
      {action}:{' '}
      {code === 'EDITOR_DOCUMENT_LIMIT'
        ? t('editor.scene.documentLimit')
        : editorErrorText(t, code)}
      <details>
        <summary>Chi tiết</summary>
        {code}
      </details>
    </>
  );
}
/** Scene pins own queue interest even before their first strip can mount a thumbnail. */
export function useScenePreviewStrips(client: StudioBrowserClient, assetIds: string[]) {
  const key = [...new Set(assetIds)].join('|');
  const watches = useMemo(() => new Map<string, () => void>(), [client]);
  useEffect(() => {
    const ids = key.split('|').filter(Boolean);
    for (const id of ids) if (!watches.has(id)) watches.set(id, mediaQueue(client).watch(id));
    for (const [id, release] of watches)
      if (!ids.includes(id)) {
        release();
        watches.delete(id);
      }
  }, [client, key, watches]);
  useEffect(
    () => () => {
      watches.forEach((release) => release());
      watches.clear();
    },
    [watches],
  );
  return usePreviewStrips(client, assetIds);
}
export function SceneMode({
  controller: c,
  client,
  content,
  session,
  onFootage,
  onSaveStatus,
  scopeOrder,
  onExport,
  onFilm,
  onFix,
}: {
  controller: EditorStageController;
  client: StudioBrowserClient;
  content: StudioContentView;
  session: SceneSession;
  onFootage: () => void;
  onSaveStatus: (status: SceneSaveStatus) => void;
  scopeOrder?: number | undefined;
  onScopeChange?: (order: number) => void;
  onExport?: () => void;
  onFilm?: () => void;
  onFix?: RenderFix;
}) {
  const library = c.library;
  if (!library?.scenes[0]) throw new Error('Không có cảnh');
  const first = library.scenes[0];
  const [order, setOrder] = useState(
    session.order ?? c.current?.scene.sceneOrder ?? first.sceneOrder,
  );
  useEffect(() => {
    if (scopeOrder !== undefined) setOrder(scopeOrder);
  }, [scopeOrder]);
  const [inspectorTab, setInspectorTab] = useState<SceneInspectorTab>('properties');
  const scene = library.scenes.find((s) => s.sceneOrder === order) ?? first;
  const [selectedAssemblyId, setSelectedAssemblyId] = useState<string>();
  const [inspectorOpen, setInspectorOpen] = useState(true),
    [differencesOpen, setDifferencesOpen] = useState(false);
  const w = useSceneWorkspace(c, client, content, scene, selectedAssemblyId);
  useEffect(() => {
    void c.reload();
  }, [scene.sceneOrder]);
  const [selected, setSelected] = useState(session.selected ?? null),
    [time, setTime] = useState(session.time ?? 0);
  const [playing, setPlaying] = useState(false),
    [seekSerial, setSeekSerial] = useState(0),
    [playSerial, setPlaySerial] = useState(0);
  const [audioStatus, setAudioStatus] = useState<'idle' | 'active' | 'error'>('idle');
  const [dismissed, setDismissed] = useState(new Set(session.dismissed));
  const [errors, setErrors] = useState(new Set<string>());
  const [choices, setChoices] = useState<SceneChoice[]>([]);
  const controls = useRef<SequenceControls | null>(null);
  const laneControls = useRef<SceneLaneControls | null>(null);
  const editing = useSceneEditing(c, client, w, scene, setSelected, selected);
  const statusCallback = useRef(onSaveStatus);
  statusCallback.current = onSaveStatus;
  useLayoutEffect(() => {
    statusCallback.current({ state: editing.saveState, retry: editing.retry });
  }, [editing.saveState.kind, c.commands.state]);
  const [placeholderShot, setPlaceholderShot] = useState<string | null>(null);
  const [placeholderFrames, setPlaceholderFrames] = useState('90'),
    [confirmed, setConfirmed] = useState(false);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement;
      if (target.closest('input,textarea,select,[contenteditable="true"],[role="alertdialog"]'))
        return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
        event.preventDefault();
        void editing.history(event.shiftKey ? 'redo' : 'undo');
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  });
  session.order = order;
  session.selected = selected;
  session.time = time;
  session.dismissed = dismissed;
  const document = w.head?.data.document as TimelineDocumentV1 | undefined;
  const assembly = w.assembly;
  const snap = w.head?.data.snapshot as
    { assembly_id: string; assembly_revision: number } | undefined;
  const preflight = useRenderPreflight(
    client,
    w.head && snap
      ? {
          assemblyId: snap.assembly_id,
          assemblyRevision: snap.assembly_revision,
          timelineId: w.head.id,
          timelineRevision: w.head.revision,
        }
      : null,
  );
  const sourcePins = (w.head?.data.sourcePins ?? []) as Array<{
    clip_id: string;
    source_id: string;
  }>;
  const sourceNames = new Map(
    sourcePins.flatMap((pin) => {
      const source = library.importedSources?.find((s) => s.sourceId === pin.source_id);
      return source ? [[pin.clip_id, source.originalBasename] as const] : [];
    }),
  );
  const nativeAudio = document ? sceneNativeAudioEligible(document) : true;
  const differences = document
    ? auditionedPreviewDifferences(
        collectScenePreviewDifferences(document, sourceNames),
        !nativeAudio && audioStatus === 'active',
      )
    : [];
  const items = useMemo(
    () => (document && assembly ? scenePreviewItems(document, assembly, w.ranges) : []),
    [document, assembly, w.ranges],
  );
  const assetIds = items.flatMap((i) => (i.assetId ? [i.assetId] : []));
  const strips = useScenePreviewStrips(client, assetIds);
  const block = assembly?.blocks.find((b) => b.groupId === selected);
  const shot = scene.shots.find((s) => s.key === block?.shotKey);
  const marker = assembly?.reservations.find((m) => m.markerId === selected);
  const flags = block ? sceneBlockFlags(block, library) : [];
  const blockKey = (id: string) => {
    const b = assembly?.blocks.find((b) => b.groupId === id);
    return b ? `${b.pin.assemblyId}:${b.shotKey ?? ''}` : id;
  };
  const newer =
    assembly?.blocks.filter((b) => sceneBlockFlags(b, library).some((f) => f.kind === 'newer')) ??
    [];
  const notice = newer.find((b) => !dismissed.has(`${b.pin.assemblyId}:${b.shotKey ?? ''}`));
  const openDialog = () => {
    setChoices(
      sceneDialogDefaults(
        scene,
        w.assembly?.fps ??
          scene.shots.map(finishedShot).find(Boolean)?.assembly.fps ?? { num: 30, den: 1 },
      ),
    );
    void w.initialize();
  };
  const fix: RenderFix = (target, id) => {
    if (target === 'marker' && id) {
      setSelected(id);
      setInspectorTab('properties');
    } else if (target === 'scene') {
      setInspectorTab(id ? 'properties' : 'diagnostics');
      if (id) setSelected(id);
    } else if (target === 'footage') {
      const shot = scene.shots.find((s) => s.key === id) ?? scene.shots.find((s) => !s.archived);
      if (shot) c.setBucket(bucketOf(scene.sceneOrder, shot.key));
      onFootage();
    } else onFix?.(target, id);
  };
  const activate = async () => {
    if (!assembly || !scene.owner) return;
    try {
      await w.send('root', {
        kind: 'setActiveAssembly',
        ownerId: scene.owner.ownerId,
        expectedOwnerRevision: scene.owner.revision,
        assemblyId: assembly.assemblyId,
        expectedAssemblyRevision: assembly.revision,
      });
      await w.reread();
    } catch (error) {
      w.setFailure({
        action: 'Dùng bản Cảnh',
        code: (error as { code?: string }).code ?? 'EDITOR_COMMAND_FAILED',
      });
    }
  };
  const revisionAction = async (kind: 'duplicateAssembly' | 'archiveAssembly') => {
    if (!assembly?.timelineId || !scene.owner) return;
    try {
      const result = (await w.send(
        'root',
        kind === 'duplicateAssembly'
          ? {
              kind,
              ownerId: scene.owner.ownerId,
              expectedOwnerRevision: scene.owner.revision,
              title: assembly.title + ' (nháp)',
              source: {
                assemblyId: assembly.assemblyId,
                timelineId: assembly.timelineId,
                timelineRevision: w.head?.revision ?? assembly.timelineRevision,
              },
            }
          : {
              kind,
              assemblyId: assembly.assemblyId,
              expectedAssemblyRevision: assembly.revision,
              expectedTimelineRevision: w.head?.revision ?? assembly.timelineRevision,
            },
      )) as EditorCommandResult;
      await w.reread();
      if (result?.shotAssembly) setSelectedAssemblyId(result.shotAssembly.assemblyId);
    } catch (error) {
      w.setFailure({
        action: 'Bản dựng Cảnh',
        code: (error as { code?: string }).code ?? 'EDITOR_COMMAND_FAILED',
      });
    }
  };
  const updateShots = async () => {
    if (!w.head || editing.pending) return;
    try {
      for (const block of newer) {
        const head = await w.read(w.head.id),
          lib = await c.reload();
        if (!lib) throw new Error('Không đọc được Cảnh');
        await w.send('command', {
          timelineId: head.id,
          ...updateSceneBlock(head, lib, block.groupId),
        });
      }
      await w.reread();
    } catch (error) {
      w.setFailure({
        action: 'Cập nhật Shot trong Cảnh',
        code: (error as { code?: string }).code ?? 'EDITOR_COMMAND_FAILED',
      });
    }
  };
  return (
    <div className={`scene-workspace${inspectorOpen ? '' : ' inspector-closed'}`}>
      <ScopeToolbar
        primary={
          !assembly ? (
            <Button size="sm" onClick={openDialog}>
              Tạo bản dựng Cảnh
            </Button>
          ) : scene.owner?.activeAssemblyId !== assembly.assemblyId ? (
            <Button
              size="sm"
              variant="primary"
              className="btn-commit"
              disabled={editing.pending}
              onClick={() => void activate()}
            >
              ✓ Dùng nháp #{assembly.ordinal} cho Cảnh
            </Button>
          ) : newer.length ? (
            <Button
              size="sm"
              variant="primary"
              className="btn-commit"
              onClick={() => {
                void updateShots();
              }}
            >
              ✓ Cập nhật {newer.length} Shot trong Cảnh
            </Button>
          ) : (
            <span className="editor-active-pill">✓ Bản chính đang dùng</span>
          )
        }
        navigation={[
          { label: 'Mở Phim →', run: () => onFilm?.() },
          { label: 'Mở Xuất →', run: () => onExport?.() },
        ]}
        version={() => {
          setInspectorOpen(true);
          setInspectorTab('versions');
        }}
        undo={() => void editing.history('undo')}
        redo={() => void editing.history('redo')}
        undoDisabled={editing.pending || !w.head?.data.history_cursor_id}
        redoDisabled={editing.pending || w.head?.data.redoAvailable !== true}
        inspectorOpen={inspectorOpen}
        onInspector={() => setInspectorOpen((v) => !v)}
        overflow={[
          {
            label: 'Đọc lại cảnh',
            run: () => {
              void c.reload();
            },
          },
        ]}
      />
      {notice && (
        <div className="scene-notice" role="status">
          Shot {scene.shots.find((s) => s.key === notice.shotKey)?.shotOrder ?? '?'} có bản mới
          trong cảnh này
          <Button size="sm" onClick={() => setSelected(notice.groupId)}>
            Xem
          </Button>
          <Button
            size="sm"
            aria-label="Ẩn thông báo bản mới"
            onClick={() =>
              setDismissed(
                new Set([...dismissed, `${notice.pin.assemblyId}:${notice.shotKey ?? ''}`]),
              )
            }
          >
            ×
          </Button>
        </div>
      )}
      {w.failure && (
        <div className="scene-notice" role="alert">
          <SceneCommandError action={w.failure.action} code={w.failure.code} />
          <Button
            size="sm"
            onClick={() => {
              if (w.state.kind === 'done') editing.retry();
              else if (c.commands.state.kind === 'offline')
                void c.commands.retry().catch(() => undefined);
              else openDialog();
            }}
          >
            Thử lại
          </Button>
        </div>
      )}
      {w.failure &&
        ['EDITOR_REVISION_CONFLICT', 'EDITOR_HISTORY_CONFLICT'].includes(w.failure.code) && (
          <NoticeLine
            notice={{ code: w.failure.code }}
            onReload={() =>
              void w
                .reread()
                .then(() => w.setFailure(null))
                .catch(() => undefined)
            }
            onClose={() => w.setFailure(null)}
          />
        )}
      {c.notice && (
        <NoticeLine
          notice={c.notice}
          onReload={() => void c.reload()}
          onClose={() => c.setNotice(null)}
        />
      )}
      <div className="scene-grid">
        <aside className="scene-library">
          <ImportedMediaBin
            client={client}
            controller={c}
            library={library}
            ownerId={scene.owner?.ownerId}
            timelineId={assembly?.timelineId}
            document={document}
            time={time}
            extent={assembly?.durationFrames ?? '0'}
            onChanged={w.reread}
          />
          <h3>Shot trong cảnh</h3>
          {scene.shots
            .filter((s) => !s.archived)
            .map((s) => {
              const finished = finishedShot(s);
              return (
                <SceneShotCard
                  key={s.key}
                  shot={s}
                  blocks={assembly?.blocks ?? []}
                  pending={c.commands.pending}
                  scenePending={editing.pending}
                  hasScene={!!assembly}
                  onComplete={(build) => {
                    void c.setActive(build, s);
                  }}
                  onFootage={() => {
                    c.setBucket(bucketOf(scene.sceneOrder, s.key));
                    onFootage();
                  }}
                  onInsert={() => editing.insert(s, editing.ctx?.items.length ?? 0)}
                  onInspect={(id) => {
                    setSelected(id);
                    setInspectorTab('properties');
                  }}
                  onPlaceholder={() => {
                    const choice = sceneDialogDefaults(
                      scene,
                      document?.output.fps ?? { num: 30, den: 1 },
                    ).find((c) => c.key === s.key);
                    setPlaceholderShot(s.key);
                    setPlaceholderFrames(choice?.frames ?? '90');
                    setConfirmed(choice?.confirmed ?? false);
                  }}
                  onPointerDown={(event) => {
                    if (
                      finished &&
                      !editing.pending &&
                      !(event.target as HTMLElement).closest('button')
                    )
                      laneControls.current?.startShot(s.key, event.clientX, event.clientY);
                  }}
                />
              );
            })}
        </aside>
        <main className="scene-main">
          {w.state.kind !== 'done' ? (
            <section className="scene-initialize">
              <h2>
                {w.busy ? 'Đang tạo cảnh…' : 'Tạo bản dựng cảnh'} · bước {w.state.step}/5
              </h2>
              <p>Chỉ dùng bản dựng shot đã xong. Giữ chỗ được chọn riêng và không phải footage.</p>
              <Button disabled={w.busy} onClick={openDialog}>
                {w.state.kind === 'noOwner' ? 'Tạo cảnh' : 'Tiếp tục tạo cảnh'}
              </Button>
            </section>
          ) : document && assembly ? (
            <>
              <div className="scene-monitor">
                <SequencePreview
                  key={`${assembly.assemblyId}:${String(w.head?.revision)}`}
                  client={client}
                  autoPlay={false}
                  audio={
                    snap && w.head
                      ? {
                          contentId: library.contentId,
                          pin: {
                            assemblyId: snap.assembly_id,
                            assemblyRevision: snap.assembly_revision,
                            timelineId: w.head.id,
                            timelineRevision: w.head.revision,
                          },
                          nativeEligible: nativeAudio,
                        }
                      : undefined
                  }
                  onAudioStatus={setAudioStatus}
                  items={items}
                  startAt={time}
                  toolbarExtras={
                    differences.length ? (
                      <Button size="sm" onClick={() => setDifferencesOpen(true)}>
                        Khác bản xuất ({differences.length})
                      </Button>
                    ) : undefined
                  }
                  onProgress={setTime}
                  onControls={(v) => {
                    controls.current = v;
                  }}
                  onPlaybackChange={setPlaying}
                  onSeek={() => setSeekSerial((v) => v + 1)}
                  onPlay={() => setPlaySerial((v) => v + 1)}
                  onMediaError={(i) => {
                    const id = items[i]?.blockId;
                    if (id) setErrors((v) => new Set([...v, blockKey(id)]));
                  }}
                />
              </div>
              <SceneLane
                scene={scene}
                assembly={assembly}
                document={document}
                ranges={w.ranges}
                client={client}
                strips={strips.strips}
                library={library}
                selected={selected}
                onSelect={setSelected}
                time={time}
                playing={playing}
                seekSerial={seekSerial}
                playSerial={playSerial}
                onSeek={(s) => controls.current?.seek(s)}
                editing={editing}
                onControls={(v) => {
                  laneControls.current = v;
                }}
              />
            </>
          ) : (
            <p>Đang đọc cảnh…</p>
          )}
        </main>
        <aside className="scene-inspector">
          <SceneInspectorTabs
            tab={inspectorTab}
            onTab={setInspectorTab}
            document={document ?? null}
            audio={
              document && (
                <AudioMixer
                  document={document}
                  client={client}
                  disabled={editing.pending}
                  onEdit={(ops) => {
                    controls.current?.pause();
                    editing.mix(ops);
                  }}
                />
              )
            }
            transitions={
              document && (
                <>
                  <h4>Chuyển âm giữa các Shot</h4>
                  <AudioCrossfades
                    document={document}
                    client={client}
                    disabled={editing.pending}
                    onEdit={(ops) => {
                      controls.current?.pause();
                      editing.mix(ops);
                    }}
                  />
                  <VideoTransitionControls
                    scope="scene"
                    handleRefused={
                      editing.saveState.kind === 'refused' &&
                      editing.saveState.code === 'EDITOR_HANDLE_TOO_SHORT'
                    }
                    document={document}
                    client={client}
                    disabled={editing.pending}
                    onEdit={(ops) => {
                      controls.current?.pause();
                      editing.mix(ops);
                    }}
                    onSeek={(seconds) => {
                      controls.current?.pause();
                      controls.current?.seek(seconds);
                    }}
                  />
                </>
              )
            }
            preflight={preflight}
            onFix={fix}
            versions={
              <>
                <h3>Bản dựng đang chỉnh #{assembly?.ordinal ?? '—'}</h3>
                <p>
                  Bản chính đang dùng:{' '}
                  {scene.assemblies.find((a) => a.assemblyId === scene.owner?.activeAssemblyId)
                    ?.title ?? 'Chưa đặt bản chính'}
                </p>
                {scene.assemblies
                  .filter((a) => !a.archived)
                  .map((a) => (
                    <p key={a.assemblyId}>
                      <Button
                        onClick={() => {
                          controls.current?.pause();
                          setSelectedAssemblyId(a.assemblyId);
                          setSelected(null);
                        }}
                      >
                        {a.title} · r{a.timelineRevision}
                      </Button>
                    </p>
                  ))}
                <Button
                  disabled={editing.pending || !assembly}
                  onClick={() => void revisionAction('duplicateAssembly')}
                >
                  Tạo nháp từ bản đang chỉnh
                </Button>
                {assembly && assembly.assemblyId !== scene.owner?.activeAssemblyId && (
                  <>
                    <Button disabled={editing.pending} onClick={() => void activate()}>
                      ✓ Dùng nháp #{assembly.ordinal} cho Cảnh
                    </Button>
                    <Button
                      disabled={editing.pending}
                      onClick={() => void revisionAction('archiveAssembly')}
                    >
                      Lưu trữ nháp
                    </Button>
                  </>
                )}
                <p>
                  Shot ghim:{' '}
                  {assembly?.blocks.length
                    ? assembly.blocks.map((b) => b.pin.timelineRevision).join(', ')
                    : 'Chưa có'}
                </p>
                {assembly?.blocks.map((b) => (
                  <p key={b.groupId}>
                    Shot {scene.shots.find((s) => s.key === b.shotKey)?.shotOrder ?? '?'} ·{' '}
                    {scene.shots
                      .flatMap((s) => s.assemblies)
                      .find((a) => a.assemblyId === b.pin.assemblyId)?.title ??
                      b.pin.assemblyId}{' '}
                    · r{b.pin.assemblyRevision}/t{b.pin.timelineRevision}
                  </p>
                ))}
              </>
            }
            diagnostics={
              <>
                <h4>Khác bản xuất ({differences.length})</h4>
                <ul>
                  {differences.map((d, i) => (
                    <li key={i}>{d.label}</li>
                  ))}
                </ul>
                <Button onClick={() => onExport?.()}>Mở Xuất →</Button>
              </>
            }
          >
            <h3>
              {block
                ? `Shot ${String(shot?.shotOrder ?? '?')}`
                : marker
                  ? marker.label
                  : `Cảnh ${String(scene.sceneOrder)}`}
            </h3>
            {block && (
              <>
                <p>
                  {block.pin.assemblyId} · r{block.pin.assemblyRevision} · timeline r
                  {block.pin.timelineRevision}
                </p>
                {flags.map((f) => (
                  <p key={f.kind} className={`scene-flag ${f.kind}`}>
                    {f.text}
                  </p>
                ))}
                {(errors.has(blockKey(block.groupId)) ||
                  items.some((i) => i.blockId === block.groupId && !i.assetId)) && (
                  <p role="alert">
                    Không tải được nguồn{' '}
                    <Button
                      size="sm"
                      onClick={() => {
                        void c.reload();
                        items.forEach((i, at) => {
                          if (i.blockId === block.groupId) controls.current?.retry?.(at);
                        });
                        setErrors(
                          (v) => new Set([...v].filter((id) => id !== blockKey(block.groupId))),
                        );
                        items
                          .filter((i) => i.blockId === block.groupId && i.assetId)
                          .forEach(() => strips.retry());
                      }}
                    >
                      Thử lại nguồn
                    </Button>
                  </p>
                )}
                <Button
                  onClick={() => {
                    if (shot) {
                      c.setBucket(bucketOf(scene.sceneOrder, shot.key));
                      onFootage();
                    }
                  }}
                >
                  Mở Chọn footage
                </Button>
              </>
            )}
            {marker && (
              <p>Không phải footage · {BigInt(marker.endFrame) - BigInt(marker.frame)} khung</p>
            )}
            {!!assembly?.reservations.length && <p>Cảnh còn giữ chỗ, chưa xuất được</p>}
            <SceneInspector key={selected} editing={editing} scene={scene} selected={selected} />
            <h4>Bản dựng chưa hoàn tất</h4>
            {scene.assemblies
              .filter((a) => !a.archived && !a.isActive)
              .map((a) => (
                <p key={a.assemblyId}>{a.title} · chỉ đọc</p>
              ))}
          </SceneInspectorTabs>
        </aside>
      </div>
      <Dialog
        title="Khác bản xuất"
        open={differencesOpen}
        onClose={() => setDifferencesOpen(false)}
      >
        <ul>
          {differences.map((d, i) => (
            <li key={i}>{d.label}</li>
          ))}
        </ul>
        <p>
          {!nativeAudio && audioStatus === 'active'
            ? 'Đang xem thử bản trộn nhiều lớp trước limiter. Các hiệu ứng còn trong danh sách chỉ chính xác ở bản xuất.'
            : 'Chỉ nghe một nguồn: tiếng của video đang phát. Âm thanh Phim và clip audio riêng của Cảnh chỉ nghe ở bản kết xuất.'}
        </p>
      </Dialog>
      <Dialog
        title={`Tạo Cảnh ${String(scene.sceneOrder)}`}
        open={w.dialog}
        onClose={() => w.setDialog(false)}
      >
        <p>Chọn nội dung theo thứ tự kịch bản</p>
        {scene.shots
          .filter((s) => !s.archived)
          .map((s) => {
            const choice = choices.find((v) => v.key === s.key),
              finished = finishedShot(s);
            if (!choice) return null;
            const change = (patch: Partial<SceneChoice>) =>
              setChoices((v) => v.map((c) => (c.key === s.key ? { ...c, ...patch } : c)));
            const fps = document?.output.fps ?? { num: 30, den: 1 };
            return (
              <div className="scene-choice" key={s.key}>
                <strong>Shot {s.shotOrder}</strong>
                {finished ? (
                  <label>
                    <input
                      type="checkbox"
                      checked={choice.kind === 'shot'}
                      onChange={(e) => change({ kind: e.target.checked ? 'shot' : 'skip' })}
                    />
                    Dùng bản dựng đã xong
                  </label>
                ) : (
                  <select
                    aria-label={`Nội dung Shot ${String(s.shotOrder)}`}
                    value={choice.kind}
                    onChange={(e) => change({ kind: e.target.value as SceneChoice['kind'] })}
                  >
                    <option value="skip">Bỏ qua — chỉ dùng shot đã xong</option>
                    <option value="placeholder">Giữ chỗ (không phải footage)</option>
                  </select>
                )}
                {choice.kind === 'placeholder' && (
                  <>
                    <label className={!choice.confirmed ? 'scene-suggestion' : ''}>
                      Độ dài (giây)
                      <input
                        aria-label={`Độ dài Shot ${String(s.shotOrder)}`}
                        type="number"
                        min={fps.den / fps.num}
                        step="0.1"
                        value={(Number(choice.frames) * fps.den) / fps.num}
                        onChange={(e) =>
                          change({
                            frames: String(
                              Math.max(1, Math.ceil((Number(e.target.value) * fps.num) / fps.den)),
                            ),
                            confirmed: true,
                          })
                        }
                      />
                    </label>
                    {!choice.confirmed && (
                      <label>
                        <input type="checkbox" onChange={() => change({ confirmed: true })} />3 giây
                        (gợi ý) — xác nhận độ dài
                      </label>
                    )}
                  </>
                )}
              </div>
            );
          })}
        <Button
          disabled={
            w.busy ||
            !choices.some((c) => c.kind !== 'skip') ||
            choices.some((c) => c.kind === 'placeholder' && !c.confirmed)
          }
          onClick={() => void w.fill(choices)}
        >
          Tạo nội dung cảnh
        </Button>
      </Dialog>
      <Dialog
        title="Thêm giữ chỗ · Không phải footage"
        open={placeholderShot !== null}
        onClose={() => setPlaceholderShot(null)}
      >
        <label className={!confirmed ? 'scene-suggestion' : ''}>
          Độ dài (khung)
          <input
            type="number"
            min="1"
            value={placeholderFrames}
            onChange={(event) => {
              setPlaceholderFrames(event.target.value);
              setConfirmed(true);
            }}
          />
        </label>
        {!confirmed && (
          <label>
            <input type="checkbox" onChange={() => setConfirmed(true)} />3 giây (gợi ý) — xác nhận
            độ dài
          </label>
        )}
        <Button
          disabled={
            editing.pending ||
            !confirmed ||
            !/^\d+$/u.test(placeholderFrames) ||
            BigInt(placeholderFrames) < 1n
          }
          onClick={() => {
            const shot = scene.shots.find((s) => s.key === placeholderShot);
            if (shot) {
              editing.placeholder(shot, editing.ctx?.items.length ?? 0, placeholderFrames);
              setPlaceholderShot(null);
            }
          }}
        >
          Xác nhận giữ chỗ
        </Button>
      </Dialog>
      {w.toast && (
        <Toast
          text={w.toast}
          onClose={() => w.setToast('')}
          action={
            <Button
              size="sm"
              disabled={editing.pending}
              onClick={() => void editing.history('undo')}
            >
              Hoàn tác
            </Button>
          }
        />
      )}
    </div>
  );
}
