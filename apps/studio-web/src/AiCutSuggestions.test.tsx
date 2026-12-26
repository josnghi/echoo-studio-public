import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { StudioBrowserClient } from '../../../packages/loopback-transport/src/browser-client/index';
import type { EditorLibraryView } from '../../../packages/contracts/src/studio-editor';
import type { AiCutJob } from '../../../packages/contracts/src/ai-cut';
import { AiCutSuggestions } from './AiCutSuggestions';
const library = {
  contentId: 'content',
  projectId: 'project',
  scenes: [
    {
      sceneOrder: 1,
      shots: [
        {
          key: 'shot',
          shotOrder: 1,
          owner: { activeAssemblyId: 'human_complete' },
          takes: [{ assetId: 'take' }],
        },
      ],
    },
  ],
  filmAssemblies: [{ assemblyId: 'draft', title: 'Nháp AI 1' }],
} as unknown as EditorLibraryView;
const job = (): AiCutJob =>
  ({
    id: 'aicut_' + 'a'.repeat(32),
    contentId: 'content',
    shot: { sceneOrder: 1, key: 'shot' },
    filmAssemblyId: 'draft',
    state: 'completed',
    review: 'pending',
    message: null,
    proposal: {
      takeId: 'take',
      inSec: 1,
      outSec: 4,
      reasons: ['Bỏ đầu đứng hình'],
      risks: ['Kiểm tra raccord'],
      confidence: 'high',
    },
    evidence: {
      partA: { assetId: 'take', inSeconds: 0, outSeconds: 6, reasons: ['Giữ cửa sổ sạch'] },
    },
    skills: [],
    timings: { evidenceMs: 1, contextStagingMs: 1, startupMs: 1, processingMs: 1, totalMs: 4 },
    evidenceHash: 'abc',
    model: 'agy/default',
    preset: 'film',
    startedAt: '2026-11-17T00:00:00Z',
    frames: [],
    application: null,
  }) as unknown as AiCutJob;
