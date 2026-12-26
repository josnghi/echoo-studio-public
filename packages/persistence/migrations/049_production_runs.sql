-- C0 candidate. Apply through the normal migration runner on fixture databases only.
-- Copy the five tables in the 041 foreign-key graph; drop from leaves to root,
-- then restore historical rows before reattaching the original INSERT guards.
CREATE TEMP TABLE migration_049_steps AS SELECT * FROM studio_workflow_steps;
CREATE TEMP TABLE migration_049_attempts AS SELECT * FROM studio_workflow_attempts;
CREATE TEMP TABLE migration_049_leases AS SELECT * FROM studio_workflow_leases;
CREATE TEMP TABLE migration_049_checkpoints AS SELECT * FROM studio_workflow_checkpoints;
CREATE TEMP TABLE migration_049_outputs AS SELECT * FROM studio_workflow_outputs;

DROP TABLE studio_workflow_outputs;
DROP TABLE studio_workflow_checkpoints;
DROP TABLE studio_workflow_leases;
DROP TABLE studio_workflow_attempts;
DROP TABLE studio_workflow_steps;

CREATE TABLE studio_workflow_steps (
 id TEXT PRIMARY KEY CHECK(length(id) BETWEEN 1 AND 128), run_id TEXT CHECK(run_id IS NULL OR length(run_id) BETWEEN 1 AND 128) NOT NULL, item_id TEXT CHECK(item_id IS NULL OR length(item_id) BETWEEN 1 AND 128) NOT NULL, manifest_step_id TEXT CHECK(manifest_step_id IS NULL OR length(manifest_step_id) BETWEEN 1 AND 128) NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('technical_analysis','technical_trim_proposal','ai_qc_quick','ai_qc_deep','ai_cut_proposal')), kind_version INTEGER NOT NULL CHECK(kind_version=1),
 input_digest TEXT NOT NULL CHECK(length(input_digest)=64 AND input_digest NOT GLOB '*[^0-9a-f]*'), input_refs_json TEXT NOT NULL CHECK(json_valid(input_refs_json) AND json_type(input_refs_json) IS 'array' AND length(CAST(input_refs_json AS BLOB))<=1048576), dependency_refs_json TEXT NOT NULL CHECK(json_valid(dependency_refs_json) AND json_type(dependency_refs_json) IS 'array' AND json_array_length(dependency_refs_json)<=1),
 operation_key TEXT NOT NULL UNIQUE CHECK(length(operation_key)=64 AND operation_key NOT GLOB '*[^0-9a-f]*'), state TEXT NOT NULL CHECK(state IN ('pending','ready','running','retry_wait','uncertain','completed','insufficient','needs_review','failed','cancelled','blocked')), attempt_count INTEGER NOT NULL CHECK(attempt_count BETWEEN 0 AND 3), next_eligible_at TEXT CHECK(next_eligible_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ',next_eligible_at) IS next_eligible_at), safe_reason_code TEXT, revision INTEGER NOT NULL CHECK(revision BETWEEN 1 AND 9007199254740991), created_at TEXT CHECK(created_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ',created_at) IS created_at) NOT NULL, updated_at TEXT CHECK(updated_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ',updated_at) IS updated_at) NOT NULL, finished_at TEXT CHECK(finished_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ',finished_at) IS finished_at),
 UNIQUE(run_id,item_id,manifest_step_id), UNIQUE(id,run_id,item_id), FOREIGN KEY(item_id,run_id) REFERENCES studio_workflow_items(id,run_id)
) STRICT;
CREATE TABLE studio_workflow_attempts (
 id TEXT PRIMARY KEY CHECK(length(id) BETWEEN 1 AND 128), step_id TEXT CHECK(step_id IS NULL OR length(step_id) BETWEEN 1 AND 128) NOT NULL, run_id TEXT CHECK(run_id IS NULL OR length(run_id) BETWEEN 1 AND 128) NOT NULL, item_id TEXT CHECK(item_id IS NULL OR length(item_id) BETWEEN 1 AND 128) NOT NULL, ordinal INTEGER NOT NULL CHECK(ordinal BETWEEN 1 AND 3), retry_of_attempt_id TEXT CHECK(retry_of_attempt_id IS NULL OR length(retry_of_attempt_id) BETWEEN 1 AND 128) REFERENCES studio_workflow_attempts(id), lease_epoch INTEGER NOT NULL CHECK(lease_epoch BETWEEN 1 AND 9007199254740991), worker_id TEXT NOT NULL CHECK(length(worker_id) BETWEEN 1 AND 128),
 state TEXT NOT NULL CHECK(state IN ('running','completed','failed_retryable','failed_permanent','interrupted','cancelled','uncertain')), fence_state TEXT NOT NULL CHECK(fence_state IN ('open','expired','lost','completed')), started_at TEXT CHECK(started_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ',started_at) IS started_at) NOT NULL, deadline_at TEXT CHECK(deadline_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ',deadline_at) IS deadline_at) NOT NULL, finished_at TEXT CHECK(finished_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ',finished_at) IS finished_at), safe_error_code TEXT, revision INTEGER NOT NULL CHECK(revision BETWEEN 1 AND 9007199254740991), created_at TEXT CHECK(created_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ',created_at) IS created_at) NOT NULL, updated_at TEXT CHECK(updated_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ',updated_at) IS updated_at) NOT NULL,
 UNIQUE(step_id,ordinal), UNIQUE(id,step_id), FOREIGN KEY(step_id,run_id,item_id) REFERENCES studio_workflow_steps(id,run_id,item_id), CHECK(deadline_at>started_at)
) STRICT;
CREATE TABLE studio_workflow_leases (
 step_id TEXT CHECK(step_id IS NULL OR length(step_id) BETWEEN 1 AND 128) PRIMARY KEY REFERENCES studio_workflow_steps(id), owner TEXT NOT NULL CHECK(length(owner) BETWEEN 1 AND 128), epoch INTEGER NOT NULL CHECK(epoch BETWEEN 1 AND 9007199254740991), acquired_at TEXT CHECK(acquired_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ',acquired_at) IS acquired_at) NOT NULL, heartbeat_at TEXT CHECK(heartbeat_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ',heartbeat_at) IS heartbeat_at) NOT NULL, expires_at TEXT CHECK(expires_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ',expires_at) IS expires_at) NOT NULL, revision INTEGER NOT NULL CHECK(revision BETWEEN 1 AND 9007199254740991), created_at TEXT CHECK(created_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ',created_at) IS created_at) NOT NULL, updated_at TEXT CHECK(updated_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ',updated_at) IS updated_at) NOT NULL, CHECK(expires_at>=heartbeat_at)
) STRICT;
CREATE TABLE studio_workflow_checkpoints (
 step_id TEXT CHECK(step_id IS NULL OR length(step_id) BETWEEN 1 AND 128) NOT NULL, attempt_id TEXT CHECK(attempt_id IS NULL OR length(attempt_id) BETWEEN 1 AND 128) NOT NULL, sequence INTEGER NOT NULL CHECK(sequence BETWEEN 1 AND 64), lease_epoch INTEGER NOT NULL CHECK(lease_epoch BETWEEN 1 AND 9007199254740991), phase TEXT NOT NULL CHECK(phase IN ('prepared','before_local_work','qc_attempt_bound','local_result_verified','before_proposal_commit','output_committed','cancelled','recovery_classified')),
 data_json TEXT NOT NULL CHECK(json_valid(data_json) AND json_type(data_json) IS 'object' AND json_extract(data_json,'$.schemaVersion') IS 1 AND length(CAST(data_json AS BLOB))<=4096), qc_attempt_id TEXT CHECK(qc_attempt_id IS NULL OR length(qc_attempt_id) BETWEEN 1 AND 128) REFERENCES studio_qc_analysis_attempts(id), created_at TEXT CHECK(created_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ',created_at) IS created_at) NOT NULL,
 PRIMARY KEY(attempt_id,sequence), FOREIGN KEY(attempt_id,step_id) REFERENCES studio_workflow_attempts(id,step_id), CHECK((phase='qc_attempt_bound')=(qc_attempt_id IS NOT NULL))
) STRICT;
CREATE TABLE studio_workflow_outputs (
 id TEXT PRIMARY KEY CHECK(length(id) BETWEEN 1 AND 128), step_id TEXT CHECK(step_id IS NULL OR length(step_id) BETWEEN 1 AND 128) NOT NULL, slot_id TEXT CHECK(slot_id IS NULL OR length(slot_id) BETWEEN 1 AND 128) NOT NULL, producing_attempt_id TEXT CHECK(producing_attempt_id IS NULL OR length(producing_attempt_id) BETWEEN 1 AND 128) NOT NULL, result_kind TEXT NOT NULL CHECK(result_kind IN ('qc_pass0','editor_proposal','outcome','ai_qc','ai_cut')), outcome TEXT NOT NULL CHECK(outcome IN ('completed','failed','insufficient','needs_review','blocked','cancelled')),
 result_digest TEXT NOT NULL CHECK(length(result_digest)=64 AND result_digest NOT GLOB '*[^0-9a-f]*'), qc_attempt_id TEXT CHECK(qc_attempt_id IS NULL OR length(qc_attempt_id) BETWEEN 1 AND 128) REFERENCES studio_qc_pass0_reports(attempt_id), proposal_id TEXT CHECK(proposal_id IS NULL OR length(proposal_id) BETWEEN 1 AND 128) REFERENCES studio_edit_proposals(id), editor_receipt_id TEXT CHECK(editor_receipt_id IS NULL OR length(editor_receipt_id) BETWEEN 1 AND 128) REFERENCES studio_edit_receipts(command_id), outcome_json TEXT NOT NULL CHECK(json_valid(outcome_json) AND json_type(outcome_json) IS 'object' AND json_extract(outcome_json,'$.kind') IS result_kind AND json_extract(outcome_json,'$.outcome') IS outcome AND json_extract(outcome_json,'$.digest') IS result_digest AND length(CAST(outcome_json AS BLOB))<=4096), created_at TEXT CHECK(created_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ',created_at) IS created_at) NOT NULL,
 UNIQUE(step_id,slot_id), FOREIGN KEY(producing_attempt_id,step_id) REFERENCES studio_workflow_attempts(id,step_id),
 CHECK((result_kind='qc_pass0' AND qc_attempt_id IS NOT NULL AND proposal_id IS NULL AND editor_receipt_id IS NULL) OR (result_kind='editor_proposal' AND qc_attempt_id IS NULL AND proposal_id IS NOT NULL AND editor_receipt_id IS NOT NULL AND outcome='completed') OR (result_kind='outcome' AND qc_attempt_id IS NULL AND proposal_id IS NULL AND editor_receipt_id IS NULL)
   OR (result_kind='ai_qc' AND qc_attempt_id IS NULL AND proposal_id IS NULL AND editor_receipt_id IS NULL)
   OR (result_kind='ai_cut' AND qc_attempt_id IS NULL AND proposal_id IS NULL AND editor_receipt_id IS NULL))
) STRICT;

INSERT INTO studio_workflow_steps SELECT * FROM temp.migration_049_steps;
INSERT INTO studio_workflow_attempts SELECT * FROM temp.migration_049_attempts;
INSERT INTO studio_workflow_leases SELECT * FROM temp.migration_049_leases;
INSERT INTO studio_workflow_checkpoints SELECT * FROM temp.migration_049_checkpoints;
INSERT INTO studio_workflow_outputs SELECT * FROM temp.migration_049_outputs;
DROP TABLE temp.migration_049_outputs;
DROP TABLE temp.migration_049_checkpoints;
DROP TABLE temp.migration_049_leases;
DROP TABLE temp.migration_049_attempts;
DROP TABLE temp.migration_049_steps;

CREATE INDEX studio_workflow_steps_schedule ON studio_workflow_steps(state,next_eligible_at,run_id,item_id,id);
CREATE UNIQUE INDEX studio_workflow_one_open_attempt ON studio_workflow_attempts(step_id) WHERE state='running' AND fence_state='open';
CREATE INDEX studio_workflow_attempt_deadline ON studio_workflow_attempts(fence_state,deadline_at);
CREATE INDEX studio_workflow_lease_expiry ON studio_workflow_leases(expires_at,step_id);
CREATE INDEX studio_workflow_checkpoint_step ON studio_workflow_checkpoints(step_id,sequence,attempt_id);
CREATE TRIGGER studio_workflow_retry_parent BEFORE INSERT ON studio_workflow_attempts WHEN (NEW.ordinal=1 AND NEW.retry_of_attempt_id IS NOT NULL) OR (NEW.ordinal>1 AND NOT EXISTS(SELECT 1 FROM studio_workflow_attempts a WHERE a.id=NEW.retry_of_attempt_id AND a.step_id=NEW.step_id AND a.ordinal=NEW.ordinal-1 AND a.fence_state<>'open')) BEGIN SELECT RAISE(ABORT,'WORKFLOW_RETRY_MISMATCH'); END;
CREATE TRIGGER studio_workflow_output_guard BEFORE INSERT ON studio_workflow_outputs WHEN NOT EXISTS(SELECT 1 FROM studio_workflow_attempts a JOIN studio_workflow_steps s ON s.id=a.step_id JOIN studio_workflow_leases l ON l.step_id=s.id JOIN studio_workflow_runs r ON r.id=s.run_id WHERE a.id=NEW.producing_attempt_id AND a.step_id=NEW.step_id AND a.state='running' AND a.fence_state='open' AND s.state='running' AND l.owner=a.worker_id AND l.epoch=a.lease_epoch AND l.expires_at>NEW.created_at AND a.deadline_at>NEW.created_at AND r.deadline_at>NEW.created_at AND r.cancel_requested=0) BEGIN SELECT RAISE(ABORT,'WORKFLOW_LEASE_FENCED'); END;
CREATE TRIGGER studio_workflow_proposal_output BEFORE INSERT ON studio_workflow_outputs WHEN NEW.result_kind='editor_proposal' AND NOT EXISTS(SELECT 1 FROM studio_edit_proposals p JOIN studio_edit_receipts r ON r.command_id=NEW.editor_receipt_id JOIN studio_proposal_reviews v ON v.proposal_id=p.id JOIN studio_workflow_steps s ON s.id=NEW.step_id WHERE p.id=NEW.proposal_id AND p.workflow_run_id=s.run_id AND p.workflow_item_id=s.item_id AND r.target_kind='review' AND r.target_id=p.id AND r.actor_kind='workflow' AND v.receipt_id=r.command_id AND v.state='pending' AND p.digest=NEW.result_digest) BEGIN SELECT RAISE(ABORT,'WORKFLOW_RECEIPT_MISMATCH'); END;
CREATE TRIGGER studio_workflow_steps_monotonic BEFORE UPDATE ON studio_workflow_steps WHEN NEW.id IS NOT OLD.id OR NEW.run_id IS NOT OLD.run_id OR NEW.item_id IS NOT OLD.item_id OR NEW.manifest_step_id IS NOT OLD.manifest_step_id OR NEW.kind IS NOT OLD.kind OR NEW.kind_version IS NOT OLD.kind_version OR NEW.input_digest IS NOT OLD.input_digest OR NEW.input_refs_json IS NOT OLD.input_refs_json OR NEW.dependency_refs_json IS NOT OLD.dependency_refs_json OR NEW.operation_key IS NOT OLD.operation_key OR NEW.created_at IS NOT OLD.created_at OR NEW.updated_at<OLD.updated_at OR NEW.revision<>OLD.revision+1 BEGIN SELECT RAISE(ABORT,'WORKFLOW_IMMUTABLE'); END;
CREATE TRIGGER studio_workflow_attempts_monotonic BEFORE UPDATE ON studio_workflow_attempts WHEN NEW.id IS NOT OLD.id OR NEW.step_id IS NOT OLD.step_id OR NEW.run_id IS NOT OLD.run_id OR NEW.item_id IS NOT OLD.item_id OR NEW.ordinal IS NOT OLD.ordinal OR NEW.retry_of_attempt_id IS NOT OLD.retry_of_attempt_id OR NEW.lease_epoch IS NOT OLD.lease_epoch OR NEW.worker_id IS NOT OLD.worker_id OR NEW.started_at IS NOT OLD.started_at OR NEW.deadline_at IS NOT OLD.deadline_at OR NEW.created_at IS NOT OLD.created_at OR NEW.updated_at<OLD.updated_at OR NEW.revision<>OLD.revision+1 BEGIN SELECT RAISE(ABORT,'WORKFLOW_IMMUTABLE'); END;
CREATE TRIGGER studio_workflow_leases_monotonic BEFORE UPDATE ON studio_workflow_leases WHEN NEW.step_id IS NOT OLD.step_id OR NEW.created_at IS NOT OLD.created_at OR NEW.updated_at<OLD.updated_at OR NEW.revision<>OLD.revision+1 BEGIN SELECT RAISE(ABORT,'WORKFLOW_IMMUTABLE'); END;
CREATE TRIGGER studio_workflow_steps_no_delete BEFORE DELETE ON studio_workflow_steps BEGIN SELECT RAISE(ABORT,'WORKFLOW_IMMUTABLE'); END;
CREATE TRIGGER studio_workflow_attempts_no_delete BEFORE DELETE ON studio_workflow_attempts BEGIN SELECT RAISE(ABORT,'WORKFLOW_IMMUTABLE'); END;
CREATE TRIGGER studio_workflow_leases_no_delete BEFORE DELETE ON studio_workflow_leases BEGIN SELECT RAISE(ABORT,'WORKFLOW_IMMUTABLE'); END;
CREATE TRIGGER studio_workflow_checkpoints_no_delete BEFORE DELETE ON studio_workflow_checkpoints BEGIN SELECT RAISE(ABORT,'WORKFLOW_IMMUTABLE'); END;
CREATE TRIGGER studio_workflow_outputs_no_delete BEFORE DELETE ON studio_workflow_outputs BEGIN SELECT RAISE(ABORT,'WORKFLOW_IMMUTABLE'); END;
CREATE TRIGGER studio_workflow_checkpoints_no_update BEFORE UPDATE ON studio_workflow_checkpoints BEGIN SELECT RAISE(ABORT,'WORKFLOW_IMMUTABLE'); END;
CREATE TRIGGER studio_workflow_outputs_no_update BEFORE UPDATE ON studio_workflow_outputs BEGIN SELECT RAISE(ABORT,'WORKFLOW_IMMUTABLE'); END;
CREATE TRIGGER studio_workflow_step_transition BEFORE UPDATE ON studio_workflow_steps WHEN
 (OLD.state<>NEW.state AND NOT ((OLD.state IN ('pending','ready','retry_wait') AND NEW.state IN ('running','blocked','cancelled','needs_review')) OR (OLD.state='running' AND NEW.state IN ('retry_wait','uncertain','completed','insufficient','needs_review','failed','cancelled')) OR (OLD.state='uncertain' AND NEW.state='needs_review')))
 OR NEW.attempt_count<OLD.attempt_count OR NEW.attempt_count>OLD.attempt_count+1
BEGIN SELECT RAISE(ABORT,'WORKFLOW_TRANSITION_INVALID'); END;
CREATE TRIGGER studio_workflow_attempt_transition BEFORE UPDATE ON studio_workflow_attempts WHEN OLD.state<>'running' OR OLD.fence_state<>'open' OR NEW.state='running' OR NEW.fence_state='open'
BEGIN SELECT RAISE(ABORT,'WORKFLOW_TRANSITION_INVALID'); END;
CREATE TRIGGER studio_workflow_lease_epoch BEFORE UPDATE ON studio_workflow_leases WHEN
 NEW.epoch<OLD.epoch OR NEW.epoch>OLD.epoch+1 OR (NEW.owner<>OLD.owner AND NEW.epoch<>OLD.epoch+1) OR (NEW.epoch=OLD.epoch AND NEW.acquired_at<>OLD.acquired_at) OR (NEW.epoch=OLD.epoch+1 AND NEW.acquired_at<OLD.expires_at)
BEGIN SELECT RAISE(ABORT,'WORKFLOW_LEASE_FENCED'); END;
CREATE TRIGGER studio_workflow_checkpoint_guard BEFORE INSERT ON studio_workflow_checkpoints WHEN NOT EXISTS(
 SELECT 1 FROM studio_workflow_attempts a JOIN studio_workflow_leases l ON l.step_id=a.step_id JOIN studio_workflow_runs r ON r.id=a.run_id
 WHERE a.id=NEW.attempt_id AND a.step_id=NEW.step_id AND a.state='running' AND a.fence_state='open' AND a.lease_epoch=NEW.lease_epoch AND l.epoch=a.lease_epoch AND l.owner=a.worker_id AND l.expires_at>NEW.created_at AND a.deadline_at>NEW.created_at AND r.deadline_at>NEW.created_at AND r.cancel_requested=0)
 OR NEW.sequence<>(SELECT coalesce(max(sequence),0)+1 FROM studio_workflow_checkpoints WHERE attempt_id=NEW.attempt_id)
BEGIN SELECT RAISE(ABORT,'WORKFLOW_LEASE_FENCED'); END;
CREATE TRIGGER studio_workflow_qc_output BEFORE INSERT ON studio_workflow_outputs WHEN NEW.result_kind='qc_pass0' AND NOT EXISTS(
 SELECT 1 FROM studio_qc_pass0_reports q JOIN studio_qc_analysis_identities id ON id.id=q.identity_id JOIN studio_workflow_steps s ON s.id=NEW.step_id JOIN studio_workflow_items i ON i.id=s.item_id
 WHERE q.attempt_id=NEW.qc_attempt_id AND q.report_digest=NEW.result_digest AND id.identity_digest=json_extract(i.input_pins_json,'$.identity.identityDigest') AND json_extract(q.report_json,'$.coverage.clipRange')=json_extract(i.input_pins_json,'$.clipRange'))
BEGIN SELECT RAISE(ABORT,'WORKFLOW_QC_RESULT_MISMATCH'); END;
CREATE TRIGGER studio_workflow_lease_initial BEFORE INSERT ON studio_workflow_leases WHEN NEW.epoch<>1 OR NEW.revision<>1
BEGIN SELECT RAISE(ABORT,'WORKFLOW_LEASE_FENCED'); END;
CREATE TRIGGER studio_workflow_checkpoint_child BEFORE INSERT ON studio_workflow_checkpoints WHEN NEW.phase='qc_attempt_bound' AND NOT EXISTS(SELECT 1 FROM studio_qc_analysis_attempts q JOIN studio_qc_analysis_identities id ON id.id=q.identity_id JOIN studio_workflow_attempts a ON a.id=NEW.attempt_id JOIN studio_workflow_items i ON i.id=a.item_id WHERE q.id=NEW.qc_attempt_id AND q.worker_id=a.worker_id AND q.state='running' AND id.identity_digest=json_extract(i.input_pins_json,'$.identity.identityDigest'))
BEGIN SELECT RAISE(ABORT,'WORKFLOW_CHILD_BINDING_MISMATCH'); END;
CREATE TRIGGER studio_workflow_output_slot BEFORE INSERT ON studio_workflow_outputs WHEN NOT EXISTS(
 SELECT 1 FROM studio_workflow_steps s JOIN studio_workflow_runs r ON r.id=s.run_id, json_each(r.manifest_json,'$.steps') node, json_each(node.value,'$.outputSlots') slot
 WHERE s.id=NEW.step_id AND json_extract(node.value,'$.stepId')=s.manifest_step_id AND json_extract(slot.value,'$.slotId')=NEW.slot_id
 AND ((NEW.result_kind='qc_pass0' AND s.kind='technical_analysis' AND json_extract(slot.value,'$.type')='analysis') OR (NEW.result_kind='editor_proposal' AND s.kind='technical_trim_proposal' AND json_extract(slot.value,'$.type')='proposal') OR (NEW.result_kind='outcome' AND NEW.outcome<>'completed')
   OR (NEW.result_kind='ai_qc' AND s.kind IN ('ai_qc_quick','ai_qc_deep') AND json_extract(slot.value,'$.type')='analysis')
   OR (NEW.result_kind='ai_cut' AND s.kind='ai_cut_proposal' AND json_extract(slot.value,'$.type')='proposal')))
BEGIN SELECT RAISE(ABORT,'WORKFLOW_OUTPUT_KIND_INVALID'); END;
CREATE TRIGGER studio_workflow_receipt_body BEFORE INSERT ON studio_workflow_outputs WHEN NEW.result_kind='editor_proposal' AND NOT EXISTS(
 SELECT 1 FROM studio_edit_receipts r WHERE r.command_id=NEW.editor_receipt_id AND json_extract(r.response_json,'$.schemaVersion') IS 1 AND json_extract(r.response_json,'$.commandId')=r.command_id AND json_extract(r.response_json,'$.kind')='createProposal' AND json_extract(r.response_json,'$.id')=NEW.proposal_id AND json_extract(r.response_json,'$.revision') IS 1)
BEGIN SELECT RAISE(ABORT,'WORKFLOW_RECEIPT_MISMATCH'); END;
CREATE TRIGGER studio_workflow_output_metadata BEFORE INSERT ON studio_workflow_outputs WHEN EXISTS(SELECT 1 FROM json_each(NEW.outcome_json) WHERE key NOT IN ('kind','outcome','digest','qcAttemptId','proposalId','receiptId','reason'))
BEGIN SELECT RAISE(ABORT,'WORKFLOW_OUTPUT_METADATA_INVALID'); END;

CREATE TABLE production_qc_results (
  output_id TEXT PRIMARY KEY REFERENCES studio_workflow_outputs(id),
  result_json TEXT NOT NULL CHECK(json_valid(result_json) AND json_type(result_json)='object'
    AND length(CAST(result_json AS BLOB))<=4096)
) STRICT;

CREATE TABLE production_cut_results (
  output_id TEXT PRIMARY KEY REFERENCES studio_workflow_outputs(id),
  result_json TEXT NOT NULL CHECK(json_valid(result_json) AND json_type(result_json)='object'
    AND length(CAST(result_json AS BLOB))<=4096)
) STRICT;

CREATE TABLE production_runs (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  content_id TEXT NOT NULL REFERENCES studio_workspace_content_items(id),
  script_revision INTEGER NOT NULL CHECK(script_revision BETWEEN 1 AND 9007199254740991),
  preset TEXT NOT NULL CHECK(preset IN ('film','product','koc')),
  credit_ceiling INTEGER NOT NULL CHECK(credit_ceiling BETWEEN 0 AND 9007199254740991),
  approval_validity_hours INTEGER NOT NULL DEFAULT 24 CHECK(approval_validity_hours BETWEEN 1 AND 72),
  evaluation_mode TEXT NOT NULL CHECK(evaluation_mode IN ('normal','holdout')),
  state TEXT NOT NULL CHECK(state IN (
    'draft','planning','plan_review','preproduction','awaiting_batch_approval',
    'producing','awaiting_review','editing','awaiting_edit_apply','finishing',
    'final_review','exporting','completed','completed_with_omissions','paused','cancelled','failed'
  )),
  revision INTEGER NOT NULL CHECK(revision BETWEEN 1 AND 9007199254740991),
  created_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',created_at) IS created_at),
  updated_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',updated_at) IS updated_at AND updated_at>=created_at)
) STRICT;
CREATE INDEX production_runs_by_content ON production_runs(content_id,created_at,id);

CREATE TABLE production_run_leases (
  run_id TEXT PRIMARY KEY REFERENCES production_runs(id),
  token TEXT NOT NULL,
  expires_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',expires_at) IS expires_at)
) STRICT;

CREATE TABLE production_briefs (
  run_id TEXT NOT NULL REFERENCES production_runs(id),
  brief_revision INTEGER NOT NULL CHECK(brief_revision BETWEEN 1 AND 9007199254740991),
  brief_json TEXT NOT NULL CHECK(json_valid(brief_json) AND json_type(brief_json) IS 'object'),
  selected_job_id TEXT,
  selected_job_digest TEXT CHECK(length(selected_job_digest)=64 AND selected_job_digest NOT GLOB '*[^0-9a-f]*'),
  suggested_job_id TEXT,
  suggested_script_json TEXT CHECK(suggested_script_json IS NULL OR (json_valid(suggested_script_json) AND json_type(suggested_script_json) IS 'object')),
  imported_script_revision INTEGER CHECK(imported_script_revision BETWEEN 1 AND 9007199254740991),
  created_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',created_at) IS created_at),
  updated_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',updated_at) IS updated_at AND updated_at>=created_at),
  PRIMARY KEY(run_id,brief_revision),
  CHECK((selected_job_id IS NULL)=(selected_job_digest IS NULL)),
  CHECK(imported_script_revision IS NULL OR selected_job_id IS NOT NULL)
) STRICT;

CREATE TABLE production_prompt_batches (
  job_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES production_runs(id)
) STRICT;

CREATE TABLE production_items (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES production_runs(id),
  shot_id TEXT NOT NULL REFERENCES studio_shots(shot_id),
  ordinal INTEGER NOT NULL CHECK(ordinal BETWEEN 1 AND 9007199254740991),
  state TEXT NOT NULL CHECK(state IN (
    'planned','prompt_ready','job_specified','approved','queued','preparing','submitted','generating',
    'acquired','provider_refused','uncertain','qc_pending','qc_held','qc_running','awaiting_verdict',
    'accepted','rejected','repair_drafting','retake_specified','selected','in_film','omitted_by_decision'
  )),
  script_revision INTEGER NOT NULL CHECK(script_revision BETWEEN 1 AND 9007199254740991),
  shot_content_revision INTEGER NOT NULL CHECK(shot_content_revision BETWEEN 1 AND 9007199254740991),
  prompt_draft_revision INTEGER CHECK(prompt_draft_revision BETWEEN 1 AND 9007199254740991),
  accepted_take_id TEXT,
  revision INTEGER NOT NULL CHECK(revision BETWEEN 1 AND 9007199254740991),
  created_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',created_at) IS created_at),
  updated_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',updated_at) IS updated_at AND updated_at>=created_at),
  UNIQUE(id,run_id),
  UNIQUE(run_id,shot_id),
  UNIQUE(run_id,ordinal)
) STRICT;

CREATE TABLE production_jobs (
  id TEXT PRIMARY KEY,
  item_id TEXT NOT NULL REFERENCES production_items(id),
  kind TEXT NOT NULL CHECK(kind IN ('first','retake')),
  prompt_draft_revision INTEGER NOT NULL CHECK(prompt_draft_revision BETWEEN 1 AND 9007199254740991),
  config_digest TEXT NOT NULL CHECK(length(config_digest)=64 AND config_digest NOT GLOB '*[^0-9a-f]*'),
  config_json TEXT NOT NULL CHECK(json_valid(config_json) AND json_type(config_json) IS 'object'),
  est_quote INTEGER NOT NULL CHECK(est_quote BETWEEN 0 AND 9007199254740991),
  approved_max INTEGER CHECK(approved_max BETWEEN 0 AND 9007199254740991),
  approval_request_id TEXT REFERENCES approval_requests(id),
  preparation_id TEXT REFERENCES generation_preparations(id),
  live_job_id TEXT REFERENCES jobs(id),
  live_credit_exposure_job_id TEXT REFERENCES live_credit_exposures(job_id),
  parent_take_id TEXT,
  parent_job_id TEXT REFERENCES production_jobs(id),
  repair_job_id TEXT,
  finding_ids_json TEXT NOT NULL CHECK(json_valid(finding_ids_json) AND json_type(finding_ids_json) IS 'array'),
  qc_run_ids_json TEXT NOT NULL CHECK(json_valid(qc_run_ids_json) AND json_type(qc_run_ids_json) IS 'array'),
  client_request_id TEXT NOT NULL UNIQUE,
  state TEXT NOT NULL CHECK(state IN (
    'specified','approved','queued','preparing','needs_reapproval','submitting',
    'submitted','generating','acquired','provider_refused','uncertain','cancelled'
  )),
  created_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',created_at) IS created_at),
  updated_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',updated_at) IS updated_at AND updated_at>=created_at),
  UNIQUE(id,item_id)
) STRICT;
CREATE INDEX production_jobs_by_item ON production_jobs(item_id,created_at,id);

CREATE TABLE production_repair_proposals (
  id TEXT PRIMARY KEY,
  item_id TEXT NOT NULL REFERENCES production_items(id),
  parent_job_id TEXT NOT NULL REFERENCES production_jobs(id),
  take_id TEXT NOT NULL,
  qc_run_id TEXT REFERENCES studio_workflow_runs(id),
  prompt TEXT NOT NULL CHECK(length(prompt) BETWEEN 1 AND 16000),
  created_at TEXT NOT NULL
) STRICT;

CREATE TABLE production_job_approvals (
  approval_request_id TEXT PRIMARY KEY REFERENCES approval_requests(id),
  production_job_id TEXT NOT NULL UNIQUE REFERENCES production_jobs(id),
  config_digest TEXT NOT NULL CHECK(length(config_digest)=64 AND config_digest NOT GLOB '*[^0-9a-f]*'),
  approved_max INTEGER NOT NULL CHECK(approved_max BETWEEN 0 AND 100000)
) STRICT;

CREATE TABLE production_decisions (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES production_runs(id),
  item_id TEXT,
  kind TEXT NOT NULL CHECK(kind IN (
    'plan_approved','batch_approved','verdict_ref','omission','retake_approved','edit_applied','final_review',
    'credit_reconciliation'
  )),
  actor TEXT NOT NULL CHECK(actor IN ('person','system')),
  reason TEXT NOT NULL CHECK(length(trim(reason))>0),
  refs_json TEXT NOT NULL CHECK(json_valid(refs_json) AND json_type(refs_json) IS 'array'),
  created_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',created_at) IS created_at),
  FOREIGN KEY(item_id,run_id) REFERENCES production_items(id,run_id),
  CHECK(kind<>'omission' OR (item_id IS NOT NULL AND actor='person'))
) STRICT;
CREATE INDEX production_decisions_by_run ON production_decisions(run_id,created_at,id);

CREATE TABLE production_credit_evidence (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES production_jobs(id),
  class TEXT NOT NULL CHECK(class IN (
    'quoted','approved_max','submitted','confirmed_debit','probable_debit','uncertain','released_evidence'
  )),
  evidence_kind TEXT NOT NULL CHECK(length(trim(evidence_kind))>0),
  amount INTEGER CHECK(amount BETWEEN 0 AND 9007199254740991),
  observed_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',observed_at) IS observed_at),
  evidence_digest TEXT NOT NULL CHECK(length(evidence_digest)=64 AND evidence_digest NOT GLOB '*[^0-9a-f]*')
) STRICT;
CREATE INDEX production_credit_evidence_by_job ON production_credit_evidence(job_id,observed_at,id);

CREATE TABLE production_events (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES production_runs(id),
  item_id TEXT,
  job_id TEXT,
  target TEXT NOT NULL CHECK(target IN ('run','item','job')),
  actor TEXT NOT NULL CHECK(actor IN ('person','system','supplier')),
  cause TEXT NOT NULL CHECK(length(trim(cause))>0),
  from_state TEXT,
  to_state TEXT NOT NULL,
  input_digests_json TEXT NOT NULL CHECK(json_valid(input_digests_json) AND json_type(input_digests_json) IS 'array'),
  outbound_manifest_json TEXT CHECK(outbound_manifest_json IS NULL
    OR (json_valid(outbound_manifest_json) AND json_type(outbound_manifest_json) IS 'object')),
  created_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',created_at) IS created_at),
  FOREIGN KEY(item_id,run_id) REFERENCES production_items(id,run_id),
  FOREIGN KEY(job_id,item_id) REFERENCES production_jobs(id,item_id),
  CHECK((target='run' AND item_id IS NULL AND job_id IS NULL)
    OR (target='item' AND item_id IS NOT NULL AND job_id IS NULL)
    OR (target='job' AND item_id IS NOT NULL AND job_id IS NOT NULL))
) STRICT;
CREATE INDEX production_events_by_run ON production_events(run_id,created_at,id);

CREATE TRIGGER production_run_scope BEFORE INSERT ON production_runs
WHEN NOT EXISTS(SELECT 1 FROM studio_workspace_content_items c WHERE c.id=NEW.content_id AND c.project_id=NEW.project_id)
BEGIN SELECT RAISE(ABORT,'PRODUCTION_SCOPE_MISMATCH'); END;
CREATE TRIGGER production_item_scope BEFORE INSERT ON production_items
WHEN NOT EXISTS(SELECT 1 FROM production_runs r JOIN studio_shots s ON s.content_id=r.content_id
  WHERE r.id=NEW.run_id AND s.shot_id=NEW.shot_id)
BEGIN SELECT RAISE(ABORT,'PRODUCTION_SCOPE_MISMATCH'); END;

CREATE TRIGGER production_runs_monotonic BEFORE UPDATE ON production_runs
WHEN NEW.id IS NOT OLD.id OR NEW.project_id IS NOT OLD.project_id OR NEW.content_id IS NOT OLD.content_id
  OR NEW.script_revision IS NOT OLD.script_revision OR NEW.preset IS NOT OLD.preset
  OR NEW.approval_validity_hours IS NOT OLD.approval_validity_hours
  OR NEW.evaluation_mode IS NOT OLD.evaluation_mode OR NEW.credit_ceiling IS NOT OLD.credit_ceiling
  OR NEW.created_at IS NOT OLD.created_at OR NEW.updated_at<OLD.updated_at OR NEW.revision<>OLD.revision+1
BEGIN SELECT RAISE(ABORT,'PRODUCTION_IMMUTABLE'); END;
CREATE TRIGGER production_briefs_monotonic BEFORE UPDATE ON production_briefs
WHEN NEW.run_id IS NOT OLD.run_id OR NEW.brief_revision IS NOT OLD.brief_revision
  OR NEW.brief_json IS NOT OLD.brief_json OR NEW.created_at IS NOT OLD.created_at OR NEW.updated_at<OLD.updated_at
  OR (OLD.selected_job_id IS NOT NULL AND (NEW.selected_job_id IS NOT OLD.selected_job_id
    OR NEW.selected_job_digest IS NOT OLD.selected_job_digest))
  OR (OLD.imported_script_revision IS NOT NULL AND NEW.imported_script_revision IS NOT OLD.imported_script_revision)
BEGIN SELECT RAISE(ABORT,'PRODUCTION_IMMUTABLE'); END;
CREATE TRIGGER production_items_monotonic BEFORE UPDATE ON production_items
WHEN NEW.id IS NOT OLD.id OR NEW.run_id IS NOT OLD.run_id OR NEW.shot_id IS NOT OLD.shot_id
  OR NEW.ordinal IS NOT OLD.ordinal OR NEW.created_at IS NOT OLD.created_at OR NEW.updated_at<OLD.updated_at
  OR NEW.revision<>OLD.revision+1
BEGIN SELECT RAISE(ABORT,'PRODUCTION_IMMUTABLE'); END;
CREATE TRIGGER production_jobs_monotonic BEFORE UPDATE ON production_jobs
WHEN NEW.id IS NOT OLD.id OR NEW.item_id IS NOT OLD.item_id OR NEW.kind IS NOT OLD.kind
  OR NEW.prompt_draft_revision IS NOT OLD.prompt_draft_revision
  OR NEW.config_digest IS NOT OLD.config_digest OR NEW.config_json IS NOT OLD.config_json OR NEW.est_quote IS NOT OLD.est_quote
  OR (OLD.approved_max IS NOT NULL AND NEW.approved_max IS NOT OLD.approved_max)
  OR (OLD.approval_request_id IS NOT NULL AND NEW.approval_request_id IS NOT OLD.approval_request_id)
  OR (OLD.live_job_id IS NOT NULL AND NEW.live_job_id IS NOT OLD.live_job_id)
  OR (OLD.live_credit_exposure_job_id IS NOT NULL AND NEW.live_credit_exposure_job_id IS NOT OLD.live_credit_exposure_job_id)
  OR NEW.parent_take_id IS NOT OLD.parent_take_id OR NEW.parent_job_id IS NOT OLD.parent_job_id
  OR NEW.repair_job_id IS NOT OLD.repair_job_id OR NEW.finding_ids_json IS NOT OLD.finding_ids_json
  OR NEW.qc_run_ids_json IS NOT OLD.qc_run_ids_json OR NEW.client_request_id IS NOT OLD.client_request_id
  OR NEW.created_at IS NOT OLD.created_at OR NEW.updated_at<OLD.updated_at
BEGIN SELECT RAISE(ABORT,'PRODUCTION_IMMUTABLE'); END;

CREATE TRIGGER production_runs_no_delete BEFORE DELETE ON production_runs BEGIN SELECT RAISE(ABORT,'PRODUCTION_IMMUTABLE'); END;
CREATE TRIGGER production_briefs_no_delete BEFORE DELETE ON production_briefs BEGIN SELECT RAISE(ABORT,'PRODUCTION_IMMUTABLE'); END;
CREATE TRIGGER production_items_no_delete BEFORE DELETE ON production_items BEGIN SELECT RAISE(ABORT,'PRODUCTION_IMMUTABLE'); END;
CREATE TRIGGER production_jobs_no_delete BEFORE DELETE ON production_jobs BEGIN SELECT RAISE(ABORT,'PRODUCTION_IMMUTABLE'); END;
CREATE TRIGGER production_decisions_no_update BEFORE UPDATE ON production_decisions BEGIN SELECT RAISE(ABORT,'PRODUCTION_IMMUTABLE'); END;
CREATE TRIGGER production_decisions_no_delete BEFORE DELETE ON production_decisions BEGIN SELECT RAISE(ABORT,'PRODUCTION_IMMUTABLE'); END;
CREATE TRIGGER production_credit_evidence_no_update BEFORE UPDATE ON production_credit_evidence BEGIN SELECT RAISE(ABORT,'PRODUCTION_IMMUTABLE'); END;
CREATE TRIGGER production_credit_evidence_no_delete BEFORE DELETE ON production_credit_evidence BEGIN SELECT RAISE(ABORT,'PRODUCTION_IMMUTABLE'); END;
CREATE TRIGGER production_events_no_update BEFORE UPDATE ON production_events BEGIN SELECT RAISE(ABORT,'PRODUCTION_IMMUTABLE'); END;
CREATE TRIGGER production_events_no_delete BEFORE DELETE ON production_events BEGIN SELECT RAISE(ABORT,'PRODUCTION_IMMUTABLE'); END;
