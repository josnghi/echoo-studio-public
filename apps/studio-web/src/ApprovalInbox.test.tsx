import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { StudioDecisionClient } from '../../../packages/loopback-transport/src/browser-client/index';
import type {
  ApprovalRequestDetailView,
  ApprovalRequestView,
} from '../../../packages/loopback-transport/src/contracts/approvals';
import type { HumanPresenceChallengeView } from '../../../packages/loopback-transport/src/contracts/presence';
import { ApprovalInbox } from './ApprovalInbox';

const requestId = 'approval_11111111111111111111111111111111';
const scriptId = 'koc_script_11111111111111111111111111111111';
const proofId = 'presence_11111111111111111111111111111111';

function request(overrides: Partial<ApprovalRequestView> = {}): ApprovalRequestView {
  return {
    id: requestId,
    contractVersion: 1,
    jobId: null,
    scriptId,
    kind: 'paid_generation',
    summary: {
      scriptRevision: 1,
      profileRevision: 1,
      sceneCount: 2,
      referenceCount: 1,
      capabilityCount: 3,
      estimatedCredits: 45,
      preflightVerdict: 'ready',
      preflightReportId: 'preflight_11111111111111111111111111111111',
    },
    state: 'pending',
    requestedAt: '2026-08-23T00:00:00.000Z',
    expiresAt: '2026-08-24T00:00:00.000Z',
    decidedAt: null,
    decidedBy: null,
    decisionNote: '',
    liveAuthorizationReleaseCount: 0,
    revision: 1,
    createdAt: '2026-08-23T00:00:00.000Z',
    updatedAt: '2026-08-23T00:00:00.000Z',
    ...overrides,
  };
}

function detail(overrides: Partial<ApprovalRequestDetailView> = {}): ApprovalRequestDetailView {
  return { request: request(), decisions: [], ...overrides };
}

function challenge(
  overrides: Partial<HumanPresenceChallengeView> = {},
): HumanPresenceChallengeView {
  return {
    contractVersion: 1,
    proofId,
    purpose: 'approval_decision',
    subjectId: requestId,
    subjectRevision: 1,
    decision: 'approve',
    snapshotDigest: 'a'.repeat(64),
    nonce: 'b'.repeat(32),
    issuedAt: '2026-08-23T00:00:00.000Z',
    expiresAt: '2026-08-23T00:02:00.000Z',
    channel: 'operator_console',
    ...overrides,
  };
}

function client(overrides: Partial<StudioDecisionClient> = {}): StudioDecisionClient {
  return {
    initialize: vi.fn(async () => undefined),
    approvalsList: vi.fn(async () => [request()]),
    approvalsGet: vi.fn(async () => detail()),
    approvalsDecide: vi.fn(async () => request({ state: 'approved', revision: 2 })),
    presenceChallengeCreate: vi.fn(async () => challenge()),
    reconciliationsList: vi.fn(async () => []),
    reconciliationsGet: vi.fn(async () => null),
    reconciliationsRecord: vi.fn(async () => {
      throw new Error('unused by this fixture');
    }),
    // M06-1c §6. The default fixture is a fresh database: presence required, nothing unlocked,
    // which is the state the Studio must render without anybody having chosen it.
    presenceState: vi.fn(async () => ({
      contractVersion: 1 as const,
      runtimeInstanceId: 'runtime_00000000000000000000000000000000',
      policy: {
        contractVersion: 1 as const,
        presenceRequired: true,
        sessionTtlSeconds: 8 * 60 * 60,
        revision: 1,
        updatedAt: null,
      },
      session: null,
    })),
    presenceSessionOpen: vi.fn(async () => {
      throw new Error('unused');
    }),
    presenceSessionEnd: vi.fn(async () => {
      throw new Error('unused');
    }),
    presencePolicySet: vi.fn(async () => {
      throw new Error('unused');
    }),
    ...overrides,
  };
}

const render_ = (overrides: Partial<StudioDecisionClient> = {}, props = {}) =>
  render(<ApprovalInbox client={client(overrides)} disconnected={false} {...props} />);

