import { expect, test } from 'vitest';
import { renderFixture } from '../helpers/studio-render';
import { filmRenderFixture } from '../helpers/film-render';
import { StudioEditorService } from '../../packages/application/src/studio-editor';
import { readPreviewAudioPlan } from '../../packages/application/src/preview-audio';
import type { FilmDocumentV1 } from '../../packages/contracts/src/studio-editor';
import { fakeToolIdentity } from '../helpers/media-tooling';

const marker = (frame: string, endFrame: string) => ({
  id: 'preview_reserved',
  revision: 1,
  archived: false,
  frame,
  endFrame,
  label: 'Reserved',
  category: 'edit' as const,
  reservesTime: true as const,
});
test('draft Scene preview preserves silent reserved extent and immutable export refusal', async () => {
  const f = await renderFixture({ fps: 24 });
  try {
    const editor = new StudioEditorService(f.h.store);
    f.h.command([{ kind: 'addMarker', marker: marker('48', '72') }]);
    const request = { ...f.request(), presetId: 'auto' as const };
    const before = JSON.stringify(f.h.head());
    const view = await f.service.preflight({ pin: request.pin });
    expect(view.ready).toBe(false);
    expect(view.blockers).toContainEqual({
      code: 'EDITOR_DRAFT_INCOMPLETE',
      severity: 'error',
      ids: ['preview_reserved'],
    });
    const plan = await readPreviewAudioPlan(
      { contentItemId: f.h.content.id, request },
      f.service,
      editor,
      f.tools,
      'D:\\configured-tools',
    );
    expect(plan.durationSamples).toBe(144000);
    expect(plan.clips).toHaveLength(1);
    expect(plan.clips[0]!.start + plan.clips[0]!.length).toBe(96000);
    expect(plan.nativeEligible).toBe(false);
    expect(plan.disclosures.some((s) => s.includes('Vị trí giữ chỗ'))).toBe(true);
    expect(JSON.stringify(f.h.head())).toBe(before);
    await expect(f.service.prepare(request)).rejects.toMatchObject({
      details: expect.arrayContaining([
        { code: 'EDITOR_DRAFT_INCOMPLETE', severity: 'error', ids: ['preview_reserved'] },
      ]),
    });
    await expect(
      readPreviewAudioPlan(
        { contentItemId: 'foreign_content', request },
        f.service,
        editor,
        f.tools,
        'D:\\configured-tools',
      ),
    ).rejects.toMatchObject({ code: 'render_source_unavailable' });
  } finally {
    f.h.close();
  }
});
test('draft Film preview retains Scene and Film reserved spans while export still refuses', async () => {
  const f = await filmRenderFixture();
  try {
    f.edit('film_render_scene_timeline', [{ kind: 'addMarker', marker: marker('60', '90') }]);
    const scene = f.h.store.editorRead({ kind: 'timeline', id: 'film_render_scene_timeline' })!;
    const doc = f.h.store.editorRead({ kind: 'timeline', id: f.film.timelineId })!.data
      .document as FilmDocumentV1;
    f.edit(f.film.timelineId, [
      {
        kind: 'updateSceneRefPin',
        refId: doc.refs[0]!.refId,
        oldPin: doc.refs[0]!.pin,
        newPin: {
          assemblyId: 'film_render_scene_assembly',
          assemblyRevision: Number(
            (scene.data.snapshot as Record<string, unknown>).assembly_revision,
          ),
          timelineId: scene.id,
          timelineRevision: scene.revision,
        },
      },
      { kind: 'addFilmPlaceholder', marker: marker('90', '120') },
    ]);
    const request = f.request();
    const before = JSON.stringify(
      f.h.store.editorRead({ kind: 'timeline', id: f.film.timelineId }),
    );
    const plan = await readPreviewAudioPlan(
      { contentItemId: f.h.content.id, request },
      f.service,
      f.editor,
      f.tools,
      'D:\\configured-tools',
    );
    expect(plan.durationSamples).toBe(192000);
    expect(plan.clips).toEqual([]); // This fixture has only a silent video stream.
    expect(plan.nativeEligible).toBe(false);
    expect(plan.disclosures.some((s) => s.includes('Vị trí giữ chỗ'))).toBe(true);
    expect(JSON.stringify(f.h.store.editorRead({ kind: 'timeline', id: f.film.timelineId }))).toBe(
      before,
    );
    expect((await f.service.preflight({ pin: request.pin })).ready).toBe(false);
    await expect(f.service.prepare(request)).rejects.toMatchObject({
      details: expect.arrayContaining([
        expect.objectContaining({ code: 'EDITOR_DRAFT_INCOMPLETE' }),
      ]),
    });
  } finally {
    f.h.close();
  }
});
test('preview draft exception cannot waive a non-draft toolchain blocker', async () => {
  const f = await renderFixture();
  try {
    f.h.command([{ kind: 'addMarker', marker: marker('60', '90') }]);
    f.tools.readinessFor = () => ({
      state: 'ready',
      reason: null,
      checkedAt: null,
      diagnostic: null,
      identity: { ...fakeToolIdentity, encoders: [] },
    });
    await expect(
      readPreviewAudioPlan(
        { contentItemId: f.h.content.id, request: f.request() },
        f.service,
        new StudioEditorService(f.h.store),
        f.tools,
        'D:\\configured-tools',
      ),
    ).rejects.toMatchObject({
      code: 'render_not_ready',
      details: expect.arrayContaining([
        expect.objectContaining({ code: 'render_encoder_missing' }),
      ]),
    });
  } finally {
    f.h.close();
  }
});
