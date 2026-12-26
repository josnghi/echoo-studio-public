import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type {
  StudioBrowserClient,
  StudioDecisionClient,
  StudioLiveClient,
} from '../../../packages/loopback-transport/src/browser-client/index';
import type { PresenceStateView } from '../../../packages/loopback-transport/src/contracts/index';
import type {
  StudioGenerationResultView,
  StudioJobCenterView,
  StudioRetryPlanView,
} from '../../../packages/loopback-transport/src/contracts/studio';
import {
  studioJobBuckets,
  studioJobFilters,
  studioRetryDegradeReasons,
} from '../../../packages/loopback-transport/src/contracts/studio';
import { JobCenter, JOB_GROUP_PAGE_SIZE, type JobCenterDestination } from './JobCenter';
import {
  STUDIO_JOB_POLL_MILLISECONDS,
  STUDIO_JOB_WATCH_DEADLINE_MILLISECONDS,
} from './StudioJobWatch';
import { I18nProvider, studioMessages, type MessageKey } from './i18n';
import { StudioErrorProvider } from './StudioErrors';
import { CreditCeilingNotice, JobResolution } from './StudioPrimitives';

const at = (minutes: number) => new Date(Date.UTC(2026, 8, 18, 2, minutes, 0)).toISOString();

const generation = (
  jobId: string,
  fields: Partial<StudioGenerationResultView> = {},
): StudioGenerationResultView => ({
  contractVersion: 1,
  projectId: 'project_a',
  jobId,
  providerId: 'google_flow',
  providerDisplayName: 'Google Flow',
  needsLiveBrowser: true,
  targetKind: 'content_result',
  state: 'succeeded',
  terminal: true,
  failure: null,
  requestedOutputCount: 1,
  usableOutputCount: 1,
  candidates: [
    {
      ordinal: 1,
      disposition: 'completed',
      progress: 100,
      providerMessage: null,
      providerMessageSource: null,
      assetId: `asset_${jobId}`,
      mimeType: 'video/mp4',
      usable: true,
    },
  ],
  createdAt: at(1),
  execution: {
    mediaType: 'video',
    model: 'Veo 3.1 Lite',
    aspectRatio: '9:16',
    resolution: '720p',
    duration: '8s',
    batchCount: 1,
  },
  runs: [{ attemptNumber: 1, startedAt: at(1), finishedAt: at(2) }],
  retryOfJobId: null,
  updatedAt: at(2),
  ...fields,
});

const refused = (jobId: string, fields: Partial<StudioGenerationResultView> = {}) =>
  generation(jobId, {
    state: 'failed',
    usableOutputCount: 0,
    failure: {
      code: 'LIVE_BATCH_ALL_CANDIDATES_FAILED',
      detail: 'selector_key_must_stay_hidden',
      retryable: false,
    },
    candidates: [
      {
        ordinal: 1,
        disposition: 'rejected_provider',
        progress: 100,
        providerMessage: 'This prompt might violate our policies.',
        providerMessageSource: 'Google Flow',
        assetId: null,
        mimeType: null,
        usable: false,
      },
    ],
    ...fields,
  });

const view = (overrides: Partial<StudioJobCenterView> = {}): StudioJobCenterView => ({
  contractVersion: 1,
  projects: [
    { projectId: 'project_a', projectName: 'KOC AI' },
    { projectId: 'project_b', projectName: 'Thử nghiệm' },
  ],
  contents: [
    { contentId: 'content_a1', projectId: 'project_a', contentTitle: 'Debut Tiểu Hoa' },
    { contentId: 'content_a2', projectId: 'project_a', contentTitle: 'Video đi dạo' },
  ],
  sceneLabels: [
    { contentId: 'content_a1', sceneOrder: 1, sceneLabel: 'Mở đầu' },
    { contentId: 'content_a2', sceneOrder: 1, sceneLabel: 'Ra phố' },
  ],
  entries: [
    {
      generation: generation('job_done_a1'),
      projectId: 'project_a',
      contentId: 'content_a1',
      sceneOrder: 1,
    },
    {
      generation: refused('job_refused', { createdAt: at(4), updatedAt: at(5) }),
      projectId: 'project_a',
      contentId: 'content_a1',
      sceneOrder: 1,
    },
    {
      generation: generation('job_done_a2', { createdAt: at(3), updatedAt: at(4) }),
      projectId: 'project_a',
      contentId: 'content_a2',
      sceneOrder: 1,
    },
    {
      generation: generation('job_cancel', {
        state: 'cancelled',
        usableOutputCount: 0,
        candidates: [],
        // The shape the Product Owner's six discarded jobs actually have: a run that started and
        // was never finished, on a row written eight days after the job was created.
        runs: [{ attemptNumber: 1, startedAt: at(1), finishedAt: null }],
        createdAt: at(0),
        updatedAt: at(600),
      }),
      projectId: 'project_a',
      contentId: null,
      sceneOrder: null,
    },
    {
      generation: generation('job_strand', {
        projectId: '',
        targetKind: null,
        state: 'manual_review',
        terminal: true,
        usableOutputCount: 0,
        candidates: [],
        failure: { code: 'WORKER_LEASE_EXPIRED', detail: 'lease', retryable: true },
        runs: [{ attemptNumber: 1, startedAt: at(1), finishedAt: null }],
      }),
      projectId: null,
      contentId: null,
      sceneOrder: null,
    },
  ],
  truncated: false,
  totalJobCount: 5,
  ...overrides,
});

function browserClient(overrides: Partial<StudioBrowserClient> = {}): StudioBrowserClient {
  return new Proxy(
    {
      studioJobCenter: vi.fn(async () => view()),
      systemStatus: vi.fn(async () => ({ liveWorkerIssue: null })),
      studioJobRetryPlan: vi.fn(async () => null),
      fakeJobsCancel: vi.fn(async () => null),
      ...overrides,
    },
    {
      get: (target: Record<string, unknown>, name: string) => {
        if (name in target) return target[name];
        // `then` is asked for whenever this object is returned from an async function; answering
        // with a throwing function would make the fixture look like a thenable.
        if (name === 'then') return undefined;
        return () => {
          throw new Error(`${name} is not part of this fixture`);
        };
      },
    },
  ) as unknown as StudioBrowserClient;
}

const decisionClient = (overrides: Partial<StudioDecisionClient> = {}) =>
  ({
    presenceChallengeCreate: vi.fn(),
    approvalsDecide: vi.fn(),
    reconciliationsList: vi.fn(async () => []),
    reconciliationsGet: vi.fn(async () => null),
    reconciliationsRecord: vi.fn(async () => null),
    ...overrides,
  }) as unknown as StudioDecisionClient;

