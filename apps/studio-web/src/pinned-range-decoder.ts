import { z } from 'zod';
import type { EditorLibraryShotView } from '../../../packages/loopback-transport/src/contracts/index';
import type { HistoricalRanges } from './footage-model';
const snapshotSchema = z.object({
  source_id: z.string().min(1),
  in_pts: z.string().regex(/^\d+$/u),
  out_pts: z.string().regex(/^\d+$/u),
  timebase_num: z.number().int().positive().safe(),
  timebase_den: z.number().int().positive().safe(),
});
/** The only SQL snapshot decoder. Malformed or missing pins stay unresolved. */
export function decodePinnedRange(
  snapshot: unknown,
  takes: EditorLibraryShotView['takes'],
  assetsBySource: Readonly<Record<string, string>> = {},
): HistoricalRanges[string] | null {
  const result = snapshotSchema.safeParse(snapshot);
  if (!result.success || BigInt(result.data.out_pts) <= BigInt(result.data.in_pts)) return null;
  const row = result.data;
  const take = takes.find((t) => t.source?.sourceId === row.source_id);
  const assetId = take?.assetId ?? assetsBySource[row.source_id];
  return assetId
    ? {
        assetId,
        inPTS: row.in_pts,
        outPTS: row.out_pts,
        timebase: { num: row.timebase_num, den: row.timebase_den },
      }
    : null;
}
