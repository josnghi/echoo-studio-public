-- M07 1a-i. Additive editor identities; no generation rows or historical migrations change.
-- Cyclic, deferred FKs make source/provenance and head/revision creation atomic at COMMIT.
CREATE TABLE studio_edit_workspace_kinds (kind TEXT PRIMARY KEY) STRICT;
INSERT INTO studio_edit_workspace_kinds VALUES ('project');
CREATE TABLE studio_edit_workspaces (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL REFERENCES studio_edit_workspace_kinds(kind),
  project_binding_id TEXT,
  revision INTEGER NOT NULL CHECK (revision >= 1), archived_at TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  UNIQUE(id, kind),
  CHECK((kind = 'project' AND project_binding_id IS NOT NULL AND project_binding_id = id) OR (kind <> 'project' AND project_binding_id IS NULL)),
  FOREIGN KEY(project_binding_id) REFERENCES studio_edit_project_workspaces(workspace_id) DEFERRABLE INITIALLY DEFERRED
) STRICT;
CREATE TABLE studio_edit_project_workspaces (
  workspace_id TEXT PRIMARY KEY, kind TEXT NOT NULL DEFAULT 'project' CHECK (kind = 'project'),
  project_id TEXT NOT NULL UNIQUE REFERENCES projects(id),
  FOREIGN KEY(workspace_id, kind) REFERENCES studio_edit_workspaces(id, kind)
) STRICT;
CREATE TABLE studio_edit_owner_kinds (kind TEXT PRIMARY KEY) STRICT;
INSERT INTO studio_edit_owner_kinds VALUES ('content');
CREATE TABLE studio_edit_owners (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES studio_edit_workspaces(id),
  kind TEXT NOT NULL REFERENCES studio_edit_owner_kinds(kind),
  content_binding_id TEXT,
  active_assembly_id TEXT,
  revision INTEGER NOT NULL CHECK (revision >= 1), archived_at TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  UNIQUE(id, kind), UNIQUE(id, workspace_id),
  CHECK((kind = 'content' AND content_binding_id IS NOT NULL AND content_binding_id = id) OR (kind <> 'content' AND content_binding_id IS NULL)),
  FOREIGN KEY(content_binding_id) REFERENCES studio_edit_content_owners(owner_id) DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY(active_assembly_id, id) REFERENCES studio_assemblies(id, owner_id) DEFERRABLE INITIALLY DEFERRED
) STRICT;
CREATE TABLE studio_edit_content_owners (
  owner_id TEXT PRIMARY KEY, kind TEXT NOT NULL DEFAULT 'content' CHECK(kind = 'content'),
  content_id TEXT NOT NULL REFERENCES studio_workspace_content_items(id),
  scope TEXT NOT NULL CHECK(scope IN ('shot', 'scene', 'film')),
  scene_order INTEGER CHECK(scene_order >= 1), stored_shot_id TEXT REFERENCES studio_shots(shot_id),
  canonical_discriminator TEXT NOT NULL,
  FOREIGN KEY(owner_id, kind) REFERENCES studio_edit_owners(id, kind),
  FOREIGN KEY(content_id, scene_order) REFERENCES studio_scene_creative_details(content_id, scene_order),
  CHECK((scope = 'film' AND scene_order IS NULL AND stored_shot_id IS NULL AND canonical_discriminator = 'film')
    OR (scope = 'scene' AND scene_order IS NOT NULL AND stored_shot_id IS NULL AND canonical_discriminator = 'scene')
    OR (scope = 'shot' AND scene_order IS NOT NULL AND
       ((stored_shot_id IS NULL AND canonical_discriminator = 'legacy_primary')
         OR (stored_shot_id IS NOT NULL AND canonical_discriminator = stored_shot_id))))
) STRICT;
CREATE UNIQUE INDEX studio_edit_content_owner_scene_unique
  ON studio_edit_content_owners(content_id, scope, scene_order, canonical_discriminator) WHERE scene_order IS NOT NULL;
CREATE UNIQUE INDEX studio_edit_content_owner_film_unique
  ON studio_edit_content_owners(content_id) WHERE scope = 'film';

