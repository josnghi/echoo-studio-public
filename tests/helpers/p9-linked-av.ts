import { coreDocument } from './editor-commands';
import type { TimelineDocumentV1 } from '../../packages/contracts/src/studio-editor';

/** Native-clock AV model; persisted clips resolve their clock from the pinned segment instead. */
export function p9LinkedDocument(): TimelineDocumentV1 {
  const doc = coreDocument(1);
  doc.output.fps = { num: 24, den: 1 };
  const video = doc.clips[0]!;
  Object.assign(video, {
    segmentId: 'take_old',
    sourceInPTS: '0',
    sourceOutPTS: '720000',
    durationFrames: '192',
    linkedGroupId: 'native_av',
    streams: [0],
  });
  doc.clips.push({
    ...structuredClone(video),
    id: 'native_audio',
    trackId: 'track_2',
    sourceOutPTS: '384000',
    streams: [1],
    lanes: ['audio'],
  });
  doc.linkedGroups = [{ id: 'native_av', clipIds: doc.clips.map((c) => c.id) }];
  return doc;
}
export const p9Timebase = (clip: TimelineDocumentV1['clips'][number]) => ({
  num: 1,
  den: clip.lanes.includes('video') ? 90000 : 48000,
});