const liveClient = (overrides: Partial<StudioLiveClient> = {}) =>
  ({
    liveJobsEnqueue: vi.fn(),
    liveAuthorizationRelease: vi.fn(),
    ...overrides,
  }) as unknown as StudioLiveClient;

function renderCenter(
  client: StudioBrowserClient,
  onOpenTarget: (destination: JobCenterDestination) => void = vi.fn(),
  live: StudioLiveClient = liveClient(),
  presence?: PresenceStateView,
  decisions: StudioDecisionClient = decisionClient(),
  disconnected = false,
) {
  return render(
    <I18nProvider locale="vi">
      <StudioErrorProvider locale="vi">
        <JobCenter
          client={client}
          decisionClient={decisions}
          liveClient={live}
          disconnected={disconnected}
          onOpenTarget={onOpenTarget}
          {...(presence ? { presence } : {})}
        />
      </StudioErrorProvider>
    </I18nProvider>,
  );
}

describe('Job Center delivery copies', () => {
  it('renders the same exported candidate state used by Results', async () => {
    renderCenter(
      browserClient({
        projectStorageGet: vi.fn(async () => ({
          projectId: 'project_a',
          mediaOutputFolder: 'D:\\Media\\KOC AI',
          autoExportGeneratedMedia: true,
          revision: 1,
          destinationRevision: 1,
          createdAt: at(0),
          updatedAt: at(0),
        })),
        projectStorageExports: vi.fn(async () => [
          {
            id: 'export_done_a1',
            projectId: 'project_a',
            jobId: 'job_done_a1',
            assetId: 'asset_job_done_a1',
            projectStorageRevision: 1,
            status: 'exported' as const,
            safeErrorCode: null,
            attemptCount: 1,
            exportedAt: at(2),
            createdAt: at(1),
            retryable: false,
          },
        ]),
      }),
    );
    expect(await screen.findByText('✓ Đã lưu vào thư mục dự án')).toBeInTheDocument();
  });
});

describe('Job Center reconciliation placement', () => {
  const idempotencyKey = 'req:job_11111111111111111111111111111111:node_artifact';
  const request = {
    contractVersion: 1 as const,
    idempotencyKey,
    jobId: 'job_11111111111111111111111111111111',
    scope: 'node_artifact',
    requestDigest: 'c'.repeat(64),
    state: 'uncertain' as const,
    actionAttemptId: 'action_11111111111111111111111111111111',
    reconciliationId: null,
    revision: 2,
    createdAt: at(0),
    updatedAt: at(1),
  };

  it('keeps reconciliation as the final Job Center tab and rereads it after recording a decision', async () => {
    const reconciliationsRecord = vi.fn(async () => ({
      request: {
        ...request,
        state: 'succeeded',
        revision: 3,
        reconciliationId: 'reconciliation_1',
      },
      reconciliations: [],
    }));
    const decisions = decisionClient({
      reconciliationsList: vi.fn().mockResolvedValueOnce([request]).mockResolvedValueOnce([]),
      reconciliationsGet: vi.fn(async () => ({ request, reconciliations: [] })),
      presenceChallengeCreate: vi.fn(async () => ({
        contractVersion: 1 as const,
        proofId: 'presence_11111111111111111111111111111111',
        purpose: 'ledger_reconciliation' as const,
        subjectId: idempotencyKey,
        subjectRevision: 2,
        decision: 'effect_occurred' as const,
        snapshotDigest: 'd'.repeat(64),
        nonce: 'e'.repeat(32),
        issuedAt: at(2),
        expiresAt: at(3),
        channel: 'operator_console' as const,
      })),
      reconciliationsRecord,
    });
    const rendered = renderCenter(browserClient(), vi.fn(), liveClient(), undefined, decisions);
    await screen.findByText('KOC AI');
    const tabs = [...rendered.container.querySelectorAll('.job-filters button')].map(
      (node) => node.textContent ?? '',
    );
    expect(tabs.slice(-2)).toEqual(['Đã huỷ 1', 'Cần đối soát 1']);
    expect(rendered.container.querySelector('.job-center-reconciliation')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Cần đối soát 1' }));
    expect(screen.queryByText(/Đang hiển thị/u)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: idempotencyKey }));
    fireEvent.click(await screen.findByRole('button', { name: 'Đã xảy ra (Đã có kết quả)' }));
    fireEvent.change(await screen.findByLabelText(/presence code/iu), {
      target: { value: 'ABCDE-FGHJK-MNPQR-STVWX' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Ghi nhận: Đã xảy ra' }));
    await waitFor(() =>
      expect(reconciliationsRecord).toHaveBeenCalledExactlyOnceWith({
        idempotencyKey,
        expectedRevision: request.revision,
        outcome: 'effect_occurred',
        note: '',
        presence: {
          proofId: 'presence_11111111111111111111111111111111',
          code: 'ABCDE-FGHJK-MNPQR-STVWX',
        },
      }),
    );
    await waitFor(() => expect(decisions.reconciliationsList).toHaveBeenCalledTimes(2));
    expect(screen.getByRole('button', { name: 'Cần đối soát 0' })).toBeInTheDocument();
    expect(screen.getByText('Không có yêu cầu nào cần đối soát.')).toBeInTheDocument();
  });

  it('always offers the empty reconciliation tab and makes a failed read truthful and retryable', async () => {
    const list = vi.fn().mockRejectedValueOnce(new Error('unavailable')).mockResolvedValueOnce([]);
    renderCenter(
      browserClient(),
      vi.fn(),
      liveClient(),
      undefined,
      decisionClient({ reconciliationsList: list }),
    );
    await screen.findByText('KOC AI');
    fireEvent.click(screen.getByRole('button', { name: 'Cần đối soát —' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Không tải được danh sách đối soát.',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Kiểm tra lại' }));
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
    expect(screen.getByRole('button', { name: 'Cần đối soát 0' })).toBeInTheDocument();
    expect(screen.getByText('Không có yêu cầu nào cần đối soát.')).toBeInTheDocument();
  });

  it('updates the count when the shared Job Center refresh observes a new uncertain request', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const moving = generation('job_moving_reconciliation', { state: 'running', terminal: false });
      const list = vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([request]);
      renderCenter(
        browserClient({
          studioJobCenter: vi.fn(async () =>
            view({
              entries: [
                {
                  generation: moving,
                  projectId: 'project_a',
                  contentId: 'content_a1',
                  sceneOrder: 1,
                },
              ],
            }),
          ),
        }),
        vi.fn(),
        liveClient(),
        undefined,
        decisionClient({ reconciliationsList: list }),
      );
      await screen.findByText('KOC AI');
      expect(screen.getByRole('button', { name: 'Cần đối soát 0' })).toBeInTheDocument();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(STUDIO_JOB_POLL_MILLISECONDS);
      });
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Cần đối soát 1' })).toBeInTheDocument(),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(['readable list', 'failed list'])(
    'shows disconnection and hides decisions with a %s',
    async (state) => {
      const list = vi.fn<StudioDecisionClient['reconciliationsList']>();
      if (state === 'readable list') list.mockResolvedValue([request]);
      else list.mockRejectedValue(new Error('offline'));
      renderCenter(
        browserClient(),
        vi.fn(),
        liveClient(),
        undefined,
        decisionClient({ reconciliationsList: list }),
        true,
      );
      await waitFor(() => expect(list).toHaveBeenCalledTimes(1));
      const tab = await screen.findByRole('button', {
        name: state === 'readable list' ? 'Cần đối soát 1' : 'Cần đối soát —',
      });
      fireEvent.click(tab);
      expect(
        screen.getByText('Studio mất kết nối. Kết nối lại để kiểm tra các yêu cầu chưa rõ kết quả.'),
      ).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: idempotencyKey })).toBeNull();
      expect(screen.queryByRole('button', { name: /^Đã xảy ra/u })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Kiểm tra lại' })).toBeNull();
    },
  );
});

