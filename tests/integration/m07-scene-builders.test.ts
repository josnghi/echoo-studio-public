import { afterEach, describe, expect, it } from 'vitest';
import { EditorError, type TimelineDocumentV1 } from '../../packages/contracts/src/studio-editor';
import {
  sceneFixture,
  sceneHead,
  sceneDocument,
  sceneEnvelope,
  sceneEdit,
  sceneMove,
  sceneReservation,
  scenePin,
  sceneAssembly,
  sceneInsertion,
} from '../helpers/scene-editor';
import { setupOperations } from '../helpers/editor-commands';
import { compareCompositionBatch } from '../helpers/engine-a-expected';

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const close of cleanups.splice(0).reverse()) close();
});
async function fixture() {
  const { updateSceneBlock } = await import('../../apps/studio-web/src/scene-model.js');
  const f = await sceneFixture();
  cleanups.push(() => f.h.close());
  const { h, parent, shots } = f,
    d = sceneDocument(h, parent);
  sceneEdit(h, parent, 'placeholders', [
    sceneMove(d, [
      { ids: d.clips.filter((c) => BigInt(c.startFrame) >= 90n).map((c) => c.id), delta: 30n },
    ]),
    sceneReservation('mid', '90', '120'),
    sceneReservation('tail', '300', '330'),
  ]);
  const c = sceneDocument(h, shots[0]!).clips.find((c) => c.lanes.includes('video'))!;
  sceneEdit(h, shots[0]!, 'new_child', [
    {
      kind: 'trim',
      clipId: c.id,
      edge: 'out',
      sourceInPTS: c.sourceInPTS,
      sourceOutPTS: '120',
      rippleTrackIds: [],
    },
  ]);
  const library = h.store.editorLibrary(h.content.id),
    scene = library.scenes[0]!.assemblies.find((a) => a.timelineId === parent)!,
    block = scene.blocks[0]!;
  const batch = updateSceneBlock(sceneHead(h, parent), library, block.groupId);
  const request = {
    ...sceneEnvelope(h, parent, 'scene_update_identity', batch.operations),
    ...batch,
  };
  return { ...f, block, request };
}
function linked(d: TimelineDocumentV1) {
  for (const g of d.linkedGroups) {
    const clips = g.clipIds.map((id) => d.clips.find((c) => c.id === id)!);
    expect(clips).toHaveLength(2);
    expect(clips.every((c) => c.linkedGroupId === g.id)).toBe(true);
    expect(clips[0]!.startFrame).toBe(clips[1]!.startFrame);
    expect(clips[0]!.durationFrames).toBe(clips[1]!.durationFrames);
  }
}

async function ownedReservationFixture() {
  const api = await import('../../apps/studio-web/src/scene-model.js');
  const f = await sceneFixture();
  cleanups.push(() => f.h.close());
  const { h, parent, shots } = f,
    ctx = () => api.sceneContext(sceneHead(h, parent), h.store.editorLibrary(h.content.id));
  sceneEdit(h, shots[0]!, 'own_reservation', [sceneReservation('own_hold', '90', '120')]);
  sceneEdit(
    h,
    parent,
    'pin_own_reservation',
    api.updateSceneBlock(ctx().head, ctx().library, ctx().assembly.blocks[0]!.groupId).operations,
  );
  const d = sceneDocument(h, parent);
  sceneEdit(h, parent, 'following_placeholder', [
    sceneMove(d, [
      { ids: d.clips.filter((c) => BigInt(c.startFrame) >= 120n).map((c) => c.id), delta: 30n },
    ]),
    sceneReservation('direct_hold', '120', '150'),
  ]);
  return {
    ...f,
    api,
    ctx,
    block: ctx().assembly.blocks.find((b) => b.pin.assemblyId === 'assembly')!,
  };
}

