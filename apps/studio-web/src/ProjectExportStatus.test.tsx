import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type {
  ProjectMediaExportView,
  ProjectStorageView,
  StudioBrowserClient,
} from '../../../packages/loopback-transport/src/browser-client/index';
import { I18nProvider } from './i18n';
import {
  ProjectExportStatus,
  projectExportPresentation,
  projectMediaExportForCandidate,
} from './ProjectExportStatus';
import { StudioErrorProvider } from './StudioErrors';

const storage: ProjectStorageView = {
  projectId: 'project_a',
  mediaOutputFolder: 'D:\\Media\\Project A',
  autoExportGeneratedMedia: true,
  revision: 1,
  destinationRevision: 1,
  createdAt: '2026-09-22T00:00:00.000Z',
  updatedAt: '2026-09-22T00:00:00.000Z',
};

const record = (status: ProjectMediaExportView['status'], safeErrorCode: string | null = null) => ({
  id: 'export_a',
  projectId: 'project_a',
  jobId: 'job_a',
  assetId: 'asset_a',
  projectStorageRevision: 1,
  status,
  safeErrorCode,
  attemptCount: 1,
  exportedAt: status === 'exported' ? '2026-09-22T00:01:00.000Z' : null,
  createdAt: '2026-09-22T00:00:00.000Z',
  retryable: status === 'failed' && safeErrorCode !== 'export_media_type_unsupported',
});

function renderStatus(
  exportRecord: ProjectMediaExportView | undefined,
  currentStorage: ProjectStorageView | null = storage,
  client: Partial<StudioBrowserClient> = {},
) {
  return render(
    <I18nProvider locale="vi">
      <StudioErrorProvider locale="vi">
        <ProjectExportStatus
          client={client as StudioBrowserClient}
          storage={currentStorage}
          record={exportRecord}
          onChanged={vi.fn(async () => undefined)}
        />
      </StudioErrorProvider>
    </I18nProvider>,
  );
}

describe('project delivery-copy status', () => {
  it('renders the one shared state for exported, missing configuration, and failed copies', () => {
    expect(projectExportPresentation(storage, record('exported')).statusKey).toBe(
      'projectExport.exported',
    );
    expect(projectExportPresentation(null, undefined).statusKey).toBe(
      'projectExport.notConfigured',
    );
    expect(projectExportPresentation(storage, record('failed')).statusKey).toBe(
      'projectExport.failed',
    );
  });

  it('selects the newest destination-revision record for Results and Job Center', () => {
    const oldFailure = {
      ...record('failed', 'folder_unavailable'),
      id: 'export_old',
      projectStorageRevision: 1,
      createdAt: '2026-09-22T00:00:00.000Z',
    };
    const currentExport = {
      ...record('exported'),
      id: 'export_current',
      projectStorageRevision: 2,
      createdAt: '2026-09-22T00:01:00.000Z',
    };
    expect(projectMediaExportForCandidate([oldFailure, currentExport], 'job_a', 'asset_a')).toBe(
      currentExport,
    );
  });

  it('offers recorded file and folder actions only after a successful export', async () => {
    const projectStorageOpenFile = vi.fn(async () => ({ opened: true }));
    const projectStorageOpenFolder = vi.fn(async () => ({ opened: true }));
    renderStatus(record('exported'), storage, { projectStorageOpenFile, projectStorageOpenFolder });
    expect(screen.getByText('✓ Đã lưu vào thư mục dự án')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Mở file' }));
    await waitFor(() => expect(projectStorageOpenFile).toHaveBeenCalledWith('export_a'));
    fireEvent.click(screen.getByRole('button', { name: 'Mở thư mục' }));
    await waitFor(() => expect(projectStorageOpenFolder).toHaveBeenCalledWith('export_a'));
  });

  it('says that a project has no configured folder', () => {
    renderStatus(undefined, null);
    expect(screen.getByText('Chưa cấu hình thư mục')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Mở file' })).not.toBeInTheDocument();
  });

  it('warns when the project folder is unavailable and retries by export identity', () => {
    const projectStorageRetry = vi.fn(async () => ({
      id: 'export_a',
      status: 'pending' as const,
      safeErrorCode: null,
      attemptCount: 2,
    }));
    renderStatus(record('failed', 'folder_unavailable'), storage, { projectStorageRetry });
    expect(screen.getByText('⚠ Chưa xuất được ra thư mục dự án')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Thư mục dự án hiện không khả dụng.');
    fireEvent.click(screen.getByRole('button', { name: 'Thử lưu lại' }));
    expect(projectStorageRetry).toHaveBeenCalledWith('export_a');
  });

  it('offers Retry for an old failed destination but not for a current non-retryable failure', () => {
    const projectStorageRetry = vi.fn(async () => null);
    const newerDestination = { ...storage, destinationRevision: 2 };
    const old = renderStatus(
      {
        ...record('failed', 'export_media_type_unsupported'),
        projectStorageRevision: 1,
        retryable: true,
      },
      newerDestination,
      { projectStorageRetry },
    );
    expect(screen.getByRole('button', { name: 'Thử lưu lại' })).toBeInTheDocument();
    old.unmount();

    const current = renderStatus(
      {
        ...record('failed', 'export_media_type_unsupported'),
        projectStorageRevision: 2,
        retryable: false,
      },
      newerDestination,
      { projectStorageRetry },
    );
    expect(current.queryByRole('button', { name: 'Thử lưu lại' })).not.toBeInTheDocument();
    expect(screen.getByText('Định dạng media này không hỗ trợ xuất.')).toBeInTheDocument();
  });
});
