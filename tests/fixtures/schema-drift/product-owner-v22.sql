-- A version-22 Echoo Studio schema in the exact shape the Product Owner's database was
-- measured to be on 2026-09-10, dumped object by object.
--
-- ## Why this file exists rather than a git revision
--
-- `git show <rev>:packages/persistence/migrations/015_generation_intent_and_results.sql` cannot
-- produce it. The edit that caused the drift happened **before** that file was first committed, so
-- no revision of the repository has ever held the text his database actually applied. The honest
-- source is therefore the measured shape of the database itself, which is what this is.
--
-- ## What differs from what today's migrations 001-022 produce
--
--   * `media_operations` lacks `requested_variant`, `provider_execution_id`, `quoted_credits`,
--     `reserved_credits`, `actual_charged_credits`, `state` and `updated_at`, and the three credit
--     CHECKs that go with them. This is the one that blocks: migration 016 creates a trigger whose
--     WHEN clause names `NEW.provider_execution_id`, and a WHEN clause is not validated until
--     SQLite re-parses the schema.
--   * `assets` carries an extra table-level `UNIQUE (action_attempt_id, sha256)`, which today's
--     migration 015 does not create and migration 018 replaces with a trigger.
--   * `artifact_links` spells its foreign key `REFERENCES "assets"(id)` with the name quoted,
--     because migration 015 renames `assets` and SQLite rewrites references during a rename.
--
-- Everything else matches exactly: every other table, every index, every trigger. The Studio's own
-- creative tables from migrations 019-022 are identical, which is why no project, character, content
-- item or script was ever at risk.
--
-- Regenerate with `tests/fixtures/schema-drift/build.ts` if the canonical migrations move.

CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL);
CREATE TABLE projects (
  id TEXT PRIMARY KEY,
  contract_version INTEGER NOT NULL,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE workflow_definitions (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  contract_version INTEGER NOT NULL,
  input_hash TEXT NOT NULL,
  snapshot_json TEXT NOT NULL,
  plan_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE jobs (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  workflow_id TEXT NOT NULL REFERENCES workflow_definitions(id),
  state TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 0,
  input_hash TEXT NOT NULL,
  input_snapshot_json TEXT NOT NULL,
  cost_estimate_json TEXT NOT NULL,
  fake_scenario TEXT NOT NULL,
  cancel_requested INTEGER NOT NULL DEFAULT 0,
  progress INTEGER NOT NULL DEFAULT 0,
  safe_error_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
, execution_class TEXT NOT NULL DEFAULT 'deterministic_fake', origin TEXT NOT NULL DEFAULT 'mcp_or_local');
CREATE TABLE runs (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES jobs(id),
  attempt_number INTEGER NOT NULL,
  retry_of_run_id TEXT REFERENCES runs(id),
  state TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT,
  UNIQUE(job_id, attempt_number)
);
CREATE TABLE node_runs (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs(id),
  node_id TEXT NOT NULL,
  state TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT
);
CREATE TABLE action_attempts (
  id TEXT PRIMARY KEY,
  node_run_id TEXT NOT NULL REFERENCES node_runs(id),
  attempt_number INTEGER NOT NULL,
  idempotency_key TEXT NOT NULL,
  state TEXT NOT NULL,
  side_effect_state TEXT NOT NULL DEFAULT 'not_started',
  safe_error_json TEXT,
  created_at TEXT NOT NULL,
  finished_at TEXT
, deadline_at TEXT, fence_state TEXT NOT NULL DEFAULT 'open', fenced_at TEXT);
CREATE INDEX idx_action_idempotency ON action_attempts(idempotency_key);
CREATE TABLE job_events (
  job_id TEXT NOT NULL REFERENCES jobs(id),
  sequence INTEGER NOT NULL,
  event_type TEXT NOT NULL,
  state TEXT,
  progress INTEGER,
  correlation_id TEXT NOT NULL,
  safe_payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY(job_id, sequence)
);
CREATE TABLE worker_leases (
  job_id TEXT PRIMARY KEY REFERENCES jobs(id),
  owner TEXT NOT NULL,
  epoch INTEGER NOT NULL,
  acquired_at TEXT NOT NULL,
  heartbeat_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE TABLE checkpoints (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES jobs(id),
  run_id TEXT NOT NULL REFERENCES runs(id),
  node_run_id TEXT NOT NULL REFERENCES node_runs(id),
  action_attempt_id TEXT NOT NULL REFERENCES action_attempts(id),
  lease_epoch INTEGER,
  phase TEXT NOT NULL,
  data_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE audit_events (
  id TEXT PRIMARY KEY,
  correlation_id TEXT NOT NULL,
  actor TEXT NOT NULL,
  operation TEXT NOT NULL,
  subject_id TEXT,
  safe_payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_jobs_state ON jobs(state, created_at);
CREATE INDEX idx_events_job ON job_events(job_id, sequence);
CREATE TABLE koc_channel_profiles (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  contract_version INTEGER NOT NULL,
  profile_name TEXT NOT NULL,
  platform TEXT NOT NULL DEFAULT 'TikTok',
  language TEXT NOT NULL DEFAULT 'vi',
  aspect_ratio TEXT NOT NULL DEFAULT '9:16',
  speaking_voice TEXT NOT NULL DEFAULT '',
  target_audience TEXT NOT NULL DEFAULT '',
  channel_topics_json TEXT NOT NULL DEFAULT '[]',
  tone TEXT NOT NULL DEFAULT '',
  call_to_action TEXT NOT NULL DEFAULT '',
  brand_rules_json TEXT NOT NULL DEFAULT '[]',
  prohibited_claims_json TEXT NOT NULL DEFAULT '[]',
  revision INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (project_id, profile_name)
);
CREATE INDEX koc_channel_profiles_project_created
  ON koc_channel_profiles (project_id, created_at DESC, id DESC);
CREATE TABLE "koc_scripts" (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  profile_id TEXT NOT NULL REFERENCES koc_channel_profiles(id),
  contract_version INTEGER NOT NULL,
  title TEXT NOT NULL,
  brief TEXT NOT NULL DEFAULT '',
  scenes_json TEXT NOT NULL DEFAULT '[]',
  revision INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL, reference_ids_json TEXT NOT NULL DEFAULT '[]', burn_subtitles INTEGER NOT NULL DEFAULT 0,
  UNIQUE (project_id, title)
);
CREATE INDEX koc_scripts_project_created
  ON koc_scripts (project_id, created_at DESC, id DESC);
CREATE TABLE job_script_bindings (
  job_id TEXT PRIMARY KEY REFERENCES jobs(id),
  script_id TEXT NOT NULL REFERENCES koc_scripts(id),
  workflow_json TEXT NOT NULL,
  profile_revision INTEGER NOT NULL,
  created_at TEXT NOT NULL
, preflight_report_id TEXT REFERENCES preflight_reports(id));
CREATE INDEX job_script_bindings_script
  ON job_script_bindings (script_id, created_at DESC, job_id DESC);
CREATE TABLE koc_references (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  profile_id TEXT NOT NULL REFERENCES koc_channel_profiles(id),
  contract_version INTEGER NOT NULL,
  label TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'product',
  asset_sha256 TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  orchestrator_visibility TEXT NOT NULL DEFAULT 'private',
  notes TEXT NOT NULL DEFAULT '',
  revision INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL, archived INTEGER NOT NULL DEFAULT 0,
  UNIQUE (profile_id, label)
);
CREATE INDEX koc_references_profile_created
  ON koc_references (profile_id, created_at DESC, id DESC);
CREATE TABLE job_binding_references (
  job_id TEXT NOT NULL REFERENCES job_script_bindings(job_id),
  reference_id TEXT NOT NULL REFERENCES koc_references(id),
  position INTEGER NOT NULL,
  PRIMARY KEY (job_id, reference_id)
);
CREATE TABLE preflight_reports (
  id TEXT PRIMARY KEY,
  script_id TEXT NOT NULL REFERENCES koc_scripts(id),
  contract_version INTEGER NOT NULL,
  sequence INTEGER NOT NULL,
  script_revision INTEGER NOT NULL,
  profile_revision INTEGER NOT NULL,
  reference_fingerprint TEXT NOT NULL,
  verdict TEXT NOT NULL,
  required_capabilities_json TEXT NOT NULL DEFAULT '[]',
  estimated_credits INTEGER NOT NULL DEFAULT 0,
  estimate_breakdown_json TEXT NOT NULL DEFAULT '{}',
  blocking_reasons_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL, capability_registry_version INTEGER NOT NULL DEFAULT 1,
  UNIQUE (script_id, sequence)
);
CREATE INDEX preflight_reports_script_sequence
  ON preflight_reports (script_id, sequence DESC);
CREATE TABLE approval_requests (
  id TEXT PRIMARY KEY,
  job_id TEXT REFERENCES jobs(id),
  script_id TEXT NOT NULL REFERENCES koc_scripts(id),
  contract_version INTEGER NOT NULL,
  kind TEXT NOT NULL,
  summary_json TEXT NOT NULL DEFAULT '{}',
  state TEXT NOT NULL DEFAULT 'pending',
  requested_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  decided_at TEXT,
  decided_by TEXT,
  decision_note TEXT NOT NULL DEFAULT '',
  revision INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX approval_requests_state_requested
  ON approval_requests (state, requested_at DESC, id DESC);
CREATE TABLE approval_decisions (
  request_id TEXT NOT NULL REFERENCES approval_requests(id),
  sequence INTEGER NOT NULL,
  from_state TEXT NOT NULL,
  to_state TEXT NOT NULL,
  decided_by TEXT NOT NULL,
  decision_note TEXT NOT NULL DEFAULT '',
  decided_at TEXT NOT NULL,
  PRIMARY KEY (request_id, sequence)
);
CREATE TRIGGER approval_decisions_no_update
BEFORE UPDATE ON approval_decisions
BEGIN
  SELECT RAISE(ABORT, 'APPROVAL_DECISIONS_APPEND_ONLY');
END;
CREATE TRIGGER approval_decisions_no_delete
BEFORE DELETE ON approval_decisions
BEGIN
  SELECT RAISE(ABORT, 'APPROVAL_DECISIONS_APPEND_ONLY');
END;
CREATE INDEX idx_action_attempt_deadline
  ON action_attempts(deadline_at)
  WHERE deadline_at IS NOT NULL;
CREATE TABLE request_ledger (
  -- The logical external request. Derived deterministically from the job and the request scope,
  -- never from `attempt_number` and never randomly, so every attempt at the same work produces the
  -- same key. See `deriveIdempotencyKey` in `packages/contracts/src/idempotency.ts`.
  idempotency_key TEXT PRIMARY KEY,

  job_id TEXT NOT NULL REFERENCES jobs(id),

  -- Which external request within the job this is. Today one per node, so this is the workflow node
  -- id; it exists as its own column because a later milestone will make more than one external call
  -- per job, and at that point the key must stay stable per call rather than per job.
  scope TEXT NOT NULL,

  -- The content hash of the immutable compiled payload sent for this request.
  --
  -- Deliberately **separate from the key**, not folded into it. If the digest were part of the key,
  -- a changed payload would simply produce a different key and quietly become a second request —
  -- exactly the silent duplicate this table exists to prevent — and the "same key, different
  -- payload" invariant would be unrepresentable rather than enforced.
  request_digest TEXT NOT NULL,

  -- `in_flight` | `succeeded` | `failed` | `uncertain`. Every one is a state the row genuinely
  -- occupies, the same shape as `action_attempts.side_effect_state`, not a "not yet" placeholder.
  state TEXT NOT NULL DEFAULT 'in_flight',

  -- The recorded outcome, or NULL while there is not one yet. Honest absence rather than a
  -- sentinel: an in-flight request has no result, and `''` would be claiming it produced an empty
  -- one. A replay returns this rather than re-executing.
  result_ref TEXT,

  -- Which attempt currently owns this request. It moves when a safe recovery hands the request to a
  -- replacement attempt, so it records who is responsible now, not who was first.
  action_attempt_id TEXT NOT NULL REFERENCES action_attempts(id),

  revision INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
, reconciliation_id TEXT REFERENCES ledger_reconciliations(id));
CREATE UNIQUE INDEX idx_request_ledger_scope ON request_ledger(job_id, scope);
CREATE INDEX idx_request_ledger_job ON request_ledger(job_id);
CREATE TABLE locator_registry (
  id TEXT PRIMARY KEY,

  -- Which surface of which provider. `provider` is the adapter's own name for the service, not a
  -- hostname or a URL: those are resource bindings that change with deployment and would make the
  -- registry describe a location instead of a thing (§23.2).
  provider TEXT NOT NULL,
  surface TEXT NOT NULL,

  -- The adapter's stable name for the interaction target, such as `compose.submit`. It is what the
  -- code asks for, so it never changes when the page does — which is the point of having it.
  target_key TEXT NOT NULL,

  -- Which rung of the ladder this row supplies: `exact`, `semantic`, `fingerprint`, or
  -- `bounded_fallback`. One target has one row per rung per version.
  rung TEXT NOT NULL,

  -- The rung's payload: a selector for `exact`, a canonical JSON descriptor for the others.
  value TEXT NOT NULL,

  -- The deterministic fingerprint this row was captured with, from `buildPageFingerprint`.
  fingerprint TEXT NOT NULL,

  -- Versions are per target and monotonic. A new version is a *candidate* until it is promoted;
  -- creating one is deliberately unprivileged, because proposing is safe and only promoting is not.
  version INTEGER NOT NULL,

  -- Exactly one row per target may carry 1. Enforced by the partial unique index below rather than
  -- by the code that sets it: this is the invariant that stops a bad locator becoming the trusted
  -- one, so it is enforced where no future code path can forget it.
  is_last_known_good INTEGER NOT NULL DEFAULT 0,

  -- When the promotion happened, or NULL for a candidate that has never been promoted. Honest
  -- absence, as with `action_attempts.deadline_at`: a candidate has no promotion time, and zero or
  -- the empty string would be inventing one.
  promoted_at TEXT,

  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX idx_locator_registry_version
  ON locator_registry(provider, surface, target_key, rung, version);
CREATE UNIQUE INDEX idx_locator_registry_lkg
  ON locator_registry(provider, surface, target_key)
  WHERE is_last_known_good = 1;
CREATE INDEX idx_locator_registry_target
  ON locator_registry(provider, surface, target_key);
CREATE TABLE locator_regression_runs (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  surface TEXT NOT NULL,
  target_key TEXT NOT NULL,

  -- The exact candidate version this run exercised. Promotion looks for evidence bound to the
  -- version being promoted, so evidence for an earlier candidate cannot carry a later one.
  candidate_version INTEGER NOT NULL,

  -- Which fixture variant it ran against, so the evidence names the world it was gathered in.
  fixture_key TEXT NOT NULL,

  -- `positive` or `negative`. Both are required for promotion: a positive control alone is passed
  -- by a locator loose enough to match anything.
  control_kind TEXT NOT NULL,

  -- `selected_intended`, `rejected_wrong`, or `failed`. Derived by `judgeRegressionRun`.
  outcome TEXT NOT NULL,

  created_at TEXT NOT NULL
);
CREATE INDEX idx_locator_regression_candidate
  ON locator_regression_runs(provider, surface, target_key, candidate_version);
CREATE TABLE locator_resolution_events (
  id TEXT PRIMARY KEY,
  job_id TEXT REFERENCES jobs(id),
  provider TEXT NOT NULL,
  surface TEXT NOT NULL,
  target_key TEXT NOT NULL,

  -- The rung that produced the outcome: which one resolved, or which one was the last to be tried.
  rung TEXT NOT NULL,

  -- `fallback_used` when a rung below the first resolved, `resolution_stopped` when none did.
  event_kind TEXT NOT NULL,

  -- The refusal code when stopping, or the empty string when a rung resolved. Empty is a real
  -- value here — a successful resolution has no refusal reason — rather than a missing one.
  reason TEXT NOT NULL DEFAULT '',

  -- Best confidence reached, scaled to an integer per mille so the durable value is exact.
  confidence_per_mille INTEGER NOT NULL DEFAULT 0,

  locator_version INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_locator_resolution_target
  ON locator_resolution_events(provider, surface, target_key, created_at);
CREATE TABLE human_presence_proofs (
  id TEXT PRIMARY KEY,

  -- 'approval_decision' | 'ledger_reconciliation'. Evidence minted for one kind of decision can
  -- never be spent on the other, and that is checked against this column.
  purpose TEXT NOT NULL,

  -- What the proof is about: an approval request id, or a `request_ledger.idempotency_key`. It is
  -- not a foreign key because the two purposes point at two different tables, and a column that
  -- could reference either references neither.
  subject_id TEXT NOT NULL,

  -- The revision of that subject at the moment the proof was minted.
  subject_revision INTEGER NOT NULL,

  -- The exact decision the person was answering: 'approve' | 'reject' for an approval,
  -- 'effect_occurred' | 'effect_did_not_occur' for a reconciliation. Binding it means evidence
  -- produced to approve something cannot be turned around and used to reject it.
  decision TEXT NOT NULL,

  -- The digest of the consequential content as it stood when the proof was minted. Recomputed at
  -- the moment the proof is spent; a difference voids the proof. This is what makes an approval a
  -- decision about *this* content rather than about a row id.
  snapshot_digest TEXT NOT NULL,

  -- SHA-256 of the proof id and the out-of-band code. The code itself is never stored anywhere and
  -- never crosses the loopback transport: it exists in the issuance channel and in the person's
  -- hands, and nowhere else.
  code_hash TEXT NOT NULL,

  -- Single-use randomness, so two proofs for identical content are still distinct records.
  nonce TEXT NOT NULL,

  issued_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,

  -- The label of the channel the code was delivered over. A label, never a location: no column here
  -- may describe a filesystem path.
  channel TEXT NOT NULL,

  created_at TEXT NOT NULL
);
CREATE INDEX idx_human_presence_proofs_subject
  ON human_presence_proofs (purpose, subject_id, issued_at DESC);
CREATE TRIGGER human_presence_proofs_no_update
BEFORE UPDATE ON human_presence_proofs
BEGIN
  SELECT RAISE(ABORT, 'HUMAN_PRESENCE_PROOFS_APPEND_ONLY');
END;
CREATE TRIGGER human_presence_proofs_no_delete
BEFORE DELETE ON human_presence_proofs
BEGIN
  SELECT RAISE(ABORT, 'HUMAN_PRESENCE_PROOFS_APPEND_ONLY');
END;
CREATE TABLE human_presence_proof_consumptions (
  proof_id TEXT PRIMARY KEY REFERENCES human_presence_proofs(id),
  purpose TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  consumed_at TEXT NOT NULL
);
CREATE TRIGGER human_presence_proof_consumptions_no_update
BEFORE UPDATE ON human_presence_proof_consumptions
BEGIN
  SELECT RAISE(ABORT, 'HUMAN_PRESENCE_CONSUMPTIONS_APPEND_ONLY');
END;
CREATE TRIGGER human_presence_proof_consumptions_no_delete
BEFORE DELETE ON human_presence_proof_consumptions
BEGIN
  SELECT RAISE(ABORT, 'HUMAN_PRESENCE_CONSUMPTIONS_APPEND_ONLY');
END;
CREATE TABLE ledger_reconciliations (
  id TEXT PRIMARY KEY,
  idempotency_key TEXT NOT NULL REFERENCES request_ledger(idempotency_key),
  sequence INTEGER NOT NULL,
  from_state TEXT NOT NULL,

  -- 'effect_occurred' | 'effect_did_not_occur'. There is deliberately no value meaning "still
  -- unknown": a row nobody could settle stays `uncertain`, which is what recording nothing means.
  observed_outcome TEXT NOT NULL,

  resulting_state TEXT NOT NULL,
  reconciled_by TEXT NOT NULL,

  -- Explanatory text for a person to read later. It never enters a digest, an idempotency key, a
  -- replay decision, or any automated state transition, and it never reaches an audit row.
  note TEXT NOT NULL DEFAULT '',

  presence_proof_id TEXT NOT NULL REFERENCES human_presence_proofs(id),
  reconciled_at TEXT NOT NULL,
  UNIQUE (idempotency_key, sequence)
);
CREATE INDEX idx_ledger_reconciliations_key
  ON ledger_reconciliations (idempotency_key, sequence);
CREATE TRIGGER ledger_reconciliations_no_update
BEFORE UPDATE ON ledger_reconciliations
BEGIN
  SELECT RAISE(ABORT, 'LEDGER_RECONCILIATIONS_APPEND_ONLY');
END;
CREATE TRIGGER ledger_reconciliations_no_delete
BEFORE DELETE ON ledger_reconciliations
BEGIN
  SELECT RAISE(ABORT, 'LEDGER_RECONCILIATIONS_APPEND_ONLY');
END;
CREATE TABLE client_requests (
  -- Minted by the client, never derived from the payload. See `packages/contracts/src/client-request.ts`
  -- for why a payload hash is wrong in both directions: it would forbid a user from deliberately
  -- creating two identical jobs, and it would make "same identity, different payload" a state that
  -- cannot occur and therefore cannot be tested.
  client_request_id TEXT PRIMARY KEY,

  -- Which job-creation operation this identity named. Stored so one id reused across two different
  -- creation paths is a refusal rather than a silent replay of whichever arrived first.
  operation TEXT NOT NULL,

  -- What the client asked for, as identity and content hashes only: no field content ever lands
  -- here. Compared on every arrival of the same id. Deliberately **separate** from the id, exactly
  -- as `request_ledger.request_digest` is separate from `idempotency_key` — folding the digest into
  -- the identity would turn a changed payload into a quietly created second job, which is the
  -- silent duplicate this table exists to prevent.
  request_digest TEXT NOT NULL,

  -- The one job this intention produced. `NOT NULL` because a row is only written in the same
  -- transaction that creates the job: there is no state where an intention is recorded and its job
  -- is not, so there is no need for a sentinel meaning "not yet".
  job_id TEXT NOT NULL REFERENCES jobs(id),

  -- No `revision` and no `updated_at`. This is a record of something that happened, not a mutable
  -- entity: the triggers below make it append-only, so a revision column could only ever hold `1`,
  -- and an `updated_at` could only ever equal `created_at`. The same shape as
  -- `human_presence_proofs` and `approval_decisions`.
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX idx_client_requests_job ON client_requests(job_id);
CREATE TRIGGER client_requests_no_update
BEFORE UPDATE ON client_requests
BEGIN
  SELECT RAISE(ABORT, 'CLIENT_REQUESTS_APPEND_ONLY');
END;
CREATE TRIGGER client_requests_no_delete
BEFORE DELETE ON client_requests
BEGIN
  SELECT RAISE(ABORT, 'CLIENT_REQUESTS_APPEND_ONLY');
END;
CREATE TRIGGER jobs_execution_provenance_immutable
BEFORE UPDATE ON jobs
WHEN NEW.execution_class <> OLD.execution_class OR NEW.origin <> OLD.origin
BEGIN
  SELECT RAISE(ABORT, 'JOB_EXECUTION_PROVENANCE_IMMUTABLE');
END;
CREATE INDEX idx_jobs_execution_class ON jobs (execution_class, state, created_at);
CREATE TABLE live_job_authorizations (
  job_id TEXT PRIMARY KEY REFERENCES jobs(id),

  -- The content, as values a SQL predicate can compare inside the reservation transaction. Every
  -- one of these is a component of `approval_snapshot_digest`, so a change that would break the
  -- digest also breaks one of these. Two layers over one fact, checked at two different moments.
  script_id TEXT NOT NULL REFERENCES koc_scripts(id),
  script_revision INTEGER NOT NULL,
  profile_id TEXT NOT NULL REFERENCES koc_channel_profiles(id),
  profile_revision INTEGER NOT NULL,
  reference_fingerprint TEXT NOT NULL,
  scene_count INTEGER NOT NULL,
  burn_subtitles INTEGER NOT NULL,
  preflight_report_id TEXT NOT NULL REFERENCES preflight_reports(id),

  -- The approval, its revision at binding time, and the digest of what the person actually saw.
  approval_request_id TEXT NOT NULL REFERENCES approval_requests(id),
  approval_revision INTEGER NOT NULL,
  approval_snapshot_digest TEXT NOT NULL,

  -- The proof the person spent. Recorded here so the live job can point at the evidence of human
  -- presence rather than at the mere fact that a decision row exists.
  presence_proof_id TEXT NOT NULL REFERENCES human_presence_proofs(id),

  created_at TEXT NOT NULL
, authorization_epoch INTEGER NOT NULL DEFAULT 0);
CREATE TRIGGER live_job_authorizations_no_update
BEFORE UPDATE ON live_job_authorizations
BEGIN
  SELECT RAISE(ABORT, 'LIVE_JOB_AUTHORIZATIONS_APPEND_ONLY');
END;
CREATE TRIGGER live_job_authorizations_no_delete
BEFORE DELETE ON live_job_authorizations
BEGIN
  SELECT RAISE(ABORT, 'LIVE_JOB_AUTHORIZATIONS_APPEND_ONLY');
END;
CREATE TABLE live_generation_reservations (
  job_id TEXT PRIMARY KEY REFERENCES jobs(id),

  -- The logical external request this reservation paid for. Recorded so the reservation and the
  -- ledger row can be shown to describe the same call rather than two coincidental ones.
  idempotency_key TEXT NOT NULL,

  approval_request_id TEXT NOT NULL REFERENCES approval_requests(id),
  presence_proof_id TEXT NOT NULL REFERENCES human_presence_proofs(id),
  reserved_at TEXT NOT NULL
);
CREATE UNIQUE INDEX idx_live_generation_reservations_key
  ON live_generation_reservations (idempotency_key);
CREATE TRIGGER live_generation_reservations_no_update
BEFORE UPDATE ON live_generation_reservations
BEGIN
  SELECT RAISE(ABORT, 'LIVE_GENERATION_RESERVATIONS_APPEND_ONLY');
END;
CREATE TRIGGER live_generation_reservations_no_delete
BEFORE DELETE ON live_generation_reservations
BEGIN
  SELECT RAISE(ABORT, 'LIVE_GENERATION_RESERVATIONS_APPEND_ONLY');
END;
CREATE INDEX idx_koc_references_visible
  ON koc_references (project_id, archived, created_at DESC, id DESC);
CREATE TABLE "assets" (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  sha256 TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  origin TEXT NOT NULL,
  internal_relative_path TEXT NOT NULL,
  job_id TEXT NOT NULL REFERENCES jobs(id),
  run_id TEXT NOT NULL REFERENCES runs(id),
  node_run_id TEXT NOT NULL REFERENCES node_runs(id),
  action_attempt_id TEXT NOT NULL REFERENCES action_attempts(id),
  created_at TEXT NOT NULL,
  metadata_json TEXT NOT NULL,
  UNIQUE (action_attempt_id, sha256)
);
CREATE TABLE "artifact_links" (
  id TEXT PRIMARY KEY,
  asset_id TEXT NOT NULL REFERENCES assets(id),
  job_id TEXT NOT NULL REFERENCES jobs(id),
  run_id TEXT NOT NULL REFERENCES runs(id),
  node_run_id TEXT NOT NULL REFERENCES node_runs(id),
  action_attempt_id TEXT NOT NULL REFERENCES action_attempts(id),
  relation TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_assets_project ON assets(project_id, created_at);
CREATE TABLE generation_intents (
  job_id TEXT PRIMARY KEY REFERENCES jobs(id),
  contract_version INTEGER NOT NULL,
  intent_digest TEXT NOT NULL,
  prompt TEXT NOT NULL,
  media_type TEXT NOT NULL,
  model TEXT NOT NULL,
  aspect_ratio TEXT NOT NULL,
  resolution TEXT NOT NULL,
  duration TEXT NOT NULL,
  batch_count INTEGER NOT NULL,
  references_json TEXT NOT NULL,
  output_delivery TEXT NOT NULL,
  authorized_credit_budget INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  CHECK (authorized_credit_budget >= 0),
  CHECK (batch_count BETWEEN 1 AND 4)
);
CREATE TRIGGER generation_intents_no_update
BEFORE UPDATE ON generation_intents
BEGIN
  SELECT RAISE(ABORT, 'GENERATION_INTENT_IMMUTABLE');
END;
CREATE TRIGGER generation_intents_no_delete
BEFORE DELETE ON generation_intents
BEGIN
  SELECT RAISE(ABORT, 'GENERATION_INTENT_IMMUTABLE');
END;
CREATE TABLE provider_asset_inventory (
  provider TEXT NOT NULL,
  provider_asset_id TEXT NOT NULL,
  media_kind TEXT NOT NULL,
  stable_label TEXT,
  canonical_media_url TEXT,
  observed_at TEXT NOT NULL,
  PRIMARY KEY (provider, provider_asset_id)
);
CREATE TABLE provider_executions (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES jobs(id),
  idempotency_key TEXT NOT NULL,
  requested_settings_json TEXT NOT NULL,
  applied_settings_json TEXT NOT NULL,
  applied_references_json TEXT NOT NULL,
  authorized_credit_budget INTEGER NOT NULL,
  quoted_credits INTEGER NOT NULL,
  reserved_credits INTEGER NOT NULL,
  actual_charged_credits INTEGER,
  state TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (job_id, idempotency_key),
  CHECK (authorized_credit_budget >= 0),
  CHECK (quoted_credits >= 0),
  CHECK (reserved_credits >= 0),
  CHECK (actual_charged_credits IS NULL OR actual_charged_credits >= 0)
);
CREATE INDEX idx_provider_executions_job ON provider_executions (job_id, created_at, id);
CREATE TABLE provider_results (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES jobs(id),
  provider_execution_id TEXT NOT NULL REFERENCES provider_executions(id),
  provider_result_id TEXT NOT NULL,
  output_index INTEGER NOT NULL,
  canonical_media_url TEXT,
  asset_id TEXT REFERENCES assets(id),
  variant TEXT NOT NULL,
  source_provider_result_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (provider_execution_id, provider_result_id),
  UNIQUE (provider_execution_id, output_index),
  CHECK (output_index >= 1)
);
CREATE INDEX idx_provider_results_job ON provider_results (job_id, output_index, id);
CREATE TRIGGER provider_results_identity_immutable
BEFORE UPDATE ON provider_results
WHEN NEW.job_id <> OLD.job_id
  OR NEW.provider_execution_id <> OLD.provider_execution_id
  OR NEW.provider_result_id <> OLD.provider_result_id
  OR NEW.output_index <> OLD.output_index
  OR NEW.variant <> OLD.variant
  OR COALESCE(NEW.source_provider_result_id, '') <> COALESCE(OLD.source_provider_result_id, '')
BEGIN
  SELECT RAISE(ABORT, 'PROVIDER_RESULT_IDENTITY_IMMUTABLE');
END;
CREATE TABLE media_operations (
  id TEXT PRIMARY KEY,
  source_generation_job_id TEXT NOT NULL REFERENCES jobs(id),
  source_provider_result_id TEXT NOT NULL REFERENCES provider_results(id),
  source_asset_id TEXT NOT NULL REFERENCES assets(id),
  operation TEXT NOT NULL,
  authorized_credit_budget INTEGER NOT NULL,
  result_asset_id TEXT REFERENCES assets(id),
  created_at TEXT NOT NULL,
  CHECK (authorized_credit_budget >= 0)
);
CREATE TRIGGER provider_results_execution_job_match_insert
BEFORE INSERT ON provider_results
WHEN NOT EXISTS (
  SELECT 1 FROM provider_executions
  WHERE id = NEW.provider_execution_id AND job_id = NEW.job_id
)
BEGIN
  SELECT RAISE(ABORT, 'PROVIDER_RESULT_EXECUTION_JOB_MISMATCH');
END;
CREATE TRIGGER provider_results_asset_job_match_insert
BEFORE INSERT ON provider_results
WHEN NEW.asset_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM assets WHERE id = NEW.asset_id AND job_id = NEW.job_id
)
BEGIN
  SELECT RAISE(ABORT, 'PROVIDER_RESULT_ASSET_JOB_MISMATCH');
END;
CREATE TRIGGER provider_results_asset_job_match_update
BEFORE UPDATE OF asset_id ON provider_results
WHEN NEW.asset_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM assets WHERE id = NEW.asset_id AND job_id = NEW.job_id
)
BEGIN
  SELECT RAISE(ABORT, 'PROVIDER_RESULT_ASSET_JOB_MISMATCH');
END;
CREATE TRIGGER media_operations_source_lineage_match_insert
BEFORE INSERT ON media_operations
WHEN NOT EXISTS (
  SELECT 1
  FROM provider_results AS result
  JOIN assets AS asset ON asset.id = NEW.source_asset_id
  WHERE result.id = NEW.source_provider_result_id
    AND result.job_id = NEW.source_generation_job_id
    AND result.asset_id = NEW.source_asset_id
    AND asset.job_id = NEW.source_generation_job_id
)
BEGIN
  SELECT RAISE(ABORT, 'MEDIA_OPERATION_SOURCE_LINEAGE_MISMATCH');
END;
CREATE TRIGGER media_operations_provider_execution_match_insert
BEFORE INSERT ON media_operations
WHEN NEW.provider_execution_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM provider_executions
  WHERE id = NEW.provider_execution_id AND job_id = NEW.source_generation_job_id
)
BEGIN
  SELECT RAISE(ABORT, 'MEDIA_OPERATION_EXECUTION_JOB_MISMATCH');
END;
CREATE TRIGGER media_operations_result_asset_match_insert
BEFORE INSERT ON media_operations
WHEN NEW.result_asset_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM assets
  WHERE id = NEW.result_asset_id AND job_id = NEW.source_generation_job_id
)
BEGIN
  SELECT RAISE(ABORT, 'MEDIA_OPERATION_RESULT_ASSET_JOB_MISMATCH');
END;
CREATE UNIQUE INDEX idx_live_job_authorizations_approval
  ON live_job_authorizations (approval_request_id, authorization_epoch);
CREATE UNIQUE INDEX idx_live_job_authorizations_proof
  ON live_job_authorizations (presence_proof_id, authorization_epoch);
CREATE TRIGGER live_job_authorizations_epoch_requires_release
BEFORE INSERT ON live_job_authorizations
WHEN NEW.authorization_epoch <> 0 AND NOT EXISTS (
  SELECT 1 FROM live_authorization_releases
   WHERE approval_request_id = NEW.approval_request_id
     AND presence_proof_id = NEW.presence_proof_id
     AND release_epoch = NEW.authorization_epoch
)
BEGIN
  SELECT RAISE(ABORT, 'LIVE_AUTHORIZATION_EPOCH_UNRELEASED');
END;
CREATE TABLE live_authorization_releases (
  id TEXT PRIMARY KEY,

  -- The job whose authorization is being released. One release per job, ever: `UNIQUE` rather than
  -- merely indexed, so a second release of the same job cannot advance the epoch twice.
  released_job_id TEXT NOT NULL REFERENCES jobs(id) UNIQUE,

  approval_request_id TEXT NOT NULL REFERENCES approval_requests(id),
  presence_proof_id TEXT NOT NULL REFERENCES human_presence_proofs(id),

  -- The epoch this release opens. A later authorization for the same approval must carry exactly
  -- this value, so "spendable again" is a durable consequence of the release rather than a claim
  -- made by whichever code path happened to create the next job.
  release_epoch INTEGER NOT NULL,

  -- The counts the decision was made on, as counts. Never content, never a page, never a prompt.
  evidence_json TEXT NOT NULL,

  -- Whose action. The Studio principal, exactly as the live route establishes it.
  released_by TEXT NOT NULL,
  released_at TEXT NOT NULL,

  UNIQUE (approval_request_id, release_epoch),
  UNIQUE (presence_proof_id, release_epoch),
  CHECK (release_epoch >= 1)
);
CREATE TRIGGER live_authorization_releases_require_clean_evidence
BEFORE INSERT ON live_authorization_releases
WHEN EXISTS (SELECT 1 FROM provider_executions WHERE job_id = NEW.released_job_id)
  OR EXISTS (SELECT 1 FROM provider_results WHERE job_id = NEW.released_job_id)
  OR EXISTS (SELECT 1 FROM assets WHERE job_id = NEW.released_job_id)
BEGIN
  SELECT RAISE(ABORT, 'LIVE_RELEASE_PROVIDER_EVIDENCE_PRESENT');
END;
CREATE TRIGGER live_authorization_releases_match_authorization
BEFORE INSERT ON live_authorization_releases
WHEN NOT EXISTS (
  SELECT 1 FROM live_job_authorizations
   WHERE job_id = NEW.released_job_id
     AND approval_request_id = NEW.approval_request_id
     AND presence_proof_id = NEW.presence_proof_id
     AND authorization_epoch = NEW.release_epoch - 1
)
BEGIN
  SELECT RAISE(ABORT, 'LIVE_RELEASE_AUTHORIZATION_MISMATCH');
END;
CREATE TRIGGER live_authorization_releases_no_update
BEFORE UPDATE ON live_authorization_releases
BEGIN
  SELECT RAISE(ABORT, 'LIVE_AUTHORIZATION_RELEASES_APPEND_ONLY');
END;
CREATE TRIGGER live_authorization_releases_no_delete
BEFORE DELETE ON live_authorization_releases
BEGIN
  SELECT RAISE(ABORT, 'LIVE_AUTHORIZATION_RELEASES_APPEND_ONLY');
END;
CREATE TABLE provider_candidates (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES jobs(id),
  provider_execution_id TEXT NOT NULL REFERENCES provider_executions(id),

  -- The slot's position inside the provider's own batch, 1-based. Every later operation — reuse as
  -- a reference, edit, upscale — addresses a specific candidate by this ordinal, never "the latest
  -- output".
  candidate_ordinal INTEGER NOT NULL,

  disposition TEXT NOT NULL,

  -- Set exactly when the candidate completed. A failure has no media and therefore no identity.
  provider_result_id TEXT,

  -- Which page session the disposition was observed in. Zero is the session that clicked Create.
  --
  -- The rule below is the durable form of the page-session invariant: a **terminal** disposition —
  -- completed, failed, or refused — may only be recorded from the session that submitted, because a
  -- reload destroys the evidence of failure. When an output fails mid-generation the failure state
  -- is on the page; reload and it is gone, and you learn neither that it failed nor why. That is
  -- exactly why the failed siblings of both paid x2 runs were invisible. `uncertain` is the one
  -- disposition that may be written later, because it asserts nothing about what happened.
  page_session_ordinal INTEGER NOT NULL,

  observed_at TEXT NOT NULL,

  -- Counts, booleans and closed-vocabulary classifications. Never provider text, never a prompt.
  evidence_json TEXT NOT NULL,

  created_at TEXT NOT NULL,

  UNIQUE (provider_execution_id, candidate_ordinal),
  CHECK (candidate_ordinal BETWEEN 1 AND 4),
  CHECK (page_session_ordinal >= 0),
  CHECK (disposition IN ('completed', 'provider_failed', 'rejected_provider', 'uncertain')),
  CHECK ((disposition = 'completed') = (provider_result_id IS NOT NULL)),
  CHECK (disposition = 'uncertain' OR page_session_ordinal = 0)
);
CREATE INDEX idx_provider_candidates_job
  ON provider_candidates (job_id, candidate_ordinal, id);
CREATE TRIGGER provider_candidates_execution_job_match_insert
BEFORE INSERT ON provider_candidates
WHEN NOT EXISTS (
  SELECT 1 FROM provider_executions
  WHERE id = NEW.provider_execution_id AND job_id = NEW.job_id
)
BEGIN
  SELECT RAISE(ABORT, 'PROVIDER_CANDIDATE_EXECUTION_JOB_MISMATCH');
END;
CREATE TRIGGER provider_candidates_result_match_insert
BEFORE INSERT ON provider_candidates
WHEN NEW.provider_result_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM provider_results
  WHERE id = NEW.provider_result_id
    AND job_id = NEW.job_id
    AND provider_execution_id = NEW.provider_execution_id
)
BEGIN
  SELECT RAISE(ABORT, 'PROVIDER_CANDIDATE_RESULT_MISMATCH');
END;
CREATE TRIGGER provider_candidates_no_update
BEFORE UPDATE ON provider_candidates
BEGIN
  SELECT RAISE(ABORT, 'PROVIDER_CANDIDATES_APPEND_ONLY');
END;
CREATE TRIGGER provider_candidates_no_delete
BEFORE DELETE ON provider_candidates
BEGIN
  SELECT RAISE(ABORT, 'PROVIDER_CANDIDATES_APPEND_ONLY');
END;
CREATE TRIGGER assets_live_content_unique_across_jobs
BEFORE INSERT ON assets
WHEN NEW.origin = 'live_provider' AND EXISTS (
  SELECT 1 FROM assets
  WHERE sha256 = NEW.sha256 AND origin = 'live_provider' AND job_id <> NEW.job_id
)
BEGIN
  SELECT RAISE(ABORT, 'ACQUIRED_MEDIA_CONTENT_DUPLICATE');
END;
CREATE TABLE acquisition_corrections (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES jobs(id),
  asset_id TEXT NOT NULL REFERENCES assets(id),
  provider_result_id TEXT REFERENCES provider_results(id),
  correction TEXT NOT NULL,
  reason TEXT NOT NULL,

  -- The numbers the decision was made on, as numbers: the frame that arrived against the frame the
  -- approved settings describe. Never content, never a page.
  evidence_json TEXT NOT NULL,

  recorded_by TEXT NOT NULL,
  recorded_at TEXT NOT NULL,

  UNIQUE (asset_id, correction),
  CHECK (correction IN ('acquisition_invalidated'))
);
CREATE INDEX idx_acquisition_corrections_job
  ON acquisition_corrections (job_id, recorded_at, id);
CREATE TRIGGER acquisition_corrections_asset_job_match_insert
BEFORE INSERT ON acquisition_corrections
WHEN NOT EXISTS (
  SELECT 1 FROM assets WHERE id = NEW.asset_id AND job_id = NEW.job_id
)
BEGIN
  SELECT RAISE(ABORT, 'ACQUISITION_CORRECTION_ASSET_JOB_MISMATCH');
END;
CREATE TRIGGER acquisition_corrections_no_update
BEFORE UPDATE ON acquisition_corrections
BEGIN
  SELECT RAISE(ABORT, 'ACQUISITION_CORRECTIONS_APPEND_ONLY');
END;
CREATE TRIGGER acquisition_corrections_no_delete
BEFORE DELETE ON acquisition_corrections
BEGIN
  SELECT RAISE(ABORT, 'ACQUISITION_CORRECTIONS_APPEND_ONLY');
END;
CREATE TABLE project_provider_links (
  project_id TEXT PRIMARY KEY REFERENCES projects(id),
  provider_id TEXT NOT NULL,
  provider_project_id TEXT NOT NULL,
  provider_project_name TEXT NOT NULL,
  provider_project_url TEXT NOT NULL,
  mirror_last_synced_at TEXT,
  mirror_provenance TEXT NOT NULL DEFAULT 'never_synced',
  revision INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (revision >= 1)
);
CREATE TABLE provider_library_mirror_items (
  project_id TEXT NOT NULL REFERENCES project_provider_links(project_id),
  provider_asset_id TEXT NOT NULL,
  media_kind TEXT NOT NULL,
  label TEXT NOT NULL,
  canonical_media_url TEXT,
  local_asset_id TEXT,
  provenance TEXT NOT NULL,
  observed_at TEXT NOT NULL,
  PRIMARY KEY (project_id, provider_asset_id)
);
CREATE INDEX provider_library_mirror_project
  ON provider_library_mirror_items(project_id, observed_at DESC, provider_asset_id);
CREATE TABLE external_managed_assets (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  reference_id TEXT NOT NULL UNIQUE REFERENCES koc_references(id),
  sha256 TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  source_name TEXT NOT NULL,
  label TEXT NOT NULL,
  internal_relative_path TEXT NOT NULL,
  created_at TEXT NOT NULL,
  CHECK (size_bytes > 0)
);
CREATE INDEX external_managed_assets_project
  ON external_managed_assets(project_id, created_at DESC, id);
CREATE TABLE studio_characters (
  id TEXT PRIMARY KEY,
  contract_version INTEGER NOT NULL DEFAULT 1,
  name TEXT NOT NULL,
  invariant_traits TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (revision >= 1)
);
CREATE TABLE studio_project_identity (
  project_id TEXT PRIMARY KEY REFERENCES projects(id),
  channel_profile_id TEXT NOT NULL REFERENCES koc_channel_profiles(id),
  character_id TEXT NOT NULL REFERENCES studio_characters(id),
  canonical_reference_id TEXT NOT NULL REFERENCES koc_references(id),
  target_format TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (revision >= 1),
  UNIQUE (project_id, channel_profile_id),
  UNIQUE (project_id, canonical_reference_id)
);
CREATE INDEX studio_project_identity_character
  ON studio_project_identity(character_id, project_id);
CREATE TABLE studio_character_looks (
  character_id TEXT NOT NULL REFERENCES studio_characters(id),
  project_id TEXT NOT NULL REFERENCES projects(id),
  reference_id TEXT NOT NULL REFERENCES koc_references(id),
  created_at TEXT NOT NULL,
  PRIMARY KEY (character_id, reference_id)
);
CREATE INDEX studio_character_looks_project
  ON studio_character_looks(project_id, character_id, created_at, reference_id);
CREATE TABLE studio_content_items (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES studio_project_identity(project_id),
  script_id TEXT NOT NULL UNIQUE REFERENCES koc_scripts(id),
  content_date TEXT NOT NULL,
  title TEXT NOT NULL,
  content_kind TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (content_kind IN ('image', 'video')),
  CHECK (revision >= 1),
  UNIQUE (project_id, content_date, title)
);
CREATE INDEX studio_content_items_project
  ON studio_content_items(project_id, content_date DESC, created_at DESC, id);
CREATE TABLE studio_content_generation_links (
  content_id TEXT NOT NULL REFERENCES studio_content_items(id),
  job_id TEXT NOT NULL UNIQUE REFERENCES jobs(id),
  scene_order INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (content_id, job_id),
  CHECK (scene_order >= 1)
);
CREATE INDEX studio_content_generation_scene
  ON studio_content_generation_links(content_id, scene_order, created_at, job_id);
CREATE TABLE studio_project_metadata (
  project_id TEXT PRIMARY KEY REFERENCES projects(id),
  description TEXT NOT NULL DEFAULT '',
  compatibility_profile_id TEXT NOT NULL REFERENCES koc_channel_profiles(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE studio_project_characters (
  project_id TEXT NOT NULL REFERENCES projects(id),
  character_id TEXT NOT NULL REFERENCES studio_characters(id),
  canonical_reference_id TEXT NOT NULL REFERENCES koc_references(id),
  is_main INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  PRIMARY KEY (project_id, character_id),
  UNIQUE (project_id, canonical_reference_id),
  CHECK (is_main IN (0, 1))
);
CREATE UNIQUE INDEX studio_project_one_main_character
  ON studio_project_characters(project_id) WHERE is_main = 1;
CREATE TABLE studio_workspace_content_items (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  script_id TEXT NOT NULL UNIQUE REFERENCES koc_scripts(id),
  content_date TEXT NOT NULL,
  title TEXT NOT NULL,
  content_kind TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (content_kind IN ('image', 'video')),
  CHECK (revision >= 1),
  UNIQUE (project_id, content_date, title)
);
CREATE INDEX studio_workspace_content_project
  ON studio_workspace_content_items(project_id, content_date DESC, created_at DESC, id);
CREATE TABLE studio_content_formats (
  content_id TEXT PRIMARY KEY REFERENCES studio_workspace_content_items(id),
  media_kind TEXT NOT NULL,
  aspect TEXT NOT NULL,
  duration TEXT,
  resolution TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (media_kind IN ('image', 'video'))
);
CREATE TABLE studio_scene_characters (
  content_id TEXT NOT NULL REFERENCES studio_workspace_content_items(id),
  scene_order INTEGER NOT NULL,
  character_id TEXT NOT NULL REFERENCES studio_characters(id),
  created_at TEXT NOT NULL,
  PRIMARY KEY (content_id, scene_order, character_id),
  CHECK (scene_order >= 1)
);
CREATE TABLE studio_workspace_generation_links (
  content_id TEXT NOT NULL REFERENCES studio_workspace_content_items(id),
  job_id TEXT NOT NULL UNIQUE REFERENCES jobs(id),
  scene_order INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (content_id, job_id),
  CHECK (scene_order >= 1)
);
CREATE INDEX studio_workspace_generation_scene
  ON studio_workspace_generation_links(content_id, scene_order, created_at, job_id);
CREATE TABLE studio_project_library_items (
  project_id TEXT NOT NULL REFERENCES projects(id),
  asset_id TEXT NOT NULL,
  asset_origin TEXT NOT NULL,
  label TEXT NOT NULL,
  kind TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (project_id, asset_id),
  CHECK (asset_origin IN ('external', 'generated'))
);
CREATE INDEX studio_project_library_project
  ON studio_project_library_items(project_id, created_at DESC, asset_id);
CREATE TABLE studio_scene_creative_details (
  content_id TEXT NOT NULL REFERENCES studio_workspace_content_items(id),
  scene_order INTEGER NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  character_hints_json TEXT NOT NULL DEFAULT '[]',
  dialogue TEXT NOT NULL DEFAULT '',
  voice_over TEXT NOT NULL DEFAULT '',
  on_screen_text TEXT NOT NULL DEFAULT '',
  camera TEXT NOT NULL DEFAULT '',
  audio_notes TEXT NOT NULL DEFAULT '',
  storyboard_prompt TEXT NOT NULL DEFAULT '',
  generation_notes TEXT NOT NULL DEFAULT '',
  duration_compatibility TEXT NOT NULL DEFAULT 'unknown',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (content_id, scene_order),
  CHECK (scene_order >= 1),
  CHECK (duration_compatibility IN ('compatible', 'unsupported', 'unknown'))
);
CREATE TABLE studio_scene_reference_requirements (
  content_id TEXT NOT NULL,
  scene_order INTEGER NOT NULL,
  requirement_order INTEGER NOT NULL,
  requirement_type TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  resolved_reference_id TEXT REFERENCES koc_references(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (content_id, scene_order, requirement_order),
  FOREIGN KEY (content_id, scene_order)
    REFERENCES studio_scene_creative_details(content_id, scene_order),
  CHECK (scene_order >= 1),
  CHECK (requirement_order >= 1),
  CHECK (requirement_type IN ('character_look', 'product', 'location', 'style', 'other'))
);
CREATE TABLE studio_storyboard_frames (
  content_id TEXT NOT NULL,
  scene_order INTEGER NOT NULL,
  asset_id TEXT NOT NULL REFERENCES assets(id),
  provider_id TEXT NOT NULL,
  model TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (content_id, scene_order),
  FOREIGN KEY (content_id, scene_order)
    REFERENCES studio_scene_creative_details(content_id, scene_order)
);
CREATE TABLE studio_live_job_provider_projects (
  job_id TEXT PRIMARY KEY REFERENCES jobs(id),
  project_id TEXT NOT NULL REFERENCES projects(id),
  provider_id TEXT NOT NULL,
  provider_project_id TEXT NOT NULL,
  provider_project_url TEXT NOT NULL,
  provider_link_revision INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  CHECK (provider_link_revision >= 1)
);
CREATE TABLE studio_generation_targets (
  job_id TEXT PRIMARY KEY REFERENCES jobs(id),
  target_kind TEXT NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects(id),
  content_id TEXT REFERENCES studio_workspace_content_items(id),
  scene_order INTEGER,
  character_id TEXT REFERENCES studio_characters(id),
  created_at TEXT NOT NULL,
  CHECK (target_kind IN ('storyboard', 'content_result', 'character_look', 'library')),
  CHECK (scene_order IS NULL OR scene_order >= 1)
);
CREATE TABLE studio_character_look_assets (
  character_id TEXT NOT NULL REFERENCES studio_characters(id),
  project_id TEXT NOT NULL REFERENCES projects(id),
  asset_id TEXT NOT NULL REFERENCES assets(id),
  created_at TEXT NOT NULL,
  PRIMARY KEY (character_id, asset_id)
);
INSERT INTO schema_migrations (version, name, applied_at) VALUES (1, '001_initial', '2026-01-01T00:00:00.000Z');
INSERT INTO schema_migrations (version, name, applied_at) VALUES (2, '002_koc_channel_profiles', '2026-01-01T00:00:00.000Z');
INSERT INTO schema_migrations (version, name, applied_at) VALUES (3, '003_koc_scripts', '2026-01-01T00:00:00.000Z');
INSERT INTO schema_migrations (version, name, applied_at) VALUES (4, '004_job_script_bindings', '2026-01-01T00:00:00.000Z');
INSERT INTO schema_migrations (version, name, applied_at) VALUES (5, '005_koc_references', '2026-01-01T00:00:00.000Z');
INSERT INTO schema_migrations (version, name, applied_at) VALUES (6, '006_preflight_reports', '2026-01-01T00:00:00.000Z');
INSERT INTO schema_migrations (version, name, applied_at) VALUES (7, '007_approval_requests', '2026-01-01T00:00:00.000Z');
INSERT INTO schema_migrations (version, name, applied_at) VALUES (8, '008_preflight_provenance', '2026-01-01T00:00:00.000Z');
INSERT INTO schema_migrations (version, name, applied_at) VALUES (9, '009_attempt_deadlines', '2026-01-01T00:00:00.000Z');
INSERT INTO schema_migrations (version, name, applied_at) VALUES (10, '010_request_ledger', '2026-01-01T00:00:00.000Z');
INSERT INTO schema_migrations (version, name, applied_at) VALUES (11, '011_locator_registry', '2026-01-01T00:00:00.000Z');
INSERT INTO schema_migrations (version, name, applied_at) VALUES (12, '012_human_presence_proofs', '2026-01-01T00:00:00.000Z');
INSERT INTO schema_migrations (version, name, applied_at) VALUES (13, '013_client_requests', '2026-01-01T00:00:00.000Z');
INSERT INTO schema_migrations (version, name, applied_at) VALUES (14, '014_live_execution', '2026-01-01T00:00:00.000Z');
INSERT INTO schema_migrations (version, name, applied_at) VALUES (15, '015_generation_intent_and_results', '2026-01-01T00:00:00.000Z');
INSERT INTO schema_migrations (version, name, applied_at) VALUES (16, '016_m05_lineage_constraints', '2026-01-01T00:00:00.000Z');
INSERT INTO schema_migrations (version, name, applied_at) VALUES (17, '017_live_authorization_release', '2026-01-01T00:00:00.000Z');
INSERT INTO schema_migrations (version, name, applied_at) VALUES (18, '018_batch_candidates', '2026-01-01T00:00:00.000Z');
INSERT INTO schema_migrations (version, name, applied_at) VALUES (19, '019_studio_product_state', '2026-01-01T00:00:00.000Z');
INSERT INTO schema_migrations (version, name, applied_at) VALUES (20, '020_studio_content_and_characters', '2026-01-01T00:00:00.000Z');
INSERT INTO schema_migrations (version, name, applied_at) VALUES (21, '021_studio_workspace', '2026-01-01T00:00:00.000Z');
INSERT INTO schema_migrations (version, name, applied_at) VALUES (22, '022_studio_creation_inputs', '2026-01-01T00:00:00.000Z');
