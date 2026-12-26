-- PROJECT-STORAGE-01A: separate settings concurrency from destination identity and relax
-- filename ordinals to the actual domain (positive safe integers). Migration 029 is immutable.

ALTER TABLE studio_project_storage
  ADD COLUMN destination_revision INTEGER NOT NULL DEFAULT 1
  CHECK (destination_revision >= 1);

UPDATE studio_project_storage
   SET destination_revision = revision;

CREATE TABLE studio_media_exports_m06_storage_01a (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  job_id TEXT NOT NULL REFERENCES jobs(id),
  asset_id TEXT NOT NULL REFERENCES assets(id),
  target_kind TEXT NOT NULL,
  scene_order INTEGER,
  generation_ordinal INTEGER NOT NULL,
  shot_ordinal INTEGER,
  candidate_ordinal INTEGER NOT NULL,
  media_type TEXT NOT NULL,
  -- Despite the historical name, this is the immutable destination revision, not the settings
  -- revision. It guarantees one record per candidate and concrete destination revision.
  project_storage_revision INTEGER NOT NULL,
  destination_folder TEXT,
  relative_path TEXT,
  expected_sha256 TEXT NOT NULL,
  expected_size_bytes INTEGER NOT NULL,
  status TEXT NOT NULL,
  safe_error_code TEXT,
  attempt_count INTEGER NOT NULL DEFAULT 0,
  exported_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (asset_id, project_storage_revision),
  CHECK (target_kind IN ('storyboard', 'content_result', 'character_look', 'library')),
  CHECK (scene_order IS NULL OR scene_order >= 1),
  CHECK (generation_ordinal >= 1),
  CHECK (shot_ordinal IS NULL OR shot_ordinal >= 1),
  CHECK (candidate_ordinal >= 1),
  CHECK (media_type IN ('image', 'video')),
  CHECK (project_storage_revision >= 1),
  CHECK (relative_path IS NOT NULL OR status = 'failed'),
  CHECK (length(expected_sha256) = 64),
  CHECK (expected_size_bytes > 0),
  CHECK (status IN ('pending', 'exporting', 'exported', 'failed')),
  CHECK (attempt_count >= 0)
);

INSERT INTO studio_media_exports_m06_storage_01a (
  id, project_id, job_id, asset_id, target_kind, scene_order, generation_ordinal,
  shot_ordinal, candidate_ordinal, media_type, project_storage_revision,
  destination_folder, relative_path, expected_sha256, expected_size_bytes,
  status, safe_error_code, attempt_count, exported_at, created_at, updated_at
)
SELECT
  id, project_id, job_id, asset_id, target_kind, scene_order, generation_ordinal,
  shot_ordinal, candidate_ordinal, media_type, project_storage_revision,
  destination_folder, relative_path, expected_sha256, expected_size_bytes,
  status, safe_error_code, attempt_count, exported_at, created_at, updated_at
FROM studio_media_exports;

DROP TABLE studio_media_exports;
ALTER TABLE studio_media_exports_m06_storage_01a RENAME TO studio_media_exports;

CREATE INDEX idx_studio_media_exports_status
  ON studio_media_exports (status, created_at, id);

CREATE INDEX idx_studio_media_exports_project
  ON studio_media_exports (project_id, created_at, id);
