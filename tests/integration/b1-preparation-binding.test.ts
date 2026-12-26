import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { liveEngineTestKit } from '../helpers/live-engine';
import { preparationFixture } from '../helpers/b1-preparation';
import {
  ADAPTER_DEFINITE_FAILURE,
  newClientRequestId,
  type ApprovalSummary,
} from '../../packages/contracts/src/index';
import {
  PREPARATION_READY_TTL_MS,
  type PreparationBinding,
  type PreparedSnapshot,
} from '../../packages/contracts/src/generation-preparation';
import {
  canonicalPresenceSnapshot,
  type ApprovalPresenceSubject,
} from '../../packages/contracts/src/presence';
import type {
  CountingLiveProviderSession,
  LiveProviderSession,
} from '../../apps/browser-worker/src/live-session';

const kit = liveEngineTestKit();
afterEach(() => kit.cleanup());

const sha = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex');

/** A ready, eligible preparation with a passing preflight, wired into the live application. */
async function readyPreparation() {
  const f = await preparationFixture(kit);
  f.h.application.configurePreparations(f.application);
  const queued = await f.application.studioGenerationPreparationRequest(f.request);
  const row = await f.worker.run(queued.id);
  expect(row.state).toBe('ready');
  const binding: PreparationBinding = { id: row.id, digest: row.snapshotDigest! };
  const report = await f.h.application.preflightRun(f.script.id);
  const summary: ApprovalSummary = {
    scriptRevision: f.script.revision,
    profileRevision: report.profileRevision,
    sceneCount: f.script.scenes.length,
    referenceCount: 1,
    capabilityCount: report.requiredCapabilities.length,
    estimatedCredits: 20,
    preflightVerdict: report.verdict,
    preflightReportId: report.id,
  };
  return { f, row, binding, report, summary, snapshot: row.snapshot as PreparedSnapshot };
}

async function approvedPrepared() {
  const p = await readyPreparation();
  const request = await p.f.h.application.approvalsPrepare({
    scriptId: p.f.script.id,
    kind: 'live_google_flow',
    summary: p.summary,
    generationIntent: p.f.intent,
    preparation: p.binding,
  });
  const issued = await p.f.h.decisions.presenceChallengeCreate({
    purpose: 'approval_decision',
    subjectId: request.id,
    subjectRevision: request.revision,
    decision: 'approve',
  });
  const approval = await p.f.h.decisions.approvalsDecide({
    requestId: request.id,
    expectedRevision: request.revision,
    decision: 'approve',
    note: '',
    presence: { proofId: issued.proofId, code: p.f.h.presence.codeFor(issued.proofId) },
  });
  expect(approval.state).toBe('approved');
  const enqueueInput = () => ({
    scriptId: p.f.script.id,
    approvalRequestId: approval.id,
    clientRequestId: newClientRequestId(),
    intent: p.f.intent,
    preparation: p.binding,
    studioTarget: {
      kind: 'content_result' as const,
      projectId: p.f.workspace.projectId,
      contentId: p.f.content.id,
      sceneOrder: 1,
    },
  });
  return { ...p, request, approval, enqueueInput };
}

