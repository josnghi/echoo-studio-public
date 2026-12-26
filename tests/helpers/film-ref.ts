/**
 * M07 HIERARCHICAL-FILM-PROBE — test-only hierarchical Film model.
 *
 * Nothing here is a product type or a proposal for one. `FilmRefDoc` is the smallest model that
 * lets the probe ask whether a Film can pin Scene revisions without copying their clips. Every
 * resolution goes through the production `flattenAssembly` and the production validator; no
 * reference document is ever built by bypassing validation.
 */
import {
  EditorError,
  type EditorAssemblyPin,
  type TimelineDocumentV1 as Doc,
} from '../../packages/contracts/src/studio-editor';
import type {
  RenderOutputPreset,
  RenderSpecV1,
  RenderTimelineSnapshot,
} from '../../packages/contracts/src/editor-render';
import {
  convertEditorTicks,
  editorTime,
  nextTrackOrder,
  timelineExtent,
} from '../../packages/domain/src/editor';
import { flattenAssembly } from '../../packages/domain/src/editor-composition';
import { canonicalEditorJson, editorSha256 } from '../../packages/domain/src/editor-canonical';
import {
  simulateEditorCommands,
  validateEditorCoreDocument,
} from '../../packages/domain/src/editor-commands';
import { buildRenderSpec } from '../../packages/domain/src/editor-render';
import { av, snapshot } from './track-h1';
import { emptyEditorDocument, editorFixtureDigest } from './editor';
import { outputFixture, toolchainFixture } from './editor-render';

export type Timebase = { num: number; den: number };
export type FilmSceneRef = { refId: string; pin: EditorAssemblyPin; startFrame: string };
/** Test-only. Film-level items live in Film frames; Scene clips are never copied here. */
export type FilmRefDoc = {
  output: Doc['output'];
  refs: FilmSceneRef[];
  tracks: Doc['tracks'];
  clips: Doc['clips'];
  linkedGroups: Doc['linkedGroups'];
  markers: Doc['markers'];
  ducking: Doc['ducking'];
};
export type Snapshots = ReadonlyMap<string, Doc>;
export type Allocator = (kind: string, id: string) => string;

export const pinKey = (p: EditorAssemblyPin) =>
  canonicalEditorJson([p.assemblyId, p.assemblyRevision, p.timelineId, p.timelineRevision]);
export const filmPin = (id: string, revision = 1): EditorAssemblyPin => ({
  assemblyId: `a_${id}`,
  assemblyRevision: 1,
  timelineId: id,
  timelineRevision: revision,
});
/** Fixture source timebases (the same rule as the H1 probe), or 29.97 fixtures when asked. */
export const fixtureTimebase =
  (videoTimebase: Timebase = { num: 1, den: 30 }) =>
  (c: Doc['clips'][number]): Timebase =>
    c.lanes.includes('video') ? videoTimebase : { num: 1, den: 48000 };

export function emptyFilm(output: Doc['output'] = emptyEditorDocument().output): FilmRefDoc {
  return { output, refs: [], tracks: [], clips: [], linkedGroups: [], markers: [], ducking: [] };
}
const fail = (code: string, details: string[] = []): never => {
  throw new EditorError(code as never, details);
};
function snap(snaps: Snapshots, p: EditorAssemblyPin): Doc {
  const d = snaps.get(pinKey(p));
  if (!d) return fail('EDITOR_SOURCE_UNAVAILABLE', [p.timelineId]);
  return d;
}
/** From the pinned Scene revision's own `timelineExtent` (D-214 includes reservations). */
export const refExtent = (ref: FilmSceneRef, snaps: Snapshots) =>
  timelineExtent(snap(snaps, ref.pin));
export const refEnd = (ref: FilmSceneRef, snaps: Snapshots) =>
  editorTime(ref.startFrame) + refExtent(ref, snaps);
const clipEnd = (c: Doc['clips'][number]) =>
  editorTime(c.startFrame) + editorTime(c.durationFrames);
