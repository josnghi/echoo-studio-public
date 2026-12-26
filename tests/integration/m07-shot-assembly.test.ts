import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { startStudio } from '../../apps/control-plane/src/studio';
import type {
  EditorCommandResult,
  EditorProbe,
  EditorRootCommand,
  TimelineDocumentV1,
} from '../../packages/contracts/src/studio-editor';
import type { RunningLoopbackServer } from '../../packages/loopback-transport/src/server/index';
import { commandFixture, seedEditorTake, type CommandFixture } from '../helpers/editor-commands';
import {
  editorFixtureDigest as digest,
  editorFixtureProbe,
  emptyEditorDocument,
} from '../helpers/editor';
import { FakeMediaTooling } from '../helpers/media-tooling';
import { rawLoopbackRequest } from '../helpers/studio';

/**
 * M07 2b-i: "Tạo bản dựng shot" is one atomic root command, and the library read model lists the
 * content's scenes, shots, takes, segments and cuts. Every refusal writes nothing.
 */
type ShotCut = Extract<EditorRootCommand, { kind: 'createShotAssemblyFromSegments' }>;
const cleanup: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

const person = { schemaVersion: 1 as const, actorKind: 'person' as const };
function unsupportedProbe(): EditorProbe {
  return {
    profileDigest: digest,
    resultDigest: 'd'.repeat(64),
    toolDigest: 'c'.repeat(64),
    evidence: 'trusted_fixture',
    status: 'unsupported',
    containerDuration: null,
    streams: [
      {
        index: 0,
        kind: 'video',
        originPTS: null,
        timebase: { num: 1, den: 30 },
        endPTS: null,
        framePTS: [],
        keyframePTS: [],
        indexRef: null,
        durationEvidence: 'unknown',
      },
    ],
  };
}

async function fixture(options: Parameters<typeof commandFixture>[0] = {}) {
  const h = await commandFixture(options);
  cleanup.push(() => h.close());
  for (const key of ['a', 'b', 'c']) {
    seedEditorTake(h, key);
    h.store.editorCreate(
      {
        ...h.base,
        kind: 'generatedSource',
        commandId: `register_${key}`,
        id: `src_${key}`,
        workspaceId: 'workspace',
        ownerId: 'owner',
        assetId: `take_${key}`,
        sha256: digest,
        probe: key === 'c' ? unsupportedProbe() : editorFixtureProbe('video'),
      },
      'corr',
    );
  }
  return h;
}
function segment(h: CommandFixture, id: string, source: string, inPTS: string, outPTS: string) {
  return h.store.editorCreate(
    {
      ...h.base,
      actorKind: 'person',
      kind: 'segment',
      commandId: `create_${id}`,
      id,
      ownerId: 'owner',
      sourceId: source,
      probeProfileDigest: digest,
      sha256: digest,
      inPTS,
      outPTS,
      timebase: { num: 1, den: 30 },
      streams: [0],
    },
    'corr',
  );
}
function threeRanges(h: CommandFixture) {
  segment(h, 'seg_a1', 'src_a', '0', '90');
  segment(h, 'seg_b1', 'src_b', '30', '120');
  segment(h, 'seg_a2', 'src_a', '150', '240');
}
function shotCut(overrides: Partial<ShotCut> = {}): ShotCut {
  return {
    ...person,
    kind: 'createShotAssemblyFromSegments',
    commandId: 'cut_one',
    ownerId: 'owner',
    expectedOwnerRevision: 1,
    title: 'Bản dựng shot 1',
    output: emptyEditorDocument().output,
    segments: [
      { segmentId: 'seg_a1', segmentRevision: 1 },
      { segmentId: 'seg_b1', segmentRevision: 1 },
      { segmentId: 'seg_a2', segmentRevision: 1 },
    ],
    ...overrides,
  };
}
const document = (h: CommandFixture, timelineId: string, revision?: number) =>
  h.store.editorRead({
    kind: 'timeline',
    id: timelineId,
    ...(revision === undefined ? {} : { revision }),
  })!.data.document as TimelineDocumentV1;