CREATE TABLE studio_editor_sources (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES studio_edit_workspaces(id),
  kind TEXT NOT NULL CHECK(kind IN ('generated_take', 'imported_media')),
  sha256 TEXT NOT NULL CHECK(length(sha256) = 64 AND sha256 NOT GLOB '*[^0-9a-f]*'),
  media_kind TEXT NOT NULL CHECK(media_kind IN ('video', 'audio')),
  generated_binding_id TEXT, imported_binding_id TEXT, created_at TEXT NOT NULL,
  UNIQUE(id, kind), UNIQUE(id, sha256), UNIQUE(id, workspace_id),
  CHECK((kind = 'generated_take' AND media_kind = 'video' AND generated_binding_id = id AND generated_binding_id IS NOT NULL AND imported_binding_id IS NULL)
    OR (kind = 'imported_media' AND imported_binding_id = id AND imported_binding_id IS NOT NULL AND generated_binding_id IS NULL)),
  FOREIGN KEY(generated_binding_id) REFERENCES studio_editor_generated_sources(source_id) DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY(imported_binding_id) REFERENCES studio_editor_imported_sources(source_id) DEFERRABLE INITIALLY DEFERRED
) STRICT;
CREATE TABLE studio_editor_generated_sources (
  source_id TEXT PRIMARY KEY, kind TEXT NOT NULL DEFAULT 'generated_take' CHECK(kind = 'generated_take'),
  asset_id TEXT NOT NULL UNIQUE REFERENCES assets(id), result_id TEXT NOT NULL REFERENCES provider_results(id),
  owner_id TEXT NOT NULL REFERENCES studio_edit_owners(id),
  FOREIGN KEY(source_id, kind) REFERENCES studio_editor_sources(id, kind)
) STRICT;
CREATE TABLE studio_imported_assets (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES studio_edit_workspaces(id),
  media_kind TEXT NOT NULL CHECK(media_kind IN ('audio', 'video')),
  mime_type TEXT NOT NULL CHECK((media_kind = 'audio' AND mime_type IN ('audio/wav', 'audio/mpeg', 'audio/mp4')) OR (media_kind = 'video' AND mime_type IN ('video/mp4', 'video/webm'))),
  size_bytes INTEGER NOT NULL CHECK(size_bytes > 0),
  sha256 TEXT NOT NULL CHECK(length(sha256) = 64 AND sha256 NOT GLOB '*[^0-9a-f]*'),
  internal_relative_path TEXT NOT NULL CHECK(length(internal_relative_path) BETWEEN 1 AND 256 AND internal_relative_path NOT LIKE '%..%' AND internal_relative_path NOT LIKE '/%' AND instr(internal_relative_path, ':') = 0 AND instr(internal_relative_path, char(92)) = 0),
  original_basename TEXT NOT NULL CHECK(length(original_basename) BETWEEN 1 AND 128 AND instr(original_basename, '/') = 0 AND instr(original_basename, char(92)) = 0 AND instr(original_basename, ':') = 0),
  provenance_json TEXT NOT NULL CHECK(json_valid(provenance_json) AND json_type(provenance_json) = 'object'),
  revision INTEGER NOT NULL CHECK(revision >= 1), archived_at TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  UNIQUE(id, sha256), UNIQUE(id, workspace_id)
) STRICT;
CREATE TABLE studio_editor_imported_sources (
  source_id TEXT PRIMARY KEY, kind TEXT NOT NULL DEFAULT 'imported_media' CHECK(kind = 'imported_media'),
  imported_asset_id TEXT NOT NULL UNIQUE REFERENCES studio_imported_assets(id),
  FOREIGN KEY(source_id, kind) REFERENCES studio_editor_sources(id, kind)
) STRICT;
CREATE TABLE studio_import_content_bindings (
  source_id TEXT NOT NULL REFERENCES studio_editor_imported_sources(source_id),
  content_id TEXT NOT NULL REFERENCES studio_workspace_content_items(id),
  PRIMARY KEY(source_id, content_id)
) STRICT;
CREATE TABLE studio_import_receipts (
  request_id TEXT PRIMARY KEY REFERENCES studio_edit_receipts(command_id) DEFERRABLE INITIALLY DEFERRED,
  request_digest TEXT NOT NULL CHECK(length(request_digest) = 64 AND request_digest NOT GLOB '*[^0-9a-f]*'),
  source_id TEXT NOT NULL UNIQUE REFERENCES studio_editor_imported_sources(source_id),
  imported_asset_id TEXT NOT NULL REFERENCES studio_imported_assets(id),
  response_json TEXT NOT NULL CHECK(json_valid(response_json) AND json_type(response_json) = 'object'), created_at TEXT NOT NULL
  ,FOREIGN KEY(request_id, request_digest) REFERENCES studio_edit_receipts(command_id, request_digest) DEFERRABLE INITIALLY DEFERRED
) STRICT;
CREATE TABLE studio_take_choices (
  owner_id TEXT PRIMARY KEY REFERENCES studio_edit_content_owners(owner_id),
  asset_id TEXT NOT NULL REFERENCES assets(id),
  revision INTEGER NOT NULL CHECK(revision >= 1), archived_at TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
) STRICT;
CREATE TABLE studio_media_probes (
  source_id TEXT NOT NULL, probe_profile_digest TEXT NOT NULL,
  source_digest TEXT NOT NULL, result_digest TEXT NOT NULL, tool_digest TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('supported', 'unsupported')),
  evidence_kind TEXT NOT NULL CHECK(evidence_kind IN ('trusted_fixture', 'ffprobe')),
  document_json TEXT NOT NULL CHECK(json_valid(document_json) AND json_type(document_json) = 'object'),
  created_at TEXT NOT NULL,
  PRIMARY KEY(source_id, probe_profile_digest), UNIQUE(source_id, probe_profile_digest, source_digest),
  FOREIGN KEY(source_id, source_digest) REFERENCES studio_editor_sources(id, sha256),
  CHECK(length(probe_profile_digest) = 64 AND probe_profile_digest NOT GLOB '*[^0-9a-f]*'),
  CHECK(length(result_digest) = 64 AND result_digest NOT GLOB '*[^0-9a-f]*'),
  CHECK(length(tool_digest) = 64 AND tool_digest NOT GLOB '*[^0-9a-f]*')
) STRICT;
CREATE TABLE studio_segments (
  id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES studio_edit_owners(id),
  revision INTEGER NOT NULL CHECK(revision >= 1), archived_at TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  FOREIGN KEY(id, revision) REFERENCES studio_segment_revisions(segment_id, revision) DEFERRABLE INITIALLY DEFERRED
) STRICT;
CREATE TABLE studio_segment_revisions (
  segment_id TEXT NOT NULL REFERENCES studio_segments(id), revision INTEGER NOT NULL CHECK(revision >= 1),
  source_id TEXT NOT NULL, probe_profile_digest TEXT NOT NULL, asset_digest TEXT NOT NULL,
  in_pts INTEGER NOT NULL CHECK(in_pts >= 0), out_pts INTEGER NOT NULL,
  timebase_num INTEGER NOT NULL CHECK(timebase_num > 0), timebase_den INTEGER NOT NULL CHECK(timebase_den > 0),
  streams_json TEXT NOT NULL CHECK(json_valid(streams_json) AND json_type(streams_json) = 'array' AND json_array_length(streams_json) BETWEEN 1 AND 16),
  created_at TEXT NOT NULL, PRIMARY KEY(segment_id, revision),
  UNIQUE(segment_id, revision, source_id, asset_digest),
  FOREIGN KEY(source_id, probe_profile_digest, asset_digest) REFERENCES studio_media_probes(source_id, probe_profile_digest, source_digest),
  CHECK(in_pts < out_pts)
) STRICT;
CREATE TABLE studio_assemblies (
  id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES studio_edit_owners(id),
  title TEXT NOT NULL CHECK(length(trim(title)) BETWEEN 1 AND 256), ordinal INTEGER NOT NULL CHECK(ordinal >= 1),
  revision INTEGER NOT NULL CHECK(revision >= 1), archived_at TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  UNIQUE(owner_id, ordinal), UNIQUE(id, owner_id)
) STRICT;
CREATE TABLE studio_timelines (
  id TEXT PRIMARY KEY, assembly_id TEXT NOT NULL UNIQUE REFERENCES studio_assemblies(id),
  revision INTEGER NOT NULL CHECK(revision >= 1), history_cursor_id TEXT,
  archived_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  UNIQUE(id, assembly_id),
  FOREIGN KEY(id, revision) REFERENCES studio_timeline_revisions(timeline_id, revision) DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY(history_cursor_id, id) REFERENCES studio_edit_history(id, timeline_id) DEFERRABLE INITIALLY DEFERRED
) STRICT;
CREATE TABLE studio_timeline_revisions (
  timeline_id TEXT NOT NULL, revision INTEGER NOT NULL CHECK(revision >= 1),
  assembly_id TEXT NOT NULL, assembly_revision INTEGER NOT NULL CHECK(assembly_revision >= 1),
  document_json TEXT NOT NULL CHECK(json_valid(document_json) AND json_type(document_json) = 'object' AND json_extract(document_json, '$.schemaVersion') IS 1 AND length(CAST(document_json AS BLOB)) <= 1048576),
  document_digest TEXT NOT NULL CHECK(length(document_digest) = 64 AND document_digest NOT GLOB '*[^0-9a-f]*'),
  created_at TEXT NOT NULL,
  PRIMARY KEY(timeline_id, revision), UNIQUE(assembly_id, assembly_revision, timeline_id, revision),
  FOREIGN KEY(timeline_id, assembly_id) REFERENCES studio_timelines(id, assembly_id)
) STRICT;
CREATE TABLE studio_timeline_revision_sources (
  timeline_id TEXT NOT NULL, timeline_revision INTEGER NOT NULL, clip_id TEXT NOT NULL,
  segment_id TEXT NOT NULL, segment_revision INTEGER NOT NULL, source_id TEXT NOT NULL,
  source_kind TEXT NOT NULL CHECK(source_kind IN ('generated_take', 'imported_media')), asset_digest TEXT NOT NULL,
  PRIMARY KEY(timeline_id, timeline_revision, clip_id),
  FOREIGN KEY(timeline_id, timeline_revision) REFERENCES studio_timeline_revisions(timeline_id, revision),
  FOREIGN KEY(segment_id, segment_revision, source_id, asset_digest) REFERENCES studio_segment_revisions(segment_id, revision, source_id, asset_digest),
  FOREIGN KEY(source_id, source_kind) REFERENCES studio_editor_sources(id, kind)
) STRICT;
CREATE TABLE studio_assembly_revision_origins (
  timeline_id TEXT NOT NULL, timeline_revision INTEGER NOT NULL, composition_group_id TEXT NOT NULL,
  child_assembly_id TEXT NOT NULL, child_assembly_revision INTEGER NOT NULL,
  child_timeline_id TEXT NOT NULL, child_timeline_revision INTEGER NOT NULL,
  mapping_json TEXT NOT NULL CHECK(json_valid(mapping_json) AND json_type(mapping_json) = 'object'),
  PRIMARY KEY(timeline_id, timeline_revision, composition_group_id),
  FOREIGN KEY(timeline_id, timeline_revision) REFERENCES studio_timeline_revisions(timeline_id, revision),
  FOREIGN KEY(child_assembly_id, child_assembly_revision, child_timeline_id, child_timeline_revision)
    REFERENCES studio_timeline_revisions(assembly_id, assembly_revision, timeline_id, revision),
  CHECK(timeline_id <> child_timeline_id)
) STRICT;
-- Globally unique command id is also the separate root-creation receipt namespace. Root receipts
-- have no timeline. This does not reuse paid client_requests or invent a timeline for an import.
CREATE TABLE studio_edit_receipts (
  command_id TEXT PRIMARY KEY, request_digest TEXT NOT NULL CHECK(length(request_digest) = 64 AND request_digest NOT GLOB '*[^0-9a-f]*'),
  receipt_kind TEXT NOT NULL CHECK(receipt_kind IN ('creation', 'root', 'edit')),
  target_kind TEXT NOT NULL CHECK(target_kind IN ('workspace','owner','generatedSource','importFixture','importMedia','importedMedia','takeChoice','segment','assembly','timeline','review','promotion','edit')),
  target_id TEXT NOT NULL, actor_kind TEXT NOT NULL CHECK(actor_kind IN ('person', 'fixture', 'workflow')),
  timeline_id TEXT REFERENCES studio_timelines(id), before_revision INTEGER, result_revision INTEGER NOT NULL CHECK(result_revision >= 1),
  response_json TEXT NOT NULL CHECK(json_valid(response_json) AND json_type(response_json) = 'object'),
  created_at TEXT NOT NULL, UNIQUE(timeline_id, command_id), UNIQUE(command_id, request_digest),
  UNIQUE(command_id, timeline_id, before_revision, result_revision),
  FOREIGN KEY(timeline_id, before_revision) REFERENCES studio_timeline_revisions(timeline_id, revision),
  FOREIGN KEY(timeline_id, result_revision) REFERENCES studio_timeline_revisions(timeline_id, revision),
  CHECK((receipt_kind = 'creation' AND timeline_id IS NULL AND before_revision IS NULL AND result_revision = 1 AND target_kind <> 'edit') OR
    (receipt_kind = 'root' AND timeline_id IS NULL AND before_revision IS NOT NULL AND before_revision >= 0 AND result_revision > before_revision AND target_kind <> 'edit') OR
    (receipt_kind = 'edit' AND timeline_id IS NOT NULL AND before_revision IS NOT NULL AND before_revision >= 1 AND result_revision > before_revision AND target_kind = 'edit'))
) STRICT;
CREATE TABLE studio_edit_history (
  id TEXT PRIMARY KEY, timeline_id TEXT NOT NULL, parent_id TEXT, branch_id TEXT NOT NULL,
  before_revision INTEGER NOT NULL CHECK(before_revision >= 1), after_revision INTEGER NOT NULL CHECK(after_revision > before_revision),
  command_id TEXT NOT NULL UNIQUE REFERENCES studio_edit_receipts(command_id), created_at TEXT NOT NULL,
  UNIQUE(id, timeline_id),
  FOREIGN KEY(parent_id, timeline_id) REFERENCES studio_edit_history(id, timeline_id),
  FOREIGN KEY(timeline_id, before_revision) REFERENCES studio_timeline_revisions(timeline_id, revision),
  FOREIGN KEY(timeline_id, after_revision) REFERENCES studio_timeline_revisions(timeline_id, revision),
  FOREIGN KEY(command_id, timeline_id, before_revision, after_revision)
    REFERENCES studio_edit_receipts(command_id, timeline_id, before_revision, result_revision),
  CHECK(parent_id IS NULL OR parent_id <> id)
) STRICT;

