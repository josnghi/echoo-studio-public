import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { afterEach, describe, expect, it } from 'vitest';
import type {
  EditorCommandResult,
  EditorOperation,
  EditorRootCommand,
  TimelineDocumentV1,
} from '../../packages/contracts/src/studio-editor';
import {
  type StudioEditorRepository,
  editorCanonical,
} from '../../packages/persistence/src/studio-editor';
import { editorDuration } from '../../packages/domain/src/editor-commands';
import {
  commandFixture,
  coreDocument,
  editorNow,
  insertOperation,
  setupOperations,
  seedEditorTake,
  type CommandFixture,
} from '../helpers/editor-commands';
import { editorFixtureDigest as digest, emptyEditorDocument } from '../helpers/editor';
import { ECHOO_PLAN_V1_TEMPLATE } from '../../packages/contracts/src/index';
import { temporaryStudio, rawLoopbackRequest } from '../helpers/studio';

describe('M07 slice 1a-ii commands', () => {
  const cleanup: Array<() => void> = [];
  afterEach(() => {
    for (const close of cleanup.splice(0).reverse()) close();
  });
  async function fixture(options: Parameters<typeof commandFixture>[0] = {}) {
    const h = await commandFixture(options);
    cleanup.push(() => h.close());
    // Mutation implementations are temporary source copies, loaded only by this test fixture.
    const mutation = process.env.ECHOO_EDITOR_COMMAND_MUTATION_MODULE;
    if (mutation) {
      const module = (await import(mutation)) as {
        StudioEditorRepository: typeof StudioEditorRepository;
      };
      const host = h.store as unknown as {
        db: CommandFixture['db'];
        transaction: <T>(fn: () => T) => T;
        now: () => string;
      };
      h.store.editorCommand = (input, corr) =>
        new module.StudioEditorRepository(
          host.db,
          h.store,
          (fn) => host.transaction(fn),
          () => host.now(),
        ).command(input, corr);
    }
    return h;
  }
  const document = (h: CommandFixture) => h.head().data.document as TimelineDocumentV1;
  function assertCommit(
    h: CommandFixture,
    result: EditorCommandResult,
    expected: TimelineDocumentV1,
    parent: string | null,
    history = true,
  ) {
    expect(document(h)).toEqual(expected);
    expect(h.head().revision).toBe(result.revision);
    expect(h.head().data.history_cursor_id).toBe(result.historyCursorId);
    expect(h.head().data.lastReceipt).toEqual({
      command_id: result.commandId,
      response_json: editorCanonical(result),
    });
    expect(
      h.db
        .prepare(
          'SELECT response_json,receipt_kind,before_revision,result_revision FROM studio_edit_receipts WHERE command_id=?',
        )
        .get(result.commandId),
    ).toEqual({
      response_json: editorCanonical(result),
      receipt_kind: 'edit',
      before_revision: result.revision - 1,
      result_revision: result.revision,
    });
    expect(
      h.db
        .prepare(
          'SELECT clip_id,segment_id,segment_revision,source_id,source_kind,asset_digest FROM studio_timeline_revision_sources WHERE timeline_id=? AND timeline_revision=? ORDER BY clip_id',
        )
        .all('timeline', result.revision),
    ).toEqual(
      [...expected.clips]
        .sort((a, b) => a.id.localeCompare(b.id))
        .map((c) => ({
          clip_id: c.id,
          segment_id: c.segmentId,
          segment_revision: c.segmentRevision,
          source_id: c.segmentId.replace('segment_', 'source_'),
          source_kind: 'imported_media',
          asset_digest: digest,
        })),
    );
    const node = h.db
      .prepare(
        'SELECT parent_id,before_revision,after_revision FROM studio_edit_history WHERE command_id=?',
      )
      .get(result.commandId);
    expect(node).toEqual(
      history
        ? {
            parent_id: parent,
            before_revision: result.revision - 1,
            after_revision: result.revision,
          }
        : undefined,
    );
    expect(
      h.db.prepare('SELECT count(*) n FROM audit_events WHERE subject_id=?').get('timeline')!.n,
    ).toBeGreaterThan(0);
  }
  function noWrite(h: CommandFixture, fn: () => unknown, code: string) {
    const before = h.snapshot();
    expect(fn).toThrowError(code);
    expect(h.snapshot()).toEqual(before);
  }
  async function noWriteAsync(h: CommandFixture, fn: () => Promise<unknown>, code: string) {
    const before = h.snapshot();
    await expect(fn()).rejects.toMatchObject({ code });
    expect(h.snapshot()).toEqual(before);
  }
  function edit(h: CommandFixture, ops: EditorOperation[], expected: TimelineDocumentV1) {
    const parent = h.head().data.history_cursor_id as string | null;
    const result = h.command(ops);
    assertCommit(h, result, expected, parent);
    return result;
  }
  function assertCursorAncestry(h: CommandFixture) {
    const ancestors = h.db
      .prepare(
        `WITH RECURSIVE ancestry(id,parent_id) AS (
      SELECT id,parent_id FROM studio_edit_history WHERE rowid=(SELECT max(rowid) FROM studio_edit_history WHERE timeline_id='timeline')
      UNION ALL SELECT n.id,n.parent_id FROM studio_edit_history n JOIN ancestry a ON n.id=a.parent_id
    ) SELECT id FROM ancestry`,
      )
      .all()
      .map((row) => row.id);
    const cursor = h.head().data.history_cursor_id;
    expect(cursor === null || ancestors.includes(cursor as string)).toBe(true);
  }

  it('adds tracks, inserts selected streams, locks/enables and completely reorders tracks', async () => {
    const h = await fixture(),
      d = coreDocument(1),
      expected = emptyEditorDocument();
    expected.tracks.push(d.tracks[0]!);
    edit(h, [{ kind: 'addTrack', track: d.tracks[0]! }], structuredClone(expected));
    expected.clips.push(d.clips[0]!);
    edit(h, [insertOperation(d.clips[0]!)], structuredClone(expected));
    expected.tracks.push(d.tracks[1]!);
    edit(h, [{ kind: 'addTrack', track: d.tracks[1]! }], structuredClone(expected));
    expected.tracks[0]!.enabled = false;
    expected.tracks[0]!.locked = true;
    expected.tracks[0]!.revision++;
    edit(
      h,
      [
        {
          kind: 'setTrackState',
          gainDb: 0,
          muted: false,
          fades: { in: null, out: null },
          opacityFades: { in: null, out: null },
          audioRole: 'source',
          trackId: 'track_0',
          locked: true,
          enabled: false,
        },
      ],
      structuredClone(expected),
    );
    noWrite(
      h,
      () => h.command([{ kind: 'reorderTracks', trackIds: ['track_1', 'track_0'] }]),
      'EDITOR_TRACK_LOCKED',
    );
    expected.tracks[0]!.locked = false;
    expected.tracks[0]!.revision++;
    edit(
      h,
      [
        {
          kind: 'setTrackState',
          gainDb: 0,
          muted: false,
          fades: { in: null, out: null },
          opacityFades: { in: null, out: null },
          audioRole: 'source',
          trackId: 'track_0',
          locked: false,
          enabled: false,
        },
      ],
      structuredClone(expected),
    );
    expected.tracks[0]!.order = 1;
    expected.tracks[0]!.revision++;
    expected.tracks[1]!.order = 0;
    expected.tracks[1]!.revision++;
    edit(h, [{ kind: 'reorderTracks', trackIds: ['track_1', 'track_0'] }], expected);
    noWrite(
      h,
      () => h.command([{ kind: 'reorderTracks', trackIds: ['track_0'] }]),
      'EDITOR_ORDER_INVALID',
    );
  });
  it('inserts with an explicit ripple set and overwrites only reviewed overlapping clips', async () => {
    const h = await fixture(),
      d = coreDocument(5);
    h.command(setupOperations(d));
    const expected = structuredClone(d),
      clip = { ...d.clips[0]!, id: 'inserted' };
    for (const c of expected.clips.filter((c) => c.trackId === 'track_0')) {
      c.startFrame = String(BigInt(c.startFrame) + 90n);
      c.revision++;
    }
    expected.clips.push(clip);
    edit(
      h,
      [{ kind: 'insert', clip, mode: 'insert', rippleTrackIds: ['track_0'], overwriteClipIds: [] }],
      expected,
    );
    const overwrite = { ...clip, id: 'overwritten' };
    noWrite(h, () => h.command([insertOperation(overwrite)]), 'EDITOR_OVERLAP');
    const after = structuredClone(expected);
    after.clips = after.clips.filter((c) => c.id !== 'inserted');
    after.clips.push(overwrite);
    edit(
      h,
      [
        {
          kind: 'insert',
          clip: overwrite,
          mode: 'overwrite',
          rippleTrackIds: [],
          overwriteClipIds: ['inserted'],
        },
      ],
      after,
    );
  });
  it('overwrites a linked group only when every removed clip was explicitly reviewed', async () => {
    const h = await fixture(),
      d = coreDocument(3);
    d.clips[0]!.linkedGroupId = 'av';
    d.clips[2]!.linkedGroupId = 'av';
    d.linkedGroups = [{ id: 'av', clipIds: ['clip_0', 'clip_2'] }];
    h.command(setupOperations(d));
    const replacement = { ...d.clips[0]!, id: 'reviewed', linkedGroupId: null };
    noWrite(
      h,
      () =>
        h.command([
          {
            kind: 'insert',
            clip: replacement,
            mode: 'overwrite',
            rippleTrackIds: [],
            overwriteClipIds: ['clip_0'],
          },
        ]),
      'EDITOR_RIPPLE_SCOPE_REQUIRED',
    );
    const expected = structuredClone(d);
    expected.clips = expected.clips.filter((c) => c.id === 'clip_1');
    expected.clips.push(replacement);
    expected.linkedGroups = [];
    edit(
      h,
      [
        {
          kind: 'insert',
          clip: replacement,
          mode: 'overwrite',
          rippleTrackIds: [],
          overwriteClipIds: ['clip_0', 'clip_2'],
        },
      ],
      expected,
    );
  });
  it('splits linked video/audio at one destination boundary into two linked child pairs', async () => {
    const h = await fixture(),
      d = coreDocument(3);
    d.clips = d.clips.filter((c) => c.id !== 'clip_1');
    for (const c of d.clips) c.linkedGroupId = 'av';
    d.linkedGroups = [{ id: 'av', clipIds: ['clip_0', 'clip_2'] }];
    h.command(setupOperations(d));
    const parent = h.head().data.history_cursor_id as string,
      result = h.command([{ kind: 'split', clipId: 'clip_0', frame: '45' }]);
    expect(result.allocated).toHaveLength(2);
    const actual = document(h),
      expected = structuredClone(d);
    expected.clips = [];
    for (const allocation of result.allocated) {
      const original = d.clips.find((c) => c.id === allocation.splitFromClipId)!;
      const boundary = original.lanes.includes('video') ? '45' : '72000';
      for (const side of [0, 1] as const) {
        const id = allocation.clipIds[side];
        expected.clips.push({
          ...original,
          id,
          revision: 1,
          splitFromClipId: original.id,
          sourceInPTS: side ? boundary : original.sourceInPTS,
          sourceOutPTS: side ? original.sourceOutPTS : boundary,
          startFrame: side ? '45' : '0',
          durationFrames: '45',
          linkedGroupId: actual.clips.find((c) => c.id === id)!.linkedGroupId,
        });
      }
    }
    expected.linkedGroups = [0, 1].map((side) => ({
      id: expected.clips[side]!.linkedGroupId!,
      clipIds: result.allocated.map((a) => a.clipIds[side]!),
    }));
    expect(new Set(expected.linkedGroups.map((g) => g.id)).size).toBe(2);
    assertCommit(h, result, expected, parent);
  });
  it('trims both edges, splits into two pinned children with lineage, and refuses edges', async () => {
    const h = await fixture(),
      d = coreDocument(1);
    h.command(setupOperations(d));
    const expected = structuredClone(d);
    Object.assign(expected.clips[0]!, {
      sourceInPTS: '15',
      startFrame: '15',
      durationFrames: '75',
      revision: 2,
    });
    edit(
      h,
      [
        {
          kind: 'trim',
          clipId: 'clip_0',
          edge: 'in',
          sourceInPTS: '15',
          sourceOutPTS: '90',
          rippleTrackIds: [],
        },
      ],
      structuredClone(expected),
    );
    Object.assign(expected.clips[0]!, { sourceOutPTS: '75', durationFrames: '60', revision: 3 });
    edit(
      h,
      [
        {
          kind: 'trim',
          clipId: 'clip_0',
          edge: 'out',
          sourceInPTS: '15',
          sourceOutPTS: '75',
          rippleTrackIds: [],
        },
      ],
      structuredClone(expected),
    );
    for (const frame of ['15', '75'])
      noWrite(
        h,
        () => h.command([{ kind: 'split', clipId: 'clip_0', frame }]),
        'EDITOR_SPLIT_AT_EDGE',
      );
    const parent = h.head().data.history_cursor_id as string,
      result = h.command([{ kind: 'split', clipId: 'clip_0', frame: '45' }]);
    expect(result.allocated).toHaveLength(1);
    const [left, right] = result.allocated[0]!.clipIds;
    expect(left).not.toBe(right);
    expected.clips = [
      {
        ...expected.clips[0]!,
        id: left,
        revision: 1,
        sourceOutPTS: '45',
        durationFrames: '30',
        splitFromClipId: 'clip_0',
      },
      {
        ...expected.clips[0]!,
        id: right,
        revision: 1,
        sourceInPTS: '45',
        startFrame: '45',
        durationFrames: '30',
        splitFromClipId: 'clip_0',
      },
    ];
    assertCommit(h, result, expected, parent);
    noWrite(
      h,
      () =>
        h.store.editorCommand(
          h.envelope([{ kind: 'split', clipId: 'clip_0', frame: '45' }], result.commandId),
          'corr',
        ),
      'EDITOR_COMMAND_ID_REUSED',
    );
  });
  it('moves and deletes an explicit linked group atomically; locked linked audio blocks every touch', async () => {
    const h = await fixture(),
      d = coreDocument(3);
    d.clips[0]!.linkedGroupId = 'link';
    d.clips[2]!.linkedGroupId = 'link';
    d.linkedGroups = [{ id: 'link', clipIds: ['clip_0', 'clip_2'] }];
    h.command(setupOperations(d));
    const locked = [
      {
        kind: 'setTrackState',
        gainDb: 0,
        muted: false,
        fades: { in: null, out: null },
        opacityFades: { in: null, out: null },
        audioRole: 'source',
        trackId: 'track_2',
        locked: true,
        enabled: true,
      },
    ] as const;
    h.command([...locked]);
    const move: EditorOperation = {
      kind: 'move',
      moves: [
        { clipId: 'clip_0', trackId: 'track_0', startFrame: '90' },
        { clipId: 'clip_2', trackId: 'track_2', startFrame: '90' },
      ],
      linkedClipIds: ['clip_0', 'clip_2'],
      rippleTrackIds: [],
      rippleFromFrame: '0',
      rippleDeltaFrames: '0',
    };
    for (const op of [
      move,
      {
        kind: 'trim',
        clipId: 'clip_0',
        edge: 'out',
        sourceInPTS: '0',
        sourceOutPTS: '60',
        rippleTrackIds: [],
      },
      { kind: 'delete', clipIds: ['clip_0'], linkedClipIds: ['clip_0', 'clip_2'] },
    ] as EditorOperation[])
      noWrite(h, () => h.command([op]), 'EDITOR_TRACK_LOCKED');
    h.command([
      {
        kind: 'setTrackState',
        gainDb: 0,
        muted: false,
        fades: { in: null, out: null },
        opacityFades: { in: null, out: null },
        audioRole: 'source',
        trackId: 'track_2',
        locked: false,
        enabled: true,
      },
    ]);
    const expected = document(h);
    for (const c of expected.clips.filter((c) => c.id !== 'clip_1')) {
      c.startFrame = '90';
      c.revision++;
    }
    edit(h, [move], structuredClone(expected));
    for (const c of expected.clips.filter((c) => c.id !== 'clip_1')) {
      c.sourceOutPTS = c.id === 'clip_0' ? '60' : '96000';
      c.durationFrames = '60';
      c.revision++;
    }
    edit(
      h,
      [
        {
          kind: 'trim',
          clipId: 'clip_0',
          edge: 'out',
          sourceInPTS: '0',
          sourceOutPTS: '60',
          rippleTrackIds: [],
        },
      ],
      structuredClone(expected),
    );
    expected.clips = expected.clips.filter((c) => c.id === 'clip_1');
    expected.linkedGroups = [];
    edit(
      h,
      [{ kind: 'delete', clipIds: ['clip_0'], linkedClipIds: ['clip_0', 'clip_2'] }],
      expected,
    );
  });
  it('ripple-deletes one common interval across tracks and leaves unselected tracks unchanged', async () => {
    const h = await fixture(),
      d = coreDocument(8);
    h.command(setupOperations(d));
    const expected = structuredClone(d);
    expected.clips = expected.clips.filter((c) => !['clip_0', 'clip_2'].includes(c.id));
    for (const c of expected.clips.filter((c) => ['track_0', 'track_2'].includes(c.trackId))) {
      c.startFrame = '0';
      c.revision++;
    }
    edit(
      h,
      [
        {
          kind: 'rippleDelete',
          clipIds: ['clip_0', 'clip_2'],
          linkedClipIds: ['clip_0', 'clip_2'],
          trackIds: ['track_0', 'track_2'],
          startFrame: '0',
          endFrame: '90',
        },
      ],
      expected,
    );
    noWrite(
      h,
      () =>
        h.command([
          {
            kind: 'rippleDelete',
            clipIds: ['clip_4'],
            linkedClipIds: ['clip_4'],
            trackIds: ['track_0', 'track_2'],
            startFrame: '0',
            endFrame: '90',
          },
        ]),
      'EDITOR_RIPPLE_SCOPE_REQUIRED',
    );
  });
  it('archives a track only with its complete contained-clip removal set, retaining old snapshots', async () => {
    const h = await fixture(),
      d = coreDocument(1);
    h.command(setupOperations(d));
    noWrite(
      h,
      () => h.command([{ kind: 'archiveTrack', trackId: 'track_0', removeClipIds: [] }]),
      'EDITOR_TRACK_NOT_EMPTY',
    );
    const expected = structuredClone(d);
    expected.clips = [];
    expected.tracks[0]!.archived = true;
    expected.tracks[0]!.revision++;
    edit(h, [{ kind: 'archiveTrack', trackId: 'track_0', removeClipIds: ['clip_0'] }], expected);
    expect(
      h.store.editorRead({ kind: 'timeline', id: 'timeline', revision: 2 })!.data.document,
    ).toEqual(d);
  });
  it('accepts exact delete intervals, refuses unsplit boundaries, and trims with ripple atomically', async () => {
    const h = await fixture(),
      d = coreDocument(5);
    h.command(setupOperations(d));
    noWrite(
      h,
      () =>
        h.command([
          {
            kind: 'delete',
            linkedClipIds: ['clip_0'],
            interval: { trackIds: ['track_0'], startFrame: '15', endFrame: '90' },
          },
        ]),
      'EDITOR_RIPPLE_SCOPE_REQUIRED',
    );
    const expected = structuredClone(d);
    Object.assign(expected.clips[0]!, { sourceInPTS: '15', durationFrames: '75', revision: 2 });
    Object.assign(expected.clips[4]!, { startFrame: '75', revision: 2 });
    edit(
      h,
      [
        {
          kind: 'trim',
          clipId: 'clip_0',
          edge: 'in',
          sourceInPTS: '15',
          sourceOutPTS: '90',
          rippleTrackIds: ['track_0'],
        },
      ],
      structuredClone(expected),
    );
    expected.clips = expected.clips.filter((c) => c.id !== 'clip_0');
    edit(
      h,
      [
        {
          kind: 'delete',
          linkedClipIds: ['clip_0'],
          interval: { trackIds: ['track_0'], startFrame: '0', endFrame: '75' },
        },
      ],
      expected,
    );
  });
  it('undo/redo follows the newest branch through NULL; restoreRevision is a new edit', async () => {
    const h = await fixture(),
      base = coreDocument();
    const a = h.command(setupOperations(base));
    const bdoc = structuredClone(base);
    bdoc.tracks[0]!.enabled = false;
    bdoc.tracks[0]!.revision++;
    const b = edit(
      h,
      [
        {
          kind: 'setTrackState',
          gainDb: 0,
          muted: false,
          fades: { in: null, out: null },
          opacityFades: { in: null, out: null },
          audioRole: 'source',
          trackId: 'track_0',
          locked: false,
          enabled: false,
        },
      ],
      bdoc,
    );
    const trace: Array<[number, string | null]> = [];
    assertCursorAncestry(h);
    const traverse = (
      kind: 'undo' | 'redo',
      expected: TimelineDocumentV1,
      cursor: string | null,
    ) => {
      const result = h.command([{ kind }]);
      assertCommit(h, result, expected, null, false);
      expect(result.historyCursorId).toBe(cursor);
      assertCursorAncestry(h);
      trace.push([result.revision, cursor]);
      return result;
    };
    traverse('undo', base, a.historyCursorId);
    traverse('undo', emptyEditorDocument(), null);
    traverse('redo', base, a.historyCursorId);
    const cdoc = structuredClone(base);
    cdoc.tracks[1]!.enabled = false;
    cdoc.tracks[1]!.revision++;
    const c = edit(
      h,
      [
        {
          kind: 'setTrackState',
          gainDb: 0,
          muted: false,
          fades: { in: null, out: null },
          opacityFades: { in: null, out: null },
          audioRole: 'source',
          trackId: 'track_1',
          locked: false,
          enabled: false,
        },
      ],
      cdoc,
    );
    assertCursorAncestry(h);
    noWrite(h, () => h.command([{ kind: 'redo' }]), 'EDITOR_HISTORY_CONFLICT');
    expect(
      h.store.editorRead({ kind: 'timeline', id: 'timeline', revision: b.revision })!.data.document,
    ).toEqual(bdoc);
    const branches = h.db
      .prepare('SELECT command_id,branch_id FROM studio_edit_history ORDER BY rowid')
      .all();
    expect(branches[2]!.branch_id).not.toBe(branches[1]!.branch_id);
    traverse('undo', base, a.historyCursorId);
    traverse('redo', cdoc, c.historyCursorId);
    traverse('undo', base, a.historyCursorId);
    traverse('undo', emptyEditorDocument(), null);
    traverse('redo', base, a.historyCursorId);
    traverse('redo', cdoc, c.historyCursorId);
    const restored = edit(h, [{ kind: 'restoreRevision', revision: b.revision }], bdoc);
    expect(restored.revision).toBe(14);
    assertCursorAncestry(h);
    expect(trace.map(([rev]) => rev)).toEqual([4, 5, 6, 8, 9, 10, 11, 12, 13]);
    console.info(
      'M07_BRANCH_TRACE',
      JSON.stringify({ A: a, B: b, C: c, traversal: trace, restored }),
    );
  });
  it('checks stale CAS and cursor, receipt-first replay, batch rollback and all document restrictions', async () => {
    const h = await fixture(),
      d = coreDocument(1),
      envelope = h.envelope(setupOperations(d), 'initial');
    const result = h.store.editorCommand(envelope, 'corr');
    assertCommit(h, result, d, null);
    const before = h.snapshot();
    expect(h.store.editorCommand(envelope, 'other')).toEqual(result);
    expect(h.snapshot()).toEqual(before);
    noWrite(
      h,
      () =>
        h.store.editorCommand(
          {
            ...envelope,
            commandId: 'stale',
            expectedHistoryCursorId: result.historyCursorId,
            operations: [
              {
                kind: 'setTrackState',
                gainDb: 0,
                muted: false,
                fades: { in: null, out: null },
                opacityFades: { in: null, out: null },
                audioRole: 'source',
                trackId: 'track_0',
                enabled: false,
                locked: false,
              },
            ],
          },
          'corr',
        ),
      'EDITOR_REVISION_CONFLICT',
    );
    noWrite(
      h,
      () =>
        h.store.editorCommand(
          { ...h.envelope([]), operations: [{ kind: 'undo' }], expectedHistoryCursorId: null },
          'corr',
        ),
      'EDITOR_HISTORY_CONFLICT',
    );
    noWrite(
      h,
      () => h.store.editorCommand({ ...envelope, actorKind: 'person' }, 'corr'),
      'EDITOR_COMMAND_ID_REUSED',
    );
    noWrite(
      h,
      () =>
        h.command([
          {
            kind: 'setTrackState',
            gainDb: 0,
            muted: false,
            fades: { in: null, out: null },
            opacityFades: { in: null, out: null },
            audioRole: 'source',
            trackId: 'track_0',
            locked: false,
            enabled: false,
          },
          { kind: 'delete', clipIds: ['absent'], linkedClipIds: ['absent'] },
        ]),
      'EDITOR_NOT_FOUND',
    );
    noWrite(
      h,
      () =>
        h.store.editorCommand(
          { ...h.envelope([]), operations: Array.from({ length: 65 }, () => ({ kind: 'undo' })) },
          'corr',
        ),
      'EDITOR_DOCUMENT_LIMIT',
    );
    for (const field of [
      { gainDb: 1 },
      { muted: true },
      { audioRole: 'music' },
      { speed: { num: 2, den: 1 } },
      { fades: { in: { length: '1', unit: 'frames', curve: 'linear' }, out: null } },
    ])
      noWrite(
        h,
        () =>
          h.command([
            insertOperation({ ...d.clips[0]!, id: 'bad', startFrame: '90', ...field } as never),
          ]),
        'speed' in field ? 'EDITOR_FEATURE_UNSUPPORTED' : 'EDITOR_NO_AUDIO',
      );
    for (const kind of ['setTransition', 'promoteDraft', 'importMedia'])
      noWrite(
        h,
        () =>
          h.store.editorCommand(
            {
              ...h.envelope([]),
              operations: [
                kind === 'setTransition' ? { kind, transition: { kind: 'video' } } : { kind },
              ],
            },
            'corr',
          ),
        'EDITOR_FEATURE_UNSUPPORTED',
      );
    noWrite(
      h,
      () =>
        h.command([
          insertOperation({
            ...d.clips[0]!,
            id: 'range',
            startFrame: '90',
            sourceOutPTS: '301',
            durationFrames: '301',
          }),
        ]),
      'EDITOR_RANGE_INVALID',
    );
    noWrite(
      h,
      () =>
        h.command([
          insertOperation({ ...d.clips[0]!, id: 'stream', startFrame: '90', streams: [1] }),
        ]),
      'EDITOR_RANGE_INVALID',
    );
    noWrite(
      h,
      () =>
        h.command([
          insertOperation({
            ...d.clips[0]!,
            id: 'duration',
            startFrame: '90',
            durationFrames: '89',
          }),
        ]),
      'EDITOR_RANGE_INVALID',
    );
    noWrite(
      h,
      () =>
        h.command([
          insertOperation({
            ...d.clips[0]!,
            id: 'lanes',
            startFrame: '90',
            lanes: ['audio'],
            trackId: 'track_2',
          }),
        ]),
      'EDITOR_DOCUMENT_INVALID',
    );
    noWrite(
      h,
      () =>
        h.root({ kind: 'archiveSegment', segmentId: 'segment_video', expectedSegmentRevision: 1 }),
      'EDITOR_SOURCE_PINNED',
    );
  });
  it('revises and archives/restores segments with immutable old pins and mixed-timebase bounds validation', async () => {
    const h = await fixture(),
      d = coreDocument(1);
    h.command(setupOperations(d));
    const oldPins = h.db.prepare('SELECT * FROM studio_timeline_revision_sources').all();
    const revisions = [];
    for (const input of [
      {
        kind: 'reviseSegment',
        segmentId: 'segment_video',
        expectedSegmentRevision: 1,
        sourceId: 'source_video',
        probeProfileDigest: digest,
        sha256: digest,
        inPTS: '15',
        outPTS: '150',
        timebase: { num: 1, den: 30 },
        streams: [0],
      },
      { kind: 'archiveSegment', segmentId: 'segment_video', expectedSegmentRevision: 2 },
      { kind: 'restoreSegment', segmentId: 'segment_video', expectedSegmentRevision: 3 },
    ] as const) {
      if (input.kind === 'archiveSegment') {
        noWrite(h, () => h.root(input), 'EDITOR_SOURCE_PINNED');
        h.command([{ kind: 'delete', clipIds: ['clip_0'], linkedClipIds: ['clip_0'] }]);
      }
      const result = h.root(input);
      revisions.push(result.revision);
      expect(h.store.editorRead({ kind: 'segment', id: 'segment_video' })!.revision).toBe(
        result.revision,
      );
      expect(
        h.db
          .prepare(
            'SELECT receipt_kind,timeline_id,before_revision,result_revision FROM studio_edit_receipts WHERE command_id=?',
          )
          .get(result.commandId),
      ).toEqual({
        receipt_kind: 'root',
        timeline_id: null,
        before_revision: result.revision - 1,
        result_revision: result.revision,
      });
    }
    expect(revisions).toEqual([2, 3, 4]);
    expect(h.db.prepare('SELECT * FROM studio_timeline_revision_sources').all()).toEqual(oldPins);
    expect(
      h.store.editorRead({ kind: 'timeline', id: 'timeline', revision: 2 })!.data.document,
    ).toEqual(d);
    expect(
      h.store.editorRead({ kind: 'segment', id: 'segment_video', revision: 1 })!.data.snapshot,
    ).toMatchObject({ in_pts: '0', out_pts: '300' });
    const bad = {
      schemaVersion: 1,
      commandId: 'mixed_bad',
      actorKind: 'fixture',
      kind: 'reviseSegment',
      segmentId: 'segment_audio',
      expectedSegmentRevision: 1,
      sourceId: 'source_audio',
      probeProfileDigest: digest,
      sha256: digest,
      inPTS: '0',
      outPTS: '11',
      timebase: { num: 1, den: 1 },
      streams: [0],
    } as const;
    noWrite(
      h,
      () => h.store.editorRootCommand(bad as unknown as EditorRootCommand, 'corr'),
      'EDITOR_RANGE_INVALID',
    );
    expect(
      h.store.editorRootCommand(
        { ...bad, commandId: 'mixed_good', outPTS: '8' } as unknown as EditorRootCommand,
        'corr',
      ).revision,
    ).toBe(2);
  });
  it('archives/restores assemblies by appending timeline revisions and preserves every old snapshot', async () => {
    const h = await fixture(),
      d = coreDocument(1);
    h.command(setupOperations(d));
    const originalAssembly = h.store.editorRead({ kind: 'assembly', id: 'assembly', revision: 1 });
    const cursor = h.head().data.history_cursor_id;
    for (const [kind, assemblyRevision, timelineRevision] of [
      ['archiveAssembly', 1, 2],
      ['restoreAssembly', 2, 3],
    ] as const) {
      const result = h.root({
        kind,
        assemblyId: 'assembly',
        expectedAssemblyRevision: assemblyRevision,
        expectedTimelineRevision: timelineRevision,
      });
      expect(result.revision).toBe(assemblyRevision + 1);
      expect(h.head().revision).toBe(timelineRevision + 1);
      expect(h.head().data.history_cursor_id).toBe(cursor);
      expect(document(h)).toEqual(d);
      expect(
        h.store.editorRead({ kind: 'receipt', id: result.commandId })!.data.response_json,
      ).toBe(editorCanonical(result));
      expect(
        h.db
          .prepare(
            'SELECT count(*) n FROM studio_timeline_revision_sources WHERE timeline_revision=?',
          )
          .get(timelineRevision + 1)!.n,
      ).toBe(1);
      if (kind === 'archiveAssembly')
        noWrite(h, () => h.command([{ kind: 'undo' }]), 'EDITOR_ARCHIVED');
    }
    for (const revision of [2, 3, 4])
      expect(
        h.store.editorRead({ kind: 'timeline', id: 'timeline', revision })!.data.document,
      ).toEqual(d);
    expect(h.store.editorRead({ kind: 'assembly', id: 'assembly', revision: 1 })).toEqual(
      originalAssembly,
    );
    expect(
      h.store.editorRead({ kind: 'assembly', id: 'assembly', revision: 2 })!.data.archived_at,
    ).toBe(editorNow);
    expect(
      h.store.editorRead({ kind: 'assembly', id: 'assembly', revision: 3 })!.data.archived_at,
    ).toBeNull();
    expect(
      h.db
        .prepare('SELECT assembly_revision FROM studio_timeline_revisions ORDER BY revision')
        .all(),
    ).toEqual([
      { assembly_revision: 1 },
      { assembly_revision: 1 },
      { assembly_revision: 2 },
      { assembly_revision: 3 },
    ]);
  });
  it.each(['edit', 'root'] as const)(
    'recovers %s receipts after before/after-COMMIT crashes and reopen',
    async (kind) => {
      let fault: 'beforeCommit' | 'afterCommit' | null = null;
      const h = await fixture({
        editorBarrierForTesting: (point) => {
          if (point === fault) throw new Error(`crash_${point}`);
        },
      });
      const input =
        kind === 'edit'
          ? h.envelope(setupOperations(coreDocument(1)), 'recover_edit')
          : ({
              schemaVersion: 1,
              commandId: 'recover_root',
              actorKind: 'fixture',
              kind: 'archiveSegment',
              segmentId: 'segment_audio',
              expectedSegmentRevision: 1,
            } as EditorRootCommand);
      const call = () =>
        kind === 'edit'
          ? h.store.editorCommand(input as never, 'corr')
          : h.store.editorRootCommand(input as never, 'corr');
      const before = h.snapshot();
      fault = 'beforeCommit';
      expect(call).toThrow('crash_beforeCommit');
      expect(h.snapshot()).toEqual(before);
      h.reopen();
      fault = 'afterCommit';
      expect(call).toThrow('crash_afterCommit');
      const committed = h.snapshot();
      h.reopen();
      fault = null;
      const receipt = JSON.parse(
        String(h.store.editorRead({ kind: 'receipt', id: input.commandId })!.data.response_json),
      );
      expect(call()).toEqual(receipt);
      expect(h.snapshot()).toEqual(committed);
    },
  );
  it('refuses undo when a pinned source is invalidated, without changing history', async () => {
    const h = await fixture(),
      d = coreDocument(1);
    h.command(setupOperations(d));
    h.command([{ kind: 'delete', clipIds: ['clip_0'], linkedClipIds: ['clip_0'] }]);
    h.run(
      "UPDATE studio_imported_assets SET revision=revision+1,archived_at=?,updated_at=? WHERE id='asset_video'",
      editorNow,
      editorNow,
    );
    noWrite(h, () => h.command([{ kind: 'undo' }]), 'EDITOR_SOURCE_UNAVAILABLE');
    h.run(
      "UPDATE studio_imported_assets SET revision=revision+1,archived_at=NULL,updated_at=? WHERE id='asset_video'",
      editorNow,
    );
    const result = h.command([{ kind: 'undo' }]);
    assertCommit(h, result, d, null, false);
  });
  it('uses exact rational quantization without duration rounding or source stretching', () => {
    const clip = coreDocument(1).clips[0]!;
    clip.sourceInPTS = '1';
    clip.sourceOutPTS = '4';
    expect(editorDuration(clip, { num: 1, den: 24 }, { num: 30, den: 1 })).toBe('3');
  });
  it('replays a lost committed response then undoes/redoes once, without external side effects', async () => {
    let fault = false;
    const h = await fixture({
      editorBarrierForTesting: (point) => {
        if (fault && point === 'afterCommit') throw new Error('lost_response');
      },
    });
    const d = coreDocument(1),
      input = h.envelope(setupOperations(d), 'lost_edit');
    const external = () =>
      Object.fromEntries(
        Object.entries(h.snapshot()).filter(
          ([name]) =>
            !name.startsWith('studio_timeline') &&
            !['studio_edit_history', 'studio_edit_receipts', 'audit_events'].includes(name),
        ),
      );
    const unchanged = external(),
      audits = h.db.prepare('SELECT * FROM audit_events').all();
    fault = true;
    expect(() => h.store.editorCommand(input, 'corr')).toThrow('lost_response');
    fault = false;
    const committed = h.snapshot(),
      receipt = h.store.editorRead({ kind: 'receipt', id: 'lost_edit' })!;
    const replay = h.store.editorCommand(input, 'corr');
    expect(replay).toEqual(JSON.parse(String(receipt.data.response_json)));
    expect(h.snapshot()).toEqual(committed);
    assertCommit(h, replay, d, null);
    expect(replay.revision).toBe(2);
    assertCursorAncestry(h);
    const undo = h.command([{ kind: 'undo' }]);
    assertCommit(h, undo, emptyEditorDocument(), null, false);
    expect([undo.revision, undo.historyCursorId]).toEqual([3, null]);
    assertCursorAncestry(h);
    const redo = h.command([{ kind: 'redo' }]);
    assertCommit(h, redo, d, null, false);
    expect([redo.revision, redo.historyCursorId]).toEqual([4, replay.historyCursorId]);
    assertCursorAncestry(h);
    expect(
      h.db
        .prepare("SELECT count(*) n FROM studio_edit_receipts WHERE command_id='lost_edit'")
        .get()!.n,
    ).toBe(1);
    expect(h.db.prepare('SELECT count(*) n FROM studio_edit_history').get()!.n).toBe(1);
    expect(
      h.db
        .prepare(
          'SELECT timeline_revision,count(*) n FROM studio_timeline_revision_sources GROUP BY timeline_revision ORDER BY timeline_revision',
        )
        .all(),
    ).toEqual([
      { timeline_revision: 2, n: 1 },
      { timeline_revision: 4, n: 1 },
    ]);
    expect(
      h.db.prepare('SELECT revision FROM studio_timeline_revisions ORDER BY revision').all(),
    ).toEqual([1, 2, 3, 4].map((revision) => ({ revision })));
    expect(external()).toEqual(unchanged);
    const newAudits = h.db
      .prepare('SELECT * FROM audit_events ORDER BY rowid')
      .all()
      .slice(audits.length);
    expect(newAudits).toHaveLength(3);
    expect(newAudits.every((row) => row.operation === 'studio_editor_command')).toBe(true);
  });
  it('refuses linked A/V ripple/move when A1 is locked or omitted from the scope, atomically', async () => {
    const h = await fixture(),
      d = coreDocument(7);
    d.clips[0]!.linkedGroupId = 'av';
    d.clips[2]!.linkedGroupId = 'av';
    d.linkedGroups = [{ id: 'av', clipIds: ['clip_0', 'clip_2'] }];
    h.command(setupOperations(d));
    const ripple: EditorOperation = {
      kind: 'rippleDelete',
      clipIds: ['clip_0'],
      linkedClipIds: ['clip_0'],
      trackIds: ['track_0'],
      startFrame: '0',
      endFrame: '90',
    };
    const move: EditorOperation = {
      kind: 'move',
      moves: [{ clipId: 'clip_0', trackId: 'track_0', startFrame: '180' }],
      linkedClipIds: ['clip_0'],
      rippleTrackIds: ['track_0'],
      rippleFromFrame: '0',
      rippleDeltaFrames: '90',
    };
    h.command([
      {
        kind: 'setTrackState',
        gainDb: 0,
        muted: false,
        fades: { in: null, out: null },
        opacityFades: { in: null, out: null },
        audioRole: 'source',
        trackId: 'track_2',
        enabled: true,
        locked: true,
      },
    ]);
    for (const op of [ripple, move]) noWrite(h, () => h.command([op]), 'EDITOR_TRACK_LOCKED');
    h.command([
      {
        kind: 'setTrackState',
        gainDb: 0,
        muted: false,
        fades: { in: null, out: null },
        opacityFades: { in: null, out: null },
        audioRole: 'source',
        trackId: 'track_2',
        enabled: true,
        locked: false,
      },
    ]);
    for (const op of [ripple, move])
      noWrite(h, () => h.command([op]), 'EDITOR_RIPPLE_SCOPE_REQUIRED');
    // Positive counterpart: both streams and both track scopes participate.
    h.command([
      {
        ...ripple,
        clipIds: ['clip_0', 'clip_2'],
        linkedClipIds: ['clip_0', 'clip_2'],
        trackIds: ['track_0', 'track_2'],
      },
    ]);
    expect(
      document(h)
        .clips.filter((c) => ['clip_4', 'clip_6'].includes(c.id))
        .map((c) => c.startFrame),
    ).toEqual(['0', '0']);
  });
  const shotFields = {
    visualDescription: 'Synthetic shot',
    durationSeconds: 8,
    camera: '',
    dialogue: '',
    voiceOver: '',
    onScreenText: '',
    storyboardPrompt: '',
    generationNotes: '',
  };
  it('chooseTake changes an absent choice under CAS, rejects another shot at app and trigger, and never changes clips', async () => {
    const h = await fixture(),
      d = coreDocument(1);
    h.command(setupOperations(d));
    const a = seedEditorTake(h, 'a'),
      b = seedEditorTake(h, 'b');
    const beforeDocument = document(h),
      pins = h.db.prepare('SELECT * FROM studio_timeline_revision_sources').all();
    const input = {
      schemaVersion: 1,
      commandId: 'choice_a',
      actorKind: 'person',
      kind: 'chooseTake',
      ownerId: 'owner',
      assetId: a,
      sha256: digest,
      expectedChoiceRevision: 0,
    } as const;
    const first = await h.app.studioEditorRootCommand(input);
    expect(first.revision).toBe(1);
    const second = await h.app.studioEditorRootCommand({
      ...input,
      commandId: 'choice_b',
      assetId: b,
      expectedChoiceRevision: 1,
    });
    expect(second.revision).toBe(2);
    const before = h.snapshot();
    expect(await h.app.studioEditorRootCommand(input)).toEqual(first);
    expect(h.snapshot()).toEqual(before);
    await noWriteAsync(
      h,
      () => h.app.studioEditorRootCommand({ ...input, commandId: 'choice_stale' }),
      'EDITOR_REVISION_CONFLICT',
    );
    const shot = await h.app.studioShotSave({
        contentId: h.content.id,
        sceneOrder: 1,
        fields: shotFields,
      }),
      wrong = seedEditorTake(h, 'wrong', shot.shotId);
    await noWriteAsync(
      h,
      () =>
        h.app.studioEditorRootCommand({
          ...input,
          commandId: 'choice_wrong',
          assetId: wrong,
          expectedChoiceRevision: 2,
        }),
      'EDITOR_TAKE_NOT_FROM_SHOT',
    );
    noWrite(
      h,
      () =>
        h.run(
          "UPDATE studio_take_choices SET asset_id=?,revision=3,updated_at=? WHERE owner_id='owner'",
          wrong,
          editorNow,
        ),
      'EDITOR_TAKE_NOT_FROM_SHOT',
    );
    expect(
      h.db
        .prepare("SELECT asset_id,revision FROM studio_take_choices WHERE owner_id='owner'")
        .get(),
    ).toEqual({ asset_id: b, revision: 2 });
    expect(document(h)).toEqual(beforeDocument);
    expect(h.db.prepare('SELECT * FROM studio_timeline_revision_sources').all()).toEqual(pins);
    expect(
      h.db
        .prepare(
          "SELECT receipt_kind,timeline_id FROM studio_edit_receipts WHERE command_id='choice_b'",
        )
        .get(),
    ).toEqual({ receipt_kind: 'root', timeline_id: null });
  });
  it('S14 archives an editor-owned non-primary shot, including empty/archived assembly ownership; no owner still deletes', async () => {
    const h = await fixture();
    const saved = await h.app.studioShotSave({
      contentId: h.content.id,
      sceneOrder: 1,
      fields: shotFields,
    });
    const shot = h.store.getStudioShot(saved.shotId!)!;
    h.store.editorCreate(
      {
        ...h.base,
        kind: 'owner',
        commandId: 'shot_owner',
        id: 'shot_owner',
        workspaceId: 'workspace',
        contentId: h.content.id,
        scope: 'shot',
        sceneOrder: 1,
        shotId: shot.shotId,
      },
      'corr',
    );
    h.store.editorCreate(
      {
        ...h.base,
        kind: 'assembly',
        commandId: 'shot_assembly',
        id: 'shot_assembly',
        ownerId: 'shot_owner',
        expectedOwnerRevision: 1,
        title: 'Empty',
      },
      'corr',
    );
    h.store.editorCreate(
      {
        ...h.base,
        kind: 'timeline',
        commandId: 'shot_timeline',
        id: 'shot_timeline',
        assemblyId: 'shot_assembly',
        expectedAssemblyRevision: 1,
        document: emptyEditorDocument(),
      },
      'corr',
    );
    h.root({
      kind: 'archiveAssembly',
      assemblyId: 'shot_assembly',
      expectedAssemblyRevision: 1,
      expectedTimelineRevision: 1,
    });
    const editorRows = Object.fromEntries(
      Object.entries(h.snapshot()).filter(
        ([name]) =>
          name.startsWith('studio_edit') ||
          name.startsWith('studio_assembl') ||
          name.startsWith('studio_timeline'),
      ),
    );
    const result = await h.app.studioShotRemove({
      contentId: h.content.id,
      sceneOrder: 1,
      shotId: shot.shotId,
      expectedRevision: shot.revision,
    });
    expect(result.outcome).toBe('archived');
    expect(h.store.getStudioShot(shot.shotId)!.archived).toBe(true);
    expect(
      Object.fromEntries(
        Object.entries(h.snapshot()).filter(([name]) => Object.hasOwn(editorRows, name)),
      ),
    ).toEqual(editorRows);
    const another = await h.app.studioShotSave({
      contentId: h.content.id,
      sceneOrder: 1,
      fields: shotFields,
    });
    expect(
      (
        await h.app.studioShotRemove({
          contentId: h.content.id,
          sceneOrder: 1,
          shotId: another.shotId,
          expectedRevision: h.store.getStudioShot(another.shotId!)!.revision,
        })
      ).outcome,
    ).toBe('deleted');
  });
  it('S14 refuses script replace and plan/content replace before any row change; append and unowned replacements work', async () => {
    const h = await fixture();
    await noWriteAsync(h, () => h.importScript('replace'), 'EDITOR_OWNER_HAS_HISTORY');
    const plan = (strategy: 'replace' | 'append', projectId = h.project.projectId) =>
      h.app.studioPlanImport({
        mode: 'commit',
        projectId,
        sourceText: ECHOO_PLAN_V1_TEMPLATE,
        strategy,
        acceptedCharacterIdsByContentKey: {},
      });
    await noWriteAsync(h, () => plan('replace'), 'EDITOR_OWNER_HAS_HISTORY');
    const refusal = await h.importScript('replace').catch((e: unknown) => e);
    expect((refusal as Error).message).toContain('Thêm vào');
    expect((await h.importScript('append')).committed).toBe(true);
    expect((await plan('append')).committed).toBe(true);
    const p = await h.app.studioWorkspacesCreate({
      name: 'No editor owner',
      description: '',
      providerLink: null,
    });
    expect((await plan('append', p.projectId)).committed).toBe(true);
    expect((await plan('replace', p.projectId)).committed).toBe(true);
    const content = (await h.app.studioContentsList(p.projectId))[0]!;
    const script = h.store.getKocScript(content.scriptId)!;
    expect(
      (
        await h.app.studioScriptImport({
          mode: 'commit',
          contentId: content.id,
          strategy: 'replace',
          expectedScriptRevision: script.revision,
          acceptedCharacterIdsBySceneOrder: {},
          sourceText: JSON.stringify({
            schema_version: 'echoo-script-v1',
            content: { title: 'Unowned replace', summary: '', media_type: 'video' },
            scenes: [{ order: 1, duration_sec: 8, visual_description: 'No owner' }],
          }),
        })
      ).committed,
    ).toBe(true);
  });
  it('exposes both commands through guarded loopback and refuses deferred root features', async () => {
    const holder = await temporaryStudio();
    try {
      const session = await rawLoopbackRequest(holder.server, { path: '/__echoo/ui/session' });
      const cookie = session.headers['set-cookie']![0]!.split(';', 1)[0]!;
      const headers = {
        Cookie: cookie,
        Origin: `http://127.0.0.1:${holder.server.port}`,
        'X-Echoo-CSRF': (JSON.parse(session.body) as { csrfToken: string }).csrfToken,
      };
      const request = (op: string, input: unknown, auth: Record<string, string> = headers) =>
        rawLoopbackRequest(holder.server, {
          path: `/__echoo/api/v1/${op}`,
          method: 'POST',
          headers: auth,
          body: JSON.stringify({ contractVersion: 1, requestId: 'editor_http', input }),
        });
      const call = async (op: string, input: unknown) => {
        const response = await request(op, input);
        expect(response.status, response.body).toBe(200);
        return (JSON.parse(response.body) as { data: Record<string, unknown> }).data;
      };
      const p = await call('studioWorkspacesCreate', {
        name: 'Editor HTTP commands',
        description: '',
        providerLink: null,
      });
      const c = await call('studioWorkspaceContentsCreate', {
        projectId: p.projectId,
        contentDate: '2026-10-16',
        title: 'HTTP',
        format: { kind: 'video', aspect: '9:16', duration: '8s', resolution: '720p' },
      });
      const base = { schemaVersion: 1, expectedRevision: 0, actorKind: 'person' };
      for (const input of [
        {
          ...base,
          kind: 'workspace',
          id: 'http_workspace',
          commandId: 'http_workspace',
          projectId: p.projectId,
        },
        {
          ...base,
          kind: 'owner',
          id: 'http_owner',
          commandId: 'http_owner',
          workspaceId: 'http_workspace',
          contentId: c.id,
          scope: 'film',
          sceneOrder: null,
          shotId: null,
        },
        {
          ...base,
          kind: 'assembly',
          id: 'http_assembly',
          commandId: 'http_assembly',
          ownerId: 'http_owner',
          expectedOwnerRevision: 1,
          title: 'HTTP',
        },
        {
          ...base,
          kind: 'timeline',
          id: 'http_timeline',
          commandId: 'http_timeline',
          assemblyId: 'http_assembly',
          expectedAssemblyRevision: 1,
          document: emptyEditorDocument(),
        },
      ])
        await call('studioEditorCreate', input);
      const command = {
        schemaVersion: 1,
        commandId: 'http_edit',
        actorKind: 'person',
        timelineId: 'http_timeline',
        expectedTimelineRevision: 1,
        expectedHistoryCursorId: null,
        operations: [{ kind: 'addTrack', track: coreDocument().tracks[0] }],
      };
      const root = {
        schemaVersion: 1,
        commandId: 'http_archive',
        actorKind: 'person',
        kind: 'archiveAssembly',
        assemblyId: 'http_assembly',
        expectedAssemblyRevision: 1,
        expectedTimelineRevision: 2,
      };
      for (const [operation, input] of [
        ['studioEditorCommand', command],
        ['studioEditorRootCommand', root],
      ] as const) {
        const before = await call('studioEditorRead', { kind: 'timeline', id: 'http_timeline' });
        for (const auth of [
          { Cookie: cookie },
          { ...headers, Origin: 'http://evil.example' },
          { ...headers, 'X-Echoo-CSRF': 'wrong' },
        ])
          expect((await request(operation, input, auth)).status).toBe(403);
        expect(await call('studioEditorRead', { kind: 'timeline', id: 'http_timeline' })).toEqual(
          before,
        );
        const first = await request(operation, input);
        expect(first.status, first.body).toBe(200);
        expect((await request(operation, input)).body).toBe(first.body);
      }
      for (const kind of ['importMedia', 'createDraft']) {
        const response = await request('studioEditorRootCommand', { kind });
        expect(response.body).toContain('EDITOR_FEATURE_UNSUPPORTED');
      }
      expect(
        (await call('studioEditorRead', { kind: 'timeline', id: 'http_timeline' })).revision,
      ).toBe(3);
    } finally {
      await holder.cleanup();
    }
  });
  it('serializes two writers released by a barrier on the same expected revision', async () => {
    const h = await fixture(),
      input = h.envelope(setupOperations(coreDocument(1)), 'writer_a');
    const gate = new SharedArrayBuffer(4);
    const workerSource = `const {parentPort,workerData}=require('node:worker_threads');require('tsx/cjs');const {SqliteStore}=require(workerData.storePath);const store=new SqliteStore(workerData.dbFile);parentPort.postMessage({ready:true});Atomics.wait(new Int32Array(workerData.gate),0,0);try{parentPort.postMessage({result:store.editorCommand(workerData.input,'writers')});}catch(e){parentPort.postMessage({code:e.code,message:e.message});}finally{store.close();}`;
    const workers = [0, 1].map(
      (i) =>
        new Worker(workerSource, {
          eval: true,
          workerData: {
            storePath: path.resolve('packages/persistence/src/index.ts'),
            dbFile: h.dbFile,
            gate,
            input: { ...input, commandId: i ? 'writer_b' : 'writer_a' },
          },
        }),
    );
    const done = workers.map(
      (worker) =>
        new Promise<Record<string, unknown>>((resolve, reject) => {
          worker.on('error', reject);
          worker.on('message', (value: Record<string, unknown>) => {
            if (!value.ready) resolve(value);
          });
        }),
    );
    await Promise.all(
      workers.map(
        (worker) => new Promise<void>((resolve) => worker.once('message', () => resolve())),
      ),
    );
    Atomics.store(new Int32Array(gate), 0, 1);
    Atomics.notify(new Int32Array(gate), 0, 2);
    const results = await Promise.all(done);
    expect(results.filter((r) => r.result)).toHaveLength(1);
    expect(results.filter((r) => r.code === 'EDITOR_REVISION_CONFLICT')).toHaveLength(1);
    expect(h.head().revision).toBe(2);
    expect(
      h.db.prepare("SELECT count(*) n FROM studio_edit_receipts WHERE receipt_kind='edit'").get()!
        .n,
    ).toBe(1);
    expect(h.db.prepare('SELECT count(*) n FROM studio_edit_history').get()!.n).toBe(1);
    await Promise.all(workers.map((worker) => worker.terminate()));
  }, 20000);
});
