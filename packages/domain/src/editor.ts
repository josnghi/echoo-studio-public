import {
  EDITOR_LIMITS,
  EditorError,
  timelineDocumentV1Schema,
  type TimelineDocumentV1,
  type EditorProbe,
} from '../../contracts/src/studio-editor';

export const SQLITE_MAX = (1n << 63n) - 1n;
/** Global anchoring: never round a window's duration independently of its endpoints. */
export function renderFrameSample(
  frame: string,
  sampleRate: number,
  fpsNum: number,
  fpsDen: number,
): string {
  return checkedEditorTime(
    (editorTime(frame) * BigInt(sampleRate) * BigInt(fpsDen)) / BigInt(fpsNum),
  ).toString();
}
export function editorTime(value: string, signed = false): bigint {
  if (!(signed ? /^(0|-?[1-9][0-9]*)$/u : /^(0|[1-9][0-9]*)$/u).test(value))
    throw new EditorError('EDITOR_RANGE_INVALID');
  const result = BigInt(value);
  if (result > SQLITE_MAX || result < (signed ? -SQLITE_MAX - 1n : 0n))
    throw new EditorError('EDITOR_TIME_OVERFLOW');
  return result;
}
export function checkedEditorTime(value: bigint): bigint {
  if (value < 0n || value > SQLITE_MAX) throw new EditorError('EDITOR_TIME_OVERFLOW');
  return value;
}
/** Sparse track orders are stable identities for placement, not array indices. */
export function nextTrackOrder(document: TimelineDocumentV1): number {
  return Math.max(-1, ...document.tracks.map((t) => t.order)) + 1;
}
export function activeReservedRanges(d: TimelineDocumentV1) {
  return d.markers.filter(
    (m): m is TimelineDocumentV1['markers'][number] & { endFrame: string; reservesTime: true } =>
      !m.archived && m.reservesTime === true && m.endFrame !== null,
  );
}
/** End-exclusive authoring extent in output frames. */
export function timelineExtent(d: TimelineDocumentV1): bigint {
  const clipEnd = d.clips
    .filter((c) => !c.archived)
    .reduce((max, c) => {
      const end = checkedEditorTime(editorTime(c.startFrame) + editorTime(c.durationFrames));
      return end > max ? end : max;
    }, 0n);
  return activeReservedRanges(d).reduce((max, m) => {
    const end = editorTime(m.endFrame);
    return end > max ? end : max;
  }, clipEnd);
}
/** Exact rational conversion. No Number conversion, truncation or implicit quantization. */
export function convertEditorTicks(
  ticks: string,
  source: { num: number; den: number },
  target: { num: number; den: number },
): string {
  for (const value of [source.num, source.den, target.num, target.den])
    if (!Number.isSafeInteger(value) || value <= 0) throw new EditorError('EDITOR_RANGE_INVALID');
  const numerator = editorTime(ticks) * BigInt(source.num) * BigInt(target.den);
  const denominator = BigInt(source.den) * BigInt(target.num);
  if (numerator % denominator !== 0n) throw new EditorError('EDITOR_RANGE_INVALID');
  return checkedEditorTime(numerator / denominator).toString();
}
export function validateEditorProbe(probe: EditorProbe): void {
  const seen = new Set<number>();
  if (probe.containerDuration !== null) editorTime(probe.containerDuration);
  for (const stream of probe.streams) {
    if (seen.has(stream.index)) throw new EditorError('EDITOR_RANGE_INVALID');
    seen.add(stream.index);
    if (stream.originPTS !== null) editorTime(stream.originPTS, true);
    // Unknown timing stays unknown: no end, so no frame index can be bounded by it.
    if (stream.endPTS === null) {
      if (
        stream.durationEvidence !== 'unknown' ||
        stream.framePTS.length ||
        stream.keyframePTS.length
      )
        throw new EditorError('EDITOR_RANGE_INVALID');
      continue;
    }
    const end = editorTime(stream.endPTS);
    if (end === 0n) throw new EditorError('EDITOR_RANGE_INVALID');
    for (const list of [stream.framePTS, stream.keyframePTS]) {
      let previous = -1n;
      for (const pts of list) {
        const current = editorTime(pts);
        if (current <= previous || current >= end) throw new EditorError('EDITOR_RANGE_INVALID');
        previous = current;
      }
    }
  }
}
export function validateEditorRange(
  input: {
    inPTS: string;
    outPTS: string;
    timebase: { num: number; den: number };
    streams: number[];
  },
  probe: EditorProbe,
): void {
  validateEditorProbe(probe);
  const start = editorTime(input.inPTS),
    end = editorTime(input.outPTS);
  if (end <= start || new Set(input.streams).size !== input.streams.length)
    throw new EditorError('EDITOR_RANGE_INVALID');
  for (const index of input.streams) {
    const stream = probe.streams.find((s) => s.index === index);
    if (!stream) throw new EditorError('EDITOR_SOURCE_UNAVAILABLE');
    // M07 2a: exact authoring needs verified bounds; an unsupported or unknown span is refused,
    // never approximated from container metadata or the approved request seconds.
    if (
      probe.status !== 'supported' ||
      stream.durationEvidence === 'unknown' ||
      stream.endPTS === null
    )
      throw new EditorError('EDITOR_PROBE_UNSUPPORTED_TIMING');
    const endPTS = stream.endPTS;
    const streamIn = convertEditorTicks(input.inPTS, input.timebase, stream.timebase);
    const streamOut = convertEditorTicks(input.outPTS, input.timebase, stream.timebase);
    if (editorTime(streamOut) > editorTime(endPTS)) throw new EditorError('EDITOR_RANGE_INVALID');
    if (
      stream.kind === 'video' &&
      (!stream.framePTS.includes(streamIn) ||
        (editorTime(streamOut) !== editorTime(endPTS) && !stream.framePTS.includes(streamOut)))
    )
      throw new EditorError('EDITOR_RANGE_INVALID');
  }
}
export function validateTimelineDocument(value: unknown): TimelineDocumentV1 {
  const bytes = new TextEncoder().encode(JSON.stringify(value)).byteLength;
  if (bytes > EDITOR_LIMITS.documentBytes) throw new EditorError('EDITOR_DOCUMENT_LIMIT');
  const parsed = timelineDocumentV1Schema.safeParse(value);
  if (!parsed.success)
    throw new EditorError(
      parsed.error.issues.some((i) => i.code === 'too_big')
        ? 'EDITOR_DOCUMENT_LIMIT'
        : 'EDITOR_DOCUMENT_INVALID',
    );
  const d = parsed.data;
  const unique = (items: { id: string }[]) => {
    if (new Set(items.map((i) => i.id)).size !== items.length)
      throw new EditorError('EDITOR_DOCUMENT_INVALID');
  };
  [
    d.tracks,
    d.clips,
    d.markers,
    d.linkedGroups,
    d.ducking,
    d.transitions,
    d.compositionGroups,
  ].forEach(unique);
  if (new Set(d.tracks.map((t) => t.order)).size !== d.tracks.length)
    throw new EditorError('EDITOR_ORDER_INVALID');
  const tracks = new Map(d.tracks.map((t) => [t.id, t]));
  const clips = new Map(d.clips.map((c) => [c.id, c]));
  const outputEnd = timelineExtent(d);
  for (const c of d.clips) {
    const t = tracks.get(c.trackId);
    const start = editorTime(c.startFrame),
      duration = editorTime(c.durationFrames);
    checkedEditorTime(start + duration);
    if (
      !t ||
      duration === 0n ||
      editorTime(c.sourceOutPTS) <= editorTime(c.sourceInPTS) ||
      new Set(c.streams).size !== c.streams.length ||
      new Set(c.lanes).size !== c.lanes.length ||
      (t.kind === 'audio' && c.lanes.some((l) => l !== 'audio')) ||
      (t.kind === 'video' && !c.lanes.includes('video'))
    )
      throw new EditorError('EDITOR_DOCUMENT_INVALID');
    if (c.fit.crop.x + c.fit.crop.width > 1 || c.fit.crop.y + c.fit.crop.height > 1)
      throw new EditorError('EDITOR_GEOMETRY_INVALID');
    if (
      c.linkedGroupId !== null &&
      !d.linkedGroups.some((g) => g.id === c.linkedGroupId && g.clipIds.includes(c.id))
    )
      throw new EditorError('EDITOR_DOCUMENT_INVALID');
    if (
      c.compositionGroupId !== null &&
      !d.compositionGroups.some((g) => g.id === c.compositionGroupId)
    )
      throw new EditorError('EDITOR_DOCUMENT_INVALID');
    const origin = c.origin;
    if (
      origin &&
      !d.compositionGroups.some(
        (g) =>
          g.childAssemblyId === origin.assemblyId &&
          g.childAssemblyRevision === origin.assemblyRevision &&
          g.childTimelineId === origin.timelineId &&
          g.childTimelineRevision === origin.timelineRevision &&
          g.mapping.clips.some(
            ([child, parent]) =>
              child === origin.clipId &&
              (parent === c.id ||
                c.compositionGroupId === g.id ||
                g.mapping.groups?.some(([, id]) => id === c.compositionGroupId)),
          ),
      )
    )
      throw new EditorError('EDITOR_TRACK_MAP_INVALID', [c.id]);
    if (
      !c.lanes.includes('audio') &&
      (c.gainDb !== 0 || c.muted || c.fades.in || c.fades.out || c.audioRole !== 'source')
    )
      throw new EditorError('EDITOR_NO_AUDIO');
  }
  const checkFades = (fades: TimelineDocumentV1['tracks'][number]['fades'], frames: bigint) => {
    for (const f of [fades.in, fades.out])
      if (
        f &&
        (f.unit === 'frames'
          ? editorTime(f.length) > frames
          : editorTime(f.length) * BigInt(d.output.fps.num) >
            frames * BigInt(d.output.sampleRate) * BigInt(d.output.fps.den))
      )
        throw new EditorError('EDITOR_FADE_INVALID');
    if (fades.in && fades.in.unit === fades.out?.unit) {
      const total = editorTime(fades.in.length) + editorTime(fades.out.length);
      if (
        fades.in.unit === 'frames'
          ? total > frames
          : total * BigInt(d.output.fps.num) >
            frames * BigInt(d.output.sampleRate) * BigInt(d.output.fps.den)
      )
        throw new EditorError('EDITOR_FADE_INVALID');
    }
  };
  for (const c of d.clips) {
    checkFades(c.fades, editorTime(c.durationFrames));
    checkFades(c.opacityFades, editorTime(c.durationFrames));
    if (
      [c.opacityFades.in, c.opacityFades.out].some(
        (f) => f && (f.unit !== 'frames' || !c.lanes.includes('video')),
      )
    )
      throw new EditorError('EDITOR_FADE_INVALID');
  }
  for (const t of d.tracks) {
    checkFades(t.fades, outputEnd);
    checkFades(t.opacityFades, outputEnd);
    const audio =
      t.kind === 'audio' || d.clips.some((c) => c.trackId === t.id && c.lanes.includes('audio'));
    if (
      !audio &&
      (t.gainDb !== 0 || t.muted || t.fades.in || t.fades.out || t.audioRole !== 'source')
    )
      throw new EditorError('EDITOR_NO_AUDIO');
    if (
      [t.opacityFades.in, t.opacityFades.out].some(
        (f) => f && (f.unit !== 'frames' || t.kind !== 'video'),
      )
    )
      throw new EditorError('EDITOR_FADE_INVALID');
    if (
      t.compositionGroupId !== null &&
      !d.compositionGroups.some((g) => g.id === t.compositionGroupId)
    )
      throw new EditorError('EDITOR_DOCUMENT_INVALID');
  }
  for (const g of d.linkedGroups)
    if (
      new Set(g.clipIds).size !== g.clipIds.length ||
      g.clipIds.some((id) => clips.get(id)?.linkedGroupId !== g.id)
    )
      throw new EditorError('EDITOR_DOCUMENT_INVALID');
  for (const m of d.markers) {
    if (
      m.reservesTime &&
      (m.category !== 'edit' ||
        m.endFrame === null ||
        editorTime(m.endFrame) <= editorTime(m.frame))
    )
      throw new EditorError('EDITOR_DOCUMENT_INVALID', [m.id]);
    // Archived reservations are retained as authoring history, without bounds or occupancy.
    if (m.reservesTime && m.archived) continue;
    if (
      editorTime(m.frame) > outputEnd ||
      (m.endFrame !== null &&
        (editorTime(m.endFrame) <= editorTime(m.frame) || editorTime(m.endFrame) > outputEnd))
    )
      throw new EditorError('EDITOR_RANGE_INVALID');
  }
  const reservations = activeReservedRanges(d);
  const overlaps = new Set<string>();
  for (const m of reservations) {
    for (const c of d.clips.filter((c) => !c.archived))
      if (
        editorTime(m.frame) < editorTime(c.startFrame) + editorTime(c.durationFrames) &&
        editorTime(c.startFrame) < editorTime(m.endFrame)
      ) {
        overlaps.add(m.id);
        overlaps.add(c.id);
      }
    for (const other of reservations)
      if (
        m.id !== other.id &&
        editorTime(m.frame) < editorTime(other.endFrame) &&
        editorTime(other.frame) < editorTime(m.endFrame)
      ) {
        overlaps.add(m.id);
        overlaps.add(other.id);
      }
  }
  if (overlaps.size) throw new EditorError('EDITOR_OVERLAP', [...overlaps].sort());
  const edges = new Map<string, string[]>();
  for (const r of d.ducking) {
    if (r.enabled && r.dialogueSources.length === 0)
      throw new EditorError('EDITOR_DUCKING_SOURCE_REQUIRED');
    const key = (e: { kind: string; id: string }) => `${e.kind}:${e.id}`;
    if (
      new Set(r.dialogueSources.map(key)).size !== r.dialogueSources.length ||
      new Set(r.destinations.map(key)).size !== r.destinations.length
    )
      throw new EditorError('EDITOR_MIX_INVALID');
    for (const [ends, expectedRole] of [
      [r.dialogueSources, 'dialogue'],
      [r.destinations, 'music'],
    ] as const)
      for (const e of ends) {
        const v = e.kind === 'clip' ? clips.get(e.id) : tracks.get(e.id);
        if (
          v?.audioRole !== expectedRole ||
          (e.kind === 'clip'
            ? !clips.get(e.id)?.lanes.includes('audio')
            : tracks.get(e.id)?.kind !== 'audio')
        )
          throw new EditorError('EDITOR_MIX_INVALID');
      }
    for (const a of r.dialogueSources)
      for (const b of r.destinations) {
        if (a.kind === b.kind && a.id === b.id) throw new EditorError('EDITOR_MIX_INVALID');
        edges.set(key(a), [...(edges.get(key(a)) ?? []), key(b)]);
      }
  }
  const visit = (id: string, path: Set<string>) => {
    if (path.has(id)) throw new EditorError('EDITOR_MIX_INVALID');
    for (const next of edges.get(id) ?? []) visit(next, new Set([...path, id]));
  };
  for (const id of edges.keys()) visit(id, new Set());
  for (const tr of d.transitions) {
    const a = clips.get(tr.fromClipId),
      b = clips.get(tr.toClipId);
    if (
      !a ||
      !b ||
      a.archived ||
      b.archived ||
      a.id === b.id ||
      editorTime(a.startFrame) + editorTime(a.durationFrames) !== editorTime(b.startFrame) ||
      !(
        a.trackId === b.trackId ||
        (a.compositionGroupId !== null &&
          b.compositionGroupId !== null &&
          a.compositionGroupId !== b.compositionGroupId)
      ) ||
      (tr.kind === 'video'
        ? !a.lanes.includes('video') || !b.lanes.includes('video')
        : !a.lanes.includes('audio') || !b.lanes.includes('audio'))
    )
      throw new EditorError('EDITOR_DOCUMENT_INVALID');
    if (tr.kind === 'video') {
      const duration = editorTime(tr.durationFrames);
      if (
        duration > editorTime(a.durationFrames) ||
        duration > editorTime(b.durationFrames) ||
        duration / 2n > editorTime(b.startFrame)
      )
        throw new EditorError('EDITOR_HANDLE_TOO_SHORT');
      const next = d.transitions.find((t) => t.kind === 'video' && t.fromClipId === b.id);
      if (
        next?.kind === 'video' &&
        duration - duration / 2n + editorTime(next.durationFrames) / 2n >
          editorTime(b.durationFrames)
      )
        throw new EditorError('EDITOR_HANDLE_TOO_SHORT');
    }
    const duration = editorTime(tr.kind === 'video' ? tr.durationFrames : tr.durationSamples);
    const handles =
      tr.kind === 'video'
        ? [tr.fromHandleFrames, tr.toHandleFrames]
        : [tr.fromHandleSamples, tr.toHandleSamples];
    if (
      tr.kind === 'audio_crossfade' &&
      [a, b].some(
        (c) =>
          duration >
          BigInt(
            renderFrameSample(
              c.durationFrames,
              d.output.sampleRate,
              d.output.fps.num,
              d.output.fps.den,
            ),
          ),
      )
    )
      throw new EditorError('EDITOR_HANDLE_TOO_SHORT');
    if (duration === 0n || handles.some((h) => editorTime(h) < duration))
      throw new EditorError('EDITOR_HANDLE_TOO_SHORT');
  }
  for (const g of d.compositionGroups) {
    editorTime(g.offsetFrames);
    for (const [kind, pairs] of Object.entries(g.mapping)) {
      if (!pairs) continue;
      const ids =
        kind === 'clips'
          ? clips
          : kind === 'tracks'
            ? tracks
            : new Map(
                (kind === 'links'
                  ? d.linkedGroups
                  : kind === 'markers'
                    ? d.markers
                    : kind === 'ducking'
                      ? d.ducking
                      : kind === 'groups'
                        ? d.compositionGroups
                        : d.transitions
                ).map((v) => [v.id, v]),
              );
      if (
        new Set(pairs.map(([a]) => a)).size !== pairs.length ||
        new Set(pairs.map(([, b]) => b)).size !== pairs.length ||
        pairs.some(
          ([child, b]) =>
            !ids.has(b) &&
            !(
              kind === 'clips' &&
              d.clips.some(
                (c) =>
                  c.splitFromClipId === b ||
                  (c.origin?.assemblyId === g.childAssemblyId &&
                    c.origin.timelineId === g.childTimelineId &&
                    child === c.origin.clipId),
              )
            ),
        )
      )
        throw new EditorError('EDITOR_TRACK_MAP_INVALID');
    }
  }
  return d;
}
/** Creation is the only timeline write in 1a-i. Full payloads are validated above for later slices. */
export function assertEditorCreationFeatures(d: TimelineDocumentV1): void {
  if (
    d.tracks.length ||
    d.clips.length ||
    d.markers.length ||
    d.linkedGroups.length ||
    d.ducking.length ||
    d.transitions.length ||
    d.compositionGroups.length
  )
    throw new EditorError('EDITOR_FEATURE_UNSUPPORTED');
}

