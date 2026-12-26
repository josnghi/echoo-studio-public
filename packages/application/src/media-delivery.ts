import type { Readable } from 'node:stream';

/**
 * M07 2a seekable media delivery behind the application asset-read port (design §6). The transport
 * keeps the `studioManagedAssetUrl(assetId)` identity and session guard; everything that decides
 * which bytes are served lives here, and no caller ever supplies a path.
 */

/** The asset store's bounded read surface, structurally implemented by `ManagedAssetStore`. */
export type ManagedAssetFilePort = {
  managedAssetRoot?(): string;
  openManagedAsset(internalRelativePath: string): Promise<{
    size: number;
    modifiedMs: number;
    fileId?: string | null;
    absolutePath?: string;
    verifySha256?(expected: string): Promise<boolean>;
    stream(start: number, endInclusive: number): Readable;
    sha256(): Promise<string>;
    close(): Promise<void>;
  }>;
  managedAssetPath(internalRelativePath: string): Promise<string>;
};

export type ManagedAssetDelivery = {
  mimeType: string;
  size: number;
  /** Strong validator derived from the stored, re-verified asset digest. */
  etag: string;
  stream(start: number, endInclusive: number): Readable;
  /** Idempotent; the transport calls it on finish, error and client abort. */
  close(): Promise<void>;
};

export type ManagedAssetOpenResult =
  | { status: 'ok'; delivery: ManagedAssetDelivery }
  | { status: 'not_found' }
  | { status: 'unavailable' };

export type ByteRangePlan =
  | { kind: 'full' }
  | { kind: 'partial'; start: number; end: number }
  /** Malformed, a non-`bytes` unit, a reversed range or more than one range: 416, documented. */
  | { kind: 'invalid' }
  | { kind: 'unsatisfiable' };

export const strongAssetEtag = (sha256: string) => `"sha256-${sha256}"`;

/**
 * Plans one response from `Range` and `If-Range` (RFC 9110 §14). Exactly one range is supported:
 * `a-b`, open-ended `a-` and suffix `-n`. Multiple ranges and malformed values are refused with 416
 * and `MEDIA_RANGE_INVALID` rather than silently served as a full body (D-206). A non-matching
 * `If-Range` ignores `Range` entirely and serves the full representation, as the RFC requires.
 */
export function planByteRange(
  range: string | undefined,
  ifRange: string | undefined,
  size: number,
  etag: string,
): ByteRangePlan {
  if (range === undefined) return { kind: 'full' };
  if (ifRange !== undefined && ifRange.trim() !== etag) return { kind: 'full' };
  const unit = /^bytes=(.*)$/iu.exec(range.trim());
  if (!unit) return { kind: 'invalid' };
  const spec = (unit[1] ?? '').trim();
  if (spec.includes(',')) return { kind: 'invalid' };
  const bounded = /^([0-9]{1,15})-([0-9]{0,15})$/u.exec(spec);
  const suffix = /^-([0-9]{1,15})$/u.exec(spec);
  if (bounded) {
    const start = Number(bounded[1]);
    const last = bounded[2] === '' ? null : Number(bounded[2]);
    if (last !== null && last < start) return { kind: 'invalid' };
    if (start >= size) return { kind: 'unsatisfiable' };
    return { kind: 'partial', start, end: Math.min(last ?? size - 1, size - 1) };
  }
  if (suffix) {
    const length = Number(suffix[1]);
    if (length === 0 || size === 0) return { kind: 'unsatisfiable' };
    return { kind: 'partial', start: Math.max(0, size - length), end: size - 1 };
  }
  return { kind: 'invalid' };
}
