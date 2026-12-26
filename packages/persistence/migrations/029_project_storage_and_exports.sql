-- PROJECT-STORAGE-01: project delivery settings and a durable, job-independent export outbox.

CREATE TABLE studio_project_storage (
  project_id TEXT PRIMARY KEY REFERENCES projects(id),
  media_output_folder TEXT,
  auto_export_generated_media INTEGER NOT NULL DEFAULT 1,
  revision INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (auto_export_generated_media IN (0, 1)),
  CHECK (revision >= 1)
);

INSERT INTO studio_project_storage (
  project_id, media_output_folder, auto_export_generated_media, revision, created_at, updated_at
)
SELECT id, NULL, 1, 1, created_at, created_at FROM projects;

CREATE TABLE studio_media_exports (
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
  project_storage_revision INTEGER NOT NULL,
  destination_folder TEXT,
  relative_path TEXT NOT NULL,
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
  CHECK (scene_order IS NULL OR scene_order BETWEEN 1 AND 99),
  CHECK (generation_ordinal BETWEEN 1 AND 999),
  CHECK (shot_ordinal IS NULL OR shot_ordinal BETWEEN 1 AND 99),
  CHECK (candidate_ordinal BETWEEN 1 AND 99),
  CHECK (media_type IN ('image', 'video')),
  CHECK (project_storage_revision >= 1),
  CHECK (length(expected_sha256) = 64),
  CHECK (expected_size_bytes > 0),
  CHECK (status IN ('pending', 'exporting', 'exported', 'failed')),
  CHECK (attempt_count >= 0)
);

CREATE INDEX idx_studio_media_exports_status
  ON studio_media_exports (status, created_at, id);

CREATE INDEX idx_studio_media_exports_project
  ON studio_media_exports (project_id, created_at, id);
