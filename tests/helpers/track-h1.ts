import type {
  TimelineDocumentV1 as Doc,
  EditorOperation,
  EditorAssemblyPin,
} from '../../packages/contracts/src/studio-editor';
import type {
  RenderSpecV1,
  RenderTimelineSnapshot,
} from '../../packages/contracts/src/editor-render';
import {
  compositionItems,
  flattenAssembly,
  type CompositionPlacement,
} from '../../packages/domain/src/editor-composition';
import {
  canonicalEditorJson as canonical,
  editorSha256,
} from '../../packages/domain/src/editor-canonical';
import { simulateEditorCommands } from '../../packages/domain/src/editor-commands';
import { buildRenderSpec } from '../../packages/domain/src/editor-render';
import { coreDocument } from './editor-commands';
import { emptyEditorDocument, editorFixtureDigest } from './editor';
import { outputFixture, toolchainFixture } from './editor-render';

export type Group = Doc['compositionGroups'][number];
export const pin = (id: string, revision = 1): EditorAssemblyPin => ({
  assemblyId: `a_${id}`,
  assemblyRevision: 1,
  timelineId: id,
  timelineRevision: revision,
});
export const placement = (d: Doc, child: Doc, id: string, frame: number): CompositionPlacement => ({
  child: pin(id),
  destinationFrame: String(frame),
  targetTracks: [...child.tracks]
    .sort((a, b) => a.order - b.order)
    .map((t, i) => ({
      childTrackId: t.id,
      order: Math.max(-1, ...d.tracks.map((t) => t.order)) + 1 + i,
    })),
});
export const allocation = (prefix: string) => (kind: string, id: string) =>
  `${prefix}_${kind}_${id}`;
export function av(): Doc {
  const d = coreDocument(4);
  d.tracks = [d.tracks[0]!, d.tracks[2]!].map((t, i) => ({ ...t, order: i }));
  d.clips = [d.clips[0]!, d.clips[2]!].map((c) => ({ ...c, linkedGroupId: 'av' }));
  d.linkedGroups = [{ id: 'av', clipIds: d.clips.map((c) => c.id) }];
  return d;
}
export const measure = (d: Doc) => ({
  tracks: d.tracks.length,
  clips: d.clips.length,
  markers: d.markers.length,
  groups: d.compositionGroups.length,
  bytes: Buffer.byteLength(canonical(d)),
  bytesPerClip: d.clips.length ? Buffer.byteLength(canonical(d)) / d.clips.length : null,
});
export function clipOnly(d: Doc, g: Group): Doc['clips'] {
  const groups = new Set([g.id]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const v of d.compositionGroups.filter((v) => groups.has(v.id)))
      for (const [, id] of v.mapping.groups ?? [])
        if (!groups.has(id)) {
          groups.add(id);
          changed = true;
        }
  }
  const ids = new Set(
    d.compositionGroups
      .filter((v) => groups.has(v.id))
      .flatMap((v) => v.mapping.clips.map(([, id]) => id)),
  );
  return d.clips.filter(
    (c) =>
      ids.has(c.id) ||
      (c.splitFromClipId !== null && ids.has(c.splitFromClipId)) ||
      (c.compositionGroupId !== null && groups.has(c.compositionGroupId)),
  );
}
export function clipItems(d: Doc, g: Group) {
  const items = compositionItems(d, g);
  const clips = clipOnly(d, g),
    ids = new Set(clips.map((c) => c.id));
  const groups = [
    g,
    ...d.compositionGroups.filter((v) => (g.mapping.groups ?? []).some(([, id]) => id === v.id)),
  ];
  return {
    ...items,
    clips,
    tracks: [],
    links: d.linkedGroups.filter((l) => l.clipIds.some((id) => ids.has(id))),
    groups,
  } as Record<string, Array<{ id: string } & Record<string, unknown>>>;
}
export function compactTracks(document: Doc): Doc {
  const d = structuredClone(document);
  const retained = new Set(
    d.compositionGroups
      .filter(
        (g) =>
          clipOnly(d, g).some((c) => !c.archived) ||
          d.markers.some((m) => !m.archived && g.mapping.markers?.some(([, id]) => id === m.id)),
      )
      .flatMap((g) => g.mapping.tracks.map(([, id]) => id)),
  );
  const duck = new Set(
    d.ducking.flatMap((r) =>
      [...r.destinations, ...r.dialogueSources].filter((e) => e.kind === 'track').map((e) => e.id),
    ),
  );
  const transitionTracks = new Set(
    d.transitions.flatMap((t) =>
      d.clips.filter((c) => c.id === t.fromClipId || c.id === t.toClipId).map((c) => c.trackId),
    ),
  );
  const removed = new Set(
    d.tracks
      .filter(
        (t) =>
          !t.locked &&
          !retained.has(t.id) &&
          !duck.has(t.id) &&
          !transitionTracks.has(t.id) &&
          !d.clips.some((c) => c.trackId === t.id),
      )
      .map((t) => t.id),
  );
  d.tracks = d.tracks.filter((t) => !removed.has(t.id));
  for (const g of d.compositionGroups)
    g.mapping.tracks = g.mapping.tracks.filter(([, id]) => !removed.has(id));
  return d;
}
const mix = (t: Doc['tracks'][number]) =>
  canonical([t.kind, t.gainDb, t.muted, t.fades, t.audioRole, t.opacityFades, t.enabled, t.locked]);