const activeReservations = (doc: FilmRefDoc) =>
  doc.markers.filter((m) => !m.archived && m.reservesTime && m.endFrame !== null);
export function filmDuration(doc: FilmRefDoc, snaps: Snapshots): bigint {
  let end = 0n;
  for (const r of doc.refs) end = refEnd(r, snaps) > end ? refEnd(r, snaps) : end;
  for (const c of doc.clips.filter((c) => !c.archived)) end = clipEnd(c) > end ? clipEnd(c) : end;
  for (const m of activeReservations(doc))
    end = editorTime(m.endFrame!) > end ? editorTime(m.endFrame!) : end;
  return end;
}
type Item = { id: string; kind: 'ref' | 'reservation'; start: bigint; end: bigint };
export function filmItems(doc: FilmRefDoc, snaps: Snapshots): Item[] {
  return [
    ...doc.refs.map((r): Item => ({
      id: r.refId,
      kind: 'ref',
      start: editorTime(r.startFrame),
      end: refEnd(r, snaps),
    })),
    ...activeReservations(doc).map((m): Item => ({
      id: m.id,
      kind: 'reservation',
      start: editorTime(m.frame),
      end: editorTime(m.endFrame!),
    })),
  ].sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : a.id.localeCompare(b.id)));
}
/** Film-level invariants that mirror today's flattened document (overlap, D-214 occupancy). */
export function validateFilmRef(doc: FilmRefDoc, snaps: Snapshots): FilmRefDoc {
  if (new Set(doc.refs.map((r) => r.refId)).size !== doc.refs.length)
    fail('EDITOR_DOCUMENT_INVALID');
  const items = filmItems(doc, snaps);
  for (const i of items) if (i.end <= i.start) fail('EDITOR_RANGE_INVALID', [i.id]);
  for (let i = 1; i < items.length; i++)
    if (items[i]!.start < items[i - 1]!.end)
      fail('EDITOR_OVERLAP', [items[i - 1]!.id, items[i]!.id]);
  for (const c of doc.clips.filter((c) => !c.archived)) {
    if (!doc.tracks.some((t) => t.id === c.trackId)) fail('EDITOR_TRACK_MAP_INVALID', [c.id]);
    for (const m of activeReservations(doc))
      if (editorTime(c.startFrame) < editorTime(m.endFrame!) && clipEnd(c) > editorTime(m.frame))
        fail('EDITOR_OVERLAP', [c.id, m.id]);
  }
  return doc;
}
const defaultAllocator =
  (ref: FilmSceneRef): Allocator =>
  (kind, id) =>
    `${kind}_${editorSha256([ref.refId, kind, id]).slice(0, 48)}`;

/** Clip a Film-level clip to [from, to) using the engine's exact split arithmetic. */
function clipPiece(
  c: Doc['clips'][number],
  from: bigint,
  to: bigint,
  origin: bigint,
  fps: Timebase,
  timebase: (c: Doc['clips'][number]) => Timebase,
): Doc['clips'][number] | null {
  const start = editorTime(c.startFrame),
    end = clipEnd(c);
  const a = start > from ? start : from,
    b = end < to ? end : to;
  if (b <= a) return null;
  if (a === start && b === end)
    return { ...structuredClone(c), startFrame: String(start - origin) };
  const perFrame = { num: fps.den, den: fps.num };
  // convertEditorTicks refuses EDITOR_RANGE_INVALID when the frame boundary is not an exact tick.
  const tick = (frames: bigint) =>
    editorTime(convertEditorTicks(String(frames), perFrame, timebase(c)));
  return {
    ...structuredClone(c),
    startFrame: String(a - origin),
    durationFrames: String(b - a),
    sourceInPTS: a === start ? c.sourceInPTS : String(editorTime(c.sourceInPTS) + tick(a - start)),
    sourceOutPTS: b === end ? c.sourceOutPTS : String(editorTime(c.sourceInPTS) + tick(b - start)),
  };
}

