import { useI18n } from './i18n';
import { useCallback, useEffect, useState } from 'react';
import type { StudioDecisionClient } from '../../../packages/loopback-transport/src/browser-client/index';
import {
  canReconcile,
  reconciliationOutcomes,
  reconciledLedgerState,
} from '../../../packages/loopback-transport/src/contracts/presence';
import type {
  HumanPresenceChallengeView,
  ReconciliationOutcome,
  UncertainRequestDetailView,
  UncertainRequestView,
} from '../../../packages/loopback-transport/src/contracts/presence';
import { PresencePrompt } from './PresencePrompt';

function safeMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'The local request could not be completed.';
}

const outcomeLabels: Record<ReconciliationOutcome, string> = {
  effect_occurred: 'It happened',
  effect_did_not_occur: 'It did not happen',
};

/**
 * The surface an `uncertain` ledger row never had (KI-104).
 *
 * A row lands here when a request may already have produced an external effect and nothing can
 * prove otherwise. Until now the only way to close one was to edit the database by hand, and that
 * refusal of every automatic path is correct and stays exactly as it is: no sweep, no heuristic,
 * and no inference from other state may resolve one of these. What was missing is the other half —
 * somewhere a person can look at the row, check it against the provider, and record what they
 * found.
 *
 * The conclusion is append-only and requires the same human-presence proof an approval does,
 * because it is the same kind of act pointed the other way in time.
 */
