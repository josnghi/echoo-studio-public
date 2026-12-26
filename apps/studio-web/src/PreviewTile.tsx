import { memo, useEffect, useRef, useState } from 'react';
import type { StudioBrowserClient } from '../../../packages/loopback-transport/src/browser-client/index';
import type { PreviewStripView } from '../../../packages/loopback-transport/src/contracts/index';
import { mediaQueue, MediaWorkCancelled } from './media-queue';
const requests = new WeakMap<StudioBrowserClient, Map<string, Promise<PreviewStripView>>>();
export function requestPreviewStrip(
  client: StudioBrowserClient,
  assetId: string,
): Promise<PreviewStripView> {
  let pending = requests.get(client);
  if (!pending) {
    pending = new Map();
    requests.set(client, pending);
  }
  const known = pending.get(assetId);
  if (known) return known;
  const read = client.mediaPreviewStrip?.bind(client);
  if (!read) return Promise.reject(new Error('PREVIEW_UNAVAILABLE'));
  const map = pending;
  const request = mediaQueue(client)
    .request('strip:' + assetId, assetId, () => read(assetId))
    .finally(() => map.delete(assetId));
  map.set(assetId, request);
  return request;
}
export function nearestTile(strip: PreviewStripView, pts?: string) {
  if (!strip.tiles.length) return 0;
  if (pts === undefined) return Math.round((strip.tiles.length - 1) * 0.1);
  return strip.tiles.reduce(
    (best, tile, i) =>
      Math.abs(Number(tile.pts) - Number(pts)) <
      Math.abs(Number(strip.tiles[best]?.pts) - Number(pts))
        ? i
        : best,
    0,
  );
}
/** Mounted only for expanded library branches; visibility gates work below the fold. */
export const PreviewTile = memo(function PreviewTile({
  client,
  assetId,
  pts,
  strip: supplied,
  onOpenSystem,
}: {
  client: StudioBrowserClient;
  assetId: string;
  pts?: string;
  strip?: PreviewStripView;
  onOpenSystem?: () => void;
}) {
  const target = useRef<HTMLSpanElement>(null);
  const [strip, setStrip] = useState<PreviewStripView | undefined>(supplied);
  useEffect(() => {
    if (supplied) {
      setStrip(supplied);
      return;
    }
    let active = true,
      started = false,
      timer: ReturnType<typeof setTimeout> | undefined;
    let unwatch: (() => void) | undefined;
    const request = async (delay = 500) => {
      if (!active || !client.mediaPreviewStrip) return;
      try {
        const next = await requestPreviewStrip(client, assetId);
        if (!active) return;
        setStrip(next);
        if (next.status === 'pending')
          timer = setTimeout(() => void request(Math.min(delay * 2, 4000)), delay);
      } catch (error) {
        if (error instanceof MediaWorkCancelled) return;
        if (active)
          setStrip({
            status: 'unavailable',
            reason: 'failed',
            tileWidth: 0,
            tileHeight: 0,
            tiles: [],
          });
      }
    };
    const observer =
      typeof IntersectionObserver !== 'undefined'
        ? new IntersectionObserver((entries) => {
            const visible = entries.some((e) => e.isIntersecting);
            if (!visible) {
              unwatch?.();
              unwatch = undefined;
              started = false;
              clearTimeout(timer);
            } else if (!started) {
              started = true;
              unwatch = mediaQueue(client).watch(assetId);
              void request();
            }
          })
        : null;
    if (observer && target.current) observer.observe(target.current);
    else {
      unwatch = mediaQueue(client).watch(assetId);
      void request();
    }
    return () => {
      active = false;
      observer?.disconnect();
      unwatch?.();
      clearTimeout(timer);
    };
  }, [assetId, client, supplied]);
  const reason =
    strip?.status === 'unavailable'
      ? strip.reason === 'tooling_not_ready'
        ? 'Cần FFmpeg để có hình xem trước'
        : strip.reason === 'unsupported_source'
          ? 'Nguồn chưa hỗ trợ hình xem trước'
          : 'Không tạo được hình xem trước'
      : 'Đang tạo hình xem trước…';
  const index = strip ? nearestTile(strip, pts) : 0;
  return (
    <span
      ref={target}
      className="preview-tile"
      title={strip?.status === 'ready' ? 'Hình gần điểm vào · xấp xỉ' : reason}
    >
      {strip?.status === 'ready' && strip.imagePath ? (
        <svg
          width="100%"
          height="100%"
          viewBox={`${String(index * strip.tileWidth)} 0 ${String(strip.tileWidth)} ${String(strip.tileHeight)}`}
          preserveAspectRatio="xMidYMid slice"
          role="img"
          aria-label="Hình gần điểm vào (xấp xỉ)"
        >
          <image
            href={strip.imagePath}
            width={strip.tileWidth * strip.tiles.length}
            height={strip.tileHeight}
          />
        </svg>
      ) : (
        <span className="preview-neutral">
          {reason}
          {strip?.reason === 'tooling_not_ready' && onOpenSystem && (
            <button type="button" onClick={onOpenSystem}>
              Hệ thống → FFmpeg
            </button>
          )}
        </span>
      )}
    </span>
  );
});
