import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  EditorError,
  type EditorAssemblyPin,
  type EditorOperation,
  type TimelineDocumentV1 as Doc,
} from '../../packages/contracts/src/studio-editor';
import { renderTimelineSnapshotSchema } from '../../packages/contracts/src/editor-render';
import { editorTime, timelineExtent } from '../../packages/domain/src/editor';
import { canonicalEditorJson as canonical } from '../../packages/domain/src/editor-canonical';
import {
  compositionItems,
  compositionPin,
  flattenAssembly,
} from '../../packages/domain/src/editor-composition';
import {
  simulateEditorCommands,
  validateEditorCoreDocument,
} from '../../packages/domain/src/editor-commands';
import { editorHash } from '../../packages/persistence/src/studio-editor';
import { commandFixture, editorNow, type CommandFixture } from '../helpers/editor-commands';
import { emptyEditorDocument } from '../helpers/editor';
import { outputFixture } from '../helpers/editor-render';
import { renderTimeline, snapshot, spec } from '../helpers/track-h1';
import {
  cutShot,
  emptyFilm,
  filmCommands as cmd,
  filmDuration,
  filmPin,
  fixtureTimebase,
  history,
  pinKey,
  planRenderWindows,
  resolveFilm,
  sceneOf,
  windowSamples,
  type FilmRefDoc,
  type Snapshots,
} from '../helpers/film-ref';

const loadScene = () => import('../../apps/studio-web/src/scene-model.js');
let web = {} as Awaited<ReturnType<typeof loadScene>>;
beforeAll(async () => {
  web = await loadScene();
});
// Measurements are emitted, never persisted by tests. The report quotes the verified output.
const results: Record<string, unknown> = {};
afterAll(() => console.log('FILM_PROBE_MEASUREMENTS ' + JSON.stringify(results)));

const bytes = (v: unknown) => Buffer.byteLength(canonical(v));
function code(action: () => unknown): string {
  try {
    action();
  } catch (e) {
    if (e instanceof EditorError) return e.code;
    throw e;
  }
  throw new Error('expected an EditorError');
}
const SHOT = cutShot();
type Library = Map<string, Doc>;
function addScene(lib: Library, id: string, shots: number, revision = 1) {
  const { doc, shotPins } = sceneOf(id, shots, SHOT);
  for (const p of shotPins) lib.set(pinKey(p), SHOT);
  const pin = filmPin(id, revision);
  lib.set(pinKey(pin), doc);
  return { pin, doc, shotPins };
}
function filmOf(scenes: number, shots: number, prefix = 'sc') {
  const lib: Library = new Map();
  let film = emptyFilm();
  const pins: EditorAssemblyPin[] = [];
  for (let i = 0; i < scenes; i++) {
    const { pin } = addScene(lib, `${prefix}${i}`, shots);
    pins.push(pin);
    film = cmd.insertRef(film, lib, `ref${i}`, pin, i);
  }
  return { film, lib, pins };
}
/** Structural projection without ids or routing, for documents that may contain reservations. */
function clipProjection(d: Doc, shift = 0n) {
  const tracks = new Map(d.tracks.map((t) => [t.id, t]));
  return {
    clips: d.clips
      .filter((c) => !c.archived)
      .map((c) => {
        const t = tracks.get(c.trackId)!;
        return canonical({
          segment: [c.segmentId, c.segmentRevision],
          source: [c.sourceInPTS, c.sourceOutPTS],
          start: String(editorTime(c.startFrame) + shift),
          duration: c.durationFrames,
          lanes: c.lanes,
          streams: c.streams,
          mix: [c.gainDb, c.muted, c.fades, c.opacityFades, c.audioRole, c.enabled, c.fit, c.speed],
          linked: c.linkedGroupId
            ? d.linkedGroups.find((g) => g.id === c.linkedGroupId)!.clipIds.length
            : 0,
          track: [t.kind, t.gainDb, t.muted, t.fades, t.opacityFades, t.audioRole, t.enabled],
        });
      })
      .sort(),
    reservations: d.markers
      .filter((m) => !m.archived && m.reservesTime)
      .map((m) => [String(editorTime(m.frame) + shift), String(editorTime(m.endFrame!) + shift)])
      .sort(),
  };
}
const withoutReservations = (d: Doc): Doc => ({
  ...structuredClone(d),
  markers: d.markers.filter((m) => !m.reservesTime),
});
const children = (d: Doc, lib: Snapshots) => [
  ...new Map(
    d.compositionGroups.map((g) => {
      const p = compositionPin(g);
      return [pinKey(p), snapshot(lib.get(pinKey(p))!, p.timelineId, p.timelineRevision)];
    }),
  ).values(),
];
const projection = (d: Doc, lib: Snapshots) => renderTimeline(spec(d, children(d, lib)));

// ---------------- Real repository fixture (seeded inputs, unmodified commands) ----------------
type Real = {
  h: CommandFixture;
  command: (id: string, ops: EditorOperation[], commandId?: string) => unknown;
  doc: (id: string) => Doc;
  revision: (id: string) => number;
};
async function realStore(seeds: Array<[string, Doc]>): Promise<Real> {
  const h = await commandFixture();
  // Same explicit seeding as the H1 probe: valid documents, real rows, FK/triggers on.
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
  for (const [id, d] of seeds) seed(id, d);
  const head = (id: string) => h.store.editorRead({ kind: 'timeline', id })!;
  let n = 0;
  return {
    h,
    command: (id, operations, commandId = `real_${++n}`) =>
      h.store.editorCommand(
        {
          schemaVersion: 1,
          commandId,
          actorKind: 'fixture',
          timelineId: id,
          expectedTimelineRevision: head(id).revision,
          expectedHistoryCursorId: head(id).data.history_cursor_id as string | null,
          operations,
        },
        'corr',
      ),
    doc: (id) => head(id).data.document as Doc,
    revision: (id) => head(id).revision,
  };
}
const production =
  (commandId: string, index = 0) =>
  (kind: string, id: string) =>
    `${kind}_${editorHash([commandId, index, kind, id]).slice(0, 48)}`;
