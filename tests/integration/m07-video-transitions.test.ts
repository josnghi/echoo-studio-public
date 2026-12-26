import {
  FfmpegToolchain,
  createSpawnRunner,
  nodeMediaToolingFiles,
} from '../../packages/adapters/src/media-tooling';
import type { EditorProbe } from '../../packages/contracts/src/studio-editor';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { renderFixture } from '../helpers/studio-render';
import { insertOperation } from '../helpers/editor-commands';
import { videoTransition, chainedDocument, transitionSpec } from '../helpers/video-transitions';
import { compileLocalRender } from '../../packages/domain/src/local-render-compiler';
import { inputMap } from '../helpers/local-render';
import {
  resolveVideoTransitionPreset,
  VIDEO_TRANSITION_PRESETS,
} from '../../packages/domain/src/editor-video-transitions';
import { simulateEditorCommands } from '../../packages/domain/src/editor-commands';
import { RenderG1 } from '../helpers/render-g1';
import { fakeToolIdentity } from '../helpers/media-tooling';
import { StudioRenderService } from '../../packages/application/src/studio-render';
import { StudioEditorService } from '../../packages/application/src/studio-editor';
import { filmRenderFixture } from '../helpers/film-render';
import { isFilmRenderSpec } from '../../packages/contracts/src/editor-render';

async function fixture() {
  const f = await renderFixture();
  const c = (f.h.head().data.document as ReturnType<typeof chainedDocument>).clips[0]!;
  f.h.command([
    { kind: 'delete', clipIds: [c.id], linkedClipIds: [c.id] },
    insertOperation({ ...c, durationFrames: '20', sourceInPTS: '5', sourceOutPTS: '25' }),
    insertOperation({
      ...c,
      id: 'second',
      durationFrames: '20',
      startFrame: '20',
      sourceInPTS: '30',
      sourceOutPTS: '50',
    }),
  ]);
  return f;
}
const rows = (f: Awaited<ReturnType<typeof fixture>>) =>
  f.h.db.prepare('SELECT * FROM studio_transition_verifications').all();

