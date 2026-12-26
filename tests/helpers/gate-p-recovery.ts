import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { realFilmFixture } from './film-render-real';
import { insertOperation, setupOperations } from './editor-commands';
import { emptyEditorDocument } from './editor';
import { renderBrowserForFixture } from './render-browser';
import { EditorImportFiles } from '../../packages/asset-store/src/editor-import';
import { EditorImportService } from '../../packages/application/src/editor-import';
import { PreviewAudio, readPreviewAudioPlan } from '../../packages/application/src/preview-audio';
import { PreviewAudioCache } from '../../packages/adapters/src/preview-audio-cache';
import { StudioRenderService } from '../../packages/application/src/studio-render';
import type {
  EditorProbe,
  EditorAssemblyPin,
  EditorOperation,
  TimelineDocumentV1,
  FilmDocumentV1,
} from '../../packages/contracts/src/studio-editor';

export const recoveryScratch = path.resolve('tmp/gate-p-recovery');
/** Instrumentation exists in the test bundle only. The editor and all audio work remain real. */
export async function recoveryEditorBuild() {
  const web = path.join(recoveryScratch, 'editor-web');
  const { build } = await import('vite');
  await build({
    root: path.resolve('apps/studio-web'),
    configFile: path.resolve('apps/studio-web/vite.config.ts'),
    logLevel: 'error',
    plugins: [
      {
        name: 'gate-p-observer',
        enforce: 'pre',
        transform(code, id) {
          if (id.replaceAll('\\', '/').endsWith('/src/main.tsx')) {
            return (
              `
const registry = globalThis.__gatePRegistry = { contexts: [], videos: new Set() };
const NativeAudioContext = globalThis.AudioContext;
globalThis.AudioContext = class extends NativeAudioContext {
  constructor(...args) { super(...args); registry.contexts.push(this); }
};
` + code
            );
          }
          if (id.replaceAll('\\', '/').endsWith('/SequencePreview.tsx')) {
            const marker = '  const total = items.reduce';
            const recorder = `
  const diagnostic = (kind, extra = {}) => {
    globalThis.__gateP ??= { engines: [], frames: [], violations: [], events: [] };
    const p = globalThis.__gateP;
    if (p.traceEvents === false) return;
    (p.events ??= []).push({ kind, time: performance.now(), intent: current.current.intent,
      mediaEpoch: current.current.epoch, audioEpoch: audioEpoch.current, pending: audioPending.current,
      state, activeNodes: engine.current?.metrics.activeNodes ?? 0, context: engine.current?.context.state ?? null, ...extra });
  };
`;
            if (!code.includes(marker)) throw Error('Sequence diagnostic marker missing');
            code = code.replace(marker, recorder + marker);
            code = code.replace(
              'videos.current[slot] = element;',
              'videos.current[slot] = element; if(element)globalThis.__gatePRegistry.videos.add(element);',
            );
            for (const [marker, replacement] of [
              ['const stopAudio = () => {', "const stopAudio = () => { diagnostic('stop-audio');"],
              ['const failAudio = () => {', "const failAudio = () => { diagnostic('fail-audio');"],
              [
                'const startAudio = async (seconds: number) => {',
                "const startAudio = async (seconds: number) => { diagnostic('start-audio', { seconds });",
              ],
              ['const pause = () => {', "const pause = () => { diagnostic('pause-command');"],
              ['const play = () => {', "const play = () => { diagnostic('play-command');"],
              ['const toggle = () => {', "const toggle = () => { diagnostic('toggle-command');"],
              [
                'const seek = (seconds: number) => {',
                "const seek = (seconds: number) => { diagnostic('seek-command', { seconds });",
              ],
              [
                'const refused = () => {',
                "const refused = (diagnosticError) => { diagnostic('media-refused', { originalMediaEpoch: epoch, errorName: diagnosticError?.name ?? null });",
              ],
              [
                'await owned.play(seconds);',
                "await owned.play(seconds); diagnostic('audio-play-resolved', { requestEpoch: epoch, ownedPlaying: owned.isPlaying(), ownedNodes: owned.metrics.activeNodes });",
              ],
              [
                'await PreviewAudioEngine.afterPendingClose();',
                "diagnostic('plan-fetched', { requestEpoch: epoch }); await PreviewAudioEngine.afterPendingClose(); diagnostic('close-barrier-passed', { requestEpoch: epoch });",
              ],
              ['onPause={() => {', "onPause={() => { diagnostic('video-pause-event', { slot });"],
              ['onPlay={() => {', "onPlay={() => { diagnostic('video-play-event', { slot });"],
            ]) {
              if (!code.includes(marker!)) throw Error('Sequence diagnostic action missing');
              code = code.replace(marker!, replacement!);
            }
            return code;
          }
          if (!id.replaceAll('\\', '/').endsWith('/preview-audio-graph.ts')) return;
          const connections =
            'this.master.connect(this.context.destination);\n    this.master.connect(this.analyser);';
          if (!code.includes(connections))
            throw Error('Audio delay control injection point missing');
          code = code.replace(
            connections,
            `
    const testOffset = globalThis.__gatePAudioOffsetSeconds ?? 0;
    if(testOffset) {
      const delay = this.context.createDelay(1); delay.delayTime.value = testOffset;
      this.master.connect(delay); delay.connect(this.context.destination); delay.connect(this.analyser);
    } else { ${connections} }
`,
          );
          const target = 'const testOffset = globalThis.__gatePAudioOffsetSeconds ?? 0;';
          if (!code.includes(target)) throw Error('Audio observer injection point missing');
          return code.replace(
            target,
            target +
              `
          globalThis.__gateP ??= { engines: [], frames: [], violations: [] };
          globalThis.__gateP.engines.push(this);
          globalThis.__gateP.renderWindow = buildPreviewAudioWindow;
          if (!globalThis.__gateP.monitor) {
            const p=globalThis.__gateP;
            p.checkMuted=()=>!!document.querySelector('[data-audio-mode="multitrack"]') && [...document.querySelectorAll('video')].some(v=>!v.muted);
            p.monitor=true;
            const frame=()=>{if(p.checkMuted())p.violations.push('unmuted-video');requestAnimationFrame(frame);};requestAnimationFrame(frame);
          }
        `,
          );
        },
      },
    ],
    build: { outDir: web, emptyOutDir: true },
  });
  return web;
}

