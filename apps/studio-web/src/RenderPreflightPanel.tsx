import type {
  RenderBlocker,
  RenderPreflight,
} from '../../../packages/loopback-transport/src/contracts/index';
import { Button } from './ui';
import { renderBlockerCopy, renderErrorText } from './render-status';

export type RenderFix = (
  target: 'system' | 'storage' | 'footage' | 'scene' | 'marker',
  id?: string,
) => void;
export function RenderBlockerRow({ blocker, onFix }: { blocker: RenderBlocker; onFix: RenderFix }) {
  const copy = renderBlockerCopy(blocker);
  return (
    <div className={`render-blocker ${blocker.severity}`}>
      <strong>
        {blocker.severity === 'error' ? '✗' : '⚠'} {copy.title}
      </strong>
      <p>{copy.cause}</p>
      <Button size="sm" onClick={() => onFix(copy.target, blocker.ids?.[0])}>
        {copy.action}
      </Button>
    </div>
  );
}
export function RenderPreflightPanel({
  value,
  loading,
  failure,
  onFix,
}: {
  value: RenderPreflight | null;
  loading: boolean;
  failure: string | null;
  onFix: RenderFix;
}) {
  const groups = [
    [
      'FFmpeg',
      (b: RenderBlocker) =>
        [
          'not_configured',
          'identity_changed',
          'render_encoder_missing',
          'render_not_supported',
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
        ].includes(b.code),
    ],
    [
      'Định dạng',
      (b: RenderBlocker) =>
        [
          'render_geometry_unsupported',
          'render_fps_unsupported',
          'render_sample_rate_unsupported',
          'EDITOR_PROFILE_CONFLICT',
        ].includes(b.code),
    ],
    [
      'Bản dựng hoàn chỉnh',
      (b: RenderBlocker) =>
        [
          'EDITOR_DRAFT_INCOMPLETE',
          'render_timeline_empty',
          'EDITOR_FEATURE_UNSUPPORTED',
          'render_scope_unsupported',
          'render_film_too_large',
          'film_ref_archived',
        ].includes(b.code),
    ],
    [
      'Nguồn',
      (b: RenderBlocker) =>
        ['EDITOR_SOURCE_UNAVAILABLE', 'render_source_unavailable'].includes(b.code),
    ],
    ['Thư mục xuất', (b: RenderBlocker) => b.code === 'export_destination_not_configured'],
  ] as const;
  const known = new Set(groups.flatMap(([, match]) => value?.blockers.filter(match) ?? []));
  return (
    <section className="render-preflight" aria-label="Kiểm tra trước khi xuất">
      <h3>Kiểm tra trước khi xuất</h3>
      {loading && <p role="status">Đang kiểm tra…</p>}
      {failure && <RenderBlockerRow blocker={{ code: failure, severity: 'error' }} onFix={onFix} />}
      {!value && !loading && !failure && (
        <p>Chưa có bản dựng để kiểm tra. Tạo bản dựng Cảnh trong Dựng.</p>
      )}
      {value?.timeline && (
        <p className="render-timeline-profile">
          Timeline: {value.timeline.width}×{value.timeline.height} · {value.timeline.fps.num}/
          {value.timeline.fps.den} fps · {value.timeline.sampleRate} Hz · {value.timeline.fitPolicy}
        </p>
      )}
      {value && (
        <ul>
          {groups.map(([label, match]) => {
            const blockers = value.blockers.filter(match),
              error = blockers.some((b) => b.severity === 'error');
            return (
              <li key={label}>
                <h4>
                  {error ? '✗' : blockers.length ? '⚠' : '✓'} {label}
                </h4>
                {blockers.length ? (
                  blockers.map((b) => <RenderBlockerRow key={b.code} blocker={b} onFix={onFix} />)
                ) : (
                  <p>
                    {label === 'FFmpeg'
                      ? 'Bộ mã hóa sẵn sàng.'
                      : label === 'Định dạng'
                        ? value.preset
                          ? `${String(value.preset.width)}×${String(value.preset.height)} · ${String(value.preset.fps.num)}/${String(value.preset.fps.den)} fps · ${String(value.preset.sampleRate)} Hz`
                          : 'Chưa xác định.'
                        : label === 'Thư mục xuất'
                          ? value.destination.folder
                          : label === 'Nguồn'
                            ? 'Nguồn đã ghim còn khả dụng.'
                            : 'Bản dựng có thể kết xuất.'}
                  </p>
                )}
              </li>
            );
          })}
          {value.blockers
            .filter((b) => !known.has(b))
            .map((b) => (
              <li key={b.code}>
                <RenderBlockerRow blocker={b} onFix={onFix} />
              </li>
            ))}
        </ul>
      )}
      {(value ?? failure) && (
        <details>
          <summary>Chi tiết kỹ thuật</summary>
          <pre>
            {value
              ? JSON.stringify(value.blockers, null, 2)
              : failure && renderErrorText(failure) + '\n' + failure}
          </pre>
        </details>
      )}
    </section>
  );
}
