import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  EditorError,
  type EditorAssemblyPin,
  type EditorCommand,
  type EditorOperation,
  type TimelineDocumentV1 as Doc,
} from '../../packages/contracts/src/studio-editor';
import { editorCanonical, editorHash } from '../../packages/persistence/src/studio-editor';
import { validateEditorCoreDocument } from '../../packages/domain/src/editor-commands';
import { compositionPin } from '../../packages/domain/src/editor-composition';
import {
  commandFixture,
  coreDocument,
  setupOperations,
  type CommandFixture,
} from '../helpers/editor-commands';
import { emptyEditorDocument, editorFixtureDigest } from '../helpers/editor';
import { expectedComposition, expectedRichSpec } from '../helpers/editor-render-expected';
import {
  assertOnlyEngineACleanup,
  expectedEngineACleanup,
  legacyDeletion,
} from '../helpers/engine-a-expected';

// Acceptance tests written before production changes, per the PO engine specification.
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
      // ENGINE-A: R1 approved — was every pre-delete group/pin retained.
      const deletion = beforeDocument.compositionGroups.some(
        (g) => !doc(h, id).compositionGroups.some((v) => v.id === g.id),
      )
        ? operations.find((op) => op.kind === 'delete' || op.kind === 'rippleDelete')
        : undefined;
      if (deletion) assertOnlyEngineACleanup(legacyDeletion(beforeDocument, deletion), doc(h, id));
      const expected = beforePins.filter(
        (p) =>
          (!deletion ||
            expectedEngineACleanup(legacyDeletion(beforeDocument, deletion)).compositionGroups.some(
              (g) => g.id === p.id,
            )) &&
          !operations.some(
            (op) =>
              op.kind === 'updateFromShot' &&
              (op.compositionGroupId === p.id ||
                beforeDocument.compositionGroups
                  .find((g) => g.id === op.compositionGroupId)
                  ?.mapping.groups?.some(([, id]) => id === p.id)),
          ),
      );
      const identities = (v: ReturnType<typeof pins>) =>
        v.map(({ offsetFrames: _offset, ...pin }) => {
          void _offset;
          return pin;
        });
      expect(
        identities(pins(doc(h, id)).filter((p) => expected.some((e) => e.id === p.id))),
      ).toEqual(identities(expected));
      for (const op of operations) {
        if (op.kind === 'updateFromShot') {
          expect(pins(doc(h, id))).toContainEqual({
            id: group(h, id, op.newChild.timelineId).id,
            ...op.newChild,
            offsetFrames: String(
              Math.min(
                ...groupClips(doc(h, id), group(h, id, op.newChild.timelineId)).map((c) =>
                  Number(c.startFrame),
                ),
              ),
            ),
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
async function fixture(options: Parameters<typeof commandFixture>[0] = {}) {
  const h = await commandFixture(options);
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
    [shots.S1!, 90, 90, 90],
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
    [shots.S2!, 180, 90, 180],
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

import { StudioEditorService } from '../../packages/application/src/studio-editor';
import { outputFixture, toolchainFixture, renderBuilderForTest } from '../helpers/editor-render';
import * as render from '../../packages/domain/src/editor-render';
import * as composition from '../../packages/domain/src/editor-composition';
import { timelineExtent, validateTimelineDocument } from '../../packages/domain/src/editor';
import { rippleCompositionUpdate } from '../../packages/domain/src/editor-composition-ripple';
import * as editorDomain from '../../packages/domain/src/editor';

type Scope = { rippleTrackIds: string[]; linkedClipIds: string[]; reservedMarkerIds?: string[] };
const reserved = (id: string, start: number, end: number): Doc['markers'][number] => ({
  ...marker(id, start, end),
  reservesTime: true,
});
function scope(h: CommandFixture, parent: string, child: string, markerIds?: string[]): Scope {
  const d = doc(h, parent),
    g = group(h, parent, child),
    start = BigInt(g.offsetFrames),
    finish = groupClips(d, g).reduce((n, c) => {
      const e = BigInt(c.startFrame) + BigInt(c.durationFrames);
      return e > n ? e : n;
    }, start);
  return {
    rippleTrackIds: d.tracks.map((t) => t.id),
    linkedClipIds: d.clips
      .filter(
        (c) =>
          !c.archived &&
          (groupClips(d, g).some((v) => v.id === c.id) || BigInt(c.startFrame) >= finish),
      )
      .map((c) => c.id),
    ...(markerIds === undefined ? {} : { reservedMarkerIds: markerIds }),
  };
}
function rippled(
  h: CommandFixture,
  parent: string,
  child: string,
  override?: Scope,
): EditorOperation {
  return {
    ...update(h, parent, child),
    ripple: override ?? scope(h, parent, child),
  } as unknown as EditorOperation;
}
function refuse(
  h: CommandFixture,
  parent: string,
  operations: EditorOperation[],
  id: string,
  code: string,
  ids?: string[],
) {
  const before = h.snapshot();
  let caught: unknown;
  try {
    h.store.editorCommand(envelope(h, parent, operations, id), 'corr');
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(EditorError);
  expect((caught as EditorError).code).toBe(code);
  if (ids) expect((caught as EditorError).affectedIds).toEqual(ids);
  expect(h.snapshot()).toEqual(before);
}
function trueOffsets(d: Doc) {
  for (const g of d.compositionGroups) {
    const cs = groupClips(d, g);
    if (cs.length)
      expect(g.offsetFrames).toBe(String(Math.min(...cs.map((c) => Number(c.startFrame)))));
  }
}
function removal(
  h: CommandFixture,
  parent: string,
  child: string,
  ids?: string[],
): EditorOperation {
  const d = doc(h, parent),
    g = group(h, parent, child),
    cs = groupClips(d, g),
    start = Math.min(...cs.map((c) => Number(c.startFrame))),
    end = Math.max(...cs.map((c) => Number(c.startFrame) + Number(c.durationFrames)));
  return {
    kind: 'rippleDelete',
    clipIds: cs.map((c) => c.id),
    linkedClipIds: cs.map((c) => c.id),
    trackIds: d.tracks.map((t) => t.id),
    startFrame: String(start),
    endFrame: String(end),
    ...(ids === undefined ? {} : { reservedMarkerIds: ids }),
  } as unknown as EditorOperation;
}
async function gapReservation() {
  const f = await scene(true);
  edit(f.h, f.parent, [{ kind: 'addMarker', marker: reserved('hold', 180, 270) }], 'hold_add');
  return f;
}
async function builder(h: CommandFixture) {
  const fn = await renderBuilderForTest();
  vi.spyOn(render, 'buildRenderSpec').mockImplementation(fn);
  const service = new StudioEditorService(h.store);
  return (id: string) =>
    service.buildRenderSpec(pin(h, id), toolchainFixture, outputFixture, editorFixtureDigest);
}
afterEach(() => vi.restoreAllMocks());

describe('M07 composition engine acceptance', () => {
  it('A1: reordered S1 updates at its moved position and leaves S2/S3 bytes intact', async () => {
    const { h, parent, shots } = await scene();
    reorder(h, parent, shots);
    const before = doc(h, parent);
    childEdit(h, shots.S1!, 'new');
    edit(h, parent, [update(h, parent, shots.S1!)], 'update');
    positions(h, parent, [
      [shots.S1!, 90, 90, 90],
      [shots.S2!, 0, 90, 0],
      [shots.S3!, 180, 90, 180],
    ]);
    for (const id of [shots.S2!, shots.S3!])
      expect(groupClips(doc(h, parent), group(h, parent, id))).toEqual(
        groupClips(before, group(h, parent, id)),
      );
  });
  it('A2: insert-between then S3 update preserves translated placement', async () => {
    const { h, parent, shots } = await scene();
    insertBetween(h, parent, shots);
    childEdit(h, shots.S3!, 'new');
    edit(h, parent, [update(h, parent, shots.S3!)], 'update');
    expect(group(h, parent, shots.S3!).offsetFrames).toBe('270');
  });
  it('A3/A6: film reorder synchronizes every nested offset; explicit update keeps stored shot pins', async () => {
    const { h, parent: a, shots } = await scene();
    await h.importScript('append');
    const b = createParent(h, 'B', 'scene', 2),
      film = createParent(h, 'film', 'film');
    insert(h, b, shots.S4!, 0, 'B_shot');
    insert(h, film, a, 0, 'film_A');
    insert(h, film, b, 270, 'film_B');
    const before = doc(h, film);
    edit(
      h,
      film,
      [
        move(h, film, [
          [a, 90],
          [b, 0],
        ]),
      ],
      'reorder',
    );
    trueOffsets(doc(h, film));
    roundTrip(h, film, before, doc(h, film), 'nested');
    const frozen = doc(h, film);
    childEdit(h, shots.S1!, 'new');
    edit(h, a, [update(h, a, shots.S1!)], 'A_update');
    expect(doc(h, film)).toEqual(frozen);
    const nested = doc(h, a).compositionGroups.map(compositionPin);
    edit(h, film, [update(h, film, a)], 'film_update');
    expect(compositionPin(group(h, film, a))).toEqual(pin(h, a));
    for (const p of nested)
      expect(doc(h, film).compositionGroups.map(compositionPin)).toContainEqual(p);
    trueOffsets(doc(h, film));
  });
  it('A4: real local trim remains refused with exactly both affected ids', async () => {
    const { h, parent, shots } = await scene(),
      g = group(h, parent, shots.S1!);
    edit(
      h,
      parent,
      [
        {
          kind: 'trim',
          clipId: groupClips(doc(h, parent), g)[0]!.id,
          edge: 'out',
          sourceInPTS: '0',
          sourceOutPTS: '60',
          rippleTrackIds: [],
        },
      ],
      'trim',
    );
    childEdit(h, shots.S1!, 'new');
    refuse(
      h,
      parent,
      [update(h, parent, shots.S1!)],
      'update',
      'EDITOR_COMPOSITION_CONFLICT',
      g.mapping.clips.map(([, id]) => id).sort(),
    );
  });
  it('A5: partial linked video move is refused atomically', async () => {
    const { h, parent, shots } = await scene(),
      op = move(h, parent, [[shots.S1!, 300]]) as Extract<EditorOperation, { kind: 'move' }>;
    op.moves = op.moves.slice(0, 1);
    op.linkedClipIds = op.moves.map((m) => m.clipId);
    refuse(h, parent, [op], 'partial', 'EDITOR_RIPPLE_SCOPE_REQUIRED');
  });
  it('A6: insert-between offsets restore across undo redo and reopen', async () => {
    const { h, parent, shots } = await scene(),
      before = doc(h, parent);
    insertBetween(h, parent, shots);
    trueOffsets(doc(h, parent));
    roundTrip(h, parent, before, doc(h, parent), 'offsets');
    trueOffsets(doc(h, parent));
  });
  it.each([
    [120, 210],
    [60, 150],
  ])('A7/A8: explicit ripple to %i moves S3 exactly to %i', async (frames, start) => {
    const { h, parent, shots } = await scene(),
      before = doc(h, parent);
    childEdit(h, shots.S2!, 'new', frames);
    edit(h, parent, [rippled(h, parent, shots.S2!)], 'ripple');
    positions(h, parent, [
      [shots.S1!, 0, 90, 0],
      [shots.S2!, 90, frames, 90],
      [shots.S3!, start, 90, start],
    ]);
    roundTrip(h, parent, before, doc(h, parent), 'ripple');
  });
  it.each(['linked', 'locked', 'missing', 'partial'] as const)(
    'A9: refuses invalid %s scope without writes',
    async (kind) => {
      const { h, parent, shots } = await scene();
      if (kind === 'locked') {
        const t = doc(h, parent).tracks.find(
          (x) => x.id === groupClips(doc(h, parent), group(h, parent, shots.S3!))[0]!.trackId,
        )!;
        edit(
          h,
          parent,
          [
            {
              kind: 'setTrackState',
              trackId: t.id,
              locked: true,
              enabled: t.enabled,
              gainDb: t.gainDb,
              muted: t.muted,
              fades: t.fades,
              opacityFades: t.opacityFades,
              audioRole: t.audioRole,
            },
          ],
          'lock',
        );
      }
      if (kind === 'partial') edit(h, parent, [move(h, parent, [[shots.S3!, 170]])], 'partial');
      childEdit(h, shots.S2!, 'new', 120);
      const s = scope(h, parent, shots.S2!);
      if (kind === 'linked') s.linkedClipIds.pop();
      if (kind === 'missing')
        s.rippleTrackIds = s.rippleTrackIds.filter(
          (id) => id !== groupClips(doc(h, parent), group(h, parent, shots.S3!))[0]!.trackId,
        );
      refuse(
        h,
        parent,
        [rippled(h, parent, shots.S2!, s)],
        'ripple',
        kind === 'locked' ? 'EDITOR_TRACK_LOCKED' : 'EDITOR_RIPPLE_SCOPE_REQUIRED',
      );
    },
  );
  it('A10: smallest extent at zero shifts next group and then placeholder to nonnegative boundary', async () => {
    for (const hold of [false, true]) {
      const { h, shots } = await fixture(),
        parent = createParent(h, hold ? 'hold_parent' : 'next_parent');
      insert(h, parent, shots.S1!, 0, 'first');
      if (hold) edit(h, parent, [{ kind: 'addMarker', marker: reserved('hold', 90, 180) }], 'hold');
      else insert(h, parent, shots.S2!, 90, 'next');
      const before = doc(h, parent);
      childEdit(h, shots.S1!, 'smallest', 1);
      edit(
        h,
        parent,
        [rippled(h, parent, shots.S1!, scope(h, parent, shots.S1!, hold ? ['hold'] : []))],
        'boundary',
      );
      if (hold) expect(doc(h, parent).markers[0]!.frame).toBe('1');
      else expect(group(h, parent, shots.S2!).offsetFrames).toBe('1');
      for (const c of doc(h, parent).clips) expect(BigInt(c.startFrame)).toBeGreaterThanOrEqual(0n);
      trueOffsets(doc(h, parent));
      roundTrip(h, parent, before, doc(h, parent), 'boundary');
    }
  });
  it('A11: ripple receipt replays and different scope reuses no command id', async () => {
    const { h, parent, shots } = await scene();
    childEdit(h, shots.S2!, 'new', 120);
    const op = rippled(h, parent, shots.S2!),
      request = envelope(h, parent, [op], 'receipt');
    edit(h, parent, [op], 'receipt');
    const before = h.snapshot();
    h.store.editorCommand(request, 'corr');
    expect(h.snapshot()).toEqual(before);
    refuse(
      h,
      parent,
      [
        {
          ...op,
          ripple: { ...scope(h, parent, shots.S2!), linkedClipIds: [] },
        } as unknown as EditorOperation,
      ],
      'receipt',
      'EDITOR_COMMAND_ID_REUSED',
    );
  });
  it('A12: trailing reserved range extends validation and library; ordinary trailing marker stays invalid', async () => {
    const { h, parent, shots } = await scene();
    refuse(
      h,
      parent,
      [{ kind: 'addMarker', marker: marker('ordinary', 270, 360) }],
      'ordinary',
      'EDITOR_RANGE_INVALID',
      [],
    );
    edit(h, parent, [{ kind: 'addMarker', marker: reserved('hold', 270, 360) }], 'hold');
    expect(validateTimelineDocument(doc(h, parent))).toEqual(doc(h, parent));
    edit(
      h,
      shots.S1!,
      [{ kind: 'addMarker', marker: reserved('shot_hold', 90, 360) }],
      'shot_hold',
    );
    const library = h.store.editorLibrary(h.content.id);
    expect(
      library.scenes[0]!.shots.flatMap((s) => s.assemblies).find((a) => a.timelineId === shots.S1!)!
        .durationFrames,
    ).toBe('360');
  });
  it.each(['clip', 'reservation'])(
    'A13: reservation overlapping %s is rejected with ids',
    async (kind) => {
      const { h, parent } = await scene();
      if (kind === 'reservation')
        edit(h, parent, [{ kind: 'addMarker', marker: reserved('hold', 270, 360) }], 'hold');
      const m = reserved('bad', kind === 'clip' ? 10 : 300, kind === 'clip' ? 20 : 400);
      const other =
        kind === 'clip'
          ? doc(h, parent)
              .clips.filter((c) => c.startFrame === '0')
              .map((c) => c.id)
          : ['hold'];
      const before = h.snapshot();
      let caught: unknown;
      try {
        h.store.editorCommand(
          envelope(h, parent, [{ kind: 'addMarker', marker: m }], 'bad'),
          'corr',
        );
      } catch (e) {
        caught = e;
      }
      expect((caught as EditorError).code).toBe('EDITOR_OVERLAP');
      expect((caught as EditorError).affectedIds).toEqual(
        expect.arrayContaining(['bad', ...other]),
      );
      expect(h.snapshot()).toEqual(before);
    },
  );
  it.each([
    { category: 'review' },
    { endFrame: null },
    { endFrame: '270' },
    { reservesTime: false },
  ])('A12 contract: invalid reservation %j fails', async (fields) => {
    const { h, parent } = await scene();
    refuse(
      h,
      parent,
      [
        {
          kind: 'addMarker',
          marker: { ...reserved('bad', 270, 360), ...fields } as Doc['markers'][number],
        },
      ],
      'bad',
      'EDITOR_DOCUMENT_INVALID',
    );
  });
  it('A14: archive placeholder then insert finished S3 is one undo item', async () => {
    const { h, parent, shots } = await gapReservation(),
      before = doc(h, parent);
    edit(
      h,
      parent,
      [
        { kind: 'archiveMarker', markerId: 'hold', expectedItemRevision: 1 },
        insertion(h, parent, shots.S3!, 180),
      ],
      'replace',
    );
    expect(compositionPin(group(h, parent, shots.S3!))).toEqual(pin(h, shots.S3!));
    expect(doc(h, parent).markers[0]!.archived).toBe(true);
    roundTrip(h, parent, before, doc(h, parent), 'replace');
  });
  it('A15: update ripple shifts listed placeholder exactly once preserving metadata', async () => {
    const { h, parent, shots } = await gapReservation(),
      m = doc(h, parent).markers[0]!;
    childEdit(h, shots.S2!, 'new', 120);
    edit(
      h,
      parent,
      [rippled(h, parent, shots.S2!, scope(h, parent, shots.S2!, ['hold']))],
      'ripple',
    );
    expect(doc(h, parent).markers[0]).toEqual({ ...m, frame: '210', endFrame: '300', revision: 2 });
    expect(group(h, parent, shots.S4!).offsetFrames).toBe('300');
  });
  it('A15: own reserved range in old block is replaced by explicit ripple', async () => {
    const { h, shots } = await fixture(),
      child = shots.S1!,
      parent = createParent(h, 'gapped');
    edit(
      h,
      child,
      [
        {
          kind: 'trim',
          clipId: doc(h, child).clips[0]!.id,
          edge: 'out',
          sourceInPTS: '0',
          sourceOutPTS: '30',
          rippleTrackIds: [],
        },
        { kind: 'addMarker', marker: reserved('inside', 30, 90) },
      ],
      'child_gap',
    );
    insert(h, parent, child, 0, 'insert');
    childEdit(h, child, 'new');
    // 2b-ii-ENGINE-FIX: H1 approved — was exact-coverage refusal
    const before = doc(h, parent),
      after = fixEdit(h, parent, [fixUpdate(h, parent, child)], 'ripple');
    expect(after.markers.map((m) => ({ ...m, id: 'mapped' }))).toEqual(
      doc(h, child).markers.map((m) => ({ ...m, id: 'mapped' })),
    );
    roundTrip(h, parent, before, after, 'ripple');
  });
  it('A16: rippleDelete scope shifts placeholder once; durable history and digest include scope', async () => {
    const { h, parent, shots } = await gapReservation(),
      before = doc(h, parent),
      m = before.markers[0]!,
      op = removal(h, parent, shots.S2!, ['hold']);
    edit(h, parent, [op], 'remove');
    expect(doc(h, parent).markers[0]).toEqual({ ...m, frame: '90', endFrame: '180', revision: 2 });
    expect(group(h, parent, shots.S4!).offsetFrames).toBe('180');
    roundTrip(h, parent, before, doc(h, parent), 'remove');
    refuse(
      h,
      parent,
      [{ ...op, reservedMarkerIds: [] } as unknown as EditorOperation],
      'remove',
      'EDITOR_COMMAND_ID_REUSED',
    );
  });
  it.each(['omitted', 'unknown', 'ordinary', 'before', 'archived'])(
    'A16b: invalid marker scope %s is atomic',
    async (kind) => {
      const { h, parent, shots } = await gapReservation();
      let ids = ['hold'];
      if (kind === 'omitted') ids = [];
      if (kind === 'unknown') ids = ['missing'];
      if (kind === 'ordinary') {
        edit(h, parent, [{ kind: 'addMarker', marker: marker('plain', 180, 270) }], 'plain');
        ids = ['hold', 'plain'];
      }
      if (kind === 'before') {
        ids = ['hold', 'earlier'];
        edit(
          h,
          parent,
          [
            move(h, parent, [[shots.S1!, 390]]),
            { kind: 'addMarker', marker: reserved('earlier', 0, 60) },
          ],
          'earlier',
        );
        refuse(
          h,
          parent,
          [removal(h, parent, shots.S2!, ids)],
          'remove',
          'EDITOR_RIPPLE_SCOPE_REQUIRED',
        );
        return;
      }
      if (kind === 'archived') {
        edit(
          h,
          parent,
          [{ kind: 'archiveMarker', markerId: 'hold', expectedItemRevision: 1 }],
          'archive',
        );
      }
      refuse(
        h,
        parent,
        [removal(h, parent, shots.S2!, ids)],
        'remove',
        'EDITOR_RIPPLE_SCOPE_REQUIRED',
      );
    },
  );
  it('A16b: delete from zero puts placeholder exactly at zero; intersection is refused', async () => {
    const { h, shots } = await fixture(),
      parent = createParent(h, 'boundary');
    insert(h, parent, shots.S1!, 0, 'first');
    edit(h, parent, [{ kind: 'addMarker', marker: reserved('hold', 90, 180) }], 'hold');
    const op = removal(h, parent, shots.S1!, ['hold']);
    const bad = { ...op, endFrame: '120' } as unknown as EditorOperation;
    refuse(h, parent, [bad], 'intersect', 'EDITOR_RIPPLE_SCOPE_REQUIRED');
    edit(h, parent, [op], 'zero');
    expect(doc(h, parent).markers[0]!.frame).toBe('0');
  });
  it.each([60, 120])('A16c: F2 to %i refuses unlisted placeholder', async (frames) => {
    const { h, parent, shots } = await gapReservation();
    childEdit(h, shots.S2!, 'new', frames);
    refuse(h, parent, [rippled(h, parent, shots.S2!)], 'ripple', 'EDITOR_RIPPLE_SCOPE_REQUIRED');
  });
  it('A16c: existing ripple-move cannot silently shift or strand a reservation', async () => {
    const { h, parent, shots } = await gapReservation(),
      op = move(h, parent, [[shots.S1!, 0]]) as Extract<EditorOperation, { kind: 'move' }>;
    op.rippleFromFrame = '180';
    op.rippleDeltaFrames = '30';
    op.rippleTrackIds = doc(h, parent).tracks.map((t) => t.id);
    refuse(h, parent, [op], 'move', 'EDITOR_RIPPLE_SCOPE_REQUIRED');
  });
  it('A16c: rippleDelete without marker field retains baseline bytes except approved F3 offsets; receipt replays', async () => {
    const { h, parent, shots } = await scene(),
      before = doc(h, parent),
      op = removal(h, parent, shots.S2!);
    edit(h, parent, [op], 'remove');
    const d = doc(h, parent);
    // Independent expected document for this known three-shot fixture. F3 is the approved
    // metadata change; clip, link, marker, track, pin and revision behavior stays as on HEAD.
    const expected = structuredClone(before);
    const removed = expected.compositionGroups.find((g) => g.childTimelineId === shots.S2!)!;
    const removedIds = new Set(removed.mapping.clips.map(([, id]) => id));
    const removedLinks = new Set(removed.mapping.links.map(([, id]) => id));
    expected.clips = expected.clips.filter((c) => !removedIds.has(c.id));
    expected.linkedGroups = expected.linkedGroups.filter((g) => !removedLinks.has(g.id));
    removed.mapping.clips = [];
    removed.mapping.links = [];
    for (const c of expected.clips.filter((c) => c.startFrame === '180')) {
      c.startFrame = '90';
      c.revision++;
    }
    expected.compositionGroups.find((g) => g.childTimelineId === shots.S3!)!.offsetFrames = '90';
    // ENGINE-A: R1 approved — was empty removed composition tracks/group retained.
    const cleaned = assertOnlyEngineACleanup(expected, d);
    expect(editorHash(d)).toBe(editorHash(cleaned));
    expect(d.markers).toEqual(before.markers);
    expect(groupClips(d, group(h, parent, shots.S3!)).map((c) => c.startFrame)).toEqual([
      '90',
      '90',
    ]);
    trueOffsets(d);
  });
  it('A17/A18: film flattens reservation with flag and label; root and pinned child render refuse until explicit replacement', async () => {
    const { h, parent, shots } = await scene();
    edit(h, parent, [{ kind: 'addMarker', marker: reserved('hold', 270, 360) }], 'hold');
    const film = createParent(h, 'film', 'film');
    insert(h, film, parent, 30, 'film_scene');
    const d = doc(h, film);
    expect(d.markers[0]).toEqual({
      ...reserved('hold', 270, 360),
      id: d.markers[0]!.id,
      frame: '300',
      endFrame: '390',
    });
    expect(d.clips).toHaveLength(6);
    const spec = await builder(h);
    for (const id of [parent, film]) {
      let caught: unknown;
      try {
        spec(id);
      } catch (e) {
        caught = e;
      }
      expect((caught as EditorError).code).toBe('EDITOR_DRAFT_INCOMPLETE');
      expect((caught as EditorError).affectedIds.length).toBeGreaterThan(0);
    }
    edit(
      h,
      parent,
      [
        { kind: 'archiveMarker', markerId: 'hold', expectedItemRevision: 1 },
        insertion(h, parent, shots.S4!, 270),
      ],
      'replace',
    );
    expect(spec(parent).spec.renderRange.endFrame).toBe('360');
    expect(() => spec(film)).toThrow(EditorError);
    edit(h, film, [update(h, film, parent)], 'explicit');
    expect(spec(film).spec.renderRange.endFrame).toBe('390');
  });
  it('A19: finishing a shot later never changes parent or film bytes', async () => {
    const { h, parent, shots } = await gapReservation(),
      film = createParent(h, 'film', 'film');
    insert(h, film, parent, 0, 'film');
    const before = childBytes(h, shots.S3!);
    childEdit(h, shots.S3!, 'finish');
    expect(childBytes(h, shots.S3!)).toEqual(before);
  });
  it('A20: saved pre-F3 stale offsets derive translation; old rendering bytes remain identical', async () => {
    const { h, parent, shots } = await scene();
    const spec = await builder(h),
      rendered = spec(parent);
    const before = doc(h, parent),
      request = envelope(h, parent, [move(h, parent, [[shots.S1!, 300]])], 'legacy_move');
    const expected = expectedRichSpec(before, {
      ...pin(h, parent),
      workspaceId: 'workspace',
      projectId: h.project.projectId,
      contentId: h.content.id,
      ownerId: 'scene_owner',
      ownerKind: 'scene',
    });
    // The independent rich-spec helper's video identity is segment_video. Our AV fixture has
    // per-shot segment ids; supply the same known video probe fields for those video clips.
    for (const source of expected.sources)
      if (before.clips.find((c) => c.id === source.clipId)!.lanes.includes('video')) {
        source.sourceId = 'source_video';
        source.assetId = 'asset_video';
        source.sourceTimebase = { num: 1, den: 30 };
        source.streams = source.streams.map((s) => ({
          ...s,
          kind: 'video',
          timebase: { num: 1, den: 30 },
        }));
      }
    const { tracks, links, compositionBuses, ducking, transitions, sources } = expected;
    expected.timelineDocumentDigest = editorHash({
      tracks,
      links,
      compositionBuses,
      ducking,
      transitions,
      sources,
    });
    expect(rendered.spec).toEqual(expected);
    expect(new TextDecoder().decode(rendered.canonicalBytes)).toBe(editorCanonical(expected));
    expect(rendered.digest).toBe(editorHash(expected));
    // Simulate a pre-F3 writer, while keeping snapshots immutable and transactionally inserted.
    const legacyWriter = Reflect.has(composition, 'synchronizeCompositionOffsets')
      ? vi.spyOn(composition, 'synchronizeCompositionOffsets').mockImplementation(() => {
          return;
        })
      : undefined;
    h.store.editorCommand(request, 'corr');
    legacyWriter?.mockRestore();
    const stale = doc(h, parent);
    expect(stale.compositionGroups.find((g) => g.childTimelineId === shots.S1!)!.offsetFrames).toBe(
      '0',
    );
    h.reopen();
    expect(validateTimelineDocument(doc(h, parent))).toEqual(stale);
    childEdit(h, shots.S1!, 'new');
    edit(h, parent, [update(h, parent, shots.S1!)], 'legacy_update');
    expect(group(h, parent, shots.S1!).offsetFrames).toBe('300');
    expect(rendered.spec.renderRange.endFrame).toBe(duration(before));
  });
  it('F2 crash before commit rolls back; after commit replays once across reopen', async () => {
    let fault: 'beforeCommit' | 'afterCommit' | null = null;
    const { h, shots } = await fixture({
        editorBarrierForTesting: (p) => {
          if (p === fault) throw new Error('crash_' + p);
        },
      }),
      parent = createParent(h, 'crash_scene');
    for (const [i, key] of ['S1', 'S2', 'S3'].entries())
      insert(h, parent, shots[key]!, i * 90, 'insert_' + key);
    childEdit(h, shots.S2!, 'new', 120);
    const request = envelope(h, parent, [rippled(h, parent, shots.S2!)], 'crash_update'),
      call = () => h.store.editorCommand(request, 'corr'),
      before = h.snapshot();
    fault = 'beforeCommit';
    expect(call).toThrow('crash_beforeCommit');
    expect(h.snapshot()).toEqual(before);
    h.reopen();
    fault = 'afterCommit';
    expect(call).toThrow('crash_afterCommit');
    const committed = h.snapshot();
    h.reopen();
    fault = null;
    expect(call().revision).toBe(request.expectedTimelineRevision + 1);
    expect(h.snapshot()).toEqual(committed);
    trueOffsets(doc(h, parent));
  });
  it('F2 branching after undo restores exact ripple branch and discards old redo path', async () => {
    const { h, parent, shots } = await scene();
    childEdit(h, shots.S2!, 'new', 120);
    edit(h, parent, [rippled(h, parent, shots.S2!)], 'first');
    edit(h, parent, [{ kind: 'undo' }], 'undo');
    edit(h, parent, [rippled(h, parent, shots.S2!)], 'branch');
    const branched = doc(h, parent);
    h.reopen();
    refuse(h, parent, [{ kind: 'redo' }], 'old_redo', 'EDITOR_HISTORY_CONFLICT');
    expect(doc(h, parent)).toEqual(branched);
    trueOffsets(branched);
  });
});

// The original edit/roundTrip helpers intentionally require equal-duration linked AV only.
// These controls also cover valid unequal AV, marker-only blocks and independent music.
function fixEdit(h: CommandFixture, id: string, ops: EditorOperation[], commandId: string) {
  const request = envelope(h, id, ops, commandId),
    children = childBytes(h, id),
    before = doc(h, id),
    rows = history(h, id),
    result = h.store.editorCommand(request, 'corr'),
    after = doc(h, id);
  expect(result.revision).toBe(request.expectedTimelineRevision + 1);
  expect(head(h, id).revision).toBe(result.revision);
  expect(history(h, id)).toHaveLength(
    rows.length + (ops.some((o) => o.kind === 'undo' || o.kind === 'redo') ? 0 : 1),
  );
  expect(childBytes(h, id)).toEqual(children);
  expect(validateTimelineDocument(after)).toEqual(after);
  for (const link of after.linkedGroups) {
    expect(link.clipIds.length).toBeGreaterThanOrEqual(2);
    for (const clipId of link.clipIds)
      expect(after.clips.find((c) => c.id === clipId)?.linkedGroupId).toBe(link.id);
    expect(link.clipIds.map((v) => after.clips.find((c) => c.id === v)!.lanes[0])).toEqual(
      expect.arrayContaining(['audio', 'video']),
    );
  }
  for (const op of ops.filter((o) => o.kind === 'updateFromShot')) {
    expect(compositionPin(group(h, id, op.newChild.timelineId))).toEqual(op.newChild);
    const replaced = before.compositionGroups.find((g) => g.id === op.compositionGroupId)!;
    for (const g of before.compositionGroups.filter(
      (g) => g.id !== replaced.id && !replaced.mapping.groups?.some(([, v]) => v === g.id),
    ))
      expect(compositionPin(after.compositionGroups.find((v) => v.id === g.id)!)).toEqual(
        compositionPin(g),
      );
  }
  trueOffsets(after);
  const snapshot = h.snapshot();
  expect(h.store.editorCommand(request, 'corr')).toEqual(result);
  expect(h.snapshot()).toEqual(snapshot);
  return after;
}
function fixRoundTrip(h: CommandFixture, id: string, before: Doc, after: Doc) {
  const rows = history(h, id),
    cursor = head(h, id).data.history_cursor_id;
  h.reopen();
  expect(doc(h, id)).toEqual(after);
  fixEdit(h, id, [{ kind: 'undo' }], 'fix_undo');
  expect(doc(h, id)).toEqual(before);
  h.reopen();
  expect(doc(h, id)).toEqual(before);
  fixEdit(h, id, [{ kind: 'redo' }], 'fix_redo');
  expect(doc(h, id)).toEqual(after);
  expect(history(h, id)).toEqual(rows);
  expect(head(h, id).data.history_cursor_id).toBe(cursor);
  h.reopen();
  expect(doc(h, id)).toEqual(after);
}
function fixShot(h: CommandFixture, id: string, document: Doc) {
  h.store.editorCreate(
    {
      ...h.base,
      kind: 'assembly',
      commandId: id + '_assembly',
      id,
      ownerId: 'owner',
      expectedOwnerRevision: 1,
      title: id,
    },
    'corr',
  );
  const timeline = id + '_timeline';
  // Seed a valid immutable snapshot, including a locked clip (no clip-lock command exists).
  // Only the empty-on-create feature gate is bypassed; document and pin validation still run.
  const gate = vi.spyOn(editorDomain, 'assertEditorCreationFeatures').mockImplementation(() => {
    return;
  });
  try {
    h.store.editorCreate(
      {
        ...h.base,
        kind: 'timeline',
        commandId: id + '_timeline',
        id: timeline,
        assemblyId: id,
        expectedAssemblyRevision: 1,
        document,
      },
      'corr',
    );
  } finally {
    gate.mockRestore();
  }
  return timeline;
}
function fixMusic(
  h: CommandFixture,
  parent: string,
  start: number,
  end: number,
  linkedGroupId: string | null = null,
) {
  const source = doc(h, 'timeline'),
    track = { ...source.tracks[1]!, id: 'music_track', order: doc(h, parent).tracks.length },
    clip = {
      ...source.clips[1]!,
      id: 'music',
      trackId: track.id,
      startFrame: String(start),
      durationFrames: String(end - start),
      sourceInPTS: '0',
      sourceOutPTS: String((end - start) * 1600),
      linkedGroupId,
    };
  fixEdit(
    h,
    parent,
    [
      { kind: 'addTrack', track },
      { kind: 'insert', clip, mode: 'overwrite', rippleTrackIds: [], overwriteClipIds: [] },
    ],
    'music',
  );
  return clip;
}
function fixScope(h: CommandFixture, parent: string, child: string): Scope {
  const d = doc(h, parent),
    g = group(h, parent, child),
    items = composition.compositionItems(d, g),
    own = (items.clips as Doc['clips']).filter((c) => !c.archived),
    ownMarkers = (items.markers as Doc['markers']).filter((m) => !m.archived && m.reservesTime),
    finish = Math.max(
      Number(g.offsetFrames),
      ...own.map((c) => Number(c.startFrame) + Number(c.durationFrames)),
      ...ownMarkers.map((m) => Number(m.endFrame)),
    ),
    affected = d.clips.filter(
      (c) => !c.archived && (own.some((v) => v.id === c.id) || Number(c.startFrame) >= finish),
    );
  return {
    rippleTrackIds: [...new Set(affected.map((c) => c.trackId))],
    linkedClipIds: affected.map((c) => c.id),
    reservedMarkerIds: d.markers
      .filter(
        (m) =>
          !m.archived &&
          m.reservesTime &&
          !ownMarkers.some((v) => v.id === m.id) &&
          Number(m.frame) >= finish,
      )
      .map((m) => m.id),
  };
}
function fixUpdate(h: CommandFixture, parent: string, child: string) {
  return rippled(h, parent, child, fixScope(h, parent, child));
}
async function fixFilm(placeholder?: 'middle' | 'trailing') {
  const f = placeholder === 'middle' ? await gapReservation() : await scene(),
    { h, parent: a, shots } = f;
  if (placeholder === 'trailing')
    edit(h, a, [{ kind: 'addMarker', marker: reserved('tail', 270, 360) }], 'tail');
  await h.importScript('append');
  const b = createParent(h, 'fix_B', 'scene', 2),
    film = createParent(h, 'fix_film', 'film'),
    finish = placeholder ? 360 : 270;
  insert(h, b, shots.S4!, 0, 'B_shot');
  insert(h, film, a, 0, 'film_A');
  insert(h, film, b, finish, 'film_B');
  const items = composition.compositionItems(doc(h, film), group(h, film, a));
  expect(items.clips).toHaveLength(6);
  for (const nested of doc(h, a).compositionGroups) {
    const nestedInFilm = group(h, film, nested.childTimelineId);
    expect(items.groups).toContainEqual(nestedInFilm);
    for (const clip of groupClips(doc(h, film), nestedInFilm))
      expect(items.clips).toContainEqual(clip);
  }
  if (placeholder) expect(items.markers).toHaveLength(1);
  return { ...f, a, b, film, finish };
}
function fixGap(h: CommandFixture, child: string) {
  edit(h, child, [{ kind: 'split', clipId: doc(h, child).clips[0]!.id, frame: '30' }], 'split_30');
  edit(
    h,
    child,
    [
      {
        kind: 'split',
        clipId: doc(h, child).clips.find((c) => c.startFrame === '30')!.id,
        frame: '60',
      },
    ],
    'split_60',
  );
  const ids = doc(h, child)
    .clips.filter((c) => c.startFrame === '30')
    .map((c) => c.id);
  edit(h, child, [{ kind: 'delete', clipIds: ids, linkedClipIds: ids }], 'non_ripple_delete');
}

describe('M07 2b-ii-ENGINE-FIX acceptance', () => {
  it.each(['delete', 'move', 'no-ripple'] as const)(
    'X15: baseline document bytes for %s',
    async (kind) => {
      const { h, parent, shots } = await scene();
      let op: EditorOperation;
      if (kind === 'delete') op = removal(h, parent, shots.S2!);
      else if (kind === 'move') {
        const moving = move(h, parent, [[shots.S1!, 0]]) as Extract<
          EditorOperation,
          { kind: 'move' }
        >;
        moving.rippleFromFrame = '180';
        moving.rippleDeltaFrames = '30';
        moving.rippleTrackIds = doc(h, parent).tracks.map((t) => t.id);
        op = moving;
      } else {
        childEdit(h, shots.S2!, 'regression_child', 120);
        op = update(h, parent, shots.S2!);
      }
      const before = doc(h, parent),
        after = fixEdit(h, parent, [op], 'regression_command');
      // Canonical byte digests captured on production 0345af0 before the H1/L1 change.
      // ENGINE-A: R1 approved — was the pre-cleanup delete digest; keep its golden unchanged.
      const legacy = kind === 'delete' ? legacyDeletion(before, op) : after;
      if (kind === 'delete') assertOnlyEngineACleanup(legacy, after);
      expect(editorHash(legacy)).toBe(
        {
          delete: '5acc7c385f5ba634a61a0d8ec7893aaf279bab23f3469041d8bdb914d458616a',
          move: 'bee15456a678839daf1e00928f544dcf36e38cd0a79077662b4c92d30bbab75b',
          'no-ripple': '1931f818d5a6921be33e5396e1cb0a47ed8860d84ff8a912aaf6db57199e61d3',
        }[kind],
      );
      roundTrip(h, parent, before, after, 'regression_command');
    },
  );
  it.each([120, 60])(
    'X1/X2/X14: three-shot Film Scene to %i ripples nested blocks and receipts',
    async (frames) => {
      const { h, a, b, film, shots } = await fixFilm(),
        before = doc(h, film),
        oldB = compositionPin(group(h, film, b));
      childEdit(h, shots.S3!, 'child_change', frames);
      edit(h, a, [update(h, a, shots.S3!)], 'A_change');
      const op = fixUpdate(h, film, a);
      const after = fixEdit(h, film, [op], 'whole_scene');
      expect(group(h, film, b).offsetFrames).toBe(String(180 + frames));
      expect(compositionPin(group(h, film, b))).toEqual(oldB);
      expect(duration(after)).toBe(String(270 + frames));
      refuse(
        h,
        film,
        [{ ...op, ripple: { ...fixScope(h, film, a), linkedClipIds: [] } } as EditorOperation],
        'whole_scene',
        'EDITOR_COMMAND_ID_REUSED',
      );
      roundTrip(h, film, before, after, 'whole_scene');
    },
  );
  it.each([120, 60])(
    'X3: shorter linked audio in old shot accepts extent change to %i',
    async (frames) => {
      const { h, shots } = await fixture(),
        d = doc(h, shots.S1!);
      d.clips[1]!.durationFrames = '60';
      d.clips[1]!.sourceOutPTS = '96000';
      const child = fixShot(h, 'short_audio', d),
        parent = createParent(h, 'short_scene');
      fixEdit(h, parent, [insertion(h, parent, child, 0)], 'short_insert');
      fixEdit(h, parent, [insertion(h, parent, shots.S2!, 90)], 'later_insert');
      const before = doc(h, parent);
      fixEdit(
        h,
        child,
        [
          {
            kind: 'trim',
            clipId: doc(h, child).clips[0]!.id,
            edge: 'out',
            sourceInPTS: '0',
            sourceOutPTS: String(frames),
            rippleTrackIds: [],
          },
        ],
        'child_new',
      );
      const after = fixEdit(h, parent, [fixUpdate(h, parent, child)], 'short_update');
      expect(group(h, parent, shots.S2!).offsetFrames).toBe(String(frames));
      fixRoundTrip(h, parent, before, after);
    },
  );
  it('X4: a non-ripple delete leaves a valid own internal gap', async () => {
    const { h, shots } = await fixture(),
      child = shots.S1!,
      parent = createParent(h, 'gap_scene');
    fixGap(h, child);
    insert(h, parent, child, 0, 'gap_insert');
    insert(h, parent, shots.S2!, 90, 'later_insert');
    const before = doc(h, parent);
    childEdit(h, child, 'child_new');
    const after = fixEdit(h, parent, [fixUpdate(h, parent, child)], 'gap_update');
    expect(
      groupClips(after, group(h, parent, child))
        .map((c) => c.startFrame)
        .sort(),
    ).toEqual(['0', '0', '60', '60']);
    expect(group(h, parent, shots.S2!).offsetFrames).toBe('90');
    roundTrip(h, parent, before, after, 'gap_update');
  });
  it.each([false, true])(
    'X5: own middle placeholder, replaced=%s, is reflattened without marker scope',
    async (replace) => {
      const { h, a, b, film, shots } = await fixFilm('middle'),
        before = doc(h, film);
      if (replace)
        edit(
          h,
          a,
          [
            { kind: 'archiveMarker', markerId: 'hold', expectedItemRevision: 1 },
            insertion(h, a, shots.S3!, 180),
          ],
          'replace_middle',
        );
      else childEdit(h, a, 'A_fit');
      const s = fixScope(h, film, a);
      expect(s.reservedMarkerIds).toEqual([]);
      refuse(
        h,
        film,
        [
          rippled(h, film, a, {
            ...s,
            reservedMarkerIds: before.markers.filter((m) => m.reservesTime).map((m) => m.id),
          }),
        ],
        'own_marker_listed',
        'EDITOR_RIPPLE_SCOPE_REQUIRED',
      );
      const after = fixEdit(h, film, [rippled(h, film, a, s)], 'middle_update');
      expect(after.markers.filter((m) => !m.archived && m.reservesTime)).toHaveLength(
        replace ? 0 : 1,
      );
      expect(after.markers.map((m) => ({ ...m, id: 'mapped' }))).toEqual(
        doc(h, a).markers.map((m) => ({ ...m, id: 'mapped' })),
      );
      expect(group(h, film, b).offsetFrames).toBe('360');
      roundTrip(h, film, before, after, 'middle_update');
    },
  );
  it.each([false, true])(
    'X6: trailing reservation retained=%s contributes old extent and shifts foreign marker once',
    async (keep) => {
      const { h, a, b, film } = await fixFilm('trailing');
      edit(
        h,
        film,
        [{ kind: 'addMarker', marker: reserved('foreign_later', 450, 480) }],
        'later_hold',
      );
      const before = doc(h, film),
        tail = doc(h, a).markers[0]!;
      edit(
        h,
        a,
        [
          keep
            ? {
                kind: 'updateMarker',
                marker: { ...tail, revision: 2, endFrame: '390' },
                expectedItemRevision: 1,
              }
            : { kind: 'archiveMarker', markerId: tail.id, expectedItemRevision: 1 },
        ],
        'A_tail_change',
      );
      expect(fixScope(h, film, a).reservedMarkerIds).toEqual(['foreign_later']);
      const after = fixEdit(h, film, [fixUpdate(h, film, a)], 'tail_update'),
        delta = keep ? 30 : -90;
      expect(group(h, film, b).offsetFrames).toBe(String(360 + delta));
      expect(after.markers.find((m) => m.id === 'foreign_later')).toEqual({
        ...before.markers.find((m) => m.id === 'foreign_later')!,
        frame: String(450 + delta),
        endFrame: String(480 + delta),
        revision: 2,
      });
      expect(timelineExtent(after).toString()).toBe(String(480 + delta));
      roundTrip(h, film, before, after, 'tail_update');
    },
  );
  it('X7: foreign clip intersecting the block on a scoped track refuses atomically', async () => {
    const { h, parent, shots } = await scene();
    fixMusic(h, parent, 120, 240);
    childEdit(h, shots.S2!, 'child_new', 120);
    const s = fixScope(h, parent, shots.S2!);
    s.rippleTrackIds.push('music_track');
    refuse(
      h,
      parent,
      [rippled(h, parent, shots.S2!, s)],
      'foreign_scoped',
      'EDITOR_RIPPLE_SCOPE_REQUIRED',
    );
    const before = doc(h, parent),
      after = fixEdit(h, parent, [fixUpdate(h, parent, shots.S2!)], 'stationary_control');
    fixRoundTrip(h, parent, before, after);
  });
  it('X8: foreign reservation in an own internal gap refuses atomically', async () => {
    const { h, shots } = await fixture(),
      child = shots.S1!,
      parent = createParent(h, 'foreign_hold');
    fixGap(h, child);
    insert(h, parent, child, 0, 'gap_insert');
    edit(h, parent, [{ kind: 'addMarker', marker: reserved('foreign', 30, 60) }], 'foreign');
    childEdit(h, child, 'child_new');
    refuse(
      h,
      parent,
      [fixUpdate(h, parent, child)],
      'foreign_update',
      'EDITOR_RIPPLE_SCOPE_REQUIRED',
    );
    edit(
      h,
      parent,
      [{ kind: 'archiveMarker', markerId: 'foreign', expectedItemRevision: 1 }],
      'archive_foreign',
    );
    const before = doc(h, parent),
      after = fixEdit(h, parent, [fixUpdate(h, parent, child)], 'clear_update');
    roundTrip(h, parent, before, after, 'clear_update');
  });
  it.each([
    [0, 270],
    [150, 240],
    [120, 270],
  ])('X9: unscoped music %i–%i stays byte-identical', async (start, end) => {
    const { h, parent, shots } = await scene();
    fixMusic(h, parent, start, end);
    childEdit(h, shots.S2!, 'child_new', 120);
    const before = doc(h, parent),
      music = before.clips.find((c) => c.id === 'music'),
      after = fixEdit(h, parent, [fixUpdate(h, parent, shots.S2!)], 'music_update');
    expect(after.clips.find((c) => c.id === 'music')).toEqual(music);
    expect(after.tracks.find((t) => t.id === 'music_track')).toEqual(
      before.tracks.find((t) => t.id === 'music_track'),
    );
    expect(group(h, parent, shots.S3!).offsetFrames).toBe('210');
    fixRoundTrip(h, parent, before, after);
  });
  it('X10: stationary music linked to a later shifted AV set refuses atomically', async () => {
    const { h, parent, shots } = await scene(),
      link = groupClips(doc(h, parent), group(h, parent, shots.S3!))[0]!.linkedGroupId;
    fixMusic(h, parent, 120, 240, link);
    childEdit(h, shots.S2!, 'child_new', 120);
    refuse(
      h,
      parent,
      [fixUpdate(h, parent, shots.S2!)],
      'linked_music',
      'EDITOR_RIPPLE_SCOPE_REQUIRED',
    );
  });
  it('X9 validation: a new own reservation overlapping stationary music refuses the whole update', async () => {
    const { h, parent, shots } = await scene();
    fixMusic(h, parent, 0, 270);
    edit(h, shots.S2!, [{ kind: 'addMarker', marker: reserved('new_hold', 90, 120) }], 'new_hold');
    refuse(
      h,
      parent,
      [fixUpdate(h, parent, shots.S2!)],
      'reservation_over_music',
      'EDITOR_OVERLAP',
    );
    edit(
      h,
      shots.S2!,
      [{ kind: 'archiveMarker', markerId: 'new_hold', expectedItemRevision: 1 }],
      'archive_new_hold',
    );
    const before = doc(h, parent),
      after = fixEdit(h, parent, [fixUpdate(h, parent, shots.S2!)], 'no_reservation_control');
    fixRoundTrip(h, parent, before, after);
  });
  it('X11: a later music clip on an unscoped track still refuses', async () => {
    const { h, parent, shots } = await scene();
    fixMusic(h, parent, 180, 270);
    childEdit(h, shots.S2!, 'child_new', 120);
    const s = fixScope(h, parent, shots.S2!);
    s.rippleTrackIds = s.rippleTrackIds.filter((t) => t !== 'music_track');
    refuse(
      h,
      parent,
      [rippled(h, parent, shots.S2!, s)],
      'later_unscoped',
      'EDITOR_RIPPLE_SCOPE_REQUIRED',
    );
    const before = doc(h, parent),
      after = fixEdit(h, parent, [fixUpdate(h, parent, shots.S2!)], 'later_scoped');
    expect(after.clips.find((c) => c.id === 'music')!.startFrame).toBe('210');
    fixRoundTrip(h, parent, before, after);
  });
  it.each(['track', 'clip', 'linked'] as const)(
    'X12: own %s constraint retains whole database',
    async (kind) => {
      const { h, shots } = await fixture(),
        d = doc(h, shots.S1!);
      if (kind === 'track') d.tracks[0]!.locked = true;
      if (kind === 'clip') d.clips[0]!.locked = true;
      const child = fixShot(h, 'constraint', d),
        parent = createParent(h, 'constraint_parent');
      fixEdit(h, parent, [insertion(h, parent, child, 0)], 'constraint_insert');
      const s = fixScope(h, parent, child);
      if (kind === 'linked') s.linkedClipIds.pop();
      refuse(
        h,
        parent,
        [rippled(h, parent, child, s)],
        'constraint_update',
        kind === 'linked' ? 'EDITOR_RIPPLE_SCOPE_REQUIRED' : 'EDITOR_TRACK_LOCKED',
      );
    },
  );
  it('X13: reachable empty own group refuses; own reservation alone is a positive control', async () => {
    const { h } = await fixture(),
      child = fixShot(h, 'empty', emptyEditorDocument()),
      parent = createParent(h, 'empty_parent');
    fixEdit(h, parent, [insertion(h, parent, child, 0)], 'empty_insert');
    refuse(
      h,
      parent,
      [fixUpdate(h, parent, child)],
      'empty_update',
      'EDITOR_RIPPLE_SCOPE_REQUIRED',
    );
    const crafted = doc(h, parent),
      beforeDb = h.snapshot();
    expect(() =>
      rippleCompositionUpdate(
        crafted,
        group(h, parent, child),
        '0',
        30n,
        fixScope(h, parent, child),
      ),
    ).toThrow(expect.objectContaining({ code: 'EDITOR_RIPPLE_SCOPE_REQUIRED' }));
    expect(h.snapshot()).toEqual(beforeDb);
    edit(h, child, [{ kind: 'addMarker', marker: reserved('only', 0, 30) }], 'only_marker');
    fixEdit(h, parent, [update(h, parent, child)], 'install_marker');
    edit(
      h,
      child,
      [
        {
          kind: 'updateMarker',
          marker: { ...doc(h, child).markers[0]!, endFrame: '60', revision: 2 },
          expectedItemRevision: 1,
        },
      ],
      'grow_marker',
    );
    const before = doc(h, parent),
      after = fixEdit(h, parent, [fixUpdate(h, parent, child)], 'marker_only_update');
    expect(after.markers[0]!.endFrame).toBe('60');
    fixRoundTrip(h, parent, before, after);
  });
});

describe('composition engine boundary controls', () => {
  it('F4/F2: replacement child extent includes its trailing reservation when computing ripple delta', async () => {
    const { h, parent, shots } = await scene();
    const child = shots.S2!,
      c = doc(h, child).clips[0]!;
    edit(
      h,
      child,
      [
        {
          kind: 'trim',
          clipId: c.id,
          edge: 'out',
          sourceInPTS: '0',
          sourceOutPTS: '60',
          rippleTrackIds: [],
        },
        { kind: 'addMarker', marker: reserved('new_child_hold', 60, 120) },
      ],
      'child_extent',
    );
    const before = doc(h, parent);
    edit(h, parent, [rippled(h, parent, child)], 'reserved_extent_ripple');
    expect(group(h, parent, shots.S3!).offsetFrames).toBe('210');
    expect(doc(h, parent).markers[0]).toEqual({
      ...reserved('new_child_hold', 60, 120),
      id: doc(h, parent).markers[0]!.id,
      frame: '150',
      endFrame: '210',
    });
    trueOffsets(doc(h, parent));
    roundTrip(h, parent, before, doc(h, parent), 'child_extent');
  });
  it('F1/F3: a child marker must translate too; move and marker update in one batch keeps every offset true', async () => {
    for (const coordinated of [false, true]) {
      const { h, shots } = await fixture(),
        parent = createParent(h, coordinated ? 'coordinated' : 'partial');
      edit(
        h,
        shots.S1!,
        [{ kind: 'addMarker', marker: reserved('child_hold', 90, 120) }],
        'child_marker',
      );
      insert(h, parent, shots.S1!, 0, 'insert');
      const m = doc(h, parent).markers[0]!,
        before = doc(h, parent);
      const ops = [move(h, parent, [[shots.S1!, 120]])];
      if (coordinated)
        ops.push({
          kind: 'updateMarker',
          marker: { ...m, revision: 2, frame: '210', endFrame: '240' },
          expectedItemRevision: 1,
        });
      edit(h, parent, ops, 'move');
      childEdit(h, shots.S1!, 'new');
      if (coordinated) {
        trueOffsets(doc(h, parent));
        edit(h, parent, [update(h, parent, shots.S1!)], 'update');
        expect(group(h, parent, shots.S1!).offsetFrames).toBe('120');
        expect(doc(h, parent).markers[0]!.frame).toBe('210');
      } else {
        expect(doc(h, parent).markers).toEqual(before.markers);
        expect(group(h, parent, shots.S1!).offsetFrames).toBe('0');
        refuse(h, parent, [update(h, parent, shots.S1!)], 'update', 'EDITOR_COMPOSITION_CONFLICT', [
          m.id,
        ]);
      }
    }
  });
  it('F1: translating then locally changing fit still conflicts with exactly the edited id', async () => {
    const { h, parent, shots } = await scene();
    reorder(h, parent, shots);
    const c = groupClips(doc(h, parent), group(h, parent, shots.S1!))[0]!;
    edit(
      h,
      parent,
      [{ kind: 'setFit', clipId: c.id, fit: { ...c.fit, background: '#999999' } }],
      'local',
    );
    childEdit(h, shots.S1!, 'new');
    refuse(h, parent, [update(h, parent, shots.S1!)], 'update', 'EDITOR_COMPOSITION_CONFLICT', [
      c.id,
    ]);
  });
  it('F2: Film explicit Scene update ripples later Scene and nested offsets, without advancing its pin', async () => {
    const { h, shots } = await fixture(),
      a = createParent(h, 'A');
    insert(h, a, shots.S1!, 0, 'A_shot');
    await h.importScript('append');
    const b = createParent(h, 'B', 'scene', 2),
      film = createParent(h, 'film', 'film');
    insert(h, b, shots.S4!, 0, 'B_shot');
    insert(h, film, a, 0, 'A');
    insert(h, film, b, 90, 'B');
    const oldB = compositionPin(group(h, film, b)),
      frozen = doc(h, film);
    childEdit(h, shots.S1!, 'new', 120);
    edit(h, a, [rippled(h, a, shots.S1!)], 'scene_ripple');
    expect(doc(h, film)).toEqual(frozen);
    edit(h, film, [rippled(h, film, a)], 'film_ripple');
    expect(group(h, film, b).offsetFrames).toBe('120');
    expect(compositionPin(group(h, film, b))).toEqual(oldB);
    trueOffsets(doc(h, film));
    roundTrip(h, film, frozen, doc(h, film), 'film_ripple');
  });
  it('F4: insert before archiving a reservation is refused; archive first is atomic', async () => {
    const { h, parent, shots } = await gapReservation();
    refuse(
      h,
      parent,
      [
        insertion(h, parent, shots.S3!, 180),
        { kind: 'archiveMarker', markerId: 'hold', expectedItemRevision: 1 },
      ],
      'wrong_order',
      'EDITOR_OVERLAP',
    );
    edit(
      h,
      parent,
      [
        { kind: 'archiveMarker', markerId: 'hold', expectedItemRevision: 1 },
        insertion(h, parent, shots.S3!, 180),
      ],
      'right_order',
    );
  });
  it('F4: an archived trailing reservation no longer contributes extent and remains valid', async () => {
    const { h, parent } = await scene();
    edit(h, parent, [{ kind: 'addMarker', marker: reserved('hold', 270, 360) }], 'hold');
    edit(
      h,
      parent,
      [{ kind: 'archiveMarker', markerId: 'hold', expectedItemRevision: 1 }],
      'archive',
    );
    expect(validateTimelineDocument(doc(h, parent))).toEqual(doc(h, parent));
    const spec = await builder(h);
    expect(spec(parent).spec.renderRange.endFrame).toBe('270');
  });
  it('A18: render checks active reserved ranges in the immutable pinned child even if root marker is archived', async () => {
    const { h, parent } = await scene();
    edit(h, parent, [{ kind: 'addMarker', marker: reserved('hold', 270, 360) }], 'hold');
    const film = createParent(h, 'film', 'film');
    insert(h, film, parent, 0, 'insert');
    edit(
      h,
      film,
      [{ kind: 'archiveMarker', markerId: doc(h, film).markers[0]!.id, expectedItemRevision: 1 }],
      'archive_flattened',
    );
    const spec = await builder(h);
    let caught: unknown;
    try {
      spec(film);
    } catch (e) {
      caught = e;
    }
    expect((caught as EditorError).code).toBe('EDITOR_DRAFT_INCOMPLETE');
    expect((caught as EditorError).affectedIds).toEqual(['hold']);
  });
  it('A16: locked later track and incomplete deletion linked set retain the whole database', async () => {
    for (const locked of [false, true]) {
      const { h, parent, shots } = await gapReservation();
      const op = removal(h, parent, shots.S2!, ['hold']) as Extract<
        EditorOperation,
        { kind: 'rippleDelete' }
      >;
      if (locked) {
        const t = doc(h, parent).tracks.find(
          (t) => t.id === groupClips(doc(h, parent), group(h, parent, shots.S4!))[0]!.trackId,
        )!;
        edit(
          h,
          parent,
          [
            {
              kind: 'setTrackState',
              trackId: t.id,
              locked: true,
              enabled: t.enabled,
              gainDb: t.gainDb,
              muted: t.muted,
              fades: t.fades,
              opacityFades: t.opacityFades,
              audioRole: t.audioRole,
            },
          ],
          'lock',
        );
      } else op.linkedClipIds.pop();
      refuse(
        h,
        parent,
        [op],
        'remove',
        locked ? 'EDITOR_TRACK_LOCKED' : 'EDITOR_RIPPLE_SCOPE_REQUIRED',
      );
    }
  });
});
