import { Button, EditorUiScope } from './ui';
import './footage.css';
import './editor-tokens.css';
import './editor-workspace.css';
import './filmstrip-editor.css';
import './editor-v10.css';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type {
  RenderReadiness,
  EditorAssemblyPin,
} from '../../../packages/loopback-transport/src/contracts/index';
import { renderErrorText } from './render-status';
import type { StudioBrowserClient } from '../../../packages/loopback-transport/src/browser-client/index';
import type {
  StudioContentView,
  StudioSceneResultView,
} from '../../../packages/loopback-transport/src/contracts/studio';
import { useI18n } from './i18n';
import {
  readEditorViewerSize,
  storeEditorViewerSize,
  type StoryboardGridSize,
} from './storyboard-preference';
import type { Mode } from './editor-stage-state';
import { bucketOf } from './editor-stage-state';
import { useEditorStage } from './useEditorStage';
import { FootageMode } from './FootageMode';
import { SceneMode, type SceneSession, type SceneSaveStatus } from './SceneMode';
import { ExportMode } from './ExportMode';
import { AiDraftCut } from './AiDraftCut';
import { SaveIndicator } from './editor-stage-status';
import { FilmSkeleton } from './FilmSkeleton';
import { renderStateText } from './editor-guidance';
import { shotStatus } from './scene-model';
import type { RenderFix } from './RenderPreflightPanel';
import { EditorToolbarContext } from './EditorShell';
import './editor-shell.css';

export { editorErrorText } from './editor-stage-state';

