import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { EchooApplication, HumanDecisionApplication } from '../../packages/application/src/index';
import {
  ACTION_ATTEMPT_DEADLINE_MILLISECONDS,
  APPROVAL_REQUEST_TTL_MILLISECONDS,
  approvalDecisions,
  canonicalPresenceSnapshot,
  deriveIdempotencyKey,
  HUMAN_PRESENCE_PROOF_ALREADY_CONSUMED,
  HUMAN_PRESENCE_PROOF_CODE_MISMATCH,
  HUMAN_PRESENCE_PROOF_CONTENT_CHANGED,
  HUMAN_PRESENCE_PROOF_DECISION_MISMATCH,
  HUMAN_PRESENCE_PROOF_EXPIRED,
  HUMAN_PRESENCE_PROOF_NOT_FOUND,
  HUMAN_PRESENCE_PROOF_PURPOSE_MISMATCH,
  HUMAN_PRESENCE_PROOF_REQUIRED,
  HUMAN_PRESENCE_PROOF_SUBJECT_MISMATCH,
  HUMAN_PRESENCE_PROOF_TTL_MILLISECONDS,
  HUMAN_PRESENCE_SUBJECT_CHANGED,
  presenceApprovalDecisions,
  presenceDecisionsFor,
  RECONCILIATION_NOT_UNCERTAIN,
  RECONCILIATION_REVISION_CONFLICT,
  reconciledLedgerState,
  reconciliationOutcomes,
  REQUEST_UNCERTAIN,
  type ApprovalSummary,
} from '../../packages/contracts/src/index';
import { MCP_TOOL_SPECS } from '../../packages/mcp-contracts/src/index';
import { SqliteStore } from '../../packages/persistence/src/index';
import { kocFixture } from '../../packages/testkit/src/index';
import { FakeWorker } from '../../apps/worker/src/worker';
import { ManagedAssetStore } from '../../packages/asset-store/src/index';
import { DeterministicFakeAdapter } from '../../packages/adapters/src/index';
import { FakeClock, RecordingPresenceChannel } from '../helpers/runtime';
import { rawLoopbackRequest, temporaryStudio, type TestStudio } from '../helpers/studio';
import { seedLegacyJob } from '../helpers/legacy-jobs';

// Current-head checks follow the shipped SQL files; historical prefix checks stay fixed.
const currentMigrationVersions = readdirSync(
  path.resolve(__dirname, '../../packages/persistence/migrations'),
)
  .filter((name) => /^\d{3}_.+\.sql$/u.test(name))
  .map((name) => Number(name.slice(0, 3)))
  .sort((a, b) => a - b);

const repositoryRoot = path.resolve(__dirname, '..', '..');
const canonicalMigrations = path.join(repositoryRoot, 'packages', 'persistence', 'migrations');
const LEASE_MILLISECONDS = ACTION_ATTEMPT_DEADLINE_MILLISECONDS * 4;

/**
 * M03F. Human-presence proof and `uncertain` reconciliation (KI-104, KI-105).
 *
 * Two halves of one boundary, and the invariants these tests pin:
 *
 *   * a valid Studio session is necessary and **no longer sufficient** to approve. Anything running
 *     inside that page holds one, including the browser-driving agent this product plans to have,
 *     so the decision additionally spends evidence issued over a channel the page cannot read;
 *   * that evidence is single-use, short-lived, and bound to the request, its revision, the
 *     decision, and a digest of the consequential content — so a replay, a stale proof, a proof for
 *     the other button, a proof for another request, and a proof for content that has since moved
 *     are five separate refusals with five separate codes;
 *   * an `uncertain` ledger row is still closable only by a person, and now there is somewhere for
 *     that person to record what they found. No sweep closes one; the record is append-only and the
 *     database enforces it.
 */
