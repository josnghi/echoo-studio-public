import type {
  EditorOperation,
  EditorLibraryView,
  TimelineDocumentV1,
} from '../../../packages/loopback-transport/src/contracts/index.js';
import type { StudioBrowserClient } from '../../../packages/loopback-transport/src/browser-client/index.js';
import {
  editorTime,
  convertEditorTicks,
  timelineExtent,
  nextTrackOrder,
  editorDuration,
  compositionItems,
} from '../../../packages/domain/src/editor.js';

type SceneHead = NonNullable<
  Awaited<ReturnType<NonNullable<StudioBrowserClient['studioEditorRead']>>>
>;
export type SceneCommandBatch = {
  expectedTimelineRevision: number;
  expectedHistoryCursorId: string | null;
  operations: EditorOperation[];
};
type Doc = TimelineDocumentV1;
type SceneAssembly = EditorLibraryView['scenes'][number]['assemblies'][number];
export type SceneBlock = SceneAssembly['blocks'][number];
export type SceneShot = EditorLibraryView['scenes'][number]['shots'][number];
export type ScenePin = SceneBlock['pin'];
export type SceneItem = { id: string; kind: 'block' | 'reservation'; start: bigint; end: bigint };
export type SceneSegmentRanges = Record<
  string,
  { inPTS: string; outPTS: string; timebase: { num: number; den: number } }
>;

export function finishedShot(shot: SceneShot) {
  const assembly = shot.assemblies.find((a) => a.assemblyId === shot.owner?.activeAssemblyId);
  return assembly &&
    !assembly.archived &&
    assembly.timelineId !== null &&
    assembly.timelineRevision !== null &&
    assembly.clips.length
    ? {
        assembly,
        pin: {
          assemblyId: assembly.assemblyId,
          assemblyRevision: assembly.revision,
          timelineId: assembly.timelineId,
          timelineRevision: assembly.timelineRevision,
        },
      }
    : null;
}
export type ShotStatusKind =
  'no_build' | 'draft_not_active' | 'ready' | 'in_scene' | 'newer_than_pin';
