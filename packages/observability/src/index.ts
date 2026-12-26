import { randomUUID } from 'node:crypto';

const forbiddenKey = /secret|token|password|cookie|session|credential|authorization|path/iu;
export const MAX_SAFE_PAYLOAD_BYTES = 8 * 1024;
const MAX_SAFE_STRING_LENGTH = 512;
const MAX_SAFE_ARRAY_LENGTH = 25;

/** The one deny-key rule shared by persisted observability payloads and diagnostic files. */
export function isForbiddenPayloadKey(key: string): boolean {
  return forbiddenKey.test(key);
}

type PayloadKind = 'audit' | 'event';
type FieldKind = 'boolean' | 'estimate' | 'number' | 'safeError' | 'string' | 'stringArray';

const eventFields: Readonly<Record<string, Readonly<Record<string, FieldKind>>>> = {
  job_queued: { estimate: 'estimate' },
  job_started: { leaseOwner: 'string', leaseEpoch: 'number' },
  job_progress: {},
  job_cancelled: { error: 'safeError' },
  cancellation_requested: {},
  job_succeeded: {},
  job_result_recovered: { providerExecutionId: 'string', resultCount: 'number' },
  job_failed: { error: 'safeError' },
  job_cancelled_terminal: { error: 'safeError' },
  job_uncertain: { error: 'safeError', reason: 'string', runId: 'string' },
  job_reconciling: {},
  job_manual_review: { error: 'safeError' },
  attempt_failed: {
    error: 'safeError',
    attemptNumber: 'number',
    runId: 'string',
  },
  retry_attempts_exhausted: { error: 'safeError', maximumTotalAttempts: 'number' },
  job_requeued: {
    retryRunId: 'string',
    retryOfRunId: 'string',
    attemptNumber: 'number',
  },
  worker_lease_expired: { attemptNumber: 'number', runId: 'string' },
  recovery_attempt_created: {
    reason: 'string',
    retryRunId: 'string',
    retryOfRunId: 'string',
    attemptNumber: 'number',
  },
  recovery_attempts_exhausted: {
    error: 'safeError',
    lastRunId: 'string',
    maximumTotalAttempts: 'number',
  },
  // M03B durable deadlines. These carry identity and counts only, exactly as the lease-recovery
  // events beside them do. A deadline event says an attempt ran out of time and which attempt it
  // was; it never carries what the attempt was doing.
  attempt_deadline_exceeded: { attemptNumber: 'number', runId: 'string' },
  deadline_attempt_created: {
    reason: 'string',
    retryRunId: 'string',
    retryOfRunId: 'string',
    attemptNumber: 'number',
  },
  deadline_attempts_exhausted: {
    error: 'safeError',
    lastRunId: 'string',
    maximumTotalAttempts: 'number',
  },
  // M03C request ledger. Identity and state only. The idempotency key is derived from the job id
  // and the workflow node id, both of which are already opaque identifiers that appear in these
  // payloads, so it carries no content the allowlist would otherwise keep out.
  external_request_recorded: { idempotencyKey: 'string', attemptNumber: 'number' },
  external_request_replayed: { idempotencyKey: 'string', attemptNumber: 'number' },
  external_request_settled: { idempotencyKey: 'string', requestState: 'string' },
  // M03F. A person closed an `uncertain` row. Identity and the resulting machine state only: what
  // they observed is a verdict, and the note they wrote lives in the append-only reconciliation
  // row where a person can read it, never in an event payload.
  request_reconciled: { idempotencyKey: 'string', requestState: 'string' },
  // M03D browser diagnostics. Three fields, all machine values: what kind of failure it was, which
  // interaction target the adapter owns went missing, and the machine error code the surface
  // exposed. There is deliberately no field for page text, a screenshot reference, a URL, or a
  // browser/tab/process id — the first is session content, the last are resource bindings rather
  // than identity (SYSTEM_ARCHITECTURE §23.2).
  browser_operation_failed: { failureKind: 'string', elementKey: 'string', errorCode: 'string' },
  // M06-1f §6. Which reference of how many, and the closed-vocabulary name of the sub-step. There is
  // deliberately no field for a file name, a provider option's text, or a size: this event exists so
  // a person can see that the run is still moving and where, not what it is moving.
  generation_step: {
    step: 'string',
    stepDeadlineMilliseconds: 'number',
    reconciliationReads: 'number',
    reconciliationAbsorbed: 'number',
    reconciliationReason: 'string',
    finalBaselineAt: 'string',
    createAttemptAt: 'string',
    toctouGapMilliseconds: 'number',
  },
  reference_attach_progress: {
    referenceOrdinal: 'number',
    referenceCount: 'number',
    step: 'string',
    providerResultId: 'string',
    // M06-1g §3. How long this sub-step may wait, so the Studio shows elapsed against the bound the
    // run is enforcing rather than one restated in the browser. A duration, never a wall clock.
    stepDeadlineMilliseconds: 'number',
  },
  // M05 batch candidates. Counts and one execution identity. There is deliberately no field for a
  // disposition list, a provider message, or the provider's failure copy: the durable
  // `provider_candidates` rows hold what happened to each slot, and an event says only that they
  // were written and how they came out in aggregate.
  provider_candidates_recorded: {
    providerExecutionId: 'string',
    candidateCount: 'number',
    usableCount: 'number',
    failedCount: 'number',
  },
  // M05 acquisition correction (D-107 discipline). Which asset stopped being a usable output and
  // under which closed-vocabulary reason. The frame numbers behind the decision live in the
  // append-only correction row, not here.
  acquisition_invalidated: { assetId: 'string', reason: 'string' },
  // CONCURRENCY-01A (D-191). The advisory aggregate ceiling was exceeded when this job was
  // admitted, and the job ran anyway. Credit counts and opaque job ids only.
  live_exposure_ceiling_exceeded: {
    held: 'number',
    requested: 'number',
    ceiling: 'number',
    contributingJobIds: 'stringArray',
    needsReviewJobIds: 'stringArray',
  },
  // Other jobs whose exposure facts were inconsistent at this admission: counted as held at their
  // approved budget, never a refusal. Job ids and fixed reason codes, index-aligned.
  live_exposure_needs_review: {
    needsReviewJobIds: 'stringArray',
    needsReviewReasons: 'stringArray',
  },
};

