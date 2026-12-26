import { describe, expect, it } from 'vitest';
import { projectStudioJob, studioJobLabels } from '../../packages/contracts/src/studio-lifecycle';

const candidate = (
  disposition: 'completed' | 'provider_failed' | 'rejected_provider' | 'uncertain',
  usable = false,
) => ({ disposition, usable });

describe('shared Studio lifecycle projection', () => {
  it.each([
    [{ state: 'queued' }, 'queued', true],
    [{ state: 'interrupted' }, 'preparing', true],
    [{ state: 'running', checkpointPhase: 'prepared' }, 'preparing', true],
    [{ state: 'running', checkpointPhase: 'external_side_effect_started' }, 'generating', true],
    [{ state: 'running', step: 'waiting_provider' }, 'generating', true],
    [{ state: 'running', step: 'downloading' }, 'receiving', true],
    [{ state: 'running', step: 'recording_result' }, 'receiving', true],
    [{ state: 'awaiting_approval' }, 'attention', false],
    [{ state: 'waiting_for_user', terminal: false }, 'attention', false],
    [
      { state: 'succeeded', candidates: [candidate('completed', true)], requestedOutputCount: 1 },
      'completed',
      false,
    ],
    [
      {
        state: 'succeeded',
        candidates: [candidate('completed', true), candidate('rejected_provider')],
        requestedOutputCount: 2,
      },
      'partial',
      false,
    ],
    [{ state: 'failed', candidates: [candidate('rejected_provider')] }, 'refused', false],
    [{ state: 'failed', candidates: [candidate('provider_failed')] }, 'failed', false],
    [{ state: 'cancelled' }, 'cancelled', false],
    [{ state: 'unknown' }, 'unknown', false],
    [{ state: 'manual_review' }, 'unknown', false],
    [{ state: 'succeeded', candidates: [candidate('uncertain')] }, 'unknown', false],
  ] as const)('maps %j to %s', (input, status, moving) => {
    expect(projectStudioJob(input)).toEqual({ status, moving });
  });

  it('has one bilingual label for every projected status', () => {
    expect(Object.keys(studioJobLabels).sort()).toEqual([
      'attention',
      'cancelled',
      'completed',
      'failed',
      'generating',
      'partial',
      'preparing',
      'queued',
      'receiving',
      'refused',
      'unknown',
    ]);
  });
});
