import { describe, expect, it } from 'vitest';
import { auditionedPreviewDifferences, collectScenePreviewDifferences } from './editor-guidance';
import { filmPreviewDifferences } from '../../../packages/domain/src/editor-film';
import { multitrackEditorDocument } from '../../../tests/helpers/editor';
import type {
  FilmDocumentV1,
  TimelineDocumentV1,
} from '../../../packages/contracts/src/studio-editor';

function document() {
  const doc = multitrackEditorDocument(3);
  doc.clips[1]!.gainDb = -6;
  doc.clips[1]!.fades.in = { length: '2400', unit: 'samples', curve: 'linear' };
  doc.transitions = [
    { id: 'audio_transition', kind: 'audio_crossfade' },
  ] as TimelineDocumentV1['transitions'];
  doc.ducking = [{ id: 'duck', enabled: true }] as TimelineDocumentV1['ducking'];
  return doc;
}
describe('Gate P verified audio disclosures', () => {
  it('retains the complete native/error set and removes only verified audio effects when active', () => {
    const doc = document(),
      differences = collectScenePreviewDifferences(doc);
    expect(auditionedPreviewDifferences(differences, false)).toBe(differences);
    const active = auditionedPreviewDifferences(differences, true);
    expect(
      active.some((d) => ['scene_audio', 'gain_mute', 'fades', 'crossfades'].includes(d.kind)),
    ).toBe(false);
    expect(active.find((d) => d.kind === 'ducking')?.label).toBe(
      'Ducking: xem thử xấp xỉ · bản Xuất chính xác theo FFmpeg',
    );
    expect(active.some((d) => d.kind === 'limiter')).toBe(true);
    expect(auditionedPreviewDifferences(differences, false)).toEqual(differences);
  });
  it('retains disabled video, opacity and video transitions alongside the audio mix', () => {
    const doc = document();
    doc.clips[0]!.enabled = false;
    doc.clips[0]!.opacityFades.in = { length: '6', unit: 'frames', curve: 'linear' };
    doc.transitions.push({
      id: 'video_transition',
      kind: 'video',
    } as TimelineDocumentV1['transitions'][number]);
    expect(
      collectScenePreviewDifferences(doc).find((d) => d.kind === 'crossfades')?.label,
    ).toContain('Chuyển cảnh hình chỉ xem đầy đủ ở bản kết xuất');
    const active = auditionedPreviewDifferences(collectScenePreviewDifferences(doc), true);
    expect(active.find((d) => d.kind === 'gain_mute')?.ids).toEqual([doc.clips[0]!.id]);
    expect(active.find((d) => d.kind === 'fades')?.ids).toEqual([doc.clips[0]!.id]);
    expect(active.find((d) => d.kind === 'crossfades')?.ids).toEqual(['video_transition']);
    expect(active.find((d) => d.kind === 'crossfades')?.label).toBe(
      'Chuyển cảnh hình chỉ xem đầy đủ ở bản kết xuất',
    );
    expect(active.find((d) => d.kind === 'fades')?.label).toContain('độ mờ');
  });
  it('applies the same verified-audio policy to Film and pinned Scene differences', () => {
    const scene = document(),
      film: FilmDocumentV1 = {
        schemaVersion: 1,
        documentKind: 'film',
        output: scene.output,
        refs: [
          {
            refId: 'scene_ref',
            startFrame: '0',
            pin: {
              assemblyId: 'assembly',
              assemblyRevision: 1,
              timelineId: 'timeline',
              timelineRevision: 1,
            },
          },
        ],
        tracks: scene.tracks.filter((t) => t.kind === 'audio'),
        clips: scene.clips.filter((c) => !c.lanes.includes('video')),
        linkedGroups: [],
        markers: [],
        ducking: [],
      };
    const all = filmPreviewDifferences(film, () => scene);
    expect(all.some((d) => d.kind === 'film_audio')).toBe(true);
    expect(all.some((d) => d.kind === 'fades')).toBe(true);
    const active = auditionedPreviewDifferences(all, true);
    expect(
      active.some((d) =>
        ['film_audio', 'scene_audio', 'gain_mute', 'fades', 'crossfades'].includes(d.kind),
      ),
    ).toBe(false);
    scene.transitions.push({
      id: 'video_transition',
      kind: 'video',
    } as TimelineDocumentV1['transitions'][number]);
    for (const active of [false, true])
      expect(
        auditionedPreviewDifferences(
          filmPreviewDifferences(film, () => scene),
          active,
        ).find((d) => d.kind === 'crossfades')?.label,
      ).toContain('Chuyển cảnh hình chỉ xem đầy đủ ở bản kết xuất');
    scene.clips[0]!.opacityFades.in = { length: '6', unit: 'frames', curve: 'linear' };
    expect(
      auditionedPreviewDifferences(
        filmPreviewDifferences(film, () => scene),
        true,
      ).some((d) => d.kind === 'fades'),
    ).toBe(true);
  });
});
