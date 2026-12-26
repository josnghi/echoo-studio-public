/* ------------------------------------------------------------------------------------------------
 * Execution provenance and the first live slice: pure, dependency-free contract logic (D-087,
 * D-088, D-089, D-090).
 *
 * Like `./preflight`, `./approvals`, `./execution`, `./idempotency`, `./locators`, `./presence`,
 * and `./revisions`, this module has no runtime dependency — its one import is a **type** from
 * `./presence`, which is itself dependency-free, so nothing is added to any bundle. The Studio
 * renders the live panel and needs the
 * execution classes, the refusal codes, and the slice scope at run time; reaching them through the
 * `contracts` barrel or the transport barrel would pull Zod — and with it `discoverySchema` and its
 * `serviceToken` field — into the browser bundle and fail the build's bundle-boundary check.
 *
 * ## What this module is for
 *
 * D-087 states the invariant M04A has to satisfy: a job created by `fake_jobs_enqueue` must be
 * **structurally incapable** of reaching the live path, and the live path must be chosen by a
 * discriminator MCP v1 cannot produce — never by a runtime flag both paths pass through.
 *
 * The discriminator is {@link ExecutionClass}, written into the job row at creation and made
 * immutable by the database. MCP v1 cannot produce `live_google_flow` for three independent
 * reasons, any one of which would be sufficient:
 *
 *  1. no tool in the frozen 11-tool surface has a field that carries an execution class;
 *  2. `fakeJobsEnqueue` and `kocScriptsEnqueue` write {@link DETERMINISTIC_FAKE} as a literal —
 *     there is no parameter through which a caller of `ControlPlaneServices` could supply another;
 *  3. the only method that writes a live class is on a separate interface behind a separate route
 *     that refuses the bearer principal before it reads the body, exactly as the human-decision
 *     route does (D-062).
 *
 * The value is assigned once, by the authorized application path, and the worker **consumes** it.
 * No worker derives it, upgrades it, or recomputes it from a flag, from the current approval state,
 * or from the environment. A fake job stays fake for ever, including after the live flag is turned
 * on — which is the property the M04A acceptance test asserts directly.
 * ---------------------------------------------------------------------------------------------- */

/**
 * Where a job was originated.
 *
 * Recorded provenance, not a gate on its own: the gate is which interface the creation call
 * arrived on. It is here because "which client asked for this" is a durable fact about a job that
 * nothing else records, and because a live job must be able to state that a person in the Studio
 * asked for it rather than leaving that to be inferred from the absence of a bearer token.
 *
 * `mcp_or_local` is the value migration `014` backfills onto every job created before this
 * milestone. It is the term the audit actor column has always used for "this build did not
 * distinguish the two", so it is an honest historical statement rather than a sentinel — and it is
 * deliberately absent from {@link LIVE_ACTION_ORIGINATORS}, so a pre-M04A job can never satisfy the
 * origin half of the live gate.
 */
import type { PresenceAuthorizationMode } from './presence';

export const jobOrigins = ['studio', 'mcp', 'control_plane', 'mcp_or_local'] as const;
export type JobOrigin = (typeof jobOrigins)[number];

export function isJobOrigin(value: unknown): value is JobOrigin {
  return typeof value === 'string' && (jobOrigins as readonly string[]).includes(value);
}

/**
 * The deterministic, free, offline execution class. Every job this system created before M04A is
 * one of these, and the statement is true rather than assumed: nothing else existed.
 */
export const DETERMINISTIC_FAKE = 'deterministic_fake';

/**
 * The first live execution class: one Google Flow `text_to_video` generation, Studio-originated,
 * approved, and paid for by the user.
 */
export const LIVE_GOOGLE_FLOW = 'live_google_flow';

export const executionClasses = [DETERMINISTIC_FAKE, LIVE_GOOGLE_FLOW] as const;
export type ExecutionClass = (typeof executionClasses)[number];

/**
 * The classes that reach a real provider and can spend the user's money.
 *
 * An **allowlist**, for the reason D-069 gives, and pointed the safe way round: a class nobody
 * anticipated is not live, so an unknown value cannot acquire the live worker's attention by being
 * new. The inverse — "anything that is not `deterministic_fake` is fake" — would hand a
 * mis-migrated or corrupt value to the fake worker, which is the free path and therefore the safe
 * default, but it would also mean the live worker's claim predicate was a denylist. Both halves are
 * written as allowlists so neither depends on the other being right.
 */
export const LIVE_EXECUTION_CLASSES: readonly ExecutionClass[] = [LIVE_GOOGLE_FLOW];

export function isLiveExecutionClass(value: unknown): boolean {
  return typeof value === 'string' && (LIVE_EXECUTION_CLASSES as readonly string[]).includes(value);
}

export function isExecutionClass(value: unknown): value is ExecutionClass {
  return typeof value === 'string' && (executionClasses as readonly string[]).includes(value);
}

/**
 * How many consequential generations one live job may ever reserve.
 *
 * One. Not "one at a time" and not "one per attempt": one, for the lifetime of the job row, kept by
 * a primary key on `live_generation_reservations`. A live job that fails safely does not get a
 * second try — a person creates a new intention, gets a new approval, and reads a new presence code.
 * That is deliberately stricter than the request ledger, which would release a row whose recovery
 * proved the call never started, because the ledger protects against *repeating* an effect and this
 * protects against a programming error producing an effect nobody asked for.
 */
export const LIVE_GENERATIONS_PER_JOB = 1;

/* ------------------------------------------------------------------------------------------------
 * The provider surface this slice knows how to drive.
 * ---------------------------------------------------------------------------------------------- */

/**
 * The adapter's own name for the service. Not a hostname and not a URL: those are resource
 * bindings that change with deployment and would make the registry describe a location rather than
 * a thing (§23.2). The origin the session actually drives is supplied by the composition.
 */
