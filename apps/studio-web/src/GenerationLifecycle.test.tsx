import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { StudioBrowserClient } from '../../../packages/loopback-transport/src/browser-client/index';
import type { JobEventView } from '../../../packages/loopback-transport/src/contracts/index';
import type {
  StudioGenerationResultView,
  StudioSceneResultView,
} from '../../../packages/loopback-transport/src/contracts/studio';
import {
  ContentActivity,
  executionSummary,
  formatClockTime,
  formatElapsed,
  formatJobTime,
  formatSecondsTime,
  jobSteps,
  shortJobId,
} from './GenerationLifecycle';
import { GenerationAttention, JobResolution } from './StudioPrimitives';
import { I18nProvider } from './i18n';
import { StudioErrorProvider } from './StudioErrors';

const at = (seconds: number) => new Date(Date.UTC(2026, 8, 17, 8, 0, seconds)).toISOString();

const generation = (
  jobId: string,
  state: string,
  terminal: boolean,
  extra: Partial<StudioGenerationResultView> = {},
): StudioGenerationResultView => ({
  contractVersion: 1,
  projectId: 'project_activity',
  jobId,
  providerId: 'google_flow',
  providerDisplayName: 'Google Flow',
  needsLiveBrowser: true,
  targetKind: 'content_result',
  state,
  terminal,
  failure:
    state === 'failed'
      ? {
          code: 'LIVE_BATCH_ALL_CANDIDATES_FAILED',
          detail: 'selector_key_must_stay_hidden',
          retryable: false,
        }
      : null,
  requestedOutputCount: 1,
  usableOutputCount: state === 'succeeded' ? 1 : 0,
  candidates:
    state === 'failed'
      ? [
          {
            ordinal: 1,
            disposition: 'rejected_provider',
            progress: 100,
            providerMessage: 'Provider policy refused this request.',
            providerMessageSource: 'Google Flow',
            assetId: null,
            mimeType: null,
            usable: false,
          },
        ]
      : state === 'succeeded'
        ? [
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
          ]
        : [],
  createdAt: at(0),
  execution: {
    mediaType: 'video',
    model: 'Veo 3.1 Lite',
    aspectRatio: '9:16',
    resolution: '720p',
    duration: '8s',
    batchCount: 1,
  },
  updatedAt: at(10),
  ...extra,
});

const event = (
  jobId: string,
  sequence: number,
  seconds: number,
  step: string,
  deadline: number,
  payload: Record<string, unknown> = {},
): JobEventView => ({
  contractVersion: 1,
  jobId,
  sequence,
  eventType: 'generation_step',
  state: 'running',
  progress: 50,
  correlationId: `corr_${jobId}`,
  payload: { step, stepDeadlineMilliseconds: deadline, ...payload },
  createdAt: at(seconds),
});

const client = () =>
  ({
    fakeJobsCancel: vi.fn(async () => null),
    systemStatus: vi.fn(async () => ({ liveWorkerIssue: null })),
  }) as unknown as StudioBrowserClient;

function renderActivity(
  results: StudioSceneResultView[],
  events: JobEventView[],
  onOpen = vi.fn(),
) {
  const view = render(
    <I18nProvider locale="vi">
      <StudioErrorProvider locale="vi">
        <ContentActivity
          results={results}
          events={events}
          client={client()}
          onOpen={onOpen}
          onRefresh={vi.fn(async () => undefined)}
        />
      </StudioErrorProvider>
    </I18nProvider>,
  );
  return { ...view, onOpen };
}

const scenes = (
  ...entries: Array<[number, string, StudioGenerationResultView[]]>
): StudioSceneResultView[] =>
  entries.map(([sceneOrder, sceneLabel, generations]) => ({
    sceneOrder,
    sceneLabel,
    requestedOutputCount: generations.length,
    usableOutputCount: generations.filter((item) => item.usableOutputCount > 0).length,
    generations,
  }));

const sceneNode = (container: HTMLElement, label: string) => {
  const node = [...container.querySelectorAll<HTMLDetailsElement>('details.activity-scene')].find(
    (element) => element.querySelector(':scope > summary')?.textContent?.includes(label),
  );
  if (!node) throw new Error(`no scene node for ${label}`);
  return node;
};
const jobNodes = (scene: HTMLElement) => [
  ...scene.querySelectorAll<HTMLDetailsElement>('details.activity-job'),
];

