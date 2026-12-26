import { fork, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  LIVE_ACTION_ATTEMPT_DEADLINE_MILLISECONDS,
  LIVE_RELEASE_OUTCOME_UNCERTAIN,
} from '../../packages/contracts/src/index';
import { LiveExecutionApplication, EchooApplication } from '../../packages/application/src/index';
import { SqliteStore } from '../../packages/persistence/src/index';
import { ManagedAssetStore } from '../../packages/asset-store/src/index';
import { LiveGoogleFlowWorker } from '../../apps/browser-worker/src/live-worker';
import { injectedChromeBroker } from '../helpers/live-ownership';
import { liveEngineTestKit } from '../helpers/live-engine';
import { FakeClock } from '../helpers/runtime';
import { KILL_MATRIX_PHASES, killMatrixSession } from '../helpers/live-kill-session';

const kit = liveEngineTestKit();
const children = new Set<ChildProcess>();
afterEach(async () => {
  for (const child of children) {
    if (child.exitCode !== null || child.signalCode !== null) continue;
    const exited = once(child, 'exit');
    child.kill('SIGKILL');
    await exited;
  }
  children.clear();
  kit.cleanup();
});

describe('KI-225 real process kill / restart with a lost enqueue response (offline)', () => {
  it.each(KILL_MATRIX_PHASES)(
    '%s never duplicates a committed job or paid effect',
    async (phase) => {
      const clock = new FakeClock();
      const h = kit.harness(clock);
      kit.promoteLiveSubmitLocator(h.store);
      const prepared = await kit.preparedLiveJob(h, `Kill ${phase}`, {
        authorizedCreditBudget: 10,
      });
      writeFileSync(
        path.join(h.root, 'enqueue-input.json'),
        JSON.stringify({ request: prepared.enqueueRequest, runtimeTruth: h.runtimeTruth }),
      );
      const child = fork(
        path.resolve('tests/helpers/live-kill-worker.ts'),
        [h.root, clock.now().toISOString(), phase],
        { execArgv: ['--import', 'tsx'], stdio: ['ignore', 'ignore', 'pipe', 'ipc'] },
      );
      children.add(child);
      let stderr = '';
      child.stderr?.on('data', (chunk: Buffer) => {
        stderr += chunk.toString();
      });
      const barrier = await new Promise<{ jobId: string }>((resolve, reject) => {
        child.once('error', reject);
        child.once('exit', () => reject(new Error(`Worker exited before ${phase}: ${stderr}`)));
        child.on('message', (message: { type: string; phase?: string; jobId: string }) => {
          if (message.type === 'barrier' && message.phase === phase) resolve(message);
          else reject(new Error(`Worker did not reach ${phase}: ${JSON.stringify(message)}`));
        });
      });
      const exited = once(child, 'exit');
      child.kill('SIGKILL');
      await exited;
      children.delete(child);
      const jobId = barrier.jobId;
      const submissions = path.join(h.root, 'fake-submissions.txt');
      const effects = () =>
        existsSync(submissions) ? readFileSync(submissions, 'utf8').trim().split('\n') : [];
      const expectedEffects =
        phase === 'before_submit' || phase === 'after_marker_before_submit' ? [] : [jobId];
      expect(effects()).toEqual(expectedEffects);
      const executionId = h.store.getProviderExecution(jobId)?.id;
      const reservation = h.store.getLiveGenerationReservation(jobId);
      const phases = h.store.liveExposureFacts(jobId).phases;
      if (phase === 'before_submit') {
        // Surface readiness writes generic `progress`. D-069/KI-103 deliberately
        // treats that phase as ambiguous after a crash, even before this fake submits.
        expect(phases.at(-1)).toBe('progress');
        expect(phases).not.toContain('external_side_effect_started');
      } else expect(phases).toContain('external_side_effect_started');
      expect(executionId).toBeDefined();
      expect(reservation?.approvalRequestId).toBe(prepared.approval.id);
      expect(h.store.listProviderResults(jobId)).toHaveLength(
        phase === 'during_acquisition' || phase === 'completed' ? 1 : 0,
      );
      if (phase === 'during_acquisition') {
        expect(h.store.listProviderResults(jobId)[0]?.assetId).toBeNull();
        expect(h.store.listAssets()).toHaveLength(0);
      }
      h.close();
      // New connection + application instance; only the injectable clock advances, no sleep or SQL edits.
      clock.advance(LIVE_ACTION_ATTEMPT_DEADLINE_MILLISECONDS * 4 + 1);
      const reopened = new SqliteStore(path.join(h.root, 'echoo.sqlite'), clock);
      try {
        const live = new LiveExecutionApplication(reopened, h.runtimeTruth);
        const assets = new ManagedAssetStore(path.join(h.root, 'assets'));
        const application = new EchooApplication(reopened, assets, h.runtimeTruth);
        expect(reopened.recoverExpired('corr_matrix_restart')).toBe(phase === 'completed' ? 0 : 1);
        const recovered = reopened.getJob(jobId);
        if (phase === 'completed') {
          expect(recovered?.state).toBe('succeeded');
          expect(reopened.requestLedgerForTesting(jobId)[0]?.state).toBe('succeeded');
          expect(reopened.listProviderResults(jobId)[0]?.assetId).toBeTruthy();
        } else {
          expect(recovered?.state).toBe('uncertain');
          expect(recovered?.error?.code).toBe('RECOVERY_CHECKPOINT_AMBIGUOUS');
          expect(reopened.requestLedgerForTesting(jobId)[0]?.state).toBe('uncertain');
          expect((await application.studioJobRetryPlan(jobId))?.degrade).toBe('not_retryable');
          await expect(
            live.liveAuthorizationRelease({ jobId }, { origin: 'studio' }),
          ).rejects.toMatchObject({ code: LIVE_RELEASE_OUTCOME_UNCERTAIN });
        }
        // Client's ACK was lost: resend the identical immutable request, twice, after restart.
        for (let replay = 0; replay < 2; replay++) {
          expect(
            await live.liveJobsEnqueue(prepared.enqueueRequest, { origin: 'studio' }),
          ).toMatchObject({ id: jobId, state: recovered?.state });
        }
        await expect(
          live.liveJobsEnqueue(
            {
              ...prepared.enqueueRequest,
              intent: { ...prepared.enqueueRequest.intent, prompt: 'Changed after restart' },
            },
            { origin: 'studio' },
          ),
        ).rejects.toMatchObject({ code: 'CLIENT_REQUEST_DIGEST_MISMATCH' });
        expect(reopened.listJobs({ limit: 100 }).map((job) => job.id)).toEqual([jobId]);
        const replacement = killMatrixSession(submissions);
        const providerCapability = h.runtimeTruth.providerCapabilities[0];
        if (!providerCapability) throw new Error('MATRIX_CAPABILITY_MISSING');
        await new LiveGoogleFlowWorker(reopened, assets, replacement, {
          owner: 'replacement-worker',
          leaseMilliseconds: LIVE_ACTION_ATTEMPT_DEADLINE_MILLISECONDS * 4,
          cdpBroker: injectedChromeBroker(reopened, 'replacement-worker'),
          providerCapability,
        }).processOne();
        expect(replacement.launches).toBe(0);
        expect(reopened.getJob(jobId)?.state).toBe(recovered?.state);
        expect(effects()).toEqual(expectedEffects);
        expect(reopened.getProviderExecution(jobId)?.id).toBe(executionId);
        expect(reopened.getLiveGenerationReservation(jobId)).toEqual(reservation);
        expect(reopened.tableCounts().live_job_authorizations).toBe(1);
        expect(reopened.listAssets()).toHaveLength(phase === 'completed' ? 1 : 0);
      } finally {
        reopened.close();
      }
    },
    20_000,
  );
});
