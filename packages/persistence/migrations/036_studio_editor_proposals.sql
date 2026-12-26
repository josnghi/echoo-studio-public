-- Additive proposal persistence. 001-035 and their runner remain immutable.
CREATE TABLE studio_edit_proposals (
  id TEXT PRIMARY KEY,
  digest TEXT NOT NULL CHECK(length(digest)=64 AND digest NOT GLOB '*[^0-9a-f]*'),
  producer_kind TEXT NOT NULL, producer_name TEXT NOT NULL,
  producer_version INTEGER NOT NULL CHECK(producer_version>=1),
  basis TEXT NOT NULL CHECK(basis IN ('technical','semantic')),
  content_id TEXT NOT NULL REFERENCES studio_workspace_content_items(id),
  assembly_id TEXT NOT NULL, assembly_revision INTEGER NOT NULL,
  timeline_id TEXT NOT NULL, timeline_revision INTEGER NOT NULL,
  document_digest TEXT NOT NULL CHECK(length(document_digest)=64 AND document_digest NOT GLOB '*[^0-9a-f]*'),
  profile_id TEXT NOT NULL, profile_version INTEGER NOT NULL CHECK(profile_version>=1),
  profile_digest TEXT NOT NULL CHECK(length(profile_digest)=64 AND profile_digest NOT GLOB '*[^0-9a-f]*'),
  document_json TEXT NOT NULL CHECK(json_valid(document_json) AND json_type(document_json)='object'
    AND json_extract(document_json,'$.schemaVersion') IS 1 AND length(CAST(document_json AS BLOB))<=1048576),
  workflow_run_id TEXT CHECK(workflow_run_id IS NULL OR length(workflow_run_id) BETWEEN 1 AND 128),
  workflow_item_id TEXT CHECK(workflow_item_id IS NULL OR length(workflow_item_id) BETWEEN 1 AND 128),
  origin_proposal_id TEXT REFERENCES studio_edit_proposals(id),
  created_at TEXT NOT NULL,
  FOREIGN KEY(assembly_id,assembly_revision,timeline_id,timeline_revision)
    REFERENCES studio_timeline_revisions(assembly_id,assembly_revision,timeline_id,revision),
  CHECK(origin_proposal_id IS NULL OR origin_proposal_id<>id)
) STRICT;
CREATE TABLE studio_proposal_reviews (
  proposal_id TEXT PRIMARY KEY REFERENCES studio_edit_proposals(id),
  revision INTEGER NOT NULL CHECK(revision>=1),
  state TEXT NOT NULL CHECK(state IN ('pending','modified','rejected','applied')),
  actor_kind TEXT NOT NULL CHECK(actor_kind IN ('person','fixture','workflow')),
  receipt_id TEXT NOT NULL REFERENCES studio_edit_receipts(command_id) DEFERRABLE INITIALLY DEFERRED,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
) STRICT;
CREATE TABLE studio_proposal_applications (
  proposal_id TEXT PRIMARY KEY REFERENCES studio_edit_proposals(id),
  receipt_id TEXT NOT NULL UNIQUE REFERENCES studio_edit_receipts(command_id),
  policy_id TEXT NOT NULL, policy_version INTEGER NOT NULL CHECK(policy_version>=1),
  policy_digest TEXT NOT NULL CHECK(length(policy_digest)=64 AND policy_digest NOT GLOB '*[^0-9a-f]*'),
  created_at TEXT NOT NULL
) STRICT;
CREATE TRIGGER studio_edit_proposals_no_update BEFORE UPDATE ON studio_edit_proposals
BEGIN SELECT RAISE(ABORT,'EDITOR_IMMUTABLE'); END;
CREATE TRIGGER studio_edit_proposals_no_delete BEFORE DELETE ON studio_edit_proposals
BEGIN SELECT RAISE(ABORT,'EDITOR_IMMUTABLE'); END;
CREATE TRIGGER studio_proposal_applications_no_update BEFORE UPDATE ON studio_proposal_applications
BEGIN SELECT RAISE(ABORT,'EDITOR_IMMUTABLE'); END;
CREATE TRIGGER studio_proposal_applications_no_delete BEFORE DELETE ON studio_proposal_applications
BEGIN SELECT RAISE(ABORT,'EDITOR_IMMUTABLE'); END;
CREATE TRIGGER studio_proposal_reviews_no_delete BEFORE DELETE ON studio_proposal_reviews
BEGIN SELECT RAISE(ABORT,'EDITOR_IMMUTABLE'); END;
CREATE TRIGGER studio_proposal_reviews_monotonic BEFORE UPDATE ON studio_proposal_reviews
WHEN NEW.proposal_id IS NOT OLD.proposal_id OR NEW.created_at<>OLD.created_at
  OR NEW.updated_at<OLD.updated_at OR NEW.revision<>OLD.revision+1
  OR OLD.state<>'pending' OR NEW.state='pending'