export type ResolveOptions = {
  allocatorFor?: (ref: FilmSceneRef, index: number) => Allocator;
  refIds?: string[];
  window?: { startFrame: bigint; endFrame: bigint };
  timebase?: (c: Doc['clips'][number]) => Timebase;
};
/**
 * Lazily flattens refs with the production flattenAssembly, in Film order, then adds Film-level
 * items. With no options it is exactly today's flatten of the same Scenes; with a window, the
 * window is local (frame 0 = window start) and Film-level clips are cut at its edges.
 */
export function resolveFilm(doc: FilmRefDoc, snaps: Snapshots, options: ResolveOptions = {}): Doc {
  validateFilmRef(doc, snaps);
  const origin = options.window?.startFrame ?? 0n;
  const to = options.window?.endFrame ?? filmDuration(doc, snaps);
  const refs = doc.refs
    .map((ref, index) => ({ ref, index }))
    .filter(({ ref }) => !options.refIds || options.refIds.includes(ref.refId))
    .sort((a, b) => Number(editorTime(a.ref.startFrame) - editorTime(b.ref.startFrame)));
  let d: Doc = { ...emptyEditorDocument(), output: structuredClone(doc.output) };
  for (const { ref, index } of refs) {
    const child = snap(snaps, ref.pin);
    const base = nextTrackOrder(d);
    d = flattenAssembly(
      d,
      child,
      {
        child: ref.pin,
        destinationFrame: String(editorTime(ref.startFrame) - origin),
        targetTracks: [...child.tracks]
          .sort((a, b) => a.order - b.order)
          .map((t, i) => ({ childTrackId: t.id, order: base + i })),
      },
      (options.allocatorFor ?? defaultAllocator)(ref, index),
    ).document;
  }
  const timebase = options.timebase ?? fixtureTimebase();
  const pieces = doc.clips.flatMap((c) => {
    const piece = clipPiece(c, origin, to, origin, doc.output.fps, timebase);
    return piece ? [piece] : [];
  });
  // A window carries only the Film-level tracks it uses; the whole Film carries all of them.
  const used = new Set(pieces.map((c) => c.trackId));
  const base = nextTrackOrder(d);
  d.tracks.push(
    ...[...doc.tracks]
      .filter((t) => !options.window || used.has(t.id))
      .sort((a, b) => a.order - b.order)
      .map((t, i) => ({ ...structuredClone(t), order: base + i })),
  );
  d.clips.push(...pieces);
  const present = new Set(d.clips.map((c) => c.id));
  d.linkedGroups.push(
    ...doc.linkedGroups
      .filter((g) => g.clipIds.every((id) => present.has(id)))
      .map((g) => structuredClone(g)),
  );
  for (const c of d.clips)
    if (c.linkedGroupId && !d.linkedGroups.some((g) => g.id === c.linkedGroupId))
      c.linkedGroupId = null;
  for (const m of doc.markers) {
    const frame = editorTime(m.frame),
      end = m.endFrame === null ? frame : editorTime(m.endFrame);
    if (frame < origin || end > to) {
      if (m.reservesTime && !m.archived && frame < to && end > origin)
        fail('EDITOR_RANGE_INVALID', [m.id]); // a window never cuts a reservation
      continue;
    }
    d.markers.push({
      ...structuredClone(m),
      frame: String(frame - origin),
      endFrame: m.endFrame === null ? null : String(end - origin),
    });
  }
  const ids = new Set([...d.clips.map((c) => c.id), ...d.tracks.map((t) => t.id)]);
  d.ducking.push(
    ...doc.ducking
      .filter((r) => [...r.destinations, ...r.dialogueSources].every((e) => ids.has(e.id)))
      .map((r) => structuredClone(r)),
  );
  return validateEditorCoreDocument(d);
}

// ---------- Pure commands on FilmRefDoc (one command = one returned document) ----------
type Shift = { start: bigint; delta: bigint; excluded?: string };
/** Builder semantics (Scene `later`): refs and reservations at/after `start` move; Film-level
 * clips move only when `filmClips` says so (F2 ripple), otherwise they are independent. */