const place = (film: Doc, pin: EditorAssemblyPin, child: Doc, frame: bigint) => ({
  child: pin,
  destinationFrame: String(frame),
  targetTracks: [...child.tracks]
    .sort((a, b) => a.order - b.order)
    .map((t, i) => ({
      childTrackId: t.id,
      order: Math.max(-1, ...film.tracks.map((t) => t.order)) + 1 + i,
    })),
});
const insertOp = (
  film: Doc,
  pin: EditorAssemblyPin,
  child: Doc,
  frame: bigint,
): EditorOperation => ({
  kind: 'insertAssemblyRevision',
  ...place(film, pin, child, frame),
});
function musicTrack(order: number): Doc['tracks'][number] {
  return { ...structuredClone(SHOT.tracks[1]!), id: 'music_track', order, audioRole: 'music' };
}
function musicClip(start: number, frames: number): Doc['clips'][number] {
  const a = SHOT.clips.find((c) => c.lanes.includes('audio') && c.sourceInPTS === '0')!;
  return {
    ...structuredClone(a),
    id: 'music',
    trackId: 'music_track',
    linkedGroupId: null,
    splitFromClipId: null,
    compositionGroupId: null,
    origin: null,
    audioRole: 'music',
    startFrame: String(start),
    durationFrames: String(frames),
    sourceInPTS: '0',
    sourceOutPTS: String(frames * 1600),
  };
}
function reservation(id: string, frame: bigint, frames: bigint): Doc['markers'][number] {
  return {
    id,
    revision: 1,
    archived: false,
    frame: String(frame),
    endFrame: String(frame + frames),
    reservesTime: true,
    category: 'edit',
    label: `Giữ chỗ · ${id}`,
  };
}
/** Fake Scene-builder context over a Film document (blocks = top-level groups), as in H1. */
function filmContext(d: Doc, h: Real, timelineId: string, library: Array<{ assemblyId: string }>) {
  const nested = new Set(
    d.compositionGroups.flatMap((g) => (g.mapping.groups ?? []).map(([, id]) => id)),
  );
  const blocks = d.compositionGroups
    .filter((g) => !nested.has(g.id))
    .map((g) => {
      const items = compositionItems(d, g),
        clips = (items.clips as Doc['clips']).filter((c) => !c.archived),
        markers = (items.markers as Doc['markers']).filter((m) => !m.archived && m.reservesTime);
      const starts = [
        ...clips.map((c) => editorTime(c.startFrame)),
        ...markers.map((m) => editorTime(m.frame)),
      ];
      const ends = [
        ...clips.map((c) => editorTime(c.startFrame) + editorTime(c.durationFrames)),
        ...markers.map((m) => editorTime(m.endFrame!)),
      ];
      return {
        groupId: g.id,
        pin: compositionPin(g),
        startFrame: String(starts.reduce((a, b) => (b < a ? b : a))),
        endFrame: String(ends.reduce((a, b) => (b > a ? b : a))),
      };
    })
    .filter((b) => b.startFrame !== undefined);
  const own = new Set(
    d.compositionGroups.flatMap((g) => (g.mapping.markers ?? []).map(([, id]) => id)),
  );
  const reservations = d.markers
    .filter((m) => !m.archived && m.reservesTime && !own.has(m.id))
    .map((m) => ({ markerId: m.id, frame: m.frame, endFrame: m.endFrame }));
  const head = h.h.store.editorRead({ kind: 'timeline', id: timelineId })!;
  const ctx = {
    head,
    document: d,
    assembly: { blocks, reservations },
    library: {
      scenes: [
        {
          shots: [
            {
              key: 'scene-key',
              shotOrder: 1,
              owner: { activeAssemblyId: library[0]!.assemblyId },
              assemblies: library.map((a) => ({
                ...a,
                revision: 1,
                archived: false,
                clips: SHOT.clips,
              })),
            },
          ],
        },
      ],
    },
  };
  return { ...ctx, items: web.sceneItems(ctx.assembly as never) } as unknown as ReturnType<
    typeof web.sceneContext
  >;
}

// ============================== §1 audit facts ==============================
describe('§1 facts on the unchanged engine', () => {
  it('flatten copies every Scene clip; render compiles only the root; sourcePins ≤ 512', () => {
    const lib: Library = new Map();
    const a = addScene(lib, 'fa', 4),
      b = addScene(lib, 'fb', 4);
    let film = emptyEditorDocument();
    for (const [i, s] of [a, b].entries())
      film = flattenAssembly(
        film,
        s.doc,
        place(film, s.pin, s.doc, BigInt(i * 360)),
        production(`f${i}`),
      ).document;
    expect(film.clips).toHaveLength(a.doc.clips.length + b.doc.clips.length);
    expect(
      film.clips.every(
        (c) => c.origin && [a.pin.timelineId, b.pin.timelineId].includes(c.origin.timelineId),
      ),
    ).toBe(true);
    // Nested Shot groups are copied too: 2 Scene buses + 8 Shot buses.
    expect(film.compositionGroups).toHaveLength(10);
    const kids = children(film, lib);
    const base = spec(film, kids);
    expect(base.sources).toHaveLength(film.clips.length);
    // Children are only validated: changing a pinned child's bytes leaves the compiled graph equal.
    const ordinary = { ...reservation('x', 0n, 1n), label: 'ordinary' };
    delete ordinary.reservesTime;
    const mutated = kids.map((k) =>
      k.timelineId === 'fa' ? { ...k, document: { ...k.document, markers: [ordinary] } } : k,
    );
    expect(spec(film, mutated).timelineDocumentDigest).toBe(base.timelineDocumentDigest);
    // A missing pinned child refuses; an active reservation in a pinned child refuses.
    expect(
      code(() =>
        spec(
          film,
          kids.filter((k) => k.timelineId !== 'fb'),
        ),
      ),
    ).toBe('EDITOR_SOURCE_UNAVAILABLE');
    const drafted = kids.map((k) =>
      k.timelineId === 'fa'
        ? { ...k, document: { ...k.document, markers: [reservation('r', 720n, 1n)] } }
        : k,
    );
    expect(code(() => spec(film, drafted))).toBe('EDITOR_DRAFT_INCOMPLETE');
    // sourcePins schema maximum is 512 per snapshot (ZodError, not an EditorError).
    const root = snapshot(film, 'root');
    const pins513 = Array.from({ length: 513 }, (_, i) => ({
      ...root.sourcePins[0]!,
      clipId: `c${i}`,
    }));
    expect(renderTimelineSnapshotSchema.safeParse({ ...root, sourcePins: pins513 }).success).toBe(
      false,
    );
    expect(
      renderTimelineSnapshotSchema.safeParse({ ...root, sourcePins: pins513.slice(0, 512) })
        .success,
    ).toBe(true);
    results.facts = {
      filmClips: film.clips.length,
      filmGroups: film.compositionGroups.length,
      specSources: base.sources.length,
      childOnlyValidated: true,
      sourcePinsMax: 512,
    };
  });
});

// ============================== H1 size ==============================
describe('H1 size: FilmRefDoc vs today flattened Film', () => {
  for (const [scenes, shots] of [
    [15, 8],
    [30, 10],
    [60, 12],
  ] as const)
    it(`${scenes} × ${shots} AV shots (2 cuts per shot)`, () => {
      const { film, lib } = filmOf(scenes, shots, `s${scenes}x${shots}_`);
      const refBytes = bytes(film);
      // Today: flatten Scene after Scene with production code until the validator refuses.
      let flat = emptyEditorDocument(),
        accepted = 0,
        refusal = 'none';
      for (const r of film.refs) {
        const child = lib.get(pinKey(r.pin))!;
        try {
          flat = flattenAssembly(
            flat,
            child,
            place(flat, r.pin, child, editorTime(r.startFrame)),
            production(r.refId),
          ).document;
          accepted++;
        } catch (e) {
          refusal = (e as EditorError).code;
          break;
        }
      }
      // Lower-bound estimate of the impossible flat Film: each Scene's contribution is measured on a
      // valid document (that Scene alone at its start), never on an invalid one.
      const empty = bytes(emptyEditorDocument());
      let estimate = empty,
        clips = 0,
        tracks = 0,
        groups = 0;
      for (const r of film.refs) {
        const child = lib.get(pinKey(r.pin))!;
        const alone = flattenAssembly(
          emptyEditorDocument(),
          child,
          place(emptyEditorDocument(), r.pin, child, editorTime(r.startFrame)),
          production(r.refId),
        ).document;
        estimate += bytes(alone) - empty;
        clips += alone.clips.length;
        tracks += alone.tracks.length;
        groups += alone.compositionGroups.length;
      }
      expect(accepted).toBeLessThan(scenes);
      expect(refusal).toBe('EDITOR_DOCUMENT_LIMIT');
      expect(refBytes).toBeLessThan(64 * 1024);
      expect(estimate).toBeGreaterThan(1_048_576);
      results[`H1_${scenes}x${shots}`] = {
        filmRefBytes: refBytes,
        refBytesPerScene: Math.round(refBytes / scenes),
        sceneBytes: bytes(lib.get(pinKey(film.refs[0]!.pin))),
        sceneClips: lib.get(pinKey(film.refs[0]!.pin))!.clips.length,
        sceneTracks: lib.get(pinKey(film.refs[0]!.pin))!.tracks.length,
        durationFrames: String(filmDuration(film, lib)),
        flatAcceptedScenes: accepted,
        flatRefusal: refusal,
        flatEstimate: { bytes: estimate, clips, tracks, groups },
      };
    }, 60000);
});