BEGIN SELECT RAISE(ABORT,'EDITOR_REVISION_CONFLICT'); END;
CREATE TRIGGER studio_proposal_applications_edit_receipt BEFORE INSERT ON studio_proposal_applications
WHEN NOT EXISTS(SELECT 1 FROM studio_edit_receipts r JOIN studio_edit_proposals p ON p.id=NEW.proposal_id
  WHERE r.command_id=NEW.receipt_id AND r.receipt_kind='edit' AND r.timeline_id=p.timeline_id
    AND r.before_revision=p.timeline_revision)
BEGIN SELECT RAISE(ABORT,'EDITOR_PROPOSAL_INVALID'); END;
CREATE TRIGGER studio_edit_proposals_target BEFORE INSERT ON studio_edit_proposals
WHEN NOT EXISTS(SELECT 1 FROM studio_timeline_revisions r JOIN studio_assemblies a ON a.id=r.assembly_id
  JOIN studio_edit_content_owners o ON o.owner_id=a.owner_id
  WHERE r.timeline_id=NEW.timeline_id AND r.revision=NEW.timeline_revision
    AND r.assembly_id=NEW.assembly_id AND r.assembly_revision=NEW.assembly_revision
    AND r.document_digest=NEW.document_digest AND o.content_id=NEW.content_id)
BEGIN SELECT RAISE(ABORT,'EDITOR_PROPOSAL_INVALID'); END;

-- Exact cross-timebase upper-bound check, only when BOTH cross-products stay INTEGER.
-- SQLite promotes overflowing multiplication to REAL: those cases are deliberately not SQL
-- evidence. The application checks all ranges using BigInt and exact tick conversion.
-- Keep the original 035 trigger intact, including its supported-stream checks.
CREATE TRIGGER studio_segment_revisions_exact_bounds BEFORE INSERT ON studio_segment_revisions
WHEN EXISTS(SELECT 1 FROM studio_media_probes p, json_each(NEW.streams_json) selected,
  json_each(p.document_json,'$.streams') stream
  WHERE p.source_id=NEW.source_id AND p.probe_profile_digest=NEW.probe_profile_digest
    AND json_extract(stream.value,'$.index')=selected.value
    AND typeof(json_extract(stream.value,'$.timebase.num'))='integer'
    AND typeof(json_extract(stream.value,'$.timebase.den'))='integer'
    AND json_extract(stream.value,'$.timebase.num')>0 AND json_extract(stream.value,'$.timebase.den')>0
    AND json_extract(stream.value,'$.endPTS') NOT GLOB '*[^0-9]*'
    AND length(json_extract(stream.value,'$.endPTS')) BETWEEN 1 AND 19
    AND (length(json_extract(stream.value,'$.endPTS'))<19 OR json_extract(stream.value,'$.endPTS')<='9223372036854775807')
    AND CASE WHEN typeof(NEW.out_pts*NEW.timebase_num*json_extract(stream.value,'$.timebase.den'))='integer'
      AND typeof(CAST(json_extract(stream.value,'$.endPTS') AS INTEGER)*json_extract(stream.value,'$.timebase.num')*NEW.timebase_den)='integer'
      THEN NEW.out_pts*NEW.timebase_num*json_extract(stream.value,'$.timebase.den')>
        CAST(json_extract(stream.value,'$.endPTS') AS INTEGER)*json_extract(stream.value,'$.timebase.num')*NEW.timebase_den
      ELSE 0 END)
BEGIN SELECT RAISE(ABORT,'EDITOR_RANGE_INVALID'); END;
