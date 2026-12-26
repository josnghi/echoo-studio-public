-- Recover delivery without rewriting the immutable provider observation.
CREATE VIEW provider_candidates_resolved AS
SELECT c.id,c.job_id,c.provider_execution_id,c.candidate_ordinal,
 CASE WHEN r.id IS NOT NULL THEN 'completed' ELSE c.disposition END AS disposition,
 coalesce(c.provider_result_id,r.id) AS provider_result_id,c.page_session_ordinal,
 c.observed_at,c.evidence_json,c.created_at
FROM provider_candidates c LEFT JOIN provider_results r
 ON c.disposition='uncertain' AND r.job_id=c.job_id
 AND r.provider_execution_id=c.provider_execution_id AND r.output_index=c.candidate_ordinal
 AND EXISTS(SELECT 1 FROM assets a WHERE a.id=r.asset_id AND a.job_id=c.job_id
   AND json_extract(a.metadata_json,'$.resultRecovery')=1);

DROP TRIGGER studio_editor_generated_sources_eligible_insert;
CREATE TRIGGER studio_editor_generated_sources_eligible_insert BEFORE INSERT ON studio_editor_generated_sources
WHEN NOT EXISTS(SELECT 1 FROM assets a JOIN provider_results r ON r.asset_id=a.id AND r.job_id=a.job_id AND r.variant='original'
 JOIN provider_candidates_resolved c ON c.provider_result_id=r.id AND c.disposition='completed'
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

DROP TRIGGER studio_take_choices_eligible_insert;
CREATE TRIGGER studio_take_choices_eligible_insert BEFORE INSERT ON studio_take_choices
WHEN NOT EXISTS(SELECT 1 FROM assets a JOIN provider_results r ON r.asset_id=a.id AND r.job_id=a.job_id AND r.variant='original'
 JOIN provider_candidates_resolved c ON c.provider_result_id=r.id AND c.disposition='completed'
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

DROP TRIGGER studio_take_choices_eligible_update;
CREATE TRIGGER studio_take_choices_eligible_update BEFORE UPDATE ON studio_take_choices
WHEN NOT EXISTS(SELECT 1 FROM assets a JOIN provider_results r ON r.asset_id=a.id AND r.job_id=a.job_id AND r.variant='original'
 JOIN provider_candidates_resolved c ON c.provider_result_id=r.id AND c.disposition='completed'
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