// ============================== H2 equivalence ==============================
function seedsFor(lib: Library, sceneIds: string[]): Array<[string, Doc]> {
  const out: Array<[string, Doc]> = [];
  for (const id of sceneIds) {
    const scene = lib.get(pinKey(filmPin(id)))!;
    for (const g of scene.compositionGroups)
      out.push([g.childTimelineId, lib.get(pinKey(compositionPin(g)))!]);
    out.push([id, scene]);
  }
  return out;
}
describe('H2 equivalence', () => {
  for (const [shots, music] of [
    [8, false],
    [7, true],
  ] as const)
    it(`(a) 2 × ${shots}${music ? ' + Film music' : ''} fits today: resolveFilm equals the real repository flatten byte for byte`, async () => {
      const lib: Library = new Map();
      const ids = [`eq${shots}A`, `eq${shots}B`];
      for (const id of ids) addScene(lib, id, shots);
      const real = await realStore([...seedsFor(lib, ids), ['film', emptyEditorDocument()]]);
      try {
        let film = emptyFilm();
        for (const [i, id] of ids.entries()) {
          const pin = filmPin(id),
            child = lib.get(pinKey(pin))!;
          real.command(
            'film',
            [insertOp(real.doc('film'), pin, child, BigInt(i * shots * 90))],
            `h2_insert_${i}`,
          );
          film = cmd.insertRef(film, lib, `h2_insert_${i}`, pin, i);
        }
        const nextOrder = Math.max(...real.doc('film').tracks.map((t) => t.order)) + 1;
        const track = musicTrack(nextOrder),
          clip = musicClip(300, 240);
        const addMusic = (): unknown =>
          real.command('film', [
            { kind: 'addTrack', track },
            { kind: 'insert', clip, mode: 'overwrite', rippleTrackIds: [], overwriteClipIds: [] },
          ]);
        if (music) {
          addMusic();
          film = { ...film, tracks: [track], clips: [clip] };
        } else {
          // The full 2 × 8 flat Film cannot take even one Film-level music track (33 tracks).
          expect(code(addMusic)).toBe('EDITOR_DOCUMENT_LIMIT');
        }
        const realDoc = real.doc('film');
        const resolved = resolveFilm(film, lib, { allocatorFor: (r) => production(r.refId) });
        expect(canonical(resolved)).toBe(canonical(realDoc));
        expect(projection(resolved, lib)).toEqual(projection(realDoc, lib));
        results[`H2a_2x${shots}`] = {
          music,
          tracks: realDoc.tracks.length,
          clips: realDoc.clips.length,
          groups: realDoc.compositionGroups.length,
          flatBytes: bytes(realDoc),
          refBytes: bytes(film),
          canonicalEqual: true,
          projectionEqual: true,
          ...(music ? {} : { musicTrack: 'EDITOR_DOCUMENT_LIMIT' }),
        };
      } finally {
        real.h.close();
      }
    }, 60000);
});

const strip = (t: ReturnType<typeof renderTimeline>) => ({
  ...t,
  slices: t.slices.map((s) => ({
    ...s,
    video: s.video.map((v) => ({ ...(v as object), route: undefined })),
    audio: s.audio.map((v) => ({ ...(v as object), route: undefined })),
  })),
});
const routeDepths = (t: ReturnType<typeof renderTimeline>) =>
  t.slices.flatMap((s) =>
    [...s.video, ...s.audio].map((v) => (v as { route: unknown[] }).route.length),
  );
describe('H2 equivalence beyond today capacity', () => {
  it('(b) 60 × 12: every Scene window equals that Scene own document shifted by its start', () => {
    const { film, lib } = filmOf(60, 12, 'w_');
    const windows = planRenderWindows(film, lib, { maxClips: 512, maxBytes: 1_048_576 });
    expect(windows).toHaveLength(60);
    for (const w of windows) {
      const ref = film.refs.find((r) => r.refId === w.refIds[0])!;
      const scene = lib.get(pinKey(ref.pin))!;
      expect(w.startFrame).toBe(editorTime(ref.startFrame));
      expect(clipProjection(w.document, w.startFrame)).toEqual(
        clipProjection(scene, editorTime(ref.startFrame)),
      );
    }
    const strict: Array<{ window: number; frames: number; routeDelta: number }> = [];
    for (const i of [0, 29, 59]) {
      const w = windows[i]!,
        ref = film.refs.find((r) => r.refId === w.refIds[0])!,
        scene = lib.get(pinKey(ref.pin))!;
      const a = renderTimeline(w.spec!),
        b = projection(scene, lib);
      expect(strip(a)).toEqual(strip(b));
      // Only difference: every entry gains exactly one outer bus, the Film's Scene group.
      const da = routeDepths(a),
        db = routeDepths(b);
      expect(da.length).toBe(db.length);
      expect(da.every((d, k) => d === db[k]! + 1)).toBe(true);
      strict.push({ window: i, frames: a.slices.length, routeDelta: 1 });
    }
    results.H2b = { windows: windows.length, structuralEqual: 60, strict };
  }, 120000);
});

// ============================== H3 pins ==============================
describe('H3 pins never advance automatically', () => {
  it('ref keeps r3 until an explicit update to r4', () => {
    const lib: Library = new Map();
    const r3 = addScene(lib, 'pinS', 4, 3);
    let film = cmd.insertRef(emptyFilm(), lib, 'ref', r3.pin, 0);
    const before = canonical(resolveFilm(film, lib));
    const r4 = sceneOf('pinS', 5, SHOT);
    for (const p of r4.shotPins) lib.set(pinKey(p), SHOT);
    lib.set(pinKey(filmPin('pinS', 4)), r4.doc);
    expect(canonical(resolveFilm(film, lib))).toBe(before);
    expect(film.refs[0]!.pin.timelineRevision).toBe(3);
    film = cmd.updateRef(film, lib, 'ref', filmPin('pinS', 4));
    expect(canonical(resolveFilm(film, lib))).not.toBe(before);
    expect(clipProjection(resolveFilm(film, lib))).toEqual(clipProjection(r4.doc));
    // An update to the identical pin, or to another assembly, is not an update.
    expect(code(() => cmd.updateRef(film, lib, 'ref', filmPin('pinS', 4)))).toBe(
      'EDITOR_COMPOSITION_CONFLICT',
    );
    expect(code(() => cmd.updateRef(film, lib, 'ref', filmPin('otherScene')))).toBe(
      'EDITOR_COMPOSITION_CONFLICT',
    );
    results.H3 = { held: true, resolvedUnchangedAfterNewHead: true };
  });
});

