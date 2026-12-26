import { ControlPlaneTransportError } from '../../../packages/loopback-transport/src/contracts/errors';
import { JobCenter } from './JobCenter';
import type { ComponentProps } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DirectorShotProposalView } from '../../../packages/loopback-transport/src/contracts/index';
import { BrowserApplicationError } from '../../../packages/loopback-transport/src/browser-client/index';
import {
  GenerationSurface,
  PendingLiveEnqueueNotice,
  pendingLiveEnqueueStore,
  replayPendingLiveEnqueue,
  liveEnqueueClientRequestId,
  liveEnqueueScopeDigest,
  liveEnqueueTargetKey,
  prepareGenerationApproval,
  LIVE_OVERRIDE_LOG_KEY,
  type LiveEnqueuePayload,
} from './M06Studio';
import { StudioErrorProvider } from './StudioErrors';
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

type Props = ComponentProps<typeof GenerationSurface>;
const initialBrief: NonNullable<DirectorShotProposalView['regenerationBrief']> = {
  state: 'active',
  evaluationId: 'evaluation',
  briefId: 'brief',
  briefDigest: 'a'.repeat(64),
  route: 'REGENERATE_SAME_PROMPT',
  domainRoute: 'new_generation_rule12',
  stopReason: null,
  addressedDefects: ['black_segment'],
  mappedDefects: [],
  unmappedDefects: ['black_segment'],
  briefRecordedDuration: '10s',
  proposedProviderDuration: '8s',
  quantity: 1,
  directorBriefQuota: { used: 1, limit: 2 },
  approval: 'rule12_individual',
  executionBoundary: 'm09d_regeneration_brief_only',
  repairPrompt: {
    state: 'ready',
    origin: 'deterministic',
    renderedText: 'I6 regenerated proposal',
    budget: { usedChars: 23, maxChars: 4000, droppedSections: [] },
    target:
      view.prompt.state === 'ready'
        ? view.prompt.target
        : (() => {
            throw Error('fixture');
          })(),
    parentPackageDigest: null,
    repairDeltaDigest: null,
  },
};
const records: Array<{
  store: typeof pendingLiveEnqueueStore;
  record: ReturnType<typeof pendingLiveEnqueueStore.create>;
}> = [];
afterEach(() => {
  for (const { store, record } of records.splice(0)) store.remove(record);
  for (const entry of pendingLiveEnqueueStore.list())
    if (entry.record) pendingLiveEnqueueStore.remove(entry.record);
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.restoreAllMocks();
});
const payload = (name = 'approval_i6'): LiveEnqueuePayload => ({
  scriptId: 'script',
  approvalRequestId: name,
  clientRequestId: liveEnqueueClientRequestId(name),
  intent: {
    prompt: 'RECOVERY USER CONTENT',
    settings: {
      mediaType: 'video',
      model: target.model,
      aspectRatio: '9:16',
      resolution: '720p',
      duration: '8s',
      batchCount: 1,
    },
    references: [],
    outputDelivery: 'provider_original',
    authorizedCreditBudget: 40,
  },
  studioTarget: {
    kind: 'content_result',
    projectId: 'project',
    contentId: 'content',
    sceneOrder: 1,
    shotId: 'shot',
    expectedShotContentRevision: 1,
  },
});
const remember = (p = payload()) => {
  const record = pendingLiveEnqueueStore.create(p);
  records.push({ store: pendingLiveEnqueueStore, record });
  return record;
};
const wrap = (child: React.ReactNode) => (
  <I18nProvider locale="vi">
    <StudioErrorProvider locale="vi">{child}</StudioErrorProvider>
  </I18nProvider>
);
function rig(brief: DirectorShotProposalView['regenerationBrief'] = initialBrief) {
  const save = vi.fn(),
    prepare = vi.fn(async () => ({
      id: 'approval_surface',
      revision: 1,
      state: 'pending',
      expiresAt: '2020-01-01T00:00:00.000Z',
    }));
  const preflight = vi.fn(async () => ({
    canSubmit: true,
    quote: { state: 'not_requested' },
    authorizedBudget: { amount: 40, unit: 'credit' },
    creditCeilingWarning: null,
  }));
  const report = vi.fn(async () => ({
    id: 'report',
    verdict: 'ready',
    scriptRevision: 1,
    profileRevision: 1,
    requiredCapabilities: [],
    estimatedCredits: 40,
  }));
  const decide = vi.fn(async () => ({ id: 'approval_surface', state: 'approved' })),
    enqueue = vi.fn(async (_input: unknown) => ({ id: 'job_surface', state: 'queued' }));
  const props: Props = {
    client: {
      studioDirectorShotProposal: vi.fn(async () => ({ ...view, regenerationBrief: brief })),
      studioGenerationDraftGet: vi.fn(async () => null),
      studioGenerationDraftSave: save,
      studioGenerationPreflight: preflight,
      preflightRun: report,
      approvalsPrepare: prepare,
      studioReferenceImageUrl: () => '/ref.png',
    } as unknown as Props['client'],
    decisionClient: { approvalsDecide: decide } as unknown as Props['decisionClient'],
    liveClient: { liveJobsEnqueue: enqueue } as unknown as Props['liveClient'],
    project: { projectId: 'project', profileRevision: 1, providerLink: null } as Props['project'],
    content: {
      id: 'content',
      defaultFormat: { kind: 'video', aspect: '9:16', resolution: '720p', duration: '6s' },
    } as Props['content'],
    script: {
      id: 'script',
      revision: 1,
      referenceIds: [],
      scenes: [{ order: 1, description: 'Scene', durationSeconds: 7 }],
    } as unknown as Props['script'],
    mediaType: 'video',
    prompt: 'Default scene',
    composePrompt: true,
    target: payload().studioTarget!,
    references: [],
    assets: [],
    defaultConfiguration: {
      providerId: 'google_flow',
      model: target.model,
      aspect: '9:16',
      resolution: '720p',
      duration: '6s',
      batchCount: 3,
      budget: 40,
      promptOverride: null,
      pickedReferenceKeys: [],
      detachedKeys: [],
    },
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
            models: [target.model],
            aspectRatios: ['9:16'],
            durations: ['4s', '6s', '8s', '10s'],
            resolutions: ['720p'],
            batchCounts: [1, 2, 3, 4],
            spendsMoney: true,
            referenceInputs: ['local_managed_asset'],
            referenceMediaInputs: [{ mediaType: 'image', role: 'reference', maxCount: 4 }],
            allowsMixedReferenceMedia: false,
          },
        ],
        costModel: { kind: 'subscription_credit', unit: 'credit', billable: true },
        readiness: { state: 'unknown', reason: 'not_checked', checkedAt: null },
      },
    ],
    presence: { policy: { presenceRequired: false } } as NonNullable<Props['presence']>,
    onRefresh: vi.fn(async () => undefined),
    saveLabel: 'Save test draft',
    reviewLabel: 'Review test draft',
    onConfigurationChange: vi.fn(),
  };
  return { props, save, prepare, preflight, decide, enqueue };
}
const reviewButton = () => screen.getByRole('button', { name: 'Review test draft' });
async function confirmSurface(r: ReturnType<typeof rig>) {
  const mounted = render(wrap(<GenerationSurface {...r.props} />));
  await waitFor(() => expect(r.props.client.studioGenerationDraftGet).toHaveBeenCalled());
  fireEvent.click(reviewButton());
  await screen.findByRole('region', { name: 'Xác nhận một lần' });
  fireEvent.click(screen.getByRole('button', { name: 'Yêu cầu mã xác nhận' }));
  await waitFor(() => expect(r.prepare).toHaveBeenCalledOnce());
  fireEvent.click(screen.getByRole('button', { name: 'Xác nhận và bắt đầu' }));
  return mounted;
}