CREATE TRIGGER studio_edit_content_owners_scope BEFORE INSERT ON studio_edit_content_owners
WHEN NOT EXISTS(SELECT 1 FROM studio_edit_owners o JOIN studio_edit_project_workspaces w ON w.workspace_id = o.workspace_id
 JOIN studio_workspace_content_items c ON c.project_id = w.project_id WHERE o.id = NEW.owner_id AND c.id = NEW.content_id)
 OR (NEW.stored_shot_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM studio_shots s WHERE s.shot_id = NEW.stored_shot_id AND s.content_id = NEW.content_id AND s.scene_order = NEW.scene_order AND s.is_primary = 0))
BEGIN SELECT RAISE(ABORT, 'EDITOR_SCOPE_MISMATCH'); END;
CREATE TRIGGER studio_editor_generated_sources_match BEFORE INSERT ON studio_editor_generated_sources
WHEN NOT EXISTS(SELECT 1 FROM studio_editor_sources s JOIN assets a ON a.id = NEW.asset_id
 JOIN provider_results r ON r.id = NEW.result_id AND r.asset_id = a.id AND r.job_id = a.job_id
 JOIN studio_edit_owners o ON o.id = NEW.owner_id AND o.workspace_id = s.workspace_id
 WHERE s.id = NEW.source_id AND s.sha256 = a.sha256 AND a.mime_type LIKE 'video/%' AND r.variant = 'original'
 AND NOT EXISTS(SELECT 1 FROM acquisition_corrections q WHERE q.asset_id = a.id))