// ============================== H4 update and ripple, real repository reference ==============================
function scopeFor(d: Doc, groupId: string) {
  const g = d.compositionGroups.find((g) => g.id === groupId)!;
  const own = (compositionItems(d, g).clips as Doc['clips']).filter((c) => !c.archived);
  const ownIds = new Set(own.map((c) => c.id));
  const finish = own.reduce((m, c) => {
    const e = editorTime(c.startFrame) + editorTime(c.durationFrames);
    return e > m ? e : m;
  }, 0n);
  const later = d.clips.filter(
    (c) => !c.archived && !ownIds.has(c.id) && editorTime(c.startFrame) >= finish,
  );
  const affected = [...own, ...later];
  return {
    group: g,
    ripple: {
      rippleTrackIds: [...new Set(affected.map((c) => c.trackId))],
      linkedClipIds: affected.map((c) => c.id),
      reservedMarkerIds: d.markers
        .filter((m) => !m.archived && m.reservesTime && editorTime(m.frame) >= finish)
        .map((m) => m.id),
    },
  };
}
const groupOf = (d: Doc, timelineId: string) =>
  d.compositionGroups.find(
    (g) =>
      g.childTimelineId === timelineId &&
      !d.compositionGroups.some((p) => p.mapping.groups?.some(([, id]) => id === g.id)),
  )!;
async function h4Fixture() {
  const lib: Library = new Map();
  addScene(lib, 'h4A', 6);
  addScene(lib, 'h4B', 6);
  addScene(lib, 'h4C', 3);
  addScene(lib, 'h4D', 5);
  const extra = filmPin('h4A_sh6');
  lib.set(pinKey(extra), SHOT);
  const real = await realStore([
    ...seedsFor(lib, ['h4A', 'h4B', 'h4C', 'h4D']),
    ['h4A_sh6', SHOT],
    ['film', emptyEditorDocument()],
  ]);
  let film = emptyFilm();
  for (const [i, id] of ['h4A', 'h4B'].entries()) {
    const pin = filmPin(id),
      child = lib.get(pinKey(pin))!;
    real.command(
      'film',
      [insertOp(real.doc('film'), pin, child, BigInt(i * 540))],
      `h4_insert_${i}`,
    );
    film = cmd.insertRef(film, lib, `ref_${id}`, pin, i);
  }
  const track = musicTrack(Math.max(...real.doc('film').tracks.map((t) => t.order)) + 1),
    music = musicClip(300, 300);
  real.command('film', [
    { kind: 'addTrack', track },
    { kind: 'insert', clip: music, mode: 'overwrite', rippleTrackIds: [], overwriteClipIds: [] },
    { kind: 'addMarker', marker: reservation('res', 1080n, 30n) },
  ]);
  film = cmd.addPlaceholder({ ...film, tracks: [track], clips: [music] }, lib, 2, 30n, 'res');
  return { lib, real, film, extra };
}
const withoutFilmReservations = (f: FilmRefDoc): FilmRefDoc => ({
  ...structuredClone(f),
  markers: f.markers.filter((m) => !m.reservesTime),
});
const compare = (realDoc: Doc, film: FilmRefDoc, lib: Snapshots) => {
  const resolved = resolveFilm(film, lib);
  expect(clipProjection(resolved)).toEqual(clipProjection(realDoc));
  expect(projection(withoutReservations(resolved), lib)).toEqual(
    projection(withoutReservations(realDoc), lib),
  );
  return resolved;
};
describe('H4 update with ripple against the real updateFromShot', () => {
  it('longer then shorter Scene: later refs and Film reservations shift exactly once; undo/redo exact', async () => {
    const { lib, real, film: initial, extra } = await h4Fixture();
    try {
      compare(real.doc('film'), initial, lib);
      let hist = history.start(initial);
      const filmBefore = canonical(real.doc('film'));
      // Scene A r1 → r2 (longer): a real Scene command inserts a seventh shot.
      real.command('h4A', [insertOp(real.doc('h4A'), extra, SHOT, 540n)]);
      lib.set(pinKey(filmPin('h4A', 2)), real.doc('h4A'));
      // H3 on the real path: the Film still pins r1 and its bytes are unchanged.
      expect(canonical(real.doc('film'))).toBe(filmBefore);
      expect(groupOf(real.doc('film'), 'h4A').childTimelineRevision).toBe(1);
      const steps: unknown[] = [];
      for (const revision of [2, 3]) {
        if (revision === 3) {
          const scene = real.doc('h4A');
          const doomed = ['h4A_sh5', 'h4A_sh6'].flatMap((id) =>
            (compositionItems(scene, groupOf(scene, id)).clips as Doc['clips']).map((c) => c.id),
          );
          real.command('h4A', [{ kind: 'delete', clipIds: doomed, linkedClipIds: doomed }]);
          lib.set(pinKey(filmPin('h4A', 3)), real.doc('h4A'));
        }
        const d = real.doc('film');
        const { group, ripple } = scopeFor(d, groupOf(d, 'h4A').id);
        const before = canonical(d);
        real.command('film', [
          {
            kind: 'updateFromShot',
            compositionGroupId: group.id,
            oldChild: compositionPin(group),
            newChild: filmPin('h4A', revision),
            ripple,
          },
        ]);
        const after = canonical(real.doc('film'));
        const previousHead = canonical(history.head(hist)); // Cowork L1: independent pre-command undo oracle.
        const next = cmd.updateRef(history.head(hist), lib, 'ref_h4A', filmPin('h4A', revision));
        hist = history.commit(hist, next);
        compare(real.doc('film'), next, lib);
        const extent = timelineExtent(lib.get(pinKey(filmPin('h4A', revision)))!);
        expect(next.refs.find((r) => r.refId === 'ref_h4B')!.startFrame).toBe(String(extent));
        expect(next.markers.find((m) => m.id === 'res')!.frame).toBe(String(extent + 540n));
        expect(next.clips[0]!.startFrame).toBe('300'); // L1: music before the old end is stationary
        // Undo/redo: real snapshots and the test-only history both restore exact bytes.
        real.command('film', [{ kind: 'undo' }]);
        expect(canonical(real.doc('film'))).toBe(before);
        hist = history.undo(hist);
        expect(canonical(history.head(hist))).toBe(previousHead);
        real.command('film', [{ kind: 'redo' }]);
        expect(canonical(real.doc('film'))).toBe(after);
        hist = history.redo(hist);
        expect(canonical(history.head(hist))).toBe(canonical(next));
        steps.push({
          revision,
          sceneExtent: String(extent),
          laterRefStart: String(extent),
          reservation: next.markers.find((m) => m.id === 'res')!.frame,
          realTracks: real.doc('film').tracks.length,
          historyNodes: hist.nodes.length,
        });
      }
      expect(hist.nodes.length).toBe(3);
      results.H4 = {
        steps,
        equal: 'structural + strict projection',
        undoRedo: 'exact (real and test-only)',
      };
    } finally {
      real.h.close();
    }
  }, 120000);

  it('Scene builders on a flattened Film vs ref commands: reorder, remove, insert, replace, placeholder', async () => {
    const { lib, real, film } = await h4Fixture();
    try {
      const pinC = filmPin('h4C'),
        childC = lib.get(pinKey(pinC))!;
      const pinD = filmPin('h4D'),
        childD = lib.get(pinKey(pinD))!;
      const shotD = {
        key: 'd',
        shotOrder: 1,
        owner: { activeAssemblyId: 'a_h4D' },
        assemblies: [
          {
            assemblyId: 'a_h4D',
            revision: 1,
            timelineId: 'h4D',
            timelineRevision: 1,
            archived: false,
            clips: SHOT.clips,
          },
        ],
      } as never;
      const assemblies = [{ assemblyId: 'a_h4A' }, { assemblyId: 'a_h4C' }];
      const shotC = {
        key: 'c',
        shotOrder: 1,
        owner: { activeAssemblyId: 'a_h4C' },
        assemblies: [
          {
            assemblyId: 'a_h4C',
            revision: 1,
            timelineId: 'h4C',
            timelineRevision: 1,
            archived: false,
            clips: SHOT.clips,
          },
        ],
      } as never;
      const cases: Array<
        [
          string,
          (ctx: ReturnType<typeof filmContext>) => { operations: EditorOperation[] },
          () => FilmRefDoc,
        ]
      > = [
        [
          'reorder B→0',
          (ctx) => web.reorderSceneBlock(ctx, groupOf(ctx.document, 'h4B').id, 0),
          () => cmd.reorderRef(film, lib, 'ref_h4B', 0),
        ],
        [
          'remove A',
          (ctx) => web.removeSceneBlock(ctx, groupOf(ctx.document, 'h4A').id),
          () => cmd.removeRef(film, lib, 'ref_h4A'),
        ],
        [
          'insert C @1',
          (ctx) => web.insertSceneShot(ctx, shotC, 1, childC),
          () => cmd.insertRef(film, lib, 'refC', pinC, 1),
        ],
        [
          'insert D(5) @1',
          (ctx) => web.insertSceneShot(ctx, shotD, 1, childD),
          () => cmd.insertRef(film, lib, 'refD', pinD, 1),
        ],
        [
          'replace A→C',
          (ctx) => web.replaceSceneBlock(ctx, groupOf(ctx.document, 'h4A').id, pinC, childC),
          () => cmd.replaceRef(film, lib, 'ref_h4A', pinC),
        ],
        [
          'placeholder @1',
          (ctx) => web.addScenePlaceholder(ctx, shotC, 1, '45', 'ph'),
          () => cmd.addPlaceholder(film, lib, 1, 45n, 'ph'),
        ],
        [
          'placeholder → C',
          (ctx) => web.replaceScenePlaceholder(ctx, 'res', shotC, childC),
          () => cmd.replacePlaceholder(film, lib, 'res', 'refC', pinC),
        ],
      ];
      const outcomes: Record<string, string> = {};
      for (const [name, builder, ref] of cases) {
        const before = canonical(real.doc('film'));
        const ctx = filmContext(real.doc('film'), real, 'film', assemblies);
        const operations = builder(ctx).operations;
        let realCode: string | null = null;
        try {
          real.command('film', operations);
        } catch (e) {
          if (!(e instanceof EditorError)) throw e;
          realCode = e.code;
        }
        if (realCode === 'EDITOR_DOCUMENT_LIMIT') {
          // Flat track cap only: the ref edit is valid, its full flatten is not, its windows are.
          const next = ref();
          expect(code(() => resolveFilm(next, lib))).toBe(realCode);
          const windows = planRenderWindows(withoutFilmReservations(next), lib, {
            maxClips: 512,
            maxBytes: 1_048_576,
          });
          expect(windows.every((w) => w.refusal === null)).toBe(true);
          expect(canonical(real.doc('film'))).toBe(before);
          outcomes[name] = `real ${realCode}; ref valid, ${windows.length} render windows`;
          continue;
        }
        if (realCode) {
          // Both models refuse the same edit with the same code, and the real store is unchanged.
          expect(code(ref)).toBe(realCode);
          expect(canonical(real.doc('film'))).toBe(before);
          outcomes[name] = `both refuse ${realCode}`;
          continue;
        }
        compare(real.doc('film'), ref(), lib);
        real.command('film', [{ kind: 'undo' }]);
        expect(canonical(real.doc('film'))).toBe(before);
        outcomes[name] = 'equal';
      }
      results.H4builders = { outcomes, musicStationary: true };
    } finally {
      real.h.close();
    }
  }, 120000);
});