function shiftLater(doc: FilmRefDoc, snaps: Snapshots, s: Shift, filmClips: boolean): FilmRefDoc {
  const d = structuredClone(doc);
  if (s.delta === 0n) return d;
  for (const r of d.refs)
    if (r.refId !== s.excluded && editorTime(r.startFrame) >= s.start)
      r.startFrame = String(editorTime(r.startFrame) + s.delta);
  for (const m of activeReservations(d))
    if (m.id !== s.excluded && editorTime(m.frame) >= s.start) {
      m.frame = String(editorTime(m.frame) + s.delta);
      m.endFrame = String(editorTime(m.endFrame!) + s.delta);
      m.revision++;
    }
  if (filmClips)
    for (const c of d.clips)
      if (!c.archived && editorTime(c.startFrame) >= s.start) {
        c.startFrame = String(editorTime(c.startFrame) + s.delta);
        c.revision++;
      }
  void snaps;
  return d;
}
const at = (doc: FilmRefDoc, snaps: Snapshots, index: number) => {
  const items = filmItems(doc, snaps);
  if (!Number.isInteger(index) || index < 0 || index > items.length) fail('EDITOR_RANGE_INVALID');
  return items[index]?.start ?? items.at(-1)?.end ?? 0n;
};
const refOf = (doc: FilmRefDoc, refId: string) =>
  doc.refs.find((r) => r.refId === refId) ?? fail('EDITOR_NOT_FOUND', [refId]);