BEGIN SELECT RAISE(ABORT, 'EDITOR_SOURCE_UNAVAILABLE'); END;
CREATE TRIGGER studio_editor_imported_sources_match BEFORE INSERT ON studio_editor_imported_sources
WHEN NOT EXISTS(SELECT 1 FROM studio_editor_sources s JOIN studio_imported_assets a ON a.id = NEW.imported_asset_id
 WHERE s.id = NEW.source_id AND s.sha256 = a.sha256 AND s.workspace_id = a.workspace_id AND s.media_kind = a.media_kind)
BEGIN SELECT RAISE(ABORT, 'EDITOR_SCOPE_MISMATCH'); END;
CREATE TRIGGER studio_import_content_bindings_scope BEFORE INSERT ON studio_import_content_bindings
WHEN NOT EXISTS(SELECT 1 FROM studio_editor_sources s JOIN studio_edit_project_workspaces w ON w.workspace_id = s.workspace_id
 JOIN studio_workspace_content_items c ON c.project_id = w.project_id WHERE s.id = NEW.source_id AND c.id = NEW.content_id)
BEGIN SELECT RAISE(ABORT, 'EDITOR_SCOPE_MISMATCH'); END;
CREATE TRIGGER studio_take_choices_scope BEFORE INSERT ON studio_take_choices
WHEN NOT EXISTS(SELECT 1 FROM studio_edit_content_owners WHERE owner_id = NEW.owner_id AND scope = 'shot')
BEGIN SELECT RAISE(ABORT, 'EDITOR_SCOPE_MISMATCH'); END;