export function EditorStage({
  client,
  content,
  sceneResults,
  initialProductionFilm,
  onOpenSystem,
  onOpenStorage,
  navigation,
}: {
  client: StudioBrowserClient;
  content: StudioContentView;
  sceneResults: StudioSceneResultView[];
  initialProductionFilm?: string | undefined;
  onOpenSystem?: () => void;
  onOpenStorage?: () => void;
  navigation?: ReactNode;
}) {
  const { t } = useI18n();
  const stageRef = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const resize = () => {
      const el = stageRef.current;
      if (el)
        el.style.setProperty(
          '--editor-top',
          String(Math.ceil(el.getBoundingClientRect().top) + 12) + 'px',
        );
    };
    resize();
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, []);
  const [mode, setMode] = useState<Mode>(initialProductionFilm ? 'assemble' : 'footage');
  const [renderReadiness, setRenderReadiness] = useState<RenderReadiness>({
    ready: false,
    reason: 'not_configured',
  });
  const [exportOwner, setExportOwner] = useState<string>();
  const [filmExportPin, setFilmExportPin] = useState<EditorAssemblyPin | null>(null);
  const [scope, setScope] = useState<number | 'film' | null>(initialProductionFilm ? 'film' : null);
  const [lastRender, setLastRender] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    const check = () =>
      void client.render
        ?.readiness({})
        .then((value) => {
          if (active) setRenderReadiness(value);
        })
        .catch(() => {
          if (active) setRenderReadiness({ ready: false, reason: 'render_not_supported' });
        });
    check();
    window.addEventListener('focus', check);
    const timer = setInterval(check, 15000);
    return () => {
      active = false;
      window.removeEventListener('focus', check);
      clearInterval(timer);
    };
  }, [client]);
  const sceneSession = useRef<SceneSession>({ dismissed: new Set() });
  const [sceneSave, setSceneSave] = useState<SceneSaveStatus | null>(null);
  const [toolbar, setToolbar] = useState<HTMLDivElement | null>(null);
  const [workflow, setWorkflow] = useState<HTMLDivElement | null>(null);
  const [size, setSize] = useState<StoryboardGridSize>(readEditorViewerSize);
  const controller = useEditorStage({ client, content, sceneResults });
  const { library, loadError, current, commands, reload } = controller;
  const scopeOrder =
    mode === 'footage'
      ? (current?.scene.sceneOrder ?? library?.scenes[0]?.sceneOrder)
      : typeof scope === 'number'
        ? scope
        : (sceneSession.current.order ??
          current?.scene.sceneOrder ??
          library?.scenes[0]?.sceneOrder);
  const scopeScene = library?.scenes.find((s) => s.sceneOrder === scopeOrder);
  const sceneBuilt = Boolean(scopeScene?.owner?.activeAssemblyId);
  const changeExportOwner = useCallback(
    (ownerId: string) => {
      setExportOwner(ownerId);
      const scene = library?.scenes.find(
        (s) =>
          s.owner?.ownerId === ownerId || s.shots.some((shot) => shot.owner?.ownerId === ownerId),
      );
      if (scene) {
        setScope(scene.sceneOrder);
        sceneSession.current.order = scene.sceneOrder;
      }
    },
    [library],
  );
  const shots = scopeScene?.shots.filter((s) => !s.archived) ?? [];
  useEffect(() => {
    let active = true;
    setLastRender(null);
    const ownerId =
      mode === 'footage' ? controller.shot?.owner?.ownerId : scopeScene?.owner?.ownerId;
    if (ownerId && scope !== 'film')
      void client.render
        ?.list({ ownerId })
        .then((rows) => {
          if (active) setLastRender(rows[0]?.state ?? null);
        })
        .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [client, mode, scope, scopeScene, controller.shot]);
  const fix: RenderFix = (target, id) => {
    if (target === 'system') onOpenSystem?.();
    else if (target === 'storage') onOpenStorage?.();
    else {
      if (target === 'marker' && id) sceneSession.current.selected = id;
      if (target === 'footage') {
        const clip = scopeScene?.assemblies.flatMap((a) => a.clips).find((c) => c.clipId === id);
        const shot =
          scopeScene?.shots.find(
            (s) =>
              s.key === id || s.segments.some((segment) => segment.segmentId === clip?.segmentId),
          ) ?? scopeScene?.shots.find((s) => !s.archived);
        if (shot && scopeScene) controller.setBucket(bucketOf(scopeScene.sceneOrder, shot.key));
        setMode('footage');
      } else setMode('assemble');
    }
  };
  const changeSize = (next: StoryboardGridSize) => {
    setSize(next);
    storeEditorViewerSize(next);
  };
  return (
    <EditorToolbarContext.Provider value={{ workflow, controls: toolbar }}>
      <EditorUiScope>
        <section
          ref={stageRef}
          className={`editor-root editor-stage editor-size-${size}`}
          aria-label={t('tabs.editor')}
        >
          <header className="editor-toolbar">
            {navigation}
            <div className="editor-modes" role="group" aria-label={t('editor.modes')}>
              {(['footage', 'assemble', 'export'] as const).map((value) => (
                <Button
                  type="button"
                  disabledReason={
                    value === 'export' && !renderReadiness.ready
                      ? `Xuất phim chưa sẵn sàng: ${renderErrorText(renderReadiness.reason ?? 'render_not_supported')}`
                      : undefined
                  }
                  onClick={() => {
                    if (value === 'assemble' && mode === 'footage') {
                      sceneSession.current.order = current?.scene.sceneOrder;
                      setScope(current?.scene.sceneOrder ?? null);
                    }
                    if (value === 'export' && mode === 'footage')
                      setScope(current?.scene.sceneOrder ?? null);
                    if (value === 'export' && mode !== 'export')
                      setExportOwner(
                        scope === 'film' && mode === 'assemble'
                          ? library?.filmOwner?.ownerId
                          : mode === 'assemble'
                            ? library?.scenes.find(
                                (s) =>
                                  s.sceneOrder ===
                                  (sceneSession.current.order ?? current?.scene.sceneOrder),
                              )?.owner?.ownerId
                            : controller.shot?.owner?.ownerId,
                      );
                    setMode(value);
                  }}
                  key={value}
                  aria-pressed={mode === value}
                  aria-label={t(`editor.mode.${value}`)}
                  className={mode === value ? 'active' : ''}
                >
                  <span aria-hidden="true">
                    {value === 'footage' ? '1' : value === 'assemble' ? '2' : '3'}{' '}
                  </span>
                  {t(`editor.mode.${value}`)}
                  <small aria-hidden="true" className="editor-stage-progress">
                    {value === 'footage'
                      ? `${String(shots.filter((s) => shotStatus(s).active).length)}/${String(shots.length)}`
                      : value === 'assemble'
                        ? sceneBuilt
                          ? '✓'
                          : '—'
                        : renderStateText(lastRender)}
                  </small>
                  {value === 'footage' && controller.shot && shotStatus(controller.shot).active && (
                    <span className="editor-done" title="Đã có bản dựng đang dùng">
                      {' '}
                      •
                    </span>
                  )}
                </Button>
              ))}
            </div>
            {mode === 'footage' ? (
              current && (
                <label className="editor-scope">
                  <select
                    aria-label="Shot đang chỉnh"
                    value={bucketOf(current.scene.sceneOrder, current.shot.key)}
                    onChange={(e) => controller.setBucket(e.target.value)}
                  >
                    {library?.scenes.flatMap((scene) =>
                      scene.shots
                        .filter((shot) => !shot.archived)
                        .map((shot) => (
                          <option
                            key={bucketOf(scene.sceneOrder, shot.key)}
                            value={bucketOf(scene.sceneOrder, shot.key)}
                          >
                            Cảnh {scene.sceneOrder} ▸ Shot {shot.shotOrder ?? 1}
                          </option>
                        )),
                    )}
                  </select>
                </label>
              )
            ) : (
              <label className="editor-scope">
                <span className="editor-scope-toggle" role="group" aria-label="Phạm vi">
                  <Button
                    size="sm"
                    aria-pressed={scope !== 'film'}
                    onClick={() => setScope(scopeOrder ?? null)}
                  >
                    Cảnh
                  </Button>
                  <Button
                    size="sm"
                    aria-pressed={scope === 'film'}
                    onClick={() => setScope('film')}
                  >
                    Phim
                  </Button>
                </span>
                <select
                  aria-label="Phạm vi dựng phim"
                  value={scope === 'film' ? 'film' : (scopeOrder ?? '')}
                  onChange={(e) => {
                    const value = e.target.value === 'film' ? 'film' : Number(e.target.value);
                    setScope(value);
                    if (value !== 'film') {
                      sceneSession.current.order = value;
                      setExportOwner(
                        library?.scenes.find((s) => s.sceneOrder === value)?.owner?.ownerId,
                      );
                    }
                  }}
                >
                  {library?.scenes.map((s) => (
                    <option key={s.sceneOrder} value={s.sceneOrder}>
                      Cảnh {s.sceneOrder}
                    </option>
                  ))}
                  <option value="film">Phim</option>
                </select>
              </label>
            )}
            <div ref={setWorkflow} className="editor-workflow-target" />
            <SaveIndicator
              state={mode === 'assemble' && sceneSave ? sceneSave.state : commands.state}
              onRetry={() => {
                if (mode === 'assemble' && sceneSave) sceneSave.retry();
                else void commands.retry().catch(() => undefined);
              }}
            />
            <div className="board-size-control" role="group" aria-label={t('editor.size')}>
              {(['S', 'M', 'L'] as const).map((value) => (
                <Button
                  type="button"
                  onClick={() => changeSize(value)}
                  key={value}
                  aria-pressed={size === value}
                >
                  {value}
                </Button>
              ))}
            </div>
            <div ref={setToolbar} className="editor-scope-controls" />
          </header>
          {library && (
            <AiDraftCut
              key={library.contentId}
              client={client}
              library={library}
              aspect={content.defaultFormat?.aspect}
              reload={reload}
              onOpenShot={(order, key) => {
                controller.setBucket(bucketOf(order, key));
                setMode('footage');
              }}
            />
          )}
          {!library && !loadError && <p className="field-note">{t('editor.loading')}</p>}
          {loadError && (
            <p className="system-settings-error" role="alert">
              {t('editor.loadError', { code: loadError })}{' '}
              <Button className="button button-quiet" type="button" onClick={() => void reload()}>
                {t('editor.reload')}
              </Button>
            </p>
          )}
          {library && mode === 'footage' && (
            <FootageMode
              controller={controller}
              client={client}
              toolbar={toolbar}
              onAssemble={() => {
                sceneSession.current.order = current?.scene.sceneOrder;
                setScope(current?.scene.sceneOrder ?? null);
                setMode('assemble');
              }}
              {...(onOpenSystem ? { onOpenSystem } : {})}
            />
          )}
          {library && mode === 'assemble' && scope === 'film' && (
            <FilmSkeleton
              library={library}
              client={client}
              controller={controller}
              content={content}
              initialFinishing={!!initialProductionFilm}
              aspect={content.defaultFormat?.aspect}
              onSaveStatus={setSceneSave}
              onOpenScene={(order) => {
                setScope(order);
                sceneSession.current.order = order;
              }}
              initialAssemblyId={
                library.filmAssemblies?.some((a) => a.assemblyId === filmExportPin?.assemblyId)
                  ? filmExportPin?.assemblyId
                  : initialProductionFilm
              }
              onPinChange={setFilmExportPin}
              onExport={(pin) => {
                setFilmExportPin(pin);
                setExportOwner(library.filmOwner?.ownerId);
                setMode('export');
              }}
            />
          )}
          {library && mode === 'assemble' && scope !== 'film' && (
            <SceneMode
              controller={controller}
              client={client}
              content={content}
              session={sceneSession.current}
              onSaveStatus={setSceneSave}
              onFootage={() => setMode('footage')}
              scopeOrder={scopeOrder}
              onScopeChange={setScope}
              onFilm={() => setScope('film')}
              onExport={() => {
                setExportOwner(scopeScene?.owner?.ownerId);
                setMode('export');
              }}
              onFix={fix}
            />
          )}
          {library && mode === 'export' && (
            <ExportMode
              key={content.id + (scope === 'film' ? ':film' : ':scene')}
              client={client}
              library={library}
              preferredOwnerId={exportOwner}
              preferredFilmPin={
                library.filmAssemblies?.some((a) => a.assemblyId === filmExportPin?.assemblyId)
                  ? filmExportPin
                  : null
              }
              readiness={renderReadiness}
              onLastRender={setLastRender}
              onOwnerChange={changeExportOwner}
              filmScope={scope === 'film'}
              onFix={fix}
              onAssemble={() => setMode('assemble')}
            />
          )}
        </section>
      </EditorUiScope>
    </EditorToolbarContext.Provider>
  );
}
