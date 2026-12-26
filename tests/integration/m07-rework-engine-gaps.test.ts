import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  EditorOperation,
  EditorRootCommand,
  TimelineDocumentV1,
} from '../../packages/contracts/src/studio-editor';
import { commandFixture, seedEditorTake, type CommandFixture } from '../helpers/editor-commands';
import { editorFixtureDigest, editorFixtureProbe, emptyEditorDocument } from '../helpers/editor';
import { editorHash } from '../../packages/persistence/src/studio-editor';

// Acceptance for the PO-authorized duplicateAssembly command, including the original G1/G2 STOP cases.
const fixtures: CommandFixture[] = [];
afterEach(() => {
  for (const h of fixtures.splice(0)) h.close();
});
const person = { schemaVersion: 1 as const, actorKind: 'person' as const };
async function fixture() {
  const h = await commandFixture();
  fixtures.push(h);
  return h;
}
function createCut(
  h: CommandFixture,
  commandId: string,
  segments = [{ segmentId: 'segment_video', segmentRevision: 1 }],
) {
  const input: Extract<EditorRootCommand, { kind: 'createShotAssemblyFromSegments' }> = {
    ...person,
    commandId,
    kind: 'createShotAssemblyFromSegments',
    ownerId: 'owner',
    expectedOwnerRevision: 1,
    title: commandId,
    output: emptyEditorDocument().output,
    segments,
  };
  return h.store.editorRootCommand(input, 'rework_gap_probe').shotAssembly!;
}
function read(h: CommandFixture, timelineId: string) {
  return h.store.editorRead({ kind: 'timeline', id: timelineId })!;
}
function document(h: CommandFixture, timelineId: string) {
  return read(h, timelineId).data.document as TimelineDocumentV1;
}
function edit(h: CommandFixture, timelineId: string, operations: EditorOperation[]) {
  const head = read(h, timelineId);
  return h.store.editorCommand(
    {
      ...person,
      commandId: `edit_${timelineId}_${head.revision}`,
      timelineId,
      expectedTimelineRevision: head.revision,
      expectedHistoryCursorId: head.data.history_cursor_id as string | null,
      operations,
    },
    'rework_gap_probe',
  );
}

function duplicateCut(
  h: CommandFixture,
  commandId: string,
  source: { assemblyId: string; timelineId: string },
  overrides: Partial<Extract<EditorRootCommand, { kind: 'duplicateAssembly' }>> = {},
) {
  return h.store.editorRootCommand(
    {
      ...person,
      kind: 'duplicateAssembly',
      commandId,
      ownerId: 'owner',
      expectedOwnerRevision: 1,
      title: 'Bản sao',
      source: {
        assemblyId: source.assemblyId,
        timelineId: source.timelineId,
        timelineRevision: read(h, source.timelineId).revision,
      },
      ...overrides,
    },
    'rework_duplicate',
  ).shotAssembly!;
}

