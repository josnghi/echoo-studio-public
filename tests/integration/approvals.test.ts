import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { EchooApplication, HumanDecisionApplication } from '../../packages/application/src/index';
import {
  APPROVAL_LOCAL_USER_PRINCIPAL,
  APPROVAL_NOT_PENDING,
  APPROVAL_REQUEST_TTL_MILLISECONDS,
  APPROVAL_REVISION_CONFLICT,
  approvalStates,
  type ApprovalSummary,
} from '../../packages/contracts/src/index';
import { MCP_TOOL_SPECS } from '../../packages/mcp-contracts/src/index';
import { SqliteStore } from '../../packages/persistence/src/index';
import { FakeClock, RecordingPresenceChannel } from '../helpers/runtime';

// Current-head checks follow the shipped SQL files; historical prefix checks stay fixed.
const currentMigrationVersions = readdirSync(
  path.resolve(__dirname, '../../packages/persistence/migrations'),
)
  .filter((name) => /^\d{3}_.+\.sql$/u.test(name))
  .map((name) => Number(name.slice(0, 3)))
  .sort((a, b) => a - b);

const repositoryRoot = path.resolve(__dirname, '..', '..');
const canonicalMigrations = path.join(repositoryRoot, 'packages', 'persistence', 'migrations');

