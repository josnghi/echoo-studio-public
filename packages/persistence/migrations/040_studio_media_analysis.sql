-- M08 Gate A only. No workflow runtime; historical migrations remain immutable.
CREATE TABLE studio_qc_analysis_identities (
 id TEXT PRIMARY KEY,
 workspace_id TEXT NOT NULL REFERENCES studio_edit_workspaces(id),
 source_id TEXT NOT NULL, asset_id TEXT NOT NULL,
 asset_sha256 TEXT NOT NULL CHECK(length(asset_sha256)=64 AND asset_sha256 NOT GLOB '*[^0-9a-f]*'),
 probe_digest TEXT NOT NULL CHECK(length(probe_digest)=64 AND probe_digest NOT GLOB '*[^0-9a-f]*'),
 scope_json TEXT NOT NULL CHECK(json_valid(scope_json) AND json_type(scope_json)='object'),
 intent_snapshot_digest TEXT NOT NULL CHECK(length(intent_snapshot_digest)=64 AND intent_snapshot_digest NOT GLOB '*[^0-9a-f]*'),
 evaluation_scope TEXT NOT NULL CHECK(evaluation_scope IN ('shot_clip','scene_cut_window')),
 profile_id TEXT NOT NULL, profile_version INTEGER NOT NULL CHECK(profile_version>=1),
 profile_digest TEXT NOT NULL CHECK(length(profile_digest)=64 AND profile_digest NOT GLOB '*[^0-9a-f]*'),
 tool_digest TEXT NOT NULL CHECK(length(tool_digest)=64 AND tool_digest NOT GLOB '*[^0-9a-f]*'),
 identity_digest TEXT NOT NULL UNIQUE CHECK(length(identity_digest)=64 AND identity_digest NOT GLOB '*[^0-9a-f]*'),
 cache_state TEXT NOT NULL CHECK(cache_state IN ('pending','valid','failed_retryable','invalidated')),
 latest_valid_attempt_id TEXT REFERENCES studio_qc_analysis_attempts(id),
 created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
 UNIQUE(source_id,asset_sha256,profile_digest,tool_digest,intent_snapshot_digest,evaluation_scope),
 FOREIGN KEY(source_id,asset_sha256) REFERENCES studio_editor_sources(id,sha256),
 FOREIGN KEY(source_id,workspace_id) REFERENCES studio_editor_sources(id,workspace_id)
) STRICT;
CREATE TABLE studio_qc_analysis_attempts (
 id TEXT PRIMARY KEY, identity_id TEXT NOT NULL REFERENCES studio_qc_analysis_identities(id),
 attempt_ordinal INTEGER NOT NULL CHECK(attempt_ordinal>=1),
 worker_id TEXT NOT NULL CHECK(length(worker_id) BETWEEN 1 AND 128), lease_epoch INTEGER NOT NULL CHECK(lease_epoch>=1),
 state TEXT NOT NULL CHECK(state IN ('queued','running','completed','failed_retryable','failed_permanent','fenced_out','invalidated')),
 is_simulated_fixture INTEGER NOT NULL DEFAULT 0 CHECK(is_simulated_fixture IN (0,1)),
 coverage_complete INTEGER NOT NULL DEFAULT 0 CHECK(coverage_complete IN (0,1)),
 coverage_json TEXT NOT NULL CHECK(json_valid(coverage_json) AND json_type(coverage_json)='object'),
 sampling_plan_json TEXT NOT NULL CHECK(json_valid(sampling_plan_json) AND json_type(sampling_plan_json)='object'),
 evidence_manifest_json TEXT NOT NULL CHECK(json_valid(evidence_manifest_json) AND json_type(evidence_manifest_json)='array'),
 safe_error_code TEXT, started_at TEXT NOT NULL, completed_at TEXT,
 UNIQUE(identity_id,attempt_ordinal), UNIQUE(id,identity_id)
) STRICT;
CREATE TABLE studio_qc_pass0_reports (
 attempt_id TEXT PRIMARY KEY REFERENCES studio_qc_analysis_attempts(id),
 identity_id TEXT NOT NULL REFERENCES studio_qc_analysis_identities(id),
 profile_digest TEXT NOT NULL CHECK(length(profile_digest)=64 AND profile_digest NOT GLOB '*[^0-9a-f]*'),
 tool_digest TEXT NOT NULL CHECK(length(tool_digest)=64 AND tool_digest NOT GLOB '*[^0-9a-f]*'),
 asset_sha256 TEXT NOT NULL CHECK(length(asset_sha256)=64 AND asset_sha256 NOT GLOB '*[^0-9a-f]*'),
 technical_outcome TEXT NOT NULL CHECK(technical_outcome IN ('TECHNICAL_PASS','TECHNICAL_WARN','TECHNICAL_FAIL','INSUFFICIENT_EVIDENCE')),
 report_json TEXT NOT NULL CHECK(json_valid(report_json) AND json_type(report_json)='object'),
 report_digest TEXT NOT NULL CHECK(length(report_digest)=64 AND report_digest NOT GLOB '*[^0-9a-f]*'), created_at TEXT NOT NULL,
 FOREIGN KEY(attempt_id,identity_id) REFERENCES studio_qc_analysis_attempts(id,identity_id)
) STRICT;
CREATE TABLE studio_qc_signal_findings (
 id TEXT PRIMARY KEY, attempt_id TEXT NOT NULL REFERENCES studio_qc_pass0_reports(attempt_id),
 finding_kind TEXT NOT NULL CHECK(finding_kind IN ('black_segment','freeze_segment','silence_segment','crop_letterbox_mismatch','loudness_out_of_bounds','true_peak_clip','pts_discontinuity')),
 detector TEXT NOT NULL CHECK(detector IN ('ebur128','blackdetect','freezedetect','cropdetect','silencedetect')),
 in_pts INTEGER NOT NULL CHECK(in_pts>=0), out_pts INTEGER NOT NULL CHECK(out_pts>in_pts),
 timebase_num INTEGER NOT NULL CHECK(timebase_num>=1), timebase_den INTEGER NOT NULL CHECK(timebase_den>=1),
 severity TEXT NOT NULL CHECK(severity IN ('INFO','WARN','FAIL')),
 metrics_json TEXT NOT NULL CHECK(json_valid(metrics_json) AND json_type(metrics_json)='object'), created_at TEXT NOT NULL
) STRICT;
CREATE TABLE studio_qc_feedback_envelopes (
 envelope_id TEXT PRIMARY KEY, attempt_id TEXT NOT NULL UNIQUE REFERENCES studio_qc_analysis_attempts(id),
 identity_id TEXT NOT NULL REFERENCES studio_qc_analysis_identities(id),
 evaluation_scope TEXT NOT NULL CHECK(evaluation_scope IN ('shot_clip','scene_cut_window')),
 highest_completed_pass INTEGER NOT NULL CHECK(highest_completed_pass IN (0,1,2,3,4)),
 evaluator_kind TEXT NOT NULL CHECK(evaluator_kind IN ('ffmpeg_signal_v1','heuristic_v1','multimodal_vlm_v1','human_override_v1')),
 independent_from_generator INTEGER NOT NULL CHECK(independent_from_generator IN (0,1)),
 coverage_complete INTEGER NOT NULL CHECK(coverage_complete IN (0,1)),
 technical_outcome TEXT NOT NULL CHECK(technical_outcome IN ('TECHNICAL_PASS','TECHNICAL_WARN','TECHNICAL_FAIL','INSUFFICIENT_EVIDENCE')),
 cinematic_verdict TEXT NOT NULL CHECK(cinematic_verdict IN ('CINEMATIC_PASS','UNVERIFIED_TECHNICAL_ONLY','SOFT_WARN','REPAIRABLE_FAIL','HARD_FAIL','INSUFFICIENT_EVIDENCE','UNCERTAIN')),
 release_eligible INTEGER NOT NULL CHECK(release_eligible IN (0,1)),
 grants_capability_certification INTEGER NOT NULL DEFAULT 0 CHECK(grants_capability_certification=0),
 authorizes_auto_promotion_or_repair INTEGER NOT NULL DEFAULT 0 CHECK(authorizes_auto_promotion_or_repair=0),
 envelope_json TEXT NOT NULL CHECK(json_valid(envelope_json) AND json_type(envelope_json)='object'),
 envelope_digest TEXT NOT NULL UNIQUE CHECK(length(envelope_digest)=64 AND envelope_digest NOT GLOB '*[^0-9a-f]*'), created_at TEXT NOT NULL,
 FOREIGN KEY(attempt_id,identity_id) REFERENCES studio_qc_analysis_attempts(id,identity_id),
 CHECK(coverage_complete=1 OR (technical_outcome IN ('INSUFFICIENT_EVIDENCE','TECHNICAL_FAIL') AND cinematic_verdict IN ('UNVERIFIED_TECHNICAL_ONLY','INSUFFICIENT_EVIDENCE','UNCERTAIN','REPAIRABLE_FAIL','HARD_FAIL'))),
 CHECK(evaluator_kind NOT IN ('ffmpeg_signal_v1','heuristic_v1') OR cinematic_verdict<>'CINEMATIC_PASS'),
 CHECK(cinematic_verdict<>'CINEMATIC_PASS' OR (technical_outcome='TECHNICAL_PASS' AND highest_completed_pass=4 AND coverage_complete=1)),
 CHECK(release_eligible=0 OR (technical_outcome='TECHNICAL_PASS' AND cinematic_verdict='CINEMATIC_PASS'))
) STRICT;
CREATE TRIGGER studio_qc_reports_no_update BEFORE UPDATE ON studio_qc_pass0_reports BEGIN SELECT RAISE(ABORT,'QC_IMMUTABLE'); END;
CREATE TRIGGER studio_qc_reports_no_delete BEFORE DELETE ON studio_qc_pass0_reports BEGIN SELECT RAISE(ABORT,'QC_IMMUTABLE'); END;
CREATE TRIGGER studio_qc_findings_no_update BEFORE UPDATE ON studio_qc_signal_findings BEGIN SELECT RAISE(ABORT,'QC_IMMUTABLE'); END;
CREATE TRIGGER studio_qc_findings_no_delete BEFORE DELETE ON studio_qc_signal_findings BEGIN SELECT RAISE(ABORT,'QC_IMMUTABLE'); END;
CREATE TRIGGER studio_qc_envelopes_no_update BEFORE UPDATE ON studio_qc_feedback_envelopes BEGIN SELECT RAISE(ABORT,'QC_IMMUTABLE'); END;
CREATE TRIGGER studio_qc_envelopes_no_delete BEFORE DELETE ON studio_qc_feedback_envelopes BEGIN SELECT RAISE(ABORT,'QC_IMMUTABLE'); END;
CREATE TRIGGER studio_qc_identities_no_delete BEFORE DELETE ON studio_qc_analysis_identities BEGIN SELECT RAISE(ABORT,'QC_IMMUTABLE'); END;
CREATE TRIGGER studio_qc_attempts_no_delete BEFORE DELETE ON studio_qc_analysis_attempts BEGIN SELECT RAISE(ABORT,'QC_IMMUTABLE'); END;
CREATE TRIGGER studio_qc_report_coverage BEFORE INSERT ON studio_qc_pass0_reports
WHEN NEW.technical_outcome='TECHNICAL_PASS' AND NOT EXISTS(SELECT 1 FROM studio_qc_analysis_attempts WHERE id=NEW.attempt_id AND coverage_complete=1)
BEGIN SELECT RAISE(ABORT,'QC_INCOMPLETE_COVERAGE_PASS_FORBIDDEN'); END;