const auditFields: Readonly<Record<string, Readonly<Record<string, FieldKind>>>> = {
  studio_content_results: {
    contentId: 'string',
    requestedAt: 'string',
    completedAt: 'string',
    resultCount: 'number',
    resultIds: 'stringArray',
    jobIds: 'stringArray',
  },
  studio_ui_result_refresh: {
    projectId: 'string',
    contentId: 'string',
    phase: 'string',
    jobId: 'string',
    sceneOrder: 'number',
    resultCount: 'number',
    resultIds: 'stringArray',
    jobIds: 'stringArray',
  },
  studio_generation_draft_saved: { sceneOrder: 'number', revision: 'number' },
  system_status: {},
  projects_list: {},
  projects_get: {},
  jobs_get_status: {},
  jobs_list: {},
  job_events: {},
  runs_get_status: {},
  runs_list: {},
  assets_list: {},
  assets_get: {},
  projects_create: { nameLength: 'number' },
  // Channel profile audits carry identity and revision only. Field contents never appear here:
  // profiles are user free text, and an audit row is not a place to persist it.
  koc_profiles_list: {},
  koc_profiles_get: {},
  koc_profiles_create: { revision: 'number' },
  koc_profiles_update: { revision: 'number' },
  // Script audits carry identity, revision, and counts only. `brief` and scene `description` are
  // user free text and never appear here.
  koc_scripts_list: {},
  koc_scripts_get: {},
  koc_scripts_build_workflow: {},
  studio_editor_create: { revision: 'number' },
  studio_editor_probe_add: { status: 'string' },
  studio_editor_command: { revision: 'number' },
  studio_editor_root: { revision: 'number' },
  koc_scripts_create: { revision: 'number' },
  koc_scripts_update: { revision: 'number' },
  koc_scripts_enqueue: {
    profileRevision: 'number',
    sceneCount: 'number',
    referenceCount: 'number',
    preflightReportId: 'string',
  },
  // Preflight audits carry identity, revisions, counts, and the verdict only. The capability list,
  // the blocking reasons, and the estimate breakdown are deliberately absent: an audit row records
  // that a decision happened and how it came out, not the decision's contents.
  preflight_run: {
    scriptRevision: 'number',
    profileRevision: 'number',
    capabilityCount: 'number',
    blockingReasonCount: 'number',
    estimatedCredits: 'number',
    verdict: 'string',
  },
  // A reused report is still a preflight invocation; recording it separately keeps "a report was
  // written" and "an existing one still applied" distinguishable in the audit trail.
  preflight_reused: { scriptRevision: 'number', profileRevision: 'number', verdict: 'string' },
  preflight_latest: {},
  preflight_list: {},
  // Approval audits carry identity, revision, and state only. `decision_note` is user free text
  // and is deliberately absent: the note lives in the durable ledger the user can read, not in an
  // audit row, and no audit key may name a filesystem location.
  approvals_prepare: { revision: 'number', state: 'string' },
  // M06-1c §6 adds two machine values to the decision audit: which of the three authorisation
  // modes proved a person was present, and whether presence was required when the decision was
  // made. Neither is content; together they are the audit answer to "who was present, and when did
  // they prove it", and recording the mode **at decision time** is what stops a later flip of the
  // switch rewriting the history of an old decision.
  approvals_decide: {
    revision: 'number',
    state: 'string',
    // Named `presenceMode` rather than after the concept it records: every audit key containing the
    // substring "authorization" is stripped by the rule above, silently, and a test asserting on a
    // stripped key passes vacuously.
    presenceMode: 'string',
    presenceRequired: 'boolean',
  },
  approvals_list: {},
  approvals_get: {},
  // M03F human presence. A challenge audit says a proof was minted, for which kind of decision and
  // for which revision of its subject. It deliberately carries no digest, no nonce, and above all
  // no code: the code exists on the issuance channel and in the person's hands, and an audit row is
  // the last place it should be recoverable from.
  presence_challenge_issued: { purpose: 'string', subjectRevision: 'number' },
  // A refused proof is worth a durable row — this is the boundary that will stand between an agent
  // and the user's money — but only as identity and the refusal code. `verdict` is the stable code,
  // which is a machine value, not an explanation.
  presence_proof_rejected: { purpose: 'string', verdict: 'string' },
  // M06-1c §6. A session is a derived record: it says a person proved presence, for how long, and
  // that it later ended. No digest, no nonce, and above all no code — the same rule as the challenge
  // audit above, for the same reason.
  // M06-1f §3. Which scene, and nothing about the media itself.
  studio_scene_frame_chosen: { sceneOrder: 'number' },
  // M06-2a. Which scene, the revisions and the outcome, and how many active shots remain. Never a
  // shot's text: descriptions, dialogue and prompts are a person's own words.
  studio_shot_saved: {
    sceneOrder: 'number',
    revision: 'number',
    contentRevision: 'number',
    outcome: 'string',
    shotCount: 'number',
  },
  studio_shot_reordered: { sceneOrder: 'number', shotCount: 'number' },
  studio_shot_removed: { sceneOrder: 'number', outcome: 'string', shotCount: 'number' },
  studio_shot_restored: { sceneOrder: 'number', shotCount: 'number' },
  // M06-2b. Which scene and the script revision the save produced. Never the shot's text.
  studio_implicit_shot_saved: { sceneOrder: 'number', scriptRevision: 'number' },
  // M06-1f §5. Which scene and which requirement. Not the label, which is a person's own words
  // about a product or a location, and not the reference it resolved to.
  studio_scene_reference_requirement_resolved: { sceneOrder: 'number', requirementOrder: 'number' },
  // M06-1h §5. How many things still used the item when it left the library. Not what they were:
  // content titles and character names are a person's own words.
  studio_project_library_item_removed: { usageCount: 'number' },
  // PROJECT-LIBRARY-VIDEO-CARD-01 explicitly authorizes old/new labels for this event only.
  studio_library_item_renamed: { projectId: 'string', oldLabel: 'string', newLabel: 'string' },
  // M06-1i §7. The same count for a look taken off a character, and nothing about the character.
  studio_character_look_removed: { usageCount: 'number' },
  presence_state: {},
  presence_session_opened: { ttlSeconds: 'number' },
  presence_session_ended: {},
  // The switch. Its revision and the state it moved to, which is the whole fact; a lowered gate has
  // to be visible in the audit trail as well as on the screen.
  presence_policy_set: { revision: 'number', presenceRequired: 'boolean' },
  system_settings_set: { revision: 'number', changedFieldCount: 'number' },
  // M07 2a: whether a directory is set and whether it changed; never the path itself.
  system_settings_media_tooling_set: {
    revision: 'number',
    configured: 'boolean',
    changed: 'boolean',
  },
  // Reconciliation audits carry the resulting revision and the observed outcome only. The note is
  // user free text and never appears here, for the same reason `decision_note` does not.
  reconciliations_list: {},
  reconciliations_get: {},
  reconciliations_record: { revision: 'number', verdict: 'string' },
  koc_scripts_job_binding: {},
  koc_scripts_bindings: {},
  // Reference audits carry identity, revision, and size only. `label` and `notes` are user free
  // text and never appear here, and no key may contain the substring "path".
  koc_references_list: {},
  koc_references_get: {},
  koc_references_create: { revision: 'number', sizeBytes: 'number' },
  koc_references_update: { revision: 'number' },
  koc_references_delete: {},
  workflows_validate: { valid: 'boolean' },
  // KI-107. The client request identity is an opaque minted id and `deduplicated` is a machine
  // boolean; neither carries content. Recording the boolean is what makes "this enqueue created a
  // job" and "this enqueue recognized one that already existed" distinguishable in the audit trail
  // rather than looking identical from outside.
  fake_jobs_enqueue: { inputHash: 'string', clientRequestId: 'string', deduplicated: 'boolean' },
  fake_jobs_cancel: {},
  // D-107. A release is audited as identity plus the counts it was decided on. Counts are the whole
  // evidence, so recording them is not a leak — there is no content to leak. The durable
  // `live_authorization_releases` row carries the same evidence and is append-only, so this audit
  // row is corroboration rather than the only record.
  live_authorization_release: {
    approvalRequestId: 'string',
    presenceProofId: 'string',
    releaseEpoch: 'number',
    providerExecutionCount: 'number',
    providerResultCount: 'number',
    managedAssetCount: 'number',
    persistedQuoteCount: 'number',
    submitLifecycleCount: 'number',
    uncertainSignalCount: 'number',
  },
};

