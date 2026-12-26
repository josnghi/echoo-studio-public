import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { MEDIA_PROBE_PROFILE_DIGEST } from '../../packages/domain/src/media-probe';
import { editorSha256 } from '../../packages/domain/src/editor-canonical';
import type { EditorProbe, FilmDocumentV1 } from '../../packages/contracts/src/studio-editor';
import { multitrackEditorDocument } from './editor';
import { emptyEditorDocument } from './editor';
import type { realFilmFixture } from './film-render-real';
import { StudioRenderService } from '../../packages/application/src/studio-render';
import { LocalRenderSupervisor } from '../../apps/control-plane/src/local-render';
type Fixture = Awaited<ReturnType<typeof realFilmFixture>>;

export async function addRealFilmMusic(
  f: Fixture,
  frames: number,
  fps: number,
  gainDb = -6,
  fades = true,
) {
  const seconds = Math.ceil(frames / fps),
    file = await f.harness.ffmpeg(
      [
        '-f',
        'lavfi',
        '-i',
        `aevalsrc='0.012*sin(2*PI*770*t)|0.012*sin(2*PI*770*t)':s=48000:d=${seconds}`,
        '-c:a',
        'pcm_f32le',
        '-ar',
        '48000',
        '-ac',
        '2',
      ],
      'film-music.wav',
    );
  const raw = await f.harness.run('ffprobe', [
      '-v',
      'error',
      '-show_streams',
      '-show_format',
      '-of',
      'json',
      `file:${file}`,
    ]),
    metadata = JSON.parse(raw.stdout) as {
      streams: Array<{
        index: number;
        codec_type: string;
        sample_rate: string;
        channels: number;
        duration_ts: number;
        time_base: string;
      }>;
      format: { duration: string };
    },
    audio = metadata.streams[0]!;
  if (
    metadata.streams.length !== 1 ||
    audio.codec_type !== 'audio' ||
    audio.sample_rate !== '48000' ||
    audio.channels !== 2 ||
    audio.time_base !== '1/48000' ||
    audio.duration_ts !== seconds * 48000
  )
    throw Error('Measured audio fixture shape differs');
  const identity = await f.harness.tooling.verify(f.harness.directory);
  // The product importer remains video-only. This is the explicit trusted-fixture gate using
  // measured WAV timestamps; it does not grant or fake a production audio-import capability.
  const probe: EditorProbe = {
      profileDigest: MEDIA_PROBE_PROFILE_DIGEST,
      resultDigest: editorSha256(metadata),
      toolDigest: identity.ffprobe.sha256,
      evidence: 'trusted_fixture',
      status: 'supported',
      containerDuration: String(Math.round(Number(metadata.format.duration) * 1000000)),
      streams: [
        {
          index: audio.index,
          kind: 'audio',
          originPTS: '0',
          endPTS: String(audio.duration_ts),
          timebase: { num: 1, den: 48000 },
          framePTS: [],
          keyframePTS: [],
          indexRef: null,
          durationEvidence: 'fixture_verified',
        },
      ],
    },
    bytes = await readFile(file),
    sha256 = createHash('sha256').update(bytes).digest('hex'),
    samples = (frames * 48000) / fps;
  f.h.store.editorImportFixture(
    {
      ...f.h.base,
      kind: 'importFixture',
      commandId: 'real_music_source',
      id: 'real_music_source',
      workspaceId: 'workspace',
      contentId: f.h.content.id,
      importedAssetId: 'real_music_asset',
      sha256,
      mediaKind: 'audio',
      mimeType: 'audio/wav',
      sizeBytes: bytes.length,
      originalBasename: 'film-music.wav',
      provenance: { origin: 'synthetic_fixture', fixtureId: 'real_film_music' },
      probe,
    },
    'film_real_music',
  );
  await mkdir(path.join(f.h.dir, 'assets', 'fixtures'), { recursive: true });
  await writeFile(path.join(f.h.dir, 'assets', 'fixtures', sha256), bytes);
  f.h.store.editorCreate(
    {
      ...f.h.base,
      kind: 'segment',
      commandId: 'real_music_segment',
      id: 'real_music_segment',
      ownerId: 'owner',
      sourceId: 'real_music_source',
      sha256,
      probeProfileDigest: probe.profileDigest,
      inPTS: '0',
      outPTS: String(samples),
      timebase: { num: 1, den: 48000 },
      streams: probe.streams.map((s) => s.index),
    },
    'film_real_music',
  );
  const template = multitrackEditorDocument(3),
    track = {
      ...template.tracks[2]!,
      id: 'real_film_music_track',
      kind: 'audio' as const,
      audioRole: 'music' as const,
      order: 0,
      gainDb: 0,
      muted: false,
      fades: { in: null, out: null },
    },
    clip = {
      ...template.clips[2]!,
      id: 'real_film_music_clip',
      trackId: track.id,
      segmentId: 'real_music_segment',
      sourceInPTS: '0',
      sourceOutPTS: String(samples),
      startFrame: '0',
      durationFrames: String(frames),
      streams: probe.streams.map((s) => s.index),
      lanes: ['audio' as const],
      audioRole: 'music' as const,
      gainDb,
      muted: false,
      fades: {
        in: fades ? { length: '2', unit: 'frames' as const, curve: 'linear' as const } : null,
        out: fades ? { length: '3', unit: 'frames' as const, curve: 'linear' as const } : null,
      },
      linkedGroupId: null,
      compositionGroupId: null,
    };
  f.edit(f.film.timelineId, [
    { kind: 'addTrack', track },
    { kind: 'insert', clip, mode: 'overwrite', rippleTrackIds: [], overwriteClipIds: [] },
  ]);
  return {
    track,
    clip,
    pcm: await readFile(await f.harness.pcm(file, 'film-music-source.pcm')),
    samples,
    fadeInSamples: fades ? (2 * 48000) / fps : 0,
    fadeOutSamples: fades ? (3 * 48000) / fps : 0,
    gain: 10 ** (gainDb / 20),
  };
}
export async function runRealFilmRender(
  f: Fixture,
  directory: string,
  role: 'muxed' | 'audio_bed',
) {
  const service = new StudioRenderService(
      f.port,
      f.editor,
      f.harness.tooling,
      () => directory,
      f.assets,
    ),
    supervisor = new LocalRenderSupervisor(
      f.port,
      service,
      f.harness.tooling,
      f.assets,
      f.workRoot,
      { clock: f.clock, scheduler: f.scheduler },
    ),
    prepared = await service.prepare({ ...f.request(), outputRole: role }),
    job = await service.submit({ specDigest: prepared.specDigest });
  for (let i = 0; i < 40; i++) {
    if (['completed', 'failed'].includes(f.port.getRenderJob(job.id)!.state)) break;
    if (!(await supervisor.processNext())) break;
  }
  return { job: f.port.getRenderJob(job.id)!, spec: service.spec(prepared.specDigest) };
}

