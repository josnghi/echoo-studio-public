import type {
  StudioGenerationDraft,
  StudioGenerationDraftSaveInput,
} from '../../../packages/contracts/src/studio';
import { fireEvent, render, screen, waitFor, act } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { PromptAssistPanel } from './PromptAssistPanel';
import { stageShotPromptDraft } from './shot-prompt-draft';
import { PromptAssistSettings } from './PromptAssistSettings';
import { ProjectGallery, GenerationSurface, videoDefaultConfiguration } from './M06Studio';
import type { ComponentProps } from 'react';
import { JobResolution } from './StudioPrimitives';
import { I18nProvider } from './i18n';
import { StudioErrorProvider } from './StudioErrors';
import type { StudioBrowserClient } from '../../../packages/loopback-transport/src/browser-client';
import type {
  StudioProjectView,
  StudioGenerationResultView,
} from '../../../packages/contracts/src/studio';
import type {
  StudioPromptAssistJob,
  StudioPromptAssistClient,
  PromptShotContext,
} from '../../../packages/contracts/src/studio-prompt-assist';
import type { PromptPackageV1 } from '../../../packages/contracts/src/prompt-package';

afterEach(() => vi.useRealTimers());
const input = {
  projectId: 'p',
  contentId: 'c',
  shotId: 's',
  currentPrompt: 'Prompt cũ',
  attachedReferenceKeys: ['character:hoa'],
  target: {
    providerId: 'google_flow',
    model: 'Omni 1.2 Flash',
    targetKind: 'shot_video' as const,
    aspectRatio: '9:16',
    generationDuration: '8s',
  },
};
const job = (overrides: Partial<StudioPromptAssistJob> = {}): StudioPromptAssistJob => ({
  id: 'assist_' + 'a'.repeat(32),
  projectId: 'p',
  contentId: 'c',
  shotId: 's',
  state: 'running',
  startedAt: '2026-11-14T00:00:00Z',
  durationMs: 0,
  message: null,
  missingFiles: [],
  rawSupplierText: '',
  deterministic: null,
  assisted: null,
  ...overrides,
});
const assisted = {
  packageDigest: 'd'.repeat(64),
  renderedText: 'Tiểu Hoa quay lại nhìn máy',
} as PromptPackageV1;
it('loads and saves the AI paths through bound browser methods', async () => {
  const save = vi.fn(async (settings: { skillsFolder: string; agyPath: string }) => settings);
  render(
    <PromptAssistSettings
      client={{
        studioPromptAssistSettingsGet: async () => ({
          skillsFolder: 'D:\\Skills',
          agyPath: 'C:\\agy.exe',
        }),
        studioPromptAssistSettingsSet: save,
      }}
    />,
  );
  await waitFor(() => expect(screen.getByLabelText('Skills folder')).toHaveValue('D:\\Skills'));
  fireEvent.change(screen.getByLabelText('Skills folder'), { target: { value: 'D:\\NewSkills' } });
  fireEvent.click(screen.getByRole('button', { name: 'Lưu cài đặt AI' }));
  expect(await screen.findByRole('status')).toHaveTextContent('Đã lưu cài đặt AI');
  expect(save).toHaveBeenCalledWith({ skillsFolder: 'D:\\NewSkills', agyPath: 'C:\\agy.exe' });
});
it('opens a project on the first click of its card', () => {
  const open = vi.fn();
  render(
    <I18nProvider locale="vi">
      <StudioErrorProvider locale="vi">
        <ProjectGallery
          client={{} as StudioBrowserClient}
          projects={[
            {
              projectId: 'p',
              projectName: 'Tiểu Hoa',
              character: null,
              contentCount: 1,
              completedContentCount: 0,
            } as StudioProjectView,
          ]}
          capabilities={[]}
          onCreated={vi.fn()}
          onOpen={open}
        />
      </StudioErrorProvider>
    </I18nProvider>,
  );
  fireEvent.click(screen.getByRole('heading', { name: 'Tiểu Hoa' }));
  expect(open).toHaveBeenCalledExactlyOnceWith('p');
});
it('shows the actionable Chrome message for a preparing job', async () => {
  render(
    <I18nProvider locale="vi">
      <StudioErrorProvider locale="vi">
        <JobResolution
          generation={
            {
              jobId: 'job_test',
              providerId: 'fixture_browser',
              needsLiveBrowser: true,
              state: 'queued',
              terminal: false,
              candidates: [],
              failure: null,
            } as unknown as StudioGenerationResultView
          }
          client={
            {
              systemStatus: async () => ({ liveWorkerIssue: 'chrome_unavailable' }),
            } as StudioBrowserClient
          }
          onOpen={vi.fn()}
          onRefresh={async () => undefined}
        />
      </StudioErrorProvider>
    </I18nProvider>,
  );
  expect(await screen.findByText('Chrome của Echoo chưa mở — chạy start-echoo')).toBeVisible();
});
it('shows idle, running, result and applies only on the person’s click; methods retain this', async () => {
  vi.useFakeTimers();
  const onUse = vi.fn();
  const client: StudioPromptAssistClient & { marker: number } = {
    marker: 42,
    async studioPromptAssistRequest(sent) {
      expect(this.marker).toBe(42);
      expect(sent.preset).toBe('film');
      expect(sent.note).toBe('ánh chiều');
      return job();
    },
    async studioPromptAssistGet() {
      expect(this.marker).toBe(42);
      return job({ state: 'completed', assisted });
    },
  };
  render(<PromptAssistPanel client={client} input={input} onUse={onUse} />);
  fireEvent.click(screen.getByRole('button', { name: 'Viết prompt bằng AI' }));
  fireEvent.change(screen.getByLabelText('Ghi chú cho AI'), { target: { value: 'ánh chiều' } });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Viết' }));
  });
  expect(screen.getByText(/AI đang viết prompt…/u)).toBeVisible();
  expect(screen.getByRole('button', { name: 'Huỷ' })).toBeEnabled();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1000);
  });
  expect(screen.getByLabelText('Prompt hiện tại')).toHaveValue('Prompt cũ');
  expect(screen.getByLabelText('Prompt AI')).toHaveValue(assisted.renderedText);
  expect(onUse).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Dùng prompt này' }));
  expect(onUse).toHaveBeenCalledWith(
    assisted.renderedText,
    expect.objectContaining({
      kind: 'ai_assist',
      jobId: job().id,
      packageDigest: assisted.packageDigest,
    }),
  );
});
it('shows Vietnamese failure and missing-skills note and retries with the same choices', async () => {
  const request = vi.fn(async () =>
    job({
      state: 'failed',
      message: 'AI trả về không dùng được — thử Viết lại',
      missingFiles: ['references/veo.md'],
    }),
  );
  render(
    <PromptAssistPanel
      client={{ studioPromptAssistRequest: request }}
      input={input}
      onUse={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Viết prompt bằng AI' }));
  fireEvent.change(screen.getByLabelText('Bộ prompt'), { target: { value: 'product' } });
  fireEvent.click(screen.getByRole('button', { name: 'Viết' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('AI trả về không dùng được');
  expect(screen.getByText(/veo.md/u)).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Viết lại' }));
  await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
  expect(request.mock.calls[0]).toEqual(request.mock.calls[1]);
});
it('cancels a running job through the bound client method', async () => {
  const cancel = vi.fn(async () => job({ state: 'cancelled', message: 'Đã huỷ viết prompt' }));
  render(
    <PromptAssistPanel
      client={{ studioPromptAssistRequest: async () => job(), studioPromptAssistCancel: cancel }}
      input={input}
      onUse={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Viết prompt bằng AI' }));
  fireEvent.click(screen.getByRole('button', { name: 'Viết' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Huỷ' })).toBeEnabled());
  expect(screen.getByText('AI thường mất 3–4 phút')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Huỷ' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Đã huỷ');
  expect(cancel).toHaveBeenCalledWith({ id: job().id });
});

function generationProps(): ComponentProps<typeof GenerationSurface> {
  return {
    client: {
      studioGenerationDraftGet: async () => null,
      studioReferenceImageUrl: () => '/ref.png',
    },
    decisionClient: {},
    liveClient: {},
    project: { projectId: 'p', profileRevision: 1, providerLink: null },
    content: {
      id: 'c',
      defaultFormat: { kind: 'video', aspect: '9:16', resolution: '720p', duration: '8s' },
    },
    script: { id: 'script', revision: 1, referenceIds: [] },
    mediaType: 'video',
    prompt: 'Tiểu Hoa đi dạo',
    composePrompt: true,
    target: { kind: 'content_result', projectId: 'p', contentId: 'c', sceneOrder: 1 },
    references: [],
    assets: [],
    providers: [
      {
        contractVersion: 1,
        id: 'google_flow',
        displayName: 'Flow',
        kind: 'browser_rpa',
        supported: true,
        capabilities: [
          {
            mediaType: 'video',
            models: ['Omni 1.2 Flash'],
            aspectRatios: ['9:16'],
            durations: ['6s', '8s'],
            resolutions: ['720p'],
            batchCounts: [1],
            spendsMoney: true,
          },
        ],
        costModel: { kind: 'subscription_credit', unit: 'credit', billable: true },
        readiness: { state: 'unknown', reason: 'not_checked', checkedAt: null },
      },
    ],
    activeGeneration: {
      jobId: 'job_review',
      state: 'manual_review',
      terminal: true,
      candidates: [],
      failure: null,
    },
    onRefresh: async () => undefined,
  } as unknown as ComponentProps<typeof GenerationSurface>;
}

it.each(['Omni 1.2 Flash', 'Veo 3.1 - Lite'])(
  'prefers supported 720p for new video shots: %s',
  (model) => {
    const props = generationProps();
    const provider = props.providers[0]!;
    const capability = {
      ...provider.capabilities[0]!,
      models: [model],
      resolutions: ['360p', '720p'],
      aspectRatios: ['9:16', '16:9'],
    };
    const providers = [{ ...provider, capabilities: [capability] }];
    for (const aspect of ['9:16', '16:9']) {
      const content = {
        ...props.content,
        defaultFormat: { kind: 'video' as const, aspect, duration: '8s', resolution: '360p' },
      };
      expect(videoDefaultConfiguration(content, providers, 8).resolution).toBe('720p');
      expect(
        videoDefaultConfiguration(
          content,
          [{ ...provider, capabilities: [{ ...capability, resolutions: ['360p'] }] }],
          8,
        ).resolution,
      ).toBe('360p');
    }
    expect(capability.resolutions).toEqual(['360p', '720p']);
  },
);

it('preserves a saved 360p choice and displays the server-normalized prompt after Save', async () => {
  const props = generationProps();
  delete props.activeGeneration;
  const provider = props.providers[0]!;
  props.providers = [
    {
      ...provider,
      capabilities: [{ ...provider.capabilities[0]!, resolutions: ['360p', '720p'] }],
    },
  ];
  const configuration = {
    ...videoDefaultConfiguration(props.content, props.providers, 8),
    resolution: '360p',
  };
  const save = vi.fn(
    async (input: StudioGenerationDraftSaveInput): Promise<StudioGenerationDraft> => ({
      ...input,
      revision: input.expectedRevision + 1,
      createdAt: '2026-11-16T00:00:00Z',
      updatedAt: '2026-11-16T00:00:01Z',
      configuration: { ...input.configuration, promptOverride: 'Tiểu Hoa  đi dạo Yêu cầu: đẹp' },
    }),
  );
  props.client = {
    ...props.client,
    studioGenerationDraftGet: async () => ({
      contentId: 'c',
      sceneOrder: 1,
      targetKind: 'content_result',
      revision: 1,
      createdAt: '',
      updatedAt: '',
      configuration,
    }),
    studioGenerationDraftSave: save,
  };
  render(
    <I18nProvider locale="vi">
      <StudioErrorProvider locale="vi">
        <GenerationSurface {...props} />
      </StudioErrorProvider>
    </I18nProvider>,
  );
  await waitFor(() => expect(screen.getByDisplayValue('360p')).toBeInTheDocument());
  const prompt = screen.getByLabelText('Nội dung gửi cho nhà cung cấp');
  fireEvent.change(prompt, { target: { value: 'Tiểu Hoa  đi dạo\nYêu cầu: đẹp' } });
  fireEvent.click(screen.getByRole('button', { name: 'Lưu cấu hình cảnh' }));
  await waitFor(() => expect(prompt).toHaveValue('Tiểu Hoa  đi dạo Yêu cầu: đẹp'));
  expect(save).toHaveBeenCalledOnce();
  expect(screen.getByDisplayValue('360p')).toBeInTheDocument();
});

it('keeps a manual-review shot unlocked after closing and reopening its panel', async () => {
  const storageKey = 'echoo.review-unlock:p:c:1:content_result:';
  localStorage.removeItem(storageKey);
  const props = generationProps();
  const surface = (
    <I18nProvider locale="vi">
      <StudioErrorProvider locale="vi">
        <GenerationSurface {...props} />
      </StudioErrorProvider>
    </I18nProvider>
  );
  const first = render(surface);
  fireEvent.click(await screen.findByRole('button', { name: 'Mở khóa để tạo lại' }));
  fireEvent.click(screen.getByRole('button', { name: 'Mở khóa' }));
  expect(localStorage.getItem(storageKey)).toBe('job_review');
  first.unmount();
  render(surface);
  await waitFor(() =>
    expect(screen.queryByRole('button', { name: 'Mở khóa để tạo lại' })).not.toBeInTheDocument(),
  );
  localStorage.removeItem(storageKey);
});

it('adopts AI as an editable unsaved draft and discards it with the changed model duration', async () => {
  const base = generationProps();
  delete base.activeGeneration;
  const props = {
    ...base,
    discardable: true,
    client: {
      ...base.client,
      studioPromptAssistRequest: async () => job({ state: 'completed', assisted }),
    },
  };
  render(
    <I18nProvider locale="vi">
      <StudioErrorProvider locale="vi">
        <GenerationSurface {...props} />
      </StudioErrorProvider>
    </I18nProvider>,
  );
  await waitFor(() =>
    expect(screen.getByLabelText('Nội dung gửi cho nhà cung cấp')).toHaveValue('Tiểu Hoa đi dạo'),
  );
  fireEvent.change(screen.getByRole('combobox', { name: 'Thời lượng' }), {
    target: { value: '6s' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Viết prompt bằng AI' }));
  fireEvent.click(screen.getByRole('button', { name: 'Viết' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Dùng prompt này' }));
  expect(screen.getByLabelText('Nội dung gửi cho nhà cung cấp')).toHaveValue(assisted.renderedText);
  expect(screen.getByLabelText('Nội dung gửi cho nhà cung cấp')).not.toHaveAttribute('readonly');
  fireEvent.click(screen.getByRole('button', { name: 'Bỏ thay đổi' }));
  expect(screen.getByLabelText('Nội dung gửi cho nhà cung cấp')).toHaveValue('Tiểu Hoa đi dạo');
  expect(screen.queryByText(/Shot, thời lượng hoặc tư liệu đã thay đổi/u)).not.toBeInTheDocument();
});

it('restores an existing running job after remount, then gets its result without writing again', async () => {
  vi.useFakeTimers();
  const request = vi.fn();
  const recovered = job({ input: { ...input, preset: 'product', note: 'giữ sản phẩm' } });
  const client: StudioPromptAssistClient = {
    studioPromptAssistLatest: vi.fn(async () => recovered),
    studioPromptAssistRequest: request,
    studioPromptAssistGet: async () => job({ ...recovered, state: 'completed', assisted }),
  };
  render(<PromptAssistPanel client={client} input={input} onUse={vi.fn()} />);
  await act(async () => {
    await Promise.resolve();
  });
  expect(screen.getByLabelText('Bộ prompt')).toHaveValue('product');
  expect(screen.getByLabelText('Ghi chú cho AI')).toHaveValue('giữ sản phẩm');
  expect(screen.getByText(/Đã chờ/u)).toBeVisible();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1000);
  });
  expect(screen.getByLabelText('Prompt AI')).toHaveValue(assisted.renderedText);
  expect(request).not.toHaveBeenCalled();
});
it('restores a completed result but disables adoption when the shot facts have changed', async () => {
  const write = vi.fn();
  render(
    <PromptAssistPanel
      client={{
        studioPromptAssistLatest: async () =>
          job({ state: 'completed', assisted, input: { ...input, preset: 'film', note: '' } }),
        studioPromptAssistRequest: write,
      }}
      input={{ ...input, currentPrompt: 'Mô tả đã đổi' }}
      onUse={vi.fn()}
    />,
  );
  expect(await screen.findByLabelText('Prompt AI')).toHaveValue(assisted.renderedText);
  expect(screen.getByRole('button', { name: 'Dùng prompt này' })).toBeDisabled();
  expect(write).not.toHaveBeenCalled();
});

it('keeps AI lineage when edited and saved, restores it with the draft, and clears it on reset', async () => {
  let stored: StudioGenerationDraft | null = null;
  const base = generationProps();
  delete base.activeGeneration;
  const save = vi.fn(async (input: StudioGenerationDraftSaveInput) => {
    stored = {
      ...input,
      configuration: structuredClone(input.configuration),
      revision: input.expectedRevision + 1,
      createdAt: '2026-11-15T00:00:00Z',
      updatedAt: '2026-11-15T00:00:00Z',
    };
    return stored;
  });
  const props = {
    ...base,
    discardable: true,
    client: {
      ...base.client,
      studioGenerationDraftGet: async () => stored,
      studioGenerationDraftSave: save,
      studioPromptAssistRequest: async () => job({ state: 'completed', assisted }),
    },
  };
  const surface = (
    <I18nProvider locale="vi">
      <StudioErrorProvider locale="vi">
        <GenerationSurface {...props} />
      </StudioErrorProvider>
    </I18nProvider>
  );
  const view = render(surface);
  await waitFor(() =>
    expect(screen.getByLabelText('Nội dung gửi cho nhà cung cấp')).toHaveValue('Tiểu Hoa đi dạo'),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Viết prompt bằng AI' }));
  fireEvent.click(screen.getByRole('button', { name: 'Viết' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Dùng prompt này' }));
  fireEvent.change(screen.getByLabelText('Nội dung gửi cho nhà cung cấp'), {
    target: { value: 'Prompt AI đã chỉnh tay' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Lưu cấu hình cảnh' }));
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  expect(save.mock.calls[0]![0].configuration).toMatchObject({
    promptOverride: 'Prompt AI đã chỉnh tay',
    promptSource: {
      kind: 'ai_assist',
      jobId: job().id,
      packageDigest: assisted.packageDigest,
      edited: true,
    },
  });
  view.unmount();
  render(surface);
  await waitFor(() =>
    expect(screen.getByLabelText('Nội dung gửi cho nhà cung cấp')).toHaveValue(
      'Prompt AI đã chỉnh tay',
    ),
  );
  expect(screen.getByText(/Prompt từ AI/u)).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Quay lại bản Echoo ghép' }));
  fireEvent.click(screen.getByRole('button', { name: 'Lưu cấu hình cảnh' }));
  await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
  expect(save.mock.calls[1]![0].configuration.promptSource).toBeUndefined();
});

it.each(['edited-dialogue', 'changed-during-request'] as const)(
  'does not adopt an outdated fixed-facts revision when the visible prompt is unchanged: %s',
  async (mode) => {
    const original = {
      ...input,
      sourceRevision: { scriptRevision: 2, shotContentRevision: 2 },
      preset: 'film' as const,
      note: '',
    };
    const current =
      mode === 'edited-dialogue'
        ? { ...input, sourceRevision: { scriptRevision: 2, shotContentRevision: 3 } }
        : original;
    const context = {
      source: {
        sceneOrder: 1,
        scriptRevision: 2,
        shotRevision: mode === 'changed-during-request' ? 3 : 2,
      },
    } as PromptShotContext;
    render(
      <PromptAssistPanel
        client={{
          studioPromptAssistLatest: async () =>
            job({ state: 'completed', assisted, input: original, context }),
        }}
        input={current}
        onUse={vi.fn()}
      />,
    );
    expect(await screen.findByLabelText('Prompt AI')).toHaveValue(assisted.renderedText);
    expect(screen.getByRole('button', { name: 'Dùng prompt này' })).toBeDisabled();
  },
);

// Phase B: QC uses the same editable, explicitly saved draft path as prompt assist.
it('adopts a QC correction into the real shot editor without saving until Lưu', async () => {
  const base = generationProps();
  delete base.activeGeneration;
  const save = vi.fn(async (input: StudioGenerationDraftSaveInput) => ({
    ...input,
    revision: input.expectedRevision + 1,
    createdAt: '2026-11-15T00:00:00Z',
    updatedAt: '2026-11-15T00:00:00Z',
  }));
  const props = {
    ...base,
    discardable: true,
    client: { ...base.client, studioGenerationDraftSave: save },
  };
  render(
    <I18nProvider locale="vi">
      <StudioErrorProvider locale="vi">
        <GenerationSurface {...props} />
      </StudioErrorProvider>
    </I18nProvider>,
  );
  await waitFor(() =>
    expect(screen.getByLabelText('Nội dung gửi cho nhà cung cấp')).toHaveValue('Tiểu Hoa đi dạo'),
  );
  act(() =>
    stageShotPromptDraft('c', 'implicit:1', 'Tiểu Hoa walks with clearly separated fingers.'),
  );
  await waitFor(() =>
    expect(screen.getByLabelText('Nội dung gửi cho nhà cung cấp')).toHaveValue(
      'Tiểu Hoa walks with clearly separated fingers.',
    ),
  );
  expect(save).not.toHaveBeenCalled();
  expect(screen.getByLabelText('Nội dung gửi cho nhà cung cấp')).not.toHaveAttribute('readonly');
  fireEvent.click(screen.getByRole('button', { name: 'Lưu cấu hình cảnh' }));
  await waitFor(() => expect(save).toHaveBeenCalledOnce());
});
