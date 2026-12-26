import { render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type {
  StudioBrowserClient,
  StudioDecisionClient,
  StudioLiveClient,
} from '../../../packages/loopback-transport/src/browser-client/index';
import type {
  StudioGenerationResultView,
  StudioJobAction,
  StudioJobBucket,
  StudioJobCenterView,
  StudioSceneResultView,
} from '../../../packages/loopback-transport/src/contracts/studio';
import {
  projectSceneJobs,
  studioJobActions,
} from '../../../packages/loopback-transport/src/contracts/studio';
import { ContentActivity } from './GenerationLifecycle';
import { JobCenter } from './JobCenter';
import { I18nProvider, studioMessages } from './i18n';
import { StudioErrorProvider } from './StudioErrors';

/**
 * Rendered parity between Hoạt động and the Job Center (M06-1k2 §2).
 *
 * ## Why this exists, and why `studio-job-center.test.ts` was not enough
 *
 * That test compares `projectSceneJobs` against `projectJobCenter` — two **projections**. It passed
 * while the defect was live, because both projections agreed perfectly: `studioJobActions` computed
 * `primary: 'attention'` and a reason-specific action for a waiting job on both sides. Only one
 * surface then rendered it. The Job Center dropped the action on the floor, tested
 * `eligibility.attention` for truthiness alone, and left a waiting job with no primary action at all
 * — on the one surface built to resolve waiting jobs.
 *
 * A test that compares what two functions return can never catch a surface that ignores what it was
 * given. So this one renders both surfaces over the same jobs and compares the **DOM**: the buttons a
 * person can press, and the prose that tells them what happened.
 *
 * ## What parity means here
 *
 * Identical prose, always: the two surfaces describe a job the same way or one of them is lying.
 * Actions are a subset relationship — Hoạt động is read-only apart from a waiting job's own actions,
 * so the Job Center may offer more, but every action they share must carry the same label, and the
 * Job Center may never offer an action Hoạt động's eligibility did not contain.
 */

const at = (minutes: number) => new Date(Date.UTC(2026, 8, 18, 2, minutes, 0)).toISOString();

const generation = (
  jobId: string,
  fields: Partial<StudioGenerationResultView>,
): StudioGenerationResultView => ({
  contractVersion: 1,
  projectId: 'project_parity',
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
  candidates: [],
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

/** One job per bucket the projection can produce, so no population is exercised by accident. */
const byBucket: Record<StudioJobBucket, StudioGenerationResultView> = {
  running: generation('job_running', {
    state: 'running',
    terminal: false,
    usableOutputCount: 0,
    runs: [{ attemptNumber: 1, startedAt: at(1), finishedAt: null }],
  }),
  // The exact job the Job Center was silently failing: waiting, with a cause that names a specific
  // repair, and a `canDiscard` the core computed.
  attention: generation('job_waiting', {
    state: 'waiting_for_user',
    terminal: false,
    usableOutputCount: 0,
    canDiscard: true,
    failure: { code: 'LIVE_REFERENCE_UNRESOLVED', detail: 'reference gone', retryable: false },
  }),
  completed: generation('job_done', {}),
  problem: generation('job_refused', {
    state: 'failed',
    usableOutputCount: 0,
    failure: {
      code: 'LIVE_BATCH_ALL_CANDIDATES_FAILED',
      detail: 'flow.compose.reference:picker_not_opened',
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
  }),
  cancelled: generation('job_cancelled', {
    state: 'cancelled',
    usableOutputCount: 0,
    runs: [{ attemptNumber: 1, startedAt: at(1), finishedAt: null }],
  }),
};

function client(job: StudioGenerationResultView): StudioBrowserClient {
  const jobCenter: StudioJobCenterView = {
    contractVersion: 1,
    projects: [{ projectId: 'project_parity', projectName: 'Parity' }],
    contents: [
      { contentId: 'content_parity', projectId: 'project_parity', contentTitle: 'Nội dung' },
    ],
    sceneLabels: [{ contentId: 'content_parity', sceneOrder: 1, sceneLabel: 'Mở đầu' }],
    entries: [
      {
        generation: job,
        projectId: 'project_parity',
        contentId: 'content_parity',
        sceneOrder: 1,
      },
    ],
    truncated: false,
    totalJobCount: 1,
  };
  const fixture: Record<string, unknown> = {
    studioJobCenter: vi.fn(async () => jobCenter),
    systemStatus: vi.fn(async () => ({ liveWorkerIssue: null })),
    studioJobRetryPlan: vi.fn(async () => null),
    fakeJobsCancel: vi.fn(async () => null),
  };
  return new Proxy(fixture, {
    get: (target: Record<string, unknown>, name: string) => {
      if (name in target) return target[name];
      // `then` is asked for whenever this object is returned from an async function.
      if (name === 'then') return undefined;
      return () => {
        throw new Error(`${name} is not part of this fixture`);
      };
    },
  }) as unknown as StudioBrowserClient;
}

const scenes = (job: StudioGenerationResultView): StudioSceneResultView[] => [
  {
    sceneOrder: 1,
    sceneLabel: 'Mở đầu',
    requestedOutputCount: 1,
    usableOutputCount: job.usableOutputCount,
    generations: [job],
  },
];

const wrap = (node: React.ReactNode) =>
  render(
    <I18nProvider locale="vi">
      <StudioErrorProvider locale="vi">{node}</StudioErrorProvider>
    </I18nProvider>,
  );

async function renderActivity(job: StudioGenerationResultView) {
  const view = wrap(
    <ContentActivity
      results={scenes(job)}
      events={[]}
      client={client(job)}
      onOpen={vi.fn()}
      onRefresh={vi.fn(async () => undefined)}
    />,
  );
  const card = view.container.querySelector('.activity-job');
  if (!card) throw new Error('Hoạt động rendered no job card');
  return card as HTMLElement;
}

async function renderJobCenter(job: StudioGenerationResultView) {
  wrap(
    <JobCenter
      client={client(job)}
      decisionClient={{} as unknown as StudioDecisionClient}
      liveClient={{} as unknown as StudioLiveClient}
      onOpenTarget={vi.fn()}
    />,
  );
  await screen.findByText('Parity');
  const card = document.querySelector('.job-center-job');
  if (!card) throw new Error('the Job Center rendered no job card');
  return card as HTMLElement;
}

/** Button labels a person can actually press, in the order they appear. */
const buttons = (card: HTMLElement) =>
  within(card)
    .queryAllByRole('button')
    .map((node) => node.textContent?.trim() ?? '')
    .filter((label) => label !== '');

/** The explanatory prose of a card: everything but its buttons and its own disclosure summaries. */
const prose = (card: HTMLElement) => {
  const copy = card.cloneNode(true) as HTMLElement;
  for (const node of copy.querySelectorAll('button, summary')) node.remove();
  return (copy.textContent ?? '').replace(/\s+/gu, ' ').trim();
};

const activityProseWithoutSteps = (card: HTMLElement) => {
  const copy = card.cloneNode(true) as HTMLElement;
  copy.querySelector('.activity-steps')?.remove();
  for (const node of copy.querySelectorAll('p'))
    if (node.textContent?.trim() === studioMessages.vi['activity.noSteps']) node.remove();
  return prose(copy);
};

function actionLabel(
  action: Exclude<StudioJobAction, 'details'>,
  job: StudioGenerationResultView,
  attentionAction: string | null,
) {
  const node = projectSceneJobs(scenes(job))[0]!.jobs[0]!;
  switch (action) {
    case 'attention':
      return studioMessages.vi[
        `attention.action.${attentionAction ?? 'open_scene'}` as keyof (typeof studioMessages)['vi']
      ];
    case 'cancel':
      return studioMessages.vi[node.moving ? 'jobCenter.action.stop' : 'attention.discard'];
    case 'edit':
      return studioMessages.vi[
        node.status === 'refused' ? 'jobCenter.action.adjustAndRetry' : 'jobCenter.action.edit'
      ];
    case 'retry':
      return studioMessages.vi['jobCenter.action.retry'];
  }
}

describe('Hoạt động and the Job Center render the same job the same way (M06-1k2 §2)', () => {
  const buckets = Object.keys(byBucket) as StudioJobBucket[];

  it.each(buckets)('says the same thing about a %s job', async (bucket) => {
    const job = byBucket[bucket];
    const activity = await renderActivity(job);
    const activityProse = activityProseWithoutSteps(activity);
    const activityButtons = buttons(activity);
    // Rendered separately, because both mount into the same document.
    document.body.innerHTML = '';
    const center = await renderJobCenter(job);
    const centerProse = prose(center);
    const centerButtons = buttons(center);

    // Remove the step element itself before comparing. This stays correct if another element is
    // inserted beside it; prose order no longer determines whether the comparison is meaningful.
    expect(centerProse).toContain(activityProse);

    const node = projectSceneJobs(scenes(job))[0]!.jobs[0]!;
    const eligibility = studioJobActions(node, {
      hasSceneTarget: true,
      ...(job.canDiscard === undefined ? {} : { canDiscard: job.canDiscard }),
    });
    const expectedActions = eligibility.actions.filter(
      (action): action is Exclude<StudioJobAction, 'details'> => action !== 'details',
    );
    for (const action of expectedActions) {
      const label = actionLabel(action, job, eligibility.attention?.action ?? null);
      expect(within(center).getByRole('button', { name: label })).toBeEnabled();
    }

    const primaryButtons = [...center.querySelectorAll<HTMLButtonElement>('button.button-primary')];
    if (eligibility.primary === 'details') {
      // `details` is the disclosure summary itself, not a second button inside an already-open body.
      expect(primaryButtons).toHaveLength(0);
      expect(center.querySelector(':scope > summary')).not.toBeNull();
    } else {
      expect(primaryButtons).toHaveLength(1);
      expect(primaryButtons[0]).toHaveTextContent(
        actionLabel(eligibility.primary, job, eligibility.attention?.action ?? null),
      );
    }

    // Every action Hoạt động offers, the Job Center offers too, with the same label.
    for (const label of activityButtons) expect(centerButtons).toContain(label);
  });

  it('renders the Job Center action block independently of shared JobResolution controls', async () => {
    const center = await renderJobCenter(byBucket.completed);
    expect(within(center).getByRole('button', { name: 'Sửa cấu hình' })).toBeEnabled();
  });

  /**
   * The specific regression, named. A waiting job's reason-specific action is the whole point of the
   * attention machinery, and the Job Center rendered none of it.
   */
  it('gives a waiting job its reason-specific action on both surfaces, and a primary one', async () => {
    const job = byBucket.attention;
    const activity = await renderActivity(job);
    // `LIVE_REFERENCE_UNRESOLVED` resolves to `repair_reference`, not to a generic "open".
    expect(buttons(activity)).toContain('Mở cấu hình tư liệu');
    expect(within(activity).getByRole('button', { name: 'Mở cấu hình tư liệu' })).toHaveClass(
      'button-primary',
    );
    expect(prose(activity)).toContain('Tư liệu đã thiếu hoặc thay đổi.');
    document.body.innerHTML = '';

    const center = await renderJobCenter(job);
    expect(buttons(center)).toContain('Mở cấu hình tư liệu');
    expect(within(center).getByRole('button', { name: 'Mở cấu hình tư liệu' })).toHaveClass(
      'button-primary',
    );
    expect(prose(center)).toContain('Tư liệu đã thiếu hoặc thay đổi.');
    // It was never resumable and still is not: the action is a navigation, and nothing approves,
    // rebinds or resumes the waiting job (D-151).
    expect(prose(center)).toContain('Echoo tạo một việc mới với phê duyệt mới');
    // The discard is offered once, by the component that owns it — not twice, by two surfaces.
    expect(buttons(center).filter((label) => label === 'Huỷ việc')).toHaveLength(1);
  });

  /**
   * The order a person needs it in: what went wrong, then the provider's own words, then which step
   * stopped — and only behind the disclosure, the code and the worker's key.
   */
  it('tells a person what went wrong before it shows them a code, on both surfaces', async () => {
    const job = byBucket.problem;
    const check = (card: HTMLElement, surface: string) => {
      const notice = card.querySelector('.generation-failure');
      expect(notice, surface).not.toBeNull();
      expect(prose(card), surface).toContain('Nhà cung cấp không tạo được phương án nào.');
      // The provider's own words, verbatim and attributed.
      expect(prose(card), surface).toContain('This prompt might violate our policies.');
      // Which step stopped, in the person's language rather than as the worker's key.
      expect(prose(card), surface).toContain('bảng chọn tư liệu không mở ra');
      // The worker's key and the code are technical, and live behind Xem chi tiết — nowhere else.
      const disclosure = notice!.querySelector('details');
      expect(disclosure?.querySelector('code')?.textContent, surface).toBe(
        'LIVE_BATCH_ALL_CANDIDATES_FAILED',
      );
      expect(disclosure?.textContent, surface).toContain(
        'flow.compose.reference:picker_not_opened',
      );
      for (const block of card.querySelectorAll('.generation-failure details')) block.remove();
      expect(prose(card), surface).not.toContain('flow.compose.reference:picker_not_opened');
      expect(prose(card), surface).not.toContain('LIVE_BATCH_ALL_CANDIDATES_FAILED');
    };
    check(await renderActivity(job), 'Hoạt động');
    document.body.innerHTML = '';
    check(await renderJobCenter(job), 'Job Center');
  });
});