const shotStatusLabels: Record<ShotStatusKind, string> = {
  no_build: 'Chưa chọn footage',
  draft_not_active: 'Có bản dựng, chưa hoàn tất Shot',
  ready: 'Sẵn sàng thêm vào Cảnh',
  in_scene: 'Đã có trong Cảnh',
  newer_than_pin: 'Có bản Shot mới hơn bản Cảnh đang dùng',
};
/** Library observation only: editing, promotion and Scene pinning remain separate user actions. */
export function shotStatus(shot: SceneShot, blocks: readonly SceneBlock[] = []) {
  const active = finishedShot(shot);
  const usable = shot.assemblies.filter(
    (a) =>
      !a.archived && a.timelineId !== null && a.timelineRevision !== null && a.clips.length > 0,
  );
  // Library assemblies are ordinal ordered; compare explicitly so reordered input remains safe.
  const draft = usable.reduce<SceneShot['assemblies'][number] | null>(
    (latest, a) => (!latest || a.ordinal > latest.ordinal ? a : latest),
    null,
  );
  const pins = blocks.filter(
    (b) =>
      b.shotKey === shot.key ||
      (b.shotKey === null && shot.assemblies.some((a) => a.assemblyId === b.pin.assemblyId)),
  );
  const kind: ShotStatusKind = !active
    ? draft
      ? 'draft_not_active'
      : 'no_build'
    : !pins.length
      ? 'ready'
      : pins.some(
            (b) =>
              b.pin.assemblyId !== active.assembly.assemblyId ||
              b.pin.assemblyRevision < active.pin.assemblyRevision ||
              b.pin.timelineRevision < active.pin.timelineRevision,
          )
        ? 'newer_than_pin'
        : 'in_scene';
  return { kind, label: shotStatusLabels[kind], active, draft, pins };
}
export function sceneItems(assembly: SceneAssembly): SceneItem[] {
  return [
    ...assembly.blocks.map((b): SceneItem => ({
      id: b.groupId,
      kind: 'block',
      start: editorTime(b.startFrame),
      end: editorTime(b.endFrame),
    })),
    ...assembly.reservations.map((m): SceneItem => ({
      id: m.markerId,
      kind: 'reservation',
      start: editorTime(m.frame),
      end: editorTime(m.endFrame),
    })),
  ].sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : a.id.localeCompare(b.id)));
}
export function sceneContext(head: SceneHead, library: EditorLibraryView) {
  const document = head.data.document as Doc;
  const assembly = library.scenes
    .flatMap((s) => s.assemblies)
    .find((a) => a.timelineId === head.id);
  if (!assembly) throw new Error('Không tìm thấy bản dựng cảnh trong library đã đọc');
  return { head, library, document, assembly, items: sceneItems(assembly) };
}
type Context = ReturnType<typeof sceneContext>;
const batch = (ctx: Context, operations: EditorOperation[]): SceneCommandBatch => {
  if (!operations.length) throw new Error('Không có thay đổi');
  return {
    expectedTimelineRevision: ctx.head.revision,
    expectedHistoryCursorId: ctx.head.data.history_cursor_id as string | null,
    operations,
  };
};
function blockOf(ctx: Context, id: string) {
  const b = ctx.assembly.blocks.find((b) => b.groupId === id);
  if (!b) throw new Error('Không tìm thấy khối cảnh');
  return b;
}
function ownItems(ctx: Context, id: string, document = ctx.document) {
  const group = document.compositionGroups.find((g) => g.id === id);
  if (!group) throw new Error('Không tìm thấy composition group');
  const items = compositionItems(document, group);
  const clips = new Set((items.clips as Doc['clips']).map((c) => c.id));
  const nested = new Set((group.mapping.groups ?? []).map(([, id]) => id));
  return {
    clips: document.clips.filter(
      (c) =>
        !c.archived &&
        (clips.has(c.id) || (c.compositionGroupId !== null && nested.has(c.compositionGroupId))),
    ),
    markers: (items.markers as Doc['markers']).filter((m) => !m.archived),
  };
}
function movement(
  moves: Array<{ clipId: string; trackId: string; startFrame: string }>,
): EditorOperation[] {
  return moves.length
    ? [
        {
          kind: 'move',
          moves,
          linkedClipIds: moves.map((m) => m.clipId),
          rippleTrackIds: [],
          rippleFromFrame: '0',
          rippleDeltaFrames: '0',
        },
      ]
    : [];
}
function markerMove(m: Doc['markers'][number], delta: bigint): EditorOperation {
  return {
    kind: 'updateMarker',
    expectedItemRevision: m.revision,
    marker: {
      ...m,
      revision: m.revision + 1,
      frame: (editorTime(m.frame) + delta).toString(),
      endFrame: m.endFrame === null ? null : (editorTime(m.endFrame) + delta).toString(),
    },
  };
}
function shifted(ctx: Context, changes: Array<{ item: SceneItem; delta: bigint }>) {
  const clips = new Map<string, { clipId: string; trackId: string; startFrame: string }>();
  const markers = new Map<string, EditorOperation>();
  for (const { item, delta } of changes) {
    if (delta === 0n) continue;
    const own =
      item.kind === 'block'
        ? ownItems(ctx, item.id)
        : {
            clips: [],
            markers: ctx.document.markers.filter((m) => m.id === item.id && !m.archived),
          };
    for (const c of own.clips)
      clips.set(c.id, {
        clipId: c.id,
        trackId: c.trackId,
        startFrame: (editorTime(c.startFrame) + delta).toString(),
      });
    for (const m of own.markers) markers.set(m.id, markerMove(m, delta));
  }
  return { moves: [...clips.values()], markers: [...markers.values()] };
}
function later(ctx: Context, position: bigint, delta: bigint, excluded?: string) {
  const s = shifted(
    ctx,
    ctx.items
      .filter((i) => i.id !== excluded && i.start >= position)
      .map((item) => ({ item, delta })),
  );
  return [...movement(s.moves), ...s.markers];
}
function at(ctx: Context, index: number) {
  if (!Number.isInteger(index) || index < 0 || index > ctx.items.length)
    throw new RangeError('Vị trí không hợp lệ');
  return ctx.items[index]?.start ?? ctx.items.at(-1)?.end ?? 0n;
}
function insertion(ctx: Context, pin: ScenePin, child: Doc, frame: bigint): EditorOperation {
  return {
    kind: 'insertAssemblyRevision',
    child: { ...pin },
    destinationFrame: frame.toString(),
    targetTracks: [...child.tracks]
      .sort((a, b) => a.order - b.order)
      .map((t, i) => ({ childTrackId: t.id, order: nextTrackOrder(ctx.document) + i })),
  };
}
function shotChild(shot: SceneShot) {
  const child = finishedShot(shot);
  if (!child) throw new Error('Shot chưa có bản dựng hoàn tất');
  return child;
}
function reservation(ctx: Context, id: string) {
  const m = ctx.document.markers.find((m) => m.id === id && !m.archived && m.reservesTime);
  if (m?.endFrame == null || !ctx.assembly.reservations.some((r) => r.markerId === id))
    throw new Error('Không tìm thấy giữ chỗ của cảnh');
  return { ...m, endFrame: m.endFrame };
}
function positiveFrames(frames: string) {
  const n = editorTime(frames);
  if (n < 1n) throw new RangeError('Giữ chỗ cần ít nhất một frame');
  return n;
}
export function reorderSceneBlock(ctx: Context, id: string, toIndex: number) {
  blockOf(ctx, id);
  if (!Number.isInteger(toIndex) || toIndex < 0 || toIndex >= ctx.items.length)
    throw new RangeError('Vị trí không hợp lệ');
  const items = [...ctx.items],
    from = items.findIndex((i) => i.id === id),
    [dragged] = items.splice(from, 1);
  if (!dragged) throw new Error('Không tìm thấy khối');
  items.splice(toIndex, 0, dragged);
  let cursor = 0n;
  const changes = items.map((item) => {
    const delta = cursor - item.start;
    cursor += item.end - item.start;
    return { item, delta };
  });
  const s = shifted(ctx, changes);
  return batch(ctx, [...movement(s.moves), ...s.markers]);
}
export function insertSceneShot(ctx: Context, shot: SceneShot, index: number, child: Doc) {
  const { pin } = shotChild(shot),
    frame = at(ctx, index);
  return batch(ctx, [
    ...later(ctx, frame, timelineExtent(child)),
    insertion(ctx, pin, child, frame),
  ]);
}
function archiveOwnReservations(ctx: Context, id: string): EditorOperation[] {
  return ownItems(ctx, id)
    .markers.filter((m) => m.reservesTime)
    .map((m) => ({
      kind: 'archiveMarker',
      markerId: m.id,
      expectedItemRevision: m.revision,
    }));
}
export function removeSceneBlock(ctx: Context, id: string) {
  const b = blockOf(ctx, id),
    ids = ownItems(ctx, id).clips.map((c) => c.id);
  return batch(ctx, [
    ...archiveOwnReservations(ctx, id),
    { kind: 'delete', clipIds: ids, linkedClipIds: ids },
    ...later(ctx, editorTime(b.endFrame), editorTime(b.startFrame) - editorTime(b.endFrame), id),
  ]);
}
export function addScenePlaceholder(
  ctx: Context,
  shot: SceneShot,
  index: number,
  frames: string,
  markerId: string,
) {
  const length = positiveFrames(frames),
    frame = at(ctx, index);
  return batch(ctx, [
    ...later(ctx, frame, length),
    {
      kind: 'addMarker',
      marker: {
        id: markerId,
        revision: 1,
        archived: false,
        frame: frame.toString(),
        endFrame: (frame + length).toString(),
        reservesTime: true,
        category: 'edit',
        label: `Giữ chỗ · Shot ${String(shot.shotOrder ?? 1)}`,
      },
    },
  ]);
}
export function resizeScenePlaceholder(ctx: Context, id: string, frames: string) {
  const m = reservation(ctx, id),
    length = positiveFrames(frames),
    delta = length - (editorTime(m.endFrame) - editorTime(m.frame));
  return batch(ctx, [
    {
      kind: 'updateMarker',
      expectedItemRevision: m.revision,
      marker: {
        ...m,
        revision: m.revision + 1,
        endFrame: (editorTime(m.frame) + length).toString(),
      },
    },
    ...later(ctx, editorTime(m.endFrame), delta, id),
  ]);
}
export function removeScenePlaceholder(ctx: Context, id: string) {
  const m = reservation(ctx, id);
  return batch(ctx, [
    { kind: 'archiveMarker', markerId: id, expectedItemRevision: m.revision },
    ...later(ctx, editorTime(m.endFrame), editorTime(m.frame) - editorTime(m.endFrame), id),
  ]);
}
export function replaceScenePlaceholder(ctx: Context, id: string, shot: SceneShot, child: Doc) {
  const m = reservation(ctx, id),
    { pin } = shotChild(shot),
    frame = editorTime(m.frame),
    delta = timelineExtent(child) - (editorTime(m.endFrame) - frame);
  return batch(ctx, [
    { kind: 'archiveMarker', markerId: id, expectedItemRevision: m.revision },
    ...later(ctx, editorTime(m.endFrame), delta, id),
    insertion(ctx, pin, child, frame),
  ]);
}
export function replaceSceneBlock(ctx: Context, id: string, pin: ScenePin, child: Doc) {
  const b = blockOf(ctx, id),
    shot = ctx.library.scenes
      .flatMap((s) => s.shots)
      .find((s) => s.assemblies.some((a) => a.assemblyId === b.pin.assemblyId));
  if (!shot?.assemblies.some((a) => a.assemblyId === pin.assemblyId && !a.archived))
    throw new Error('Chỉ đổi bản dựng của cùng shot');
  const ids = ownItems(ctx, id).clips.map((c) => c.id),
    frame = editorTime(b.startFrame),
    delta = timelineExtent(child) - (editorTime(b.endFrame) - frame);
  const remove: EditorOperation = { kind: 'delete', clipIds: ids, linkedClipIds: ids };
  const insert = insertion(ctx, pin, child, frame);
  const shifts = later(ctx, editorTime(b.endFrame), delta, id);
  // ENGINE-A: removal cleans retired buses/mappings before compose validates the insert.
  return batch(ctx, [...archiveOwnReservations(ctx, id), remove, ...shifts, insert]);
}
export function closeSceneGap(ctx: Context, startFrame: string, endFrame: string) {
  const start = editorTime(startFrame),
    end = editorTime(endFrame);
  if (end <= start || ctx.items.some((i) => i.start < end && i.end > start))
    throw new RangeError('Không phải khoảng trống');
  return batch(ctx, later(ctx, end, start - end));
}
export function sceneTrimEdge(ctx: Context, id: string, edge: 'in' | 'out') {
  const b = blockOf(ctx, id),
    own = ownItems(ctx, id),
    candidates = own.clips.filter(
      (c) =>
        c.lanes.includes('video') &&
        (edge === 'in'
          ? c.startFrame === b.startFrame
          : editorTime(c.startFrame) + editorTime(c.durationFrames) === editorTime(b.endFrame)),
    );
  return candidates.length === 1 ? candidates[0] : undefined;
}
export function sceneTrimLimits(
  ctx: Context,
  id: string,
  edge: 'in' | 'out',
  segments: SceneSegmentRanges,
) {
  const target = sceneTrimEdge(ctx, id, edge);
  if (!target) return null;
  const group = ctx.document.linkedGroups.find((g) => g.id === target.linkedGroupId),
    clips = ctx.document.clips.filter(
      (c) => !c.archived && (c.id === target.id || group?.clipIds.includes(c.id)),
    );
  let min: bigint | undefined, max: bigint | undefined;
  for (const c of clips) {
    const s = segments[`${c.segmentId}:${String(c.segmentRevision)}`];
    if (!s) return null;
    const floorFrames = (ticks: bigint) =>
      (ticks * BigInt(s.timebase.num) * BigInt(ctx.document.output.fps.num)) /
      (BigInt(s.timebase.den) * BigInt(ctx.document.output.fps.den));
    const lo =
      edge === 'in'
        ? -floorFrames(editorTime(c.sourceInPTS) - editorTime(s.inPTS))
        : 1n - editorTime(c.durationFrames);
    const hi =
      edge === 'in'
        ? editorTime(c.durationFrames) - 1n
        : floorFrames(editorTime(s.outPTS) - editorTime(c.sourceOutPTS));
    min = min === undefined || lo > min ? lo : min;
    max = max === undefined || hi < max ? hi : max;
  }
  return min === undefined || max === undefined ? null : { min, max };
}
export function trimSceneEdge(
  ctx: Context,
  id: string,
  edge: 'in' | 'out',
  deltaFrames: bigint,
  segments: SceneSegmentRanges,
) {
  const b = blockOf(ctx, id),
    target = sceneTrimEdge(ctx, id, edge),
    limits = sceneTrimLimits(ctx, id, edge, segments);
  if (!target || !limits) throw new Error('Mép khối không phải một clip hình');
  if (deltaFrames < limits.min || deltaFrames > limits.max)
    throw new RangeError('Mép cắt vượt nguồn hoặc còn dưới một frame');
  const targetRange = segments[`${target.segmentId}:${String(target.segmentRevision)}`];
  if (!targetRange) throw new Error('Chưa đọc phiên bản đoạn được ghim');
  const outputTimebase = { num: ctx.document.output.fps.den, den: ctx.document.output.fps.num };
  const deltaTicks =
    BigInt(
      convertEditorTicks(
        (deltaFrames < 0n ? -deltaFrames : deltaFrames).toString(),
        outputTimebase,
        targetRange.timebase,
      ),
    ) * (deltaFrames < 0n ? -1n : 1n);
  const operation: EditorOperation = {
    kind: 'trim',
    clipId: target.id,
    edge,
    sourceInPTS: (editorTime(target.sourceInPTS) + (edge === 'in' ? deltaTicks : 0n)).toString(),
    sourceOutPTS: (editorTime(target.sourceOutPTS) + (edge === 'out' ? deltaTicks : 0n)).toString(),
    rippleTrackIds: [],
  };
  const after = structuredClone(ctx.document),
    linked = after.linkedGroups.find((g) => g.id === target.linkedGroupId);
  for (const c of after.clips.filter(
    (c) => !c.archived && (c.id === target.id || linked?.clipIds.includes(c.id)),
  )) {
    const s = segments[`${c.segmentId}:${String(c.segmentRevision)}`];
    if (!s) throw new Error('Chưa đọc phiên bản đoạn được ghim');
    const change =
      BigInt(
        convertEditorTicks(
          (deltaTicks < 0n ? -deltaTicks : deltaTicks).toString(),
          targetRange.timebase,
          s.timebase,
        ),
      ) * (deltaTicks < 0n ? -1n : 1n);
    const oldEnd = editorTime(c.startFrame) + editorTime(c.durationFrames);
    if (edge === 'in') c.sourceInPTS = (editorTime(c.sourceInPTS) + change).toString();
    else c.sourceOutPTS = (editorTime(c.sourceOutPTS) + change).toString();
    c.durationFrames = editorDuration(c, s.timebase, after.output.fps);
    if (edge === 'in') c.startFrame = (oldEnd - editorTime(c.durationFrames)).toString();
  }
  const own = ownItems(ctx, id, after),
    starts = [
      ...own.clips.map((c) => editorTime(c.startFrame)),
      ...own.markers.filter((m) => m.reservesTime).map((m) => editorTime(m.frame)),
    ];
  const first = starts.reduce((a, b) => (a < b ? a : b)),
    ownDelta = edge === 'in' ? editorTime(b.startFrame) - first : 0n;
  const ownMoves =
    edge === 'in'
      ? own.clips.map((c) => ({
          clipId: c.id,
          trackId: c.trackId,
          startFrame: (editorTime(c.startFrame) + ownDelta).toString(),
        }))
      : [];
  for (const c of own.clips) c.startFrame = (editorTime(c.startFrame) + ownDelta).toString();
  const newEnd = timelineExtent({ ...after, clips: own.clips, markers: own.markers });
  const shiftedLater = shifted(
    ctx,
    ctx.items
      .filter((i) => i.id !== id && i.start >= editorTime(b.endFrame))
      .map((item) => ({ item, delta: newEnd - editorTime(b.endFrame) })),
  );
  return batch(ctx, [
    operation,
    ...movement([...ownMoves, ...shiftedLater.moves]),
    ...shiftedLater.markers,
  ]);
}

