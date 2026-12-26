import { useState } from 'react';
import { Button, Dialog } from './ui';
import {
  sceneItems,
  sceneLane,
  finishedShot,
  sceneBlockFlags,
  type ScenePin,
  type SceneView,
} from './scene-model';
import type { useSceneEditing } from './useSceneEditing';
type Editing = ReturnType<typeof useSceneEditing>;
export function SceneInspector({
  editing: e,
  scene,
  selected,
}: {
  editing: Editing;
  scene: SceneView;
  selected: string | null;
}) {
  const ctx = e.ctx,
    block = ctx?.assembly.blocks.find((b) => b.groupId === selected);
  const marker = ctx?.assembly.reservations.find((m) => m.markerId === selected);
  const gap = ctx && sceneLane(ctx.assembly).find((i) => i.id === selected && i.kind === 'gap');
  const shot = scene.shots.find((s) => s.key === block?.shotKey);
  const head = shot?.assemblies.find((a) => a.assemblyId === block?.pin.assemblyId);
  const pin = (a: NonNullable<typeof head>): ScenePin | null =>
    a.timelineId && a.timelineRevision !== null
      ? {
          assemblyId: a.assemblyId,
          assemblyRevision: a.revision,
          timelineId: a.timelineId,
          timelineRevision: a.timelineRevision,
        }
      : null;
  const [swap, setSwap] = useState(false),
    [comparison, setComparison] = useState<unknown>(null);
  const [compareOpen, setCompareOpen] = useState(false);
  const [frames, setFrames] = useState(
    marker ? String(BigInt(marker.endFrame) - BigInt(marker.frame)) : '90',
  );
  const currentPin = head && pin(head);
  const conflict = !!block && e.conflict === block.groupId;
  const updateReason = e.pending
    ? 'Đang lưu hoặc chưa kết nối.'
    : !block || !head
      ? 'Không tìm thấy bản dựng shot.'
      : head.archived
        ? 'Bản dựng đã lưu trữ.'
        : !ctx || !sceneBlockFlags(block, ctx.library).some((f) => f.kind === 'newer')
          ? 'Đang dùng phiên bản này.'
          : undefined;
  return (
    <section className="scene-actions">
      {block && (
        <>
          <h4>Phiên bản trong cảnh / hiện tại</h4>
          <p>
            Đang ghim {head?.title ?? block.pin.assemblyId} · r{block.pin.assemblyRevision}/t
            {block.pin.timelineRevision}
          </p>
          <p>
            Hiện tại {head?.title ?? 'Không tìm thấy'} · r{head?.revision ?? '?'}/t
            {head?.timelineRevision ?? '?'}
          </p>
          <p>
            Bản đang dùng của Shot:{' '}
            {shot
              ? (finishedShot(shot)?.assembly.title ?? 'Chưa có bản hợp lệ')
              : 'Không tìm thấy Shot'}
          </p>
          {shot?.owner?.activeAssemblyId !== block.pin.assemblyId && (
            <p>
              Bản Cảnh đang ghim vẫn giữ nguyên. Dùng “Đổi bản dựng…” để chọn bản Shot đang dùng;
              “Cập nhật” và “So sánh thay đổi” ở đây chỉ xét bản đang ghim.
            </p>
          )}
          <Button disabledReason={updateReason} onClick={() => e.update(block.groupId)}>
            Cập nhật
          </Button>
          <Button
            disabled={e.pending || !currentPin}
            onClick={() => {
              if (currentPin) {
                setCompareOpen(true);
                setComparison(null);
                void e
                  .compare(block.groupId, currentPin)
                  .then(setComparison)
                  .catch(() => setComparison('Không đọc được so sánh.'));
              }
            }}
          >
            So sánh thay đổi
          </Button>
          <Button disabled={e.pending || !shot} onClick={() => setSwap(true)}>
            Đổi bản dựng…
          </Button>
          <div className="scene-order">
            {([-1, 1] as const).map((delta) => {
              const index = ctx
                  ? sceneItems(ctx.assembly).findIndex((i) => i.id === block.groupId)
                  : -1,
                target = index + delta;
              return (
                <Button
                  key={delta}
                  size="sm"
                  disabled={e.pending || target < 0 || !ctx || target >= ctx.items.length}
                  onClick={() => e.reorder(block.groupId, target)}
                >
                  {delta < 0 ? 'Chuyển trái' : 'Chuyển phải'}
                </Button>
              );
            })}
          </div>
          <Button disabled={e.pending} onClick={() => e.remove(block.groupId)}>
            Gỡ khỏi cảnh
          </Button>
        </>
      )}
      {gap && (
        <Button disabled={e.pending} onClick={() => e.closeGap(gap.start, gap.end)}>
          Đóng khoảng trống
        </Button>
      )}
      {marker && (
        <>
          <label>
            Độ dài giữ chỗ (khung)
            <input
              aria-label="Độ dài giữ chỗ"
              type="number"
              min="1"
              step="1"
              value={frames}
              onChange={(ev) => setFrames(ev.target.value)}
            />
          </label>
          <Button
            disabled={e.pending || !/^\d+$/u.test(frames) || BigInt(frames) < 1n}
            onClick={() => e.resize(marker.markerId, frames)}
          >
            Lưu độ dài giữ chỗ
          </Button>
          {scene.shots
            .filter((s) => !s.archived && finishedShot(s))
            .map((s) => (
              <Button
                disabled={e.pending}
                key={s.key}
                onClick={() => e.replacePlaceholder(marker.markerId, s)}
              >
                Thay bằng Shot {s.shotOrder}
              </Button>
            ))}
          <Button disabled={e.pending} onClick={() => e.removePlaceholder(marker.markerId)}>
            Gỡ giữ chỗ
          </Button>
        </>
      )}
      <Dialog title="So sánh thay đổi" open={compareOpen} onClose={() => setCompareOpen(false)}>
        <p>So sánh metadata bản ghim với head của cùng assembly.</p>
        {!comparison ? (
          <p>Đang đọc…</p>
        ) : typeof comparison === 'string' ? (
          <p>{comparison}</p>
        ) : (
          Object.entries(
            comparison as Record<string, { added: string[]; removed: string[]; changed: string[] }>,
          ).map(([kind, diff]) => (
            <p key={kind}>
              {kind}: thêm {diff.added.length}, gỡ {diff.removed.length}, đổi {diff.changed.length}
            </p>
          ))
        )}
      </Dialog>
      <Dialog
        title="Đổi bản dựng…"
        className="scene-swap-dialog"
        open={swap}
        onClose={() => setSwap(false)}
      >
        <p>
          Đang ghim: {head?.title ?? block?.pin.assemblyId} · timeline r
          {block?.pin.timelineRevision}
        </p>
        {shot?.assemblies
          .filter((a) => !a.archived && a.assemblyId !== block?.pin.assemblyId)
          .map((a) => (
            <p key={a.assemblyId}>
              {a.title} · r{a.revision}/t{a.timelineRevision} · {a.durationFrames} khung
              <Button
                disabled={e.pending || !pin(a) || !a.clips.length}
                onClick={() => {
                  const next = pin(a);
                  if (block && next) {
                    e.replace(
                      block.groupId,
                      next,
                      `Đã đổi Shot ${String(shot.shotOrder)} sang ${a.title}`,
                    );
                    setSwap(false);
                  }
                }}
              >
                Xác nhận đổi sang {a.title}
              </Button>
            </p>
          ))}
      </Dialog>
      <Dialog
        title="Khối đã được chỉnh trong cảnh"
        open={conflict}
        onClose={() => e.setConflict(null)}
      >
        <p>
          Thay toàn bộ khối sẽ bỏ các chỉnh sửa của riêng khối này, dùng head của cùng bản dựng
          shot.
        </p>
        <Button onClick={() => e.setConflict(null)}>Giữ bản hiện tại</Button>
        <Button
          disabled={e.pending || !currentPin || head?.archived}
          onClick={() => {
            if (block && currentPin) {
              e.replace(
                block.groupId,
                currentPin,
                `Đã thay toàn bộ khối Shot ${String(shot?.shotOrder ?? '?')}`,
              );
              e.setConflict(null);
            }
          }}
        >
          Thay toàn bộ khối
        </Button>
      </Dialog>
    </section>
  );
}
