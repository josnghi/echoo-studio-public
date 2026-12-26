import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BrowserApplicationError } from '../../../packages/loopback-transport/src/browser-client/index';
import type {
  GenerationPreparationView,
  PreparationRequest,
  StudioGenerationPreparationServices,
} from '../../../packages/loopback-transport/src/contracts/generation';
import { GenerationPreparationPanel, PREPARATION_POLL_MS } from './GenerationPreparationPanel';
import { I18nProvider } from './i18n';
import { StudioErrorProvider } from './StudioErrors';

const request: Omit<PreparationRequest, 'clientRequestId'> = {
  expectedIntentDigest: 'a'.repeat(64),
  target: {
    projectId: 'project_synthetic',
    contentId: 'content_synthetic',
    scriptId: 'script_synthetic',
    sceneOrder: 1,
    kind: 'content_result',
    shot: { kind: 'implicit' },
    contentRevision: 1,
    scriptRevision: 1,
    profileRevision: 1,
    draftRevision: 2,
  },
};

function view(overrides: Partial<GenerationPreparationView> = {}): GenerationPreparationView {
  return {
    contractVersion: 1,
    id: 'prep_synthetic',
    revision: 1,
    state: 'queued',
    cancelRequested: false,
    target: request.target,
    createdAt: '2026-11-12T00:00:00.000Z',
    updatedAt: '2026-11-12T00:00:00.000Z',
    expiresAt: null,
    eligibility: 'not_ready',
    refusal: null,
    review: null,
    ...overrides,
  };
}

const readyView = view({
  state: 'ready',
  revision: 3,
  eligibility: 'eligible',
  expiresAt: '2026-11-12T00:10:00.000Z',
  review: {
    binding: { id: 'prep_synthetic', digest: 'b'.repeat(64) },
    intent: {
      prompt: 'Synthetic prepared prompt',
      settings: {
        mediaType: 'video',
        model: 'Omni 1.2 Flash',
        aspectRatio: '9:16',
        resolution: '720p',
        duration: '8s',
        videoMode: 'Ingredients',
        batchCount: 1,
      },
      references: [],
      outputDelivery: 'provider_original',
      authorizedCreditBudget: 100,
    },
    providerProjectId: '12345678-1234-4234-8234-123456789abc',
    providerLinkRevision: 1,
    exactQuote: 20,
    authorizedCeiling: 100,
    preparedAt: '2026-11-12T00:00:00.000Z',
    expiresAt: '2026-11-12T00:10:00.000Z',
  },
});

function renderPanel(
  client: Partial<StudioGenerationPreparationServices>,
  props: { request?: typeof request | null; onReviewRequested?: () => void } = {},
) {
  const onReviewRequested = props.onReviewRequested ?? vi.fn();
  render(
    <I18nProvider locale="vi">
      <StudioErrorProvider locale="vi">
        <GenerationPreparationPanel
          client={client}
          request={props.request === undefined ? request : props.request}
          onReviewRequested={onReviewRequested}
        />
      </StudioErrorProvider>
    </I18nProvider>,
  );
  return { onReviewRequested };
}

const flush = async () => {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
};

beforeEach(() =>
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] }),
);
afterEach(() => vi.useRealTimers());

