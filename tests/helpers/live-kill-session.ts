/** Synthetic provider only: the append-only file stands in for an external paid submission. */
import { appendFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { ADAPTER_DEFINITE_SUCCESS } from '../../packages/contracts/src/index';
import { GOOGLE_FLOW_EXPECTED_SUBMIT } from '../../apps/browser-worker/src/google-flow-surface';
import type { CountingLiveProviderSession } from '../../apps/browser-worker/src/live-session';
import type { DomProbe } from '../../apps/browser-worker/src/resolution';

export const KILL_MATRIX_PHASES = [
  'before_submit',
  'after_marker_before_submit',
  'after_submit_before_identity',
  'during_acquisition',
  'completed',
] as const;
export type KillMatrixPhase = (typeof KILL_MATRIX_PHASES)[number];

export function killMatrixSession(
  submissionsFile: string,
  pause: (phase: KillMatrixPhase) => Promise<void> = async () => undefined,
): CountingLiveProviderSession {
  const observation = {
    elementKey: 'flow_submit',
    ...GOOGLE_FLOW_EXPECTED_SUBMIT,
    stableAttributes: { 'aria-disabled': 'false' },
  };
  const probe: DomProbe = {
    probeExact: async () => [observation],
    probeDescriptor: async () => [observation],
  };
  return {
    launches: 0,
    async runGeneration(input) {
      this.launches++;
      if (!input.settings || !input.jobId) throw new Error('MATRIX_INPUT_MISSING');
      await input.onSurfaceReady([]);
      const first = await input.resolveSubmit(probe);
      if (!first.resolved) throw new Error('MATRIX_LOCATOR_NOT_RESOLVED');
      await input.beforeConsequentialAction({
        appliedSettings: input.settings,
        appliedReferences: [],
        quotedCredits: 6,
      });
      const final = await input.resolveSubmit(probe);
      if (!final.resolved) throw new Error('MATRIX_LOCATOR_NOT_RESOLVED');
      await pause('before_submit');
      await input.onConsequentialActionStarting();
      await pause('after_marker_before_submit');
      // Independent of SQLite: a killed worker cannot roll back this fake provider effect.
      appendFileSync(submissionsFile, `${input.jobId}\n`);
      await pause('after_submit_before_identity');
      const providerResultId = 'fe_id_12345678-1234-4234-8234-123456789abc';
      await input.onProviderLifecycle({ state: 'submitted', elapsedMilliseconds: 1 });
      await input.onReconciliationObservation();
      await input.onProviderLifecycle({
        state: 'processing',
        providerResultId,
        elapsedMilliseconds: 2,
      });
      await input.onProviderLifecycle({ state: 'completed', elapsedMilliseconds: 3 });
      return {
        kind: 'batch',
        outcome: ADAPTER_DEFINITE_SUCCESS,
        batchOutcome: 'completed',
        candidates: [
          {
            ordinal: 1,
            disposition: 'completed',
            providerResultId,
            failureCopy: null,
            pageSessionOrdinal: 0,
          },
        ],
        outputs: [
          {
            candidateOrdinal: 1,
            providerResultId,
            bytes: Uint8Array.from([
              0,
              0,
              0,
              24,
              0x66,
              0x74,
              0x79,
              0x70,
              0x69,
              0x73,
              0x6f,
              0x6d,
              ...createHash('sha256').update(input.jobId).digest().subarray(0, 8),
            ]),
            mimeType: 'video/mp4',
            canonicalMediaUrl: null,
          },
        ],
        diagnosticKey: 'flow.compose.result:outcome=completed',
        accepted: true,
      };
    },
  };
}