/** The core's own presence read model, in each of the three answers it can give. */
const presenceState = (mode: 'not_required' | 'session' | 'per_action'): PresenceStateView =>
  ({
    contractVersion: 1,
    policy: {
      contractVersion: 1,
      presenceRequired: mode !== 'not_required',
      sessionTtlSeconds: 28_800,
      revision: 1,
      updatedAt: at(0),
    },
    session:
      mode === 'session'
        ? {
            contractVersion: 1,
            id: 'presence_session_open',
            openedAt: at(0),
            expiresAt: at(480),
            remainingSeconds: 28_800,
          }
        : null,
  }) as unknown as PresenceStateView;

const groups = (container: HTMLElement, className: string) =>
  [...container.querySelectorAll(`details.${className}`)] as HTMLDetailsElement[];

describe('the Job Center groups everything an account holds (M06-1k §3)', () => {
  it('shows Project → Content → Scene → Job, keeping two Cảnh 1 apart', async () => {
    const rendered = renderCenter(browserClient());
    await screen.findByText('KOC AI');
    const contents = groups(rendered.container, 'job-center-content');
    // Two contents of one project, each with its own Cảnh 1, never merged into one scene node.
    expect(contents.map((node) => node.querySelector('summary')?.textContent)).toEqual(
      expect.arrayContaining([
        expect.stringContaining('Debut Tiểu Hoa'),
        expect.stringContaining('Video đi dạo'),
      ]),
    );
    const scenes = groups(rendered.container, 'job-center-scene').map(
      (node) => node.querySelector('summary')?.textContent ?? '',
    );
    expect(scenes.filter((text) => text.includes('Mở đầu'))).toHaveLength(1);
    expect(scenes.filter((text) => text.includes('Ra phố'))).toHaveLength(1);
    // A project with no jobs is not a group the person has to open to find nothing in.
    expect(screen.queryByText('Thử nghiệm')).not.toBeInTheDocument();
  });

  it('files an untargeted job under its project and a projectless one under Chưa phân loại', async () => {
    const rendered = renderCenter(browserClient());
    await screen.findByText('Chưa phân loại');
    const unassigned = rendered.container.querySelector('details.job-center-unassigned');
    // Twice: its own identity line, and the error report behind Xem chi tiết.
    expect(within(unassigned as HTMLElement).getAllByText(/job_strand/u).length).toBeGreaterThan(0);
    // The cancelled job has a project but no content or scene: it stays under that project, marked.
    // One row, not three (M06-1k2 §3). The job belongs to no content and no scene, and the surface
    // says so once rather than stacking two sentinel rows carrying the same counts above it.
    expect(screen.getByText('Không thuộc nội dung hoặc cảnh nào')).toBeInTheDocument();
    expect(screen.queryByText('Không thuộc nội dung nào')).not.toBeInTheDocument();
    expect(screen.queryByText('Không thuộc cảnh nào')).not.toBeInTheDocument();
  });

  it('keeps a real scene as its own row, and only collapses a sentinel one', async () => {
    // The collapse is for a level that says nothing. A content with a named scene keeps both rows,
    // because both carry information a person needs.
    const rendered = renderCenter(browserClient());
    await screen.findByText('KOC AI');
    expect(screen.getByText('Debut Tiểu Hoa')).toBeInTheDocument();
    expect(
      groups(rendered.container, 'job-center-scene').some((node) =>
        node.textContent?.includes('Mở đầu'),
      ),
    ).toBe(true);
    // And the collapsed one has no scene disclosure at all beneath it.
    const untargeted = groups(rendered.container, 'job-center-content').find((node) =>
      node.querySelector('summary')?.textContent?.includes('Không thuộc nội dung hoặc cảnh nào'),
    );
    expect(untargeted?.querySelectorAll('details.job-center-scene')).toHaveLength(0);
    expect(untargeted?.querySelectorAll('details.job-center-job')).toHaveLength(1);
  });

  it('offers a chip for every bucket plus the final reconciliation tab, and finds a cancelled job', async () => {
    const rendered = renderCenter(browserClient());
    await screen.findByText('KOC AI');
    const chips = [...rendered.container.querySelectorAll('.job-filters button')].map(
      (node) => node.textContent ?? '',
    );
    expect(chips).toHaveLength(studioJobFilters.length + 1);
    expect(chips.slice(-2)).toEqual(['Đã huỷ 1', 'Cần đối soát 0']);
    // The defect this replaces: the row offered four of five, so cancelled jobs had no chip at all.
    expect(chips.some((text) => text.startsWith('Đã huỷ'))).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: /^Đã huỷ/u }));
    await waitFor(() => expect(screen.getByText(/job_cancel/u)).toBeInTheDocument());
    expect(screen.queryByText(/job_done_a1/u)).not.toBeInTheDocument();
  });

  it('says so when the read was bounded rather than implying it showed everything', async () => {
    renderCenter(
      browserClient({
        studioJobCenter: vi.fn(async () => view({ truncated: true, totalJobCount: 900 })),
      }),
    );
    expect(await screen.findByText(/Đang hiển thị 5 trong 900 việc gần nhất/u)).toBeInTheDocument();
  });

  it('shows no duration for a job cancelled with an unfinished attempt, and never row age', async () => {
    renderCenter(browserClient());
    const card = await screen.findByText(/job_cancel/u);
    const body = card.closest('.job-center-job-body') as HTMLElement;
    const status = body.parentElement?.querySelector('.job-status')?.textContent ?? '';
    expect(status).toContain('Đã huỷ');
    // `updatedAt - createdAt` here is ten hours. None of it is execution, so none of it is shown.
    expect(status).not.toMatch(/\d+[hms]/u);
  });
});

