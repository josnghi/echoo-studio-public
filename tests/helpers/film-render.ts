import { writeFile, stat, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import type {
  RenderProcessRequest,
  RenderOutputInspection,
  LocalRenderToolPort,
} from '../../packages/contracts/src/studio-render';
import type {
  EditorAssemblyPin,
  EditorOperation,
  TimelineDocumentV1,
} from '../../packages/contracts/src/studio-editor';
import { StudioRenderService } from '../../packages/application/src/studio-render';
import { StudioEditorService } from '../../packages/application/src/studio-editor';
import {
  LocalRenderSupervisor,
  type LocalRenderOptions,
} from '../../apps/control-plane/src/local-render';
import { FakeMediaTooling } from './media-tooling';
import { renderFixture, RenderManualScheduler } from './studio-render';
import { emptyEditorDocument } from './editor';
import { setupOperations } from './editor-commands';
import { materializeRenderFilePlan } from '../../packages/adapters/src/media-tooling';

/** Deliberately synthetic output and inspection, for repository/scheduler proofs only.
 * The separate gated Film render suite uses the real adapter, decoder and media bytes. */
export class FilmFakeRenderTools extends FakeMediaTooling implements LocalRenderToolPort {
  transitionVerifyCalls = 0;
  failTransitionPresets = new Set<string>();
  async verifyTransitionPreset(input: { ffmpegTransition: string }) {
    this.transitionVerifyCalls++;
    return {
      verified: !this.failTransitionPresets.has(input.ffmpegTransition),
      frames: 6,
      startLuma: 16,
      midLuma: 128,
      endLuma: 240,
    };
  }
  readonly renderRequests: RenderProcessRequest[] = [];
  readonly outputs = new Map<string, RenderOutputInspection>();
  readonly outputDigests = new Map<string, RenderOutputInspection>();
  readonly listFileSizes: Record<string, number>[] = [];
  beforeRender: ((request: RenderProcessRequest) => Promise<void>) | undefined;
  checkReadOnly(directory: string) {
    return this.check(directory);
  }
  async render(request: RenderProcessRequest) {
    this.renderRequests.push(request);
    await this.beforeRender?.(request);
    if (request.signal.aborted)
      return { kind: 'cancelled' as const, exitCode: null, diagnostic: '' };
    if (request.filePlan) {
      await materializeRenderFilePlan(request);
      const sizes: Record<string, number> = {};
      for (const name of [...request.filePlan.lists.map((list) => list.name), 'film-filters.txt'])
        sizes[name] = (await stat(path.join(request.cwd, name))).size;
      this.listFileSizes.push(sizes);
    }
    const graph =
      request.filePlan?.filterGraph ??
      request.arguments[request.arguments.indexOf('-filter_complex') + 1] ??
      '';
    const frames = Number(request.arguments[request.arguments.indexOf('-frames:v') + 1] ?? 0);
    const muxed = request.arguments.includes('aac'),
      audio = request.arguments.includes('pcm_f32le') || muxed;
    const ends = [...graph.matchAll(/end_sample=(\d+)/gu)],
      samples = audio ? Number(ends.at(-1)?.[1] ?? 0) : 0;
    const fps = request.audioProgressFps ?? { num: 30, den: 1 };
    const payload = Buffer.from(
        JSON.stringify({ graph, args: request.arguments, fixture: 'synthetic_film_render' }),
      ),
      header = Buffer.alloc(44);
    if (frames) {
      header.writeUInt32BE(24, 0);
      header.write('ftypisom', 4);
    } else {
      header.write('RIFF', 0);
      header.write('WAVE', 8);
    }
    await writeFile(request.output, Buffer.concat([header, payload]));
    const streams: RenderOutputInspection['streams'] = [];
    if (frames)
      streams.push({
        kind: 'video',
        codec: 'h264',
        width: 1080,
        height: 1920,
        pixelFormat: 'yuv420p',
        fps: '30/1',
        frames: String(frames),
        sampleRate: null,
        channels: null,
        startTime: 0,
        durationSamples: null,
      });
    if (audio)
      streams.push({
        kind: 'audio',
        codec: muxed ? 'aac' : 'pcm_f32le',
        width: null,
        height: null,
        pixelFormat: null,
        fps: null,
        frames: null,
        sampleRate: 48000,
        channels: 2,
        startTime: 0,
        durationSamples: samples,
      });
    this.outputs.set(request.output, {
      streams,
      decodedSamples: samples,
      firstAudioTime: audio ? 0 : null,
    });
    this.outputDigests.set(
      createHash('sha256')
        .update(Buffer.concat([header, payload]))
        .digest('hex'),
      this.outputs.get(request.output)!,
    );
    request.progress(frames || Math.floor((samples * fps.num) / (48000 * fps.den)));
    return {
      kind: 'exited' as const,
      exitCode: 0,
      diagnostic: '',
      ...(request.filePlan && request.loudnessAnalysis
        ? { audioReceipt: { tracks: [], finalLoudness: { integratedLufs: -14, truePeakDbtp: -3 } } }
        : {}),
    };
  }
  async inspectRender(_directory: string, file: string) {
    const value =
      this.outputs.get(file) ??
      this.outputDigests.get(
        createHash('sha256')
          .update(await readFile(file))
          .digest('hex'),
      );
    if (!value) throw Error('Synthetic inspection missing');
    return structuredClone(value);
  }
}
export async function filmRenderFixture() {
  const base = await renderFixture(),
    { h, clock, assets, port } = base,
    tools = new FilmFakeRenderTools();
  const editor = new StudioEditorService(h.store),
    service = new StudioRenderService(port, editor, tools, () => 'D:\\configured-tools', assets);
  const scheduler = new RenderManualScheduler(),
    workRoot = path.join(h.dir, 'runtime', 'film-work');
  const supervisor = (options: LocalRenderOptions = {}) =>
    new LocalRenderSupervisor(port, service, tools, assets, workRoot, {
      clock,
      scheduler,
      ...options,
    });
  let sequence = 0;
  const create = (input: Record<string, unknown>) =>
    h.store.editorCreate(
      { ...h.base, ...input, commandId: `film_render_create_${++sequence}` } as never,
      'film_fixture',
    );
  const edit = (timelineId: string, operations: EditorOperation[]) => {
    const head = h.store.editorRead({ kind: 'timeline', id: timelineId })!;
    return h.store.editorCommand(
      {
        schemaVersion: 1,
        actorKind: 'fixture',
        commandId: `film_render_edit_${++sequence}`,
        timelineId,
        expectedTimelineRevision: head.revision,
        expectedHistoryCursorId: head.data.history_cursor_id as string | null,
        operations,
      },
      'film_fixture',
    );
  };
  const doc = h.head().data.document as TimelineDocumentV1;
  create({
    kind: 'owner',
    id: 'film_render_scene_owner',
    workspaceId: 'workspace',
    contentId: h.content.id,
    scope: 'scene',
    sceneOrder: 1,
    shotId: null,
  });
  create({
    kind: 'assembly',
    id: 'film_render_scene_assembly',
    ownerId: 'film_render_scene_owner',
    expectedOwnerRevision: 1,
    title: 'Scene for Film',
  });
  create({
    kind: 'timeline',
    id: 'film_render_scene_timeline',
    assemblyId: 'film_render_scene_assembly',
    expectedAssemblyRevision: 1,
    document: emptyEditorDocument(),
  });
  edit('film_render_scene_timeline', setupOperations(doc));
  h.root({
    kind: 'setActiveAssembly',
    ownerId: 'film_render_scene_owner',
    expectedOwnerRevision: 1,
    assemblyId: 'film_render_scene_assembly',
    expectedAssemblyRevision: 1,
  });
  const createFilm = (title = 'Film') =>
    h.store.editorRootCommand(
      {
        schemaVersion: 1,
        actorKind: 'fixture',
        commandId: `film_render_root_${++sequence}`,
        kind: 'createFilmFromScenes',
        workspaceId: 'workspace',
        contentId: h.content.id,
        title,
        output: doc.output,
      },
      'film_fixture',
    ).filmAssembly!;
  const film = createFilm();
  const pin = (assembly = film): EditorAssemblyPin => {
    const head = h.store.editorRead({ kind: 'timeline', id: assembly.timelineId })!;
    return {
      assemblyId: assembly.assemblyId,
      assemblyRevision: Number((head.data.snapshot as Record<string, unknown>).assembly_revision),
      timelineId: assembly.timelineId,
      timelineRevision: head.revision,
    };
  };
  const request = (assembly = film) => ({
    pin: pin(assembly),
    presetId: 'auto' as const,
    presetVersion: 1 as const,
    outputRole: 'muxed' as const,
  });
  const submit = async (assembly = film) =>
    service.submit({ specDigest: (await service.prepare(request(assembly))).specDigest });
  return {
    ...base,
    tools,
    editor,
    service,
    supervisor,
    scheduler,
    workRoot,
    film,
    pin,
    request,
    submit,
    createFilm,
    edit,
  };
}
