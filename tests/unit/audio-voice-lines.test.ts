import { expect, it, vi } from 'vitest';
import { DEFAULT_TTS_CONFIG, RealTtsSupplier } from '../../packages/adapters/src/tts';
import { voiceLinesForScene } from '../../packages/domain/src/audio-voice-lines';
import type { StudioSceneCreativeDetailView } from '../../packages/contracts/src/studio';
import type {
  EditorLibrarySceneView,
  TimelineDocumentV1,
} from '../../packages/contracts/src/studio-editor';
import { emptyEditorDocument, multitrackEditorDocument } from '../helpers/editor';

it('ships TTS off and refuses any real request until supplier data review and PO approval', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch');
  try {
    expect(DEFAULT_TTS_CONFIG.enabled).toBe(false);
    for (const supplier of [new RealTtsSupplier(), new RealTtsSupplier({ enabled: true })]) {
      await expect(
        supplier.synthesize({ text: 'Xin chào', voiceId: 'voice', language: 'vi' }),
      ).rejects.toMatchObject({
        code: 'TTS_SUPPLIER_REVIEW_REQUIRED',
        message: expect.stringMatching(/supplier.*review/i),
      });
    }
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    fetch.mockRestore();
  }
});

it('takes active Script v2 Shot dialogue and VO from the pinned Scene clip range', () => {
  const shot = {
    shotId: 'shot',
    shotOrder: 2,
    archived: false,
    dialogue: 'Thoại đúng Shot',
    voiceOver: 'Lời dẫn',
  };
  const scene = {
    sceneOrder: 3,
    dialogue: 'dormant',
    voiceOver: '',
    shots: [
      shot,
      { ...shot, shotId: 'archived', archived: true },
      { ...shot, shotId: 'unplaced', shotOrder: 3 },
    ],
  } as StudioSceneCreativeDetailView;
  const library = {
    shots: [{ shotId: 'shot', key: 'shot', assemblies: [{ assemblyId: 'shot_assembly' }] }],
  } as EditorLibrarySceneView;
  const template = multitrackEditorDocument(1);
  const pinned: TimelineDocumentV1 = {
    ...emptyEditorDocument(),
    tracks: template.tracks,
    clips: [{ ...template.clips[0]!, startFrame: '12', durationFrames: '30' }],
    compositionGroups: [
      {
        id: 'g',
        offsetFrames: '0',
        childAssemblyId: 'shot_assembly',
        childAssemblyRevision: 1,
        childTimelineId: 'shot_timeline',
        childTimelineRevision: 2,
        mapping: {
          clips: [['shot_clip', template.clips[0]!.id]],
          tracks: [],
          links: [],
          transitions: [],
          markers: [],
        },
      },
    ],
  };
  const lines = voiceLinesForScene(
    { kind: 'scene', id: 'ref', startFrame: '90', endFrame: '150' },
    scene,
    library,
    pinned,
  );
  expect(lines.map(({ shotKey, kind, text, range }) => ({ shotKey, kind, text, range }))).toEqual([
    {
      shotKey: 'shot',
      kind: 'dialogue',
      text: 'Thoại đúng Shot',
      range: { startFrame: '102', endFrame: '132' },
    },
    {
      shotKey: 'shot',
      kind: 'voice_over',
      text: 'Lời dẫn',
      range: { startFrame: '102', endFrame: '132' },
    },
    { shotKey: 'unplaced', kind: 'dialogue', text: 'Thoại đúng Shot', range: null },
    { shotKey: 'unplaced', kind: 'voice_over', text: 'Lời dẫn', range: null },
  ]);
});