CREATE TRIGGER studio_edit_project_workspaces_no_update BEFORE UPDATE ON studio_edit_project_workspaces
BEGIN SELECT RAISE(ABORT, 'EDITOR_IMMUTABLE'); END;
CREATE TRIGGER studio_edit_project_workspaces_no_delete BEFORE DELETE ON studio_edit_project_workspaces
BEGIN SELECT RAISE(ABORT, 'EDITOR_IMMUTABLE'); END;
CREATE TRIGGER studio_edit_content_owners_no_update BEFORE UPDATE ON studio_edit_content_owners
BEGIN SELECT RAISE(ABORT, 'EDITOR_IMMUTABLE'); END;
CREATE TRIGGER studio_edit_content_owners_no_delete BEFORE DELETE ON studio_edit_content_owners
BEGIN SELECT RAISE(ABORT, 'EDITOR_IMMUTABLE'); END;
CREATE TRIGGER studio_editor_sources_no_update BEFORE UPDATE ON studio_editor_sources
BEGIN SELECT RAISE(ABORT, 'EDITOR_IMMUTABLE'); END;
CREATE TRIGGER studio_editor_sources_no_delete BEFORE DELETE ON studio_editor_sources
BEGIN SELECT RAISE(ABORT, 'EDITOR_IMMUTABLE'); END;
CREATE TRIGGER studio_editor_generated_sources_no_update BEFORE UPDATE ON studio_editor_generated_sources
BEGIN SELECT RAISE(ABORT, 'EDITOR_IMMUTABLE'); END;
CREATE TRIGGER studio_editor_generated_sources_no_delete BEFORE DELETE ON studio_editor_generated_sources
BEGIN SELECT RAISE(ABORT, 'EDITOR_IMMUTABLE'); END;
CREATE TRIGGER studio_editor_imported_sources_no_update BEFORE UPDATE ON studio_editor_imported_sources
BEGIN SELECT RAISE(ABORT, 'EDITOR_IMMUTABLE'); END;
CREATE TRIGGER studio_editor_imported_sources_no_delete BEFORE DELETE ON studio_editor_imported_sources
BEGIN SELECT RAISE(ABORT, 'EDITOR_IMMUTABLE'); END;
CREATE TRIGGER studio_import_content_bindings_no_update BEFORE UPDATE ON studio_import_content_bindings
BEGIN SELECT RAISE(ABORT, 'EDITOR_IMMUTABLE'); END;
CREATE TRIGGER studio_import_content_bindings_no_delete BEFORE DELETE ON studio_import_content_bindings
BEGIN SELECT RAISE(ABORT, 'EDITOR_IMMUTABLE'); END;
CREATE TRIGGER studio_import_receipts_no_update BEFORE UPDATE ON studio_import_receipts
BEGIN SELECT RAISE(ABORT, 'EDITOR_IMMUTABLE'); END;
CREATE TRIGGER studio_import_receipts_no_delete BEFORE DELETE ON studio_import_receipts
BEGIN SELECT RAISE(ABORT, 'EDITOR_IMMUTABLE'); END;
CREATE TRIGGER studio_media_probes_no_update BEFORE UPDATE ON studio_media_probes
BEGIN SELECT RAISE(ABORT, 'EDITOR_IMMUTABLE'); END;
CREATE TRIGGER studio_media_probes_no_delete BEFORE DELETE ON studio_media_probes
BEGIN SELECT RAISE(ABORT, 'EDITOR_IMMUTABLE'); END;
CREATE TRIGGER studio_segment_revisions_no_update BEFORE UPDATE ON studio_segment_revisions
BEGIN SELECT RAISE(ABORT, 'EDITOR_IMMUTABLE'); END;
CREATE TRIGGER studio_segment_revisions_no_delete BEFORE DELETE ON studio_segment_revisions
BEGIN SELECT RAISE(ABORT, 'EDITOR_IMMUTABLE'); END;
CREATE TRIGGER studio_timeline_revisions_no_update BEFORE UPDATE ON studio_timeline_revisions
BEGIN SELECT RAISE(ABORT, 'EDITOR_IMMUTABLE'); END;
CREATE TRIGGER studio_timeline_revisions_no_delete BEFORE DELETE ON studio_timeline_revisions
BEGIN SELECT RAISE(ABORT, 'EDITOR_IMMUTABLE'); END;
CREATE TRIGGER studio_timeline_revision_sources_no_update BEFORE UPDATE ON studio_timeline_revision_sources
BEGIN SELECT RAISE(ABORT, 'EDITOR_IMMUTABLE'); END;
CREATE TRIGGER studio_timeline_revision_sources_no_delete BEFORE DELETE ON studio_timeline_revision_sources
BEGIN SELECT RAISE(ABORT, 'EDITOR_IMMUTABLE'); END;
CREATE TRIGGER studio_assembly_revision_origins_no_update BEFORE UPDATE ON studio_assembly_revision_origins
BEGIN SELECT RAISE(ABORT, 'EDITOR_IMMUTABLE'); END;
CREATE TRIGGER studio_assembly_revision_origins_no_delete BEFORE DELETE ON studio_assembly_revision_origins
BEGIN SELECT RAISE(ABORT, 'EDITOR_IMMUTABLE'); END;
CREATE TRIGGER studio_edit_receipts_no_update BEFORE UPDATE ON studio_edit_receipts
BEGIN SELECT RAISE(ABORT, 'EDITOR_IMMUTABLE'); END;
CREATE TRIGGER studio_edit_receipts_no_delete BEFORE DELETE ON studio_edit_receipts
BEGIN SELECT RAISE(ABORT, 'EDITOR_IMMUTABLE'); END;
CREATE TRIGGER studio_edit_history_no_update BEFORE UPDATE ON studio_edit_history
BEGIN SELECT RAISE(ABORT, 'EDITOR_IMMUTABLE'); END;
CREATE TRIGGER studio_edit_history_no_delete BEFORE DELETE ON studio_edit_history
BEGIN SELECT RAISE(ABORT, 'EDITOR_IMMUTABLE'); END;
CREATE TRIGGER studio_assemblies_monotonic BEFORE UPDATE ON studio_assemblies
WHEN NEW.id IS NOT OLD.id OR NEW.owner_id IS NOT OLD.owner_id OR NEW.created_at <> OLD.created_at OR NEW.updated_at < OLD.updated_at OR NEW.revision <> OLD.revision + 1
BEGIN SELECT RAISE(ABORT, 'EDITOR_REVISION_CONFLICT'); END;
CREATE TRIGGER studio_assemblies_no_delete BEFORE DELETE ON studio_assemblies
BEGIN SELECT RAISE(ABORT, 'EDITOR_IMMUTABLE'); END;
CREATE TRIGGER studio_edit_owners_monotonic BEFORE UPDATE ON studio_edit_owners
WHEN NEW.id IS NOT OLD.id OR NEW.workspace_id IS NOT OLD.workspace_id OR NEW.kind IS NOT OLD.kind OR NEW.created_at <> OLD.created_at OR NEW.updated_at < OLD.updated_at OR NEW.revision <> OLD.revision + 1
BEGIN SELECT RAISE(ABORT, 'EDITOR_REVISION_CONFLICT'); END;
CREATE TRIGGER studio_edit_owners_no_delete BEFORE DELETE ON studio_edit_owners
BEGIN SELECT RAISE(ABORT, 'EDITOR_IMMUTABLE'); END;
CREATE TRIGGER studio_edit_workspaces_monotonic BEFORE UPDATE ON studio_edit_workspaces
WHEN NEW.id IS NOT OLD.id OR NEW.kind IS NOT OLD.kind OR NEW.created_at <> OLD.created_at OR NEW.updated_at < OLD.updated_at OR NEW.revision <> OLD.revision + 1
BEGIN SELECT RAISE(ABORT, 'EDITOR_REVISION_CONFLICT'); END;
CREATE TRIGGER studio_edit_workspaces_no_delete BEFORE DELETE ON studio_edit_workspaces
BEGIN SELECT RAISE(ABORT, 'EDITOR_IMMUTABLE'); END;
CREATE TRIGGER studio_imported_assets_monotonic BEFORE UPDATE ON studio_imported_assets
WHEN NEW.id IS NOT OLD.id OR NEW.workspace_id IS NOT OLD.workspace_id OR NEW.media_kind IS NOT OLD.media_kind OR NEW.mime_type IS NOT OLD.mime_type OR NEW.size_bytes IS NOT OLD.size_bytes OR NEW.sha256 IS NOT OLD.sha256 OR NEW.internal_relative_path IS NOT OLD.internal_relative_path OR NEW.original_basename IS NOT OLD.original_basename OR NEW.provenance_json IS NOT OLD.provenance_json OR NEW.created_at <> OLD.created_at OR NEW.updated_at < OLD.updated_at OR NEW.revision <> OLD.revision + 1
BEGIN SELECT RAISE(ABORT, 'EDITOR_REVISION_CONFLICT'); END;
CREATE TRIGGER studio_imported_assets_no_delete BEFORE DELETE ON studio_imported_assets
BEGIN SELECT RAISE(ABORT, 'EDITOR_IMMUTABLE'); END;
CREATE TRIGGER studio_segments_monotonic BEFORE UPDATE ON studio_segments
WHEN NEW.id IS NOT OLD.id OR NEW.owner_id IS NOT OLD.owner_id OR NEW.created_at <> OLD.created_at OR NEW.updated_at < OLD.updated_at OR NEW.revision <> OLD.revision + 1
BEGIN SELECT RAISE(ABORT, 'EDITOR_REVISION_CONFLICT'); END;
CREATE TRIGGER studio_segments_no_delete BEFORE DELETE ON studio_segments
BEGIN SELECT RAISE(ABORT, 'EDITOR_IMMUTABLE'); END;
CREATE TRIGGER studio_take_choices_monotonic BEFORE UPDATE ON studio_take_choices
WHEN NEW.owner_id IS NOT OLD.owner_id OR NEW.created_at <> OLD.created_at OR NEW.updated_at < OLD.updated_at OR NEW.revision <> OLD.revision + 1
BEGIN SELECT RAISE(ABORT, 'EDITOR_REVISION_CONFLICT'); END;
CREATE TRIGGER studio_take_choices_no_delete BEFORE DELETE ON studio_take_choices
BEGIN SELECT RAISE(ABORT, 'EDITOR_IMMUTABLE'); END;
CREATE TRIGGER studio_timelines_monotonic BEFORE UPDATE ON studio_timelines
WHEN NEW.id IS NOT OLD.id OR NEW.assembly_id IS NOT OLD.assembly_id OR NEW.created_at <> OLD.created_at OR NEW.updated_at < OLD.updated_at OR NEW.revision <> OLD.revision + 1
BEGIN SELECT RAISE(ABORT, 'EDITOR_REVISION_CONFLICT'); END;
CREATE TRIGGER studio_timelines_no_delete BEFORE DELETE ON studio_timelines
BEGIN SELECT RAISE(ABORT, 'EDITOR_IMMUTABLE'); END;