// ============================== H5 / H6 local edits ==============================
describe('H5/H6 Film-level edits inside a Scene', () => {
  it('today a Film trim inside a flattened Scene block becomes an F1 conflict; the ref model has no clip to trim', async () => {
    const { lib, real, film } = await h4Fixture();
    try {
      const d = real.doc('film'),
        b = groupOf(d, 'h4B');
      const video = (compositionItems(d, b).clips as Doc['clips'])
        .filter((c) => c.lanes.includes('video'))
        .sort((x, y) => Number(editorTime(y.startFrame) - editorTime(x.startFrame)))[0]!;
      real.command('film', [
        {
          kind: 'trim',
          clipId: video.id,
          edge: 'out',
          sourceInPTS: video.sourceInPTS,
          sourceOutPTS: String(editorTime(video.sourceOutPTS) - 10n),
          rippleTrackIds: [],
        },
      ]);
      // Scene B gets a newer revision through an ordinary real Scene command.
      const note = { ...reservation('note', 0n, 1n), label: 'note' };
      delete note.reservesTime;
      real.command('h4B', [{ kind: 'addMarker', marker: note }]);
      lib.set(pinKey(filmPin('h4B', 2)), real.doc('h4B'));
      const now = real.doc('film'),
        { group, ripple } = scopeFor(now, groupOf(now, 'h4B').id);
      let conflict: EditorError | null = null;
      try {
        real.command('film', [
          {
            kind: 'updateFromShot',
            compositionGroupId: group.id,
            oldChild: compositionPin(group),
            newChild: filmPin('h4B', 2),
            ripple,
          },
        ]);
      } catch (e) {
        conflict = e as EditorError;
      }
      expect(conflict?.code).toBe('EDITOR_COMPOSITION_CONFLICT');
      const partner = now.clips.find(
        (c) => c.linkedGroupId === video.linkedGroupId && c.id !== video.id,
      )!;
      expect(conflict!.affectedIds).toEqual(expect.arrayContaining([video.id, partner.id]));
      // Ref model: the same update is a plain pin change; there is no copied clip for a Film trim.
      const updated = cmd.updateRef(film, lib, 'ref_h4B', filmPin('h4B', 2));
      expect(Object.keys(updated.refs[0]!).sort()).toEqual(['pin', 'refId', 'startFrame']);
      results.H6 = {
        flatTrim: 'allowed today (real trim command on the Film)',
        thenUpdate: conflict!.code,
        conflictIds: conflict!.affectedIds.length,
        refModel: 'no clip; Film trim needs a new ref in/out field or is disallowed',
      };
    } finally {
      real.h.close();
    }
  }, 120000);
});

