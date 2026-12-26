import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { EchooApplication, HumanDecisionApplication } from '../../packages/application/src/index';
import { ManagedAssetStore } from '../../packages/asset-store/src/index';
import {
  decisionOperations,
  PRESENCE_POLICY_SESSION_REQUIRED,
  PRESENCE_SESSION_DEFAULT_TTL_SECONDS,
  PRESENCE_SESSION_EXPIRED,
  PRESENCE_SESSION_NOT_OPEN,
  PRESENCE_SESSION_RUNTIME_MISMATCH,
  type ApprovalSummary,
} from '../../packages/contracts/src/index';
import { loopbackOperations } from '../../packages/loopback-transport/src/contracts/index';
import { MCP_TOOL_SPECS } from '../../packages/mcp-contracts/src/index';
import { SqliteStore } from '../../packages/persistence/src/index';
import { FakeClock, RecordingPresenceChannel } from '../helpers/runtime';

/**
 * M06-1c §6. The presence session and the presence switch.
 *
 * Both were authorized by the Product Owner on 2026-09-09 and both change **only** the presence
 * step. What is pinned here is the shape of that step and nothing else: approval, budget, the spend
 * cap and the retry rules are proved by `live-slice.test.ts` and are untouched.
 *
 * Every rule below has a negative control with its positive control beside it, because each one is
 * a gate: a test that only shows the gate opening cannot tell a working gate from a missing one.
 */
