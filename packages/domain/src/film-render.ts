import { FILM_LOUDNESS_COMPILER_VERSION } from './render-loudness';
import { FILM_SUBTITLE_COMPILER_VERSION, subtitlesForRender } from './subtitle-document';
import {
  EditorError,
  type FilmDocumentV1,
  type EditorAssemblyPin,
  type TimelineDocumentV1,
} from '../../contracts/src/studio-editor';
import {
  renderSourcePinSchema,
  type FilmRenderSpecV1,
  type FilmRenderPart,
  type FilmRenderSpan,
  type RenderSpecV1,
  type RenderTimelineSnapshot,
  type RenderSourcePin,
  type RenderOutputPreset,
  type RenderToolchainDescriptor,
  type RenderWindow,
} from '../../contracts/src/editor-render';
import { ImmutableEditorIdentity, normalizedRational } from './editor-canonical';
import { filmPinKey, filmSpans, filmProfileMismatches, validateFilmDocument } from './editor-film';
import { FILM_FINISHING_COMPILER_VERSION, filmJoinTransitions } from './audio-finishing';
import { renderFrameSample, editorTime } from './editor';

/** Largest candidate exercised by structural fixtures; never a readiness promise. */
export const FILM_STRUCTURAL_CANDIDATE_MAX = 2000;
/** Completion A1: readiness is capped by completed product evidence, separately from storage. */
export const FILM_PUBLISHED_RENDER_REF_LIMIT = 300;
export type FilmRenderRoot = Omit<
  RenderTimelineSnapshot,
  'document' | 'sourcePins' | 'ownerKind'