export const LIVE_PROVIDER = 'google.flow';
/**
 * The same provider's id in the capability registry, which is a different string on purpose.
 *
 * `LIVE_PROVIDER` names the surface the adapter drives; this names the provider a person chooses in
 * the Studio and the one recorded against generated media. They were both written out as literals
 * in the places that needed them, and the two routes that record a scene's chosen frame — the
 * worker's automatic adoption and a person's choice — ended up writing different providers for the
 * same generation (M06-1f §2). One name, one definition.
 */
export const LIVE_PROVIDER_CAPABILITY_ID = 'google_flow';
export const LIVE_SURFACE = 'compose';

/** The interaction targets this adapter knows. Stable names the code asks for, never page text. */
export const LIVE_TARGET_PROMPT = 'flow.compose.prompt';
export const LIVE_TARGET_SUBMIT = 'flow.compose.submit';
export const LIVE_TARGET_RESULT = 'flow.compose.result';

/**
 * The fixture key recorded against the bootstrap locator candidate.
 *
 * It exists so the durable row states its own provenance: this candidate was authored from the
 * adapter's description of the surface and has **not** been observed against a live DOM. M03E's
 * promotion rule is unchanged and is what keeps it a candidate — `promoteLocator` requires a
 * positive and a negative regression bound to the version being promoted, and observing the live
 * surface can only produce those observations, never authorize the promotion itself.
 */
export const LIVE_BOOTSTRAP_FIXTURE_KEY = 'bootstrap_unverified';

/* ------------------------------------------------------------------------------------------------
 * Refusals. Every one is its own stable code so a caller, a test, and a review can each name which
 * invariant fired rather than reading one generic failure.
 * ---------------------------------------------------------------------------------------------- */

/** The runtime was not composed with live execution, so no live job can be created at all. */
export const LIVE_EXECUTION_NOT_ENABLED = 'LIVE_EXECUTION_NOT_ENABLED';
/** The originator is not one {@link LIVE_ACTION_ORIGINATORS} admits. */
export const LIVE_ORIGIN_FORBIDDEN = 'LIVE_ORIGIN_FORBIDDEN';
/** The capability the script needs is outside the first live slice. */
export const LIVE_CAPABILITY_OUT_OF_SLICE = 'LIVE_CAPABILITY_OUT_OF_SLICE';
/** The script attaches references, and the first live slice has no reference path. */
export const LIVE_REFERENCES_NOT_PERMITTED = 'LIVE_REFERENCES_NOT_PERMITTED';
/** No approval request was named, or the one named is not `approved`. */
export const LIVE_APPROVAL_REQUIRED = 'LIVE_APPROVAL_REQUIRED';
/** The approval was decided without spending a human-presence proof, so no person was shown to be there. */
export const LIVE_PRESENCE_PROOF_REQUIRED = 'LIVE_PRESENCE_PROOF_REQUIRED';
/**
 * The approved snapshot is not the content that would run.
 *
 * The strong one. A live job binds the **exact** approved consequential snapshot digest, and both
 * creation and submission compare against that binding rather than asking whether some approved
 * request exists for this script. A newer approval never retroactively authorizes an older live
 * job, and an older approval never authorizes changed content.
 */
export const LIVE_APPROVAL_SNAPSHOT_MISMATCH = 'LIVE_APPROVAL_SNAPSHOT_MISMATCH';
/** The job carries no live authorization row, so nothing ever bound an approval to it. */
export const LIVE_AUTHORIZATION_REQUIRED = 'LIVE_AUTHORIZATION_REQUIRED';
/** The content the bound approval described has moved since the job was created. */
export const LIVE_AUTHORIZATION_STALE = 'LIVE_AUTHORIZATION_STALE';
/** The bound approval is no longer `approved`, or is no longer at the revision that was bound. */
export const LIVE_APPROVAL_NOT_CURRENT = 'LIVE_APPROVAL_NOT_CURRENT';
/** This job already reserved its one generation. The hard spend ceiling. */
export const LIVE_SPEND_CAP_EXCEEDED = 'LIVE_SPEND_CAP_EXCEEDED';
/**
 * The approval, or the presence proof behind it, has already authorized a live job.
 *
 * The ceiling anchored at the **evidence** rather than at the work. Without it, one approval could
 * be spent repeatedly to create live job after live job, and each of those would pass its own spend
 * cap quite happily, because that cap is per job.
 */
export const LIVE_APPROVAL_ALREADY_SPENT = 'LIVE_APPROVAL_ALREADY_SPENT';
/** A worker asked to execute a job whose execution class it does not serve. */
export const LIVE_EXECUTION_CLASS_MISMATCH = 'LIVE_EXECUTION_CLASS_MISMATCH';
/** No promoted locator exists for the live surface, so nothing may be interacted with. */
export const LIVE_LOCATOR_UNVERIFIED = 'LIVE_LOCATOR_UNVERIFIED';
/** The provider surface asked for a sign-in instead of the composition surface. */
export const LIVE_SIGN_IN_REQUIRED = 'LIVE_SIGN_IN_REQUIRED';
/**
 * The provider page is not the exact authorized project.
 *
 * Its own code rather than a surface-changed or a timeout, because it means something different and
 * a different thing fixes it: the tab settled on a generic Flow landing page, the project chooser,
 * or another project, and no amount of waiting will turn that into the authorized project. Nothing
 * was typed and nothing was clicked (D-106).
 */
