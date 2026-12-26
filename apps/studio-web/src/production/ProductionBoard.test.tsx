import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { ProductionBoard } from './ProductionBoard';
import type { SceneGenerationPlan } from '../../../../packages/contracts/src/studio-generation-plan';
import type { StudioBrowserClient } from '../../../../packages/loopback-transport/src/browser-client/index';
import type { ProductionWorkspaceBoard } from '../../../../packages/contracts/src/production-board';

const board: ProductionWorkspaceBoard = {
  run: {
    id: 'run',
    projectId: 'project',
    contentId: 'content',
    preset: 'film',
    creditCeiling: 80,
    approvalValidityHours: 24,
    evaluationMode: 'normal',
    state: 'awaiting_review',
    revision: 7,
  },
  items: [
    {
      id: 'item',
      runId: 'run',
      shotId: 'shot',
      ordinal: 1,
      state: 'awaiting_verdict',
      scriptRevision: 1,
      shotContentRevision: 1,
      promptDraftRevision: 1,
      acceptedTakeId: null,
      revision: 3,
    },
  ],
  jobs: [],
  scriptRevision: 1,
  decisions: [],
  approvals: [],
  draft: null,
  cutProposals: [],
  pauseFailure: null,
  cutUndoCommand: null,
  credits: { reserved: 0, consumed: 24, headroom: 56, evidence: [] },
  shots: [
    {
      itemId: 'item',
      shotOrder: 1,
      sceneOrder: 1,
      description: 'Mở cửa',
      durationSeconds: 6,
      takeId: 'take',
    },
  ],
  report: {
    runId: 'run',
    stageTimes: [],
    creditByClass: [],
    quality: [],
    verdicts: [],
    repairs: [],
    omissions: [],
    decisions: [],
  },
};

it('releases the apply controls when the grouped cut request returns during a slow board read', async () => {
  const editing: ProductionWorkspaceBoard = {
    ...board,
    run: { ...board.run, state: 'awaiting_edit_apply' },
    items: [{ ...board.items[0]!, state: 'selected', acceptedTakeId: 'take' }],
    draft: {
      commandId: 'draft',
      title: 'Nháp sản xuất 1',
      assemblyId: 'film',
      timelineId: 'film-line',
      timelineRevision: 2,
    },
    cutProposals: [
      {
        itemId: 'item',
        workflowRunId: 'cut',
        state: 'completed',
        filmRevision: 2,
        applicable: true,
        proposal: {
          takeId: 'take',
          inSec: 1,
          outSec: 4,
          confidence: 'medium',
          reasons: ['Gọn hơn'],
          risks: [],
        },
      },
    ],
  };
  let reads = 0;
  let resolveMutation: (value: unknown) => void = () => {};
  const mutation = new Promise((resolve) => {
    resolveMutation = resolve;
  });
  const request = vi.fn((operation: string) => {
    if (operation !== 'production/board') return mutation;
    return ++reads === 1 ? Promise.resolve(editing) : new Promise(() => {});
  });
  render(
    <ProductionBoard
      client={{ productionAction: request }}
      contentId="content"
      title="Cảnh cửa"
      onFilm={vi.fn()}
    />,
  );
  fireEvent.click(await screen.findByRole('checkbox', { name: 'Chọn đề xuất Shot 1' }));
  fireEvent.click(screen.getByRole('button', { name: 'Áp dụng đề xuất đã chọn' }));
  expect(screen.getByRole('button', { name: 'Duyệt bản dựng hiện tại' })).toBeDisabled();
  await act(async () => resolveMutation({ ...editing.run, revision: editing.run.revision + 1 }));
  expect(reads).toBe(2);
  expect(screen.getByRole('button', { name: 'Duyệt bản dựng hiện tại' })).toBeEnabled();
});

