import { describe, it, expect } from 'vitest';
import { filmRenderFixture } from '../helpers/film-render';
import { addFilmOnlyClip } from '../helpers/film-guard-oracle';
import type { FilmDocumentV1 } from '../../packages/contracts/src/studio-editor';
import { canonicalEditorJson } from '../../packages/domain/src/editor-canonical';
async function fixture() {
  const f = await filmRenderFixture();
  await addFilmOnlyClip(f);
  const doc = () =>
    f.h.store.editorRead({ kind: 'film', id: f.film.timelineId })!.data.document as FilmDocumentV1;
  const refId = doc().refs[0]!.refId;
  f.edit(f.film.timelineId, [
    { kind: 'setAudioRole', target: { kind: 'track', id: 'film_only_track' }, audioRole: 'music' },
    { kind: 'setAudioRole', target: { kind: 'clip', id: 'film_only_clip' }, audioRole: 'music' },
    {
      kind: 'setDucking',
      route: {
        id: 'film_key_route',
        enabled: true,
        dialogueSources: [],
        sceneDialogueRefIds: [refId],
        destinations: [{ kind: 'track', id: 'film_only_track' }],
        profile: {
          id: 'film_duck',
          version: 1,
          thresholdDb: -24,
          ratio: 4,
          attackMs: 10,
          releaseMs: 150,
          rangeDb: 12,
        },
      },
    },
  ]);
  return { ...f, doc, refId };
}
describe('M07 Film-only Scene key identities survive commands and versions', () => {
  it('mix edits and undo/redo retain the enabled external Scene detector route', async () => {
    const f = await fixture();
    try {
      const route = structuredClone(f.doc().ducking[0]!),
        before = canonicalEditorJson(f.doc());
      f.edit(f.film.timelineId, [
        {
          kind: 'setMix',
          target: { kind: 'track', id: 'film_only_track' },
          mix: {
            gainDb: -6,
            muted: false,
            fades: { in: null, out: null },
            opacityFades: { in: null, out: null },
          },
        },
      ]);
      const mixed = canonicalEditorJson(f.doc());
      expect(f.doc().ducking).toEqual([route]);
      f.edit(f.film.timelineId, [{ kind: 'undo' }]);
      expect(canonicalEditorJson(f.doc())).toBe(before);
      f.edit(f.film.timelineId, [{ kind: 'redo' }]);
      expect(canonicalEditorJson(f.doc())).toBe(mixed);
    } finally {
      f.h.close();
    }
  });
  it('duplicate remaps Scene ref, route and destination ids; removing the last key disables only that route', async () => {
    const f = await fixture();
    try {
      const source = f.doc(),
        a = f.h.store.editorRead({ kind: 'assembly', id: f.film.assemblyId })!,
        owner = f.h.store.editorRead({ kind: 'owner', id: String(a.data.owner_id) })!,
        copy = f.h.root({
          kind: 'duplicateAssembly',
          ownerId: owner.id,
          expectedOwnerRevision: owner.revision,
          title: 'Key copy',
          source: {
            assemblyId: f.film.assemblyId,
            timelineId: f.film.timelineId,
            timelineRevision: f.pin().timelineRevision,
          },
        });
      const timelineId = copy.shotAssembly!.timelineId,
        doc = f.h.store.editorRead({ kind: 'film', id: timelineId })!.data
          .document as FilmDocumentV1;
      expect(doc.refs[0]!.refId).not.toBe(f.refId);
      expect(doc.ducking[0]!.sceneDialogueRefIds).toEqual([doc.refs[0]!.refId]);
      expect(doc.ducking[0]!.enabled).toBe(true);
      expect(doc.ducking[0]!.id).not.toBe(source.ducking[0]!.id);
      expect(doc.ducking[0]!.destinations).toEqual([{ kind: 'track', id: doc.tracks[0]!.id }]);
      const before = canonicalEditorJson(f.doc());
      f.edit(f.film.timelineId, [{ kind: 'removeSceneRef', refId: f.refId }]);
      // Gate M retires a route when structural deletion removes its final trigger.
      expect(f.doc().ducking).toEqual([]);
      f.edit(f.film.timelineId, [{ kind: 'undo' }]);
      expect(canonicalEditorJson(f.doc())).toBe(before);
    } finally {
      f.h.close();
    }
  });
  it('ordinary Shot commands reject Film-only detector keys atomically', async () => {
    const f = await fixture();
    try {
      const before = f.h.snapshot();
      expect(() => f.h.command([{ kind: 'setDucking', route: f.doc().ducking[0]! }])).toThrowError(
        expect.objectContaining({ code: 'EDITOR_FEATURE_UNSUPPORTED' }),
      );
      expect(f.h.snapshot()).toEqual(before);
    } finally {
      f.h.close();
    }
  });
});
