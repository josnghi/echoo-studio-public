import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  EditorError,
  editorCommandSchema,
  type EditorOperation,
  type TimelineDocumentV1 as Doc,
} from '../../packages/contracts/src/studio-editor';
import { validateTimelineDocument } from '../../packages/domain/src/editor';
import { validateEditorCoreDocument } from '../../packages/domain/src/editor-commands';
import { canonicalEditorJson as canonical } from '../../packages/domain/src/editor-canonical';
import {
  compositionItems,
  compositionPin,
  compositionTranslation,
  flattenAssembly,
  removeComposition,
} from '../../packages/domain/src/editor-composition';
import { editorHash } from '../../packages/persistence/src/studio-editor';
import { commandFixture, editorNow } from '../helpers/editor-commands';
import {
  av,
  allocation,
  clipOnly,
  clipItems,
  compactTracks,
  deleteClips,
  empty,
  flattenShared,
  measure,
  moveClips,
  pin,
  placement,
  removeClipOwned,
  renderTimeline,
  simulate,
  snapshot,
  spec,
} from '../helpers/track-h1';
import {
  assertOnlyEngineACleanup,
  compareCompositionBatch,
  legacyDeletion,
  simulateComparisonBatch,
  expectedEngineACleanup,
} from '../helpers/engine-a-expected';
const loadScene = () => import('../../apps/studio-web/src/scene-model.js');
let { replaceSceneBlock, removeSceneBlock, insertSceneShot, reorderSceneBlock } = {} as Awaited<
  ReturnType<typeof loadScene>
>;
beforeAll(async () => {
  ({ replaceSceneBlock, removeSceneBlock, insertSceneShot, reorderSceneBlock } = await loadScene());
});

