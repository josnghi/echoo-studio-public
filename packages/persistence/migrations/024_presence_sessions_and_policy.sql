-- M06-1c §6: the presence session, the presence on/off switch, and the audit trail for both.
--
-- Authorized by the Product Owner on 2026-09-09 (D-121, D-122). It changes **only** the presence
-- step. Approval, budget, idempotency, spend-cap and retry rules are untouched, and every table
-- below sits beside them rather than inside them.
--
-- ## What is stored, and what is never stored
--
-- The out-of-band code is not here, is not derivable from anything here, and never was. A session
-- is a derived record — it says that a person proved presence once, when, on which runtime process,
-- and until when. Nothing in these tables could reconstruct a code.

-- ---------------------------------------------------------------------------------------------
-- The switch.
-- ---------------------------------------------------------------------------------------------
--
-- One row, ever, and it is written the first time the switch is flipped rather than seeded here.
-- The absence of a row means the safe state — presence required — which is what "a fresh database
-- is ON" has to mean if it is to be true without anybody choosing it. That is deliberately not the
-- "never set" sentinel Engineering Standards §2 forbids: an absent row is not an ambiguous content
-- value, it is the documented default, and the reader has exactly one place that decides it.
--
-- Seeding a row here would need a timestamp, and the only timestamp a migration can produce is the
-- wall clock — in a system whose every other durable write takes an injectable clock.
CREATE TABLE presence_policy (
  id INTEGER PRIMARY KEY,
  presence_required INTEGER NOT NULL,
  session_ttl_seconds INTEGER NOT NULL,
  revision INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (id = 1),
  CHECK (presence_required IN (0, 1)),
  -- Configurable, with a floor that keeps a session meaningful and a ceiling of one day. The
  -- product default is eight hours and lives in the contracts module beside the rule it expresses.
  CHECK (session_ttl_seconds BETWEEN 60 AND 86400),
  CHECK (revision >= 1)
);

-- ---------------------------------------------------------------------------------------------
-- The session.
-- ---------------------------------------------------------------------------------------------
--
-- Bound to the runtime instance and dead when that process is. Presence that survives a restart is
-- not presence: a new process has never had a person prove anything to it, and must be unlocked by
-- one again.
--
-- Expiry is a read, not a write. A session is current when it has not been ended and the clock has
-- not passed `expires_at`; nothing has to sweep, and no row can be current merely because a sweep
-- did not run. `ended_at` exists for the two endings a person or the store performs — Khoá lại, and
-- being superseded by a newer unlock on the same runtime instance.
CREATE TABLE presence_sessions (
  id TEXT PRIMARY KEY,

  -- The process this session belongs to. Not a foreign key: a runtime instance is not a durable
  -- entity, it is the identity of one running control plane.
  runtime_instance_id TEXT NOT NULL,

  -- The proof the person actually spent to open it. One unlock, one proof, and the proof is spent
  -- exactly as an approval decision spends one.
  presence_proof_id TEXT NOT NULL REFERENCES human_presence_proofs(id) UNIQUE,

  opened_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  ended_at TEXT,
  ended_reason TEXT,
  created_at TEXT NOT NULL,
  CHECK (ended_reason IS NULL OR ended_reason IN ('locked', 'superseded')),
  CHECK ((ended_at IS NULL) = (ended_reason IS NULL))
);

CREATE INDEX idx_presence_sessions_runtime
  ON presence_sessions (runtime_instance_id, opened_at DESC);

CREATE TRIGGER presence_sessions_no_delete
BEFORE DELETE ON presence_sessions
BEGIN
  SELECT RAISE(ABORT, 'PRESENCE_SESSIONS_APPEND_ONLY');
END;

-- A session is opened once and ended once. Nothing else about it may be rewritten — an unlock that
-- could be extended in place would be an unlock with no honest expiry.
CREATE TRIGGER presence_sessions_end_only
BEFORE UPDATE ON presence_sessions
WHEN OLD.ended_at IS NOT NULL
  OR NEW.id <> OLD.id
  OR NEW.runtime_instance_id <> OLD.runtime_instance_id
  OR NEW.presence_proof_id <> OLD.presence_proof_id
  OR NEW.opened_at <> OLD.opened_at
  OR NEW.expires_at <> OLD.expires_at
  OR NEW.created_at <> OLD.created_at
  OR NEW.ended_at IS NULL