const count = (h: CommandFixture, sql: string, ...args: string[]) =>
  (h.db.prepare(sql).get(...args) as { n: number }).n;
function noWrite(h: CommandFixture, call: () => unknown, code: string, ids?: string[]) {
  const before = h.snapshot();
  let caught: unknown;
  try {
    call();
  } catch (error) {
    caught = error;
  }
  expect(caught).toMatchObject({ code, ...(ids ? { affectedIds: ids } : {}) });
  expect(h.snapshot()).toEqual(before);
}
function expectOneCompleteCut(h: CommandFixture, response: EditorCommandResult) {
  const cut = response.shotAssembly!;
  expect(count(h, 'SELECT count(*) n FROM studio_assemblies WHERE id=?', cut.assemblyId)).toBe(1);
  expect(
    count(h, "SELECT count(*) n FROM studio_assemblies WHERE owner_id='owner' AND id<>'assembly'"),
  ).toBe(1);
  expect(h.store.editorRead({ kind: 'timeline', id: cut.timelineId })!.revision).toBe(2);
  expect(
    count(h, 'SELECT count(*) n FROM studio_edit_history WHERE timeline_id=?', cut.timelineId),
  ).toBe(1);
  expect(
    count(
      h,
      'SELECT count(*) n FROM studio_timeline_revision_sources WHERE timeline_id=? AND timeline_revision=2',
      cut.timelineId,
    ),
  ).toBe(3);
  expect(
    count(h, 'SELECT count(*) n FROM studio_edit_receipts WHERE command_id=?', cut.editCommandId),
  ).toBe(1);
  expect(
    count(h, 'SELECT count(*) n FROM studio_edit_receipts WHERE command_id=?', response.commandId),
  ).toBe(1);
}