describe('I6 brief local prefill', () => {
  it('U1: real GenerationSurface applies only local prompt/duration/quantity without stale banner or approval/save side effects', async () => {
    const r = rig();
    render(wrap(<GenerationSurface {...r.props} />));
    await waitFor(() => expect(r.props.client.studioGenerationDraftGet).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('button', { name: 'Xem đề xuất Đạo diễn' }));
    await screen.findByText('I6 regenerated proposal');
    fireEvent.click(screen.getByRole('button', { name: 'Điền đề xuất tạo lại vào bản nháp' }));
    expect(screen.getByLabelText('Nội dung gửi cho nhà cung cấp')).toHaveValue(
      'I6 regenerated proposal',
    );
    expect(screen.getByRole('button', { name: 'Điền đề xuất tạo lại vào bản nháp' })).toBeEnabled();
    const calls = vi.mocked(r.props.onConfigurationChange!).mock.calls;
    expect(calls.at(-1)![0]).toMatchObject({
      duration: '8s',
      batchCount: 1,
      promptOverride: 'I6 regenerated proposal',
    });
    for (const fn of [r.save, r.prepare, r.decide, r.enqueue]) expect(fn).not.toHaveBeenCalled();
  });
  it.each(['exhausted', 'resolved', 'stale', 'corrupt', 'refused'] as const)(
    'U2: %s disables prefill, preserves quota and normal manual generation',
    async (state) => {
      const b = {
        ...initialBrief,
        ...(state === 'refused'
          ? {
              repairPrompt: {
                state: 'refused' as const,
                reasons: ['GENERATION_DURATION_UNAVAILABLE'],
              },
              proposedProviderDuration: null,
            }
          : { state }),
        directorBriefQuota: { used: 2, limit: 2 },
      };
      const r = rig(b);
      render(wrap(<GenerationSurface {...r.props} />));
      await waitFor(() => expect(r.props.client.studioGenerationDraftGet).toHaveBeenCalled());
      fireEvent.click(screen.getByRole('button', { name: 'Xem đề xuất Đạo diễn' }));
      await waitFor(() =>
        expect(
          screen.getByRole('button', { name: 'Điền đề xuất tạo lại vào bản nháp' }),
        ).toBeDisabled(),
      );
      expect(screen.getByText(/Đã dùng 2/u)).toBeInTheDocument();
      expect(reviewButton()).toBeEnabled();
      expect(r.prepare).not.toHaveBeenCalled();
    },
  );
});