-- Shared resolved-shot semantics: targets win, link-only legacy jobs fall back to their scene;
-- an explicitly named primary and a null target both denote legacy_primary, never position 1.
CREATE TRIGGER studio_editor_generated_sources_eligible_insert BEFORE INSERT ON studio_editor_generated_sources
WHEN NOT EXISTS(SELECT 1 FROM assets a JOIN provider_results r ON r.asset_id=a.id AND r.job_id=a.job_id AND r.variant='original'
 JOIN provider_candidates c ON c.provider_result_id=r.id AND c.disposition='completed'
 JOIN studio_edit_content_owners o ON o.owner_id=NEW.owner_id
 LEFT JOIN studio_generation_targets t ON t.job_id=a.job_id
 LEFT JOIN studio_workspace_generation_links l ON l.job_id=a.job_id AND t.job_id IS NULL
 LEFT JOIN studio_shots s ON s.shot_id=t.shot_id
 WHERE a.id=NEW.asset_id AND a.mime_type LIKE 'video/%'
 AND NOT EXISTS(SELECT 1 FROM acquisition_corrections q WHERE q.asset_id=a.id)
 AND (t.job_id IS NULL OR t.target_kind IN ('storyboard','content_result'))
 AND o.content_id=coalesce(t.content_id,l.content_id)
 AND (o.scope='film' OR o.scene_order=coalesce(t.scene_order,l.scene_order))
 AND (o.scope<>'shot' OR o.canonical_discriminator=CASE WHEN s.is_primary=0 THEN s.shot_id ELSE 'legacy_primary' END))