describe('M07 2b-i createShotAssemblyFromSegments', () => {
  it('allows the same segment twice with distinct per-index clip ids and immutable pins', async () => {
    const h = await fixture();
    threeRanges(h);
    const request = shotCut({
      segments: [
        { segmentId: 'seg_a1', segmentRevision: 1 },
        { segmentId: 'seg_a1', segmentRevision: 1 },
      ],
    });
    const response = h.store.editorRootCommand(request, 'corr');
    const cut = response.shotAssembly!;
    const clips = document(h, cut.timelineId).clips;
    expect(clips).toHaveLength(2);
    expect(clips[0]!.id).not.toBe(clips[1]!.id);
    expect(
      clips.map((c) => [
        c.segmentId,
        c.segmentRevision,
        c.sourceInPTS,
        c.sourceOutPTS,
        c.startFrame,
      ]),
    ).toEqual([
      ['seg_a1', 1, '0', '90', '0'],
      ['seg_a1', 1, '0', '90', '90'],
    ]);
    const before = h.snapshot();
    expect(h.store.editorRootCommand(request, 'corr')).toEqual(response);
    expect(h.snapshot()).toEqual(before);
    noWrite(
      h,
      () => h.store.editorRootCommand({ ...request, title: 'different' }, 'corr'),
      'EDITOR_COMMAND_ID_REUSED',
    );
  });
  it('builds one cut from three ranges across two takes in one command, with every pin', async () => {
    const h = await fixture();
    threeRanges(h);
    const response = h.store.editorRootCommand(shotCut(), 'corr');
    expect(response).toMatchObject({
      kind: 'createShotAssemblyFromSegments',
      revision: 1,
      shotAssembly: { timelineRevision: 2 },
    });
    expectOneCompleteCut(h, response);
    const cut = response.shotAssembly!;
    // Revision 1 is the empty document; revision 2 is the populated cut, in the bin's order.
    expect(document(h, cut.timelineId, 1).clips).toEqual([]);
    const clips = document(h, cut.timelineId).clips;
    expect(
      clips.map((c) => [
        c.segmentId,
        c.sourceInPTS,
        c.sourceOutPTS,
        c.startFrame,
        c.durationFrames,
      ]),
    ).toEqual([
      ['seg_a1', '0', '90', '0', '90'],
      ['seg_b1', '30', '120', '90', '90'],
      ['seg_a2', '150', '240', '180', '90'],
    ]);
    expect(clips.map((c) => c.id)).toEqual(cut.clipIds);
    const pins = h.store.editorRead({ kind: 'timeline', id: cut.timelineId })!.data
      .sourcePins as Array<{ segment_id: string; source_id: string }>;
    expect(pins.map((p) => p.source_id).sort()).toEqual(['src_a', 'src_a', 'src_b']);
    // The same request replays the receipt and writes nothing.
    const before = h.snapshot();
    expect(h.store.editorRootCommand(shotCut(), 'corr')).toEqual(response);
    expect(h.snapshot()).toEqual(before);
    // The same id with another body is refused.
    noWrite(
      h,
      () => h.store.editorRootCommand(shotCut({ title: 'Khác' }), 'corr'),
      'EDITOR_COMMAND_ID_REUSED',
    );
  });

  it('is one undo item and never overwrites an existing cut', async () => {
    const h = await fixture();
    threeRanges(h);
    const first = h.store.editorRootCommand(shotCut(), 'corr').shotAssembly!;
    const second = h.store.editorRootCommand(
      shotCut({ commandId: 'cut_two', segments: [{ segmentId: 'seg_b1', segmentRevision: 1 }] }),
      'corr',
    ).shotAssembly!;
    expect(second.assemblyId).not.toBe(first.assemblyId);
    expect(document(h, first.timelineId).clips).toHaveLength(3);
    const ordinals = h.db
      .prepare("SELECT ordinal FROM studio_assemblies WHERE owner_id='owner' ORDER BY ordinal")
      .all() as Array<{ ordinal: number }>;
    expect(ordinals.map((o) => o.ordinal)).toEqual([1, 2, 3]);
    const head = h.store.editorRead({ kind: 'timeline', id: first.timelineId })!;
    const undo = h.store.editorCommand(
      {
        ...person,
        commandId: 'undo_cut',
        timelineId: first.timelineId,
        expectedTimelineRevision: head.revision,
        expectedHistoryCursorId: head.data.history_cursor_id as string,
        operations: [{ kind: 'undo' }],
      },
      'corr',
    );
    expect(undo.historyCursorId).toBeNull();
    expect(document(h, first.timelineId).clips).toEqual([]);
    noWrite(
      h,
      () =>
        h.store.editorCommand(
          {
            ...person,
            commandId: 'undo_again',
            timelineId: first.timelineId,
            expectedTimelineRevision: undo.revision,
            expectedHistoryCursorId: null,
            operations: [{ kind: 'undo' }],
          },
          'corr',
        ),
      'EDITOR_HISTORY_CONFLICT',
    );
  });

  for (const point of ['beforeCommit', 'afterCommit'] as const)
    it(`a ${point} crash then the identical request gives exactly one complete cut`, async () => {
      const h = await fixture();
      threeRanges(h);
      const before = h.snapshot();
      h.reopen({
        editorBarrierForTesting: (p) => {
          if (p === point) throw new Error(`crash_${point}`);
        },
      });
      expect(() => h.store.editorRootCommand(shotCut(), 'corr')).toThrow(`crash_${point}`);
      if (point === 'beforeCommit') expect(h.snapshot()).toEqual(before);
      const committed = point === 'afterCommit' ? h.snapshot() : undefined;
      h.reopen();
      const response = h.store.editorRootCommand(shotCut(), 'corr');
      if (committed) expect(h.snapshot()).toEqual(committed);
      expectOneCompleteCut(h, response);
      expect(h.store.editorRootCommand(shotCut(), 'corr')).toEqual(response);
    });

  it('refuses stale, archived, foreign, out-of-scope and empty inputs without writing', async () => {
    const h = await fixture();
    threeRanges(h);
    noWrite(
      h,
      () => h.store.editorRootCommand(shotCut({ expectedOwnerRevision: 2 }), 'corr'),
      'EDITOR_REVISION_CONFLICT',
      ['owner'],
    );
    noWrite(
      h,
      () =>
        h.store.editorRootCommand(
          shotCut({ segments: [{ segmentId: 'seg_a1', segmentRevision: 2 }] }),
          'corr',
        ),
      'EDITOR_NOT_FOUND',
    );
    h.store.editorRootCommand(
      {
        ...person,
        commandId: 'revise_a1',
        kind: 'reviseSegment',
        segmentId: 'seg_a1',
        expectedSegmentRevision: 1,
        sourceId: 'src_a',
        probeProfileDigest: digest,
        sha256: digest,
        inPTS: '0',
        outPTS: '60',
        timebase: { num: 1, den: 30 },
        streams: [0],
      },
      'corr',
    );
    // A second tab built from revision 1 after the first tab revised it: a conflict, not a pin.
    noWrite(h, () => h.store.editorRootCommand(shotCut(), 'corr'), 'EDITOR_REVISION_CONFLICT', [
      'seg_a1',
    ]);
    h.store.editorRootCommand(
      {
        ...person,
        commandId: 'archive_b1',
        kind: 'archiveSegment',
        segmentId: 'seg_b1',
        expectedSegmentRevision: 1,
      },
      'corr',
    );
    noWrite(
      h,
      () =>
        h.store.editorRootCommand(
          shotCut({ segments: [{ segmentId: 'seg_b1', segmentRevision: 2 }] }),
          'corr',
        ),
      'EDITOR_ARCHIVED',
    );
    // A segment of the scene owner is not this shot's segment.
    h.store.editorCreate(
      {
        ...h.base,
        kind: 'owner',
        commandId: 'scene_owner',
        id: 'scene_owner',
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
        actorKind: 'person',
        kind: 'segment',
        commandId: 'scene_segment',
        id: 'scene_segment',
        ownerId: 'scene_owner',
        sourceId: 'src_a',
        probeProfileDigest: digest,
        sha256: digest,
        inPTS: '0',
        outPTS: '30',
        timebase: { num: 1, den: 30 },
        streams: [0],
      },
      'corr',
    );
    noWrite(
      h,
      () =>
        h.store.editorRootCommand(
          shotCut({ segments: [{ segmentId: 'scene_segment', segmentRevision: 1 }] }),
          'corr',
        ),
      'EDITOR_SCOPE_MISMATCH',
      ['scene_segment'],
    );
    noWrite(
      h,
      () =>
        h.store.editorRootCommand(
          shotCut({
            ownerId: 'scene_owner',
            segments: [{ segmentId: 'scene_segment', segmentRevision: 1 }],
          }),
          'corr',
        ),
      'EDITOR_SCOPE_MISMATCH',
      ['scene_owner'],
    );
    noWrite(
      h,
      () => h.store.editorRootCommand(shotCut({ segments: [] }), 'corr'),
      'EDITOR_DOCUMENT_INVALID',
    );
  });
});