export async function renderRealFilm(
  f: Fixture,
  directory: string,
  role: 'muxed' | 'audio_bed',
  name: string,
) {
  const { job: completed, spec } = await runRealFilmRender(f, directory, role);
  if (completed.state !== 'completed')
    throw Error(`Real Film ${name}: ${completed.state}/${completed.safeErrorCode}`);
  const row = f.h.db
      .prepare('SELECT internal_relative_path FROM studio_derived_assets WHERE id=?')
      .get(completed.assetId)!,
    file = await f.assets.managedAssetPath(String(row.internal_relative_path));
  return {
    file,
    spec,
    pcm: await readFile(await f.harness.pcm(file, `${name}.pcm`)),
    job: completed,
  };
}
export function currentRealFilm(f: Fixture) {
  return f.h.store.editorRead({ kind: 'film', id: f.film.timelineId })!.data
    .document as FilmDocumentV1;
}

/** Two distinct Shot owners/assemblies, one non-keyframe half, composed through the existing
 * insertAssemblyRevision command. This is synthetic footage-like media, never a provider. */
export async function useTwoShotScene24(f: Fixture) {
  const children: Array<{
    pin: {
      assemblyId: string;
      assemblyRevision: number;
      timelineId: string;
      timelineRevision: number;
    };
    tracks: string[];
  }> = [];
  for (let i = 0; i < 2; i++) {
    const shot = await f.h.app.studioShotSave({
        contentId: f.h.content.id,
        sceneOrder: 1,
        fields: {
          visualDescription: `Synthetic cut ${i}`,
          durationSeconds: 1,
          camera: '',
          dialogue: '',
          voiceOver: '',
          onScreenText: '',
          storyboardPrompt: '',
          generationNotes: '',
        },
      }),
      ownerId = `two_shot_owner_${i}`,
      source = f.sources[i]!,
      video = source.probe.streams.find((s) => s.kind === 'video')!,
      record = f.h.store.editorRead({ kind: 'source', id: `real_film_source_${i}` })!;
    f.h.store.editorCreate(
      {
        ...f.h.base,
        kind: 'owner',
        commandId: ownerId,
        id: ownerId,
        workspaceId: 'workspace',
        contentId: f.h.content.id,
        scope: 'shot',
        sceneOrder: 1,
        shotId: shot.shotId,
      },
      'two_shot_fixture',
    );
    f.h.store.editorCreate(
      {
        ...f.h.base,
        kind: 'segment',
        commandId: `two_shot_segment_${i}`,
        id: `two_shot_segment_${i}`,
        ownerId,
        sourceId: record.id,
        sha256: String(record.data.sha256),
        probeProfileDigest: source.probe.profileDigest,
        inPTS: i === 0 ? '0' : video.framePTS[12]!,
        outPTS: i === 0 ? video.framePTS[12]! : video.endPTS!,
        timebase: video.timebase,
        streams: source.probe.streams.map((s) => s.index),
      },
      'two_shot_fixture',
    );
    const shotAssembly = f.h.root({
      kind: 'createShotAssemblyFromSegments',
      ownerId,
      expectedOwnerRevision: 1,
      title: `Shot ${i + 1}`,
      output: { ...emptyEditorDocument().output, fps: { num: 24, den: 1 } },
      segments: [{ segmentId: `two_shot_segment_${i}`, segmentRevision: 1 }],
    }).shotAssembly!;
    const timeline = f.h.store.editorRead({ kind: 'timeline', id: shotAssembly.timelineId })!,
      document = timeline.data.document as { tracks: Array<{ id: string }> };
    children.push({
      pin: {
        assemblyId: shotAssembly.assemblyId,
        assemblyRevision: 1,
        timelineId: shotAssembly.timelineId,
        timelineRevision: shotAssembly.timelineRevision,
      },
      tracks: document.tracks.map((t) => t.id),
    });
  }
  const sceneOwner = f.h.store.editorRead({ kind: 'owner', id: 'film_render_scene_owner' })!;
  f.h.store.editorCreate(
    {
      ...f.h.base,
      kind: 'assembly',
      commandId: 'two_shot_scene',
      id: 'two_shot_scene',
      ownerId: sceneOwner.id,
      expectedOwnerRevision: sceneOwner.revision,
      title: 'Two Shot Scene',
    },
    'two_shot_fixture',
  );
  f.h.store.editorCreate(
    {
      ...f.h.base,
      kind: 'timeline',
      commandId: 'two_shot_scene_timeline',
      id: 'two_shot_scene_timeline',
      assemblyId: 'two_shot_scene',
      expectedAssemblyRevision: 1,
      document: {
        ...emptyEditorDocument(),
        output: { ...emptyEditorDocument().output, fps: { num: 24, den: 1 } },
      },
    },
    'two_shot_fixture',
  );
  f.edit(
    'two_shot_scene_timeline',
    children.map((child, i) => ({
      kind: 'insertAssemblyRevision',
      child: child.pin,
      destinationFrame: String(i * 12),
      targetTracks: child.tracks.map((childTrackId, j) => ({ childTrackId, order: i * 2 + j })),
    })),
  );
  const ref = currentRealFilm(f).refs[0]!;
  f.edit(f.film.timelineId, [
    {
      kind: 'replaceSceneRef',
      refId: ref.refId,
      oldPin: ref.pin,
      newPin: {
        assemblyId: 'two_shot_scene',
        assemblyRevision: 1,
        timelineId: 'two_shot_scene_timeline',
        timelineRevision: 2,
      },
    },
  ]);
  return children.map((child) => child.pin);
}
