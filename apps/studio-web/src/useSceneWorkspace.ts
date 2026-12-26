import { useEffect, useRef, useState } from 'react';
import type { StudioBrowserClient } from '../../../packages/loopback-transport/src/browser-client/index';
import type { TimelineDocumentV1 } from '../../../packages/loopback-transport/src/contracts/index';
import type { StudioContentView } from '../../../packages/loopback-transport/src/contracts/studio';
import type { EditorStageController } from './useEditorStage';
import type { EditorEnvelope } from './editor-commands';
import { newEditorId, shotCutOutput } from './editor-model';
import { codeOf } from './editor-stage-state';
import { decodePinnedRange } from './pinned-range-decoder';
import {
  sceneCreationState,
  sceneInitializationIds,
  sceneContext,
  sceneContentBatch,
  finishedShot,
  type SceneView,
  type SceneChoice,
  type ScenePinnedRange,
} from './scene-model';

type Head = NonNullable<Awaited<ReturnType<NonNullable<StudioBrowserClient['studioEditorRead']>>>>;
export function useSceneWorkspace(
  c: EditorStageController,
  client: StudioBrowserClient,
  content: StudioContentView,
  scene: SceneView,
  selectedAssemblyId?: string,
) {
  const originalState = sceneCreationState(scene);
  const selectedAssembly = scene.assemblies.find(
    (a) => a.assemblyId === selectedAssemblyId && !a.archived,
  );
  const state =
      originalState.kind === 'done' && selectedAssembly
        ? { ...originalState, active: selectedAssembly }
        : originalState,
    assembly = state.active ?? state.candidate;
  const [head, setHead] = useState<Head | null>(null);
  const [ranges, setRanges] = useState<Record<string, ScenePinnedRange>>({});
  const [busy, setBusy] = useState(false),
    lock = useRef(false);
  const [dialog, setDialog] = useState(false),
    [toast, setToast] = useState('');
  const [failure, setFailure] = useState<{ code: string; action: string } | null>(null);
  const latest = useRef({ c, scene });
  latest.current = { c, scene };
  const read = async (id: string, revision?: number) => {
    const value = await client.studioEditorRead?.({
      kind: 'timeline',
      id,
      ...(revision === undefined ? {} : { revision }),
    });
    if (!value) throw new Error('Không đọc được bản dựng');
    return value;
  };
  useEffect(() => {
    let cancelled = false;
    setHead(null);
    setRanges({});
    const timelineId = assembly?.timelineId;
    if (timelineId)
      void (async () => {
        try {
          const value = await read(timelineId);
          if (assembly.timelineRevision !== value.revision) {
            await c.reload();
            return;
          }
          const document = value.data.document as TimelineDocumentV1;
          const pinned: Record<string, ScenePinnedRange> = {};
          const shots = (c.library?.scenes ?? []).flatMap((s) => s.shots),
            takes = shots.flatMap((s) => s.takes);
          for (const clip of document.clips.filter((v) => !v.archived)) {
            const key = `${clip.segmentId}:${String(clip.segmentRevision)}`;
            if (pinned[key]) continue;
            const current = shots
              .flatMap((s) => s.segments)
              .find((s) => s.segmentId === clip.segmentId);
            if (current?.revision === clip.segmentRevision && current.assetId)
              pinned[key] = {
                assetId: current.assetId,
                inPTS: current.inPTS,
                outPTS: current.outPTS,
                timebase: current.timebase,
              };
            else {
              try {
                const snapshot = await client.studioEditorRead?.({
                  kind: 'segment',
                  id: clip.segmentId,
                  revision: clip.segmentRevision,
                });
                let range = decodePinnedRange(snapshot?.data.snapshot, takes);
                if (!range) {
                  const pins = value.data.sourcePins as Array<{
                    clip_id: string;
                    source_id: string;
                  }>;
                  const sourceId = pins.find((p) => p.clip_id === clip.id)?.source_id;
                  const source = sourceId
                    ? await client.studioEditorRead?.({ kind: 'source', id: sourceId })
                    : null;
                  const binding = source?.data.binding as { asset_id?: string } | undefined;
                  if (sourceId && binding?.asset_id)
                    range = decodePinnedRange(snapshot?.data.snapshot, takes, {
                      [sourceId]: binding.asset_id,
                    });
                }
                if (range) pinned[key] = range;
              } catch {
                /* Unavailable pins become a black slate for this clip only. */
              }
            }
          }
          if (!cancelled) {
            setRanges(pinned);
            setHead(value);
          }
        } catch (error) {
          if (!cancelled) setFailure({ action: 'Đọc cảnh', code: codeOf(error) });
        }
      })();
    return () => {
      cancelled = true;
    };
  }, [assembly?.timelineId, assembly?.timelineRevision, c.library, client]);
  const send = (route: EditorEnvelope['route'], input: Record<string, unknown>) =>
    c.commands.run({
      route,
      input: {
        schemaVersion: 1,
        commandId: newEditorId('scene_command'),
        actorKind: 'person',
        ...input,
      },
    } as EditorEnvelope);
  const reread = async () => {
    const lib = await latest.current.c.reload();
    const fresh = lib?.scenes.find((s) => s.sceneOrder === scene.sceneOrder);
    if (!lib || !fresh) throw new Error('Không đọc được cảnh');
    return { lib, fresh };
  };
  const initialize = async () => {
    if (lock.current || c.commands.pending) return;
    lock.current = true;
    setBusy(true);
    setFailure(null);
    try {
      // Each next step is derived from a new durable read, including after CAS refusals.
      for (let attempt = 0; attempt < 12; attempt++) {
        const { lib, fresh } = await reread(),
          current = sceneCreationState(fresh);
        if (current.kind === 'done') break;
        if (current.kind === 'empty') {
          setDialog(true);
          break;
        }
        try {
          if (!lib.workspaceId) {
            await send('create', {
              kind: 'workspace',
              id: newEditorId('workspace'),
              expectedRevision: 0,
              projectId: lib.projectId,
            });
          } else if (current.kind === 'noOwner') {
            await send('create', {
              kind: 'owner',
              id: newEditorId('scene_owner'),
              expectedRevision: 0,
              workspaceId: lib.workspaceId,
              contentId: content.id,
              scope: 'scene',
              sceneOrder: fresh.sceneOrder,
              shotId: null,
            });
          } else if (current.kind === 'noAssembly' && fresh.owner) {
            const ordinal = Math.max(0, ...fresh.assemblies.map((a) => a.ordinal)) + 1;
            const ids = await sceneInitializationIds(fresh.owner.ownerId, ordinal);
            await send('create', {
              kind: 'assembly',
              id: ids.assemblyId,
              expectedRevision: 0,
              ownerId: fresh.owner.ownerId,
              expectedOwnerRevision: fresh.owner.revision,
              title: `Cảnh ${String(fresh.sceneOrder)} · Bản dựng 1`,
            });
          } else if (current.kind === 'noTimeline' && current.candidate && fresh.owner) {
            const candidate = current.candidate;
            const ids = await sceneInitializationIds(fresh.owner.ownerId, candidate.ordinal);
            const finished = fresh.shots.map(finishedShot).find(Boolean);
            const output = finished
              ? ((await read(finished.pin.timelineId, finished.pin.timelineRevision)).data
                  .document as TimelineDocumentV1)
              : null;
            await send('create', {
              kind: 'timeline',
              id: ids.timelineId,
              expectedRevision: 0,
              assemblyId: candidate.assemblyId,
              expectedAssemblyRevision: candidate.revision,
              document: {
                schemaVersion: 1,
                output: output?.output ?? shotCutOutput(content.defaultFormat?.aspect, null),
                tracks: [],
                clips: [],
                linkedGroups: [],
                markers: [],
                ducking: [],
                transitions: [],
                compositionGroups: [],
              },
            });
          } else if (current.kind === 'filled' && current.candidate && fresh.owner) {
            const candidate = current.candidate;
            await send('root', {
              kind: 'setActiveAssembly',
              ownerId: fresh.owner.ownerId,
              expectedOwnerRevision: fresh.owner.revision,
              assemblyId: candidate.assemblyId,
              expectedAssemblyRevision: candidate.revision,
            });
            setToast(`Đã tạo Cảnh ${String(fresh.sceneOrder)}`);
            break;
          }
        } catch (error) {
          await reread();
          if (!['EDITOR_REVISION_CONFLICT', 'EDITOR_HISTORY_CONFLICT'].includes(codeOf(error)))
            throw error;
        }
      }
    } catch (error) {
      setFailure({ action: 'Tạo cảnh', code: codeOf(error) });
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  const fill = async (choices: SceneChoice[]) => {
    if (lock.current || c.commands.pending) return;
    lock.current = true;
    setBusy(true);
    setFailure(null);
    let committed = false;
    try {
      const { lib, fresh } = await reread(),
        current = sceneCreationState(fresh);
      if (current.kind !== 'empty' || !current.candidate?.timelineId) {
        setDialog(false);
        return;
      }
      const h = await read(current.candidate.timelineId),
        children: Record<string, TimelineDocumentV1> = {};
      for (const choice of choices.filter((v) => v.kind === 'shot')) {
        const shot = fresh.shots.find((s) => s.key === choice.key),
          finished = shot && finishedShot(shot);
        if (!finished) throw new Error('Shot chưa hoàn tất');
        children[finished.pin.timelineId] = (
          await read(finished.pin.timelineId, finished.pin.timelineRevision)
        ).data.document as TimelineDocumentV1;
      }
      const batch = sceneContentBatch(
        sceneContext(h, lib),
        fresh,
        choices.map((v) => ({ ...v, markerId: v.markerId || newEditorId('placeholder') })),
        children,
      );
      await send('command', { timelineId: h.id, ...batch });
      setDialog(false);
      committed = true;
    } catch (error) {
      setFailure({ action: 'Thêm nội dung cảnh', code: codeOf(error) });
      await reread().catch(() => undefined);
    } finally {
      lock.current = false;
      setBusy(false);
    }
    if (committed) await initialize();
  };
  return {
    state,
    assembly,
    head,
    ranges,
    read,
    send,
    reread,
    initialize,
    fill,
    dialog,
    setDialog,
    toast,
    setToast,
    failure,
    setFailure,
    busy: busy || c.commands.pending,
  };
}
