import { VIDEO_TRANSITION_PREVIEW_DISCLOSURE } from '../../../packages/loopback-transport/src/browser-client/index';
import type {
  EditorLibraryView,
  RenderBlocker,
  FilmView,
  TimelineDocumentV1,
} from '../../../packages/loopback-transport/src/contracts/index';
import { shotStatus } from './scene-model';
import { renderBlockerCopy } from './render-status';

type Scene = EditorLibraryView['scenes'][number];
/** Conservative local bypass: deciding this performs no source reads or hidden verification. */
export function sceneNativeAudioEligible(document: TimelineDocumentV1) {
  if (document.ducking.some((route) => route.enabled)) return false;
  if (document.transitions.some((transition) => transition.kind === 'audio_crossfade'))
    return false;
  return document.clips
    .filter((clip) => !clip.archived && clip.lanes.includes('audio'))
    .every((clip) => {
      const track = document.tracks.find((candidate) => candidate.id === clip.trackId);
      return (
        !!track &&
        (clip.lanes.includes('video') ||
          (clip.linkedGroupId !== null &&
            document.clips.some(
              (v) =>
                !v.archived &&
                v.enabled &&
                v.lanes.includes('video') &&
                v.linkedGroupId === clip.linkedGroupId &&
                v.segmentId === clip.segmentId &&
                v.segmentRevision === clip.segmentRevision &&
                v.sourceInPTS === clip.sourceInPTS &&
                v.sourceOutPTS === clip.sourceOutPTS &&
                document.tracks.some((t) => t.id === v.trackId && t.enabled && !t.archived) &&
                v.startFrame === clip.startFrame &&
                v.durationFrames === clip.durationFrames,
            ))) &&
        clip.enabled &&
        track.enabled &&
        !clip.muted &&
        !track.muted &&
        !track.archived &&
        clip.gainDb + track.gainDb === 0 &&
        !clip.fades.in &&
        !clip.fades.out &&
        !track.fades.in &&
        !track.fades.out
      );
    });
}
/** Compiler-verified audio effects are auditioned; visual effects remain disclosed. */
export function auditionedPreviewDifferences(
  differences: FilmView['previewDifferences'],
  active: boolean,
): FilmView['previewDifferences'] {
  if (!active) return differences;
  return differences
    .flatMap((difference) => {
      if (['scene_audio', 'film_audio'].includes(difference.kind)) return [];
      const remaining = difference.remainingWhenAudioActive;
      if (remaining === null) return [];
      return [remaining ? { ...difference, ...remaining } : difference];
    })
    .map((difference) =>
      difference.kind === 'ducking'
        ? { ...difference, label: 'Ducking: xem thử xấp xỉ · bản Xuất chính xác theo FFmpeg' }
        : difference,
    );
}
/** Single-video preview intentionally leaves these authored effects to the render compiler. */
export function collectScenePreviewDifferences(
  document: TimelineDocumentV1,
  sourceNames?: ReadonlyMap<string, string>,
): FilmView['previewDifferences'] {
  const out: FilmView['previewDifferences'] = [];
  const clips = document.clips.filter((c) => !c.archived),
    tracks = document.tracks.filter((t) => !t.archived);
  const audio = clips.filter((c) => !c.lanes.includes('video'));
  if (audio.length)
    out.push({
      kind: 'scene_audio',
      ids: audio.map((c) => c.id),
      label: `Âm thanh riêng của Cảnh chỉ nghe ở bản kết xuất: ${audio.map((c, i) => sourceNames?.get(c.id) ?? `${{ music: 'Nhạc nền', dialogue: 'Lời dẫn', sfx: 'Hiệu ứng', source: 'Âm thanh gốc' }[c.audioRole]} · đoạn ${String(i + 1)}`).join(', ')}`,
    });
  const items = [...clips, ...tracks];
  for (const [kind, ids] of [
    ['gain_mute', items.filter((i) => i.gainDb !== 0 || i.muted || !i.enabled).map((i) => i.id)],
    [
      'fades',
      items
        .filter((i) =>
          [i.fades.in, i.fades.out, i.opacityFades.in, i.opacityFades.out].some((f) => f !== null),
        )
        .map((i) => i.id),
    ],
    ['ducking', document.ducking.filter((d) => d.enabled).map((d) => d.id)],
    ['crossfades', document.transitions.map((t) => t.id)],
    [
      'placeholders',
      document.markers.filter((m) => !m.archived && m.reservesTime).map((m) => m.id),
    ],
  ] as const)
    if (ids.length)
      out.push({
        kind,
        ids,
        label:
          kind === 'crossfades' && document.transitions.some((t) => t.kind === 'video')
            ? VIDEO_TRANSITION_PREVIEW_DISCLOSURE +
              (document.transitions.some((t) => t.kind === 'audio_crossfade')
                ? ' · Crossfade âm thanh chỉ nghe đầy đủ ở bản kết xuất'
                : '')
            : `${{ gain_mute: 'Âm lượng / tắt tiếng', fades: 'Fade', ducking: 'Ducking', crossfades: 'Chuyển cảnh', placeholders: 'Vị trí giữ chỗ' }[kind]} chỉ nghe/xem đầy đủ ở bản kết xuất`,
        ...(['gain_mute', 'fades', 'crossfades'].includes(kind)
          ? {
              remainingWhenAudioActive: (() => {
                const visual =
                  kind === 'crossfades'
                    ? document.transitions
                        .filter((transition) => transition.kind !== 'audio_crossfade')
                        .map((transition) => transition.id)
                    : items
                        .filter((item) =>
                          kind === 'fades'
                            ? !!item.opacityFades.in || !!item.opacityFades.out
                            : !item.enabled &&
                              ('lanes' in item
                                ? item.lanes.includes('video')
                                : item.kind === 'video'),
                        )
                        .map((item) => item.id);
                return visual.length
                  ? {
                      ids: visual,
                      label: `${{ gain_mute: 'Bật/tắt hình', fades: 'Fade độ mờ', crossfades: 'Chuyển cảnh hình' }[kind as 'gain_mute' | 'fades' | 'crossfades']} chỉ xem đầy đủ ở bản kết xuất`,
                    }
                  : null;
              })(),
            }
          : {}),
      });
  if (clips.length)
    out.push({ kind: 'limiter', ids: [], label: 'Limiter chỉ áp dụng ở bản kết xuất' });
  return out;
}
export function nextEditorStep(
  scene: Scene,
  library: EditorLibraryView,
  blockers: RenderBlocker[] = [],
  ready = false,
) {
  const active = scene.assemblies.find(
    (a) => !a.archived && a.assemblyId === scene.owner?.activeAssemblyId,
  );
  const missing = scene.shots
    .filter((s) => !s.archived)
    .find((s) => {
      const status = shotStatus(s, active?.blocks ?? []);
      return status.kind === 'no_build' || status.kind === 'draft_not_active';
    });
  if (missing)
    return {
      text: `${shotStatus(missing).kind === 'draft_not_active' ? 'Hoàn tất' : 'Chọn footage cho'} Shot ${String(missing.shotOrder ?? 1)}`,
      action: `Mở Shot ${String(missing.shotOrder ?? 1)}`,
      target: 'footage' as const,
      id: missing.key,
    };
  if (!active)
    return {
      text: 'Tạo bản dựng Cảnh',
      action: 'Tạo bản dựng Cảnh',
      target: 'create' as const,
      id: '',
    };
  const reservation = active.reservations[0];
  if (reservation)
    return {
      text: `Thay ${String(active.reservations.length)} vị trí giữ chỗ`,
      action: 'Mở vị trí giữ chỗ',
      target: 'marker' as const,
      id: reservation.markerId,
    };
  const newer = active.blocks.find((b) => {
    const shot =
      scene.shots.find((s) => s.key === b.shotKey) ??
      library.scenes
        .flatMap((s) => s.shots)
        .find((s) => s.assemblies.some((a) => a.assemblyId === b.pin.assemblyId));
    return shot && shotStatus(shot, [b]).kind === 'newer_than_pin';
  });
  if (newer)
    return {
      text: `Cập nhật Shot ${String(scene.shots.find((s) => s.key === newer.shotKey)?.shotOrder ?? 1)}`,
      action: 'Xem bản mới',
      target: 'scene' as const,
      id: newer.groupId,
    };
  const blocked = blockers.find((b) => b.severity === 'error');
  if (blocked) {
    const copy = renderBlockerCopy(blocked);
    return {
      text: copy.title,
      action: copy.action,
      target: copy.target,
      id: blocked.ids?.[0] ?? '',
    };
  }
  return ready
    ? {
        text: `Kết xuất Cảnh ${String(scene.sceneOrder)}`,
        action: 'Mở Xuất',
        target: 'export' as const,
        id: '',
      }
    : {
        text: 'Đang kiểm tra khả năng kết xuất',
        action: 'Xem Kiểm tra',
        target: 'scene' as const,
        id: '',
      };
}
export const FILM_COMING = 'Dựng phim từ các Cảnh — Đợt 2';
export const FILM_EXPLANATION =
  'Ghép các bản dựng Cảnh đã ghim thành một Phim, rồi kết xuất toàn bộ.';
export function nextFilmStep(view: FilmView | null) {
  if (!view) return { text: 'Tạo Phim từ các Cảnh đang dùng', target: 'create' as const };
  if (view.document.markers.some((m) => !m.archived && m.reservesTime))
    return { text: 'Hoàn tất Cảnh và thay vị trí giữ chỗ trong Phim', target: 'scene' as const };
  if (!view.document.refs.length)
    return { text: 'Thêm Cảnh đang dùng vào Phim', target: 'scene' as const };
  if (view.refs.some((r) => r.status !== 'current'))
    return { text: 'Kiểm tra bản Cảnh mới hoặc nguồn của Cảnh đã ghim', target: 'update' as const };
  return { text: 'Mở Xuất để kiểm tra kết xuất Phim', target: 'export' as const };
}
export function renderStateText(state: string | null) {
  return (
    (
      {
        queued: 'Đang chờ',
        rendering: 'Đang kết xuất',
        validating: 'Đang kiểm tra',
        completed: 'Hoàn tất',
        failed: 'Kết xuất lỗi',
        cancelled: 'Đã hủy',
      } as Record<string, string>
    )[state ?? ''] ?? 'Chưa kết xuất'
  );
}
