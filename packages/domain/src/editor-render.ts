import { createHash } from 'node:crypto';
import { EditorError, editorDigest } from '../../contracts/src/studio-editor';
import {
  renderOutputPresetSchema,
  renderTimelineSnapshotSchema,
  renderToolchainSchema,
  type RenderOutputPreset,
  type RenderTimelineRevision,
  type RenderToolchainDescriptor,
  type RenderSpecV1,
  type RenderTimelineSnapshot,
  type RenderWindow,
  renderOutputRoleSchema,
  renderRangeSchema,
} from '../../contracts/src/editor-render';
import type { ImmutableEditorIdentity } from './editor-canonical';
import { canonicalEditorJson, editorSha256, normalizedRational } from './editor-canonical';
import { editorTime, timelineExtent, renderFrameSample } from './editor';
import { validateEditorCoreDocument } from './editor-commands';

const byId = <T extends { id: string }>(a: T, b: T) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const pinKey = (
  v: Pick<
    RenderTimelineSnapshot,
    'assemblyId' | 'assemblyRevision' | 'timelineId' | 'timelineRevision'
  >,
) => canonicalEditorJson([v.assemblyId, v.assemblyRevision, v.timelineId, v.timelineRevision]);

/** Pure compiler boundary. Children are selected exclusively by the four-part pin; parent local
 * edits remain authoritative in the already flattened document. No mutable child head is read. */
