import type {
  TransitionVerificationLookup,
  TransitionVerificationRecord,
} from '../../contracts/src/studio-render';
import { randomUUID, createHash } from 'node:crypto';
import path from 'node:path';
import { z } from 'zod';
import type { DatabaseSync, SQLInputValue, StatementSync } from 'node:sqlite';
import { isFilmRenderSpec, type RenderSpecV1 } from '../../contracts/src/editor-render';
import { filmPartRefIds } from '../../domain/src/film-render';
import { assertStoredFilmEligibility } from './film-eligibility';
import {
  canonicalEditorJson,
  editorSha256,
  trustedImmutableEditorIdentity,
} from '../../domain/src/editor-canonical';
import {
  StudioRenderError,
  filmAudioReceiptSchema,
  type StudioRenderPersistencePort,
  type RenderJobView,
  type RenderClaim,
  type RenderInput,
  type RenderStoredAsset,
  type RenderExportRecord,
  type RenderExportView,
  type RenderPartAsset,
} from '../../contracts/src/studio-render';

type Row = Record<string, string | number | bigint | null>;
type NameInput = {
  targetKind: 'render';
  contentTitle: string;
  assemblyTitle: string;
  scope: 'shot' | 'scene' | 'film';
  sceneOrder: number | null;
  shotOrdinal: number | null;
  archivedShotId?: string;
  timelineRevision: number;
  mimeType: string;
};
const id = (kind: string) => `${kind}_${randomUUID().replaceAll('-', '')}`;
function required<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new StudioRenderError('render_not_found');
  return value;
}

