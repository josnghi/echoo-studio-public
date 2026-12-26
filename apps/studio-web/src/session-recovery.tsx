import { errorCode } from './error-code';
import { useI18n } from './i18n';

export function isStudioSessionFailure(error: unknown): boolean {
  return ['CONTROL_PLANE_UNAUTHORIZED', 'CSRF_REJECTED', 'LOCAL_ACTION_UNAUTHORIZED'].includes(
    errorCode(error),
  );
}

/** Recovery is a person's full-page reload, never a retry of the failed mutation. */
export function SessionRecovery({
  error,
  onReload = () => window.location.reload(),
}: {
  error: unknown;
  onReload?: () => void;
}) {
  const { t } = useI18n();
  if (!isStudioSessionFailure(error)) return null;
  return (
    <div>
      <p>{t('error.sessionExpired')}</p>
      <button type="button" onClick={onReload}>
        {t('error.reloadSession')}
      </button>
      <details>
        <summary>{t('error.sessionDetails')}</summary>
        <code>{errorCode(error)}</code>
      </details>
    </div>
  );
}
