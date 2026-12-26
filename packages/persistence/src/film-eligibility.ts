import type { EditorDatabase as DatabaseSync } from './studio-editor';
import { StudioRenderError } from '../../contracts/src/studio-render';

/** Mutable eligibility only. Immutable document/range/profile invariants are checked at prepare.
 * json_each feeds one indexed join, irrespective of the number of Scene refs or stem jobs. */
export function unavailableTimelineSources(
  db: DatabaseSync,
  pins: readonly { timelineId: string; timelineRevision: number; refId: string }[],
) {
  return db
    .prepare(
      `WITH pins AS (SELECT json_extract(value,'$.timelineId') AS timeline_id,json_extract(value,'$.timelineRevision') AS revision,json_extract(value,'$.refId') AS ref_id FROM json_each(?))
 SELECT DISTINCT p.ref_id,s.clip_id FROM pins p CROSS JOIN studio_timeline_revision_sources s ON s.timeline_id=p.timeline_id AND s.timeline_revision=p.revision
 LEFT JOIN studio_segments seg ON seg.id=s.segment_id LEFT JOIN studio_edit_owners owner ON owner.id=seg.owner_id
 LEFT JOIN studio_edit_content_owners content ON content.owner_id=owner.id
 LEFT JOIN studio_editor_sources src ON src.id=s.source_id
 LEFT JOIN studio_editor_imported_sources imp ON imp.source_id=src.id LEFT JOIN studio_imported_assets ia ON ia.id=imp.imported_asset_id
 LEFT JOIN studio_editor_generated_sources gen ON gen.source_id=src.id LEFT JOIN assets a ON a.id=gen.asset_id
 LEFT JOIN provider_results r ON r.id=gen.result_id LEFT JOIN studio_generation_targets target ON target.job_id=a.job_id
 WHERE seg.id IS NULL OR seg.archived_at IS NOT NULL OR owner.archived_at IS NOT NULL OR src.id IS NULL OR src.sha256<>s.asset_digest OR src.workspace_id<>owner.workspace_id
 OR (src.kind='imported_media' AND (ia.id IS NULL OR ia.archived_at IS NOT NULL OR ia.sha256<>s.asset_digest OR NOT EXISTS(SELECT 1 FROM studio_import_content_bindings b WHERE b.source_id=src.id AND b.content_id=content.content_id)))
 OR (src.kind='generated_take' AND (a.id IS NULL OR a.sha256<>s.asset_digest OR a.mime_type NOT LIKE 'video/%' OR r.asset_id IS NOT a.id OR r.variant IS NOT 'original'
 OR NOT EXISTS(SELECT 1 FROM provider_candidates_resolved c WHERE c.provider_result_id=r.id AND c.disposition='completed')
 OR EXISTS(SELECT 1 FROM acquisition_corrections q WHERE q.asset_id=a.id)
 OR target.content_id IS NOT content.content_id OR (content.scope<>'film' AND target.scene_order IS NOT content.scene_order)))`,
    )
    .all(JSON.stringify(pins)) as Array<{ ref_id: string; clip_id: string }>;
}

export function assertStoredFilmEligibility(db: DatabaseSync, digest: string) {
  const archived = db
    .prepare(
      `SELECT r.ref_id FROM studio_render_specs f JOIN studio_film_revision_refs r ON r.timeline_id=f.timeline_id AND r.timeline_revision=f.timeline_revision
 JOIN studio_assemblies a ON a.id=r.scene_assembly_id JOIN studio_timelines t ON t.id=r.scene_timeline_id JOIN studio_edit_owners o ON o.id=a.owner_id JOIN studio_edit_workspaces w ON w.id=o.workspace_id
 WHERE f.spec_digest=? AND (a.archived_at IS NOT NULL OR t.archived_at IS NOT NULL OR o.archived_at IS NOT NULL OR w.archived_at IS NOT NULL) LIMIT 1`,
    )
    .get(digest);
  if (archived)
    throw new StudioRenderError('film_ref_archived', [
      { code: 'film_ref_archived', severity: 'error', ids: [String(archived.ref_id)] },
    ]);
  const pins = db
    .prepare(
      `SELECT timeline_id,timeline_revision FROM studio_render_specs WHERE spec_digest=? UNION SELECT s.timeline_id,s.timeline_revision FROM studio_film_render_spec_parts p JOIN studio_render_specs s ON s.spec_digest=p.part_spec_digest WHERE p.film_spec_digest=?`,
    )
    .all(digest, digest);
  const unavailable = unavailableTimelineSources(
    db,
    pins.map((p) => ({
      timelineId: String(p.timeline_id),
      timelineRevision: Number(p.timeline_revision),
      refId: String(p.timeline_id),
    })),
  );
  if (unavailable.length) throw new StudioRenderError('render_source_unavailable');
}
