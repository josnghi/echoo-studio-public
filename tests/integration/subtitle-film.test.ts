import path from 'node:path';
import { expect, it } from 'vitest';
import { filmEditorFixture } from '../helpers/film-editor';
import { FilmFakeRenderTools } from '../helpers/film-render';
import type {
  EditorOperation,
  FilmView,
  TimelineDocumentV1,
} from '../../packages/contracts/src/studio-editor';
import { StudioRenderService } from '../../packages/application/src/studio-render';
import { StudioEditorService } from '../../packages/application/src/studio-editor';
import { ManagedAssetStore } from '../../packages/asset-store/src/index';

it('reconforms an exact Film pin through Shot trim and Scene movement and requires confirmation for dropped cues', async () => {
  const f = await filmEditorFixture();
  try {
    const a = f.scene('first', '60'),
      b = f.scene('second', '60');
    f.activate(a);
    const film = f.create();
    const id = film.timelineId;
    const first = f.doc(id).refs[0]!.refId;
    f.command(id, [{ kind: 'insertSceneRef', refId: 'second_ref', pin: b, startFrame: '60' }]);
    const editor = new StudioEditorService(f.h.store);
    const render = new StudioRenderService(
      f.h.store.renderRepository(),
      editor,
      new FilmFakeRenderTools(),
      () => 'D:\\configured-tools',
      new ManagedAssetStore(path.join(f.h.dir, 'assets')),
    );
    const view = async () => (await editor.read({ kind: 'film', id }))?.data as unknown as FilmView;
    let nextId = 0;
    const write = (op: EditorOperation) => {
      const head = f.h.store.editorRead({ kind: 'timeline', id })!;
      return f.h.store.editorCommand(
        {
          schemaVersion: 1,
          actorKind: 'person',
          commandId: `subtitle_edit_${++nextId}`,
          timelineId: id,
          expectedTimelineRevision: head.revision,
          expectedHistoryCursorId: head.data.history_cursor_id as string | null,
          operations: [op],
        },
        'subtitles',
      );
    };
    const saved = write({
      kind: 'setFilmSubtitles',
      subtitles: {
        burnIn: false,
        cues: [
          { id: 'trimmed', startFrame: '0', endFrame: '15', text: 'Đoạn bị cắt' },
          { id: 'stays', startFrame: '24', endFrame: '42', text: 'Một câu còn lại' },
          { id: 'second', startFrame: '68', endFrame: '90', text: 'Cảnh sau' },
        ],
      },
    });
    expect((await view()).subtitleStatus?.state).toBe('current');
    const scene = f.h.store.editorRead({ kind: 'timeline', id: 'first' })!.data
      .document as TimelineDocumentV1;
    const clip = scene.clips[0]!;
    f.command('first', [
      {
        kind: 'trim',
        clipId: clip.id,
        edge: 'in',
        sourceInPTS: '15',
        sourceOutPTS: '60',
        rippleTrackIds: [],
      },
      {
        kind: 'move',
        moves: [{ clipId: clip.id, trackId: clip.trackId, startFrame: '0' }],
        linkedClipIds: [clip.id],
        rippleTrackIds: [],
        rippleFromFrame: '0',
        rippleDeltaFrames: '0',
      },
    ]);
    f.command(id, [{ kind: 'updateSceneRefPin', refId: first, oldPin: a, newPin: f.pin('first') }]);
    const trim = await view();
    expect(trim.document.subtitles?.ref.filmRevision).toBe(saved.revision);
    expect(trim.subtitleStatus).toMatchObject({
      state: 'needs_reconform',
      reconform: {
        cues: [
          { id: 'stays', startFrame: '9', endFrame: '27' },
          { id: 'second', startFrame: '53', endFrame: '75' },
        ],
        dropped: [{ cue: { id: 'trimmed' }, reason: 'source_removed' }],
      },
    });
    const pin = f.pin(id);
    const preflight = await render.preflight({ pin, outputRole: 'muxed' });
    expect(preflight.ready).toBe(false);
    expect(preflight.blockers).toContainEqual(
      expect.objectContaining({ code: 'EDITOR_SUBTITLE_NEEDS_RECONFORM' }),
    );
    await expect(
      render.prepare({ pin, outputRole: 'muxed', presetId: 'auto', presetVersion: 1 }),
    ).rejects.toMatchObject({
      details: expect.arrayContaining([
        expect.objectContaining({ code: 'EDITOR_SUBTITLE_NEEDS_RECONFORM' }),
      ]),
    });
    expect(
      (await render.preflight({ pin, outputRole: 'audio_bed' })).blockers.map((b) => b.code),
    ).not.toContain('EDITOR_SUBTITLE_NEEDS_RECONFORM');
    f.command(id, [{ kind: 'moveSceneRef', refId: first, startFrame: '60' }]);
    expect((await view()).subtitleStatus?.reconform?.cues).toMatchObject([
      { id: 'second', startFrame: '8', endFrame: '30' },
      { id: 'stays', startFrame: '69', endFrame: '87' },
    ]);
    f.command(id, [{ kind: 'removeSceneRef', refId: 'second_ref' }]);
    const proposed = (await view()).subtitleStatus?.reconform;
    expect(proposed?.dropped.map(({ cue }) => cue.id)).toEqual(['trimmed', 'second']);
    expect(() => write({ kind: 'reconformFilmSubtitles', droppedCueIds: [] })).toThrow(
      'EDITOR_SUBTITLE_NEEDS_RECONFORM',
    );
    const accepted = write({
      kind: 'reconformFilmSubtitles',
      droppedCueIds: ['trimmed', 'second'],
    });
    const current = await view();
    expect(current.subtitleStatus?.state).toBe('current');
    expect(current.document.subtitles).toMatchObject({
      ref: { filmTimelineId: id, filmRevision: accepted.revision },
      cues: [{ id: 'stays', startFrame: '9', endFrame: '27' }],
    });
    write({
      kind: 'setFilmSubtitles',
      subtitles: { burnIn: true, cues: current.document.subtitles!.cues },
    });
    const burnPreflight = await render.preflight({ pin: f.pin(id), outputRole: 'muxed' });
    expect(burnPreflight.blockers).toContainEqual(
      expect.objectContaining({ code: 'render_subtitle_filter_missing' }),
    );
  } finally {
    f.close();
  }
});