describe('I6 recovery G2–G4a', () => {
  it('G3/G4: hashes exact scopes while blocking a stable target across prompt/settings/references/revision edits; stores only minimal replay payload', async () => {
    const p = payload(),
      record = remember(p);
    expect(record.clientRequestId).toMatch(/^creq_[a-f0-9]{32}$/u);
    expect(liveEnqueueClientRequestId(p.approvalRequestId, 1)).not.toBe(record.clientRequestId);
    const edited = {
      ...p,
      intent: {
        ...p.intent,
        prompt: 'edited',
        references: [
          {
            kind: 'managed_asset' as const,
            assetId: 'asset',
            sha256: 'a'.repeat(64),
            mediaType: 'image' as const,
            role: 'reference' as const,
          },
        ],
      },
      studioTarget: { ...p.studioTarget!, expectedShotContentRevision: 2 },
    };
    expect(liveEnqueueScopeDigest(edited)).not.toBe(record.scopeDigest);
    expect(liveEnqueueTargetKey(edited)).toBe(record.targetKey);
    expect(
      liveEnqueueTargetKey({
        ...p,
        studioTarget: {
          kind: 'content_result',
          projectId: 'project',
          contentId: 'content',
          sceneOrder: 1,
          shotId: 'another',
        },
      }),
    ).not.toBe(record.targetKey);
    const r = rig();
    await expect(
      prepareGenerationApproval({
        client: r.props.client,
        script: r.props.script,
        intent: edited.intent,
        target: edited.studioTarget!,
        preflightView: { canSubmit: true } as never,
        t: (k) => k,
      }),
    ).rejects.toMatchObject({ code: 'LIVE_ENQUEUE_UNRESOLVED' });
    expect(r.prepare).not.toHaveBeenCalled();
    const key = Object.keys(localStorage).find((k) => k.startsWith('echoo.pendingLiveEnqueue'))!;
    expect(key).toMatch(/les_[a-f0-9]{32}\.[a-f0-9]{32}$/u);
    expect(key).not.toContain('RECOVERY');
    const stored = JSON.parse(localStorage.getItem(key)!);
    expect(stored.intent).toEqual(p.intent);
    expect(Object.keys(stored).sort()).toEqual(
      [
        'schemaVersion',
        'origin',
        'scopeDigest',
        'targetKey',
        'scriptId',
        'approvalRequestId',
        'releaseEpoch',
        'clientRequestId',
        'intent',
        'studioTarget',
        'status',
        'ambiguousAttempts',
        'recordedAt',
      ].sort(),
    );
    expect(JSON.stringify(stored)).not.toMatch(
      /proofId|presenceCode|sessionId|token|cookie|expiresAt/u,
    );
  });
  it('G2 clean refusal clears only the first settled attempt and allows fresh preparation', async () => {
    const r = rig(),
      p = payload(),
      record = remember(p);
    r.enqueue.mockRejectedValueOnce(
      new BrowserApplicationError('LIVE_APPROVAL_SNAPSHOT_MISMATCH', false, 'stale'),
    );
    await expect(replayPendingLiveEnqueue(r.props.liveClient, record)).rejects.toMatchObject({
      code: 'LIVE_APPROVAL_SNAPSHOT_MISMATCH',
    });
    expect(pendingLiveEnqueueStore.list(record.targetKey)).toHaveLength(0);
    await prepareGenerationApproval({
      client: r.props.client,
      script: r.props.script,
      intent: p.intent,
      target: p.studioTarget!,
      preflightView: { canSubmit: true } as never,
      t: (k) => k,
    });
    expect(r.prepare).toHaveBeenCalledOnce();
  });
  it('G2 page single-flight marks before sending; a second click cannot send and success deletes payload', async () => {
    const r = rig(),
      record = remember();
    let finish!: (job: Awaited<ReturnType<Props['liveClient']['liveJobsEnqueue']>>) => void;
    r.enqueue.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve as typeof finish;
        }),
    );
    const first = replayPendingLiveEnqueue(r.props.liveClient, record);
    expect(pendingLiveEnqueueStore.list()[0]?.record?.ambiguousAttempts).toBe(1);
    await expect(replayPendingLiveEnqueue(r.props.liveClient, record)).rejects.toMatchObject({
      code: 'LIVE_ENQUEUE_IN_FLIGHT',
    });
    expect(r.enqueue).toHaveBeenCalledOnce();
    finish({ id: 'job_exact', state: 'queued' } as never);
    await expect(first).resolves.toMatchObject({ id: 'job_exact' });
    expect(pendingLiveEnqueueStore.list()).toHaveLength(0);
    expect(
      Object.keys(localStorage).filter((k) => k.startsWith('echoo.pendingLiveEnqueue')),
    ).toEqual([]);
  });
  it.each(['schema', 'json'])(
    'G4 invalid %s record blocks until the two-step override; no replay occurs',
    async (kind) => {
      const r = rig(),
        record = remember();
      const key = pendingLiveEnqueueStore.list(record.targetKey)[0]!.key;
      const other = remember({
        ...payload('approval_other'),
        studioTarget: {
          kind: 'content_result',
          projectId: 'project',
          contentId: 'content',
          sceneOrder: 1,
          shotId: 'another',
        },
      });
      const otherKey = pendingLiveEnqueueStore.list(other.targetKey)[0]!.key,
        otherValue = localStorage.getItem(otherKey);
      const corrupt =
        kind === 'schema' ? JSON.stringify({ ...record, schemaVersion: 99 }) : 'invalid JSON';
      localStorage.setItem(key, corrupt);
      sessionStorage.setItem(key, corrupt);
      expect(pendingLiveEnqueueStore.list(record.targetKey)[0]?.record).toBeNull();
      render(wrap(<GenerationSurface {...r.props} />));
      await waitFor(() => expect(r.props.client.studioGenerationDraftGet).toHaveBeenCalled());
      expect(screen.getByText(/Bản ghi khôi phục không hợp lệ/u)).toBeInTheDocument();
      expect(reviewButton()).toBeDisabled();
      expect(
        screen.queryByRole('button', { name: 'Kiểm tra lại yêu cầu trước' }),
      ).not.toBeInTheDocument();
      expect(r.enqueue).not.toHaveBeenCalled();
      expect(r.prepare).not.toHaveBeenCalled();
      fireEvent.click(
        screen.getByRole('button', { name: 'Tôi đã kiểm tra, cho phép tạo yêu cầu mới' }),
      );
      expect(screen.getByText(/Yêu cầu trước vẫn có thể hoàn tất/u)).toBeInTheDocument();
      expect(reviewButton()).toBeDisabled();
      expect(localStorage.getItem(key)).toBe(corrupt);
      fireEvent.click(
        screen.getByRole('button', { name: 'Tôi hiểu nguy cơ trả phí thêm, cho phép yêu cầu mới' }),
      );
      await waitFor(() => expect(reviewButton()).toBeEnabled());
      const decision = JSON.parse(localStorage.getItem(LIVE_OVERRIDE_LOG_KEY)!).at(-1);
      expect(decision).toEqual({
        acknowledgedAt: expect.any(String),
        key,
        reason: 'invalid_record',
      });
      expect(localStorage.getItem(key)).toBeNull();
      expect(sessionStorage.getItem(key)).toBeNull();
      expect(localStorage.getItem(otherKey)).toBe(otherValue);
      expect(pendingLiveEnqueueStore.list(other.targetKey)).toHaveLength(1);
      pendingLiveEnqueueStore.acknowledgeInvalid(otherKey);
      expect(pendingLiveEnqueueStore.list(other.targetKey)).toHaveLength(1);
      expect(r.enqueue).not.toHaveBeenCalled();
      expect(r.prepare).not.toHaveBeenCalled();
    },
  );
});

