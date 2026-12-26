import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { SceneCommandError } from './SceneMode';
import { I18nProvider } from './i18n';
afterEach(cleanup);
it('E9: Scene limit keeps the action, explains capacity and puts the raw code in details', () => {
  const { container } = render(
    <I18nProvider locale="vi">
      <SceneCommandError action="Đã đổi bản dựng" code="EDITOR_DOCUMENT_LIMIT" />
    </I18nProvider>,
  );
  expect(container).toHaveTextContent(
    'Đã đổi bản dựng: Cảnh đã đạt giới hạn của bản dựng (tối đa 32 track — khoảng 16 shot có tiếng). Gỡ bớt khối hoặc chờ bản nâng cấp.',
  );
  expect(screen.getByText('EDITOR_DOCUMENT_LIMIT').closest('details')).not.toBeNull();
});
it('keeps other Scene error messages and their code', () => {
  const { container } = render(
    <I18nProvider locale="vi">
      <SceneCommandError action="Gỡ khối" code="EDITOR_TRACK_LOCKED" />
    </I18nProvider>,
  );
  expect(container).toHaveTextContent('Gỡ khối:');
  expect(container).not.toHaveTextContent('32 track');
  expect(screen.getByText('EDITOR_TRACK_LOCKED').closest('details')).not.toBeNull();
});
