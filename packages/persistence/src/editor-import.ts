import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { EditorError, type EditorProbe } from '../../contracts/src/studio-editor';
import type {
  EditorImportPersistencePort,
  EditorImportMetadata,
  EditorImportCommit,
  EditorImportArchive,
  EditorImportStorage,
  EditorImportResult,
  EditorLibraryImportedSourceView,
} from '../../contracts/src/editor-import';
import { canonicalEditorJson, editorSha256 } from '../../domain/src/editor-canonical';
import { validateEditorProbe } from '../../domain/src/editor';

type Row = Record<string, string | number | null>;
/** All import receipts, bindings and source rows share the existing 035 transaction. */
export class EditorImportRepository implements EditorImportPersistencePort {
  public constructor(
    private readonly db: DatabaseSync,
    private readonly transaction: <T>(work: () => T) => T,
    private readonly now: () => string,
    private readonly audit: (
      commandId: string,
      action: string,
      assetId: string,
      details: Record<string, unknown>,
    ) => void,
  ) {}
  private row(sql: string, ...values: SQLInputValue[]) {
    return this.db.prepare(sql).get(...values) as Row | undefined;
  }
  private run(sql: string, ...values: SQLInputValue[]) {
    this.db.prepare(sql).run(...values);
  }
  public scope(projectId: string, contentId: string) {
    if (
      !this.row(
        'SELECT id FROM studio_workspace_content_items WHERE id=? AND project_id=?',
        contentId,
        projectId,
      )
    )
      throw new EditorError('EDITOR_SCOPE_MISMATCH');
  }
  private receiptRow(commandId: string, digest: string) {
    const row = this.row(
      'SELECT request_digest,response_json FROM studio_edit_receipts WHERE command_id=?',
      commandId,
    );
    if (row && row.request_digest !== digest) throw new EditorError('EDITOR_COMMAND_ID_REUSED');
    return row;
  }
  public receipt(metadata: EditorImportMetadata, requestDigest: string) {
    this.scope(metadata.projectId, metadata.contentId);
    const receipt = this.receiptRow(metadata.commandId, requestDigest);
    if (!receipt) return null;
    const result = JSON.parse(String(receipt.response_json)) as EditorImportResult;
    const row = this.row(
      `SELECT a.provenance_json FROM studio_imported_assets a JOIN studio_editor_imported_sources s ON s.imported_asset_id=a.id JOIN studio_import_content_bindings b ON b.source_id=s.source_id WHERE s.source_id=? AND b.content_id=?`,
      result.sourceId,
      metadata.contentId,
    );
    const provenance = row
      ? (JSON.parse(String(row.provenance_json)) as {
          principal?: string;
          projectId?: string;
          contentId?: string;
        })
      : null;
    const storage = this.storage(result.importedAssetId, true);
    if (
      !storage ||
      provenance?.principal !== metadata.principal ||
      provenance.projectId !== metadata.projectId ||
      provenance.contentId !== metadata.contentId
    )
      throw new EditorError('EDITOR_COMMAND_ID_REUSED');
    return { result, storage };
  }
  public commit(input: EditorImportCommit) {
    return this.transaction(() => {
      const { metadata: m, result: r, probe: p } = input;
      this.scope(m.projectId, m.contentId);
      const replay = this.receipt(m, input.requestDigest);
      if (replay) return replay.result;
      validateEditorProbe(p);
      if (p.status !== 'supported' || p.evidence !== 'ffprobe')
        throw new EditorError('EDITOR_IMPORT_INVALID');
      const now = this.now();
      let workspace = this.row(
        'SELECT workspace_id FROM studio_edit_project_workspaces WHERE project_id=?',
        m.projectId,
      )?.workspace_id;
      if (!workspace) {
        workspace = `ews_${editorSha256(m.projectId).slice(0, 32)}`;
        this.run(
          "INSERT INTO studio_edit_workspaces VALUES (?,'project',?,1,NULL,?,?)",
          workspace,
          workspace,
          now,
          now,
        );
        this.run(
          "INSERT INTO studio_edit_project_workspaces VALUES (?,'project',?)",
          workspace,
          m.projectId,
        );
      }
      this.run(
        'INSERT INTO studio_imported_assets VALUES (?,?,?,?,?,?,?,?,?,1,NULL,?,?)',
        r.importedAssetId,
        workspace,
        input.mediaKind,
        input.mimeType,
        input.sizeBytes,
        input.sha256,
        input.internalRelativePath,
        m.originalBasename,
        canonicalEditorJson({
          origin: 'user_import',
          principal: m.principal,
          projectId: m.projectId,
          contentId: m.contentId,
          commandId: m.commandId,
        }),
        now,
        now,
      );
      this.run(
        "INSERT INTO studio_editor_sources VALUES (?,?,'imported_media',?,?,NULL,?,?)",
        r.sourceId,
        workspace,
        input.sha256,
        input.mediaKind,
        r.sourceId,
        now,
      );
      this.run(
        "INSERT INTO studio_editor_imported_sources VALUES (?,'imported_media',?)",
        r.sourceId,
        r.importedAssetId,
      );
      this.run('INSERT INTO studio_import_content_bindings VALUES (?,?)', r.sourceId, m.contentId);
      this.run(
        'INSERT INTO studio_media_probes VALUES (?,?,?,?,?,?,?,?,?)',
        r.sourceId,
        p.profileDigest,
        input.sha256,
        p.resultDigest,
        p.toolDigest,
        p.status,
        p.evidence,
        canonicalEditorJson(p),
        now,
      );
      this.run(
        "INSERT INTO studio_edit_receipts VALUES (?,?,'creation','importMedia',?,'person',NULL,NULL,1,?,?)",
        m.commandId,
        input.requestDigest,
        r.importedAssetId,
        canonicalEditorJson(r),
        now,
      );
      this.run(
        'INSERT INTO studio_import_receipts VALUES (?,?,?,?,?,?)',
        m.commandId,
        input.requestDigest,
        r.sourceId,
        r.importedAssetId,
        canonicalEditorJson(r),
        now,
      );
      this.audit(m.commandId, 'studio_editor_import', r.importedAssetId, {
        projectId: m.projectId,
        contentId: m.contentId,
        sourceId: r.sourceId,
        revision: 1,
      });
      return r;
    });
  }
  public referenced(relativePath: string) {
    return !!this.row(
      'SELECT id FROM studio_imported_assets WHERE internal_relative_path=?',
      relativePath,
    );
  }
  public storage(assetId: string, includeArchived = false): EditorImportStorage | null {
    const a = this.row(
      `SELECT a.*,b.content_id,c.project_id FROM studio_imported_assets a JOIN studio_editor_imported_sources s ON s.imported_asset_id=a.id JOIN studio_import_content_bindings b ON b.source_id=s.source_id JOIN studio_workspace_content_items c ON c.id=b.content_id WHERE a.id=? AND (?=1 OR a.archived_at IS NULL)`,
      assetId,
      includeArchived ? 1 : 0,
    );
    return a
      ? {
          importedAssetId: assetId,
          projectId: String(a.project_id),
          contentId: String(a.content_id),
          sha256: String(a.sha256),
          sizeBytes: Number(a.size_bytes),
          mimeType: String(a.mime_type),
          internalRelativePath: String(a.internal_relative_path),
        }
      : null;
  }
  private pinned(sourceId: string) {
    // No head/archive filters: undo, old Film pins and restorable assemblies retain sources.
    return (
      !!this.row(
        `SELECT 1 FROM studio_timeline_revision_sources WHERE source_id=? LIMIT 1`,
        sourceId,
      ) ||
      !!this.row(
        `SELECT 1 FROM studio_film_revision_refs f JOIN studio_timeline_revision_sources s ON s.timeline_id=f.scene_timeline_id AND s.timeline_revision=f.scene_timeline_revision WHERE s.source_id=? LIMIT 1`,
        sourceId,
      ) ||
      !!this.row('SELECT 1 FROM studio_render_spec_sources WHERE source_id=? LIMIT 1', sourceId) ||
      !!this.row(
        `SELECT 1 FROM studio_edit_proposals p,json_tree(p.document_json) j WHERE (j.key='sourceId' AND j.value=?) OR (j.key='segmentId' AND j.value IN (SELECT segment_id FROM studio_segment_revisions WHERE source_id=?)) LIMIT 1`,
        sourceId,
        sourceId,
      )
    );
  }
  public archive(input: EditorImportArchive) {
    return this.transaction(() => {
      this.scope(input.projectId, input.contentId);
      const digest = editorSha256({
        kind: input.restore ? 'restoreImportedMedia' : 'archiveImportedMedia',
        ...input,
      });
      const replay = this.receiptRow(input.commandId, digest);
      if (replay) return JSON.parse(String(replay.response_json)) as EditorImportResult;
      const asset = this.row(
        `SELECT a.* FROM studio_imported_assets a JOIN studio_editor_imported_sources s ON s.imported_asset_id=a.id JOIN studio_import_content_bindings b ON b.source_id=s.source_id WHERE s.source_id=? AND b.content_id=?`,
        input.sourceId,
        input.contentId,
      );
      if (!asset) throw new EditorError('EDITOR_SCOPE_MISMATCH');
      if (Number(asset.revision) !== input.expectedRevision)
        throw new EditorError('EDITOR_REVISION_CONFLICT');
      if ((asset.archived_at !== null) !== input.restore) throw new EditorError('EDITOR_ARCHIVED');
      if (!input.restore && this.pinned(input.sourceId))
        throw new EditorError('EDITOR_SOURCE_PINNED');
      const previous = this.row(
        "SELECT response_json FROM studio_edit_receipts WHERE target_kind='importedMedia' AND target_id=? ORDER BY result_revision DESC LIMIT 1",
        String(asset.id),
      );
      const restoreIds = previous
        ? ((JSON.parse(String(previous.response_json)) as { archivedSegmentIds?: string[] })
            .archivedSegmentIds ?? [])
        : [];
      const segments = this.db
        .prepare(
          `SELECT s.id,s.revision,s.archived_at FROM studio_segments s JOIN studio_segment_revisions r ON r.segment_id=s.id AND r.revision=s.revision WHERE r.source_id=?`,
        )
        .all(input.sourceId) as Row[];
      const changed: string[] = [],
        now = this.now();
      for (const s of segments) {
        if (
          input.restore
            ? !restoreIds.includes(String(s.id)) || s.archived_at === null
            : s.archived_at !== null
        )
          continue;
        this.run(
          `INSERT INTO studio_segment_revisions SELECT segment_id,revision+1,source_id,probe_profile_digest,asset_digest,in_pts,out_pts,timebase_num,timebase_den,streams_json,? FROM studio_segment_revisions WHERE segment_id=? AND revision=?`,
          now,
          String(s.id),
          Number(s.revision),
        );
        this.run(
          'UPDATE studio_segments SET revision=revision+1,archived_at=?,updated_at=? WHERE id=?',
          input.restore ? null : now,
          now,
          String(s.id),
        );
        changed.push(String(s.id));
      }
      this.run(
        'UPDATE studio_imported_assets SET revision=revision+1,archived_at=?,updated_at=? WHERE id=?',
        input.restore ? null : now,
        now,
        String(asset.id),
      );
      const result = {
        sourceId: input.sourceId,
        importedAssetId: String(asset.id),
        revision: input.expectedRevision + 1,
        commandId: input.commandId,
        archivedSegmentIds: changed,
      };
      this.run(
        "INSERT INTO studio_edit_receipts VALUES (?,?,'root','importedMedia',?,'person',NULL,?,?,?,?)",
        input.commandId,
        digest,
        String(asset.id),
        input.expectedRevision,
        result.revision,
        canonicalEditorJson(result),
        now,
      );
      this.audit(
        input.commandId,
        input.restore ? 'studio_editor_import_restore' : 'studio_editor_import_archive',
        String(asset.id),
        {
          projectId: input.projectId,
          contentId: input.contentId,
          sourceId: input.sourceId,
          revision: result.revision,
        },
      );
      return result;
    });
  }
  public list(contentId: string): EditorLibraryImportedSourceView[] {
    return (
      this.db
        .prepare(
          `SELECT a.*,s.source_id,ir.request_id,p.document_json FROM studio_imported_assets a JOIN studio_editor_imported_sources s ON s.imported_asset_id=a.id JOIN studio_import_content_bindings b ON b.source_id=s.source_id LEFT JOIN studio_import_receipts ir ON ir.source_id=s.source_id JOIN studio_media_probes p ON p.source_id=s.source_id WHERE b.content_id=? ORDER BY a.created_at,a.id`,
        )
        .all(contentId) as Row[]
    ).map((a) => {
      const probe = JSON.parse(String(a.document_json)) as EditorProbe;
      const durationMs = Math.max(
        0,
        ...probe.streams.map((s) =>
          s.endPTS === null ? 0 : (Number(s.endPTS) * s.timebase.num * 1000) / s.timebase.den,
        ),
      );
      const segments = (
        this.db
          .prepare(
            `SELECT s.id,s.owner_id,s.revision,s.archived_at,r.in_pts,r.out_pts,r.timebase_num,r.timebase_den,r.streams_json FROM studio_segments s JOIN studio_segment_revisions r ON r.segment_id=s.id AND r.revision=s.revision WHERE r.source_id=? ORDER BY s.created_at,s.id`,
          )
          .all(String(a.source_id)) as Row[]
      ).map((s) => ({
        segmentId: String(s.id),
        ownerId: String(s.owner_id),
        revision: Number(s.revision),
        archived: s.archived_at !== null,
        inPTS: String(s.in_pts),
        outPTS: String(s.out_pts),
        timebase: { num: Number(s.timebase_num), den: Number(s.timebase_den) },
        streams: JSON.parse(String(s.streams_json)) as number[],
      }));
      return {
        sourceId: String(a.source_id),
        importedAssetId: String(a.id),
        revision: Number(a.revision),
        commandId: String(a.request_id),
        originalBasename: String(a.original_basename),
        mimeType: String(a.mime_type),
        mediaKind: a.media_kind as 'audio' | 'video',
        durationMs,
        hasAudio: probe.streams.some((s) => s.kind === 'audio'),
        hasVideo: probe.streams.some((s) => s.kind === 'video'),
        probeStatus: probe.status,
        archivedAt: a.archived_at as string | null,
        sha256: String(a.sha256),
        sizeBytes: Number(a.size_bytes),
        probe,
        isPinnedInTimelines: this.pinned(String(a.source_id)),
        segments,
      };
    });
  }
}
