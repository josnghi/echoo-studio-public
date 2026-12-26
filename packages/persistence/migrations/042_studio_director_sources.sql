-- Verified import bytes only. Sidecars and downstream plans remain recomputed.
CREATE TABLE studio_director_sources (
  content_id TEXT NOT NULL REFERENCES studio_workspace_content_items(id)
    CHECK(length(content_id) BETWEEN 1 AND 128),
  script_id TEXT NOT NULL REFERENCES koc_scripts(id)
    CHECK(length(script_id) BETWEEN 1 AND 128),
  script_revision INTEGER NOT NULL CHECK(script_revision BETWEEN 2 AND 9007199254740991),
  strategy TEXT NOT NULL CHECK(strategy IN ('replace', 'append')),
  scene_order_offset INTEGER NOT NULL CHECK(scene_order_offset BETWEEN 0 AND 100),
  source_digest TEXT NOT NULL
    CHECK(length(source_digest) = 64 AND source_digest NOT GLOB '*[^0-9a-f]*'),
  source_text TEXT NOT NULL CHECK(length(CAST(source_text AS BLOB)) BETWEEN 1 AND 262144),
  byte_length INTEGER NOT NULL
    CHECK(byte_length BETWEEN 1 AND 262144 AND byte_length = length(CAST(source_text AS BLOB))),
  created_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ', created_at) IS created_at),
  UNIQUE(content_id, script_revision),
  CHECK(strategy <> 'replace' OR scene_order_offset = 0)
) STRICT;
