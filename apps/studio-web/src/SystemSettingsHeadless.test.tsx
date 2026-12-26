import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type {
  SystemSettingsSetInput,
  SystemSettingsView as SettingsView,
} from '../../../packages/contracts/src/index';
import { I18nProvider } from './i18n';
import { StudioErrorProvider } from './StudioErrors';
import { SystemSettingsView } from './SystemSettingsView';

describe('Production mode: headless Chrome switch in system settings', () => {
  it('turns the switch on with one click and keeps every other setting', async () => {
    const stored: SettingsView = {
      providerLibraryReconEnabled: false,
      maxConcurrentJobs: 1,
      maxInFlightCredits: 100000,
      liveLaunchStaggerMs: 500,
      allowHeadlessChrome: false,
      defaultMediaOutputParent: null,
      revision: 2,
      presence: { required: false, sessionTtlSeconds: 28_800, revision: 1 },
    };
    const systemSettingsSet = vi.fn(async (input: SystemSettingsSetInput) => ({
      ...stored,
      ...input,
      revision: 3,
    }));
    const client = { systemSettingsGet: vi.fn(async () => stored), systemSettingsSet };
    render(
      <I18nProvider locale="vi">
        <StudioErrorProvider locale="vi">
          <SystemSettingsView
            client={client as never}
            decisionClient={{} as never}
            onPresenceChanged={async () => undefined}
          />
        </StudioErrorProvider>
      </I18nProvider>,
    );
    const toggle = await screen.findByRole('switch', {
      name: 'Cho phép Chrome chạy ẩn (headless)',
    });
    await waitFor(() => expect(toggle).toBeEnabled());
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(toggle);
    await waitFor(() =>
      expect(systemSettingsSet).toHaveBeenCalledWith(
        expect.objectContaining({
          allowHeadlessChrome: true,
          providerLibraryReconEnabled: false,
          maxConcurrentJobs: 1,
          expectedRevision: 2,
        }),
      ),
    );
    await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'true'));
  });
});
