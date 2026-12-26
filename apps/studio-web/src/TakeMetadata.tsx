import type { StudioBrowserClient } from '../../../packages/loopback-transport/src/browser-client/index';
import type { EditorLibraryTakeView } from '../../../packages/loopback-transport/src/contracts/index';
import { previewSeconds, takeProbe } from './editor-model';
export function clockTime(seconds: number, precise = false) {
  return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(Math.floor(seconds) % 60).padStart(2, '0')}${precise ? '.' + String(Math.floor(seconds * 1000) % 1000).padStart(3, '0') : ''}`;
}
export function TakeMetadata({
  take,
}: {
  take: EditorLibraryTakeView;
  client?: StudioBrowserClient;
}) {
  const video = takeProbe(take)?.video;
  const seconds = video ? previewSeconds(video.endPTS, video.timebase) : null;
  return <small className="take-duration">{seconds === null ? '—' : clockTime(seconds)}</small>;
}
