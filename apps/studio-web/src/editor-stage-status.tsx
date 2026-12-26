import { Button } from './ui';
import { useEffect, useState } from 'react';
import type { MediaToolingView } from '../../../packages/loopback-transport/src/contracts/index';
import type { EditorSaveState } from './editor-commands';
import { formatMicrosecondsShort, type shotCoverage } from './editor-model';
import { optionalMessageKey, useI18n } from './i18n';
import { editorErrorText, type Notice } from './editor-stage-state';

export function SaveIndicator({ state, onRetry }: { state: EditorSaveState; onRetry: () => void }) {
  const { t } = useI18n();
  if (state.kind === 'idle') return <span className="editor-save" />;
  if (state.kind === 'saving')
    return (
      <span className="editor-save" role="status" data-state="saving">
        {t('editor.save.saving')}
      </span>
    );
  if (state.kind === 'saved')
    return (
      <span className="editor-save" role="status" data-state="saved">
        {t('editor.save.saved')}
      </span>
    );
  if (state.kind === 'offline')
    return (
      <span className="editor-save" role="status" data-state="offline">
        <span className="editor-save-text" title={'Không lưu được: ' + t('editor.save.offline')}>
          Không lưu được: {t('editor.save.offline')}
        </span>{' '}
        <Button
          className="button button-secondary"
          size="sm"
          type="button"
          aria-label={t('editor.save.retry')}
          title="Gửi lại lệnh chưa xác nhận với cùng mã lệnh."
          onClick={onRetry}
        >
          Thử lại
        </Button>
      </span>
    );
  return (
    <span className="editor-save" role="status" data-state="refused">
      <span
        className="editor-save-text"
        title={'Không lưu được: ' + editorErrorText(t, state.code)}
      >
        Không lưu được: {editorErrorText(t, state.code)}
      </span>
    </span>
  );
}

export function NoticeLine({
  notice,
  onReload,
  onClose,
}: {
  notice: NonNullable<Notice>;
  onReload: () => void;
  onClose?: () => void;
}) {
  const { t } = useI18n();
  const [dismissed, setDismissed] = useState(false);
  useEffect(() => setDismissed(false), [notice]);
  if (dismissed) return null;
  const conflict =
    notice.code === 'EDITOR_REVISION_CONFLICT' ||
    notice.code === 'EDITOR_HISTORY_CONFLICT' ||
    notice.code === 'EDITOR_NOT_FOUND';
  return (
    <p className="editor-notice" role="alert">
      <Button
        aria-label="Đóng thông báo"
        onClick={() => {
          setDismissed(true);
          onClose?.();
        }}
      >
        Đóng
      </Button>
      {notice.code === 'EDITOR_REPLACEMENT_TOO_SHORT'
        ? t('editor.cuts.replaceShort', {
            required: notice.required ?? '?',
            available: notice.available ?? '?',
          })
        : editorErrorText(t, notice.code)}
      {conflict && (
        <>
          {' '}
          <Button className="button button-secondary" type="button" onClick={onReload}>
            {t('editor.reload')}
          </Button>
        </>
      )}
      {!conflict && <Button onClick={onReload}>{t('editor.reload')}</Button>}
    </p>
  );
}

export function ToolingNotice({
  tooling,
  onOpenSystem,
}: {
  tooling: MediaToolingView | null;
  onOpenSystem?: () => void;
}) {
  const { t } = useI18n();
  const state = tooling?.state ?? 'not_configured';
  const stateKey = optionalMessageKey(`mediaTooling.state.${state}`);
  return (
    <div className="editor-tooling" role="status">
      <p>{t('editor.tooling.notReady', { state: stateKey ? t(stateKey) : state })}</p>
      <p className="field-note">{t('editor.tooling.help')}</p>
      {onOpenSystem && (
        <Button className="button button-secondary" type="button" onClick={onOpenSystem}>
          {t('editor.tooling.open')}
        </Button>
      )}
    </div>
  );
}

export function Badge({ kind, text }: { kind: 'ok' | 'warn' | 'muted'; text: string }) {
  return (
    <span className="editor-badge" data-kind={kind}>
      {text}
    </span>
  );
}

export function CoverageLine({ coverage }: { coverage: ReturnType<typeof shotCoverage> }) {
  const { t } = useI18n();
  return (
    <section className="editor-coverage" aria-label={t('editor.coverage.title')}>
      <h3>{t('editor.coverage.title')}</h3>
      <p>
        {coverage.targetMicroseconds === null
          ? t('editor.coverage.targetUnknown')
          : t('editor.coverage.target', {
              seconds: formatMicrosecondsShort(coverage.targetMicroseconds),
            })}
      </p>
      <p>
        {t('editor.coverage.selected', {
          seconds: formatMicrosecondsShort(coverage.selectedMicroseconds),
          count: coverage.selectedCount,
        })}
      </p>
      <p>
        {t('editor.coverage.verified', {
          seconds: formatMicrosecondsShort(coverage.verifiedMicroseconds),
          count: coverage.verifiedTakes,
        })}
      </p>
      {coverage.uncheckedTakes > 0 && (
        <p className="field-note">
          {t('editor.coverage.unchecked', { count: coverage.uncheckedTakes })}
        </p>
      )}
      <p className="editor-coverage-verdict">
        {coverage.shortMicroseconds === null
          ? coverage.targetMicroseconds === null
            ? null
            : t('editor.coverage.enough')
          : t('editor.coverage.short', {
              seconds: formatMicrosecondsShort(coverage.shortMicroseconds),
            })}
      </p>
      <p className="field-note">{t('editor.coverage.note')}</p>
    </section>
  );
}
