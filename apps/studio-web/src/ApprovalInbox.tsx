import { useCallback, useEffect, useState } from 'react';
import type { StudioDecisionClient } from '../../../packages/loopback-transport/src/browser-client/index';
import {
  approvalStates,
  canDecide,
} from '../../../packages/loopback-transport/src/contracts/approvals';
import type {
  ApprovalRequestDetailView,
  ApprovalRequestView,
  ApprovalState,
} from '../../../packages/loopback-transport/src/contracts/approvals';
import type { HumanPresenceChallengeView } from '../../../packages/loopback-transport/src/contracts/presence';
import { PresencePrompt } from './PresencePrompt';
import { isStudioSessionFailure, SessionRecovery } from './session-recovery';

function safeMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'The local request could not be completed.';
}

/**
 * The Approval Inbox is the only surface that turns a prepared consequential action into a decided
 * one. It talks to {@link StudioDecisionClient}, a separate client on a separate route: the ordinary
 * Studio client cannot decide anything, and neither can any machine orchestrator.
 */
export function ApprovalInbox({
  client,
  disconnected,
}: {
  client: StudioDecisionClient;
  disconnected: boolean;
}) {
  const [filter, setFilter] = useState<ApprovalState | 'all'>('pending');
  const [requests, setRequests] = useState<ApprovalRequestView[]>([]);
  const [detail, setDetail] = useState<ApprovalRequestDetailView>();
  const [note, setNote] = useState('');
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [sessionFailure, setSessionFailure] = useState<unknown>(null);
  const reportError = useCallback((caught: unknown) => {
    setError(safeMessage(caught));
    setSessionFailure(isStudioSessionFailure(caught) ? caught : null);
  }, []);
  const [notice, setNotice] = useState('');
  const [pendingDecision, setPendingDecision] = useState<'approve' | 'reject'>();
  const [challenge, setChallenge] = useState<HumanPresenceChallengeView>();
  const [presenceCode, setPresenceCode] = useState('');

  const refresh = useCallback(async () => {
    if (disconnected) {
      setRequests([]);
      return;
    }
    setLoading(true);
    try {
      setRequests(
        await client.approvalsList(filter === 'all' ? { limit: 50 } : { state: filter, limit: 50 }),
      );
      setError('');
    } catch (caught) {
      reportError(caught);
    } finally {
      setLoading(false);
    }
  }, [client, disconnected, filter, reportError]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const open = useCallback(
    async (requestId: string) => {
      setBusy(true);
      setNote('');
      setPendingDecision(undefined);
      setChallenge(undefined);
      setPresenceCode('');
      try {
        setDetail((await client.approvalsGet(requestId)) ?? undefined);
        setError('');
      } catch (caught) {
        reportError(caught);
      } finally {
        setBusy(false);
      }
    },
    [client, reportError],
  );

  /**
   * Step one of two. Asking to approve no longer approves: it asks the control plane to put a
   * single-use code in front of a person over a channel this page cannot read (KI-105). The
   * challenge is bound to this request, this revision, this decision, and a digest of the content,
   * so none of those can move underneath the person between here and the confirmation.
   */
  const requestDecisionCode = useCallback(async () => {
    if (!detail || !pendingDecision) return;
    setBusy(true);
    setError('');
    setPresenceCode('');
    try {
      setChallenge(
        await client.presenceChallengeCreate({
          purpose: 'approval_decision',
          subjectId: detail.request.id,
          subjectRevision: detail.request.revision,
          decision: pendingDecision,
        }),
      );
    } catch (caught) {
      reportError(caught);
    } finally {
      setBusy(false);
    }
  }, [client, detail, pendingDecision, reportError]);

  /**
   * Step two. The decision carries the revision the user was shown and the proof they just spent.
   * If the request moved in the meantime the control plane refuses with
   * `APPROVAL_REVISION_CONFLICT`; if the content moved, the proof itself no longer verifies.
   */
  const confirmDecision = useCallback(async () => {
    if (!detail || !challenge) return;
    setBusy(true);
    setError('');
    try {
      const updated = await client.approvalsDecide({
        requestId: detail.request.id,
        expectedRevision: detail.request.revision,
        decision: challenge.decision,
        note: note.trim(),
        presence: { proofId: challenge.proofId, code: presenceCode.trim() },
      });
      setNotice(`Request ${updated.id} is now ${updated.state}.`);
      setDetail((await client.approvalsGet(updated.id)) ?? undefined);
      setNote('');
      setPendingDecision(undefined);
      setChallenge(undefined);
      setPresenceCode('');
      await refresh();
    } catch (caught) {
      // The challenge stays on screen so a mistyped code can be corrected. A spent one cannot be
      // spent again, so retrying with the same proof is refused by the control plane, not here.
      reportError(caught);
    } finally {
      setBusy(false);
    }
  }, [challenge, client, detail, note, presenceCode, refresh, reportError]);

  return (
    <section className="panel" aria-labelledby="approvals-heading">
      <div className="section-heading">
        <p className="eyebrow">HUMAN DECISION</p>
        <h2 id="approvals-heading">Approval Inbox</h2>
        <p>
          Consequential actions wait here for a person. Nothing in Echoo Studio is billable yet;
          this is the gate every future paid action passes through.
        </p>
      </div>

      {disconnected ? (
        <p className="empty-state">Studio is disconnected. Reconnect to review approvals.</p>
      ) : (
        <>
          {error && (
            <div className="banner error-banner" role="alert">
              {sessionFailure ? <SessionRecovery error={sessionFailure} /> : error}
            </div>
          )}
          {notice && !error && <p className="notice">{notice}</p>}

          <label>
            Filter by state
            <select
              value={filter}
              onChange={(event) => {
                setDetail(undefined);
                setFilter(event.target.value as ApprovalState | 'all');
              }}
            >
              <option value="all">All states</option>
              {approvalStates.map((state) => (
                <option key={state} value={state}>
                  {state}
                </option>
              ))}
            </select>
          </label>

          {loading ? (
            <p className="empty-state">Loading approvals…</p>
          ) : requests.length === 0 ? (
            <p className="empty-state">Nothing waiting in this state.</p>
          ) : (
            <ul className="profile-list">
              {requests.map((request) => (
                <li key={request.id}>
                  <button type="button" onClick={() => void open(request.id)}>
                    {request.kind}
                  </button>
                  <span className="profile-meta">
                    {request.state} · revision {request.revision}
                  </span>
                </li>
              ))}
            </ul>
          )}

          {detail && (
            <div className="scene-list">
              <h3>{detail.request.id}</h3>
              <p className="profile-meta">
                {`state ${detail.request.state} · ${String(detail.request.summary.sceneCount)} scenes · ${String(detail.request.summary.referenceCount)} references · ${String(detail.request.summary.estimatedCredits)} credits · preflight ${detail.request.summary.preflightVerdict}`}
              </p>
              {detail.request.kind === 'live_google_flow' &&
                detail.request.summary.generationIntentDigest && (
                  <dl className="detail-grid" aria-label="Approved generation intent">
                    <div>
                      <dt>Model</dt>
                      <dd>{detail.request.summary.requestedModel}</dd>
                    </div>
                    <div>
                      <dt>Aspect</dt>
                      <dd>{detail.request.summary.requestedAspectRatio}</dd>
                    </div>
                    <div>
                      <dt>Resolution</dt>
                      <dd>{detail.request.summary.requestedResolution}</dd>
                    </div>
                    <div>
                      <dt>Duration</dt>
                      <dd>{detail.request.summary.requestedDuration}</dd>
                    </div>
                    <div>
                      <dt>Outputs</dt>
                      <dd>{`x${String(detail.request.summary.requestedBatchCount)}`}</dd>
                    </div>
                    <div>
                      <dt>Delivery</dt>
                      <dd>{detail.request.summary.requestedOutputDelivery}</dd>
                    </div>
                    <div>
                      <dt>Authorized budget</dt>
                      <dd>{`${String(detail.request.summary.authorizedCreditBudget)} credits`}</dd>
                    </div>
                    <div>
                      <dt>Intent digest</dt>
                      <dd>
                        <code>{detail.request.summary.generationIntentDigest}</code>
                      </dd>
                    </div>
                  </dl>
                )}

              {/*
                D-107 visibility, deliberately beside the snapshot a person is deciding on. A release
                is only ever granted when the durable record proves the request never reached the
                provider, so no single release needs approving — but a growing count means something
                is failing repeatedly against a live authorization, and that is exactly when a person
                should be looking. It is a warning to a human, never a refusal by a machine.
              */}
              {detail.request.liveAuthorizationReleaseCount > 0 && (
                <p className="banner error-banner" role="status">
                  {`This approval has been released ${String(
                    detail.request.liveAuthorizationReleaseCount,
                  )} time${detail.request.liveAuthorizationReleaseCount === 1 ? '' : 's'} after a run that never reached the provider. Nothing was spent by those runs, but repeated releases mean something keeps failing before the provider.`}
                </p>
              )}

              {canDecide(detail.request.state) ? (
                <>
                  <label>
                    Decision note
                    <textarea
                      rows={2}
                      value={note}
                      onChange={(event) => setNote(event.target.value)}
                    />
                  </label>
                  {pendingDecision && challenge ? (
                    <PresencePrompt
                      challenge={challenge}
                      code={presenceCode}
                      busy={busy}
                      confirmLabel={`Confirm ${challenge.decision}`}
                      onCodeChange={setPresenceCode}
                      onConfirm={() => void confirmDecision()}
                      onRequestNew={() => void requestDecisionCode()}
                      onCancel={() => {
                        setPendingDecision(undefined);
                        setChallenge(undefined);
                        setPresenceCode('');
                      }}
                    />
                  ) : pendingDecision ? (
                    <div className="scene-list">
                      <h4>{`Confirm ${pendingDecision}`}</h4>
                      <p className="profile-meta">
                        No presence code has been sent yet. Request one, then read it from the
                        operator console that is running Echoo Studio.
                      </p>
                      <div className="profile-actions">
                        <button
                          type="button"
                          onClick={() => void requestDecisionCode()}
                          disabled={busy}
                        >
                          Request presence code
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setPendingDecision(undefined);
                            setPresenceCode('');
                          }}
                          disabled={busy}
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="profile-actions">
                      <button
                        type="button"
                        onClick={() => {
                          setPendingDecision('approve');
                          setChallenge(undefined);
                          setPresenceCode('');
                        }}
                        disabled={busy}
                      >
                        Approve
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setPendingDecision('reject');
                          setChallenge(undefined);
                          setPresenceCode('');
                        }}
                        disabled={busy}
                      >
                        Reject
                      </button>
                    </div>
                  )}
                </>
              ) : (
                <p className="empty-state">
                  {`This request is ${detail.request.state} and cannot be decided again.`}
                </p>
              )}

              <h4>Decision history</h4>
              {detail.decisions.length === 0 ? (
                <p className="empty-state">No decisions recorded yet.</p>
              ) : (
                <ul className="profile-list">
                  {detail.decisions.map((entry) => (
                    <li key={entry.sequence}>
                      <span>{`${entry.fromState} to ${entry.toState}`}</span>
                      <span className="profile-meta">
                        {`${entry.decidedBy} · ${entry.decidedAt}`}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}
