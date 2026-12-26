-- PO-approved Batch 1 E2; temporary test databases only until supervised real-store gate.
CREATE TABLE generation_preparations (
  id TEXT PRIMARY KEY NOT NULL,
  record_kind TEXT NOT NULL DEFAULT 'generation' CHECK (record_kind IN ('generation', 'reference_upload')),
  client_request_id TEXT NOT NULL UNIQUE,
  request_digest TEXT NOT NULL CHECK (
    length(request_digest) = 64 AND request_digest NOT GLOB '*[^0-9a-f]*'),
  project_id TEXT NOT NULL REFERENCES projects(id),
  content_id TEXT REFERENCES studio_workspace_content_items(id),
  script_id TEXT REFERENCES koc_scripts(id),
  scene_order INTEGER CHECK (scene_order IS NULL OR (typeof(scene_order) = 'integer' AND scene_order >= 1)),
  shot_id TEXT REFERENCES studio_shots(shot_id),
  runtime_instance_id TEXT NOT NULL,
  request_json TEXT NOT NULL CHECK (
    length(request_json) BETWEEN 2 AND 65536 AND json_valid(request_json)),
  state TEXT NOT NULL CHECK (state IN (
    'queued', 'running', 'ready', 'refused', 'cancelled', 'expired', 'invalidated', 'uncertain', 'reconciled_absent')),
  cancel_requested INTEGER NOT NULL DEFAULT 0 CHECK (cancel_requested IN (0, 1)),
  claim_resource_id TEXT REFERENCES chrome_attachment_owners(resource_id),
  claim_owner TEXT,
  claim_epoch INTEGER CHECK (claim_epoch IS NULL OR
    (typeof(claim_epoch) = 'integer' AND claim_epoch >= 1)),
  started_at TEXT,
  finished_at TEXT,
  snapshot_version INTEGER CHECK (snapshot_version IS NULL OR snapshot_version = 1),
  snapshot_json TEXT CHECK (snapshot_json IS NULL OR
    (length(snapshot_json) BETWEEN 2 AND 131072 AND json_valid(snapshot_json))),
  snapshot_digest TEXT CHECK (snapshot_digest IS NULL OR
    (length(snapshot_digest) = 64 AND snapshot_digest NOT GLOB '*[^0-9a-f]*')),
  expires_at TEXT,
  reconciliation_json TEXT CHECK (reconciliation_json IS NULL OR
    (length(reconciliation_json) BETWEEN 2 AND 16384 AND json_valid(reconciliation_json))),
  reconciled_at TEXT,
  refusal_code TEXT CHECK (refusal_code IS NULL OR length(refusal_code) BETWEEN 3 AND 100),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (typeof(revision) = 'integer' AND revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (id, snapshot_digest),
  CHECK ((reconciliation_json IS NULL AND reconciled_at IS NULL)
    OR (record_kind = 'reference_upload' AND reconciliation_json IS NOT NULL AND reconciled_at IS NOT NULL)),
  CHECK ((record_kind = 'generation' AND content_id IS NOT NULL AND script_id IS NOT NULL
      AND scene_order IS NOT NULL AND state NOT IN ('uncertain', 'reconciled_absent'))
    OR (record_kind = 'reference_upload' AND content_id IS NULL AND script_id IS NULL
      AND scene_order IS NULL AND shot_id IS NULL)),
  CHECK ((claim_resource_id IS NULL AND claim_owner IS NULL AND claim_epoch IS NULL)
    OR (claim_resource_id IS NOT NULL AND claim_owner IS NOT NULL AND claim_epoch IS NOT NULL)),
  CHECK ((snapshot_version IS NULL AND snapshot_json IS NULL AND snapshot_digest IS NULL
      AND expires_at IS NULL)
    OR (snapshot_version IS NOT NULL AND snapshot_json IS NOT NULL AND snapshot_digest IS NOT NULL
      AND (expires_at IS NOT NULL OR record_kind = 'reference_upload')
      AND started_at IS NOT NULL AND finished_at IS NOT NULL)),
  CHECK (state <> 'running' OR (started_at IS NOT NULL AND claim_epoch IS NOT NULL)),
  CHECK (state <> 'ready' OR (snapshot_digest IS NOT NULL AND refusal_code IS NULL
    AND cancel_requested = 0)),
  CHECK (state NOT IN ('ready', 'refused', 'cancelled', 'expired', 'invalidated', 'uncertain', 'reconciled_absent')
    OR finished_at IS NOT NULL)
);

CREATE INDEX generation_preparations_target
  ON generation_preparations (project_id, content_id, scene_order, shot_id, created_at DESC, id);
CREATE INDEX generation_preparations_dispatch
  ON generation_preparations (state, created_at, id);
-- A global admission barrier for the one dedicated Chrome endpoint.
-- This index is not a lease: D-247 remains the sole ownership/expiry authority.
CREATE UNIQUE INDEX generation_preparations_one_running
  ON generation_preparations (record_kind) WHERE state = 'running';

-- Production mode (PO 2026-11-12): at most one usable receipt per source bytes and Flow project.
-- An unknown or failed upload does not block a later explicit Prepare from uploading again.
CREATE UNIQUE INDEX generation_preparations_upload_source
  ON generation_preparations (project_id,
    json_extract(request_json, '$.providerProjectId'),
    json_extract(request_json, '$.source.sha256'))
  WHERE record_kind = 'reference_upload' AND state = 'ready';

CREATE TRIGGER generation_preparations_upload_input
BEFORE INSERT ON generation_preparations
WHEN NEW.record_kind = 'reference_upload' AND (
  json_type(NEW.request_json, '$.providerProjectId') IS NOT 'text'
  OR json_type(NEW.request_json, '$.source.sha256') IS NOT 'text'
  OR length(json_extract(NEW.request_json, '$.providerProjectId')) NOT BETWEEN 1 AND 160
  OR length(json_extract(NEW.request_json, '$.source.sha256')) <> 64
  OR json_extract(NEW.request_json, '$.source.sha256') GLOB '*[^0-9a-f]*')
BEGIN SELECT RAISE(ABORT, 'REFERENCE_UPLOAD_INPUT_INVALID'); END;

CREATE TRIGGER generation_preparations_initial
BEFORE INSERT ON generation_preparations
WHEN NEW.state <> 'queued' OR NEW.revision <> 1 OR NEW.cancel_requested <> 0
  OR NEW.claim_resource_id IS NOT NULL OR NEW.claim_owner IS NOT NULL OR NEW.claim_epoch IS NOT NULL
  OR NEW.started_at IS NOT NULL OR NEW.finished_at IS NOT NULL
  OR NEW.snapshot_digest IS NOT NULL OR NEW.snapshot_json IS NOT NULL
  OR NEW.snapshot_version IS NOT NULL OR NEW.expires_at IS NOT NULL OR NEW.refusal_code IS NOT NULL
  OR NEW.reconciliation_json IS NOT NULL OR NEW.reconciled_at IS NOT NULL
BEGIN SELECT RAISE(ABORT, 'PREPARATION_INITIAL_STATE_INVALID'); END;

CREATE TRIGGER generation_preparations_immutable_input
BEFORE UPDATE ON generation_preparations
WHEN NEW.id IS NOT OLD.id OR NEW.record_kind IS NOT OLD.record_kind
  OR NEW.client_request_id IS NOT OLD.client_request_id
  OR NEW.request_digest IS NOT OLD.request_digest OR NEW.request_json IS NOT OLD.request_json
  OR NEW.project_id IS NOT OLD.project_id OR NEW.content_id IS NOT OLD.content_id
  OR NEW.script_id IS NOT OLD.script_id OR NEW.scene_order IS NOT OLD.scene_order
  OR NEW.shot_id IS NOT OLD.shot_id OR NEW.runtime_instance_id IS NOT OLD.runtime_instance_id
  OR NEW.created_at IS NOT OLD.created_at
  OR NEW.revision <> OLD.revision + 1 OR NEW.updated_at < OLD.updated_at
  OR NEW.cancel_requested < OLD.cancel_requested
  OR (OLD.claim_epoch IS NOT NULL AND (
    NEW.claim_resource_id IS NOT OLD.claim_resource_id OR NEW.claim_owner IS NOT OLD.claim_owner
    OR NEW.claim_epoch IS NOT OLD.claim_epoch))
  OR (OLD.reconciliation_json IS NOT NULL AND (
    NEW.reconciliation_json IS NOT OLD.reconciliation_json OR NEW.reconciled_at IS NOT OLD.reconciled_at))
  OR (OLD.started_at IS NOT NULL AND NEW.started_at IS NOT OLD.started_at)
  OR (OLD.finished_at IS NOT NULL AND NEW.finished_at IS NOT OLD.finished_at)
  OR (OLD.snapshot_digest IS NOT NULL AND (
    NEW.snapshot_version IS NOT OLD.snapshot_version OR NEW.snapshot_json IS NOT OLD.snapshot_json
    OR NEW.snapshot_digest IS NOT OLD.snapshot_digest OR NEW.expires_at IS NOT OLD.expires_at))
BEGIN SELECT RAISE(ABORT, 'PREPARATION_IMMUTABLE_OR_NON_MONOTONIC'); END;

CREATE TRIGGER generation_preparations_transitions
BEFORE UPDATE ON generation_preparations
WHEN NOT (
  (OLD.state = 'queued' AND NEW.state IN ('running', 'refused', 'cancelled', 'expired', 'invalidated'))
  OR (OLD.state = 'running' AND NEW.state IN ('ready', 'refused', 'cancelled', 'expired', 'invalidated'))
  OR (OLD.state = 'running' AND NEW.state = 'running' AND (
      (OLD.cancel_requested = 0 AND NEW.cancel_requested = 1)
      OR (OLD.refusal_code IS NULL AND NEW.refusal_code = 'PREPARATION_CLEANUP_UNCONFIRMED')))
  OR (OLD.state = 'ready' AND NEW.state IN ('cancelled', 'expired', 'invalidated'))
  OR (OLD.record_kind = 'reference_upload' AND OLD.state = 'running' AND NEW.state = 'uncertain')
  OR (OLD.record_kind = 'reference_upload' AND OLD.state = 'uncertain'
    AND NEW.state IN ('ready', 'reconciled_absent')))
BEGIN SELECT RAISE(ABORT, 'PREPARATION_STATE_TRANSITION_INVALID'); END;

CREATE TRIGGER generation_preparations_claim_fence
BEFORE UPDATE ON generation_preparations
WHEN NEW.state = 'running' AND OLD.state = 'queued' AND NOT EXISTS (
  SELECT 1 FROM chrome_attachment_owners c
  WHERE c.resource_id = NEW.claim_resource_id AND c.owner = NEW.claim_owner
    AND c.epoch = NEW.claim_epoch AND c.expires_at > NEW.updated_at)
BEGIN SELECT RAISE(ABORT, 'PREPARATION_CHROME_FENCE_LOST'); END;

CREATE TRIGGER generation_preparations_publish_once
BEFORE UPDATE ON generation_preparations
WHEN OLD.snapshot_digest IS NULL AND NEW.snapshot_digest IS NOT NULL
  AND NOT ((OLD.state = 'running' OR (OLD.record_kind = 'reference_upload'
      AND OLD.state = 'uncertain' AND NEW.reconciliation_json IS NOT NULL))
    AND NEW.state = 'ready' AND OLD.cancel_requested = 0
    AND NEW.cancel_requested = 0
    AND (NEW.record_kind = 'reference_upload' OR NEW.expires_at > NEW.finished_at))
BEGIN SELECT RAISE(ABORT, 'PREPARATION_SNAPSHOT_PUBLICATION_INVALID'); END;

CREATE TRIGGER generation_preparations_reconciliation
BEFORE UPDATE ON generation_preparations
WHEN (NEW.reconciliation_json IS NOT OLD.reconciliation_json OR NEW.reconciled_at IS NOT OLD.reconciled_at
    OR NEW.state = 'reconciled_absent' OR (OLD.state = 'uncertain' AND NEW.state = 'ready'))
  AND NOT (OLD.record_kind = 'reference_upload' AND OLD.state = 'uncertain'
    AND NEW.state IN ('ready', 'reconciled_absent') AND OLD.reconciliation_json IS NULL
    AND NEW.reconciliation_json IS NOT NULL AND NEW.reconciled_at IS NOT NULL
    AND json_extract(NEW.reconciliation_json, '$.supervision') IS 'po_attended'
    AND json_type(NEW.reconciliation_json, '$.permitId') IS 'text'
    AND length(json_extract(NEW.reconciliation_json, '$.permitId')) BETWEEN 3 AND 64
    AND json_type(NEW.reconciliation_json, '$.evidenceDigest') IS 'text'
    AND length(json_extract(NEW.reconciliation_json, '$.evidenceDigest')) = 64
    AND json_extract(NEW.reconciliation_json, '$.evidenceDigest') NOT GLOB '*[^0-9a-f]*'
    AND ((NEW.state = 'ready' AND json_extract(NEW.reconciliation_json, '$.outcome') IS 'one_settled_image'
      AND json_extract(NEW.snapshot_json, '$.provenance') IS 'reconciliation')
      OR (NEW.state = 'reconciled_absent' AND json_extract(NEW.reconciliation_json, '$.outcome') IS 'verified_absent'
        AND NEW.snapshot_json IS NULL)))
BEGIN SELECT RAISE(ABORT, 'REFERENCE_UPLOAD_SUPERVISED_RECONCILIATION_REQUIRED'); END;

CREATE TRIGGER generation_preparations_no_delete BEFORE DELETE ON generation_preparations
BEGIN SELECT RAISE(ABORT, 'PREPARATION_HISTORY_REQUIRED'); END;

ALTER TABLE approval_requests ADD COLUMN generation_preparation_id TEXT
  REFERENCES generation_preparations(id);
ALTER TABLE approval_requests ADD COLUMN generation_preparation_digest TEXT;
ALTER TABLE live_job_authorizations ADD COLUMN generation_preparation_id TEXT
  REFERENCES generation_preparations(id);
ALTER TABLE live_job_authorizations ADD COLUMN generation_preparation_digest TEXT;

CREATE UNIQUE INDEX approval_requests_one_preparation
  ON approval_requests (generation_preparation_id)
  WHERE generation_preparation_id IS NOT NULL;
CREATE UNIQUE INDEX live_job_authorizations_one_preparation
  ON live_job_authorizations (generation_preparation_id)
  WHERE generation_preparation_id IS NOT NULL;

CREATE TRIGGER approval_requests_preparation_insert
BEFORE INSERT ON approval_requests
WHEN (NEW.generation_preparation_id IS NULL) <> (NEW.generation_preparation_digest IS NULL)
  OR (NEW.generation_preparation_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM generation_preparations p
    WHERE p.id = NEW.generation_preparation_id AND p.record_kind = 'generation'
      AND p.snapshot_digest = NEW.generation_preparation_digest
      AND p.script_id = NEW.script_id AND p.state = 'ready' AND p.cancel_requested = 0
      AND p.expires_at > NEW.requested_at AND NEW.expires_at <= p.expires_at))