> & { ownerKind: 'film'; document: FilmDocumentV1; sourcePins: RenderSourcePin[] };
export type FilmSceneParts = {
  pin: EditorAssemblyPin;
  document: TimelineDocumentV1;
  parts: Array<{ spec: RenderSpecV1; digest: string }>;
};
export function filmPartRefId(spec: FilmRenderSpecV1, part: number) {
  const span = spec.spans.find(
    (s) => s.kind === 'scene' && [s.videoPart, s.bedPart, s.dialogueKeyPart].includes(part),
  );
  if (span?.kind !== 'scene') throw new EditorError('EDITOR_DOCUMENT_INVALID');
  return span.refId;
}
export function filmPartRefIds(spec: FilmRenderSpecV1) {
  const refs = new Map<number, string>();
  for (const span of spec.spans)
    if (span.kind === 'scene')
      for (const index of [span.videoPart, span.bedPart, span.dialogueKeyPart])
        if (index !== undefined && !refs.has(index)) refs.set(index, span.refId);
  return spec.parts.map((_part, index) => {
    const ref = refs.get(index);
    if (!ref) throw new EditorError('EDITOR_DOCUMENT_INVALID');
    return ref;
  });
}
export function filmHasDialogue(document: TimelineDocumentV1) {
  return document.clips.some(
    (c) =>
      !c.archived &&
      c.lanes.includes('audio') &&
      (c.audioRole === 'dialogue' ||
        document.tracks.some(
          (t) => t.id === c.trackId && !t.archived && t.audioRole === 'dialogue',
        )),
  );
}
/** Pure snapshot + already compiled Scene parts -> bounded immutable Film identity. No I/O. */
export function* prepareFilmRenderSpec(
  root: FilmRenderRoot,
  scenes: FilmSceneParts[],
  toolchain: RenderToolchainDescriptor,
  preset: RenderOutputPreset,
  qcProfileDigest: string,
  window: RenderWindow = {},
  phase: <T>(label: string, operation: () => T) => T = (_label, operation) => operation(),
  identities = new ImmutableEditorIdentity(),
): Generator<void, FilmRenderDraft, void> {
  const map = new Map(scenes.map((s) => [filmPinKey(s.pin), s]));
  const resolve = (pin: EditorAssemblyPin) => {
    const scene = map.get(filmPinKey(pin));
    if (!scene) throw new EditorError('EDITOR_SOURCE_UNAVAILABLE', [pin.timelineId]);
    return scene.document;
  };
  const d = validateFilmDocument(root.document, resolve);
  const reserved = d.markers.filter((m) => !m.archived && m.reservesTime);
  if (reserved.length)
    throw new EditorError(
      'EDITOR_DRAFT_INCOMPLETE',
      reserved.map((m) => m.id),
    );
  const mismatch = filmProfileMismatches(d.output, {
    ...d.output,
    width: preset.width,
    height: preset.height,
    fps: preset.fps,
    sampleRate: preset.sampleRate,
    fitPolicy: preset.fitPolicy,
  });
  if (mismatch.length) throw new EditorError('EDITOR_PROFILE_CONFLICT', mismatch);
  const model = filmSpans(d, resolve),
    end = model.at(-1)?.endFrame ?? '0';
  if (editorTime(end) <= 0n) throw new EditorError('EDITOR_RANGE_INVALID');
  if (window.outputRole && !['muxed', 'audio_bed'].includes(window.outputRole))
    throw new EditorError('EDITOR_FEATURE_UNSUPPORTED');
  if (
    window.renderRange &&
    (window.renderRange.startFrame !== '0' || window.renderRange.endFrame !== end)
  )
    throw new EditorError('EDITOR_FEATURE_UNSUPPORTED');
  const parts: FilmRenderPart[] = [],
    partSpecs: RenderSpecV1[] = [],
    indices = new Map<string, number>();
  const add = (scene: FilmSceneParts, role: FilmRenderPart['role']) => {
    const part = scene.parts.find((p) => p.spec.outputRole === role);
    if (!part) throw new EditorError('EDITOR_DOCUMENT_INVALID');
    if (part.spec.ownerScope !== 'scene') throw new EditorError('EDITOR_ASSEMBLY_CYCLE');
    for (const key of ['assemblyId', 'assemblyRevision', 'timelineId', 'timelineRevision'] as const)
      if (part.spec[key] !== scene.pin[key]) throw new EditorError('EDITOR_REVISION_CONFLICT');
    if (
      part.spec.contentId !== root.contentId ||
      part.spec.workspaceId !== root.workspaceId ||
      part.spec.projectId !== root.projectId
    )
      throw new EditorError('EDITOR_SCOPE_MISMATCH');
    let index = indices.get(part.digest);
    if (index === undefined) {
      if (
        phase('film.part.identity.verify', () => identities.identity(part.spec).digest) !==
        part.digest
      )
        throw new EditorError('EDITOR_DOCUMENT_INVALID');
      index = parts.length;
      indices.set(part.digest, index);
      parts.push({ digest: part.digest, role });
      partSpecs.push(part.spec);
    }
    return index;
  };
  const useKeys = d.ducking.some((r) => r.enabled && r.sceneDialogueRefIds?.length);
  const refsById = new Map(d.refs.map((ref) => [ref.refId, ref]));
  const spans: FilmRenderSpan[] = [];
  for (const span of model) {
    if (span.kind === 'placeholder') throw new EditorError('EDITOR_DRAFT_INCOMPLETE', [span.id]);
    if (span.kind === 'gap')
      spans.push({ kind: 'gap', startFrame: span.startFrame, endFrame: span.endFrame });
    else {
      const ref = refsById.get(span.id);
      if (!ref) throw new EditorError('EDITOR_DOCUMENT_INVALID');
      const scene = map.get(filmPinKey(ref.pin));
      if (!scene) throw new EditorError('EDITOR_SOURCE_UNAVAILABLE');
      spans.push({
        kind: 'scene',
        refId: ref.refId,
        startFrame: span.startFrame,
        endFrame: span.endFrame,
        videoPart: add(scene, 'video_only'),
        bedPart: add(scene, 'audio_bed'),
        ...(useKeys && filmHasDialogue(scene.document)
          ? { dialogueKeyPart: add(scene, 'dialogue_key') }
          : {}),
      });
    }
    yield;
  }
  const sources: RenderSpecV1['sources'] = d.clips
    .filter((c) => !c.archived)
    .map((clip) => {
      const pins = root.sourcePins.filter((p) => p.clipId === clip.id);
      if (pins.length !== 1) throw new EditorError('EDITOR_SOURCE_UNAVAILABLE', [clip.id]);
      const pin = renderSourcePinSchema.parse(pins[0]);
      if (
        !pin.available ||
        pin.segmentId !== clip.segmentId ||
        pin.segmentRevision !== clip.segmentRevision ||
        !pin.streams.some((s) => s.kind === 'audio' && clip.streams.includes(s.index))
      )
        throw new EditorError('EDITOR_SOURCE_UNAVAILABLE', [clip.id]);
      const { available: _available, ...identity } = pin;
      void _available;
      identity.streams = identity.streams
        .filter((s) => clip.streams.includes(s.index))
        .sort((a, b) => a.index - b.index);
      identity.sourceTimebase = normalizedRational(identity.sourceTimebase);
      identity.streams = identity.streams.map((s) => ({
        ...s,
        timebase: normalizedRational(s.timebase),
      }));
      return {
        ...identity,
        sourceRange: { inPTS: clip.sourceInPTS, outPTS: clip.sourceOutPTS },
        destinationRange: { startFrame: clip.startFrame, durationFrames: clip.durationFrames },
        frameMappingPolicy: 'first_frame_at_or_after' as const,
        lineageOrigin: clip.origin,
      };
    })
    .sort((a, b) => (a.clipId < b.clipId ? -1 : a.clipId > b.clipId ? 1 : 0));
  const { fps, ...output } = preset,
    { compilerVersion, ...toolIdentity } = toolchain;
  const settings = d.audioFinishing;
  const subtitles =
    window.outputRole === 'audio_bed'
      ? undefined
      : subtitlesForRender(
          d.subtitles,
          { filmTimelineId: root.timelineId, filmRevision: root.timelineRevision },
          fps,
          end,
        );
  const spec: FilmRenderSpecV1 = {
    schemaVersion: 1,
    specKind: 'film',
    workspaceId: root.workspaceId,
    projectId: root.projectId,
    contentId: root.contentId,
    ownerId: root.ownerId,
    ownerScope: 'film',
    rootOwnerKind: 'content',
    assemblyId: root.assemblyId,
    assemblyRevision: root.assemblyRevision,
    timelineId: root.timelineId,
    timelineRevision: root.timelineRevision,
    timelineDocumentDigest: identities.identity(d).digest,
    compilerVersion:
      window.outputRole !== 'audio_bed' && (output.normalizeLoudness || settings || subtitles)
        ? FILM_LOUDNESS_COMPILER_VERSION
        : subtitles
          ? FILM_SUBTITLE_COMPILER_VERSION
          : settings
            ? FILM_FINISHING_COMPILER_VERSION
            : compilerVersion,
    outputRole: window.outputRole === 'audio_bed' ? 'audio_bed' : 'muxed',
    output: {
      ...output,
      ...(settings || subtitles ? { normalizeLoudness: true } : {}),
      fpsNum: fps.num,
      fpsDen: fps.den,
      frameCount: end,
    },
    tracks: [...d.tracks]
      .sort((a, b) => a.order - b.order)
      .map((t) => ({
        ...t,
        clips: d.clips
          .filter((c) => !c.archived && c.trackId === t.id)
          .sort((a, b) =>
            editorTime(a.startFrame) < editorTime(b.startFrame)
              ? -1
              : editorTime(a.startFrame) > editorTime(b.startFrame)
                ? 1
                : a.id < b.id
                  ? -1
                  : a.id > b.id
                    ? 1
                    : 0,
          ),
      })),
    links: d.linkedGroups,
    compositionBuses: [],
    transitions: [],
    ducking: d.ducking,
    sources,
    toolchain: toolIdentity,
    renderRange: { startFrame: '0', endFrame: end },
    audioSpan: { startSample: '0', endSample: renderFrameSample(end, 48000, fps.num, fps.den) },
    qcProfileDigest,
    spans,
    parts,
    ...(subtitles ? { subtitles } : {}),
    ...(settings
      ? {
          filmJoins: filmJoinTransitions(model, settings, fps),
        }
      : {}),
  };
  // Conservative local scratch + parts + final estimate, never a paid/provider estimate.
  const seconds = (editorTime(end) * BigInt(fps.den) + BigInt(fps.num) - 1n) / BigInt(fps.num);
  const partSeconds = partSpecs.reduce(
    (n, p) =>
      n +
      (editorTime(p.output.frameCount) * BigInt(p.output.fpsDen) + BigInt(p.output.fpsNum) - 1n) /
        BigInt(p.output.fpsNum),
    0n,
  );
  const estimatedDiskBytes = String(2n * (seconds * 2400000n + partSeconds * 2400000n));
  return { spec, partSpecs, estimatedDiskBytes };
}

export type FilmRenderDraft = {
  spec: FilmRenderSpecV1;
  partSpecs: RenderSpecV1[];
  estimatedDiskBytes: string;
};
export function finishFilmRenderSpec(
  draft: FilmRenderDraft,
  identities = new ImmutableEditorIdentity(),
  phase: <T>(label: string, operation: () => T) => T = (_label, operation) => operation(),
) {
  const identity = phase('film.canonical', () => identities.identity(draft.spec));
  if (identity.bytes.length > 1048576) throw new EditorError('EDITOR_DOCUMENT_LIMIT');
  return {
    ...draft,
    canonicalBytes: identity.bytes,
    digest: identity.digest,
    canonicalIdentity: identity,
  };
}
export function buildFilmRenderSpec(...args: Parameters<typeof prepareFilmRenderSpec>) {
  const steps = prepareFilmRenderSpec(...args);
  let result = steps.next();
  while (!result.done) result = steps.next();
  return finishFilmRenderSpec(result.value, args[7], args[6]);
}
