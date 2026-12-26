import type { filmRenderFixture } from './film-render';
import { seedEditorTake } from './editor-commands';
import type { FilmDocumentV1, EditorProbe } from '../../packages/contracts/src/studio-editor';
import type { FilmRenderSpecV1 } from '../../packages/contracts/src/editor-render';
import { StudioRenderError, type RenderClaim } from '../../packages/contracts/src/studio-render';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { editorFixtureProbe, multitrackEditorDocument } from './editor';
import { editorSha256 } from '../../packages/domain/src/editor-canonical';
type Fixture = Awaited<ReturnType<typeof filmRenderFixture>>;
export async function useGeneratedFilmFixture(f: Fixture) {
  const assetId = seedEditorTake(f.h, 'film_guard'),
    handle = await f.assets.openManagedAsset(`fixtures/${f.sha}`);
  let size: number;
  try {
    size = handle.size;
  } finally {
    await handle.close();
  }
  // Fixture-only seed correction before registering any editor binding; no live generation.
  f.h.db
    .prepare('UPDATE assets SET sha256=?,size_bytes=?,internal_relative_path=? WHERE id=?')
    .run(f.sha, size, `fixtures/${f.sha}`, assetId);
  const probe = (
    f.h.store.editorRead({ kind: 'source', id: 'render_source' })!.data.probes as EditorProbe[]
  )[0]!;
  f.h.store.editorCreate(
    {
      ...f.h.base,
      kind: 'generatedSource',
      id: 'film_guard_source',
      commandId: 'film_guard_source',
      workspaceId: 'workspace',
      ownerId: 'owner',
      assetId,
      sha256: f.sha,
      probe,
    },
    'film_guard_fixture',
  );
  f.h.store.editorCreate(
    {
      ...f.h.base,
      kind: 'segment',
      id: 'film_guard_segment',
      commandId: 'film_guard_segment',
      ownerId: 'owner',
      sourceId: 'film_guard_source',
      sha256: f.sha,
      probeProfileDigest: probe.profileDigest,
      inPTS: '0',
      outPTS: probe.streams.find((s) => s.kind === 'video')!.endPTS!,
      timebase: probe.streams.find((s) => s.kind === 'video')!.timebase,
      streams: probe.streams.map((s) => s.index),
    },
    'film_guard_fixture',
  );
  const scene = f.h.store.editorRead({ kind: 'timeline', id: 'film_render_scene_timeline' })!;
  const clip = (scene.data.document as { clips: Array<{ id: string }> }).clips[0]!;
  f.edit(scene.id, [
    {
      kind: 'replaceTake',
      clipId: clip.id,
      segmentId: 'film_guard_segment',
      segmentRevision: 1,
      sourceInPTS: '0',
      preservePositionAndDuration: true,
    },
  ]);
  const film = f.h.store.editorRead({ kind: 'film', id: f.film.timelineId })!.data
      .document as FilmDocumentV1,
    ref = film.refs[0]!;
  f.edit(f.film.timelineId, [
    {
      kind: 'updateSceneRefPin',
      refId: ref.refId,
      oldPin: ref.pin,
      newPin: { ...ref.pin, timelineRevision: 3 },
    },
  ]);
  return assetId;
}
/** A distinct Film-only source identity: Scene eligibility cannot accidentally cover it. */
export async function addFilmOnlyClip(f: Fixture) {
  const probe = editorFixtureProbe('audio');
  probe.containerDuration = '2000000';
  probe.streams[0]!.originPTS = '0';
  probe.streams[0]!.endPTS = '96000';
  const bytes = Buffer.alloc(44 + 96000 * 8);
  bytes.write('RIFF', 0);
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(3, 20);
  bytes.writeUInt16LE(2, 22);
  bytes.writeUInt32LE(48000, 24);
  bytes.writeUInt32LE(384000, 28);
  bytes.writeUInt16LE(8, 32);
  bytes.writeUInt16LE(32, 34);
  bytes.write('data', 36);
  bytes.writeUInt32LE(bytes.length - 44, 40);
  const sha = createHash('sha256').update(bytes).digest('hex');
  f.h.store.editorImportFixture(
    {
      ...f.h.base,
      kind: 'importFixture',
      commandId: 'film_only_source',
      id: 'film_only_source',
      workspaceId: 'workspace',
      contentId: f.h.content.id,
      importedAssetId: 'film_only_asset',
      sha256: sha,
      mediaKind: 'audio',
      mimeType: 'audio/wav',
      sizeBytes: bytes.length,
      originalBasename: 'film-only.wav',
      provenance: { origin: 'synthetic_fixture', fixtureId: 'film-only' },
      probe,
    },
    'film_fixture',
  );
  await writeFile(path.join(f.h.dir, 'assets', 'fixtures', sha), bytes);
  f.h.store.editorCreate(
    {
      ...f.h.base,
      kind: 'segment',
      commandId: 'film_only_segment',
      id: 'film_only_segment',
      ownerId: 'owner',
      sourceId: 'film_only_source',
      sha256: sha,
      probeProfileDigest: probe.profileDigest,
      inPTS: '0',
      outPTS: probe.streams[0]!.endPTS,
      timebase: probe.streams[0]!.timebase,
      streams: probe.streams.map((s) => s.index),
    },
    'film_fixture',
  );
  const template = multitrackEditorDocument(3),
    track = { ...template.tracks[2]!, id: 'film_only_track' },
    clip = {
      ...template.clips[2]!,
      id: 'film_only_clip',
      trackId: track.id,
      segmentId: 'film_only_segment',
      sourceInPTS: '0',
      sourceOutPTS: probe.streams[0]!.endPTS,
      startFrame: '0',
      durationFrames: '60',
      streams: [probe.streams.find((s) => s.kind === 'audio')!.index],
      lanes: ['audio' as const],
    };
  f.edit(f.film.timelineId, [
    { kind: 'addTrack', track },
    { kind: 'insert', clip, mode: 'overwrite', rippleTrackIds: [], overwriteClipIds: [] },
  ]);
  return path.join(f.h.dir, 'assets', 'fixtures', sha);
}
/** Independent pre-A2 behavior: use the ordinary flat Scene builder and its old documentPins /
 * verifyGenerated/listUsableProviderResults checks, not the new set-based Film eligibility SQL.
 * Rebuild and file rehash run only in this test oracle, outside any promotion transaction. */
