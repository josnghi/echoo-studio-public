import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { I18nProvider } from './i18n';
import { SessionRecovery } from './session-recovery';
import { StudioErrorProvider, useStudioErrors } from './StudioErrors';
import { GenerationFailureNotice } from './StudioPrimitives';

function ErrorControl() {
  const errors = useStudioErrors();
  return (
    <button onClick={() => errors.report(new Error('Ordinary synthetic failure'))}>Fail</button>
  );
}

describe('C session recovery presentation', () => {
  it.each(['CONTROL_PLANE_UNAUTHORIZED', 'CSRF_REJECTED'])(
    '%s requires a user reload and keeps raw details',
    (code) => {
      const reload = vi.fn();
      render(
        <I18nProvider locale="vi">
          <SessionRecovery error={{ code }} onReload={reload} />
        </I18nProvider>,
      );
      expect(screen.getByText(/Phiên làm việc đã hết hiệu lực hoặc bị từ chối/u)).toBeVisible();
      expect(screen.getByText(code)).toBeInTheDocument();
      expect(reload).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: 'Tải lại phiên' }));
      expect(reload).toHaveBeenCalledOnce();
    },
  );

  it('an ordinary failure stays visible without being mislabelled as an expired session', () => {
    render(
      <I18nProvider locale="vi">
        <StudioErrorProvider locale="vi">
          <ErrorControl />
        </StudioErrorProvider>
      </I18nProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Fail' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Ordinary synthetic failure');
    expect(screen.queryByRole('button', { name: 'Tải lại phiên' })).not.toBeInTheDocument();
  });
});

describe('C generation refusals have a Vietnamese cause, next step and details', () => {
  it.each([
    [
      'LIVE_SETTINGS_NOT_VERIFIED',
      'flow.compose.settings:open_interaction_failed',
      /Không mở được bảng cài đặt/u,
    ],
    ['LIVE_PROJECT_CONTEXT_MISMATCH', 'project_context_mismatch', /đúng dự án Flow/u],
    ['LIVE_SIGN_IN_REQUIRED', 'sign_in_required', /yêu cầu đăng nhập/u],
    ['LIVE_WORKER_ERROR', 'worker error', /không hoàn tất được bước tạo.*xem chi tiết lỗi/iu],
    ['LIVE_ATTACH_UNREACHABLE', 'chrome unavailable', /Chrome của Echoo.*chạy start-echoo/u],
    ['CHROME_NOT_ECHOO_OWNED', 'headless', /chưa được xác minh/u],
    ['LIVE_OPERATION_REJECTED', 'provider refusal', /điều chỉnh và xem lại/u],
  ] as const)('%s', (code, detail, sentence) => {
    render(
      <I18nProvider locale="vi">
        <GenerationFailureNotice
          code={code}
          detail={detail}
          fields={{
            time: '2026-11-11T00:00:00Z',
            project: 'synthetic',
            scene: '1',
            jobId: 'fake',
            provider: 'google_flow',
            errorCode: code,
            correlationId: 'fake',
            locatorVersion: '1',
            appVersion: '1',
          }}
        />
      </I18nProvider>,
    );
    expect(screen.getByRole('alert')).toHaveTextContent(sentence);
    expect(screen.getByText('Xem chi tiết')).toBeInTheDocument();
    expect(screen.getByText(code)).toBeInTheDocument();
    expect(screen.getByText(detail)).toBeInTheDocument();
  });
});