export const LIVE_PROJECT_CONTEXT_MISMATCH = 'LIVE_PROJECT_CONTEXT_MISMATCH';
/** The immutable job intent is missing or no longer matches its creation digest. */
export const LIVE_GENERATION_INTENT_REQUIRED = 'LIVE_GENERATION_INTENT_REQUIRED';
/** Requested settings could not be applied and read back exactly on the provider surface. */
export const LIVE_SETTINGS_MISMATCH = 'LIVE_SETTINGS_MISMATCH';
/**
 * A human authorisation was asked to bind a reference by an identity Echoo does not own and cannot
 * rely on.
 *
 * Raised at **authorisation** time rather than at submit time, and that placement is the whole
 * point: an approval is a person's decision about an exact thing, so binding it to something that
 * will have ceased to exist by the time it is spent is a defect in the approval, not in the run.
 */
export const LIVE_REFERENCE_IDENTITY_NOT_DURABLE = 'LIVE_REFERENCE_IDENTITY_NOT_DURABLE';

/** The chosen provider route cannot consume this reference media type and role. */
export const LIVE_REFERENCE_CAPABILITY_UNAVAILABLE = 'LIVE_REFERENCE_CAPABILITY_UNAVAILABLE';

/**
 * A required reference **source** is not valid: a managed asset is gone or changed, the reference
 * configuration is invalid, or a provider-library identity no longer exists in the Flow library.
 */
export const LIVE_REFERENCE_UNRESOLVED = 'LIVE_REFERENCE_UNRESOLVED';
/**
 * The reference source is valid, but the provider's attach pipeline did not complete: the picker did
 * not open or settle, the upload was not observed as exactly one new identity, or the chip never
 * appeared. Nothing was submitted. A different remediation from {@link LIVE_REFERENCE_UNRESOLVED}:
 * check the provider, not the reference.
 */
export const LIVE_PROVIDER_REFERENCE_ATTACH_FAILED = 'LIVE_PROVIDER_REFERENCE_ATTACH_FAILED';
/**
 * The composer's own settings chip did not read back as the settings that were requested.
 *
 * Its own code rather than the generic surface-change one, because it is the one surface refusal a
 * person can act on directly: the failure carries the requested signature and the observed one, and
 * the difference between them is usually the whole answer (M06-1c §2).
 */
export const LIVE_SETTINGS_READBACK_MISMATCH = 'LIVE_SETTINGS_READBACK_MISMATCH';
/**
 * A sub-step of the settings step refused before the chip was read back (M06-1i §1).
 *
 * Its own code, separate from the readback mismatch, because the two were reported as one: a model
 * that could not be verified surfaced as a readback failure printing two signatures that matched.
 * The failure carries `flow.compose.settings:<reason>`, what the sub-step expected, and what it read.
 */
export const LIVE_SETTINGS_NOT_VERIFIED = 'LIVE_SETTINGS_NOT_VERIFIED';
/**
 * The prompt the composer holds could not be verified as exactly the prompt that was approved.
 *
 * Its own code rather than the generic surface-change one (M06-1h §6). It recurred across two live
 * sittings under `LIVE_SURFACE_CHANGED`, which told a person the provider had changed when what had
 * happened was a verification Echoo itself refused. The failure carries the sub-step and the
 * verifier's six numbers — counts and booleans, never the prompt.
 */
export const LIVE_PROMPT_NOT_VERIFIED = 'LIVE_PROMPT_NOT_VERIFIED';
/** The provider credit statement could not be read as an exact bounded integer quote. */
export const LIVE_CREDIT_QUOTE_UNREADABLE = 'LIVE_CREDIT_QUOTE_UNREADABLE';
/** The next provider action would exceed this job's remaining authorised budget. */
export const LIVE_CREDIT_BUDGET_EXCEEDED = 'LIVE_CREDIT_BUDGET_EXCEEDED';
/** Completed provider media could not be acquired or did not contain an allowed media signature. */
export const LIVE_MEDIA_ACQUISITION_FAILED = 'LIVE_MEDIA_ACQUISITION_FAILED';

/* ------------------------------------------------------------------------------------------------
 * Attaching to the operator's own Chrome (M04B, D-093).
 * ---------------------------------------------------------------------------------------------- */

/**
 * No debug endpoint was configured, so there is nothing to attach to.
 *
 * A refusal and never a fallback. The obvious "helpful" behaviours here — probing the usual ports,
 * or launching a browser when none is reachable — are both wrong: probing means Echoo attaching to
 * a browser nobody pointed it at, and launching is the approach M04A proved cannot work and that
 * D-093 forbids outright. Absent configuration means the operator has not yet done the one thing
 * only they can do.
 */
export const LIVE_ATTACH_NOT_CONFIGURED = 'LIVE_ATTACH_NOT_CONFIGURED';

/**
 * The debug endpoint was configured and nothing answered, or what answered was not a browser.
 *
 * Its own code, separate from {@link LIVE_ATTACH_NOT_CONFIGURED}, because the two mean different
 * things to the person reading them: one is "you have not told me where Chrome is", the other is "I
 * looked where you told me and Chrome was not there".
 */
export const LIVE_ATTACH_UNREACHABLE = 'LIVE_ATTACH_UNREACHABLE';

/**
 * Chrome answered but exposed no browsing context to open a tab in.
 *
 * Reachable in practice when Chrome was started with remote debugging but has no window open. It is
 * distinct from unreachable because the fix is different: start a window, rather than start Chrome.
 */
export const LIVE_ATTACH_NO_CONTEXT = 'LIVE_ATTACH_NO_CONTEXT';

/**
 * What the operator has to do, in one short line a durable error message can carry.
 *
 * The full instructions live in the README and in D-093; this is the sentence that appears on a
 * job that stopped, so it has to be actionable without being a paragraph. The audit boundary bounds
 * message length, and a truncated instruction is worse than a short one.
 */
export const LIVE_ATTACH_INSTRUCTION =
  'Start your own Chrome with remote debugging enabled, sign in to Google there, then try again';

