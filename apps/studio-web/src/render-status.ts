export function renderErrorText(code: string) {
  const messages: Record<string, string> = {
    not_configured: 'Chưa cấu hình FFmpeg.',
    directory_missing: 'Không tìm thấy thư mục FFmpeg. Kiểm tra lại trong Hệ thống.',
    ffmpeg_missing: 'Thiếu tệp ffmpeg.exe trong thư mục đã cấu hình.',
    ffprobe_missing: 'Thiếu tệp ffprobe.exe trong thư mục đã cấu hình.',
    not_regular_file: 'FFmpeg hoặc ffprobe không phải tệp chương trình hợp lệ.',
    not_windows_executable: 'FFmpeg hoặc ffprobe không phải chương trình Windows.',
    architecture_mismatch: 'Bản FFmpeg không phù hợp kiến trúc máy. Kiểm tra lại trong Hệ thống.',
    version_unrecognized: 'Không nhận diện được phiên bản FFmpeg. Kiểm tra lại trong Hệ thống.',
    pair_mismatch: 'FFmpeg và ffprobe không cùng bộ cài.',
    capability_missing: 'Bộ FFmpeg thiếu khả năng cần thiết. Kiểm tra lại trong Hệ thống.',
    tool_timeout: 'Kiểm tra FFmpeg quá thời gian. Chạy Kiểm tra lại trong Hệ thống.',
    tool_failed: 'Không chạy được FFmpeg. Chạy Kiểm tra lại trong Hệ thống.',
    identity_changed: 'FFmpeg đã thay đổi. Kiểm tra lại trong Hệ thống.',
    render_toolchain_changed: 'FFmpeg đã thay đổi. Chuẩn bị lại bản kết xuất.',
    render_encoder_missing: 'FFmpeg thiếu bộ mã hóa libx264.',
    missing_binary: 'Không tìm thấy FFmpeg/ffprobe.',
    render_scope_unsupported: 'Bản Phim dạng cũ chỉ xem. Tạo Phim mới để kết xuất.',
    render_film_too_large: 'Phim này lưu và dựng được, nhưng chưa kết xuất được ở quy mô này.',
    render_part_integrity_failed:
      'Tệp phần Cảnh đã hoàn tất bị thiếu hoặc hỏng. Khôi phục tệp gốc đúng SHA-256 rồi thử lại, hoặc tạo bản dựng mới với nguồn/ghim mới. Không thể tự thay tài sản bất biến.',
    render_input_path_unsupported:
      'Đường dẫn tư liệu chứa dấu nháy hoặc ký tự xuống dòng không được hỗ trợ. Chọn kho tư liệu có đường dẫn hợp lệ.',
    render_part_failed: 'Một phần Cảnh chưa kết xuất được. Kiểm tra Cảnh và thử kết xuất lại.',
    film_ref_archived: 'Bản Cảnh đã ghim đang được lưu trữ. Khôi phục Cảnh hoặc đổi bản Cảnh.',
    render_geometry_unsupported: 'Kích thước timeline chưa hỗ trợ xuất.',
    render_fps_unsupported: 'Tốc độ khung hình chưa hỗ trợ xuất.',
    render_sample_rate_unsupported: 'Tần số âm thanh timeline chưa hỗ trợ xuất.',
    EDITOR_SUBTITLE_NEEDS_RECONFORM:
      'Phụ đề cần khớp lại với bản Phim này. Mở tab Phụ đề để xem thay đổi và xác nhận.',
    EDITOR_SUBTITLE_INVALID: 'Kiểm tra thời gian và nội dung phụ đề.',
    EDITOR_SUBTITLE_BURN_IN_BRACES:
      'Bỏ dấu ngoặc nhọn { } trong phụ đề hoặc tắt ghi trực tiếp lên hình để xuất SRT.',
    render_subtitle_filter_missing:
      'FFmpeg hiện tại thiếu bộ lọc subtitles. Có thể tắt ghi trực tiếp lên hình và xuất tệp SRT.',
    render_timeline_empty: 'Bản dựng chưa có thời lượng.',
    EDITOR_SOURCE_UNAVAILABLE: 'Nguồn đã ghim không còn khả dụng.',
    EDITOR_FEATURE_UNSUPPORTED: 'Bản dựng có tính năng chưa hỗ trợ xuất.',
    EDITOR_PROFILE_CONFLICT: 'Định dạng xuất chưa khớp timeline.',
    export_destination_not_configured: 'Chưa chọn thư mục xuất.',
    render_qc_mismatch: 'Tệp kết xuất không đạt kiểm tra cấu trúc.',
    render_true_peak_exceeded: 'Đỉnh thực của tệp đã mã hóa vượt trần −1,5 dBTP.',
    render_loudness_unavailable: 'Chưa đo được âm lượng của tệp đã mã hóa.',
    render_interrupted: 'Kết xuất bị gián đoạn. Có thể thử kết xuất lại.',
    render_history_timeout: 'Cập nhật tiến độ quá thời gian. Echoo sẽ tự kiểm tra lại.',
    render_source_unavailable: 'Nguồn không còn khả dụng. Kiểm tra lại bản dựng.',
    EDITOR_DRAFT_INCOMPLETE: 'Bản dựng còn vị trí trống cần hoàn thiện.',
    EDITOR_RANGE_INVALID: 'Bản dựng chưa có thời lượng hợp lệ để kết xuất.',
    folder_unavailable: 'Thư mục xuất không khả dụng. Kiểm tra lưu trữ dự án.',
    export_io_failed: 'Không thể sao chép tệp. Kiểm tra thư mục xuất.',
    render_revision_conflict: 'Trạng thái đã thay đổi. Danh sách sẽ được cập nhật.',
    render_not_supported: 'Chưa sẵn sàng kết xuất. Kiểm tra FFmpeg trong Hệ thống.',
    checking: 'Đang kiểm tra khả năng kết xuất.',
  };
  return messages[code] ?? 'Chưa thể hoàn thành kết xuất. Mở bản dựng và kiểm tra lại nguồn.';
}
import type { RenderBlocker } from '../../../packages/loopback-transport/src/contracts/index';

