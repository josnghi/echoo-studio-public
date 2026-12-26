import { linkedGroupAlignment, sameLinkedSourceTime } from './editor-linked-group';
import {
  resolveVideoTransitionPreset,
  type VideoTransitionParameters,
} from './editor-video-transitions';
import {
  EditorError,
  editorOperationSchema,
  type EditorOperation,
  type TimelineDocumentV1,
} from '../../contracts/src/studio-editor';
import {
  checkedEditorTime,
  convertEditorTicks,
  editorTime,
  editorDuration,
  renderFrameSample,
  validateTimelineDocument,
} from './editor';
import { setEditorOutputProfile } from './editor-output-profile';
import {
  cleanupComposition,
  pruneCompositionMappings,
  synchronizeCompositionOffsets,
} from './editor-composition';
import { cleanupAudioReferences } from './editor-audio-cleanup';
import { shiftReservedMarkers } from './editor-reservations';

type Clip = TimelineDocumentV1['clips'][number];
type Track = TimelineDocumentV1['tracks'][number];
type Timebase = { num: number; den: number };
export { editorFrame, editorDuration } from './editor';
export function assertEditorCoreFeatures(d: TimelineDocumentV1): void {
  for (const c of d.clips) {
    if (c.speed.num !== 1 || c.speed.den !== 1) throw new EditorError('EDITOR_FEATURE_UNSUPPORTED');
  }
}
const unsupported = new Set([
  'setGain',
  'setMute',
  'setFade',
  'createDraftFromShotOrder',
  'applyProposal',
  'modifyProposal',
  'rejectProposal',
  'promoteDraft',
  'importMedia',
]);
export function parseEditorOperations(raw: Array<Record<string, unknown>>): EditorOperation[] {
  return raw.map((value) => {
    if (
      value.kind === 'setTransition' &&
      (value.transition as { kind?: unknown } | undefined)?.kind === 'video' &&
      !resolveVideoTransitionPreset(
        (value.transition as { presetId: string }).presetId,
        (value.transition as { presetVersion: number }).presetVersion,
        (value.transition as { parameters: VideoTransitionParameters }).parameters,
      )
    )
      throw new EditorError('EDITOR_FEATURE_UNSUPPORTED');
    if (unsupported.has(String(value.kind))) throw new EditorError('EDITOR_FEATURE_UNSUPPORTED');
    const parsed = editorOperationSchema.safeParse(value);
    if (!parsed.success) {
      const path = parsed.error.issues[0]?.path.map(String) ?? [];
      throw new EditorError(
        value.kind === 'setTransition' &&
          parsed.error.issues.some((i) =>
            i.path.some((v) =>
              [
                'durationSamples',
                'fromHandleSamples',
                'toHandleSamples',
                'durationFrames',
                'fromHandleFrames',
                'toHandleFrames',
              ].includes(String(v)),
            ),
          )
          ? 'EDITOR_HANDLE_TOO_SHORT'
          : value.kind === 'setOutputProfile'
            ? 'EDITOR_PROFILE_CONFLICT'
            : value.kind === 'setFit'
              ? 'EDITOR_GEOMETRY_INVALID'
              : value.kind === 'setMix' || value.kind === 'setTrackState'
                ? path.some((v) => v === 'fades' || v === 'opacityFades')
                  ? 'EDITOR_FADE_INVALID'
                  : 'EDITOR_MIX_INVALID'
                : value.kind === 'setDucking'
                  ? 'EDITOR_MIX_INVALID'
                  : 'EDITOR_DOCUMENT_INVALID',
      );
    }
    return parsed.data;
  });
}
/** Pure whole-batch simulation. The caller supplies pinned source timebases and stable child ids. */
export function simulateEditorCommands(
  before: TimelineDocumentV1,
  operations: EditorOperation[],
  timebase: (clip: Clip) => Timebase,
  allocate: (clipId: string, operationIndex: number, side: number) => string,
  replacement?: (
    current: Clip,
    segmentId: string,
    revision: number,
  ) => { inPTS: string; outPTS: string; timebase: Timebase; streams: number[] },
  compose?: (
    document: TimelineDocumentV1,
    operation: Extract<EditorOperation, { kind: 'insertAssemblyRevision' | 'updateFromShot' }>,
    index: number,
  ) => TimelineDocumentV1,
): {
  document: TimelineDocumentV1;
  allocated: Array<{ splitFromClipId: string; clipIds: [string, string] }>;
} {
  const d = structuredClone(before);
  const cleansComposition = operations.some((op) =>
    ['delete', 'rippleDelete', 'archiveTrack'].includes(op.kind),
  );
  const allocated: Array<{ splitFromClipId: string; clipIds: [string, string] }> = [];
  const end = (c: Clip) => editorTime(c.startFrame) + editorTime(c.durationFrames);
  const track = (id: string): Track => {
    const t = d.tracks.find((t) => t.id === id && !t.archived);
    if (!t) throw new EditorError('EDITOR_NOT_FOUND');
    return t;
  };
  const clip = (id: string): Clip => {
    const c = d.clips.find((c) => c.id === id && !c.archived);
    if (!c) throw new EditorError('EDITOR_NOT_FOUND');
    return c;
  };
  const linked = (ids: string[]): Clip[] => {
    const result = new Map(ids.map((id) => [id, clip(id)]));
    for (const c of result.values()) {
      if (c.linkedGroupId)
        for (const id of d.linkedGroups.find((g) => g.id === c.linkedGroupId)?.clipIds ?? [])
          result.set(id, clip(id));
    }
    return [...result.values()];
  };
  const editable = (clips: Clip[]) => {
    for (const c of linked(clips.map((c) => c.id)))
      if (c.locked || track(c.trackId).locked) throw new EditorError('EDITOR_TRACK_LOCKED');
  };
  const trackEditable = (id: string) => {
    const t = track(id);
    if (t.locked) throw new EditorError('EDITOR_TRACK_LOCKED');
    return t;
  };
  const sameSet = (a: string[], b: string[]) =>
    a.length === new Set(a).size && a.length === b.length && a.every((id) => b.includes(id));
  const explicitGroup = (ids: string[], explicit: string[]) => {
    const all = linked(ids);
    editable(all);
    if (
      !sameSet(
        explicit,
        all.map((c) => c.id),
      )
    )
      throw new EditorError('EDITOR_RIPPLE_SCOPE_REQUIRED');
    return all;
  };
  const remove = (clips: Clip[]) => {
    if (!clips.length) {
      if (cleansComposition) cleanupComposition(d);
      return;
    }
    editable(clips);
    const removed = new Set(clips.map((c) => c.id));
    d.clips = d.clips.filter((c) => !removed.has(c.id));
    for (const group of d.linkedGroups)
      group.clipIds = group.clipIds.filter((id) => !removed.has(id));
    const singletons = d.linkedGroups.filter((g) => g.clipIds.length < 2);
    for (const c of d.clips)
      if (singletons.some((g) => g.id === c.linkedGroupId)) {
        c.linkedGroupId = null;
        c.revision++;
      }
    d.linkedGroups = d.linkedGroups.filter((g) => g.clipIds.length >= 2);
    if (cleansComposition) cleanupComposition(d);
  };
  const shift = (
    ids: string[],
    from: bigint,
    delta: bigint,
    excluded: Set<string> = new Set(),
    reservedMarkerIds: string[] = [],
    intervalStart = from,
  ) => {
    if (new Set(ids).size !== ids.length) throw new EditorError('EDITOR_RIPPLE_SCOPE_REQUIRED');
    ids.forEach(trackEditable);
    const shifted = d.clips.filter(
      (c) =>
        !c.archived &&
        ids.includes(c.trackId) &&
        editorTime(c.startFrame) >= from &&
        !excluded.has(c.id),
    );
    editable(shifted);
    const shiftedIds = new Set(shifted.map((c) => c.id));
    if (linked(shifted.map((c) => c.id)).some((c) => !shiftedIds.has(c.id)))
      throw new EditorError('EDITOR_RIPPLE_SCOPE_REQUIRED');
    if (delta !== 0n) shiftReservedMarkers(d, from, delta, reservedMarkerIds, intervalStart);
    for (const c of shifted) {
      c.startFrame = checkedEditorTime(editorTime(c.startFrame) + delta).toString();
      c.revision++;
    }
  };
  for (const [index, op] of operations.entries()) {
    switch (op.kind) {
      case 'setOutputProfile':
        setEditorOutputProfile(d, op);
        break;
      case 'insertAssemblyRevision':
      case 'updateFromShot': {
        if (!compose) throw new EditorError('EDITOR_FEATURE_UNSUPPORTED');
        Object.assign(d, compose(d, op, index));
        break;
      }
      case 'addTrack':
        if (
          d.tracks.some((t) => t.id === op.track.id) ||
          op.track.archived ||
          op.track.revision !== 1
        )
          throw new EditorError('EDITOR_DOCUMENT_INVALID');
        d.tracks.push(structuredClone(op.track));
        break;
      case 'setTrackState': {
        const t = track(op.trackId);
        if (
          [...Object.values(op.fades), ...Object.values(op.opacityFades)].some(
            (f) => f && f.unit !== 'frames',
          )
        )
          throw new EditorError('EDITOR_FADE_INVALID');
        Object.assign(t, {
          gainDb: op.gainDb,
          muted: op.muted,
          fades: structuredClone(op.fades),
          opacityFades: structuredClone(op.opacityFades),
          audioRole: op.audioRole,
        });
        t.locked = op.locked;
        t.enabled = op.enabled;
        t.revision++;
        break;
      }
      case 'replaceTake': {
        const c = clip(op.clipId);
        const alignment = linkedGroupAlignment(d, c.id, timebase);
        if (alignment.state === 'diverged' || alignment.state === 'unresolved')
          throw new EditorError('EDITOR_LINKED_GROUP_DIVERGED');
        const members = alignment.state === 'aligned' ? alignment.members : [c];
        editable(members);
        if (!replacement) throw new EditorError('EDITOR_FEATURE_UNSUPPORTED');
        const source = replacement(c, op.segmentId, op.segmentRevision);
        const plans = members.map((member) => {
          const next =
            member.id === c.id ? source : replacement(member, op.segmentId, op.segmentRevision);
          const inPTS =
            alignment.state === 'single'
              ? op.sourceInPTS
              : convertEditorTicks(op.sourceInPTS, source.timebase, next.timebase);
          const span = convertEditorTicks(
            member.durationFrames,
            { num: d.output.fps.den, den: d.output.fps.num },
            next.timebase,
          );
          if (
            alignment.state === 'aligned' &&
            (!sameLinkedSourceTime(inPTS, next.timebase, op.sourceInPTS, source.timebase) ||
              !sameLinkedSourceTime(span, next.timebase, member.durationFrames, {
                num: d.output.fps.den,
                den: d.output.fps.num,
              }))
          )
            throw new EditorError('EDITOR_SOURCE_UNAVAILABLE');
          const sourceOut = checkedEditorTime(editorTime(inPTS) + editorTime(span));
          if (editorTime(inPTS) < editorTime(next.inPTS) || sourceOut > editorTime(next.outPTS))
            throw new EditorError('EDITOR_REPLACEMENT_TOO_SHORT');
          // Preserve adjacent transition settings and require their allocated handles as well
          // as the selected source span.
          for (const tr of d.transitions) {
            const handle =
              tr.fromClipId === member.id ? 'out' : tr.toClipId === member.id ? 'in' : null;
            if (!handle) continue;
            const ticks = convertEditorTicks(
              tr.kind === 'video'
                ? handle === 'out'
                  ? tr.fromHandleFrames
                  : tr.toHandleFrames
                : handle === 'out'
                  ? tr.fromHandleSamples
                  : tr.toHandleSamples,
              tr.kind === 'video'
                ? { num: d.output.fps.den, den: d.output.fps.num }
                : { num: 1, den: d.output.sampleRate },
              next.timebase,
            );
            if (
              handle === 'out'
                ? sourceOut + editorTime(ticks) > editorTime(next.outPTS)
                : editorTime(inPTS) - editorTime(ticks) < editorTime(next.inPTS)
            )
              throw new EditorError('EDITOR_REPLACEMENT_TOO_SHORT');
          }
          if (member.streams.some((s) => !next.streams.includes(s)))
            throw new EditorError('EDITOR_SOURCE_UNAVAILABLE');
          return { member, inPTS, sourceOut };
        });
        // Resolve and validate every partner before writing any member, even in this pure clone.
        for (const { member, inPTS, sourceOut } of plans)
          Object.assign(member, {
            segmentId: op.segmentId,
            segmentRevision: op.segmentRevision,
            sourceInPTS: inPTS,
            sourceOutPTS: sourceOut.toString(),
            revision: member.revision + 1,
          });
        break;
      }
      case 'setTransition': {
        const tr = op.transition;
        if (d.transitions.some((old) => old.id === tr.id && old.kind !== tr.kind))
          throw new EditorError('EDITOR_FEATURE_UNSUPPORTED');
        if (tr.kind === 'video') {
          if (!resolveVideoTransitionPreset(tr.presetId, tr.presetVersion, tr.parameters))
            throw new EditorError('EDITOR_FEATURE_UNSUPPORTED');
          const a = clip(tr.fromClipId),
            b = clip(tr.toClipId);
          editable([a, b]);
          if (
            a.id === b.id ||
            !a.lanes.includes('video') ||
            !b.lanes.includes('video') ||
            end(a) !== editorTime(b.startFrame) ||
            !(
              a.trackId === b.trackId ||
              (a.compositionGroupId !== null &&
                b.compositionGroupId !== null &&
                a.compositionGroupId !== b.compositionGroupId)
            )
          )
            throw new EditorError('EDITOR_DOCUMENT_INVALID');
          const dur = editorTime(tr.durationFrames),
            L = dur / 2n,
            R = dur - L;
          if (
            dur <= 0n ||
            editorTime(tr.fromHandleFrames) < dur ||
            editorTime(tr.toHandleFrames) < dur ||
            dur > editorTime(a.durationFrames) ||
            dur > editorTime(b.durationFrames) ||
            L > editorTime(b.startFrame)
          )
            throw new EditorError('EDITOR_HANDLE_TOO_SHORT');
          for (const other of d.transitions) {
            if (
              other.kind !== 'video' ||
              other.id === tr.id ||
              (other.fromClipId === a.id && other.toClipId === b.id)
            )
              continue;
            const n = editorTime(other.durationFrames);
            if (
              (other.toClipId === a.id && n - n / 2n + L > editorTime(a.durationFrames)) ||
              (other.fromClipId === b.id && R + n / 2n > editorTime(b.durationFrames))
            )
              throw new EditorError('EDITOR_HANDLE_TOO_SHORT');
          }
          if (
            editorTime(b.sourceInPTS) <
            editorTime(
              convertEditorTicks(
                String(L),
                { num: d.output.fps.den, den: d.output.fps.num },
                timebase(b),
              ),
            )
          )
            throw new EditorError('EDITOR_HANDLE_TOO_SHORT');
          d.transitions = d.transitions.filter(
            (t) =>
              !(
                t.kind === 'video' &&
                (t.id === tr.id || (t.fromClipId === a.id && t.toClipId === b.id))
              ),
          );
          d.transitions.push(structuredClone(tr));
          break;
        }
        const a = clip(tr.fromClipId),
          b = clip(tr.toClipId);
        editable([a, b]);
        if (
          a.id === b.id ||
          !a.lanes.includes('audio') ||
          !b.lanes.includes('audio') ||
          end(a) !== editorTime(b.startFrame) ||
          !(
            a.trackId === b.trackId ||
            (a.compositionGroupId !== null &&
              b.compositionGroupId !== null &&
              a.compositionGroupId !== b.compositionGroupId)
          )
        )
          throw new EditorError('EDITOR_DOCUMENT_INVALID');
        const dur = editorTime(tr.durationSamples),
          pre = dur / 2n;
        const tb = timebase(b);
        if (
          dur === 0n ||
          editorTime(tr.fromHandleSamples) < dur ||
          editorTime(tr.toHandleSamples) < dur ||
          [a, b].some(
            (c) =>
              dur >
              BigInt(
                renderFrameSample(
                  c.durationFrames,
                  d.output.sampleRate,
                  d.output.fps.num,
                  d.output.fps.den,
                ),
              ),
          ) ||
          (editorTime(b.sourceInPTS) * BigInt(tb.num) * BigInt(d.output.sampleRate)) /
            BigInt(tb.den) <
            pre ||
          BigInt(
            renderFrameSample(
              b.startFrame,
              d.output.sampleRate,
              d.output.fps.num,
              d.output.fps.den,
            ),
          ) < pre
        )
          throw new EditorError('EDITOR_HANDLE_TOO_SHORT');
        d.transitions = d.transitions.filter(
          (old) =>
            old.id !== tr.id &&
            !(old.kind === 'audio_crossfade' && old.fromClipId === a.id && old.toClipId === b.id),
        );
        d.transitions.push(structuredClone(tr));
        break;
      }
      case 'removeTransition': {
        const tr = d.transitions.find((t) => t.id === op.transitionId);
        if (!tr) throw new EditorError('EDITOR_NOT_FOUND', [op.transitionId]);
        if (
          tr.kind === 'video' &&
          !resolveVideoTransitionPreset(tr.presetId, tr.presetVersion, tr.parameters)
        )
          throw new EditorError('EDITOR_FEATURE_UNSUPPORTED');
        editable([clip(tr.fromClipId), clip(tr.toClipId)]);
        d.transitions = d.transitions.filter((t) => t !== tr);
        break;
      }
      case 'setMix':
      case 'setAudioRole': {
        const target = op.target.kind === 'clip' ? clip(op.target.id) : trackEditable(op.target.id);
        if (op.target.kind === 'clip') editable([clip(op.target.id)]);
        if (op.kind === 'setMix') {
          if (
            Object.values(op.mix.fades).some((f) => f && f.unit !== 'frames') ||
            Object.values(op.mix.opacityFades).some((f) => f && f.unit !== 'frames')
          )
            throw new EditorError('EDITOR_FADE_INVALID');
          Object.assign(target, structuredClone(op.mix));
        } else target.audioRole = op.audioRole;
        target.revision++;
        break;
      }
      case 'setDucking': {
        if (op.route.sceneDialogueRefIds !== undefined)
          throw new EditorError('EDITOR_FEATURE_UNSUPPORTED');
        for (const end of [...op.route.dialogueSources, ...op.route.destinations]) {
          if (end.kind === 'clip') editable([clip(end.id)]);
          else trackEditable(end.id);
        }
        const index = d.ducking.findIndex((r) => r.id === op.route.id);
        if (index < 0) d.ducking.push(structuredClone(op.route));
        else d.ducking[index] = structuredClone(op.route);
        break;
      }
      case 'setFit': {
        const c = clip(op.clipId);
        editable([c]);
        c.fit = structuredClone(op.fit);
        c.revision++;
        break;
      }
      case 'addMarker':
        if (
          d.markers.some((m) => m.id === op.marker.id) ||
          op.marker.revision !== 1 ||
          op.marker.archived
        )
          throw new EditorError('EDITOR_DOCUMENT_INVALID');
        d.markers.push(structuredClone(op.marker));
        break;
      case 'updateMarker': {
        const m = d.markers.find((m) => m.id === op.marker.id && !m.archived);
        if (!m) throw new EditorError('EDITOR_NOT_FOUND');
        if (m.revision !== op.expectedItemRevision || op.marker.revision !== m.revision + 1)
          throw new EditorError('EDITOR_REVISION_CONFLICT');
        if (m.category === 'qc' || op.marker.category === 'qc' || op.marker.archived)
          throw new EditorError('EDITOR_DOCUMENT_INVALID');
        Object.assign(m, structuredClone(op.marker));
        break;
      }
      case 'archiveMarker': {
        const m = d.markers.find((m) => m.id === op.markerId && !m.archived);
        if (!m) throw new EditorError('EDITOR_NOT_FOUND');
        if (m.revision !== op.expectedItemRevision)
          throw new EditorError('EDITOR_REVISION_CONFLICT');
        if (m.category === 'qc') throw new EditorError('EDITOR_DOCUMENT_INVALID');
        m.archived = true;
        m.revision++;
        break;
      }
      case 'reorderTracks': {
        if (
          !sameSet(
            op.trackIds,
            d.tracks.map((t) => t.id),
          )
        )
          throw new EditorError('EDITOR_ORDER_INVALID');
        for (const [order, id] of op.trackIds.entries()) {
          const t = d.tracks.find((t) => t.id === id);
          if (!t) throw new EditorError('EDITOR_ORDER_INVALID');
          if (t.order !== order) {
            if (t.locked) throw new EditorError('EDITOR_TRACK_LOCKED');
            t.order = order;
            t.revision++;
          }
        }
        break;
      }
      case 'archiveTrack': {
        const t = trackEditable(op.trackId);
        const contained = d.clips.filter((c) => c.trackId === t.id);
        if (
          !sameSet(
            op.removeClipIds,
            contained.map((c) => c.id),
          )
        )
          throw new EditorError('EDITOR_TRACK_NOT_EMPTY');
        const group = linked(contained.filter((c) => !c.archived).map((c) => c.id));
        if (group.some((c) => c.trackId !== t.id))
          throw new EditorError('EDITOR_RIPPLE_SCOPE_REQUIRED');
        remove(contained);
        t.archived = true;
        t.revision++;
        break;
      }
      case 'insert': {
        const c = structuredClone(op.clip);
        trackEditable(c.trackId);
        if (d.clips.some((old) => old.id === c.id) || c.revision !== 1 || c.archived || c.locked)
          throw new EditorError('EDITOR_DOCUMENT_INVALID');
        if (op.mode === 'insert') {
          if (!op.rippleTrackIds.includes(c.trackId) || op.overwriteClipIds.length)
            throw new EditorError('EDITOR_RIPPLE_SCOPE_REQUIRED');
          shift(op.rippleTrackIds, editorTime(c.startFrame), editorTime(c.durationFrames));
        } else {
          if (op.rippleTrackIds.length) throw new EditorError('EDITOR_RIPPLE_SCOPE_REQUIRED');
          const overlapping = d.clips.filter(
            (old) =>
              !old.archived &&
              old.trackId === c.trackId &&
              editorTime(old.startFrame) < end(c) &&
              end(old) > editorTime(c.startFrame),
          );
          const affected = linked(overlapping.map((c) => c.id));
          editable(affected);
          if (
            overlapping.some((c) => !op.overwriteClipIds.includes(c.id)) ||
            op.overwriteClipIds.some((id) => !affected.some((c) => c.id === id))
          )
            throw new EditorError('EDITOR_OVERLAP');
          if (
            !sameSet(
              op.overwriteClipIds,
              affected.map((c) => c.id),
            )
          )
            throw new EditorError('EDITOR_RIPPLE_SCOPE_REQUIRED');
          remove(affected);
        }
        d.clips.push(c);
        if (c.linkedGroupId) {
          const g = d.linkedGroups.find((g) => g.id === c.linkedGroupId);
          if (g) {
            editable(g.clipIds.map(clip));
            g.clipIds.push(c.id);
          } else d.linkedGroups.push({ id: c.linkedGroupId, clipIds: [c.id] });
        }
        break;
      }
      case 'trim': {
        const target = clip(op.clipId),
          all = linked([target.id]);
        editable(all);
        if (op.rippleTrackIds.length && all.some((c) => !op.rippleTrackIds.includes(c.trackId)))
          throw new EditorError('EDITOR_RIPPLE_SCOPE_REQUIRED');
        if (
          (op.edge === 'in' && op.sourceOutPTS !== target.sourceOutPTS) ||
          (op.edge === 'out' && op.sourceInPTS !== target.sourceInPTS)
        )
          throw new EditorError('EDITOR_RANGE_INVALID');
        const oldEnd = end(target),
          oldDuration = editorTime(target.durationFrames);
        const delta =
          editorTime(op.edge === 'in' ? op.sourceInPTS : op.sourceOutPTS) -
          editorTime(op.edge === 'in' ? target.sourceInPTS : target.sourceOutPTS);
        for (const c of all) {
          const ticks = convertEditorTicks(
            (delta < 0n ? -delta : delta).toString(),
            timebase(target),
            timebase(c),
          );
          const change = BigInt(ticks) * (delta < 0n ? -1n : 1n);
          const field = op.edge === 'in' ? 'sourceInPTS' : 'sourceOutPTS';
          c[field] = checkedEditorTime(editorTime(c[field]) + change).toString();
          const duration = editorDuration(c, timebase(c), d.output.fps);
          if (op.edge === 'in' && !op.rippleTrackIds.length)
            c.startFrame = checkedEditorTime(end(c) - BigInt(duration)).toString();
          c.durationFrames = duration;
          c.revision++;
        }
        if (op.rippleTrackIds.length)
          shift(
            op.rippleTrackIds,
            oldEnd,
            editorTime(target.durationFrames) - oldDuration,
            new Set(all.map((c) => c.id)),
          );
        break;
      }
      case 'split': {
        const all = linked([op.clipId]);
        editable(all);
        const frame = editorTime(op.frame),
          replacements = new Map<string, [string, string]>();
        const oldGroups = structuredClone(d.linkedGroups);
        for (const c of all) {
          const offset = frame - editorTime(c.startFrame);
          if (offset <= 0n || frame >= end(c)) throw new EditorError('EDITOR_SPLIT_AT_EDGE');
          const ticks = convertEditorTicks(
            offset.toString(),
            { num: d.output.fps.den, den: d.output.fps.num },
            timebase(c),
          );
          const boundary = checkedEditorTime(editorTime(c.sourceInPTS) + BigInt(ticks)).toString();
          const left = structuredClone(c),
            right = structuredClone(c);
          const ids: [string, string] = [allocate(c.id, index, 0), allocate(c.id, index, 1)];
          left.id = ids[0];
          right.id = ids[1];
          left.revision = right.revision = 1;
          left.splitFromClipId = right.splitFromClipId = c.id;
          left.sourceOutPTS = boundary;
          right.sourceInPTS = boundary;
          left.durationFrames = offset.toString();
          right.durationFrames = (end(c) - frame).toString();
          right.startFrame = frame.toString();
          d.clips = d.clips.filter((old) => old.id !== c.id);
          d.clips.push(left, right);
          replacements.set(c.id, ids);
          allocated.push({ splitFromClipId: c.id, clipIds: ids });
        }
        for (const group of oldGroups.filter((g) => g.clipIds.some((id) => replacements.has(id)))) {
          d.linkedGroups = d.linkedGroups.filter((g) => g.id !== group.id);
          for (const side of [0, 1] as const) {
            const groupId = allocate(group.id, index, side);
            const clipIds = group.clipIds.map((id) => {
              const pair = replacements.get(id);
              if (!pair) throw new EditorError('EDITOR_DOCUMENT_INVALID');
              return pair[side];
            });
            d.linkedGroups.push({ id: groupId, clipIds });
            for (const c of d.clips) if (clipIds.includes(c.id)) c.linkedGroupId = groupId;
          }
        }
        break;
      }
      case 'move': {
        const all = explicitGroup(
          op.moves.map((m) => m.clipId),
          op.linkedClipIds,
        );
        if (
          !sameSet(
            op.moves.map((m) => m.clipId),
            all.map((c) => c.id),
          )
        )
          throw new EditorError('EDITOR_RIPPLE_SCOPE_REQUIRED');
        for (const group of d.linkedGroups.filter((g) =>
          g.clipIds.some((id) => op.moves.some((m) => m.clipId === id)),
        )) {
          const deltas = group.clipIds.map((id) => {
            const move = op.moves.find((m) => m.clipId === id);
            if (!move) throw new EditorError('EDITOR_RIPPLE_SCOPE_REQUIRED');
            return editorTime(move.startFrame) - editorTime(clip(id).startFrame);
          });
          if (deltas.some((delta) => delta !== deltas[0]))
            throw new EditorError('EDITOR_RIPPLE_SCOPE_REQUIRED');
        }
        for (const m of op.moves) {
          trackEditable(m.trackId);
          const c = clip(m.clipId);
          c.trackId = m.trackId;
          c.startFrame = m.startFrame;
          c.revision++;
        }
        const delta = editorTime(op.rippleDeltaFrames, true);
        if (
          delta !== 0n &&
          (!op.rippleTrackIds.length || all.some((c) => !op.rippleTrackIds.includes(c.trackId)))
        )
          throw new EditorError('EDITOR_RIPPLE_SCOPE_REQUIRED');
        shift(
          op.rippleTrackIds,
          editorTime(op.rippleFromFrame),
          delta,
          new Set(all.map((c) => c.id)),
        );
        break;
      }
      case 'delete':
      case 'rippleDelete': {
        const interval = op.kind === 'rippleDelete' ? op : op.interval;
        let selected = op.clipIds;
        if (!selected && interval) {
          const start = editorTime(interval.startFrame),
            finish = editorTime(interval.endFrame);
          if (finish <= start || new Set(interval.trackIds).size !== interval.trackIds.length)
            throw new EditorError('EDITOR_RIPPLE_SCOPE_REQUIRED');
          interval.trackIds.forEach(trackEditable);
          const touched = d.clips.filter(
            (c) =>
              !c.archived &&
              interval.trackIds.includes(c.trackId) &&
              editorTime(c.startFrame) < finish &&
              end(c) > start,
          );
          editable(touched);
          if (touched.some((c) => editorTime(c.startFrame) < start || end(c) > finish))
            throw new EditorError('EDITOR_RIPPLE_SCOPE_REQUIRED');
          selected = touched.map((c) => c.id);
        }
        if (!selected?.length) throw new EditorError('EDITOR_RIPPLE_SCOPE_REQUIRED');
        const all = explicitGroup(selected, op.linkedClipIds);
        if (op.kind === 'rippleDelete') {
          const start = editorTime(op.startFrame),
            finish = editorTime(op.endFrame);
          if (
            finish <= start ||
            new Set(op.trackIds).size !== op.trackIds.length ||
            all.some(
              (c) =>
                !op.trackIds.includes(c.trackId) ||
                editorTime(c.startFrame) < start ||
                end(c) > finish,
            )
          )
            throw new EditorError('EDITOR_RIPPLE_SCOPE_REQUIRED');
          // A scoped track is either exactly covered by the explicit selection, or entirely
          // empty over the interval. Partial coverage still requires an explicit split first.
          let covered = 0;
          for (const id of op.trackIds) {
            trackEditable(id);
            const intervals = all
              .filter((c) => c.trackId === id)
              .sort((a, b) => (editorTime(a.startFrame) < editorTime(b.startFrame) ? -1 : 1));
            if (!intervals.length) {
              if (
                d.clips.some(
                  (c) =>
                    !c.archived &&
                    c.trackId === id &&
                    editorTime(c.startFrame) < finish &&
                    end(c) > start,
                )
              )
                throw new EditorError('EDITOR_RIPPLE_SCOPE_REQUIRED');
              continue;
            }
            let at = start;
            for (const c of intervals) {
              if (editorTime(c.startFrame) !== at)
                throw new EditorError('EDITOR_RIPPLE_SCOPE_REQUIRED');
              at = end(c);
            }
            if (at !== finish) throw new EditorError('EDITOR_RIPPLE_SCOPE_REQUIRED');
            covered++;
          }
          if (!covered) throw new EditorError('EDITOR_RIPPLE_SCOPE_REQUIRED');
          remove(all);
          shift(
            op.trackIds.filter((id) => d.tracks.some((t) => t.id === id)),
            finish,
            start - finish,
            new Set(),
            op.reservedMarkerIds,
            start,
          );
        } else remove(all);
        break;
      }
      case 'undo':
      case 'redo':
      case 'restoreRevision':
        throw new EditorError('EDITOR_HISTORY_CONFLICT');
      case 'setFilmSubtitles':
      case 'reconformFilmSubtitles':
      case 'setFilmAudioFinishing':
      case 'insertSceneRef':
      case 'removeSceneRef':
      case 'moveSceneRef':
      case 'updateSceneRefPin':
      case 'replaceSceneRef':
      case 'addFilmPlaceholder':
      case 'replaceFilmPlaceholder':
      case 'resizeFilmPlaceholder':
        throw new EditorError('EDITOR_FEATURE_UNSUPPORTED');
    }
    if (
      [
        'delete',
        'rippleDelete',
        'archiveTrack',
        'trim',
        'move',
        'split',
        'insert',
        'updateFromShot',
      ].includes(op.kind)
    )
      cleanupAudioReferences(d);
  }
  synchronizeCompositionOffsets(before, d);
  if (cleansComposition) cleanupComposition(d);
  else pruneCompositionMappings(d);
  const document = validateEditorCoreDocument(d);
  return { document, allocated };
}

export function validateEditorCoreDocument(d: TimelineDocumentV1): TimelineDocumentV1 {
  assertEditorCoreFeatures(d);
  const document = validateTimelineDocument(d);
  for (const t of document.tracks) {
    const active = document.clips
      .filter((c) => !c.archived && c.trackId === t.id)
      .sort((a, b) => (editorTime(a.startFrame) < editorTime(b.startFrame) ? -1 : 1));
    for (let i = 1; i < active.length; i++) {
      const previous = active[i - 1],
        current = active[i];
      if (
        previous &&
        current &&
        editorTime(previous.startFrame) + editorTime(previous.durationFrames) >
          editorTime(current.startFrame)
      )
        throw new EditorError('EDITOR_OVERLAP');
    }
  }
  return document;
}