/**
 * The loopback debug endpoint for a port.
 *
 * `127.0.0.1` rather than `localhost`, deliberately: `localhost` can resolve to `::1` first, and
 * Chrome's debug listener binds IPv4 by default, so the friendlier spelling is the one that
 * intermittently fails. Loopback is not a preference here either — Chrome refuses remote debugging
 * connections whose `Host` is not a loopback literal, and that refusal is a control worth keeping.
 */
export function chromeDebugEndpoint(port: number): string {
  return `http://127.0.0.1:${String(port)}`;
}

/** A debug port has to be a real, non-privileged TCP port. Anything else is a configuration error. */
export function isUsableDebugPort(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 1024 && value <= 65_535;
}

/**
 * Every refusal this slice can produce, so a test can assert the set is closed and a reviewer can
 * read the whole gate in one place.
 */
export const liveExecutionRefusalCodes = [
  LIVE_EXECUTION_NOT_ENABLED,
  LIVE_ORIGIN_FORBIDDEN,
  LIVE_CAPABILITY_OUT_OF_SLICE,
  LIVE_REFERENCES_NOT_PERMITTED,
  LIVE_APPROVAL_REQUIRED,
  LIVE_PRESENCE_PROOF_REQUIRED,
  LIVE_APPROVAL_SNAPSHOT_MISMATCH,
  LIVE_APPROVAL_ALREADY_SPENT,
  LIVE_AUTHORIZATION_REQUIRED,
  LIVE_AUTHORIZATION_STALE,
  LIVE_APPROVAL_NOT_CURRENT,
  LIVE_SPEND_CAP_EXCEEDED,
  LIVE_EXECUTION_CLASS_MISMATCH,
  LIVE_LOCATOR_UNVERIFIED,
  LIVE_SIGN_IN_REQUIRED,
  LIVE_PROJECT_CONTEXT_MISMATCH,
  LIVE_ATTACH_NOT_CONFIGURED,
  LIVE_ATTACH_UNREACHABLE,
  LIVE_ATTACH_NO_CONTEXT,
  'CHROME_OWNER_BUSY',
  'CHROME_OWNER_FENCED',
  LIVE_GENERATION_INTENT_REQUIRED,
  LIVE_SETTINGS_MISMATCH,
  LIVE_SETTINGS_READBACK_MISMATCH,
  LIVE_SETTINGS_NOT_VERIFIED,
  LIVE_REFERENCE_UNRESOLVED,
  LIVE_PROVIDER_REFERENCE_ATTACH_FAILED,
  LIVE_REFERENCE_CAPABILITY_UNAVAILABLE,
  LIVE_REFERENCE_IDENTITY_NOT_DURABLE,
  LIVE_CREDIT_QUOTE_UNREADABLE,
  LIVE_CREDIT_BUDGET_EXCEEDED,
  LIVE_MEDIA_ACQUISITION_FAILED,
] as const;
export type LiveExecutionRefusalCode = (typeof liveExecutionRefusalCodes)[number];

/* ------------------------------------------------------------------------------------------------
 * What is bound, and what is re-checked.
 * ---------------------------------------------------------------------------------------------- */

/**
 * The consequential content a live job is bound to, as durable values a SQL predicate can compare.
 *
 * This is the **submission-time** half of the approval binding. The creation-time half is stronger
 * and lives in the application layer: it recomputes the canonical presence snapshot the person was
 * shown and requires it to equal the digest the consumed proof carries, using D-081's one
 * serializer. That check needs a hash, and hashing needs `node:crypto`, which must never be
 * reachable from the browser bundle — so it stays beside the verifier.
 *
 * These fields are what the durable write can re-verify without hashing, inside the transaction
 * that reserves the generation. Every one of them is a component of the digest above, so a change
 * that would break the digest also breaks one of these. Two layers over one fact, checked at two
 * moments, neither of them relying on the other having run.
 */
export type LiveAuthorizationBinding = {
  scriptId: string;
  scriptRevision: number;
  profileId: string;
  profileRevision: number;
  referenceFingerprint: string;
  sceneCount: number;
  burnSubtitles: boolean;
  preflightReportId: string;
  approvalRequestId: string;
  approvalRevision: number;
  approvalSnapshotDigest: string;
  presenceProofId: string;
  preparation?: { id: string; digest: string };
};

/** One live job's authorization as the Studio may see it. Carries no code and no page content. */
export type LiveJobAuthorizationView = LiveAuthorizationBinding & {
  contractVersion: 1;
  jobId: string;
  createdAt: string;
};

/** What the Studio is told about the live slice: whether it exists, and what it admits. */
export type LiveSliceStatusView = {
  contractVersion: 1;
  enabled: boolean;
  provider: typeof LIVE_PROVIDER;
  surface: typeof LIVE_SURFACE;
  executionClass: typeof LIVE_GOOGLE_FLOW;
  generationsPerJob: number;
  /** True only when a promoted last-known-good locator exists for the consequential control. */
  locatorVerified: boolean;
  /** Read-only inventory observed on the authorized Flow project surface, keyed by provider id. */
  providerAssets: ProviderAssetInventoryView[];
};

/* ------------------------------------------------------------------------------------------------
 * Releasing an authorization the durable record proves never reached the provider (D-107).
 * ---------------------------------------------------------------------------------------------- */

/**
 * The counts a release decision was made on. Counts only — never content, never a page, never a
 * prompt — so the whole structure is safe to persist, audit, and show.
 *
 * `persistedQuoteCount` is deliberately reported beside `providerExecutionCount` even though the
 * schema makes them the same number: `provider_executions.quoted_credits` is `NOT NULL`, so a
 * persisted quote and a provider execution are one durable fact rather than two. Reporting both
 * says that plainly instead of implying an independent check that does not exist.
 */
export type LiveAuthorizationReleaseEvidence = {
  jobId: string;
  providerExecutionCount: number;
  providerResultCount: number;
  managedAssetCount: number;
  persistedQuoteCount: number;
  submitLifecycleCount: number;
  uncertainSignalCount: number;
};

