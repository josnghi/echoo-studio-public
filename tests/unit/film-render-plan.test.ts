import { describe, it, expect } from 'vitest';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { filmRenderPlanFixture } from '../helpers/film-render-plan';
import { compileFilmRender } from '../../packages/domain/src/film-render-compiler';
import { compileLocalRender } from '../../packages/domain/src/local-render-compiler';
import { FILM_DOCUMENT_REF_LIMIT } from '../../packages/contracts/src/studio-editor';
import { FILM_STRUCTURAL_CANDIDATE_MAX } from '../../packages/domain/src/film-render';
import { filmSpans } from '../../packages/domain/src/editor-film';

describe('M07 Film render spec and audio compiler plan', () => {
  it('contains only digest-indexed Scene parts and uses exactly the read-model span clock', () => {
    const f = filmRenderPlanFixture(),
      built = f.build();
    expect(built.spec.parts).toHaveLength(6);
    expect(built.partSpecs).toHaveLength(6);
    expect(built.canonicalBytes.length).toBeLessThanOrEqual(1048576);
    const spans = filmSpans(
      f.document,
      (p) => f.scenes.find((s) => s.pin.timelineId === p.timelineId)!.document,
    );
    expect(built.spec.spans.map((s) => [s.kind, s.startFrame, s.endFrame])).toEqual(
      spans.map((s) => [s.kind, s.startFrame, s.endFrame]),
    );
    expect(built.spec.output.frameCount).toBe('90');
    expect(built.spec.sources).toEqual([]);
    expect(built.spec.tracks).toEqual([]);
    expect(built.spec).not.toHaveProperty('document');
    const indices = Object.fromEntries(built.spec.parts.map((p, i) => [p.digest, i])),
      plan = compileFilmRender(built.spec, indices, {});
    expect(plan.copyVideo).toBe(true);
    expect(plan.inputCount).toBe(2);
    expect(plan.arguments).toContain('-/filter_complex');
    expect(plan.filePlan.filterGraph.match(/alimiter/gu)).toHaveLength(1);
    const beds = f.build('audio_bed'),
      bedPlan = compileFilmRender(beds.spec, indices, {});
    expect(bedPlan.inputCount).toBe(1);
    expect(bedPlan.filePlan.filterGraph).not.toContain('alimiter');
    for (const part of built.partSpecs)
      expect(
        compileLocalRender(part, { [part.sources[0]!.assetId]: 0 }).graph.nodes.filter(
          (n) => n.filter === 'alimiter',
        ),
      ).toHaveLength(0);
  });
  it('deduplicates repeated pins while Film music stays on the absolute Film clock', () => {
    const f = filmRenderPlanFixture();
    f.document.refs[2]!.pin = f.document.refs[0]!.pin;
    f.music();
    const before = structuredClone(f.document.clips),
      built = f.build();
    expect(built.spec.parts).toHaveLength(4);
    expect(built.spec.tracks.flatMap((t) => t.clips)).toEqual(before);
    const plan = compileFilmRender(
      built.spec,
      Object.fromEntries(built.spec.parts.map((p, i) => [p.digest, i])),
      { film_audio_asset: 4 },
    );
    expect(plan.inputCount).toBe(3);
    expect(plan.filePlan.filterGraph).toContain('adelay=0S');
    expect(plan.filePlan.filterGraph).toContain('amix=inputs=2');
  });
  it('Film Scene-key routes create sample-aligned detector-only lists and reuse the common ducking DSP', () => {
    const f = filmRenderPlanFixture(3, 30, true),
      { track } = f.music();
    f.document.ducking = [
      {
        id: 'film_duck',
        enabled: true,
        dialogueSources: [],
        sceneDialogueRefIds: ['ref_1'],
        destinations: [{ kind: 'track', id: track.id }],
        profile: {
          id: 'duck',
          version: 1,
          thresholdDb: -30,
          ratio: 8,
          attackMs: 5,
          releaseMs: 50,
          rangeDb: 18,
        },
      },
    ];
    const built = f.build();
    expect(built.spec.parts).toHaveLength(9);
    const plan = compileFilmRender(
      built.spec,
      Object.fromEntries(built.spec.parts.map((p, i) => [p.digest, i])),
      { film_audio_asset: 9 },
    );
    expect(plan.inputCount).toBe(4);
    expect(plan.filePlan.filterGraph).toContain('sidechaincompress');
    expect(plan.filePlan.filterGraph).toContain('amerge');
    const key = plan.filePlan.lists.find((l) => l.name === 'film-key-0.ffconcat')!;
    expect(key.entries[0]).toEqual({ silenceSamples: '48000' });
    expect(key.entries[1]).toHaveProperty('inputIndex');
    expect(key.entries[2]).toEqual({ silenceSamples: '48000' });
  });
  it('leading, middle and trailing gaps stay on Film frame/sample boundaries without synthetic editor sources', () => {
    const f = filmRenderPlanFixture(2, 24);
    f.document.refs[0]!.startFrame = '1';
    f.document.refs[1]!.startFrame = '26';
    const { clip } = f.music();
    clip.durationFrames = '52';
    clip.sourceOutPTS = '104000';
    const built = f.build(),
      plan = compileFilmRender(
        built.spec,
        Object.fromEntries(built.spec.parts.map((p, i) => [p.digest, i])),
        { film_audio_asset: 4 },
      );
    expect(plan.copyVideo).toBe(false);
    expect(plan.filePlan.filterGraph).toContain('gte(n,0)*lt(n,1)');
    expect(plan.filePlan.filterGraph).toContain('gte(n,25)*lt(n,26)');
    expect(plan.filePlan.filterGraph).toContain('gte(n,50)*lt(n,52)');
    const bed = plan.filePlan.lists.find((l) => l.name === 'film-bed.ffconcat')!;
    expect(bed.entries.filter((e) => 'silenceSamples' in e)).toEqual([
      { silenceSamples: '2000' },
      { silenceSamples: '2000' },
      { silenceSamples: '4000' },
    ]);
    expect(built.spec.sources).toHaveLength(1);
    expect(built.spec.sources[0]!.assetId).toBe('film_audio_asset');
  });
  it('reserved placeholders and mismatched part identity refuse final plans', () => {
    const f = filmRenderPlanFixture();
    f.document.markers.push({
      id: 'placeholder',
      revision: 1,
      archived: false,
      frame: '90',
      endFrame: '120',
      label: 'Draft',
      category: 'edit',
      reservesTime: true,
    });
    expect(() => f.build()).toThrowError(
      expect.objectContaining({ code: 'EDITOR_DRAFT_INCOMPLETE' }),
    );
    f.document.markers = [];
    f.scenes[0]!.parts[0]!.spec.timelineRevision++;
    expect(() => f.build()).toThrow();
  });
  it('measures the 2000-ref structural spec/plan cap independently of real-render capability', () => {
    const f = filmRenderPlanFixture(2000, 30, true),
      { track } = f.music();
    f.document.ducking = [
      {
        id: 'scale_keys',
        enabled: true,
        dialogueSources: [],
        sceneDialogueRefIds: f.document.refs.map((r) => r.refId),
        destinations: [{ kind: 'track', id: track.id }],
        profile: {
          id: 'duck',
          version: 1,
          thresholdDb: -30,
          ratio: 8,
          attackMs: 5,
          releaseMs: 50,
          rangeDb: 18,
        },
      },
    ];
    const started = performance.now(),
      built = f.build(),
      plan = compileFilmRender(
        built.spec,
        Object.fromEntries(built.spec.parts.map((p, i) => [p.digest, i])),
        { film_audio_asset: built.spec.parts.length },
      ),
      milliseconds = performance.now() - started;
    console.info(
      'FILM_STRUCTURAL_DOMAIN',
      JSON.stringify({
        refs: 2000,
        bytes: built.canonicalBytes.length,
        milliseconds,
        partAssociations: built.spec.parts.length,
        finalInputs: plan.inputCount,
        argvChars: plan.arguments.join(' ').length,
        estimatedDiskBytes: built.estimatedDiskBytes,
        lineageBound: built.spec.parts.length + built.spec.sources.length,
      }),
    );
    writeFileSync(
      path.resolve('tmp/wave2-structural-domain.json'),
      JSON.stringify(
        {
          refs: 2000,
          bytes: built.canonicalBytes.length,
          milliseconds,
          partAssociations: built.spec.parts.length,
          finalInputs: plan.inputCount,
          argvChars: plan.arguments.join(' ').length,
          estimatedDiskBytes: built.estimatedDiskBytes,
          lineageBound: built.spec.parts.length + built.spec.sources.length,
        },
        null,
        2,
      ),
    );
    expect(FILM_DOCUMENT_REF_LIMIT).toBe(2000);
    expect(FILM_STRUCTURAL_CANDIDATE_MAX).toBe(2000);
    expect(built.canonicalBytes.length).toBeLessThanOrEqual(1048576);
    expect(built.spec.parts).toHaveLength(6000);
    expect(milliseconds).toBeLessThanOrEqual(2000);
    expect(plan.arguments.join(' ').length).toBeLessThanOrEqual(8000);
    expect(plan.inputCount).toBe(4);
    expect(Number(built.estimatedDiskBytes)).toBeGreaterThan(0);
  }, 120000);
});
