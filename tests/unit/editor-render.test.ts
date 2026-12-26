import { describe, expect, it } from 'vitest';
import { EditorError } from '../../packages/contracts/src/studio-editor';
import { canonicalEditorJson, editorSha256 } from '../../packages/domain/src/editor-canonical';
import {
  renderFixture,
  expectedSimpleSpec,
  outputFixture,
  toolchainFixture,
  renderBuilderForTest,
} from '../helpers/editor-render';
import { editorFixtureDigest as digest } from '../helpers/editor';

describe('canonical RenderSpecV1', () => {
  it('D2–D4 transforms the pinned old canonical object by exactly the declared fields', async () => {
    const { ownerScope, rootOwnerKind, outputRole, audioSpan, ...unchanged } = expectedSimpleSpec();
    const old = { ...unchanged, ownerKind: 'shot' };
    expect(editorSha256(old)).toBe(
      'e2c9b0e12681ca60816a3ccc72a22f62e139d0d1f56f1c85a2848990d0ed837b',
    );
    const { ownerKind: _old, ...before } = old;
    void _old;
    const transformed = { ...before, ownerScope, rootOwnerKind, outputRole, audioSpan };
    expect(transformed).toEqual(
      (await renderBuilderForTest())(renderFixture(), toolchainFixture, outputFixture, digest).spec,
    );
  });
  it('matches the complete independently authored structure and canonical example', async () => {
    const build = await renderBuilderForTest();
    const result = build(renderFixture(), toolchainFixture, outputFixture, digest);
    expect(result.spec).toEqual(expectedSimpleSpec());
    const bytes = canonicalEditorJson(expectedSimpleSpec());
    expect(new TextDecoder().decode(result.canonicalBytes)).toBe(bytes);
    expect(result.digest).toBe(editorSha256(expectedSimpleSpec()));
    expect(result.digest).toBe('c6c0ad192fbd12164bf050ef308df7b7e3de19db09ad6d52530bc425fa42a633');
    // Fixed example detects an accidental change even if fixture and builder are both edited.
    console.info(
      'M07_RENDERSPEC_EXAMPLE',
      JSON.stringify({ canonicalBytes: bytes, digest: result.digest }),
    );
  });
  it('canonicalizes key/element order, rational FPS/timebases and JSON round trips without mutating input', async () => {
    const build = await renderBuilderForTest(),
      a = renderFixture();
    a.document.tracks.reverse();
    a.document.clips[0]!.streams.push(1);
    a.document.clips[0]!.lanes.push('audio');
    a.sourcePins[0]!.streams.push({
      index: 1,
      kind: 'audio',
      originPTS: '0',
      timebase: { num: 1, den: 48000 },
    });
    const before = structuredClone(a);
    const reordered = (v: unknown): unknown =>
      Array.isArray(v)
        ? v.map(reordered)
        : v && typeof v === 'object'
          ? Object.fromEntries(
              Object.entries(v)
                .reverse()
                .map(([k, item]) => [k, reordered(item)]),
            )
          : v;
    const b = reordered(a) as typeof a;
    b.document.clips[0]!.streams.reverse();
    b.document.clips[0]!.lanes.reverse();
    b.sourcePins[0]!.streams.reverse();
    b.document.output.fps = { num: 60, den: 2 };
    b.sourcePins[0]!.sourceTimebase = { num: 2, den: 60 };
    b.sourcePins[0]!.streams.find((s) => s.kind === 'video')!.timebase = { num: 2, den: 60 };
    const expected = build(a, toolchainFixture, outputFixture, digest);
    expect(
      build(JSON.parse(JSON.stringify(b)) as typeof b, toolchainFixture, outputFixture, digest),
    ).toEqual(expected);
    expect(a).toEqual(before);
  });
  it('changes identity for a timeline edit, toolchain, encoder, preset version and QC profile', async () => {
    const build = await renderBuilderForTest();
    const a = renderFixture(),
      before = build(a, toolchainFixture, outputFixture, digest).digest;
    for (const changed of [
      build(a, { ...toolchainFixture, ffmpegVersion: 'fixture_8' }, outputFixture, digest),
      build(a, { ...toolchainFixture, encoderImplementation: 'fixture_2' }, outputFixture, digest),
      build(a, toolchainFixture, { ...outputFixture, videoEncoder: 'fixture_encoder' }, digest),
      build(a, toolchainFixture, outputFixture, 'd'.repeat(64)),
    ])
      expect(changed.digest).not.toBe(before);
    const version = structuredClone(a);
    version.document.output.presetVersion = 2;
    expect(
      build(version, toolchainFixture, { ...outputFixture, presetVersion: 2 }, digest).digest,
    ).not.toBe(before);
    a.document.clips[0]!.fit.background = '#123456';
    expect(build(a, toolchainFixture, outputFixture, digest).digest).not.toBe(before);
  });
  it('refuses unavailable clips by id including a nested pinned snapshot; never falls back to a head', async () => {
    const build = await renderBuilderForTest(),
      shot = renderFixture();
    shot.sourcePins[0]!.available = false;
    expect(() => build(shot, toolchainFixture, outputFixture, digest)).toThrowError(
      new EditorError('EDITOR_SOURCE_UNAVAILABLE', ['clip_0']),
    );
    shot.sourcePins[0]!.available = true;
    const scene = renderFixture();
    scene.assemblyId = 'scene';
    scene.timelineId = 'scene_timeline';
    scene.ownerKind = 'scene';
    scene.document.clips = [];
    scene.sourcePins = [];
    scene.document.compositionGroups = [
      {
        id: 'group',
        offsetFrames: '0',
        childAssemblyId: 'assembly',
        childAssemblyRevision: 1,
        childTimelineId: 'timeline',
        childTimelineRevision: 2,
        mapping: { clips: [], tracks: [], links: [], transitions: [] },
      },
    ];
    const { pinnedChildren: _, ...snapshot } = shot;
    void _;
    scene.pinnedChildren = [snapshot];
    expect(
      build(scene, toolchainFixture, outputFixture, digest).spec.compositionBuses,
    ).toHaveLength(1);
    scene.pinnedChildren[0]!.sourcePins[0]!.available = false;
    expect(() => build(scene, toolchainFixture, outputFixture, digest)).toThrowError(
      new EditorError('EDITOR_SOURCE_UNAVAILABLE', ['clip_0']),
    );
    scene.pinnedChildren[0]!.timelineRevision = 3;
    expect(() => build(scene, toolchainFixture, outputFixture, digest)).toThrowError(
      new EditorError('EDITOR_SOURCE_UNAVAILABLE', ['group']),
    );
  });
});