/** One durable release. Append-only: what was released, when, on which evidence, by whose action. */
export type LiveAuthorizationReleaseView = {
  contractVersion: 1;
  id: string;
  releasedJobId: string;
  approvalRequestId: string;
  presenceProofId: string;
  /** The epoch this release opened. The next authorization for the approval must carry it exactly. */
  releaseEpoch: number;
  evidence: LiveAuthorizationReleaseEvidence;
  releasedBy: string;
  releasedAt: string;
};

/** The job is not a live job, or nothing ever bound an authorization to it. */
export const LIVE_RELEASE_NOT_RELEASABLE_JOB = 'LIVE_RELEASE_NOT_RELEASABLE_JOB';
/** This job's authorization has already been released once. Releases do not accumulate. */
export const LIVE_RELEASE_ALREADY_RELEASED = 'LIVE_RELEASE_ALREADY_RELEASED';
/**
 * The record says nobody knows what happened.
 *
 * Never releasable, and it is the one refusal that is not about a count. `uncertain` is the state
 * that exists precisely because the outcome was not observed, so treating it as "no evidence of a
 * charge" would invert its meaning: absence of proof of spending is not proof of no spending.
 */
export const LIVE_RELEASE_OUTCOME_UNCERTAIN = 'LIVE_RELEASE_OUTCOME_UNCERTAIN';
/** A provider execution — and therefore a persisted provider quote — exists for this job. */
export const LIVE_RELEASE_PROVIDER_EXECUTION_PRESENT = 'LIVE_RELEASE_PROVIDER_EXECUTION_PRESENT';
/** A provider result exists for this job, so the provider produced something. */
export const LIVE_RELEASE_PROVIDER_RESULT_PRESENT = 'LIVE_RELEASE_PROVIDER_RESULT_PRESENT';
/** A managed asset is owned by this job, so bytes were acquired. */
export const LIVE_RELEASE_MANAGED_ASSET_PRESENT = 'LIVE_RELEASE_MANAGED_ASSET_PRESENT';
/** A submit lifecycle was persisted: a side-effect checkpoint, attempt state, or ledger row. */
export const LIVE_RELEASE_SUBMIT_LIFECYCLE_PRESENT = 'LIVE_RELEASE_SUBMIT_LIFECYCLE_PRESENT';
/**
 * One of the evidence reads did not answer.
 *
 * Fail-closed on the read itself, not only on its result. A release granted because a query failed
 * would be a release granted on no evidence at all, which is the exact opposite of the rule.
 */
export const LIVE_RELEASE_EVIDENCE_UNREADABLE = 'LIVE_RELEASE_EVIDENCE_UNREADABLE';

/** Every refusal the release rule can produce, so a test can assert the set is closed. */
export const liveAuthorizationReleaseRefusalCodes = [
  LIVE_RELEASE_NOT_RELEASABLE_JOB,
  LIVE_RELEASE_ALREADY_RELEASED,
  LIVE_RELEASE_OUTCOME_UNCERTAIN,
  LIVE_RELEASE_PROVIDER_EXECUTION_PRESENT,
  LIVE_RELEASE_PROVIDER_RESULT_PRESENT,
  LIVE_RELEASE_MANAGED_ASSET_PRESENT,
  LIVE_RELEASE_SUBMIT_LIFECYCLE_PRESENT,
  LIVE_RELEASE_EVIDENCE_UNREADABLE,
] as const;
export type LiveAuthorizationReleaseRefusalCode =
  (typeof liveAuthorizationReleaseRefusalCodes)[number];

/**
 * Whether one authorization may be released, decided from evidence alone.
 *
 * Pure, and separate from the store on purpose: the decision is the rule, and a rule that can only
 * be exercised by building durable rows can only be tested in the combinations those rows happen to
 * allow. Here every fact can be varied one at a time, so each refusal has a negative control that
 * isolates it and a positive control beside it (ENGINEERING_STANDARDS §1).
 *
 * The order is deliberate. `uncertain` comes first because it is the only fact that is not a count
 * of something that happened — it is the record saying nobody knows, and no later count can make
 * that safe. The rest run strongest-evidence-first, so the code a caller sees names the most
 * conclusive reason the release was refused.
 */
export function evaluateLiveAuthorizationRelease(
  evidence: LiveAuthorizationReleaseEvidence,
): { releasable: true } | { releasable: false; code: LiveAuthorizationReleaseRefusalCode } {
  if (evidence.uncertainSignalCount > 0) {
    return { releasable: false, code: LIVE_RELEASE_OUTCOME_UNCERTAIN };
  }
  if (evidence.providerResultCount > 0) {
    return { releasable: false, code: LIVE_RELEASE_PROVIDER_RESULT_PRESENT };
  }
  if (evidence.managedAssetCount > 0) {
    return { releasable: false, code: LIVE_RELEASE_MANAGED_ASSET_PRESENT };
  }
  if (evidence.providerExecutionCount > 0 || evidence.persistedQuoteCount > 0) {
    return { releasable: false, code: LIVE_RELEASE_PROVIDER_EXECUTION_PRESENT };
  }
  if (evidence.submitLifecycleCount > 0) {
    return { releasable: false, code: LIVE_RELEASE_SUBMIT_LIFECYCLE_PRESENT };
  }
  return { releasable: true };
}

/**
 * What a release is, stated as an invariant rather than as a comment on an implementation.
 *
 * A release restores spendability and **runs nothing**. There is no path from it to a provider
 * Create: it takes no settings, produces no job, claims no lease, and touches no worker. A person
 * still enqueues afterwards, which is the same rule that keeps reconciliation from becoming a retry
 * loop. `tests/integration/live-slice.test.ts` proves it by counting provider submissions after a
 * release and asserting zero.
 */