export async function recoveryFixture(
  directory: string,
  web: string,
  fps = 30,
  sceneSeconds = 24,
  filmSeconds = sceneSeconds * 2,
  options: {
    distinctScenes?: boolean;
    audioSourceSeconds?: number;
    videoClipSeconds?: number;
    secondSceneSeconds?: number;
  } = {},
) {
  const f = await realFilmFixture(directory, fps, 2);
  try {
    const g = f.harness;
    const imports = new EditorImportService(
      f.h.store.editorImports(),
      new EditorImportFiles(
        path.join(f.h.dir, 'staging'),
        f.assets.managedAssetRoot(),
        (relative) => f.h.store.editorImports().referenced(relative),
      ),
      g.tooling,
      () => directory,
    );
    const service = new StudioRenderService(f.port, f.editor, g.tooling, () => directory, f.assets);
    const cache = new PreviewAudioCache(path.join(f.h.dir, 'preview-runtime'));
    const audio = new PreviewAudio(f.h.store, f.assets, g.tooling, () => directory, cache);
    let serial = 0;
    if (options.distinctScenes) {
      await f.h.app.studioScriptImport({
        mode: 'commit',
        contentId: f.h.content.id,
        strategy: 'append',
        expectedScriptRevision: f.h.store.getKocScript(f.h.content.scriptId)!.revision,
        acceptedCharacterIdsBySceneOrder: {},
        sourceText: JSON.stringify({
          schema_version: 'echoo-script-v1',
          content: { title: 'Commands', summary: '', media_type: 'video' },
          scenes: [{ order: 1, duration_sec: 24, visual_description: 'Recovery Scene 2' }],
        }),
      });
      const create = (input: Record<string, unknown>) =>
        f.h.store.editorCreate(
          { ...f.h.base, commandId: `recovery_scene2_${++serial}`, ...input } as never,
          'recovery_fixture',
        );
      create({
        kind: 'owner',
        id: 'recovery_scene2_owner',
        workspaceId: 'workspace',
        contentId: f.h.content.id,
        scope: 'scene',
        sceneOrder: 2,
        shotId: null,
      });
      create({
        kind: 'assembly',
        id: 'recovery_scene2_assembly',
        ownerId: 'recovery_scene2_owner',
        expectedOwnerRevision: 1,
        title: 'Recovery Scene 2',
      });
      create({
        kind: 'timeline',
        id: 'recovery_scene2_timeline',
        assemblyId: 'recovery_scene2_assembly',
        expectedAssemblyRevision: 1,
        document: { ...emptyEditorDocument(), output: f.documents[1]!.output },
      });
      f.edit('recovery_scene2_timeline', setupOperations(f.documents[1]!));
      const owner = f.h.store.editorRead({ kind: 'owner', id: 'recovery_scene2_owner' })!;
      const assembly = f.h.store.editorRead({ kind: 'assembly', id: 'recovery_scene2_assembly' })!;
      f.h.root({
        kind: 'setActiveAssembly',
        ownerId: owner.id,
        expectedOwnerRevision: owner.revision,
        assemblyId: assembly.id,
        expectedAssemblyRevision: assembly.revision,
      });
      f.pins[1] = {
        assemblyId: assembly.id,
        assemblyRevision: assembly.revision,
        timelineId: 'recovery_scene2_timeline',
        timelineRevision: f.h.store.editorRead({
          kind: 'timeline',
          id: 'recovery_scene2_timeline',
        })!.revision,
      };
    }
    const importFile = async (file: string, declaredMimeType: 'audio/wav' | 'video/mp4') => {
      const bytes = await readFile(file);
      return imports.importMedia(
        {
          principal: 'local_browser',
          projectId: f.h.project.projectId,
          contentId: f.h.content.id,
          commandId: `recovery_import_${++serial}`,
          originalBasename: path.basename(file),
          declaredMimeType,
        },
        (async function* () {
          yield bytes;
        })(),
      );
    };
    const sourceVideo = await g.ffmpeg(
      [
        '-f',
        'lavfi',
        '-i',
        `nullsrc=s=320x180:r=${fps}:d=24,format=gbrp,geq=r='16+30*mod(N,8)':g='16+30*mod(floor(N/8),8)':b=80,format=yuv420p`,
        '-f',
        'lavfi',
        '-i',
        "aevalsrc='0.025*sin(2*PI*440*t)+if(lt(mod(t,1),0.004),0.04,0)':s=48000:d=24",
        '-c:v',
        'libx264',
        '-preset',
        'ultrafast',
        '-crf',
        '18',
        '-g',
        String(fps),
        '-c:a',
        'aac',
        '-ar',
        '48000',
        '-ac',
        '2',
        '-shortest',
      ],
      'recovery-video.mp4',
    );
    const video = await importFile(sourceVideo, 'video/mp4');
    const probeFor = (sourceId: string) =>
      JSON.parse(
        String(
          f.h.db
            .prepare('SELECT document_json FROM studio_media_probes WHERE source_id=?')
            .get(sourceId)!.document_json,
        ),
      ) as EditorProbe;
    const segment = (sourceId: string, ownerId: string, id: string) => {
      const probe = probeFor(sourceId),
        stream = probe.streams.find((s) => s.kind === 'video') ?? probe.streams[0]!;
      const source = f.h.store.editorRead({ kind: 'source', id: sourceId })!;
      f.h.store.editorCreate(
        {
          ...f.h.base,
          commandId: `recovery_segment_${++serial}`,
          kind: 'segment',
          id,
          ownerId,
          sourceId,
          sha256: String(source.data.sha256),
          probeProfileDigest: probe.profileDigest,
          inPTS: '0',
          outPTS: stream.endPTS!,
          timebase: stream.timebase,
          streams: probe.streams.map((s) => s.index),
        },
        'recovery_fixture',
      );
      return { id, probe, stream };
    };
    const v = segment(video.sourceId, 'film_render_scene_owner', 'recovery_video_segment');
    const template = f.documents[0]!.clips[0]!;
    for (const [sceneIndex, pin] of f.pins.entries()) {
      const localSeconds =
        sceneIndex === 1 ? (options.secondSceneSeconds ?? sceneSeconds) : sceneSeconds;
      const doc = f.h.store.editorRead({ kind: 'timeline', id: pin.timelineId })!.data
        .document as TimelineDocumentV1;
      const operations: EditorOperation[] = [
        {
          kind: 'delete',
          clipIds: doc.clips.map((c) => c.id),
          linkedClipIds: doc.clips.map((c) => c.id),
        },
      ];
      const clipSeconds = options.videoClipSeconds ?? 1;
      for (let n = 0; n < Math.ceil(localSeconds / clipSeconds); n++)
        operations.push(
          insertOperation({
            ...template,
            id: `recovery_video_${n}`,
            segmentId: v.id,
            streams: v.probe.streams.map((s) => s.index),
            sourceInPTS: String(
              Math.round(
                (((n * clipSeconds) % 24) * v.stream.timebase.den) / v.stream.timebase.num,
              ),
            ),
            sourceOutPTS: String(
              Math.round(
                ((((n * clipSeconds) % 24) +
                  Math.min(clipSeconds, localSeconds - n * clipSeconds)) *
                  v.stream.timebase.den) /
                  v.stream.timebase.num,
              ),
            ),
            startFrame: String(n * clipSeconds * fps),
            durationFrames: String(Math.min(clipSeconds, localSeconds - n * clipSeconds) * fps),
            revision: 1,
          }),
        );
      for (let n = 0; n < operations.length; n += 16)
        f.edit(pin.timelineId, operations.slice(n, n + 16));
    }
    const pinFor = (timelineId: string): EditorAssemblyPin => {
      const head = f.h.store.editorRead({ kind: 'timeline', id: timelineId })!;
      const snapshot = head.data.snapshot as { assembly_id: string; assembly_revision: number };
      return {
        assemblyId: snapshot.assembly_id,
        assemblyRevision: snapshot.assembly_revision,
        timelineId,
        timelineRevision: head.revision,
      };
    };
    const filmDoc = () =>
      f.h.store.editorRead({ kind: 'timeline', id: f.film.timelineId })!.data
        .document as FilmDocumentV1;
    for (const [index, ref] of filmDoc().refs.entries())
      f.edit(f.film.timelineId, [
        {
          kind: options.distinctScenes && index === 1 ? 'replaceSceneRef' : 'updateSceneRefPin',
          refId: ref.refId,
          oldPin: ref.pin,
          newPin: pinFor(options.distinctScenes ? f.pins[index]!.timelineId : ref.pin.timelineId),
        },
      ]);
    for (let n = 2; n < Math.ceil(filmSeconds / sceneSeconds); n++)
      f.edit(f.film.timelineId, [
        {
          kind: 'insertSceneRef',
          refId: `recovery_ref_${n}`,
          pin: pinFor(f.pins[n % 2]!.timelineId),
          startFrame: String(
            (
              f.h.store.editorRead({ kind: 'film', id: f.film.timelineId })!.data.spans as Array<{
                endFrame: string;
              }>
            ).at(-1)!.endFrame,
          ),
        },
      ]);
    const tones: Array<{ file: string; frequency: number; sourceId: string }> = [];
    for (const frequency of [880, 1320, 1760]) {
      const file = await g.ffmpeg(
        [
          '-f',
          'lavfi',
          '-i',
          `aevalsrc='0.02*sin(2*PI*${frequency}*t)|0.02*sin(2*PI*${frequency}*t)':s=48000:d=${options.audioSourceSeconds ?? 24}`,
          '-c:a',
          (options.audioSourceSeconds ?? 24) > 24 ? 'pcm_s16le' : 'pcm_f32le',
          '-ac',
          '2',
        ],
        `recovery-${frequency}.wav`,
      );
      const imported = await importFile(file, 'audio/wav');
      tones.push({ file, frequency, sourceId: imported.sourceId });
    }
    const addTone = (
      timelineId: string,
      index: number,
      start = 0,
      length = Math.min(20, sceneSeconds),
      state: {
        muted?: boolean;
        enabled?: boolean;
        trackMuted?: boolean;
        trackEnabled?: boolean;
      } = {},
    ) => {
      const tone = tones[index]!,
        id = `recovery_audio_${++serial}`;
      const ownerId =
        timelineId === f.film.timelineId
          ? f.h.store.editorLibrary(f.h.content.id).filmOwner!.ownerId
          : String(
              f.h.store.editorRead({ kind: 'assembly', id: pinFor(timelineId).assemblyId })!.data
                .owner_id,
            );
      const s = segment(tone.sourceId, ownerId, id + '_segment');
      const role = (['music', 'dialogue', 'sfx'] as const)[index]!;
      const track = {
        ...f.documents[0]!.tracks[0]!,
        id: id + '_track',
        order: (
          f.h.store.editorRead({ kind: 'timeline', id: timelineId })!.data
            .document as TimelineDocumentV1
        ).tracks.length,
        kind: 'audio' as const,
        audioRole: role,
        muted: state.trackMuted ?? false,
        enabled: state.trackEnabled ?? true,
      };
      f.edit(timelineId, [
        { kind: 'addTrack', track },
        insertOperation({
          ...template,
          id,
          trackId: track.id,
          segmentId: s.id,
          streams: s.probe.streams.map((s) => s.index),
          lanes: ['audio'],
          sourceInPTS: '0',
          sourceOutPTS: String(
            Math.round((length * s.stream.timebase.den) / s.stream.timebase.num),
          ),
          startFrame: String(Math.round(start * fps)),
          durationFrames: String(Math.round(length * fps)),
          audioRole: role,
          muted: state.muted ?? false,
          enabled: state.enabled ?? true,
        }),
      ]);
      return id;
    };
    const refreshFilmPins = () => {
      for (const ref of filmDoc().refs)
        f.edit(f.film.timelineId, [
          {
            kind: 'updateSceneRefPin',
            refId: ref.refId,
            oldPin: ref.pin,
            newPin: pinFor(ref.pin.timelineId),
          },
        ]);
    };
    const planRequests: Array<{
      request: number;
      startedMs: number;
      completedMs?: number;
      fullHashesBefore: number;
      fullHashesAfter?: number;
      errorCode?: string;
    }> = [];
    const browser = await renderBrowserForFixture({ ...f, service }, web, true, imports, {
      status: async () => ({}),
      check: async () => ({}),
      sourceInfo: async () => ({}),
      previewAudioPlan: async (input) => {
        const row = {
          request: planRequests.length + 1,
          startedMs: performance.now(),
          fullHashesBefore: g.tooling.identityMetrics.fullHashCount,
        } as (typeof planRequests)[number];
        planRequests.push(row);
        try {
          return await readPreviewAudioPlan(input, service, f.editor, g.tooling, directory);
        } catch (error) {
          row.errorCode =
            error && typeof error === 'object' && 'code' in error
              ? String(error.code)
              : 'diagnostic_plan_error';
          throw error;
        } finally {
          row.completedMs = performance.now();
          row.fullHashesAfter = g.tooling.identityMetrics.fullHashCount;
        }
      },
      previewAudioChunk: (input, signal) => audio.chunk(input, signal),
    });
    return {
      ...f,
      service,
      imports,
      audio,
      cache,
      browser,
      tones,
      addTone,
      pinFor,
      refreshFilmPins,
      planRequests,
      close: async () => {
        await browser.server.close();
        await f.close();
      },
    };
  } catch (error) {
    await f.close();
    throw error;
  }
}
