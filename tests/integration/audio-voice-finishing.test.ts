import path from 'node:path';
import { expect, it } from 'vitest';
import { FakeTtsSupplier } from '../../packages/adapters/src/tts/fake';
import { EditorImportService } from '../../packages/application/src/editor-import';
import { EditorImportFiles } from '../../packages/asset-store/src/editor-import';
import {
  planVoiceRecording,
  voiceLinesForScene,
} from '../../packages/domain/src/audio-voice-lines';
import { productionAssemblyReader } from '../../packages/persistence/src/production-assembly';
import { filmEditorFixture } from '../helpers/film-editor';
import { FakeMediaTooling, fakeToolIdentity, recordedFfprobe } from '../helpers/media-tooling';
import {
  MEDIA_PROBE_PROFILE_DIGEST,
  parseFfprobeDocument,
} from '../../packages/domain/src/media-probe';
import type { StudioSceneCreativeDetailView } from '../../packages/contracts/src/studio';
import type { FilmView, TimelineDocumentV1 } from '../../packages/contracts/src/studio-editor';

it('imports a deterministic fake WAV, places dialogue at the pinned Shot, and reports finishing from the Film revision', async () => {
  const f = await filmEditorFixture();
  try {
    const scenePin = f.scene('voice_scene', '30');
    f.activate(scenePin);
    const film = f.create();
    const filmView = f.h.store.editorRead({ kind: 'film', id: film.timelineId })!
      .data as unknown as FilmView;
    const sceneDoc = f.h.store.editorRead({
      kind: 'timeline',
      id: scenePin.timelineId,
      revision: scenePin.timelineRevision,
    })!.data.document as TimelineDocumentV1;
    const detail = {
      sceneOrder: 1,
      dialogue: 'Xin chào các bạn đang xem',
      voiceOver: '',
    } as StudioSceneCreativeDetailView;
    const line = voiceLinesForScene(filmView.spans[0]!, detail, undefined, sceneDoc)[0]!;
    const supplier = new FakeTtsSupplier();
    const input = { text: line.text, voiceId: 'fixture', language: 'vi' };
    const wav = Buffer.from(await supplier.synthesize(input));
    expect(await supplier.synthesize(input)).toEqual(wav);
    expect(wav.toString('ascii', 8, 12)).toBe('WAVE');
    const samples = wav.readUInt32LE(40) / 2;
    const raw = recordedFfprobe('cfr') as {
      streams: Array<Record<string, unknown>>;
      frames: unknown[];
      format: object;
    };
    raw.streams = raw.streams
      .filter((stream) => stream.codec_type === 'audio')
      .map((stream) => ({ ...stream, duration_ts: samples, time_base: '1/48000' }));
    const probe = parseFfprobeDocument(raw, {
      profileDigest: MEDIA_PROBE_PROFILE_DIGEST,
      toolDigest: fakeToolIdentity.toolDigest,
    });
    if (probe.status !== 'supported') throw Error(probe.status);
    const tools = new FakeMediaTooling();
    tools.next = () => ({ status: 'supported', reason: null, probe: probe.probe });
    const store = f.h.store.editorImports();
    const importer = new EditorImportService(
      store,
      new EditorImportFiles(
        path.join(f.h.dir, 'voice-staging'),
        path.join(f.h.dir, 'assets'),
        (name) => store.referenced(name),
      ),
      tools,
      () => 'D:\\configured-tools',
    );
    const imported = await importer.importMedia(
      {
        principal: 'local_browser',
        commandId: 'fixture_voice_import',
        projectId: f.h.project.projectId,
        contentId: f.h.content.id,
        originalBasename: 'voice.wav',
        declaredMimeType: 'audio/wav',
      },
      (async function* () {
        yield wav;
      })(),
    );
    const source = store
      .list(f.h.content.id)
      .find((entry) => entry.sourceId === imported.sourceId)!;
    const audio = source.probe.streams[0]!;
    expect(audio.endPTS).toBe(String(samples));
    f.h.store.editorCreate(
      {
        ...f.h.base,
        kind: 'segment',
        commandId: 'voice_segment',
        ownerId: film.ownerId,
        id: 'voice_segment',
        sourceId: source.sourceId,
        probeProfileDigest: source.probe.profileDigest,
        sha256: source.sha256,
        inPTS: '0',
        outPTS: audio.endPTS!,
        timebase: audio.timebase,
        streams: [audio.index],
      },
      'fixture_voice',
    );
    let ordinal = 0;
    const plan = (document: FilmView['document']) =>
      planVoiceRecording({
        document,
        line,
        source,
        segmentId: 'voice_segment',
        segmentRevision: 1,
        timelineEnd: '30',
        id: (kind) => `${kind}_${++ordinal}`,
      });
    const recording = plan(filmView.document);
    expect(recording.trimmed).toBe(true);
    f.command(film.timelineId, recording.operations);
    const placed = f.doc(film.timelineId);
    expect(placed.tracks).toMatchObject([{ audioRole: 'dialogue' }]);
    expect(placed.clips).toMatchObject([
      {
        audioRole: 'dialogue',
        startFrame: '0',
        durationFrames: '30',
        sourceOutPTS: '48000',
        voiceLine: { refId: line.refId, shotKey: 'legacy_primary', kind: 'dialogue' },
      },
    ]);
    const first = placed.clips[0]!.id;
    f.command(film.timelineId, plan(placed).operations);
    expect(f.doc(film.timelineId).clips.map((clip) => clip.id)).not.toContain(first);
    expect(f.doc(film.timelineId).clips).toHaveLength(1);
    const pin = f.pin(film.timelineId);
    const draft = { commandId: 'fixture', ...pin, title: 'Voice' };
    const state = f.h.snapshot();
    expect(productionAssemblyReader(f.h.db).readFinishing(draft)).toEqual({
      timelineRevision: pin.timelineRevision,
      audioPlanApplied: true,
      subtitleState: 'none',
    });
    expect(f.h.snapshot()).toEqual(state);
  } finally {
    f.close();
  }
});
