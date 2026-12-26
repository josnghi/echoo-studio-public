import { Button } from './ui';
import { shotStatus, type SceneBlock, type SceneShot } from './scene-model';

/** Status and completion act on the Shot owner; Scene pins change only through Scene editing. */
export function SceneShotCard({
  shot,
  blocks,
  pending,
  scenePending = false,
  hasScene,
  onFootage,
  onComplete,
  onInsert,
  onPlaceholder,
  onInspect,
  onPointerDown,
}: {
  shot: SceneShot;
  blocks: SceneBlock[];
  pending: boolean;
  scenePending?: boolean;
  hasScene: boolean;
  onFootage: () => void;
  onComplete: (build: SceneShot['assemblies'][number]) => void;
  onInsert: () => void;
  onPlaceholder: () => void;
  onInspect: (groupId: string) => void;
  onPointerDown: React.PointerEventHandler<HTMLElement>;
}) {
  const status = shotStatus(shot, blocks);
  return (
    <article
      className="scene-shot-card"
      data-scene-shot={shot.key}
      data-shot-status={status.kind}
      onPointerDown={onPointerDown}
    >
      <strong>Shot {shot.shotOrder}</strong>
      <p>{status.label}</p>
      <p>Bản đang dùng: {status.active?.assembly.title ?? 'Chưa có bản hợp lệ'}</p>
      {status.pins.map((block) => (
        <p key={block.groupId}>
          Bản Cảnh đang ghim:{' '}
          {shot.assemblies.find((a) => a.assemblyId === block.pin.assemblyId)?.title ??
            block.pin.assemblyId}{' '}
          · r{block.pin.assemblyRevision}/t{block.pin.timelineRevision}
        </p>
      ))}
      {status.kind === 'draft_not_active' && status.draft && (
        <>
          <p>Bản sẽ dùng: {status.draft.title}</p>
          <Button
            size="sm"
            disabledReason={pending ? 'Đang lưu. Chờ lệnh hoàn tất.' : undefined}
            onClick={() => status.draft && onComplete(status.draft)}
          >
            Hoàn tất Shot
          </Button>
        </>
      )}
      <Button size="sm" onClick={onFootage}>
        Mở Chọn footage
      </Button>
      {status.kind === 'newer_than_pin' &&
        status.pins.map((block) => (
          <Button key={block.groupId} size="sm" onClick={() => onInspect(block.groupId)}>
            Xem bản mới / so sánh
          </Button>
        ))}
      {hasScene &&
        (status.active ? (
          <Button size="sm" disabled={pending || scenePending} onClick={onInsert}>
            Thêm vào cảnh
          </Button>
        ) : (
          <Button size="sm" disabled={pending || scenePending} onClick={onPlaceholder}>
            Thêm giữ chỗ…
          </Button>
        ))}
    </article>
  );
}
