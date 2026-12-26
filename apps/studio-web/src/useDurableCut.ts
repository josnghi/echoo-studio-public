import { useEffect, useRef, useState } from 'react';
import type {
  EditorOperation,
  TimelineDocumentV1,
} from '../../../packages/loopback-transport/src/contracts/index';
import {
  reorderShotCut,
  shotCutClips,
  shotCutTrack,
} from '../../../packages/loopback-transport/src/contracts/editor-shot-cut';
import type { StudioBrowserClient } from '../../../packages/loopback-transport/src/browser-client/index';
import type { EditorStageController } from './useEditorStage';
import { EditorCommandOffline, EditorCommandRefused } from './editor-commands';
import { newEditorId, takeProbe, footageFps } from './editor-model';
import { cutRange, type HistoricalRanges } from './footage-model';
type Head = {
  id: string;
  revision: number;
  cursor: string | null;
  redo: boolean;
  document: TimelineDocumentV1;
};
export function useDurableCut(
  c: EditorStageController,
  client: StudioBrowserClient,
  history: HistoricalRanges,
) {
  const key = 'echoo.editor.editing.' + (c.library?.contentId ?? '') + ':' + (c.bucket ?? '');
  const latest = useRef(c);
  latest.current = c;
  const [selection, setSelection] = useState<{ key: string; id: string | null }>({
    key: '',
    id: null,
  });
  const available = c.shot?.assemblies.filter((a) => !a.archived) ?? [];
  const fallback =
    available.find((a) => a.assemblyId === c.shot?.owner?.activeAssemblyId) ?? available.at(-1);
  const savedId = selection.key === key ? selection.id : (fallback?.assemblyId ?? null);
  const selected = available.find((a) => a.assemblyId === savedId);
  const activeTimeline = useRef(selected?.timelineId);
  activeTimeline.current = selected?.timelineId;
  const [head, setHead] = useState<Head | null>(null);
  const current = useRef<Head | null>(null);
  const [failure, setFailure] = useState<{
    text: string;
    retry: () => void;
    conflict?: boolean;
  } | null>(null);
  const [legacy, setLegacy] = useState<Array<{ segmentId: string; segmentRevision: number }>>([]);
  const scope = useRef(key);
  scope.current = key;
  const select = (id: string | null) => {
    if (id === savedId) return;
    activeTimeline.current = available.find((a) => a.assemblyId === id)?.timelineId;
    setSelection({ key, id });
    current.current = null;
    setHead(null);
    try {
      if (id) localStorage.setItem(key, id);
      else localStorage.removeItem(key);
    } catch {
      /* Optional preference. */
    }
  };
  useEffect(() => {
    let id: string | null = null;
    try {
      id = localStorage.getItem(key);
    } catch {
      /* Optional preference. */
    }
    setSelection({ key, id: id ?? fallback?.assemblyId ?? null });
    const pendingKey = 'echoo.editor.cut.' + (c.library?.contentId ?? '');
    try {
      const value: unknown = JSON.parse(sessionStorage.getItem(pendingKey) ?? '{}');
      const entries =
        value && typeof value === 'object'
          ? (value as Record<string, unknown>)[c.bucket ?? '']
          : null;
      setLegacy(
        Array.isArray(entries)
          ? entries.filter(
              (e: unknown): e is { segmentId: string; segmentRevision: number } =>
                !!e &&
                typeof e === 'object' &&
                'segmentId' in e &&
                typeof e.segmentId === 'string' &&
                'segmentRevision' in e &&
                Number.isInteger(e.segmentRevision),
            )
          : [],
      );
    } catch {
      setLegacy([]);
    }
    setFailure(null);
  }, [key, !!c.library]);
  const clearLegacy = () => {
    try {
      const pendingKey = 'echoo.editor.cut.' + (c.library?.contentId ?? '');
      const value = JSON.parse(sessionStorage.getItem(pendingKey) ?? '{}') as Record<
        string,
        unknown
      >;
      sessionStorage.setItem(
        pendingKey,
        JSON.stringify(
          Object.fromEntries(Object.entries(value).filter(([scope]) => scope !== c.bucket)),
        ),
      );
    } catch {
      /* This page still dismisses the offer. */
    }
    setLegacy([]);
  };
  const load = async (id = selected?.timelineId, expectedKey = key) => {
    if (!id || !client.studioEditorRead) return null;
    const record = await client.studioEditorRead({ kind: 'timeline', id });
    if (!record || scope.current !== expectedKey || activeTimeline.current !== id) return null;
    const value: Head = {
      id,
      revision: record.revision,
      cursor: record.data.history_cursor_id as string | null,
      redo: record.data.redoAvailable === true,
      document: record.data.document as TimelineDocumentV1,
    };
    current.current = value;
    setHead(value);
    return value;
  };
  useEffect(() => {
    if (current.current?.id !== selected?.timelineId) {
      current.current = null;
      setHead(null);
    }
    void load().catch(() =>
      setFailure(
        (old) =>
          old ?? {
            text: 'Không tải được bản dựng — kiểm tra kết nối rồi thử lại.',
            retry: () => {
              void load()
                .then(() => setFailure(null))
                .catch(() => undefined);
            },
          },
      ),
    );
  }, [key, selected?.timelineId, selected?.timelineRevision]);
  const serial = useRef<Promise<unknown>>(Promise.resolve());
  const change = (label: string, build: (h: Head) => EditorOperation[]) => {
    const targetId = selected?.timelineId,
      targetKey = key;
    const refreshSaved = async () => {
      try {
        await load(targetId, targetKey);
        setFailure(null);
      } catch {
        setFailure({
          text: `Thao tác «${label}» đã được server lưu; chưa tải lại được bản dựng.`,
          retry: () => {
            void refreshSaved();
          },
        });
      }
    };
    const attempt = () => {
      const next = serial.current
        .catch(() => undefined)
        .then(async () => {
          if (!targetId || targetKey !== scope.current) return false;
          let attemptedRevision = current.current?.revision ?? 0;
          try {
            const h =
              current.current?.id === targetId ? current.current : await load(targetId, targetKey);
            if (!h) throw new EditorCommandRefused('EDITOR_NOT_FOUND');
            attemptedRevision = h.revision;
            setFailure(null);
            await latest.current.commands.run({
              route: 'command',
              input: {
                schemaVersion: 1,
                actorKind: 'person',
                commandId: newEditorId('cut_edit'),
                timelineId: h.id,
                expectedTimelineRevision: h.revision,
                expectedHistoryCursorId: h.cursor,
                operations: build(h),
              },
            });
            await refreshSaved();
            return true;
          } catch (error) {
            const conflict =
              error instanceof EditorCommandRefused &&
              ['EDITOR_REVISION_CONFLICT', 'EDITOR_HISTORY_CONFLICT'].includes(error.code);
            latest.current.commands.refuseIntent(
              error &&
                typeof error === 'object' &&
                'code' in error &&
                typeof error.code === 'string'
                ? error.code
                : 'EDITOR_SOURCE_UNAVAILABLE',
            );
            setFailure({
              conflict,
              text: conflict
                ? `Bản dựng vừa thay đổi ở nơi khác — đã tải lại; thao tác «${label}» chưa được áp dụng`
                : `Thao tác «${label}» chưa được áp dụng — ${error instanceof Error ? error.message : 'Không có phản hồi'}`,
              retry: () => {
                if (latest.current.commands.state.kind === 'offline')
                  void latest.current.commands
                    .retry()
                    .then(refreshSaved)
                    .catch(() => undefined);
                else void attempt();
              },
            });
            if (conflict) {
              try {
                await latest.current.reload();
                const fresh = await load(targetId, targetKey);
                setFailure((old) =>
                  old
                    ? {
                        ...old,
                        conflict: true,
                        text: `${selected?.title ?? 'Bản dựng'} vừa đổi ở nơi khác (r${String(attemptedRevision)} → r${String(fresh?.revision ?? '?')}). Thao tác «${label}» chưa được áp dụng; không ghi đè thay đổi nào.`,
                      }
                    : old,
                );
              } catch {
                /* Keep the refused intent visible; retry reloads before its next CAS. */
              }
            }
            return false;
          }
        });
      serial.current = next;
      return next;
    };
    return attempt();
  };
  const entries =
    head?.document.clips
      .filter((v) => !v.archived && v.lanes.includes('video'))
      .sort((a, b) => (BigInt(a.startFrame) < BigInt(b.startFrame) ? -1 : 1)) ?? [];
  const add = async (segmentId: string, position: number) => {
    const segment = latest.current.getSegment(segmentId);
    if (!segment || segment.archived) return false;
    if (!savedId) {
      const result = await latest.current.buildCut([
        { segmentId, segmentRevision: segment.revision },
      ]);
      if (result?.shotAssembly) {
        select(result.shotAssembly.assemblyId);
        return true;
      }
      return false;
    }
    return change('thêm đoạn vào bản dựng', (h) => {
      const d = h.document,
        operations: EditorOperation[] = [];
      const take = latest.current.shot?.takes.find((t) => t.assetId === segment.assetId);
      const probe = take && takeProbe(take);
      const fps =
        probe?.video?.fps ??
        (latest.current.shot
          ? footageFps(
              latest.current.shot,
              latest.current.library?.importedSources ?? [],
              segment.assetId,
            )
          : null);
      if (!fps) throw new EditorCommandRefused('EDITOR_SOURCE_UNAVAILABLE');
      if (fps.num * d.output.fps.den !== d.output.fps.num * fps.den)
        throw new EditorCommandRefused('EDITOR_FPS_MISMATCH');
      const tracks = d.tracks.filter((t) => !t.archived);
      let video = tracks.find((t) => t.kind === 'video'),
        audio = tracks.find((t) => t.kind === 'audio');
      const source = segment.assetId ? latest.current.sources[segment.assetId] : undefined;
      if (source?.status !== 'ready') throw new EditorCommandRefused('EDITOR_SOURCE_UNAVAILABLE');
      const streams = source.probe.streams.filter(
        (s) => segment.streams.includes(s.index) && (s.kind === 'video' || s.kind === 'audio'),
      ) as Array<{ index: number; kind: 'video' | 'audio' }>;
      if (!video) {
        video = shotCutTrack(newEditorId('video_track'), 'video', tracks.length);
        operations.push({ kind: 'addTrack', track: video });
        tracks.push(video);
      }
      if (!audio && streams.some((s) => s.kind === 'audio')) {
        audio = shotCutTrack(newEditorId('audio_track'), 'audio', tracks.length);
        operations.push({ kind: 'addTrack', track: audio });
        tracks.push(audio);
      }
      const clips = d.clips
        .filter((v) => !v.archived && v.lanes.includes('video'))
        .sort((a, b) => (BigInt(a.startFrame) < BigInt(b.startFrame) ? -1 : 1));
      const at = clips
        .slice(0, position)
        .reduce((n, v) => n + BigInt(v.durationFrames), 0n)
        .toString();
      const built = shotCutClips({
        ...segment,
        segmentRevision: segment.revision,
        startFrame: at,
        fps: d.output.fps,
        streams,
        videoTrackId: video.id,
        audioTrackId: audio?.id ?? '',
        ids: {
          video: newEditorId('clip'),
          audio: newEditorId('audio_clip'),
          link: newEditorId('link'),
        },
      });
      built.forEach((clip, index) =>
        operations.push({
          kind: 'insert',
          clip,
          mode: index === 0 ? 'insert' : 'overwrite',
          rippleTrackIds: index === 0 ? tracks.map((t) => t.id) : [],
          overwriteClipIds: [],
        }),
      );
      return operations;
    });
  };
  const remove = (index: number) => {
    const id = entries[index]?.id;
    return change('bỏ clip khỏi bản dựng', (h) => {
      const clip = h.document.clips.find((v) => v.id === id && !v.archived);
      if (!clip) throw new EditorCommandRefused('EDITOR_NOT_FOUND');
      return [
        {
          kind: 'rippleDelete',
          clipIds: [clip.id],
          linkedClipIds: h.document.clips
            .filter(
              (v) =>
                !v.archived &&
                (v.id === clip.id ||
                  (!!clip.linkedGroupId && v.linkedGroupId === clip.linkedGroupId)),
            )
            .map((v) => v.id),
          trackIds: h.document.tracks.filter((t) => !t.archived).map((t) => t.id),
          startFrame: clip.startFrame,
          endFrame: (BigInt(clip.startFrame) + BigInt(clip.durationFrames)).toString(),
        },
      ];
    });
  };
  const reorder = (ids: string[]) =>
    change('di chuyển clip', (h) => [reorderShotCut(h.document, ids)]);
  const trim = (index: number, edge: 'in' | 'out', pts: string) => {
    const clip = entries[index];
    if (!clip) return Promise.resolve(false);
    return change('cắt clip', (h) => [
      {
        kind: 'trim',
        clipId: clip.id,
        edge,
        sourceInPTS: edge === 'in' ? pts : clip.sourceInPTS,
        sourceOutPTS: edge === 'out' ? pts : clip.sourceOutPTS,
        rippleTrackIds: h.document.tracks.filter((t) => !t.archived).map((t) => t.id),
      },
    ]);
  };
  const duplicate = async () => {
    const controller = latest.current,
      owner = controller.shot?.owner;
    const source = controller.shot?.assemblies.find((a) => a.assemblyId === selected?.assemblyId),
      sourceHead = current.current;
    if (!source?.timelineId || sourceHead?.id !== source.timelineId || !owner) return;
    try {
      setFailure(null);
      const result = (await controller.commands.run({
        route: 'root',
        input: {
          schemaVersion: 1,
          actorKind: 'person',
          kind: 'duplicateAssembly',
          commandId: newEditorId('duplicate'),
          ownerId: owner.ownerId,
          expectedOwnerRevision: owner.revision,
          title: source.title + ' (bản sao)',
          source: {
            assemblyId: source.assemblyId,
            timelineId: sourceHead.id,
            timelineRevision: sourceHead.revision,
          },
        },
      })) as { shotAssembly?: { assemblyId: string } };
      if (result.shotAssembly) select(result.shotAssembly.assemblyId);
    } catch (error) {
      const affected = sourceHead.document.clips
        .map((e) => (controller.shot ? cutRange(controller.shot, e, history)?.assetId : undefined))
        .filter((id): id is string => typeof id === 'string');
      setFailure({
        text:
          error instanceof EditorCommandOffline
            ? 'Chưa nhận được phản hồi nhân bản; kết quả chưa xác định. Thử lại cùng mã lệnh.'
            : error instanceof EditorCommandRefused && error.code === 'EDITOR_SOURCE_UNAVAILABLE'
              ? `Không nhân bản được: Take ${[...new Set(affected)].map((id) => (controller.shot ? controller.takeLabel(controller.shot, id) : '')).join(', ') || '(nguồn ghim chưa tải)'} có nguồn bị cách ly / không khả dụng.`
              : `Không nhân bản được: ${source.title} vừa thay đổi hoặc thao tác bị từ chối (${error instanceof Error ? error.message : ''}). Tải lại rồi thử lại.`,
        retry: () => {
          if (latest.current.commands.state.kind === 'offline') {
            void latest.current.commands
              .retry()
              .then((value) => {
                const result = value as { shotAssembly?: { assemblyId: string } } | undefined;
                if (result?.shotAssembly) select(result.shotAssembly.assemblyId);
                setFailure(null);
              })
              .catch(() => undefined);
          } else void duplicate();
        },
      });
      try {
        await controller.reload();
        await load(sourceHead.id, key);
      } catch {
        /* Preserve the explicit recovery action. */
      }
    }
  };
  return {
    mix: (operations: EditorOperation[]) => change('âm thanh', () => operations),
    savedId,
    selected,
    head,
    entries,
    select,
    add,
    remove,
    reorder,
    trim,
    duplicate,
    legacy,
    clearLegacy,
    failure,
    recover: async () => {
      await latest.current.reload();
      await load();
      setFailure(null);
    },
    dismiss: () => setFailure(null),
    undo: () => change('hoàn tác', () => [{ kind: 'undo' }]),
    redo: () => change('làm lại', () => [{ kind: 'redo' }]),
  };
}
