-- Additive Film pins. Legacy flat Film revisions remain legal and unchanged.
CREATE TABLE studio_film_revision_refs (
  timeline_id TEXT NOT NULL,
  timeline_revision INTEGER NOT NULL,
  ref_id TEXT NOT NULL,
  ordinal INTEGER NOT NULL CHECK(ordinal >= 0),
  start_frame INTEGER NOT NULL CHECK(start_frame >= 0),
  scene_assembly_id TEXT NOT NULL,
  scene_assembly_revision INTEGER NOT NULL CHECK(scene_assembly_revision >= 1),
  scene_timeline_id TEXT NOT NULL,
  scene_timeline_revision INTEGER NOT NULL CHECK(scene_timeline_revision >= 1),
  PRIMARY KEY(timeline_id, timeline_revision, ref_id),
  UNIQUE(timeline_id, timeline_revision, ordinal),
  CHECK(timeline_id <> scene_timeline_id),
  FOREIGN KEY(timeline_id, timeline_revision) REFERENCES studio_timeline_revisions(timeline_id, revision),
  FOREIGN KEY(scene_assembly_id, scene_assembly_revision, scene_timeline_id, scene_timeline_revision)
    REFERENCES studio_timeline_revisions(assembly_id, assembly_revision, timeline_id, revision)
) STRICT;
CREATE INDEX studio_film_scene_pin_lookup ON studio_film_revision_refs(scene_assembly_id, scene_assembly_revision, scene_timeline_id, scene_timeline_revision);
CREATE TRIGGER studio_film_revision_document_kind BEFORE INSERT ON studio_timeline_revisions
WHEN json_type(NEW.document_json, '$.documentKind') IS NOT NULL
BEGIN
  SELECT CASE WHEN json_extract(NEW.document_json, '$.documentKind') IS NOT 'film' OR NOT EXISTS (
    SELECT 1 FROM studio_assemblies a JOIN studio_edit_content_owners c ON c.owner_id=a.owner_id
    WHERE a.id=NEW.assembly_id AND c.scope='film'
  ) THEN RAISE(ABORT, 'film_document_scope') END;
END;
CREATE TRIGGER studio_film_ref_scope BEFORE INSERT ON studio_film_revision_refs
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM studio_timeline_revisions f
    JOIN studio_assemblies fa ON fa.id=f.assembly_id
    JOIN studio_edit_content_owners fc ON fc.owner_id=fa.owner_id
    JOIN studio_edit_owners fo ON fo.id=fc.owner_id
    JOIN studio_assemblies sa ON sa.id=NEW.scene_assembly_id
    JOIN studio_edit_content_owners sc ON sc.owner_id=sa.owner_id
    JOIN studio_edit_owners so ON so.id=sc.owner_id
    WHERE f.timeline_id=NEW.timeline_id AND f.revision=NEW.timeline_revision
      AND json_extract(f.document_json, '$.documentKind')='film'
      AND fc.scope='film' AND sc.scope='scene'
      AND fc.content_id=sc.content_id AND fo.workspace_id=so.workspace_id
  ) THEN RAISE(ABORT, 'film_ref_scope') END;
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM studio_timeline_revisions f, json_each(f.document_json, '$.refs') r
    WHERE f.timeline_id=NEW.timeline_id AND f.revision=NEW.timeline_revision
      AND CAST(r.key AS INTEGER)=NEW.ordinal
      AND json_extract(r.value, '$.refId') IS NEW.ref_id
      AND json_extract(r.value, '$.pin.assemblyId') IS NEW.scene_assembly_id
      AND json_extract(r.value, '$.pin.assemblyRevision') IS NEW.scene_assembly_revision
      AND json_extract(r.value, '$.pin.timelineId') IS NEW.scene_timeline_id
      AND json_extract(r.value, '$.pin.timelineRevision') IS NEW.scene_timeline_revision
      AND json_extract(r.value, '$.startFrame') IS CAST(NEW.start_frame AS TEXT)
  ) THEN RAISE(ABORT, 'film_ref_document') END;
END;
CREATE TRIGGER studio_film_refs_no_update BEFORE UPDATE ON studio_film_revision_refs
BEGIN SELECT RAISE(ABORT, 'film_refs_immutable'); END;
CREATE TRIGGER studio_film_refs_no_delete BEFORE DELETE ON studio_film_revision_refs
BEGIN SELECT RAISE(ABORT, 'film_refs_no_delete'); END;
CREATE TRIGGER studio_scene_origins_no_film BEFORE INSERT ON studio_assembly_revision_origins
WHEN EXISTS (
  SELECT 1 FROM studio_timeline_revisions r
  JOIN studio_assemblies a ON a.id=r.assembly_id
  JOIN studio_edit_content_owners c ON c.owner_id=a.owner_id
  WHERE r.timeline_id=NEW.timeline_id AND r.revision=NEW.timeline_revision AND c.scope='scene'
) AND EXISTS (
  SELECT 1 FROM studio_assemblies a JOIN studio_edit_content_owners c ON c.owner_id=a.owner_id
  WHERE a.id=NEW.child_assembly_id AND c.scope='film'
)
BEGIN SELECT RAISE(ABORT, 'film_child_cycle'); END;
CREATE TABLE studio_film_render_spec_parts (
  film_spec_digest TEXT NOT NULL REFERENCES studio_render_specs(spec_digest),
  ordinal INTEGER NOT NULL CHECK(ordinal >= 0),
  ref_id TEXT NOT NULL,
  part_role TEXT NOT NULL CHECK(part_role IN ('video_only','audio_bed','dialogue_key')),
  part_spec_digest TEXT NOT NULL REFERENCES studio_render_specs(spec_digest),
  PRIMARY KEY(film_spec_digest, ordinal)
) STRICT;
CREATE TRIGGER studio_film_parts_no_update BEFORE UPDATE ON studio_film_render_spec_parts
BEGIN SELECT RAISE(ABORT, 'film_parts_immutable'); END;
CREATE TRIGGER studio_film_parts_no_delete BEFORE DELETE ON studio_film_render_spec_parts
BEGIN SELECT RAISE(ABORT, 'film_parts_no_delete'); END;
