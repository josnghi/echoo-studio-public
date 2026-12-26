/*
 * SYNTHETIC — derived from the S3 handover facts; raw files NOT verified.
 *
 * No media is read, probed or inspected: every take, report and envelope below is built through the
 * Slice 1 fixture builders (M08 / D-227 exported builders, no FFmpeg). Facts taken from the S3
 * handover (PO, 2026-11-03):
 *   - C2 = `SEG_C2_EVIDENCE_TRIM`, 132 frames at 24 fps (5.500 s) retained;
 *   - visual impact at C2 frame 34 (≈ 1.417 s), observed by a person (anchor provenance `human`);
 *   - no convincing impact transient in C2's audio, observed by a person;
 *   - C4's audio is offered only as an experimental A/B graft donor.
 * Fixture assumptions (PO decision 2026-11-03, NOT the verified original ShotSpec): the editorial
 * target is 6.000 s at 24 fps = 144 frames, so the deficit is 12 frames / 500,000 µs. C2's source is
 * modelled as exactly the retained 132 frames at `1/15360`; C4 is modelled as a technically clean
 * 5.000 s take (120 frames) with no axis evidence. If the original ShotSpec later shows another
 * target (e.g. 5.875 s), that is a separate test; 6 s is not canon.
 */
import type {
  EditorialAudioObservationV1,
  EditorialGraftDonorV1,
} from '../../../packages/contracts/src/editorial-plan';
import type { ShotIntentSnapshotRefV1 } from '../../../packages/contracts/src/production-boundary';
import type { SegmentEventAnchorV1 } from '../../../packages/contracts/src/segment-intelligence';
import {
  computeAudioObservationDigest,
  computeGraftDonorDigest,
} from '../../../packages/domain/src/editorial-plan';
import { buildSelectionProfile } from '../../../packages/domain/src/segment-candidates';
import {
  makeAnchor,
  makeIntent,
  makeProvenance,
  makeQC,
  makeSegment,
  makeShot,
  makeTake,
  type ProvenanceSpec,
  type Take,
} from './builders';

export const S3_LABEL = 'synthetic_s3_handover_raw_files_unverified' as const;
export const S3_EXPECTED = {
  requiredFrames: '144',
  requiredMicroseconds: '6000000',
  retainedFrames: '132',
  retainedMicroseconds: '5500000',
  deficitFrames: '12',
  deficitMicroseconds: '500000',
  impactFrame: '34',
  /** 34 frames × 640 ticks per frame at `1/15360`. */
  impactPTS: '21760',
  /** 34 / 24 s = 1.41666… s, rounded down to whole µs. */
  impactMicroseconds: '1416666',
} as const;

export function makeAudioObservation(
  anchor: SegmentEventAnchorV1,
  intent: ShotIntentSnapshotRefV1,
  spec: { id?: string; provenance?: ProvenanceSpec } = {},
): EditorialAudioObservationV1 {
  const body = {
    schemaVersion: 1 as const,
    observationId: spec.id ?? `aob_${anchor.anchorId}`,
    intentSnapshotDigest: intent.intentDigest,
    anchorId: anchor.anchorId,
    finding: 'no_convincing_transient' as const,
    provenance: makeProvenance(spec.provenance),
  };
  return { ...body, observationDigest: computeAudioObservationDigest(body) };
}

export function makeGraftDonor(
  anchor: SegmentEventAnchorV1,
  donor: Take,
  intent: ShotIntentSnapshotRefV1,
  spec: { id?: string; provenance?: ProvenanceSpec } = {},
): EditorialGraftDonorV1 {
  const body = {
    schemaVersion: 1 as const,
    donorId: spec.id ?? `gdn_${donor.assetId}`,
    intentSnapshotDigest: intent.intentDigest,
    recipientAnchorId: anchor.anchorId,
    donorAssetId: donor.assetId,
    donorSha256: donor.sha256,
    provenance: makeProvenance(spec.provenance),
  };
  return { ...body, donorDigest: computeGraftDonorDigest(body) };
}

export function s3Handover() {
  const intent = makeIntent({ seconds: 6 });
  const profile = buildSelectionProfile();
  const C2 = makeTake({ name: 'c2', seconds: 5.5, createdAt: '2026-11-01T09:00:00.000Z' });
  const C4 = makeTake({ name: 'c4', seconds: 5, createdAt: '2026-11-01T09:20:00.000Z' });
  const segC2 = makeSegment(C2, 'SEG_C2_EVIDENCE_TRIM');
  const segC4 = makeSegment(C4, 'SEG_C4');
  const qc = [makeQC(C2, intent), makeQC(C4, intent)];
  const shot = makeShot([C2, C4], [segC2, segC4], { choice: null });
  const impact = makeAnchor(C2, intent, {
    pts: S3_EXPECTED.impactPTS,
    kind: 'visual_impact',
    provenance: { kind: 'human' },
    id: 'anc_c2_impact',
  });
  const noTransient = makeAudioObservation(impact, intent, {
    id: 'aob_c2_no_transient',
    provenance: { kind: 'human' },
  });
  const graftC4 = makeGraftDonor(impact, C4, intent, {
    id: 'gdn_c4_audio',
    provenance: { kind: 'human' },
  });
  return { intent, profile, C2, C4, segC2, segC4, qc, shot, impact, noTransient, graftC4 };
}