// ============================== H7 preview ==============================
const ranges = {
  'segment_video:1': {
    inPTS: '0',
    outPTS: '300',
    timebase: { num: 1, den: 30 },
    assetId: 'asset_video',
  },
  'segment_audio:1': {
    inPTS: '0',
    outPTS: '480000',
    timebase: { num: 1, den: 48000 },
    assetId: 'asset_audio',
  },
};
describe('H7 preview per Scene window', () => {
  it('per-window items concatenate to the whole-Film items; 60 × 12 plays continuously; gaps and music are the limits', () => {
    const noBlocks = { blocks: [] } as never;
    const small = filmOf(2, 8, 'pv_');
    const whole = web.scenePreviewItems(resolveFilm(small.film, small.lib), noBlocks, ranges);
    const parts = planRenderWindows(small.film, small.lib, { maxClips: 48, maxBytes: 1_048_576 });
    expect(parts).toHaveLength(2);
    expect(parts.flatMap((w) => web.scenePreviewItems(w.document, noBlocks, ranges))).toEqual(
      whole,
    );
    const big = filmOf(60, 12, 'pv60_');
    const windows = planRenderWindows(big.film, big.lib, { maxClips: 512, maxBytes: 1_048_576 });
    const items = windows.flatMap((w) => web.scenePreviewItems(w.document, noBlocks, ranges));
    const seconds = items.reduce((s, i) => s + i.end - i.start, 0);
    expect(items).toHaveLength(60 * 12 * 3);
    expect(items.some((i) => i.assetId === null)).toBe(false);
    expect(seconds).toBeCloseTo(Number(filmDuration(big.film, big.lib)) / 30, 6);
    // A gap at a window end is lost by local extent: the Film-level item list needs the window bounds.
    const gapped = cmd.moveRef(small.film, small.lib, 'ref1', '800');
    const gapWhole = web.scenePreviewItems(resolveFilm(gapped, small.lib), noBlocks, ranges);
    const gapParts = planRenderWindows(gapped, small.lib, {
      maxClips: 48,
      maxBytes: 1_048_576,
    }).flatMap((w) => web.scenePreviewItems(w.document, noBlocks, ranges));
    expect(gapWhole.filter((i) => i.label === 'Khoảng trống')).toHaveLength(1);
    expect(gapParts.filter((i) => i.label === 'Khoảng trống')).toHaveLength(0);
    // Film music is not a preview item: the builder lists video clips only.
    const withMusic = { ...small.film, tracks: [musicTrack(0)], clips: [musicClip(300, 240)] };
    expect(code(() => resolveFilm(withMusic, small.lib))).toBe('EDITOR_DOCUMENT_LIMIT'); // 33 tracks flat
    expect(
      planRenderWindows(withMusic, small.lib, { maxClips: 49, maxBytes: 1_048_576 }).flatMap((w) =>
        web.scenePreviewItems(w.document, noBlocks, ranges),
      ),
    ).toEqual(whole);
    results.H7 = {
      concatEqualWhole2x8: true,
      items60x12: items.length,
      seconds60x12: seconds,
      slatesAtJoins: 0,
      gapAtWindowEnd: 'lost unless the window bounds add the slate',
      filmMusic: 'not previewed (video clips only)',
    };
  }, 120000);
});

// ============================== H8 render planning ==============================
const preset2997 = { ...outputFixture, fps: { num: 30000, den: 1001 } };
function scene2997(frames: number): Doc {
  const d = {
    ...emptyEditorDocument(),
    output: { ...emptyEditorDocument().output, fps: { num: 30000, den: 1001 } },
  };
  const base = SHOT;
  d.tracks = structuredClone(base.tracks);
  const v = base.clips.find((c) => c.lanes.includes('video'))!,
    a = base.clips.find((c) => c.lanes.includes('audio'))!;
  d.clips = [
    {
      ...structuredClone(v),
      id: 'v',
      linkedGroupId: 'av',
      splitFromClipId: null,
      startFrame: '0',
      durationFrames: String(frames),
      sourceInPTS: '0',
      sourceOutPTS: String(frames),
    },
    {
      ...structuredClone(a),
      id: 'a',
      linkedGroupId: 'av',
      splitFromClipId: null,
      startFrame: '0',
      durationFrames: String(frames),
      sourceInPTS: '0',
      sourceOutPTS: String(Math.floor((frames * 8008) / 5)),
    },
  ];
  d.linkedGroups = [{ id: 'av', clipIds: ['v', 'a'] }];
  return validateEditorCoreDocument(d);
}
describe('H8 render windows', () => {
  it('60 × 12: frame-exact tiling under every measured limit; 48 kHz samples exact at 30 fps', () => {
    const { film, lib } = filmOf(60, 12, 'rw_');
    const windows = planRenderWindows(film, lib, { maxClips: 512, maxBytes: 1_048_576 });
    expect(windows).toHaveLength(60);
    let cursor = 0n,
      samples = 0n;
    for (const w of windows) {
      expect(w.refusal).toBeNull();
      expect(w.startFrame).toBe(cursor);
      expect(BigInt(w.spec!.output.frameCount)).toBe(w.endFrame - w.startFrame);
      expect(w.samples.integral).toBe(true);
      expect(w.documentBytes).toBeLessThan(1_048_576);
      expect(w.tracks).toBeLessThanOrEqual(32);
      expect(w.sourcePins).toBeLessThanOrEqual(512);
      cursor = w.endFrame;
      samples += w.samples.num / w.samples.den;
    }
    expect(cursor).toBe(filmDuration(film, lib));
    expect(samples).toBe(filmDuration(film, lib) * 1600n);
    const max = (
      k: 'documentBytes' | 'specBytes' | 'clips' | 'tracks' | 'sourcePins' | 'pinnedChildren',
    ) => Math.max(...windows.map((w) => w[k]));
    results.H8_60x12 = {
      windows: windows.length,
      scenesPerWindow: 1,
      why: 'two 24-track Scenes need 48 > 32 tracks',
      maxDocumentBytes: max('documentBytes'),
      maxSpecBytes: max('specBytes'),
      maxClips: max('clips'),
      maxTracks: max('tracks'),
      maxSourcePins: max('sourcePins'),
      pinnedChildren: max('pinnedChildren'),
      totalSamples: String(samples),
    };
  }, 120000);

  it('Film music and VO across a join: sample-contiguous pieces; ducking copied per window is NOT PROVEN', () => {
    const { film: base, lib } = filmOf(15, 8, 'mu_');
    const vo = { ...musicTrack(1), id: 'vo_track', audioRole: 'dialogue' as const };
    const film: FilmRefDoc = {
      ...base,
      tracks: [musicTrack(0), vo],
      clips: [
        musicClip(1300, 300),
        { ...musicClip(1400, 100), id: 'vo', trackId: 'vo_track', audioRole: 'dialogue' },
      ],
      ducking: [
        {
          id: 'duck',
          enabled: true,
          destinations: [{ kind: 'track', id: 'music_track' }],
          dialogueSources: [{ kind: 'track', id: 'vo_track' }],
          profile: {
            id: 'p',
            version: 1,
            thresholdDb: -24,
            ratio: 4,
            attackMs: 10,
            releaseMs: 150,
            rangeDb: 12,
          },
        },
      ],
    };
    const windows = planRenderWindows(film, lib, { maxClips: 512, maxBytes: 1_048_576 });
    const joined = windows.filter((w) => w.document.clips.some((c) => c.id === 'music'));
    expect(joined.length).toBeGreaterThanOrEqual(2);
    const pieces = joined.map((w) => w.document.clips.find((c) => c.id === 'music')!);
    for (let i = 1; i < pieces.length; i++)
      expect(pieces[i]!.sourceInPTS).toBe(pieces[i - 1]!.sourceOutPTS);
    expect(pieces[0]!.sourceInPTS).toBe('0');
    expect(pieces.at(-1)!.sourceOutPTS).toBe(String(300 * 1600));
    for (const w of joined) {
      expect(w.refusal).toBeNull();
      expect(w.spec!.ducking).toHaveLength(1);
      expect(renderTimeline(w.spec!).unsupported).toContain('ducking: signal-dependent envelope');
    }
    results.H8_music = {
      windows: windows.length,
      windowsWithMusic: joined.length,
      joins: joined.slice(1).map((w) => String(w.startFrame)),
      pieces: pieces.map((p) => [p.startFrame, p.durationFrames, p.sourceInPTS, p.sourceOutPTS]),
      sampleContiguous: true,
      ducking: 'route copied into each window; envelope state across the join NOT PROVEN',
    };
  }, 120000);

  it('29.97 fps: boundaries are frame-exact but sample-exact only on multiples of 5 frames', () => {
    const timebase = fixtureTimebase({ num: 1001, den: 30000 });
    const output = { ...emptyEditorDocument().output, fps: { num: 30000, den: 1001 } };
    const run = (frames: number, music: boolean) => {
      const lib: Library = new Map();
      const pins = [0, 1].map((i) => {
        const p = filmPin(`ntsc${frames}_${i}`);
        lib.set(pinKey(p), scene2997(frames));
        return p;
      });
      let film = emptyFilm(output);
      for (const [i, p] of pins.entries()) film = cmd.insertRef(film, lib, `r${i}`, p, i);
      if (music)
        film = {
          ...film,
          tracks: [musicTrack(0)],
          clips: [{ ...musicClip(60, 60), sourceOutPTS: String((60 * 8008) / 5) }],
        };
      return { film, lib };
    };
    const opts = { preset: preset2997, timebase };
    const a = run(89, false);
    const w89 = planRenderWindows(a.film, a.lib, { maxClips: 2, maxBytes: 1_048_576 }, opts);
    expect(w89).toHaveLength(2);
    expect(w89.every((w) => w.refusal === null)).toBe(true);
    expect(w89[0]!.samples).toEqual({ num: 712712n, den: 5n, integral: false }); // 142542.4 samples
    const m89 = run(89, true);
    expect(
      code(() => planRenderWindows(m89.film, m89.lib, { maxClips: 3, maxBytes: 1_048_576 }, opts)),
    ).toBe('EDITOR_RANGE_INVALID');
    // The engine's own split refuses the same boundary: this is today's arithmetic, not the helper's.
    const flat = resolveFilm(m89.film, m89.lib, { timebase });
    expect(
      code(() =>
        simulateEditorCommands(
          flat,
          [{ kind: 'split', clipId: 'music', frame: '89' }],
          timebase,
          (id, i, s) => `x${i}${s}_${id}`,
        ),
      ),
    ).toBe('EDITOR_RANGE_INVALID');
    const m90 = run(90, true);
    const w90 = planRenderWindows(m90.film, m90.lib, { maxClips: 3, maxBytes: 1_048_576 }, opts);
    expect(w90.every((w) => w.refusal === null && w.samples.integral)).toBe(true);
    const p = w90.map((w) => w.document.clips.find((c) => c.id === 'music')!);
    expect(p[1]!.sourceInPTS).toBe(p[0]!.sourceOutPTS);
    expect(windowSamples(5n, output).integral).toBe(true);
    expect([1n, 2n, 3n, 4n].map((n) => windowSamples(n, output).integral)).toEqual([
      false,
      false,
      false,
      false,
    ]);
    results.H8_2997 = {
      samplesPerFrame: '8008/5',
      window89: '712712/5 (not integral)',
      music89: 'EDITOR_RANGE_INVALID (engine split agrees)',
      window90: 'integral, pieces contiguous',
      rule: 'N × 48000 × 1001 ≡ 0 (mod 30000) ⇔ N ≡ 0 (mod 5)',
    };
  });

  it('records what a window cannot represent: trailing gap, Film reservation, Film transition', () => {
    const { film, lib } = filmOf(2, 8, 'nr_');
    const gapped = cmd.moveRef(film, lib, 'ref1', '800');
    const g = planRenderWindows(gapped, lib, { maxClips: 48, maxBytes: 1_048_576 });
    expect(g[0]!.refusal).toBe('frameCount 720 != window 800');
    const reserved = cmd.addPlaceholder(film, lib, 2, 30n, 'later');
    expect(
      planRenderWindows(reserved, lib, { maxClips: 48, maxBytes: 1_048_576 }).at(-1)!.refusal,
    ).toBe('EDITOR_DRAFT_INCOMPLETE');
    // A transition needs two clip ids; a FilmRefDoc can name no Scene clip, so none can cross a join.
    expect(Object.keys(film)).not.toContain('transitions');
    results.H8_unrepresentable = {
      trailingGap: 'renderRange is always [0, timelineExtent]',
      filmReservation: 'EDITOR_DRAFT_INCOMPLETE (same as today)',
      crossSceneTransition: 'not representable (no Scene clip identity at Film level)',
      transitionsToday: 'setTransition is an unsupported operation',
    };
  });
});

