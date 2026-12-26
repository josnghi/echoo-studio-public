/** Regenerable display data only. PTS never supplies a durable editing boundary. */
export type PreviewTile = { frameIndex: number; pts: string };
export type PreviewStripMetadata = {
  tileWidth: number;
  tileHeight: number;
  tiles: PreviewTile[];
};
export type PreviewStripView = PreviewStripMetadata & {
  status: 'ready' | 'pending' | 'unavailable';
  reason?: 'tooling_not_ready' | 'unsupported_source' | 'failed';
  /** Same-origin URL, never a filesystem path. */
  imagePath?: string;
};
export interface PreviewStripCachePort {
  read(key: string): Promise<PreviewStripMetadata | null>;
  write(key: string, metadata: PreviewStripMetadata, jpeg: Uint8Array): Promise<void>;
  image(name: string): Promise<Uint8Array | null>;
}
