import { subtitleIsCurrent, validateSubtitles } from '../../domain/src/subtitle-document';
import { reconformSubtitles, subtitleSourceRanges } from '../../domain/src/subtitle-reconform';
import type { DraftBatchPort } from '../../contracts/src/ai-draft-cut';
import type { PreviewAudioSource } from '../../contracts/src/preview-audio';
import { shotCutClips, shotCutTrack } from '../../contracts/src/editor-shot-cut';
import { immutableEditorRevision } from './editor-revision-cache';
import { unavailableTimelineSources } from './film-eligibility';
import { createHash } from 'node:crypto';
import { duplicateAssemblyDocument } from '../../domain/src/editor-duplicate';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import {
  EditorError,
  editorCreateSchema,
  editorImportFixtureSchema,
  editorReadSchema,
  editorProbeSchema,
  editorCommandSchema,
  editorRootCommandSchema,
  editorProposalCreateSchema,
  workflowProposalCreateSchema,
  WORKFLOW_PROPOSAL_REGISTRY,
  SEGMENT_INTELLIGENCE_PROPOSAL_REGISTRY,
  type SegmentIntelligenceProposalCreate,
  type WorkflowProposalCreate,
  type EditorProposalCreate,
  type EditProposalV1,
  type EditorProposalSourceBinding,
  type EditorCommand,
  type EditorRootCommand,
  type EditorCommandResult,
  type EditorAssemblySnapshot,
  type TimelineDocumentV1,
  type EditorCreate,
  type EditorImportFixture,
  type EditorCreationResult,
  type EditorSourceRegistrationResult,
  type EditorRead,
  type EditorRecord,
  type EditorAssemblyPin,
  type EditorFilmReadBundle,
  type EditorFilmReadHooks,
  type EditorOperation,
  type EditorLibraryAssemblyView,
  type EditorLibraryOwnerView,
  type EditorLibrarySceneView,
  type EditorLibrarySceneAssemblyView,
  type EditorLibrarySegmentView,
  type EditorLibraryShotView,
  type EditorLibraryTakeView,
  type EditorLibraryView,
} from '../../contracts/src/studio-editor';
import {
  assertEditorCreationFeatures,
  editorTime,
  checkedEditorTime,
  validateEditorProbe,
  validateEditorRange,
  validateTimelineDocument,
  timelineExtent,
  nextTrackOrder,
} from '../../domain/src/editor';
import {
  validateEditorCoreDocument,
  editorDuration,
  editorFrame,
  parseEditorOperations,
  simulateEditorCommands,
} from '../../domain/src/editor-commands';
import { validateEditProposal } from '../../domain/src/editor-proposals';
import {
  flattenAssembly,
  compositionItems,
  compositionPin,
  compositionTranslation,
  removeComposition,
  type CompositionPlacement,
} from '../../domain/src/editor-composition';
import {
  PersistenceConflictError,
  type ApplicationPersistencePort,
} from '../../contracts/src/index';
import { rippleCompositionUpdate } from '../../domain/src/editor-composition-ripple';
import {
  isFilmDocument,
  filmDocumentV1Schema,
  type EditorDocument,
  type FilmDocumentV1,
  type FilmView,
  type SubtitleDocumentRef,
} from '../../contracts/src/studio-editor';
import {
  applyFilmOperations,
  filmSpans,
  filmExtent,
  filmPreviewItems,
  filmPreviewDifferences,
  filmClipOverlaps,
  validateFilmDocument,
  filmProfileMismatches,
  filmAudioDocument,
  filmPinKey,
} from '../../domain/src/editor-film';