BEGIN SELECT RAISE(ABORT, 'EDITOR_TAKE_NOT_FROM_SHOT'); END;

CREATE TRIGGER studio_take_choices_eligible_insert BEFORE INSERT ON studio_take_choices
WHEN NOT EXISTS(SELECT 1 FROM assets a JOIN provider_results r ON r.asset_id=a.id AND r.job_id=a.job_id AND r.variant='original'
 JOIN provider_candidates c ON c.provider_result_id=r.id AND c.disposition='completed'
 JOIN studio_edit_content_owners o ON o.owner_id=NEW.owner_id
 LEFT JOIN studio_generation_targets t ON t.job_id=a.job_id
 LEFT JOIN studio_workspace_generation_links l ON l.job_id=a.job_id AND t.job_id IS NULL
 LEFT JOIN studio_shots s ON s.shot_id=t.shot_id
 WHERE a.id=NEW.asset_id AND a.mime_type LIKE 'video/%'
 AND NOT EXISTS(SELECT 1 FROM acquisition_corrections q WHERE q.asset_id=a.id)
 AND (t.job_id IS NULL OR t.target_kind IN ('storyboard','content_result'))
 AND o.content_id=coalesce(t.content_id,l.content_id)
 AND (o.scope='film' OR o.scene_order=coalesce(t.scene_order,l.scene_order))
 AND (o.scope<>'shot' OR o.canonical_discriminator=CASE WHEN s.is_primary=0 THEN s.shot_id ELSE 'legacy_primary' END))
