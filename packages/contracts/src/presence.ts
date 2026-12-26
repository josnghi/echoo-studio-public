/* ------------------------------------------------------------------------------------------------
 * Human-presence proof: pure, dependency-free contract logic (D-080, D-081, D-082).
 *
 * Like `./approvals`, `./execution`, `./idempotency`, `./locators`, `./preflight`, and
 * `./revisions`, this module imports nothing. The Studio renders both human-decision surfaces and
 * needs the purposes, the decision vocabularies, the refusal codes, and the canonical snapshot
 * serializer at run time; reaching them through the `contracts` barrel or the transport barrel
 * would pull Zod — and with it `discoverySchema` and its `serviceToken` field — into the browser
 * bundle and fail the build's bundle-boundary check.
 *
 * The one thing deliberately **not** here is the hash. Hashing needs `node:crypto`, which must
 * never be reachable from the browser bundle, so `presenceSnapshotDigest` lives beside the verifier
 * in the application layer and consumes the canonical string this module produces. Issue and verify
 * therefore share one serializer and one digest function rather than two that agree today.
 * ---------------------------------------------------------------------------------------------- */

/**
 * The two kinds of decision a presence proof can authorize.
 *
 * They are different questions — "may this consequential action happen?" and "what actually
 * happened when it did?" — and the same nature: a person looks at evidence and concludes something
 * the machine is not permitted to conclude for them. A proof carries its purpose so that evidence
 * minted for one can never be spent on the other.
 */
export const presenceProofPurposes = [
  'approval_decision',
  'ledger_reconciliation',
  // M06-1c §6. Unlocking a session is a third question of the same nature: a person looks at
  // evidence and concludes something the machine may not conclude for them. It carries its own
  // purpose so evidence minted to unlock a session can never be spent to approve a generation.
  'presence_session',
] as const;
export type PresenceProofPurpose = (typeof presenceProofPurposes)[number];

/** The decision vocabulary for an approval. Mirrors `approvalDecisions`, asserted by a unit test. */
export const presenceApprovalDecisions = ['approve', 'reject'] as const;

/**
 * What a person can conclude about an `uncertain` ledger row after checking it against the
 * provider. There is deliberately no third option meaning "still unknown": a row nobody could
 * settle stays `uncertain`, which is what recording nothing already means.
 */
export const reconciliationOutcomes = ['effect_occurred', 'effect_did_not_occur'] as const;
export type ReconciliationOutcome = (typeof reconciliationOutcomes)[number];

/** Every value that can appear as a proof's bound decision, across both purposes. */
export const presenceDecisions = [
  ...presenceApprovalDecisions,
  ...reconciliationOutcomes,
  'unlock',
] as const;
export type PresenceDecision = (typeof presenceDecisions)[number];

/** The decisions a proof for this purpose may be bound to. */
export function presenceDecisionsFor(purpose: PresenceProofPurpose): readonly PresenceDecision[] {
  if (purpose === 'approval_decision') return presenceApprovalDecisions;
  if (purpose === 'ledger_reconciliation') return reconciliationOutcomes;
  return presenceSessionDecisions;
}

/**
 * How long a presence proof stays spendable.
 *
 * Short on purpose: the proof exists to show that a person was present *now*, and every extra
 * minute is a minute in which the code sits somewhere readable while the person has walked away.
 * Two minutes is long enough to read a code off the operator console and type it into the Studio,
 * and short enough that a proof left lying around is worthless. Tests move the injectable clock
 * past it rather than waiting.
 */
export const HUMAN_PRESENCE_PROOF_TTL_MILLISECONDS = 120_000;

/**
 * How the out-of-band code is shaped: uppercase Crockford-style groups, easy to read off a console
 * and type back without ambiguity. Length is what carries the entropy — 20 characters from a
 * 32-symbol alphabet is 100 bits, so the code is not guessable inside its two-minute life.
 */
export const HUMAN_PRESENCE_CODE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export const HUMAN_PRESENCE_CODE_LENGTH = 20;
export const HUMAN_PRESENCE_CODE_GROUP = 5;

/** A submitted proof: the identifier the Studio holds, and the code only the channel delivered. */
export type HumanPresenceProofSubmission = { proofId: string; code: string };