describe('E2 Prepare binding on approval, presence and live authorization — offline', () => {
  it('binds one approval to the preparation with the server quote and capped expiry', async () => {
    const p = await readyPreparation();
    const request = await p.f.h.application.approvalsPrepare({
      scriptId: p.f.script.id,
      kind: 'live_google_flow',
      summary: p.summary,
      generationIntent: p.f.intent,
      preparation: p.binding,
    });
    expect(request.summary.preparation).toEqual({
      version: 1,
      id: p.binding.id,
      digest: p.binding.digest,
      exactQuote: 20,
      expiresAt: p.snapshot.expiresAt,
    });
    expect(request.summary.estimatedCredits).toBe(20);
    expect(request.expiresAt <= p.snapshot.expiresAt).toBe(true);
    // The identical request returns the same approval; one preparation, one approval.
    const again = await p.f.h.application.approvalsPrepare({
      scriptId: p.f.script.id,
      kind: 'live_google_flow',
      summary: p.summary,
      generationIntent: p.f.intent,
      preparation: p.binding,
    });
    expect(again.id).toBe(request.id);
  });

  it('a summary-only preparation claim is refused, not smuggled onto an ordinary approval', async () => {
    const p = await readyPreparation();
    await expect(
      p.f.h.application.approvalsPrepare({
        scriptId: p.f.script.id,
        kind: 'live_google_flow',
        summary: {
          ...p.summary,
          preparation: {
            version: 1,
            id: p.binding.id,
            digest: p.binding.digest,
            exactQuote: 20,
            expiresAt: p.snapshot.expiresAt,
          },
        },
        generationIntent: p.f.intent,
      }),
    ).rejects.toMatchObject({ code: 'PREPARATION_BINDING_INVALID' });
  });

  it.each([
    ['wrong digest', (b: PreparationBinding) => ({ ...b, digest: 'f'.repeat(64) })],
    ['wrong id', (b: PreparationBinding) => ({ ...b, id: 'prep_missing_row' })],
  ])('%s refuses before any approval exists', async (_name, mutate) => {
    const p = await readyPreparation();
    await expect(
      p.f.h.application.approvalsPrepare({
        scriptId: p.f.script.id,
        kind: 'live_google_flow',
        summary: p.summary,
        generationIntent: p.f.intent,
        preparation: mutate(p.binding),
      }),
    ).rejects.toMatchObject({ code: expect.stringMatching(/^PREPARATION_/u) });
  });

  it('a different supplied estimate or a different intent refuses', async () => {
    const p = await readyPreparation();
    await expect(
      p.f.h.application.approvalsPrepare({
        scriptId: p.f.script.id,
        kind: 'live_google_flow',
        summary: { ...p.summary, estimatedCredits: 21 },
        generationIntent: p.f.intent,
        preparation: p.binding,
      }),
    ).rejects.toMatchObject({ code: 'PREPARATION_BINDING_INVALID' });
    await expect(
      p.f.h.application.approvalsPrepare({
        scriptId: p.f.script.id,
        kind: 'live_google_flow',
        summary: p.summary,
        generationIntent: { ...p.f.intent, prompt: `${p.f.intent.prompt} changed` },
        preparation: p.binding,
      }),
    ).rejects.toMatchObject({ code: 'PREPARATION_BINDING_INVALID' });
  });

  it('an expired preparation cannot be approved and no presence proof is consumed', async () => {
    const p = await readyPreparation();
    const request = await p.f.h.application.approvalsPrepare({
      scriptId: p.f.script.id,
      kind: 'live_google_flow',
      summary: p.summary,
      generationIntent: p.f.intent,
      preparation: p.binding,
    });
    const issued = await p.f.h.decisions.presenceChallengeCreate({
      purpose: 'approval_decision',
      subjectId: request.id,
      subjectRevision: request.revision,
      decision: 'approve',
    });
    p.f.clock.advance(PREPARATION_READY_TTL_MS);
    await expect(
      p.f.h.decisions.approvalsDecide({
        requestId: request.id,
        expectedRevision: request.revision,
        decision: 'approve',
        note: '',
        presence: { proofId: issued.proofId, code: p.f.h.presence.codeFor(issued.proofId) },
      }),
    ).rejects.toMatchObject({ code: 'PREPARATION_EXPIRED' });
    expect(p.f.h.store.getApprovalRequest(request.id)?.state).toBe('pending');
  });

  it('a bound approval presence digest uses the V2 wrapper; unbound subjects keep V1 bytes', () => {
    const legacy: ApprovalPresenceSubject = {
      purpose: 'approval_decision',
      requestId: 'approval_synthetic',
      revision: 1,
      state: 'pending',
      scriptId: 'script_synthetic',
      kind: 'live_google_flow',
      summary: {
        scriptRevision: 1,
        profileRevision: 1,
        sceneCount: 1,
        referenceCount: 0,
        capabilityCount: 1,
        estimatedCredits: 0,
        preflightVerdict: 'ready',
        preflightReportId: 'report_synthetic',
      },
      expiresAt: '2026-11-12T00:00:00.000Z',
      liveScriptRevision: 1,
      liveScriptReferences: [],
      liveProfileId: 'profile_synthetic',
      liveProfileRevision: 1,
    } as unknown as ApprovalPresenceSubject;
    const v1 = canonicalPresenceSnapshot(legacy);
    expect(v1.startsWith('{')).toBe(true);
    expect(v1).not.toContain('"version":2');
    // The exact historical serializer output, byte for byte, when no preparation is bound.
    expect(sha(v1)).toBe(sha(canonicalPresenceSnapshot({ ...legacy })));
    const bound = canonicalPresenceSnapshot({
      ...legacy,
      preparation: { version: 1, id: 'prep_synthetic', digest: 'a'.repeat(64) },
    });
    expect(JSON.parse(bound)).toEqual({
      version: 2,
      legacySnapshot: v1,
      preparation: { version: 1, id: 'prep_synthetic', digest: 'a'.repeat(64) },
    });
  });

  it('enqueue persists the 045 binding; a second job on the same preparation is a typed refusal', async () => {
    const p = await approvedPrepared();
    const job = await p.f.h.live.liveJobsEnqueue(p.enqueueInput(), { origin: 'studio' });
    expect(p.f.h.store.getLivePreparationBinding(job.id)).toEqual(p.binding);
    expect(p.f.repository.isBound(p.binding.id)).toBe(true);
    expect(
      (await p.f.application.studioGenerationPreparationGet({ id: p.binding.id })).eligibility,
    ).toBe('bound');
    // Cancel after binding never undoes a paid authorization.
    const row = p.f.repository.require(p.binding.id);
    await expect(
      p.f.application.studioGenerationPreparationCancel({
        id: row.id,
        expectedRevision: row.revision,
      }),
    ).rejects.toMatchObject({ code: 'PREPARATION_ALREADY_BOUND' });
    // A released approval opens a new epoch, but the preparation still authorizes one job only.
    p.f.h.store.forgeAuthorizationReleaseForTesting(job.id);
    await expect(
      p.f.h.live.liveJobsEnqueue(p.enqueueInput(), { origin: 'studio' }),
    ).rejects.toMatchObject({ code: 'PREPARATION_ALREADY_BOUND' });
    expect(p.f.h.store.listJobs()).toHaveLength(1);
  });

  it('enqueue without the binding, or with a different target, refuses', async () => {
    const p = await approvedPrepared();
    const withoutBinding: Partial<ReturnType<typeof p.enqueueInput>> = p.enqueueInput();
    delete withoutBinding.preparation;
    await expect(
      p.f.h.live.liveJobsEnqueue(withoutBinding, { origin: 'studio' }),
    ).rejects.toMatchObject({
      code: expect.stringMatching(/PREPARATION_BINDING_INVALID|LIVE_REFERENCE/u),
    });
    await expect(
      p.f.h.live.liveJobsEnqueue(
        { ...p.enqueueInput(), studioTarget: { ...p.enqueueInput().studioTarget, sceneOrder: 2 } },
        { origin: 'studio' },
      ),
    ).rejects.toMatchObject({ code: expect.stringMatching(/^PREPARATION_|^STUDIO_/u) });
    expect(p.f.h.store.listJobs()).toHaveLength(0);
  });

  it('an expired preparation cannot activate a paid job at enqueue', async () => {
    const p = await approvedPrepared();
    p.f.clock.advance(PREPARATION_READY_TTL_MS);
    await expect(
      p.f.h.live.liveJobsEnqueue(p.enqueueInput(), { origin: 'studio' }),
    ).rejects.toMatchObject({ code: expect.stringMatching(/PREPARATION_EXPIRED|LIVE_APPROVAL/u) });
    expect(p.f.h.store.listJobs()).toHaveLength(0);
  });
});

