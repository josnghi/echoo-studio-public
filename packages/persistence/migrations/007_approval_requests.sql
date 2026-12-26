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

-- The decision ledger is append-only, and that is enforced by the database rather than by
-- convention. A human decision about a consequential action is the one record that must never be
-- quietly rewritten, so an UPDATE or DELETE aborts even if some future code path attempts it by
-- mistake. Source scanning alone would only prove that today's code behaves.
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