it('refreshes after a stale mutation and leaves the retry to the operator', async () => {
  let reads = 0;
  const action = vi.fn(async (operation: string) => {
    if (operation !== 'production/board') throw { code: 'PRODUCTION_STALE_REVISION' };
    reads++;
    return { ...board, run: { ...board.run, revision: reads === 1 ? 7 : 8 } };
  });
  render(
    <ProductionBoard
      client={{ productionAction: action }}
      contentId="content"
      title="Cảnh cửa"
      onFilm={vi.fn()}
    />,
  );
  const pause = await screen.findByRole('button', { name: 'Tạm dừng' });
  fireEvent.click(pause);
  expect(await screen.findByText('Board đã cập nhật — bấm lại')).toBeVisible();
  expect(action.mock.calls.filter(([operation]) => operation === 'production/pause')).toHaveLength(
    1,
  );
  fireEvent.click(pause);
  await waitFor(() =>
    expect(action).toHaveBeenCalledWith('production/pause', { runId: 'run', expectedRevision: 8 }),
  );
});

it('polls in preproduction while QC is queued and renders frame and runtime evidence', async () => {
  const qualityPending = {
    ...board,
    run: { ...board.run, state: 'preproduction' as const },
    qualityPending: ['item'],
  };
  const quality = [
    {
      itemId: 'item',
      takeId: 'take',
      kind: 'ai_qc_quick' as const,
      workflowRunId: 'new-qc',
      verdict: 'defect_possible' as const,
      finding: 'Cánh cửa rung',
      latencyMs: 1300,
      frames: [{ file: 'f1.jpg', timecode: '00:00.000' }],
      findingFrame: { file: 'f1.jpg', timecode: '00:00.000' },
    },
  ];
  const action = vi
    .fn()
    .mockResolvedValueOnce(qualityPending)
    .mockResolvedValue({ ...qualityPending, qualityPending: [], quality });
  vi.useFakeTimers();
  try {
    render(
      <ProductionBoard
        client={{ productionAction: action }}
        contentId="content"
        title="Cảnh cửa"
        onFilm={vi.fn()}
      />,
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByText('Đang chạy QC (agy)…')).toBeInTheDocument();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4_000);
    });
    expect(screen.getByText('Cánh cửa rung')).toBeInTheDocument();
    expect(screen.getByText('Frame f1.jpg · 00:00.000')).toBeInTheDocument();
    expect(screen.getByText('Thời gian 1.3 giây')).toBeInTheDocument();
  } finally {
    vi.useRealTimers();
  }
});

