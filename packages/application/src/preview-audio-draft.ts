import type { StudioEditorService } from './studio-editor';
import {
  EditorError,
  isFilmDocument,
  type EditorAssemblyPin,
  type EditorRecord,
  type TimelineDocumentV1,
} from '../../contracts/src/studio-editor';
import type {
  RenderOutputPreset,
  RenderToolchainDescriptor,
  RenderWindow,
  FilmRenderSpecV1,
  RenderSpecV1,
} from '../../contracts/src/editor-render';
import { timelineExtent } from '../../domain/src/editor';
import { validateEditorCoreDocument } from '../../domain/src/editor-commands';
import {
  filmAudioDocument,
  filmExtent,
  filmPinKey,
  filmSpans,
  validateFilmDocument,
} from '../../domain/src/editor-film';
import { editorSha256 } from '../../domain/src/editor-canonical';
import { previewAudioPlan } from '../../domain/src/preview-audio-plan';

/** Ephemeral preview projection only. Original records and all export builders remain immutable.
 * Removing reservation metadata on the copy allows graph validation; the original authored extent
 * is passed explicitly, so reservations contribute silence rather than invented media. */
export async function readDraftPreviewAudioPlan(
  editor: StudioEditorService,
  pin: EditorAssemblyPin,
  toolchain: RenderToolchainDescriptor,
  preset: RenderOutputPreset,
  qc: string,
  window: RenderWindow,
) {
  const records = new Map<string, EditorRecord>();
  const originals = new Map<string, TimelineDocumentV1>();
  let placeholders = false;
  const load = async (p: EditorAssemblyPin) => {
    const key = filmPinKey(p);
    if (originals.has(key)) return;
    if (originals.size >= 512) throw new EditorError('EDITOR_DOCUMENT_LIMIT');
    const record = await editor.read({
      kind: 'timeline',
      id: p.timelineId,
      revision: p.timelineRevision,
    });
    if (!record || isFilmDocument(record.data.document))
      throw new EditorError('EDITOR_SOURCE_UNAVAILABLE');
    const document = record.data.document as TimelineDocumentV1;
    validateEditorCoreDocument(document);
    originals.set(key, document);
    placeholders ||= document.markers.some((m) => !m.archived && m.reservesTime);
    // Markers are authoring metadata; original validation above retains their invariants.
    const markers: TimelineDocumentV1['markers'] = [];
    records.set(JSON.stringify(['timeline', p.timelineId, p.timelineRevision]), {
      ...record,
      data: { ...record.data, document: { ...document, markers } },
    });
    for (const group of document.compositionGroups)
      await load({
        assemblyId: group.childAssemblyId,
        assemblyRevision: group.childAssemblyRevision,
        timelineId: group.childTimelineId,
        timelineRevision: group.childTimelineRevision,
      });
  };
  const scene = async (p: EditorAssemblyPin) => {
    await load(p);
    const document = originals.get(filmPinKey(p));
    if (!document) throw new EditorError('EDITOR_SOURCE_UNAVAILABLE');
    return editor.buildRenderSpec(
      p,
      toolchain,
      preset,
      qc,
      {
        outputRole: 'audio_bed',
        renderRange: { startFrame: '0', endFrame: String(timelineExtent(document)) },
      },
      records,
    ).spec;
  };
  const root = await editor.read({
    kind: 'timeline',
    id: pin.timelineId,
    revision: pin.timelineRevision,
  });
  if (!root) throw new EditorError('EDITOR_SOURCE_UNAVAILABLE');
  let plan;
  if (!isFilmDocument(root.data.document)) {
    await load(pin);
    const document = originals.get(filmPinKey(pin));
    if (!document) throw new EditorError('EDITOR_SOURCE_UNAVAILABLE');
    const spec = editor.buildRenderSpec(
      pin,
      toolchain,
      preset,
      qc,
      {
        ...window,
        renderRange: window.renderRange ?? {
          startFrame: '0',
          endFrame: String(timelineExtent(document)),
        },
      },
      records,
    ).spec;
    plan = previewAudioPlan(spec);
  } else {
    const document = root.data.document;
    for (const ref of document.refs) await load(ref.pin);
    const resolve = (p: EditorAssemblyPin) => {
      const d = originals.get(filmPinKey(p));
      if (!d) throw new EditorError('EDITOR_SOURCE_UNAVAILABLE');
      return d;
    };
    validateFilmDocument(document, resolve);
    const end = String(filmExtent(document, resolve));
    if (
      window.renderRange &&
      (window.renderRange.startFrame !== '0' || window.renderRange.endFrame !== end)
    )
      throw new EditorError('EDITOR_FEATURE_UNSUPPORTED');
    placeholders ||= document.markers.some((m) => !m.archived && m.reservesTime);
    records.set(JSON.stringify(['timeline', pin.timelineId, pin.timelineRevision]), {
      ...root,
      data: { ...root.data, document: filmAudioDocument(document) },
    });
    const own = editor.buildRenderSpec(
      pin,
      toolchain,
      preset,
      qc,
      {
        outputRole: 'audio_bed',
        renderRange: { startFrame: '0', endFrame: end },
      },
      records,
    ).spec;
    const parts: RenderSpecV1[] = [];
    const spans: FilmRenderSpecV1['spans'] = [];
    for (const span of filmSpans(document, resolve)) {
      if (!span.pin)
        spans.push({ kind: 'gap', startFrame: span.startFrame, endFrame: span.endFrame });
      else {
        const index = parts.length;
        parts.push(await scene(span.pin));
        spans.push({
          kind: 'scene',
          refId: span.id,
          startFrame: span.startFrame,
          endFrame: span.endFrame,
          videoPart: index,
          bedPart: index,
        });
      }
    }
    // A private graph projection, never persisted, compiled, prepared or submitted as a render.
    const graph: FilmRenderSpecV1 = {
      ...own,
      specKind: 'film',
      outputRole: 'audio_bed',
      ownerScope: 'film',
      ducking: document.ducking,
      spans,
      parts: parts.map((p) => ({ role: 'audio_bed', digest: editorSha256(p) })),
    };
    plan = previewAudioPlan(graph, parts, document.audioFinishing?.soloTrackIds);
  }
  if (placeholders) {
    plan.nativeEligible = false;
    plan.disclosures.push(
      'Vị trí giữ chỗ: khoảng thời gian im lặng trong bản xem thử; chưa thể Xuất.',
    );
  }
  return plan;
}
