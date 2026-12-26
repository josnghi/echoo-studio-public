/* ------------------------------------------------------------------------------------------------
 * Approval inbox: pure, dependency-free contract logic (D-062, D-063).
 *
 * Like `./preflight`, this module imports nothing. The Studio renders the inbox and needs the state
 * list and the transition rule at run time; reaching them through the `contracts` barrel or the
 * transport barrel would pull Zod and `discoverySchema` — including its `serviceToken` field — into
 * the browser bundle and fail the build's bundle-boundary check. `approvalsModuleHasNoImports` in
 * the source-boundary tests holds this file to that rule.
 * ---------------------------------------------------------------------------------------------- */

/** Where the human-decision surface is served. Deliberately not the ordinary API prefix (D-062). */
export const DECISION_ROUTE_PREFIX = '/__echoo/decision/v1/';

/**
 * The human-decision operations. These are **not** control-plane operations: they are served from
 * {@link DECISION_ROUTE_PREFIX} and refuse the service principal outright.
 *
 * Every one of them requires the exact Origin and the CSRF header — there is deliberately no
 * read/write split. A second hand-written set is exactly the divergence hazard the loopback
 * mutation-parity test exists to catch, and "all of them" cannot drift.
 */
export const decisionOperations = [
  'approvalsList',
  'approvalsGet',
  'approvalsDecide',
  // M03F. Asking for a presence code, and the `uncertain` reconciliation surface, are on this route
  // for the same reason approvals are: both are steps in a decision only a person may make, and
  // putting either on the control plane would hand it to every client holding the service token.
  //
  // Note what being reachable here does and does not give a caller. It can start a challenge; it
  // cannot finish one, because the code that makes a proof spendable never travels over this
  // transport at all.
  'presenceChallengeCreate',
  'reconciliationsList',
  'reconciliationsGet',
  'reconciliationsRecord',
  // M06-1c §6. The presence session and the presence switch are on this route and nowhere else,
  // and that placement is the enforcement rather than a tidiness preference: this route refuses a
  // bearer credential before it reads the body, so the MCP service principal can neither read the
  // switch, flip it, nor open a session. D-087 says a machine orchestrator may prepare a
  // consequential action and never confirm one; a tool that could turn presence off, or unlock a
  // session, would be a route around exactly that.
  'presenceState',
  'presenceSessionOpen',
  'presenceSessionEnd',
  'presencePolicySet',
] as const;
export type DecisionOperation = (typeof decisionOperations)[number];

export const approvalStates = ['pending', 'approved', 'rejected', 'expired'] as const;
export type ApprovalState = (typeof approvalStates)[number];

/** The only state a request can be decided from. Everything else is terminal. */
export const APPROVAL_PENDING_STATE = 'pending';

export const approvalDecisions = ['approve', 'reject'] as const;
export type ApprovalDecision = (typeof approvalDecisions)[number];

/**
 * Expiry is the one transition no human authors. It is attributed to this fixed principal so the
 * ledger never implies a person decided something a clock decided.
 */
export const APPROVAL_SYSTEM_EXPIRY_PRINCIPAL = 'system_expiry';

/** The principal recorded for a decision made by the local user through the Studio. */
export const APPROVAL_LOCAL_USER_PRINCIPAL = 'local_user';

/** How long a prepared request stays decidable before a sweep may expire it. */
export const APPROVAL_REQUEST_TTL_MILLISECONDS = 24 * 60 * 60 * 1000;

export const APPROVAL_NOT_FOUND = 'APPROVAL_NOT_FOUND';
export const APPROVAL_NOT_PENDING = 'APPROVAL_NOT_PENDING';
export const APPROVAL_REVISION_CONFLICT = 'APPROVAL_REVISION_CONFLICT';
export const APPROVAL_PRINCIPAL_REQUIRED = 'APPROVAL_PRINCIPAL_REQUIRED';

export function decisionTargetState(decision: ApprovalDecision): ApprovalState {
  return decision === 'approve' ? 'approved' : 'rejected';
}

export function isApprovalTerminal(state: ApprovalState): boolean {
  return state !== APPROVAL_PENDING_STATE;
}

/**
 * A request is decidable only while it is pending. This is stated once, here, so the control plane
 * and the Studio cannot disagree about whether a button should be offered.
 */
export function canDecide(state: ApprovalState): boolean {
  return state === APPROVAL_PENDING_STATE;
}