describe('I6 actual GenerationSurface recovery', () => {
  it('U3/G2/G3: lost response survives edits, newer unrelated job, refresh and remount; stale refusal retains lock until two-step risk override', async () => {
    const r = rig();
    r.enqueue
      .mockRejectedValueOnce(new Error('lost response'))
      .mockRejectedValueOnce(new BrowserApplicationError('PREFLIGHT_STALE', false, 'stale'));
    const mounted = await confirmSurface(r);
    await waitFor(() =>
      expect(pendingLiveEnqueueStore.list()[0]?.record?.status).toBe('needs_reconciliation'),
    );
    const first = pendingLiveEnqueueStore.list()[0]!.record!;
    records.push({ store: pendingLiveEnqueueStore, record: first });
    expect(r.decide).toHaveBeenCalledOnce();
    expect(r.enqueue).toHaveBeenCalledOnce();
    expect(reviewButton()).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Nội dung gửi cho nhà cung cấp'), {
      target: { value: 'PERSON EDIT AFTER LOST RESPONSE' },
    });
    expect(reviewButton()).toBeDisabled();
    await act(async () => {
      await r.props.onRefresh();
    });
    expect(pendingLiveEnqueueStore.list()).toHaveLength(1);
    const unrelated = {
      jobId: 'unrelated_later',
      projectId: 'project',
      state: 'failed',
      terminal: true,
      createdAt: '2099-01-01T00:00:00.000Z',
      candidates: [],
      failure: null,
    } as unknown as Props['activeGeneration'];
    mounted.unmount();
    render(wrap(<GenerationSurface {...r.props} activeGeneration={unrelated!} />));
    expect(reviewButton()).toBeDisabled();
    expect(r.prepare).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Kiểm tra lại yêu cầu trước' }));
    await waitFor(() =>
      expect(pendingLiveEnqueueStore.list()[0]?.record?.status).toBe('refused_after_ambiguous'),
    );
    expect(r.enqueue.mock.calls[1]![0]).toEqual(r.enqueue.mock.calls[0]![0]);
    expect(r.decide).toHaveBeenCalledOnce();
    expect(pendingLiveEnqueueStore.list()[0]?.record?.ambiguousAttempts).toBe(1);
    expect(reviewButton()).toBeDisabled();
    expect(screen.queryByText(/trả phí hai lần/u)).not.toBeInTheDocument();
    fireEvent.click(
      screen.getByRole('button', { name: 'Tôi đã kiểm tra, cho phép tạo yêu cầu mới' }),
    );
    expect(screen.getByText(/Yêu cầu trước vẫn có thể hoàn tất/u)).toHaveTextContent(
      'Yêu cầu trước vẫn có thể hoàn tất và tạo thêm một lần tạo có tính phí',
    );
    expect(pendingLiveEnqueueStore.list()).toHaveLength(1);
    expect(r.prepare).toHaveBeenCalledOnce();
    fireEvent.click(
      screen.getByRole('button', { name: 'Tôi hiểu nguy cơ trả phí thêm, cho phép yêu cầu mới' }),
    );
    await waitFor(() => expect(reviewButton()).toBeEnabled());
    expect(pendingLiveEnqueueStore.list()).toHaveLength(0);
    const log = JSON.parse(localStorage.getItem(LIVE_OVERRIDE_LOG_KEY)!);
    expect(log.at(-1)).toMatchObject({
      approvalRequestId: first.approvalRequestId,
      clientRequestId: first.clientRequestId,
      ambiguousAttempts: 1,
      acknowledgedAt: expect.any(String),
    });
    expect(JSON.stringify(log)).not.toContain('I6 offline');
    fireEvent.click(reviewButton());
    await screen.findByRole('region', { name: 'Xác nhận một lần' });
    fireEvent.click(screen.getByRole('button', { name: 'Yêu cầu mã xác nhận' }));
    await waitFor(() => expect(r.prepare).toHaveBeenCalledTimes(2));
  });
  it('U3 Path A replays the original attempt after editing/reopening and deletes only that payload', async () => {
    const r = rig(),
      record = remember();
    r.enqueue.mockResolvedValueOnce({ id: 'committed_original', state: 'completed' });
    render(wrap(<GenerationSurface {...r.props} />));
    fireEvent.change(screen.getByLabelText('Nội dung gửi cho nhà cung cấp'), {
      target: { value: 'New unsaved draft' },
    });
    expect(reviewButton()).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Kiểm tra lại yêu cầu trước' }));
    await waitFor(() => expect(pendingLiveEnqueueStore.list()).toHaveLength(0));
    expect(r.enqueue).toHaveBeenCalledWith(payload());
    expect(r.prepare).not.toHaveBeenCalled();
    expect(r.decide).not.toHaveBeenCalled();
    expect(r.props.onRefresh).toHaveBeenCalledOnce();
    expect(record.intent.prompt).toBe('RECOVERY USER CONTENT');
  });
  it.each([
    'queued',
    'running',
    'interrupted',
    'waiting_for_user',
    'uncertain',
    'reconciling',
    'manual_review',
    'completed',
  ])('Layer 2: %s generation blocks a new review without recovery storage', async (state) => {
    const r = rig();
    render(
      wrap(
        <GenerationSurface
          {...r.props}
          activeGeneration={
            {
              jobId: 'active',
              projectId: 'project',
              state,
              terminal: false,
              candidates: [],
              failure: null,
            } as never
          }
        />,
      ),
    );
    expect(reviewButton()).toBeDisabled();
    fireEvent.click(reviewButton());
    expect(r.prepare).not.toHaveBeenCalled();
    expect(r.preflight).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Mở khóa để tạo lại' })).toBeNull();
  });
  it.each(['manual_review', 'uncertain'])(
    'a stopped %s generation unlocks only after the person confirms',
    async (state) => {
      const r = rig();
      render(
        wrap(
          <GenerationSurface
            {...r.props}
            activeGeneration={
              {
                jobId: 'stopped',
                projectId: 'project',
                state,
                terminal: true,
                candidates: [],
                failure: null,
              } as never
            }
          />,
        ),
      );
      expect(reviewButton()).toBeDisabled();
      fireEvent.click(screen.getByRole('button', { name: 'Mở khóa để tạo lại' }));
      expect(reviewButton()).toBeDisabled();
      fireEvent.click(screen.getByRole('button', { name: 'Thôi' }));
      expect(reviewButton()).toBeDisabled();
      fireEvent.click(screen.getByRole('button', { name: 'Mở khóa để tạo lại' }));
      fireEvent.click(screen.getByRole('button', { name: 'Mở khóa' }));
      expect(
        screen.getByText('Đã mở khóa. Lần tạo trước vẫn được giữ nguyên trong lịch sử.'),
      ).toBeInTheDocument();
      await waitFor(() => expect(reviewButton()).toBeEnabled());
      fireEvent.click(reviewButton());
      await waitFor(() => expect(r.preflight).toHaveBeenCalledOnce());
    },
  );
});

