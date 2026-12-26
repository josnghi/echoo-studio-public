-- M06-1j: existing jobs remain first attempts; no backfill and no retry writer.
ALTER TABLE jobs ADD COLUMN retry_of_job_id TEXT REFERENCES jobs(id);

-- Configuration only, never approval/presence material. Provider is a value, not identity.
CREATE TABLE studio_generation_drafts (
  content_id TEXT NOT NULL REFERENCES studio_workspace_content_items(id),
  scene_order INTEGER NOT NULL CHECK (scene_order >= 1),
  target_kind TEXT NOT NULL CHECK (target_kind IN ('storyboard', 'content_result')),
  configuration_json TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (content_id, scene_order, target_kind)
);