/**
 * The summary a request carries. Deliberately narrow: identifiers, counts, a verdict, and a credit
 * estimate. There is no field for prose, because an approval summary is shown to a person and then
 * persisted, and persisting free text here would route script and reference content into a durable
 * row that the audit boundary is specifically designed to keep it out of.
 */
export type ApprovalSummary = {
  scriptRevision: number;
  profileRevision: number;
  sceneCount: number;
  referenceCount: number;
  capabilityCount: number;
  estimatedCredits: number;
  preflightVerdict: string;
  preflightReportId: string;
  generationIntentDigest?: string | null;
  requestedModel?: string | null;
  /**
   * Spelled out rather than imported, because this module imports nothing by design (see the header
   * and `approvalsModuleHasNoImports`). The definition of record is `generationAspectRatios` in
   * `./live-execution`, and `m06-aspect-ratio-capability.test.ts` fails the build if the two drift.
   */
  requestedAspectRatio?: '16:9' | '9:16' | '4:3' | '1:1' | '3:4' | null;
  /** Null for an image request, which has no resolution to record (M06-1c §1c). */
  requestedResolution?: '360p' | '720p' | null;
  /** Null for an image request, which has no duration to record (M06-1c §1c). */
  requestedDuration?:
    | '3s'
    | '4s'
    | '5s'
    | '6s'
    | '7s'
    | '8s'
    | '9s'
    | '10s'
    | '11s'
    | '12s'
    | '13s'
    | '14s'
    | '15s'
    | null;
  requestedVideoMode?: 'Frames' | 'Ingredients' | undefined;
  requestedBatchCount?: number | null;
  requestedOutputDelivery?: 'provider_original' | 'provider_upscaled_1080p' | null;
  authorizedCreditBudget?: number | null;
  /** Provider project identity snapshotted from the Studio project's durable link. */
  providerProjectId?: string | null;
  /** Revision of that link at the moment the approval was prepared. */
  providerLinkRevision?: number | null;
  /**
   * How many provider attempts this authorisation covers, together with the budget above.
   *
   * Shown beside the budget in the Approval Inbox — *"up to 3 attempts, up to 36 credits"* — because
   * the §3a retry is the first mechanism that can issue more than one Create for one logical
   * request, and money staying visible before it is spent is the rule that feature is most likely to
   * erode. `null` and `1` both mean one attempt.
   */
  authorizedMaxAttempts?: number | null;
  /**
   * Present only on a Prepare-bound approval (WS-B1-GEN E2). Server-derived from the immutable
   * preparation snapshot; a client value is compared, never trusted.
   */
  preparation?:
    { version: 1; id: string; digest: string; exactQuote: number; expiresAt: string } | undefined;
};

export type ApprovalRequestView = {
  id: string;
  contractVersion: 1;
  jobId: string | null;
  scriptId: string;
  kind: string;
  summary: ApprovalSummary;
  state: ApprovalState;
  requestedAt: string;
  expiresAt: string;
  /** `null` exactly while `state` is `pending`; a decided request always records both. */
  decidedAt: string | null;
  decidedBy: string | null;
  decisionNote: string;
  /**
   * How many times a live authorization derived from this approval has been released (D-107).
   *
   * Visibility rather than a ceiling, and the distinction is deliberate. A release is permitted only
   * when the durable record proves the request never reached the provider, and that justification is
   * exactly as true on the ninth release as on the first — nothing was consumed, so nothing needs
   * replacing. A count-based cap would not make any single release safer; it would stop the mechanism
   * at an arbitrary number that the next person would simply raise.
   *
   * What a high count *does* mean is that something is repeatedly failing before the provider against
   * a live authorization — most often an agent debugging against it. That is precisely when a person
   * should be looking, so the number is put where a person decides, and reported per approval by
   * anything that spends one. A warning to a human, never a refusal by a machine.
   */
  liveAuthorizationReleaseCount: number;
  revision: number;
  createdAt: string;
  updatedAt: string;
};

export type ApprovalDecisionView = {
  contractVersion: 1;
  requestId: string;
  sequence: number;
  fromState: ApprovalState;
  toState: ApprovalState;
  decidedBy: string;
  decisionNote: string;
  decidedAt: string;
};

export type ApprovalRequestDetailView = {
  request: ApprovalRequestView;
  decisions: ApprovalDecisionView[];
};

export type ApprovalPrepareFields = {
  scriptId: string;
  jobId: string | null;
  kind: string;
  summary: ApprovalSummary;
};

export type ApprovalsListOptions = { state?: ApprovalState; limit?: number };
