-- Durable execution provenance, the approval binding, and the one-generation spend cap (D-087,
-- D-088, D-089, D-090).
--
-- This is the migration that makes the first live slice possible and, more importantly, makes the
-- fake path structurally unable to reach it. Everything here is either an immutable fact written at
-- creation or a durable ceiling written inside the transaction that reserves the external request.
-- Nothing here is a flag a later code path could read differently.

-- ---------------------------------------------------------------------------------------------
-- Execution provenance on the job row.
-- ---------------------------------------------------------------------------------------------
--
-- `execution_class` is the discriminator D-087 requires. It is a column on `jobs` rather than a row
-- in a side table for two reasons that both matter: the worker's claim predicate stays a single
-- indexed comparison with no join that a future query could forget, and a job that exists always
-- has a class — there is no window, and no legacy row, in which the class is absent and something
-- downstream has to decide what absence means.
--
-- The default backfills every pre-M04A job as `deterministic_fake`. That is not a sentinel standing
-- in for "unknown": it is true. Until this migration, `deterministic_fake_only` was the declared
-- and only execution mode, so every job that already exists genuinely is one.
ALTER TABLE jobs ADD COLUMN execution_class TEXT NOT NULL DEFAULT 'deterministic_fake';

-- Which client originated the job. Recorded provenance rather than a gate on its own — the gate is
-- which interface the creation call arrived on — but a live job must be able to state that a person
-- in the Studio asked for it instead of leaving that to be inferred.
--
-- `mcp_or_local` is the value every existing row gets, and it is the term the audit actor column has
-- always used for "this build did not distinguish the two". It is deliberately not an originator the
-- live gate admits, so no pre-existing job can satisfy the origin half of it.
ALTER TABLE jobs ADD COLUMN origin TEXT NOT NULL DEFAULT 'mcp_or_local';

-- The immutability D-087 calls for, enforced where no future code path can forget it.
--
-- A source-level rule would only prove that today's code does not upgrade a fake job. This refuses
-- the state itself: there is no sequence of retries, recoveries, approvals, edits, or repairs that
-- can move a job onto the live path, because the database will not let the value change. That is
-- the difference between "must not" and "cannot", and it is the whole claim of the milestone.
--
-- It is deliberately not a general "jobs are immutable" trigger: `state`, `progress`, `version`, and
-- `cancel_requested` move constantly and must keep moving. Only provenance is frozen.
CREATE TRIGGER jobs_execution_provenance_immutable
BEFORE UPDATE ON jobs
WHEN NEW.execution_class <> OLD.execution_class OR NEW.origin <> OLD.origin
BEGIN
  SELECT RAISE(ABORT, 'JOB_EXECUTION_PROVENANCE_IMMUTABLE');
END;

-- The claim predicate. Each worker claims exactly its own execution class, so a fake job is not
-- merely rejected by the live worker — it is never returned to it.
CREATE INDEX idx_jobs_execution_class ON jobs (execution_class, state, created_at);

-- ---------------------------------------------------------------------------------------------
-- What a live job is authorized to do, bound at creation.
-- ---------------------------------------------------------------------------------------------
--
-- "Some approved request exists for this script" is not authorization. This table records the
-- **exact** approval a live job was created from, the exact revision that approval was at, the
-- digest of the consequential content the person was shown, and the presence proof they spent to
-- approve it. Submission re-checks every component against current state, so a newer approval never
-- retroactively authorizes an older live job and an older approval never authorizes changed content.
--
-- One row per job, written in the same transaction as the job. There is no ordering in which a live
-- job exists without the authorization that permitted it.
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
);

-- One approval authorizes at most one live job, and one presence proof backs at most one. Without
-- these, a single approval could be spent repeatedly to create live job after live job — each of
-- which would then pass its own spend cap, because that cap is per job. The ceiling has to be
-- anchored at the evidence, not only at the work.
CREATE UNIQUE INDEX idx_live_job_authorizations_approval
  ON live_job_authorizations (approval_request_id);
CREATE UNIQUE INDEX idx_live_job_authorizations_proof
  ON live_job_authorizations (presence_proof_id);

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

-- ---------------------------------------------------------------------------------------------
-- The spend cap.
-- ---------------------------------------------------------------------------------------------
--
-- One live job may reserve exactly one consequential generation, ever. `job_id` is the primary key,
-- so a second reservation cannot be inserted at all — not by a replacement attempt, not by a
-- recovery, not by a programming error in the worker, and not by two callers racing, because the
-- insert happens inside the same `BEGIN IMMEDIATE` that writes the ledger row.
--
-- This is deliberately stricter than the request ledger and does not share its release path. The
-- ledger releases a row whose recovery **proved** the external call never started, which is correct
-- for its purpose: it exists to stop an effect being repeated. This exists to stop an effect being
-- produced that nobody approved a second time, so it never releases. A live job that fails safely
-- does not get another attempt at the provider; a person creates a new intention, obtains a new
-- approval, and reads a new presence code. With real money, the cheaper mistake is the one that
-- makes someone click again.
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
