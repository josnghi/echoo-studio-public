import { describe, expect, it } from 'vitest';
import {
  compileLocalRender,
  emitRenderGraph,
} from '../../packages/domain/src/local-render-compiler';
import { buildRenderSpec } from '../../packages/domain/src/editor-render';
import { renderFrameSample } from '../../packages/domain/src/editor';
import { coreDocument } from '../helpers/editor-commands';
import { localSpec, inputMap, audioDocument } from '../helpers/local-render';
import { renderFixture, toolchainFixture, outputFixture } from '../helpers/editor-render';
import { editorFixtureDigest } from '../helpers/editor';
import {
  resolveVideoTransitionPreset,
  videoTransitionVerificationJson,
} from '../../packages/domain/src/editor-video-transitions';
import { videoTransitionVerificationDigest } from '../../packages/domain/src/local-render-compiler';
import { editorSha256 } from '../../packages/domain/src/editor-canonical';
import { chainedDocument, transitionSpec } from '../helpers/video-transitions';

describe('M07 local render contracts and compiler', () => {
  it('Gate T resolves only the six versioned families and deterministic configuration digests', () => {
    for (const presetId of ['fade', 'dissolve', 'fadeblack', 'fadewhite', 'wipe', 'slide']) {
      const config = {
        presetId,
        presetVersion: 1,
        parameters: {
          direction: ['wipe', 'slide'].includes(presetId) ? ('left' as const) : null,
          softness: null,
        },
      };
      expect(resolveVideoTransitionPreset(presetId, 1, config.parameters)?.ffmpegTransition).toBe(
        presetId + (config.parameters.direction ?? ''),
      );
      expect(resolveVideoTransitionPreset(presetId, 2, config.parameters)).toBeNull();
      expect(
        resolveVideoTransitionPreset(presetId, 1, { ...config.parameters, softness: 1 }),
      ).toBeNull();
      expect(
        resolveVideoTransitionPreset(presetId, 1, {
          ...config.parameters,
          direction: config.parameters.direction ? null : 'left',
        }),
      ).toBeNull();
      expect(videoTransitionVerificationDigest(config)).toMatch(/^[0-9a-f]{64}$/u);
      expect(videoTransitionVerificationDigest(config)).toBe(
        editorSha256(JSON.parse(videoTransitionVerificationJson(config))),
      );
    }
    expect(
      resolveVideoTransitionPreset('external', 1, { direction: null, softness: null }),
    ).toBeNull();
  });
  it('Gate T normalizes every extended xfade input and folds exact odd-frame offsets', () => {
    const spec = transitionSpec(chainedDocument()),
      nodes = compileLocalRender(spec, inputMap(spec)).graph.nodes;
    const xfades = nodes.filter((n) => n.filter === 'xfade');
    expect(xfades.map((n) => n.options)).toEqual([
      'transition=fade:duration=0.16666666666666666:offset=0.3333333333333333',
      'transition=fade:duration=0.23333333333333334:offset=0.7',
      'transition=fade:duration=0.1:offset=1.1666666666666667',
    ]);
    for (const x of xfades)
      expect(nodes.find((n) => n.inputs[0] === x.label)).toMatchObject({
        filter: 'format',
        options: 'rgba',
      });
    expect(
      nodes
        .filter((n) => n.filter === 'trim' && n.options.startsWith('start_frame=0:end_frame='))
        .map((n) => n.options),
    ).toEqual(
      expect.arrayContaining(['15', '18', '17', '13'].map((n) => 'start_frame=0:end_frame=' + n)),
    );
    expect(nodes.filter((n) => n.filter === 'setsar')).toHaveLength(4);
  });
  it('roles, ranges and globally anchored sample endpoints belong to identity', () => {
    const builds = ['muxed', 'video_only', 'audio_bed', 'dialogue_key'].map((outputRole) =>
      localSpec(coreDocument(1), {
        outputRole: outputRole as 'muxed',
        renderRange: { startFrame: '10', endFrame: '100' },
      }),
    );
    expect(new Set(builds.map((b) => b.digest)).size).toBe(4);
    for (const b of builds)
      expect(b.spec).toMatchObject({
        ownerScope: 'shot',
        rootOwnerKind: 'content',
        output: { frameCount: '90' },
        audioSpan: { startSample: '16000', endSample: '160000' },
      });
    expect(renderFrameSample('1', 48000, 30000, 1001)).toBe('1601');
    expect(renderFrameSample('2', 48000, 30000, 1001)).toBe('3203');
    expect(() =>
      localSpec(coreDocument(1), { renderRange: { startFrame: '5', endFrame: '5' } }),
    ).toThrowError(expect.objectContaining({ code: 'EDITOR_RANGE_INVALID' }));
    expect(() =>
      localSpec(coreDocument(1), { renderRange: { startFrame: '6', endFrame: '5' } }),
    ).toThrowError(expect.objectContaining({ code: 'EDITOR_RANGE_INVALID' }));
  });
  it('C3 retains empty structural defaults while executable and explicit empty windows refuse', () => {
    const built = localSpec(coreDocument());
    expect(built.spec.renderRange).toEqual({ startFrame: '0', endFrame: '0' });
    expect(() => compileLocalRender(built.spec, {})).toThrowError(
      expect.objectContaining({ code: 'EDITOR_RANGE_INVALID' }),
    );
    expect(() =>
      localSpec(coreDocument(), { renderRange: { startFrame: '0', endFrame: '0' } }),
    ).toThrowError(expect.objectContaining({ code: 'EDITOR_RANGE_INVALID' }));
    expect(
      compileLocalRender(
        localSpec(coreDocument(), { renderRange: { startFrame: '0', endFrame: '15' } }).spec,
        {},
      ).mimeType,
    ).toBe('video/mp4');
  });
  for (const role of ['muxed', 'video_only', 'audio_bed', 'dialogue_key'] as const)
    it(`golden empty ${role} AST and argument array`, () => {
      const spec = localSpec(coreDocument(), {
        outputRole: role,
        renderRange: { startFrame: '0', endFrame: '15' },
      }).spec;
      const result = compileLocalRender(spec, {});
      const limited = role === 'muxed';
      const audio = limited ? 'n5' : 'n4',
        video = limited ? 'n8' : 'n7';
      expect(result.graph.nodes.map((n) => n.filter)).toEqual([
        'color',
        'anullsrc',
        ...(limited ? ['alimiter'] : []),
        'apad',
        'atrim',
        'asetpts',
        'trim',
        'setpts',
        'format',
      ]);
      expect(result.graph.outputs).toEqual({
        video: role === 'audio_bed' || role === 'dialogue_key' ? null : video,
        audio: role === 'video_only' ? null : audio,
      });
      const a = limited
        ? '[n1]alimiter=limit=0.95:attack=5:release=50:level=0:latency=1[n2];[n2]apad=whole_len=24000[n3];[n3]atrim=start_sample=0:end_sample=24000[n4];[n4]asetpts=N/SR/TB[n5]'
        : '[n1]apad=whole_len=24000[n2];[n2]atrim=start_sample=0:end_sample=24000[n3];[n3]asetpts=N/SR/TB[n4]';
      const v = limited
        ? '[n0]trim=start_frame=0:end_frame=15[n6];[n6]setpts=PTS-STARTPTS[n7];[n7]format=yuv420p[n8]'
        : '[n0]trim=start_frame=0:end_frame=15[n5];[n5]setpts=PTS-STARTPTS[n6];[n6]format=yuv420p[n7]';
      const graph = [
        ...(result.graph.outputs.video ? ['color=c=0x000000:s=1080x1920:r=30/1:d=0.5[n0]'] : []),
        ...(result.graph.outputs.audio ? ['anullsrc=r=48000:cl=stereo:d=0.5[n1]', a] : []),
        ...(result.graph.outputs.video ? [v] : []),
      ].join(';');
      expect(emitRenderGraph(result.graph)).toBe(graph);
      const videoArgs = result.graph.outputs.video
        ? [
            '-map',
            `[${video}]`,
            '-frames:v',
            '15',
            '-c:v',
            'libx264',
            '-preset',
            'medium',
            '-crf',
            '18',
            '-g',
            '60',
            '-pix_fmt',
            'yuv420p',
            '-colorspace',
            'bt709',
            '-color_trc',
            'bt709',
            '-color_primaries',
            'bt709',
            '-color_range',
            'tv',
          ]
        : ['-vn'];
      const audioArgs = result.graph.outputs.audio
        ? [
            '-map',
            `[${audio}]`,
            '-c:a',
            limited ? 'aac' : 'pcm_f32le',
            ...(limited ? ['-profile:a', 'aac_low'] : []),
            '-ar',
            '48000',
            '-ac',
            '2',
          ]
        : ['-an'];
      expect(result.arguments).toEqual([
        '-hide_banner',
        '-nostdin',
        '-v',
        'error',
        '-y',
        '-protocol_whitelist',
        'file',
        '-filter_complex',
        graph,
        ...videoArgs,
        ...audioArgs,
        '-map_metadata',
        '-1',
        '-map_chapters',
        '-1',
        ...(result.graph.outputs.video ? ['-movflags', '+faststart', '-f', 'mp4'] : ['-f', 'wav']),
        '-progress',
        'pipe:1',
        '-nostats',
        'file:output',
      ]);
    });
  it('normalizes timestamps before trim, layers video in track order and emits both opacity curves', () => {
    const d = coreDocument(2);
    d.clips[1]!.opacityFades.in = { length: '15', unit: 'frames', curve: 'linear' };
    d.tracks[1]!.opacityFades.out = { length: '15', unit: 'frames', curve: 'linear' };
    const s = localSpec(d).spec,
      plan = compileLocalRender(s, inputMap(s));
    expect(plan.graph.nodes.filter((n) => n.filter === 'overlay').map((n) => n.options)).toEqual([
      'eof_action=pass:repeatlast=0:shortest=0:format=auto',
      'eof_action=pass:repeatlast=0:shortest=0:format=auto',
    ]);
    expect(plan.graph.nodes.filter((n) => n.filter === 'fade').map((n) => n.options)).toEqual([
      't=in:s=0:n=15:alpha=1',
      't=out:st=2.5:d=0.5:alpha=1',
    ]);
    expect(plan.graph.nodes.find((n) => n.inputs[0] === '0:0')).toMatchObject({
      filter: 'setpts',
      options: 'PTS-STARTPTS',
    });
    const c = structuredClone(s);
    c.tracks[0]!.clips[0]!.fit.mode = 'crop';
    expect(
      compileLocalRender(c, inputMap(c)).graph.nodes.filter((n) => n.filter === 'crop'),
    ).toHaveLength(2);
  });
  it('applies clip and track gain/mute/fades and detector-only explicit sidechain inputs', () => {
    const d = audioDocument();
    d.clips[0]!.audioRole = 'dialogue';
    d.tracks[0]!.audioRole = 'dialogue';
    d.clips[1]!.audioRole = 'music';
    d.tracks[1]!.audioRole = 'music';
    d.clips[0]!.gainDb = -6;
    d.tracks[0]!.muted = true;
    d.clips[1]!.fades.in = { length: '480', unit: 'samples', curve: 'equal_power' };
    d.ducking = [
      {
        id: 'duck',
        enabled: true,
        dialogueSources: [{ kind: 'clip', id: d.clips[0]!.id }],
        destinations: [{ kind: 'track', id: d.tracks[1]!.id }],
        profile: {
          id: 'duck_v1',
          version: 1,
          thresholdDb: -24,
          ratio: 4,
          attackMs: 10,
          releaseMs: 100,
          rangeDb: 12,
        },
      },
    ];
    const s = localSpec(d).spec,
      graph = compileLocalRender(s, inputMap(s)).graph;
    expect(graph.nodes.filter((n) => n.filter === 'volume').map((n) => n.options)).toEqual([
      '-6dB:precision=float',
      '0',
      '0dB:precision=float',
      '0dB:precision=float',
    ]);
    expect(graph.nodes.find((n) => n.filter === 'afade')?.options).toBe(
      't=in:ss=0:ns=480:curve=qsin',
    );
    expect(graph.nodes.filter((n) => n.filter === 'sidechaincompress')).toHaveLength(1);
    expect(graph.nodes.find((n) => n.filter === 'sidechaincompress')?.options).toBe(
      'threshold=0.06309573444801933:ratio=4:attack=10:release=100:knee=1:link=maximum:detection=peak:level_sc=1:makeup=1',
    );
    const key = localSpec(d, { outputRole: 'dialogue_key' }).spec;
    const keyPlan = compileLocalRender(key, inputMap(key));
    expect(
      keyPlan.graph.nodes.filter(
        (n) => n.filter === 'sidechaincompress' || n.filter === 'alimiter',
      ),
    ).toHaveLength(0);
    expect(keyPlan.graph.nodes.filter((n) => n.filter === 'aresample')).toHaveLength(1);
    const bad = structuredClone(s);
    bad.ducking[0]!.destinations = bad.ducking[0]!.dialogueSources;
    expect(() => compileLocalRender(bad, inputMap(bad))).toThrowError(
      expect.objectContaining({ code: 'EDITOR_MIX_INVALID' }),
    );
  });
  it('refuses unknown source, malformed label IDs, video transitions and bus cycles beside positive controls', () => {
    const s = localSpec(coreDocument(1)).spec;
    expect(() => compileLocalRender(s, {})).toThrowError(
      expect.objectContaining({ code: 'EDITOR_SOURCE_UNAVAILABLE' }),
    );
    expect(compileLocalRender(s, inputMap(s)).inputIndices).toEqual([0]);
    const malformed = structuredClone(s);
    malformed.tracks[0]!.clips[0]!.id = 'x];movie=http://evil';
    expect(() => compileLocalRender(malformed, inputMap(malformed))).toThrowError(
      expect.objectContaining({ code: 'EDITOR_DOCUMENT_INVALID' }),
    );
    const cycle = structuredClone(s);
    cycle.compositionBuses = [
      {
        id: 'bus',
        offsetFrames: '0',
        childAssemblyId: 'a',
        childAssemblyRevision: 1,
        childTimelineId: 't',
        childTimelineRevision: 1,
        mapping: { clips: [], tracks: [], links: [], transitions: [], groups: [['child', 'bus']] },
      },
    ];
    expect(() => compileLocalRender(cycle, inputMap(cycle))).toThrowError(
      expect.objectContaining({ code: 'EDITOR_MIX_INVALID' }),
    );
    const tr = structuredClone(s),
      from = tr.tracks[0]!.clips[0]!;
    tr.tracks[0]!.clips.push({ ...from, id: 'to', startFrame: '90' });
    tr.sources.push({ ...tr.sources[0]!, clipId: 'to' });
    tr.transitions = [
      {
        id: 'vtr',
        kind: 'video',
        fromClipId: from.id,
        toClipId: 'to',
        presetId: 'v1',
        presetVersion: 1,
        verificationDigest: editorFixtureDigest,
        durationFrames: '4',
        fromHandleFrames: '4',
        toHandleFrames: '4',
        parameters: { direction: null, softness: null },
        cutFrame: '90',
        window: { start: { num: '88', den: '1' }, end: { num: '92', den: '1' } },
      },
    ];
    expect(() => compileLocalRender(tr, inputMap(tr))).toThrowError(
      expect.objectContaining({ code: 'EDITOR_FEATURE_UNSUPPORTED' }),
    );
  });
  it('golden crossfade windows and isolated composition buses retain exact sample coordinates', () => {
    const d = audioDocument(),
      a = d.clips[0]!,
      b = d.clips[1]!;
    b.trackId = a.trackId;
    d.tracks = d.tracks.slice(0, 1);
    a.sourceInPTS = '48000';
    a.sourceOutPTS = '120000';
    a.durationFrames = '45';
    b.sourceInPTS = '120000';
    b.sourceOutPTS = '192000';
    b.startFrame = '45';
    b.durationFrames = '45';
    d.transitions = [
      {
        id: 'cross',
        kind: 'audio_crossfade',
        fromClipId: a.id,
        toClipId: b.id,
        durationSamples: '4800',
        fromHandleSamples: '4800',
        toHandleSamples: '4800',
        curve: 'equal_power',
      },
    ];
    const s = localSpec(d, { outputRole: 'audio_bed' }).spec;
    s.compositionBuses = [
      {
        id: 'bus',
        offsetFrames: '0',
        childAssemblyId: 'a',
        childAssemblyRevision: 1,
        childTimelineId: 't',
        childTimelineRevision: 1,
        mapping: {
          clips: [
            ['a', a.id],
            ['b', b.id],
          ],
          tracks: [['track', a.trackId]],
          links: [],
          transitions: [['x', 'cross']],
        },
      },
    ];
    const plan = compileLocalRender(s, inputMap(s));
    expect(plan.graph.nodes.filter((n) => n.filter === 'afade').map((n) => n.options)).toEqual([
      't=out:ss=69600:ns=4800:curve=qsin',
      't=in:ss=0:ns=4800:curve=qsin',
    ]);
    expect(plan.graph.nodes.filter((n) => n.filter === 'adelay').map((n) => n.options)).toEqual([
      '0S:all=1',
      '69600S:all=1',
    ]);
    expect(plan.graph.nodes.filter((n) => n.filter === 'amix').map((n) => n.options)).toEqual([
      'inputs=2:duration=longest:normalize=0:dropout_transition=0',
    ]);
  });
  it('refuses any active reservation outside the selected range, also in a pinned child; archived reservations render', () => {
    const root = renderFixture(),
      child = renderFixture();
    child.assemblyId = 'child_a';
    child.timelineId = 'child_t';
    child.document.markers = [
      {
        id: 'hold',
        revision: 1,
        archived: false,
        frame: '90',
        endFrame: '120',
        label: '',
        category: 'edit',
        reservesTime: true,
      },
    ];
    const { pinnedChildren: _, ...pin } = child;
    void _;
    root.pinnedChildren = [pin];
    root.document.compositionGroups = [
      {
        id: 'g',
        offsetFrames: '0',
        childAssemblyId: 'child_a',
        childAssemblyRevision: 1,
        childTimelineId: 'child_t',
        childTimelineRevision: 2,
        mapping: { clips: [], tracks: [], links: [], transitions: [] },
      },
    ];
    const build = () =>
      buildRenderSpec(root, toolchainFixture, outputFixture, editorFixtureDigest, {
        renderRange: { startFrame: '0', endFrame: '15' },
      });
    expect(build).toThrowError(expect.objectContaining({ code: 'EDITOR_DRAFT_INCOMPLETE' }));
    root.pinnedChildren[0]!.document.markers[0]!.archived = true;
    expect(build().spec.output.frameCount).toBe('15');
    root.document.markers = child.document.markers.map((m) => ({ ...m, archived: false }));
    expect(build).toThrowError(expect.objectContaining({ code: 'EDITOR_DRAFT_INCOMPLETE' }));
  });
});