describe('Gate T durable transition commands and verification cache', () => {
  it('persists Scene video transitions and compiles their exact pinned revision into Film parts', async () => {
    const f = await filmRenderFixture();
    try {
      const id = 'film_render_scene_timeline',
        doc = f.h.store.editorRead({ kind: 'timeline', id })!.data.document as ReturnType<
          typeof chainedDocument
        >,
        c = doc.clips[0]!;
      f.edit(id, [
        { kind: 'delete', clipIds: [c.id], linkedClipIds: [c.id] },
        insertOperation({ ...c, sourceInPTS: '5', sourceOutPTS: '25', durationFrames: '20' }),
        insertOperation({
          ...c,
          id: 'scene_next',
          sourceInPTS: '30',
          sourceOutPTS: '50',
          durationFrames: '20',
          startFrame: '20',
        }),
      ]);
      for (const presetId of VIDEO_TRANSITION_PRESETS.map((p) => p.presetId)) {
        const tr = videoTransition(
          c.id,
          'scene_next',
          '5',
          presetId,
          ['wipe', 'slide'].includes(presetId) ? 'up' : null,
        );
        f.edit(id, [{ kind: 'setTransition', transition: tr }]);
        const film = f.createFilm('Transition ' + presetId);
        const preflight = await f.service.preflight({ pin: f.pin(film) });
        expect(preflight.ready, JSON.stringify(preflight.blockers)).toBe(true);
        const prepared = await f.service.prepare(f.request(film)),
          spec = f.port.getRenderSpec(prepared.specDigest)!;
        expect(isFilmRenderSpec(spec)).toBe(true);
        if (!isFilmRenderSpec(spec)) throw Error('expected Film');
        const part = f.port.getRenderSpec(
          spec.parts.find((p) => p.role === 'video_only')?.digest ?? spec.parts[0]!.digest,
        );
        expect(part?.transitions).toEqual(
          expect.arrayContaining([expect.objectContaining({ presetId })]),
        );
        expect(
          compileLocalRender(part!, { [part!.sources[0]!.assetId]: 0 }).graph.nodes.some(
            (n) => n.filter === 'xfade',
          ),
        ).toBe(true);
        f.edit(id, [{ kind: 'removeTransition', transitionId: tr.id }]);
        expect((await f.service.preflight({ pin: f.pin(film) })).ready).toBe(true);
      }
    } finally {
      f.h.close();
    }
  });
  it('keeps both transition kinds on the identical AV endpoints through video upsert/removal', async () => {
    const f = await renderFixture({ fps: 24 });
    try {
      const c = (f.h.head().data.document as ReturnType<typeof chainedDocument>).clips[0]!;
      const probe = (
        f.h.store.editorRead({ kind: 'source', id: 'render_source' })!.data.probes as EditorProbe[]
      )[0]!;
      const tb = probe.streams.find((s) => s.kind === 'video')!.timebase;
      const ticks = (frames: number) => String((frames * tb.den) / (24 * tb.num));
      f.h.command([
        { kind: 'delete', clipIds: [c.id], linkedClipIds: [c.id] },
        insertOperation({
          ...c,
          sourceInPTS: ticks(2),
          sourceOutPTS: ticks(18),
          durationFrames: '16',
        }),
        insertOperation({
          ...c,
          id: 'av_next',
          sourceInPTS: ticks(24),
          sourceOutPTS: ticks(40),
          durationFrames: '16',
          startFrame: '16',
        }),
      ]);
      const audio = {
        id: 'audio',
        kind: 'audio_crossfade' as const,
        fromClipId: c.id,
        toClipId: 'av_next',
        durationSamples: '4800',
        fromHandleSamples: '4800',
        toHandleSamples: '4800',
        curve: 'equal_power' as const,
      };
      f.h.command([{ kind: 'setTransition', transition: audio }]);
      for (const presetId of VIDEO_TRANSITION_PRESETS.map((p) => p.presetId)) {
        const video = videoTransition(
          c.id,
          'av_next',
          '5',
          presetId,
          ['wipe', 'slide'].includes(presetId) ? 'right' : null,
        );
        f.h.command([{ kind: 'setTransition', transition: video }]);
        expect(
          (f.h.head().data.document as ReturnType<typeof chainedDocument>).transitions,
        ).toEqual([audio, video]);
        expect(() =>
          f.h.command([{ kind: 'setTransition', transition: { ...video, id: audio.id } }]),
        ).toThrowError(expect.objectContaining({ code: 'EDITOR_FEATURE_UNSUPPORTED' }));
      }
      f.h.command([
        { kind: 'removeTransition', transitionId: videoTransition(c.id, 'av_next').id },
      ]);
      expect((f.h.head().data.document as ReturnType<typeof chainedDocument>).transitions).toEqual([
        audio,
      ]);
    } finally {
      f.h.close();
    }
  });
  it.each(VIDEO_TRANSITION_PRESETS.map((p) => p.presetId))(
    'persists, updates and removes %s without asset creation',
    async (presetId) => {
      const f = await fixture();
      try {
        const tr = videoTransition(
          'clip_0',
          'second',
          '5',
          presetId,
          ['wipe', 'slide'].includes(presetId) ? 'left' : null,
        );
        f.h.command([{ kind: 'setTransition', transition: tr }]);
        expect(
          (f.h.head().data.document as ReturnType<typeof chainedDocument>).transitions,
        ).toEqual([tr]);
        f.h.command([
          {
            kind: 'setTransition',
            transition: { ...tr, durationFrames: '7', fromHandleFrames: '7', toHandleFrames: '7' },
          },
        ]);
        expect(
          (f.h.head().data.document as ReturnType<typeof chainedDocument>).transitions[0],
        ).toMatchObject({ durationFrames: '7' });
        f.h.command([{ kind: 'removeTransition', transitionId: tr.id }]);
        expect(
          (f.h.head().data.document as ReturnType<typeof chainedDocument>).transitions,
        ).toEqual([]);
        expect(f.h.db.prepare('SELECT COUNT(*) n FROM studio_derived_assets').get()).toEqual({
          n: 0,
        });
        expect(rows(f)).toEqual([]);
      } finally {
        f.h.close();
      }
    },
  );
  it('rejects source pre/post handles and overlapping middle windows beside valid controls', async () => {
    const f = await fixture();
    try {
      const tr = videoTransition('clip_0', 'second', '5');
      f.h.command([{ kind: 'setTransition', transition: tr }]);
      f.h.command([{ kind: 'removeTransition', transitionId: tr.id }]);
      const clips = (f.h.head().data.document as ReturnType<typeof chainedDocument>).clips;
      const reset = (leftIn: string, rightIn: string) =>
        f.h.command([
          {
            kind: 'delete',
            clipIds: clips.map((c) => c.id),
            linkedClipIds: clips.map((c) => c.id),
          },
          ...clips.map((c) =>
            insertOperation({
              ...c,
              sourceInPTS: c.id === 'clip_0' ? leftIn : rightIn,
              sourceOutPTS: String(BigInt(c.id === 'clip_0' ? leftIn : rightIn) + 20n),
            }),
          ),
        ]);
      reset('5', '0');
      expect(() => f.h.command([{ kind: 'setTransition', transition: tr }])).toThrowError(
        expect.objectContaining({ code: 'EDITOR_HANDLE_TOO_SHORT' }),
      );
      reset('40', '30');
      expect(() => f.h.command([{ kind: 'setTransition', transition: tr }])).toThrowError(
        expect.objectContaining({ code: 'EDITOR_HANDLE_TOO_SHORT' }),
      );
      const d = chainedDocument();
      d.transitions = [videoTransition('v0', 'v1', '12')];
      d.clips[1]!.durationFrames = '6';
      d.clips[1]!.sourceOutPTS = '26';
      d.clips[2]!.startFrame = '18';
      d.clips[3]!.startFrame = '30';
      // A valid six-frame middle clip admits two non-overlapping three-frame halves.
      d.transitions = [videoTransition('v0', 'v1', '6')];
      const simulate = (n: string) =>
        simulateEditorCommands(
          d,
          [{ kind: 'setTransition', transition: videoTransition('v1', 'v2', n) }],
          () => ({ num: 1, den: 30 }),
          (id) => id,
        );
      expect(() => simulate('6')).not.toThrow();
      // A synthetic historical incoming window with R=4 must refuse a new L=3 on v1.
      d.transitions[0] = videoTransition('v0', 'v1', '7');
      expect(() => simulate('6')).toThrowError(
        expect.objectContaining({ code: 'EDITOR_HANDLE_TOO_SHORT' }),
      );
    } finally {
      f.h.close();
    }
  });
  it('caches actual probe results by compiler/configuration/toolchain and fails closed', async () => {
    const f = await fixture();
    try {
      const tr = videoTransition('clip_0', 'second');
      f.h.command([{ kind: 'setTransition', transition: tr }]);
      expect(rows(f)).toEqual([]);
      expect((await f.service.preflight({ pin: f.request().pin })).ready).toBe(true);
      expect(f.tools.transitionVerifyCalls).toBe(1);
      const first = rows(f)[0]!;
      expect(JSON.parse(String(first.result_json))).toMatchObject({
        verified: true,
        frames: 6,
        startLuma: 16,
        midLuma: 128,
        endLuma: 240,
      });
      for (const key of ['compiler_digest', 'configuration_digest', 'toolchain_digest'])
        expect(first[key]).toMatch(/^[0-9a-f]{64}$/u);
      await f.service.prepare(f.request());
      expect(f.tools.transitionVerifyCalls).toBe(1);
      f.h.db
        .prepare("UPDATE studio_transition_verifications SET id=id || '_old', compiler_digest=?")
        .run('f'.repeat(64));
      expect((await f.service.preflight({ pin: f.request().pin })).ready).toBe(true);
      expect(f.tools.transitionVerifyCalls).toBe(2);
      f.tools.readinessFor = () => ({
        state: 'ready',
        reason: null,
        diagnostic: null,
        checkedAt: null,
        identity: {
          ...fakeToolIdentity,
          ffmpeg: { ...fakeToolIdentity.ffmpeg, sha256: '7'.repeat(64) },
        },
      });
      await f.tools.check('D:\\configured-tools');
      expect((await f.service.preflight({ pin: f.request().pin })).ready).toBe(true);
      expect(f.tools.transitionVerifyCalls).toBe(3);
      f.tools.readinessFor = () => ({
        state: 'ready',
        reason: null,
        diagnostic: null,
        checkedAt: null,
        identity: { ...fakeToolIdentity, buildConfiguration: 'different_configuration' },
      });
      await f.tools.check('D:\\configured-tools');
      f.tools.failTransitionPresets.add('fade');
      const failed = await f.service.preflight({ pin: f.request().pin });
      expect(f.tools.transitionVerifyCalls).toBe(4);
      expect(failed).toMatchObject({
        ready: false,
        blockers: expect.arrayContaining([
          { code: 'EDITOR_FEATURE_UNSUPPORTED', severity: 'error', ids: [tr.id] },
        ]),
      });
      await expect(f.service.prepare(f.request())).rejects.toMatchObject({
        code: 'EDITOR_FEATURE_UNSUPPORTED',
      });
      expect(f.tools.transitionVerifyCalls).toBe(4);
      expect(rows(f)).toHaveLength(4);
      expect((JSON.parse(String(rows(f)[3]!.result_json)) as { verified?: boolean }).verified).toBe(
        false,
      );
      // A missing adapter capability or persistence cache cannot authorize fresh verification.
      f.h.db.prepare('DELETE FROM studio_transition_verifications').run();
      const tools = Object.create(f.tools) as typeof f.tools;
      Object.defineProperty(tools, 'verifyTransitionPreset', { value: undefined });
      const service = new StudioRenderService(
        f.port,
        new StudioEditorService(f.h.store),
        tools,
        () => 'D:\\configured-tools',
        f.assets,
      );
      expect((await service.preflight({ pin: f.request().pin })).blockers).toContainEqual({
        code: 'EDITOR_FEATURE_UNSUPPORTED',
        severity: 'error',
        ids: [tr.id],
      });
      expect(rows(f)).toEqual([]);
    } finally {
      f.h.close();
    }
  });
});

