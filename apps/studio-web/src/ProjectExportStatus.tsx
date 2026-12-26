import { useState } from 'react';
import type {
  ProjectMediaExportView,
  ProjectStorageView,
  StudioBrowserClient,
} from '../../../packages/loopback-transport/src/browser-client/index';
import { useI18n, type MessageKey } from './i18n';
import { useStudioErrors } from './StudioErrors';

/**
 * The one reading of a candidate's delivery-copy state.
 *
 * Results and Job Center deliberately share this predicate and this renderer. Managed media is
 * still usable when its delivery copy fails, but the two places a person can inspect it must never
 * disagree about that copy.
 */
export type ProjectExportPresentation = {
  statusKey: MessageKey;
  unavailable: boolean;
  canOpen: boolean;
  canRetry: boolean;
  errorKey: MessageKey | null;
};

const exportFailureMessages: Readonly<Record<string, MessageKey>> = {
  export_name_unavailable: 'projectExport.error.export_name_unavailable',
  export_media_type_unsupported: 'projectExport.error.export_media_type_unsupported',
  export_capture_failed: 'projectExport.error.export_capture_failed',
  export_not_eligible: 'projectExport.error.export_not_eligible',
  export_not_retryable: 'projectExport.error.export_not_retryable',
  explorer_launch_failed: 'projectExport.error.explorer_launch_failed',
  path_unc_refused: 'projectExport.error.path_unc_refused',
  path_namespace_refused: 'projectExport.error.path_namespace_refused',
};

export function projectExportPresentation(
  storage: ProjectStorageView | null | undefined,
  record: ProjectMediaExportView | undefined,
): ProjectExportPresentation {
  if (!storage?.mediaOutputFolder)
    return {
      statusKey: 'projectExport.notConfigured',
      unavailable: false,
      canOpen: false,
      canRetry: false,
      errorKey: null,
    };
  if (record?.status === 'exported')
    return {
      statusKey: 'projectExport.exported',
      unavailable: false,
      canOpen: true,
      canRetry: false,
      errorKey: null,
    };
  if (record?.status === 'failed')
    return {
      statusKey: 'projectExport.failed',
      unavailable: record.safeErrorCode === 'folder_unavailable',
      canOpen: false,
      canRetry: record.retryable,
      errorKey: record.safeErrorCode ? (exportFailureMessages[record.safeErrorCode] ?? null) : null,
    };
  return {
    statusKey: 'projectExport.pending',
    unavailable: false,
    canOpen: false,
    canRetry: false,
    errorKey: null,
  };
}

export function projectMediaExportForCandidate(
  exports: readonly ProjectMediaExportView[] | null | undefined,
  jobId: string,
  assetId: string | null,
): ProjectMediaExportView | undefined {
  if (assetId === null) return undefined;
  return (exports ?? [])
    .filter((record) => record.jobId === jobId && record.assetId === assetId)
    .sort(
      (left, right) =>
        right.projectStorageRevision - left.projectStorageRevision ||
        right.createdAt.localeCompare(left.createdAt) ||
        right.id.localeCompare(left.id),
    )[0];
}

export function ProjectExportStatus({
  client,
  storage,
  record,
  onChanged,
}: {
  client: StudioBrowserClient;
  storage: ProjectStorageView | null | undefined;
  record: ProjectMediaExportView | undefined;
  onChanged: () => Promise<void>;
}) {
  const { t } = useI18n();
  const errors = useStudioErrors();
  const [busy, setBusy] = useState(false);
  const presentation = projectExportPresentation(storage, record);
  const retry = async () => {
    if (!record || !client.projectStorageRetry) return;
    setBusy(true);
    const retried = await errors.capture(
      async () => client.projectStorageRetry?.(record.id) ?? null,
    );
    if (retried) await errors.capture(onChanged);
    setBusy(false);
  };
  const open = async (kind: 'file' | 'folder') => {
    if (!record) return;
    if (kind === 'file' && !client.projectStorageOpenFile) return;
    if (kind === 'folder' && !client.projectStorageOpenFolder) return;
    setBusy(true);
    await errors.capture(async () => {
      if (kind === 'file') await client.projectStorageOpenFile?.(record.id);
      else await client.projectStorageOpenFolder?.(record.id);
    });
    setBusy(false);
  };
  return (
    <div className="project-export-status" role="status">
      <small>{t(presentation.statusKey)}</small>
      {presentation.unavailable && (
        <small role="alert">{t('projectExport.folderUnavailable')}</small>
      )}
      {presentation.errorKey && <small role="alert">{t(presentation.errorKey)}</small>}
      {(presentation.canOpen || presentation.canRetry) && (
        <div className="candidate-actions project-export-actions">
          {presentation.canOpen && (
            <>
              <button
                className="button button-quiet"
                disabled={busy}
                type="button"
                onClick={() => void open('file')}
              >
                {t('projectExport.openFile')}
              </button>
              <button
                className="button button-quiet"
                disabled={busy}
                type="button"
                onClick={() => void open('folder')}
              >
                {t('projectExport.openFolder')}
              </button>
            </>
          )}
          {presentation.canRetry && (
            <button
              className="button button-secondary"
              disabled={busy}
              type="button"
              onClick={() => void retry()}
            >
              {t('projectExport.retry')}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