describe('presence sessions and the presence switch', () => {
  const cleanups: Array<() => void> = [];
  afterEach(() => {
    for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  });

  function harness(clock = new FakeClock()) {
    const root = mkdtempSync(path.join(tmpdir(), 'echoo-presence-'));
    const store = new SqliteStore(path.join(root, 'echoo.sqlite'), clock);
    cleanups.push(() => {
      store.close();
      rmSync(root, { recursive: true, force: true });
    });
    const presence = new RecordingPresenceChannel();
    const assets = new ManagedAssetStore(path.join(root, 'assets'));
    const runtimeInstanceId = 'runtime_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    return {
      root,
      clock,
      store,
      presence,
      runtimeInstanceId,
      application: new EchooApplication(store, assets),
      decisions: new HumanDecisionApplication(store, clock, presence, runtimeInstanceId),
    };
  }

  type Harness = ReturnType<typeof harness>;

  /** Unlocks the Studio the way a person does: ask for a code, read it, type it back. */
  async function unlock(h: Harness) {
    const state = await h.decisions.presenceState();
    const challenge = await h.decisions.presenceChallengeCreate({
      purpose: 'presence_session',
      subjectId: state.runtimeInstanceId,
      subjectRevision: state.policy.revision,
      decision: 'unlock',
    });
    const notice = h.presence.notices.at(-1);
    if (!notice) throw new Error('the issuance channel published nothing');
    return h.decisions.presenceSessionOpen({ proofId: challenge.proofId, code: notice.code });
  }

  const summary = (reportId: string): ApprovalSummary => ({
    scriptRevision: 1,
    profileRevision: 1,
    sceneCount: 2,
    referenceCount: 0,
    capabilityCount: 1,
    estimatedCredits: 0,
    preflightVerdict: 'ready',
    preflightReportId: reportId,
  });

  /** A script that preflights ready, so an approval can be prepared against it. */
  async function seededScript(h: Harness, label: string) {
    const project = await h.application.projectsCreate(`${label} project`);
    const profile = await h.application.kocProfilesCreate({
      projectId: project.id,
      profileName: `${label} channel`,
      platform: 'TikTok',
      language: 'vi',
      aspectRatio: '9:16',
      speakingVoice: '',
      targetAudience: 'Vietnamese women 20-30',
      channelTopics: ['skincare'],
      tone: 'Friendly',
      callToAction: 'Follow for more',
      brandRules: [],
      prohibitedClaims: [],
    });
    const script = await h.application.kocScriptsCreate({
      projectId: project.id,
      profileId: profile.id,
      title: `${label} script`,
      brief: 'Brief',
      burnSubtitles: false,
      scenes: [
        { order: 1, description: 'Scene 1 action', durationSeconds: 5 },
        { order: 2, description: 'Scene 2 action', durationSeconds: 5 },
      ],
      referenceIds: [],
    });
    const report = await h.application.preflightRun(script.id);
    expect(report.verdict).toBe('ready');
    return { project, script, report };
  }

  async function preparedApproval(h: Harness, label: string) {
    const seed = await seededScript(h, label);
    return h.application.approvalsPrepare({
      scriptId: seed.script.id,
      // A non-live kind on purpose. What is under test here is the presence step alone; binding a
      // whole generation intent would test the live path's own rules again, which `live-slice`
      // already pins.
      kind: 'studio_generation',
      summary: summary(seed.report.id),
    });
  }

  it('starts a fresh database switched on and locked, without anybody choosing it', async () => {
    const h = harness();
    const state = await h.decisions.presenceState();
    expect(state.policy.presenceRequired).toBe(true);
    expect(state.policy.sessionTtlSeconds).toBe(PRESENCE_SESSION_DEFAULT_TTL_SECONDS);
    expect(state.session).toBeNull();
    expect(state.runtimeInstanceId).toBe(h.runtimeInstanceId);
  });

  it('lets two consecutive approvals through one unlock, and asks for exactly one code', async () => {
    const h = harness();
    const session = await unlock(h);
    expect(h.presence.notices).toHaveLength(1);

    for (const label of ['First', 'Second']) {
      const request = await preparedApproval(h, label);
      const decided = await h.decisions.approvalsDecide({
        requestId: request.id,
        expectedRevision: request.revision,
        decision: 'approve',
        note: '',
        presence: { sessionId: session.id },
      });
      expect(decided.state).toBe('approved');
      const authorization = h.store.getApprovalPresenceAuthorization(request.id);
      expect(authorization?.authorizationMode).toBe('session');
      expect(authorization?.presenceSessionId).toBe(session.id);
      expect(authorization?.presenceRequired).toBe(true);
    }
    // The whole point of the mechanism: one code entry, two consequential decisions. A second
    // notice here would mean the session had not replaced the per-action step at all.
    expect(h.presence.notices, 'a session must not mint a second code').toHaveLength(1);
  });

  it('refuses a decision that names no session while the Studio is locked', async () => {
    const h = harness();
    const request = await preparedApproval(h, 'Locked');
    await expect(
      h.decisions.approvalsDecide({
        requestId: request.id,
        expectedRevision: request.revision,
        decision: 'approve',
        note: '',
      }),
    ).rejects.toMatchObject({ code: 'HUMAN_PRESENCE_PROOF_REQUIRED' });
    expect(h.store.getApprovalPresenceAuthorization(request.id)).toBeNull();
  });

  it('ends a session immediately on Khoa lai, and refuses the next decision by name', async () => {
    const h = harness();
    const session = await unlock(h);
    const after = await h.decisions.presenceSessionEnd({ sessionId: session.id });
    expect(after.session).toBeNull();

    const request = await preparedApproval(h, 'Relocked');
    await expect(
      h.decisions.approvalsDecide({
        requestId: request.id,
        expectedRevision: request.revision,
        decision: 'approve',
        note: '',
        presence: { sessionId: session.id },
      }),
    ).rejects.toMatchObject({ code: PRESENCE_SESSION_NOT_OPEN });
  });

  it('refuses an expired session and says so, rather than silently proceeding', async () => {
    const clock = new FakeClock();
    const h = harness(clock);
    const session = await unlock(h);
    // One millisecond past the absolute lifetime. No idle timer, one rule.
    clock.advance(PRESENCE_SESSION_DEFAULT_TTL_SECONDS * 1000 + 1);
    expect((await h.decisions.presenceState()).session).toBeNull();

    const request = await preparedApproval(h, 'Expired');
    await expect(
      h.decisions.approvalsDecide({
        requestId: request.id,
        expectedRevision: request.revision,
        decision: 'approve',
        note: '',
        presence: { sessionId: session.id },
      }),
    ).rejects.toMatchObject({ code: PRESENCE_SESSION_EXPIRED });
  });

  it('does not carry a session across a control-plane restart', async () => {
    const h = harness();
    const session = await unlock(h);
    expect((await h.decisions.presenceState()).session?.id).toBe(session.id);

    // A new process, on the same database. Presence that survived a restart would not be presence:
    // nobody has proved anything to this instance.
    const restarted = new HumanDecisionApplication(
      h.store,
      h.clock,
      h.presence,
      'runtime_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    );
    expect((await restarted.presenceState()).session).toBeNull();

    const request = await preparedApproval(h, 'Restarted');
    await expect(
      restarted.approvalsDecide({
        requestId: request.id,
        expectedRevision: request.revision,
        decision: 'approve',
        note: '',
        presence: { sessionId: session.id },
      }),
    ).rejects.toMatchObject({ code: PRESENCE_SESSION_RUNTIME_MISMATCH });
  });

  it('refuses to switch presence off while locked, and allows it once unlocked', async () => {
    const h = harness();
    const locked = await h.decisions.presenceState();
    await expect(
      h.decisions.presencePolicySet({
        presenceRequired: false,
        expectedRevision: locked.policy.revision,
        sessionId: 'presence_session_none',
      }),
    ).rejects.toMatchObject({ code: PRESENCE_POLICY_SESSION_REQUIRED });
    expect((await h.decisions.presenceState()).policy.presenceRequired).toBe(true);

    const session = await unlock(h);
    const off = await h.decisions.presencePolicySet({
      presenceRequired: false,
      expectedRevision: locked.policy.revision,
      sessionId: session.id,
    });
    expect(off.policy.presenceRequired).toBe(false);
    expect(off.policy.revision).toBe(locked.policy.revision + 1);
  });

  it('keeps the switch across a restart even though the session does not survive one', async () => {
    const h = harness();
    const session = await unlock(h);
    const policy = (await h.decisions.presenceState()).policy;
    await h.decisions.presencePolicySet({
      presenceRequired: false,
      expectedRevision: policy.revision,
      sessionId: session.id,
    });

    // A new process on the same database. The two facts move in opposite directions on purpose: the
    // switch is a durable runtime setting and must survive, and presence that survived a restart
    // would not be presence at all.
    const restarted = new HumanDecisionApplication(
      h.store,
      h.clock,
      h.presence,
      'runtime_cccccccccccccccccccccccccccccccc',
    );
    const state = await restarted.presenceState();
    expect(state.policy.presenceRequired).toBe(false);
    expect(state.policy.revision).toBe(policy.revision + 1);
    expect(state.session).toBeNull();
  });

  it('asks for nothing while the switch is off, and records that the policy is why', async () => {
    const h = harness();
    const session = await unlock(h);
    const policy = (await h.decisions.presenceState()).policy;
    await h.decisions.presencePolicySet({
      presenceRequired: false,
      expectedRevision: policy.revision,
      sessionId: session.id,
    });
    const codesBefore = h.presence.notices.length;

    const request = await preparedApproval(h, 'SwitchedOff');
    const decided = await h.decisions.approvalsDecide({
      requestId: request.id,
      expectedRevision: request.revision,
      decision: 'approve',
      note: '',
    });
    expect(decided.state).toBe('approved');
    expect(h.presence.notices, 'a switched-off policy must mint no code').toHaveLength(codesBefore);
    const authorization = h.store.getApprovalPresenceAuthorization(request.id);
    expect(authorization?.authorizationMode).toBe('not_required');
    expect(authorization?.presenceRequired).toBe(false);
    expect(authorization?.presenceSessionId).toBeNull();
  });

  it('never rewrites an existing authorisation when the switch is flipped afterwards', async () => {
    const h = harness();
    const session = await unlock(h);
    const request = await preparedApproval(h, 'Before');
    await h.decisions.approvalsDecide({
      requestId: request.id,
      expectedRevision: request.revision,
      decision: 'approve',
      note: '',
      presence: { sessionId: session.id },
    });
    const before = h.store.getApprovalPresenceAuthorization(request.id);

    const policy = (await h.decisions.presenceState()).policy;
    await h.decisions.presencePolicySet({
      presenceRequired: false,
      expectedRevision: policy.revision,
      sessionId: session.id,
    });

    expect(h.store.getApprovalPresenceAuthorization(request.id)).toEqual(before);
    expect(before?.presenceRequired).toBe(true);
    expect(before?.authorizationMode).toBe('session');
  });

  it('keeps a per-action code working exactly as before, beside the session', async () => {
    // The positive control for the whole feature: nothing about the original mechanism moved.
    const h = harness();
    const request = await preparedApproval(h, 'PerAction');
    const challenge = await h.decisions.presenceChallengeCreate({
      purpose: 'approval_decision',
      subjectId: request.id,
      subjectRevision: request.revision,
      decision: 'approve',
    });
    const notice = h.presence.notices.at(-1);
    if (!notice) throw new Error('the issuance channel published nothing');
    const decided = await h.decisions.approvalsDecide({
      requestId: request.id,
      expectedRevision: request.revision,
      decision: 'approve',
      note: '',
      presence: { proofId: challenge.proofId, code: notice.code },
    });
    expect(decided.state).toBe('approved');
    const authorization = h.store.getApprovalPresenceAuthorization(request.id);
    expect(authorization?.authorizationMode).toBe('per_action');
    expect(authorization?.presenceSessionId).toBeNull();
  });

  it('refuses an unlock proof minted for a different policy revision', async () => {
    const h = harness();
    const session = await unlock(h);
    const state = await h.decisions.presenceState();
    // Minted against revision N, spent after the policy moved to N+1. The same D-067 rule that
    // voids an approval proof when the script is edited.
    const challenge = await h.decisions.presenceChallengeCreate({
      purpose: 'presence_session',
      subjectId: state.runtimeInstanceId,
      subjectRevision: state.policy.revision,
      decision: 'unlock',
    });
    const notice = h.presence.notices.at(-1);
    if (!notice) throw new Error('the issuance channel published nothing');
    await h.decisions.presencePolicySet({
      presenceRequired: false,
      expectedRevision: state.policy.revision,
      sessionId: session.id,
    });
    await expect(
      h.decisions.presenceSessionOpen({ proofId: challenge.proofId, code: notice.code }),
    ).rejects.toMatchObject({ code: 'HUMAN_PRESENCE_PROOF_CONTENT_CHANGED' });
  });

  /**
   * D-087, restated for the two new mechanisms.
   *
   * MCP may prepare a consequential action and may never confirm one. A tool that could turn
   * presence off, or open a session, would be a route around the human gate — so neither is on the
   * control-plane surface MCP reaches, and this is the named negative control that says so.
   */
  it('exposes neither the switch nor a session to any MCP tool', () => {
    expect(MCP_TOOL_SPECS).toHaveLength(11);

    const presenceOperations = [
      'presenceState',
      'presenceSessionOpen',
      'presenceSessionEnd',
      'presencePolicySet',
    ];
    for (const operation of presenceOperations) {
      expect(decisionOperations, `${operation} belongs to the human-decision route`).toContain(
        operation,
      );
      expect(
        loopbackOperations as readonly string[],
        `${operation} must not be reachable from the control plane, which is what MCP calls`,
      ).not.toContain(operation);
    }
    for (const spec of MCP_TOOL_SPECS) {
      expect(
        /presence|session|policy|unlock|switch/iu.test(spec.name),
        `no MCP tool may name the presence gate: ${spec.name}`,
      ).toBe(false);
    }
    // The positive control for the sweep: the tools it does have are still the eleven it had.
    expect(MCP_TOOL_SPECS.map((spec) => spec.name)).toContain('system_status');
  });
});