export const LIVE_RELEASE_STARTS_NOTHING = true as const;

/** The durable record that a live job spent its one generation. Written once, never updated. */
export type LiveGenerationReservationView = {
  contractVersion: 1;
  jobId: string;
  idempotencyKey: string;
  approvalRequestId: string;
  presenceProofId: string;
  reservedAt: string;
};

/* ------------------------------------------------------------------------------------------------
 * M05 generation intent and result ownership.
 * ---------------------------------------------------------------------------------------------- */

export const generationMediaTypes = ['image', 'video'] as const;
export type GenerationMediaType = (typeof generationMediaTypes)[number];
/**
 * Every frame shape the adapter can actually drive (M06-1f §7).
 *
 * Widened from the two the contract used to allow. Flow's image composer offers five aspect radios
 * and its video composer offers two, so a single closed pair was wrong in both directions at once:
 * it denied image three ratios the provider supports and it let the Studio offer a ratio the
 * contract itself would reject.
 *
 * This list is the **ceiling** — what any adapter in this build knows how to select. It is not the
 * menu. Which of these a given request may use is a property of the chosen provider's capability
 * for the chosen media type, declared per capability in `aspectRatios` and read from there by every
 * surface. Where a capability declares none, the answer is "unknown", and unknown is not supported
 * (spec §9.1).
 */
export const generationAspectRatios = ['16:9', '9:16', '4:3', '1:1', '3:4'] as const;
export type GenerationAspectRatio = (typeof generationAspectRatios)[number];
export const generationResolutions = ['360p', '720p'] as const;
export type GenerationResolution = (typeof generationResolutions)[number];
export const generationDurations = [
  '3s',
  '4s',
  '5s',
  '6s',
  '7s',
  '8s',
  '9s',
  '10s',
  '11s',
  '12s',
  '13s',
  '14s',
  '15s',
] as const;
export type GenerationDuration = (typeof generationDurations)[number];
export const generationBatchCounts = [1, 2, 3, 4] as const;
export type GenerationBatchCount = (typeof generationBatchCounts)[number];
export const generationOutputDeliveries = ['provider_original', 'provider_upscaled_1080p'] as const;
export type GenerationOutputDelivery = (typeof generationOutputDeliveries)[number];

/* ------------------------------------------------------------------------------------------------
 * How durable a provider-side reference identity is (D-112).
 * ---------------------------------------------------------------------------------------------- */

/**
 * The three tiers a reference identity can occupy, strongest first.
 *
 * `echoo_managed_asset` is the only identity a human authorisation may bind to. It is an Echoo
 * `asset_id` and its SHA-256 content hash: Echoo owns both, they are content-derived, and they
 * cannot change under an approval that already names them.
 *
 * `stable_provider_id` is a provider-owned identity that is genuinely durable — observed as
 * `flow-content.google/image/<uuid>`, where the UUID survives re-signing. It is an *optional
 * additional* binding and never a primary one, because only some provider objects are served that
 * way.
 *
 * `session_locator` is an ephemeral way to *find* a provider object during one browsing session and
 * nothing more. MACHINE-OBSERVED, 2026-09-03/04: Flow's `lh3.googleusercontent.com/asb/<opaque>`
 * thumbnails rotate — 23 identities one day, 23 the next, 6 in common. An approval bound to one
 * becomes unsatisfiable within hours, which is exactly how a person-approved batch cell was lost.
 * It is never an approval identity and never a durable reference identity.
 */
export const providerReferenceDurabilities = [
  'echoo_managed_asset',
  'stable_provider_id',
  'session_locator',
  'unknown',
] as const;
export type ProviderReferenceDurability = (typeof providerReferenceDurabilities)[number];

/** The exact UUID shape both Flow project ids and stable content ids were observed to use. */
const PROVIDER_CONTENT_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/**
 * How durable a provider media identity derived from this canonical URL is.
 *
 * Pointed the fail-closed way round: a URL this function does not recognise is `unknown`, not
 * `stable_provider_id`. Only a shape that has been observed to survive re-signing earns the durable
 * answer, and everything else is refused by the caller.
 */
export function providerAssetIdentityDurability(
  canonicalMediaUrl: string | null | undefined,
): Exclude<ProviderReferenceDurability, 'echoo_managed_asset'> {
  if (!canonicalMediaUrl) return 'unknown';
  let parsed: URL;
  try {
    parsed = new URL(canonicalMediaUrl);
  } catch {
    return 'unknown';
  }
  const segments = parsed.pathname.split('/').filter((segment) => segment.length > 0);
  if (segments.includes('asb')) return 'session_locator';
  if (
    parsed.hostname === 'flow-content.google' &&
    segments[0] === 'image' &&
    segments[1] !== undefined &&
    PROVIDER_CONTENT_UUID.test(segments[1])
  ) {
    return 'stable_provider_id';
  }
  return 'unknown';
}

/** The exact source a person selected, never a boolean saying merely that some reference existed. */
export type GenerationReferenceIntent =
  | {
      kind: 'local_managed_asset';
      referenceId: string;
      referenceRevision: number;
      sha256: string;
      mediaType: 'image' | 'video';
      role: 'reference';
    }
  | {
      kind: 'provider_asset';
      providerAssetId: string;
      mediaType: 'image' | 'video';
      role: 'reference';
    }
  | {
      /** A generated/imported managed asset, such as a scene's storyboard frame. */
      kind: 'managed_asset';
      assetId: string;
      sha256: string;
      mediaType: 'image' | 'video';
      role: 'reference';
    };

/**
 * What every generation states regardless of what it produces.
 *
 * Split out so the two media shapes below share one definition of the fields they genuinely have in
 * common, and so adding a field to both is one edit rather than two that drift.
 */
type GenerationSettingsCommon = {
  model: string;
  aspectRatio: GenerationAspectRatio;
  batchCount: GenerationBatchCount;
};