type Document = TimelineDocumentV1;
type Group = Document['compositionGroups'][number];
type Clip = Document['clips'][number];
type Timebase = { num: number; den: number };
export function editorFrame(pts: string, timebase: Timebase, fps: Timebase): bigint {
  const n = editorTime(pts) * BigInt(timebase.num) * BigInt(fps.num);
  const d = BigInt(timebase.den) * BigInt(fps.den);
  return (n + d - 1n) / d;
}
export function editorDuration(clip: Clip, timebase: Timebase, fps: Timebase): string {
  return checkedEditorTime(
    editorFrame(clip.sourceOutPTS, timebase, fps) - editorFrame(clip.sourceInPTS, timebase, fps),
  ).toString();
}

export function compositionItems(d: Document, g: Group): Record<string, unknown[]> {
  const clipIds = new Set(g.mapping.clips.map(([, id]) => id));
  const trackIds = new Set(g.mapping.tracks.map(([, id]) => id));
  const selected = (kind: keyof Group['mapping'], items: Array<{ id: string }>) => {
    const ids = new Set((g.mapping[kind] ?? []).map(([, id]) => id));
    return items.filter(
      (v) =>
        ids.has(v.id) ||
        ('compositionGroupId' in v && v.compositionGroupId === g.id) ||
        ('trackId' in v && trackIds.has(String(v.trackId))) ||
        ('clipIds' in v && (v.clipIds as string[]).some((id) => clipIds.has(id))) ||
        ('fromClipId' in v &&
          (clipIds.has(String(v.fromClipId)) ||
            ('toClipId' in v && clipIds.has(String(v.toClipId))))) ||
        ('dialogueSources' in v &&
          [
            ...(v as Document['ducking'][number]).dialogueSources,
            ...(v as Document['ducking'][number]).destinations,
          ].some((e) => (e.kind === 'clip' ? clipIds.has(e.id) : trackIds.has(e.id)))),
    );
  };
  return {
    clips: selected('clips', d.clips),
    tracks: selected('tracks', d.tracks),
    links: selected('links', d.linkedGroups),
    transitions: selected('transitions', d.transitions),
    markers: selected('markers', d.markers),
    ducking: selected('ducking', d.ducking),
    groups: [g, ...selected('groups', d.compositionGroups)],
  };
}