describe('M1 Film audio shares each window track budget', () => {
  const limits = { maxClips: 512, maxBytes: 1_048_576 };
  const cases: Record<string, unknown> = {};
  results.M1 = {
    cases,
    rule: 'per-window ceiling = 32 − Film tracks present in that window',
  };

  it('(a) one 16-shot Scene without Film tracks fills one valid 32-track window', () => {
    const { film, lib } = filmOf(1, 16, 'm1a_');
    const windows = planRenderWindows(film, lib, limits);
    expect(windows).toHaveLength(1);
    expect(windows[0]!.refusal).toBeNull();
    expect(windows[0]!.tracks).toBe(32);
    cases.a = { windows: windows.length, tracks: windows[0]!.tracks, refusal: windows[0]!.refusal };
  });

  it('(b) one music track over a 16-shot Scene exceeds both planner and resolver budgets', () => {
    const { film: base, lib, pins } = filmOf(1, 16, 'm1b_');
    const film: FilmRefDoc = {
      ...base,
      tracks: [musicTrack(0)],
      clips: [musicClip(300, 300)],
    };
    const plannerCode = code(() => planRenderWindows(film, lib, limits));
    const resolverCode = code(() =>
      resolveFilm(film, lib, {
        refIds: ['ref0'],
        window: { startFrame: 0n, endFrame: filmDuration(film, lib) },
      }),
    );
    expect(plannerCode).toBe('EDITOR_DOCUMENT_LIMIT');
    expect(resolverCode).toBe('EDITOR_DOCUMENT_LIMIT');
    const sceneTracks = lib.get(pinKey(pins[0]!))!.tracks.length;
    cases.b = {
      sceneTracks,
      filmTracks: film.tracks.length,
      requestedTracks: sceneTracks + film.tracks.length,
      plannerCode,
      resolverCode,
    };
  });

  it('(c) music and VO over a 15-shot Scene fit exactly in one 32-track window', () => {
    const { film: base, lib } = filmOf(1, 15, 'm1c_');
    const film: FilmRefDoc = {
      ...base,
      tracks: [musicTrack(0), { ...musicTrack(1), id: 'vo_track', audioRole: 'dialogue' }],
      clips: [
        musicClip(300, 300),
        { ...musicClip(300, 300), id: 'vo', trackId: 'vo_track', audioRole: 'dialogue' },
      ],
    };
    const windows = planRenderWindows(film, lib, limits);
    expect(windows).toHaveLength(1);
    expect(windows[0]!.refusal).toBeNull();
    expect(windows[0]!.tracks).toBe(32);
    const filmTracks = windows[0]!.document.tracks.filter((t) =>
      film.tracks.some((f) => f.id === t.id),
    );
    expect(filmTracks.map((t) => t.id)).toEqual(['music_track', 'vo_track']);
    cases.c = {
      windows: windows.length,
      tracks: windows[0]!.tracks,
      filmTracks: filmTracks.length,
      refusal: windows[0]!.refusal,
    };
  });

  it('(d) music, VO and SFX over a 15-shot Scene exceed the window track budget', () => {
    const { film: base, lib, pins } = filmOf(1, 15, 'm1d_');
    const film: FilmRefDoc = {
      ...base,
      tracks: [
        musicTrack(0),
        { ...musicTrack(1), id: 'vo_track', audioRole: 'dialogue' },
        { ...musicTrack(2), id: 'sfx_track', audioRole: 'sfx' },
      ],
      clips: [
        musicClip(300, 300),
        { ...musicClip(300, 300), id: 'vo', trackId: 'vo_track', audioRole: 'dialogue' },
        { ...musicClip(300, 300), id: 'sfx', trackId: 'sfx_track', audioRole: 'sfx' },
      ],
    };
    const plannerCode = code(() => planRenderWindows(film, lib, limits));
    expect(plannerCode).toBe('EDITOR_DOCUMENT_LIMIT');
    const sceneTracks = lib.get(pinKey(pins[0]!))!.tracks.length;
    cases.d = {
      sceneTracks,
      filmTracks: film.tracks.length,
      requestedTracks: sceneTracks + film.tracks.length,
      plannerCode,
    };
  });

  it('(e) music only over Scene Y consumes no tracks in the 16-shot Scene X window', () => {
    const lib: Library = new Map();
    const x = addScene(lib, 'm1e_X', 16);
    const y = addScene(lib, 'm1e_Y', 8);
    let film = cmd.insertRef(emptyFilm(), lib, 'refX', x.pin, 0);
    film = cmd.insertRef(film, lib, 'refY', y.pin, 1);
    film = {
      ...film,
      tracks: [musicTrack(0)],
      clips: [musicClip(Number(timelineExtent(x.doc)) + 300, 300)],
    };
    const windows = planRenderWindows(film, lib, limits);
    expect(windows).toHaveLength(2);
    expect(windows.every((w) => w.refusal === null)).toBe(true);
    expect(windows[0]!.refIds).toEqual(['refX']);
    expect(windows[0]!.tracks).toBe(32);
    expect(windows[0]!.document.tracks.some((t) => t.id === 'music_track')).toBe(false);
    expect(windows[0]!.document.clips.some((c) => c.id === 'music')).toBe(false);
    expect(windows[1]!.refIds).toEqual(['refY']);
    expect(windows[1]!.tracks).toBe(17);
    expect(windows[1]!.document.tracks.some((t) => t.id === 'music_track')).toBe(true);
    expect(windows[1]!.document.clips.some((c) => c.id === 'music')).toBe(true);
    cases.e = windows.map((w) => ({
      refIds: w.refIds,
      tracks: w.tracks,
      filmTracks: w.document.tracks.filter((t) => t.id === 'music_track').length,
      refusal: w.refusal,
    }));
  });
});