describe('approval inbox', () => {
  const cleanups: Array<() => void> = [];
  afterEach(() => {
    for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  });

  function temporaryRoot(): string {
    const root = mkdtempSync(path.join(tmpdir(), 'echoo-approval-'));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    return root;
  }

  function harness(clock?: FakeClock) {
    const root = temporaryRoot();
    const databasePath = path.join(root, 'echoo.sqlite');
    const store = new SqliteStore(databasePath, clock);
    cleanups.push(() => store.close());
    const presence = new RecordingPresenceChannel();
    const service = new HumanDecisionApplication(store, clock, presence);
    return {
      root,
      databasePath,
      store,
      presence,
      service,
      application: new EchooApplication(store),
      decisions: presentUser(service, store, presence),
    };
  }

  /**
   * The human-decision surface, driven by someone who is actually at the console.
   *
   * Since M03F an approval also has to spend a proof issued over a channel the browser cannot read
   * (KI-105). These tests are about the approval ledger — the transitions, the append-only record,
   * the revision precondition — and `human-presence.test.ts` owns the proof rules, so this wrapper
   * plays the part of the person: it asks for a proof for the decision about to be made and reads
   * the code off the out-of-band channel, exactly as a user reads it off their terminal.
   *
   * It is a helper in a test and deliberately nothing like it exists in `packages/`. No product
   * code path can mint a proof for itself; every one of these calls goes through the same
   * `presenceChallengeCreate` a Studio user does, and the code still never crosses the transport.
   */
  function presentUser(
    service: HumanDecisionApplication,
    store: SqliteStore,
    presence: RecordingPresenceChannel,
  ) {
    return {
      approvalsList: service.approvalsList.bind(service),
      approvalsGet: service.approvalsGet.bind(service),
      expireOverdue: service.expireOverdue.bind(service),
      approvalsDecide: async (input: {
        requestId: string;
        expectedRevision: number;
        decision: 'approve' | 'reject';
        note?: string;
      }) => {
        const challenge = await service.presenceChallengeCreate({
          purpose: 'approval_decision',
          subjectId: input.requestId,
          // The proof binds to the revision the row is actually at. A caller submitting a *stale*
          // `expectedRevision` still reaches the ledger's own precondition, which is the point of
          // the tests that do it.
          subjectRevision: store.getApprovalRequest(input.requestId)?.revision ?? 1,
          decision: input.decision,
        });
        return service.approvalsDecide({
          ...input,
          presence: {
            proofId: challenge.proofId,
            code: presence.codeFor(challenge.proofId),
          },
        });
      },
    };
  }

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

  async function seeded(clock?: FakeClock) {
    const h = harness(clock);
    const project = await h.application.projectsCreate('Approval project');
    const profile = await h.application.kocProfilesCreate({
      projectId: project.id,
      ...profileFields('Beauty channel'),
    });
    const script = await h.application.kocScriptsCreate({
      projectId: project.id,
      profileId: profile.id,
      title: 'Approval script',
      brief: 'Brief',
      burnSubtitles: false,
      scenes: [scene(1), scene(2)],
      referenceIds: [],
    });
    const report = await h.application.preflightRun(script.id);
    return { ...h, project, profile, script, report };
  }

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

  const prepareInput = (scriptId: string, reportId: string) => ({
    scriptId,
    kind: 'paid_generation',
    summary: summary(reportId),
  });

  // AC 1
  it('applies migration 007 and upgrades a version-6 database in place exactly once', () => {
    const { store } = harness();
    expect(store.migrationVersions()).toEqual(currentMigrationVersions);

    const root = temporaryRoot();
    const databasePath = path.join(root, 'legacy.sqlite');
    const upTo006 = path.join(root, 'migrations-001-006');
    mkdirSync(upTo006);
    // Everything up to and including 006, derived from the numeric prefix rather than an
    // exclusion list: naming the files to leave out means every later migration has to remember to
    // add itself here, and forgetting produces a version gap rather than a clear failure.
    for (const name of readdirSync(canonicalMigrations).filter(
      (file) => Number(file.slice(0, 3)) <= 6,
    )) {
      copyFileSync(path.join(canonicalMigrations, name), path.join(upTo006, name));
    }

    const legacy = new SqliteStore(databasePath, undefined, { migrationsDirectory: upTo006 });
    expect(legacy.migrationVersions()).toEqual([1, 2, 3, 4, 5, 6]);
    const project = legacy.createProject('Pre-existing project', 'corr_legacy');
    const profile = legacy.createKocProfile(project.id, profileFields('Kept profile'), 'corr_x');
    legacy.close();
    const script = insertLegacyScript(databasePath, project.id, profile.id, 'Kept script');

    const upgraded = new SqliteStore(databasePath, undefined, {
      migrationsDirectory: canonicalMigrations,
    });
    expect(upgraded.migrationVersions()).toEqual(currentMigrationVersions);
    expect(upgraded.migrationVersions().filter((version) => version === 7)).toHaveLength(1);
    expect(upgraded.getProject(project.id)).toEqual(project);
    expect(upgraded.getKocScript(script.id)?.title).toBe('Kept script');
    expect(upgraded.listApprovalRequests()).toEqual([]);
    upgraded.close();

    const reopened = new SqliteStore(databasePath, undefined, {
      migrationsDirectory: canonicalMigrations,
    });
    cleanups.push(() => reopened.close());
    expect(reopened.migrationVersions(), 'migration 007 must not reapply').toEqual(
      currentMigrationVersions,
    );
    expect(reopened.getKocScript(script.id)?.title).toBe('Kept script');
  });

  // AC 2
  it('prepares a pending request and records approve and reject in one transaction each', async () => {
    for (const [decision, expectedState] of [
      ['approve', 'approved'],
      ['reject', 'rejected'],
    ] as const) {
      const { application, decisions, store, script, report } = await seeded();
      const request = await application.approvalsPrepare(prepareInput(script.id, report.id));
      expect(request).toMatchObject({
        state: 'pending',
        revision: 1,
        kind: 'paid_generation',
        jobId: null,
        decidedAt: null,
        decidedBy: null,
        decisionNote: '',
      });
      expect(store.listApprovalDecisions(request.id), 'preparing decides nothing').toEqual([]);

      const decided = await decisions.approvalsDecide({
        requestId: request.id,
        expectedRevision: 1,
        decision,
        note: 'Checked the estimate',
      });
      expect(decided).toMatchObject({
        state: expectedState,
        revision: 2,
        decidedBy: APPROVAL_LOCAL_USER_PRINCIPAL,
        decisionNote: 'Checked the estimate',
      });
      expect(decided.decidedAt).not.toBeNull();

      const ledger = store.listApprovalDecisions(request.id);
      expect(ledger).toHaveLength(1);
      expect(ledger[0]).toMatchObject({
        sequence: 1,
        fromState: 'pending',
        toState: expectedState,
        decidedBy: APPROVAL_LOCAL_USER_PRINCIPAL,
      });

      const detail = await decisions.approvalsGet(request.id);
      expect(detail?.request.state).toBe(expectedState);
      expect(detail?.decisions).toHaveLength(1);
    }
  });

  it('rolls the request back when its ledger row cannot be written', async () => {
    const { application, decisions, store, script, report } = await seeded();
    const request = await application.approvalsPrepare(prepareInput(script.id, report.id));

    // Fault injection at the level the guarantee lives: a trigger makes the ledger insert abort
    // after the request row has already been updated inside the same transaction. If those were
    // two commits, the request would be left decided with nothing recording who decided it.
    const direct = new DatabaseSync(pathOf(store));
    direct.exec(
      `CREATE TRIGGER test_block_decision_insert BEFORE INSERT ON approval_decisions
       BEGIN SELECT RAISE(ABORT, 'TEST_LEDGER_UNAVAILABLE'); END`,
    );

    await expect(
      decisions.approvalsDecide({
        requestId: request.id,
        expectedRevision: 1,
        decision: 'approve',
        note: 'Should not survive',
      }),
    ).rejects.toThrow(/TEST_LEDGER_UNAVAILABLE/u);

    const afterFailure = store.getApprovalRequest(request.id);
    expect(afterFailure?.state, 'a request may not be decided without its ledger row').toBe(
      'pending',
    );
    expect(afterFailure?.revision).toBe(1);
    expect(afterFailure?.decidedAt).toBeNull();
    expect(afterFailure?.decisionNote).toBe('');
    expect(store.listApprovalDecisions(request.id)).toEqual([]);

    // Positive control: with the ledger writable again the same decision commits, so the rollback
    // above proves atomicity rather than a permanently broken route.
    direct.exec('DROP TRIGGER test_block_decision_insert');
    direct.close();
    const decided = await decisions.approvalsDecide({
      requestId: request.id,
      expectedRevision: 1,
      decision: 'approve',
    });
    expect(decided.state).toBe('approved');
    expect(store.listApprovalDecisions(request.id)).toHaveLength(1);
  });

  // AC 3
  it('refuses a second decision on a stale revision without changing anything', async () => {
    const { application, decisions, store, script, report } = await seeded();
    const request = await application.approvalsPrepare(prepareInput(script.id, report.id));
    await decisions.approvalsDecide({
      requestId: request.id,
      expectedRevision: 1,
      decision: 'approve',
      note: 'First',
    });

    await expect(
      decisions.approvalsDecide({
        requestId: request.id,
        expectedRevision: 1,
        decision: 'reject',
        note: 'Second',
      }),
    ).rejects.toMatchObject({
      name: 'ApplicationError',
      code: APPROVAL_REVISION_CONFLICT,
      category: 'conflict',
    });

    const after = store.getApprovalRequest(request.id);
    expect(after?.state, 'state must not change').toBe('approved');
    expect(after?.revision).toBe(2);
    expect(after?.decisionNote).toBe('First');
    expect(store.listApprovalDecisions(request.id), 'no second ledger row').toHaveLength(1);

    // A caller that reloads and submits the current revision gets the distinct "already decided"
    // code, so the two failures are told apart rather than collapsed.
    await expect(
      decisions.approvalsDecide({
        requestId: request.id,
        expectedRevision: 2,
        decision: 'reject',
      }),
    ).rejects.toMatchObject({ code: APPROVAL_NOT_PENDING, category: 'conflict' });
    expect(store.listApprovalDecisions(request.id)).toHaveLength(1);

    // Positive control: a fresh request at its current revision is accepted, so the refusals above
    // prove the precondition rather than a broken route.
    const second = await application.approvalsPrepare(prepareInput(script.id, report.id));
    expect(
      (
        await decisions.approvalsDecide({
          requestId: second.id,
          expectedRevision: 1,
          decision: 'approve',
        })
      ).state,
    ).toBe('approved');
  });

  // AC 4
  it('refuses to update or delete a decision row at the database level', async () => {
    const { application, decisions, store, script, report } = await seeded();
    const request = await application.approvalsPrepare(prepareInput(script.id, report.id));
    await decisions.approvalsDecide({
      requestId: request.id,
      expectedRevision: 1,
      decision: 'approve',
      note: 'Original',
    });

    const direct = new DatabaseSync(pathOf(store));
    // Positive control: the row is readable and the connection works, so the two refusals below
    // are the triggers firing rather than a broken handle.
    expect(
      (
        direct.prepare('SELECT COUNT(*) AS count FROM approval_decisions').get() as {
          count: number;
        }
      ).count,
    ).toBe(1);
    expect(() =>
      direct.prepare("UPDATE approval_decisions SET decision_note = 'rewritten'").run(),
    ).toThrow(/APPROVAL_DECISIONS_APPEND_ONLY/u);
    expect(() => direct.prepare('DELETE FROM approval_decisions').run()).toThrow(
      /APPROVAL_DECISIONS_APPEND_ONLY/u,
    );
    direct.close();

    expect(store.listApprovalDecisions(request.id)[0]?.decisionNote).toBe('Original');
  });

  it('issues no UPDATE or DELETE against the decision ledger anywhere in the runtime', () => {
    // The triggers above prove the database refuses. This proves no code path even tries, so a
    // future edit that attempted one would fail loudly here rather than at run time.
    const source = readFileSync(
      path.join(repositoryRoot, 'packages', 'persistence', 'src', 'index.ts'),
      'utf8',
    );
    expect(source).not.toMatch(/UPDATE\s+approval_decisions/iu);
    expect(source).not.toMatch(/DELETE\s+FROM\s+approval_decisions/iu);
    expect(source, 'the ledger is written by INSERT only').toMatch(
      /INSERT INTO approval_decisions/u,
    );
  });

  it('reaches every declared state, including the one no person authors', async () => {
    const clock = new FakeClock(new Date('2026-08-23T00:00:00.000Z'));
    const { application, decisions, store, script, report } = await seeded(clock);
    const pending = await application.approvalsPrepare(prepareInput(script.id, report.id));
    const approved = await application.approvalsPrepare(prepareInput(script.id, report.id));
    const rejected = await application.approvalsPrepare(prepareInput(script.id, report.id));
    await decisions.approvalsDecide({
      requestId: approved.id,
      expectedRevision: 1,
      decision: 'approve',
    });
    await decisions.approvalsDecide({
      requestId: rejected.id,
      expectedRevision: 1,
      decision: 'reject',
    });

    // Negative control for the sweep: nothing is overdue yet, so nothing moves.
    expect(decisions.expireOverdue()).toBe(0);
    expect(store.getApprovalRequest(pending.id)?.state).toBe('pending');

    clock.advance(APPROVAL_REQUEST_TTL_MILLISECONDS + 1);
    expect(decisions.expireOverdue()).toBe(1);
    const expired = store.getApprovalRequest(pending.id);
    expect(expired?.state).toBe('expired');
    expect(expired?.decidedBy, 'a clock is never a person').toBe('system_expiry');
    expect(store.listApprovalDecisions(pending.id)).toMatchObject([
      { fromState: 'pending', toState: 'expired', decidedBy: 'system_expiry' },
    ]);

    // A decided request is never swept, and an expired one can no longer be decided.
    expect(decisions.expireOverdue()).toBe(0);
    expect(store.getApprovalRequest(approved.id)?.state).toBe('approved');
    await expect(
      decisions.approvalsDecide({
        requestId: pending.id,
        expectedRevision: 2,
        decision: 'approve',
      }),
    ).rejects.toMatchObject({ code: APPROVAL_NOT_PENDING });

    // A request prepared after the sweep is pending again, so all four states coexist.
    const stillPending = await application.approvalsPrepare(prepareInput(script.id, report.id));
    expect(store.getApprovalRequest(stillPending.id)?.state).toBe('pending');

    const states = new Set(
      (await decisions.approvalsList({ limit: 50 })).map((request) => request.state),
    );
    expect([...states].sort()).toEqual([...approvalStates].sort());
    for (const state of approvalStates) {
      expect(
        (await decisions.approvalsList({ state })).every((request) => request.state === state),
        `${state} filter`,
      ).toBe(true);
    }
  });

  // AC 6
  it('never exposes approvals through MCP', () => {
    expect(MCP_TOOL_SPECS).toHaveLength(11);
    const serialized = JSON.stringify(MCP_TOOL_SPECS);
    for (const forbidden of ['approval', 'approvals', 'approval_requests', 'decision']) {
      expect(serialized.toLowerCase()).not.toContain(forbidden);
    }
  });

  // AC 7
  it('writes only allowlisted approval audit payloads and never the decision note', async () => {
    const marker = 'do-not-persist-this-note';
    const { application, decisions, store, script, report } = await seeded();
    const request = await application.approvalsPrepare(prepareInput(script.id, report.id));
    await decisions.approvalsDecide({
      requestId: request.id,
      expectedRevision: 1,
      decision: 'approve',
      note: marker,
    });
    await decisions.approvalsList();
    await decisions.approvalsGet(request.id);

    expect(store.auditPayloads('approvals_prepare')).toEqual([{ revision: 1, state: 'pending' }]);
    expect(store.auditPayloads('approvals_decide')).toEqual([
      // M06-1c §6 adds the two machine values that answer "who was present, and when did they prove
      // it". `presenceMode` is deliberately not named after the concept it records: any audit key
      // containing "authorization" is stripped by the closed allowlist, silently, and a test
      // asserting on a stripped key would pass for the wrong reason.
      { revision: 2, state: 'approved', presenceMode: 'per_action', presenceRequired: true },
    ]);
    expect(store.auditPayloads('approvals_list')).toEqual([{}]);
    expect(store.auditPayloads('approvals_get')).toEqual([{}]);

    for (const operation of [
      'approvals_prepare',
      'approvals_decide',
      'approvals_list',
      'approvals_get',
    ]) {
      const payloads = store.auditPayloads(operation);
      expect(JSON.stringify(payloads)).not.toContain(marker);
      for (const key of Object.keys(payloads[0] ?? {})) {
        expect(key.toLowerCase(), `${operation}.${key} must not name a path`).not.toContain('path');
      }
    }

    // The note itself is still durable where the user can read it — in the ledger, not the audit.
    expect(store.listApprovalDecisions(request.id)[0]?.decisionNote).toBe(marker);
  });

  it('strips an unregistered approval audit field and still commits the row', () => {
    const { store } = harness();
    store.recordAudit('corr_strip', 'approvals_decide', 'approval_x', {
      revision: 2,
      state: 'approved',
      decisionNote: 'must not survive',
    });
    const payloads = store.auditPayloads('approvals_decide');
    expect(payloads).toHaveLength(1);
    expect(payloads[0]).toMatchObject({ revision: 2, state: 'approved' });
    expect(payloads[0]).not.toHaveProperty('decisionNote');
    expect(payloads[0]?.strippedFieldCount).toBe(1);
  });

  it('rejects a prepared summary that carries anything but identifiers, counts, and an estimate', async () => {
    const { application, script, report } = await seeded();
    await expect(
      application.approvalsPrepare({
        ...prepareInput(script.id, report.id),
        summary: { ...summary(report.id), operatorNote: 'free text' },
      }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT', category: 'validation' });

    await expect(
      application.approvalsPrepare({
        ...prepareInput(script.id, report.id),
        scriptId: 'koc_script_missing',
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND', category: 'not_found' });

    // Positive control: the same call without the extra field is accepted.
    expect((await application.approvalsPrepare(prepareInput(script.id, report.id))).state).toBe(
      'pending',
    );
  });

  it('reports a missing request rather than inventing one', async () => {
    const { decisions } = await seeded();
    expect(await decisions.approvalsGet('approval_missing')).toBeNull();
    await expect(
      decisions.approvalsDecide({
        requestId: 'approval_missing',
        expectedRevision: 1,
        decision: 'approve',
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND', category: 'not_found' });
  });
});

/** The store does not expose its file path; tests that need a second handle derive it here. */
function pathOf(store: SqliteStore): string {
  return store.databasePathForTesting();
}

/**
 * Inserts a `koc_scripts` row using the column list that existed before migration `008`, so an
 * upgrade test can seed a database that is still at an older migration.
 */
function insertLegacyScript(
  databasePath: string,
  projectId: string,
  profileId: string,
  title: string,
): { id: string } {
  const database = new DatabaseSync(databasePath);
  const id = `koc_script_${title.replaceAll(/[^a-z0-9]/giu, '').toLowerCase()}`;
  database
    .prepare(
      `INSERT INTO koc_scripts (
         id, project_id, profile_id, contract_version, title, brief, scenes_json,
         reference_ids_json, revision, created_at, updated_at
       ) VALUES (?, ?, ?, 1, ?, '', ?, '[]', 1, '2026-08-23T00:00:00.000Z', '2026-08-23T00:00:00.000Z')`,
    )
    .run(
      id,
      projectId,
      profileId,
      title,
      JSON.stringify([{ order: 1, description: 'Scene 1 action', durationSeconds: 5 }]),
    );
  database.close();
  return { id };
}
