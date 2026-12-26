import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { EditorOperation } from '../../../packages/loopback-transport/src/contracts/index';
import type { EditorSaveState } from './editor-commands';
import type { StudioBrowserClient } from '../../../packages/loopback-transport/src/browser-client/index';
import type { EditorStageController } from './useEditorStage';
import type { useSceneWorkspace } from './useSceneWorkspace';
import { codeOf } from './editor-stage-state';
import {
  sceneContext,
  sceneItems,
  finishedShot,
  reorderSceneBlock,
  insertSceneShot,
  trimSceneEdge,
  sceneTrimLimits,
  removeSceneBlock,
  addScenePlaceholder,
  resizeScenePlaceholder,
  removeScenePlaceholder,
  replaceScenePlaceholder,
  replaceSceneBlock,
  closeSceneGap,
  updateSceneBlock,
  type SceneCommandBatch,
  type ScenePin,
  type SceneView,
  type SceneShot,
} from './scene-model';
import { newEditorId } from './editor-model';
type Workspace = ReturnType<typeof useSceneWorkspace>;
type Context = ReturnType<typeof sceneContext>;
export function useSceneEditing(
  c: EditorStageController,
  client: StudioBrowserClient,
  w: Workspace,
  scene: SceneView,
  select: (id: string | null) => void,
  selected: string | null,
) {
  const [pending, setPending] = useState(false),
    lock = useRef(false);
  const [conflict, setConflict] = useState<string | null>(null);
  const retry = useRef<(() => void) | null>(null);
  const latest = useRef({ c, w, scene });
  const focusId = useRef<string | null>(null);
  const [settling, setSettling] = useState<{
    timelineId: string;
    revision: number;
    selectedId?: string;
  } | null>(null);
  latest.current = { c, w, scene };
  const focus = (id: string) => {
    focusId.current = id;
    select(id);
    requestAnimationFrame(() => {
      document.querySelector<HTMLElement>(`[data-scene-item="${CSS.escape(id)}"]`)?.focus();
    });
  };
  const change = async (
    action: string,
    build: (ctx: Context) => SceneCommandBatch | Promise<SceneCommandBatch>,
    replacement?: { start: string; pin: ScenePin },
  ) => {
    const live = latest.current;
    if (
      lock.current ||
      live.w.busy ||
      !live.w.head ||
      !live.c.library ||
      live.w.state.kind !== 'done' ||
      live.w.head.revision !== live.w.state.active?.timelineRevision
    )
      return;
    lock.current = true;
    setPending(true);
    live.w.setFailure(null);
    const finish = async () => {
      const { lib, fresh } = await live.w.reread();
      const active = fresh.assemblies.find((a) => a.assemblyId === live.w.assembly?.assemblyId);
      let selectedId: string | undefined;
      if (replacement) {
        const next = active?.blocks.find(
          (b) =>
            b.startFrame === replacement.start &&
            b.pin.assemblyId === replacement.pin.assemblyId &&
            b.pin.assemblyRevision === replacement.pin.assemblyRevision &&
            b.pin.timelineRevision === replacement.pin.timelineRevision,
        );
        if (!next) throw new Error('Không tìm thấy khối thay thế trong cảnh đã đọc lại');
        selectedId = next.groupId;
        focus(selectedId);
      }
      if (!active?.timelineId || active.timelineRevision === null)
        throw new Error('Không đọc được head cảnh sau khi lưu');
      setSettling({
        timelineId: active.timelineId,
        revision: active.timelineRevision,
        ...(selectedId ? { selectedId } : {}),
      });
      return lib;
    };
    try {
      const batch = await build(sceneContext(live.w.head, live.c.library));
      await live.w.send('command', { timelineId: live.w.head.id, ...batch });
      await finish();
      live.w.setToast(action);
      retry.current = null;
    } catch (error) {
      const code = codeOf(error);
      if (code === 'EDITOR_COMPOSITION_CONFLICT')
        setConflict(
          live.w.state.active?.blocks.find((b) => b.startFrame === replacement?.start)?.groupId ??
            null,
        );
      live.w.setFailure({ action, code });
      retry.current = () => {
        if (latest.current.c.commands.state.kind === 'offline') {
          lock.current = true;
          setPending(true);
          void latest.current.c.commands
            .retry()
            .then(finish)
            .then(() => {
              live.w.setFailure(null);
              live.w.setToast(action);
            })
            .catch(() => undefined)
            .finally(() => {
              lock.current = false;
              setPending(false);
            });
        } else void change(action, build, replacement);
      };
      await live.w.reread().catch(() => undefined);
    } finally {
      lock.current = false;
      setPending(false);
    }
  };
  const child = async (pin: ScenePin) =>
    (await w.read(pin.timelineId, pin.timelineRevision)).data.document as Context['document'];
  const ctx =
    w.head && c.library && w.head.revision === w.state.active?.timelineRevision
      ? sceneContext(w.head, c.library)
      : null;
  useLayoutEffect(() => {
    if (
      settling &&
      ctx?.head.id === settling.timelineId &&
      ctx.head.revision >= settling.revision &&
      (!settling.selectedId ||
        (selected === settling.selectedId &&
          ctx.document.compositionGroups.some((g) => g.id === settling.selectedId)))
    )
      setSettling(null);
  }, [settling, ctx, selected]);
  const saveState: EditorSaveState =
    c.commands.state.kind === 'saved' && w.failure
      ? { kind: 'refused', code: w.failure.code }
      : c.commands.state.kind === 'saved' &&
          (pending || settling !== null || w.busy || (w.state.kind === 'done' && !ctx))
        ? { kind: 'saving' }
        : c.commands.state;
  useEffect(() => {
    const id = focusId.current;
    if (!id || !ctx?.assembly.blocks.some((b) => b.groupId === id)) return;
    requestAnimationFrame(() => {
      const el = document.querySelector<HTMLElement>(`[data-scene-item="${CSS.escape(id)}"]`);
      if (el) {
        el.focus();
        focusId.current = null;
      }
    });
  });
  const history = (kind: 'undo' | 'redo') =>
    change(kind === 'undo' ? 'Đã hoàn tác' : 'Đã làm lại', (ctx) => ({
      expectedTimelineRevision: ctx.head.revision,
      expectedHistoryCursorId: ctx.head.data.history_cursor_id as string | null,
      operations: [{ kind }],
    }));
  const replace = (id: string, pin: ScenePin, label: string) => {
    const block = ctx?.assembly.blocks.find((b) => b.groupId === id);
    if (block)
      void change(label, async (ctx) => replaceSceneBlock(ctx, id, pin, await child(pin)), {
        start: block.startFrame,
        pin,
      });
  };
  const update = (id: string) => {
    const block = ctx?.assembly.blocks.find((b) => b.groupId === id);
    const shot = c.library?.scenes
      .flatMap((s) => s.shots)
      .find(
        (s) =>
          s.key === block?.shotKey &&
          s.assemblies.some((a) => a.assemblyId === block?.pin.assemblyId),
      );
    const head = shot?.assemblies.find((a) => a.assemblyId === block?.pin.assemblyId);
    if (!block || !head?.timelineId || head.timelineRevision === null || head.archived) return;
    if (block.localEditIds.length) {
      setConflict(id);
      return;
    }
    const pin = {
      assemblyId: head.assemblyId,
      assemblyRevision: head.revision,
      timelineId: head.timelineId,
      timelineRevision: head.timelineRevision,
    };
    void change(
      `Đã cập nhật Shot ${String(shot?.shotOrder ?? '?')} (r${String(block.pin.timelineRevision)} → r${String(pin.timelineRevision)})`,
      (ctx) => updateSceneBlock(ctx.head, ctx.library, id),
      { start: block.startFrame, pin },
    );
  };
  const insert = (shot: SceneShot, index: number) => {
    const finished = finishedShot(shot);
    if (!finished) return;
    void change(`Đã thêm Shot ${String(shot.shotOrder)}`, async (ctx) =>
      insertSceneShot(ctx, shot, index, await child(finished.pin)),
    );
  };
  const trim = (id: string, edge: 'in' | 'out', delta: bigint) => {
    if (!ctx) return;
    const limits = sceneTrimLimits(ctx, id, edge, w.ranges);
    if (!limits) return;
    const clamped = delta < limits.min ? limits.min : delta > limits.max ? limits.max : delta;
    if (clamped === 0n) return;
    const shot = scene.shots.find(
      (s) => s.key === ctx.assembly.blocks.find((b) => b.groupId === id)?.shotKey,
    );
    void change(
      `Đã cắt khối Shot ${String(shot?.shotOrder ?? '?')} trong cảnh · bản dựng Shot ${String(shot?.shotOrder ?? '?')} không đổi`,
      (ctx) => trimSceneEdge(ctx, id, edge, clamped, latest.current.w.ranges),
    );
  };
  const placeholder = (shot: SceneShot, index: number, frames: string) => {
    const markerId = newEditorId('scene_placeholder');
    void change('Đã thêm giữ chỗ', (ctx) =>
      addScenePlaceholder(ctx, shot, index, frames, markerId),
    );
  };
  const compare = async (id: string, pin: ScenePin) => {
    if (!w.head) return null;
    const read = await client.studioEditorRead?.({
      kind: 'timeline',
      id: w.head.id,
      compareComposition: { compositionGroupId: id, newChild: pin },
    });
    return read?.data.compositionDiff ?? null;
  };
  return {
    pending: pending || settling !== null || w.busy || !ctx,
    mix: (operations: EditorOperation[]) =>
      void change('Đã lưu âm thanh', (ctx) => ({
        expectedTimelineRevision: ctx.head.revision,
        expectedHistoryCursorId: ctx.head.data.history_cursor_id as string | null,
        operations,
      })),
    saveState,
    conflict,
    setConflict,
    ctx,
    retry: () => retry.current?.(),
    history,
    replace,
    update,
    insert,
    trim,
    placeholder,
    compare,
    reorder: (id: string, index: number) => {
      if (ctx && sceneItems(ctx.assembly).findIndex((i) => i.id === id) !== index)
        void change(
          `Đã chuyển Shot ${String(scene.shots.find((s) => s.key === ctx.assembly.blocks.find((b) => b.groupId === id)?.shotKey)?.shotOrder ?? '?')}`,
          (ctx) => reorderSceneBlock(ctx, id, index),
        );
    },
    remove: (id: string) =>
      void change(
        `Đã gỡ Shot ${String(scene.shots.find((s) => s.key === ctx?.assembly.blocks.find((b) => b.groupId === id)?.shotKey)?.shotOrder ?? '?')} · Hoàn tác`,
        (ctx) => removeSceneBlock(ctx, id),
      ),
    resize: (id: string, frames: string) =>
      void change('Đã đổi độ dài giữ chỗ', (ctx) => resizeScenePlaceholder(ctx, id, frames)),
    removePlaceholder: (id: string) =>
      void change('Đã gỡ giữ chỗ', (ctx) => removeScenePlaceholder(ctx, id)),
    replacePlaceholder: (id: string, shot: SceneShot) => {
      const f = finishedShot(shot);
      if (f)
        void change(`Đã thay giữ chỗ bằng Shot ${String(shot.shotOrder)}`, async (ctx) =>
          replaceScenePlaceholder(ctx, id, shot, await child(f.pin)),
        );
    },
    closeGap: (start: bigint, end: bigint) =>
      void change('Đã đóng khoảng trống', (ctx) =>
        closeSceneGap(ctx, start.toString(), end.toString()),
      ),
  };
}
