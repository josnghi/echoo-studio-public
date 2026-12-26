import { describe, it, expect } from 'vitest';
import { filmScaleFixture } from '../helpers/film-render-scale';
import { filmRenderFixture } from '../helpers/film-render';
import { emptyEditorDocument } from '../helpers/editor';
import {
  FILM_DOCUMENT_REF_LIMIT,
  type FilmDocumentV1,
} from '../../packages/contracts/src/studio-editor';
import type { StudioEditorService } from '../../packages/application/src/studio-editor';
import type { RenderPrepareRequest } from '../../packages/contracts/src/editor-render';
import { FILM_PUBLISHED_RENDER_REF_LIMIT } from '../../packages/domain/src/film-render';

describe('M07 Film published readiness remains separate from editable storage', () => {
  for (const count of [301, 500, 2000])
    it(
      String(count) + ' refs stay editable/stored and cannot enqueue above the published limit',
      async () => {
        const f = await filmScaleFixture(count);
        try {
          expect(FILM_DOCUMENT_REF_LIMIT).toBe(2000);
          expect(FILM_PUBLISHED_RENDER_REF_LIMIT).toBe(300);
          const before = f.h.snapshot(),
            flight = await f.service.preflight({ pin: f.pin() });
          expect(flight.ready).toBe(false);
          expect(flight.blockers).toContainEqual({
            code: 'render_film_too_large',
            severity: 'error',
            actual: String(count),
            required: '300',
          });
          expect(f.h.snapshot()).toEqual(before);
          await expect(f.service.prepare(f.request())).rejects.toMatchObject({
            code: 'render_film_too_large',
          });
          expect(f.h.snapshot()).toEqual(before);
          f.edit(f.film.timelineId, [
            {
              kind: 'addMarker',
              marker: {
                id: 'still_editable',
                revision: 1,
                archived: false,
                frame: '0',
                endFrame: null,
                label: 'Editable above render limit',
                category: 'review',
              },
            },
          ]);
          const stored = f.h.store.editorRead({ kind: 'film', id: f.film.timelineId })!;
          expect((stored.data.document as FilmDocumentV1).refs).toHaveLength(count);
          expect((stored.data.document as FilmDocumentV1).markers).toContainEqual(
            expect.objectContaining({ id: 'still_editable' }),
          );
          expect(f.h.db.prepare('SELECT id FROM studio_render_jobs').all()).toEqual([]);
        } finally {
          f.h.close();
        }
      },
      120000,
    );
  it('reserved Film placeholders block preflight and preparation without creating jobs', async () => {
    const f = await filmRenderFixture();
    try {
      f.edit(f.film.timelineId, [
        {
          kind: 'addFilmPlaceholder',
          marker: {
            id: 'pending_scene',
            revision: 1,
            archived: false,
            frame: '60',
            endFrame: '90',
            label: 'Pending Scene',
            category: 'edit',
            reservesTime: true,
          },
        },
      ]);
      const before = f.h.snapshot(),
        flight = await f.service.preflight({ pin: f.pin() });
      expect(flight.ready).toBe(false);
      expect(flight.blockers).toContainEqual({
        code: 'EDITOR_DRAFT_INCOMPLETE',
        severity: 'error',
        ids: ['pending_scene'],
      });
      await expect(f.service.prepare(f.request())).rejects.toMatchObject({
        code: 'EDITOR_DRAFT_INCOMPLETE',
      });
      expect(f.h.snapshot()).toEqual(before);
      const other = f.createFilm('Independent Film');
      const otherBefore = f.h.store.editorRead({ kind: 'film', id: other.timelineId })!.data
        .document;
      const scriptBefore = f.h.store.getKocScript(f.h.content.scriptId);
      const jobsBefore = f.h.db.prepare('SELECT * FROM jobs ORDER BY id').all();
      f.edit(f.film.timelineId, [
        { kind: 'archiveMarker', markerId: 'pending_scene', expectedItemRevision: 1 },
      ]);
      expect((await f.service.preflight({ pin: f.pin() })).ready).toBe(true);
      expect((await f.service.prepare(f.request())).specDigest).toMatch(/^[a-f0-9]{64}$/u);
      expect(f.h.store.editorRead({ kind: 'film', id: other.timelineId })!.data.document).toEqual(
        otherBefore,
      );
      expect(f.h.store.getKocScript(f.h.content.scriptId)).toEqual(scriptBefore);
      expect(f.h.db.prepare('SELECT * FROM jobs ORDER BY id').all()).toEqual(jobsBefore);
    } finally {
      f.h.close();
    }
  });
  it('legacy flat Film remains readable but refuses preflight and preparation', async () => {
    const f = await filmRenderFixture();
    try {
      const owner = String(
          f.h.store.editorRead({ kind: 'assembly', id: f.film.assemblyId })!.data.owner_id,
        ),
        head = f.h.store.editorRead({ kind: 'owner', id: owner })!;
      f.h.store.editorCreate(
        {
          ...f.h.base,
          kind: 'assembly',
          id: 'legacy_flat_a',
          commandId: 'legacy_flat_a',
          ownerId: owner,
          expectedOwnerRevision: head.revision,
          title: 'Legacy flat Film',
        },
        'film_fixture',
      );
      f.h.store.editorCreate(
        {
          ...f.h.base,
          kind: 'timeline',
          id: 'legacy_flat_t',
          commandId: 'legacy_flat_t',
          assemblyId: 'legacy_flat_a',
          expectedAssemblyRevision: 1,
          document: emptyEditorDocument(),
        },
        'film_fixture',
      );
      const pin = {
          assemblyId: 'legacy_flat_a',
          assemblyRevision: 1,
          timelineId: 'legacy_flat_t',
          timelineRevision: 1,
        },
        before = f.h.snapshot();
      expect(f.h.store.editorRead({ kind: 'timeline', id: pin.timelineId })!.data.document).toEqual(
        emptyEditorDocument(),
      );
      expect((await f.service.preflight({ pin })).blockers).toContainEqual({
        code: 'render_scope_unsupported',
        severity: 'error',
      });
      await expect(f.service.prepare({ ...f.request(), pin })).rejects.toMatchObject({
        code: 'render_scope_unsupported',
      });
      expect(f.h.snapshot()).toEqual(before);
    } finally {
      f.h.close();
    }
  });
  it('a previously prepared above-limit Film cannot bypass readiness through submit or retry', async () => {
    const f = await filmScaleFixture(301);
    try {
      const evaluator = f.service as unknown as {
        evaluate: (
          request: RenderPrepareRequest,
        ) => Promise<{ built: Awaited<ReturnType<StudioEditorService['buildFilmRenderSpec']>> }>;
      };
      const { built } = await evaluator.evaluate(f.request());
      f.port.prepareRender(
        built.spec,
        new TextDecoder().decode(built.canonicalBytes),
        built.digest,
        built.partSpecs,
        built.preparedPartBytes,
        built.canonicalIdentity,
      );
      const before = f.h.snapshot();
      await expect(f.service.submit({ specDigest: built.digest })).rejects.toMatchObject({
        code: 'render_film_too_large',
      });
      expect(f.h.snapshot()).toEqual(before);
      // Private fixture setup represents a stored job from a prior, larger capability; no product bypass.
      const job = f.port.submitRender(built.digest, () => f.service.assertSources(built.spec));
      const cancelled = f.port.cancelRender(job.id, job.revision),
        snapshot = f.h.snapshot();
      expect(() =>
        f.service.retryLocal({ id: job.id, expectedRevision: cancelled.revision }),
      ).toThrowError(expect.objectContaining({ code: 'render_film_too_large' }));
      expect(f.h.snapshot()).toEqual(snapshot);
    } finally {
      f.h.close();
    }
  }, 120000);
});
