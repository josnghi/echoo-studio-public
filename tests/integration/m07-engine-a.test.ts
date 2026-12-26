import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  EditorCommand,
  EditorOperation,
  TimelineDocumentV1 as Doc,
} from '../../packages/contracts/src/studio-editor';
import { validateTimelineDocument } from '../../packages/domain/src/editor';
import { simulateEditorCommands } from '../../packages/domain/src/editor-commands';
import {
  compositionItems,
  compositionPin,
  compositionTranslation,
} from '../../packages/domain/src/editor-composition';
import { canonicalEditorJson as canonical } from '../../packages/domain/src/editor-canonical';
import { editorHash } from '../../packages/persistence/src/studio-editor';
import { cleanupComposition } from '../../packages/domain/src/editor-composition';
import { StudioEditorService } from '../../packages/application/src/studio-editor';
import { outputFixture, toolchainFixture, renderBuilderForTest } from '../helpers/editor-render';
import { editorFixtureDigest } from '../helpers/editor';
import * as renderDomain from '../../packages/domain/src/editor-render';
import { setupOperations, type CommandFixture } from '../helpers/editor-commands';
import {
  sceneFixture,
  sceneHead,
  sceneDocument,
  sceneEnvelope,
  sceneEdit,
  scenePin,
  sceneAssembly,
  sceneInsertion,
  sceneMove,
} from '../helpers/scene-editor';

