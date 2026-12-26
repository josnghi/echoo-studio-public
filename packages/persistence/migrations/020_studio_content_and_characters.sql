-- M06 completion: a project is one KOC; dated content items own the creative workflow.
-- Existing execution, provider, approval, and asset rows remain untouched.

CREATE TABLE studio_characters (
  id TEXT PRIMARY KEY,
  contract_version INTEGER NOT NULL DEFAULT 1,
  name TEXT NOT NULL,
  invariant_traits TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (revision >= 1)
);

CREATE TABLE studio_project_identity (
  project_id TEXT PRIMARY KEY REFERENCES projects(id),
  channel_profile_id TEXT NOT NULL REFERENCES koc_channel_profiles(id),
  character_id TEXT NOT NULL REFERENCES studio_characters(id),
  canonical_reference_id TEXT NOT NULL REFERENCES koc_references(id),
  target_format TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (revision >= 1),
  UNIQUE (project_id, channel_profile_id),
  UNIQUE (project_id, canonical_reference_id)
);

CREATE INDEX studio_project_identity_character
  ON studio_project_identity(character_id, project_id);

CREATE TABLE studio_character_looks (
  character_id TEXT NOT NULL REFERENCES studio_characters(id),
  project_id TEXT NOT NULL REFERENCES projects(id),
  reference_id TEXT NOT NULL REFERENCES koc_references(id),
  created_at TEXT NOT NULL,
  PRIMARY KEY (character_id, reference_id)
);

CREATE INDEX studio_character_looks_project
  ON studio_character_looks(project_id, character_id, created_at, reference_id);

CREATE TABLE studio_content_items (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES studio_project_identity(project_id),
  script_id TEXT NOT NULL UNIQUE REFERENCES koc_scripts(id),
  content_date TEXT NOT NULL,
  title TEXT NOT NULL,
  content_kind TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (content_kind IN ('image', 'video')),
  CHECK (revision >= 1),
  UNIQUE (project_id, content_date, title)
);

CREATE INDEX studio_content_items_project
  ON studio_content_items(project_id, content_date DESC, created_at DESC, id);

CREATE TABLE studio_content_generation_links (
  content_id TEXT NOT NULL REFERENCES studio_content_items(id),
  job_id TEXT NOT NULL UNIQUE REFERENCES jobs(id),
  scene_order INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (content_id, job_id),
  CHECK (scene_order >= 1)
);

CREATE INDEX studio_content_generation_scene
  ON studio_content_generation_links(content_id, scene_order, created_at, job_id);
