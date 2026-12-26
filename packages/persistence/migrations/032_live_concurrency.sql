-- Additive exposure accounting. The immutable generation permit is deliberately untouched.
ALTER TABLE system_settings ADD COLUMN max_concurrent_jobs INTEGER NOT NULL DEFAULT 1
  CHECK (typeof(max_concurrent_jobs) = 'integer' AND max_concurrent_jobs BETWEEN 1 AND 4);
ALTER TABLE system_settings ADD COLUMN max_in_flight_credits INTEGER NOT NULL DEFAULT 100000
  CHECK (typeof(max_in_flight_credits) = 'integer' AND max_in_flight_credits BETWEEN 0 AND 400000);

CREATE TABLE live_credit_exposures (
  job_id TEXT PRIMARY KEY REFERENCES jobs(id),
  idempotency_key TEXT NOT NULL UNIQUE,
  intent_digest TEXT NOT NULL,
  approval_request_id TEXT NOT NULL REFERENCES approval_requests(id),
  presence_proof_id TEXT NOT NULL REFERENCES human_presence_proofs(id),
  approved_amount INTEGER NOT NULL CHECK (typeof(approved_amount) = 'integer' AND approved_amount BETWEEN 0 AND 100000),
  accepted_quote INTEGER CHECK (accepted_quote IS NULL OR (typeof(accepted_quote) = 'integer' AND accepted_quote BETWEEN 0 AND approved_amount)),
  held_amount INTEGER NOT NULL CHECK (typeof(held_amount) = 'integer' AND held_amount BETWEEN 0 AND approved_amount),
  disposition TEXT NOT NULL CHECK (disposition IN ('held', 'unresolved', 'released')),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (disposition <> 'released' OR held_amount = 0)
);
CREATE TRIGGER live_credit_exposures_monotonic
BEFORE UPDATE ON live_credit_exposures
WHEN OLD.disposition = 'released'
  OR (OLD.disposition = 'unresolved' AND NEW.disposition = 'held')
  OR NEW.held_amount > OLD.held_amount
  OR NEW.job_id <> OLD.job_id OR NEW.idempotency_key <> OLD.idempotency_key
  OR NEW.intent_digest <> OLD.intent_digest
  OR NEW.approval_request_id <> OLD.approval_request_id
  OR NEW.presence_proof_id <> OLD.presence_proof_id
  OR NEW.approved_amount <> OLD.approved_amount
  OR NEW.created_at <> OLD.created_at
  OR NEW.updated_at < OLD.updated_at
  OR NEW.revision <> OLD.revision + 1
  OR (OLD.accepted_quote IS NOT NULL AND (NEW.accepted_quote IS NULL OR NEW.accepted_quote > OLD.accepted_quote))
BEGIN SELECT RAISE(ABORT, 'LIVE_EXPOSURE_NON_MONOTONIC'); END;
CREATE TRIGGER live_credit_exposures_no_delete BEFORE DELETE ON live_credit_exposures
BEGIN SELECT RAISE(ABORT, 'LIVE_EXPOSURE_APPEND_ONLY'); END;

CREATE TABLE live_credit_exposure_events (
  job_id TEXT NOT NULL REFERENCES live_credit_exposures(job_id),
  sequence INTEGER NOT NULL CHECK (sequence >= 1),
  reason TEXT NOT NULL,
  held_amount INTEGER NOT NULL CHECK (held_amount >= 0),
  created_at TEXT NOT NULL,
  PRIMARY KEY (job_id, sequence)
);
CREATE TRIGGER live_credit_exposure_events_no_update BEFORE UPDATE ON live_credit_exposure_events
BEGIN SELECT RAISE(ABORT, 'LIVE_EXPOSURE_EVENTS_APPEND_ONLY'); END;
CREATE TRIGGER live_credit_exposure_events_no_delete BEFORE DELETE ON live_credit_exposure_events
BEGIN SELECT RAISE(ABORT, 'LIVE_EXPOSURE_EVENTS_APPEND_ONLY'); END;

-- Keep the row after release: the fencing epoch must never be reused.
ALTER TABLE worker_leases ADD COLUMN chrome_resource_id TEXT;
ALTER TABLE worker_leases ADD COLUMN chrome_owner_epoch INTEGER;
CREATE TABLE chrome_attachment_owners (
  resource_id TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  epoch INTEGER NOT NULL CHECK (epoch >= 1),
  acquired_at TEXT NOT NULL,
  heartbeat_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TRIGGER chrome_attachment_owners_monotonic BEFORE UPDATE ON chrome_attachment_owners
WHEN NEW.resource_id <> OLD.resource_id OR NEW.created_at <> OLD.created_at
  OR NEW.revision <> OLD.revision + 1 OR NEW.updated_at < OLD.updated_at
  OR NEW.epoch < OLD.epoch OR NEW.epoch > OLD.epoch + 1
  OR (NEW.epoch = OLD.epoch AND (NEW.owner <> OLD.owner OR NEW.acquired_at <> OLD.acquired_at))
BEGIN SELECT RAISE(ABORT, 'CHROME_OWNERSHIP_NON_MONOTONIC'); END;
CREATE TRIGGER chrome_attachment_owners_no_delete BEFORE DELETE ON chrome_attachment_owners
BEGIN SELECT RAISE(ABORT, 'CHROME_OWNERSHIP_EPOCH_REQUIRED'); END;
