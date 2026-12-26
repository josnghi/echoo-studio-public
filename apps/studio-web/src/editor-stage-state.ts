import type {
  EditorLibraryView,
  EditorLibraryTakeView,
  EditorProbe,
} from '../../../packages/loopback-transport/src/contracts/index';
import { EditorCommandRefused, EditorCommandOffline } from './editor-commands';
import { takeProbe, type Rational } from './editor-model';
import { optionalMessageKey, type Translate } from './i18n';

export type Mode = 'footage' | 'assemble' | 'export';
export type Slot = 'A' | 'B';
export type ViewerState = {
  bucket: string;
  assetId: string;
  playhead: number;
  inIndex: number | null;
  outIndex: number | null;
  edit: { kind: 'idle' } | { kind: 'new' } | { kind: 'edit'; segmentId: string; revision: number };
  /** Selected saved segment; selection alone never authorizes a revise. */
  revising: { segmentId: string; revision: number } | null;
};
export type SourceLoad =
  | { status: 'loading' }
  | { status: 'ready'; sourceId: string; probe: EditorProbe }
  | { status: 'blocked' }
  | { status: 'error'; code: string; detail?: string };
export type Notice = { code: string; required?: string; available?: string } | null;

export const bucketOf = (sceneOrder: number, key: string) => `${String(sceneOrder)}:${key}`;
export function findShot(library: EditorLibraryView | undefined, bucket: string | null) {
  if (!library || !bucket) return null;
  for (const scene of library.scenes)
    for (const shot of scene.shots)
      if (bucketOf(scene.sceneOrder, shot.key) === bucket) return { scene, shot };
  return null;
}
export function codeOf(error: unknown): string {
  if (error instanceof EditorCommandRefused) return error.code;
  if (error instanceof EditorCommandOffline) return 'EDITOR_COMMAND_OFFLINE';
  if (error && typeof error === 'object' && 'code' in error && typeof error.code === 'string')
    return error.code;
  return 'REQUEST_REJECTED';
}
export function editorErrorText(t: Translate, code: string): string {
  const key = optionalMessageKey(`editor.error.${code}`);
  return key ? t(key) : t('editor.error.default', { code });
}
export function takeFps(take: EditorLibraryTakeView | undefined): Rational | null {
  const video = take ? takeProbe(take)?.video : null;
  if (!video) return null;
  return video.fps ?? { num: video.timebase.den, den: video.timebase.num };
}

export function markViewer(view: ViewerState, end: 'in' | 'out', maxOut: number): ViewerState {
  const base: ViewerState =
    view.edit.kind === 'idle'
      ? { ...view, edit: { kind: 'new' }, revising: null, inIndex: null, outIndex: null }
      : view;
  return end === 'in'
    ? {
        ...base,
        inIndex: base.playhead,
        outIndex: base.outIndex !== null && base.outIndex <= base.playhead ? null : base.outIndex,
      }
    : {
        ...base,
        outIndex: Math.min(maxOut, base.playhead + 1),
        inIndex: base.inIndex !== null && base.inIndex > base.playhead ? null : base.inIndex,
      };
}
export function trimViewer(view: ViewerState): ViewerState {
  return { ...view, edit: view.revising ? { kind: 'edit', ...view.revising } : { kind: 'new' } };
}
