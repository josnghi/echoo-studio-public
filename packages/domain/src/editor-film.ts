import { VIDEO_TRANSITION_PREVIEW_DISCLOSURE } from './editor-video-transitions';
import { filmJoinId } from './audio-finishing';
import { cleanupAudioReferences } from './editor-audio-cleanup';
import {
  EditorError,
  filmDocumentV1Schema,
  type FilmDocumentV1,
  type EditorAssemblyPin,
  type TimelineDocumentV1,
  type FilmSpan,
  type FilmPreviewItem,
  type FilmView,
  type EditorOperation,
} from '../../contracts/src/studio-editor';
import { canonicalEditorJson } from './editor-canonical';
import { checkedEditorTime, editorTime, timelineExtent } from './editor';
import { simulateEditorCommands, validateEditorCoreDocument } from './editor-commands';

export type FilmSceneResolver = (pin: EditorAssemblyPin) => TimelineDocumentV1;
const ticks = (v: bigint) => checkedEditorTime(v).toString();
export const filmPinKey = (pin: EditorAssemblyPin) =>
  JSON.stringify([pin.assemblyId, pin.assemblyRevision, pin.timelineId, pin.timelineRevision]);
export function filmAudioDocument(d: FilmDocumentV1): TimelineDocumentV1 {
  return {
    schemaVersion: 1,
    output: d.output,
    tracks: d.tracks,
    clips: d.clips,
    linkedGroups: d.linkedGroups,
    markers: [],
    ducking: d.ducking.map(({ sceneDialogueRefIds, ...route }) => ({
      ...route,
      enabled: route.enabled && (route.dialogueSources.length > 0 || !sceneDialogueRefIds?.length),
    })),
    transitions: [],
    compositionGroups: [],
  };
}
type LaneItem = {
  id: string;
  kind: 'scene' | 'placeholder';
  start: bigint;
  end: bigint;
  pin?: EditorAssemblyPin;
};
function laneItems(d: FilmDocumentV1, resolve: FilmSceneResolver): LaneItem[] {
  return [
    ...d.refs.map((r): LaneItem => ({
      id: r.refId,
      kind: 'scene',
      start: editorTime(r.startFrame),
      end: editorTime(r.startFrame) + timelineExtent(resolve(r.pin)),
      pin: r.pin,
    })),
    ...d.markers
      .filter((m) => !m.archived && m.reservesTime)
      .map((m): LaneItem => ({
        id: m.id,
        kind: 'placeholder',
        start: editorTime(m.frame),
        end: editorTime(m.endFrame ?? m.frame),
      })),
  ].sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : a.id.localeCompare(b.id)));
}
export function filmExtent(d: FilmDocumentV1, resolve: FilmSceneResolver): bigint {
  return [
    ...laneItems(d, resolve).map((i) => i.end),
    ...d.clips
      .filter((c) => !c.archived)
      .map((c) => editorTime(c.startFrame) + editorTime(c.durationFrames)),
  ].reduce((a, b) => (a > b ? a : b), 0n);
}
export function filmProfileMismatches(
  a: TimelineDocumentV1['output'],
  b: TimelineDocumentV1['output'],
): string[] {
  return [
    ...(['width', 'height', 'sampleRate', 'quantization'] as const).filter((k) => a[k] !== b[k]),
    ...(BigInt(a.fps.num) * BigInt(b.fps.den) !== BigInt(b.fps.num) * BigInt(a.fps.den)
      ? ['fps']
      : []),
    ...((a.fitPolicy ?? 'contain') !== (b.fitPolicy ?? 'contain') ? ['fitPolicy'] : []),
  ];
}
export function validateFilmDocument(raw: unknown, resolve: FilmSceneResolver): FilmDocumentV1 {
  const parsed = filmDocumentV1Schema.safeParse(raw);
  if (!parsed.success)
    throw new EditorError(
      parsed.error.issues.some((i) => i.code === 'too_big')
        ? 'EDITOR_DOCUMENT_LIMIT'
        : 'EDITOR_DOCUMENT_INVALID',
    );
  const d = parsed.data;
  if (new TextEncoder().encode(canonicalEditorJson(d)).byteLength > 1_048_576)
    throw new EditorError('EDITOR_DOCUMENT_LIMIT');
  if (
    d.tracks.some((t) => t.kind !== 'audio' || t.compositionGroupId !== null) ||
    d.clips.some((c) => c.lanes.some((l) => l !== 'audio') || c.compositionGroupId !== null)
  )
    throw new EditorError('EDITOR_FEATURE_UNSUPPORTED');
  if (
    d.output.fps.num % d.output.fps.den !== 0 ||
    ![24, 25, 30, 50, 60].includes(d.output.fps.num / d.output.fps.den) ||
    d.output.sampleRate !== 48000
  )
    throw new EditorError('EDITOR_PROFILE_CONFLICT', ['fps', 'sampleRate']);
  const ids = [...d.refs.map((r) => r.refId), ...d.markers.map((m) => m.id)];
  if (new Set(ids).size !== ids.length) throw new EditorError('EDITOR_DOCUMENT_INVALID');
  let previous = -1n;
  for (const r of d.refs) {
    const start = editorTime(r.startFrame);
    if (start < previous) throw new EditorError('EDITOR_ORDER_INVALID', [r.refId]);
    previous = start;
    const fields = filmProfileMismatches(d.output, resolve(r.pin).output);
    if (fields.length) throw new EditorError('EDITOR_PROFILE_CONFLICT', fields);
  }
  const lane = laneItems(d, resolve);
  for (let i = 0; i < lane.length; i++) {
    const item = lane[i];
    if (!item) throw new EditorError('EDITOR_DOCUMENT_INVALID');
    ticks(item.end);
    if (item.end <= item.start) throw new EditorError('EDITOR_RANGE_INVALID', [item.id]);
    const previousItem = lane[i - 1];
    if (previousItem && item.start < previousItem.end)
      throw new EditorError('EDITOR_OVERLAP', [previousItem.id, item.id]);
  }
  const extent = filmExtent(d, resolve);
  for (const m of d.markers) {
    if (
      m.reservesTime &&
      (m.category !== 'edit' ||
        m.endFrame === null ||
        editorTime(m.endFrame) <= editorTime(m.frame))
    )
      throw new EditorError('EDITOR_DOCUMENT_INVALID', [m.id]);
    if (
      !m.archived &&
      (editorTime(m.frame) > extent ||
        (m.endFrame !== null &&
          (editorTime(m.endFrame) <= editorTime(m.frame) || editorTime(m.endFrame) > extent)))
    )
      throw new EditorError('EDITOR_RANGE_INVALID', [m.id]);
  }
  for (const route of d.ducking) {
    const refs = route.sceneDialogueRefIds ?? [];
    if (
      new Set(refs).size !== refs.length ||
      refs.some((id) => !d.refs.some((ref) => ref.refId === id))
    )
      throw new EditorError('EDITOR_MIX_INVALID', [route.id]);
  }
  if (d.audioFinishing) {
    const { joins, soloTrackIds } = d.audioFinishing;
    const refIds = new Set(d.refs.map((ref) => ref.refId));
    const trackIds = new Set(d.tracks.filter((track) => !track.archived).map((track) => track.id));
    if (
      new Set(joins.map((join) => filmJoinId(join.fromRefId, join.toRefId))).size !==
        joins.length ||
      joins.some(
        (join) =>
          join.fromRefId === join.toRefId ||
          !refIds.has(join.fromRefId) ||
          !refIds.has(join.toRefId),
      ) ||
      new Set(soloTrackIds).size !== soloTrackIds.length ||
      soloTrackIds.some((id) => !trackIds.has(id))
    )
      throw new EditorError('EDITOR_DOCUMENT_INVALID');
  }
  validateEditorCoreDocument(filmAudioDocument(d));
  return d;
}
/** Shared Film clock. Scene clips are never flattened into this document. */
export function filmSpans(d: FilmDocumentV1, resolve: FilmSceneResolver): FilmSpan[] {
  const result: FilmSpan[] = [];
  let at = 0n;
  for (const item of laneItems(d, resolve)) {
    if (item.start > at)
      result.push({
        kind: 'gap',
        id: `gap_${ticks(at)}`,
        startFrame: ticks(at),
        endFrame: ticks(item.start),
      });
    result.push({
      kind: item.kind,
      id: item.id,
      startFrame: ticks(item.start),
      endFrame: ticks(item.end),
      ...(item.pin ? { pin: item.pin } : {}),
    });
    at = item.end;
  }
  const extent = filmExtent(d, resolve);
  if (at < extent)
    result.push({
      kind: 'gap',
      id: `gap_${ticks(at)}`,
      startFrame: ticks(at),
      endFrame: ticks(extent),
    });
  return result;
}
/** The highest enabled video track supplies each interval on the Scene clock. */
export function* filmPictureWindows(scene: TimelineDocumentV1, length: bigint) {
  const tracks = new Map(scene.tracks.map((t) => [t.id, t]));
  const clips = scene.clips
    .filter(
      (c) =>
        !c.archived &&
        c.enabled &&
        c.lanes.includes('video') &&
        tracks.get(c.trackId)?.enabled &&
        !tracks.get(c.trackId)?.archived,
    )
    .sort((a, b) => Number(editorTime(a.startFrame) - editorTime(b.startFrame)));
  const boundaries = [
    ...new Set([
      0n,
      length,
      ...clips.flatMap((c) => [
        editorTime(c.startFrame),
        editorTime(c.startFrame) + editorTime(c.durationFrames),
      ]),
    ]),
  ].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  for (let i = 1; i < boundaries.length; i++) {
    const start = boundaries[i - 1],
      end = boundaries[i];
    if (start === undefined || end === undefined || end <= start) continue;
    // The highest enabled video bus supplies the picture; the Film clock still tiles exactly
    // when an existing Scene contains overlapping video buses. DSP remains a preview difference.
    const c = clips
      .filter(
        (c) =>
          editorTime(c.startFrame) <= start &&
          editorTime(c.startFrame) + editorTime(c.durationFrames) >= end,
      )
      .sort((a, b) => (tracks.get(b.trackId)?.order ?? 0) - (tracks.get(a.trackId)?.order ?? 0))[0];
    yield { start, end, clip: c };
  }
}

