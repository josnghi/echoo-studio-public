/*
 * The discovery report §9.1 scenario (illustrative, not observed media): one shot needs 6 s at
 * 24 fps (144 frames), timebase 1/15360 (640 ticks per frame).
 *   A — 8 s, Pass 0 freeze 7.25–8 s (a proven defective ending)  → clean [0, 111360) = 174 frames
 *   B — 6 s, no finding; generated from materials with an M09B location change → input risk only
 *   C — 7 s, no finding; action fidelity unknown (nothing evaluates action)
 */
import type { SegmentSelectionProfileV1 } from '../../../packages/contracts/src/segment-intelligence';
import { buildSelectionProfile } from '../../../packages/domain/src/segment-candidates';
import { makeIntent, makeQC, makeSegment, makeShot, makeTake, sha } from './builders';

export function scenario(options: { seconds?: number; profile?: SegmentSelectionProfileV1 } = {}) {
  const intent = makeIntent({ seconds: options.seconds ?? 6 });
  const profile = options.profile ?? buildSelectionProfile();
  const A = makeTake({ name: 'a', seconds: 8, createdAt: '2026-11-01T09:00:00.000Z' });
  const B = makeTake({ name: 'b', seconds: 6, createdAt: '2026-11-01T09:05:00.000Z' });
  const C = makeTake({ name: 'c', seconds: 7, createdAt: '2026-11-01T09:10:00.000Z' });
  const segA = makeSegment(A, 'seg_a');
  const segB = makeSegment(B, 'seg_b');
  const segC = makeSegment(C, 'seg_c');
  const qc = [
    makeQC(A, intent, {
      freeze: 'lavfi.freezedetect.freeze_start: 7.25\nlavfi.freezedetect.freeze_end: 8',
    }),
    makeQC(B, intent),
    makeQC(C, intent),
  ];
  const materialRisks = [
    {
      assetId: B.assetId,
      planDigest: sha('m09b_plan'),
      code: 'LOCATION_ASSET_CHANGES_IN_SCENE' as const,
    },
  ];
  const shot = makeShot([A, B, C], [segA, segB, segC], { choice: null });
  return { intent, profile, A, B, C, segA, segB, segC, qc, materialRisks, shot };
}