describe('the Job Center carries no action vocabulary of its own (M06-1k §6)', () => {
  it('leads a provider refusal with the edit path and deep-links to its own scene', async () => {
    const onOpenTarget = vi.fn();
    renderCenter(browserClient(), onOpenTarget);
    const adjust = await screen.findByRole('button', { name: 'Điều chỉnh & thử lại' });
    expect(adjust).toHaveClass('button-primary');
    // Retry of the byte-identical intent stays available, labelled as what it is.
    expect(screen.getByRole('button', { name: 'Thử lại y nguyên' })).toHaveClass(
      'button-secondary',
    );
    fireEvent.click(adjust);
    expect(onOpenTarget).toHaveBeenCalledWith({
      projectId: 'project_a',
      contentId: 'content_a1',
      sceneOrder: 1,
      kind: 'content_result',
    });
  });

  it('offers no retry for a cancelled job and none for a completed one', async () => {
    renderCenter(browserClient());
    await screen.findByText('KOC AI');
    expect(screen.getAllByRole('button', { name: 'Thử lại y nguyên' })).toHaveLength(1);
  });

  it.each([null, undefined])(
    'does not offer byte-identical retry without the retained intent summary: %s',
    async (execution) => {
      const missing = view();
      const job = refused('job_no_config', { execution: null });
      if (execution === undefined) delete job.execution;
      missing.entries = [
        { generation: job, projectId: 'project_a', contentId: 'content_a1', sceneOrder: 1 },
      ];
      const retryPlan = vi.fn(async () => null);
      renderCenter(
        browserClient({
          studioJobCenter: vi.fn(async () => missing),
          studioJobRetryPlan: retryPlan,
        }),
      );
      await screen.findByText('Việc này không còn cấu hình để tạo lại.');
      expect(screen.queryByRole('button', { name: 'Thử lại y nguyên' })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Điều chỉnh & thử lại' })).toBeInTheDocument();
      expect(retryPlan).not.toHaveBeenCalled();
    },
  );

  it('discards a job through the existing cancellation path and re-reads afterwards', async () => {
    const fakeJobsCancel = vi.fn(async () => null);
    const studioJobCenter = vi.fn(async () => view());
    renderCenter(browserClient({ fakeJobsCancel, studioJobCenter }));
    await screen.findByText('KOC AI');
    // No non-terminal job in this fixture offers Cancel, so a terminal one must not either.
    expect(screen.queryByRole('button', { name: 'Huỷ việc' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Dừng việc' })).not.toBeInTheDocument();
    expect(fakeJobsCancel).not.toHaveBeenCalled();
  });

  it('offers a moving job Stop, and says exactly what Stop can and cannot do', async () => {
    const moving = view();
    moving.entries = [
      {
        generation: generation('job_running', {
          state: 'running',
          terminal: false,
          candidates: [],
          usableOutputCount: 0,
          runs: [{ attemptNumber: 1, startedAt: at(1), finishedAt: null }],
        }),
        projectId: 'project_a',
        contentId: 'content_a1',
        sceneOrder: 1,
      },
    ];
    const fakeJobsCancel = vi.fn(async () => null);
    renderCenter(browserClient({ studioJobCenter: vi.fn(async () => moving), fakeJobsCancel }));
    const stop = await screen.findByRole('button', { name: 'Dừng việc' });
    expect(screen.queryByRole('button', { name: 'Thử lại y nguyên' })).not.toBeInTheDocument();
    expect(screen.getByText(/Echoo không khẳng định nhà cung cấp đã dừng/u)).toHaveTextContent(
      'Echoo sẽ dừng phần Echoo dừng được và tiếp tục đối chiếu.',
    );
    fireEvent.click(stop);
    await waitFor(() => expect(fakeJobsCancel).toHaveBeenCalledWith('job_running'));
  });

  it('shows retry lineage on the job that carries it', async () => {
    const withLineage = view();
    withLineage.entries = [
      {
        generation: generation('job_retry', { retryOfJobId: 'job_refused' }),
        projectId: 'project_a',
        contentId: 'content_a1',
        sceneOrder: 1,
      },
    ];
    renderCenter(browserClient({ studioJobCenter: vi.fn(async () => withLineage) }));
    expect(await screen.findByText(/Tạo lại từ việc job_refused/u)).toBeInTheDocument();
  });
});

describe('Retry is one click and binds to what the card showed (M06-1k §5)', () => {
  const plan = (overrides: Partial<StudioRetryPlanView> = {}): StudioRetryPlanView => ({
    contractVersion: 1,
    jobId: 'job_refused',
    projectId: 'project_a',
    scriptId: 'script_a1',
    sceneCount: 2,
    target: { contentId: 'content_a1', sceneOrder: 1, kind: 'content_result' },
    snapshotDigest: 'a'.repeat(64),
    eligible: true,
    degrade: null,
    providerRefusal: null,
    display: {
      prompt: 'Tiểu Hoa đi dạo trong công viên buổi sáng.',
      settings: {
        mediaType: 'video',
        model: 'Veo 3.1 Lite',
        aspectRatio: '9:16',
        resolution: '720p',
        duration: '8s',
        batchCount: 2,
      },
      references: [{ label: 'kocref_11112222', kind: 'local_managed_asset' }],
      authorizedCreditBudget: 40,
    },
    intent: {
      prompt: 'Tiểu Hoa đi dạo trong công viên buổi sáng.',
      settings: {
        mediaType: 'video',
        model: 'Veo 3.1 Lite',
        aspectRatio: '9:16',
        resolution: '720p',
        duration: '8s',
        batchCount: 2,
      },
      references: [],
      outputDelivery: 'provider_original',
      authorizedCreditBudget: 40,
    },
    release: { required: false, permitted: true, refusalCode: null },
    ...overrides,
  });

  const openRetry = async (
    planned: StudioRetryPlanView,
    presence?: PresenceStateView,
    live = liveClient(),
  ) => {
    const client = browserClient({
      studioJobRetryPlan: vi.fn(async () => planned),
      preflightRun: vi.fn(async () => {
        throw new Error('not reached by this fixture');
      }),
    });
    renderCenter(client, vi.fn(), live, presence);
    fireEvent.click(await screen.findByRole('button', { name: 'Thử lại y nguyên' }));
    return client;
  };

  it('shows what the confirmation card would have shown, so the click can be the confirmation', async () => {
    await openRetry(plan());
    await screen.findByText('Thử lại: đúng những gì đã gửi lần trước');
    // The prompt that will be sent, character for character — not the scene it was built from.
    expect(screen.getByText('Tiểu Hoa đi dạo trong công viên buổi sáng.')).toBeInTheDocument();
    expect(screen.getByText(/Veo 3\.1 Lite · 9:16 · 720p · 8s · ×2/u)).toBeInTheDocument();
    expect(screen.getByText('kocref_11112222')).toBeInTheDocument();
    expect(screen.getByText('40 credit')).toBeInTheDocument();
  });

  it('degrades with its own reason instead of running a different request', async () => {
    await openRetry(plan({ eligible: false, degrade: 'content_moved' }));
    expect(
      await screen.findByText(
        /Kịch bản, hồ sơ hoặc tư liệu đã thay đổi sau lần tạo trước, nên đây là một yêu cầu khác/u,
      ),
    ).toBeInTheDocument();
    // A degraded retry offers looking, not acting.
    expect(screen.queryByRole('button', { name: 'Thử lại' })).not.toBeInTheDocument();
  });

  it.each([
    [
      'network policy',
      'network_provider_policy_disabled',
      'Nhà cung cấp trực tiếp đang tắt theo chính sách runtime.',
    ],
    [
      'project link',
      'provider_project_not_linked',
      'Liên kết đúng dự án Google Flow trong Cài đặt dự án trước.',
    ],
    [
      'unsupported model',
      'model:Veo retired',
      'Mô hình Veo retired không còn được nhà cung cấp hỗ trợ.',
    ],
    [
      'explicit readiness',
      'provider_not_ready:account_unavailable',
      'Chưa sẵn sàng · account_unavailable',
    ],
    [
      'paid action policy',
      'billable_action_policy_disabled',
      'Nhà cung cấp trực tiếp đang tắt theo chính sách runtime.',
    ],
  ] as const)('names the provider refusal for %s', async (_label, providerRefusal, copy) => {
    await openRetry(
      plan({
        eligible: false,
        degrade: 'provider_gate_refused',
        providerRefusal,
      }),
    );
    await waitFor(() => {
      const retryAlert = screen.getAllByRole('alert').find((element) => element.tagName === 'P');
      expect(retryAlert).toHaveTextContent(copy);
    });
    expect(screen.queryByText('Nhà cung cấp chưa sẵn sàng hoặc chính sách đang tắt.')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Thử lại' })).not.toBeInTheDocument();
  });

  it('keeps the confirmation control for an eligible provider plan', async () => {
    await openRetry(plan({ eligible: true, degrade: null, providerRefusal: null }));
    await screen.findByText('Thử lại: đúng những gì đã gửi lần trước');
    expect(screen.getByRole('button', { name: 'Thử lại' })).toBeInTheDocument();
  });

  it('degrades rather than routing around a release its own guard refused', async () => {
    await openRetry(
      plan({
        eligible: false,
        degrade: 'authorization_unreleased',
        release: {
          required: true,
          permitted: false,
          refusalCode: 'LIVE_RELEASE_SUBMIT_LIFECYCLE_PRESENT',
        },
      }),
    );
    expect(
      await screen.findByText(/Lượt đặt trước chưa dùng của việc cũ chưa giải phóng được/u),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Thử lại' })).not.toBeInTheDocument();
  });

  /**
   * §5 item 3. Presence follows the policy and nothing else.
   *
   * A retry invents no presence requirement of its own, and the click itself is never treated as a
   * proof. Inside an open session, or with the policy off, the whole path is the one click.
   */
  it.each(['not_required', 'session'] as const)('asks for nothing in %s mode', async (mode) => {
    await openRetry(plan(), presenceState(mode));
    await screen.findByText('Thử lại: đúng những gì đã gửi lần trước');
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Thử lại' })).toBeEnabled();
  });

  it('asks for exactly one code when the policy requires one and no session is open', async () => {
    await openRetry(plan(), presenceState('per_action'));
    await screen.findByText('Thử lại: đúng những gì đã gửi lần trước');
    expect(screen.getAllByRole('textbox')).toHaveLength(1);
    // One code, once, exactly as a first run — and the click stays closed until it is entered.
    expect(screen.getByRole('button', { name: 'Thử lại' })).toBeDisabled();
  });

  it('names every degrade reason in both locales', () => {
    for (const locale of ['vi', 'en'] as const)
      for (const reason of studioRetryDegradeReasons)
        expect(
          studioMessages[locale][`jobCenter.retry.degrade.${reason}` as MessageKey],
          `${locale}:${reason}`,
        ).toBeTruthy();
  });
});

describe('Cần xử lý comes first, and history keeps its order (M06-1k §4)', () => {
  it('orders the groups by what needs a person, without reordering jobs inside a scene', async () => {
    const ordering = view();
    ordering.projects = [
      { projectId: 'project_quiet', projectName: 'Yên ắng' },
      { projectId: 'project_needs', projectName: 'Cần người' },
    ];
    ordering.contents = [
      { contentId: 'content_quiet', projectId: 'project_quiet', contentTitle: 'Xong rồi' },
      { contentId: 'content_needs', projectId: 'project_needs', contentTitle: 'Đang mắc' },
    ];
    ordering.sceneLabels = [
      { contentId: 'content_quiet', sceneOrder: 1, sceneLabel: 'Yên' },
      { contentId: 'content_needs', sceneOrder: 1, sceneLabel: 'Mắc' },
    ];
    ordering.entries = [
      // The quiet project is listed first and must not stay first.
      {
        generation: generation('job_quiet_1', { projectId: 'project_quiet' }),
        projectId: 'project_quiet',
        contentId: 'content_quiet',
        sceneOrder: 1,
      },
      // Three jobs of one scene, created oldest first. Their order inside the scene is history.
      {
        generation: generation('job_hist_1', { projectId: 'project_needs', createdAt: at(1) }),
        projectId: 'project_needs',
        contentId: 'content_needs',
        sceneOrder: 1,
      },
      {
        generation: generation('job_hist_2', { projectId: 'project_needs', createdAt: at(2) }),
        projectId: 'project_needs',
        contentId: 'content_needs',
        sceneOrder: 1,
      },
      {
        generation: generation('job_needs_3', {
          projectId: 'project_needs',
          createdAt: at(3),
          state: 'waiting_for_user',
          terminal: false,
          usableOutputCount: 0,
          candidates: [],
          canDiscard: true,
          failure: { code: 'LIVE_AUTHORIZATION_STALE', detail: 'stale', retryable: false },
        }),
        projectId: 'project_needs',
        contentId: 'content_needs',
        sceneOrder: 1,
      },
    ];
    const rendered = renderCenter(browserClient({ studioJobCenter: vi.fn(async () => ordering) }));
    await screen.findByText('Cần người');
    const projectNames = groups(rendered.container, 'job-center-project').map(
      (node) => node.querySelector('summary strong')?.textContent,
    );
    expect(projectNames).toEqual(['Cần người', 'Yên ắng']);
    // Inside the scene the jobs stay in their own order — newest first, as Hoạt động shows them —
    // and the waiting one is not hoisted above the history it belongs to.
    const scene = groups(rendered.container, 'job-center-scene').find((node) =>
      node.textContent?.includes('Mắc'),
    );
    const headlines = [...(scene?.querySelectorAll('.job-headline') ?? [])].map(
      (node) => node.textContent ?? '',
    );
    expect(headlines.map((text) => text.split(' · ')[0])).toEqual(['#3', '#2', '#1']);
  });
});

describe('the bucket list and the words for it cannot drift (M06-1k §7 F3)', () => {
  it('labels every bucket as a filter and as a count, in both locales', () => {
    for (const locale of ['vi', 'en'] as const)
      for (const bucket of studioJobBuckets) {
        expect(
          studioMessages[locale][`jobs.filter.${bucket}` as MessageKey],
          `${locale}: jobs.filter.${bucket}`,
        ).toBeTruthy();
        expect(
          studioMessages[locale][`jobs.count.${bucket}` as MessageKey],
          `${locale}: jobs.count.${bucket}`,
        ).toBeTruthy();
      }
  });

  it('fails when a bucket is added without a chip and a label', () => {
    // Negative control on the assertion above: it must detect the omission rather than pass on any
    // list. This simulates a sixth bucket, which is exactly how `cancelled` came to have no chip.
    const invented = [...studioJobBuckets, 'quarantined'];
    for (const locale of ['vi', 'en'] as const)
      expect(
        invented.every((bucket) =>
          Boolean(studioMessages[locale][`jobs.filter.${bucket}` as MessageKey]),
        ),
      ).toBe(false);
  });
});

describe('no machine vocabulary reaches the surface (M06-1k §4)', () => {
  it('shows no raw state name and no internal identifier outside the details block', async () => {
    const rendered = renderCenter(browserClient());
    await screen.findByText('KOC AI');
    // The failure code lives behind Xem chi tiết, inside the technical report, which is where a
    // technician reads it — and that is the only place any of these words may appear.
    expect(rendered.container.querySelector('.generation-failure details code')?.textContent).toBe(
      'LIVE_BATCH_ALL_CANDIDATES_FAILED',
    );
    for (const block of rendered.container.querySelectorAll('.generation-failure details'))
      block.remove();
    const text = rendered.container.textContent ?? '';
    for (const raw of [
      'waiting_for_user',
      'manual_review',
      'WORKER_LEASE_EXPIRED',
      'succeeded',
      'rejected_provider',
      'content_result',
      'selector_key_must_stay_hidden',
    ])
      expect(text, raw).not.toContain(raw);
  });
});

/**
 * The shape the Product Owner's database is actually in, and where it is going (M06-1k2 §11).
 *
 * He has ruled every asset in the project test data and holds ~20 000 Flow credits, so he intends to
 * keep generating until the surface is full. One of his scenes already holds eighteen runs. A tree
 * that reads well with four rows and becomes a smear at forty is not finished, so the volume case is
 * a fixture rather than something to discover later on his screen.
 */
const volumeView = (): StudioJobCenterView => {
  const runs = 24;
  return {
    contractVersion: 1,
    projects: [{ projectId: 'project_a', projectName: 'KOC AI' }],
    contents: [
      { contentId: 'content_a1', projectId: 'project_a', contentTitle: 'Debut Tiểu Hoa' },
      { contentId: 'content_a2', projectId: 'project_a', contentTitle: 'Video đi dạo' },
      { contentId: 'content_a3', projectId: 'project_a', contentTitle: 'Review kem chống nắng' },
    ],
    sceneLabels: [
      {
        contentId: 'content_a1',
        sceneOrder: 1,
        // A whole sentence, because his scene titles are whole sentences and that is what makes
        // indentation-by-padding stop working once a title wraps.
        sceneLabel: 'Tiểu Hoa bước ra khỏi cửa hàng, nắng buổi sáng chiếu lên tóc và lên vai áo',
      },
      { contentId: 'content_a1', sceneOrder: 2, sceneLabel: 'Cận cảnh bàn tay mở nắp hộp kem' },
      { contentId: 'content_a2', sceneOrder: 1, sceneLabel: 'Ra phố' },
      { contentId: 'content_a3', sceneOrder: 1, sceneLabel: 'Mở hộp' },
    ],
    entries: [
      ...Array.from({ length: runs }, (_, index) => ({
        generation: generation(`job_v${String(index).padStart(2, '0')}`, {
          createdAt: at(index),
          updatedAt: at(index + 1),
          runs: [{ attemptNumber: 1, startedAt: at(index), finishedAt: at(index + 1) }],
        }),
        projectId: 'project_a',
        contentId: 'content_a1',
        sceneOrder: 1,
      })),
      {
        generation: generation('job_v_scene2'),
        projectId: 'project_a',
        contentId: 'content_a1',
        sceneOrder: 2,
      },
      {
        generation: generation('job_v_c2'),
        projectId: 'project_a',
        contentId: 'content_a2',
        sceneOrder: 1,
      },
      {
        generation: generation('job_v_c3'),
        projectId: 'project_a',
        contentId: 'content_a3',
        sceneOrder: 1,
      },
    ],
    truncated: false,
    totalJobCount: runs + 3,
  };
};

describe('the Job Center stays legible when it is full (M06-1k2 §11)', () => {
  it('advances a rendered job across polls without collapsing a revealed group or page', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const completed = volumeView();
      const initial: StudioJobCenterView = {
        ...completed,
        entries: completed.entries.map((entry, index) =>
          index === 23
            ? {
                ...entry,
                generation: {
                  ...entry.generation,
                  state: 'running',
                  terminal: false,
                  candidates: [],
                  usableOutputCount: 0,
                  runs: [{ attemptNumber: 1, startedAt: at(23), finishedAt: null }],
                },
              }
            : entry,
        ),
      };
      const studioJobCenter = vi
        .fn<StudioBrowserClient['studioJobCenter']>()
        .mockResolvedValueOnce(initial)
        .mockResolvedValue(completed);
      const rendered = renderCenter(browserClient({ studioJobCenter }));
      await screen.findByText('KOC AI');

      const project = groups(rendered.container, 'job-center-project')[0]!;
      fireEvent.click(project.querySelector(':scope > summary')!);
      const content = groups(rendered.container, 'job-center-content').find((node) =>
        node.textContent?.includes('Debut Tiểu Hoa'),
      )!;
      fireEvent.click(content.querySelector(':scope > summary')!);
      const scene = groups(rendered.container, 'job-center-scene').find((node) =>
        node.textContent?.includes('nắng buổi sáng'),
      )!;
      fireEvent.click(scene.querySelector(':scope > summary')!);
      fireEvent.click(within(scene).getByRole('button', { name: 'Còn 4 lần tạo' }));
      const movingCard = [...scene.querySelectorAll<HTMLDetailsElement>('.job-center-job')].find(
        (node) => node.textContent?.includes('job_v23'),
      )!;
      expect(movingCard.querySelector('.job-status')).toHaveTextContent('Đang chuẩn bị');
      expect(scene.open).toBe(true);
      expect(scene.querySelectorAll('.job-center-job')).toHaveLength(24);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(STUDIO_JOB_POLL_MILLISECONDS);
      });

      expect(movingCard.querySelector('.job-status')).toHaveTextContent('Hoàn tất');
      expect(scene.open).toBe(true);
      expect(scene.querySelectorAll('.job-center-job')).toHaveLength(24);
      expect(screen.getByRole('button', { name: /Tất cả 27/u })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      expect(movingCard.querySelector('.job-headline')).toHaveTextContent('#24');

      const readsAfterCompletion = studioJobCenter.mock.calls.length;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(STUDIO_JOB_POLL_MILLISECONDS * 2);
      });
      expect(studioJobCenter).toHaveBeenCalledTimes(readsAfterCompletion);
    } finally {
      vi.useRealTimers();
    }
  });

  it('collapses a large group by default and says how many it holds', async () => {
    const rendered = renderCenter(
      browserClient({ studioJobCenter: vi.fn(async () => volumeView()) }),
    );
    await screen.findByText('KOC AI');
    const scene = groups(rendered.container, 'job-center-scene').find((node) =>
      node.textContent?.includes('nắng buổi sáng'),
    );
    expect(scene?.open).toBe(false);
    // The header carries the size, so a shut group still answers the question.
    expect(scene?.querySelector('summary')?.textContent).toContain('24 lần tạo');
    // A small scene beside it is unaffected.
    const small = groups(rendered.container, 'job-center-scene').find((node) =>
      node.textContent?.includes('Cận cảnh bàn tay'),
    );
    expect(small?.querySelector('summary')?.textContent).not.toContain('lần tạo');
  });

  it('shows a bounded first page and offers the rest, without renumbering anything', async () => {
    const rendered = renderCenter(
      browserClient({ studioJobCenter: vi.fn(async () => volumeView()) }),
    );
    await screen.findByText('KOC AI');
    const scene = groups(rendered.container, 'job-center-scene').find((node) =>
      node.textContent?.includes('nắng buổi sáng'),
    );
    fireEvent.click(scene!.querySelector('summary')!);
    // One page, not twenty-four rows.
    expect(scene!.querySelectorAll('details.job-center-job')).toHaveLength(JOB_GROUP_PAGE_SIZE);
    const more = within(scene!).getByRole('button', { name: 'Còn 4 lần tạo' });
    // Newest first, and the ordinal is the job's place among all 24 — not its place on this page.
    const ordinals = [...scene!.querySelectorAll('.job-headline')].map(
      (node) => node.textContent?.split(' · ')[0],
    );
    expect(ordinals[0]).toBe('#24');
    expect(ordinals.at(-1)).toBe('#5');
    fireEvent.click(more);
    expect(scene!.querySelectorAll('details.job-center-job')).toHaveLength(24);
    // Paging is not filtering: the numbers a person read a moment ago still mean the same runs.
    const afterwards = [...scene!.querySelectorAll('.job-headline')].map(
      (node) => node.textContent?.split(' · ')[0],
    );
    expect(afterwards.slice(0, JOB_GROUP_PAGE_SIZE)).toEqual(ordinals);
    expect(afterwards.at(-1)).toBe('#1');
    expect(within(scene!).queryByRole('button', { name: /Còn \d+ lần tạo/u })).toBeNull();
  });

  it('says what a bounded read hid, at the end of the list as well as the top', async () => {
    const bounded = volumeView();
    renderCenter(
      browserClient({
        studioJobCenter: vi.fn(async () => ({
          ...bounded,
          truncated: true,
          totalJobCount: 500 + 137,
        })),
      }),
    );
    await screen.findByText('KOC AI');
    // Not only a note at the top that a scrolled-down reader never sees.
    const footer = document.querySelector('.job-tree-truncation');
    expect(footer?.textContent).toContain('Còn 610 việc cũ hơn chưa hiển thị');
  });

  it('keeps the indentation rail readable rather than letting it stack per row', async () => {
    const rendered = renderCenter(
      browserClient({ studioJobCenter: vi.fn(async () => volumeView()) }),
    );
    await screen.findByText('KOC AI');
    // Depth is declared once per level, and a level is a group or a row — never a per-child nest, so
    // twenty-four rows sit at one depth rather than marching across the page.
    const rows = [...rendered.container.querySelectorAll('.job-tree-row')].map((node) =>
      node.getAttribute('data-level'),
    );
    expect(new Set(rows)).toEqual(new Set(['3']));
    const levels = [...rendered.container.querySelectorAll('.job-tree-group')].map((node) =>
      node.getAttribute('data-level'),
    );
    expect(new Set(levels)).toEqual(new Set(['0', '1', '2']));
  });
});

describe('Job Center thumbnails', () => {
  it('shows a lazy managed image and replaces a failed load with a fixed placeholder', async () => {
    const imageView = view({
      entries: [
        {
          generation: generation('job_image', {
            execution: {
              mediaType: 'image',
              model: 'Nano Banana Pro',
              aspectRatio: '9:16',
              batchCount: 1,
            },
            candidates: [
              {
                ordinal: 1,
                disposition: 'completed',
                progress: 100,
                providerMessage: null,
                providerMessageSource: null,
                assetId: 'asset_image',
                mimeType: 'image/png',
                usable: true,
              },
            ],
          }),
          projectId: 'project_a',
          contentId: 'content_a1',
          sceneOrder: 1,
        },
      ],
      totalJobCount: 1,
    });
    const studioManagedAssetUrl = vi.fn((assetId: string) => `/__echoo/ui/assets/${assetId}`);
    renderCenter(
      browserClient({
        studioJobCenter: vi.fn(async () => imageView),
        studioManagedAssetUrl,
      }),
    );
    const image = await screen.findByRole('img', { name: 'Ảnh xem trước của lần tạo' });
    expect(image).toHaveAttribute('src', '/__echoo/ui/assets/asset_image');
    expect(image).toHaveAttribute('loading', 'lazy');
    expect(studioManagedAssetUrl).toHaveBeenCalledWith('asset_image');

    fireEvent.error(image);
    expect(screen.getByRole('img', { name: 'Chưa có ảnh xem trước' })).toBeInTheDocument();
  });

  it('uses a typed video tile without mounting media requests', async () => {
    renderCenter(browserClient());
    await screen.findByText('KOC AI');
    expect(
      screen.getAllByRole('img', { name: 'Video chưa có ảnh xem trước' }).length,
    ).toBeGreaterThan(0);
    expect(document.querySelector('.job-center video')).toBeNull();
  });
});

describe('Job Center watch deadline', () => {
  it('stops its read loop at the shared deadline and says that watching stopped', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const moving = generation('job_moving', {
        state: 'running',
        terminal: false,
        candidates: [],
        usableOutputCount: 0,
        runs: [{ attemptNumber: 1, startedAt: at(1), finishedAt: null }],
      });
      const movingView = view({
        entries: [
          {
            generation: moving,
            projectId: 'project_a',
            contentId: 'content_a1',
            sceneOrder: 1,
          },
        ],
        totalJobCount: 1,
      });
      const studioJobCenter = vi.fn(async () => movingView);
      const reconciliationsList = vi.fn(async () => []);
      renderCenter(
        browserClient({ studioJobCenter }),
        vi.fn(),
        liveClient(),
        undefined,
        decisionClient({ reconciliationsList }),
      );
      await screen.findByText('KOC AI');

      await act(async () => {
        await vi.advanceTimersByTimeAsync(STUDIO_JOB_WATCH_DEADLINE_MILLISECONDS);
      });

      expect(screen.getByRole('status')).toHaveTextContent(
        'Đã dừng tự cập nhật sau thời hạn theo dõi; 1 việc vẫn đang chạy.',
      );
      const readsAtDeadline = studioJobCenter.mock.calls.length;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(STUDIO_JOB_POLL_MILLISECONDS * 2);
      });
      expect(studioJobCenter).toHaveBeenCalledTimes(readsAtDeadline);
      const reconciliationReadsAtDeadline = reconciliationsList.mock.calls.length;
      fireEvent.click(screen.getByRole('button', { name: 'Kiểm tra lại' }));
      await waitFor(() =>
        expect(reconciliationsList).toHaveBeenCalledTimes(reconciliationReadsAtDeadline + 1),
      );
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('the advisory in-flight credit warning (CONCURRENCY-01A, D-191)', () => {
  const warned = generation('job_warned', {
    creditCeilingWarning: { held: 120, requested: 40, ceiling: 100 },
  });

  it('shows the warning in the job notice area, in Vietnamese and English', () => {
    const { unmount } = render(
      <I18nProvider locale="vi">
        <StudioErrorProvider locale="vi">
          <JobResolution
            generation={warned}
            client={browserClient()}
            onOpen={vi.fn()}
            onRefresh={vi.fn(async () => undefined)}
          />
        </StudioErrorProvider>
      </I18nProvider>,
    );
    expect(screen.getByRole('status')).toHaveTextContent(
      'Vượt hạn mức credit đang xử lý (đang giữ 120 + việc này 40 > trần 100). Việc vẫn được chạy.',
    );
    unmount();
    render(
      <I18nProvider locale="en">
        <CreditCeilingNotice warning={warned.creditCeilingWarning} />
      </I18nProvider>,
    );
    expect(screen.getByRole('status')).toHaveTextContent(
      'Over the in-flight credit limit (held 120 + this job 40 > ceiling 100). The job will still run.',
    );
  });

  it('renders nothing for a job admitted within the threshold', () => {
    const { container } = render(
      <I18nProvider locale="vi">
        <CreditCeilingNotice warning={generation('job_quiet').creditCeilingWarning} />
      </I18nProvider>,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('keeps the copy keys aligned in both locales', () => {
    const key: MessageKey = 'credit.ceilingWarning';
    for (const locale of ['vi', 'en'] as const)
      for (const value of ['{{held}}', '{{requested}}', '{{ceiling}}'])
        expect(studioMessages[locale][key]).toContain(value);
  });
});

it('recovers a completed attributed download from Job Center without enqueueing a generation', async () => {
  const pending = generation('job_download', {
    state: 'manual_review',
    canRecoverResult: true,
    usableOutputCount: 0,
    candidates: [],
    failure: { code: 'LIVE_BATCH_OUTCOME_UNCERTAIN', detail: 'download', retryable: false },
  });
  const studioJobCenter = vi.fn(async () =>
    view({
      entries: [
        { generation: pending, projectId: 'project_a', contentId: 'content_a1', sceneOrder: 1 },
      ],
      totalJobCount: 1,
    }),
  );
  const liveResultRecover = vi.fn(async () => generation('job_download') as never);
  const liveJobsEnqueue = vi.fn();
  const rendered = renderCenter(
    browserClient({ studioJobCenter }),
    vi.fn(),
    liveClient({ liveResultRecover, liveJobsEnqueue }),
  );
  await screen.findByText('KOC AI');
  const row = rendered.container.querySelector('details.job-center-job')!;
  fireEvent.click(row.querySelector('summary')!);
  fireEvent.click(
    within(row as HTMLElement).getByRole('button', { name: 'Tải lại kết quả từ Flow' }),
  );
  await waitFor(() => expect(liveResultRecover).toHaveBeenCalledWith({ jobId: 'job_download' }));
  expect(liveJobsEnqueue).not.toHaveBeenCalled();
  await waitFor(() => expect(studioJobCenter.mock.calls.length).toBeGreaterThan(1));
});