/** Refused because the caller supplied no presence proof at all. This is the KI-105 refusal. */
export const HUMAN_PRESENCE_PROOF_REQUIRED = 'HUMAN_PRESENCE_PROOF_REQUIRED';
/** The referenced proof does not exist. */
export const HUMAN_PRESENCE_PROOF_NOT_FOUND = 'HUMAN_PRESENCE_PROOF_NOT_FOUND';
/** The proof exists but the code does not match the one the channel delivered. */
export const HUMAN_PRESENCE_PROOF_CODE_MISMATCH = 'HUMAN_PRESENCE_PROOF_CODE_MISMATCH';
/** The proof was issued too long ago to still show that anyone is present. */
export const HUMAN_PRESENCE_PROOF_EXPIRED = 'HUMAN_PRESENCE_PROOF_EXPIRED';
/** Evidence minted for one kind of decision, spent on the other. */
export const HUMAN_PRESENCE_PROOF_PURPOSE_MISMATCH = 'HUMAN_PRESENCE_PROOF_PURPOSE_MISMATCH';
/** Evidence for action A, spent on action B. */
export const HUMAN_PRESENCE_PROOF_SUBJECT_MISMATCH = 'HUMAN_PRESENCE_PROOF_SUBJECT_MISMATCH';
/** Evidence for `approve`, spent on `reject`, or the reverse. */
export const HUMAN_PRESENCE_PROOF_DECISION_MISMATCH = 'HUMAN_PRESENCE_PROOF_DECISION_MISMATCH';
/** The content the person was shown is no longer the content that would be acted on. */
export const HUMAN_PRESENCE_PROOF_CONTENT_CHANGED = 'HUMAN_PRESENCE_PROOF_CONTENT_CHANGED';
/** Single use, and it was already used. Refused by the durable write, not by a read. */
export const HUMAN_PRESENCE_PROOF_ALREADY_CONSUMED = 'HUMAN_PRESENCE_PROOF_ALREADY_CONSUMED';
/** The subject moved between being displayed and a proof being requested for it. */
export const HUMAN_PRESENCE_SUBJECT_CHANGED = 'HUMAN_PRESENCE_SUBJECT_CHANGED';
/**
 * No issuance channel is configured, so no proof can be minted.
 *
 * This is a refusal and never a bypass. A runtime with no way to reach a person out of band has no
 * way to show that a person is there, and the safe answer to "we cannot ask" is "no".
 */
export const HUMAN_PRESENCE_CHANNEL_UNAVAILABLE = 'HUMAN_PRESENCE_CHANNEL_UNAVAILABLE';

/** The ledger row a reconciliation refers to does not exist. */
export const RECONCILIATION_NOT_FOUND = 'RECONCILIATION_NOT_FOUND';
/** Only an `uncertain` row is reconcilable. Everything else already has a definite answer. */
export const RECONCILIATION_NOT_UNCERTAIN = 'RECONCILIATION_NOT_UNCERTAIN';
/** The row moved since the person was shown it. */
export const RECONCILIATION_REVISION_CONFLICT = 'RECONCILIATION_REVISION_CONFLICT';

/** The principal recorded for a reconciliation made by the local user through the Studio. */
export const RECONCILIATION_LOCAL_USER_PRINCIPAL = 'local_user';

/** The one ledger state a person may close. Stated once so the Studio and the store agree. */
export const RECONCILABLE_LEDGER_STATE = 'uncertain';

export function canReconcile(state: string): boolean {
  return state === RECONCILABLE_LEDGER_STATE;
}

/**
 * What an observed outcome means for the ledger row.
 *
 * `effect_occurred` becomes `succeeded`, so a later replay returns the recorded outcome instead of
 * calling the provider again. `effect_did_not_occur` becomes `failed`, which is the one
 * re-executable state (D-073) — and it is re-executable here for exactly the reason that allowlist
 * gives: a person checked with the provider and reported a **definite** negative. Human observation
 * is the only evidence that has ever justified the value; KI-108 is about adapters inventing it
 * without any.
 */
export function reconciledLedgerState(outcome: ReconciliationOutcome): 'succeeded' | 'failed' {
  return outcome === 'effect_occurred' ? 'succeeded' : 'failed';
}

/**
 * The consequential content of an approval, gathered at the moment a proof is minted and again at
 * the moment it is spent.
 *
 * It deliberately carries **live** revisions alongside the request's immutable summary. Binding to
 * the summary alone would bind to what was prepared, not to what would actually run: editing the
 * script or the channel profile after the request was prepared changes what a provider would be
 * asked for while leaving the request row untouched. Including the live revisions is what makes an
 * edit void the earlier approval rather than silently ride along with it (D-067).
 *
 * The decision note is deliberately **absent**. A note is explanatory text for a person to read
 * later; letting it into the digest would make an automated identity depend on prose.
 */