describe('I6 persisted recovery without module memory', () => {
  it('G4 local -> session fallback; module reload reconstructs exact intent/target/retry and original identity', async () => {
    const r = rig();
    const local = window.localStorage,
      write = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
      if (this === local) throw new DOMException('Blocked', 'SecurityError');
      return write.call(this, key, value);
    });
    const p = {
      ...payload('approval_reload'),
      retry: { ofJobId: 'job_predecessor', snapshotDigest: 'd'.repeat(64) },
    };
    const record = remember(p);
    expect(
      Object.keys(sessionStorage).filter((k) => k.startsWith('echoo.pendingLiveEnqueue')),
    ).toHaveLength(1);
    vi.resetModules();
    const reloaded = await import('./M06Studio');
    const recovered = reloaded.pendingLiveEnqueueStore.list()[0]!.record!;
    records.push({ store: reloaded.pendingLiveEnqueueStore, record: recovered });
    expect(recovered).toEqual(record);
    await reloaded.replayPendingLiveEnqueue(r.props.liveClient, recovered);
    expect(r.enqueue).toHaveBeenCalledWith(p);
    expect(reloaded.pendingLiveEnqueueStore.list()).toHaveLength(0);
  });
});

describe('I6 retry recovery and recovery-store guards', () => {
  it('JobCenter pending retry blocks approval; two-step acknowledgement unlocks the parent RetryCard reactively', async () => {
    const r = rig();
    const p = {
      ...payload('approval_retry'),
      retry: { ofJobId: 'job_predecessor', snapshotDigest: 'a'.repeat(64) },
    };
    const record = remember(p);
    pendingLiveEnqueueStore.save({
      ...record,
      status: 'refused_after_ambiguous',
      ambiguousAttempts: 1,
    });
    const generation = {
      contractVersion: 1,
      jobId: 'job_predecessor',
      projectId: 'project',
      state: 'failed',
      terminal: true,
      targetKind: 'content_result',
      providerId: 'google_flow',
      providerDisplayName: 'Flow',
      createdAt: '2026-11-06T00:00:00.000Z',
      updatedAt: '2026-11-06T00:01:00.000Z',
      requestedOutputCount: 1,
      usableOutputCount: 0,
      candidates: [],
      failure: null,
      execution: p.intent.settings,
      runs: [],
      retryOfJobId: null,
    };
    const browser = {
      ...r.props.client,
      studioJobCenter: vi.fn(async () => ({
        contractVersion: 1,
        projects: [{ projectId: 'project', projectName: 'I6 project' }],
        contents: [{ projectId: 'project', contentId: 'content', contentTitle: 'I6 content' }],
        sceneLabels: [{ contentId: 'content', sceneOrder: 1, sceneLabel: 'I6 scene' }],
        entries: [{ generation, projectId: 'project', contentId: 'content', sceneOrder: 1 }],
        truncated: false,
        totalJobCount: 1,
      })),
      studioJobRetryPlan: vi.fn(async () => ({
        contractVersion: 1,
        jobId: 'job_predecessor',
        projectId: 'project',
        scriptId: 'script',
        sceneCount: 1,
        target: { kind: 'content_result', contentId: 'content', sceneOrder: 1, shotId: 'shot' },
        snapshotDigest: 'a'.repeat(64),
        eligible: true,
        degrade: null,
        providerRefusal: null,
        intent: p.intent,
        display: {
          prompt: p.intent.prompt,
          settings: p.intent.settings,
          references: [],
          authorizedCreditBudget: 40,
        },
        release: { required: false, permitted: true, refusalCode: null },
      })),
    } as unknown as Props['client'];
    render(
      wrap(
        <JobCenter
          client={browser}
          decisionClient={r.props.decisionClient}
          liveClient={r.props.liveClient}
          presence={r.props.presence!}
          onOpenTarget={vi.fn()}
        />,
      ),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Thử lại y nguyên' }));
    await screen.findByText('Thử lại: đúng những gì đã gửi lần trước');
    expect(screen.getByRole('button', { name: 'Thử lại' })).toBeDisabled();
    expect(r.prepare).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole('button', { name: 'Tôi đã kiểm tra, cho phép tạo yêu cầu mới' }),
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Tôi hiểu nguy cơ trả phí thêm, cho phép yêu cầu mới' }),
    );
    await waitFor(() => expect(screen.getByRole('button', { name: 'Thử lại' })).toBeEnabled());
    expect(r.prepare).not.toHaveBeenCalled();
  });
  it.each(['origin', 'scopeDigest', 'clientRequestId', 'targetKey'])(
    'G4 read validation retains an invalid %s copy and blocks its original target',
    (field) => {
      const record = remember(payload('invalid_' + field));
      const key = Object.keys(localStorage).find((k) => k.startsWith('echoo.pendingLiveEnqueue'))!;
      localStorage.setItem(key, JSON.stringify({ ...record, [field]: 'invalid' }));
      expect(pendingLiveEnqueueStore.list(record.targetKey)).toHaveLength(1);
      expect(pendingLiveEnqueueStore.list(record.targetKey)[0]!.record).toBeNull();
    },
  );
  it('G4 writes only on the Studio loopback origin', () => {
    const original = window;
    vi.stubGlobal('window', { location: { origin: 'https://outside.example' } });
    try {
      expect(() => pendingLiveEnqueueStore.create(payload())).toThrow(
        expect.objectContaining({ code: 'LIVE_RECOVERY_ORIGIN_REFUSED' }),
      );
    } finally {
      vi.stubGlobal('window', original);
    }
  });
  it('keeps explicit Omni 1.2 mode and 15s in the immutable recovery payload', () => {
    const input = payload('approval_omni12');
    input.intent.settings = {
      mediaType: 'video',
      model: 'Omni 1.2 Flash',
      aspectRatio: '9:16',
      resolution: '360p',
      duration: '15s',
      videoMode: 'Ingredients',
      batchCount: 1,
    };
    const record = remember(input);
    expect(pendingLiveEnqueueStore.list(record.targetKey)[0]?.record?.intent).toEqual(input.intent);
    const invalid = JSON.parse(JSON.stringify(input)) as LiveEnqueuePayload;
    Object.assign(invalid.intent.settings, { videoMode: 'unknown' });
    expect(() => pendingLiveEnqueueStore.create(invalid)).toThrow(
      expect.objectContaining({ code: 'LIVE_ENQUEUE_RECOVERY_INVALID' }),
    );
  });
  it('G4 both storage writes denied retain the in-memory payload for an authoritative replay', async () => {
    const r = rig();
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Denied', 'SecurityError');
    });
    const record = remember(payload('approval_memory'));
    expect(pendingLiveEnqueueStore.list(record.targetKey)[0]!.record).toEqual(record);
    await replayPendingLiveEnqueue(r.props.liveClient, record);
    expect(r.enqueue).toHaveBeenCalledWith(payload('approval_memory'));
    expect(pendingLiveEnqueueStore.list(record.targetKey)).toHaveLength(0);
  });
  it('G4a override log retains only the latest 50 decisions and never prompt history', () => {
    for (let i = 0; i < 51; i++) {
      const record = remember(payload('approval_override_' + i));
      pendingLiveEnqueueStore.save({
        ...record,
        status: 'refused_after_ambiguous',
        ambiguousAttempts: 1,
      });
      pendingLiveEnqueueStore.acknowledge(record);
    }
    const log = JSON.parse(localStorage.getItem(LIVE_OVERRIDE_LOG_KEY)!);
    expect(log).toHaveLength(50);
    expect(log.at(-1).approvalRequestId).toBe('approval_override_50');
    expect(JSON.stringify(log)).not.toContain('RECOVERY USER CONTENT');
    expect(pendingLiveEnqueueStore.list()).toHaveLength(0);
  });
});