export function editorCanonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(editorCanonical).join(',')}]`;
  if (value !== null && typeof value === 'object')
    return `{${Object.entries(value)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => `${JSON.stringify(k)}:${editorCanonical(v)}`)
      .join(',')}}`;
  return JSON.stringify(value);
}
export const editorHash = (value: unknown): string =>
  createHash('sha256').update(editorCanonical(value)).digest('hex');
type EditorHost = Pick<
  ApplicationPersistencePort,
  | 'resolveShotOwner'
  | 'resolvedShotOfJob'
  | 'getAsset'
  | 'listUsableProviderResults'
  | 'listProviderCandidates'
  | 'recordAudit'
>;
type Row = Record<string, string | number | bigint | null>;
export type EditorDatabase = DatabaseSync;
/** Baseline cold read-model slice was 281.6 ms at 300 refs. Pages of 32 bound that work
 * to roughly one tenth before yielding; actual page maxima are recorded by the heartbeat. */
export const FILM_REF_READ_PAGE_SIZE = 32;
function filmRequired<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new EditorError('EDITOR_FILM_INTEGRITY');
  return value;
}
/** Control-plane-owned repository; it never opens a second connection or starts a worker. */
export class StudioEditorRepository {
  /** Group history lives in the existing immutable root receipt; authoring revisions stay intact. */
  public draftBatch(
    command: Parameters<DraftBatchPort['editorDraftBatch']>[0],
    apply: Parameters<DraftBatchPort['editorDraftBatch']>[1],
    correlationId: string,
  ): EditorCommandResult {
    return this.transaction(() => {
      const digest = editorHash(command);
      const old = this.replay(command.commandId, digest);
      if (old) {
        const { _draftHistory: _history, ...result } = old as EditorCommandResult & {
          _draftHistory?: unknown;
        };
        void _history;
        return result;
      }
      const rows = (table: 'studio_edit_owners' | 'studio_assemblies' | 'studio_segments') =>
        this.db
          .prepare(
            table === 'studio_edit_owners'
              ? 'SELECT o.* FROM studio_edit_owners o JOIN studio_edit_content_owners c ON c.owner_id=o.id WHERE c.content_id=? ORDER BY o.rowid'
              : `SELECT r.* FROM ${table} r JOIN studio_edit_content_owners c ON c.owner_id=r.owner_id WHERE c.content_id=? ORDER BY r.rowid`,
          )
          .all(command.contentId) as Row[];
      const owners = rows('studio_edit_owners'),
        assemblies = rows('studio_assemblies'),
        segments = rows('studio_segments');
      const timelines = assemblies.flatMap((a) => {
        const t = this.row(
          'SELECT id,revision FROM studio_timelines WHERE assembly_id=? AND archived_at IS NULL',
          String(a.id),
        );
        return t ? [{ id: String(t.id), revision: Number(t.revision) }] : [];
      });
      // Child commands use the same connection and the enclosing BEGIN IMMEDIATE.
      const scoped = new StudioEditorRepository(this.db, this.host, (work) => work(), this.now);
      const response = apply({
        editorRead: scoped.read.bind(scoped),
        editorLibrary: scoped.library.bind(scoped),
        editorCreate: scoped.create.bind(scoped),
        editorCommand: scoped.command.bind(scoped),
        editorRootCommand: scoped.rootCommand.bind(scoped),
        editorRegisterProbedSource: scoped.registerProbedSource.bind(scoped),
      });
      const history = {
        timelines: timelines.flatMap((before) => {
          const after = scoped.require('studio_timelines', before.id);
          return Number(after.revision) === before.revision
            ? []
            : [{ ...before, afterRevision: Number(after.revision) }];
        }),
        owners: rows('studio_edit_owners')
          .filter((o) => o.revision !== owners.find((b) => b.id === o.id)?.revision)
          .map((o) => ({
            id: String(o.id),
            revision: Number(o.revision),
            before: owners.find((b) => b.id === o.id) ?? null,
          })),
        assemblies: rows('studio_assemblies')
          .filter((a) => !assemblies.some((b) => b.id === a.id))
          .map((a) => {
            const timeline = scoped.row(
              'SELECT id,revision FROM studio_timelines WHERE assembly_id=?',
              String(a.id),
            );
            return {
              id: String(a.id),
              revision: Number(a.revision),
              timelineId: String(timeline?.id),
              timelineRevision: Number(timeline?.revision),
            };
          }),
        segments: rows('studio_segments')
          .filter((s) => !segments.some((b) => b.id === s.id))
          .map((s) => ({ id: String(s.id), revision: Number(s.revision) })),
      };
      this.run(
        "INSERT INTO studio_edit_receipts VALUES (?,?,'root','assembly',?,?,NULL,0,1,?,?)",
        command.commandId,
        digest,
        response.id,
        command.actorKind,
        editorCanonical({ ...response, _draftHistory: history }),
        this.now(),
      );
      this.host.recordAudit(correlationId, 'studio_editor_command', response.id, { revision: 1 });
      return response;
    });
  }
  private undoDraft(
    input: Extract<EditorRootCommand, { kind: 'undoAiDraft' }>,
    digest: string,
    correlationId: string,
  ): EditorCommandResult {
    const receipt = this.row(
      'SELECT response_json FROM studio_edit_receipts WHERE command_id=?',
      input.draftCommandId,
    );
    if (!receipt) throw new EditorError('EDITOR_NOT_FOUND');
    const original = JSON.parse(String(receipt.response_json)) as EditorCommandResult & {
      _draftHistory?: {
        timelines?: Array<{ id: string; revision: number; afterRevision: number }>;
        owners: Array<{ id: string; revision: number; before: Row | null }>;
        assemblies: Array<{
          id: string;
          revision: number;
          timelineId: string;
          timelineRevision: number;
        }>;
        segments: Array<{ id: string; revision: number }>;
      };
    };
    const history = original._draftHistory;
    if (!history) throw new EditorError('EDITOR_HISTORY_CONFLICT');
    for (const t of history.timelines ?? [])
      if (Number(this.require('studio_timelines', t.id).revision) !== t.afterRevision)
        throw new EditorError('EDITOR_HISTORY_CONFLICT', [t.id]);
    // Normal history semantics: a later edit must not be silently discarded by grouped Undo.
    for (const o of history.owners)
      if (Number(this.require('studio_edit_owners', o.id).revision) !== o.revision)
        throw new EditorError('EDITOR_HISTORY_CONFLICT', [o.id]);
    for (const a of history.assemblies)
      if (
        Number(this.require('studio_assemblies', a.id).revision) !== a.revision ||
        Number(this.require('studio_timelines', a.timelineId).revision) !== a.timelineRevision
      )
        throw new EditorError('EDITOR_HISTORY_CONFLICT', [a.id]);
    for (const s of history.segments)
      if (Number(this.require('studio_segments', s.id).revision) !== s.revision)
        throw new EditorError('EDITOR_HISTORY_CONFLICT', [s.id]);
    const scoped = new StudioEditorRepository(this.db, this.host, (work) => work(), this.now),
      now = this.now();
    for (const t of history.timelines ?? []) {
      const head = this.require('studio_timelines', t.id);
      scoped.command(
        {
          schemaVersion: 1,
          actorKind: input.actorKind,
          commandId: `undo_${editorHash([input.commandId, t.id]).slice(0, 48)}`,
          timelineId: t.id,
          expectedTimelineRevision: t.afterRevision,
          expectedHistoryCursorId: head.history_cursor_id as string | null,
          operations: [{ kind: 'restoreRevision', revision: t.revision }],
        },
        correlationId,
      );
    }
    for (const o of history.owners)
      this.run(
        'UPDATE studio_edit_owners SET active_assembly_id=?,revision=revision+1,updated_at=? WHERE id=?',
        o.before?.active_assembly_id ?? null,
        now,
        o.id,
      );
    // Film first, then Scenes, then Shots: archived parents no longer pin their children.
    for (const a of [...history.assemblies].reverse())
      scoped.rootCommand(
        {
          schemaVersion: 1,
          actorKind: input.actorKind,
          commandId: `undo_${editorHash([input.commandId, a.id]).slice(0, 48)}`,
          kind: 'archiveAssembly',
          assemblyId: a.id,
          expectedAssemblyRevision: a.revision,
          expectedTimelineRevision: a.timelineRevision,
        },
        correlationId,
      );
    for (const s of history.segments)
      scoped.rootCommand(
        {
          schemaVersion: 1,
          actorKind: input.actorKind,
          commandId: `undo_${editorHash([input.commandId, s.id]).slice(0, 48)}`,
          kind: 'archiveSegment',
          segmentId: s.id,
          expectedSegmentRevision: s.revision,
        },
        correlationId,
      );
    const response: EditorCommandResult = {
      schemaVersion: 1,
      commandId: input.commandId,
      kind: input.kind,
      id: original.id,
      revision: 1,
      historyCursorId: null,
      allocated: [],
    };
    this.run(
      "INSERT INTO studio_edit_receipts VALUES (?,?,'root','assembly',?,?,NULL,0,1,?,?)",
      input.commandId,
      digest,
      original.id,
      input.actorKind,
      editorCanonical(response),
      now,
    );
    return response;
  }
  private renderReadCache:
    | {
        rows: Map<string, Row | undefined>;
        pins: Map<string, ReturnType<StudioEditorRepository['documentPinsUncached']>>;
        documents: Map<string, TimelineDocumentV1>;
      }
    | undefined;
  public enableRenderReadCache() {
    this.renderReadCache = { rows: new Map(), pins: new Map(), documents: new Map() };
  }
  public constructor(
    private readonly db: DatabaseSync,
    private readonly host: EditorHost,
    private readonly transaction: <T>(operation: () => T) => T,
    private readonly now: () => string,
    private readonly barrier?: (point: 'beforeCommit' | 'afterCommit') => void,
  ) {}
  private row(sql: string, ...values: SQLInputValue[]): Row | undefined {
    const key = this.renderReadCache
      ? JSON.stringify([sql, values], (_key, value: unknown) =>
          typeof value === 'bigint' ? String(value) : value,
        )
      : '';
    if (this.renderReadCache?.rows.has(key)) {
      const row = this.renderReadCache.rows.get(key);
      return row ? { ...row } : undefined;
    }
    const statement = this.db.prepare(sql);
    statement.setReadBigInts(true);
    const result = statement.get(...values) as Row | undefined;
    this.renderReadCache?.rows.set(key, result);
    return result;
  }
  private run(sql: string, ...values: SQLInputValue[]): void {
    this.db.prepare(sql).run(...values);
  }
  private require(table: string, id: string): Row {
    const row = this.row(`SELECT * FROM ${table} WHERE id = ?`, id);
    if (!row) throw new EditorError('EDITOR_NOT_FOUND');
    if (row.archived_at !== null && row.archived_at !== undefined)
      throw new EditorError('EDITOR_ARCHIVED');
    return row;
  }
  private content(ownerId: string): Row {
    this.require('studio_edit_owners', ownerId);
    const row = this.row(
      'SELECT c.*, o.workspace_id FROM studio_edit_content_owners c JOIN studio_edit_owners o ON o.id=c.owner_id WHERE owner_id=?',
      ownerId,
    );
    if (!row) throw new EditorError('EDITOR_SCOPE_MISMATCH');
    this.require('studio_edit_workspaces', String(row.workspace_id));
    return row;
  }
  private sameContent(workspaceId: string, contentId: string): void {
    this.require('studio_edit_workspaces', workspaceId);
    if (
      !this.row(
        'SELECT c.id FROM studio_workspace_content_items c JOIN studio_edit_project_workspaces w ON w.project_id=c.project_id WHERE w.workspace_id=? AND c.id=?',
        workspaceId,
        contentId,
      )
    )
      throw new EditorError('EDITOR_SCOPE_MISMATCH');
  }
  private shotOwner(contentId: string, sceneOrder: number, shotId: string | null) {
    try {
      return this.host.resolveShotOwner(contentId, sceneOrder, shotId);
    } catch (error) {
      if (error instanceof PersistenceConflictError) throw new EditorError('EDITOR_SCOPE_MISMATCH');
      throw error;
    }
  }
  private probe(
    sourceId: string,
    digest: string,
    probe: (EditorCreate & { kind: 'generatedSource' }) | EditorImportFixture,
    now: string,
  ): void {
    validateEditorProbe(probe.probe);
    this.run(
      'INSERT INTO studio_media_probes VALUES (?,?,?,?,?,?,?,?,?)',
      sourceId,
      probe.probe.profileDigest,
      digest,
      probe.probe.resultDigest,
      probe.probe.toolDigest,
      probe.probe.status,
      probe.probe.evidence,
      editorCanonical(probe.probe),
      now,
    );
  }
  private verifyGenerated(ownerId: string, assetId: string, digest: string): { resultId: string } {
    const owner = this.content(ownerId);
    const asset = this.host.getAsset(assetId);
    if (asset?.sha256 !== digest || !asset.mimeType.startsWith('video/'))
      throw new EditorError('EDITOR_SOURCE_UNAVAILABLE');
    const job = this.row('SELECT job_id FROM assets WHERE id=?', assetId);
    const jobId = String(job?.job_id);
    const result = this.host
      .listUsableProviderResults(jobId)
      .find((r) => r.assetId === assetId && r.variant === 'original');
    if (
      !result ||
      !this.host
        .listProviderCandidates(jobId)
        .some((c) => c.providerResultId === result.id && c.disposition === 'completed')
    )
      throw new EditorError('EDITOR_SOURCE_UNAVAILABLE');
    const target = this.host.resolvedShotOfJob(jobId);
    if (
      owner.scope === 'shot' &&
      target &&
      target.contentId === owner.content_id &&
      target.sceneOrder !== Number(owner.scene_order)
    )
      throw new EditorError('EDITOR_TAKE_NOT_FROM_SHOT');
    if (
      !target ||
      target.contentId !== owner.content_id ||
      (owner.scope !== 'film' && target.sceneOrder !== Number(owner.scene_order))
    )
      throw new EditorError('EDITOR_SCOPE_MISMATCH');
    if (owner.scope === 'shot') {
      const shot = this.shotOwner(target.contentId, target.sceneOrder, target.storedShotId);
      const discriminator = shot.kind === 'shot' ? shot.shotId : 'legacy_primary';
      if (owner.canonical_discriminator !== discriminator)
        throw new EditorError('EDITOR_TAKE_NOT_FROM_SHOT');
    }
    return { resultId: result.id };
  }
  public previewAudioSource(contentId: string, sourceId: string): PreviewAudioSource | null {
    try {
      const source = this.require('studio_editor_sources', sourceId);
      this.sameContent(String(source.workspace_id), contentId);
      let asset: Row | undefined;
      if (source.kind === 'generated_take') {
        const binding = this.row(
          'SELECT * FROM studio_editor_generated_sources WHERE source_id=?',
          sourceId,
        );
        if (!binding || this.content(String(binding.owner_id)).content_id !== contentId)
          return null;
        this.verifyGenerated(
          String(binding.owner_id),
          String(binding.asset_id),
          String(source.sha256),
        );
        asset = this.row(
          'SELECT id,sha256,size_bytes,internal_relative_path FROM assets WHERE id=?',
          String(binding.asset_id),
        );
      } else {
        asset = this.row(
          `SELECT a.id,a.sha256,a.size_bytes,a.internal_relative_path FROM studio_imported_assets a
          JOIN studio_editor_imported_sources s ON s.imported_asset_id=a.id
          JOIN studio_import_content_bindings b ON b.source_id=s.source_id
          WHERE s.source_id=? AND b.content_id=? AND a.archived_at IS NULL`,
          sourceId,
          contentId,
        );
      }
      if (!asset || asset.sha256 !== source.sha256) return null;
      return {
        assetId: String(asset.id),
        sha256: String(asset.sha256),
        sizeBytes: Number(asset.size_bytes),
        internalRelativePath: String(asset.internal_relative_path),
      };
    } catch (error) {
      if (error instanceof EditorError) return null;
      throw error;
    }
  }
  public generatedSourceForAsset(assetId: string): {
    sourceId: string;
    sha256: string;
    probes: Array<{ profileDigest: string; status: 'supported' | 'unsupported' }>;
  } | null {
    const source = this.row(
      'SELECT g.source_id, s.sha256 FROM studio_editor_generated_sources g JOIN studio_editor_sources s ON s.id=g.source_id WHERE g.asset_id=?',
      assetId,
    );
    if (!source) return null;
    const probes = this.db
      .prepare(
        'SELECT probe_profile_digest, status FROM studio_media_probes WHERE source_id=? ORDER BY probe_profile_digest',
      )
      .all(String(source.source_id)) as Array<{
      probe_profile_digest: string;
      status: 'supported' | 'unsupported';
    }>;
    return {
      sourceId: String(source.source_id),
      sha256: String(source.sha256),
      probes: probes.map((p) => ({ profileDigest: p.probe_profile_digest, status: p.status })),
    };
  }
  /**
   * M07 2a: idempotent per asset and probe profile. An existing source for the asset keeps its id;
   * a new probe profile adds only its immutable probe row; a known profile writes nothing.
   */
  public registerProbedSource(
    raw: Extract<EditorCreate, { kind: 'generatedSource' }>,
    correlationId: string,
  ): EditorSourceRegistrationResult {
    const parsed = editorCreateSchema.safeParse(raw);
    if (!parsed.success || parsed.data.kind !== 'generatedSource')
      throw new EditorError('EDITOR_DOCUMENT_INVALID');
    const input = parsed.data;
    if (input.probe.evidence !== 'ffprobe') throw new EditorError('EDITOR_FEATURE_UNSUPPORTED');
    const result = (created: EditorSourceRegistrationResult['created'], sourceId: string) => ({
      schemaVersion: 1 as const,
      sourceId,
      probeProfileDigest: input.probe.profileDigest,
      status: input.probe.status,
      created,
    });
    const existing = this.transaction(() => {
      const source = this.generatedSourceForAsset(input.assetId);
      if (!source) return null;
      if (source.sha256 !== input.sha256) throw new EditorError('EDITOR_SOURCE_UNAVAILABLE');
      const stored = this.row(
        'SELECT status FROM studio_media_probes WHERE source_id=? AND probe_profile_digest=?',
        source.sourceId,
        input.probe.profileDigest,
      );
      if (stored)
        return {
          ...result('none', source.sourceId),
          status: stored.status as EditorSourceRegistrationResult['status'],
        };
      this.probe(source.sourceId, source.sha256, input, this.now());
      this.host.recordAudit(correlationId, 'studio_editor_probe_add', source.sourceId, {
        status: input.probe.status,
      });
      return result('probe', source.sourceId);
    });
    if (existing) return existing;
    const created = this.create(input, correlationId);
    return result('source', created.id);
  }
  public create(
    raw: EditorCreate | EditorImportFixture,
    correlationId: string,
    fixture = false,
  ): EditorCreationResult {
    const parsed = fixture
      ? editorImportFixtureSchema.safeParse(raw)
      : editorCreateSchema.safeParse(raw);
    if (!parsed.success) throw new EditorError('EDITOR_DOCUMENT_INVALID');
    const input = parsed.data;
    const digest = editorHash(input);
    const result = this.transaction(() => {
      const receipt = this.row(
        'SELECT * FROM studio_edit_receipts WHERE command_id=?',
        input.commandId,
      );
      if (receipt) {
        if (receipt.request_digest !== digest) throw new EditorError('EDITOR_COMMAND_ID_REUSED');
        return JSON.parse(String(receipt.response_json)) as EditorCreationResult;
      }
      const now = this.now();
      const root = (table: string) => {
        if (this.row(`SELECT id FROM ${table} WHERE id=?`, input.id))
          throw new EditorError('EDITOR_REVISION_CONFLICT');
      };
      switch (input.kind) {
        case 'workspace':
          root('studio_edit_workspaces');
          if (!this.row('SELECT id FROM projects WHERE id=?', input.projectId))
            throw new EditorError('EDITOR_NOT_FOUND');
          if (
            this.row(
              'SELECT workspace_id FROM studio_edit_project_workspaces WHERE project_id=?',
              input.projectId,
            )
          )
            throw new EditorError('EDITOR_REVISION_CONFLICT');
          this.run(
            "INSERT INTO studio_edit_workspaces VALUES (?,'project',?,1,NULL,?,?)",
            input.id,
            input.id,
            now,
            now,
          );
          this.run(
            "INSERT INTO studio_edit_project_workspaces VALUES (?,'project',?)",
            input.id,
            input.projectId,
          );
          break;
        case 'owner':
          root('studio_edit_owners');
          this.createContentOwner(input, now);
          break;
        case 'generatedSource': {
          root('studio_editor_sources');
          const owner = this.content(input.ownerId);
          if (owner.workspace_id !== input.workspaceId)
            throw new EditorError('EDITOR_SCOPE_MISMATCH');
          const binding = this.verifyGenerated(input.ownerId, input.assetId, input.sha256);
          if (
            this.row(
              'SELECT source_id FROM studio_editor_generated_sources WHERE asset_id=?',
              input.assetId,
            )
          )
            throw new EditorError('EDITOR_REVISION_CONFLICT');
          if (!input.probe.streams.some((s) => s.kind === 'video'))
            throw new EditorError('EDITOR_SOURCE_UNAVAILABLE');
          this.run(
            "INSERT INTO studio_editor_sources VALUES (?,?,'generated_take',?,'video',?,NULL,?)",
            input.id,
            input.workspaceId,
            input.sha256,
            input.id,
            now,
          );
          this.run(
            "INSERT INTO studio_editor_generated_sources VALUES (?,'generated_take',?,?,?)",
            input.id,
            input.assetId,
            binding.resultId,
            input.ownerId,
          );
          this.probe(input.id, input.sha256, input, now);
          break;
        }
        case 'importFixture': {
          root('studio_editor_sources');
          this.sameContent(input.workspaceId, input.contentId);
          if (this.row('SELECT id FROM studio_imported_assets WHERE id=?', input.importedAssetId))
            throw new EditorError('EDITOR_REVISION_CONFLICT');
          if (
            !input.mimeType.startsWith(`${input.mediaKind}/`) ||
            !input.probe.streams.some((s) => s.kind === input.mediaKind)
          )
            throw new EditorError('EDITOR_SOURCE_UNAVAILABLE');
          this.run(
            'INSERT INTO studio_imported_assets VALUES (?,?,?,?,?,?,?,?,?,1,NULL,?,?)',
            input.importedAssetId,
            input.workspaceId,
            input.mediaKind,
            input.mimeType,
            input.sizeBytes,
            input.sha256,
            `fixtures/${input.sha256}`,
            input.originalBasename,
            editorCanonical(input.provenance),
            now,
            now,
          );
          this.run(
            "INSERT INTO studio_editor_sources VALUES (?,?,'imported_media',?,?,NULL,?,?)",
            input.id,
            input.workspaceId,
            input.sha256,
            input.mediaKind,
            input.id,
            now,
          );
          this.run(
            "INSERT INTO studio_editor_imported_sources VALUES (?,'imported_media',?)",
            input.id,
            input.importedAssetId,
          );
          this.run(
            'INSERT INTO studio_import_content_bindings VALUES (?,?)',
            input.id,
            input.contentId,
          );
          this.probe(input.id, input.sha256, input, now);
          break;
        }
        case 'segment': {
          root('studio_segments');
          const owner = this.content(input.ownerId);
          const source = this.require('studio_editor_sources', input.sourceId);
          if (source.workspace_id !== owner.workspace_id)
            throw new EditorError('EDITOR_SCOPE_MISMATCH');
          if (source.sha256 !== input.sha256) throw new EditorError('EDITOR_SOURCE_UNAVAILABLE');
          if (source.kind === 'generated_take') {
            const b = this.row(
              'SELECT asset_id FROM studio_editor_generated_sources WHERE source_id=?',
              input.sourceId,
            );
            if (!b) throw new EditorError('EDITOR_SOURCE_UNAVAILABLE');
            this.verifyGenerated(input.ownerId, String(b.asset_id), input.sha256);
          } else {
            const imported = this.row(
              'SELECT a.archived_at FROM studio_import_content_bindings c JOIN studio_editor_imported_sources s ON s.source_id=c.source_id JOIN studio_imported_assets a ON a.id=s.imported_asset_id WHERE c.source_id=? AND c.content_id=?',
              input.sourceId,
              String(owner.content_id),
            );
            if (!imported) throw new EditorError('EDITOR_SCOPE_MISMATCH');
            if (imported.archived_at !== null) throw new EditorError('EDITOR_SOURCE_UNAVAILABLE');
          }
          const probe = this.row(
            'SELECT document_json FROM studio_media_probes WHERE source_id=? AND probe_profile_digest=? AND source_digest=?',
            input.sourceId,
            input.probeProfileDigest,
            input.sha256,
          );
          if (!probe) throw new EditorError('EDITOR_SOURCE_UNAVAILABLE');
          validateEditorRange(
            input,
            editorProbeSchema.parse(JSON.parse(String(probe.document_json)) as unknown),
          );
          this.run(
            'INSERT INTO studio_segments VALUES (?,?,1,NULL,?,?)',
            input.id,
            input.ownerId,
            now,
            now,
          );
          this.run(
            'INSERT INTO studio_segment_revisions VALUES (?,1,?,?,?,?,?,?,?,?,?)',
            input.id,
            input.sourceId,
            input.probeProfileDigest,
            input.sha256,
            editorTime(input.inPTS),
            editorTime(input.outPTS),
            input.timebase.num,
            input.timebase.den,
            editorCanonical(input.streams),
            now,
          );
          break;
        }
        case 'assembly': {
          root('studio_assemblies');
          const owner = this.require('studio_edit_owners', input.ownerId);
          this.content(input.ownerId);
          if (Number(owner.revision) !== input.expectedOwnerRevision)
            throw new EditorError('EDITOR_REVISION_CONFLICT');
          const ordinal = this.row(
            'SELECT COALESCE(MAX(ordinal),0)+1 AS n FROM studio_assemblies WHERE owner_id=?',
            input.ownerId,
          );
          if (!ordinal) throw new EditorError('EDITOR_NOT_FOUND');
          this.run(
            'INSERT INTO studio_assemblies VALUES (?,?,?,?,1,NULL,?,?)',
            input.id,
            input.ownerId,
            input.title,
            Number(ordinal.n),
            now,
            now,
          );
          break;
        }
        case 'timeline': {
          root('studio_timelines');
          const assembly = this.require('studio_assemblies', input.assemblyId);
          this.content(String(assembly.owner_id));
          if (
            Number(assembly.revision) !== input.expectedAssemblyRevision ||
            this.row('SELECT id FROM studio_timelines WHERE assembly_id=?', input.assemblyId)
          )
            throw new EditorError('EDITOR_REVISION_CONFLICT');
          const document = validateTimelineDocument(input.document);
          assertEditorCreationFeatures(document);
          this.run(
            'INSERT INTO studio_timelines VALUES (?,?,1,NULL,NULL,?,?)',
            input.id,
            input.assemblyId,
            now,
            now,
          );
          this.run(
            'INSERT INTO studio_timeline_revisions VALUES (?,1,?,?,?,?,?)',
            input.id,
            input.assemblyId,
            Number(assembly.revision),
            editorCanonical(document),
            editorHash(document),
            now,
          );
          break;
        }
      }
      const response: EditorCreationResult = {
        schemaVersion: 1,
        commandId: input.commandId,
        kind: input.kind,
        id: input.id,
        revision: 1,
      };
      this.run(
        "INSERT INTO studio_edit_receipts VALUES (?,?,'creation',?,?,?,NULL,NULL,1,?,?)",
        input.commandId,
        digest,
        input.kind,
        input.id,
        input.actorKind,
        editorCanonical(response),
        now,
      );
      if (input.kind === 'importFixture')
        this.run(
          'INSERT INTO studio_import_receipts VALUES (?,?,?,?,?,?)',
          input.commandId,
          digest,
          input.id,
          input.importedAssetId,
          editorCanonical(response),
          now,
        );
      this.host.recordAudit(correlationId, 'studio_editor_create', input.id, { revision: 1 });
      this.barrier?.('beforeCommit');
      return JSON.parse(editorCanonical(response)) as EditorCreationResult;
    });
    this.barrier?.('afterCommit');
    return result;
  }
  private replay(commandId: string, digest: string): EditorCommandResult | null {
    const row = this.row(
      'SELECT request_digest,response_json FROM studio_edit_receipts WHERE command_id=?',
      commandId,
    );
    if (!row) return null;
    if (row.request_digest !== digest) throw new EditorError('EDITOR_COMMAND_ID_REUSED');
    return JSON.parse(String(row.response_json)) as EditorCommandResult;
  }
  private segmentRange(segmentId: string, revision: number, allowArchived = false) {
    const root = allowArchived
      ? this.row('SELECT * FROM studio_segments WHERE id=?', segmentId)
      : this.require('studio_segments', segmentId);
    if (!root) throw new EditorError('EDITOR_NOT_FOUND');
    const row = this.row(
      'SELECT * FROM studio_segment_revisions WHERE segment_id=? AND revision=?',
      segmentId,
      revision,
    );
    if (!row) throw new EditorError('EDITOR_NOT_FOUND');
    return {
      root,
      row,
      range: {
        sourceId: String(row.source_id),
        probeProfileDigest: String(row.probe_profile_digest),
        sha256: String(row.asset_digest),
        inPTS: String(row.in_pts),
        outPTS: String(row.out_pts),
        timebase: { num: Number(row.timebase_num), den: Number(row.timebase_den) },
        streams: JSON.parse(String(row.streams_json)) as number[],
      },
    };
  }
  private eligibleRange(
    ownerId: string,
    input: {
      sourceId: string;
      probeProfileDigest: string;
      sha256: string;
      inPTS: string;
      outPTS: string;
      timebase: { num: number; den: number };
      streams: number[];
    },
  ) {
    const owner = this.content(ownerId),
      source = this.require('studio_editor_sources', input.sourceId);
    if (source.workspace_id !== owner.workspace_id) throw new EditorError('EDITOR_SCOPE_MISMATCH');
    if (source.sha256 !== input.sha256) throw new EditorError('EDITOR_SOURCE_UNAVAILABLE');
    if (source.kind === 'generated_take') {
      const binding = this.row(
        'SELECT asset_id FROM studio_editor_generated_sources WHERE source_id=?',
        input.sourceId,
      );
      if (!binding) throw new EditorError('EDITOR_SOURCE_UNAVAILABLE');
      this.verifyGenerated(ownerId, String(binding.asset_id), input.sha256);
    } else {
      const binding = this.row(
        'SELECT a.archived_at FROM studio_editor_imported_sources s JOIN studio_imported_assets a ON a.id=s.imported_asset_id JOIN studio_import_content_bindings c ON c.source_id=s.source_id WHERE s.source_id=? AND c.content_id=?',
        input.sourceId,
        String(owner.content_id),
      );
      if (binding?.archived_at !== null) throw new EditorError('EDITOR_SOURCE_UNAVAILABLE');
    }
    const row = this.row(
      'SELECT document_json FROM studio_media_probes WHERE source_id=? AND probe_profile_digest=? AND source_digest=?',
      input.sourceId,
      input.probeProfileDigest,
      input.sha256,
    );
    if (!row) throw new EditorError('EDITOR_SOURCE_UNAVAILABLE');
    const probe = editorProbeSchema.parse(JSON.parse(String(row.document_json)) as unknown);
    validateEditorRange(input, probe);
    return { source, probe };
  }
  private documentPins(
    document: Pick<EditorDocument, 'clips' | 'output'> & {
      transitions?: TimelineDocumentV1['transitions'];
    },
    ownerId: string,
    carry?: {
      timeline: Row;
      document: Pick<EditorDocument, 'clips' | 'output'> & {
        transitions?: TimelineDocumentV1['transitions'];
      };
    },
  ) {
    if (!this.renderReadCache || carry) return this.documentPinsUncached(document, ownerId, carry);
    const key = editorCanonical([ownerId, document.output, document.clips, document.transitions]),
      cached = this.renderReadCache.pins.get(key);
    if (cached) return cached;
    const result = this.documentPinsUncached(document, ownerId);
    this.renderReadCache.pins.set(key, result);
    return result;
  }
  private documentPinsUncached(
    document: Pick<EditorDocument, 'clips' | 'output'> & {
      transitions?: TimelineDocumentV1['transitions'];
    },
    ownerId: string,
    carry?: {
      timeline: Row;
      document: Pick<EditorDocument, 'clips' | 'output'> & {
        transitions?: TimelineDocumentV1['transitions'];
      };
    },
  ) {
    const owner = this.content(ownerId);
    const segments = new Map<string, ReturnType<StudioEditorRepository['segmentRange']>>();
    const sources = new Map<string, ReturnType<StudioEditorRepository['eligibleRange']>>();
    const checkedRanges = new Set<string>();
    return document.clips.map((clip) => {
      // Only byte-equivalent items from this exact head may retain their existing pin.
      // New/changed items and history traversal always take the eligibility path below.
      const previous = carry?.document.clips.find((c) => c.id === clip.id);
      if (
        !document.transitions?.some((tr) => tr.fromClipId === clip.id || tr.toClipId === clip.id) &&
        carry &&
        previous &&
        editorCanonical(previous) === editorCanonical(clip)
      ) {
        const pin = this.row(
          'SELECT * FROM studio_timeline_revision_sources WHERE timeline_id=? AND timeline_revision=? AND clip_id=?',
          String(carry.timeline.id),
          Number(carry.timeline.revision),
          clip.id,
        );
        if (!pin) throw new EditorError('EDITOR_SOURCE_UNAVAILABLE');
        return {
          clipId: clip.id,
          segmentId: String(pin.segment_id),
          segmentRevision: Number(pin.segment_revision),
          sourceId: String(pin.source_id),
          kind: String(pin.source_kind),
          digest: String(pin.asset_digest),
        };
      }
      const key = editorCanonical([clip.segmentId, clip.segmentRevision]);
      let segment = segments.get(key),
        eligible = sources.get(key);
      if (!segment || !eligible) {
        segment = this.segmentRange(clip.segmentId, clip.segmentRevision);
        const segmentOwner = this.content(String(segment.root.owner_id));
        if (
          segmentOwner.workspace_id !== owner.workspace_id ||
          segmentOwner.content_id !== owner.content_id
        )
          throw new EditorError('EDITOR_SCOPE_MISMATCH');
        try {
          eligible = this.eligibleRange(String(segment.root.owner_id), segment.range);
        } catch (error) {
          if (
            error instanceof EditorError &&
            (error.code === 'EDITOR_SOURCE_UNAVAILABLE' || error.code === 'EDITOR_ARCHIVED')
          )
            throw new EditorError('EDITOR_SOURCE_UNAVAILABLE', [clip.id]);
          throw error;
        }
        segments.set(key, segment);
        sources.set(key, eligible);
      }
      const { source, probe } = eligible;
      if (
        editorTime(clip.sourceInPTS) < editorTime(segment.range.inPTS) ||
        editorTime(clip.sourceOutPTS) > editorTime(segment.range.outPTS) ||
        clip.streams.some((index) => !segment.range.streams.includes(index))
      )
        throw new EditorError('EDITOR_RANGE_INVALID');
      const rangeKey = editorCanonical([key, clip.sourceInPTS, clip.sourceOutPTS, clip.streams]);
      if (!checkedRanges.has(rangeKey)) {
        validateEditorRange(
          {
            inPTS: clip.sourceInPTS,
            outPTS: clip.sourceOutPTS,
            timebase: segment.range.timebase,
            streams: clip.streams,
          },
          probe,
        );
        checkedRanges.add(rangeKey);
      }
      for (const tr of document.transitions ?? []) {
        if (tr.kind !== 'audio_crossfade' || (tr.fromClipId !== clip.id && tr.toClipId !== clip.id))
          continue;
        const dur = editorTime(tr.durationSamples),
          pre = dur / 2n,
          post = dur - pre;
        const sample = (pts: string, tb: { num: number; den: number }) =>
          (editorTime(pts) * BigInt(tb.num) * BigInt(document.output.sampleRate)) / BigInt(tb.den);
        const audio = probe.streams.find(
          (stream) => clip.streams.includes(stream.index) && stream.kind === 'audio',
        );
        if (
          !audio?.endPTS ||
          (tr.fromClipId === clip.id
            ? sample(clip.sourceOutPTS, segment.range.timebase) + post >
              sample(audio.endPTS, audio.timebase)
            : sample(clip.sourceInPTS, segment.range.timebase) < pre)
        )
          throw new EditorError('EDITOR_HANDLE_TOO_SHORT');
      }
      for (const tr of document.transitions ?? []) {
        if (tr.kind !== 'video' || (tr.fromClipId !== clip.id && tr.toClipId !== clip.id)) continue;
        const dur = editorTime(tr.durationFrames),
          pre = dur / 2n,
          post = dur - pre;
        const frameTicks = (pts: string, tb: { num: number; den: number }) =>
          (editorTime(pts) * BigInt(tb.num) * BigInt(document.output.fps.num)) /
          (BigInt(tb.den) * BigInt(document.output.fps.den));
        const video = probe.streams.find(
          (stream) => clip.streams.includes(stream.index) && stream.kind === 'video',
        );
        if (
          !video?.endPTS ||
          (tr.fromClipId === clip.id
            ? frameTicks(clip.sourceOutPTS, segment.range.timebase) + post >
              frameTicks(video.endPTS, video.timebase)
            : frameTicks(clip.sourceInPTS, segment.range.timebase) < pre)
        )
          throw new EditorError('EDITOR_HANDLE_TOO_SHORT');
      }
      const kinds = [
        ...new Set(clip.streams.map((index) => probe.streams.find((s) => s.index === index)?.kind)),
      ];
      if (
        kinds.length !== clip.lanes.length ||
        kinds.some((kind) => kind === undefined || !clip.lanes.includes(kind))
      )
        throw new EditorError('EDITOR_DOCUMENT_INVALID');
      if (editorDuration(clip, segment.range.timebase, document.output.fps) !== clip.durationFrames)
        throw new EditorError('EDITOR_RANGE_INVALID');
      return {
        clipId: clip.id,
        segmentId: clip.segmentId,
        segmentRevision: clip.segmentRevision,
        sourceId: segment.range.sourceId,
        kind: String(source.kind),
        digest: segment.range.sha256,
      };
    });
  }
  private snapshot(timelineId: string, revision: number): TimelineDocumentV1 {
    const document = this.storedSnapshot(timelineId, revision);
    if (isFilmDocument(document)) throw new EditorError('EDITOR_ASSEMBLY_CYCLE', [timelineId]);
    return document;
  }
  private storedSnapshot(timelineId: string, revision: number): EditorDocument {
    const row = this.row(
      'SELECT document_json,document_digest FROM studio_timeline_revisions WHERE timeline_id=? AND revision=?',
      timelineId,
      revision,
    );
    if (!row) throw new EditorError('EDITOR_NOT_FOUND');
    const raw: unknown = JSON.parse(String(row.document_json));
    if (!isFilmDocument(raw)) {
      const key = String(row.document_json),
        cached = this.renderReadCache?.documents.get(key);
      if (cached) return cached;
      const document = immutableEditorRevision(
        this.db,
        timelineId,
        revision,
        String(row.document_digest),
        key,
        () => validateTimelineDocument(raw),
      );
      this.renderReadCache?.documents.set(key, document);
      return document;
    }
    const parsed = filmDocumentV1Schema.safeParse(raw);
    if (!parsed.success) throw new EditorError('EDITOR_FILM_INTEGRITY', [timelineId]);
    const film = parsed.data;
    const refs = this.db
      .prepare(
        'SELECT * FROM studio_film_revision_refs WHERE timeline_id=? AND timeline_revision=? ORDER BY ordinal',
      )
      .all(timelineId, revision);
    if (
      refs.length !== film.refs.length ||
      refs.some((r, i) => {
        const ref = film.refs[i];
        if (!ref) return true;
        return (
          r.ref_id !== ref.refId ||
          Number(r.ordinal) !== i ||
          String(r.start_frame) !== ref.startFrame ||
          r.scene_assembly_id !== ref.pin.assemblyId ||
          Number(r.scene_assembly_revision) !== ref.pin.assemblyRevision ||
          r.scene_timeline_id !== ref.pin.timelineId ||
          Number(r.scene_timeline_revision) !== ref.pin.timelineRevision
        );
      })
    )
      throw new EditorError('EDITOR_FILM_INTEGRITY', [timelineId]);
    return validateFilmDocument(film, this.filmResolver(timelineId, film));
  }
  private filmResolver(
    timelineId: string,
    film?: FilmDocumentV1,
    onLoaded?: (
      ref: FilmDocumentV1['refs'][number],
      document: TimelineDocumentV1,
      row: Record<string, unknown>,
    ) => void,
  ) {
    const cache = new Map<string, TimelineDocumentV1>();
    if (film) {
      const validated = new Map<string, TimelineDocumentV1>();
      const parent = this.row(
        'SELECT c.*,o.workspace_id,o.archived_at,w.archived_at AS workspace_archived FROM studio_timelines t JOIN studio_assemblies a ON a.id=t.assembly_id JOIN studio_edit_owners o ON o.id=a.owner_id JOIN studio_edit_content_owners c ON c.owner_id=o.id JOIN studio_edit_workspaces w ON w.id=o.workspace_id WHERE t.id=?',
        timelineId,
      );
      if (parent?.archived_at !== null || parent.workspace_archived !== null)
        throw new EditorError('EDITOR_ARCHIVED');
      const rows = this.db
        .prepare(
          `SELECT j.value AS ref_json,r.document_json,r.document_digest,r.timeline_id,r.revision,a.owner_id,c.scope,c.content_id,o.workspace_id,o.archived_at,w.archived_at AS workspace_archived
        FROM json_each(?) j LEFT JOIN studio_timeline_revisions r ON r.assembly_id=json_extract(j.value,'$.pin.assemblyId') AND r.assembly_revision=json_extract(j.value,'$.pin.assemblyRevision') AND r.timeline_id=json_extract(j.value,'$.pin.timelineId') AND r.revision=json_extract(j.value,'$.pin.timelineRevision')
        LEFT JOIN studio_assemblies a ON a.id=r.assembly_id LEFT JOIN studio_edit_owners o ON o.id=a.owner_id LEFT JOIN studio_edit_content_owners c ON c.owner_id=o.id LEFT JOIN studio_edit_workspaces w ON w.id=o.workspace_id`,
        )
        .all(JSON.stringify(film.refs));
      for (const row of rows) {
        const ref = JSON.parse(String(row.ref_json)) as FilmDocumentV1['refs'][number];
        if (row.document_json === null)
          throw new EditorError('EDITOR_REVISION_CONFLICT', [ref.pin.timelineId]);
        if (row.scope !== 'scene')
          throw new EditorError('EDITOR_ASSEMBLY_CYCLE', [ref.pin.assemblyId]);
        if (
          parent.scope !== 'film' ||
          parent.content_id !== row.content_id ||
          parent.workspace_id !== row.workspace_id
        )
          throw new EditorError('EDITOR_SCOPE_MISMATCH', [ref.pin.assemblyId]);
        if (row.archived_at !== null || row.workspace_archived !== null)
          throw new EditorError('EDITOR_ARCHIVED');
        const document = immutableEditorRevision(
          this.db,
          String(row.timeline_id),
          Number(row.revision),
          String(row.document_digest),
          String(row.document_json),
          () => {
            const key = String(row.document_digest) + String(row.document_json),
              old = validated.get(key);
            if (old) return structuredClone(old);
            const doc = validateTimelineDocument(JSON.parse(String(row.document_json)));
            validated.set(key, doc);
            return doc;
          },
        );
        cache.set(filmPinKey(ref.pin), document);
        onLoaded?.(ref, document, row);
      }
    }
    return (pin: EditorAssemblyPin) => {
      const key = filmPinKey(pin);
      const cached = cache.get(key);
      if (cached) return cached;
      const document = this.filmScene(pin, timelineId);
      cache.set(key, document);
      return document;
    };
  }
  private filmScene(pin: EditorAssemblyPin, parentTimelineId: string): TimelineDocumentV1 {
    const parent = this.row(
      'SELECT a.owner_id FROM studio_timelines t JOIN studio_assemblies a ON a.id=t.assembly_id WHERE t.id=?',
      parentTimelineId,
    );
    const child = this.row(
      'SELECT a.owner_id FROM studio_assemblies a WHERE a.id=?',
      pin.assemblyId,
    );
    if (!parent || !child) throw new EditorError('EDITOR_NOT_FOUND');
    const a = this.content(String(parent.owner_id)),
      b = this.content(String(child.owner_id));
    if (b.scope !== 'scene') throw new EditorError('EDITOR_ASSEMBLY_CYCLE', [pin.assemblyId]);
    if (a.scope !== 'film' || a.content_id !== b.content_id || a.workspace_id !== b.workspace_id)
      throw new EditorError('EDITOR_SCOPE_MISMATCH', [pin.assemblyId]);
    if (
      !this.row(
        'SELECT timeline_id FROM studio_timeline_revisions WHERE assembly_id=? AND assembly_revision=? AND timeline_id=? AND revision=?',
        pin.assemblyId,
        pin.assemblyRevision,
        pin.timelineId,
        pin.timelineRevision,
      )
    )
      throw new EditorError('EDITOR_REVISION_CONFLICT', [pin.timelineId]);
    return this.snapshot(pin.timelineId, pin.timelineRevision);
  }
  private pinnedChild(
    pin: EditorAssemblyPin,
    parentAssembly: Row,
    checkAvailability = true,
  ): unknown {
    const child = this.require('studio_assemblies', pin.assemblyId);
    const a = this.content(String(parentAssembly.owner_id)),
      b = this.content(String(child.owner_id));
    if (b.scope === 'film') throw new EditorError('EDITOR_ASSEMBLY_CYCLE', [pin.assemblyId]);
    if (a.content_id !== b.content_id || a.workspace_id !== b.workspace_id)
      throw new EditorError('EDITOR_SCOPE_MISMATCH');
    const row = this.row(
      'SELECT document_json FROM studio_timeline_revisions WHERE assembly_id=? AND assembly_revision=? AND timeline_id=? AND revision=?',
      pin.assemblyId,
      pin.assemblyRevision,
      pin.timelineId,
      pin.timelineRevision,
    );
    if (!row) throw new EditorError('EDITOR_REVISION_CONFLICT', [pin.assemblyId, pin.timelineId]);
    const visited = new Set<string>();
    const visit = (current: EditorAssemblyPin, path: Set<string>) => {
      if (current.assemblyId === parentAssembly.id || path.has(current.assemblyId))
        throw new EditorError('EDITOR_ASSEMBLY_CYCLE', [current.assemblyId]);
      const key = editorCanonical(current);
      if (visited.has(key)) return;
      visited.add(key);
      if (visited.size > 512) throw new EditorError('EDITOR_DOCUMENT_LIMIT');
      const value = this.row(
        'SELECT document_json FROM studio_timeline_revisions WHERE assembly_id=? AND assembly_revision=? AND timeline_id=? AND revision=?',
        current.assemblyId,
        current.assemblyRevision,
        current.timelineId,
        current.timelineRevision,
      );
      if (!value) throw new EditorError('EDITOR_TRACK_MAP_INVALID', [current.timelineId]);
      const document = JSON.parse(String(value.document_json)) as TimelineDocumentV1;
      for (const g of document.compositionGroups ?? [])
        visit(compositionPin(g), new Set([...path, current.assemblyId]));
    };
    visit(pin, new Set());
    const raw = JSON.parse(String(row.document_json)) as TimelineDocumentV1;
    // An unavailable source is an added clip here, even if the child retained its old pin.
    for (const clip of checkAvailability ? (raw.clips ?? []) : []) {
      try {
        this.documentPins({ ...raw, clips: [clip] }, String(child.owner_id));
      } catch (error) {
        if (
          error instanceof EditorError &&
          ['EDITOR_SOURCE_UNAVAILABLE', 'EDITOR_ARCHIVED'].includes(error.code)
        )
          throw new EditorError('EDITOR_SOURCE_UNAVAILABLE', [clip.id]);
        throw error;
      }
    }
    return raw;
  }
  private compose(
    document: TimelineDocumentV1,
    operation: Extract<EditorOperation, { kind: 'insertAssemblyRevision' | 'updateFromShot' }>,
    assembly: Row,
    commandId: string,
    index: number,
  ): TimelineDocumentV1 {
    let parent = document,
      placement: CompositionPlacement;
    if (operation.kind === 'insertAssemblyRevision') placement = operation;
    else {
      const group = document.compositionGroups.find((g) => g.id === operation.compositionGroupId);
      if (!group || editorCanonical(compositionPin(group)) !== editorCanonical(operation.oldChild))
        throw new EditorError('EDITOR_COMPOSITION_CONFLICT', [operation.compositionGroupId]);
      const origin = this.row(
        'SELECT mapping_json FROM studio_assembly_revision_origins WHERE composition_group_id=? AND timeline_id=(SELECT id FROM studio_timelines WHERE assembly_id=?) ORDER BY timeline_revision DESC LIMIT 1',
        group.id,
        String(assembly.id),
      );
      const baseline = origin
        ? (
            JSON.parse(String(origin.mapping_json)) as {
              baseline: Record<string, Array<{ id: string }>>;
            }
          ).baseline
        : undefined;
      const current = compositionItems(document, group) as Record<string, Array<{ id: string }>>;
      const translation = compositionTranslation(baseline, current, group.id);
      if (translation.conflicts.length)
        throw new EditorError('EDITOR_COMPOSITION_CONFLICT', translation.conflicts);
      const slots = (current.tracks ?? [])
        .map((t) => (t as unknown as { order: number }).order)
        .sort((a, b) => a - b);
      const child = this.pinnedChild(operation.newChild, assembly) as TimelineDocumentV1;
      parent = removeComposition(
        operation.ripple
          ? rippleCompositionUpdate(
              document,
              group,
              translation.offset,
              timelineExtent(child),
              operation.ripple,
            )
          : document,
        group,
      );
      const tail = nextTrackOrder(document);
      placement = {
        child: operation.newChild,
        destinationFrame: translation.offset,
        targetTracks: [...child.tracks]
          .sort((a, b) => a.order - b.order)
          .map((t, i) => ({ childTrackId: t.id, order: slots[i] ?? tail + i - slots.length })),
      };
    }
    return flattenAssembly(
      parent,
      this.pinnedChild(placement.child, assembly),
      placement,
      (kind, id) => `${kind}_${editorHash([commandId, index, kind, id]).slice(0, 48)}`,
      operation.kind === 'updateFromShot',
    ).document;
  }
  private draft(
    input: Extract<EditorRootCommand, { kind: 'createDraftFromShotOrder' }>,
    digest: string,
    correlationId: string,
  ): EditorCommandResult {
    const owner = this.require('studio_edit_owners', input.ownerId),
      scope = this.content(input.ownerId);
    const content = this.require('studio_workspace_content_items', String(scope.content_id));
    const script = this.require('koc_scripts', String(content.script_id));
    const changed = (id: string): never => {
      throw new EditorError('EDITOR_DRAFT_SOURCE_CHANGED', [id]);
    };
    if (
      Number(owner.revision) !== input.expectedOwnerRevision ||
      Number(content.revision) !== input.contentRevision ||
      Number(script.revision) !== input.scriptRevision
    )
      changed(input.ownerId);
    if (
      this.row('SELECT id FROM studio_assemblies WHERE id=?', input.assemblyId) ||
      this.row('SELECT id FROM studio_timelines WHERE id=?', input.timelineId)
    )
      throw new EditorError('EDITOR_REVISION_CONFLICT', [input.assemblyId, input.timelineId]);
    const scenes = JSON.parse(String(script.scenes_json)) as Array<{
      order: number;
      durationSeconds: number;
    }>;
    const snapshots = input.shots.map((s) => {
      const root = this.require('studio_edit_owners', s.ownerId),
        binding = this.content(s.ownerId);
      if (
        binding.scope !== 'shot' ||
        binding.content_id !== scope.content_id ||
        binding.workspace_id !== scope.workspace_id ||
        (scope.scope === 'shot' && s.ownerId !== input.ownerId) ||
        (scope.scope === 'scene' && binding.scene_order !== scope.scene_order)
      )
        throw new EditorError('EDITOR_SCOPE_MISMATCH', [s.ownerId]);
      const resolved = this.shotOwner(
        String(binding.content_id),
        Number(binding.scene_order),
        binding.stored_shot_id as string | null,
      );
      const shot =
        resolved.kind === 'implicit'
          ? undefined
          : this.row('SELECT * FROM studio_shots WHERE shot_id=?', resolved.shotId);
      const revision = shot ? Number(shot.revision) : Number(script.revision);
      const specRevision = shot ? Number(shot.content_revision) : Number(script.revision);
      const seconds = shot
        ? Number(shot.duration_seconds)
        : scenes.find((v) => v.order === Number(binding.scene_order))?.durationSeconds;
      const choice = this.row('SELECT * FROM studio_take_choices WHERE owner_id=?', s.ownerId);
      if (
        Number(root.revision) !== s.ownerRevision ||
        revision !== s.shotRevision ||
        specRevision !== s.shotSpecRevision ||
        s.scriptRevision !== input.scriptRevision ||
        seconds !== s.durationSeconds ||
        shot?.archived_at != null ||
        Number(choice?.revision ?? 0) !== s.choiceRevision
      )
        changed(s.ownerId);
      return { s, binding, shot, choice };
    });
    if (new Set(input.shots.map((s) => s.ownerId)).size !== input.shots.length)
      changed(input.ownerId);
    const sorted = [...snapshots].sort(
      (a, b) =>
        Number(a.binding.scene_order) - Number(b.binding.scene_order) ||
        Number(a.shot?.shot_order ?? 1) - Number(b.shot?.shot_order ?? 1),
    );
    if (sorted.some((s, i) => s.s.ownerId !== snapshots[i]?.s.ownerId)) changed(input.ownerId);
    // Require every active shot in the requested scope; registration order is never shot order.
    const expected: string[] = [];
    for (const scene of scenes
      .filter((s) => scope.scope === 'film' || s.order === Number(scope.scene_order))
      .sort((a, b) => a.order - b.order)) {
      const shots = this.db
        .prepare(
          'SELECT shot_id,is_primary FROM studio_shots WHERE content_id=? AND scene_order=? AND archived_at IS NULL ORDER BY shot_order',
        )
        .all(String(scope.content_id), scene.order) as Array<{
        shot_id: string;
        is_primary: number;
      }>;
      const discriminators = shots.length
        ? shots.map((s) => (s.is_primary ? 'legacy_primary' : s.shot_id))
        : ['legacy_primary'];
      for (const discriminator of discriminators) {
        if (scope.scope === 'shot' && discriminator !== scope.canonical_discriminator) continue;
        const registered = this.row(
          "SELECT owner_id FROM studio_edit_content_owners WHERE content_id=? AND scope='shot' AND scene_order=? AND canonical_discriminator=?",
          String(scope.content_id),
          scene.order,
          discriminator,
        );
        if (!registered) return changed(input.ownerId);
        expected.push(String(registered.owner_id));
      }
    }
    if (editorCanonical(expected) !== editorCanonical(input.shots.map((s) => s.ownerId)))
      changed(input.ownerId);
    const now = this.now(),
      childId = (kind: string, id: string) =>
        `${kind}_${editorHash([input.commandId, kind, id]).slice(0, 48)}`;
    const blank: TimelineDocumentV1 = {
      schemaVersion: 1,
      output: input.output,
      tracks: [],
      clips: [],
      linkedGroups: [],
      markers: [],
      ducking: [],
      transitions: [],
      compositionGroups: [],
    };
    const ordinal = Number(
      this.row(
        'SELECT COALESCE(MAX(ordinal),0)+1 AS n FROM studio_assemblies WHERE owner_id=?',
        input.ownerId,
      )?.n ?? 1,
    );
    this.run(
      'INSERT INTO studio_assemblies VALUES (?,?,?,?,1,NULL,?,?)',
      input.assemblyId,
      input.ownerId,
      input.title,
      ordinal,
      now,
      now,
    );
    this.run(
      'INSERT INTO studio_timelines VALUES (?,?,1,NULL,NULL,?,?)',
      input.timelineId,
      input.assemblyId,
      now,
      now,
    );
    this.run(
      'INSERT INTO studio_timeline_revisions VALUES (?,1,?,1,?,?,?)',
      input.timelineId,
      input.assemblyId,
      editorCanonical(blank),
      editorHash(blank),
      now,
    );
    const draft: NonNullable<EditorCommandResult['draft']> = {
      assemblyId: input.assemblyId,
      timelineId: input.timelineId,
      editCommandId: childId('edit', 'draft'),
      inputSnapshot: {
        ownerId: input.ownerId,
        expectedOwnerRevision: input.expectedOwnerRevision,
        contentRevision: input.contentRevision,
        scriptRevision: input.scriptRevision,
        shots: structuredClone(input.shots),
      },
      choices: [],
      gaps: [],
    };
    const operations: EditorOperation[] = [];
    let frame = 0n,
      trackOrder = 0;
    const mix = {
      gainDb: 0,
      muted: false,
      fades: { in: null, out: null },
      opacityFades: { in: null, out: null },
      audioRole: 'source' as const,
    };
    for (const { s, choice } of snapshots) {
      const target = checkedEditorTime(
        (BigInt(s.durationSeconds) * BigInt(input.output.fps.num) +
          BigInt(input.output.fps.den) -
          1n) /
          BigInt(input.output.fps.den),
      );
      let duration = 0n;
      if (s.assembly) {
        const assembly = this.require('studio_assemblies', s.assembly.assemblyId);
        const timeline = this.require('studio_timelines', s.assembly.timelineId);
        if (
          assembly.owner_id !== s.ownerId ||
          Number(assembly.revision) !== s.assembly.assemblyRevision ||
          Number(timeline.revision) !== s.assembly.timelineRevision
        )
          changed(s.ownerId);
        const doc = this.pinnedChild(
          s.assembly,
          this.require('studio_assemblies', input.assemblyId),
        ) as TimelineDocumentV1;
        duration = timelineExtent(doc);
        operations.push({
          kind: 'insertAssemblyRevision',
          child: s.assembly,
          destinationFrame: frame.toString(),
          targetTracks: [...doc.tracks]
            .sort((a, b) => a.order - b.order)
            .map((t) => ({ childTrackId: t.id, order: trackOrder++ })),
        });
        draft.choices.push({
          ownerId: s.ownerId,
          selection: 'assembly',
          assetId: null,
          assembly: s.assembly,
        });
      } else {
        const candidates = this.db
          .prepare(
            "SELECT a.id,a.sha256 FROM assets a JOIN jobs j ON j.id=a.job_id JOIN provider_results r ON r.asset_id=a.id AND r.variant='original' JOIN provider_candidates_resolved c ON c.provider_result_id=r.id AND c.disposition='completed' WHERE a.mime_type LIKE 'video/%' AND NOT EXISTS(SELECT 1 FROM acquisition_corrections q WHERE q.asset_id=a.id) ORDER BY j.created_at,j.id,c.candidate_ordinal,r.id,a.id",
          )
          .all() as Array<{ id: string; sha256: string }>;
        const fallback = candidates.find((c) => {
          try {
            this.verifyGenerated(s.ownerId, c.id, c.sha256);
            return true;
          } catch (error) {
            if (!(error instanceof EditorError)) throw error;
            return false;
          }
        });
        const assetId = choice ? String(choice.asset_id) : fallback?.id;
        const selection = choice ? ('take_choice' as const) : ('tentative' as const);
        draft.choices.push({
          ownerId: s.ownerId,
          selection,
          assetId: assetId ?? null,
          assembly: null,
        });
        if (assetId) {
          const frozen = s.source;
          if (!frozen) return changed(s.ownerId);
          if (frozen.assetId !== assetId) return changed(s.ownerId);
          this.verifyGenerated(s.ownerId, assetId, frozen.sha256);
          const binding = this.row(
            'SELECT * FROM studio_editor_generated_sources WHERE source_id=? AND asset_id=?',
            frozen.sourceId,
            assetId,
          );
          const probeRow = this.row(
            'SELECT document_json,result_digest FROM studio_media_probes WHERE source_id=? AND probe_profile_digest=? AND source_digest=?',
            frozen.sourceId,
            frozen.probeProfileDigest,
            frozen.sha256,
          );
          if (!binding || probeRow?.result_digest !== frozen.probeDigest)
            return changed(frozen.sourceId);
          const probe = editorProbeSchema.parse(JSON.parse(String(probeRow.document_json)));
          const stream = probe.streams.find((v) => v.kind === 'video');
          if (
            !stream ||
            probe.status !== 'supported' ||
            !stream.framePTS.length ||
            stream.endPTS === null ||
            probe.streams.some((v) => v.endPTS === null)
          )
            throw new EditorError('EDITOR_SOURCE_UNAVAILABLE', [frozen.sourceId]);
          const start = stream.framePTS[0];
          if (start === undefined) return changed(frozen.sourceId);
          const limitNumerator =
            editorTime(start) * BigInt(stream.timebase.num) +
            BigInt(s.durationSeconds) * BigInt(stream.timebase.den);
          const streams = probe.streams.map((s) => s.index);
          const out = [...stream.framePTS, stream.endPTS]
            .filter(
              (pts) =>
                editorTime(pts) > editorTime(start) &&
                editorTime(pts) * BigInt(stream.timebase.num) <= limitNumerator &&
                probe.streams.every(
                  (s) =>
                    editorTime(pts) * BigInt(stream.timebase.num) * BigInt(s.timebase.den) <=
                    editorTime(s.endPTS as string) *
                      BigInt(s.timebase.num) *
                      BigInt(stream.timebase.den),
                ),
            )
            .at(-1);
          if (out) {
            const segmentId = childId('segment', s.ownerId),
              trackId = childId('track', s.ownerId);
            validateEditorRange(
              { inPTS: start, outPTS: out, timebase: stream.timebase, streams },
              probe,
            );
            this.run(
              'INSERT INTO studio_segments VALUES (?,?,1,NULL,?,?)',
              segmentId,
              s.ownerId,
              now,
              now,
            );
            this.run(
              'INSERT INTO studio_segment_revisions VALUES (?,1,?,?,?,?,?,?,?,?,?)',
              segmentId,
              frozen.sourceId,
              frozen.probeProfileDigest,
              frozen.sha256,
              editorTime(start),
              editorTime(out),
              stream.timebase.num,
              stream.timebase.den,
              editorCanonical(streams),
              now,
            );
            duration =
              editorFrame(out, stream.timebase, input.output.fps) -
              editorFrame(start, stream.timebase, input.output.fps);
            if (duration > 0n) {
              operations.push({
                kind: 'addTrack',
                track: {
                  id: trackId,
                  revision: 1,
                  archived: false,
                  kind: 'video',
                  order: trackOrder++,
                  enabled: true,
                  locked: false,
                  compositionGroupId: null,
                  ...mix,
                },
              });
              operations.push({
                kind: 'insert',
                mode: 'overwrite',
                rippleTrackIds: [],
                overwriteClipIds: [],
                clip: {
                  id: childId('clip', s.ownerId),
                  revision: 1,
                  archived: false,
                  trackId,
                  segmentId,
                  segmentRevision: 1,
                  sourceInPTS: start,
                  sourceOutPTS: out,
                  startFrame: frame.toString(),
                  durationFrames: duration.toString(),
                  streams,
                  lanes: probe.streams.some((s) => s.kind === 'audio')
                    ? ['video', 'audio']
                    : ['video'],
                  linkedGroupId: null,
                  splitFromClipId: null,
                  compositionGroupId: null,
                  enabled: true,
                  locked: false,
                  speed: { num: 1, den: 1 },
                  ...mix,
                  fit: {
                    mode: 'contain',
                    crop: { x: 0, y: 0, width: 1, height: 1 },
                    background: '#000000',
                  },
                  origin: null,
                },
              });
            }
          }
        } else if (s.source) changed(s.ownerId);
      }
      if (duration < target)
        draft.gaps.push({
          ownerId: s.ownerId,
          startFrame: (frame + duration).toString(),
          durationFrames: (target - duration).toString(),
          reason: duration === 0n ? 'missing' : 'short',
        });
      frame = checkedEditorTime(frame + (duration > target ? duration : target));
    }
    if (draft.gaps.length && !input.allowIncomplete)
      throw new EditorError(
        'EDITOR_DRAFT_INCOMPLETE',
        draft.gaps.map((g) => g.ownerId),
      );
    // Even a completely missing draft has one history boundary: an explicitly disabled empty bus.
    if (!operations.length)
      operations.push({
        kind: 'addTrack',
        track: {
          id: childId('track', 'gap'),
          revision: 1,
          archived: false,
          kind: 'video',
          order: 0,
          enabled: false,
          locked: false,
          compositionGroupId: null,
          ...mix,
        },
      });
    const edit: EditorCommand = {
      schemaVersion: 1,
      commandId: draft.editCommandId,
      actorKind: input.actorKind,
      timelineId: input.timelineId,
      expectedTimelineRevision: 1,
      expectedHistoryCursorId: null,
      operations,
    };
    const parsed = editorCommandSchema.safeParse(edit);
    if (!parsed.success) throw new EditorError('EDITOR_DOCUMENT_LIMIT');
    const filled = this.commitCommand(parsed.data, correlationId, editorHash(parsed.data));
    const response: EditorCommandResult = {
      schemaVersion: 1,
      commandId: input.commandId,
      kind: input.kind,
      id: input.assemblyId,
      revision: 1,
      historyCursorId: filled.historyCursorId,
      allocated: [],
      draft,
    };
    this.run(
      "INSERT INTO studio_edit_receipts VALUES (?,?,'root','assembly',?,?,NULL,0,1,?,?)",
      input.commandId,
      digest,
      input.assemblyId,
      input.actorKind,
      editorCanonical(response),
      now,
    );
    this.host.recordAudit(correlationId, 'studio_editor_command', input.assemblyId, {
      revision: 1,
    });
    return response;
  }
  /**
   * "Tạo bản dựng shot" (M07 2b-i): the assembly, its timeline with the empty revision 1, the
   * populated revision 2 with every source pin, one history node and the child edit receipt, then
   * the root receipt, all inside the caller's single BEGIN IMMEDIATE. It never touches an existing cut.
   */
  private shotAssembly(
    input: Extract<EditorRootCommand, { kind: 'createShotAssemblyFromSegments' }>,
    digest: string,
    correlationId: string,
  ): EditorCommandResult {
    const owner = this.require('studio_edit_owners', input.ownerId),
      scope = this.content(input.ownerId);
    if (scope.scope !== 'shot') throw new EditorError('EDITOR_SCOPE_MISMATCH', [input.ownerId]);
    if (Number(owner.revision) !== input.expectedOwnerRevision)
      throw new EditorError('EDITOR_REVISION_CONFLICT', [input.ownerId]);
    const childId = (kind: string, id: string) =>
      `${kind}_${editorHash([input.commandId, kind, id]).slice(0, 48)}`;
    const assemblyId = childId('assembly', 'shot'),
      timelineId = childId('timeline', 'shot'),
      trackId = childId('track', 'video');
    if (
      this.row('SELECT id FROM studio_assemblies WHERE id=?', assemblyId) ||
      this.row('SELECT id FROM studio_timelines WHERE id=?', timelineId)
    )
      throw new EditorError('EDITOR_REVISION_CONFLICT', [assemblyId, timelineId]);
    const mix = {
      gainDb: 0,
      muted: false,
      fades: { in: null, out: null },
      opacityFades: { in: null, out: null },
      audioRole: 'source' as const,
    };
    const operations: EditorOperation[] = [
      {
        kind: 'addTrack',
        track: {
          id: trackId,
          revision: 1,
          archived: false,
          kind: 'video',
          order: 0,
          enabled: true,
          locked: false,
          compositionGroupId: null,
          ...mix,
        },
      },
    ];
    const clipIds: string[] = [];
    let frame = 0n;
    let audioAdded = false;
    const audioTrackId = childId('track', 'audio');
    input.segments.forEach((ref, index) => {
      const segment = this.segmentRange(ref.segmentId, ref.segmentRevision);
      // Only the shot's own head revision; another tab's revise is a conflict, never a silent pin.
      if (segment.root.owner_id !== input.ownerId)
        throw new EditorError('EDITOR_SCOPE_MISMATCH', [ref.segmentId]);
      if (Number(segment.root.revision) !== ref.segmentRevision)
        throw new EditorError('EDITOR_REVISION_CONFLICT', [ref.segmentId]);
      const { probe } = this.eligibleRange(input.ownerId, segment.range);
      const kinds = new Set(
        segment.range.streams.map((i) => probe.streams.find((s) => s.index === i)?.kind),
      );
      if (!kinds.has('video')) throw new EditorError('EDITOR_SOURCE_UNAVAILABLE', [ref.segmentId]);
      const clips = shotCutClips({
        segmentId: ref.segmentId,
        segmentRevision: ref.segmentRevision,
        inPTS: segment.range.inPTS,
        outPTS: segment.range.outPTS,
        timebase: segment.range.timebase,
        streams: probe.streams.filter((stream) => segment.range.streams.includes(stream.index)),
        fps: input.output.fps,
        startFrame: frame.toString(),
        videoTrackId: trackId,
        audioTrackId,
        ids: {
          video: childId('clip', String(index)),
          audio: childId('audio_clip', String(index)),
          link: childId('link', String(index)),
        },
      });
      if (clips.length > 1 && !audioAdded) {
        operations.push({ kind: 'addTrack', track: shotCutTrack(audioTrackId, 'audio', 1) });
        audioAdded = true;
      }
      for (const clip of clips) {
        clipIds.push(clip.id);
        operations.push({
          kind: 'insert',
          mode: 'overwrite',
          rippleTrackIds: [],
          overwriteClipIds: [],
          clip,
        });
      }
      frame = checkedEditorTime(frame + BigInt(clips[0]?.durationFrames ?? '0'));
    });
    const now = this.now();
    const blank: TimelineDocumentV1 = {
      schemaVersion: 1,
      output: input.output,
      tracks: [],
      clips: [],
      linkedGroups: [],
      markers: [],
      ducking: [],
      transitions: [],
      compositionGroups: [],
    };
    const ordinal = Number(
      this.row(
        'SELECT COALESCE(MAX(ordinal),0)+1 AS n FROM studio_assemblies WHERE owner_id=?',
        input.ownerId,
      )?.n ?? 1,
    );
    this.run(
      'INSERT INTO studio_assemblies VALUES (?,?,?,?,1,NULL,?,?)',
      assemblyId,
      input.ownerId,
      input.title,
      ordinal,
      now,
      now,
    );
    this.run(
      'INSERT INTO studio_timelines VALUES (?,?,1,NULL,NULL,?,?)',
      timelineId,
      assemblyId,
      now,
      now,
    );
    this.run(
      'INSERT INTO studio_timeline_revisions VALUES (?,1,?,1,?,?,?)',
      timelineId,
      assemblyId,
      editorCanonical(blank),
      editorHash(blank),
      now,
    );
    const edit: EditorCommand = {
      schemaVersion: 1,
      commandId: childId('edit', 'shot'),
      actorKind: input.actorKind,
      timelineId,
      expectedTimelineRevision: 1,
      expectedHistoryCursorId: null,
      operations,
    };
    const parsed = editorCommandSchema.safeParse(edit);
    if (!parsed.success) throw new EditorError('EDITOR_DOCUMENT_LIMIT');
    const filled = this.commitCommand(parsed.data, correlationId, editorHash(parsed.data));
    const response: EditorCommandResult = {
      schemaVersion: 1,
      commandId: input.commandId,
      kind: input.kind,
      id: assemblyId,
      revision: 1,
      historyCursorId: filled.historyCursorId,
      allocated: [],
      shotAssembly: {
        assemblyId,
        timelineId,
        timelineRevision: filled.revision,
        editCommandId: edit.commandId,
        clipIds,
      },
    };
    this.run(
      "INSERT INTO studio_edit_receipts VALUES (?,?,'root','assembly',?,?,NULL,0,1,?,?)",
      input.commandId,
      digest,
      assemblyId,
      input.actorKind,
      editorCanonical(response),
      now,
    );
    this.host.recordAudit(correlationId, 'studio_editor_command', assemblyId, { revision: 1 });
    return JSON.parse(editorCanonical(response)) as EditorCommandResult;
  }
  /** Shared owner creation, invoked only inside the caller's immediate transaction. */
  private createContentOwner(input: Extract<EditorCreate, { kind: 'owner' }>, now: string): void {
    if (this.row('SELECT id FROM studio_edit_owners WHERE id=?', input.id))
      throw new EditorError('EDITOR_REVISION_CONFLICT');
    this.sameContent(input.workspaceId, input.contentId);
    if (
      (input.scope === 'film') !== (input.sceneOrder === null) ||
      (input.scope !== 'shot' && input.shotId !== null)
    )
      throw new EditorError('EDITOR_SCOPE_MISMATCH');
    if (
      input.sceneOrder !== null &&
      !this.row(
        'SELECT content_id FROM studio_scene_creative_details WHERE content_id=? AND scene_order=?',
        input.contentId,
        input.sceneOrder,
      )
    )
      throw new EditorError('EDITOR_NOT_FOUND');
    const resolved =
      input.scope === 'shot'
        ? this.shotOwner(input.contentId, Number(input.sceneOrder), input.shotId)
        : null;
    const shotId = resolved?.kind === 'shot' ? resolved.shotId : null;
    const discriminator = input.scope === 'shot' ? (shotId ?? 'legacy_primary') : input.scope;
    if (
      this.row(
        'SELECT owner_id FROM studio_edit_content_owners WHERE content_id=? AND scope=? AND scene_order IS ? AND canonical_discriminator=?',
        input.contentId,
        input.scope,
        input.sceneOrder,
        discriminator,
      )
    )
      throw new EditorError('EDITOR_REVISION_CONFLICT');
    this.run(
      "INSERT INTO studio_edit_owners VALUES (?,?,'content',?,NULL,1,NULL,?,?)",
      input.id,
      input.workspaceId,
      input.id,
      now,
      now,
    );
    this.run(
      "INSERT INTO studio_edit_content_owners VALUES (?,'content',?,?,?,?,?)",
      input.id,
      input.contentId,
      input.scope,
      input.sceneOrder,
      shotId,
      discriminator,
    );
  }
  private createFilm(
    input: Extract<EditorRootCommand, { kind: 'createFilmFromScenes' }>,
    digest: string,
    correlationId: string,
  ): EditorCommandResult {
    this.sameContent(input.workspaceId, input.contentId);
    const now = this.now();
    let owner = this.row(
      "SELECT o.* FROM studio_edit_owners o JOIN studio_edit_content_owners c ON c.owner_id=o.id WHERE c.content_id=? AND c.scope='film'",
      input.contentId,
    );
    if (!owner) {
      const id = `film_owner_${editorHash(input.contentId).slice(0, 48)}`;
      this.createContentOwner(
        {
          schemaVersion: 1,
          expectedRevision: 0,
          kind: 'owner',
          commandId: input.commandId,
          actorKind: input.actorKind,
          id,
          workspaceId: input.workspaceId,
          contentId: input.contentId,
          scope: 'film',
          sceneOrder: null,
          shotId: null,
        },
        now,
      );
      owner = this.require('studio_edit_owners', id);
    }
    if (owner.workspace_id !== input.workspaceId) throw new EditorError('EDITOR_SCOPE_MISMATCH');
    this.content(String(owner.id));
    const assemblyId = `film_assembly_${editorHash(input.commandId).slice(0, 48)}`,
      timelineId = `film_timeline_${editorHash(input.commandId).slice(0, 48)}`;
    const ordinal = Number(
      this.row(
        'SELECT COALESCE(MAX(ordinal),0)+1 AS n FROM studio_assemblies WHERE owner_id=?',
        String(owner.id),
      )?.n ?? 1,
    );
    this.run(
      'INSERT INTO studio_assemblies VALUES (?,?,?,?,1,NULL,?,?)',
      assemblyId,
      String(owner.id),
      input.title,
      ordinal,
      now,
      now,
    );
    this.run(
      'INSERT INTO studio_timelines VALUES (?,?,1,NULL,NULL,?,?)',
      timelineId,
      assemblyId,
      now,
      now,
    );
    const document: FilmDocumentV1 = {
      schemaVersion: 1,
      documentKind: 'film',
      output: input.output,
      refs: [],
      tracks: [],
      clips: [],
      linkedGroups: [],
      markers: [],
      ducking: [],
    };
    const scenes = this.db
      .prepare(
        'SELECT scene_order FROM studio_scene_creative_details WHERE content_id=? ORDER BY scene_order',
      )
      .all(input.contentId);
    let at = 0n;
    for (const scene of scenes) {
      const order = Number(scene.scene_order);
      const head = this.row(
        `SELECT a.id AS assembly_id,a.revision AS assembly_revision,t.id AS timeline_id,t.revision AS timeline_revision FROM studio_edit_content_owners c JOIN studio_edit_owners o ON o.id=c.owner_id JOIN studio_assemblies a ON a.id=o.active_assembly_id AND a.archived_at IS NULL JOIN studio_timelines t ON t.assembly_id=a.id WHERE c.content_id=? AND c.scope='scene' AND c.scene_order=? AND o.archived_at IS NULL`,
        input.contentId,
        order,
      );
      const id = `film_scene_${editorHash([input.commandId, order]).slice(0, 48)}`;
      if (head) {
        const pin = {
          assemblyId: String(head.assembly_id),
          assemblyRevision: Number(head.assembly_revision),
          timelineId: String(head.timeline_id),
          timelineRevision: Number(head.timeline_revision),
        };
        document.refs.push({ refId: id, pin, startFrame: String(at) });
        at += timelineExtent(this.filmScene(pin, timelineId));
      } else {
        const frames = (BigInt(input.output.fps.num) * 2n) / BigInt(input.output.fps.den);
        document.markers.push({
          id,
          revision: 1,
          archived: false,
          category: 'edit',
          frame: String(at),
          endFrame: String(at + frames),
          label: `Cảnh ${String(order)}`,
          reservesTime: true,
          provisional: true,
          sceneOrder: order,
        });
        at += frames;
      }
    }
    this.appendSnapshot(
      this.require('studio_timelines', timelineId),
      this.require('studio_assemblies', assemblyId),
      document,
      1,
      now,
    );
    const response: EditorCommandResult = {
      schemaVersion: 1,
      commandId: input.commandId,
      kind: input.kind,
      id: assemblyId,
      revision: 1,
      historyCursorId: null,
      allocated: [],
      filmAssembly: { ownerId: String(owner.id), assemblyId, timelineId, timelineRevision: 1 },
    };
    this.run(
      "INSERT INTO studio_edit_receipts VALUES (?,?,'root','assembly',?,?,NULL,0,1,?,?)",
      input.commandId,
      digest,
      assemblyId,
      input.actorKind,
      editorCanonical(response),
      now,
    );
    this.host.recordAudit(correlationId, 'studio_editor_command', assemblyId, { revision: 1 });
    return response;
  }
  private duplicateAssembly(
    input: Extract<EditorRootCommand, { kind: 'duplicateAssembly' }>,
    digest: string,
    correlationId: string,
  ): EditorCommandResult {
    const owner = this.require('studio_edit_owners', input.ownerId);
    if (!['shot', 'scene', 'film'].includes(String(this.content(input.ownerId).scope)))
      throw new EditorError('EDITOR_SCOPE_MISMATCH', [input.ownerId]);
    if (Number(owner.revision) !== input.expectedOwnerRevision)
      throw new EditorError('EDITOR_REVISION_CONFLICT', [input.ownerId]);
    const original = this.require('studio_assemblies', input.source.assemblyId);
    const head = this.require('studio_timelines', input.source.timelineId);
    if (original.owner_id !== input.ownerId || head.assembly_id !== original.id)
      throw new EditorError('EDITOR_SCOPE_MISMATCH', [input.source.assemblyId]);
    if (Number(head.revision) !== input.source.timelineRevision)
      throw new EditorError('EDITOR_REVISION_CONFLICT', [input.source.timelineId]);
    const derived = new Set<string>();
    const allocate = (kind: string, id: string) => {
      const value = `${kind}_${editorHash([input.commandId, kind, id]).slice(0, 48)}`;
      derived.add(value);
      return value;
    };
    const assemblyId = allocate('assembly', 'copy'),
      timelineId = allocate('timeline', 'copy');
    const sourceDocument = this.storedSnapshot(
      input.source.timelineId,
      input.source.timelineRevision,
    );
    const document: EditorDocument = isFilmDocument(sourceDocument)
      ? {
          ...structuredClone(sourceDocument),
          refs: sourceDocument.refs.map((r) => ({ ...r, refId: allocate('ref', r.refId) })),
          ...(sourceDocument.audioFinishing
            ? {
                audioFinishing: {
                  ...sourceDocument.audioFinishing,
                  joins: sourceDocument.audioFinishing.joins.map((join) => ({
                    ...join,
                    fromRefId: allocate('ref', join.fromRefId),
                    toRefId: allocate('ref', join.toRefId),
                  })),
                  soloTrackIds: sourceDocument.audioFinishing.soloTrackIds.map((id) =>
                    allocate('tracks', id),
                  ),
                },
              }
            : {}),
          ...(sourceDocument.subtitles &&
          subtitleIsCurrent(sourceDocument.subtitles, {
            filmTimelineId: input.source.timelineId,
            filmRevision: input.source.timelineRevision,
          })
            ? {
                subtitles: {
                  ...sourceDocument.subtitles,
                  ref: { filmTimelineId: timelineId, filmRevision: 1 },
                },
              }
            : {}),
          // Audio identities use the same duplication rules as Shot cuts.
          ...(() => {
            const audio = duplicateAssemblyDocument(filmAudioDocument(sourceDocument), allocate);
            return {
              tracks: audio.tracks,
              clips: audio.clips.map((clip) =>
                clip.voiceLine
                  ? {
                      ...clip,
                      voiceLine: {
                        ...clip.voiceLine,
                        refId: allocate('ref', clip.voiceLine.refId),
                      },
                    }
                  : clip,
              ),
              linkedGroups: audio.linkedGroups,
              ducking: audio.ducking.map((route) => {
                const source = filmRequired(
                  sourceDocument.ducking.find((r) => allocate('ducking', r.id) === route.id),
                );
                return {
                  ...route,
                  enabled: source.enabled,
                  ...(source.sceneDialogueRefIds
                    ? {
                        sceneDialogueRefIds: source.sceneDialogueRefIds.map((id) =>
                          allocate('ref', id),
                        ),
                      }
                    : {}),
                };
              }),
              markers: sourceDocument.markers.map((m) => ({ ...m, id: allocate('marker', m.id) })),
            };
          })(),
        }
      : duplicateAssemblyDocument(sourceDocument, allocate);
    for (const id of derived)
      if (
        this.row(
          'SELECT id FROM studio_assemblies WHERE id=? UNION ALL SELECT id FROM studio_timelines WHERE id=? LIMIT 1',
          id,
          id,
        )
      )
        throw new EditorError('EDITOR_REVISION_CONFLICT', [id]);
    // Document identities have no separate SQL table. Bound the historical namespace to the
    // destination owner; unrelated owners' revision JSON must never be read for duplication.
    for (const row of this.db
      .prepare(
        'SELECT r.document_json FROM studio_assemblies a JOIN studio_timeline_revisions r ON r.assembly_id=a.id WHERE a.owner_id=?',
      )
      .iterate(input.ownerId)) {
      const old = JSON.parse(String(row.document_json)) as TimelineDocumentV1;
      for (const key of [
        'tracks',
        'clips',
        'linkedGroups',
        'transitions',
        'markers',
        'ducking',
        'compositionGroups',
      ] as const)
        for (const item of old[key] ?? [])
          if (derived.has(item.id)) throw new EditorError('EDITOR_REVISION_CONFLICT', [item.id]);
    }
    const now = this.now();
    const ordinal = Number(
      this.row(
        'SELECT COALESCE(MAX(ordinal),0)+1 AS n FROM studio_assemblies WHERE owner_id=?',
        input.ownerId,
      )?.n ?? 1,
    );
    this.run(
      'INSERT INTO studio_assemblies VALUES (?,?,?,?,1,NULL,?,?)',
      assemblyId,
      input.ownerId,
      input.title,
      ordinal,
      now,
      now,
    );
    this.run(
      'INSERT INTO studio_timelines VALUES (?,?,1,NULL,NULL,?,?)',
      timelineId,
      assemblyId,
      now,
      now,
    );
    // The copy itself is revision 1's history root. The normal creation history node can be
    // undone to this same copy, never to a blank document the user has not seen.
    this.appendSnapshot(
      this.require('studio_timelines', timelineId),
      this.require('studio_assemblies', assemblyId),
      document,
      1,
      now,
    );
    const edit: EditorCommand = {
      schemaVersion: 1,
      commandId: allocate('edit', 'copy'),
      actorKind: input.actorKind,
      timelineId,
      expectedTimelineRevision: 1,
      expectedHistoryCursorId: null,
      operations: [{ kind: 'restoreRevision', revision: 1 }],
    };
    const filled = this.commitCommand(edit, correlationId, editorHash(edit));
    const response: EditorCommandResult = {
      schemaVersion: 1,
      commandId: input.commandId,
      kind: input.kind,
      id: assemblyId,
      revision: 1,
      historyCursorId: filled.historyCursorId,
      allocated: [],
      shotAssembly: {
        assemblyId,
        timelineId,
        timelineRevision: filled.revision,
        editCommandId: edit.commandId,
        clipIds: document.clips.map((c) => c.id),
      },
    };
    this.run(
      "INSERT INTO studio_edit_receipts VALUES (?,?,'root','assembly',?,?,NULL,0,1,?,?)",
      input.commandId,
      digest,
      assemblyId,
      input.actorKind,
      editorCanonical(response),
      now,
    );
    this.host.recordAudit(correlationId, 'studio_editor_command', assemblyId, { revision: 1 });
    return response;
  }
  private appendSnapshot(
    timeline: Row,
    assembly: Row,
    document: EditorDocument,
    revision: number,
    now: string,
    carry?: EditorDocument,
  ) {
    if (isFilmDocument(document))
      validateFilmDocument(document, this.filmResolver(String(timeline.id)));
    else validateEditorCoreDocument(document);
    const pins = this.documentPins(
      document,
      String(assembly.owner_id),
      carry ? { timeline, document: carry } : undefined,
    );
    this.run(
      'INSERT INTO studio_timeline_revisions VALUES (?,?,?,?,?,?,?)',
      String(timeline.id),
      revision,
      String(assembly.id),
      Number(assembly.revision),
      editorCanonical(document),
      editorHash(document),
      now,
    );
    for (const pin of pins)
      this.run(
        'INSERT INTO studio_timeline_revision_sources VALUES (?,?,?,?,?,?,?,?)',
        String(timeline.id),
        revision,
        pin.clipId,
        pin.segmentId,
        pin.segmentRevision,
        pin.sourceId,
        pin.kind,
        pin.digest,
      );
    if (isFilmDocument(document)) {
      for (const [ordinal, ref] of document.refs.entries())
        this.run(
          'INSERT INTO studio_film_revision_refs VALUES (?,?,?,?,?,?,?,?,?)',
          String(timeline.id),
          revision,
          ref.refId,
          ordinal,
          editorTime(ref.startFrame),
          ref.pin.assemblyId,
          ref.pin.assemblyRevision,
          ref.pin.timelineId,
          ref.pin.timelineRevision,
        );
      return;
    }
    for (const group of document.compositionGroups) {
      const previous = this.row(
        'SELECT mapping_json FROM studio_assembly_revision_origins WHERE timeline_id=? AND composition_group_id=? ORDER BY timeline_revision DESC LIMIT 1',
        String(timeline.id),
        group.id,
      );
      const mapping = previous
        ? (JSON.parse(String(previous.mapping_json)) as Record<string, unknown>)
        : { ...group.mapping, baseline: compositionItems(document, group) };
      this.run(
        'INSERT INTO studio_assembly_revision_origins VALUES (?,?,?,?,?,?,?,?)',
        String(timeline.id),
        revision,
        group.id,
        group.childAssemblyId,
        group.childAssemblyRevision,
        group.childTimelineId,
        group.childTimelineRevision,
        editorCanonical(mapping),
      );
    }
  }
  /** Child on the newest node's ancestry. rowid breaks equal injected-clock timestamps. */
  private redoNode(timelineId: string, cursor: string | null): Row | undefined {
    let node = this.row(
      'SELECT * FROM studio_edit_history WHERE timeline_id=? ORDER BY rowid DESC LIMIT 1',
      timelineId,
    );
    if (node?.id === cursor) return undefined;
    while (node) {
      if (node.parent_id === cursor) return node;
      if (node.parent_id === null) return undefined;
      node = this.row(
        'SELECT * FROM studio_edit_history WHERE id=? AND timeline_id=?',
        String(node.parent_id),
        timelineId,
      );
    }
    return undefined;
  }
  public command(raw: EditorCommand, correlationId: string): EditorCommandResult {
    const parsed = editorCommandSchema.safeParse(raw);
    if (!parsed.success)
      throw new EditorError(
        parsed.error.issues.some((i) => i.code === 'too_big')
          ? 'EDITOR_DOCUMENT_LIMIT'
          : 'EDITOR_DOCUMENT_INVALID',
      );
    const input = parsed.data,
      digest = editorHash(input);
    const result = this.transaction(() => {
      const response = this.commitCommand(input, correlationId, digest);
      this.barrier?.('beforeCommit');
      return response;
    });
    this.barrier?.('afterCommit');
    return result;
  }
  /** Caller owns BEGIN IMMEDIATE. Apply and manual commands share this single batch path. */
  private commitCommand(
    input: EditorCommand,
    correlationId: string,
    digest: string,
  ): EditorCommandResult {
    const replay = this.replay(input.commandId, digest);
    if (replay) return replay;
    const timeline = this.require('studio_timelines', input.timelineId),
      assembly = this.require('studio_assemblies', String(timeline.assembly_id));
    if (Number(timeline.revision) !== input.expectedTimelineRevision)
      throw new EditorError('EDITOR_REVISION_CONFLICT');
    if (timeline.history_cursor_id !== input.expectedHistoryCursorId)
      throw new EditorError('EDITOR_HISTORY_CONFLICT');
    const operations = parseEditorOperations(input.operations);
    const history = operations.filter((op) =>
      ['undo', 'redo', 'restoreRevision'].includes(op.kind),
    );
    if (history.length && operations.length !== 1) throw new EditorError('EDITOR_HISTORY_CONFLICT');
    const before = Number(timeline.revision),
      revision = before + 1,
      now = this.now();
    let cursor = input.expectedHistoryCursorId,
      document: EditorDocument;
    let filmResult: Pick<EditorCommandResult, 'filmClipsMoved' | 'overlapChanged'> = {};
    let allocated: EditorCommandResult['allocated'] = [];
    const op = operations[0];
    if (!op) throw new EditorError('EDITOR_DOCUMENT_INVALID');
    const traversal = op.kind === 'undo' || op.kind === 'redo';
    if (history.length) {
      let target: number;
      if (op.kind === 'undo') {
        const node = cursor
          ? this.row(
              'SELECT * FROM studio_edit_history WHERE id=? AND timeline_id=?',
              cursor,
              input.timelineId,
            )
          : undefined;
        if (!node) throw new EditorError('EDITOR_HISTORY_CONFLICT');
        target = Number(node.before_revision);
        cursor = node.parent_id as string | null;
      } else if (op.kind === 'redo') {
        const node = this.redoNode(input.timelineId, cursor);
        if (!node) throw new EditorError('EDITOR_HISTORY_CONFLICT');
        target = Number(node.after_revision);
        cursor = String(node.id);
      } else if (op.kind === 'restoreRevision') target = op.revision;
      else throw new EditorError('EDITOR_HISTORY_CONFLICT');
      document = this.storedSnapshot(input.timelineId, target);
      if (
        isFilmDocument(document) &&
        document.subtitles &&
        subtitleIsCurrent(document.subtitles, {
          filmTimelineId: input.timelineId,
          filmRevision: target,
        })
      ) {
        document = {
          ...document,
          subtitles: {
            ...document.subtitles,
            ref: { filmTimelineId: input.timelineId, filmRevision: revision },
          },
        };
      }
      try {
        this.documentPins(document, String(assembly.owner_id));
      } catch (error) {
        if (error instanceof EditorError) throw new EditorError('EDITOR_SOURCE_UNAVAILABLE');
        throw error;
      }
    } else {
      const current = this.storedSnapshot(input.timelineId, before);
      if (op.kind === 'setFilmSubtitles' || op.kind === 'reconformFilmSubtitles') {
        if (!isFilmDocument(current) || operations.length !== 1 || input.actorKind !== 'person')
          throw new EditorError('EDITOR_FEATURE_UNSUPPORTED');
        const ref = { filmTimelineId: input.timelineId, filmRevision: before };
        const status = this.subtitleStatus(current, ref);
        let body;
        if (op.kind === 'reconformFilmSubtitles') {
          const proposed = status?.reconform;
          if (!proposed || !current.subtitles) throw new EditorError('EDITOR_SUBTITLE_INVALID');
          const dropped = proposed.dropped.map(({ cue }) => cue.id).sort();
          if (JSON.stringify([...op.droppedCueIds].sort()) !== JSON.stringify(dropped))
            throw new EditorError('EDITOR_SUBTITLE_NEEDS_RECONFORM', dropped);
          body = { burnIn: op.burnIn ?? current.subtitles.burnIn, cues: proposed.cues };
        } else {
          if (op.subtitles && status?.state === 'needs_reconform')
            throw new EditorError('EDITOR_SUBTITLE_NEEDS_RECONFORM');
          body = op.subtitles;
        }
        document = { ...current };
        if (!body) delete document.subtitles;
        else
          document.subtitles = validateSubtitles(
            {
              schemaVersion: 1,
              documentKind: 'subtitle',
              ref: { ...ref, filmRevision: revision },
              ...body,
            },
            current.output.fps,
            String(filmExtent(current, this.filmResolver(input.timelineId))),
          );
      } else if (isFilmDocument(current)) {
        const result = applyFilmOperations(
          current,
          operations,
          this.filmResolver(input.timelineId),
          (clip) => this.segmentRange(clip.segmentId, clip.segmentRevision, true).range.timebase,
          (id, index, side) =>
            `split_${editorHash([input.commandId, id, index, side]).slice(0, 48)}`,
        );
        document = result.document;
        allocated = result.allocated;
        filmResult = {
          filmClipsMoved: result.filmClipsMoved,
          overlapChanged: result.overlapChanged,
        };
      } else {
        ({ document, allocated } = simulateEditorCommands(
          current,
          operations,
          (clip) => this.segmentRange(clip.segmentId, clip.segmentRevision, true).range.timebase,
          (id, index, side) =>
            `split_${editorHash([input.commandId, id, index, side]).slice(0, 48)}`,
          (clip, id, revision) => {
            const old = this.segmentRange(clip.segmentId, clip.segmentRevision, true);
            const next = this.segmentRange(id, revision);
            const a = this.content(String(old.root.owner_id)),
              b = this.content(String(next.root.owner_id));
            if (
              a.scope !== 'shot' ||
              b.scope !== 'shot' ||
              a.content_id !== b.content_id ||
              a.scene_order !== b.scene_order ||
              a.canonical_discriminator !== b.canonical_discriminator
            )
              throw new EditorError('EDITOR_TAKE_NOT_FROM_SHOT');
            this.eligibleRange(String(next.root.owner_id), next.range);
            return next.range;
          },
          (doc, operation, index) => this.compose(doc, operation, assembly, input.commandId, index),
        ));
      }
    }
    const parent = input.expectedHistoryCursorId;
    if (!traversal) cursor = `history_${editorHash(input.commandId).slice(0, 48)}`;
    this.appendSnapshot(
      timeline,
      assembly,
      document,
      revision,
      now,
      history.length ? undefined : this.storedSnapshot(input.timelineId, before),
    );
    const response: EditorCommandResult = {
      schemaVersion: 1,
      commandId: input.commandId,
      kind: 'edit',
      id: input.timelineId,
      revision,
      historyCursorId: cursor,
      allocated,
      ...filmResult,
      ...(operations.some((o) => o.kind === 'insertAssemblyRevision' || o.kind === 'updateFromShot')
        ? {
            compositionGroupIds: (isFilmDocument(document) ? [] : document.compositionGroups)
              .filter(
                (g) =>
                  !this.snapshot(input.timelineId, before).compositionGroups.some(
                    (old) => old.id === g.id,
                  ),
              )
              .map((g) => g.id),
          }
        : {}),
    };
    this.run(
      "INSERT INTO studio_edit_receipts VALUES (?,?,'edit','edit',?,?,?, ?,?,?,?)",
      input.commandId,
      digest,
      input.timelineId,
      input.actorKind,
      input.timelineId,
      before,
      revision,
      editorCanonical(response),
      now,
    );
    if (!traversal) {
      const previous = parent
        ? this.row('SELECT branch_id FROM studio_edit_history WHERE id=?', parent)
        : undefined;
      const child = this.row(
        'SELECT id FROM studio_edit_history WHERE timeline_id=? AND parent_id IS ? LIMIT 1',
        input.timelineId,
        parent,
      );
      const branch =
        child || !previous
          ? `branch_${editorHash(input.commandId).slice(0, 48)}`
          : String(previous.branch_id);
      this.run(
        'INSERT INTO studio_edit_history VALUES (?,?,?,?,?,?,?,?)',
        cursor,
        input.timelineId,
        parent,
        branch,
        before,
        revision,
        input.commandId,
        now,
      );
    }
    this.host.recordAudit(correlationId, 'studio_editor_command', input.timelineId, { revision });
    const changed = this.db
      .prepare(
        'UPDATE studio_timelines SET revision=?,history_cursor_id=?,updated_at=? WHERE id=? AND revision=? AND history_cursor_id IS ?',
      )
      .run(
        revision,
        cursor,
        now,
        input.timelineId,
        input.expectedTimelineRevision,
        input.expectedHistoryCursorId,
      );
    if (Number(changed.changes) !== 1) throw new EditorError('EDITOR_REVISION_CONFLICT');
    return JSON.parse(editorCanonical(response)) as EditorCommandResult;
  }
  /** Trusted workflow admission reuses M07 eligibility, range and quarantine checks. */
  public validateWorkflowSourceRange(
    ownerId: string,
    input: {
      sourceId: string;
      probeProfileDigest: string;
      sha256: string;
      inPTS: string;
      outPTS: string;
      timebase: { num: number; den: number };
      streams: number[];
    },
  ): void {
    this.eligibleRange(ownerId, input);
  }
  /** Captures an exact binding for synthetic producers. It does no writes. */
  public proposalSourceBinding(segmentId: string, revision: number): EditorProposalSourceBinding {
    const segment = this.segmentRange(segmentId, revision);
    const { source, probe } = this.eligibleRange(String(segment.root.owner_id), segment.range);
    return {
      ...this.sourceBinding(String(segment.root.owner_id), source, probe.resultDigest),
      segmentId,
      segmentRevision: revision,
    };
  }
  private sourceBinding(
    ownerId: string,
    source: Row,
    probeDigest: string,
  ): EditorProposalSourceBinding {
    const owner = this.content(ownerId);
    const generated = this.row(
      'SELECT asset_id,owner_id FROM studio_editor_generated_sources WHERE source_id=?',
      String(source.id),
    );
    const imported = this.row(
      'SELECT imported_asset_id FROM studio_editor_imported_sources WHERE source_id=?',
      String(source.id),
    );
    const binding: EditorProposalSourceBinding = {
      sourceId: String(source.id),
      sourceKind: source.kind as EditorProposalSourceBinding['sourceKind'],
      assetId: String(generated?.asset_id ?? imported?.imported_asset_id),
      sha256: String(source.sha256),
      probeDigest,
      scopeBindingDigest: editorHash([
        String(owner.workspace_id),
        String(owner.content_id),
        String(owner.scope),
        owner.scene_order === null ? null : Number(owner.scene_order),
        owner.canonical_discriminator,
      ]),
    };
    if (generated) {
      const shot = this.shotOwner(
        String(owner.content_id),
        Number(owner.scene_order),
        owner.stored_shot_id as string | null,
      );
      const script = this.row(
        'SELECT s.revision FROM koc_scripts s JOIN studio_workspace_content_items c ON c.script_id=s.id WHERE c.id=?',
        String(owner.content_id),
      );
      const spec =
        shot.kind === 'implicit'
          ? null
          : this.row('SELECT content_revision FROM studio_shots WHERE shot_id=?', shot.shotId);
      binding.generatedShotBinding = {
        shotOwnerId: String(generated.owner_id),
        shotSpecRevision: Number(spec?.content_revision ?? script?.revision),
        ...(shot.kind === 'implicit' ? { scriptRevision: Number(script?.revision) } : {}),
      };
    }
    return binding;
  }
  private proposalBindings(p: EditProposalV1): void {
    const changed = new Set<string>();
    const timeline = this.row('SELECT * FROM studio_timelines WHERE id=?', p.timelineId);
    const assembly = this.row('SELECT * FROM studio_assemblies WHERE id=?', p.assemblyId);
    const head = this.row(
      'SELECT * FROM studio_timeline_revisions WHERE timeline_id=? AND revision=?',
      p.timelineId,
      Number(timeline?.revision),
    );
    if (
      timeline?.archived_at !== null ||
      timeline.assembly_id !== p.assemblyId ||
      Number(timeline.revision) !== p.targetTimelineRevision ||
      head?.document_digest !== p.targetDocumentDigest
    )
      changed.add(p.timelineId);
    if (assembly?.archived_at !== null || Number(assembly.revision) !== p.targetAssemblyRevision)
      changed.add(p.assemblyId);
    if (assembly) {
      try {
        if (this.content(String(assembly.owner_id)).content_id !== p.contentId)
          changed.add(p.contentId);
      } catch {
        changed.add(p.contentId);
      }
    }
    if (p.expiresAt && Date.parse(p.expiresAt) <= Date.parse(this.now())) changed.add(p.proposalId);
    for (const b of p.sourceBindings) {
      try {
        let actual: EditorProposalSourceBinding;
        let owner: Row;
        if (b.segmentId && b.segmentRevision) {
          actual = this.proposalSourceBinding(b.segmentId, b.segmentRevision);
          owner = this.content(
            String(this.segmentRange(b.segmentId, b.segmentRevision).root.owner_id),
          );
        } else {
          const provenance = this.row(
            'SELECT owner_id FROM studio_editor_generated_sources WHERE source_id=?',
            b.sourceId,
          );
          const ownerId = String(provenance?.owner_id ?? assembly?.owner_id);
          owner = this.content(ownerId);
          const probeRow = this.row(
            'SELECT document_json,probe_profile_digest FROM studio_media_probes WHERE source_id=? AND result_digest=? AND source_digest=?',
            b.sourceId,
            b.probeDigest,
            b.sha256,
          );
          if (!probeRow) throw new EditorError('EDITOR_SOURCE_UNAVAILABLE');
          const probe = editorProbeSchema.parse(JSON.parse(String(probeRow.document_json)));
          const stream = probe.streams[0];
          if (!stream?.endPTS) throw new EditorError('EDITOR_SOURCE_UNAVAILABLE');
          const eligible = this.eligibleRange(ownerId, {
            sourceId: b.sourceId,
            sha256: b.sha256,
            probeProfileDigest: String(probeRow.probe_profile_digest),
            inPTS: '0',
            outPTS: stream.endPTS,
            timebase: stream.timebase,
            streams: [stream.index],
          });
          actual = this.sourceBinding(ownerId, eligible.source, eligible.probe.resultDigest);
        }
        if (editorCanonical(actual) !== editorCanonical(b) || owner.content_id !== p.contentId)
          changed.add(b.sourceId);
      } catch (error) {
        if (!(error instanceof EditorError)) throw error;
        changed.add(b.sourceId);
      }
    }
    const bound = (id: string, revision: number) =>
      p.sourceBindings.some((b) => b.segmentId === id && b.segmentRevision === revision);
    if (head)
      for (const c of this.snapshot(p.timelineId, p.targetTimelineRevision).clips)
        if (!bound(c.segmentId, c.segmentRevision)) changed.add(c.segmentId);
    for (const op of p.operations) {
      if (op.kind === 'insert' && !bound(op.clip.segmentId, op.clip.segmentRevision))
        changed.add(op.clip.segmentId);
      if (op.kind === 'replaceTake' && !bound(op.segmentId, op.segmentRevision))
        changed.add(op.segmentId);
    }
    for (const r of [
      ...p.assessments.map((a) => a.range),
      ...p.evidence.flatMap((e) => (e.sourceRange ? [e.sourceRange] : [])),
      ...(p.technicalCoverage?.inspected ?? []),
      ...(p.technicalCoverage?.unknown ?? []),
    ]) {
      const b = p.sourceBindings.find((b) => b.sourceId === r.sourceId);
      if (!b) {
        changed.add(r.sourceId);
        continue;
      }
      try {
        const probeRow = this.row(
          'SELECT document_json FROM studio_media_probes WHERE source_id=? AND result_digest=? AND source_digest=?',
          b.sourceId,
          b.probeDigest,
          b.sha256,
        );
        if (!probeRow) throw new EditorError('EDITOR_SOURCE_UNAVAILABLE');
        const probe = editorProbeSchema.parse(JSON.parse(String(probeRow.document_json)));
        const streams =
          b.segmentId && b.segmentRevision
            ? this.segmentRange(b.segmentId, b.segmentRevision).range.streams
            : probe.streams.map((s) => s.index);
        validateEditorRange({ ...r, streams }, probe);
      } catch (error) {
        if (!(error instanceof EditorError)) throw error;
        changed.add(r.sourceId);
      }
    }
    if (changed.size) throw new EditorError('EDITOR_PROPOSAL_STALE', [...changed].sort());
  }
  private insertProposal(
    p: EditProposalV1,
    origin: string | null,
    commandId: string,
    actor: string,
    now: string,
    basis: 'technical' | 'semantic',
  ): void {
    if (this.row('SELECT id FROM studio_edit_proposals WHERE id=?', p.proposalId))
      throw new EditorError('EDITOR_PROPOSAL_INVALID');
    this.run(
      'INSERT INTO studio_edit_proposals VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      p.proposalId,
      p.proposalDigest,
      p.producer.kind,
      p.producer.name,
      p.producer.version,
      basis,
      p.contentId,
      p.assemblyId,
      p.targetAssemblyRevision,
      p.timelineId,
      p.targetTimelineRevision,
      p.targetDocumentDigest,
      p.profileId,
      p.profileVersion,
      p.profileDigest,
      editorCanonical(p),
      p.workflowRunId ?? null,
      p.workflowItemId ?? null,
      origin,
      p.createdAt,
    );
    this.run(
      "INSERT INTO studio_proposal_reviews VALUES (?,1,'pending',?,?,?,?)",
      p.proposalId,
      actor,
      commandId,
      now,
      now,
    );
  }
  private simulateProposal(p: EditProposalV1, commandId: string): TimelineDocumentV1 {
    return simulateEditorCommands(
      this.snapshot(p.timelineId, p.targetTimelineRevision),
      parseEditorOperations(p.operations),
      (clip) => this.segmentRange(clip.segmentId, clip.segmentRevision, true).range.timebase,
      (id, index, side) => `split_${editorHash([commandId, id, index, side]).slice(0, 48)}`,
      (clip, id, revision) => this.replacementRange(clip, id, revision),
      (doc, operation, index) =>
        this.compose(
          doc,
          operation,
          this.require('studio_assemblies', p.assemblyId),
          commandId,
          index,
        ),
    ).document;
  }
  private replacementRange(
    clip: TimelineDocumentV1['clips'][number],
    id: string,
    revision: number,
  ) {
    const old = this.segmentRange(clip.segmentId, clip.segmentRevision, true),
      next = this.segmentRange(id, revision);
    const a = this.content(String(old.root.owner_id)),
      b = this.content(String(next.root.owner_id));
    if (
      a.scope !== 'shot' ||
      b.scope !== 'shot' ||
      a.content_id !== b.content_id ||
      a.scene_order !== b.scene_order ||
      a.canonical_discriminator !== b.canonical_discriminator
    )
      throw new EditorError('EDITOR_TAKE_NOT_FROM_SHOT');
    this.eligibleRange(String(next.root.owner_id), next.range);
    return next.range;
  }
  private reviewProposal(
    id: string,
    before: number,
    state: string,
    actor: string,
    receipt: string,
    now: string,
  ): void {
    const changed = this.db
      .prepare(
        "UPDATE studio_proposal_reviews SET revision=revision+1,state=?,actor_kind=?,receipt_id=?,updated_at=? WHERE proposal_id=? AND revision=? AND state='pending'",
      )
      .run(state, actor, receipt, now, id, before);
    if (Number(changed.changes) !== 1) throw new EditorError('EDITOR_REVISION_CONFLICT');
  }
  /** One transaction-bound body shared by fixture and trusted workflow admission. */
  private persistPendingProposal(
    input: EditorProposalCreate | WorkflowProposalCreate | SegmentIntelligenceProposalCreate,
    correlationId: string,
    basis: 'technical' | 'semantic',
    pendingBarrier?: () => void,
  ): EditorCommandResult {
    const digest = editorHash(input),
      replay = this.replay(input.commandId, digest);
    if (replay) return replay;
    const now = this.now();
    const proposal = validateEditProposal(input.proposal, editorHash);
    if (proposal.assessments.some((a) => a.basis !== basis))
      throw new EditorError('EDITOR_PROPOSAL_INVALID');
    try {
      this.proposalBindings(proposal);
    } catch (error) {
      if (!(error instanceof EditorError)) throw error;
      throw new EditorError('EDITOR_PROPOSAL_INVALID', error.affectedIds);
    }
    // Validate frozen operations now as well as on Apply; no receipt or snapshot is written.
    const timeline = this.require('studio_timelines', proposal.timelineId);
    const document = this.simulateProposal(proposal, input.commandId);
    this.documentPins(
      document,
      String(this.require('studio_assemblies', String(timeline.assembly_id)).owner_id),
    );

    this.insertProposal(proposal, null, input.commandId, input.actorKind, now, basis);
    pendingBarrier?.();
    const response: EditorCommandResult = {
      schemaVersion: 1,
      commandId: input.commandId,
      kind: input.kind,
      id: proposal.proposalId,
      revision: 1,
      historyCursorId: null,
      allocated: [],
    };
    this.run(
      "INSERT INTO studio_edit_receipts VALUES (?,?,'root','review',?,?,NULL,0,1,?,?)",
      input.commandId,
      digest,
      proposal.proposalId,
      input.actorKind,
      editorCanonical(response),
      now,
    );
    this.host.recordAudit(correlationId, 'studio_editor_root', proposal.proposalId, {
      revision: 1,
    });
    return JSON.parse(editorCanonical(response)) as EditorCommandResult;
  }
  public createSegmentIntelligenceProposalInTransaction(
    input: { commandId: string; proposal: EditProposalV1; createdAt: string },
    correlationId: string,
  ): EditorCommandResult {
    if (!this.db.isTransaction) throw new EditorError('EDITOR_PROPOSAL_INVALID');
    const p = validateEditProposal(input.proposal, editorHash);
    const key = `${p.producer.kind}:${p.producer.name}:${String(p.producer.version)}`;
    const registration =
      SEGMENT_INTELLIGENCE_PROPOSAL_REGISTRY['m09d_segment_intelligence:take_selection:1'];
    if (
      key !== 'm09d_segment_intelligence:take_selection:1' ||
      p.workflowRunId !== undefined ||
      p.workflowItemId !== undefined
    )
      throw new EditorError('EDITOR_PROPOSAL_INVALID');
    return this.persistPendingProposal(
      {
        schemaVersion: 1,
        commandId: input.commandId,
        actorKind: 'person',
        kind: 'createProposal',
        proposal: p,
        createdAt: input.createdAt,
      },
      correlationId,
      registration.basis,
    );
  }
  public createWorkflowProposalInTransaction(
    raw: WorkflowProposalCreate,
    correlationId: string,
    pendingBarrier?: () => void,
  ): EditorCommandResult {
    const parsed = workflowProposalCreateSchema.safeParse(raw);
    if (!parsed.success || !this.db.isTransaction) throw new EditorError('EDITOR_PROPOSAL_INVALID');
    const input = parsed.data,
      p = input.proposal,
      registration = WORKFLOW_PROPOSAL_REGISTRY[input.producerId];
    if (
      editorCanonical(p.producer) !== editorCanonical(registration.producer) ||
      !p.workflowRunId ||
      !p.workflowItemId
    )
      throw new EditorError('EDITOR_PROPOSAL_INVALID');
    return this.persistPendingProposal(input, correlationId, registration.basis, pendingBarrier);
  }
  public createProposal(
    raw: EditorProposalCreate,
    correlationId: string,
    basis: 'technical' | 'semantic',
  ): EditorCommandResult {
    return this.rootCommand(raw, correlationId, basis);
  }
  public rootCommand(
    raw: EditorRootCommand | EditorProposalCreate,
    correlationId: string,
    fixture: false | 'technical' | 'semantic' = false,
  ): EditorCommandResult {
    const parsed = fixture
      ? editorProposalCreateSchema.safeParse(raw)
      : editorRootCommandSchema.safeParse(raw);
    if (!parsed.success) throw new EditorError('EDITOR_DOCUMENT_INVALID');
    const input = parsed.data,
      digest = editorHash(input);
    const result = this.transaction(() => {
      const replay = this.replay(input.commandId, digest);
      if (replay) return replay;
      if (input.kind === 'createProposal') {
        if (!fixture) throw new EditorError('EDITOR_PROPOSAL_INVALID');
        const response = this.persistPendingProposal(input, correlationId, fixture);
        this.barrier?.('beforeCommit');
        return response;
      }
      if (input.kind === 'createAiDraft') throw new EditorError('EDITOR_FEATURE_UNSUPPORTED');
      if (input.kind === 'undoAiDraft') return this.undoDraft(input, digest, correlationId);
      if (input.kind === 'createDraftFromShotOrder') {
        const response = this.draft(input, digest, correlationId);
        this.barrier?.('beforeCommit');
        return response;
      }
      if (input.kind === 'createFilmFromScenes') {
        const response = this.createFilm(input, digest, correlationId);
        this.barrier?.('beforeCommit');
        return response;
      }
      if (input.kind === 'createShotAssemblyFromSegments') {
        const response = this.shotAssembly(input, digest, correlationId);
        this.barrier?.('beforeCommit');
        return response;
      }
      if (input.kind === 'duplicateAssembly') {
        const response = this.duplicateAssembly(input, digest, correlationId);
        this.barrier?.('beforeCommit');
        return response;
      }
      const now = this.now();
      let before: number, revision: number, id: string, target: string;
      let assemblySnapshot: EditorAssemblySnapshot | undefined,
        previousAssemblySnapshot: EditorAssemblySnapshot | undefined;
      if ('proposalId' in input) {
        const row = this.row('SELECT * FROM studio_edit_proposals WHERE id=?', input.proposalId);
        const review = this.row(
          'SELECT * FROM studio_proposal_reviews WHERE proposal_id=?',
          input.proposalId,
        );
        if (!row || !review) throw new EditorError('EDITOR_NOT_FOUND');
        const p = validateEditProposal(JSON.parse(String(row.document_json)), editorHash);
        if (p.proposalDigest !== input.proposalDigest)
          throw new EditorError('EDITOR_PROPOSAL_INVALID');
        if (review.state !== 'pending')
          throw new EditorError('EDITOR_PROPOSAL_STALE', [input.proposalId]);
        if (Number(review.revision) !== input.expectedReviewRevision)
          throw new EditorError('EDITOR_REVISION_CONFLICT');
        before = Number(review.revision);
        revision = before + 1;
        id = input.proposalId;
        target = 'review';
        if (input.kind === 'applyProposal') {
          this.proposalBindings(p);
          if (input.expectedTimelineRevision !== p.targetTimelineRevision)
            throw new EditorError('EDITOR_PROPOSAL_STALE', [p.timelineId]);
          if (
            input.applyPolicy.mode === 'apply_valid_technical' &&
            (row.basis !== 'technical' ||
              p.assessments.some((a) => a.verdict === 'UNCERTAIN') ||
              p.uncertainty.categories.length ||
              p.uncertainty.missingEvidence.length)
          )
            throw new EditorError('EDITOR_PROPOSAL_INVALID');
          const timeline = this.require('studio_timelines', p.timelineId);
          const response = this.commitCommand(
            {
              schemaVersion: 1,
              commandId: input.commandId,
              actorKind: input.actorKind,
              timelineId: p.timelineId,
              expectedTimelineRevision: input.expectedTimelineRevision,
              expectedHistoryCursorId: timeline.history_cursor_id as string | null,
              operations: p.operations,
            },
            correlationId,
            digest,
          );
          this.run(
            'INSERT INTO studio_proposal_applications VALUES (?,?,?,?,?,?)',
            p.proposalId,
            response.commandId,
            input.applyPolicy.id,
            input.applyPolicy.version,
            input.applyPolicy.digest,
            now,
          );
          this.reviewProposal(
            p.proposalId,
            before,
            'applied',
            input.actorKind,
            input.commandId,
            now,
          );
          this.barrier?.('beforeCommit');
          return response;
        }
        if (input.kind === 'modifyProposal') {
          try {
            const { proposalDigest: _oldDigest, ...body } = p;
            void _oldDigest;
            const modified = {
              ...body,
              proposalId: input.newProposalId,
              operations: parseEditorOperations(input.operations),
              uncertainty: {
                ...p.uncertainty,
                assumptions: [...p.uncertainty.assumptions, ...input.reasons],
              },
            };
            const next = validateEditProposal(
              { ...modified, proposalDigest: editorHash(modified) },
              editorHash,
            );
            this.proposalBindings(next);
            const result = this.simulateProposal(next, input.commandId);
            this.documentPins(
              result,
              String(this.require('studio_assemblies', p.assemblyId).owner_id),
            );
            this.insertProposal(
              next,
              p.proposalId,
              input.commandId,
              input.actorKind,
              now,
              row.basis as 'technical' | 'semantic',
            );
          } catch (error) {
            if (!(error instanceof EditorError)) throw error;
            if (error.code === 'EDITOR_PROPOSAL_STALE') throw error;
            throw new EditorError('EDITOR_PROPOSAL_INVALID', error.affectedIds);
          }
        }
        this.reviewProposal(
          p.proposalId,
          before,
          input.kind === 'modifyProposal' ? 'modified' : 'rejected',
          input.actorKind,
          input.commandId,
          now,
        );
      } else if (input.kind === 'promoteDraft') {
        const conflict = (): never => {
          throw new EditorError('EDITOR_PROMOTION_CONFLICT', [
            input.ownerId,
            input.draft.assemblyId,
          ]);
        };
        const owner =
          this.row('SELECT * FROM studio_edit_owners WHERE id=?', input.ownerId) ?? conflict();
        if (
          owner.archived_at !== null ||
          Number(owner.revision) !== input.expectedOwnerRevision ||
          owner.active_assembly_id !== (input.expectedActiveAssembly?.assemblyId ?? null)
        )
          conflict();
        this.content(input.ownerId);
        const matches = (pin: EditorAssemblyPin) => {
          const assembly = this.row('SELECT * FROM studio_assemblies WHERE id=?', pin.assemblyId);
          const timeline = this.row('SELECT * FROM studio_timelines WHERE id=?', pin.timelineId);
          return (
            assembly?.archived_at === null &&
            assembly.owner_id === input.ownerId &&
            Number(assembly.revision) === pin.assemblyRevision &&
            timeline?.archived_at === null &&
            timeline.assembly_id === pin.assemblyId &&
            Number(timeline.revision) === pin.timelineRevision
          );
        };
        if (
          !matches(input.draft) ||
          (input.expectedActiveAssembly && !matches(input.expectedActiveAssembly))
        )
          conflict();
        const receipt = this.row(
          "SELECT response_json FROM studio_edit_receipts WHERE target_kind='assembly' AND target_id=? AND receipt_kind='root' AND before_revision=0",
          input.draft.assemblyId,
        );
        if (
          !receipt ||
          (JSON.parse(String(receipt.response_json)) as EditorCommandResult).kind !==
            'createDraftFromShotOrder' ||
          owner.active_assembly_id === input.draft.assemblyId
        )
          conflict();
        before = Number(owner.revision);
        revision = before + 1;
        id = input.ownerId;
        target = 'promotion';
        const result = this.db
          .prepare(
            'UPDATE studio_edit_owners SET active_assembly_id=?,revision=?,updated_at=? WHERE id=? AND revision=? AND active_assembly_id IS ?',
          )
          .run(
            input.draft.assemblyId,
            revision,
            now,
            id,
            before,
            input.expectedActiveAssembly?.assemblyId ?? null,
          );
        if (Number(result.changes) !== 1) conflict();
      } else if (input.kind === 'setActiveAssembly') {
        this.content(input.ownerId);
        const owner = this.require('studio_edit_owners', input.ownerId);
        const assembly = this.require('studio_assemblies', input.assemblyId);
        if (assembly.owner_id !== input.ownerId) throw new EditorError('EDITOR_SCOPE_MISMATCH');
        if (
          Number(owner.revision) !== input.expectedOwnerRevision ||
          Number(assembly.revision) !== input.expectedAssemblyRevision
        )
          throw new EditorError('EDITOR_REVISION_CONFLICT');
        before = Number(owner.revision);
        revision = before + 1;
        id = input.ownerId;
        target = 'owner';
        const changed = this.db
          .prepare(
            'UPDATE studio_edit_owners SET active_assembly_id=?,revision=?,updated_at=? WHERE id=? AND revision=?',
          )
          .run(input.assemblyId, revision, now, id, before);
        if (Number(changed.changes) !== 1) throw new EditorError('EDITOR_REVISION_CONFLICT');
      } else if (input.kind === 'chooseTake') {
        const owner = this.content(input.ownerId);
        if (owner.scope !== 'shot') throw new EditorError('EDITOR_SCOPE_MISMATCH');
        const choice = this.row(
          'SELECT * FROM studio_take_choices WHERE owner_id=?',
          input.ownerId,
        );
        before = Number(choice?.revision ?? 0);
        revision = before + 1;
        id = input.ownerId;
        target = 'takeChoice';
        if (before !== input.expectedChoiceRevision)
          throw new EditorError('EDITOR_REVISION_CONFLICT');
        this.verifyGenerated(input.ownerId, input.assetId, input.sha256);
        if (choice)
          this.run(
            'UPDATE studio_take_choices SET asset_id=?,revision=?,updated_at=? WHERE owner_id=? AND revision=?',
            input.assetId,
            revision,
            now,
            id,
            before,
          );
        else
          this.run(
            'INSERT INTO studio_take_choices VALUES (?,?,1,NULL,?,?)',
            id,
            input.assetId,
            now,
            now,
          );
      } else if ('segmentId' in input) {
        const root = this.row('SELECT * FROM studio_segments WHERE id=?', input.segmentId);
        if (!root) throw new EditorError('EDITOR_NOT_FOUND');
        before = Number(root.revision);
        revision = before + 1;
        id = input.segmentId;
        target = 'segment';
        if (before !== input.expectedSegmentRevision)
          throw new EditorError('EDITOR_REVISION_CONFLICT');
        if ((input.kind === 'restoreSegment') === (root.archived_at === null))
          throw new EditorError('EDITOR_ARCHIVED');
        const previous = this.row(
          'SELECT * FROM studio_segment_revisions WHERE segment_id=? AND revision=?',
          id,
          before,
        );
        if (!previous) throw new EditorError('EDITOR_NOT_FOUND');
        const range =
          input.kind === 'reviseSegment'
            ? input
            : {
                sourceId: String(previous.source_id),
                probeProfileDigest: String(previous.probe_profile_digest),
                sha256: String(previous.asset_digest),
                inPTS: String(previous.in_pts),
                outPTS: String(previous.out_pts),
                timebase: {
                  num: Number(previous.timebase_num),
                  den: Number(previous.timebase_den),
                },
                streams: JSON.parse(String(previous.streams_json)) as number[],
              };
        if (input.kind === 'archiveSegment') {
          if (
            this.row(
              'SELECT p.clip_id FROM studio_timeline_revision_sources p JOIN studio_timelines t ON t.id=p.timeline_id AND t.revision=p.timeline_revision JOIN studio_assemblies a ON a.id=t.assembly_id WHERE p.segment_id=? AND t.archived_at IS NULL AND a.archived_at IS NULL LIMIT 1',
              id,
            )
          )
            throw new EditorError('EDITOR_SOURCE_PINNED');
        } else this.eligibleRange(String(root.owner_id), range);
        this.run(
          'INSERT INTO studio_segment_revisions VALUES (?,?,?,?,?,?,?,?,?,?,?)',
          id,
          revision,
          range.sourceId,
          range.probeProfileDigest,
          range.sha256,
          editorTime(range.inPTS),
          editorTime(range.outPTS),
          range.timebase.num,
          range.timebase.den,
          editorCanonical(range.streams),
          now,
        );
        this.run(
          'UPDATE studio_segments SET revision=?,archived_at=?,updated_at=? WHERE id=? AND revision=?',
          revision,
          input.kind === 'archiveSegment' ? now : null,
          now,
          id,
          before,
        );
      } else {
        const assembly = this.row('SELECT * FROM studio_assemblies WHERE id=?', input.assemblyId);
        if (!assembly) throw new EditorError('EDITOR_NOT_FOUND');
        const timeline = this.row(
          'SELECT * FROM studio_timelines WHERE assembly_id=?',
          input.assemblyId,
        );
        if (!timeline) throw new EditorError('EDITOR_NOT_FOUND');
        before = Number(assembly.revision);
        revision = before + 1;
        id = input.assemblyId;
        target = 'assembly';
        if (
          before !== input.expectedAssemblyRevision ||
          Number(timeline.revision) !== input.expectedTimelineRevision
        )
          throw new EditorError('EDITOR_REVISION_CONFLICT');
        const restoring = input.kind === 'restoreAssembly';
        if (restoring === (assembly.archived_at === null)) throw new EditorError('EDITOR_ARCHIVED');
        this.content(String(assembly.owner_id));
        if (
          !restoring &&
          this.require('studio_edit_owners', String(assembly.owner_id)).active_assembly_id ===
            assembly.id
        )
          throw new EditorError('EDITOR_ACTIVE_ASSEMBLY');
        if (!restoring && this.content(String(assembly.owner_id)).scope === 'scene') {
          const films = this.pinningFilms(input.assemblyId);
          if (films.length)
            throw new EditorError(
              'EDITOR_ASSEMBLY_PINNED',
              films.map((f) => `${f.assemblyId}:${f.title}:r${String(f.timelineRevision)}`),
            );
        }
        const document = this.storedSnapshot(String(timeline.id), Number(timeline.revision));
        this.appendSnapshot(
          timeline,
          { ...assembly, revision },
          document,
          Number(timeline.revision) + 1,
          now,
          restoring ? undefined : document,
        );
        const archived = restoring ? null : now;
        previousAssemblySnapshot = this.assemblySnapshot(assembly);
        assemblySnapshot = {
          ...previousAssemblySnapshot,
          revision,
          archivedAt: archived,
          updatedAt: now,
        };
        this.run(
          'UPDATE studio_assemblies SET revision=?,archived_at=?,updated_at=? WHERE id=? AND revision=?',
          revision,
          archived,
          now,
          id,
          before,
        );
        this.run(
          'UPDATE studio_timelines SET revision=revision+1,archived_at=?,updated_at=? WHERE id=? AND revision=?',
          archived,
          now,
          String(timeline.id),
          input.expectedTimelineRevision,
        );
      }
      const response: EditorCommandResult = {
        schemaVersion: 1,
        commandId: input.commandId,
        kind: input.kind,
        id,
        revision,
        historyCursorId: null,
        allocated: [],
        ...(assemblySnapshot && previousAssemblySnapshot
          ? { assemblySnapshot, previousAssemblySnapshot }
          : {}),
        ...(input.kind === 'modifyProposal'
          ? {
              proposalId: input.newProposalId,
              proposalDigest: String(
                this.row('SELECT digest FROM studio_edit_proposals WHERE id=?', input.newProposalId)
                  ?.digest,
              ),
            }
          : {}),
      };
      this.run(
        "INSERT INTO studio_edit_receipts VALUES (?,?,'root',?,?,?,NULL,?,?,?,?)",
        input.commandId,
        digest,
        target,
        id,
        input.actorKind,
        before,
        revision,
        editorCanonical(response),
        now,
      );
      this.host.recordAudit(correlationId, 'studio_editor_root', id, { revision });
      this.barrier?.('beforeCommit');
      return JSON.parse(editorCanonical(response)) as EditorCommandResult;
    });
    this.barrier?.('afterCommit');
    return result;
  }
  /**
   * M07 2b-i library read model for one content item. Reads only; takes use the same eligibility
   * rule as `verifyGenerated` (completed original video of the resolved shot), and quarantined media
   * stays listed with its reason rather than disappearing.
   */
  public library(contentId: string): EditorLibraryView {
    const content = this.row('SELECT * FROM studio_workspace_content_items WHERE id=?', contentId);
    if (!content) throw new EditorError('EDITOR_NOT_FOUND', [contentId]);
    const projectId = String(content.project_id);
    const script = this.row(
      'SELECT scenes_json FROM koc_scripts WHERE id=?',
      String(content.script_id),
    );
    const scriptScenes = script
      ? (JSON.parse(String(script.scenes_json)) as Array<{
          order: number;
          durationSeconds?: number;
        }>)
      : [];
    const all = <T>(sql: string, ...values: SQLInputValue[]) =>
      this.db.prepare(sql).all(...values) as T[];
    const workspace = this.row(
      'SELECT workspace_id FROM studio_edit_project_workspaces WHERE project_id=?',
      projectId,
    );
    const owners = all<{
      owner_id: string;
      scope: string;
      scene_order: number | null;
      canonical_discriminator: string;
      revision: number;
      active_assembly_id: string | null;
    }>(
      'SELECT c.owner_id,c.scope,c.scene_order,c.canonical_discriminator,o.revision,o.active_assembly_id FROM studio_edit_content_owners c JOIN studio_edit_owners o ON o.id=c.owner_id WHERE c.content_id=? AND o.archived_at IS NULL',
      contentId,
    );
    const ownerView = (row: (typeof owners)[number] | undefined): EditorLibraryOwnerView | null =>
      row
        ? {
            ownerId: row.owner_id,
            revision: row.revision,
            activeAssemblyId: row.active_assembly_id,
          }
        : null;
    const ownerOf = (scope: string, sceneOrder: number | null, key: string) =>
      owners.find(
        (o) =>
          o.scope === scope && o.scene_order === sceneOrder && o.canonical_discriminator === key,
      );
    // Takes: every completed original video of this content's jobs, oldest job first.
    const takeRows = all<{
      asset_id: string;
      sha256: string;
      mime_type: string;
      job_id: string;
      job_created_at: string;
      candidate_ordinal: number;
      quarantined: number;
    }>(
      `SELECT a.id AS asset_id, a.sha256, a.mime_type, j.id AS job_id, j.created_at AS job_created_at,
              c.candidate_ordinal,
              EXISTS(SELECT 1 FROM acquisition_corrections q WHERE q.asset_id = a.id) AS quarantined
         FROM assets a JOIN jobs j ON j.id = a.job_id
         JOIN provider_results r ON r.asset_id = a.id AND r.variant = 'original'
         JOIN provider_candidates_resolved c ON c.provider_result_id = r.id AND c.disposition = 'completed'
        WHERE a.mime_type LIKE 'video/%'
          AND (j.id IN (SELECT job_id FROM studio_generation_targets WHERE content_id = ?)
            OR j.id IN (SELECT job_id FROM studio_workspace_generation_links WHERE content_id = ?))
        ORDER BY j.created_at, j.id, c.candidate_ordinal, r.id, a.id`,
      contentId,
      contentId,
    );
    const takesByShot = new Map<string, EditorLibraryTakeView[]>();
    for (const t of takeRows) {
      const target = this.host.resolvedShotOfJob(t.job_id);
      if (target?.contentId !== contentId) continue;
      let key: string;
      try {
        const shot = this.shotOwner(contentId, target.sceneOrder, target.storedShotId);
        key = shot.kind === 'shot' ? shot.shotId : 'legacy_primary';
      } catch (error) {
        if (error instanceof EditorError) continue;
        throw error;
      }
      const source = this.generatedSourceForAsset(t.asset_id);
      const bucket = `${String(target.sceneOrder)}:${key}`;
      const list = takesByShot.get(bucket) ?? [];
      list.push({
        assetId: t.asset_id,
        sha256: t.sha256,
        mimeType: t.mime_type,
        jobId: t.job_id,
        jobCreatedAt: t.job_created_at,
        candidateOrdinal: t.candidate_ordinal,
        available: !t.quarantined,
        unavailableReason: t.quarantined ? 'quarantined' : null,
        source: source
          ? {
              sourceId: source.sourceId,
              probes: all<{ document_json: string }>(
                'SELECT document_json FROM studio_media_probes WHERE source_id=? ORDER BY created_at, probe_profile_digest',
                source.sourceId,
              ).map((p) => {
                const probe = editorProbeSchema.parse(JSON.parse(p.document_json) as unknown);
                const video = probe.streams.find((s) => s.kind === 'video');
                const verified =
                  probe.status === 'supported' &&
                  video !== undefined &&
                  video.durationEvidence !== 'unknown' &&
                  video.endPTS !== null;
                return {
                  profileDigest: probe.profileDigest,
                  evidence: probe.evidence,
                  status: probe.status,
                  unsupportedReason: probe.unsupportedReason ?? null,
                  video:
                    verified && video.endPTS !== null
                      ? {
                          endPTS: video.endPTS,
                          timebase: video.timebase,
                          frameCount: video.framePTS.length,
                          fps: video.fps ?? null,
                        }
                      : null,
                };
              }),
            }
          : null,
      });
      takesByShot.set(bucket, list);
    }
    const sourceAsset = (sourceId: string) =>
      this.row('SELECT asset_id FROM studio_editor_generated_sources WHERE source_id=?', sourceId)
        ?.asset_id ??
      this.row(
        'SELECT imported_asset_id FROM studio_editor_imported_sources WHERE source_id=?',
        sourceId,
      )?.imported_asset_id ??
      null;
    const segmentsOf = (ownerId: string): EditorLibrarySegmentView[] =>
      all<Row>(
        'SELECT s.id, s.revision, s.archived_at, s.created_at, s.updated_at, r.source_id, r.probe_profile_digest, r.asset_digest, CAST(r.in_pts AS TEXT) AS in_pts, CAST(r.out_pts AS TEXT) AS out_pts, r.timebase_num, r.timebase_den, r.streams_json FROM studio_segments s JOIN studio_segment_revisions r ON r.segment_id=s.id AND r.revision=s.revision WHERE s.owner_id=? ORDER BY s.created_at, s.rowid',
        ownerId,
      ).map((s) => {
        const asset = sourceAsset(String(s.source_id));
        return {
          segmentId: String(s.id),
          revision: Number(s.revision),
          archived: s.archived_at !== null,
          sourceId: String(s.source_id),
          assetId: asset === null ? null : String(asset),
          probeProfileDigest: String(s.probe_profile_digest),
          sha256: String(s.asset_digest),
          inPTS: String(s.in_pts),
          outPTS: String(s.out_pts),
          timebase: { num: Number(s.timebase_num), den: Number(s.timebase_den) },
          streams: JSON.parse(String(s.streams_json)) as number[],
          createdAt: String(s.created_at),
          updatedAt: String(s.updated_at),
        };
      });
    const assembliesOf = (ownerId: string): EditorLibraryAssemblyView[] =>
      all<Row>('SELECT * FROM studio_assemblies WHERE owner_id=? ORDER BY ordinal', ownerId).map(
        (a) => {
          const timeline = this.row(
            'SELECT * FROM studio_timelines WHERE assembly_id=?',
            String(a.id),
          );
          const receipt = this.row(
            "SELECT response_json FROM studio_edit_receipts WHERE target_kind='assembly' AND target_id=? AND before_revision=0 AND receipt_kind='root'",
            String(a.id),
          );
          const kind = receipt
            ? (JSON.parse(String(receipt.response_json)) as EditorCommandResult).kind
            : null;
          const document = timeline
            ? this.snapshot(String(timeline.id), Number(timeline.revision))
            : null;
          const clips = (document?.clips ?? [])
            .filter((c) => !c.archived)
            .sort(
              (x, y) =>
                Number(editorTime(x.startFrame) - editorTime(y.startFrame)) ||
                (x.id < y.id ? -1 : 1),
            );
          const end = document ? timelineExtent(document) : 0n;
          return {
            assemblyId: String(a.id),
            title: String(a.title),
            ordinal: Number(a.ordinal),
            revision: Number(a.revision),
            archived: a.archived_at !== null,
            createdBy:
              kind === 'createShotAssemblyFromSegments'
                ? 'shot_cut'
                : kind === 'createDraftFromShotOrder'
                  ? 'draft'
                  : 'manual',
            timelineId: timeline ? String(timeline.id) : null,
            timelineRevision: timeline ? Number(timeline.revision) : null,
            historyCursorId: timeline ? (timeline.history_cursor_id as string | null) : null,
            fps: document?.output.fps ?? null,
            durationFrames: end.toString(),
            clips: clips.map((c) => ({
              clipId: c.id,
              revision: c.revision,
              trackId: c.trackId,
              segmentId: c.segmentId,
              segmentRevision: c.segmentRevision,
              sourceInPTS: c.sourceInPTS,
              sourceOutPTS: c.sourceOutPTS,
              startFrame: c.startFrame,
              durationFrames: c.durationFrames,
            })),
          };
        },
      );
    const sceneAssembliesOf = (
      owner: (typeof owners)[number] | undefined,
      shots: EditorLibraryShotView[],
    ): EditorLibrarySceneAssemblyView[] => {
      if (!owner) return [];
      return assembliesOf(owner.owner_id).map((assembly) => {
        const result: EditorLibrarySceneAssemblyView = {
          ...assembly,
          isActive: assembly.assemblyId === owner.active_assembly_id,
          blocks: [],
          reservations: [],
        };
        const { timelineId, timelineRevision } = assembly;
        if (timelineId === null || timelineRevision === null) return result;
        const document = this.snapshot(timelineId, timelineRevision);
        const reserved = (markers: TimelineDocumentV1['markers']) =>
          markers.filter(
            (m): m is TimelineDocumentV1['markers'][number] & { endFrame: string } =>
              !m.archived && !!m.reservesTime && m.endFrame !== null,
          );
        const nested = new Set(
          document.compositionGroups.flatMap((g) => (g.mapping.groups ?? []).map(([, id]) => id)),
        );
        const ownedMarkers = new Set<string>();
        result.blocks = document.compositionGroups.flatMap((group) => {
          if (nested.has(group.id)) return [];
          const items = compositionItems(document, group);
          const clips = (items.clips as TimelineDocumentV1['clips']).filter((c) => !c.archived);
          const markers = reserved(items.markers as TimelineDocumentV1['markers']);
          for (const marker of items.markers as TimelineDocumentV1['markers'])
            ownedMarkers.add(marker.id);
          const ranges = [
            ...clips.map(
              (c) =>
                [
                  editorTime(c.startFrame),
                  editorTime(c.startFrame) + editorTime(c.durationFrames),
                ] as const,
            ),
            ...markers.map((m) => [editorTime(m.frame), editorTime(m.endFrame)] as const),
          ];
          if (!ranges.length) return [];
          const origin = this.row(
            'SELECT mapping_json FROM studio_assembly_revision_origins WHERE timeline_id=? AND composition_group_id=? ORDER BY timeline_revision DESC LIMIT 1',
            timelineId,
            group.id,
          );
          const baseline = origin
            ? (
                JSON.parse(String(origin.mapping_json)) as {
                  baseline: Parameters<typeof compositionTranslation>[0];
                }
              ).baseline
            : undefined;
          const shot = shots.find((s) =>
            s.assemblies.some((a) => a.assemblyId === group.childAssemblyId),
          );
          const childAssembly = this.row(
            'SELECT archived_at FROM studio_assemblies WHERE id=?',
            group.childAssemblyId,
          );
          const [start, end] = ranges.reduce(
            ([start, end], [a, b]) => [a < start ? a : start, b > end ? b : end] as const,
          );
          return [
            {
              groupId: group.id,
              pin: compositionPin(group),
              shotKey: shot?.key ?? null,
              pinnedAssemblyArchived: childAssembly?.archived_at != null,
              startFrame: start.toString(),
              endFrame: end.toString(),
              childExtentFrames: timelineExtent(
                this.snapshot(group.childTimelineId, group.childTimelineRevision),
              ).toString(),
              localEditIds: compositionTranslation(
                baseline,
                items as Parameters<typeof compositionTranslation>[1],
                group.id,
              ).conflicts,
            },
          ];
        });
        result.reservations = reserved(document.markers)
          .filter((m) => !ownedMarkers.has(m.id))
          .map((m) => ({
            markerId: m.id,
            revision: m.revision,
            frame: m.frame,
            endFrame: m.endFrame,
            label: m.label,
          }));
        return result;
      });
    };
    const details = all<{ scene_order: number; title: string }>(
      'SELECT scene_order, title FROM studio_scene_creative_details WHERE content_id=? ORDER BY scene_order',
      contentId,
    );
    const scenes: EditorLibrarySceneView[] = details.map((detail) => {
      const sceneOrder = detail.scene_order;
      const sceneSeconds =
        scriptScenes.find((s) => s.order === sceneOrder)?.durationSeconds ?? null;
      const shotRows = all<{
        shot_id: string;
        shot_order: number | null;
        is_primary: number;
        duration_seconds: number;
        archived_at: string | null;
      }>(
        'SELECT shot_id, shot_order, is_primary, duration_seconds, archived_at FROM studio_shots WHERE content_id=? AND scene_order=? ORDER BY archived_at IS NOT NULL, shot_order, created_at, shot_id',
        contentId,
        sceneOrder,
      );
      const shots = (
        shotRows.length
          ? shotRows.map((s) => ({
              key: s.is_primary ? 'legacy_primary' : s.shot_id,
              shotId: s.shot_id,
              shotOrder: s.shot_order,
              isPrimary: !!s.is_primary,
              archived: s.archived_at !== null,
              targetSeconds: s.duration_seconds,
            }))
          : [
              {
                key: 'legacy_primary',
                shotId: null,
                shotOrder: 1,
                isPrimary: true,
                archived: false,
                targetSeconds: sceneSeconds,
              },
            ]
      ).map((shot): EditorLibraryShotView => {
        const owner = ownerOf('shot', sceneOrder, shot.key);
        const choice = owner
          ? this.row(
              'SELECT asset_id, revision FROM studio_take_choices WHERE owner_id=?',
              owner.owner_id,
            )
          : undefined;
        return {
          ...shot,
          owner: ownerView(owner),
          choice: choice
            ? { assetId: String(choice.asset_id), revision: Number(choice.revision) }
            : null,
          takes: takesByShot.get(`${String(sceneOrder)}:${shot.key}`) ?? [],
          segments: owner ? segmentsOf(owner.owner_id) : [],
          assemblies: owner ? assembliesOf(owner.owner_id) : [],
        };
      });
      return {
        sceneOrder,
        title: detail.title,
        targetSeconds: sceneSeconds,
        owner: ownerView(ownerOf('scene', sceneOrder, 'scene')),
        shots,
        assemblies: [],
      };
    });
    const allShots = scenes.flatMap((scene) => scene.shots);
    for (const scene of scenes)
      scene.assemblies = sceneAssembliesOf(ownerOf('scene', scene.sceneOrder, 'scene'), allShots);
    return {
      contractVersion: 1,
      contentId,
      projectId,
      workspaceId: workspace ? String(workspace.workspace_id) : null,
      filmOwner: ownerView(ownerOf('film', null, 'film')),
      filmAssemblies: this.db
        .prepare(
          `SELECT a.*,t.id AS timeline_id,t.revision AS timeline_revision FROM studio_assemblies a JOIN studio_edit_content_owners c ON c.owner_id=a.owner_id LEFT JOIN studio_timelines t ON t.assembly_id=a.id WHERE c.content_id=? AND c.scope='film' ORDER BY a.ordinal`,
        )
        .all(contentId)
        .map((a) => {
          const document = a.timeline_id
            ? this.storedSnapshot(String(a.timeline_id), Number(a.timeline_revision))
            : null;
          return {
            assemblyId: String(a.id),
            title: String(a.title),
            ordinal: Number(a.ordinal),
            revision: Number(a.revision),
            archived: a.archived_at !== null,
            timelineId: a.timeline_id === null ? null : String(a.timeline_id),
            timelineRevision: a.timeline_revision === null ? null : Number(a.timeline_revision),
            legacyFlat: !isFilmDocument(document),
            durationFrames: document
              ? String(
                  isFilmDocument(document)
                    ? filmExtent(document, (pin) => this.filmScene(pin, String(a.timeline_id)))
                    : timelineExtent(document),
                )
              : '0',
          };
        }),
      scenes,
    };
  }
  private pinningFilms(sceneAssemblyId: string) {
    return this.db
      .prepare(
        `SELECT DISTINCT a.id,a.title,t.revision FROM studio_film_revision_refs r JOIN studio_timelines t ON t.id=r.timeline_id AND t.revision=r.timeline_revision JOIN studio_assemblies a ON a.id=t.assembly_id WHERE r.scene_assembly_id=? AND a.archived_at IS NULL ORDER BY a.id`,
      )
      .all(sceneAssemblyId)
      .map((f) => ({
        assemblyId: String(f.id),
        title: String(f.title),
        timelineRevision: Number(f.revision),
      }));
  }
  private filmRefStatuses(
    document: FilmDocumentV1,
    timelineId: string,
    resolve: ReturnType<StudioEditorRepository['filmResolver']>,
  ) {
    const ids = JSON.stringify(document.refs.map((ref) => ref.pin.assemblyId));
    const heads = new Map(
      this.db
        .prepare(
          `SELECT a.id,a.owner_id,a.title,a.archived_at,c.scene_order,o.active_assembly_id,a.revision AS assembly_revision,t.revision AS timeline_revision FROM json_each(?) j CROSS JOIN studio_assemblies a ON a.id=j.value JOIN studio_edit_content_owners c ON c.owner_id=a.owner_id JOIN studio_edit_owners o ON o.id=c.owner_id JOIN studio_timelines t ON t.assembly_id=a.id`,
        )
        .all(ids)
        .map((row) => [String(row.id), row]),
    );
    const pinning = new Map<string, ReturnType<StudioEditorRepository['pinningFilms']>>();
    for (const row of this.db
      .prepare(
        `SELECT DISTINCT r.scene_assembly_id,a.id,a.title,t.revision FROM json_each(?) j CROSS JOIN studio_film_revision_refs r ON r.scene_assembly_id=j.value JOIN studio_timelines t ON t.id=r.timeline_id AND t.revision=r.timeline_revision JOIN studio_assemblies a ON a.id=t.assembly_id WHERE a.archived_at IS NULL`,
      )
      .all(ids)) {
      const key = String(row.scene_assembly_id),
        list = pinning.get(key) ?? [];
      list.push({
        assemblyId: String(row.id),
        title: String(row.title),
        timelineRevision: Number(row.revision),
      });
      pinning.set(key, list);
    }
    const unavailableRefs = new Set(
      unavailableTimelineSources(
        this.db,
        document.refs.map((ref) => ({ ...ref.pin, refId: ref.refId })),
      ).map((r) => r.ref_id),
    );
    const refs: FilmView['refs'] = document.refs.map((ref) => {
      const head = heads.get(ref.pin.assemblyId);
      if (!head) throw new EditorError('EDITOR_FILM_INTEGRITY', [ref.refId]);
      let status: FilmView['refs'][number]['status'] =
        head.archived_at !== null
          ? 'scene_archived'
          : head.active_assembly_id !== ref.pin.assemblyId
            ? 'different_scene_build'
            : Number(head.timeline_revision) !== ref.pin.timelineRevision
              ? 'newer_scene_build'
              : 'current';
      const scene = resolve(ref.pin);
      if (
        status !== 'scene_archived' &&
        filmProfileMismatches(document.output, scene.output).length
      )
        status = 'profile_mismatch';
      if (unavailableRefs.has(ref.refId) && status !== 'scene_archived')
        status = 'source_unavailable';
      return {
        refId: ref.refId,
        title: String(head.title),
        sceneOrder: Number(head.scene_order),
        archived: head.archived_at !== null,
        pinningFilms: (pinning.get(ref.pin.assemblyId) ?? []).sort((a, b) =>
          a.assemblyId.localeCompare(b.assemblyId),
        ),
        status,
        head: {
          ...ref.pin,
          assemblyRevision: Number(head.assembly_revision),
          timelineRevision: Number(head.timeline_revision),
        },
      };
    });
    for (const marker of document.markers.filter(
      (m) => !m.archived && m.reservesTime && m.sceneOrder !== undefined,
    )) {
      if (marker.sceneOrder === undefined) continue;
      const head = this.row(
        `SELECT a.id AS assembly_id,a.title,a.revision AS assembly_revision,t.id AS timeline_id,t.revision AS timeline_revision FROM studio_timelines t JOIN studio_assemblies a ON a.id=t.assembly_id JOIN studio_edit_owners o ON o.active_assembly_id=a.id JOIN studio_edit_content_owners c ON c.owner_id=o.id WHERE c.scope='scene' AND c.content_id=(SELECT c.content_id FROM studio_timelines ft JOIN studio_assemblies fa ON fa.id=ft.assembly_id JOIN studio_edit_content_owners c ON c.owner_id=fa.owner_id WHERE ft.id=?) AND c.scene_order=? AND a.archived_at IS NULL`,
        timelineId,
        marker.sceneOrder,
      );
      if (head)
        refs.push({
          refId: marker.id,
          title: String(head.title),
          sceneOrder: marker.sceneOrder,
          archived: false,
          status: 'scene_ready_for_placeholder',
          head: {
            assemblyId: String(head.assembly_id),
            assemblyRevision: Number(head.assembly_revision),
            timelineId: String(head.timeline_id),
            timelineRevision: Number(head.timeline_revision),
          },
        });
    }
    return refs;
  }
  private filmAudioNames(document: FilmDocumentV1) {
    const names = new Map<string, string>();
    if (!document.clips.length) return names;
    for (const row of this.db
      .prepare(
        `SELECT json_extract(c.value,'$.id') AS clip_id,a.original_basename
       FROM json_each(?) c JOIN studio_segment_revisions s ON s.segment_id=json_extract(c.value,'$.segmentId') AND s.revision=json_extract(c.value,'$.segmentRevision')
       JOIN studio_editor_imported_sources i ON i.source_id=s.source_id
       JOIN studio_imported_assets a ON a.id=i.imported_asset_id`,
      )
      .all(JSON.stringify(document.clips)))
      names.set(String(row.clip_id), String(row.original_basename));
    return names;
  }
  private filmView(document: FilmDocumentV1, timelineId: string): FilmView {
    const resolve = this.filmResolver(timelineId, document);
    const refs = this.filmRefStatuses(document, timelineId, resolve);
    const previewSources = new Map<string, { assetId: string | null; startSeconds: number }>();
    const refStatus = new Map(refs.map((r) => [r.refId, r.status]));
    const statusByPin = new Map(
      document.refs.map((ref) => [filmPinKey(ref.pin), refStatus.get(ref.refId)]),
    );
    return {
      document,
      refs,
      spans: filmSpans(document, resolve),
      previewDifferences: filmPreviewDifferences(document, resolve, this.filmAudioNames(document)),
      overlapWarnings: filmClipOverlaps(document, resolve),
      previewItems: filmPreviewItems(document, resolve, (pin, clip) => {
        const key = editorCanonical([
          clip.segmentId,
          clip.segmentRevision,
          clip.sourceInPTS,
          statusByPin.get(filmPinKey(pin)) ?? null,
        ]);
        const cached = previewSources.get(key);
        if (cached) return cached;
        const segment = this.segmentRange(clip.segmentId, clip.segmentRevision, true);
        const source = this.read({ kind: 'source', id: segment.range.sourceId });
        const assetId =
          (source?.data.binding as { asset_id?: string } | undefined)?.asset_id ?? null;
        const unavailable = statusByPin.get(filmPinKey(pin)) === 'source_unavailable';
        const result = {
          assetId: unavailable ? null : assetId,
          startSeconds:
            (Number(clip.sourceInPTS) * segment.range.timebase.num) / segment.range.timebase.den,
        };
        previewSources.set(key, result);
        return result;
      }),
    };
  }
  private subtitleStatus(
    document: FilmDocumentV1,
    target: SubtitleDocumentRef,
  ): FilmView['subtitleStatus'] {
    const doc = document.subtitles;
    if (!doc) return undefined;
    if (subtitleIsCurrent(doc, target)) return { state: 'current' };
    const crossTimeline = doc.ref.filmTimelineId !== target.filmTimelineId;
    if (crossTimeline) {
      const ownerOf = (id: string) =>
        this.require('studio_assemblies', String(this.require('studio_timelines', id).assembly_id))
          .owner_id;
      if (ownerOf(doc.ref.filmTimelineId) !== ownerOf(target.filmTimelineId))
        throw new EditorError('EDITOR_SCOPE_MISMATCH');
    }
    const baseline = this.storedSnapshot(doc.ref.filmTimelineId, doc.ref.filmRevision);
    if (!isFilmDocument(baseline)) throw new EditorError('EDITOR_SUBTITLE_INVALID');
    const timebase = (clip: TimelineDocumentV1['clips'][number]) =>
      this.segmentRange(clip.segmentId, clip.segmentRevision, true).range.timebase;
    return {
      state: 'needs_reconform',
      reconform: reconformSubtitles(
        doc.cues,
        subtitleSourceRanges(
          baseline,
          this.filmResolver(doc.ref.filmTimelineId),
          timebase,
          crossTimeline,
        ),
        subtitleSourceRanges(
          document,
          this.filmResolver(target.filmTimelineId),
          timebase,
          crossTimeline,
        ),
      ),
    };
  }
  private assemblySnapshot(row: Row): EditorAssemblySnapshot {
    return {
      id: String(row.id),
      ownerId: String(row.owner_id),
      title: String(row.title),
      ordinal: Number(row.ordinal),
      revision: Number(row.revision),
      archivedAt: row.archived_at as string | null,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }
  public async readFilmPaged(
    raw: EditorRead,
    hooks: EditorFilmReadHooks,
  ): Promise<EditorFilmReadBundle | null> {
    const input = editorReadSchema.parse(raw);
    if (input.kind !== 'timeline' && input.kind !== 'film') {
      const record = this.read(input);
      return record
        ? { timeline: record, film: null, sceneRecords: [], assemblyRecords: [] }
        : null;
    }
    const root = this.row('SELECT * FROM studio_timelines WHERE id=?', input.id);
    if (!root) return null;
    const revision = input.revision ?? Number(root.revision),
      row = this.row(
        'SELECT * FROM studio_timeline_revisions WHERE timeline_id=? AND revision=?',
        input.id,
        revision,
      );
    if (!row) throw new EditorError('EDITOR_NOT_FOUND');
    const rawDocument: unknown = hooks.phase(
      'film.timeline.parse',
      () => JSON.parse(String(row.document_json)) as unknown,
    );
    if (!isFilmDocument(rawDocument)) {
      const record = this.read(input);
      return record
        ? { timeline: record, film: null, sceneRecords: [], assemblyRecords: [] }
        : null;
    }
    const parsed = hooks.phase('film.timeline.schema', () =>
      filmDocumentV1Schema.safeParse(rawDocument),
    );
    if (!parsed.success) throw new EditorError('EDITOR_FILM_INTEGRITY', [input.id]);
    const document = parsed.data,
      sceneRecords = new Map<string, EditorRecord>(),
      assemblyRecords = new Map<string, EditorRecord>(),
      refs: FilmView['refs'] = [],
      preview = new Map<string, { assetId: string | null; num: number; den: number }>();
    const count = this.row(
      'SELECT COUNT(*) AS n FROM studio_film_revision_refs WHERE timeline_id=? AND timeline_revision=?',
      input.id,
      revision,
    );
    if (Number(count?.n) !== document.refs.length)
      throw new EditorError('EDITOR_FILM_INTEGRITY', [input.id]);
    for (let offset = 0; offset < document.refs.length; offset += FILM_REF_READ_PAGE_SIZE) {
      await hooks.yield(`film.timeline.page.before[${String(offset)}]`);
      hooks.phase(`film.timeline.page[${String(offset)}]`, () => {
        const page = {
          ...document,
          refs: document.refs.slice(offset, offset + FILM_REF_READ_PAGE_SIZE),
          markers: [],
        };
        const stored = this.db
          .prepare(
            'SELECT * FROM studio_film_revision_refs WHERE timeline_id=? AND timeline_revision=? AND ordinal>=? AND ordinal<? ORDER BY ordinal',
          )
          .all(input.id, revision, offset, offset + page.refs.length);
        if (
          stored.length !== page.refs.length ||
          stored.some((r, i) => {
            const ref = filmRequired(page.refs[i]);
            return (
              Number(r.ordinal) !== offset + i ||
              r.ref_id !== ref.refId ||
              String(r.start_frame) !== ref.startFrame ||
              r.scene_assembly_id !== ref.pin.assemblyId ||
              Number(r.scene_assembly_revision) !== ref.pin.assemblyRevision ||
              r.scene_timeline_id !== ref.pin.timelineId ||
              Number(r.scene_timeline_revision) !== ref.pin.timelineRevision
            );
          })
        )
          throw new EditorError('EDITOR_FILM_INTEGRITY', [input.id]);
        const resolve = this.filmResolver(input.id, page, (ref, scene, stored) => {
          const key = filmPinKey(ref.pin);
          if (sceneRecords.has(key)) return;
          sceneRecords.set(key, {
            kind: 'timeline',
            id: ref.pin.timelineId,
            revision: ref.pin.timelineRevision,
            data: {
              document: scene,
              snapshot: {
                assembly_id: ref.pin.assemblyId,
                assembly_revision: ref.pin.assemblyRevision,
                document_digest: stored.document_digest,
              },
              sourcePins: [],
              origins: [],
              sourceAvailability: [],
            },
          });
          assemblyRecords.set(JSON.stringify([ref.pin.assemblyId, ref.pin.assemblyRevision]), {
            kind: 'assembly',
            id: ref.pin.assemblyId,
            revision: ref.pin.assemblyRevision,
            data: { owner_id: stored.owner_id },
          });
        });
        const statuses = hooks.phase(`film.readModel.page[${String(offset)}]`, () =>
          this.filmRefStatuses(page, input.id, resolve),
        );
        refs.push(...statuses);
        const pageJson = JSON.stringify(page.refs),
          byTimeline = new Map(
            page.refs.map((ref) => [
              JSON.stringify([ref.pin.timelineId, ref.pin.timelineRevision]),
              filmRequired(sceneRecords.get(filmPinKey(ref.pin))),
            ]),
          );
        for (const record of byTimeline.values()) {
          record.data.sourcePins = [];
          record.data.origins = [];
        }
        for (const source of this.db
          .prepare(
            `SELECT json_extract(j.value,'$.pin.timelineId') AS target_timeline,json_extract(j.value,'$.pin.timelineRevision') AS target_revision,s.* FROM json_each(?) j CROSS JOIN studio_timeline_revision_sources s ON s.timeline_id=json_extract(j.value,'$.pin.timelineId') AND s.timeline_revision=json_extract(j.value,'$.pin.timelineRevision') GROUP BY s.timeline_id,s.timeline_revision,s.clip_id`,
          )
          .all(pageJson)) {
          (
            filmRequired(
              byTimeline.get(
                JSON.stringify([source.target_timeline, Number(source.target_revision)]),
              ),
            ).data.sourcePins as unknown[]
          ).push(source);
        }
        for (const origin of this.db
          .prepare(
            `SELECT s.* FROM json_each(?) j CROSS JOIN studio_assembly_revision_origins s ON s.timeline_id=json_extract(j.value,'$.pin.timelineId') AND s.timeline_revision=json_extract(j.value,'$.pin.timelineRevision') GROUP BY s.timeline_id,s.timeline_revision,s.composition_group_id`,
          )
          .all(pageJson)) {
          (
            filmRequired(
              byTimeline.get(
                JSON.stringify([origin.timeline_id, Number(origin.timeline_revision)]),
              ),
            ).data.origins as unknown[]
          ).push({ ...origin, mapping: JSON.parse(String(origin.mapping_json)) as unknown });
        }
        for (const ref of page.refs) {
          const record = filmRequired(sceneRecords.get(filmPinKey(ref.pin))),
            scene = record.data.document as TimelineDocumentV1,
            status = statuses.find((r) => r.refId === ref.refId);
          record.data.sourceAvailability = scene.clips.map((clip) => ({
            clipId: clip.id,
            sourceUnavailable: status?.status === 'source_unavailable',
          }));
        }
        for (const source of this.db
          .prepare(
            `SELECT sr.segment_id,sr.revision,sr.timebase_num,sr.timebase_den,COALESCE(g.asset_id,i.imported_asset_id) AS asset_id FROM json_each(?) j CROSS JOIN studio_timeline_revision_sources s ON s.timeline_id=json_extract(j.value,'$.pin.timelineId') AND s.timeline_revision=json_extract(j.value,'$.pin.timelineRevision') JOIN studio_segment_revisions sr ON sr.segment_id=s.segment_id AND sr.revision=s.segment_revision LEFT JOIN studio_editor_generated_sources g ON g.source_id=s.source_id LEFT JOIN studio_editor_imported_sources i ON i.source_id=s.source_id GROUP BY sr.segment_id,sr.revision`,
          )
          .all(pageJson))
          preview.set(JSON.stringify([source.segment_id, Number(source.revision)]), {
            assetId: source.asset_id === null ? null : String(source.asset_id),
            num: Number(source.timebase_num),
            den: Number(source.timebase_den),
          });
      });
    }
    const resolve = (pin: EditorAssemblyPin) => {
      const record = sceneRecords.get(filmPinKey(pin));
      if (!record) throw new EditorError('EDITOR_FILM_INTEGRITY', [pin.timelineId]);
      return record.data.document as TimelineDocumentV1;
    };
    await hooks.yield('film.timeline.validate.before');
    hooks.phase('film.timeline.validate', () => validateFilmDocument(document, resolve));
    const timeline = filmRequired(
      hooks.phase('film.timeline.record', () =>
        this.read({ ...input, kind: 'timeline', compareSceneRef: undefined }, document),
      ),
    );
    await hooks.yield('film.readModel.final.before');
    refs.push(...this.filmRefStatuses({ ...document, refs: [], clips: [] }, input.id, resolve));
    const statusByPin = new Map(
      document.refs.map((ref) => [
        filmPinKey(ref.pin),
        refs.find((status) => status.refId === ref.refId)?.status,
      ]),
    );
    const view: FilmView = hooks.phase('film.readModel.final', () => ({
      document,
      refs,
      spans: filmSpans(document, resolve),
      previewDifferences: filmPreviewDifferences(document, resolve, this.filmAudioNames(document)),
      overlapWarnings: filmClipOverlaps(document, resolve),
      previewItems: filmPreviewItems(document, resolve, (pin, clip) => {
        const source = preview.get(JSON.stringify([clip.segmentId, clip.segmentRevision]));
        return {
          assetId:
            statusByPin.get(filmPinKey(pin)) === 'source_unavailable'
              ? null
              : (source?.assetId ?? null),
          startSeconds: (Number(clip.sourceInPTS) * (source?.num ?? 0)) / (source?.den ?? 1),
        };
      }),
    }));
    if (input.compareSceneRef) {
      const comparison = input.compareSceneRef,
        ref = document.refs.find((ref) => ref.refId === comparison.refId);
      if (!ref) throw new EditorError('EDITOR_NOT_FOUND');
      const nextResolve = (pin: EditorAssemblyPin) =>
        sceneRecords.has(filmPinKey(pin)) ? resolve(pin) : this.filmScene(pin, input.id);
      const result = applyFilmOperations(
        document,
        [
          {
            kind:
              ref.pin.assemblyId === comparison.newPin.assemblyId
                ? 'updateSceneRefPin'
                : 'replaceSceneRef',
            refId: ref.refId,
            oldPin: ref.pin,
            newPin: comparison.newPin,
          },
        ],
        nextResolve,
        (clip) => this.segmentRange(clip.segmentId, clip.segmentRevision, true).range.timebase,
        (id) => id,
      );
      const oldLength = timelineExtent(nextResolve(ref.pin)),
        newLength = timelineExtent(nextResolve(comparison.newPin));
      view.pinUpdatePreview = {
        refId: ref.refId,
        oldPin: ref.pin,
        newPin: comparison.newPin,
        oldDurationFrames: String(oldLength),
        newDurationFrames: String(newLength),
        deltaFrames: String(newLength - oldLength),
        filmClipsMoved: result.filmClipsMoved,
        overlapChanged: result.overlapChanged,
      };
    }
    if (input.kind === 'film') {
      const status = this.subtitleStatus(document, {
        filmTimelineId: input.id,
        filmRevision: revision,
      });
      if (status) view.subtitleStatus = status;
    }
    const film = { ...timeline, kind: 'film' as const, data: { ...timeline.data, ...view } };
    return {
      timeline,
      film,
      sceneRecords: [...sceneRecords.values()],
      assemblyRecords: [...assemblyRecords.values()],
    };
  }
  public read(raw: EditorRead, validatedFilm?: FilmDocumentV1): EditorRecord | null {
    const input = editorReadSchema.parse(raw);
    if (input.compareSceneRef && input.kind !== 'film')
      throw new EditorError('EDITOR_DOCUMENT_INVALID');
    if (input.kind === 'film') {
      const timeline = this.read({
        kind: 'timeline',
        id: input.id,
        ...(input.revision === undefined ? {} : { revision: input.revision }),
      });
      if (!timeline) return null;
      const document = timeline.data.document as EditorDocument;
      if (!isFilmDocument(document)) throw new EditorError('EDITOR_FEATURE_UNSUPPORTED');
      const view = this.filmView(document, input.id);
      const status = this.subtitleStatus(document, {
        filmTimelineId: input.id,
        filmRevision: timeline.revision,
      });
      if (status) view.subtitleStatus = status;
      if (input.compareSceneRef) {
        const ref = document.refs.find((r) => r.refId === input.compareSceneRef?.refId);
        if (!ref) throw new EditorError('EDITOR_NOT_FOUND');
        const newPin = input.compareSceneRef.newPin,
          resolve = this.filmResolver(input.id);
        const result = applyFilmOperations(
          document,
          [
            {
              kind:
                ref.pin.assemblyId === newPin.assemblyId ? 'updateSceneRefPin' : 'replaceSceneRef',
              refId: ref.refId,
              oldPin: ref.pin,
              newPin,
            },
          ],
          resolve,
          (clip) => this.segmentRange(clip.segmentId, clip.segmentRevision, true).range.timebase,
          (id) => id,
        );
        const oldLength = timelineExtent(resolve(ref.pin)),
          newLength = timelineExtent(resolve(newPin));
        view.pinUpdatePreview = {
          refId: ref.refId,
          oldPin: ref.pin,
          newPin,
          oldDurationFrames: String(oldLength),
          newDurationFrames: String(newLength),
          deltaFrames: String(newLength - oldLength),
          filmClipsMoved: result.filmClipsMoved,
          overlapChanged: result.overlapChanged,
        };
      }
      return {
        ...timeline,
        kind: 'film',
        data: { ...timeline.data, ...view },
      };
    }
    if (input.kind === 'proposals') {
      // The id is the open timeline; owner scope is established by its assembly.
      const timeline = this.row(
        'SELECT t.id,a.owner_id FROM studio_timelines t JOIN studio_assemblies a ON a.id=t.assembly_id WHERE t.id=?',
        input.id,
      );
      if (!timeline) return null;
      const proposals = this.db
        .prepare(
          'SELECT p.id AS proposalId,p.digest AS proposalDigest,p.timeline_revision AS targetTimelineRevision,v.state,v.revision AS reviewRevision FROM studio_edit_proposals p JOIN studio_assemblies a ON a.id=p.assembly_id JOIN studio_proposal_reviews v ON v.proposal_id=p.id WHERE p.timeline_id=? AND a.owner_id=? ORDER BY p.rowid DESC LIMIT 100',
        )
        .all(input.id, String(timeline.owner_id));
      return { id: input.id, kind: 'proposals', revision: 1, data: { proposals } };
    }
    const tables = {
      workspace: 'studio_edit_workspaces',
      owner: 'studio_edit_owners',
      source: 'studio_editor_sources',
      segment: 'studio_segments',
      assembly: 'studio_assemblies',
      timeline: 'studio_timelines',
      receipt: 'studio_edit_receipts',
      proposal: 'studio_edit_proposals',
    };
    const root = this.row(
      `SELECT * FROM ${tables[input.kind]} WHERE ${input.kind === 'receipt' ? 'command_id' : 'id'}=?`,
      input.id,
    );
    if (!root) return null;
    const revision = input.revision ?? Number(root.revision ?? 1);
    if (
      input.kind !== 'segment' &&
      input.kind !== 'timeline' &&
      input.kind !== 'assembly' &&
      input.revision !== undefined &&
      input.revision !== Number(root.revision ?? 1)
    )
      throw new EditorError('EDITOR_NOT_FOUND');
    const data: Record<string, unknown> = { ...root };
    if (input.kind === 'proposal') {
      data.document = JSON.parse(String(root.document_json));
      data.review = this.row('SELECT * FROM studio_proposal_reviews WHERE proposal_id=?', input.id);
      data.application =
        this.row('SELECT * FROM studio_proposal_applications WHERE proposal_id=?', input.id) ??
        null;
    }
    if (input.kind === 'assembly' && revision !== Number(root.revision)) {
      const receipt = this.row(
        "SELECT response_json FROM studio_edit_receipts WHERE receipt_kind='root' AND target_kind='assembly' AND target_id=? AND (before_revision=? OR result_revision=?) ORDER BY rowid LIMIT 1",
        input.id,
        revision,
        revision,
      );
      if (!receipt) throw new EditorError('EDITOR_NOT_FOUND');
      const response = JSON.parse(String(receipt.response_json)) as EditorCommandResult;
      const snapshot =
        response.assemblySnapshot?.revision === revision
          ? response.assemblySnapshot
          : response.previousAssemblySnapshot;
      if (snapshot?.revision !== revision) throw new EditorError('EDITOR_NOT_FOUND');
      Object.assign(data, {
        id: snapshot.id,
        owner_id: snapshot.ownerId,
        title: snapshot.title,
        ordinal: snapshot.ordinal,
        revision: snapshot.revision,
        archived_at: snapshot.archivedAt,
        created_at: snapshot.createdAt,
        updated_at: snapshot.updatedAt,
      });
    }
    // Internal locations never cross the repository read port.
    delete data.generated_binding_id;
    delete data.imported_binding_id;
    delete data.project_binding_id;
    delete data.content_binding_id;
    if (input.kind === 'owner')
      data.binding = this.row(
        'SELECT * FROM studio_edit_content_owners WHERE owner_id=?',
        input.id,
      );
    if (input.kind === 'assembly') {
      const receipt = this.row(
        "SELECT response_json FROM studio_edit_receipts WHERE target_kind='assembly' AND target_id=? AND before_revision=0 AND receipt_kind='root'",
        input.id,
      );
      if (receipt) {
        const response = JSON.parse(String(receipt.response_json)) as EditorCommandResult;
        if (response.draft) {
          data.draft = response.draft;
          data.incomplete = response.draft.gaps.length > 0;
          data.gaps = response.draft.gaps;
          data.isDraft =
            this.row(
              'SELECT active_assembly_id FROM studio_edit_owners WHERE id=?',
              String(root.owner_id),
            )?.active_assembly_id !== input.id;
        }
      }
    }
    if (input.kind === 'workspace')
      data.binding = this.row(
        'SELECT project_id FROM studio_edit_project_workspaces WHERE workspace_id=?',
        input.id,
      );
    if (input.kind === 'source') {
      const generated = this.row(
        'SELECT g.asset_id,g.result_id,g.owner_id,a.size_bytes FROM studio_editor_generated_sources g JOIN assets a ON a.id=g.asset_id WHERE g.source_id=?',
        input.id,
      );
      const imported = this.row(
        'SELECT a.id AS asset_id, a.media_kind, a.mime_type, a.size_bytes, a.sha256, a.original_basename, a.provenance_json FROM studio_editor_imported_sources b JOIN studio_imported_assets a ON a.id=b.imported_asset_id WHERE b.source_id=?',
        input.id,
      );
      data.binding = generated ?? imported;
      const probes = this.db
        .prepare(
          'SELECT document_json FROM studio_media_probes WHERE source_id=? ORDER BY probe_profile_digest',
        )
        .all(input.id);
      data.probes = probes.map((p) =>
        editorProbeSchema.parse(JSON.parse(String(p.document_json)) as unknown),
      );
    }
    if (input.kind === 'segment' || input.kind === 'timeline') {
      const isSegment = input.kind === 'segment';
      const row = this.row(
        `SELECT * FROM ${isSegment ? 'studio_segment_revisions' : 'studio_timeline_revisions'} WHERE ${isSegment ? 'segment_id' : 'timeline_id'}=? AND revision=?`,
        input.id,
        revision,
      );
      if (!row) throw new EditorError('EDITOR_NOT_FOUND');
      data.snapshot = row;
      if (!isSegment) {
        const document: unknown = JSON.parse(String(row.document_json));
        data.document = isFilmDocument(document)
          ? (validatedFilm ?? this.storedSnapshot(input.id, revision))
          : document;
      }
      if (!isSegment) {
        const document = data.document as TimelineDocumentV1;
        data.sourcePins = this.db
          .prepare(
            'SELECT clip_id,segment_id,segment_revision,source_id,source_kind,asset_digest FROM studio_timeline_revision_sources WHERE timeline_id=? AND timeline_revision=? ORDER BY clip_id',
          )
          .all(input.id, revision);
        data.origins = this.db
          .prepare(
            'SELECT composition_group_id,child_assembly_id,child_assembly_revision,child_timeline_id,child_timeline_revision,mapping_json FROM studio_assembly_revision_origins WHERE timeline_id=? AND timeline_revision=? ORDER BY composition_group_id',
          )
          .all(input.id, revision)
          .map((r) => ({
            ...r,
            mapping: JSON.parse(String(r.mapping_json)) as Record<string, unknown>,
            mapping_json: undefined,
          }));
        if (input.compareComposition && !isFilmDocument(document)) {
          const comparison = input.compareComposition;
          const group = document.compositionGroups.find(
            (g) => g.id === comparison.compositionGroupId,
          );
          if (!group) throw new EditorError('EDITOR_NOT_FOUND', [comparison.compositionGroupId]);
          const assembly = this.require('studio_assemblies', String(root.assembly_id));
          const old = this.pinnedChild(
            compositionPin(group),
            assembly,
            false,
          ) as TimelineDocumentV1;
          const next = this.pinnedChild(comparison.newChild, assembly, false) as TimelineDocumentV1;
          data.compositionDiff = Object.fromEntries(
            (
              [
                'tracks',
                'clips',
                'linkedGroups',
                'markers',
                'ducking',
                'transitions',
                'compositionGroups',
              ] as const
            ).map((kind) => {
              const a = new Map<string, unknown>(old[kind].map((v) => [v.id, v])),
                b = new Map<string, unknown>(next[kind].map((v) => [v.id, v]));
              return [
                kind,
                {
                  added: [...b.keys()].filter((id) => !a.has(id)).sort(),
                  removed: [...a.keys()].filter((id) => !b.has(id)).sort(),
                  changed: [...a.keys()]
                    .filter(
                      (id) =>
                        b.has(id) && editorCanonical(a.get(id)) !== editorCanonical(b.get(id)),
                    )
                    .sort(),
                },
              ];
            }),
          );
        }
        const ownerId = String(
          this.row('SELECT owner_id FROM studio_assemblies WHERE id=?', String(root.assembly_id))
            ?.owner_id,
        );
        data.sourceAvailability = document.clips.map((clip) => {
          try {
            this.documentPins({ ...document, clips: [clip] }, ownerId);
            return { clipId: clip.id, sourceUnavailable: false, reasonCode: null };
          } catch (error) {
            if (!(error instanceof EditorError)) throw error;
            return { clipId: clip.id, sourceUnavailable: true, reasonCode: error.code };
          }
        });
        data.redoAvailable = !!this.redoNode(input.id, root.history_cursor_id as string | null);
        data.lastReceipt =
          this.row(
            "SELECT command_id,response_json FROM studio_edit_receipts WHERE timeline_id=? OR (receipt_kind='root' AND target_kind='assembly' AND target_id=?) OR (receipt_kind='creation' AND target_kind='timeline' AND target_id=?) ORDER BY rowid DESC LIMIT 1",
            input.id,
            String(root.assembly_id),
            input.id,
          ) ?? null;
      }
    }
    // Tick columns are always decimal strings; bounded counters remain numbers.
    const safe = JSON.parse(
      JSON.stringify(data, (key, v: unknown) =>
        typeof v === 'bigint'
          ? ['in_pts', 'out_pts'].includes(key)
            ? v.toString()
            : Number(v)
          : v,
      ),
    ) as Record<string, unknown>;
    return { id: input.id, kind: input.kind, revision, data: safe };
  }
}
