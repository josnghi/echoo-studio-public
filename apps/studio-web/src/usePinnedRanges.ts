import { useEffect, useRef, useState } from 'react';
import { decodePinnedRange } from './pinned-range-decoder';
import type { StudioBrowserClient } from '../../../packages/loopback-transport/src/browser-client/index';
import type { EditorLibraryShotView } from '../../../packages/loopback-transport/src/contracts/index';
import type { CutEntry, HistoricalRanges } from './footage-model';
/** Read the pinned revision when its source or timebase may differ from today's segment head. */
export function usePinnedRanges(
  client: StudioBrowserClient,
  shot: EditorLibraryShotView | null,
  entries: CutEntry[],
) {
  const [ranges, setRanges] = useState<HistoricalRanges>({});
  const inFlight = useRef(new Map<string, Promise<HistoricalRanges[string] | null>>());
  useEffect(() => {
    let active = true;
    if (!shot || !client.studioEditorRead) return;
    const refs = [...entries, ...shot.assemblies.flatMap((a) => a.clips)];
    const unique = new Map(
      refs.map((ref) => [ref.segmentId + ':' + String(ref.segmentRevision), ref]),
    );
    for (const [key, ref] of unique) {
      const head = shot.segments.find((s) => s.segmentId === ref.segmentId);
      if (!head || head.revision === ref.segmentRevision || ranges[key]) continue;
      let request = inFlight.current.get(key);
      if (!request) {
        request = client
          .studioEditorRead({ kind: 'segment', id: ref.segmentId, revision: ref.segmentRevision })
          .then((record) => decodePinnedRange(record?.data.snapshot, shot.takes))
          .catch(() => null);
        inFlight.current.set(key, request);
        void request.finally(() => inFlight.current.delete(key));
      }
      void request.then((range) => {
        if (active && range) setRanges((old) => ({ ...old, [key]: range }));
      });
    }
    return () => {
      active = false;
    };
  }, [client, shot, entries, ranges]);
  return ranges;
}