export function flattenShared(
  parent: Doc,
  child: Doc,
  p: CompositionPlacement,
  prefix = p.child.timelineId,
) {
  const flat = flattenAssembly(parent, child, p, allocation(prefix));
  const d = flat.document,
    oldIds = new Set(parent.tracks.map((t) => t.id));
  const duck = new Set(
    d.ducking.flatMap((r) =>
      [...r.destinations, ...r.dialogueSources].filter((e) => e.kind === 'track').map((e) => e.id),
    ),
  );
  for (const fresh of [...d.tracks].filter((t) => !oldIds.has(t.id))) {
    const incoming = d.clips.filter((c) => c.trackId === fresh.id && !c.archived);
    const target = d.tracks.find(
      (t) =>
        oldIds.has(t.id) &&
        !t.archived &&
        !fresh.archived &&
        mix(t) === mix(fresh) &&
        !duck.has(t.id) &&
        !duck.has(fresh.id) &&
        !incoming.some((c) =>
          d.clips.some(
            (o) =>
              o.trackId === t.id &&
              !o.archived &&
              BigInt(o.startFrame) < BigInt(c.startFrame) + BigInt(c.durationFrames) &&
              BigInt(c.startFrame) < BigInt(o.startFrame) + BigInt(o.durationFrames),
          ),
        ),
    );
    if (!target) continue;
    for (const c of d.clips) if (c.trackId === fresh.id) c.trackId = target.id;
    for (const g of d.compositionGroups)
      g.mapping.tracks = g.mapping.tracks.map(([a, b]) => [a, b === fresh.id ? target.id : b]);
    target.compositionGroupId = null;
    d.tracks = d.tracks.filter((t) => t.id !== fresh.id);
  }
  return { ...flat, document: d };
}
/** Proposed removal rule only. Never substitutes for a production command in evidence. */
export function removeClipOwned(document: Doc, g: Group): Doc {
  const d = structuredClone(document),
    clips = new Set(clipOnly(d, g).map((c) => c.id));
  const groups = new Set([g.id, ...(g.mapping.groups ?? []).map(([, id]) => id)]);
  d.clips = d.clips.filter((c) => !clips.has(c.id));
  d.linkedGroups = d.linkedGroups.filter((l) => !l.clipIds.some((id) => clips.has(id)));
  d.transitions = d.transitions.filter((t) => !clips.has(t.fromClipId) && !clips.has(t.toClipId));
  d.markers = d.markers.filter((m) => !g.mapping.markers?.some(([, id]) => id === m.id));
  d.ducking = d.ducking.filter((r) => !g.mapping.ducking?.some(([, id]) => id === r.id));
  d.compositionGroups = d.compositionGroups.filter((v) => !groups.has(v.id));
  for (const t of d.tracks)
    if (t.compositionGroupId !== null && groups.has(t.compositionGroupId))
      t.compositionGroupId = null;
  return compactTracks(d);
}
let sequence = 0;
export function simulate(d: Doc, ops: EditorOperation[], children: Record<string, Doc> = {}) {
  const command = ++sequence;
  return simulateEditorCommands(
    d,
    ops,
    (c) => ({ num: 1, den: c.lanes.includes('video') ? 30 : 48000 }),
    (id, i, s) => `split_${editorSha256([command, id, i, s]).slice(0, 48)}`,
    undefined,
    (parent, op, i) => {
      if (op.kind !== 'insertAssemblyRevision')
        throw new Error('Use repository editorCommand for updates');
      return flattenAssembly(
        parent,
        children[op.child.timelineId]!,
        op,
        allocation(`cmd${command}_op${i}`),
      ).document;
    },
  ).document;
}
export const deleteClips = (clips: Doc['clips']): EditorOperation => ({
  kind: 'delete',
  clipIds: clips.map((c) => c.id),
  linkedClipIds: clips.map((c) => c.id),
});
export const moveClips = (clips: Doc['clips'], delta: number): EditorOperation => ({
  kind: 'move',
  moves: clips.map((c) => ({
    clipId: c.id,
    trackId: c.trackId,
    startFrame: String(Number(c.startFrame) + delta),
  })),
  linkedClipIds: clips.map((c) => c.id),
  rippleTrackIds: [],
  rippleFromFrame: '0',
  rippleDeltaFrames: '0',
});
export function snapshot(document: Doc, id: string, revision = 1): RenderTimelineSnapshot {
  return {
    ...pin(id, revision),
    workspaceId: 'workspace',
    projectId: 'project',
    contentId: 'content',
    ownerId: `o_${id}`,
    ownerKind: 'shot',
    document,
    sourcePins: document.clips
      .filter((c) => !c.archived)
      .map((c) => ({
        clipId: c.id,
        segmentId: c.segmentId,
        segmentRevision: c.segmentRevision,
        sourceId: `source_${c.segmentId}`,
        sourceKind: 'imported_media',
        assetId: `asset_${c.segmentId}`,
        sha256: editorFixtureDigest,
        length: '100000000',
        probeDigest: editorFixtureDigest,
        sourceTimebase: { num: 1, den: c.lanes.includes('video') ? 30 : 48000 },
        streams: c.streams.map((index) => ({
          index,
          kind: c.lanes[0]!,
          originPTS: '0',
          timebase: { num: 1, den: c.lanes.includes('video') ? 30 : 48000 },
        })),
        available: true,
      })),
  };
}
export function spec(d: Doc, children: RenderTimelineSnapshot[] = []) {
  return buildRenderSpec(
    { ...snapshot(d, 'root'), pinnedChildren: children },
    toolchainFixture,
    outputFixture,
    editorFixtureDigest,
  ).spec;
}
function fraction(n: bigint, d: bigint) {
  let a = n < 0n ? -n : n,
    b = d;
  while (b) [a, b] = [b, a % b];
  return { num: String(n / (a || 1n)), den: String(d / (a || 1n)) };
}
/** Strict finite interpretation, one output frame per slice. No floating point PTS.
 * Unsupported DSP/renderer properties are explicit; equality of this projection is not a render proof. */
