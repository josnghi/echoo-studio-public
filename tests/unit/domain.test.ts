import { describe, expect, it } from 'vitest';
import {
  assertJobTransition,
  DomainError,
  freeEstimate,
  isTerminalState,
  type ConsequentialActionPreparation,
} from '../../packages/domain/src/index';

describe('job transition invariants', () => {
  it('allows a non-billable fake job to bypass awaiting_approval', () => {
    expect(() => assertJobTransition('queued', 'running')).not.toThrow();
  });

  it('allows interrupted work to fail when bounded recovery is exhausted', () => {
    expect(() => assertJobTransition('interrupted', 'failed')).not.toThrow();
  });

  it('rejects approval bypass, unsafe interrupted transitions, and terminal mutation', () => {
    for (const [from, to] of [
      ['awaiting_approval', 'running'],
      ['interrupted', 'succeeded'],
      ['uncertain', 'queued'],
      ['succeeded', 'running'],
    ] as const) {
      try {
        assertJobTransition(from, to);
        throw new Error('Expected transition rejection');
      } catch (error) {
        expect(error).toBeInstanceOf(DomainError);
        expect((error as DomainError).code).toBe('INVALID_JOB_TRANSITION');
      }
    }
    expect(isTerminalState('manual_review')).toBe(true);
  });

  it('models preparation without creating approval or submission', () => {
    const preparation: ConsequentialActionPreparation = {
      contractVersion: 1,
      preparationId: 'preparation_demo',
      state: 'awaiting_approval',
      immutableRequestHash: '0'.repeat(64),
      estimate: freeEstimate('2026-08-21T00:00:00.000Z'),
      approvalCreated: false,
      submissionPerformed: false,
    };
    expect(preparation).toMatchObject({ approvalCreated: false, submissionPerformed: false });
  });
});