describe('job identity formatting', () => {
  it('formats times in local time and elapsed durations compactly', () => {
    const local = new Date(2026, 8, 17, 22, 18, 14).toISOString();
    expect(formatJobTime(local)).toBe('17/09 22:18');
    expect(formatClockTime(local)).toBe('22:18');
    expect(formatElapsed(48_000)).toBe('48s');
    expect(formatElapsed(351_000)).toBe('5m51s');
    expect(formatJobTime('not a time')).toBe('');
    expect(shortJobId('job_b3067127d1a1469d')).toBe('job_b3067127');
  });

  /**
   * M06-1k §7 F2. `Math.floor(seconds / 60)` was printed with no unit above minutes, so a correct
   * three-hour job read `180m00s` — and the only two tests were both under six minutes, which is
   * why nothing caught it.
   */
  it('carries an hours unit, at the boundary and beyond', () => {
    expect(formatElapsed(59_000)).toBe('59s');
    expect(formatElapsed(60_000)).toBe('1m00s');
    expect(formatElapsed(3_540_000)).toBe('59m00s');
    expect(formatElapsed(3_600_000)).toBe('1h00m00s');
    expect(formatElapsed(3_599_000)).toBe('59m59s');
    expect(formatElapsed(3_600_000 * 3)).toBe('3h00m00s');
    expect(formatElapsed(3_600_000 * 3 + 754_000)).toBe('3h12m34s');
    // A day-long value stays visibly wrong rather than becoming a comfortable `1d`.
    expect(formatElapsed(3_600_000 * 52 + 787_000)).toBe('52h13m07s');
    expect(formatElapsed(-5_000)).toBe('0s');
  });

  it('describes execution settings and omits what the intent did not carry', () => {
    expect(
      executionSummary({
        mediaType: 'video',
        model: 'Omni 1.1 Flash',
        aspectRatio: '9:16',
        resolution: '720p',
        duration: '10s',
        batchCount: 2,
      }),
    ).toBe('Omni 1.1 Flash · 9:16 · 720p · 10s · ×2');
    // An image carries no resolution or duration; nothing is invented for it.
    expect(
      executionSummary({
        mediaType: 'image',
        model: 'Nano Banana Pro',
        aspectRatio: '9:16',
        batchCount: 2,
      }),
    ).toBe('Nano Banana Pro · 9:16 · ×2');
    expect(executionSummary(null)).toBe('');
    expect(executionSummary(undefined)).toBe('');
  });
});