describe('E2 Chuẩn bị với Flow panel', () => {
  it('explains the zero-Create step and needs a saved draft first', () => {
    renderPanel({ studioGenerationPreparationRequest: vi.fn() }, { request: null });
    expect(
      screen.getByText('Đọc cấu hình và số credit từ Flow; bước này không tạo video.'),
    ).toBeVisible();
    expect(screen.getByText('Hãy Lưu cấu hình trước khi chuẩn bị với Flow.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Chuẩn bị với Flow' })).toBeDisabled();
  });

  it('requests once with a fresh id, polls Get without overlap, then offers review of exact values', async () => {
    const studioGenerationPreparationRequest = vi.fn<
      (input: PreparationRequest) => Promise<GenerationPreparationView>
    >(async () => view());
    let resolveSecond!: (value: GenerationPreparationView) => void;
    const studioGenerationPreparationGet = vi
      .fn<StudioGenerationPreparationServices['studioGenerationPreparationGet']>()
      .mockResolvedValueOnce(view({ state: 'running', revision: 2 }))
      .mockImplementationOnce(() => new Promise((resolve) => (resolveSecond = resolve)));
    const { onReviewRequested } = renderPanel({
      studioGenerationPreparationRequest,
      studioGenerationPreparationGet,
    });
    fireEvent.click(screen.getByRole('button', { name: 'Chuẩn bị với Flow' }));
    await flush();
    expect(studioGenerationPreparationRequest).toHaveBeenCalledOnce();
    const sent = studioGenerationPreparationRequest.mock.calls[0]![0];
    expect(sent.clientRequestId).toMatch(/\S+/u);
    expect(sent.target).toEqual(request.target);
    expect(screen.getByText('Đang chờ Chrome dành cho Echoo rảnh để chuẩn bị.')).toBeVisible();
    await act(async () => {
      vi.advanceTimersByTime(PREPARATION_POLL_MS);
    });
    await flush();
    expect(screen.getByText('Đang chuẩn bị và kiểm tra tư liệu trên Flow…')).toBeVisible();
    await act(async () => {
      vi.advanceTimersByTime(PREPARATION_POLL_MS);
    });
    // The second Get is still pending: no further Get starts while it is in flight.
    await act(async () => {
      vi.advanceTimersByTime(PREPARATION_POLL_MS * 3);
    });
    expect(studioGenerationPreparationGet).toHaveBeenCalledTimes(2);
    await act(async () => resolveSecond(readyView));
    await flush();
    expect(screen.getByText('Đã chuẩn bị. Vui lòng xem lại cấu hình và số credit.')).toBeVisible();
    expect(screen.getByText('Synthetic prepared prompt')).toBeVisible();
    expect(screen.getByText(/Số credit chính xác: 20/u)).toBeVisible();
    // Terminal for polling: no Get after ready.
    await act(async () => {
      vi.advanceTimersByTime(PREPARATION_POLL_MS * 3);
    });
    expect(studioGenerationPreparationGet).toHaveBeenCalledTimes(2);
    expect(studioGenerationPreparationRequest).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Xem lại và yêu cầu duyệt' }));
    expect(onReviewRequested).toHaveBeenCalledWith({
      binding: { id: 'prep_synthetic', digest: 'b'.repeat(64) },
      exactQuote: 20,
      expiresAt: '2026-11-12T00:10:00.000Z',
    });
  });

  it('preserves the class client receiver for Request, Get and Cancel', async () => {
    class ClassClient implements StudioGenerationPreparationServices {
      public readonly requests: PreparationRequest[] = [];
      public readonly reads: Array<{ id: string }> = [];
      public readonly cancellations: Array<{ id: string; expectedRevision: number }> = [];

      public async studioGenerationPreparationRequest(input: PreparationRequest) {
        this.requests.push(input);
        return view();
      }

      public async studioGenerationPreparationGet(input: { id: string }) {
        this.reads.push(input);
        return view({ state: 'running', revision: 2 });
      }

      public async studioGenerationPreparationCancel(input: {
        id: string;
        expectedRevision: number;
      }) {
        this.cancellations.push(input);
        return view({ state: 'cancelled', revision: 3 });
      }
    }
    const client = new ClassClient();
    renderPanel(client);
    fireEvent.click(screen.getByRole('button', { name: 'Chuẩn bị với Flow' }));
    await flush();
    expect(client.requests).toEqual([{ ...request, clientRequestId: expect.any(String) }]);
    expect(screen.getByText('Đang chờ Chrome dành cho Echoo rảnh để chuẩn bị.')).toBeVisible();
    await act(async () => {
      vi.advanceTimersByTime(PREPARATION_POLL_MS);
    });
    await flush();
    expect(client.reads).toEqual([{ id: 'prep_synthetic' }]);
    expect(screen.getByText('Đang chuẩn bị và kiểm tra tư liệu trên Flow…')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Hủy chuẩn bị' }));
    await flush();
    expect(client.cancellations).toEqual([{ id: 'prep_synthetic', expectedRevision: 2 }]);
    expect(screen.getByText('Đã hủy chuẩn bị.')).toBeVisible();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it.each(['request', 'get', 'cancel'] as const)(
    'shows a captured %s failure inside the panel without automatic replay',
    async (operation) => {
      const fail = () => {
        throw new TypeError('Synthetic client failure');
      };
      const client = {
        studioGenerationPreparationRequest: vi.fn(
          operation === 'request' ? fail : async () => view(),
        ),
        studioGenerationPreparationGet: vi.fn(operation === 'get' ? fail : async () => view()),
        studioGenerationPreparationCancel: vi.fn(fail),
      };
      renderPanel(client);
      const panel = within(screen.getByRole('region', { name: 'Chuẩn bị với Flow' }));
      fireEvent.click(panel.getByRole('button', { name: 'Chuẩn bị với Flow' }));
      await flush();
      if (operation === 'get') {
        await act(async () => {
          vi.advanceTimersByTime(PREPARATION_POLL_MS);
        });
        await flush();
      } else if (operation === 'cancel') {
        fireEvent.click(panel.getByRole('button', { name: 'Hủy chuẩn bị' }));
        await flush();
      }
      expect(panel.getByRole('alert')).toHaveTextContent(
        'Không thể hoàn tất chuẩn bị với Flow. Xem thông báo lỗi để biết chi tiết.',
      );
      expect(screen.getByText('Synthetic client failure')).toBeVisible();
      const failedCall = {
        request: client.studioGenerationPreparationRequest,
        get: client.studioGenerationPreparationGet,
        cancel: client.studioGenerationPreparationCancel,
      }[operation];
      expect(failedCall).toHaveBeenCalledOnce();
      await act(async () => {
        vi.advanceTimersByTime(PREPARATION_POLL_MS * 5);
      });
      expect(failedCall).toHaveBeenCalledOnce();
      if (operation === 'request') {
        client.studioGenerationPreparationRequest.mockImplementation(async () => view());
        fireEvent.click(panel.getByRole('button', { name: 'Chuẩn bị với Flow' }));
        await flush();
        expect(panel.queryByRole('alert')).not.toBeInTheDocument();
        expect(panel.getByText('Đang chờ Chrome dành cho Echoo rảnh để chuẩn bị.')).toBeVisible();
      }
    },
  );

  it.each(['CONTROL_PLANE_UNAUTHORIZED', 'CSRF_REJECTED'])(
    '%s on Request shows Tải lại phiên and is never replayed',
    async (code) => {
      const studioGenerationPreparationRequest = vi.fn(async () => {
        throw new BrowserApplicationError(code, false, 'Synthetic session refusal');
      });
      renderPanel({ studioGenerationPreparationRequest });
      fireEvent.click(screen.getByRole('button', { name: 'Chuẩn bị với Flow' }));
      await flush();
      expect(screen.getByRole('button', { name: 'Tải lại phiên' })).toBeVisible();
      await act(async () => {
        vi.advanceTimersByTime(PREPARATION_POLL_MS * 5);
      });
      expect(studioGenerationPreparationRequest).toHaveBeenCalledOnce();
    },
  );

  it('a 403 during Get stops polling and shows Tải lại phiên', async () => {
    const studioGenerationPreparationGet = vi.fn(async () => {
      throw new BrowserApplicationError('CSRF_REJECTED', false, 'Synthetic CSRF');
    });
    renderPanel({
      studioGenerationPreparationRequest: vi.fn(async () => view()),
      studioGenerationPreparationGet,
    });
    fireEvent.click(screen.getByRole('button', { name: 'Chuẩn bị với Flow' }));
    await flush();
    await act(async () => {
      vi.advanceTimersByTime(PREPARATION_POLL_MS);
    });
    await flush();
    expect(screen.getByRole('button', { name: 'Tải lại phiên' })).toBeVisible();
    await act(async () => {
      vi.advanceTimersByTime(PREPARATION_POLL_MS * 5);
    });
    expect(studioGenerationPreparationGet).toHaveBeenCalledOnce();
  });

  it('cancel sends the current revision once and waits for acknowledged cleanup', async () => {
    const studioGenerationPreparationCancel = vi.fn(async () =>
      view({ state: 'running', revision: 3, cancelRequested: true }),
    );
    renderPanel({
      studioGenerationPreparationRequest: vi.fn(async () =>
        view({ state: 'running', revision: 2 }),
      ),
      studioGenerationPreparationGet: vi.fn(
        () => new Promise<GenerationPreparationView>(() => undefined),
      ),
      studioGenerationPreparationCancel,
    });
    fireEvent.click(screen.getByRole('button', { name: 'Chuẩn bị với Flow' }));
    await flush();
    fireEvent.click(screen.getByRole('button', { name: 'Hủy chuẩn bị' }));
    await flush();
    expect(studioGenerationPreparationCancel).toHaveBeenCalledWith({
      id: 'prep_synthetic',
      expectedRevision: 2,
    });
    expect(screen.getByText('Đang dừng chuẩn bị và đóng tab của Echoo…')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Hủy chuẩn bị' })).toBeDisabled();
  });

  it.each([
    [
      view({ state: 'ready', eligibility: 'expired', refusal: { code: 'PREPARATION_EXPIRED' } }),
      /đã hết hạn/u,
    ],
    [
      view({
        state: 'refused',
        eligibility: 'invalidated',
        refusal: { code: 'PREPARATION_DURATION_DERIVED_MISMATCH' },
      }),
      /suy ra thời lượng khác/u,
    ],
    [
      view({
        state: 'refused',
        eligibility: 'invalidated',
        refusal: { code: 'PREPARATION_REFERENCE_PROVENANCE_REQUIRED' },
      }),
      /nguồn ảnh đính kèm/u,
    ],
    [
      view({
        state: 'refused',
        eligibility: 'invalidated',
        refusal: { code: 'CHROME_NOT_ECHOO_OWNED' },
      }),
      /chưa được xác minh là Chrome dành cho Echoo/u,
    ],
    [
      view({ state: 'running', refusal: { code: 'PREPARATION_CLEANUP_UNCONFIRMED' } }),
      /Chưa xác nhận đóng tab và nhả Chrome an toàn/u,
    ],
  ])('shows the named state %#, with no approval control', async (shown, copy) => {
    renderPanel({
      studioGenerationPreparationRequest: vi.fn(async () => shown),
      studioGenerationPreparationGet: vi.fn(
        () => new Promise<GenerationPreparationView>(() => undefined),
      ),
    });
    fireEvent.click(screen.getByRole('button', { name: 'Chuẩn bị với Flow' }));
    await flush();
    expect(screen.getByText(copy)).toBeVisible();
    expect(
      screen.queryByRole('button', { name: 'Xem lại và yêu cầu duyệt' }),
    ).not.toBeInTheDocument();
  });

  it('renders nothing when the client has no Prepare capability', () => {
    const { container } = render(
      <I18nProvider locale="vi">
        <StudioErrorProvider locale="vi">
          <GenerationPreparationPanel client={{}} request={request} onReviewRequested={vi.fn()} />
        </StudioErrorProvider>
      </I18nProvider>,
    );
    expect(container).toBeEmptyDOMElement();
  });
});

describe('E2 prepared binding through the existing approval and start helpers', () => {
  const intent = readyView.review!.intent;
  const binding = readyView.review!.binding;

  it('a reviewed preparation sends its binding and exact quote; an ordinary request sends neither', async () => {
    vi.useRealTimers();
    const { prepareGenerationApproval } = await import('./M06Studio');
    const approvalsPrepare = vi.fn(async (input: unknown) => input);
    const client = {
      preflightRun: vi.fn(async () => ({
        id: 'report_synthetic',
        verdict: 'ready',
        profileRevision: 1,
        requiredCapabilities: [],
        estimatedCredits: 0,
      })),
      approvalsPrepare,
    } as never;
    const base = {
      client,
      script: { id: 'script_synthetic', revision: 1, scenes: [{ order: 1 }] } as never,
      intent,
      preflightView: { canSubmit: true } as never,
      t: ((key: string) => key) as never,
    };
    await prepareGenerationApproval({
      ...base,
      preparation: { binding, exactQuote: 20, expiresAt: '2026-11-12T00:10:00.000Z' },
    });
    expect(approvalsPrepare).toHaveBeenLastCalledWith(
      expect.objectContaining({
        preparation: binding,
        summary: expect.objectContaining({ estimatedCredits: 20 }),
      }),
    );
    await prepareGenerationApproval(base);
    expect(approvalsPrepare.mock.calls.at(-1)?.[0]).not.toHaveProperty('preparation');
  });

  it('the pending-enqueue scope digest is unchanged without a preparation and distinct with one', async () => {
    vi.useRealTimers();
    const { liveEnqueueScopeDigest } = await import('./M06Studio');
    const payload = {
      scriptId: 'script_synthetic',
      intent,
    };
    const legacy = liveEnqueueScopeDigest(payload, 'http://127.0.0.1:4000');
    expect(liveEnqueueScopeDigest({ ...payload }, 'http://127.0.0.1:4000')).toBe(legacy);
    expect(
      liveEnqueueScopeDigest({ ...payload, preparation: binding }, 'http://127.0.0.1:4000'),
    ).not.toBe(legacy);
  });
});

describe("Production mode: one-click acceptance of Flow's derived length", () => {
  it("shows Flow's length, saves it on one click and prepares again with the new draft", async () => {
    const refused = view({
      state: 'refused',
      eligibility: 'invalidated',
      refusal: { code: 'PREPARATION_DURATION_DERIVED_MISMATCH', observedDuration: '10s' },
    });
    const studioGenerationPreparationRequest = vi
      .fn<(input: PreparationRequest) => Promise<GenerationPreparationView>>()
      .mockResolvedValueOnce(refused)
      .mockResolvedValueOnce(view());
    const onAcceptDuration = vi.fn(async () => true);
    const saved = { ...request, target: { ...request.target, draftRevision: 3 } };
    const client = {
      studioGenerationPreparationRequest,
      studioGenerationPreparationGet: vi.fn(
        () => new Promise<GenerationPreparationView>(() => undefined),
      ),
    };
    const ui = (current: typeof request) => (
      <I18nProvider locale="vi">
        <StudioErrorProvider locale="vi">
          <GenerationPreparationPanel
            client={client}
            request={current}
            onReviewRequested={vi.fn()}
            savedDuration="8s"
            onAcceptDuration={onAcceptDuration}
          />
        </StudioErrorProvider>
      </I18nProvider>
    );
    const { rerender } = render(ui(request));
    fireEvent.click(screen.getByRole('button', { name: 'Chuẩn bị với Flow' }));
    await flush();
    expect(screen.getByText(/Flow đang suy ra thời lượng 10s, khác 8s đã lưu/u)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Dùng 10s và chuẩn bị lại' }));
    await flush();
    expect(onAcceptDuration).toHaveBeenCalledWith('10s');
    // The saved draft arrives as a new request; exactly one new Prepare follows it.
    rerender(ui(saved));
    await flush();
    expect(studioGenerationPreparationRequest).toHaveBeenCalledTimes(2);
    expect(studioGenerationPreparationRequest.mock.calls[1]![0].target.draftRevision).toBe(3);
  });
});

describe('Live 2026-11-13: an approved prepared start reaches the enqueue with its binding', () => {
  it('startApprovedGeneration sends the preparation pair through pending-enqueue recovery', async () => {
    vi.useRealTimers();
    const { startApprovedGeneration } = await import('./M06Studio');
    const binding = readyView.review!.binding;
    const approvalsDecide = vi.fn(async () => ({}));
    const liveJobsEnqueue = vi.fn(async (input: unknown) => ({ id: 'job_synthetic', input }));
    const job = await startApprovedGeneration({
      decisionClient: { approvalsDecide } as never,
      liveClient: { liveJobsEnqueue } as never,
      script: { id: 'script_synthetic' } as never,
      approval: { id: 'approval_prepared_start', revision: 1 } as never,
      presence: null,
      intent: readyView.review!.intent,
      target: {
        kind: 'content_result',
        projectId: 'project_synthetic',
        contentId: 'content_synthetic',
        sceneOrder: 1,
      },
      preparation: binding,
    });
    expect(job).toMatchObject({ id: 'job_synthetic' });
    expect(liveJobsEnqueue).toHaveBeenCalledWith(expect.objectContaining({ preparation: binding }));
  });
});