export function renderTimeline(s: RenderSpecV1) {
  const unsupported = new Set<string>();
  if (s.compositionBuses.length)
    unsupported.add('compositionBuses: actual renderer bus DSP/routing semantics unavailable');
  if (s.transitions.length)
    unsupported.add('transitions: window/preset/handle pixel and sample evaluation');
  if (s.ducking.some((r) => r.enabled)) unsupported.add('ducking: signal-dependent envelope');
  const slices = [];
  for (let f = BigInt(s.renderRange.startFrame); f < BigInt(s.renderRange.endFrame); f++) {
    const video: unknown[] = [],
      audio: unknown[] = [];
    for (const t of s.tracks)
      for (const c of t.clips) {
        const start = BigInt(c.startFrame),
          end = start + BigInt(c.durationFrames);
        if (c.archived || t.archived || f < start || f >= end) continue;
        const source = s.sources.find((p) => p.clipId === c.id);
        if (!source) throw new Error(`Missing source for ${c.id}`);
        if (c.speed.num !== c.speed.den) unsupported.add('speed: non-unit frame selection');
        if (
          [c.fades, t.fades, c.opacityFades, t.opacityFades].some(
            (v) => v.in !== null || v.out !== null,
          )
        )
          unsupported.add(
            'fades: symbolic envelopes retained; sample/pixel curve evaluation not implemented',
          );
        if (source.streams.some((v) => v.originPTS !== '0'))
          unsupported.add('source timestamps: nonzero stream origin frame selection');
        const pts = (frame: bigint, tb: { num: number; den: number }) =>
          fraction(
            BigInt(c.sourceInPTS) *
              BigInt(source.sourceTimebase.num) *
              BigInt(s.output.fpsNum) *
              BigInt(tb.den) +
              (frame - start) *
                BigInt(s.output.fpsDen) *
                BigInt(source.sourceTimebase.den) *
                BigInt(tb.den),
            BigInt(source.sourceTimebase.den) * BigInt(s.output.fpsNum) * BigInt(tb.num),
          );
        const route = s.compositionBuses
          .filter(
            (g) =>
              g.mapping.clips.some(([, id]) => id === c.id) ||
              g.id === c.compositionGroupId ||
              g.mapping.groups?.some(([, id]) => id === c.compositionGroupId),
          )
          .map((g) => ({
            depth: s.compositionBuses.filter((a) => a.mapping.groups?.some(([, id]) => id === g.id))
              .length,
          }))
          .sort((a, b) => a.depth - b.depth);
        const fades = (v: typeof c.fades, base: bigint, length: bigint) => ({
          in: v.in,
          out: v.out,
          position: String(f - base),
          length: String(length),
        });
        const duck = s.ducking
          .filter((r) =>
            [...r.dialogueSources, ...r.destinations].some(
              (e) => e.id === (e.kind === 'clip' ? c.id : t.id),
            ),
          )
          .map((r) => ({
            enabled: r.enabled,
            profile: r.profile,
            source: r.dialogueSources.some((e) => e.id === (e.kind === 'clip' ? c.id : t.id)),
            destination: r.destinations.some((e) => e.id === (e.kind === 'clip' ? c.id : t.id)),
            sourceKinds: r.dialogueSources.map((e) => e.kind).sort(),
            destinationKinds: r.destinations.map((e) => e.kind).sort(),
          }))
          .sort((a, b) => canonical(a).localeCompare(canonical(b)));
        for (const stream of source.streams) {
          const entry = {
            segment: c.segmentId,
            revision: c.segmentRevision,
            source: source.sourceId,
            asset: source.assetId,
            sha256: source.sha256,
            probe: source.probeDigest,
            stream: stream.index,
            originPTS: stream.originPTS,
            timebase: stream.timebase,
            pts: [pts(f, stream.timebase), pts(f + 1n, stream.timebase)],
            sourceBounds: source.sourceRange,
            speed: c.speed,
            enabled: c.enabled && t.enabled,
            route,
          };
          if (stream.kind === 'video')
            video.push({
              ...entry,
              opacity: {
                clip: fades(c.opacityFades, start, BigInt(c.durationFrames)),
                track: fades(t.opacityFades, 0n, BigInt(s.output.frameCount)),
              },
              fit: c.fit,
            });
          else
            audio.push({
              ...entry,
              gainDb: c.gainDb + t.gainDb,
              muted: c.muted || t.muted,
              fades: {
                clip: fades(c.fades, start, BigInt(c.durationFrames)),
                track: fades(t.fades, 0n, BigInt(s.output.frameCount)),
              },
              role: { clip: c.audioRole, track: t.audioRole },
              duck,
            });
        }
      }
    audio.sort((a, b) => canonical(a).localeCompare(canonical(b)));
    slices.push({ startFrame: String(f), endFrame: String(f + 1n), video, audio });
  }
  const { frameCount: _frameCount, ...output } = s.output;
  void _frameCount;
  return { output, toolchain: s.toolchain, slices, unsupported: [...unsupported].sort() };
}
export function empty(): Doc {
  return emptyEditorDocument();
}
