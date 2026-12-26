import type { ComponentProps } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { OMNI_1_2_DURATION_RANGE } from '../../../packages/contracts/src/studio';
import {
  GenerationSurface,
  defaultDraftConfiguration,
  videoDefaultConfiguration,
  defaultSlotConfiguration,
  planSceneGeneration,
  type SceneGenerationInputs,
  draftOnlyRemovesReferences,
} from './M06Studio';
import { defaultDirectorPreviewTarget } from './DirectorPreview';
import { I18nProvider } from './i18n';
import { StudioErrorProvider } from './StudioErrors';

type Props = ComponentProps<typeof GenerationSurface>;
const providers: Props['providers'] = [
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
        resolutions: ['360p'],
        durations: [],
        durationRange: OMNI_1_2_DURATION_RANGE,
        batchCounts: [1],
        spendsMoney: true,
        referenceInputs: [],
        referenceMediaInputs: [],
      },
      {
        mediaType: 'video',
        models: ['Veo 3.1 - Lite'],
        aspectRatios: ['9:16'],
        resolutions: ['720p'],
        durations: ['4s', '6s', '8s'],
        batchCounts: [1],
        spendsMoney: true,
        referenceInputs: ['local_managed_asset'],
        referenceMediaInputs: [{ mediaType: 'image', role: 'reference', maxCount: 3 }],
      },
    ],
    costModel: { kind: 'subscription_credit', unit: 'credit', billable: true },
    readiness: { state: 'unknown', reason: 'not_checked', checkedAt: null },
  },
];
const content = {
  id: 'content',
  defaultFormat: { kind: 'video', aspect: '9:16', resolution: '360p', duration: '8s' },
} as Props['content'];
const configuration = {
  providerId: 'google_flow',
  model: 'Omni 1.2 Flash',
  aspect: '9:16',
  resolution: '360p',
  duration: '8s',
  videoMode: 'Frames' as const,
  batchCount: 1,
  budget: 30,
  promptOverride: null,
  pickedReferenceKeys: [],
  detachedKeys: [],
};
const reference: Props['references'][number] = {
  contractVersion: 1,
  id: 'ref',
  revision: 1,
  projectId: 'project',
  profileId: 'profile',
  label: 'Character',
  kind: 'character',
  assetSha256: 'a'.repeat(64),
  mimeType: 'image/png',
  sizeBytes: 8,
  orchestratorVisibility: 'metadata_only',
  notes: '',
  archived: false,
  createdAt: '2026-11-07T00:00:00Z',
  updatedAt: '2026-11-07T00:00:00Z',
};
// The KI-340 copy approved at checkpoint D (9c506bd); the block itself is asserted unchanged below.
const referenceNote =
  'Omni 1.2 hiện chưa được phép dùng tư liệu trong Echoo. Tạm thời hãy chọn Veo 3.1 - Lite hoặc bỏ tư liệu đính kèm.';