describe('Addendum 3: own reservations', () => {
  it.each([90, 120, 150])(
    'replace with extent %i archives own reservations before compose',
    async (length) => {
      const { h, parent, shots, api, ctx, block } = await ownedReservationFixture();
      sceneEdit(h, shots[0]!, 'fill_child_reservation', [
        { kind: 'archiveMarker', markerId: 'own_hold', expectedItemRevision: 1 },
        {
          kind: 'trim',
          clipId: 's0_c0',
          edge: 'out',
          sourceInPTS: '0',
          sourceOutPTS: String(length),
          rippleTrackIds: [],
        },
      ]);
      const before = sceneDocument(h, parent),
        oldBlocks = ctx().assembly.blocks;
      const batch = api.replaceSceneBlock(
        ctx(),
        block.groupId,
        scenePin(h, shots[0]!),
        sceneDocument(h, shots[0]!),
      );
      const own = before.markers.find((m) => m.reservesTime && m.id !== 'direct_hold')!;
      expect(batch.operations[0]).toEqual({
        kind: 'archiveMarker',
        markerId: own.id,
        expectedItemRevision: own.revision,
      });
      // ENGINE-A: R5 approved — was sign-dependent insert-before-delete after the archive prefix.
      expect(batch.operations[1]!.kind).toBe('delete');
      expect(batch.operations.at(-1)!.kind).toBe('insertAssemblyRevision');
      const shifts = batch.operations.slice(2, -1),
        insert = batch.operations.at(-1)!,
        remove = batch.operations[1]!;
      const legacy = [
        batch.operations[0]!,
        ...(length >= 120 ? [...shifts, insert, remove] : [insert, remove, ...shifts]),
      ];
      expect([...legacy].sort((a, b) => a.kind.localeCompare(b.kind))).toEqual(
        [...batch.operations].sort((a, b) => a.kind.localeCompare(b.kind)),
      );
      compareCompositionBatch(
        before,
        batch.operations,
        { [scenePin(h, shots[0]!).timelineId]: sceneDocument(h, shots[0]!) },
        legacy,
      );
      const request = {
        ...sceneEnvelope(h, parent, `own_replace_${length}`, batch.operations),
        ...batch,
      };
      const history = () =>
        h.db
          .prepare('SELECT count(*) AS n FROM studio_edit_history WHERE timeline_id=?')
          .get(parent)!.n;
      const count = Number(history());
      const receipt = h.store.editorCommand(request, 'scene-test'),
        after = sceneDocument(h, parent);
      expect(Number(history())).toBe(count + 1);
      expect(after.markers.find((m) => m.id === own.id)).toEqual({
        ...own,
        archived: true,
        revision: own.revision + 1,
      });
      const items = api.sceneItems(ctx().assembly);
      expect(items.map((i) => [String(i.start), String(i.end)])).toEqual([
        ['0', String(length)],
        [String(length), String(length + 30)],
        [String(length + 30), String(length + 120)],
        [String(length + 120), String(length + 210)],
      ]);
      for (const m of after.markers.filter((m) => !m.archived && m.reservesTime))
        expect(
          after.clips
            .filter((c) => !c.archived)
            .some(
              (c) =>
                BigInt(c.startFrame) < BigInt(m.endFrame!) &&
                BigInt(c.startFrame) + BigInt(c.durationFrames) > BigInt(m.frame),
            ),
        ).toBe(false);
      const view = ctx().assembly;
      expect(view.blocks.some((b) => b.groupId === block.groupId)).toBe(false);
      const newBlocks = view.blocks.filter(
        (b) => !oldBlocks.some((old) => old.groupId === b.groupId),
      );
      expect(newBlocks).toHaveLength(1);
      expect(newBlocks[0]).toMatchObject({ startFrame: '0', pin: scenePin(h, shots[0]!) });
      for (const old of oldBlocks.filter((b) => b.groupId !== block.groupId))
        expect(view.blocks.find((b) => b.groupId === old.groupId)?.pin).toEqual(old.pin);
      const committed = h.snapshot();
      expect(h.store.editorCommand(request, 'scene-test')).toEqual(receipt);
      expect(h.snapshot()).toEqual(committed);
      sceneEdit(h, parent, 'own_undo', [{ kind: 'undo' }]);
      expect(sceneDocument(h, parent)).toEqual(before);
      sceneEdit(h, parent, 'own_redo', [{ kind: 'redo' }]);
      expect(sceneDocument(h, parent)).toEqual(after);
      h.reopen();
      expect(sceneDocument(h, parent)).toEqual(after);
    },
  );
  it('remove archives own reservation, removes the block and packs later items; exact undo/redo/reopen', async () => {
    const { h, parent, api, ctx, block } = await ownedReservationFixture();
    const before = sceneDocument(h, parent),
      b = api.removeSceneBlock(ctx(), block.groupId);
    const request = { ...sceneEnvelope(h, parent, 'remove_owned', b.operations), ...b };
    const history = () =>
        Number(
          h.db
            .prepare('SELECT count(*) AS n FROM studio_edit_history WHERE timeline_id=?')
            .get(parent)!.n,
        ),
      count = history();
    const receipt = h.store.editorCommand(request, 'scene-test'),
      after = sceneDocument(h, parent);
    expect(history()).toBe(count + 1);
    expect(ctx().assembly.blocks.some((x) => x.groupId === block.groupId)).toBe(false);
    expect(api.sceneItems(ctx().assembly).map((i) => [String(i.start), String(i.end)])).toEqual([
      ['0', '30'],
      ['30', '120'],
      ['120', '210'],
    ]);
    expect(after.markers.find((m) => m.id !== 'direct_hold')?.archived).toBe(true);
    const committed = h.snapshot();
    expect(h.store.editorCommand(request, 'scene-test')).toEqual(receipt);
    expect(h.snapshot()).toEqual(committed);
    sceneEdit(h, parent, 'remove_owned_undo', [{ kind: 'undo' }]);
    expect(sceneDocument(h, parent)).toEqual(before);
    sceneEdit(h, parent, 'remove_owned_redo', [{ kind: 'redo' }]);
    expect(sceneDocument(h, parent)).toEqual(after);
    h.reopen();
    expect(sceneDocument(h, parent)).toEqual(after);
  });
  it('replacement without the archive prefix is an atomic EDITOR_OVERLAP characterization', async () => {
    // 2b-ii-SCENE Addendum 3: own reservations must be archived before an insert-before-delete replacement.
    const { h, parent, shots, api, ctx, block } = await ownedReservationFixture();
    sceneEdit(h, shots[0]!, 'characterization_fill', [
      { kind: 'archiveMarker', markerId: 'own_hold', expectedItemRevision: 1 },
      {
        kind: 'trim',
        clipId: 's0_c0',
        edge: 'out',
        sourceInPTS: '0',
        sourceOutPTS: '120',
        rippleTrackIds: [],
      },
    ]);
    const b = api.replaceSceneBlock(
      ctx(),
      block.groupId,
      scenePin(h, shots[0]!),
      sceneDocument(h, shots[0]!),
    );
    const request = {
      ...sceneEnvelope(h, parent, 'without_own_archive', b.operations),
      ...b,
      operations: b.operations.filter((op) => op.kind !== 'archiveMarker'),
    };
    const before = h.snapshot();
    expect(() => h.store.editorCommand(request, 'scene-test')).toThrowError(
      expect.objectContaining({ code: 'EDITOR_OVERLAP' }),
    );
    expect(h.snapshot()).toEqual(before);
  });
});
describe('M07 Scene builders — real engine gate B', () => {
  it('update: CAS, one history node, packed AV, both reservations, child bytes, replay and exact undo/redo/reopen', async () => {
    const { h, parent, shots, block, request } = await fixture();
    const before = h.snapshot(),
      oldDoc = sceneDocument(h, parent);
    const history = () =>
      h.db
        .prepare('SELECT * FROM studio_edit_history WHERE timeline_id=? ORDER BY rowid')
        .all(parent);
    const children = () =>
      h.db
        .prepare(
          'SELECT * FROM studio_timeline_revisions WHERE timeline_id<>? ORDER BY timeline_id,revision',
        )
        .all(parent);
    const oldHistory = history(),
      childBytes = children();
    let error: unknown;
    try {
      h.store.editorCommand(
        { ...request, commandId: 'stale_update', expectedTimelineRevision: 1 },
        'scene-test',
      );
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(EditorError);
    expect((error as EditorError).code).toBe('EDITOR_REVISION_CONFLICT');
    expect(h.snapshot()).toEqual(before);
    const receipt = h.store.editorCommand(request, 'scene-test'),
      updated = sceneDocument(h, parent);
    expect(receipt.revision).toBe(request.expectedTimelineRevision + 1);
    expect(history()).toHaveLength(oldHistory.length + 1);
    expect(children()).toEqual(childBytes);
    linked(updated);
    const view = h.store
      .editorLibrary(h.content.id)
      .scenes[0]!.assemblies.find((a) => a.timelineId === parent)!;
    const ranges = [
      ...view.blocks.map((b) => [b.startFrame, b.endFrame]),
      ...view.reservations.map((m) => [m.frame, m.endFrame]),
    ].sort((a, b) => Number(a[0]) - Number(b[0]));
    expect(ranges).toEqual([
      ['0', '120'],
      ['120', '150'],
      ['150', '240'],
      ['240', '330'],
      ['330', '360'],
    ]);
    expect(view.reservations).toEqual([
      { markerId: 'mid', revision: 2, frame: '120', endFrame: '150', label: 'Giữ chỗ · mid' },
      { markerId: 'tail', revision: 2, frame: '330', endFrame: '360', label: 'Giữ chỗ · tail' },
    ]);
    expect(view.blocks.find((b) => b.pin.assemblyId === block.pin.assemblyId)!.pin).toEqual(
      scenePin(h, shots[0]!),
    );
    expect(
      view.blocks.filter((b) => b.pin.assemblyId !== block.pin.assemblyId).map((b) => b.groupId),
    ).toEqual(oldDoc.compositionGroups.filter((g) => g.id !== block.groupId).map((g) => g.id));
    const committed = h.snapshot();
    expect(h.store.editorCommand(request, 'scene-test')).toEqual(receipt);
    expect(h.snapshot()).toEqual(committed);
    sceneEdit(h, parent, 'undo_update', [{ kind: 'undo' }]);
    expect(sceneDocument(h, parent)).toEqual(oldDoc);
    sceneEdit(h, parent, 'redo_update', [{ kind: 'redo' }]);
    expect(sceneDocument(h, parent)).toEqual(updated);
    h.reopen();
    expect(sceneDocument(h, parent)).toEqual(updated);
    expect(children()).toEqual(childBytes);
  });
  it('Addendum 1: update replaces exactly one group at the old start/new pin and roundtrips identities', async () => {
    const { h, parent, block, request } = await fixture();
    const before = sceneDocument(h, parent),
      beforeView = h.store
        .editorLibrary(h.content.id)
        .scenes[0]!.assemblies.find((a) => a.timelineId === parent)!;
    h.store.editorCommand(request, 'scene-test');
    const view = h.store
      .editorLibrary(h.content.id)
      .scenes[0]!.assemblies.find((a) => a.timelineId === parent)!;
    const newBlocks = view.blocks.filter(
      (b) => !beforeView.blocks.some((old) => old.groupId === b.groupId),
    );
    expect(newBlocks).toHaveLength(1);
    expect(view.blocks).toHaveLength(beforeView.blocks.length);
    expect(view.blocks.some((b) => b.groupId === block.groupId)).toBe(false);
    expect(newBlocks[0]).toMatchObject({
      startFrame: block.startFrame,
      pin: (request.operations[0] as { newChild: unknown }).newChild,
    });
    expect(
      view.blocks.filter((b) => b.groupId !== newBlocks[0]!.groupId).map((b) => [b.groupId, b.pin]),
    ).toEqual(
      beforeView.blocks.filter((b) => b.groupId !== block.groupId).map((b) => [b.groupId, b.pin]),
    );
    const after = sceneDocument(h, parent);
    sceneEdit(h, parent, 'identity_undo', [{ kind: 'undo' }]);
    expect(sceneDocument(h, parent)).toEqual(before);
    sceneEdit(h, parent, 'identity_redo', [{ kind: 'redo' }]);
    expect(sceneDocument(h, parent)).toEqual(after);
  });
});

const cases = [
  'reorder',
  'insertShot',
  'trimTail',
  'trimHead',
  'removeBlock',
  'addPlaceholder',
  'resizePlaceholder',
  'removePlaceholder',
  'replacePlaceholder',
  'update',
  'replaceBlock',
  'replaceBlockEqual',
  'replaceBlockLong',
  'closeGap',
] as const;
describe('Every Scene builder on the real store (B)', () => {
  it.each(cases)(
    '%s: whole-DB stale refusal, one node, packed lane, markers, pins and exact history',
    async (kind) => {
      const api = await import('../../apps/studio-web/src/scene-model.js');
      const { h, parent, shots } = await fixture();
      let library = h.store.editorLibrary(h.content.id),
        ctx = api.sceneContext(sceneHead(h, parent), library);
      const first = ctx.assembly.blocks.find((b) => b.startFrame === '0')!,
        middle = ctx.assembly.blocks.find((b) => b.startFrame === '120')!;
      const replacing = kind.startsWith('replaceBlock');
      let replacementPin = scenePin(h, shots[1]!),
        replacementDoc = sceneDocument(h, shots[1]!);
      if (replacing) {
        const owner = String(
          h.store.editorRead({ kind: 'assembly', id: first.pin.assemblyId })!.data.owner_id,
        );
        const alt = sceneAssembly(h, owner, 'alternate'),
          d = structuredClone(sceneDocument(h, shots[0]!)),
          length = kind === 'replaceBlockLong' ? 120 : kind === 'replaceBlockEqual' ? 90 : 60;
        for (const c of d.clips) {
          c.revision = 1; // New alternate timeline items start at revision 1, like ordinary inserts.
          c.sourceOutPTS = String(c.lanes.includes('video') ? length : length * 1600);
          c.durationFrames = String(length);
        }
        sceneEdit(h, alt, 'alternate_setup', setupOperations(d));
        replacementPin = scenePin(h, alt);
        replacementDoc = sceneDocument(h, alt);
        // Positive control: the exact replacement pin/document composes into an empty scene.
        // The batch below isolates replacement order in the existing parent.
        const validParent = sceneAssembly(h, 'scene_owner', 'valid_replacement_parent');
        sceneEdit(h, validParent, 'valid_replacement_child', [
          sceneInsertion(h, validParent, alt, '0'),
        ]);
        expect(sceneDocument(h, validParent).clips).toHaveLength(2);
      }
      if (kind === 'closeGap') {
        const d = sceneDocument(h, parent),
          m = d.markers.find((m) => m.id === 'tail')!;
        sceneEdit(h, parent, 'make_gap', [
          sceneMove(d, [
            {
              ids: d.clips.filter((c) => BigInt(c.startFrame) >= 120n).map((c) => c.id),
              delta: 15n,
            },
          ]),
          {
            kind: 'updateMarker',
            expectedItemRevision: m.revision,
            marker: { ...m, revision: m.revision + 1, frame: '315', endFrame: '345' },
          },
        ]);
      }
      library = h.store.editorLibrary(h.content.id);
      ctx = api.sceneContext(sceneHead(h, parent), library);
      const shot = library.scenes
        .flatMap((s) => s.shots)
        .find((s) => s.assemblies.some((a) => a.timelineId === shots[1]))!;
      const ranges = Object.fromEntries(
        library.scenes
          .flatMap((s) => s.shots)
          .flatMap((s) => s.segments)
          .map((s) => [`${s.segmentId}:${s.revision}`, s]),
      );
      const build = () => {
        switch (kind) {
          case 'reorder':
            return api.reorderSceneBlock(ctx, first.groupId, 4);
          case 'insertShot':
            return api.insertSceneShot(ctx, shot, 1, sceneDocument(h, shots[1]!));
          case 'trimTail':
            return api.trimSceneEdge(ctx, middle.groupId, 'out', -30n, ranges);
          case 'trimHead':
            return api.trimSceneEdge(ctx, middle.groupId, 'in', 15n, ranges);
          case 'removeBlock':
            return api.removeSceneBlock(ctx, first.groupId);
          case 'addPlaceholder':
            return api.addScenePlaceholder(ctx, shot, 1, '15', 'new_placeholder');
          case 'resizePlaceholder':
            return api.resizeScenePlaceholder(ctx, 'mid', '60');
          case 'removePlaceholder':
            return api.removeScenePlaceholder(ctx, 'mid');
          case 'replacePlaceholder':
            return api.replaceScenePlaceholder(ctx, 'mid', shot, sceneDocument(h, shots[1]!));
          case 'update':
            return api.updateSceneBlock(ctx.head, library, first.groupId);
          case 'replaceBlock':
          case 'replaceBlockEqual':
          case 'replaceBlockLong':
            return api.replaceSceneBlock(ctx, first.groupId, replacementPin, replacementDoc);
          case 'closeGap':
            return api.closeSceneGap(ctx, '120', '135');
        }
      };
      const b = build(),
        request = { ...sceneEnvelope(h, parent, `builder_${kind}`, b.operations), ...b };
      if (replacing) {
        // ENGINE-A: R5 approved — was shifts/insert/delete for positive delta, insert/delete/shifts for negative.
        const remove = b.operations[0]!,
          insert = b.operations.at(-1)!,
          shifts = b.operations.slice(1, -1);
        expect(remove.kind).toBe('delete');
        expect(insert.kind).toBe('insertAssemblyRevision');
        const length = BigInt(replacementDoc.clips[0]!.durationFrames),
          delta = length - BigInt(first.endFrame) + BigInt(first.startFrame);
        compareCompositionBatch(
          ctx.document,
          b.operations,
          { [replacementPin.timelineId]: replacementDoc },
          delta >= 0n ? [...shifts, insert, remove] : [insert, remove, ...shifts],
        );
      }
      const before = h.snapshot(),
        beforeDoc = sceneDocument(h, parent),
        oldBlocks = ctx.assembly.blocks;
      const childBytes = () =>
        h.db
          .prepare(
            'SELECT * FROM studio_timeline_revisions WHERE timeline_id<>? ORDER BY timeline_id,revision',
          )
          .all(parent);
      const history = () =>
        h.db
          .prepare('SELECT * FROM studio_edit_history WHERE timeline_id=? ORDER BY rowid')
          .all(parent);
      const children = childBytes(),
        oldHistory = history();
      let caught: unknown;
      try {
        h.store.editorCommand(
          { ...request, commandId: `stale_${kind}`, expectedTimelineRevision: 1 },
          'scene-test',
        );
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(EditorError);
      expect((caught as EditorError).code).toBe('EDITOR_REVISION_CONFLICT');
      expect(h.snapshot()).toEqual(before);
      let receipt;
      try {
        receipt = h.store.editorCommand(request, 'scene-test');
      } catch (error) {
        console.info('Refused builder batch', kind, JSON.stringify(request));
        expect(h.snapshot()).toEqual(before);
        throw error;
      }
      expect(receipt.revision).toBe(request.expectedTimelineRevision + 1);
      expect(history()).toHaveLength(oldHistory.length + 1);
      expect(childBytes()).toEqual(children);
      const afterDoc = sceneDocument(h, parent),
        view = h.store
          .editorLibrary(h.content.id)
          .scenes[0]!.assemblies.find((a) => a.timelineId === parent)!;
      linked(afterDoc);
      const items = api.sceneItems(view);
      expect(items[0]!.start).toBe(0n);
      for (let i = 1; i < items.length; i++) expect(items[i]!.start).toBe(items[i - 1]!.end);
      for (const old of beforeDoc.markers) {
        const m = afterDoc.markers.find((m) => m.id === old.id)!;
        expect(m.label).toBe(old.label);
        expect(m.id).toBe(old.id);
        const changed =
          m.frame !== old.frame || m.endFrame !== old.endFrame || m.archived !== old.archived;
        expect(m.revision).toBe(old.revision + (changed ? 1 : 0));
        if (kind !== 'resizePlaceholder' || old.id !== 'mid')
          expect(BigInt(m.endFrame!) - BigInt(m.frame)).toBe(
            BigInt(old.endFrame!) - BigInt(old.frame),
          );
      }
      expect(new Set(afterDoc.markers.map((m) => m.id)).size).toBe(afterDoc.markers.length);
      const replaced = kind === 'update' || replacing ? first : null;
      const removed = kind === 'removeBlock' ? first : replaced;
      const newBlocks = view.blocks.filter(
        (b) => !oldBlocks.some((old) => old.groupId === b.groupId),
      );
      const adds = replacing || ['insertShot', 'replacePlaceholder', 'update'].includes(kind);
      expect(newBlocks).toHaveLength(adds ? 1 : 0);
      expect(view.blocks).toHaveLength(
        oldBlocks.length +
          (kind === 'insertShot' || kind === 'replacePlaceholder'
            ? 1
            : kind === 'removeBlock'
              ? -1
              : 0),
      );
      for (const old of oldBlocks.filter((b) => b.groupId !== removed?.groupId))
        expect(view.blocks.find((b) => b.groupId === old.groupId)?.pin).toEqual(old.pin);
      if (removed) expect(view.blocks.some((b) => b.groupId === removed.groupId)).toBe(false);
      if (adds) {
        const expectedPin =
          kind === 'update'
            ? scenePin(h, shots[0]!)
            : replacing
              ? replacementPin
              : scenePin(h, shots[1]!);
        expect(newBlocks[0]!.pin).toEqual(expectedPin);
        expect(newBlocks[0]!.startFrame).toBe(replaced?.startFrame ?? '90');
      }
      const committed = h.snapshot();
      expect(h.store.editorCommand(request, 'scene-test')).toEqual(receipt);
      expect(h.snapshot()).toEqual(committed);
      sceneEdit(h, parent, `undo_${kind}`, [{ kind: 'undo' }]);
      expect(sceneDocument(h, parent)).toEqual(beforeDoc);
      sceneEdit(h, parent, `redo_${kind}`, [{ kind: 'redo' }]);
      expect(sceneDocument(h, parent)).toEqual(afterDoc);
      h.reopen();
      expect(sceneDocument(h, parent)).toEqual(afterDoc);
      expect(childBytes()).toEqual(children);
    },
  );
  it('ENGINE-A: delete before insert is valid with command-local cleanup', async () => {
    // 2b-ii-SCENE Addendum 2: engine validates composition mid-batch; builders insert before delete.
    const api = await import('../../apps/studio-web/src/scene-model.js'),
      { h, parent, shots } = await fixture();
    const child = structuredClone(sceneDocument(h, shots[1]!));
    for (const c of child.clips) {
      c.sourceOutPTS = c.lanes.includes('video') ? '60' : '96000';
      c.durationFrames = '60';
    }
    const owner = String(
        h.store.editorRead({ kind: 'assembly', id: scenePin(h, shots[1]!).assemblyId })!.data
          .owner_id,
      ),
      alt = sceneAssembly(h, owner, 'old_order_alternate');
    sceneEdit(h, alt, 'old_order_child', setupOperations(child));
    const lib = h.store.editorLibrary(h.content.id),
      ctx = api.sceneContext(sceneHead(h, parent), lib),
      block = ctx.assembly.blocks.find((b) => b.startFrame === '120')!,
      pin = scenePin(h, alt),
      b = api.replaceSceneBlock(ctx, block.groupId, pin, sceneDocument(h, alt));
    const insert = b.operations.find((op) => op.kind === 'insertAssemblyRevision')!,
      remove = b.operations.find((op) => op.kind === 'delete')!,
      shifts = b.operations.filter((op) => op !== insert && op !== remove);
    const oldOrder = {
      ...sceneEnvelope(h, parent, 'old_delete_before_insert', [remove, ...shifts, insert]),
      ...b,
      operations: [remove, ...shifts, insert],
    };
    // ENGINE-A: R1 approved — was delete-first EDITOR_TRACK_MAP_INVALID and whole-DB refusal.
    compareCompositionBatch(
      ctx.document,
      oldOrder.operations,
      { [pin.timelineId]: sceneDocument(h, alt) },
      [insert, remove, ...shifts],
    );
    expect(h.store.editorCommand(oldOrder, 'scene-test').revision).toBe(ctx.head.revision + 1);
    const request = oldOrder,
      committed = h.snapshot();
    expect(h.store.editorCommand(request, 'scene-test').revision).toBe(ctx.head.revision + 1);
    expect(h.snapshot()).toEqual(committed);
    const view = h.store
      .editorLibrary(h.content.id)
      .scenes[0]!.assemblies.find((a) => a.timelineId === parent)!;
    expect(view.blocks.some((v) => v.groupId === block.groupId)).toBe(false);
    expect(view.blocks.filter((v) => v.startFrame === block.startFrame)).toHaveLength(1);
    expect(view.blocks.find((v) => v.startFrame === block.startFrame)!.pin).toEqual(pin);
  });
  it('16 AV shots: first to last and back retain every identity, link and pin', async () => {
    const api = await import('../../apps/studio-web/src/scene-model.js'),
      f = await sceneFixture(16);
    cleanups.push(() => f.h.close());
    const { h, parent } = f,
      original = sceneDocument(h, parent),
      old = h.store.editorLibrary(h.content.id).scenes[0]!.assemblies[0]!.blocks;
    for (const [i, index] of [15, 0].entries()) {
      const lib = h.store.editorLibrary(h.content.id),
        ctx = api.sceneContext(sceneHead(h, parent), lib),
        b = api.reorderSceneBlock(ctx, old[0]!.groupId, index);
      const req = { ...sceneEnvelope(h, parent, `large_${i}`, b.operations), ...b },
        snapshot = h.snapshot(),
        rows = h.db
          .prepare('SELECT count(*) AS n FROM studio_edit_history WHERE timeline_id=?')
          .get(parent)!;
      expect(h.store.editorCommand(req, 'scene-test').revision).toBe(
        req.expectedTimelineRevision + 1,
      );
      const view = h.store.editorLibrary(h.content.id).scenes[0]!.assemblies[0]!,
        items = api.sceneItems(view);
      expect(items).toHaveLength(16);
      expect(items.findIndex((x) => x.id === old[0]!.groupId)).toBe(index);
      for (let n = 1; n < items.length; n++) expect(items[n]!.start).toBe(items[n - 1]!.end);
      expect(view.blocks.map((b) => [b.groupId, b.pin])).toEqual(
        old.map((b) => [b.groupId, b.pin]),
      );
      linked(sceneDocument(h, parent));
      expect(
        h.db
          .prepare('SELECT count(*) AS n FROM studio_edit_history WHERE timeline_id=?')
          .get(parent)!.n,
      ).toBe(Number(rows.n) + 1);
      const committed = h.snapshot();
      h.store.editorCommand(req, 'scene-test');
      expect(h.snapshot()).toEqual(committed);
      expect(committed).not.toEqual(snapshot);
    }
    expect(
      sceneDocument(h, parent).clips.map((c) => [
        c.id,
        c.startFrame,
        c.sourceInPTS,
        c.sourceOutPTS,
      ]),
    ).toEqual(original.clips.map((c) => [c.id, c.startFrame, c.sourceInPTS, c.sourceOutPTS]));
  });
});