export async function legacyFilmGuardOracle(
  f: Fixture,
  spec: FilmRenderSpecV1,
  claim?: RenderClaim,
) {
  const stored = f.port.getRenderSpec(editorSha256(spec));
  if (!stored) throw new StudioRenderError('render_spec_invalid');
  if (claim && f.port.renderCancelled(claim)) throw new StudioRenderError('render_cancelled');
  const timeline = f.h.store.editorRead({
      kind: 'timeline',
      id: spec.timelineId,
      revision: spec.timelineRevision,
    })!,
    document = timeline.data.document as FilmDocumentV1;
  if (editorSha256(document) !== spec.timelineDocumentDigest)
    throw new StudioRenderError('render_source_unavailable');
  if (
    (timeline.data.sourceAvailability as Array<{ sourceUnavailable: boolean }>).some(
      (s) => s.sourceUnavailable,
    )
  )
    throw new StudioRenderError('render_source_unavailable');
  for (const ref of document.refs) {
    const assembly = f.h.store.editorRead({ kind: 'assembly', id: ref.pin.assemblyId })!;
    if (assembly.data.archived_at !== null && assembly.data.archived_at !== undefined)
      throw new StudioRenderError('film_ref_archived');
  }
  for (const pin of spec.sources) {
    const asset = f.port.renderInput(pin.sourceId);
    if (asset?.sha256 !== pin.sha256) throw new StudioRenderError('render_source_unavailable');
    const file = await f.assets.openManagedAsset(asset.internalRelativePath);
    try {
      if (file.size !== asset.sizeBytes || (await file.sha256()) !== pin.sha256)
        throw new StudioRenderError('render_source_unavailable');
    } finally {
      await file.close();
    }
  }
  for (const part of spec.parts) {
    const value = f.port.getRenderSpec(part.digest)!;
    const { fpsNum, fpsDen, frameCount: _frames, ...output } = value.output;
    void _frames;
    const rebuilt = f.editor.buildRenderSpec(
      {
        assemblyId: value.assemblyId,
        assemblyRevision: value.assemblyRevision,
        timelineId: value.timelineId,
        timelineRevision: value.timelineRevision,
      },
      { ...value.toolchain, compilerVersion: value.compilerVersion },
      { ...output, fps: { num: fpsNum, den: fpsDen } },
      value.qcProfileDigest,
      { outputRole: value.outputRole, renderRange: value.renderRange },
    );
    if (rebuilt.digest !== part.digest) throw new StudioRenderError('render_source_unavailable');
    const asset = f.port.renderPartAsset(part.digest, part.role);
    if (!asset) throw new StudioRenderError('render_part_failed');
    const handle = await f.assets.openManagedAsset(asset.internalRelativePath);
    try {
      if (handle.size !== asset.sizeBytes || (await handle.sha256()) !== asset.sha256)
        throw new StudioRenderError('render_part_failed');
    } finally {
      await handle.close();
    }
  }
}
export function filmGuardCode(error: unknown) {
  const code =
    error && typeof error === 'object' && 'code' in error ? String(error.code) : 'unknown';
  return code.startsWith('EDITOR_SOURCE') ? 'render_source_unavailable' : code;
}