BEGIN SELECT RAISE(ABORT, 'APPROVAL_PREPARATION_BINDING_INVALID'); END;

CREATE TRIGGER approval_requests_preparation_immutable
BEFORE UPDATE ON approval_requests
WHEN NEW.generation_preparation_id IS NOT OLD.generation_preparation_id
  OR NEW.generation_preparation_digest IS NOT OLD.generation_preparation_digest
  OR (OLD.generation_preparation_id IS NOT NULL AND (
    NEW.script_id IS NOT OLD.script_id OR NEW.summary_json IS NOT OLD.summary_json
    OR NEW.expires_at IS NOT OLD.expires_at))
BEGIN SELECT RAISE(ABORT, 'APPROVAL_PREPARATION_BINDING_IMMUTABLE'); END;

CREATE TRIGGER live_job_authorizations_preparation_insert
BEFORE INSERT ON live_job_authorizations
WHEN (NEW.generation_preparation_id IS NULL) <> (NEW.generation_preparation_digest IS NULL)
  OR (NEW.generation_preparation_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM generation_preparations p JOIN approval_requests a
      ON a.id = NEW.approval_request_id
    WHERE p.id = NEW.generation_preparation_id AND p.record_kind = 'generation'
      AND p.snapshot_digest = NEW.generation_preparation_digest
      AND a.generation_preparation_id = p.id AND a.generation_preparation_digest = p.snapshot_digest
      AND a.script_id = NEW.script_id AND p.script_id = NEW.script_id AND a.state = 'approved'
      AND p.state = 'ready' AND p.cancel_requested = 0
      AND p.expires_at > NEW.created_at AND a.expires_at > NEW.created_at))
BEGIN SELECT RAISE(ABORT, 'LIVE_PREPARATION_BINDING_INVALID'); END;
