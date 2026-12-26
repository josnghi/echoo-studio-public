import { copyFile, mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { filmEditorFixture } from '../helpers/film-editor';
import {
  editorCanonical,
  StudioEditorRepository,
} from '../../packages/persistence/src/studio-editor';
import { SqliteStore } from '../../packages/persistence/src/index';
import {
  resolveEchooRoots,
  prepareEchooDataRoot,
} from '../../packages/loopback-transport/src/bootstrap/index';
import { emptyEditorDocument, multitrackEditorDocument } from '../helpers/editor';
import { filmPreviewDifferences } from '../../packages/domain/src/editor-film';
import type {
  FilmDocumentV1,
  FilmView,
  EditorAssemblyPin,
  TimelineDocumentV1,
} from '../../packages/contracts/src/studio-editor';

describe('Wave 3A actual Cowork R4–R7 regressions', () => {
  it('archive guard remains effective after Film history restores a previously archived Scene pin', async () => {
    const f = await filmEditorFixture();
    try {
      const p = f.scene('pinned'),
        other = f.scene('other');
      f.activate(p);
      const film = f.create();
      f.activate(other);
      const ref = f.doc(film.timelineId).refs[0]!;
      expect(() =>
        f.h.root({
          kind: 'archiveAssembly',
          assemblyId: p.assemblyId,
          expectedAssemblyRevision: 1,
          expectedTimelineRevision: p.timelineRevision,
        }),
      ).toThrowError(expect.objectContaining({ code: 'EDITOR_ASSEMBLY_PINNED' }));
      f.command(film.timelineId, [{ kind: 'removeSceneRef', refId: ref.refId }]);
      f.h.root({
        kind: 'archiveAssembly',
        assemblyId: p.assemblyId,
        expectedAssemblyRevision: 1,
        expectedTimelineRevision: p.timelineRevision,
      });
      f.command(film.timelineId, [{ kind: 'undo' }]);
      expect(
        (
          f.h.store.editorRead({ kind: 'film', id: film.timelineId })!.data.refs as FilmView['refs']
        )[0]!.status,
      ).toBe('scene_archived');
      f.h.root({
        kind: 'restoreAssembly',
        assemblyId: p.assemblyId,
        expectedAssemblyRevision: 2,
        expectedTimelineRevision: p.timelineRevision + 1,
      });
      expect(() =>
        f.h.root({
          kind: 'archiveAssembly',
          assemblyId: p.assemblyId,
          expectedAssemblyRevision: 3,
          expectedTimelineRevision: p.timelineRevision + 2,
        }),
      ).toThrowError(expect.objectContaining({ code: 'EDITOR_ASSEMBLY_PINNED' }));
      f.command(film.timelineId, [{ kind: 'removeSceneRef', refId: ref.refId }]);
      expect(() =>
        f.h.root({
          kind: 'archiveAssembly',
          assemblyId: p.assemblyId,
          expectedAssemblyRevision: 3,
          expectedTimelineRevision: p.timelineRevision + 2,
        }),
      ).not.toThrow();
      f.invariant(film.timelineId);
    } finally {
      f.close();
    }
  });
  it('bootstrap adopts a real 038 root and refuses an extra foreign entry', async () => {
    await mkdir(path.resolve('tmp'), { recursive: true });
    const root = await mkdtemp(path.resolve('tmp', 'w3-bootstrap-'));
    try {
      const prefix = path.join(root, 'migrations'),
        data = path.join(root, 'data');
      await mkdir(prefix);
      await mkdir(data);
      for (const name of (await readdir('packages/persistence/migrations')).filter(
        (n) => Number(n.slice(0, 3)) <= 38,
      ))
        await copyFile(
          path.resolve('packages/persistence/migrations', name),
          path.join(prefix, name),
        );
      const store = new SqliteStore(path.join(data, 'echoo-studio.sqlite'), undefined, {
        migrationsDirectory: prefix,
      });
      expect(store.migrationVersions().at(-1)).toBe(38);
      store.close();
      const roots = resolveEchooRoots({
        modulePath: path.resolve('apps/control-plane/src/runtime.ts'),
        environment: {},
        stateRoot: data,
        stateRootSource: 'environment',
        runtimeRoot: path.join(root, 'runtime'),
        legacyRoot: path.join(root, 'legacy'),
      });
      expect(() => prepareEchooDataRoot(roots, undefined, () => undefined)).not.toThrow();
      await mkdir(path.join(data, 'foreign'));
      expect(() => prepareEchooDataRoot(roots, undefined, () => undefined)).toThrowError(
        expect.objectContaining({ code: 'ECHOO_ROOT_UNKNOWN_CONTENT' }),
      );
    } finally {
      expect(path.dirname(root)).toBe(path.resolve('tmp'));
      await rm(root, { recursive: true, force: true });
    }
  });
  it('explicit pin update has exact undo/redo bytes, ripples later refs and leaves Film audio at its absolute frame', async () => {
    const f = await filmEditorFixture();
    try {
      const first = f.scene('first'),
        second = f.scene('second');
      f.activate(first);
      const film = f.create(),
        ref = f.doc(film.timelineId).refs[0]!;
      f.command(film.timelineId, [
        { kind: 'insertSceneRef', refId: 'later', pin: second, startFrame: '30' },
      ]);
      const template = multitrackEditorDocument(3),
        track = { ...template.tracks[2]!, id: 'film_music' },
        clip = {
          ...template.clips[2]!,
          id: 'film_audio',
          trackId: track.id,
          startFrame: '10',
          durationFrames: '15',
          sourceInPTS: '0',
          sourceOutPTS: '24000',
        };
      f.command(film.timelineId, [
        { kind: 'addTrack', track },
        { kind: 'insert', clip, mode: 'overwrite', rippleTrackIds: [], overwriteClipIds: [] },
      ]);
      const named = f.h.store.editorRead({ kind: 'film', id: film.timelineId })!;
      const basename = f.h.db
        .prepare(
          'SELECT a.original_basename FROM studio_imported_assets a JOIN studio_editor_imported_sources i ON i.imported_asset_id=a.id JOIN studio_segment_revisions s ON s.source_id=i.source_id WHERE s.segment_id=? AND s.revision=?',
        )
        .get(clip.segmentId, clip.segmentRevision)!.original_basename;
      expect(
        (named.data.previewDifferences as FilmView['previewDifferences']).find(
          (d) => d.kind === 'film_audio',
        )?.label,
      ).toContain(String(basename));
      const original = editorCanonical(f.doc(film.timelineId)),
        originalAudio = structuredClone(f.doc(film.timelineId).clips);
      f.command(first.timelineId, [
        {
          kind: 'trim',
          clipId: 'clip_0',
          edge: 'out',
          sourceInPTS: '0',
          sourceOutPTS: '60',
          rippleTrackIds: [],
        },
      ]);
      const next = f.pin(first.timelineId);
      f.command(film.timelineId, [
        { kind: 'updateSceneRefPin', refId: ref.refId, oldPin: first, newPin: next },
      ]);
      const updated = editorCanonical(f.doc(film.timelineId));
      expect(updated).not.toBe(original);
      expect(f.doc(film.timelineId).refs[1]!.startFrame).toBe('60');
      expect(f.doc(film.timelineId).clips).toEqual(originalAudio);
      f.command(film.timelineId, [{ kind: 'undo' }]);
      expect(editorCanonical(f.doc(film.timelineId))).toBe(original);
      f.command(film.timelineId, [{ kind: 'redo' }]);
      expect(editorCanonical(f.doc(film.timelineId))).toBe(updated);
      f.invariant(film.timelineId);
    } finally {
      f.close();
    }
  });
  for (const fps of [24, 25, 30, 50, 60])
    it(
      'integration rejects profile mismatch at ' +
        String(fps) +
        ' fps without changing Film history',
      async () => {
        const f = await filmEditorFixture();
        try {
          const p = f.scene('first');
          f.activate(p);
          const film = f.create(),
            ref = f.doc(film.timelineId).refs[0]!,
            document = emptyEditorDocument();
          document.output.fps = { num: fps, den: 1 };
          if (fps === 30) document.output.width = 1920;
          document.markers = [
            {
              id: 'slate',
              revision: 1,
              archived: false,
              frame: '0',
              endFrame: String(fps),
              category: 'edit',
              label: 'slate',
              reservesTime: true,
            },
          ];
          f.h.store.editorCreate(
            {
              ...f.h.base,
              kind: 'assembly',
              commandId: 'mismatch_assembly',
              id: 'mismatch_assembly',
              ownerId: f.sceneOwner,
              expectedOwnerRevision: f.h.store.editorRead({ kind: 'owner', id: f.sceneOwner })!
                .revision,
              title: 'Mismatch',
            },
            'corr',
          );
          f.h.store.editorCreate(
            {
              ...f.h.base,
              kind: 'timeline',
              commandId: 'mismatch_timeline',
              id: 'mismatch_timeline',
              assemblyId: 'mismatch_assembly',
              expectedAssemblyRevision: 1,
              document: { ...document, markers: [] },
            },
            'corr',
          );
          f.command(
            'mismatch_timeline',
            document.markers.map((marker) => ({ kind: 'addMarker' as const, marker })),
          );
          const before = f.h.snapshot();
          expect(() =>
            f.command(film.timelineId, [
              {
                kind: 'replaceSceneRef',
                refId: ref.refId,
                oldPin: p,
                newPin: {
                  assemblyId: 'mismatch_assembly',
                  assemblyRevision: 1,
                  timelineId: 'mismatch_timeline',
                  timelineRevision: 2,
                },
              },
            ]),
          ).toThrowError(expect.objectContaining({ code: 'EDITOR_PROFILE_CONFLICT' }));
          expect(f.h.snapshot()).toEqual(before);
          f.invariant(film.timelineId);
        } finally {
          f.close();
        }
      },
    );
  it('refuses same-assembly replacement beside a valid explicit update and different-assembly replacement', async () => {
    const f = await filmEditorFixture();
    try {
      const p = f.scene('one'),
        other = f.scene('two');
      f.activate(p);
      const film = f.create(),
        ref = f.doc(film.timelineId).refs[0]!;
      const before = f.h.snapshot();
      expect(() =>
        f.command(film.timelineId, [
          { kind: 'replaceSceneRef', refId: ref.refId, oldPin: p, newPin: p },
        ]),
      ).toThrowError(expect.objectContaining({ code: 'EDITOR_COMPOSITION_CONFLICT' }));
      expect(f.h.snapshot()).toEqual(before);
      expect(() =>
        f.command(film.timelineId, [
          { kind: 'updateSceneRefPin', refId: ref.refId, oldPin: p, newPin: p },
        ]),
      ).not.toThrow();
      expect(() =>
        f.command(film.timelineId, [
          { kind: 'replaceSceneRef', refId: ref.refId, oldPin: p, newPin: other },
        ]),
      ).not.toThrow();
      f.invariant(film.timelineId);
    } finally {
      f.close();
    }
  });
  it('archived Scene status wins over a mismatching profile in the real SQL status read', async () => {
    const f = await filmEditorFixture();
    try {
      const p = f.scene('one');
      f.activate(p);
      const film = f.create(),
        document = f.doc(film.timelineId),
        scene = f.h.store.editorRead({ kind: 'timeline', id: p.timelineId })!.data
          .document as TimelineDocumentV1;
      const repository = new StudioEditorRepository(
        f.h.db,
        f.h.store,
        (fn) => fn(),
        () => '2026-10-26T00:00:00Z',
      ) as unknown as {
        filmRefStatuses: (
          d: FilmDocumentV1,
          id: string,
          resolve: (pin: EditorAssemblyPin) => TimelineDocumentV1,
        ) => FilmView['refs'];
      };
      const mismatch = { ...scene, output: { ...scene.output, width: 1920 } };
      expect(repository.filmRefStatuses(document, film.timelineId, () => mismatch)[0]!.status).toBe(
        'profile_mismatch',
      );
      f.h.db
        .prepare('UPDATE studio_assemblies SET archived_at=?,revision=revision+1 WHERE id=?')
        .run('2026-10-26T00:00:00Z', p.assemblyId);
      expect(repository.filmRefStatuses(document, film.timelineId, () => mismatch)[0]!.status).toBe(
        'scene_archived',
      );
    } finally {
      f.close();
    }
  });
  it('audio differences use readable labels and retain an honest conservative limiter disclosure', () => {
    const empty = emptyEditorDocument(),
      template = multitrackEditorDocument(3),
      document: FilmDocumentV1 = {
        schemaVersion: 1,
        documentKind: 'film',
        output: empty.output,
        refs: [],
        tracks: [template.tracks[2]!],
        clips: [template.clips[2]!],
        linkedGroups: [],
        markers: [],
        ducking: [],
      };
    const differences = filmPreviewDifferences(document, () => empty);
    expect(differences.find((d) => d.kind === 'film_audio')?.label).toContain('Lời dẫn · đoạn 1');
    expect(differences.find((d) => d.kind === 'film_audio')?.label).not.toContain(
      template.clips[2]!.id,
    );
    expect(differences.some((d) => d.kind === 'limiter')).toBe(true);
    expect(filmPreviewDifferences({ ...document, clips: [] }, () => empty)).toEqual([]);
  });
});