// ============================== H10 storage ==============================
describe('H10 storage per Film edit', () => {
  it('50 real edits on a flat 2 × 7 Film vs 50 ref edits', async () => {
    const lib: Library = new Map();
    const ids = ['stA', 'stB'];
    for (const id of ids) addScene(lib, id, 7);
    const real = await realStore([...seedsFor(lib, ids), ['film', emptyEditorDocument()]]);
    try {
      let film = emptyFilm();
      for (const [i, id] of ids.entries()) {
        const pin = filmPin(id);
        real.command('film', [
          insertOp(real.doc('film'), pin, lib.get(pinKey(pin))!, BigInt(i * 630)),
        ]);
        film = cmd.insertRef(film, lib, `ref${i}`, pin, i);
      }
      const first = real.revision('film');
      let hist = history.start(film);
      for (let i = 0; i < 50; i++) {
        const d = real.doc('film');
        const own = (compositionItems(d, groupOf(d, 'stB')).clips as Doc['clips']).filter(
          (c) => !c.archived,
        );
        const delta = i % 2 === 0 ? 1n : -1n;
        real.command('film', [
          {
            kind: 'move',
            moves: own.map((c) => ({
              clipId: c.id,
              trackId: c.trackId,
              startFrame: String(editorTime(c.startFrame) + delta),
            })),
            linkedClipIds: own.map((c) => c.id),
            rippleTrackIds: [],
            rippleFromFrame: '0',
            rippleDeltaFrames: '0',
          },
        ]);
        const ref = history.head(hist).refs[1]!;
        hist = history.commit(
          hist,
          cmd.moveRef(history.head(hist), lib, 'ref1', String(editorTime(ref.startFrame) + delta)),
        );
      }
      const q = (sql: string) =>
        Number((real.h.db.prepare(sql).get(first) as { n: number | bigint }).n);
      const documentBytes = q(
        "SELECT COALESCE(SUM(LENGTH(CAST(document_json AS BLOB))),0) AS n FROM studio_timeline_revisions WHERE timeline_id='film' AND revision>?",
      );
      const originBytes = q(
        "SELECT COALESCE(SUM(LENGTH(CAST(mapping_json AS BLOB))+LENGTH(composition_group_id)+LENGTH(child_assembly_id)+LENGTH(child_timeline_id)+24),0) AS n FROM studio_assembly_revision_origins WHERE timeline_id='film' AND timeline_revision>?",
      );
      const sourceBytes = q(
        "SELECT COALESCE(SUM(LENGTH(clip_id)+LENGTH(segment_id)+LENGTH(source_id)+LENGTH(source_kind)+LENGTH(asset_digest)+16),0) AS n FROM studio_timeline_revision_sources WHERE timeline_id='film' AND timeline_revision>?",
      );
      const flatPerEdit = (documentBytes + originBytes + sourceBytes) / 50;
      const refPerEdit = hist.nodes.slice(1).reduce((s, n) => s + bytes(n), 0) / 50;
      expect(real.revision('film') - first).toBe(50);
      expect(refPerEdit * 50).toBeLessThan(flatPerEdit);
      results.H10 = {
        film: '2 × 7 AV shots, 2 cuts each',
        edits: 50,
        flat: {
          documentBytes,
          originBytes,
          sourcePinBytes: sourceBytes,
          perEdit: Math.round(flatPerEdit),
          originToDocument: Number((originBytes / documentBytes).toFixed(2)),
        },
        ref: { perEdit: Math.round(refPerEdit), total: Math.round(refPerEdit * 50) },
        ratio: Math.round(flatPerEdit / refPerEdit),
        ref60x12PerEdit: 'see H1 filmRefBytes (≈8.7 KB); flat 60 × 12 cannot exist',
      };
    } finally {
      real.h.close();
    }
  }, 120000);
});

// ============================== H9 nested depth ==============================
describe('H9 what the Film would need to see', () => {
  it('today block flags are Shot-scoped: a Scene block finds no Shot, so "Có bản mới" never fires for Scenes', () => {
    const library = {
      scenes: [
        {
          shots: [],
          assemblies: [
            { assemblyId: 'a_sceneX', revision: 1, timelineId: 'sceneX', timelineRevision: 4 },
          ],
        },
      ],
    } as never;
    const block = {
      groupId: 'g',
      pin: filmPin('sceneX', 3),
      shotKey: null,
      localEditIds: [],
      pinnedAssemblyArchived: false,
    } as never;
    const flags = web.sceneBlockFlags(block, library).map((f) => f.kind);
    expect(flags).toEqual(['missing']);
    // In the ref model the rule needs only the Scene head: pinned r3 < head r4.
    const pinned = filmPin('sceneX', 3).timelineRevision,
      head = 4;
    expect(head > pinned).toBe(true);
    results.H9 = { todayFlagsForSceneBlock: flags, refNeeds: 'Scene head revision only' };
  });
});