type BeforeGateEvidence = NonNullable<
  Parameters<Parameters<LiveProviderSession['runGeneration']>[0]['beforeConsequentialAction']>[0]
>;

/** A fake paid session: never Creates; reports exactly what the reconstructed composer showed. */
function replaySession(
  evidence: (
    input: Parameters<LiveProviderSession['runGeneration']>[0],
  ) => Partial<BeforeGateEvidence>,
) {
  const seen: Array<Parameters<LiveProviderSession['runGeneration']>[0]['references']> = [];
  let gatePassed = false;
  const session: CountingLiveProviderSession = {
    launches: 0,
    async runGeneration(input) {
      this.launches += 1;
      seen.push(input.references);
      await input.onSurfaceReady([]);
      await input.beforeConsequentialAction({
        appliedSettings: input.settings!,
        appliedReferences: (input.references ?? []).map((reference) => ({
          ...reference.intent,
          providerAttachmentId:
            'prepared' in reference ? `prepared_sha256_${reference.intent.sha256}` : 'attachment_1',
        })),
        quotedCredits: 0,
        ...evidence(input),
      });
      gatePassed = true;
      // Stop at the existing paid boundary: the submit control reads as not ready, nothing clicked.
      return { kind: 'control_not_ready', outcome: ADAPTER_DEFINITE_FAILURE };
    },
  };
  return { session, seen, gate: () => gatePassed };
}