export class StudioRenderRepository implements StudioRenderPersistencePort {
  private readonly statements = new Map<string, StatementSync>();
  private statement(sql: string) {
    let statement = this.statements.get(sql);
    if (!statement) {
      statement = this.db.prepare(sql);
      if (this.statements.size < 128) this.statements.set(sql, statement);
    }
    return statement;
  }
  constructor(
    private readonly db: DatabaseSync,
    private readonly tx: <T>(fn: () => T) => T,
    private readonly now: () => string,
    private readonly name: (input: NameInput) => string,
    private readonly destination: (
      projectId: string,
    ) => { mediaOutputFolder: string | null; destinationRevision: number } | null,
  ) {}
  private row(sql: string, ...args: SQLInputValue[]) {
    return this.statement(sql).get(...args) as Row | undefined;
  }
  public getTransitionVerification(lookup: TransitionVerificationLookup) {
    const row = this.row(
      `SELECT id,result_json FROM studio_transition_verifications WHERE preset_id=? AND preset_version=? AND parameters_json=? AND fixture_suite=? AND compiler_digest=? AND configuration_digest=? AND toolchain_digest=? ORDER BY created_at DESC LIMIT 1`,
      lookup.presetId,
      lookup.presetVersion,
      lookup.parametersJson,
      lookup.fixtureSuite,
      lookup.compilerDigest,
      lookup.configurationDigest,
      lookup.toolchainDigest,
    );
    if (!row) return null;
    const result = JSON.parse(String(row.result_json)) as { verified?: unknown };
    return {
      id: String(row.id),
      verified: result.verified === true,
      resultJson: String(row.result_json),
    };
  }
  public recordTransitionVerification(record: TransitionVerificationRecord) {
    this.tx(() =>
      this.run(
        `INSERT OR IGNORE INTO studio_transition_verifications (id,preset_id,preset_version,parameters_json,fixture_suite,compiler_digest,configuration_digest,toolchain_digest,result_json,preview_asset_id,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
        record.id,
        record.presetId,
        record.presetVersion,
        record.parametersJson,
        record.fixtureSuite,
        record.compilerDigest,
        record.configurationDigest,
        record.toolchainDigest,
        record.resultJson,
        record.previewAssetId,
        record.createdAt,
      ),
    );
  }
  public assertFilmRenderEligible(digest: string) {
    assertStoredFilmEligibility(this.db, digest);
  }
  public assertFilmPartsCompleted(digest: string) {
    if (
      this.row(
        `SELECT p.ordinal FROM studio_film_render_spec_parts p WHERE p.film_spec_digest=? AND NOT EXISTS (
        SELECT 1 FROM studio_render_jobs j JOIN studio_derived_assets d ON d.render_job_id=j.id
        WHERE j.spec_digest=p.part_spec_digest AND j.state='completed'
        AND d.spec_digest=p.part_spec_digest AND d.output_role=p.part_role) LIMIT 1`,
        digest,
      )
    )
      throw new StudioRenderError('render_part_failed');
  }
  private rows(sql: string, ...args: SQLInputValue[]) {
    return this.statement(sql).all(...args) as Row[];
  }
  private run(sql: string, ...args: SQLInputValue[]) {
    return this.statement(sql).run(...args);
  }
  private event(jobId: string, attemptId: string | null, kind: string, payload: unknown = {}) {
    this.run(
      'INSERT INTO studio_render_events VALUES (?,?,?,?,?,?)',
      id('revent'),
      jobId,
      attemptId,
      kind,
      JSON.stringify(payload),
      this.now(),
    );
  }
  private insertRenderSpec(
    spec: RenderSpecV1,
    canonical: string,
    digest: string,
    precanonical = false,
    identity?: object,
  ) {
    if (
      !trustedImmutableEditorIdentity(identity, canonical, digest, spec) &&
      (precanonical
        ? createHash('sha256').update(canonical).digest('hex') !== digest
        : editorSha256(spec) !== digest || canonicalEditorJson(spec) !== canonical)
    )
      throw new StudioRenderError('render_spec_invalid');
    const old = this.row('SELECT spec_json FROM studio_render_specs WHERE spec_digest=?', digest);
    if (old) {
      if (old.spec_json !== canonical) throw new StudioRenderError('render_spec_invalid');
      return;
    }
    this.run(
      'INSERT INTO studio_render_specs VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
      digest,
      spec.projectId,
      spec.workspaceId,
      spec.ownerId,
      spec.contentId,
      spec.assemblyId,
      spec.assemblyRevision,
      spec.timelineId,
      spec.timelineRevision,
      spec.outputRole,
      canonical,
      this.now(),
    );
    for (const p of spec.sources)
      this.run(
        'INSERT INTO studio_render_spec_sources VALUES (?,?,?,?,?,?,?,?,?,?)',
        digest,
        p.clipId,
        spec.timelineId,
        spec.timelineRevision,
        p.segmentId,
        p.segmentRevision,
        p.sourceId,
        p.sourceKind,
        p.sha256,
        JSON.stringify(p),
      );
  }
  public prepareRender(
    spec: RenderSpecV1,
    canonical: string,
    digest: string,
    partSpecs: RenderSpecV1[] = [],
    partBytes?: readonly { digest: string; canonical: string; identity?: object }[],
    filmIdentity?: object,
  ) {
    const bytes = partBytes ? new Map(partBytes.map((p) => [p.digest, p.canonical])) : undefined;
    const identities = new Map(partBytes?.map((p) => [p.digest, p.identity]));
    const supplied = bytes
      ? new Map(
          [...bytes].map(([digest, json], index) => [
            digest,
            trustedImmutableEditorIdentity(identities.get(digest), json, digest, partSpecs[index])
              ? required(partSpecs[index])
              : (JSON.parse(json) as RenderSpecV1),
          ]),
        )
      : new Map(partSpecs.map((part) => [editorSha256(part), part]));
    this.tx(() => {
      if (!isFilmRenderSpec(spec)) {
        if (partSpecs.length) throw new StudioRenderError('render_spec_invalid');
        this.insertRenderSpec(spec, canonical, digest);
        return;
      }
      const existing = this.row(
        'SELECT spec_json FROM studio_render_specs WHERE spec_digest=?',
        digest,
      );
      if (existing) {
        if (
          existing.spec_json !== canonical ||
          (!trustedImmutableEditorIdentity(filmIdentity, canonical, digest, spec) &&
            editorSha256(spec) !== digest)
        )
          throw new StudioRenderError('render_spec_invalid');
        this.getRenderSpec(digest);
        return;
      }
      if (supplied.size !== partSpecs.length || supplied.size !== spec.parts.length)
        throw new StudioRenderError('render_spec_invalid');
      for (const part of spec.parts) {
        const value = supplied.get(part.digest);
        if (
          !value ||
          isFilmRenderSpec(value) ||
          value.ownerScope !== 'scene' ||
          value.outputRole !== part.role ||
          value.workspaceId !== spec.workspaceId ||
          value.contentId !== spec.contentId ||
          value.projectId !== spec.projectId
        )
          throw new StudioRenderError('render_spec_invalid');
        this.insertRenderSpec(
          value,
          bytes?.get(part.digest) ?? canonicalEditorJson(value),
          part.digest,
          !!bytes,
          identities.get(part.digest),
        );
      }
      this.insertRenderSpec(spec, canonical, digest, !!bytes, filmIdentity);
      const refIds = filmPartRefIds(spec);
      for (const [ordinal, part] of spec.parts.entries())
        this.run(
          'INSERT INTO studio_film_render_spec_parts VALUES (?,?,?,?,?)',
          digest,
          ordinal,
          required(refIds[ordinal]),
          part.role,
          part.digest,
        );
    });
  }
  public getRenderSpec(digest: string): RenderSpecV1 | null {
    const row = this.row('SELECT spec_json FROM studio_render_specs WHERE spec_digest=?', digest);
    if (!row) return null;
    const spec = JSON.parse(String(row.spec_json)) as RenderSpecV1;
    if (isFilmRenderSpec(spec)) {
      if (createHash('sha256').update(String(row.spec_json)).digest('hex') !== digest)
        throw new StudioRenderError('render_spec_invalid');
      const rows = this.rows(
        'SELECT ordinal,ref_id,part_role,part_spec_digest FROM studio_film_render_spec_parts WHERE film_spec_digest=? ORDER BY ordinal',
        digest,
      );
      const refIds = filmPartRefIds(spec);
      if (
        rows.length !== spec.parts.length ||
        rows.some(
          (r, i) =>
            r.ordinal !== i ||
            r.ref_id !== refIds[i] ||
            r.part_role !== spec.parts[i]?.role ||
            r.part_spec_digest !== spec.parts[i]?.digest,
        )
      )
        throw new StudioRenderError('render_spec_invalid');
      const parts = this.rows(
        `SELECT s.spec_digest,s.spec_json,s.output_role,s.workspace_id,s.content_id,s.project_id,s.assembly_id,s.assembly_revision,s.timeline_id,s.timeline_revision,r.scene_assembly_id,r.scene_assembly_revision,r.scene_timeline_id,r.scene_timeline_revision
        FROM studio_film_render_spec_parts p JOIN studio_render_specs s ON s.spec_digest=p.part_spec_digest JOIN studio_film_revision_refs r ON r.timeline_id=? AND r.timeline_revision=? AND r.ref_id=p.ref_id WHERE p.film_spec_digest=? ORDER BY p.ordinal`,
        spec.timelineId,
        spec.timelineRevision,
        digest,
      );
      if (
        parts.length !== spec.parts.length ||
        parts.some(
          (part, index) =>
            createHash('sha256').update(String(part.spec_json)).digest('hex') !==
              part.spec_digest ||
            part.output_role !== required(spec.parts[index]).role ||
            part.workspace_id !== spec.workspaceId ||
            part.content_id !== spec.contentId ||
            part.project_id !== spec.projectId ||
            part.assembly_id !== part.scene_assembly_id ||
            part.assembly_revision !== part.scene_assembly_revision ||
            part.timeline_id !== part.scene_timeline_id ||
            part.timeline_revision !== part.scene_timeline_revision,
        )
      )
        throw new StudioRenderError('render_spec_invalid');
    } else if ('specKind' in spec) throw new StudioRenderError('render_spec_invalid');
    return spec;
  }
  public findRenderJob(digest: string, purpose: 'final' | 'part' | 'preview' = 'final') {
    const row = this.row(
      'SELECT id FROM studio_render_jobs WHERE spec_digest=? AND purpose=? AND project_id=(SELECT project_id FROM studio_render_specs WHERE spec_digest=?)',
      digest,
      purpose,
      digest,
    );
    return row ? this.getRenderJob(String(row.id)) : null;
  }
  public renderPartAsset(
    digest: string,
    role: RenderPartAsset['outputRole'],
  ): RenderPartAsset | null {
    const row = this.row(
      `SELECT d.* FROM studio_render_specs s JOIN studio_render_jobs j ON j.project_id=s.project_id AND j.spec_digest=s.spec_digest
      JOIN studio_derived_assets d ON d.render_job_id=j.id AND d.spec_digest=s.spec_digest AND d.output_role=s.output_role
      WHERE s.spec_digest=? AND s.output_role=? AND j.state='completed' ORDER BY d.rowid LIMIT 1`,
      digest,
      role,
    );
    return row
      ? {
          assetId: String(row.id),
          sha256: String(row.sha256),
          sizeBytes: Number(row.size_bytes),
          mimeType: String(row.mime_type),
          internalRelativePath: String(row.internal_relative_path),
          specDigest: digest,
          outputRole: role,
          renderJobId: String(row.render_job_id),
        }
      : null;
  }
  private insertRenderJob(
    digest: string,
    guard: () => void,
    purpose: 'final' | 'part' | 'preview',
  ) {
    if (
      purpose === 'part' &&
      this.row(
        'SELECT id FROM studio_render_jobs WHERE project_id=(SELECT project_id FROM studio_render_specs WHERE spec_digest=?) AND spec_digest=? AND purpose=?',
        digest,
        digest,
        purpose,
      )
    )
      return undefined;
    const old = purpose === 'part' ? null : this.findRenderJob(digest, purpose);
    if (old) return old;
    const spec = required(this.getRenderSpec(digest));
    guard();
    const facts = required(
      this.row(
        `SELECT c.title AS content_title,a.title AS assembly_title,b.scope,b.scene_order,b.stored_shot_id,s.shot_order
        FROM studio_assemblies a JOIN studio_edit_content_owners b ON b.owner_id=a.owner_id JOIN studio_workspace_content_items c ON c.id=b.content_id
        LEFT JOIN studio_shots s ON s.shot_id=b.stored_shot_id WHERE a.id=?`,
        spec.assemblyId,
      ),
    );
    const legacyName = this.name({
      targetKind: 'render',
      contentTitle: String(facts.content_title),
      assemblyTitle: String(facts.assembly_title),
      scope: spec.ownerScope,
      sceneOrder: facts.scene_order === null ? null : Number(facts.scene_order),
      shotOrdinal: facts.shot_order === null ? null : Number(facts.shot_order),
      ...(facts.stored_shot_id !== null && facts.shot_order === null
        ? { archivedShotId: String(facts.stored_shot_id) }
        : {}),
      timelineRevision: spec.timelineRevision,
      mimeType:
        spec.outputRole === 'audio_bed' || spec.outputRole === 'dialogue_key'
          ? 'audio/wav'
          : 'video/mp4',
    });
    const lastSeparator = Math.max(legacyName.lastIndexOf('\\'), legacyName.lastIndexOf('/'));
    const name = isFilmRenderSpec(spec)
      ? legacyName.slice(0, lastSeparator + 1) +
        legacyName.slice(lastSeparator + 1).replace(/^Phim\s+- /u, 'Phim - ')
      : legacyName;
    const jobId = id('render'),
      now = this.now();
    const ordinal =
      Number(
        this.row(
          'SELECT COUNT(*) AS n FROM studio_render_jobs WHERE owner_id=? AND purpose=?',
          spec.ownerId,
          purpose,
        )?.n ?? 0,
      ) + 1;
    this.run(
      "INSERT INTO studio_render_jobs(id,project_id,spec_digest,owner_id,purpose,export_name,state,revision,created_at,updated_at) VALUES (?,?,?,?,?,?,'queued',1,?,?)",
      jobId,
      spec.projectId,
      digest,
      spec.ownerId,
      purpose,
      name,
      now,
      now,
    );
    this.event(jobId, null, 'queued', { ordinal });
    return purpose === 'part' ? undefined : required(this.getRenderJob(jobId));
  }
  public submitRender(digest: string, guard: () => void): RenderJobView {
    return this.tx(() => {
      const old = this.findRenderJob(digest);
      if (old) return old;
      const spec = required(this.getRenderSpec(digest));
      if (isFilmRenderSpec(spec)) {
        guard();
        for (const dependency of this.rows(
          `SELECT DISTINCT j.id FROM studio_film_render_spec_parts p JOIN studio_render_jobs j ON j.spec_digest=p.part_spec_digest AND j.purpose='part'
           WHERE p.film_spec_digest=? AND j.state IN ('failed','cancelled')
           AND NOT EXISTS(SELECT 1 FROM studio_derived_assets d WHERE d.render_job_id=j.id)
           AND NOT EXISTS(SELECT 1 FROM studio_render_jobs done JOIN studio_derived_assets d ON d.render_job_id=done.id
             WHERE done.project_id=j.project_id AND done.spec_digest=j.spec_digest AND done.state='completed'
             AND d.spec_digest=p.part_spec_digest AND d.output_role=p.part_role)`,
          digest,
        )) {
          this.run(
            "UPDATE studio_render_jobs SET state='queued',cancel_requested=0,interruption_count=0,progress_frame=0,safe_error_code=NULL,revision=revision+1,updated_at=MAX(updated_at,?) WHERE id=? AND purpose='part' AND state IN ('failed','cancelled')",
            this.now(),
            String(dependency.id),
          );
          this.event(String(dependency.id), null, 'retry');
        }
        const jobs = JSON.stringify(
            spec.parts.map((part) => ({
              digest: part.digest,
              id: id('render'),
              eventId: id('revent'),
              role: part.role,
            })),
          ),
          now = this.now();
        const counts = JSON.stringify(
          this.rows(
            `SELECT owner_id,COUNT(*) AS n FROM studio_render_jobs WHERE purpose='part' GROUP BY owner_id`,
          ),
        );
        this.run(
          `INSERT INTO studio_render_jobs(id,project_id,spec_digest,owner_id,purpose,export_name,state,revision,created_at,updated_at)
          SELECT json_extract(p.value,'$.id'),s.project_id,s.spec_digest,s.owner_id,'part','parts/'||s.spec_digest||CASE WHEN s.output_role='video_only' THEN '.mp4' ELSE '.wav' END,'queued',1,?,?
          FROM json_each(?) p CROSS JOIN studio_render_specs s ON s.spec_digest=json_extract(p.value,'$.digest')
          WHERE NOT EXISTS(SELECT 1 FROM studio_render_jobs j WHERE j.project_id=s.project_id AND j.spec_digest=s.spec_digest AND j.purpose='part')
          AND NOT EXISTS(SELECT 1 FROM studio_render_jobs j JOIN studio_derived_assets d ON d.render_job_id=j.id AND d.spec_digest=s.spec_digest AND d.output_role=s.output_role WHERE j.project_id=s.project_id AND j.spec_digest=s.spec_digest AND j.state='completed')`,
          now,
          now,
          jobs,
        );
        this.run(
          `INSERT INTO studio_render_events SELECT json_extract(p.value,'$.eventId'),j.id,NULL,'queued',json_object('ordinal',ROW_NUMBER() OVER(PARTITION BY j.owner_id ORDER BY j.rowid)+COALESCE((SELECT json_extract(value,'$.n') FROM json_each(?) c WHERE json_extract(c.value,'$.owner_id')=j.owner_id),0)),? FROM json_each(?) p CROSS JOIN studio_render_jobs j ON j.id=json_extract(p.value,'$.id')`,
          counts,
          now,
          jobs,
        );
      }
      return required(this.insertRenderJob(digest, guard, 'final'));
    });
  }
  public getRenderJob(jobId: string): RenderJobView | null {
    const j = this.row('SELECT * FROM studio_render_jobs WHERE id=?', jobId);
    if (!j) return null;
    const spec = required(this.getRenderSpec(String(j.spec_digest)));
    const asset = this.row('SELECT id FROM studio_derived_assets WHERE render_job_id=?', jobId);
    const ordinal = this.row(
      "SELECT json_extract(payload_json,'$.ordinal') AS n FROM studio_render_events WHERE render_job_id=? AND kind='queued' ORDER BY rowid LIMIT 1",
      jobId,
    );
    const partRows = isFilmRenderSpec(spec)
      ? this.rows(
          `SELECT p.ordinal,json_extract(s.spec_json,'$.output.frameCount') AS frames,
      MAX(CASE WHEN j.state='completed' AND d.id IS NOT NULL THEN 1 ELSE 0 END) AS complete
      FROM studio_film_render_spec_parts p JOIN studio_render_specs s ON s.spec_digest=p.part_spec_digest
      LEFT JOIN studio_render_jobs j ON j.project_id=s.project_id AND j.spec_digest=s.spec_digest
      LEFT JOIN studio_derived_assets d ON d.render_job_id=j.id AND d.spec_digest=p.part_spec_digest AND d.output_role=p.part_role
      WHERE p.film_spec_digest=? GROUP BY p.ordinal ORDER BY p.ordinal`,
          String(j.spec_digest),
        )
      : null;
    const partProgress = partRows
      ? {
          completedFrames: partRows.reduce(
            (n, p) => n + (p.complete === 1 ? Number(p.frames) : 0),
            0,
          ),
          totalFrames: partRows.reduce((n, p) => n + Number(p.frames), 0),
          completedParts: partRows.filter((p) => p.complete === 1).length,
          totalParts: partRows.length,
        }
      : null;
    const manifest =
      isFilmRenderSpec(spec) &&
      (j.state === 'completed' ||
        (j.state === 'failed' && j.safe_error_code === 'render_true_peak_exceeded'))
        ? this.row(
            'SELECT promotion_manifest_json AS manifest FROM studio_render_attempts WHERE render_job_id=? AND promotion_manifest_json IS NOT NULL ORDER BY ordinal DESC LIMIT 1',
            jobId,
          )
        : null;
    const audioReceipt = manifest
      ? filmAudioReceiptSchema.safeParse(
          (JSON.parse(String(manifest.manifest)) as { audioReceipt?: unknown }).audioReceipt,
        )
      : null;
    return {
      id: jobId,
      ...(audioReceipt?.success ? { audioReceipt: audioReceipt.data } : {}),
      projectId: String(j.project_id),
      ownerId: String(j.owner_id),
      specDigest: String(j.spec_digest),
      ordinal: Number(ordinal?.n ?? 1),
      state: j.state as RenderJobView['state'],
      revision: Number(j.revision),
      cancelRequested: j.cancel_requested === 1,
      progressFrame: Number(j.progress_frame) + (partProgress?.completedFrames ?? 0),
      frameCount: partProgress
        ? String(BigInt(spec.output.frameCount) + BigInt(partProgress.totalFrames))
        : spec.output.frameCount,
      timelineRevision: spec.timelineRevision,
      ...(isFilmRenderSpec(spec)
        ? { assemblyId: spec.assemblyId, timelineId: spec.timelineId }
        : {}),
      outputRole: spec.outputRole,
      exportName: String(j.export_name),
      safeErrorCode: j.safe_error_code === null ? null : String(j.safe_error_code),
      assetId: asset ? String(asset.id) : null,
      exports: asset
        ? this.rows(
            'SELECT id,state,safe_error_code,revision,relative_path FROM studio_render_exports WHERE asset_id=? ORDER BY destination_revision DESC',
            String(asset.id),
          ).map((e) =>
            this.exportView(e, isFilmRenderSpec(spec) && Boolean(spec.subtitles?.cues.length)),
          )
        : [],
      createdAt: String(j.created_at),
      updatedAt: String(j.updated_at),
      ...(j.purpose === 'part' || j.purpose === 'preview' ? { purpose: j.purpose } : {}),
      ...(partProgress ? { partProgress } : {}),
    };
  }
  public listRenderJobs(ownerId: string) {
    return this.rows(
      "SELECT id FROM studio_render_jobs WHERE owner_id=? AND purpose='final' ORDER BY rowid DESC",
      ownerId,
    ).map((j) => required(this.getRenderJob(String(j.id))));
  }
  public cancelRender(jobId: string, revision: number) {
    return this.tx(() => {
      const j = required(this.getRenderJob(jobId));
      if (j.revision !== revision) throw new StudioRenderError('render_revision_conflict');
      if (['completed', 'failed', 'cancelled'].includes(j.state)) return j;
      this.run(
        "UPDATE studio_render_jobs SET cancel_requested=1,state=CASE WHEN state='queued' THEN 'cancelled' ELSE state END,revision=revision+1,updated_at=MAX(updated_at,?) WHERE id=?",
        this.now(),
        jobId,
      );
      this.event(jobId, null, j.state === 'queued' ? 'cancelled' : 'cancel_requested');
      const spec = required(this.getRenderSpec(j.specDigest));
      if (isFilmRenderSpec(spec))
        for (const part of spec.parts) {
          const needed = this.row(
            `SELECT f.id FROM studio_film_render_spec_parts p JOIN studio_render_jobs f ON f.spec_digest=p.film_spec_digest
          WHERE p.part_spec_digest=? AND f.id<>? AND f.cancel_requested=0 AND f.state IN ('queued','rendering','validating') LIMIT 1`,
            part.digest,
            jobId,
          );
          if (needed) continue;
          const dependency = this.findRenderJob(part.digest, 'part');
          if (dependency && !['completed', 'failed', 'cancelled'].includes(dependency.state)) {
            this.run(
              "UPDATE studio_render_jobs SET cancel_requested=1,state=CASE WHEN state='queued' THEN 'cancelled' ELSE state END,revision=revision+1,updated_at=MAX(updated_at,?) WHERE id=?",
              this.now(),
              dependency.id,
            );
            this.event(
              dependency.id,
              null,
              dependency.state === 'queued' ? 'cancelled' : 'cancel_requested',
            );
          }
        }
      return required(this.getRenderJob(jobId));
    });
  }
  public retryRender(jobId: string, revision: number) {
    return this.tx(() => {
      const j = required(this.getRenderJob(jobId));
      if (j.revision !== revision) throw new StudioRenderError('render_revision_conflict');
      if (!['failed', 'cancelled'].includes(j.state))
        throw new StudioRenderError('render_retry_not_allowed');
      this.run(
        "UPDATE studio_render_jobs SET state='queued',cancel_requested=0,interruption_count=0,progress_frame=0,safe_error_code=NULL,revision=revision+1,updated_at=MAX(updated_at,?) WHERE id=?",
        this.now(),
        jobId,
      );
      this.event(jobId, null, 'retry');
      const spec = required(this.getRenderSpec(j.specDigest));
      if (isFilmRenderSpec(spec))
        for (const part of spec.parts) {
          if (this.renderPartAsset(part.digest, part.role)) continue;
          const dependency = this.findRenderJob(part.digest, 'part');
          if (dependency && ['failed', 'cancelled'].includes(dependency.state)) {
            this.run(
              "UPDATE studio_render_jobs SET state='queued',cancel_requested=0,interruption_count=0,progress_frame=0,safe_error_code=NULL,revision=revision+1,updated_at=MAX(updated_at,?) WHERE id=?",
              this.now(),
              dependency.id,
            );
            this.event(dependency.id, null, 'retry');
          }
        }
      return required(this.getRenderJob(jobId));
    });
  }
  public renderInput(sourceId: string): RenderInput | null {
    const row = this.row(
      `SELECT a.id AS asset_id,a.sha256,a.size_bytes,a.mime_type,a.internal_relative_path FROM studio_editor_generated_sources s JOIN assets a ON a.id=s.asset_id WHERE s.source_id=?
      UNION ALL SELECT a.id,a.sha256,a.size_bytes,a.mime_type,a.internal_relative_path FROM studio_editor_imported_sources s JOIN studio_imported_assets a ON a.id=s.imported_asset_id WHERE s.source_id=?`,
      sourceId,
      sourceId,
    );
    return row
      ? {
          assetId: String(row.asset_id),
          sha256: String(row.sha256),
          sizeBytes: Number(row.size_bytes),
          mimeType: String(row.mime_type),
          internalRelativePath: String(row.internal_relative_path),
        }
      : null;
  }
  public claimRender(owner: string, leaseMs: number): RenderClaim | null {
    return this.tx(() => {
      if (
        this.row(
          "SELECT id FROM studio_render_jobs WHERE state IN ('rendering','validating') LIMIT 1",
        )
      )
        return null;
      const job = this.row(
        `SELECT j.* FROM studio_render_jobs j WHERE j.state='queued' AND j.cancel_requested=0 AND NOT EXISTS (
          SELECT 1 FROM studio_film_render_spec_parts p JOIN studio_render_specs s ON s.spec_digest=p.part_spec_digest
          WHERE p.film_spec_digest=j.spec_digest AND NOT EXISTS (
            SELECT 1 FROM studio_render_jobs pj JOIN studio_derived_assets d ON d.render_job_id=pj.id AND d.spec_digest=p.part_spec_digest AND d.output_role=p.part_role
            WHERE pj.project_id=s.project_id AND pj.spec_digest=p.part_spec_digest AND pj.state='completed'
          )) ORDER BY j.rowid LIMIT 1`,
      );
      if (!job) return null;
      const jobId = String(job.id),
        now = this.now(),
        expires = new Date(Date.parse(now) + leaseMs).toISOString();
      const old = this.row('SELECT epoch FROM studio_render_leases WHERE render_job_id=?', jobId),
        epoch = Number(old?.epoch ?? 0) + 1;
      this.run(
        'INSERT INTO studio_render_leases VALUES (?,?,?,?,?) ON CONFLICT(render_job_id) DO UPDATE SET owner=excluded.owner,epoch=excluded.epoch,heartbeat_at=excluded.heartbeat_at,expires_at=excluded.expires_at',
        jobId,
        owner,
        epoch,
        now,
        expires,
      );
      const ordinal =
          Number(
            this.row(
              'SELECT MAX(ordinal) AS n FROM studio_render_attempts WHERE render_job_id=?',
              jobId,
            )?.n ?? 0,
          ) + 1,
        attemptId = id('rattempt');
      this.run(
        "INSERT INTO studio_render_attempts(id,render_job_id,ordinal,lease_epoch,state,revision,created_at,updated_at) VALUES (?,?,?,?,'rendering',1,?,?)",
        attemptId,
        jobId,
        ordinal,
        epoch,
        now,
        now,
      );
      this.run(
        "UPDATE studio_render_jobs SET state='rendering',progress_frame=0,safe_error_code=NULL,revision=revision+1,updated_at=MAX(updated_at,?) WHERE id=?",
        now,
        jobId,
      );
      this.event(jobId, attemptId, 'rendering');
      return { jobId, attemptId, owner, epoch };
    });
  }
  private fence(c: RenderClaim) {
    const row = this.row(
      `SELECT j.cancel_requested FROM studio_render_leases l JOIN studio_render_jobs j ON j.id=l.render_job_id JOIN studio_render_attempts a ON a.id=? AND a.render_job_id=j.id
      WHERE l.render_job_id=? AND l.owner=? AND l.epoch=? AND l.expires_at>? AND a.lease_epoch=l.epoch AND a.state IN ('rendering','validating') AND j.state IN ('rendering','validating')`,
      c.attemptId,
      c.jobId,
      c.owner,
      c.epoch,
      this.now(),
    );
    if (!row) throw new StudioRenderError('render_lease_lost');
    return row;
  }
  public heartbeatRender(c: RenderClaim, leaseMs: number, frame?: number) {
    return this.tx(() => {
      this.fence(c);
      const now = this.now(),
        expires = new Date(Date.parse(now) + leaseMs).toISOString();
      this.run(
        'UPDATE studio_render_leases SET heartbeat_at=MAX(heartbeat_at,?),expires_at=MAX(expires_at,?) WHERE render_job_id=?',
        now,
        expires,
        c.jobId,
      );
      if (frame !== undefined) {
        if (!Number.isSafeInteger(frame) || frame < 0)
          throw new StudioRenderError('render_progress_invalid');
        this.run(
          'UPDATE studio_render_jobs SET progress_frame=MAX(progress_frame,?),revision=revision+1,updated_at=MAX(updated_at,?) WHERE id=?',
          frame,
          now,
          c.jobId,
        );
      }
      return !this.fence(c).cancel_requested;
    });
  }
  public renderCancelled(c: RenderClaim) {
    return Boolean(this.fence(c).cancel_requested);
  }
  public renderValidating(c: RenderClaim) {
    this.tx(() => {
      if (this.fence(c).cancel_requested) throw new StudioRenderError('render_cancelled');
      this.run(
        "UPDATE studio_render_jobs SET state='validating',revision=revision+1,updated_at=MAX(updated_at,?) WHERE id=?",
        this.now(),
        c.jobId,
      );
      this.run(
        "UPDATE studio_render_attempts SET state='validating',revision=revision+1,updated_at=MAX(updated_at,?) WHERE id=?",
        this.now(),
        c.attemptId,
      );
      this.event(c.jobId, c.attemptId, 'validating');
    });
  }
  public renderManifest(c: RenderClaim, manifest: unknown) {
    this.tx(() => {
      if (this.fence(c).cancel_requested) throw new StudioRenderError('render_cancelled');
      this.run(
        'UPDATE studio_render_attempts SET promotion_manifest_json=?,revision=revision+1,updated_at=MAX(updated_at,?) WHERE id=?',
        JSON.stringify(manifest),
        this.now(),
        c.attemptId,
      );
    });
  }
  public renderRecoveryManifest(c: RenderClaim) {
    this.fence(c);
    const prior = this.row(
      "SELECT a.id,a.promotion_manifest_json,j.spec_digest FROM studio_render_attempts a JOIN studio_render_jobs j ON j.id=a.render_job_id WHERE a.render_job_id=? AND a.state='interrupted' AND a.promotion_manifest_json IS NOT NULL ORDER BY a.ordinal DESC LIMIT 1",
      c.jobId,
    );
    if (!prior) return null;
    const parsed = z
      .object({
        schemaVersion: z.literal(1),
        specDigest: z.string().regex(/^[a-f0-9]{64}$/u),
        attemptId: z.string().regex(/^rattempt_[a-f0-9]{32}$/u),
        outputRole: z.enum(['muxed', 'video_only', 'audio_bed', 'dialogue_key']),
        file: z.enum(['output.mp4', 'output.wav']),
        sha256: z.string().regex(/^[a-f0-9]{64}$/u),
        sizeBytes: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
        audioReceipt: filmAudioReceiptSchema.optional(),
      })
      .strict()
      .safeParse(JSON.parse(String(prior.promotion_manifest_json)));
    if (
      !parsed.success ||
      parsed.data.attemptId !== prior.id ||
      parsed.data.specDigest !== prior.spec_digest
    )
      return null;
    return parsed.data;
  }
  public promoteRender(
    c: RenderClaim,
    asset: RenderStoredAsset,
    guard: () => void,
    partAssets: RenderPartAsset[] = [],
    specDigest?: string,
  ) {
    this.tx(() => {
      if (this.fence(c).cancel_requested) throw new StudioRenderError('render_cancelled');
      const row = required(this.row('SELECT * FROM studio_render_jobs WHERE id=?', c.jobId));
      const job = {
        state: String(row.state),
        specDigest: String(row.spec_digest),
        purpose: String(row.purpose),
        exportName: String(row.export_name),
      };
      if (specDigest !== undefined && specDigest !== job.specDigest)
        throw new StudioRenderError('render_spec_invalid');
      const spec = required(this.getRenderSpec(job.specDigest));
      if (job.state !== 'validating') throw new StudioRenderError('render_state_invalid');
      guard();
      if (isFilmRenderSpec(spec)) {
        if (partAssets.length !== spec.parts.length)
          throw new StudioRenderError('render_part_failed');
        const invalid = this.row(
          `SELECT e.key FROM json_each(?) e CROSS JOIN studio_film_render_spec_parts p ON p.film_spec_digest=? AND p.ordinal=CAST(e.key AS INTEGER)
          LEFT JOIN studio_render_jobs j ON j.id=json_extract(e.value,'$.renderJobId') AND j.spec_digest=p.part_spec_digest AND j.state='completed'
          LEFT JOIN studio_derived_assets d ON d.render_job_id=j.id AND d.spec_digest=p.part_spec_digest AND d.output_role=p.part_role
          WHERE json_extract(e.value,'$.specDigest')<>p.part_spec_digest OR json_extract(e.value,'$.outputRole')<>p.part_role OR d.id IS NOT json_extract(e.value,'$.assetId') OR d.sha256 IS NOT json_extract(e.value,'$.sha256') OR d.size_bytes IS NOT json_extract(e.value,'$.sizeBytes') LIMIT 1`,
          JSON.stringify(partAssets),
          job.specDigest,
        );
        if (invalid) throw new StudioRenderError('render_part_failed');
      } else if (partAssets.length) throw new StudioRenderError('render_spec_invalid');
      const now = this.now();
      this.run(
        'INSERT INTO studio_derived_assets VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
        asset.assetId,
        c.jobId,
        job.specDigest,
        spec.workspaceId,
        spec.ownerId,
        spec.projectId,
        spec.contentId,
        spec.outputRole,
        asset.mimeType,
        asset.sha256,
        asset.sizeBytes,
        asset.internalRelativePath.replaceAll('\\', '/'),
        now,
      );
      if (isFilmRenderSpec(spec)) {
        this.run(
          `INSERT INTO studio_derived_asset_sources SELECT ?,clip_id,source_kind,CASE WHEN source_kind='generated_take' THEN json_extract(source_json,'$.assetId') ELSE NULL END,CASE WHEN source_kind='imported_media' THEN json_extract(source_json,'$.assetId') ELSE NULL END,NULL,segment_id,segment_revision,source_json FROM studio_render_spec_sources WHERE spec_digest=?`,
          asset.assetId,
          job.specDigest,
        );
      } else
        for (const pin of spec.sources)
          this.run(
            'INSERT INTO studio_derived_asset_sources VALUES (?,?,?,?,?,?,?,?,?)',
            asset.assetId,
            pin.clipId,
            pin.sourceKind,
            pin.sourceKind === 'generated_take' ? pin.assetId : null,
            pin.sourceKind === 'imported_media' ? pin.assetId : null,
            null,
            pin.segmentId,
            pin.segmentRevision,
            JSON.stringify(pin),
          );
      if (partAssets.length)
        this.run(
          `INSERT INTO studio_derived_asset_sources SELECT ?,'film-part:'||key,'derived_asset',NULL,NULL,json_extract(value,'$.assetId'),NULL,NULL,json_object('assetId',json_extract(value,'$.assetId'),'specDigest',json_extract(value,'$.specDigest'),'outputRole',json_extract(value,'$.outputRole'),'sha256',json_extract(value,'$.sha256'),'sizeBytes',json_extract(value,'$.sizeBytes')) FROM json_each(?)`,
          asset.assetId,
          JSON.stringify(partAssets),
        );
      this.run(
        "UPDATE studio_render_jobs SET state='completed',progress_frame=?,revision=revision+1,updated_at=MAX(updated_at,?) WHERE id=?",
        Number(spec.output.frameCount),
        now,
        c.jobId,
      );
      this.run(
        "UPDATE studio_render_attempts SET state='completed',revision=revision+1,updated_at=MAX(updated_at,?) WHERE id=?",
        now,
        c.attemptId,
      );
      if (job.purpose !== 'part')
        this.insertExport(
          asset.assetId,
          spec.projectId,
          job.exportName,
          asset.sha256,
          asset.sizeBytes,
          now,
        );
      this.event(c.jobId, c.attemptId, 'completed', { assetId: asset.assetId });
    });
  }
  public finishRender(c: RenderClaim, state: 'failed' | 'cancelled', code: string | null) {
    this.tx(() => {
      const cancelled = Boolean(this.fence(c).cancel_requested) || state === 'cancelled',
        final = cancelled ? 'cancelled' : 'failed',
        safe = cancelled ? null : code;
      this.run(
        'UPDATE studio_render_jobs SET state=?,safe_error_code=?,revision=revision+1,updated_at=MAX(updated_at,?) WHERE id=?',
        final,
        safe,
        this.now(),
        c.jobId,
      );
      this.run(
        'UPDATE studio_render_attempts SET state=?,safe_error_code=?,revision=revision+1,updated_at=MAX(updated_at,?) WHERE id=?',
        final,
        safe,
        this.now(),
        c.attemptId,
      );
      this.event(c.jobId, c.attemptId, final);
    });
  }
  public recoverRenders() {
    return this.tx(() => {
      const expired = this.rows(
        "SELECT j.id,j.cancel_requested,j.interruption_count,l.epoch FROM studio_render_jobs j JOIN studio_render_leases l ON l.render_job_id=j.id WHERE j.state IN ('rendering','validating') AND l.expires_at<=?",
        this.now(),
      );
      for (const j of expired) {
        const attempt = required(
          this.row(
            "SELECT id FROM studio_render_attempts WHERE render_job_id=? AND lease_epoch=? AND state IN ('rendering','validating')",
            String(j.id),
            Number(j.epoch),
          ),
        );
        const cancelled = j.cancel_requested === 1,
          count = Number(j.interruption_count) + 1,
          state = cancelled ? 'cancelled' : count === 1 ? 'queued' : 'failed';
        this.run(
          'UPDATE studio_render_attempts SET state=?,safe_error_code=?,revision=revision+1,updated_at=MAX(updated_at,?) WHERE id=?',
          cancelled ? 'cancelled' : 'interrupted',
          cancelled ? null : 'render_interrupted',
          this.now(),
          String(attempt.id),
        );
        this.run(
          'UPDATE studio_render_jobs SET state=?,interruption_count=?,safe_error_code=?,revision=revision+1,updated_at=MAX(updated_at,?) WHERE id=?',
          state,
          count,
          state === 'failed' ? 'render_interrupted' : null,
          this.now(),
          String(j.id),
        );
        this.event(String(j.id), String(attempt.id), cancelled ? 'cancelled' : 'interrupted');
      }
      const blocked = this.rows(`SELECT DISTINCT f.id FROM studio_render_jobs f
        JOIN studio_film_render_spec_parts p ON p.film_spec_digest=f.spec_digest
        JOIN studio_render_specs s ON s.spec_digest=p.part_spec_digest
        JOIN studio_render_jobs pj ON pj.project_id=s.project_id AND pj.spec_digest=p.part_spec_digest AND pj.purpose='part'
        WHERE f.state='queued' AND f.cancel_requested=0 AND pj.state IN ('failed','cancelled') AND NOT EXISTS (
          SELECT 1 FROM studio_render_jobs done JOIN studio_derived_assets d ON d.render_job_id=done.id AND d.spec_digest=p.part_spec_digest AND d.output_role=p.part_role
          WHERE done.project_id=s.project_id AND done.spec_digest=p.part_spec_digest AND done.state='completed')`);
      for (const film of blocked) {
        this.run(
          "UPDATE studio_render_jobs SET state='failed',safe_error_code='render_part_failed',revision=revision+1,updated_at=MAX(updated_at,?) WHERE id=?",
          this.now(),
          String(film.id),
        );
        this.event(String(film.id), null, 'failed', { code: 'render_part_failed' });
      }
      return expired.length;
    });
  }
  private exportView(e: Row, hasSubtitles = false): RenderExportView {
    const fileName = e.state === 'exported' ? path.win32.basename(String(e.relative_path)) : null;
    return {
      id: String(e.id),
      ...(fileName ? { fileName } : {}),
      ...(fileName && hasSubtitles
        ? { subtitleFileName: fileName.replace(/\.mp4$/iu, '.srt') }
        : {}),
      state: e.state as RenderExportView['state'],
      safeErrorCode: e.safe_error_code === null ? null : String(e.safe_error_code),
      revision: Number(e.revision),
    };
  }
  private insertExport(
    assetId: string,
    projectId: string,
    name: string,
    sha: string,
    size: number,
    now: string,
  ) {
    const d = this.destination(projectId),
      folder = d?.mediaOutputFolder ?? null,
      revision = d?.destinationRevision ?? 1;
    this.run(
      'INSERT INTO studio_render_exports VALUES (?,?,?,?,?,?,?,?,?,1,?,?)',
      id('rexport'),
      assetId,
      revision,
      folder,
      name,
      sha,
      size,
      folder ? 'pending' : 'failed',
      folder ? null : 'not_configured',
      now,
      now,
    );
  }
  public getRenderExport(exportId: string): RenderExportRecord | null {
    const e = this.row(
      'SELECT e.*,a.render_job_id,a.project_id,a.internal_relative_path FROM studio_render_exports e JOIN studio_derived_assets a ON a.id=e.asset_id WHERE e.id=?',
      exportId,
    );
    return e
      ? {
          ...this.exportView(e),
          renderJobId: String(e.render_job_id),
          assetId: String(e.asset_id),
          projectId: String(e.project_id),
          destinationRevision: Number(e.destination_revision),
          destinationFolder: e.destination_folder === null ? null : String(e.destination_folder),
          relativePath: String(e.relative_path),
          expectedSha256: String(e.expected_sha256),
          expectedSizeBytes: Number(e.expected_size_bytes),
          internalRelativePath: String(e.internal_relative_path),
        }
      : null;
  }
  public claimRenderExport() {
    return this.tx(() => {
      const e = this.row(
        "SELECT id FROM studio_render_exports WHERE state='pending' ORDER BY rowid LIMIT 1",
      );
      if (!e) return null;
      this.run(
        "UPDATE studio_render_exports SET state='copying',revision=revision+1,updated_at=MAX(updated_at,?) WHERE id=?",
        this.now(),
        String(e.id),
      );
      return this.getRenderExport(String(e.id));
    });
  }
  public finishRenderExport(exportId: string, relativePath: string | null, code: string | null) {
    this.tx(() => {
      const e = required(this.getRenderExport(exportId));
      if (e.state !== 'copying') throw new StudioRenderError('render_export_state_invalid');
      this.run(
        'UPDATE studio_render_exports SET state=?,relative_path=?,safe_error_code=?,revision=revision+1,updated_at=MAX(updated_at,?) WHERE id=?',
        code ? 'failed' : 'exported',
        relativePath ?? e.relativePath,
        code,
        this.now(),
        exportId,
      );
    });
  }
  public retryRenderExport(exportId: string) {
    return this.tx(() => {
      const e = required(this.getRenderExport(exportId)),
        d = this.destination(e.projectId);
      if (d && d.destinationRevision !== e.destinationRevision) {
        const existing = this.row(
          'SELECT * FROM studio_render_exports WHERE asset_id=? AND destination_revision=?',
          e.assetId,
          d.destinationRevision,
        );
        if (existing) return this.exportView(existing);
        const row = required(
          this.row(
            'SELECT j.export_name FROM studio_derived_assets a JOIN studio_render_jobs j ON j.id=a.render_job_id WHERE a.id=?',
            e.assetId,
          ),
        );
        this.insertExport(
          e.assetId,
          e.projectId,
          String(row.export_name),
          e.expectedSha256,
          e.expectedSizeBytes,
          this.now(),
        );
        return this.exportView(
          required(
            this.row(
              'SELECT * FROM studio_render_exports WHERE asset_id=? AND destination_revision=?',
              e.assetId,
              d.destinationRevision,
            ),
          ),
        );
      }
      if (e.state === 'exported' || e.state === 'pending')
        return this.exportView(
          required(this.row('SELECT * FROM studio_render_exports WHERE id=?', exportId)),
        );
      if (e.state === 'copying') throw new StudioRenderError('render_export_busy');
      this.run(
        "UPDATE studio_render_exports SET state='pending',safe_error_code=NULL,revision=revision+1,updated_at=MAX(updated_at,?) WHERE id=?",
        this.now(),
        exportId,
      );
      return this.exportView(
        required(this.row('SELECT * FROM studio_render_exports WHERE id=?', exportId)),
      );
    });
  }
  public recoverRenderExports() {
    return this.rows("SELECT id FROM studio_render_exports WHERE state='copying'").map((e) =>
      required(this.getRenderExport(String(e.id))),
    );
  }
  public resetRenderExport(exportId: string) {
    this.tx(() => {
      this.run(
        "UPDATE studio_render_exports SET state='pending',safe_error_code=NULL,revision=revision+1,updated_at=MAX(updated_at,?) WHERE id=? AND state='copying'",
        this.now(),
        exportId,
      );
    });
  }
}