describe('M07 2b-i negative controls on the Chọn footage commands', () => {
  it('refuses a cross-content take, out-of-bounds ranges, stale choices and unverified sources', async () => {
    const h = await fixture();
    const other = await h.app.studioWorkspaceContentsCreate({
      projectId: h.project.projectId,
      contentDate: '2026-10-17',
      title: 'Other content',
      format: { kind: 'video', aspect: '9:16', duration: '8s', resolution: '720p' },
    });
    seedEditorTake(h, 'foreign');
    h.run(
      'UPDATE studio_generation_targets SET content_id=? WHERE job_id=?',
      other.id,
      'job_foreign',
    );
    noWrite(
      h,
      () =>
        h.store.editorRootCommand(
          {
            ...person,
            commandId: 'choose_foreign',
            kind: 'chooseTake',
            ownerId: 'owner',
            assetId: 'take_foreign',
            sha256: digest,
            expectedChoiceRevision: 0,
          },
          'corr',
        ),
      'EDITOR_SCOPE_MISMATCH',
    );
    noWrite(h, () => segment(h, 'too_long', 'src_a', '0', '301'), 'EDITOR_RANGE_INVALID');
    noWrite(h, () => segment(h, 'empty', 'src_a', '30', '30'), 'EDITOR_RANGE_INVALID');
    noWrite(
      h,
      () => segment(h, 'unverified', 'src_c', '0', '30'),
      'EDITOR_PROBE_UNSUPPORTED_TIMING',
    );
    noWrite(
      h,
      () =>
        h.store.editorRootCommand(
          {
            ...person,
            commandId: 'choose_stale',
            kind: 'chooseTake',
            ownerId: 'owner',
            assetId: 'take_a',
            sha256: digest,
            expectedChoiceRevision: 1,
          },
          'corr',
        ),
      'EDITOR_REVISION_CONFLICT',
    );
    const chosen = h.store.editorRootCommand(
      {
        ...person,
        commandId: 'choose_a',
        kind: 'chooseTake',
        ownerId: 'owner',
        assetId: 'take_a',
        sha256: digest,
        expectedChoiceRevision: 0,
      },
      'corr',
    );
    expect(chosen).toMatchObject({ kind: 'chooseTake', revision: 1 });
  });

  it('replaces a take keeping position and duration, and refuses a short replacement', async () => {
    const h = await fixture();
    threeRanges(h);
    segment(h, 'seg_b_long', 'src_b', '200', '300');
    segment(h, 'seg_b_short', 'src_b', '0', '60');
    const cut = h.store.editorRootCommand(shotCut(), 'corr').shotAssembly!;
    const head = () => h.store.editorRead({ kind: 'timeline', id: cut.timelineId })!;
    const replace = (commandId: string, segmentId: string, sourceInPTS: string) =>
      h.store.editorCommand(
        {
          ...person,
          commandId,
          timelineId: cut.timelineId,
          expectedTimelineRevision: head().revision,
          expectedHistoryCursorId: head().data.history_cursor_id as string,
          operations: [
            {
              kind: 'replaceTake',
              clipId: cut.clipIds[1]!,
              segmentId,
              segmentRevision: 1,
              sourceInPTS,
              preservePositionAndDuration: true,
            },
          ],
        },
        'corr',
      );
    noWrite(h, () => replace('replace_short', 'seg_b_short', '0'), 'EDITOR_REPLACEMENT_TOO_SHORT');
    replace('replace_long', 'seg_b_long', '200');
    const clip = document(h, cut.timelineId).clips[1]!;
    expect([clip.id, clip.segmentId, clip.sourceInPTS, clip.sourceOutPTS]).toEqual([
      cut.clipIds[1],
      'seg_b_long',
      '200',
      '290',
    ]);
    expect([clip.startFrame, clip.durationFrames]).toEqual(['90', '90']);
  });

  it('sets the active cut by CAS', async () => {
    const h = await fixture();
    threeRanges(h);
    const cut = h.store.editorRootCommand(shotCut(), 'corr').shotAssembly!;
    const set = (commandId: string, expectedOwnerRevision: number) =>
      h.store.editorRootCommand(
        {
          ...person,
          commandId,
          kind: 'setActiveAssembly',
          ownerId: 'owner',
          expectedOwnerRevision,
          assemblyId: cut.assemblyId,
          expectedAssemblyRevision: 1,
        },
        'corr',
      );
    expect(set('active_one', 1)).toMatchObject({ kind: 'setActiveAssembly', revision: 2 });
    noWrite(h, () => set('active_stale', 1), 'EDITOR_REVISION_CONFLICT');
    expect(h.store.editorLibrary(h.content.id).scenes[0]!.shots[0]!.owner).toEqual({
      ownerId: 'owner',
      revision: 2,
      activeAssemblyId: cut.assemblyId,
    });
  });
});

