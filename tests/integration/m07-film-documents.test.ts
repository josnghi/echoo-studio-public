import { afterEach, describe, expect, it } from 'vitest';
import {
  EditorError,
  type EditorCommand,
  type FilmView,
} from '../../packages/contracts/src/studio-editor';
import { filmEditorFixture } from '../helpers/film-editor';
import { editorCanonical } from '../../packages/persistence/src/studio-editor';
import { filmSpans } from '../../packages/domain/src/editor-film';
import { editorHash } from '../../packages/persistence/src/studio-editor';
import { StudioRenderService } from '../../packages/application/src/studio-render';
import { StudioEditorService } from '../../packages/application/src/studio-editor';
import { FakeRenderTools } from '../helpers/studio-render';
import { ManagedAssetStore } from '../../packages/asset-store/src/index';
import path from 'node:path';
import { emptyEditorDocument } from '../helpers/editor';
import { coreDocument, setupOperations } from '../helpers/editor-commands';

const open: Awaited<ReturnType<typeof filmEditorFixture>>[] = [];
afterEach(() => {
  for (const f of open.splice(0)) f.close();
});
const fixture = async () => {
  const f = await filmEditorFixture();
  open.push(f);
  return f;
};
const error = (action: () => unknown, code: string) => {
  try {
    action();
  } catch (e) {
    expect(e).toBeInstanceOf(EditorError);
    expect((e as EditorError).code).toBe(code);
    return;
  }
  throw new Error(`Expected ${code}`);
};