describe('M07 REWORK duplicateAssembly acceptance G1/G2', () => {
  it('refuses a generated take quarantined after creation, with affected clip IDs and no writes', async () => {
    const h = await fixture();
    seedEditorTake(h, 'duplicate_quarantine');
    h.store.editorCreate(
      {
        ...h.base,
        kind: 'generatedSource',
        id: 'source_quarantine',
        commandId: 'source_quarantine',
        workspaceId: 'workspace',
        ownerId: 'owner',
        assetId: 'take_duplicate_quarantine',
        sha256: editorFixtureDigest,
        probe: editorFixtureProbe(),
      },
      'corr',
    );
    h.store.editorCreate(
      {
        ...h.base,
        kind: 'segment',
        id: 'segment_quarantine',
        commandId: 'segment_quarantine',
        ownerId: 'owner',
        sourceId: 'source_quarantine',
        sha256: editorFixtureDigest,
        probeProfileDigest: editorFixtureDigest,
        inPTS: '0',
        outPTS: '90',
        timebase: { num: 1, den: 30 },
        streams: [0],
      },
      'corr',
    );
    const original = createCut(h, 'quarantine_original', [
      { segmentId: 'segment_quarantine', segmentRevision: 1 },
    ]);
    duplicateCut(h, 'eligible_control', original);
    h.run(
      "INSERT INTO acquisition_corrections(id,job_id,asset_id,correction,reason,evidence_json,recorded_by,recorded_at) VALUES ('duplicate_fix','job_duplicate_quarantine','take_duplicate_quarantine','acquisition_invalidated','synthetic','{}','test','2026-10-19T00:00:00.000Z')",
    );
    const before = h.snapshot();
    expect(() => duplicateCut(h, 'quarantine_refusal', original)).toThrowError(
      expect.objectContaining({
        code: 'EDITOR_SOURCE_UNAVAILABLE',
        affectedIds: expect.arrayContaining([expect.any(String)]),
      }),
    );
    expect(h.snapshot()).toEqual(before);
  });
  it('replays receipt first, rejects reused bodies and stale/cross-owner/ineligible sources without partial writes', async () => {
    const h = await fixture(),
      original = createCut(h, 'receipt_original');
    const source = {
      assemblyId: original.assemblyId,
      timelineId: original.timelineId,
      timelineRevision: 2,
    };
    const copy = duplicateCut(h, 'stable_copy', original, { source }),
      after = h.snapshot();
    expect(duplicateCut(h, 'stable_copy', original, { source })).toEqual(copy);
    expect(h.snapshot()).toEqual(after);
    const refuse = (
      id: string,
      overrides: Partial<Extract<EditorRootCommand, { kind: 'duplicateAssembly' }>>,
      code: string,
    ) => {
      const before = h.snapshot();
      expect(() => duplicateCut(h, id, original, overrides)).toThrowError(
        expect.objectContaining({ code }),
      );
      expect(h.snapshot()).toEqual(before);
    };
    refuse('stable_copy', { source, title: 'different' }, 'EDITOR_COMMAND_ID_REUSED');
    refuse('stale_owner', { expectedOwnerRevision: 2 }, 'EDITOR_REVISION_CONFLICT');
    refuse(
      'foreign',
      { source: { ...source, assemblyId: 'assembly', timelineId: original.timelineId } },
      'EDITOR_SCOPE_MISMATCH',
    );
    edit(h, original.timelineId, [
      {
        kind: 'trim',
        clipId: document(h, original.timelineId).clips[0]!.id,
        edge: 'out',
        sourceInPTS: '0',
        sourceOutPTS: '150',
        rippleTrackIds: document(h, original.timelineId).tracks.map((t) => t.id),
      },
    ]);
    refuse('stale_source', { source }, 'EDITOR_REVISION_CONFLICT');
    expect(duplicateCut(h, 'stable_copy', original, { source })).toEqual(copy);
    h.run(
      "UPDATE studio_imported_assets SET revision=revision+1,archived_at='2026-10-19T00:00:00.000Z' WHERE id='asset_video'",
    );
    const before = h.snapshot();
    expect(() => duplicateCut(h, 'ineligible', original)).toThrowError(
      expect.objectContaining({
        code: 'EDITOR_SOURCE_UNAVAILABLE',
        affectedIds: expect.arrayContaining([expect.any(String)]),
      }),
    );
    expect(h.snapshot()).toEqual(before);
  });
  it('refuses a pre-existing derived identity atomically', async () => {
    const h = await fixture(),
      original = createCut(h, 'collision_original');
    const id = 'assembly_' + editorHash(['collision', 'assembly', 'copy']).slice(0, 48);
    h.store.editorCreate(
      {
        ...h.base,
        kind: 'assembly',
        id,
        commandId: 'seed_collision',
        ownerId: 'owner',
        expectedOwnerRevision: 1,
        title: 'Collision',
      },
      'corr',
    );
    const before = h.snapshot();
    expect(() => duplicateCut(h, 'collision', original)).toThrowError(
      expect.objectContaining({ code: 'EDITOR_REVISION_CONFLICT', affectedIds: [id] }),
    );
    expect(h.snapshot()).toEqual(before);
  });
  it('does not read or parse 200 unrelated history documents when duplicating', async () => {
    const h = await fixture(),
      original = createCut(h, 'bounded_original');
    h.store.editorCreate(
      {
        ...h.base,
        kind: 'owner',
        id: 'unrelated_owner',
        commandId: 'unrelated_owner',
        workspaceId: 'workspace',
        contentId: h.content.id,
        scope: 'scene',
        sceneOrder: 1,
        shotId: null,
      },
      'corr',
    );
    h.store.editorCreate(
      {
        ...h.base,
        kind: 'assembly',
        id: 'unrelated_assembly',
        commandId: 'unrelated_assembly',
        ownerId: 'unrelated_owner',
        expectedOwnerRevision: 1,
        title: 'Unrelated',
      },
      'corr',
    );
    h.store.editorCreate(
      {
        ...h.base,
        kind: 'timeline',
        id: 'unrelated_timeline',
        commandId: 'unrelated_timeline',
        assemblyId: 'unrelated_assembly',
        expectedAssemblyRevision: 1,
        document: emptyEditorDocument(),
      },
      'corr',
    );
    const unrelated = h.db
      .prepare('SELECT id FROM studio_timelines WHERE assembly_id=?')
      .get('unrelated_assembly')!;
    const text = JSON.stringify({ ...emptyEditorDocument(), unrelatedHistorySentinel: true });
    for (let revision = 2; revision <= 201; revision++)
      h.run(
        'INSERT INTO studio_timeline_revisions(timeline_id,revision,assembly_id,assembly_revision,document_json,document_digest,created_at) VALUES (?,?,?,?,?,?,?)',
        unrelated.id as string,
        revision,
        'unrelated_assembly',
        1,
        text,
        editorHash(text),
        '2026-10-20T00:00:00.000Z',
      );
    const parse = vi.spyOn(JSON, 'parse');
    try {
      expect(duplicateCut(h, 'bounded_copy', original).timelineId).toBeTruthy();
      expect(
        parse.mock.calls.filter(([value]) => value.includes('unrelatedHistorySentinel')),
      ).toHaveLength(0);
    } finally {
      parse.mockRestore();
    }
    // The same derived track in the owner's own revision remains a refusal.
    const collisionId =
      'tracks_' +
      editorHash([
        'bounded_collision',
        'tracks',
        document(h, original.timelineId).tracks[0]!.id,
      ]).slice(0, 48);
    const doc = document(h, original.timelineId);
    doc.tracks[0]!.id = collisionId;
    h.run(
      'INSERT INTO studio_timeline_revisions(timeline_id,revision,assembly_id,assembly_revision,document_json,document_digest,created_at) VALUES (?,?,?,?,?,?,?)',
      original.timelineId,
      100,
      original.assemblyId,
      1,
      JSON.stringify(doc),
      editorHash(doc),
      '2026-10-20T00:00:00.000Z',
    );
    expect(() => duplicateCut(h, 'bounded_collision', original)).toThrowError(
      expect.objectContaining({ code: 'EDITOR_REVISION_CONFLICT', affectedIds: [collisionId] }),
    );
  });
  it('Scene r2 and source pins stay frozen through shot r3/r4, duplicate and history until updateFromShot', async () => {
    const h = await fixture(),
      original = createCut(h, 'parent_original');
    h.store.editorCreate(
      {
        ...h.base,
        kind: 'owner',
        id: 'scene_owner',
        commandId: 'scene_owner',
        workspaceId: 'workspace',
        contentId: h.content.id,
        scope: 'scene',
        sceneOrder: 1,
        shotId: null,
      },
      'corr',
    );
    h.store.editorCreate(
      {
        ...h.base,
        kind: 'assembly',
        id: 'scene',
        commandId: 'scene',
        ownerId: 'scene_owner',
        expectedOwnerRevision: 1,
        title: 'Scene',
      },
      'corr',
    );
    h.store.editorCreate(
      {
        ...h.base,
        kind: 'timeline',
        id: 'scene_timeline',
        commandId: 'scene_timeline',
        assemblyId: 'scene',
        expectedAssemblyRevision: 1,
        document: emptyEditorDocument(),
      },
      'corr',
    );
    const child = {
      assemblyId: original.assemblyId,
      assemblyRevision: 1,
      timelineId: original.timelineId,
      timelineRevision: 2,
    };
    edit(h, 'scene_timeline', [
      {
        kind: 'insertAssemblyRevision',
        child,
        destinationFrame: '0',
        targetTracks: document(h, original.timelineId).tracks.map((t, i) => ({
          childTrackId: t.id,
          order: i,
        })),
      },
    ]);
    h.store.editorRootCommand(
      {
        ...person,
        kind: 'setActiveAssembly',
        commandId: 'active_original',
        ownerId: 'owner',
        expectedOwnerRevision: 1,
        assemblyId: original.assemblyId,
        expectedAssemblyRevision: 1,
      },
      'corr',
    );
    const foreignBefore = h.snapshot();
    expect(() =>
      duplicateCut(h, 'foreign_owner', original, { ownerId: 'scene_owner' }),
    ).toThrowError(expect.objectContaining({ code: 'EDITOR_SCOPE_MISMATCH' }));
    expect(h.snapshot()).toEqual(foreignBefore);
    const scene = read(h, 'scene_timeline'),
      owner = h.store.editorRead({ kind: 'owner', id: 'owner' });
    const clip = document(h, original.timelineId).clips[0]!;
    for (const out of ['240', '180'])
      edit(h, original.timelineId, [
        {
          kind: 'trim',
          clipId: clip.id,
          edge: 'out',
          sourceInPTS: '0',
          sourceOutPTS: out,
          rippleTrackIds: [clip.trackId],
        },
      ]);
    expect(read(h, original.timelineId).revision).toBe(4);
    duplicateCut(h, 'parent_copy', original, { expectedOwnerRevision: 2 });
    edit(h, original.timelineId, [{ kind: 'undo' }]);
    edit(h, original.timelineId, [{ kind: 'redo' }]);
    expect(read(h, 'scene_timeline')).toEqual(scene);
    expect(h.store.editorRead({ kind: 'owner', id: 'owner' })).toEqual(owner);
    expect(document(h, 'scene_timeline').compositionGroups[0]!.childTimelineRevision).toBe(2);
    expect(document(h, 'scene_timeline').clips[0]).toMatchObject({
      segmentRevision: 1,
      sourceOutPTS: '300',
    });
    const group = document(h, 'scene_timeline').compositionGroups[0]!;
    edit(h, 'scene_timeline', [
      {
        kind: 'updateFromShot',
        compositionGroupId: group.id,
        oldChild: child,
        newChild: { ...child, timelineRevision: read(h, original.timelineId).revision },
      },
    ]);
    expect(document(h, 'scene_timeline').compositionGroups[0]!.childTimelineRevision).toBe(
      read(h, original.timelineId).revision,
    );
  });
  it('positive control: create plus one trim command faithfully copies a trimmed current segment', async () => {
    const h = await fixture();
    const original = createCut(h, 'original');
    const clip = document(h, original.timelineId).clips[0]!;
    edit(h, original.timelineId, [
      {
        kind: 'trim',
        clipId: clip.id,
        edge: 'out',
        sourceInPTS: '0',
        sourceOutPTS: '150',
        rippleTrackIds: [clip.trackId],
      },
    ]);
    const before = read(h, original.timelineId);
    const copy = createCut(h, 'copy');
    const newClip = document(h, copy.timelineId).clips[0]!;
    edit(h, copy.timelineId, [
      {
        kind: 'trim',
        clipId: newClip.id,
        edge: 'out',
        sourceInPTS: '0',
        sourceOutPTS: '150',
        rippleTrackIds: [newClip.trackId],
      },
    ]);
    expect(document(h, copy.timelineId).clips[0]).toMatchObject({
      segmentId: 'segment_video',
      segmentRevision: 1,
      sourceInPTS: '0',
      sourceOutPTS: '150',
      startFrame: '0',
      durationFrames: '150',
    });
    expect(read(h, original.timelineId)).toEqual(before);
  });

  it('G1: duplicates an empty cut with its tracks/output, and fresh-copy undo stays at that copy', async () => {
    const h = await fixture();
    const original = createCut(h, 'original_empty');
    const clip = document(h, original.timelineId).clips[0]!;
    edit(h, original.timelineId, [
      {
        kind: 'rippleDelete',
        clipIds: [clip.id],
        linkedClipIds: [clip.id],
        trackIds: [clip.trackId],
        startFrame: '0',
        endFrame: '300',
      },
    ]);
    const before = read(h, original.timelineId);
    const copy = duplicateCut(h, 'copy_empty', original);
    const d = document(h, copy.timelineId);
    expect(d.clips).toEqual([]);
    expect(d.tracks).toHaveLength(1);
    expect(d.output).toEqual(document(h, original.timelineId).output);
    edit(h, copy.timelineId, [{ kind: 'undo' }]);
    expect(document(h, copy.timelineId)).toEqual(d);
    expect(read(h, original.timelineId)).toEqual(before);
  });

  it('G2: duplicates the original r1 segment pin and range after the segment head moved to r2', async () => {
    const h = await fixture();
    const original = createCut(h, 'original_old_pin');
    h.store.editorRootCommand(
      {
        ...person,
        kind: 'reviseSegment',
        commandId: 'revise_source_segment',
        segmentId: 'segment_video',
        expectedSegmentRevision: 1,
        sourceId: 'source_video',
        probeProfileDigest: editorFixtureDigest,
        sha256: editorFixtureDigest,
        inPTS: '30',
        outPTS: '180',
        timebase: { num: 1, den: 30 },
        streams: [0],
      },
      'rework_gap_probe',
    );
    const before = read(h, original.timelineId);
    expect(document(h, original.timelineId).clips[0]).toMatchObject({
      segmentRevision: 1,
      sourceInPTS: '0',
      sourceOutPTS: '300',
    });
    const copy = duplicateCut(h, 'copy_old_pin', original);
    expect(document(h, copy.timelineId).clips[0]).toMatchObject({
      segmentId: 'segment_video',
      segmentRevision: 1,
      sourceInPTS: '0',
      sourceOutPTS: '300',
      durationFrames: '300',
    });
    const filled = document(h, copy.timelineId);
    edit(h, copy.timelineId, [{ kind: 'undo' }]);
    expect(document(h, copy.timelineId)).toEqual(filled);
    expect(read(h, original.timelineId)).toEqual(before);
  });
});
