-- M07 wave 1. Local rendering is independent of generation and paid action state.
CREATE TABLE studio_render_specs (
  spec_digest TEXT PRIMARY KEY CHECK(length(spec_digest)=64 AND spec_digest NOT GLOB '*[^0-9a-f]*'),
  project_id TEXT NOT NULL REFERENCES projects(id),
  workspace_id TEXT NOT NULL REFERENCES studio_edit_workspaces(id),
  owner_id TEXT NOT NULL REFERENCES studio_edit_owners(id),
  content_id TEXT NOT NULL REFERENCES studio_workspace_content_items(id),
  assembly_id TEXT NOT NULL, assembly_revision INTEGER NOT NULL CHECK(assembly_revision>=1),
  timeline_id TEXT NOT NULL, timeline_revision INTEGER NOT NULL CHECK(timeline_revision>=1),
  output_role TEXT NOT NULL CHECK(output_role IN ('muxed','video_only','audio_bed','dialogue_key')),
  spec_json TEXT NOT NULL CHECK(json_valid(spec_json) AND json_type(spec_json)='object'),
  created_at TEXT NOT NULL,
  UNIQUE(project_id,spec_digest),
  FOREIGN KEY(assembly_id,assembly_revision,timeline_id,timeline_revision)
    REFERENCES studio_timeline_revisions(assembly_id,assembly_revision,timeline_id,revision)
) STRICT;
CREATE TABLE studio_render_spec_sources (
  spec_digest TEXT NOT NULL REFERENCES studio_render_specs(spec_digest),
  clip_id TEXT NOT NULL, timeline_id TEXT NOT NULL, timeline_revision INTEGER NOT NULL CHECK(timeline_revision>=1),
  segment_id TEXT NOT NULL, segment_revision INTEGER NOT NULL CHECK(segment_revision>=1),
  source_id TEXT NOT NULL, source_kind TEXT NOT NULL CHECK(source_kind IN ('generated_take','imported_media')),
  asset_digest TEXT NOT NULL CHECK(length(asset_digest)=64 AND asset_digest NOT GLOB '*[^0-9a-f]*'),
  source_json TEXT NOT NULL CHECK(json_valid(source_json)),
  PRIMARY KEY(spec_digest,clip_id),
  FOREIGN KEY(timeline_id,timeline_revision,clip_id) REFERENCES studio_timeline_revision_sources(timeline_id,timeline_revision,clip_id),
  FOREIGN KEY(segment_id,segment_revision,source_id,asset_digest) REFERENCES studio_segment_revisions(segment_id,revision,source_id,asset_digest),
  FOREIGN KEY(source_id,source_kind) REFERENCES studio_editor_sources(id,kind)
) STRICT;
CREATE TABLE studio_transition_verifications (
  id TEXT PRIMARY KEY, preset_id TEXT NOT NULL, preset_version INTEGER NOT NULL CHECK(preset_version>=1),
  parameters_json TEXT NOT NULL CHECK(json_valid(parameters_json)), fixture_suite TEXT NOT NULL,
  compiler_digest TEXT NOT NULL CHECK(length(compiler_digest)=64), configuration_digest TEXT NOT NULL CHECK(length(configuration_digest)=64),
  toolchain_digest TEXT NOT NULL CHECK(length(toolchain_digest)=64),
  result_json TEXT NOT NULL CHECK(json_valid(result_json)), preview_asset_id TEXT REFERENCES studio_derived_assets(id),
  created_at TEXT NOT NULL
) STRICT;
CREATE TABLE studio_render_jobs (
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), spec_digest TEXT NOT NULL,
  owner_id TEXT NOT NULL REFERENCES studio_edit_owners(id),
  purpose TEXT NOT NULL CHECK(purpose IN ('final','preview','part')),
  export_name TEXT NOT NULL CHECK(length(export_name) BETWEEN 1 AND 1024),
  state TEXT NOT NULL CHECK(state IN ('queued','rendering','validating','completed','cancelled','failed')),
  cancel_requested INTEGER NOT NULL DEFAULT 0 CHECK(cancel_requested IN (0,1)),
  interruption_count INTEGER NOT NULL DEFAULT 0 CHECK(interruption_count>=0),
  progress_frame INTEGER NOT NULL DEFAULT 0 CHECK(progress_frame>=0), safe_error_code TEXT,
  revision INTEGER NOT NULL CHECK(revision>=1), created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  UNIQUE(project_id,spec_digest,purpose),
  FOREIGN KEY(project_id,spec_digest) REFERENCES studio_render_specs(project_id,spec_digest)
) STRICT;
CREATE TABLE studio_render_attempts (
  id TEXT PRIMARY KEY, render_job_id TEXT NOT NULL REFERENCES studio_render_jobs(id),
  ordinal INTEGER NOT NULL CHECK(ordinal>=1), lease_epoch INTEGER NOT NULL CHECK(lease_epoch>=1),
  state TEXT NOT NULL CHECK(state IN ('rendering','validating','completed','cancelled','failed','interrupted')),
  safe_error_code TEXT, promotion_manifest_json TEXT CHECK(promotion_manifest_json IS NULL OR json_valid(promotion_manifest_json)),
  revision INTEGER NOT NULL CHECK(revision>=1), created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  UNIQUE(render_job_id,ordinal), UNIQUE(id,render_job_id)
) STRICT;
CREATE TABLE studio_render_leases (
  render_job_id TEXT PRIMARY KEY REFERENCES studio_render_jobs(id), owner TEXT NOT NULL,
  epoch INTEGER NOT NULL CHECK(epoch>=1), heartbeat_at TEXT NOT NULL, expires_at TEXT NOT NULL
) STRICT;
CREATE TABLE studio_render_events (
  id TEXT PRIMARY KEY, render_job_id TEXT NOT NULL REFERENCES studio_render_jobs(id),
  attempt_id TEXT REFERENCES studio_render_attempts(id),
  kind TEXT NOT NULL CHECK(kind IN ('queued','rendering','progress','validating','completed','cancel_requested','cancelled','failed','interrupted','retry')),
  payload_json TEXT NOT NULL CHECK(json_valid(payload_json)), created_at TEXT NOT NULL
) STRICT;
CREATE TABLE studio_derived_assets (
  id TEXT PRIMARY KEY, render_job_id TEXT NOT NULL REFERENCES studio_render_jobs(id),
  spec_digest TEXT NOT NULL REFERENCES studio_render_specs(spec_digest),
  workspace_id TEXT NOT NULL REFERENCES studio_edit_workspaces(id), owner_id TEXT NOT NULL REFERENCES studio_edit_owners(id),
  project_id TEXT NOT NULL REFERENCES projects(id), content_id TEXT NOT NULL REFERENCES studio_workspace_content_items(id),
  output_role TEXT NOT NULL CHECK(output_role IN ('muxed','video_only','audio_bed','dialogue_key')),
  mime_type TEXT NOT NULL CHECK(mime_type IN ('video/mp4','audio/wav')),
  sha256 TEXT NOT NULL CHECK(length(sha256)=64 AND sha256 NOT GLOB '*[^0-9a-f]*'),
  size_bytes INTEGER NOT NULL CHECK(size_bytes>0),
  internal_relative_path TEXT NOT NULL CHECK(length(internal_relative_path) BETWEEN 1 AND 256 AND internal_relative_path NOT LIKE '%..%' AND internal_relative_path NOT LIKE '/%' AND instr(internal_relative_path,':')=0 AND instr(internal_relative_path,char(92))=0),
  created_at TEXT NOT NULL, UNIQUE(render_job_id,output_role)
) STRICT;
CREATE TABLE studio_derived_asset_sources (
  derived_asset_id TEXT NOT NULL REFERENCES studio_derived_assets(id), use_id TEXT NOT NULL,
  source_kind TEXT NOT NULL CHECK(source_kind IN ('generated_take','imported_media','derived_asset')),
  generated_asset_id TEXT REFERENCES assets(id), imported_asset_id TEXT REFERENCES studio_imported_assets(id),
  source_derived_asset_id TEXT REFERENCES studio_derived_assets(id),
  segment_id TEXT, segment_revision INTEGER CHECK(segment_revision>=1),
  source_json TEXT NOT NULL CHECK(json_valid(source_json)),
  PRIMARY KEY(derived_asset_id,use_id),
  FOREIGN KEY(segment_id,segment_revision) REFERENCES studio_segment_revisions(segment_id,revision),
  CHECK((segment_id IS NULL)=(segment_revision IS NULL)),
  CHECK((source_kind='generated_take' AND generated_asset_id IS NOT NULL AND imported_asset_id IS NULL AND source_derived_asset_id IS NULL)
    OR (source_kind='imported_media' AND generated_asset_id IS NULL AND imported_asset_id IS NOT NULL AND source_derived_asset_id IS NULL)
    OR (source_kind='derived_asset' AND generated_asset_id IS NULL AND imported_asset_id IS NULL AND source_derived_asset_id IS NOT NULL)),
  CHECK(source_derived_asset_id IS NULL OR source_derived_asset_id<>derived_asset_id)
) STRICT;
CREATE TABLE studio_render_exports (
  id TEXT PRIMARY KEY, asset_id TEXT NOT NULL REFERENCES studio_derived_assets(id),
  destination_revision INTEGER NOT NULL CHECK(destination_revision>=1), destination_folder TEXT,
  relative_path TEXT NOT NULL CHECK(length(relative_path) BETWEEN 1 AND 1024),
  expected_sha256 TEXT NOT NULL CHECK(length(expected_sha256)=64 AND expected_sha256 NOT GLOB '*[^0-9a-f]*'),
  expected_size_bytes INTEGER NOT NULL CHECK(expected_size_bytes>0),
  state TEXT NOT NULL CHECK(state IN ('pending','copying','exported','failed')),
  safe_error_code TEXT, revision INTEGER NOT NULL CHECK(revision>=1), created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  UNIQUE(asset_id,destination_revision)
) STRICT;
CREATE TRIGGER studio_render_specs_immutable_update BEFORE UPDATE ON studio_render_specs BEGIN SELECT RAISE(ABORT,'immutable render spec'); END;
CREATE TRIGGER studio_render_job_name_immutable BEFORE UPDATE OF export_name ON studio_render_jobs WHEN NEW.export_name<>OLD.export_name BEGIN SELECT RAISE(ABORT,'immutable render name'); END;
CREATE TRIGGER studio_render_specs_immutable_delete BEFORE DELETE ON studio_render_specs BEGIN SELECT RAISE(ABORT,'immutable render spec'); END;
CREATE TRIGGER studio_render_spec_sources_immutable_update BEFORE UPDATE ON studio_render_spec_sources BEGIN SELECT RAISE(ABORT,'immutable render source'); END;
CREATE TRIGGER studio_render_spec_sources_immutable_delete BEFORE DELETE ON studio_render_spec_sources BEGIN SELECT RAISE(ABORT,'immutable render source'); END;
CREATE TRIGGER studio_derived_assets_immutable_update BEFORE UPDATE ON studio_derived_assets BEGIN SELECT RAISE(ABORT,'immutable derived asset'); END;
CREATE TRIGGER studio_derived_assets_immutable_delete BEFORE DELETE ON studio_derived_assets BEGIN SELECT RAISE(ABORT,'immutable derived asset'); END;
CREATE TRIGGER studio_derived_asset_sources_immutable_update BEFORE UPDATE ON studio_derived_asset_sources BEGIN SELECT RAISE(ABORT,'immutable derived source'); END;
CREATE TRIGGER studio_derived_asset_sources_immutable_delete BEFORE DELETE ON studio_derived_asset_sources BEGIN SELECT RAISE(ABORT,'immutable derived source'); END;
CREATE TRIGGER studio_render_events_immutable_update BEFORE UPDATE ON studio_render_events BEGIN SELECT RAISE(ABORT,'immutable render event'); END;
CREATE TRIGGER studio_render_events_immutable_delete BEFORE DELETE ON studio_render_events BEGIN SELECT RAISE(ABORT,'immutable render event'); END;
