import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { expect, it, vi } from 'vitest';
import { AiQcCard } from './AiQcCard';
import type { AiQcView } from '../../../packages/contracts/src/studio-ai-qc';
import { qcJob } from '../../../tests/helpers/ai-qc';
import { stageShotPromptDraft, subscribeShotPromptDraft } from './shot-prompt-draft';
const input = { contentId: 'content', assetId: 'take', projectId: 'project' };
const view = (): AiQcView => ({ job: qcJob(), historyCount: 2, decision: null });
type QcClient = ComponentProps<typeof AiQcCard>['client'];
it('sends the active Editor shot for imported footage and lets the person choose another context', async () => {
  const request = vi.fn(async () => view());
  const shots = [
    { sceneOrder: 2, shotId: 'shot2', label: 'Cảnh 2 · Shot 1' },
    { sceneOrder: 4, shotId: 'shot4', label: 'Cảnh 4 · Shot 1' },
  ];
  render(
    <AiQcCard
      {...input}
      imported
      shotContext={{ sceneOrder: 2, shotId: 'shot2' }}
      shotOptions={shots}
      client={{ studioAiQcRequest: request }}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Đánh giá bằng AI' }));
  expect(screen.getByLabelText('Shot dùng làm ngữ cảnh')).toHaveValue(
    JSON.stringify({ sceneOrder: 2, shotId: 'shot2' }),
  );
  fireEvent.change(screen.getByLabelText('Shot dùng làm ngữ cảnh'), {
    target: { value: JSON.stringify({ sceneOrder: 4, shotId: 'shot4' }) },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Bắt đầu đánh giá' }));
  await waitFor(() =>
    expect(request).toHaveBeenCalledWith(
      expect.objectContaining({ shot: { sceneOrder: 4, shotId: 'shot4' } }),
    ),
  );
});
it.each([false, true])(
  'opens idle with the project preset and full-skills=%s, then starts a run',
  async (fullSkills) => {
    const request = vi.fn(async () => ({ ...view(), job: qcJob({ state: 'running' }) }));
    render(
      <AiQcCard
        {...input}
        client={{
          studioAiQcRequest: request,
          studioPromptAssistPresetGet: async () => ({ preset: 'product' }),
        }}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Đánh giá bằng AI' }));
    await waitFor(() => expect(screen.getByLabelText('Bộ QC')).toHaveValue('product'));
    expect(screen.getByLabelText('Số khung hình')).toHaveValue('4');
    expect(screen.getByLabelText('Nạp đầy đủ skill QC')).not.toBeChecked();
    if (fullSkills) fireEvent.click(screen.getByLabelText('Nạp đầy đủ skill QC'));
    fireEvent.click(screen.getByRole('button', { name: 'Bắt đầu đánh giá' }));
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith({
        contentId: 'content',
        assetId: 'take',
        preset: 'product',
        frameCount: 4,
        fullSkills,
      }),
    );
    expect(screen.getByRole('button', { name: 'Huỷ' })).toBeEnabled();
    expect(screen.getByText('AI QC thường mất 2–4 phút')).toBeInTheDocument();
  },
);
it('shows the rejection reason during save and restores the saved verdict on remount', async () => {
  const rejected: AiQcView = {
    ...view(),
    decision: {
      id: 'd',
      takeDigest: 'b'.repeat(64),
      evaluationId: qcJob().id,
      verdict: 'Loại',
      decidedAt: new Date().toISOString(),
    },
  };
  let saveVerdict!: () => void;
  let current = view();
  const decide = vi.fn(
    () =>
      new Promise<AiQcView>((resolve) => {
        saveVerdict = () => {
          current = rejected;
          resolve(current);
        };
      }),
  );
  const repair = vi.fn<NonNullable<QcClient['studioPromptAssistRepair']>>(async () => ({
    id: 'assist_' + 'a'.repeat(32),
    ...input,
    shotId: 'shot',
    state: 'completed',
    startedAt: new Date().toISOString(),
    durationMs: 10,
    missingFiles: [],
    message: null,
    rawSupplierText: '',
    assisted: null,
    deterministic: null,
  }));
  const client: QcClient = {
    studioAiQcRequest: async () => view(),
    studioAiQcLatest: async () => current,
    studioAiQcDecide: decide,
    studioAiQcFrameUrl: (_id, f) => '/qc/' + f,
    studioPromptAssistRepair: repair,
  };
  const mounted = render(<AiQcCard {...input} client={client} />);
  await screen.findByText('Lịch sử: 2 lượt');
  fireEvent.click(screen.getByRole('button', { name: 'Đánh dấu Loại' }));
  await waitFor(() => expect(decide).toHaveBeenCalledWith({ id: qcJob().id, verdict: 'Loại' }));
  expect(screen.getByText(/Đang lưu Loại/u)).toBeVisible();
  expect(screen.getByRole('button', { name: 'Đánh dấu Đạt' })).toBeDisabled();
  const submit = screen.getByRole('button', { name: 'Viết lại prompt từ lý do loại' });
  expect(submit).toBeDisabled();
  fireEvent.change(screen.getByLabelText('Lý do loại take'), { target: { value: ' Cửa tự mở ' } });
  expect(submit).toBeDisabled();
  saveVerdict();
  await waitFor(() => expect(submit).toBeEnabled());
  expect(screen.getByText(/Đã lưu quyết định Loại/u)).toBeVisible();
  fireEvent.click(submit);
  await waitFor(() =>
    expect(repair).toHaveBeenCalledWith({
      qcJobId: qcJob().id,
      findingIds: [],
      reason: 'Cửa tự mở',
    }),
  );
  expect(screen.getByText('Xem khung hình')).toBeInTheDocument();
  mounted.unmount();
  render(<AiQcCard {...input} client={client} />);
  expect(await screen.findByText(/Đã lưu quyết định Loại/u)).toBeVisible();
  expect(screen.getByRole('button', { name: 'Đánh dấu Loại' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  expect(screen.getByLabelText('Lý do loại take')).toBeVisible();
});
it('labels possible findings and includes them in the unsaved draft only when ticked', async () => {
  const record = view();
  record.job!.result!.findings = [
    {
      id: 'finding1',
      criterion: 'anatomy_hands',
      certainty: 'possible',
      severity: 'major',
      frameFile: 'f1.png',
      relatedFrames: [],
      timecode: '00:00.000',
      observed: 'Soft fingers',
      whyItMatters: 'Inspect original',
      suggestedFix: 'Keep fingers separated.',
    },
  ];
  const use = vi.fn();
  render(
    <AiQcCard
      {...input}
      onUse={use}
      client={{ studioAiQcRequest: async () => record, studioAiQcLatest: async () => record }}
    />,
  );
  await screen.findByText('AI nghi ngờ — kiểm tra khung hình');
  fireEvent.click(screen.getByRole('button', { name: 'Dùng prompt sửa' }));
  expect(use).toHaveBeenLastCalledWith('Tiểu Hoa walks along the beach.');
  fireEvent.click(screen.getByLabelText('Đưa mục này vào prompt sửa'));
  fireEvent.click(screen.getByRole('button', { name: 'Dùng prompt sửa' }));
  expect(use.mock.calls.at(-1)?.[0]).toContain('Keep fingers separated.');
});
it('recovers a running card, cancels and offers explicit retry after an error', async () => {
  const cancel = vi.fn(async () => ({
    ...view(),
    job: qcJob({ state: 'cancelled', message: 'Đã huỷ đánh giá' }),
  }));
  render(
    <AiQcCard
      {...input}
      client={{
        studioAiQcLatest: async () => ({ ...view(), job: qcJob({ state: 'running' }) }),
        studioAiQcRequest: async () => {
          throw new Error('offline');
        },
        studioAiQcCancel: cancel,
      }}
    />,
  );
  fireEvent.click(await screen.findByRole('button', { name: 'Huỷ' }));
  await screen.findByText('Đã huỷ đánh giá');
  fireEvent.click(screen.getByRole('button', { name: 'Đánh giá lại' }));
  await screen.findByRole('alert');
  expect(cancel).toHaveBeenCalledOnce();
});
it('queues a suggestion until its shot editor opens and never crosses shot identities', () => {
  const other = vi.fn(),
    use = vi.fn();
  const unsubscribe = subscribeShotPromptDraft('content', 'other', other);
  stageShotPromptDraft('content', 'shot', 'unsaved correction');
  expect(other).not.toHaveBeenCalled();
  const stop = subscribeShotPromptDraft('content', 'shot', use);
  expect(use).toHaveBeenCalledWith('unsaved correction');
  stop();
  unsubscribe();
  const twice = vi.fn();
  subscribeShotPromptDraft('content', 'shot', twice)();
  expect(twice).not.toHaveBeenCalled();
});
