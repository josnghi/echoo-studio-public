import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DeterministicFakeAdapter } from '../../packages/adapters/src/index';
import { EchooApplication } from '../../packages/application/src/index';
import { ManagedAssetStore } from '../../packages/asset-store/src/index';
import {
  APPROVAL_REQUEST_TTL_MILLISECONDS,
  APPROVAL_SYSTEM_EXPIRY_PRINCIPAL,
  newClientRequestId,
} from '../../packages/contracts/src/index';
import type { ApprovalRequestView } from '../../packages/contracts/src/index';
import { SqliteStore } from '../../packages/persistence/src/index';
import { FakeWorker } from '../../apps/worker/src/worker';
import { FakeClock } from '../helpers/runtime';

/**
 * M03G. The approval-expiry sweep has a caller (KI-106).
 *
 * `expireOverdue` moved overdue pending requests to `expired` and was tested on an injectable
 * clock, and nothing ran it. A prepared request therefore stayed `pending` past its own expiry
 * date: the inbox showed it as answerable, and no route existed to move it — correctly, because
 * expiry is not a human decision and a route would let a caller retire a request someone still has
 * to answer.
 *
 * It is now the third control-plane sweep on the worker poll, beside lease recovery and deadline
 * enforcement, and these tests drive the **loop** rather than the sweep so that "it has a caller" is
 * the thing being asserted.
 */
describe('approval expiry sweep on the worker poll', () => {
  const cleanups: Array<() => void> = [];
  afterEach(() => {
    for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  });

  async function seeded() {
    const root = mkdtempSync(path.join(tmpdir(), 'echoo-approval-sweep-'));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    const clock = new FakeClock();
    const store = new SqliteStore(path.join(root, 'echoo.sqlite'), clock);
    cleanups.push(() => store.close());
    const application = new EchooApplication(store);
    const project = await application.projectsCreate('Expiry sweep project');
    const profile = await application.kocProfilesCreate({
      projectId: project.id,
      profileName: 'Expiry channel',
      platform: 'TikTok',
      language: 'vi',
      aspectRatio: '9:16',
      speakingVoice: 'Warm and direct',
      targetAudience: 'Vietnamese women 20-30',
      channelTopics: ['skincare'],
      tone: 'Friendly',
      callToAction: 'Follow for more',
      brandRules: ['No medical claims'],
      prohibitedClaims: ['Cures acne'],
    });
    const script = await application.kocScriptsCreate({
      projectId: project.id,
      profileId: profile.id,
      title: 'Expiry script',
      brief: 'Introduce the bottle and show it in use',
      burnSubtitles: false,
      scenes: [{ order: 1, description: 'Scene 1 action', durationSeconds: 5 }],
      referenceIds: [],
    });
    const report = await application.preflightRun(script.id);
    const worker = new FakeWorker(
      store,
      new ManagedAssetStore(path.join(root, 'assets')),
      new DeterministicFakeAdapter({ stepDelayMilliseconds: 0 }),
      { owner: 'expiry-worker', leaseMilliseconds: 60_000 },
    );

    const prepare = async (): Promise<ApprovalRequestView> =>
      application.approvalsPrepare({
        scriptId: script.id,
        kind: 'paid_generation',
        summary: {
          scriptRevision: report.scriptRevision,
          profileRevision: report.profileRevision,
          sceneCount: 1,
          referenceCount: 0,
          capabilityCount: report.requiredCapabilities.length,
          estimatedCredits: report.estimatedCredits,
          preflightVerdict: report.verdict,
          preflightReportId: report.id,
        },
      });

    return { root, clock, store, application, script, report, worker, prepare };
  }

  // ---------------------------------------------------------------- AC 1

  it('expires an overdue request from the loop, with no direct call to the sweep', async () => {
    const { clock, store, worker, prepare } = await seeded();
    const request = await prepare();
    expect(store.getApprovalRequest(request.id)?.state).toBe('pending');

    clock.advance(APPROVAL_REQUEST_TTL_MILLISECONDS + 1);
    // The only thing this test calls is the poll. Nothing in it names the sweep, so if the caller
    // is removed the assertion below is what fails.
    await worker.processOne();

    const expired = store.getApprovalRequest(request.id);
    expect(expired?.state).toBe('expired');
    expect(expired?.decidedBy, 'a clock is never a person').toBe(APPROVAL_SYSTEM_EXPIRY_PRINCIPAL);
    expect(store.listApprovalDecisions(request.id)).toMatchObject([
      { fromState: 'pending', toState: 'expired', decidedBy: APPROVAL_SYSTEM_EXPIRY_PRINCIPAL },
    ]);
  });

  // ---------------------------------------------------------------- AC 2

  it('changes nothing further however many times the loop runs', async () => {
    const { clock, store, worker, prepare } = await seeded();
    const request = await prepare();
    clock.advance(APPROVAL_REQUEST_TTL_MILLISECONDS + 1);
    await worker.processOne();

    const afterFirst = store.getApprovalRequest(request.id);
    const decisionsAfterFirst = store.listApprovalDecisions(request.id);
    const auditsAfterFirst = store.auditCount('approvals_decide');

    for (const pass of [1, 2, 3, 4]) {
      // The clock keeps moving, so each pass is a genuinely new moment rather than a repeat of the
      // same one. An expiry that were not idempotent would write a second decision row here.
      clock.advance(APPROVAL_REQUEST_TTL_MILLISECONDS);
      await worker.processOne();
      expect(store.getApprovalRequest(request.id), `pass ${String(pass)}`).toEqual(afterFirst);
      expect(store.listApprovalDecisions(request.id)).toEqual(decisionsAfterFirst);
    }
    expect(store.auditCount('approvals_decide')).toBe(auditsAfterFirst);
    expect(afterFirst?.revision, 'exactly one transition happened').toBe(2);
  });

  // ---------------------------------------------------------------- AC 3

  it('leaves a request that is not yet overdue untouched', async () => {
    const { clock, store, worker, prepare } = await seeded();
    const request = await prepare();
    const before = store.getApprovalRequest(request.id);

    // Positive control for the sweep being present and running: the same loop, one tick short of
    // the expiry, must leave the row exactly as it was.
    clock.advance(APPROVAL_REQUEST_TTL_MILLISECONDS - 1);
    await worker.processOne();
    expect(store.getApprovalRequest(request.id)).toEqual(before);
    expect(store.listApprovalDecisions(request.id)).toEqual([]);

    // And one tick later the same loop does move it, so the assertion above is about the deadline
    // rather than about a sweep that never runs.
    clock.advance(2);
    await worker.processOne();
    expect(store.getApprovalRequest(request.id)?.state).toBe('expired');
  });

  it('sweeps every overdue request in the same pass that claims a job', async () => {
    const { clock, store, application, script, worker, prepare } = await seeded();
    const first = await prepare();
    const second = await prepare();
    // A job in the queue too, so the poll is doing its ordinary work in the same pass rather than
    // being a sweep and nothing else.
    const workflow = await application.kocScriptsBuildWorkflow(script.id);
    const job = await application.fakeJobsEnqueue(workflow, {
      clientRequestId: newClientRequestId(),
    });

    clock.advance(APPROVAL_REQUEST_TTL_MILLISECONDS + 1);
    expect(await worker.processOne(), 'the poll claimed the queued job').toBe(true);

    expect(store.getApprovalRequest(first.id)?.state).toBe('expired');
    expect(store.getApprovalRequest(second.id)?.state).toBe('expired');
    expect(store.getJob(job.id)?.state).toBe('succeeded');
  });
});
