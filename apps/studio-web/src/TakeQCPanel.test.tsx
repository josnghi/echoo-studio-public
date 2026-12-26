import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  TechnicalQcView,
  TechnicalQcRunView,
} from '../../../packages/loopback-transport/src/contracts/browser';
import { TakeQCPanel } from './TakeQCPanel';
import { I18nProvider } from './i18n';
const idle: TechnicalQcView = { contractVersion: 1, run: null, results: [], conformState: null };
const run = (state: string): TechnicalQcRunView => ({
  runId: 'run',
  state,
  cancelRequested: false,
  revision: 1,
  items: [],
  steps: [],
  outputs: [],
});
const view = (state: string): TechnicalQcView => ({ ...idle, run: run(state) });
const props = {
  contentId: 'content',
  assemblyId: 'assembly',
  segmentId: 'segment',
  revisionKey: '1',
};
const flush = async () => {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
};
afterEach(() => vi.useRealTimers());
describe('TakeQCPanel', () => {
  it.each([
    ['WORKFLOW_TOOLING_MISSING', 'Chưa cấu hình FFmpeg'],
    ['WORKFLOW_TOOLING_UNSUPPORTED', 'Bản FFmpeg không hỗ trợ'],
    ['WORKFLOW_TOOLING_CHANGED', 'Bộ công cụ FFmpeg đã thay đổi'],
    ['DO_NOT_DISPLAY', null],
  ])(
    'explains durable execution tooling reason %s using the same safe copy',
    async (reason, message) => {
      const result = view('needs_review');
      result.run!.steps = [
        { stepId: 'step', itemId: 'item', state: 'needs_review', attemptCount: 1, reason },
      ];
      const ui = render(
        <I18nProvider locale="vi">
          <TakeQCPanel
            {...props}
            client={{
              studioTechnicalQcRead: vi.fn(async () => result),
              studioTechnicalQcStart: vi.fn(),
            }}
          />
        </I18nProvider>,
      );
      await flush();
      if (message) expect(screen.getByRole('alert')).toHaveTextContent(message);
      else expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(ui.container.textContent).not.toContain(reason);
    },
  );
  it.each([
    ['WORKFLOW_TOOLING_MISSING', 'Chưa cấu hình FFmpeg'],
    ['WORKFLOW_TOOLING_UNSUPPORTED', 'Bản FFmpeg không hỗ trợ'],
    ['WORKFLOW_TOOLING_CHANGED', 'Bộ công cụ FFmpeg đã thay đổi'],
    ['WORKFLOW_TOOLING_UNKNOWN', 'Không nhận được kết quả. Thử lại'],
  ])('explains tooling refusal %s without displaying adapter text', async (code, message) => {
    const c = {
      studioTechnicalQcRead: vi.fn(async () => idle),
      studioTechnicalQcStart: vi.fn(async () => {
        throw Object.assign(new Error('DO_NOT_DISPLAY'), { code });
      }),
    };
    const ui = render(
      <I18nProvider locale="vi">
        <TakeQCPanel {...props} client={c} />
      </I18nProvider>,
    );
    await flush();
    fireEvent.click(screen.getByRole('button', { name: 'Kiểm tra kỹ thuật' }));
    await flush();
    expect(screen.getByRole('alert')).toHaveTextContent(message);
    expect(ui.container.textContent).not.toContain('DO_NOT_DISPLAY');
  });
  it.each(['unknown_state', '__proto__', 'DO_NOT_DISPLAY'])(
    'P7 keeps unknown state %s generic and never renders transport text',
    async (state) => {
      const c = {
        studioTechnicalQcRead: vi.fn(async () => {
          throw Object.assign(new Error(`TECHNICAL_QC_INTENT_UNAVAILABLE: ${state}`), {
            code: 'TECHNICAL_QC_INTENT_UNAVAILABLE',
          });
        }),
        studioTechnicalQcStart: vi.fn(),
      };
      const ui = render(
        <I18nProvider locale="vi">
          <TakeQCPanel {...props} client={c} />
        </I18nProvider>,
      );
      await flush();
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Shot chưa có ý định Đạo diễn hiện hành.',
      );
      expect(ui.container.textContent).not.toContain(state);
    },
  );
  it.each([
    ['implicit', 'Cảnh này chưa có danh sách shot rõ ràng — hãy nhập lại kịch bản có shots'],
    ['source_absent', 'Chưa có nguồn kịch bản Đạo diễn'],
    ['source_corrupt', 'Nguồn kịch bản Đạo diễn bị lỗi'],
    ['binding_inconsistent', 'Liên kết kịch bản Đạo diễn không nhất quán'],
    ['unbound', 'Shot chưa được liên kết với kịch bản Đạo diễn'],
    ['edited', 'Shot đã được sửa sau khi nhập kịch bản Đạo diễn'],
    ['moved', 'Shot đã đổi cảnh hoặc vị trí'],
    ['archived', 'Shot đã được lưu trữ'],
  ])('P7 names the actual %s intent refusal', async (state, message) => {
    const c = {
      studioTechnicalQcRead: vi.fn(async () => idle),
      studioTechnicalQcStart: vi.fn(async () => {
        throw Object.assign(new Error(`TECHNICAL_QC_INTENT_UNAVAILABLE: ${state}`), {
          code: 'TECHNICAL_QC_INTENT_UNAVAILABLE',
        });
      }),
    };
    render(
      <I18nProvider locale="vi">
        <TakeQCPanel {...props} client={c} />
      </I18nProvider>,
    );
    await flush();
    fireEvent.click(screen.getByRole('button', { name: 'Kiểm tra kỹ thuật' }));
    await flush();
    expect(screen.getByRole('alert')).toHaveTextContent(message);
  });
  it('names unsupported client methods and disables start', async () => {
    render(
      <I18nProvider locale="vi">
        <TakeQCPanel {...props} client={{}} />
      </I18nProvider>,
    );
    await flush();
    expect(screen.getByRole('status')).toHaveTextContent(
      'Phiên bản này chưa hỗ trợ kiểm tra kỹ thuật.',
    );
    expect(screen.getByRole('button', { name: 'Kiểm tra kỹ thuật' })).toBeDisabled();
  });
  it('starts only on click, polls active work at 1500ms, and stops at terminal state', async () => {
    vi.useFakeTimers();
    const client = {
      studioTechnicalQcStart: vi.fn(async () => run('queued')),
      studioTechnicalQcRead: vi
        .fn()
        .mockResolvedValueOnce(idle)
        .mockResolvedValueOnce(view('running'))
        .mockResolvedValue(view('completed')),
    };
    render(
      <I18nProvider locale="vi">
        <TakeQCPanel {...props} client={client} />
      </I18nProvider>,
    );
    await flush();
    expect(client.studioTechnicalQcStart).not.toHaveBeenCalled();
    expect(client.studioTechnicalQcRead).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6000);
    });
    expect(client.studioTechnicalQcRead).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Kiểm tra kỹ thuật' }));
    await flush();
    expect(client.studioTechnicalQcStart).toHaveBeenCalledWith(
      expect.objectContaining({
        contentId: 'content',
        assemblyId: 'assembly',
        segmentId: 'segment',
        clientRequestId: expect.any(String),
      }),
    );
    expect(screen.getByText('Đang kiểm tra')).toBeInTheDocument();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1499);
    });
    expect(client.studioTechnicalQcRead).toHaveBeenCalledTimes(2);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(screen.getByText('Đã hoàn tất')).toBeInTheDocument();
    const count = client.studioTechnicalQcRead.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6000);
    });
    expect(client.studioTechnicalQcRead).toHaveBeenCalledTimes(count);
  });
  it('cancels polling on unmount', async () => {
    vi.useFakeTimers();
    const client = {
      studioTechnicalQcStart: vi.fn(async () => run('queued')),
      studioTechnicalQcRead: vi.fn(async () => view('running')),
    };
    const ui = render(
      <I18nProvider locale="vi">
        <TakeQCPanel {...props} client={client} />
      </I18nProvider>,
    );
    await flush();
    ui.unmount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10000);
    });
    expect(client.studioTechnicalQcRead).toHaveBeenCalledTimes(1);
  });
  it('shows stored technical summary and the exact A2 insufficient message without raw codes or an implied proposal', async () => {
    const result: TechnicalQcView = {
      ...view('completed_with_issues'),
      conformState: 'CONFORM_NOT_AVAILABLE',
      results: [
        {
          runId: 'run',
          itemId: 'item',
          runState: 'completed_with_issues',
          itemState: 'insufficient',
          stepState: 'completed',
          segmentId: 'segment',
          segmentRevision: 1,
          assetSha256: 'a'.repeat(64),
          assemblyId: 'assembly',
          clipRange: {
            sourceId: 'source',
            inPTS: '0',
            outPTS: '300',
            timebase: { num: 1, den: 30 },
          },
          result: {
            state: 'published',
            attemptId: 'attempt',
            attemptState: 'completed',
            reportDigest: 'b'.repeat(64),
            outcome: 'TECHNICAL_FAIL',
            coverage: {
              coverageComplete: true,
              clipRange: {
                sourceId: 'source',
                inPTS: '0',
                outPTS: '300',
                timebase: { num: 1, den: 30 },
              },
            },
            findings: [
              {
                kind: 'black_segment',
                severity: 'FAIL',
                inPTS: '0',
                outPTS: '15',
                timebase: { num: 1, den: 30 },
              },
            ],
          },
        },
      ],
    };
    result.run!.outputs = [
      {
        kind: 'outcome',
        outcome: 'insufficient',
        reason: 'INSUFFICIENT_FOOTAGE',
        digest: 'c'.repeat(64),
      },
    ];
    const client = {
      studioTechnicalQcStart: vi.fn(async () => run('queued')),
      studioTechnicalQcRead: vi.fn(async () => result),
    };
    const { container } = render(
      <I18nProvider locale="vi">
        <TakeQCPanel {...props} client={client} />
      </I18nProvider>,
    );
    await flush();
    expect(screen.getByRole('heading', { name: 'Kỹ thuật (Pass 0)' })).toBeInTheDocument();
    expect(
      screen.getByText('Không đủ footage sạch trong clip hiện tại để bỏ đoạn lỗi'),
    ).toBeInTheDocument();
    expect(screen.getByText('Chưa có đề xuất khớp thời lượng')).toBeInTheDocument();
    expect(screen.getByText(/Đoạn hình đen · Lỗi/u)).toBeInTheDocument();
    expect(container.textContent).not.toMatch(
      /INSUFFICIENT_FOOTAGE|TECHNICAL_FAIL|completed_with_issues|cinematic|điện ảnh/u,
    );
    expect(client.studioTechnicalQcStart).not.toHaveBeenCalled();
  });
  it('discards a late result when the selected segment changes', async () => {
    let finish!: (v: TechnicalQcView) => void;
    const client = {
      studioTechnicalQcStart: vi.fn(async () => run('queued')),
      studioTechnicalQcRead: vi
        .fn()
        .mockImplementationOnce(
          () =>
            new Promise<TechnicalQcView>((r) => {
              finish = r;
            }),
        )
        .mockResolvedValue(idle),
    };
    const ui = render(
      <I18nProvider locale="vi">
        <TakeQCPanel {...props} client={client} />
      </I18nProvider>,
    );
    ui.rerender(
      <I18nProvider locale="vi">
        <TakeQCPanel {...props} segmentId="other" client={client} />
      </I18nProvider>,
    );
    await flush();
    await act(async () => {
      finish(view('failed'));
    });
    expect(screen.queryByText('Kiểm tra thất bại')).not.toBeInTheDocument();
    expect(screen.getByText('Chưa có kết quả kỹ thuật cho đoạn này.')).toBeInTheDocument();
  });
  it('renders named intent and duration refusals as Vietnamese text', async () => {
    const client = {
      studioTechnicalQcRead: vi.fn(async () => idle),
      studioTechnicalQcStart: vi.fn(async () => {
        throw Object.assign(new Error('Duration mismatch'), {
          code: 'TECHNICAL_QC_DURATION_MISMATCH',
        });
      }),
    };
    render(
      <I18nProvider locale="vi">
        <TakeQCPanel {...props} client={client} />
      </I18nProvider>,
    );
    await flush();
    fireEvent.click(screen.getByRole('button', { name: 'Kiểm tra kỹ thuật' }));
    await flush();
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Thời lượng clip không khớp thời lượng biên tập của shot.',
    );
  });
});