const styleReference = { ...reference, id: 'ref2', label: 'Style' };
const trimConfiguration = {
  ...configuration,
  model: 'Veo 3.1 - Lite',
  resolution: '720p',
  videoMode: 'Ingredients' as const,
  referenceSlots: [
    { role: 'character' as const, key: 'ref' },
    { role: 'style' as const, key: 'ref2' },
  ],
};
function trimInputs(): SceneGenerationInputs {
  return {
    client: { studioReferenceImageUrl: () => '' } as unknown as SceneGenerationInputs['client'],
    mediaType: 'video',
    prompt: 'A character',
    composePrompt: false,
    scriptReferenceIds: [],
    references: [reference, styleReference],
    assets: [],
    additionalReferenceIds: ['ref', 'ref2'],
    requirements: [],
    libraryItems: [],
    characterTraits: [],
    providers,
    storyboardFrameLabel: 'Frame',
  };
}
function surface(
  savedModel?: string,
  pendingDraft?: Promise<unknown>,
  overrides: Partial<Props> = {},
  seedConfiguration = true,
  locale: 'vi' | 'en' = 'vi',
) {
  const saved = savedModel
    ? {
        configuration: { ...configuration, model: savedModel, videoMode: undefined },
        revision: 1,
        updatedAt: '2026-11-07T00:00:00Z',
      }
    : null;
  const save = vi.fn(async (input: { configuration: typeof configuration }) => ({
    configuration: input.configuration,
    revision: 2,
    updatedAt: '2026-11-07T00:00:01Z',
  }));
  const client = {
    studioGenerationDraftGet: vi.fn(async () => pendingDraft ?? saved),
    studioGenerationDraftSave: save,
    studioGenerationPreflight: vi.fn<(_input: unknown) => Promise<unknown>>(async () => ({
      contractVersion: 1,
      canSubmit: true,
      refusalReason: null,
      quote: { state: 'not_requested', reason: 'none' },
      authorizedBudget: { amount: 30, unit: 'credit' },
    })),
    studioReferenceImageUrl: () => '',
    assetContentUrl: () => '',
    approvalsPrepare: vi.fn(),
  };
  const props: Props = {
    client: client as unknown as Props['client'],
    decisionClient: {} as Props['decisionClient'],
    liveClient: {} as Props['liveClient'],
    project: { projectId: 'project', profileRevision: 1, providerLink: null } as Props['project'],
    content,
    script: { id: 'script', revision: 1, referenceIds: [] } as unknown as Props['script'],
    mediaType: 'video',
    prompt: 'An orange cube',
    target: { kind: 'content_result', projectId: 'project', contentId: 'content', sceneOrder: 1 },
    references: [],
    assets: [],
    providers,
    ...(seedConfiguration ? { defaultConfiguration: configuration } : {}),
    onRefresh: vi.fn(async () => undefined),
    saveLabel: 'Save draft',
    reviewLabel: 'Review draft',
    ...overrides,
  };
  const view = (value: Props) => (
    <I18nProvider locale={locale}>
      <StudioErrorProvider locale={locale}>
        <GenerationSurface {...value} />
      </StudioErrorProvider>
    </I18nProvider>
  );
  const rendered = render(view(props));
  return {
    client,
    save,
    props,
    rerender: (next: Partial<Props>) => rendered.rerender(view({ ...props, ...next })),
  };
}
describe('Omni 1.2 create surface', () => {
  it('persists an exact reference trim before preflight and never saves just for detaching', async () => {
    const { client, save } = surface(
      undefined,
      Promise.resolve({
        configuration: trimConfiguration,
        revision: 1,
        updatedAt: '2026-11-07T00:00:00Z',
      }),
      {
        references: [reference, styleReference],
        additionalReferenceIds: ['ref', 'ref2'],
        discardable: true,
      },
    );
    await waitFor(() => expect(screen.getByLabelText('Mô hình')).toHaveValue('Veo 3.1 - Lite'));
    fireEvent.click(screen.getByRole('button', { name: /Bỏ Style khỏi/u }));
    expect(save).not.toHaveBeenCalled();
    const review = screen.getByRole('button', { name: 'Review draft' });
    expect(review).toBeEnabled();
    let finish!: (value: Awaited<ReturnType<typeof save>>) => void;
    save.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    fireEvent.click(review);
    await waitFor(() => expect(save).toHaveBeenCalledOnce());
    expect(client.studioGenerationPreflight).not.toHaveBeenCalled();
    const saved = save.mock.calls[0]![0].configuration;
    expect(saved).toMatchObject({
      model: 'Veo 3.1 - Lite',
      referenceSlots: [{ role: 'character', key: 'ref' }],
    });
    await act(async () =>
      finish({ configuration: saved, revision: 2, updatedAt: '2026-11-07T00:00:01Z' }),
    );
    await waitFor(() => expect(client.studioGenerationPreflight).toHaveBeenCalledOnce());
    expect(client.approvalsPrepare).not.toHaveBeenCalled();
  });
  it('does not preflight a reference trim when persisting it fails', async () => {
    const { client, save } = surface(
      undefined,
      Promise.resolve({
        configuration: trimConfiguration,
        revision: 1,
        updatedAt: '2026-11-07T00:00:00Z',
      }),
      {
        references: [reference, styleReference],
        additionalReferenceIds: ['ref', 'ref2'],
        discardable: true,
      },
    );
    await waitFor(() => expect(screen.getByLabelText('Mô hình')).toHaveValue('Veo 3.1 - Lite'));
    fireEvent.click(screen.getByRole('button', { name: /Bỏ Style khỏi/u }));
    save.mockRejectedValueOnce(new Error('SAVE_REFUSED'));
    fireEvent.click(screen.getByRole('button', { name: 'Review draft' }));
    await waitFor(() => expect(save).toHaveBeenCalledOnce());
    await waitFor(() => expect(screen.getByRole('button', { name: 'Review draft' })).toBeEnabled());
    expect(client.studioGenerationPreflight).not.toHaveBeenCalled();
    expect(client.approvalsPrepare).not.toHaveBeenCalled();
  });
  it('allows only ordered reference removal, preserving all settings, roles and notes', () => {
    const inputs = trimInputs();
    const trimmed = {
      ...trimConfiguration,
      referenceSlots: trimConfiguration.referenceSlots.slice(0, 1),
    };
    expect(draftOnlyRemovesReferences(inputs, trimConfiguration, trimmed)).toBe(true);
    for (const changed of [
      { ...trimmed, model: 'Omni 1.2 Flash' },
      { ...trimmed, duration: '10s' },
      { ...trimmed, promptOverride: 'Edited prompt' },
      { ...trimmed, referenceSlots: [{ role: 'product' as const, key: 'ref' }] },
      {
        ...trimmed,
        referenceSlots: [{ role: 'character' as const, key: 'ref', note: 'Edited note' }],
      },
      trimConfiguration,
    ])
      expect(draftOnlyRemovesReferences(inputs, trimConfiguration, changed)).toBe(false);
    expect(draftOnlyRemovesReferences(inputs, trimmed, trimConfiguration)).toBe(false);
    expect(
      draftOnlyRemovesReferences(inputs, trimConfiguration, {
        ...trimConfiguration,
        referenceSlots: [...trimConfiguration.referenceSlots].reverse(),
      }),
    ).toBe(false);
  });
  it('defaults a new draft with automatic character references to Omni 1.2 and blocks unverified references', async () => {
    const { client } = surface(
      undefined,
      undefined,
      {
        references: [reference],
        additionalReferenceIds: ['ref'],
      },
      false,
    );
    await waitFor(() => expect(screen.getByLabelText('Mô hình')).toHaveValue('Omni 1.2 Flash'));
    expect(screen.getByRole('button', { name: 'Review draft' })).toBeDisabled();
    expect(screen.getByText(referenceNote)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Review draft' }));
    expect(client.studioGenerationPreflight).not.toHaveBeenCalled();
    expect(client.approvalsPrepare).not.toHaveBeenCalled();
    // The old two-image count included the review confirmation opened on Omni 1.1.
    // This unverified route cannot open review: its one selected reference stays visible.
    expect(screen.getAllByRole('img', { name: 'Character' })).toHaveLength(1);
    expect(screen.queryByRole('region', { name: 'Xác nhận một lần' })).not.toBeInTheDocument();
  });
  it('defaults a new draft without references to Omni 1.2', async () => {
    surface(undefined, undefined, {}, false);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Review draft' })).toBeEnabled());
    expect(screen.getByLabelText('Mô hình')).toHaveValue('Omni 1.2 Flash');
    expect(screen.queryByText(referenceNote)).not.toBeInTheDocument();
  });
  it('keeps an explicitly selected Omni 1.2 after references arrive; only the person can switch', async () => {
    const { client, rerender } = surface('Omni 1.2 Flash');
    const model = screen.getByLabelText('Mô hình');
    await waitFor(() => expect(model).toHaveValue('Omni 1.2 Flash'));
    rerender({ references: [reference], additionalReferenceIds: ['ref'] });
    expect(model).toHaveValue('Omni 1.2 Flash');
    expect(screen.getByText(referenceNote)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Review draft' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Review draft' }));
    expect(client.studioGenerationPreflight).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: /Omni 1.1/u })).not.toBeInTheDocument();
    fireEvent.change(model, { target: { value: 'Veo 3.1 - Lite' } });
    fireEvent.change(screen.getByLabelText('Độ phân giải'), { target: { value: '720p' } });
    expect(model).toHaveValue('Veo 3.1 - Lite');
    expect(screen.getByRole('button', { name: 'Review draft' })).toBeEnabled();
    expect(client.approvalsPrepare).not.toHaveBeenCalled();
  });
  it.each(['Omni 1.1 Flash', 'Omni 1.2 Flash'])(
    'keeps stored %s after every reference is removed',
    async (model) => {
      const { rerender } = surface(model, undefined, {
        references: [reference],
        additionalReferenceIds: ['ref'],
      });
      await waitFor(() => expect(screen.getByLabelText('Mô hình')).toHaveValue(model));
      rerender({ references: [], additionalReferenceIds: [] });
      expect(screen.getByLabelText('Mô hình')).toHaveValue(model);
      if (model === 'Omni 1.1 Flash')
        expect(screen.getByRole('button', { name: 'Review draft' })).toBeDisabled();
      else expect(screen.getByRole('button', { name: 'Review draft' })).toBeEnabled();
      expect(screen.queryByText(referenceNote)).not.toBeInTheDocument();
    },
  );
  it('keeps a retired stored model and blocks review until the person chooses another', async () => {
    const { client } = surface('Omni 1.1 Flash');
    await waitFor(() => expect(screen.getByLabelText('Mô hình')).toHaveValue('Omni 1.1 Flash'));
    expect(screen.getByRole('button', { name: 'Review draft' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Review draft' }));
    expect(client.studioGenerationPreflight).not.toHaveBeenCalled();
    expect(screen.getByText(/Cấu hình cần xử lý/u)).toHaveTextContent('Omni 1.1 Flash');
    fireEvent.change(screen.getByLabelText('Mô hình'), { target: { value: 'Omni 1.2 Flash' } });
    expect(screen.getByRole('button', { name: 'Review draft' })).toBeEnabled();
  });
  it('includes Director/material-filled character slots before choosing the new-draft default', () => {
    const inputs: SceneGenerationInputs = {
      client: { studioReferenceImageUrl: () => '' } as unknown as SceneGenerationInputs['client'],
      mediaType: 'video',
      prompt: 'A character',
      composePrompt: false,
      scriptReferenceIds: [],
      references: [reference],
      assets: [],
      additionalReferenceIds: [],
      requirements: [],
      libraryItems: [
        {
          referenceId: 'ref',
          assetId: 'asset',
          label: 'Character',
          mediaType: 'image',
          sha256: reference.assetSha256,
        },
      ] as unknown as SceneGenerationInputs['libraryItems'],
      characterTraits: [],
      characterHints: ['Character'],
      providers,
      storyboardFrameLabel: 'Frame',
    };
    const filled = defaultSlotConfiguration(inputs, configuration);
    expect(filled.referenceSlots).toEqual([{ role: 'character', key: 'ref' }]);
    expect(filled.model).toBe('Omni 1.2 Flash');
    expect(planSceneGeneration(inputs, filled).canReview).toBe(false);
    const retiredProviders = providers.map((provider) => ({
      ...provider,
      capabilities: provider.capabilities.slice(0, 1),
    }));
    const unverified = defaultSlotConfiguration(
      { ...inputs, providers: retiredProviders },
      configuration,
    );
    expect(unverified.model).toBe('Omni 1.2 Flash');
    expect(
      planSceneGeneration({ ...inputs, providers: retiredProviders }, unverified).canReview,
    ).toBe(false);
  });
  it('refuses Frames with references before anything is queued (live 2026-11-13)', () => {
    const inputs: SceneGenerationInputs = {
      client: { studioReferenceImageUrl: () => '' } as unknown as SceneGenerationInputs['client'],
      mediaType: 'video',
      prompt: 'A character',
      composePrompt: false,
      scriptReferenceIds: [],
      references: [reference],
      assets: [],
      additionalReferenceIds: [],
      requirements: [],
      libraryItems: [
        {
          referenceId: 'ref',
          assetId: 'asset',
          label: 'Character',
          mediaType: 'image',
          sha256: reference.assetSha256,
        },
      ] as unknown as SceneGenerationInputs['libraryItems'],
      characterTraits: [],
      characterHints: ['Character'],
      providers,
      storyboardFrameLabel: 'Frame',
    };
    const veo = {
      ...configuration,
      model: 'Veo 3.1 - Lite',
      resolution: '720p',
      duration: '8s',
      referenceSlots: [{ role: 'character' as const, key: 'ref' }],
    };
    const ingredients = planSceneGeneration(inputs, { ...veo, videoMode: 'Ingredients' });
    expect(ingredients.refusals).not.toContain('frames_references');
    const frames = planSceneGeneration(inputs, { ...veo, videoMode: 'Frames' });
    expect(frames.intentReferences).toHaveLength(1);
    expect(frames.refusals).toContain('frames_references');
    expect(frames.canReview).toBe(false);
    const textOnly = planSceneGeneration(inputs, { ...veo, videoMode: 'Frames', referenceSlots: [] });
    expect(textOnly.refusals).not.toContain('frames_references');
  });
  it('waits for the saved draft before review and preserves its model and absent mode', async () => {
    let resolveDraft!: (value: unknown) => void;
    const pendingDraft = new Promise<unknown>((resolve) => {
      resolveDraft = resolve;
    });
    const { client } = surface(undefined, pendingDraft);
    const review = screen.getByRole('button', { name: 'Review draft' });
    expect(review).toBeDisabled();
    fireEvent.click(review);
    expect(client.studioGenerationPreflight).not.toHaveBeenCalled();
    await act(async () =>
      resolveDraft({
        configuration: {
          ...configuration,
          model: 'Veo 3.1 - Lite',
          resolution: '720p',
          videoMode: undefined,
        },
        revision: 1,
        updatedAt: '2026-11-07T00:00:00Z',
      }),
    );
    await waitFor(() => expect(review).toBeEnabled());
    expect(screen.getByLabelText('Mô hình')).toHaveValue('Veo 3.1 - Lite');
    fireEvent.click(review);
    await waitFor(() => expect(client.studioGenerationPreflight).toHaveBeenCalled());
    expect(client.studioGenerationPreflight.mock.calls[0]?.[0]).toMatchObject({
      request: { model: 'Veo 3.1 - Lite', duration: '8s' },
    });
    expect(client.studioGenerationPreflight.mock.calls[0]?.[0]).not.toHaveProperty(
      'request.videoMode',
    );
  });
  it('uses capability order for new draft and Director, recommends the smallest value >= editorial', () => {
    expect(defaultDraftConfiguration(content, providers, 'video').model).toBe('Omni 1.2 Flash');
    expect(defaultDirectorPreviewTarget(providers, 'video', '9:16')?.model).toBe('Omni 1.2 Flash');
    expect(videoDefaultConfiguration(content, providers, 6.1).duration).toBe('7s');
    expect(videoDefaultConfiguration(content, providers, 16).duration).toBe('');
  });
  it('bounds seconds by mode without clamping and invalidates review when mode changes', async () => {
    surface();
    const length = screen.getByRole('spinbutton', { name: 'Thời lượng (giây)' });
    expect(length).toHaveAttribute('min', '3');
    expect(length).toHaveAttribute('max', '10');
    fireEvent.change(length, { target: { value: '11' } });
    expect(length).toHaveValue(11);
    expect(length).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('button', { name: 'Review draft' })).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Chế độ video'), { target: { value: 'Ingredients' } });
    expect(length).toHaveAttribute('max', '15');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Review draft' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Review draft' }));
    await screen.findByText(/Omni 1.2 Flash.*Ingredients.*11s/u);
    fireEvent.change(screen.getByLabelText('Chế độ video'), { target: { value: 'Frames' } });
    expect(length).toHaveValue(11);
    expect(screen.queryByText(/Omni 1.2 Flash.*Ingredients.*11s/u)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Review draft' })).toBeDisabled();
  });
  it('keeps a retired stored model unavailable without remapping it', async () => {
    const { client, save } = surface('Omni 1.1 Flash');
    const model = screen.getByLabelText('Mô hình');
    await waitFor(() => expect(model).toHaveValue('Omni 1.1 Flash'));
    expect(client.approvalsPrepare).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Review draft' })).toBeDisabled();
    expect(save).not.toHaveBeenCalled();
    expect(model).toHaveValue('Omni 1.1 Flash');
    fireEvent.change(model, { target: { value: 'Omni 1.2 Flash' } });
    expect(model).toHaveValue('Omni 1.2 Flash');
    expect(client.approvalsPrepare).not.toHaveBeenCalled();
  });
  it('renders the English unverified-reference note without a retired-model action', async () => {
    surface(
      undefined,
      undefined,
      { references: [reference], additionalReferenceIds: ['ref'] },
      false,
      'en',
    );
    await screen.findByText(
      'Omni 1.2 is not yet enabled for references in Echoo. For now, choose Veo 3.1 - Lite or remove the attached references.',
    );
    expect(screen.queryByRole('button', { name: /Omni 1.1/u })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Review draft' })).toBeDisabled();
  });
});