const load = () => import('../../apps/studio-web/src/scene-model.js');
const cleanups: Array<() => void> = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const close of cleanups.splice(0).reverse()) close();
});
async function fixture(n = 3) {
  const f = await sceneFixture(n);
  cleanups.push(() => f.h.close());
  const api = await load();
  const ctx = () =>
    api.sceneContext(sceneHead(f.h, f.parent), f.h.store.editorLibrary(f.h.content.id));
  return { ...f, api, ctx };
}
let sequence = 0;
function immutable(h: CommandFixture) {
  return Object.fromEntries(
    [
      'studio_timeline_revisions',
      'studio_assembly_revision_origins',
      'studio_edit_receipts',
      'studio_edit_history',
      'studio_timeline_revision_sources',
      'studio_segment_revisions',
    ].map((name) => [name, h.db.prepare(`SELECT rowid,* FROM ${name} ORDER BY rowid`).all()]),
  );
}
/** Append a pre-ENGINE-A fixture with all existing FK/immutability triggers enabled. */
function appendLegacy(h: CommandFixture, timeline: string, d: Doc) {
  validateTimelineDocument(d);
  const head = sceneHead(h, timeline),
    revision = head.revision + 1;
  h.db.exec('BEGIN IMMEDIATE');
  try {
    h.run(
      'INSERT INTO studio_timeline_revisions SELECT timeline_id,?,assembly_id,assembly_revision,?,?,created_at FROM studio_timeline_revisions WHERE timeline_id=? AND revision=?',
      revision,
      canonical(d),
      editorHash(d),
      timeline,
      head.revision,
    );
    h.run(
      'INSERT INTO studio_timeline_revision_sources SELECT timeline_id,?,clip_id,segment_id,segment_revision,source_id,source_kind,asset_digest FROM studio_timeline_revision_sources WHERE timeline_id=? AND timeline_revision=?',
      revision,
      timeline,
      head.revision,
    );
    h.run(
      'INSERT INTO studio_assembly_revision_origins SELECT timeline_id,?,composition_group_id,child_assembly_id,child_assembly_revision,child_timeline_id,child_timeline_revision,mapping_json FROM studio_assembly_revision_origins WHERE timeline_id=? AND timeline_revision=?',
      revision,
      timeline,
      head.revision,
    );
    h.run('UPDATE studio_timelines SET revision=? WHERE id=?', revision, timeline);
    h.db.exec('COMMIT');
  } catch (error) {
    h.db.exec('ROLLBACK');
    throw error;
  }
}
function unchanged(h: CommandFixture, old: ReturnType<typeof immutable>) {
  const now = immutable(h);
  for (const name of Object.keys(old))
    expect(canonical(now[name]!.slice(0, old[name]!.length))).toBe(canonical(old[name]));
}
/** Every tested success checks the actual repository transaction, snapshots and receipt. */
function success(h: CommandFixture, timeline: string, operations: EditorOperation[]) {
  const request = sceneEnvelope(h, timeline, `engine_a_${++sequence}`, operations),
    before = JSON.stringify(sceneDocument(h, timeline)),
    saved = immutable(h),
    count = () =>
      Number(
        h.db
          .prepare('SELECT count(*) AS n FROM studio_edit_history WHERE timeline_id=?')
          .get(timeline)!.n,
      ),
    nodes = count();
  const receipt = h.store.editorCommand(request, 'engine-a-test');
  expect(receipt.revision).toBe(request.expectedTimelineRevision + 1);
  expect(count()).toBe(nodes + 1);
  unchanged(h, saved);
  const after = JSON.stringify(sceneDocument(h, timeline)),
    committed = h.snapshot();
  expect(h.store.editorCommand(request, 'engine-a-test')).toEqual(receipt);
  expect(h.snapshot()).toEqual(committed);
  sceneEdit(h, timeline, `engine_a_undo_${sequence}`, [{ kind: 'undo' }]);
  expect(JSON.stringify(sceneDocument(h, timeline))).toBe(before);
  sceneEdit(h, timeline, `engine_a_redo_${sequence}`, [{ kind: 'redo' }]);
  expect(JSON.stringify(sceneDocument(h, timeline))).toBe(after);
  h.reopen();
  expect(JSON.stringify(sceneDocument(h, timeline))).toBe(after);
  unchanged(h, saved);
  references(sceneDocument(h, timeline));
  return sceneDocument(h, timeline);
}
function refusal(h: CommandFixture, request: EditorCommand, code: string) {
  const before = h.snapshot();
  expect(() => h.store.editorCommand(request, 'engine-a-test')).toThrowError(
    expect.objectContaining({ code }),
  );
  expect(h.snapshot()).toEqual(before);
}
function references(d: Doc) {
  expect(validateTimelineDocument(d)).toEqual(d);
  const kinds = {
    tracks: d.tracks,
    clips: d.clips,
    links: d.linkedGroups,
    groups: d.compositionGroups,
    markers: d.markers,
    transitions: d.transitions,
    ducking: d.ducking,
  };
  for (const g of d.compositionGroups)
    for (const [kind, pairs] of Object.entries(g.mapping))
      for (const [, id] of pairs ?? [])
        expect(kinds[kind as keyof typeof kinds].some((v) => v.id === id)).toBe(true);
  for (const c of d.clips) {
    expect(d.tracks.some((t) => t.id === c.trackId)).toBe(true);
    if (c.compositionGroupId)
      expect(d.compositionGroups.some((g) => g.id === c.compositionGroupId)).toBe(true);
    if (c.linkedGroupId)
      expect(d.linkedGroups.some((g) => g.id === c.linkedGroupId && g.clipIds.includes(c.id))).toBe(
        true,
      );
  }
  for (const t of d.tracks)
    if (t.compositionGroupId)
      expect(d.compositionGroups.some((g) => g.id === t.compositionGroupId)).toBe(true);
  for (const link of d.linkedGroups)
    for (const id of link.clipIds) expect(d.clips.some((c) => c.id === id)).toBe(true);
  for (const tr of d.transitions)
    for (const id of [tr.fromClipId, tr.toClipId])
      expect(d.clips.some((c) => c.id === id)).toBe(true);
  for (const route of d.ducking)
    for (const e of [...route.dialogueSources, ...route.destinations])
      expect((e.kind === 'clip' ? d.clips : d.tracks).some((v) => v.id === e.id)).toBe(true);
}
function packed(ctx: Awaited<ReturnType<typeof fixture>>['ctx']) {
  const c = ctx(),
    items = c.items;
  expect(items[0]?.start).toBe(0n);
  for (let i = 1; i < items.length; i++) expect(items[i]!.start).toBe(items[i - 1]!.end);
}
function deleted(d: Doc, group: Doc['compositionGroups'][number]): EditorOperation {
  const ids = d.clips
    .filter(
      (c) => c.compositionGroupId === group.id || group.mapping.clips.some(([, id]) => c.id === id),
    )
    .map((c) => c.id);
  return { kind: 'delete', clipIds: ids, linkedClipIds: ids };
}
async function alternate(
  f: Awaited<ReturnType<typeof fixture>>,
  tracks = 2,
  length = 60,
  profile = false,
) {
  const { h, shots } = f,
    owner = String(
      h.store.editorRead({ kind: 'assembly', id: scenePin(h, shots[0]!).assemblyId })!.data
        .owner_id,
    ),
    id = sceneAssembly(h, owner, `alt_${++sequence}`),
    d = structuredClone(sceneDocument(h, shots[0]!));
  d.linkedGroups = [];
  d.clips = [];
  const originals = [...d.tracks];
  d.tracks = Array.from({ length: tracks }, (_, i) => ({
    ...originals[i % 2]!,
    id: `alt_t_${i}`,
    order: i,
    revision: 1,
  }));
  for (const [i, t] of d.tracks.entries()) {
    const c = structuredClone(sceneDocument(h, shots[0]!).clips[i % 2]!);
    d.clips.push({
      ...c,
      id: `alt_c_${i}`,
      trackId: t.id,
      revision: 1,
      linkedGroupId: tracks === 2 ? 'alternate_av' : null,
      sourceOutPTS: String(c.lanes.includes('video') ? length : length * 1600),
      durationFrames: String(length),
    });
  }
  const operations = setupOperations(d);
  if (profile)
    operations.unshift({
      kind: 'setOutputProfile',
      output: { ...d.output, width: 1280, height: 720, fitPolicy: 'contain' },
      conversionPlan: [],
    });
  sceneEdit(h, id, `alt_setup_${sequence}`, operations);
  return id;
}