describe('M07 2b-i library read model', () => {
  it('lists scenes, shots, takes with their probes, segments, choice and cuts, and writes nothing', async () => {
    const h = await fixture();
    threeRanges(h);
    seedEditorTake(h, 'quarantined');
    h.run(
      "INSERT INTO acquisition_corrections(id,job_id,asset_id,correction,reason,evidence_json,recorded_by,recorded_at) VALUES ('fix','job_quarantined','take_quarantined','acquisition_invalidated','test','{}','test','2026-10-16T00:00:00.000Z')",
    );
    const cut = h.store.editorRootCommand(shotCut(), 'corr').shotAssembly!;
    const before = h.snapshot();
    const library = h.store.editorLibrary(h.content.id);
    expect(h.snapshot()).toEqual(before);
    expect(library).toMatchObject({
      contractVersion: 1,
      contentId: h.content.id,
      projectId: h.project.projectId,
      workspaceId: 'workspace',
      filmOwner: null,
    });
    expect(library.scenes).toHaveLength(1);
    const scene = library.scenes[0]!;
    expect(scene).toMatchObject({ sceneOrder: 1, targetSeconds: 8, owner: null });
    const shot = scene.shots[0]!;
    expect(shot).toMatchObject({
      key: 'legacy_primary',
      shotId: null,
      targetSeconds: 8,
      owner: { ownerId: 'owner', revision: 1, activeAssemblyId: null },
      choice: null,
    });
    expect(shot.takes.map((t) => [t.assetId, t.available, t.unavailableReason])).toEqual([
      ['take_a', true, null],
      ['take_b', true, null],
      ['take_c', true, null],
      ['take_quarantined', false, 'quarantined'],
    ]);
    expect(shot.takes[0]!.source).toEqual({
      sourceId: 'src_a',
      probes: [
        {
          profileDigest: digest,
          evidence: 'trusted_fixture',
          status: 'supported',
          unsupportedReason: null,
          video: { endPTS: '300', timebase: { num: 1, den: 30 }, frameCount: 300, fps: null },
        },
      ],
    });
    expect(shot.takes[2]!.source!.probes[0]).toMatchObject({ status: 'unsupported', video: null });
    expect(shot.takes[3]!.source).toBeNull();
    expect(shot.segments.map((s) => [s.segmentId, s.assetId, s.inPTS, s.outPTS])).toEqual([
      ['segment_video', 'asset_video', '0', '300'],
      ['segment_audio', 'asset_audio', '0', '480000'],
      ['seg_a1', 'take_a', '0', '90'],
      ['seg_b1', 'take_b', '30', '120'],
      ['seg_a2', 'take_a', '150', '240'],
    ]);
    const shotCutView = shot.assemblies.find((a) => a.assemblyId === cut.assemblyId)!;
    expect(shotCutView).toMatchObject({
      createdBy: 'shot_cut',
      ordinal: 2,
      timelineRevision: 2,
      durationFrames: '270',
      fps: { num: 30, den: 1 },
    });
    expect(shotCutView.clips.map((c) => c.segmentId)).toEqual(['seg_a1', 'seg_b1', 'seg_a2']);
    expect(shot.assemblies.find((a) => a.assemblyId === 'assembly')).toMatchObject({
      createdBy: 'manual',
    });
    expect(() => h.store.editorLibrary('missing_content')).toThrow('EDITOR_NOT_FOUND');
  });
});