export const filmCommands = {
  insertRef(
    doc: FilmRefDoc,
    snaps: Snapshots,
    refId: string,
    pin: EditorAssemblyPin,
    index: number,
  ) {
    const frame = at(doc, snaps, index);
    const d = shiftLater(
      doc,
      snaps,
      { start: frame, delta: timelineExtent(snap(snaps, pin)) },
      false,
    );
    d.refs.push({ refId, pin: { ...pin }, startFrame: String(frame) });
    return validateFilmRef(d, snaps);
  },
  moveRef(doc: FilmRefDoc, snaps: Snapshots, refId: string, startFrame: string) {
    const d = structuredClone(doc);
    refOf(d, refId).startFrame = String(editorTime(startFrame));
    return validateFilmRef(d, snaps);
  },
  /** Same layout rule as reorderSceneBlock: relayout every item contiguously from frame 0. */
  reorderRef(doc: FilmRefDoc, snaps: Snapshots, refId: string, toIndex: number) {
    refOf(doc, refId);
    const items = filmItems(doc, snaps);
    if (!Number.isInteger(toIndex) || toIndex < 0 || toIndex >= items.length)
      fail('EDITOR_RANGE_INVALID');
    const from = items.findIndex((i) => i.id === refId);
    const [dragged] = items.splice(from, 1);
    items.splice(toIndex, 0, dragged!);
    const d = structuredClone(doc);
    let cursor = 0n;
    for (const item of items) {
      const delta = cursor - item.start;
      cursor += item.end - item.start;
      if (delta === 0n) continue;
      if (item.kind === 'ref') refOf(d, item.id).startFrame = String(item.start + delta);
      else {
        const m = d.markers.find((m) => m.id === item.id)!;
        m.frame = String(item.start + delta);
        m.endFrame = String(item.end + delta);
        m.revision++;
      }
    }
    return validateFilmRef(d, snaps);
  },
  removeRef(doc: FilmRefDoc, snaps: Snapshots, refId: string) {
    const r = refOf(doc, refId),
      start = editorTime(r.startFrame),
      end = refEnd(r, snaps);
    const d = shiftLater(doc, snaps, { start: end, delta: start - end, excluded: refId }, false);
    d.refs = d.refs.filter((v) => v.refId !== refId);
    return validateFilmRef(d, snaps);
  },
  /** F2 semantics: newer revision of the same Scene assembly; later items shift exactly once by
   * Δ = new extent − old extent; Film-level clips starting before the old end stay (D-213 L1). */
  updateRef(doc: FilmRefDoc, snaps: Snapshots, refId: string, pin: EditorAssemblyPin) {
    const r = refOf(doc, refId);
    if (
      pin.assemblyId !== r.pin.assemblyId ||
      pin.timelineId !== r.pin.timelineId ||
      pinKey(pin) === pinKey(r.pin)
    )
      fail('EDITOR_COMPOSITION_CONFLICT', [refId]);
    const start = editorTime(r.startFrame),
      end = refEnd(r, snaps);
    for (const m of activeReservations(doc))
      if (editorTime(m.frame) < end && editorTime(m.endFrame!) > start)
        fail('EDITOR_RIPPLE_SCOPE_REQUIRED');
    const delta = timelineExtent(snap(snaps, pin)) - (end - start);
    const d = shiftLater(doc, snaps, { start: end, delta, excluded: refId }, true);
    refOf(d, refId).pin = { ...pin };
    return validateFilmRef(d, snaps);
  },
  /** Confirmed swap to another Scene assembly (builder semantics, like replaceSceneBlock). */
  replaceRef(doc: FilmRefDoc, snaps: Snapshots, refId: string, pin: EditorAssemblyPin) {
    const r = refOf(doc, refId);
    if (pin.assemblyId === r.pin.assemblyId) fail('EDITOR_COMPOSITION_CONFLICT', [refId]);
    const start = editorTime(r.startFrame),
      end = refEnd(r, snaps);
    const delta = timelineExtent(snap(snaps, pin)) - (end - start);
    const d = shiftLater(doc, snaps, { start: end, delta, excluded: refId }, false);
    refOf(d, refId).pin = { ...pin };
    return validateFilmRef(d, snaps);
  },
  addPlaceholder(
    doc: FilmRefDoc,
    snaps: Snapshots,
    index: number,
    frames: bigint,
    markerId: string,
  ) {
    if (frames < 1n) fail('EDITOR_RANGE_INVALID');
    const frame = at(doc, snaps, index);
    const d = shiftLater(doc, snaps, { start: frame, delta: frames }, false);
    d.markers.push({
      id: markerId,
      revision: 1,
      archived: false,
      frame: String(frame),
      endFrame: String(frame + frames),
      reservesTime: true,
      category: 'edit',
      label: `Giữ chỗ · ${markerId}`,
    });
    return validateFilmRef(d, snaps);
  },
  replacePlaceholder(
    doc: FilmRefDoc,
    snaps: Snapshots,
    markerId: string,
    refId: string,
    pin: EditorAssemblyPin,
  ) {
    const m =
      activeReservations(doc).find((m) => m.id === markerId) ??
      fail('EDITOR_NOT_FOUND', [markerId]);
    const frame = editorTime(m.frame),
      delta = timelineExtent(snap(snaps, pin)) - (editorTime(m.endFrame!) - frame);
    const d = shiftLater(
      doc,
      snaps,
      { start: editorTime(m.endFrame!), delta, excluded: markerId },
      false,
    );
    const marker = d.markers.find((v) => v.id === markerId)!;
    marker.archived = true;
    marker.revision++;
    d.refs.push({ refId, pin: { ...pin }, startFrame: String(frame) });
    return validateFilmRef(d, snaps);
  },
};

/** Test-only history: one node per command; undo/redo restore exact documents. */
export type FilmHistory = { nodes: FilmRefDoc[]; cursor: number };
export const history = {
  start: (doc: FilmRefDoc): FilmHistory => ({ nodes: [structuredClone(doc)], cursor: 0 }),
  commit: (h: FilmHistory, doc: FilmRefDoc): FilmHistory => ({
    nodes: [...h.nodes.slice(0, h.cursor + 1), structuredClone(doc)],
    cursor: h.cursor + 1,
  }),
  undo: (h: FilmHistory): FilmHistory =>
    h.cursor > 0 ? { ...h, cursor: h.cursor - 1 } : fail('EDITOR_HISTORY_CONFLICT'),
  redo: (h: FilmHistory): FilmHistory =>
    h.cursor < h.nodes.length - 1
      ? { ...h, cursor: h.cursor + 1 }
      : fail('EDITOR_HISTORY_CONFLICT'),
  head: (h: FilmHistory) => structuredClone(h.nodes[h.cursor]!),
};