export function correlationId(): string {
  return `corr_${randomUUID().replaceAll('-', '')}`;
}

export function redact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([key]) => !forbiddenKey.test(key))
        .map(([key, item]) => [key, redact(item)]),
    );
  }
  return value;
}

function boundedString(value: unknown): string | undefined {
  return typeof value === 'string' ? value.slice(0, MAX_SAFE_STRING_LENGTH) : undefined;
}

function safeError(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const code = boundedString(record.code);
  const category = boundedString(record.category);
  const message = boundedString(record.message);
  if (!code || !category || !message || typeof record.retryable !== 'boolean') return undefined;
  return { code, category, message, retryable: record.retryable };
}

export function allowlistSafeError(value: unknown): {
  code: string;
  category: string;
  message: string;
  retryable: boolean;
} {
  return (
    (safeError(value) as
      { code: string; category: string; message: string; retryable: boolean } | undefined) ?? {
      code: 'SAFE_ERROR_INVALID',
      category: 'internal',
      message: 'An internal operation failed safely',
      retryable: false,
    }
  );
}

function estimate(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const result: Record<string, unknown> = {};
  for (const key of ['kind', 'unit', 'confidence', 'estimatedAt', 'source'] as const) {
    const item = boundedString(record[key]);
    if (item !== undefined) result[key] = item;
  }
  if (typeof record.amount === 'number' && Number.isFinite(record.amount)) {
    result.amount = record.amount;
  }
  if (record.maximum && typeof record.maximum === 'object' && !Array.isArray(record.maximum)) {
    const maximum = record.maximum as Record<string, unknown>;
    if (typeof maximum.amount === 'number' && Number.isFinite(maximum.amount)) {
      const unit = boundedString(maximum.unit);
      if (unit !== undefined) result.maximum = { amount: maximum.amount, unit };
    }
  }
  return result;
}