/** Explicit same-assembly update. The real engine owns conflict detection and F2 ripple. */
export function updateSceneBlock(
  head: SceneHead,
  library: EditorLibraryView,
  groupId: string,
): SceneCommandBatch {
  const document = head.data.document as TimelineDocumentV1;
  const scene = library.scenes.flatMap((s) => s.assemblies).find((a) => a.timelineId === head.id);
  const block = scene?.blocks.find((b) => b.groupId === groupId);
  const group = document.compositionGroups.find((g) => g.id === groupId);
  if (!block || !group) throw new Error('Không tìm thấy khối cảnh trong head đã đọc');
  const child = library.scenes
    .flatMap((s) => s.shots)
    .flatMap((s) => s.assemblies)
    .find((a) => a.assemblyId === block.pin.assemblyId);
  if (!child || child.archived || child.timelineId === null || child.timelineRevision === null)
    throw new Error('Bản dựng được ghim không có head để cập nhật');
  const groups = new Set([group.id, ...(group.mapping.groups ?? []).map(([, id]) => id)]);
  const clipIds = new Set(group.mapping.clips.map(([, id]) => id));
  const trackIds = new Set(group.mapping.tracks.map(([, id]) => id));
  const own = document.clips.filter(
    (c) =>
      !c.archived &&
      (clipIds.has(c.id) ||
        trackIds.has(c.trackId) ||
        (c.compositionGroupId !== null && groups.has(c.compositionGroupId))),
  );
  const ownIds = new Set(own.map((c) => c.id));
  const later = document.clips.filter(
    (c) => !c.archived && !ownIds.has(c.id) && BigInt(c.startFrame) >= BigInt(block.endFrame),
  );
  return {
    expectedTimelineRevision: head.revision,
    expectedHistoryCursorId: head.data.history_cursor_id as string | null,
    operations: [
      {
        kind: 'updateFromShot',
        compositionGroupId: groupId,
        oldChild: { ...block.pin },
        newChild: {
          assemblyId: child.assemblyId,
          assemblyRevision: child.revision,
          timelineId: child.timelineId,
          timelineRevision: child.timelineRevision,
        },
        ripple: {
          rippleTrackIds: [
            ...new Set([
              ...document.tracks.filter((t) => !t.archived && trackIds.has(t.id)).map((t) => t.id),
              ...later.map((c) => c.trackId),
            ]),
          ],
          linkedClipIds: [...own, ...later].map((c) => c.id),
          reservedMarkerIds: (scene?.reservations ?? [])
            .filter((m) => BigInt(m.frame) >= BigInt(block.endFrame))
            .map((m) => m.markerId),
        },
      },
    ],
  };
}

