import { copyFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import { FakeMediaTooling } from './media-tooling';
import type {
  LocalRenderToolPort,
  RenderProcessRequest,
  RenderOutputInspection,
} from '../../packages/contracts/src/studio-render';
import { filmRenderFixture } from './film-render';
import { renderBrowserForFixture } from './render-browser';
import { StudioRenderService } from '../../packages/application/src/studio-render';
import { LocalRenderSupervisor } from '../../apps/control-plane/src/local-render';
import { materializeRenderFilePlan } from '../../packages/adapters/src/media-tooling';
class RecordedFilmTools extends FakeMediaTooling implements LocalRenderToolPort {
  readonly requests: RenderProcessRequest[] = [];
  readonly inspections = new Map<string, RenderOutputInspection>();
  onRender: ((request: RenderProcessRequest) => Promise<void>) | undefined;
  checkReadOnly(directory: string) {
    return this.check(directory);
  }
  async render(request: RenderProcessRequest) {
    await this.verify(request.directory);
    this.requests.push(request);
    request.progress(0);
    await this.onRender?.(request);
    if (request.signal.aborted)
      return { kind: 'cancelled' as const, exitCode: null, diagnostic: '' };
    await materializeRenderFilePlan(request);
    const video = request.arguments.includes('-frames:v'),
      muxed = request.arguments.includes('aac'),
      name = muxed ? 'render-output' : video ? 'film-video-only' : 'film-audio-bed',
      extension = video ? 'mp4' : 'wav';
    await copyFile(
      path.resolve('tests/fixtures/m07-footage', name + '.' + extension),
      request.output,
    );
    this.inspections.set(
      request.output,
      JSON.parse(
        await readFile(
          path.resolve('tests/fixtures/m07-footage', name + '.inspection.json'),
          'utf8',
        ),
      ) as RenderOutputInspection,
    );
    request.progress(60);
    return {
      kind: request.signal.aborted ? ('cancelled' as const) : ('exited' as const),
      exitCode: 0,
      diagnostic: '',
      ...(request.loudnessAnalysis
        ? { audioReceipt: { tracks: [], finalLoudness: { integratedLufs: -14, truePeakDbtp: -3 } } }
        : {}),
    };
  }
  async inspectRender(_directory: string, file: string) {
    const result = this.inspections.get(file);
    if (!result) throw Error('Recorded Film inspection unavailable');
    return structuredClone(result);
  }
}
export async function filmRenderBrowserFixture(webRoot: string) {
  const f = await filmRenderFixture(),
    tools = new RecordedFilmTools(),
    service = new StudioRenderService(
      f.port,
      f.editor,
      tools,
      () => 'D:/configured-tools',
      f.assets,
      (projectId) => f.h.store.getStudioProjectStorage(projectId)?.mediaOutputFolder ?? null,
    );
  const assembly = f.h.store.editorRead({ kind: 'assembly', id: f.film.assemblyId })!,
    owner = f.h.store.editorRead({ kind: 'owner', id: String(assembly.data.owner_id) })!;
  const copied = f.h.root({
    kind: 'duplicateAssembly',
    ownerId: owner.id,
    expectedOwnerRevision: owner.revision,
    title: 'Film selected copy',
    source: {
      assemblyId: f.film.assemblyId,
      timelineId: f.film.timelineId,
      timelineRevision: f.pin().timelineRevision,
    },
  }).shotAssembly!;
  f.edit(copied.timelineId, [
    {
      kind: 'addMarker',
      marker: {
        id: 'copy_note',
        revision: 1,
        archived: false,
        frame: '0',
        endFrame: null,
        label: 'Selected version',
        category: 'review',
      },
    },
  ]);
  const currentOwner = f.h.store.editorRead({ kind: 'owner', id: owner.id })!;
  f.h.root({
    kind: 'setActiveAssembly',
    ownerId: owner.id,
    expectedOwnerRevision: currentOwner.revision,
    assemblyId: f.film.assemblyId,
    expectedAssemblyRevision: f.pin().assemblyRevision,
  });
  const base = {
    ...f,
    tools,
    service,
    selected: copied,
    supervisor: () =>
      new LocalRenderSupervisor(f.port, service, tools, f.assets, f.workRoot, {
        clock: f.clock,
        scheduler: f.scheduler,
      }),
  };
  return renderBrowserForFixture(base, webRoot, true);
}