/**
 * A request for one media generation, discriminated by what it produces (M06-1c §1c).
 *
 * The union is the point. An image has **no** duration and **no** resolution — Flow's Image
 * composer exposes neither control, and M04 recorded its settings chip as model, aspect and batch
 * with nothing else in it. The earlier shape demanded all six fields from every caller, so an image
 * request had to invent values for two of them. What it invented was a placeholder string that was
 * not a member of either enum, and it reached the composer readback, the confirmation panel and the
 * person about to spend money.
 *
 * Modelling it here rather than validating it later means an image intent carrying a duration does
 * not compile, and the same discriminated union in `generationSettingsSchema` refuses one that
 * arrives over the transport. Neither is a cast, and neither can be silenced by one.
 */
export type GenerationSettings =
  | (GenerationSettingsCommon & { mediaType: 'image' })
  | (GenerationSettingsCommon & {
      mediaType: 'video';
      resolution: GenerationResolution;
      duration: GenerationDuration;
      /** Absent on old immutable intents: the existing Ingredients route. */
      videoMode?: 'Frames' | 'Ingredients' | undefined;
    });

/** The video-only settings of a request, or `null` when the request is for an image. */
export function videoGenerationSettings(settings: GenerationSettings): {
  resolution: GenerationResolution;
  duration: GenerationDuration;
  videoMode?: 'Frames' | 'Ingredients' | undefined;
} | null {
  return settings.mediaType === 'video'
    ? {
        resolution: settings.resolution,
        duration: settings.duration,
        ...(settings.videoMode === undefined ? {} : { videoMode: settings.videoMode }),
      }
    : null;
}

/** Immutable content attached to one durable user generation job. */
export type GenerationIntent = {
  prompt: string;
  settings: GenerationSettings;
  references: GenerationReferenceIntent[];
  outputDelivery: GenerationOutputDelivery;
  /** Explicit per-job ceiling. Zero is the safe default at every caller boundary. */
  authorizedCreditBudget: number;
};

/** Stable serializer used before hashing the immutable job/approval intent. */
export function canonicalGenerationIntent(intent: GenerationIntent): string {
  return JSON.stringify({
    prompt: intent.prompt,
    // The video branch keeps the exact key order the digest has always used, so every approval and
    // job written before the media types were split still hashes to the value stored beside it. The
    // image branch emits neither key, because an image request no longer carries either value.
    settings:
      intent.settings.mediaType === 'video'
        ? {
            mediaType: intent.settings.mediaType,
            model: intent.settings.model,
            aspectRatio: intent.settings.aspectRatio,
            resolution: intent.settings.resolution,
            duration: intent.settings.duration,
            batchCount: intent.settings.batchCount,
            ...(intent.settings.videoMode === undefined
              ? {}
              : { videoMode: intent.settings.videoMode }),
          }
        : {
            mediaType: intent.settings.mediaType,
            model: intent.settings.model,
            aspectRatio: intent.settings.aspectRatio,
            batchCount: intent.settings.batchCount,
          },
    references: intent.references.map((reference) =>
      reference.kind === 'local_managed_asset'
        ? {
            kind: reference.kind,
            referenceId: reference.referenceId,
            referenceRevision: reference.referenceRevision,
            sha256: reference.sha256,
            mediaType: reference.mediaType,
            role: reference.role,
          }
        : reference.kind === 'provider_asset'
          ? {
              kind: reference.kind,
              providerAssetId: reference.providerAssetId,
              mediaType: reference.mediaType,
              role: reference.role,
            }
          : {
              kind: reference.kind,
              assetId: reference.assetId,
              sha256: reference.sha256,
              mediaType: reference.mediaType,
              role: reference.role,
            },
    ),
    outputDelivery: intent.outputDelivery,
    authorizedCreditBudget: intent.authorizedCreditBudget,
  });
}

export type GenerationIntentView = GenerationIntent & {
  contractVersion: 1;
  jobId: string;
  intentDigest: string;
  createdAt: string;
};

/**
 * The exact provider project one Studio project authorized for a live job.
 *
 * This is execution provenance, not a provider default. It is snapshotted from the durable Studio
 * project link in the same transaction as the job and is re-checked by the browser adapter before
 * it touches the composer.
 */
export type LiveProviderProjectBinding = {
  projectId: string;
  providerId: string;
  providerProjectId: string;
  providerProjectUrl: string;
  providerLinkRevision: number;
};

export type AppliedGenerationReference = GenerationReferenceIntent & {
  providerAttachmentId: string;
};

export type ProviderAssetInventoryView = {
  contractVersion: 1;
  provider: typeof LIVE_PROVIDER;
  providerAssetId: string;
  mediaKind: 'image' | 'video' | 'unknown';
  stableLabel: string | null;
  canonicalMediaUrl: string | null;
  observedAt: string;
};

export type ProviderExecutionView = {
  contractVersion: 1;
  id: string;
  jobId: string;
  idempotencyKey: string;
  requestedSettings: GenerationSettings;
  appliedSettings: GenerationSettings;
  appliedReferences: AppliedGenerationReference[];
  authorizedCreditBudget: number;
  quotedCredits: number;
  reservedCredits: number;
  /** Null unless the provider exposes a reliable post-action charge value. */
  actualChargedCredits: number | null;
  state: 'prepared' | 'submitted' | 'completed' | 'rejected' | 'uncertain';
  createdAt: string;
  updatedAt: string;
};

export type ProviderResultView = {
  contractVersion: 1;
  id: string;
  jobId: string;
  providerExecutionId: string;
  providerResultId: string;
  outputIndex: number;
  canonicalMediaUrl: string | null;
  assetId: string | null;
  variant: 'original' | 'upscaled_1080p';
  sourceProviderResultId: string | null;
  createdAt: string;
  updatedAt: string;
};

