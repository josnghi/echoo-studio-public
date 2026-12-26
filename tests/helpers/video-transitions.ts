import type { TimelineDocumentV1 } from '../../packages/contracts/src/studio-editor';
import { videoTransitionVerificationDigest } from '../../packages/domain/src/local-render-compiler';
import { coreDocument } from './editor-commands';
import { snapshot } from './track-h1';
import { buildRenderSpec } from '../../packages/domain/src/editor-render';
import {
  TIKTOK_RENDER_PRESET,
  LOCAL_RENDER_COMPILER_VERSION,
} from '../../packages/domain/src/local-render-compiler';
import { toolchainFixture } from './editor-render';
import { editorFixtureDigest } from './editor';

export function videoTransition(
  fromClipId: string,
  toClipId: string,
  durationFrames = '5',
  presetId = 'fade',
  direction: 'left' | 'right' | 'up' | 'down' | null = null,
) {
  const preset = { presetId, presetVersion: 1, parameters: { direction, softness: null } };
  return {
    ...preset,
    id: `tr_${fromClipId}_${toClipId}`,
    kind: 'video' as const,
    fromClipId,
    toClipId,
    durationFrames,
    fromHandleFrames: durationFrames,
    toHandleFrames: durationFrames,
    verificationDigest: videoTransitionVerificationDigest(preset),
  };
}
export function chainedDocument(fps = 30): TimelineDocumentV1 {
  const d = coreDocument(1),
    template = d.clips[0]!;
  d.output.fps = { num: fps, den: 1 };
  d.output.width = d.output.height = 64;
  d.clips = Array.from({ length: 4 }, (_, i) => ({
    ...structuredClone(template),
    id: `v${i}`,
    segmentId: `s${i}`,
    startFrame: String(i * 12),
    durationFrames: '12',
    sourceInPTS: '20',
    sourceOutPTS: '32',
    fit: { ...template.fit, mode: i % 2 ? ('crop' as const) : ('contain' as const) },
  }));
  d.transitions = ['5', '7', '3'].map((n, i) => videoTransition(`v${i}`, `v${i + 1}`, n));
  return d;
}
export function transitionSpec(d = chainedDocument()) {
  const root = snapshot(d, 'transitions');
  root.sourcePins.forEach((p) => {
    p.sourceTimebase = { num: 1, den: d.output.fps.num };
    p.streams.forEach((s) => {
      s.timebase = p.sourceTimebase;
    });
  });
  return buildRenderSpec(
    { ...root, pinnedChildren: [] },
    { ...toolchainFixture, compilerVersion: LOCAL_RENDER_COMPILER_VERSION },
    {
      ...TIKTOK_RENDER_PRESET,
      width: 64,
      height: 64,
      fps: d.output.fps,
      encoderOptions: [
        { key: 'crf', value: '18' },
        { key: 'preset', value: 'ultrafast' },
        { key: 'g', value: '60' },
      ],
    },
    editorFixtureDigest,
  ).spec;
}
