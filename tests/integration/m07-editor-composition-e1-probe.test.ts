import { afterEach, describe, expect, it } from 'vitest';
import {
  EditorError,
  type EditorAssemblyPin,
  type EditorCommand,
  type EditorOperation,
  type EditorRootCommand,
  type TimelineDocumentV1 as Doc,
} from '../../packages/contracts/src/studio-editor';
import { editorHash } from '../../packages/persistence/src/studio-editor';
import { validateEditorCoreDocument } from '../../packages/domain/src/editor-commands';
import { compositionPin } from '../../packages/domain/src/editor-composition';
import {
  commandFixture,
  coreDocument,
  setupOperations,
  seedEditorTake,
  type CommandFixture,
} from '../helpers/editor-commands';
import { emptyEditorDocument, editorFixtureDigest, editorFixtureProbe } from '../helpers/editor';
import { expectedComposition } from '../helpers/editor-render-expected';

// Characterization of the authorized baseline, not acceptance tests for a proposed fix.
// Every edit checks CAS, linked AV, exact pin/offset behavior and raw child snapshot bytes.
type Group = Doc['compositionGroups'][number];
const base = { schemaVersion: 1 as const, actorKind: 'fixture' as const };
const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const close of cleanups.splice(0).reverse()) close();
});
const head = (h: CommandFixture, id: string) => h.store.editorRead({ kind: 'timeline', id })!;
const doc = (h: CommandFixture, id: string) => head(h, id).data.document as Doc;
const pin = (h: CommandFixture, id: string): EditorAssemblyPin => {
  const t = head(h, id),
    assemblyId = String(t.data.assembly_id);
  return {
    assemblyId,
    assemblyRevision: h.store.editorRead({ kind: 'assembly', id: assemblyId })!.revision,
    timelineId: id,
    timelineRevision: t.revision,
  };
};
const group = (h: CommandFixture, parent: string, child: string) =>
  doc(h, parent).compositionGroups.find((g) => g.childTimelineId === child)!;
const groupClips = (d: Doc, g: Group) =>
  d.clips.filter((c) => g.mapping.clips.some(([, id]) => c.id === id));
const pins = (d: Doc) =>
  d.compositionGroups.map((g) => ({
    id: g.id,
    ...compositionPin(g),
    offsetFrames: g.offsetFrames,
  }));
function childBytes(h: CommandFixture, parent: string) {
  return h.db
    .prepare(
      'SELECT timeline_id,revision,document_json,document_digest FROM studio_timeline_revisions WHERE timeline_id<>? ORDER BY timeline_id,revision',
    )
    .all(parent);
}
function linkedAV(d: Doc) {
  expect(d.linkedGroups).toHaveLength(d.clips.length / 2);
  for (const g of d.linkedGroups) {
    const clips = g.clipIds.map((id) => d.clips.find((c) => c.id === id)!);
    expect(clips).toHaveLength(2);
    expect(clips.map((c) => c.lanes[0]).sort()).toEqual(['audio', 'video']);
    expect(clips.every((c) => c.linkedGroupId === g.id)).toBe(true);
    expect(clips[0]!.startFrame).toBe(clips[1]!.startFrame);
    expect(clips[0]!.durationFrames).toBe(clips[1]!.durationFrames);
    expect(BigInt(clips.find((c) => c.lanes[0] === 'audio')!.sourceOutPTS)).toBe(
      BigInt(clips.find((c) => c.lanes[0] === 'video')!.sourceOutPTS) * 1600n,
    );
  }
}
const history = (h: CommandFixture, id: string) =>
  h.db.prepare('SELECT * FROM studio_edit_history WHERE timeline_id=? ORDER BY rowid').all(id);