/** Future explicit derived action identity; M05 records the model but never starts one implicitly. */
export type MediaOperationView = {
  contractVersion: 1;
  id: string;
  sourceGenerationJobId: string;
  sourceProviderResultId: string;
  sourceAssetId: string;
  operation: 'upscale_1080p';
  requestedVariant: 'upscaled_1080p';
  authorizedCreditBudget: number;
  providerExecutionId: string | null;
  quotedCredits: number | null;
  reservedCredits: number | null;
  actualChargedCredits: number | null;
  resultAssetId: string | null;
  state: 'prepared' | 'submitted' | 'completed' | 'rejected' | 'uncertain';
  createdAt: string;
  updatedAt: string;
};

/**
 * Where a managed asset's bytes came from.
 *
 * Derived from the producing job's execution class, never chosen by a caller. It matters because
 * the durable record must not say a real video was synthesized: `synthetic_fake` was the only
 * possible answer until M04A, and hardcoding it past that point would make every live result claim
 * a provenance it does not have.
 */
export const assetOrigins = ['synthetic_fake', 'live_provider'] as const;
export type AssetOrigin = (typeof assetOrigins)[number];

export function assetOriginFor(executionClass: unknown): AssetOrigin {
  return isLiveExecutionClass(executionClass) ? 'live_provider' : 'synthetic_fake';
}

/**
 * The provenance one job is created with, supplied by the application layer and written once.
 *
 * `liveAuthorization` is required exactly when `executionClass` is live and refused otherwise, and
 * the durable write enforces that rather than trusting the caller. It is what makes "a live job
 * always has an approval bound to it" a property of the schema instead of a property of whichever
 * code path happened to create the job.
 */
export type JobProvenance = {
  origin: JobOrigin;
  executionClass: ExecutionClass;
  liveAuthorization?: LiveAuthorizationBinding;
  /**
   * How the person who approved this job proved they were present (M06-1c §6).
   *
   * Written on the job's own row in the same transaction, so the audit question "who was present,
   * and when did they prove it" is answered by the job rather than by a join that a later schema
   * change could break. Copied at creation: flipping the presence switch afterwards never rewrites
   * what an existing job required.
   */
  presenceAuthorization?: {
    approvalRequestId: string;
    mode: PresenceAuthorizationMode;
    presenceRequired: boolean;
    sessionId: string | null;
  };
  generationIntent?: GenerationIntent & { intentDigest: string };
  providerProjectBinding?: LiveProviderProjectBinding;
  /**
   * The job this one retries, written once on the new job's own row (M06-1k §5 item 6).
   *
   * Lineage only. It binds nothing: the new job carries its own approval, its own presence proof and
   * its own reservation, created from this click under the unchanged immutable-job rules. Releasing
   * the predecessor's unspent authorization frees only that predecessor's unused spend authorization
   * — it never mutates the predecessor and never rebinds the new job to the predecessor's approval.
   */
  retryOfJobId?: string;
  studioGenerationTarget?:
    | {
        kind: 'storyboard' | 'content_result';
        projectId: string;
        contentId: string;
        sceneOrder: number;
        /** M06-2c1. The shot named by the target; absent = the primary or implicit shot. */
        shotId?: string | undefined;
        /** M06-2c1. The shot's content revision the request was built from (2a review L1). */
        expectedShotContentRevision?: number | undefined;
      }
    | { kind: 'character_look'; projectId: string; characterId: string }
    | { kind: 'library'; projectId: string };
};

/**
 * What a job gets when the caller is the control plane talking to its own application layer.
 *
 * `deterministic_fake` is the literal, not a default that could be overridden from outside: the
 * only way to obtain a live class is to go through the live application service, which is on a
 * different interface behind a different route. See D-087 for why that is stronger than a flag.
 */
export const DEFAULT_JOB_PROVENANCE: JobProvenance = {
  origin: 'control_plane',
  executionClass: DETERMINISTIC_FAKE,
};

/** A live job was created without an authorization, or a fake job was created with one. */
export const LIVE_PROVENANCE_INCONSISTENT = 'LIVE_PROVENANCE_INCONSISTENT';

/* ------------------------------------------------------------------------------------------------
 * The route, and why it is a third one.
 * ---------------------------------------------------------------------------------------------- */

/**
 * Where the live execution surface is served. Deliberately neither the ordinary API prefix nor the
 * human-decision one.
 *
 * D-062 split the human-decision surface off so that "an orchestrator may prepare a consequential
 * action and may never confirm one" became a property of the transport instead of a convention
 * about which tools were registered. This is the same move for the same reason, applied to the one
 * remaining thing an orchestrator must never do: **start** a consequential action.
 *
 * It is a third route rather than more operations on the decision route because the two are not the
 * same act. Deciding is a person answering a question about something already prepared; starting is
 * a client acting on the answer. Keeping them apart means a future change to who may decide cannot
 * silently change who may spend.
 */
export const LIVE_ROUTE_PREFIX = '/__echoo/live/v1/';

/**
 * The live operations. Like {@link decisionOperations}, **every** one of them is gated — the exact
 * Origin, the CSRF header, and the browser session, reads included, with the bearer principal
 * refused before the body is read.
 *
 * There is deliberately no read/write split. A second hand-written set is exactly the divergence
 * hazard the loopback mutation-parity test exists to catch, and "all of them" cannot drift.
 */
export const liveOperations = [
  'liveSliceStatus',
  'liveJobsEnqueue',
  'liveJobAuthorization',
  'liveAuthorizationRelease',
  'liveResultRecover',
] as const;
export type LiveOperation = (typeof liveOperations)[number];

/** Refused when a request reaches the live route without the browser principal. */
export const LIVE_PRINCIPAL_REJECTED = 'LIVE_PRINCIPAL_REJECTED';