export type SceneView = EditorLibraryView['scenes'][number];
export function sceneCreationState(scene: SceneView) {
  const active = scene.assemblies.find((a) => a.assemblyId === scene.owner?.activeAssemblyId);
  const candidate =
    [...scene.assemblies]
      .filter((a) => !a.archived && !a.isActive)
      .sort((a, b) => b.ordinal - a.ordinal)[0] ?? null;
  const kind = active
    ? 'done'
    : !scene.owner
      ? 'noOwner'
      : !candidate
        ? 'noAssembly'
        : candidate.timelineId === null
          ? 'noTimeline'
          : candidate.blocks.length || candidate.reservations.length
            ? 'filled'
            : 'empty';
  return {
    kind,
    candidate,
    active: active ?? null,
    step: ({ noOwner: 1, noAssembly: 2, noTimeline: 3, empty: 4, filled: 5, done: 5 } as const)[
      kind
    ],
  };
}
/** Shared deterministic candidate identity: two tabs cannot create two initialization candidates. */
export async function sceneInitializationIds(ownerId: string, ordinal: number) {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(`${ownerId}:${String(ordinal)}`),
  );
  const key = Array.from(new Uint8Array(digest), (n) => n.toString(16).padStart(2, '0')).join('');
  return { assemblyId: `scene_assembly_${key}`, timelineId: `scene_timeline_${key}` };
}
export function sceneBlockFlags(block: SceneBlock, library: EditorLibraryView) {
  const shot = library.scenes
    .flatMap((s) => s.shots)
    .find((s) => s.assemblies.some((a) => a.assemblyId === block.pin.assemblyId));
  const head = shot?.assemblies.find((a) => a.assemblyId === block.pin.assemblyId);
  return [
    ...(block.shotKey === null ? [{ kind: 'missing', text: 'Không tìm thấy shot' }] : []),
    ...(block.localEditIds.length ? [{ kind: 'edited', text: 'Đã chỉnh trong cảnh' }] : []),
    ...(head &&
    (head.revision > block.pin.assemblyRevision ||
      (head.timelineRevision ?? 0) > block.pin.timelineRevision)
      ? [
          {
            kind: 'newer',
            text: `Có bản mới (r${String(block.pin.timelineRevision)} → r${String(head.timelineRevision)})`,
          },
        ]
      : []),
    ...(shot?.owner?.activeAssemblyId !== block.pin.assemblyId && shot
      ? [{ kind: 'otherActive', text: 'Shot đang dùng bản dựng khác' }]
      : []),
    ...(block.pinnedAssemblyArchived ? [{ kind: 'archived', text: 'Bản dựng đã lưu trữ' }] : []),
  ];
}
export function sceneLane(assembly: SceneAssembly) {
  const result: Array<SceneItem | { id: string; kind: 'gap'; start: bigint; end: bigint }> = [];
  let cursor = 0n;
  for (const item of sceneItems(assembly)) {
    if (item.start > cursor)
      result.push({
        id: `gap_${String(cursor)}_${String(item.start)}`,
        kind: 'gap',
        start: cursor,
        end: item.start,
      });
    result.push(item);
    cursor = item.end > cursor ? item.end : cursor;
  }
  return result;
}
export type SceneChoice = {
  key: string;
  kind: 'shot' | 'skip' | 'placeholder';
  frames: string;
  confirmed: boolean;
  markerId: string;
};
export function sceneDialogDefaults(
  scene: SceneView,
  fps: { num: number; den: number },
): SceneChoice[] {
  return scene.shots
    .filter((s) => !s.archived)
    .map((shot) => ({
      key: shot.key,
      kind: finishedShot(shot) ? 'shot' : 'skip',
      frames: String(Math.max(1, Math.ceil(((shot.targetSeconds ?? 3) * fps.num) / fps.den))),
      confirmed: shot.targetSeconds !== null,
      markerId: '',
    }));
}
export function sceneContentBatch(
  ctx: Context,
  scene: SceneView,
  choices: SceneChoice[],
  children: Record<string, Doc>,
) {
  if (ctx.assembly.blocks.length || ctx.assembly.reservations.length)
    throw new Error('Cảnh đã có nội dung; đọc lại trước khi tạo');
  let cursor = 0n,
    order = nextTrackOrder(ctx.document);
  const operations: EditorOperation[] = [];
  for (const shot of scene.shots) {
    const choice = choices.find((c) => c.key === shot.key);
    if (!choice || choice.kind === 'skip') continue;
    if (choice.kind === 'shot') {
      const { pin } = shotChild(shot),
        child = children[pin.timelineId];
      if (!child) throw new Error('Chưa đọc bản dựng shot được chọn');
      operations.push({
        kind: 'insertAssemblyRevision',
        child: pin,
        destinationFrame: cursor.toString(),
        targetTracks: [...child.tracks]
          .sort((a, b) => a.order - b.order)
          .map((t, i) => ({ childTrackId: t.id, order: order + i })),
      });
      order += child.tracks.length;
      cursor += timelineExtent(child);
    } else {
      if (!choice.confirmed || !choice.markerId) throw new Error('Xác nhận độ dài giữ chỗ');
      const frames = positiveFrames(choice.frames);
      operations.push({
        kind: 'addMarker',
        marker: {
          id: choice.markerId,
          revision: 1,
          archived: false,
          reservesTime: true,
          category: 'edit',
          label: `Giữ chỗ · Shot ${String(shot.shotOrder ?? 1)}`,
          frame: cursor.toString(),
          endFrame: (cursor + frames).toString(),
        },
      });
      cursor += frames;
    }
  }
  return batch(ctx, operations);
}
export type ScenePinnedRange = SceneSegmentRanges[string] & { assetId: string };
export type ScenePreviewItem = {
  assetId: string | null;
  start: number;
  end: number;
  fps: number;
  label?: string;
  blockId?: string;
  clipId?: string;
};
export function scenePreviewItems(
  document: Doc,
  assembly: SceneAssembly,
  ranges: Record<string, ScenePinnedRange>,
) {
  const fps = document.output.fps.num / document.output.fps.den;
  const rows = document.clips
    .filter((c) => !c.archived && c.lanes.includes('video'))
    .map((c) => {
      const range = ranges[`${c.segmentId}:${String(c.segmentRevision)}`];
      const block = assembly.blocks.find((b) => {
        const g = document.compositionGroups.find((g) => g.id === b.groupId);
        return (
          (g?.mapping.clips.some(([, id]) => id === c.id) ?? false) ||
          (g?.mapping.tracks.some(([, id]) => id === c.trackId) ?? false)
        );
      });
      const item: ScenePreviewItem = range
        ? {
            assetId: range.assetId,
            start: (Number(c.sourceInPTS) * range.timebase.num) / range.timebase.den,
            end: (Number(c.sourceOutPTS) * range.timebase.num) / range.timebase.den,
            fps,
            clipId: c.id,
            ...(block ? { blockId: block.groupId } : {}),
          }
        : {
            assetId: null,
            start: 0,
            end: Number(c.durationFrames) / fps,
            fps,
            label: 'Không tải được nguồn · Không phải footage',
            clipId: c.id,
            ...(block ? { blockId: block.groupId } : {}),
          };
      return {
        start: editorTime(c.startFrame),
        end: editorTime(c.startFrame) + editorTime(c.durationFrames),
        item,
      };
    });
  for (const m of document.markers)
    if (!m.archived && m.reservesTime && m.endFrame !== null)
      rows.push({
        start: editorTime(m.frame),
        end: editorTime(m.endFrame),
        item: {
          assetId: null,
          start: 0,
          end: Number(editorTime(m.endFrame) - editorTime(m.frame)) / fps,
          fps,
          label: `${m.label} · Không phải footage`,
        },
      });
  rows.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
  const result: ScenePreviewItem[] = [];
  let cursor = 0n;
  for (const row of rows) {
    if (row.start > cursor)
      result.push({
        assetId: null,
        start: 0,
        end: Number(row.start - cursor) / fps,
        fps,
        label: 'Khoảng trống',
      });
    result.push(row.item);
    cursor = row.end;
  }
  const extent = timelineExtent(document);
  if (cursor < extent)
    result.push({
      assetId: null,
      start: 0,
      end: Number(extent - cursor) / fps,
      fps,
      label: 'Khoảng trống',
    });
  return result;
}