const directory = process.env.ECHOO_FFMPEG_DIR;
describe.skipIf(!directory)('Gate T bounded real FFmpeg evidence', () => {
  it('refuses a hard-cut frame capture even when its window-average luma appears blended', async () => {
    const h = await RenderG1.create(directory!);
    try {
      let injectHardCut = true;
      const runner = createSpawnRunner();
      const tools = new FfmpegToolchain({
        files: nodeMediaToolingFiles(path.join(h.work, 'fault-injection')),
        now: () => new Date(),
        runner: async (request) => {
          const result = await runner(request);
          if (injectHardCut && request.args.includes('rawvideo') && result.kind === 'exited') {
            const stdout = Buffer.alloc(6 * 4096);
            [16, 16, 16, 240, 240, 240].forEach((luma, i) =>
              stdout.fill(luma, i * 4096, (i + 1) * 4096),
            );
            return { ...result, stdout };
          }
          return result;
        },
      });
      expect((await tools.check(directory!)).state).toBe('ready');
      const cut = await tools.verifyTransitionPreset({
        directory: directory!,
        ffmpegTransition: 'fade',
      });
      expect(cut).toMatchObject({
        verified: false,
        frames: 6,
        startLuma: 16,
        midLuma: 128,
        endLuma: 240,
      });
      injectHardCut = false;
      expect(
        (await tools.verifyTransitionPreset({ directory: directory!, ffmpegTransition: 'fade' }))
          .verified,
      ).toBe(true);
    } finally {
      await h.cleanup();
    }
  }, 120000);

  it('executes every core preset/variant; preflight persists and reuses real luma evidence', async () => {
    const h = await RenderG1.create(directory!),
      f = await fixture();
    try {
      const evidence = [];
      for (const p of VIDEO_TRANSITION_PRESETS)
        for (const direction of ['wipe', 'slide'].includes(p.presetId)
          ? (['left', 'right', 'up', 'down'] as const)
          : [null]) {
          const preset = resolveVideoTransitionPreset(p.presetId, 1, {
            direction,
            softness: null,
          })!;
          const result = await h.tooling.verifyTransitionPreset({
            directory: directory!,
            ffmpegTransition: preset.ffmpegTransition,
          });
          expect(result.verified, JSON.stringify({ preset, result })).toBe(true);
          expect(result.frames).toBe(6);
          evidence.push({ preset: preset.ffmpegTransition, ...result });
        }
      f.h.command([{ kind: 'setTransition', transition: videoTransition('clip_0', 'second') }]);
      const service = new StudioRenderService(
        f.port,
        new StudioEditorService(f.h.store),
        h.tooling,
        () => directory!,
        f.assets,
      );
      let calls = 0;
      const verify = h.tooling.verifyTransitionPreset.bind(h.tooling);
      h.tooling.verifyTransitionPreset = async (input) => {
        calls++;
        return verify(input);
      };
      expect((await service.preflight({ pin: f.request().pin })).ready).toBe(true);
      await service.prepare(f.request());
      expect(calls).toBe(1);
      expect(JSON.parse(String(rows(f)[0]!.result_json))).toMatchObject({
        verified: true,
        frames: 6,
      });
      await mkdir('tmp/gate-t', { recursive: true });
      await writeFile(
        'tmp/gate-t/preset-verification.json',
        JSON.stringify({ evidence, rows: rows(f) }, null, 2),
      );
    } finally {
      f.h.close();
      await h.cleanup();
    }
  }, 120000);
  for (const fps of [24, 30])
    it(`four heterogeneous clips / three odd transitions at ${fps} fps: exact frames and all cut windows`, async () => {
      const h = await RenderG1.create(directory!);
      try {
        const palette = [16, 80, 160, 240],
          files = [];
        for (let i = 0; i < 4; i++)
          files.push(
            await h.ffmpeg(
              [
                '-f',
                'lavfi',
                '-i',
                `color=c=0x${palette[i]!.toString(16).padStart(2, '0').repeat(3)}:s=${i % 2 ? '96x64' : '64x64'}:r=${fps}:d=3`,
                '-an',
                '-c:v',
                'libx264',
                '-crf',
                '0',
                '-pix_fmt',
                'yuv420p',
              ],
              `source-${i}.mp4`,
            ),
          );
        const spec = transitionSpec(chainedDocument(fps)),
          compiled = compileLocalRender(spec, inputMap(spec));
        const graph = compiled.graph.nodes;
        expect(graph.filter((n) => n.filter === 'xfade')).toHaveLength(3);
        for (const extended of ['15', '18', '17', '13'])
          expect(
            graph.some(
              (n) => n.filter === 'trim' && n.options === `start_frame=0:end_frame=${extended}`,
            ),
          ).toBe(true);
        expect(graph.filter((n) => n.filter === 'setsar' && n.options === '1')).toHaveLength(4);
        expect(
          graph.filter((n) => n.filter === 'fps' && n.options === `fps=${fps}/1:round=up`),
        ).toHaveLength(4);
        const output = h.file(`chain-${fps}.mp4`);
        const result = await h.tooling.render({
          directory: directory!,
          arguments: compiled.arguments,
          inputs: files,
          trustedRoots: [h.work],
          output,
          cwd: h.work,
          timeoutMs: 30000,
          signal: new AbortController().signal,
          progress: () => undefined,
        });
        expect(result).toMatchObject({ kind: 'exited', exitCode: 0 });
        expect(
          (await h.probe(output)).streams.find((s) => s.codec_type === 'video')!.nb_read_frames,
        ).toBe('48');
        const rgb = await h.rgb(
          output,
          Array.from({ length: 48 }, (_, i) => i),
          `frames-${fps}.rgb`,
        );
        const windows = [
          { cut: 12, dur: 5 },
          { cut: 24, dur: 7 },
          { cut: 36, dur: 3 },
        ].map((w) => ({
          ...w,
          start: w.cut - Math.floor(w.dur / 2),
          end: w.cut + Math.ceil(w.dur / 2),
        }));
        for (let i = 0; i < windows.length; i++) {
          const w = windows[i]!;
          expect(
            rgb
              .slice(w.start, w.end)
              .some((c) => c[0]! > palette[i]! + 5 && c[0]! < palette[i + 1]! - 5),
            JSON.stringify({ w, rgb: rgb.slice(w.start, w.end) }),
          ).toBe(true);
        }
        for (const [i, w] of windows.entries())
          for (let n = w.start; n < w.end; n++) {
            const alpha = (n - w.start) / w.dur;
            const expected = palette[i]! * (1 - alpha) + palette[i + 1]! * alpha;
            for (const channel of rgb[n]!)
              expect(Math.abs(channel - expected), `cut ${w.cut} frame ${n}`).toBeLessThanOrEqual(
                5,
              );
          }
        for (let n = 0; n < 48; n++)
          if (!windows.some((w) => n >= w.start && n < w.end))
            for (const c of rgb[n]!)
              expect(Math.abs(c - palette[Math.floor(n / 12)]!)).toBeLessThanOrEqual(5);
        await mkdir('tmp/gate-t', { recursive: true });
        await writeFile(
          path.resolve(`tmp/gate-t/chain-${fps}.json`),
          JSON.stringify({ fps, frames: rgb.length, windows, rgb, graph: compiled.graph }, null, 2),
        );
      } finally {
        await h.cleanup();
      }
    }, 120000);
});
