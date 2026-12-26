import { readFile, copyFile, mkdir, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import type {
  LocalRenderToolPort,
  RenderProcessRequest,
  RenderProcessResult,
  RenderOutputInspection,
} from '../../packages/contracts/src/studio-render';
import { StudioRenderError } from '../../packages/contracts/src/studio-render';
import { FakeMediaTooling } from './media-tooling';
import { commandFixture, coreDocument, setupOperations, editorNow } from './editor-commands';
import { editorFixtureProbe } from './editor';
import { ManagedAssetStore } from '../../packages/asset-store/src/index';
import { StudioEditorService } from '../../packages/application/src/studio-editor';
import {
  parseFfprobeDocument,
  MEDIA_PROBE_PROFILE_DIGEST,
} from '../../packages/domain/src/media-probe';
import { fakeToolIdentity } from './media-tooling';
import { StudioRenderService } from '../../packages/application/src/studio-render';
import {
  LocalRenderSupervisor,
  type LocalRenderScheduler,
  type LocalRenderOptions,
} from '../../apps/control-plane/src/local-render';
import type { FakeClock } from './runtime';

export const recordedRender = path.resolve('tests/fixtures/m07-footage/render-output.mp4');
const recordedInspection = JSON.parse(
  readFileSync(path.resolve('tests/fixtures/m07-footage/render-output.inspection.json'), 'utf8'),
) as RenderOutputInspection;
const recorded24 = path.resolve('tests/fixtures/m07-footage/render-output-24.mp4');
const recordedInspection24 = JSON.parse(
  readFileSync(path.resolve('tests/fixtures/m07-footage/render-output-24.inspection.json'), 'utf8'),
) as RenderOutputInspection;
export class FakeRenderTools extends FakeMediaTooling implements LocalRenderToolPort {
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
  private output24 = false;
  checkReadOnly(directory: string) {
    return this.check(directory);
  }
  renderCalls = 0;
  inspectCalls = 0;
  truncated = false;
  onRender: ((request: RenderProcessRequest) => Promise<void>) | undefined;
  onInspect: ((signal?: AbortSignal) => Promise<void>) | undefined;
  async render(request: RenderProcessRequest): Promise<RenderProcessResult> {
    await this.verify(request.directory);
    this.renderCalls++;
    const count = request.arguments[request.arguments.indexOf('-frames:v') + 1];
    this.output24 = count === '48' && request.arguments.join(' ').includes('r=24/1');
    if ((!this.output24 && count !== '60') || !request.arguments.includes('aac'))
      throw new StudioRenderError('render_fixture_window_unavailable');
    request.progress(0);
    await this.onRender?.(request);
    if (request.signal.aborted) return { kind: 'cancelled', exitCode: null, diagnostic: '' };
    if (this.truncated)
      await writeFile(request.output, (await readFile(recordedRender)).subarray(0, 128));
    else await copyFile(this.output24 ? recorded24 : recordedRender, request.output);
    request.progress(this.output24 ? 48 : 60);
    return { kind: 'exited', exitCode: 0, diagnostic: '' };
  }
  async inspectRender(_directory: string, _file: string, signal?: AbortSignal) {
    this.inspectCalls++;
    await this.onInspect?.(signal);
    if (signal?.aborted) throw new StudioRenderError('render_cancelled');
    const result = structuredClone(this.output24 ? recordedInspection24 : recordedInspection);
    if (this.truncated) result.streams[0]!.frames = '0';
    return result;
  }
}
export class RenderManualScheduler implements LocalRenderScheduler {
  private entries = new Set<{ delay: number; callback: () => void }>();
  schedule(delay: number, callback: () => void) {
    const e = { delay, callback };
    this.entries.add(e);
    return () => this.entries.delete(e);
  }
  fire(delay: number) {
    const entries = [...this.entries].filter((e) => e.delay === delay);
    for (const e of entries) {
      this.entries.delete(e);
      e.callback();
    }
  }
  get size() {
    return this.entries.size;
  }
}
export function renderBarrier() {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}
export async function renderFixture(options: { fps?: 24 | 25 } = {}) {
  const h = await commandFixture();
  const clock = (h.store as unknown as { clock: FakeClock }).clock;
  const assets = new ManagedAssetStore(path.join(h.dir, 'assets'));
  await assets.initialize();
  const basename = options.fps ? `delivery-${options.fps}` : 'frame-zero';
  const bytes = await readFile(path.resolve(`tests/fixtures/m07-footage/${basename}.mp4`));
  const sha = createHash('sha256').update(bytes).digest('hex');
  await mkdir(path.join(h.dir, 'assets', 'fixtures'), { recursive: true });
  await writeFile(path.join(h.dir, 'assets', 'fixtures', sha), bytes);
  const base = {
    schemaVersion: 1 as const,
    expectedRevision: 0 as const,
    actorKind: 'fixture' as const,
  };
  const parsed = options.fps
    ? parseFfprobeDocument(
        JSON.parse(
          await readFile(path.resolve(`tests/fixtures/m07-footage/${basename}.json`), 'utf8'),
        ) as unknown,
        { profileDigest: MEDIA_PROBE_PROFILE_DIGEST, toolDigest: fakeToolIdentity.toolDigest },
      )
    : null;
  if (parsed && parsed.status !== 'supported') throw new Error(parsed.reason);
  const probe = parsed?.probe ?? editorFixtureProbe();
  // The explicit fixture import gate requires its synthetic-fixture provenance.
  probe.evidence = 'trusted_fixture';
  for (const stream of probe.streams)
    if (stream.durationEvidence === 'probe_verified') stream.durationEvidence = 'fixture_verified';
  if (!options.fps) {
    probe.streams[0]!.originPTS = '0';
    probe.streams[0]!.endPTS = '60';
    probe.streams[0]!.framePTS = Array.from({ length: 60 }, (_, i) => String(i));
    probe.streams[0]!.keyframePTS = ['0'];
    probe.containerDuration = '2000000';
  }
  const video = probe.streams.find((s) => s.kind === 'video')!;
  h.store.editorImportFixture(
    {
      ...base,
      commandId: 'render_input',
      id: 'render_source',
      kind: 'importFixture',
      workspaceId: 'workspace',
      contentId: h.content.id,
      importedAssetId: 'render_input',
      sha256: sha,
      mediaKind: 'video',
      mimeType: 'video/mp4',
      sizeBytes: bytes.length,
      originalBasename: `${basename}.mp4`,
      provenance: { origin: 'synthetic_fixture', fixtureId: 'frame-zero' },
      probe,
    },
    'render_fixture',
  );
  h.store.editorCreate(
    {
      ...base,
      commandId: 'render_segment',
      id: 'render_segment',
      kind: 'segment',
      ownerId: 'owner',
      sourceId: 'render_source',
      probeProfileDigest: probe.profileDigest,
      sha256: sha,
      inPTS: '0',
      outPTS: video.endPTS!,
      timebase: video.timebase,
      streams: probe.streams.map((s) => s.index),
    },
    'render_fixture',
  );
  const d = coreDocument(1);
  d.clips[0]!.segmentId = 'render_segment';
  d.clips[0]!.durationFrames = String(2 * (options.fps ?? 30));
  d.clips[0]!.sourceOutPTS = video.endPTS!;
  if (options.fps) {
    d.output.fps = { num: options.fps, den: 1 };
    d.clips[0]!.streams = probe.streams.map((s) => s.index);
    d.clips[0]!.lanes = ['video', 'audio'];
    h.command([
      {
        kind: 'setOutputProfile',
        output: { ...d.output, fitPolicy: 'contain' },
        conversionPlan: [],
      },
    ]);
  }
  h.command(setupOperations(d));
  const tools = new FakeRenderTools(),
    port = h.store.renderRepository();
  const service = new StudioRenderService(
    port,
    new StudioEditorService(h.store),
    tools,
    () => 'D:\\configured-tools',
    assets,
    (projectId) => h.store.getStudioProjectStorage(projectId)?.mediaOutputFolder ?? null,
  );
  const scheduler = new RenderManualScheduler();
  const supervisor = (options: LocalRenderOptions = {}) =>
    new LocalRenderSupervisor(
      port,
      service,
      tools,
      assets,
      path.join(h.dir, 'runtime', 'render-work'),
      { clock, scheduler, ...options },
    );
  const request = () => {
    const head = h.head(),
      pin = head.data.snapshot as Record<string, unknown>;
    return {
      pin: {
        assemblyId: 'assembly',
        assemblyRevision: Number(pin.assembly_revision),
        timelineId: 'timeline',
        timelineRevision: head.revision,
      },
      presetId: 'tiktok_vertical_9x16' as const,
      presetVersion: 1 as const,
      outputRole: 'muxed' as const,
    };
  };
  const submit = async () =>
    service.submit({ specDigest: (await service.prepare(request())).specDigest });
  return {
    h,
    clock,
    assets,
    port,
    service,
    tools,
    scheduler,
    supervisor,
    request,
    submit,
    sha,
    editorNow,
  };
}