it('loads persisted proposals, compares windows and requires explicit Apply/Undo/Reject', async () => {
  let saved = job();
  const review = vi.fn(async ({ action }: { action: string }) => {
    saved = {
      ...saved,
      review: action === 'apply' ? 'applied' : action === 'undo' ? 'undone' : 'rejected',
    };
    return saved;
  });
  const reload = vi.fn(async () => undefined),
    request = vi.fn(async () => [saved]);
  const client = {
    studioAiCutRequest: request,
    studioAiCutList: vi.fn(async () => [saved]),
    studioAiCutReview: review,
    studioPromptAssistPresetGet: vi.fn(async () => ({ preset: 'koc' })),
  } as unknown as StudioBrowserClient;
  render(
    <AiCutSuggestions
      client={client}
      library={library}
      shots={[{ sceneOrder: 1, key: 'shot' }]}
      filmAssemblyId="draft"
      reload={reload}
    />,
  );
  await screen.findByText('Bỏ đầu đứng hình');
  expect(review).not.toHaveBeenCalled();
  expect(screen.getByText(/0.00–6.00 s/u)).toBeVisible();
  expect(screen.getByText(/1.00–4.00 s/u)).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Áp dụng' }));
  await waitFor(() => expect(review).toHaveBeenCalledWith({ id: saved.id, action: 'apply' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Undo điểm cắt AI' }));
  await waitFor(() => expect(reload).toHaveBeenCalledTimes(2));
  saved = job();
  fireEvent.click(screen.getByRole('button', { name: 'Nhờ AI chọn điểm cắt' }));
  await waitFor(() =>
    expect(request).toHaveBeenCalledWith({
      contentId: 'content',
      preset: 'koc',
      shots: [{ sceneOrder: 1, key: 'shot' }],
      filmAssemblyId: 'draft',
    }),
  );
  fireEvent.click(await screen.findByRole('button', { name: 'Bỏ qua' }));
  await waitFor(() => expect(review).toHaveBeenLastCalledWith({ id: saved.id, action: 'reject' }));
});
it('offers resume after reload interruption and cancellation while running', async () => {
  let saved = {
    ...job(),
    state: 'paused',
    message: 'Lượt chọn điểm cắt bị gián đoạn — Tiếp tục',
    proposal: null,
  } as AiCutJob;
  const resume = vi.fn(async () => {
      saved = { ...saved, state: 'running', message: null };
      return saved;
    }),
    cancel = vi.fn(async () => {
      saved = { ...saved, state: 'cancelled' };
      return saved;
    });
  const client = {
    studioAiCutRequest: vi.fn(),
    studioAiCutList: vi.fn(async () => [saved]),
    studioAiCutResume: resume,
    studioAiCutCancel: cancel,
  } as unknown as StudioBrowserClient;
  render(
    <AiCutSuggestions
      client={client}
      library={library}
      shots={[{ sceneOrder: 1, key: 'shot' }]}
      reload={async () => undefined}
    />,
  );
  fireEvent.click(await screen.findByRole('button', { name: 'Tiếp tục' }));
  await screen.findByText(/Đang xem ảnh/u);
  expect(screen.getByRole('button', { name: 'AI đang chọn điểm cắt…' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Huỷ' }));
  await waitFor(() => expect(cancel).toHaveBeenCalledWith({ id: saved.id }));
});

it('shares one 2.5 s poller across panels, stops at rest and shows Apply progress', async () => {
  vi.useFakeTimers();
  try {
    const proposal = job();
    let saved: AiCutJob[] = [];
    const list = vi.fn(async () => saved);
    const request = vi.fn(async () => (saved = [{ ...proposal, state: 'queued', proposal: null }]));
    let finishApply!: (value: AiCutJob) => void;
    const review = vi.fn(() => new Promise<AiCutJob>((resolve) => (finishApply = resolve)));
    const getPreset = vi.fn(async () => ({ preset: 'film' }));
    const client = {
      studioAiCutRequest: request,
      studioAiCutList: list,
      studioAiCutReview: review,
      studioPromptAssistPresetGet: getPreset,
    } as unknown as StudioBrowserClient;
    const panel = (label: string) => (
      <AiCutSuggestions
        client={client}
        library={library}
        shots={[{ sceneOrder: 1, key: 'shot' }]}
        filmAssemblyId="draft"
        reload={async () => undefined}
        label={label}
      />
    );
    const view = render(
      <>
        {panel('Chọn footage')}
        {panel('Tóm tắt bản nháp')}
      </>,
    );
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    expect(list).toHaveBeenCalledTimes(1);
    const footage = within(screen.getByRole('region', { name: 'Chọn footage' }));
    const draft = within(screen.getByRole('region', { name: 'Tóm tắt bản nháp' }));
    fireEvent.change(footage.getByRole('combobox', { name: 'Bộ QC' }), {
      target: { value: 'koc' },
    });
    await act(async () => fireEvent.click(footage.getByRole('button', { name: 'Chọn footage' })));
    expect(request).toHaveBeenCalledWith(expect.objectContaining({ preset: 'koc' }));
    expect(getPreset).not.toHaveBeenCalled();
    expect(draft.getByText(/Đang chờ/u)).toBeVisible();
    view.rerender(
      <>
        {panel('Chọn footage')}
        {panel('Tóm tắt bản nháp')}
      </>,
    );
    await act(async () => vi.advanceTimersByTimeAsync(2499));
    expect(list).toHaveBeenCalledTimes(1);
    saved = [{ ...proposal, state: 'running', proposal: null }];
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(list).toHaveBeenCalledTimes(2);
    expect(draft.getByText(/Đang xem ảnh/u)).toBeVisible();
    saved = [proposal];
    await act(async () => vi.advanceTimersByTimeAsync(2500));
    expect(list).toHaveBeenCalledTimes(3);
    fireEvent.click(footage.getByRole('button', { name: 'Áp dụng' }));
    expect(footage.getByRole('status')).toHaveTextContent('Đang áp dụng…');
    expect(footage.getByRole('button', { name: 'Áp dụng' })).toBeDisabled();
    await act(async () => finishApply({ ...proposal, review: 'applied' }));
    expect(footage.queryByText('Đang áp dụng…')).not.toBeInTheDocument();
    expect(draft.getByText(/Đã áp dụng/u)).toBeVisible();
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    expect(list).toHaveBeenCalledTimes(3);
  } finally {
    vi.useRealTimers();
  }
});
