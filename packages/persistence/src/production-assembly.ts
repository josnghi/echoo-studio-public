import type { DatabaseSync } from 'node:sqlite';
import {
  productionDraftSchema,
  productionFinishingSchema,
  type ProductionDraft,
} from '../../contracts/src/production-board';
import { editorSha256 } from '../../domain/src/editor-canonical';
import { FILM_TRUE_PEAK_CEILING_DBTP } from '../../domain/src/render-loudness';

export function productionDraftCommand(runId: string): string {
  return 'production_draft_' + editorSha256(runId);
}

function readProductionDraft(db: DatabaseSync, runId: string): ProductionDraft | null {
  const commandId = productionDraftCommand(runId);
  const row = db
    .prepare(
      `SELECT a.id AS assemblyId,a.title,t.id AS timelineId,t.revision AS timelineRevision
    FROM studio_edit_receipts r JOIN studio_assemblies a ON a.id=r.target_id
    JOIN studio_timelines t ON t.assembly_id=a.id
    JOIN studio_edit_content_owners o ON o.owner_id=a.owner_id
    JOIN production_runs p ON p.content_id=o.content_id
    WHERE r.command_id=? AND p.id=? AND o.scope='film' AND a.archived_at IS NULL`,
    )
    .get(commandId, runId);
  return row ? productionDraftSchema.parse({ commandId, ...row }) : null;
}

function sameProductionCutRange(
  db: DatabaseSync,
  draft: ProductionDraft,
  originalRevision: number,
  shotId: string,
  fileSha256: string,
): boolean {
  const ranges = db.prepare(`
    SELECT json_array(s.asset_digest, clip.value ->> '$.sourceInPTS', clip.value ->> '$.sourceOutPTS',
      r.timebase_num, r.timebase_den, clip.value -> '$.lanes', clip.value -> '$.speed') AS span,
      s.asset_digest AS digest
    FROM studio_film_revision_refs f
    JOIN studio_timeline_revisions t ON t.timeline_id=f.scene_timeline_id AND t.revision=f.scene_timeline_revision
    JOIN studio_timeline_revision_sources s ON s.timeline_id=t.timeline_id AND s.timeline_revision=t.revision
    JOIN studio_segments a ON a.id=s.segment_id
    JOIN studio_edit_content_owners owner ON owner.owner_id=a.owner_id AND owner.scope='shot'
    JOIN studio_shots shot ON shot.content_id=owner.content_id AND shot.scene_order=owner.scene_order
      AND owner.canonical_discriminator=CASE WHEN shot.is_primary=1 THEN 'legacy_primary' ELSE shot.shot_id END
    JOIN studio_segment_revisions r ON r.segment_id=s.segment_id AND r.revision=s.segment_revision
    JOIN json_each(t.document_json, '$.clips') clip ON clip.value ->> '$.id'=s.clip_id
    WHERE f.timeline_id=? AND f.timeline_revision=? AND shot.shot_id=?
      AND clip.value ->> '$.archived'=0 AND clip.value ->> '$.enabled'=1
    ORDER BY span`);
  const original = ranges.all(draft.timelineId, originalRevision, shotId);
  const current = ranges.all(draft.timelineId, draft.timelineRevision, shotId);
  return (
    original.some(({ digest }) => digest === fileSha256) &&
    current.length === original.length &&
    current.every(({ span }, index) => span === original[index]?.span)
  );
}

function readProductionFinishing(db: DatabaseSync, draft: ProductionDraft) {
  const row = db
    .prepare(
      `
    SELECT revision AS timelineRevision,
           CASE WHEN json_type(document_json, '$.audioFinishing') = 'object' OR EXISTS (
             SELECT 1 FROM json_each(document_json, '$.clips') clip
             WHERE json_extract(clip.value, '$.archived') = 0
               AND json_extract(clip.value, '$.enabled') = 1
           ) THEN 1 ELSE 0 END AS audioPlanApplied,
           CASE WHEN json_type(document_json, '$.subtitles') IS NULL THEN 'none'
                WHEN json_extract(document_json, '$.subtitles.ref.filmTimelineId') = timeline_id
                 AND json_extract(document_json, '$.subtitles.ref.filmRevision') = revision
                  THEN 'current'
                ELSE 'needs_reconform' END AS subtitleState
      FROM studio_timeline_revisions
     WHERE timeline_id=? AND revision=? AND assembly_id=?
       AND json_extract(document_json, '$.documentKind') = 'film'
  `,
    )
    .get(draft.timelineId, draft.timelineRevision, draft.assemblyId);
  return row
    ? productionFinishingSchema.parse({ ...row, audioPlanApplied: row.audioPlanApplied === 1 })
    : undefined;
}

function productionDraftExported(
  db: DatabaseSync,
  contentId: string,
  draft: ProductionDraft,
): boolean {
  return Boolean(
    db
      .prepare(
        `SELECT 1 FROM studio_derived_assets a
    JOIN studio_render_specs s ON s.spec_digest=a.spec_digest
    JOIN studio_render_jobs j ON j.id=a.render_job_id AND j.spec_digest=s.spec_digest
    JOIN studio_render_exports e ON e.asset_id=a.id
    WHERE a.content_id=? AND s.assembly_id=? AND s.timeline_id=? AND s.timeline_revision=?
      AND a.output_role='muxed' AND j.purpose='final' AND j.state='completed'
      AND e.state='exported'
      AND COALESCE((SELECT json_extract(promotion_manifest_json, '$.audioReceipt.finalLoudness.truePeakDbtp')
        FROM studio_render_attempts WHERE render_job_id=j.id AND promotion_manifest_json IS NOT NULL
        ORDER BY ordinal DESC LIMIT 1) > ?, 0)=0 LIMIT 1`,
      )
      .get(
        contentId,
        draft.assemblyId,
        draft.timelineId,
        draft.timelineRevision,
        FILM_TRUE_PEAK_CEILING_DBTP,
      ),
  );
}

export function productionAssemblyReader(db: DatabaseSync) {
  return {
    readDraft: readProductionDraft.bind(undefined, db),
    sameCutRange: sameProductionCutRange.bind(undefined, db),
    readFinishing: readProductionFinishing.bind(undefined, db),
    isExported: productionDraftExported.bind(undefined, db),
  };
}
