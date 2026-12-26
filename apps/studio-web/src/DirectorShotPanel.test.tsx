import type { ComponentProps } from 'react';
import { StudioErrorProvider } from './StudioErrors';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { DirectorShotProposalView } from '../../../packages/loopback-transport/src/contracts/index';
import { GenerationSurface, planSceneGeneration, type SceneGenerationInputs } from './M06Studio';
import { directorPromptOverride } from './studio-rules';
import type { StudioBrowserClient } from '../../../packages/loopback-transport/src/browser-client/index';
import { DirectorShotPanel } from './DirectorShotPanel';
import { I18nProvider } from './i18n';
const target = {
  providerId: 'google_flow',
  model: 'Omni 1.2 Flash',
  targetKind: 'shot_video' as const,
  aspectRatio: '9:16',
  generationDuration: '8s',
};
const view: DirectorShotProposalView = {
  contractVersion: 1,
  shotStatus: 'ready',
  director: { camera: { shotSize: 'wide', movement: 'static', angle: null }, findings: [] },
  material: {
    requirements: [{ kind: 'location', subjectLabel: 'Beach', matchState: 'matched' }],
    proposedSlots: [
      { role: 'location', key: 'ref_beach' },
      { role: 'style', key: 'missing' },
    ],
    items: [
      {
        action: 'generate_master',
        paid: true,
        approval: 'rule12_individual',
        executionBoundary: 'm09b_plan_only',
      },
    ],
  },
  prompt: {
    state: 'ready',
    renderedText: 'Director text',
    budget: { usedChars: 13, maxChars: 4000, droppedSections: [] },
    target: {
      providerId: 'google_flow',
      model: target.model,
      mediaType: 'video',
      targetKind: 'shot_video',
      aspectRatio: '9:16',
      duration: '8s',
      editorialDurationSeconds: 7,
      capabilityDigest: 'a'.repeat(64),
      maxChars: 4000,
      negative: 'inline',
      locale: 'vi',
    },
  },
};
describe('Director Shot on-demand proposal', () => {
  it('loads only on click, fills only pickable slots and prompt, keeps paid items inert, marks settings stale without refetch', async () => {
    const client = { studioDirectorShotProposal: vi.fn(async () => view) },
      onFillSlots = vi.fn(),
      onFillPrompt = vi.fn();
    const props = {
      client,
      contentId: 'content',
      shotId: 'shot',
      target,
      referenceContext: 'refs1',
      pickableKeys: ['ref_beach'],
      onFillSlots,
      onFillPrompt,
    };
    const { rerender } = render(
      <I18nProvider locale="vi">
        <DirectorShotPanel {...props} />
      </I18nProvider>,
    );
    expect(client.studioDirectorShotProposal).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Xem đề xuất Đạo diễn' }));
    await screen.findByText('Director text');
    expect(client.studioDirectorShotProposal).toHaveBeenCalledWith({
      contentId: 'content',
      shotId: 'shot',
      target,
    });
    expect(screen.getByText(/generate_master.*cần duyệt riêng/u)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /generate_master/u })).not.toBeInTheDocument();
    expect(screen.getByText(/Không tìm thấy.*missing/u)).toBeInTheDocument();
    expect(onFillSlots).not.toHaveBeenCalled();
    expect(onFillPrompt).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Điền tư liệu gợi ý' }));
    expect(onFillSlots).toHaveBeenCalledWith([{ role: 'location', key: 'ref_beach' }]);
    fireEvent.click(screen.getByRole('button', { name: 'Điền prompt Đạo diễn' }));
    expect(onFillPrompt).toHaveBeenCalledWith('Director text');
    rerender(
      <I18nProvider locale="vi">
        <DirectorShotPanel {...props} target={{ ...target, generationDuration: '10s' }} />
      </I18nProvider>,
    );
    expect(screen.getByRole('status')).toHaveTextContent('đã cũ');
    expect(screen.getByRole('button', { name: 'Điền prompt Đạo diễn' })).toBeDisabled();
    expect(client.studioDirectorShotProposal).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Làm mới' }));
    await waitFor(() => expect(client.studioDirectorShotProposal).toHaveBeenCalledTimes(2));
  });
  it('discards a response whose reference metadata changed during the request', async () => {
    let finish!: (v: DirectorShotProposalView) => void;
    const client = {
      studioDirectorShotProposal: vi.fn(
        () =>
          new Promise<DirectorShotProposalView>((r) => {
            finish = r;
          }),
      ),
    };
    const props = {
      client,
      contentId: 'c',
      shotId: 's',
      target,
      referenceContext: 'public',
      pickableKeys: [],
      onFillSlots: vi.fn(),
      onFillPrompt: vi.fn(),
    };
    const { rerender } = render(
      <I18nProvider locale="vi">
        <DirectorShotPanel {...props} />
      </I18nProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Xem đề xuất Đạo diễn' }));
    rerender(
      <I18nProvider locale="vi">
        <DirectorShotPanel {...props} referenceContext="private" />
      </I18nProvider>,
    );
    finish(view);
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Xem đề xuất Đạo diễn' })).toBeEnabled(),
    );
    expect(screen.queryByText('Director text')).not.toBeInTheDocument();
  });
});

