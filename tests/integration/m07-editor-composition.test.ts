import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  EditorError,
  type EditorAssemblyPin,
  type EditorCommand,
  type EditorOperation,
  type EditorRootCommand,
  type TimelineDocumentV1,
  type EditProposalV1,
} from '../../packages/contracts/src/studio-editor';
import { editorCanonical, editorHash } from '../../packages/persistence/src/studio-editor';
import * as composition from '../../packages/domain/src/editor-composition';
import {
  commandFixture,
  coreDocument,
  setupOperations,
  seedEditorTake,
  editorNow,
  type CommandFixture,
} from '../helpers/editor-commands';
import {
  emptyEditorDocument,
  multitrackEditorDocument,
  editorFixtureDigest as digest,
  editorFixtureProbe,
} from '../helpers/editor';
import { proposalHarness } from '../helpers/editor-proposals';
import { StudioEditorService } from '../../packages/application/src/studio-editor';
import { outputFixture, toolchainFixture, renderBuilderForTest } from '../helpers/editor-render';
import { expectedComposition, expectedRichSpec } from '../helpers/editor-render-expected';
import * as render from '../../packages/domain/src/editor-render';
import { assertOnlyEngineACleanup } from '../helpers/engine-a-expected';

type Doc = TimelineDocumentV1;
type Draft = Extract<EditorRootCommand, { kind: 'createDraftFromShotOrder' }>;
describe('M07 slice 1b-ii-a composition and drafts', () => {
  const cleanups: Array<() => void> = [];
  afterEach(() => {
    for (const close of cleanups.splice(0).reverse()) close();
    vi.restoreAllMocks();
  });
  async function fixture(options: Parameters<typeof commandFixture>[0] = {}) {
    const h = await commandFixture(options);
    cleanups.push(() => h.close());
    return h;
  }
  const doc = (h: CommandFixture, id = 'timeline') =>
    h.store.editorRead({ kind: 'timeline', id })!.data.document as Doc;
  const pin = (h: CommandFixture, id = 'timeline'): EditorAssemblyPin => {
    const t = h.store.editorRead({ kind: 'timeline', id })!;
    const assemblyId = String(t.data.assembly_id);
    return {
      assemblyId,
      assemblyRevision: h.store.editorRead({ kind: 'assembly', id: assemblyId })!.revision,
      timelineId: id,
      timelineRevision: t.revision,
    };
  };
  function edit(
    h: CommandFixture,
    id: string,
    operations: EditorCommand['operations'],
    commandId: string,
  ) {
    const t = h.store.editorRead({ kind: 'timeline', id })!;
    return h.store.editorCommand(
      {
        schemaVersion: 1,
        actorKind: 'fixture',
        commandId,
        timelineId: id,
        expectedTimelineRevision: t.revision,
        expectedHistoryCursorId: t.data.history_cursor_id as string | null,
        operations,
      },
      'corr',
    );
  }
  function root(h: CommandFixture, input: EditorRootCommand) {
    return h.store.editorRootCommand(input, 'corr');
  }
  const base = { schemaVersion: 1 as const, actorKind: 'fixture' as const };
  function noWrite(h: CommandFixture, call: () => unknown, code: string, ids?: string[]) {
    const before = h.snapshot();
    try {
      call();
      throw new Error('Expected refusal');
    } catch (error) {
      expect(error).toBeInstanceOf(EditorError);
      expect((error as EditorError).code).toBe(code);
      if (ids) expect((error as EditorError).affectedIds).toEqual(expect.arrayContaining(ids));
    }
    expect(h.snapshot()).toEqual(before);
  }
  function assembly(
    h: CommandFixture,
    id: string,
    scope: 'shot' | 'scene' | 'film' = 'scene',
    contentId = h.content.id,
    sceneOrder = 1,
  ) {
    const ownerId = scope === 'shot' ? 'owner' : `${id}_owner`;
    if (scope !== 'shot')
      h.store.editorCreate(
        {
          ...h.base,
          commandId: ownerId,
          id: ownerId,
          kind: 'owner',
          workspaceId: 'workspace',
          contentId,
          scope,
          sceneOrder: scope === 'film' ? null : sceneOrder,
          shotId: null,
        },
        'corr',
      );
    h.store.editorCreate(
      {
        ...h.base,
        commandId: `${id}_create`,
        id,
        kind: 'assembly',
        ownerId,
        expectedOwnerRevision: 1,
        title: id,
      },
      'corr',
    );
    h.store.editorCreate(
      {
        ...h.base,
        commandId: `${id}_timeline_create`,
        id: `${id}_timeline`,
        kind: 'timeline',
        assemblyId: id,
        expectedAssemblyRevision: 1,
        document: emptyEditorDocument(),
      },
      'corr',
    );
    return `${id}_timeline`;
  }
  function insert(
    h: CommandFixture,
    parent: string,
    child = 'timeline',
    id = 'compose',
    destinationFrame = '30',
  ) {
    return edit(
      h,
      parent,
      [
        {
          kind: 'insertAssemblyRevision',
          child: pin(h, child),
          destinationFrame,
          targetTracks: [...doc(h, child).tracks]
            .sort((a, b) => a.order - b.order)
            .map((t, i) => ({ childTrackId: t.id, order: doc(h, parent).tracks.length + i })),
        },
      ],
      id,
    );
  }
  // Seed a historical typed snapshot, including non-authorable video transitions.
  // This fixture uses real FK/source pins; it does not weaken the public creation guard.
  function seedSnapshot(h: CommandFixture, document: Doc) {
    const old = h.head().revision,
      revision = old + 1;
    h.db.exec('BEGIN IMMEDIATE');
    try {
      h.run(
        'INSERT INTO studio_timeline_revisions VALUES (?,?,?,1,?,?,?)',
        'timeline',
        revision,
        'assembly',
        editorCanonical(document),
        editorHash(document),
        editorNow,
      );
      h.run(
        'INSERT INTO studio_timeline_revision_sources SELECT timeline_id,?,clip_id,segment_id,segment_revision,source_id,source_kind,asset_digest FROM studio_timeline_revision_sources WHERE timeline_id=? AND timeline_revision=?',
        revision,
        'timeline',
        old,
      );
      h.run('UPDATE studio_timelines SET revision=? WHERE id=?', revision, 'timeline');
      h.db.exec('COMMIT');
    } catch (error) {
      h.db.exec('ROLLBACK');
      throw error;
    }
  }
  function rich(h: CommandFixture) {
    h.command(setupOperations(coreDocument(8)));
    const d = multitrackEditorDocument(8);
    d.compositionGroups = [];
    // Gate M validates actual centered audio handles even for historical pinned children.
    d.clips[4]!.sourceInPTS = '3';
    d.clips[4]!.sourceOutPTS = '93';
    d.clips[6]!.sourceInPTS = '480';
    d.clips[6]!.sourceOutPTS = '144480';
    d.clips[0]!.fit = {
      mode: 'crop',
      crop: { x: 0.1, y: 0.2, width: 0.8, height: 0.6 },
      background: '#203040',
    };
    d.tracks[1]!.enabled = false;
    d.tracks[1]!.locked = true;
    d.clips[1]!.enabled = false;
    d.clips[1]!.locked = true;
    d.tracks[2]!.gainDb = -3;
    d.tracks[2]!.fades = { in: { length: '10', unit: 'frames', curve: 'linear' }, out: null };
    d.clips[3]!.gainDb = -7;
    d.clips[3]!.muted = true;
    d.clips[4]!.splitFromClipId = 'retired_video';
    seedSnapshot(h, d);
    return d;
  }
  function compareAll(child: Doc, parent: Doc, g: Doc['compositionGroups'][number]) {
    const mapping = g.mapping;
    const ref = (k: keyof typeof mapping, id: string) => mapping[k]!.find(([a]) => a === id)![1];
    const group = (id: string | null) => (id === null ? g.id : ref('groups', id));
    const offset = BigInt(g.offsetFrames),
      shift = (s: string) => (BigInt(s) + offset).toString();
    const ordered = [...child.tracks].sort((a, b) => a.order - b.order);
    for (const t of child.tracks)
      expect(parent.tracks.find((v) => v.id === ref('tracks', t.id))).toEqual({
        ...t,
        id: ref('tracks', t.id),
        order:
          parent.tracks.find((v) => v.id === ref('tracks', ordered[0]!.id))!.order +
          ordered.indexOf(t),
        compositionGroupId: group(t.compositionGroupId),
      });
    for (const c of child.clips)
      expect(parent.clips.find((v) => v.id === ref('clips', c.id))).toEqual({
        ...c,
        id: ref('clips', c.id),
        trackId: ref('tracks', c.trackId),
        startFrame: shift(c.startFrame),
        linkedGroupId: c.linkedGroupId ? ref('links', c.linkedGroupId) : null,
        splitFromClipId: c.splitFromClipId ? ref('clips', c.splitFromClipId) : null,
        compositionGroupId: group(c.compositionGroupId),
        origin: {
          assemblyId: g.childAssemblyId,
          assemblyRevision: g.childAssemblyRevision,
          timelineId: g.childTimelineId,
          timelineRevision: g.childTimelineRevision,
          clipId: c.id,
        },
      });
    for (const l of child.linkedGroups)
      expect(parent.linkedGroups.find((v) => v.id === ref('links', l.id))).toEqual({
        ...l,
        id: ref('links', l.id),
        clipIds: l.clipIds.map((id) => ref('clips', id)),
      });
    for (const nested of child.compositionGroups)
      expect(parent.compositionGroups.find((v) => v.id === ref('groups', nested.id))).toEqual({
        ...nested,
        id: ref('groups', nested.id),
        offsetFrames: shift(nested.offsetFrames),
        mapping: Object.fromEntries(
          Object.entries(nested.mapping).map(([kind, pairs]) => [
            kind,
            pairs?.map(([source, target]) => [source, ref(kind as keyof typeof mapping, target)]),
          ]),
        ),
      });
    for (const t of child.transitions)
      expect(parent.transitions.find((v) => v.id === ref('transitions', t.id))).toEqual({
        ...t,
        id: ref('transitions', t.id),
        fromClipId: ref('clips', t.fromClipId),
        toClipId: ref('clips', t.toClipId),
      });
    for (const m of child.markers)
      expect(parent.markers.find((v) => v.id === ref('markers', m.id))).toEqual({
        ...m,
        id: ref('markers', m.id),
        frame: shift(m.frame),
        endFrame: m.endFrame === null ? null : shift(m.endFrame),
      });
    for (const r of child.ducking)
      expect(parent.ducking.find((v) => v.id === ref('ducking', r.id))).toEqual({
        ...r,
        id: ref('ducking', r.id),
        dialogueSources: r.dialogueSources.map((e) => ({
          ...e,
          id: ref(e.kind === 'clip' ? 'clips' : 'tracks', e.id),
        })),
        destinations: r.destinations.map((e) => ({
          ...e,
          id: ref(e.kind === 'clip' ? 'clips' : 'tracks', e.id),
        })),
      });
  }
  it('builds complete Shot → Scene → Film structures from pinned children; child edits cannot change bytes until updateFromShot', async () => {
    const builder = await renderBuilderForTest();
    vi.spyOn(render, 'buildRenderSpec').mockImplementation(builder);
    const h = await fixture(),
      child = rich(h),
      shotPin = pin(h);
    const scene = assembly(h, 'scene');
    insert(h, scene, 'timeline', 'shot_scene', '30');
    const service = new StudioEditorService(h.store);
    const spec = (id: string) =>
      service.buildRenderSpec(pin(h, id), toolchainFixture, outputFixture, digest);
    const context = (id: string, ownerKind: 'shot' | 'scene' | 'film', ownerId: string) => ({
      ...pin(h, id),
      workspaceId: 'workspace',
      projectId: h.project.projectId,
      contentId: h.content.id,
      ownerId,
      ownerKind,
    });
    expect(spec('timeline').spec).toEqual(
      expectedRichSpec(child, context('timeline', 'shot', 'owner')),
    );
    const sceneExpected = expectedComposition(child, shotPin, 'shot_scene', 30);
    expect(doc(h, scene)).toEqual(sceneExpected);
    expect(spec(scene).spec).toEqual(
      expectedRichSpec(sceneExpected, context(scene, 'scene', 'scene_owner')),
    );
    expect((await h.importScript('append')).committed).toBe(true);
    const other = assembly(h, 'other', 'scene', h.content.id, 2);
    insert(h, other, 'timeline', 'other_shot', '0');
    const otherExpected = expectedComposition(child, shotPin, 'other_shot', 0);
    const film = assembly(h, 'film', 'film');
    insert(h, film, scene, 'scene_film', '0');
    const firstExpected = expectedComposition(sceneExpected, pin(h, scene), 'scene_film', 0);
    insert(h, film, other, 'other_film', '300');
    const secondExpected = expectedComposition(
      otherExpected,
      pin(h, other),
      'other_film',
      300,
      firstExpected.tracks.length,
    );
    const filmExpected: Doc = {
      ...firstExpected,
      tracks: [...firstExpected.tracks, ...secondExpected.tracks],
      clips: [...firstExpected.clips, ...secondExpected.clips],
      linkedGroups: [...firstExpected.linkedGroups, ...secondExpected.linkedGroups],
      markers: [...firstExpected.markers, ...secondExpected.markers],
      transitions: [...firstExpected.transitions, ...secondExpected.transitions],
      ducking: [...firstExpected.ducking, ...secondExpected.ducking],
      compositionGroups: [...firstExpected.compositionGroups, ...secondExpected.compositionGroups],
    };
    expect(doc(h, film)).toEqual(filmExpected);
    expect(spec(film).spec).toEqual(
      expectedRichSpec(filmExpected, context(film, 'film', 'film_owner')),
    );
    const sceneBefore = spec(scene),
      filmBefore = spec(film);
    h.command([
      { kind: 'setFit', clipId: 'clip_0', fit: { ...child.clips[0]!.fit, background: '#123456' } },
    ]);
    expect(spec(scene)).toEqual(sceneBefore);
    expect(spec(film)).toEqual(filmBefore);
    edit(
      h,
      scene,
      [
        {
          kind: 'updateFromShot',
          compositionGroupId: doc(h, scene).compositionGroups[0]!.id,
          oldChild: shotPin,
          newChild: pin(h),
        },
      ],
      'update_pinned_shot',
    );
    expect(spec(scene).digest).not.toBe(sceneBefore.digest);
    expect(spec(film)).toEqual(filmBefore); // Film still pins the previous scene revision.
    const clipId = doc(h, scene).clips.find((c) => c.segmentId === 'segment_video')!.id;
    h.run(
      "UPDATE studio_imported_assets SET archived_at=?,revision=revision+1,updated_at=? WHERE id='asset_video'",
      editorNow,
      editorNow,
    );
    expect(() => spec(scene)).toThrowError(new EditorError('EDITOR_SOURCE_UNAVAILABLE', [clipId]));
    expect(() => spec(film)).toThrowError('EDITOR_SOURCE_UNAVAILABLE');
  });
  it('keeps incomplete gaps visible before and after explicit promotion', async () => {
    const h = await fixture(),
      request = draftInput(h, 'incomplete_read');
    request.allowIncomplete = true;
    const result = root(h, request),
      expectedGaps = result.draft!.gaps;
    expect(expectedGaps).toEqual([
      { ownerId: 'owner', startFrame: '0', durationFrames: '240', reason: 'missing' },
    ]);
    expect(h.store.editorRead({ kind: 'assembly', id: request.assemblyId })!.data).toMatchObject({
      incomplete: true,
      gaps: expectedGaps,
      isDraft: true,
    });
    root(h, {
      ...base,
      commandId: 'promote_incomplete',
      kind: 'promoteDraft',
      ownerId: 'owner',
      draft: pin(h, request.timelineId),
      expectedOwnerRevision: 1,
      expectedActiveAssembly: null,
    });
    expect(h.store.editorRead({ kind: 'assembly', id: request.assemblyId })!.data).toMatchObject({
      incomplete: true,
      gaps: expectedGaps,
      isDraft: false,
    });
  });
  it('preserves every field by value, maps all origins, isolates repeated buses and makes one undo item', async () => {
    const h = await fixture(),
      child = rich(h),
      parent = assembly(h, 'scene');
    if (process.env.ECHOO_EDITOR_DROP_COMPOSITION_FIT === '1') {
      const original = composition.flattenAssembly;
      vi.spyOn(composition, 'flattenAssembly').mockImplementation((...args) => {
        const result = original(...args);
        for (const c of result.document.clips)
          c.fit = {
            mode: 'contain',
            crop: { x: 0, y: 0, width: 1, height: 1 },
            background: '#000000',
          };
        return result;
      });
    }
    const before = h.snapshot(),
      response = insert(h, parent),
      scene = doc(h, parent),
      g = scene.compositionGroups[0]!;
    compareAll(child, scene, g);
    const row = h.db
      .prepare(
        'SELECT * FROM studio_assembly_revision_origins WHERE timeline_id=? AND timeline_revision=2',
      )
      .get(parent)!;
    expect(row).toMatchObject({
      composition_group_id: g.id,
      child_assembly_id: 'assembly',
      child_assembly_revision: 1,
      child_timeline_id: 'timeline',
      child_timeline_revision: h.head().revision,
    });
    expect(JSON.parse(String(row.mapping_json))).toEqual({
      ...g.mapping,
      baseline: composition.compositionItems(scene, g),
    });
    expect(
      h.db.prepare('SELECT count(*) n FROM studio_edit_history WHERE timeline_id=?').get(parent)!.n,
    ).toBe(1);
    const replay = h.store.editorCommand(
      {
        ...base,
        commandId: 'compose',
        timelineId: parent,
        expectedTimelineRevision: 1,
        expectedHistoryCursorId: null,
        operations: [
          {
            kind: 'insertAssemblyRevision',
            child: pin(h),
            destinationFrame: '30',
            targetTracks: child.tracks.map((t, i) => ({ childTrackId: t.id, order: i })),
          },
        ],
      },
      'corr',
    );
    expect(replay).toEqual(response);
    expect(h.snapshot().assets).toBe(before.assets);
    expect(h.snapshot().studio_imported_assets).toBe(before.studio_imported_assets);
    insert(h, parent, 'timeline', 'second', '240');
    const twice = doc(h, parent),
      groups = twice.compositionGroups;
    expect(groups).toHaveLength(2);
    expect(
      groups[0]!.mapping.tracks
        .map(([, id]) => id)
        .some((id) => groups[1]!.mapping.tracks.some(([, b]) => b === id)),
    ).toBe(false);
    compareAll(child, twice, groups[1]!);
    const rows = h.snapshot();
    edit(h, parent, [{ kind: 'undo' }], 'undo');
    expect(doc(h, parent)).toEqual(scene);
    edit(h, parent, [{ kind: 'redo' }], 'redo');
    expect(doc(h, parent)).toEqual(twice);
    expect(h.snapshot().studio_imported_assets).toBe(rows.studio_imported_assets);
  });
  it('composes a film from two scene assemblies, preserving nested lineage and isolated routes', async () => {
    const h = await fixture();
    rich(h);
    const s1 = assembly(h, 'scene'),
      s2 = assembly(h, 'scene_b', 'shot'),
      film = assembly(h, 'film', 'film');
    insert(h, s1);
    insert(h, s2, 'timeline', 's2');
    insert(h, film, s1, 'film1');
    insert(h, film, s2, 'film2', '300');
    const d = doc(h, film);
    for (const child of [s1, s2])
      compareAll(
        doc(h, child),
        d,
        d.compositionGroups.find((g) => g.childTimelineId === child)!,
      );
    expect(d.clips).toHaveLength(16);
    expect(d.tracks).toHaveLength(8);
    expect(d.compositionGroups).toHaveLength(4);
    expect(d.ducking).toHaveLength(2);
    expect(
      h.db
        .prepare(
          'SELECT count(*) n FROM studio_assembly_revision_origins WHERE timeline_id=? AND timeline_revision=3',
        )
        .get(film)!.n,
    ).toBe(4);
    for (const c of d.clips) expect(c.origin!.timelineId).toMatch(/^scene/);
    for (const g of d.compositionGroups)
      for (const [, id] of g.mapping.clips)
        expect(d.clips.some((c) => c.id === id || c.splitFromClipId === id)).toBe(true);
  });
  it('keeps pins and origins unchanged after a child edit; previews ids and cleanly replaces only one group', async () => {
    const h = await fixture();
    rich(h);
    const parent = assembly(h, 'scene');
    insert(h, parent);
    insert(h, parent, 'timeline', 'second', '300');
    const old = doc(h, parent),
      g = old.compositionGroups[0]!,
      other = old.compositionGroups[1]!,
      oldPin = pin(h);
    const pins = h.snapshot().studio_timeline_revision_sources,
      origins = h.snapshot().studio_assembly_revision_origins;
    h.command(
      [
        {
          kind: 'setFit',
          clipId: 'clip_0',
          fit: {
            mode: 'contain',
            crop: { x: 0, y: 0, width: 1, height: 1 },
            background: '#123456',
          },
        },
      ],
      'child_edit',
    );
    expect(doc(h, parent)).toEqual(old);
    expect(h.snapshot().studio_timeline_revision_sources!.startsWith(pins!.slice(0, -1))).toBe(
      true,
    );
    expect(h.snapshot().studio_assembly_revision_origins).toBe(origins);
    const read = h.store.editorRead({
      kind: 'timeline',
      id: parent,
      compareComposition: { compositionGroupId: g.id, newChild: pin(h) },
    })!;
    expect(read.data.compositionDiff).toMatchObject({
      clips: { added: [], removed: [], changed: ['clip_0'] },
    });
    const untouched = composition.compositionItems(old, other);
    edit(
      h,
      parent,
      [{ kind: 'updateFromShot', compositionGroupId: g.id, oldChild: oldPin, newChild: pin(h) }],
      'update',
    );
    const updated = doc(h, parent);
    expect(
      composition.compositionItems(
        updated,
        updated.compositionGroups.find((v) => v.id === other.id)!,
      ),
    ).toEqual(untouched);
    compareAll(
      doc(h),
      updated,
      updated.compositionGroups.find((v) => v.childTimelineRevision === pin(h).timelineRevision)!,
    );
  });
  it('refuses a locally edited group with exact ids and leaves its local edit, pins and origins intact', async () => {
    const h = await fixture();
    rich(h);
    const parent = assembly(h, 'scene');
    insert(h, parent);
    const g = doc(h, parent).compositionGroups[0]!,
      clipId = g.mapping.clips[0]![1];
    edit(
      h,
      parent,
      [
        {
          kind: 'setFit',
          clipId,
          fit: {
            mode: 'contain',
            crop: { x: 0, y: 0, width: 1, height: 1 },
            background: '#123456',
          },
        },
      ],
      'local',
    );
    noWrite(
      h,
      () =>
        edit(
          h,
          parent,
          [
            {
              kind: 'updateFromShot',
              compositionGroupId: g.id,
              oldChild: pin(h),
              newChild: pin(h),
            },
          ],
          'conflict',
        ),
      'EDITOR_COMPOSITION_CONFLICT',
      [clipId],
    );
  });
  it('refuses direct and transitive assembly cycles atomically', async () => {
    const h = await fixture();
    h.command(setupOperations(coreDocument(1)));
    const scene = assembly(h, 'scene');
    noWrite(h, () => insert(h, 'timeline', 'timeline'), 'EDITOR_ASSEMBLY_CYCLE', ['assembly']);
    insert(h, scene);
    noWrite(h, () => insert(h, 'timeline', scene, 'transitive'), 'EDITOR_ASSEMBLY_CYCLE', [
      'assembly',
    ]);
  });
  it('allows ordinary split/delete inside a group and then refuses update with its conflicting ids', async () => {
    const h = await fixture();
    h.command(setupOperations(coreDocument(1)));
    const parent = assembly(h, 'scene');
    insert(h, parent);
    const g = doc(h, parent).compositionGroups[0]!,
      clipId = g.mapping.clips[0]![1];
    const split = edit(h, parent, [{ kind: 'split', clipId, frame: '60' }], 'split_group');
    expect(doc(h, parent).clips.map((c) => c.origin!.clipId)).toEqual(['clip_0', 'clip_0']);
    noWrite(
      h,
      () =>
        edit(
          h,
          parent,
          [
            {
              kind: 'updateFromShot',
              compositionGroupId: g.id,
              oldChild: pin(h),
              newChild: pin(h),
            },
          ],
          'split_conflict',
        ),
      'EDITOR_COMPOSITION_CONFLICT',
      [clipId, ...split.allocated[0]!.clipIds],
    );
    const beforeDelete = doc(h, parent),
      ids = beforeDelete.clips.map((c) => c.id);
    edit(h, parent, [{ kind: 'delete', clipIds: ids, linkedClipIds: ids }], 'delete_group');
    expect(doc(h, parent).clips).toEqual([]);
    // ENGINE-A: R1 approved — was the deleted clip id; its now-empty composition group is retired.
    const legacy = structuredClone(beforeDelete);
    legacy.clips = [];
    legacy.linkedGroups = [];
    for (const group of legacy.compositionGroups) {
      group.mapping.clips = [];
      group.mapping.links = [];
    }
    assertOnlyEngineACleanup(legacy, doc(h, parent));
    noWrite(
      h,
      () =>
        edit(
          h,
          parent,
          [
            {
              kind: 'updateFromShot',
              compositionGroupId: g.id,
              oldChild: pin(h),
              newChild: pin(h),
            },
          ],
          'delete_conflict',
        ),
      'EDITOR_COMPOSITION_CONFLICT',
      [g.id],
    );
  });
  it('refuses incomplete target tracks and forged clip origins, with successful composition as control', async () => {
    const h = await fixture();
    h.command(setupOperations(coreDocument(1)));
    const parent = assembly(h, 'scene');
    noWrite(
      h,
      () =>
        edit(
          h,
          parent,
          [
            {
              kind: 'insertAssemblyRevision',
              child: pin(h),
              destinationFrame: '0',
              targetTracks: [],
            },
          ],
          'bad_tracks',
        ),
      'EDITOR_TRACK_MAP_INVALID',
    );
    const c = {
      ...coreDocument(1).clips[0]!,
      id: 'forged',
      startFrame: '120',
      origin: { ...pin(h), clipId: 'clip_0' },
    };
    noWrite(
      h,
      () =>
        h.command([
          { kind: 'insert', clip: c, mode: 'overwrite', rippleTrackIds: [], overwriteClipIds: [] },
        ]),
      'EDITOR_TRACK_MAP_INVALID',
      ['forged'],
    );
    expect(insert(h, parent).revision).toBe(2);
  });
  it('refuses cross-content composition and a reused id with a changed payload', async () => {
    const h = await fixture();
    h.command(setupOperations(coreDocument(1)));
    const parent = assembly(h, 'scene');
    insert(h, parent);
    noWrite(h, () => insert(h, parent, 'timeline', 'compose', '31'), 'EDITOR_COMMAND_ID_REUSED');
    const content = await h.app.studioWorkspaceContentsCreate({
      projectId: h.project.projectId,
      contentDate: '2026-10-17',
      title: 'Other',
      format: { kind: 'video', aspect: '9:16', duration: '8s', resolution: '720p' },
    });
    const other = assembly(h, 'other', 'film', content.id);
    noWrite(h, () => insert(h, other, 'timeline', 'cross'), 'EDITOR_SCOPE_MISMATCH');
  });
  for (const type of ['unsupported', 'bus', 'link', 'transition', 'track'] as const)
    it(`names and refuses an ${type} element without writes`, async () => {
      const h = await fixture();
      const d = rich(h),
        parent = assembly(h, 'scene');
      let expected = 'EDITOR_TRACK_MAP_INVALID',
        ids: string[] = [];
      if (type === 'unsupported') {
        d.clips[0]!.speed = { num: 2, den: 1 };
        expected = 'EDITOR_COMPOSITION_UNSUPPORTED_ELEMENT';
        ids = ['clip', 'clip_0'];
      }
      if (type === 'bus') {
        d.ducking[0]!.destinations[0]!.id = 'absent_bus';
        ids = ['bus', 'absent_bus'];
      }
      if (type === 'link') {
        d.clips[0]!.linkedGroupId = 'absent_link';
        ids = ['link', 'absent_link'];
      }
      if (type === 'transition') {
        d.transitions[0]!.fromClipId = 'absent_clip';
        ids = ['transition', 'xfade'];
      }
      if (type === 'track') {
        d.clips[0]!.trackId = 'absent_track';
        ids = ['track', 'absent_track'];
      }
      seedSnapshot(h, d);
      noWrite(h, () => insert(h, parent), expected, ids);
    });
  it('carries unavailable metadata but refuses addition with the child clip id', async () => {
    const h = await fixture();
    h.command(setupOperations(coreDocument(1)));
    const parent = assembly(h, 'scene');
    h.run(
      'UPDATE studio_imported_assets SET archived_at=?,revision=revision+1 WHERE id=?',
      editorNow,
      'asset_video',
    );
    expect(h.head().data.sourceAvailability).toEqual([
      { clipId: 'clip_0', sourceUnavailable: true, reasonCode: 'EDITOR_SOURCE_UNAVAILABLE' },
    ]);
    noWrite(h, () => insert(h, parent), 'EDITOR_SOURCE_UNAVAILABLE', ['clip_0']);
  });
  const move: EditorOperation = {
    kind: 'move',
    moves: [{ clipId: 'clip_0', trackId: 'track_0', startFrame: '30' }],
    linkedClipIds: ['clip_0'],
    rippleTrackIds: [],
    rippleFromFrame: '0',
    rippleDeltaFrames: '0',
  };
  const policy = { id: 'policy', version: 1, digest, mode: 'review_each' as const };
  function apply(
    _h: CommandFixture,
    p: EditProposalV1,
    commandId = 'action_apply',
  ): EditorRootCommand {
    return {
      ...base,
      commandId,
      kind: 'applyProposal',
      proposalId: p.proposalId,
      proposalDigest: p.proposalDigest,
      expectedReviewRevision: 1,
      expectedTimelineRevision: p.targetTimelineRevision,
      applyPolicy: policy,
    };
  }
  it('L2 keeps modified A/B and evidence readable when an N+1 edit makes Apply B stale', async () => {
    const h = await fixture();
    h.command(setupOperations(coreDocument(1)));
    const a = proposalHarness(h, [structuredClone(move)]).produce('a').proposal;
    const response = root(h, {
      ...base,
      commandId: 'action_modify',
      kind: 'modifyProposal',
      proposalId: a.proposalId,
      proposalDigest: a.proposalDigest,
      expectedReviewRevision: 1,
      newProposalId: 'b',
      operations: [structuredClone(move)],
      reasons: [],
    });
    const b = h.store.editorRead({ kind: 'proposal', id: 'b' })!,
      beforeA = h.store.editorRead({ kind: 'proposal', id: a.proposalId });
    expect(b.data.review).toMatchObject({ state: 'pending' });
    expect(b.data.origin_proposal_id).toBe(a.proposalId);
    h.command([
      {
        kind: 'setFit',
        clipId: 'clip_0',
        fit: { mode: 'contain', crop: { x: 0, y: 0, width: 1, height: 1 }, background: '#123456' },
      },
    ]);
    noWrite(h, () => root(h, apply(h, b.data.document as EditProposalV1)), 'EDITOR_PROPOSAL_STALE');
    expect(h.db.prepare('SELECT count(*) n FROM studio_proposal_applications').get()!.n).toBe(0);
    expect(h.store.editorRead({ kind: 'proposal', id: a.proposalId })).toEqual(beforeA);
    expect(h.store.editorRead({ kind: 'proposal', id: 'b' })).toEqual(b);
    expect((b.data.document as EditProposalV1).evidence).toEqual(a.evidence);
    expect(response.proposalId).toBe('b');
    noWrite(
      h,
      () =>
        root(h, {
          ...base,
          commandId: 'modify_stale',
          kind: 'modifyProposal',
          proposalId: 'b',
          proposalDigest: String(response.proposalDigest),
          expectedReviewRevision: 1,
          newProposalId: 'c',
          operations: [structuredClone(move)],
          reasons: [],
        }),
      'EDITOR_PROPOSAL_STALE',
    );
  });
  for (const terminal of ['apply', 'modify', 'reject'] as const)
    it(`L1 refuses every new review action after ${terminal}, but replays the stored receipt first`, async () => {
      const h = await fixture();
      h.command(setupOperations(coreDocument(1)));
      const p = proposalHarness(h, [structuredClone(move)]).produce(terminal).proposal;
      const actions: EditorRootCommand[] = [
        apply(h, p),
        {
          ...base,
          commandId: 'action_modify',
          kind: 'modifyProposal',
          proposalId: p.proposalId,
          proposalDigest: p.proposalDigest,
          expectedReviewRevision: 1,
          newProposalId: 'b',
          operations: [structuredClone(move)],
          reasons: [],
        },
        {
          ...base,
          commandId: 'action_reject',
          kind: 'rejectProposal',
          proposalId: p.proposalId,
          proposalDigest: p.proposalDigest,
          expectedReviewRevision: 1,
        },
      ];
      const action = actions.find((a) => a.commandId === `action_${terminal}`)!,
        response = root(h, action);
      const rows = h.snapshot();
      expect(root(h, action)).toEqual(response);
      expect(h.snapshot()).toEqual(rows);
      for (const a of actions)
        noWrite(
          h,
          () => root(h, { ...a, commandId: `new_${a.commandId}` }),
          'EDITOR_PROPOSAL_STALE',
          [p.proposalId],
        );
    });
  function draftInput(h: CommandFixture, commandId = 'draft'): Draft {
    const content = h.db
      .prepare('SELECT revision,script_id FROM studio_workspace_content_items WHERE id=?')
      .get(h.content.id)!;
    const revision = Number(
      h.db.prepare('SELECT revision FROM koc_scripts WHERE id=?').get(content.script_id as string)!
        .revision,
    );
    return {
      ...base,
      commandId,
      kind: 'createDraftFromShotOrder',
      assemblyId: `${commandId}_assembly`,
      timelineId: `${commandId}_timeline`,
      expectedRevision: 0,
      title: 'Draft',
      ownerId: 'owner',
      expectedOwnerRevision: h.store.editorRead({ kind: 'owner', id: 'owner' })!.revision,
      contentRevision: Number(content.revision),
      scriptRevision: revision,
      output: emptyEditorDocument().output,
      allowIncomplete: false,
      shots: [
        {
          ownerId: 'owner',
          ownerRevision: h.store.editorRead({ kind: 'owner', id: 'owner' })!.revision,
          shotRevision: revision,
          shotSpecRevision: revision,
          scriptRevision: revision,
          choiceRevision: Number(
            h.db.prepare('SELECT revision FROM studio_take_choices WHERE owner_id=?').get('owner')
              ?.revision ?? 0,
          ),
          durationSeconds: 8,
        },
      ],
    };
  }
  function source(h: CommandFixture, key: string) {
    const assetId = seedEditorTake(h, key),
      sourceId = `source_${key}`;
    h.store.editorCreate(
      {
        ...h.base,
        commandId: sourceId,
        id: sourceId,
        kind: 'generatedSource',
        workspaceId: 'workspace',
        ownerId: 'owner',
        assetId,
        sha256: digest,
        probe: editorFixtureProbe(),
      },
      'corr',
    );
    return {
      sourceId,
      assetId,
      sha256: digest,
      probeProfileDigest: digest,
      probeDigest: 'b'.repeat(64),
    };
  }
  it('prefers an explicit assembly over take choices, preserves the active cut, and replays one complete draft', async () => {
    const h = await fixture();
    rich(h);
    root(h, {
      ...base,
      commandId: 'active',
      kind: 'setActiveAssembly',
      ownerId: 'owner',
      expectedOwnerRevision: 1,
      assemblyId: 'assembly',
      expectedAssemblyRevision: 1,
    });
    const picked = source(h, 'picked');
    h.root({
      kind: 'chooseTake',
      ownerId: 'owner',
      assetId: picked.assetId,
      sha256: digest,
      expectedChoiceRevision: 0,
    });
    const request = draftInput(h);
    request.shots[0]!.assembly = pin(h);
    request.shots[0]!.source = picked;
    request.allowIncomplete = true;
    const old = doc(h),
      oldRows = h.db
        .prepare('SELECT * FROM studio_edit_history WHERE timeline_id=?')
        .all('timeline');
    const response = root(h, request);
    expect(response.draft!.choices).toEqual([
      { ownerId: 'owner', selection: 'assembly', assetId: null, assembly: pin(h) },
    ]);
    compareAll(old, doc(h, request.timelineId), doc(h, request.timelineId).compositionGroups[0]!);
    expect(doc(h)).toEqual(old);
    expect(
      h.db.prepare('SELECT * FROM studio_edit_history WHERE timeline_id=?').all('timeline'),
    ).toEqual(oldRows);
    expect(h.store.editorRead({ kind: 'owner', id: 'owner' })!.data.active_assembly_id).toBe(
      'assembly',
    );
    expect(
      h.db
        .prepare(
          'SELECT receipt_kind,target_kind,before_revision,result_revision FROM studio_edit_receipts WHERE command_id=?',
        )
        .get(response.draft!.editCommandId),
    ).toEqual({
      receipt_kind: 'edit',
      target_kind: 'edit',
      before_revision: 1,
      result_revision: 2,
    });
    const rows = h.snapshot();
    expect(root(h, request)).toEqual(response);
    expect(h.snapshot()).toEqual(rows);
    expect(h.store.editorRead({ kind: 'assembly', id: request.assemblyId })!.data).toMatchObject({
      isDraft: true,
      draft: response.draft,
    });
    noWrite(h, () => root(h, { ...request, title: 'Changed' }), 'EDITOR_COMMAND_ID_REUSED');
  });
  it('uses take choice before deterministic fallback with equal createdAt, and labels fallback tentative', async () => {
    const h = await fixture();
    const z = source(h, 'z'),
      a = source(h, 'a');
    const request = draftInput(h);
    request.shots[0]!.source = a;
    const result = root(h, request);
    expect(result.draft!.choices).toEqual([
      { ownerId: 'owner', selection: 'tentative', assetId: 'take_a', assembly: null },
    ]);
    const c = doc(h, request.timelineId).clips[0]!;
    expect(c.sourceInPTS).toBe('0');
    expect(c.sourceOutPTS).toBe('240');
    expect(c.durationFrames).toBe('240');
    h.root({
      kind: 'chooseTake',
      ownerId: 'owner',
      assetId: z.assetId,
      sha256: digest,
      expectedChoiceRevision: 0,
    });
    const chosen = draftInput(h, 'chosen');
    chosen.shots[0]!.source = z;
    expect(root(h, chosen).draft!.choices[0]).toEqual({
      ownerId: 'owner',
      selection: 'take_choice',
      assetId: 'take_z',
      assembly: null,
    });
    expect(h.store.editorRead({ kind: 'assembly', id: request.assemblyId })!.data.draft).toEqual(
      result.draft,
    );
  });
  it('requires explicit incomplete policy for named missing and short gaps and refuses changed frozen input', async () => {
    const h = await fixture();
    const missing = draftInput(h);
    noWrite(h, () => root(h, missing), 'EDITOR_DRAFT_INCOMPLETE', ['owner']);
    missing.allowIncomplete = true;
    expect(root(h, missing).draft!.gaps).toEqual([
      { ownerId: 'owner', startFrame: '0', durationFrames: '240', reason: 'missing' },
    ]);
    h.command(setupOperations(coreDocument(1)));
    const short = draftInput(h, 'short');
    short.shots[0]!.assembly = pin(h);
    noWrite(h, () => root(h, short), 'EDITOR_DRAFT_INCOMPLETE');
    short.allowIncomplete = true;
    expect(root(h, short).draft!.gaps).toEqual([
      { ownerId: 'owner', startFrame: '90', durationFrames: '150', reason: 'short' },
    ]);
    const stale = draftInput(h, 'stale');
    stale.shots[0]!.assembly = pin(h);
    stale.allowIncomplete = true;
    h.command([
      {
        kind: 'setFit',
        clipId: 'clip_0',
        fit: { mode: 'contain', crop: { x: 0, y: 0, width: 1, height: 1 }, background: '#121212' },
      },
    ]);
    noWrite(h, () => root(h, stale), 'EDITOR_DRAFT_SOURCE_CHANGED');
    const changed = draftInput(h, 'script_stale');
    changed.allowIncomplete = true;
    changed.scriptRevision++;
    noWrite(h, () => root(h, changed), 'EDITOR_DRAFT_SOURCE_CHANGED');
    const src = source(h, 'z');
    const take = draftInput(h, 'choice_changed');
    take.shots[0]!.source = src;
    h.root({
      kind: 'chooseTake',
      ownerId: 'owner',
      assetId: src.assetId,
      sha256: digest,
      expectedChoiceRevision: 0,
    });
    noWrite(h, () => root(h, take), 'EDITOR_DRAFT_SOURCE_CHANGED');
  });
  it('freezes complete scene shot order and shot-spec revisions, with named gaps at fixed positions', async () => {
    const h = await fixture();
    const fields = {
      visualDescription: 'Synthetic',
      durationSeconds: 4,
      camera: '',
      dialogue: '',
      voiceOver: '',
      onScreenText: '',
      storyboardPrompt: '',
      generationNotes: '',
    };
    const saved = await h.app.studioShotSave({ contentId: h.content.id, sceneOrder: 1, fields });
    h.store.editorCreate(
      {
        ...h.base,
        commandId: 'shot2_owner',
        id: 'shot2_owner',
        kind: 'owner',
        workspaceId: 'workspace',
        contentId: h.content.id,
        scope: 'shot',
        sceneOrder: 1,
        shotId: saved.shotId,
      },
      'corr',
    );
    assembly(h, 'scene');
    const request = draftInput(h, 'scene_draft');
    request.ownerId = 'scene_owner';
    request.expectedOwnerRevision = 1;
    request.allowIncomplete = true;
    request.shots = ['owner', 'shot2_owner'].map((id) => {
      const b = h.db.prepare('SELECT * FROM studio_edit_content_owners WHERE owner_id=?').get(id)!;
      const s = h.db
        .prepare(
          'SELECT * FROM studio_shots WHERE content_id=? AND scene_order=1 AND (shot_id=? OR (is_primary=1 AND ? IS NULL))',
        )
        .get(h.content.id, b.stored_shot_id as string | null, b.stored_shot_id as string | null)!;
      return {
        ownerId: id,
        ownerRevision: 1,
        shotRevision: Number(s.revision),
        shotSpecRevision: Number(s.content_revision),
        scriptRevision: request.scriptRevision,
        choiceRevision: 0,
        durationSeconds: Number(s.duration_seconds),
      };
    });
    noWrite(
      h,
      () => root(h, { ...request, shots: [...request.shots].reverse() }),
      'EDITOR_DRAFT_SOURCE_CHANGED',
    );
    noWrite(
      h,
      () => root(h, { ...request, shots: request.shots.slice(0, 1) }),
      'EDITOR_DRAFT_SOURCE_CHANGED',
    );
    const result = await h.app.studioEditorRootCommand(request);
    expect(result.draft!.gaps).toEqual([
      { ownerId: 'owner', startFrame: '0', durationFrames: '240', reason: 'missing' },
      { ownerId: 'shot2_owner', startFrame: '240', durationFrames: '120', reason: 'missing' },
    ]);
    await h.app.studioShotSave({
      contentId: h.content.id,
      sceneOrder: 1,
      shotId: saved.shotId,
      expectedRevision: 1,
      fields: { ...fields, visualDescription: 'Changed' },
    });
    noWrite(
      h,
      () =>
        root(h, {
          ...request,
          commandId: 'shot_changed',
          assemblyId: 'shot_changed',
          timelineId: 'shot_changed_timeline',
        }),
      'EDITOR_DRAFT_SOURCE_CHANGED',
      ['shot2_owner'],
    );
  });
  for (const point of ['beforeCommit', 'afterCommit'] as const)
    it(`draft ${point} crash is atomic and recovery replays exactly one complete logical draft`, async () => {
      const h = await fixture();
      h.command(setupOperations(coreDocument(1)));
      const request = draftInput(h);
      request.allowIncomplete = true;
      request.shots[0]!.assembly = pin(h);
      const before = h.snapshot();
      h.reopen({
        editorBarrierForTesting: (p) => {
          if (p === point) throw new Error(`crash_${point}`);
        },
      });
      expect(() => root(h, request)).toThrow(`crash_${point}`);
      if (point === 'beforeCommit') expect(h.snapshot()).toEqual(before);
      const committed = point === 'afterCommit' ? h.snapshot() : undefined;
      h.reopen();
      const response = root(h, request);
      if (committed) expect(h.snapshot()).toEqual(committed);
      expect(doc(h, request.timelineId).clips).toHaveLength(1);
      expect(h.store.editorRead({ kind: 'timeline', id: request.timelineId })!.revision).toBe(2);
      expect(
        h.db
          .prepare('SELECT count(*) n FROM studio_edit_history WHERE timeline_id=?')
          .get(request.timelineId)!.n,
      ).toBe(1);
      expect(
        h.db
          .prepare('SELECT count(*) n FROM studio_timeline_revision_sources WHERE timeline_id=?')
          .get(request.timelineId)!.n,
      ).toBe(1);
      expect(
        h.db
          .prepare('SELECT count(*) n FROM studio_assembly_revision_origins WHERE timeline_id=?')
          .get(request.timelineId)!.n,
      ).toBe(1);
      expect(
        h.db.prepare('SELECT count(*) n FROM studio_assemblies WHERE id=?').get(request.assemblyId)!
          .n,
      ).toBe(1);
      expect(root(h, request)).toEqual(response);
    });
  it('promotes by CAS, retains the old cut/history, and refuses active-pointer, active-cut and draft changes', async () => {
    const h = await fixture();
    h.command(setupOperations(coreDocument(1)));
    root(h, {
      ...base,
      commandId: 'active',
      kind: 'setActiveAssembly',
      ownerId: 'owner',
      expectedOwnerRevision: 1,
      assemblyId: 'assembly',
      expectedAssemblyRevision: 1,
    });
    const request = draftInput(h);
    request.shots[0]!.assembly = pin(h);
    request.allowIncomplete = true;
    root(h, request);
    const promotion: EditorRootCommand = {
      ...base,
      commandId: 'promote',
      kind: 'promoteDraft',
      ownerId: 'owner',
      draft: pin(h, request.timelineId),
      expectedOwnerRevision: 2,
      expectedActiveAssembly: pin(h),
    };
    const old = doc(h),
      history = h.db
        .prepare('SELECT * FROM studio_edit_history WHERE timeline_id=?')
        .all('timeline');
    const result = root(h, promotion);
    expect(h.store.editorRead({ kind: 'owner', id: 'owner' })!.data.active_assembly_id).toBe(
      request.assemblyId,
    );
    expect(doc(h)).toEqual(old);
    expect(
      h.db.prepare('SELECT * FROM studio_edit_history WHERE timeline_id=?').all('timeline'),
    ).toEqual(history);
    expect(h.store.editorRead({ kind: 'assembly', id: request.assemblyId })!.data.isDraft).toBe(
      false,
    );
    expect(
      h.db
        .prepare('SELECT target_kind FROM studio_edit_receipts WHERE command_id=?')
        .get('promote')!.target_kind,
    ).toBe('promotion');
    expect(root(h, promotion)).toEqual(result);
    noWrite(
      h,
      () => root(h, { ...promotion, commandId: 'pointer_conflict' }),
      'EDITOR_PROMOTION_CONFLICT',
    );
    root(h, {
      ...base,
      commandId: 'back',
      kind: 'setActiveAssembly',
      ownerId: 'owner',
      expectedOwnerRevision: 3,
      assemblyId: 'assembly',
      expectedAssemblyRevision: 1,
    });
    const newPromotion = { ...promotion, expectedOwnerRevision: 4, commandId: 'new_promote' };
    const clipId = doc(h, request.timelineId).clips[0]!.id;
    edit(
      h,
      request.timelineId,
      [
        {
          kind: 'setFit',
          clipId,
          fit: {
            mode: 'contain',
            crop: { x: 0, y: 0, width: 1, height: 1 },
            background: '#123456',
          },
        },
      ],
      'draft_local',
    );
    noWrite(h, () => root(h, newPromotion), 'EDITOR_PROMOTION_CONFLICT');
    const fresh = { ...newPromotion, draft: pin(h, request.timelineId) };
    h.command([
      {
        kind: 'setFit',
        clipId: 'clip_0',
        fit: { mode: 'contain', crop: { x: 0, y: 0, width: 1, height: 1 }, background: '#123456' },
      },
    ]);
    noWrite(h, () => root(h, fresh), 'EDITOR_PROMOTION_CONFLICT');
    expect(root(h, { ...fresh, expectedActiveAssembly: pin(h) }).kind).toBe('promoteDraft');
  });
});
