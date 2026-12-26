import type {
  EditorAssemblyPin,
  TimelineDocumentV1 as Doc,
} from '../../packages/contracts/src/studio-editor';
import type { RenderSpecV1 } from '../../packages/contracts/src/editor-render';
import { editorHash } from '../../packages/persistence/src/studio-editor';
import { outputFixture, toolchainFixture } from './editor-render';
import { editorFixtureDigest as digest } from './editor';

/** Independently remap the known rich fixture; never call flattenAssembly or buildRenderSpec. */
export function expectedComposition(
  child: Doc,
  pin: EditorAssemblyPin,
  commandId: string,
  offset: number,
  trackBase = 0,
): Doc {
  const id = (kind: string, old: string) =>
    `${kind}_${editorHash([commandId, 0, kind, old]).slice(0, 48)}`;
  const groupId = id('composition', pin.timelineId);
  const group = (old: string | null) => (old === null ? groupId : id('group', old));
  const mapping = {
    clips: [
      ...new Set(
        child.clips.flatMap((c) => (c.splitFromClipId ? [c.id, c.splitFromClipId] : [c.id])),
      ),
    ].map((c) => [c, id('clip', c)] as [string, string]),
    tracks: child.tracks.map((t) => [t.id, id('track', t.id)] as [string, string]),
    links: child.linkedGroups.map((t) => [t.id, id('link', t.id)] as [string, string]),
    transitions: child.transitions.map((t) => [t.id, id('transition', t.id)] as [string, string]),
    markers: child.markers.map((t) => [t.id, id('marker', t.id)] as [string, string]),
    ducking: child.ducking.map((t) => [t.id, id('ducking', t.id)] as [string, string]),
    groups: child.compositionGroups.map((t) => [t.id, id('group', t.id)] as [string, string]),
  };
  const shift = (v: string) => String(BigInt(v) + BigInt(offset));
  const ref = (kind: keyof typeof mapping, old: string) =>
    mapping[kind].find(([a]) => a === old)![1];
  return {
    schemaVersion: 1,
    output: child.output,
    tracks: child.tracks.map((t) => ({
      ...t,
      id: id('track', t.id),
      order: trackBase + t.order,
      compositionGroupId: group(t.compositionGroupId),
    })),
    clips: child.clips.map((c) => ({
      ...c,
      id: id('clip', c.id),
      trackId: id('track', c.trackId),
      startFrame: shift(c.startFrame),
      linkedGroupId: c.linkedGroupId ? id('link', c.linkedGroupId) : null,
      splitFromClipId: c.splitFromClipId ? id('clip', c.splitFromClipId) : null,
      compositionGroupId: group(c.compositionGroupId),
      origin: { ...pin, clipId: c.id },
    })),
    linkedGroups: child.linkedGroups.map((g) => ({
      id: id('link', g.id),
      clipIds: g.clipIds.map((c) => id('clip', c)),
    })),
    markers: child.markers.map((m) => ({
      ...m,
      id: id('marker', m.id),
      frame: shift(m.frame),
      endFrame: m.endFrame === null ? null : shift(m.endFrame),
    })),
    transitions: child.transitions.map((t) => ({
      ...t,
      id: id('transition', t.id),
      fromClipId: id('clip', t.fromClipId),
      toClipId: id('clip', t.toClipId),
    })),
    ducking: child.ducking.map((r) => ({
      ...r,
      id: id('ducking', r.id),
      dialogueSources: r.dialogueSources.map((e) => ({ ...e, id: id(e.kind, e.id) })),
      destinations: r.destinations.map((e) => ({ ...e, id: id(e.kind, e.id) })),
    })),
    compositionGroups: [
      ...child.compositionGroups.map((g) => ({
        ...g,
        id: id('group', g.id),
        offsetFrames: shift(g.offsetFrames),
        mapping: Object.fromEntries(
          Object.entries(g.mapping).map(([kind, pairs]) => [
            kind,
            pairs!.map(([a, b]) => [a, ref(kind as keyof typeof mapping, b)]),
          ]),
        ) as typeof g.mapping,
      })),
      {
        id: groupId,
        offsetFrames: String(offset),
        childAssemblyId: pin.assemblyId,
        childAssemblyRevision: pin.assemblyRevision,
        childTimelineId: pin.timelineId,
        childTimelineRevision: pin.timelineRevision,
        mapping,
      },
    ],
  };
}
const byId = <T extends { id: string }>(a: T, b: T) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
/** All output fields derive from a known expected document and fixed media fixture, never an actual spec. */
export function expectedRichSpec(
  d: Doc,
  context: Pick<
    RenderSpecV1,
    | 'workspaceId'
    | 'projectId'
    | 'contentId'
    | 'ownerId'
    | 'assemblyId'
    | 'assemblyRevision'
    | 'timelineId'
    | 'timelineRevision'
  > & { ownerKind: RenderSpecV1['ownerScope'] },
): RenderSpecV1 {
  const end = String(
    Math.max(0, ...d.clips.map((c) => Number(c.startFrame) + Number(c.durationFrames))),
  );
  const graph = {
    tracks: [...d.tracks]
      .sort((a, b) => a.order - b.order)
      .map((t) => ({
        ...t,
        clips: d.clips
          .filter((c) => c.trackId === t.id)
          .sort((a, b) => Number(a.startFrame) - Number(b.startFrame) || byId(a, b)),
      })),
    links: [...d.linkedGroups].sort(byId).map((g) => ({ ...g, clipIds: [...g.clipIds].sort() })),
    compositionBuses: [...d.compositionGroups].sort(byId).map((g) => ({
      ...g,
      mapping: Object.fromEntries(
        Object.entries(g.mapping).map(([k, v]) => [
          k,
          [...v!].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
        ]),
      ) as typeof g.mapping,
    })),
    ducking: [...d.ducking].sort(byId),
    transitions: [...d.transitions].sort(byId).map((t) => {
      const cut = d.clips.find((c) => c.id === t.toClipId)!.startFrame;
      // Rich fixture: six video frames or 960 samples at 48k/30fps.
      return {
        ...t,
        cutFrame: cut,
        window:
          t.kind === 'video'
            ? {
                start: { num: String(Number(cut) - 3), den: '1' },
                end: { num: String(Number(cut) + 3), den: '1' },
              }
            : {
                start: { num: String(Number(cut) * 10 - 3), den: '10' },
                end: { num: String(Number(cut) * 10 + 3), den: '10' },
              },
      };
    }),
    sources: [...d.clips].sort(byId).map((c): RenderSpecV1['sources'][number] => {
      const video = c.segmentId === 'segment_video',
        name = video ? 'video' : 'audio',
        den = video ? 30 : 48000;
      return {
        clipId: c.id,
        segmentId: c.segmentId,
        segmentRevision: 1,
        sourceId: `source_${name}`,
        sourceKind: 'imported_media' as const,
        assetId: `asset_${name}`,
        sha256: digest,
        length: '100',
        probeDigest: 'b'.repeat(64),
        sourceTimebase: { num: 1, den },
        streams: [
          {
            index: 0,
            kind: name,
            originPTS: '-30',
            timebase: { num: 1, den },
          },
        ],
        sourceRange: { inPTS: c.sourceInPTS, outPTS: c.sourceOutPTS },
        destinationRange: { startFrame: c.startFrame, durationFrames: c.durationFrames },
        frameMappingPolicy: 'first_frame_at_or_after' as const,
        lineageOrigin: c.origin,
      };
    }),
  };
  const { fps: _, ...preset } = outputFixture,
    { compilerVersion, ...toolchain } = toolchainFixture;
  void _;
  const { ownerKind, ...ownerContext } = context;
  return {
    schemaVersion: 1,
    ...ownerContext,
    ownerScope: ownerKind,
    rootOwnerKind: 'content',
    outputRole: 'muxed',
    timelineDocumentDigest: editorHash(graph),
    compilerVersion,
    output: { ...preset, fpsNum: 30, fpsDen: 1, frameCount: end },
    ...graph,
    toolchain,
    renderRange: { startFrame: '0', endFrame: end },
    audioSpan: { startSample: '0', endSample: String(BigInt(end) * 1600n) },
    qcProfileDigest: digest,
  };
}