describe('R1 reference notes in composed, effective and intent prompt', () => {
  it.each(['private', undefined, '', 'unexpected', 'metadata_only'])(
    'uses only authoritative visibility %s',
    (visibility) => {
      const reference = {
        id: 'ref',
        revision: 1,
        label: 'Reference',
        notes: 'NOTE_MARKER',
        orchestratorVisibility: visibility,
        assetSha256: 'a'.repeat(64),
        archived: false,
        mediaType: 'image',
        mimeType: 'image/png',
      } as unknown as SceneGenerationInputs['references'][number];
      const inputs: SceneGenerationInputs = {
        client: { studioReferenceImageUrl: () => '' } as unknown as StudioBrowserClient,
        mediaType: 'video',
        prompt: 'Scene',
        composePrompt: true,
        scriptReferenceIds: [],
        references: [reference],
        assets: [],
        additionalReferenceIds: [],
        anchorReferenceId: 'ref',
        requirements: [],
        libraryItems: [],
        characterTraits: [],
        providers: [],
        storyboardFrameLabel: 'Frame',
      };
      const configuration = {
        providerId: 'google_flow',
        model: 'Omni',
        aspect: '9:16',
        resolution: '720p',
        duration: '8s',
        batchCount: 1,
        budget: 40,
        promptOverride: null,
        pickedReferenceKeys: [],
        detachedKeys: [],
      };
      const plan = planSceneGeneration(inputs, configuration);
      for (const text of [plan.composedPrompt, plan.effectivePrompt, plan.intent.prompt])
        expect(text.includes('NOTE_MARKER')).toBe(visibility === 'metadata_only');
      const filledContext = 'metadata_only:ref,ref2';
      for (const current of ['private:ref,ref2', 'metadata_only:ref2,ref', 'metadata_only:ref2']) {
        const promptOverride =
          directorPromptOverride('Scene NOTE_MARKER', filledContext, current) ?? null;
        const updated = planSceneGeneration(
          { ...inputs, references: [{ ...reference, orchestratorVisibility: 'private' }] },
          { ...configuration, promptOverride },
        );
        for (const text of [updated.composedPrompt, updated.effectivePrompt, updated.intent.prompt])
          expect(text).not.toContain('NOTE_MARKER');
      }
    },
  );
});