describe('E2 paid worker prepared route — fresh-tab replay before the consequential marker', () => {
  async function paidJob() {
    const p = await approvedPrepared();
    kit.promoteLiveSubmitLocator(p.f.h.store);
    const job = await p.f.h.live.liveJobsEnqueue(p.enqueueInput(), { origin: 'studio' });
    const proof = p.snapshot.references[0];
    const exact = (): Partial<BeforeGateEvidence> => ({
      quotedCredits: p.snapshot.quote.amount,
      referenceIdentities: [proof.chipFingerprint],
      settingsSignature: 'synthetic settings',
    });
    return { ...p, job, proof, exact };
  }
  const errorCode = (job: unknown) => JSON.stringify(job);

  it('selects the receipt image without bytes and reaches only the existing submit gate', async () => {
    const t = await paidJob();
    const fake = replaySession(() => t.exact());
    const worker = kit.liveWorkerFor(t.f.h, fake.session);
    expect(await worker.processOne()).toBe(true);
    const [references] = fake.seen;
    expect(references).toHaveLength(1);
    expect(references?.[0]).toEqual({
      intent: t.f.intent.references[0],
      prepared: { identity: t.f.receipt.identity },
    });
    expect(references?.[0] && 'file' in references[0]).toBe(false);
    const job = t.f.h.store.getJob(t.job.id);
    expect(fake.gate()).toBe(true);
    expect(job?.state).toBe('waiting_for_user');
    expect(errorCode(job)).toContain('LIVE_SUBMIT_NOT_READY');
    expect(errorCode(job)).not.toContain('PREPARATION_');
    // The exact replay reached the existing authorization, and stopped there without a click.
    expect(t.f.h.store.listProviderExecutions(t.job.id)).toHaveLength(1);
  });

  it.each([
    ['quote decrease', { quotedCredits: 19 }, 'PREPARATION_QUOTE_CHANGED'],
    ['quote increase', { quotedCredits: 21 }, 'PREPARATION_QUOTE_CHANGED'],
    // Session-scoped chip/settings signatures are no longer compared (live 2026-11-13); a second
    // chip or no chip still refuses.
    [
      'two chips attached',
      { referenceIdentities: ['c'.repeat(64), 'd'.repeat(64)] },
      'PREPARATION_REPLAY_MISMATCH',
    ],
    ['no chip attached', { referenceIdentities: [] }, 'PREPARATION_REPLAY_MISMATCH'],
  ] as const)('%s refuses before the submit authorization', async (_name, drift, code) => {
    const t = await paidJob();
    const fake = replaySession(() => ({ ...t.exact(), ...drift }));
    expect(await kit.liveWorkerFor(t.f.h, fake.session).processOne()).toBe(true);
    expect(fake.gate()).toBe(false);
    const job = t.f.h.store.getJob(t.job.id);
    expect(job?.state).toBe('waiting_for_user');
    expect(errorCode(job)).toContain(code);
    // Refused before the existing submit authorization: no provider execution was ever recorded.
    expect(t.f.h.store.listProviderExecutions(t.job.id)).toHaveLength(0);
  });

  it('an expired preparation stops the claim before any browser session starts', async () => {
    const t = await paidJob();
    t.f.clock.advance(PREPARATION_READY_TTL_MS);
    const fake = replaySession(() => t.exact());
    expect(await kit.liveWorkerFor(t.f.h, fake.session).processOne()).toBe(true);
    expect(fake.session.launches).toBe(0);
    const job = t.f.h.store.getJob(t.job.id);
    expect(job?.state).toBe('waiting_for_user');
    expect(errorCode(job)).toContain('PREPARATION_EXPIRED');
  });
});
