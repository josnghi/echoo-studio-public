import type { HumanPresenceChallengeView } from '../../../packages/loopback-transport/src/contracts/presence';

/**
 * The code-entry step both human-decision surfaces share.
 *
 * It exists as one component because the two decisions are the same act — a person looks at
 * evidence and states what the machine may not state for them — and because a second copy of this
 * would eventually be a second copy that forgot to send the proof.
 *
 * Note what it shows: where to look, what the code is bound to, and when it dies. It never shows
 * the code, because the Studio never has it. That is not a UI choice; the value simply is not in
 * anything this page can read (D-081).
 */
export function PresencePrompt({
  challenge,
  code,
  busy,
  confirmLabel,
  onCodeChange,
  onConfirm,
  onRequestNew,
  onCancel,
}: {
  challenge: HumanPresenceChallengeView;
  code: string;
  busy: boolean;
  confirmLabel: string;
  onCodeChange: (value: string) => void;
  onConfirm: () => void;
  onRequestNew?: () => void;
  onCancel: () => void;
}) {
  return (
    <div className="scene-list">
      <h4>Confirm you are here</h4>
      <p className="profile-meta">
        {`A single-use code was sent to the ${challenge.channel}. It is bound to ${challenge.decision} on ${challenge.subjectId} at revision ${String(challenge.subjectRevision)}, and expires at ${challenge.expiresAt}.`}
      </p>
      <p className="profile-meta">{`Content digest ${challenge.snapshotDigest.slice(0, 16)}`}</p>
      <label>
        Presence code
        <input
          type="text"
          autoComplete="off"
          value={code}
          onChange={(event) => onCodeChange(event.target.value)}
        />
      </label>
      <div className="profile-actions">
        <button type="button" onClick={onConfirm} disabled={busy || code.trim().length === 0}>
          {confirmLabel}
        </button>
        {onRequestNew && (
          <button type="button" onClick={onRequestNew} disabled={busy}>
            Send a new presence code
          </button>
        )}
        <button type="button" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
      </div>
    </div>
  );
}