describe('GenerationSurface keeps stale Director edits without submitting them', () => {
  type Props = ComponentProps<typeof GenerationSurface>;
  const reference = (
    id: string,
    visibility: string,
    notes: string,
  ): Props['references'][number] => ({
    contractVersion: 1,
    id,
    revision: 1,
    projectId: 'project',
    profileId: 'profile',
    label: id,
    kind: 'character',
    assetSha256: 'a'.repeat(64),
    mimeType: 'image/png',
    sizeBytes: 8,
    orchestratorVisibility: visibility,
    notes,
    archived: false,
    createdAt: '2026-11-04T00:00:00.000Z',
    updatedAt: '2026-11-04T00:00:00.000Z',
  });
  it.each([
    'reference',
    'visibility',
    'order',
    'slots',
    'shot-description',
    'shot-camera',
    'shot-duration',
    'generation-duration',
  ] as const)(
    'keeps, warns and blocks after changing %s; explicit defaults and fresh fills recover',
    async (change) => {
      const refs = [
        reference('ref', 'metadata_only', 'SHARED_NOTE'),
        reference('ref2', 'private', 'PRIVATE_NOTE_ALWAYS'),
      ];
      const configuration = {
        providerId: target.providerId,
        model: target.model,
        aspect: '9:16',
        resolution: '720p',
        duration: '8s',
        batchCount: 1,
        budget: 40,
        promptOverride: 'Initial draft text',
        pickedReferenceKeys: [],
        detachedKeys: [],
        referenceSlots: [
          { role: 'character' as const, key: 'ref' },
          { role: 'style' as const, key: 'ref2' },
        ],
      };
      const save = vi.fn(async (input: { configuration: typeof configuration }) => ({
        configuration: input.configuration,
        revision: 1,
        updatedAt: '2026-11-04T00:00:00.000Z',
      }));
      const fetch = vi.fn(async () => ({
        ...view,
        material: {
          ...view.material!,
          proposedSlots: [
            { role: 'style' as const, key: 'ref2' },
            { role: 'character' as const, key: 'ref' },
          ],
        },
        prompt: { ...view.prompt, state: 'ready' as const, renderedText: 'Fresh Director prompt' },
      }));
      const prepare = vi.fn();
      const preflight = vi.fn(async () => ({
        quote: { state: 'not_requested' },
        authorizedBudget: { amount: 40, unit: 'credit' },
        creditCeilingWarning: null,
      }));
      const client = {
        studioDirectorShotProposal: fetch,
        studioGenerationDraftGet: vi.fn(async () => null),
        studioGenerationDraftSave: save,
        studioGenerationPreflight: preflight,
        approvalsPrepare: prepare,
        studioReferenceImageUrl: () => '/ref.png',
        assetContentUrl: () => '/asset.png',
      } as unknown as Props['client'];
      const onConfigurationChange = vi.fn();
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
              models: [target.model],
              aspectRatios: ['9:16'],
              durations: ['8s', '10s'],
              resolutions: ['720p'],
              batchCounts: [1],
              spendsMoney: true,
              referenceInputs: ['local_managed_asset'],
              referenceMediaInputs: [{ mediaType: 'image', role: 'reference', maxCount: 4 }],
              allowsMixedReferenceMedia: false,
            },
          ],
          costModel: { kind: 'subscription_credit', unit: 'credit', billable: true },
          readiness: { state: 'unknown', reason: 'not_checked', checkedAt: null },
        },
      ];
      const props: Props = {
        client,
        decisionClient: {} as Props['decisionClient'],
        liveClient: {} as Props['liveClient'],
        project: {
          projectId: 'project',
          profileRevision: 1,
          providerLink: null,
        } as Props['project'],
        content: {
          id: 'content',
          defaultFormat: { kind: 'video', aspect: '9:16', resolution: '720p', duration: '8s' },
        } as Props['content'],
        script: { id: 'script', revision: 1, referenceIds: [] } as unknown as Props['script'],
        mediaType: 'video',
        prompt: 'Default scene',
        target: {
          kind: 'content_result',
          projectId: 'project',
          contentId: 'content',
          sceneOrder: 1,
          shotId: 'shot',
          expectedShotContentRevision: 1,
        },
        references: refs,
        assets: [],
        anchorReferenceId: 'ref',
        additionalReferenceIds: ['ref2'],
        composePrompt: true,
        defaultConfiguration: configuration,
        providers,
        onConfigurationChange,
        onRefresh: vi.fn(async () => undefined),
        saveLabel: 'Save test draft',
        reviewLabel: 'Review test draft',
      };
      const mount = (p: Props) => (
        <I18nProvider locale="vi">
          <StudioErrorProvider locale="vi">
            <GenerationSurface {...p} />
          </StudioErrorProvider>
        </I18nProvider>
      );
      const { rerender } = render(mount(props));
      const field = screen.getByLabelText('Nội dung gửi cho nhà cung cấp');
      await waitFor(() => expect(props.client.studioGenerationDraftGet).toHaveBeenCalledOnce());
      expect(fetch).not.toHaveBeenCalled();
      expect(save).not.toHaveBeenCalled();
      expect(prepare).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: 'Xem đề xuất Đạo diễn' }));
      await screen.findByText('Fresh Director prompt');
      fireEvent.click(screen.getByRole('button', { name: 'Điền prompt Đạo diễn' }));
      expect(field).toHaveValue('Fresh Director prompt');
      expect(field).not.toHaveAttribute('readonly');
      expect(screen.queryByText(/Anh đã sửa nội dung này/u)).not.toBeInTheDocument();
      rerender(mount({ ...props }));
      expect(field).not.toHaveAttribute('readonly');
      fireEvent.change(field, { target: { value: 'PERSON_EDIT SHARED_NOTE' } });
      expect(field).toHaveValue('PERSON_EDIT SHARED_NOTE');
      fireEvent.click(screen.getByRole('button', { name: 'Review test draft' }));
      await screen.findByRole('region', { name: 'Xác nhận một lần' });
      let currentRefs = refs;
      if (change === 'slots')
        fireEvent.click(screen.getByRole('button', { name: 'Điền tư liệu gợi ý' }));
      else if (change.startsWith('shot-')) {
        rerender(
          mount({
            ...props,
            prompt: `Changed ${change}`,
            target: { ...props.target, expectedShotContentRevision: 2 } as Props['target'],
          }),
        );
      } else if (change === 'generation-duration') {
        fireEvent.change(screen.getByLabelText('Thời lượng'), { target: { value: '10s' } });
      } else {
        currentRefs =
          change === 'visibility'
            ? [{ ...refs[0]!, orchestratorVisibility: 'private', revision: 2 }, refs[1]!]
            : change === 'order'
              ? [refs[1]!, refs[0]!]
              : [{ ...refs[0]!, revision: 2, label: 'changed' }, refs[1]!];
        rerender(mount({ ...props, references: currentRefs }));
      }
      const reviewButton = screen.getByRole('button', { name: 'Review test draft' });
      expect(field).toHaveValue('PERSON_EDIT SHARED_NOTE');
      expect(field).toHaveAttribute('readonly');
      expect(screen.getAllByText(/đã thay đổi sau khi điền prompt/u).length).toBe(2);
      expect(reviewButton).toBeDisabled();
      expect(reviewButton).toHaveAttribute('title', expect.stringContaining('đã thay đổi'));
      expect(screen.queryByRole('region', { name: 'Xác nhận một lần' })).not.toBeInTheDocument();
      fireEvent.change(field, { target: { value: 'DO_NOT_ACCEPT' } });
      expect(field).toHaveValue('PERSON_EDIT SHARED_NOTE');
      const config = onConfigurationChange.mock.calls.at(-1)![0] as typeof configuration;
      expect(config.promptOverride).toBeNull();
      const inputs: SceneGenerationInputs = {
        client,
        mediaType: 'video',
        prompt: 'Default scene',
        composePrompt: true,
        scriptReferenceIds: [],
        references: currentRefs,
        assets: [],
        additionalReferenceIds: ['ref2'],
        anchorReferenceId: 'ref',
        requirements: [],
        libraryItems: [],
        characterTraits: [],
        providers,
        storyboardFrameLabel: 'Frame',
      };
      const plan = planSceneGeneration(inputs, config);
      for (const text of [plan.composedPrompt, plan.effectivePrompt, plan.intent.prompt]) {
        expect(text).not.toContain('PERSON_EDIT');
        expect(text).not.toContain('PRIVATE_NOTE_ALWAYS');
        if (change === 'visibility') expect(text).not.toContain('SHARED_NOTE');
      }
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(save).not.toHaveBeenCalled();
      expect(prepare).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: 'Tạo lại prompt Đạo diễn' }));
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(field).toHaveValue('PERSON_EDIT SHARED_NOTE');
      expect(reviewButton).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Làm mới' })).toHaveFocus();
      fireEvent.click(screen.getByRole('button', { name: 'Save test draft' }));
      await waitFor(() => expect(save).toHaveBeenCalledOnce());
      expect(save.mock.calls[0]![0].configuration.promptOverride).toBeNull();
      expect(prepare).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: 'Làm mới' }));
      await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Điền prompt Đạo diễn' })).toBeEnabled(),
      );
      fireEvent.click(screen.getByRole('button', { name: 'Điền prompt Đạo diễn' }));
      expect(field).toHaveValue('Fresh Director prompt');
      expect(field).not.toHaveAttribute('readonly');
      expect(screen.queryByText(/đã thay đổi sau khi điền prompt/u)).not.toBeInTheDocument();
      expect(reviewButton).toBeEnabled();
      // Stale again, then choose the separate default action explicitly.
      rerender(
        mount({
          ...props,
          references: currentRefs.map((r) => ({ ...r, revision: r.revision + 1 })),
        }),
      );
      expect(field).toHaveAttribute('readonly');
      fireEvent.click(screen.getByRole('button', { name: 'Dùng prompt mặc định' }));
      expect(field).not.toHaveValue('Fresh Director prompt');
      expect(field).not.toHaveAttribute('readonly');
      expect(screen.queryByText(/đã thay đổi sau khi điền prompt/u)).not.toBeInTheDocument();
      expect(reviewButton).toBeEnabled();
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(save).toHaveBeenCalledTimes(1);
      expect(prepare).not.toHaveBeenCalled();
    },
  );
});