describe('per-content Activity, scene-first (M06-1j2 §3)', () => {
  it('groups jobs under their own scenes and never merges two jobs of one scene', () => {
    const results = scenes(
      [
        1,
        'Đi chơi Vũng Tàu',
        [
          generation('job_one_refused', 'failed', true, {
            createdAt: at(0),
            updatedAt: at(5),
            runs: [{ attemptNumber: 1, startedAt: at(0), finishedAt: at(5) }],
          }),
          generation('job_one_video', 'succeeded', true, {
            createdAt: at(20),
            updatedAt: at(68),
            runs: [{ attemptNumber: 1, startedAt: at(20), finishedAt: at(68) }],
          }),
          generation('job_one_frame', 'succeeded', true, {
            createdAt: at(40),
            updatedAt: at(50),
            targetKind: 'storyboard',
          }),
        ],
      ],
      [
        3,
        'Tiểu Hoa dừng ở lan can',
        [generation('job_three', 'running', false, { createdAt: at(30) })],
      ],
    );
    const { container } = renderActivity(results, []);
    // Not one flat list: every card sits inside its scene.
    expect(container.querySelectorAll('details.activity-scene')).toHaveLength(2);
    const first = sceneNode(container, 'Cảnh 1 — Đi chơi Vũng Tàu');
    const cards = jobNodes(first);
    // Three durable jobs, three cards, newest first, numbered among all jobs of the scene.
    expect(cards).toHaveLength(3);
    expect(cards.map((card) => card.querySelector('.job-headline')?.textContent)).toEqual([
      `#3 · Khung hình cảnh · ${formatJobTime(at(40))}`,
      `#2 · Video · ${formatJobTime(at(20))}`,
      `#1 · Video · ${formatJobTime(at(0))}`,
    ]);
    // The refused sibling and the successful one are separate cards with separate outcomes.
    expect(within(cards[1]!).getByText(/Hoàn tất · 48s/u)).toBeInTheDocument();
    expect(within(cards[2]!).getByText(/Nhà cung cấp từ chối/u)).toBeInTheDocument();
    const third = sceneNode(container, 'Cảnh 3');
    expect(jobNodes(third).map((card) => card.dataset)).toHaveLength(1);
    expect(within(third).queryByText(/job_one/u)).not.toBeInTheDocument();
  });

  it('collapses finished jobs, opens running ones, and keeps every step with its duration', async () => {
    const running = generation('job_running', 'running', false, { createdAt: at(0) });
    const events = [
      event('job_running', 6, 1, 'uploading_bytes', 120_000, {
        referenceOrdinal: 1,
        referenceCount: 2,
      }),
      event('job_running', 9, 22, 'typing_prompt', 30_000),
      event('job_running', 12, 23, 'reading_quote', 30_000),
      event('job_running', 15, 26, 'waiting_provider', 2_000),
    ];
    const view = renderActivity(scenes([1, 'Một', [running]]), events);
    const [card] = jobNodes(sceneNode(view.container, 'Cảnh 1'));
    expect(card!.open).toBe(true);
    expect(sceneNode(view.container, 'Cảnh 1').open).toBe(true);
    const steps = () =>
      [...card!.querySelectorAll('.activity-steps li')].map((li) => li.textContent);
    expect(steps()).toEqual([
      '✓ Tải tư liệu 1/221s',
      '✓ Nhập và kiểm tra lời nhắc1s',
      '✓ Đọc báo giá nhà cung cấp3s',
      expect.stringMatching(
        /^● Chờ nhà cung cấp tạo\d+:\d{2} \/ tối đa 0:02Quá thời hạn của bước$/u,
      ),
    ]);

    // The same job finishes. Nothing is removed: the card closes and every step stays, now timed.
    const finished = generation('job_running', 'succeeded', true, {
      createdAt: at(0),
      updatedAt: at(351),
      runs: [{ attemptNumber: 1, startedAt: at(0), finishedAt: at(351) }],
    });
    view.rerender(
      <I18nProvider locale="vi">
        <StudioErrorProvider locale="vi">
          <ContentActivity
            results={scenes([1, 'Một', [finished]])}
            events={events}
            client={client()}
            onOpen={vi.fn()}
            onRefresh={vi.fn(async () => undefined)}
          />
        </StudioErrorProvider>
      </I18nProvider>,
    );
    const [closed] = jobNodes(sceneNode(view.container, 'Cảnh 1'));
    await waitFor(() => expect(closed!.open).toBe(false));
    expect(within(closed!).getByText(/Hoàn tất · 5m51s/u)).toBeInTheDocument();
    expect(steps()).toHaveLength(4);
    expect(steps()[3]).toBe('✓ Chờ nhà cung cấp tạo5m25sQuá thời hạn của bước');
    // Expanding a finished card shows the same history.
    fireEvent.click(closed!.querySelector(':scope > summary')!);
    await waitFor(() => expect(closed!.open).toBe(true));
    expect(steps()).toHaveLength(4);
  });

  it('names reference settlement and the read-bounded pre-Create condition without a fake timer', () => {
    const running = generation('job_phase2', 'running', false, { createdAt: at(0) });
    const events = [
      event('job_phase2', 1, 1, 'synchronizing_grid_identity', 120_000, {
        referenceOrdinal: 1,
        referenceCount: 1,
      }),
      event('job_phase2', 2, 2, 'grid_identity_appeared', 120_000, {
        referenceOrdinal: 1,
        referenceCount: 1,
      }),
      event('job_phase2', 3, 3, 'grid_identity_settled', 120_000, {
        referenceOrdinal: 1,
        referenceCount: 1,
      }),
      event('job_phase2', 4, 4, 'reconciling_precreate_grid', 0),
    ];
    const { container } = renderActivity(scenes([1, 'Một', [running]]), events);
    const [card] = jobNodes(sceneNode(container, 'Cảnh 1'));
    const text = card!.textContent ?? '';
    expect(text).toContain('Đồng bộ tư liệu với lưới 1/1');
    expect(text).toContain('Tư liệu đã xuất hiện trên lưới 1/1');
    expect(text).toContain('Tư liệu đã được ghi nhận 1/1');
    expect(text).toContain('Đối chiếu lưới trước khi gửi');
    expect(text).not.toContain('tối đa 0:00');
  });

  it('carries scene, kind, ordinal, job id, time, provider and model, and hides internals', () => {
    const failed = generation('job_f8b228c6aaaa0000', 'failed', true, { createdAt: at(4) });
    const { container } = renderActivity(scenes([2, 'Hai', [failed]]), [
      event('job_f8b228c6aaaa0000', 1, 6, 'downloading', 5_000),
    ]);
    const scene = sceneNode(container, 'Cảnh 2 — Hai');
    const [card] = jobNodes(scene);
    expect(card!.querySelector('.job-headline')).toHaveTextContent(
      `#1 · Video · ${formatJobTime(at(4))}`,
    );
    // The body carries the seconds the header does not, and repeats neither the date nor the
    // minute it already shows (M06-1k2 §5).
    expect(card!.querySelector('.job-identity')).toHaveTextContent(
      `job_f8b228c6 · ${formatSecondsTime(at(4))} · Google Flow · Veo 3.1 Lite · 9:16 · 720p · 8s · ×1`,
    );
    expect(card!.querySelector('.job-identity')).not.toHaveTextContent(
      `${formatJobTime(at(4)).slice(0, 5)}/2026`,
    );
    // The provider's words inline; the technical material only behind Xem chi tiết.
    expect(within(card!).getByText('Provider policy refused this request.')).toBeInTheDocument();
    const disclosure = card!.querySelector('.generation-failure details');
    expect(disclosure?.querySelector('code')).toHaveTextContent('LIVE_BATCH_ALL_CANDIDATES_FAILED');
    // The worker's own technician text, verbatim, exactly where Kết quả has always shown it: inside
    // the disclosure and nowhere else (M06-1k2 §2). Asserted by placement rather than by absence,
    // because all three surfaces now render one component and Hoạt động was the one hiding it.
    expect(disclosure).toHaveTextContent('selector_key_must_stay_hidden');
    for (const block of card!.querySelectorAll('.generation-failure details')) block.remove();
    expect(card).not.toHaveTextContent('selector_key_must_stay_hidden');
    expect(container).not.toHaveTextContent('downloading');
    expect(container).not.toHaveTextContent('job_f8b228c6aaaa0000');
    expect(container).not.toHaveTextContent('not_available');
  });

  it('omits settings the job record does not carry rather than guessing them', () => {
    const legacy = generation('job_legacy', 'succeeded', true, { execution: null });
    const { container } = renderActivity(scenes([1, 'Một', [legacy]]), []);
    expect(container.querySelector('.job-headline')).toHaveTextContent(/^#1 · \d{2}\/\d{2} /u);
    expect(container.querySelector('.job-identity')?.textContent).toBe(
      `job_legacy · ${formatSecondsTime(at(0))} · Google Flow`,
    );
  });

  it('counts, filters and opens waiting jobs inside the scene hierarchy', async () => {
    const waiting = (jobId: string, code: string, seconds: number) =>
      generation(jobId, 'waiting_for_user', false, {
        createdAt: at(seconds),
        failure: { code, detail: code, retryable: false },
      });
    const results = scenes(
      [
        2,
        'Hai',
        [
          generation('job_2_done', 'succeeded', true, { createdAt: at(0) }),
          waiting('job_2_wait', 'LIVE_AUTHORIZATION_STALE', 10),
        ],
      ],
      [
        3,
        'Ba',
        [
          waiting('job_3_wait_a', 'LIVE_SPEND_CAP_EXCEEDED', 0),
          generation('job_3_run', 'running', false, { createdAt: at(5) }),
          waiting('job_3_wait_b', 'LIVE_SURFACE_CHANGED', 9),
        ],
      ],
      [4, 'Bốn', [generation('job_4_failed', 'failed', true)]],
    );
    const { container, onOpen } = renderActivity(results, []);
    // Collapsed scene headers answer for themselves, from the same projection as the cards.
    expect(sceneNode(container, 'Cảnh 3').querySelector('.scene-counts')).toHaveTextContent(
      '● 1 đang chạy · ⚠ 2 cần xử lý',
    );
    expect(sceneNode(container, 'Cảnh 2').querySelector('.scene-counts')).toHaveTextContent(
      '⚠ 1 cần xử lý · ✓ 1 hoàn tất',
    );
    expect(sceneNode(container, 'Cảnh 2').open).toBe(false);

    const filter = (name: RegExp) =>
      fireEvent.click(
        within(screen.getByRole('group', { name: 'Lọc theo trạng thái' })).getByRole('button', {
          name,
        }),
      );
    expect(screen.getByRole('button', { name: 'Cần xử lý 3' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Đang chạy 1' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Lỗi 1' })).toBeInTheDocument();

    filter(/^Cần xử lý/u);
    // Still grouped by scene, in scene order, with the original ordinals and nothing else.
    const visibleScenes = [...container.querySelectorAll('details.activity-scene')];
    expect(visibleScenes.map((node) => node.querySelector('.scene-heading')?.textContent)).toEqual([
      'Cảnh 2 — Hai',
      'Cảnh 3 — Ba',
    ]);
    expect(
      jobNodes(sceneNode(container, 'Cảnh 3')).map(
        (card) => card.querySelector('.job-headline')?.textContent?.split(' · ')[0],
      ),
    ).toEqual(['#3', '#1']);
    for (const scene of visibleScenes) expect((scene as HTMLDetailsElement).open).toBe(true);

    // Each cause offers its own action; none of them approves the existing job.
    const scene3 = sceneNode(container, 'Cảnh 3');
    expect(
      within(scene3).getByRole('button', { name: 'Mở cảnh để tạo lần mới' }),
    ).toBeInTheDocument();
    expect(
      within(scene3).getByRole('button', { name: 'Mở cảnh để kiểm tra nhà cung cấp' }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /phê duyệt|approve|tiếp tục|thử lại/iu }),
    ).toBeNull();
    fireEvent.click(
      within(sceneNode(container, 'Cảnh 2')).getByRole('button', { name: 'Mở để review lại' }),
    );
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ jobId: 'job_2_wait' }), 2);

    filter(/^Lỗi/u);
    expect(
      [...container.querySelectorAll('details.activity-scene .scene-heading')].map(
        (node) => node.textContent,
      ),
    ).toEqual(['Cảnh 4 — Bốn']);
    filter(/^Hoàn tất/u);
    expect(jobNodes(sceneNode(container, 'Cảnh 2'))).toHaveLength(1);
    filter(/^Tất cả/u);
    await waitFor(() => expect(container.querySelectorAll('details.activity-job')).toHaveLength(6));
  });
});

