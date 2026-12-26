import { AiQcCard } from './AiQcCard';
import { VideoTransitionControls } from './VideoTransitionControls';
import { AudioMixControls, AudioCrossfades } from './AudioMixControls';
import { sceneNativeAudioEligible } from './editor-guidance';
import { MonitorToolbar } from './MonitorToolbar';
import { Repeat2, Volume2 } from 'lucide-react';
import { Button, Dialog, Toast, Segmented, Chip, Popover, IconButton } from './ui';
import { bucketOf, editorErrorText, markViewer, trimViewer } from './editor-stage-state';
import { shotStatus } from './scene-model';
import { usePinnedRanges } from './usePinnedRanges';
import { useState, type CSSProperties, useEffect, useRef, useMemo } from 'react';
import { ScopeToolbar, InspectorTabs, AudioTrackSummary, type InspectorTab } from './EditorShell';
import { useEditorPanels } from './useEditorPanels';
import type { StudioBrowserClient } from '../../../packages/loopback-transport/src/browser-client/index';
import { AiCutSuggestions } from './AiCutSuggestions';
import {
  frameList,
  frameDisplayTime,
  previewSeconds,
  shotCoverage,
  boundaryPTS,
  takeProbe,
  snapFrameIndex,
  outputFrame,
  footageFps,
} from './editor-model';
import { useI18n } from './i18n';
import type { EditorStageController } from './useEditorStage';
import { FootageLibrary } from './FootageLibrary';
import { ImportedMediaBin } from './ImportedMediaBin';
import { SourceViewer } from './SourceViewer';
import { SegmentInspector, pinnedAssemblyTitles } from './SegmentInspector';
import { TakeQCPanel } from './TakeQCPanel';
import { ProposalReview } from './ProposalReview';
import { SegmentIntelligencePanel } from './SegmentIntelligencePanel';
import { TakeTimeline } from './TakeTimeline';
import { SourceTimelines } from './SourceTimelines';
import { usePreviewStrips } from './usePreviewStrips';
import { useEditorHistory } from './useEditorHistory';
import { EditorKeys } from './EditorKeys';
import { CutTimeline, type CutInsertControls } from './CutTimeline';
import { SequencePreview, type SequenceControls } from './SequencePreview';
import { PreviewTile } from './PreviewTile';
import { ClipTrimFields } from './ClipTrimFields';
import { NoticeLine, CoverageLine } from './editor-stage-status';
import { useCheckedTakes } from './useFootagePreferences';
import { useDurableCut } from './useDurableCut';
import type { SegmentDrag } from './useSegmentDrag';
import { useLatestAction } from './useLatestAction';
import type { EditorLibrarySegmentView } from '../../../packages/loopback-transport/src/contracts/index';
import {
  cutRange,
  takeSegments,
  sameSourceRange,
  type CutRange,
  type CutEntry,
} from './footage-model';
import { mediaQueue, shareMediaQueue } from './media-queue';
const missingCutNotice = { code: 'EDITOR_NOT_FOUND' };
export function FootageMode({
  controller: c,
  client,
  onOpenSystem,
  toolbar,
  onAssemble,
}: {
  controller: EditorStageController;
  client: StudioBrowserClient;
  onOpenSystem?: () => void;
  toolbar?: HTMLElement | null;
  onAssemble?: () => void;
}) {
  const { t } = useI18n();
  const [replacing, setReplacing] = useState(false);
  const [qcRefresh, setQcRefresh] = useState(0);
  const { library, shot, bucket } = c;
  const checked = useCheckedTakes(library?.contentId ?? '', bucket, shot);
  const history = usePinnedRanges(client, shot, []);
  const cut = useDurableCut(c, client, history);
  const restoreLibrary = useLatestAction((s: EditorLibrarySegmentView) => {
    void c.segmentRoot(s, 'restoreSegment');
  });
  const selectLibrarySegment = useLatestAction((s: EditorLibrarySegmentView) =>
    guard(() => select(s)),
  );
  const openLibraryTake = useLatestAction((take: NonNullable<typeof shot>['takes'][number]) =>
    guard(() => open(take)),
  );
  const selectLibraryShot = useLatestAction((next: string) => {
    if (next !== bucket)
      guard(() => {
        c.setViewers((all) => ({ ...all, A: null }));
        c.setBucket(next);
        c.setNotice(null);
      });
  });
  const toggleLibrary = useLatestAction(checked.toggle);
  const libraryTakeLabel = useLatestAction(c.takeLabel);
  const readChecked = useLatestAction(checked.checkedFor);
  const checkedVersion = checked.checked.join('|');
  const libraryCheckedFor = useMemo(
    () => (scope: string, available: string[]) => readChecked(scope, available),
    [readChecked, checkedVersion],
  );
  const undo = useEditorHistory();
  const ownRevisions = useRef<Array<{ segmentId: string; revision: number }>>([]);
  const latest = useRef(c);
  latest.current = c;
  const previewClient = useMemo(() => {
    const read = client.mediaPreviewStrip?.bind(client);
    const prepared = read
      ? async (assetId: string) => {
          await latest.current.preparePreview(assetId);
          return read(assetId);
        }
      : undefined;
    // Preserve prototype methods and their receiver; spreading a class client drops asset URLs.
    const proxy = new Proxy(client, {
      get(target, key) {
        if (key === 'mediaPreviewStrip') return prepared;
        const member: unknown = Reflect.get(target, key, target);
        return typeof member === 'function' ? (member.bind(target) as unknown) : member;
      },
    });
    shareMediaQueue(proxy, client);
    return proxy;
  }, [client]);
  const monitorId = c.viewers.A?.bucket === bucket ? c.viewers.A.assetId : null;
  useEffect(() => () => mediaQueue(client).cancelQueued(), [client, bucket]);
  useEffect(() => {
    mediaQueue(client).rows(monitorId, checked.checked);
    return () => mediaQueue(client).rows(null, []);
  }, [client, bucket, monitorId, checked.checked.join('|')]);
  const {
    strips,
    summaries,
    retry: retryStrips,
  } = usePreviewStrips(previewClient, [...(monitorId ? [monitorId] : []), ...checked.checked]);
  const monitor = useRef<HTMLDivElement>(null);
  const drawer = useRef<HTMLDetailsElement>(null);
  const sequenceControls = useRef<SequenceControls | null>(null);
  const insertControls = useRef<CutInsertControls | null>(null);
  const [dragGhost, setDragGhost] = useState<{ id: string; x: number; y: number } | null>(null);
  const dragSource: SegmentDrag = (phase, id, x, y) => {
    if (phase === 'move') {
      setDragGhost({ id, x, y });
      insertControls.current?.hover(x, y);
    } else {
      setDragGhost(null);
      if (phase === 'drop') insertControls.current?.drop(id, x, y);
      else insertControls.current?.clear();
    }
  };
  const dragLibrary = useLatestAction(dragSource);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setDragGhost(null);
        insertControls.current?.clear();
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);
  const [volume, setVolume] = useState(1);
  const [zoom, setZoom] = useState(1);
  const [enlarged, setEnlarged] = useState(false);
  const [fill, setFill] = useState(false);
  const [clipIndex, setClipIndex] = useState<number | null>(null);
  const [nextSelection, setNextSelection] = useState<(() => void) | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [toast, setToast] = useState<{ text: string; restore: () => Promise<boolean> } | null>(
    null,
  );
  const [cutPlaying, setCutPlaying] = useState(false);
  const [cutSeek, setCutSeek] = useState(0);
  const [cutPlay, setCutPlay] = useState(0);
  const [cutTime, setCutTime] = useState(0);
  const [added, setAdded] = useState<{ index: number; serial: number; text: string } | null>(null);
  useEffect(() => {
    if (!added) return;
    const timer = setTimeout(() => setAdded(null), 2500);
    return () => clearTimeout(timer);
  }, [added?.serial]);
  const [previewSource, setPreviewSource] = useState<{ assetId: string; seconds: number } | null>(
    null,
  );
  useEffect(() => {
    undo.clear();
    ownRevisions.current = [];
    setToast(null);
    setPreview(null);
    setConfirmDelete(null);
    setNextSelection(null);
    setClipIndex(null);
  }, [bucket]);
  const [seekTo, setSeekTo] = useState<{ seconds: number }>();
  const [drawerOpen, setDrawerOpen] = useState(true);
  const collapseLibrary = useLatestAction(() => setDrawerOpen(false));
  const savedId = cut.savedId;
  const panels = useEditorPanels();
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('properties');
  useEffect(() => {
    const saved = shot?.assemblies.find((a) => a.assemblyId === savedId);
    for (const ref of saved?.clips ?? []) {
      const range = shot && cutRange(shot, ref, history);
      if (range) checked.reveal(range.assetId);
    }
  }, [savedId, history, shot]);
  const [preview, setPreview] = useState<{
    items: Array<{ assetId: string; start: number; end: number; fps?: number }>;
    key: number;
    autoPlay: boolean;
  } | null>(null);
  useEffect(() => {
    const element = monitor.current?.querySelector('video');
    if (element) element.volume = volume;
  }, [volume, preview, c.viewers.A?.assetId]);
  useEffect(() => {
    if (drawerOpen && drawer.current)
      try {
        const top = Number(
          sessionStorage.getItem('echoo.editor.library.scroll.' + (library?.contentId ?? '')),
        );
        if (Number.isFinite(top) && top >= 0) drawer.current.scrollTop = top;
      } catch {
        /* In-memory scroll remains available. */
      }
  }, [drawerOpen, library?.contentId]);
  if (!library || !shot || !bucket) return null;
  const view = c.viewers.A?.bucket === bucket ? c.viewers.A : null;
  const imported = library.importedSources?.find(
    (s) => s.importedAssetId === view?.assetId && !s.archivedAt,
  );
  const load = view ? c.sources[view.assetId] : undefined;
  const list = load?.status === 'ready' ? frameList(load.probe) : null;
  const segment = shot.segments.find((s) => s.segmentId === view?.revising?.segmentId);
  const selectedId = segment?.segmentId ?? null;
  const selectedCut = shot.assemblies.find((a) => a.assemblyId === savedId);
  const scene = c.current?.scene;
  const sceneBuild = scene?.assemblies.find(
    (a) => !a.archived && a.assemblyId === scene.owner?.activeAssemblyId,
  );
  const status = shotStatus(shot, sceneBuild?.blocks ?? []);
  const editingActive =
    status.active?.assembly.assemblyId === selectedCut?.assemblyId && !!selectedCut;
  const canComplete =
    !!selectedCut &&
    !selectedCut.archived &&
    selectedCut.clips.length > 0 &&
    selectedCut.timelineId !== null &&
    selectedCut.timelineRevision !== null;
  const shots = scene?.shots.filter((s) => !s.archived) ?? [];
  const nextShot = shots[shots.findIndex((s) => s.key === shot.key) + 1];
  const completionHelp =
    'Hoàn tất = dùng bản đang chỉnh cho Shot này; vẫn sửa tiếp được, không khóa Shot.';
  const pinLabel = status.pins.length
    ? status.pins
        .map(
          (b) =>
            `${shot.assemblies.find((a) => a.assemblyId === b.pin.assemblyId)?.title ?? b.pin.assemblyId} · r${String(b.pin.assemblyRevision)}/t${String(b.pin.timelineRevision)}`,
        )
        .join('; ')
    : 'Chưa thêm Shot vào Cảnh';
  const buildContext = `${selectedCut && !editingActive ? 'Bản đang chỉnh chưa phải bản đang dùng · ' : ''}Bản Cảnh đang ghim: ${pinLabel}`;
  const dirty =
    !!view &&
    view.edit.kind !== 'idle' &&
    (view.inIndex !== null || view.outIndex !== null) &&
    (!segment ||
      !list ||
      view.inIndex === null ||
      view.outIndex === null ||
      boundaryPTS(list, view.inIndex) !== segment.inPTS ||
      boundaryPTS(list, view.outIndex) !== segment.outPTS);
  const guard = (action: () => void) => {
    if (dirty) setNextSelection(() => action);
    else action();
  };
  const updateCut = (next: CutEntry[]) => {
    const ids = next
      .map((e) => ('id' in e ? e.id : undefined))
      .filter((id): id is string => typeof id === 'string');
    if (ids.length === cut.entries.length) void cut.reorder(ids);
    else {
      const index = cut.entries.findIndex((e) => !next.includes(e));
      if (index >= 0)
        void cut.remove(index).then((ok) => {
          if (ok) setToast({ text: 'Đã bỏ clip khỏi bản dựng', restore: cut.undo });
        });
    }
  };
  const segmentDisplayTime = (item: (typeof shot.segments)[number]) => {
    const source = item.assetId ? c.sources[item.assetId] : undefined;
    const timing = source?.status === 'ready' ? frameList(source.probe) : null;
    const at = timing?.frames.indexOf(item.inPTS) ?? -1;
    return timing && at >= 0
      ? frameDisplayTime(timing, at, true)
      : previewSeconds(item.inPTS, item.timebase);
  };
  const save = async () => {
    const before = view?.edit.kind === 'edit' ? segment : undefined;
    const saved = await c.saveRange('A');
    if (!saved) return false;
    const follow = (id: string) => {
      const fresh = latest.current.getSegment(id);
      if (fresh) {
        ownRevisions.current.push({ segmentId: id, revision: fresh.revision });
        latest.current.reviseInViewer(fresh, 'A');
        setSeekTo({ seconds: segmentDisplayTime(fresh) });
      }
    };
    follow(saved.segmentId);
    if (before && before.revision !== saved.revision) {
      let expectedRange = saved;
      const revise = async (snapshot: typeof before) => {
        const fresh = latest.current.getSegment(snapshot.segmentId);
        const own = [...ownRevisions.current]
          .reverse()
          .find((r) => r.segmentId === snapshot.segmentId);
        if (!fresh || own?.revision !== fresh.revision || !sameSourceRange(fresh, expectedRange)) {
          latest.current.setNotice({ code: 'EDITOR_REVISION_CONFLICT' });
          return false;
        }
        const ok = await latest.current.reviseSavedRange(snapshot, fresh.revision);
        if (ok) {
          expectedRange = snapshot;
          follow(snapshot.segmentId);
        }
        return ok;
      };
      undo.push({
        kind: 'range',
        label: 'sửa đoạn',
        undo: () => revise(before),
        redo: () => revise(saved),
      });
    }
    return true;
  };
  const add = (item = segment, position = cut.entries.length) => {
    if (!item || item.archived) return;
    const action = () => {
      void cut.add(item.segmentId, position).then((ok) => {
        if (ok)
          setAdded((old) => ({
            index: position,
            serial: (old?.serial ?? 0) + 1,
            text: 'Đã thêm đoạn vào bản dựng',
          }));
      });
    };
    if (dirty && item.segmentId !== selectedId) guard(action);
    else action();
  };
  const archive = async () => {
    const target = shot.segments.find((s) => s.segmentId === confirmDelete);
    if (!target || c.commands.pending) return;
    setConfirmDelete(null);
    if (!(await c.segmentRoot(target, 'archiveSegment'))) return;
    const restore = async () => {
      const fresh = latest.current.getSegment(target.segmentId);
      if (!fresh?.archived) return false;
      const ok = await latest.current.segmentRoot(fresh, 'restoreSegment');
      if (ok) {
        const restored = latest.current.getSegment(target.segmentId);
        if (restored && latest.current.viewers.A?.revising?.segmentId === target.segmentId)
          select(restored);
        setToast(null);
      }
      return ok;
    };
    setToast({ text: 'Đã xóa đoạn', restore });
  };
  const requestDelete = (target = segment) => {
    if (!target) return;
    guard(() => {
      if (target.segmentId !== selectedId) select(target);
      setConfirmDelete(target.segmentId);
    });
  };
  const commonDuration = Math.max(
    1,
    imported && list ? previewSeconds(list.endPTS, list.timebase) : 0,
    ...shot.takes
      .filter((t) => checked.checked.includes(t.assetId))
      .map((t) => {
        const v = takeProbe(t)?.video ?? summaries[t.assetId];
        return v?.endPTS ? previewSeconds(v.endPTS, v.timebase) : 0;
      }),
  );
  const sourceTime = list && view ? frameDisplayTime(list, view.playhead) : 0;
  const seek = (seconds: number) => {
    setPreview(null);
    setSeekTo({
      seconds: list ? frameDisplayTime(list, snapFrameIndex(list, seconds), true) : seconds,
    });
    if (list) c.updateViewer('A')((v) => ({ ...v, playhead: snapFrameIndex(list, seconds) }));
  };
  const previewBoundary = (index: number) => {
    if (!list) return;
    const at = Math.max(0, Math.min(list.frames.length - 1, index));
    setSeekTo({ seconds: frameDisplayTime(list, at, true) });
    c.updateViewer('A')((v) => ({ ...v, playhead: at }));
  };
  const open = (take: { assetId: string }) => {
    setInspectorOpen(true);
    setPreview(null);
    setSeekTo(undefined);
    const source = library.importedSources?.find((s) => s.importedAssetId === take.assetId);
    const generated = library.scenes
      .flatMap((s) => s.shots)
      .flatMap((s) => s.takes)
      .find((t) => t.assetId === take.assetId);
    if (source) c.openImported(source, 'A');
    else if (generated) c.openTake(generated, 'A');
    setClipIndex(null);
  };
  const select = (s: (typeof shot.segments)[number]) => {
    s = latest.current.getSegment(s.segmentId) ?? s;
    setClipIndex(null);
    setInspectorOpen(true);
    setPreview(null);
    if (s.assetId) checked.reveal(s.assetId);
    c.reviseInViewer(s, 'A');
    setSeekTo({ seconds: segmentDisplayTime(s) });
  };
  const shownEntries = cut.entries;
  const selectedClip = clipIndex === null ? null : shownEntries[clipIndex];
  const qcSegmentId = selectedClip?.segmentId ?? segment?.segmentId;
  const qcAssetId =
    shot.segments.find((s) => s.segmentId === qcSegmentId)?.assetId ?? view?.assetId;
  const selectedAudioClip = selectedClip
    ? (cut.head?.document.clips.find(
        (c) =>
          !c.archived &&
          c.lanes.includes('audio') &&
          ((selectedClip.linkedGroupId !== null &&
            c.linkedGroupId === selectedClip.linkedGroupId) ||
            c.id === selectedClip.id),
      ) ?? null)
    : null;
  const clipRange = selectedClip ? cutRange(shot, selectedClip, history) : null;
  const clipSource = clipRange ? c.sources[clipRange.assetId] : undefined;
  const clipFrames = clipSource?.status === 'ready' ? frameList(clipSource.probe) : null;
  const trimClip = (index: number, edge: 'in' | 'out', pts: string) => {
    const clip = cut.entries[index];
    if (!clip) return;
    const bounds = cutRange(
      shot,
      { segmentId: clip.segmentId, segmentRevision: clip.segmentRevision },
      history,
    );
    const source = bounds ? c.sources[bounds.assetId] : null;
    const frames = source?.status === 'ready' ? frameList(source.probe) : null;
    if (!bounds || !frames) return;
    const candidates = [...frames.frames, frames.endPTS].filter(
      (p) =>
        BigInt(p) >= BigInt(bounds.inPTS) &&
        BigInt(p) <= BigInt(bounds.outPTS) &&
        (edge === 'in'
          ? BigInt(p) < BigInt(clip.sourceOutPTS)
          : BigInt(p) > BigInt(clip.sourceInPTS)),
    );
    const nearest = candidates.reduce<string | null>(
      (best, p) =>
        best === null || Math.abs(Number(p) - Number(pts)) < Math.abs(Number(best) - Number(pts))
          ? p
          : best,
      null,
    );
    if (nearest) void cut.trim(index, edge, nearest);
  };
  const removeClip = () => {
    if (clipIndex !== null)
      void cut.remove(clipIndex).then((ok) => {
        if (ok) {
          setClipIndex(null);
          setToast({ text: 'Đã bỏ clip khỏi bản dựng', restore: cut.undo });
        }
      });
  };
  const moveClip = (delta: number) => {
    if (clipIndex === null) return;
    const target = clipIndex + delta;
    if (target < 0 || target >= cut.entries.length) return;
    const ids = cut.entries.map((e) => e.id),
      item = ids.splice(clipIndex, 1)[0];
    if (item) {
      ids.splice(target, 0, item);
      void cut.reorder(ids).then((ok) => {
        if (ok) setClipIndex(target);
      });
    }
  };
  const selectClip = (entry: CutEntry, index: number) => {
    const cursor = ownRevisions.current.length;
    const action = () => {
      const s = shot.segments.find((s) => s.segmentId === entry.segmentId);
      if (s) {
        select(s);
        setClipIndex(index);
        const own = ownRevisions.current
          .slice(cursor)
          .reverse()
          .find((r) => r.segmentId === entry.segmentId);
        const fresh = latest.current.getSegment(entry.segmentId);
        const range =
          own && fresh?.revision === own.revision ? fresh : cutRange(shot, entry, history);
        if (range) setSeekTo({ seconds: previewSeconds(range.inPTS, range.timebase) });
      }
    };
    if (dirty && clipIndex !== index) {
      guard(action);
      return false;
    }
    action();
    return true;
  };
  const showSaved = (id: string | null) => {
    cut.select(id);
    setClipIndex(null);
    setPreview(null);
    setCutTime(0);
  };
  const cancel = () => {
    if (segment) c.reviseInViewer(segment, 'A');
    else
      c.updateViewer('A')((v) => ({
        ...v,
        edit: { kind: 'idle' },
        inIndex: null,
        outIndex: null,
        revising: null,
      }));
  };
  const play = () => {
    if (preview) {
      sequenceControls.current?.toggle();
      return;
    }
    const video = monitor.current?.querySelector('video');
    if (!video) return;
    if (video.paused) {
      try {
        void video.play()?.catch(() => undefined);
      } catch {
        /* Native media error stays in the monitor. */
      }
    } else video.pause();
  };
  const sourceOrigin = (assetId: string) => {
    const source = c.sources[assetId];
    return source?.status === 'ready' ? (frameList(source.probe)?.originSeconds ?? 0) : 0;
  };
  const previewRefs = (refs: CutEntry[], autoPlay = true) => {
    const ranges = refs.map((e) => cutRange(shot, e, history));
    if (ranges.some((r) => !r)) return;
    const items = ranges.flatMap((r) =>
      r
        ? [
            {
              assetId: r.assetId,
              start: previewSeconds(r.inPTS, r.timebase) + sourceOrigin(r.assetId),
              end: previewSeconds(r.outPTS, r.timebase) + sourceOrigin(r.assetId),
              ...(() => {
                const fps = footageFps(shot, library.importedSources ?? [], r.assetId);
                return fps ? { fps: fps.num / fps.den } : {};
              })(),
            },
          ]
        : [],
    );
    if (preview && JSON.stringify(preview.items) === JSON.stringify(items)) {
      if (autoPlay) sequenceControls.current?.play();
      else sequenceControls.current?.pause();
      return;
    }
    setPreview((old) => ({ key: (old?.key ?? 0) + 1, items, autoPlay }));
  };
  const viewer = view
    ? {
        ...(seekTo ? { seekTo } : {}),
        slot: 'A' as const,
        client,
        view,
        load,
        label:
          (segment
            ? 'Đoạn ' +
              String(
                takeSegments(shot, view.assetId).findIndex(
                  (s) => s.segmentId === segment.segmentId,
                ) + 1,
              ) +
              ' · '
            : '') +
          (imported
            ? c.takeLabel(shot, view.assetId)
            : 'Take ' + String(shot.takes.findIndex((t) => t.assetId === view.assetId) + 1)),
        chosen: shot.choice?.assetId === view.assetId,
        available:
          !!imported || (shot.takes.find((t) => t.assetId === view.assetId)?.available ?? false),
        canChoose: !imported,
        tooling: c.tooling,
        ...(onOpenSystem ? { onOpenSystem } : {}),
        onUpdate: c.updateViewer('A'),
        onSave: () => {
          void save();
        },
        onChoose: () => void c.chooseTake('A'),
        onCancelRevision: () => {
          cancel();
        },
        onClose: () => c.setViewers((all) => ({ ...all, A: null })),
        pending: c.commands.pending || c.savingRange,
        feedback: c.feedback,
      }
    : null;
  const toolbarExtras = (
    <>
      <Popover
        label="Âm lượng xem trước"
        trigger={
          <IconButton size="sm" label="Âm lượng" tooltip="Âm lượng xem trước">
            <Volume2 size={16} strokeWidth={1.8} />
          </IconButton>
        }
      >
        <input
          aria-label="Âm lượng bản dựng"
          type="range"
          min="0"
          max="1"
          step="0.05"
          value={volume}
          onChange={(e) => setVolume(Number(e.target.value))}
        />
      </Popover>
      <Segmented label="Khung hình">
        <Button
          size="sm"
          aria-label="Vừa khung"
          aria-pressed={!fill}
          onClick={() => setFill(false)}
        >
          <span className="wide-label">Vừa khung</span>
          <span className="compact-label">Vừa</span>
        </Button>
        <Button size="sm" aria-label="Lấp đầy" aria-pressed={fill} onClick={() => setFill(true)}>
          <span className="wide-label">Lấp đầy</span>
          <span className="compact-label">Lấp</span>
        </Button>
      </Segmented>
      <Button
        size="sm"
        className="focus-toggle"
        variant={enlarged ? 'accent' : 'secondary'}
        aria-label={enlarged ? 'Thoát tập trung' : 'Tập trung dựng'}
        title="Ẩn thư viện, Inspector và nguồn; giữ bản dựng để chỉnh sửa (F)"
        onClick={() => setEnlarged((v) => !v)}
      >
        ⛶ <span className="wide-label">{enlarged ? 'Thoát tập trung' : 'Tập trung dựng'}</span>
        <span className="compact-label">{enlarged ? 'Thoát tập trung' : 'Tập trung'}</span>
      </Button>
    </>
  );
  const pinnedClips = segment
    ? shot.assemblies.flatMap((a) =>
        a.clips.flatMap((clip, i) =>
          clip.segmentId === segment.segmentId ? [a.title + ' · clip ' + String(i + 1)] : [],
        ),
      )
    : [];
  const pinnedReason = pinnedClips.length
    ? 'Đoạn đang được ghim trong ' + pinnedClips.join(', ') + '. Bỏ clip khỏi bản dựng để xóa đoạn.'
    : undefined;
  const pinnedError =
    c.notice?.code === 'EDITOR_SOURCE_PINNED' && segment
      ? t('editor.ux.pinned', {
          titles: pinnedAssemblyTitles(shot.assemblies, segment.segmentId) || '…',
        })
      : null;
  return (
    <div
      className={`editor-footage footage-visual workspace-panels${enlarged ? ' monitor-enlarged' : ''}${fill ? ' monitor-fill' : ''}${drawerOpen ? '' : ' library-closed'}${inspectorOpen ? '' : ' inspector-closed'}`}
      style={
        {
          '--library-width': `${String(panels.sizes.library)}px`,
          '--inspector-width': `${String(panels.sizes.inspector)}px`,
          '--source-row-count': checked.checked.length + (imported ? 1 : 0),
          ...(panels.sizes.monitor
            ? {
                '--monitor-height': `${String(panels.sizes.monitor)}px`,
              }
            : {}),
        } as CSSProperties
      }
    >
      <ScopeToolbar
        versionTitle={selectedCut?.title ?? 'Chưa có bản dựng'}
        fallback={toolbar ?? null}
        primary={
          editingActive ? (
            <span className="editor-active-pill">✓ Bản chính đang dùng</span>
          ) : (
            <Button
              className="btn-commit"
              aria-label="Hoàn tất Shot & dùng bản này"
              variant="primary"
              size="sm"
              title={completionHelp}
              disabled={c.commands.pending || !canComplete}
              onClick={() =>
                guard(() => {
                  if (selectedCut) void c.setActive(selectedCut);
                })
              }
            >
              ✓ Hoàn tất Shot & dùng bản này
            </Button>
          )
        }
        navigation={[
          { label: 'Mở Dựng Cảnh →', run: () => guard(() => onAssemble?.()) },
          {
            label: 'Shot tiếp theo →',
            disabled: !nextShot,
            run: () => {
              if (nextShot && scene) selectLibraryShot(bucketOf(scene.sceneOrder, nextShot.key));
            },
          },
        ]}
        version={() => {
          setInspectorOpen(true);
          setInspectorTab('versions');
        }}
        undo={() => {
          if (clipIndex === null && undo.undoLabel) void undo.undo();
          else void cut.undo();
        }}
        redo={() => {
          if (clipIndex === null && undo.redoLabel) void undo.redo();
          else void cut.redo();
        }}
        undoDisabled={
          (!(clipIndex === null && undo.undoLabel) && !cut.head?.cursor) || c.commands.pending
        }
        redoDisabled={
          (!(clipIndex === null && undo.redoLabel) && !cut.head?.redo) || c.commands.pending
        }
        inspectorOpen={inspectorOpen}
        onInspector={() => setInspectorOpen((v) => !v)}
        overflow={[
          {
            label: 'Đọc lại Shot',
            run: () => {
              void c.reload();
            },
          },
          { label: 'Thư viện', run: () => setDrawerOpen((v) => !v) },
          {
            label: 'Nhân bản bản dựng',
            disabled: c.commands.pending || !cut.head,
            run: () => {
              void cut.duplicate();
            },
          },
        ]}
      />
      <details
        ref={drawer}
        className="footage-drawer"
        onScroll={(e) => {
          try {
            sessionStorage.setItem(
              'echoo.editor.library.scroll.' + library.contentId,
              String(e.currentTarget.scrollTop),
            );
          } catch {
            /* Storage is optional. */
          }
        }}
        open={drawerOpen}
        onToggle={(e) => setDrawerOpen(e.currentTarget.open)}
      >
        <summary>{t('editor.ux.library')}</summary>
        <FootageLibrary
          onDrag={dragLibrary}
          onSelectSegment={selectLibrarySegment}
          onCollapse={collapseLibrary}
          client={previewClient}
          onRestore={restoreLibrary}
          restoreError={c.notice ? editorErrorText(t, c.notice.code) : undefined}
          library={library}
          bucket={bucket}
          checkedFor={libraryCheckedFor}
          onSelectShot={selectLibraryShot}
          onOpenTake={openLibraryTake}
          onOpenImported={(source) => guard(() => open({ assetId: source.importedAssetId }))}
          onToggle={toggleLibrary}
          takeLabel={libraryTakeLabel}
        />
        <ImportedMediaBin
          client={client}
          controller={c}
          library={library}
          videoOnly
          time={0}
          extent="0"
          onChanged={c.reload}
        />
        <details className="library-coverage">
          <summary>{t('editor.coverage.title')}</summary>
          <CoverageLine
            coverage={shotCoverage(
              shot,
              cut.entries.flatMap((e) => {
                const s = shot.segments.find((s) => s.segmentId === e.segmentId);
                return s ? [s] : [];
              }),
            )}
          />
        </details>
      </details>
      <div
        className="panel-splitter library-splitter"
        role="separator"
        aria-label="Đổi chiều rộng thư viện"
        aria-orientation="vertical"
        onPointerDown={(e) => panels.start('library', e)}
      />
      <div className="footage-work">
        <div
          className="footage-preview"
          ref={monitor}
          onVolumeChangeCapture={(e) => {
            if (e.target instanceof HTMLVideoElement) setVolume(e.target.volume);
          }}
        >
          {preview ? (
            <>
              <SequencePreview
                key={preview.key}
                client={previewClient}
                items={preview.items}
                audio={
                  cut.head && cut.selected
                    ? {
                        contentId: library.contentId,
                        pin: {
                          assemblyId: cut.selected.assemblyId,
                          assemblyRevision: cut.selected.revision,
                          timelineId: cut.head.id,
                          timelineRevision: cut.head.revision,
                        },
                        nativeEligible: sceneNativeAudioEligible(cut.head.document),
                      }
                    : undefined
                }
                toolbarExtras={toolbarExtras}
                startAt={cutTime}
                autoPlay={preview.autoPlay}
                onProgress={setCutTime}
                onPlaybackChange={setCutPlaying}
                onSeek={() => setCutSeek((n) => n + 1)}
                onPlay={() => setCutPlay((n) => n + 1)}
                volume={volume}
                onVolume={setVolume}
                onSourceTime={(assetId, seconds) =>
                  setPreviewSource({ assetId, seconds: seconds - sourceOrigin(assetId) })
                }
                onControls={(controls) => {
                  sequenceControls.current = controls;
                }}
              />
              <small>{t('editor.ux.quick')}</small>
            </>
          ) : viewer ? (
            <SourceViewer {...viewer} presentation="player" toolbarExtras={toolbarExtras} />
          ) : (
            <div className="editor-viewer">
              <p className="empty-preview-message">{t('editor.viewer.empty')}</p>
              <MonitorToolbar
                playing={false}
                time={0}
                total={0}
                frameReady={false}
                playDisabledReason="Chọn một take khả dụng để xem trước."
                fullscreenReady={false}
                onPlay={() => undefined}
                onStep={() => undefined}
                onFullscreen={() => undefined}
                extras={toolbarExtras}
              />
            </div>
          )}
        </div>
        {enlarged && (
          <span className="focus-mode-chip">
            Tập trung dựng · thư viện và Inspector đang ẩn · F hoặc Esc để thoát
          </span>
        )}
        <div
          className="panel-splitter monitor-splitter"
          role="separator"
          aria-label="Đổi chiều cao màn hình xem"
          aria-orientation="horizontal"
          onPointerDown={(e) => panels.start('monitor', e)}
        />
        <SourceTimelines
          takeCount={checked.checked.length}
          segmentCount={
            shot.segments.filter(
              (s) =>
                !s.archived &&
                s.assetId &&
                (checked.checked.includes(s.assetId) || s.assetId === imported?.importedAssetId),
            ).length
          }
          duration={commonDuration}
          time={preview ? (previewSource?.seconds ?? 0) : sourceTime}
          zoom={zoom}
          onZoom={setZoom}
          onSeek={seek}
        >
          {[
            ...shot.takes.filter((take) => checked.checked.includes(take.assetId)),
            ...(imported
              ? [
                  {
                    assetId: imported.importedAssetId,
                    available: true,
                    source: null,
                    unavailableReason: null,
                  },
                ]
              : []),
          ].map((take) => {
            const active = take.assetId === view?.assetId;
            const rowSource = c.sources[take.assetId];
            const timing = rowSource?.status === 'ready' ? frameList(rowSource.probe) : null;
            const range =
              active && view.inIndex !== null && view.outIndex !== null
                ? { inIndex: view.inIndex, outIndex: view.outIndex }
                : null;
            return (
              <TakeTimeline
                key={take.assetId}
                take={take}
                {...(summaries[take.assetId] ? { summary: summaries[take.assetId] } : {})}
                client={previewClient}
                {...(strips[take.assetId] ? { strip: strips[take.assetId] } : {})}
                durationScale={commonDuration}
                time={preview ? (previewSource?.seconds ?? 0) : sourceTime}
                onHide={() =>
                  imported?.importedAssetId === take.assetId
                    ? c.setViewers((all) => ({ ...all, A: null }))
                    : checked.toggle(
                        bucket,
                        take.assetId,
                        shot.takes.filter((t) => t.available).map((t) => t.assetId),
                      )
                }
                onSeekFrame={previewBoundary}
                usage={cut.entries}
                onInsertPointer={dragSource}
                onDelete={(s) => requestDelete(s)}
                onAdd={add}
                label={c.takeLabel(shot, take.assetId)}
                segments={takeSegments(shot, take.assetId)}
                list={active ? list : null}
                timingList={timing}
                selection={range}
                selectedId={selectedId}
                playhead={
                  preview
                    ? take.assetId === previewSource?.assetId
                      ? 0
                      : null
                    : active
                      ? view.playhead
                      : null
                }
                pins={cut.entries
                  .map((e) => cutRange(shot, e, history))
                  .filter((r): r is CutRange => r !== null && r.assetId === take.assetId)}
                onOpen={() => {
                  if (dirty) {
                    guard(() => open(take));
                    return false;
                  }
                  if (take.assetId !== view?.assetId) open(take);
                  return true;
                }}
                onSelect={(s) => {
                  if (s.segmentId !== selectedId || clipIndex !== null) guard(() => select(s));
                }}
                editKind={view?.edit.kind ?? 'idle'}
                onRange={(a, b, focus = a, kind = 'edit') => {
                  setPreview(null);
                  setClipIndex(null);
                  setInspectorOpen(true);
                  previewBoundary(focus);
                  c.updateViewer('A')((v) => ({
                    ...(kind === 'new'
                      ? { ...v, revising: null, edit: { kind: 'new' as const } }
                      : trimViewer(v)),
                    inIndex: a,
                    outIndex: b,
                  }));
                }}
                {...(rowSource?.status === 'error'
                  ? { readError: rowSource.detail ?? rowSource.code }
                  : {})}
                onRetry={() =>
                  guard(() => {
                    open(take);
                    retryStrips();
                  })
                }
                loading={c.sources[take.assetId]?.status === 'loading'}
                color={Math.max(
                  0,
                  shot.takes.findIndex((t) => t.assetId === take.assetId),
                )}
              />
            );
          })}
        </SourceTimelines>
        <aside className="footage-inspector-panel" data-open={inspectorOpen}>
          <Button
            type="button"
            className="inspector-close"
            onClick={() => setInspectorOpen(false)}
            title="Đóng bảng đoạn"
          >
            ×
          </Button>
          {scene && (
            <AiCutSuggestions
              key={`${String(scene.sceneOrder)}:${shot.key}`}
              client={client}
              library={library}
              shots={[{ sceneOrder: scene.sceneOrder, key: shot.key }]}
              reload={c.reload}
            />
          )}
          <InspectorTabs tab={inspectorTab} onTab={setInspectorTab}>
            {inspectorTab === 'properties' ? (
              <>
                <p>{completionHelp}</p>
                {editingActive && <p>Shot sẵn sàng dựng Cảnh</p>}
                {selectedClip && clipIndex !== null ? (
                  <section className="clip-inspector">
                    <p className="inspector-context" title={selectedCut?.title}>
                      Clip trong {selectedCut?.title}
                    </p>
                    <h3>
                      Clip {clipIndex + 1} / {shownEntries.length}
                      <span className="clip-at">
                        {' '}
                        tại{' '}
                        {shownEntries
                          .slice(0, clipIndex)
                          .reduce((n, e) => n + (cutRange(shot, e, history)?.seconds ?? 0), 0)
                          .toFixed(3)}{' '}
                        s
                      </span>
                      <Chip tone="saved">Tự lưu</Chip>
                    </h3>
                    <strong className="section-label">NGUỒN</strong>
                    <div className="clip-source-card">
                      {clipRange && (
                        <PreviewTile
                          client={previewClient}
                          assetId={clipRange.assetId}
                          pts={clipRange.inPTS}
                        />
                      )}
                      <div>
                        <strong>
                          {library.importedSources?.some(
                            (s) => s.importedAssetId === clipRange?.assetId,
                          )
                            ? c.takeLabel(shot, clipRange?.assetId ?? '')
                            : 'Take ' +
                              String(
                                shot.takes.findIndex((t) => t.assetId === clipRange?.assetId) + 1,
                              )}{' '}
                          · Đoạn{' '}
                          {takeSegments(shot, clipRange?.assetId ?? '').findIndex(
                            (s) => s.segmentId === selectedClip.segmentId,
                          ) + 1}
                        </strong>
                        <p className="mono">
                          {clipRange
                            ? previewSeconds(clipRange.inPTS, clipRange.timebase).toFixed(3)
                            : '…'}{' '}
                          →{' '}
                          {clipRange
                            ? previewSeconds(clipRange.outPTS, clipRange.timebase).toFixed(3)
                            : '…'}{' '}
                          s
                          {clipFrames && clipRange
                            ? ' · ' +
                              String(
                                [...clipFrames.frames, clipFrames.endPTS].indexOf(
                                  clipRange.outPTS,
                                ) - clipFrames.frames.indexOf(clipRange.inPTS),
                              ) +
                              ' khung'
                            : ''}
                        </p>
                      </div>
                      <Button
                        className="open-source"
                        size="sm"
                        aria-label={`Nguồn · ${clipRange ? c.takeLabel(shot, clipRange.assetId) : 'Đang đọc…'}`}
                        title="Mở đoạn nguồn"
                        onClick={() => {
                          const source = shot.segments.find(
                            (s) => s.segmentId === selectedClip.segmentId,
                          );
                          if (source) select(source);
                        }}
                      >
                        ↗
                      </Button>
                    </div>
                    <Button
                      className="clip-replace"
                      title="Thay nguồn của clip, giữ nguyên vị trí và độ dài."
                      disabledReason={
                        c.commands.pending
                          ? 'Đang lưu. Chờ lệnh hoàn tất.'
                          : !selectedCut || !selectedClip.id
                            ? 'Lưu clip vào bản dựng để thay take.'
                            : undefined
                      }
                      onClick={() => {
                        guard(() => setReplacing(true));
                      }}
                    >
                      <Repeat2 size={16} strokeWidth={1.8} aria-hidden="true" />{' '}
                      {t('editor.cuts.changeRange')}
                    </Button>
                    <Dialog
                      title={t('editor.cuts.changeRange')}
                      open={replacing}
                      onClose={() => setReplacing(false)}
                    >
                      <p>
                        {t(
                          selectedClip.linkedGroupId
                            ? 'editor.cuts.replaceLinked'
                            : 'editor.cuts.replacePosition',
                        )}
                      </p>
                      {shot.segments
                        .filter((s) => !s.archived && s.assetId && s.assetId !== clipRange?.assetId)
                        .map((s) => {
                          const fps = selectedCut?.fps;
                          const available = fps
                            ? (
                                outputFrame(s.outPTS, s.timebase, fps) -
                                outputFrame(s.inPTS, s.timebase, fps)
                              ).toString()
                            : '?';
                          const required =
                            selectedCut?.clips.find((c) => c.clipId === selectedClip.id)
                              ?.durationFrames ?? '?';
                          return (
                            <p key={s.segmentId}>
                              {c.takeLabel(shot, s.assetId)} · {available} khung / cần {required}
                              <Button
                                disabled={c.commands.pending}
                                onClick={() => {
                                  if (selectedCut && selectedClip.id)
                                    void c
                                      .replaceTake(
                                        selectedCut,
                                        selectedClip.id,
                                        s,
                                        required,
                                        available,
                                      )
                                      .then(() => setReplacing(false));
                                }}
                              >
                                {t('editor.cuts.useRange')}
                              </Button>
                            </p>
                          );
                        })}
                    </Dialog>
                    <strong className="section-label">CẮT CLIP</strong>
                    <p>Lưu ngay khi đổi · Hoàn tác bằng Ctrl+Z</p>
                    <ClipTrimFields
                      clip={selectedClip}
                      bounds={cutRange(
                        shot,
                        {
                          segmentId: selectedClip.segmentId,
                          segmentRevision: selectedClip.segmentRevision,
                        },
                        history,
                      )}
                      list={(() => {
                        const source = clipRange ? c.sources[clipRange.assetId] : null;
                        return source?.status === 'ready' ? frameList(source.probe) : null;
                      })()}
                      pending={c.commands.pending}
                      onTrim={(edge, pts) => trimClip(clipIndex, edge, pts)}
                    />

                    <strong className="section-label">THỨ TỰ</strong>
                    <div className="clip-order">
                      {' '}
                      <Button
                        aria-label="Lên trước"
                        disabledReason={clipIndex === 0 ? 'Clip đã ở đầu bản dựng.' : undefined}
                        onClick={() => moveClip(-1)}
                      >
                        ← Lên trước
                      </Button>
                      <Button
                        aria-label="Ra sau"
                        disabledReason={
                          clipIndex === shownEntries.length - 1
                            ? 'Clip đã ở cuối bản dựng.'
                            : undefined
                        }
                        onClick={() => moveClip(1)}
                      >
                        Ra sau →
                      </Button>
                    </div>
                    <Button variant="danger" className="clip-remove" onClick={removeClip}>
                      Bỏ khỏi bản dựng
                    </Button>
                    {selectedAudioClip && cut.head && (
                      <>
                        <AudioMixControls
                          key={`${selectedAudioClip.id}:${String(selectedAudioClip.revision)}`}
                          item={selectedAudioClip}
                          originalShotAudio={selectedAudioClip.audioRole === 'source'}
                          target={{ kind: 'clip', id: selectedAudioClip.id }}
                          length={selectedAudioClip.durationFrames}
                          disabled={
                            c.commands.pending ||
                            selectedAudioClip.locked ||
                            !!cut.head.document.tracks.find(
                              (t) => t.id === selectedAudioClip.trackId,
                            )?.locked
                          }
                          onEdit={(ops) => {
                            sequenceControls.current?.pause();
                            void cut.mix(ops);
                          }}
                        />
                        <AudioCrossfades
                          document={cut.head.document}
                          client={client}
                          toClipId={selectedAudioClip.id}
                          disabled={c.commands.pending}
                          onEdit={(ops) => {
                            sequenceControls.current?.pause();
                            void cut.mix(ops);
                          }}
                        />
                      </>
                    )}
                  </section>
                ) : viewer ? (
                  <SegmentInspector
                    viewer={viewer}
                    segment={segment}
                    onAdd={add}
                    onNew={() =>
                      guard(() =>
                        c.updateViewer('A')((v) => ({
                          ...v,
                          edit: { kind: 'new' },
                          revising: null,
                          inIndex: null,
                          outIndex: null,
                        })),
                      )
                    }
                    onPreviewBoundary={previewBoundary}
                    sourceLabel={`Cảnh ${String(c.current?.scene.sceneOrder ?? '')} › Shot ${String(shot.shotOrder ?? '')} › ${c.takeLabel(shot, view?.assetId ?? '')}`}
                    {...(pinnedReason ? { pinnedReason } : {})}
                    onArchive={() => requestDelete()}
                    onRestore={(s) => void c.segmentRoot(s, 'restoreSegment')}
                    archived={shot.segments.filter((s) => s.archived)}
                  >
                    {segment && clipIndex === null && (
                      <div className="segment-usage">
                        <strong>Dùng trong:</strong>
                        {shot.assemblies
                          .filter((a) =>
                            a.clips.some((clip) => clip.segmentId === segment.segmentId),
                          )
                          .map((a) => (
                            <Button
                              type="button"
                              key={a.assemblyId}
                              onClick={() => showSaved(a.assemblyId)}
                            >
                              {a.title}
                            </Button>
                          ))}
                      </div>
                    )}
                  </SegmentInspector>
                ) : (
                  <div className="segment-inspector inspector-howto">
                    <p>Chọn take rồi kéo để tạo đoạn.</p>
                    <p>I / O đặt điểm vào, ra.</p>
                    <p>Nhấp đúp đoạn để thêm vào bản dựng.</p>
                  </div>
                )}
                {qcAssetId && (
                  <AiQcCard
                    key={library.contentId + ':' + qcAssetId}
                    client={client}
                    projectId={library.projectId}
                    contentId={library.contentId}
                    assetId={qcAssetId}
                    imported={
                      library.importedSources?.some(
                        (source) => source.importedAssetId === qcAssetId,
                      ) ?? false
                    }
                    shotContext={
                      c.current
                        ? {
                            sceneOrder: c.current.scene.sceneOrder,
                            shotId: shot.shotId ?? 'implicit:' + String(c.current.scene.sceneOrder),
                          }
                        : undefined
                    }
                    shotOptions={library.scenes.flatMap((scene) =>
                      scene.shots
                        .filter((shot) => !shot.archived)
                        .map((shot) => ({
                          sceneOrder: scene.sceneOrder,
                          shotId: shot.shotId ?? 'implicit:' + String(scene.sceneOrder),
                          label: `Cảnh ${String(scene.sceneOrder)} · Shot ${String(shot.shotOrder ?? 1)}`,
                        })),
                    )}
                  />
                )}
                {selectedCut?.timelineId && !selectedCut.archived && (
                  <>
                    {qcSegmentId && (
                      <TakeQCPanel
                        sourceLabel={c.takeLabel(
                          shot,
                          shot.segments.find((s) => s.segmentId === qcSegmentId)?.assetId ?? '',
                        )}
                        key={library.contentId + ':' + selectedCut.assemblyId + ':' + qcSegmentId}
                        client={client}
                        contentId={library.contentId}
                        assemblyId={selectedCut.assemblyId}
                        segmentId={qcSegmentId}
                        revisionKey={
                          String(cut.head?.revision ?? selectedCut.timelineRevision) +
                          ':' +
                          String(segment?.revision ?? selectedClip?.segmentRevision)
                        }
                        disabled={c.commands.pending}
                        onUpdated={() => setQcRefresh((n) => n + 1)}
                      />
                    )}
                    {qcSegmentId && (
                      <SegmentIntelligencePanel
                        assetLabel={(id) => c.takeLabel(shot, id)}
                        sourceLabel={c.takeLabel(
                          shot,
                          shot.segments.find((s) => s.segmentId === qcSegmentId)?.assetId ?? '',
                        )}
                        client={client}
                        contentId={library.contentId}
                        assemblyId={selectedCut.assemblyId}
                        segmentId={qcSegmentId}
                        revisionKey={
                          String(cut.head?.revision ?? selectedCut.timelineRevision) +
                          ':' +
                          String(qcRefresh)
                        }
                        disabled={c.commands.pending}
                        onUpdated={() => setQcRefresh((n) => n + 1)}
                      />
                    )}
                    <ProposalReview
                      segmentTimebase={(id) =>
                        shot.segments.find((s) => s.segmentId === id)?.timebase
                      }
                      segmentLabel={(id) =>
                        c.takeLabel(
                          shot,
                          shot.segments.find((s) => s.segmentId === id)?.assetId ?? '',
                        )
                      }
                      {...(cut.head ? { document: cut.head.document } : {})}
                      key={selectedCut.timelineId}
                      client={client}
                      timelineId={selectedCut.timelineId}
                      revisionKey={
                        String(cut.head?.revision ?? selectedCut.timelineRevision) +
                        ':' +
                        String(qcRefresh)
                      }
                      disabled={c.commands.pending}
                      onChanged={async () => {
                        sequenceControls.current?.pause();
                        await cut.recover();
                        setQcRefresh((n) => n + 1);
                      }}
                    />
                  </>
                )}
              </>
            ) : inspectorTab === 'audio' ? (
              <>
                <h3>Âm thanh gốc · A1</h3>
                {cut.head && (
                  <AudioTrackSummary
                    document={cut.head.document}
                    onMute={(t) => {
                      sequenceControls.current?.pause();
                      void cut.mix([
                        {
                          kind: 'setMix',
                          target: { kind: 'track', id: t.id },
                          mix: {
                            gainDb: t.gainDb,
                            muted: !t.muted,
                            fades: t.fades,
                            opacityFades: t.opacityFades,
                          },
                        },
                      ]);
                    }}
                    disabled={c.commands.pending}
                  />
                )}
                <p>Nhạc, lời dẫn (VO), SFX và ducking được dựng ở Cảnh và Phim.</p>
                <Button onClick={() => guard(() => onAssemble?.())}>Mở Dựng Cảnh →</Button>
              </>
            ) : inspectorTab === 'transitions' ? (
              <>
                <p>{cut.head?.document.transitions.length ?? 0} chuyển cảnh trong bản dựng</p>
                {cut.head && (
                  <>
                    <AudioCrossfades
                      document={cut.head.document}
                      client={client}
                      disabled={c.commands.pending}
                      onEdit={(ops) => {
                        sequenceControls.current?.pause();
                        void cut.mix(ops);
                      }}
                    />
                    <VideoTransitionControls
                      scope="shot"
                      handleRefused={
                        c.commands.state.kind === 'refused' &&
                        c.commands.state.code === 'EDITOR_HANDLE_TOO_SHORT'
                      }
                      document={cut.head.document}
                      client={client}
                      disabled={c.commands.pending}
                      onEdit={(ops) => {
                        sequenceControls.current?.pause();
                        void cut.mix(ops);
                      }}
                      onSeek={(seconds) => {
                        sequenceControls.current?.pause();
                        setCutTime(seconds);
                        setCutSeek((n) => n + 1);
                        if (!preview) previewRefs(cut.entries, false);
                        else sequenceControls.current?.seek(seconds);
                      }}
                    />
                  </>
                )}
              </>
            ) : inspectorTab === 'versions' ? (
              <>
                <h3>Bản dựng đang chỉnh · {selectedCut?.title ?? 'Chưa có bản dựng'}</h3>
                <p>Bản chính đang dùng: {status.active?.assembly.title ?? 'Chưa đặt bản chính'}</p>
                <p>{buildContext}</p>
                {shot.assemblies
                  .filter((a) => !a.archived)
                  .map((a) => (
                    <p key={a.assemblyId}>
                      <Button onClick={() => showSaved(a.assemblyId)}>
                        Chỉnh sửa: {a.title} · r{a.timelineRevision}
                        {a.createdBy === 'draft' ? ' · Tự động (nháp)' : ''}
                      </Button>
                      {a.assemblyId !== shot.owner?.activeAssemblyId && (
                        <Button
                          disabled={c.commands.pending}
                          onClick={() => {
                            void c.commands
                              .run({
                                route: 'root',
                                input: {
                                  schemaVersion: 1,
                                  actorKind: 'person',
                                  commandId: 'archive_' + crypto.randomUUID().replaceAll('-', ''),
                                  kind: 'archiveAssembly',
                                  assemblyId: a.assemblyId,
                                  expectedAssemblyRevision: a.revision,
                                  expectedTimelineRevision: a.timelineRevision,
                                },
                              })
                              .then(() => c.reload())
                              .catch(() => undefined);
                          }}
                        >
                          Lưu trữ nháp
                        </Button>
                      )}
                    </p>
                  ))}
                <Button
                  disabled={!cut.head || c.commands.pending}
                  onClick={() => void cut.duplicate()}
                >
                  Tạo nháp từ bản đang chỉnh
                </Button>
                {!editingActive && (
                  <Button
                    aria-label="Đặt làm bản đang dùng"
                    disabled={!canComplete || c.commands.pending}
                    onClick={() => {
                      if (selectedCut) void c.setActive(selectedCut);
                    }}
                  >
                    ✓ Hoàn tất Shot & dùng bản này
                  </Button>
                )}
              </>
            ) : (
              <>
                <h3>Kiểm tra bản dựng Shot</h3>
                <p>
                  {canComplete
                    ? 'Có bản dựng để kết xuất'
                    : 'Thêm clip và hoàn tất Shot trước khi kết xuất'}
                </p>
                <p>Âm lượng, fade và ducking theo bản dựng chỉ nghe ở bản kết xuất.</p>
                <Button onClick={() => guard(() => onAssemble?.())}>Mở Dựng Cảnh →</Button>
              </>
            )}
          </InspectorTabs>
        </aside>
        <div
          className="panel-splitter inspector-splitter"
          role="separator"
          aria-label="Đổi chiều rộng bảng đoạn"
          aria-orientation="vertical"
          onPointerDown={(e) => panels.start('inspector', e)}
        />
        {pinnedError ? (
          <p role="alert" className="editor-notice">
            {pinnedError}
            <Button onClick={() => c.setNotice(null)}>Đóng thông báo</Button>
            <Button
              onClick={() => {
                const index = cut.entries.findIndex((e) => e.segmentId === selectedId);
                if (index >= 0) void cut.remove(index);
              }}
            >
              Bỏ khỏi bản dựng
            </Button>
            {shot.assemblies
              .filter((a) => a.clips.some((e) => e.segmentId === selectedId))
              .map((a) => (
                <Button type="button" key={a.assemblyId} onClick={() => showSaved(a.assemblyId)}>
                  {a.title}
                </Button>
              ))}
          </p>
        ) : (
          c.notice && (
            <NoticeLine
              notice={c.notice}
              onReload={() => void c.reload()}
              onClose={() => c.setNotice(null)}
            />
          )
        )}{' '}
        {savedId && !selectedCut && (
          <NoticeLine
            key={savedId}
            notice={missingCutNotice}
            onReload={() => {
              void c.reload();
            }}
          />
        )}
        {!!cut.legacy.length && (
          <p role="status" className="editor-notice">
            Tìm thấy lựa chọn tạm chưa lưu ({cut.legacy.length} đoạn)
            <Button
              onClick={() => {
                void c.buildCut(cut.legacy).then((result) => {
                  if (result?.shotAssembly) {
                    cut.clearLegacy();
                    cut.select(result.shotAssembly.assemblyId);
                  }
                });
              }}
            >
              Tạo bản dựng từ đó
            </Button>
            <Button onClick={cut.clearLegacy}>Bỏ qua</Button>
          </p>
        )}
        <div className="cut-region">
          {cut.failure && (
            <p role="alert" className="editor-notice" data-conflict={cut.failure.conflict}>
              <span className="cut-failure-text" title={cut.failure.text}>
                {cut.failure.text}
              </span>
              <span className="cut-failure-actions">
                {cut.failure.conflict && (
                  <Button variant="primary" onClick={() => void cut.recover()}>
                    Tải bản mới nhất
                  </Button>
                )}
                <Button
                  title={
                    cut.failure.conflict ? 'Áp dụng lại thao tác lên phiên bản mới nhất' : undefined
                  }
                  onClick={cut.failure.retry}
                >
                  {cut.failure.conflict ? 'Thử lại trên bản mới' : 'Thử lại'}
                </Button>
                <Button onClick={cut.dismiss}>Đóng thông báo</Button>
              </span>
            </p>
          )}
          <CutTimeline
            document={cut.head?.document}
            buildContext={buildContext}
            client={previewClient}
            flash={added}
            onInsertControls={(controls) => {
              insertControls.current = controls;
            }}
            onInsert={(id, index) => {
              const item = shot.segments.find((s) => s.segmentId === id);
              if (item) guard(() => add(item, index));
            }}
            strips={strips}
            selectedClip={clipIndex}
            playing={!!preview && cutPlaying}
            seekSerial={cutSeek}
            playSerial={cutPlay}
            time={cutTime}
            onSeek={(time) => {
              setCutTime(time);
              setCutSeek((n) => n + 1);
              sequenceControls.current?.seek(time);
            }}
            shot={shot}
            history={history}
            entries={cut.entries}
            onTrim={trimClip}
            onUpdate={updateCut}
            selectedId={selectedId}
            onSelect={selectClip}
            savedId={savedId}
            onPreview={previewRefs}
            takeLabel={(id) => c.takeLabel(shot, id)}
            pending={c.commands.pending}
            revision={cut.head?.revision ?? null}
          />
        </div>
      </div>
      <EditorKeys
        dirty={dirty}
        onFocus={() => setEnlarged((v) => !v)}
        onPlay={play}
        onMark={(end) => {
          setPreview(null);
          c.updateViewer('A')((v) => markViewer(v, end, list?.maxOut ?? 0));
        }}
        onStep={(delta, seconds) => {
          if (preview) {
            sequenceControls.current?.step(delta, seconds);
            return;
          }
          if (list && view)
            seek(
              seconds
                ? sourceTime + delta
                : previewSeconds(
                    boundaryPTS(
                      list,
                      Math.max(0, Math.min(list.frames.length - 1, view.playhead + delta)),
                    ),
                    list.timebase,
                  ),
            );
        }}
        onSave={() => {
          if (dirty && clipIndex === null) void save();
        }}
        onCancel={() => {
          if (enlarged) setEnlarged(false);
          else if (nextSelection) setNextSelection(null);
          else if (confirmDelete) setConfirmDelete(null);
          else cancel();
        }}
        onDelete={() => {
          if (document.activeElement?.closest('.cut-timeline')) removeClip();
          else if (document.activeElement?.closest('.take-timeline, .segment-inspector'))
            requestDelete();
        }}
        onUndo={() => {
          if (!c.commands.pending && !c.savingRange) {
            if (document.activeElement?.closest('.cut-timeline')) void cut.undo();
            else void undo.undo();
          }
        }}
        onRedo={() => {
          if (!c.commands.pending && !c.savingRange) {
            if (document.activeElement?.closest('.cut-timeline')) void cut.redo();
            else void undo.redo();
          }
        }}
        onZoom={(delta) =>
          setZoom((old) => Math.max(1, Math.min(8, old * (delta > 0 ? 1.25 : 0.8))))
        }
      />
      {dragGhost && (
        <div className="cut-drag-ghost" style={{ left: dragGhost.x + 12, top: dragGhost.y + 12 }}>
          Đoạn ·{' '}
          {c.takeLabel(
            shot,
            shot.segments.find((s) => s.segmentId === dragGhost.id)?.assetId ?? '',
          )}
        </div>
      )}
      {nextSelection && (
        <Dialog
          open
          title={`Đoạn ${String(segment ? takeSegments(shot, segment.assetId ?? '').findIndex((s) => s.segmentId === segment.segmentId) + 1 : takeSegments(shot, view?.assetId ?? '').length + 1)} · ${imported ? c.takeLabel(shot, view?.assetId ?? '') : 'Take ' + String(shot.takes.findIndex((t) => t.assetId === view?.assetId) + 1)} chưa lưu`}
          className="segment-save-dialog"
          showClose={false}
          onClose={() => setNextSelection(null)}
        >
          <p>
            {segment ? viewer?.label : `Đoạn mới · ${viewer?.label ?? 'Take chưa chọn'}`} có thay
            đổi chưa lưu (điểm vào/ra). Bản dựng shot đã được lưu tự động.
          </p>
          <div className="segment-save-actions">
            <Button
              type="button"
              variant="primary"
              onClick={() => {
                void save().then((ok) => {
                  if (ok) {
                    const action = nextSelection;
                    setNextSelection(null);
                    action();
                  }
                });
              }}
            >
              {segment ? 'Lưu thay đổi' : 'Lưu đoạn'}
            </Button>
            <Button
              type="button"
              title="Trả đoạn về như trước, không ảnh hưởng bản dựng"
              onClick={() => {
                const action = nextSelection;
                cancel();
                setNextSelection(null);
                action();
              }}
            >
              Bỏ thay đổi
            </Button>
            <Button type="button" variant="ghost" onClick={() => setNextSelection(null)}>
              Ở lại
            </Button>
          </div>
        </Dialog>
      )}
      {confirmDelete && (
        <Dialog open title="Xóa đoạn" onClose={() => setConfirmDelete(null)}>
          <p>Xóa đoạn khỏi thư viện? Đoạn đang được bản dựng ghim sẽ được giữ lại.</p>
          <Button onClick={() => void archive()}>Xóa đoạn</Button>
          <Button type="button" onClick={() => setConfirmDelete(null)}>
            Hủy
          </Button>
        </Dialog>
      )}
      {(toast ?? added) && (
        <Toast
          key={toast?.text ?? added?.text}
          text={toast?.text ?? added?.text ?? ''}
          onClose={() => {
            setToast(null);
            setAdded(null);
          }}
          {...(toast
            ? {
                action: (
                  <Button
                    onClick={() =>
                      void toast.restore().then((ok) => {
                        if (ok) undo.forgetDelete();
                      })
                    }
                  >
                    Hoàn tác
                  </Button>
                ),
              }
            : {})}
        />
      )}
    </div>
  );
}
