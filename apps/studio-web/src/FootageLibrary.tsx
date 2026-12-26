import { Button, IconButton } from './ui';
import { LibrarySegment } from './LibrarySegment';
import type { SegmentDrag } from './useSegmentDrag';
import { memo, useState, useEffect, type CSSProperties } from 'react';
import type {
  EditorLibraryView,
  EditorLibraryShotView,
  EditorLibraryTakeView,
  EditorLibraryImportedSourceView,
  EditorLibrarySegmentView,
} from '../../../packages/loopback-transport/src/contracts/index';
import { takeSegments } from './footage-model';
import { exactSeconds } from './editor-model';
import { takeProbe } from './editor-model';
import { useI18n } from './i18n';
import { bucketOf } from './editor-stage-state';
import { Badge } from './editor-stage-status';
import { PreviewTile } from './PreviewTile';
import { TakeMetadata } from './TakeMetadata';
import { ArchivedTakeRanges } from './ArchivedTakeRanges';
import type { StudioBrowserClient } from '../../../packages/loopback-transport/src/browser-client/index';
export const FootageLibrary = memo(function FootageLibrary({
  library,
  bucket,
  checkedFor,
  onSelectShot,
  onOpenTake,
  onToggle,
  takeLabel,
  client,
  onRestore,
  onDrag,
  onSelectSegment,
  onCollapse,
  restoreError,
  onOpenImported,
}: {
  restoreError?: string | undefined;
  onCollapse?: () => void;
  library: EditorLibraryView;
  bucket: string | null;
  checkedFor: (scope: string, available: string[]) => string[];
  onSelectShot: (bucket: string) => void;
  onOpenTake: (take: EditorLibraryTakeView) => void;
  onOpenImported?: (source: EditorLibraryImportedSourceView) => void;
  onToggle: (scope: string, assetId: string, available: string[]) => void;
  takeLabel: (shot: EditorLibraryShotView, assetId: string) => string;
  client?: StudioBrowserClient;
  onRestore?: (s: EditorLibrarySegmentView) => void;
  onDrag?: SegmentDrag;
  onSelectSegment?: (s: EditorLibrarySegmentView) => void;
}) {
  const { t } = useI18n();
  const preferenceKey = 'echoo.editor.tree.' + library.contentId;
  const read = (part: 'scenes' | 'shots'): Record<string, boolean> => {
    try {
      const value: unknown = JSON.parse(sessionStorage.getItem(preferenceKey + '.' + part) ?? '{}');
      return value && typeof value === 'object'
        ? Object.fromEntries(Object.entries(value).filter(([, v]) => typeof v === 'boolean'))
        : {};
    } catch {
      return {};
    }
  };
  const [scenes, setScenes] = useState<Record<number, boolean>>(() => read('scenes'));
  const [shots, setShots] = useState<Record<string, boolean>>(() => read('shots'));
  useEffect(() => {
    try {
      sessionStorage.setItem(preferenceKey + '.scenes', JSON.stringify(scenes));
      sessionStorage.setItem(preferenceKey + '.shots', JSON.stringify(shots));
    } catch {
      /* In-memory tree still works. */
    }
  }, [preferenceKey, scenes, shots]);
  const [search, setSearch] = useState('');
  const [expandedTakes, setExpandedTakes] = useState<Record<string, boolean>>({});
  const [pageSizes, setPageSizes] = useState<Record<string, number>>({});
  const active = library.scenes
    .flatMap((scene) => scene.shots.map((shot) => ({ scene, shot })))
    .find((x) => bucketOf(x.scene.sceneOrder, x.shot.key) === bucket);
  const match = (text: string) => text.toLocaleLowerCase().includes(search.toLocaleLowerCase());
  return (
    <nav className="editor-library" aria-label={t('editor.ux.library')}>
      <div className="library-heading">
        <strong>Thư viện</strong>
        <IconButton
          variant="ghost"
          label="Thu gọn thư viện"
          tooltip="Thu gọn thư viện"
          onClick={onCollapse}
        >
          ☷
        </IconButton>
      </div>
      <small className="library-active-shot">
        Đang dựng: Cảnh {active?.scene.sceneOrder} › Shot {active?.shot.shotOrder}
      </small>
      <input
        type="search"
        aria-label="Tìm cảnh, shot, take…"
        placeholder="Tìm cảnh, shot, take…"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
      />
      <ul className="editor-tree">
        {library.scenes
          .filter(
            (scene) =>
              !search ||
              match(`Cảnh ${String(scene.sceneOrder)} ${scene.title ?? ''}`) ||
              scene.shots.some(
                (s) =>
                  match(`Shot ${String(s.shotOrder)}`) ||
                  s.takes.some((take) => match(takeLabel(s, take.assetId))),
              ),
          )
          .map((scene) => (
            <li key={scene.sceneOrder}>
              <details
                open={
                  !!search ||
                  (scenes[scene.sceneOrder] ??
                    scene.shots.some((s) => bucketOf(scene.sceneOrder, s.key) === bucket))
                }
                onToggle={(e) => {
                  const open = e.currentTarget.open;
                  setScenes((old) =>
                    old[scene.sceneOrder] === open ? old : { ...old, [scene.sceneOrder]: open },
                  );
                }}
              >
                <summary className="editor-tree-scene">
                  {scene.title
                    ? t('editor.library.sceneTitled', {
                        number: scene.sceneOrder,
                        title: scene.title,
                      })
                    : t('editor.library.scene', { number: scene.sceneOrder })}{' '}
                  · {t('editor.library.shotCount', { count: scene.shots.length })}
                </summary>
                {(!!search ||
                  (scenes[scene.sceneOrder] ??
                    scene.shots.some((s) => bucketOf(scene.sceneOrder, s.key) === bucket))) && (
                  <ul>
                    {scene.shots
                      .filter(
                        (s) =>
                          !search ||
                          match(`Cảnh ${String(scene.sceneOrder)} ${scene.title ?? ''}`) ||
                          match(`Shot ${String(s.shotOrder)}`) ||
                          s.takes.some((take) => match(takeLabel(s, take.assetId))),
                      )
                      .map((shot) => {
                        const own = bucketOf(scene.sceneOrder, shot.key);
                        const selected = own === bucket;
                        const available = shot.takes
                          .filter((t) => t.available)
                          .map((t) => t.assetId);
                        return (
                          <li key={own} className="editor-tree-shot" data-selected={selected}>
                            <details
                              open={!!search || (shots[own] ?? selected)}
                              onToggle={(e) => {
                                const open = e.currentTarget.open;
                                setShots((old) =>
                                  old[own] === open ? old : { ...old, [own]: open },
                                );
                              }}
                            >
                              <summary onClick={() => onSelectShot(own)}>
                                {t('editor.library.shot', { number: shot.shotOrder ?? '—' })} ·{' '}
                                {t('editor.ux.counts', {
                                  takes: shot.takes.length,
                                  segments: shot.segments.filter((s) => !s.archived).length,
                                })}
                                {shot.archived && (
                                  <Badge kind="muted" text={t('editor.badge.archived')} />
                                )}{' '}
                                {!shot.archived && !available.length && (
                                  <Badge kind="warn" text={t('editor.badge.missing')} />
                                )}
                              </summary>
                              {(!!search || (shots[own] ?? selected)) && (
                                <ul>
                                  {shot.takes
                                    .filter(
                                      (take) =>
                                        !search ||
                                        match(
                                          `Cảnh ${String(scene.sceneOrder)} ${scene.title ?? ''}`,
                                        ) ||
                                        match(`Shot ${String(shot.shotOrder)}`) ||
                                        match(takeLabel(shot, take.assetId)),
                                    )
                                    .slice(0, search ? undefined : (pageSizes[own] ?? 6))
                                    .map((take) => (
                                      <li
                                        key={take.assetId}
                                        className="editor-tree-take"
                                        data-show-segments={!!expandedTakes[take.assetId]}
                                        style={
                                          {
                                            '--take-color':
                                              'var(--take-' +
                                              String(shot.takes.indexOf(take) % 4) +
                                              ')',
                                          } as CSSProperties
                                        }
                                      >
                                        <div
                                          role="button"
                                          tabIndex={0}
                                          aria-label={takeLabel(shot, take.assetId)}
                                          onKeyDown={(event) => {
                                            if (event.target !== event.currentTarget) return;
                                            if (['Enter', ' '].includes(event.key)) {
                                              event.preventDefault();
                                              onOpenTake(take);
                                            }
                                          }}
                                          onClick={() => {
                                            onOpenTake(take);
                                          }}
                                        >
                                          {client && take.available && (
                                            <PreviewTile client={client} assetId={take.assetId} />
                                          )}
                                          {!take.available && (
                                            <span className="preview-tile">
                                              <span className="preview-neutral">
                                                {t('editor.reason.quarantined')}
                                              </span>
                                            </span>
                                          )}
                                          <span
                                            className="library-take-name"
                                            title={takeLabel(shot, take.assetId)}
                                          >
                                            Take {shot.takes.indexOf(take) + 1}
                                          </span>
                                          <TakeMetadata
                                            take={take}
                                            {...(client ? { client } : {})}
                                          />
                                          {shot.segments.filter((s) => s.assetId === take.assetId)
                                            .length > 0 && (
                                            <Button
                                              size="sm"
                                              className="take-segment-count"
                                              title="Hiện các đoạn để chọn hoặc kéo vào bản dựng"
                                              aria-expanded={!!expandedTakes[take.assetId]}
                                              onClick={(e) => {
                                                e.stopPropagation();
                                                setExpandedTakes((s) => ({
                                                  ...s,
                                                  [take.assetId]: !s[take.assetId],
                                                }));
                                              }}
                                            >
                                              {
                                                shot.segments.filter(
                                                  (s) => s.assetId === take.assetId && !s.archived,
                                                ).length
                                              }{' '}
                                              đoạn
                                            </Button>
                                          )}
                                        </div>
                                        {selected ? (
                                          <label>
                                            <input
                                              type="checkbox"
                                              aria-label={
                                                t('editor.ux.show') +
                                                ' ' +
                                                takeLabel(shot, take.assetId)
                                              }
                                              checked={checkedFor(own, available).includes(
                                                take.assetId,
                                              )}
                                              onChange={() =>
                                                onToggle(own, take.assetId, available)
                                              }
                                            />
                                          </label>
                                        ) : (
                                          <Button
                                            className="open-other-shot"
                                            type="button"
                                            onClick={() => onOpenTake(take)}
                                          >
                                            Mở shot này
                                          </Button>
                                        )}
                                        {expandedTakes[take.assetId] && (
                                          <>
                                            <div className="library-segments">
                                              {selected &&
                                                takeSegments(shot, take.assetId).map((s, i) => (
                                                  <LibrarySegment
                                                    key={s.segmentId}
                                                    id={s.segmentId}
                                                    onSelect={() => onSelectSegment?.(s)}
                                                    label={`Đoạn ${String(i + 1)} · ${exactSeconds(s.inPTS, s.timebase)}–${exactSeconds(s.outPTS, s.timebase)} s`}
                                                    {...(onDrag ? { onDrag } : {})}
                                                  />
                                                ))}
                                            </div>
                                            <ArchivedTakeRanges
                                              error={restoreError}
                                              segments={shot.segments.filter(
                                                (s) => s.assetId === take.assetId && s.archived,
                                              )}
                                              {...(onRestore ? { onRestore } : {})}
                                            />
                                          </>
                                        )}
                                        {shot.choice?.assetId === take.assetId && (
                                          <Badge kind="ok" text={t('editor.badge.inUse')} />
                                        )}{' '}
                                        {!take.available && (
                                          <Badge
                                            kind="warn"
                                            text={t('editor.badge.unavailable', {
                                              reason: t('editor.reason.quarantined'),
                                            })}
                                          />
                                        )}{' '}
                                        {take.available && !takeProbe(take) && (
                                          <Badge kind="muted" text={t('editor.badge.unchecked')} />
                                        )}{' '}
                                        {takeProbe(take) && !takeProbe(take)?.video && (
                                          <Badge kind="warn" text={t('editor.badge.unsupported')} />
                                        )}
                                      </li>
                                    ))}
                                  {!search && shot.takes.length > (pageSizes[own] ?? 6) && (
                                    <li>
                                      <Button
                                        size="sm"
                                        variant="ghost"
                                        onClick={() =>
                                          setPageSizes((s) => ({ ...s, [own]: (s[own] ?? 6) + 20 }))
                                        }
                                      >
                                        Xem thêm {shot.takes.length - (pageSizes[own] ?? 6)} take
                                      </Button>
                                    </li>
                                  )}
                                </ul>
                              )}
                            </details>
                          </li>
                        );
                      })}
                  </ul>
                )}
              </details>
            </li>
          ))}
      </ul>
      {active && (
        <section aria-label="Video nhập">
          <h3>Video nhập</h3>
          <p>Video của nội dung này · dùng được cho mọi Shot</p>
          {(library.importedSources ?? [])
            .filter((s) => s.mediaKind === 'video' && !s.archivedAt && match(s.originalBasename))
            .map((source) => (
              <article key={source.sourceId}>
                <Button onClick={() => onOpenImported?.(source)}>
                  Video nhập · {source.originalBasename}
                </Button>
                {takeSegments(active.shot, source.importedAssetId).map((segment, i) => (
                  <LibrarySegment
                    key={segment.segmentId}
                    id={segment.segmentId}
                    label={`Đoạn ${String(i + 1)} · ${exactSeconds(segment.inPTS, segment.timebase)}–${exactSeconds(segment.outPTS, segment.timebase)} s`}
                    onSelect={() => onSelectSegment?.(segment)}
                    {...(onDrag ? { onDrag } : {})}
                  />
                ))}
              </article>
            ))}
        </section>
      )}
    </nav>
  );
});
