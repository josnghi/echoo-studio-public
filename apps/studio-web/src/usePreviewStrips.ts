import { useEffect, useState } from 'react';
import type { StudioBrowserClient } from '../../../packages/loopback-transport/src/browser-client/index';
import type {
  PreviewStripView,
  MediaSourceStreamView,
} from '../../../packages/loopback-transport/src/contracts/index';
import { requestPreviewStrip } from './PreviewTile';
import { MediaWorkCancelled } from './media-queue';
/** The active shot, then checked takes; never the entire project. */
export function usePreviewStrips(client: StudioBrowserClient, assetIds: string[]) {
  const [retryEpoch, setRetryEpoch] = useState(0);
  const [strips, setStrips] = useState<Record<string, PreviewStripView>>({});
  const [summaries] = useState<Record<string, MediaSourceStreamView>>({});
  const key = [...new Set(assetIds)].join('|');
  useEffect(() => {
    let active = true;
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const request = async (assetId: string, delay = 500) => {
      if (!client.mediaPreviewStrip || !active) return;
      try {
        const strip = await requestPreviewStrip(client, assetId);
        if (!active) return;
        setStrips((old) => ({ ...old, [assetId]: strip }));
        if (strip.status === 'pending')
          timers.add(setTimeout(() => void request(assetId, Math.min(4000, delay * 2)), delay));
      } catch (error) {
        if (error instanceof MediaWorkCancelled) return;
        if (active)
          setStrips((old) => ({
            ...old,
            [assetId]: {
              status: 'unavailable',
              reason: 'failed',
              tileWidth: 0,
              tileHeight: 0,
              tiles: [],
            },
          }));
      }
    };
    const start = () => {
      for (const id of key.split('|').filter(Boolean)) void request(id);
    };
    start();
    window.addEventListener('focus', start);
    return () => {
      active = false;
      timers.forEach(clearTimeout);
      window.removeEventListener('focus', start);
    };
  }, [client, key, retryEpoch]);
  return { strips, summaries, retry: () => setRetryEpoch((epoch) => epoch + 1) };
}