it('shows the newest QC first and hides earlier failures until expanded', async () => {
  const action = vi.fn(async () => ({
    ...board,
    quality: [
      {
        itemId: 'item',
        takeId: 'take',
        kind: 'ai_qc_quick',
        workflowRunId: 'failed-qc',
        failure: 'WORKFLOW_AI_QC_PARSE_FAILED',
      },
      {
        itemId: 'item',
        takeId: 'take',
        kind: 'ai_qc_quick',
        workflowRunId: 'older-qc',
        verdict: 'consistent',
      },
      {
        itemId: 'item',
        takeId: 'take',
        kind: 'ai_qc_deep',
        workflowRunId: 'new-qc',
        verdict: 'defect_clear',
      },
    ],
  }));
  render(
    <ProductionBoard
      client={{ productionAction: action }}
      contentId="content"
      title="Cảnh cửa"
      onFilm={vi.fn()}
    />,
  );
  const latest = await screen.findByText('Deep · Có lỗi rõ');
  expect(
    latest.compareDocumentPosition(screen.getByText('Quick · Nhất quán')) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  const history = screen.getByText('Lịch sử QC (1)');
  const failure = screen.getByText(/QC lỗi \(agy\) — Không đọc được/u);
  expect(failure).not.toBeVisible();
  fireEvent.click(history);
  expect(failure).toBeVisible();
});

it('marks a used take, ranks the own shot first and sends retry from a failed advisory', async () => {
  const planning: ProductionWorkspaceBoard = {
    ...board,
    run: { ...board.run, state: 'preproduction' },
    items: [
      { ...board.items[0]!, state: 'planned' },
      {
        ...board.items[0]!,
        id: 'item2',
        shotId: 'shot2',
        ordinal: 2,
        state: 'accepted',
        acceptedTakeId: 'other',
      },
    ],
    shots: [
      { ...board.shots[0]!, shotId: 'shot', takeId: null },
      { ...board.shots[0]!, itemId: 'item2', shotId: 'shot2', takeId: 'other' },
    ],
    quality: [
      {
        itemId: 'item2',
        takeId: 'other',
        workflowRunId: 'failed-qc',
        kind: 'ai_qc_quick',
        failure: 'WORKFLOW_AI_QC_PARSE_FAILED',
      },
    ],
    availableTakes: [
      {
        id: 'other',
        sha256: 'b'.repeat(64),
        label: 'Take shot 2',
        shotId: 'shot2',
        durationMs: 8000,
        durationEstimated: true,
      },
      {
        id: 'own',
        sha256: 'a'.repeat(64),
        label: 'Take shot 1',
        shotId: 'shot',
        durationMs: 6500,
        hasPreview: true,
      },
    ],
  };
  const action = vi.fn(async () => planning);
  const mediaPreviewStrip = vi.fn(async () => ({
    status: 'ready',
    tileWidth: 120,
    tileHeight: 120,
    tiles: [{ frameIndex: 0, pts: '0' }],
    imagePath: '/__echoo/ui/preview-strips/own.jpg',
  }));
  render(
    <ProductionBoard
      client={{ productionAction: action }}
      previewClient={{ mediaPreviewStrip } as unknown as StudioBrowserClient}
      contentId="content"
      title="Cảnh cửa"
      onFilm={vi.fn()}
    />,
  );
  const picker = (await screen.findByRole('combobox', {
    name: 'Take có sẵn cho Shot 1',
  })) as HTMLSelectElement;
  expect(Array.from(picker.options, ({ text }) => text)).toEqual([
    'Chọn take',
    'Take shot 1 · 6,5 giây',
    'Take shot 2 · ≈8 giây · Đã gắn cho shot khác',
  ]);
  expect(mediaPreviewStrip).not.toHaveBeenCalled();
  fireEvent.change(picker, { target: { value: 'own' } });
  expect(await screen.findByRole('img', { name: 'Hình gần điểm vào (xấp xỉ)' })).toBeVisible();
  expect(mediaPreviewStrip).toHaveBeenCalledWith('own');
  expect(screen.getByText(/QC lỗi \(agy\) — Không đọc được/u)).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Chạy lại QC' }));
  await waitFor(() =>
    expect(action).toHaveBeenCalledWith('production/record-decision', {
      kind: 'retry_qc',
      runId: 'run',
      expectedRevision: 7,
      itemId: 'item2',
      workflowRunId: 'failed-qc',
    }),
  );
});

it('requires a reason before recording a Shot verdict against the current run revision', async () => {
  const action = vi.fn(async () => board);
  render(
    <ProductionBoard
      client={{ productionAction: action }}
      contentId="content"
      title="Cảnh cửa"
      onFilm={vi.fn()}
    />,
  );
  await screen.findByText('Credit trừ thực tế chưa xác định.');
  fireEvent.click(screen.getByRole('button', { name: 'Loại' }));
  const confirm = screen.getByRole('button', { name: 'Ghi quyết định' });
  expect(confirm).toBeDisabled();
  expect(action).toHaveBeenCalledExactlyOnceWith('production/board', { contentId: 'content' });
  fireEvent.change(screen.getByRole('textbox', { name: 'Lý do' }), {
    target: { value: 'Cửa giật' },
  });
  fireEvent.click(confirm);
  await waitFor(() =>
    expect(action).toHaveBeenCalledWith('production/record-decision', {
      runId: 'run',
      expectedRevision: 7,
      itemId: 'item',
      takeId: 'take',
      kind: 'verdict_ref',
      verdict: 'Loại',
      reason: 'Cửa giật',
    }),
  );
});

it('offers the pinned script in draft and keeps Brief optional', async () => {
  const pinned: ProductionWorkspaceBoard = {
    ...board,
    run: { ...board.run, state: 'draft' },
    canUseExistingScript: true,
  };
  const action = vi.fn(async () => pinned);
  render(
    <ProductionBoard
      client={{ productionAction: action }}
      contentId="content"
      title="Cảnh cửa"
      onFilm={vi.fn()}
    />,
  );
  const button = await screen.findByRole('button', { name: 'Dùng kịch bản hiện có' });
  expect(screen.getByRole('textbox', { name: 'Brief' })).toBeInTheDocument();
  fireEvent.click(button);
  await waitFor(() =>
    expect(action).toHaveBeenCalledWith('production/record-decision', {
      runId: 'run',
      expectedRevision: 7,
      kind: 'plan_approved',
      reason: 'Dùng kịch bản hiện có',
    }),
  );
});

it('prefills the profile quote and only sends a valid production estimate on save', async () => {
  const prepared: ProductionWorkspaceBoard = {
    ...board,
    run: { ...board.run, state: 'preproduction' },
    items: [{ ...board.items[0]!, state: 'planned' }],
    promptBatch: { id: 'draft-batch', shots: [{ itemId: 'item', text: 'Shot prompt' }] },
  };
  const action = vi.fn(async () => prepared);
  render(
    <ProductionBoard
      client={{ productionAction: action }}
      contentId="content"
      title="Cảnh cửa"
      onFilm={vi.fn()}
      planning={{
        defaults: () => ({
          providerId: 'google_flow',
          model: 'Omni 1.2 Flash',
          aspect: '9:16',
          duration: '8s',
          resolution: '720p',
          videoMode: 'Ingredients',
          batchCount: 1,
          budget: 100,
          promptOverride: null,
          pickedReferenceKeys: [],
          detachedKeys: [],
        }),
        getDraft: async () => null,
        plan: () =>
          ({ confirmationReferences: [], pickable: [] }) as unknown as SceneGenerationPlan,
        preflight: async () => true,
        models: ['Omni 1.2 Flash'],
      }}
    />,
  );
  const quote = await screen.findByRole('spinbutton', { name: 'Quote dự kiến Shot 1' });
  expect(quote).toHaveValue(24);
  expect(screen.getByText(/Nguồn Profile Flow.*24 credit/u)).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Dùng tất cả' }));
  const save = screen.getByRole('button', { name: 'Lưu tất cả' });
  for (const value of ['', '0', '23', '81']) {
    fireEvent.change(quote, { target: { value } });
    expect(save).toBeDisabled();
  }
  fireEvent.change(quote, { target: { value: '25' } });
  expect(save).toBeEnabled();
  fireEvent.click(save);
  await waitFor(() =>
    expect(action).toHaveBeenCalledWith(
      'production/record-decision',
      expect.objectContaining({
        kind: 'save_prompt_batch',
        drafts: [
          expect.objectContaining({ configuration: expect.objectContaining({ budget: 25 }) }),
        ],
      }),
    ),
  );
});

it('shows elapsed Brief time, cancels that job, and reads its persisted result', async () => {
  const planning: ProductionWorkspaceBoard = { ...board, run: { ...board.run, state: 'planning' } };
  let rejectDraft!: (failure: unknown) => void;
  const draft = new Promise<unknown>((_, reject) => {
    rejectDraft = reject;
  });
  let view = planning;
  const action = vi.fn(async (operation: string, input: unknown) => {
    if (operation === 'production/board') return view;
    const { kind } = input as { kind: string };
    if (kind === 'draft_brief') return draft;
    view = {
      ...planning,
      briefJob: { status: 'cancelled', code: 'PRODUCTION_SCRIPT_CANCELLED', importerError: null },
    };
    rejectDraft({ code: 'PRODUCTION_SCRIPT_CANCELLED' });
    return { cancelled: true };
  });
  render(
    <ProductionBoard
      client={{ productionAction: action }}
      contentId="content"
      title="Cảnh cửa"
      onFilm={vi.fn()}
    />,
  );
  fireEvent.change(await screen.findByRole('textbox', { name: 'Brief' }), {
    target: { value: 'Mở cửa' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Soạn bản nháp kịch bản' }));
  expect(screen.getByRole('status')).toHaveTextContent('Đang soạn kịch bản…');
  expect(screen.getByText('0:00')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: /^Huỷ$/u }));
  const [, submitted] = action.mock.calls.find(
    ([, input]) => (input as { kind?: string }).kind === 'draft_brief',
  )!;
  expect(action).toHaveBeenCalledWith('production/record-decision', {
    kind: 'cancel_brief',
    runId: 'run',
    jobId: (submitted as { jobId: string }).jobId,
  });
  expect(await screen.findByText('Đã huỷ soạn kịch bản.')).toBeVisible();
  expect(screen.queryByRole('button', { name: /^Huỷ$/u })).not.toBeInTheDocument();
});

it('shows the first importer error for a failed Brief after opening the board', async () => {
  const failed: ProductionWorkspaceBoard = {
    ...board,
    run: { ...board.run, state: 'planning' },
    briefJob: {
      status: 'failed',
      code: 'PRODUCTION_SCRIPT_SCHEMA_INVALID',
      importerError: 'JSON không hợp lệ tại content.title.',
    },
  };
  render(
    <ProductionBoard
      client={{ productionAction: async () => failed }}
      contentId="content"
      title="Cảnh cửa"
      onFilm={vi.fn()}
    />,
  );
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'JSON không hợp lệ tại content.title.',
  );
});

it('restores a Script v2 preview on a refreshed board without requesting another Brief', async () => {
  const review: ProductionWorkspaceBoard = {
    ...board,
    run: { ...board.run, state: 'plan_review' },
    briefPreview: {
      briefRevision: 3,
      scriptRevision: 1,
      scriptDigest: 'a'.repeat(64),
      preview: { title: 'Bản nháp mới', summary: 'Mở cửa', scenes: [] },
    },
  };
  const action = vi.fn(async () => review);
  const refreshHeader = vi.fn(async () => {});
  render(
    <ProductionBoard
      client={{ productionAction: action }}
      contentId="content"
      title="Cảnh cửa"
      onFilm={vi.fn()}
      onScriptSaved={refreshHeader}
    />,
  );
  expect(await screen.findByText('Bản nháp mới')).toBeVisible();
  const approve = screen.getByRole('button', { name: 'Duyệt và thêm vào kịch bản' });
  expect(approve).toBeEnabled();
  expect(action).toHaveBeenCalledExactlyOnceWith('production/board', { contentId: 'content' });
  fireEvent.click(approve);
  await waitFor(() => expect(refreshHeader).toHaveBeenCalledTimes(1));
});

it('shows finishing for the Film revision and opens that draft without a production mutation', async () => {
  const finishing: ProductionWorkspaceBoard = {
    ...board,
    run: { ...board.run, state: 'finishing' },
    draft: {
      commandId: 'draft',
      assemblyId: 'film',
      timelineId: 'timeline',
      timelineRevision: 8,
      title: 'Phim',
    },
    finishing: { timelineRevision: 8, audioPlanApplied: true, subtitleState: 'needs_reconform' },
  };
  const action = vi.fn(async () => finishing),
    open = vi.fn();
  render(
    <ProductionBoard
      client={{ productionAction: action }}
      contentId="content"
      title="Phim"
      onFilm={open}
    />,
  );
  expect(await screen.findByText('Đã áp dụng kế hoạch âm thanh · Film r8')).toBeInTheDocument();
  expect(screen.getByText('Phụ đề cần khớp lại')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Mở Hoàn thiện Phim' }));
  expect(open).toHaveBeenCalledWith('film');
  expect(screen.getByRole('button', { name: 'Chuyển sang duyệt cuối' })).toBeEnabled();
  expect(action).toHaveBeenCalledExactlyOnceWith('production/board', { contentId: 'content' });
});
