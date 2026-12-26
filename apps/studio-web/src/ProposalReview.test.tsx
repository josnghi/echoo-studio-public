import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type {
  EditProposalV1,
  EditorRecord,
  EditorCommandResult,
} from '../../../packages/contracts/src/studio-editor';
import { ProposalReview } from './ProposalReview';
import { I18nProvider } from './i18n';
import { multitrackEditorDocument } from '../../../tests/helpers/editor';
const digest = 'a'.repeat(64);
const p: EditProposalV1 = {
  schemaVersion: 1,
  proposalId: 'proposal',
  proposalDigest: digest,
  producer: { kind: 'm08_qc_pass0', name: 'technical_trim_producer', version: 1 },
  contentId: 'content',
  assemblyId: 'assembly',
  timelineId: 'timeline',
  targetAssemblyRevision: 1,
  targetTimelineRevision: 2,
  targetDocumentDigest: digest,
  profileId: 'profile',
  profileVersion: 1,
  profileDigest: digest,
  sourceBindings: [],
  operations: [
    {
      kind: 'trim',
      clipId: 'clip',
      edge: 'in',
      sourceInPTS: '15',
      sourceOutPTS: '300',
      rippleTrackIds: [],
    },
  ],
  evidence: [],
  assessments: [],
  uncertainty: { categories: [], missingEvidence: [], assumptions: [] },
  requiredValidation: [],
  createdAt: '2026-11-05T00:00:00.000Z',
};
const row = {
  proposalId: p.proposalId,
  proposalDigest: digest,
  state: 'pending',
  reviewRevision: 3,
  targetTimelineRevision: 2,
};
const receipt: EditorCommandResult = {
  schemaVersion: 1,
  commandId: 'command',
  kind: 'edit',
  id: 'timeline',
  revision: 3,
  historyCursorId: 'history',
  allocated: [],
};
function client() {
  return {
    studioEditorRead: vi.fn(async (input: unknown): Promise<EditorRecord> => ({
      id: 'id',
      kind: 'proposal',
      revision: 1,
      data:
        (input as { kind: string }).kind === 'proposals' ? { proposals: [row] } : { document: p },
    })),
    studioEditorRootCommand: vi.fn(async (input: unknown) => {
      void input;
      return receipt;
    }),
  };
}
const flush = async () => {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
};
describe('ProposalReview', () => {
  it('WS-P10 describes a same-segment slip in seconds for linked picture and original audio', async () => {
    const c = client(),
      doc = multitrackEditorDocument(1);
    doc.clips[0]!.id = 'clip';
    doc.clips[0]!.segmentId = 'segment';
    doc.clips[0]!.sourceInPTS = '0';
    doc.clips[0]!.linkedGroupId = 'av';
    doc.linkedGroups = [{ id: 'av', clipIds: ['clip', 'audio'] }];
    c.studioEditorRead.mockImplementation(async (input) => ({
      id: 'id',
      kind: 'proposal',
      revision: 1,
      data:
        (input as { kind: string }).kind === 'proposals'
          ? { proposals: [row] }
          : {
              document: {
                ...p,
                operations: [
                  {
                    kind: 'replaceTake',
                    clipId: 'clip',
                    segmentId: 'segment',
                    segmentRevision: doc.clips[0]!.segmentRevision,
                    sourceInPTS: '6144',
                    preservePositionAndDuration: true,
                  },
                ],
              },
            },
    }));
    render(
      <I18nProvider locale="vi">
        <ProposalReview
          client={c}
          timelineId="timeline"
          revisionKey="2"
          document={doc}
          segmentTimebase={() => ({ num: 1, den: 12288 })}
        />
      </I18nProvider>,
    );
    await flush();
    fireEvent.click(screen.getByRole('button', { name: 'Xem nội dung đề xuất' }));
    await flush();
    expect(screen.getByText('Dời khoảng nguồn +0.5 s')).toBeInTheDocument();
    expect(screen.getByText('Hình + âm thanh gốc:')).toBeInTheDocument();
    expect(screen.queryByText(/Cắt đoạn lỗi/)).not.toBeInTheDocument();
    expect(c.studioEditorRootCommand).not.toHaveBeenCalled();
  });
  it.each(['trim', 'replaceTake'] as const)(
    'labels imported %s footage by filename before person Apply',
    async (kind) => {
      const c = client(),
        doc = multitrackEditorDocument(1);
      doc.clips[0]!.id = 'clip';
      doc.clips[0]!.segmentId = 'import_segment';
      const proposal = {
        ...p,
        operations:
          kind === 'trim'
            ? p.operations
            : [
                {
                  kind: 'replaceTake' as const,
                  clipId: 'clip',
                  segmentId: 'import_segment',
                  segmentRevision: 1,
                  sourceInPTS: '0',
                  preservePositionAndDuration: true as const,
                },
              ],
      };
      c.studioEditorRead.mockImplementation(async (input) => ({
        id: 'id',
        kind: 'proposal',
        revision: 1,
        data:
          (input as { kind: string }).kind === 'proposals'
            ? { proposals: [row] }
            : { document: proposal },
      }));
      const label = vi.fn((id: string) =>
        id === 'import_segment' ? 'Video nhập · Video Test.mp4' : 'Take khác',
      );
      render(
        <I18nProvider locale="vi">
          <ProposalReview
            client={c}
            timelineId="timeline"
            revisionKey="2"
            document={doc}
            segmentLabel={label}
          />
        </I18nProvider>,
      );
      await flush();
      fireEvent.click(screen.getByRole('button', { name: 'Xem nội dung đề xuất' }));
      await flush();
      expect(screen.getByText('Video nhập · Video Test.mp4 ·')).toBeInTheDocument();
      expect(label).toHaveBeenCalledWith('import_segment');
      expect(screen.queryByText('Take khác ·')).not.toBeInTheDocument();
      expect(c.studioEditorRootCommand).not.toHaveBeenCalled();
    },
  );

  it.each(['trim', 'replaceTake'] as const)(
    'labels a linked %s as picture and original audio before Apply',
    async (kind) => {
      const c = client(),
        doc = multitrackEditorDocument(4);
      const video = doc.clips[0]!,
        audio = doc.clips[2]!;
      video.id = 'clip';
      video.linkedGroupId = audio.linkedGroupId = 'av';
      doc.clips = [video, audio];
      doc.linkedGroups = [{ id: 'av', clipIds: [video.id, audio.id] }];
      const proposal = {
        ...p,
        operations:
          kind === 'trim'
            ? p.operations
            : [
                {
                  kind: 'replaceTake',
                  clipId: 'clip',
                  segmentId: 'new',
                  segmentRevision: 1,
                  sourceInPTS: '0',
                  preservePositionAndDuration: true,
                },
              ],
      };
      c.studioEditorRead.mockImplementation(async (input) => ({
        id: 'id',
        kind: 'proposal',
        revision: 1,
        data:
          (input as { kind: string }).kind === 'proposals'
            ? { proposals: [row] }
            : { document: proposal },
      }));
      render(
        <I18nProvider locale="vi">
          <ProposalReview client={c} timelineId="timeline" revisionKey="2" document={doc} />
        </I18nProvider>,
      );
      await flush();
      fireEvent.click(screen.getByRole('button', { name: 'Xem nội dung đề xuất' }));
      await flush();
      expect(screen.getByText('Hình + âm thanh gốc:')).toBeInTheDocument();
      expect(c.studioEditorRootCommand).not.toHaveBeenCalled();
    },
  );
  it('projects replaceTake in Vietnamese before any command is sent', async () => {
    const c = client();
    c.studioEditorRead.mockImplementation(async (input: unknown): Promise<EditorRecord> => ({
      id: 'id',
      kind: 'proposal',
      revision: 1,
      data:
        (input as { kind: string }).kind === 'proposals'
          ? { proposals: [row] }
          : {
              document: {
                ...p,
                operations: [
                  {
                    kind: 'replaceTake',
                    clipId: 'clip',
                    segmentId: 'take2',
                    segmentRevision: 4,
                    sourceInPTS: '0',
                    preservePositionAndDuration: true,
                  },
                  ...p.operations,
                ],
              },
            },
    }));
    render(
      <I18nProvider locale="vi">
        <ProposalReview client={c} timelineId="timeline" revisionKey="2" />
      </I18nProvider>,
    );
    await flush();
    fireEvent.click(screen.getByRole('button', { name: 'Xem nội dung đề xuất' }));
    await flush();
    expect(
      screen.getByText(
        'Đổi take sang đoạn take2 (phiên bản 4), từ PTS 0; giữ vị trí và thời lượng.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByText('Cắt đoạn lỗi ở đầu: 15–300')).toBeInTheDocument();
    expect(c.studioEditorRootCommand).not.toHaveBeenCalled();
  });
  it('names an unsupported review client without issuing commands', async () => {
    render(
      <I18nProvider locale="vi">
        <ProposalReview client={{}} timelineId="timeline" revisionKey="1" />
      </I18nProvider>,
    );
    await flush();
    expect(screen.getByText('Phiên bản này chưa hỗ trợ duyệt đề xuất.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Áp dụng' })).not.toBeInTheDocument();
  });
  it.each([
    ['Áp dụng', 'applyProposal', 'Đã áp dụng. Có thể hoàn tác bằng lịch sử bản dựng.'],
    ['Từ chối', 'rejectProposal', 'Đã từ chối. Bản dựng không thay đổi.'],
  ])('runs %s only after explicit review and click', async (label, kind, message) => {
    const c = client(),
      changed = vi.fn();
    render(
      <I18nProvider locale="vi">
        <ProposalReview client={c} timelineId="timeline" revisionKey="2" onChanged={changed} />
      </I18nProvider>,
    );
    await flush();
    expect(c.studioEditorRead).toHaveBeenCalledWith({ kind: 'proposals', id: 'timeline' });
    expect(c.studioEditorRootCommand).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Áp dụng' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Xem nội dung đề xuất' }));
    await flush();
    expect(screen.getByText('Cắt đoạn lỗi ở đầu: 15–300')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sửa' })).toBeDisabled();
    expect(c.studioEditorRootCommand).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: label }));
    await flush();
    const input = c.studioEditorRootCommand.mock.calls[0]?.[0];
    expect(input).toEqual(
      expect.objectContaining({
        schemaVersion: 1,
        actorKind: 'person',
        kind,
        proposalId: 'proposal',
        proposalDigest: digest,
        expectedReviewRevision: 3,
        commandId: expect.any(String),
      }),
    );
    if (kind === 'applyProposal')
      expect(input).toEqual(
        expect.objectContaining({
          expectedTimelineRevision: 2,
          applyPolicy: expect.objectContaining({ mode: 'review_each' }),
        }),
      );
    else expect(input).not.toHaveProperty('expectedTimelineRevision');
    expect(screen.getByText(message)).toBeInTheDocument();
    expect(changed).toHaveBeenCalledTimes(1);
  });
  it('keeps a stale refusal visible without retrying or applying automatically', async () => {
    const c = client();
    c.studioEditorRootCommand.mockRejectedValue({ code: 'EDITOR_PROPOSAL_STALE' });
    render(
      <I18nProvider locale="vi">
        <ProposalReview client={c} timelineId="timeline" revisionKey="2" />
      </I18nProvider>,
    );
    await flush();
    fireEvent.click(screen.getByRole('button', { name: 'Xem nội dung đề xuất' }));
    await flush();
    fireEvent.click(screen.getByRole('button', { name: 'Áp dụng' }));
    await flush();
    expect(
      screen.getByText('Đề xuất đã cũ hoặc vừa được duyệt. Tải lại để xem trạng thái hiện tại.'),
    ).toBeInTheDocument();
    expect(c.studioEditorRootCommand).toHaveBeenCalledTimes(1);
  });
  it('refreshes on timeline change and never offers nonpending proposals', async () => {
    const c = client();
    c.studioEditorRead.mockResolvedValue({
      id: 'other',
      kind: 'proposals',
      revision: 1,
      data: { proposals: [{ ...row, state: 'applied' }] },
    });
    const ui = render(
      <I18nProvider locale="vi">
        <ProposalReview client={c} timelineId="timeline" revisionKey="2" />
      </I18nProvider>,
    );
    await flush();
    expect(screen.getByText('Chưa có đề xuất chờ duyệt.')).toBeInTheDocument();
    ui.rerender(
      <I18nProvider locale="vi">
        <ProposalReview client={c} timelineId="other" revisionKey="1" />
      </I18nProvider>,
    );
    await flush();
    expect(c.studioEditorRead).toHaveBeenLastCalledWith({ kind: 'proposals', id: 'other' });
    expect(c.studioEditorRootCommand).not.toHaveBeenCalled();
  });
});