describe('waiting-job actions (M06-1j2 §4)', () => {
  it.each([
    ['LIVE_AUTHORIZATION_STALE', 'Mở để review lại'],
    ['LIVE_REFERENCE_UNRESOLVED', 'Mở cấu hình tư liệu'],
    ['LIVE_SPEND_CAP_EXCEEDED', 'Mở cảnh để tạo lần mới'],
    ['LIVE_SURFACE_CHANGED', 'Mở cảnh để kiểm tra nhà cung cấp'],
    ['LIVE_PROVIDER_REFERENCE_ATTACH_FAILED', 'Mở cảnh để kiểm tra nhà cung cấp'],
  ])('%s offers a navigation and never an approval of the old job', (code, action) => {
    const onOpen = vi.fn();
    const mocked = client();
    render(
      <I18nProvider locale="vi">
        <StudioErrorProvider locale="vi">
          <GenerationAttention
            generation={generation(`job_${code}`, 'waiting_for_user', false, {
              failure: { code, detail: code, retryable: false },
            })}
            onOpen={onOpen}
            onRefresh={vi.fn(async () => undefined)}
            client={mocked}
          />
        </StudioErrorProvider>
      </I18nProvider>,
    );
    expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual([action]);
    expect(screen.getByText(/tạo một việc mới với phê duyệt mới/u)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: action }));
    expect(onOpen).toHaveBeenCalledOnce();
    expect(mocked.fakeJobsCancel).not.toHaveBeenCalled();
  });
});

