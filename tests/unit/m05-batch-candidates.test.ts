import { describe, expect, it } from 'vitest';
import {
  aggregateBatchOutcome,
  usableCandidateCount,
  CANDIDATE_COMPLETED,
  CANDIDATE_PROVIDER_FAILED,
  CANDIDATE_REJECTED_PROVIDER,
  CANDIDATE_UNCERTAIN,
} from '../../packages/contracts/src/index';

/**
 * §3 of the M05 attribution prompt, one row of the table at a time.
 *
 * A batch job is candidate generation. An x2 returning one good output and one failure is ordinary —
 * the Product Owner has run Flow by hand for months and sees it regularly — and the model Echoo had
 * could express neither that outcome nor the fact that it happened.
 */
describe('the batch aggregate', () => {
  it('is completed only when every candidate completed', () => {
    expect(
      aggregateBatchOutcome({
        requestedCandidateCount: 2,
        dispositions: [CANDIDATE_COMPLETED, CANDIDATE_COMPLETED],
      }),
    ).toBe('completed');
  });

  it('is partial success when some completed and the rest failed explicitly', () => {
    expect(
      aggregateBatchOutcome({
        requestedCandidateCount: 4,
        dispositions: [
          CANDIDATE_COMPLETED,
          CANDIDATE_PROVIDER_FAILED,
          CANDIDATE_COMPLETED,
          CANDIDATE_COMPLETED,
        ],
      }),
    ).toBe('partial_success');
  });

  it('is failed when nothing completed and every failure is explicit', () => {
    expect(
      aggregateBatchOutcome({
        requestedCandidateCount: 2,
        dispositions: [CANDIDATE_PROVIDER_FAILED, CANDIDATE_REJECTED_PROVIDER],
      }),
    ).toBe('failed');
  });

  it('is uncertain when any candidate was not observed', () => {
    expect(
      aggregateBatchOutcome({
        requestedCandidateCount: 2,
        dispositions: [CANDIDATE_COMPLETED, CANDIDATE_UNCERTAIN],
      }),
    ).toBe('uncertain');
  });

  /**
   * The two boundaries that do not move. Fewer **usable outputs** than requested is terminal, but a
   * slot with no disposition at all is a slot nobody read; and more outputs than the job asked for
   * is somebody else's generation in the same grid.
   */
  it('refuses a batch that is not fully accounted for, in either direction', () => {
    expect(
      aggregateBatchOutcome({
        requestedCandidateCount: 2,
        dispositions: [CANDIDATE_COMPLETED],
      }),
    ).toBe('uncertain');
    expect(
      aggregateBatchOutcome({
        requestedCandidateCount: 2,
        dispositions: [CANDIDATE_COMPLETED, CANDIDATE_COMPLETED, CANDIDATE_COMPLETED],
      }),
    ).toBe('uncertain');
    // The positive control beside them: exactly the requested number, and it aggregates normally.
    expect(
      aggregateBatchOutcome({
        requestedCandidateCount: 2,
        dispositions: [CANDIDATE_COMPLETED, CANDIDATE_PROVIDER_FAILED],
      }),
    ).toBe('partial_success');
  });

  it('counts one usable output as one usable output', () => {
    expect(usableCandidateCount([CANDIDATE_COMPLETED, CANDIDATE_PROVIDER_FAILED])).toBe(1);
    expect(usableCandidateCount([CANDIDATE_PROVIDER_FAILED, CANDIDATE_UNCERTAIN])).toBe(0);
  });
});
