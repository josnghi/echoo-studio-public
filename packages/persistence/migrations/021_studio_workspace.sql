-- M06-1: product-workspace state above the existing execution engine.
-- The M05 execution, approval, provider, result, and asset ownership tables are not rewritten.

CREATE TABLE studio_project_metadata (
  project_id TEXT PRIMARY KEY REFERENCES projects(id),
  description TEXT NOT NULL DEFAULT '',
  compatibility_profile_id TEXT NOT NULL REFERENCES koc_channel_profiles(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

INSERT INTO studio_project_metadata (
  project_id, description, compatibility_profile_id, created_at, updated_at
)
SELECT p.id, '', i.channel_profile_id, p.created_at, p.updated_at
  FROM projects p
  JOIN studio_project_identity i ON i.project_id = p.id;

CREATE TABLE studio_project_characters (
  project_id TEXT NOT NULL REFERENCES projects(id),
  character_id TEXT NOT NULL REFERENCES studio_characters(id),
  canonical_reference_id TEXT NOT NULL REFERENCES koc_references(id),
  is_main INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  PRIMARY KEY (project_id, character_id),
  UNIQUE (project_id, canonical_reference_id),
  CHECK (is_main IN (0, 1))
);

CREATE UNIQUE INDEX studio_project_one_main_character
  ON studio_project_characters(project_id) WHERE is_main = 1;

INSERT INTO studio_project_characters (
  project_id, character_id, canonical_reference_id, is_main, created_at
)
SELECT project_id, character_id, canonical_reference_id, 1, created_at
  FROM studio_project_identity;

-- The M06 table pointed at studio_project_identity, which incorrectly made a channel and character
-- a prerequisite for content. This additive replacement points at the real workspace identity.
CREATE TABLE studio_workspace_content_items (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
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

INSERT INTO studio_workspace_content_items
SELECT * FROM studio_content_items;

CREATE INDEX studio_workspace_content_project
  ON studio_workspace_content_items(project_id, content_date DESC, created_at DESC, id);

CREATE TABLE studio_content_formats (
  content_id TEXT PRIMARY KEY REFERENCES studio_workspace_content_items(id),
  media_kind TEXT NOT NULL,
  aspect TEXT NOT NULL,
  duration TEXT,
  resolution TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (media_kind IN ('image', 'video'))
);

INSERT INTO studio_content_formats (
  content_id, media_kind, aspect, duration, resolution, created_at, updated_at
)
SELECT x.id, x.content_kind, COALESCE(i.target_format, '9:16'),
       CASE WHEN x.content_kind = 'video' THEN '8s' ELSE NULL END,
       CASE WHEN x.content_kind = 'video' THEN '720p' ELSE NULL END,
       x.created_at, x.updated_at
  FROM studio_content_items x
  LEFT JOIN studio_project_identity i ON i.project_id = x.project_id;

CREATE TABLE studio_scene_characters (
  content_id TEXT NOT NULL REFERENCES studio_workspace_content_items(id),
  scene_order INTEGER NOT NULL,
  character_id TEXT NOT NULL REFERENCES studio_characters(id),
  created_at TEXT NOT NULL,
  PRIMARY KEY (content_id, scene_order, character_id),
  CHECK (scene_order >= 1)
);

CREATE TABLE studio_workspace_generation_links (
  content_id TEXT NOT NULL REFERENCES studio_workspace_content_items(id),
  job_id TEXT NOT NULL UNIQUE REFERENCES jobs(id),
  scene_order INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (content_id, job_id),
  CHECK (scene_order >= 1)
);

INSERT INTO studio_workspace_generation_links
SELECT * FROM studio_content_generation_links;

CREATE INDEX studio_workspace_generation_scene
  ON studio_workspace_generation_links(content_id, scene_order, created_at, job_id);

-- The byte-bearing asset remains global. A library row is only a project-scoped link to it.
CREATE TABLE studio_project_library_items (
  project_id TEXT NOT NULL REFERENCES projects(id),
  asset_id TEXT NOT NULL,
  asset_origin TEXT NOT NULL,
  label TEXT NOT NULL,
  kind TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (project_id, asset_id),
  CHECK (asset_origin IN ('external', 'generated'))
);

INSERT INTO studio_project_library_items (
  project_id, asset_id, asset_origin, label, kind, created_at
)
SELECT project_id, id, 'external', label, 'character', created_at
  FROM external_managed_assets;

CREATE INDEX studio_project_library_project
  ON studio_project_library_items(project_id, created_at DESC, asset_id);
