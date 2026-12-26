import { previewAudioPlan } from '../../packages/domain/src/preview-audio-plan';
import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { compileLocalRender } from '../../packages/domain/src/local-render-compiler';
import { compileFilmRender } from '../../packages/domain/src/film-render-compiler';
import { FILM_LOUDNESS_COMPILER_VERSION } from '../../packages/domain/src/render-loudness';
import { filmRenderPlanFixture } from '../helpers/film-render-plan';

it('compiles a music ducking bus, per-track metering and per-join overrides on the Film clock', () => {
  const fixture = filmRenderPlanFixture(3, 24, true);
  const music = fixture.music();
  const refs = fixture.document.refs;
  fixture.document.ducking.push({
    id: 'dialogue_to_music',
    enabled: true,
    dialogueSources: [],
    sceneDialogueRefIds: [refs[1]!.refId],
    destinations: [{ kind: 'track', id: music.track.id }],
    profile: {
      id: 'dialogue_music',
      version: 1,
      thresholdDb: -30,
      ratio: 4,
      attackMs: 20,
      releaseMs: 250,
      rangeDb: 10,
    },
  });
  fixture.document.audioFinishing = {
    defaultTransition: 'dissolve',
    soloTrackIds: [],
    joins: [{ fromRefId: refs[1]!.refId, toRefId: refs[2]!.refId, preset: 'fadeblack' }],
  };
  const { spec } = fixture.build();
  const plan = compileFilmRender(
    spec,
    Object.fromEntries(spec.parts.map((part, index) => [part.digest, index])),
    { film_audio_asset: spec.parts.length },
  );
  expect(spec.compilerVersion).toBe(FILM_LOUDNESS_COMPILER_VERSION);
  expect(spec.output.frameCount).toBe('72');
  expect(
    spec.filmJoins?.map(({ preset, startFrame, endFrame }) => [preset, startFrame, endFrame]),
  ).toEqual([
    ['dissolve', '21', '27'],
    ['fadeblack', '45', '51'],
  ]);
  expect(plan.filePlan.filterGraph).toContain('attack=20:release=250');
  expect(plan.filePlan.filterGraph).toContain(String(10 ** (-10 / 20)));
  expect(plan.filePlan.filterGraph).toContain('xfade=transition=dissolve:duration=0.25');
  expect(plan.loudnessAnalysis?.trackIds).toEqual([music.track.id]);
  expect(plan.loudnessAnalysis?.arguments.join(' ')).toContain('astats@filmtrack0');
  expect(plan.filePlan.filterGraph).not.toContain('astats');
});

it('preserves the legacy Scene and Film argv, graphs and spec bytes', () => {
  const fixture = filmRenderPlanFixture(3, 30, true);
  fixture.music();
  const { spec } = fixture.build();
  const parts = Object.fromEntries(spec.parts.map((part, index) => [part.digest, index]));
  const film = [2, 3, 4].map((version) =>
    compileFilmRender({ ...spec, compilerVersion: `m07_local_render_${version}` }, parts, {
      film_audio_asset: spec.parts.length,
    }),
  );
  const base = fixture.scenes[0]!.parts[0]!.spec;
  const scene = [1, 2, 3, 4].map((version) =>
    compileLocalRender(
      { ...base, compilerVersion: `m07_local_render_${version}` },
      Object.fromEntries(base.sources.map((pin) => [pin.assetId, 0])),
    ),
  );
  // Captured using the pre-P2-C1 compilers in 8e3e32b.
  const digest = createHash('sha256').update(JSON.stringify({ spec, film, scene })).digest('hex');
  expect(digest).toBe('80da548ca70155136c8360553b2e950894916fc1461b59dd67bb62d38a4bf912');
});

it('solos Film tracks in preview while prepare keeps the normal export mix', () => {
  const fixture = filmRenderPlanFixture(2, 24, true);
  const { track } = fixture.music();
  fixture.document.audioFinishing = {
    defaultTransition: 'cut',
    joins: [],
    soloTrackIds: [track.id],
  };
  const { spec, partSpecs } = fixture.build();
  expect(spec.suppressSceneAudio).toBeUndefined();
  expect(previewAudioPlan(spec, partSpecs).clips).toHaveLength(3);
  const solo = previewAudioPlan(spec, partSpecs, [track.id]);
  expect(solo.clips.map((clip) => clip.trackId)).toEqual(['film:' + track.id]);
});
