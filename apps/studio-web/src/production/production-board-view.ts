import type {
  ProductionBoardView,
  ProductionRunState,
} from '../../../../packages/loopback-transport/src/contracts/studio-production';

export const productionRunLabels: Record<ProductionRunState, string> = {
  draft: 'Bản nháp',
  planning: 'Đang lên kế hoạch',
  plan_review: 'Chờ duyệt kịch bản',
  preproduction: 'Tiền kỳ',
  awaiting_batch_approval: 'Chờ duyệt tạo',
  producing: 'Đang tạo',
  awaiting_review: 'Chờ xem lại',
  editing: 'Đang dựng',
  awaiting_edit_apply: 'Chờ áp dụng đề xuất dựng',
  finishing: 'Hoàn thiện',
  final_review: 'Chờ duyệt cuối',
  exporting: 'Đang xuất',
  completed: 'Hoàn thành',
  completed_with_omissions: 'Hoàn thành có bỏ qua shot',
  paused: 'Đã tạm dừng',
  cancelled: 'Đã hủy',
  failed: 'Gặp lỗi',
};

export const productionItemLabels: Record<ProductionBoardView['items'][number]['state'], string> = {
  planned: 'Đã lên kế hoạch',
  prompt_ready: 'Đã lưu prompt',
  job_specified: 'Chờ duyệt tạo',
  approved: 'Đã duyệt',
  queued: 'Đang chờ',
  preparing: 'Đang chuẩn bị',
  submitted: 'Đã gửi',
  generating: 'Đang tạo',
  acquired: 'Đã nhận take',
  provider_refused: 'Nhà cung cấp từ chối',
  uncertain: 'Chưa rõ kết quả tạo',
  qc_pending: 'Chờ QC',
  qc_held: 'Chờ niêm phong take',
  qc_running: 'Đang QC',
  awaiting_verdict: 'Chờ Đạt / Loại',
  accepted: 'Đạt',
  rejected: 'Loại',
  repair_drafting: 'Đang đề xuất sửa',
  retake_specified: 'Chờ duyệt retake',
  selected: 'Đã chọn dựng',
  in_film: 'Đã đưa vào phim',
  omitted_by_decision: 'Đã quyết định bỏ qua',
};

export const creditLabels: Record<
  ProductionBoardView['credits']['evidence'][number]['class'],
  string
> = {
  quoted: 'Ước tính',
  approved_max: 'Tối đa đã duyệt',
  submitted: 'Đã gửi tạo',
  confirmed_debit: 'Trừ đã xác nhận',
  probable_debit: 'Có khả năng đã trừ',
  uncertain: 'Chưa xác định',
  released_evidence: 'Đã giải phóng theo bằng chứng',
};

export const qcLabels: Record<
  NonNullable<NonNullable<ProductionBoardView['quality']>[number]['verdict']>,
  string
> = {
  consistent: 'Nhất quán',
  defect_possible: 'Có thể có lỗi',
  defect_clear: 'Có lỗi rõ',
  insufficient_evidence: 'Chưa đủ bằng chứng',
};

export function qcFailureLabel(reason: string): string {
  if (reason.includes('TIMEOUT') || reason.includes('DEADLINE')) return 'Hết thời gian chờ agy';
  if (reason.includes('PARSE')) return 'Không đọc được kết quả QC của agy';
  if (reason.includes('SOURCE') || reason.includes('FRAME'))
    return 'Không chuẩn bị được frame của take';
  if (reason === 'WORKFLOW_AI_QC_SUPPLIER_FAILED') return 'agy không trả kết quả QC hợp lệ';
  return reason;
}

const stages: { label: string; states: readonly ProductionRunState[] }[] = [
  { label: 'Ý tưởng', states: ['draft', 'planning'] },
  { label: 'Kịch bản', states: ['plan_review'] },
  { label: 'Tiền kỳ', states: ['preproduction', 'awaiting_batch_approval'] },
  { label: 'Tạo', states: ['producing'] },
  { label: 'QC', states: ['awaiting_review'] },
  { label: 'Dựng', states: ['editing', 'awaiting_edit_apply'] },
  { label: 'Hoàn thiện', states: ['finishing', 'final_review'] },
  { label: 'Xuất', states: ['exporting'] },
];

export function productionStageRail(board: ProductionBoardView) {
  const completed = ['completed', 'completed_with_omissions'].includes(board.run.state);
  const current = stages.findIndex(({ states }) => states.includes(board.run.state));
  return stages.map(({ label }, index) => ({
    label,
    state: completed || index < current ? 'done' : index === current ? 'active' : 'pending',
  }));
}

export function nextProductionAction(board: ProductionBoardView): string {
  if (board.run.state === 'paused') return 'Tiếp tục khi đã sẵn sàng.';
  if (board.jobs.some(({ state }) => state === 'needs_reapproval'))
    return 'Kiểm tra thay đổi và duyệt lại cấu hình tạo.';
  if (board.items.some(({ state }) => state === 'awaiting_verdict'))
    return 'Xem bằng chứng QC và chọn Đạt hoặc Loại.';
  if (board.items.some(({ state }) => state === 'qc_held')) return 'Niêm phong take đang chờ QC.';
  if (board.items.some(({ state }) => state === 'rejected'))
    return 'Xem đề xuất retake hoặc bỏ qua shot.';
  return productionRunLabels[board.run.state];
}