describe('human-presence proof and uncertain reconciliation', () => {
  const cleanups: Array<() => void> = [];
  const asyncCleanups: Array<() => Promise<void>> = [];
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) cleanup();
    for (const cleanup of asyncCleanups.splice(0).reverse()) await cleanup();
  });

  function temporaryRoot(): string {
    const root = mkdtempSync(path.join(tmpdir(), 'echoo-presence-'));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    return root;
  }

  function harness(clock: FakeClock = new FakeClock(), root = temporaryRoot()) {
    const databasePath = path.join(root, 'echoo.sqlite');
    const store = new SqliteStore(databasePath, clock);
    let closed = false;
    cleanups.push(() => {
      if (closed) return;
      closed = true;
      store.close();
    });
    const presence = new RecordingPresenceChannel();
    return {
      root,
      clock,
      databasePath,
      store,
      presence,
      application: new EchooApplication(store),
      decisions: new HumanDecisionApplication(store, clock, presence),
    };
  }

  type Harness = ReturnType<typeof harness>;

  const profileFields = (profileName: string) => ({
    profileName,
    platform: 'TikTok',
    language: 'vi',
    aspectRatio: '9:16',
    speakingVoice: 'Warm and direct',
    targetAudience: 'Vietnamese women 20-30',
    channelTopics: ['skincare'],
    tone: 'Friendly',
    callToAction: 'Follow for more',
    brandRules: [],
    prohibitedClaims: [],
  });

  const scene = (order: number) => ({
    order,
    description: `Scene ${String(order)} action`,
    durationSeconds: 5,
  });

  const summary = (reportId: string): ApprovalSummary => ({
    scriptRevision: 1,
    profileRevision: 1,
    sceneCount: 2,
    referenceCount: 0,
    capabilityCount: 2,
    estimatedCredits: 40,
    preflightVerdict: 'ready',
    preflightReportId: reportId,
  });

  async function seeded(clock?: FakeClock) {
    const h = harness(clock);
    const project = await h.application.projectsCreate('Presence project');
    const profile = await h.application.kocProfilesCreate({
      projectId: project.id,
      ...profileFields('Presence channel'),
    });
    const script = await h.application.kocScriptsCreate({
      projectId: project.id,
      profileId: profile.id,
      title: 'Presence script',
      brief: 'Brief',
      burnSubtitles: false,
      scenes: [scene(1), scene(2)],
      referenceIds: [],
    });
    const report = await h.application.preflightRun(script.id);
    const request = await h.application.approvalsPrepare({
      scriptId: script.id,
      kind: 'paid_generation',
      summary: summary(report.id),
    });
    return { ...h, project, profile, script, report, request };
  }

  /** Mints a proof and reads its code off the out-of-band channel, as a person at a console does. */
  async function challenge(
    h: Harness,
    input: {
      purpose: 'approval_decision' | 'ledger_reconciliation';
      subjectId: string;
      subjectRevision: number;
      decision: string;
    },
  ) {
    const issued = await h.decisions.presenceChallengeCreate(input);
    return { ...issued, code: h.presence.codeFor(issued.proofId) };
  }

  /** Seeds an `uncertain` ledger row the way production produces one: an ambiguous deadline. */
  async function uncertainRow(h: Harness) {
    const project = await h.application.projectsCreate('Uncertain project');
    const job = await h.application.fakeJobsEnqueue(kocFixture(project.id));
    const claim = h.store.claimNext('presence-worker', LEASE_MILLISECONDS, 'corr_claim');
    if (!claim) throw new Error('the seeded job must be claimable');
    h.store.beginExternalRequest(claim, claim.inputHash, 'corr_seed');
    // `progress` proves only where the worker *was*; a deadline firing here means nobody can say
    // whether the external call started, which is exactly what `uncertain` records (D-069).
    h.store.checkpointWithLease(claim, 'progress', { progress: 40 });
    h.clock.advance(ACTION_ATTEMPT_DEADLINE_MILLISECONDS + 1);
    expect(h.store.enforceDeadlines('corr_seal')).toBe(1);
    const key = deriveIdempotencyKey({ jobId: job.id, scope: 'node_artifact' });
    const ledger = h.store.getLedgerRequest(key);
    expect(ledger?.state, 'the fixture must actually produce an uncertain row').toBe(
      REQUEST_UNCERTAIN,
    );
    return { job, claim, key, ledger: ledger! };
  }

  // ---------------------------------------------------------------- AC 1

  it('applies migration 012 in place exactly once and preserves existing rows', async () => {
    const { store } = harness();
    expect(store.migrationVersions()).toEqual(currentMigrationVersions);

    const root = temporaryRoot();
    const databasePath = path.join(root, 'legacy.sqlite');
    const upTo011 = path.join(root, 'migrations-001-011');
    mkdirSync(upTo011);
    for (const name of readdirSync(canonicalMigrations).filter(
      (file) => Number(file.slice(0, 3)) <= 11,
    )) {
      copyFileSync(path.join(canonicalMigrations, name), path.join(upTo011, name));
    }

    const legacyClock = new FakeClock();
    const legacy = new SqliteStore(databasePath, legacyClock, { migrationsDirectory: upTo011 });
    expect(legacy.migrationVersions()).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    const legacyApplication = new EchooApplication(legacy);
    const project = await legacyApplication.projectsCreate('Pre-existing project');
    legacy.close();
    // The job is written in the shape the pre-`014` build produced: no execution provenance. The
    // legacy store is then reopened so the rest of the seeding runs against the schema of the day.
    const job = seedLegacyJob(databasePath, { projectId: project.id, ledgerState: 'in_flight' });
    const seeding = new SqliteStore(databasePath, legacyClock, { migrationsDirectory: upTo011 });
    const beforeUpgrade = seeding.requestLedgerForTesting(job.jobId);
    expect(beforeUpgrade).toHaveLength(1);
    seeding.close();

    const upgraded = new SqliteStore(databasePath, legacyClock, {
      migrationsDirectory: canonicalMigrations,
    });
    expect(upgraded.migrationVersions()).toEqual(currentMigrationVersions);
    expect(upgraded.migrationVersions().filter((version) => version === 12)).toHaveLength(1);
    expect(upgraded.getProject(project.id)).toMatchObject({ name: 'Pre-existing project' });
    expect(upgraded.requestLedgerForTesting(job.jobId)).toEqual(beforeUpgrade);
    // The column added to an existing table starts as honest absence, not as a sentinel.
    expect(
      upgraded.getLedgerRequest(beforeUpgrade[0]!.idempotencyKey)?.reconciliationId,
    ).toBeNull();
    expect(upgraded.listUncertainRequests()).toEqual([]);
    expect(upgraded.tableColumnsForTesting('human_presence_proofs')).toContain('snapshot_digest');
    upgraded.close();

    const reopened = new SqliteStore(databasePath, legacyClock, {
      migrationsDirectory: canonicalMigrations,
    });
    cleanups.push(() => reopened.close());
    expect(reopened.migrationVersions(), 'migration 012 must not reapply').toEqual(
      currentMigrationVersions,
    );
    expect(reopened.requestLedgerForTesting(job.jobId)).toEqual(beforeUpgrade);
  });

  // ---------------------------------------------------------------- AC 2

  /**
   * The most important assertion in this task.
   *
   * The caller here is a fully authorized human-decision caller — it has already passed the D-062
   * transport gate, which is the strongest thing that existed before M03F. It still cannot approve.
   */
  it('refuses an approval that carries no presence proof, and accepts the same one that does', async () => {
    const h = await seeded();
    await expect(
      h.decisions.approvalsDecide({
        requestId: h.request.id,
        expectedRevision: 1,
        decision: 'approve',
        note: 'A session is not a person',
      }),
    ).rejects.toMatchObject({ code: HUMAN_PRESENCE_PROOF_REQUIRED, retryable: false });

    expect(h.store.getApprovalRequest(h.request.id)?.state, 'nothing was decided').toBe('pending');
    expect(h.store.listApprovalDecisions(h.request.id)).toEqual([]);

    // Positive control: the identical call, plus a code that reached the caller only over the
    // out-of-band channel, succeeds. The refusal above therefore proves the rule and not a broken
    // route.
    const proof = await challenge(h, {
      purpose: 'approval_decision',
      subjectId: h.request.id,
      subjectRevision: 1,
      decision: 'approve',
    });
    const decided = await h.decisions.approvalsDecide({
      requestId: h.request.id,
      expectedRevision: 1,
      decision: 'approve',
      note: 'A session is not a person',
      presence: { proofId: proof.proofId, code: proof.code },
    });
    expect(decided.state).toBe('approved');
    expect(h.store.listApprovalDecisions(h.request.id)).toHaveLength(1);
  });

  it('never lets the code reach the caller that asked for the challenge', async () => {
    const h = await seeded();
    const issued = await h.decisions.presenceChallengeCreate({
      purpose: 'approval_decision',
      subjectId: h.request.id,
      subjectRevision: 1,
      decision: 'approve',
    });
    const code = h.presence.codeFor(issued.proofId);
    expect(JSON.stringify(issued), 'the challenge view must not carry the code').not.toContain(
      code,
    );

    // Nor is it recoverable from anything durable: the row keeps a salted hash and nothing else.
    const direct = new DatabaseSync(h.store.databasePathForTesting());
    const row = direct
      .prepare('SELECT * FROM human_presence_proofs WHERE id = ?')
      .get(issued.proofId) as Record<string, unknown>;
    direct.close();
    expect(JSON.stringify(row)).not.toContain(code);
    expect(row.code_hash).toMatch(/^[0-9a-f]{64}$/u);

    // Positive control for the whole probe: the code genuinely exists and genuinely works, so the
    // two absences above are absences rather than a fixture that never produced one.
    expect(code).toMatch(/^[0-9A-Z]{5}(-[0-9A-Z]{5}){3}$/u);
    expect(
      (
        await h.decisions.approvalsDecide({
          requestId: h.request.id,
          expectedRevision: 1,
          decision: 'approve',
          presence: { proofId: issued.proofId, code },
        })
      ).state,
    ).toBe('approved');
  });

  // ---------------------------------------------------------------- AC 3

  it('refuses a proof that has already been spent, and changes nothing', async () => {
    const h = await seeded();
    const first = await h.decisions.presenceChallengeCreate({
      purpose: 'approval_decision',
      subjectId: h.request.id,
      subjectRevision: 1,
      decision: 'approve',
    });
    const code = h.presence.codeFor(first.proofId);
    await h.decisions.approvalsDecide({
      requestId: h.request.id,
      expectedRevision: 1,
      decision: 'approve',
      presence: { proofId: first.proofId, code },
    });
    const afterFirst = h.store.getApprovalRequest(h.request.id);
    const ledgerAfterFirst = h.store.listApprovalDecisions(h.request.id);

    // Replaying it is refused as consumed rather than accepted, and the refusal names *that*
    // rather than any of the other things that also became true when the decision committed.
    await expect(
      h.decisions.approvalsDecide({
        requestId: h.request.id,
        expectedRevision: afterFirst!.revision,
        decision: 'approve',
        presence: { proofId: first.proofId, code },
      }),
    ).rejects.toMatchObject({ code: HUMAN_PRESENCE_PROOF_ALREADY_CONSUMED });

    // Nor can it be carried across to a request it was never minted for.
    const second = await h.application.approvalsPrepare({
      scriptId: h.script.id,
      kind: 'paid_generation',
      summary: summary(h.report.id),
    });
    await expect(
      h.decisions.approvalsDecide({
        requestId: second.id,
        expectedRevision: 1,
        decision: 'approve',
        presence: { proofId: first.proofId, code },
      }),
    ).rejects.toMatchObject({ code: HUMAN_PRESENCE_PROOF_ALREADY_CONSUMED });
    expect(h.store.getApprovalRequest(second.id)?.state).toBe('pending');

    expect(h.store.getApprovalRequest(h.request.id)).toEqual(afterFirst);
    expect(h.store.listApprovalDecisions(h.request.id)).toEqual(ledgerAfterFirst);
    expect(h.store.humanPresenceConsumptionsForTesting(first.proofId)).toHaveLength(1);

    // Positive control: a fresh proof for that request decides it, so the two refusals above are
    // single use firing rather than a route that stopped working.
    const fresh = await challenge(h, {
      purpose: 'approval_decision',
      subjectId: second.id,
      subjectRevision: 1,
      decision: 'approve',
    });
    expect(
      (
        await h.decisions.approvalsDecide({
          requestId: second.id,
          expectedRevision: 1,
          decision: 'approve',
          presence: { proofId: fresh.proofId, code: fresh.code },
        })
      ).state,
    ).toBe('approved');
  });

  it('refuses to update or delete a proof or a consumption at the database level', async () => {
    const h = await seeded();
    const issued = await h.decisions.presenceChallengeCreate({
      purpose: 'approval_decision',
      subjectId: h.request.id,
      subjectRevision: 1,
      decision: 'approve',
    });
    await h.decisions.approvalsDecide({
      requestId: h.request.id,
      expectedRevision: 1,
      decision: 'approve',
      presence: { proofId: issued.proofId, code: h.presence.codeFor(issued.proofId) },
    });

    const direct = new DatabaseSync(h.store.databasePathForTesting());
    // Positive control: the rows are readable and the handle works, so the refusals are the
    // triggers firing rather than a broken connection.
    expect(
      (
        direct.prepare('SELECT COUNT(*) AS count FROM human_presence_proofs').get() as {
          count: number;
        }
      ).count,
    ).toBe(1);
    expect(() =>
      direct.prepare("UPDATE human_presence_proofs SET snapshot_digest = 'rewritten'").run(),
    ).toThrow(/HUMAN_PRESENCE_PROOFS_APPEND_ONLY/u);
    expect(() => direct.prepare('DELETE FROM human_presence_proofs').run()).toThrow(
      /HUMAN_PRESENCE_PROOFS_APPEND_ONLY/u,
    );
    expect(() => direct.prepare('DELETE FROM human_presence_proof_consumptions').run()).toThrow(
      /HUMAN_PRESENCE_CONSUMPTIONS_APPEND_ONLY/u,
    );
    expect(() =>
      direct.prepare("UPDATE human_presence_proof_consumptions SET consumed_at = 'x'").run(),
    ).toThrow(/HUMAN_PRESENCE_CONSUMPTIONS_APPEND_ONLY/u);
    direct.close();
  });

  // ---------------------------------------------------------------- AC 4

  it('refuses a proof that has expired, on the injectable clock', async () => {
    const clock = new FakeClock();
    const h = await seeded(clock);
    const issued = await h.decisions.presenceChallengeCreate({
      purpose: 'approval_decision',
      subjectId: h.request.id,
      subjectRevision: 1,
      decision: 'approve',
    });
    const code = h.presence.codeFor(issued.proofId);

    clock.advance(HUMAN_PRESENCE_PROOF_TTL_MILLISECONDS);
    await expect(
      h.decisions.approvalsDecide({
        requestId: h.request.id,
        expectedRevision: 1,
        decision: 'approve',
        presence: { proofId: issued.proofId, code },
      }),
    ).rejects.toMatchObject({ code: HUMAN_PRESENCE_PROOF_EXPIRED });
    expect(h.store.getApprovalRequest(h.request.id)?.state).toBe('pending');
    expect(
      h.store.humanPresenceConsumptionsForTesting(issued.proofId),
      'an expired proof is not spent either',
    ).toEqual([]);

    // Positive control: a proof used one millisecond before its deadline is accepted, so the
    // refusal above is the expiry firing rather than the clock being broken.
    const fresh = await h.decisions.presenceChallengeCreate({
      purpose: 'approval_decision',
      subjectId: h.request.id,
      subjectRevision: 1,
      decision: 'approve',
    });
    clock.advance(HUMAN_PRESENCE_PROOF_TTL_MILLISECONDS - 1);
    expect(
      (
        await h.decisions.approvalsDecide({
          requestId: h.request.id,
          expectedRevision: 1,
          decision: 'approve',
          presence: { proofId: fresh.proofId, code: h.presence.codeFor(fresh.proofId) },
        })
      ).state,
    ).toBe('approved');
  });

  // ---------------------------------------------------------------- AC 5

  /**
   * The binding that makes an approval a decision about *this content* rather than about a row id.
   *
   * The approval summary is immutable, so binding to it alone would bind to what was prepared, not
   * to what would actually run. Editing the script changes what a provider would be asked for while
   * leaving the request row untouched — and that is exactly the change this must catch (D-067).
   */
  it('voids a proof when the approved content changes underneath it', async () => {
    const h = await seeded();
    const issued = await h.decisions.presenceChallengeCreate({
      purpose: 'approval_decision',
      subjectId: h.request.id,
      subjectRevision: 1,
      decision: 'approve',
    });
    const code = h.presence.codeFor(issued.proofId);

    await h.application.kocScriptsUpdate({
      scriptId: h.script.id,
      expectedRevision: 1,
      profileId: h.profile.id,
      title: 'Presence script',
      brief: 'A materially different brief',
      burnSubtitles: false,
      scenes: [scene(1), scene(2), scene(3)],
      referenceIds: [],
    });

    await expect(
      h.decisions.approvalsDecide({
        requestId: h.request.id,
        expectedRevision: 1,
        decision: 'approve',
        presence: { proofId: issued.proofId, code },
      }),
    ).rejects.toMatchObject({ code: HUMAN_PRESENCE_PROOF_CONTENT_CHANGED });
    expect(h.store.getApprovalRequest(h.request.id)?.state).toBe('pending');

    // Positive control: a proof minted **after** the edit describes the content that would now run
    // and is accepted.
    const reissued = await h.decisions.presenceChallengeCreate({
      purpose: 'approval_decision',
      subjectId: h.request.id,
      subjectRevision: 1,
      decision: 'approve',
    });
    expect(
      reissued.snapshotDigest,
      'the digest must actually have moved, or this test proves nothing',
    ).not.toBe(issued.snapshotDigest);
    expect(
      (
        await h.decisions.approvalsDecide({
          requestId: h.request.id,
          expectedRevision: 1,
          decision: 'approve',
          presence: { proofId: reissued.proofId, code: h.presence.codeFor(reissued.proofId) },
        })
      ).state,
    ).toBe('approved');
  });

  it('voids a proof when an attached reference revision changes underneath it', async () => {
    const h = await seeded();
    const referenceApplication = new EchooApplication(
      h.store,
      new ManagedAssetStore(path.join(h.root, 'reference-assets')),
    );
    const reference = await referenceApplication.kocReferencesCreate({
      projectId: h.project.id,
      profileId: h.profile.id,
      label: 'Presence-bound reference',
      kind: 'face',
      notes: '',
      mimeType: 'image/png',
      bytesBase64: Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').toString('base64'),
    });
    const script = await h.application.kocScriptsUpdate({
      scriptId: h.script.id,
      expectedRevision: h.script.revision,
      profileId: h.profile.id,
      title: h.script.title,
      brief: h.script.brief,
      burnSubtitles: h.script.burnSubtitles,
      scenes: h.script.scenes,
      referenceIds: [reference.id],
    });
    const report = await h.application.preflightRun(script!.id);
    const request = await h.application.approvalsPrepare({
      scriptId: script!.id,
      kind: 'paid_generation',
      summary: {
        ...summary(report.id),
        scriptRevision: script!.revision,
        referenceCount: 1,
      },
    });
    const issued = await h.decisions.presenceChallengeCreate({
      purpose: 'approval_decision',
      subjectId: request.id,
      subjectRevision: request.revision,
      decision: 'approve',
    });

    const archived = await referenceApplication.kocReferencesArchive({
      referenceId: reference.id,
      expectedRevision: reference.revision,
      archived: true,
    });
    expect(archived?.revision).toBe(reference.revision + 1);
    await expect(
      h.decisions.approvalsDecide({
        requestId: request.id,
        expectedRevision: request.revision,
        decision: 'approve',
        presence: { proofId: issued.proofId, code: h.presence.codeFor(issued.proofId) },
      }),
    ).rejects.toMatchObject({ code: HUMAN_PRESENCE_PROOF_CONTENT_CHANGED });
    expect(h.store.getApprovalRequest(request.id)?.state).toBe('pending');

    const reissued = await h.decisions.presenceChallengeCreate({
      purpose: 'approval_decision',
      subjectId: request.id,
      subjectRevision: request.revision,
      decision: 'approve',
    });
    expect(reissued.snapshotDigest).not.toBe(issued.snapshotDigest);
    expect(
      (
        await h.decisions.approvalsDecide({
          requestId: request.id,
          expectedRevision: request.revision,
          decision: 'approve',
          presence: {
            proofId: reissued.proofId,
            code: h.presence.codeFor(reissued.proofId),
          },
        })
      ).state,
    ).toBe('approved');
  });

  /**
   * Clarification 4. A note is explanatory text for a person and nothing else: it must not change a
   * digest, an identity, or any automated decision. If it did, two people writing the same decision
   * with different words would be making different decisions.
   */
  it('keeps the decision note out of the content binding entirely', async () => {
    const h = await seeded();
    const issued = await h.decisions.presenceChallengeCreate({
      purpose: 'approval_decision',
      subjectId: h.request.id,
      subjectRevision: 1,
      decision: 'approve',
    });
    const marker = 'this-note-must-not-be-load-bearing';
    const decided = await h.decisions.approvalsDecide({
      requestId: h.request.id,
      expectedRevision: 1,
      decision: 'approve',
      note: marker,
      presence: { proofId: issued.proofId, code: h.presence.codeFor(issued.proofId) },
    });
    expect(decided.decisionNote).toBe(marker);
    expect(issued.snapshotDigest).not.toContain(marker);

    // And the canonical serializer both sides share carries no note field at all.
    const serialized = canonicalPresenceSnapshot({
      purpose: 'ledger_reconciliation',
      idempotencyKey: 'req:job_x:node_y',
      ledgerRevision: 1,
      ledgerState: 'uncertain',
      jobId: 'job_x',
      scope: 'node_y',
      requestDigest: 'f'.repeat(64),
    });
    expect(serialized).not.toMatch(/note/iu);
  });

  // ---------------------------------------------------------------- AC 6

  it('refuses a proof issued for the other decision, in both directions', async () => {
    for (const [issuedFor, attempted] of [
      ['approve', 'reject'],
      ['reject', 'approve'],
    ] as const) {
      const h = await seeded();
      const issued = await h.decisions.presenceChallengeCreate({
        purpose: 'approval_decision',
        subjectId: h.request.id,
        subjectRevision: 1,
        decision: issuedFor,
      });
      const code = h.presence.codeFor(issued.proofId);
      await expect(
        h.decisions.approvalsDecide({
          requestId: h.request.id,
          expectedRevision: 1,
          decision: attempted,
          presence: { proofId: issued.proofId, code },
        }),
        `${issuedFor} proof used to ${attempted}`,
      ).rejects.toMatchObject({ code: HUMAN_PRESENCE_PROOF_DECISION_MISMATCH });
      expect(h.store.getApprovalRequest(h.request.id)?.state).toBe('pending');

      // Positive control: the same proof spent on the decision it was minted for is accepted.
      expect(
        (
          await h.decisions.approvalsDecide({
            requestId: h.request.id,
            expectedRevision: 1,
            decision: issuedFor,
            presence: { proofId: issued.proofId, code },
          })
        ).state,
      ).toBe(issuedFor === 'approve' ? 'approved' : 'rejected');
    }
  });

  it('refuses a proof minted for the other purpose', async () => {
    const h = await seeded();
    const { key, ledger } = await uncertainRow(h);
    const forReconciliation = await challenge(h, {
      purpose: 'ledger_reconciliation',
      subjectId: key,
      subjectRevision: ledger.revision,
      decision: 'effect_occurred',
    });
    await expect(
      h.decisions.approvalsDecide({
        requestId: h.request.id,
        expectedRevision: 1,
        decision: 'approve',
        presence: { proofId: forReconciliation.proofId, code: forReconciliation.code },
      }),
      // Refused on purpose before subject, because a reconciliation proof for a different subject
      // would otherwise report the less specific of two true things.
    ).rejects.toMatchObject({ code: HUMAN_PRESENCE_PROOF_PURPOSE_MISMATCH });
  });

  // ---------------------------------------------------------------- AC 7

  it('refuses a proof issued for another request', async () => {
    const h = await seeded();
    const other = await h.application.approvalsPrepare({
      scriptId: h.script.id,
      kind: 'paid_generation',
      summary: summary(h.report.id),
    });
    const forOther = await challenge(h, {
      purpose: 'approval_decision',
      subjectId: other.id,
      subjectRevision: 1,
      decision: 'approve',
    });
    await expect(
      h.decisions.approvalsDecide({
        requestId: h.request.id,
        expectedRevision: 1,
        decision: 'approve',
        presence: { proofId: forOther.proofId, code: forOther.code },
      }),
    ).rejects.toMatchObject({ code: HUMAN_PRESENCE_PROOF_SUBJECT_MISMATCH });
    expect(h.store.getApprovalRequest(h.request.id)?.state).toBe('pending');

    // Positive control: spent on the request it names, the same proof works.
    expect(
      (
        await h.decisions.approvalsDecide({
          requestId: other.id,
          expectedRevision: 1,
          decision: 'approve',
          presence: { proofId: forOther.proofId, code: forOther.code },
        })
      ).state,
    ).toBe('approved');
  });

  it('refuses an unknown proof and a wrong code, each with its own name', async () => {
    const h = await seeded();
    const issued = await h.decisions.presenceChallengeCreate({
      purpose: 'approval_decision',
      subjectId: h.request.id,
      subjectRevision: 1,
      decision: 'approve',
    });
    await expect(
      h.decisions.approvalsDecide({
        requestId: h.request.id,
        expectedRevision: 1,
        decision: 'approve',
        presence: { proofId: 'presence_absent_00000000000000000000', code: 'ABCDEFGHJKMNPQRSTVWX' },
      }),
    ).rejects.toMatchObject({ code: HUMAN_PRESENCE_PROOF_NOT_FOUND });
    await expect(
      h.decisions.approvalsDecide({
        requestId: h.request.id,
        expectedRevision: 1,
        decision: 'approve',
        presence: { proofId: issued.proofId, code: 'ZZZZZ-ZZZZZ-ZZZZZ-ZZZZZ' },
      }),
    ).rejects.toMatchObject({ code: HUMAN_PRESENCE_PROOF_CODE_MISMATCH });
    expect(h.store.getApprovalRequest(h.request.id)?.state).toBe('pending');

    // A code typed without its separators, or in lowercase, is the same code. That is a
    // transcription rule, not a relaxation: the alphabet contains neither dashes nor lowercase.
    expect(
      (
        await h.decisions.approvalsDecide({
          requestId: h.request.id,
          expectedRevision: 1,
          decision: 'approve',
          presence: {
            proofId: issued.proofId,
            code: h.presence.codeFor(issued.proofId).replaceAll('-', '').toLowerCase(),
          },
        })
      ).state,
    ).toBe('approved');
  });

  it('refuses to mint a proof for a subject that has already moved', async () => {
    const h = await seeded();
    await expect(
      h.decisions.presenceChallengeCreate({
        purpose: 'approval_decision',
        subjectId: h.request.id,
        subjectRevision: 7,
        decision: 'approve',
      }),
    ).rejects.toMatchObject({ code: HUMAN_PRESENCE_SUBJECT_CHANGED });
    await expect(
      h.decisions.presenceChallengeCreate({
        purpose: 'approval_decision',
        subjectId: 'approval_absent_0000000000000000000',
        subjectRevision: 1,
        decision: 'approve',
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    // A decision from the other purpose's vocabulary is not a decision this purpose can carry.
    await expect(
      h.decisions.presenceChallengeCreate({
        purpose: 'approval_decision',
        subjectId: h.request.id,
        subjectRevision: 1,
        decision: 'effect_occurred',
      }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(h.presence.notices, 'no refused challenge reached the channel').toEqual([]);
  });

  it('keeps the two decision vocabularies aligned with the surfaces that use them', () => {
    expect([...presenceApprovalDecisions]).toEqual([...approvalDecisions]);
    expect([...presenceDecisionsFor('approval_decision')]).toEqual([...approvalDecisions]);
    expect([...presenceDecisionsFor('ledger_reconciliation')]).toEqual([...reconciliationOutcomes]);
    expect(reconciledLedgerState('effect_occurred')).toBe('succeeded');
    expect(reconciledLedgerState('effect_did_not_occur')).toBe('failed');
  });

  // ---------------------------------------------------------------- AC 8

  /**
   * Channel separation, asserted rather than asserted about.
   *
   * The caller below holds **everything the Studio page holds**: the session cookie, the exact
   * Origin, and the correct CSRF token. It then asks every route the product exposes — every
   * control-plane operation, every decision operation, the session endpoint, the handshake, and the
   * static root — and none of the responses contains the code. The code exists only where the page
   * cannot look.
   *
   * If this test could not be written, the mechanism would not have separated anything.
   */
  it('never yields a presence code to anything the Studio browser context can reach', async () => {
    const presence = new RecordingPresenceChannel();
    const holder: TestStudio = await temporaryStudio(0, { presenceChannel: presence });
    asyncCleanups.push(holder.cleanup);
    const session = await rawLoopbackRequest(holder.server, { path: '/__echoo/ui/session' });
    const cookie = session.headers['set-cookie']?.[0]?.split(';', 1)[0];
    const csrf = (JSON.parse(session.body) as { csrfToken: string }).csrfToken;
    const origin = `http://127.0.0.1:${holder.server.port}`;
    const browser = { Cookie: cookie!, Origin: origin, 'X-Echoo-CSRF': csrf };
    const post = (route: string, operation: string, input: unknown) =>
      rawLoopbackRequest(holder.server, {
        path: `${route}${operation}`,
        method: 'POST',
        headers: browser,
        body: JSON.stringify({ contractVersion: 1, requestId: `corr_${operation}`, input }),
      });

    const project = JSON.parse(
      (await post('/__echoo/api/v1/', 'projectsCreate', { name: 'Channel project' })).body,
    ) as { data: { id: string } };
    const profile = JSON.parse(
      (
        await post('/__echoo/api/v1/', 'kocProfilesCreate', {
          projectId: project.data.id,
          ...profileFields('Channel profile'),
        })
      ).body,
    ) as { data: { id: string } };
    const script = JSON.parse(
      (
        await post('/__echoo/api/v1/', 'kocScriptsCreate', {
          projectId: project.data.id,
          profileId: profile.data.id,
          title: 'Channel script',
          brief: 'Brief',
          burnSubtitles: false,
          scenes: [scene(1), scene(2)],
        })
      ).body,
    ) as { data: { id: string } };
    const report = JSON.parse(
      (await post('/__echoo/api/v1/', 'preflightRun', { scriptId: script.data.id })).body,
    ) as { data: { id: string; estimatedCredits: number; requiredCapabilities: string[] } };
    const prepared = JSON.parse(
      (
        await post('/__echoo/api/v1/', 'approvalsPrepare', {
          scriptId: script.data.id,
          kind: 'paid_generation',
          summary: {
            scriptRevision: 1,
            profileRevision: 1,
            sceneCount: 2,
            referenceCount: 0,
            capabilityCount: report.data.requiredCapabilities.length,
            estimatedCredits: report.data.estimatedCredits,
            preflightVerdict: 'ready',
            preflightReportId: report.data.id,
          },
        })
      ).body,
    ) as { data: { id: string } };

    const challenged = await post('/__echoo/decision/v1/', 'presenceChallengeCreate', {
      purpose: 'approval_decision',
      subjectId: prepared.data.id,
      subjectRevision: 1,
      decision: 'approve',
    });
    expect(challenged.status, challenged.body).toBe(200);
    const proofId = (JSON.parse(challenged.body) as { data: { proofId: string } }).data.proofId;
    const code = presence.codeFor(proofId);
    const bare = code.replaceAll('-', '');

    // Everything a page with a session can ask for, in one sweep.
    const probes: Array<{ status: number; body: string; headers: unknown }> = [
      session,
      challenged,
      await rawLoopbackRequest(holder.server, { path: '/__echoo/handshake' }),
      await rawLoopbackRequest(holder.server, { path: '/', headers: browser }),
      await rawLoopbackRequest(holder.server, { path: '/index.html', headers: browser }),
      await rawLoopbackRequest(holder.server, { path: '/app.js', headers: browser }),
      await post('/__echoo/decision/v1/', 'approvalsList', {}),
      await post('/__echoo/decision/v1/', 'approvalsGet', { requestId: prepared.data.id }),
      await post('/__echoo/decision/v1/', 'reconciliationsList', {}),
      await post('/__echoo/api/v1/', 'systemStatus', {}),
      await post('/__echoo/api/v1/', 'jobsList', {}),
      await post('/__echoo/api/v1/', 'jobEvents', { jobId: 'job_absent_0000000000000000000000' }),
      await post('/__echoo/api/v1/', 'kocScriptsGet', { scriptId: script.data.id }),
      await post('/__echoo/api/v1/', 'preflightList', { scriptId: script.data.id }),
      await post('/__echoo/api/v1/', 'assetsList', {}),
    ];
    for (const probe of probes) {
      const serialized = `${probe.body} ${JSON.stringify(probe.headers)}`;
      expect(serialized).not.toContain(code);
      expect(serialized).not.toContain(bare);
    }

    // Guessing is not an option either: a wrong code is refused, and the real one is 100 bits.
    const guessed = await post('/__echoo/decision/v1/', 'approvalsDecide', {
      requestId: prepared.data.id,
      expectedRevision: 1,
      decision: 'approve',
      presence: { proofId, code: 'ZZZZZ-ZZZZZ-ZZZZZ-ZZZZZ' },
    });
    expect(guessed.status).toBe(400);
    expect((JSON.parse(guessed.body) as { error: { code: string } }).error.code).toBe(
      HUMAN_PRESENCE_PROOF_CODE_MISMATCH,
    );

    // Positive control for the whole sweep. The code is real and it works — but only for a caller
    // that read it off the channel, which is the one thing the Studio page cannot do.
    const decided = await post('/__echoo/decision/v1/', 'approvalsDecide', {
      requestId: prepared.data.id,
      expectedRevision: 1,
      decision: 'approve',
      presence: { proofId, code },
    });
    expect(decided.status, decided.body).toBe(200);
    expect((JSON.parse(decided.body) as { data: { state: string } }).data.state).toBe('approved');
  });

  it('states in one place what the console channel proves and what it does not', () => {
    // The claim is load-bearing documentation, so it is held in place by a test: an overclaim here
    // is worse than no claim, because it stops people looking for the next hole (D-081).
    const source = readFileSync(
      path.join(repositoryRoot, 'apps', 'control-plane', 'src', 'presence-console.ts'),
      'utf8',
    );
    expect(source).toMatch(/What this proves/u);
    expect(source).toMatch(/What this does not prove/u);
    for (const disclaimed of [
      'not \\*who\\* the person is',
      'not that a human read it rather than a program',
      'No TPM, no biometric',
    ]) {
      expect(source).toMatch(new RegExp(disclaimed, 'u'));
    }
  });

  // ---------------------------------------------------------------- AC 9 and AC 10

  it('lists an uncertain row, closes it only with a proof, and records the conclusion append-only', async () => {
    const h = await seeded();
    const { job, key, ledger } = await uncertainRow(h);

    const listed = await h.decisions.reconciliationsList();
    expect(listed.map((item) => item.idempotencyKey)).toEqual([key]);
    expect(listed[0]).toMatchObject({ state: REQUEST_UNCERTAIN, reconciliationId: null });
    const before = await h.decisions.reconciliationsGet(key);
    expect(before?.reconciliations).toEqual([]);

    // AC 10 negative control: a caller on the human-decision surface, with no proof.
    await expect(
      h.decisions.reconciliationsRecord({
        idempotencyKey: key,
        expectedRevision: ledger.revision,
        outcome: 'effect_occurred',
        note: 'Provider shows one render',
      }),
    ).rejects.toMatchObject({ code: HUMAN_PRESENCE_PROOF_REQUIRED });
    expect(h.store.getLedgerRequest(key)).toEqual(ledger);

    // AC 10 positive control.
    const proof = await challenge(h, {
      purpose: 'ledger_reconciliation',
      subjectId: key,
      subjectRevision: ledger.revision,
      decision: 'effect_occurred',
    });
    const marker = 'Checked the provider console; exactly one render exists.';
    const closed = await h.decisions.reconciliationsRecord({
      idempotencyKey: key,
      expectedRevision: ledger.revision,
      outcome: 'effect_occurred',
      note: marker,
      presence: { proofId: proof.proofId, code: proof.code },
    });

    expect(closed.request.state).toBe('succeeded');
    expect(closed.request.revision).toBe(ledger.revision + 1);
    expect(closed.reconciliations).toHaveLength(1);
    expect(closed.reconciliations[0]).toMatchObject({
      sequence: 1,
      // Clarification 3: closing the row must not erase the fact that it was uncertain.
      fromState: REQUEST_UNCERTAIN,
      observedOutcome: 'effect_occurred',
      resultingState: 'succeeded',
      reconciledBy: 'local_user',
      note: marker,
      presenceProofId: proof.proofId,
    });
    expect(
      closed.request.reconciliationId,
      'the closed row points at the record that closed it',
    ).toBe(closed.reconciliations[0]?.id);
    expect(h.store.listJobEvents(job.id, { limit: 200 }).at(-1)).toMatchObject({
      eventType: 'request_reconciled',
    });

    // Append-only, enforced by the database rather than by convention.
    const direct = new DatabaseSync(h.store.databasePathForTesting());
    expect(
      (
        direct.prepare('SELECT COUNT(*) AS count FROM ledger_reconciliations').get() as {
          count: number;
        }
      ).count,
    ).toBe(1);
    expect(() =>
      direct.prepare("UPDATE ledger_reconciliations SET note = 'rewritten'").run(),
    ).toThrow(/LEDGER_RECONCILIATIONS_APPEND_ONLY/u);
    expect(() => direct.prepare('DELETE FROM ledger_reconciliations').run()).toThrow(
      /LEDGER_RECONCILIATIONS_APPEND_ONLY/u,
    );
    direct.close();

    // A settled row is no longer reconcilable, and the refusal is distinct from a stale revision.
    const second = await challenge(h, {
      purpose: 'ledger_reconciliation',
      subjectId: key,
      subjectRevision: closed.request.revision,
      decision: 'effect_did_not_occur',
    });
    await expect(
      h.decisions.reconciliationsRecord({
        idempotencyKey: key,
        expectedRevision: closed.request.revision,
        outcome: 'effect_did_not_occur',
        presence: { proofId: second.proofId, code: second.code },
      }),
    ).rejects.toMatchObject({ code: RECONCILIATION_NOT_UNCERTAIN });
    expect(h.store.getLedgerRequest(key)?.state).toBe('succeeded');
    expect(h.store.listLedgerReconciliations(key)).toHaveLength(1);
  });

  it('refuses a conclusion recorded against a revision that has moved', async () => {
    const h = await seeded();
    const { key, ledger } = await uncertainRow(h);
    const proof = await challenge(h, {
      purpose: 'ledger_reconciliation',
      subjectId: key,
      subjectRevision: ledger.revision,
      decision: 'effect_did_not_occur',
    });
    await expect(
      h.decisions.reconciliationsRecord({
        idempotencyKey: key,
        expectedRevision: ledger.revision + 5,
        outcome: 'effect_did_not_occur',
        presence: { proofId: proof.proofId, code: proof.code },
      }),
    ).rejects.toMatchObject({ code: RECONCILIATION_REVISION_CONFLICT });
    expect(h.store.getLedgerRequest(key)).toEqual(ledger);

    // Positive control: the same proof at the revision the row is actually at is accepted, and
    // `effect_did_not_occur` lands on the one re-executable state (D-073).
    const recorded = await h.decisions.reconciliationsRecord({
      idempotencyKey: key,
      expectedRevision: ledger.revision,
      outcome: 'effect_did_not_occur',
      presence: { proofId: proof.proofId, code: proof.code },
    });
    expect(recorded.request.state).toBe('failed');
  });

  /**
   * D-073 is unchanged by M03F, and this is the assertion that says so.
   *
   * A row that may already have produced an external effect is still closable only by a person. No
   * sweep, however many times it runs, may tidy one away or move it — the row is the only evidence
   * the effect might exist.
   */
  it('lets no sweep close an uncertain row, however many times it runs', async () => {
    const h = await seeded();
    const { key, ledger } = await uncertainRow(h);
    for (const pass of [1, 2, 3, 4, 5]) {
      // Far enough past every deadline in the system, including the approval TTL, so the sweeps
      // below have work to do rather than returning immediately.
      h.clock.advance(APPROVAL_REQUEST_TTL_MILLISECONDS + ACTION_ATTEMPT_DEADLINE_MILLISECONDS + 1);
      h.store.enforceDeadlines(`corr_deadline_${String(pass)}`);
      h.store.recoverExpired(`corr_lease_${String(pass)}`);
      h.decisions.expireOverdue({ correlationId: `corr_expiry_${String(pass)}` });
    }
    expect(h.store.getLedgerRequest(key), 'no sweep may move an uncertain row').toEqual(ledger);
    expect(h.store.listLedgerReconciliations(key)).toEqual([]);
    expect((await h.decisions.reconciliationsList()).map((item) => item.idempotencyKey)).toEqual([
      key,
    ]);

    // Positive control for the sweeps: they are running and they are capable of moving things —
    // the approval prepared by the fixture is expired by the very sweep that left the ledger row
    // alone. Without this the assertion above would pass just as well if nothing ran at all.
    expect(h.store.getApprovalRequest(h.request.id)?.state).toBe('expired');
  });

  it('issues no UPDATE or DELETE against either append-only presence table', () => {
    const source = readFileSync(
      path.join(repositoryRoot, 'packages', 'persistence', 'src', 'index.ts'),
      'utf8',
    );
    for (const table of [
      'human_presence_proofs',
      'human_presence_proof_consumptions',
      'ledger_reconciliations',
    ]) {
      expect(source).not.toMatch(new RegExp(`UPDATE\\s+${table}`, 'iu'));
      expect(source).not.toMatch(new RegExp(`DELETE\\s+FROM\\s+${table}`, 'iu'));
      expect(source, `${table} is written by INSERT only`).toMatch(
        new RegExp(`INSERT INTO ${table}`, 'u'),
      );
    }
  });

  // ---------------------------------------------------------------- AC 11

  it('writes only allowlisted presence and reconciliation audit payloads', async () => {
    const h = await seeded();
    const { key, ledger } = await uncertainRow(h);
    const noteMarker = 'do-not-persist-this-reconciliation-note';
    const proof = await challenge(h, {
      purpose: 'ledger_reconciliation',
      subjectId: key,
      subjectRevision: ledger.revision,
      decision: 'effect_occurred',
    });
    await expect(
      h.decisions.reconciliationsRecord({
        idempotencyKey: key,
        expectedRevision: ledger.revision,
        outcome: 'effect_occurred',
        note: noteMarker,
      }),
    ).rejects.toMatchObject({ code: HUMAN_PRESENCE_PROOF_REQUIRED });
    await h.decisions.reconciliationsRecord({
      idempotencyKey: key,
      expectedRevision: ledger.revision,
      outcome: 'effect_occurred',
      note: noteMarker,
      presence: { proofId: proof.proofId, code: proof.code },
    });
    await h.decisions.reconciliationsList();
    await h.decisions.reconciliationsGet(key);

    expect(h.store.auditPayloads('presence_challenge_issued')).toEqual([
      { purpose: 'ledger_reconciliation', subjectRevision: ledger.revision },
    ]);
    expect(h.store.auditPayloads('presence_proof_rejected')).toEqual([
      { purpose: 'ledger_reconciliation', verdict: HUMAN_PRESENCE_PROOF_REQUIRED },
    ]);
    expect(h.store.auditPayloads('reconciliations_record')).toEqual([
      { revision: ledger.revision + 1, verdict: 'effect_occurred' },
    ]);
    expect(h.store.auditPayloads('reconciliations_list')).toEqual([{}]);
    expect(h.store.auditPayloads('reconciliations_get')).toEqual([{}]);

    for (const operation of [
      'presence_challenge_issued',
      'presence_proof_rejected',
      'reconciliations_record',
      'reconciliations_list',
      'reconciliations_get',
    ]) {
      const payloads = h.store.auditPayloads(operation);
      expect(JSON.stringify(payloads), `${operation} must not carry the note`).not.toContain(
        noteMarker,
      );
      expect(JSON.stringify(payloads)).not.toContain(proof.code);
      for (const key_ of Object.keys(payloads[0] ?? {})) {
        expect(key_.toLowerCase(), `${operation}.${key_} must not name a path`).not.toContain(
          'path',
        );
      }
    }

    // The note is still durable where a person can read it — in the append-only record.
    expect(h.store.listLedgerReconciliations(key)[0]?.note).toBe(noteMarker);
    // And the job event carries identity and machine state only.
    const events = h.store
      .listJobEvents(h.store.getLedgerRequest(key)!.jobId, { limit: 200 })
      .filter((event) => event.eventType === 'request_reconciled');
    expect(events).toHaveLength(1);
    expect(events[0]?.payload).toEqual({ idempotencyKey: key, requestState: 'succeeded' });
  });

  it('strips an unregistered presence audit field and still commits the row', () => {
    const h = harness();
    h.store.recordAudit('corr_strip', 'presence_challenge_issued', 'presence_x', {
      purpose: 'approval_decision',
      subjectRevision: 1,
      code: 'must not survive',
    });
    const payloads = h.store.auditPayloads('presence_challenge_issued');
    expect(payloads).toHaveLength(1);
    expect(payloads[0]).toMatchObject({ purpose: 'approval_decision', subjectRevision: 1 });
    expect(payloads[0]).not.toHaveProperty('code');
    expect(payloads[0]?.strippedFieldCount).toBe(1);
  });

  // ---------------------------------------------------------------- AC 12

  it('adds nothing to the MCP surface and mentions neither presence nor reconciliation there', () => {
    expect(MCP_TOOL_SPECS).toHaveLength(11);
    const serialized = JSON.stringify(MCP_TOOL_SPECS).toLowerCase();
    // `uncertain` and `uncertain_side_effect` legitimately appear in the fake-scenario enum, which
    // is M01 vocabulary and not this task's; the words checked here are the ones M03F introduced.
    for (const forbidden of ['presence', 'reconcil', 'human_decision']) {
      expect(serialized).not.toContain(forbidden);
    }
  });

  it('refuses every decision when no issuance channel is configured', async () => {
    // Fail closed: a runtime with no way to reach a person cannot show that a person is there, and
    // the safe answer to "we cannot ask" is "no", not "proceed without asking".
    const h = await seeded();
    const withoutChannel = new HumanDecisionApplication(h.store, h.clock);
    await expect(
      withoutChannel.presenceChallengeCreate({
        purpose: 'approval_decision',
        subjectId: h.request.id,
        subjectRevision: 1,
        decision: 'approve',
      }),
    ).rejects.toMatchObject({ code: 'HUMAN_PRESENCE_CHANNEL_UNAVAILABLE' });
    await expect(
      withoutChannel.approvalsDecide({
        requestId: h.request.id,
        expectedRevision: 1,
        decision: 'approve',
      }),
    ).rejects.toMatchObject({ code: HUMAN_PRESENCE_PROOF_REQUIRED });
    expect(h.store.getApprovalRequest(h.request.id)?.state).toBe('pending');
  });

  it('keeps the fake worker path untouched by the new tables', async () => {
    const h = harness();
    const project = await h.application.projectsCreate('Worker project');
    const job = await h.application.fakeJobsEnqueue(kocFixture(project.id));
    const worker = new FakeWorker(
      h.store,
      new ManagedAssetStore(path.join(h.root, 'assets')),
      new DeterministicFakeAdapter({ stepDelayMilliseconds: 0 }),
      { owner: 'presence-worker', leaseMilliseconds: LEASE_MILLISECONDS },
    );
    expect(await worker.processOne()).toBe(true);
    expect(h.store.getJob(job.id)?.state).toBe('succeeded');
    expect(await h.decisions.reconciliationsList()).toEqual([]);
  });
});