export type ApprovalPresenceSubject = {
  purpose: 'approval_decision';
  requestId: string;
  requestRevision: number;
  requestState: string;
  kind: string;
  scriptId: string;
  jobId: string | null;
  summaryScriptRevision: number;
  summaryProfileRevision: number;
  summarySceneCount: number;
  summaryReferenceCount: number;
  summaryCapabilityCount: number;
  summaryEstimatedCredits: number;
  summaryPreflightVerdict: string;
  summaryPreflightReportId: string;
  summaryGenerationIntentDigest: string | null;
  summaryRequestedModel: string | null;
  summaryRequestedAspectRatio: string | null;
  summaryRequestedResolution: string | null;
  summaryRequestedDuration: string | null;
  summaryRequestedBatchCount: number | null;
  summaryRequestedOutputDelivery: string | null;
  summaryAuthorizedCreditBudget: number | null;
  liveScriptRevision: number;
  liveScriptSceneCount: number;
  liveScriptBurnSubtitles: boolean;
  liveScriptReferenceIds: string[];
  liveScriptReferences: Array<{ id: string; revision: number }>;
  liveProfileId: string;
  liveProfileRevision: number;
  preparation?: { version: 1; id: string; digest: string };
};

/**
 * The consequential content of an `uncertain` ledger row.
 *
 * `requestDigest` is included because it identifies the payload the ambiguous call carried, and
 * `ledgerRevision` because a row that moved is a row the person was not looking at. The note is
 * absent for the same reason as above.
 */
export type ReconciliationPresenceSubject = {
  purpose: 'ledger_reconciliation';
  idempotencyKey: string;
  ledgerRevision: number;
  ledgerState: string;
  jobId: string;
  scope: string;
  requestDigest: string;
};

export type PresenceSubject =
  ApprovalPresenceSubject | ReconciliationPresenceSubject | PresenceSessionSubject;

/** The opaque identity of whatever a proof is about, independent of which purpose it serves. */
export function presenceSubjectIdentity(subject: PresenceSubject): {
  subjectId: string;
  subjectRevision: number;
} {
  if (subject.purpose === 'approval_decision')
    return { subjectId: subject.requestId, subjectRevision: subject.requestRevision };
  if (subject.purpose === 'ledger_reconciliation')
    return { subjectId: subject.idempotencyKey, subjectRevision: subject.ledgerRevision };
  return { subjectId: subject.runtimeInstanceId, subjectRevision: subject.policyRevision };
}

/**
 * The canonical serialization a snapshot digest is taken over.
 *
 * Keys are sorted and arrays keep their order, so the same content always produces the same string
 * regardless of how the object was assembled. This is the **one** function both issuance and
 * verification use; two serializers that agree today are two serializers that will disagree later,
 * and the failure would be silent in the safe-looking direction — a proof that still verifies after
 * the content moved.
 */
export function canonicalPresenceSnapshot(subject: PresenceSubject): string {
  if (subject.purpose === 'approval_decision' && subject.preparation) {
    const { preparation, ...legacy } = subject;
    return JSON.stringify({
      version: 2,
      legacySnapshot: stableSerialize(legacy),
      preparation: { version: 1, id: preparation.id, digest: preparation.digest },
    });
  }
  return stableSerialize(subject);
}

