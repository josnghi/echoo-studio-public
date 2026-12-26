import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { AiDraftCut } from './AiDraftCut';
import { I18nProvider } from './i18n';
import type { StudioBrowserClient } from '../../../packages/loopback-transport/src/browser-client/index';
import type { EditorLibraryView } from '../../../packages/contracts/src/studio-editor';
it('creates one content draft, shows I/O, reasons and skip links, and undoes the group', async () => {
  const root = vi
    .fn()
    .mockResolvedValueOnce({
      commandId: 'draft1',
      filmAssembly: { assemblyId: 'draftfilm' },
      draftCut: {
        title: 'Nháp AI 1',
        shots: [
          {
            sceneOrder: 1,
            key: 'shot1',
            assetId: 'take1',
            inSeconds: 0.42,
            outSeconds: 5,
            reasons: ['bỏ đứng hình'],
          },
          {
            sceneOrder: 2,
            key: 'shot2',
            assetId: 'imported2',
            inSeconds: null,
            outSeconds: null,
            reasons: ['thiếu take'],
          },
        ],
      },
    })
    .mockResolvedValueOnce({ kind: 'undoAiDraft' });
  const reload = vi.fn(async () => undefined),
    open = vi.fn();
  const library = {
    contentId: 'content1',
    importedSources: [
      { importedAssetId: 'imported2', originalBasename: 'gate-b-shot2.mp4', durationMs: 7800 },
    ],
    scenes: [
      { sceneOrder: 1, shots: [{ key: 'shot1', shotOrder: 1, assemblies: [] }] },
      { sceneOrder: 2, shots: [{ key: 'shot2', shotOrder: 2, assemblies: [] }] },
    ],
  } as unknown as EditorLibraryView;
  render(
    <I18nProvider locale="vi">
      <AiDraftCut
        client={{ studioEditorRootCommand: root } as unknown as StudioBrowserClient}
        library={library}
        aspect="9:16"
        reload={reload}
        onOpenShot={open}
      />
    </I18nProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Dựng nháp' }));
  await screen.findByText('Nháp AI 1 · Bản nháp để kiểm tra');
  expect(root).toHaveBeenCalledTimes(1);
  expect(root).toHaveBeenCalledWith(
    expect.objectContaining({ kind: 'createAiDraft', contentId: 'content1' }),
  );
  expect(screen.getByText(/0.42–5.00 s/u)).toBeVisible();
  expect(screen.getByText(/Video nhập · gate-b-shot2\.mp4 · 7.80 s/u)).toBeVisible();
  expect(screen.getByText('thiếu take')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: /Cảnh 2.*Chọn footage/u }));
  expect(open).toHaveBeenCalledWith(2, 'shot2');
  fireEvent.click(screen.getByRole('button', { name: 'Undo toàn bộ bản nháp' }));
  await waitFor(() =>
    expect(root).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: 'undoAiDraft', draftCommandId: 'draft1' }),
    ),
  );
  expect(reload).toHaveBeenCalledTimes(2);
});