describe('M07 2b-i transport surface', () => {
  const servers: RunningLoopbackServer[] = [];
  const roots: string[] = [];
  afterEach(async () => {
    for (const server of servers.splice(0)) await server.close();
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });
  it('reads the library over loopback and keeps registration a browser-principal local route', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'echoo-m07-2b-'));
    roots.push(root);
    const webRoot = path.join(root, 'web');
    mkdirSync(webRoot);
    writeFileSync(path.join(webRoot, 'index.html'), '<!doctype html><title>t</title>');
    const tooling = new FakeMediaTooling();
    const access: string[] = [];
    const server = await startStudio({
      stateRoot: path.join(root, 'state'),
      webRoot,
      port: 0,
      worker: { pollMilliseconds: 5, leaseMilliseconds: 1_000 },
      adapter: { stepDelayMilliseconds: 1 },
      mediaToolingForTesting: tooling,
      mediaAccessForTesting: (operation) => access.push(operation),
    });
    servers.push(server);
    const session = await rawLoopbackRequest(server, { path: '/__echoo/ui/session' });
    const cookie = session.headers['set-cookie']![0]!.split(';', 1)[0]!;
    const csrf = (JSON.parse(session.body) as { csrfToken: string }).csrfToken;
    const origin = `http://127.0.0.1:${String(server.port)}`;
    const headers = { Cookie: cookie, Origin: origin, 'X-Echoo-CSRF': csrf };
    const api = async (op: string, input: unknown) =>
      JSON.parse(
        (
          await rawLoopbackRequest(server, {
            path: `/__echoo/api/v1/${op}`,
            method: 'POST',
            headers,
            body: JSON.stringify({ contractVersion: 1, requestId: 'corr_2b', input }),
          })
        ).body,
      ) as { ok: boolean; data: Record<string, unknown>; error?: { code: string } };
    const project = await api('studioWorkspacesCreate', {
      name: 'Dựng phim HTTP',
      description: '',
      providerLink: null,
    });
    const content = await api('studioWorkspaceContentsCreate', {
      projectId: project.data.projectId,
      contentDate: '2026-10-18',
      title: 'Chuyến đi biển',
      format: { kind: 'video', aspect: '9:16', duration: '8s', resolution: '720p' },
    });
    const library = await api('studioEditorLibrary', { contentId: content.data.id });
    expect(library).toMatchObject({
      ok: true,
      data: { contractVersion: 1, contentId: content.data.id, workspaceId: null },
    });
    expect((await api('studioEditorLibrary', { contentId: 'bad id' })).ok).toBe(false);
    const local = (headersFor: Record<string, string>, input: unknown) =>
      rawLoopbackRequest(server, {
        path: '/__echoo/local/v1/media/register-source',
        method: 'POST',
        headers: headersFor,
        body: JSON.stringify(input),
      }).then((r) => ({
        status: r.status,
        body: JSON.parse(r.body) as { error: { code: string } },
      }));
    const input = {
      schemaVersion: 1,
      commandId: 'register_http',
      id: 'source_http',
      expectedRevision: 0,
      actorKind: 'person',
      workspaceId: 'workspace_http',
      ownerId: 'owner_http',
      assetId: 'asset_missing',
    };
    const bearer = await local({ ...headers, Authorization: 'Bearer service-token' }, input);
    expect(bearer).toMatchObject({
      status: 403,
      body: { error: { code: 'LOCAL_ACTION_PRINCIPAL_REJECTED' } },
    });
    const noCsrf = await local({ Cookie: cookie, Origin: origin }, input);
    expect(noCsrf.status).toBe(403);
    expect(access).toEqual([]);
    // An unknown asset is refused by the application before any tool runs.
    const missing = await local(headers, input);
    expect(missing).toMatchObject({
      status: 400,
      body: { error: { code: 'EDITOR_SOURCE_UNAVAILABLE' } },
    });
    expect(access).toEqual(['register-source']);
    expect(tooling.calls).toEqual([]);
  });
});
