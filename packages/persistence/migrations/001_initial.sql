PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at TEXT NOT NULL
);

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
);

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
);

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

CREATE TABLE assets (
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
  UNIQUE(action_attempt_id, sha256)
);

CREATE TABLE artifact_links (
  id TEXT PRIMARY KEY,
  asset_id TEXT NOT NULL REFERENCES assets(id),
  job_id TEXT NOT NULL REFERENCES jobs(id),
  run_id TEXT NOT NULL REFERENCES runs(id),
  node_run_id TEXT NOT NULL REFERENCES node_runs(id),
  action_attempt_id TEXT NOT NULL REFERENCES action_attempts(id),
  relation TEXT NOT NULL,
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
CREATE INDEX idx_assets_project ON assets(project_id, created_at);

