-- M05: immutable per-job generation intent, provider execution accounting, N-result ownership,
-- provider-library inventory, and reference archival.

ALTER TABLE koc_references ADD COLUMN archived INTEGER NOT NULL DEFAULT 0;

CREATE INDEX idx_koc_references_visible
  ON koc_references (project_id, archived, created_at DESC, id DESC);

-- One provider output is one managed asset identity even when two outputs happen to contain
-- identical bytes. The physical asset store remains content-addressed by SHA-256, so this removes
-- only the old per-attempt database collapse that would make output lineage ambiguous.
CREATE TABLE assets_m05 (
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
  metadata_json TEXT NOT NULL
);

INSERT INTO assets_m05 SELECT * FROM assets;

CREATE TABLE artifact_links_m05 (
  id TEXT PRIMARY KEY,
  asset_id TEXT NOT NULL REFERENCES assets_m05(id),
  job_id TEXT NOT NULL REFERENCES jobs(id),
  run_id TEXT NOT NULL REFERENCES runs(id),
  node_run_id TEXT NOT NULL REFERENCES node_runs(id),
  action_attempt_id TEXT NOT NULL REFERENCES action_attempts(id),
  relation TEXT NOT NULL,
  created_at TEXT NOT NULL
);

INSERT INTO artifact_links_m05 SELECT * FROM artifact_links;
DROP TABLE artifact_links;
DROP TABLE assets;
ALTER TABLE assets_m05 RENAME TO assets;
ALTER TABLE artifact_links_m05 RENAME TO artifact_links;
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
  requested_variant TEXT NOT NULL,
  authorized_credit_budget INTEGER NOT NULL,
  provider_execution_id TEXT REFERENCES provider_executions(id),
  quoted_credits INTEGER,
  reserved_credits INTEGER,
  actual_charged_credits INTEGER,
  result_asset_id TEXT REFERENCES assets(id),
  state TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (authorized_credit_budget >= 0),
  CHECK (quoted_credits IS NULL OR quoted_credits >= 0),
  CHECK (reserved_credits IS NULL OR reserved_credits >= 0),
  CHECK (actual_charged_credits IS NULL OR actual_charged_credits >= 0)
);