function stableSerialize(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stableSerialize).join(',')}]`;
  return `{${Object.entries(value as Record<string, unknown>)
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([key, item]) => `${JSON.stringify(key)}:${stableSerialize(item)}`)
    .join(',')}}`;
}

/**
 * What the Studio is given when a proof is requested.
 *
 * The code is **not** in here, and that omission is the entire mechanism. Everything in this view
 * is already derivable from data the Studio can read; the one value that is not travels over the
 * issuance channel instead.
 */
export type HumanPresenceChallengeView = {
  contractVersion: 1;
  proofId: string;
  purpose: PresenceProofPurpose;
  subjectId: string;
  subjectRevision: number;
  decision: PresenceDecision;
  snapshotDigest: string;
  nonce: string;
  issuedAt: string;
  expiresAt: string;
  /** Where the person should look for the code. A label, not a location. */
  channel: string;
};

/**
 * What the issuance channel is handed. It is the only place the code exists outside the person's
 * head, and it never crosses the loopback transport.
 */
export type HumanPresenceNotice = {
  proofId: string;
  code: string;
  purpose: PresenceProofPurpose;
  subjectId: string;
  subjectRevision: number;
  decision: PresenceDecision;
  snapshotDigest: string;
  expiresAt: string;
};

/**
 * The port a concrete issuance channel implements.
 *
 * Deliberately one method returning nothing: a channel delivers a notice to a person and reports
 * nothing back, so no code path can read a code out of the channel it was written to. A channel
 * that throws is a channel that could not reach anyone, and the caller refuses rather than
 * proceeding.
 */
export interface HumanPresenceChannel {
  /** A stable label for where a person should look. Shown in the Studio, never a filesystem hint. */
  readonly label: string;
  publish(notice: HumanPresenceNotice): void;
}

/** The durable proof record as the human-decision surface exposes it. Never carries the code. */
export type HumanPresenceProofView = {
  contractVersion: 1;
  id: string;
  purpose: PresenceProofPurpose;
  subjectId: string;
  subjectRevision: number;
  decision: PresenceDecision;
  snapshotDigest: string;
  nonce: string;
  issuedAt: string;
  expiresAt: string;
  channel: string;
};

/** One `uncertain` ledger row, reduced to evidence that is safe to show. */
export type UncertainRequestView = {
  contractVersion: 1;
  idempotencyKey: string;
  jobId: string;
  scope: string;
  requestDigest: string;
  state: string;
  actionAttemptId: string;
  reconciliationId: string | null;
  revision: number;
  createdAt: string;
  updatedAt: string;
};

/** One recorded human conclusion. Append-only; the ledger row points back at the newest one. */
export type LedgerReconciliationView = {
  contractVersion: 1;
  id: string;
  idempotencyKey: string;
  sequence: number;
  fromState: string;
  observedOutcome: ReconciliationOutcome;
  resultingState: string;
  reconciledBy: string;
  note: string;
  presenceProofId: string;
  reconciledAt: string;
};

/**
 * The proof as the **server** holds it: the view plus the stored code hash.
 *
 * The hash is on a separate type rather than on {@link HumanPresenceProofView} so it cannot be
 * returned by accident. No transport result type mentions this shape; the verifier is its only
 * reader, and an HTTP-level test asserts no response body ever carries a stored hash.
 */
export type HumanPresenceProofRecord = HumanPresenceProofView & {
  codeHash: string;
  /**
   * Whether the proof has already been spent.
   *
   * Read here so a replay gets its own named refusal rather than the less specific one that would
   * otherwise fire first — a spent proof is usually also a proof whose subject has since moved, and
   * reporting "the content changed" for "you already used this" would hide the invariant that
   * matters. This read is **not** the guarantee: the primary key on
   * `human_presence_proof_consumptions`, inside the transaction that spends the proof, is. Two
   * concurrent callers can both read `false` here and only one of them can insert.
   */
  consumed: boolean;
};

export type UncertainRequestDetailView = {
  request: UncertainRequestView;
  reconciliations: LedgerReconciliationView[];
};

export type ReconciliationsListOptions = { limit?: number };

/* ------------------------------------------------------------------------------------------------
 * The presence session and the presence switch (M06-1c §6; D-121, D-122).
 *
 * Two mechanisms, authorized by the Product Owner on 2026-09-09, and they compose. Neither moves
 * anything but the presence step: approval, budget, idempotency, the spend cap and the retry rules
 * are exactly as they were.
 *
 * The absolute rule is unchanged and is what shapes everything below. The code is requested, read
 * and typed by a person; it is never stored, never logged, never written to evidence. A session is
 * a **derived** record — it says that a person proved presence once, when, on which runtime
 * process, and until when. Nothing in it could reconstruct a code.
 * ---------------------------------------------------------------------------------------------- */

/** How long an unlocked session lasts by default: one working day's shift, and no idle timer. */
export const PRESENCE_SESSION_DEFAULT_TTL_SECONDS = 8 * 60 * 60;
export const PRESENCE_SESSION_MINIMUM_TTL_SECONDS = 60;
export const PRESENCE_SESSION_MAXIMUM_TTL_SECONDS = 24 * 60 * 60;

/** The one decision a presence-session proof can be bound to. */
export const presenceSessionDecisions = ['unlock'] as const;

/**
 * What a person is proving when they unlock a session.
 *
 * The subject is the **runtime instance**, which is what makes the binding in §6 real rather than
 * decorative: a proof minted for one running control plane cannot be spent on another, and a new
 * process therefore has to be unlocked by a person again. The policy revision rides along as the
 * subject revision, so flipping the switch between minting a proof and spending it voids the proof
 * exactly as editing a script voids an approval proof (D-067).
 */
export type PresenceSessionSubject = {
  purpose: 'presence_session';
  runtimeInstanceId: string;
  policyRevision: number;
  presenceRequired: boolean;
};

/** The durable presence policy as the Studio reads it. Never reachable from the MCP principal. */
export type PresencePolicyView = {
  contractVersion: 1;
  presenceRequired: boolean;
  sessionTtlSeconds: number;
  revision: number;
  updatedAt: string | null;
};

/** An unlocked session, as the header renders it. The code is not here and never was. */
export type PresenceSessionView = {
  contractVersion: 1;
  id: string;
  runtimeInstanceId: string;
  openedAt: string;
  expiresAt: string;
  /** Milliseconds left at the moment this view was read. Never negative. */
  remainingMilliseconds: number;
};

/** Everything the presence header needs, in one read. */
export type PresenceStateView = {
  contractVersion: 1;
  runtimeInstanceId: string;
  policy: PresencePolicyView;
  /** The current session, or null when the Studio is locked or presence is switched off. */
  session: PresenceSessionView | null;
};

/**
 * The channel label recorded for a proof no channel ever carried.
 *
 * A session-derived proof and a switched-off-policy proof have no code, so nothing was delivered
 * anywhere. Saying so is the honest value; naming a channel that published nothing would not be.
 */
export const PRESENCE_NO_CODE_ISSUED_CHANNEL = 'no_code_issued';

/** How a consequential decision was authorized. Recorded on the approval and on the job. */
export const presenceAuthorizationModes = ['per_action', 'session', 'not_required'] as const;
export type PresenceAuthorizationMode = (typeof presenceAuthorizationModes)[number];

/** The audit answer to "who was present, and when did they prove it", for one job. */
export type JobPresenceAuthorizationView = {
  contractVersion: 1;
  jobId: string;
  approvalRequestId: string;
  authorizationMode: PresenceAuthorizationMode;
  /** The mode at authorisation time. Flipping the switch later never rewrites this. */
  presenceRequired: boolean;
  presenceSessionId: string | null;
  createdAt: string;
};

/** A session was required and there was none open on this runtime instance. */
export const PRESENCE_SESSION_REQUIRED = 'PRESENCE_SESSION_REQUIRED';
/** The named session exists but is not the current one: it was locked, or superseded. */
export const PRESENCE_SESSION_NOT_OPEN = 'PRESENCE_SESSION_NOT_OPEN';
/** The session's absolute lifetime has passed. It says so rather than proceeding. */
export const PRESENCE_SESSION_EXPIRED = 'PRESENCE_SESSION_EXPIRED';
/** The session belongs to a control plane that is no longer running. */
export const PRESENCE_SESSION_RUNTIME_MISMATCH = 'PRESENCE_SESSION_RUNTIME_MISMATCH';
/** The policy row moved between being read and being written. */
export const PRESENCE_POLICY_REVISION_CONFLICT = 'PRESENCE_POLICY_REVISION_CONFLICT';
/**
 * Turning presence off was attempted without an unlocked session.
 *
 * Approved by the Product Owner: you must be present to say "stop asking me to prove presence".
 */
export const PRESENCE_POLICY_SESSION_REQUIRED = 'PRESENCE_POLICY_SESSION_REQUIRED';

/** Milliseconds remaining on a session, floored at zero. One definition, used by store and view. */
export function presenceSessionRemaining(expiresAt: string, now: Date): number {
  return Math.max(0, Date.parse(expiresAt) - now.getTime());
}

/** Whether a session row is spendable right now. Ended or expired are both "no". */
export function isPresenceSessionCurrent(
  session: { expiresAt: string; endedAt: string | null; runtimeInstanceId: string },
  runtimeInstanceId: string,
  now: Date,
): boolean {
  return (
    session.endedAt === null &&
    session.runtimeInstanceId === runtimeInstanceId &&
    presenceSessionRemaining(session.expiresAt, now) > 0
  );
}