// ---------- Render windows ----------
export type RenderWindow = {
  refIds: string[];
  startFrame: bigint;
  endFrame: bigint;
  document: Doc;
  spec: RenderSpecV1 | null;
  specBytes: number;
  documentBytes: number;
  clips: number;
  tracks: number;
  sourcePins: number;
  pinnedChildren: number;
  /** Window audio samples as an exact rational frames × rate × fpsDen / fpsNum. */
  samples: { num: bigint; den: bigint; integral: boolean };
  refusal: string | null;
};
export type WindowLimits = {
  maxClips: number;
  maxBytes: number;
  maxTracks?: number;
  maxPins?: number;
};
const gcd = (a: bigint, b: bigint): bigint => (b === 0n ? (a < 0n ? -a : a) : gcd(b, a % b));
export function windowSamples(frames: bigint, output: Doc['output']) {
  const num = frames * BigInt(output.sampleRate) * BigInt(output.fps.den),
    den = BigInt(output.fps.num);
  const g = gcd(num, den) || 1n;
  return { num: num / g, den: den / g, integral: num % den === 0n };
}
export function windowChildren(d: Doc, snaps: Snapshots): RenderTimelineSnapshot[] {
  const seen = new Map<string, RenderTimelineSnapshot>();
  for (const g of d.compositionGroups) {
    const p = {
      assemblyId: g.childAssemblyId,
      assemblyRevision: g.childAssemblyRevision,
      timelineId: g.childTimelineId,
      timelineRevision: g.childTimelineRevision,
    };
    if (!seen.has(pinKey(p)))
      seen.set(pinKey(p), snapshot(snap(snaps, p), p.timelineId, p.timelineRevision));
  }
  return [...seen.values()];
}
export function windowSpec(d: Doc, snaps: Snapshots, preset: RenderOutputPreset = outputFixture) {
  const children = windowChildren(d, snaps);
  const root = snapshot(d, 'window');
  const built = buildRenderSpec(
    { ...root, ownerKind: 'film', pinnedChildren: children },
    toolchainFixture,
    preset,
    editorFixtureDigest,
  );
  return { ...built, children: children.length, sourcePins: root.sourcePins.length };
}
const bytes = (v: unknown) => Buffer.byteLength(canonicalEditorJson(v));
/**
 * Greedy whole-Scene windows. A window is closed when adding the next Scene would exceed a
 * measured limit or the production validator refuses it. Window i covers [start_i, start_{i+1}).
 */