it('G4a an invalid override log refuses clearing and preserves the unresolved attempt', async () => {
  localStorage.setItem(LIVE_OVERRIDE_LOG_KEY, 'invalid');
  vi.resetModules();
  const fresh = await import('./M06Studio');
  const record = fresh.pendingLiveEnqueueStore.create(payload('approval_invalid_log'));
  records.push({ store: fresh.pendingLiveEnqueueStore, record });
  fresh.pendingLiveEnqueueStore.save({
    ...record,
    status: 'refused_after_ambiguous',
    ambiguousAttempts: 1,
  });
  expect(() => fresh.pendingLiveEnqueueStore.acknowledge(record)).toThrow(
    expect.objectContaining({ code: 'LIVE_OVERRIDE_LOG_INVALID' }),
  );
  expect(fresh.pendingLiveEnqueueStore.list(record.targetKey)).toHaveLength(1);
  expect(localStorage.getItem(LIVE_OVERRIDE_LOG_KEY)).toBe('invalid');
});

describe('Review remediation R1 settled refusal boundary', () => {
  it('F1 a transient failure followed by LIVE_REFERENCE_UNRESOLVED stays locked until the two-step override', async () => {
    const r = rig(),
      record = remember(payload('approval_refused_reference'));
    r.enqueue
      .mockRejectedValueOnce(new Error('transient'))
      .mockRejectedValueOnce(
        new BrowserApplicationError('LIVE_REFERENCE_UNRESOLVED', false, 'Reference changed'),
      );
    await expect(replayPendingLiveEnqueue(r.props.liveClient, record)).rejects.toThrow('transient');
    await expect(replayPendingLiveEnqueue(r.props.liveClient, record)).rejects.toMatchObject({
      code: 'LIVE_REFERENCE_UNRESOLVED',
    });
    expect(pendingLiveEnqueueStore.list(record.targetKey)[0]!.record).toMatchObject({
      status: 'refused_after_ambiguous',
      ambiguousAttempts: 1,
    });
    await expect(
      prepareGenerationApproval({
        client: r.props.client,
        script: r.props.script,
        intent: record.intent,
        target: record.studioTarget!,
        preflightView: { canSubmit: true } as never,
        t: (k) => k,
      }),
    ).rejects.toMatchObject({ code: 'LIVE_ENQUEUE_UNRESOLVED' });
    render(wrap(<GenerationSurface {...r.props} />));
    expect(reviewButton()).toBeDisabled();
    expect(r.prepare).not.toHaveBeenCalled();
    expect(
      screen.queryByRole('button', { name: 'Kiểm tra lại yêu cầu trước' }),
    ).not.toBeInTheDocument();
    fireEvent.click(
      screen.getByRole('button', { name: 'Tôi đã kiểm tra, cho phép tạo yêu cầu mới' }),
    );
    expect(screen.getByText(/Yêu cầu trước vẫn có thể hoàn tất/u)).toBeInTheDocument();
    expect(reviewButton()).toBeDisabled();
    fireEvent.click(
      screen.getByRole('button', { name: 'Tôi hiểu nguy cơ trả phí thêm, cho phép yêu cầu mới' }),
    );
    await waitFor(() => expect(reviewButton()).toBeEnabled());
    await prepareGenerationApproval({
      client: r.props.client,
      script: r.props.script,
      intent: record.intent,
      target: record.studioTarget!,
      preflightView: { canSubmit: true } as never,
      t: (k) => k,
    });
    expect(r.prepare).toHaveBeenCalledOnce();
    expect(JSON.parse(localStorage.getItem(LIVE_OVERRIDE_LOG_KEY)!).at(-1)).toMatchObject({
      approvalRequestId: record.approvalRequestId,
      clientRequestId: record.clientRequestId,
      ambiguousAttempts: 1,
    });
  });
  it('F1 a first LIVE_PROVIDER_PROJECT_BINDING_REQUIRED settled refusal clears the clean attempt', async () => {
    const r = rig(),
      record = remember(payload('approval_clean_binding'));
    r.enqueue.mockRejectedValueOnce(
      new BrowserApplicationError(
        'LIVE_PROVIDER_PROJECT_BINDING_REQUIRED',
        false,
        'Project not bound',
      ),
    );
    await expect(replayPendingLiveEnqueue(r.props.liveClient, record)).rejects.toMatchObject({
      code: 'LIVE_PROVIDER_PROJECT_BINDING_REQUIRED',
    });
    expect(pendingLiveEnqueueStore.list(record.targetKey)).toHaveLength(0);
    await prepareGenerationApproval({
      client: r.props.client,
      script: r.props.script,
      intent: record.intent,
      target: record.studioTarget!,
      preflightView: { canSubmit: true } as never,
      t: (k) => k,
    });
    expect(r.prepare).toHaveBeenCalledOnce();
  });
  it.each([
    [
      'JOB_PERSISTENCE_FAILED',
      new BrowserApplicationError('JOB_PERSISTENCE_FAILED', false, 'Read-back failed'),
    ],
    [
      'REQUEST_REJECTED',
      new BrowserApplicationError('REQUEST_REJECTED', false, 'Unexpected server failure'),
    ],
    [
      'transport',
      new ControlPlaneTransportError('CONTROL_PLANE_UNAVAILABLE', 'Disconnected', true),
    ],
    [
      'non-BrowserApplicationError',
      Object.assign(new Error('Connection failed'), {
        code: 'LIVE_PROVIDER_PROJECT_BINDING_REQUIRED',
      }),
    ],
  ])('F1 %s remains ambiguous with no override until a replay settles', async (name, error) => {
    const r = rig(),
      record = remember(payload('approval_ambiguous_' + name));
    r.enqueue.mockRejectedValueOnce(error);
    await expect(replayPendingLiveEnqueue(r.props.liveClient, record)).rejects.toBe(error);
    expect(pendingLiveEnqueueStore.list(record.targetKey)[0]!.record).toMatchObject({
      status: 'needs_reconciliation',
      ambiguousAttempts: 1,
    });
    render(wrap(<GenerationSurface {...r.props} />));
    expect(reviewButton()).toBeDisabled();
    expect(
      screen.queryByRole('button', { name: 'Tôi đã kiểm tra, cho phép tạo yêu cầu mới' }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Kiểm tra lại yêu cầu trước' })).toBeEnabled();
    expect(r.prepare).not.toHaveBeenCalled();
  });
});