describe('M07 ENGINE-A acceptance on the real repository', () => {
  it('E1: fifty alternating AV replacements keep twenty tracks and ten groups', async () => {
    const f = await fixture(10),
      { h, parent, shots, api, ctx } = f,
      alt = await alternate(f);
    for (let i = 0; i < 50; i++) {
      const child = i % 2 ? shots[0]! : alt,
        b = ctx().assembly.blocks.find((b) => b.startFrame === '0')!;
      const survivingTracks = ctx().document.tracks.filter(
        (t) => t.compositionGroupId !== b.groupId,
      );
      const d = success(
        h,
        parent,
        api.replaceSceneBlock(ctx(), b.groupId, scenePin(h, child), sceneDocument(h, child))
          .operations,
      );
      expect([d.tracks.length, d.compositionGroups.length]).toEqual([20, 10]);
      expect(canonical(d.tracks.filter((t) => survivingTracks.some((v) => v.id === t.id)))).toBe(
        canonical(survivingTracks),
      );
      packed(ctx);
    }
  }, 120000);
  it('E2: fifty remove/insert rounds retain capacity and no neighbour local edits', async () => {
    const { h, parent, shots, api, ctx } = await fixture(10);
    const shot = ctx().library.scenes[0]!.shots.find((s) =>
      s.assemblies.some((a) => a.timelineId === shots[0]),
    )!;
    for (let i = 0; i < 50; i++) {
      success(
        h,
        parent,
        api.removeSceneBlock(
          ctx(),
          ctx().assembly.blocks.find((b) => b.startFrame === '0')!.groupId,
        ).operations,
      );
      expect([
        sceneDocument(h, parent).tracks.length,
        sceneDocument(h, parent).compositionGroups.length,
      ]).toEqual([18, 9]);
      const d = success(
        h,
        parent,
        api.insertSceneShot(ctx(), shot, 0, sceneDocument(h, shots[0]!)).operations,
      );
      expect([d.tracks.length, d.compositionGroups.length]).toEqual([20, 10]);
      expect(ctx().assembly.blocks.flatMap((b) => b.localEditIds)).toEqual([]);
      packed(ctx);
    }
  }, 120000);
  it('E3/E14: middle removal preserves all unrelated fields and the D-216 read model', async () => {
    const { h, parent, api, ctx } = await fixture(),
      before = sceneDocument(h, parent),
      old = ctx().assembly.blocks,
      target = old.find((b) => b.startFrame === '90')!;
    const after = success(h, parent, api.removeSceneBlock(ctx(), target.groupId).operations);
    expect(after.tracks).toEqual(
      before.tracks.filter((t) => t.compositionGroupId !== target.groupId),
    );
    expect(after.compositionGroups.some((g) => g.id === target.groupId)).toBe(false);
    for (const c of after.clips) {
      const original = before.clips.find((v) => v.id === c.id)!;
      expect(c).toEqual(
        BigInt(original.startFrame) >= 180n
          ? {
              ...original,
              startFrame: String(BigInt(original.startFrame) - 90n),
              revision: original.revision + 1,
            }
          : original,
      );
    }
    for (const g of after.compositionGroups) {
      const original = before.compositionGroups.find((v) => v.id === g.id)!;
      expect(g).toEqual(
        BigInt(original.offsetFrames) >= 180n
          ? { ...original, offsetFrames: String(BigInt(original.offsetFrames) - 90n) }
          : original,
      );
    }
    expect(ctx().assembly.blocks.map((b) => [b.groupId, b.pin, b.localEditIds])).toEqual(
      old.filter((b) => b.groupId !== target.groupId).map((b) => [b.groupId, b.pin, []]),
    );
    packed(ctx);
  });
  it('E4: deleting shot clips keeps empty user tracks', async () => {
    const { h, shots } = await fixture(1),
      before = sceneDocument(h, shots[0]!),
      ids = before.clips.map((c) => c.id);
    const after = success(h, shots[0]!, [{ kind: 'delete', clipIds: ids, linkedClipIds: ids }]);
    expect(after.tracks).toEqual(before.tracks);
    expect(after.clips).toEqual([]);
  });
  it.each(['locked', 'ducking', 'archived clip', 'reservation'] as const)(
    'E5: preserve %s composition ownership',
    async (mode) => {
      const { h, shots } = await fixture(1),
        child = sceneDocument(h, shots[0]!);
      // A distinct child pin with no AV links lets one track be deleted while another is retained.
      const owner = 'owner',
        alt = sceneAssembly(h, owner, `keep_${++sequence}`);
      sceneEdit(
        h,
        alt,
        `keep_setup_${sequence}`,
        setupOperations({
          ...child,
          clips: child.clips.map((c) => ({ ...c, linkedGroupId: null })),
          linkedGroups: [],
        }),
      );
      const extra = sceneAssembly(h, 'scene_owner', `keep_parent_${sequence}`);
      sceneEdit(h, extra, `keep_insert_${sequence}`, [sceneInsertion(h, extra, alt, '0')]);
      const d = sceneDocument(h, extra),
        g = d.compositionGroups[0]!,
        video = d.clips[0]!,
        audio = d.clips[1]!;
      if (mode === 'locked') {
        sceneEdit(h, extra, `keep_empty_${sequence}`, [
          { kind: 'delete', clipIds: [video.id], linkedClipIds: [video.id] },
        ]);
        const t = d.tracks.find((t) => t.id === video.trackId)!;
        sceneEdit(h, extra, `keep_lock_${sequence}`, [
          {
            kind: 'setTrackState',
            trackId: video.trackId,
            enabled: true,
            locked: true,
            gainDb: t.gainDb,
            muted: t.muted,
            fades: t.fades,
            audioRole: t.audioRole,
            opacityFades: t.opacityFades,
          },
        ]);
      }
      if (mode === 'ducking')
        sceneEdit(h, extra, `keep_duck_${sequence}`, [
          {
            kind: 'addTrack',
            track: {
              ...d.tracks.find((t) => t.id === audio.trackId)!,
              id: 'dialogue',
              compositionGroupId: null,
              order: 2,
              audioRole: 'dialogue',
            },
          },
          {
            kind: 'setAudioRole',
            target: { kind: 'track', id: audio.trackId },
            audioRole: 'music',
          },
          {
            kind: 'setDucking',
            route: {
              id: 'keep_route',
              enabled: true,
              dialogueSources: [{ kind: 'track', id: 'dialogue' }],
              destinations: [{ kind: 'track', id: audio.trackId }],
              profile: {
                id: 'fixture_duck',
                version: 1,
                thresholdDb: -24,
                ratio: 4,
                attackMs: 10,
                releaseMs: 100,
                rangeDb: 12,
              },
            },
          },
        ]);
      if (mode === 'reservation') {
        // The reservation is flattened and therefore mapped as an own item.
        sceneEdit(h, shots[0]!, `hold_${sequence}`, [
          {
            kind: 'addMarker',
            marker: {
              id: 'hold',
              revision: 1,
              archived: false,
              frame: '90',
              endFrame: '120',
              category: 'edit',
              label: 'own',
              reservesTime: true,
            },
          },
        ]);
        const holdParent = sceneAssembly(h, 'scene_owner', `hold_parent_${sequence}`);
        sceneEdit(h, holdParent, `hold_insert_${sequence}`, [
          sceneInsertion(h, holdParent, shots[0]!, '0'),
        ]);
        const current = sceneDocument(h, holdParent);
        const after = success(h, holdParent, [deleted(current, current.compositionGroups[0]!)]);
        expect(after.tracks).toEqual(current.tracks);
        expect(after.compositionGroups).toHaveLength(1);
        return;
      }
      if (mode === 'archived clip') {
        const archived = structuredClone(d);
        archived.clips[0]!.archived = true;
        appendLegacy(h, extra, archived);
        const result = success(h, extra, [
          { kind: 'delete', clipIds: [audio.id], linkedClipIds: [audio.id] },
        ]);
        expect(result.tracks.some((t) => t.id === video.trackId)).toBe(true);
        expect(result.compositionGroups.some((v) => v.id === g.id)).toBe(true);
        return;
      }
      const ids = mode === 'locked' ? [audio.id] : d.clips.map((c) => c.id);
      const after = success(h, extra, [{ kind: 'delete', clipIds: ids, linkedClipIds: ids }]);
      expect(
        after.tracks.some((t) => t.id === (mode === 'locked' ? video.trackId : audio.trackId)),
      ).toBe(true);
      expect(after.compositionGroups.some((v) => v.id === g.id)).toBe(true);
      if (mode === 'ducking') expect(after.tracks).toHaveLength(2);
    },
  );
  it.each(['rippleDelete', 'archiveTrack'] as const)(
    'E6: %s invokes command-local cleanup',
    async (kind) => {
      const { h, parent } = await fixture(),
        d = sceneDocument(h, parent),
        g = d.compositionGroups[1]!,
        clips = d.clips.filter((c) => c.compositionGroupId === g.id),
        ids = clips.map((c) => c.id);
      const operations: EditorOperation[] =
        kind === 'rippleDelete'
          ? [
              {
                kind,
                clipIds: ids,
                linkedClipIds: ids,
                trackIds: d.tracks.map((t) => t.id),
                startFrame: '90',
                endFrame: '180',
                reservedMarkerIds: [],
              },
            ]
          : [
              { kind: 'delete', clipIds: ids, linkedClipIds: ids },
              // archiveTrack on an already empty composed bus is covered by a pre-ENGINE-A fixture below.
            ];
      if (kind === 'archiveTrack') {
        const solo = structuredClone(d);
        solo.linkedGroups = [];
        for (const c of solo.clips) c.linkedGroupId = null;
        for (const g of solo.compositionGroups) g.mapping.links = [];
        const first = clips[0]!;
        appendLegacy(h, parent, solo);
        const result = success(h, parent, [
          { kind, trackId: first.trackId, removeClipIds: [first.id] },
          { kind, trackId: clips[1]!.trackId, removeClipIds: [clips[1]!.id] },
        ]);
        expect(result.compositionGroups.some((v) => v.id === g.id)).toBe(false);
        expect(result.tracks).toHaveLength(4);
        return;
      }
      const after = success(h, parent, operations);
      expect(after.tracks).toEqual(d.tracks.filter((t) => t.compositionGroupId !== g.id));
      expect(after.tracks).toHaveLength(4);
      expect(after.compositionGroups.some((v) => v.id === g.id)).toBe(false);
      if (kind === 'rippleDelete')
        expect(after.clips.filter((c) => BigInt(c.startFrame) === 90n)).toHaveLength(2);
    },
  );
  it('E7: stale CAS, incompatible output and limit refuse the whole replacement', async () => {
    const f = await fixture(16),
      { h, parent, api, ctx } = f;
    for (const mode of ['stale', 'profile', 'limit']) {
      const alt = await alternate(f, mode === 'limit' ? 3 : 2, 60, mode === 'profile'),
        b = ctx().assembly.blocks.find((b) => b.startFrame === '0')!,
        operations = api.replaceSceneBlock(
          ctx(),
          b.groupId,
          scenePin(h, alt),
          sceneDocument(h, alt),
        ).operations,
        request = sceneEnvelope(h, parent, `refuse_${mode}`, operations);
      if (mode === 'stale') request.expectedTimelineRevision = 1;
      refusal(
        h,
        request,
        mode === 'stale'
          ? 'EDITOR_REVISION_CONFLICT'
          : mode === 'profile'
            ? 'EDITOR_TRACK_MAP_INVALID'
            : 'EDITOR_DOCUMENT_LIMIT',
      );
    }
  });
  it('E8/E9: replace at exactly 32 tracks succeeds; seventeenth AV insert refuses', async () => {
    const f = await fixture(16),
      { h, parent, shots, api, ctx } = f,
      alt = await alternate(f),
      b = ctx().assembly.blocks.find((b) => b.startFrame === '0')!;
    const after = success(
      h,
      parent,
      api.replaceSceneBlock(ctx(), b.groupId, scenePin(h, alt), sceneDocument(h, alt)).operations,
    );
    expect(after.tracks).toHaveLength(32);
    expect(after.compositionGroups).toHaveLength(16);
    const shot = ctx().library.scenes[0]!.shots.find((s) =>
      s.assemblies.some((a) => a.timelineId === shots[0]),
    )!;
    refusal(
      h,
      sceneEnvelope(
        h,
        parent,
        'seventeenth',
        api.insertSceneShot(ctx(), shot, 16, sceneDocument(h, shots[0]!)).operations,
      ),
      'EDITOR_DOCUMENT_LIMIT',
    );
  });
  it('E10: net-zero arranging has no local edit; trim, gain, link and partial move still conflict', async () => {
    const { h, parent, api, ctx } = await fixture(),
      first = ctx().assembly.blocks.find((b) => b.startFrame === '0')!;
    success(h, parent, api.reorderSceneBlock(ctx(), first.groupId, 2).operations);
    success(h, parent, api.reorderSceneBlock(ctx(), first.groupId, 0).operations);
    expect(ctx().assembly.blocks.flatMap((b) => b.localEditIds)).toEqual([]);
    const before = sceneDocument(h, parent),
      g = before.compositionGroups.find((v) => v.id === first.groupId)!,
      ids = g.mapping.clips.map(([, id]) => id);
    success(h, parent, [sceneMove(before, [{ ids, delta: 300n }])]);
    success(h, parent, [sceneMove(sceneDocument(h, parent), [{ ids, delta: -300n }])]);
    expect(ctx().assembly.blocks.flatMap((b) => b.localEditIds)).toEqual([]);
    const baseline = compositionItems(before, g) as Parameters<typeof compositionTranslation>[0];
    for (const kind of ['trim', 'gain', 'link', 'partial', 'trackRevision']) {
      const d = structuredClone(before),
        c = d.clips.find((v) => v.id === ids[0])!;
      if (kind === 'trim') {
        c.durationFrames = '89';
        c.sourceOutPTS = '89';
      }
      if (kind === 'gain') c.gainDb = -3;
      if (kind === 'link') c.linkedGroupId = null;
      if (kind === 'partial') c.startFrame = '1';
      if (kind === 'trackRevision') d.tracks.find((t) => t.id === c.trackId)!.revision++;
      const diff = compositionTranslation(
        baseline,
        compositionItems(d, g) as Parameters<typeof compositionTranslation>[1],
        g.id,
      );
      if (kind === 'trackRevision') expect(diff.conflicts).toEqual([]);
      else if (kind === 'partial') expect(diff.conflicts.length).toBeGreaterThan(0);
      else expect(diff.conflicts, kind).toContain(c.id);
    }
    const marker = {
      id: 'm',
      revision: 1,
      frame: '0',
      endFrame: '5',
      archived: false,
      label: 'own',
    };
    expect(
      compositionTranslation({ markers: [marker] }, { markers: [{ ...marker, revision: 2 }] }, 'g')
        .conflicts,
    ).toEqual([]);
  });
  it('E11: sparse insertion preserves every existing track byte', async () => {
    const { h, parent, shots, api, ctx } = await fixture();
    success(
      h,
      parent,
      api.removeSceneBlock(ctx(), ctx().assembly.blocks.find((b) => b.startFrame === '90')!.groupId)
        .operations,
    );
    const before = sceneDocument(h, parent).tracks,
      shot = ctx().library.scenes[0]!.shots.find((s) =>
        s.assemblies.some((a) => a.timelineId === shots[1]),
      )!;
    const d = success(
      h,
      parent,
      api.insertSceneShot(ctx(), shot, 1, sceneDocument(h, shots[1]!)).operations,
    );
    expect(canonical(d.tracks.filter((t) => before.some((b) => b.id === t.id)))).toBe(
      canonical(before),
    );
  });
  it('E12/E16: nested removal, explicit Scene update and Film removal keep siblings and pins safe', async () => {
    const { h, parent, shots, api, ctx } = await fixture();
    h.store.editorCreate(
      {
        ...h.base,
        commandId: 'film_owner',
        id: 'film_owner',
        kind: 'owner',
        workspaceId: 'workspace',
        contentId: h.content.id,
        scope: 'film',
        sceneOrder: null,
        shotId: null,
      },
      'engine-a-test',
    );
    const film = sceneAssembly(h, 'film_owner', 'film'),
      sceneB = sceneAssembly(h, 'scene_owner', 'scene_b');
    sceneEdit(h, sceneB, 'b_insert', [sceneInsertion(h, sceneB, shots[0]!, '0')]);
    sceneEdit(h, film, 'film_b', [sceneInsertion(h, film, sceneB, '0')]);
    sceneEdit(h, film, 'film_a', [sceneInsertion(h, film, parent, '90')]);
    const filmBefore = JSON.stringify(sceneDocument(h, film)),
      sceneBefore = JSON.stringify(sceneDocument(h, parent)),
      a = sceneDocument(h, film).compositionGroups.find(
        (g) => g.childAssemblyId === scenePin(h, parent).assemblyId,
      )!;
    success(
      h,
      parent,
      api.removeSceneBlock(ctx(), ctx().assembly.blocks.find((b) => b.startFrame === '90')!.groupId)
        .operations,
    );
    expect(JSON.stringify(sceneDocument(h, film))).toBe(filmBefore);
    const updated = success(h, film, [
      {
        kind: 'updateFromShot',
        compositionGroupId: a.id,
        oldChild: compositionPin(a),
        newChild: scenePin(h, parent),
      },
    ]);
    const originalFilm = JSON.parse(filmBefore) as Doc,
      groupB = originalFilm.compositionGroups.find((g) => g.childTimelineId === sceneB)!;
    expect(
      canonical(
        compositionItems(
          updated,
          updated.compositionGroups.find((g) => g.id === groupB.id)!,
        ),
      ),
    ).toBe(canonical(compositionItems(originalFilm, groupB)));
    const bIds = new Set(
      sceneDocument(h, film)
        .compositionGroups.filter(
          (g) => g.childAssemblyId !== a.childAssemblyId && !g.mapping.groups?.length,
        )
        .map((g) => g.id),
    );
    expect(updated.clips.filter((c) => BigInt(c.startFrame) < 90n)).toEqual(
      (JSON.parse(filmBefore) as Doc).clips.filter((c) => BigInt(c.startFrame) < 90n),
    );
    const top = updated.compositionGroups.find((g) => g.childAssemblyId === a.childAssemblyId)!,
      nested = updated.compositionGroups.find((g) =>
        top.mapping.groups?.some(([, id]) => id === g.id),
      )!;
    const removed = success(h, film, [deleted(updated, nested)]);
    expect(
      canonical(
        compositionItems(
          removed,
          removed.compositionGroups.find((g) => g.id === groupB.id)!,
        ),
      ),
    ).toBe(canonical(compositionItems(originalFilm, groupB)));
    expect(removed.compositionGroups.some((g) => g.id === top.id)).toBe(true);
    expect(removed.compositionGroups.some((g) => g.id === nested.id)).toBe(false);
    expect(removed.compositionGroups).toHaveLength(updated.compositionGroups.length - 1);
    expect(removed.tracks).toHaveLength(updated.tracks.length - 2);
    for (const g of removed.compositionGroups)
      expect(compositionPin(g)).toEqual(
        compositionPin(updated.compositionGroups.find((v) => v.id === g.id)!),
      );
    expect(removed.clips.filter((c) => BigInt(c.startFrame) < 90n)).toEqual(
      updated.clips.filter((c) => BigInt(c.startFrame) < 90n),
    );
    expect(bIds.size).toBeGreaterThan(0);
    const sceneAfterUpdate = JSON.stringify(sceneDocument(h, parent));
    // Removing the remaining Scene A block must retire its complete nested graph.
    const remaining = success(h, film, [
      deleted(
        removed,
        removed.compositionGroups.find((g) => g.id === top.id)!,
      ),
    ]);
    expect(remaining.compositionGroups).toHaveLength(2);
    expect(remaining.tracks).toHaveLength(2);
    expect(JSON.stringify(sceneDocument(h, parent))).toBe(sceneAfterUpdate);
    expect(JSON.stringify(sceneDocument(h, parent))).not.toBe(sceneBefore);
    const sceneAfter = JSON.stringify(sceneDocument(h, parent));
    h.reopen();
    expect(JSON.stringify(sceneDocument(h, parent))).toBe(sceneAfter);
  });
  it('E13/E15: old garbage is unchanged on read and unrelated edits; next delete cleans deterministically', async () => {
    const { h, parent } = await fixture(),
      d = sceneDocument(h, parent),
      g = d.compositionGroups[0]!,
      ids = new Set(g.mapping.clips.map(([, id]) => id));
    const legacy = structuredClone(d);
    legacy.clips = legacy.clips.filter((c) => !ids.has(c.id));
    legacy.linkedGroups = legacy.linkedGroups.filter((v) => !v.clipIds.some((id) => ids.has(id)));
    const group = legacy.compositionGroups[0]!;
    group.mapping.clips = [];
    group.mapping.links = [];
    expect(canonical(validateTimelineDocument(legacy))).toBe(canonical(legacy));
    // Append an immutable legacy snapshot in this disposable fixture, never rewrite a historical row.
    appendLegacy(h, parent, legacy);
    const saved = h.snapshot();
    expect(canonical(sceneDocument(h, parent))).toBe(canonical(legacy));
    const buildRender = await renderBuilderForTest();
    vi.spyOn(renderDomain, 'buildRenderSpec').mockImplementation(buildRender);
    const render = () =>
      new StudioEditorService(h.store).buildRenderSpec(
        scenePin(h, parent),
        toolchainFixture,
        outputFixture,
        editorFixtureDigest,
      );
    const renderedBefore = render();
    h.store.editorLibrary(h.content.id);
    h.reopen();
    const renderedAfter = render();
    expect(renderedAfter.canonicalBytes).toEqual(renderedBefore.canonicalBytes);
    expect(renderedAfter.digest).toBe(renderedBefore.digest);
    expect(h.snapshot()).toEqual(saved);
    const ordinary: EditorOperation = {
      kind: 'addMarker',
      marker: {
        id: 'ordinary',
        revision: 1,
        archived: false,
        frame: '0',
        endFrame: null,
        category: 'edit',
        label: 'ordinary',
      },
    };
    const afterOrdinary = success(h, parent, [ordinary]);
    expect(afterOrdinary.tracks).toEqual(legacy.tracks);
    expect(afterOrdinary.compositionGroups).toEqual(legacy.compositionGroups);
    const op = deleted(afterOrdinary, afterOrdinary.compositionGroups[1]!);
    const run = () =>
      simulateEditorCommands(
        afterOrdinary,
        [op],
        () => ({ num: 1, den: 30 }),
        (id) => id,
      ).document;
    expect(canonical(run())).toBe(canonical(run()));
    const twice = structuredClone(run());
    cleanupComposition(twice);
    expect(canonical(twice)).toBe(canonical(run()));
    const after = success(h, parent, [op]);
    expect(after.tracks).toHaveLength(2);
    expect(after.compositionGroups).toHaveLength(1);
  });
  it('E16b: deleting one of three nested shots keeps Scene A and every Scene B object byte-identical', async () => {
    const { h, parent, shots } = await fixture();
    h.store.editorCreate(
      {
        ...h.base,
        kind: 'owner',
        id: 'film_owner_b',
        commandId: 'film_owner_b',
        workspaceId: 'workspace',
        contentId: h.content.id,
        scope: 'film',
        sceneOrder: null,
        shotId: null,
      },
      'engine-a-test',
    );
    const film = sceneAssembly(h, 'film_owner_b', 'film_b'),
      sceneB = sceneAssembly(h, 'scene_owner', 'scene_b_nested');
    sceneEdit(h, sceneB, 'nested_b_child', [sceneInsertion(h, sceneB, shots[0]!, '0')]);
    sceneEdit(h, film, 'nested_a', [sceneInsertion(h, film, parent, '0')]);
    sceneEdit(h, film, 'nested_b', [sceneInsertion(h, film, sceneB, '270')]);
    const before = sceneDocument(h, film),
      childBefore = JSON.stringify(sceneDocument(h, parent));
    const a = before.compositionGroups.find((g) => g.childTimelineId === parent)!,
      b = before.compositionGroups.find((g) => g.childTimelineId === sceneB)!,
      nested = before.compositionGroups.find(
        (g) => a.mapping.groups?.some(([, id]) => id === g.id) && g.childTimelineId === shots[1],
      )!;
    const ownB = (d: Doc) =>
      canonical(
        compositionItems(
          d,
          d.compositionGroups.find((g) => g.id === b.id)!,
        ),
      );
    const after = success(h, film, [deleted(before, nested)]);
    expect(ownB(after)).toBe(ownB(before));
    expect(after.compositionGroups.some((g) => g.id === a.id)).toBe(true);
    expect(after.compositionGroups).toHaveLength(before.compositionGroups.length - 1);
    expect(after.tracks).toHaveLength(before.tracks.length - 2);
    expect(after.clips).toEqual(before.clips.filter((c) => c.compositionGroupId !== nested.id));
    for (const g of after.compositionGroups)
      expect(compositionPin(g)).toEqual(
        compositionPin(before.compositionGroups.find((v) => v.id === g.id)!),
      );
    expect(JSON.stringify(sceneDocument(h, parent))).toBe(childBefore);
    references(after);
  });
});
