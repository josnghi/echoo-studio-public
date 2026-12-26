import { useEffect, useRef, useState } from 'react';
import type { StudioBrowserClient } from '../../../packages/loopback-transport/src/browser-client/index';
import type { PreviewStripView } from '../../../packages/loopback-transport/src/contracts/index';
import type { CutRange } from './footage-model';
import { PreviewTile } from './PreviewTile';
/** Sample only the clip's pinned span. Repeat nearest samples at native filmstrip aspect. */
export function CutPictures({
  range,
  strip,
  client,
}: {
  range: CutRange;
  strip?: PreviewStripView;
  client: StudioBrowserClient;
}) {
  const target = useRef<HTMLSpanElement>(null),
    [width, setWidth] = useState(0);
  useEffect(() => {
    const observer = new ResizeObserver((entries) => setWidth(entries[0]?.contentRect.width ?? 0));
    if (target.current) observer.observe(target.current);
    return () => observer.disconnect();
  }, []);
  const tiles =
    strip?.tiles.filter(
      (t) => BigInt(t.pts) >= BigInt(range.inPTS) && BigInt(t.pts) < BigInt(range.outPTS),
    ) ?? [];
  const nativeWidth = strip?.tileHeight ? (64 * strip.tileWidth) / strip.tileHeight : 36;
  const count = Math.max(Math.min(3, tiles.length), Math.ceil(width / nativeWidth));
  const first = tiles[0];
  return (
    <span ref={target} className="cut-pictures">
      {first ? (
        Array.from({ length: count }, (_, i) => {
          const pts =
            Number(range.inPTS) +
            ((Number(range.outPTS) - Number(range.inPTS)) * (i + 0.5)) / count;
          const tile = tiles.reduce(
            (best, t) =>
              Math.abs(Number(t.pts) - pts) < Math.abs(Number(best.pts) - pts) ? t : best,
            first,
          );
          return (
            <span key={i} style={{ width: nativeWidth, flex: `0 0 ${String(nativeWidth)}px` }}>
              <PreviewTile
                client={client}
                assetId={range.assetId}
                pts={tile.pts}
                {...(strip ? { strip } : {})}
              />
            </span>
          );
        })
      ) : (
        <span className="cut-no-pictures">
          {!strip || strip.status === 'pending'
            ? 'Đang tải hình…'
            : 'Chưa có hình trong khoảng cắt này'}
        </span>
      )}
    </span>
  );
}
