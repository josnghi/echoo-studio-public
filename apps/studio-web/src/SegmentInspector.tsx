import { ArchivedTakeRanges } from './ArchivedTakeRanges';
import { Button, Menu, Chip, IconButton } from './ui';
import type { ComponentProps, ReactNode } from 'react';
import type {
  EditorLibrarySegmentView,
  EditorLibraryAssemblyView,
} from '../../../packages/loopback-transport/src/contracts/index';
import {
  boundaryPTS,
  frameList,
  exactSeconds,
  previewSeconds,
  snapFrameIndex,
} from './editor-model';
import { trimViewer } from './editor-stage-state';
import { PreviewTile } from './PreviewTile';
import { type SourceViewer, TechnicalDetails } from './SourceViewer';
import { useI18n } from './i18n';
export function SegmentInspector({
  viewer,
  segment,
  onAdd,
  onNew,
  onPreviewBoundary,
  sourceLabel,
  onArchive,
  onRestore,
  archived,
  children,
  pinnedReason,
}: {
  pinnedReason?: string;
  viewer: ComponentProps<typeof SourceViewer>;
  segment: EditorLibrarySegmentView | undefined;
  onAdd: () => void;
  onNew: () => void;
  onPreviewBoundary?: (index: number) => void;
  sourceLabel?: string;
  onArchive: () => void;
  onRestore: (s: EditorLibrarySegmentView) => void;
  archived: EditorLibrarySegmentView[];
  children?: ReactNode;
}) {
  const { t } = useI18n();
  const { view, onUpdate } = viewer;
  const list = viewer.load?.status === 'ready' ? frameList(viewer.load.probe) : null;
  const unchanged = !!(
    segment &&
    list &&
    view.inIndex !== null &&
    view.outIndex !== null &&
    boundaryPTS(list, view.inIndex) === segment.inPTS &&
    boundaryPTS(list, view.outIndex) === segment.outPTS
  );
  const valid = !!(
    list &&
    view.inIndex !== null &&
    view.outIndex !== null &&
    view.inIndex < view.outIndex &&
    view.outIndex <= list.maxOut
  );
  const state = view.edit.kind;
  const update = (end: 'in' | 'out', index: number) => {
    if (!list) return;
    const a =
      end === 'in'
        ? Math.max(0, Math.min((view.outIndex ?? list.maxOut) - 1, index))
        : (view.inIndex ?? 0);
    const b =
      end === 'out'
        ? Math.max(a + 1, Math.min(list.maxOut, index))
        : (view.outIndex ?? list.maxOut);
    onUpdate((v) => ({ ...trimViewer(v), inIndex: a, outIndex: b }));
    onPreviewBoundary?.(end === 'in' ? a : b - 1);
  };
  return (
    <section
      className="segment-inspector"
      aria-label={t('editor.ux.inspector')}
      data-edit-state={state}
    >
      <p className="inspector-context">Đoạn nguồn trên take</p>
      <header className="inspector-title">
        <strong>
          {segment?.archived
            ? 'Đoạn đã xóa'
            : state === 'new'
              ? 'Đoạn mới (chưa lưu)'
              : segment
                ? viewer.label
                : 'Chọn một đoạn'}
        </strong>
        {state !== 'idle' && !unchanged && <Chip tone="dirty">Chưa lưu</Chip>}
        <Menu
          actions={[
            { label: t('editor.ux.new'), run: onNew },
            {
              label: viewer.chosen ? t('editor.viewer.chosen') : t('editor.viewer.chooseTake'),
              run: viewer.onChoose,
              disabled: !viewer.available || viewer.chosen,
              reason: 'Chọn take khả dụng chưa được dùng để thay lựa chọn.',
            },
          ]}
        >
          <IconButton label="Thao tác đoạn" tooltip="Thao tác đoạn">
            ⋯
          </IconButton>
        </Menu>
      </header>
      {state === 'idle' && !segment ? (
        <div className="inspector-howto">
          <p>Kéo trên take để tạo đoạn.</p>
          <p>I / O đặt điểm vào, ra.</p>
          <p>Nhấp đúp đoạn để thêm vào bản dựng.</p>
        </div>
      ) : (
        <>
          <div className="inspector-preview-card">
            <PreviewTile
              client={viewer.client}
              assetId={view.assetId}
              {...(list && view.inIndex !== null ? { pts: boundaryPTS(list, view.inIndex) } : {})}
            />
            {list && view.inIndex !== null && view.outIndex !== null && (
              <p className="inspector-range">
                {exactSeconds(boundaryPTS(list, view.inIndex), list.timebase)} –{' '}
                {exactSeconds(boundaryPTS(list, view.outIndex), list.timebase)} s
                <span className="inspector-duration">
                  Độ dài{' '}
                  {exactSeconds(
                    BigInt(boundaryPTS(list, view.outIndex)) -
                      BigInt(boundaryPTS(list, view.inIndex)),
                    list.timebase,
                  )}{' '}
                  s · {view.outIndex - view.inIndex} khung
                </span>
              </p>
            )}
          </div>
          {list && (
            <div className="inspector-boundaries">
              {view.inIndex !== null && (
                <span>
                  {t('editor.viewer.in', {
                    frame: view.inIndex + 1,
                    seconds: exactSeconds(boundaryPTS(list, view.inIndex), list.timebase),
                  })}
                </span>
              )}
              {view.outIndex !== null && (
                <span>
                  {t('editor.viewer.out', {
                    frame: view.outIndex,
                    seconds: exactSeconds(boundaryPTS(list, view.outIndex), list.timebase),
                  })}
                </span>
              )}
              {view.inIndex !== null && view.outIndex !== null && (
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
          )}
          <p className="inspector-path" title={sourceLabel ?? viewer.label}>
            {sourceLabel ?? viewer.label}
          </p>
          {viewer.load?.status === 'ready' && (
            <TechnicalDetails
              probe={viewer.load.probe}
              frameLabel={`Khung ${String(view.playhead + 1)}`}
            />
          )}
        </>
      )}
      {list && (state !== 'idle' || segment) && (
        <div className="inspector-trim">
          <strong className="section-label">CẮT ĐOẠN</strong>
          {(['in', 'out'] as const).map((end) => {
            const index = end === 'in' ? view.inIndex : view.outIndex;
            return (
              <div className="trim-row" key={end}>
                <label>
                  {end === 'in' ? 'Vào' : 'Ra'}
                  <input
                    type="number"
                    aria-label={end === 'in' ? 'Vào (s)' : 'Ra (s)'}
                    min="0"
                    step="0.001"
                    key={String(index)}
                    disabled={!!segment?.archived}
                    defaultValue={
                      index === null ? '' : exactSeconds(boundaryPTS(list, index), list.timebase)
                    }
                    onBlur={(e) => {
                      const seconds = e.currentTarget.valueAsNumber;
                      if (!Number.isFinite(seconds)) return;
                      const base = snapFrameIndex(list, seconds),
                        next = Math.min(list.maxOut, base + 1);
                      update(
                        end,
                        Math.abs(previewSeconds(boundaryPTS(list, next), list.timebase) - seconds) <
                          Math.abs(previewSeconds(boundaryPTS(list, base), list.timebase) - seconds)
                          ? next
                          : base,
                      );
                    }}
                  />
                  <span className="trim-frame-caption">
                    s · khung {index === null ? '—' : end === 'in' ? index + 1 : index}
                  </span>
                </label>
                {[-1, 1].map((delta) => (
                  <Button
                    type="button"
                    key={delta}
                    aria-label={
                      t(end === 'in' ? 'editor.ux.in' : 'editor.ux.out') +
                      ' ' +
                      t(delta < 0 ? 'editor.ux.minus' : 'editor.ux.plus')
                    }
                    disabled={!!segment?.archived || index === null}
                    onClick={() => update(end, (index ?? 0) + delta)}
                  >
                    {delta < 0 ? '‹' : '›'}
                  </Button>
                ))}
              </div>
            );
          })}
          {state !== 'idle' && (
            <div className="inspector-save">
              <Button
                type="button"
                className="button button-primary"
                title={state === 'edit' ? 'Lưu thay đổi' : 'Lưu đoạn'}
                disabledReason={
                  !valid
                    ? 'Đặt điểm vào và ra hợp lệ để lưu.'
                    : viewer.pending
                      ? 'Đang lưu. Chờ lệnh hoàn tất.'
                      : state === 'edit' && unchanged
                        ? 'Chưa có thay đổi. Sửa điểm vào hoặc ra để lưu.'
                        : undefined
                }
                onClick={viewer.onSave}
                disabled={!valid || viewer.pending === true || (state === 'edit' && unchanged)}
              >
                {state === 'edit' ? 'Lưu thay đổi' : 'Lưu đoạn'}
              </Button>
              <Button
                type="button"
                variant="ghost"
                disabledReason={unchanged ? 'Chưa có thay đổi để hủy.' : undefined}
                onClick={viewer.onCancelRevision}
              >
                {state === 'new' ? 'Bỏ chọn' : 'Hủy'}
              </Button>
              <small role="status">Chưa lưu</small>
            </div>
          )}
        </div>
      )}
      {viewer.feedback && <small role="status">{viewer.feedback}</small>}
      {segment && !segment.archived && (
        <>
          <strong className="section-label">BẢN DỰNG</strong>
          <Button className="inspector-add" type="button" onClick={() => onAdd()}>
            ＋ Thêm vào bản dựng
          </Button>
        </>
      )}
      {children}
      {segment && !segment.archived && (
        <Button
          type="button"
          className="segment-delete"
          title="Xóa khỏi timeline (lưu trữ — có thể khôi phục)"
          aria-label="Xóa"
          variant="danger"
          disabledReason={
            pinnedReason ?? (viewer.pending ? 'Đang lưu. Chờ lưu xong để xóa.' : undefined)
          }
          onClick={onArchive}
        >
          Xóa đoạn
        </Button>
      )}

      <ArchivedTakeRanges
        className="archived-ranges"
        error={viewer.feedback ?? undefined}
        segments={archived}
        onRestore={onRestore}
        pending={viewer.pending === true}
      />
    </section>
  );
}
export function pinnedAssemblyTitles(assemblies: EditorLibraryAssemblyView[], segmentId: string) {
  return assemblies
    .filter((a) => !a.archived && a.clips.some((c) => c.segmentId === segmentId))
    .map((a) => a.title)
    .join(' / ');
}