function countFields(value: unknown, depth = 0): number {
  if (depth > 4) return 1;
  if (Array.isArray(value)) {
    const items = value as unknown[];
    return items
      .slice(0, MAX_SAFE_ARRAY_LENGTH)
      .reduce<number>((sum, item) => sum + countFields(item, depth + 1), 0);
  }
  if (value && typeof value === 'object') {
    return Object.entries(value as Record<string, unknown>).reduce(
      (sum, [, item]) => sum + 1 + countFields(item, depth + 1),
      0,
    );
  }
  return 0;
}

function normalize(kind: FieldKind, value: unknown): unknown {
  switch (kind) {
    case 'boolean':
      return typeof value === 'boolean' ? value : undefined;
    case 'number':
      return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
    case 'string':
      return boundedString(value);
    case 'stringArray':
      return Array.isArray(value)
        ? value.slice(0, MAX_SAFE_ARRAY_LENGTH).flatMap((item) => {
            const normalized = boundedString(item);
            return normalized === undefined ? [] : [normalized];
          })
        : undefined;
    case 'safeError':
      return safeError(value);
    case 'estimate':
      return estimate(value);
  }
}

function sanitizePayload(
  payloadKind: PayloadKind,
  type: string,
  unsafePayload: Record<string, unknown>,
): Record<string, unknown> {
  try {
    const registry = payloadKind === 'event' ? eventFields : auditFields;
    const fields = registry[type];
    const suppliedCount =
      typeof unsafePayload.strippedFieldCount === 'number' &&
      Number.isSafeInteger(unsafePayload.strippedFieldCount) &&
      unsafePayload.strippedFieldCount >= 0
        ? Math.min(unsafePayload.strippedFieldCount, Number.MAX_SAFE_INTEGER)
        : 0;
    if (!fields) {
      const strippedFieldCount = suppliedCount + countFields(unsafePayload);
      return strippedFieldCount > 0 ? { strippedFieldCount } : {};
    }
    const result: Record<string, unknown> = {};
    let strippedFieldCount = suppliedCount;
    for (const [key, value] of Object.entries(unsafePayload)) {
      if (key === 'strippedFieldCount') continue;
      if (forbiddenKey.test(key) || !Object.hasOwn(fields, key)) {
        strippedFieldCount += 1 + countFields(value);
        continue;
      }
      const field = fields[key];
      if (field === undefined) {
        strippedFieldCount += 1 + countFields(value);
        continue;
      }
      const normalized = normalize(field, value);
      if (normalized === undefined) {
        strippedFieldCount += 1 + countFields(value);
      } else {
        result[key] = normalized;
        if (typeof value === 'string' && value.length > MAX_SAFE_STRING_LENGTH) {
          strippedFieldCount += 1;
        }
        if (field === 'safeError' || field === 'estimate') {
          const originalCount = countFields(value);
          const safeCount = countFields(normalized);
          strippedFieldCount += Math.max(0, originalCount - safeCount);
        }
      }
    }
    if (strippedFieldCount > 0) result.strippedFieldCount = strippedFieldCount;
    if (Buffer.byteLength(JSON.stringify(result), 'utf8') > MAX_SAFE_PAYLOAD_BYTES) {
      return { strippedFieldCount: strippedFieldCount + countFields(result) };
    }
    return result;
  } catch {
    return { strippedFieldCount: 1 };
  }
}

export function allowlistEventPayload(
  eventType: string,
  payload: Record<string, unknown>,
): Record<string, unknown> {
  return sanitizePayload('event', eventType, payload);
}

export function allowlistAuditPayload(
  operation: string,
  payload: Record<string, unknown>,
): Record<string, unknown> {
  return sanitizePayload('audit', operation, payload);
}
