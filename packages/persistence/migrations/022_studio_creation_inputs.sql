-- M06-1B: durable creative inputs above the unchanged M05 execution truth.

CREATE TABLE studio_scene_creative_details (
  content_id TEXT NOT NULL REFERENCES studio_workspace_content_items(id),
  scene_order INTEGER NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  character_hints_json TEXT NOT NULL DEFAULT '[]',
  dialogue TEXT NOT NULL DEFAULT '',
  voice_over TEXT NOT NULL DEFAULT '',
  on_screen_text TEXT NOT NULL DEFAULT '',
  camera TEXT NOT NULL DEFAULT '',
  audio_notes TEXT NOT NULL DEFAULT '',
  storyboard_prompt TEXT NOT NULL DEFAULT '',
  generation_notes TEXT NOT NULL DEFAULT '',
  duration_compatibility TEXT NOT NULL DEFAULT 'unknown',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (content_id, scene_order),
  CHECK (scene_order >= 1),
  CHECK (duration_compatibility IN ('compatible', 'unsupported', 'unknown'))
);

CREATE TABLE studio_scene_reference_requirements (
  content_id TEXT NOT NULL,
  scene_order INTEGER NOT NULL,
  requirement_order INTEGER NOT NULL,
  requirement_type TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  resolved_reference_id TEXT REFERENCES koc_references(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (content_id, scene_order, requirement_order),
  FOREIGN KEY (content_id, scene_order)
    REFERENCES studio_scene_creative_details(content_id, scene_order),
  CHECK (scene_order >= 1),
  CHECK (requirement_order >= 1),
  CHECK (requirement_type IN ('character_look', 'product', 'location', 'style', 'other'))
);

CREATE TABLE studio_storyboard_frames (
  content_id TEXT NOT NULL,
  scene_order INTEGER NOT NULL,
  asset_id TEXT NOT NULL REFERENCES assets(id),
  provider_id TEXT NOT NULL,
  model TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (content_id, scene_order),
  FOREIGN KEY (content_id, scene_order)
    REFERENCES studio_scene_creative_details(content_id, scene_order)
);

CREATE TABLE studio_live_job_provider_projects (
  job_id TEXT PRIMARY KEY REFERENCES jobs(id),
  project_id TEXT NOT NULL REFERENCES projects(id),
  provider_id TEXT NOT NULL,
  provider_project_id TEXT NOT NULL,
  provider_project_url TEXT NOT NULL,
  provider_link_revision INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  CHECK (provider_link_revision >= 1)
);

CREATE TABLE studio_generation_targets (
  job_id TEXT PRIMARY KEY REFERENCES jobs(id),
  target_kind TEXT NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects(id),
  content_id TEXT REFERENCES studio_workspace_content_items(id),
  scene_order INTEGER,
  character_id TEXT REFERENCES studio_characters(id),
  created_at TEXT NOT NULL,
  CHECK (target_kind IN ('storyboard', 'content_result', 'character_look', 'library')),
  CHECK (scene_order IS NULL OR scene_order >= 1)
);

CREATE TABLE studio_character_look_assets (
  character_id TEXT NOT NULL REFERENCES studio_characters(id),
  project_id TEXT NOT NULL REFERENCES projects(id),
  asset_id TEXT NOT NULL REFERENCES assets(id),
  created_at TEXT NOT NULL,
  PRIMARY KEY (character_id, asset_id)
);