/**
 * REFERENCE-UPLOAD-EMPTY-LIBRARY-01 (D-183). A provider-side attach failure and a reference-source
 * failure read differently and send the person to different places.
 */
describe('reference attach failures, by cause', () => {
  const renderResolution = (code: string, detail: string) =>
    render(
      <I18nProvider locale="vi">
        <StudioErrorProvider locale="vi">
          <JobResolution
            generation={generation(`job_${code}`, 'waiting_for_user', false, {
              failure: { code, detail, retryable: false },
            })}
            onOpen={vi.fn()}
            onRefresh={vi.fn(async () => undefined)}
            client={client()}
          />
        </StudioErrorProvider>
      </I18nProvider>,
    );

  it('says the provider step failed, keeps the stage line, and points at the provider', () => {
    const { container } = renderResolution(
      'LIVE_PROVIDER_REFERENCE_ATTACH_FAILED',
      'The provider did not complete attaching a valid reference; nothing was submitted (flow.compose.reference:picker_not_opened)',
    );
    const text = container.textContent ?? '';
    expect(text).toContain('Không thể cung cấp tư liệu cho Google Flow');
    expect(text).toContain(
      'Echoo không thể hoàn tất bước đưa tư liệu vào Flow. Tư liệu trong Echoo vẫn còn nguyên và chưa có nội dung nào được gửi để tạo. Hãy kiểm tra Flow rồi tạo lại.',
    );
    expect(container.querySelector('.failure-stage')?.textContent).toBe(
      'Dừng ở bước: bảng chọn tư liệu không mở ra.',
    );
    expect(
      screen.getByRole('button', { name: 'Mở cảnh để kiểm tra nhà cung cấp' }),
    ).toBeInTheDocument();
    expect(text).not.toContain('Tư liệu đã thiếu hoặc thay đổi');
    expect(text).not.toContain('Mở cấu hình tư liệu');
    expect(screen.queryByRole('button', { name: /Thử lại/u })).toBeNull();
  });

  it('still renders the stage line when the key carries the picker counts', () => {
    const { container } = renderResolution(
      'LIVE_PROVIDER_REFERENCE_ATTACH_FAILED',
      'The provider did not complete attaching a valid reference; nothing was submitted (flow.compose.reference:picker_state_unknown:markers=3:options=0:emptyLine=0)',
    );
    expect(container.querySelector('.failure-stage')?.textContent).toBe(
      'Dừng ở bước: bảng chọn tư liệu chưa hiện rõ trạng thái để đọc.',
    );
  });

  it('keeps the reference-source copy and action for the existing code', () => {
    const { container } = renderResolution(
      'LIVE_REFERENCE_UNRESOLVED',
      'A required reference could not be resolved and attached; nothing was submitted (flow.compose.reference:option_not_found)',
    );
    const text = container.textContent ?? '';
    expect(text).toContain('Tư liệu đã thiếu hoặc thay đổi');
    expect(text).toContain('Không tìm được đúng một tư liệu tham chiếu để đính kèm.');
    expect(screen.getByRole('button', { name: 'Mở cấu hình tư liệu' })).toBeInTheDocument();
    expect(text).not.toContain('Không thể cung cấp tư liệu cho Google Flow');
  });
});

describe('step history', () => {
  it('times each step to the next one and the last to the terminal transition', () => {
    const job = generation('job_steps', 'succeeded', true, { updatedAt: at(10) });
    const steps = jobSteps(
      job,
      [
        event('job_steps', 2, 6, 'recording_result', 5_000),
        event('job_steps', 1, 1, 'downloading', 1_000),
        event('job_other', 1, 1, 'downloading', 1_000),
      ],
      Date.parse(at(100)),
    );
    expect(
      steps.map((step) => [step.event.sequence, step.elapsed, step.running, step.overdue]),
    ).toEqual([
      [1, 5_000, false, true],
      [2, 4_000, false, false],
    ]);
  });
});
