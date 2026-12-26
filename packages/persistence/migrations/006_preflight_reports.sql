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
  created_at TEXT NOT NULL,
  UNIQUE (script_id, sequence)
);

CREATE INDEX preflight_reports_script_sequence
  ON preflight_reports (script_id, sequence DESC);

ALTER TABLE job_script_bindings
  ADD COLUMN preflight_report_id TEXT REFERENCES preflight_reports(id);