export function renderBlockerText(blocker: RenderBlocker) {
  if (
    blocker.code === 'render_film_too_large' &&
    blocker.required &&
    /^[0-9]+$/.test(blocker.required)
  )
    return (
      'Phim này lưu và dựng được, nhưng chưa kết xuất được ở quy mô này (tối đa ' +
      blocker.required +
      ' Cảnh)'
    );
  return renderErrorText(blocker.code);
}

export function renderBlockerCopy(blocker: RenderBlocker): {
  title: string;
  cause: string;
  action: string;
  target: 'system' | 'storage' | 'footage' | 'scene' | 'marker';
} {
  const code = blocker.code;
  const values =
    blocker.actual || blocker.required
      ? `Hiện tại: ${blocker.actual ?? 'chưa xác định'}. Cần: ${blocker.required ?? 'định dạng được hỗ trợ'}.`
      : '';
  const title = renderBlockerText(blocker);
  if (code === 'export_destination_not_configured')
    return {
      title,
      cause:
        'Vẫn kết xuất được vào thư viện của Echoo, nhưng chưa có thư mục để chép tệp ra. Chọn thư mục trong Lưu trữ dự án.',
      action: 'Mở Lưu trữ dự án',
      target: 'storage',
    };
  if (code === 'render_fps_unsupported')
    return {
      title,
      cause: `${values} Khung hình phân số (ví dụ 29,97) chưa hỗ trợ xuất trong M07`,
      action: 'Xem timeline Cảnh',
      target: 'scene',
    };
  if (
    [
      'render_geometry_unsupported',
      'render_sample_rate_unsupported',
      'EDITOR_PROFILE_CONFLICT',
    ].includes(code)
  )
    return {
      title,
      cause: values || 'Định dạng của bản dựng và định dạng xuất phải khớp nhau.',
      action: 'Xem timeline Cảnh',
      target: 'scene',
    };
  if (code === 'render_film_too_large')
    return {
      title,
      cause:
        'Phim vẫn lưu và chỉnh sửa được. Số Cảnh hiện tại: ' +
        (blocker.actual ?? 'chưa xác định') +
        '.',
      action: 'Mở Dựng Phim',
      target: 'scene',
    };
  if (code === 'film_ref_archived' || code === 'render_part_failed')
    return {
      title,
      cause: 'Khôi phục hoặc đổi bản Cảnh đã ghim, rồi chuẩn bị lại bản kết xuất.',
      action: 'Mở Dựng Phim',
      target: 'scene',
    };
  if (code === 'render_scope_unsupported')
    return {
      title,
      cause: 'Ghép các bản dựng Cảnh đã ghim thành một Phim, rồi kết xuất toàn bộ.',
      action: 'Mở Dựng',
      target: 'scene',
    };
  if (code === 'EDITOR_DRAFT_INCOMPLETE')
    return {
      title,
      cause: `${String(blocker.ids?.length ?? 1)} vị trí giữ chỗ cần được thay bằng bản dựng Shot.`,
      action: 'Mở vị trí giữ chỗ',
      target: 'marker',
    };
  if (['EDITOR_SOURCE_UNAVAILABLE', 'render_source_unavailable'].includes(code))
    return {
      title,
      cause: 'Nguồn đã bị lưu trữ, cách ly hoặc không còn khớp với bản đã ghim.',
      action: 'Mở Chọn footage',
      target: 'footage',
    };
  if (['render_timeline_empty', 'EDITOR_RANGE_INVALID'].includes(code))
    return {
      title,
      cause: 'Thêm bản dựng Shot vào Cảnh trước khi kết xuất.',
      action: 'Mở Dựng',
      target: 'scene',
    };
  if (code === 'EDITOR_FEATURE_UNSUPPORTED')
    return {
      title,
      cause: 'M07 chưa xuất chuyển cảnh video hoặc clip có tốc độ khác 1.',
      action: 'Xem bản dựng Cảnh',
      target: 'scene',
    };
  if (['folder_unavailable', 'export_io_failed'].includes(code))
    return {
      title,
      cause: 'Kiểm tra quyền ghi và thư mục xuất đã lưu của dự án.',
      action: 'Mở Lưu trữ dự án',
      target: 'storage',
    };
  if (
    [
      'not_configured',
      'directory_missing',
      'ffmpeg_missing',
      'ffprobe_missing',
      'not_regular_file',
      'not_windows_executable',
      'architecture_mismatch',
      'version_unrecognized',
      'pair_mismatch',
      'capability_missing',
      'tool_timeout',
      'tool_failed',
      'identity_changed',
      'render_encoder_missing',
      'render_not_supported',
      'render_toolchain_changed',
    ].includes(code)
  )
    return {
      title,
      cause: `${title} ${values || 'Cần cặp FFmpeg/ffprobe Windows đã kiểm tra và bộ mã hóa libx264.'}`,
      action: 'Mở Hệ thống → FFmpeg',
      target: 'system',
    };
  return {
    title,
    cause: values || 'Đọc lại bản dựng và kiểm tra nguồn; lý do kỹ thuật nằm trong phần chi tiết.',
    action: 'Mở Dựng',
    target: 'scene',
  };
}