describe('M07 Film documents and durable Scene pins (4-i)', () => {
  it('creates from the active Scene pin, writes exact ref rows, replays without writes and refuses command-id reuse', async () => {
    const f = await fixture(),
      p = f.scene('scene');
    f.activate(p);
    const film = f.create('create_once');
    expect(f.doc(film.timelineId).refs.map((r) => r.pin)).toEqual([p]);
    f.invariant(film.timelineId);
    const before = f.h.snapshot();
    expect(f.create('create_once')).toEqual(film);
    expect(f.h.snapshot()).toEqual(before);
    error(
      () =>
        f.h.store.editorRootCommand(
          {
            schemaVersion: 1,
            commandId: 'create_once',
            actorKind: 'fixture',
            kind: 'createFilmFromScenes',
            workspaceId: 'workspace',
            contentId: f.h.content.id,
            title: 'changed',
            output: f.doc(film.timelineId).output,
          },
          'corr',
        ),
      'EDITOR_COMMAND_ID_REUSED',
    );
    expect(f.h.snapshot()).toEqual(before);
    expect(
      f.h.db
        .prepare('SELECT * FROM studio_assembly_revision_origins WHERE timeline_id=?')
        .all(film.timelineId),
    ).toEqual([]);
  });
  it('provisional placeholder resizes with ripple and CAS, undoes exactly, and Scene completion never replaces it implicitly', async () => {
    const f = await fixture(),
      film = f.create(),
      d = f.doc(film.timelineId),
      marker = d.markers[0]!;
    expect(marker).toMatchObject({ provisional: true, frame: '0', endFrame: '60', sceneOrder: 1 });
    f.command(film.timelineId, [
      {
        kind: 'resizeFilmPlaceholder',
        markerId: marker.id,
        expectedFrames: '60',
        newDurationFrames: '90',
      },
    ]);
    expect(f.doc(film.timelineId).markers[0]!.endFrame).toBe('90');
    const before = f.h.snapshot();
    error(
      () =>
        f.command(film.timelineId, [
          {
            kind: 'resizeFilmPlaceholder',
            markerId: marker.id,
            expectedFrames: '60',
            newDurationFrames: '120',
          },
        ]),
      'EDITOR_COMPOSITION_CONFLICT',
    );
    expect(f.h.snapshot()).toEqual(before);
    f.command(film.timelineId, [{ kind: 'undo' }]);
    expect(f.doc(film.timelineId)).toEqual(d);
    const bytes = editorCanonical(f.doc(film.timelineId));
    const p = f.scene('ready');
    f.activate(p);
    const read = f.h.store.editorRead({ kind: 'film', id: film.timelineId })!;
    expect(editorCanonical(read.data.document)).toBe(bytes);
    expect((read.data.refs as FilmView['refs'])[0]!.status).toBe('scene_ready_for_placeholder');
    f.command(film.timelineId, [
      { kind: 'replaceFilmPlaceholder', markerId: marker.id, refId: 'explicit', pin: p },
    ]);
    expect(f.doc(film.timelineId).refs).toEqual([{ refId: 'explicit', pin: p, startFrame: '0' }]);
    f.invariant(film.timelineId);
  });
  it('changing the active Scene assembly changes status without changing Film head bytes', async () => {
    const f = await fixture(),
      a = f.scene('a'),
      b = f.scene('b');
    f.activate(a);
    const film = f.create(),
      bytes = editorCanonical(f.doc(film.timelineId));
    f.activate(b);
    const read = f.h.store.editorRead({ kind: 'film', id: film.timelineId })!;
    expect(editorCanonical(read.data.document)).toBe(bytes);
    expect((read.data.refs as FilmView['refs'])[0]!.status).toBe('different_scene_build');
    f.invariant(film.timelineId);
  });
  it('Scene edits leave the Film pin unchanged until explicit update, with stale oldPin rollback', async () => {
    const f = await fixture(),
      p = f.scene('scene');
    f.activate(p);
    const film = f.create(),
      d = f.doc(film.timelineId),
      ref = d.refs[0]!;
    f.command('scene', [
      {
        kind: 'addMarker',
        marker: {
          id: 'note',
          revision: 1,
          archived: false,
          frame: '0',
          endFrame: null,
          label: 'note',
          category: 'review',
        },
      },
    ]);
    const next = f.pin('scene');
    expect(f.doc(film.timelineId)).toEqual(d);
    expect(
      (
        f.h.store.editorRead({ kind: 'film', id: film.timelineId })!.data.refs as FilmView['refs']
      )[0]!.status,
    ).toBe('newer_scene_build');
    const before = f.h.snapshot();
    error(
      () =>
        f.command(film.timelineId, [
          { kind: 'updateSceneRefPin', refId: ref.refId, oldPin: next, newPin: p },
        ]),
      'EDITOR_COMPOSITION_CONFLICT',
    );
    expect(f.h.snapshot()).toEqual(before);
    f.command(film.timelineId, [
      { kind: 'updateSceneRefPin', refId: ref.refId, oldPin: p, newPin: next },
    ]);
    expect(f.doc(film.timelineId).refs[0]!.pin).toEqual(next);
    f.invariant(film.timelineId);
  });
  it('reorder/remove/updatePin undo, redo and restore preserve exact document bytes and ref rows; branching drops redo', async () => {
    const f = await fixture(),
      a = f.scene('a'),
      b = f.scene('b', '60');
    f.activate(a);
    const film = f.create(),
      first = f.doc(film.timelineId).refs[0]!;
    f.command(film.timelineId, [{ kind: 'insertSceneRef', refId: 'b', pin: b, startFrame: '30' }]);
    const original = editorCanonical(f.doc(film.timelineId));
    f.command(film.timelineId, [{ kind: 'moveSceneRef', refId: 'b', startFrame: '0' }]);
    expect(f.doc(film.timelineId).refs.map((r) => r.refId)).toEqual(['b', first.refId]);
    f.command(film.timelineId, [{ kind: 'undo' }]);
    expect(editorCanonical(f.doc(film.timelineId))).toBe(original);
    f.command(film.timelineId, [{ kind: 'redo' }]);
    f.command(film.timelineId, [{ kind: 'removeSceneRef', refId: 'b' }]);
    f.command(film.timelineId, [{ kind: 'restoreRevision', revision: 2 }]);
    expect(editorCanonical(f.doc(film.timelineId))).toBe(original);
    f.command(film.timelineId, [{ kind: 'undo' }]);
    f.command(film.timelineId, [{ kind: 'removeSceneRef', refId: first.refId }]);
    error(() => f.command(film.timelineId, [{ kind: 'redo' }]), 'EDITOR_HISTORY_CONFLICT');
    f.invariant(film.timelineId);
  });
  it('timeline and history CAS conflicts, command-id replay and changed digest all leave snapshots atomic', async () => {
    const f = await fixture();
    const film = f.create(),
      head = f.h.store.editorRead({ kind: 'timeline', id: film.timelineId })!;
    const input: EditorCommand = {
      schemaVersion: 1,
      actorKind: 'fixture',
      commandId: 'cas',
      timelineId: film.timelineId,
      expectedTimelineRevision: head.revision,
      expectedHistoryCursorId: null,
      operations: [
        {
          kind: 'resizeFilmPlaceholder',
          markerId: f.doc(film.timelineId).markers[0]!.id,
          expectedFrames: '60',
          newDurationFrames: '90',
        },
      ],
    };
    const receipt = f.h.store.editorCommand(input, 'corr'),
      before = f.h.snapshot();
    expect(f.h.store.editorCommand(input, 'corr')).toEqual(receipt);
    expect(f.h.snapshot()).toEqual(before);
    error(
      () => f.h.store.editorCommand({ ...input, commandId: 'stale' }, 'corr'),
      'EDITOR_REVISION_CONFLICT',
    );
    error(
      () =>
        f.h.store.editorCommand(
          { ...input, commandId: 'cursor', expectedTimelineRevision: 2 },
          'corr',
        ),
      'EDITOR_HISTORY_CONFLICT',
    );
    error(
      () => f.h.store.editorCommand({ ...input, operations: [{ kind: 'undo' }] }, 'corr'),
      'EDITOR_COMMAND_ID_REUSED',
    );
    expect(f.h.snapshot()).toEqual(before);
    f.invariant(film.timelineId);
  });
  it('archive guard names every pinning Film and history may deliberately restore an archived Scene pin', async () => {
    const f = await fixture(),
      p = f.scene('pinned'),
      alternative = f.scene('alternative');
    f.activate(p);
    const one = f.create('one'),
      two = f.create('two');
    f.activate(alternative);
    const archive = () =>
      f.h.root({
        kind: 'archiveAssembly',
        assemblyId: p.assemblyId,
        expectedAssemblyRevision: 1,
        expectedTimelineRevision: p.timelineRevision,
      });
    try {
      archive();
      throw new Error('expected guard');
    } catch (e) {
      expect(e).toBeInstanceOf(EditorError);
      expect((e as EditorError).code).toBe('EDITOR_ASSEMBLY_PINNED');
      expect((e as EditorError).affectedIds).toEqual(
        expect.arrayContaining([expect.stringContaining('one'), expect.stringContaining('two')]),
      );
    }
    for (const film of [one, two])
      f.command(film.timelineId, [
        { kind: 'removeSceneRef', refId: f.doc(film.timelineId).refs[0]!.refId },
      ]);
    archive();
    f.command(one.timelineId, [{ kind: 'undo' }]);
    expect(
      (
        f.h.store.editorRead({ kind: 'film', id: one.timelineId })!.data.refs as FilmView['refs']
      )[0]!.status,
    ).toBe('scene_archived');
    f.invariant(one.timelineId);
    f.invariant(two.timelineId);
  });
  it('Scene-to-Film composition and Film-to-Shot refs refuse at the service with no writes', async () => {
    const f = await fixture(),
      scene = f.scene('scene');
    f.activate(scene);
    const film = f.create();
    const before = f.h.snapshot();
    error(
      () =>
        f.command('scene', [
          {
            kind: 'insertAssemblyRevision',
            child: {
              assemblyId: film.assemblyId,
              assemblyRevision: 1,
              timelineId: film.timelineId,
              timelineRevision: 1,
            },
            destinationFrame: '30',
            targetTracks: [],
          },
        ]),
      'EDITOR_ASSEMBLY_CYCLE',
    );
    error(
      () =>
        f.command(film.timelineId, [
          {
            kind: 'insertSceneRef',
            refId: 'bad',
            pin: {
              assemblyId: 'assembly',
              assemblyRevision: 1,
              timelineId: 'timeline',
              timelineRevision: 1,
            },
            startFrame: '30',
          },
        ]),
      'EDITOR_ASSEMBLY_CYCLE',
    );
    expect(f.h.snapshot()).toEqual(before);
  });
  it('database uses the exact composite candidate key and rows/revisions reject mutation/deletion', async () => {
    const f = await fixture(),
      p = f.scene('scene');
    f.activate(p);
    const film = f.create();
    const fk = f.h.db.prepare('PRAGMA foreign_key_list(studio_film_revision_refs)').all();
    expect(
      fk
        .filter((r) => r.table === 'studio_timeline_revisions' && Number(r.id) === 0)
        .map((r) => r.to),
    ).toEqual(['assembly_id', 'assembly_revision', 'timeline_id', 'revision']);
    expect(() =>
      f.h.db
        .prepare('UPDATE studio_film_revision_refs SET start_frame=1 WHERE timeline_id=?')
        .run(film.timelineId),
    ).toThrow('film_refs_immutable');
    expect(() =>
      f.h.db
        .prepare('DELETE FROM studio_film_revision_refs WHERE timeline_id=?')
        .run(film.timelineId),
    ).toThrow('film_refs_no_delete');
    expect(() =>
      f.h.db.prepare('DELETE FROM studio_timeline_revisions WHERE timeline_id=?').run(p.timelineId),
    ).toThrow();
    expect(f.h.db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    f.invariant(film.timelineId);
  });
  it('read spans equal the single pure domain time model', async () => {
    const f = await fixture(),
      p = f.scene('scene');
    f.activate(p);
    const film = f.create(),
      d = f.doc(film.timelineId);
    const read = f.h.store.editorRead({ kind: 'film', id: film.timelineId })!;
    expect(read.data.spans).toEqual(
      filmSpans(
        d,
        (pin) =>
          f.h.store.editorRead({
            kind: 'timeline',
            id: pin.timelineId,
            revision: pin.timelineRevision,
          })!.data.document as never,
      ),
    );
    expect(read.data.previewItems).toHaveLength(1);
    f.invariant(film.timelineId);
  });
  it('a fault after ref insertion but before head update rolls back revision, rows, receipt and history', async () => {
    const f = await fixture(),
      p = f.scene('scene');
    f.activate(p);
    const film = f.create();
    f.h.db.exec(
      `CREATE TRIGGER test_film_fault BEFORE UPDATE ON studio_timelines WHEN NEW.id='${film.timelineId}' BEGIN SELECT RAISE(ABORT,'injected_after_film_refs'); END`,
    );
    const before = f.h.snapshot();
    expect(() =>
      f.command(film.timelineId, [
        { kind: 'insertSceneRef', refId: 'new', pin: p, startFrame: '30' },
      ]),
    ).toThrow('injected_after_film_refs');
    expect(f.h.snapshot()).toEqual(before);
    f.invariant(film.timelineId);
  });
  it('refuses a raw Film revision with missing rows at read time without auto-repair', async () => {
    const f = await fixture(),
      p = f.scene('scene');
    f.activate(p);
    const film = f.create(),
      d = f.doc(film.timelineId);
    f.h.run(
      'INSERT INTO studio_timeline_revisions VALUES (?,2,?,1,?,?,?)',
      film.timelineId,
      film.assemblyId,
      editorCanonical(d),
      editorHash(d),
      '2026-10-24T00:00:00.000Z',
    );
    const before = f.h.snapshot();
    error(
      () => f.h.store.editorRead({ kind: 'film', id: film.timelineId, revision: 2 }),
      'EDITOR_FILM_INTEGRITY',
    );
    expect(f.h.snapshot()).toEqual(before);
  });
  for (const field of [
    'ref_id',
    'ordinal',
    'start_frame',
    'scene_assembly_id',
    'scene_assembly_revision',
    'scene_timeline_id',
    'scene_timeline_revision',
  ] as const)
    it(`row subset trigger refuses mismatched ${field}, beside a valid insert`, async () => {
      const f = await fixture(),
        p = f.scene('scene');
      f.activate(p);
      const film = f.create(),
        d = f.doc(film.timelineId),
        ref = d.refs[0]!;
      f.h.run(
        'INSERT INTO studio_timeline_revisions VALUES (?,2,?,1,?,?,?)',
        film.timelineId,
        film.assemblyId,
        editorCanonical(d),
        editorHash(d),
        '2026-10-24T00:00:00.000Z',
      );
      const args: Record<string, string | number> = {
        timeline_id: film.timelineId,
        timeline_revision: 2,
        ref_id: ref.refId,
        ordinal: 0,
        start_frame: 0,
        scene_assembly_id: p.assemblyId,
        scene_assembly_revision: p.assemblyRevision,
        scene_timeline_id: p.timelineId,
        scene_timeline_revision: p.timelineRevision,
      };
      const keys = Object.keys(args);
      const insert = (values: Record<string, string | number>) =>
        f.h.run(
          `INSERT INTO studio_film_revision_refs (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`,
          ...keys.map((k) => values[k]!),
        );
      expect(() =>
        insert({
          ...args,
          [field]: typeof args[field] === 'number' ? args[field] + 1 : 'wrong',
        }),
      ).toThrow(field === 'scene_assembly_id' ? 'film_ref_scope' : 'film_ref_document');
      expect(() => insert(args)).not.toThrow();
      expect(
        f.h.store.editorRead({ kind: 'film', id: film.timelineId, revision: 2 })!.data.document,
      ).toEqual(d);
      f.invariant(film.timelineId);
    });
  it('raw nonexistent pin that matches its document fails the composite FK', async () => {
    const f = await fixture(),
      p = f.scene('scene');
    f.activate(p);
    const film = f.create(),
      d = f.doc(film.timelineId),
      r = d.refs[0]!;
    r.pin.timelineRevision = 999;
    f.h.run(
      'INSERT INTO studio_timeline_revisions VALUES (?,2,?,1,?,?,?)',
      film.timelineId,
      film.assemblyId,
      editorCanonical(d),
      editorHash(d),
      '2026-10-24T00:00:00.000Z',
    );
    expect(() =>
      f.h.run(
        'INSERT INTO studio_film_revision_refs VALUES (?,2,?,0,0,?,?,?,999)',
        film.timelineId,
        r.refId,
        p.assemblyId,
        p.assemblyRevision,
        p.timelineId,
      ),
    ).toThrow('FOREIGN KEY constraint failed');
  });
  it('raw Film documentKind on a Scene or Shot, and unknown kind on Film, are rejected', async () => {
    const f = await fixture(),
      p = f.scene('scene');
    f.activate(p);
    const film = f.create(),
      d = f.doc(film.timelineId);
    for (const [timeline, assembly, revision] of [
      ['scene', p.assemblyId, 3],
      ['timeline', 'assembly', 2],
      [film.timelineId, film.assemblyId, 2],
    ] as const) {
      const document = timeline === film.timelineId ? { ...d, documentKind: 'unknown' } : d;
      expect(() =>
        f.h.run(
          'INSERT INTO studio_timeline_revisions VALUES (?,?,?,1,?,?,?)',
          timeline,
          revision,
          assembly,
          editorCanonical(document),
          editorHash(document),
          '2026-10-24T00:00:00.000Z',
        ),
      ).toThrow('film_document_scope');
    }
  });
  it('stores a 2,000-ref document through a normal command and refuses the 2,001st ref atomically', async () => {
    const f = await fixture(),
      p = f.scene('scene');
    f.activate(p);
    const film = f.create(),
      d = f.doc(film.timelineId);
    d.refs = Array.from({ length: 2000 }, (_, i) => ({
      refId: `cap_${i}`,
      pin: p,
      startFrame: String(i * 30),
    }));
    // Seed a valid historic revision with every FK/trigger enabled; the proof below uses CAS.
    f.h.db.exec('BEGIN IMMEDIATE');
    try {
      f.h.run(
        'INSERT INTO studio_timeline_revisions VALUES (?,2,?,1,?,?,?)',
        film.timelineId,
        film.assemblyId,
        editorCanonical(d),
        editorHash(d),
        '2026-10-24T00:00:00.000Z',
      );
      const insert = f.h.db.prepare(
        'INSERT INTO studio_film_revision_refs VALUES (?,2,?,?,?,?,?,?,?)',
      );
      for (const [i, r] of d.refs.entries())
        insert.run(
          film.timelineId,
          r.refId,
          i,
          Number(r.startFrame),
          p.assemblyId,
          p.assemblyRevision,
          p.timelineId,
          p.timelineRevision,
        );
      f.h.run('UPDATE studio_timelines SET revision=2 WHERE id=?', film.timelineId);
      f.h.db.exec('COMMIT');
    } catch (e) {
      f.h.db.exec('ROLLBACK');
      throw e;
    }
    const started = performance.now();
    f.command(film.timelineId, [
      {
        kind: 'addMarker',
        marker: {
          id: 'cap_note',
          revision: 1,
          archived: false,
          frame: '0',
          endFrame: null,
          label: 'Cap proof',
          category: 'review',
        },
      },
    ]);
    const document = f.doc(film.timelineId);
    console.log(
      'FILM_DOCUMENT_COMMAND_CAP',
      JSON.stringify({
        refs: document.refs.length,
        bytes: Buffer.byteLength(editorCanonical(document)),
        commandAndReadMs: performance.now() - started,
      }),
    );
    expect(document.refs).toHaveLength(2000);
    const before = f.h.snapshot();
    error(
      () =>
        f.command(film.timelineId, [
          { kind: 'insertSceneRef', refId: 'over_cap', pin: p, startFrame: '60000' },
        ]),
      'EDITOR_DOCUMENT_LIMIT',
    );
    expect(f.h.snapshot()).toEqual(before);
    f.invariant(film.timelineId);
  }, 120000);
  for (const route of ['restoreRevision', 'restoreAssembly', 'setActiveAssembly'] as const)
    it(`${route} may expose an archived Scene pin, which remains resolvable and blocks preflight`, async () => {
      const f = await fixture(),
        p = f.scene('pinned'),
        other = f.scene('other');
      f.activate(p);
      const film = f.create();
      f.activate(other);
      if (route === 'restoreAssembly')
        f.h.root({
          kind: 'archiveAssembly',
          assemblyId: film.assemblyId,
          expectedAssemblyRevision: 1,
          expectedTimelineRevision: 1,
        });
      else
        f.command(film.timelineId, [
          { kind: 'removeSceneRef', refId: f.doc(film.timelineId).refs[0]!.refId },
        ]);
      f.h.root({
        kind: 'archiveAssembly',
        assemblyId: p.assemblyId,
        expectedAssemblyRevision: 1,
        expectedTimelineRevision: p.timelineRevision,
      });
      if (route === 'restoreAssembly') {
        f.h.root({
          kind: 'restoreAssembly',
          assemblyId: film.assemblyId,
          expectedAssemblyRevision: 2,
          expectedTimelineRevision: 2,
        });
      } else f.command(film.timelineId, [{ kind: 'restoreRevision', revision: 1 }]);
      if (route === 'setActiveAssembly')
        f.h.root({
          kind: 'setActiveAssembly',
          ownerId: film.ownerId,
          expectedOwnerRevision: 1,
          assemblyId: film.assemblyId,
          expectedAssemblyRevision: 1,
        });
      const read = f.h.store.editorRead({ kind: 'film', id: film.timelineId })!;
      expect((read.data.refs as FilmView['refs'])[0]!.status).toBe('scene_archived');
      const service = new StudioRenderService(
        f.h.store.renderRepository(),
        new StudioEditorService(f.h.store),
        new FakeRenderTools(),
        () => 'D:\\configured-tools',
        new ManagedAssetStore(path.join(f.h.dir, 'assets')),
      );
      const snapshot = read.data.snapshot as { assembly_revision: number };
      const before = f.h.snapshot();
      const preflight = await service.preflight({
        pin: {
          assemblyId: film.assemblyId,
          assemblyRevision: snapshot.assembly_revision,
          timelineId: film.timelineId,
          timelineRevision: read.revision,
        },
      });
      expect(preflight.ready).toBe(false);
      expect(preflight.blockers).toContainEqual({
        code: 'film_ref_archived',
        severity: 'error',
        ids: [f.doc(film.timelineId).refs[0]!.refId],
      });
      expect(f.h.snapshot()).toEqual(before);
      f.invariant(film.timelineId);
    });
  it('an unavailable source through a Scene ref blocks preflight with the refId', async () => {
    const f = await fixture(),
      p = f.scene('scene');
    f.activate(p);
    const film = f.create();
    const service = new StudioRenderService(
      f.h.store.renderRepository(),
      new StudioEditorService(f.h.store),
      new FakeRenderTools(),
      () => 'D:\\configured-tools',
      new ManagedAssetStore(path.join(f.h.dir, 'assets')),
    );
    const input = {
      pin: {
        assemblyId: film.assemblyId,
        assemblyRevision: 1,
        timelineId: film.timelineId,
        timelineRevision: 1,
      },
    };
    expect(
      (await service.preflight(input)).blockers.some((b) => b.code === 'EDITOR_SOURCE_UNAVAILABLE'),
    ).toBe(false);
    f.h.run(
      "UPDATE studio_imported_assets SET revision=revision+1,archived_at='2026-10-24T00:00:00.000Z',updated_at='2026-10-24T00:00:00.000Z' WHERE id='asset_video'",
    );
    expect((await service.preflight(input)).blockers).toContainEqual({
      code: 'EDITOR_SOURCE_UNAVAILABLE',
      severity: 'error',
      ids: [f.doc(film.timelineId).refs[0]!.refId],
    });
    f.invariant(film.timelineId);
  });
  for (const kind of ['shot', 'film'] as const)
    it(`raw Film → ${kind} rows are refused even when their document matches`, async () => {
      const f = await fixture(),
        p = f.scene('scene');
      f.activate(p);
      const film = f.create(),
        another = f.create();
      const d = f.doc(film.timelineId),
        r = d.refs[0]!;
      r.pin =
        kind === 'shot'
          ? {
              assemblyId: 'assembly',
              assemblyRevision: 1,
              timelineId: 'timeline',
              timelineRevision: 1,
            }
          : {
              assemblyId: another.assemblyId,
              assemblyRevision: 1,
              timelineId: another.timelineId,
              timelineRevision: 1,
            };
      error(
        () =>
          f.command(film.timelineId, [
            { kind: 'replaceSceneRef', refId: r.refId, oldPin: p, newPin: r.pin },
          ]),
        'EDITOR_ASSEMBLY_CYCLE',
      );
      f.h.run(
        'INSERT INTO studio_timeline_revisions VALUES (?,2,?,1,?,?,?)',
        film.timelineId,
        film.assemblyId,
        editorCanonical(d),
        editorHash(d),
        '2026-10-24T00:00:00.000Z',
      );
      expect(() =>
        f.h.run(
          'INSERT INTO studio_film_revision_refs VALUES (?,2,?,0,0,?,?,?,?)',
          film.timelineId,
          r.refId,
          r.pin.assemblyId,
          r.pin.assemblyRevision,
          r.pin.timelineId,
          r.pin.timelineRevision,
        ),
      ).toThrow('film_ref_scope');
    });
  it('raw Scene origins cannot insert a Film child', async () => {
    const f = await fixture(),
      p = f.scene('scene');
    f.activate(p);
    const film = f.create();
    expect(() =>
      f.h.run(
        "INSERT INTO studio_assembly_revision_origins VALUES (?,?,'bad_film',?,1,?,1,'{}')",
        p.timelineId,
        p.timelineRevision,
        film.assemblyId,
        film.timelineId,
      ),
    ).toThrow('film_child_cycle');
    f.invariant(film.timelineId);
  });
  it('a Shot update followed by explicit Scene update never advances the Film pin', async () => {
    const f = await fixture();
    f.h.command(setupOperations(coreDocument(1)));
    const shot = f.pin('timeline'),
      scene = f.scene('scene');
    f.command('scene', [
      { kind: 'delete', clipIds: ['clip_0'], linkedClipIds: ['clip_0'] },
      {
        kind: 'insertAssemblyRevision',
        child: shot,
        destinationFrame: '0',
        targetTracks: coreDocument(1).tracks.map((t, i) => ({ childTrackId: t.id, order: 4 + i })),
      },
    ]);
    f.activate(f.pin('scene'));
    const film = f.create(),
      before = editorCanonical(f.doc(film.timelineId));
    f.h.command([
      {
        kind: 'addMarker',
        marker: {
          id: 'shot_note',
          revision: 1,
          archived: false,
          frame: '0',
          endFrame: null,
          label: 'Shot edit',
          category: 'review',
        },
      },
    ]);
    expect(editorCanonical(f.doc(film.timelineId))).toBe(before);
    const doc = f.h.store.editorRead({ kind: 'timeline', id: scene.timelineId })!.data
        .document as ReturnType<typeof coreDocument>,
      group = doc.compositionGroups[0]!;
    f.command('scene', [
      {
        kind: 'updateFromShot',
        compositionGroupId: group.id,
        oldChild: shot,
        newChild: f.pin('timeline'),
      },
    ]);
    expect(editorCanonical(f.doc(film.timelineId))).toBe(before);
    expect(
      (
        f.h.store.editorRead({ kind: 'film', id: film.timelineId })!.data.refs as FilmView['refs']
      )[0]!.status,
    ).toBe('newer_scene_build');
    f.invariant(film.timelineId);
  });
  it('cross-content Scene pins fail at both the service and raw scope trigger', async () => {
    const f = await fixture(),
      p = f.scene('scene');
    f.activate(p);
    const film = f.create();
    const other = await f.h.app.studioWorkspaceContentsCreate({
      projectId: f.h.project.projectId,
      contentDate: '2026-10-24',
      title: 'Other',
      format: { kind: 'video', aspect: '9:16', duration: '8s', resolution: '720p' },
    });
    await f.h.app.studioScriptImport({
      mode: 'commit',
      contentId: other.id,
      strategy: 'replace',
      expectedScriptRevision: f.h.store.getKocScript(other.scriptId)!.revision,
      acceptedCharacterIdsBySceneOrder: {},
      sourceText: JSON.stringify({
        schema_version: 'echoo-script-v1',
        content: { title: 'Other', summary: '', media_type: 'video' },
        scenes: [{ order: 1, duration_sec: 8, visual_description: 'Fixture' }],
      }),
    });
    f.h.store.editorCreate(
      {
        ...f.h.base,
        kind: 'owner',
        id: 'foreign_owner',
        commandId: 'foreign_owner',
        workspaceId: 'workspace',
        contentId: other.id,
        scope: 'scene',
        sceneOrder: 1,
        shotId: null,
      },
      'corr',
    );
    f.h.store.editorCreate(
      {
        ...f.h.base,
        kind: 'assembly',
        id: 'foreign_assembly',
        commandId: 'foreign_assembly',
        ownerId: 'foreign_owner',
        expectedOwnerRevision: 1,
        title: 'Other Scene',
      },
      'corr',
    );
    f.h.store.editorCreate(
      {
        ...f.h.base,
        kind: 'timeline',
        id: 'foreign_timeline',
        commandId: 'foreign_timeline',
        assemblyId: 'foreign_assembly',
        expectedAssemblyRevision: 1,
        document: emptyEditorDocument(),
      },
      'corr',
    );
    const foreign = {
      assemblyId: 'foreign_assembly',
      assemblyRevision: 1,
      timelineId: 'foreign_timeline',
      timelineRevision: 1,
    };
    const before = f.h.snapshot();
    error(
      () =>
        f.command(film.timelineId, [
          { kind: 'insertSceneRef', refId: 'foreign', pin: foreign, startFrame: '30' },
        ]),
      'EDITOR_SCOPE_MISMATCH',
    );
    expect(f.h.snapshot()).toEqual(before);
    const d = f.doc(film.timelineId);
    d.refs = [{ refId: 'foreign', pin: foreign, startFrame: '0' }];
    f.h.run(
      'INSERT INTO studio_timeline_revisions VALUES (?,2,?,1,?,?,?)',
      film.timelineId,
      film.assemblyId,
      editorCanonical(d),
      editorHash(d),
      '2026-10-24T00:00:00.000Z',
    );
    expect(() =>
      f.h.run(
        "INSERT INTO studio_film_revision_refs VALUES (?,2,'foreign',0,0,'foreign_assembly',1,'foreign_timeline',1)",
        film.timelineId,
      ),
    ).toThrow('film_ref_scope');
  });
  it('read-only pin confirmation predicts the exact ripple/overlap command result without moving Film audio', async () => {
    const f = await fixture(),
      a = f.scene('a'),
      b = f.scene('b');
    f.activate(a);
    const film = f.create(),
      ref = f.doc(film.timelineId).refs[0]!;
    f.command(film.timelineId, [{ kind: 'insertSceneRef', refId: 'b', pin: b, startFrame: '30' }]);
    const audio = coreDocument(3),
      track = audio.tracks[2]!,
      clip = { ...audio.clips[2]!, startFrame: '30', durationFrames: '30', sourceOutPTS: '48000' };
    f.command(film.timelineId, [
      { kind: 'addTrack', track },
      { kind: 'insert', clip, mode: 'overwrite', rippleTrackIds: [], overwriteClipIds: [] },
    ]);
    f.command('a', [
      {
        kind: 'trim',
        clipId: 'clip_0',
        edge: 'out',
        sourceInPTS: '0',
        sourceOutPTS: '60',
        rippleTrackIds: [],
      },
    ]);
    const next = f.pin('a'),
      before = f.h.snapshot();
    const preview = f.h.store.editorRead({
      kind: 'film',
      id: film.timelineId,
      compareSceneRef: { refId: ref.refId, newPin: next },
    })!.data.pinUpdatePreview as FilmView['pinUpdatePreview'];
    expect(preview).toMatchObject({
      oldDurationFrames: '30',
      newDurationFrames: '60',
      deltaFrames: '30',
      filmClipsMoved: [],
      overlapChanged: [clip.id],
    });
    expect(f.h.snapshot()).toEqual(before);
    const result = f.command(film.timelineId, [
      { kind: 'updateSceneRefPin', refId: ref.refId, oldPin: ref.pin, newPin: next },
    ]);
    expect(result.overlapChanged).toEqual(preview!.overlapChanged);
    expect(f.doc(film.timelineId).clips).toEqual([clip]);
    f.invariant(film.timelineId);
  });
});