BEGIN
  SELECT RAISE(ABORT, 'PRESENCE_SESSION_END_ONLY');
END;

-- ---------------------------------------------------------------------------------------------
-- How each consequential decision was authorized.
-- ---------------------------------------------------------------------------------------------
--
-- Written in the same transaction as the approval decision it describes, so an approval can never
-- exist without the record of what proved a person was there for it.
--
-- `presence_required` is the mode **at authorisation time**, copied rather than looked up. Flipping
-- the switch afterwards must never rewrite what an old decision required, and a join to the policy
-- row would do exactly that.
CREATE TABLE approval_presence_authorizations (
  approval_request_id TEXT PRIMARY KEY REFERENCES approval_requests(id),

  -- 'per_action' — a code was read and typed for this decision.
  -- 'session'    — an unlocked session authorized it; the session id is recorded.
  -- 'not_required' — the switch was off when the decision was made.
  authorization_mode TEXT NOT NULL,

  presence_required INTEGER NOT NULL,
  presence_session_id TEXT REFERENCES presence_sessions(id),

  -- The proof spent for this decision. Always present: a session and a switched-off policy each
  -- mint one derived proof per decision, so the single-use ceiling in `014`/`017` — one approval,
  -- one proof, one live job — keeps working unchanged rather than being widened for this feature.
  presence_proof_id TEXT NOT NULL REFERENCES human_presence_proofs(id),

  -- What the person's decision was about, as it stood when they made it. The live path re-checks
  -- these before it creates a job, which is how editing a script after an approval still voids it
  -- (D-067) on every one of the three authorisation modes.
  subject_revision INTEGER NOT NULL,
  snapshot_digest TEXT NOT NULL,

  created_at TEXT NOT NULL,
  CHECK (presence_required IN (0, 1)),
  CHECK (authorization_mode IN ('per_action', 'session', 'not_required')),
  CHECK ((authorization_mode = 'session') = (presence_session_id IS NOT NULL)),
  CHECK ((authorization_mode = 'not_required') = (presence_required = 0)),
  CHECK (subject_revision >= 1)
);

CREATE TRIGGER approval_presence_authorizations_no_update
BEFORE UPDATE ON approval_presence_authorizations
BEGIN
  SELECT RAISE(ABORT, 'APPROVAL_PRESENCE_AUTHORIZATIONS_APPEND_ONLY');
END;

CREATE TRIGGER approval_presence_authorizations_no_delete
BEFORE DELETE ON approval_presence_authorizations
BEGIN
  SELECT RAISE(ABORT, 'APPROVAL_PRESENCE_AUTHORIZATIONS_APPEND_ONLY');
END;

-- The same three facts on the job itself, copied in the transaction that creates the job.
--
-- The audit question §6 asks is "who was present, and when did they prove it", and it is asked of a
-- job. Answering it by walking back to the approval would work only while that join stays intact;
-- copying the answer makes the job's own row the record.
CREATE TABLE live_job_presence_authorizations (
  job_id TEXT PRIMARY KEY REFERENCES jobs(id),
  approval_request_id TEXT NOT NULL REFERENCES approval_requests(id),
  authorization_mode TEXT NOT NULL,
  presence_required INTEGER NOT NULL,
  presence_session_id TEXT REFERENCES presence_sessions(id),
  created_at TEXT NOT NULL,
  CHECK (presence_required IN (0, 1)),
  CHECK (authorization_mode IN ('per_action', 'session', 'not_required')),
  CHECK ((authorization_mode = 'session') = (presence_session_id IS NOT NULL)),
  CHECK ((authorization_mode = 'not_required') = (presence_required = 0))
);

CREATE INDEX idx_live_job_presence_authorizations_session
  ON live_job_presence_authorizations (presence_session_id, created_at);

CREATE TRIGGER live_job_presence_authorizations_no_update
BEFORE UPDATE ON live_job_presence_authorizations
BEGIN
  SELECT RAISE(ABORT, 'LIVE_JOB_PRESENCE_AUTHORIZATIONS_APPEND_ONLY');
END;

CREATE TRIGGER live_job_presence_authorizations_no_delete
BEFORE DELETE ON live_job_presence_authorizations
BEGIN
  SELECT RAISE(ABORT, 'LIVE_JOB_PRESENCE_AUTHORIZATIONS_APPEND_ONLY');
END;
