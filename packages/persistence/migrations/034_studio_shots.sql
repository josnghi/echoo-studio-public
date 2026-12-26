-- M06-2a: a scene may be split into shots. Additive: no existing table is re-keyed or rebuilt, and
-- no existing row is written. A scene with no row here is a scene with one implicit shot.
--
-- `revision` is the optimistic-concurrency counter of the row: reorder, archive and restore may move
-- it. `content_revision` moves only when a generation-relevant field changes (visual description,
-- duration, camera, dialogue, voice-over, on-screen text, storyboard prompt, generation notes), so a
-- Retry can tell "the shot was edited" from "the shot was moved" (Amendment A02 §2).

CREATE TABLE studio_shots (
  shot_id TEXT PRIMARY KEY,
  content_id TEXT NOT NULL,
  scene_order INTEGER NOT NULL,
  shot_order INTEGER,                 -- display position among active shots; NULL iff archived
  is_primary INTEGER NOT NULL,
  duration_seconds INTEGER NOT NULL,
  visual_description TEXT NOT NULL,
  camera TEXT NOT NULL DEFAULT '',
  dialogue TEXT NOT NULL DEFAULT '',
  voice_over TEXT NOT NULL DEFAULT '',
  on_screen_text TEXT NOT NULL DEFAULT '',
  storyboard_prompt TEXT NOT NULL DEFAULT '',
  generation_notes TEXT NOT NULL DEFAULT '',
  duration_compatibility TEXT NOT NULL DEFAULT 'unknown',
  archived_at TEXT,
  revision INTEGER NOT NULL DEFAULT 1,
  content_revision INTEGER NOT NULL DEFAULT 1 CHECK (content_revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (content_id, scene_order)
    REFERENCES studio_scene_creative_details(content_id, scene_order),
  CHECK (scene_order >= 1),
  CHECK (shot_order IS NULL OR shot_order >= 1),
  CHECK (is_primary IN (0, 1)),
  CHECK (duration_seconds BETWEEN 1 AND 86400),
  CHECK (length(trim(visual_description)) > 0),
  CHECK (duration_compatibility IN ('compatible', 'unsupported', 'unknown')),
  CHECK ((archived_at IS NULL) = (shot_order IS NOT NULL)),
  CHECK (revision >= 1)
);

-- At most one primary per scene, and no two active shots in one position.
CREATE UNIQUE INDEX studio_shots_one_primary
  ON studio_shots(content_id, scene_order) WHERE is_primary = 1;
CREATE UNIQUE INDEX studio_shots_position
  ON studio_shots(content_id, scene_order, shot_order) WHERE shot_order IS NOT NULL;

-- Identity never moves: a shot cannot change scene, id, or primacy after it is written.
CREATE TRIGGER studio_shots_identity_immutable
BEFORE UPDATE ON studio_shots
WHEN NEW.shot_id IS NOT OLD.shot_id OR NEW.content_id IS NOT OLD.content_id
  OR NEW.scene_order IS NOT OLD.scene_order OR NEW.is_primary IS NOT OLD.is_primary
BEGIN SELECT RAISE(ABORT, 'STUDIO_SHOT_IDENTITY_IMMUTABLE'); END;

-- The primary is written first: a non-primary shot cannot exist in a scene without one.
CREATE TRIGGER studio_shots_primary_first
BEFORE INSERT ON studio_shots
WHEN NEW.is_primary = 0 AND NOT EXISTS (
  SELECT 1 FROM studio_shots WHERE content_id = NEW.content_id
     AND scene_order = NEW.scene_order AND is_primary = 1)
BEGIN SELECT RAISE(ABORT, 'STUDIO_SHOT_PRIMARY_REQUIRED'); END;

-- A non-primary shot's frame. The primary's frame is the scene's existing row.
CREATE TABLE studio_shot_frames (
  shot_id TEXT PRIMARY KEY REFERENCES studio_shots(shot_id),
  asset_id TEXT NOT NULL REFERENCES assets(id),
  provider_id TEXT NOT NULL,
  model TEXT NOT NULL,
  created_at TEXT NOT NULL,
  chosen_by TEXT NOT NULL,           -- no default, as 026 established
  job_id TEXT REFERENCES jobs(id),
  CHECK (chosen_by IN ('generation', 'person'))
);

-- A non-primary shot's saved generation configuration. The primary's drafts are the scene's rows.
CREATE TABLE studio_shot_generation_drafts (
  shot_id TEXT NOT NULL REFERENCES studio_shots(shot_id),
  target_kind TEXT NOT NULL CHECK (target_kind IN ('storyboard', 'content_result')),
  configuration_json TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (shot_id, target_kind)
);

CREATE TRIGGER studio_shot_frames_not_primary
BEFORE INSERT ON studio_shot_frames
WHEN (SELECT is_primary FROM studio_shots WHERE shot_id = NEW.shot_id) = 1
BEGIN SELECT RAISE(ABORT, 'STUDIO_SHOT_PRIMARY_USES_SCENE_FRAME'); END;

CREATE TRIGGER studio_shot_drafts_not_primary
BEFORE INSERT ON studio_shot_generation_drafts
WHEN (SELECT is_primary FROM studio_shots WHERE shot_id = NEW.shot_id) = 1
BEGIN SELECT RAISE(ABORT, 'STUDIO_SHOT_PRIMARY_USES_SCENE_DRAFT'); END;

-- Which shot a generation was for. NULL on every existing row and on every new row of an implicit
-- scene: it means the scene's primary (or implicit) shot. Never backfilled.
ALTER TABLE studio_generation_targets ADD COLUMN shot_id TEXT REFERENCES studio_shots(shot_id);

-- The `content_revision` of the shot the target resolved to when the job was created. Written for
-- every target that resolves to an explicit shot, the primary included; NULL for an implicit scene
-- and on every existing row. Never backfilled.
ALTER TABLE studio_generation_targets ADD COLUMN shot_content_revision INTEGER;

CREATE INDEX studio_generation_targets_shot
  ON studio_generation_targets(shot_id, created_at, job_id);

-- A target's shot belongs to the target's own scene, is not archived, and never changes.
CREATE TRIGGER studio_generation_targets_shot_scene
BEFORE INSERT ON studio_generation_targets
WHEN NEW.shot_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM studio_shots s WHERE s.shot_id = NEW.shot_id
     AND s.content_id = NEW.content_id AND s.scene_order = NEW.scene_order
     AND s.archived_at IS NULL
     AND NEW.target_kind IN ('storyboard', 'content_result'))
BEGIN SELECT RAISE(ABORT, 'STUDIO_SHOT_TARGET_CONFLICT'); END;

CREATE TRIGGER studio_generation_targets_shot_immutable
BEFORE UPDATE OF shot_id, shot_content_revision ON studio_generation_targets
BEGIN SELECT RAISE(ABORT, 'STUDIO_SHOT_TARGET_IMMUTABLE'); END;
