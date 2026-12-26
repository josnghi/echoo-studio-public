CREATE TABLE koc_scripts (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  profile_id TEXT NOT NULL REFERENCES koc_channel_profiles(id),
  contract_version INTEGER NOT NULL,
  title TEXT NOT NULL,
  brief TEXT NOT NULL DEFAULT '',
  scenes_json TEXT NOT NULL DEFAULT '[]',
  enqueued_workflow_json TEXT NOT NULL DEFAULT '',
  enqueued_profile_revision INTEGER NOT NULL DEFAULT 0,
  enqueued_job_id TEXT NOT NULL DEFAULT '',
  enqueued_at TEXT NOT NULL DEFAULT '',
  revision INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (project_id, title)
);

CREATE INDEX koc_scripts_project_created
  ON koc_scripts (project_id, created_at DESC, id DESC);
