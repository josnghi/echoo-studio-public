import type { ShotIntentSnapshotRefV1 } from '../../contracts/src/production-boundary';
import {
  SegmentIntelligenceError,
  SI_AXES,
  takeComparisonV1Schema,
  type CriteriaVectorV1,
  type SegmentCandidateV1,
  type SegmentSelectionOutcome,
  type SegmentSelectionProfileV1,
  type SegmentShotInputV1,
  type TakeComparisonV1,
} from '../../contracts/src/segment-intelligence';
import { editorSha256 } from './editor-canonical';
import {
  requiredDurationFor,
  validateIntent,
  validateSelectionProfile,
  type SegmentCandidateResult,
} from './segment-candidates';

/*
 * WS-M09D Slice 1 — D2: transparent take comparison. A fixed lexicographic order over C1…C7
 * (PO Q-D3); no weighted score and no invented cinematic number. Without Gate 2 or human evidence
 * every axis stays `UNCERTAIN`, so the best Layer 1 can say is "technical preference, review".
 *
 *   C1 eligible (CLEAN, long enough incl. handles, nothing contradicted)   true first
 *   C2 contradicted axes                                                     fewer first
 *   C3 supported axes                                                        more first
 *   C4 unresolved risks                                                      fewer first
 *   C5 clean margin in output frames                                         larger first
 *   C6 the person's current choice                                           chosen first
 *   C7 stable order: job time, candidate ordinal, candidate id               ascending
 */

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const big = (a: bigint, b: bigint) => (a < b ? -1 : a > b ? 1 : 0);

export function compareCriteria(a: CriteriaVectorV1, b: CriteriaVectorV1): number {
  return (
    Number(b.C1) - Number(a.C1) ||
    a.C2 - b.C2 ||
    b.C3 - a.C3 ||
    a.C4 - b.C4 ||
    big(BigInt(b.C5), BigInt(a.C5)) ||
    Number(b.C6) - Number(a.C6) ||
    cmp(a.C7.jobCreatedAt, b.C7.jobCreatedAt) ||
    a.C7.candidateOrdinal - b.C7.candidateOrdinal ||
    cmp(a.C7.candidateId, b.C7.candidateId)
  );
}

export const computeComparisonDigest = (
  value: Omit<TakeComparisonV1, 'comparisonDigest'> | TakeComparisonV1,
): string =>
  editorSha256(Object.fromEntries(Object.entries(value).filter(([k]) => k !== 'comparisonDigest')));

export function compareTakes(input: {
  intent: ShotIntentSnapshotRefV1;
  shot: SegmentShotInputV1;
  profile: SegmentSelectionProfileV1;
  result: SegmentCandidateResult;
}): TakeComparisonV1 {
  const intent = validateIntent(input.intent);
  const profile = validateSelectionProfile(input.profile);
  const required = requiredDurationFor(intent, profile);
  const needed = required.frames + required.handleFrames;
  const takes = new Map(input.shot.takes.map((t) => [t.assetId, t]));
  const ranking = input.result.candidates.map((c) => {
    const take = takes.get(c.assetId);
    if (!take) throw new SegmentIntelligenceError('INPUT_INVALID', [c.candidateId]);
    const frames = BigInt(c.range.outputFrames);
    const contradicted = SI_AXES.filter((a) => c.axes[a] === 'CONTRADICTED').length;
    const reasons: string[] = [];
    if (c.technical.status !== 'CLEAN')
      reasons.push('technical_not_clean', c.technical.status.toLowerCase());
    if (frames < needed) reasons.push('too_short');
    if (contradicted) reasons.push('axis_contradicted');
    const criteria: CriteriaVectorV1 = {
      C1: reasons.length === 0,
      C2: contradicted,
      C3: SI_AXES.filter((a) => c.axes[a] === 'SUPPORTED').length,
      C4: c.risks.length,
      C5: String(frames - needed),
      C6: input.shot.choiceAssetId === c.assetId,
      C7: {
        jobCreatedAt: take.jobCreatedAt,
        candidateOrdinal: take.candidateOrdinal,
        candidateId: c.candidateId,
      },
    };
    return { candidateId: c.candidateId, eligible: criteria.C1, criteria, reasons };
  });
  ranking.sort((a, b) => compareCriteria(a.criteria, b.criteria));
  const body = {
    schemaVersion: 1 as const,
    intentSnapshotDigest: intent.intentDigest,
    profile: {
      profileId: profile.profileId,
      profileVersion: profile.profileVersion,
      profileDigest: profile.profileDigest,
    },
    required: {
      microseconds: String(required.microseconds),
      frames: String(required.frames),
      fps: required.fps,
      handleFrames: String(required.handleFrames),
    },
    candidates: input.result.candidates,
    excludedTakes: input.result.excludedTakes,
    ranking,
  };
  return validateTakeComparison({ ...body, comparisonDigest: computeComparisonDigest(body) });
}

export function validateTakeComparison(value: unknown): TakeComparisonV1 {
  const parsed = takeComparisonV1Schema.safeParse(value);
  if (!parsed.success) throw new SegmentIntelligenceError('INPUT_INVALID');
  if (computeComparisonDigest(parsed.data) !== parsed.data.comparisonDigest)
    throw new SegmentIntelligenceError('DIGEST_MISMATCH');
  return parsed.data;
}

/** The selection outcome depends on the comparison alone (never on a timeline target). */
export function selectionOutcome(
  comparison: TakeComparisonV1,
  profile: SegmentSelectionProfileV1,
): { outcome: SegmentSelectionOutcome; winner: SegmentCandidateV1 | null } {
  if (!comparison.candidates.length && !comparison.excludedTakes.length)
    return { outcome: 'NO_DECISION', winner: null };
  const top = comparison.ranking[0];
  if (!top?.eligible) return { outcome: 'INSUFFICIENT_FOOTAGE', winner: null };
  const winner = comparison.candidates.find((c) => c.candidateId === top.candidateId);
  if (!winner) throw new SegmentIntelligenceError('INPUT_INVALID', [top.candidateId]);
  return {
    outcome: profile.requiredAxes.every((a) => winner.axes[a] === 'SUPPORTED')
      ? 'SEMANTICALLY_SUPPORTED_REVIEW'
      : 'TECHNICAL_PREFERENCE_REVIEW',
    winner,
  };
}