export function planRenderWindows(
  doc: FilmRefDoc,
  snaps: Snapshots,
  limits: WindowLimits,
  options: { preset?: RenderOutputPreset; timebase?: (c: Doc['clips'][number]) => Timebase } = {},
): RenderWindow[] {
  const refs = [...doc.refs].sort((a, b) =>
    Number(editorTime(a.startFrame) - editorTime(b.startFrame)),
  );
  const total = filmDuration(doc, snaps);
  const groups: FilmSceneRef[][] = [];
  const fits = (set: FilmSceneRef[]) => {
    try {
      const d = resolveFilm(doc, snaps, {
        refIds: set.map((r) => r.refId),
        window: {
          startFrame: editorTime(set[0]!.startFrame),
          endFrame: refEnd(set.at(-1)!, snaps),
        },
        ...(options.timebase ? { timebase: options.timebase } : {}),
      });
      return (
        d.clips.length <= limits.maxClips &&
        bytes(d) <= limits.maxBytes &&
        d.tracks.length <= (limits.maxTracks ?? 32) &&
        d.clips.filter((c) => !c.archived).length <= (limits.maxPins ?? 512)
      );
    } catch (e) {
      if (e instanceof EditorError && e.code === 'EDITOR_DOCUMENT_LIMIT') return false;
      throw e;
    }
  };
  for (const r of refs) {
    const current = groups.at(-1);
    if (current && fits([...current, r])) current.push(r);
    else {
      if (!fits([r])) fail('EDITOR_DOCUMENT_LIMIT', [r.refId]);
      groups.push([r]);
    }
  }
  return groups.map((set, i) => {
    const startFrame = i === 0 ? 0n : editorTime(set[0]!.startFrame);
    const next = groups[i + 1];
    const endFrame = next ? editorTime(next[0]!.startFrame) : total;
    const document = resolveFilm(doc, snaps, {
      refIds: set.map((r) => r.refId),
      window: { startFrame, endFrame },
      ...(options.timebase ? { timebase: options.timebase } : {}),
    });
    let spec: RenderSpecV1 | null = null,
      specBytes = 0,
      children = 0,
      pins = 0,
      refusal: string | null = null;
    try {
      const built = windowSpec(document, snaps, options.preset);
      spec = built.spec;
      specBytes = built.canonicalBytes.byteLength;
      children = built.children;
      pins = built.sourcePins;
      // renderRange is always [0, timelineExtent]; a trailing gap is not representable.
      if (BigInt(spec.output.frameCount) !== endFrame - startFrame)
        refusal = `frameCount ${spec.output.frameCount} != window ${String(endFrame - startFrame)}`;
    } catch (e) {
      if (!(e instanceof EditorError)) throw e;
      refusal = e.code;
    }
    return {
      refIds: set.map((r) => r.refId),
      startFrame,
      endFrame,
      document,
      spec,
      specBytes,
      documentBytes: bytes(document),
      clips: document.clips.length,
      tracks: document.tracks.length,
      sourcePins: pins,
      pinnedChildren: children,
      samples: windowSamples(endFrame - startFrame, doc.output),
      refusal,
    };
  });
}

// ---------- Fixtures ----------
/** AV shot (90 frames) cut twice with the production split: 3 linked AV pieces, 6 clips. */
export function cutShot(cuts: number[] = [30, 60]): Doc {
  let d = av();
  for (const [i, frame] of cuts.entries()) {
    const c = d.clips.find(
      (c) =>
        c.lanes.includes('video') &&
        Number(c.startFrame) < frame &&
        Number(c.startFrame) + Number(c.durationFrames) > frame,
    )!;
    d = simulateEditorCommands(
      d,
      [{ kind: 'split', clipId: c.id, frame: String(frame) }],
      fixtureTimebase(),
      (id, index, side) => `cut${i}_${editorSha256([id, index, side]).slice(0, 40)}`,
    ).document;
  }
  return d;
}
/** A Scene of `shots` isolated shot blocks, flattened with production code into an empty doc. */
export function sceneOf(
  prefix: string,
  shots: number,
  shot: Doc = cutShot(),
): { doc: Doc; shotPins: EditorAssemblyPin[] } {
  let d = emptyEditorDocument();
  const shotPins: EditorAssemblyPin[] = [];
  for (let i = 0; i < shots; i++) {
    const p = filmPin(`${prefix}_sh${i}`);
    shotPins.push(p);
    const base = nextTrackOrder(d);
    d = flattenAssembly(
      d,
      shot,
      {
        child: p,
        destinationFrame: String(i * Number(timelineExtent(shot))),
        targetTracks: [...shot.tracks]
          .sort((a, b) => a.order - b.order)
          .map((t, n) => ({ childTrackId: t.id, order: base + n })),
      },
      (kind, id) => `${prefix}${i}_${kind}_${editorSha256([kind, id]).slice(0, 24)}`,
    ).document;
  }
  return { doc: validateEditorCoreDocument(d), shotPins };
}
