CREATE TABLE koc_scripts_rebuilt (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  profile_id TEXT NOT NULL REFERENCES koc_channel_profiles(id),
  contract_version INTEGER NOT NULL,
  title TEXT NOT NULL,
  brief TEXT NOT NULL DEFAULT '',
  scenes_json TEXT NOT NULL DEFAULT '[]',
  revision INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (project_id, title)
);

INSERT INTO koc_scripts_rebuilt (
  id, project_id, profile_id, contract_version, title, brief, scenes_json,
  revision, created_at, updated_at
)
SELECT
  id, project_id, profile_id, contract_version, title, brief, scenes_json,
  revision, created_at, updated_at
FROM koc_scripts;

DROP TABLE koc_scripts;

ALTER TABLE koc_scripts_rebuilt RENAME TO koc_scripts;

CREATE INDEX koc_scripts_project_created
  ON koc_scripts (project_id, created_at DESC, id DESC);

CREATE TABLE job_script_bindings (
  job_id TEXT PRIMARY KEY REFERENCES jobs(id),
  script_id TEXT NOT NULL REFERENCES koc_scripts(id),
  workflow_json TEXT NOT NULL,
  profile_revision INTEGER NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX job_script_bindings_script
  ON job_script_bindings (script_id, created_at DESC, job_id DESC);