export function buildRenderSpec(
  timelineRevision: RenderTimelineRevision,
  toolchainDescriptor: RenderToolchainDescriptor,
  outputPreset: RenderOutputPreset,
  qcProfileDigest: string,
  window: RenderWindow = {},
  identities?: ImmutableEditorIdentity,
): { spec: RenderSpecV1; canonicalBytes: Uint8Array; digest: string } {
  const { pinnedChildren, authoringContext: _authoringContext, ...root } = timelineRevision;
  void _authoringContext;
  const snapshots = [root, ...pinnedChildren].map((v) => renderTimelineSnapshotSchema.parse(v));
  const first = snapshots[0];
  if (!first) throw new EditorError('EDITOR_DOCUMENT_INVALID');
  const children = new Map(snapshots.map((v) => [pinKey(v), v]));
  if (children.size !== snapshots.length) throw new EditorError('EDITOR_TRACK_MAP_INVALID');
  const visited = new Set<string>();
  const visit = (s: RenderTimelineSnapshot, ancestry: Set<string>) => {
    const key = pinKey(s);
    if (ancestry.has(key)) throw new EditorError('EDITOR_ASSEMBLY_CYCLE', [s.assemblyId]);
    if (visited.has(key)) return;
    validateEditorCoreDocument(s.document);
    const reservations = s.document.markers.filter((m) => !m.archived && m.reservesTime);
    if (reservations.length)
      throw new EditorError('EDITOR_DRAFT_INCOMPLETE', reservations.map((m) => m.id).sort());
    if (
      s.workspaceId !== first.workspaceId ||
      s.contentId !== first.contentId ||
      s.projectId !== first.projectId
    )
      throw new EditorError('EDITOR_SCOPE_MISMATCH', [s.assemblyId]);
    for (const c of s.document.clips.filter((c) => !c.archived)) {
      const pins = s.sourcePins.filter((p) => p.clipId === c.id);
      const p = pins[0];
      if (
        pins.length !== 1 ||
        !p?.available ||
        p.segmentId !== c.segmentId ||
        p.segmentRevision !== c.segmentRevision ||
        c.streams.some((i) => !p.streams.some((s) => s.index === i))
      )
        throw new EditorError('EDITOR_SOURCE_UNAVAILABLE', [c.id]);
    }
    for (const g of s.document.compositionGroups) {
      const child = children.get(
        pinKey({
          assemblyId: g.childAssemblyId,
          assemblyRevision: g.childAssemblyRevision,
          timelineId: g.childTimelineId,
          timelineRevision: g.childTimelineRevision,
        }),
      );
      if (!child) throw new EditorError('EDITOR_SOURCE_UNAVAILABLE', [g.id]);
      visit(child, new Set([...ancestry, key]));
    }
    visited.add(key);
  };
  visit(first, new Set());
  const d = first.document;
  const preset = renderOutputPresetSchema.parse(outputPreset);
  const fps = normalizedRational(d.output.fps);
  const mismatches = [
    ...(canonicalEditorJson(normalizedRational(preset.fps)) !== canonicalEditorJson(fps)
      ? ['fps']
      : []),
    ...(preset.width !== d.output.width ? ['width'] : []),
    ...(preset.height !== d.output.height ? ['height'] : []),
    ...(preset.sampleRate !== d.output.sampleRate ? ['sampleRate'] : []),
    ...(preset.fitPolicy !== (d.output.fitPolicy ?? 'contain') ? ['fitPolicy'] : []),
  ];
  if (mismatches.length) throw new EditorError('EDITOR_PROFILE_CONFLICT', mismatches);
  editorDigest.parse(qcProfileDigest);
  const { compilerVersion, ...toolchain } = renderToolchainSchema.parse(toolchainDescriptor);
  toolchain.buildConfiguration.sort();
  const clips = d.clips
    .filter((c) => !c.archived)
    .map((c) => ({
      ...c,
      speed: normalizedRational(c.speed),
      streams: [...c.streams].sort((a, b) => a - b),
      lanes: [...c.lanes].sort(),
      fit: { ...c.fit, background: c.fit.background.toLowerCase() },
    }));
  const tracks = [...d.tracks]
    .sort((a, b) => a.order - b.order || byId(a, b))
    .map((t) => ({
      ...t,
      clips: clips
        .filter((c) => c.trackId === t.id)
        .sort((a, b) =>
          editorTime(a.startFrame) < editorTime(b.startFrame)
            ? -1
            : editorTime(a.startFrame) > editorTime(b.startFrame)
              ? 1
              : byId(a, b),
        ),
    }));
  const end = timelineExtent(d).toString();
  const renderRange = renderRangeSchema.parse(
    window.renderRange ?? { startFrame: '0', endFrame: end },
  );
  // C3 retains the structural empty-spec default used by existing composition callers.
  // Explicit requests and the executable compiler still require a positive window.
  if (window.renderRange && editorTime(renderRange.startFrame) >= editorTime(renderRange.endFrame))
    throw new EditorError('EDITOR_RANGE_INVALID');
  const outputRole = renderOutputRoleSchema.parse(window.outputRole ?? 'muxed');
  const links = [...d.linkedGroups]
    .sort(byId)
    .map((g) => ({ ...g, clipIds: [...g.clipIds].sort() }));
  const compositionBuses = [...d.compositionGroups].sort(byId).map((g) => ({
    ...g,
    mapping: Object.fromEntries(
      Object.entries(g.mapping).map(([k, v]) => [
        k,
        [...(v ?? [])].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
      ]),
    ) as typeof g.mapping,
  }));
  const ducking = [...d.ducking].sort(byId).map((r) => ({
    ...r,
    destinations: [...r.destinations].sort((a, b) =>
      a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : byId(a, b),
    ),
    dialogueSources: [...r.dialogueSources].sort((a, b) =>
      a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : byId(a, b),
    ),
  }));
  const transitions = [...d.transitions].sort(byId).map((t) => {
    const cutFrame = clips.find((c) => c.id === t.toClipId)?.startFrame;
    if (cutFrame === undefined) throw new EditorError('EDITOR_SOURCE_UNAVAILABLE', [t.id]);
    // Symmetric window is rational frames: odd durations and audio sample windows stay exact.
    const n =
      t.kind === 'video'
        ? editorTime(t.durationFrames)
        : editorTime(t.durationSamples) * BigInt(fps.num);
    const den = t.kind === 'video' ? 1n : BigInt(preset.sampleRate) * BigInt(fps.den);
    const fraction = (num: bigint, denominator: bigint) => {
      let a = num < 0n ? -num : num,
        b = denominator;
      while (b) [a, b] = [b, a % b];
      return { num: (num / a).toString(), den: (denominator / a).toString() };
    };
    return {
      ...t,
      cutFrame,
      window: {
        start: fraction(editorTime(cutFrame) * den * 2n - n, den * 2n),
        end: fraction(editorTime(cutFrame) * den * 2n + n, den * 2n),
      },
    };
  });
  const sources = [...clips].sort(byId).map((c) => {
    const p = first.sourcePins.find((p) => p.clipId === c.id);
    if (!p) throw new EditorError('EDITOR_SOURCE_UNAVAILABLE', [c.id]);
    return {
      clipId: c.id,
      segmentId: p.segmentId,
      segmentRevision: p.segmentRevision,
      sourceId: p.sourceId,
      sourceKind: p.sourceKind,
      assetId: p.assetId,
      sha256: p.sha256,
      length: p.length,
      probeDigest: p.probeDigest,
      sourceTimebase: normalizedRational(p.sourceTimebase),
      streams: p.streams
        .filter((s) => c.streams.includes(s.index))
        .map((s) => ({ ...s, timebase: normalizedRational(s.timebase) }))
        .sort((a, b) => a.index - b.index),
      sourceRange: { inPTS: c.sourceInPTS, outPTS: c.sourceOutPTS },
      destinationRange: { startFrame: c.startFrame, durationFrames: c.durationFrames },
      frameMappingPolicy: d.output.quantization,
      lineageOrigin: c.origin,
    };
  });
  const { fps: _fps, ...output } = preset;
  void _fps;
  const graph = { tracks, links, compositionBuses, ducking, transitions, sources };
  const spec: RenderSpecV1 = {
    schemaVersion: 1,
    workspaceId: first.workspaceId,
    ownerId: first.ownerId,
    ownerScope: first.ownerKind,
    rootOwnerKind: 'content',
    outputRole,
    projectId: first.projectId,
    contentId: first.contentId,
    assemblyId: first.assemblyId,
    assemblyRevision: first.assemblyRevision,
    timelineId: first.timelineId,
    timelineRevision: first.timelineRevision,
    timelineDocumentDigest: identities ? identities.identity(graph).digest : editorSha256(graph),
    compilerVersion,
    output: {
      ...output,
      background: output.background.toLowerCase(),
      encoderOptions: [...output.encoderOptions].sort((a, b) =>
        a.key < b.key ? -1 : a.key > b.key ? 1 : 0,
      ),
      fpsNum: fps.num,
      fpsDen: fps.den,
      frameCount: (
        editorTime(renderRange.endFrame) - editorTime(renderRange.startFrame)
      ).toString(),
    },
    ...graph,
    toolchain,
    renderRange,
    audioSpan: {
      startSample: renderFrameSample(renderRange.startFrame, preset.sampleRate, fps.num, fps.den),
      endSample: renderFrameSample(renderRange.endFrame, preset.sampleRate, fps.num, fps.den),
    },
    qcProfileDigest,
  };
  const identity = identities?.identity(spec);
  const canonicalBytes = identity?.bytes ?? new TextEncoder().encode(canonicalEditorJson(spec));
  return {
    spec,
    canonicalBytes,
    digest: createHash('sha256').update(canonicalBytes).digest('hex'),
  };
}
