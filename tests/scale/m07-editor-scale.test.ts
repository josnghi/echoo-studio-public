import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { cpus, hostname, release } from 'node:os';
import { performance } from 'node:perf_hooks';
import { afterEach, describe, expect, it } from 'vitest';
import type { EditorCommand, TimelineDocumentV1 } from '../../packages/contracts/src/studio-editor';
import { editorCanonical } from '../../packages/persistence/src/studio-editor';
import { validateTimelineDocument } from '../../packages/domain/src/editor';
import {
  commandFixture,
  coreDocument,
  insertOperation,
  setupOperations,
  type CommandFixture,
} from '../helpers/editor-commands';
import { editorFixtureDigest as digest, emptyEditorDocument } from '../helpers/editor';
import { editorProbeSchema } from '../../packages/contracts/src/studio-editor';

// Cowork 1b-ii-b L2: the scale measurement runs under its own command (`npm run test:scale`), outside
// the default integration run, with its original 30 s limit unchanged.
describe('M07 editor command scale', () => {
  const cleanup: Array<() => void> = [];
  afterEach(() => {
    for (const close of cleanup.splice(0).reverse()) close();
  });
  async function fixture(options: Parameters<typeof commandFixture>[0] = {}) {
    const h = await commandFixture(options);
    cleanup.push(() => h.close());
    return h;
  }
  const document = (h: CommandFixture) => h.head().data.document as TimelineDocumentV1;
  function noWrite(h: CommandFixture, fn: () => unknown, code: string) {
    const before = h.snapshot();
    expect(fn).toThrowError(code);
    expect(h.snapshot()).toEqual(before);
  }
  it('measures 512 clips/32 tracks near the byte limit, 20 edits and undo/redo; refuses oversized documents', async () => {
    const h = await fixture();
    const d = coreDocument(1);
    d.clips = [];
    d.tracks = [];
    // Long stable IDs exercise actual serialized fields, without unsupported marker/mix padding.
    const long = (prefix: string, i: number) => `${prefix}_${i}_`.padEnd(128, 'x');
    const segmentId = long('segment', 0),
      sourceId = long('source', 0),
      probe = editorProbeSchema.parse(
        JSON.parse(
          String(
            h.db
              .prepare(
                "SELECT document_json FROM studio_media_probes WHERE source_id='source_video'",
              )
              .get()!.document_json,
          ),
        ) as unknown,
      );
    const streamIndexes = Array.from({ length: 16 }, (_, i) => Number.MAX_SAFE_INTEGER - i);
    const sourceIn = '9000000000000000000',
      sourceOut = '9100000000000000000',
      duration = 100000000000000000n;
    probe.streams = streamIndexes.map((index, i) => ({
      ...probe.streams[0]!,
      index,
      kind: i % 2 ? 'audio' : 'video',
      endPTS: sourceOut,
      framePTS: i % 2 ? [] : [sourceIn],
      keyframePTS: [],
    }));
    h.store.editorImportFixture(
      {
        ...h.base,
        kind: 'importFixture',
        id: sourceId,
        commandId: 'scale_source',
        workspaceId: 'workspace',
        contentId: h.content.id,
        importedAssetId: 'scale_asset',
        sha256: digest,
        mediaKind: 'video',
        mimeType: 'video/mp4',
        sizeBytes: 100,
        originalBasename: 'fixture',
        provenance: { origin: 'synthetic_fixture', fixtureId: 'scale' },
        probe,
      },
      'corr',
    );
    h.store.editorCreate(
      {
        ...h.base,
        kind: 'segment',
        id: segmentId,
        commandId: 'scale_segment',
        ownerId: 'owner',
        sourceId,
        probeProfileDigest: digest,
        sha256: digest,
        inPTS: sourceIn,
        outPTS: sourceOut,
        timebase: { num: 1, den: 30 },
        streams: streamIndexes,
      },
      'corr',
    );
    for (let i = 0; i < 32; i++)
      d.tracks.push({ ...coreDocument().tracks[0]!, id: long('track', i), order: i });
    const template = coreDocument(1).clips[0]!;
    for (let i = 0; i < 512; i++)
      d.clips.push({
        ...template,
        id: long('clip', i),
        trackId: d.tracks[i % 32]!.id,
        segmentId,
        sourceInPTS: sourceIn,
        sourceOutPTS: sourceOut,
        durationFrames: duration.toString(),
        startFrame: (7000000000000000000n + BigInt(Math.floor(i / 32)) * duration).toString(),
        splitFromClipId: long('ancestor', i),
        streams: streamIndexes,
        lanes: ['video', 'audio'],
        linkedGroupId: long('group', Math.floor(i / 2)),
      });
    for (let i = 0; i < 256; i++)
      d.linkedGroups.push({
        id: long('group', i),
        clipIds: [d.clips[i * 2]!.id, d.clips[i * 2 + 1]!.id],
      });
    const ops = setupOperations(d);
    for (let at = 0; at < ops.length; at += 64) h.command(ops.slice(at, at + 64));
    const bytes = Buffer.byteLength(editorCanonical(d));
    expect(bytes).toBeGreaterThan(890000);
    expect(document(h).clips).toHaveLength(512);
    expect(document(h).tracks).toHaveLength(32);
    h.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    const size = () =>
      statSync(h.dbFile).size +
      (() => {
        try {
          return statSync(`${h.dbFile}-wal`).size;
        } catch {
          return 0;
        }
      })();
    const initial = size();
    const times: number[] = [];
    for (let i = 0; i < 20; i++) {
      const start = performance.now();
      h.command([
        {
          kind: 'setTrackState',
          gainDb: 0,
          muted: false,
          fades: { in: null, out: null },
          opacityFades: { in: null, out: null },
          audioRole: 'source',
          trackId: d.tracks[0]!.id,
          locked: false,
          enabled: i % 2 === 1,
        },
      ]);
      times.push(performance.now() - start);
    }
    const afterEdits = document(h),
      head = h.head().revision;
    h.command([{ kind: 'undo' }]);
    h.command([{ kind: 'redo' }]);
    expect(document(h)).toEqual(afterEdits);
    expect(h.head().revision).toBe(head + 2);
    const growth = size() - initial;
    const measure = {
      os: release(),
      node: process.version,
      machine: hostname(),
      cpu: cpus()[0]?.model,
      tracks: 32,
      clips: 512,
      bytes,
      edits: 20,
      minMs: Math.min(...times),
      meanMs: times.reduce((a, b) => a + b, 0) / 20,
      maxMs: Math.max(...times),
      databaseGrowthBytes: growth,
    };
    console.info('M07_COMMAND_SCALE', JSON.stringify(measure));
    // Cowork L1: preserve 035 storage, measure a separate scene with ten real groups.
    const sceneH = await fixture();
    const shot = coreDocument(2);
    shot.tracks = shot.tracks.slice(0, 2);
    sceneH.command(setupOperations(shot));
    sceneH.store.editorCreate(
      {
        ...sceneH.base,
        kind: 'owner',
        commandId: 'scale_scene_owner',
        id: 'scale_scene_owner',
        workspaceId: 'workspace',
        contentId: sceneH.content.id,
        scope: 'scene',
        sceneOrder: 1,
        shotId: null,
      },
      'corr',
    );
    sceneH.store.editorCreate(
      {
        ...sceneH.base,
        kind: 'assembly',
        commandId: 'scale_scene',
        id: 'scale_scene',
        ownerId: 'scale_scene_owner',
        expectedOwnerRevision: 1,
        title: 'Scale scene',
      },
      'corr',
    );
    sceneH.store.editorCreate(
      {
        ...sceneH.base,
        kind: 'timeline',
        commandId: 'scale_scene_timeline',
        id: 'scale_scene_timeline',
        assemblyId: 'scale_scene',
        expectedAssemblyRevision: 1,
        document: emptyEditorDocument(),
      },
      'corr',
    );
    const sceneEdit = (operations: EditorCommand['operations'], commandId: string) => {
      const t = sceneH.store.editorRead({ kind: 'timeline', id: 'scale_scene_timeline' })!;
      sceneH.store.editorCommand(
        {
          schemaVersion: 1,
          actorKind: 'fixture',
          timelineId: t.id,
          commandId,
          expectedTimelineRevision: t.revision,
          expectedHistoryCursorId: t.data.history_cursor_id as string | null,
          operations,
        },
        'corr',
      );
    };
    for (let i = 0; i < 10; i++)
      sceneEdit(
        [
          {
            kind: 'insertAssemblyRevision',
            child: {
              assemblyId: 'assembly',
              assemblyRevision: 1,
              timelineId: 'timeline',
              timelineRevision: sceneH.head().revision,
            },
            destinationFrame: String(i * 90),
            targetTracks: shot.tracks.map((t, j) => ({ childTrackId: t.id, order: i * 2 + j })),
          },
        ],
        `scale_compose_${i}`,
      );
    const revisions: Array<{ revision: number; document: number; pins: number; origins: number }> =
      [];
    for (let i = 0; i < 20; i++) {
      sceneEdit(
        [
          {
            kind: 'addMarker',
            marker: {
              id: `scale_marker_${i}`,
              revision: 1,
              archived: false,
              frame: String(i),
              endFrame: null,
              label: '',
              category: 'review',
            },
          },
        ],
        `scale_parent_${i}`,
      );
      const revision = sceneH.store.editorRead({
        kind: 'timeline',
        id: 'scale_scene_timeline',
      })!.revision;
      const rows = (table: string) =>
        sceneH.db
          .prepare(`SELECT * FROM ${table} WHERE timeline_id=? AND timeline_revision=?`)
          .all('scale_scene_timeline', revision);
      const payloadBytes = (table: string) =>
        rows(table).reduce(
          (total, row) =>
            total +
            Object.values(row).reduce<number>(
              (n, value) =>
                n +
                (typeof value === 'string'
                  ? Buffer.byteLength(value)
                  : typeof value === 'number' || typeof value === 'bigint'
                    ? 8
                    : 0),
              0,
            ),
          0,
        );
      revisions.push({
        revision,
        document: Buffer.byteLength(
          String(
            sceneH.db
              .prepare(
                'SELECT document_json FROM studio_timeline_revisions WHERE timeline_id=? AND revision=?',
              )
              .get('scale_scene_timeline', revision)!.document_json,
          ),
        ),
        pins: payloadBytes('studio_timeline_revision_sources'),
        origins: payloadBytes('studio_assembly_revision_origins'),
      });
    }
    expect(revisions).toHaveLength(20);
    expect(
      sceneH.db
        .prepare(
          'SELECT count(*) n FROM studio_assembly_revision_origins WHERE timeline_id=? AND timeline_revision=31',
        )
        .get('scale_scene_timeline')!.n,
    ).toBe(10);
    console.info(
      'M07_COMPOSITION_STORAGE',
      JSON.stringify({
        groups: 10,
        edits: 20,
        encoding:
          'document JSON UTF8; pins/origins stored text UTF8 plus 8 bytes per integer; excludes SQLite page/index/record framing',
        revisions,
      }),
    );
    if (process.env.ECHOO_COMPOSITION_STORAGE_REPORT)
      writeFileSync(
        process.env.ECHOO_COMPOSITION_STORAGE_REPORT,
        JSON.stringify(
          {
            groups: 10,
            edits: 20,
            encoding:
              'document JSON UTF8; pins/origins stored text UTF8 plus 8 bytes per integer; excludes SQLite page/index/record framing',
            revisions,
          },
          null,
          2,
        ),
      );
    if (process.env.ECHOO_EDITOR_SCALE_REPORT)
      writeFileSync(process.env.ECHOO_EDITOR_SCALE_REPORT, JSON.stringify(measure, null, 2));
    noWrite(
      h,
      () =>
        h.command([
          insertOperation({
            ...d.clips[0]!,
            id: 'over_clip_limit',
            linkedGroupId: null,
            startFrame: '0',
          }),
        ]),
      'EDITOR_DOCUMENT_LIMIT',
    );
    const oversized = {
      ...d,
      markers: Array.from({ length: 256 }, (_, i) => ({
        id: long('marker', i),
        revision: 1,
        archived: false,
        frame: '0',
        endFrame: null,
        label: 'x'.repeat(256),
        category: 'edit',
      })),
      clips: d.clips.map((c) => ({
        ...c,
        fit: { ...c.fit, background: '#000000' },
        streams: Array.from({ length: 16 }, () => Number.MAX_SAFE_INTEGER),
      })),
    };
    // The serialized byte guard runs before schema/feature checks.
    const tooBig = { ...oversized, padding: 'x'.repeat(1048576) };
    noWrite(h, () => validateTimelineDocument(tooBig), 'EDITOR_DOCUMENT_LIMIT');
    expect(readFileSync(h.dbFile).byteLength).toBeGreaterThan(0);
  }, 30000);
});
