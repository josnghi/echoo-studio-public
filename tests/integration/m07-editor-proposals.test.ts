import { readFileSync, mkdirSync, readdirSync, copyFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  EditorCommandResult,
  EditorOperation,
  EditProposalV1,
  TimelineDocumentV1,
} from '../../packages/contracts/src/studio-editor';
import { EditorError } from '../../packages/contracts/src/studio-editor';
import {
  StudioEditorRepository,
  editorCanonical,
  editorHash,
} from '../../packages/persistence/src/studio-editor';
import { simulateEditorCommands } from '../../packages/domain/src/editor-commands';
import { validateEditProposal } from '../../packages/domain/src/editor-proposals';
import {
  commandFixture,
  coreDocument,
  setupOperations,
  editorNow,
  seedEditorTake,
  type CommandFixture,
} from '../helpers/editor-commands';
import { editorFixtureDigest as digest, editorFixtureProbe } from '../helpers/editor';
import { proposalHarness } from '../helpers/editor-proposals';

// Current-head checks follow the shipped SQL files; historical prefix checks stay fixed.
const currentMigrationVersions = readdirSync(
  path.resolve(__dirname, '../../packages/persistence/migrations'),
)
  .filter((name) => /^\d{3}_.+\.sql$/u.test(name))
  .map((name) => Number(name.slice(0, 3)))
  .sort((a, b) => a - b);

