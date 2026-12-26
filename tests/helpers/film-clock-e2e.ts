import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { SqliteStore } from '../../packages/persistence/src/index';
import { parseFfprobeDocument } from '../../packages/domain/src/media-probe';
import type {
  EditorAssemblyPin,
  EditorOperation,
  EditorProbe,
} from '../../packages/contracts/src/studio-editor';
import { FakeClock } from './runtime';
import { emptyEditorDocument, multitrackEditorDocument } from './editor';

/** Offline, explicitly enabled fixture import. Never calls a provider or a media process. */
export function seedFilmClockScenes(
  stateRoot: string,
  contentId: string,
  projectId: string,
  fps: 24 | 30,
) {
  const store = new SqliteStore(
    path.join(stateRoot, 'echoo-studio.sqlite'),
    new FakeClock(new Date('2026-10-24T00:00:00.000Z')),
    { editorFixturesForTesting: true },
  );
  const base = {
    schemaVersion: 1 as const,
    actorKind: 'fixture' as const,
    expectedRevision: 0 as const,
  };
  const create = (input: Record<string, unknown>) =>
    store.editorCreate({ ...base, ...input } as never, 'clock_fixture');
  const pins: EditorAssemblyPin[] = [];
  try {
    create({ kind: 'workspace', id: 'clock_workspace', commandId: 'clock_workspace', projectId });
    for (const [i, name] of ['a', 'b'].entries()) {
      const key = `clock_${name}`,
        bytes = readFileSync(
          path.resolve(`tests/fixtures/m07-footage/film-clock-${fps}-${name}.mp4`),
        );
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      const parsed = parseFfprobeDocument(
        JSON.parse(
          readFileSync(
            path.resolve(`tests/fixtures/m07-footage/film-clock-${fps}-${name}.json`),
            'utf8',
          ),
        ),
        { profileDigest: 'a'.repeat(64), toolDigest: 'b'.repeat(64) },
      );
      if (parsed.status !== 'supported' || !parsed.probe)
        throw Error(`Clock probe ${name}: ${parsed.status}`);
      const probe: EditorProbe = {
        ...parsed.probe,
        evidence: 'trusted_fixture',
        streams: parsed.probe.streams.map((s) => ({ ...s, durationEvidence: 'fixture_verified' })),
      };
      const video = probe.streams.find((s) => s.kind === 'video')!;
      create({
        kind: 'owner',
        id: `${key}_shot`,
        commandId: `${key}_shot`,
        workspaceId: 'clock_workspace',
        contentId,
        scope: 'shot',
        sceneOrder: i + 1,
        shotId: null,
      });
      create({
        kind: 'generatedSource',
        id: key,
        commandId: key,
        workspaceId: 'clock_workspace',
        ownerId: `${key}_shot`,
        assetId: `take_${name}`,
        sha256,
        probe,
      });
      create({
        kind: 'segment',
        id: `${key}_segment`,
        commandId: `${key}_segment`,
        ownerId: `${key}_shot`,
        sourceId: key,
        sha256,
        probeProfileDigest: probe.profileDigest,
        inPTS: '0',
        outPTS: video.endPTS,
        timebase: video.timebase,
        streams: probe.streams.map((s) => s.index),
      });
      create({
        kind: 'owner',
        id: `${key}_scene`,
        commandId: `${key}_scene`,
        workspaceId: 'clock_workspace',
        contentId,
        scope: 'scene',
        sceneOrder: i + 1,
        shotId: null,
      });
      create({
        kind: 'assembly',
        id: `${key}_assembly`,
        commandId: `${key}_assembly`,
        ownerId: `${key}_scene`,
        expectedOwnerRevision: 1,
        title: `Cảnh ${i + 1} clock ${name}`,
      });
      const doc = emptyEditorDocument();
      doc.output.fps.num = fps;
      create({
        kind: 'timeline',
        id: `${key}_timeline`,
        commandId: `${key}_timeline`,
        assemblyId: `${key}_assembly`,
        expectedAssemblyRevision: 1,
        document: doc,
      });
      const template = multitrackEditorDocument(1),
        track = template.tracks[0]!,
        clip = template.clips[0]!;
      const operations: EditorOperation[] = [
        { kind: 'addTrack', track },
        {
          kind: 'insert',
          mode: 'overwrite',
          rippleTrackIds: [],
          overwriteClipIds: [],
          clip: {
            ...clip,
            id: `${key}_clip`,
            segmentId: `${key}_segment`,
            sourceInPTS: '0',
            sourceOutPTS: video.framePTS[fps / 2]!,
            durationFrames: String(fps / 2),
            streams: probe.streams.map((s) => s.index),
            lanes: ['video', 'audio'],
          },
        },
      ];
      store.editorCommand(
        {
          schemaVersion: 1,
          actorKind: 'fixture',
          commandId: `${key}_content`,
          timelineId: `${key}_timeline`,
          expectedTimelineRevision: 1,
          expectedHistoryCursorId: null,
          operations,
        },
        'clock_fixture',
      );
      const head = store.editorRead({ kind: 'timeline', id: `${key}_timeline` })!;
      const pin = {
        assemblyId: `${key}_assembly`,
        assemblyRevision: 1,
        timelineId: `${key}_timeline`,
        timelineRevision: head.revision,
      };
      pins.push(pin);
      store.editorRootCommand(
        {
          schemaVersion: 1,
          actorKind: 'fixture',
          commandId: `${key}_active`,
          kind: 'setActiveAssembly',
          ownerId: `${key}_scene`,
          expectedOwnerRevision: 1,
          assemblyId: pin.assemblyId,
          expectedAssemblyRevision: 1,
        },
        'clock_fixture',
      );
    }
    return { pins, fps };
  } finally {
    store.close();
  }
}