BEGIN SELECT RAISE(ABORT, 'EDITOR_TAKE_NOT_FROM_SHOT'); END;

CREATE TRIGGER studio_take_choices_eligible_update BEFORE UPDATE ON studio_take_choices
WHEN NOT EXISTS(SELECT 1 FROM assets a JOIN provider_results r ON r.asset_id=a.id AND r.job_id=a.job_id AND r.variant='original'
 JOIN provider_candidates c ON c.provider_result_id=r.id AND c.disposition='completed'
 JOIN studio_edit_content_owners o ON o.owner_id=NEW.owner_id
 LEFT JOIN studio_generation_targets t ON t.job_id=a.job_id
 LEFT JOIN studio_workspace_generation_links l ON l.job_id=a.job_id AND t.job_id IS NULL
 LEFT JOIN studio_shots s ON s.shot_id=t.shot_id
 WHERE a.id=NEW.asset_id AND a.mime_type LIKE 'video/%'
 AND NOT EXISTS(SELECT 1 FROM acquisition_corrections q WHERE q.asset_id=a.id)
 AND (t.job_id IS NULL OR t.target_kind IN ('storyboard','content_result'))
 AND o.content_id=coalesce(t.content_id,l.content_id)
 AND (o.scope='film' OR o.scene_order=coalesce(t.scene_order,l.scene_order))
 AND (o.scope<>'shot' OR o.canonical_discriminator=CASE WHEN s.is_primary=0 THEN s.shot_id ELSE 'legacy_primary' END))
BEGIN SELECT RAISE(ABORT, 'EDITOR_TAKE_NOT_FROM_SHOT'); END;
CREATE TRIGGER studio_segment_revisions_bounds BEFORE INSERT ON studio_segment_revisions
WHEN EXISTS(SELECT 1 FROM studio_media_probes p, json_each(NEW.streams_json) selected
 WHERE p.source_id=NEW.source_id AND p.probe_profile_digest=NEW.probe_profile_digest
 AND (p.status <> 'supported' OR selected.type <> 'integer' OR selected.value < 0 OR NOT EXISTS(
  SELECT 1 FROM json_each(p.document_json, '$.streams') stream
  WHERE json_extract(stream.value,'$.index')=selected.value
   AND json_extract(stream.value,'$.durationEvidence') IN ('fixture_verified','probe_verified')
   AND (json_extract(stream.value,'$.timebase.num') <> NEW.timebase_num
     OR json_extract(stream.value,'$.timebase.den') <> NEW.timebase_den
     OR CAST(json_extract(stream.value,'$.endPTS') AS INTEGER)>=NEW.out_pts))))
BEGIN SELECT RAISE(ABORT, 'EDITOR_RANGE_INVALID'); END;
