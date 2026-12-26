import type { EditorProbe } from '../../contracts/src/studio-editor';
import type {
  PreviewStripCachePort,
  PreviewStripMetadata,
  PreviewStripView,
} from '../../contracts/src/preview-strip';

export function previewStripPlan(probe: EditorProbe): PreviewStripMetadata | null {
  const video = probe.streams.find((s) => s.kind === 'video');
  if (
    probe.status !== 'supported' ||
    !video?.width ||
    !video.height ||
    video.endPTS === null ||
    video.durationEvidence === 'unknown' ||
    !video.framePTS.length
  )
    return null;
  const duration = (Number(video.endPTS) * video.timebase.num) / video.timebase.den;
  const count = Math.min(
    video.framePTS.length,
    Math.max(8, Math.min(32, Math.round(duration * 2))),
  );
  const indices = Array.from({ length: count }, (_, i) =>
    Math.round((i * (video.framePTS.length - 1)) / Math.max(1, count - 1)),
  );
  // Reserve a tile for the poster at 10%; keep the rest evenly spread and ordered.
  if (count > 2)
    indices[Math.max(1, Math.round((count - 1) * 0.1))] = Math.round(
      (video.framePTS.length - 1) * 0.1,
    );
  const unique = [...new Set(indices)].sort((a, b) => a - b);
  return {
    tileWidth: Math.max(2, Math.round((video.width * 120) / video.height / 2) * 2),
    tileHeight: 120,
    tiles: unique.map((frameIndex) => ({ frameIndex, pts: video.framePTS[frameIndex] as string })),
  };
}

/** One application-level queue, independent of asset ids (identical bytes share one job). */
export class PreviewStrips {
  private active = 0;
  private readonly pending = new Set<string>();
  private readonly failed = new Set<string>();
  private readonly queue: Array<() => Promise<void>> = [];
  public constructor(private readonly cache: PreviewStripCachePort) {}
  public image(name: string) {
    return this.cache.image(name);
  }
  public async request(
    key: string,
    metadata: PreviewStripMetadata,
    render: () => Promise<Uint8Array>,
  ): Promise<PreviewStripView> {
    if (this.pending.has(key)) return { ...metadata, status: 'pending' };
    const hit = await this.cache.read(key);
    if (hit) return { ...hit, status: 'ready', imagePath: `/__echoo/ui/preview-strips/${key}.jpg` };
    if (this.failed.delete(key)) return { ...metadata, status: 'unavailable', reason: 'failed' };
    if (!this.pending.has(key)) {
      this.pending.add(key);
      this.queue.push(async () => {
        try {
          await this.cache.write(key, metadata, await render());
        } catch {
          this.failed.add(key);
        } finally {
          this.pending.delete(key);
        }
      });
      this.drain();
    }
    return { ...metadata, status: 'pending' };
  }
  private drain() {
    while (this.active < 2 && this.queue.length) {
      const job = this.queue.shift();
      if (!job) break;
      this.active++;
      void job().finally(() => {
        this.active--;
        this.drain();
      });
    }
  }
}
