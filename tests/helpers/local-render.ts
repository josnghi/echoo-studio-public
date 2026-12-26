import type { TimelineDocumentV1 } from '../../packages/contracts/src/studio-editor';
import type { RenderWindow } from '../../packages/contracts/src/editor-render';
import { buildRenderSpec } from '../../packages/domain/src/editor-render';
import { snapshot } from './track-h1';
import { outputFixture, toolchainFixture } from './editor-render';
import { editorFixtureDigest } from './editor';
import { coreDocument } from './editor-commands';

export function localSpec(d: TimelineDocumentV1, window: RenderWindow = {}) {
  const root = snapshot(d, 'local');
  return buildRenderSpec(
    { ...root, pinnedChildren: [] },
    { ...toolchainFixture, compilerVersion: 'm07_local_render_1' },
    { ...outputFixture, fps: d.output.fps, fitPolicy: d.output.fitPolicy ?? 'contain' },
    editorFixtureDigest,
    window,
  );
}
export function audioDocument() {
  const d = coreDocument(4);
  d.clips = d.clips.filter((c) => c.lanes.includes('audio'));
  d.tracks = d.tracks.filter((t) => t.kind === 'audio');
  for (const c of d.clips) c.streams = [1];
  return d;
}
export function inputMap(spec: ReturnType<typeof localSpec>['spec']) {
  return Object.fromEntries(
    [...new Set(spec.sources.map((s) => s.assetId))].sort().map((id, i) => [id, i]),
  );
}