describe('Approval Inbox', () => {
  it('shows the disconnected state without querying', () => {
    const list = vi.fn(async () => []);
    render_({ approvalsList: list }, { disconnected: true });
    expect(screen.getByText(/studio is disconnected/iu)).toBeInTheDocument();
    expect(list).not.toHaveBeenCalled();
  });

  it('shows an empty state when nothing is waiting', async () => {
    render_({ approvalsList: vi.fn(async () => []) });
    expect(await screen.findByText(/nothing waiting in this state/iu)).toBeInTheDocument();
  });

  /**
   * AC 2 at the UI. Pressing Approve does not approve or issue a code: the person explicitly asks
   * for a presence code, and the decision is only sent once that code has been entered. The proof
   * travels with the decision.
   */
  it('requires a presence code before it will send a decision', async () => {
    const approved = request({
      state: 'approved',
      revision: 2,
      decidedBy: 'local_user',
      decidedAt: '2026-08-23T01:00:00.000Z',
      decisionNote: 'Estimate checked',
    });
    const approvalsList = vi
      .fn<() => Promise<ApprovalRequestView[]>>()
      .mockResolvedValueOnce([request()])
      .mockResolvedValue([]);
    const approvalsGet = vi
      .fn<() => Promise<ApprovalRequestDetailView>>()
      .mockResolvedValueOnce(detail())
      .mockResolvedValue({
        request: approved,
        decisions: [
          {
            contractVersion: 1,
            requestId,
            sequence: 1,
            fromState: 'pending',
            toState: 'approved',
            decidedBy: 'local_user',
            decisionNote: 'Estimate checked',
            decidedAt: '2026-08-23T01:00:00.000Z',
          },
        ],
      });
    const approvalsDecide = vi.fn(async () => approved);
    const presenceChallengeCreate = vi.fn(async () => challenge());
    render_({ approvalsList, approvalsGet, approvalsDecide, presenceChallengeCreate });

    fireEvent.click(await screen.findByRole('button', { name: 'paid_generation' }));
    await waitFor(() => expect(approvalsGet).toHaveBeenCalledWith(requestId));
    expect(await screen.findByText(/45 credits/u)).toBeVisible();
    expect(screen.getByText(/no decisions recorded yet/iu)).toBeVisible();

    fireEvent.change(screen.getByLabelText(/decision note/iu), {
      target: { value: 'Estimate checked' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));

    expect(
      presenceChallengeCreate,
      'choosing approve must not issue a code',
    ).not.toHaveBeenCalled();
    expect(approvalsDecide, 'choosing approve must not approve').not.toHaveBeenCalled();
    expect(screen.getByText(/no presence code has been sent yet/iu)).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Request presence code' }));

    // Negative control for the whole step: the challenge was requested, and nothing was decided.
    await waitFor(() => expect(presenceChallengeCreate).toHaveBeenCalledTimes(1));
    expect(presenceChallengeCreate).toHaveBeenCalledWith({
      purpose: 'approval_decision',
      subjectId: requestId,
      subjectRevision: 1,
      decision: 'approve',
    });
    expect(approvalsDecide, 'asking to approve must not approve').not.toHaveBeenCalled();
    expect(await screen.findByText(/operator_console/u)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Send a new presence code' })).toBeVisible();
    // The code is not in anything this page received, so it cannot be on screen.
    expect(screen.queryByDisplayValue(/[A-Z0-9]{5}-[A-Z0-9]{5}/u)).toBeNull();

    fireEvent.change(screen.getByLabelText(/presence code/iu), {
      target: { value: 'ABCDE-FGHJK-MNPQR-STVWX' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm approve' }));

    await waitFor(() => expect(approvalsDecide).toHaveBeenCalledTimes(1));
    expect(approvalsDecide).toHaveBeenCalledWith({
      requestId,
      expectedRevision: 1,
      decision: 'approve',
      note: 'Estimate checked',
      presence: { proofId, code: 'ABCDE-FGHJK-MNPQR-STVWX' },
    });

    expect(await screen.findByText(/is now approved/iu)).toBeVisible();
    expect(await screen.findByText('pending to approved')).toBeVisible();
    await waitFor(() =>
      expect(
        screen.queryByRole('button', { name: 'paid_generation' }),
        'an approved request leaves the pending list',
      ).toBeNull(),
    );
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(screen.getByText(/is approved and cannot be decided again/iu)).toBeVisible();
  });

  it('shows the exact live generation snapshot before a person can approve it', async () => {
    const liveRequest = request({
      kind: 'live_google_flow',
      summary: {
        ...request().summary,
        referenceCount: 2,
        generationIntentDigest: 'c'.repeat(64),
        requestedModel: 'Omni 1.1 Flash',
        requestedAspectRatio: '9:16',
        requestedResolution: '360p',
        requestedDuration: '8s',
        requestedBatchCount: 2,
        requestedOutputDelivery: 'provider_original',
        authorizedCreditBudget: 12,
      },
    });
    render_({
      approvalsList: vi.fn(async () => [liveRequest]),
      approvalsGet: vi.fn(async () => detail({ request: liveRequest })),
    });

    fireEvent.click(await screen.findByRole('button', { name: 'live_google_flow' }));
    expect(await screen.findByLabelText('Approved generation intent')).toHaveTextContent(
      /ModelOmni 1\.1 FlashAspect9:16Resolution360pDuration8sOutputsx2Deliveryprovider_originalAuthorized budget12 credits/u,
    );
    expect(screen.getByText('c'.repeat(64))).toBeVisible();
  });

  /**
   * D-107 visibility. A release is never something a person approves — it is granted only when the
   * durable record proves the request never reached the provider. What a person needs to see is that
   * it keeps happening, because that means something is failing repeatedly before the provider
   * against a live authorization. The count is shown where the decision is made.
   *
   * The silent case is asserted beside it, so the banner cannot appear on an approval that was never
   * released and the assertion cannot pass vacuously.
   */
  it('warns beside the snapshot when an approval has been released, and stays silent otherwise', async () => {
    const released = request({ kind: 'live_google_flow', liveAuthorizationReleaseCount: 3 });
    const { unmount } = render_({
      approvalsList: vi.fn(async () => [released]),
      approvalsGet: vi.fn(async () => detail({ request: released })),
    });
    fireEvent.click(await screen.findByRole('button', { name: 'live_google_flow' }));
    expect(await screen.findByText(/released 3 times/u)).toBeVisible();
    unmount();

    const untouched = request({ kind: 'live_google_flow' });
    render_({
      approvalsList: vi.fn(async () => [untouched]),
      approvalsGet: vi.fn(async () => detail({ request: untouched })),
    });
    fireEvent.click(await screen.findByRole('button', { name: 'live_google_flow' }));
    await screen.findByRole('button', { name: 'Approve' });
    expect(screen.queryByText(/has been released/u)).not.toBeInTheDocument();
  });

  it('binds the challenge to reject when reject is the button pressed', async () => {
    const presenceChallengeCreate = vi.fn(async () => challenge({ decision: 'reject' }));
    const approvalsDecide = vi.fn(async () => request({ state: 'rejected', revision: 2 }));
    render_({ approvalsDecide, presenceChallengeCreate });
    fireEvent.click(await screen.findByRole('button', { name: 'paid_generation' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Reject' }));
    expect(presenceChallengeCreate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Request presence code' }));
    await waitFor(() =>
      expect(presenceChallengeCreate).toHaveBeenCalledWith(
        expect.objectContaining({ decision: 'reject' }),
      ),
    );
    fireEvent.change(await screen.findByLabelText(/presence code/iu), {
      target: { value: 'ABCDE-FGHJK-MNPQR-STVWX' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm reject' }));
    await waitFor(() => expect(approvalsDecide).toHaveBeenCalledTimes(1));
    expect(approvalsDecide).toHaveBeenCalledWith(
      expect.objectContaining({ decision: 'reject', expectedRevision: 1 }),
    );
  });

  it('offers no decision controls for a request that is already terminal', async () => {
    for (const state of ['approved', 'rejected', 'expired'] as const) {
      const view = render_({
        approvalsList: vi.fn(async () => [request({ state, revision: 2 })]),
        approvalsGet: vi.fn(async () => detail({ request: request({ state, revision: 2 }) })),
      });
      fireEvent.click(await screen.findByRole('button', { name: 'paid_generation' }));
      expect(
        await screen.findByText(new RegExp(`is ${state} and cannot be decided again`, 'iu')),
      ).toBeVisible();
      expect(screen.queryByRole('button', { name: 'Approve' }), state).toBeNull();
      expect(screen.queryByRole('button', { name: 'Reject' }), state).toBeNull();
      view.unmount();
    }
  });

  it('filters by state and surfaces a safe refusal without losing the note', async () => {
    const approvalsList = vi.fn(async () => [request()]);
    render_({
      approvalsList,
      approvalsDecide: vi.fn(async () => {
        throw new Error('This approval request changed since it was shown');
      }),
    });
    await screen.findByRole('button', { name: 'paid_generation' });
    expect(approvalsList).toHaveBeenCalledWith({ state: 'pending', limit: 50 });

    fireEvent.change(screen.getByLabelText(/filter by state/iu), { target: { value: 'expired' } });
    await waitFor(() =>
      expect(approvalsList).toHaveBeenCalledWith({ state: 'expired', limit: 50 }),
    );

    fireEvent.change(screen.getByLabelText(/filter by state/iu), { target: { value: 'all' } });
    await waitFor(() => expect(approvalsList).toHaveBeenCalledWith({ limit: 50 }));

    fireEvent.click(await screen.findByRole('button', { name: 'paid_generation' }));
    fireEvent.change(await screen.findByLabelText(/decision note/iu), {
      target: { value: 'Keep me' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    fireEvent.click(screen.getByRole('button', { name: 'Request presence code' }));
    fireEvent.change(await screen.findByLabelText(/presence code/iu), {
      target: { value: 'ABCDE-FGHJK-MNPQR-STVWX' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm approve' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/changed since it was shown/iu);
    expect(screen.getByLabelText(/decision note/iu)).toHaveValue('Keep me');
    // The challenge stays on screen so a mistyped code can be corrected in place.
    expect(screen.getByLabelText(/presence code/iu)).toBeVisible();
  });

  it('surfaces a refused challenge and never falls back to deciding without one', async () => {
    const approvalsDecide = vi.fn(async () => request({ state: 'approved', revision: 2 }));
    render_({
      approvalsDecide,
      presenceChallengeCreate: vi.fn(async () => {
        throw new Error('No human-presence channel is configured');
      }),
    });
    fireEvent.click(await screen.findByRole('button', { name: 'paid_generation' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Approve' }));
    expect(approvalsDecide).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Request presence code' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/no human-presence channel/iu);
    expect(approvalsDecide).not.toHaveBeenCalled();
    expect(screen.queryByLabelText(/presence code/iu)).toBeNull();
    expect(screen.getByRole('button', { name: 'Request presence code' })).toBeVisible();
  });

  it('lets the person explicitly request a replacement presence code', async () => {
    const presenceChallengeCreate = vi
      .fn<() => Promise<HumanPresenceChallengeView>>()
      .mockResolvedValueOnce(challenge())
      .mockResolvedValueOnce(
        challenge({
          proofId: 'presence_22222222222222222222222222222222',
          issuedAt: '2026-08-23T00:01:00.000Z',
          expiresAt: '2026-08-23T00:03:00.000Z',
        }),
      );
    render_({ presenceChallengeCreate });

    fireEvent.click(await screen.findByRole('button', { name: 'paid_generation' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Approve' }));
    fireEvent.click(screen.getByRole('button', { name: 'Request presence code' }));
    await waitFor(() => expect(presenceChallengeCreate).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole('button', { name: 'Send a new presence code' }));
    await waitFor(() => expect(presenceChallengeCreate).toHaveBeenCalledTimes(2));
    expect(presenceChallengeCreate).toHaveBeenLastCalledWith({
      purpose: 'approval_decision',
      subjectId: requestId,
      subjectRevision: 1,
      decision: 'approve',
    });
  });
});
