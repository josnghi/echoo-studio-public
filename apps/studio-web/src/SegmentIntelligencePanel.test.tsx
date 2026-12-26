import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { SegmentIntelligenceView } from '../../../packages/loopback-transport/src/contracts/browser';
import { SegmentIntelligencePanel } from './SegmentIntelligencePanel';
import { I18nProvider } from './i18n';

type State = 'pending' | 'applied' | 'rejected' | 'modified' | 'stale';
const view = (state: State): SegmentIntelligenceView => ({
  contractVersion: 1,
  evaluation: {
    decision: { outcome: 'TECHNICAL_PREFERENCE_REVIEW' },
    candidates: [],
    proposalReviewState: state,
    directorBriefQuota: { used: 1, limit: 2 },
  } as unknown as NonNullable<SegmentIntelligenceView['evaluation']>,
});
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
function client() {
  return {
    studioSegmentIntelligenceRead: vi.fn(async (): Promise<SegmentIntelligenceView> => ({
      contractVersion: 1,
      evaluation: null,
    })),
    studioSegmentIntelligenceEvaluate: vi.fn(
      async (_input: unknown): Promise<SegmentIntelligenceView> => {
        void _input;
        return view('pending');
      },
    ),
  };
}
describe('SegmentIntelligencePanel', () => {
  it.each([
    ['implicit', 'Cảnh này chưa có danh sách shot rõ ràng — hãy nhập lại kịch bản có shots'],
    ['edited', 'Shot đã được sửa sau khi nhập kịch bản Đạo diễn'],
    ['source_absent', 'Chưa có nguồn kịch bản Đạo diễn'],
  ])('P7 names %s through the application error message', async (state, message) => {
    const c = client();
    c.studioSegmentIntelligenceEvaluate.mockRejectedValue(
      Object.assign(new Error(`TECHNICAL_QC_INTENT_UNAVAILABLE: ${state}`), {
        code: 'TECHNICAL_QC_INTENT_UNAVAILABLE',
      }),
    );
    render(
      <I18nProvider locale="vi">
        <SegmentIntelligencePanel client={c} {...props} />
      </I18nProvider>,
    );
    await flush();
    fireEvent.click(screen.getByRole('button', { name: 'Đề xuất chọn đoạn' }));
    await flush();
    expect(screen.getByRole('status')).toHaveTextContent(message);
  });
  it('reads on mount and evaluates only after a person clicks, with technical-only and brief-quota copy', async () => {
    const c = client();
    render(
      <I18nProvider locale="vi">
        <SegmentIntelligencePanel client={c} {...props} />
      </I18nProvider>,
    );
    await flush();
    expect(c.studioSegmentIntelligenceRead).toHaveBeenCalledOnce();
    expect(c.studioSegmentIntelligenceEvaluate).not.toHaveBeenCalled();
    expect(
      screen.getByText(
        'Chỉ xét tín hiệu kỹ thuật (Pass 0) — Chưa xác minh diễn xuất, liên tục, góc máy, chuyển động',
      ),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Đề xuất chọn đoạn' }));
    await flush();
    expect(c.studioSegmentIntelligenceEvaluate).toHaveBeenCalledWith({
      contentId: 'content',
      assemblyId: 'assembly',
      segmentId: 'segment',
      clientRequestId: expect.stringMatching(/^si_/u),
    });
    expect(
      screen.getByText(
        'Đã dùng 1/2 đề xuất tạo lại của Director (không giới hạn quyền tạo video của người dùng)',
      ),
    ).toBeInTheDocument();
    expect(screen.getByText('Trạng thái đề xuất: Chờ duyệt')).toBeInTheDocument();
  });
  it.each([
    ['pending', 'Chờ duyệt'],
    ['applied', 'Đã áp dụng'],
    ['rejected', 'Đã từ chối'],
    ['modified', 'Đã chỉnh sửa'],
    ['stale', 'Đã lỗi thời'],
  ] as const)('reloads the live %s review state without evaluating', async (state, label) => {
    const c = client();
    c.studioSegmentIntelligenceRead.mockResolvedValue(view(state));
    render(
      <I18nProvider locale="vi">
        <SegmentIntelligencePanel client={c} {...props} />
      </I18nProvider>,
    );
    await flush();
    expect(screen.getByText(`Trạng thái đề xuất: ${label}`)).toBeInTheDocument();
    expect(c.studioSegmentIntelligenceEvaluate).not.toHaveBeenCalled();
  });
  it('keeps the request id on a failed attempt, allocates a new id after success, and disables repeated clicks while busy', async () => {
    const c = client();
    c.studioSegmentIntelligenceEvaluate.mockRejectedValueOnce(Error('unavailable'));
    render(
      <I18nProvider locale="vi">
        <SegmentIntelligencePanel client={c} {...props} />
      </I18nProvider>,
    );
    await flush();
    const button = screen.getByRole('button', { name: 'Đề xuất chọn đoạn' });
    fireEvent.click(button);
    await flush();
    expect(screen.getByRole('status')).toHaveTextContent('Không thể đọc hoặc đánh giá đoạn');
    fireEvent.click(button);
    await flush();
    expect(c.studioSegmentIntelligenceEvaluate.mock.calls[0]![0]).toEqual(
      c.studioSegmentIntelligenceEvaluate.mock.calls[1]![0],
    );
    fireEvent.click(button);
    expect(button).toBeDisabled();
    await flush();
    expect(c.studioSegmentIntelligenceEvaluate.mock.calls[2]![0]).not.toEqual(
      c.studioSegmentIntelligenceEvaluate.mock.calls[1]![0],
    );
  });
  it('ignores a response after the selected segment changes', async () => {
    const c = client();
    let resolve!: (v: SegmentIntelligenceView) => void;
    c.studioSegmentIntelligenceEvaluate.mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    const mounted = render(
      <I18nProvider locale="vi">
        <SegmentIntelligencePanel client={c} {...props} />
      </I18nProvider>,
    );
    await flush();
    fireEvent.click(screen.getByRole('button', { name: 'Đề xuất chọn đoạn' }));
    mounted.rerender(
      <I18nProvider locale="vi">
        <SegmentIntelligencePanel client={c} {...props} segmentId="other" />
      </I18nProvider>,
    );
    await flush();
    await act(async () => {
      resolve(view('rejected'));
    });
    expect(screen.queryByText('Trạng thái đề xuất: Đã từ chối')).not.toBeInTheDocument();
  });
});