describe('M07 slice 1b-i', () => {
  const cleanup: Array<() => void> = [];
  afterEach(() => {
    for (const close of cleanup.splice(0).reverse()) close();
    vi.restoreAllMocks();
  });
  async function fixture(count = 4, options: Parameters<typeof commandFixture>[0] = {}) {
    const h = await commandFixture(options);
    cleanup.push(() => h.close());
    const mutation = process.env.ECHOO_EDITOR_PROPOSAL_MUTATION_MODULE;
    if (mutation) {
      const module = (await import(mutation)) as {
        StudioEditorRepository: typeof StudioEditorRepository;
      };
      const host = h.store as unknown as {
        db: CommandFixture['db'];
        transaction: <T>(fn: () => T) => T;
        now: () => string;
      };
      h.store.editorRootCommand = (input, corr) =>
        new module.StudioEditorRepository(
          host.db,
          h.store,
          (fn) => host.transaction(fn),
          () => host.now(),
        ).rootCommand(input, corr);
    }
    h.command(setupOperations(coreDocument(count)));
    return h;
  }
  const document = (h: CommandFixture) => h.head().data.document as TimelineDocumentV1;
  function noWrite(h: CommandFixture, call: () => unknown, code: string) {
    const before = h.snapshot();
    expect(call).toThrowError(code);
    expect(h.snapshot()).toEqual(before);
  }
  function assertCommit(
    h: CommandFixture,
    result: EditorCommandResult,
    expected: TimelineDocumentV1,
    oldCursor: string | null,
  ) {
    expect(document(h)).toEqual(expected);
    expect(h.head().revision).toBe(result.revision);
    expect(h.head().data.history_cursor_id).toBe(result.historyCursorId);
    expect(
      h.db
        .prepare('SELECT receipt_kind,response_json FROM studio_edit_receipts WHERE command_id=?')
        .get(result.commandId),
    ).toEqual({ receipt_kind: 'edit', response_json: editorCanonical(result) });
    expect(
      h.db
        .prepare(
          'SELECT parent_id,before_revision,after_revision FROM studio_edit_history WHERE id=?',
        )
        .get(result.historyCursorId),
    ).toEqual({
      parent_id: oldCursor,
      before_revision: result.revision - 1,
      after_revision: result.revision,
    });
    const actual = h.db
      .prepare(
        'SELECT clip_id,segment_id,segment_revision,source_id,source_kind,asset_digest FROM studio_timeline_revision_sources WHERE timeline_id=? AND timeline_revision=? ORDER BY clip_id',
      )
      .all('timeline', result.revision);
    expect(actual).toEqual(
      [...expected.clips]
        .sort((a, b) => a.id.localeCompare(b.id))
        .map((c) => {
          const s = h.db
            .prepare(
              'SELECT source_id,asset_digest FROM studio_segment_revisions WHERE segment_id=? AND revision=?',
            )
            .get(c.segmentId, c.segmentRevision)!;
          return {
            clip_id: c.id,
            segment_id: c.segmentId,
            segment_revision: c.segmentRevision,
            source_id: s.source_id,
            source_kind: h.db
              .prepare('SELECT kind FROM studio_editor_sources WHERE id=?')
              .get(s.source_id!)!.kind,
            asset_digest: s.asset_digest,
          };
        }),
    );
  }
  function edit(h: CommandFixture, op: EditorOperation, change: (d: TimelineDocumentV1) => void) {
    const expected = structuredClone(document(h));
    const cursor = h.head().data.history_cursor_id as string | null;
    change(expected);
    const result = h.command([op]);
    assertCommit(h, result, expected, cursor);
    return result;
  }
  function registerTake(h: CommandFixture, key: string, av = false) {
    const assetId = seedEditorTake(h, key);
    const probe = editorFixtureProbe();
    if (av) probe.streams.push({ ...editorFixtureProbe('audio').streams[0]!, index: 1 });
    h.store.editorCreate(
      {
        ...h.base,
        kind: 'generatedSource',
        commandId: `source_${key}`,
        id: `source_${key}`,
        workspaceId: 'workspace',
        ownerId: 'owner',
        assetId,
        sha256: digest,
        probe,
      },
      'corr',
    );
    h.store.editorCreate(
      {
        ...h.base,
        kind: 'segment',
        commandId: `segment_${key}`,
        id: `segment_${key}`,
        ownerId: 'owner',
        sourceId: `source_${key}`,
        sha256: digest,
        probeProfileDigest: digest,
        inPTS: '0',
        outPTS: '300',
        timebase: { num: 1, den: 30 },
        streams: av ? [0, 1] : [0],
      },
      'corr',
    );
    return `segment_${key}`;
  }
  const move = (frame = '10'): EditorOperation => ({
    kind: 'move',
    moves: [{ clipId: 'clip_0', trackId: 'track_0', startFrame: frame }],
    linkedClipIds: ['clip_0'],
    rippleTrackIds: [],
    rippleFromFrame: '0',
    rippleDeltaFrames: '0',
  });
  const apply = (_h: CommandFixture, p: EditProposalV1, commandId = `apply_${p.proposalId}`) => ({
    schemaVersion: 1 as const,
    kind: 'applyProposal' as const,
    actorKind: 'fixture' as const,
    commandId,
    proposalId: p.proposalId,
    proposalDigest: p.proposalDigest,
    expectedReviewRevision: 1,
    expectedTimelineRevision: p.targetTimelineRevision,
    applyPolicy: { id: 'review_each', version: 1, digest, mode: 'review_each' as const },
  });

  it('repairs an invalid source in the current head, carries unchanged pins, flags the read, and refuses changed clips/history', async () => {
    const h = await fixture();
    const initial = document(h);
    h.run(
      "UPDATE studio_imported_assets SET revision=revision+1,archived_at=?,updated_at=? WHERE id='asset_video'",
      editorNow,
      editorNow,
    );
    expect(h.head().data.sourceAvailability).toContainEqual({
      clipId: 'clip_0',
      sourceUnavailable: true,
      reasonCode: 'EDITOR_SOURCE_UNAVAILABLE',
    });
    const oldPins = h.db
      .prepare(
        'SELECT * FROM studio_timeline_revision_sources WHERE timeline_revision=2 ORDER BY clip_id',
      )
      .all();
    const r = edit(
      h,
      {
        kind: 'setMix',
        target: { kind: 'clip', id: 'clip_2' },
        mix: {
          gainDb: -6,
          muted: false,
          fades: { in: null, out: null },
          opacityFades: { in: null, out: null },
        },
      },
      (d) => {
        d.clips[2]!.gainDb = -6;
        d.clips[2]!.revision++;
      },
    );
    const newPins = h.db
      .prepare(
        'SELECT * FROM studio_timeline_revision_sources WHERE timeline_revision=? ORDER BY clip_id',
      )
      .all(r.revision);
    expect(newPins.map((p) => ({ ...p, timeline_revision: 2 }))).toEqual(oldPins);
    noWrite(h, () => h.command([move()]), 'EDITOR_SOURCE_UNAVAILABLE');
    edit(
      h,
      { kind: 'delete', clipIds: ['clip_0', 'clip_1'], linkedClipIds: ['clip_0', 'clip_1'] },
      (d) => {
        d.clips = d.clips.filter((c) => !['clip_0', 'clip_1'].includes(c.id));
      },
    );
    noWrite(h, () => h.command([{ kind: 'undo' }]), 'EDITOR_SOURCE_UNAVAILABLE');
    noWrite(
      h,
      () => h.command([{ kind: 'restoreRevision', revision: 2 }]),
      'EDITOR_SOURCE_UNAVAILABLE',
    );
    expect(initial.clips).toHaveLength(4);
    h.root({
      kind: 'archiveAssembly',
      assemblyId: 'assembly',
      expectedAssemblyRevision: 1,
      expectedTimelineRevision: h.head().revision,
    });
    h.root({
      kind: 'restoreAssembly',
      assemblyId: 'assembly',
      expectedAssemblyRevision: 2,
      expectedTimelineRevision: h.head().revision,
    });
  });
  it('archives an invalid assembly while it still contains unavailable clips; segment archive is pin guarded', async () => {
    const h = await fixture(1);
    noWrite(
      h,
      () =>
        h.root({ kind: 'archiveSegment', segmentId: 'segment_video', expectedSegmentRevision: 1 }),
      'EDITOR_SOURCE_PINNED',
    );
    h.run(
      "UPDATE studio_imported_assets SET revision=revision+1,archived_at=?,updated_at=? WHERE id='asset_video'",
      editorNow,
      editorNow,
    );
    h.root({
      kind: 'archiveAssembly',
      assemblyId: 'assembly',
      expectedAssemblyRevision: 1,
      expectedTimelineRevision: 2,
    });
    noWrite(
      h,
      () =>
        h.root({
          kind: 'restoreAssembly',
          assemblyId: 'assembly',
          expectedAssemblyRevision: 2,
          expectedTimelineRevision: 3,
        }),
      'EDITOR_SOURCE_UNAVAILABLE',
    );
    h.root({ kind: 'archiveSegment', segmentId: 'segment_video', expectedSegmentRevision: 1 });
    expect(h.store.editorRead({ kind: 'segment', id: 'segment_video' })!.revision).toBe(2);
    const other = await fixture(1);
    other.command([{ kind: 'delete', clipIds: ['clip_0'], linkedClipIds: ['clip_0'] }]);
    other.root({ kind: 'archiveSegment', segmentId: 'segment_video', expectedSegmentRevision: 1 });
    expect(other.store.editorRead({ kind: 'segment', id: 'segment_video' })!.data.archived_at).toBe(
      editorNow,
    );
  });
  it('guards the active assembly and uses owner/assembly CAS plus a root receipt to switch it', async () => {
    const h = await fixture(1);
    const set = {
      kind: 'setActiveAssembly' as const,
      ownerId: 'owner',
      assemblyId: 'assembly',
      expectedOwnerRevision: 1,
      expectedAssemblyRevision: 1,
    };
    h.root(set);
    noWrite(h, () => h.root(set), 'EDITOR_REVISION_CONFLICT');
    noWrite(
      h,
      () =>
        h.root({
          kind: 'archiveAssembly',
          assemblyId: 'assembly',
          expectedAssemblyRevision: 1,
          expectedTimelineRevision: 2,
        }),
      'EDITOR_ACTIVE_ASSEMBLY',
    );
    h.store.editorCreate(
      {
        ...h.base,
        kind: 'assembly',
        commandId: 'second',
        id: 'second',
        ownerId: 'owner',
        expectedOwnerRevision: 2,
        title: 'Second',
      },
      'corr',
    );
    const result = h.root({ ...set, assemblyId: 'second', expectedOwnerRevision: 2 });
    expect(h.store.editorRead({ kind: 'owner', id: 'owner' })!.data.active_assembly_id).toBe(
      'second',
    );
    expect(
      h.db
        .prepare(
          'SELECT receipt_kind,target_kind,before_revision,result_revision FROM studio_edit_receipts WHERE command_id=?',
        )
        .get(result.commandId),
    ).toEqual({
      receipt_kind: 'root',
      target_kind: 'owner',
      before_revision: 2,
      result_revision: 3,
    });
    h.root({
      kind: 'archiveAssembly',
      assemblyId: 'assembly',
      expectedAssemblyRevision: 1,
      expectedTimelineRevision: 2,
    });
  });
  it('replaces an unavailable take without losing any clip fields or adjoining transition settings', async () => {
    const h = await fixture(0);
    const first = registerTake(h, 'old', true),
      second = registerTake(h, 'new', true);
    const c = coreDocument(1).clips[0]!;
    Object.assign(c, {
      segmentId: first,
      streams: [0, 1],
      lanes: ['video', 'audio'],
      gainDb: -4,
      muted: true,
      audioRole: 'dialogue',
      fades: {
        in: { length: '4', unit: 'frames', curve: 'linear' },
        out: { length: '7', unit: 'frames', curve: 'equal_power' },
      },
      opacityFades: { in: { length: '3', unit: 'frames', curve: 'linear' }, out: null },
      fit: {
        mode: 'crop',
        crop: { x: 0.1, y: 0.1, width: 0.8, height: 0.8 },
        background: '#112233',
      },
    });
    c.linkedGroupId = 'linked';
    const audio = coreDocument(3).clips[2]!;
    // P9: the old fixture linked unrelated segments; an editable AV unit must be aligned.
    Object.assign(audio, {
      linkedGroupId: 'linked',
      segmentId: first,
      sourceInPTS: '0',
      sourceOutPTS: '90',
      durationFrames: '90',
      streams: [1],
    });
    h.command([
      { kind: 'insert', clip: c, mode: 'overwrite', rippleTrackIds: [], overwriteClipIds: [] },
      { kind: 'insert', clip: audio, mode: 'overwrite', rippleTrackIds: [], overwriteClipIds: [] },
    ]);
    h.run(
      "INSERT INTO acquisition_corrections VALUES ('correction','job_old','take_old',NULL,'acquisition_invalidated','fixture','{}','fixture',?)",
      editorNow,
    );
    edit(
      h,
      {
        kind: 'replaceTake',
        clipId: c.id,
        segmentId: second,
        segmentRevision: 1,
        sourceInPTS: '30',
        preservePositionAndDuration: true,
      },
      (d) => {
        for (const member of d.clips)
          Object.assign(member, {
            segmentId: second,
            sourceInPTS: '30',
            sourceOutPTS: '120',
            revision: member.revision + 1,
          });
      },
    );
    noWrite(
      h,
      () =>
        h.command([
          {
            kind: 'replaceTake',
            clipId: c.id,
            segmentId: second,
            segmentRevision: 1,
            sourceInPTS: '250',
            preservePositionAndDuration: true,
          },
        ]),
      'EDITOR_REPLACEMENT_TOO_SHORT',
    );
    const before = document(h);
    const adjacent = structuredClone(before.clips[0]!);
    adjacent.id = 'next';
    adjacent.linkedGroupId = null;
    adjacent.startFrame = '90';
    before.clips.push(adjacent);
    before.transitions.push({
      id: 'frozen',
      kind: 'video',
      fromClipId: c.id,
      toClipId: adjacent.id,
      presetId: 'fixture',
      presetVersion: 1,
      verificationDigest: digest,
      durationFrames: '6',
      fromHandleFrames: '6',
      toHandleFrames: '6',
      parameters: { direction: null, softness: null },
    });
    const result = simulateEditorCommands(
      before,
      [
        {
          kind: 'replaceTake',
          clipId: c.id,
          segmentId: second,
          segmentRevision: 1,
          sourceInPTS: '60',
          preservePositionAndDuration: true,
        },
      ],
      () => ({ num: 1, den: 30 }),
      () => '',
      () => ({ inPTS: '0', outPTS: '300', timebase: { num: 1, den: 30 }, streams: [0, 1] }),
    );
    expect(result.document).toEqual({
      ...before,
      clips: before.clips.map((x) =>
        x.linkedGroupId === 'linked'
          ? { ...x, sourceInPTS: '60', sourceOutPTS: '150', revision: x.revision + 1 }
          : x,
      ),
    });
    noWrite(
      h,
      () =>
        simulateEditorCommands(
          before,
          [
            {
              kind: 'replaceTake',
              clipId: c.id,
              segmentId: second,
              segmentRevision: 1,
              sourceInPTS: '210',
              preservePositionAndDuration: true,
            },
          ],
          () => ({ num: 1, den: 30 }),
          () => '',
          () => ({ inPTS: '0', outPTS: '300', timebase: { num: 1, den: 30 }, streams: [0, 1] }),
        ),
      'EDITOR_REPLACEMENT_TOO_SHORT',
    );
    noWrite(h, () => h.command([{ kind: 'undo' }]), 'EDITOR_SOURCE_UNAVAILABLE');
  });
  it('persists mix, explicit roles, fit, complete track state, and marker revisions with pins/receipt/history/head', async () => {
    const h = await fixture();
    const mix = {
      gainDb: -8,
      muted: true,
      fades: { in: { length: '6', unit: 'frames' as const, curve: 'linear' as const }, out: null },
      opacityFades: { in: null, out: null },
    };
    edit(h, { kind: 'setMix', target: { kind: 'clip', id: 'clip_2' }, mix }, (d) => {
      Object.assign(d.clips[2]!, mix);
      d.clips[2]!.revision++;
    });
    edit(h, { kind: 'setMix', target: { kind: 'track', id: 'track_2' }, mix }, (d) => {
      Object.assign(d.tracks[2]!, mix);
      d.tracks[2]!.revision++;
    });
    edit(
      h,
      { kind: 'setAudioRole', target: { kind: 'track', id: 'track_2' }, audioRole: 'dialogue' },
      (d) => {
        d.tracks[2]!.audioRole = 'dialogue';
        d.tracks[2]!.revision++;
      },
    );
    const fit = {
      mode: 'crop' as const,
      crop: { x: 0.2, y: 0.1, width: 0.6, height: 0.8 },
      background: '#ff0000',
    };
    edit(h, { kind: 'setFit', clipId: 'clip_0', fit }, (d) => {
      d.clips[0]!.fit = fit;
      d.clips[0]!.revision++;
    });
    const state = {
      kind: 'setTrackState' as const,
      trackId: 'track_3',
      locked: true,
      enabled: false,
      ...mix,
      audioRole: 'music' as const,
    };
    edit(h, state, (d) => {
      Object.assign(d.tracks[3]!, { ...mix, locked: true, enabled: false, audioRole: 'music' });
      d.tracks[3]!.revision++;
    });
    const marker = {
      id: 'marker',
      revision: 1,
      archived: false,
      frame: '1',
      endFrame: '20',
      label: 'Synthetic edit',
      category: 'edit' as const,
    };
    edit(h, { kind: 'addMarker', marker }, (d) => {
      d.markers.push(marker);
    });
    const updated = { ...marker, revision: 2, label: 'Reviewed', category: 'review' as const };
    edit(h, { kind: 'updateMarker', marker: updated, expectedItemRevision: 1 }, (d) => {
      d.markers[0] = updated;
    });
    edit(h, { kind: 'archiveMarker', markerId: 'marker', expectedItemRevision: 2 }, (d) => {
      d.markers[0]!.archived = true;
      d.markers[0]!.revision++;
    });
    const operations: Array<[Record<string, unknown>, string]> = [
      [{ kind: 'setMix', target: { kind: 'clip', id: 'clip_0' }, mix }, 'EDITOR_NO_AUDIO'],
      [
        { kind: 'setMix', target: { kind: 'clip', id: 'clip_2' }, mix: { ...mix, gainDb: 100 } },
        'EDITOR_MIX_INVALID',
      ],
      [
        {
          kind: 'setMix',
          target: { kind: 'clip', id: 'clip_2' },
          mix: {
            ...mix,
            fades: { in: { length: '91', unit: 'frames', curve: 'linear' }, out: null },
          },
        },
        'EDITOR_FADE_INVALID',
      ],
      [
        {
          kind: 'setFit',
          clipId: 'clip_0',
          fit: { ...fit, crop: { x: 0.9, y: 0, width: 0.5, height: 1 } },
        },
        'EDITOR_GEOMETRY_INVALID',
      ],
      [
        { kind: 'addMarker', marker: { ...marker, id: 'bad_marker', frame: '91', endFrame: null } },
        'EDITOR_RANGE_INVALID',
      ],
    ];
    for (const [op, code] of operations)
      noWrite(
        h,
        () => h.store.editorCommand({ ...h.envelope([]), operations: [op] }, 'corr'),
        code,
      );
  });
  it('validates dialogue ducking, self/cycle/non-audio routes and restores the complete route on undo', async () => {
    const h = await fixture();
    h.command([
      { kind: 'setAudioRole', target: { kind: 'track', id: 'track_2' }, audioRole: 'dialogue' },
      { kind: 'setAudioRole', target: { kind: 'track', id: 'track_3' }, audioRole: 'music' },
    ]);
    const route = {
      id: 'duck',
      enabled: true,
      dialogueSources: [{ kind: 'track' as const, id: 'track_2' }],
      destinations: [{ kind: 'track' as const, id: 'track_3' }],
      profile: {
        id: 'fixture_duck',
        version: 1,
        thresholdDb: -24,
        ratio: 4,
        attackMs: 10,
        releaseMs: 100,
        rangeDb: 12,
      },
    };
    edit(h, { kind: 'setDucking', route }, (d) => {
      d.ducking.push(route);
    });
    for (const bad of [
      { ...route, dialogueSources: [] },
      { ...route, destinations: route.dialogueSources },
      { ...route, dialogueSources: route.destinations, destinations: route.dialogueSources },
      { ...route, destinations: [{ kind: 'track' as const, id: 'track_0' }] },
    ])
      noWrite(
        h,
        () => h.command([{ kind: 'setDucking', route: bad }]),
        bad.dialogueSources.length ? 'EDITOR_MIX_INVALID' : 'EDITOR_DUCKING_SOURCE_REQUIRED',
      );
    const updated = { ...route, profile: { ...route.profile, version: 2, rangeDb: 8 } };
    edit(h, { kind: 'setDucking', route: updated }, (d) => {
      d.ducking[0] = updated;
    });
    const enabled = structuredClone(document(h));
    edit(h, { kind: 'setDucking', route: { ...updated, enabled: false } }, (d) => {
      d.ducking[0]!.enabled = false;
    });
    h.command([{ kind: 'undo' }]);
    expect(document(h)).toEqual(enabled);
  });
  it.each(['technical', 'semantic'] as const)(
    'applies a current %s proposal through one shared batch, replays, and undo/redoes',
    async (basis) => {
      const h = await fixture(1);
      const producer = proposalHarness(h, [move()]);
      const { proposal: p } = producer.produce(`current_${basis}`, basis);
      const spy = vi.spyOn(
        StudioEditorRepository.prototype as unknown as {
          commitCommand: (...args: unknown[]) => unknown;
        },
        'commitCommand',
      );
      const request = apply(h, p),
        before = structuredClone(document(h));
      const expected = structuredClone(before);
      expected.clips[0]!.startFrame = '10';
      expected.clips[0]!.revision++;
      const cursor = h.head().data.history_cursor_id as string | null;
      const r = h.store.editorRootCommand(request, 'corr');
      assertCommit(h, r, expected, cursor);
      expect(spy).toHaveBeenCalledTimes(1);
      const all = h.snapshot();
      expect(h.store.editorRootCommand(request, 'corr')).toEqual(r);
      expect(h.snapshot()).toEqual(all);
      expect(
        h.db
          .prepare('SELECT * FROM studio_proposal_applications WHERE proposal_id=?')
          .get(p.proposalId),
      ).toEqual({
        proposal_id: p.proposalId,
        receipt_id: r.commandId,
        policy_id: 'review_each',
        policy_version: 1,
        policy_digest: digest,
        created_at: editorNow,
      });
      h.command([{ kind: 'undo' }]);
      expect(document(h)).toEqual(before);
      h.command([{ kind: 'redo' }]);
      expect(document(h)).toEqual(expected);
      h.reopen();
      expect(h.store.editorRootCommand(request, 'corr')).toEqual(r);
      noWrite(
        h,
        () =>
          h.store.editorRootCommand(
            { ...request, applyPolicy: { ...request.applyPolicy, version: 2 } },
            'corr',
          ),
        'EDITOR_COMMAND_ID_REUSED',
      );
    },
  );
  it('refuses stale proposals at N+1 without an edit or receipt (design §3 negative control)', async () => {
    const h = await fixture(1);
    const p = proposalHarness(h, [move('20')]).produce('stale').proposal;
    h.command([move()]);
    noWrite(h, () => h.store.editorRootCommand(apply(h, p), 'corr'), 'EDITOR_PROPOSAL_STALE');
    try {
      h.store.editorRootCommand(apply(h, p), 'corr');
    } catch (e) {
      expect(e).toBeInstanceOf(EditorError);
      expect((e as EditorError).affectedIds).toContain('timeline');
    }
  });
  it('refuses a source correction after proposal creation and refuses redo after source invalidation', async () => {
    const h = await fixture(1),
      p = proposalHarness(h, [move()]).produce('corrected').proposal;
    h.run(
      "UPDATE studio_imported_assets SET revision=revision+1,archived_at=?,updated_at=? WHERE id='asset_video'",
      editorNow,
      editorNow,
    );
    noWrite(h, () => h.store.editorRootCommand(apply(h, p), 'corr'), 'EDITOR_PROPOSAL_STALE');
    h.command([{ kind: 'undo' }]);
    noWrite(h, () => h.command([{ kind: 'redo' }]), 'EDITOR_SOURCE_UNAVAILABLE');
  });
  it('commits proposal application/review/receipt/history atomically and replays after a lost response', async () => {
    let fault: 'beforeCommit' | 'afterCommit' | null = null;
    const h = await fixture(1, {
      editorBarrierForTesting: (point) => {
        if (point === fault) throw new Error(`crash_${point}`);
      },
    });
    const p = proposalHarness(h, [move()]).produce('recovery').proposal,
      request = apply(h, p);
    const before = h.snapshot();
    fault = 'beforeCommit';
    expect(() => h.store.editorRootCommand(request, 'corr')).toThrow('crash_beforeCommit');
    expect(h.snapshot()).toEqual(before);
    h.reopen();
    fault = 'afterCommit';
    expect(() => h.store.editorRootCommand(request, 'corr')).toThrow('crash_afterCommit');
    const committed = h.snapshot();
    h.reopen();
    fault = null;
    const receipt = JSON.parse(
      String(h.store.editorRead({ kind: 'receipt', id: request.commandId })!.data.response_json),
    );
    expect(h.store.editorRootCommand(request, 'corr')).toEqual(receipt);
    expect(h.snapshot()).toEqual(committed);
  });
  it('creates a new digest/origin on Modify; Reject never edits the timeline; invalid Modify writes nothing', async () => {
    const h = await fixture(1),
      p = proposalHarness(h, [move()]).produce('modify').proposal;
    const original = h.store.editorRead({ kind: 'proposal', id: p.proposalId })!.data.document;
    const bad = {
      kind: 'modifyProposal' as const,
      proposalId: p.proposalId,
      proposalDigest: p.proposalDigest,
      expectedReviewRevision: 1,
      newProposalId: 'modified',
      operations: [{ kind: 'setFit', clipId: 'clip_0', fit: { mode: 'bad' } }],
      reasons: [],
    };
    noWrite(h, () => h.root(bad), 'EDITOR_PROPOSAL_INVALID');
    const before = document(h);
    const timelineRows = Object.fromEntries(
      Object.entries(h.snapshot()).filter(
        ([name]) => name.startsWith('studio_timeline') || name === 'studio_edit_history',
      ),
    );
    const r = h.root({ ...bad, operations: [move('20')] });
    expect(r.proposalDigest).not.toBe(p.proposalDigest);
    expect(document(h)).toEqual(before);
    expect(h.store.editorRead({ kind: 'proposal', id: p.proposalId })!.data.document).toEqual(
      original,
    );
    expect(h.store.editorRead({ kind: 'proposal', id: 'modified' })!.data.origin_proposal_id).toBe(
      p.proposalId,
    );
    const modified = h.store.editorRead({ kind: 'proposal', id: 'modified' })!.data
      .document as EditProposalV1;
    h.root({
      kind: 'rejectProposal',
      proposalId: modified.proposalId,
      proposalDigest: modified.proposalDigest,
      expectedReviewRevision: 1,
    });
    expect(document(h)).toEqual(before);
    expect(
      h.db.prepare("SELECT state FROM studio_proposal_reviews WHERE proposal_id='modified'").get()!
        .state,
    ).toBe('rejected');
    expect(
      Object.fromEntries(
        Object.entries(h.snapshot()).filter(([name]) => Object.hasOwn(timelineRows, name)),
      ),
    ).toEqual(timelineRows);
  });
  it('enforces immutable 036 rows and revisioned reviews at SQL boundaries', async () => {
    const h = await fixture(1),
      p = proposalHarness(h, [move()]).produce('immutable').proposal;
    h.store.editorRootCommand(apply(h, p), 'corr');
    if (process.env.ECHOO_EDITOR_DROP_PROPOSAL_TRIGGER === '1')
      h.db.exec('DROP TRIGGER studio_edit_proposals_no_update');
    for (const table of ['studio_edit_proposals', 'studio_proposal_applications']) {
      const column = table === 'studio_edit_proposals' ? 'digest' : 'policy_digest';
      noWrite(
        h,
        () => h.db.exec(`UPDATE ${table} SET ${column}='${'b'.repeat(64)}'`),
        'EDITOR_IMMUTABLE',
      );
      noWrite(h, () => h.db.exec(`DELETE FROM ${table}`), 'EDITOR_IMMUTABLE');
    }
    noWrite(
      h,
      () => h.db.exec('UPDATE studio_proposal_reviews SET revision=revision+2'),
      'EDITOR_REVISION_CONFLICT',
    );
  });
  it('upgrades 035 to 036 once, keeps every prefix row/hash, and reopens', async () => {
    const holder = await fixture(0),
      prefix = path.join(holder.dir, 'prefix');
    mkdirSync(prefix);
    const migrations = path.resolve('packages/persistence/migrations');
    const files = readdirSync(migrations).filter((n) => Number(n.slice(0, 3)) <= 35);
    const hashes = files.map((n) => editorHash(readFileSync(path.join(migrations, n), 'utf8')));
    for (const n of files) copyFileSync(path.join(migrations, n), path.join(prefix, n));
    const h = await commandFixture({ migrationsDirectory: prefix });
    cleanup.push(() => h.close());
    h.command(setupOperations(coreDocument(4)));
    const before = h.snapshot();
    expect(h.store.migrationVersions()).toEqual(Array.from({ length: 35 }, (_, i) => i + 1));
    h.reopen({ migrationsDirectory: migrations });
    for (const [table, rows] of Object.entries(before))
      if (table !== 'schema_migrations') expect(h.snapshot()[table], table).toBe(rows);
    const prefixRows = h.db.prepare(
      'SELECT * FROM schema_migrations WHERE version<=35 ORDER BY version',
    );
    prefixRows.setReadBigInts(true);
    expect(
      JSON.stringify(prefixRows.all(), (_, v: unknown) =>
        typeof v === 'bigint' ? v.toString() : v,
      ),
    ).toBe(before.schema_migrations);
    expect(files.map((n) => editorHash(readFileSync(path.join(migrations, n), 'utf8')))).toEqual(
      hashes,
    );
    const upgraded = h.snapshot();
    h.reopen({ migrationsDirectory: migrations });
    expect(h.snapshot()).toEqual(upgraded);
    expect(h.store.migrationVersions()).toEqual(currentMigrationVersions);
    expect(h.db.prepare('SELECT count(*) n FROM schema_migrations WHERE version=36').get()!.n).toBe(
      1,
    );
  });
  it('SQL refuses exact mixed-timebase bounds; BigInt rejects overflowing cross-product cases in the application', async () => {
    const h = await fixture(0);
    const sql = 'INSERT INTO studio_segment_revisions VALUES (?,?,?,?,?,?,?,?,?,?,?)';
    noWrite(
      h,
      () =>
        h.run(
          sql,
          'segment_video',
          2,
          'source_video',
          digest,
          digest,
          0,
          601,
          1,
          60,
          '[0]',
          editorNow,
        ),
      'EDITOR_RANGE_INVALID',
    );
    h.run(sql, 'segment_video', 2, 'source_video', digest, digest, 0, 600, 1, 60, '[0]', editorNow);
    const operation = {
      kind: 'reviseSegment' as const,
      segmentId: 'segment_video',
      expectedSegmentRevision: 1,
      sourceId: 'source_video',
      probeProfileDigest: digest,
      sha256: digest,
      inPTS: '0',
      outPTS: '40',
      timebase: { num: Number.MAX_SAFE_INTEGER, den: Number.MAX_SAFE_INTEGER },
      streams: [0],
    };
    noWrite(h, () => h.root(operation), 'EDITOR_RANGE_INVALID');
    const before = h.snapshot();
    h.db.exec('SAVEPOINT sql_coverage');
    // The products overflow to REAL. SQL deliberately makes no exactness claim here.
    h.run(
      sql,
      'segment_video',
      3,
      'source_video',
      digest,
      digest,
      0,
      40,
      Number.MAX_SAFE_INTEGER,
      Number.MAX_SAFE_INTEGER,
      '[0]',
      editorNow,
    );
    h.db.exec('ROLLBACK TO sql_coverage');
    h.db.exec('RELEASE sql_coverage');
    expect(h.snapshot()).toEqual(before);
    const valid = {
      ...operation,
      segmentId: 'segment_audio',
      sourceId: 'source_audio',
      outPTS: '8',
    };
    expect(h.root(valid).revision).toBe(2);
  });
  it('refuses replacement from another shot and a proposal source from another content item, without writing', async () => {
    const h = await fixture(1);
    await h.importScript('append');
    h.store.editorCreate(
      {
        ...h.base,
        kind: 'owner',
        commandId: 'other_shot',
        id: 'other_shot',
        workspaceId: 'workspace',
        contentId: h.content.id,
        scope: 'shot',
        sceneOrder: 2,
        shotId: null,
      },
      'corr',
    );
    h.store.editorCreate(
      {
        ...h.base,
        kind: 'segment',
        commandId: 'other_segment',
        id: 'other_segment',
        ownerId: 'other_shot',
        sourceId: 'source_video',
        probeProfileDigest: digest,
        sha256: digest,
        inPTS: '0',
        outPTS: '300',
        timebase: { num: 1, den: 30 },
        streams: [0],
      },
      'corr',
    );
    noWrite(
      h,
      () =>
        h.command([
          {
            kind: 'replaceTake',
            clipId: 'clip_0',
            segmentId: 'other_segment',
            segmentRevision: 1,
            sourceInPTS: '0',
            preservePositionAndDuration: true,
          },
        ]),
      'EDITOR_TAKE_NOT_FROM_SHOT',
    );
    const other = await h.app.studioWorkspaceContentsCreate({
      projectId: h.project.projectId,
      contentDate: '2026-10-17',
      title: 'Other content',
      format: { kind: 'video', aspect: '9:16', duration: '8s', resolution: '720p' },
    });
    h.store.editorImportFixture(
      {
        ...h.base,
        kind: 'importFixture',
        commandId: 'cross_source',
        id: 'cross_source',
        workspaceId: 'workspace',
        contentId: other.id,
        importedAssetId: 'cross_asset',
        sha256: digest,
        mediaKind: 'video',
        mimeType: 'video/mp4',
        sizeBytes: 100,
        originalBasename: 'fixture',
        provenance: { origin: 'synthetic_fixture', fixtureId: 'cross' },
        probe: editorFixtureProbe(),
      },
      'corr',
    );
    h.store.editorCreate(
      {
        ...h.base,
        kind: 'owner',
        commandId: 'cross_owner',
        id: 'cross_owner',
        workspaceId: 'workspace',
        contentId: other.id,
        scope: 'film',
        sceneOrder: null,
        shotId: null,
      },
      'corr',
    );
    h.store.editorCreate(
      {
        ...h.base,
        kind: 'segment',
        commandId: 'cross_segment',
        id: 'cross_segment',
        ownerId: 'cross_owner',
        sourceId: 'cross_source',
        probeProfileDigest: digest,
        sha256: digest,
        inPTS: '0',
        outPTS: '300',
        timebase: { num: 1, den: 30 },
        streams: [0],
      },
      'corr',
    );
    const harness = proposalHarness(h, [move()]);
    const input = harness.request('cross');
    const producer = harness.registry.get('synthetic_technical@1')!;
    const result = producer.produce(input);
    if (result.kind !== 'proposal') throw new Error('Expected proposal');
    const { proposalDigest: _digest, ...body } = result.proposal;
    void _digest;
    body.sourceBindings.push(h.store.editorProposalSourceBinding('cross_segment', 1));
    const p = { ...body, proposalDigest: editorHash(body) };
    noWrite(
      h,
      () =>
        h.store.editorProposalCreate(
          {
            schemaVersion: 1,
            kind: 'createProposal',
            actorKind: 'fixture',
            commandId: 'cross',
            expectedReviewRevision: 0,
            proposal: p,
          },
          'corr',
        ),
      'EDITOR_PROPOSAL_INVALID',
    );
  });
  it('has a closed bounded proposal contract and pure producer outcomes; production has no registration or create route', async () => {
    const h = await fixture(1),
      harness = proposalHarness(h, [move()]),
      p = harness.produce('contract').proposal;
    for (const change of [
      { unknown: 'field' },
      { producer: { ...p.producer, name: 'https://invalid' } },
      {
        assessments: [
          {
            range: {
              sourceId: 'source_video',
              inPTS: '0',
              outPTS: '1',
              timebase: { num: 1, den: 30 },
            },
            basis: 'technical',
            verdict: 'USABLE',
            confidence: 1.1,
            reasons: [],
          },
        ],
      },
    ])
      expect(() => validateEditProposal({ ...p, ...change }, editorHash)).toThrowError(
        'EDITOR_PROPOSAL_INVALID',
      );
    const { proposalDigest: _oldDigest, ...proposalBody } = p;
    void _oldDigest;
    const fractionalExpiry = {
      ...proposalBody,
      createdAt: '2026-10-16T00:00:00Z',
      expiresAt: '2026-10-16T00:00:00.5Z',
    };
    expect(
      validateEditProposal(
        { ...fractionalExpiry, proposalDigest: editorHash(fractionalExpiry) },
        editorHash,
      ).expiresAt,
    ).toBe(fractionalExpiry.expiresAt);
    const expired = {
      ...proposalBody,
      proposalId: 'expired',
      createdAt: '2026-10-15T23:59:59Z',
      expiresAt: '2026-10-16T00:00:00Z',
    };
    noWrite(
      h,
      () =>
        h.store.editorProposalCreate(
          {
            schemaVersion: 1,
            kind: 'createProposal',
            commandId: 'expired',
            actorKind: 'fixture',
            expectedReviewRevision: 0,
            proposal: { ...expired, proposalDigest: editorHash(expired) },
          },
          'corr',
        ),
      'EDITOR_PROPOSAL_INVALID',
    );
    const technical = harness.registry.get('synthetic_technical@1')!;
    harness.registry.set('reordered', {
      identity: technical.identity,
      basis: technical.basis,
      produce: (input) => {
        const result = technical.produce(input);
        return result.kind === 'proposal'
          ? {
              ...result,
              proposal: {
                ...result.proposal,
                producer: { version: 1, name: 'synthetic_technical', kind: 'synthetic_technical' },
              },
            }
          : result;
      },
    });
    expect(
      harness.service.produceProposal('reordered', harness.request('reordered'), 'corr').kind,
    ).toBe('proposal');
    const req = harness.request('cancelled');
    req.cancellation = { cancelled: true };
    expect(harness.service.produceProposal('synthetic_technical@1', req, 'corr')).toEqual({
      kind: 'failed',
      reasons: ['CANCELLED'],
    });
    expect(() => harness.service.produceProposal('unregistered', req, 'corr')).toThrowError(
      'EDITOR_FEATURE_UNSUPPORTED',
    );
    await expect(
      h.app.studioEditorRootCommand({ kind: 'createProposal', proposal: p }),
    ).rejects.toThrowError('EDITOR_DOCUMENT_INVALID');
    // Outcome data includes exact required/available durations; no synthetic stretch operation.
    const insufficient = {
      kind: 'insufficient' as const,
      reason: 'INSUFFICIENT_FOOTAGE' as const,
      requiredDuration: { frames: '300', fps: { num: 30, den: 1 } },
      availableDuration: { frames: '90', fps: { num: 30, den: 1 } },
    };
    harness.registry.set('short', {
      identity: p.producer,
      basis: 'technical',
      produce: () => insufficient,
    });
    const before = h.snapshot();
    expect(harness.service.produceProposal('short', harness.request('short'), 'corr')).toEqual(
      insufficient,
    );
    expect(h.snapshot()).toEqual(before);
  });
  it('validates optional source-only evidence bindings without requiring an invented segment', async () => {
    const h = await fixture(1),
      harness = proposalHarness(h, [move()]);
    const result = harness.registry
      .get('synthetic_technical@1')!
      .produce(harness.request('source_only'));
    if (result.kind !== 'proposal') throw new Error('Expected proposal');
    const { proposalDigest: _digest, ...body } = result.proposal;
    void _digest;
    const { segmentId: _segment, segmentRevision: _revision, ...binding } = body.sourceBindings[0]!;
    void _segment;
    void _revision;
    body.sourceBindings.push(binding);
    const proposal = { ...body, proposalDigest: editorHash(body) };
    const input = {
      schemaVersion: 1 as const,
      kind: 'createProposal' as const,
      actorKind: 'fixture' as const,
      commandId: 'source_only',
      expectedReviewRevision: 0 as const,
      proposal,
    };
    expect(h.store.editorProposalCreate(input, 'corr').id).toBe(proposal.proposalId);
    const invalid = {
      ...body,
      proposalId: 'bad_source_only',
      sourceBindings: [body.sourceBindings[0]!, { ...binding, probeDigest: 'd'.repeat(64) }],
    };
    noWrite(
      h,
      () =>
        h.store.editorProposalCreate(
          {
            ...input,
            commandId: 'bad_source_only',
            proposal: { ...invalid, proposalDigest: editorHash(invalid) },
          },
          'corr',
        ),
      'EDITOR_PROPOSAL_INVALID',
    );
  });
});
