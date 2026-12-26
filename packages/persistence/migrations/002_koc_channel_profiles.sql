CREATE TABLE koc_channel_profiles (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  contract_version INTEGER NOT NULL,
  profile_name TEXT NOT NULL,
  platform TEXT NOT NULL DEFAULT 'TikTok',
  language TEXT NOT NULL DEFAULT 'vi',
  aspect_ratio TEXT NOT NULL DEFAULT '9:16',
  speaking_voice TEXT NOT NULL DEFAULT '',
  target_audience TEXT NOT NULL DEFAULT '',
  channel_topics_json TEXT NOT NULL DEFAULT '[]',
  tone TEXT NOT NULL DEFAULT '',
  call_to_action TEXT NOT NULL DEFAULT '',
  brand_rules_json TEXT NOT NULL DEFAULT '[]',
  prohibited_claims_json TEXT NOT NULL DEFAULT '[]',
  revision INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (project_id, profile_name)
);

CREATE INDEX koc_channel_profiles_project_created
  ON koc_channel_profiles (project_id, created_at DESC, id DESC);