function envelope(
  h: CommandFixture,
  id: string,
  operations: EditorOperation[],
  commandId: string,
): EditorCommand {
  const t = head(h, id);
  return {
    ...base,
    commandId,
    timelineId: id,
    expectedTimelineRevision: t.revision,
    expectedHistoryCursorId: t.data.history_cursor_id as string | null,
    operations,
  };
}
function edit(
  h: CommandFixture,
  id: string,
  operations: EditorOperation[],
  commandId: string,
  refusal?: { code: string; ids: string[] },
) {
  const request = envelope(h, id, operations, commandId),
    before = h.snapshot(),
    children = childBytes(h, id),
    beforeDocument = doc(h, id),
    beforePins = pins(beforeDocument),
    beforeHistory = history(h, id);
  if (refusal) {
    let caught: unknown;
    try {
      h.store.editorCommand(request, 'corr');
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(EditorError);
    expect((caught as EditorError).code).toBe(refusal.code);
    expect((caught as EditorError).affectedIds).toEqual(refusal.ids);
    expect(head(h, id).revision).toBe(request.expectedTimelineRevision);
    expect(h.snapshot()).toEqual(before);
    expect(pins(doc(h, id))).toEqual(beforePins);
  } else {
    const result = h.store.editorCommand(request, 'corr');
    expect(result.revision).toBe(request.expectedTimelineRevision + 1);
    expect(head(h, id).revision).toBe(result.revision);
    const traversal = operations.some((op) => op.kind === 'undo' || op.kind === 'redo');
    expect(history(h, id)).toHaveLength(beforeHistory.length + (traversal ? 0 : 1));
    if (!traversal) {
      // 2b-ii-ENGINE: F1 approved — was EDITOR_COMPOSITION_CONFLICT
      const expected = beforePins.filter(
        (p) =>
          !operations.some(
            (op) =>
              op.kind === 'updateFromShot' &&
              (op.compositionGroupId === p.id ||
                beforeDocument.compositionGroups
                  .find((g) => g.id === op.compositionGroupId)
                  ?.mapping.groups?.some(([, id]) => id === p.id)),
          ),
      );
      // 2b-ii-ENGINE: F3 approved — offsetFrames was stale
      for (const p of expected) {
        const g = beforeDocument.compositionGroups.find((g) => g.id === p.id)!;
        const clips = groupClips(beforeDocument, g);
        for (const op of operations)
          if (op.kind === 'move') {
            const shifts = clips.map((c) => {
              const m = op.moves.find((m) => m.clipId === c.id);
              return m ? BigInt(m.startFrame) - BigInt(c.startFrame) : 0n;
            });
            if (shifts.length && shifts.every((d) => d === shifts[0]))
              p.offsetFrames = String(BigInt(p.offsetFrames) + shifts[0]!);
          }
      }
      expect(pins(doc(h, id)).filter((p) => expected.some((e) => e.id === p.id))).toEqual(expected);
      for (const op of operations) {
        if (op.kind === 'updateFromShot') {
          const old = beforePins.find((p) => p.id === op.compositionGroupId)!;
          expect(pins(doc(h, id))).toContainEqual({
            id: group(h, id, op.newChild.timelineId).id,
            ...op.newChild,
            offsetFrames: old.offsetFrames,
          });
        }
        if (op.kind === 'insertAssemblyRevision')
          expect(pins(doc(h, id))).toContainEqual({
            id: group(h, id, op.child.timelineId).id,
            ...op.child,
            offsetFrames: op.destinationFrame,
          });
      }
    }
    // Identical request, including stale CAS, replays without writing another row.
    const committed = h.snapshot();
    expect(h.store.editorCommand(request, 'corr')).toEqual(result);
    expect(h.snapshot()).toEqual(committed);
  }
  expect(childBytes(h, id)).toEqual(children);
  linkedAV(doc(h, id));
}
function createAssembly(h: CommandFixture, id: string, ownerId: string) {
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
  const timeline = `${id}_timeline`;
  h.store.editorCreate(
    {
      ...h.base,
      commandId: `${id}_timeline_create`,
      id: timeline,
      kind: 'timeline',
      assemblyId: id,
      expectedAssemblyRevision: 1,
      document: emptyEditorDocument(),
    },
    'corr',
  );
  return timeline;
}
function createParent(
  h: CommandFixture,
  id: string,
  scope: 'scene' | 'film' = 'scene',
  sceneOrder = 1,
) {
  const ownerId = `${id}_owner`;
  h.store.editorCreate(
    {
      ...h.base,
      commandId: ownerId,
      id: ownerId,
      kind: 'owner',
      workspaceId: 'workspace',
      contentId: h.content.id,
      scope,
      sceneOrder: scope === 'film' ? null : sceneOrder,
      shotId: null,
    },
    'corr',
  );
  return createAssembly(h, id, ownerId);
}
async function shotOwner(h: CommandFixture, id: string) {
  const saved = await h.app.studioShotSave({
    contentId: h.content.id,
    sceneOrder: 1,
    fields: {
      visualDescription: id,
      durationSeconds: 3,
      camera: '',
      dialogue: '',
      voiceOver: '',
      onScreenText: '',
      storyboardPrompt: '',
      generationNotes: '',
    },
  });
  h.store.editorCreate(
    {
      ...h.base,
      commandId: `${id}_owner`,
      id: `${id}_owner`,
      kind: 'owner',
      workspaceId: 'workspace',
      contentId: h.content.id,
      scope: 'shot',
      sceneOrder: 1,
      shotId: saved.shotId,
    },
    'corr',
  );
  return { ownerId: `${id}_owner`, shotId: saved.shotId };
}
function av(id: string): Doc {
  const d = coreDocument(4);
  d.tracks = [d.tracks[0]!, d.tracks[2]!].map((t, i) => ({
    ...t,
    id: `${id}_track_${i}`,
    order: i,
  }));
  d.clips = [d.clips[0]!, d.clips[2]!].map((c, i) => ({
    ...c,
    id: `${id}_${i ? 'a' : 'v'}`,
    trackId: d.tracks[i]!.id,
    linkedGroupId: `${id}_av`,
    segmentId: `${id}_segment_${i ? 'audio' : 'video'}`,
  }));
  d.linkedGroups = [{ id: `${id}_av`, clipIds: d.clips.map((c) => c.id) }];
  return d;
}
async function fixture() {
  const h = await commandFixture();
  cleanups.push(() => h.close());
  const shots: Record<string, string> = { S1: 'timeline' };
  for (const id of ['S1', 'S2', 'S3', 'S4']) {
    const ownerId = id === 'S1' ? 'owner' : (await shotOwner(h, id)).ownerId;
    const timeline = id === 'S1' ? 'timeline' : createAssembly(h, id, ownerId);
    shots[id] = timeline;
    for (const kind of ['video', 'audio'] as const)
      h.store.editorCreate(
        {
          ...h.base,
          commandId: `${id}_segment_${kind}`,
          id: `${id}_segment_${kind}`,
          kind: 'segment',
          ownerId,
          sourceId: `source_${kind}`,
          probeProfileDigest: editorFixtureDigest,
          sha256: editorFixtureDigest,
          inPTS: '0',
          outPTS: kind === 'video' ? '300' : '480000',
          timebase: { num: 1, den: kind === 'video' ? 30 : 48000 },
          streams: [0],
        },
        'corr',
      );
    edit(h, timeline, setupOperations(av(id)), `${id}_av_setup`);
  }
  return { h, shots };
}
function insertion(
  h: CommandFixture,
  parent: string,
  child: string,
  frame: number,
): EditorOperation {
  return {
    kind: 'insertAssemblyRevision',
    child: pin(h, child),
    destinationFrame: String(frame),
    targetTracks: [...doc(h, child).tracks]
      .sort((a, b) => a.order - b.order)
      .map((t, i) => ({ childTrackId: t.id, order: doc(h, parent).tracks.length + i })),
  };
}
function insert(
  h: CommandFixture,
  parent: string,
  child: string,
  frame: number,
  commandId: string,
) {
  edit(h, parent, [insertion(h, parent, child, frame)], commandId);
}
async function scene(withGap = false) {
  const f = await fixture(),
    { h, shots } = f,
    parent = createParent(h, 'scene');
  for (const [id, frame] of (withGap
    ? [
        ['S1', 0],
        ['S2', 90],
        ['S4', 270],
      ]
    : [
        ['S1', 0],
        ['S2', 90],
        ['S3', 180],
      ]) as Array<[string, number]>)
    insert(h, parent, shots[id]!, frame, `scene_${id}`);
  return { ...f, parent };
}
function move(
  h: CommandFixture,
  parent: string,
  placements: Array<[string, number]>,
): EditorOperation {
  const d = doc(h, parent),
    moves = placements.flatMap(([child, frame]) => {
      const g = group(h, parent, child),
        clips = groupClips(d, g),
        start = Math.min(...clips.map((c) => Number(c.startFrame)));
      return clips.map((c) => ({
        clipId: c.id,
        trackId: c.trackId,
        startFrame: String(Number(c.startFrame) + frame - start),
      }));
    });
  return {
    kind: 'move',
    moves,
    linkedClipIds: moves.map((m) => m.clipId),
    rippleTrackIds: [],
    rippleFromFrame: '0',
    rippleDeltaFrames: '0',
  };
}
function childEdit(h: CommandFixture, child: string, commandId: string, frames = 90) {
  const c = doc(h, child).clips.find((v) => v.lanes[0] === 'video')!;
  edit(
    h,
    child,
    frames === 90
      ? [{ kind: 'setFit', clipId: c.id, fit: { ...c.fit, background: '#123456' } }]
      : [
          {
            kind: 'trim',
            clipId: c.id,
            edge: 'out',
            sourceInPTS: c.sourceInPTS,
            sourceOutPTS: String(frames),
            rippleTrackIds: [],
          },
        ],
    commandId,
  );
}
function update(h: CommandFixture, parent: string, child: string): EditorOperation {
  const g = group(h, parent, child);
  return {
    kind: 'updateFromShot',
    compositionGroupId: g.id,
    oldChild: compositionPin(g),
    newChild: pin(h, child),
  };
}
function positions(
  h: CommandFixture,
  parent: string,
  expected: Array<[string, number, number, number]>,
) {
  const d = doc(h, parent);
  expect(pins(d)).toHaveLength(expected.length);
  for (const [child, start, duration, offset] of expected) {
    const g = group(h, parent, child),
      clips = groupClips(d, g);
    expect(g.offsetFrames).toBe(String(offset));
    expect(clips).toHaveLength(2);
    expect(clips.map((c) => [c.startFrame, c.durationFrames])).toEqual([
      [String(start), String(duration)],
      [String(start), String(duration)],
    ]);
  }
  expect(validateEditorCoreDocument(d)).toEqual(d);
}
function reorder(h: CommandFixture, parent: string, shots: Record<string, string>) {
  edit(
    h,
    parent,
    [
      move(h, parent, [
        [shots.S2!, 0],
        [shots.S1!, 90],
      ]),
    ],
    'reorder',
  );
  positions(h, parent, [
    // 2b-ii-ENGINE: F3 approved — offsetFrames was stale
    [shots.S1!, 90, 90, 90],
    // 2b-ii-ENGINE: F3 approved — offsetFrames was stale
    [shots.S2!, 0, 90, 0],
    [shots.S3!, 180, 90, 180],
  ]);
}
function insertBetween(h: CommandFixture, parent: string, shots: Record<string, string>) {
  const old = doc(h, parent),
    ops = [
      move(h, parent, [
        [shots.S2!, 180],
        [shots.S3!, 270],
      ]),
      insertion(h, parent, shots.S4!, 90),
    ];
  edit(h, parent, ops, 'insert_between');
  const d = doc(h, parent);
  const expected = structuredClone(old);
  for (const c of expected.clips.filter((c) => c.startFrame !== '0')) {
    c.startFrame = String(Number(c.startFrame) + 90);
    c.revision++;
  }
  // 2b-ii-ENGINE: F3 approved — offsetFrames was stale
  for (const g of expected.compositionGroups)
    if (g.offsetFrames !== '0') g.offsetFrames = String(Number(g.offsetFrames) + 90);
  const added = expectedComposition(doc(h, shots.S4!), pin(h, shots.S4!), 'insert_between', 90, 6);
  // The new composition is operation 1 in the atomic batch; expectedComposition uses op 0.
  const remap = (kind: string, id: string) =>
    `${kind}_${editorHash(['insert_between', 1, kind, id]).slice(0, 48)}`;
  const idMap = new Map<string, string>();
  for (const kind of [
    'clips',
    'tracks',
    'links',
    'transitions',
    'markers',
    'ducking',
    'groups',
  ] as const)
    for (const [source, target] of added.compositionGroups[0]!.mapping[kind] ?? [])
      idMap.set(
        target,
        remap(
          {
            clips: 'clip',
            tracks: 'track',
            links: 'link',
            transitions: 'transition',
            markers: 'marker',
            ducking: 'ducking',
            groups: 'group',
          }[kind],
          source,
        ),
      );
  idMap.set(added.compositionGroups[0]!.id, remap('composition', shots.S4!));
  const mapped = JSON.parse(
    JSON.stringify(added, (_, v: unknown) => (typeof v === 'string' ? (idMap.get(v) ?? v) : v)),
  ) as Doc;
  for (const key of [
    'clips',
    'tracks',
    'linkedGroups',
    'markers',
    'transitions',
    'ducking',
    'compositionGroups',
  ] as const)
    (expected[key] as unknown[]).push(...mapped[key]);
  expect(d).toEqual(expected);
  positions(h, parent, [
    [shots.S1!, 0, 90, 0],
    // 2b-ii-ENGINE: F3 approved — offsetFrames was stale
    [shots.S2!, 180, 90, 180],
    // 2b-ii-ENGINE: F3 approved — offsetFrames was stale
    [shots.S3!, 270, 90, 270],
    [shots.S4!, 90, 90, 90],
  ]);
}
function roundTrip(h: CommandFixture, parent: string, before: Doc, after: Doc, label: string) {
  const rows = history(h, parent),
    cursor = head(h, parent).data.history_cursor_id;
  h.reopen();
  expect(doc(h, parent)).toEqual(after);
  edit(h, parent, [{ kind: 'undo' }], `${label}_undo`);
  expect(doc(h, parent)).toEqual(before);
  h.reopen();
  expect(doc(h, parent)).toEqual(before);
  edit(h, parent, [{ kind: 'redo' }], `${label}_redo`);
  expect(doc(h, parent)).toEqual(after);
  expect(head(h, parent).data.history_cursor_id).toBe(cursor);
  expect(history(h, parent)).toEqual(rows);
  h.reopen();
  expect(doc(h, parent)).toEqual(after);
}
const marker = (id: string, frame: number, endFrame: number): Doc['markers'][number] => ({
  id,
  revision: 1,
  archived: false,
  frame: String(frame),
  endFrame: String(endFrame),
  label: 'Giữ chỗ · Shot 3',
  category: 'edit',
});
const duration = (d: Doc) =>
  String(
    Math.max(
      0,
      ...d.clips
        .filter((c) => !c.archived)
        .map((c) => Number(c.startFrame) + Number(c.durationFrames)),
    ),
  );

describe('M07 2b-ii E1 baseline probes', () => {
  it('E1-P1: reordered AV S1 accepts a same-duration child update at its translated position', async () => {
    const { h, parent, shots } = await scene();
    reorder(h, parent, shots);
    const before = doc(h, parent);
    childEdit(h, shots.S1!, 'S1_new');
    expect(doc(h, parent)).toEqual(before);
    // 2b-ii-ENGINE: F1 approved — was EDITOR_COMPOSITION_CONFLICT
    edit(h, parent, [update(h, parent, shots.S1!)], 'P1_update');
    positions(h, parent, [
      [shots.S1!, 90, 90, 90],
      [shots.S2!, 0, 90, 0],
      [shots.S3!, 180, 90, 180],
    ]);
  });
  it('E1-P2: a one-second longer S2 succeeds, overlaps S3 in time on distinct tracks, without ripple', async () => {
    const { h, parent, shots } = await scene();
    const old = doc(h, parent),
      s3 = group(h, parent, shots.S3!);
    childEdit(h, shots.S2!, 'S2_longer', 120);
    expect(doc(h, parent)).toEqual(old);
    edit(h, parent, [update(h, parent, shots.S2!)], 'P2_update');
    positions(h, parent, [
      [shots.S1!, 0, 90, 0],
      [shots.S2!, 90, 120, 90],
      [shots.S3!, 180, 90, 180],
    ]);
    const d = doc(h, parent),
      s2 = group(h, parent, shots.S2!);
    expect(
      groupClips(d, s2).every(
        (c) => !groupClips(d, s3).some((other) => other.trackId === c.trackId),
      ),
    ).toBe(true);
    expect(90 + 120 - 180).toBe(30);
    expect(groupClips(d, s3)).toEqual(groupClips(old, s3));
  });
  it('E1-P3: a one-second shorter S2 leaves a validated 30-frame gap before unchanged S3', async () => {
    const { h, parent, shots } = await scene();
    childEdit(h, shots.S2!, 'S2_shorter', 60);
    edit(h, parent, [update(h, parent, shots.S2!)], 'P3_update');
    positions(h, parent, [
      [shots.S1!, 0, 90, 0],
      [shots.S2!, 90, 60, 90],
      [shots.S3!, 180, 90, 180],
    ]);
    expect(duration(doc(h, parent))).toBe('270');
  });
  it('E1-P4: moving S2/S3 and inserting finished S4 between them is one atomic undo item', async () => {
    const { h, parent, shots } = await scene(),
      before = doc(h, parent);
    insertBetween(h, parent, shots);
    expect(history(h, parent)).toHaveLength(4);
    roundTrip(h, parent, before, doc(h, parent), 'P4');
  });
  it('E1-P5: translated S3 after insert-between accepts update at its translated position', async () => {
    const { h, parent, shots } = await scene();
    insertBetween(h, parent, shots);
    childEdit(h, shots.S3!, 'S3_new');
    // 2b-ii-ENGINE: F1 approved — was EDITOR_COMPOSITION_CONFLICT
    edit(h, parent, [update(h, parent, shots.S3!)], 'P5_update');
    positions(h, parent, [
      [shots.S1!, 0, 90, 0],
      [shots.S2!, 180, 90, 180],
      [shots.S3!, 270, 90, 270],
      [shots.S4!, 90, 90, 90],
    ]);
  });
  it('E1-P6: reordered scene A in a film accepts its new revision and preserves nested pins', async () => {
    const { h, parent: a, shots } = await scene();
    expect((await h.importScript('append')).committed).toBe(true);
    const b = createParent(h, 'sceneB', 'scene', 2);
    insert(h, b, shots.S4!, 0, 'B_S4');
    const film = createParent(h, 'film', 'film');
    insert(h, film, a, 0, 'film_A');
    insert(h, film, b, 270, 'film_B');
    const originalPins = pins(doc(h, film));
    edit(
      h,
      film,
      [
        move(h, film, [
          [a, 90],
          [b, 0],
        ]),
      ],
      'film_reorder',
    );
    // 2b-ii-ENGINE: F3 approved — offsetFrames was stale
    expect(pins(doc(h, film))).toEqual(
      originalPins.map((p) => ({
        ...p,
        offsetFrames: String(
          BigInt(p.offsetFrames) +
            (p.id === group(h, film, b).id ||
            group(h, film, b).mapping.groups?.some(([, id]) => id === p.id)
              ? -270n
              : 90n),
        ),
      })),
    );
    const before = doc(h, film),
      g = group(h, film, a);
    childEdit(h, shots.S1!, 'P6_S1_new');
    // Explicit update inside A creates a new scene revision; old film bytes stay frozen.
    edit(h, a, [update(h, a, shots.S1!)], 'P6_A_new');
    expect(doc(h, film)).toEqual(before);
    const ids = groupClips(before, g)
      .map((c) => c.id)
      .sort();
    expect(ids).toHaveLength(6);
    // 2b-ii-ENGINE: F1 approved — was EDITOR_COMPOSITION_CONFLICT
    edit(h, film, [update(h, film, a)], 'P6_update');
    expect(compositionPin(group(h, film, a))).toEqual(pin(h, a));
    expect(group(h, film, a).offsetFrames).toBe('90');
    for (const p of doc(h, a).compositionGroups.map(compositionPin))
      expect(doc(h, film).compositionGroups.map(compositionPin)).toContainEqual(p);
  });
  it('E1-P7: positive control updates an unmoved same-duration AV child and only its pin', async () => {
    const { h, parent, shots } = await scene(),
      old = doc(h, parent);
    childEdit(h, shots.S1!, 'S1_new');
    edit(h, parent, [update(h, parent, shots.S1!)], 'P7_update');
    positions(h, parent, [
      [shots.S1!, 0, 90, 0],
      [shots.S2!, 90, 90, 90],
      [shots.S3!, 180, 90, 180],
    ]);
    const g = group(h, parent, shots.S1!),
      expected = expectedComposition(doc(h, shots.S1!), pin(h, shots.S1!), 'P7_update', 0);
    for (const key of ['clips', 'tracks', 'linkedGroups', 'compositionGroups'] as const)
      expect(doc(h, parent)[key].filter((v) => expected[key].some((e) => e.id === v.id))).toEqual(
        expected[key],
      );
    for (const id of [shots.S2!, shots.S3!]) {
      const other = group(h, parent, id);
      expect(groupClips(doc(h, parent), other)).toEqual(groupClips(old, other));
    }
    expect(compositionPin(g)).toEqual(pin(h, shots.S1!));
  });
  it('E1-P8: negative control keeps a real local linked trim refused with exactly the trimmed ids', async () => {
    const { h, parent, shots } = await scene(),
      g = group(h, parent, shots.S1!),
      clipId = g.mapping.clips.find(([id]) => id === 'S1_v')![1];
    edit(
      h,
      parent,
      [
        {
          kind: 'trim',
          clipId,
          edge: 'out',
          sourceInPTS: '0',
          sourceOutPTS: '60',
          rippleTrackIds: [],
        },
      ],
      'local_trim',
    );
    positions(h, parent, [
      [shots.S1!, 0, 60, 0],
      [shots.S2!, 90, 90, 90],
      [shots.S3!, 180, 90, 180],
    ]);
    childEdit(h, shots.S1!, 'S1_new');
    const before = doc(h, parent);
    edit(h, parent, [update(h, parent, shots.S1!)], 'P8_update', {
      code: 'EDITOR_COMPOSITION_CONFLICT',
      ids: g.mapping.clips.map(([, id]) => id).sort(),
    });
    expect(doc(h, parent)).toEqual(before);
  });
  it('E1-P9: P4 and successful P2 undo/redo survive reopen; P1 creates one history node with exact undo/redo/reopen', async () => {
    const f = await scene();
    const initial = doc(f.h, f.parent);
    insertBetween(f.h, f.parent, f.shots);
    roundTrip(f.h, f.parent, initial, doc(f.h, f.parent), 'P9_insert');
    const p1 = await scene();
    reorder(p1.h, p1.parent, p1.shots);
    childEdit(p1.h, p1.shots.S1!, 'S1_new');
    const moved = doc(p1.h, p1.parent),
      rows = history(p1.h, p1.parent);
    // 2b-ii-ENGINE: F1 approved — was EDITOR_COMPOSITION_CONFLICT
    edit(p1.h, p1.parent, [update(p1.h, p1.parent, p1.shots.S1!)], 'P1_update');
    expect(history(p1.h, p1.parent)).toHaveLength(rows.length + 1);
    roundTrip(p1.h, p1.parent, moved, doc(p1.h, p1.parent), 'P9_P1');
    const p2 = await scene(),
      before = doc(p2.h, p2.parent);
    childEdit(p2.h, p2.shots.S2!, 'S2_longer', 120);
    edit(p2.h, p2.parent, [update(p2.h, p2.parent, p2.shots.S2!)], 'P2_update');
    roundTrip(p2.h, p2.parent, before, doc(p2.h, p2.parent), 'P9_longer');
  });
  it('E1-P10: manual scene uses finished assemblies only; no-assembly draft selects tentative then take_choice', async () => {
    const { h, parent, shots } = await scene(true);
    positions(h, parent, [
      [shots.S1!, 0, 90, 0],
      [shots.S2!, 90, 90, 90],
      [shots.S4!, 270, 90, 270],
    ]);
    expect(h.db.prepare('SELECT count(*) n FROM studio_take_choices').get()!.n).toBe(0);
    expect(
      h.db
        .prepare(
          "SELECT count(*) n FROM studio_edit_receipts WHERE json_extract(response_json,'$.kind')='createDraftFromShotOrder'",
        )
        .get()!.n,
    ).toBe(0);
    const d = doc(h, parent);
    for (const [id, child] of [
      ['S1', shots.S1!],
      ['S2', shots.S2!],
      ['S4', shots.S4!],
    ] as const) {
      for (const c of groupClips(d, group(h, parent, child))) {
        expect(c.origin).toEqual({
          ...pin(h, child),
          clipId: `${id}_${c.lanes[0] === 'video' ? 'v' : 'a'}`,
        });
        expect(c.segmentId).toBe(`${id}_segment_${c.lanes[0]}`);
      }
    }
    expect(
      h.db
        .prepare(
          'SELECT DISTINCT source_kind,source_id FROM studio_timeline_revision_sources WHERE timeline_id=? ORDER BY source_id',
        )
        .all(parent),
    ).toEqual([
      { source_kind: 'imported_media', source_id: 'source_audio' },
      { source_kind: 'imported_media', source_id: 'source_video' },
    ]);
    const missing = await shotOwner(h, 'unfinished'),
      assetId = seedEditorTake(h, 'unfinished', missing.shotId),
      sourceId = 'source_unfinished';
    expect(
      h.db
        .prepare('SELECT count(*) n FROM studio_assemblies WHERE owner_id=?')
        .get(missing.ownerId)!.n,
    ).toBe(0);
    h.store.editorCreate(
      {
        ...h.base,
        commandId: sourceId,
        id: sourceId,
        kind: 'generatedSource',
        workspaceId: 'workspace',
        ownerId: missing.ownerId,
        assetId,
        sha256: editorFixtureDigest,
        probe: editorFixtureProbe(),
      },
      'corr',
    );
    const content = h.db
      .prepare('SELECT revision,script_id FROM studio_workspace_content_items WHERE id=?')
      .get(h.content.id)!;
    const scriptRevision = Number(
      h.db.prepare('SELECT revision FROM koc_scripts WHERE id=?').get(String(content.script_id))!
        .revision,
    );
    const shot = h.db.prepare('SELECT * FROM studio_shots WHERE shot_id=?').get(missing.shotId)!;
    for (const [commandId, selection, choiceRevision] of [
      ['fallback', 'tentative', 0],
      ['chosen', 'take_choice', 1],
    ] as const) {
      if (choiceRevision)
        h.root({
          kind: 'chooseTake',
          ownerId: missing.ownerId,
          assetId,
          sha256: editorFixtureDigest,
          expectedChoiceRevision: 0,
        });
      const request: EditorRootCommand = {
        ...base,
        commandId,
        kind: 'createDraftFromShotOrder',
        assemblyId: `${commandId}_assembly`,
        timelineId: `${commandId}_timeline`,
        expectedRevision: 0,
        title: commandId,
        ownerId: missing.ownerId,
        expectedOwnerRevision: 1,
        contentRevision: Number(content.revision),
        scriptRevision,
        output: d.output,
        allowIncomplete: false,
        shots: [
          {
            ownerId: missing.ownerId,
            ownerRevision: 1,
            shotRevision: Number(shot.revision),
            shotSpecRevision: Number(shot.content_revision),
            scriptRevision,
            choiceRevision,
            durationSeconds: 3,
            source: {
              sourceId,
              assetId,
              sha256: editorFixtureDigest,
              probeProfileDigest: editorFixtureDigest,
              probeDigest: 'b'.repeat(64),
            },
          },
        ],
      };
      const children = childBytes(h, request.timelineId),
        beforePins = pins(doc(h, parent));
      const response = h.store.editorRootCommand(request, 'corr');
      expect(response.draft!.choices).toEqual([
        { ownerId: missing.ownerId, selection, assetId, assembly: null },
      ]);
      expect(head(h, request.timelineId).revision).toBe(2); // new empty r1 → draft edit r2
      expect(history(h, request.timelineId)).toHaveLength(1);
      expect(childBytes(h, request.timelineId)).toEqual(children);
      expect(pins(doc(h, parent))).toEqual(beforePins);
      expect(doc(h, parent)).toEqual(d);
      expect(doc(h, request.timelineId).compositionGroups).toEqual([]);
      expect(
        doc(h, request.timelineId).clips.map((c) => ({
          duration: c.durationFrames,
          origin: c.origin,
        })),
      ).toEqual([{ duration: '90', origin: null }]);
    }
  });
  it('E1-P11: range marker stays when S4 moves; insert S3 plus archive marker is one undo item', async () => {
    const { h, parent, shots } = await scene(true),
      placeholder = marker('placeholder', 180, 270);
    edit(h, parent, [{ kind: 'addMarker', marker: placeholder }], 'P11_add');
    edit(h, parent, [move(h, parent, [[shots.S4!, 360]])], 'P11_move');
    expect(doc(h, parent).markers).toEqual([placeholder]);
    positions(h, parent, [
      [shots.S1!, 0, 90, 0],
      [shots.S2!, 90, 90, 90],
      // 2b-ii-ENGINE: F3 approved — offsetFrames was stale
      [shots.S4!, 360, 90, 360],
    ]);
    const before = doc(h, parent);
    edit(
      h,
      parent,
      [
        insertion(h, parent, shots.S3!, 180),
        { kind: 'archiveMarker', markerId: placeholder.id, expectedItemRevision: 1 },
      ],
      'P11_replace',
    );
    expect(doc(h, parent).markers).toEqual([{ ...placeholder, archived: true, revision: 2 }]);
    expect(history(h, parent)).toHaveLength(6);
    positions(h, parent, [
      [shots.S1!, 0, 90, 0],
      [shots.S2!, 90, 90, 90],
      // 2b-ii-ENGINE: F3 approved — offsetFrames was stale
      [shots.S4!, 360, 90, 360],
      [shots.S3!, 180, 90, 180],
    ]);
    roundTrip(h, parent, before, doc(h, parent), 'P11');
  });
  it('E1-P11b: markers reserve no duration, stay independent of moves/updates, and all placeholder history survives reopen', async () => {
    const { h, parent, shots } = await scene(true),
      initial = doc(h, parent),
      states = [initial];
    const apply = (ops: EditorOperation[], id: string) => {
      edit(h, parent, ops, id);
      states.push(doc(h, parent));
    };
    expect(duration(initial)).toBe('360');
    edit(
      h,
      parent,
      [{ kind: 'addMarker', marker: marker('trailing', 360, 450) }],
      'P11b_trailing',
      { code: 'EDITOR_RANGE_INVALID', ids: [] },
    );
    expect(doc(h, parent)).toEqual(initial);
    expect(history(h, parent)).toHaveLength(3);
    // A point at the end is legal, but cannot reserve any extra time either.
    apply(
      [{ kind: 'addMarker', marker: { ...marker('end_point', 360, 450), endFrame: null } }],
      'P11b_end_point',
    );
    expect(duration(doc(h, parent))).toBe('360');
    apply([{ kind: 'addMarker', marker: marker('middle', 180, 270) }], 'P11b_middle');
    const moved = { ...marker('middle', 210, 300), revision: 2 };
    apply([{ kind: 'updateMarker', marker: moved, expectedItemRevision: 1 }], 'P11b_marker_move');
    expect(doc(h, parent).markers.find((m) => m.id === 'middle')).toEqual({
      ...moved,
      revision: 2,
    });
    apply([move(h, parent, [[shots.S4!, 360]])], 'P11b_group_move');
    expect(duration(doc(h, parent))).toBe('450');
    childEdit(h, shots.S2!, 'P11b_S2_longer', 120);
    const beforeMarkers = doc(h, parent).markers;
    apply([update(h, parent, shots.S2!)], 'P11b_update');
    expect(doc(h, parent).markers).toEqual(beforeMarkers);
    positions(h, parent, [
      [shots.S1!, 0, 90, 0],
      [shots.S2!, 90, 120, 90],
      // 2b-ii-ENGINE: F3 approved — offsetFrames was stale
      [shots.S4!, 360, 90, 360],
    ]);
    // Empty time [210,360) remains. Neither marker prevents a clip occupying its range.
    apply(
      [
        insertion(h, parent, shots.S3!, 210),
        { kind: 'archiveMarker', markerId: 'middle', expectedItemRevision: 2 },
      ],
      'P11b_replace',
    );
    expect(doc(h, parent).markers.find((m) => m.id === 'middle')).toEqual({
      ...moved,
      archived: true,
      revision: 3,
    });
    expect(duration(doc(h, parent))).toBe('450');
    const rows = history(h, parent),
      cursor = head(h, parent).data.history_cursor_id;
    for (let i = states.length - 2; i >= 0; i--) {
      h.reopen();
      edit(h, parent, [{ kind: 'undo' }], `P11b_undo_${i}`);
      expect(doc(h, parent)).toEqual(states[i]);
      expect(pins(doc(h, parent))).toEqual(pins(states[i]!));
      expect(duration(doc(h, parent))).toBe(duration(states[i]!));
    }
    for (let i = 1; i < states.length; i++) {
      h.reopen();
      edit(h, parent, [{ kind: 'redo' }], `P11b_redo_${i}`);
      expect(doc(h, parent)).toEqual(states[i]);
      expect(pins(doc(h, parent))).toEqual(pins(states[i]!));
      expect(duration(doc(h, parent))).toBe(duration(states[i]!));
    }
    h.reopen();
    expect(doc(h, parent)).toEqual(states.at(-1));
    expect(history(h, parent)).toEqual(rows);
    expect(head(h, parent).data.history_cursor_id).toBe(cursor);
  });
});