// Measurements are emitted, never persisted by tests. The report captures the verified output.
const results: Record<string, unknown> = {};
afterAll(() => console.log('H1_MEASUREMENTS ' + JSON.stringify(results)));
function error(action: () => unknown, code: string) {
  let caught: unknown;
  try {
    action();
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(EditorError);
  expect((caught as EditorError).code).toBe(code);
  return code;
}
function isolated(n: number, prefix = 's', child = av()) {
  let d = empty();
  for (let i = 0; i < n; i++)
    d = flattenAssembly(
      d,
      child,
      placement(d, child, `${prefix}${i}`, i * 90),
      allocation(`${prefix}${i}`),
    ).document;
  return d;
}
function shared(n: number, prefix = 's', child = av(), stride = 90) {
  let d = empty();
  for (let i = 0; i < n; i++)
    d = flattenShared(
      d,
      child,
      placement(d, child, `${prefix}${i}`, i * stride),
      `${prefix}${i}`,
    ).document;
  return d;
}
function context(d: Doc) {
  const nested = new Set(
    d.compositionGroups.flatMap((g) => (g.mapping.groups ?? []).map(([, id]) => id)),
  );
  const blocks = d.compositionGroups
    .filter((g) => !nested.has(g.id) && clipOnly(d, g).some((c) => !c.archived))
    .map((g) => {
      const clips = clipOnly(d, g),
        markers = d.markers.filter(
          (m) => g.mapping.markers?.some(([, id]) => m.id === id) && !m.archived && m.reservesTime,
        );
      const start = Math.min(
        ...clips.map((c) => Number(c.startFrame)),
        ...markers.map((m) => Number(m.frame)),
      );
      const end = Math.max(
        ...clips.map((c) => Number(c.startFrame) + Number(c.durationFrames)),
        ...markers.map((m) => Number(m.endFrame)),
      );
      return {
        groupId: g.id,
        pin: {
          assemblyId: g.childAssemblyId,
          assemblyRevision: g.childAssemblyRevision,
          timelineId: g.childTimelineId,
          timelineRevision: g.childTimelineRevision,
        },
        startFrame: String(start),
        endFrame: String(end),
      };
    });
  const ownMarkers = new Set(
    d.compositionGroups.flatMap((g) => (g.mapping.markers ?? []).map(([, id]) => id)),
  );
  const reservations = d.markers
    .filter((m) => !m.archived && m.reservesTime && !ownMarkers.has(m.id))
    .map((m) => ({ markerId: m.id, frame: m.frame, endFrame: m.endFrame }));
  const shots = blocks.map((b) => ({
    key: b.groupId,
    shotOrder: 1,
    owner: { activeAssemblyId: b.pin.assemblyId },
    assemblies: [
      {
        assemblyId: b.pin.assemblyId,
        revision: 1,
        timelineId: b.pin.timelineId,
        timelineRevision: 1,
        archived: false,
        clips: av().clips,
      },
    ],
  }));
  return {
    document: d,
    head: { revision: 1, data: { history_cursor_id: null } },
    assembly: { blocks, reservations },
    library: { scenes: [{ shots }] },
    items: [
      ...blocks.map((b) => ({
        id: b.groupId,
        kind: 'block',
        start: BigInt(b.startFrame),
        end: BigInt(b.endFrame),
      })),
      ...reservations.map((m) => ({
        id: m.markerId,
        kind: 'reservation',
        start: BigInt(m.frame),
        end: BigInt(m.endFrame!),
      })),
    ].sort((a, b) => Number(a.start - b.start)),
  } as unknown as ReturnType<Awaited<ReturnType<typeof loadScene>>['sceneContext']>;
}
const asItems = (x: Record<string, unknown[]>) =>
  x as Record<string, Array<{ id: string } & Record<string, unknown>>>;
function reservation(id: string, frame: number): Doc['markers'][number] {
  return {
    id,
    revision: 1,
    archived: false,
    frame: String(frame),
    endFrame: String(frame + 1),
    reservesTime: true,
    category: 'edit',
    label: 'probe',
  };
}
const children = (d: Doc) => [
  ...new Map(
    d.compositionGroups.map((g) => [
      canonical([
        g.childAssemblyId,
        g.childAssemblyRevision,
        g.childTimelineId,
        g.childTimelineRevision,
      ]),
      snapshot(av(), g.childTimelineId, g.childTimelineRevision),
    ]),
  ).values(),
];
const interpreted = (d: Doc) => renderTimeline(spec(d, children(d)));

describe('M07 H1 characterization on unchanged engine', () => {
  it('T1: refuses AV shot 17 at 34 tracks', () => {
    let d = empty();
    const steps = [measure(d)];
    for (let i = 0; i < 16; i++) {
      d = flattenAssembly(
        d,
        av(),
        placement(d, av(), `s${i}`, i * 90),
        allocation(`s${i}`),
      ).document;
      steps.push(measure(d));
    }
    expect(d.tracks).toHaveLength(32);
    error(
      () => flattenAssembly(d, av(), placement(d, av(), 's16', 1440), allocation('s16')),
      'EDITOR_DOCUMENT_LIMIT',
    );
    results.T1 = { steps, refusedShot: 17, code: 'EDITOR_DOCUMENT_LIMIT' };
  });
  for (const mode of ['replace', 'remove-insert'] as const)
    it(`T${mode === 'replace' ? 2 : 3}: real Scene builders ${mode}`, () => {
      let d = isolated(10);
      const steps = [measure(d)];
      for (let i = 1; i <= 7; i++) {
        const ctx = context(d),
          g = ctx.assembly.blocks.find((b) => b.pin.timelineId === 's0')!;
        const p = g.pin;
        const ops =
          mode === 'replace'
            ? replaceSceneBlock(ctx, g.groupId, p, av()).operations
            : removeSceneBlock(ctx, g.groupId).operations;
        // ENGINE-A: R1 approved — was seventh edit refused after leaking two buses per edit.
        if (mode === 'replace') {
          compareCompositionBatch(d, ops, { s0: av() });
          d = simulate(d, ops, { s0: av() });
        } else {
          const before = d;
          d = simulate(d, ops);
          compareCompositionBatch(before, ops, {});
          steps.push(measure(d));
          const next = context(d);
          next.library = ctx.library;
          const shot = ctx.library.scenes[0]!.shots.find((s) =>
            s.assemblies.some((a) => a.assemblyId === p.assemblyId),
          )!;
          const insert = insertSceneShot(next, shot, 0, av()).operations;
          compareCompositionBatch(d, insert, { s0: av() });
          d = simulate(d, insert, { s0: av() });
        }
        steps.push(measure(d));
        // ENGINE-A: R1 approved — was 20 + 2 * i; full-document oracle above proves cleanup only.
        expect(d.tracks).toHaveLength(20);
      }
      results[mode === 'replace' ? 'T2' : 'T3'] = {
        steps,
        completedSteps: 7,
        tracks: 20,
      };
    });
  it('T4: Film refuses third eight-shot AV Scene', () => {
    const scene = isolated(8);
    let film = empty();
    const steps = [measure(film)];
    for (let i = 0; i < 2; i++) {
      film = flattenAssembly(
        film,
        scene,
        placement(film, scene, `scene${i}`, i * 720),
        allocation(`f${i}`),
      ).document;
      steps.push(measure(film));
    }
    error(
      () => flattenAssembly(film, scene, placement(film, scene, 'scene2', 1440), allocation('f2')),
      'EDITOR_DOCUMENT_LIMIT',
    );
    results.T4 = { steps, refusedScene: 3, code: 'EDITOR_DOCUMENT_LIMIT' };
  });
  it('T5: archiveTrack retains empty track and its capacity', () => {
    const d = av(),
      removed = simulate(d, [deleteClips(d.clips)]),
      archived = simulate(removed, [
        { kind: 'archiveTrack', trackId: d.tracks[0]!.id, removeClipIds: [] },
      ]);
    expect(archived.tracks).toHaveLength(2);
    expect(archived.tracks[0]!.archived).toBe(true);
    results.T5 = [measure(d), measure(removed), measure(archived)];
  });
  it('T6: many cuts reach 512, AV split next attempts 514; exact 513 refuses', () => {
    let d = av();
    const steps = [measure(d)];
    // One AV shot, 256 sequential cuts in two tracks, within the source's 300 frames.
    for (let i = 1; i < 256; i++) {
      const c = d.clips.find(
        (c) =>
          c.lanes.includes('video') &&
          Number(c.startFrame) + Number(c.durationFrames) >= i &&
          Number(c.startFrame) < i,
      )!;
      // Original fixture lasts 90 frames: a real split reaches its edge BEFORE the clip cap.
      if (i === 90) {
        error(
          () => simulate(d, [{ kind: 'split', clipId: c.id, frame: String(i) }]),
          'EDITOR_SPLIT_AT_EDGE',
        );
        break;
      }
      d = simulate(d, [{ kind: 'split', clipId: c.id, frame: String(i) }]);
      steps.push(measure(d));
    }
    results.T6cuts = { steps, blocker: 'EDITOR_SPLIT_AT_EDGE', atFrame: 90 };
    // Separate explicit long-cut fixture, not a replacement for that characterization.
    let long = av();
    long.clips = long.clips.map((c) => ({
      ...c,
      durationFrames: '300',
      sourceOutPTS: c.lanes.includes('video') ? '300' : '480000',
    }));
    const longSteps = [measure(long)];
    for (let i = 1; i < 256; i++) {
      const c = long.clips.find(
        (c) =>
          c.lanes.includes('video') &&
          Number(c.startFrame) <= i &&
          Number(c.startFrame) + Number(c.durationFrames) > i,
      )!;
      long = simulate(long, [{ kind: 'split', clipId: c.id, frame: String(i) }]);
      longSteps.push(measure(long));
    }
    expect(long.clips).toHaveLength(512);
    const extra = { ...long.clips[0]!, id: 'extra', linkedGroupId: null, startFrame: '300' };
    error(
      () => validateTimelineDocument({ ...long, clips: [...long.clips, extra] }),
      'EDITOR_DOCUMENT_LIMIT',
    );
    error(
      () =>
        simulate(long, [
          {
            kind: 'split',
            clipId: long.clips.find((c) => c.lanes.includes('video') && c.startFrame === '255')!.id,
            frame: '256',
          },
        ]),
      'EDITOR_DOCUMENT_LIMIT',
    );
    results.T6long = {
      steps: longSteps,
      attempt513: 'EDITOR_DOCUMENT_LIMIT',
      attempt514: 'EDITOR_DOCUMENT_LIMIT',
    };
  }, 60000);
  it('T7: reorder 64 reservations / replace 64 own reservations = 65 / 66 ops', async () => {
    const h = await commandFixture();
    try {
      let d = isolated(1);
      d.markers = Array.from({ length: 64 }, (_, i) => reservation(`m${i}`, 90 + i));
      validateTimelineDocument(d);
      const ctx = context(d),
        ops = reorderSceneBlock(ctx, d.compositionGroups[0]!.id, 64).operations;
      expect(ops).toHaveLength(65);
      error(() => h.command(ops), 'EDITOR_DOCUMENT_LIMIT');
      expect(editorCommandSchema.safeParse(h.envelope(ops.slice(0, 64)))).toMatchObject({
        success: true,
      });
      h.command(
        Array.from({ length: 64 }, (_, i) => ({
          kind: 'addMarker' as const,
          marker: {
            id: `ordinary${i}`,
            revision: 1,
            archived: false,
            frame: '0',
            endFrame: null,
            category: 'edit' as const,
            label: 'probe',
          },
        })),
      );
      expect((h.head().data.document as Doc).markers).toHaveLength(64);
      const child = av();
      child.markers = Array.from({ length: 64 }, (_, i) => reservation(`m${i}`, 90 + i));
      d = flattenAssembly(
        empty(),
        child,
        placement(empty(), child, 'r', 0),
        allocation('r'),
      ).document;
      const replace = replaceSceneBlock(
        context(d),
        d.compositionGroups[0]!.id,
        pin('r'),
        av(),
      ).operations;
      expect(replace).toHaveLength(66);
      error(() => h.command(replace), 'EDITOR_DOCUMENT_LIMIT');
      results.T7 = {
        reorder: {
          ...measure(ctx.document),
          operations: ops.length,
          code: 'EDITOR_DOCUMENT_LIMIT',
        },
        replace: { ...measure(d), operations: replace.length, code: 'EDITOR_DOCUMENT_LIMIT' },
      };
    } finally {
      h.close();
    }
  });
});

describe('A: document simulation and existing command boundary', () => {
  for (const mode of ['replace', 'remove-insert'] as const)
    it(`compaction after each ${mode}, 50 iterations`, () => {
      let d = isolated(10);
      const steps = [measure(d)],
        failures: unknown[] = [];
      for (let i = 0; i < 50; i++) {
        const ctx = context(d),
          g = ctx.assembly.blocks.find((b) => b.pin.timelineId === 's0')!,
          others = d.compositionGroups.filter((v) => v.id !== g.groupId);
        const before = new Map(others.map((v) => [v.id, asItems(compositionItems(d, v))]));
        const p = g.pin;
        if (mode === 'replace')
          d = simulate(d, replaceSceneBlock(ctx, g.groupId, p, av()).operations, { s0: av() });
        else {
          d = compactTracks(simulate(d, removeSceneBlock(ctx, g.groupId).operations));
          const next = context(d);
          next.library = ctx.library;
          const shot = ctx.library.scenes[0]!.shots.find((s) =>
            s.assemblies.some((a) => a.assemblyId === p.assemblyId),
          )!;
          d = simulate(d, insertSceneShot(next, shot, 0, av()).operations, { s0: av() });
        }
        const compacted = compactTracks(d);
        expect(validateTimelineDocument(compacted)).toEqual(compacted);
        expect(interpreted(compacted)).toEqual(interpreted(d));
        for (const v of others) {
          const now = compacted.compositionGroups.find((g) => g.id === v.id)!;
          const oldResult = compositionTranslation(
            before.get(v.id),
            asItems(compositionItems(d, v)),
            v.id,
          );
          const newResult = compositionTranslation(
            before.get(v.id),
            asItems(compositionItems(compacted, now)),
            v.id,
          );
          expect(newResult).toEqual(oldResult);
          if (newResult.conflicts.length)
            failures.push({ iteration: i + 1, id: v.id, conflicts: newResult.conflicts });
        }
        d = compacted;
        expect(d.tracks).toHaveLength(20);
        steps.push(measure(d));
      }
      results[`A_${mode}`] = { steps, failures };
    }, 60000);
  it('compaction negative controls preserve locked, archived-clip, active mapping and duck references', () => {
    const d = av();
    d.clips = [];
    d.linkedGroups = [];
    expect(compactTracks(d).tracks).toHaveLength(0);
    d.tracks[0]!.locked = true;
    d.tracks[1]!.archived = true;
    expect(compactTracks(d).tracks.map((t) => t.id)).toEqual([d.tracks[0]!.id]);
    const occupied = av();
    occupied.clips[0]!.archived = true;
    expect(compactTracks(occupied).tracks).toHaveLength(2);
    const mapped = isolated(1);
    mapped.clips = mapped.clips.slice(0, 1);
    mapped.clips[0]!.linkedGroupId = null;
    mapped.linkedGroups = [];
    expect(compactTracks(mapped).tracks).toHaveLength(2);
  });
  it('31/32/33 tracks: insert-first and delete/archive-first have no physical track deletion', () => {
    const steps = [];
    for (const count of [31, 32, 33]) {
      const d = isolated(15);
      for (let i = 30; i < count; i++)
        d.tracks.push({ ...av().tracks[0]!, id: `empty${i}`, order: i });
      if (count === 33) error(() => validateTimelineDocument(d), 'EDITOR_DOCUMENT_LIMIT');
      else validateTimelineDocument(d);
      const g = d.compositionGroups[0]!,
        own = clipOnly(d, g),
        insert = { kind: 'insertAssemblyRevision' as const, ...placement(d, av(), 'new', 0) };
      error(() => simulate(d, [insert, deleteClips(own)], { new: av() }), 'EDITOR_DOCUMENT_LIMIT');
      // ENGINE-A: R1 approved — was delete/archive-first still EDITOR_DOCUMENT_LIMIT.
      if (count < 33) {
        const afterDelete = simulate(d, [deleteClips(own)]);
        assertOnlyEngineACleanup(legacyDeletion(d, deleteClips(own)), afterDelete);
        const actual = simulateComparisonBatch(d, [deleteClips(own), insert], { new: av() });
        const expected = flattenAssembly(
          expectedEngineACleanup(legacyDeletion(d, deleteClips(own))),
          av(),
          insert,
          (kind, id) => `compare_${kind}_${id}`,
        ).document;
        expect(canonical(actual)).toBe(canonical(expected));
        expect(actual.tracks).toHaveLength(count);
        expect(actual.clips).toHaveLength(d.clips.length);
        expect(actual.tracks.filter((t) => d.tracks.some((old) => old.id === t.id))).toEqual(
          afterDelete.tracks,
        );
        // Old archive steps name retired ids and must still refuse rather than silently succeed.
        error(
          () =>
            simulate(
              d,
              [
                deleteClips(own),
                { kind: 'archiveTrack', trackId: own[0]!.trackId, removeClipIds: [] },
                insert,
              ],
              { new: av() },
            ),
          'EDITOR_NOT_FOUND',
        );
      }
      steps.push({
        before: count,
        insertFirst: 'EDITOR_DOCUMENT_LIMIT',
        replace: count < 33 ? 'success' : 'invalid input',
        tracksAfter: count < 33 ? count : null,
      });
    }
    // Below the cap deletion-first still fails stale mapping; insert-first is valid.
    const d = isolated(2),
      own = clipOnly(d, d.compositionGroups[0]!),
      insert = { kind: 'insertAssemblyRevision' as const, ...placement(d, av(), 'new', 0) };
    // ENGINE-A: R1 approved — was delete-first EDITOR_TRACK_MAP_INVALID.
    compareCompositionBatch(d, [deleteClips(own), insert], { new: av() }, [
      insert,
      deleteClips(own),
    ]);
    expect(simulate(d, [deleteClips(own), insert], { new: av() }).clips).toHaveLength(4);
    expect(simulate(d, [insert, deleteClips(own)], { new: av() }).clips).toHaveLength(4);
    results.A_boundary = { steps, deleteFirstBelowCap: 'success' };
  });
});

describe('strict render projection controls', () => {
  it('equal input, video order, gain, duck route, frame, multiplicity, source and unsupported DSP', () => {
    const d = av(),
      v = { ...d.tracks[0]!, id: 'upper', order: 2 };
    d.tracks.push(v);
    d.clips.push({
      ...d.clips[0]!,
      id: 'upper_clip',
      trackId: v.id,
      linkedGroupId: null,
      segmentId: 'upper_source',
    });
    const s = spec(d),
      equal = structuredClone(s);
    expect(renderTimeline(s)).toEqual(renderTimeline(equal));
    expect(renderTimeline(s).unsupported).toEqual([]);
    const swap = structuredClone(s);
    [swap.tracks[0], swap.tracks[2]] = [swap.tracks[2]!, swap.tracks[0]!];
    expect(renderTimeline(swap)).not.toEqual(renderTimeline(s));
    const gain = structuredClone(s);
    gain.tracks[1]!.gainDb = -3;
    expect(renderTimeline(gain)).not.toEqual(renderTimeline(s));
    const duck = structuredClone(s);
    duck.ducking = [
      {
        id: 'route',
        enabled: true,
        dialogueSources: [{ kind: 'clip', id: d.clips[1]!.id }],
        destinations: [{ kind: 'track', id: d.tracks[1]!.id }],
        profile: {
          id: 'p',
          version: 1,
          thresholdDb: -20,
          ratio: 4,
          attackMs: 10,
          releaseMs: 100,
          rangeDb: 12,
        },
      },
    ];
    expect(renderTimeline(duck)).not.toEqual(renderTimeline(s));
    const shift = structuredClone(s);
    shift.tracks[0]!.clips[0]!.startFrame = '1';
    expect(renderTimeline(shift)).not.toEqual(renderTimeline(s));
    const duplicate = structuredClone(s);
    duplicate.tracks[1]!.clips.push({ ...duplicate.tracks[1]!.clips[0]! });
    expect(renderTimeline(duplicate)).not.toEqual(renderTimeline(s));
    const source = structuredClone(s);
    source.tracks[0]!.clips[0]!.segmentId = 'swapped';
    expect(renderTimeline(source)).not.toEqual(renderTimeline(s));
    const pts = renderTimeline(s).slices[0]!.video as Array<{ pts: unknown }>;
    expect(pts[0]!.pts).toEqual([
      { num: '0', den: '1' },
      { num: '1', den: '1' },
    ]);
  });
});

describe('B shared document feasibility and invariant failures', () => {
  it('I10/I11: strict projection equal for valid Scene/Film prefixes; full comparison remains blocked', () => {
    const sceneIso = isolated(8),
      sceneShared = shared(8);
    expect(interpreted(isolated(16))).toEqual(interpreted(shared(16)));
    let filmIso = empty(),
      filmShared = empty();
    for (let i = 0; i < 2; i++) {
      filmIso = flattenAssembly(
        filmIso,
        sceneIso,
        placement(filmIso, sceneIso, `sc${i}`, i * 720),
        allocation(`fi${i}`),
      ).document;
      filmShared = flattenShared(
        filmShared,
        sceneShared,
        placement(filmShared, sceneShared, `sc${i}`, i * 720),
        `fi${i}`,
      ).document;
    }
    const shotSnaps = children(sceneIso);
    expect(
      renderTimeline(
        spec(filmShared, [
          ...shotSnaps,
          snapshot(sceneShared, 'sc0'),
          snapshot(sceneShared, 'sc1'),
        ]),
      ),
    ).toEqual(
      renderTimeline(
        spec(filmIso, [...shotSnaps, snapshot(sceneIso, 'sc0'), snapshot(sceneIso, 'sc1')]),
      ),
    );
    results.renderPrefix = {
      sceneShots: 16,
      filmScenes: 2,
      isolated: measure(filmIso),
      shared: measure(filmShared),
      projection: 'equal',
      fullEquivalence: 'not proven',
    };
  });
  it('B4 / I3 / I9: nested ownership, real commands, update blockers, undo/redo/CAS/receipt', async () => {
    const sceneA = shared(3, 'A'),
      sceneB = shared(2, 'B');
    const fA = flattenShared(empty(), sceneA, placement(empty(), sceneA, 'sceneA', 0), 'filmA');
    const film = flattenShared(
      fA.document,
      sceneB,
      placement(fA.document, sceneB, 'sceneB', 270),
      'filmB',
    ).document;
    validateEditorCoreDocument(film);
    const a = film.compositionGroups.find((g) => g.childTimelineId === 'sceneA')!,
      b = film.compositionGroups.find((g) => g.childTimelineId === 'sceneB')!,
      a2 = film.compositionGroups.find((g) => g.childTimelineId === 'A1')!;
    expect(clipOnly(film, a)).toHaveLength(6);
    expect(clipOnly(film, b)).toHaveLength(4);
    expect(clipOnly(film, a2)).toHaveLength(2);
    const a2ids = clipOnly(film, a2).map((c) => c.id);
    expect(a2ids.every((id) => clipOnly(film, a).some((c) => c.id === id))).toBe(true);
    expect(a2ids.some((id) => clipOnly(film, b).some((c) => c.id === id))).toBe(false);
    expect(new Set([...clipOnly(film, a), ...clipOnly(film, b)].map((c) => c.id)).size).toBe(
      film.clips.length,
    );
    const baseline = clipItems(film, a2),
      bBytes = canonical({ clips: clipOnly(film, b), group: b });
    const own = clipOnly(film, a2),
      v = own.find((c) => c.lanes.includes('video'))!;
    const trimmed = simulate(film, [
      {
        kind: 'trim',
        clipId: v.id,
        edge: 'out',
        sourceInPTS: v.sourceInPTS,
        sourceOutPTS: '89',
        rippleTrackIds: [],
      },
    ]);
    expect(compositionTranslation(baseline, clipItems(trimmed, a2), a2.id).conflicts).toContain(
      v.id,
    );
    expect(
      canonical({
        clips: clipOnly(trimmed, b),
        group: trimmed.compositionGroups.find((g) => g.id === b.id),
      }),
    ).toBe(bBytes);
    const a1 = film.compositionGroups.find((g) => g.childTimelineId === 'A0')!;
    const reordered = simulate(film, [
      {
        ...moveClips(own, -90),
        moves: [
          ...(moveClips(own, -90) as Extract<EditorOperation, { kind: 'move' }>).moves,
          ...(moveClips(clipOnly(film, a1), 90) as Extract<EditorOperation, { kind: 'move' }>)
            .moves,
        ],
        linkedClipIds: [...own, ...clipOnly(film, a1)].map((c) => c.id),
      } as EditorOperation,
    ]);
    expect(
      compositionTranslation(
        baseline,
        clipItems(
          reordered,
          reordered.compositionGroups.find((g) => g.id === a2.id)!,
        ),
        a2.id,
      ).conflicts,
    ).toEqual([]);
    expect(
      canonical({
        clips: clipOnly(reordered, b),
        group: reordered.compositionGroups.find((g) => g.id === b.id),
      }),
    ).toBe(bBytes);
    // Proposed clip-ownership rule: same-duration new shot revision, then new Scene revision.
    // This is document simulation only; the production failures are tested independently below.
    const newShot = av();
    newShot.clips[0]!.fit.background = '#123456';
    const sceneShot = sceneA.compositionGroups.find((g) => g.childTimelineId === 'A1')!;
    const removedShot = removeClipOwned(sceneA, sceneShot),
      shotPlacement = placement(removedShot, newShot, 'A1', 90);
    shotPlacement.child.timelineRevision = 2;
    const newScene = flattenShared(removedShot, newShot, shotPlacement, 'newShot').document;
    validateEditorCoreDocument(newScene);
    const removedScene = removeClipOwned(film, a),
      scenePlacement = placement(removedScene, newScene, 'sceneA', 0);
    scenePlacement.child.timelineRevision = 2;
    const newFilm = flattenShared(removedScene, newScene, scenePlacement, 'newScene').document;
    validateEditorCoreDocument(newFilm);
    expect(
      canonical({
        clips: clipOnly(newFilm, b),
        group: newFilm.compositionGroups.find((g) => g.id === b.id),
      }),
    ).toBe(bBytes);
    expect(
      newFilm.compositionGroups.find((g) => g.childTimelineId === 'sceneA')!.childTimelineRevision,
    ).toBe(2);
    expect(
      newFilm.compositionGroups.find((g) => g.childTimelineId === 'A1')!.childTimelineRevision,
    ).toBe(2);
    const h = await commandFixture();
    try {
      // Explicit fixture injection: shared documents cannot be authored by today's public allocator.
      // Follow-up commands below are unmodified repository commands, with real origins/baselines.
      const seed = (id: string, d: Doc) => {
        h.store.editorCreate(
          {
            ...h.base,
            commandId: `create_a_${id}`,
            id: `a_${id}`,
            kind: 'assembly',
            ownerId: 'owner',
            expectedOwnerRevision: 1,
            title: id,
          },
          'corr',
        );
        validateEditorCoreDocument(d);
        h.db.exec('BEGIN IMMEDIATE');
        try {
          h.run(
            'INSERT INTO studio_timelines VALUES (?,?,1,NULL,NULL,?,?)',
            id,
            `a_${id}`,
            editorNow,
            editorNow,
          );
          h.run(
            'INSERT INTO studio_timeline_revisions VALUES (?,1,?,1,?,?,?)',
            id,
            `a_${id}`,
            canonical(d),
            editorHash(d),
            editorNow,
          );
          for (const c of d.clips)
            h.run(
              "INSERT INTO studio_timeline_revision_sources VALUES (?,1,?,?,?,?,'imported_media',?)",
              id,
              c.id,
              c.segmentId,
              c.segmentRevision,
              c.lanes.includes('video') ? 'source_video' : 'source_audio',
              'a'.repeat(64),
            );
          for (const g of d.compositionGroups)
            h.run(
              'INSERT INTO studio_assembly_revision_origins VALUES (?,?,?,?,?,?,?,?)',
              id,
              1,
              g.id,
              g.childAssemblyId,
              g.childAssemblyRevision,
              g.childTimelineId,
              g.childTimelineRevision,
              canonical({ ...g.mapping, baseline: compositionItems(d, g) }),
            );
          h.db.exec('COMMIT');
        } catch (e) {
          h.db.exec('ROLLBACK');
          throw e;
        }
      };
      for (const id of ['A0', 'A1', 'A2', 'B0', 'B1']) seed(id, av());
      seed('sceneA', sceneA);
      seed('sceneB', sceneB);
      seed('film', film);
      seed('isoA', isolated(3, 'A'));
      const head = (id: string) => h.store.editorRead({ kind: 'timeline', id })!;
      let n = 0;
      const envelope = (id: string, operations: EditorOperation[]) => ({
        schemaVersion: 1 as const,
        commandId: `b4_${++n}`,
        actorKind: 'fixture' as const,
        timelineId: id,
        expectedTimelineRevision: head(id).revision,
        expectedHistoryCursorId: head(id).data.history_cursor_id as string | null,
        operations,
      });
      const command = (id: string, ops: EditorOperation[]) =>
        h.store.editorCommand(envelope(id, ops), 'corr');
      const current = (id: string) => head(id).data.document as Doc;
      const before = canonical(current('film'));
      const request = envelope('film', [moveClips(clipOnly(film, a), 0)]),
        receipt = h.store.editorCommand(request, 'corr');
      expect(h.store.editorCommand(request, 'corr')).toEqual(receipt);
      error(
        () => h.store.editorCommand({ ...request, commandId: 'stale' }, 'corr'),
        'EDITOR_REVISION_CONFLICT',
      );
      const after = canonical(current('film'));
      command('film', [{ kind: 'undo' }]);
      expect(canonical(current('film'))).toBe(before);
      command('film', [{ kind: 'redo' }]);
      expect(canonical(current('film'))).toBe(after);
      command('A1', [
        {
          kind: 'trim',
          clipId: av().clips[0]!.id,
          edge: 'out',
          sourceInPTS: '0',
          sourceOutPTS: '89',
          rippleTrackIds: [],
        },
      ]);
      const g = sceneA.compositionGroups.find((g) => g.childTimelineId === 'A1')!;
      const update: EditorOperation = {
        kind: 'updateFromShot',
        compositionGroupId: g.id,
        oldChild: compositionPin(g),
        newChild: { ...pin('A1'), timelineRevision: 2 },
        ripple: {
          rippleTrackIds: sceneA.tracks.map((t) => t.id),
          linkedClipIds: sceneA.clips.map((c) => c.id),
        },
      };
      const snapshotsBefore = h.snapshot();
      // Current F1 sees the real child unchanged in parent, but F2/removal owns neighbours.
      error(() => command('sceneA', [update]), 'EDITOR_DOCUMENT_INVALID');
      expect(h.snapshot()).toEqual(snapshotsBefore);
      command('isoA', [
        {
          ...update,
          ripple: {
            rippleTrackIds: current('isoA').tracks.map((t) => t.id),
            linkedClipIds: current('isoA')
              .clips.filter((c) => Number(c.startFrame) >= 90)
              .map((c) => c.id),
          },
        },
      ]);
      expect(
        current('isoA')
          .clips.map((c) => [c.startFrame, c.durationFrames])
          .sort(),
      ).toEqual(
        [
          ['0', '90'],
          ['0', '90'],
          ['90', '89'],
          ['90', '89'],
          ['179', '90'],
          ['179', '90'],
        ].sort(),
      );
      const updateFilm: EditorOperation = {
        kind: 'updateFromShot',
        compositionGroupId: a.id,
        oldChild: compositionPin(a),
        newChild: pin('sceneA'),
        ripple: {
          rippleTrackIds: film.tracks.map((t) => t.id),
          linkedClipIds: film.clips.map((c) => c.id),
        },
      };
      // ENGINE-A: R4 approved — was delta-zero revision-only EDITOR_COMPOSITION_CONFLICT.
      const oldItems = asItems(compositionItems(film, a)),
        nowItems = asItems(compositionItems(current('film'), a));
      const normalized = structuredClone(nowItems);
      for (const kind of ['clips', 'markers', 'tracks'])
        for (const item of normalized[kind] ?? [])
          item.revision = oldItems[kind]!.find((v) => v.id === item.id)!.revision;
      expect(canonical(normalized)).toBe(canonical(oldItems));
      expect(compositionTranslation(oldItems, nowItems, a.id).conflicts).toEqual([]);
      // The independent shared-track F2 ownership defect remains out of scope, as above in Scene A.
      const beforeFilmUpdate = h.snapshot();
      error(() => command('film', [updateFilm]), 'EDITOR_DOCUMENT_INVALID');
      expect(h.snapshot()).toEqual(beforeFilmUpdate);
      command('film', [
        {
          kind: 'trim',
          clipId: v.id,
          edge: 'out',
          sourceInPTS: v.sourceInPTS,
          sourceOutPTS: '89',
          rippleTrackIds: [],
        },
      ]);
      const now = current('film');
      expect(
        canonical({
          clips: clipOnly(now, b),
          group: now.compositionGroups.find((g) => g.id === b.id),
        }),
      ).toBe(bBytes);
      command('film', [deleteClips(clipOnly(now, a2))]);
      expect(clipOnly(current('film'), b)).toHaveLength(4);
      results.B4 = {
        ...measure(film),
        ancestorClips: 6,
        shotClips: 2,
        sceneBClips: 4,
        sceneBBytes: Buffer.byteLength(bBytes),
        repositoryUpdateScene: 'EDITOR_DOCUMENT_INVALID',
        repositoryUpdateFilm: 'EDITOR_COMPOSITION_CONFLICT',
        history: 'undo/redo exact; receipt replay; CAS refusal',
        fixtureInjection: true,
      };
    } finally {
      h.close();
    }
  });
  it('B1/B2/B3 sizes, real validator, public move/delete, isolated capacity blockers', () => {
    const b1 = shared(30),
      scene = shared(8),
      b3 = av();
    b3.tracks.push({ ...b3.tracks[0]!, id: 'layer2', order: 2 });
    b3.clips.push({
      ...b3.clips[0]!,
      id: 'layer2clip',
      trackId: 'layer2',
      linkedGroupId: null,
      segmentId: 'layer2source',
    });
    let b2 = empty();
    const filmSteps = [measure(b2)];
    for (let i = 0; i < 15; i++) {
      b2 = flattenShared(b2, scene, placement(b2, scene, `scene${i}`, i * 720), `f${i}`).document;
      filmSteps.push(measure(b2));
    }
    const shared3 = shared(2, 'l', b3),
      isolated3 = isolated(2, 'l', b3);
    for (const d of [b1, b2, shared3]) {
      expect(validateEditorCoreDocument(d)).toEqual(d);
      expect(simulate(d, [moveClips(d.clips, 1)]).clips.map((c) => c.startFrame)).toEqual(
        d.clips.map((c) => String(Number(c.startFrame) + 1)),
      );
      expect(simulate(d, [deleteClips(d.clips)]).clips).toHaveLength(0);
    }
    const snaps = [snapshot(b3, 'l0'), snapshot(b3, 'l1')];
    expect(renderTimeline(spec(shared3, snaps))).toEqual(renderTimeline(spec(isolated3, snaps)));
    error(() => isolated(30), 'EDITOR_DOCUMENT_LIMIT');
    const isoScene = isolated(8);
    let film = empty();
    for (let i = 0; i < 2; i++)
      film = flattenAssembly(
        film,
        isoScene,
        placement(film, isoScene, `sc${i}`, i * 720),
        allocation(`f${i}`),
      ).document;
    error(
      () =>
        flattenAssembly(film, isoScene, placement(film, isoScene, 'sc2', 1440), allocation('f2')),
      'EDITOR_DOCUMENT_LIMIT',
    );
    const b1snaps = children(b1),
      b2snaps = [
        ...scene.compositionGroups.map((g) => snapshot(av(), g.childTimelineId)),
        ...Array.from({ length: 15 }, (_, i) => snapshot(scene, `scene${i}`)),
      ];
    const unsupported = {
      B1: renderTimeline(spec(b1, b1snaps)).unsupported,
      B2: renderTimeline(spec(b2, b2snaps)).unsupported,
      B3: renderTimeline(spec(shared3, snaps)).unsupported,
    };
    results.B_sizes = {
      B1: {
        isolatedLast: measure(isolated(16)),
        isolatedRefusedShot: 17,
        shared: measure(b1),
        compacted: measure(compactTracks(b1)),
      },
      B2: {
        isolatedLast: measure(film),
        isolatedRefusedScene: 3,
        shared: measure(b2),
        compacted: measure(compactTracks(b2)),
        steps: filmSteps,
      },
      B3: {
        isolated: measure(isolated3),
        shared: measure(shared3),
        compacted: measure(compactTracks(shared3)),
      },
      unsupported,
    };
  }, 60000);
  it('I1/I2/I4: wrong ownership, F1 false conflicts, corrected rule with real-trim control', () => {
    const d = shared(2),
      g = d.compositionGroups[0]!;
    expect(compositionItems(d, g).clips).toHaveLength(4);
    expect(clipOnly(d, g)).toHaveLength(2);
    const baseline = clipItems(d, g);
    const next = flattenShared(
      d,
      av(),
      {
        ...placement(d, av(), 'neighbour', 180),
        targetTracks: av().tracks.map((t, i) => ({ childTrackId: t.id, order: i })),
      },
      'neighbour',
    ).document;
    const conflicts = compositionTranslation(
      asItems(compositionItems(d, g)),
      asItems(compositionItems(next, g)),
      g.id,
    );
    expect(conflicts.conflicts.length).toBeGreaterThan(0);
    expect(compositionTranslation(baseline, clipItems(next, g), g.id).conflicts).toEqual([]);
    const target = clipOnly(next, g)[0]!;
    const trim = simulate(next, [
      {
        kind: 'trim',
        clipId: target.id,
        edge: 'out',
        sourceInPTS: target.sourceInPTS,
        sourceOutPTS: '89',
        rippleTrackIds: [],
      },
    ]);
    expect(compositionTranslation(baseline, clipItems(trim, g), g.id).conflicts).toContain(
      target.id,
    );
    const wrong = removeComposition(d, g);
    expect(wrong.tracks).toHaveLength(0);
    expect(wrong.clips).toHaveLength(0);
    const corrected = removeClipOwned(d, g);
    expect(corrected.tracks).toHaveLength(2);
    expect(corrected.clips).toEqual(clipOnly(d, d.compositionGroups[1]!));
    validateEditorCoreDocument(corrected);
    results.B_ownership = {
      reported: 4,
      exact: 2,
      falseConflicts: conflicts.conflicts,
      wrongRemoval: measure(wrong),
      corrected: measure(corrected),
    };
  });
  it('I5/I6/I7: gain and duck track never share; moves refuse overlapping clips', () => {
    const parent = shared(1),
      child = av();
    child.tracks[1]!.gainDb = -6;
    expect(
      flattenShared(parent, child, placement(parent, child, 'gain', 90), 'gain').document.tracks,
    ).toHaveLength(3);
    const duck = av();
    duck.tracks[1]!.audioRole = 'music';
    duck.clips[1]!.audioRole = 'dialogue';
    duck.ducking = [
      {
        id: 'duck',
        enabled: true,
        dialogueSources: [{ kind: 'clip', id: duck.clips[1]!.id }],
        destinations: [{ kind: 'track', id: duck.tracks[1]!.id }],
        profile: {
          id: 'p',
          version: 1,
          thresholdDb: -24,
          ratio: 4,
          attackMs: 10,
          releaseMs: 100,
          rangeDb: 12,
        },
      },
    ];
    const first = flattenShared(empty(), duck, placement(empty(), duck, 'd0', 0), 'd0').document;
    expect(
      flattenShared(first, duck, placement(first, duck, 'd1', 90), 'd1').document.tracks,
    ).toHaveLength(3);
    const d = shared(2),
      own = clipOnly(d, d.compositionGroups[1]!);
    expect(simulate(d, [moveClips(own, 1)]).clips).toHaveLength(4);
    error(() => simulate(d, [moveClips(own, -1)]), 'EDITOR_OVERLAP');
    results.B_mix = { differentGainTracks: 3, duckDestinationTracks: 3, overlap: 'EDITOR_OVERLAP' };
  });
  it('I12: Addendum order works isolated allocation; delete-first+compaction still has stale mapping', () => {
    const d = shared(2),
      g = d.compositionGroups[0]!,
      ops = replaceSceneBlock(context(d), g.id, pin('s0'), av()).operations;
    // Current web ownItems selects neighbours too. This is observable data loss, not a success.
    const added = simulate(d, ops, { s0: av() });
    expect(added.clips).toHaveLength(2);
    const deleted = simulate(d, [deleteClips(clipOnly(d, g))]),
      compacted = compactTracks(deleted);
    const insert = {
      kind: 'insertAssemblyRevision' as const,
      ...placement(compacted, av(), 'new', 0),
    };
    const next = simulate(compacted, [insert], { new: av() });
    expect(next.clips).toHaveLength(4);
    const corrected = removeClipOwned(d, g),
      sharedNext = flattenShared(
        corrected,
        av(),
        placement(corrected, av(), 'new', 0),
        'new',
      ).document;
    expect(sharedNext.tracks).toHaveLength(2);
    validateEditorCoreDocument(sharedNext);
    results.I12 = {
      addendum: measure(added),
      lostNeighbour: true,
      deleteFirstSeparateCommands: measure(next),
      correctedHelper: measure(sharedNext),
    };
  });
});

describe('measured flat-document walls after A+B', () => {
  it('T6 scenes: 256 AV shots / 32 eight-shot Scenes fit; 513 clips, 257 markers and 1MiB refuse', () => {
    let scene = empty();
    const sceneSteps = [measure(scene)];
    for (let i = 0; i < 256; i++) {
      scene = flattenShared(scene, av(), placement(scene, av(), `c${i}`, i * 90), `c${i}`).document;
      sceneSteps.push(measure(scene));
    }
    expect(scene.clips).toHaveLength(512);
    validateEditorCoreDocument(scene);
    error(
      () => flattenShared(scene, av(), placement(scene, av(), 'c256', 23040), 'c256'),
      'EDITOR_DOCUMENT_LIMIT',
    );
    const eight = shared(8);
    let film = empty();
    const filmSteps = [measure(film)];
    for (let i = 0; i < 32; i++) {
      film = flattenShared(
        film,
        eight,
        placement(film, eight, `scene${i}`, i * 720),
        `f${i}`,
      ).document;
      filmSteps.push(measure(film));
    }
    expect(film.clips).toHaveLength(512);
    validateEditorCoreDocument(film);
    error(
      () => flattenShared(film, eight, placement(film, eight, 'scene32', 23040), 'f32'),
      'EDITOR_DOCUMENT_LIMIT',
    );
    const markers = av();
    markers.markers = Array.from({ length: 256 }, (_, i) => ({
      id: `m${i}`,
      revision: 1,
      archived: false,
      frame: '0',
      endFrame: null,
      category: 'edit',
      label: 'probe',
    }));
    validateTimelineDocument(markers);
    error(
      () =>
        validateTimelineDocument({
          ...markers,
          markers: [...markers.markers, { ...markers.markers[0]!, id: 'm256' }],
        }),
      'EDITOR_DOCUMENT_LIMIT',
    );
    // Independent schema-byte stress, NOT a meaningful product assembly or a flatten result.
    const dense = structuredClone(scene);
    let last = measure(dense),
      blocked = last;
    for (let i = 0; i < 200; i++) {
      dense.compositionGroups.push({
        ...structuredClone(scene.compositionGroups[0]!),
        id: `dense${i}`,
        mapping: {
          ...structuredClone(scene.compositionGroups[0]!.mapping),
          clips: scene.clips.map((c, i) => [`source${i}`, c.id]),
        },
      });
      if (Buffer.byteLength(canonical(dense)) > 1048576) {
        blocked = measure(dense);
        error(() => validateTimelineDocument(dense), 'EDITOR_DOCUMENT_LIMIT');
        break;
      }
      validateTimelineDocument(dense);
      last = measure(dense);
    }
    expect(blocked.bytes).toBeGreaterThan(1048576);
    expect(last.bytes).toBeLessThanOrEqual(1048576);
    results.capacity = {
      scene: measure(scene),
      film: measure(film),
      sceneSteps,
      filmSteps,
      markers: measure(markers),
      byteStress: { lastValid: last, firstRefused: blocked },
      clip513: 'EDITOR_DOCUMENT_LIMIT',
      marker257: 'EDITOR_DOCUMENT_LIMIT',
    };
  }, 60000);
});