export function filmPreviewItems(
  d: FilmDocumentV1,
  resolve: FilmSceneResolver,
  asset: (
    pin: EditorAssemblyPin,
    clip: TimelineDocumentV1['clips'][number],
  ) => { assetId: string | null; startSeconds: number },
): FilmPreviewItem[] {
  const fps = d.output.fps.num / d.output.fps.den;
  const result: FilmPreviewItem[] = [];
  const slate = (frames: bigint, label: string, refId: string) => {
    if (frames > 0n)
      result.push({
        assetId: null,
        start: 0,
        end: Number(frames) / fps,
        fps,
        label,
        refId,
        clipId: null,
      });
  };
  for (const span of filmSpans(d, resolve)) {
    const length = editorTime(span.endFrame) - editorTime(span.startFrame);
    if (!span.pin) {
      slate(length, span.kind === 'placeholder' ? 'Vị trí giữ chỗ' : 'Khoảng trống', span.id);
      continue;
    }
    for (const { start, end, clip: c } of filmPictureWindows(resolve(span.pin), length)) {
      if (!c) {
        slate(end - start, 'Khoảng trống trong Cảnh', span.id);
        continue;
      }
      const source = asset(span.pin, c);
      const sourceStart = source.startSeconds + Number(start - editorTime(c.startFrame)) / fps;
      result.push({
        assetId: source.assetId,
        start: sourceStart,
        end: sourceStart + Number(end - start) / fps,
        fps,
        label: c.id,
        refId: span.id,
        clipId: c.id,
      });
    }
  }
  return result;
}
export function filmPreviewDifferences(
  d: FilmDocumentV1,
  resolve: FilmSceneResolver,
  sourceNames?: ReadonlyMap<string, string>,
): FilmView['previewDifferences'] {
  const out: FilmView['previewDifferences'] = [];
  const audio = d.clips.filter((c) => !c.archived);
  if (audio.length)
    out.push({
      kind: 'film_audio',
      ids: audio.map((c) => c.id),
      label: `Âm thanh Phim không phát: ${audio.map((c, i) => sourceNames?.get(c.id) ?? `${{ source: 'Âm thanh gốc', dialogue: 'Lời dẫn', music: 'Nhạc nền', sfx: 'Hiệu ứng' }[c.audioRole]} · đoạn ${String(i + 1)}`).join(', ')}`,
    });
  const examine = (
    doc: Pick<TimelineDocumentV1, 'tracks' | 'clips' | 'ducking'>,
    prefix: string,
  ) => {
    const items = [
      ...doc.tracks.filter((t) => !t.archived),
      ...doc.clips.filter((c) => !c.archived),
    ];
    for (const [kind, ids] of [
      ['gain_mute', items.filter((i) => i.gainDb !== 0 || i.muted || !i.enabled).map((i) => i.id)],
      [
        'fades',
        items
          .filter((i) =>
            [i.fades.in, i.fades.out, i.opacityFades.in, i.opacityFades.out].some(
              (v) => v !== null,
            ),
          )
          .map((i) => i.id),
      ],
      ['ducking', doc.ducking.filter((r) => r.enabled).map((r) => r.id)],
    ] as const)
      if (ids.length)
        out.push({
          kind,
          ids,
          label: `${prefix}: ${kind} chỉ nghe/xem ở bản kết xuất`,
          ...(kind === 'gain_mute' || kind === 'fades'
            ? {
                remainingWhenAudioActive: (() => {
                  const visual = items
                    .filter((item) =>
                      kind === 'fades'
                        ? !!item.opacityFades.in || !!item.opacityFades.out
                        : !item.enabled &&
                          ('lanes' in item ? item.lanes.includes('video') : item.kind === 'video'),
                    )
                    .map((item) => item.id);
                  return visual.length
                    ? {
                        ids: visual,
                        label: `${prefix}: ${kind === 'fades' ? 'Fade độ mờ' : 'Bật/tắt hình'} chỉ xem đầy đủ ở bản kết xuất`,
                      }
                    : null;
                })(),
              }
            : {}),
        });
  };
  examine(d, 'Phim');
  for (const r of d.refs) {
    const scene = resolve(r.pin),
      ids = scene.clips.filter((c) => !c.archived && !c.lanes.includes('video')).map((c) => c.id);
    if (ids.length)
      out.push({
        kind: 'scene_audio',
        ids,
        label: `${r.refId}: âm thanh riêng của Cảnh không phát: ${ids.join(', ')}`,
      });
    examine(scene, r.refId);
    const slates = scene.markers.filter((m) => !m.archived && m.reservesTime);
    if (slates.length)
      out.push({
        kind: 'placeholders',
        ids: slates.map((m) => m.id),
        label: `${r.refId}: vị trí giữ chỗ của Cảnh hiển thị bảng trống`,
      });
    if (scene.transitions.length)
      out.push({
        kind: 'crossfades',
        ids: scene.transitions.map((t) => t.id),
        label: scene.transitions.some((t) => t.kind === 'video')
          ? `${r.refId}: ${VIDEO_TRANSITION_PREVIEW_DISCLOSURE}${scene.transitions.some((t) => t.kind === 'audio_crossfade') ? ' · Crossfade âm thanh chỉ nghe đầy đủ ở bản kết xuất' : ''}`
          : `${r.refId}: chuyển tiếp chỉ ở bản kết xuất`,
        remainingWhenAudioActive: scene.transitions.some(
          (transition) => transition.kind !== 'audio_crossfade',
        )
          ? {
              ids: scene.transitions
                .filter((transition) => transition.kind !== 'audio_crossfade')
                .map((transition) => transition.id),
              label: `${r.refId}: ${VIDEO_TRANSITION_PREVIEW_DISCLOSURE}`,
            }
          : null,
      });
  }
  const markers = d.markers.filter((m) => !m.archived && m.reservesTime);
  if (markers.length)
    out.push({
      kind: 'placeholders',
      ids: markers.map((m) => m.id),
      label: 'Vị trí giữ chỗ hiển thị bảng trống',
    });
  if (d.refs.length || audio.length)
    out.push({ kind: 'limiter', ids: [], label: 'Limiter chỉ áp dụng ở bản kết xuất' });
  return out;
}
export function filmClipOverlaps(
  d: FilmDocumentV1,
  resolve: FilmSceneResolver,
): FilmView['overlapWarnings'] {
  const spans = filmSpans(d, resolve).filter((s) => s.kind === 'scene');
  return d.clips
    .filter((c) => !c.archived)
    .map((c) => ({
      clipId: c.id,
      refIds: spans
        .filter(
          (s) =>
            editorTime(s.startFrame) < editorTime(c.startFrame) + editorTime(c.durationFrames) &&
            editorTime(s.endFrame) > editorTime(c.startFrame),
        )
        .map((s) => s.id),
    }));
}
/** Scene-lane ripple never moves Film audio. All intermediate state is command-local. */
export function applyFilmOperations(
  before: FilmDocumentV1,
  operations: EditorOperation[],
  resolve: FilmSceneResolver,
  timebase: Parameters<typeof simulateEditorCommands>[2],
  allocate: Parameters<typeof simulateEditorCommands>[3],
): {
  document: FilmDocumentV1;
  allocated: ReturnType<typeof simulateEditorCommands>['allocated'];
  filmClipsMoved: [];
  overlapChanged: string[];
} {
  let d = structuredClone(before);
  const allocated: ReturnType<typeof simulateEditorCommands>['allocated'] = [];
  const shift = (at: bigint, delta: bigint) => {
    for (const r of d.refs)
      if (editorTime(r.startFrame) >= at) r.startFrame = ticks(editorTime(r.startFrame) + delta);
    for (const m of d.markers)
      if (!m.archived && m.reservesTime && editorTime(m.frame) >= at) {
        m.frame = ticks(editorTime(m.frame) + delta);
        if (m.endFrame === null) throw new EditorError('EDITOR_DOCUMENT_INVALID', [m.id]);
        m.endFrame = ticks(editorTime(m.endFrame) + delta);
      }
  };
  const insert = (refId: string, pin: EditorAssemblyPin, start: bigint) => {
    if (d.refs.some((r) => r.refId === refId))
      throw new EditorError('EDITOR_DOCUMENT_INVALID', [refId]);
    shift(start, timelineExtent(resolve(pin)));
    d.refs.push({ refId, pin, startFrame: ticks(start) });
  };
  for (const [index, op] of operations.entries()) {
    if (op.kind === 'setFilmAudioFinishing') d.audioFinishing = structuredClone(op.settings);
    else if (op.kind === 'insertSceneRef') insert(op.refId, op.pin, editorTime(op.startFrame));
    else if (
      op.kind === 'removeSceneRef' ||
      op.kind === 'moveSceneRef' ||
      op.kind === 'updateSceneRefPin' ||
      op.kind === 'replaceSceneRef'
    ) {
      const r = d.refs.find((r) => r.refId === op.refId);
      if (!r) throw new EditorError('EDITOR_NOT_FOUND', [op.refId]);
      const oldStart = editorTime(r.startFrame),
        oldLength = timelineExtent(resolve(r.pin));
      if (op.kind === 'updateSceneRefPin' || op.kind === 'replaceSceneRef') {
        if (op.kind === 'replaceSceneRef' && r.pin.assemblyId === op.newPin.assemblyId)
          throw new EditorError('EDITOR_COMPOSITION_CONFLICT', [r.refId]);
        if (filmPinKey(r.pin) !== filmPinKey(op.oldPin))
          throw new EditorError('EDITOR_COMPOSITION_CONFLICT', [r.refId]);
        if (
          op.kind === 'updateSceneRefPin' &&
          (r.pin.assemblyId !== op.newPin.assemblyId || r.pin.timelineId !== op.newPin.timelineId)
        )
          throw new EditorError('EDITOR_COMPOSITION_CONFLICT', [r.refId]);
        shift(oldStart + oldLength, timelineExtent(resolve(op.newPin)) - oldLength);
        r.pin = op.newPin;
      } else {
        d.refs = d.refs.filter((v) => v !== r);
        shift(oldStart + oldLength, -oldLength);
        if (op.kind === 'moveSceneRef') insert(r.refId, r.pin, editorTime(op.startFrame));
        else
          d.ducking = d.ducking.map((route) => {
            if (!route.sceneDialogueRefIds?.includes(r.refId)) return route;
            const sceneDialogueRefIds = route.sceneDialogueRefIds.filter((id) => id !== r.refId);
            return {
              ...route,
              sceneDialogueRefIds,
              enabled:
                route.enabled &&
                (route.dialogueSources.length > 0 || sceneDialogueRefIds.length > 0),
            };
          });
      }
    } else if (op.kind === 'addFilmPlaceholder') {
      const m = op.marker;
      if (
        !m.reservesTime ||
        m.archived ||
        m.endFrame === null ||
        editorTime(m.endFrame) <= editorTime(m.frame)
      )
        throw new EditorError('EDITOR_RANGE_INVALID', [m.id]);
      shift(editorTime(m.frame), editorTime(m.endFrame) - editorTime(m.frame));
      d.markers.push(structuredClone(m));
    } else if (op.kind === 'replaceFilmPlaceholder' || op.kind === 'resizeFilmPlaceholder') {
      const m = d.markers.find((m) => m.id === op.markerId && !m.archived && m.reservesTime);
      if (!m?.endFrame) throw new EditorError('EDITOR_NOT_FOUND', [op.markerId]);
      const start = editorTime(m.frame),
        length = editorTime(m.endFrame) - start;
      if (op.kind === 'resizeFilmPlaceholder') {
        if (length !== editorTime(op.expectedFrames))
          throw new EditorError('EDITOR_COMPOSITION_CONFLICT', [m.id]);
        if (!editorTime(op.newDurationFrames))
          throw new EditorError('EDITOR_RANGE_INVALID', [m.id]);
        shift(start + length, editorTime(op.newDurationFrames) - length);
        m.endFrame = ticks(start + editorTime(op.newDurationFrames));
        m.revision++;
      } else {
        m.archived = true;
        m.revision++;
        shift(start + length, -length);
        insert(op.refId, op.pin, start);
      }
    } else if (op.kind === 'addMarker') {
      if (
        op.marker.reservesTime ||
        op.marker.category === 'qc' ||
        op.marker.archived ||
        op.marker.revision !== 1 ||
        d.markers.some((m) => m.id === op.marker.id)
      )
        throw new EditorError('EDITOR_DOCUMENT_INVALID');
      d.markers.push(structuredClone(op.marker));
    } else if (op.kind === 'updateMarker' || op.kind === 'archiveMarker') {
      const id = op.kind === 'updateMarker' ? op.marker.id : op.markerId;
      const m = d.markers.find((m) => m.id === id && !m.archived);
      if (!m) throw new EditorError('EDITOR_NOT_FOUND', [id]);
      if (m.revision !== op.expectedItemRevision)
        throw new EditorError('EDITOR_REVISION_CONFLICT', [id]);
      if (m.category === 'qc') throw new EditorError('EDITOR_DOCUMENT_INVALID');
      if (op.kind === 'archiveMarker') {
        m.archived = true;
        m.revision++;
        // Removing a reserved Scene position closes its time, like removeSceneRef.
        // Film audio stays at its explicit absolute positions.
        if (m.reservesTime && m.endFrame !== null)
          shift(editorTime(m.endFrame), editorTime(m.frame) - editorTime(m.endFrame));
      } else {
        if (
          m.reservesTime ||
          op.marker.reservesTime ||
          op.marker.category === 'qc' ||
          op.marker.archived ||
          op.marker.revision !== m.revision + 1
        )
          throw new EditorError('EDITOR_DOCUMENT_INVALID', [id]);
        Object.assign(m, op.marker);
      }
    } else if (op.kind === 'setDucking') {
      const { sceneDialogueRefIds, ...route } = op.route;
      simulateEditorCommands(
        filmAudioDocument(d),
        [
          {
            kind: 'setDucking',
            route: {
              ...route,
              enabled:
                route.enabled && (route.dialogueSources.length > 0 || !sceneDialogueRefIds?.length),
            },
          },
        ],
        timebase,
        (id, _i, side) => allocate(id, index, side),
      );
      const prior = d.ducking.findIndex((r) => r.id === route.id);
      if (prior < 0) d.ducking.push(structuredClone(op.route));
      else d.ducking[prior] = structuredClone(op.route);
    } else {
      if (
        [
          'insertAssemblyRevision',
          'updateFromShot',
          'setOutputProfile',
          'setFilmSubtitles',
          'reconformFilmSubtitles',
          'setTransition',
          'removeTransition',
          'undo',
          'redo',
          'restoreRevision',
        ].includes(op.kind)
      )
        throw new EditorError('EDITOR_FEATURE_UNSUPPORTED');
      const result = simulateEditorCommands(filmAudioDocument(d), [op], timebase, (id, _i, side) =>
        allocate(id, index, side),
      );
      d = {
        ...d,
        tracks: result.document.tracks,
        clips: result.document.clips,
        linkedGroups: result.document.linkedGroups,
        ducking: d.ducking,
      };
      allocated.push(...result.allocated);
    }
    if (['delete', 'rippleDelete', 'archiveTrack', 'removeSceneRef'].includes(op.kind))
      cleanupAudioReferences(d);
    if (d.audioFinishing && op.kind === 'removeSceneRef')
      d.audioFinishing.joins = d.audioFinishing.joins.filter(
        (join) => join.fromRefId !== op.refId && join.toRefId !== op.refId,
      );
    if (d.audioFinishing && op.kind === 'archiveTrack')
      d.audioFinishing.soloTrackIds = d.audioFinishing.soloTrackIds.filter(
        (id) => id !== op.trackId,
      );
    d.refs.sort((a, b) => Number(editorTime(a.startFrame) - editorTime(b.startFrame)));
    validateFilmDocument(d, resolve);
  }
  const oldOverlaps = new Map(
    filmClipOverlaps(before, resolve).map((o) => [o.clipId, canonicalEditorJson(o.refIds)]),
  );
  return {
    document: d,
    allocated,
    filmClipsMoved: [],
    overlapChanged: filmClipOverlaps(d, resolve)
      .filter((o) => oldOverlaps.get(o.clipId) !== canonicalEditorJson(o.refIds))
      .map((o) => o.clipId),
  };
}
