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
  updated_at TEXT NOT NULL,
  UNIQUE (profile_id, label)
);

CREATE INDEX koc_references_profile_created
  ON koc_references (profile_id, created_at DESC, id DESC);

ALTER TABLE koc_scripts ADD COLUMN reference_ids_json TEXT NOT NULL DEFAULT '[]';

CREATE TABLE job_binding_references (
  job_id TEXT NOT NULL REFERENCES job_script_bindings(job_id),
  reference_id TEXT NOT NULL REFERENCES koc_references(id),
  position INTEGER NOT NULL,
  PRIMARY KEY (job_id, reference_id)
);