export function Reconciliation({
  client,
  disconnected,
  initialRequests,
  emptyMessage,
  onRequestsChanged,
}: {
  client: StudioDecisionClient;
  disconnected: boolean;
  initialRequests?: UncertainRequestView[];
  emptyMessage?: string;
  onRequestsChanged?: (requests: UncertainRequestView[]) => void;
}) {
  const { locale } = useI18n();
  const text = (en: string, vi: string) => (locale === 'vi' ? vi : en);
  const labels: Record<ReconciliationOutcome, string> =
    locale === 'vi'
      ? { effect_occurred: 'Đã xảy ra', effect_did_not_occur: 'Chưa xảy ra' }
      : outcomeLabels;
  const stateLabel = (state: string) =>
    locale === 'vi'
      ? ((
          {
            uncertain: 'Chưa rõ kết quả',
            succeeded: 'Đã có kết quả',
            failed: 'Không có kết quả',
            cancelled: 'Đã huỷ',
          } as Record<string, string>
        )[state] ?? state)
      : state;
  const [requests, setRequests] = useState<UncertainRequestView[]>(initialRequests ?? []);
  const [detail, setDetail] = useState<UncertainRequestDetailView>();
  const [note, setNote] = useState('');
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [challenge, setChallenge] = useState<HumanPresenceChallengeView>();
  const [presenceCode, setPresenceCode] = useState('');

  const refresh = useCallback(async () => {
    if (disconnected) {
      setRequests([]);
      return;
    }
    setLoading(true);
    try {
      const next = await client.reconciliationsList({ limit: 50 });
      setRequests(next);
      onRequestsChanged?.(next);
      setError('');
    } catch (caught) {
      setError(
        locale === 'vi'
          ? 'Không đối soát được — kiểm tra kết nối rồi thử lại'
          : safeMessage(caught),
      );
    } finally {
      setLoading(false);
    }
  }, [client, disconnected, onRequestsChanged]);

  useEffect(() => {
    if (initialRequests) {
      setRequests(initialRequests);
      return;
    }
    void refresh();
  }, [initialRequests, refresh]);

  const open = useCallback(
    async (idempotencyKey: string) => {
      setBusy(true);
      setNote('');
      setChallenge(undefined);
      setPresenceCode('');
      try {
        setDetail((await client.reconciliationsGet(idempotencyKey)) ?? undefined);
        setError('');
      } catch (caught) {
        setError(
          locale === 'vi'
            ? 'Không đối soát được — kiểm tra kết nối rồi thử lại'
            : safeMessage(caught),
        );
      } finally {
        setBusy(false);
      }
    },
    [client],
  );

  const beginConclusion = useCallback(
    async (outcome: ReconciliationOutcome) => {
      if (!detail) return;
      setBusy(true);
      setError('');
      setPresenceCode('');
      try {
        setChallenge(
          await client.presenceChallengeCreate({
            purpose: 'ledger_reconciliation',
            subjectId: detail.request.idempotencyKey,
            subjectRevision: detail.request.revision,
            decision: outcome,
          }),
        );
      } catch (caught) {
        setError(
          locale === 'vi'
            ? 'Không đối soát được — kiểm tra kết nối rồi thử lại'
            : safeMessage(caught),
        );
      } finally {
        setBusy(false);
      }
    },
    [client, detail],
  );

  const confirmConclusion = useCallback(async () => {
    if (!detail || !challenge) return;
    setBusy(true);
    setError('');
    try {
      const updated = await client.reconciliationsRecord({
        idempotencyKey: detail.request.idempotencyKey,
        expectedRevision: detail.request.revision,
        outcome: challenge.decision as ReconciliationOutcome,
        note: note.trim(),
        presence: { proofId: challenge.proofId, code: presenceCode.trim() },
      });
      setNotice(
        locale === 'vi'
          ? `Đã ghi nhận kết quả của yêu cầu ${updated.request.idempotencyKey}.`
          : `Request ${updated.request.idempotencyKey} is now ${updated.request.state}.`,
      );
      setDetail(updated);
      setNote('');
      setChallenge(undefined);
      setPresenceCode('');
      await refresh();
    } catch (caught) {
      setError(
        locale === 'vi'
          ? 'Không đối soát được — kiểm tra kết nối rồi thử lại'
          : safeMessage(caught),
      );
    } finally {
      setBusy(false);
    }
  }, [challenge, client, detail, note, presenceCode, refresh]);

  return (
    <section className="panel" aria-labelledby="reconciliation-heading">
      <div className="section-heading">
        <p className="eyebrow">{text('HUMAN DECISION', 'NGƯỜI DÙNG XÁC NHẬN')}</p>
        <h2 id="reconciliation-heading">{text('Uncertain requests', 'Yêu cầu chưa rõ kết quả')}</h2>
        <p>
          {text(
            'A request whose outcome could not be observed waits here. Nothing closes one of these\n          automatically; check it against the provider and record what you found.',
            'Các yêu cầu chưa rõ kết quả nằm ở đây. Hãy kiểm tra trong Flow rồi ghi nhận kết quả; Echoo không tự kết luận.',
          )}
        </p>
      </div>

      {disconnected ? (
        <p className="empty-state">
          {text(
            'Studio is disconnected. Reconnect to review uncertain requests.',
            'Studio mất kết nối. Kết nối lại để kiểm tra các yêu cầu chưa rõ kết quả.',
          )}
        </p>
      ) : (
        <>
          {error && (
            <p className="banner error-banner" role="alert">
              {error}
            </p>
          )}
          {notice && !error && <p className="notice">{notice}</p>}

          {loading ? (
            <p className="empty-state">
              {text('Loading uncertain requests…', 'Đang tải yêu cầu chưa rõ kết quả…')}
            </p>
          ) : requests.length === 0 ? (
            <p className="empty-state">
              {emptyMessage ??
                text('Nothing is waiting to be reconciled.', 'Không có yêu cầu cần đối soát.')}
            </p>
          ) : (
            <ul className="profile-list">
              {requests.map((request) => (
                <li key={request.idempotencyKey}>
                  <button type="button" onClick={() => void open(request.idempotencyKey)}>
                    {request.idempotencyKey}
                  </button>
                  <span className="profile-meta">
                    {stateLabel(request.state)} · {text('revision', 'phiên bản')} {request.revision}
                  </span>
                </li>
              ))}
            </ul>
          )}

          {detail && (
            <div className="scene-list">
              <h3>{detail.request.idempotencyKey}</h3>
              <p className="profile-meta">
                {`${text('state', 'trạng thái')} ${detail.request.state} · ${text('job', 'việc')} ${detail.request.jobId} · ${text('scope', 'phạm vi')} ${detail.request.scope} · ${text('payload', 'nội dung')} ${detail.request.requestDigest.slice(0, 16)} · ${text('revision', 'phiên bản')} ${String(detail.request.revision)}`}
              </p>

              {canReconcile(detail.request.state) ? (
                <>
                  <label>
                    {text('Reconciliation note', 'Ghi chú đối soát')}
                    <textarea
                      rows={2}
                      value={note}
                      onChange={(event) => setNote(event.target.value)}
                    />
                  </label>
                  {challenge ? (
                    <PresencePrompt
                      challenge={challenge}
                      code={presenceCode}
                      busy={busy}
                      confirmLabel={`${text('Record:', 'Ghi nhận:')} ${labels[challenge.decision as ReconciliationOutcome]}`}
                      onCodeChange={setPresenceCode}
                      onConfirm={() => void confirmConclusion()}
                      onCancel={() => {
                        setChallenge(undefined);
                        setPresenceCode('');
                      }}
                    />
                  ) : (
                    <div className="profile-actions">
                      {reconciliationOutcomes.map((outcome) => (
                        <button
                          key={outcome}
                          type="button"
                          onClick={() => void beginConclusion(outcome)}
                          disabled={busy}
                        >
                          {`${labels[outcome]} (${stateLabel(reconciledLedgerState(outcome))})`}
                        </button>
                      ))}
                    </div>
                  )}
                </>
              ) : (
                <p className="empty-state">
                  {locale === 'vi'
                    ? 'Yêu cầu này đã được đối soát.'
                    : `This request is ${detail.request.state} and has already been settled.`}
                </p>
              )}

              <h4>{text('Reconciliation history', 'Lịch sử đối soát')}</h4>
              {detail.reconciliations.length === 0 ? (
                <p className="empty-state">
                  {text('No conclusion recorded yet.', 'Chưa ghi nhận kết luận.')}
                </p>
              ) : (
                <ul className="profile-list">
                  {detail.reconciliations.map((entry) => (
                    <li key={entry.sequence}>
                      <span>{`${entry.fromState} ${text('to', '→')} ${entry.resultingState}`}</span>
                      <span className="profile-meta">
                        {`${labels[entry.observedOutcome]} · ${entry.reconciledBy === 'local_user' ? text('local_user', 'Người dùng') : entry.reconciledBy} · ${entry.reconciledAt}`}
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
