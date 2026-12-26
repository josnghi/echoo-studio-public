-- M06: additive Studio product state. Existing execution rows and their semantics are untouched.

CREATE TABLE project_provider_links (
  project_id TEXT PRIMARY KEY REFERENCES projects(id),
  provider_id TEXT NOT NULL,
  provider_project_id TEXT NOT NULL,
  provider_project_name TEXT NOT NULL,
  provider_project_url TEXT NOT NULL,
  mirror_last_synced_at TEXT,
  mirror_provenance TEXT NOT NULL DEFAULT 'never_synced',
  revision INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (revision >= 1)
);

CREATE TABLE provider_library_mirror_items (
  project_id TEXT NOT NULL REFERENCES project_provider_links(project_id),
  provider_asset_id TEXT NOT NULL,
  media_kind TEXT NOT NULL,
  label TEXT NOT NULL,
  canonical_media_url TEXT,
  local_asset_id TEXT,
  provenance TEXT NOT NULL,
  observed_at TEXT NOT NULL,
  PRIMARY KEY (project_id, provider_asset_id)
);

CREATE INDEX provider_library_mirror_project
  ON provider_library_mirror_items(project_id, observed_at DESC, provider_asset_id);

CREATE TABLE external_managed_assets (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  reference_id TEXT NOT NULL UNIQUE REFERENCES koc_references(id),
  sha256 TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  source_name TEXT NOT NULL,
  label TEXT NOT NULL,
  internal_relative_path TEXT NOT NULL,
  created_at TEXT NOT NULL,
  CHECK (size_bytes > 0)
);

CREATE INDEX external_managed_assets_project
  ON external_managed_assets(project_id, created_at DESC, id);
